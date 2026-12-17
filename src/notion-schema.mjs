// 豆瓣书影音导出工具 - Notion 数据库 Schema（按媒体类型分库）
//
// 为什么需要这个模块（第二轮任务书 §二/§五）：
// 现在所有类别共用同一份 FIELD_SCHEMA，Notion 里出现三个后果：
//   1. 日记被塞进「创作者 / 豆瓣评分 / ISBN / 出版社 / 定价 / 媒体类型」这些永远为空的列；
//   2. 书/影/音互相串字段（电影的导演写进"创作者"、音乐的艺术家也叫"创作者"），
//      列名是 `标题 / Name` 这种中英混排，导入后既冗长又和中文界面打架；
//   3. 内部技术字段（抓取状态/编码状态/原始信息）出现在默认浏览视图的第一屏，
//      用户把"满屏 pending"误读成抓取坏了。
// 本模块只做**声明与映射**（纯数据 + 纯函数），不改任何抓取行为：
// 抓取状态语义拆分、CSV 生成接线、迁移执行是后续步骤，这里先把口径钉死并可测。
//
// 铁律（任务书 §一-10）：available=false 的字段表示**解析器现在还拿不到**，
// 绝不能因此填占位值或按标题猜。它们只进 planned 清单，等真实页面样本确认后启用。

import {
  FIELD_SCHEMA,
  NOTE_FIELD_SCHEMA,
  BROADCAST_FIELD_SCHEMA,
} from './export-pure.mjs';
import { statusLabelsOf } from './collection-status.mjs';

/** 已知字段 id 的真源（避免这里手写字符串与 export-pure 漂移） */
const KNOWN_IDS = new Set([
  ...FIELD_SCHEMA,
  ...NOTE_FIELD_SCHEMA,
  ...BROADCAST_FIELD_SCHEMA,
].map((f) => f.id));

/** 内部技术字段：只给同步/排错用，默认在 Notion 里隐藏 */
export const TECHNICAL_FIELD_IDS = ['subjectId', 'fetchStatus', 'fetchError', 'encodingStatus', 'rawInfo'];

/** 日记不得出现的媒体字段（任务书 §二-D 的黑名单，逐条守成断言） */
export const DIARY_BANNED_FIELD_IDS = [
  'creators',
  'author',
  'countryOrRegion',
  'doubanRating',
  'myRating',
  'identifier',
  'publisherOrStudio',
  'price',
  'year',
  'genre',
  'dateText',
  'cover',
  'mediaType',
  'status',
  // 第 9 轮新拆出的角色/版本字段同样是"媒体的"，日记库里一概不许出现
  'director',
  'writers',
  'casts',
  'imdb',
  'binding',
  'pages',
  'series',
  'edition',
  'medium',
  'discCount',
];

/**
 * 每库的字段规格。
 * name = 导入 Notion 后直接当列名用的自然中文名；
 * id = 取数字段（必须存在于 export-pure 的 schema 里）；
 * available=false = 解析器当前拿不到，只登记为 planned，不产出列。
 */
