# 豆瓣账户备份工具（多格式版：CSV / Notion / Obsidian Markdown / Excel XLSX / JSON）

一个用于 **备份豆瓣个人账户数据** 的 Userscript。它会自己翻页、抓详情页补全信息，并把结果导出成多种格式，
适合整理个人目录、迁移到 Notion / Obsidian，或者在账号还能打开的时候留一份能自证的归档。

**想一次性备份全部资料，就用面板顶部的「一键全量备份」**：勾选范围 → 一次跑完书籍 / 电影 / 音乐 / 日记 / 广播 →
只交付**一个 zip**，里面附带 `MANIFEST.json` 记录这次到底备了什么、有没有没抓完的部分。
需要单独处理某一类时，再用下面按类别的导出按钮。

脚本支持多语言条目（含日语等），并在导出前提供**字段预选**和**格式预选**，可勾选只导出需要的列和文件格式。
全程在本地浏览器里运行：不上传数据、不需要账号密码、不接任何第三方服务。

---

## 功能特性

- **一键全量备份**（v2.2 新增）：
  - 一次把书籍（想读 / 在读 / 读过）、电影（想看 / 在看 / 看过）、音乐（想听 / 在听 / 听过）、日记、广播全部抓完
  - **开始之前就能选收藏状态**（每类媒体一组，可只勾一档、也可任意组合）：没勾的那一档一个请求都不发，
    不是"全抓回来再丢"；某一档你本来就没标东西时会如实写「该收藏状态下没有条目」，不会被当成抓取失败
  - **只下载一个 zip**，内部按类别分目录，每类各出一套所选格式
  - 附 `MANIFEST.json` 备份清单：备了什么、每类多少条、哪个类别断在第几页、有没有读不到的条目
  - 单个类别失败不会带走整轮备份；撞上登录 / 安全验证会立刻熔断后续类别并保留断点
  - 中途可以停止；再点一次从上次停下的类别与页码继续
  - 可选是否补抓详情页（作者 / 出版社 / ISBN / IMDb / 简介等）
- **导出方案（Profiles）**（v2.3 新增）：把"这一次导出了什么"固化成可复用的方案，最多 20 套
  - 每套方案记住：**导出哪些字段、哪几种格式、备份哪些类别、时间范围、要不要补抓详情页、自定义列名**
  - 面板顶部常驻一行「导出方案」，实时说明当前方案会产出什么（如 `2/35 字段 · Notion CSV · 2024 年 · 不补详情页`）
  - 勾选**「按方案直接导出」**后进入懒人路径：点按钮 → 等结果，一个确认框都不弹
  - 不勾它，方案只作为**预选值**填进确认框——逐项确认的老路径永远保留，随时能临时改
  - 内置「默认方案」不可删改、永远排在下拉第一项：不用方案的人得到和 v2.2 完全一样的结果
  - 方案可导出成 JSON 文件、跨浏览器导入（导入后一律换新 id，不会顶掉你本地的方案）
- **自定义列名**（v2.3 新增）：把 `title` 改成「书名」、`publishedAt` 改成「标记时间」，
  表格 CSV / Notion CSV / XLSX 三份产物的表头一起改；改完撞名自动加序号（`评分 (2)`），
  底层字段 key 不动，Notion 已有的属性映射不受影响
- **本地断点存档可见、可清理**（v2.2 新增）：个人主页浮窗底部列出当前存了几份断点、
  各多少条目、有没有待补抓 / 未跑完的备份任务、大约占多少空间，可逐份清理，
  读不出来的坏存档也能一键清掉（不会伪装成"没有存档"）
- 支持按类别单独导出：
  - 豆瓣书籍（想读 / 在读 / 读过）
  - 豆瓣电影（想看 / 在看 / 看过）
  - 豆瓣音乐（想听 / 在听 / 听过）
  - 豆瓣日记（个人主页与日记列表页入口）
  - **豆瓣广播（动态时间线）**：正文、图片、视频链接、转播、关联的书影音卡片、内嵌链接与互动数
- 广播导出支持**时间范围筛选**（全部时间 / 指定年份 / 最近一年 / 最近三年 / 自定义起止日期），
  筛选发生在数据层：交给导出构造器的集合本身就是筛过的，六种格式不可能出现"只有某一种漏了筛"
- 支持导出三种收藏状态（v2.4 起补齐中间档）：
  - 想读 / 在读 / 读过、想看 / 在看 / 看过、想听 / 在听 / 听过
  - **导出时还能再筛一次**：已经抓全了想只导「想读 + 读过」，直接在交付前勾选即可，
    不会重新抓取，也不会改动本地断点存档（换一种组合随时可以再导）
- 自动翻页抓取完整目录
- 自动访问详情页补充字段
- 导出前自动排序，便于在 Notion 中归档查看
- 导出前**字段预选**，勾选只导出需要的列（标题/Name 为必需字段，不可取消）
- 导出前**格式预选**，勾选要生成的文件格式（表格 CSV / Notion CSV / Obsidian Markdown / Excel XLSX / Word DOCX / JSON，可多选）
- 同时生成：
  - 普通表格 CSV（带 UTF-8 BOM，Excel 打开中文不乱码）
  - Notion 专用 CSV（带 UTF-8 BOM，Notion 会自动剥离 BOM）
  - Obsidian Markdown（带 YAML frontmatter，适合知识库归档；日记与广播每篇生成独立 Markdown 文件，多篇自动打成一个 `.obsidian.zip`）
  - Excel XLSX（真正的 Excel 二进制格式，可被 Excel / Numbers / Google Sheets / SheetJS 等真实解析库打开）
  - Word 文档 DOCX（日记按月份分节、广播按时间线分节，可被 mammoth 等真实读取库解析）
  - JSON 备份文件
- 多语言条目支持（含日语、繁体中文），自动检测编码异常并标记
- CSV 公式注入防护（以 =、+、-、@ 开头的单元格前置制表符）
- 导出进度断点恢复（浏览器刷新/意外关闭后可继续，不重复抓取已完成条目）
- 合规请求节流：请求间隔限速、尊重 Retry-After 响应头、遇到验证和限流自动停止，避免给豆瓣服务器造成负担

