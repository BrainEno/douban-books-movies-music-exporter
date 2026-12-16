# 给编码 agent 的说明

本仓库是油猴脚本「豆瓣书影音/日记/广播导出工具」。改代码前请先读三条硬规则：

1. **验收口径是线上真实数据，不是代码声明。** 需要真机证据（浏览器 + 脚本管理器 + Notion +
   Obsidian）时，严格按 `skills/douban-live-evidence/SKILL.md` 采集，并先跑
   `node tools/verify-evidence.mjs <证据目录>` 自检通过再交付。
   直接把 prompt 发给执行 agent 时用 `skills/douban-live-evidence/PROMPT.md`。
2. **不许编数据。** 抓不到就留空 + 写进 `unknowns`；失败保持 `failed` 并贴 `fetchError` 原文；
   任何情况下不得用占位值、标题猜测或"预计成功率"填充字段。
3. **不许动用户线上数据。** 迁移只允许"新增列 / 只增不改"；用户手写的评分、简评、标记日期
   在任何合并里都不能被空值或新值覆盖。

## 常用命令

```
npm run build          # 产出 script.js 与 script.user.js（版本真源 = package.json）
npm run test:unit      # 27 套件（含 tools/verify-evidence 的自检）
node test_e2e.mjs      # 端到端 78 例（jsdom 驱动真实 script.js）
npm run lint
npm run evidence:check -- <证据目录>   # 真机证据自检
```

`docs/NOTION_SCHEMA.md` 由 `npm run docs:notion` 生成，`npm run test:notion` 会检查它与
`src/notion-schema.mjs` 是否漂移——改字段白名单后必须重新生成。
