# 更新日志

版本号唯一真源是 `package.json`；`script.js` 头部的 `@version` 必须与它一致，
`npm run build` 会在校验不通过时直接失败（GreasyFork / Tampermonkey 靠 `@version` 判断要不要更新，
两边不一致时脚本管理器以为自己是最新的）。

## 第二阶段（进行中，尚未发布）

### 第 12 轮：装一次就不该再管它——更新通道、发版流水线、安装路径自检

用户的原话是"每次改库都要手动重装，很麻烦"。查下来根因不在 `@updateURL` 有没有写
（v2.4.0 起就有了），而在**用户是怎么装的**：新建脚本粘贴进去的那份没有更新源，
永远不会自动跟进；而且面板不显示版本号，双方都不知道对方在哪一版。本轮两头都补。

- **两截式更新通道**（`build.mjs` + `src/userscript-entry.js` 头部）：新增产物
  `script.meta.js`（只有 UserScript 头部，3.9 KB ≈ 全文的 1/146），`@updateURL` 指它、
  `@downloadURL` 指 `script.user.js`，两条都改到 `raw.githubusercontent.com`（省一次 302）。
  管理器每 24h 的检查从此不再搬 580 KB 全文。
- **面板底部新增版本 / 更新通道行 +「检查更新」按钮**（`src/update-channel.mjs` 纯模块 + 入口装配）：
  显示 `v2.6.0 · 已绑定 GitHub 更新源` 或 `v2.6.0 · 手动粘贴安装（不会自动更新）`，
  后者直接给出「改用官方链接重装」的 `.user.js` 链接。**检查失败一律报"失败 + 备用地址（jsDelivr /
  Releases）"，代码与测试都不允许把失败渲染成"已是最新"**（`test_update_channel.mjs` D.2 钉住这句话的写法）。
  查到新版只递升级链接给用户点，脚本不自己改自己。
- **发版流水线**（`.github/workflows/release.yml`）：`git tag vX.Y.Z && git push --tags` →
  校验 tag == `package.json` == `@version` → 全套门禁 → `gh release create` 挂三个产物与 sha256。
  `ci.yml` 的产物一致性检查从只盯 `script.js` 扩到 `script.user.js` / `script.meta.js`。
- **新门禁 `tools/check-update-channel.mjs`**（已进 `npm run lint` 与 CI）：版本三处同源、
  meta 头部与全文逐字节一致、`@updateURL→.meta.js` / `@downloadURL→.user.js` 成对、
  **`@name` + `@namespace` 不许改动**（改名会让老用户装成第二个脚本而不是升级）、
  `@connect` 白名单齐备、meta 里不许混进代码。四条负例逐个试过都会红。
- **安装文档按"会不会自动更新"重写**（README）：五种处境 → 用哪条链接的决策表；
  粘贴安装的三种典型复制错误（丢头部、截尾部、从 blob 视图带进行号）与装完自检方法；
  三条硬知识（能不能自动更新取决于怎么装的、脚本身份不许改、忘升 `@version` 等于没发）。
- **Notion 章节补了两件用户真正会卡住的事**：导入后建议手动改的 6 组列类型（Notion 按内容猜类型，
  猜错不报错、只是筛不出来）；以及「作者 / ISBN 为什么是空的」——
  指向 `抓取状态 = 仅列表页（未补详情）` 这一列，说明那是这轮没抓详情页，不是工具漏了。
