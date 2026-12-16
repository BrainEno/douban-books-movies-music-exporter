# 第 9 轮验收报告 · 元数据抓取、数据库结构与日记导出体验

日期：2026-12-16 · 分支：`arena/06123267-douban-books-movies-music-expo`
提交：`cba87eb`（五套分库白名单）+ `2e35e7c`（详情页角色拆分 / 夹具 / 诊断包）
产物：`script.js` 481.23 KB（`@version` 2.4.0，别名 `script.user.js`）

> **先说没做到的部分**（细节见 §10）：任务书写的验收口径是**线上 Notion 里的真实数据**。
> 本沙箱到 `douban.com` 没有出网，且接入的 Notion 集成**看不到**你工作区里的「豆瓣备份」
> 五个库（本轮实测 `search(filter=database, query=豆瓣)` → `results: []`）。
> 所以下面所有数字都来自**自动化端到端跑出来的真实产物字节**，不是线上 Notion 的行数。
> 我没有、也不会把"代码写好了"当成"数据已经对了"。

---

## 1. 抓取链路：五种状态各是什么含义

`src/fetch-status.mjs` 是唯一真源，词表固定五项：

| 状态 | 中文标签 | 含义 | 算不算"抓到过" |
| --- | --- | --- | --- |
| `pending` | 待补抓详情 | 排进队列但一次请求都没发出去 | 否 |
| `running` | 补抓中 | 请求已发出、尚未回来 | 否 |
| `completed` | 已补详情 | 详情页取到并解析成功 | **是** |
| `failed` | 补抓失败 | 发过请求但失败（含风控、解析器判定结构不完整） | 否（保留 `fetchError`） |
| `skipped` | 仅列表页（未补详情） | 用户没勾「补全书影音详情页」，本轮不打算抓 | 否 |

关键约束（都是本轮改出来的）：

- **`skipped` ≠ `pending`**。你上一轮看到 1,797 行"待补抓"，真因就是关着补详情跑完后
  条目仍留在 `pending`，在 Notion 里读起来像"脚本失败了一千多次"。现在关着跑一律记
  `skipped`，E2E.75 逐条钉住：`pending` 必须为 0、详情页请求数必须为 0。
- **失败绝不记成成功**。`enrichItem` 只在解析器没自判 `failed` 时才写 `completed`；
  解析器判 `failed` 时原样带 `fetchError` 返回。
- **续跑不重抓已成功的**。E2E.76：存档里 `100001=completed`、`100002=skipped`、
  `100003=pending`，开补详情再跑一轮 → 实际请求只落在 `100002`/`100003`
  （`assert.deepEqual(hitIds, ['100002','100003'])`），`100001` 的
  `我的简评`/`我的评分`/`创作者` 一个字没被改写。
- **绝不用占位值、绝不按标题猜**。新增字段抓不到就是空串，且这类字段只能进
  "计划中"清单（见 §2 的 `available:false` + `reason`）。
- 解析器内部曾经产出词表外的 `fetchStatus:"ok"`，会被 `normalizeFetchStatus`
  归成 `pending`（看起来像"没抓过"）。已改为词表内的值。

**状态账目的口径**（`MANIFEST.json`）：

```jsonc
"fetchStatus": {
  "scope": "subject-detail",      // 只统计走详情页补抓的书/影/音
  "excludedRows": <日记+广播行数>,
  "counts": { "pending":0, "running":0, "completed":3, "failed":0, "skipped":0 },
  "attempted": 3,                 // completed + failed + running
  "successRate": 1,               // 一个都没尝试过时为 null，不写 0%
  "topFailureReasons": [],
  "byMedia": { ... },
  "summaryLine": "…", "note": "…"
}
```

之前这本账把日记/广播的行数也混进"详情页补抓"，于是出现"没补详情页却挂着几十个
待补抓"的误导。新增 `summarizeDetailStatuses()`（先按 `isDetailEnrichable` 过滤）供
MANIFEST / README / 完成浮层共用。

---

## 2. 每类字段映射表（详情页 → 产物 → Notion 列）

