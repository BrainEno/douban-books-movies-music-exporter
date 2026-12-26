// 豆瓣书影音导出工具 - XLSX 构建模块（真实 OOXML 二进制，支持单表与多工作表）
//
// ZIP 包结构、CRC32、XML 控制字符清理、base64 等**字节层**能力全部来自 src/zip-builder.mjs，
// 本文件只负责"Excel 需要哪些 part、sheet XML 怎么写"。

import {
  crc32,
  cleanXmlControlChars,
  createZip,
  utf8Bytes,
  base64FromBytes,
  dataUrlToBytes as zipDataUrlToBytes,
} from './zip-builder.mjs';

export { cleanXmlControlChars };

const readU16 = (buf, off) => buf[off] | (buf[off + 1] << 8);
const readU32 = (buf, off) => (buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0;

export function dataUrlToBytes(dataUrl) {
  return zipDataUrlToBytes(dataUrl);
}

// 严格验证 XLSX ZIP 文件结构
export function validateXlsxZip(zipBytes) {
  const errors = [];

  if (zipBytes.length < 22) {
    errors.push('ZIP 文件太小，无法包含 EOCD');
    return { valid: false, errors };
  }

  const eocdSig = zipBytes.subarray(zipBytes.length - 22, zipBytes.length - 18);
  if (eocdSig[0] !== 0x50 || eocdSig[1] !== 0x4b || eocdSig[2] !== 0x05 || eocdSig[3] !== 0x06) {
    errors.push('EOCD 签名无效');
    return { valid: false, errors };
  }

  const eocdOffset = zipBytes.length - 22;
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

  const cdEnd = cdOffset + cdSize;
  if (cdEnd > eocdOffset) {
    errors.push('中央目录范围超出 EOCD 位置');
    return { valid: false, errors };
  }

  let cdPos = cdOffset;
  const centralEntries = [];
  for (let i = 0; i < numEntriesTotal; i++) {
    if (cdPos + 46 > zipBytes.length) {
      errors.push(`中央目录条目 ${i} 越界`);
      break;
    }

    if (zipBytes[cdPos] !== 0x50 || zipBytes[cdPos + 1] !== 0x4b ||
        zipBytes[cdPos + 2] !== 0x01 || zipBytes[cdPos + 3] !== 0x02) {
      errors.push(`中央目录条目 ${i} 签名无效`);
      break;
    }

    const flags = readU16(zipBytes, cdPos + 8);
    const method = readU16(zipBytes, cdPos + 10);
    const crc32Cd = readU32(zipBytes, cdPos + 16);
    const compSizeCd = readU32(zipBytes, cdPos + 20);
    const uncompSizeCd = readU32(zipBytes, cdPos + 24);
    const fnameLenCd = readU16(zipBytes, cdPos + 28);
    const extraLenCd = readU16(zipBytes, cdPos + 30);
    const commentLenCd = readU16(zipBytes, cdPos + 32);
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

  for (const entry of centralEntries) {
    const localPos = entry.localHeaderOffset;

    if (localPos + 30 > zipBytes.length) {
      errors.push(`入口 ${entry.fileName} 本地文件头越界`);
      continue;
    }

    if (zipBytes[localPos] !== 0x50 || zipBytes[localPos + 1] !== 0x4b ||
        zipBytes[localPos + 2] !== 0x03 || zipBytes[localPos + 3] !== 0x04) {
      errors.push(`入口 ${entry.fileName} 本地文件头签名无效`);
      continue;
    }

    const flagsL = readU16(zipBytes, localPos + 6);
    const methodL = readU16(zipBytes, localPos + 8);
    const crc32L = readU32(zipBytes, localPos + 14);
    const compSizeL = readU32(zipBytes, localPos + 18);
    const uncompSizeL = readU32(zipBytes, localPos + 22);
    const fnameLenL = readU16(zipBytes, localPos + 26);
    const extraLenL = readU16(zipBytes, localPos + 28);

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
// OOXML 构建辅助
// ============================================================

const TEXT_FIELDS = new Set([
  'identifier',
  'subjectId',
  'link',
  'cover',
  'publishedAt',
  'markedAt',
  'dateText',
  'mediaType',
  'status',
  'fetchStatus',
  'fetchError',
  'year',
  'price',
  'genre',
  'bodyMarkdown',
  'bodyText',
  'rawInfo',
  'imdb',
  'broadcastId',
]);

const NUMERIC_FIELDS = new Set([
  'doubanRating',
  'myRating',
]);

const WIDE_FIELDS = new Set(['title', 'comment', 'summary', 'bodyMarkdown', 'repost', 'link', 'cover']);
const NARROW_FIELDS = new Set(['status', 'myRating', 'doubanRating', 'year', 'pages', 'discCount', 'price']);

function escapeXml(text) {
  return cleanXmlControlChars(
    String(text || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;')
  );
}

function toCellString(value) {
  if (value === null || value === undefined) return '';
  return String(value);
}

function colName(n) {
  let result = '';
  let idx = n;
  while (idx >= 0) {
    result = String.fromCharCode(65 + (idx % 26)) + result;
    idx = Math.floor(idx / 26) - 1;
  }
  return result;
}

function isNumericCell(key, rawValue) {
  if (TEXT_FIELDS.has(key)) return false;
  if (NUMERIC_FIELDS.has(key)) {
    const n = Number(rawValue);
    return Number.isFinite(n) && String(rawValue).trim() !== '';
  }
  return false;
}

/**
 * 清洗并去重 Excel 工作表名称（Excel 规范：最多 31 字符，禁含 \ / ? * [ ] :，不可重名）。
 */
export function sanitizeSheetName(rawName, usedNames = new Set()) {
  const cleaned = String(rawName || '')
    .replace(/[\\/?*[\]:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const base = Array.from(cleaned || 'Sheet').slice(0, 31).join('') || 'Sheet';
  let candidate = base;
  let seq = 2;
  while (usedNames.has(candidate.toLowerCase())) {
    const suffix = ` (${seq})`;
    candidate = Array.from(base).slice(0, Math.max(1, 31 - suffix.length)).join('') + suffix;
    seq += 1;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

/**
 * 构建多工作表 XLSX（真实 OOXML 二进制 Uint8Array）。
 * @param {Array<{name: string, rows: object[], headers: Array<{key: string, label: string}>}>} sheets
 * @returns {Uint8Array}
 */
export function buildMultiSheetXlsx(sheets) {
  const list = Array.isArray(sheets) && sheets.length
    ? sheets.filter((s) => s && Array.isArray(s.headers) && s.headers.length > 0)
    : [];
  if (!list.length) {
    throw new Error('buildMultiSheetXlsx 至少需要一个含表头的工作表');
  }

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

  const usedSheetNames = new Set();
  const sheetEntries = [];

  list.forEach((sheet, idx) => {
    const sheetNum = idx + 1;
    const sheetName = sanitizeSheetName(sheet.name || `Sheet${sheetNum}`, usedSheetNames);
    const headers = sheet.headers;
    const rows = Array.isArray(sheet.rows) ? sheet.rows : [];
    const colKeys = headers.map((h) => h.key);
    const colLabels = headers.map((h) => h.label);
    const colCount = colKeys.length;
    const lastCol = colName(colCount - 1);
    const lastRow = rows.length + 1;

    let sheetXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:' +
      lastCol +
      lastRow +
      '"/><sheetViews><sheetView workbookViewId="0"><selection pane="0" activeCell="A1" sqref="A1"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>';

    for (let ci = 0; ci < colCount; ci++) {
      const c = ci + 1;
      const key = colKeys[ci];
      const width = WIDE_FIELDS.has(key) ? 32 : NARROW_FIELDS.has(key) ? 12 : 20;
      sheetXml += `<col min="${c}" max="${c}" width="${width}" customWidth="1"/>`;
    }

    sheetXml += '</cols><sheetData><row r="1">';
    for (let ci = 0; ci < colCount; ci++) {
      const colChar = colName(ci);
      sheetXml += `<c r="${colChar}1" t="s"><v>${getStringIndex(colLabels[ci])}</v></c>`;
    }
    sheetXml += '</row>';

    rows.forEach((row, ri) => {
      const r = ri + 2;
      sheetXml += `<row r="${r}">`;
      colKeys.forEach((key, ci) => {
        const colChar = colName(ci);
        const rawVal = row && row[key] !== undefined && row[key] !== null ? row[key] : '';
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

    sheetEntries.push({
      sheetNum,
      sheetName,
      relId: `rId${sheetNum}`,
      partPath: `xl/worksheets/sheet${sheetNum}.xml`,
      target: `worksheets/sheet${sheetNum}.xml`,
      xml: sheetXml,
    });
  });

  const sstXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="' +
    stringCellRefs +
    '" uniqueCount="' +
    sharedStrings.length +
    '">' +
    sharedStrings.map((s) => `<si><t xml:space="preserve">${escapeXml(s)}</t></si>`).join('') +
    '</sst>';

  const workbookXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
    sheetEntries
      .map((s) => `<sheet name="${escapeXml(s.sheetName)}" sheetId="${s.sheetNum}" r:id="${s.relId}"/>`)
      .join('') +
    '</sheets></workbook>';

  const contentTypesXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    sheetEntries
      .map(
        (s) =>
          `<Override PartName="/${s.partPath}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
      )
      .join('') +
    '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>' +
    '</Types>';

  const relsXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>';

  const sstRelId = `rId${sheetEntries.length + 1}`;
  const workbookRelsXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    sheetEntries
      .map(
        (s) =>
          `<Relationship Id="${s.relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="${s.target}"/>`
      )
      .join('') +
    `<Relationship Id="${sstRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>` +
    '</Relationships>';

  const files = [
    { name: '[Content_Types].xml', content: contentTypesXml },
    { name: '_rels/.rels', content: relsXml },
    { name: 'xl/workbook.xml', content: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', content: workbookRelsXml },
    ...sheetEntries.map((s) => ({ name: s.partPath, content: s.xml })),
    { name: 'xl/sharedStrings.xml', content: sstXml },
  ];

  return createZip(files.map((f) => ({ name: f.name, data: utf8Bytes(f.content) })));
}

// 单工作表兼容入口（默认 Sheet1）
export function buildXlsx(rows, headers, options = {}) {
  return buildMultiSheetXlsx([
    {
      name: (options && options.sheetName) || 'Sheet1',
      rows,
      headers,
    },
  ]);
}

export function xlsxToDataUrl(bytes) {
  return `data:${XLSX_MIME_TYPE};base64,${base64FromBytes(bytes)}`;
}

export const XLSX_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export { base64FromBytes };

export function dataUrlOrBytesToBytes(input) {
  if (input instanceof Uint8Array) return input;
  if (typeof input === 'string') return dataUrlToBytes(input);
  throw new TypeError('需要 Uint8Array 或 data URL 字符串');
}
