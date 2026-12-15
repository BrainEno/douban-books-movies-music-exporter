# 豆瓣书影音导出工具 - PR #3 第十轮至第十二轮验收报告

## 1. 概述

本报告记录对 Pull Request #3 的第十轮至第十二轮返工与验收工作。修复范围限定在当前 PR 分支 `arena/dc76fe76-douban-books-movies-music-expo`，未修改 `main` 分支。

第十轮基于 Round 9 实现继续改进，重点解决日记列表解析生产调用链错误、CI 构建产物一致性检查失效、YAML frontmatter 缺乏真正 YAML Parser 验证、XLSX ZIP 缺乏负向测试、npm audit 安全告警等问题。

第十一轮重点修复了第十轮遗留的 CI 阻断问题：
- `package-lock.json` 与 `package.json` 不一致（`yaml@2.9.1` 缺失于 lockfile），导致 `npm ci` 失败
- `PARSE_STATUS_BLOCKED` / `PARSE_STATUS_STRUCTURE_MISMATCH` 未定义的常量引用，应为 `PARSE_STATUS.BLOCKED` / `PARSE_STATUS.STRUCTURE_MISMATCH`
- CI 构建产物一致性检查中 `export-pure` 未直接导入于 `userscript-entry.js`，改为验证 `export-builder.mjs` 的传递依赖

第十二轮重点修复了日记列表 BLOCKED 检测的误判问题：
- 替换全页面文本扫描为基于 DOM 特征的检测（登录表单、验证码图片/输入框、拦截容器、页面标题）
- 正常日记摘要/标题包含“登录”“异常”“验证码”“账号密码”等词不再误判为 BLOCKED
- 真正登录页面和验证码页面仍返回 BLOCKED
- 修正 A.6 测试标题与实际断言一致（无列表容器=STRUCTURE_MISMATCH）

第十二轮目标：消除正常日记内容触发 BLOCKED 的误判，并让最新提交的完整 CI 真实通过。

## 2. 修改文件

| 文件 | 变更说明 | 代码位置 |
|------|----------|----------|
| `script.js` | 构建产物已重新生成：包含 BLOCKED 检测误判修复，验证无 ESM import | 多处 |
| `src/userscript-entry.js` | 修复 `parseNoteItems(mode)` → `parseNoteItems(document, mode)`；导入 PARSE_STATUS；日记列表解析状态分级处理（BLOCKED/STRUCTURE_MISMATCH/EMPTY/OK） | 多处 |
| `src/note-parser.mjs` | `parseNoteItems` 返回 `{ items, status }` 结构，区分 OK/EMPTY/STRUCTURE_MISMATCH/BLOCKED；`isBlockedPage()` 改为基于 DOM 特征检测（登录表单、验证码、拦截容器、页面标题），不再全页面文本扫描 | 多处 |
| `src/export-builder.mjs` | 无实质变更，保持与生产代码一致 | - |
| `src/export-pure.mjs` | 无实质变更，保持与生产代码一致 | - |
| `src/xlsx-builder.mjs` | `validateXlsxZip` 已导出，供负向测试使用 | - |
| `build.mjs` | 以 src/userscript-entry.js 为入口构建 script.js；验证产物无 ESM import | 全文 |
| `test_notes.mjs` | 33 个测试全部通过；新增 A.12-A.16 覆盖 BLOCKED 误判场景（日记摘要/标题含登录/异常/验证码/账号密码等关键词应正常解析）、真正登录页面和验证码页面仍返回 BLOCKED；A.6 标题修正为与实际断言一致 | 全文 |
| `test_xlsx.mjs` | 19 个测试全部通过；新增 X.14-X.19 六个 ZIP 负向测试（修改 entry 数据、local header CRC32、central directory CRC32、entry offset、文件名长度、EOCD 条目数） | 全文 |
| `test_integration.mjs` | 12 个测试全部通过（回归） | - |
| `test_yaml_frontmatter.mjs` | 新建：13 个 YAML Parser 真正解析测试，使用 `yaml` 库解析 buildObsidianMd 生成的 frontmatter，断言字段值与原始数据一致 | 全文 |
| `.github/workflows/ci.yml` | 修正构建产物一致性检查（移除对入口文件自身导入的检查，移除未直接导入的 export-pure，改为验证 export-builder 的传递依赖）；统一使用 `npm test` 执行全部测试；增加构建产物 ESM 语句检查（第十一轮修复） | 全文 |
| `package.json` | 新增 `yaml` 依赖；test 脚本增加 `test_yaml_frontmatter.mjs` | 全文 |
| `package-lock.json` | 更新：新增 yaml 依赖及其依赖树（第十轮）；第十一轮同步与 package.json 保持一致，修复 npm ci 不一致错误 | 全文 |
| `README.md` | 更新测试计数，增加 test_yaml_frontmatter.mjs 说明 | 多处 |
| `VERIFICATION_REPORT.md` | 新增：本验收报告（第十轮至第十二轮） | 全文 |

## 3. P1：修复日记列表解析的生产调用错误

### 3.1 修复 `parseNoteItems(document, mode)` 调用

**根因**：`src/userscript-entry.js` 的 `runExport()` 中调用 `parseNoteItems(mode)`，只传入 mode 字符串，未传入 `document`。`parseNoteItems(doc, mode)` 的第一个参数应为 DOM Document，第二个为 mode。这会导致字符串被当作 DOM 文档处理，解析失败。

**修复方案**：
- 将 `parseNoteItems(mode)` 改为 `parseNoteItems(document, mode)`
- 导入 `PARSE_STATUS` 常量从 `src/note-parser.mjs`
- 日记列表解析状态分级处理：
  - `BLOCKED`：检测到登录/验证/错误页面，停止导出并提示用户
  - `STRUCTURE_MISMATCH`：未识别到列表容器，停止导出并提示页面结构变更
  - `EMPTY`：容器存在但无条目，提示空列表
  - `OK`：正常解析，继续流程

