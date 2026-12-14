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
| P1-7 | `xlsx-builder.mjs:383-389` | `<t>` 缺 `xml:space="preserve"`；`sst count` 写成 uniqueCount（应为字符串单元格总引用数）→ 规范偏差，Excel 对首尾空格行为不确定 |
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

---

## 6. 建议的优先级看板

| 优先级 | 内容 | 工作量 | 阻塞什么 |
|---|---|---|---|
| ~~P0~~ | ✅ 阶段 0（E2E 测试网 + 基础设施返工，5 通过 / 10 失败已入库） | 0.5 天 |
| **P0** | 阶段 1（6 个阻断问题修复） | 1 天 | 日记导出、格式预选、大列表导出 —— **当前发布即坏** |
| **P1** | 阶段 2（结构去重） | 1.5 天 | 后续所有需求的安全实现前提 |
| **P1** | 阶段 3（正确性/性能） | 1 天 | Excel 数据保真、大列表体验、风控合规 |
| **P2** | 阶段 4（工程卫生/文档） | 0.5 天 | `DISTRIBUTION_PLAN.md` 的公开上架 |
| — | 阶段 5（backlog） | 按需 | 长期可维护性 |

**合计约 4.5 人天可让仓库回到"发布可用 + CI 有实际约束力"的状态。**

> 建议顺序上坚持"先测试网、后止血、再重构"：阶段 0 若跳过，阶段 2 的结构重构几乎必然再次引入 P0 级的接线错误——过去 12 轮的经验已经证明了这一点。