- **修掉 `标记日期` 整列进不了 Notion 的缺陷**（连接器直读用户表发现：属性类型是 Date，
  343 行却全部 `date: null`，而 CSV 侧该列 343/343 有值）。两层原因：
  ① `src/notion-schema.mjs` 里三个库的 `标记日期` 根本没声明 `type: 'date'`（只有日记/广播的
  时间列声明了），② `toIsoDateOrEmpty` 名字叫 ISO、实际返回**裸日期** `2017-11-16`，
  甚至 `2011-03` / `2017` 这种半年值——注释里承诺的"完整 ISO 才认"从来没实现过。
  现在：`标记日期` 声明为 date，输出改成 **Notion 自己导出 CSV 用的形状**
  `YYYY-MM-DDT00:00:00.000Z`，并吃下 `2011/3/18`、`2011年3月18日`、`1995-07-19(法国)` 几种写法；
  只到年份的**不进 Date 列**（补 01-01 等于造一个精确到日的假日期，年份本来另有其列）。
  Obsidian 侧的 `published_at` 另走新函数 `toPlainDateOrEmpty`，**保持原样精度**——
  两份交付下游不同，不许顺手统一。D.2 三条断言原本把旧缺陷写成预期，已按仓库规矩附理由改写，
  并新增 D.2b（完整日期不许静默变空）/ D.2c（Obsidian 精度不变）；`docs/NOTION_SCHEMA.md` 重新生成。
  ⚠️ 边界：离线只能证明"我们发出的形状与 Notion 往返格式一致"，
  **真机导入回读仍是必须做的一步**（见 `docs/REAL-RUN-A-20261217.md` §2-7 / §4）。
- 门禁（本机 2.6.0 重建后）：**30 套件 941 项单测 / 端到端 90 项 / 0 失败**，`npm run lint` 通过，
  `npm run build` 两次逐字节一致（`script.js` == `script.user.js`，md5 `7ac518c4…`，579,779 B）。
  CI 侧 PR #16 的 `test` job 在 head `c9c16b7` / `7cfc025` / `412f4f7` 上均 pass。
- 测试：新增 `test_update_channel.mjs`（21 项，A~D 纯函数 + E 组直接核对真实构建产物）；
  `test_e2e.mjs` 新增 **E2E.89 / 89b / 89c**（粘贴安装、官方通道查到新版、已是最新三种现场），
  驱动器加了 `gmInfo` 注入与 `updateRow` 快照。`tools/check-bundle-modules.mjs` 补登记
  `update-channel` 接线，并把第 11 轮漏登的 `reconcileFieldsForGroup` / `classifyFetchFailure` /
  `buildBackupCountAudit` / `describeFieldAudit` 一起钉上（没接上就等于只在源码里存在）。

### 第 11 轮：第一次拿到可核对的真机产物，按它修口径（`docs/REAL-RUN-A-20261217.md`）

输入不再是"用户说现象"：Google Drive 里的 `run-a-enrich-off.backup.zip`
（16,998,511 B / 1256 个条目 / `scriptVersion=2.4.0`）+ 4 份已导入 Notion 的 CSV + 两张截图。
下面四条都是从包内证据倒推出来的缺陷，全部离线可验证（没有新增"请你再导一轮"的要求）。

- **字段勾选按类别重新对账**（真机：广播表 26 列，缺 `广播ID / 动态类型 / 转播来源 / 关联条目 / 可见性`，
  而同目录 JSON 里这些键都有值——列是被裁的，不是没抓到）。根因是字段记忆键 `...pref:fields`
  **不分媒体**：在日记页勾的 30/30 被一键备份原样套给五个类别。新增
  `groupAllowedFieldIds()` / `reconcileFieldsForGroup()`，`deliverBackup` 每个类别打包前过一次，
  结果写进 `MANIFEST.fieldAudit`，话术统一走 `describeFieldAudit()`。
  踩过的坑写在 `test_export_pure.mjs` K.1：条件字段组必须**两组一起**交给对账逻辑，
  只交当前那组会让共享 id（正文/图片…）把"方案已表过态"判成假，广播专属列又被裁掉。
- **计数口径对账**（真机：任务记 1304 条、包内 1301 行、`dedupe.mergedCount=0`，差额查无来路）。
  新增 `buildBackupCountAudit()` → `MANIFEST.countAudit`：`parsed → stored → delivered` 三段差额分开列，
  只有 `parsed - stored - duplicates != 0` 才算真丢数据并进 `warnings`；正常情况只写"说明"，不吓人。
