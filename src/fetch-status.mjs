// 豆瓣书影音导出工具 - 抓取状态语义单一真源（任务书 §一-6/7/8、§七）
//
// 真机上"书/影/音 1,797 条全是 pending、元数据全空"，用户据此判定"元数据抓取完全没工作"。
// 代码事实是：**两种完全不同的情况共用了同一个值** ——
//   · 排队还没轮到（真的没抓）            → pending
//   · 本轮按用户选择只备份列表页（关着「补全书影音详情页」跑完，
//     或选「重新打包不重抓」）            → 旧代码也留成 pending
// 于是产物里看不出这一轮到底做没做详情页请求，"抓取没工作"与"我没让它抓"长得一模一样。
//
// 本模块把五个状态的定义、对外中文口径、以及"失败绝不写成成功"的红线收到一处。
// 注意：这里只描述**详情页补抓**的状态，与「标记状态（想读/读过）」无关，别混用。

/** 五种取值，语义互斥且穷尽 */
export const FETCH_STATUSES = Object.freeze(['pending', 'running', 'completed', 'failed', 'skipped']);

/** 每个状态的准确含义（写进 MANIFEST / 导入指南，避免用户自己猜） */
export const FETCH_STATUS_MEANING = Object.freeze({
  pending: '已登记，尚未发起详情页请求（排队中或本轮未开始）',
  running: '详情页请求已发出但本轮未结束（刷新/关闭后视为未完成，续抓会重来）',
  completed: '详情页已抓取且解析成功，元数据可信',
  failed: '详情页抓取或解析失败，原因见「抓取错误」列；绝不用空值冒充成功',
  skipped: '本轮按用户选择只备份列表页，未发起详情页请求；元数据为空是预期，不是故障',
});

/** 给人看的口径（Notion「抓取状态」列、导入指南都用它，不再显示裸英文） */
export const FETCH_STATUS_LABELS = Object.freeze({
  pending: '待补抓详情',
  running: '补抓中',
  completed: '已补详情',
  failed: '补抓失败',
  skipped: '仅列表页（未补详情）',
});

/**
 * 新旧排序：completed 最高。
 * skipped 高于 pending —— 它带着一个明确决定（"这轮就是不抓"），信息量比"还没轮到"大；
 * 但仍低于 failed/completed，这样续跑时真实请求的结果一定覆盖它。
 */
export const FETCH_STATUS_RANK = Object.freeze({
  unknown: -1,
  running: 0,
  pending: 0,
  skipped: 1,
  failed: 2,
  completed: 3,
});

/** 归一化：脏值/旧值一律降级为 pending，绝不凭空升级成 completed */
export function normalizeFetchStatus(value) {
  const v = String(value || '').trim().toLowerCase();
  return FETCH_STATUSES.includes(v) ? v : 'pending';
}

/** 中文口径（未知值降级成 pending 的说法，绝不显示裸英文） */
export function fetchStatusLabel(value) {
  return FETCH_STATUS_LABELS[normalizeFetchStatus(value)];
}

export function fetchStatusRank(value) {
  const v = normalizeFetchStatus(value);
  return FETCH_STATUS_RANK[v] ?? -1;
}

/**
 * 详情页是否已经抓过（续传/增量判定的唯一依据）。
 * 只有 completed 才算抓过：skipped/failed/pending 都得再抓，
 * 否则"只备列表"的那一批永远补不上元数据（正是 §七-3 要求的行为）。
 */
export function isDetailFetched(item) {
  return normalizeFetchStatus(item && item.fetchStatus) === 'completed';
}

/** 待补抓 = 需要发详情页请求的条目（含本轮主动跳过的） */
export function isDetailPending(item) {
  return !isDetailFetched(item);
}

/** 详情页补抓不适用的类型：日记/广播的内容不在 subject 详情页里，走各自的路径 */
export function isDetailEnrichable(item) {
  const media = String((item && (item.media || item.mediaType)) || '').toLowerCase();
  return media !== 'note' && media !== 'broadcast';
}

/**
 * 把"本轮没补抓"如实标成 skipped，而不是留成 pending。
 * 保护项：已 completed / 已 failed 的一律不动（真实请求的结果永远比"决定不抓"有信息量），
 *          日记与广播不动（它们不在这条路径上，标了反而是假信息）。
 * @returns {number} 实际改写条数
 */
export function markEnrichmentSkipped(items, reason = 'enrich_off') {
  let changed = 0;
  for (const item of items || []) {
    if (!item || !isDetailEnrichable(item)) continue;
    const status = normalizeFetchStatus(item.fetchStatus);
    if (status === 'completed' || status === 'failed') continue;
    item.fetchStatus = 'skipped';
    item.fetchSkipReason = reason;
    changed += 1;
  }
  return changed;
}

/** 补抓开始：写 running，让中断的条目在续传时被识别为"没抓完"而不是"抓过了" */
export function markEnrichmentRunning(item) {
  if (!item || !isDetailEnrichable(item)) return false;
  if (isDetailFetched(item)) return false;
  item.fetchStatus = 'running';
  return true;
}

/**
 * 只统计"走 subject 详情页补抓"的条目（书/影/音）。
 * 日记与广播的内容由各自链路抓取，它们的 fetchStatus 不属于"详情页补抓"这本账；
 * 混在一起会出现很误导人的结果：明明只是这轮没补详情页，账上却挂着几十个"待补抓 pending"。
 */
export function summarizeDetailStatuses(items) {
  return summarizeFetchStatuses((items || []).filter(isDetailEnrichable));
}

