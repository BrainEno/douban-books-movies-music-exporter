# 豆瓣书影音导出工具 - PR #1 返工修复 验收报告

## 1. 概述

本报告记录对 Pull Request #1 的第二轮修复工作。修复范围限定在当前 PR 分支 `arena/dc76fe76-douban-books-movies-music-expo`，未修改 `main` 分支。

修复目标：字段选择逻辑、CSV 编码、多语言数据完整性、抓取恢复能力、CSV 安全性，并补充自动化测试。

## 2. 修改文件

| 文件 | 变更说明 |
|------|----------|
| `script.js` | 核心逻辑修复（字段 Schema、CSV 生成、编码检测、抓取恢复、公式注入防护） |
| `README.md` | 文档更新（BOM、公式注入防护、编码检测、恢复能力、已知限制） |
| `DISTRIBUTION_PLAN.md` | 移除 Grizzly 笔误，仅保留 GreasyFork / OpenUserJS |
| `test_export.mjs` | 新增：12 项自动化测试（Node.js 可运行） |
| `test_csv_baseline.mjs` | 新增：CSV 基线测试 |

## 3. 问题原因与修复方案

### 3.1 字段选择逻辑

**问题**：原先 `SPREADSHEET_HEADERS` 和 `NOTION_HEADERS` 是两套独立常量，key 不一致（驼峰 vs PascalCase）。字段选择时两套 CSV 无法共享选择结果；全部取消勾选时未阻止导出；Notion CSV 可能丢失 `Name` 列。

**修复**：
- 建立 `FIELD_SCHEMA` 统一字段 Schema，每个字段定义 `id`、`label`、`spreadsheetKey`、`notionKey`、`requiredForNotion`。
- `getSpreadsheetHeaders()` / `getNotionHeaders()` 基于同一 `selectedFields` 集合生成表头，两种 CSV 正确共享选择结果。
- `validateSelectedFields()`：全部取消时返回 `valid: false` 并给出明确提示 `"至少需要选择一个字段才能导出"`，`exportAll` 捕获并阻止导出。
- `REQUIRED_FIELD_IDS` 强制保留 Notion 必需字段（`title`→`Name`），用户不可取消，防止 Notion CSV 丢失 `Name` 列。

### 3.2 CSV 编码

**问题**：原先 BOM (`\\uFEFF`) 被直接拼接到第一个表头字符串上，导致 Notion 看到的表头是 `\\uFEFFName` 而非 `Name`，字段粘连。后来干脆移除 BOM，但 Excel 打开 CSV 时中文可能乱码。

**修复**：
- BOM 放在 CSV 文件内容的最开头（`buffer.join('\r\n')` 之前），不与任何表头拼接。
- Excel：BOM 帮助正确识别 UTF-8，中文/日文不乱码。
- Notion：现代导入器会自动剥离 BOM，不计入第一个表头。
- 测试验证：CSV 以 `0xFEFF` 开头，各行列数与表头一致，中文/日文/繁体字符完整保留。

### 3.3 多语言数据完整性

**问题**：原先 `normalizeText` 直接删除 `\\uFFFD` 替换字符，这属于“掩盖”而非“修复”乱码，原始数据被破坏，无法排查编码问题。

**修复**：
- 新增 `detectEncodingIssues(text)`：检测 `\\uFFFD` 替换字符和控制字符，返回检测结果，不修改原始文本。
- `normalizeText` 仅清理控制字符和多余空白，不删除替换字符。
- `parseDetailByMedia` 中对标题调用 `detectEncodingIssues`，结果写入 `encodingStatus` 字段（`ok` / `suspected-mojibake`），原始标题完整保留。

### 3.4 抓取恢复能力

**问题**：原先使用 `sessionStorage`（刷新即丢失），状态按页保存（非按条目），无法中断后恢复，失败条目无法重试。

**修复**：
- `sessionStorage` → `localStorage`：进度跨会话保留，浏览器刷新/意外关闭后可恢复。
- `enrichItemsSequentially(items, onCheckpoint)`：新增逐条 checkpoint 回调，每条条目抓取后立即合并进状态并持久化。
- 每条条目追踪 `fetchStatus`（`completed` / `failed` / `pending`）和 `fetchAttempts`。
- 恢复时跳过 `completed` 条目，避免重复请求；失败条目保留错误信息，可重试。
- `fetchWithRetry` 新增指数退避（`RATE_LIMIT_MS * 2^attempt`），`isRetryableError` 区分可重试错误（429、超时、网络错误、5xx）和不可重试错误（4xx 非 429）。

### 3.5 CSV 安全性

**问题**：原先 `escapeCsvValue` 不处理公式注入，以 `=` / `+` / `-` / `@` 开头的单元格会被 Excel 等电子表格软件解释为公式。

