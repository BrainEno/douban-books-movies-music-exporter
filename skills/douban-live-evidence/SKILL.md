---
name: douban-live-evidence
description: 在真实机器上（浏览器 + 脚本管理器 + Notion/Obsidian）为「豆瓣书影音导出工具」采集可机验的验收证据，产出标准化 evidence 目录并用仓库的 verify-evidence 自检。需要在真机跑导出、抓真实豆瓣 DOM、核对线上 Notion 数据、复现"某列是空的"这类问题时使用。全程优先用 computer-use 自动完成，人工只在无法自动取得时兜底。
---

# 豆瓣导出工具 · 真机证据采集（可重复执行的 skill）

## 0. 这个 skill 存在的理由

我（开发侧沙箱）有两个**永远无法自我证明**的东西：

1. 出网白名单里没有 `douban.com` → 我看不到真实页面，所有解析器选择器都是"按已知结构推断"。
2. 接入的 Notion 集成看不到用户的「豆瓣备份」库 → 我无法核对线上 1,810 行有没有被抓对、有没有被覆盖。

所以"验收 = 线上真实数据"这句话，只有靠**你在真机上跑、把结构化证据交回来**才能成立。
本 skill 把这个动作固化成一份机器可读的契约，避免每次靠对话现场发挥。

**硬性原则（违反即证据作废）：**

- **不许编数**。读不到就写 `"unknown"` / 留空数组 + 在 `unknowns` 里写为什么读不到。
  把"预计 90% 成功"写成 `completed: 900` 是最坏的一种错误——它让我照着假数字改代码。
- **不许把失败记成成功**。抓取失败就照实记 `failed` + 原始错误文本（逐字，别翻译别缩写）。
- **不许动用户线上数据**。除"导入新库/只增列"之外，任何删除、覆盖、批量改属性都不许做；
  要验证覆盖行为就在自己的测试库里做，并在 `observations` 里写清库名与位置。

## 1. 产物目录契约（固定形状，工具按这个名字找）

```
<EVIDENCE_ROOT>/<YYYYMMDD-HHmm>-<case-id>/
  evidence.json                 ← 索引与账本，唯一入口
  logs/console.txt              ← 浏览器控制台全文（含脚本自己的 [豆瓣备份] 日志）
  logs/network.txt              ← 网络面板：请求 URL + 状态 + 是否被风控
  zips/<run-id>.backup.zip      ← 面板「一键全量备份」产物
  zips/<run-id>.diagnostic.zip  ← 面板底部「导出诊断包」产物（含真实页面样本）
  dom/<media>-<subjectId>.html  ← 真实抓包页（outerHTML 原文，不要美化、不要删属性）
  shots/<run-id>-NN-<moment>.png ← computer-use 截图
  csv/*.csv                     ← 从 backup.zip 里解出来单独留档的每库 CSV（可选）
```

- `<EVIDENCE_ROOT>` 用用户长期保存目录（当前约定：`D:\douban-script-test-<日期>\`）。**不要删历史证据**，它是回归对比的基线。
  **证据目录必须写在仓库之外**（`.gitignore` 已防御性屏蔽 `evidence/`、`*.backup.zip`、`*.diagnostic.zip`）：
  里面含账号昵称、条目链接与几十 MB 的 DOM 原文，进 git 就是把隐私推上 GitHub。
- 所有文件路径在 `evidence.json` 里写**相对路径**（相对 evidence 根目录）。
- 目录名带时间戳，同一个 case 可以有多轮，便于对比"上一轮 0 填充、这一轮 100 填充"。

`evidence.json` 的字段含义与必填项见 `templates/evidence.example.json`（照抄结构填值即可）。
最小必填：`schemaVersion=1`、`case`、`collectedAt`、`environment`、`runs[]`、`dom.saved[]`、`notion`、`repo.checks`。

## 2. 采集流程（每一步都标了怎么自动化）

### 步骤 1 · 环境登记（自动）
读并记录：OS、浏览器与版本、脚本管理器与版本（Tampermonkey / 脚本猫 / Violentmonkey）、
已安装脚本的 `@version` 与实际安装 URL、豆瓣账号昵称与 userId、是否已登录。

> **真机事实**：脚本猫**只认 `.user.js` 结尾**的链接，裸 `.js` 不会触发安装弹窗。
> 安装/更新一律走：
> `https://github.com/BrainEno/douban-books-movies-music-exporter/raw/<REF>/script.user.js`
> 版本号不变时管理器**不会提示更新**，必须手动覆盖安装 —— 覆盖后回读 `@version` 与修改时间确认，
> 不要凭"我装了"就写进去。

### 步骤 2 · 仓库自检（自动，shell）
```
npm run build && npm run test:unit && node test_e2e.mjs && npm run lint
```
把每条命令的结果与日志文件路径写进 `repo.checks[]`（`result` 只能是 `pass`/`fail`）。
`build.mjs` 会重写 `script.js` 与 `script.user.js`；后续真机跑的就是**这份字节**。

### 步骤 3 · 真实 DOM 采集（computer-use，最高优先级）
这一项是给我做真夹具用的，价值高于任何截图。目标：

