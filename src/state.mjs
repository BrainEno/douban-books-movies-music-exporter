// 豆瓣书影音导出工具 - 断点状态持久化模块
//
// 本模块只依赖"注入进来的 storage 适配器"（生产环境传 localStorage，测试传 Map 的包装），
// 因此可以在 Node 中直接导入测试，不需要 DOM、不需要复制生产实现。
//
// 它解决的是 CODE_REVIEW.md 的 P0-6：
//   旧实现 saveState() 在 catch 里 `throw error`，而 checkpoint 调用不在 try/catch 内，
//   于是 localStorage 写满（QuotaExceededError）会让**整次导出前功尽弃**，
//   并且已经抓到的详情页数据一条都不留在进度里，刷新后要从头再抓一遍。
//
// 新契约（阶段 1 起生效）：
//   1. 持久化失败**永不抛错**，只返回 { ok:false, error }，导出流程继续；
//   2. 写入前按"降级阶梯"压缩载荷（full → lite → minimal），能存多少存多少，
//      至少保住「哪些条目已抓完」这份索引，避免刷新后重复抓取；
//   3. checkpoint 节流：每 N 条或每 T 毫秒才写一次，避免 O(n²) 的全量 JSON.stringify；
//   4. 载荷里记录 persistLevel / degradedAt，UI 与导出结果可以据此提示用户。
//
// 约定：`media` 是媒体类型的唯一真源（见 export-pure.mjs 的同名说明）。

import { resolveItemMediaType, withMediaTypeAliases } from './export-pure.mjs';

// ============================================================
// 常量
// ============================================================

export const STORAGE_PREFIX = 'douban_media_export_state';

/** 默认 checkpoint：每 20 条，或距上次写入超过 3 秒 */
export const CHECKPOINT_ITEM_INTERVAL = 20;
export const CHECKPOINT_TIME_INTERVAL_MS = 3000;

/** 持久化降级阶梯（从轻到重的反向：先试 full，失败再降级） */
export const PERSIST_LEVELS = ['full', 'lite', 'minimal'];

/**
 * lite 级剥离的字段：这些字段体积最大（详情页原始信息、Markdown 正文、纯文本正文），
 * 但对"续抓索引"不是必需的。JSON 备份走内存里的完整条目，不受影响。
 */
export const LITE_EXCLUDED_FIELDS = ['rawInfo', 'bodyMarkdown', 'bodyText', 'intro'];

/**
 * minimal 级只保留这些字段——够用来做两件事：**续抓去重**（media + subjectId + fetchStatus）
 * 和**给用户看进度**（标题）。因此刻意不带 mode/markedAt/myRating 等可再抓的字段：
 * 保留 link 是为了"即使只剩 minimal 档，导出的那几行也还能点回豆瓣"。
 * 档位必须严格递减（minimal < lite < full），否则"降级重试"毫无意义。
 */
export const MINIMAL_FIELDS = [
  'media',
  'subjectId',
  'title',
  'link',
  'fetchStatus',
  'fetchError',
  'persistLevel',
];

/** minimal 级的字段截断长度（标题/错误信息都可能很长） */
export const MINIMAL_TITLE_MAX = 40;
export const MINIMAL_ERROR_MAX = 40;

// ============================================================
// 键名与状态形状
// ============================================================

export function getStorageKey(sourceId, media, mode) {
  return `${STORAGE_PREFIX}:${sourceId}:${media}:${mode}`;
}

export function createNewState(sourceId, media, mode, now = () => Date.now()) {
  return {
    runId: `${now()}_${Math.random().toString(36).slice(2, 10)}`,
    sourceId,
    media,
    mode,
    createdAt: new Date(now()).toISOString(),
    updatedAt: new Date(now()).toISOString(),
    items: [],
    visitedStarts: [],
    persistLevel: 'full',
    storageWarning: '',
  };
}

/**
 * 校验从 localStorage 读回来的状态。
 * 返回 null 表示"没有可用状态"（调用方应新建），
 * 返回 { valid:false, reason } 表示结构损坏（调用方应提示重新开始）。
 */
