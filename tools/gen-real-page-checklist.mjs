// 从 src/export-pure.mjs 的字段表 + src/collection-status.mjs 的状态模型
// 生成 docs/REAL_PAGE_CHECKLIST.md（第 10 轮 §三-5「真机复验清单」）。
//
// 为什么要脚本生成而不是手写：这份清单的作用是**交代哪些结论还没有真机证据**。
// 手写版一定会漂移——代码加了「装帧」列而清单里还写着"待补"，或者更糟：
// 清单里预先填上了"已验证"。字段表是单一真源，清单只能由它产出，
// 每一条的结论一律是"未验证"，只有真机跑过并把证据放进 evidence 目录后才该由人改。
//
// 用法：node tools/gen-real-page-checklist.mjs [--check]
import * as fs from 'node:fs';
import * as path from 'node:path';
import { FIELD_SCHEMA, NOTE_FIELD_SCHEMA, BROADCAST_FIELD_SCHEMA } from '../src/export-pure.mjs';
import { statusesOf, STATUS_MEDIA } from '../src/collection-status.mjs';

const OUT = 'docs/REAL_PAGE_CHECKLIST.md';
const check = process.argv.includes('--check');
const PROVENANCE = 'tests/fixtures/PROVENANCE.json';

const MEDIA_CN = { book: '书籍', movie: '电影', music: '音乐' };
const HOST = { book: 'book.douban.com', movie: 'movie.douban.com', music: 'music.douban.com' };

/** 该媒体在本脚本里"应当"抓到的字段（含共有列 + 该媒体专属列） */
function expectedFields(media) {
  return FIELD_SCHEMA.filter((f) => !f.appliesTo || f.appliesTo.includes(media)).map((f) => ({
    id: f.id,
    label: f.label,
    custom: Boolean(f.appliesTo),
  }));
}

