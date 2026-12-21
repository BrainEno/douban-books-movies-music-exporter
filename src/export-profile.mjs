/**
 * 导出方案（Profile）——把"这次勾了什么"变成可保存、可复用、可分享的配置。
 *
 * 为什么要有这一层：脚本的可定制项其实不少（类别、字段、格式、时间范围、是否补抓详情页、
 * 列名），但每一项都只在**这一次导出**里生效。老用户每次重跑都要把同样的框再勾一遍，
 * 而"记住上次选择"只能记一套——想备"完整归档"和"只发 Notion 的轻量版"两种口径就办不到。
 *
 * 反过来，多数用户根本不想定制。所以这里的取舍是：
 *   1. 内置一份 `default` 方案，**行为与没有方案时完全一致**（全类别、全字段、全格式、
 *      全部时间、补抓详情页）。不定制的人感知不到这层的存在。
 *   2. 用 `null` 表示"没有限制"，而不是用空数组。空集合在导出层是错误（至少一个字段/格式），
 *      把"不限"编码成空数组会让默认方案变成"什么都不要"，那是语义倒置。
 *   3. 任何无效项都被**剔除并报告**，绝不静默改变用户看到的列——理由与字段选择记忆一致：
 *      用户勾了 6 列而产物里有 3 个空列，比少 3 列更难排查。
 *
 * 本层是纯逻辑：不碰 document、不碰 location、storage 由调用方注入（可测、可在 jsdom 外跑）。
 */

import { TIME_FILTER_MODES, createDateFilter } from './time-filter.mjs';
import { COLUMN_LABEL_MAX } from './export-pure.mjs';

export const PROFILE_SCHEMA_VERSION = 1;
export const DEFAULT_PROFILE_ID = 'default';
/** 导出/导入文件的类型标记：拿别人的方案文件时先认这个，别把别的 JSON 当方案吃进来 */
export const PROFILE_KIND = 'douban-personal-export-profile';

/** 方案数量上限：超过之后用户基本是在攒实验品，且 localStorage 配额按 UTF-16 计 */
export const MAX_PROFILES = 20;
export const MAX_PROFILE_NAME_LENGTH = 24;
export const MAX_COLUMN_LABEL_ENTRIES = 400;

const TIME_MODE_VALUES = new Set(Object.values(TIME_FILTER_MODES));
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

// ============================================================
// 小工具
// ============================================================

/** 按码点截断：把 emoji 截成半个比长度超限更糟 */
function clipText(value, max) {
  const chars = Array.from(String(value == null ? '' : value).trim());
  return chars.slice(0, max).join('');
}

function sanitizeName(value, fallback) {
  const name = clipText(value, MAX_PROFILE_NAME_LENGTH);
  return name || String(fallback || '未命名方案');
}

function newProfileId(nowMs, seed) {
  const rnd = String(Math.floor((seed % 1) * 1e6)).padStart(6, '0');
  return `p${Math.floor(nowMs / 1000).toString(36)}${rnd}`;
}

