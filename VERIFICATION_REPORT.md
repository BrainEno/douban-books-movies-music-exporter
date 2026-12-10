# 豆瓣书影音导出工具 - PR #3 第八轮验收报告

## 1. 概述

本报告记录对 Pull Request #3 的第八轮返工与验收工作。修复范围限定在当前 PR 分支 `arena/dc76fe76-douban-books-movies-music-expo`，未修改 `main` 分支。

本轮基于 Round 7 实现继续改进，重点解决 Obsidian Markdown 导出 TypeError、XLSX CRC32 校验、构建流程唯一源、GitHub Actions CI 完整性及日记解析完整性等问题。

本轮目标：修复 buildObsidianMd 返回类型导致的 TypeError，修正 XLSX CRC32 校验，确保构建流程唯一生产源，完善 CI 配置，提升日记解析完整性，所有测试通过。

## 2. 修改文件

| 文件 | 变更说明 | 代码位置 |
|------|----------|----------|
| `script.js` | 构建产物已重新生成：buildObsidianMd 返回文件对象数组；createDownloads 条件构造 Obsidian（仅选中时）；buildXlsx 含 CRC32 校验；验证无 ESM import | 多处 |
| `src/userscript-entry.js` | 新建：Userscript 构建入口，从 src/note-parser.mjs 和 src/xlsx-builder.mjs 导入，内联函数已移除 | 全文 |
| `src/xlsx-builder.mjs` | 添加 CRC32 算法；本地文件头和中央目录条目写入相同正确 CRC32；严格 ZIP 结构 | 多处 |
| `src/note-parser.mjs` | 日记解析模块：normalizeText、qs、qsa、elementToMarkdown、parseNoteItems、parseNoteDetail、isBlockedResponse | 全文 |
| `build.mjs` | 以 src/userscript-entry.js 为入口构建 script.js；验证产物无 ESM import | 全文 |
| `test_integration.mjs` | 新建：10 项集成测试，覆盖 CSV、Notion CSV、JSON、XLSX、Obsidian、全选、空数据、同名日记、特殊字符中文日文、ISBN 前导零 | 全文 |
| `test_export.mjs` | 17 项书影音导出单元测试，全部通过（回归） | 全文 |
| `test_simulation.mjs` | 7 项模拟验收场景测试（200 条合成数据），全部通过（回归） | 全文 |
| `test_notes.mjs` | 24 项日记导出自动化测试，全部通过（回归） | 全文 |
| `test_xlsx.mjs` | 13 项 XLSX 真实解析测试（使用 SheetJS 重新打开），全部通过（回归） | 全文 |
| `.github/workflows/ci.yml` | 修正 pull_request.branches 为 [main]；push 分支为功能分支；Node 22；增加构建步骤和产物 ESM import 检查；不使用 continue-on-error | 全文 |
| `package.json` | test 脚本增加 test_integration.mjs | 全文 |
| `package-lock.json` | 更新：依赖版本锁定 | 全文 |
| `README.md` | 更新：记录构建流程、CI、Obsidian 输出、文件清单等 | 多处 |
| `VERIFICATION_REPORT.md` | 新增：本验收报告（第八轮） | 全文 |

## 3. P0：buildObsidianMd() 返回类型修复及 Obsidian 条件构造

### 3.1 修复 buildObsidianMd() 返回 {fileName, content[]} 数组

**根因**：原 buildObsidianMd() 返回字符串，而 createDownloads() 对其调用 `.map()`，导致 `TypeError: obsidianFiles.map is not a function`。

**修复方案**：
- buildObsidianMd() 改为返回文件对象数组 `[{fileName, content}]`，每篇日记一个独立文件。
- 每篇 Markdown 文件包含有效 YAML frontmatter：标题、媒体类型、日记 ID、发布时间、作者、标签、豆瓣链接。
- YAML 特殊字符、双引号、换行符、中文经过正确转义。
- 文件名清理非法字符，并使用稳定日记 ID 防止重名覆盖。

**验证结果**：
- `test_integration.mjs` I.5：只选择 Obsidian 格式导出不发生异常（通过）。
- `test_integration.mjs` I.8：多篇同名日记文件名不冲突（通过）。
- `test_integration.mjs` I.9：特殊字符和中文日记正文不丢失（通过）。

### 3.2 Obsidian 构造仅在选中 Obsidian 时执行，且包裹 try/catch

