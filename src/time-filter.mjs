// ============================================================
// 时间范围筛选（广播按年/按自定义日期导出）
//
// 为什么单独成模块：筛选必须在**数据层**发生，而不是在 UI 里隐藏行 ——
// 隐藏行的话用户仍然要等全部详情页抓完，导出的 JSON/CSV 里也还是有全部广播。
// 同时"翻到什么时候可以停"也必须由同一份边界判定来回答，否则
// UI 与抓取会各写一套比较逻辑，出现"页面上看不到了但仍一直翻页"的分裂行为。
//
// 时区口径（这是本轮最容易出错的地方，逐条写在测试里）：
//   豆瓣广播的时间是北京时间。ISO 字符串是 UTC 时刻，
//   直接 `iso.slice(0,10)` 比较日期会把 "2024-01-01 00:30 CST"（= 2023-12-31T16:30Z）
//   判成 2023 年，于是"导出 2024 年"永远少掉元旦凌晨的广播 —— 用户只会觉得"少了两条"。
//   所以比较一律先换算成**北京时间的日历日**（固定 +08:00，中国大陆 1991 年起无夏令时），
//   再按 YYYY-MM-DD 字符串比较：闭区间、边界日包含、不受运行机器时区影响。
// ============================================================

/** 时间筛选模式 */
export const TIME_FILTER_MODES = Object.freeze({
  ALL: 'all',        // 全部时间（默认）
  YEAR: 'year',      // 指定年份
  LAST_YEAR: 'last1y', // 最近一年
  LAST_3YEARS: 'last3y', // 最近三年
  CUSTOM: 'custom',  // 自定义起止
});

/** UI 下拉的唯一选项来源（避免面板与弹窗各写一份） */
export const TIME_FILTER_OPTIONS = Object.freeze([
  [TIME_FILTER_MODES.ALL, '全部时间'],
  [TIME_FILTER_MODES.LAST_YEAR, '最近一年'],
  [TIME_FILTER_MODES.LAST_3YEARS, '最近三年'],
  [TIME_FILTER_MODES.YEAR, '指定年份'],
  [TIME_FILTER_MODES.CUSTOM, '自定义日期范围'],
]);

const CN_OFFSET_MS = 8 * 3600 * 1000;

/**
 * ISO 时刻 → 北京时间的日历日（YYYY-MM-DD）。
 * @param {string|number|Date} value
 * @returns {string|null} 无法识别时返回 null（调用方必须显式处理"没有时间"）
 */
export function toCivilDateCn(value) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) return value.trim();
  const ms = toMillis(value);
  if (ms === null) return null;
  const cn = new Date(ms + CN_OFFSET_MS);
  const y = cn.getUTCFullYear();
  const m = String(cn.getUTCMonth() + 1).padStart(2, '0');
  const d = String(cn.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** ISO 时刻 → 北京时间的年份 */
export function toCivilYearCn(value) {
  const day = toCivilDateCn(value);
  return day ? Number(day.slice(0, 4)) : null;
}

function toMillis(value) {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isNaN(t) ? null : t;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const s = String(value).trim();
  if (!s) return null;
  // 只接受带时区信息或 ISO 日期时间的字符串；裸 YYYY-MM-DD 由调用方按"北京时间零点"处理
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : t;
}

/** 把 "YYYY-MM-DD" 按**北京时间零点/最后一毫秒**换算成 UTC 时刻 */
export function cnDayStartMs(day) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ''));
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const probe = Date.UTC(y, mo - 1, d, 0, 0, 0) - CN_OFFSET_MS;
  const back = toCivilDateCn(probe);
  return back === `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}` ? probe : null;
}

const CN_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * 校验并归一化用户输入的日期。
 * 支持 `YYYY-MM-DD`、`YYYY/MM/DD`、`YYYY.M.D`、`YYYYMMDD`、`YYYY-MM`（取该月首日）。
 * @returns {{ok:boolean, day?:string, error?:string, endOfMonth?:boolean}}
 *   day 归一成 YYYY-MM-DD；YYYY-MM 时 endOfMonth=true（调用方决定取月末还是首日）
 */
