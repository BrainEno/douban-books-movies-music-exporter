import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  decodeHtmlEntities,
  repairUtf8AsLatin1Mojibake,
  hasMojibakePattern,
  cleanDoubanText,
  decodeHtmlBytes,
  extractListItemTitle,
  extractDetailTitle,
  extractListItemTags,
  extractListItemVisibility,
} from './src/text-encoding.mjs';
import { detectEncodingIssues, normalizeText } from './src/export-pure.mjs';

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  ✗ ${name}: ${err.message}`);
  }
}

console.log('\n===== 文本编码、乱码修复与歌名/标题识别测试 =====');

await test('Unicode NFC 归一化修复日文 NFD 浊音与分解重音', () => {
  const nfdJp = '満天に赤い花ひ\u3099ら';
  assert.notEqual(nfdJp, '満天に赤い花びら');
  assert.equal(cleanDoubanText(nfdJp), '満天に赤い花びら');
  assert.equal(normalizeText(nfdJp), '満天に赤い花びら');
  assert.equal(cleanDoubanText('Cafe\u0301'), 'Café');
});

await test('decodeHtmlEntities 安全解码二次转义 HTML 实体并过滤非法控制码点', () => {
  assert.equal(decodeHtmlEntities('Rock &amp; Roll'), 'Rock & Roll');
  assert.equal(decodeHtmlEntities('Rock &amp;amp; Roll'), 'Rock & Roll');
  assert.equal(decodeHtmlEntities('&lt;Octet&gt; &quot;Live&quot; Don&#39;t Stop &#x27;77'), '<Octet> "Live" Don\'t Stop \'77');
  assert.equal(decodeHtmlEntities('safe&#0;ctrl&#x1f;text'), 'safe&#0;ctrl&#x1f;text');
});

await test('repairUtf8AsLatin1Mojibake 修复 UTF-8 误按 Latin-1/Win1252 解码的乱码', () => {
  // 来自真实豆瓣音乐导出样本 Paradigmes.md
  assert.equal(
    repairUtf8AsLatin1Mojibake('After Psycho Tropical Berlin in 2013 and MystÃ¨re in 2016'),
    'After Psycho Tropical Berlin in 2013 and Mystère in 2016'
  );
  assert.equal(repairUtf8AsLatin1Mojibake('CafÃ© & BjÃ¶rk'), 'Café & Björk');
  assert.equal(repairUtf8AsLatin1Mojibake('Donâ€™t Stop â€“ Live'), 'Don’t Stop – Live');
  // 中文 UTF-8 字节按 Latin-1 误解码
  const zhUtf8 = new TextEncoder().encode('中文专辑');
  const zhMojibake = Array.from(zhUtf8, (b) => String.fromCharCode(b)).join('');
  assert.equal(repairUtf8AsLatin1Mojibake(zhMojibake), '中文专辑');
  // 日文 UTF-8 字节按 Latin-1 误解码
  const jpUtf8 = new TextEncoder().encode('東京ピアノ');
  const jpMojibake = Array.from(jpUtf8, (b) => String.fromCharCode(b)).join('');
  assert.equal(repairUtf8AsLatin1Mojibake(jpMojibake), '東京ピアノ');
});

await test('repairUtf8AsLatin1Mojibake 绝不误伤正常欧洲重音、中日韩文与符号', () => {
  const legit = [
    'São Paulo',
    'Švehlík',
    'La Prisonnière',
    'Café',
    'Björk',
    'Naïve',
    'Sigur Rós',
    '終楽章 コンプリート・ベスト2000〜2008',
    'Ginparis Session = 銀巴里セッション',
    '村八分BOX-(DVD付)',
    'é’”',
  ];
  for (const s of legit) {
    assert.equal(repairUtf8AsLatin1Mojibake(s), s, `不应误改合法文本: ${s}`);
  }
});

await test('detectEncodingIssues 识别替换字符、控制字符与典型乱码特征', () => {
  assert.equal(detectEncodingIssues('正常专辑名').hasIssues, false);
  assert.equal(detectEncodingIssues('MystÃ¨re').hasIssues, true);
  assert.equal(detectEncodingIssues('MystÃ¨re').hasMojibakePattern, true);
  assert.equal(detectEncodingIssues('锟斤拷').hasIssues, true);
  assert.equal(detectEncodingIssues('abc\uFFFDdef').hasReplacementChar, true);
  assert.equal(detectEncodingIssues('abc\u0007def').hasControlChar, true);
});

await test('decodeHtmlBytes 正确处理 UTF-8、误标 ISO-8859-1、GB18030 与 Shift_JIS 字节流', () => {
  // 1. UTF-8 但响应头误标 ISO-8859-1（最常见的系统编码乱码根因）
  const utf8Bytes = new TextEncoder().encode('<html><h1><span>幻とのつきあい方</span></h1></html>');
  const res1 = decodeHtmlBytes(utf8Bytes, 'text/html; charset=ISO-8859-1');
  assert.equal(res1.charset, 'utf-8');
  assert.ok(res1.text.includes('幻とのつきあい方'));

  // 2. UTF-8 带 BOM
  const bomBytes = new Uint8Array([0xEF, 0xBB, 0xBF, ...utf8Bytes]);
  const resBom = decodeHtmlBytes(bomBytes, '');
  assert.equal(resBom.charset, 'utf-8');
  assert.ok(resBom.text.includes('幻とのつきあい方'));

  // 3. GBK/GB18030 字节流（"中文" = D6 D0 CE C4）带 <meta charset="gbk">
  const gbkPrefix = Array.from(Buffer.from('<meta charset="gbk"><h1>', 'ascii'));
  const gbkSuffix = Array.from(Buffer.from('</h1>', 'ascii'));
  const gbkBytes = new Uint8Array([...gbkPrefix, 0xD6, 0xD0, 0xCE, 0xC4, ...gbkSuffix]);
  const resGbk = decodeHtmlBytes(gbkBytes, 'text/html');
  assert.equal(resGbk.charset, 'gb18030');
  assert.ok(resGbk.text.includes('中文'));

  // 4. Shift_JIS 字节流（"東京" = 93 8C 8B 9E）带 Content-Type: charset=shift_jis
  const sjisPrefix = Array.from(Buffer.from('<h1>', 'ascii'));
  const sjisSuffix = Array.from(Buffer.from('</h1>', 'ascii'));
  const sjisBytes = new Uint8Array([...sjisPrefix, 0x93, 0x8C, 0x8B, 0x9E, ...sjisSuffix]);
  const resSjis = decodeHtmlBytes(sjisBytes, 'text/html; charset=shift_jis');
  assert.equal(resSjis.charset, 'shift_jis');
  assert.ok(resSjis.text.includes('東京'));
});

await test('extractListItemTitle 封面锚点优先取同条目的 li.title 完整标题并剔除角标', () => {
  const dom = new JSDOM(`
    <div class="item">
      <div class="pic">
        <a class="nbg" href="https://music.douban.com/subject/12345/" title="截断的标...">
          <img src="cover.jpg" alt="截断的标..." />
        </a>
      </div>
      <div class="info">
        <ul>
          <li class="title">
            <a href="https://music.douban.com/subject/12345/">
              <em>Rock &amp;amp; Roll: 満天に赤い花ひ\u3099ら</em>
              <span class="playable">[可播放]</span>
            </a>
          </li>
        </ul>
      </div>
    </div>
  `);
  const itemEl = dom.window.document.querySelector('.item');
  const picAnchor = dom.window.document.querySelector('.pic a');
  const title = extractListItemTitle(picAnchor, itemEl);
  assert.equal(title, 'Rock & Roll: 満天に赤い花びら');
});

await test('extractDetailTitle 跳过空 span / 角标 / 年份，并支持 JSON-LD / og:title 兜底', () => {
  // Case 1: h1 内首个 span 是空/角标，第二个 span 才是专辑名
  const dom1 = new JSDOM(`
    <div id="wrapper">
      <h1>
        <span class="badge">EP</span>
        <span>終楽章 コンプリート・ベスト2000〜2008</span>
        <span class="year">(2008)</span>
      </h1>
    </div>
  `);
  const r1 = extractDetailTitle(dom1.window.document, 'fallback');
  assert.equal(r1.title, '終楽章 コンプリート・ベスト2000〜2008');
  assert.equal(r1.encodingStatus, 'ok');

  // Case 2: h1 直接放文本节点 + .year 子节点（旧逻辑 qs('h1 span') 会把 (2020) 当成歌名！）
  const dom2 = new JSDOM(`
    <div id="wrapper">
      <h1>Marquee Moon <span class="year">(1977)</span></h1>
    </div>
  `);
  const r2 = extractDetailTitle(dom2.window.document, 'fallback');
  assert.equal(r2.title, 'Marquee Moon');

  // Case 3: h1 缺失时退回 og:title 并剥离 (豆瓣) 后缀
  const dom3 = new JSDOM(`
    <html>
      <head>
        <meta property="og:title" content="Paradigmes (豆瓣)" />
        <title>Paradigmes - 豆瓣音乐</title>
      </head>
      <body><div id="wrapper"></div></body>
    </html>
  `);
  const r3 = extractDetailTitle(dom3.window.document, '');
  assert.equal(r3.title, 'Paradigmes');
  assert.equal(r3.source, 'og-title');
});

await test('extractDetailTitle 自动修复可恢复乱码，遇不可修复 \\uFFFD 时保留列表页干净标题', () => {
  // 可修复乱码：MystÃ¨re -> Mystère
  const dom1 = new JSDOM(`<div id="wrapper"><h1><span>MystÃ¨re</span></h1></div>`);
  const r1 = extractDetailTitle(dom1.window.document, 'Mystère');
  assert.equal(r1.title, 'Mystère');
  assert.equal(r1.encodingStatus, 'repaired');

  // 不可修复乱码：详情页含 \uFFFD，列表页标题干净 → 不得用乱码覆盖干净标题
  const dom2 = new JSDOM(`<div id="wrapper"><h1><span>東京\uFFFD\uFFFD</span></h1></div>`);
  const r2 = extractDetailTitle(dom2.window.document, '東京ピアノ');
  assert.equal(r2.title, '東京ピアノ');
  assert.equal(r2.encodingStatus, 'suspected-mojibake');
  assert.equal(r2.source, 'list-fallback');
});

await test('extractListItemTags 解析列表页个人标签并去重保序', () => {
  const dom1 = new JSDOM(`
    <div class="item">
      <div class="info">
        <ul>
          <li><span class="tags">标签: 后摇 日本 摇滚 后摇</span></li>
        </ul>
      </div>
    </div>
  `);
  assert.deepEqual(
    extractListItemTags(dom1.window.document.querySelector('.item')),
    ['后摇', '日本', '摇滚']
  );

  const dom2 = new JSDOM(`
    <div class="item">
      <div class="info">
        <span class="tags">标签：<a>科幻</a>、<a>经典</a> / 文学</span>
      </div>
    </div>
  `);
  assert.deepEqual(
    extractListItemTags(dom2.window.document.querySelector('.item')),
    ['科幻', '经典', '文学']
  );

  const domEmpty = new JSDOM(`<div class="item"><span class="tags">标签:   </span></div>`);
  assert.deepEqual(extractListItemTags(domEmpty.window.document.querySelector('.item')), []);
  assert.deepEqual(extractListItemTags(null), []);
});

await test('extractListItemVisibility 识别私密条目且不被简评文字误伤', () => {
  const domPrivate = new JSDOM(`
    <div class="item">
      <div class="info">
        <ul>
          <li><span class="date">2026-12-01</span><span class="pl"> 仅自己可见</span></li>
          <li><span class="comment">普通短评</span></li>
        </ul>
      </div>
    </div>
  `);
  assert.equal(extractListItemVisibility(domPrivate.window.document.querySelector('.item')), 'private');

  const domPublicWithComment = new JSDOM(`
    <div class="item">
      <div class="info">
        <ul>
          <li><span class="date">2026-12-01</span></li>
          <li><span class="comment">这本笔记我平时都是仅自己可见的</span></li>
        </ul>
      </div>
    </div>
  `);
  assert.equal(extractListItemVisibility(domPublicWithComment.window.document.querySelector('.item')), '');
  assert.equal(extractListItemVisibility(null), '');
});

await test('Issue #38 回归：日文假名/汉字/符号混排专辑标题 UTF-8 保持完整且无 mojibake', () => {
  const titles = [
    'Darkness - Darkness 浅川マキ作品集',
    'INU - メシ喰うな',
    'Ginparis Session = 銀巴里セッション',
    '(((',
  ];
  for (const raw of titles) {
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><h1><span>${raw}</span></h1></body></html>`;
    const bytes = new TextEncoder().encode(html);
    const decoded = decodeHtmlBytes(bytes, 'text/html; charset=utf-8');
    const dom = new JSDOM(typeof decoded === 'string' ? decoded : decoded.text);
    const extracted = dom.window.document.querySelector('h1 span').textContent.trim();
    assert.equal(extracted, raw);
    assert.ok(!extracted.includes('\ufffd'));
    assert.ok(!/Ã|ã€/.test(extracted));
  }
});

console.log(`\n===== 文本编码与标题识别测试结果: ${passed} 通过, ${failed} 失败 =====\n`);
if (failed > 0) process.exit(1);
