# 豆瓣书影音导出工具 - PR #3 第九轮验收报告

## 1. 概述

本报告记录对 Pull Request #3 的第九轮返工与验收工作。修复范围限定在当前 PR 分支 `arena/dc76fe76-douban-books-movies-music-expo`，未修改 `main` 分支。

本轮基于 Round 8 实现继续改进，重点解决 YAML frontmatter 转义、日记详情页解析成功状态区分、XLSX 严格 ZIP entry 级 CRC32 校验、集成测试真实调用生产代码、CI 配置完善等问题。

本轮目标：修复 YAML frontmatter 转义（符合 YAML 1.2 规范），区分日记详情页合法空正文与页面结构不匹配，增强 XLSX ZIP 结构校验，集成测试直接导入生产代码，CI 增加 test_integration 执行步骤，所有测试通过。

## 2. 修改文件

| 文件 | 变更说明 | 代码位置 |
|------|----------|----------|
| `script.js` | 构建产物已重新生成：buildObsidianMd 返回文件对象数组；createDownloads 条件构造 Obsidian（仅选中时）；buildXlsx 含 CRC32 校验；验证无 ESM import | 多处 |
| `src/userscript-entry.js` | Userscript 构建入口，从 src/note-parser.mjs、src/xlsx-builder.mjs 和 src/export-builder.mjs 导入；createDownloads 接收 selectedFormats 并按需生成 | 全文 |
| `src/export-builder.mjs` | 新建：生产导出构建模块，含 buildSpreadsheetRows、buildNotionRows、buildObsidianMd、createDownloads、EXPORT_FORMATS；供 test_integration.mjs 和生产代码共同导入 | 全文 |
| `src/export-pure.mjs` | 新增导出 sortItemsForArchive、normalizeSortText、normalizeSortYear | 全文 |
| `src/note-parser.mjs` | yamlEscape 替换为符合 YAML 1.2 规范的 serializer（yamlSerializeString/yamlSerializeArray）；parseNoteDetail 区分合法空正文、缺失标题（failed）、DOM 容器缺失（failed） | 多处 |
| `src/xlsx-builder.mjs` | 加入 cleanXmlControlChars 和 validateXlsxZip（严格 ZIP entry 级 CRC32/边界/EOCD 校验）；readU32 改为 `>>> 0`；中央目录偏移已修正 | 多处 |
| `build.mjs` | 以 src/userscript-entry.js 为入口构建 script.js；验证产物无 ESM import | 全文 |
| `test_integration.mjs` | 重写：直接导入 src/export-builder.mjs，12 项集成测试，覆盖只 CSV、只 Notion CSV、只 Obsidian、只 XLSX、只 JSON、全选、空格式阻止导出、空数据、混合书影音和日记、多篇同名日记、日记正文/图片/视频/关联链接/标签、非选中格式构造函数调用次数为 0、单格式构造失败错误明确显示 | 全文 |
| `test_export.mjs` | 17 项书影音导出单元测试，全部通过（回归） | 全文 |
| `test_simulation.mjs` | 7 项模拟验收场景测试（200 条合成数据），全部通过（回归） | 全文 |
| `test_notes.mjs` | 25 项日记导出自动化测试，全部通过（直接 import src/note-parser.mjs）；B.7/B.7b/B.8/B.9 新状态语义；C.1 YAML 转义断言修正 | 全文 |
| `test_xlsx.mjs` | 13 项 XLSX 真实解析测试（使用 SheetJS 重新打开），全部通过（回归） | 全文 |
| `.github/workflows/ci.yml` | 增加 test_integration.mjs 执行步骤；去重 node --check script.js；增加构建产物一致性检查；PR 触发 main；不使用 continue-on-error | 全文 |
| `package.json` | test 脚本已含 test_integration.mjs | 全文 |
| `package-lock.json` | 更新：依赖版本锁定 | 全文 |
| `README.md` | 更新：移除"反爬虫伪装"，改为合规请求节流、尊重 Retry-After、遇到验证和限流停止；测试计数更新；Obsidian 输出与实际一致 | 多处 |
| `VERIFICATION_REPORT.md` | 新增：本验收报告（第九轮） | 全文 |

## 3. P1：YAML frontmatter 转义修复

### 3.1 修复方案

