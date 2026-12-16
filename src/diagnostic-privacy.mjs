// ============================================================
// 诊断包隐私层（第 10 轮 §三-4）
//
// 诊断包是唯一会"把页面原文交出去"的功能：用户把它发到 issue / 聊天窗口给开发者排错，
// 里面就可能夹带 Cookie、登录态、日记正文、个人评分。这些内容一旦发出去就收不回来，
// 所以过滤必须发生在**构建 zip 之前**，而且必须是能被单测指名验证的纯函数
// （写在装配层里就没人能证明它真的过滤了）。
//
// 三条硬规则：
//   1. 凭据类文本（cookie / 授权头 / dbcl2 / ck / 手机号 / 邮箱）无条件抹掉，不给开关；
//   2. 日记与广播正文属于"高敏感个人创作"，**默认不进包**，要用户当场同意；
//   3. 包内必须自带一份披露：这个包有什么、没什么、被改写过什么。
// ============================================================

/** 个人创作正文所在的选择器特征（豆瓣日记/广播页面）：命中就按 consent 处理 */
const PERSONAL_BODY_MARKERS = [
  'id="link-report"',
  'class="note"',
  'property="og:description"',
  'class="user-react"',
  'id="content-note"',
  'class="status-content"',
];

/**
 * 抹掉凭据与身份标识。返回 {text, redactions}，redactions 记录**种类与次数**，
 * 不记录被抹掉的原文（否则等于把敏感内容换个地方又存了一遍）。
 *
 * 顺序很要紧（A.1 就是这么被抓出来的）：先处理 `dbcl2="…"` 这类**具体**凭据写法，
 * 再处理 `Cookie: …` 这类通用头。反过来的话通用模式会把前半段吃掉、
 * 引号里的值原样留下，看起来"脱敏过了"其实漏了最要紧的那截。
 */
export function redactSensitive(html, options = {}) {
  const now = options.now || new Date();
  let text = String(html === undefined || html === null ? '' : html);
  const redactions = [];
  const bump = (type, count) => {
    if (count > 0) redactions.push({ type, count });
  };
  const replaceAll = (re, build, type) => {
    let count = 0;
    text = text.replace(re, (match, ...rest) => {
      count += 1;
      return build(match, rest);
    });
    bump(type, count);
  };

  // 1) 具体凭据键值（值里允许引号、冒号、空格直到行尾/标签结束）
  replaceAll(
    /\bdbcl2\s*=\s*"?[^"<>\r\n]{4,}"?/gi,
    () => 'dbcl2=[已移除]',
    'cookie'
  );
  replaceAll(/\bbid\s*=\s*"?[A-Za-z0-9+/=_-]{8,}"?/gi, () => 'bid=[已移除]', 'cookie');
  replaceAll(/\bck\s*=\s*"?[A-Za-z0-9+/=_-]{6,}"?/gi, () => 'ck=[已移除]', 'cookie');
  replaceAll(/\bll\s*=\s*"?%22\d{4,6}%22"?/gi, () => 'll=[已移除]', 'cookie');

  // 2) 请求头样式的凭据（诊断包里绝不该出现，出现就是装配层写错了）
  replaceAll(
    /\b(cookie|set-cookie|authorization|proxy-authorization|x-api-key|x-xsrf-token|csrf[-_]?token)\s*[:=]\s*[^\r\n<]{4,}/gi,
    (match, name) => `${String(name)}=[已移除]`,
    'credential'
  );
  replaceAll(/\bbearer\s+[A-Za-z0-9._-]{16,}/gi, () => 'Bearer [已移除]', 'credential');

  // 3) 联系人标识
  replaceAll(/1[3-9]\d{9}/g, () => '[已脱敏:手机号]', 'phone');
  replaceAll(/[\w.%+-]+@[\w.-]+\.[A-Za-z]{2,}/g, () => '[已脱敏:邮箱]', 'email');

  // 4) 用户自己的评分/短评：列表页里挂在条目上，属于个人偏好，脱敏后不影响定位解析问题
  replaceAll(
    /<span[^>]*class="allstar\d\d"[^>]*title="[^"]*我[^"]*"[^>]*>[\s\S]{0,80}?<\/span>/gi,
    () => '<span class="allstar">[已脱敏:我的星级]</span>',
    'my-rating-stars'
  );
  replaceAll(/(?:我的评分|我打过|我的标记)\s*[:：]?\s*[0-9.]{1,4}/g, () => '我的评分:[已脱敏]', 'my-rating');
  replaceAll(/<div[^>]*class="short_comment"[^>]*>[\s\S]{0,600}?<\/div>/gi, () => '<div class="short_comment">[已脱敏:我的短评]</div>', 'my-comment');

  // 5) 本地存储的原始值万一被塞进来了（例如 summary 里贴了 GM_getValue 结果）
  replaceAll(
    /douban_media_export_state:[^\s"',;)<>]+/g,
    (match) => `[已脱敏:存档键 ${hashKey(match.slice('douban_media_export_state:'.length))}]`,
    'state-key'
  );

  return { text, redactions, collectedAt: now.toISOString() };
}

