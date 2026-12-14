# 豆瓣账户备份工具（多格式版：CSV / Notion / Obsidian Markdown / Excel XLSX / JSON）

一个用于 **批量导出豆瓣个人账户数据** 的 Userscript。
脚本会自动翻页、抓取详情页补全信息，并导出为多种格式，适合整理个人豆瓣目录、迁移到 Notion/Obsidian、做长期归档和备份。

脚本支持多语言条目（含日语等），并在导出前提供**字段预选**和**格式预选**，可勾选只导出需要的列和文件格式。

---

## 功能特性

- 支持导出：
  - 豆瓣书籍（读过 / 想读）
  - 豆瓣电影（看过 / 想看）
  - 豆瓣音乐（听过 / 想听）
  - 豆瓣日记（个人主页与日记列表页入口）
- 支持导出：
  - 已标记（读过 / 看过 / 听过）
  - 想读 / 想看 / 想听
- 自动翻页抓取完整目录
- 自动访问详情页补充字段
- 导出前自动排序，便于在 Notion 中归档查看
- 导出前**字段预选**，勾选只导出需要的列（标题/Name 为必需字段，不可取消）
- 导出前**格式预选**，勾选要生成的文件格式（表格 CSV / Notion CSV / Obsidian Markdown / Excel XLSX / JSON，可多选）
- 同时生成：
  - 普通表格 CSV（带 UTF-8 BOM，Excel 打开中文不乱码）
  - Notion 专用 CSV（带 UTF-8 BOM，Notion 会自动剥离 BOM）
  - Obsidian Markdown（带 YAML frontmatter，适合知识库归档；日记条目每篇生成独立 Markdown 文件）
  - Excel XLSX（真正的 Excel 二进制格式，可被 Excel / Numbers / Google Sheets / SheetJS 等真实解析库打开）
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

---

## 安装方法

### 1. 安装 Userscript 管理器
浏览器需先安装以下任意一种扩展：

- Tampermonkey
- Violentmonkey

### 2. 新建脚本
在脚本管理器中创建一个新脚本。

### 3. 保存脚本文件内容
将仓库中的 `script.js` 全部内容复制进去并保存。

---

## 使用方法

1. 打开你的豆瓣个人主页。
2. 页面右下角会出现导出面板。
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

## 文件输出说明

脚本通常会生成以下文件：

- `douban-book-collect-YYYYMMDD.csv`
- `douban-book-collect-YYYYMMDD.notion.csv`
- `douban-book-collect-YYYYMMDD.obsidian.md`（日记会生成多个独立文件，如 `日记标题-1001.md`）
- `douban-book-collect-YYYYMMDD.xlsx`
- `douban-book-collect-YYYYMMDD.json`

电影和音乐同理。

### 各文件用途

- `.csv`
  - 普通表格查看
  - 适合 Excel / Numbers / Google Sheets
- `.notion.csv`
  - 适合直接导入 Notion
- `.obsidian.md`
  - Obsidian Markdown，带 YAML frontmatter
  - 适合知识库归档
  - 日记条目每篇生成独立 Markdown 文件，文件名包含日记 ID，避免重名覆盖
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

以 `=`、`+`、`-`、`@` 开头的单元格内容，会在导出时前置一个制表符（`\\t`），防止 Excel / Numbers / Google Sheets 将其解释为公式执行。制表符在电子表格中不可见，不影响数据内容。

### 编码异常检测

脚本会检测抓取到的标题等文本是否包含 Unicode 替换字符（`\\uFFFD`）等编码异常标记。如发现异常，条目会在 JSON 和 CSV 中通过 `encodingStatus` 字段标记为 `suspected-mojibake`，原始数据仍完整保留。

---

## 导出恢复说明

脚本将导出进度保存在浏览器的 `localStorage` 中。如果在导出过程中浏览器被刷新或意外关闭：

- 重新打开对应页面并点击导出按钮，脚本会检测到已有进度。
- 已成功抓取的条目不会重复请求详情页。
- 失败的条目会保留错误信息，可在下次导出时重新尝试。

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
- `src/export-pure.mjs`：独立纯逻辑模块，从 script.js 提取
- `build.mjs`：唯一构建入口，使用 esbuild 将源代码打包为单文件 Userscript
- `test_export.mjs`：书影音导出自动化测试（17 个测试）
- `test_simulation.mjs`：模拟验收测试（7 个场景）
- `test_notes.mjs`：日记导出自动化测试（33 个测试，调用 src/note-parser.mjs，含空列表/结构失配/登录拦截/BLOCKED 误判修复）
- `test_xlsx.mjs`：XLSX 真实解析测试（19 个测试，含 13 个 SheetJS 读取测试 + 6 个 ZIP 负向测试）
- `test_integration.mjs`：集成测试（12 个测试，验证多格式组合导出不发生 TypeError）
- `test_yaml_frontmatter.mjs`：YAML frontmatter 真正 YAML Parser 验证测试（13 个测试，使用 yaml 库解析生成的 frontmatter）
- `test_e2e.mjs`：端到端验收测试（7 个场景 / 15 条断言），用 jsdom 加载 **script.js 产物本体**驱动完整导出链路（jsdom 为 DOM 模拟，不等价于真实浏览器或线上豆瓣验证）
- `tests/fixtures/e2e/`：端到端测试使用的书影音 / 日记 / 豆列页面结构夹具
- `README.md`：使用说明
- `VERIFICATION_REPORT.md`：验收报告
- `CODE_REVIEW.md`：代码评审报告（6 个 P0 缺陷 + P0-7 根因分析 + P1/P2 清单与开发计划）
- `STAGE0_VALIDATION.md`：端到端测试网的验证报告与运行日志

## 已实现功能

- 支持豆列 / 书单导出（浮窗面板直接入口）
- 支持豆瓣日记导出（个人主页与日记列表页入口）
- 多语言条目支持（含日语等，强制 UTF-8 解码）
- 导出前字段预选（勾选只导出需要的列）
- 导出前格式预选（勾选要生成的文件格式，可多选）
- 支持 Excel (.xlsx) 直接输出（真正的 XLSX 二进制格式，带 CRC32 校验）
- 支持 Obsidian Markdown 导出（日记每篇独立文件，带 YAML frontmatter）
- CSV 公式注入防护
- 导出进度断点恢复
- 合规请求节流：请求间隔限速、尊重 Retry-After 响应头、遇到验证和限流自动停止
- 构建流程：esbuild 打包源代码为单文件 Userscript，无 ESM import
- CI：GitHub Actions 自动执行构建、语法检查和全部测试

## 开发自测

```bash
npm ci
npm run build   # src/ -> script.js
npm test        # 纯逻辑 / 解析 / XLSX / YAML 测试套件
npm run test:e2e # 端到端：jsdom 加载 script.js 产物，驱动列表抓取 → 详情补全 → 弹窗 → 下载
```

`test:e2e` 复现了 `CODE_REVIEW.md` 中记录的若干已知缺陷（单选格式导出报错、日记正文未导出等），
在对应问题修复前预期为失败（当前 5 通过 / 10 失败），因此在 CI 中暂时设为非阻塞步骤；修复后应并入 `npm test`。
注意：它运行在 jsdom 模拟环境中，只证明"脚本产物在 DOM 环境里的行为"，不等价于真实浏览器验证，
也不等价于线上豆瓣页面验证；导入 Notion / Excel / Obsidian 的实际效果仍需人工确认。
运行日志与结论见 `STAGE0_VALIDATION.md`。

## License

MIT