`docs/NOTION_SCHEMA.md` 由 `tools/gen-notion-schema-doc.mjs` 生成，CI 用 `--check`
比对，表和代码不可能不一致。

### 2.1 豆瓣书籍（`豆瓣书籍.csv`，18 列导出 + 1 项计划中）

| Notion 列 | 取数字段 | 来源 | 本轮变化 |
| --- | --- | --- | --- |
| 标题 | `title` | 列表页 + `#wrapper h1 span` | |
| 阅读状态 | `status` | 列表页标记（想读/读中/读过） | |
| 作者 | `creators` | `#info` 作者标签 + `.author` 链接 | |
| 豆瓣评分 | `doubanRating` | `strong[property="v:average"]` | |
| 我的评分 | `myRating` | 列表页星级 | **合并时永不被空值覆盖** |
| 出版社 | `publisherOrStudio` | `#info` 出版社 | |
| 出版日期 | `dateText` | 出版年/出版日期/出版时间 | |
| 出版年份 | `year` | 从 `dateText` 取 4 位年 | |
| ISBN | `identifier` | `#info` ISBN | |
| 原作名 | `originalTitle` | `#info` 原作名/原文名 | **新增** |
| 装帧 | `binding` | `#info` 装帧 | **新增**（抓不到留空，不写"不区分"） |
| 页数 | `pages` | `#info` 页数 | **新增** |
| 丛书 | `series` | `#info` 书系/丛书 | **新增** |
| 内容简介 | `summary` | `#link-report span[property="v:summary"]` | |
| 封面 | `cover` | `#mainpic img` | 供封面墙视图 |
| 豆瓣链接 | `link` | 条目 URL | 唯一外链 |
| 我的简评 | `comment` | 列表页短评 | **合并时永不被空值覆盖** |
| 标记日期 | `markedAt` | 列表页日期 | **取最早标记日期** |
| （计划中）评分人数 | `ratingCount` | 书页有，解析器未接 | 带 `reason`，不产出空列 |

**被从库里删掉的字段**：`国家/地区`、`流派/类型`。豆瓣书页根本没有这两项，
留着就是一列永久空白 —— 这正是你反对的"空列墙"。宁可少一列。

### 2.2 豆瓣影视（`豆瓣影视.csv`，18 列导出 + 1 项计划中）

| Notion 列 | 取数字段 | 来源 | 本轮变化 |
| --- | --- | --- | --- |
| 标题 | `title` | h1 + `.year` | |
| 观看状态 | `status` | 列表页（想看/看过） | |
| **导演** | `director` | `#info` `<span class="pl">导演:</span>` | **新增（原先只有笼统"创作者"）** |
| **编剧** | `writers` | `#info` 编剧 | **新增** |
| **主演** | `casts` | `#info` 主演（多个 `<a>` 拼成 `A / B`） | **新增** |
| **IMDb** | `imdb` | `#info` IMDb | **新增**（原来挤在 `identifier` 里） |
| 语言 | `language` | `#info` 语言 | **新增** |
| 豆瓣评分 | `doubanRating` | `v:average` | |
| 我的评分 | `myRating` | 列表页星级 | |
| 上映日期 | `dateText` | `v:initialReleaseDate` | |
| 年份 | `year` | h1 `.year`（去括号） | |
| 制片国家/地区 | `countryOrRegion` | `#info` 制片国家/地区 | |
| 类型 | `genre` | `[property="v:genre"]` 多项拼接 | |
| 内容简介 | `summary` | `property="v:summary"` | **修好：旧选择器只认 `<span>`，电影的简介是 `<div>`，所以以前永远为空** |
| 海报 / 豆瓣链接 / 我的简评 / 标记日期 | `cover`/`link`/`comment`/`markedAt` | 同上 | |
| （计划中）获奖记录 | `awards` | 在 `/awards` 子页，需另一次请求 | 带 `reason` |

### 2.3 豆瓣音乐（`豆瓣音乐.csv`，18 列导出 + 1 项计划中）

