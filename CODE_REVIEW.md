# 代码评审报告（逐行审查 + 下一阶段开发计划）

- 评审对象：分支 `arena/06123267-douban-books-movies-music-expo`，基线 commit `9ea589a`
- 评审日期：2026-12-13
- 评审范围：`script.js`、`src/*.mjs`、`src/userscript-entry.js`、`build.mjs`、`test_*.mjs`、`.github/workflows/ci.yml`、`package.json`、`README.md`、`VERIFICATION_REPORT.md`、`DISTRIBUTION_PLAN.md`、`notion_script.js`
- 评审方式：逐行通读 + 用 jsdom **实际加载并驱动已发布的 `script.js` 跑完整导出流程**（所有 P0 结论都有运行证据，不是静态猜测）

---

## 0. 总体结论

工程纪律（测试数量、CI、验收报告、文档）做得很扎实，`101` 个测试全绿，`npm test` / `npm run build` / 产物一致性都能复现。**但绿的测试和真实可用性之间存在断层**：没有任何一个测试加载过 `script.js`，而 DOM/网络/模态框/存档这条链路恰好是坏的。

本次评审实测确认：**6 个 P0 阻断级缺陷（P0-1 ~ P0-6）**，其中 3 个属于"静默丢数据"（不报错、状态还显示 completed），1 个是"README 主打功能必崩"。

此外单列 **P0-7 = 根因分析**（结构性成因，**不是第 7 个功能缺陷、不计入上面的 6 个**，
但它解释了为什么这 6 个缺陷能躲过 12 轮返工）。统计口径：缺陷 6 个、P1 19 项、P2 15 项。

根因只有一个，且可以量化：

> **`src/userscript-entry.js` 不是源码，而是一份被回粘进源文件的 esbuild 产物。**
> 证据：`src/userscript-entry.js:45` 保留着 `// .temp_entry.js` 标记，全文是 `\uXXXX` 转义、`/* @__PURE__ */` 注解，以 `})();` 收尾。
> 后果：`script.js = bundle(bundle(产物))`，产物内部出现 `FIELD_SCHEMA2` / `buildObsidianMd2` / `escapeCsvValue2` 等第二套实现（`script.js:827` vs `script.js:2969`）。
> 重复块 `src/userscript-entry.js:1496-1909`（414 行 / 17.5 KB）与 `src/*.mjs` 内容重叠，且**已经发生实际漂移**（见 P0-7）。

多数 P0/P1 问题（接线错误、双 schema、两套 YAML 转义）之所以能躲过 12 轮返工，正是因为这个结构。

---

## 1. P0 阻断级缺陷（P0-1 ~ P0-6）与根因（P0-7）

> 阅读约定：P0-1 ~ P0-6 是**可复现的功能缺陷**（每条都有 `npm run test:e2e` 中对应的失败断言）；
> P0-7 是**根因分析**，属于重构任务而非缺陷条目，因此全文与统计中均以"6 个 P0 缺陷"计数。

### P0-1 单选任一格式 → `exportAll()` 必抛 TypeError（README 主打功能不可用）

`src/userscript-entry.js:2300-2330`，收尾渲染"重新下载"按钮时无条件访问所有格式对象：

```js
const obsidianLinks = (downloads.obsidian.files || [])...   // 2300
<a href="${downloads.notion.url}" ...>                        // 2305
<a href="${downloads.spreadsheet.url}" ...>                   // 2311
<a href="${downloads.xlsx.url}" ...>                          // 2319
<a href="${downloads.json.url}" ...>                          // 2325
```

`createDownloads` 只为被勾选的格式生成对象（这是第十轮的正确优化），于是未勾选的一律是 `undefined`。

运行证据（jsdom + 真实 `script.js`）：

| 勾选格式 | 结果 |
|---|---|
| 仅 Obsidian | `TypeError: Cannot read properties of undefined (reading 'url')` |
| 仅 通用表格 CSV | `TypeError: Cannot read properties of undefined (reading 'files')` |
| 全部 5 种 | 正常 |

影响链：文件已下载 → 崩在渲染阶段 → `clearState()` 走不到 → 进度残留 → 下次进入弹"恢复/重新开始"，选"恢复"后因 `visitedStarts` 已含 `0` 会**直接跳下一页而不是导出**（`src/userscript-entry.js:2516` 附近）。用户看到"脚本运行失败，请打开控制台查看错误"，但数据其实已经导出，极易重复抓取。

修复：`exportAll` 里所有 `downloads.X` 访问前判空；重下载按钮按 `selectedFormats` 动态拼装；`clearState` 放在成功后（并加 `finally` 兜底提示）。

### P0-2 日记正文根本没导出：`parseNoteDetail` 在生产链路上不可达（静默丢数据）

- `src/note-parser.mjs:452` 产出的日记条目只有 `mediaType: 'note'`，**没有 `media` 字段**；
- `src/userscript-entry.js:1358` 的分支条件是 `if (item.media === "note")`；
- `src/userscript-entry.js:2442-2446` 把 `parseNoteItems` 的结果直接并入 state，不补 `media`。

于是日记走的是 `parseDetailByMedia(undefined, ...)` 分支——书籍/电影/音乐的抽取逻辑全部跳过，`parseNoteDetail` / `elementToMarkdown` / 图片/视频/标签/发布时间**一行都没执行**，而 `enrichItem` 又把 `fetchStatus` 强制写成 `completed`（`src/userscript-entry.js:1382`）。

运行证据（导出的 `.md` 原文）：

```
title: 第一篇日记
published_at: ""          ← 应为 2023-01-05
author: ""
tags: []
（无正文、无 ## 图片 段落）
> 抓取状态：completed      ← 状态谎报成功
```

同时 `src/userscript-entry.js` 的 IIFE 里那份死副本仍在用第三套 YAML 转义 `escapeYaml`（`src/userscript-entry.js:1650-1656`，CSV 式 `"` → `""`），一旦有人"修好"了调用关系却调到这份死副本，第十二轮的 YAML 修复会被整体推翻。

> ⚠️ `VERIFICATION_REPORT.md` §3.2 明确写着"`parseNoteDetail(doc, item)` 在 `enrichItem` 中已正确传入 doc 和 item 参数，无接线错误"——该结论是错的，验收报告需要更正。

修复：全局统一类型字段命名（建议 `media` 为唯一真源，`mediaType` 作为导出别名在 `buildXxxRows` 里派生）；把日记/书影音的分派改成基于 `item.media || item.mediaType`；新增 E2E 断言"日记导出必须包含非空正文与图片"。

### P0-3 `类型 / Media Type` 列对书/影/音永远为空

`src/export-pure.mjs:64` 导出的是 `mediaType`，但 `buildEmptyItem`（`src/userscript-entry.js:613`）和 `parseDetailByMedia`（`src/userscript-entry.js:1103` 起的返回对象）从头到尾只写 `media`。

运行证据（真实链路导出的 CSV）：`类型 / Media Type = ""`。

而 `README.md:159` 把 `Media Type` 写成"Notion 导入后可按此列分组"的推荐列之一，`README.md:57-78` 也把它列为导出字段。

### P0-4 `原始信息 / Raw Info` 输出 `[object Object]`

`buildSpreadsheetRows`(`export-pure.mjs:125`) / `buildNotionRows`(139) 直接取 `item.rawInfo`（对象），`escapeCsvValue(String(obj))` → `[object Object]`；XLSX 走 `getStringIndex(String(val))` 同样中招。

运行证据：

```
原始信息 / Raw Info = "[object Object]"      （CSV / Notion CSV / XLSX 三处一致）
```

`README.md:74` 声称该字段是"原始信息（JSON 字符串）"。JSON 导出没问题，表格类导出等于把详情页所有结构化信息丢掉。
修复：导出层对 `typeof v === 'object'` 做 `JSON.stringify`（保留 item 内的对象形态，不要改数据源，否则 JSON 备份会变差）。

### P0-5 断点恢复：重试成功的数据被丢弃（只读不写）

`mergeItemsIntoState`（`src/export-pure.mjs:200-213`，副本在 `src/userscript-entry.js:1488`）的策略是"已存在的键不覆盖"。而 `runExport` 会把 `fetchStatus !== 'completed'` 的条目重新抓取一遍（`src/userscript-entry.js:2524-2535`），新结果在合并时被旧的 failed 记录挡掉。

运行证据（直接调用生产函数）：

```
输入 state: [{media:book, subjectId:1, fetchStatus:failed, fetchError:HTTP 500, title:旧标题}]
重新抓取到: {fetchStatus:completed, title:三体, creators:刘慈欣}
合并结果:   [{fetchStatus:"failed", fetchError:"HTTP 500", title:"旧标题"}]   ← 新数据被丢
```

与 `README.md:225` "失败的条目会保留错误信息，可在下次导出时重新尝试"相反：**确实重试了（浪费请求配额），但结果被扔掉**。
修复：合并策略改为 `completed` 覆盖 `failed/pending`；同状态时保留更新时间较新者。

### P0-6 存档写满/写入异常 → 整次导出前功尽弃

- `saveState` 在 catch 里 `throw error`（`src/userscript-entry.js:206-231`）；
- `enrichItemsSequentially` 每抓完 1 条就 `await onCheckpoint(enriched)`（`src/userscript-entry.js:1418`），而该调用**不在 try/catch 内**；
- checkpoint 回调 = `mergeItemsIntoState(全量)` + `JSON.stringify(全量 state 含 rawInfo)` → O(n²)；
- localStorage 配额（约 5 MB）在几千条带详情页数据的场景必然触顶。

也就是说：**列表越大越容易在跑到一半时整单报废**，且报错文案是"本地存储空间不足，无法保存导出进度"后照样抛出中断。
`test_simulation.mjs:301` 的注释其实已经承认了这一点（"模拟真实脚本中 saveState 抛出后导致导出中断"），但它在 mock 里"通过"了。

修复（按性价比排序）：checkpoint 节流（每 20 条或每 3 s）；持久化时剥离 `rawInfo`/`bodyMarkdown`（只存关键字段 + 完成标记）；`saveState` 失败降级为"警告但继续"；中期迁移 IndexedDB。

### P0-7 根因分析（非缺陷条目）：源码即产物 + 414 行重复实现（已实际漂移）

产物里确认存在两套：`FIELD_SCHEMA`(827) / `FIELD_SCHEMA2`(2969)、`buildObsidianMd`(985) / `buildObsidianMd2`(2796)、`escapeCsvValue`(815) / `escapeCsvValue2`(2657)……

**已经产生实际危害**：字段选择对话框 `collectFieldOptions()` 读的是**重复副本** `FIELD_SCHEMA2`（`script.js:3095`），而 CSV/XLSX 生成读的是 `src/export-pure.mjs` 的 `FIELD_SCHEMA`（`script.js:827`）。今天两者恰好一致，改天加一列就会出现"勾了没生效/列数不匹配"。

死代码清单（在产物里但没人调用）：`createCsvText`、`getSpreadsheetHeaders`、`getNotionHeaders`、`parseRetryAfterMs`、`parseDoubanRating`；死导入：`elementToMarkdown`、`buildXlsx`（`src/userscript-entry.js:28,35`）；死变量：`const sortedItems = sortItemsForArchive(items)`（`src/userscript-entry.js:1929`，对全量条目做了一次无用的 `localeCompare` 排序）、`extractedAny`（`src/note-parser.mjs:371`）；重复选择器：`input[name="captcha-solution"]` 连写两遍（`src/note-parser.mjs:318-319`）。

---

## 2. P1 正确性与健壮性

