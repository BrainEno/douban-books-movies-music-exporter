/**
 * 导出方案（Profile）的界面层。
 *
 * document / storage / store 全部由装配层注入，本模块不认识豆瓣页面、也不发请求。
 * 这样做的代价是多写一层参数，收益是：这套 UI 的行为能在 jsdom 里单独测（test_profile_ui.mjs），
 * 而不必等整个脚本跑起来——第 6 轮的教训是，只测纯函数会漏掉"渲染顺序把节点冲掉"这类问题，
 * 而只测端到端又抓不到"哪个分支没守"。
 *
 * 界面上要同时守住两件事：
 *   1. 想定制的人有完整入口（字段 / 格式 / 类别 / 时间 / 详情页 / 列名，可存可分享）；
 *   2. 不想定制的人**一次都不用碰这行**——默认方案永远在第一位且被预选，
 *      行为与没有方案时完全一致。
 */

import { openDialog } from './dialog.mjs';
import { describeProfile, DEFAULT_PROFILE_ID, isDefaultLike, profileFromRun, resolveRunPlan } from './export-profile.mjs';

export const PROFILE_UI_IDS = Object.freeze({
  bar: 'douban-media-export-profile-bar',
  select: 'douban-media-export-profile',
  summary: 'douban-media-export-profile-summary',
  auto: 'douban-media-export-profile-auto',
});

const ISSUE_TEXT = {
  malformed: '偏好里的方案数据读不出来（可能被别的扩展改过），本次按内置默认执行。',
  'read-error': '浏览器存储读不了（隐私模式或被禁用），本次按内置默认执行。',
  'no-storage': '浏览器存储不可用，本次按内置默认执行。',
  // 单条方案自己的 profileVersion 过期：字段/格式/范围/时间真的被回退成"不限"了
  'schema-version': '有方案的存档版本过旧，其字段/格式已按默认口径回退。',
  // 只是存档外壳（容器）的版本号不同：内容仍然按存档原样生效，别说"按默认处理"那种假话
  'container-version': '方案存档版本与当前脚本不同，已按存档里能识别的内容继续。',
  'active-missing': '上次选中的方案已不存在，已切回默认方案。',
  'write-error': '方案没能保存（浏览器存储空间不足），导出不受影响。',
};

function issueText(issues) {
  const seen = [];
  for (const issue of issues || []) {
    const base = String(issue).split(':')[0];
    if (ISSUE_TEXT[base]) seen.push(ISSUE_TEXT[base]);
  }
  return [...new Set(seen)];
}

/**
 * @param {object} deps
 * @param {Document} deps.document
 * @param {{list():object[], active():object, save(...):object, ...}} deps.store
 * @param {() => Array<{key:string,label:string,required?:boolean}>} deps.fieldOptions
 * @param {() => Array<{key:string,label:string}>} deps.formatOptions
 * @param {() => string[]} deps.taskKeys
 * @param {(() => Record<string, {media:string,label:string,subject:boolean}>)|Record<string,object>|null} [deps.scopeLabels] 任务键的人话标签（方案摘要要能点名类别）
 * @param {() => boolean} deps.isAutoRun
 * @param {(value:boolean)=>void} deps.setAutoRun
 * @param {(fileName:string, text:string)=>void} [deps.downloadText]
 * @param {(message:string)=>void} [deps.onNotice]
 * @param {() => void} [deps.onChanged]
 */
