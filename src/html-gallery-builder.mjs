// 自包含离线静态 HTML 个人书影音画廊构建器（Issue #30）
// 零外部依赖、单文件双击离线可用；内置全文搜索、多维筛选、卡片/列表视图、
// 详情弹窗、暗黑模式与纯 SVG 个人文化档案统计看板，严格防 XSS。

import {
  ANALYTICS_MEDIA_META,
  ANALYTICS_MEDIA_ORDER,
  analyzeArchive,
  dedupeArchiveItems,
  extractItemCreators,
  extractItemDateParts,
  extractItemTags,
  extractReleaseYear,
  parseDoubanRating,
  parseMyRating,
  renderAnalyticsSvgCharts,
  resolveAnalyticsMedia,
  sanitizeHexColor,
} from './archive-analytics.mjs';

const STATUS_LABEL_MAP = Object.freeze({
  book: { wish: '想读', do: '在读', collect: '读过' },
  movie: { wish: '想看', do: '在看', collect: '看过' },
  music: { wish: '想听', do: '在听', collect: '听过' },
});

const STATUS_CODE_ALIASES = Object.freeze({
  wish: 'wish',
  想读: 'wish',
  想看: 'wish',
  想听: 'wish',
  do: 'do',
  在读: 'do',
  在看: 'do',
  在听: 'do',
  collect: 'collect',
  读过: 'collect',
  看过: 'collect',
  听过: 'collect',
});

