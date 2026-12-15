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

// 偏好类键必须与存档键**分前缀**（面板折叠状态、上次字段/格式选择…）。
// 共用 STORAGE_PREFIX 的话，listStateKeys() 会把 "…state:panel-collapsed" 当成一份断点存档
// 列出来（进而让"检测到未完成任务"的提示误报），e2e 的存档残留断言也会被污染。
export const PREF_PREFIX = 'douban_media_export_pref';

/** 偏好键名（唯一出口，避免各处自己拼字符串） */
export function getPreferenceKey(name) {
  return `${PREF_PREFIX}:${name}`;
}

/** 默认 checkpoint：每 20 条，或距上次写入超过 3 秒 */
export const CHECKPOINT_ITEM_INTERVAL = 20;
export const CHECKPOINT_TIME_INTERVAL_MS = 3000;

/** 持久化降级阶梯（从轻到重的反向：先试 full，失败再降级） */
export const PERSIST_LEVELS = ['full', 'lite', 'minimal'];

/**
 * lite 级剥离的字段：这些字段体积最大（详情页原始信息、Markdown 正文、纯文本正文），
 * 但对"续抓索引"不是必需的。JSON 备份走内存里的完整条目，不受影响。
 *
 * ⚠️ 例外：广播（broadcast）。书影音条目的正文可以从详情页**再抓回来**，
 * 而广播的正文只存在于列表页 —— 剥离它就等于"续抓完成后导出一份没有内容的广播"，
 * 用户无法通过重抓找回（原帖可能已被删除）。所以广播正文改为**截断保留**，
 * 见 BROADCAST_BODY_* 与 slimItem 里的分支。
 */
export const LITE_EXCLUDED_FIELDS = ['rawInfo', 'bodyMarkdown', 'bodyText', 'intro'];

/** 广播正文在各档位的保留上限（字符）。数值来自"一条广播通常在几百字以内"：
 *  4000 字已覆盖绝大多数长文，又能让 1000 条广播的 lite 载荷保持在 MB 以下。 */
export const BROADCAST_BODY_KEEP = { full: Infinity, lite: 4000, minimal: 300 };
/** 截断标记字段：导出层/用户据此知道这条正文不完整（绝不静默冒充全文） */
export const BROADCAST_BODY_TRUNCATED_FIELD = 'bodyTruncated';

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
  // 广播流程元数据补齐形状：手改/旧版存档缺这块时给空壳，而不是让下游到处判 undefined
  if (result.state.broadcast && typeof result.state.broadcast === 'object') {
    if (!Array.isArray(result.state.broadcast.pages)) result.state.broadcast.pages = [];
  }
  // 一键备份任务表同理：缺 tasks 数组时给空壳，normalizeBackupTasks 会按当前定义补齐
  if (result.state.backup && typeof result.state.backup === 'object') {
    if (!Array.isArray(result.state.backup.tasks)) result.state.backup.tasks = [];
  }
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
  const isBroadcast = resolveItemMediaType(item) === 'broadcast';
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
    if (isBroadcast && item.bodyMarkdown) {
      const cap = BROADCAST_BODY_KEEP.minimal;
      const body = String(item.bodyMarkdown);
      out.bodyMarkdown = truncateChars(body, cap);
      if (out.bodyMarkdown.length < body.length) out[BROADCAST_BODY_TRUNCATED_FIELD] = true;
    }
    out.persistLevel = 'minimal';
    return out;
  }
  // level === 'lite'
  const out = {};
  Object.keys(item).forEach((field) => {
    if (LITE_EXCLUDED_FIELDS.includes(field)) {
      // 广播正文走截断保留（理由见 LITE_EXCLUDED_FIELDS 上方注释）
      if (isBroadcast && field === 'bodyMarkdown' && item.bodyMarkdown) {
        const cap = BROADCAST_BODY_KEEP.lite;
        const body = String(item.bodyMarkdown);
        out.bodyMarkdown = truncateChars(body, cap);
        if (out.bodyMarkdown.length < body.length) out[BROADCAST_BODY_TRUNCATED_FIELD] = true;
      }
      return;
    }
    out[field] = item[field];
  });
  out.persistLevel = 'lite';
  return out;
}

/**
 * 各档保留多少页的"翻页证据"。
 *
 * 上限的依据是 decideStopPaging 只需要**最后连续 N 页**（默认 N=2）来判断早停，
 * 再多留纯属浪费配额；但也不能只留 1 页 —— 那样降级一次就把判定依据削没了，
 * 于是第 2 页之后永远攒不够证据，用户只能一页页翻到底。
 */