---

## 导出后的排序规则

为了更适合在 Notion 中查看与整理，脚本会在导出前按以下顺序排序：

1. 创作者（作者 / 导演 / 表演者）
2. 国家 / 地区
3. 年份
4. 标题

这会让数据在导入 Notion 后更适合继续分组、排序和筛选。

---

## 导出字段

不同媒介会尽量统一到同一套结构中，常见字段包括：

- 类型
- 标记状态
- 标题
- 创作者
- 国家 / 地区
- 豆瓣评分
- 我的评分
- 标记日期
- 发行 / 出版日期
- 年份
- 出版社 / 制片地区 / 厂牌
- ISBN / 条形码 / IMDb
- 定价
- 类型 / 流派
- 简评
- 摘要
- 封面链接
- 豆瓣链接
- Subject ID
- 原始信息（JSON 字符串）

导出广播时会额外出现这些列（只在本次条目里真的有广播时才加入，
纯书影音导出不会有成排的空广播列）：

- 广播内容 / Body（Markdown 正文）
- 动态类型 / Activity（说句话、发照片、推荐网页、转播、标记图书…）
- 发布时间 / Published At（统一成 UTC ISO；页面按北京时间 UTC+8 解读）
- 广播 ID / Broadcast ID（`data-sid`，去重与回溯用）
- 转播来源 / Repost Of（`转播自 @某人 — 原文摘要 — 原文直链`）
- 关联条目 / Subject（广播里标记的书影音卡片：标题 / 评分 / 摘要）
- 图片 / 视频 / 内嵌链接（保留原始链接，不下载文件）
- 可见性 / Visibility（`deleted` 表示原帖已删除、`unavailable` 表示抓取失败）

Notion 专用 CSV 还会额外包含一些便于排序的列，例如：

- `Archive Sort Creator`
- `Archive Sort Country`
- `Archive Sort Year`

---

## 支持页面

脚本可在以下页面工作：

### 个人主页入口
- `https://www.douban.com/people/<你的ID>/`

### 书籍
- `https://book.douban.com/people/<你的ID>/collect`
- `https://book.douban.com/people/<你的ID>/wish`

### 电影
- `https://movie.douban.com/people/<你的ID>/collect`
- `https://movie.douban.com/people/<你的ID>/wish`

### 音乐
- `https://music.douban.com/people/<你的ID>/collect`
- `https://music.douban.com/people/<你的ID>/wish`

### 豆列 / 书单
- `https://www.douban.com/doulist/<豆列ID>/`

### 广播（动态）
- `https://www.douban.com/people/<你的ID>/statuses`
- 入口：个人主页浮窗里的「导出我的广播」按钮，或直接打开上面的地址后用浮窗选择时间范围
- 需要登录才能看到自己的广播；被登录页 / 安全验证拦住时脚本会**停止翻页并保留存档**，
  而不是把"看不见"当成"没有广播"

---

## 安装方法

### 方式 A：从脚本托管平台安装（推荐，可自动更新）

