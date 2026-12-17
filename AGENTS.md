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
npm ci                 # 沙箱重建后 node_modules 不在快照里，先装
npm run build          # 产出 script.js 与 script.user.js（版本真源 = package.json）
npm run test:unit      # 29 套件（含 tools/verify-evidence 的自检）
node test_e2e.mjs      # 端到端 86 例（jsdom 驱动真实 script.js，跑满约 6~7 分钟）
npm run lint           # 语法 + 接线 + test/await + 两份口径文档不漂移
npm run docs:notion    # 重新生成 docs/NOTION_SCHEMA.md
npm run docs:checklist # 重新生成 docs/REAL_PAGE_CHECKLIST.md
npm run evidence:check -- <证据目录>   # 真机证据自检
```

## 这个仓库的不变量（都是踩出来的，别再踩）

- **收藏状态词只有一个真源**：`src/collection-status.mjs`（`wish/do/collect` ↔
  想读·在读·读过 / 想看·在看·看过 / 想听·在听·听过 ↔ 豆瓣列表页路径）。
  UI 文案、Notion 词表、去重排序、备份任务表都必须从它派生；**任何地方再硬写一份中文状态词，
  下一轮就会漂移**。历史写法只作读入兼容，认不出的值必须 `known:false` 如实上报，
  绝不默认成"已完成"。
- **筛选与去重只作用于交付副本。** `state.items` 是续抓依据，就地改它等于删用户数据。
  新增任何"少给一点"的功能（按状态筛、按时间筛、去重）都要返回新数组/新 Map。
- **`MANIFEST.incomplete` 的判据是"有没有任务行不是 `done`"**，不是"有没有行看起来像失败"。
  第 10 轮自查就是在这里抓到谎报：撞墙/中途停止时后面的档停在 `pending`，旧判据不看它，
  于是缺了大半的包自称完整备份。加新状态时必须回头想这一位。
  第 11 轮按真机证据补了第二半：**条目级失败要分能不能靠重跑补回来**。
  `classifyFetchFailure()` 把 `failed` 判成 `permanent`（原帖已删/仅作者可见/空壳）或 `retryable`，
  只有后者参与 `incomplete`；permanent 进 `totals.unreadable` 并在 README 里明说"重跑也没用"。
  理由不是美学：真机那次 90 条"失败"全是 permanent，旧口径让包永远挂着"⚠ 不是完整备份"，
  于是 `deliverBackup` 永远不清空存档，下一轮开始必定再弹一次续跑框——用户被劝着反复重跑
  一个抓不回来的东西。（注意：这只解释"每轮都弹"；用户报告里"每页都弹"的成因尚未确认，别混着说。）
- **翻页/条数上限只看"本轮"**（`task.runPages` / `task.runItems`，`pages`/`items` 仍是累计值）。
  旧实现拿累计值比上限，于是撞上 120 页的账号之后每轮只多翻一页，"广播永远备不完"。
  新增任何参与上限判定的字段都要同时进 `restoreBackupTasks()` 白名单并在续跑时清零。
- **字段勾选按类别重新对账只有一个入口**：`src/export-pure.mjs` 的 `reconcileFieldsForGroup()`，
  由 `deliverBackup` 在每个类别打包前调用。字段记忆的 pref 键（`...pref:fields`）**不分媒体**，
  所以"在日记页勾的 30 列"会被原样套给广播——真机上就是这样丢了 `广播ID/动态类型/转播来源/关联条目`
  这几种已经抓到的列。对话框那层的 `reconcileProfileFields()` 管不住这条路（记忆回填会绕过方案），
  别再回到"只在 UI 里补一次"的写法。
- **断点存档往返的字段是白名单**：`src/backup-plan.mjs` 的 `restoreBackupTasks()`。
  新增任何会影响判定的字段（例如 `emptyConfirmed`）必须显式加进白名单并补一条
  "存一遍再读一遍"的单测（R.1~R.6）——这段逻辑以前内联在油猴脚本里，所以没人发现它会丢字段。
- **交付层的用户可见文案不许假设调用形状**：`describeStatusFilter(selection, stats)` 同时接受
  装配层的 `{book:['wish','collect']}` 与清单戳记的 `{book:{codes,labels}}`；
  第 10 轮自查就是因为只认后者，让单类别导出在筛完那一刻整次报"运行失败"（E2E.87 钉住）。
- **改 `BACKUP_TASKS`（当前 11 项）要同步改**：`test_e2e.mjs` 里的请求条数断言、
  `backupSeedState()` 的默认 def 列表、`MANIFEST.tasks` 的键序向量、以及范围对话框相关的
  `BK_PLAN_*` / `BK_ROUTES_*`。漏一处就是"看起来测过了"。
- **E2E 跑的是构建产物 `script.js`，不是 `src/`。** 改完 src 必须先 `npm run build`，
  否则测试测的是旧代码（本轮就这么白跑了一次）。`build.mjs` 会把非 ASCII 转义成 `\uXXXX`，
  所以在产物里 grep 中文一定搜不到——**用 ASCII 片段或转义形式当锚点**。
- **`test()` 必须 `await`**（`node tools/check-test-await.mjs` 是硬关卡）：漏 await 的套件
  不进汇总，还会把 `&&` 链后面的套件全跳过，"全绿"变成假象。
- **新增夹具必须在 `tests/fixtures/PROVENANCE.json` 登记来源**（合成 / 真实抓包）。
  真实 DOM 只能由浏览器另存或诊断包导出后放进 `tests/fixtures/real/`，并把 sha256 记进去。
  没有真机证据时 `docs/REAL_PAGE_CHECKLIST.md` 的结论栏一律保持「未验证」，**不许手写"已验证"**。
- **`docs/NOTION_SCHEMA.md` 与 `docs/REAL_PAGE_CHECKLIST.md` 是生成物**：改字段白名单或状态表后
  跑 `npm run docs:notion` / `npm run docs:checklist`，`npm run lint` 与 CI 都会检查漂移。