function table(rows, cols) {
  return [`| ${cols.join(' | ')} |`, `| ${cols.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');
}

function fixtureCounts() {
  if (!fs.existsSync(PROVENANCE)) return { synthetic: 0, real: 0 };
  const data = JSON.parse(fs.readFileSync(PROVENANCE, 'utf-8'));
  const values = Object.values(data.fixtures || {});
  return {
    synthetic: values.filter((v) => v.provenance === 'synthetic').length,
    real: values.filter((v) => v.provenance === 'real').length,
  };
}

/** 断言总数从测试文件里数出来，不写死：写死的数字下一轮就变成假话 */
function assertCount() {
  const files = fs.readdirSync('.').filter((name) => /^test_.*\.mjs$/.test(name));
  let total = 0;
  for (const name of files) {
    const text = fs.readFileSync(name, 'utf8');
    total += (text.match(/\bassert\.\w+/g) || []).length;
  }
  return total;
}

const counts = fixtureCounts();

const lines = [];
lines.push('<!-- 本文件由 `npm run docs:checklist` 从 src/export-pure.mjs 与 src/collection-status.mjs 生成，请勿手改结论栏以外的内容。 -->');
lines.push('');
lines.push('# 真机页面复验清单（第 10 轮 §三-5）');
lines.push('');
lines.push('## 为什么需要这份清单');
lines.push('');
lines.push('本仓库的自动化测试跑在**合成夹具**上：`tests/fixtures/` 里的 HTML 是手工按豆瓣通用结构整理的，');
lines.push('不是抓包快照（`tests/fixtures/PROVENANCE.json` 逐个登记了来源）。');
lines.push(`登记为合成的夹具 ${counts.synthetic} 份，登记为真实抓包的 ${counts.real} 份。`);
lines.push('');
lines.push('所以「单元测试全绿」只等于**解析器与装配层自洽**，不等于「豆瓣页面这样就能抓对」。');
lines.push('这份清单的作用是：把每一项还没有真机证据的结论明确写成「未验证」，');
lines.push(`而不是让读报告的人以为 ${assertCount()} 处断言全绿就已经证明过线上行为。`);
lines.push('');
lines.push('## 怎么复验');
lines.push('');
lines.push('1. 浏览器装 Tampermonkey/脚本猫，从 `script.user.js`（**必须以 .user.js 结尾**）安装本仓库构建产物；');
lines.push('2. 打开自己的豆瓣主页 → 面板点「一键全量备份」→ 在对话框里逐档勾选收藏状态；');
lines.push('3. 导出诊断包（面板底部「导出诊断包」，默认不含日记正文）与备份 zip；');
lines.push('4. 把两份 zip、截图、DOM 原文放进 evidence 目录，跑 `npm run evidence:check -- <目录>`；');
lines.push('5. 只有裁判没有 FAIL、且下面各表「实际」栏被真人填过，才算真机验证通过。');
lines.push('');
lines.push('可复用的操作规程见 `skills/douban-live-evidence/SKILL.md`（含自动化取数配方与已知失败路径）。');
lines.push('');
lines.push('## 一、收藏状态 × 抓取入口');
lines.push('');
const statusRows = [];
for (const media of STATUS_MEDIA) {
  for (const st of statusesOf(media)) {
    statusRows.push([
      `${MEDIA_CN[media]}`,
      `${st.label}`,
      `\`https://${HOST[media]}/people/<用户>/${st.path}?start=0&sort=time&rating=all&filter=all&mode=list\``,
      st.code,
      '未验证',
      '',
      '',
    ]);
  }
}
lines.push(table(statusRows, ['媒体', 'UI 状态词', '脚本请求的 URL', '内部枚举', '结论', '实际抓到条数', '缺失/异常']));
lines.push('');
lines.push('> 需要特别确认的三件事（沙箱里没法知道答案）：');
lines.push('> 1. **音乐站点的「在听」路径**是不是 `/do`（书籍、电影已按 `/do` 实现，来源是第三方抓取工具的公开文档，不是抓包）；');
lines.push('> 2. 豆瓣是否用 `?status=` 细分同一页面（脚本认这个参数，但没在真机上验证过它的取值集合）；');
lines.push('> 3. 每档状态的**总数**是否与豆瓣页面顶部显示的计数一致（少抓时能否从清单看出来）。');
lines.push('');
lines.push('## 二、字段 × 媒体（列表页 / 详情页分别能不能拿到）');
lines.push('');
for (const media of STATUS_MEDIA) {
  lines.push(`### ${MEDIA_CN[media]}（${HOST[media]}）`);
  lines.push('');
  const rows = expectedFields(media).map((f) => [
    f.label,
    f.id,
    f.custom ? '详情页专属' : '列表页可见',
    '未验证',
    '',
    '',
  ]);
  lines.push(table(rows, ['导出列', '字段 id', '预期来源', '结论', '实际值样例', '缺失原因']));
  lines.push('');
}
lines.push('### 日记（www.douban.com/people/<用户>/notes）');
lines.push('');
lines.push(
  table(
    NOTE_FIELD_SCHEMA.map((f) => [f.label, f.id, '列表页/详情页', '未验证', '', '']),
    ['导出列', '字段 id', '预期来源', '结论', '实际值样例', '缺失原因']
  )
);
lines.push('');
lines.push('### 广播（www.douban.com/people/<user>/statuses）');
lines.push('');
lines.push(
  table(
    BROADCAST_FIELD_SCHEMA.map((f) => [f.label, f.id, '列表页', '未验证', '', '']),
    ['导出列', '字段 id', '预期来源', '结论', '实际值样例', '缺失原因']
  )
);
lines.push('');
lines.push('## 三、交付端（Notion / Obsidian / 诊断包）');
lines.push('');
const shipRows = [
  ['Notion 五库 CSV 导入后列类型正确（评分=数字、状态=单选、日期=日期）', '未验证', ''],
  ['Notion 各库只出现该媒体的列（书籍库里没有导演/介质）', '未验证', ''],
  ['日记库属性里不含书影音列（DIARY_BANNED_FIELD_IDS 白名单）', '未验证', ''],
  ['日记正文以 page content 落地，长正文不被 2000 字属性上限截断', '未验证', ''],
  ['Obsidian 导入后 `.base` 引用存在、不同版本落成不同文件、文件名特殊字符不冲突', '未验证', ''],
  ['收藏状态筛选在 Notion / Obsidian 产物里同样生效', '未验证', ''],
  ['单类别导出（不是"一键备份"）交付前的收藏状态二次筛选，真实页面上也能筛对', '未验证', ''],
  ['「直接打包上次的结果」：清单 repackOnly / incomplete 与 README「本轮没有抓取」措辞符合真实存档', '未验证', ''],
  ['断点存档跨版本往返：v2.3 的 8 项任务表升级成 11 项后不丢记账、不丢 emptyConfirmed', '未验证', ''],
  ['诊断包内不含 cookie / 授权头 / 未同意的日记正文', '未验证', ''],
  ['脚本猫里「更新脚本」能拿到新版本（@updateURL 指向 main）', '未验证', ''],
];
lines.push(table(shipRows, ['项目', '结论', '证据路径']));
lines.push('');
lines.push('## 四、填表的规矩');
lines.push('');
lines.push('- 「结论」只允许写 `已验证` / `部分验证` / `未验证` / `验证失败`，并附 evidence 目录里的文件路径；');
lines.push('- 没有证据就留 `未验证`。**不允许**为了让报告好看把合成夹具的结果写成真机结论（第 10 轮任务书明令禁止）；');
lines.push('- 新增字段列时先改 `src/export-pure.mjs`，再跑 `npm run docs:checklist`，本清单会自动多出待填行。');
lines.push('');
const body = `${lines.join('\n')}\n`;

if (check) {
  const current = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf-8').replace(/\r\n/g, '\n') : '';
  if (current !== body) {
    console.error('错误：docs/REAL_PAGE_CHECKLIST.md 与字段表不一致，请运行 npm run docs:checklist');
    process.exit(1);
  }
  console.log('真机复验清单与字段表一致');
} else {
  fs.mkdirSync('docs', { recursive: true });
  fs.writeFileSync(OUT, body, 'utf-8');
  console.log(`已生成 ${OUT}`);
}