export const NOTION_SCHEMAS = {
  book: {
    database: '豆瓣书籍',
    primaryKey: 'subjectId',
    views: [
      { name: '全部书籍', type: 'table', fields: ['title', 'status', 'myRating', 'doubanRating', 'author', 'pubYear', 'publisher'], sorts: [{ field: 'markedAt', direction: 'desc' }] },
      { name: '封面墙', type: 'gallery', cover: 'cover', fields: ['title', 'author', 'myRating', 'status'] },
      { name: '想读', type: 'table', filter: { field: 'status', equals: '想读' }, fields: ['title', 'author', 'doubanRating', 'link'] },
      { name: '在读', type: 'table', filter: { field: 'status', equals: '在读' }, fields: ['title', 'author', 'myRating', 'markedAt', 'link'] },
      { name: '同步排错（技术）', type: 'table', technical: true, fields: ['subjectId', 'fetchStatus', 'fetchError', 'encodingStatus', 'markedAt'] },
    ],
    fields: [
      { name: '标题', id: 'title', required: true },
      { name: '阅读状态', id: 'status', required: true },
      { name: '作者', id: 'creators' },
      { name: '豆瓣评分', id: 'doubanRating', type: 'number' },
      { name: '我的评分', id: 'myRating', type: 'number' },
      { name: '出版社', id: 'publisherOrStudio' },
      { name: '出版日期', id: 'dateText' },
      { name: '出版年份', id: 'year', type: 'number' },
      { name: 'ISBN', id: 'identifier' },
      { name: '原作名', id: 'originalTitle' },
      { name: '装帧', id: 'binding' },
      { name: '页数', id: 'pages' },
      { name: '丛书', id: 'series' },
      { name: '内容简介', id: 'summary' },
      { name: '封面', id: 'cover', type: 'url' },
      { name: '豆瓣链接', id: 'link', type: 'url', required: true },
      { name: '我的简评', id: 'comment' },
      { name: '标记日期', id: 'markedAt', type: 'date' },
      // 真实存在但本轮没做：书页有 `summary-rating`（评分人数），解析器还没接。
      { name: '评分人数', id: 'ratingCount', available: false, reason: '书页有评分人数，但解析器本轮未接入；不用估算值代替' }
    ],
  },
  movie: {
    database: '豆瓣影视',
    primaryKey: 'subjectId',
    views: [
      { name: '全部影视', type: 'table', fields: ['title', 'status', 'myRating', 'doubanRating', 'director', 'casts', 'year', 'genre'], sorts: [{ field: 'markedAt', direction: 'desc' }] },
      { name: '海报墙', type: 'gallery', cover: 'cover', fields: ['title', 'director', 'myRating', 'status'] },
      { name: '想看', type: 'table', filter: { field: 'status', equals: '想看' }, fields: ['title', 'director', 'doubanRating', 'link'] },
      { name: '在看', type: 'table', filter: { field: 'status', equals: '在看' }, fields: ['title', 'director', 'myRating', 'markedAt', 'link'] },
      { name: '同步排错（技术）', type: 'table', technical: true, fields: ['subjectId', 'fetchStatus', 'fetchError', 'encodingStatus', 'markedAt'] },
    ],
    fields: [
      { name: '标题', id: 'title', required: true },
      { name: '观看状态', id: 'status', required: true },
      // 导演/编剧/主演：解析器目前只给出笼统的"创作者"，拆三个角色要等真实页面样本确认选择器
      // 第 9 轮：三个角色各自取 #info 里独立的 `<span class="pl">`，
      // 不再把导演塞进「创作者」让"编剧=导演、主演=空"。
      { name: '导演', id: 'director', role: 'director' },
      { name: '编剧', id: 'writers', role: 'writer' },
      { name: '主演', id: 'casts', role: 'cast' },
      { name: '豆瓣评分', id: 'doubanRating', type: 'number' },
      { name: '我的评分', id: 'myRating', type: 'number' },
      { name: '上映日期', id: 'dateText' },
      { name: '年份', id: 'year', type: 'number' },
      { name: '制片国家/地区', id: 'countryOrRegion' },
      { name: '类型', id: 'genre' },
      { name: '语言', id: 'language' },
      { name: 'IMDb', id: 'imdb' },
      { name: '内容简介', id: 'summary' },
      { name: '海报', id: 'cover', type: 'url' },
      { name: '豆瓣链接', id: 'link', type: 'url', required: true },
      { name: '我的简评', id: 'comment' },
      { name: '标记日期', id: 'markedAt', type: 'date' },
      { name: '获奖记录', id: 'awards', available: false, reason: '在 /movie/xxx/awards 子页，需要另一次请求与新的解析分支' }
    ],
  },
  music: {
    database: '豆瓣音乐',
    primaryKey: 'subjectId',
    views: [
      { name: '全部音乐', type: 'table', fields: ['title', 'status', 'myRating', 'doubanRating', 'artist', 'publishDate', 'genre'], sorts: [{ field: 'markedAt', direction: 'desc' }] },
      { name: '封面墙', type: 'gallery', cover: 'cover', fields: ['title', 'artist', 'myRating', 'status'] },
      { name: '想听', type: 'table', filter: { field: 'status', equals: '想听' }, fields: ['title', 'artist', 'doubanRating', 'link'] },
      { name: '在听', type: 'table', filter: { field: 'status', equals: '在听' }, fields: ['title', 'artist', 'myRating', 'markedAt', 'link'] },
      { name: '同步排错（技术）', type: 'table', technical: true, fields: ['subjectId', 'fetchStatus', 'fetchError', 'encodingStatus', 'markedAt'] },
    ],
    fields: [
      { name: '专辑名称', id: 'title', required: true },
      { name: '收听状态', id: 'status', required: true },
      { name: '艺术家/表演者', id: 'creators' },
      { name: '豆瓣评分', id: 'doubanRating', type: 'number' },
      { name: '我的评分', id: 'myRating', type: 'number' },
      { name: '唱片厂牌', id: 'publisherOrStudio' },
      { name: '发行日期', id: 'dateText' },
      { name: '发行年份', id: 'year', type: 'number' },
      { name: '唱片国家/地区', id: 'countryOrRegion' },
      { name: '流派', id: 'genre' },
      { name: '介质', id: 'medium' },
      { name: '唱片数', id: 'discCount' },
      { name: '条形码', id: 'identifier' },
      { name: '曲目列表', id: 'tracklist', available: false, reason: '需要"每首歌一行"的数据模型，本轮未实现，先不拿半截字符串凑一列' },
      { name: '专辑简介', id: 'summary' },
      { name: '封面', id: 'cover', type: 'url' },
      { name: '豆瓣链接', id: 'link', type: 'url', required: true },
      { name: '我的简评', id: 'comment' },
      { name: '标记日期', id: 'markedAt', type: 'date' },
    ],
  },
  note: {
    database: '豆瓣日记',
    primaryKey: 'subjectId',
    views: [
      { name: '全部日记', type: 'table', fields: ['title', 'publishedAt', 'tags'], sorts: [{ field: 'publishedAt', direction: 'desc' }] },
      { name: '按标签', type: 'table', group: 'tags', fields: ['title', 'publishedAt'] },
      { name: '同步排错（技术）', type: 'table', technical: true, fields: ['subjectId', 'fetchStatus', 'fetchError', 'exportTime'] },
    ],
    fields: [
      { name: '标题', id: 'title', required: true },
      // 正文走 Notion 页面内容块（buildNotionBlocks），不用页面属性：
      // 属性有长度上限，长日记会被静默截断——任务书 §三 明确禁止。
      { name: '正文', id: 'bodyMarkdown', asPageContent: true, required: true },
      { name: '发布时间', id: 'publishedAt', type: 'date', required: true, isOriginalPublishTime: true },
      { name: '豆瓣原文链接', id: 'link', type: 'url', required: true },
      { name: '标签', id: 'tags' },
      { name: '图片链接', id: 'images' },
      { name: '视频链接', id: 'videos' },
      { name: '关联条目', id: 'embeddedLinks' },
    ],
  },
  broadcast: {
    database: '豆瓣广播',
    primaryKey: 'broadcastId',
    views: [
      { name: '全部广播', type: 'table', fields: ['activityLabel', 'publishedAt', 'bodyMarkdown'], sorts: [{ field: 'publishedAt', direction: 'desc' }] },
      { name: '带关联条目的', type: 'table', filter: { field: 'subjectRef', notEmpty: true }, fields: ['activityLabel', 'subjectRef', 'publishedAt'] },
      { name: '同步排错（技术）', type: 'table', technical: true, fields: ['broadcastId', 'fetchStatus', 'fetchError'] },
    ],
    fields: [
      { name: '动态类型', id: 'activityLabel', required: true },
      { name: '广播时间', id: 'publishedAt', type: 'date', required: true, isOriginalPublishTime: true },
      { name: '内容', id: 'bodyMarkdown', asPageContent: true },
      { name: '转播来源', id: 'repost' },
      { name: '关联条目', id: 'subjectRef' },
      { name: '图片链接', id: 'images' },
      { name: '视频链接', id: 'videos' },
      { name: '内嵌链接', id: 'embeddedLinks' },
      { name: '可见范围', id: 'visibility' },
      { name: '广播链接', id: 'link', type: 'url', required: true },
    ],
  },
};

