> **本报告是阶段 0 的历史记录（红灯快照），不要单独引用其数字。**
> 阶段 1 已把这 10 条红灯全部修绿，并把断言扩展到 20 条；
> 最新数字见文末 **附录 C：阶段 1 复跑结果**，缺陷状态总表见 `CODE_REVIEW.md` 第 7.3 节。

# 阶段 0 验证报告（E2E 测试网 · 第二轮返工后）

生成时间：2026-12-13（UTC） · 仓库 `BrainEno/douban-books-movies-music-exporter`
分支 `arena/06123267-douban-books-movies-music-exporter` · 基线提交 `9ea589a`
PR：https://github.com/BrainEno/douban-books-movies-music-exporter/pull/4

## 1. 本报告验证的是什么

本轮改动**只涉及测试基础设施**（`test_e2e.mjs` + 既有测试文件/文档的说明口径），
**未改动任何业务代码**：`src/*.mjs`、`src/userscript-entry.js`、`script.js` 产物、CI 配置、测试夹具
全部与上一轮 PR #4 一致。要验证的是三件事：

1. `npm run test:e2e` 在 jsdom 模拟环境里加载**已发布的 `script.js` 产物本体**，
   能稳定复现 `CODE_REVIEW.md` 的 P0-1 ~ P0-6，且**红灯来自产品缺陷而不是测试缺陷**；
2. 驱动器（弹窗点击、等待、localStorage 配额注入）本身可信：退出时机正确、
   异常注入落在预期阶段、超时会被显式暴露而不是变成假阳性；
3. 计数与文档口径一致（测试数量、断言数量、通过/失败数量）。

**不能**由本报告得出的结论：真实浏览器（Chrome/Firefox/Violamonst 等 Tampermonkey 宿主）下的表现、
线上豆瓣真实页面的 DOM 有效性、导入 Notion/Excel/Obsidian 后的实际效果 —— 这些仍需人工验证。

## 2. 环境与可复现命令

| 项目 | 值 |
|---|---|
| Node.js | `v22.22.3` |
| 包管理 | `npm ci`（`package-lock.json` 锁定） |
| jsdom | `^28.1.0`（devDependency） |
| SheetJS | `xlsx` `^0.18.5`，仅用于**读取**导出的 XLSX 产物 |
| 被测对象 | `script.js`（`npm run build` 产物，`git diff --exit-code script.js` 无差异） |

```bash
npm ci
npm run build
git diff --exit-code script.js    # 产物与 src/ 同步，无漂移
npm test                          # 既有单元/集成测试
npm run test:e2e                  # 端到端（jsdom 模拟）验收，当前预期 exit=1
```

## 3. 结果汇总

| 套件 | 结果 | exit code | 用时 |
|---|---|---|---|
| `npm test`（6 个子套件） | **101 通过 / 0 失败** | 0 | 约 3 s |
| `npm run test:e2e` | **5 通过 / 10 失败**（7 场景 / 15 断言） | 1 | **约 36 s** |

`npm test` 的 101 = test_export 17 + test_simulation 7 + test_notes 33 + test_xlsx 19 +
test_integration 12 + test_yaml_frontmatter 13，与 README「测试说明」小节逐项一致。

注意：`test_csv_baseline.mjs` 不在这 101 里 —— 它未被 `package.json` 的 `test` 脚本接入（已在
`CODE_REVIEW.md` 的 P2-5 / P2-6 登记），本报告不做背书。

### 3.1 本轮返工前后的差异

| 指标 | 返工前 | 返工后 | 原因 |
|---|---|---|---|
| `npm run test:e2e` 单轮用时 | 约 96 s | **约 36 s** | 退出条件不再要求"必须先点过格式弹窗" |
| 场景 6 首次断言出现时刻 | 约 60 s（白等超时） | 约 30 s（终态即收工） | 同上 |
| 场景 6 配额注入阶段 | 按调用序号硬切（可能落在建单写入） | **落在 checkpoint 写入** | `failOnFirstCheckpoint` 取代 `failFromCall: 3` |
| E2E 断言数 | 13（7 红 6 绿，实际 4 绿 9 红） | **15（10 红 / 5 绿）** | 新增 E2E.11 基础设施自检、E2E.13 进度保留 |
| 超时与业务失败 | 混在一起 | **区分 failed / stopped / done / timeout** | `classifyTerminal()` + `assertDriven()` |
| 文档口径 | "不导入 src/*.mjs"、"未执行的测试（需要真实浏览器环境）" | 修正 | 实际复用了 `parseCSVRow`；jsdom 覆盖范围重新声明 |