**当前状态：尚未上架。** 本仓库的开发环境访问不到 GreasyFork / OpenUserJS（出网被限制），
所以"点提交"这一步必须由脚本作者或你在浏览器里完成一次。已发布的是 GitHub 侧：
**v2.3.0 正式版**（<https://github.com/BrainEno/douban-books-movies-music-exporter/releases/tag/v2.3.0>），
上一版是 [v2.2.0](https://github.com/BrainEno/douban-books-movies-music-exporter/releases/tag/v2.2.0)。

上架后这里会写成"在 GreasyFork 搜索「豆瓣个人资料备份」→ 点安装"。逐项字段、可直接粘贴的
中英文描述、以及上架后要做的更新流程见 [`docs/PUBLISHING.md`](docs/PUBLISHING.md)。

### 方式 B：从本仓库安装

1. 浏览器先装好任意一种 Userscript 管理器：**Tampermonkey**、**Violentmonkey**（建议 Chrome / Firefox / Edge；
   Safari 上 Violentmonkey 也可用）。
2. **打开 `.user.js` 结尾的那条直链**（真机实测：脚本猫只认这个后缀，打开 `…/raw/main/script.js`
   只会显示纯文本，不弹安装页；Tampermonkey 两种都能弹，所以这条差异很容易被忽略）：
   - 跟随最新：`https://github.com/BrainEno/douban-books-movies-music-exporter/raw/main/script.user.js`
   - 固定版本（想留在某一个版本不自动跟进）：
     `https://github.com/BrainEno/douban-books-movies-music-exporter/raw/v2.3.0/script.user.js`
3. 管理器识别到脚本头部后会弹出安装页，点「安装」。
   - 已经装了 `script.js`（无后缀版）的用户不用重装：从下一版起头部带了
     `@updateURL` / `@downloadURL`（都指向上面的 `.user.js`），管理器会自己升级。
   - 老版本（≤ v2.3.0）没有更新通道，只能手动重装一次。
   - 万一只能拿到 `script.js`：在管理器里「新建脚本 → 整段粘贴 → 保存」同样可用，
     只是以后每次发布都要再粘一次。
4. 仓库里 `script.js` 与 `script.user.js` 是**同一份构建产物的两个文件名**（`npm run build`
   同时写出），内容逐字节一致，不存在"哪个更新得更慢"的问题。

### 方式 C：本地开发构建

```bash
npm ci
npm run build     # 产出 script.js（校验 @version 与 package.json 一致）
npm test          # 单元 + 端到端
```

---

## 使用方法

1. 打开你的豆瓣个人主页。
2. 页面右下角会出现导出面板。
   （也可以在任意被支持的页面 URL 后面加 `?dexport=1` 强制展开面板；
   旧标记 `?douban_media_export=1` 仍会识别一个版本，用于兼容已经存档/分享出去的链接。）
3. 选择导出格式：
   - 全部导出（表格 CSV + Notion CSV + Obsidian Markdown + Excel XLSX + JSON）
   - 只导出表格 CSV
   - 只导出 Notion CSV
   - 只导出 Obsidian Markdown
   - 只导出 Excel XLSX
   - 只导出 JSON
4. 点击对应按钮开始导出：
   - 导出读过的书 / 想读
   - 导出看过的片 / 想看
   - 导出听过的碟 / 想听
5. 脚本会自动翻页并抓取详情页信息。
6. 在下载前会弹出**字段预选**对话框，勾选要导出的列，取消勾选不需要的字段，然后点击"确认导出"。
7. 完成后会自动下载文件。

### 导出广播（动态）

1. 打开 `https://www.douban.com/people/<你的ID>/statuses`（或从个人主页浮窗点「导出我的广播」）。
2. 浮窗里选**时间范围**：全部时间 / 最近一年 / 最近三年 / 指定年份 / 自定义起止日期
   （自定义支持只填起始或只填结束；日期可按 `2024-05-01`、`2024/5/1`、`2024年5月1日`、`20240501` 写）。
3. 选格式后确认，脚本逐页收集并显示进度（已收集多少条、其中多少在范围内、无时间与抓取失败各多少）。
4. 中途可点「停止本轮抓取」：已收集的条目会保留在存档里，下次进入同一页面可继续。
5. 翻到最后一页、或连续两页的条目都早于起始日期时自动停止翻页并开始导出；
   早停会在提示里带上判定依据，方便你判断"是没翻完还是翻到底了"。

范围写得无法解析（例如 `2023-02-31`、起始晚于结束）时脚本**先停下来问**，
不会带着一个失效的筛选器跑完几百页再告诉你范围没生效。

### 导出方案：要自定义的人有得选，懒人零配置

面板顶部那一行「导出方案」有三样东西：方案下拉、一行摘要、`按方案直接导出` 勾选框。

**默认状态（没存过任何方案）**：下拉里只有内置「默认方案」，摘要写着
`内置默认 · 全部字段 · 全部格式 · 全部时间 · 补抓详情页`，导出行为和 v2.2 一模一样——
照样弹字段确认、照样弹格式确认。**不碰这一行的人不会感觉到这个功能存在过。**

**要定制**：`管理方案…` → 新建，勾字段 / 格式 / 类别 / 时间范围 / 是否补抓详情页；
`改列名…` 单独给这一套方案起表头名。存好之后：

- 摘要立刻换成这套方案的口径，并说清**下一次导出会少几列、少几种文件**；
- 勾上 `按方案直接导出`：点导出按钮后**不再弹任何确认框**，产物就是方案里那几列那几份文件；
- 不勾：确认框照旧出现，只是**默认勾选项来自方案**（提示条会写明「已按方案预置」，
  你在对话框里的改动只影响本次，不会写回方案）；
- 格式对话框里还有个 `存为方案…` 按钮：勾完这一次顺手固化，不用导出完再去别处找入口。

方案里引用的字段/格式如果在新版本里被删掉了，脚本**不会留一列空值**：
它会把无效项剔掉、按剩下的继续，并在摘要与控制台里说明"剔除了哪几项"。
如果剔除后一个都不剩，则整体回退到"全部"——宁可多导，绝不静默少导。

备份跑完后，`MANIFEST.json` 与 `README.txt` 会记下这次用的是哪套方案：
半年后看到一份只有 4 列的备份，第一反应应该是"当时用了轻量方案"，而不是"脚本吃了我数据"。

方案是在**某一个媒体页面上**建的，而字段勾选的记忆是跨媒体共用的同一个键。
真机上撞过的后果：在日记页勾了 30/30 之后跑一键备份，那份选择被原样套到广播上，
广播真正有的 `广播ID` / `动态类型` / `转播来源` / `关联条目` / `可见性` 就没了——
而数据其实抓到了，只躺在同目录的 JSON 里。所以打包前会**按类别重新对账一次**：

- 方案看起来是"全都要"（覆盖了绝大多数通用列）→ 把这一类别的专属列补回来；
- 方案明显是轻量取舍（只勾了几列）→ 尊重它，只强行保留正文与发布时间（丢了就等于没备份内容），
  其余照你说的省略；
- 两种情况都在清单 `fieldAudit`、包内 `README.txt` 和完成提示里写明"补了哪几列 / 省了哪几列"，
  **绝不静默改动你的选择**。别的类别有的列不会被塞进这一类（书表里不会出现广播正文列）。

> 方案只存在你浏览器的 `localStorage` 里（键名 `douban_media_export_pref:profiles`），
> 和断点存档分开存放——所以「清理本地断点存档」不会误删你的方案，反之亦然。

### 一键全量备份

1. 打开你自己的豆瓣个人主页 `https://www.douban.com/people/<你的ID>/`（需要已登录，才能看到自己的全部记录）。
2. 浮窗顶部「一键全量备份」区块里选**时间范围**（只作用于日记与广播；书影音按标记时间全量抓）。
3. 点「开始一键全量备份」→ 对话框里**按媒体勾选收藏状态**（书籍 / 电影 / 音乐各一组，
   组内有「全选 / 全不选 / 反选」；一个都不勾时「开始备份」点不动并会写明原因），
   以及**是否补抓详情页**：
   - 补抓会更完整（作者 / 出版社 / ISBN / IMDb / 简介 / 演职员），但每个条目多一次请求，
     几百条要等十几到几十分钟；
   - 不勾则只备份列表页能看到的信息，快很多。
4. 脚本在当前页面内依次翻完各类别（不会跳走），浮窗实时显示进度；可随时点「停止本轮抓取」。
5. 抓完后照例确认字段与格式，再确认**这一次要交付哪些收藏状态**（默认全给；筛掉的东西仍留在
   本地存档里，不会被删除），最后**只下载一个 zip**。
6. 若面板上勾了 `按方案直接导出`，方案里的**类别 / 时间范围 / 是否补抓详情页**直接作为本轮范围
   （那个选范围的对话框不再出现，字段与格式对话框也一并跳过）；没勾就照旧弹窗确认，方案只作预填。
7. 中途关掉了浏览器 / 网络断了？再点一次同一个按钮，脚本会问你要不要「继续抓取未完成部分」，
   已完成的类别不会重抓。若只想把上次抓到的结果重新打包，选「直接打包上次的结果」（不再发请求）。
8. 浮窗底部「本地断点存档」列出脚本在你浏览器里留下的存档（类别、条数、待补抓、体积、年龄），
   可逐份清理，也可一键清掉读不出来的坏存档；备份全部成功后会自动清掉那份备份存档。

> 需要管理器允许跨域请求：脚本在 `www.douban.com` 页面里向 `book/movie/music.douban.com` 取列表页。
> Tampermonkey / Violentmonkey 默认允许（头部已声明 `@connect`）；若你的管理器开了严格模式，
> 会在控制台报跨域被拒——把该站点的脚本权限设为允许即可。

---

## 导入 Notion

导出的 `*.notion.csv` 可以直接用于导入 Notion。

推荐流程：

1. 打开 Notion
2. 新建一个数据库或页面
3. 选择 **Import**
4. 选择 `CSV`
5. 选中导出的 `*.notion.csv`

导入后可在 Notion 中按以下列继续整理：

- `Media Type`
- `Status`
- `Creator`
- `Country / Region`
- `Archive Sort Year`

---

---

## 导入 Obsidian

导出勾选 **Obsidian Markdown** 会拿到一个 `.obsidian.zip`。**不需要安装任何插件**：
Obsidian 1.9+ 自带的 Bases（表格视图）与 Properties（属性）就是为这种数据准备的。

1. 关闭 Obsidian，把 `douban-markdown/` 目录里的**全部内容**复制进 vault 根目录，重开 Obsidian。
2. 双击 `Douban/豆瓣书籍.base`（另有 `豆瓣影视.base`、`豆瓣音乐.base`）——这就是一张表格：
   一行一个条目，列名是中文（标记状态 / 我的评分 / 豆瓣评分 / 创作者 …）。
   视图左上角可切换「全部 / 按状态分组 / 封面墙」，点任意一行进入该条目的独立笔记。
3. 想要封面墙：切到 **Cards** 视图 → 视图设置 → **Image property** 选 `cover`。
4. 装了 Dataview 的话，同样能直接查这些属性：

   ````markdown
   ```dataview
   TABLE status AS 状态, my_rating AS 我的评分, creators AS 创作者
   FROM "Douban"
   WHERE media_type = "book" AND status = "已读"
   SORT my_rating DESC
   ```
   ````

### 属性一览（写在每篇笔记的 YAML 里）

| 属性 | 含义 | 类型 |
| --- | --- | --- |
| `title` / `media_type` / `douban_id` / `douban_url` | 标题、`book\|movie\|music\|note\|broadcast`、条目 ID、原页链接 | 文本 |
| `status` | 标记状态（想读 / 在读 / 已读 / 看过 …） | 文本 |
| `my_rating` | 我打的分（1–5），**数字**，可排序、可求平均 | 数字 |
| `douban_rating` | 豆瓣评分（10 分制），数字 | 数字 |
| `creators` / `author` / `genre` / `tags` | 创作者、作者、流派、标签 | 列表 |
| `year` / `marked_at` / `date_text` | 年份（数字）、标记日期、发行/出版日期 | 数字 / 文本 |
| `cover` | 封面图 URL（Cards 视图的图片属性） | 文本 |
| `export_source` / `export_time` | 生成工具与时间（整篇只出现一次） | 文本 |

正文里评分会渲染成 `★★★★☆ 4/5` 这样带星级的样式，简评与内容简介保持原文，
只转义真正会破坏排版的字符（`[ ] * _ ` | <` 与行首 `#`），所以中文简评不会再被反斜杠淹没。
过程字段（`fetchStatus: pending`、`encodingStatus` 等）不进笔记正文，
需要排查抓取情况时看同批的 `.json` / `.csv`。

> 旧版（≤ v2.3.0）把书影音合并成一个 `douban-other-*.obsidian.md`，
> 表格里只有一行、每条还重复刷一遍「来源 / 抓取状态」。重跑一次导出即可换成上面的形态。

## 一键全量备份的输出

交付物是**一个** `douban-backup-YYYY-MM-DD.zip`，解压后：

```
douban-backup-YYYY-MM-DD/
  books/       tables/（CSV、Notion CSV、XLSX） documents/ data/ markdown/
  movies/      同上
  music/       同上
  notes/       同上
  broadcasts/  同上
MANIFEST.json  本次备份的清单
README.txt     人类可读版说明
```

`MANIFEST.json` 关心这几位：

| 字段 | 含义 |
| --- | --- |
| `incomplete` | `true` 表示**还有能补而没补的部分**：有类别没跑完、或有条目是因网络/风控没抓下来 |
| `tasks[]` | 每个类别的状态（`done` / `partial` / `failed` / `skipped`）、抓了几页、多少条、停在哪、失败原因；`pages`/`items` 是**累计**（跨多轮续跑），`runPages`/`runItems` 是**本轮新增**，`maxPages`/`maxItems` 是当时生效的上限 |
| `totals.byMedia` / `totals.byDir` | 条目数统计，与 zip 里的目录一一对应 |
| `totals.fetchFailed` | 抓不到内容的条数（含下面两类，别一看到就重跑） |
| `totals.fetchFailedKinds` / `totals.unreadable` | 上面的失败里有多少是 `permanent`（原帖已删除 / 仅作者本人可见 / 帖子本来就是空壳，**重跑也拿不回来**）、多少是 `retryable`（下次运行确实能补上） |
| `totals.undated` | 没有日期的条数 |
| `fetchStatus` | 书影音「详情页补抓」这本账（`scope: subject-detail`）：五值计数、成功率、失败原因排行，以及一句说明为什么元数据是空的 |
| `contentFetch` | 日记 / 广播的内容这本账（它们不走书影音详情页，所以不在 `fetchStatus` 里）：有内容 / 抓不到 / 抓不到的原因分布 |
| `countAudit.rows[]` | 每个类别的 `parsed`（解析到多少）→ `stored`（进存档多少，跨页重复在这里被去掉）→ `delivered`（这次交付多少行），三段差额分开列；`unaccounted != 0` 才是真的对不上账 |
| `fieldAudit` | 导出方案的字段勾选是**按类别重新对账**后的结果：`autoFilled` 是本轮补回来的专属列，`omitted` 是按你的方案省略的列 |
| `files[]` | 包内每个文件的真实字节数（含清单自己） |

带 `partial` / `failed` 时，状态栏会提示「再点一次从断点继续」，并且**不会清空存档**。
原帖已删除 / 仅作者可见的条目不算"没备完"：它们会被单独列进 `totals.unreadable`，
清单与 `README.txt` 会写清"重跑也不会带回内容"，免得为一堆抓不回来的帖子反复重跑整轮备份。

## 文件输出说明（按类别单独导出）

脚本通常会生成以下文件：

- `douban-book-collect-YYYYMMDD.csv`
- `douban-book-collect-YYYYMMDD.notion.csv`
- `douban-book-collect-YYYYMMDD.obsidian.zip`（Obsidian 文件包：一条一篇 `.md` + `.base` 表格视图 + `README.txt`）
- `douban-book-collect-YYYYMMDD.xlsx`
- `douban-book-collect-YYYYMMDD.json`

电影和音乐同理。

### 各文件用途

- `.csv`
  - 普通表格查看
  - 适合 Excel / Numbers / Google Sheets
- `.notion.csv`
  - 适合直接导入 Notion
- `.obsidian.zip`
  - Obsidian 文件包，解压后整个目录丢进 vault 即可（详见下一节「导入 Obsidian」）
  - **一个条目 / 一篇日记 / 一条广播 = 一个 `.md`**，顶部是 YAML 属性（Properties）
  - 书影音按类型分目录：`Douban/书`、`Douban/影`、`Douban/音`，并各带一个 `.base` 表格视图
  - 日记文件名包含日记 ID、广播文件名包含日期与广播 ID，重名条目自动加 ID 后缀，不会互相覆盖
- `.xlsx`
  - 真正的 Excel 二进制格式
  - 可被 Excel / Numbers / Google Sheets / SheetJS 等真实解析库打开
  - 非 CSV 伪装，支持公式注入防护和中文/日文特殊字符
- `.json`
  - 作为完整原始备份
  - 便于后续重新清洗或写转换脚本

---

## CSV 编码与安全说明

### UTF-8 BOM

导出的 CSV 文件均以 UTF-8 BOM (`\\uFEFF`) 开头：

- **Excel**：BOM 使 Excel（尤其是 Windows 版）能正确识别 UTF-8 编码，打开时中文/日文不会乱码。
- **Notion**：Notion 的 CSV 导入器会自动剥离 BOM，不会把 BOM 计入第一个表头，因此不会导致列错位。

### 公式注入防护

以 `=`、`+`、`-`、`@` 开头的单元格内容，会在 **CSV / TSV** 导出时前置一个制表符（`\\t`），防止 Excel / Numbers / Google Sheets 将其解释为公式执行。制表符在电子表格中不可见，不影响数据内容。

**XLSX 不做任何前缀处理**：XLSX 的文本单元格使用共享字符串类型（`t="s"`），格式本身带类型信息，
电子表格软件不会把字符串求值为公式。旧实现给这类值前面补了一个 `'`（如 `=1+1` → `'=1+1`），
读回来时引号被当成数据的一部分，会把以 `-` 开头的书名/片名和 ISBN 写坏，属于数据损坏，已移除。

### 二进制 XLSX 的下载内容

`buildXlsx()` 返回 ZIP 字节（`Uint8Array`），下载时以 `new Blob([bytes])` 原样写出。
历史实现返回的是 `data:...;base64,xxx` 字符串，于是落盘的 `.xlsx` 实际是一段 base64 纯文本，
Excel / Numbers / WPS 都打不开。现在由 `test_e2e.mjs` 的 E2E.20 与 `test_xlsx.mjs` 的 X.13 守住
（断言 Blob 字节以 ZIP 魔数 `PK\x03\x04` 开头，且不是 `data:` 文本）。

### 编码异常检测

脚本会检测抓取到的标题等文本是否包含 Unicode 替换字符（`\\uFFFD`）等编码异常标记。如发现异常，条目会在 JSON 和 CSV 中通过 `encodingStatus` 字段标记为 `suspected-mojibake`，原始数据仍完整保留。

---

## 导出恢复说明

脚本将导出进度保存在浏览器的 `localStorage` 中。如果在导出过程中浏览器被刷新或意外关闭：

- 重新打开对应页面并点击导出按钮，脚本会检测到已有进度。
- 已成功抓取的条目不会重复请求详情页。
- 失败的条目会保留错误信息，可在下次导出时重新尝试。
- 个人主页浮窗底部的「本地断点存档」会列出所有存档，可逐份清理；
  备份全部成功后脚本会自动清掉那份备份存档，不会长期占着浏览器配额。

### 查看与清理本地存档

存档键形如 `douban_media_export_state:<来源ID>:<类别>:<模式>`。面板会显示
`类别 · 模式 · 条目数 · 待补抓数 · 未完成备份任务数 · 存档档位 · 体积`，并按更新时间倒序。

- 「清理」只删这一份存档，会二次确认；已下载的文件不受影响。
- 超过 7 天的存档会标出来，避免拿半年前的进度当新数据用。
- 解析失败的存档单独计数并提供「清掉读不出来的」，不会静默忽略。

### 存档空间不足时的行为

浏览器对每个站点的 `localStorage` 有容量上限（常见约 5 MB），条目多、日记正文长的时候
断点存档本身可能写不进去。脚本按**体积分三级**写入，写不下就自动降级，而不是中断导出：

| 级别 | 保存内容 | 典型大小 |
|---|---|---|
| `full` | 全部字段（含日记正文、原始信息） | 最大 |
| `lite` | 只留恢复进度所需字段（ID、链接、抓取状态、错误摘要） | 中 |
| `minimal` | 每条目仅 `media` / `subjectId` / 截断后的 `title` / `link` / 抓取状态 | 最小 |

三级都写不进去（或该站点 `localStorage` 完全不可用，例如隐私模式）时：

- **导出照常完成**，内存里的抓取结果不受影响，文件内容与无配额问题时一致；
- 只记录一次告警，不会为每个条目重复弹窗；
- 面板状态里会显示存档降级/失败的提示，刷新页面后不能续传，需要重跑。

---

## 适合的使用场景

- 将豆瓣目录迁移到 Notion
- 备份豆瓣书影音数据
- 建立自己的书影音数据库
- 做个人阅读 / 观影 / 听音档案
- 后续接入其他知识管理工具

---

## 已知限制

- 豆瓣页面结构如果发生变化，脚本可能需要更新选择器。
- 个别条目详情页字段不完整时，导出结果也会不完整。
- 音乐、电影、书籍三类详情页结构并不完全一致，因此部分字段会因类型不同而为空。
- 导出大量条目时需要等待一段时间，因为脚本会逐页并访问详情页抓取信息。
- 广播列表页的可见时间是**相对文字**（「昨天」「11月2日」），绝对时间取自 `span.created_at` 的
  `title` / `data-time`。若某个页面两处都缺失，该条广播会被标记为"时间未知"：
  时间筛选默认排除它，但会在提示里明确报出条数（不会静默丢内容）。
- 广播正文只存在于列表页（没有可回补的详情页），因此断点存档降级到 lite/minimal 档时
  正文会**截断保留**并打上 `bodyTruncated` 标记，而不是整段丢掉。
- 一键全量备份的翻页守卫只跟随**同源且同一用户**的「下一页」链接。若豆瓣把分页链接渲染成
  别人的主页或别的域名，脚本会停在该类别并把原因写进 `MANIFEST.json`（宁可少备，也不要把别人的条目当成你的）。
- 单类别**每一轮**默认上限 300 页 / 6000 条（真机上有 3,140 条广播的账号在旧值 120 页上永远备不完：
  累计页数早就越线，之后每轮只多翻一页）。触到上限会停下并在清单里标为 `partial`，
  停止原因写的是「本轮已翻满 300 页…再点一次会从下一页接着抓」——
  **再点一次「一键全量备份」会从上一页的下一页接着跑**，已抓到的条目按 ID 去重，不会重抓也不会变成两条。
- 一键备份会在**当前标签页**里累积全部条目再打包，占用的是浏览器内存。几千条通常没问题；
  上万条建议改用按类别单独导出。
- 跨域抓取依赖 `GM_xmlhttpRequest`：Tampermonkey / Violentmonkey 都支持；
  某些管理器的"严格跨域"设置需要手动放行。
- **广播与备份的列表选择器尚未在登录后的真实豆瓣页面上验证过**：本轮开发环境无法访问 douban.com，
  列表结构是从多个开源广播导出器与 RSSHub 的记录交叉印证后构造的。
  真实页面若结构不同，脚本会报「未识别到广播列表结构」并保留存档（不会产出空文件冒充成功），
  此时请把页面结构反馈给维护者更新选择器。详见 `CODE_REVIEW.md` 第 10、11 节。
  一键全量备份与导出方案的端到端场景（`test_e2e.mjs` E2E.57 ~ E2E.70）用的是**按同一结构手工构造的夹具**，
  能证明编排、失败隔离、熔断、断点续跑、单包交付、方案驱动导出这些行为成立，但**不能代替真机验证**。
- 导出方案只存在浏览器的 `localStorage` 里，**不跟着 zip 一起备份**：换浏览器或清了站点数据方案就没了，
  重要方案请事先用「管理方案… → 导出 JSON」存一份文件（导入时一律换新 id，不会覆盖你本地的方案）。
- 方案按 **id** 引用字段与格式：某列将来被改名或删除，旧方案不会崩，那一列会按"已失效"剔除并在摘要里说明
  （宁可说明，也不拿一个不存在的列去导出）；若全部失效则整体回退"不限"。

---

## 隐私说明

此脚本仅在你的浏览器本地运行，用于读取你当前可见的豆瓣页面并导出数据。  
不会主动上传你的数据到第三方服务器。

---

## 仓库文件

- `script.js`：最终可安装的 Userscript 构建产物（单文件，无 ESM import）
- `src/userscript-entry.js`：Userscript 源代码入口，显式导入 src/note-parser.mjs 和 src/xlsx-builder.mjs
- `src/note-parser.mjs`：日记解析模块，供 script.js 和测试共同导入
- `src/xlsx-builder.mjs`：XLSX 构建模块，支持 CRC32、通用列名、文本/数值字段区分
- `src/export-pure.mjs`：独立纯逻辑模块（媒介真源、单元格序列化、存档合并、限速/风控判定等），从 script.js 提取
- `src/state.mjs`：断点存档模块（`localStorage` 读写校验、full/lite/minimal 三级体积降级、写入节流、`createSerializedTask` 串行化写入），永不抛异常
- `src/broadcast-parser.mjs`：广播（动态）列表解析——页面类型判定、条目解析、时间归一化，输出可序列化的统一条目
- `src/time-filter.mjs`：时间范围筛选（按北京时间日历日比较、边界闭合、无效输入的安全处置、早停证据判定）
- `src/broadcast-flow.mjs`：广播流程层（范围参数 URL 往返、页内去重、断点合并、导出集合筛选、进度文案）
- `src/backup-plan.mjs`：一键全量备份的纯逻辑层（8 类任务表与顺序、任务 URL 与翻页游标（含同源 / 同用户守卫）、
  失败隔离与终态判定、进度文案、`MANIFEST.json` 清单与包内布局、README 生成、清单自身体积的不动点求解）
- `src/export-builder.mjs`：多格式导出构造器（表格 CSV / Notion CSV / XLSX / DOCX / JSON / Obsidian 打包）
- `src/zip-builder.mjs`：ZIP 读写（stored + deflate、CRC32、结构自检）——备份单包交付与 Obsidian 打包共用同一实现
- `src/docx-builder.mjs`：Word DOCX 生成（日记按月分节、广播按时间线分节）
- `src/build-guard.mjs`：构建产物守卫（判断 bundle 里是否残留 ESM 语句；CI 与 build.mjs 共用同一实现）
- `src/fetch-scheduler.mjs`：抓取调度器（共享限速闸门 `createRateGate`、取消令牌 `createCancellationToken`、并发池 `runPool`、进度/ETA），只负责"什么时候发请求"，不认识豆瓣 DOM
- `src/dialog.mjs`：可访问模态框（`role=dialog` + `aria-modal`、焦点圈定与归还、ESC/遮罩策略、`createCheckboxList` 全选/反选、`createSelectionMemory` 选择记忆）
- `src/list-scope.mjs`：列表容器限定（只在识别到的列表容器内取 subject 链接，识别失败退回全页扫描）
- `build.mjs`：唯一构建入口，使用 esbuild 将源代码打包为单文件 Userscript
- `tools/lint-src.mjs`：对 src/ 与 tools/ 下所有 JS/MJS 跑 `node --check`
- `tools/check-test-await.mjs`：检查套件里的 `test()` 调用是否都带 `await`（漏 await 会让"全绿"变成假象）
- `tools/check-bundle-esm.mjs`：CI 侧的产物守卫入口
- `tools/check-bundle-modules.mjs`：模块接线检查（入口与 export-builder 的直接依赖 + 代表符号是否真的进了产物）
- `tools/mutation-check.mjs`：变异检验——把已修的缺陷改回去，要求对应测试必须变红
- `test_export.mjs`：书影音导出自动化测试（17 个测试）
- `test_simulation.mjs`：模拟验收测试（7 个场景）
- `test_notes.mjs`：日记导出自动化测试（33 个测试，调用 src/note-parser.mjs，含空列表/结构失配/登录拦截/BLOCKED 误判修复）
- `test_xlsx.mjs`：XLSX 真实解析测试（23 个测试，SheetJS 读取 + 生成 XML 直查 + ZIP 负向测试）
- `test_integration.mjs`：集成测试（12 个测试，验证多格式组合导出不发生 TypeError）
- `test_yaml_frontmatter.mjs`：YAML frontmatter 真正 YAML Parser 验证测试（13 个测试，使用 yaml 库解析生成的 frontmatter）
- `test_state.mjs`：断点存档单元测试（45 个测试，用可注入容量上限的 storage double 验证三级降级、"永不抛异常"契约与串行化写入；含与真实 `localStorage` 同形状的 double——只有 `length` + `key(i)`，用来守住"测试替身比真依赖更强"这类假绿灯）
- `test_export_pure.mjs`：导出纯逻辑回归测试（44 个测试：媒介统一、单元格序列化、表头 schema、存档合并、错误分类、CSV 不变量、自定义列名的四条契约）
- `test_export_profile.mjs`：导出方案纯逻辑测试（61 个测试：默认方案等价性、未知 id 剔除与留痕、名字与列名消毒、`null` vs `[]` 语义、store 读写与配额、导入不顶掉内置默认、隐私模式只失败不抛）
- `test_profile_ui.mjs`：方案界面测试（21 个测试，jsdom：方案条结构与摘要、管理器 CRUD 与两步确认、导出/导入 JSON、改列名的三种落点、`promptSaveAs` 不许动内置默认）
- `test_filename.mjs`：文件名与日记命名测试（15 个测试，含控制字符 / Windows 保留名 / 代理对安全截断）
- `test_scheduler.mjs`：抓取调度器测试（34 个测试：限速闸门的排队/抖动/reset、并发池的取消与熔断、进度 ETA、结果回填）
- `test_dialog.mjs`：模态框测试（48 个测试：语义标注、焦点圈定与归还、ESC/遮罩/关闭原因、复选框工具条、选择记忆的四种失效路径）
- `test_list_scope.mjs`：列表容器限定测试（17 个测试：污染页过滤、改版兜底、同类多容器合并、只读候选表）
- `test_backup_plan.mjs`：一键备份纯逻辑测试（73 个测试：任务表覆盖、翻页守卫与上限、记账、终态判定、清单字段、包内布局、清单自身体积收敛、README、本地断点存档汇总与清理候选）
- `test_broadcast_parser.mjs` / `test_time_filter.mjs` / `test_broadcast_flow.mjs` / `test_broadcast_export.mjs`：广播的解析（29）、时间筛选（25）、流程层（30）、导出集成（19）
- `test_zip_builder.mjs` / `test_docx.mjs`：ZIP 层（41）与 Word 导出（50，含 mammoth 真实读回）
- `test_e2e.mjs`：端到端验收测试（69 条断言，含一键备份的 E2E.57 ~ E2E.66 与导出方案的 E2E.67 ~ E2E.70），用 jsdom 加载 **script.js 产物本体**驱动完整导出链路，含"中途取消""ESC 取消语义""侧栏链接不得混入""对话框可访问性"（jsdom 为 DOM 模拟，不等价于真实浏览器或线上豆瓣验证）
- `tests/fixtures/e2e/`：端到端测试使用的书影音 / 日记 / 豆列 / 广播 / 备份页面结构夹具（**手工构造**，非抓包快照）
- `CHANGELOG.md`：版本变更（发布说明的来源）
- `docs/PUBLISHING.md`：上架脚本托管平台的流程与可直接粘贴的文案
- `README.md`：使用说明
- `VERIFICATION_REPORT.md`：验收报告
- `CODE_REVIEW.md`：代码评审报告（6 个 P0 缺陷 + P0-7 根因分析 + P1/P2 清单与开发计划）
- `STAGE0_VALIDATION.md`：端到端测试网的验证报告与运行日志

## 已实现功能

- 支持豆列 / 书单导出（浮窗面板直接入口）
- 支持豆瓣日记导出（个人主页与日记列表页入口）
- 支持豆瓣广播（动态）导出：页面类型判定 → 列表解析 → 翻页 → 去重 → 时间筛选 → 断点存档 → 六种格式交付
- 广播时间范围筛选（全部 / 指定年份 / 最近一年 / 最近三年 / 自定义起止），日期解析容忍 `2024/5/1`、`2024年5月1日` 等写法，边界日闭合且按北京时间日历日比较
- 多语言条目支持（含日语等，强制 UTF-8 解码）
- 导出前字段预选（勾选只导出需要的列）
- 导出前格式预选（勾选要生成的文件格式，可多选）
- 支持 Excel (.xlsx) 直接输出（真正的 XLSX 二进制格式，带 CRC32 校验）
- 支持 Obsidian Markdown 导出（日记每篇独立文件，带 YAML frontmatter）
- CSV / TSV 公式注入防护（XLSX 按类型保存文本，不改写用户数据）
- 导出进度断点恢复（存档写不下时自动 full → lite → minimal 三级降级，不中断导出）
- 风控自动停止：遇到验证页 / 403 / 429 时限速退避，连续失败即熔断本轮并保留已完成进度
- 详情页并发抓取（并发度 2）：并发只重叠"等待响应"的时间，请求**发起**仍受同一个限速闸门约束（≥2s 间隔 + 抖动），对豆瓣的请求频率不变，单条耗时约从 4s 降到 2s
- 中途可停止：抓取过程中浮层提供「停止本轮抓取」按钮，停止后已抓条目留在存档里，可直接导出已完成部分或下次续抓
- 字段/格式选择记忆：上次勾过的列与文件格式会记住（`localStorage` 偏好键，与断点存档分前缀），必需字段始终锁定
- 导出方案（Profiles）：把字段 / 格式 / 备份类别 / 时间范围 / 是否补抓详情页 / 自定义列名存成可复用的方案，
  最多 20 套，可导出 JSON 跨浏览器导入；勾「按方案直接导出」后整轮不再弹确认框，
  不勾则方案只作确认框的预选值（逐项确认的老路径永远保留）
- 自定义列名：`title → 书名` 这类改写同时落到表格 CSV / Notion CSV / XLSX 的表头，
  重名自动加序号，底层字段 key 不变（不影响 Notion 已有属性映射）
- 合规请求节流：请求间隔限速、尊重 Retry-After 响应头、遇到验证和限流自动停止
- 构建流程：esbuild 打包源代码为单文件 Userscript，无 ESM import
- CI：GitHub Actions 自动执行构建、语法检查和全部测试

## 开发自测

```bash
npm ci
npm run build    # src/ -> script.js（CI 会校验产物与源码一致，改了 src 忘 build 会红）
npm run lint     # node --check + src 全量语法 + test() await 检查 + 产物 ESM 守卫
npm run test:unit # 单元 + 集成测试（21 个套件，667 条断言）
npm test          # test:unit + test:e2e（端到端已是强制关卡，不再是非阻塞观测网）
npm run test:broadcast  # 只跑广播四层：解析 29 · 时间筛选 25 · 流程层 30 · 导出集成 19
```

测试清单（数字为 2.3.0 构建后 `npm test` 的实测输出）：
`test_export` 17 · `test_simulation` 7 · `test_notes` 33 · `test_xlsx` 23 ·
`test_integration` 22 · `test_yaml_frontmatter` 13 · `test_state` 45 · `test_export_pure` 44 ·
`test_filename` 15 · `test_scheduler` 34 · `test_dialog` 48 · `test_list_scope` 17 ·
`test_broadcast_parser` 29 · `test_time_filter` 25 · `test_broadcast_flow` 30 ·
`test_broadcast_export` 19 · `test_backup_plan` 73 · `test_export_profile` 61 · `test_profile_ui` 21 ·
`test_zip_builder` 41 · `test_docx` 50 = **667**；
端到端 `test_e2e` 为 **69** 条（E2E.42 ~ E2E.54 覆盖广播：翻页、跨页去重、登录墙、空列表、
结构失配、六种格式产物、数据层筛选、早停与不早停、翻页带范围、续抓、模式隔离；
E2E.57 ~ E2E.66 覆盖一键备份与断点存档面板；E2E.67 ~ E2E.70 覆盖导出方案的两条路径
与「方案条不被后续渲染盖掉」）。

另有 `node tools/mutation-check.mjs`：**28 条变异检验**，每条把一处生产实现改回它有缺陷的版本，
要求对应测试必须变红（`--fast` 跑不依赖构建产物的 21 条，其余 7 条重新构建后跑真实 bundle）。

> 第 5 轮修掉的一个测试基础设施缺陷：12 个套件共 323 处 `test()` 调用漏了 `await`，
> 于是汇总先打印"全绿"、进程随后因未处理的 Promise 拒绝以 exit 1 崩掉，
> 而 `&&` 链把崩溃点之后的套件**整批跳过**（`test_docx` 的 50 条就这样长期没进 CI）。
> 现在 `npm run lint` 里有一条 `tools/check-test-await.mjs` 专门挡这个。

可单独运行：`npm run test:state` · `test:scheduler` · `test:dialog` · `test:scope` · `test:e2e`。

注意：`test:e2e` 运行在 jsdom 模拟环境中，只证明"脚本产物在 DOM 环境里的行为"，不等价于真实浏览器验证，
也不等价于线上豆瓣页面验证；导入 Notion / Excel / Obsidian 的实际效果仍需人工确认。
运行日志与结论见 `STAGE0_VALIDATION.md`。

变异检验（可重跑的证据）：

```bash
node tools/mutation-check.mjs --fast   # 只跑不依赖构建产物的（秒级）
node tools/mutation-check.mjs          # 全部 28 条（含 7 条需要重新构建 + 跑端到端的，约 60 分钟）
```

第 6 轮的 24 条与第 7 轮新增的 4 条（M25 伪造内置默认、M26 `enrich:0` 被读成 `true`、
M27 自定义列名不落到表头、M28 装配层没把方案接上导出）全部被对应断言抓住，0 逃逸；
清单见 `CODE_REVIEW.md` 第 10、11、12 节。

## License

MIT