/** 技术字段在 Notion 里的中文列名（id 与 export-pure 的字段同名，这里只是换显示名） */
export const TECHNICAL_NAMES = {
  subjectId: '条目ID',
  broadcastId: '广播ID',
  fetchStatus: '抓取状态',
  fetchError: '抓取错误',
  encodingStatus: '编码状态',
  rawInfo: '原始信息',
  exportTime: '导出时间',
};

/** 旧版（≤ v2.4.0）双语表头 → 新版中文列名。迁移必须可重复执行，所以映射是幂等查表。 */
export const LEGACY_HEADER_MAP = Object.fromEntries(
  FIELD_SCHEMA.filter((f) => f.notionKey).map((f) => [f.notionKey, f.id]),
);

// 抓取状态的对外口径只有一份真源（src/fetch-status.mjs）。
// 这里曾经复制过一份字面量 —— 两处漂移的后果是"Notion 显示 pending、UI 显示待补抓"，
// 所以改成再导出，任何口径调整只需改一个文件。
export { FETCH_STATUS_LABELS } from './fetch-status.mjs';

/**
 * 状态映射严格分媒体（任务书 §四）：不同媒体不得共用一套状态词。
 *
 * 第 10 轮 §一-7：以前这份表只有两档（movie/music 没有"在看/在听"），
 * 于是抓取新增了中间档、Notion 侧却认不出它。现在由收藏状态模型生成，
 * 顺序固定为 意向 → 进行中 → 完成，任何口径变化只需改 src/collection-status.mjs。
 */