function toStr(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

/**
 * 严格 HTML 实体转义，防止任何标签或属性注入。
 */
export function escapeHtml(raw) {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 安全序列化 JSON 以嵌入 <script type="application/json">，
 * 彻底阻断 </script>、<!-- 与行分隔符逃逸。
 */
export function escapeJsonForScript(data) {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * 严格校验外部链接协议，仅放行 http:// 与 https://（拒绝 javascript: / data: / vbscript: 等）。
 */
export function sanitizeHttpUrl(rawUrl) {
  const s = toStr(rawUrl);
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol === 'https:' || u.protocol === 'http:') {
      return u.href;
    }
    return '';
  } catch (_) {
    return '';
  }
}

function resolveStatusInfo(item, media) {
  const raw = toStr(item.collectionStatus || item.status || item.mode);
  const code = STATUS_CODE_ALIASES[raw.toLowerCase()] || STATUS_CODE_ALIASES[raw] || '';
  const table = STATUS_LABEL_MAP[media];
  if (code && table && table[code]) {
    return { code, label: table[code] };
  }
  if (raw && !['pending', 'completed', 'failed', 'skipped'].includes(raw.toLowerCase())) {
    return { code: code || 'other', label: raw };
  }
  return { code: '', label: '' };
}

function collectExtraMeta(item, media) {
  const pairs = [];
  const push = (label, val) => {
    const s = Array.isArray(val) ? val.filter(Boolean).join(' / ') : toStr(val);
    if (s) pairs.push([label, s]);
  };
  if (media === 'book') {
    push('出版社', item.publisher);
    push('出版年', item.publishDate || item.year);
    push('页数', item.pages);
    push('定价', item.price);
    push('装帧', item.binding);
    push('ISBN', item.isbn);
    push('译者', item.translator);
  } else if (media === 'movie') {
    push('导演', item.director);
    push('编剧', item.writer);
    push('主演', item.actors || item.cast);
    push('类型', item.genres || item.genre);
    push('地区', item.region || item.country);
    push('上映', item.releaseDate || item.year);
    push('片长', item.runtime || item.duration);
    push('IMDb', item.imdb);
  } else if (media === 'music') {
    push('表演者', item.performer || item.author);
    push('流派', item.genre || item.genres);
    push('发行时间', item.releaseDate || item.publishDate || item.year);
    push('出版者', item.publisher);
    push('介质', item.medium);
    push('唱片数', item.discCount);
  } else if (media === 'note') {
    push('发布时间', item.publishedAt || item.dateText);
    push('分类', item.category);
  } else if (media === 'broadcast') {
    push('动态类型', item.activityLabel || item.activity);
    if (item.repost && item.repost.author) {
      push('转播自', item.repost.author);
    }
  }
  return pairs;
}

/**
 * 将任意豆瓣核心条目归一化为画廊前端消费的精简安全记录。
 */
export function normalizeGalleryItem(item, index = 0) {
  const safe = item && typeof item === 'object' ? item : {};
  const media = resolveAnalyticsMedia(safe);
  const meta = ANALYTICS_MEDIA_META[media] || ANALYTICS_MEDIA_META.other;
  const dateParts = extractItemDateParts(safe);
  const statusInfo = resolveStatusInfo(safe, media);
  const creators = extractItemCreators(safe);
  const tags = extractItemTags(safe);
  const myRating = parseMyRating(safe);
  const doubanRating = parseDoubanRating(safe);
  const releaseYear = extractReleaseYear(safe);

  let title = toStr(safe.title || safe.subjectTitle);
  if (!title && media === 'broadcast') {
    const snippet = toStr(safe.text || safe.bodyText || safe.content).replace(/\s+/g, ' ');
    title = snippet ? (snippet.length > 48 ? `${snippet.slice(0, 48)}…` : snippet) : '豆瓣广播';
  }
  if (!title) title = `未命名${meta.label} #${index + 1}`;

  const comment = toStr(safe.comment || safe.shortComment || safe.review);
  const body = toStr(safe.bodyMarkdown || safe.bodyText || safe.text || safe.content);
  const summary = toStr(safe.summary || safe.intro || safe.description);
  const cover = sanitizeHttpUrl(safe.cover || safe.coverUrl || safe.image || (Array.isArray(safe.images) ? safe.images[0] : ''));
  const url = sanitizeHttpUrl(safe.url || safe.doubanUrl || safe.permalink);
  const visibility = safe.visibility === 'private' || safe.isPrivate === true ? 'private' : 'public';

  return {
    id: toStr(safe.subjectId || safe.id || `${media}-${index + 1}`),
    media,
    mediaLabel: meta.label,
    mediaColor: sanitizeHexColor(meta.color, '#1b7f4b'),
    mediaShort: meta.short,
    title,
    subtitle: toStr(safe.subtitle || safe.originalTitle || safe.subjectTitle),
    creators,
    status: statusInfo.code,
    statusLabel: statusInfo.label,
    myRating,
    doubanRating,
    date: dateParts.isoDate,
    year: dateParts.year,
    releaseYear,
    tags,
    comment,
    body: body && body !== comment ? body : '',
    summary,
    cover,
    url,
    visibility,
    extra: collectExtraMeta(safe, media),
  };
}

function buildCssStyles() {
  return `
:root {
  --bg: #f6f7f9;
  --surface: #ffffff;
  --surface-alt: #f1f5f9;
  --text: #182230;
  --text-muted: #5b6778;
  --border: #e2e8f0;
  --accent: #1b7f4b;
  --accent-soft: #e6f4ec;
  --star: #f59e0b;
  --shadow: 0 2px 10px rgba(15, 23, 42, 0.06);
  --shadow-lg: 0 18px 40px rgba(15, 23, 42, 0.18);
  --radius: 12px;
}
[data-theme="dark"] {
  --bg: #0f141c;
  --surface: #171f2b;
  --surface-alt: #1f2a3a;
  --text: #edf2f7;
  --text-muted: #9aa7b8;
  --border: #2a374b;
  --accent: #34d399;
  --accent-soft: rgba(52, 211, 153, 0.14);
  --star: #fbbf24;
  --shadow: 0 2px 12px rgba(0, 0, 0, 0.35);
  --shadow-lg: 0 20px 50px rgba(0, 0, 0, 0.55);
}
* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: var(--bg);
  color: var(--text);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  line-height: 1.55;
  -webkit-font-smoothing: antialiased;
}
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }
button, input, select { font: inherit; color: inherit; }

.topbar {
  position: sticky;
  top: 0;
  z-index: 40;
  background: var(--surface);
  border-bottom: 1px solid var(--border);
  backdrop-filter: blur(8px);
}
.topbar-inner {
  max-width: 1280px;
  margin: 0 auto;
  padding: 14px 20px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.brand {
  display: flex;
  align-items: center;
  gap: 10px;
}
.brand-badge {
  width: 34px;
  height: 34px;
  border-radius: 9px;
  background: var(--accent);
  color: #fff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-weight: 800;
  font-size: 16px;
}
.brand-title {
  margin: 0;
  font-size: 17px;
  font-weight: 700;
}
.brand-sub {
  font-size: 12px;
  color: var(--text-muted);
}
.top-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.mode-switch {
  display: inline-flex;
  background: var(--surface-alt);
  border: 1px solid var(--border);
  border-radius: 9px;
  padding: 3px;
}
.mode-btn {
  border: none;
  background: transparent;
  padding: 6px 14px;
  border-radius: 7px;
  cursor: pointer;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-muted);
}
.mode-btn.active {
  background: var(--surface);
  color: var(--accent);
  box-shadow: var(--shadow);
}
.icon-btn {
  border: 1px solid var(--border);
  background: var(--surface);
  border-radius: 8px;
  padding: 7px 12px;
  cursor: pointer;
  font-size: 13px;
  font-weight: 500;
}
.icon-btn:hover { background: var(--surface-alt); }

.container {
  max-width: 1280px;
  margin: 0 auto;
  padding: 20px;
}
.summary-strip {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 12px;
  margin-bottom: 18px;
}
.kpi-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 14px 16px;
  box-shadow: var(--shadow);
}
.kpi-label {
  font-size: 12px;
  color: var(--text-muted);
}
.kpi-value {
  font-size: 24px;
  font-weight: 800;
  margin-top: 2px;
  letter-spacing: -0.02em;
}
.kpi-hint {
  font-size: 11px;
  color: var(--text-muted);
  margin-top: 2px;
}

.media-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 14px;
}
.tab-pill {
  border: 1px solid var(--border);
  background: var(--surface);
  padding: 6px 13px;
  border-radius: 999px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.tab-pill.active {
  background: var(--accent);
  color: #fff;
  border-color: var(--accent);
}
.tab-count {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(127, 127, 127, 0.14);
}
.tab-pill.active .tab-count {
  background: rgba(255, 255, 255, 0.24);
}

.toolbar {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 12px 14px;
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: center;
  margin-bottom: 14px;
  box-shadow: var(--shadow);
}
.search-input {
  flex: 1 1 220px;
  border: 1px solid var(--border);
  background: var(--bg);
  border-radius: 8px;
  padding: 8px 12px;
  font-size: 13px;
  outline: none;
}
.search-input:focus { border-color: var(--accent); }
.filter-select {
  border: 1px solid var(--border);
  background: var(--bg);
  border-radius: 8px;
  padding: 7px 10px;
  font-size: 13px;
}
.toolbar-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
  font-size: 13px;
  color: var(--text-muted);
}
.active-tag-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  margin-bottom: 14px;
}
.tag-chip {
  border: 1px solid var(--border);
  background: var(--surface);
  border-radius: 999px;
  padding: 3px 10px;
  font-size: 12px;
  cursor: pointer;
  color: var(--text-muted);
}
.tag-chip.active {
  background: var(--accent-soft);
  color: var(--accent);
  border-color: var(--accent);
  font-weight: 600;
}

.gallery-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
  gap: 16px;
}
.card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  cursor: pointer;
  box-shadow: var(--shadow);
  transition: transform 0.14s ease, box-shadow 0.14s ease, border-color 0.14s ease;
}
.card:hover {
  transform: translateY(-2px);
  box-shadow: var(--shadow-lg);
  border-color: var(--accent);
}
.card-cover {
  position: relative;
  height: 180px;
  background: var(--surface-alt);
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
}
.card-cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.cover-fallback {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 16px;
  text-align: center;
  color: #fff;
  font-weight: 700;
}
.cover-fallback-char {
  font-size: 40px;
  line-height: 1;
  opacity: 0.92;
  margin-bottom: 8px;
}
.cover-fallback-sub {
  font-size: 12px;
  opacity: 0.85;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.card-badges {
  position: absolute;
  top: 8px;
  left: 8px;
  right: 8px;
  display: flex;
  justify-content: space-between;
  gap: 6px;
  pointer-events: none;
}
.badge {
  font-size: 11px;
  font-weight: 700;
  padding: 2px 8px;
  border-radius: 999px;
  color: #fff;
  background: rgba(15, 23, 42, 0.72);
  backdrop-filter: blur(4px);
}
.card-body {
  padding: 12px 14px 14px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex: 1;
}
.card-title {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  line-height: 1.35;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.card-creator {
  font-size: 12px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.card-rating-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
}
.stars { color: var(--star); letter-spacing: 1px; font-weight: 700; }
.db-score { color: var(--text-muted); font-size: 11px; }
.card-comment {
  margin: 0;
  font-size: 12.5px;
  color: var(--text-muted);
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.card-footer {
  margin-top: auto;
  padding-top: 6px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
  color: var(--text-muted);
}
.card-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.mini-tag {
  background: var(--surface-alt);
  border-radius: 4px;
  padding: 1px 6px;
  font-size: 11px;
  color: var(--text-muted);
}

.gallery-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.list-row {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 12px 16px;
  display: grid;
  grid-template-columns: 56px 1fr auto;
  gap: 14px;
  align-items: center;
  cursor: pointer;
  box-shadow: var(--shadow);
}
.list-row:hover { border-color: var(--accent); }
.list-thumb {
  width: 56px;
  height: 74px;
  border-radius: 7px;
  overflow: hidden;
  background: var(--surface-alt);
  display: flex;
  align-items: center;
  justify-content: center;
  color: #fff;
  font-weight: 700;
  font-size: 18px;
}
.list-thumb img { width: 100%; height: 100%; object-fit: cover; }

.load-more-wrap {
  text-align: center;
  margin: 24px 0 12px;
}
.load-more-btn {
  border: 1px solid var(--accent);
  background: var(--surface);
  color: var(--accent);
  font-weight: 600;
  padding: 9px 26px;
  border-radius: 999px;
  cursor: pointer;
}
.load-more-btn:hover { background: var(--accent-soft); }
.empty-state {
  text-align: center;
  padding: 56px 20px;
  background: var(--surface);
  border: 1px dashed var(--border);
  border-radius: var(--radius);
  color: var(--text-muted);
}

.analytics-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
  gap: 16px;
}
.panel {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 18px;
  box-shadow: var(--shadow);
}
.panel h3 {
  margin: 0 0 12px;
  font-size: 15px;
  font-weight: 700;
}
.donut-wrap {
  display: flex;
  align-items: center;
  gap: 18px;
  flex-wrap: wrap;
}
.legend-list {
  flex: 1;
  min-width: 150px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 13px;
}
.legend-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.legend-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  display: inline-block;
  margin-right: 6px;
}
.rank-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 13px;
}
.rank-item {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--border);
}
.rank-item:last-child { border-bottom: none; padding-bottom: 0; }

.modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 100;
  background: rgba(15, 23, 42, 0.62);
  display: none;
  align-items: center;
  justify-content: center;
  padding: 20px;
}
.modal-backdrop.open { display: flex; }
.modal-dialog {
  width: 100%;
  max-width: 720px;
  max-height: 88vh;
  overflow-y: auto;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 16px;
  box-shadow: var(--shadow-lg);
  padding: 22px;
}
.modal-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 14px;
  margin-bottom: 14px;
}
.modal-meta-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
  gap: 8px 14px;
  background: var(--surface-alt);
  border-radius: 10px;
  padding: 12px 14px;
  margin: 14px 0;
  font-size: 12.5px;
}
.modal-body-text {
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 14px;
  line-height: 1.7;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 14px;
  margin-top: 12px;
}
.modal-nav {
  margin-top: 16px;
  padding-top: 12px;
  border-top: 1px solid var(--border);
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
}
.hidden { display: none !important; }

@media (max-width: 640px) {
  .topbar-inner { padding: 12px 14px; }
  .container { padding: 14px; }
  .toolbar { gap: 8px; }
  .search-input, .filter-select { width: 100%; min-width: 0; }
  .gallery-grid { grid-template-columns: repeat(auto-fill, minmax(156px, 1fr)); gap: 12px; }
  .list-row { grid-template-columns: 46px 1fr; }
  .modal-backdrop { padding: 10px; }
  .modal-dialog { padding: 16px; max-height: 92vh; }
}
.cover-media {
  width: 100%;
  height: 100%;
}
.card:focus-visible, .list-row:focus-visible, button:focus-visible, select:focus-visible, input:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
@media print {
  .topbar, .toolbar, .media-tabs, .active-tag-bar, .load-more-wrap, .modal-backdrop { display: none !important; }
  body { background: #fff; color: #000; }
  .card { break-inside: avoid; box-shadow: none; }
}
`;
}

function buildAnalyticsSectionHtml(stats) {
  const charts = renderAnalyticsSvgCharts(stats);
  const ov = stats.overview;
  const legendRows = stats.byMedia.map((m) => `
    <div class="legend-item">
      <span><span class="legend-dot" style="background:${escapeHtml(m.color)}"></span>${escapeHtml(m.label)}</span>
      <span><b>${m.count}</b> (${m.share}%)</span>
    </div>`).join('');

  const creatorRows = stats.topCreators.slice(0, 10).map((c) => `
    <li class="rank-item">
      <span><b>${escapeHtml(c.name)}</b> <span style="color:var(--text-muted);font-size:12px;">${escapeHtml(c.titles.slice(0, 2).join(' / '))}</span></span>
      <span>${c.count} 部${c.avgRating ? ` · ${c.avgRating}★` : ''}</span>
    </li>`).join('') || '<li style="color:var(--text-muted);">暂无创作者统计</li>';

  const tagCloud = stats.topTags.slice(0, 24).map((t) => `
    <button type="button" class="tag-chip" data-analytics-tag="${escapeHtml(t.tag)}">#${escapeHtml(t.tag)} (${t.count})</button>
  `).join('') || '<span style="color:var(--text-muted);font-size:13px;">暂无个人标签</span>';

  const rc = stats.ratingContrasts;
  const gemsHtml = rc.underratedGems.slice(0, 6).map((x) => `
    <li class="rank-item">
      <span><b>${escapeHtml(x.title)}</b> (${escapeHtml(x.mediaLabel)})</span>
      <span>我 ${x.myRating}★ / 豆瓣 ${x.doubanRating} (+${x.delta})</span>
    </li>`).join('') || '<li style="color:var(--text-muted);">暂无高反差私藏作品</li>';

  const dissentHtml = rc.overratedDissent.slice(0, 6).map((x) => `
    <li class="rank-item">
      <span><b>${escapeHtml(x.title)}</b> (${escapeHtml(x.mediaLabel)})</span>
      <span>我 ${x.myRating}★ / 豆瓣 ${x.doubanRating} (${x.delta})</span>
    </li>`).join('') || '<li style="color:var(--text-muted);">暂无逆风拔草记录</li>';

  const decadeHtml = stats.decadesDistribution.map((d) => `
    <li class="rank-item">
      <span><b>${escapeHtml(d.decade)}</b></span>
      <span>${d.count} 部${d.avgRating ? ` · 均分 ${d.avgRating}★` : ''}</span>
    </li>`).join('') || '<li style="color:var(--text-muted);">暂无发行年代信息</li>';

  return `
    <section id="view-analytics" class="hidden" aria-label="个人文化档案统计看板">
      <div class="summary-strip">
        <div class="kpi-card">
          <div class="kpi-label">评分画像</div>
          <div class="kpi-value">${ov.avgMyRating ? `${ov.avgMyRating}★` : '—'}</div>
          <div class="kpi-hint">${escapeHtml(ov.ratingStyle)} · 已评 ${ov.ratedCount} 条</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">文字沉淀</div>
          <div class="kpi-value">${ov.totalCommentChars.toLocaleString('en-US')}</div>
          <div class="kpi-hint">${ov.commentedCount} 条含短评或正文</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">最长连续活跃</div>
          <div class="kpi-value">${ov.longestStreak && ov.longestStreak.months ? `${ov.longestStreak.months} 月` : '—'}</div>
          <div class="kpi-hint">${ov.longestStreak && ov.longestStreak.startMonth ? `${escapeHtml(ov.longestStreak.startMonth)} ~ ${escapeHtml(ov.longestStreak.endMonth)}` : '暂无月度连续记录'}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">最活跃年份</div>
          <div class="kpi-value">${ov.peakYear ? `${ov.peakYear.year}` : '—'}</div>
          <div class="kpi-hint">${ov.peakYear ? `全年 ${ov.peakYear.total} 条记录` : '暂无年份数据'}</div>
        </div>
      </div>
      <div class="analytics-grid">
        <div class="panel">
          <h3>媒体构成</h3>
          <div class="donut-wrap">
            <div>${charts.mediaDonutSvg}</div>
            <div class="legend-list">${legendRows}</div>
          </div>
        </div>
        <div class="panel">
          <h3>我的评分分布</h3>
          <div>${charts.ratingBarSvg}</div>
        </div>
        <div class="panel">
          <h3>年度活跃趋势</h3>
          <div>${charts.yearlyTrendSvg}</div>
        </div>
        <div class="panel">
          <h3>高频个人标签（点击跳回画廊筛选）</h3>
          <div style="display:flex;flex-wrap:wrap;gap:6px;">${tagCloud}</div>
        </div>
        <div class="panel">
          <h3>高频创作者 Top 10</h3>
          <ul class="rank-list">${creatorRows}</ul>
        </div>
        <div class="panel">
          <h3>作品年代分布</h3>
          <ul class="rank-list">${decadeHtml}</ul>
        </div>
        <div class="panel">
          <h3>私藏宝藏（我给高分 · 大众偏低）</h3>
          <ul class="rank-list">${gemsHtml}</ul>
        </div>
        <div class="panel">
          <h3>逆风拔草（大众高分 · 我给分克制）</h3>
          <ul class="rank-list">${dissentHtml}</ul>
        </div>
      </div>
    </section>
  `;
}

function buildClientScript() {
  return `
(function () {
  var rawEl = document.getElementById('dbx-archive-data');
  if (!rawEl) return;
  var payload;
  try {
    payload = JSON.parse(rawEl.textContent || '{}');
  } catch (e) {
    return;
  }
  var ALL_ITEMS = Array.isArray(payload.items) ? payload.items : [];
  var MEDIA_ORDER = Array.isArray(payload.mediaOrder) ? payload.mediaOrder : [];
  var MEDIA_LABELS = payload.mediaLabels || {};
  var PAGE_SIZE = 48;

  // 预计算检索索引与媒体计数，避免大型档案每次输入或翻页时重复分配大量字符串
  var MEDIA_COUNTS = { all: ALL_ITEMS.length };
  var SEARCH_INDEX = new Array(ALL_ITEMS.length);
  for (var initIdx = 0; initIdx < ALL_ITEMS.length; initIdx++) {
    var it0 = ALL_ITEMS[initIdx];
    it0._idx = initIdx;
    MEDIA_COUNTS[it0.media] = (MEDIA_COUNTS[it0.media] || 0) + 1;
    SEARCH_INDEX[initIdx] = [
      it0.title,
      it0.subtitle,
      (it0.creators || []).join(' '),
      it0.comment,
      it0.body,
      it0.summary,
      (it0.tags || []).join(' ')
    ].join(' ').toLowerCase();
  }

  var state = {
    mode: 'gallery',
    media: 'all',
    status: 'all',
    rating: 'all',
    year: 'all',
    visibility: 'all',
    tag: '',
    query: '',
    sort: 'date_desc',
    view: 'grid',
    limit: PAGE_SIZE,
    filtered: [],
    modalIndex: -1,
    lastTriggerEl: null
  };

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeUrl(u) {
    var str = String(u || '').trim();
    if (!str || /[\\s"'<>\\x00-\\x1f]/.test(str)) return '';
    return /^https?:\\/\\//i.test(str) ? str : '';
  }

  function safeColor(c) {
    var str = String(c || '').trim();
    return /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(str) ? str : '#1b7f4b';
  }

  function starsText(n) {
    if (!n || n < 1) return '';
    var k = Math.max(1, Math.min(5, Math.round(n)));
    return '★'.repeat(k) + '☆'.repeat(5 - k);
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    var btn = document.getElementById('btn-theme');
    if (btn) btn.textContent = theme === 'dark' ? '浅色模式' : '深色模式';
    try { localStorage.setItem('dbx_gallery_theme', theme); } catch (_) {}
  }

  try {
    var savedTheme = localStorage.getItem('dbx_gallery_theme');
    if (savedTheme === 'dark' || savedTheme === 'light') applyTheme(savedTheme);
  } catch (_) {}

  function initFilterOptions() {
    var yearSel = document.getElementById('filter-year');
    if (!yearSel) return;
    var years = {};
    for (var i = 0; i < ALL_ITEMS.length; i++) {
      if (ALL_ITEMS[i].year) years[ALL_ITEMS[i].year] = true;
    }
    var sortedYears = Object.keys(years).map(Number).sort(function (a, b) { return b - a; });
    for (var j = 0; j < sortedYears.length; j++) {
      var opt = document.createElement('option');
      opt.value = String(sortedYears[j]);
      opt.textContent = sortedYears[j] + ' 年';
      yearSel.appendChild(opt);
    }
  }

  function renderMediaTabs() {
    var wrap = document.getElementById('media-tabs');
    if (!wrap) return;
    var tabs = [['all', '全部', MEDIA_COUNTS.all]];
    for (var k = 0; k < MEDIA_ORDER.length; k++) {
      var code = MEDIA_ORDER[k];
      if (MEDIA_COUNTS[code]) tabs.push([code, MEDIA_LABELS[code] || code, MEDIA_COUNTS[code]]);
    }
    if (MEDIA_COUNTS.other) tabs.push(['other', '其他', MEDIA_COUNTS.other]);

    wrap.innerHTML = tabs.map(function (t) {
      var active = state.media === t[0] ? ' active' : '';
      return '<button type="button" class="tab-pill' + active + '" data-media="' + esc(t[0]) + '" aria-pressed="' + (state.media === t[0] ? 'true' : 'false') + '">' +
        esc(t[1]) + '<span class="tab-count">' + t[2] + '</span></button>';
    }).join('');
  }

  function computeFiltered() {
    var q = state.query.trim().toLowerCase();
    var out = ALL_ITEMS.filter(function (item) {
      if (state.media !== 'all' && item.media !== state.media) return false;
      if (state.status !== 'all' && item.status !== state.status) return false;
      if (state.year !== 'all' && String(item.year || '') !== state.year) return false;
      if (state.visibility === 'private' && item.visibility !== 'private') return false;
      if (state.tag && (!Array.isArray(item.tags) || item.tags.indexOf(state.tag) === -1)) return false;
      if (state.rating === 'rated' && !item.myRating) return false;
      if (state.rating === 'unrated' && item.myRating) return false;
      if (/^[1-5]$/.test(state.rating)) {
        var minR = Number(state.rating);
        if (!item.myRating || item.myRating < minR) return false;
      }
      if (q) {
        var hay = SEARCH_INDEX[item._idx] || '';
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });

    out.sort(function (a, b) {
      if (state.sort === 'date_asc') return (a.date || '9999').localeCompare(b.date || '9999');
      if (state.sort === 'my_rating_desc') return (b.myRating || 0) - (a.myRating || 0) || (b.date || '').localeCompare(a.date || '');
      if (state.sort === 'douban_rating_desc') return (b.doubanRating || 0) - (a.doubanRating || 0) || (b.date || '').localeCompare(a.date || '');
      if (state.sort === 'release_desc') return (b.releaseYear || 0) - (a.releaseYear || 0);
      if (state.sort === 'title_asc') return (a.title || '').localeCompare(b.title || '', 'zh-Hans-CN');
      return (b.date || '').localeCompare(a.date || '');
    });

    state.filtered = out;
  }

  function renderFallbackCover(item) {
    var ch = (item.title || item.mediaShort || '豆').slice(0, 1);
    return '<div class="cover-fallback" style="background:' + safeColor(item.mediaColor) + '">' +
      '<div class="cover-fallback-char">' + esc(ch) + '</div>' +
      '<div class="cover-fallback-sub">' + esc(item.title) + '</div></div>';
  }

  function renderCard(item, idx) {
    var coverUrl = safeUrl(item.cover);
    var color = safeColor(item.mediaColor);
    var coverHtml = coverUrl
      ? '<div class="cover-media"><img src="' + esc(coverUrl) + '" alt="' + esc(item.title) + '" loading="lazy" referrerpolicy="no-referrer" data-fallback-idx="' + idx + '"></div>'
      : '<div class="cover-media">' + renderFallbackCover(item) + '</div>';
    var statusBadge = item.statusLabel ? '<span class="badge">' + esc(item.statusLabel) + '</span>' : '';
    var privBadge = item.visibility === 'private' ? '<span class="badge">仅自己可见</span>' : '';
    var creators = (item.creators || []).slice(0, 2).join(' / ');
    var snippet = item.comment || item.body || item.summary || '';
    var tagsHtml = (item.tags || []).slice(0, 3).map(function (t) {
      return '<span class="mini-tag">#' + esc(t) + '</span>';
    }).join('');

    return '<article class="card" role="button" data-open-idx="' + idx + '" tabindex="0" aria-label="查看详情：' + esc(item.title) + '">' +
      '<div class="card-cover">' + coverHtml +
        '<div class="card-badges"><span class="badge" style="background:' + color + '">' + esc(item.mediaLabel) + '</span>' +
        '<span>' + statusBadge + ' ' + privBadge + '</span></div>' +
      '</div>' +
      '<div class="card-body">' +
        '<h4 class="card-title">' + esc(item.title) + '</h4>' +
        (creators ? '<div class="card-creator">' + esc(creators) + '</div>' : '') +
        '<div class="card-rating-row">' +
          '<span class="stars">' + esc(starsText(item.myRating)) + '</span>' +
          (item.doubanRating ? '<span class="db-score">豆瓣 ' + esc(item.doubanRating) + '</span>' : '') +
        '</div>' +
        (snippet ? '<p class="card-comment">' + esc(snippet.slice(0, 110)) + '</p>' : '') +
        '<div class="card-footer">' +
          '<div class="card-tags">' + tagsHtml + '</div>' +
          '<span>' + esc(item.date || (item.releaseYear ? String(item.releaseYear) : '')) + '</span>' +
        '</div>' +
      '</div>' +
    '</article>';
  }

  function renderListRow(item, idx) {
    var coverUrl = safeUrl(item.cover);
    var color = safeColor(item.mediaColor);
    var thumb = coverUrl
      ? '<div class="list-thumb" style="background:' + color + '"><img src="' + esc(coverUrl) + '" alt="" loading="lazy" referrerpolicy="no-referrer" data-list-fallback-idx="' + idx + '"></div>'
      : '<div class="list-thumb" style="background:' + color + '">' + esc((item.title || '豆').slice(0, 1)) + '</div>';
    var creators = (item.creators || []).slice(0, 3).join(' / ');
    var snippet = (item.comment || item.body || '').slice(0, 90);
    return '<article class="list-row" role="button" data-open-idx="' + idx + '" tabindex="0" aria-label="查看详情：' + esc(item.title) + '">' +
      thumb +
      '<div>' +
        '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
          '<span class="badge" style="background:' + color + '">' + esc(item.mediaLabel) + '</span>' +
          (item.statusLabel ? '<span class="mini-tag">' + esc(item.statusLabel) + '</span>' : '') +
          '<strong>' + esc(item.title) + '</strong>' +
        '</div>' +
        (creators ? '<div class="card-creator" style="margin-top:3px;">' + esc(creators) + '</div>' : '') +
        (snippet ? '<div style="font-size:12.5px;color:var(--text-muted);margin-top:4px;">' + esc(snippet) + '</div>' : '') +
      '</div>' +
      '<div style="text-align:right;font-size:12px;">' +
        '<div class="stars">' + esc(starsText(item.myRating)) + '</div>' +
        '<div style="color:var(--text-muted);">' + esc(item.date || '') + '</div>' +
      '</div>' +
    '</article>';
  }

  function renderActiveTagBar() {
    var bar = document.getElementById('active-tag-bar');
    if (!bar) return;
    if (!state.tag) {
      bar.classList.add('hidden');
      bar.innerHTML = '';
      return;
    }
    bar.classList.remove('hidden');
    bar.innerHTML = '<span style="font-size:12px;color:var(--text-muted);">当前标签筛选：</span>' +
      '<button type="button" class="tag-chip active" id="btn-clear-tag">#' + esc(state.tag) + ' ×</button>';
  }

  function renderGallery() {
    computeFiltered();
    renderMediaTabs();
    renderActiveTagBar();

    var container = document.getElementById('gallery-items');
    var countEl = document.getElementById('result-count');
    var moreWrap = document.getElementById('load-more-wrap');
    if (!container) return;

    if (countEl) {
      countEl.textContent = '共匹配 ' + state.filtered.length + ' / ' + ALL_ITEMS.length + ' 条记录';
    }

    if (!state.filtered.length) {
      container.className = '';
      container.innerHTML = '<div class="empty-state">没有找到符合当前筛选条件的记录，试试清空关键词或切换媒体分类。</div>';
      if (moreWrap) moreWrap.classList.add('hidden');
      return;
    }

    var slice = state.filtered.slice(0, state.limit);
    container.className = state.view === 'list' ? 'gallery-list' : 'gallery-grid';
    container.innerHTML = slice.map(function (item, i) {
      return state.view === 'list' ? renderListRow(item, i) : renderCard(item, i);
    }).join('');

    var imgs = container.querySelectorAll('img[data-fallback-idx]');
    for (var i = 0; i < imgs.length; i++) {
      imgs[i].addEventListener('error', function () {
        var idx = Number(this.getAttribute('data-fallback-idx'));
        var target = state.filtered[idx];
        if (target && this.parentNode) {
          this.parentNode.innerHTML = renderFallbackCover(target);
        }
      });
    }

    var listImgs = container.querySelectorAll('img[data-list-fallback-idx]');
    for (var li = 0; li < listImgs.length; li++) {
      listImgs[li].addEventListener('error', function () {
        var idx = Number(this.getAttribute('data-list-fallback-idx'));
        var target = state.filtered[idx];
        if (target && this.parentNode) {
          this.parentNode.textContent = (target.title || target.mediaShort || '豆').slice(0, 1);
        }
      });
    }

    if (moreWrap) {
      if (state.filtered.length > slice.length) {
        moreWrap.classList.remove('hidden');
        var btn = document.getElementById('btn-load-more');
        if (btn) btn.textContent = '加载更多（剩余 ' + (state.filtered.length - slice.length) + ' 条）';
      } else {
        moreWrap.classList.add('hidden');
      }
    }
  }

  function openModal(idx, triggerEl) {
    if (idx < 0 || idx >= state.filtered.length) return;
    if (triggerEl) state.lastTriggerEl = triggerEl;
    state.modalIndex = idx;
    var item = state.filtered[idx];
    var backdrop = document.getElementById('detail-modal');
    var content = document.getElementById('modal-content');
    if (!backdrop || !content) return;

    var linkUrl = safeUrl(item.url);
    var color = safeColor(item.mediaColor);
    var extraHtml = (item.extra || []).map(function (pair) {
      return '<div><span style="color:var(--text-muted);">' + esc(pair[0]) + '：</span><b>' + esc(pair[1]) + '</b></div>';
    }).join('');
    var tagsHtml = (item.tags || []).map(function (t) {
      return '<button type="button" class="tag-chip" data-modal-tag="' + esc(t) + '">#' + esc(t) + '</button>';
    }).join('');

    content.innerHTML =
      '<div class="modal-head">' +
        '<div>' +
          '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px;">' +
            '<span class="badge" style="background:' + color + '">' + esc(item.mediaLabel) + '</span>' +
            (item.statusLabel ? '<span class="mini-tag">' + esc(item.statusLabel) + '</span>' : '') +
            (item.visibility === 'private' ? '<span class="mini-tag">仅自己可见</span>' : '') +
          '</div>' +
          '<h2 style="margin:0;font-size:20px;">' + esc(item.title) + '</h2>' +
          (item.creators && item.creators.length ? '<div style="color:var(--text-muted);font-size:13px;margin-top:4px;">' + esc(item.creators.join(' / ')) + '</div>' : '') +
        '</div>' +
        '<button type="button" class="icon-btn" id="btn-modal-close" aria-label="关闭详情弹窗">关闭</button>' +
      '</div>' +
      '<div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap;font-size:13px;">' +
        (item.myRating ? '<span class="stars" style="font-size:15px;">' + esc(starsText(item.myRating)) + ' (' + item.myRating + '/5)</span>' : '<span style="color:var(--text-muted);">未评分</span>') +
        (item.doubanRating ? '<span>豆瓣评分：<b>' + esc(item.doubanRating) + '</b></span>' : '') +
        (item.date ? '<span>标记/发布：<b>' + esc(item.date) + '</b></span>' : '') +
        (linkUrl ? '<a href="' + esc(linkUrl) + '" target="_blank" rel="noopener noreferrer">在豆瓣查看原文 ↗</a>' : '') +
      '</div>' +
      (extraHtml ? '<div class="modal-meta-grid">' + extraHtml + '</div>' : '') +
      (tagsHtml ? '<div style="display:flex;flex-wrap:wrap;gap:6px;margin:10px 0;">' + tagsHtml + '</div>' : '') +
      (item.comment ? '<div class="modal-body-text"><b>我的短评：</b>\\n' + esc(item.comment) + '</div>' : '') +
      (item.body ? '<div class="modal-body-text">' + esc(item.body) + '</div>' : '') +
      (item.summary ? '<div class="modal-body-text" style="color:var(--text-muted);"><b>简介：</b>\\n' + esc(item.summary) + '</div>' : '') +
      '<div class="modal-nav">' +
        '<button type="button" class="icon-btn" id="btn-modal-prev"' + (idx <= 0 ? ' disabled' : '') + '>← 上一条</button>' +
        '<span style="font-size:12px;color:var(--text-muted);">' + (idx + 1) + ' / ' + state.filtered.length + '</span>' +
        '<button type="button" class="icon-btn" id="btn-modal-next"' + (idx >= state.filtered.length - 1 ? ' disabled' : '') + '>下一条 →</button>' +
      '</div>';

    backdrop.classList.add('open');
    var closeBtn = document.getElementById('btn-modal-close');
    if (closeBtn && typeof closeBtn.focus === 'function') closeBtn.focus();
  }

  function closeModal() {
    var backdrop = document.getElementById('detail-modal');
    if (backdrop) backdrop.classList.remove('open');
    state.modalIndex = -1;
    if (state.lastTriggerEl && typeof state.lastTriggerEl.focus === 'function') {
      try { state.lastTriggerEl.focus(); } catch (_) {}
    }
    state.lastTriggerEl = null;
  }

  function switchMode(mode) {
    state.mode = mode;
    var gView = document.getElementById('view-gallery');
    var aView = document.getElementById('view-analytics');
    var gBtn = document.getElementById('btn-mode-gallery');
    var aBtn = document.getElementById('btn-mode-analytics');
    if (gView) gView.classList.toggle('hidden', mode !== 'gallery');
    if (aView) aView.classList.toggle('hidden', mode !== 'analytics');
    if (gBtn) gBtn.classList.toggle('active', mode === 'gallery');
    if (aBtn) aBtn.classList.toggle('active', mode === 'analytics');
  }

  document.addEventListener('click', function (ev) {
    var target = ev.target;
    if (!target || !target.closest) return;

    var tabBtn = target.closest('[data-media]');
    if (tabBtn) {
      state.media = tabBtn.getAttribute('data-media') || 'all';
      state.limit = PAGE_SIZE;
      renderGallery();
      return;
    }

    var openCard = target.closest('[data-open-idx]');
    if (openCard) {
      openModal(Number(openCard.getAttribute('data-open-idx')), openCard);
      return;
    }

    var aTag = target.closest('[data-analytics-tag]');
    if (aTag) {
      state.tag = aTag.getAttribute('data-analytics-tag') || '';
      state.limit = PAGE_SIZE;
      switchMode('gallery');
      renderGallery();
      return;
    }

    var mTag = target.closest('[data-modal-tag]');
    if (mTag) {
      state.tag = mTag.getAttribute('data-modal-tag') || '';
      state.limit = PAGE_SIZE;
      closeModal();
      renderGallery();
      return;
    }

    if (target.id === 'btn-clear-tag') {
      state.tag = '';
      state.limit = PAGE_SIZE;
      renderGallery();
      return;
    }
    if (target.id === 'btn-load-more') {
      state.limit += PAGE_SIZE;
      renderGallery();
      return;
    }
    if (target.id === 'btn-modal-close' || target.id === 'detail-modal') {
      closeModal();
      return;
    }
    if (target.id === 'btn-modal-prev') {
      openModal(state.modalIndex - 1);
      return;
    }
    if (target.id === 'btn-modal-next') {
      openModal(state.modalIndex + 1);
      return;
    }
    if (target.id === 'btn-mode-gallery') {
      switchMode('gallery');
      return;
    }
    if (target.id === 'btn-mode-analytics') {
      switchMode('analytics');
      return;
    }
    if (target.id === 'btn-theme') {
      var cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      applyTheme(cur);
      return;
    }
    if (target.id === 'btn-view-toggle') {
      state.view = state.view === 'grid' ? 'list' : 'grid';
      target.textContent = state.view === 'grid' ? '切换列表视图' : '切换卡片视图';
      renderGallery();
      return;
    }
    if (target.id === 'btn-reset-filters') {
      state.media = 'all';
      state.status = 'all';
      state.rating = 'all';
      state.year = 'all';
      state.visibility = 'all';
      state.tag = '';
      state.query = '';
      state.sort = 'date_desc';
      state.limit = PAGE_SIZE;
      var sEl = document.getElementById('search-input'); if (sEl) sEl.value = '';
      var stEl = document.getElementById('filter-status'); if (stEl) stEl.value = 'all';
      var rEl = document.getElementById('filter-rating'); if (rEl) rEl.value = 'all';
      var yEl = document.getElementById('filter-year'); if (yEl) yEl.value = 'all';
      var vEl = document.getElementById('filter-visibility'); if (vEl) vEl.value = 'all';
      var soEl = document.getElementById('sort-select'); if (soEl) soEl.value = 'date_desc';
      renderGallery();
    }
  });

  document.addEventListener('keydown', function (ev) {
    if (state.modalIndex >= 0) {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        closeModal();
      } else if (ev.key === 'ArrowLeft' && state.modalIndex > 0) {
        ev.preventDefault();
        openModal(state.modalIndex - 1);
      } else if (ev.key === 'ArrowRight' && state.modalIndex < state.filtered.length - 1) {
        ev.preventDefault();
        openModal(state.modalIndex + 1);
      }
      return;
    }
    if (ev.key === 'Enter' || ev.key === ' ') {
      var activeCard = ev.target && ev.target.closest ? ev.target.closest('[data-open-idx]') : null;
      if (activeCard) {
        ev.preventDefault();
        openModal(Number(activeCard.getAttribute('data-open-idx')), activeCard);
      }
    }
  });

  function bindChange(id, prop) {
    var el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('change', function () {
      state[prop] = el.value;
      state.limit = PAGE_SIZE;
      renderGallery();
    });
  }

  var searchTimer = null;
  var searchEl = document.getElementById('search-input');
  if (searchEl) {
    searchEl.addEventListener('input', function () {
      var val = searchEl.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(function () {
        state.query = val;
        state.limit = PAGE_SIZE;
        renderGallery();
      }, 120);
    });
  }

  bindChange('filter-status', 'status');
  bindChange('filter-rating', 'rating');
  bindChange('filter-year', 'year');
  bindChange('filter-visibility', 'visibility');
  bindChange('sort-select', 'sort');

  initFilterOptions();
  renderGallery();
})();
`;
}

/**
 * 构建完整自包含的离线静态 HTML 个人书影音画廊。
 * @param {Array<object>} rawItems
 * @param {{ title?: string, ownerName?: string, generatedAt?: string, fileName?: string }} [options]
 */
export function buildHtmlGallery(rawItems, options = {}) {
  const shouldDedupe = options.dedupe !== false;
  const deduped = shouldDedupe
    ? dedupeArchiveItems(rawItems)
    : {
        items: Array.isArray(rawItems) ? rawItems.filter((x) => x && typeof x === 'object') : [],
        rawCount: Array.isArray(rawItems) ? rawItems.filter((x) => x && typeof x === 'object').length : 0,
        duplicateRemoved: 0,
      };
  const list = deduped.items;
  const normalized = list.map((item, idx) => normalizeGalleryItem(item, idx));
  const stats = analyzeArchive(list, { dedupe: false });
  stats.overview.rawCount = deduped.rawCount;
  stats.overview.duplicateRemoved = deduped.duplicateRemoved;
  const ov = stats.overview;

  const generatedAt = toStr(options.generatedAt) || new Date().toISOString().slice(0, 10);
  const ownerName = toStr(options.ownerName);
  const pageTitle = toStr(options.title) || (ownerName ? `${ownerName} 的豆瓣书影音离线画廊` : '我的豆瓣书影音离线画廊');
  const fileName = toStr(options.fileName) || 'douban-archive.html';

  const mediaLabels = {};
  for (const key of Object.keys(ANALYTICS_MEDIA_META)) {
    mediaLabels[key] = ANALYTICS_MEDIA_META[key].label;
  }

  const embeddedPayload = {
    generatedAt,
    ownerName,
    mediaOrder: ANALYTICS_MEDIA_ORDER,
    mediaLabels,
    items: normalized,
  };

  const html = `<!doctype html>
<html lang="zh-CN" data-theme="light">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(pageTitle)}</title>
  <style>${buildCssStyles()}</style>
</head>
<body>
  <header class="topbar">
    <div class="topbar-inner">
      <div class="brand">
        <span class="brand-badge" aria-hidden="true">豆</span>
        <div>
          <h1 class="brand-title">${escapeHtml(pageTitle)}</h1>
          <div class="brand-sub">离线单文件归档 · 生成于 ${escapeHtml(generatedAt)} · 共 ${ov.total} 条记录</div>
        </div>
      </div>
      <div class="top-actions">
        <div class="mode-switch" role="tablist" aria-label="视图切换">
          <button type="button" class="mode-btn active" id="btn-mode-gallery">画廊浏览</button>
          <button type="button" class="mode-btn" id="btn-mode-analytics">统计看板</button>
        </div>
        <button type="button" class="icon-btn" id="btn-theme">深色模式</button>
      </div>
    </div>
  </header>

  <main class="container">
    <section id="view-gallery">
      <div class="summary-strip">
        <div class="kpi-card">
          <div class="kpi-label">收录总计</div>
          <div class="kpi-value">${ov.total}</div>
          <div class="kpi-hint">${ov.firstDate && ov.lastDate ? `${escapeHtml(ov.firstDate)} ~ ${escapeHtml(ov.lastDate)}` : '个人书影音档案'}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">已评分条目</div>
          <div class="kpi-value">${ov.ratedCount}</div>
          <div class="kpi-hint">均分 ${ov.avgMyRating ? `${ov.avgMyRating} / 5` : '—'}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">含短评 / 正文</div>
          <div class="kpi-value">${ov.commentedCount}</div>
          <div class="kpi-hint">累计 ${ov.totalCommentChars.toLocaleString('en-US')} 字</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">覆盖品类</div>
          <div class="kpi-value">${stats.byMedia.length}</div>
          <div class="kpi-hint">${escapeHtml(stats.byMedia.map((m) => m.label).join(' / ') || '暂无')}</div>
        </div>
      </div>

      <nav class="media-tabs" id="media-tabs" aria-label="媒体分类"></nav>

      <div class="toolbar">
        <input type="search" id="search-input" class="search-input" placeholder="搜索标题、作者/导演、短评、正文或标签…" aria-label="搜索条目">
        <select id="filter-status" class="filter-select" aria-label="按状态筛选">
          <option value="all">全部状态</option>
          <option value="collect">已完成（读/看/听过）</option>
          <option value="do">进行中（在读/看/听）</option>
          <option value="wish">意向（想读/看/听）</option>
        </select>
        <select id="filter-rating" class="filter-select" aria-label="按评分筛选">
          <option value="all">全部评分</option>
          <option value="5">仅 5 星</option>
          <option value="4">4 星及以上</option>
          <option value="3">3 星及以上</option>
          <option value="rated">已评分</option>
          <option value="unrated">未评分</option>
        </select>
        <select id="filter-year" class="filter-select" aria-label="按年份筛选">
          <option value="all">全部年份</option>
        </select>
        <select id="filter-visibility" class="filter-select" aria-label="按可见性筛选">
          <option value="all">全部可见性</option>
          <option value="private">仅自己可见</option>
        </select>
        <select id="sort-select" class="filter-select" aria-label="排序方式">
          <option value="date_desc">标记时间：新 → 旧</option>
          <option value="date_asc">标记时间：旧 → 新</option>
          <option value="my_rating_desc">我的评分：高 → 低</option>
          <option value="douban_rating_desc">豆瓣评分：高 → 低</option>
          <option value="release_desc">发行年份：新 → 旧</option>
          <option value="title_asc">标题：A → Z</option>
        </select>
        <button type="button" class="icon-btn" id="btn-view-toggle">切换列表视图</button>
        <button type="button" class="icon-btn" id="btn-reset-filters">重置</button>
      </div>

      <div id="active-tag-bar" class="active-tag-bar hidden"></div>
      <div class="toolbar-meta">
        <span id="result-count"></span>
        <span>点击任意卡片查看完整详情 · 支持键盘 ← / → 切换</span>
      </div>

      <div id="gallery-items"></div>
      <div id="load-more-wrap" class="load-more-wrap hidden">
        <button type="button" class="load-more-btn" id="btn-load-more">加载更多</button>
      </div>
    </section>

    ${buildAnalyticsSectionHtml(stats)}
  </main>

  <div class="modal-backdrop" id="detail-modal" role="dialog" aria-modal="true" aria-label="条目详情">
    <div class="modal-dialog" id="modal-content"></div>
  </div>

  <script id="dbx-archive-data" type="application/json">${escapeJsonForScript(embeddedPayload)}</script>
  <script>${buildClientScript()}</script>
</body>
</html>
`;

  return {
    fileName,
    html,
    stats,
    itemCount: normalized.length,
  };
}