export function validatePersistedState(parsed) {
  if (parsed === null || parsed === undefined) return { valid: false, reason: 'empty' };
  if (typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { valid: false, reason: 'not-an-object' };
  }
  if (!Array.isArray(parsed.items)) return { valid: false, reason: 'items-not-array' };
  if (!Array.isArray(parsed.visitedStarts)) {
    return { valid: false, reason: 'visitedStarts-not-array' };
  }
  if (!parsed.sourceId || !parsed.media || !parsed.mode) {
    return { valid: false, reason: 'missing-identity' };
  }
  return { valid: true, state: parsed };
}

/** 读取状态；返回 null 表示无状态或状态不可用（损坏时通过 onCorrupted 回调告知原因）。 */
export function readState(storage, key, { onCorrupted } = {}) {
  let raw;
  try {
    raw = storage.getItem(key);
  } catch (error) {
    if (onCorrupted) onCorrupted({ reason: 'read-failed', error });
    return null;
  }
  if (!raw) return null;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    if (onCorrupted) onCorrupted({ reason: 'json-parse-failed', error });
    return null;
  }
  const result = validatePersistedState(parsed);
  if (!result.valid) {
    if (onCorrupted) onCorrupted({ reason: result.reason });
    return null;
  }
  // 读回来的条目补齐 media / mediaType，兼容历史存档（旧存档里日记条目只有 mediaType）
  result.state.items = (result.state.items || []).map((item) => withMediaTypeAliases(item));
  if (!result.state.persistLevel) result.state.persistLevel = 'full';
  return result.state;
}

// ============================================================
// 载荷压缩（降级阶梯）
// ============================================================

/** 按码点截断，绝不切坏 emoji 代理对（与 note-parser 的文件名清理同一原则）。 */
function truncateChars(value, max) {
  const chars = Array.from(String(value ?? ''));
  if (chars.length <= max) return chars.join('');
  return chars.slice(0, max).join('');
}

export function slimItem(item, level) {
  if (level === 'full') return item;
  if (level === 'minimal') {
    const out = {};
    MINIMAL_FIELDS.forEach((field) => {
      if (item[field] === undefined) return;
      if (field === 'title') {
        out.title = truncateChars(String(item.title), MINIMAL_TITLE_MAX);
        return;
      }
      if (field === 'link') {
        out.link = truncateChars(String(item.link), 120);
        return;
      }
      if (field === 'fetchError') {
        out.fetchError = truncateChars(String(item.fetchError), MINIMAL_ERROR_MAX);
        return;
      }
      out[field] = item[field];
    });
    out.persistLevel = 'minimal';
    return out;
  }
  // level === 'lite'
  const out = {};
  Object.keys(item).forEach((field) => {
    if (LITE_EXCLUDED_FIELDS.includes(field)) return;
    out[field] = item[field];
  });
  out.persistLevel = 'lite';
  return out;
}

export function toPersistedState(state, level = 'full') {
  const items = (state.items || []).map((item) => slimItem(item, level));
  return {
    runId: state.runId,
    sourceId: state.sourceId,
    media: state.media,
    mode: state.mode,
    createdAt: state.createdAt,
    updatedAt: state.updatedAt || new Date().toISOString(),
    items,
    visitedStarts: [...(state.visitedStarts || [])],
    persistLevel: level,
    storageWarning: state.storageWarning || '',
  };
}

export function isQuotaError(error) {
  const name = String((error && error.name) || '');
  const message = String((error && error.message) || error || '');
  return (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    /quota|storage.*full|exceed/i.test(message)
  );
}

/**
 * 写入状态，永不抛错。
 *
 * 依次尝试 full → lite → minimal 三档载荷；某一档写入成功即返回，
 * 并把实际落盘的档位写回内存 state（`state.persistLevel`），供 UI 与后续导出判断。
 * 三档都失败（例如 storage 完全不可用）时返回 ok:false，调用方只需提示用户，
 * **导出流程继续**（内存里的数据仍然完整，本次导出照常产文件）。
 */