**验证结果**：
- `test_notes.mjs` A.9：未知页面结构返回 structure-mismatch 状态（通过）
- `test_notes.mjs` A.10：登录验证页面返回 blocked 状态（通过）
- `test_notes.mjs` A.11：容器存在但无条目返回 EMPTY 状态（通过）
- `test_integration.mjs` 12/12 全部通过（回归）

### 3.2 检查 `parseNoteDetail` 调用（原结论错误，2026-12-14 更正）

> **原文**："`parseNoteDetail(doc, item)` 在 `enrichItem` 中已正确传入 `doc` 和 `item` 参数，无接线错误。"
>
> **这句话是错的，错在只核对了调用点的形参列表。** 签名确实正确，但整个调用点在当时的生产链路上
> **不可达**：分派条件是 `item.media === "note"`，而 `parseNoteItems()` 生成的日记条目只写 `mediaType`、
> 不写 `media`，于是日记永远落进书影音分支，`parseNoteDetail` / `elementToMarkdown` / 图片 / 标签 /
> 发布时间**一行都没有执行**，`enrichItem` 却又把 `fetchStatus` 强制写成 `completed` ——
> 结果是"导出成功"的提示下静默丢掉日记正文。这就是 `CODE_REVIEW.md` 的 **P0-2**。

现状（阶段 1 修复后）：

- `media` 是唯一真源，`note-parser` 生成条目时即写入；分派统一走 `resolveItemMediaType(item)`。
- 日记条目确实进入 `parseNoteDetail(doc, item)`，正文/图片/标签/发布时间随详情抓取写入。
- 证据：`test_notes.mjs`（33 个测试）与 `test_e2e.mjs` 场景 4 的 E2E.4「日记导出必须含正文」
  （端到端断言的是**产物内容**，不是函数有没有被调用）。

**教训已写进 `CODE_REVIEW.md` §7.2 与 `STAGE0_VALIDATION.md`**：验收"某函数被正确调用"时，
只看调用点的参数等于没验收，必须同时证明"控制流能够到达那里"。

## 4. P1：区分空日记列表与页面结构失配

### 4.1 修复方案

`parseNoteItems()` 现在返回 `{ items, status }` 结构，状态枚举：

| 状态 | 含义 | 处理方式 |
|------|------|----------|
| `OK` | 识别到日记条目 | 继续抓取详情 |
| `EMPTY` | 列表容器存在但无可提取条目 | 提示空列表，可继续（若有历史数据） |
| `STRUCTURE_MISMATCH` | 未识别到任何列表容器 | 停止导出，提示页面结构已变更 |
| `BLOCKED` | 检测到登录/验证/错误页面 | 停止导出，提示需要登录 |

不再静默返回空数组掩盖结构失配问题。

**验证结果**：
- `test_notes.mjs` A.6：无列表容器返回 STRUCTURE_MISMATCH（通过）
- `test_notes.mjs` A.9：未知页面结构返回 structure-mismatch（通过）
- `test_notes.mjs` A.10：登录页面返回 blocked（通过）
- `test_notes.mjs` A.11：容器存在但无条目返回 EMPTY（通过）

## 5. P1：修复 GitHub Actions CI

### 5.1 CI 配置修正

配置文件：`.github/workflows/ci.yml`

**修复的问题**：
- 构建产物一致性检查中，`EXPECTED_IMPORTS` 列表包含了 `userscript-entry` 本身，导致检查入口文件是否导入自身，始终失败
- 各测试分步执行，不够统一

**修复方案**：
- 从 `EXPECTED_IMPORTS` 中移除 `userscript-entry`（入口文件不应导入自身）
- 正确验证入口导入：`note-parser`、`export-builder`、`xlsx-builder`、`export-pure`
- 统一使用 `npm test` 执行全部测试
- 增加构建产物未打包 ESM 语句检查

**CI 步骤**：
1. `npm ci` 安装依赖
2. `npm run build` 构建单文件 Userscript
3. `node --check script.js` 语法检查
4. 验证构建产物无 ESM import/export
5. 构建产物一致性检查（验证入口导入所有生产模块）
6. `npm test` 执行全部测试（test_export、test_simulation、test_notes、test_xlsx、test_integration、test_yaml_frontmatter）
- 不使用 `continue-on-error`，任何步骤失败即 CI 失败

### 5.2 CI 运行状态

**GitHub Actions CI 已在第十二轮最新提交上真实通过**：

- **Run URL**: https://github.com/BrainEno/douban-books-movies-music-exporter/actions/runs/48551571536
- **Commit**: `83cd0d2425d7ae130e4de03cfbf625691f7528b3`
- **所有步骤全部通过**：
  1. 检出代码 ✅
  2. 安装 Node.js ✅
  3. 安装依赖 (`npm ci`) ✅
  4. 构建 Userscript ✅
  5. 语法检查 (`node --check script.js`) ✅
  6. 验证构建产物不包含 ESM import ✅
  7. 构建产物一致性检查 ✅
  8. 运行完整测试套件 (`npm test`) ✅

### 5.3 P1：修复日记列表 BLOCKED 检测误判

**根因**：`isBlockedPage()` 之前扫描整个 `body.textContent`，正常日记摘要或标题只要出现“登录”“异常”“验证码”“账号密码”等关键词，就会被错误判定为登录/验证拦截页面，导致正常用户的日记列表无法导出。

**修复方案**：
- 不再仅凭整个页面出现某个关键词判定 BLOCKED
- 优先检查具有明确意义的 DOM 特征：
  - 登录表单：`form[action*="/passport/login"]`、`form[action*="/login"]`、`#input-email`、`#input-password`
  - 验证码：`#captcha_image`、`#captcha-image`、`img[src*="captcha"]`、`input[name="captcha-solution"]`
  - 拦截容器：`#blocked-reason`、`#error-container`、`.rate-limit-page`、`.blocked-page`
  - 页面标题：仅限 `title` 标签，匹配“登录”“登录豆瓣”“captcha”“验证码”