export const STATUS_VOCABULARY = Object.freeze({
  book: Object.freeze(statusLabelsOf('book')),
  movie: Object.freeze(statusLabelsOf('movie')),
  music: Object.freeze(statusLabelsOf('music')),
});

/**
 * 取某个媒体的可导出字段（available=false 的不算）。
 * @param {'book'|'movie'|'music'|'note'|'broadcast'} media
 */
export function notionSchemaOf(media) {
  const schema = NOTION_SCHEMAS[String(media || '').toLowerCase()];
  if (!schema) return null;
  return {
    ...schema,
    exportable: schema.fields.filter((f) => f.available !== false),
    planned: schema.fields.filter((f) => f.available === false),
  };
}

/** 该字段集合里"这次拿不到值"的技术列（供隐藏视图与差异报告使用） */
export function technicalFieldsOf(media) {
  const schema = notionSchemaOf(media);
  if (!schema) return [];
  return [...TECHNICAL_FIELD_IDS, ...(media === 'broadcast' ? ['broadcastId'] : []), 'exportTime']
    .map((id) => ({ id, name: TECHNICAL_NAMES[id] || id }));
}

/**
 * 生成一份人读的迁移计划（先给方案、后动库，任务书 §七）。
 * @param {Array<'book'|'movie'|'music'|'note'|'broadcast'>} medias
 */
export function buildNotionMigrationPlan(medias = Object.keys(NOTION_SCHEMAS)) {
  const lines = [];
  lines.push('# Notion 数据库迁移计划（按媒体分库）');
  lines.push('');
  lines.push('幂等键：同一条豆瓣条目以 `条目ID`（广播用 `广播ID`）唯一，重复导入只更新不新建。');
  lines.push('保护项：`我的评分`、`我的简评` 由用户在 Notion 侧改动时不覆盖（导出值仅在为空时写入）。');
  lines.push('');
  for (const media of medias) {
    const schema = notionSchemaOf(media);
    if (!schema) continue;
    lines.push(`## ${schema.database}`);
    lines.push('');
    lines.push(`- 唯一键：${schema.primaryKey} → ${TECHNICAL_NAMES[schema.primaryKey] || schema.primaryKey}`);
    lines.push(`- 展示列（${schema.exportable.length}）：${schema.exportable.map((f) => f.name).join('、')}`);
    const hidden = technicalFieldsOf(media);
    lines.push(`- 默认隐藏的技术列：${hidden.map((f) => f.name).join('、')}`);
    if (schema.planned.length) {
      lines.push(`- 计划中（解析器当前拿不到，**不会用占位值糊上**）：${schema.planned.map((f) => f.name).join('、')}`);
    }
    if (media === 'note') {
      lines.push(`- 黑名单已剔除：${DIARY_BANNED_FIELD_IDS.length} 个媒体专属字段不出现在日记库`);
      lines.push('- 正文以页面内容块写入（Notion 页面属性有长度上限，长日记会被静默截断）');
    }
    lines.push('- 视图：' + schema.views.map((v) => `${v.name}(${v.type})`).join('、'));
    lines.push('');
  }
  return lines.join('\n');
}

export { KNOWN_IDS };