| 需要的页面 | 数量 | 说明 |
| --- | --- | --- |
| 书籍详情 | ≥3 | 含 1 本"没有装帧/页数"的（缺失字段场景） |
| 电影详情 | ≥3 | 含 1 部**没有编剧**或没有 IMDb 的 |
| 音乐详情 | ≥3 | 含 1 张**没有条形码**的 |
| 日记详情 | ≥2 | 至少 1 篇正文里带内联样式/脚本、图片或视频 |
| 广播列表 | ≥1 | 含 1 条"只有转发无本人文字"与 1 条"只有图片" |
| 人物主页 | ≥1 | 书签名/一级导航结构 |

做法（按可靠性排序）：
1. 用 computer-use 打开页面 → 执行 JS 取 `document.documentElement.outerHTML` → 原样写入
   `dom/<media>-<subjectId>.html`。**不要**用"另存为"（会丢属性、拆文件）。
2. 若浏览器控制被限流，用脚本自身的面板「导出诊断包」→ 解包 `zips/<run-id>.diagnostic.zip`
   里的 `samples/*.html`（同一批 DOM，来源可信度更高，因为它就是脚本实际请求到的内容）。
3. 出现登录墙 / 验证码 / 429 时：**也要存**，并在 `observations` 里标 `severity: blocker`。
   风控页形状对我判断熔断逻辑同样是证据。

每个文件在 `dom.saved[]` 里登记：`{media, subjectId, url, path, bytes, capturedBy: 'devtools-eval'|'diagnostic-zip'}`。
判"抓对了"的最低标准：文件里能查到该页特有的标记（书/影/音详情页有 `id="info"` 与 `property="v:average"`；
日记有正文容器）。查不到就是**没抓对**，照实写进 `unknowns`。

### 步骤 4 · 关补详情的全量备份（computer-use + 文件解析）
豆瓣个人主页 → 脚本面板 → 「一键全量备份」→ 范围对话框里**取消勾选**「补全书影音详情页」→ 开始。
完成后：
- 记下：耗时、请求数（列表/详情分别计）、下载了几个文件、状态栏文案原文。
- 解 `backup.zip`，从 `MANIFEST.json` 读 `fetchStatus`、`totals.byDir`、`dedupe`，
  并**逐库统计 CSV 行数与每一列的填充率**，写进 `counts` 与 `fieldFillRate`。
- 断言点（我这边靠它判断第 9 轮的修复是否生效）：
  - `counts.fetchStatus.pending === 0`（关着补详情不该有"排队中"）
  - `requests.detail === 0`
  - README / 完成浮层文案里出现"仅列表页 / 未补详情"这类**如实说明**，
    而不是把 skipped 说成失败。
- 截图：完成浮层 + MANIFEST 关键字段。

### 步骤 5 · 开补详情的小样本补抓（computer-use）
为免对豆瓣造成压力，**先限量**：只勾书籍 + 电影 + 音乐，条数上限 30（面板里能限就限，
不能限就手工只开 3 个类别）。跑完再核对：
- `requests.detail` 与条目数是否相称（多出来 = 重抓，写 blocker）。
- 上一轮已 `completed` 的条目**这一轮不得再请求**（把两轮的 URL 列表对比结果贴进 `observations`）。
- 逐字段填充率：`director / writers / casts / imdb / language / identifier(条形码) /
  publisherOrStudio(厂牌) / medium(介质) / binding / pages / series / originalTitle`。
  这些数字直接决定我下一步改哪个选择器，**填不出来就写 0 并说明为什么**。
- 抓取失败的条目：`fetchStatus=failed` 的条数 + 每条的 `fetchError` 原文（进 `observations`）。

### 步骤 6 · 断点与取消（computer-use）
抓 10 条左右点「停止本轮抓取」→ 关标签页 → 重新进入 → 应弹恢复对话框，
选「继续」后：已成功的条目不重抓、已抓条目仍在产物里、`visitedStarts` 不导致整类重跑。
把两轮请求 URL 差异写进 `observations`。

### 步骤 7 · 四种格式回读（自动解析优先，人工观感兜底）
同一批条目同时导出 `json / spreadsheet(csv) / xlsx / obsidian(zip) / docx`，然后：
- JSON：用 `node` 解析，核对新增字段是否真的在对象上（不是只有列名）。
- CSV/XLSX：XLSX 必须是 ZIP 字节（头 4 字节 `PK\x03\x04`）；用 SheetJS 回读表头与 5 行。
- Obsidian：解 zip，取 1 篇日记 `.md`，检查 YAML frontmatter 可被解析、
  **正文里不得出现** `<style`、`function(`、`投诉`、`var `、`#cache` 之类页面 chrome，
  来源水印每文件只出现一次。
- 若装了 Obsidian：打开 vault，截图 1 张 Bases 表格视图 + 1 张日记页（观感自动化不了的部分）。

### 步骤 8 · 线上 Notion 核对（能自动化就全自动化）
前置：把「豆瓣备份」页面 `⋯ → Connections → Add connection` 共享给开发侧的 Notion 集成，
并在 `notion.sharedWithIntegration` 写 `true`、把每个库的 `database_id` / `data_source_id` 记下来
（有了 ID，下一轮我就能自己查，不用再麻烦你）。