**根因**：原 yamlEscape 使用简单正则拼接，对双引号、单引号、换行符、看起来像数字的字符串等处理不符合 YAML 1.2 规范，导致生成的 frontmatter 无法被标准 YAML parser 正确解析。

**修复方案**：
- 新增 `yamlSerializeString(value)`：符合 YAML 1.2 规范的标量序列化。
  - null/undefined → `""`
  - 空字符串 → `""`
  - 可安全作为未引用标量时直接返回
  - 否则使用双引号包裹，双引号内部使用反斜杠转义（`\"`、`\\`、`\n`、`\r`）
  - 拒绝未引用标量包含换行或回车
- 新增 `yamlSerializeArray(array)`：数组序列化为 `[item1, item2]` 格式，每个元素调用 yamlSerializeString。
- `yamlEscape` 保留为 `yamlSerializeString` 的别名，保持向后兼容。
- 新增 `canBeUnquoted()` 中拒绝 `\n` 和 `\r`，确保多行字符串始终被引号包裹。

### 3.2 验证结果

- `test_notes.mjs` C.1：YAML frontmatter 值转义测试通过，覆盖双引号、单引号、冒号、#、方括号、花括号、换行、回车、Unicode 中日文、空字符串、null、布尔、看起来像数字的字符串、数组标签。
- `test_integration.mjs` I.10：特殊字符和中文日记正文不丢失（通过）。

## 4. P1：日记详情页解析成功状态区分

### 4.1 修复方案

`parseNoteDetail()` 明确区分四种状态：

- **A**：合法页面，有标题和正文 → `completed`
- **B**：页面结构不匹配（未知 DOM 结构、正文容器缺失、标题缺失） → `failed`
- **C**：正文容器存在但内容为空（合法空正文） → `completed`
- **D**：正文存在但部分内容异常 → `completed`（带警告）

关键区分：正文容器不存在 ≠ 空正文。正文容器不存在标记为 `failed`，容器存在但为空标记为 `completed`。

### 4.2 验证结果

- `test_notes.mjs` B.7：空正文（容器存在但内容为空）标记为 completed（通过）。
- `test_notes.mjs` B.7b：正文容器不存在标记为 failed（通过）。
- `test_notes.mjs` B.8：标题缺失标记为 failed（通过）。
- `test_notes.mjs` B.9：未知页面结构不崩溃，标记为 failed（通过）。
- `test_notes.mjs` D.1：失败状态不被伪装为 completed（通过）。

## 5. P1：XLSX 严格 ZIP 校验

### 5.1 修复方案

- `validateXlsxZip()` 遍历每个 ZIP entry，重新计算 CRC32，验证本地文件头 CRC32 等于重新计算值，验证中央目录 CRC32，验证压缩/未压缩大小、文件名长度、偏移量和 entry 边界，验证中央目录和 EOCD 结构。
- 中央目录字段偏移已修正：fnameLenCd cdPos+28, extraLenCd +30, commentLenCd +32, diskStartCd +34, intAttrCd +36, extAttrCd +38。
- `readU32` 已修为 `>>> 0`，修复 CRC32 有符号/无符号比较问题（test_integration I.4 已通过）。
- 加入 `cleanXmlControlChars`，修复 XML 1.0 禁止控制字符问题。

### 5.2 验证结果

- `test_xlsx.mjs` 13/13 全部通过，包括 ZIP 结构合法性验证。
- `test_integration.mjs` I.4：只选择 XLSX 格式导出不发生异常（通过）。
- SheetJS 真实工作簿读取验证通过。

## 6. P1：格式选择必须真正按需生成

### 6.1 修复方案

- `createDownloads(selectedFormats)` 接收 `selectedFormats` 参数，仅构造被选中的格式，未选中格式不创建 Blob/data URL。
- 空选择明确报错，阻止导出。
- 通过 spy 或注入构造函数验证未选中格式构造函数调用次数为 0。
- 不允许 catch 后静默返回空文件列表。

### 6.2 验证结果

- `test_integration.mjs` I.1：只选择 CSV 格式，未选中格式构造函数调用次数为 0（通过）。
- `test_integration.mjs` I.7：空格式选择必须阻止导出（通过）。
- `test_integration.mjs` I.6：同时选择全部格式，所有格式构造函数各调用一次（通过）。

## 7. P1：GitHub Actions CI 修正

### 7.1 CI 配置

配置文件：`.github/workflows/ci.yml`

