# 第 12 轮收口报告：更新通道打通 + Notion 丢列定位（离线全绿，两处待真机）

日期：2026-12-17｜版本：2.5.0 → **2.6.0**｜任务书：[`REPORT-ROUND12-PLAN.md`](REPORT-ROUND12-PLAN.md)

## 0. 一句话

用户要的是"库更新了，我装的脚本自己跟上"。查下来这件事的瓶颈**不在脚本代码**
（`@updateURL` 从 v2.4.0 起就有），而在三处：检查一次要搬 550 KB 全文、面板不告诉任何人
"你这份到底绑没绑更新源"、以及仓库这边发版全靠手工（Release 甚至还停在 v2.3.0）。
本轮把这三处都改掉，并顺手修掉了从 Notion 表里直读出来的一个真实数据缺陷。

## 1. 做了什么（对应任务书条目）

| 条目 | 状态 | 落点 |
| --- | --- | --- |
| T1 两截式更新通道 | ✅ 完成 | `build.mjs` 写出 `script.meta.js`（3,977 B = 全文 579,779 B 的 **1/146**）；头部 `@updateURL→…/main/script.meta.js`、`@downloadURL→…/main/script.user.js`，域名从 `github.com/…/raw/`（多一次 302）换成 `raw.githubusercontent.com`；新增 `@connect raw.githubusercontent.com / cdn.jsdelivr.net / github.com` |
| T2 面板可见的版本 + 更新通道 | ✅ 完成 | 新纯模块 `src/update-channel.mjs`（头部解析 / 版本比较 / 安装方式判定 / 结果文案）+ 入口装配：面板底部一行 `v2.6.0 · 已绑定 GitHub 更新源` 或 `v2.6.0 · 手动粘贴安装（不会自动更新）`，后者直接挂一条「改用官方链接重装」；「检查更新」按钮给三种结论（发现新版 / 已是最新 / **检查失败 + 备用地址**），并带检查时刻 |
| T3 发版流水线 | ✅ 代码就位，**未真跑** | `.github/workflows/release.yml`：推 `v*` tag → `tools/check-release-tag.mjs` 校验 tag == `package.json` == 源码 `@version` == 两个产物的 `@version` → 全套门禁 → 产物一致性 → `gh release create` 挂三个产物与 sha256；`ci.yml` 的一致性检查从只盯 `script.js` 扩到三件套，并新增「更新通道门禁」一步 |
| T4 安装文档防呆 | ✅ 完成 | README「安装方法」整节重写：五种处境→用哪条链接的决策表；`.user.js` 后缀为什么必须；粘贴安装的三种错法（丢头部 / 截尾部 / 从 blob 视图带行号）与装完自检；三条硬知识（能不能自动更新取决于**怎么装的**、`@name`+`@namespace` 是身份不许改、忘升 `@version` 等于没发）；jsDelivr 备用与缓存口径 |
| T5 不变量写回 | ✅ 完成 | `AGENTS.md` 新增 4 条：脚本身份不许改、检查失败不许渲染成"已是最新"、产物三件套、日期列两份交付各有各的形状 |
| T6 `标记日期` 整列丢失 | ✅ 根因定位 + 修复（离线） | 见 §2 |
| T7 上架 ScriptCat / GreasyFork | ⛔ 仍需用户 | 沙箱出网只允许 github/npm/pypi，托管平台返回 `000`，提交必须由人在浏览器里做一次 |

## 2. Notion 书籍表：两个不同的问题，别再混着说

用户说"关键列像作者都没有"。直连核对后分成两件事：

1. **作者 / ISBN / 出版社 / 内容简介 / 封面为空 = 这轮没抓详情页。**
   Notion 表里 `抓取状态` 全表只有一个选项「仅列表页（未补详情）」，API 过滤
   `作者 is_not_empty` = **0 行**，与包内 `MANIFEST.enrichment.enabled=false` 完全一致。
   不是 Notion 丢数据，也不是导出漏列（表头 17 列与 CSV 一字不差）。
   要拿到它们只有再跑一轮并勾「补全书影音详情页」（第 11 轮起已支持增量补抓）。
2. **`标记日期` 整列为空 = 我们的缺陷，本轮已修。**
   Notion 侧属性类型确实是 `date`，但每行读到的是 `{"type":"date","date":null}`，
   而 CSV 侧该列 343/343 有值。根因两层：
   - `src/notion-schema.mjs` 里书/影/音三库的 `标记日期` 没声明 `type: 'date'`（只有日记/广播的时间列声明了）；
   - `toIsoDateOrEmpty()` 名字叫 ISO，实现返回的是裸日期 `2017-11-16`（还会返回 `2011-03` / `2017`），
     函数上方注释承诺的"必须给完整 ISO 才认"从来没被实现——**注释与代码不一致，测试还把这个错行为写成了预期**。
   修法：三库声明 `type: 'date'`，输出改成 Notion **自己导出 CSV 用的形状** `YYYY-MM-DDT00:00:00.000Z`，
   并吃下 `2011/3/18`、`2011年3月18日`、`1995-07-19(法国)`；只到年份的**不进 Date 列**
   （Notion 没有"仅年份"粒度，补 `01-01` 等于造一个精确到日的假日期，年份另有 `出版年份` 列）。
   Obsidian 的 `published_at` 拆到新函数 `toPlainDateOrEmpty`，**保持原样精度**——两份交付下游不同。
   `docs/NOTION_SCHEMA.md` 已重新生成（3 处 文本 → date）。

