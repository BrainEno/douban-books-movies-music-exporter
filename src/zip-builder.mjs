// ============================================================
// 共享 ZIP（OPC 包）读写层
//
// 为什么单独成模块：XLSX / DOCX / OOXML 全家桶都是"一个 ZIP 里装若干 XML"，
// 而 CRC32、本地文件头、中央目录、EOCD 这些字节级代码一旦在两个构建器里各写一份，
// 就会出现 CODE_REVIEW.md P0-7 描述的那类问题——修了一份、漏了另一份。
// 现在 src/xlsx-builder.mjs 与 src/docx-builder.mjs 都用这里的实现。
//
// 只写 **method 0（STORED，不压缩）**：
//   浏览器/Excel/Word 都接受未压缩的 OOXML（zip 规范允许），
//   而在油猴脚本里自己实现 DEFLATE 不值当——而且这些 XML 的体积相对于
//   "多一次下载"的用户体验代价来说很小。这个取舍必须有测试守着（Z.6）。
//
// 本模块不认识豆瓣、不认识 Excel，也不认识 Word，只管包结构。
// ============================================================

// CRC32（标准 ZIP 用的多项式 0xEDB88320 反转形式）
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

export function crc32(data) {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < data.length; i++) {
    crc = crc32Table[(crc ^ data[i]) & 0xFF] ^ (crc >>> 8);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

// ============================================================
// XML 1.0 非法控制字符清理
// XML 1.0 禁止：U+0000-U+0008, U+000B, U+000C, U+000E-U+001F, U+007F-U+009F
// 合法保留：制表符 U+0009、换行 U+000A、回车 U+000D
// 漏这一步的后果不是"显示不对"，而是 **Word/Excel 直接判定文件损坏**。
// ============================================================
const XML_ILLEGAL_CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

export function cleanXmlControlChars(text) {
  if (text === null || text === undefined) return '';
  return String(text).replace(XML_ILLEGAL_CONTROL_RE, '');
}

/** XML 文本转义（注意顺序：& 必须最先替换） */
export function escapeXmlText(text) {
  return cleanXmlControlChars(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * XML 属性里的 URL 转义。
 * 豆瓣链接里出现空格或 & 是常见的（?count=25&amp;sort=time），
 * 不转义会让整个 parts 解析失败 → 整份文档打不开。
 * 另外把 XML 不允许直接出现在属性值里的裸控制字符清掉。
 */
export function escapeXmlUrl(url) {
  return cleanXmlControlChars(String(url || ''))
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function writeU16(buf, off, value) {
  buf[off] = value & 0xFF;
  buf[off + 1] = (value >>> 8) & 0xFF;
}

function writeU32(buf, off, value) {
  buf[off] = value & 0xFF;
  buf[off + 1] = (value >>> 8) & 0xFF;
  buf[off + 2] = (value >>> 16) & 0xFF;
  buf[off + 3] = (value >>> 24) & 0xFF;
}

function readU16(buf, off) {
  return buf[off] | (buf[off + 1] << 8);
}

function readU32(buf, off) {
  return (buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0;
}

const textEncoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

/** UTF-8 编码（Node 与浏览器行为一致；不依赖 TextEncoder 是为了让极老环境也能跑） */
export function utf8Bytes(str) {
  if (textEncoder) return textEncoder.encode(str);
  const out = [];
  const s = String(str);
  for (let i = 0; i < s.length; i++) {
    let c = s.codePointAt(i);
    if (c > 0xFFFF) i++;
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xC0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xF0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return Uint8Array.from(out);
}

export function utf8ToString(bytes) {
  if (typeof TextDecoder !== 'undefined') return new TextDecoder('utf-8').decode(bytes);
  return Buffer.from(bytes).toString('utf-8');
}

/**
 * 构造一个 STORED（未压缩）ZIP。
 * @param {Array<{name:string, data:Uint8Array|string}>} files 顺序即包内顺序
 * @returns {Uint8Array}
 */
export function createZip(files) {
  if (!Array.isArray(files)) throw new TypeError('createZip 需要一个文件数组');
  const entries = [];
  const seen = new Set();
  let offset = 0;

  for (const file of files) {
    const name = String(file && file.name ? file.name : '');
    if (!name) throw new Error('ZIP 入口缺少文件名');
    // ZIP 规范不允许同名入口；重复名会让部分解压器只取第一个，
    // 表现为"日记少了一半"，所以这里直接拒绝而不是静默覆盖。
    if (seen.has(name)) throw new Error(`ZIP 入口名重复：${name}`);
    seen.add(name);

    const data = file.data instanceof Uint8Array ? file.data : utf8Bytes(String(file.data == null ? '' : file.data));
    const nameBytes = utf8Bytes(name);
    const fileCrc = crc32(data);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    let lv = 0;
    localHeader[lv++] = 0x50; localHeader[lv++] = 0x4B; localHeader[lv++] = 0x03; localHeader[lv++] = 0x04;
    writeU16(localHeader, lv, 20); lv += 2; // 版本
    writeU16(localHeader, lv, 0x0800); lv += 2; // 标志位：bit11 = UTF-8 文件名（中文日记标题靠它）
    writeU16(localHeader, lv, 0); lv += 2;   // 压缩方法 0 = STORED
    writeU16(localHeader, lv, 0); lv += 2;   // 修改时间
    writeU16(localHeader, lv, 0x21C1); lv += 2; // 修改日期（固定值：避免"1980-01-00"这种非法日期）
    writeU32(localHeader, lv, fileCrc); lv += 4;
    writeU32(localHeader, lv, data.length); lv += 4;
    writeU32(localHeader, lv, data.length); lv += 4;
    writeU16(localHeader, lv, nameBytes.length); lv += 2;
    writeU16(localHeader, lv, 0); lv += 2; // 额外字段
    localHeader.set(nameBytes, lv);

    const cdEntry = new Uint8Array(46 + nameBytes.length);
    let cv = 0;
    cdEntry[cv++] = 0x50; cdEntry[cv++] = 0x4B; cdEntry[cv++] = 0x01; cdEntry[cv++] = 0x02;
    writeU16(cdEntry, cv, 20); cv += 2; // 创建版本
    writeU16(cdEntry, cv, 20); cv += 2; // 需要的最低版本
    writeU16(cdEntry, cv, 0x0800); cv += 2; // 标志位（与本地头一致）
    writeU16(cdEntry, cv, 0); cv += 2;   // 压缩方法
    writeU16(cdEntry, cv, 0); cv += 2;   // 时间
    writeU16(cdEntry, cv, 0x21C1); cv += 2; // 日期（与本地头一致）
    writeU32(cdEntry, cv, fileCrc); cv += 4;
    writeU32(cdEntry, cv, data.length); cv += 4;
    writeU32(cdEntry, cv, data.length); cv += 4;
    writeU16(cdEntry, cv, nameBytes.length); cv += 2;
    writeU16(cdEntry, cv, 0); cv += 2; // 额外字段
    writeU16(cdEntry, cv, 0); cv += 2; // 注释
    writeU16(cdEntry, cv, 0); cv += 2; // 磁盘号
    writeU16(cdEntry, cv, 0); cv += 2; // 内部属性
    writeU32(cdEntry, cv, 0); cv += 4; // 外部属性
    writeU32(cdEntry, cv, offset); cv += 4; // 本地头偏移
    cdEntry.set(nameBytes, cv);

    entries.push({ localHeader, data, cdEntry });
    offset += localHeader.length + data.length;
  }

  let cdTotalSize = 0;
  for (const e of entries) cdTotalSize += e.cdEntry.length;
  const cdStart = offset;

  const eocd = new Uint8Array(22);
  let ev = 0;
  eocd[ev++] = 0x50; eocd[ev++] = 0x4B; eocd[ev++] = 0x05; eocd[ev++] = 0x06;
  writeU16(eocd, ev, 0); ev += 2;
  writeU16(eocd, ev, 0); ev += 2;
  writeU16(eocd, ev, entries.length); ev += 2;
  writeU16(eocd, ev, entries.length); ev += 2;
  writeU32(eocd, ev, cdTotalSize); ev += 4;
  writeU32(eocd, ev, cdStart); ev += 4;
  writeU16(eocd, ev, 0); ev += 2;

  const zipBytes = new Uint8Array(cdStart + cdTotalSize + eocd.length);
  let pos = 0;
  for (const e of entries) {
    zipBytes.set(e.localHeader, pos); pos += e.localHeader.length;
    zipBytes.set(e.data, pos); pos += e.data.length;
  }
  for (const e of entries) {
    zipBytes.set(e.cdEntry, pos); pos += e.cdEntry.length;
  }
  zipBytes.set(eocd, pos);
  return zipBytes;
}

/**
 * 解析 STORED ZIP（用于测试与"重下"自检，不做宽松兼容）。
 * @returns {{entries: Array<{name:string, method:number, crc32:number, compressedSize:number,
 *            uncompressedSize:number, localOffset:number, data:Uint8Array, flags:number}>,
 *            errors: string[]}}
 */
export function parseZip(bytes) {
  const buf = bytes instanceof Uint8Array ? bytes : null;
  const errors = [];
  if (!buf) return { entries: [], errors: ['parseZip 需要 Uint8Array'] };

  // 从尾部找 EOCD（ZIP 允许尾部注释，所以要倒着扫）
  let eocd = -1;
  const minPos = Math.max(0, buf.length - 22 - 65535);
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (buf[i] === 0x50 && buf[i + 1] === 0x4B && buf[i + 2] === 0x05 && buf[i + 3] === 0x06) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return { entries: [], errors: ['找不到 EOCD（结束中央目录记录）'] };

  const count = readU16(buf, eocd + 10);
  const cdSize = readU32(buf, eocd + 12);
  const cdOffset = readU32(buf, eocd + 16);
  if (cdOffset + cdSize > buf.length) {
    errors.push('中央目录范围超出文件长度');
  }

  const entries = [];
  let p = cdOffset;
  for (let n = 0; n < count; n++) {
    if (readU32(buf, p) !== 0x02014b50) {
      errors.push(`第 ${n + 1} 个中央目录条目签名错误`);
      break;
    }
    const flags = readU16(buf, p + 8);
    const method = readU16(buf, p + 10);
    const crc = readU32(buf, p + 16);
    const compSize = readU32(buf, p + 20);
    const uncompSize = readU32(buf, p + 24);
    const nameLen = readU16(buf, p + 28);
    const extraLen = readU16(buf, p + 30);
    const commentLen = readU16(buf, p + 32);
    const localOffset = readU32(buf, p + 42);
    const name = utf8ToString(buf.subarray(p + 46, p + 46 + nameLen));
    entries.push({ name, flags, method, crc32: crc, compressedSize: compSize, uncompressedSize: uncompSize, localOffset, data: null });
    p += 46 + nameLen + extraLen + commentLen;
  }

  for (const e of entries) {
    if (readU32(buf, e.localOffset) !== 0x04034b50) {
      errors.push(`入口 ${e.name} 本地文件头签名错误`);
      continue;
    }
    const lMethod = readU16(buf, e.localOffset + 8);
    const lCrc = readU32(buf, e.localOffset + 14);
    const lComp = readU32(buf, e.localOffset + 18);
    const lNameLen = readU16(buf, e.localOffset + 26);
    const lExtraLen = readU16(buf, e.localOffset + 28);
    if (lMethod !== e.method) errors.push(`入口 ${e.name} 压缩方法不一致`);
    if (lCrc !== e.crc32) errors.push(`入口 ${e.name} CRC32 不一致`);
    if (lComp !== e.compressedSize) errors.push(`入口 ${e.name} 压缩大小不一致`);
    const dataStart = e.localOffset + 30 + lNameLen + lExtraLen;
    const data = buf.subarray(dataStart, dataStart + e.compressedSize);
    if (e.method === 0 && data.length !== e.uncompressedSize) {
      errors.push(`入口 ${e.name} STORED 大小不符`);
    }
    if (crc32(data) !== e.crc32) errors.push(`入口 ${e.name} CRC32 校验失败`);
    e.data = data;
  }

  return { entries, errors };
}

export function zipEntryText(parsedZip, name) {
  const hit = parsedZip.entries.find((e) => e.name === name);
  if (!hit || !hit.data) return null;
  return utf8ToString(hit.data);
}

/** ZIP 字节 → data URL（下载链路需要 data URL 时使用；直接 Blob 写出不要绕这里） */
export function bytesToDataUrl(bytes, mimeType) {
  return `data:${mimeType};base64,${base64FromBytes(bytes)}`;
}

export function base64FromBytes(bytes) {
  if (typeof btoa === 'function') {
    let binary = '';
    const CHUNK = 8192;
    for (let i = 0; i < bytes.length; i += CHUNK) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
    }
    return btoa(binary);
  }
  return Buffer.from(bytes).toString('base64');
}

export function dataUrlToBytes(dataUrl) {
  if (dataUrl instanceof Uint8Array) return dataUrl;
  const base64 = String(dataUrl).split(',')[1];
  if (!base64) throw new Error('不是合法的 data URL');
  if (typeof atob === 'function') {
    const binary = atob(base64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  }
  return Uint8Array.from(Buffer.from(base64, 'base64'));
}