| Notion 列 | 取数字段 | 来源 | 本轮变化 |
| --- | --- | --- | --- |
| 专辑名称 / 收听状态 / 艺术家（`creators`） / 豆瓣评分 / 我的评分 | 同上 | 列表页 + `#info` 表演者 | |
| **唱片厂牌** | `publisherOrStudio` | `#info` 出版者/厂牌/发行者 | 明确命名（曾与"出版社"混用） |
| **条形码** | `identifier` | `#info` 条形码 | 已在，本轮用真实夹具验过 |
| 唱片国家/地区 | `countryOrRegion` | `#info` 唱片地区/发行地区 | **修好：旧实现把「介质」当国家/地区，导出里该列出现 `CD`** |
| 流派 | `genre` | `#info` 流派 | |
| **介质** | `medium` | `#info` 介质 | **新增** |
| **唱片数** | `discCount` | `#info` 唱片数/碟片数 | **新增** |
| 发行日期 / 发行年份 / 专辑简介 / 封面 / 豆瓣链接 / 我的简评 / 标记日期 | | | |
| （计划中）曲目列表 | `tracklist` | 需要"每首歌一行"的模型 | 不拿半截字符串凑一列 |

### 2.4 豆瓣日记（独立库，8 列）

| Notion 列 | 取数字段 | 交付形态 |
| --- | --- | --- |
| 标题 | `title` | 属性 |
| 正文 | `bodyMarkdown` | **页面内容块**（`豆瓣日记/*.md`，每篇一页）+ 属性里一列显式标注的 `正文摘要` |
| 发布时间 | `publishedAt` | date 属性（**唯一一个**发布时间，不再混入编辑时间） |
| 豆瓣原文链接 | `link` | url 属性 |
| 标签 / 图片链接 / 视频链接 / 关联条目 | `tags`/`images`/`videos`/`embeddedLinks` | 属性 |

14 个媒体字段被 `DIARY_BANNED_FIELD_IDS`（现 24 项，含本轮新增的角色列）硬拦在日记库外；
`test_notion_builder` 逐条断言日记 CSV 里出现不了它们。

### 2.5 豆瓣广播（独立库，10 列）

动态类型 / 广播时间 / **内容（页面块）** / 转播来源 / 关联条目 / 图片链接 / 视频链接 /
内嵌链接 / 可见范围 / 广播链接。同样按条目出页（`豆瓣广播/*.md`），
连"只有转发没有本人文字"的条目也出页，页内写一行自标注：
`（本条没有文字内容：仅有转发 / 图片 / 关联条目。）`，免得被误读成抓取失败。

---

## 3. 日记正文纯度：改前 / 改后

| | 改前 | 改后 |
| --- | --- | --- |
| 正文内容 | 混入豆瓣页面 CSS、内联 `<script>`、"投诉/举报/赞/回复"按钮文字 | 只留段落、加粗、列表、图片、链接；顺序与页面一致 |
| 摘要冒充正文 | 列表页摘要会覆盖详情页正文 | 正文只来自详情容器；容器缺失 → `fetchStatus:failed` + `fetchError`，**不会**退回摘要 |
| 截断 | 无提示地截 | 不截断：全文进 `.md` 页面；CSV 里的摘要列标题写明"摘要"，正文超过 1200 字会标注已截断与全文所在页 |
| 一篇一页 | 多篇日记挤在同一文件 | 每篇一个 `.md`（含只有转发/只有图片的条目） |
| 来源水印 | 每篇正文里反复出现"来源：…" | 每个文件只出现一次（YAML frontmatter） |
| 污染面 | 只盯了 Obsidian | Obsidian / Notion / DOCX / CSV / JSON / XLSX 六种产物同一条清洗链路，E2E.71 逐个回读断言不含 `function(`、`<style`、`投诉` 等痕迹 |

---

## 4. 去重与冲突（§四）

规则：唯一键 = `媒体类型 + Subject ID`（无 ID 才退到规范化链接）；**标题永不参与合并**；
终态优先（`completed > failed > skipped > pending = running`）；空值永不覆盖
`我的评分`/`我的简评`/`标记日期`；`标记日期` 两边都有且不同时取最早并列入待裁定。

