import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import * as XLSX from 'xlsx';
import YAML from 'yaml';
import {
  EXTENDED_MEDIA_TYPES,
  buildExtendedMediaBundle,
  buildExtendedMediaCsv,
  buildExtendedMediaTasks,
  buildExtendedMediaXlsx,
  buildExtendedMediaZip,
  buildExtendedObsidianMarkdown,
  extractExtendedNextPageUrl,
  parseDramaDetailPage,
  parseDramaListPage,
  parseGameDetailPage,
  parseGameListPage,
  parseReviewDetailPage,
  parseReviewListPage,
} from './src/extended-media-parser.mjs';
import { PARSE_STATUS } from './src/note-parser.mjs';
import { parseZip } from './src/zip-builder.mjs';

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

function toDoc(html) {
  return new JSDOM(html).window.document;
}

console.log('\n===== 扩展品类（长评 / 游戏 / 舞台剧）解析与导出测试 =====\n');

await test('buildExtendedMediaTasks 按选项生成 7 类任务且拒绝空 peopleId', () => {
  assert.throws(() => buildExtendedMediaTasks(''), /peopleId/);
  const all = buildExtendedMediaTasks('braineno');
  assert.equal(all.length, 7);
  assert.equal(all[0].url, 'https://www.douban.com/people/braineno/reviews');
  assert.equal(all[1].url, 'https://www.douban.com/people/braineno/games?action=collect');
  assert.equal(all[4].url, 'https://www.douban.com/people/braineno/drama?action=collect');

  const onlyGames = buildExtendedMediaTasks('braineno', {
    includeReviews: false,
    includeGames: true,
    includeDramas: false,
  });
  assert.equal(onlyGames.length, 3);
  assert.ok(onlyGames.every((t) => t.media === EXTENDED_MEDIA_TYPES.GAME));
});

await test('extractExtendedNextPageUrl 严格拦截跨域、同页与跨用户翻页', () => {
  const cur = 'https://www.douban.com/people/alice/games?action=collect';
  const okDoc = toDoc('<div class="paginator"><span class="next"><a href="?action=collect&start=15">后页</a></span></div>');
  assert.equal(
    extractExtendedNextPageUrl(okDoc, cur, 'alice'),
    'https://www.douban.com/people/alice/games?action=collect&start=15'
  );

  const crossOrigin = toDoc('<div class="paginator"><span class="next"><a href="https://evil.com/people/alice/games?start=15">后页</a></span></div>');
  assert.equal(extractExtendedNextPageUrl(crossOrigin, cur, 'alice'), '');

  const otherUser = toDoc('<div class="paginator"><span class="next"><a href="https://www.douban.com/people/bob/games?start=15">后页</a></span></div>');
  assert.equal(extractExtendedNextPageUrl(otherUser, cur, 'alice'), '');
});