export const FLOW_PAGE_KEEP = { full: 60, lite: 4, minimal: 3 };

/**
 * 流程元数据（时间筛选范围 + 每页证据）的降级视图。
 * 非广播流程没有这块，返回 null 让调用方直接省略字段（旧存档形状不变）。
 */
export function toPersistedFlow(flow, level = 'full') {
  if (!flow || typeof flow !== 'object') return null;
  const keep = FLOW_PAGE_KEEP[level] ?? FLOW_PAGE_KEEP.full;
  const pages = Array.isArray(flow.pages) ? flow.pages.slice(-keep) : [];
  const out = { pages };
  if (flow.filter) out.filter = flow.filter;
  if (flow.filterLabel) out.filterLabel = flow.filterLabel;
  if (flow.stoppedReason) out.stoppedReason = flow.stoppedReason;
  return out;
}

/** 备份任务表要落盘的字段（进度语义全在这里，条目本体另有 items 存） */
const BACKUP_TASK_FIELDS = ['key', 'label', 'kind', 'media', 'mode', 'host', 'path', 'people', 'url', 'status', 'pages', 'items', 'added', 'duplicates', 'failedPages', 'error', 'stoppedBy', 'startedAt', 'finishedAt'];
/** 存储吃紧时只留续跑必需的字段（label/host/path 能从任务定义重建） */
const BACKUP_TASK_FIELDS_SLIM = ['key', 'media', 'mode', 'url', 'status', 'pages', 'items', 'added', 'duplicates', 'failedPages', 'error', 'stoppedBy'];

/**
 * 一键备份任务表的降级视图。
 *
 * 为什么必须显式写进持久化白名单（R5-3 是同一类缺陷，不该在同一个坑里摔两次）：
 * toPersistedState 是**重新组对象**而不是浅拷贝 state，没列出的字段落盘时凭空消失。
 * 备份的断点信息（哪一类抓到第几页）一丢，"下次从断点继续"就退化成"下次从头再抓"，
 * 而单轮内存测试永远看不见这件事——只在用户关掉标签页再回来时才炸。
 *
 * lite/minimal 保留**全部任务键**：少一个键等于告诉续跑逻辑"这类从没跑过"，
 * 于是整类重抓；裁掉的只是可重建的展示字段。
 */
export function toPersistedBackup(backup, level = 'full') {
  if (!backup || typeof backup !== 'object') return null;
  if (!Array.isArray(backup.tasks)) return null;
  const fields = level === 'full' ? BACKUP_TASK_FIELDS : BACKUP_TASK_FIELDS_SLIM;
  const tasks = backup.tasks.map((t) => {
    if (!t || typeof t !== 'object') return null;
    const out = {};
    for (const field of fields) if (t[field] !== undefined) out[field] = t[field];
    return out;
  }).filter(Boolean);
  const out = { tasks };
  if (backup.scope && typeof backup.scope === 'object') out.scope = backup.scope;
  if (backup.filter) out.filter = backup.filter;
  if (backup.filterLabel) out.filterLabel = backup.filterLabel;
  if (backup.startedAt) out.startedAt = backup.startedAt;
  if (backup.skippedByFilter) out.skippedByFilter = Number(backup.skippedByFilter) || 0;
  return out;
}

export function toPersistedState(state, level = 'full') {
  const items = (state.items || []).map((item) => slimItem(item, level));
  const flow = toPersistedFlow(state.broadcast, level);
  const backup = toPersistedBackup(state.backup, level);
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
    // 广播流程专用（时间筛选 + 早停证据）；其它流程这里是 undefined，字段直接不写
    ...(flow ? { broadcast: flow } : {}),
    // 一键备份专用（任务表 + 范围 + 时间筛选）；其它流程是 null → 不写字段，旧存档形状不变
    ...(backup ? { backup } : {}),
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
 * storage 可以是真实 localStorage（只有 length + key(i)）或测试里的 Map 型假对象（有 keys()）。
 */

/**
 * 枚举存储里所有键。
 *
 * 真实 `localStorage` **没有** `keys()` 方法——它只有 `length` 和 `key(i)`。
 * 早先这里只认 `keys()`，于是 listStateKeys() 在浏览器里**永远返回空数组**，
 * 只在测试假对象上"能跑"：注入式 Map 型 storage 有 keys()，真环境没有。
 * 这是"测试替身 ≠ 真实依赖"的典型缺陷，靠读代码看不出来，只有拿 localStorage 形状的
 * 假对象去跑才会暴露。
 */
export function enumerateStorageKeys(storage) {
  if (!storage) return [];
  if (typeof storage.keys === 'function') {
    try {
      return Array.from(storage.keys() || []).map(String);
    } catch (_) {
      /* 落到 Web Storage 的枚举方式 */
    }
  }
  if (typeof storage.key === 'function' && typeof storage.length === 'number') {
    const out = [];
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i);
      if (k != null) out.push(String(k));
    }
    return out;
  }
  return [];
}