## 4. 断言 ↔ 缺陷映射（两轮独立运行，逐条一致）

### 4.1 红灯：10 条，对应 6 个 P0 缺陷

| 断言 | 对应缺陷 | 失败信息（节选） |
|---|---|---|
| E2E.1 | P0-1 | `运行失败：Cannot read properties of undefined (reading 'files')`（只勾选「通用表格 CSV」时收尾崩溃） |
| E2E.2 | P0-1 | 前置条件失败（导出崩溃后断点进度未被清除） |
| E2E.4 | P0-3 | 第 1 行「类型 / Media Type」= `""` |
| E2E.5 | P0-4 | 「原始信息 / Raw Info」被序列化成 `[object Object]` |
| E2E.8 | P0-2 | 日记 `.md` 无正文、`published_at: ""`、`tags: []` |
| E2E.9 | P0-2 | frontmatter 的 `published_at` 为空 |
| E2E.10 | P0-5 | 重试成功的条目状态仍为 failed（未覆盖旧记录） |
| E2E.12 | P0-6 | `QuotaExceededError` 中断整次导出（终止状态 = failed） |
| E2E.13 | P0-6 | 已抓到的 1 条未留在断点进度里，刷新后需重抓 |
| E2E.14 | P0-3 | 豆列混合导出的类型列为 `["", ""]` |

### 4.2 绿灯：5 条（4 条对照组 + 1 条基础设施自检）

| 断言 | 作用 |
|---|---|
| E2E.3 | 全 5 种格式一次导出确实产出 5 个文件 → 证明夹具、弹窗驱动、导出器链路可用 |
| E2E.6 | SheetJS 解析 XLSX 的标题列与生产 `parseCSVRow` 解析 CSV 的标题列逐行相同 → 两种格式内容一致 |
| E2E.7 | 每篇日记独立 `.md` 且文件名含日记 ID → 文件切分逻辑正确 |
| E2E.11 | **基础设施自检**：配额异常发生在 checkpoint 写入阶段（详见 4.3） |
| E2E.15 | 豆列导出「标记状态」= 豆列 → 豆列链路的状态列正确 |

对照组与自检为绿，说明红灯来自产品缺陷而非测试缺陷。

### 4.3 驱动器自检输出（每个场景一行，用于排除测试假阳性）

```
场景 1  [驱动] 耗时 5.7s | 终止=failed | 弹窗 resume=- fields=y formats=y | 详情页请求=2 | 下载=1 | localStorage 写入=4(其中 checkpoint=3, 抛错=0)
场景 2  [驱动] 耗时 8.9s | 终止=done   | 弹窗 resume=- fields=y formats=y | 详情页请求=2 | 下载=5 | localStorage 写入=4(其中 checkpoint=3, 抛错=0)
场景 4  [驱动] 耗时 6.1s | 终止=failed | 弹窗 resume=- fields=y formats=y | 详情页请求=2 | 下载=2 | localStorage 写入=4(其中 checkpoint=3, 抛错=0)
场景 5  [驱动] 耗时 5.7s | 终止=failed | 弹窗 resume=y fields=y formats=y | 详情页请求=2 | 下载=1 | localStorage 写入=4(其中 checkpoint=4, 抛错=0)
场景 6  [驱动] 耗时 0.4s | 终止=failed | 弹窗 resume=- fields=- formats=- | 详情页请求=1 | 下载=0 | localStorage 写入=2(其中 checkpoint=1, 抛错=1)
        [驱动] 首次抛错发生在第 2 次写入（+14ms，该存档含 1 条已抓取条目，此前已发出 1 次详情页请求）
        localStorage 写入明细：#1@0ms items=0 ok, #2@14ms items=1 抛错
场景 7  [驱动] 耗时 8.9s | 终止=done   | 弹窗 resume=- fields=y formats=y | 详情页请求=2 | 下载=5 | localStorage 写入=4(其中 checkpoint=3, 抛错=0)
```

