# 第 14 轮独立审计 · 斜杠日期与 `li` 容器：坑是抓取点自己挖的

日期：2026-12-18 ｜ 版本：`2.7.0 → 2.8.0`
输入：用户要求「再来一轮审计」；无新增交付文件，故本轮从「第 13 轮只查到形状不对、没查是谁写坏的」这个缺口继续挖。

## 1. P1：那个斜杠是我们自己写进去的

第 13 轮把「标记日期在 Notion 里整列为空」查到「CSV 里的日期是斜杠形态、Notion 的 Date 不认」就停了，
并把它当成**豆瓣给的格式**接受下来。本轮追问一句：**是谁把斜杠写进去的？**

`src/userscript-entry.js` 的 `parseCurrentPageItems()` 里，抓取点在拿到 `.date` 文本之后主动做了一次
「把连字符替换成斜杠」：

```js
// 修复前
item.markedAt = normalizeText(dateClone.textContent).replaceAll("-", "/");
```

即豆瓣 DOM 本来写的是 `YYYY-MM-DD`（连字符 U+002D），脚本自己改成了 `YYYY/MM/DD`（斜杠 U+002F）。
后果：每种下游都得再归一一次，而 Notion 只认 ISO 8601 ⇒ 影视 914 条 / 音乐 544 条标记日期整列变空。

**证据链（码点级，不靠肉眼）**：

```
python3: 对交付文件 douban-movie.notion.csv 的 标记日期 列统计分隔符码点
         → 914 个非空值全部为 0x2f（斜杠）
jsdom:   对四个列表夹具读 .date 的 textContent
         → movie-roles-list.html = 2019-06-21 / music-roles-list.html = 2018-04-04
         → backup-movie-p1.html = 2019-06-21, 2020-11-11 / backup-book-wish.html = 2023-02-01（全是连字符）
```

⇒ 斜杠是脚本产物，不是豆瓣产物。修法是在**抓取点**统一形状，而不是在导出层补救：

- 新增 `normalizeMarkedAtText()`（`src/export-pure.mjs`）：只把明确是日期形状的串改成连字符并补零
  （`YYYY/M/D` → `YYYY-MM-DD`、`YYYY/M` → `YYYY-MM`）；**只统一形状，不判断合法性**
  ——`2024/02/31` 仍然原样通过，留空与否交给 `notion-builder.extractCalendarDate`（职责单一）。
  非日期的斜杠（`C++/CLI 2017`、`A/B 版`、`待出版`、ISBN）一字不动；幂等。
- 列表页与日记本（`src/note-parser.mjs`）两条链路都改走同一个函数，不再各写一套。
- **旧存档不受影响**：v2.7.0 的 `toIsoDateOrEmpty` 本来就吃斜杠，本轮只是不再生产斜杠。

### 1.1 一个必须写进报告的显示层陷阱

本轮定案过程中，终端/渲染环节**多次把日期字面量的分隔符改写**：`ord()` 显示 `0x2f`（斜杠）的行，
打印出来是 `2017-11-16`；我写进文档的 `YYYY/MM/DD` 也曾落地成连字符。
⇒ **任何人复核这段历史，都不要以肉眼看到的日期形态为准**，一律用 `ord()` / 码点计数下结论。
本轮报告正文因此刻意避免用字面日期举例，改用占位写法。
（第 13 轮报告里的斜杠实例经码点核对**是正确的**，无需勘误。）

## 2. P1b：E2E.90 第一次跑就红，挖出一个一直在静默丢字段的结构缺陷

按上面写完 `normalizeMarkedAtText` 后，我先跑了既有端到端套件：**90 项全绿**。
也就是说——**「导出层能归一斜杠」这件事，端到端一直是黑的**：列表页 DOM 上的 `markedAt`
从来没有被任何一条断言验证过。补上 E2E.90（DOM → 存档 → Notion CSV）之后**立刻就红了**（首跑 90 通过 / 2 失败）。
注意这条测试从写入到第一次执行，中间隔了一次完整构建 —— 也就是说它不是「写完顺手绿了」。

红的原因不是归一函数，而是条目容器找错：

- 原实现从锚点向上走，**命中任意一个选择器就 break**，而那份内联选择器串里含 `li`
  （`.item` / `li` / `.grid-view > div` / `.article > div` / `.doulist-item` / `.subject-item`）。
- 豆瓣书/影/音列表是 `div.item > div.info > ul.title > li > a` —— 于是停在 `li`。
- 而 `.date`（标记日期 + 内嵌评分 `rating5-t`）与 `.comment`（简评）是 `ul.title` 的**兄弟**，
  在 `li` 之外 ⇒ **这三类字段一直在静默变空**。