**没有过度声称**：离线只能证明"我们发出的形状与 Notion 的往返格式一致"。
Notion 的 CSV 导入器对这个形状的实际接受度，必须真机导入一个新库并用 API 回读才算通过（§4）。
另外顺带记下一个用户侧踩坑：那张表的数据库名叫 `豆瓣书籍.csv` 而不是 `豆瓣书籍.notion.csv`，
说明导入的是**给 Excel 的那份**——README 现在专门写了一节「先导对文件」并给了判别方法。

## 3. 门禁（本机，2.6.0 重建后）

| 关卡 | 命令 | 结果 |
| --- | --- | --- |
| 单元（最终计数） | `npm run test:unit` | **30 套件 / 941 项 / 0 失败**（第 11 轮基线 29 套件 918 → +1 套件、+23 项） |
| 端到端 | `node test_e2e.mjs` | **90 通过 / 0 失败**（新增 E2E.89 / 89b / 89c：粘贴安装、官方通道查到 9.9.9 给升级链接、已是最新） |
| 单元 | `npm run test:unit` | **30 套件 / 941 通过 / 0 失败**（新增 `test_update_channel.mjs` 21 项；`test_notion_builder.mjs` 28 → 30） |
| 更新通道自检 | `node tools/check-update-channel.mjs` | 通过（版本三处同源、meta 头部与全文逐字节一致、通道成对、`@name`/`@namespace` 未变动） |
| lint | `npm run lint` | 通过（35 文件、`check-bundle-modules` 接线完整、两份生成文档不漂移） |
| 可重现构建 | `npm run build` ×2 | `script.js` 与 `script.user.js` md5 相同（`7ac518c4…`，579,779 B），二次构建逐字节一致 |
| GitHub CI（PR #16） | run `50029201498`（最终 head `401c00a`） | **test pass / 4m51s**。此前各次同样为绿：`50024824137`（`c9c16b7`）、`50026127554`（`7cfc025`，4m45s）、`50027095671`（`412f4f7`，5m3s） |

**门禁自身的负例也试过**（都如期变红）：① 手改 `script.meta.js` 的 `@version`；② 改 `@name`；
③ 把 `@updateURL` 指回全文产物；④ 往 `script.meta.js` 尾部塞一行代码。
第 ③ 条曾经真实发生过（写注释时用 `//   @updateURL` 的缩进形式，被构建脚本按指令行解析走了），
所以现在头部指令解析收紧为只认 `// @xxx` 单空格写法，并加了 A.2 断言钉住。

## 4. 仍未证明 / 下一轮的事

1. **真机自动更新链路**：GitHub raw 的缓存 TTL、管理器 24h 检查节奏、从商店安装时更新源被平台改写
   —— 这三件都在浏览器里，沙箱够不到。判据：面板底部那行显示什么、`检查更新` 给出什么。
2. **Notion 导入回读**：把新的 `*.notion.csv` 导入一个**新建的空库**，用 API 读回 `标记日期` 有值；
   读不回来就退回"保留文本日期列 + 另加 Date 列"的双列方案（只增列，不动用户数据）。
   需要用户授权我在其工作区建一个测试库。
3. `release.yml` 从没跑过（沙箱推 tag 也算动仓库，本轮没做）。第一次发版要么由用户打 tag，
   要么我下一次会话里做一次 `git tag v2.6.0 && git push origin v2.6.0` 的演练。
4. 未做：ScriptCat 商店「从 GitHub 自动同步」路径（T7，需人提交）；`GM_registerMenuCommand` 版
   「检查更新」（面板已有，多一个入口不值再多一次 @grant）；日记/广播详情页补抓（第 11 轮遗留）。
5. GitHub Release 的 `Latest` 仍指向 **v2.3.0**（`main` 已 2.5.0/2.6.0）。修法就是 §1-T3 那条流水线，
   但要不要现在补 `v2.4.0` / `v2.5.0` 两个 tag 与 Release，等用户点头（会在仓库上留下公开标签）。

## 5. 本轮改动的文件

新增：`src/update-channel.mjs`、`tools/check-update-channel.mjs`、`tools/check-release-tag.mjs`、`test_update_channel.mjs`、
`script.meta.js`、`.github/workflows/release.yml`、`docs/REPORT-ROUND12-PLAN.md`、本报告。
改动：`build.mjs`（meta 产物 + 通道校验）、`src/userscript-entry.js`（头部两截式通道 +
`@connect` + 面板更新行 + 检查逻辑）、`src/notion-schema.mjs`（三库 `标记日期` → date）、
`src/notion-builder.mjs`（`toIsoDateOrEmpty` 重写 + 新增 `toPlainDateOrEmpty`）、
`.github/workflows/ci.yml`、`test_e2e.mjs`（`gmInfo` 注入 + `updateRow` 快照 + 三条断言）、
`test_notion_builder.mjs`、`tools/check-bundle-modules.mjs`、`package.json`（2.6.0 + 脚本接线）、
`README.md`、`docs/PUBLISHING.md`、`docs/REAL-RUN-A-20261217.md`、`AGENTS.md`、`CHANGELOG.md`、
两份生成文档。