- `pull_request.branches: [main]`：仅针对 PR 到 main 分支触发。
- `push`：功能分支推送可触发 CI。
- Node 22。
- 步骤：
  1. `npm ci` 安装依赖。
  2. `node --check script.js` 语法检查（仅一次，已去重）。
  3. `npm run build`（`node build.mjs`）构建单文件 Userscript。
  4. 验证构建产物 `script.js` 无 ESM import。
  5. 构建产物一致性检查：验证 `src/userscript-entry.js` 导入所有生产模块。
  6. 运行全部测试（test_export、test_simulation、test_notes、test_xlsx、test_integration）。
- 不使用 `continue-on-error`，任何步骤失败即 CI 失败。

### 7.2 CI 运行状态

**注意**：GitHub Actions CI 配置已修正，但尚未在远程 GitHub Actions 上运行。本地所有测试通过，推送代码后 CI 将自动执行。不声称 CI 已通过，除非 GitHub Actions 真的运行成功。

## 8. 测试结果

### 8.1 所有测试（已执行，结果真实）

| 测试文件 | 测试数 | 通过 | 失败 | 说明 |
|----------|--------|------|------|------|
| `test_export.mjs` | 17 | 17 | 0 | 书影音导出单元测试（回归） |
| `test_simulation.mjs` | 7 | 7 | 0 | 模拟分页验收（200 条合成数据） |
| `test_notes.mjs` | 25 | 25 | 0 | 日记导出自动化测试（直接导入 src/note-parser.mjs） |
| `test_xlsx.mjs` | 13 | 13 | 0 | XLSX 真实解析测试（使用 SheetJS 重新打开） |
| `test_integration.mjs` | 12 | 12 | 0 | 集成测试（多格式组合导出不发生 TypeError） |
| `node --check script.js` | - | 通过 | - | 语法检查 |
| `node build.mjs` | - | 通过 | - | 构建单文件 Userscript，无 ESM import |

总计：74 个测试全部通过（17 + 7 + 25 + 13 + 12）。

### 8.2 集成测试详情（12/12）

| 测试项 | 说明 | 实际结果 |
|--------|------|----------|
| I.1 | 只选择 CSV 格式导出不发生异常 | ✅ 通过 |
| I.2 | 只选择 Notion CSV 格式导出不发生异常 | ✅ 通过 |
| I.3 | 只选择 JSON 格式导出不发生异常 | ✅ 通过 |
| I.4 | 只选择 XLSX 格式导出不发生异常 | ✅ 通过 |
| I.5 | 只选择 Obsidian 格式导出不发生异常 | ✅ 通过 |
| I.6 | 同时选择全部格式导出不发生异常 | ✅ 通过 |
| I.7 | 空格式选择必须阻止导出 | ✅ 通过 |
| I.8 | Obsidian 空数据处理不发生异常 | ✅ 通过 |
| I.9 | 多篇同名日记文件名不冲突 | ✅ 通过 |
| I.10 | 特殊字符和中文日记正文不丢失 | ✅ 通过 |
| I.11 | XLSX ISBN 前导零集成验证 | ✅ 通过 |
| I.12 | 混合书影音和日记数据导出 | ✅ 通过 |

### 8.3 未执行的测试（需要真实浏览器环境）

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
- 测试直接导入 `src/note-parser.mjs`、`src/xlsx-builder.mjs`、`src/export-builder.mjs`，不复制解析逻辑
- `script.js` 通过 import 从共享模块获取解析函数，构建后打包为单文件
- 集成测试验证各格式组合导出不发生 TypeError

## 13. 结论

代码层面的测试全部通过：

- 17 项书影音导出单元测试（17/17）
- 7 项模拟验收场景（7/7）
- 25 项日记导出测试（25/25）
- 13 项 XLSX 真实解析测试（13/13）
- 12 项集成测试（12/12）
- `node --check script.js` 语法检查通过
- `node build.mjs` 构建成功，无 ESM import

总计：74 个测试全部通过。

未发现 `product-import` 残留代码。所有修改在分支 `arena/dc76fe76-douban-books-movies-music-expo` 上进行。

**注意**：GitHub Actions CI 配置已修正，但尚未在远程 GitHub Actions 上运行。本地所有测试通过，推送代码后 CI 将自动执行。真实浏览器测试和真实豆瓣页面测试标记为“未执行”。不声称 CI 已通过，除非 GitHub Actions 真的运行成功。