线上为什么看不出来：详情补抓按 subject 合并时，封面锚点（`div.item` 下）抓到的带 `title=` 的字段
会盖住标题锚点的空值，纯属**锚点顺序的运气**；一旦某页只有标题锚点或顺序不同就露馅。
而日记链路走的是另一条路径，所以之前 Notion 空列的锅并不全在容器上——两处都有问题。

修法：把这段判断挪进 `src/list-scope.mjs`，新增导出 `findItemContainer()` + `ITEM_CONTAINER_SELECTOR`
（选择器串从此只有一份，`li` 不再出现在强容器里）：

1. **就近取条目级强容器**（`ITEM_CONTAINER_SELECTOR` =
   `.item, .doulist-item, .subject-item, .grid-view > div, .article > div`；
   `li` 故意**不在**强容器里，只作兜底）；
2. **强容器必须只装一条**：若里面出现两个及以上不同 subject，判定它是包着多条的外壳 → 继续往上找窄容器。
   这条是刻意的取舍：**拿错相邻条目的日期比留空更难发现**（空列至少看得见）；
3. 都没有才退回最近的 `li`；再没有就返回锚点本身（**绝不为「多拿一点」上跳**，那会把相邻条目串成一条）；
4. 入参异常（null / 无 `matches`）不崩。

### 2.1 诚实的边界

沙箱出不去公网，**拿不到真实豆瓣页面**，所以「真实列表里标题锚点外面确实有一层 `li`」这一条
只有夹具与代码结构作证，没做真机复验 —— 已写进 `docs/REAL_PAGE_CHECKLIST.md` 待勾。
但修法本身不依赖这个结论：**就近窄容器 + 不越级上跳**在两种 DOM 形状下都成立。

## 3. 这轮真正的收获

不是那个归一函数，而是「端到端没覆盖列表页 DOM」这件事被 E2E.90 暴露出来：
一个一直在丢字段的结构性缺陷，在 90 项端到端全绿的状态下存活了至少 13 轮。
⇒ 全绿 ≠ 覆盖。以后每补一条链路，先问「断言真的走到了 DOM 这一端吗」。

顺带一个自曝：新增的 E2E.90c 第一次跑也红了，红在**断言本身写错**——豆瓣列表页的 `div.abstract`
在存档里叫 `intro`（`.intro` 优先、`.abstract` 兜底），我却断言了 `item.abstract`。
这说明「测试红」有两种完全不同的成因，**必须逐条读失败信息**才能分清是产品坏了还是断言坏了；
本轮因此把 90c 的失败消息全部写成「实际值 + 字段名」的形式。

## 4. 守卫：每一条都要被「变异测试」逼出来

| 新增 | 位置 | 变异验证结果 |
| --- | --- | --- |
| L.1–L.8 形状归一（含幂等、与 Notion 交付层的契约、断线守卫） | `test_export_pure.mjs` | L.8 第一版正则匹配 `\"-\"` 而 esbuild 会把单引号写成双引号 → 把旧行为塞回去**照样绿灯**；改成「`markedAt` 赋值行内出现任何 `replaceAll(` 就红」后，注入旧替换 → **L.8 红（exit 1）**，撤掉 → 71/0 |
| E.1–E.10 条目容器限定（真夹具、不串条目、li-only 结构行为不变、多 subject 外壳退回窄容器） | `test_list_scope.mjs` | 旧实现下 E.1/E.2 红（实际停在 `UL`，连 `.date` 都找不到）；新实现 27/0 |
| E2E.90 / E2E.90b 从 DOM 走到 Notion CSV（并断言简评与评分回来了） | `test_e2e.mjs` | 首跑即红（`markedAt` 空 → CSV 空）；修好后 92/0 |
| 产物符号必须存在 | `tools/check-bundle-modules.mjs` | 实测断线 → esbuild 把函数 tree-shake 掉 → 产物 0 命中 → 检查红（原 25 项 → 26 项） |
| 交付文件自检支持 Obsidian frontmatter | `tools/audit-delivered-csv.mjs` | 合成样本里 `2024-02-31`、`2024-02`、越界年份、正常日期各命中预期；`test_csv_audit.mjs` 14/0 → **21/0** |
| 接线声明 | `REQUIRED_IMPORTS` / `BUNDLE_SYMBOLS` | 26 → 27 项；`check-bundle-modules: 接线完整` |

## 5. 门禁（本机实测，非估算）