- **"抓不到"分永久与可重试**（真机：90 条广播失败全是原帖已删除/仅作者可见/空壳，
  而旧措辞叫用户"重新运行只补这些条目"= 让人白等）。新增 `classifyFetchFailure()`、
  `totals.unreadable`、`totals.fetchFailedKinds`、`contentFetch`（日记与广播的内容账，以前根本不在账上）；
  **`incomplete` 判据相应收敛**为"还能补而没补"，permanent 不再把包永久钉成"不是完整备份"，
  也不再因此永远阻止存档清空（下一轮开始时那张续跑框随之消失）。
  用户报告里"广播每页都弹恢复框"另说：本改动只解释"每轮都弹"，"每页都弹"的成因尚未确认。这是有意改动既有不变量，理由与新规则已写回 `AGENTS.md`。
- **翻页上限从"累计"改成"本轮"**（真机：广播停在 `pages=120 / 达到单任务页数上限 120`，
  该账号约 3,140 条广播；旧判据比的是累计页数，第二轮起每轮只能多翻一页 → 永远备不完）。
  新增 `runPages`/`runItems`（进 `restoreBackupTasks()` 白名单，续跑清零、累计保留）与
  `maxPages`/`maxItems`（写进清单，核对不必读源码）；默认 120 页→300 页、3600 条→6000 条；
  停止原因改成可执行的一句话。老存档没有本轮计数时**保守退回累计口径**（宁可多说没备完）。
- 测试：`test_export_pure.mjs` 新增 K.1~K.6；`test_fetch_status.mjs` 新增 D.1~D.6；
  `test_backup_plan.mjs` 新增 M.1~M.6（含真机那组 1304/1301/3）与 N.1~N.7，G.5 清单行快照补 4 个新字段；
  `test_e2e.mjs` 新增 **E2E.88**（用日记页的字段记忆跑一键备份 → 广播表头必须补回那 5 列，
  且书表不被污染），E2E.58 的 `incomplete` 断言按新口径改写并钉住 `重跑也不会带回内容` 这句话。
  门禁：29 套件 918 项单测 / 87 项端到端全绿，`npm run lint` 通过（含两份生成文档不漂移）。
- 文档：`README.md` 清单字段表与上限说明、`docs/PUBLISHING.md`、`AGENTS.md` 两条不变量、
  新增 `docs/REAL-RUN-A-20261217.md`（真机审计：证实为真 / 缺陷 / **不能证明什么**）与
  `docs/REPORT-ROUND11.md`（本轮任务书与不主张的结论）。

### 第 10 轮：收藏状态可选（抓取前 + 导出时）与谨慎去重

**自查补丁（同一轮内，逐条对着代码复核后修掉的谎报）**

- **`MANIFEST.incomplete` 判据改成"有没有任务行不是 `done`"**。旧写法只看 `failed/partial/skipped`，
  于是撞上登录墙或用户中途停止时——后面的档根本没轮到、停在 `pending`——这份缺了大半的包会自称完整备份，
  「直接打包上次的结果」也一样。现在清单与 README 都会说破（单测 R.6 钉住六种状态的判定矩阵）。
- **断点存档往返不再丢字段**：任务表的合并逻辑原先内联在油猴脚本里，`emptyConfirmed` 没进白名单，
  跨页面续跑会把"这一档本来就是空的"重判成抓取失败。抽出为纯函数
  `restoreBackupTasks(storedTasks, {people})` 并补 6 项单测（R.1~R.6）：v2.3 老存档补齐成 11 项、
  记账保留、`emptyConfirmed` 往返、脏计数收敛、**存档 URL 指向别人账号时不得继承**（宁可重建 URL 也不跨账号抓）。
- **「直接打包上次的结果」不再谎称三档都抓过**：repack 的 `statusFilter.fetch` 改为按存档里
  真正 `done` 的档推导，清单新增 `repackOnly` 标记，README 相应改写「本轮没有抓取 / 存档里的收藏状态」。
- **单类别导出把交付条数说清楚**：完成提示原先只报"原始条目数"（=存档条数），
  按收藏状态筛过之后这个数字会偏大。现在同时给出「本次交付条目数 / 筛掉多少条 / 存档未改动」。
- **存档类别名不再出现「日记 · 日记」**（`archiveTypeLabel` 对 media 与状态同义的类别只写一次）。
- **接线检查升级**：`tools/check-bundle-modules.mjs` 支持一个模块查多个产物符号，
  并因此抓到"`backupIncludeFromStatuses` 被 import 却没被调用（已被 tree-shake）"——
  `defaultBackupInclude()` 改为复用它推导，默认值不再有第二套写法。