export function persistState(storage, key, state, { levels = PERSIST_LEVELS, logger = null } = {}) {
  const attempts = [];
  let lastRejectedBytes = 0;
  for (const level of levels) {
    const payload = toPersistedState(state, level);
    let serialized;
    try {
      serialized = JSON.stringify(payload);
    } catch (error) {
      attempts.push({ level, ok: false, stage: 'stringify', error });
      continue;
    }
    if (lastRejectedBytes > 0 && serialized.length >= lastRejectedBytes) {
      // 这一档并不比刚被拒的载荷更小，重试它只会再失败一次
      attempts.push({ level, ok: false, stage: 'skip', bytes: serialized.length, reason: 'not-smaller' });
      continue;
    }
    try {
      storage.setItem(key, serialized);
      attempts.push({ level, ok: true, stage: 'setItem', bytes: serialized.length });
      state.persistLevel = level;
      if (logger && level !== 'full') {
        logger('persist-degraded', `进度以 ${level} 档保存（${serialized.length} 字节）`);
      }
      return { ok: true, level, bytes: serialized.length, attempts };
    } catch (error) {
      lastRejectedBytes = Math.max(lastRejectedBytes, serialized.length);
      attempts.push({
        level,
        ok: false,
        stage: 'setItem',
        bytes: serialized.length,
        error,
        quota: isQuotaError(error),
      });
      // 非配额类错误（如安全策略禁用 localStorage）继续降级没有意义，但仍不抛错
      if (!isQuotaError(error) && level === 'full') {
        // 试一次 minimal，尽量保住索引；再失败就放弃
      }
      continue;
    }
  }
  const last = attempts[attempts.length - 1];
  const error = last ? last.error : new Error('localStorage 不可用');
  if (logger) logger('persist-failed', `进度无法保存：${String(error && error.message ? error.message : error)}`);
  return { ok: false, level: null, error, attempts, quota: attempts.some((a) => a.quota) };
}

/** 删除状态，永不抛错。 */
export function removeState(storage, key, { logger = null } = {}) {
  try {
    storage.removeItem(key);
    return { ok: true };
  } catch (error) {
    if (logger) logger('clear-failed', String((error && error.message) || error));
    return { ok: false, error };
  }
}

/**
 * 列出同一站点残留的断点存档（用于清理入口 / 排查"为什么一直弹恢复框"）。
 * storage 需要提供 keys() 时才可用；没有则退化为 []。
 */
export function listStateKeys(storage) {
  if (!storage || typeof storage.keys !== 'function') return [];
  return storage.keys().filter((k) => String(k).startsWith(`${STORAGE_PREFIX}:`));
}

// ============================================================
// checkpoint 节流
// ============================================================

/**
 * 创建一个 checkpoint 判定器。
 * 规则：首次必写；此后「距上次写入新增 ≥ itemInterval 条」或「距上次写入 ≥ timeIntervalMs」才写；
 * 页面结束 / 导出前用 force 兜底写一次。
 */
export function createCheckpointPolicy({
  itemInterval = CHECKPOINT_ITEM_INTERVAL,
  timeIntervalMs = CHECKPOINT_TIME_INTERVAL_MS,
  now = () => Date.now(),
} = {}) {
  let lastWrittenAt = 0;
  let lastWrittenCount = -1;
  let writes = 0;

  return {
    shouldWrite(processedCount) {
      const count = Number(processedCount) || 0;
      if (lastWrittenCount < 0) return true; // 首条一定写，保证"刷新即有进度"
      if (count - lastWrittenCount >= itemInterval) return true;
      return now() - lastWrittenAt >= timeIntervalMs;
    },
    markWritten(processedCount) {
      lastWrittenAt = now();
      lastWrittenCount = Number(processedCount) || 0;
      writes += 1;
    },
    stats() {
      return { writes, lastWrittenAt, lastWrittenCount };
    },
    reset() {
      lastWrittenAt = 0;
      lastWrittenCount = -1;
      writes = 0;
    },
  };
}

/** 供 UI 显示的媒体类型（与 export-pure 保持同源，避免第三套实现）。 */
export function stateMediaLabel(item) {
  return resolveItemMediaType(item) || 'unknown';
}