export function listStateKeys(storage) {
  return enumerateStorageKeys(storage)
    .filter((k) => String(k).startsWith(`${STORAGE_PREFIX}:`))
    // 双重保险：即使有历史版本把偏好写进了 state 前缀，也不把它当存档
    .filter((k) => !PREF_BLACKLIST.includes(String(k).slice(STORAGE_PREFIX.length + 1)));
}

/** 旧版本曾写在 state 前缀下的偏好键（迁移期兼容，见 CODE_REVIEW.md 阶段 3 记录） */
export const PREF_BLACKLIST = ['panel-collapsed', 'overlay-collapsed', 'field-prefs', 'format-prefs'];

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

/**
 * 串行化包装（阶段 3 抓取并发引入的必需品）。
 *
 * 为什么需要：断点存档是 read-modify-write（merge 进 state → JSON.stringify → setItem）。
 * 串行抓取时天然互斥，一旦允许并发补抓详情页，两条泳道就可能同时读到旧 state 再各自写回，
 * 后写的把先写的**整档覆盖**掉（丢条目，而不是丢一列）。
 *
 * 语义（两条都是契约，test_state G.1/G.7 守着）：
 *   1. 任意时刻最多一个任务在跑；期间新来的请求只保留"最后一个"（合并相邻重复写）。
 *   2. **run() 的 Promise 一定要等到队列彻底清空才 resolve**，包括"我是被排队的那个"的情况。
 *      这条不是吹毛求疵：抓取结束时先 await 最后一次 checkpoint、再 clearState()，
 *      如果 run() 在"只是把参数挂上队"时就 resolve，那次写入会落在 clearState 之后，
 *      已清空的存档被重新写回去 → 下次进页面误弹"恢复/重新开始"（e2e E2E.2/E2E.13 抓到过）。
 * 永不 reject —— 存档失败由调用方决定怎么提示。
 *
 * @param {(arg:any)=>Promise<any>|any} task
 * @returns {{run:(arg?:any)=>Promise<any>, pending:()=>boolean, stats:()=>object}}
 */
export function createSerializedTask(task) {
  if (typeof task !== 'function') throw new TypeError('createSerializedTask 需要函数');
  let running = false;
  // 注意：不能用 "trailing === null" 当"没有待办"的哨兵 —— 无参调用 run() 是合法用法
  // （test_state G.3/G.4 就是被这个坑绊住的：任务一次都没执行，lastError 永远是 null）。
  let hasTrailing = false;
  let trailingArg;
  let started = 0;
  let completed = 0;
  let coalesced = 0;
  let lastError = null;

  const drain = async () => {
    while (hasTrailing) {
      const arg = trailingArg;
      hasTrailing = false;
      trailingArg = undefined;
      try {
        const r = task(arg);
        if (r && typeof r.then === 'function') await r;
        completed += 1;
      } catch (error) {
        lastError = String((error && error.message) || error);
      }
    }
    running = false;
  };

  let chain = Promise.resolve();
  return {
    run(arg) {
      started += 1;
      if (running && hasTrailing) coalesced += 1; // 已有排队的中间态被合并掉
      // 顺序很重要：必须先把参数挂上队，再启动 drain。
      // drain() 的 while 判定在**同步进入时**就会执行一次，反过来写会导致第一次任务被跳过
      // （test_state G.3/G.5 就是被这个顺序坑到的）。
      trailingArg = arg;
      hasTrailing = true;
      if (!running) {
        running = true;
        chain = drain();
      }
      // 返回 chain：resolve 时本次参数要么已执行、要么已被更新的一份取代，
      // 绝不会"返回了但队列里还留着一写"（见 G.7）。
      return chain.then(() => undefined);
    },
    pending: () => hasTrailing || running,
    stats: () => ({ started, completed, coalesced, lastError }),
  };
}

/** 供 UI 显示的媒体类型（与 export-pure 保持同源，避免第三套实现）。 */
export function stateMediaLabel(item) {
  return resolveItemMediaType(item) || 'unknown';
}
