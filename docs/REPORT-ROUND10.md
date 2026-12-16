# 第 10 轮验收报告 · 收藏状态可选、谨慎去重、诊断包隐私

日期：2026-12-13 · 分支：`arena/06123267-douban-books-movies-music-expo`
产物：`script.js` / `script.user.js` 535.86 KB（`@version` 2.4.0）
测试：**29 套件 893 项 + 端到端 86 项，全部通过，0 失败**

> **先把没做到的部分说清楚**（细节见 §6）：
> 1. 本轮所有端到端断言跑在**合成夹具**上。`tests/fixtures/PROVENANCE.json` 逐个登记：
>    合成 40 份、真实抓包 **0 份**。所以「893 + 86 全绿」只证明解析层与装配层自洽，
>    **不证明豆瓣线上页面就是这样排的**。`docs/REAL_PAGE_CHECKLIST.md` 的 120 行结论
>    一律是「未验证」，我没有把任何一行改成「已验证」。
> 2. 验收口径要的是**线上 Notion 的真实行数**。本沙箱到 `douban.com` 没有出网，
>    且接入的 Notion 集成仍看不到你工作区里的「豆瓣备份」五个库
>    （`search(filter=database, query=豆瓣)` 只返回 `Bottom Think`，直接按 id 取库是 404）。
>    把库分享给集成之前，线上复验做不了。
> 3. `/do`（在读 / 在看 / 在听）这条路径的存在性依据是**公开资料**（豆瓣列表页
>    `wish / do / collect` 三档，多个同类开源抓取器一致），不是我抓到你账号的真实页面。
>    真机一跑如果发现某类媒体没有 `/do`，脚本会如实报 `failed` 并写原因，不会静默当成"你没标东西"。

---

## 1. §一 收藏状态终于可选了：抓取前 + 交付时各一次

### 1.1 唯一真源：`src/collection-status.mjs`（新增）

三档状态在**抓取层**是 URL 路径，在**数据层**是内部枚举，在**交付层**是中文标签：

| 内部枚举 | 豆瓣路径 | 书籍 | 电影 | 音乐 |
| --- | --- | --- | --- | --- |
| `wish` | `/people/<uid>/wish` | 想读 | 想看 | 想听 |
| `do` | `/people/<uid>/do` | 在读 | 在看 | 在听 |
| `collect` | `/people/<uid>/collect` | 读过 | 看过 | 听过 |

- 历史写法（`reading / watching / to-read / finished / 已标记 / 正在读`…）只用于**读入兼容**，
  不再作为写出值；`normalizeCollectionStatus()` 认不出的输入返回 `known:false`，
  由上层如实报告，**绝不默认成"已完成"或"未知"**（`test_collection_status.mjs` 40 项）。
- 中间档以前是**根本不存在**的：备份任务表 8 项、状态词表两档、存档类别名直接写内部说法
  （`书籍 · 已标记`、`电影 · do`）。现在任务表 11 项、类别名 `书籍 · 读过 / 书籍 · 在读`。

### 1.2 抓取前过滤：没勾的那一档一个请求都不发

`BACKUP_TASKS` 从 8 项扩到 **11 项**，顺序即执行顺序，每档独立翻页、独立记账、独立失败隔离：

```
book-wish book-do book-collect movie-wish movie-do movie-collect
music-wish music-do music-collect notes broadcasts
```

范围对话框按媒体分组给出状态勾选（组内 全选 / 全不选 / 反选），
**一个都不勾时「开始备份」按钮点不动**并写明原因（`src/dialog.mjs` 新增 `validate` 提交前校验，`test_dialog.mjs` 53 项）。

这一条是"抓完再筛"还是"根本不抓"的分水岭，所以端到端钉的是**请求列表**：

- `E2E.80`：取消「在」档 → `requests` 里**没有任何** `/do?` URL，清单里也没有该任务行。
- `E2E.81`：只勾「书籍 · 想读」→ 电影 / 音乐 / 日记 / 广播零请求，只发了 `book.wish`。
- `E2E.82`：一个都不勾 → 拦住、说清原因、零请求、不清既有存档。

### 1.3 交付时再筛：只影响这一次的文件

备份链路与单类别链路在交付前都会问一次「要导出哪些收藏状态」（默认全勾）。
筛选只作用于**交付副本**：`filterItemsByCollectionStatus()` / `applyStatusFilterToGroups()`
返回的是新数组、新 Map，`state.items` 与断点存档键一个字节都不改。

