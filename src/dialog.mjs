// ============================================================
// 可访问模态框（阶段 5-a）
//
// 现状问题（CODE_REVIEW.md P2-14）：
//   三个对话框（字段预选 / 格式预选 / 断点恢复）各自手写了 ~70 行 DOM 拼接，
//   没有 role="dialog"、没有 aria-modal、Tab 会跑到对话框背后去、ESC 关不掉，
//   而且遮罩点击的默认动作不一致（字段框=取消，恢复框=恢复 —— 后者是"误点即继续抓取"）。
//
// 本模块把三者收敛成一个 openDialog() + 一个复选组工厂，并把行为写死成可测的契约：
//   1. 语义：role="dialog" + aria-modal + aria-labelledby/aria-describedby
//   2. 焦点：打开时聚焦对话框，Tab / Shift+Tab 在对话框内循环（焦点陷阱），
//      关闭后焦点交还给触发元素（键盘用户不会掉回页面顶部）
//   3. ESC 关闭，关闭原因通过 onClose(reason) 区分 escape / backdrop / action / api
//   4. 遮罩点击行为必须显式声明（backdrop: 'close' | 'none'），不再有"看起来一样、
//      实际一个是取消一个是继续"的坑
//   5. 复选组的 全选 / 反选 永不改动必需项（required），避免反选把 Notion 关键列清掉
//   6. 记忆上次选择：纯 localStorage 读写，容量不可用 / 隐私模式时静默降级
//
// 本模块只依赖传入的 doc（DOM Document），因此可以直接在 jsdom 里单测。
// ============================================================

export const DIALOG_Z_INDEX = 2147483647;

export const CLOSE_REASON = Object.freeze({
  ESCAPE: 'escape',
  BACKDROP: 'backdrop',
  ACTION: 'action',
  API: 'api',
});

const OVERLAY_STYLE = [
  'position:fixed',
  'top:0',
  'left:0',
  'width:100vw',
  'height:100vh',
  'background:rgba(0,0,0,0.6)',
  'display:flex',
  'align-items:center',
  'justify-content:center',
  `z-index:${DIALOG_Z_INDEX}`,
].join(';');

const PANEL_STYLE = [
  'background:#fff',
  'border-radius:8px',
  'padding:20px',
  'max-width:600px',
  'width:calc(100vw - 40px)',
  'max-height:82vh',
  'overflow:auto',
  'box-shadow:0 4px 20px rgba(0,0,0,0.3)',
  'font-family:sans-serif',
  'box-sizing:border-box',
  'color:#333',
  'font-size:13px',
  'line-height:1.6',
].join(';');

const BUTTON_STYLE = {
  primary: 'padding:8px 16px;font-size:13px;border:none;border-radius:4px;background:#111;color:#fff;cursor:pointer;',
  secondary: 'padding:8px 16px;font-size:13px;border:1px solid #ccc;border-radius:4px;background:#fff;color:#333;cursor:pointer;',
  ghost: 'padding:4px 10px;font-size:12px;border:1px solid #d9d9d9;border-radius:4px;background:#f7f7f7;color:#555;cursor:pointer;',
};

let uidCounter = 0;
function nextUid(prefix) {
  uidCounter += 1;
  return `${prefix || 'dbx'}-${uidCounter}`;
}

/** 对话框内可聚焦元素（顺序即 Tab 顺序） */
export function getFocusableElements(root) {
  const selector = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
  const list = [];
  const nodes = typeof root.querySelectorAll === 'function' ? root.querySelectorAll(selector) : [];
  for (const el of nodes) {
    // 隐藏元素不可聚焦；jsdom 不实现 offsetParent 语义，这里用显式属性兜底
    if (el.hasAttribute && el.hasAttribute('data-dbx-skip-focus')) continue;
    if (el.getAttribute && el.getAttribute('aria-hidden') === 'true') continue;
    list.push(el);
  }
  return list;
}