/**
 * 「抓不到」有两种，后果完全相反，绝不能共用一句话：
 *   · permanent 原帖已经没了或不对我开放（被删、仅作者可见、空壳）——
 *     重跑一万次也不会带回内容，叫用户"重新运行只补这些条目"是假承诺；
 *   · retryable 网络/风控/解析崩了——下次运行确实能补上。
 * 真机证据（2026-12-17 run-a-enrich-off）：广播的 90 条"补抓失败"里
 * 90 条全是前者（81 条空壳 + 9 条豆瓣自己写的"仅作者本人可见 / 已被删除"），
 * 而清单与说明文字把它们算成可重试的失败，用户据此重跑了一轮又一轮。
 */
export const PERMANENT_VISIBILITIES = Object.freeze(['deleted', 'empty', 'unavailable']);

const PERMANENT_ERROR_PATTERN =
  /(已删除|已被删除|已被作者删除|不可见|仅作者|仅.*可见|没有可提取的内容|无权访问|需要登录才能查看|原帖不存)/;

/**
 * 一条失败记录属于哪种。非 failed 的条目返回空串（不参与这本账）。
 * @param {{fetchStatus?:string, fetchError?:string, visibility?:string}} item
 * @returns {''|'permanent'|'retryable'}
 */
export function classifyFetchFailure(item) {
  if (!item) return '';
  if (normalizeFetchStatus(item.fetchStatus) !== 'failed') return '';
  if (item.fetchFailureKind === 'permanent' || item.fetchFailureKind === 'retryable') return item.fetchFailureKind;
  const visibility = String(item.visibility || '').trim().toLowerCase();
  if (PERMANENT_VISIBILITIES.includes(visibility)) return 'permanent';
  return PERMANENT_ERROR_PATTERN.test(String(item.fetchError || '')) ? 'permanent' : 'retryable';
}

/** 按状态分桶计数（MANIFEST / 导入指南 / 验收表都用这份账） */
export function summarizeFetchStatuses(items) {
  const counts = { pending: 0, running: 0, completed: 0, failed: 0, skipped: 0, unknown: 0 };
  const reasons = new Map();
  // 失败里再分"重抓有用"与"重抓没用"两类（见 classifyFetchFailure 的注释）
  const failureKinds = { permanent: 0, retryable: 0 };
  let total = 0;
  for (const item of items || []) {
    if (!item) continue;
    total += 1;
    const raw = String(item.fetchStatus || '').trim().toLowerCase();
    const key = FETCH_STATUSES.includes(raw) ? raw : 'unknown';
    counts[key] += 1;
    if (key === 'failed') {
      const reason = String(item.fetchError || '未记录原因').replace(/\s+/g, ' ').slice(0, 120);
      reasons.set(reason, (reasons.get(reason) || 0) + 1);
      const kind = classifyFetchFailure(item);
      if (kind) failureKinds[kind] += 1;
    }
  }
  const attempted = counts.completed + counts.failed + counts.running;
  return {
    counts,
    total,
    attempted,
    // 成功率只对"真的发过请求"的条目算；把没抓的算进分母等于自证失败
    successRate: attempted ? counts.completed / attempted : null,
    listOnly: counts.skipped,
    topReasons: [...reasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8),
    // 失败里"重抓能补回来"与"重抓也没用"各多少条；没有失败时都是 0
    failureKinds,
    // 不变量：分桶之和必须等于总数（测试会钉住，任何漏桶的改动都会变红）
    balanced:
      counts.pending + counts.running + counts.completed + counts.failed + counts.skipped + counts.unknown === total,
  };
}

/**
 * 给用户的一句话说明。要求：说清"为什么是空的"和"下一步怎么办"（§七-3）。
 * 空字符串 = 一切正常，不必打扰用户。
 */
export function fetchStatusNote(summary) {
  if (!summary) return '';
  const parts = [];
  if (summary.listOnly) {
    parts.push(
      `${summary.listOnly} 个条目的元数据为空，是因为本轮只备份了列表页（未发起详情页请求），不是抓取失败。` +
        '再跑一次并勾选「补全书影音详情页」即可增量补齐，已补过的条目不会重抓。',
    );
  }
  if (summary.counts.failed) {
    const kinds = summary.failureKinds || null;
    const permanent = kinds ? kinds.permanent : 0;
    const retryable = kinds ? kinds.retryable : 0;
    if (permanent && permanent === summary.counts.failed) {
      // 全是"原帖没了"：这时候叫用户重跑就是骗他白等
      parts.push(
        `${summary.counts.failed} 个条目抓不到内容，是原帖已被删除 / 仅作者本人可见 / 页面本身就是空壳（见「抓取错误」列与「可见性」列），重抓不会带回内容，不必为此重跑。`,
      );
    } else if (permanent && retryable) {
      parts.push(
        `${summary.counts.failed} 个条目抓取失败：其中 ${permanent} 条是原帖已删除或仅权限可见（重抓也没用），${retryable} 条可以重新运行补抓。`,
      );
    } else {
      parts.push(
        `${summary.counts.failed} 个条目的详情页抓取失败（原因见「抓取错误」列），重新运行只补这些条目。`,
      );
    }
  }
  if (summary.counts.pending || summary.counts.running) {
    parts.push(
      `${summary.counts.pending + summary.counts.running} 个条目还没抓完（排队中或被中断），下次运行会从断点继续。`,
    );
  }
  return parts.join(' ');
}

/** 人类可读账目（一行），用于 MANIFEST 摘要与面板提示 */
export function formatFetchSummary(summary) {
  if (!summary) return '';
  const c = summary.counts;
  const rate = summary.successRate === null ? '—' : `${Math.round(summary.successRate * 100)}%`;
  return `已补详情 ${c.completed} / 补抓失败 ${c.failed} / 仅列表页 ${c.skipped} / 待补抓 ${c.pending + c.running}（发过请求的条目成功率 ${rate}，共 ${summary.total} 条）`;
}
