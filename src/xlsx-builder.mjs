// 豆瓣书影音导出工具 - XLSX 构建模块（真实 OOXML 二进制）
//
// ZIP 包结构、CRC32、XML 控制字符清理、base64 等**字节层**能力全部来自 src/zip-builder.mjs，
// 本文件只负责"Excel 需要哪些 part、sheet XML 怎么写"。
// 之前这里自带一份 ZIP 写入实现，而 DOCX 又要再写一份 —— 那正是 CODE_REVIEW.md P0-7
// 那类"两份实现各自演化"的起点，所以现在合并成一处。

import {
  crc32,
  cleanXmlControlChars,
  createZip,
  parseZip,
  utf8Bytes,
  base64FromBytes,
  dataUrlToBytes as zipDataUrlToBytes,
} from './zip-builder.mjs';

export { cleanXmlControlChars };

// ============================================================
// ============================================================
// 严格 ZIP 结构校验
// 遍历每个 ZIP entry，验证本地文件头、中央目录条目、EOCD，
// 重新计算 CRC32 并与记录值比对。
// ============================================================

// readU16/readU32 由 zip-builder 提供；这里只在 validateXlsxZip 内部使用
const readU16 = (buf, off) => buf[off] | (buf[off + 1] << 8);
const readU32 = (buf, off) => (buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0;

// 将 data URL 转换为 Uint8Array（实现见 zip-builder；这里保留同名导出，测试与旧调用点不用改）。
export function dataUrlToBytes(dataUrl) {
  return zipDataUrlToBytes(dataUrl);
}

// 严格验证 XLSX ZIP 文件结构
export function validateXlsxZip(zipBytes) {
  const errors = [];

  // 最小 ZIP 大小：EOCD 22 字节
  if (zipBytes.length < 22) {
    errors.push('ZIP 文件太小，无法包含 EOCD');
    return { valid: false, errors };
  }

  // 验证 EOCD 签名 (PK\x05\x06)
  const eocdSig = zipBytes.subarray(zipBytes.length - 22, zipBytes.length - 18);
  if (eocdSig[0] !== 0x50 || eocdSig[1] !== 0x4b || eocdSig[2] !== 0x05 || eocdSig[3] !== 0x06) {
    errors.push('EOCD 签名无效');
    return { valid: false, errors };
  }

  // 解析 EOCD
  const eocdOffset = zipBytes.length - 22;
  const diskNum = readU16(zipBytes, eocdOffset + 4);
  const cdStartDisk = readU16(zipBytes, eocdOffset + 6);
  const numEntriesDisk = readU16(zipBytes, eocdOffset + 8);
  const numEntriesTotal = readU16(zipBytes, eocdOffset + 10);
  const cdSize = readU32(zipBytes, eocdOffset + 12);
  const cdOffset = readU32(zipBytes, eocdOffset + 16);
  const commentLen = readU16(zipBytes, eocdOffset + 20);

  if (commentLen !== 0) {
    errors.push('EOCD 注释长度不应为非零');
  }

  if (numEntriesDisk !== numEntriesTotal) {
    errors.push(`当前磁盘条目数(${numEntriesDisk})与总条目数(${numEntriesTotal})不一致`);
  }

  // 验证中央目录范围
  const cdEnd = cdOffset + cdSize;
  if (cdEnd > eocdOffset) {
    errors.push('中央目录范围超出 EOCD 位置');
    return { valid: false, errors };
  }

  // 遍历中央目录条目
  let cdPos = cdOffset;
  const centralEntries = [];
  for (let i = 0; i < numEntriesTotal; i++) {
    if (cdPos + 46 > zipBytes.length) {
      errors.push(`中央目录条目 ${i} 越界`);
      break;
    }

    // 验证中央目录签名 (PK\x01\x02)
    if (zipBytes[cdPos] !== 0x50 || zipBytes[cdPos + 1] !== 0x4b ||
        zipBytes[cdPos + 2] !== 0x01 || zipBytes[cdPos + 3] !== 0x02) {
      errors.push(`中央目录条目 ${i} 签名无效`);
      break;
    }

    const versionMadeBy = readU16(zipBytes, cdPos + 4);
    const versionNeeded = readU16(zipBytes, cdPos + 6);
    const flags = readU16(zipBytes, cdPos + 8);
    const method = readU16(zipBytes, cdPos + 10);
    const modTime = readU16(zipBytes, cdPos + 12);
    const modDate = readU16(zipBytes, cdPos + 14);
    const crc32Cd = readU32(zipBytes, cdPos + 16);
    const compSizeCd = readU32(zipBytes, cdPos + 20);
    const uncompSizeCd = readU32(zipBytes, cdPos + 24);
    const fnameLenCd = readU16(zipBytes, cdPos + 28);
    const extraLenCd = readU16(zipBytes, cdPos + 30);
    const commentLenCd = readU16(zipBytes, cdPos + 32);
    const diskStartCd = readU16(zipBytes, cdPos + 34);
    const intAttrCd = readU16(zipBytes, cdPos + 36);
    const extAttrCd = readU32(zipBytes, cdPos + 38);
    const localHeaderOffset = readU32(zipBytes, cdPos + 42);

    const fnameStart = cdPos + 46;
    const fnameEnd = fnameStart + fnameLenCd;
    if (fnameEnd > zipBytes.length) {
      errors.push(`中央目录条目 ${i} 文件名越界`);
      break;
    }

    const fileName = new TextDecoder().decode(zipBytes.subarray(fnameStart, fnameEnd));
    cdPos = fnameEnd + extraLenCd + commentLenCd;

    centralEntries.push({
      index: i,
      fileName,
      crc32Cd,
      compSizeCd,
      uncompSizeCd,
      fnameLenCd,
      localHeaderOffset,
      method,
      flags,
    });
  }

  // 遍历本地文件头，验证与中央目录一致
  let localPos = 0;
  for (const entry of centralEntries) {
    // 跳到本地文件头偏移
    localPos = entry.localHeaderOffset;

    if (localPos + 30 > zipBytes.length) {
      errors.push(`入口 ${entry.fileName} 本地文件头越界`);
      continue;
    }

    // 验证本地文件头签名 (PK\x03\x04)
    if (zipBytes[localPos] !== 0x50 || zipBytes[localPos + 1] !== 0x4b ||
        zipBytes[localPos + 2] !== 0x03 || zipBytes[localPos + 3] !== 0x04) {
      errors.push(`入口 ${entry.fileName} 本地文件头签名无效`);
      continue;
    }

    const versionNeededL = readU16(zipBytes, localPos + 4);
    const flagsL = readU16(zipBytes, localPos + 6);
    const methodL = readU16(zipBytes, localPos + 8);
    const modTimeL = readU16(zipBytes, localPos + 10);
    const modDateL = readU16(zipBytes, localPos + 12);
    const crc32L = readU32(zipBytes, localPos + 14);
    const compSizeL = readU32(zipBytes, localPos + 18);
    const uncompSizeL = readU32(zipBytes, localPos + 22);
    const fnameLenL = readU16(zipBytes, localPos + 26);
    const extraLenL = readU16(zipBytes, localPos + 28);

    // 验证本地文件头与中央目录一致
    if (methodL !== entry.method) {
      errors.push(`入口 ${entry.fileName} 压缩方法不一致：本地 ${methodL} vs 中央 ${entry.method}`);
    }
    if (flagsL !== entry.flags) {
      errors.push(`入口 ${entry.fileName} 标志位不一致：本地 ${flagsL} vs 中央 ${entry.flags}`);
    }
    if (fnameLenL !== entry.fnameLenCd) {
      errors.push(`入口 ${entry.fileName} 文件名长度不一致：本地 ${fnameLenL} vs 中央 ${entry.fnameLenCd}`);
    }
    if (crc32L !== entry.crc32Cd) {
      errors.push(`入口 ${entry.fileName} CRC32 不一致：本地 0x${crc32L.toString(16)} vs 中央 0x${entry.crc32Cd.toString(16)}`);
    }
    if (compSizeL !== entry.compSizeCd) {
      errors.push(`入口 ${entry.fileName} 压缩大小不一致`);
    }
    if (uncompSizeL !== entry.uncompSizeCd) {
      errors.push(`入口 ${entry.fileName} 未压缩大小不一致`);
    }

    // 验证文件名
    const fnameStartL = localPos + 30;
    const fnameEndL = fnameStartL + fnameLenL;
    if (fnameEndL > zipBytes.length) {
      errors.push(`入口 ${entry.fileName} 本地文件名越界`);
      continue;
    }
    const localFileName = new TextDecoder().decode(zipBytes.subarray(fnameStartL, fnameEndL));
    if (localFileName !== entry.fileName) {
      errors.push(`入口 ${entry.fileName} 本地文件名与中央目录不一致`);
    }

    // 重新计算 CRC32
    const dataStart = fnameEndL + extraLenL;
    const dataEnd = dataStart + compSizeL;
    if (dataEnd > zipBytes.length) {
      errors.push(`入口 ${entry.fileName} 数据区域越界`);
      continue;
    }

    const fileData = zipBytes.subarray(dataStart, dataEnd);
    const computedCrc = crc32(fileData);
    if (computedCrc !== entry.crc32Cd) {
      errors.push(`入口 ${entry.fileName} CRC32 校验失败：重新计算 0x${computedCrc.toString(16)} vs 记录 0x${entry.crc32Cd.toString(16)}`);
    }

    // 验证 STORED 方法：压缩大小应等于未压缩大小
    if (methodL === 0 && compSizeL !== uncompSizeL) {
      errors.push(`入口 ${entry.fileName} 未压缩但大小不一致`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    entryCount: centralEntries.length,
    cdOffset,
    cdSize,
  };
}


// ============================================================

// 构建真正的 Excel XLSX 二进制文件（非 CSV 伪装）。
// XLSX 是 ZIP 存档，内含 XML 工作表。本函数生成最小有效 XLSX，
// 可被真实解析库（如 SheetJS / Excel）重新打开。
// rows: [{columnKey: value, ...}]，headers: [{key, label}, ...]
// 返回：ZIP 字节（Uint8Array）—— 详见文件末尾关于 data URL 的说明。

export function buildXlsx(rows, headers) {
  const escapeXml = (text) =>
    cleanXmlControlChars(
      String(text || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/\"/g, '&quot;')
        .replace(/'/g, '&apos;')
    );
  // P1-4 修正：不再给单元格值前加单引号。
  // 旧实现把 `=SUM(1+2)` 写成 `'=SUM(1+2)`，读回来带着那个引号 —— 这是**写坏用户数据**，
  // 而且它用的 t="str"（公式缓存值语义）配没有 <f> 的单元格本身就不符合 OOXML 规范。
  // XLSX 的共享字符串单元格（t="s"）在 Excel / Numbers / Google Sheets / LibreOffice 里
  // 都按文本处理，不会被求值为公式，所以这层前缀是多余的。
  // （CSV 侧的 \t 前缀防护保留，因为 CSV 没有类型信息，必须靠转义。）
  const toCellString = (value) => {
    if (value === null || value === undefined) return '';
    return String(value); // 注意：不能用 value || ''，否则数字 0 会被写成空单元格
  };

  // Excel 列名转换：0->A, 1->B, ... 25->Z, 26->AA, 27->AB, ...
  const colName = (n) => {
    let result = '';
    while (n >= 0) {
      result = String.fromCharCode(65 + (n % 26)) + result;
      n = Math.floor(n / 26) - 1;
    }
    return result;
  };

  const colKeys = headers.map((h) => h.key);
  const colLabels = headers.map((h) => h.label);
  const colCount = colKeys.length;

  // 必须始终作为文本的字段（即使内容看起来像数字，也保留原始字符串）
  // ISBN、Subject ID、条形码、IMDb ID、URL、日期字符串等标识符必须保持原样
  const TEXT_FIELDS = new Set([
    'identifier',     // ISBN/条形码/IMDb
    'subjectId',      // 豆瓣条目 ID
    'link',           // 豆瓣链接
    'cover',          // 封面链接
    'publishedAt',    // 发布时间（日期字符串）
    'markedAt',       // 标记日期
    'dateText',       // 发行/出版日期
    'mediaType',      // 类型
    'status',         // 标记状态
    'fetchStatus',    // 抓取状态
    'fetchError',     // 抓取错误
    'year',           // 年份（可能有前导零或非数字）
    'price',          // 定价（可能包含货币符号）
    'genre',          // 流派/类型
    'bodyMarkdown',   // 正文 Markdown
    'bodyText',       // 正文纯文本
    'rawInfo',        // 原始信息
  ]);

  // 真正的数值字段：只有这些字段才使用 Excel 数值单元格
  const NUMERIC_FIELDS = new Set([
    'doubanRating',   // 豆瓣评分
    'myRating',       // 我的评分
  ]);

  // 构建共享字符串表
  // P1-6：旧实现每次插入都用 sharedStrings.indexOf(text) 线性查重 → O(单元格数²)。
  // 实测 2000 行 2.4 s，外推 5000 行约 15 s、10000 行约 60 s 卡死主线程。
  // 现在用 Map 做 O(1) 查重；同时统计字符串单元格的**总引用数**（P1-7：
  // OOXML 里 sst 的 count 是引用总数、uniqueCount 才是去重后的条目数，旧实现两者都写了条目数）。
  const sharedStrings = [];
  const sharedStringIndex = new Map();
  let stringCellRefs = 0;
  const getStringIndex = (text) => {
    const cached = sharedStringIndex.get(text);
    if (cached !== undefined) {
      stringCellRefs += 1;
      return cached;
    }
    const idx = sharedStrings.length;
    sharedStrings.push(text);
    sharedStringIndex.set(text, idx);
    stringCellRefs += 1;
    return idx;
  };

  // 判断单元格值是否应作为数值写入
  const isNumericCell = (key, rawValue) => {
    // 文本字段强制为字符串
    if (TEXT_FIELDS.has(key)) return false;
    // 数值字段才尝试数值
    if (NUMERIC_FIELDS.has(key)) {
      const n = Number(rawValue);
      return Number.isFinite(n) && String(rawValue).trim() !== '';
    }
    // 其他字段一律按字符串处理，避免 ISBN 等标识符丢精度
    return false;
  };

  // worksheet XML
  const lastCol = colName(colCount - 1);
  const lastRow = rows.length + 1;
  let sheetXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:' +
    lastCol +
    lastRow +
    '"/><sheetViews><sheetView workbookViewId="0"><selection pane="0" activeCell="A1" sqref="A1"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>';
  for (let ci = 0; ci < colCount; ci++) {
    const c = ci + 1;
    sheetXml += `<col min="${c}" max="${c}" width="20" customWidth="1"/>`;
  }
  sheetXml += '</cols><sheetData><row r="1"><c r="A1" t="s"><v>' +
    getStringIndex(colLabels[0]) +
    '</v></c>';
  for (let ci = 1; ci < colCount; ci++) {
    const colChar = colName(ci);
    sheetXml += `<c r="${colChar}1" t="s"><v>` + getStringIndex(colLabels[ci]) + '</v></c>';
  }
  sheetXml += '</row>';
  rows.forEach((row, ri) => {
    const r = ri + 2;
    sheetXml += `<row r="${r}">`;
    colKeys.forEach((key, ci) => {
      const colChar = colName(ci);
      const rawVal = row[key] !== undefined && row[key] !== null ? row[key] : '';
      // P1-4：文本单元格统一走共享字符串（t="s"），值原样保存，不加任何前缀。
      if (isNumericCell(key, rawVal)) {
        sheetXml += `<c r="${colChar}${r}" t="n"><v>${escapeXml(String(rawVal))}</v></c>`;
      } else {
        const si = getStringIndex(toCellString(rawVal));
        sheetXml += `<c r="${colChar}${r}" t="s"><v>${si}</v></c>`;
      }
    });
    sheetXml += '</row>';
  });
  sheetXml += '</sheetData></worksheet>';

  // 共享字符串 XML
  const sstXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="' +
    stringCellRefs +
    '" uniqueCount="' +
    sharedStrings.length +
    '">' +
    // P1-7：<t> 必须带 xml:space="preserve"，否则首尾空格会被 XML 解析器/电子表格吞掉
    sharedStrings.map((s) => `<si><t xml:space="preserve">${escapeXml(s)}</t></si>`).join('') +
    '</sst>';

  // workbook.xml
  const workbookXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>';

  // [Content_Types].xml
  const contentTypesXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>';

  // _rels/.rels
  const relsXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>';

  // xl/_rels/workbook.xml.rels
  const workbookRelsXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>';

  const files = [
    { name: '[Content_Types].xml', content: contentTypesXml },
    { name: '_rels/.rels', content: relsXml },
    { name: 'xl/workbook.xml', content: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', content: workbookRelsXml },
    { name: 'xl/worksheets/sheet1.xml', content: sheetXml },
    { name: 'xl/sharedStrings.xml', content: sstXml },
  ];

  // ZIP 包结构交给 zip-builder（STORED，方法 0）；UTF-8 文件名标志位也在那里统一处理。
  return createZip(files.map((f) => ({ name: f.name, data: utf8Bytes(f.content) })));
}

// ============================================================
// 说明：buildXlsx() 返回 **Uint8Array（ZIP 字节）**，不是 data URL。
//
// 历史实现返回 `data:...;base64,xxx` 字符串，而导出层是
//   new Blob([content], { type: 'application/vnd...sheet' })
// 于是浏览器下载下来的 .xlsx 其实是一段纯文本 "data:application/...;base64,UEsDB..."，
// Excel / Numbers / WPS 都打不开（jsdom 测试读的是 Blob 里的字符串，反而一路绿灯）。
// 这是阶段 1 期间新发现的阻断级缺陷（已补 e2e 断言 E2E.20 与单元测试 X.13 防回归）。
//
// 需要 data URL 的场景（例如测试里直接喂给 SheetJS）请显式调用 xlsxToDataUrl()。
// ============================================================

// 仅用于把 ZIP 字节转成 data URL（测试、或需要内联 href 的场景）；导出下载不要用它。
export function xlsxToDataUrl(bytes) {
  return `data:${XLSX_MIME_TYPE};base64,${base64FromBytes(bytes)}`;
}

export const XLSX_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

// base64 工具的唯一实现在 zip-builder（DOCX 也要用），这里只做同名转发。
export { base64FromBytes };

// 兼容旧命名：以前 buildXlsx 返回 data URL，测试里用 dataUrlToBytes 还原字节。
// 现在 buildXlsx 直接返回字节，这里保留为幂等的归一化工具，两种入参都能吃。
export function dataUrlOrBytesToBytes(input) {
  if (input instanceof Uint8Array) return input;
  if (typeof input === 'string') return dataUrlToBytes(input);
  throw new TypeError('需要 Uint8Array 或 data URL 字符串');
}
