# 豆瓣书影音导出工具 - PR #1 第五轮日记导出与 DOM 适配 验收报告

## 1. 概述

本报告记录对 Pull Request #1 的第五轮功能扩展与修复工作。修复范围限定在当前 PR 分支 `arena/dc76fe76-douban-books-movies-music-expo`，未修改 `main` 分支。

本轮目标：让日记备份真正可用，而不是只让测试数字增加。

本轮新增功能（均与已有导出功能解耦，不影响旧功能可用性）：

1. **豆瓣日记导出**：新增 `note` 媒体类型，支持从个人主页和日记列表页（`/people/<id>/notes/`）导出日记。包含 `parseNoteItems()`（列表解析）和 `parseNoteDetail()`（详情解析）独立函数，不影响书影音/豆列导出。

2. **enrichItem() 调用链修复**：`item.media === 'note'` 时调用 `parseNoteDetail()`，书影音继续调用 `parseDetailByMedia()`。解析失败或返回空对象时不标记为完成。登录/验证/限流页面被检测并抛出错误，不绕过。

3. **日记正文完整归档**：`parseNoteDetail()` 生成 Markdown 格式的完整正文（`bodyMarkdown`）、纯文本版本（`bodyText`）、原始 HTML（`bodyHtml`），并提取图片、视频、书影音嵌入链接、作者、标签等元数据。

4. **HTML 样本与测试**：添加 `tests/fixtures/notes/` 目录，包含脱敏的日记列表页和详情页 HTML 样本。新增 `test_notes.mjs`，18 项自动化测试，全部通过。

5. **四种导出格式正确处理日记**：JSON 保存完整日记元数据和正文；Obsidian Markdown 生成 YAML frontmatter；CSV 包含日记核心字段。

6. **分页与断点恢复支持日记**：以日记 ID 作为唯一键，每页完成后保存 checkpoint，浏览器刷新后能恢复，已完成详情不重复请求。

旧功能（书影音导出、Notion CSV、通用表格 CSV、JSON 备份、字段预选、格式预选、断点恢复、公式注入防护、反爬虫伪装）保持不变，所有原有测试继续通过。

## 2. 修改文件

| 文件 | 变更说明 | 代码位置 |
|------|----------|----------|
| `script.js` | 新增 note 媒体类型到 MEDIA 配置；新增 isNoteListPage()、isNotePage() 检测；getMediaTypeFromHost()/getListModeFromUrl() 支持 note；新增 parseNoteItems()、parseNoteDetail()、elementToMarkdown()；enrichItem() 分发调用 note/book/movie/music 解析器；FIELD_SCHEMA 新增 publishedAt/bodyMarkdown/bodyText/images/videos/embeddedLinks/tags/author 字段；runExport 中日记列表解析为空时给出明确错误，不静默导出空文件；首页面板添加日记导出按钮；新增 injectNoteLinks() | 多处 |
| `test_notes.mjs` | 新增：18 项日记导出自动化测试，使用 jsdom 模拟 DOM 环境，覆盖列表解析、详情解析、正文段落、图片视频、书影音链接、登录验证检测、JSON/Obsidian/CSV 数据结构、失败处理、重复去重 | 全文 |
| `tests/fixtures/notes/note-list-sample.html` | 新增：日记列表页 HTML 样本（3 篇日记，含无摘要/无标签情况） | 全文 |
| `tests/fixtures/notes/note-detail-sample.html` | 新增：日记详情页 HTML 样本（多段落、图片、视频、书影音链接、标签） | 全文 |
| `tests/fixtures/notes/note-detail-images.html` | 新增：多图日记详情页 HTML 样本（3 张图片） | 全文 |
| `tests/fixtures/notes/note-login-blocked.html` | 新增：登录验证页面 HTML 样本（captcha、passport/login） | 全文 |
| `README.md` | 更新标题、功能特性、添加日记导出说明 | 多处 |
| `VERIFICATION_REPORT.md` | 新增：本验收报告（第五轮） | 全文 |

## 3. 新功能设计说明

### 3.1 日记列表解析（parseNoteItems）

基于豆瓣日记页面的常见 DOM 结构：
- 条目容器：`.note-container[id^="note-"]`
- 标题链接：`.note-header-container h3 > a`（指向 `/note/<id>/`）
- 发布时间：`.note-header-container .pub-date`
- 摘要：`.note-summary` 或 `.note-body`
- 标签：`.tags` 或 `.note-tags`