- 测试补齐：E2E.63 改为钉 `repackOnly` 与 `incomplete` 新口径；新增 **E2E.87**（单类别导出的交付筛选：
  筛掉的条目不进文件、也不从存档里删）；E2E.83 增加 XLSX 内层 XML 检查（被筛掉的状态词不许以任何形式残留）。


- 新增 **`src/collection-status.mjs`**：豆瓣收藏状态的唯一真源。内部枚举 `wish / do / collect`
  ↔ 中文标签（想读·在读·读过 / 想看·在看·看过 / 想听·在听·听过）↔ 豆瓣列表页路径
  （`/people/<用户>/wish|do|collect`）。历史写法（`reading / watching / to-read / finished / 正在读` …）
  只用于**读入兼容**，不再作为写出值；认不出的值一律标 `known:false` 交回上层如实报告，
  **绝不默认成"已完成"或"未知"**。31→39 项单测见 `test_collection_status.mjs`。
- **抓取前按状态过滤**：一键备份任务表从 8 项扩到 11 项（每类媒体三档状态各自成任务，
  各自翻页、各自记账、各自失败隔离）。范围对话框按媒体分组给出状态勾选（组内 全选/全不选/反选），
  一个都不勾时「开始备份」**点不动**并写明原因（`src/dialog.mjs` 新增 `validate` 提交前校验）。
  没勾的那一档**一个请求都不发**（E2E.80 / E2E.81 断言 `requests` 里根本没有 `/do`）。
- **导出时再筛**：交付前新增一次「要导出哪些收藏状态」确认（备份链路与单类别链路都有）。
  筛选只作用于**交付副本**——`filterItemsByCollectionStatus` 返回新数组，`state.items` 与存档键
  一个字节都不改（E2E.83 逐条验证），且五种格式（JSON / CSV / XLSX / Notion / Obsidian）
  共用同一份筛后的条目集合，不可能出现"只有某一种漏了筛"。
  `MANIFEST.json` 新增 `statusFilter {fetch, export, stats}`，README.txt 同步写出"抓了哪些、交付时又筛了什么"。
- **某一档本来就是空的**不再被误判为抓取失败：解析层区分「结构正常但零条目」与「结构不认识了」，
  前者 `emptyConfirmed:true` → 任务 `done / 0 条` + README 说明「该收藏状态下没有条目」，
  后者照旧 `failed` 并写原因（E2E.84 / E2E.85）。
- **谨慎去重重做**（`src/dedupe.mjs`）：字段分成 **用户数据 / 身份·版本字段 / 描述性元数据** 三类，
  规则完全不同——用户数据（评分·简评·标记日期·标签）永不被自动覆盖；身份字段只填空不覆盖，
  打架时报警；描述性元数据允许**更可信的一次抓取**修正旧值（抓取状态更高或同级更新），
  每次覆盖都进冲突表可审计。新增 `canMergeById()` 硬闸（两侧 ID 不同 → 拒绝合并、两条都留）、
  `versionKey()` / `versionConflict()`（书看 ISBN·出版社·装帧·版次，影看原始片名·年份，
  音乐看艺人·介质·唱片数），合并时累积 `statusHistory`。任务书要求的 10 个用例全部落地
  （`test_dedupe.mjs` §二-1 ~ §二-10，20 → 33 项）。
- **诊断包隐私层** `src/diagnostic-privacy.mjs`（14 项单测 `test_diagnostic_privacy.mjs`）：
  cookie / dbcl2 / bid / ck / Authorization / Bearer、手机号、邮箱、我的评分与短评、含用户名的存档键
  在**入包前**恒定脱敏；日记与广播正文默认移除，需当场勾选才保留；包内自带披露文件
  （写清"有什么、没什么、改写过什么"）与 `summary.privacy` 隐私账。
- **夹具来源可机读**：`tests/fixtures/PROVENANCE.json` 逐个登记 40 份夹具是合成的、
  真实抓包为 0 份；`npm run docs:checklist` 从字段表生成 `docs/REAL_PAGE_CHECKLIST.md`
  （3×3 状态 × URL、逐媒体字段、交付端逐项的**真机复验清单**，结论栏一律「未验证」，
  没跑真机就不许写"已验证"）。
