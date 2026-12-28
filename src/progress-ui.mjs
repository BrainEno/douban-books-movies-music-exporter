// 进度条、分阶段胶囊与完成摘要卡的纯数据计算模块
// 零 DOM 依赖，便于单元测试直接校验，UI 层只负责把返回的结构挂到 DOM 上。

export const MEDIA_STAGE_ORDER = ["book", "movie", "music", "note", "broadcast"];

export const MEDIA_STAGE_META = Object.freeze({
  book: Object.freeze({ key: "book", label: "书籍", icon: "📚", dir: "books" }),
  movie: Object.freeze({ key: "movie", label: "电影", icon: "🎬", dir: "movies" }),
  music: Object.freeze({ key: "music", label: "音乐", icon: "🎵", dir: "music" }),
  note: Object.freeze({ key: "note", label: "日记", icon: "📝", dir: "notes" }),
  broadcast: Object.freeze({ key: "broadcast", label: "广播", icon: "💬", dir: "broadcasts" }),
});

/**
 * 将毫秒数格式化为紧凑时钟文案：
 * - < 1 小时 → "00:05" / "12:34"
 * - >= 1 小时 → "1h 05m"
 */
export function formatDurationClock(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return "00:00";
  const totalSec = Math.floor(n / 1000);
  if (totalSec >= 3600) {
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    return `${h}h ${String(m).padStart(2, "0")}m`;
  }
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/**
 * 友好格式化文件体积（B / KB / MB）。
 */
export function formatFileSize(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function inferMediaKey(task) {
  if (!task || typeof task !== "object") return "";
  if (task.media && MEDIA_STAGE_META[task.media]) return task.media;
  const key = String(task.key || "");
  if (key.startsWith("book")) return "book";
  if (key.startsWith("movie")) return "movie";
  if (key.startsWith("music")) return "music";
  if (key.startsWith("note")) return "note";
  if (key.startsWith("broadcast")) return "broadcast";
  return "";
}

/**
 * 将全量备份的细粒度任务列表（最多 11 项：3 媒体×3 状态 + 日记 + 广播）
 * 聚合为面向用户的 5 个媒体阶段胶囊与总进度百分比。
 */
export function summarizeBackupStages(tasks) {
  const list = Array.isArray(tasks) ? tasks : [];
  const buckets = new Map();
  for (const key of MEDIA_STAGE_ORDER) buckets.set(key, []);
  for (const t of list) {
    const m = inferMediaKey(t);
    if (m && buckets.has(m)) buckets.get(m).push(t);
  }

  let totalActive = 0;
  let totalSettled = 0;
  const stages = [];

  for (const key of MEDIA_STAGE_ORDER) {
    const meta = MEDIA_STAGE_META[key];
    const group = buckets.get(key) || [];
    const active = group.filter((t) => t.status !== "skipped");
    const items = active.reduce((sum, t) => sum + (Number(t.items) || 0), 0);
    const pages = active.reduce((sum, t) => sum + (Number(t.pages) || 0), 0);
    const doneCount = active.filter((t) => t.status === "done").length;
    const failedCount = active.filter((t) => t.status === "failed").length;
    const runningCount = active.filter((t) => t.status === "running").length;

    totalActive += active.length;
    totalSettled += doneCount + failedCount;

    let state = "skipped";
    if (active.length > 0) {
      if (runningCount > 0) state = "running";
      else if (doneCount === active.length) state = "done";
      else if (failedCount > 0 && doneCount + failedCount === active.length) {
        state = doneCount > 0 ? "partial" : "failed";
      } else {
        state = "pending";
      }
    }

    stages.push({
      key,
      label: meta.label,
      icon: meta.icon,
      state,
      items,
      pages,
      activeTasks: active.length,
      doneTasks: doneCount,
      failedTasks: failedCount,
    });
  }

  const percent = totalActive > 0 ? Math.min(100, Math.round((totalSettled / totalActive) * 100)) : 100;
  return {
    stages,
    activeTasks: totalActive,
    settledTasks: totalSettled,
    percent,
  };
}

/**
 * 构造备份完成摘要卡的结构化数据。
 */
export function buildCompletionSummaryData({
  items = [],
  manifestTotals = {},
  zipBytes = 0,
  fileCount = 0,
  durationMs = 0,
  incomplete = false,
  hasMultiSheetXlsx = false,
  warnings = [],
  tasks = [],
} = {}) {
  const totals = manifestTotals && typeof manifestTotals === "object" ? manifestTotals : {};
  const categories = [];
  const seenDirs = new Set();

  for (const key of MEDIA_STAGE_ORDER) {
    const meta = MEDIA_STAGE_META[key];
    const count = Number(totals[meta.dir]) || 0;
    seenDirs.add(meta.dir);
    if (count > 0) {
      categories.push({
        key: meta.key,
        dir: meta.dir,
        label: meta.label,
        icon: meta.icon,
        count,
      });
    }
  }
  for (const [dir, rawCount] of Object.entries(totals)) {
    if (seenDirs.has(dir)) continue;
    const count = Number(rawCount) || 0;
    if (count > 0) {
      categories.push({ key: dir, dir, label: dir, icon: "📁", count });
    }
  }

  const totalItems = Array.isArray(items)
    ? items.length
    : categories.reduce((sum, c) => sum + c.count, 0);

  const issueDetails = [];
  const seenIssues = new Set();
  const pushIssue = (text) => {
    const clean = String(text || "").trim();
    if (!clean || seenIssues.has(clean)) return;
    seenIssues.add(clean);
    issueDetails.push(clean);
  };
  for (const t of Array.isArray(tasks) ? tasks : []) {
    if (!t || (t.status !== "failed" && t.status !== "partial")) continue;
    const reason = t.error || t.stoppedBy || (t.status === "failed" ? "抓取失败" : "部分完成");
    pushIssue(`${t.label || t.key || "任务"}：${reason}`);
  }
  for (const w of Array.isArray(warnings) ? warnings : []) {
    pushIssue(w);
  }

  return {
    incomplete: Boolean(incomplete),
    statusLabel: incomplete ? "部分完成（可断点续传）" : "备份完成",
    totalItems,
    elapsedLabel: formatDurationClock(durationMs),
    sizeLabel: formatFileSize(zipBytes),
    fileCount: Number(fileCount) || 0,
    hasMultiSheetXlsx: Boolean(hasMultiSheetXlsx),
    warningCount: Array.isArray(warnings) ? warnings.length : 0,
    issueDetails,
    categories,
  };
}