- 如果页面不包含上述任何 DOM 特征，即使正文中出现相关关键词，也不会被判定为 BLOCKED

**验证结果**：
- `test_notes.mjs` A.12：日记摘要包含“登录” → 正常解析（OK，不再误判 BLOCKED）
- `test_notes.mjs` A.13：日记摘要包含“异常” → 正常解析（OK）
- `test_notes.mjs` A.14：日记摘要包含“验证码” → 正常解析（OK）
- `test_notes.mjs` A.15：日记标题包含“账号密码” → 正常解析（OK）
- `test_notes.mjs` A.10：真正登录页面（含登录表单 + CAPTCHA） → 仍返回 BLOCKED
- `test_notes.mjs` A.16：真正验证码页面（含 CAPTCHA 图片和输入框） → 仍返回 BLOCKED
- `test_notes.mjs` A.9：未识别页面结构 → 仍返回 STRUCTURE_MISMATCH
- `test_notes.mjs` A.6/A.11：无列表容器 vs 容器存在但无条目 → 仍然严格区分 STRUCTURE_MISMATCH/EMPTY

## 6. P1：用真正的 YAML Parser 验证 Obsidian Frontmatter

### 6.1 依赖引入

- 新增 `yaml@^2.9.1` 作为 devDependency
- 在 `test_yaml_frontmatter.mjs` 中使用 `yaml` 库的 `parse` 函数解析生成的 frontmatter

### 6.2 验证方法

测试从 `buildObsidianMd()` 生成的 Markdown 文件中提取 frontmatter（`---` 之间的内容），使用 `yaml.parse()` 解析，然后对解析后的字段逐一比对原始数据。

### 6.3 测试覆盖（13/13）

| 测试项 | 验证内容 | 结果 |
|--------|----------|------|
| Y.1 | 双引号字段值正确解析 | ✅ 通过 |
| Y.2 | 单引号字段值正确解析 | ✅ 通过 |
| Y.3 | 冒号字段值正确解析 | ✅ 通过 |
| Y.4 | # 号字段值正确解析 | ✅ 通过 |
| Y.5 | 方括号和花括号正确解析 | ✅ 通过 |
| Y.6 | 换行字段值正确解析 | ✅ 通过 |
| Y.7 | 中文和日文字段值正确解析 | ✅ 通过 |
| Y.8 | 空字符串字段值正确解析 | ✅ 通过 |
| Y.9 | 看起来像数字的字符串保留为字符串 | ✅ 通过 |
| Y.10 | true/false 字符串保留为字符串 | ✅ 通过 |
| Y.11 | 包含特殊字符的数组标签正确解析 | ✅ 通过 |
| Y.12 | 前后空格字段值正确解析 | ✅ 通过 |
| Y.13 | 所有 frontmatter 字段与原始数据一致 | ✅ 通过 |

## 7. P2：增强 XLSX ZIP 校验的正反向测试

### 7.1 正向测试（13/13）

使用 SheetJS 真实打开生成的 XLSX，验证业务数据完整性，包括 ISBN 前导零、长数字、中文、日文、特殊字符、引号、多行文本、空字段、公式注入防护、超过 26 列、大量数据、数值字段。

### 7.2 负向测试（6/6）

对生成的 XLSX ZIP 进行结构破坏，验证 `validateXlsxZip()` 能够识别并拒绝损坏文件：

| 测试项 | 破坏方式 | 预期结果 | 实际结果 |
|--------|----------|----------|----------|
| X.14 | 修改 entry 数据字节 | CRC32 不匹配，被拒绝 | ✅ 通过 |
| X.15 | 修改 local header CRC32 | CRC32 不匹配，被拒绝 | ✅ 通过 |
| X.16 | 修改 central directory CRC32 | CRC32 不匹配，被拒绝 | ✅ 通过 |
| X.17 | 修改 entry offset | 边界越界，被拒绝 | ✅ 通过 |
| X.18 | 修改文件名长度 | 长度不一致，被拒绝 | ✅ 通过 |
| X.19 | 修改 EOCD 条目数 | 条目数不一致，被拒绝 | ✅ 通过 |

**压缩方法约束**：当前生成器使用 STORED 方法（无压缩），校验器明确约束支持范围，不对其他压缩方法计算 CRC32。

## 8. P2：npm audit 安全告警

### 8.1 审计结果

执行 `npm audit` 后报告：

```
xlsx  *
Severity: high
Prototype Pollution in sheetJS - https://github.com/advisories/GHSA-4r6h-8v6p-xvw6
SheetJS Regular Expression Denial of Service (ReDoS) - https://github.com/advisories/GHSA-5pgg-2g8v-p4x9
No fix available
node_modules/xlsx

1 high severity vulnerability
```

### 8.2 评估

- **受影响依赖**：`xlsx@0.18.5`（SheetJS）
- **漏洞类型**：Prototype Pollution 和 ReDoS
- **修复状态**：上游无可用修复版本（"No fix available"）
- **依赖路径**：直接依赖（devDependencies）
- **风险等级**：high

### 8.3 处理方案

由于上游无可用修复版本，且不允许使用 `npm audit fix --force` 盲目升级破坏兼容性，当前策略：

1. **文档化**：在验收报告中明确记录漏洞编号、受影响依赖、版本范围和依赖路径
2. **风险隔离**：`xlsx` 仅作为开发依赖用于测试环境 SheetJS 读取验证，不随 Userscript 发布到生产环境
3. **后续跟踪**：持续关注 `xlsx` 包的安全修复版本，一旦可用立即升级

不允许通过忽略告警或关闭审计来让 CI 看起来通过。

## 9. 生产导出链路重新审查

### 9.1 模块依赖关系

```
script.js (构建产物)
  └── src/userscript-entry.js (构建入口)
        ├── src/note-parser.mjs (parseNoteItems, parseNoteDetail, PARSE_STATUS, yamlSerialize...)
        ├── src/xlsx-builder.mjs (buildXlsx, validateXlsxZip)
        ├── src/export-builder.mjs (buildObsidianMd, createDownloads, buildSpreadsheetRows, buildNotionRows)
        └── src/export-pure.mjs (sortItemsForArchive, escapeCsvValue, createCsvText, ...)
```