逐条判读：

- **场景 1**：详情页请求 2 次、下载 1 个 CSV 都发生了，说明导出主体完成；
  崩溃发生在收尾（`files` 未定义），因此 E2E.1/E2E.2 的红灯是产品收尾缺陷，**不是夹具或驱动没跑通**。
- **场景 2 / 7**：终止状态 `done`、下载 5 个文件、无抛错 → 对照组健康。
- **场景 4**：终止 `failed`（同一个 P0-1 崩溃），但日记 `.md` 已产出（下载 2 个）→
  E2E.8/E2E.9 是在**已产出的文件内容**上断言失败，证明正文丢失与崩溃无关，是解析接线问题。
- **场景 5**：`resume=y` 说明驱动器正确点了「重新开始」，重试链路确实被走到 →
  E2E.10 的红灯不是"没触发重试"。
- **场景 6**：详情页请求 1 次、第 2 次写入（含 1 条已抓取条目）抛错 →
  注入时机符合预期（P0-6 描述的就是 checkpoint 阶段），故 E2E.12/E2E.13 的红灯可信。

## 5. 稳定性：两轮独立运行对比

| 对比项 | 第 1 轮 | 第 2 轮 | 一致？ |
|---|---|---|---|
| 通过 / 失败 | 5 / 10 | 5 / 10 | ✅ |
| 逐条 ✓/✗ 序列 | 见附录 A | 见附录 A | ✅（去掉毫秒数后逐行 diff 无差异） |
| 失败信息与对应缺陷编号 | 10 条 | 10 条 | ✅ |
| 各场景终止状态 / 详情页请求数 / 下载数 / 写入次数 | 见 4.3 | 同 | ✅ |
| exit code | 1 | 1 | ✅ |
| 单轮 wall time | 36.4 s | 36.3 s | ✅（±0.1 s） |
| `npm test` | 101/101，exit 0 | 101/101，exit 0 | ✅ |

唯一差异为毫秒级抖动（例如场景 6 首次抛错时刻 `+14ms` vs `+13ms`），
不影响任何断言结论。**没有 flaky 断言**（不存在时绿时红）。

### 5.1 GitHub Actions 侧确认

- 运行：https://github.com/BrainEno/douban-books-movies-music-exporter/actions/runs/49197760329
  （提交 `8e804c5`，job `test`，52 s，结论 success）
- 步骤逐项：构建产物一致性检查 ✅、运行完整测试套件 ✅、
  端到端验收测试 (script.js + jsdom) ✅（`continue-on-error: true`，红灯被吞掉不阻塞门禁）。
- 说明：本沙箱的出站白名单不含 Actions 日志下载域，因此**未取得 CI 端的 e2e 逐条输出**；
  上表的逐条结果来自本地两轮独立运行（附录 A 为原始日志）。CI 只用于确认"步骤确实被执行且未阻塞"。

## 6. 已知限制（务必连同红灯一起读）

1. **jsdom ≠ 真实浏览器**：CSS 选择器命中依赖 jsdom 的 `querySelectorAll` 实现，
   与真实浏览器在伪类、布局相关选择器上存在差异。本套件刻意只用简单选择器，
   但仍不能替代在 Chrome/Firefox + Tampermonkey/Violmonkey 下的人工验收。
2. **夹具 ≠ 线上豆瓣**：`tests/fixtures/e2e/` 是依据 `src/note-parser.mjs`、`src/constants.mjs`
   的白名单与选择器**手工构造**的最小 HTML，不是抓取的真实页面。因此 E2E 能证明
   "解析结果没有进入导出"（P0-2/P0-3 类接线缺陷），但**不能证明线上页面一定命中这些选择器**。
3. **`GM_xmlhttpRequest` 为同步夹具注入**，不涉及真实网络、限流、风控、登录态与重定向。
4. **Blob 内容通过读取 `XLSX.utils.book_append_sheet` 入参复核**，
   因为 jsdom 未实现 `Blob.text()`；文件**字节层面**的下载内容仍需在真实浏览器里人工确认。