| 编号 | 位置 | 问题 |
|---|---|---|
| P1-1 | `userscript-entry.js:2453, 2462` | 提示串用**双引号**包 `${sourceId}`/`${mode}` → 用户看到字面量 `${sourceId}` |
| P1-2 | `userscript-entry.js:461-471 / 547-557 / 582-592` | 面板"导出格式"下拉**没有 xlsx 选项**；"全部导出"文案漏写 Excel XLSX；`README.md:129-135`（133 行）声称有"只导出 Excel XLSX"按钮 |
| P1-3 | `export-pure.mjs:102-106` | `getNotionHeaders` 就地修改调用方传入的 Set（实测 `['comment','summary']` 被加上 `title`）。应 `new Set(selectedFields)` |
| P1-4 | `xlsx-builder.mjs:269, 369-370` | XLSX 公式防护写坏数据：`=SUM(1+2)` → 读回 `'=SUM(1+2)`（实测）。`t="str"` 是"公式缓存值"语义且无 `<f>`，本身不规范；XLSX 共享字符串天生是文本，**不需要任何前缀** |
| P1-5 | `test_xlsx.mjs:308-312` | X.9 把上述错误行为写成了断言（`assertOk(row[0].startsWith("'"))`）→ 测试在保护 bug |
| P1-6 | `xlsx-builder.mjs:321-325` | `sharedStrings.indexOf(text)` 线性查重 → O(单元格²)。实测 2000 行 2.4 s，外推 5000 行 ≈15 s、10000 行 ≈60 s 主线程卡死。应改 `Map` |
| P1-7 | `xlsx-builder.mjs:383-389` | `<t>` 缺 `xml:space="preserve"`；`sst count` 写成 uniqueCount（应为字符串单元格总引用数）；**`<dimension ref>` 写成 `A1L3`（缺冒号，非法区间）** → 规范偏差，Excel 可能弹「发现不可读取的内容」并按修复模式重建，对首尾空格行为也不确定 |
| P1-8 | `note-parser.mjs:262-279` + `export-builder.mjs:114-121` | `sanitizeFileName` 用 `.slice(0,80)` 按 UTF-16 截断 → 实测产生**孤立代理项**（标题含 emoji 时文件名损坏）；未处理 Windows 保留名（`CON`→`CON-9.md`）、结尾点号/空格；`buildObsidianMd` 又内联复制一份且截断长度是 60，两处不一致（同时 `export-builder.mjs:19` 导入了 `sanitizeFileName` 却没用） |
| P1-9 | `userscript-entry.js:57, 1090, 1210` | `DEFAULT_OPTION = "不区分"` 被当作数据写进 `出版社/装帧` 字段 → 抓不到时导出脏值而非空 |
| P1-10 | `export-pure.mjs:60-84` | `encodingStatus` 不在 `FIELD_SCHEMA` → `README.md:215` "条目会在 JSON 和 **CSV** 中通过 `encodingStatus` 字段标记"不成立 |
| P1-11 | `userscript-entry.js:1147-1165, 828` | `fetchWithRetry` 重复等待：先 `sleep(max(base, retryAfter))`，又把 `retryAfter` 传给递归再睡一次；`parseRetryAfterMs` 定义了却从未调用（HTTP-date 形式的 `Retry-After` 实际不被处理，内联正则只吃纯数字） |
| P1-12 | `userscript-entry.js:1385-1425` | 被风控时**不会停止**：`enrichItem` 抛出"登录/验证/限流"后被逐条 catch，循环继续打下一条目 → 与 `README.md:34`（及 283 行）"遇到验证和限流自动停止"相反；`isRetryableError` 也没把 403/418 当停止信号（豆瓣限流常见 418） |
| P1-13 | `userscript-entry.js:732, 774-790` | `httpGetText` 的 `fetch` 兜底不可用（跨域无 CORS；`User-Agent`/`Referer` 属 forbidden header 被浏览器忽略）→ 死路径；GM 分支写死 Chrome/120 UA，与真实指纹不符反而更易被风控 |
| P1-14 | `userscript-entry.js:3-5, 48, 139, 164` | Userscript 元数据问题：`@namespace https://chat.openai.com/`、`@author OpenAI`（发布前必须改）；缺 `@license`、`@noframes`（iframe 内会重复注入面板）、`@downloadURL/@updateURL`；`@match` 未覆盖 `/note/*`，导致 `isNotePage()` 恒 false（死分支） |
| P1-15 | `userscript-entry.js:48, 145, 426-433` | 导出标记实为查询**键名含 `=`**：生成的链接是 `?douban_media_export%3D1=1`，用户照直觉写 `?douban_media_export=1` 不会触发任何行为；`buildPeopleExportLink` 把 `mode` set 了两次（`list` → `collect`），顺带丢掉了豆瓣自己的 `mode=list` 视图参数 |
| P1-16 | `userscript-entry.js:671` | `parseCurrentPageItems` 全文档 `qsa('a[href*="/subject/"]')` 且匹配不到容器时 `node = anchor` 兜底 → 侧栏"推荐"、评论里的条目链接会被当成本人收藏抓进导出（数据虚增） |
| P1-17 | `userscript-entry.js:1275-1278` | 音乐的 `国家/地区` 取的是 `介质` → 该列会导出 "CD"/"磁带" |
| P1-18 | `userscript-entry.js:2301-2330` | 用 `innerHTML` 拼接文件名/URL 渲染按钮，目前仅因 `sanitizeFileName` 去掉了 `< > "` 才没出事，属脆弱设计 |
| P1-19 | `userscript-entry.js:53, 262` | Blob URL 5 分钟后回收 → "重新下载"按钮静默失效，无提示无兜底 |

---

## 3. P2 工程规范 / 可维护性

| 编号 | 位置 | 问题 |
|---|---|---|
| P2-1 | `.github/workflows/ci.yml:5` | push 触发分支写死成已合并的旧分支 `arena/dc76fe76-...` → **当前分支和 main 的 push 都不跑 CI**，只有 PR→main 才跑 |
| P2-2 | `ci.yml` | 构建后没有 `git diff --exit-code script.js` → 产物可以长期与源码不同步而 CI 仍绿（本次评审时恰好是同步的，属运气） |
| P2-3 | `ci.yml:29,62` + `build.mjs:64` | "无 ESM import"用 `grep 'import \|from '` 子串匹配 / `includes('from ')` → 任何含 `from ` 的文案都会误报，行首形式也可能漏判。应只匹配 `^\s*(import|export)\b` 与 `require(` |
| P2-4 | `package.json:3` | `lint` 只 `node --check script.js`，**不检查 `src/*.mjs`**；无 ESLint/Prettier；`build.mjs` 未锁 `target`（esbuild 默认 esnext），`globalName` 让产物往全局挂 `doubanExporter`，没必要 |
| P2-5 | `package.json` | 缺 `name/version/description/license/engines`；`test` 脚本漏 `test_csv_baseline.mjs` |
| P2-6 | `test_csv_baseline.mjs:1-30` | "复制生产函数再测副本"（文件头注释自认），且副本注释 `当前实现：已移除 BOM` 与真实代码相反，也没有公式防护 → 误导且未接入 CI，应删除或改为 import 真模块 |
| P2-7 | `notion_script.js`（1068 行） | 旧版 v1.1.0 全量副本（用 sessionStorage，无日记/豆列/XLSX/Obsidian），README 的"仓库文件"清单里也没有它 → 删除或移入 `legacy/` |
| P2-8 | devDependencies | `xlsx@0.18.5` 有 2 条 high 通告且 npm 上"无修复版本"（`npm audit` 实测）；虽仅测试使用，仍应换成 `cdn.sheetjs.com` 的 0.20.x tarball 或 `exceljs`，并在文档说明 |
| P2-9 | 仓库根 | README 声明 MIT，但**没有 LICENSE 文件** |
| P2-10 | `.gitignore` | 残留 `google_drive/`、`script.js.bak` 等历史条目 |
| P2-11 | `note-parser.mjs:21,25,52` | 模块自称"可在 Node 中直接导入测试"，但 `qs/qsa` 默认参数 `root = document` 与 `elementToMarkdown` 依赖全局 `Node` → 无 DOM 环境会 ReferenceError，测试必须注入 shim。建议改为显式传根节点 + 用 `node.ownerDocument.defaultView.Node` 或数字常量 |
| P2-12 | `note-parser.mjs:203-235` | `canBeUnquoted` 的结尾字符类里混进了 `\\s`/`\\`（可读性差、易误判）；`escapeYamlDoubleQuoted` 只转义 6 种控制字符，`\b`/`\f` 等未处理 |
| P2-13 | `export-pure.mjs:337+` | 实际排序先按 `media` 再按创作者，`README.md:39-45` 的"创作者→国家→年份→标题"描述漏了首键 |
| P2-14 | UI | 三个模态框无 `role="dialog"`/`aria-modal`/焦点管理/ESC；遮罩点击默认动作不一致（字段框=取消，恢复框=恢复）；抓取过程无法取消；进度只有纯文本无百分比；多处 `alert()` 阻塞 |
| P2-15 | 测试结构性缺陷 | `test_export.mjs:451-459` 明确打印"需要浏览器环境的测试（未执行）"，列举 DOM 解析、网络、localStorage、模态框交互、断点恢复——**恰好覆盖全部 P0**。`test_simulation.mjs` 是从零 mock 出来的第三套逻辑（连详情页都用正则解析），不触碰真实代码；101 个测试中 0 个加载 `script.js` |

---

```bash
npm ci
npm run build
git diff --exit-code script.js   # 产物与 src/ 同步，无漂移
npm test                         # 101 通过 / 0 失败（exit 0）
npm run test_e2e                                  # 预期：5 通过 / 10 失败，exit 1
```

> 以上是**阶段 0 当时**的可复现口径。阶段 1 修复后数字已变化
> （`npm test` = 174 单元/集成 + 20 端到端断言，全绿；见第 7 节），
> 阶段 3+5 再变化为 **269 单元/集成 + 13 场景 / 25 端到端断言**（见第 8 节）。

`npm run test_e2e` 即本报告所列 P0 的复现入口：jsdom 加载 `script.js` 产物本体，
按 `tests/fixtures/e2e/` 下的书影音 / 日记 / 豆列页面结构夹具驱动完整链路。
两次独立运行的逐条结果一致（仅毫秒级抖动），完整输出与验证结论见 **`STAGE0_VALIDATION.md`**。

驱动器会额外打印每个场景的 `[驱动]` 自检行（耗时、终止状态、弹窗推进、详情页请求数、
下载数、localStorage 写入次数与触发时机），用于区分「业务缺陷导致的红灯」与「测试基础设施问题」。
## 5. 下一步开发计划

### 阶段 0：把红灯立起来（0.5 天）— ✅ 已完成（本 PR）

已产出 `test_e2e.mjs` + `tests/fixtures/e2e/`（7 个夹具页面）：jsdom 加载 **`script.js` 产物本体**，
驱动「进页面 → 抓列表 → 抓详情页 → 字段弹窗 → 格式弹窗 → 生成 Blob → 触发下载 → 写回进度」全链路，
7 个场景 / 15 条断言（含 1 条驱动器基础设施自检）：书 collect（单选格式）、书 collect（全格式对照）、
列语义、日记、断点恢复、localStorage 配额、豆列混合媒介。

**实测结果：5 通过 / 10 失败**，10 条失败逐条对应本报告编号：

| 断言 | 对应缺陷 | 现象 |
|---|---|---|
| E2E.1 / E2E.2 | P0-1 | `TypeError: Cannot read properties of undefined (reading 'files')`，进度未被清除 |
| E2E.4 / E2E.14 | P0-3 | 「类型 / Media Type」列全为空 |
| E2E.5 | P0-4 | 「原始信息 / Raw Info」= `[object Object]` |
| E2E.8 / E2E.9 | P0-2 | 日记 `.md` 无正文、`published_at:""`、`tags:[]`，但状态显示 completed |
| E2E.10 | P0-5 | 重试成功的条目被旧的 failed 记录挡住 |
| E2E.12 / E2E.13 | P0-6 | `QuotaExceededError` 中断整次导出，且已抓到的条目不在进度里 |

绿色断言共 5 条：**对照组 4 条**（E2E.3 全格式导出产出 5 类文件、E2E.6 SheetJS 解析 XLSX 与 CSV 一致、
E2E.7 日记按 ID 分文件、E2E.15 豆列标记状态）+ **1 条基础设施自检**（E2E.11 证明配额异常确实落在
"已发出详情页请求并处理完数据之后的 checkpoint 写入"上）。对照与自检为绿，说明红灯来自产品缺陷而非测试缺陷。

**阶段 0 返工（第二轮）修的是测试基础设施本身，未触碰业务代码：**