真实报告样例（本轮由 `renderDedupeReport` 现场产出）：

```
输入 4 条 → 输出 3 条；同 ID 合并 1 次；同名不同 ID 保留 1 组；待人工裁定 1 项；
跨媒体状态污染 0 条；无 ID 无链接（原样保留）0 条。

## 已合并的同 ID 条目
| 媒体 | Subject ID | 标题 | 合并次数 | 见过的状态 | 结果状态 | 抓取状态 |
| book | 100001 | 三体 | 1 | 读过 | 读过 | completed |

## 待人工裁定（两边都有值且不同）
| 字段 | 媒体 | 标题 | 冲突值 | 本次采用 | 规则 |
| markedAt | book | 三体 | 2020-01-01 ↔ 2020-01-03 | 2020-01-01 | earliest-mark-wins |

## 同名但 Subject ID 不同（**按设计保留多条**）
| book | 活着 | 100002 / 100003 | 读过 / 想读 | kept-separate |
```

- 报告恒定落在备份包 `reports/dedupe-report.md`，没有重复时也写"各类别均未发现…"，
  这样"没做去重"和"做了但没发现重复"在包里是两份不同的东西。
- `MANIFEST.json.dedupe` 同步给出机器可读的 `mergedCount / sameTitleGroups /
  conflicts / statusViolations`。
- E2E.63 在真实链路上验：4 条输入进包 3 行，且报告里查得到被合并的 `100001`。
- 曾经用 `dedupeMergedFrom` 字段反推合并次数，而真实存档条目常常没有这个字段，
  于是报告对着重复数据说"未发现重复"。改成显式 `mergeTally` 计数。

---

## 5. Notion 交付形态（本轮定下的契约）

| 库 | 交付 | 为什么 |
| --- | --- | --- |
| 豆瓣书籍 / 豆瓣影视 / 豆瓣音乐 | 每库一个 CSV，文件名就是库名（`豆瓣书籍.csv`…） | Notion 用文件名当库名，用户不必导入后再改名 |
| 豆瓣日记 / 豆瓣广播 | 一个 `<包名>.notion.zip`：属性 CSV + `豆瓣日记/*.md`（或 `豆瓣广播/*.md`）+ `notion/notion-views.json` + `notion/NOTION-导入指南.md` | Notion 富文本属性约 2000 字上限，长正文只能走页面；只给 CSV 就会静默截断 |

- 表头一律纯中文（`标题`，不是 `标题 / Name`）。中英双语只保留在通用表格 CSV /
  XLSX 里（给人看的表，双语有利）。E2E.75 用 `/\/[A-Za-z]/` 扫表头行拦这件事。
- 视图：每库 4 个（表格 / 封面墙 Gallery / 按状态筛选 / 同步排错（技术）），
  封面墙用 `cover`，技术列默认隐藏，核心列在前。
- 交付层自检 `assertNotionBundleIntegrity()`：包内条目数与 CSV 行数不一致就直接抛错，
  不交付"看起来成功"的半截包。

---

## 6. JSON / CSV / XLSX / Obsidian（+ DOCX）复检

| 格式 | 本轮结论 | 证据 |
| --- | --- | --- |
| JSON | 逐条完整字段（含新增的 `director/writers/casts/imdb/language/originalTitle/binding/pages/series/medium/discCount`），数组回读后 E2E.77/78 逐字段断言 | E2E.77、E2E.78 |
| CSV（通用表格） | 表头仍双语；**媒体专属列按批次作用域出现**：只导书不再出现 `导演/介质` 永久空列；`options.medias` 缺省时一律保留（宁可多列，不悄悄丢字段） | test_export_pure J.1–J.5 |
| XLSX | 仍是真实 ZIP 字节（`PK\x03\x04`），SheetJS 回读、`validateXlsxZip` 双向校验；列集合跟随作用域后的表头，Book-Management-System 兼容表头未改动 | test_xlsx（23 通过）、E2E.20 |
| Obsidian | 每条目/每篇一页 + 三个 `.base`；来源水印每文件一次；正文无页面脚本/样式 | test_obsidian_export（24 通过）、E2E.71 |
| DOCX | 广播/日记正文在 Word 里用 `mammoth` 回读得到 | E2E.48 |

