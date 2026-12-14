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

// ============================================================
// DOS 日期/时间（ZIP 的时间字段不是 ISO，是 16 位打包的 DOS 格式）
//
//   时间: bit15-11 时, bit10-5 分, bit4-0 秒/2   → 秒只能表示偶数
//   日期: bit15-9 年-1980, bit8-5 月, bit4-0 日   → 月 1-12、日 1-31
//
// 上一轮这里写死了 0x21C1，理由是"避免 1980-01-00 这种非法日期"——
// 但 0x21C1 解码出来是 **1996 年第 14 月**，同样是非法日期（月字段 4 bit 塞了个 14）。
// 这是典型的"修一个非法值，顺手写出另一个非法值"：只检查 ZIP 签名和 CRC 的测试看不见它。
// 所以现在成对提供 encode/decode，并让测试**解码后**逐项断言年月日时分秒合法。
// ============================================================

/** ZIP(DOS) 时间可表示的最小/最大年份 */
export const DOS_YEAR_MIN = 1980;
export const DOS_YEAR_MAX = 1980 + 0x7f; // 2107

/**
 * 包内条目的默认时间戳。选**固定合法值**而不是"此刻"，有两个实际原因：
 *   1. 同一份输入必须产出逐字节相同的包，否则测试与"重下校验"都是薛定谔的；
 *   2. OOXML 真正给用户看的创建/修改时间在 docProps/core.xml 里（那里写的是导出的真实时刻），
 *      ZIP 条目的 mtime 只是文件系统元数据的兜底，不该喧宾夺主。
 * 需要真实时间戳时调用方传 options.mtime（会被 clamp 到 DOS 可表示范围）。
 */
export const DEFAULT_ZIP_MTIME_ISO = '2020-01-01T00:00:00.000Z';

/** Date | 毫秒 | ISO 字符串 → 毫秒；无法识别则返回 null */
export function toTimestamp(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isNaN(t) ? null : t;
  }
  const t = Date.parse(String(value));
  return Number.isNaN(t) ? null : t;
}

/**
 * 把时刻编码成 ZIP 的 (dosTime, dosDate)。
 * 越界会被 clamp（而不是写出非法值）：DOS 字段只能表示 1980-01-01 ~ 2107-12-31。
 * @returns {{dosTime:number, dosDate:number, clamped:boolean}}
 */
