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
/** 条目级容器（强）：命中即认为找到了「这一条」的范围 */
export const ITEM_CONTAINER_SELECTOR = [
  '.item',
  '.doulist-item',
  '.subject-item',
  '.grid-view > div',
  '.article > div',
].join(', ');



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

/** 这个容器里出现了几个不同的 subject —— >1 说明它是包着多条的外壳，不是条目本身 */
function countDistinctSubjects(node) {
  if (!node || !node.querySelectorAll) return 0;
  const ids = new Set();
  for (const a of node.querySelectorAll(SUBJECT_ANCHOR_SELECTOR)) {
    const m = String(a.getAttribute('href') || '').match(/subject\/(\d+)/);
    if (m) ids.add(m[1]);
  }
  return ids.size;
}

/**
 * 从条目锚点往上找「这一条的容器」——决定 `.date` / `.comment` / `.abstract` 能不能读到。
 *
 * 为什么要单独抽出来（第 14 轮 P1b，E2E.90 把它抓出来的）：
 * 旧实现是一个 while 循环，命中**任意**选择器就立刻 break，选择器里包含 `li`。
 * 于是豆瓣书籍/影视列表这种
 *   div.item > div.info > ul.title > li > a
 * 结构会从 `li` 就停下——而 `.date`（标记日期 + 我的评分）与 `.comment`（简评）
 * 是 `ul.title` 的**兄弟**，不在 `li` 里面。后果是这些字段静默变空：
 * 用户看到的不是「抓错了」，而是「这一列怎么没东西」。
 *
 * 规则（就近优先，不越拿越大）：
 *   1. 往上找**最近的**强容器（`.item` / `.doulist-item` / `.subject-item` /
 *      `.grid-view > div` / `.article > div`），找到就用；
 *   2. 一个都没有才退回最近的 `li`（doulist 之类的整条就是一个 li 的结构）；
 *   3. 连 `li` 都没有（锚点直接裸在容器里）就返回锚点自己 —— 与旧行为一致，
 *      绝不为了「多拿一点」跳到别的外层而把相邻条目串成一个。
 *
 * @param {Element|null} anchor
 * @param {{body?: Element|null}} doc
 * @returns {Element|null}
 */
export function findItemContainer(anchor, doc = (anchor && anchor.ownerDocument) || null) {
  if (!anchor || !anchor.matches) return anchor || null;
  const body = doc && doc.body ? doc.body : null;
  let nearestLi = null;
  let cur = anchor;
  while (cur && cur !== body) {
    if (cur.matches) {
      if (cur.matches(ITEM_CONTAINER_SELECTOR)) {
        // 规则 1：就近的强容器 —— 但它必须「只装这一条」。若里面出现了两个不同的
        // subject，说明这是个包着多条的外壳，宁可退回窄容器：
        // **拿错相邻条目的日期比留空更难发现**（空列至少看得见）。
        if (countDistinctSubjects(cur) <= 1) return cur;
      }
      if (!nearestLi && cur.matches('li')) nearestLi = cur; // 规则 2 的候选，继续往上找
    }
    cur = cur.parentElement;
  }
  return nearestLi || anchor;
}
