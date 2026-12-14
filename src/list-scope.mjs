// ============================================================
// 列表容器限定（P1-16）
//
// 旧实现：`document.querySelectorAll('a[href*="/subject/"]')` —— 整篇文档扫。
// 后果：豆瓣侧栏「推荐／相似条目」、页脚、广告位、"读过这本书的人还读了"里所有 subject
// 链接都会被当成用户标记过的条目导出，导出结果凭空多出条目，
// 而且这类链接没有日期/评分/评价，导出的行是一堆半成品。
//
// 本模块的做法（**只做限定，不做猜测**）：
//   1. 按候选容器选择器逐个统计它们内部的 subject 锚点数量；
//   2. 取"装得最多 subject 链接"的那一组容器（同选择器的多个元素合并，兼容 ul.item-list 的多个 li）；
//   3. 一个候选都没命中 → **退回整篇文档**（container=null），宁可带上侧栏也不要因为
//      豆瓣改版而一条都导不出来；这条兜底必须有，且必须可断言。
//   4. 返回 droppedOutside 计数，供状态栏如实告诉用户"忽略了列表外的 N 个条目链接"。
//
// 只依赖 DOM 接口（querySelectorAll），因此可以在 jsdom 里直接用夹具测。
// ============================================================

/**
 * 候选列表容器，按"越具体越优先"排列。
 * 同级候选命中数相同时取排在前面的（稳定行为，便于回归）。
 */
export const LIST_CONTAINER_SELECTORS = Object.freeze([
  'ul.item-list',
  '.grid-view',
  '#doulist-Items',
  '.doulist-items',
  '.doulist-item',
  '#content .article',
  '#content .item',
  'div.items',
]);

export const SUBJECT_ANCHOR_SELECTOR = 'a[href*="/subject/"]';

function uniqueElements(list) {
  const seen = new Set();
  const out = [];
  for (const el of list) {
    if (!el || seen.has(el)) continue;
    seen.add(el);
    out.push(el);
  }
  return out;
}

/** 该元素是否明显是"页面级容器"（不该被当成列表容器） */
function isPageLevel(el, doc) {
  if (!el) return true;
  if (el === doc || el === doc.body || el === doc.documentElement) return true;
  if (el === doc.getElementById('aside') || el === doc.getElementById('footer')) return true;
  return false;
}

/**
 * 选出最佳列表容器范围。
 *
 * @param {Document|Element} root 扫描根（一般是 document）
 * @param {object} [options]
 * @param {string[]} [options.selectors]
 * @param {string} [options.anchorSelector]
 * @returns {{
 *   anchors: Element[],        // 限定后的条目链接（保持文档顺序）
 *   container: Element|null,   // 主容器（第一个命中的元素，用于日志）
 *   containers: Element[],
 *   selector: string|null,
 *   scannedTotal: number,      // 全篇扫到的 subject 链接数
 *   droppedOutside: number,    // 因限定在列表容器外而被忽略的数量
 *   scoped: boolean,           // 是否真的做了限定（false = 走了整篇兜底）
 * }}
 */
export function pickListScope(root, options = {}) {
  const { selectors = LIST_CONTAINER_SELECTORS, anchorSelector = SUBJECT_ANCHOR_SELECTOR } = options;
  if (!root || typeof root.querySelectorAll !== 'function') {
    return { anchors: [], container: null, containers: [], selector: null, scannedTotal: 0, droppedOutside: 0, scoped: false };
  }
  const doc = root.ownerDocument || root;
  const all = uniqueElements(Array.from(root.querySelectorAll(anchorSelector)));
  const allSet = new Set(all);

  let best = null;
  for (const selector of selectors) {
    const nodes = uniqueElements(Array.from(root.querySelectorAll(selector))).filter((el) => !isPageLevel(el, doc));
    if (!nodes.length) continue;
    const anchorsIn = [];
    for (const node of nodes) {
      for (const a of node.querySelectorAll(anchorSelector)) {
        if (allSet.has(a)) anchorsIn.push(a);
      }
    }
    const uniq = uniqueElements(anchorsIn);
    if (!uniq.length) continue;
    if (!best || uniq.length > best.count) {
      best = { selector, containers: nodes, anchors: uniq, count: uniq.length };
    }
  }

  if (!best) {
    // 兜底：一个候选容器都没命中（豆瓣改版 / 页面结构不同）→ 退回整篇扫描，
    // 宁可多带上侧栏链接，也不要因为限定过度而一条都导不出来。
    return {
      anchors: all,
      container: null,
      containers: [],
      selector: null,
      scannedTotal: all.length,
      droppedOutside: 0,
      scoped: false,
    };
  }

  // 按文档顺序输出（querySelectorAll 的顺序在收集时可能被打乱，这里用 all 的索引重排）
  const order = new Map();
  all.forEach((el, i) => order.set(el, i));
  const ordered = best.anchors.slice().sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));

  return {
    anchors: ordered,
    container: best.containers[0] || null,
    containers: best.containers,
    selector: best.selector,
    scannedTotal: all.length,
    droppedOutside: all.length - ordered.length,
    scoped: true,
  };
}

/**
 * 供 e2e / 日志使用的提示文案（纯函数，方便断言）。
 * @param {{scoped:boolean, selector:string|null, droppedOutside:number, anchors:any[]}} scope
 */
export function describeListScope(scope) {
  if (!scope || !scope.scoped) {
    return '\u672a\u8bc6\u522b\u5230\u5217\u8868\u5bb9\u5668\uff0c\u5df2\u6309\u5168\u9875\u63d0\u53d6\uff08\u53ef\u80fd\u5305\u542b\u4fa7\u680f\u63a8\u8350\uff09';
  }
  const base = `\u5217\u8868\u5bb9\u5668\uff1a${scope.selector}\uff0c\u6761\u76ee\u94fe\u63a5 ${scope.anchors.length} \u4e2a`;
  return scope.droppedOutside > 0 ? `${base}\uff0c\u5ffd\u7565\u5bb9\u5668\u5916 ${scope.droppedOutside} \u4e2a` : base;
}
