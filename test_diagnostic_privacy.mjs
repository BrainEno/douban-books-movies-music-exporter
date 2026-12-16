// ============================================================
// 诊断包隐私测试（第 10 轮 §三-4）
//
// 诊断包是唯一会"把页面原文交给第三方（开发者）"的出口，所以这里的断言全部朝
// 一个方向用力：**敏感东西不许在包里出现**，而且"说了脱敏"必须能在产物里查到。
// 一旦这些断言被删，就等于把隐私过滤退回"注释里承诺、代码里没做"。
// ============================================================

import assert from 'node:assert/strict';
import { createZip, parseZip, zipEntryText } from './src/zip-builder.mjs';
import {
  redactSensitive,
  stripPersonalBodies,
  looksLikePersonalBodyPage,
  buildDiagnosticDisclosure,
  buildPrivacyStamp,
  hashKey,
} from './src/diagnostic-privacy.mjs';

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`  ✗ ${name}: ${error && error.message}`);
  }
}

console.log('\n===== 诊断包隐私测试 =====');

console.log('\n--- A. 凭据与身份标识恒定脱敏 ---');

await test('A.1 Cookie / dbcl2 / bid / ck / Authorization 一律被替换，且不留原文', () => {
  const html = `
    <html><body>
    <p>Request-Cookie: dbcl2="1234567890:abcdefghij"</p>
    <meta content="Set-Cookie: bid=ABCDEFGHIJKLMNOP; ck=xy12Zk">
    <a href="/?ll=%22108288%22">位置</a>
    <pre>Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9</pre>
    </body></html>`;
  const { text, redactions } = redactSensitive(html);
  for (const leak of ['1234567890:abcdefghij', 'ABCDEFGHIJKLMNOP', 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9', 'xy12Zk', '%22108288%22']) {
    assert.ok(!text.includes(leak), `凭据原文还在包里：${leak}`);
  }
  assert.match(text, /已移除/);
  assert.ok(redactions.some((r) => r.type === 'credential'), JSON.stringify(redactions));
  // 报告只给种类与次数，不给被抹掉的内容
  assert.equal(JSON.stringify(redactions).includes('dbcl2="1234567890'), false);
});

await test('A.2 手机号与邮箱被替换（页面里常出现在联系客服/绑定手机处）', () => {
  const { text, redactions } = redactSensitive('<p>已绑定 13800138000，邮箱 someone@example.com</p>');
  assert.ok(!text.includes('13800138000'), text);
  assert.ok(!text.includes('someone@example.com'), text);
  assert.deepEqual(redactions.map((r) => r.type).sort(), ['email', 'phone']);
});

await test('A.3 我的评分 / 短评被标成占位符', () => {
  const { text, redactions } = redactSensitive(
    '<div class="item"><span class="allstar50" title="我力荐"></span>我的评分: 10<br><div class="short_comment">这本是我在地铁上读完的</div></div>'
  );
  assert.ok(!text.includes('这本是我在地铁上读完的'), '短评原文不许留在诊断包里');
  assert.ok(!/title="我力荐"/.test(text), '我对条目的星级标记不许留在包里');
  assert.ok(redactions.some((r) => r.type === 'my-comment'), JSON.stringify(redactions));
  assert.ok(redactions.some((r) => r.type === 'my-rating-stars' || r.type === 'my-rating'), JSON.stringify(redactions));
});

await test('A.4 存档键（含豆瓣用户名）换成短指纹，同一个键两次结果一致', () => {
  const a = redactSensitive('<script>var k="douban_media_export_state:braineno:book:collect";</script>');
  assert.ok(!a.text.includes('braineno'), a.text);
  assert.match(a.text, /\[已脱敏:存档键 [0-9a-z]+\]/);
  const b = redactSensitive('<script>var k="douban_media_export_state:braineno:book:collect";</script>');
  assert.equal(a.text, b.text, '同一键名必须映射到同一指纹，否则没法对齐问题');
  assert.equal(hashKey('x:y'), hashKey('x:y'));
  assert.notEqual(hashKey('x:y'), hashKey('x:z'));
});

await test('A.5 干净的页面不被改写（脱敏不是无脑替换整页）', () => {
  const html = '<div class="grid-view"><div class="item"><a href="https://book.douban.com/subject/100001/">三体</a><span class="property v:average">8.8</span></div></div>';
  const { text, redactions } = redactSensitive(html);
  assert.equal(text, html);
  assert.deepEqual(redactions, []);
});

await test('A.6 空值 / null / 数字都不炸', () => {
  for (const input of ['', null, undefined, 0, 123]) {
    const out = redactSensitive(input);
    assert.equal(typeof out.text, 'string');
    assert.ok(Array.isArray(out.redactions));
  }
});

console.log('\n--- B. 日记/广播正文默认不进包 ---');

const NOTE_PAGE = `<!DOCTYPE html><html><head>
<meta property="og:description" content="今天重读了这本书，想起很多事"/></head><body>
<div id="link-report"><div class="note">这是我写的两千字日记正文，含家人名字。</div></div>
</body></html>`;

await test('B.1 认得出"这一页含个人正文"', () => {
  assert.equal(looksLikePersonalBodyPage(NOTE_PAGE), true);
  assert.equal(looksLikePersonalBodyPage('<div class="grid-view"><div class="item">列表页</div></div>'), false);
  assert.equal(looksLikePersonalBodyPage(''), false);
});

await test('B.2 默认移除正文，但保留页面骨架（结构还能用来排错）', () => {
  const { text, removed } = stripPersonalBodies(NOTE_PAGE);
  assert.equal(removed, true);
  assert.ok(!text.includes('这是我写的两千字日记正文'), text);
  assert.ok(text.includes('id="link-report"'), '容器还在：解析问题仍能复现');
  assert.ok(text.includes('og:description'));
  assert.match(text, /已按隐私设置移除/);
});

await test('B.3 广播正文同样处理', () => {
  const bc = '<div class="status-content">转发了一条广播，写了我今天的心情</div><div class="user-react">x</div>';
  assert.equal(looksLikePersonalBodyPage(bc), true);
  const { text } = stripPersonalBodies(bc);
  assert.ok(!text.includes('写了我今天的心情'), text);
});

console.log('\n--- C. 披露文件与隐私账 ---');

await test('C.1 README 明确写出「有什么 / 没什么 / 改写过什么」', () => {
  const text = buildDiagnosticDisclosure({
    version: '2.4.0',
    collectedAt: '2026-12-16T00:00:00.000Z',
    pageUrl: 'https://book.douban.com/people/x/collect',
    userAgent: 'Mozilla/5.0',
    samples: [{ truncated: false }, { truncated: true }],
    sampleLimit: 12,
    sampleByteLimit: 300000,
    includePersonalBodies: false,
  });
  assert.match(text, /不含 Cookie、dbcl2、bid、ck、Authorization/);
  assert.match(text, /手机号\/邮箱已替换/);
  assert.match(text, /日记与广播的正文已从样本中移除（默认）/);
  assert.match(text, /样本数量：2 份（上限 12 份/);
  assert.match(text, /脚本没有把任何东西上传/);
  assert.ok(!text.includes('Cookie 无关内容'), '旧那句"含你自己的 Cookie 无关内容"是误导说法，不许回来');
});

await test('C.2 勾选包含正文时，README 反向警告（不能让用户不知不觉发出去）', () => {
  const text = buildDiagnosticDisclosure({ version: 'v', samples: [], sampleLimit: 12, sampleByteLimit: 100, includePersonalBodies: true });
  assert.match(text, /⚠ 你勾选了「包含日记\/广播正文」/);
  assert.match(text, /发给别人前请自己确认/);
  assert.equal(text.includes('已从样本中移除（默认）'), false);
});

await test('C.3 summary.json 的隐私账能核对：条数、上限、截断数、脱敏种类', () => {
  const stamp = buildPrivacyStamp({
    redactions: [{ type: 'credential', count: 2 }, { type: 'phone', count: 1 }, { type: 'credential', count: 3 }],
    includePersonalBodies: false,
    samples: [{ truncated: true }, { truncated: false }],
    limits: { count: 12, bytes: 300000 },
  });
  assert.equal(stamp.credentialsIncluded, false);
  assert.equal(stamp.personalBodiesIncluded, false);
  assert.equal(stamp.redactedTypes.credential, 5, '同一种类的多次命中要累加');
  assert.equal(stamp.sampleCount, 2);
  assert.equal(stamp.sampleCountLimit, 12);
  assert.equal(stamp.sampleByteLimit, 300000);
  assert.equal(stamp.truncatedSamples, 1);
  assert.equal(stamp.userTriggered, true);
  assert.match(stamp.archiveContents, /counts only/);
});

console.log('\n--- D. 端到端：真正把 zip 拼出来再拆开验 ---');

await test('D.1 组出来的诊断 zip 里没有任何凭据原文，正文默认被移除', () => {
  const samples = [NOTE_PAGE, '<div>Request-Cookie: dbcl2="999888777:secrettoken"</div>', '<p>联系 abc@corp.io 13912345678</p>'];
  const prepared = samples.map((html) => (looksLikePersonalBodyPage(html) ? stripPersonalBodies(html).text : html)).map((html) => redactSensitive(html).text);
  const files = [
    { name: 'README.txt', data: buildDiagnosticDisclosure({ version: '2.4.0', samples: prepared.map(() => ({})), sampleLimit: 12, sampleByteLimit: 300000, includePersonalBodies: false }) },
    { name: 'summary.json', data: JSON.stringify({ privacy: buildPrivacyStamp({ samples: [], limits: { count: 12, bytes: 300000 } }) }) },
    { name: 'this-page.html', data: prepared[0] },
    ...prepared.map((text, i) => ({ name: `samples/${i}.html`, data: text })),
  ];
  const zip = createZip(files);
  const parsed = parseZip(zip);
  assert.deepEqual(parsed.errors, [], parsed.errors.join(';'));
  const joined = parsed.entries.map((e) => zipEntryText(parsed, e.name) || '').join('\n');
  for (const leak of ['dbcl2="999888777:secrettoken"', 'secrettoken', 'abc@corp.io', '13912345678', '这是我写的两千字日记正文']) {
    assert.ok(!joined.includes(leak), `诊断包里出现了敏感内容：${leak}`);
  }
  assert.match(joined, /已移除|已脱敏|已按隐私设置移除/);
  assert.match(joined, /不含 Cookie/);
});

await test('D.2 用户同意保留正文时，正文确实进包（同意之后不该被偷偷删）', () => {
  const raw = NOTE_PAGE;
  const prepared = raw; // includePersonalBodies=true → 不调用 stripPersonalBodies
  assert.ok(prepared.includes('这是我写的两千字日记正文'));
  const files = [{ name: 'samples/01-note.html', data: redactSensitive(prepared).text }];
  const parsed = parseZip(createZip(files));
  const text = zipEntryText(parsed, 'samples/01-note.html');
  assert.match(text, /这是我写的两千字日记正文/);
  assert.match(text, /id="link-report"/);
});

console.log(`\n===== 诊断包隐私测试结果: ${passed} 通过, ${failed} 失败 =====`);
if (failed) process.exit(1);