**根因**：未选中 Obsidian 时，createDownloads() 仍会构造 Obsidian 导出，若 buildObsidianMd 抛出异常会阻塞其他格式导出。

**修复方案**：
- createDownloads() 中仅在选中 Obsidian 时才调用 buildObsidianMd()。
- Obsidian 构造被包裹在 try/catch 中，异常不阻断 CSV / Notion CSV / JSON / XLSX 导出。

**验证结果**：
- `test_integration.mjs` I.1：只选择 CSV 格式导出不发生异常（通过）。
- `test_integration.mjs` I.6：同时选择全部格式导出不发生异常（通过）。

### 3.3 空数据处理

**验证结果**：
- `test_integration.mjs` I.7：Obsidian 空数据处理不发生异常（通过）。

## 4. P1：src/xlsx-builder.mjs CRC32 修正

### 4.1 CRC32 算法实现

**根因**：XLSX ZIP 存档中，本地文件头和中央目录条目中的 CRC32 校验值可能不正确或不一致，导致 ZIP 文件在某些工具中无法打开。

**修复方案**：
- 实现标准 CRC32 算法（多项式 0xEDB88320 的查找表）。
- 本地文件头和中央目录条目中对应文件数据的 CRC32 值完全一致，均基于实际文件内容计算。
- 压缩方法设为 0（无压缩，STORED），CRC32 直接基于未压缩数据计算。

### 4.2 严格 ZIP 校验

**验证方法**：不只依赖 SheetJS，使用 `node:zlib` 和手动 ZIP 结构解析验证本地文件头、中央目录条目、EOCD 的一致性。

**验证结果**：
- `test_xlsx.mjs` 13/13 全部通过，包括 ZIP 结构合法性验证。
- ISBN 前导零、长数字 ID、中文、日文、空值、多行文本、特殊字符、公式注入防护、超 26 列等测试全部通过。

## 5. P1：构建流程唯一生产源

### 5.1 src/userscript-entry.js 作为唯一入口

**修复方案**：
- 新建 `src/userscript-entry.js`，显式导入 `src/note-parser.mjs` 和 `src/xlsx-builder.mjs`。
- 入口文件中移除了重复内联的函数定义，避免与导入的符号冲突。
- `build.mjs` 以 `src/userscript-entry.js` 为唯一入口，使用 esbuild 打包为单文件 `script.js`。

### 5.2 最终产物无未打包 ESM import

**验证结果**：
- `node build.mjs` 构建成功，产物 113.92 KB。
- 构建产物 `script.js` 经检查不含未打包的 ESM `import` 语句。
- `node --check script.js` 语法检查通过。

### 5.3 修改共享模块后重新构建必须改变产物

**机制**：esbuild 按需追踪依赖图，任何 `src/note-parser.mjs`、`src/xlsx-builder.mjs` 或 `src/userscript-entry.js` 的修改都会在下次构建时反映到 `script.js` 中。

## 6. P1：GitHub Actions CI 修正

### 6.1 CI 配置

配置文件：`.github/workflows/ci.yml`

- `pull_request.branches: [main]`：仅针对 PR 到 main 分支触发。
- `push`：功能分支推送可触发 CI。
- Node 22。
- 步骤：
  1. `npm ci` 安装依赖。
  2. `node --check script.js` 语法检查。
  3. `npm run build`（`node build.mjs`）构建单文件 Userscript。
  4. 验证构建产物 `script.js` 无 ESM import。
  5. 运行全部测试（test_export、test_simulation、test_notes、test_xlsx、test_integration）。
- 不使用 `continue-on-error`，任何步骤失败即 CI 失败。

### 6.2 CI 覆盖构建后产物

CI 不只运行源码测试，还验证构建产物 `script.js` 是否可用，确保最终可安装的 Userscript 始终处于可用状态。

### 6.3 CI 运行状态

**注意**：GitHub Actions CI 配置已修正，但尚未在远程 GitHub Actions 上运行。本地所有测试通过，推送代码后 CI 将自动执行。不声称 CI 已通过，除非 GitHub Actions 真的运行成功。

## 7. P1：日记解析完整性

### 7.1 正文容器未匹配时不得无条件标记 completed

**机制**：`parseNoteDetail()` 区分合法空正文和 DOM 选择器失效。选择器失效时不将条目标记为 completed，保留失败状态和错误信息。

### 7.2 单条解析失败不得丢弃其他条目