Userscript 生产代码和测试共同调用相同的生产模块，不复制业务逻辑。

### 9.2 格式按需生成验证

`createDownloads(selectedFormats)` 仅构造被选中的格式：
- 未选中的格式不调用对应构造函数
- 空选择明确报错，阻止导出
- `test_integration.mjs` I.1/I.6/I.7 已验证

### 9.3 日记条目失败状态保留

- `parseNoteDetail` 标题缺失返回 `failed` 状态
- `parseNoteItems` 页面结构失配返回 `STRUCTURE_MISMATCH`
- 失败条目不被伪装成成功
- `test_notes.mjs` B.7b/B.8/B.9/D.1 已验证

### 9.4 Obsidian 多篇同名日记文件名唯一性

文件名使用 `标题-ID.md` 格式，ID 后缀防止重名覆盖。`test_integration.mjs` I.9 已验证。

### 9.5 书影音旧功能回归

所有原有功能测试全部通过（17/17 test_export，7/7 test_simulation）。

## 10. 测试结果

### 10.1 所有测试（已执行，结果真实）

| 测试文件 | 测试数 | 通过 | 失败 | 说明 |
|----------|--------|------|------|------|
| `test_export.mjs` | 17 | 17 | 0 | 书影音导出单元测试（回归） |
| `test_simulation.mjs` | 7 | 7 | 0 | 模拟分页验收（200 条合成数据） |
| `test_notes.mjs` | 33 | 33 | 0 | 日记导出自动化测试（含空列表/结构失配/登录拦截/BLOCKED 误判修复） |
| `test_xlsx.mjs` | 19 | 19 | 0 | XLSX 真实解析（13 SheetJS + 6 ZIP 负向） |
| `test_integration.mjs` | 12 | 12 | 0 | 集成测试（多格式组合导出） |
| `test_yaml_frontmatter.mjs` | 13 | 13 | 0 | YAML Parser 真正解析验证 |
| `node --check script.js` | - | 通过 | - | 语法检查 |
| `node build.mjs` | - | 通过 | - | 构建单文件 Userscript，无 ESM import |

总计：**101 个测试全部通过**（17 + 7 + 33 + 19 + 12 + 13）。

### 10.2 测试类型区分

| 类型 | 说明 | 是否执行 |
|------|------|----------|
| 自动化单元测试 (Node.js) | test_export, test_notes, test_xlsx, test_yaml_frontmatter | ✅ 已执行 |
| 模拟验收测试 (Node.js, 200 条合成数据) | test_simulation | ✅ 已执行 |
| 集成测试 (直接导入生产代码) | test_integration | ✅ 已执行 |
| jsdom 模拟 DOM 测试 | test_notes 中的 B 系列测试 | ✅ 已执行 |
| 真实浏览器测试 | 需要浏览器环境 | ❌ 未执行 |
| 真实豆瓣页面测试 | 需要真实登录态 | ❌ 未执行 |
| Notion/Obsidian/Excel 实际导入 | 需要目标应用 | ❌ 未执行 |
| GitHub Actions CI | 需推送到 GitHub 触发 | ✅ 已执行（Run #25，所有步骤通过） |

## 11. 已知限制

1. **无真实豆瓣页面验证**：HTML 样本基于历史豆瓣页面结构脱敏构建，当前豆瓣页面结构可能已变更。
2. **无真实浏览器环境**：所有 DOM 解析测试在 Node.js + jsdom 中运行，不是真实浏览器。
3. **无 Notion/Obsidian/Excel 实际导入验证**：无法验证生成文件在目标应用中的表现。
4. **GitHub Actions CI 已在远程运行**：最新提交 `83cd0d2` 的 Run #25 所有步骤全部通过。
5. **npm audit 高危漏洞未修复**：`xlsx@0.18.5` 有 1 个 high severity 漏洞，上游无可用修复版本。该包仅用于开发测试，不随 Userscript 发布。
6. **本地存储持久化未在真实浏览器中验证**：代码逻辑已加错误处理，但未在浏览器中实际测试刷新后恢复。

## 12. 尚未解决的问题

| 问题 | 说明 | 建议后续处理 |
|------|------|-------------|
| 真实豆瓣日记页面 DOM 适配 | HTML 样本基于历史结构，当前豆瓣可能已变更 | 在真实浏览器中验证选择器 |
| GitHub Actions CI 远程运行 | 本地测试通过，CI 配置已添加，需推送后触发 | 推送到 GitHub，查看 Actions 结果 |
| 真实浏览器测试 | 所有模态框交互、文件下载、断点恢复需真实浏览器验证 | 标记为未执行，后续补充 |
| xlsx 安全漏洞 | Prototype Pollution 和 ReDoS，无可用修复 | 跟踪上游修复版本，可用时立即升级 |
| Word .docx 导出 | 当前未实现 .docx 格式 | 需额外依赖库 |
| 广播导出 | 用户提到广播放下一轮 | 新增 broadcast 媒体类型 |

## 13. 解耦验证

新功能与旧功能已解耦：

- `parseNoteItems()` / `parseNoteDetail()` 独立函数，不复用书影音解析代码
- `buildXlsx()` 独立于 CSV 生成，不冒充 CSV，使用 SheetJS 验证
- `buildObsidianMd()` 独立函数，返回文件对象数组，createDownloads 中条件调用
- `FIELD_SCHEMA` 新增日记字段，不修改现有字段定义，不影响书影音数据
- 测试直接导入 `src/note-parser.mjs`、`src/xlsx-builder.mjs`、`src/export-builder.mjs`、`src/export-pure.mjs`，不复制解析逻辑
- `script.js` 通过 import 从共享模块获取解析函数，构建后打包为单文件
- 集成测试验证各格式组合导出不发生 TypeError