export function createProfileUi(deps) {
  const doc = deps.document;
  const store = deps.store;
  const notice = (message) => {
    try {
      if (typeof deps.onNotice === 'function') deps.onNotice(message);
    } catch (_) {
      /* 提示器坏了不能影响界面 */
    }
  };
  const changed = () => {
    try {
      if (typeof deps.onChanged === 'function') deps.onChanged();
    } catch (_) {
      /* 同上 */
    }
  };

  // schema 取值一律兜底：字段表来自导出层，万一某页面上取不到（DOM 未就绪、上游抛错），
  // 面板也必须画得出来——崩掉整个浮窗比少一行方案严重得多。
  const safeList = (fn) => {
    try {
      const value = typeof fn === 'function' ? fn() : null;
      return Array.isArray(value) ? value : [];
    } catch (_) {
      return [];
    }
  };
  function fields() {
    return safeList(deps.fieldOptions);
  }
  function fieldIds() {
    return fields().map((o) => o.key);
  }
  function requiredFieldIds() {
    return fields().filter((o) => o.required).map((o) => o.key);
  }
  function formatKeys() {
    return safeList(deps.formatOptions).map((o) => o.key);
  }
  function formatLabels() {
    const map = {};
    for (const o of safeList(deps.formatOptions)) map[o.key] = o.label;
    return map;
  }
  function taskKeys() {
    return safeList(deps.taskKeys);
  }

  function scopeLabels() {
    const raw = typeof deps.scopeLabels === 'function' ? deps.scopeLabels() : deps.scopeLabels;
    return raw && typeof raw === 'object' ? raw : null;
  }
  function ctx() {
    return {
      allFieldIds: fieldIds(),
      allFormats: formatKeys(),
      allowedTasks: taskKeys(),
      requiredIds: requiredFieldIds(),
      formatLabels: formatLabels(),
      scopeLabels: scopeLabels(),
    };
  }

  /** 这一次导出要怎么跑（方案 → 计划） */
  function activePlan() {
    const context = ctx();
    return { context, plan: resolveRunPlan(store.active(), context) };
  }

  function makeButton(label, onClick, opts = {}) {
    const b = doc.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.style.cssText = `border:1px solid #ddd;background:#fff;color:${opts.color || '#555'};border-radius:4px;padding:2px 7px;cursor:pointer;font-size:12px;`;
    b.addEventListener('click', (event) => {
      try {
        onClick(event);
      } catch (error) {
        notice(`操作失败：${String((error && error.message) || error)}`);
      }
    });
    return b;
  }

  function summaryText(profile) {
    const context = ctx();
    // 默认方案也要把"你会拿到什么"写清楚：不定制的用户恰恰是最需要知道口径的人，
    // 只写"开箱即用"等于让他猜。
    const detail = describeProfile(profile, context);
    const head = profile && profile.id === DEFAULT_PROFILE_ID ? `内置默认 · ${detail}` : detail;
    const rawIssues = store.read().issues || [];
    // 当前选中的这套方案自己被版本回退过 → 摘要里点明，别让用户以为上面那串数字还在生效
    const fellBack = profile
      ? rawIssues.some((i) => String(i).split(':')[0] === 'schema-version' && String(i).split(':')[1] === String(profile.id))
      : false;
    const issues = issueText(rawIssues);
    const tail = issues.length ? `｜${issues[0]}` : '';
    return `${head}${fellBack ? '｜本方案已回退为默认口径' : ''}${tail}`;
  }

  /**
   * 在面板里插入"导出方案"一行。
   * 由调用方在 panelBody.innerHTML 赋值**之后**调用（否则会被整段覆盖掉）。
   */
  function renderBar(container) {
    const context = ctx();
    const wrap = doc.createElement('div');
    wrap.id = PROFILE_UI_IDS.bar;
    wrap.style.cssText = 'border-bottom:1px solid #eee;padding-bottom:8px;margin-bottom:10px;';

    const label = doc.createElement('div');
    label.style.cssText = 'font-size:12px;color:#999;margin-bottom:4px;';
    label.textContent = '导出方案';
    wrap.appendChild(label);

    const row = doc.createElement('div');
    row.style.cssText = 'display:flex;gap:6px;align-items:center;';

    const select = doc.createElement('select');
    select.id = PROFILE_UI_IDS.select;
    select.style.cssText = 'flex:1;min-width:0;padding:4px 6px;border:1px solid #ddd;border-radius:4px;font-size:13px;';
    for (const profile of store.list()) {
      const option = doc.createElement('option');
      option.value = profile.id;
      option.textContent = profile.id === DEFAULT_PROFILE_ID ? `${profile.name}（推荐）` : profile.name;
      select.appendChild(option);
    }
    select.value = store.active().id;
    select.addEventListener('change', () => {
      const res = store.setActive(select.value);
      if (!res || res.ok === false) {
        notice('切换方案失败，仍是当前方案。');
        select.value = store.active().id;
        return;
      }
      refresh();
      changed();
    });
    row.appendChild(select);

    const manage = makeButton('管理方案', () => openManager());
    row.appendChild(manage);
    const labels = makeButton('改列名', () => openLabels());
    row.appendChild(labels);
    wrap.appendChild(row);

    const summary = doc.createElement('div');
    summary.id = PROFILE_UI_IDS.summary;
    summary.style.cssText = 'font-size:12px;color:#888;margin-top:5px;line-height:1.5;';
    wrap.appendChild(summary);

    const autoRow = doc.createElement('label');
    autoRow.style.cssText = 'display:flex;gap:6px;align-items:center;font-size:12px;color:#666;margin-top:5px;cursor:pointer;';
    const auto = doc.createElement('input');
    auto.type = 'checkbox';
    auto.id = PROFILE_UI_IDS.auto;
    auto.checked = Boolean(deps.isAutoRun && deps.isAutoRun());
    auto.addEventListener('change', () => {
      if (deps.setAutoRun) deps.setAutoRun(auto.checked);
      refresh();
      changed();
    });
    const autoText = doc.createElement('span');
    autoText.textContent = '按方案直接导出（不再逐项确认）';
    autoRow.appendChild(auto);
    autoRow.appendChild(autoText);
    wrap.appendChild(autoRow);

    function refresh() {
      const active = store.active();
      const text = summaryText(active);
      summary.textContent = auto.checked
        ? `${text}｜已开启"直接导出"，点导出按钮不会再弹字段与格式确认。`
        : `${text}｜点导出后仍会弹确认，你可以临时改。`;
      // 默认方案 + 全默认口径时不必吓人，说明清楚就行
      summary.style.color = isDefaultLike(active, context) ? '#888' : '#1d7f4f';
      for (const option of select.options) {
        if (option.value === active.id) option.selected = true;
      }
    }
    refresh();
    container.appendChild(wrap);
    return { refresh, wrap };
  }

  /**
   * 静默落盘一次勾选（不弹任何窗）。
   * 抽出来的原因：导出对话框里的「存为方案」必须**就地保存**，
   * 再套一层对话框会在主流程的关闭回调里二次开窗（REPORT.md §9 第 2 条：
   * 真机上表现为"存完方案格式对话框直接关掉，本次导出没继续"）。
   * @returns {{ok:boolean, name?:string, reason?:string, max?:number}}
   */
  function saveRun(run, name) {
    if (!run || typeof run !== 'object') return { ok: false, reason: 'no-run' };
    try {
      const res = store.save({ ...run, name: String(name || '').trim() || '未命名方案' }, {
        allowedFieldIds: fieldIds(),
        allowedFormats: formatKeys(),
        allowedTasks: taskKeys(),
      });
      if (!res || res.ok === false) return res || { ok: false, reason: 'unknown' };
      changed();
      return res;
    } catch (error) {
      return { ok: false, reason: 'throw', message: String((error && error.message) || error) };
    }
  }

  /** 保存失败给人看得懂的话（数量上限是最常见的一种） */
  function saveRunMessage(res) {
    if (res && res.ok !== false) return `已保存方案「${res.name}」`;
    if (res && res.reason === 'quota-count') return `方案数量已达上限（${res.max}）`;
    return '方案保存失败，导出不受影响。';
  }

  /**
   * 导出对话框里的内联「存为方案」行（<details> 折叠，默认收起，不打扰主流程）。
   * 关键点：这里的按钮不属于对话框 actions，点击**不会关闭对话框**，
   * 用户存完方案接着点「确认导出」即可，一趟走完。
   * @param {{getRun:()=>object, onSaved?:(res)=>void}} options
   * @returns {{container: Node, status: Node}}
   */
  function createInlineSaveRow(options = {}) {
    const container = doc.createElement('details');
    container.setAttribute('data-dbx-inline-save-box', '1');
    container.style.cssText = 'margin-top:10px;font-size:12px;color:#666;';
    const summary = doc.createElement('summary');
    summary.textContent = '把这次的勾选存为导出方案…';
    summary.style.cssText = 'cursor:pointer;color:#1d7f4f;font-size:12px;outline:none;';
    const body = doc.createElement('div');
    body.style.cssText = 'margin-top:8px;display:flex;flex-direction:column;gap:6px;';
    const hint = doc.createElement('div');
    hint.textContent = '方案会记住：字段、格式、类别、时间范围、是否补抓详情页、列名。默认方案不会被覆盖。';
    hint.style.cssText = 'color:#888;line-height:1.5;';
    const input = doc.createElement('input');
    input.type = 'text';
    input.maxLength = 40;
    input.placeholder = '方案名，例如：轻量归档（只要标题+评分，出 CSV）';
    input.style.cssText = 'width:100%;box-sizing:border-box;padding:6px 8px;border:1px solid #ddd;border-radius:4px;font-size:13px;';
    const actions = doc.createElement('div');
    actions.style.cssText = 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;';
    const saveBtn = doc.createElement('button');
    saveBtn.type = 'button';
    saveBtn.textContent = '保存为方案';
    saveBtn.setAttribute('data-dbx-inline-save', '1');
    saveBtn.style.cssText = 'padding:5px 12px;border:1px solid #1d7f4f;border-radius:4px;background:#f2f9f5;color:#1d7f4f;font-size:12px;cursor:pointer;';
    const status = doc.createElement('span');
    status.setAttribute('data-dbx-inline-save-status', '1');
    status.style.cssText = 'font-size:12px;color:#888;';
    saveBtn.addEventListener('click', () => {
      const res = saveRun(typeof options.getRun === 'function' ? options.getRun() : null, input.value);
      status.textContent = saveRunMessage(res);
      status.style.color = res && res.ok === false ? '#c0392b' : '#1d7f4f';
      if (res && res.ok !== false) {
        // 存完就把名字清空，避免手滑再点一次生成"xxx 2"
        input.value = '';
        if (options.onSaved) options.onSaved(res);
      }
    });
    actions.appendChild(saveBtn);
    actions.appendChild(status);
    body.appendChild(hint);
    body.appendChild(input);
    body.appendChild(actions);
    container.appendChild(summary);
    container.appendChild(body);
    return { container, status, input, saveBtn };
  }

  /** 「存为方案…」：把这一次的勾选固化下来（面板/独立入口用；导出对话框走 createInlineSaveRow） */
  function promptSaveAs(run, onDone) {
    const input = doc.createElement('input');
    input.type = 'text';
    input.maxLength = 40;
    input.placeholder = '例如：轻量归档（只要标题+评分，出 CSV）';
    input.style.cssText = 'width:100%;box-sizing:border-box;padding:6px 8px;border:1px solid #ddd;border-radius:4px;font-size:13px;';
    const hint = doc.createElement('p');
    hint.style.cssText = 'margin:0 0 8px 0;font-size:12px;color:#888;';
    hint.textContent = '方案会记住：字段、格式、类别、时间范围、是否补抓详情页、列名。默认方案不会被覆盖。';
    openDialog(doc, {
      title: '把这次的勾选存为导出方案',
      description: '取消则什么都不改。',
      contentNodes: [hint, input],
      backdrop: 'none',
      actions: [
        { value: 'cancel', label: '取消', kind: 'secondary' },
        { value: 'ok', label: '保存方案', kind: 'primary' },
      ],
      onClose: (reason, action) => {
        if (!action || action.value !== 'ok') {
          if (onDone) onDone(null);
          return;
        }
        const res = saveRun(run, input.value);
        if (!res || res.ok === false) {
          notice(saveRunMessage(res));
          if (onDone) onDone(null);
          return;
        }
        notice(saveRunMessage(res));
        if (onDone) onDone(res);
      },
    });
  }

  /** 方案管理：激活 / 改名 / 复制 / 删除 / 导出 / 导入 */
  function openManager() {
    const list = doc.createElement('div');
    list.style.cssText = 'display:flex;flex-direction:column;gap:6px;max-height:260px;overflow:auto;';
    const state = store.read();

    const render = () => {
      list.textContent = '';
      for (const profile of store.list()) {
        const row = doc.createElement('div');
        row.style.cssText = 'display:flex;gap:6px;align-items:center;border:1px solid #eee;border-radius:5px;padding:6px 8px;';
        const radio = doc.createElement('input');
        radio.type = 'radio';
        radio.name = 'douban-media-export-profile-pick';
        radio.checked = profile.id === state.activeId;
        radio.addEventListener('change', () => {
          store.setActive(profile.id);
          state.activeId = profile.id;
          changed();
          notice(`已切换到方案「${profile.name}」`);
        });
        const text = doc.createElement('div');
        text.style.cssText = 'flex:1;min-width:0;';
        const name = doc.createElement('div');
        name.style.cssText = 'font-weight:600;font-size:13px;';
        name.textContent = profile.id === DEFAULT_PROFILE_ID ? `${profile.name}（内置）` : profile.name;
        const desc = doc.createElement('div');
        desc.style.cssText = 'font-size:12px;color:#888;';
        desc.textContent = describeProfile(profile, ctx());
        text.appendChild(name);
        text.appendChild(desc);
        row.appendChild(radio);
        row.appendChild(text);
        if (profile.id !== DEFAULT_PROFILE_ID) {
          row.appendChild(makeButton('改名', () => {
            // promptText 是 Promise：当场取 .name 永远是 undefined（改名提示会静默失效）
            promptText('方案改名', profile.name, (value) => store.rename(profile.id, value)).then((res) => {
              if (res && res.ok && res.name) notice(`已改名为「${res.name}」`);
              changed();
            });
          }));
          row.appendChild(makeButton('复制', () => {
            store.duplicate(profile.id);
            changed();
            notice('已复制一份方案');
          }));
          row.appendChild(makeButton('删除', () => {
            openDialog(doc, {
              title: `删除方案「${profile.name}」？`,
              description: '只删这套配置，不影响已导出的文件。若它正在被使用，会自动切回默认方案。',
              contentNodes: [],
              backdrop: 'none',
              actions: [
                { value: 'cancel', label: '保留', kind: 'secondary' },
                { value: 'ok', label: '删除', kind: 'primary' },
              ],
              onClose: (reason, action) => {
                if (!action || action.value !== 'ok') return;
                const res = store.remove(profile.id);
                if (!res || res.ok === false) {
                  notice(res && res.reason === 'builtin' ? '内置默认方案不可删除。' : '删除失败。');
                  return;
                }
                changed();
                notice(`已删除方案「${profile.name}」`);
              },
            });
          }, { color: '#c0392b' }));
        }
        list.appendChild(row);
      }
      const issues = issueText(state.issues);
      if (issues.length) {
        const warn = doc.createElement('div');
        warn.style.cssText = 'color:#c0392b;font-size:12px;margin-top:6px;';
        warn.textContent = issues.join(' ');
        list.appendChild(warn);
      }
    };
    render();

    const buttons = doc.createElement('div');
    buttons.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;';
    buttons.appendChild(makeButton('导出为 JSON 文件', () => {
      if (!deps.downloadText) {
        notice('当前环境不支持下载，请直接复制下面的文本。');
        return;
      }
      deps.downloadText('douban-export-profiles.json', store.exportText(), 'application/json;charset=utf-8;');
      notice('已导出方案文件（不含内置默认）');
    }));
    buttons.appendChild(makeButton('从 JSON 导入', () => {
      promptText('粘贴方案 JSON', '', (value) => store.importProfiles(value, {
        allowedFieldIds: fieldIds(),
        allowedFormats: formatKeys(),
        allowedTasks: taskKeys(),
      }), { multiline: true, okLabel: '导入' }).then((res) => {
        if (res && res.ok) {
          changed();
          notice(`已导入 ${res.imported.length} 套方案${res.issues && res.issues.length ? `（${res.issues.length} 条问题已忽略）` : ''}`);
        } else {
          notice('这些内容里没有找到可用的方案。');
        }
      });
    }));
    buttons.appendChild(makeButton('恢复为只有默认方案', () => {
      openDialog(doc, {
        title: '清掉所有自定义方案？',
        description: '内置默认方案会保留。已导出的文件不受影响。',
        contentNodes: [],
        backdrop: 'none',
        actions: [
          { value: 'cancel', label: '保留', kind: 'secondary' },
          { value: 'ok', label: '清掉', kind: 'primary' },
        ],
        onClose: (reason, action) => {
          if (!action || action.value !== 'ok') return;
          store.reset();
          changed();
          notice('已恢复到只有内置默认方案');
        },
      });
    }, { color: '#c0392b' }));

    openDialog(doc, {
      title: '导出方案管理',
      description: '点单选按钮切换正在使用的方案。默认方案不可删除，随时可以切回去。',
      contentNodes: [list, buttons],
      backdrop: 'close',
      actions: [{ value: 'close', label: '完成', kind: 'primary' }],
      onClose: () => changed(),
    });
  }

  /** 列名自定义：只改表头文字，不改取数键 */
  function openLabels() {
    const active = store.active();
    const current = active.columnLabels || {};
    const rows = [];
    const wrap = doc.createElement('div');
    wrap.style.cssText = 'display:flex;flex-direction:column;gap:4px;max-height:280px;overflow:auto;';
    const hint = doc.createElement('p');
    hint.style.cssText = 'margin:0 0 8px 0;font-size:12px;color:#888;';
    hint.textContent = '留空 = 用原名。改的只是表头文字，数据本身不变；两个字段改成同一个名字时会自动加序号。';
    for (const option of fields()) {
      const row = doc.createElement('div');
      row.style.cssText = 'display:flex;gap:6px;align-items:center;font-size:12px;';
      const name = doc.createElement('span');
      name.style.cssText = 'flex:1;min-width:0;color:#666;';
      name.textContent = option.label;
      const input = doc.createElement('input');
      input.type = 'text';
      input.maxLength = 60;
      input.value = current[option.key] || '';
      input.style.cssText = 'width:140px;padding:3px 6px;border:1px solid #ddd;border-radius:4px;font-size:12px;';
      row.appendChild(name);
      row.appendChild(input);
      wrap.appendChild(row);
      rows.push({ key: option.key, input });
    }
    openDialog(doc, {
      title: `自定义列名（当前方案：${active.name}）`,
      description: '默认方案的列名会被保留；改动只存进你选中的这套方案。',
      contentNodes: [hint, wrap],
      backdrop: 'none',
      actions: [
        { value: 'cancel', label: '取消', kind: 'secondary' },
        { value: 'clear', label: '全部清空', kind: 'secondary' },
        { value: 'ok', label: '保存', kind: 'primary' },
      ],
      onClose: (reason, action) => {
        if (!action) return;
        if (action.value === 'clear') {
          store.save({ ...active, id: active.id, columnLabels: null }, { allowedFieldIds: fieldIds() });
          notice('已清空该方案的自定义列名');
          changed();
          return;
        }
        if (action.value !== 'ok') return;
        const labels = {};
        for (const row of rows) {
          const value = String(row.input.value || '').trim();
          if (value) labels[row.key] = value;
        }
        const res = store.save({ ...active, id: active.id, columnLabels: labels }, { allowedFieldIds: fieldIds() });
        if (!res || res.ok === false) {
          notice(res && res.reason === 'builtin' ? '内置默认方案不可修改，请先「存为方案」做一个自己的。' : '列名保存失败。');
          return;
        }
        notice('列名已保存');
        changed();
      },
    });
  }

  /** 单行输入对话框（改名用；Promise 化方便串行） */
  function promptText(title, initial, onSubmit, opts = {}) {
    return new Promise((resolve) => {
      const input = doc.createElement(opts.multiline ? 'textarea' : 'input');
      if (!opts.multiline) input.type = 'text';
      input.maxLength = opts.multiline ? 200000 : 60;
      input.value = initial || '';
      input.style.cssText = 'width:100%;box-sizing:border-box;padding:6px 8px;border:1px solid #ddd;border-radius:4px;font-size:13px;' + (opts.multiline ? 'min-height:120px;font-family:monospace;' : '');
      openDialog(doc, {
        title,
        description: opts.description || '',
        contentNodes: [input],
        backdrop: 'none',
        actions: [
          { value: 'cancel', label: '取消', kind: 'secondary' },
          { value: 'ok', label: opts.okLabel || '确定', kind: 'primary' },
        ],
        onClose: (reason, action) => {
          if (!action || action.value !== 'ok') {
            resolve(null);
            return;
          }
          const result = onSubmit(String(input.value || ''));
          resolve(result && result.ok !== undefined ? result : { ok: true, name: result && result.name });
        },
      });
    });
  }

  return {
    renderBar,
    openManager,
    openLabels,
    promptSaveAs,
    saveRun,
    saveRunMessage,
    createInlineSaveRow,
    activePlan,
    summaryText,
    /** 导出层用：把方案变成 {fields, formats, tasks, time, enrich, columnLabels, notes} */
    planForRun: () => activePlan().plan,
  };
}

/** 把 profileFromRun 暴露给装配层，省得再 import 一次内部模块 */
export { profileFromRun };