await test('parseReviewListPage & parseReviewDetailPage 解析长评列表、正文、剧透与防脚本污染', () => {
  const listHtml = `
    <div class="review-list">
      <div class="main review-item" data-cid="8812345">
        <a class="subject-img" href="https://movie.douban.com/subject/1291557/" title="花样年华">
          <img src="https://img2.doubanio.com/view/photo/s.jpg" alt="花样年华" />
        </a>
        <div class="main-bd">
          <h2><a href="https://movie.douban.com/review/8812345/">旗袍与走廊之间的时间褶皱</a></h2>
          <span class="allstar50"></span>
          <span class="main-meta">2025-04-12 20:15:00</span>
          <span class="spoiler-tip">这篇影评可能有剧透</span>
          <div class="short-content">在狭长的楼梯间里，沉默比对白更有力量。(展开)</div>
          <div class="action">
            <a class="action-btn up"><span>42</span></a>
            <a class="reply">15回应</a>
          </div>
        </div>
      </div>
    </div>
    <div class="paginator"><span class="next"><a href="/people/alice/reviews?start=10">后页</a></span></div>
  `;
  const listRes = parseReviewListPage(toDoc(listHtml), {
    currentUrl: 'https://www.douban.com/people/alice/reviews',
    peopleId: 'alice',
  });
  assert.equal(listRes.status, PARSE_STATUS.OK);
  assert.equal(listRes.items.length, 1);
  const item = listRes.items[0];
  assert.equal(item.subjectId, '8812345');
  assert.equal(item.title, '旗袍与走廊之间的时间褶皱');
  assert.equal(item.subjectMedia, 'movie');
  assert.equal(item.subjectMediaLabel, '影评');
  assert.equal(item.myRating, 5);
  assert.equal(item.publishedAt, '2025-04-12');
  assert.equal(item.usefulCount, 42);
  assert.equal(item.replyCount, 15);
  assert.equal(item.hasSpoiler, true);
  assert.equal(listRes.nextUrl, 'https://www.douban.com/people/alice/reviews?start=10');

  const detailHtml = `
    <div id="content">
      <h1><span property="v:summary">旗袍与走廊之间的时间褶皱</span></h1>
      <div class="main-hd">
        <a href="https://movie.douban.com/subject/1291557/">花样年华</a>
        <span class="allstar50"></span>
        <span class="main-meta" content="2025-04-12 20:15:00">2025-04-12</span>
      </div>
      <div id="link-report">
        <div class="review-content">
          <p>第一段正文，讨论配乐与慢镜头。</p>
          <script>alert('bad')</script>
          <p>第二段正文，带有<a href="https://example.com">参考资料</a>。</p>
          <img src="https://img2.doubanio.com/view/photo/l/public/p1.jpg" alt="剧照1" />
        </div>
      </div>
    </div>
  `;
  const full = parseReviewDetailPage(toDoc(detailHtml), item);
  assert.equal(full.fetchStatus, 'completed');
  assert.ok(full.bodyMarkdown.includes('第一段正文'));
  assert.ok(!full.bodyMarkdown.includes('alert('), '正文必须剥离 script 标签');
  assert.equal(full.images.length, 1);
  assert.equal(full.images[0].alt, '剧照1');
});

await test('parseGameListPage & parseGameDetailPage 解析游戏列表、平台、开发商与详情', () => {
  const listHtml = `
    <div class="game-list">
      <div class="common-item">
        <div class="pic"><img src="https://img2.doubanio.com/game/1.jpg" /></div>
        <div class="title"><a href="https://www.douban.com/game/34857351/">极乐迪斯科</a></div>
        <div class="desc">PC / PS5 / Switch / 角色扮演 / 2019-10-15</div>
        <div class="rating-info">
          <span class="rating5-t"></span>
          <span class="date">2025-05-10 仅自己可见</span>
        </div>
        <div class="tags">标签: RPG 文学</div>
        <div class="comment">文本量与哲学浓度无出其右。</div>
      </div>
    </div>
  `;
  const res = parseGameListPage(toDoc(listHtml), { mode: 'collect' });
  assert.equal(res.status, PARSE_STATUS.OK);
  assert.equal(res.items.length, 1);
  const g = res.items[0];
  assert.equal(g.subjectId, '34857351');
  assert.equal(g.collectionStatus, '玩过');
  assert.equal(g.myRating, 5);
  assert.equal(g.markedAt, '2025-05-10');
  assert.equal(g.visibility, 'private');
  assert.deepEqual(g.tags, ['RPG', '文学']);
  assert.ok(g.platforms.includes('Switch'));

  const detailHtml = `
    <div id="content">
      <h1>极乐迪斯科：最终剪辑版</h1>
      <dl class="game-attr">
        <dt>平台:</dt><dd>PC / PS5 / Switch</dd>
        <dt>类型:</dt><dd>角色扮演 / 冒险</dd>
        <dt>开发商:</dt><dd>ZA/UM</dd>
        <dt>发行商:</dt><dd>ZA/UM</dd>
        <dt>发行日期:</dt><dd>2019-10-15</dd>
        <dt>别名:</dt><dd>Disco Elysium</dd>
      </dl>
      <strong class="ll rating_num">9.4</strong>
      <div class="rating_people"><span>18520</span></div>
      <div class="mod item-desc"><p>一款极具开创性的硬汉风侦探角色扮演游戏。</p></div>
    </div>
  `;
  const detail = parseGameDetailPage(toDoc(detailHtml), g);
  assert.equal(detail.fetchStatus, 'completed');
  assert.equal(detail.developer, 'ZA/UM');
  assert.equal(detail.doubanRating, '9.4');
  assert.equal(detail.ratingCount, 18520);
  assert.equal(detail.aliases, 'Disco Elysium');
});