1. **驱动器退出条件**：旧逻辑要求"必须先点过格式弹窗"才允许 break，若缺陷发生在弹窗出现之前
   （场景 6 在第一个 checkpoint 就中断），会白等到 60 s 超时。改为基于**终止状态分类 + 稳定窗口**判定，
   区分 `failed / stopped / done / timeout`；`timeout` 由 `assertDriven()` 显式报成基础设施问题，
   不会在半完成状态上给出假阳性。单轮耗时 96 s → 36 s。
2. **配额注入时机**：旧的 `failFromCall: 3` 按调用序号硬切，可能落在建单写入而非 checkpoint。
   改为 `failOnFirstCheckpoint`——只有"带条目的进度存档"才抛 `QuotaExceededError`，
   并记录每次写入的序号 / 时刻 / items 数 / 当时已发出的详情页请求数，再补 2 条断言（E2E.11 自检、E2E.13 进度保留）。
3. **文档与注释口径**：修正"不导入 src/*.mjs"（实际复用了 `parseCSVRow`）、统一测试计数（101 / 15）、
   在 `test_simulation.mjs`、`test_export.mjs`、`test_notes.mjs`、README 中明确 jsdom 不等于真实浏览器、
   夹具不等于线上豆瓣页面，并把 P0-7 与 6 个缺陷区分开。

接线方式：`npm run test:e2e` 独立脚本；CI 中以 `continue-on-error: true` 接入（保持主门禁绿色）。
**阶段 1 修复后：删除该 continue-on-error，并把 `test:e2e` 并入 `npm test`，目标全绿。**
理由：先有能抓住 P0 的测试，后面的重构才有安全网；否则第十二轮之后还会出现第十三轮返工。

### 阶段 1：P0 止血（1 天，不动结构）

| 任务 | 位置 | 预估 |
|---|---|---|
| `exportAll` 判空 + 动态渲染重下载按钮 | `userscript-entry.js:2260-2340` | 0.2 d |
| 统一 `media`/`mediaType`，让 `parseNoteDetail` 真正被调用 | `note-parser.mjs:452`、`userscript-entry.js:1358,2442` | 0.2 d |
| 书影音条目写入 `mediaType` | `userscript-entry.js:613, 1288` | 0.1 d |
| 表格类导出序列化 `rawInfo` | `export-pure.mjs:125-147` | 0.1 d |
| `mergeItemsIntoState` 改为 `completed` 覆盖 `failed` | `export-pure.mjs:200` | 0.1 d |
| checkpoint 节流 + 剥离 `rawInfo`/正文 + `saveState` 降级 | `userscript-entry.js:206,1418` | 0.3 d |

### 阶段 2：结构去重，把"源码"变回源码（1.5 天）

1. 手工把 `src/userscript-entry.js` 反混淆为可读中文源码（去掉 `\uXXXX`、`/* @__PURE__ */`、`// .temp_entry.js`）；
2. 按职责拆模块：`src/ui.mjs`（面板/模态框）、`src/network.mjs`（GM+限速+退避）、`src/state.mjs`（断点）、`src/scraper.mjs`（列表页）、`src/detail-parser.mjs`（详情页 `#info`）、`src/export-entry.js`（只做装配）；
3. 删除 `userscript-entry.js:1496-1909` 重复块与所有死代码/死导入；
4. CI 增加两条硬约束：
   - `grep -c "function buildObsidianMd" script.js` 等关键函数**只允许出现 1 次**（防再复制）；
   - `npm run build && git diff --exit-code script.js`（产物必须与源码同步）；
5. `build.mjs`：去掉 `globalName`、锁定 `target: 'es2020'`、输出 `--metafile` 体积报告；`package.json` 的 `lint` 扩到 `node --check` 全部 `src/*.mjs` + 引入 ESLint（`no-unused-vars`、`no-template-curly-in-string`——后者能直接抓住 P1-1）。

### 阶段 3：P1 正确性与性能（1 天）

模板字符串修正（P1-1）→ 面板补 xlsx 选项并统一"全部导出"文案（P1-2）→ `getNotionHeaders` 不再改入参（P1-3）→ XLSX 改法：去掉 `'` 前缀与 `t="str"`，公式防护交给共享字符串，同时 `<t xml:space="preserve">`、`count` 修正、`sharedStrings` 用 `Map`，并**改写 X.9 断言为"值必须与输入逐字符相等"**（P1-4/5/6/7）→ 文件名清理（用 `Array.from` 截断 + 保留名 + 控制字符，两处合并成一个实现）（P1-8）→ 清除 `DEFAULT_OPTION` 污染、把 `encodingStatus` 纳入 schema 或改 README（P1-9/10）→ 退避去重、启用 `parseRetryAfterMs`、403/418/限流改为**停止整轮并保留进度**（P1-11/12）→ 移除 UA 伪装与失效的 fetch 兜底（或改为仅同站 `fetch`）（P1-13）→ 元数据补齐（`@noframes`、`@license`、真实 namespace/author、`/note/*` 匹配）与导出标记改为 `?dexport=1`（保留旧键兼容一个版本）（P1-14/15）→ 列表抽取限定在列表容器内（P1-16）→ 音乐 `介质` 移出 `国家/地区`（P1-17）→ 按钮渲染改 DOM API + 转义（P1-18）。

### 阶段 4：工程与发布卫生（0.5 天）

CI 触发分支改为 `push: [main, 'arena/**']` + `pull_request: [main]`；`package.json` 补元数据并接入 `test_e2e.mjs`；新增 `LICENSE`；删除 `notion_script.js` 与 `test_csv_baseline.mjs`（或修复并入）；`xlsx` 依赖换源；`.gitignore` 清理；**更正 `VERIFICATION_REPORT.md` §3.2 的错误结论**并按实际能力重写 `README.md` 的 3 处失实声明（格式预选、限流自动停止、encodingStatus in CSV）。

### 阶段 5：Backlog（按价值排序，非阻断）

1. **真实豆瓣 HTML 夹具库**：书/影/音/豆列/日记各存 1 套线上抓取快照，作为选择器失配的回归防线（现在只有 `tests/fixtures/notes/` 4 个日记夹具）；
2. 详情页并发度 2–3 + 抖动，把 1000 条约 60 min 的抓取压到 20 min（当前 `RATE_LIMIT_MS=2000` + 每条再 `sleep(2000)` 串联）；
3. 抓取过程"取消/暂停"按钮、失败清单二次重试入口；
4. 模态框 a11y（`role`/焦点/ESC/全选反选/记住上次字段选择）；
5. 迁移 IndexedDB；
6. GreasyFork / OpenUserJS 上架（`@version` 自动化、`@downloadURL`、中英文简介、截图），对齐 `DISTRIBUTION_PLAN.md`；
7. 考虑改用豆瓣官方 API / `subject` JSON 端点做补全，降低对 DOM 结构的脆弱依赖。

### 计划完成状态（截至 2026-12-14）

| 阶段 | 已完成 | 仍未动 |
|---|---|---|
| 阶段 0 | 全部（e2e 测试网 + 逐行评审）| — |
| 阶段 1 | P1-1…P1-15、P1-17、P1-18、P1-19、10 条红灯转绿（§7） | — |
| 阶段 2 | 模块拆到"每份逻辑只有一处实现"（`export-pure` / `xlsx-builder` / `note-parser` / `state` / `fetch-scheduler` / `dialog` / `list-scope`）；CI 加产物漂移与重复定义检查 | **反混淆 `\uXXXX`**（入口仍是转义中文，改动风险大、收益低，未做）；ESLint 未引入（只扩了 `node --check`） |
| 阶段 3 | **P1-16 列表容器限定**（本轮，§8.1–8.4） | 无（阶段 3 清单已清空） |
| 阶段 4 | CI 分支过滤、`package.json` 元数据与 12 套件接入、`LICENSE`、删 `notion_script.js` + `test_csv_baseline.mjs`、`VERIFICATION_REPORT.md` §3.2 更正、README 声明与测试计数对齐（§8.5） | `xlsx` 依赖换源（仍走 npm `xlsx@0.18.5`，SheetJS 官方已改自有 CDN）、`.gitignore` 未清理 |
| 阶段 5 | 2 并发抓取（本轮）、3 取消按钮（本轮）、4 模态框 a11y + 选择记忆（本轮） | 1 线上 HTML 夹具库（本轮新增的是**手工构造**的结构夹具，不是线上快照）、5 IndexedDB、6 上架、7 官方 API |

> 计数口径：本表只统计**已在代码里落地并有对应测试**的项；"部分做了"的一律进右栏。

---

## 6. 建议的优先级看板

| 优先级 | 内容 | 工作量 | 阻塞什么 |
|---|---|---|---|
| ~~P0~~ | ✅ 阶段 0（E2E 测试网 + 基础设施返工，5 通过 / 10 失败已入库） | 0.5 天 |
| ~~**P0**~~ | ✅ 阶段 1（6 个阻断问题 + 阶段 1 新发现 P1-4b，**20 条端到端断言全绿**） | 1 天 |
| **P1** | 阶段 2（结构去重）—— 阶段 1 已顺带完成大部分（见 7.3） | 1.5 天 | 后续所有需求的安全实现前提 |
| **P1** | 阶段 3（正确性/性能） | 1 天 | Excel 数据保真、大列表体验、风控合规 |
| **P2** | 阶段 4（工程卫生/文档） | 0.5 天 | `DISTRIBUTION_PLAN.md` 的公开上架 |
| — | 阶段 5（backlog） | 按需 | 长期可维护性 |

**合计约 4.5 人天可让仓库回到"发布可用 + CI 有实际约束力"的状态。**

> 建议顺序上坚持"先测试网、后止血、再重构"：阶段 0 若跳过，阶段 2 的结构重构几乎必然再次引入 P0 级的接线错误——过去 12 轮的经验已经证明了这一点。

---

## 7. 阶段 1 完成状态（2026-12-13）

### 7.1 结论

阶段 0 立起的 **10 条红灯（E2E.1、E2E.2、E2E.4、E2E.5、E2E.8、E2E.9、E2E.10、E2E.12、E2E.13、E2E.14）全部转绿**，
端到端从「7 场景 / 15 断言」扩展到「9 场景 / 20 断言」（阶段 1 期间断言编号有拆分与重排，
对照关系见 `STAGE0_VALIDATION.md` 附录 C.2），
`npm test` 现在是 **174 个单元/集成测试 + 20 条端到端断言，0 失败**。
CI 里 e2e 不再是 `continue-on-error` 的观测网，而是强制关卡；同时新增产物漂移检查。

修复过程中还发现了 **1 个阶段 0 漏掉的阻断级缺陷 P1-4b（下载的 .xlsx 根本打不开）**，
它暴露的不是代码问题，而是**测试方法问题**：旧断言把缺陷行为写成了预期行为。见 7.2。

| 套件 | 阶段 0 | 阶段 1 |
|---|---|---|
| test_export | 17 | 17 |
| test_simulation | 7 | 7 |
| test_notes | 33 | 33 |
| test_xlsx | 19 | **23** |
| test_integration | 12 | 12 |
| test_yaml_frontmatter | 13 | 13 |
| test_state | — | **24**（新） |
| test_export_pure | — | **30**（新） |
| test_filename | — | **15**（新） |
| **单元/联合计** | **101** | **174** |
| test_e2e（jsdom） | 15 断言（5 绿 / 10 红） | **20 断言（20 绿 / 0 红）** |

### 7.2 两处「改坏旧断言」的说明（最重要的自查）

改测试让它变绿是最危险的操作，因此这里单独记录，便于复核。两处都有产品侧的独立证据，
不是为了让 CI 通过而放松断言：

