// CRC32 算法（标准 ZIP 使用的，多项式 0xEDB88320 反转形式）
const crc32Table = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c;
  }
  return table;
})();

function crc32(data) {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < data.length; i++) {
    crc = crc32Table[(crc ^ data[i]) & 0xFF] ^ (crc >>> 8);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

// ============================================================

// 构建真正的 Excel XLSX 二进制文件（非 CSV 伪装）。
// XLSX 是 ZIP 存档，内含 XML 工作表。本函数生成最小有效 XLSX，
// 可被真实解析库（如 SheetJS / Excel）重新打开。
// rows: [{columnKey: value, ...}]，headers: [{key, label}, ...]

export function buildXlsx(rows, headers) {
  const escapeXml = (text) =>
    String(text || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');

  // 公式注入防护：以 =、+、-、@、\\t 开头的单元格值前加单引号
  const sanitizeCell = (value) => {
    const str = String(value || '');
    if (/^[=+\-@\t]/.test(str)) {
      return `'${str}`;
    }
    return str;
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
  const sharedStrings = [];
  const getStringIndex = (text) => {
    const idx = sharedStrings.indexOf(text);
    if (idx !== -1) return idx;
    sharedStrings.push(text);
    return sharedStrings.length - 1;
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
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1' +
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
      const val = sanitizeCell(rawVal);
      // 公式注入防护：以 = + - @ 开头的值前置单引号，作为字符串
      if (typeof rawVal === 'string' && /^[=+\-@\t]/.test(rawVal)) {
        sheetXml += `<c r="${colChar}${r}" t="str"><v>${escapeXml(val)}</v></c>`;
      } else if (isNumericCell(key, rawVal)) {
        sheetXml += `<c r="${colChar}${r}" t="n"><v>${escapeXml(String(rawVal))}</v></c>`;
      } else {
        const si = getStringIndex(String(val));
        sheetXml += `<c r="${colChar}${r}" t="s"><v>${si}</v></c>`;
      }
    });
    sheetXml += '</row>';
  });
  sheetXml += '</sheetData></worksheet>';

  // 共享字符串 XML
  const sstXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="' +
    sharedStrings.length +
    '" uniqueCount="' +
    sharedStrings.length +
    '">' +
    sharedStrings.map((s) => `<si><t>${escapeXml(s)}</t></si>`).join('') +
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

  // 构建 ZIP（未压缩，方法 0）
  const entries = [];
  let offset = 0;

  const writeU16 = (buf, off, val) => { buf[off] = val & 0xff; buf[off + 1] = (val >> 8) & 0xff; };
  const writeU32 = (buf, off, val) => { buf[off] = val & 0xff; buf[off + 1] = (val >> 8) & 0xff; buf[off + 2] = (val >> 16) & 0xff; buf[off + 3] = (val >> 24) & 0xff; };

  for (const file of files) {
    const fileData = new TextEncoder().encode(file.content);
    const fileNameBytes = new TextEncoder().encode(file.name);

    // 本地文件头
    const localHeader = new Uint8Array(30 + fileNameBytes.length);
    let lv = 0;

    localHeader[lv++] = 0x50; localHeader[lv++] = 0x4b; localHeader[lv++] = 0x03; localHeader[lv++] = 0x04; // 签名
    writeU16(localHeader, lv, 20); lv += 2; // 版本
    writeU16(localHeader, lv, 0); lv += 2; // 标志
    writeU16(localHeader, lv, 0); lv += 2; // 压缩方法（0=未压缩）
    writeU16(localHeader, lv, 0); lv += 2; // 修改时间
    writeU16(localHeader, lv, 0); lv += 2; // 修改日期
    const fileCrc = crc32(fileData);
    writeU32(localHeader, lv, fileCrc); lv += 4; // CRC32
    writeU32(localHeader, lv, fileData.length); lv += 4; // 压缩大小
    writeU32(localHeader, lv, fileData.length); lv += 4; // 未压缩大小
    writeU16(localHeader, lv, fileNameBytes.length); lv += 2; // 文件名长度
    writeU16(localHeader, lv, 0); lv += 2; // 额外字段长度
    localHeader.set(fileNameBytes, lv);

    // 中央目录条目
    const cdEntry = new Uint8Array(46 + fileNameBytes.length);
    let cv = 0;
    cdEntry[cv++] = 0x50; cdEntry[cv++] = 0x4b; cdEntry[cv++] = 0x01; cdEntry[cv++] = 0x02;
    writeU16(cdEntry, cv, 20); cv += 2;
    writeU16(cdEntry, cv, 20); cv += 2;
    writeU16(cdEntry, cv, 0); cv += 2;
    writeU16(cdEntry, cv, 0); cv += 2;
    writeU16(cdEntry, cv, 0); cv += 2;
    writeU16(cdEntry, cv, 0); cv += 2;
    writeU32(cdEntry, cv, fileCrc); cv += 4;
    writeU32(cdEntry, cv, fileData.length); cv += 4;
    writeU32(cdEntry, cv, fileData.length); cv += 4;
    writeU16(cdEntry, cv, fileNameBytes.length); cv += 2;
    writeU16(cdEntry, cv, 0); cv += 2;
    writeU16(cdEntry, cv, 0); cv += 2;
    writeU16(cdEntry, cv, 0); cv += 2;
    writeU16(cdEntry, cv, 0); cv += 2; // 内部文件属性（2 字节）
    writeU32(cdEntry, cv, 0); cv += 4; // 外部文件属性（4 字节）
    writeU32(cdEntry, cv, offset); cv += 4; // 本地头偏移（4 字节）
    cdEntry.set(fileNameBytes, cv);

    entries.push({ localHeader, fileData, cdEntry });
    offset += localHeader.length + fileData.length;
  }

  // 计算中央目录总大小
  let cdTotalSize = 0;
  for (const e of entries) {
    cdTotalSize += e.cdEntry.length;
  }

  // 结束中央目录记录
  const eocd = new Uint8Array(22);
  let ev = 0;
  eocd[ev++] = 0x50; eocd[ev++] = 0x4b; eocd[ev++] = 0x05; eocd[ev++] = 0x06;
  writeU16(eocd, ev, 0); ev += 2; // 当前磁盘号
  writeU16(eocd, ev, 0); ev += 2; // 中央目录起始磁盘号
  writeU16(eocd, ev, files.length); ev += 2; // 当前磁盘条目数
  writeU16(eocd, ev, files.length); ev += 2; // 总条目数
  writeU32(eocd, ev, cdTotalSize); ev += 4; // 中央目录大小
  writeU32(eocd, ev, offset); ev += 4; // 中央目录偏移
  writeU16(eocd, ev, 0); ev += 2; // 注释长度

  // ZIP 结构：所有本地文件头+数据，然后是所有中央目录条目，最后是 EOCD
  let dataOffset = 0;
  for (const e of entries) {
    e.dataOffset = dataOffset;
    dataOffset += e.localHeader.length + e.fileData.length;
  }

  const cdStart = dataOffset;
  const totalSize = dataOffset + cdTotalSize + eocd.length;
  const zipBytes = new Uint8Array(totalSize);
  let pos = 0;

  // 写入所有本地文件头 + 数据
  for (const e of entries) {
    zipBytes.set(e.localHeader, pos); pos += e.localHeader.length;
    zipBytes.set(e.fileData, pos); pos += e.fileData.length;
  }

  // 写入所有中央目录条目
  for (const e of entries) {
    zipBytes.set(e.cdEntry, pos); pos += e.cdEntry.length;
  }

  // 写入 EOCD
  zipBytes.set(eocd, pos);

  // 转换为 base64
  let binary = '';
  for (let i = 0; i < zipBytes.length; i++) {
    binary += String.fromCharCode(zipBytes[i]);
  }
  const base64 = btoa(binary);
  return 'data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,' + base64;
}