- `E2E.83`：交付只留 想读+读过 → 不重抓（详情页请求数不变）、存档键与内容逐条相同，
  并且**逐产物核对**：表格 CSV、JSON、XLSX 内层 XML、Notion 交付物、Obsidian Markdown
  里都不许残留被筛掉的状态（本轮连内层 zip 都解开来查，之前只对了四种）。
- `E2E.87`：**单类别导出**这条独立链路同样要过筛选——这是自查时补的用例，
  补上它才发现那条路上藏着一个会让整次导出报"运行失败"的崩溃（见 §5b 第 4 条）。
- `E2E.86`：`MANIFEST.json` 新增 `statusFilter {fetch, export, stats}`，README.txt 同时写出
  「抓取时选择…」「交付时再筛…」「不会改动本地存档」——导出说明能自证。

### 1.4 「这一档我本来就没标东西」不等于抓取失败

以前空列表页与解析失败都塌成 `items: 0`，再被判成 `failed`。现在解析层区分两种空：

- `PARSE_STATUS.EMPTY` + `classifyEmptySubjectList()` 确认页面结构正常（有列表容器 / 有空提示）
  → 任务写 `emptyConfirmed: true` → 状态 **`done` / 0 条**，README 补一句
  「该收藏状态下没有条目（不是抓取失败）」；
- 结构认不出来 → `STRUCTURE_MISMATCH` → 照旧 **`failed` + 原因**（豆瓣改版绝不能被说成"你就是没数据"）。

`test_backup_plan.mjs` D.6 / D.7 分别钉这两支；`E2E.84`（0 条照常完成、不影响其它档）
与 `E2E.85`（一档抓失败、其它档数据不丢且清单承认不完整）在浏览器层再跑一遍。

---

## 2. §二 谨慎去重：字段分三类，规则完全不同

`src/dedupe.mjs` 不再"同标题就并、并完留最新的"。字段按**谁有权改它**分三类：

| 类别 | 字段（节选） | 自动合并时的规则 |
| --- | --- | --- |
| 用户数据 `USER_DATA_FIELDS` | `myRating / comment / markedAt / tags / labels / privateNote / status / statusHistory` | **永不自动覆盖**；两侧都有值且不同 → 进冲突表待人工裁定 |
| 身份 / 版本 `IDENTITY_FIELDS` | `subjectId / title / originalTitle / isbn / publisherOrStudio / binding / edition / year / medium / discCount` | 只**填空**，不覆盖；打架 → 保留旧值 + 报警 |
| 描述性元数据 `DESCRIPTIVE_FIELDS` | `creators / author / director / writers / casts / artist / summary / cover …` | 允许被**更可信的一次抓取**修正（`metadataTrust()`：`completed` > `skipped` > `failed/pending`，同级看更新时间）；每次改写都进可审计的变更表 |

硬闸与判据：

- `canMergeById(a, b)`：**两侧 subjectId 不同 → 直接拒绝合并，两条都留**（`§二-2 / §二-4`）。
  `subjectIdFromLink()` 只认 `/subject|movie|music|book/(\d{5,})`，
  上一版的"尾部数字兜底"会误吞 `/topic/…` 链接，已经删掉且**不许再加回来**。
- 缺 ID 的条目只作可疑候选、默认保留，**绝不按标题删**（`§二-3`）。
- `versionKey()` / `versionConflict()` 用媒体各自的版本字段判"是不是同一个东西"：
  书籍看 ISBN / 出版社 / 装帧 / 版次，影视看原始片名 / 年份 / 国家，音乐看艺人 / 介质 / 唱片数（`§二-5`）。
- 同一作品出现多个收藏状态：**终态胜出，但两侧状态都进 `statusHistory`**（`§二-8`），
  于是"先标想读后标读过"是可见的历史，不是被抹掉的一次。
- 认不出的状态词不换算、不默认，只记 `status-unknown`（`§二-9`）。
- 整批重跑两次不产生新记录、计数一致（`§二-10`，幂等）。

报告落在 zip 的 `reports/dedupe-report.md`，写清「同 ID 合并 N 次 / 待人工裁定 M 条 / 状态越界 K 条」，
被合并的 subjectId 可逐条回溯（`E2E.63` 断言）。任务书要求的 10 个用例全部有对应单测（`test_dedupe.mjs` 20 → **33** 项）。

---

## 3. §三 诊断包的隐私层与「哪些结论还没有真机证据」

### 3.1 `src/diagnostic-privacy.mjs`（新增，14 项单测）

