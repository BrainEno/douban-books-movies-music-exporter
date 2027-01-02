<div align="center">

# 豆瓣个人资料备份工具

**一键把你的豆瓣书影音、日记与广播完整备份到本地**  
支持 **Chrome / Edge 独立扩展** 与 **油猴 / 脚本猫脚本** 双端运行 · 纯本地 · 零上传 · 永久免费开源

[![Release](https://img.shields.io/github/v/release/BrainEno/douban-books-movies-music-exporter?style=flat-square&color=1b7f4b)](https://github.com/BrainEno/douban-books-movies-music-exporter/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](./LICENSE)
[![CI](https://img.shields.io/github/actions/workflow/status/BrainEno/douban-books-movies-music-exporter/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/BrainEno/douban-books-movies-music-exporter/actions)
[![Stars](https://img.shields.io/github/stars/BrainEno/douban-books-movies-music-exporter?style=flat-square&color=f59e0b)](https://github.com/BrainEno/douban-books-movies-music-exporter/stargazers)

[快速安装](#-快速安装) · [3 步上手](#-3-步上手) · [导出格式](#-导出格式一览) · [分媒体表格](#-按媒介独立分表) · [常见问题](#-常见问题) · [更新日志](./CHANGELOG.md)

</div>

---

## ✨ 为什么用它？

很多豆瓣导出工具要么**只抓列表页导致缺作者/ISBN/简介**，要么**把书影音乐塞进同一张满是空列的大表**，或者**日文/西文专辑名导出变乱码**。这个工具一次把这些问题全解决了：

- 🚀 **一键全量备份**：打开豆瓣个人主页，点一下按钮自动抓完 **书籍 / 电影 / 音乐 / 日记（含完整正文与图片链接）/ 广播**，直接交付 **1 个 ZIP 包**（根目录自带 5 个分表的多 Sheet 汇总 Excel 与 `MANIFEST.json` 清单）。
- 🧩 **免折腾双端支持**：不想装油猴？直接加载 **Chrome / Edge Manifest V3 独立扩展**；习惯脚本管理器？点一条 `.user.js` 链接即可自动更新。
- 🎯 **自定义一屏搞定**：点「自定义导出…」可按 **收藏状态（想/在/过）**、**时间范围**、**导出格式**、**抓取深度** 自由组合，内置 4 套快捷场景预设：
  - `📦 完整全量归档` · `📅 只导今年记录` · `🧩 Notion 分库迁移` · `⚡ 极速清单预览`
- 📊 **告别跨媒介空列**：书籍、电影、音乐、日记、广播各自使用**独立纯中文表头**，默认隐藏内部技术列，打开 Excel / Notion 直接清爽浏览。
- 🔤 **多语言编码与歌名加固**：针对日文、繁体中文及欧洲重音字符，内置字节级智能解码（UTF-8 / GB18030 / Shift_JIS）、定向乱码修复、HTML 实体解码与 Unicode NFC 归一化；加固列表页与详情页标题提取，杜绝误把年份/角标当歌名、无简介时误抓短评。
- 🛡️ **稳妥不中断**：支持断点续传（刷新/关页不白抓）、增量备份早停（比对历史基线只抓新增/变更条目）、可视化进度条与 5 类阶段胶囊、请求限速与风控自动熔断，保护你的账号安全。
- 🖼️ **离线画廊与档案分析**：内置零外部依赖单文件离线 HTML 个人书影音画廊（搜索、多维筛选、排序、明暗主题与详情弹窗）及个人书影音文化统计报告（含 SVG 图表），同时支持一键迁移至 **NeoDB / Letterboxd / Goodreads**。

---

## 📦 导出格式一览

你可以一次勾选多种格式，按自己的工作流选择最顺手的归档形态：

| 格式 | 适合谁 / 用在哪 | 亮点 |
| --- | --- | --- |
| **Excel (`.xlsx`)** | 绝大多数用户 / 存档查看 | 全量备份根目录生成 `douban-backup-YYYY-MM-DD.xlsx`，含 **书籍 / 电影 / 音乐 / 日记 / 广播** 5 个独立工作表 |
| **Notion (`.csv` / `.zip`)** | Notion 个人数据库用户 | 分库纯中文表头、多艺术家/流派纯文本规范化、数值/日期/URL 类型校验；长日记自动拆成独立 Markdown 页面，避免单元格截断 |
| **Obsidian (`.obsidian.zip`)** | Obsidian 知识库用户 | 一条记录一个 `.md`（带 YAML Properties）+ 原生 `.base` 表格/封面墙视图（中文列头 + 按状态/评分/年份/流派分组），解压进库即用 |
| **离线 HTML 画廊 (`.html`)** | 本地浏览 / 视觉归档 | 单文件离线运行、零外部依赖，支持搜索、筛选、排序、明暗主题与详情弹窗 |
| **跨平台迁移 CSV (`.zip`)** | 迁移到其他书影音平台 | 内置 **NeoDB / Letterboxd / Goodreads** 专用导入格式适配器 |
| **Word (`.docx`)** | 打印留档 / 阅读整理 | 日记按月份分节、广播按时间线分节，保留段落与超链接 |
| **通用 CSV (`.csv`)** | Numbers / Google Sheets / 数据分析 | 带 UTF-8 BOM 打开中文不乱码，内置 CSV 公式注入防护 |
| **JSON (`.json`)** | 开发者 / 长期无损存档 | 保留完整原始结构，支持作为增量备份基线与二次处理 |

---

## 🚀 快速安装

### 方式一：Chrome / Edge 独立扩展（无需油猴 / 脚本猫）

1. 前往 [GitHub Releases](https://github.com/BrainEno/douban-books-movies-music-exporter/releases/latest) 下载最新的 `douban-exporter-extension-vX.Y.Z.zip` 并解压到本地文件夹。
2. 打开扩展管理页：
   - **Chrome**：地址栏输入 `chrome://extensions/` → 右上角开启「开发者模式」
   - **Edge**：地址栏输入 `edge://extensions/` → 左侧开启「开发人员模式」
3. 点击「**加载已解压的扩展程序**」，选择刚才解压出来的文件夹即可。

> 开发者也可在仓库根目录执行 `npm run build:ext` 自行构建扩展（产物位于 `dist/extension/`）。

### 方式二：油猴 / 脚本猫 Userscript（推荐，支持自动更新）

前提：浏览器已安装 **Tampermonkey** / **Violentmonkey** / **脚本猫（ScriptCat）** 任一管理器。

点击下方链接直接弹出安装页（必须以 `.user.js` 结尾）：

- **GitHub 直链（推荐）**：  
  <https://raw.githubusercontent.com/BrainEno/douban-books-movies-music-exporter/main/script.user.js>
- **jsDelivr 镜像（国内访问更稳）**：  
  <https://cdn.jsdelivr.net/gh/BrainEno/douban-books-movies-music-exporter@main/script.user.js>

装好后打开你的豆瓣个人主页，面板底部显示 `已绑定 GitHub 更新源` 即表示后续会自动跟进新版本。

---

## ⚡ 3 步上手

1. **打开豆瓣**：登录你的豆瓣账号，进入个人主页 `https://www.douban.com/people/<你的ID>/`（或任意书影音 `/collect`、`/wish`、`/do`、日记、广播、豆列页）。
2. **展开工具面板**：页面右下角会出现导出浮窗（也可点击浏览器右上角扩展图标，或在 URL 后加 `?dexport=1` 强制唤出）。
3. **选择方式并开始**：
   - **懒人全量**：直接点 **「开始一键全量备份」** → 实时查看进度条与阶段胶囊 → 自动下载 1 个完整 ZIP 包。
   - **按需定制**：点 **「自定义导出…」** → 一键选场景预设或勾选想要的媒体、状态、时间范围、格式与深度 → 确认导出。
   - **常用方案复用**：经常按同一套规则导出？可保存为「导出方案」（最多 20 套，支持自定义列名与 JSON 导入导出）。

---

## 🗂️ 按媒介独立分表

每类内容只包含真正有意义的列，不再互相污染（如需兼容旧版中英双语表头，可在「自定义导出… → 高级选项」中开启）：

| 媒介 | 默认导出列（纯中文清爽表头） |
| --- | --- |
| **书籍** | 书名、作者、阅读状态、我的评分、豆瓣评分、标记日期、简评、出版社、出版日期、出版年份、ISBN、定价、原作名、装帧、页数、丛书、版次、内容简介、封面链接、豆瓣链接 |
| **电影** | 片名、导演、编剧、主演、观看状态、我的评分、豆瓣评分、标记日期、简评、类型、制片国家/地区、语言、上映日期、上映年份、IMDb、剧情简介、海报链接、豆瓣链接 |
| **音乐** | 专辑名、表演者、收听状态、我的评分、豆瓣评分、标记日期、简评、流派、发行厂牌、发行日期、发行年份、介质、唱片数、条形码、定价、唱片地区、专辑简介、封面链接、豆瓣链接 |
| **日记** | 标题、发布时间、标签、正文、作者、图片链接、视频链接、关联条目、豆瓣链接 |
| **广播** | 发布时间、动态类型、广播内容、关联条目、转播来源、图片链接、视频链接、内嵌链接、可见性、广播ID、豆瓣链接 |

> **提示**：完整模式默认补抓详情页以获取作者 / 出版社 / ISBN / 演职员 / 简介 / 日记正文；切换为「快速模式」时仅抓列表页并自动从列表摘要兜底基础信息，适合快速预览。

---

## 支持的页面

- **个人主页（全量备份入口）**：`https://www.douban.com/people/<你的ID>/`
- **书籍 / 电影 / 音乐列表**：`https://book|movie|music.douban.com/people/<你的ID>/collect` · `/wish` · `/do` 及快捷入口 `https://book|movie|music.douban.com/mine`（含 `?status=collect|wish|do`）
- **日记**：`https://www.douban.com/people/<你的ID>/notes` 及单篇 `/note/<ID>/`
- **广播（动态）**：`https://www.douban.com/people/<你的ID>/statuses`
- **豆列 / 书单**：`https://www.douban.com/doulist/<豆列ID>/`

---

## 🛡️ 隐私与安全承诺

- **100% 本地运行**：仅读取你当前浏览器可见的豆瓣页面，**不上传任何数据到第三方服务器**。
- **不索要密码**：直接复用你已登录的浏览器会话；遇到登录墙或安全验证立即停止并保留断点。
- **温和请求策略**：内置请求间隔限速与 `Retry-After` 退避，避免对豆瓣服务器造成压力。
- **本地存档透明可控**：所有断点进度与导出方案仅存放在浏览器 `localStorage`，浮窗底部可随时查看并一键清理。
- **数据安全**：CSV 内置公式注入防护（`=`、`+`、`-`、`@` 前置制表符），XLSX 与 ZIP 产物均带 CRC32 校验。

---

## ❓ 常见问题

<details>
<summary><b>1. 打开豆瓣主页后，右下角没有出现导出面板怎么办？</b></summary>

- 请确认当前页面在上方「支持的页面」范围内（如 `www.douban.com/people/你的ID/`）。
- 可在网址末尾加上 `?dexport=1` 强制唤出。
- 若使用脚本猫/油猴粘贴安装且漏掉了头部注释，请改用上方 `.user.js` 直链重新安装。
</details>

<details>
<summary><b>2. 中途关掉浏览器、断网或触发豆瓣验证怎么办？</b></summary>

直接重新打开个人主页并再次点击「开始一键全量备份」，工具会检测本地断点存档，提示你**继续抓取未完成部分**，已完成的类别和条目不会重复请求。
</details>

<details>
<summary><b>3. 为什么推荐用完整模式？大账号大概要多久？</b></summary>

作者、出版社、ISBN、演职员、IMDb、简介与日记完整正文仅存在于详情页中。为避免触发风控，工具默认以温和速率逐条补抓；几百条记录通常需要几到十几分钟，建议挂在后台标签页运行，或先用「自定义导出…」筛选指定年份/单一媒介。
</details>

<details>
<summary><b>4. 导出到 Excel / Notion 后日文或西文重音会乱码吗？</b></summary>

不会。CSV 文件均带 UTF-8 BOM，Excel 打开即正常显示中文、日文与重音符号；v2.10.0 起抓取层进一步加固了字节级编码检测（UTF-8 / 误标 ISO-8859-1 / GB18030 / Shift_JIS）、定向乱码修复、HTML 实体解码与 Unicode NFC 归一化。

> **Windows 排错提示**：导出包内置的 ZIP 生成器已正确写入 UTF-8 文件名标志位（`0x0800`）。如需二次打包解压后的目录，请使用 7-Zip、PowerShell `Compress-Archive` 或 Python `zipfile`，**不要**使用 Windows 自带 `tar -a -c -f` 重新打包含中日文文件名的目录，否则 `tar` 会尝试转为 CP437 并报错 `Can't translate pathname to CP437`。
</details>

<details>
<summary><b>5. 油猴脚本和 Chrome/Edge 扩展有什么区别？需要同时装吗？</b></summary>

不需要同时装，二选一即可。两者共用同一套核心代码，功能完全一致；脚本版安装后支持自动更新，独立扩展版无需额外安装油猴/脚本猫管理器。
</details>

---

## 🛠️ 本地开发与自测

```bash
npm ci
npm run build:all   # 同时构建 Userscript (script.js / script.user.js / script.meta.js) 与 Chrome/Edge 扩展
npm run lint        # 语法、ESM 守卫、模块接线、更新通道与文档一致性检查
npm run test:unit   # 41 个单元测试套件（1,208 条测试）
npm run test:e2e    # jsdom 端到端验收测试（107 条场景）
```

### 更多文档

- [CHANGELOG.md](./CHANGELOG.md) — 版本变更记录
- [docs/NOTION_SCHEMA.md](./docs/NOTION_SCHEMA.md) — Notion 分库字段规范
- [docs/REAL_PAGE_CHECKLIST.md](./docs/REAL_PAGE_CHECKLIST.md) — 真机复验清单
- [docs/PUBLISHING.md](./docs/PUBLISHING.md) — 脚本平台发布说明

---

<div align="center">

如果这个工具帮你安全留下了珍贵的豆瓣记忆，欢迎点一个 **Star ⭐** 支持一下！  
遇到页面改版或解析异常，欢迎提交 [Issue](https://github.com/BrainEno/douban-books-movies-music-exporter/issues)。

**MIT License** © [BrainEno](https://github.com/BrainEno)

</div>