5. 导出会写入系统临时目录（`/tmp/douban-e2e-*`，`node test_e2e.mjs` 结束后自动清理），
   不污染仓库（运行后 `/tmp/douban-e2e-*` 已清空，实测确认）；这也是产物不被提交的原因。
6. CI 中 `npm run test:e2e` 仍为 `continue-on-error: true`（非阻塞门禁），
   阶段 1 修复后应删除该开关并把 `test:e2e` 并入 `npm test`。

## 7. 结论

- 测试网可用：jsdom 驱动的 `script.js` 产物本体在 7 个场景中被完整走完，
  P0-1 ~ P0-6 全部有对应红灯，且 4 条对照组 + 1 条自检绿灯排除了"测试自身坏了"的解释。
- 驱动器可信：耗时从约 96 s 降到约 36 s，终止状态可区分，超时会被显式报错，
  配额异常经 E2E.11 证明确实落在 checkpoint 写入阶段。
- 结果可复现：两轮独立运行逐条一致，仅毫秒级抖动。
- **因此下面附录中的每一条红灯都可以直接作为阶段 1 的修复验收标准。**

---

## 附录 A：`npm run test:e2e` 完整输出（第 1 轮）

```text
===== E2E 端到端验收测试（加载真实 script.js）=====

--- 场景 1：只勾选「通用表格 CSV」导出 ---
  [驱动] 耗时 5.7s | 终止=failed | 弹窗 resume=- fields=y formats=y | 详情页请求=2 | 下载=1 | localStorage 写入=4(其中 checkpoint=3, 抛错=0)
  ✗ E2E.1 单选格式导出不发生 TypeError（重下载链接正常渲染） [P0-1]: 导出收尾不应崩溃，实际状态："运行失败：\nCannot read properties of undefined (reading 'files')"；控制台：[豆瓣书影音目录导出] 运行失败： TypeError: Cannot read properties of undefined (reading 'files')
  ✗ E2E.2 导出成功后清除断点进度（不残留 visitedStarts） [P0-1]: 前置：场景 1 未崩溃

--- 场景 2：全部 5 种格式一起导出（对照组）---
  [驱动] 耗时 8.9s | 终止=done | 弹窗 resume=- fields=y formats=y | 详情页请求=2 | 下载=5 | localStorage 写入=4(其中 checkpoint=3, 抛错=0)
  ✓ E2E.3 全格式导出：5 类文件均成功产生下载

--- 场景 3：书影音导出列语义 ---
  ✗ E2E.4 「类型 / Media Type」列不为空 [P0-3]: 第 1 行的「类型 / Media Type」不应为空，实际：""
  ✗ E2E.5 「原始信息 / Raw Info」列是合法 JSON（不是 [object Object]） [P0-4]: 第 1 行的原始信息被序列化成 [object Object]
  ✓ E2E.6 XLSX 与 CSV 的关键字段一致（用 SheetJS 真实解析产物）

--- 场景 4：日记导出（正文 / 图片 / 发布时间 / 标签）---
  [驱动] 耗时 6.1s | 终止=failed | 弹窗 resume=- fields=y formats=y | 详情页请求=2 | 下载=2 | localStorage 写入=4(其中 checkpoint=3, 抛错=0)
  ✓ E2E.7 每篇日记生成独立 Markdown 文件且文件名含日记 ID
  ✗ E2E.8 日记正文必须被导出（Markdown 段落 + 加粗 + 列表结构保留） [P0-2]: 正文丢失（parseNoteDetail 在生产链路上不可达）。实际 .md 内容："--- | title: 春天的第一次搬家 | media_type: note | douban_id: \"2001\" | douban_url: \"https://www.douban.com/note/2001/\" | published_at: \"\" | author: \"\" | tags: [] | export_source: douba"
  ✗ E2E.9 日记图片、关联条目、发布时间、标签必须进入导出 [P0-2]: frontmatter 的 published_at 不应为空

--- 场景 5：断点恢复重试失败的条目 ---
  [驱动] 耗时 5.7s | 终止=failed | 弹窗 resume=y fields=y formats=y | 详情页请求=2 | 下载=1 | localStorage 写入=4(其中 checkpoint=4, 抛错=0)
  ✗ E2E.10 重新抓取成功的条目必须覆盖 state 中的旧失败记录 [P0-5]: 重试成功的条目状态应为 completed

--- 场景 6：localStorage 写满（QuotaExceededError）---
  [驱动] 耗时 0.4s | 终止=failed | 弹窗 resume=- fields=- formats=- | 详情页请求=1 | 下载=0 | localStorage 写入=2(其中 checkpoint=1, 抛错=1)
  [驱动] 首次抛错发生在第 2 次写入（+14ms，该存档含 1 条已抓取条目，此前已发出 1 次详情页请求）
    localStorage 写入明细：#1@0ms items=0 ok, #2@14ms items=1 抛错
  ✓ E2E.11 配额异常确实发生在「详情页抓取之后的 checkpoint 写入」阶段
  ✗ E2E.12 存档失败应降级为警告，而不是中断整次导出 [P0-6]: 导出不应因存档失败而中断，实际终止状态=failed，状态："运行失败： The quota has been exceeded."
  ✗ E2E.13 已抓取到的条目必须保留在断点进度里（刷新后不白抓） [P0-6]: 第 1 条详情页已抓取并处理完成，但 localStorage 里的进度仍为空（items=0），刷新后这条记录需要重抓。写入明细见上一断言日志。

--- 场景 7：豆列 / 书单（混合媒介）---
  [驱动] 耗时 8.9s | 终止=done | 弹窗 resume=- fields=y formats=y | 详情页请求=2 | 下载=5 | localStorage 写入=4(其中 checkpoint=3, 抛错=0)
  ✗ E2E.14 豆列同一份导出应能逐行区分书 / 电影类型 [P0-3]: 混合导出必须逐行给出类型（不能只靠整次导出的 media 参数），实际：["",""]
  ✓ E2E.15 豆列导出的「标记状态」应为「豆列」

===== E2E 测试结果: 5 通过, 10 失败 =====

失败的测试（对应 CODE_REVIEW.md 条目）：
  ✗ E2E.1 单选格式导出不发生 TypeError（重下载链接正常渲染）  →  P0-1
  ✗ E2E.2 导出成功后清除断点进度（不残留 visitedStarts）  →  P0-1
  ✗ E2E.4 「类型 / Media Type」列不为空  →  P0-3
  ✗ E2E.5 「原始信息 / Raw Info」列是合法 JSON（不是 [object Object]）  →  P0-4
  ✗ E2E.8 日记正文必须被导出（Markdown 段落 + 加粗 + 列表结构保留）  →  P0-2
  ✗ E2E.9 日记图片、关联条目、发布时间、标签必须进入导出  →  P0-2
  ✗ E2E.10 重新抓取成功的条目必须覆盖 state 中的旧失败记录  →  P0-5
  ✗ E2E.12 存档失败应降级为警告，而不是中断整次导出  →  P0-6
  ✗ E2E.13 已抓取到的条目必须保留在断点进度里（刷新后不白抓）  →  P0-6
  ✗ E2E.14 豆列同一份导出应能逐行区分书 / 电影类型  →  P0-3

$ echo $?
1
```