- Notion：`STATUS_VOCABULARY` 改由状态模型生成（补齐 在看 / 在听），
  每库新增「在读 / 在看 / 在听」筛选视图，状态词不再是只有两档。
- 存档类别名不再用内部说法：`书籍 · 已标记` → `书籍 · 读过`，`电影 · do` → `电影 · 在看`。


- 新增 **真机证据 skill**：`skills/douban-live-evidence/`（`SKILL.md` + 可直接粘贴的
  `PROMPT.md` + `templates/evidence.example.json`）。它把"你在真机跑一次、把证据交回来"
  这件事固化成机器可读契约：evidence 目录形状、逐列填充率、真实豆瓣 DOM 原文、
  Notion 线上行数与 spotChecks、截图佐证，全部按 case 复用（下一轮换 case-id 即可）。
- 新增 `tools/verify-evidence.mjs`（`npm run evidence:check -- <目录>`）：裁判工具。
  区分 **FAIL（证据本身不成立）** 与 **WARN（证据成立但暴露产品缺陷）**，
  并且明确禁止"为了让 WARN 消失去改数据"。`test_verify_evidence.mjs` 13 项逐条验
  "该红的必须红"——裁判自己没测试的话，它把不合格证据判成合格比报错更危险。

- 新增 `src/notion-schema.mjs`：书/影/音/日记/广播**五套 Notion 字段白名单 + 视图定义**，
  纯中文列名（告别 `标题 / Name`）、数值列标注、封面用于 Gallery、
  技术列（条目ID/抓取状态/抓取错误/编码状态/原始信息）只进「同步排错」视图；
  日记库剔除全部媒体专属字段，只保留 标题·正文·发布时间·原文链接（+可选标签/图片/视频/关联条目），
  且明确只有一个主日期 = 豆瓣**原始发布时间**，正文以页面内容块承载（属性有长度上限，不许静默截断）。
- 解析器当前拿不到的字段一律登记为 `available:false` 的"计划中"并**必须写 reason**，
  **不产出列、不填占位值**。第 9 轮已经把电影的 导演/编剧/主演/IMDb/语言 全部接成真实字段
  （旧实现只取导演塞进「创作者」，于是"编剧"列着导演名字、"主演"永远空），
  书页补上 原作名/装帧/页数/丛书，音乐页补上 介质/唱片数；
  剩下的计划项只有 3 个：书籍 评分人数、影视 获奖记录、音乐 曲目列表。
  书籍库里 `国家/地区`、`流派/类型` 直接删列——豆瓣书页根本没有这两项，留着就是永久空列。
- 媒体专属列改为**按批次作用域出现**（`options.medias`）：只导书的批次不再带出
  `导演/编剧/主演/介质` 等空列；`medias` 缺省时一律保留（宁可多列，也不悄悄丢字段）。
- 面板底部与浮层底部新增常驻「导出诊断包」按钮：把本轮真实抓到的豆瓣页面样本
  （每类 ≤4 份、单份有体积上限）、版本、UA、断点存档概况打成一个 zip。
  排错要的是真实 DOM，不能只靠用户"另存网页"或开控制台。
- `buildNotionMigrationPlan()` + `npm run docs:notion` 生成 `docs/NOTION_SCHEMA.md`
  （迁移计划 + 列映射表：幂等键=条目ID、不覆盖用户在 Notion 侧改过的评分/简评、旧双语表头 100% 有映射）。
  `npm run test:notion` 会检查文档与模块是否漂移。
- 抓取状态五值口径定稿：`pending(待补抓) / running / completed(已补详情) / failed(补抓失败) / skipped(仅列表页，未补详情)`。
  真机核查结论：**三种媒体全 pending、元数据全空，来自"一键备份 + 关补详情"那一次运行**
  （`userscript-entry.js:3479` 由 `scope.enrichDetails` 决定发不发详情页请求；
  `repack` 分支写死 false）——抓取链本身在日记路径上 82/82 成功，说明解析与回写是通的。
  因此下一步是把"只备列表"如实标成 `skipped` 并在产物里说明，而不是伪造元数据。