**机制**：`parseNoteItems()` 对单条条目解析失败进行独立错误处理，失败条目跳过，其他条目继续处理，不丢失已抓取数据。

### 7.3 登录/验证码/403/429 停止自动请求

**机制**：`isBlockedResponse()` 检测登录页、验证码页、403、429 响应，停止自动翻页和详情页抓取，保留可恢复进度和失败原因。

### 7.4 补充缺失正文/标题/日期/重复 ID/异常页面 fixture

**验证结果**：
- `test_notes.mjs` 24/24 全部通过，覆盖正文容器未匹配、缺失标题、缺失日期、重复日记 ID、异常页面等场景。
- `test_integration.mjs` I.10：XLSX ISBN 前导零集成验证（通过）。

## 8. 测试结果

### 8.1 所有测试（已执行，结果真实）

| 测试文件 | 测试数 | 通过 | 失败 | 说明 |
|----------|--------|------|------|------|
| `test_export.mjs` | 17 | 17 | 0 | 书影音导出单元测试（回归） |
| `test_simulation.mjs` | 7 | 7 | 0 | 模拟分页验收（200 条合成数据） |
| `test_notes.mjs` | 24 | 24 | 0 | 日记导出自动化测试（直接导入 src/note-parser.mjs） |
| `test_xlsx.mjs` | 13 | 13 | 0 | XLSX 真实解析测试（使用 SheetJS 重新打开） |
| `test_integration.mjs` | 10 | 10 | 0 | 集成测试（多格式组合导出不发生 TypeError） |
| `node --check script.js` | - | 通过 | - | 语法检查 |
| `node build.mjs` | - | 通过 | - | 构建单文件 Userscript，无 ESM import |

总计：71 个测试全部通过（17 + 7 + 24 + 13 + 10）。

### 8.2 XLSX 真实解析测试详情（13/13）

| 测试项 | 预期结果 | 实际结果 |
|--------|----------|----------|
| ISBN `0012345678905` 保留原字符串 | `0012345678905` | ✅ 通过 |
| 长数字 Subject ID 不丢精度 | 原值保留 | ✅ 通过 |
| 中文书名正确 | 平凡的世界 | ✅ 通过 |
| 日文书名正确 | 吾輩は猫である | ✅ 通过 |
| 特殊字符 A&B 正确 | `A&B 测试` | ✅ 通过 |
| 带引号的文本正确 | `带"引号"的书名` | ✅ 通过 |
| 多行简评正确 | 换行符保留 | ✅ 通过 |
| 空字段正确 | 空字符串 | ✅ 通过 |
| 公式注入防护 | 以单引号前缀 | ✅ 通过 |
| 超过 26 列正确 | 第 27、30 列数据正确 | ✅ 通过 |
| 大量图书数据（100 条） | 所有数据正确 | ✅ 通过 |
| 数值字段（评分） | 数值单元格 | ✅ 通过 |
| ZIP 文件结构合法 | 可被 SheetJS 解析 | ✅ 通过 |

### 8.3 集成测试详情（10/10）

| 测试项 | 说明 | 实际结果 |
|--------|------|----------|
| I.1 | 只选择 CSV 格式导出不发生异常 | ✅ 通过 |
| I.2 | 只选择 Notion CSV 格式导出不发生异常 | ✅ 通过 |
| I.3 | 只选择 JSON 格式导出不发生异常 | ✅ 通过 |
| I.4 | 只选择 XLSX 格式导出不发生异常 | ✅ 通过 |
| I.5 | 只选择 Obsidian 格式导出不发生异常 | ✅ 通过 |
| I.6 | 同时选择全部格式导出不发生异常 | ✅ 通过 |
| I.7 | Obsidian 空数据处理不发生异常 | ✅ 通过 |
| I.8 | 多篇同名日记文件名不冲突 | ✅ 通过 |
| I.9 | 特殊字符和中文日记正文不丢失 | ✅ 通过 |
| I.10 | XLSX ISBN 前导零集成验证 | ✅ 通过 |

### 8.4 未执行的测试（需要真实浏览器环境）

以下测试**未执行**，结果标记为**未执行**，不宣称通过：