**修复**：
- `escapeCsvValue` 检测公式触发前缀，前置制表符 (`\\t`)，使电子表格将其视为纯文本。制表符在电子表格中不可见，不影响数据内容。
- JSON 原始数据通过 `JSON.stringify` 完整序列化，未做任何修改。

## 4. 测试命令

```bash
# 语法检查
node --check script.js

# 运行自动化测试（Node.js，无需浏览器）
node test_export.mjs

# CSV 基线测试
node test_csv_baseline.mjs
```

## 5. 测试结果

### 5.1 自动化测试（已执行，结果真实）

运行 `node test_export.mjs`，结果：**12 通过，0 失败**。

| # | 测试项 | 结果 |
|---|--------|------|
| 1 | 字段全部选择 | 通过 |
| 2 | 字段部分选择 | 通过 |
| 3 | 字段全部取消（阻止导出） | 通过 |
| 4 | 通用 CSV 与 Notion CSV 字段映射 | 通过 |
| 5 | 中文、日文编码（含 BOM 验证） | 通过 |
| 6 | CSV 特殊字符转义（逗号、引号、换行、空值） | 通过 |
| 7 | CSV 公式注入防护（= / + / - / @） | 通过 |
| 8 | 网络超时和重试（逻辑分类） | 通过 |
| 9 | HTTP 429 处理 | 通过 |
| 10 | 分页去重（media:subjectId） | 通过 |
| 11 | 中途断点恢复（per-item fetchStatus） | 通过 |
| 12 | 失败条目重新抓取（fetchAttempts 递增） | 通过 |

### 5.2 需要浏览器环境的测试（未执行）

以下测试因依赖浏览器 DOM / GM_xmlhttpRequest / localStorage，**未在本环境执行**，结果不可验证，不标记为通过：

- DOM 解析（`parseCurrentPageItems`、`parseDetailByMedia`）
- `GM_xmlhttpRequest` / `fetch` 网络请求
- `localStorage` 状态持久化（实际浏览器环境）
- 字段选择模态框交互（`promptFieldSelection`）
- 实际 CSV 文件下载和 Notion / Excel 导入验证

### 5.3 未完成的验收项

用户要求的“200 条规模验收报告”、“模拟多个分页”、“模拟中途浏览器中断”、“对比导出前后记录数”、“验证 CSV 列数、数据内容和 JSON 完整性”等**需要浏览器环境和模拟豆瓣页面**，无法在当前纯 Node.js 环境中真实执行。下文第 7 节详述已知限制。

## 6. 已知限制

1. **无浏览器 DOM 环境**：`script.js` 是 Userscript，依赖 `document`、`GM_xmlhttpRequest`、`fetch` 等浏览器 API，无法在 Node.js 中直接运行完整流程测试。
2. **无真实豆瓣页面**：无法获取真实豆瓣 HTML 结构，无法验证 DOM 选择器的准确性。
3. **无 Notion / Excel 实际导入验证**：无法在本环境打开 Notion 或 Excel 导入 CSV，无法验证 BOM 在 Notion 中的实际表现（基于文档和常见行为判断，未实测）。
4. **localStorage 持久化未在真实浏览器中验证**：代码逻辑已改为 `localStorage`，但未在浏览器中实际测试刷新后恢复场景。
5. **test_export.mjs 中的函数是 script.js 纯逻辑的副本**：如 script.js 中对应函数有未同步的变更，测试可能失效。需保持两者同步。

## 7. 尚未解决的问题

| 问题 | 说明 | 建议后续处理 |
|------|------|-------------|
| 浏览器端集成测试 | 需要在真实浏览器中加载 script.js，模拟豆瓣页面，验证完整导出流程 | 使用 Playwright / Puppeteer 或浏览器扩展测试环境 |
| Notion CSV 导入实测 | 需要将生成的 CSV 导入 Notion，验证列数和内容 | 人工或自动化 Notion 导入测试 |
| Excel 中文乱码实测 | 需要在 Windows Excel 中打开生成的 CSV，验证中文显示 | 人工验证 |
| 200 条规模验收 | 需要生成 200 条合成数据的模拟页面，验证分页、恢复、去重 | 构建模拟豆瓣服务器或使用浏览器自动化 |
| localStorage 跨会话恢复 | 需要在浏览器中刷新页面，验证导出进度是否保留 | 浏览器端测试 |

## 8. 结论

代码层面的 12 项自动化测试全部通过（12/12）。`node --check script.js` 语法检查通过。未发现 `product-import` 残留代码。所有修改已提交并推送到分支 `arena/dc76fe76-douban-books-movies-music-expo`。

**注意**：因缺乏浏览器环境和真实豆瓣页面，部分用户要求的验收项（200 条规模、分页去重实测、断点恢复实测、Notion/Excel 导入实测）无法在本环境执行，结果未标记为通过。建议在浏览器环境中补充这些测试后再合并到 `main`。