1. **`test_xlsx.mjs` X.9（P1-5）**
   旧断言：`=1+1` 读回来必须 `"'=1+1"`（以单引号开头）。
   这条断言在**保护缺陷**：XLSX 共享字符串单元格（`t="s"`）本身按文本处理，不会被求值为公式；
   前缀 `'` 只会被当成数据的一部分，把以 `-` 开头的书名 / 乐评名、ISBN 等真实数据写坏。
   新断言拆成三条，**覆盖面比原来更大**而不是更小：
   - X.9：值必须**逐字符等于输入**；
   - X.9b：直接解 ZIP 读 `sheet1.xml`，断言不再出现非法的 `t="str"`（无 `<f>` 的公式缓存值单元格）；
   - X.9c：首尾空格与换行必须保留（补 `xml:space="preserve"`）；
   - X.9d：`sst count` = 引用总数、`uniqueCount` = 去重条目数、`<si>` 数与 `uniqueCount` 一致。
   > 为什么必须直查 XML 而不只看 SheetJS 结果：SheetJS 会把 `t="str"` 宽松地读成字符串，
   > 缺陷在解析层被掩盖。测试网本身也要防「断言层级太浅」。

2. **`test_e2e.mjs` E2E.6 / 新增 E2E.20（P1-4b）**
   旧实现的 `buildXlsx()` 返回 `data:...;base64,xxx` 字符串，导出层 `new Blob([字符串])`，
   于是用户拿到的 `.xlsx` 是一段 base64 纯文本。旧 e2e 断言写成
   `expect(xlsxContent).toMatch(/^data:/)` 之类的形式（读 Blob 文本再 `split(',')[1]` 解码），
   **等于测试自己替产品把 bug 补好了**，所以 19 个测试全绿而真实文件打不开。
   现在：harness 改用 `blob.arrayBuffer()` 拿**原始字节**；E2E.6 直接喂字节给 SheetJS；
   E2E.20 断言 ZIP 魔数 `PK\x03\x04` + 产品自带 `validateXlsxZip()` + SheetJS 能重新打开。
   变异验证：把返回值改回 data URL 后重新构建，E2E.20 与 E2E.6 **同时变红**（两条独立防线），
   还原后全绿 —— 证明断言真的在守这条路。

### 7.3 缺陷状态总表

| 编号 | 内容 | 状态 | 落点 |
|---|---|---|---|
| P0-1 | 单选格式导出收尾 TypeError / 不清存档 | ✅ 已修 | `userscript-entry.js` `exportAll` + E2E.1/E2E.2 |
| P0-2 | 日记详情分支从未执行（正文全丢） | ✅ 已修 | `enrichItem` 按 `resolveItemMediaType` 分派 + E2E.8/E2E.9（E2E.7 文件切分原本即绿） |
| P0-3 | 混合媒介「类型」列为空 | ✅ 已修 | `media` 为唯一真源 + E2E.4/E2E.15/E2E.16（原红灯编号为 E2E.4 / E2E.14） |
| P0-4 | 原始信息列 `[object Object]` | ✅ 已修 | `toCellText()` + E2E.5 |
| P0-5 | 重试成功的条目被丢弃 | ✅ 已修 | `mergeItemsIntoState` / `fetchStatusRank` + E2E.10 |
| P0-6 | 一次 QuotaExceeded 中断整轮 | ✅ 已修 | 新增 `src/state.mjs` 三级降级 + E2E.12/E2E.13/E2E.14（E2E.11 为驱动器自检） / test_state |
| P0-7 | 根因：入口是回粘的 esbuild 产物（双实现漂移） | ✅ 结构性消除 | 入口 2745→2344 行，删 ~399 行重复实现，对话框与导出层共用同一 schema |
| P1-1 | 模板字符串里的字面 `\\u` 转义 | ✅ 已修 | — |
| P1-2 | 面板无 XLSX 选项（README 承诺落空） | ✅ 已修 | E2E.18 |
| P1-3 | `getNotionHeaders` 就地改入参 | ✅ 已修 | `Set` 拷贝 |
| P1-4 | XLSX `'` 前缀写坏数据 + 非法 `t="str"` | ✅ 已修 | `xlsx-builder.mjs` + X.9/X.9b |
| **P1-4b** | **下载的 .xlsx 是 base64 文本，打不开**（阶段 1 新发现） | ✅ 已修 | `buildXlsx` 返回 `Uint8Array` + E2E.20 / X.13 |
| P1-5 | X.9 断言在保护 bug | ✅ 已重写 | 见 7.2 |
| P1-6 | `sharedStrings.indexOf` O(n²) | ✅ 已修 | `Map` 查重，实测见 7.5 |
| P1-7 | `xml:space` 缺失 / `sst count` 语义错 / `<dimension ref>` 缺冒号（`A1L3`） | ✅ 已修 | X.9c / X.9d / X.9e |
| P1-8 | 文件名未清理（控制字符 / 保留名 / 代理对截断） | ✅ 已修 | `normalizeFileBaseName` / `buildNoteFileName` + test_filename |
| P1-9 | 面板按钮 `innerHTML` 拼接外部字符串 | ✅ 已修 | `renderRedownloadLinks` 改 DOM API |
| P1-10 | `encodingStatus` 只在 JSON 里 | ✅ 已修 | E2E.19 |
| P1-11 | 退避重复实现 / `parseRetryAfterMs` 未启用 | ✅ 已修 | `fetchWithRetry(url, attempt)` |
| P1-12 | 403/418/限流未熔断整轮 | ✅ 已修 | `blockedSignal` + 剩余条目保持 `pending` + 强制落盘 |
| P1-13 | UA 伪装 / 失效的 fetch 兜底 | ✅ 已移除 | 删除 `BROWSER_USER_AGENT`、`parseDoubanRating` 死代码 |
| P1-14/15 | 元数据与 `?dexport=1`（旧键兼容一版） | ✅ 已修 | E2E.17 |
| P1-16 | 列表抽取未限定在列表容器内 | ⏳ 待做（需线上真实 DOM 佐证，不宜凭夹具盲改选择器） | — |
| P1-17 | 音乐「介质」误并入「国家/地区」 | ✅ 已修 | — |
| P1-18 | 重下载链接渲染 | ✅ 已修 | — |
| P2-11 | `note-parser.mjs` 依赖全局 `Node` 常量 | ✅ 已修 | 模块内常量；`Node is not defined` 由 test_filename D.2 暴露 |
| P2 其余 | a11y / IndexedDB / 排序键文档等 | ⏳ 阶段 4+ | — |

### 7.4 新增的测试文件（阶段 1 顺带补的确定性单元测试）

阶段 0 的教训是「绿的测试没覆盖坏链路」，因此这三个文件全部**直接测 src 模块**、
不依赖 jsdom，可在毫秒级跑完，专门锁住阶段 1 改动的边界：

- `test_state.mjs`（24）：存档键 / 损坏存档读取 / **可注入字节容量上限**的 storage double 驱动三级降级 /
  「永不抛异常」契约 / checkpoint 节流。开发过程中它抓到 `minimal` 档比 `lite` 还大（409 B vs 403 B）
  ——降级梯子有一级是死的，属于修了个假梯子。
- `test_export_pure.mjs`（30）：媒介归一 / 单元格序列化 / 表头 schema / 存档合并 / 错误分类 / CSV 不变量。
  它抓到 `toCellText(0)` 返回 `'0'`（数字被字符串化）——原始类型必须直通。
- `test_filename.mjs`（15）：非法字符、Windows 保留名、结尾点/空格、
  **代理对安全截断**（`hasLoneSurrogate` 扫描，避免截出孤立代理项导致编码损坏）/
  导出层与解析层文件名同源。它抓到 `note-parser.mjs` 依赖全局 `Node`（P2-11）。

> 这三个文件此前**没有**接入 `npm test`，等于写了不跑；阶段 1 已把 `test_state` /
> `test_export_pure` / `test_filename` 并入 `test:unit`，并把 `test:e2e` 并入 `test`。

### 7.5 P1-6 / P1-4b 的性能实测（本机 Node v22，40 列 × 2000 行，值几乎全唯一 = 最坏情况）

阶段 0 报告里写的「2000 行 2.4 s，外推 10000 行 ≈60 s」是**低估**：当时用的是小列数、
且把两项开销混在一起估。这次把 O(n²) 查重和 base64 data URL 两项分开测，结论更难看：

| 实现组合 | 2000 行 × 40 列 | 4000 行 × 40 列 |
|---|---|---|
| `indexOf` 查重 + data URL（原实现，发布出去的那份） | **40.4 s** | **172 s（≈2.9 min）** |
| 只修查重（`Map` + data URL） | 1.42 s | — |
| 只修返回值（`indexOf` + 直接返回字节） | 18.3 s | — |
| 两项都修（现在的实现） | **0.15 s** | **0.39 s** |

即 **约 265×** 提速；其中 O(n²) 是随规模发散的杀手（2000→4000 行耗时 ×4.2），
base64 字符串拼接是常数级的大头（每字节一次 `binary += String.fromCharCode()`，
40 列 2000 行会产生 1700 万字符的字符串）。顺带一提，混合格式（多为重复值）时
`Map` 版本 2000×20 列只要 17 ms、5000×20 列 45 ms。

原始小口径对比（20 列、含重复值）：`indexOf` 2000 行 83 ms / 5000 行 465 ms，
`Map` 17 ms / 45 ms；单列全唯一 2000 行：24 ms → 2 ms。

### 7.6 仍未闭环的事项（诚实清单）

1. **P1-16 列表抽取容器限定**：~~未动~~ 已在阶段 3 实现（`src/list-scope.mjs` + E2E.24）。
   但要点仍然成立并保留在案：候选容器选择器是照夹具与公开页面结构写的，
   **没有用线上真实 DOM 快照校验过**。缓解手段是"识别失败即退回全页扫描"的兜底
   （宁可多带侧栏也不要一条都导不出），而不是"选择器已经准了"。线上验证仍属未完成项 2。
2. **真实浏览器 / 线上豆瓣验证**：全部结论来自 jsdom，二者不等价（`README.md` 与本文件均保留该口径）。
3. **真实电子表格软件打开验证**：需要人工用 Excel / Numbers / Google Sheets / WPS 各点一次。
4. `@match` 覆盖 `note.douban.com` 之后的实际匹配效果未在线上验证。
5. 阶段 2/3 的其余项：并发抓取、a11y 模态框、取消按钮已在阶段 3+5 落地（见第 8 节）；
   **IndexedDB 存档层**与 **`xlsx` 依赖换源**仍未动。

---

## 8. 阶段 3 + 阶段 5 完成状态（2026-12-14）

### 8.1 结论

本轮交付三块：**详情页并发抓取（含取消控制面）**、**列表容器限定（P1-16）**、
**三个模态框收敛到可访问实现（P2-14）**。

```
npm test   # 12 套件 / 269 通过 / 0 失败（exit 0）
           # 其中新增：test_scheduler 34 · test_dialog 37 · test_list_scope 17
           # 变更：test_state 24 → 31（新增 createSerializedTask 一节 G.1–G.7）
npm run build   # script.js 165.04 KB（阶段 1 为 152.17 KB）
node test_e2e   # 13 场景 / 25 断言 / 0 失败（新增 E2E.21–E2E.25）
```

| 套件 | 阶段 1 | 本轮 |
|---|---|---|
| test_export / test_simulation / test_notes | 17 / 7 / 33 | 不变 |
| test_xlsx / test_integration / test_yaml_frontmatter | 23 / 12 / 13 | 不变 |
| test_state | 24 | **31**（+G.1–G.7 串行化写入） |
| test_export_pure / test_filename | 30 / 15 | 不变 |
| test_scheduler | — | **34**（新） |
| test_dialog | — | **37**（新） |
| test_list_scope | — | **17**（新） |
| **单元/联合计** | **174** | **269** |
| test_e2e | 20 断言 | **25 断言 / 13 场景** |

### 8.2 并发抓取为什么是安全的（设计约束，不是"调大数字就完事"）

- `runPool` 的并发度**只重叠"等待响应"的时间**；请求的**发起**仍然排队通过同一个
  `createRateGate`（`RATE_LIMIT_MS = 2000` + `DETAIL_JITTER_RATIO` 抖动），
  因此豆瓣侧看到的请求频率与串行版一致，不会因为并发而更容易触发风控。
- 断点存档是"读—改—写"，并发直接写会**整档覆盖**（后写的那份丢掉别人刚抓完的条目）。
  因此新增 `createSerializedTask()`：任意时刻最多一个写任务在跑，期间新请求只保留最后一份
  （合并相邻重复写），并且 `run()` 的 Promise **必须等队列彻底清空才 resolve**。
  第二条是被 e2e 逼出来的：抓取结束时先 `await` 最后一次 checkpoint 再 `clearState()`，
  若 `run()` 只是把参数挂上队就返回，那次写会落在 `clearState()` **之后**，
  已清空的存档被复活 → 下次进页面误弹"恢复/重新开始"（E2E.2 / E2E.13 当时就是红的）。
