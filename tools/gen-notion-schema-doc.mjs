// 从 src/notion-schema.mjs 生成 docs/NOTION_SCHEMA.md。
// 单一真源：字段白名单只写在模块里，文档由脚本产出，避免"改了代码忘了改文档"
// （README/CHANGELOG 里那种漂移在第 5 轮就吃过亏）。
// 用法：node tools/gen-notion-schema-doc.mjs [--check]
import * as fs from 'node:fs';
import { buildNotionMigrationPlan, NOTION_SCHEMAS, notionSchemaOf } from '../src/notion-schema.mjs';

const OUT = 'docs/NOTION_SCHEMA.md';
const check = process.argv.includes('--check');

const body =
  '<!-- 本文件由 `npm run docs:notion` 从 src/notion-schema.mjs 生成，请勿手改。 -->\n\n' +
  buildNotionMigrationPlan(Object.keys(NOTION_SCHEMAS)) +
  '\n## 落地顺序（本轮只声明口径，不改抓取行为）\n\n' +
  Object.keys(NOTION_SCHEMAS)
    .map((m) => {
      const s = notionSchemaOf(m);
      return `### ${s.database}\n\n| 列名 | 取数字段 | 必填 | 类型 |\n| --- | --- | --- | --- |\n` + s.fields.map((f) => `| ${f.name} | ${f.id} | ${f.required ? '✓' : ''} | ${f.type || (f.asPageContent ? '页面内容' : (f.available === false ? '待解析器支持' : '文本'))} |`).join('\n');
    })
    .join('\n\n') +
  '\n';

if (check) {
  const current = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf-8').replace(/\r\n/g, '\n') : '';
  if (current !== body) {
    console.error('错误：docs/NOTION_SCHEMA.md 与 src/notion-schema.mjs 不一致，请运行 npm run docs:notion');
    process.exit(1);
  }
  console.log('docs 一致性检查通过');
} else {
  fs.mkdirSync('docs', { recursive: true });
  fs.writeFileSync(OUT, body, 'utf-8');
  console.log(`已生成 ${OUT}`);
}