await test('parseDramaListPage & parseDramaDetailPage 解析舞台剧列表与详情', () => {
  const listHtml = `
    <div class="drama-list">
      <div class="item">
        <div class="title"><a href="https://www.douban.com/location/drama/10786473/">暗恋桃花源</a></div>
        <div class="intro">话剧 / 喜剧</div>
        <span class="rating5-t"></span>
        <span class="date">2025-02-14</span>
        <div class="comment">笑中带泪的舞台经典。</div>
        <div class="tags">标签: 赖声川 话剧</div>
      </div>
    </div>
  `;
  const res = parseDramaListPage(toDoc(listHtml), { mode: 'collect' });
  assert.equal(res.status, PARSE_STATUS.OK);
  assert.equal(res.items.length, 1);
  const d = res.items[0];
  assert.equal(d.subjectId, '10786473');
  assert.equal(d.collectionStatus, '看过');
  assert.equal(d.myRating, 5);

  const detailHtml = `
    <div class="drama-info">
      <h1>暗恋桃花源</h1>
      <div class="meta">
        导演: 赖声川<br>
        编剧: 赖声川<br>
        主演: 黄磊 / 孙莉 / 何炅<br>
        出品方: 表演工作坊<br>
        剧场: 上剧场<br>
        首演日期: 1986-03-03<br>
        时长: 150分钟
      </div>
    </div>
    <strong class="rating_num">9.1</strong>
    <div id="link-report">两个剧团阴差阳错共用同一舞台排练。</div>
  `;
  const detail = parseDramaDetailPage(toDoc(detailHtml), d);
  assert.equal(detail.fetchStatus, 'completed');
  assert.equal(detail.director, '赖声川');
  assert.equal(detail.troupe, '表演工作坊');
  assert.equal(detail.venue, '上剧场');
  assert.equal(detail.doubanRating, '9.1');
});

await test('风控登录墙、空列表与结构改版状态机判定', () => {
  const blocked = toDoc('<title>登录豆瓣</title><form action="https://accounts.douban.com/passport/login"><input name="password"></form>');
  assert.equal(parseReviewListPage(blocked).status, PARSE_STATUS.BLOCKED);
  assert.equal(parseGameListPage(blocked).status, PARSE_STATUS.BLOCKED);
  assert.equal(parseDramaListPage(blocked).status, PARSE_STATUS.BLOCKED);

  assert.equal(parseReviewListPage(toDoc('<div class="review-list"></div>')).status, PARSE_STATUS.EMPTY);
  assert.equal(parseGameListPage(toDoc('<div class="game-list"></div>')).status, PARSE_STATUS.EMPTY);
  assert.equal(parseDramaListPage(toDoc('<div class="drama-list"></div>')).status, PARSE_STATUS.EMPTY);

  const unknown = toDoc('<div id="totally-new-layout">hello</div>');
  assert.equal(parseReviewListPage(unknown).status, PARSE_STATUS.STRUCTURE_MISMATCH);
  assert.equal(parseGameListPage(unknown).status, PARSE_STATUS.STRUCTURE_MISMATCH);
  assert.equal(parseDramaListPage(unknown).status, PARSE_STATUS.STRUCTURE_MISMATCH);
});