- 熔断与用户取消都把未开始的条目留在 `pending`，并**保留存档**（`exportAll(..., {keepState:true})`），
  状态栏同时写明"已导出本轮完成的 N 条 / 下次可续抓 / 原因：用户停止"。
  旧版结尾无条件 `clearState()`，等于把"可以续抓"的承诺偷偷毁掉（P1-19）。
- 每条详情页请求仍然各自 `await` 存档写入，失败不中断导出（沿用阶段 1 的降级阶梯）。

### 8.3 本轮发现并修掉的产品缺陷（不只在测试里绕过）

| 发现位置 | 现象 | 根因 |
|---|---|---|
| `test_scheduler` D.14/D.15 | 限速闸门对**第二个及以后**的请求完全不生效，直接放行 | `createRateGate` 用 `nextAllowedAt === 0` 当"从未排队"的哨兵值，而时钟从 0 开始时 `0` 是合法时间戳 → 改为 `lastScheduledAt = null` + 显式布尔 |
| `test_state` G.2/G.3/G.4 | 无参调用 `run()` 时任务**根本不执行** | `createSerializedTask` 用 `trailing === null` 同时表达"没有待处理参数"和"参数就是 undefined/null" → 改为 `hasTrailing` 标志位 |
| `test_state` G.7 | 连续 `run()` 时前一个 resolve 早于队列清空 | 见 8.2 第二条；`run()` 统一返回 drain 链 |
| e2e D.8 / E2E.2 污染 | 面板会把"面板折叠状态"当成未完成的导出任务 | 偏好键与存档键共用 `STORAGE_PREFIX` → 新增 `PREF_PREFIX` / `getPreferenceKey()`，`listStateKeys()` 另加历史遗留键过滤 |
| e2e E2E.1 | 取消后「重新下载」区域被一起清空 | 清理函数动了不属于它的 UI 区域；`clearRunControls()` 改为只回收令牌/闸门/进度 |
| 真实浏览器行为 | `promptResumeOrRestart` 里 ESC/点遮罩/「先不导出」会**悄悄继续抓取** | 旧代码只判 `restart`；现在非 `resume` 一律返回并保留存档（E2E.23 守着） |

### 8.4 变异验证（证明新断言不是摆设）

每条断言都做一次"把被测行为改坏，看红灯落在哪"的反证（`script.js` 重新构建后跑 `node test_e2e.mjs`）：

| 变异 | 预期失败 | 实际失败 |
|---|---|---|
| M1 取消按钮不渲染 | E2E.21 / E2E.22 | **E2E.21 + E2E.22**（驱动器 25s 内看不到终止态，日志可见 8 条被全部抓完） |
| M2 `runPool` 结果吞掉 `cancelled` | E2E.22 | **E2E.22**（取消后存档被 `clearState()` 清空，键列表为空） |
| M3 退回整篇文档扫 `a[href*="/subject/"]` | E2E.24 | **E2E.24**（状态轨迹直接出现「最近：侧栏推荐书 A / 侧栏推荐书 B / 页脚广告位条目」） |
| M4 对话框缺 `aria-modal` | E2E.23 / E2E.25 | **E2E.23 + E2E.25**（探针找不到对话框） |
| M5 移除 ESC 关闭分支 | E2E.23 | **E2E.23**（ESC 后「恢复导出」按钮仍在文档里，等于按了没反应） |

变异体均已还原（`grep MUTANT src/*.js src/*.mjs` 为空后重建、复跑全绿）。

### 8.5 阶段 4（工程卫生）本轮一并处理

| 项 | 处理 | 复核方式 |
|---|---|---|
| CI 分支过滤 | 上一轮已改为 `push: [main, 'arena/*']` + `pull_request: [main]`；本轮用 `yaml` 依赖重新解析确认 | `node -e` 解析 `.github/workflows/ci.yml` |
| `package.json` 元数据 | 补 `name/version(2.1.0，与 `@version` 头一致)/description/license/author/repository/bugs/private` | `require('./package.json')` |
| 测试脚本接入 | `test:unit` 现含 12 个套件（补 `test_scheduler` / `test_dialog` / `test_list_scope`），另加 `test:scheduler` `test:dialog` `test:scope` 单跑入口；`test:quick` 改为只跑 3 个纯逻辑套件 | `npm test` 全绿 |
| `LICENSE` | README 早已声明 MIT 而仓库无 LICENSE 文件（P2-9），现补 MIT 全文，版权人取 `@author` = BrainEno | `head -3 LICENSE` |
| 冗余文件 | 删除 `notion_script.js`（旧版 v1.1.0 全量副本，1068 行，P2-7）与 `test_csv_baseline.mjs`（"复制生产函数再测副本"，P2-6） | `git rm` 后 `npm test` 仍全绿；两者均未被源码/CI 引用 |
| `VERIFICATION_REPORT.md` §3.2 | 原结论"`parseNoteDetail` 无接线错误"是**错的**，已改写为"调用点签名正确但生产链路不可达（P0-2）"并附证据 | 见该节 |
| README 失实声明 | 「格式预选/限流自动停止/encodingStatus」三处在阶段 1 已变成真话；本轮把测试计数（174→269、20→25 断言）与新增能力（并发、停止按钮、选择记忆）如实补上，并保留 jsdom ≠ 真机/线上豆瓣的口径 | 数字与 `npm test` 输出逐项对齐 |


### 8.6 仍未闭环（诚实清单，含本轮遗留）

1. **P1-19 的取消/熔断只在 jsdom 里验证过**，真实浏览器与线上豆瓣页面的实测仍缺（见 §7.6）；
   并发度 2 是保守值，未做线上速率实测。
2. `dialog.mjs` 的焦点归还（focus restore）在单测里覆盖，e2e 只断言了打开时的焦点位置；
   真实屏幕阅读器/Tab 顺序的人工验收未做。
3. 抓取控制面目前只有「停止本轮」，没有「暂停/继续」；`createCancellationToken` 已支持，UI 未接。
4. 选择记忆只写 `localStorage`，未做跨设备/`GM_setValue` 同步（`GM_getValue` 在部分环境不可用）。
5. IndexedDB 存档层、`xlsx` 依赖换源（见 §7.6）仍未动。
---

## 9. 阶段 4：导出格式实测矩阵 + Word（.docx）+ Markdown 打包（2026-12-14）

本轮目标（用户提出）：以"最终用户体验"为标准，核对**日记/日志导出**是否真能产出
Markdown、Word、Notion 等不同格式。做法是逐格式实测，而不是读代码点头。

### 9.1 审计结论：4 个真实缺陷（都已修复）

| # | 实测发现 | 证据 | 修复 |
|---|---|---|---|
| A-1 | **没有 Word 导出**。`EXPORT_FORMATS`（`src/export-builder.mjs:33`）只有 `all/spreadsheet/notion/obsidian/json/xlsx` | 跑 `createDownloads({formats:['all']})` 看返回键名：无 `docx` | 新增 `src/docx-builder.mjs`（649 行）与 `EXPORT_FORMATS.DOCX` |
| A-2 | **日记正文进不了表格类格式**。CSV/XLSX/Notion 的行构造器只读 `FIELD_SCHEMA`，日记的 `bodyMarkdown/tags/images/videos/embeddedLinks/publishedAt` 不在表里 → 导出的日记行只有标题+链接，正文整列缺失 | 用真实日记夹具走 `buildCsvRowsSync`，非空列只有 `title/mediaType/author/link/subjectId/fetchStatus` | `NOTE_FIELD_SCHEMA`（6 列）+ 表头/行构造器 `options.includeNoteFields` |
| A-3 | 字段对话框没有这些列，用户无从勾选（`collectFieldOptions()` 不带参数） | 读 `promptFieldSelection` 调用点 | 对话框接收 `selectedMedia` 追加日记列；`FIELD_PREF_VERSION`（`src/userscript-entry.js:123`）1→2，`createSelectionMemory` 读到 `schemaVersion` 不符就整份丢弃并提示"字段定义已更新，本次恢复默认选择"（`src/dialog.mjs:476`） —— 否则用户沿用旧勾选时 `selectedFields` 会把新列静默过滤掉 |
| A-4 | **Markdown 导出 = N 次 `a.click()`**，每次 `sleep(800)`：100 篇日记 ≈ 80 秒，Chrome 还会弹"该网站想要下载多个文件"并拦掉后面的 | 读 `src/userscript-entry.js` 的 obsidian 分支 | 多篇打成 **1 个 `.obsidian.zip`**（内含 `README.txt` 解压说明），单次下载 |

顺带清掉一处长期隐患：ZIP/CRC32 的字节级代码原先在 `xlsx-builder.mjs` 里内联一份，
现抽出 `src/zip-builder.mjs` 作为唯一实现，docx/xlsx/markdown 包共用。
理由见 §8.5 —— 这类代码"自己验自己"最危险。

### 9.2 各格式实测矩阵（本轮结束时的状态）

| 格式 | 日记正文 | 校验层次（诚实口径） |
|---|---|---|
| Markdown `.md` | ✅ YAML frontmatter + 正文 + 图片/视频/关联条目/标签 | jsdom E2E（场景 10）+ 断言 frontmatter 转义与标签引号 |
| Markdown 包 `.obsidian.zip` | ✅ 每篇一条目，单文件交付 | `parseZip` + 读回条目文本 + README 存在（E2E.7/8/9、I.5） |
| **Word `.docx`（新）** | ✅ 标题层级/粗斜体/删除线/列表/引用/代码块/超链接/图片链接/标签/统计 | **三层**：OPC 结构自校验 → 独立 XML 解析器（jsdom DOMParser）判良构 → **mammoth 真实读回**（E.1–E.10、F.1–F.4、I.2/I.9、E2E.26/27） |
| CSV / TSV | ✅ 新增 6 列（仅当导出含日记） | I.7 + E2E.29 + 场景 14 实际字节 |
| XLSX | ✅ 同上 | SheetJS 读回（E2E.5、XLSX.6–16）+ ZIP 层（Z.5.2） |
| Notion CSV | ✅ 双语列名 `正文 / Body`、`标签 / Tags` | E2E.28（表头 + 单元格正文） |
| Notion 页面导入 | ⚠️ 只到 CSV 交付；**没有**直接写 Notion 的 API 通路 | 见 §9.4 |
| JSON | ✅ 全字段（17 键） | 既有单测 |
| Google Drive 直传 | ❌ 仍无 | 见 §9.4 |

### 9.3 为"能打开"补的验证强度（不是新增功能，是防止假绿）

- `test_docx.mjs` 引入 **mammoth@1.8.0**（仅 devDependency，不进打包产物；
  它自己的公告 GHSA-rmjr-87wv-gf87 是"解析不可信 docx 时目录穿越"，本仓库只解析
  **自己生成**的包且不解压落盘 → 对本用法无影响）。
  mammoth 在写代码阶段抓到 2 个真缺陷：行首 `*`/`_` 被当强调起始导致正文被切碎、
  有序列表 `1)` 形式不被识别 —— 两者都不是断言写错。
- `xmlParseError()` 用浏览器同款 XML 解析器判断每个 XML 部件，避免"用自研正则
  验证自研转义"。`&` 不转义在纯字符串断言里看起来人畜无害，按 XML 规范却是非法
  实体引用，Word 会直接报"文档已损坏"。
- 变异验证（本轮 5 处，全部被抓住）：
  N1 docx 退化为 base64 字符串 → I.2/I.4/I.9；
  N2 `includeNoteFields` 恒为 false → I.7；
  N3 字段对话框不追加日记列 → E2E.28/29（2 失败）；
  N4 `buildMarkdownBundle` 恒返回 null → I.5；
  N5 URL 的 `&` 不转义 → B.6/C.6/F.1/F.2（4 条）。