| 检查 | 第 13 轮末 | 本轮 |
| --- | --- | --- |
| `npm test` | 1055 通过 / 0 失败 / 32 套件 | **1083 通过 / 0 失败 / 32 套件** |
| 其中：端到端 | 90 | **93** |
| 其中：列表容器限定 | 17 | **27** |
| 其中：交付文件自检 | 14 | **21** |
| 其中：纯函数 | 63 | **71** |
| `npm run lint` | 通过 | 通过（bundle 接线 27 项声明 / 26 项产物符号、更新通道 v2.8.0、docs 两项一致性） |
| `npm run build` | 通过 | 通过：`script.js` 与 `script.user.js` **字节相同** 582,874 B，`script.meta.js` 3,977 B |
| `node tools/check-test-await.mjs` | 32 套件 / 1048 处 | 32 套件 / **1076** 处，全部合规 |

（本轮 E2E 场景数从 24 涨到 25——新增的是「同页两条」那一场，`REAL_PAGE_CHECKLIST.md` 里的
场景数由 `npm run docs:checklist` 自动生成，与字段表一致。）

## 6. 改了什么 / 没改什么

**改了**：`src/userscript-entry.js`（列表页抓取点 + 容器限定改用 `findItemContainer`）、
`src/note-parser.mjs`、`src/export-pure.mjs`（+`normalizeMarkedAtText`）、`src/list-scope.mjs`
（+`findItemContainer` / `ITEM_CONTAINER_SELECTOR`）、三个测试套件、`tools/check-bundle-modules.mjs`、
`tools/audit-delivered-csv.mjs`、文档四份、版本号 2.7.0 → 2.8.0。

**没改**：字段名与列顺序（Notion 库不必重建，重新导入即可补齐日期）、`extractCalendarDate` 的合法性口径、
更新通道（`@updateURL` 仍指 `.meta.js`）、安装入口仍走 `@main`。

## 7. 遗留 / 下一轮

1. **真实 DOM 的 `li` 嵌套**必须真机勾验（§2.1），沙箱做不到。
2. 列表页仍有若干字段只在详情层出现（评分人数、出品人等）——「详情没备齐」的空列目前只由
   `csv:audit` 的「抓取状态」分桶可见，值得在面板里前置成一条提示。
3. `repackOnly`（重新打包已有存档）路径是否也让 E2E.90 走一遍（现在只验了完整导出路径）。
4. Notion 网页端 CSV 导入器、Obsidian 对 frontmatter 日期形状的实际宽容度，仍未真机复验（第 13 轮遗留）。

**结论**：本轮 2 个 P1 都已定位到**行级**并有测试守卫（其中 P1b 是端到端盲区暴露出的静默丢字段），
1 个 P2（自检工具覆盖 Obsidian）已修。版本号 bump 到 **2.8.0**，重发流程见 `docs/PUBLISHING.md` §4.1，
**不复用 v2.7.0**。

## 8. 发布证据（v2.8.0，2026-12-18）

| 项 | 值 |
| --- | --- |
| PR | #21（CI #50243304135 通过，job 4m52s） |
| main | `f0e23f5`（merge of #21） |
| tag | `v2.8.0` → `f0e23f5`（祖先检查通过） |
| 发布运行 | `50244279716`（由 tag push 触发），job `154964052727`，`publish` 5m9s |
| 步骤结论 | 11 个实质步骤**全部 success**，含「门禁（lint + 单元 + 端到端）」「产物与源码一致性检查」「发布后验证更新通道（匿名 HTTP + 逐字节哈希）」 |
| Release 附件 | `script.js` / `script.user.js` = 582,874 B，sha256 `99c283858c93571a…47a67162a`；`script.meta.js` = 3,977 B，sha256 `08e83d36281f9a03…17cc92668c` |
| 与本机比对 | 三个附件的 GitHub 侧 digest 与本机 `sha256sum` **逐字节一致**（用 `gh api …/releases/tags/v2.8.0` 取 digest 核对） |
| Latest 标记 | `gh release list` → **v2.8.0 = Latest**（v2.7.0 / v2.6.0 / v2.5.0 已不再是 Latest） |

**没做/做不到**：沙箱访问 `raw.githubusercontent.com` 会 `SSL_ERROR_SYSCALL`（出口白名单只放了
`github.com` / `api.github.com` / `codeload` / `npmjs` / `pypi`），所以「匿名 raw 通道」这一条
**不是本机复核的**，而是 CI 第 11 步（不带 token 的匿名 HTTP + 逐字节哈希）跑的 —— 本轮没有把它
说成"我在本机验证过"。
