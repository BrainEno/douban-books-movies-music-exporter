// 从 src/userscript-entry.js 拆出的纯备份辅助函数（无 DOM / GM_* 副作用）。
// 仅依赖现有纯模块，便于独立复用与单测；由 build.mjs 经 esbuild 打包进单文件 script.user.js。
import { filterItemsByCollectionStatus } from './collection-status.mjs';
import { utf8Bytes } from './zip-builder.mjs';

export const BACKUP_DIR_NAMES = {
  book: "books",
  movie: "movies",
  music: "music",
  note: "notes",
  broadcast: "broadcasts",
  misc: "misc",
};

/** 判定"这一页是真空列表"还是"结构不认识了" */
export function classifyEmptySubjectList(doc, containerSelectors = []) {
  const EMPTY_NOTICE = /还没有|暂无|没有(任何)?(标记|条目|记录)|一个也(没|都)|还没有标/;
  try {
    const container = containerSelectors.some((sel) => {
      try {
        return Boolean(doc.querySelector(sel));
      } catch (_) {
        return false;
      }
    });
    const text = String(doc.body?.textContent || "").replace(/\s+/g, "");
    const notice = EMPTY_NOTICE.test(text);
    // 连条目链接都没有 + 一句空提示都没有 = 大概率不是"没数据"
    if (container || notice) return { confirmedEmpty: true, reason: "" };
    return {
      confirmedEmpty: false,
      reason: "页面里没有可识别的列表容器，也没有「还没有标记」之类的空提示：结构可能已改版",
    };
  } catch (error) {
    return {
      confirmedEmpty: false,
      reason: `空列表判定失败：${String(error?.message || error)}`,
    };
  }
}

export function readStartFromUrl(url) {
  try {
    return Number(new URL(url).searchParams.get("start") || "0");
  } catch (_) {
    return 0;
  }
}

/** 把筛选应用到"分组后的交付副本"上；返回新 Map，原 map 与其中的条目对象都不动 */
export function applyStatusFilterToGroups(grouped, statuses) {
  const stats = { kept: 0, dropped: 0, unknown: [], byMedia: {}, applied: false };
  const out = new Map();
  for (const [group, list] of grouped) {
    const result = filterItemsByCollectionStatus(list, statuses || {});
    out.set(group, result.items);
    stats.kept += result.keptCount;
    stats.dropped += result.droppedCount;
    stats.applied = stats.applied || result.applied;
    for (const u of result.unknown) {
      if (!stats.unknown.some((x) => x.media === u.media && x.raw === u.raw)) {
        stats.unknown.push(u);
      }
    }
    for (const [media, bucket] of Object.entries(result.byMedia)) {
      const target = (stats.byMedia[media] =
        stats.byMedia[media] || { total: 0, kept: 0, dropped: 0, byStatus: {} });
      target.total += bucket.total;
      target.kept += bucket.kept;
      target.dropped += bucket.dropped;
      for (const [slot, n] of Object.entries(bucket.byStatus)) {
        target.byStatus[slot] = (target.byStatus[slot] || 0) + n;
      }
    }
  }
  return { grouped: out, stats };
}

export function byteLengthOfBackupData(data) {
  if (data instanceof Uint8Array) return data.length;
  if (typeof Blob !== "undefined" && data instanceof Blob) return data.size;
  return utf8Bytes(String(data ?? "")).length;
}