- 规模（`git diff --numstat` 去掉 `script.js` 与 `package-lock.json`，两者都是生成物，不计入）：
  新增文件 1,813 行（`src/zip-builder.mjs` 319 + `src/docx-builder.mjs` 649 +
  `test_zip_builder.mjs` 260 + `test_docx.mjs` 585），改写 src +255/−203、
  改写 tests +318/−9、文档 +68。合计 **+2,454 行手写代码**。测试计数：`npm test` 全绿
  （ZIP 25、Word 50、导出纯逻辑 40、集成 22…），`test_e2e.mjs` 30/30。

### 9.4 明确不做（以及为什么）

1. **Google Drive / Notion API 直传**：会话里连了 `google_drive`/`notion` 连接器，
   但交付物是**浏览器端油猴脚本**，直传意味着把 OAuth 授权、token 刷新、
   跨域 CSP 全部塞进用户在豆瓣页面里跑的脚本 —— 复杂度与安全面都超过收益。
   现在的形态（Notion 专用 CSV + 说明）是可导入的最优交付；若要直传，应该做成
   服务端/CLI 步骤，而不是油猴脚本。`gdrive-export.md` 仍是文档，不是功能。
2. **图片二进制内嵌进 docx**：豆瓣 CDN 与页面 CSP 让脚本在 douban.com 源里
   fetch 不到图片，强行内嵌只会变成"必须新开标签页+用户手势"的伪功能。
   现在写**可点击的图片链接 + 图注**（`stats.imageLinks`），Word 里可一键打开。
3. **docx 页码/编号列表的 `numbering.xml`**：项目符号已实现，编号列表按 Word 默认
   渲染；补 `numbering.xml` 只影响"缩进悬挂"这类排版细节，代价是再多一个部件
   与一套 ID 生命周期，留待后续。

### 9.5 人工验收清单（本轮唯一没做到的验证层次）

自动化能证明"字节是合法 OPC/XML、独立解析器读得回来"，不能证明 Word/Notion 的
渲染观感。请按下面 4 步各点一次（约 3 分钟）：

1. **Word**：豆瓣日记页 → 面板勾「Word 文档 DOCX」→ 导出 → 用 Word/Pages 打开
   `豆瓣日记导出_*.docx`。应看到：文档标题 + 统计行、每篇之间分页、
   标题为一级/二级样式（导航窗格里能出现层级）、粗斜体/列表/引用/代码块正常、
   图片以可点击链接形式出现。**若报"文档已损坏"就是回归**，附文件来提 issue。
2. **Notion**：把 `豆瓣…_Notion.csv` 导入 Notion 数据库，确认
   `正文 / Body` 显示为 Text 属性且内容完整、`标签 / Tags` 可改成 Multi-select。
3. **Markdown 单包**：确认只发生**一次**下载（不再有多文件拦截弹窗），
   解压后 `README.txt` 与每篇 `.md` 就位，`.md` 直接丢进 Obsidian vault 能看正文。
4. **旧数据兼容**：升级脚本后第一次导出会提示"字段定义已更新，本次恢复默认选择"，
   这是**预期行为**（v1 存档没有新列，继续沿用会静默丢正文）；重新勾选一次即可。

仍未覆盖：真机 Word 与 Google Docs 的排版差异、Google Drive/Notion API 直传（§9.4）。

---

## 10. 阶段 5：广播（动态）导出 + ZIP 边界 + Blob 生命周期（2026-12-13）

本轮范围：PR #7 的三项收尾，以及"把广播导出真正做完"。
下面每条结论都对应本轮实际跑过的命令；没跑过的写在 §10.6，不混进"已验证"。

### 10.1 分层与新增模块

| 模块 | 职责 | 为什么单独一层 |
| --- | --- | --- |
| `src/broadcast-parser.mjs` | DOM → 可序列化统一条目；页面类型判定（BLOCKED / STRUCTURE_MISMATCH / EMPTY / OK） | 有 DOM 参与的逻辑必须能脱离浏览器测；"改版了"不该靠人肉打开页面发现 |
| `src/time-filter.mjs` | 时间范围筛选与早停证据判定（按北京时间日历日比较） | 时区/边界这类规则一旦散落到 UI 就会各处不一致 |
| `src/broadcast-flow.mjs` | 范围参数 URL 往返、页内去重、断点合并、导出集合筛选、进度文案 | 纯计算，E2E 只能间接覆盖，单测才能逐个验证边界 |
| `src/build-guard.mjs` | 判定 bundle 是否残留 ESM 语句 | 原先 `build.mjs` 与 CI 各有一份 `grep 'import \|from '`，且都误报 |