## 14. 结论

代码层面的测试全部通过：

- 17 项书影音导出单元测试（17/17）
- 7 项模拟验收场景（7/7）
- 33 项日记导出测试（33/33）
- 19 项 XLSX 真实解析测试（19/19）
- 12 项集成测试（12/12）
- 13 项 YAML Frontmatter 真正 YAML Parser 测试（13/13）
- `node --check script.js` 语法检查通过
- `node build.mjs` 构建成功，无 ESM import

总计：**101 个测试全部通过**。

未发现 `product-import` 残留代码。所有修改在分支 `arena/dc76fe76-douban-books-movies-music-expo` 上进行。

**GitHub Actions CI 已在第十三轮最新提交 `83cd0d2` 上真实通过**（Run #25，https://github.com/BrainEno/douban-books-movies-music-exporter/actions/runs/48551571536）。真实浏览器测试和真实豆瓣页面测试标记为“未执行”。npm audit 报告 xlsx 包有 1 个 high severity 漏洞（Prototype Pollution + ReDoS），上游无可用修复，该包仅用于开发测试环境，不随 Userscript 发布，已在报告第 8 节如实记录。

---

## 15. 第五轮（广播导出）验证记录 · 2026-12-13

基线：PR #7 合并后的 `main`（`02d5dca`）。分支：`arena/06123267-douban-books-movies-music-expo`。

### 15.1 本轮跑过的命令与结果

| 命令 | 结果 |
| --- | --- |
| `npm run build` | `script.js` 274.21 KB，`验证通过：构建产物不包含 ESM import 语句` |
| `npm run lint` | 4 项全过（`node --check script.js` / `tools/lint-src.mjs` 16 文件 / `tools/check-test-await.mjs` 548 处调用 / `tools/check-bundle-esm.mjs`） |
| `npm run test:unit` | **501 通过 / 0 失败**（18 个套件，见 README 清单） |
| `node test_e2e.mjs` | **54 通过 / 0 失败**（含 E2E.42 ~ E2E.54 广播 13 条） |
| `node tools/mutation-check.mjs --fast` | 11 条变异全部被预期断言抓住 |
| `node tools/mutation-check.mjs --only=M9` / `--only=M10` | 2 条端到端级变异也被抓住（合计 **13/13，0 逃逸**） |
| `cmp` 复构建一致性 | 连续两次构建产物字节一致 |

### 15.2 标记为"未执行"的项目

- **真实豆瓣页面验证：未执行。** 本环境到 `*.douban.com` 的出网全部失败，
  广播选择器取自多个开源广播导出器的交叉印证（见 `CODE_REVIEW.md` §10.6），
  夹具为手工构造且在文件头注明。**真机首次使用请把结构告警当成需要回报的信号。**
- 真实浏览器（Tampermonkey/Violentmonkey）安装运行：未执行（jsdom 不等于浏览器）。
- Word / Notion / Excel / Obsidian 导入观感：未执行（自动化只验证字节与独立解析器读回）。

### 15.3 本轮修掉的测试基础设施缺陷（影响此前若干轮的可信度）

12 个测试套件的 323 处顶层 `test()` 调用漏了 `await`：异步断言跑在汇总打印之后，
于是出现"打印全绿 → 进程 exit 1 → `&&` 链把后面的套件整批跳过"。
直接后果是 `test_docx`（50 条）与 `test_zip_builder` 尾部几条长期没有真正参与门控。
已修：补 `await` + 新增 `tools/check-test-await.mjs` 接进 `npm run lint` 与 CI。

---

## 16. 第 6 轮（一键全量备份 + 发布就绪）验证记录 · 2026-12-13

基线：分支 `arena/06123267-douban-books-movies-music-expo` 的第 5 轮末端 `a72936b`。
本轮提交：`2365dd9`、`9b4a5db`、`e1f72d4`、`29eeba2`（均已推送）。
第 5 轮的 PR #8 已合并进 `main`（合并提交 `371a104`），本轮走 **PR #9**。

### 16.1 本轮跑过的命令与实测结果

| 命令 | 实测结果 |
| --- | --- |
| `npm ci` | 成功（沙箱 `node_modules` 初始为空，先装再测） |
| `npm run build` | `script.js` 327.92 KB / 335,789 字节；`验证通过：构建产物不包含 ESM import 语句` |
| 连续两次构建 | `sha256` 一致（当前头 `7cb3ddfeb0171205…`；一键备份主体提交时为 `ff0a2dde67d882ce…`）→ **可复现构建** |
| `npm test` | **exit 0**：19 个单元套件 **581 通过 / 0 失败** + 端到端 **65 通过 / 0 失败** = **646 条断言**，`✗` 行 0（数字为 `29eeba2` 之后重跑） |
| `npm run lint` | exit 0，5 项全过（`node --check` / `lint-src` 21 文件 / `check-test-await` 20 套件 639 处顶层 `test()` 调用全部合规 / `check-bundle-esm` 327.92 KB / `check-bundle-modules` 16 项接线声明 + 15 项产物符号） |
| `node tools/mutation-check.mjs --fast` | 18 条不依赖构建产物的变异全部被预期断言抓住 |
| `node tools/mutation-check.mjs`（全量） | **24 条变异：24 抓住 / 0 逃逸**（其中 6 条 `needsBuild`，跑真实 bundle：M9、M10、M19、M20、M21、M24） |
| `git diff --shortstat a72936b HEAD` | **24 files changed, 4836 insertions(+), 53 deletions(-)**（第 6 轮五个提交合计，`fa25df6` 之后重跑；GitHub 侧 `gh pr view 9` 报同一组数字） |
| 手写行数分布（同一 diff 内 `script.js` 1087 行是构建产物，不计入） | `src/` 1361、`test_*.mjs` 1383、夹具 258、`tools/` 111、文档 615、其它 21 → **手写 ≈3749 行** |
| `gh api repos/.../releases` | `{"draft":true,"tag_name":"v2.2.0","name":"v2.2.0 一键全量备份"}` |
| `gh api repos/.../tags` | `0`（草稿发布不生成标签，公开前不污染标签列表） |
| `gh release create v0.0.0-verify ... asset.txt` | 释放创建成功、**资产上传失败**：`Post https://uploads.github.com/... EOF` → 该自检草稿已删除 |
| `curl https://greasyfork.org/`、`update.greasyfork.org`、`openuserjs.org` | 全部 `000`（连接失败）→ **上架无法由本环境完成** |