---

## 7. 迁移那 1,810 行（§七）——状态：**方案与工具就绪，未动线上**

已实现：

- `buildNotionMigrationPlan()`：逐库给出"新增列 / 保留列 / 计划中列 / 日记黑名单已剔除 /
  页面内容块 / 幂等键"，并写明 **不删除、不覆盖用户数据、不用占位值糊上**。
- `buildNotionDiffReport()`：导入前对照差异（行数、列数、每列填充率、主键冲突）。
- 幂等键：书/影/音 = `subjectId`（`条目ID`），广播 = `broadcastId`（`广播ID`）；
  重复导入只更新不新建。
- 全部经 `test_notion_schema`（20 通过）、`test_notion_builder`（28 通过）覆盖。

未执行的原因（不是拖延，是缺条件）：

1. 接入本会话的 Notion 集成看不到「豆瓣备份」及其五个库 —— 本轮实测
   `search(filter:{object:database}, query:"豆瓣")` 返回空数组，普通 search 只回到
   其它工作区页面。**没被共享给集成的页面，API 读不到，也写不进**。
2. 我不会在没拿到你确认前，往你线上库里建库或写 1,810 行 —— 那正是任务书禁止的
   "覆盖用户数据"风险方向。

需要你做的（二选一，都很短）：

- **A（推荐）**：在 Notion 里打开「豆瓣备份」页面 → `⋯` → `Connections` → `Add connection`
  → 选中本会话的集成。之后我可以直接读那 5 个库、跑差异对照、并把新列以**只增不改**
  的方式补上。
- **B**：你把新脚本导出的一键备份 zip + 面板「导出诊断包」的 zip 发我，我按产物核对，
  你自己在 Notion 里做 CSV 导入（每库一个文件，文件名就是库名）。

---

## 8. 失败项与原因清单

| # | 现象 | 根因 | 本轮处理 |
| --- | --- | --- | --- |
| 1 | 1,797 行媒体条目元数据全空、状态"待补抓" | 备份流程的补详情开关默认关（`scope.enrichDetails`）且"直接打包"路径强制 `enrichDetails:false`，条目留在 `pending` | 改为诚实的 `skipped` + 完成浮层/README/MANIFEST 三处同说一件事；E2E.75/76 钉住 |
| 2 | 电影"编剧"列着导演名字、"主演"永远空 | 解析器只取 `导演` 塞进 `creators` | 拆 `director/writers/casts`，三个字段各自取 `#info` 标签 |
| 3 | 电影/音乐的"内容简介"永远为空 | 简介选择器只认 `<span property="v:summary">`，影/音是 `<div>` | 增加"先具体后全局"兜底选择器；E2E.77 断言读回"隧道" |
| 4 | 音乐"国家/地区"列出现 `CD` | 旧实现把「介质」当地区 | 介质归位 `medium`；国家/地区取 唱片地区/发行地区；E2E.78 断言两者不相等 |
| 5 | 书页导出多出 `国家/地区`、`流派/类型` 两列永久空 | 模型里有、页面里没有 | 从白名单删除，不再建列 |
| 6 | 去重报告对真实存档说"未发现重复" | 用 `dedupeMergedFrom` 反推合并次数，真实条目常无此字段 | 显式 `mergeTally` 计数 |
| 7 | 空方案（用户没勾任何字段）却自动补出正文/时间列 | `reconcileProfileFields` 把"空计划"当成"没表态" | 空计划视为数据损坏：产出空字段集并在 README 里说明 |
| 8 | 日记与广播共用 `bodyMarkdown/publishedAt` 时被重复"补回"，提示算两遍 | 按组各自记账 | `covered` 集合去重，共享列只报一次 |
| 9 | Notion 广播页面落到 `豆瓣日记/` 目录 | `buildDiaryPageFiles` 硬编码目录，`dir` 参数是死代码 | 按 `media` 走 `PAGE_DIRS` |
| 10 | 解析器写出词表外的 `fetchStatus:"ok"` → 归一化成 `pending` | 状态词表没打通到解析器 | 改为词表内值 |
| 11 | E2E 里"Notion 交付"断言一改就整片红 | 交付形态从单 CSV 变为按库 CSV / zip，旧断言仍找 `.notion.csv` | 新增 `notionDeliverable()` helper 接受两种形状，E2E.3/28/36/48/71 迁到新契约（**没有删任何断言**，逐条换更强的等价断言） |