export function encodeDosDateTime(value) {
  let ts = toTimestamp(value);
  let clamped = false;
  if (ts === null) {
    ts = Date.parse(DEFAULT_ZIP_MTIME_ISO);
    clamped = true;
  }
  const d = new Date(ts);
  let year = d.getUTCFullYear();
  let month = d.getUTCMonth() + 1;
  let day = d.getUTCDate();
  if (year < DOS_YEAR_MIN || year > DOS_YEAR_MAX) {
    clamped = true;
    year = Math.min(Math.max(year, DOS_YEAR_MIN), DOS_YEAR_MAX);
    // 年份被挪动时，月/日保持合法即可（DOS 不表示世纪以外的信息，不做日历级修正）
    month = Math.min(Math.max(month, 1), 12);
    day = 1;
  }
  const dosDate = ((year - DOS_YEAR_MIN) << 9) | (month << 5) | day;
  // 秒取偶数（DOS 精度 2 秒）：奇数秒直接丢掉，不四舍五入到 60
  const second = Math.min(58, Math.floor(d.getUTCSeconds() / 2) * 2);
  const dosTime = (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (second / 2);
  return { dosTime, dosDate, clamped };
}

/** 解码 ZIP 的 (dosTime, dosDate)，用于测试与排查（不做任何"顺手修正"） */
export function decodeDosDateTime(dosDate, dosTime) {
  return {
    year: ((dosDate >> 9) & 0x7f) + DOS_YEAR_MIN,
    month: (dosDate >> 5) & 0xf,
    day: dosDate & 0x1f,
    hour: (dosTime >> 11) & 0x1f,
    minute: (dosTime >> 5) & 0x3f,
    second: (dosTime & 0x1f) * 2,
  };
}

/**
 * DOS 时间字段是否表示一个**真实存在的时刻**。
 * 光看签名/CRC 是查不出"13 月 42 日"的，所以这条必须单独判。
 * @returns {string|null} 错误描述；null 表示合法
 */
export function validateDosDateTime(dosDate, dosTime) {
  const dt = decodeDosDateTime(dosDate, dosTime);
  if (dt.year < DOS_YEAR_MIN || dt.year > DOS_YEAR_MAX) return `年份越界: ${dt.year}`;
  if (dt.month < 1 || dt.month > 12) return `月份非法: ${dt.month}`;
  if (dt.day < 1 || dt.day > 31) return `日期非法: ${dt.day}`;
  // 逐月天数（DOS 字段允许 1-31，但真实日历不允许 2 月 31 日）
  const daysInMonth = [31, (dt.year % 4 === 0 && dt.year % 100 !== 0) || dt.year % 400 === 0 ? 29 : 28,
    31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (dt.day > daysInMonth[dt.month - 1]) return `${dt.year}-${dt.month} 没有 ${dt.day} 日`;
  if (dt.hour > 23) return `小时非法: ${dt.hour}`;
  if (dt.minute > 59) return `分钟非法: ${dt.minute}`;
  if (dt.second > 58) return `秒非法: ${dt.second}`;
  return null;
}

// ============================================================
// 传统 ZIP（非 ZIP64）的硬上限
//
// 本项目**不实现 ZIP64**，也不实现 DEFLATE —— 油猴脚本里这两样都不值当。
// 但"不支持"必须表现为**明确报错**，而不是让 32 位字段静默溢出：
// 静默溢出的产物是"能下载、解压时报错、甚至悄悄少文件"，用户根本不知道少了什么。
// ============================================================
export const ZIP_LIMITS = Object.freeze({
  maxEntries: 0xffff,            // 中央目录条目数是 16 位
  maxNameBytes: 0xffff,          // 文件名字段长度是 16 位
  maxEntryBytes: 0xffffffff,     // 单个入口的压缩/未压缩大小是 32 位
  maxTotalBytes: 0xffffffff,     // 中央目录偏移量是 32 位
  maxCentralDirectoryBytes: 0xffffffff,
});

const NAME_CONTROL_RE = /[\u0000-\u001f\u007f]/;

/**
 * 校验入口名：必须是包内相对路径。
 * 拒绝的理由都是真实风险：绝对路径与 `..` 在解压时会写到包外目录
 * （这就是 mammoth 那条目录穿越公告的同类问题），反斜杠在不同解压器里
 * 会被当成文件名的一部分或分隔符，从而出现"同一个包两种目录树"。
 * @returns {string|null} 错误描述；null 表示合法
 */
export function validateEntryName(name) {
  if (typeof name !== 'string' || name === '') return '入口名为空';
  if (NAME_CONTROL_RE.test(name)) return '入口名含控制字符';
  const bytes = utf8Bytes(name).length;
  if (bytes > ZIP_LIMITS.maxNameBytes) return `入口名过长（${bytes} 字节 > ${ZIP_LIMITS.maxNameBytes}）`;
  if (name.startsWith('/') || name.startsWith('\\')) return `入口名不能是绝对路径: ${name}`;
  if (/^[a-zA-Z]:/.test(name)) return `入口名不能带盘符: ${name}`;
  if (name.includes('\\')) return `入口名不能含反斜杠（各解压器语义不一致）: ${name}`;
  if (name.includes(':')) return `入口名不能含冒号: ${name}`;
  if (name.endsWith('/')) return `目录入口暂不支持（本模块只打包文件）: ${name}`;
  const segments = name.split('/');
  for (const seg of segments) {
    if (seg === '' ) return `入口名含空路径段: ${name}`;
    if (seg === '.' || seg === '..') return `入口名不能含 . 或 ..（防止解压越界）: ${name}`;
  }
  return null;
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
 *
 * 输入：`files = [{name, data}]`，`data` 为 Uint8Array 或字符串（按 UTF-8 编码）；
 *       数组顺序即包内顺序。`options = {mtime}`，mtime 为 Date/毫秒/ISO 字符串，
 *       缺省用 DEFAULT_ZIP_MTIME_ISO（固定合法值，保证同一输入产出逐字节相同的包）。
 * 输出：Uint8Array（完整 ZIP 字节）。
 * 异常：以下情况**抛 Error 而不是静默截断/溢出**——
 *   入口不是数组、入口名为空、名字非法（见 validateEntryName）、同名入口、
 *   入口数超过 65535、单文件超过 4GB、包总大小超过 4GB（传统 ZIP 上限，本项目不做 ZIP64）。
 * @param {Array<{name:string, data:Uint8Array|string}>} files
 * @param {{mtime?:Date|number|string}} [options]
 * @returns {Uint8Array}
 */
export function createZip(files, options = {}) {
  if (!Array.isArray(files)) throw new TypeError('createZip 需要一个文件数组');
  const { dosTime, dosDate } = encodeDosDateTime(options.mtime || DEFAULT_ZIP_MTIME_ISO);
  const prepared = [];
  const seen = new Set();
  let totalBytes = 0;
  let centralBytes = 0;

  // 第一遍：全部校验 + 算长度。**必须整体预检**，否则写到一半才发现问题，
  // 要么产出半成品包，要么得回滚已经算好的偏移量。
  for (const file of files) {
    const rawName = file && file.name;
    if (typeof rawName !== 'string' || rawName === '') {
      throw new Error(`ZIP 入口缺少文件名（第 ${prepared.length + 1} 个）`);
    }
    const nameError = validateEntryName(rawName);
    if (nameError) throw new Error(`ZIP 入口非法：${nameError}`);
    // ZIP 规范不允许同名入口；重复名会让部分解压器只取第一个，
    // 表现为"日记少了一半"，所以这里直接拒绝而不是静默覆盖。
    if (seen.has(rawName)) throw new Error(`ZIP 入口名重复：${rawName}`);
    seen.add(rawName);

    const data = file.data instanceof Uint8Array ? file.data : utf8Bytes(String(file.data == null ? '' : file.data));
    const nameBytes = utf8Bytes(rawName);
    if (data.length > ZIP_LIMITS.maxEntryBytes) {
      throw new Error(`ZIP 单文件超过传统 ZIP 上限（${data.length} > ${ZIP_LIMITS.maxEntryBytes}）：${rawName}`);
    }
    prepared.push({ rawName, nameBytes, data, fileCrc: crc32(data) });
    // 本地头 30 字节 + 名字 + 数据；中央目录条目 46 字节 + 名字
    totalBytes += 30 + nameBytes.length + data.length;
    centralBytes += 46 + nameBytes.length;
    if (prepared.length > ZIP_LIMITS.maxEntries) {
      throw new Error(`ZIP 入口数超过传统 ZIP 上限 ${ZIP_LIMITS.maxEntries}（本项目不写 ZIP64）`);
    }
  }

  if (files.length > ZIP_LIMITS.maxEntries) {
    throw new Error(`ZIP 入口数超过传统 ZIP 上限 ${ZIP_LIMITS.maxEntries}（本项目不写 ZIP64）`);
  }
  if (totalBytes + centralBytes + 22 > ZIP_LIMITS.maxTotalBytes) {
    throw new Error(
      `ZIP 包总大小超过传统 ZIP 上限 4GB（约 ${(totalBytes / 1024 / 1024).toFixed(0)}MB），请分批导出（本项目不写 ZIP64）`
    );
  }
  if (centralBytes > ZIP_LIMITS.maxCentralDirectoryBytes) {
    throw new Error('ZIP 中央目录超过 4GB，无法写入（本项目不写 ZIP64）');
  }

  const entries = [];
  let offset = 0;
  for (const { rawName, nameBytes, data, fileCrc } of prepared) {
    const localHeader = new Uint8Array(30 + nameBytes.length);
    let lv = 0;
    localHeader[lv++] = 0x50; localHeader[lv++] = 0x4B; localHeader[lv++] = 0x03; localHeader[lv++] = 0x04;
    writeU16(localHeader, lv, 20); lv += 2; // 版本
    writeU16(localHeader, lv, 0x0800); lv += 2; // 标志位：bit11 = UTF-8 文件名（中文日记标题靠它）
    writeU16(localHeader, lv, 0); lv += 2;   // 压缩方法 0 = STORED
    writeU16(localHeader, lv, dosTime); lv += 2; // 修改时间（合法 DOS 值）
    writeU16(localHeader, lv, dosDate); lv += 2; // 修改日期（合法 DOS 值，见 encodeDosDateTime）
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
    writeU16(cdEntry, cv, dosTime); cv += 2;   // 时间（与本地头一致）
    writeU16(cdEntry, cv, dosDate); cv += 2;   // 日期（与本地头一致）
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
  if (cdStart > ZIP_LIMITS.maxTotalBytes) {
    throw new Error('ZIP 中央目录偏移量超出 32 位范围，拒绝写出（本项目不写 ZIP64）');
  }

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
/** 本模块写入时使用的压缩方法；其他值一律"明确报告"，不假装能读 */
const SUPPORTED_METHODS = new Set([0]);
const METHOD_NAMES = { 0: 'STORED', 8: 'DEFLATE', 12: 'BZIP2', 14: 'LZMA', 93: 'XZ', 98: 'PPMOD' };

export function parseZip(bytes) {
  const buf = bytes instanceof Uint8Array ? bytes : null;
  const errors = [];
  const result = { entries: [], errors, truncated: false, zip64: false };
  if (!buf) {
    // 明确报错而不是返回空结果：空 entries 会让调用方以为"包里没文件"，
    // 而真实原因是自己传错了类型（这类"失败被解读成空数据"的坑见 CODE_REVIEW P0-3）。
    errors.push('parseZip 需要 Uint8Array');
    return result;
  }

  // 从尾部找 EOCD（ZIP 允许尾部注释，所以要倒着扫）
  let eocd = -1;
  const minPos = Math.max(0, buf.length - 22 - 65535);
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (buf[i] === 0x50 && buf[i + 1] === 0x4B && buf[i + 2] === 0x05 && buf[i + 3] === 0x06) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) {
    errors.push('找不到 EOCD（结束中央目录记录）');
    return result;
  }

  const count = readU16(buf, eocd + 10);
  const cdSize = readU32(buf, eocd + 12);
  const cdOffset = readU32(buf, eocd + 16);
  // 0xffff / 0xffffffff 只是 ZIP64 的**哨兵值**：真正的 ZIP64 一定在 EOCD 前面带
  // "ZIP64 端到端记录定位器"（签名 0x07064b50）。只看哨兵会把
  // "刚好 65535 个入口"这种合法传统包误判成 ZIP64（H.3 就是这么被抓出来的）。
  const hasZip64Locator = eocd >= 20 && readU32(buf, eocd - 20) === 0x07064b50;
  if (hasZip64Locator) {
    result.zip64 = true;
    errors.push('这是 ZIP64 包，本模块只读写传统 ZIP（不实现 ZIP64），拒绝解析');
    return result;
  }
  if (cdOffset > buf.length || cdOffset + cdSize > buf.length) {
    errors.push(`中央目录范围越界（offset=${cdOffset}, size=${cdSize}, 文件长度=${buf.length}）`);
    return result;
  }

  /** 越界检查：任何"按长度字段取子串"之前都要过这一关，否则损坏输入会让读取越过末尾 */
  const inBounds = (start, len, label) => {
    if (!Number.isInteger(start) || !Number.isInteger(len) || start < 0 || len < 0 || start + len > buf.length) {
      errors.push(`${label} 越界（start=${start}, len=${len}, 文件长度=${buf.length}）`);
      result.truncated = true;
      return false;
    }
    return true;
  };

  const entries = [];
  let p = cdOffset;
  const cdEnd = cdOffset + cdSize;
  for (let n = 0; n < count; n++) {
    if (!inBounds(p, 46, `第 ${n + 1} 个中央目录条目`)) break;
    if (readU32(buf, p) !== 0x02014b50) {
      errors.push(`第 ${n + 1} 个中央目录条目签名错误`);
      result.truncated = true;
      break;
    }
    const flags = readU16(buf, p + 8);
    const method = readU16(buf, p + 10);
    const dosTime = readU16(buf, p + 12);
    const dosDate = readU16(buf, p + 14);
    const crc = readU32(buf, p + 16);
    const compSize = readU32(buf, p + 20);
    const uncompSize = readU32(buf, p + 24);
    const nameLen = readU16(buf, p + 28);
    const extraLen = readU16(buf, p + 30);
    const commentLen = readU16(buf, p + 32);
    const localOffset = readU32(buf, p + 42);
    if (!inBounds(p, 46 + nameLen, `第 ${n + 1} 个条目的文件名`)) break;
    const name = utf8ToString(buf.subarray(p + 46, p + 46 + nameLen));
    const dateError = validateDosDateTime(dosDate, dosTime);
    if (dateError) errors.push(`入口 ${name} 的 DOS 时间非法：${dateError}`);
    if (!SUPPORTED_METHODS.has(method)) {
      errors.push(`入口 ${name} 使用不支持的压缩方法 ${method}（${METHOD_NAMES[method] || '未知'}）：本模块只写/读 STORED`);
    }
    entries.push({
      name, flags, method, dosTime, dosDate, dateError, crc32: crc,
      compressedSize: compSize, uncompressedSize: uncompSize, localOffset, data: null,
    });
    p += 46 + nameLen + extraLen + commentLen;
    if (p > cdEnd) {
      errors.push(`中央目录条目总长度超出声明的中央目录范围（第 ${n + 1} 个之后）`);
      result.truncated = true;
      break;
    }
  }
  if (p !== cdEnd && !result.truncated) {
    errors.push(`中央目录实际长度 ${p - cdOffset} 与 EOCD 声明的 ${cdSize} 不符`);
  }

  for (const e of entries) {
    if (!inBounds(e.localOffset, 30, `入口 ${e.name} 的本地文件头`)) continue;
    if (readU32(buf, e.localOffset) !== 0x04034b50) {
      errors.push(`入口 ${e.name} 本地文件头签名错误`);
      continue;
    }
    const lMethod = readU16(buf, e.localOffset + 8);
    const lDosTime = readU16(buf, e.localOffset + 10);
    const lDosDate = readU16(buf, e.localOffset + 12);
    const lCrc = readU32(buf, e.localOffset + 14);
    const lComp = readU32(buf, e.localOffset + 18);
    const lUncomp = readU32(buf, e.localOffset + 22);
    const lNameLen = readU16(buf, e.localOffset + 26);
    const lExtraLen = readU16(buf, e.localOffset + 28);
    if (lMethod !== e.method) errors.push(`入口 ${e.name} 压缩方法不一致`);
    if (lCrc !== e.crc32) errors.push(`入口 ${e.name} CRC32 不一致`);
    if (lComp !== e.compressedSize) errors.push(`入口 ${e.name} 压缩大小不一致`);
    // 本地头与中央目录的时间字段必须一致：不一致时不同解压器取的文件 mtime 会不一样
    if (lDosDate !== e.dosDate || lDosTime !== e.dosTime) {
      errors.push(`入口 ${e.name} 本地头与中央目录的 DOS 时间不一致（local=${lDosDate}/${lDosTime}, central=${e.dosDate}/${e.dosTime}）`);
    }
    const lDateError = validateDosDateTime(lDosDate, lDosTime);
    if (lDateError) errors.push(`入口 ${e.name} 本地头 DOS 时间非法：${lDateError}`);
    if (lUncomp !== e.uncompressedSize) errors.push(`入口 ${e.name} 未压缩大小不一致`);
    const dataStart = e.localOffset + 30 + lNameLen + lExtraLen;
    if (!inBounds(dataStart, e.compressedSize, `入口 ${e.name} 的数据区`)) continue;
    const data = buf.subarray(dataStart, dataStart + e.compressedSize);
    if (e.method === 0 && data.length !== e.uncompressedSize) {
      errors.push(`入口 ${e.name} STORED 大小不符（读到 ${data.length}，声明 ${e.uncompressedSize}）`);
    }
    if (crc32(data) !== e.crc32) errors.push(`入口 ${e.name} CRC32 校验失败`);
    e.data = data;
  }

  return { entries, errors, truncated: result.truncated, zip64: result.zip64 };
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