/** 布尔开关：只有显式的 false / 0 / 'false' / '0' 才算关；缺省按开（默认方案要补抓详情页） */
function parseBoolFlag(value, fallback = true) {
  if (value === undefined || value === null || value === '') return fallback;
  if (value === false || value === 0 || value === 'false' || value === '0') return false;
  return true;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 字符串集合消毒：去空、去重、**保持用户勾选顺序**。
 * 保序不是洁癖：字段顺序就是 CSV 的列顺序，用户拖/点的顺序被字典序打乱会被当成 bug。
 * @returns {{values: string[]|null, dropped: string[], emptied: boolean}}
 */
function sanitizeIdList(input, allowed) {
  if (input == null) return { values: null, dropped: [], emptied: false };
  const list = Array.isArray(input) ? input : [input];
  const seen = new Set();
  const kept = [];
  const dropped = [];
  for (const raw of list) {
    const id = String(raw == null ? '' : raw).trim();
    if (!id) continue;
    if (seen.has(id)) continue;
    if (allowed && allowed.length && !allowed.includes(id)) {
      dropped.push(id);
      continue;
    }
    seen.add(id);
    kept.push(id);
  }
  if (!kept.length) return { values: null, dropped, emptied: true };
  return { values: kept, dropped, emptied: false };
}

function sanitizeTimeSpec(input) {
  if (input == null) return { time: null, issue: null };
  if (!isPlainObject(input)) return { time: null, issue: 'time-not-object' };
  const mode = String(input.mode || TIME_FILTER_MODES.ALL);
  if (!TIME_MODE_VALUES.has(mode)) return { time: null, issue: 'time-mode-unknown' };
  if (mode === TIME_FILTER_MODES.ALL) return { time: null, issue: null };
  // 复用 time-filter 的校验，不再写第二套日期判断：
  // 自己实现的话，"2 月 30 日"这种输入就会有两套不同的答案。
  const filter = createDateFilter({
    mode,
    year: input.year,
    from: input.from,
    to: input.to,
  });
  if (filter.error) return { time: null, issue: `time-invalid:${filter.error}` };
  const spec = { mode };
  if (mode === TIME_FILTER_MODES.YEAR) spec.year = Number(input.year);
  if (mode === TIME_FILTER_MODES.CUSTOM) {
    if (input.from) spec.from = clipText(input.from, 10);
    if (input.to) spec.to = clipText(input.to, 10);
  }
  if (input.includeUndated === true) spec.includeUndated = true;
  return { time: spec, issue: null };
}

function sanitizeColumnLabels(input) {
  if (input == null) return { labels: null, dropped: 0, truncated: 0 };
  if (!isPlainObject(input)) return { labels: null, dropped: 0, truncated: 0 };
  const out = {};
  let dropped = 0;
  const entries = Object.entries(input);
  const truncated = Math.max(0, entries.length - MAX_COLUMN_LABEL_ENTRIES);
  for (const [id, value] of entries.slice(0, MAX_COLUMN_LABEL_ENTRIES)) {
    const label = typeof value === 'string' ? clipText(value, COLUMN_LABEL_MAX) : '';
    if (!label || !ID_PATTERN.test(String(id))) {
      dropped += 1;
      continue;
    }
    out[String(id)] = label;
  }
  return { labels: Object.keys(out).length ? out : null, dropped, truncated };
}

// ============================================================
// 方案模型
// ============================================================

/**
 * 内置默认方案。`null` = 该项不限，因此默认方案跑出来的东西
 * 与"没有方案"时代的脚本行为逐项一致（这是这层最重要的契约）。
 */
export function createDefaultProfile(overrides = {}) {
  return {
    profileVersion: PROFILE_SCHEMA_VERSION,
    id: DEFAULT_PROFILE_ID,
    name: '默认方案',
    builtin: true,
    fields: null,
    formats: null,
    scope: null,
    time: null,
    enrich: true,
    columnLabels: null,
    createdAt: null,
    updatedAt: null,
    ...overrides,
  };
}

/**
 * 校验并消毒一份方案。
 * @param {object} input
 * @param {{allowedFieldIds?:string[], allowedFormats?:string[], allowedTasks?:string[], now?:Date, id?:string}} ctx
 * @returns {{ok:boolean, profile:object|null, issues:string[], dropped:{fields:string[],formats:string[],scope:string[]}}}
 */
export function normalizeProfile(input, ctx = {}) {
  const issues = [];
  const dropped = { fields: [], formats: [], scope: [] };
  if (!isPlainObject(input)) {
    return { ok: false, profile: null, issues: ['not-object'], dropped };
  }
  const nowMs = ctx.now instanceof Date ? ctx.now.getTime() : Date.now();
  const stamp = new Date(nowMs).toISOString();

  if (input.profileVersion != null && Number(input.profileVersion) !== PROFILE_SCHEMA_VERSION) {
    // 版本不符：不猜语义，字段/格式/范围全部回退成"不限"，但保留名字与列名
    issues.push('schema-version');
    input = {
      profileVersion: PROFILE_SCHEMA_VERSION,
      id: input.id,
      name: input.name,
      enrich: input.enrich,
      columnLabels: input.columnLabels,
    };
  }

  let id = String(input.id == null ? '' : input.id).trim();
  if (id === DEFAULT_PROFILE_ID) {
    // 内置默认由代码拥有：不许外部输入改它的名字或内容，更不许"重写默认"绕过删除保护。
    // （E.14 守的就是这条——存储里伪造的 default 不能顶掉真默认。）
    issues.push('default-reset');
    return { ok: true, profile: createDefaultProfile(), issues, dropped };
  }
  if (id && !ID_PATTERN.test(id)) {
    issues.push('id-invalid');
    id = ''; // 清掉后由下面统一重新分配
  }
  if (!id) {
    // 不能写成 else-if 链：id 非法被清空时已经走过了上一个分支，
    // 那样 id 会永远停在空串（第一版就是这么错的，被 B.7 当场抓住）
    id = ctx.id && ID_PATTERN.test(ctx.id) ? ctx.id : newProfileId(nowMs, Math.random());
  }

  const fields = sanitizeIdList(input.fields, ctx.allowedFieldIds);
  dropped.fields = fields.dropped;
  if (fields.dropped.length) issues.push(`fields-unknown:${fields.dropped.length}`);
  if (fields.emptied) issues.push('fields-empty');

  const formats = sanitizeIdList(input.formats, ctx.allowedFormats);
  dropped.formats = formats.dropped;
  if (formats.dropped.length) issues.push(`formats-unknown:${formats.dropped.length}`);
  if (formats.emptied) issues.push('formats-empty');

  const scope = sanitizeIdList(input.scope, ctx.allowedTasks);
  dropped.scope = scope.dropped;
  if (scope.dropped.length) issues.push(`scope-unknown:${scope.dropped.length}`);
  if (scope.emptied) issues.push('scope-empty');

  const time = sanitizeTimeSpec(input.time);
  if (time.issue) issues.push(time.issue);

  const labels = sanitizeColumnLabels(input.columnLabels);
  if (labels.dropped) issues.push(`labels-invalid:${labels.dropped}`);
  if (labels.truncated) issues.push(`labels-truncated:${labels.truncated}`);

  // 导入的文件不许自带"内置"身份（否则可以造一个删不掉的方案占住名额）
  if (input.builtin === true) {
    // 导入的文件不许自带"内置"身份（否则可以造一个删不掉的方案占住名额）
    issues.push('builtin-demoted');
  }

  return {
    ok: true,
    issues,
    dropped,
    profile: {
      profileVersion: PROFILE_SCHEMA_VERSION,
      id,
      name: sanitizeName(input.name, '未命名方案'),
      builtin: false,
      fields: fields.values,
      formats: formats.values,
      scope: scope.values,
      time: time.time,
      enrich: parseBoolFlag(input.enrich, true),
      columnLabels: labels.labels,
      createdAt: typeof input.createdAt === 'string' ? input.createdAt : stamp,
      updatedAt: stamp,
    },
  };
}

/** 从"这一次导出的实际选择"生成方案草稿（Set / Map / 数组都能喂） */
export function profileFromRun(run = {}, ctx = {}) {
  const list = (value) => {
    if (value == null) return null;
    if (Array.isArray(value)) return value.map((v) => String(v));
    if (value instanceof Set) return [...value];
    if (value instanceof Map) return [...value.keys()];
    if (isPlainObject(value)) return Object.keys(value);
    return null;
  };
  const now = ctx.now instanceof Date ? ctx.now : new Date();
  return normalizeProfile(
    {
      profileVersion: PROFILE_SCHEMA_VERSION,
      id: ctx.id,
      name: run.name,
      fields: list(run.fields),
      formats: list(run.formats),
      scope: list(run.scope || run.tasks),
      time: run.time || null,
      enrich: run.enrich !== false,
      columnLabels: run.columnLabels || null,
      createdAt: run.createdAt || null,
    },
    { ...ctx, now },
  );
}

/**
 * 把方案翻译成"这一次导出要怎么跑"。
 *
 * 关键契约：**剔除 + 报告**，不是静默照跑。方案里引用了当前 schema 已不存在的字段 id 时，
 * 那一列被丢掉并写进 notes；如果反过来留着它，产出的 CSV 就会多出一列全空值。
 *
 * @returns {{fields:Set<string>, formats:Set<string>, tasks:string[]|null, time:object|null,
 *            enrich:boolean, columnLabels:object|null, notes:string[], defaulted:boolean}}
 */
export function resolveRunPlan(profile, ctx = {}) {
  const allFieldIds = ctx.allFieldIds || [];
  const allFormats = ctx.allFormats || [];
  const requiredIds = ctx.requiredIds || [];
  const notes = [];
  const source = isPlainObject(profile) ? profile : null;
  if (!source) {
    notes.push('未使用方案（按脚本默认口径）');
  }

  let fields = null;
  if (source && Array.isArray(source.fields)) {
    const allowed = new Set(allFieldIds);
    const kept = [];
    const unknown = [];
    for (const id of source.fields) {
      if (allowed.has(id)) kept.push(id);
      else unknown.push(id);
    }
    if (unknown.length) notes.push(`方案里 ${unknown.length} 个字段已不存在，本次忽略：${unknown.slice(0, 3).join(', ')}`);
    fields = kept.length ? new Set(kept) : null;
    if (!kept.length) notes.push('方案的字段集合全部失效，本次改为全部字段');
  }
  if (!fields) fields = new Set(allFieldIds);
  // 必填列不许被方案拿掉（Notion 没有 Name 列会整表导入失败）
  for (const id of requiredIds) {
    if (allFieldIds.includes(id) && !fields.has(id)) {
      fields.add(id);
      notes.push('已补回必需字段（缺了 Notion 会导入失败）');
    }
  }

  let formats = null;
  if (source && Array.isArray(source.formats)) {
    const allowed = new Set(allFormats);
    const kept = source.formats.filter((f) => allowed.has(f));
    const unknown = source.formats.filter((f) => !allowed.has(f));
    if (unknown.length) notes.push(`方案里 ${unknown.length} 个格式本版本不支持，本次忽略：${unknown.slice(0, 3).join(', ')}`);
    formats = kept.length ? new Set(kept) : null;
    if (!kept.length) notes.push('方案的格式集合全部失效，本次改为全部格式');
  }
  if (!formats) formats = new Set(allFormats);

  let tasks = null;
  if (source && Array.isArray(source.scope)) {
    const allowed = ctx.allowedTasks || [];
    const kept = source.scope.filter((t) => allowed.includes(t));
    const unknown = source.scope.filter((t) => !allowed.includes(t));
    if (unknown.length) notes.push(`方案里 ${unknown.length} 个类别不存在，本次忽略：${unknown.slice(0, 3).join(', ')}`);
    tasks = kept.length ? kept : null;
    if (!kept.length) notes.push('方案的类别集合全部失效，本次改为全部类别');
  }

  let columnLabels = null;
  if (source && isPlainObject(source.columnLabels)) {
    const known = new Set(allFieldIds);
    const out = {};
    let ignored = 0;
    for (const [id, label] of Object.entries(source.columnLabels)) {
      if (!known.has(id) || typeof label !== 'string' || !label.trim()) {
        ignored += 1;
        continue;
      }
      out[id] = clipText(label, COLUMN_LABEL_MAX);
    }
    if (ignored) notes.push(`方案里 ${ignored} 条列名改写指向不存在的字段，本次忽略`);
    columnLabels = Object.keys(out).length ? out : null;
  }

  return {
    fields,
    formats,
    tasks,
    time: source && source.time ? source.time : null,
    enrich: source ? source.enrich !== false : true,
    columnLabels,
    notes,
    defaulted: !source,
  };
}

/** 时间范围的中文摘要（面板与方案列表共用，别让 UI 里出现 "last3y" 这种内部值） */
export function describeTimeSpec(time) {
  if (!time) return '全部时间';
  const label = TIME_FILTER_OPTIONS_LABEL[time.mode];
  if (!label) return '全部时间';
  if (time.mode === TIME_FILTER_MODES.YEAR) return `${time.year} 年`;
  if (time.mode === TIME_FILTER_MODES.CUSTOM) {
    if (time.from && time.to) return `${time.from} ~ ${time.to}`;
    if (time.from) return `${time.from} 起`;
    if (time.to) return `${time.to} 止`;
    return '全部时间';
  }
  return label;
}

const TIME_FILTER_OPTIONS_LABEL = {
  [TIME_FILTER_MODES.ALL]: '全部时间',
  [TIME_FILTER_MODES.LAST_YEAR]: '最近一年',
  [TIME_FILTER_MODES.LAST_3YEARS]: '最近三年',
  [TIME_FILTER_MODES.YEAR]: '指定年份',
  [TIME_FILTER_MODES.CUSTOM]: '自定义日期范围',
};

/**
 * 一行方案摘要（面板顶部与方案列表共用一份措辞，避免两处说法不一致）。
 * @param {object} profile
 * @param {{allFieldIds?:string[], allFormats?:string[], formatLabels?:Record<string,string>, taskCount?:number}} ctx
 */
export function describeProfile(profile, ctx = {}) {
  const allFields = ctx.allFieldIds || [];
  const allFormats = ctx.allFormats || [];
  const bits = [];
  const fields = profile && Array.isArray(profile.fields) ? profile.fields : null;
  bits.push(fields ? `${fields.length}/${allFields.length || '?'} 字段` : '全部字段');
  const formats = profile && Array.isArray(profile.formats) ? profile.formats : null;
  if (formats) {
    const labelFor = ctx.formatLabels || {};
    bits.push(formats.map((f) => labelFor[f] || f).join('、'));
  } else {
    bits.push('全部格式');
  }
  bits.push(describeTimeSpec(profile && profile.time));
  const scope = profile && Array.isArray(profile.scope) ? profile.scope : null;
  if (scope) bits.push(describeScope(scope, ctx));
  bits.push(profile && profile.enrich === false ? '不补抓详情页' : '补抓详情页');
  const labels = profile && isPlainObject(profile.columnLabels) ? Object.keys(profile.columnLabels).length : 0;
  if (labels) bits.push(`改了 ${labels} 个列名`);
  return bits.join(' · ');
}

/**
 * 「这套方案备哪些类别」的一句话说明（第 15 轮 · 用户要求：选择必须看得见）。
 *
 * 只给数字（「2 个类别」）等于让用户去猜；这里把类别点名。没有标签表时退回旧写法，
 * 保证调用方漏传参数也只是"话说得粗"，不是"话说错"。
 *
 * @param {string[]} scope 方案里的任务键
 * @param {{scopeLabels?:Record<string,{media:string,label:string,subject:boolean}>, allowedTasks?:string[]}} ctx
 */
export function describeScope(scope, ctx = {}) {
  const labels = ctx.scopeLabels;
  const allowed = Array.isArray(ctx.allowedTasks) ? ctx.allowedTasks : null;
  if (!labels || typeof labels !== 'object') {
    return `${(scope || []).length} 个类别`;
  }
  if (allowed && scope.length >= allowed.length) return '全部类别';
  const parts = [];
  const grouped = new Set();
  for (const key of scope) {
    const info = labels[key];
    if (!info) {
      parts.push(key); // 认不出的键原样写出：宁可难看，也不要编一个标签糊弄过去
      continue;
    }
    if (info.subject) {
      if (grouped.has(info.media)) continue;
      grouped.add(info.media);
      const codes = scope
        .filter((k) => labels[k] && labels[k].subject && labels[k].media === info.media)
        .map((k) => labels[k].label);
      parts.push(`${info.media}（${codes.join('、')}）`);
    } else {
      parts.push(info.label);
    }
  }
  if (!parts.length) return '类别：未选（这一轮什么都不会抓）';
  const text = parts.length > 3 ? `${parts.slice(0, 3).join('、')} 等 ${parts.length} 项` : parts.join('、');
  return `类别：${text}`;
}

/** 是否与默认口径等价（用于"这套就是默认，不必另存"的提示） */
export function isDefaultLike(profile, ctx = {}) {
  if (!isPlainObject(profile)) return true;
  if (profile.fields || profile.formats || profile.scope || profile.time || profile.columnLabels) return false;
  return profile.enrich !== false;
}

// ============================================================
// 存储
// ============================================================

export const PROFILES_PREFERENCE_KEY = 'douban_media_export_pref:profiles';

function dedupeName(name, profiles, exceptId) {
  const base = name;
  const taken = new Set((profiles || []).filter((p) => p.id !== exceptId).map((p) => p.name));
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base} (${n})`)) n += 1;
  return `${base} (${n})`;
}

/**
 * 方案仓库（localStorage 之上）。
 *
 * 契约与断点存档一致：**任何情况下不抛异常**。隐私模式、配额满、内容被别的扩展写坏，
 * 都只影响"这次没能保存方案"，绝不能影响导出本身。
 *
 * @param {Storage|null} storage
 * @param {{key?:string, max?:number, now?:Date, logger?:(kind:string,detail:string)=>void}} config
 */
export function createProfileStore(storage, config = {}) {
  const key = config.key || PROFILES_PREFERENCE_KEY;
  const max = Number.isInteger(config.max) && config.max > 0 ? config.max : MAX_PROFILES;
  const now = () => (config.now instanceof Date ? config.now : new Date());
  const log = (kind, detail) => {
    if (typeof config.logger === 'function') {
      try {
        config.logger(kind, detail);
      } catch (_) {
        /* 日志器坏了不能影响主流程 */
      }
    }
  };

  const fallback = () => ({ profiles: [createDefaultProfile()], activeId: DEFAULT_PROFILE_ID, issues: [] });
  let cache = null;

  function readRaw() {
    let raw;
    try {
      if (!storage || typeof storage.getItem !== 'function') return { ok: false, reason: 'no-storage' };
      raw = storage.getItem(key);
    } catch (error) {
      return { ok: false, reason: 'read-error', error: String((error && error.message) || error) };
    }
    if (!raw) return { ok: false, reason: 'empty' };
    try {
      return { ok: true, value: JSON.parse(raw) };
    } catch (error) {
      return { ok: false, reason: 'malformed', error: String((error && error.message) || error) };
    }
  }

  function load() {
    if (cache) return cache;
    const state = fallback();
    const read = readRaw();
    if (!read.ok) {
      if (read.reason !== 'empty') state.issues.push(read.reason);
      cache = state;
      return state;
    }
    const data = read.value;
    if (!isPlainObject(data) || !Array.isArray(data.profiles)) {
      state.issues.push('malformed');
      cache = state;
      return state;
    }
    const seen = new Set([DEFAULT_PROFILE_ID]);
    for (const item of data.profiles) {
      const res = normalizeProfile(item, { now: now() });
      if (!res.ok) {
        state.issues.push(`invalid:${res.reason || 'unknown'}`);
        continue;
      }
      const p = res.profile;
      // 逐条归一化产生的问题（最常见的是 profileVersion 不符导致字段/格式被回退成"不限"）
      // 以前被整份丢掉，界面只在别处提示一句"按默认处理"，
      // 却仍然显示存档里的 27/35 字段 —— 用户看到的和自己拿到的对不上（REPORT.md §9 第 7 条）。
      // 现在带上 profile id 一起冒泡，展示层既能解释现象，也能精确指出是哪一套方案被回退。
      for (const issue of res.issues || []) {
        state.issues.push(`${issue}:${p.id}`);
      }
      if (p.id === DEFAULT_PROFILE_ID) continue; // 内置那份永远由代码给出，不信存储里的内容
      if (seen.has(p.id)) {
        state.issues.push(`duplicate-id:${p.id}`);
        continue;
      }
      seen.add(p.id);
      state.profiles.push(p);
    }
    if (Number(data.schemaVersion) !== PROFILE_SCHEMA_VERSION) {
      // 容器层的 schemaVersion 只是"存档外壳"的版本，profiles 里每条还各自带 profileVersion，
      // 真正会丢字段/丢格式的回退发生在 normalizeProfile（那里报 'schema-version'）。
      // 所以这里绝不能复用同一个标签，否则"旧内容按默认处理"就成了假话：
      // 实测把外壳版本号篡改成 999 时，27 个字段的方案照样按 27 个字段导出。
      state.issues.push('container-version');
    }
    const activeId = typeof data.activeId === 'string' && seen.has(data.activeId) ? data.activeId : DEFAULT_PROFILE_ID;
    if (typeof data.activeId === 'string' && data.activeId !== activeId) state.issues.push('active-missing');
    state.activeId = activeId;
    cache = state;
    return state;
  }

  function persist(state) {
    const payload = JSON.stringify({
      schemaVersion: PROFILE_SCHEMA_VERSION,
      savedAt: now().toISOString(),
      activeId: state.activeId,
      profiles: state.profiles,
    });
    try {
      if (!storage || typeof storage.setItem !== 'function') return { ok: false, reason: 'no-storage' };
      storage.setItem(key, payload);
    } catch (error) {
      // 写不进去就不改内存缓存：否则界面显示"已保存"，下次打开发现没了
      log('write-error', String((error && error.message) || error));
      return { ok: false, reason: 'write-error', error: String((error && error.message) || error) };
    }
    cache = { profiles: state.profiles.slice(), activeId: state.activeId, issues: [] };
    return { ok: true, bytes: payload.length };
  }

  return {
    key,
    /** 读取失败的原因列表（空数组 = 干净）；调用方决定怎么显示 */
    read() {
      const state = load();
      return {
        profiles: state.profiles.slice(),
        activeId: state.activeId,
        issues: state.issues.slice(),
      };
    },
    list() {
      return load().profiles.map((p) => ({ ...p }));
    },
    get(id) {
      const hit = load().profiles.find((p) => p.id === id);
      return hit ? { ...hit } : null;
    },
    active() {
      const state = load();
      return { ...(state.profiles.find((p) => p.id === state.activeId) || createDefaultProfile()) };
    },
    setActive(id) {
      const state = load();
      if (!state.profiles.some((p) => p.id === id)) return { ok: false, reason: 'not-found' };
      if (state.activeId === id) return { ok: true, id, unchanged: true };
      return persist({ ...state, activeId: id });
    },
    /**
     * 新建或覆盖保存。重名自动加 " (2)"，不静默覆盖别人的方案。
     * @returns {{ok:boolean, id?:string, created?:boolean, reason?:string}}
     */
    save(input, opts = {}) {
      const state = load();
      const res = normalizeProfile(
        { ...(isPlainObject(input) ? input : {}), name: opts.name != null ? opts.name : input && input.name },
        { now: now(), id: opts.replaceId || (input && input.id), allowedFieldIds: opts.allowedFieldIds, allowedFormats: opts.allowedFormats, allowedTasks: opts.allowedTasks },
      );
      if (!res.ok) return { ok: false, reason: res.issues[0] || 'invalid' };
      const profile = res.profile;
      if (profile.id === DEFAULT_PROFILE_ID && !opts.overwriteDefault) {
        return { ok: false, reason: 'builtin' };
      }
      if (profile.builtin === true) return { ok: false, reason: 'builtin' };
      const index = state.profiles.findIndex((p) => p.id === profile.id);
      const created = index < 0;
      if (created && state.profiles.filter((p) => p.id !== DEFAULT_PROFILE_ID).length >= max) {
        return { ok: false, reason: 'quota-count', max };
      }
      const others = state.profiles.filter((p) => p.id !== profile.id);
      const withName = { ...profile, name: dedupeName(profile.name, others, profile.id) };
      const profiles = created ? [...others, withName] : state.profiles.map((p, i) => (i === index ? withName : p));
      const written = persist({ profiles, activeId: state.activeId });
      if (!written.ok) return written;
      return { ok: true, id: withName.id, created, name: withName.name, renamed: withName.name !== profile.name, bytes: written.bytes };
    },
    rename(id, name) {
      const state = load();
      const hit = state.profiles.find((p) => p.id === id);
      if (!hit) return { ok: false, reason: 'not-found' };
      if (hit.id === DEFAULT_PROFILE_ID) return { ok: false, reason: 'builtin' };
      const cleaned = sanitizeName(name, hit.name);
      const others = state.profiles.filter((p) => p.id !== id);
      const next = dedupeName(cleaned, others, id);
      const written = persist({
        profiles: state.profiles.map((p) => (p.id === id ? { ...p, name: next, updatedAt: now().toISOString() } : p)),
        activeId: state.activeId,
      });
      if (!written.ok) return written;
      return { ok: true, name: next };
    },
    /** 内置默认不可删（删掉它等于把"懒人路径"删了） */
    remove(id) {
      const state = load();
      if (id === DEFAULT_PROFILE_ID) return { ok: false, reason: 'builtin' };
      if (!state.profiles.some((p) => p.id === id)) return { ok: false, reason: 'not-found' };
      const profiles = state.profiles.filter((p) => p.id !== id);
      const activeId = state.activeId === id ? DEFAULT_PROFILE_ID : state.activeId;
      const written = persist({ profiles, activeId });
      if (!written.ok) return written;
      return { ok: true, activeId, removed: id };
    },
    duplicate(id, name) {
      const hit = this.get(id);
      if (!hit) return { ok: false, reason: 'not-found' };
      return this.save({ ...hit, id: undefined, builtin: false, name: name || `${hit.name} 副本` });
    },
    /** 回到只有内置默认的状态（会写盘） */
    reset() {
      const written = persist({ profiles: [createDefaultProfile()], activeId: DEFAULT_PROFILE_ID });
      if (!written.ok) return written;
      return { ok: true };
    },
    /** 导出成可分享的 JSON 文本；ids 省略 = 全部自定义方案（不含内置默认） */
    exportText(ids) {
      const state = load();
      const picked = Array.isArray(ids) && ids.length
        ? state.profiles.filter((p) => ids.includes(p.id))
        : state.profiles.filter((p) => p.id !== DEFAULT_PROFILE_ID);
      return JSON.stringify(
        {
          kind: PROFILE_KIND,
          profileVersion: PROFILE_SCHEMA_VERSION,
          exportedAt: now().toISOString(),
          profiles: picked,
        },
        null,
        2,
      );
    },
    /**
     * 导入外部方案。
     * 允许三种输入：JSON 文本、`{kind, profiles}` 对象、裸的单个方案对象/数组。
     * 无效项**逐条丢弃**并计数，不整批拒绝——用户粘了 5 个方案里坏 1 个时，
     * 拒绝整批比接受 4 个更让人困惑。
     */
    importProfiles(input, opts = {}) {
      const parsed = typeof input === 'string' ? safeParse(input) : { ok: true, value: input };
      if (!parsed.ok) return { ok: false, reason: 'malformed' };
      const data = parsed.value;
      let list = null;
      if (Array.isArray(data)) list = data;
      else if (isPlainObject(data) && Array.isArray(data.profiles)) list = data.profiles;
      else if (isPlainObject(data) && (data.fields || data.formats || data.name || data.time || data.columnLabels)) list = [data];
      if (!list) return { ok: false, reason: 'not-profiles' };
      if (!list.length) return { ok: false, reason: 'nothing', issues: ['empty-list'] };

      const state = load();
      const imported = [];
      const issues = [];
      const takenIds = new Set(state.profiles.map((p) => p.id));
      for (const item of list) {
        // 非对象条目（数字、字符串、数组）必须在消毒**之前**挡掉：
        // 传进 normalizeProfile 会被 spread 成 {}，于是"一条垃圾"变成一份"全默认方案"，
        // 用户看到凭空多出的方案，比丢一条更糟。（F.4 抓的就是这个）
        if (!isPlainObject(item)) {
          issues.push('not-object');
          continue;
        }
        const res = normalizeProfile(item, {
          now: now(),
          allowedFieldIds: opts.allowedFieldIds,
          allowedFormats: opts.allowedFormats,
          allowedTasks: opts.allowedTasks,
        });
        if (!res.ok) {
          issues.push(res.issues[0] || 'invalid');
          continue;
        }
        const profile = res.profile;
        // 导入的方案 id 一律不与本地冲突：顶掉本地同名方案等于悄悄删了用户的东西
        if (profile.id === DEFAULT_PROFILE_ID) {
          issues.push('default-demoted');
          profile.id = newProfileId(now().getTime() + imported.length + 1, Math.random());
          // 降级必须连身份一起剥掉：normalizeProfile 对 default 返回的是代码拥有的那份
          // （builtin: true），留着它用户就再也删不掉这个"假默认"了。
          profile.builtin = false;
        } else if (takenIds.has(profile.id)) {
          issues.push(`id-clash:${profile.id}`);
          profile.id = newProfileId(now().getTime() + imported.length + 1, Math.random());
        }
        takenIds.add(profile.id);
        profile.name = dedupeName(profile.name, [...state.profiles, ...imported], profile.id);
        imported.push(profile);
      }
      if (!imported.length) {
        // 形状对但每条都无效 ⇒ 报 nothing：说"不像方案"会把排查方向带偏
        return { ok: false, reason: 'nothing', issues };
      }
      const room = max - state.profiles.filter((p) => p.id !== DEFAULT_PROFILE_ID).length;
      const accepted = imported.slice(0, Math.max(0, room));
      if (accepted.length < imported.length) issues.push(`quota-count:${imported.length - accepted.length}`);
      if (!accepted.length) return { ok: false, reason: 'quota-full', issues };
      const written = persist({ profiles: [...state.profiles, ...accepted], activeId: state.activeId });
      if (!written.ok) return written;
      return { ok: true, imported: accepted.map((p) => p.id), names: accepted.map((p) => p.name), issues };
    },
  };
}

function safeParse(text) {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (error) {
    return { ok: false, reason: 'malformed', error: String((error && error.message) || error) };
  }
}