## 附录 B：`npm test` 各子套件结果

```text
===== 豆瓣书影音导出工具 - 自动化测试（第三轮） =====
===== 测试结果: 17 通过, 0 失败 =====
===== 浏览器环境测试覆盖情况 =====
===== 模拟浏览器环境验收测试（200 条合成数据）=====
===== 模拟验收测试结果: 7 通过, 0 失败 =====
===== 本套件（纯 mock）未覆盖的环节 =====
===== 豆瓣日记导出 - 自动化测试（调用生产代码 src/note-parser.mjs） =====
===== 日记导出测试结果: 33 通过, 0 失败 =====
===== 浏览器环境测试覆盖情况 =====
===== XLSX 真实解析测试（SheetJS）=====
===== XLSX 真实解析测试结果: 19 通过, 0 失败 =====
===== 集成测试结果: 12 通过, 0 失败 =====
===== YAML Frontmatter 真正 YAML Parser 验证测试 =====
===== YAML Frontmatter 测试结果: 13 通过, 0 失败 =====
```

---

## 附录 C：阶段 1 复跑结果（2026-12-13）

阶段 1 的目标是把上面 10 条红灯全部修绿，同时保证**测试网本身仍然是诚实的**：
每条红灯转绿都要能指回一个具体的产品代码改动，注入类场景要能证明注入点落在声称的阶段。