export function normalizeDateInput(input) {
  const raw = String(input === null || input === undefined ? '' : input).trim();
  if (!raw) return { ok: false, error: '日期为空' };
  let m = raw.match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/);
  if (m) {
    const day = `${m[1]}-${String(Number(m[2])).padStart(2, '0')}-${String(Number(m[3])).padStart(2, '0')}`;
    return cnDayStartMs(day) ? { ok: true, day } : { ok: false, error: `日期不存在：${raw}` };
  }
  m = raw.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m) {
    const day = `${m[1]}-${m[2]}-${m[3]}`;
    return cnDayStartMs(day) ? { ok: true, day } : { ok: false, error: `日期不存在：${raw}` };
  }
  m = raw.match(/^(\d{4})[-/.](\d{1,2})月?$/);
  if (m) {
    const mo = Number(m[2]);
    if (mo < 1 || mo > 12) return { ok: false, error: `月份非法：${raw}` };
    return { ok: true, day: `${m[1]}-${String(mo).padStart(2, '0')}-01`, endOfMonth: true };
  }
  m = raw.match(/^(\d{4})$/);
  if (m) return { ok: true, day: `${m[1]}-01-01`, endOfMonth: true, yearOnly: true };
  return { ok: false, error: `无法识别的日期：${raw}（请用 2024-05-01 这种写法）` };
}