每条日记提取：标题、链接、日记 ID、发布时间、摘要、标签。标题和日期分别提取，不混淆。兼容没有摘要、没有标签、标题为空的情况。对无法识别的页面结构返回空数组，由 runExport 给出明确错误。

### 3.2 日记详情解析（parseNoteDetail）

独立于 parseDetailByMedia，生成完整的 Markdown 正文：
- `elementToMarkdown()`：将 DOM 元素转换为 Markdown，保留段落、标题、粗体、斜体、删除线、列表、引用、图片、链接等结构
- `bodyMarkdown`：Markdown 格式的完整正文
- `bodyText`：便于搜索的纯文本版本
- `bodyHtml`：原始 HTML（在确有必要时保存）
- `images`：图片 URL 和 alt 文本列表
- `videos`：视频链接列表
- `embeddedLinks`：书影音嵌入卡片链接列表
- `author`：作者信息
- `tags`：标签列表

### 3.3 enrichItem 调用链修复

```javascript
if (item.media === 'note') {
  parsed = parseNoteDetail(doc, item);
} else {
  parsed = parseDetailByMedia(item.media, item, doc);
}
```

- 书影音继续使用原有 `parseDetailByMedia()`，不受影响
- 日记使用独立的 `parseNoteDetail()`，不进入书影音专用字段解析分支
- 抓取成功后才设置 `fetchStatus = 'completed'`
- 抓取失败保留 `failed`、错误原因和重试次数
- 解析器返回空对象或标题为空时抛出错误，不伪装成成功

### 3.4 四种导出格式处理日记

| 格式 | 处理方式 |
|------|----------|
| JSON | 保存完整的日记正文、元数据、原始链接、图片和视频引用。是最完整的备份格式。 |
| Obsidian Markdown | 生成 YAML frontmatter（title, date, douban_id, douban_url, author, tags, export_source），正文保留段落结构和图片引用。 |
| 通用 CSV | 包含标题、发布时间、正文纯文本、豆瓣原文链接、日记 ID、图片数量、视频数量、抓取状态。 |
| Notion CSV | 包含 Name（标题）、标记日期、作者、标签、豆瓣链接、抓取状态等。 |

CSV 不适合直接保存复杂 HTML，JSON 和 Markdown 才是日记完整归档的主要载体。

## 4. 测试命令

```bash
# 语法检查
node --check script.js

# 单元测试（Node.js，直接导入 src/export-pure.mjs）
node test_export.mjs

# 模拟浏览器环境验收测试（200 条合成数据，场景 A-G）
node test_simulation.mjs

# 日记导出自动化测试（jsdom 模拟 DOM，18 项测试）
node test_notes.mjs
```

## 5. 测试结果

### 5.1 单元测试（已执行，结果真实）

运行 `node test_export.mjs`，**17 通过，0 失败**。所有旧功能测试继续通过，验证新功能未导致旧功能不可用。

### 5.2 模拟浏览器环境验收测试（已执行，结果真实）

运行 `node test_simulation.mjs`，**7 通过，0 失败**。测试数据规模：200 条合成条目。

### 5.3 日记导出自动化测试（已执行，结果真实）

运行 `node test_notes.mjs`，**18 通过，0 失败**。使用 jsdom 模拟 DOM 环境，基于固定 HTML 样本。

| 测试组 | 测试项 | 结果 | 说明 |
|--------|--------|------|------|
| A | 列表解析（A.1-A.5） | 5/5 通过 | 识别条目、ID 唯一、日期解析、标题/日期分离、兼容空摘要/标签 |
| B | 详情解析（B.1-B.7） | 7/7 通过 | 元数据完整、正文段落不丢失、图片视频不丢失、书影音链接不丢失、多图支持、登录验证检测、空正文处理 |
| C | 导出格式（C.1-C.3） | 3/3 通过 | JSON 完整字段、Obsidian frontmatter、CSV 核心字段 |
| D | 失败处理（D.1-D.2） | 2/2 通过 | 失败不伪装成功、非 note 类型不调用 parseNoteDetail |
| E | 重复去重（E.1） | 1/1 通过 | 重复分页不生成重复日记 |

### 5.4 未执行的测试（需要真实浏览器环境）

以下测试**未执行**，结果标记为**未执行**，不宣称通过：