### C.1 数字对比

| 项目 | 阶段 0（本报告正文） | 阶段 1（现在） |
|---|---|---|
| `npm test` | 6 套件 / 101 通过 | **9 套件 / 173 通过 / 0 失败**（新增 test_state 24、test_export_pure 30、test_filename 15，test_xlsx 19→22） |
| `npm run test:e2e` | 7 场景 / 15 断言 / 5 通过 10 失败 | **9 场景 / 20 断言 / 20 通过 0 失败**，exit 0 |
| CI 中 e2e 的定位 | `continue-on-error: true`（观测网，红灯被吞） | **强制关卡**，`npm test` = `test:unit` + `test:e2e` |
| 产物漂移 | 无检查 | CI 新增「构建产物与源码一致性检查」（`npm run build` 后 `git diff --exit-code script.js`） |

### C.2 红灯 → 绿灯对照（每条都能指回具体改动）

阶段 0 正文 4.1 列出的 **10 条红灯是：E2E.1、E2E.2、E2E.4、E2E.5、E2E.8、E2E.9、E2E.10、E2E.12、E2E.13、E2E.14**。
阶段 1 期间断言编号有调整，先给对照关系，避免按编号对不上：

- 原 **E2E.14**（豆列混合导出类型列为空）→ 现在拆成 **E2E.15**（豆列逐行区分书/电影）与 **E2E.16**（豆列标记状态）；
- 原 **E2E.12 / E2E.13**（配额中断 / 进度未留）→ 现在为 **E2E.12 / E2E.13 / E2E.14**
  （拆出「存档降级不得影响导出内容」，并把场景 6 分成 6A 容量受限 / 6B 存档完全不可用两次运行）；
- **E2E.7**（每篇日记独立 `.md`）在阶段 0 就是绿灯：文件切分本身没问题，丢正文的是 E2E.8/E2E.9；
  **E2E.11** 是驱动器自检，也一直是绿灯；
- **E2E.17 / E2E.18 / E2E.19**（P1-15 旧标记兼容 / P1-2 面板缺 XLSX 选项 / P1-10 encodingStatus）
  与 **E2E.20**（阶段 1 新发现的下载损坏缺陷）是阶段 1 **新增**断言，不属于那 10 条红灯；
- 收尾口径：**10 条原红灯全部转绿 + 5 条原有绿灯保持绿 + 5 条新增断言全绿 = 20 通过 / 0 失败**。

| 红灯（阶段 0 编号） | 现状编号 | 缺陷 | 转绿所依赖的产品改动 |
|---|---|---|
| E2E.1 / E2E.2 | 同名 | P0-1 | `exportAll()` 收尾改为按 `selectedFormats` 判空取用 `downloads[fmt]`，且 `finally` 里必定 `clearState()` |
| E2E.8 / E2E.9 | 同名（E2E.7 原本即绿） | P0-2 | `enrichItem` 改为按 `resolveItemMediaType(item)` 分派（**不再按本轮 `mediaType`**）；日记条目抓取失败时保留失败状态而不是覆盖；`parseNoteDetail` 输出 `media: 'note'` |
| E2E.4 / E2E.14 | E2E.4 / E2E.15 + 新增 E2E.16 | P0-3 | `media` 成为唯一真源，`mediaType` 降级为派生别名（`withMediaTypeAliases`） |
| E2E.5 | 同名 | P0-4 | `toCellText()`：对象/数组序列化为 JSON 并防循环引用；**原始类型原样返回**（`0` 不再变空、`false` 不再变空） |
| E2E.10 | 同名 | P0-5 | `mergeItemsIntoState()` + `shouldReplaceStateItem()` / `fetchStatusRank()`：重试成功的条目覆盖旧的失败记录 |
| E2E.12 / E2E.13 | E2E.12 / E2E.13 / E2E.14（E2E.11 是自检，原本即绿） | P0-6 | 新增 `src/state.mjs`：`full → lite → minimal` **严格递减**三级体积降级、`persistState()` 永不抛异常、只告警一次；导出与内存数据不受存档失败影响 |
| 新增 | E2E.17 | P1-15 | 导出标记改为 `?dexport=1`，同时保留旧键 `?douban_media_export=1` 一个版本 |
| 新增 | E2E.18 | P1-2 | 面板「导出格式」下拉补齐 xlsx 选项（原缺陷：选了 XLSX 也无法单独导出，README 承诺落空） |
| 新增 | E2E.19 | P1-10 | `encodingStatus` 纳入导出列，CSV 与 JSON 口径一致 |