/** 存档键里含用户名 → 只留一个稳定的短指纹，够对齐问题又不暴露身份 */
export function hashKey(value) {
  const text = String(value || '');
  let h = 5381;
  for (let i = 0; i < text.length; i += 1) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/** 这一页是不是"含个人创作正文"的页面（日记/广播/长评） */
export function looksLikePersonalBodyPage(html) {
  const text = String(html || '');
  return PERSONAL_BODY_MARKERS.some((marker) => text.includes(marker));
}

/** 把正文块替换成占位符：保留页面骨架（结构还能看），只把内容拿掉 */
export function stripPersonalBodies(html) {
  let text = String(html || '');
  const before = text.length;
  // <div id="link-report">…</div> / 日记正文容器 / 广播正文
  text = text
    .replace(/<div[^>]+id="link-report"[\s\S]*?<\/div>\s*(?=<)/gi, '<div id="link-report">[日记正文已按隐私设置移除]</div>')
    .replace(/<div[^>]+class="status-content"[\s\S]*?<\/div>/gi, '<div class="status-content">[广播正文已按隐私设置移除]</div>')
    .replace(/<meta[^>]+property="og:description"[^>]*>/gi, '<meta property="og:description" content="[正文摘要已按隐私设置移除]"/>');
  return { text, removed: text.length !== before };
}

/**
 * 组装诊断包的披露文件（README.txt 的内容）。
 * 要求：用户把包发出去之前，能从包里自己看出里面有什么。
 */
export function buildDiagnosticDisclosure(input = {}) {
  const samples = input.samples || [];
  const lines = [];
  lines.push('豆瓣导出工具 · 诊断包');
  lines.push('');
  lines.push(`版本：${input.version || ''}`);
  lines.push(`生成时间：${input.collectedAt || ''}`);
  lines.push(`当前页面：${input.pageUrl || ''}`);
  lines.push(`浏览器：${input.userAgent || ''}`);
  lines.push('');
  lines.push('这个包是用来定位「某一列抓不到」的。');
  lines.push('');
  lines.push('包内内容：');
  lines.push('· README.txt         —— 本说明');
  lines.push('· summary.json       —— 样本清单、本地存档概况（只有条数与体积，不含条目内容）');
  lines.push('· this-page.html     —— 点按钮时所在页面的 HTML（已按下述规则脱敏）');
  lines.push('· samples/NN-*.html  —— 本轮抓取拿到的列表页/详情页 HTML（已脱敏）');
  lines.push('');
  lines.push('隐私处理（每次生成都做了，不需要你确认）：');
  lines.push('· 不含 Cookie、dbcl2、bid、ck、Authorization 等任何登录凭据 —— 脚本本身也不把这些写进包；');
  lines.push(`· 页面 HTML 里的手机号/邮箱已替换为占位符；个人评分与短评标记为 [已脱敏:…]；`);
  lines.push('· 存档键（含豆瓣用户名）替换为短指纹。');
  lines.push('');
  if (input.includePersonalBodies) {
    lines.push('⚠ 你勾选了「包含日记/广播正文」：样本里的日记与广播正文**原样保留**。');
    lines.push('  这些是你的个人创作，发给别人前请自己确认可以共享。');
  } else {
    lines.push('· 日记与广播的正文已从样本中移除（默认）。要保留请在生成对话框里勾选。');
  }
  lines.push('');
  lines.push(`样本数量：${samples.length} 份（上限 ${input.sampleLimit} 份，单份上限 ${input.sampleByteLimit} 字符，超出即截断并在 summary.json 标 truncated）。`);
  lines.push('除上述内容外，包里没有别的文件；脚本没有把任何东西上传到任何地方。');
  return `${lines.join('\n')}\n`;
}

/**
 * summary.json 里的隐私账：让人能核对"说了脱敏，真的脱敏了"。
 */
export function buildPrivacyStamp({ redactions = [], includePersonalBodies = false, samples = [], limits = {} }) {
  const total = {};
  for (const r of redactions) total[r.type] = (total[r.type] || 0) + r.count;
  return {
    version: 1,
    userTriggered: true,
    credentialsIncluded: false,
    personalBodiesIncluded: Boolean(includePersonalBodies),
    redactedTypes: total,
    sampleCount: samples.length,
    sampleCountLimit: Number(limits.count) || 0,
    sampleByteLimit: Number(limits.bytes) || 0,
    truncatedSamples: samples.filter((s) => s && s.truncated).length,
    archiveContents: 'counts only（条数/体积/损坏数），不含条目字段',
  };
}