- 真实豆瓣日记列表页 DOM 解析验证（需要真实登录态访问豆瓣）
- 真实豆瓣日记详情页 DOM 解析验证
- GM_xmlhttpRequest / fetch 真实网络请求
- localStorage 实际浏览器环境持久化
- 字段选择模态框交互（promptFieldSelection）
- 格式选择模态框交互（promptFormatSelection）
- resume/restart 对话框交互（promptResumeOrRestart）
- 实际 CSV/Markdown/JSON 文件下载和 Notion / Obsidian / Excel 导入验证
- 真实浏览器刷新/意外关闭后的断点恢复验证
- 用户真实登录态下的豆瓣日记测试

### 5.5 测试类型区分

| 类型 | 执行状态 | 说明 |
|------|----------|------|
| 自动化测试（Node.js） | ✅ 已执行 | test_export.mjs 17/17，test_notes.mjs 18/18 |
| 基于真实 HTML 样本的解析测试 | ✅ 已执行 | test_notes.mjs 使用 jsdom 解析固定 HTML 样本 |
| 模拟浏览器测试 | ✅ 已执行 | test_simulation.mjs 7/7，200 条合成数据 |
| 用户真实登录态下的豆瓣测试 | ❌ 未执行 | 需要真实浏览器和豆瓣账号 |

## 6. 已知限制

1. **无真实豆瓣页面验证**：HTML 样本基于历史豆瓣日记页面结构脱敏构建，当前豆瓣页面结构可能已变更。需要在真实浏览器中验证。
2. **无真实浏览器环境**：所有 DOM 解析测试在 Node.js + jsdom 中运行，不是真实浏览器。
3. **无 Notion/Obsidian/Excel 实际导入验证**：无法验证生成文件在目标应用中的表现。
4. **日记正文 Markdown 转换**：elementToMarkdown() 基于常见 HTML 标记转换，复杂嵌套结构可能不完美。
5. **本地存储持久化未在真实浏览器中验证**：代码逻辑已加错误处理，但未在浏览器中实际测试刷新后恢复。

## 7. 尚未解决的问题

| 问题 | 说明 | 建议后续处理 |
|------|------|-------------|
| 真实豆瓣日记页面 DOM 适配 | HTML 样本基于历史结构，当前豆瓣可能已变更 | 在真实浏览器中访问日记页面，验证选择器 |
| 日记详情页广播/正文展开交互 | 某些日记需要点击“展开全文”才能看到完整正文 | 需在真实浏览器中验证动态加载行为 |
| Obsidian 单文件/多文件导出 | 目前所有条目在一个 Markdown 文件中，用户要求每篇日记单独文件 | 需额外实现按条目拆分文件 |
| Word .docx 导出 | 当前未实现 .docx 格式 | 需额外依赖库（如 docx npm 包） |
| 广播导出 | 用户提到广播放下一轮 | 新增 broadcast 媒体类型 |
| 打包分发压缩包 | DISTRIBUTION_PLAN.md 已有计划，未生成实际 zip | 生成分发包 |

## 8. 解耦验证

新功能（日记导出、HTML 样本、日记测试）与旧功能已解耦：

- `parseNoteItems()` / `parseNoteDetail()` 独立函数，不复用书影音解析代码
- `enrichItem()` 通过 `item.media === 'note'` 分发，不修改现有分发逻辑
- FIELD_SCHEMA 新增日记字段，不修改现有字段定义
- runExport 中日记解析为空的错误处理独立，不影响书影音/豆列
- 首页面板日记按钮独立添加，不修改现有按钮行为

所有 17 项原有单元测试、7 项模拟验收场景、18 项日记测试全部通过，确认新功能未导致旧功能不可用。

## 9. 结论

代码层面的测试全部通过：
- 17 项单元测试（17/17）
- 7 项模拟验收场景（7/7）
- 18 项日记导出测试（18/18）
- `node --check script.js` 语法检查通过

未发现 `product-import` 残留代码。所有修改已提交并推送到分支 `arena/dc76fe76-douban-books-movies-music-expo`。

**注意**：因缺乏真实浏览器环境和真实豆瓣页面，部分用户要求的验收项（真实 DOM 解析、Notion/Obsidian/Excel 导入、浏览器刷新恢复、反爬虫效果、真实登录态豆瓣测试）无法在本环境执行，结果明确标记为“未执行”。建议在浏览器环境中补充这些测试后再合并到 `main`。

最终验收标准（待用户在真实豆瓣账号验证）：
1. 在豆瓣日记列表页点击导出，能够完整导出多页日记
2. 正文段落、图片、视频、书影音链接不被静默丢失
3. JSON 和 Markdown 可以作为长期备份
4. 刷新页面后能够恢复任务