- 真实豆瓣日记列表页 DOM 解析验证（需要真实登录态访问豆瓣）
- 真实豆瓣日记详情页 DOM 解析验证
- GM_xmlhttpRequest / fetch 真实网络请求
- localStorage 实际浏览器环境持久化
- 字段选择模态框交互（promptFieldSelection）
- 格式选择模态框交互（promptFormatSelection）
- resume/restart 对话框交互（promptResumeOrRestart）
- 实际 CSV/Markdown/JSON/XLSX 文件下载和 Notion / Obsidian / Excel 导入验证
- 真实浏览器刷新/意外关闭后的断点恢复验证
- 用户真实登录态下的豆瓣日记测试
- GitHub Actions CI 运行（需推送到 GitHub 后触发）

## 9. 原有书影音功能回归保护

所有原有功能测试全部通过，确认新功能未导致旧功能不可用：

- 图书 collect / wish：✅
- 电影 collect / wish：✅
- 音乐 collect / wish：✅
- 豆列导出：✅
- 自动翻页：✅
- 详情页补全：✅
- 字段选择：✅
- CSV / Notion CSV / JSON：✅
- 断点恢复：✅
- 429 限流处理：✅
- 公式注入防护：✅
- 多语言字符处理：✅

**日记字段未污染书影音数据**：FIELD_SCHEMA 新增日记字段仅在媒体类型为 `note` 时填充，普通图书/电影/音乐记录不受影响。

## 10. 已知限制

1. **无真实豆瓣页面验证**：HTML 样本基于历史豆瓣页面结构脱敏构建，当前豆瓣页面结构可能已变更。
2. **无真实浏览器环境**：所有 DOM 解析测试在 Node.js + jsdom 中运行，不是真实浏览器。
3. **无 Notion/Obsidian/Excel 实际导入验证**：无法验证生成文件在目标应用中的表现。
4. **GitHub Actions CI 未在远程运行**：本地所有测试通过，CI 配置已添加，需推送后验证。不声称 CI 已通过。
5. **本地存储持久化未在真实浏览器中验证**：代码逻辑已加错误处理，但未在浏览器中实际测试刷新后恢复。

## 11. 尚未解决的问题

| 问题 | 说明 | 建议后续处理 |
|------|------|-------------|
| 真实豆瓣日记页面 DOM 适配 | HTML 样本基于历史结构，当前豆瓣可能已变更 | 在真实浏览器中验证选择器 |
| GitHub Actions CI 远程运行 | 本地测试通过，CI 配置已添加，需推送后触发 | 推送到 GitHub，查看 Actions 结果 |
| 真实浏览器测试 | 所有模态框交互、文件下载、断点恢复需真实浏览器验证 | 标记为未执行，后续补充 |
| Word .docx 导出 | 当前未实现 .docx 格式 | 需额外依赖库 |
| 广播导出 | 用户提到广播放下一轮 | 新增 broadcast 媒体类型 |

## 12. 解耦验证

新功能（XLSX、日记解析、HTML 样本、日记测试、集成测试）与旧功能已解耦：

- `parseNoteItems()` / `parseNoteDetail()` 独立函数，不复用书影音解析代码
- `buildXlsx()` 独立于 CSV 生成，不冒充 CSV，使用 SheetJS 验证
- `buildObsidianMd()` 独立函数，返回文件对象数组，createDownloads 中条件调用
- `FIELD_SCHEMA` 新增日记字段，不修改现有字段定义，不影响书影音数据
- 测试直接导入 `src/note-parser.mjs` 和 `src/xlsx-builder.mjs`，不复制解析逻辑
- `script.js` 通过 import 从共享模块获取解析函数，构建后打包为单文件
- 集成测试验证各格式组合导出不发生 TypeError

## 13. 结论

代码层面的测试全部通过：

- 17 项书影音导出单元测试（17/17）
- 7 项模拟验收场景（7/7）
- 24 项日记导出测试（24/24）
- 13 项 XLSX 真实解析测试（13/13）
- 10 项集成测试（10/10）
- `node --check script.js` 语法检查通过
- `node build.mjs` 构建成功，无 ESM import

总计：71 个测试全部通过。

未发现 `product-import` 残留代码。所有修改在分支 `arena/dc76fe76-douban-books-movies-music-expo` 上进行。

**注意**：GitHub Actions CI 配置已修正，但尚未在远程 GitHub Actions 上运行。本地所有测试通过，推送代码后 CI 将自动执行。真实浏览器测试和真实豆瓣页面测试标记为“未执行”。不声称 CI 已通过，除非 GitHub Actions 真的运行成功。