### 16.2 本轮的"闭环"判定：改了什么，为什么这才算闭环

改前：备份自己的豆瓣 = 点 8 个按钮、收 8 个文件、自己记住哪个是什么。
改后（E2E.57 为证）：**一次点击 → 11 次抓取（8 类 + 3 个第 2 页）→ 1 个 zip**。

| 闭环缺口 | 本轮做法 | 证据 |
| --- | --- | --- |
| 没有"全量"入口 | 个人主页浮窗顶部「一键全量备份」+ 页内跨 3 站点抓取（不跳页） | E2E.57（`navigations.length === 0`、hosts = book/movie/music/www） |
| 交付物是一堆文件 | 按类别分目录打包成单 zip，附 `MANIFEST.json` + `README.txt` | E2E.58、E2E.60 |
| 失败会把整轮带走 | 单类别失败隔离 + 登录墙熔断 + 断点保留 | E2E.61、E2E.62、M20 |
| 说不清"备全了没有" | `incomplete` 分任务级 / 条目级；`byMedia` 与 `byDir` 对得上包内目录 | E2E.58 |
| 重跑等于从头再抓 | 任务表落盘 + 续跑/直接打包/清零三选 | E2E.63、M14 |
| 无发布元数据 | `package.json` 为版本唯一真源、构建期校验 `@version` 一致、`CHANGELOG.md`、`docs/PUBLISHING.md` | `npm run build`（不一致即失败） |

### 16.3 明确"未验证"的部分（不写进已验证）

1. **上架未完成**：GreasyFork / OpenUserJS 的出网在本环境全部失败，且 GreasyFork 无公开提交 API。
   本轮交付到"可提交"状态：`docs/PUBLISHING.md` 里有逐项字段与可直接粘贴的中英文描述文案。
2. **GitHub Release 只有草稿**：附件上传被网络边界挡住（实测 `uploads.github.com` EOF），
   故安装路径用 raw 链接而非 Release 资产；发布动作留给合并后的一次 `gh release edit --draft=false`。
3. **豆瓣线上真实 DOM 未验证**：出网到 `*.douban.com` 失败；备份与广播的列表结构夹具是**手工构造**的
   （每个夹具头部注明），E2E 证明的是编排/失败隔离/熔断/续跑/单包交付这些行为成立。
4. **真实脚本管理器安装未执行**：`GM_xmlhttpRequest` 跨域、`@connect` 放行、自动更新提示，都需在
   Chrome+Tampermonkey / Firefox+Violentmonkey 上各跑一次（清单见 `docs/PUBLISHING.md` §5）。
5. **导入观感未验证**：Notion / Excel / Word / Obsidian 的实际渲染仍属人工环节
   （自动化只做字节级与独立解析器回读）。

### 16.4 一个必须记进报告的工程事故

本轮开工时发现**沙箱的 git 历史被回退到了 `9ea589a`**（第 5 轮末端 `a72936b` 只剩工作区文件、
不在提交里，`git status` 把 `src/state.mjs` 等一片文件显示成未跟踪）。处理过程与结论：

- 先取回真实历史：`git fetch --deepen=20 origin arena/…` → 拿到 `a72936b`；
- 确认 `9ea589a` 是其祖先（可快进）、且工作区内容 = 第 5 轮成果 + 本轮改动；
- 用 **`git reset --mixed origin/arena/…`** 把分支指针与索引对齐到远端末端，
  **不动工作区文件**（不用 `--hard`，不用 `--soft`：`--soft` 会把索引停在旧树上，状态全是假修改）；
- 复位后 `git status` 只剩本轮真实改动（8 个 M + 新增文件），说明第 5 轮内容一行没丢。

教训与本轮的另一条同类事故（R6-8：`state.backup` 不落盘）是同一件事的两面：
**"东西还在"和"系统认为它在"是两回事**——工作区文件在但不在提交里，等于没在；
对象字段在内存里但不在持久化白名单里，也等于没在。两者都要靠断言/命令去证，不能靠眼看。

### 16.5 闭环复诊：还有没有"看不见的承诺"（提交 `29eeba2`）

一键备份主体（16.2）落地后，我按一条标准重新过了一遍产品：**脚本对用户做出的每一句承诺，
用户是否都有对应的、看得见的出口**。逐条结果：

| 承诺 | 改前状态 | 本轮动作 |
| --- | --- | --- |
| "一次点完 8 类" | 已有入口 | 不动 |
| "只交付一个 zip + 清单" | 已有 | 不动 |
| "类别失败不带走整轮" | 已有 | 不动 |
| "中途可停、下次从断点继续" | **只有机制，没有出口**：断点躺在 `localStorage`，用户唯一的查看方式是开控制台 | 面板底部新增「本地断点存档」（列出 / 体积 / 年龄 / 逐份清理 / 坏存档批量清理） |
| "上架到脚本托管平台" | 受出网限制无法由本环境完成 | 保持"未上架"表述，见 16.3 |

补这一步时抓到两条**只有跑真实 bundle 才会暴露**的缺陷（详见 `CODE_REVIEW.md` 11.2 的 R6-11、R6-12）：

1. `listStateKeys()` 只认 `storage.keys()`，真实 `localStorage` 没有这个方法
   （只有 `length` + `key(i)`）⇒ 它在浏览器里**永远返回空数组**；单测注入的 Map 型假对象
   恰好有 `keys()`，所以一直绿。这是"测试替身比真实依赖更强"的假绿灯，与前一轮 R6-6
   （字段对话框缺列，单测用 `selectedFields=null` 看不见）同族。