### C.3 阶段 1 期间新发现的阻断级缺陷（原评审没有覆盖）

| 编号 | 缺陷 | 为什么原测试网没抓到 |
|---|---|---|
| **P1-4b** | `buildXlsx()` 返回 `data:...;base64,` 字符串，导出层 `new Blob([字符串])` → **下载的 .xlsx 是一段 base64 文本，Excel / Numbers / WPS 打不开** | `test_xlsx.mjs` 用 `content.split(',')[1]` 再 base64 解码后交给 SheetJS，等于自己把 data URL 还原了一遍；`test_e2e.mjs` 的旧断言甚至写成「必须以 `data:` 开头」，把缺陷固化成了预期行为 |
| P1-5 | `test_xlsx.mjs` X.9 断言「读回来的值要以 `'` 开头」 | 测试在保护 bug（详见 `CODE_REVIEW.md` P1-4 小节） |

两处都做了**改坏旧断言**的处理，理由与验证方式记录在 `CODE_REVIEW.md` 第 7.2 节。

### C.4 变异验证（证明新断言不是摆设）

| 变异 | 预期 | 实测 |
|---|---|---|
| 把 `buildXlsx()` 的返回值改回 `data:` 字符串 → `npm run build` → `node test_e2e.mjs` | E2E.20 变红 | ✅ `✗ E2E.20 …：ZIP 本地文件头应为 PK\x03\x04（真实二进制，不是 base64 文本）`，同时 E2E.6 也红（两道独立防线），结果 18 通过 / 2 失败 |
| 还原后重新构建 | 全绿 | ✅ 20 通过 / 0 失败；`test_xlsx` 22 通过 / 0 失败 |
| 把 `MINIMAL_FIELDS` 改回继承展示字段（minimal 反而比 lite 大） | test_state D.2/D.3 变红 | ✅ 阶段 1 开发过程中真实出现过，`minimal 409 B > lite 403 B` 导致降级梯子有一级是死的，修好后转绿 |
| 让 `toCellText(0)` 返回 `'0'` | test_export_pure B.1 变红 | ✅ 阶段 1 开发过程中真实出现过，改为原始类型直通后转绿 |
| `note-parser.mjs` 依赖全局 `Node` 常量 | test_filename D.2 变红（`Node is not defined`） | ✅ 改为模块内 `NODE_TYPE_ELEMENT = 1` / `NODE_TYPE_TEXT = 3` 后转绿；这同时说明旧测试从没在无全局 `Node` 的环境里跑过这段代码 |
| 6A/6B 配额注入 | 必须证明落在 checkpoint 写入之后 | ✅ 6A 写入明细可见拒绝发生在第 2 次写入（此前已发出 1 次详情页请求、存档含 1 条已抓取条目），并逐级降到 lite / minimal |

### C.5 仍然存在的边界（不要过度解读绿灯）

1. 全部结论来自 **jsdom**：真实 Tampermonkey 宿主、真实豆瓣 DOM、`GM_xmlhttpRequest` 真实限速行为未覆盖。
2. 未做**真实电子表格软件打开**验证：XLSX 只有 SheetJS + ZIP 结构校验 + XML 直查三层证据，
   Excel / Numbers / Google Sheets / WPS 的实际打开效果仍需人工点一次。
3. 未做**线上豆瓣页面**抓取验证：夹具是 2026-12-13 手工维护的静态 HTML，线上结构变化不会被本测试网发现。
4. Notion / Obsidian 导入后果仍是人工确认项。