## v2.4.0（2026-12-16）

针对真机测试报告（v2.3.0）§9 的 9 条问题逐条修复，全部在脚本自身层面解决，不依赖用户装插件。

### 变更（Obsidian 导出重做）

- **一个条目 = 一篇笔记**：书影音不再合并成一个 `douban-other-*.obsidian.md`，
  改为 `Douban/书|影|音/<标题>.md`，每篇顶部是可被 Obsidian Properties 识别的 YAML 属性
  （`status` / `my_rating`（数字）/ `douban_rating` / `creators`（列表）/ `year` / `cover` …）。
  合并文件在 Bases 里只占一行，这正是"装了 Bases/Dataview 也看不到表格"的原因。
- **附带 `.base` 表格视图**：每种类型生成一个 `豆瓣书籍.base` / `豆瓣影视.base` / `豆瓣音乐.base`，
  只用官方文档列出的语法（`filters` / `properties.displayName` / `views[].type,order,groupBy,summaries`），
  开箱即得中文表头的表格；另附「按状态分组」与「封面墙」（Cards 视图选 `cover` 即可显示海报）。
- **可读性**：评分渲染成 `★★★★☆ 4/5`；简评/摘要改用最小必要转义
  （旧实现把 `- ( ) . > #` 全转义，中文简评满是反斜杠）；rawInfo JSON 不再倒进正文。
- **去冗余（用户点名）**：正文里不再出现 `抓取状态：pending`、空值的 `创作者：`、
  以及每条重复的 `> 来源：豆瓣书影音 | 导出工具：…`；
  工具名与导出时间只在每篇的 YAML 里各出现一次，整包的 README.txt 再声明一次。
  抓取失败改为正文顶部一条 `[!warning]` callout。
- 日记同样瘦身：正文后不再重复「标签 / 作者 / 抓取状态 / 来源」，只留一条指向豆瓣原文的链接。
- README 新增「导入 Obsidian」一节（含 Dataview 示例与属性对照表）。

### 修复

- **广播翻页（§9-1/3）**：分页链接不带 `start=` 时，旧实现每页都判定"我在第 1 页"，
  于是每翻一页弹一次「恢复导出」（实测 15 页点 15 次），且状态栏「已翻 1 页」永不更新。
  现在页码游标按 `start → p/page/pn/offset → dbx_page` 取值，翻页 URL 自带显式 `dbx_page`。
- **存为方案不再取消导出（§9-2）**：格式对话框里的「存为方案…」改为**对话框内联折叠行**，
  保存不关窗、不重开二次对话框，存完直接点「确认导出」继续本轮。
- **日记正文混入豆瓣页面脚本（§8）**：正文抓取只取可见内容，`script/style/noscript/template`
  在 Markdown、HTML、DOCX、Notion 四条链路上统一剔除（此前 `bodyHtml` 会把豆瓣的内联 JS/CSS 整段带走）。
- **方案字段跨媒体被静默裁剪（§9-5）**：新增 `reconcileProfileFields` ——
  方案若对"日记/广播专属列"这一组只字未提（建方案时该组还不存在），本次自动补齐并在
  状态栏/字段对话框里说明；只要提过其中任一独有字段，就完全尊重用户的选择。
- **迁移兜底口径不一致（§9-7）**：存档外壳 `schemaVersion` 过期与单条方案 `profileVersion` 过期
  分开上报。前者不再谎称"旧内容按默认处理"（实测字段照样生效），后者会明确标出
  "本方案已回退为默认口径"。
- 文案：`必霉` → `必需`、`取消防什么都不改` → `取消则什么都不改`。

### 发布/安装

- 头部补 `@updateURL` 与 `@downloadURL`（§9-4）：没有它们，已安装的用户永远收不到新版本。
- 构建同时产出 `script.user.js`（与 `script.js` 逐字节相同的别名，§9-6）：
  真机实测脚本猫只把 `.user.js` 结尾的链接当"可安装脚本"，raw 的 `.js` 直链不弹安装页；
  README 安装章节改写，`npm run build` 增加头部缺少更新通道的构建期校验。