2. 存档区块先渲染、随后被 `panelBody.innerHTML = ...` 整段冲掉——纯函数层（`describeArchives`）
   全绿，用户却什么都看不见。

本步实测（同一轮内执行）：

| 命令 | 结果 |
| --- | --- |
| `node test_backup_plan.mjs` | **73 通过 / 0 失败**（新增 L.1 ~ L.8） |
| `node test_state.mjs` | **45 通过 / 0 失败**（D.8 补真实 `localStorage` 形状断言） |
| `node test_e2e.mjs` | **65 通过 / 0 失败**（新增 E2E.66） |
| `npm test` | **exit 0**，646 条断言，0 失败 |
| `npm run lint` | **exit 0**（5 项） |
| `node tools/mutation-check.mjs` | **24 条变异：24 抓住 / 0 逃逸**（新增 M22 只认 `keys()`、M23 静默丢坏存档、M24 面板不再枚举存档） |
| `npm run build` ×2 | 字节一致（`sha256 7cb3ddfeb0171205…`，335,789 字节） |
| `git push origin arena/…` | `e1f72d4..29eeba2` 推送成功 |

仍未验证的部分与 16.3 相同：真实豆瓣页面、真实脚本管理器的安装/更新、Notion / Excel / Word /
Obsidian 的导入观感，以及"上架"本身（出网被限制）。

### 16.6 发布这一步实际做到了哪里（2026-12-15 执行）

第 6 轮主体合并后，把 GitHub 侧真的推完了。每条都是本环境执行并回读确认的命令：

| 动作 | 命令 | 实测结果 |
| --- | --- | --- |
| 合并 PR #9 | `gh pr merge 9 --merge` | `gh pr view 9` → `state:MERGED`，`mergedAt:2026-12-15T05:17:08Z`，合并提交 `dd4520c`；`git fetch origin main` → `371a104..dd4520c` |
| 公开 v2.2.0 | `gh release edit v2.2.0 --draft=false --target main --latest` | <https://github.com/BrainEno/douban-books-movies-music-exporter/releases/tag/v2.2.0>；`releases/latest` → `draft:false, published_at:2026-12-15T05:17:17Z, target_commitish:main` |
| 标签存在且指对地方 | `gh api .../tags`、`gh api .../git/ref/tags/v2.2.0` | `v2.2.0` → `dd4520c4013ead3c8c5f064c866baf04a5045c15`（就是合并提交，不是 PR ref 上的孤儿） |
| 标签上的产物 == 本地构建 | `gh api "contents/script.js?ref=v2.2.0"` vs `git hash-object script.js` | 两边 blob 都是 `85c0d0b3bdb82f71d4471015c917ae885295687c`（335,789 字节）⇒ 用户从标签装到的就是被这 646 条断言验过的那一份 |
| 标签上的版本自洽 | 读 `package.json?ref=v2.2.0` 与 `script.js?ref=v2.2.0` 头部 | `"version": "2.2.0"` 与 `// @version 2.2.0` 一致；`@name` / 单条 `@description` 正常 |

**没做到的**：GreasyFork / OpenUserJS / Tampermonkey 目录的上架。本环境到这些域名的出网全部返回
`000`（见 16.3 第 1 条），且 GreasyFork 无公开提交 API ⇒ 必须由作者账号在浏览器里点一次提交。
`docs/PUBLISHING.md` 第 2 节给了逐项字段与可直接粘贴的中英文描述，README 的「方式 A」也如实写明
"尚未上架"，没有假装已经上线。

---

## 17. 第 7 轮（导出方案：可定制化 + 保留默认）验证记录 · 2026-12-13

基线：第 6 轮末端 `cfbe7e2`（v2.2.0 已公开发布）。本轮在工作分支上开发，
版本号 `package.json` / `@version` 同步升到 **2.3.0**。

### 17.1 本轮跑过的命令与实测结果

| 命令 | 实测结果 |
| --- | --- |
| `node test_export_profile.mjs` | **61 通过 / 0 失败**（方案模型、解析消毒、计划求解、摘要、store 读写、导入导出、配额与隐私模式） |
| `node test_profile_ui.mjs` | **21 通过 / 0 失败**（方案条渲染、计划求解、管理器、存为方案与列名编辑；依赖全部注入，同一个 storage double 重开第二个 store 验真的落盘） |
| `node test_export_pure.mjs` | **44 通过 / 0 失败**（本轮新增 H.1~H.4 自定义列名 4 条） |
| `node test_e2e.mjs` | **69 通过 / 0 失败** = 原 65 条 + 本轮 E2E.67 / E2E.68 / E2E.69 / E2E.70 |
| `npm test` | **exit 0**：21 个单元套件 **667 通过 / 0 失败** + 端到端 **69 通过 / 0 失败** = **736 条断言**，日志里 `✗` 行 0 |
| `npm run build` | `script.js` 383.69 KB / 392,903 字节；`验证通过：构建产物不包含 ESM import 语句` |
| `sha256sum script.js` | `6dbe761995b61e98…`（本轮最后一次构建；此前该守卫还拦下过一次产物残留 ESM，见 17.3） |
| `npm run lint` | exit 0：`node --check script.js` / `lint-src` 23 文件 / `check-test-await` 22 套件（729 处顶层 `test()` 全部合规）/ `check-bundle-esm` 383.69 KB / `check-bundle-modules` 18 项接线声明 + 17 项产物符号 + 3 个方案条 DOM id |
| `node tools/mutation-check.mjs`（全量） | **28 条变异：28 抓住 / 0 逃逸**（21 条 `--fast` + 7 条 `needsBuild` 重新构建后跑真实 bundle） |

### 17.2 「两条路径都成立」是怎么被证明的

本轮的验收口径不是"有没有方案功能"，而是这两句同时为真：