## 9. 本轮我自己制造的一次事故（必须记录）

为第 9 轮新测试做插入时，我用 `text.index(anchor)` 取"第一个匹配"来定位切片边界，
而 `probe: (w) => {` 在文件里出现多次 → 一次写操作把 `test_e2e.mjs` 中间约 2,000 行
（E2E.3–E2E.63 的场景构造与断言）连带删掉。

处置：以 `HEAD` 的对应区间原样回填（不是回退到旧契约），再把本轮的新增
（helper、E2E.75/76/77/78/79、契约迁移）重新做一遍，逐条跑通。
当前 `test_e2e.mjs` 3,457 行、78 个用例全绿。教训已写进代码注释：
**批量文本替换必须先断言锚点唯一**（`assert s.count(old)==1`），不能靠 `index()` 取首个。

---

## 10. 可复核的证据

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 语法 | `node --check src/userscript-entry.js` 等 | 通过 |
| 构建 | `npm run build` | `script.js` 481.23 KB，无 ESM 残留，`script.user.js` 同步产出 |
| 接线 | `node tools/check-bundle-modules.mjs` | 接线完整（本轮把 `fetch-status`/`dedupe`/`notion-builder`/`notion-schema` 纳入必检清单与产物符号核对） |
| 单元 | `npm run test:unit` | **26 套件 / 797 通过 / 0 失败**（新增 `test_fetch_status` 13、`test_dedupe` 20、`test_notion_builder` 28 已入列） |
| 端到端 | `node test_e2e.mjs` | **78 通过 / 0 失败** |
| 静态检查 | `npm run lint` | 通过 |
| 文档一致 | `node tools/gen-notion-schema-doc.mjs --check` | 通过 |
| CI | `.github/workflows/ci.yml`（`branches: [main, 'arena/*']`，node 22） | 分支推送后自动跑 |

新夹具（文件头都写明"合成夹具，非抓包快照"，因为本环境到 douban.com 无出网）：

- `tests/fixtures/e2e/movie-detail-300001.html` —— 千与千寻：导演/编剧/主演/语言/制片国家/
  上映日期/`v:genre`/IMDb/`v:average`/`v:summary`
- `tests/fixtures/e2e/music-detail-600001.html` —— 范特西：表演者/流派/介质/出版者/
  发行时间/唱片数/唱片地区/条形码
- `tests/fixtures/e2e/movie-roles-list.html`、`music-roles-list.html` —— 无分页的单条列表页

---

## 11. 下一步（按优先级）

1. **把「豆瓣备份」共享给本会话的 Notion 集成**（§7 方案 A）。这是唯一能达成
   "以线上数据为验收"的路径；共享后我会：读五库现状 → 出 diff 报告 → 只增列不删数据 →
   按 subjectId 回填元数据 → 再出一次 diff 报告。
2. **你把两个 zip 发我**：一键备份产物 + 面板「导出诊断包」。诊断包里有本轮真实抓到的
   豆瓣页面样本（每类 ≤4 份、有体积上限），是判断"某列抓不到是页面改版还是解析器 bug"
   的唯一可靠依据。
3. 线上确认后再发布：`v2.4.0` 已提交未发布，第 9 轮的改动建议合到一次
   "线上验证通过"的发布里，避免再出现"版本号涨了、数据没变"的情况。
4. 剩余字段缺口按真实样本推进：`评分人数`（书页）、`获奖记录`（子页）、`曲目列表`
   （需要每首歌一行的模型）—— 三项都已在 schema 里带 `reason` 登记为计划中。
