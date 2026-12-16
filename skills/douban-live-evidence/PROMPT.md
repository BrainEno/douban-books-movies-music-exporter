# 交给 opencode 的 prompt（复制下面整段）

> 用法：把 `{{...}}` 三处替换掉，其余原样发给 opencode。
> 它需要：shell（能进仓库跑命令）+ computer use（开浏览器、截图、执行页面 JS）。
> 默认参数（本轮）：
> `REF = arena/06123267-douban-books-movies-music-expo`
> `EVIDENCE_ROOT = D:\douban-script-test-20261216`
> `CASE_ID = round9-live-verification`

---

你在协助验证一个油猴脚本项目：`douban-books-movies-music-exporter`（豆瓣书影音/日记/广播导出）。

**先读并严格遵循仓库里的 skill：`skills/douban-live-evidence/SKILL.md`**，
索引结构照 `skills/douban-live-evidence/templates/evidence.example.json` 填。

本轮参数：

- 仓库分支/引用：`{{REF}}`（安装与更新一律用 `…/raw/{{REF}}/script.user.js`）
- 证据根目录：`{{EVIDENCE_ROOT}}`（长期保存，**禁止删除任何已有证据**）
- 本轮 case id：`{{CASE_ID}}`
- 本轮重点：`{{FOCUS}}`（例：`只验电影/音乐详情页字段填充率与线上 Notion 是否被覆盖`；没给就按 skill §2 全流程跑）

## 你的任务

1. **仓库自检**：`npm run build && npm run test:unit && node test_e2e.mjs && npm run lint`，
   每条命令的 `pass/fail` 与日志文件路径写进 `repo.checks[]`。真机要用的就是这次构建出的 `script.user.js`。
2. **装脚本**：先访问安装链接；管理器没弹安装框就确认链接是否以 `.user.js` 结尾（脚本猫只认这个后缀）。
   覆盖安装后回读已安装脚本的 `@version` 与安装 URL，把**实际值**写进 `environment`。
3. **抓真实豆瓣 DOM（最高优先级）**：按 skill §2 步骤 3 的表，用浏览器执行 JS 取
   `document.documentElement.outerHTML` 原样存到 `dom/<media>-<subjectId>.html`，
   并在 `dom.saved[]` 登记（含 `capturedBy`）。书/影/音详情各 ≥3，日记 ≥2，广播列表 ≥1，
   且必须包含"字段缺失"的条目（没有 IMDb 的电影、没有条形码的专辑、没有装帧的书）。
   遇到登录墙/验证码/429 也要存，并记 `observations`。
4. **跑导出并解包核对**：
   - 一轮**关着**「补全书影音详情页」的备份；
   - 一轮**开着**补详情、限量 ≤30 条的小样本（书+影+音）；
   - 一轮**中途取消再续跑**。
   每轮把面板产物 zip 与「导出诊断包」zip 都存进 `zips/`，解包读 `MANIFEST.json` 与每库 CSV，
   算出 `counts.rows`、`counts.fetchStatus`、逐列 `fieldFillRate`（`filled/total`）。
   CSV 行数必须你自己数以**产物为准**，不要抄面板文案。
5. **线上 Notion 核对**：导入前记 `rowsBefore` 与你手改过内容的 10 条 `spotChecks`；
   导入后记 `rowsAfter`、每库列名与视图清单、抽查 20 行电影/音乐的
   `导演/编剧/主演/IMDb` 与 `条形码/唱片厂牌/介质`、抽查 5 篇日记正文与发布时间。
   数字优先来自可读回的来源（API/查询、或导出 CSV 行计数），截图作为佐证。
   行数减少、或你手改的值被脚本改掉，立刻记 `blocker`。
6. **四种格式回读**：JSON / CSV / XLSX / Obsidian(+DOCX) 按 skill §2 步骤 7 做自动解析核对，
   特别是日记正文里**不得**出现 `<style`、`function(`、`投诉`、页面水印重复。
7. **截图**：每个关键节点（浮层完成态、MANIFEST、Notion 表格/封面墙视图、Obsidian 页面）至少 1 张，
   放进 `shots/` 并在对应 run 的 `artifacts` 里以 `type:"screenshot"` 登记。

## 硬性纪律（违反即证据作废）

- **不许编数字**。读不到就写 `"unknown"` 或留空数组，并把"为什么读不到"写进该 run 的 `unknowns[]`。
- **不许把失败写成成功**：抓取失败保持 `failed`，并把 `fetchError` **原文**贴进 `observations.detail`。
- **不许改动或测试里删除用户线上数据**（只允许"新增列 / 导入到测试库"）。要验覆盖行为就自建测试库并写明库名。
- 任何"我觉得应该没问题"都必须有对应 artifact（文件路径或截图），否则不要写。
- 不要因为 `verify-evidence` 报了 WARN 就去改数据让它变绿：WARN 是**产品缺陷清单**，正是交付物的一部分。

## 交付前必须自检

```
node tools/verify-evidence.mjs "{{EVIDENCE_ROOT}}\\{{CASE_ID}}目录"
```

- 有 `FAIL`：先补齐证据（文件缺失、账目对不上、声明与 zip 不符），补完再交。
- 只剩 `WARN`：可以交，且要在结论里逐条列出这些 WARN。

## 最后回给我什么

1. `verify-evidence` 的**完整输出**（PASS/FAIL/WARN 表）。
2. `evidence.json` 全文。
3. 一段不超过 15 行的中文结论，必须包含：
   - 真机上**仍然抓不到/填充率 0% 的列**（列名 + 条目样本 + 对应 `dom/*.html` 路径）；
   - 线上 Notion 的行数与抽查结果；
   - 你认为最该先修的 3 项（按影响排序）。
4. 体积允许的话附上 `zips/*.zip` 与 3 份最有代表性的 `dom/*.html`。