1. **不碰方案的人结果不变**：`test_export_profile` A.1~A.4（内置默认解析出来的计划 ==
   脚本自身默认口径：全字段、全格式、全部时间、补抓详情页）；
   `test_profile_ui` A 组（没存过方案时摘要必须写出"内置默认 · 全部字段 · 全部格式"，
   `按方案直接导出` 默认未勾）；E2E.69 之外原有的 65 条端到端断言一条都没改预期就全绿——
   说明默认路径的产物字节没被本轮动过。
2. **要定制的人随时能定制**：E2E.67 与 E2E.70（两种面板上确实都有方案条，且与存档/备份区块共存）、
   E2E.68（勾了直接导出：驱动器 `clicked` 全空、一次按钮都没点，却只拿到方案指定的
   **那 1 份** CSV，且表头是自定义列名「书名 / 年份」——方案没勾的列一个都没混进来）、
   E2E.69（没勾时格式框照旧出现，预置值来自方案且提示条写明是按方案预置）。

优先级冲突也是显式测过的：面板里选了具体格式 **>** 方案（`promptFormatSelection` 里
`resolved.source === 'explicit'` 时不套用方案），方案 **>** 上次碰巧勾的记忆值
（`promptFieldSelection` / 格式框都以方案为初始勾选，且改动不回写方案）。

### 17.3 本轮抓到的两个只在装配层/构建层才会出现的问题

- **构建守卫拦下一次真实的 ESM 残留**：`createProfileStore` 的导入方法原本叫 `import`，
  打进产物后出现 `import(input, opts = {}) {` 形态，`npm run build` 的 ESM 守卫直接报警——
  非 module 环境里这会整脚本 SyntaxError（装不上）。改名为 `importProfiles` 后守卫通过。
  这条是守卫的价值证明：如果只跑单测，`test_export_profile.mjs` 全绿也看不见它。
- **`profileUi.renderBar()` 的调用点必须在每次 `innerHTML` 之后**（R6-12 同族，R7-10）：
  四个面板渲染点各自都会覆盖 `panelBody`，任何一处漏挂就只在那一类页面上"没有方案功能"。
  用 E2E.67 在真实 bundle 上守，并把三个 DOM id 加进 `check-bundle-modules` 的产物标记检查。

### 17.4 变异检验（本轮新增 4 条，累计 28 条）

| 编号 | 模拟的缺陷 | 抓住它的测试 |
| --- | --- | --- |
| M25 | 导入的方案保留 `id=default`，顶掉内置默认且剥不掉 `builtin` 身份 | `F.6 想把别人的方案存成"内置默认"会被降级，并报原因` |
| M26 | `enrich: 0` 被读成 `true`（方案说不补详情页，实际仍逐条请求） | `H.1 恶意/畸形对象不抛`、`E.2 保存 → 换一个新 store 读回来完全一致`、`F.1 导出的 JSON 能被另一个 store 原样读回` |
| M27 | 自定义列名不落到表头（改的名只在输入框里活着） | `H.1~H.4 自定义列名` |
| M28 | 装配层没把方案接上导出流程（面板有方案条、导出照旧全量） | `E2E.68`（需要重新构建，跑真实 bundle） |

### 17.5 仍未验证（不能写进"已验证"）

1. **真机豆瓣 DOM**：本环境到 `douban.com` 无出网，方案条在实际页面里的排布、
   与既有区块（一键备份 / 断点存档）的层叠关系没有真机看过。
2. **真实脚本管理器的安装/更新**：`@version` 2.3.0 的升级链路没有真机跑过。
3. **Word / Excel / Notion / Obsidian 的导入观感**：自动化只验证产物字节与独立解析器回读，
   自定义列名在这四个目标里的实际显示效果仍需人工看一次。
4. **上架**：GreasyFork / OpenUserJS 出网仍是 `000`，GitHub Release 资产上传仍是 `EOF`；
   `docs/PUBLISHING.md` 的逐项文案继续作为用户侧粘贴材料。
5. **跨版本方案迁移**：只实现了"版本不符 ⇒ 受限项回退不限、名字与列名保留"这一条兜底策略，
   真正的迁移脚本还没写（本轮没有需要迁移的版本，属未来风险项）。

### 17.6 发布这一步实际做到了哪里（2026-12-15 执行）

| 检查 | 结果 |
| --- | --- |
| PR #11 合并 | `gh pr view 11` → `state:MERGED`，merge commit `9cc97569b1289c049d103637cda8bcd9906b0f99` |
| 合并后 main CI | run `49504617419` → `status:completed, conclusion:success`（构建 + lint + 736 条断言） |
| 发布 Release | `gh release create v2.3.0 --target main --notes-file …` → <https://github.com/BrainEno/douban-books-movies-music-exporter/releases/tag/v2.3.0> |
| 发布状态 | `gh api .../releases/latest` → `{"tag":"v2.3.0","draft":false,"live":"2026-12-15T09:18:17Z","target":"main"}` |
| 标签指向 | `gh api .../git/ref/tags/v2.3.0` → `9cc97569b128…`（与 `origin/main` 同一提交） |
| 用户拿到的产物 == 被验过的产物 | `gh api "contents/script.js?ref=v2.3.0"` → blob `24a64cf40fdebaf229e798dcca46a28657d13f45` / 392,903 字节；本地 `git hash-object script.js` → 同一个 blob。**736 条断言验的就是这份字节** |
| 固定版本安装链接 | `…/raw/v2.3.0/script.js`。跳转终点 `raw.githubusercontent.com` 不在本环境出网白名单内（`curl` → `SSL_ERROR_SYSCALL`，v2.2.0 时同样如此），因此**没有**由本环境实访；上表的 API blob 一致是现有最强证据 |
| Release 附件 | 仍未上传：`uploads.github.com` 在本环境 `EOF`（第 6 轮已记录），安装一律走 raw 链接 |
| GreasyFork / OpenUserJS 上架 | 仍未完成：出网 `000`，需作者账号在浏览器里按 `docs/PUBLISHING.md` §2 粘贴提交 |