装配层（`src/userscript-entry.js`）只做接线：广播的翻页沿用既有的"每页一次导航 +
localStorage 断点存档"模型，复用 `loadState/saveState/visitedStarts/promptResumeOrRestart/
promptFieldSelection/exportAll/renderCancelButton`，**没有新增第二套并发或抓取系统**
（广播列表自带正文，不需要逐条补抓详情页）。

### 10.2 本轮发现并修掉的缺陷（R5-12 由 CI 抓出，其余由测试抓出）

| 编号 | 缺陷 | 怎么被抓到 | 修法 |
| --- | --- | --- | --- |
| R5-1 | `dedupeBroadcastPage()` 把 id 字符串传给接收对象的 `broadcastStateKey()`，所有条目同一个键 → 整页塌成 1 条 | E2E.43 期望 9 条实际 1 条 | 传条目对象；`test_broadcast_flow` B.2 专门锁这个契约 |
| R5-2 | `broadcastItemKey()` 同样的误传 | 新写的 B.2 断言（键与解析层一致） | 同上，两个入口一起收敛 |
| R5-3 | `toPersistedState()` 是白名单式，`state.broadcast`（筛选范围 + 每页证据）被静默丢掉 → 续抓时范围丢失、早停永远攒不够证据 | E2E.43 读不到 `state.broadcast` | `state.mjs` 放行该字段并按档位裁剪页证据（minimal 仍留 ≥2 页） |
| R5-4 | lite/minimal 档会剥离 `bodyMarkdown`，而广播正文**只存在于列表页**（无详情页可回补，原帖还可能被删）→ 降级一次就导出空白备份 | 补 `test_state` H.4/H.5/H.6 时暴露 | 广播正文改为截断保留（lite 4000 字 / minimal 300 字）并打 `bodyTruncated` 标记，绝不静默冒充全文 |
| R5-5 | 早停说明被"范围内没有条目"覆盖，用户分不清"筛没了"还是"漏抓了" | E2E.50 断言状态文案 | 停止原因随 `options.reason` 传入导出层，完成态也追加"说明："一行 |
| R5-6 | 交付完成态只写"导出完成"，看不出翻页是自然到底还是提前停止 | 同上 | `exportAll` 完成态在有 reason 时补 `说明：…` |
| R5-7 | **测试基础设施**：12 个套件共 323 处顶层 `test()` 漏 `await`，汇总先打印"全绿"，进程随后因未处理拒绝 exit 1，`&&` 链把之后的套件整批跳过（`test_docx` 长期没进 CI） | `npm run test:unit` 的退出码与输出套件数对不上 | 全部补 `await`；新增 `tools/check-test-await.mjs` 并接进 `npm run lint` 与 CI |
| R5-8 | `test_zip_builder` 里 `buildXlsx(rows, {sheetName})` 参数形状错误（真实签名是 `(rows, headers)`），因 R5-7 从未真正执行到 | R5-7 修好后立刻变红 | 改为传表头数组 |
| R5-9 | `build.mjs` / CI 的 ESM 判定用子串匹配，`const from = ...` 就报警 → "永远在叫的警报等于没有警报" | 加广播模块后每次构建都报红 | 判定收敛到 `src/build-guard.mjs`（看语法位置），CI 改跑 `tools/check-bundle-esm.mjs` |
| R5-10 | 混合导出时广播正文列与日记正文列同 id（`bodyMarkdown`），不去重会出现两个同名表头，Notion 自动改名成 "… (1)" | `test_broadcast_export` A.3 | `effectiveSchema()` 合并 + 按 id 去重 |
| R5-11 | 上游遗留：`src/note-parser.mjs` 里 `media: 'note'` 写了两遍（esbuild 每次构建告警） | 构建输出 | 删掉重复键 |

| R5-12 | **我自己改 CI 时写错了接线清单**：把 `zip-builder` / `docx-builder`（经 `export-builder` 间接进入）与 `build-guard`（构建期工具，不该进产物）列成"入口必须直接导入"，CI 11 秒报红 | CI 真跑了才暴露（本地当时只跑了 `npm run test:unit`，没模拟 CI 的 shell 步骤） | 新增 `tools/check-bundle-modules.mjs`：分两层检查"某文件必须直接导入哪些模块"+"每个模块的代表符号必须出现在产物里"，并接进 `npm run lint` 与 CI，替换掉原来那条 grep |

另有 PR #7 收尾两项已在前两个提交里落地（ZIP 的 DOS 时间非法、Blob URL 生命周期与格式优先级），
详见 `d762ac6` / `3012ca2` 与 §9。

### 10.3 时间筛选语义（`src/time-filter.mjs`，25 条单测）

- 比较基准是**北京时间的日历日**（`ms + 8h` 取 `YYYY-MM-DD`，固定偏移、无夏令时），
  不是对 UTC 字符串切前 10 位。踩点用例：`2025-01-01T00:00`（北京）= `2024-12-31T16:00Z`，
  切前缀会把它算成 2024 年 → 元旦凌晨的广播凭空掉出年份。
- 区间两端**闭合**；单边范围（只给起始或只给结束）合法；起止相同=单日也可用。
- 无效输入（`2023-02-31`、起始晚于结束）→ `ok:false` + 原因，且 `accepts()` **一律返回 true**：
  坏掉的筛选器不许吃掉数据，装配层则在发起任何请求前就停下来问用户。
- 无时间的广播默认排除，但计入 `counts.undated` 并在进度/交付提示里报数——
  "看不见"必须说成"看不见"，不能说成"没有"。
- 早停 `decideStopPaging()`：必须**连续 2 页**每条都有可解析时间且都严格早于起始日期，
  且这 2 页里没有无时间条目、没有抓取失败条目、不是空页；否则给出
  `newer-item-present` / `undated-item-present` / `failed-item-present` / `empty-page` /
  `not-enough-pages` / `no-lower-bound` 之一。停止时把证据一起打出来。

### 10.4 广播交付矩阵（`test_broadcast_export` 19 条 + E2E.42~54）

| 格式 | 广播内容去向 | 断言位置 |
| --- | --- | --- |
| 表格 CSV | 广播内容 / 动态类型 / 转播来源 / 关联条目 / 可见性 各占独立列 | B.1、B.2、E2E.44 |
| Notion CSV | 双语列名，`repost` 序列化成 `转播自 @某人 — 摘要 — 直链`（不是 JSON） | B.3、C.1、E2E.48 |
| Excel XLSX | SheetJS 读回来仍能取到正文与转发列 | B.4、E2E.48 |
| JSON 备份 | 完整结构：`repost`/`images`/`videos`/`embeddedLinks`/`subjectRef`/`stats`/`visibility` | B.5、E2E.48 |
| Obsidian Markdown | 每条一个 `broadcasts/<日期>-<标题>-<sid>.md`，YAML + 分节，多篇打成一个 zip | B.6~B.8、E2E.48 |
| Word DOCX | 广播时间线按 +08:00 自然月分组，不给每条插分页；mammoth 读得回正文 | B.9、B.10、E2E.48 |
| 模式隔离 | 纯书影音导出不出现广播列；广播+日记+书影音混合导出字段不错位 | A.2、B.11、E2E.54 |

### 10.5 变异检验（`node tools/mutation-check.mjs`，13 条，0 逃逸）

| 变异 | 改回去的缺陷 | 抓住它的断言 |
| --- | --- | --- |
| M1 | 去重键误传 id 字符串 | `test_broadcast_flow` B.1/B.2 |
| M2 | 筛选只在 UI 提示、没落到数据层 | B/E.1、E.2 |
| M3 | 只看一页就宣布到达时间下界 | `test_time_filter` D.2 |
| M4 | 用 UTC 前缀代替北京日历日 | C.3、C.4、C.9 |
| M5 | 取消登录墙识别 | `test_broadcast_parser` A.4 |
| M6 | 单元格塞整段 JSON | B.1、B.4、C.1 |
| M7 | 字段表不去重 | A.3 |
| M8 | Word 漏掉广播 | B.9 |
| M11 | `isBroadcastItem` 失效 | A.1、B.1、B.3 |
| M12 | lite 档剥掉广播正文 | `test_state` H.4/H.5/H.6 |
| M13 | 流程元数据不落盘 | `test_state` H.1/H.3 |
| M9 | 翻页不带时间范围 | `test_e2e` E2E.52 |
| M10 | 交付前不套筛选（装配层） | `test_e2e` E2E.49 |

工具会把源码改回缺陷版、跑对应套件、要求**预期的那条断言变红**，然后还原并重新构建；
每条变异目标片段要求在文件里唯一出现，否则拒绝执行（防止误改）。

### 10.6 本轮**没有**做到的验证（必须看这一节再用广播功能）

1. **没有真实豆瓣页面验证**。开发环境访问 `www.douban.com` / `m.douban.com` /
   `book.douban.com` 全部失败（代理不可达，`fetch_page` 连续 6 次失败后停止重试）。
   因此：
   - 桌面端 `/people/<user>/statuses` 的容器与条目选择器（`.stream-items`、
     `div.new-status.status-wrapper[data-sid]`、`.hd .lnk-people`、`.bd`、`.actions .created_at[title]`、
     `.subject-card`、`div.status-real-wrapper` 等）**来自多个开源实现的交叉印证**
     （pieck42/DoubanStatusBackup、harryhare、dontry42 等广播备份脚本，以及 RSSHub issue #12555
     记录的移动端字段），不是抓包快照。
   - `tests/fixtures/e2e/broadcast-*.html` 是**手工构造**的夹具，文件头注释已写明这一点。
   - 结论：解析层的字段语义、时间规则、去重/筛选/交付行为是被自动化证明的；
     **真实 DOM 是否长这样没有被证明**。首轮真机使用请把"未识别到广播列表结构 / 条数不符"
     当成需要回报的信号，而不是"账号没广播"。
2. 没做真实浏览器（Tampermonkey/Violentmonkey + Chrome/Firefox）安装与运行验证；
   E2E 跑在 jsdom 里，只证明产物在 DOM 环境中的行为。
3. 没做 Word / Notion / Excel / Obsidian 的导入观感验收（自动化只证明字节合法、
   独立解析器读得回）。
4. 广播的"分享自小组/话题"这类活动类型的完整枚举没拿到（`BROADCAST_ACTIVITY` 表覆盖
   已知的 说句话/发照片/推荐网页/转播/标记图书/电影/音乐/写日记/话题讨论 等，
   未知值原样保留并在 `activityKind` 里给 `other`，不会崩）。
5. 未实现"按广播详情 URL 二次抓取补全正文"（当前列表页正文即最终值）；
   若真机发现列表页正文被截断，需要在 `src/broadcast-parser.mjs` 之外加一层详情补抓。


---

## 11. 第 6 轮：一键全量备份 + 发布就绪（2026-12-13）

本轮的问题不是"少一个功能"，而是**产品形态不对**：要备份自己的豆瓣，得点 8 个按钮、
收 8 个文件、自己记住哪个文件是什么。那叫 8 个导出器，不叫备份工具。
所以本轮做了两件事：把主路径改成"一次点击 → 一个 zip → 一份清单"，以及把发布这件事做实
（版本号真源、变更说明、上架流程、可粘贴的平台文案）。

下面每条结论都对应本轮跑过的命令；没跑过的写在 §11.5，不混进"已验证"。

### 11.1 分层与新增模块

| 模块 | 职责 | 为什么单独一层 |
| --- | --- | --- |
| `src/backup-plan.mjs` | 任务表 / 任务 URL / 翻页游标 / 记账 / 终态判定 / 进度 / `MANIFEST.json` / 包内布局 / README | 编排逻辑一旦和 DOM、`location`、网络混在一起，就只能靠真浏览器验证；把这些抽出来才能逐条测边界 |

装配层（`src/userscript-entry.js`）只做接线：抓取复用 `fetchWithRetry`（限速闸门 + 退避 +
`Retry-After`），合并复用 `mergeItemsIntoState`，格式复用 `createDownloads`，打包复用 `createZip`，
详情页补抓复用 `enrichItemsWithScheduler`，取消与存档复用既有控制面。**没有新增第二套并发或存档系统**。

### 11.2 本轮发现并修掉的缺陷（每条都有对应断言，M14~M21 是变异证据）

| 编号 | 缺陷 | 怎么被抓到 | 修法 |
| --- | --- | --- | --- |
| R6-1 | **解析器写死全局 `document` / `location`**：`parseCurrentPageItems()` 与 `getRawNextPageHref()` 只能读当前页面。这意味着"在当前页里抓别的站点再解析"根本做不到——一键备份的技术前提被这层耦合堵死 | 写装配层时发现无参数可传 | 两个函数改成接受 `doc` / `baseUrl`（默认值不变，既有调用行为完全一致） |
| R6-2 | 备份包内路径套娃：`base/tables/base.csv` → 实际产出 `douban-backup-…/books/tables/douban-backup-…/books/books.csv` | 新写的 H.1 断言 | `backupEntriesFromDownloads` 改用导出器自己的 `fileName`（并消毒路径分隔符），缺名字才兜底 |
| R6-3 | **每页都失败、一条没抓到的类别被记成 `partial`**：清单写"部分完成"，用户以为包里有这一类的残料，实际什么都没有 | E2E.61（音乐站点故意不给夹具）第一次跑就变红 | `backupTaskOutcome()` 增加判定：`items === 0 && failedPages >= pages` → `failed`；有 1 条才算 partial |
| R6-4 | 分页链接可跨站点 / 跨用户跟随：页面里被污染的"下一页"会把备份带到别人的主页，把别人的条目当成你的 | E2E.57 请求数从 11 掉到 10 暴露（夹具的 next 指向 `people/test`），顺势确认这是真风险 | `nextBackupPage()` 加两道守卫：同源、同 `/people/<id>/`；不满足就停在本类别并把原因写进清单（E2E.65 / 单测 C.8、C.9） |
| R6-5 | **`MANIFEST.json` 声称的自身体积是假的**：清单要列出包内每个文件的大小，包括它自己，而它自己的大小取决于清单内容 | I.1 断言（声称 bytes 必须等于实测序列化长度） | `stabilizeManifestFiles()` 用不动点迭代：把上一轮实测长度填回去重算，直到稳定；不收敛则 `stable:false` 如实交回，绝不猜一个数 |
| R6-6 | **备份的字段对话框缺日记/广播列**：表头过滤是 `selectedFields.has(id)`，对话框里没有这个 id ⇒ 永远勾不上 ⇒ 正文列在真实流程里被静默吃掉，而单测（`selectedFields=null`）全绿 | E2E.59 第一次跑变红（广播 CSV 只有通用 24 列） | `collectFieldOptions("backup")` 补齐三类 schema，并按 id 合并标签为 `正文 / Body（日记/广播）`（不摆两个长得一样的复选框） |
| R6-7 | 撞登录墙后仍继续抓后面的类别：每一类都再撞一次墙，加深风控还把"部分备份"拖成整轮卡死 | E2E.62 断言熔断后的请求数 | 外层任务循环在 `abortAll` 时 `break`；已抓部分照常交付、存档保留 |
| R6-8 | **`state.backup` 不落盘**：`toPersistedState()` 是白名单式重组对象，没列出的字段写盘时凭空消失 → 续跑时"哪一类抓到第几页"全丢 | 新写的 `test_state` I.1（R5-3 同族缺陷，这轮提前堵住） | `toPersistedBackup()` 显式放行任务表；lite/minimal 仍**保留全部任务键**（少一个键等于告诉续跑逻辑"这类从没跑过"），只裁可重建的展示字段 |
| R6-9 | 五类内容混进一张表：书不会有"广播正文"，日记不会有"ISBN"，合表 = Notion 里几十列空值 | 设计阶段自审 + E2E.59 断言"书的表头不含广播列" | 按类别分目录、每类各出一套文件；字段对话框只弹一次（id 是共用词表），避免 8 次弹窗 |
| R6-10 | `@version` 与 `package.json` 各写一份、可以长期不一致：脚本管理器以为自己是最新的，而清单里的 `scriptVersion` 说的是另一个号 | 发布准备时发现没有单一真源 | `package.json` 为唯一真源，`build.mjs` 注入 `__DBX_VERSION__` 并在不一致时**直接构建失败** |
| R6-11 | **`listStateKeys()` 在真实浏览器里永远返回空数组**：它只认 `storage.keys()`，而 `localStorage` 没有这个方法（只有 `length` + `key(i)`）。单测注入的是 Map 型假对象，恰好有 `keys()` ⇒ 绿灯是假的，功能上线即失效 | 写面板的存档列表时，E2E.66 里 `probeHits` 全空；顺着查下去发现 `listStateKeys(localStorage)` 根本列不出东西 | 新增 `enumerateStorageKeys()`：先试 `keys()`，再退到 `length` + `key(i)`。用**与真实 localStorage 同形状**的 double 固化（`test_state` D.8 + 变异 M22） |
| R6-12 | 面板的「本地断点存档」区块被 `panelBody.innerHTML = ...` 整段覆盖：渲染顺序在赋值之前，节点刚建好就被冲掉 | 同一批 E2E.66 探针（修好 R6-11 后仍全空） | 调用挪到 `injectHomepageLinks()` 结尾；`node test_e2e.mjs` 必须跑真实 bundle 才测得出这类顺序问题 |

### 11.3 备份的判定契约（`src/backup-plan.mjs`，73 条单测）

- **终态唯一判定口** `backupTaskOutcome()`：`skipped` 优先 → 一页没跑 = `pending`（没开始不等于失败） →
  零条目且全页失败 = `failed` → 有失败页但有数据 = `partial` → 触到 120 页 / 3600 条上限 = `partial` →
  有数据跑完 = `done` → 跑完但零条目 = `failed`（空类别要显式承认）。
- **翻页停止规则**优先级：页数上限 → 条数上限 → 无 next（正常到底）→ 自指 → 已访问 → 跨站 → 跨用户 → 放行。
  自指与回访两道是死循环保护：豆瓣末页的 `a.next` 有时会指回当前页。
- **`incomplete` 有两个层次**且必须区分：任务级（有类别没跑完）与条目级（有条目内容读不到）。
  E2E.58 正是这个情形——8 个任务全 `done`，但广播夹具里刻意含一条已删除 / 不可见（`fetchStatus: failed`），
  清单仍报 `incomplete: true` 且 `totals.fetchFailed = 1`。把两层混成一个数字，用户就不知道该重跑还是该手工补。
- **硬上限不静默截断**：触顶时停在 `partial` 并把上限写进 `stoppedBy`，清单与 README 都能看见。
- **包内名字全部 ASCII 目录**（`books/ movies/ music/ notes/ broadcasts/`）：zip 里的非 ASCII 路径
  在部分解压工具与老版 Windows 上会乱码；文件名保留导出器原名，重名才加序号（`createZip` 对重名是抛错的）。

### 11.4 端到端覆盖（`test_e2e.mjs` E2E.57 ~ E2E.66，跑的是 `script.js` 产物本体）

| 场景 | 证明的事 |
| --- | --- |
| E2E.57 | 一次点击跑完 8 类、确实跨 3 个站点、共 11 次请求（不重复抓）、**只下载 1 个 zip**、全程不跳页 |
| E2E.58 | zip 内目录树正确；清单 `incomplete` 能区分任务级完整与条目级读不到；`byMedia` / `byDir` 与包内一致 |
| E2E.59 | 每类各出一套所选格式；书的表头不含广播列、广播表头含广播列；没选的格式不产文件 |
| E2E.60 | 清单文件数 == 包内条目数；每个 `bytes` == zip 实测 `uncompressedSize`；ZIP 结构自检 0 错 |
| E2E.61 | 音乐整站取不到：其余 6 类照常交付，音乐两类记为 `failed`，状态栏写"部分完成" |
| E2E.62 | 登录墙熔断：后续类别 0 请求，已抓部分交付，存档保留，清单写熔断原因 |
| E2E.63 | 断点续跑：已完成的类别不重抓、沿用存档里的页码记账、条目仍进包；「直接打包上次的结果」= 0 请求 1 文件 |
| E2E.64 | 范围对话框点取消：0 请求、0 文件、存档不动、不假装成功 |
| E2E.65 | 分页链接指向别的用户：停在该类别并写明原因，其余类别不受影响 |
| E2E.66 | 面板列出本地断点存档（类别 / 条数 / 待补抓 / 体积），坏存档单独报出，「清理」要二次确认，两份存档最终都被删掉，且全程 0 请求 |

### 11.5 未验证 / 未做（发布这件事的真实边界）

1. **脚本托管平台的上架没能由本环境完成**：`greasyfork.org`、`update.greasyfork.org`、`openuserjs.org`
   的出网全部返回 `000`（沙箱只放行 github.com / api.github.com / codeload / npm / pypi）。
   GreasyFork 本身也没有公开提交 API。因此本轮交付的是**发布就绪状态**：
   版本号单一真源与构建期一致性校验、`CHANGELOG.md`、`docs/PUBLISHING.md`（含可直接粘贴的中英文描述）。
2. **GitHub Release 附件上传不可用**：`gh release create ... asset` → `Post https://uploads.github.com/... EOF`。
   已创建的是 **draft** release（`gh api .../releases` 确认 `draft:true, tag_name:v2.2.0`，
   且 `gh api .../tags` 为空——草稿不生成标签，所以公开前不污染标签列表）。
   合并 PR 后点 Publish 或 `gh release edit v2.2.0 --draft=false --target main` 即可。