排错要真实 DOM，但真实 DOM 里全是隐私。所以诊断包在**入包前**改写：

- 恒定脱敏（不给开关）：`dbcl2` / `bid` / `ck` / `Cookie` / `Authorization` / `Bearer`、
  手机号、邮箱、我的评分与短评、含用户昵称的 localStorage 键 → `redactSensitive()`，
  并按类型计数（`credential / phone / email / my-rating / my-rating-stars / my-comment / state-key`）；
- **日记与广播正文默认移除**，要保留必须在当场弹窗里勾选（`{includePersonalBodies}`），
  弹窗取消则整个包不生成；
- 包内自带披露文件 `buildDiagnosticDisclosure()`：写清"不含 Cookie / 不含正文 / 脚本没有上传任何东西"，
  以及 `summary.privacy` 隐私账（`buildPrivacyStamp()` v1：样本数、上限、截断数、归档内容口径）；
- 单测专门验"不该出现的字符串一个字节都不能出现"（先做键名级精确替换，再做通用模式，
  避免 `dbcl2` 混在真实 `var _cooki…` 文本里漏掉、也避免 `secrettoken` 这种误伤）。

`tools/check-bundle-modules.mjs` 把 `buildDiagnosticDisclosure` 列为**必须接线的产物符号**——
以后谁改了模块却没在脚本里挂上，构建检查直接红。

### 3.2 `docs/REAL_PAGE_CHECKLIST.md`（新增，由 `npm run docs:checklist` 生成）

3×3 状态 × URL、逐媒体字段、交付端逐项，共 **120 行**，结论栏一律「未验证」。
生成器从字段表与状态模型取真源（夹具来源计数、断言总数都是数出来的，不是写死的），
所以清单不会变成一份"永远写着已验证"的假文档。`--check` 模式已进 `npm run lint` 链路。

---

## 4. §四 Notion：状态词补齐三档

- `src/notion-schema.mjs` 的 `STATUS_VOCABULARY` 改由状态模型生成（以前是硬写的两档，
  所以「在看 / 在听」根本进不了 Notion 属性值）。
- 书籍 / 电影 / 音乐三个库各新增「在读 / 在看 / 在听」筛选视图；技术列仍只进「同步排错」视图。
- `docs/NOTION_SCHEMA.md` 已随本轮重生成，`npm run test:notion` 的漂移检查通过。
- **线上未验**：五个库还没共享给集成，本轮没有改动任何 Notion 数据。

---

## 5. 本轮改动清单

| 文件 | 改了什么 |
| --- | --- |
| `src/collection-status.mjs` | **新增**：状态三档的唯一真源（枚举 ↔ 中文 ↔ 路径 ↔ 历史别名） |
| `src/diagnostic-privacy.mjs` | **新增**：诊断包入包前脱敏 + 披露 + 隐私账 |
| `src/backup-plan.mjs` | 任务表 8 → 11；`backupIncludeFromStatuses` / `backupTasksByMedia` / `emptyConfirmed` / `statusLabel`；README 尾巴文案 |
| `src/userscript-entry.js` | 状态分组对话框与必填校验、`classifyEmptySubjectList`、交付前状态筛选、诊断包同意弹窗、类别中文命名 |
| `src/dedupe.mjs` | 字段三分类、`canMergeById`、`versionKey` / `versionConflict`、`metadataTrust`、`statusHistory` |
| `src/dialog.mjs` | `validate` 提交前校验（拦住"一个都没勾"并说明原因） |
| `src/notion-schema.mjs` | 三档状态词表 + 在读/在看/在听视图 |
| `tools/gen-real-page-checklist.mjs` | **新增**：真机复验清单生成器 |
| `tools/check-bundle-modules.mjs` | 新增接线声明与产物符号 |
| `test_collection_status.mjs` / `test_diagnostic_privacy.mjs` | **新增**：40 / 14 项 |
| `test_dedupe.mjs` `test_backup_plan.mjs` `test_dialog.mjs` `test_e2e.mjs` | §二 10 个用例、11 任务向量、必填校验、§一 的 8 个新场景（E2E.80–87）、存档往返 R.1~R.6 |
| `tests/fixtures/e2e/backup-{book,movie,music}-do.html` | **新增** `/do` 列表页夹具（含零条目页） |
| `tests/fixtures/PROVENANCE.json` | **新增**：40 份夹具逐个登记来源，真实抓包 0 份 |
| `README.md` `CHANGELOG.md` `docs/NOTION_SCHEMA.md` | 三档状态、两处筛选、隐私口径全部对齐；旧的两档说法已清掉 |