await test('扩展品类多格式导出：CSV 公式注入防护、Multi-Sheet XLSX、Obsidian YAML 与 ZIP 往返', () => {
  const items = [
    {
      media: 'review',
      subjectId: '1',
      title: '=SUM(A1:A2) 危险标题',
      subjectTitle: '花样年华',
      subjectMediaLabel: '影评',
      myRating: 5,
      publishedAt: '2025-04-12',
      bodyMarkdown: '长评正文内容',
      url: 'https://movie.douban.com/review/1/',
    },
    {
      media: 'game',
      subjectId: '2',
      title: '极乐迪斯科',
      collectionStatus: '玩过',
      myRating: 5,
      doubanRating: '9.4',
      markedAt: '2025-05-10',
      platforms: 'PC / Switch',
      developer: 'ZA/UM',
      tags: ['RPG', '文学'],
      comment: '神作',
      url: 'https://www.douban.com/game/34857351/',
    },
    {
      media: 'drama',
      subjectId: '3',
      title: '暗恋桃花源',
      collectionStatus: '看过',
      myRating: 5,
      doubanRating: '9.1',
      markedAt: '2025-02-14',
      director: '赖声川',
      venue: '上剧场',
      tags: ['话剧'],
      url: 'https://www.douban.com/location/drama/10786473/',
    },
  ];

  // CSV 公式注入防护
  const reviewCsv = buildExtendedMediaCsv(items, 'review');
  assert.ok(reviewCsv.startsWith('\uFEFF'), 'CSV 应带 UTF-8 BOM');
  assert.ok(reviewCsv.includes('\t=SUM(A1:A2)'), '公式注入前缀必须转义');

  // Multi-Sheet XLSX 经 SheetJS 真实读取
  const xlsxBytes = buildExtendedMediaXlsx(items);
  assert.ok(xlsxBytes instanceof Uint8Array);
  const wb = XLSX.read(xlsxBytes, { type: 'array' });
  assert.deepEqual(wb.SheetNames, ['长评', '游戏', '舞台剧']);
  const gameRows = XLSX.utils.sheet_to_json(wb.Sheets['游戏']);
  assert.equal(gameRows.length, 1);
  assert.equal(gameRows[0]['游戏名'], '极乐迪斯科');
  assert.equal(gameRows[0]['开发商'], 'ZA/UM');

  // Obsidian Markdown Frontmatter 经 YAML 真解析器验证
  const md = buildExtendedObsidianMarkdown(items[1]);
  const fmMatch = md.match(/^---\n([\s\S]*?)\n---/);
  assert.ok(fmMatch);
  const fmObj = YAML.parse(fmMatch[1]);
  assert.equal(fmObj.title, '极乐迪斯科');
  assert.equal(fmObj.my_rating, 5);
  assert.deepEqual(fmObj.tags, ['RPG', '文学']);

  // Bundle 与 ZIP 往返
  const bundle = buildExtendedMediaBundle(items, { datePart: '2026-12-29' });
  assert.equal(bundle.counts.total, 3);
  const zip = buildExtendedMediaZip(items, { datePart: '2026-12-29' });
  const parsedZip = parseZip(zip.bytes);
  assert.equal((parsedZip.errors || []).length, 0);
  const names = parsedZip.entries.map((e) => e.name);
  assert.ok(names.includes('reviews.csv'));
  assert.ok(names.includes('games.csv'));
  assert.ok(names.includes('dramas.csv'));
  assert.ok(names.includes('douban-extended-media.xlsx'));
  assert.ok(names.includes('README-extended.txt'));
  assert.ok(names.some((n) => n.startsWith('obsidian/games/')));
});

console.log(`\n===== 扩展品类解析与导出测试结果: ${passed} 通过, ${failed} 失败 =====\n`);
if (failed > 0) process.exit(1);