3. **豆瓣线上真实 DOM 仍未验证**：出网失败，备份与广播用的列表结构夹具是手工构造的
   （每个夹具头部都注明了这一点）。真机第一次跑请把"未识别到列表结构"当成需要回报的信号。
4. 真实脚本管理器里的安装 / 自动更新流程未执行；Notion / Excel / Word / Obsidian 的导入观感未执行
   （自动化只验证字节与独立解析器回读）。
5. 备份**不含**小组帖、同城活动、书架之外的豆列（豆列仍走自己的入口）；
   也不含他人的主页内容——翻页守卫正是为了保证这一点。

---

## 12. 第 7 轮：高度可定制化 + 保留默认（导出方案）（2026-12-13）

前六轮把"能不能备下来"解决了。本轮要解决的是另一个问题：**备份的口径由谁决定**。
v2.2 之前只有两种状态——全都要（默认），或者在两个确认框里逐条勾（自定义），
而勾完这一次就忘了：下次换台浏览器、或者三个月后再备一次，又得从头勾一遍。
本轮的需求是同时守住两头：

1. 用户**始终**能自己选导出内容与格式（这条不许被"便利性"磨掉）；
2. 完全不想配置的人，零操作就能拿到一个合理结果。

做法是把"选择"从一次性的对话框提升成**可保存的方案（Profile）**，
同时把确认框原样留着——方案不取代交互，只改变它的默认值。

### 12.1 分层与新增模块

| 模块 | 职责 | 为什么单独一层 |
| --- | --- | --- |
| `src/export-profile.mjs` | 方案数据模型：`normalizeProfile` / `profileFromRun` / `resolveRunPlan` / `describeProfile` / `isDefaultLike` / `createProfileStore`（读写 localStorage、上限、重名、导入导出） | 方案要进 CSV 列、进备份范围、进清单，任何一处判断不一致都会变成"产物和屏幕说的不一样"。集中成一个纯函数层才能逐条测边界 |
| `src/profile-ui.mjs` | 方案条 / 管理器 / 改列名 / 存为方案的 DOM 渲染与交互，依赖全部注入（`document`、`store`、schema 取值器、`downloadText`、`onNotice`） | 第 6 轮 R6-1 的教训：写死 `document` 的模块只能靠真浏览器验证。依赖注入后 jsdom 单测能直接跑，装配层不留第二份判断 |

装配层（`src/userscript-entry.js`）只做四件事：建 store 与 UI、在四个面板渲染点挂方案条、
把方案翻译成"这一轮怎么跑"（`autoSelectionFor`）、把方案名写进清单。
字段的语义、格式别名、时间判定一律复用既有模块（`export-pure` / `time-filter` / `backup-plan`），
**没有新增第二套字段表或时间解析**。

### 12.2 本轮发现并修掉的缺陷（每条都有对应断言，M25~M28 是变异证据）

| 编号 | 缺陷 | 怎么被抓到 | 修法 |
| --- | --- | --- | --- |
| R7-1 | **`null` 与 `[]` 混用**：方案里"字段不限"和"字段清空"如果是同一个值，误存一次就会导出一张零列的表 | 写 A.1 断言时逼出来的设计决定 | 统一约定：`null` = 不限，`[]` = 非法（`normalizeProfile` 直接拒绝）。语义在类型上就分得开 |
| R7-2 | **导入的方案能顶掉内置默认**：外部 JSON 里写 `id:"default"` 会覆盖本地那份，而 `normalizeProfile` 对 `default` 返回的是代码持有的 `builtin:true` 版本，用户之后既删不掉也恢复不回来 | F.3 / E.14 断言 + 变异 M25 | 导入时凡 `id === default` 一律重新发 id 并显式 `builtin = false`，同时留 `default-demoted` 说明 |
| R7-3 | **`enrich: 0` 被 `Boolean()` 读成 `true`**：方案明写"不补详情页"，实际仍对每个条目发一次请求——几百次多余请求，还更容易撞风控 | 单测 `enrich: 0` / `'false'` 断言（变异 M26） | `parseBoolFlag()`：只认显式的 `false / 'false' / 0 / '0'`，其余按默认值 |
| R7-4 | **schema 取值器抛错把方案条整行抹掉**：`fieldOptions()` 一旦抛异常，`renderBar` 中断，面板上那一行消失，用户看到的是"功能没了" | 人为让取值器抛错的测试（现 C 组） | 每个注入的取值器单独 `safeList()` 兜底；拿不到 schema 时方案条照常渲染，计划里字段集为空（**不臆造列**） |
| R7-5 | `{...42}` 之类的畸形输入被展开成"合法的全默认方案"，导入一个坏 JSON 于是静默多出一条空方案 | B.10 断言 | 非对象输入直接判 `not-object`，与"像方案但每条都无效"（`nothing`）分开报错 |
| R7-6 | 非 default 的存量 id 走 `else if` 链时漏发新 id，导致 `id` 被清成空串，之后永远存不回去 | F.3 断言 | 两条分支都重新发 id，`takenIds` 同时覆盖本地与本轮已导入的 |
| R7-7 | 默认方案的摘要写成"全部字段 · 全部格式"却没有名字，和"某个定制方案恰好也没裁任何东西"长得一样 | D.1 断言 | `describeProfile` 对内置默认加 `内置默认 · ` 前缀，`isDefaultLike()` 供配色与"要不要提示"复用 |
| R7-8 | 方案存储键若放在 `douban_media_export_state:*` 前缀下，**面板的"本地断点存档"会把方案列表当成未完成的存档列出来**，并可能被"一键清理"删掉 | 接第 6 轮存档面板时对照 `listStateKeys()` 的前缀过滤 | 方案与"直接导出"开关都放 `douban_media_export_pref:*`；E2E.66 的断言里额外钉了一条"偏好键不能被当成存档列出来" |
| R7-9 | `promptText()` 返回 Promise，同步读 `.value` 永远是 `undefined` ⇒ 方案改名的提示静默不出现 | 写改名测试时第一次跑就发现 notice 为空 | 所有对话框助手统一按 Promise 处理，`profile-ui` 内部封装 `promptText` 并在 `.then` 里落地 |
| R7-10 | 方案条被面板后续 `innerHTML` 赋值冲掉（与第 6 轮 R6-12 同一族）：四个渲染点里只要有一处在赋值前挂条，那一类页面就没有方案入口 | `node test_e2e.mjs`（E2E.67）——纯函数单测完全看不见 | `renderProfileBar(panelBody)` 固定放在每个 `innerHTML` / `renderArchiveSection()` **之后**，并在 bundle 接线检查里钉住 DOM id |

### 12.3 两条路径的契约（本轮最重要的一致性）

| 场景 | `按方案直接导出` 未勾（默认） | 勾上 |
| --- | --- | --- |
| 单类导出 | 字段框 + 格式框照旧出现，勾选项预置为方案值，提示条写明"已按方案预置 N 列 / 这里改动只影响本次" | 两个框都不出现，产物 = 方案的字段 × 格式 |
| 一键备份 | 选范围框出现，类别与"补抓详情页"预置为方案值 | 范围框、字段框、格式框都不出现，时间范围也来自方案 |
| 面板选了具体格式（如"只导出 Notion CSV"） | **面板优先于方案**：那是这一次的确切意图 | 同左 |
| 方案里的 id 在新版本被删 | 剔除 + 提示，其余继续 | 剔除 + 状态条说明，全被剔完则回退"全部"（宁可多导，不静默少导） |
| 自定义列名 | 生效 | 生效（列名属于方案，与是否跳过确认无关） |

摘要行必须能让人在不打开管理器的情况下预测产物：`2/35 字段 · Notion CSV · 2024 年 · 不补详情页｜点导出后仍会弹确认`。
方案偏离默认时摘要变色，"我在用一个非默认口径"这件事不该靠记忆维护。

### 12.4 验证（本轮跑过的命令）

- `node test_export_profile.mjs` → 61 通过 / 0 失败；`node test_profile_ui.mjs` → 21 通过 / 0 失败；
  `node test_export_pure.mjs` → 44 通过（含本轮新增列名 H.1~H.4）。
- `node test_e2e.mjs` → 69 通过 / 0 失败。本轮新增四条**必须跑真实 bundle**的场景：
  E2E.67 日记页面板里方案条确实在（守 R6-12 / R7-10 那一族渲染顺序问题）、
  E2E.68 勾了直接导出后驱动器 `clicked` 全空（一次按钮都没点）却拿到了方案指定的那一份 CSV 且表头是自定义列名、
  E2E.69 没勾时格式框仍出现且预置值来自方案、
  E2E.70 个人主页面板里方案条与「本地断点存档」「一键全量备份」两个区块共存——
  主页那条路径在方案条之后还有一次整段区块渲染，只有真实 bundle 测得出谁盖掉了谁。
- `npm test` → exit 0，21 个单元套件 667 条 + E2E 69 条 = 736 条断言，0 失败；`npm run lint` → exit 0
  （`lint-src` 23 文件 / `check-test-await` 22 套件 729 处顶层 `test()` 全部合规 /
  `check-bundle-esm` 383.69 KB 无残留 / `check-bundle-modules` 18 项接线声明 + 17 项产物符号）。
- `npm run build` → `script.js` 383.69 KB / 392,903 字节，`sha256` 头 `6dbe761995b61e98`。
- `node tools/mutation-check.mjs`（全量）→ **28 条变异：28 抓住 / 0 逃逸**
  （21 条 `--fast` + 7 条需重新构建跑真实 bundle）；本轮新增 M25 内置默认顶替、M26 enrich 布尔误读、
  M27 列名不落地、M28 装配层断线，且 M28 与 `--fast` 全组在最后一版源码上**复跑过一遍**。
- `node tools/check-bundle-modules.mjs` → 接线声明新增 `export-profile` / `profile-ui` 两个直接依赖，
  产物符号核对新增 `resolveRunPlan` / `createProfileUi`，并钉住三个方案条 DOM id。

### 12.5 仍未验证（不写进"已验证"）

1. 真机豆瓣页面上方案条与既有面板区块的视觉排布（本环境访问不了 douban.com）。
2. 把方案 JSON 拷到另一台浏览器导入后的实际观感；跨版本 schema 演进目前只有 `version` 不符时
   "受限项回退不限、名字与列名保留"这一条策略（B.5），真正的迁移脚本还没写。
3. 20 套方案在 localStorage 配额紧张时的表现：已有"写盘失败则内存缓存不许改"（E.8）与
   可读的失败原因，但没有逐键配额预算。