---

## 5b. 自查补修（同轮内，逐条对着代码复核后抓出来的谎报）

写完报告我按"这套东西交出去会不会骗人"重新过了一遍代码，抓到 6 处，全部修掉：

| # | 问题 | 为什么会漏 | 修法 |
| --- | --- | --- | --- |
| 1 | **`MANIFEST.incomplete` 谎报完整备份**：判据只看 `failed/partial/skipped`，撞上登录墙或中途停止时后面的档停在 `pending`，清单仍写"没有未完成的环节" | 单测与 E2E 都是拿"失败"当样本，没有一样本叫"没轮到" | 判据改为"有没有任务行不是 `done`"；补 R.6 钉住六种状态的判定矩阵 |
| 2 | **存档往返丢 `emptyConfirmed`**：任务表合并逻辑内联在油猴脚本里，跨页面续跑会把"这一档本来就是空的"重判成抓取失败 | 内联代码没有单测入口 | 抽成 `restoreBackupTasks()` 纯函数 + R.1~R.5（含 v2.3 老存档补齐、记账保留、脏计数收敛） |
| 3 | **续跑会继承存档里的 URL**：running 任务直接拿 `task.url` 再发一次，若存档来自别的账号或旧模板就会跨账号抓 | 只在真机改版/换号时触发 | 只继承"同站点同路径"的 URL，否则按当前定义重建（R.3） |
| 4 | **单类别导出会整次报"运行失败"**：`describeStatusFilter` 只认清单戳记的 `{codes,labels}` 形状，装配层传的是当场勾选的 `['wish','collect']` 数组 → `Cannot read properties of undefined (reading 'length')` | **这条路径此前零测试覆盖**，报告里"备份链路与单类别链路都有"当时只是代码事实、不是测过的事实 | 函数改为两种形状都接住 + 空选择/全选文案区分；新增 `E2E.87` 端到端钉住；H.9 单测钉形状 |
| 5 | **「直接打包上次的结果」自称三档都抓过** | repack 走的是 `statusesOfAll()` 占位 | repack 的 `fetch` 按存档里真正 `done` 的档推导，清单新增 `repackOnly`，README 改写「本轮没有抓取 / 存档里的收藏状态」 |
| 6 | **`backupIncludeFromStatuses` 被 import 却没被调用**（tree-shake 掉），"默认全选"存在第二套写法 | 接线检查一个模块只查一个符号 | 检查升级为多符号；`defaultBackupInclude()` 改为复用推导，去掉重复 |

顺带：单类别导出的完成提示现在同时给出「本次交付条目数 / 按收藏状态筛掉几条 / 原始条目数 / 其中几条抓取失败」——
以前只报存档条数，筛过之后那个数字是偏大的；`日记 · 日记` 这类内部拼法也一并清掉。

这一轮的教训写进了 `AGENTS.md`：**"代码里有"和"测过"是两件事**。报告里我先前那句
"备份链路与单类别链路都有"就是只核了前者。


## 6. 没做到 / 下一轮该做

1. **真机证据仍为零**。`skills/douban-live-evidence/`（第 9 轮）+ `tools/verify-evidence.mjs`
   就是为这一步准备的：你在本机跑一次、把 evidence 目录交回来，裁判工具会区分
   FAIL（证据不成立）与 WARN（证据成立但暴露产品缺陷）。本轮**不做线上验收**。
2. **Notion 分享**：把「豆瓣备份」五个库 connect 给集成，才能核对
   基线 1,810 行（书籍 337 / 电影 916 / 音乐 544 / 日记 13）在三档状态补齐后的行数变化。
3. **`/do` 的媒体差异**：豆瓣音乐 / 电影的「在」档在部分账号上是隐藏的。
   真机若发现某类没有 `/do`，应把它从该媒体的任务表里**如实移除**（写 reason），
   而不是让它每轮都红一次。
4. **状态筛选与方案的联动**：导出方案（Profiles）目前固化类别 / 时间范围 / 是否补详情，
   还没固化「勾选哪几档状态」。这是本轮的自然下一步，但它会改变方案的存储结构，
   需要一次带迁移的改动，不该塞进本轮尾巴。
5. **未列计划项仍是 3 个**：书籍评分人数、影视获奖记录、音乐曲目列表
   ——解析器拿不到就继续留 `available:false` + reason，不产出列、不填占位值。