/** 某年某月的最后一天（闰年由 Date 自己算，不手写规则） */
export function lastDayOfMonth(year, month) {
  const d = new Date(Date.UTC(year, month, 0));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

/**
 * 构造时间筛选器。
 *
 * @param {{mode?:string, year?:number|string, from?:string, to?:string,
 *          includeUndated?:boolean}} spec 用户的选择
 * @param {{now?:Date}} [options] now 注入用（测试可重复）
 * @returns {{
 *   mode:string, ok:boolean, error:string|null,
 *   fromDay:string|null, toDay:string|null,   // 闭区间的两端（北京时间日历日）
 *   label:string,                             // 给人看的描述
 *   accepts(item):boolean,
 *   decide(item):{in:boolean, reason:string},
 *   stats():{kept:number, dropped:number, undated:number}
 * }}
 *   无效输入的处置：ok=false + error 说明，**且 accepts() 一律返回 true**
 *   （筛选器坏掉时宁可全导出，也不要静默给用户一份空表）。
 */
export function createDateFilter(spec = {}, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date();
  const mode = spec.mode || TIME_FILTER_MODES.ALL;
  const includeUndated = spec.includeUndated === true;
  const stats = { kept: 0, dropped: 0, undated: 0 };

  let fromDay = null;
  let toDay = null;
  let error = null;
  let label = '全部时间';

  if (mode === TIME_FILTER_MODES.ALL) {
    label = '全部时间';
  } else if (mode === TIME_FILTER_MODES.YEAR) {
    const y = Number(spec.year);
    if (!Number.isInteger(y) || y < 1900 || y > 2200) {
      error = `年份无效：${spec.year}`;
    } else {
      fromDay = `${y}-01-01`;
      toDay = `${y}-12-31`;
      label = `${y} 年`;
    }
  } else if (mode === TIME_FILTER_MODES.LAST_YEAR || mode === TIME_FILTER_MODES.LAST_3YEARS) {
    const years = mode === TIME_FILTER_MODES.LAST_YEAR ? 1 : 3;
    const endDay = toCivilDateCn(now);
    // "最近 N 年"按日历年窗口算：从今天往前推 N 年（含今天）
    const startDate = new Date(now.getTime() + CN_OFFSET_MS);
    startDate.setUTCFullYear(startDate.getUTCFullYear() - years);
    fromDay = startDate.toISOString().slice(0, 10);
    toDay = endDay;
    label = `最近${years === 1 ? '一' : '三'}年（${fromDay} ~ ${toDay}）`;
  } else if (mode === TIME_FILTER_MODES.CUSTOM) {
    const fromInput = normalizeDateInput(spec.from);
    const toInput = normalizeDateInput(spec.to);
    // 起止允许只填一个：只填开始 = "某日之后全部"；只填结束 = "某日之前全部"
    if (!fromInput.ok && spec.from) error = `开始日期无效：${fromInput.error}`;
    else if (!toInput.ok && spec.to) error = `结束日期无效：${toInput.error}`;
    else if (!spec.from && !spec.to) error = '自定义范围至少需要填开始或结束日期';
    else {
      if (fromInput.ok) fromDay = fromInput.day;
      if (toInput.ok) {
        toDay = toInput.endOfMonth
          ? lastDayOfMonth(Number(toInput.day.slice(0, 4)), Number(toInput.day.slice(5, 7)))
          : toInput.day;
      }
      if (fromDay && toDay && fromDay > toDay) {
        // 起止填反是最常见的输入错误之一，明确报错而不是悄悄交换（交换会让用户以为筛选生效了）
        error = `开始日期 ${fromDay} 晚于结束日期 ${toDay}`;
      } else {
        label = `${fromDay || '不限'} ~ ${toDay || '不限'}`;
      }
    }
  } else {
    error = `未知的时间筛选模式：${mode}`;
  }

  const active = !error && Boolean(fromDay || toDay);

  function decide(item) {
    if (!active) return { in: true, reason: 'all' };
    const iso = item && (item.publishedAt || item.markedAt || item.date || item.time);
    const day = toCivilDateCn(iso);
    if (!day) {
      stats.undated += 1;
      // 没有发布时间（已删除/时间字段异常）时无法证明它在范围内：
      // 默认**排除**，但调用方必须能把 undated 数量显示给用户 —— 静默丢掉内容是最坏的结果。
      return { in: includeUndated, reason: 'undated' };
    }
    if (fromDay && day < fromDay) return { in: false, reason: 'before' };
    if (toDay && day > toDay) return { in: false, reason: 'after' };
    return { in: true, reason: 'in-range' };
  }

  return {
    mode,
    ok: !error,
    error,
    fromDay,
    toDay,
    label,
    active,
    includeUndated,
    stats: () => ({ ...stats }),
    accepts: (item) => decide(item).in,
    decide,
  };
}

/**
 * 按时间范围过滤条目（数据层，返回新数组）。
 * @returns {{kept:object[], dropped:object[], undated:object[], counts:{kept:number,dropped:number,undated:number}}}
 */
export function filterItemsByTime(items, filter) {
  const kept = [];
  const dropped = [];
  const undated = [];
  for (const item of items || []) {
    const d = filter.decide ? filter.decide(item) : { in: filter.accepts(item), reason: '' };
    if (d.in) kept.push(item);
    else {
      dropped.push(item);
      if (d.reason === 'undated') undated.push(item);
    }
  }
  return { kept, dropped, undated, counts: { kept: kept.length, dropped: dropped.length, undated: undated.length } };
}

/**
 * 决定"还要不要继续翻页"。
 *
 * 广播列表按时间倒序，理论上翻到早于开始日期的页就可以停。
 * 但**不能盲目假设顺序**：置顶/编辑时间/接口重叠都可能让某一页里混进较新的条目，
 * 已删除的广播甚至没有发布时间（无法判断范围）。因此规则是保守的：
 *
 *   只有"连续 N 页（默认 2）里所有条目都严格早于开始日期、且没有任何无时间/失败条目、
 *   并且确实存在更后一页"时才停止。
 *
 * @param {{filter:{active:boolean, fromDay:string|null, ok:boolean}, pages:object[][]}} input
 *        pages 是**已抓取**的各页条目（按页顺序）
 * @returns {{stop:boolean, reason:string, evidence:string}}
 */
export function decideStopPaging(input = {}) {
  const filter = input.filter || {};
  const pages = Array.isArray(input.pages) ? input.pages : [];
  if (!filter.active || !filter.fromDay) return { stop: false, reason: 'no-lower-bound', evidence: '' };
  const required = Number.isInteger(input.consecutivePages) && input.consecutivePages > 0 ? input.consecutivePages : 2;
  if (pages.length < required) {
    return { stop: false, reason: 'not-enough-pages', evidence: `已抓 ${pages.length} 页 < ${required}` };
  }
  const tail = pages.slice(-required);
  let evidence = '';
  for (let i = 0; i < tail.length; i++) {
    const items = tail[i] || [];
    if (!items.length) {
      // 空页交给"未识别到条目"的既有分支处理，这里不下停止结论
      return { stop: false, reason: 'empty-page', evidence: `倒数第 ${tail.length - i} 页为空` };
    }
    for (const it of items) {
      const rawTime = it && (it.publishedAt || it.markedAt);
      if (!rawTime) {
        return { stop: false, reason: 'undated-item-present', evidence: `第 ${i + 1} 页含无时间条目` };
      }
      if (it.fetchStatus === 'failed') {
        return { stop: false, reason: 'failed-item-present', evidence: `第 ${i + 1} 页含抓取失败条目` };
      }
      const day = toCivilDateCn(rawTime);
      if (day === null) return { stop: false, reason: 'undated-item-present' };
      if (day >= filter.fromDay) {
        return { stop: false, reason: 'newer-item-present', evidence: `${day} >= ${filter.fromDay}` };
      }
    }
    evidence += `${tail[i].length}条早于${filter.fromDay} `;
  }
  return { stop: true, reason: 'all-pages-older', evidence: evidence.trim() };
}