## v2.3.0（2026-12-15 已发布）

发布物：<https://github.com/BrainEno/douban-books-movies-music-exporter/releases/tag/v2.3.0>
（标签 `v2.3.0` 指向 PR #11 的合并提交 `9cc9756`；标签上的 `script.js` blob
`24a64cf40fdebaf2…` / 392,903 字节与本地构建逐字节一致）


### 新增

- **导出方案（Profiles）**：把"这一次到底导出了什么"固化成可复用的方案，最多 20 套。
  每套方案记住：字段集合、格式集合、备份类别、时间范围、是否补抓详情页、自定义列名。
  - 面板顶部常驻一行「导出方案」：下拉 + 摘要 + `按方案直接导出` 勾选框。
    摘要说清具体产出（`2/35 字段 · Notion CSV · 2024 年 · 不补详情页`），
    内置默认则明说 `内置默认 · 全部字段 · 全部格式`，让"没配置"这件事本身也是可见的。
  - 勾选「按方案直接导出」后：单类导出与一键备份都**不再弹任何确认框**，
    连备份的类别 / 时间范围 / 是否补抓详情页也直接来自方案。
  - 不勾时方案只作**预选值**：字段与格式对话框照旧出现，提示条写明"已按方案预置 N 列"，
    当场改动只影响本次，不回写方案。**逐项确认的老路径永远不会被拿掉**（这是本轮的硬约束）。
  - `管理方案…` 支持新建 / 改名 / 复制 / 删除（两步确认）/ 导出 JSON / 导入 / 恢复默认；
    存储被写坏时面板直接显示"读不出来 / 按内置默认执行"，而不是静默按默认跑。
  - 格式对话框新增 `存为方案…`：勾完这一次顺手固化，不必导出完再去找入口。
- **自定义列名**：给方案改表头（`title → 书名`、`publishedAt → 标记时间`），
  表格 CSV / Notion CSV / XLSX 三份产物同步生效；重名自动加序号（`评分 (2)`），
  底层字段 key 保持不变，所以 Notion 已有的属性映射不会断。
- **清单承认自己的口径**：`MANIFEST.json` 与 `README.txt` 记下本次用的是哪套方案
  （`profile` 字段 + 内置/定制判定）。半年后看到一份只有 4 列的备份，
  应该能立刻分辨"当时用了轻量方案"和"脚本弄丢了数据"。

### 修复（开发过程中真实踩到的）

- `profile-ui` 的字段 schema 取值器抛错会把整个面板那一行抹掉：改为每个取值器单独兜底，
  拿不到 schema 时方案条照常渲染，只是计划里的字段集为空（不臆造列）。
- 导入的方案可以带 `id: 'default'` 顶掉内置默认（且因 `builtin` 身份残留而删不掉）：
  导入一律重新发 id 并剥离 `builtin`。
- `enrich: 0` / `'false'` 被 `Boolean()` 读成 `true`——方案写着"不补详情页"，
  实际仍对每个条目发一次请求。改为显式布尔解析。
- 方案存储键名放在 `douban_media_export_pref:*` 而不是 `douban_media_export_state:*`：
  后者会让面板把用户的方案列表当成"未完成的存档"列出来，进而被"清理存档"误删。

### 验证

- `npm test` → exit 0：21 个单元套件 **667** 条 + 端到端 **69** 条 = **736 条断言全绿**
  （本轮新增：`test_export_profile` 61、`test_profile_ui` 21、列名 H.1~H.4，
  以及 E2E.67~E2E.70 四条必须跑真实 bundle 的场景）。
- `tools/mutation-check.mjs`：28 条变异，全部被对应测试抓住（本轮新增 M25–M28，
  其中 M28 是"面板有方案条但导出没接上方案"——只有真实 bundle 能发现的接线缺陷）。
- 面板上的方案条是**在每次 `innerHTML` 之后重新插入**的：这个顺序问题纯函数单测看不见，
  由 E2E.67 守门（第 6 轮 E2E.66 抓到的同类问题）。

## v2.2.0（2026-12-15 已发布）