导入前**必须先记基线**：每库行数、你手改过的 10 条记录的 `我的评分/我的简评/标记日期` 值（写进 `notion.spotChecks`）。
导入后核对并记录：
- `rowsBefore` / `rowsAfter` 每库两个数（行数减少 = 立刻 `blocker`）。
- 列名清单（**必须纯中文**，出现 `标题 / Name` 这种双语就是没生效）。
- 视图清单（应有 4 个：表格 / 封面墙 / 按状态 / 同步排错（技术）），封面墙是否真的显示海报。
- 抽查 20 行电影/音乐：`导演/编剧/主演/IMDb` 与 `条形码/唱片厂牌/介质` 到底填了没有。
- 抽查 5 篇日记：页面里有正文（不是只有摘要列）、只有一个发布时间、没有页面脚本/样式。
- `spotChecks` 里你手改过的值**没被脚本覆盖**（`changedByScript: false`）。

取数方式优先级：**Notion API/集成查询 > computer-use 浏览器截图 + 页面文本 > 人工目测**。
截图作为佐证附上，但 `rowsAfter` 这类数字必须来自可读回的来源（API 返回值或导出 CSV 行计数）。

### 步骤 9 · 自检（自动，必须在交付前跑通）
```
node tools/verify-evidence.mjs <EVIDENCE_ROOT>/<目录>
```
- `FAIL` = 证据本身不成立（文件缺失、账目自相矛盾、线上行数变少、声明与 zip 不符），**必须修完再交**。
- `WARN` = 证据成立但暴露产品缺陷（例如某列填充率 0%）—— 这正是我要的东西，**不要为了让 WARN 消失去改数据**。
- 也可以 `npm run evidence:check -- <目录>`。

## 3. 交回给开发侧的东西

一条消息里给：
1. `verify-evidence` 的输出全文（PASS/FAIL/WARN 表）。
2. `evidence.json` 本体。
3. 体积允许的话附上 `zips/*.zip`；`dom/*.html` 若太大，先给 `dom.saved[]` 清单 + 其中 3 份原文。
4. 一句话结论：**哪一列在真机上仍然抓不到**（这是下一轮开发的第一优先级输入）。

## 4. 下一轮怎么复用

同一份 skill，换 `case-id` 与重点即可。建议的后续 case：
- `round10-selector-fix`：只针对上一轮填充率 0% 的列，重跑步骤 3 + 5 + 8。
- `round11-migration`：线上迁移（只增列 + 回填元数据），重点跑步骤 8 的 spotChecks。
- `release-candidate`：合并 main 后从 `raw/main/script.user.js` 装一次，重跑全部步骤并确认自动更新链路。

## 5. 已知真机事实（别再重新试一遍）

- 脚本猫只认 `.user.js`；`chrome-extension://` 页面在该自动化环境里点不动（会被拦）。
- 豆瓣广播分页链接**可能不带 `start=`**，页码要从脚本自己的游标看。
- 全量备份一次能往 localStorage 塞几十 MB，配额被拒是**正常路径**，不是崩溃。
- 风控表现：需要登录 / 验证码 / 429，脚本会熔断停发但已抓数据照常交付 —— 这要单独跑一次验证（步骤 4 里故意快速连点翻页即可复现）。

## 6. computer-use 的取数配方（把"人工验收"降到最低）

| 要拿的东西 | 自动化做法（按优先级） |
| --- | --- |
| 真实豆瓣 DOM | ① 页面里执行 JS 取 `document.documentElement.outerHTML` 直接落盘（**首选**，属性一字不漏）；② 面板「导出诊断包」的 `samples/*.html`；③ 最后才是"另存网页"（会丢属性，必须标注 `capturedBy:"manual-save"`） |
| 面板/浮层文案 | `document.getElementById('douban-media-export-status').innerText` 取原文，别手抄 |
| 下载落地路径 | 浏览器下载目录按文件名+时间戳定位，复制进 `zips/`，记 `bytes` |
| 产物内容 | 不要截图读数：用 node 解 zip（仓库自带 `parseZip`/`zipEntryText`）后取 `MANIFEST.json` 与 CSV 行计数 |
| Notion 行数 | ① Notion API/集成查询；② 库页面 `⋯ → Export` 后数行；③ 截图只作佐证 |
| Notion 列名与视图 | 视图工具栏文本 + 属性面板文本一起取（截图 OCR 不可靠，能取 DOM/API 就别 OCR） |
| Obsidian 观感 | 打开 vault 截图 Bases 表格视图 + 1 篇日记页；正文纯度用文件文本判断，不靠肉眼看 |
| 风控/登录墙 | 出现就存页 + 记 `observations(blocker)`，不要跳过——熔断逻辑同样要证据 |

两个**已知会失败**的自动化路径，别浪费时间重试：
`chrome-extension://` 页面在部分自动化环境里点不动；`raw` 的 `.js`（非 `.user.js`）链接不触发安装。