/**
 * 打开一个可访问对话框。
 *
 * @param {Document} doc
 * @param {object} config
 * @param {string} config.title 对话框标题（渲染为 <h3>，供 aria-labelledby 与既有测试选择器使用）
 * @param {string} [config.description] 说明文案
 * @param {Array<Node>} [config.contentNodes] 正文节点（**不接受 HTML 字符串**，避免把外部数据当标记插入）
 * @param {Array<{value:string,label:string,kind?:string,title?:string}>} [config.actions]
 * @param {'close'|'none'} [config.backdrop='close'] 点击遮罩的行为
 * @param {boolean} [config.escapable=true]
 * @param {(reason:string, action?:object)=>void} [config.onClose] 关闭回调（reason 见 CLOSE_REASON）
 * @param {boolean} [config.initialFocusFirst=true] 打开后先聚焦首个控件还是对话框本体
 * @returns {{overlay:Element, panel:Element, titleId:string, close:(reason:string,action?:object)=>void, focusables:()=>Element[], setBusy:(busy:boolean)=>void, closed:()=>boolean}}
 */
export function openDialog(doc, config = {}) {
  const {
    title = '',
    description = '',
    contentNodes = [],
    actions = [],
    backdrop = 'close',
    escapable = true,
    onClose = null,
    initialFocusFirst = true,
    mountPoint = null,
    /**
     * 提交前校验（第 10 轮 §一-4）：返回非空字符串 = 不许关闭对话框，把这段话显示给用户。
     * 为什么放在组件里而不是调用方：调用方只能"关掉再重开一个"，那会闪一下并丢勾选状态，
     * 用户会以为程序崩了。拦截发生在 primary 按钮的捕获阶段，因此按钮自己的关闭逻辑不会执行。
     */
    validate = null,
  } = config;

  const uid = nextUid('dbx-dialog');
  const titleId = `${uid}-title`;
  const descId = `${uid}-desc`;

  const overlay = doc.createElement('div');
  overlay.setAttribute('data-dbx-dialog-backdrop', '1');
  overlay.style.cssText = OVERLAY_STYLE;

  const panel = doc.createElement('div');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('aria-labelledby', titleId);
  if (description) panel.setAttribute('aria-describedby', descId);
  panel.setAttribute('tabindex', '-1');
  panel.setAttribute('data-dbx-dialog', '1');
  panel.style.cssText = PANEL_STYLE;

  const titleEl = doc.createElement('h3');
  titleEl.id = titleId;
  titleEl.textContent = title;
  titleEl.style.cssText = 'margin:0 0 12px 0;font-size:16px;color:#333;';
  panel.appendChild(titleEl);

  let descEl = null;
  if (description) {
    descEl = doc.createElement('p');
    descEl.id = descId;
    descEl.textContent = description;
    descEl.style.cssText = 'margin:0 0 16px 0;font-size:12px;color:#666;line-height:1.5;white-space:pre-line;';
    panel.appendChild(descEl);
  }

  const body = doc.createElement('div');
  body.setAttribute('data-dbx-dialog-body', '1');
  for (const node of contentNodes) {
    // 只接受真实 DOM 节点：绝不接受 HTML 字符串（那等于把外部数据当标记插入，
    // 旧代码里 setOverlayActions(html) 就是这类风险点）。非节点值直接跳过。
    if (node && typeof node === 'object' && node.nodeType) body.appendChild(node);
  }
  panel.appendChild(body);

  // 校验信息常驻在同一位置：不弹 alert（alert 会抢焦点并让对话框看起来还开着），
  // 也不自动消失（用户必须看得见"为什么点不动开始按钮"）。
  const errorEl = doc.createElement('p');
  errorEl.setAttribute('data-dbx-dialog-error', '1');
  errorEl.setAttribute('role', 'alert');
  errorEl.setAttribute('aria-live', 'polite');
  errorEl.style.cssText = 'display:none;margin:10px 0 0 0;padding:8px 10px;font-size:12px;line-height:1.5;border-radius:6px;background:#fff4e6;color:#b35c00;border:1px solid #ffd8a8;white-space:pre-line;';
  panel.appendChild(errorEl);
  function showError(message) {
    const text = String(message || '');
    if (text) {
      errorEl.textContent = text;
      errorEl.style.display = 'block';
      if (typeof errorEl.scrollIntoView === 'function') {
        try {
          errorEl.scrollIntoView({ block: 'nearest' });
        } catch (_) {
          /* jsdom 或老浏览器不支持参数就跳过 */
        }
      }
    } else {
      errorEl.textContent = '';
      errorEl.style.display = 'none';
    }
  }

  const footer = doc.createElement('div');
  footer.setAttribute('data-dbx-dialog-actions', '1');
  footer.style.cssText = 'display:flex;justify-content:flex-end;gap:10px;margin-top:16px;';
  const buttons = [];
  for (const action of actions) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.textContent = action.label;
    btn.style.cssText = BUTTON_STYLE[action.kind || 'secondary'] || BUTTON_STYLE.secondary;
    if (action.value !== undefined) btn.setAttribute('data-dbx-action', String(action.value));
    if (action.title) btn.title = action.title;
    if ((action.kind || 'secondary') === 'primary') btn.setAttribute('data-dbx-primary', '1');
    if (typeof validate === 'function' && (action.kind || 'secondary') === 'primary') {
      // 捕获阶段先跑：校验不通过就掐断事件，按钮的关闭监听器根本不会执行
      btn.addEventListener(
        'click',
        (event) => {
          let message = '';
          try {
            message = validate(action) || '';
          } catch (error) {
            message = String((error && error.message) || error);
          }
          if (message) {
            event.preventDefault();
            event.stopPropagation();
            showError(message);
          } else {
            showError('');
          }
        },
        true,
      );
    }
    btn.addEventListener('click', () => {
      close(CLOSE_REASON.ACTION, action);
    });
    footer.appendChild(btn);
    buttons.push(btn);
  }
  panel.appendChild(footer);
  overlay.appendChild(panel);
  (mountPoint || doc.body).appendChild(overlay);

  const opener = doc.activeElement; // 关闭后把焦点还给它
  let isClosed = false;
  let onKeyDown = null;
  let onOverlayClick = null;

  const focusables = () => getFocusableElements(panel);

  function trapFocus(event) {
    if (event.key !== 'Tab') return;
    const items = focusables();
    if (items.length === 0) {
      event.preventDefault();
      return;
    }
    const activeEl = doc.activeElement;
    const first = items[0];
    const last = items[items.length - 1];
    if (event.shiftKey) {
      // 焦点在对话框本体或第一个控件上时，绕到最后一个
      if (activeEl === panel || activeEl === first || !panel.contains(activeEl)) {
        event.preventDefault();
        last.focus();
      }
      return;
    }
    // 焦点不在对话框内（例如刚打开还在 body）→ 先聚焦第一个控件，别把焦点漏到页面背后
    if (!panel.contains(activeEl)) {
      event.preventDefault();
      first.focus();
      return;
    }
    if (activeEl === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function close(reason = CLOSE_REASON.API, action) {
    if (isClosed) return;
    isClosed = true;
    if (onKeyDown) panel.removeEventListener('keydown', onKeyDown);
    if (onOverlayClick) overlay.removeEventListener('click', onOverlayClick);
    if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    // 焦点归还：触发元素还在文档里才还，否则退回 body（面板可能已被重绘）
    try {
      if (opener && typeof opener.focus === 'function' && doc.contains(opener)) opener.focus();
      else if (doc.body) doc.body.focus();
    } catch (_) {
      /* 焦点归还失败不该影响关闭 */
    }
    if (typeof onClose === 'function') {
      try {
        onClose(reason, action);
      } catch (_) {
        /* 调用方回调异常不外溢 */
      }
    }
  }

  onKeyDown = (event) => {
    if (event.key === 'Escape' && escapable) {
      event.preventDefault();
      close(CLOSE_REASON.ESCAPE);
      return;
    }
    trapFocus(event);
  };
  panel.addEventListener('keydown', onKeyDown);

  if (backdrop === 'close') {
    onOverlayClick = (event) => {
      if (event.target === overlay) close(CLOSE_REASON.BACKDROP);
    };
    overlay.addEventListener('click', onOverlayClick);
  }

  // 打开后聚焦：默认聚焦第一个控件（没有则聚焦对话框本体）
  const items = focusables();
  if (initialFocusFirst && items.length > 0) items[0].focus();
  else if (typeof panel.focus === 'function') panel.focus();

  return {
    overlay,
    panel,
    titleId,
    body,
    footer,
    errorEl,
    showError,
    titleEl,
    descEl,
    buttons,
    focusables,
    close,
    closed: () => isClosed,
    /** 抓取进行中：禁用按钮并在 aria-busy 上标注，避免重复提交 */
    setBusy: (busy) => {
      panel.setAttribute('aria-busy', busy ? 'true' : 'false');
      for (const btn of buttons) {
        if (busy) {
          btn.setAttribute('data-dbx-was-disabled', btn.disabled ? '1' : '0');
          btn.disabled = true;
        } else if (btn.getAttribute('data-dbx-was-disabled') !== '1') {
          btn.disabled = false;
        }
      }
    },
  };
}

// ------------------------------------------------------------
// 复选组（字段 / 格式选择共用）
// ------------------------------------------------------------

/**
 * @param {Document} doc
 * @param {object} config
 * @param {Array<{key:string,label:string,required?:boolean}>} config.options
 * @param {Set<string>|string[]} [config.checked] 初始勾选（默认全选）
 * @param {boolean} [config.showToolbar] 渲染 全选 / 反选 / 必需项提示
 * @returns {{container:Element, inputs:HTMLInputElement[], labels:Map<string,Element>,
 *            selectedValues:()=>string[], isChecked:(k:string)=>boolean,
 *            setAll:(v:boolean)=>void, invert:()=>void, apply:(values:Set<string>|string[])=>void,
 *            count:()=>{selected:number,total:number,required:number}}}
 */
export function createCheckboxList(doc, config = {}) {
  const { options = [], checked = null, showToolbar = true, idPrefix = nextUid('dbx-cbl'), maxVisiblePx = 40 * 16 } = config;
  const checkedSet = checked === null || checked === undefined ? null : new Set(checked);

  const container = doc.createElement('div');
  container.id = idPrefix;
  container.setAttribute('data-dbx-checkbox-list', '1');

  const list = doc.createElement('div');
  list.style.cssText = `display:flex;flex-direction:column;gap:6px;max-height:${maxVisiblePx}px;overflow:auto;`;
  const inputs = [];
  const labels = new Map();

  for (const opt of options) {
    const row = doc.createElement('label');
    row.style.cssText = 'display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer;';
    const cb = doc.createElement('input');
    cb.type = 'checkbox';
    cb.value = opt.key;
    cb.dataset.fieldKey = opt.key;
    cb.checked = checkedSet ? checkedSet.has(opt.key) || !!opt.required : true;
    cb.style.cssText = 'margin:0;';
    if (opt.required) {
      cb.disabled = true;
      cb.checked = true;
      cb.title = '必需字段，不可取消';
      cb.setAttribute('data-dbx-required', '1');
    }
    const span = doc.createElement('span');
    span.textContent = opt.required ? `${opt.label} (必需)` : opt.label;
    span.title = opt.key;
    if (opt.required) span.style.cssText = 'color:#d97706;font-weight:600;';
    row.appendChild(cb);
    row.appendChild(span);
    list.appendChild(row);
    inputs.push(cb);
    labels.set(opt.key, row);
  }
  container.appendChild(list);

  const isRequired = (input) => input.getAttribute('data-dbx-required') === '1';
  const selectedValues = () => inputs.filter((i) => i.checked).map((i) => i.value);

  if (showToolbar) {
    const toolbar = doc.createElement('div');
    toolbar.setAttribute('data-dbx-toolbar', '1');
    toolbar.style.cssText = 'display:flex;gap:8px;align-items:center;margin-bottom:8px;font-size:12px;color:#666;';
    const counter = doc.createElement('span');
    counter.setAttribute('data-dbx-count', '1');
    const mkBtn = (label, onClick, value) => {
      const b = doc.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.style.cssText = BUTTON_STYLE.ghost;
      if (value !== undefined) b.setAttribute('data-dbx-action', value);
      b.addEventListener('click', () => {
        onClick();
        updateCounter();
      });
      toolbar.appendChild(b);
      return b;
    };
    mkBtn('全选', () => setAll(true), 'select-all');
    mkBtn('全不选', () => setAll(false), 'select-none');
    mkBtn('反选', () => invert(), 'invert');
    const updateCounter = () => {
      const c = count();
      counter.textContent = `已选 ${c.selected}/${c.total}（含必需 ${c.required} 项）`;
    };
    for (const input of inputs) input.addEventListener('change', updateCounter);
    updateCounter();
    toolbar.appendChild(counter);
    container.insertBefore(toolbar, list);
  }

  /** 全选/全不选都绕开必需项：反选清掉 Notion 关键列会让导入直接缺列 */
  function setAll(value) {
    for (const input of inputs) {
      if (isRequired(input)) {
        input.checked = true;
        continue;
      }
      input.checked = !!value;
    }
  }

  function invert() {
    for (const input of inputs) {
      if (isRequired(input)) {
        input.checked = true;
        continue;
      }
      input.checked = !input.checked;
    }
  }

  function apply(values) {
    const set = new Set(values);
    for (const input of inputs) {
      if (isRequired(input)) {
        input.checked = true;
        continue;
      }
      input.checked = set.has(input.value);
    }
  }

  function count() {
    let required = 0;
    for (const input of inputs) if (isRequired(input)) required += 1;
    const selected = selectedValues().length;
    return { selected, total: inputs.length, required };
  }

  return { container, inputs, labels, list, selectedValues, isChecked: (k) => inputs.some((i) => i.value === k && i.checked), setAll, invert, apply, count };
}

// ------------------------------------------------------------
// 记住上次选择（字段 / 格式）
// ------------------------------------------------------------

/**
 * 纯 localStorage 的偏好读写，永不抛异常（与 src/state.mjs 同一套契约：
 * 偏好只是锦上添花，坏了/写不进去绝不能挡导出）。
 *
 * 失效规则（有单测守着）：
 *   - schemaVersion 不符 → 丢弃（字段增删后老选择没有意义）
 *   - 存档里的 id 不在当前 schema 中 → 逐条剔除（而不是整份丢弃）
 *   - requiredIds 永远并回（否则恢复出一份缺关键列的选择）
 *   - 剔除后为空集 → 视为无记忆（回落到默认全选），不要给用户一份空表
 */
/**
 * 决定"格式勾选框打开时应该勾上哪些"。
 *
 * 优先级是本轮修的产品级缺陷：旧实现只要 localStorage 有历史就无条件用历史，
 * 于是用户在面板下拉里明确选了「只导出 Notion CSV」，弹窗却按上次记录勾上 5 个格式 ——
 * 等于"点错一个格式就会顺带导出其他格式"（多下几个文件，用户还以为只导了一个）。
 *
 * 规则（从高到低）：
 *   1. explicit：本次操作明确带进来的格式（面板下拉的值）→ 一定赢
 *   2. remembered：v2 存档（schemaVersion 相符）
 *   3. legacy：旧版存档（裸数组 / 逗号串 / 单字符串 / 已改名的键值）
 *   4. defaults：首次使用
 *
 * @param {{allKeys:string[], explicit?:string|null, remembered?:Set<string>|null,
 *          legacy?:string[]|null, defaults?:string[]|((string[])=>string[])}} input
 * @returns {{values:Set<string>, source:'explicit'|'history'|'legacy'|'default'}}
 *          纯函数：不碰 storage、不抛异常（脏输入按"不可用"处理）。
 */
export function resolveFormatSelection(input = {}) {
  const allKeys = Array.isArray(input.allKeys) ? input.allKeys : [];
  const all = new Set(allKeys);
  const toSet = (list) => {
    const out = new Set();
    for (const k of list || []) if (all.has(k)) out.add(k);
    return out;
  };
  // 默认值同样要过一遍合法集：调用方给的 defaults 可能来自旧快照（含已删除的格式），
  // 直接返回会得到"勾了但不存在"的选择，确认后写回存档就变成脏数据。
  const fallbackDefault = () =>
    toSet(typeof input.defaults === 'function' ? input.defaults(allKeys) : allKeys);

  const explicit = input.explicit ? String(input.explicit) : '';
  if (explicit && all.has(explicit)) return { values: new Set([explicit]), source: 'explicit' };

  const remembered = input.remembered instanceof Set ? toSet([...input.remembered]) : toSet(input.remembered);
  if (remembered.size) return { values: remembered, source: 'history' };

  const legacy = toSet(input.legacy);
  if (legacy.size) return { values: legacy, source: 'legacy' };

  return { values: fallbackDefault(), source: 'default' };
}

/**
 * 读旧版格式偏好（升级兼容）。
 *
 * 为什么要专门处理：历史版本往同一个 key 里写过 **裸数组**（`["csv","json"]`）、
 * **逗号串**（`"csv,json"`）、**单个字符串**（`"csv"`），以及已经改名/删掉的格式值
 * （如早期的 `csv` → 现在的 `spreadsheet`）。createSelectionMemory 只认 v2 的
 * `{schemaVersion, values}` 结构，遇到这些一律当"没有记忆"，
 * 于是老用户的偏好会被无声清空。
 *
 * @param {unknown} raw JSON.parse 之后的值（或字符串）
 * @param {string[]} allKeys 当前合法的格式键
 * @param {Record<string,string>} [aliases] 旧键 → 新键
 * @returns {string[]} 过滤+改名后的键列表（可能为空，表示确实没有可用记忆）
 */
export function normalizeLegacyFormatSelection(raw, allKeys = [], aliases = {}) {
  const all = new Set(allKeys);
  const push = (out, value) => {
    const mapped = aliases[value] !== undefined ? aliases[value] : value;
    if (all.has(mapped) && !out.includes(mapped)) out.push(mapped);
  };
  if (raw == null) return [];
  if (Array.isArray(raw)) {
    const out = [];
    for (const v of raw) if (typeof v === 'string') push(out, v);
    return out;
  }
  if (typeof raw === 'string') {
    // 可能是 "csv,json"，也可能是 '["csv"]'（早期写成字符串套 JSON 的形态）
    const trimmed = raw.trim();
    if (trimmed.startsWith('[')) {
      try {
        return normalizeLegacyFormatSelection(JSON.parse(trimmed), allKeys, aliases);
      } catch (_) {
        return [];
      }
    }
    const out = [];
    for (const part of trimmed.split(',')) {
      const v = part.trim();
      if (v) push(out, v);
    }
    return out;
  }
  if (typeof raw === 'object') {
    // v2 结构（{schemaVersion, values}）也走这里，方便调用方一次性归一
    if (Array.isArray(raw.values)) return normalizeLegacyFormatSelection(raw.values, allKeys, aliases);
  }
  return [];
}

export function createSelectionMemory(storage, config = {}) {
  const { key, schemaVersion = 1, requiredIds = [], onNotice = null } = config;

  const notice = (message) => {
    if (typeof onNotice === 'function') {
      try {
        onNotice(message);
      } catch (_) {
        /* ignore */
      }
    }
  };

  const readRaw = () => {
    // 区分两类失败：「读不到」（隐私模式 / 配额 / 无 storage）与「读到了但内容坏了」。
    // 混成一类的代价是排查时无从判断该清存档还是该换浏览器设置（F.6/F.8 就是靠这个分开的）。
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
  };

  return {
    key,
    /**
     * @param {string[]} availableIds 当前 schema 的全部字段 id
     * @returns {{ok:boolean, values:Set<string>|null, dropped:string[], reason?:string}}
     */
    load(availableIds = []) {
      const available = new Set(availableIds);
      const read = readRaw();
      if (!read.ok) return { ok: false, values: null, dropped: [], reason: read.reason, error: read.error };
      const data = read.value;
      if (!data || typeof data !== 'object' || !Array.isArray(data.values)) {
        return { ok: false, values: null, dropped: [], reason: 'malformed' };
      }
      if (data.schemaVersion !== schemaVersion) {
        // 字段表变了：直接丢弃，并把原因留给调用方显示（不静默改变用户看到的列）
        notice('字段定义已更新，本次恢复默认选择');
        return { ok: false, values: null, dropped: [], reason: 'schema-version' };
      }
      const dropped = [];
      const kept = [];
      for (const id of data.values) {
        if (available.has(id)) kept.push(id);
        else dropped.push(id);
      }
      const set = new Set(kept);
      for (const id of requiredIds) {
        if (available.has(id)) set.add(id);
      }
      if (dropped.length) notice(`已忽略 ${dropped.length} 个不再存在的字段选择`);
      if (set.size === 0) return { ok: false, values: null, dropped, reason: 'empty-after-filter' };
      return { ok: true, values: set, dropped, reason: null };
    },
    save(values) {
      const list = Array.from(values || []);
      const payload = JSON.stringify({ schemaVersion, savedAt: new Date().toISOString(), values: list });
      try {
        if (!storage || typeof storage.setItem !== 'function') return { ok: false, reason: 'no-storage' };
        storage.setItem(key, payload);
        return { ok: true, bytes: payload.length };
      } catch (error) {
        // 配额满了就放弃记忆，导出照常 —— 与断点存档同一取舍
        notice('偏好未能保存（存档空间不足），下次导出会回到默认勾选');
        return { ok: false, reason: 'write-error', error: String((error && error.message) || error) };
      }
    },
    clear() {
      try {
        if (storage && typeof storage.removeItem === 'function') storage.removeItem(key);
        return { ok: true };
      } catch (error) {
        return { ok: false, reason: 'remove-error', error: String((error && error.message) || error) };
      }
    },
  };
}