发布物：<https://github.com/BrainEno/douban-books-movies-music-exporter/releases/tag/v2.2.0>
（标签 `v2.2.0` 指向 PR #9 的合并提交 `dd4520c`）

### 新增

- **一键全量备份**：在个人主页点一次按钮，把书籍（读过 / 想读）、电影（看过 / 想看）、
  音乐（听过 / 想听）、日记、广播全部抓完，**只交付一个 zip**。
  - zip 内部按类别分目录（`books/ movies/ music/ notes/ broadcasts/`），每个类别各出一套所选格式，
    避免把五类内容塞进同一张表造成几十列空值。
  - 包内附 `MANIFEST.json`（备了什么、每类多少条、哪个类别断在第几页、有没有读不到的条目）
    与 `README.txt`（人类可读版说明）。清单里 `MANIFEST.json` 自身的体积是实测值，不是估计值。
  - 单个类别失败不会带走整轮备份；撞上登录 / 安全验证页会立刻熔断后续类别，已抓部分照常交付。
  - 中途可停止；未完成时保留断点存档，再点一次从上次停下的类别与页码继续。
  - 可选择是否补抓书影音详情页（作者 / 出版社 / ISBN / IMDb / 简介等）。
- **本地断点存档可见、可清理**：个人主页浮窗底部列出所有存档
  （类别、条目数、待补抓数、未完成备份任务数、存档档位、体积、是否超过 7 天），
  可逐份清理（二次确认），读不出来的坏存档单独计数并支持批量清掉。
  此前「断点续抓」是一个看不见的承诺——用户唯一的查看方式是开控制台。
- **豆瓣广播（动态）导出**：正文、图片、视频链接、转播、关联的书影音卡片、内嵌链接与互动数；
  支持时间范围筛选（全部 / 指定年份 / 最近一年 / 最近三年 / 自定义起止），筛选发生在数据层。
- **日记导出补齐格式矩阵**：Word DOCX（按月份分节）、表格正文列、Obsidian Markdown 自动打包。

### 修复

- 广播去重键类型错用导致整页塌成 1 条；登录 / 验证页被误判成"没有广播"；
  早停理由被后一页覆盖；lite / minimal 存档档把广播正文整段剥掉；
  翻页丢失时间范围参数；混合导出时日记列与广播列同名造成 Notion 重复属性。
- `listStateKeys()` 只认 `storage.keys()`，而真实 `localStorage` **没有**这个方法
  （只有 `length` + `key(i)`）——于是它在浏览器里永远返回空数组，只在单测注入的 Map 型
  假对象上「能跑」。测试替身比真实依赖能力更强时，绿灯是假的。
- 测试门控缺陷：12 个套件顶层 `test()` 未 await，失败变成 unhandled rejection 后被
  `&&` 链跳过——汇总先打印"全绿"再以非零码退出。新增 `tools/check-test-await.mjs` 固化成关卡。
- CI 的模块接线检查从"grep 入口文件名"换成两层判定（入口直接依赖 + 产物符号存在性），
  修掉"把间接依赖当缺陷、却抓不到符号被 tree-shake 掉"的反向语义。

### 内部

- 抓取跨 3 个站点（book / movie / music + www）的分页守卫：只跟随同源、同用户的"下一页"链接。
- 存档新增 `backup` 任务表落盘（此前自定义字段会被持久化白名单丢掉，续跑等于从头再抓）。
- 新增 `enumerateStorageKeys()`：先试 `storage.keys()`，再退到真实 Web Storage 的
  `length` + `key(i)` 枚举。
- 面板的「本地断点存档」区块改在 `panelBody.innerHTML = ...` **之后**渲染，
  否则会被整段覆盖掉（只有跑真实 bundle 才看得出来）。

## v2.1.0

- 豆列 / 书单导出；字段与格式预选；XLSX 改为真实 ZIP 二进制（此前是伪装成 .xlsx 的文本）；
  CSV 公式注入防护与 UTF-8 BOM；断点续抓与存档降级（full → lite → minimal）；
  并发抓取调度器、限速闸门、取消控制面；可访问模态框（焦点陷阱 / ESC / 全选反选 / 选择记忆）。
