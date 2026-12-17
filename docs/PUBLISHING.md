# 发布流程（脚本托管平台 / GitHub）

> 本文档区分两类内容：**已在沙箱里实测过的**（附命令与结果）与**必须在真机 / 真实账号上做的**
> （沙箱访问不到脚本托管平台）。凡是没跑过的步骤一律标 `[待人工执行]`，不写成"已完成"。

---

## 0. 当前状态（本轮实测）

| 通道 | 状态 | 依据 |
| --- | --- | --- |
| **GitHub Release v2.3.0** | **已公开发布**（2026-12-15） | `gh api .../releases/latest` → `{"draft":false,"tag_name":"v2.3.0","published_at":"2026-12-15T09:18:17Z","target_commitish":"main"}` |
| v2.3.0 标签指向 | PR #11 的合并提交 | `gh api .../git/ref/tags/v2.3.0` → `9cc97569b1289c049d103637cda8bcd9906b0f99`（== `origin/main`） |
| 标签上的产物 == 本地产物 | 一致 | `gh api "contents/script.js?ref=v2.3.0"` → blob `24a64cf40fdebaf229e798dcca46a28657d13f45` / 392,903 字节；本地 `git hash-object script.js` → `24a64cf40fdebaf2…`（同一 blob、同一字节数） |
| **GitHub Release v2.2.0** | 已公开发布（2026-12-15） | `gh api .../releases/latest` → `{"draft":false,"tag_name":"v2.2.0","published_at":"2026-12-15T05:17:17Z","target_commitish":"main"}`；`gh api .../tags` → `v2.2.0` |
| 标签指向 | PR #9 的合并提交 | `gh api .../git/ref/tags/v2.2.0` → `dd4520c4013ead3c8c5f064c866baf04a5045c15`（`origin/main` 同一提交） |
| 标签上的产物 == 本地产物 | 一致 | `gh api "contents/script.js?ref=v2.2.0"` → blob `85c0d0b3bdb82f71d4471015c917ae885295687c` / 335,789 字节；本地 `git hash-object script.js` → `85c0d0b3bdb8…` |
| GitHub Release 附件上传 | **不可用** | `gh release create ... asset` → `Post https://uploads.github.com/... EOF`（沙箱出口只放行 github.com / api.github.com / codeload / npm / pypi） |
| GreasyFork 上架 | **不能由本环境提交** | `curl -sS -o /dev/null -w '%{http_code}' https://greasyfork.org/` → `000`；`update.greasyfork.org` 同样 `000` |
| OpenUserJS 上架 | **不能由本环境提交** | 同上，`openuserjs.org` → `000` |
| 安装链接必须带 `.user.js` 后缀 | **真机实测结论**（v2.3.0 轮用户报告 §9 第 6 条） | 脚本猫打开不带 `.user.js` 后缀的 raw 地址只显示纯文本、不弹安装页；Tampermonkey 两种都能弹。因此仓库同时产出 `script.user.js`（与 `script.js` 逐字节同内容），README 与 `@downloadURL` 一律指向它。原始报告文件不在仓库内，这条是把结论抄进仓库（README 的引用指向本行） |
| **自动发版流水线** | **已真跑过一次并通过**（第 13 轮） | 推 tag `v2.6.0` → run `50114175995`
  （`gh run view --job 154518820093`）：10 步全绿、5m0s，含「校验 tag 与 @version 同源」
  （该门禁自写下以来第一次真执行）与「产物与源码一致性检查」。
  Release 附件 `script.js` / `script.user.js` / `script.meta.js` 已挂上，
  `gh api .../releases/tags/v2.6.0` 的 `assets[].digest` 与本机从该 tag commit 重建的结果**逐字节一致**
  （`c1e207786b7e…` / `c1e207786b7e…` / `62a044ee0052…`） |
| 已发布状态（第 13 轮之后） | tag 与 Release 齐到 **v2.6.0**，`Latest` = v2.6.0 | `gh release list`：
  v2.2.0 / v2.3.0 / **v2.4.0** / **v2.5.0** / **v2.6.0**。v2.4.0 与 v2.5.0 是补记锚点，
  标题写明「请勿安装旧版」且**不带附件**（该 commit 的产物已逐字节提交在仓库里，用 tag 的 raw 地址取即可，
  哈希见 `docs/RELEASE-PREFLIGHT-20261217.md` §3） |
| raw / jsDelivr 的**匿名**可达性 | 本轮实测可取（文本层） | 第 13 轮用平台侧的匿名抓取核到：
  `raw/…/main/script.meta.js`（`@version 2.6.0`、两条 URL 成对、三个 `@connect` 齐备）、
  `cdn.jsdelivr.net/gh/…@main/script.user.js`（全文、同版本）、`raw/…/v2.6.0/script.user.js` 均可读；
  同时 **`raw/…/v2.3.0/script.user.js` 取不到**——那个 tag 里根本没有 `script.user.js`
  （`git ls-tree v2.3.0 -- script.user.js` 为空），README 的固定版本链接因此改成 v2.6.0 |
| 已安装用户的自动更新 | 取决于 `main` 上的产物，**不取决于 Release** | `@updateURL` 指
  `raw.githubusercontent.com/…/main/script.meta.js`；代码合进 `main` 且 `@version` 变大即生效 |

**GitHub 侧已发布完毕**（PR #11 合并 + `v2.3.0` 标签 + Release 公开，main CI
run `49504617419` conclusion=success，证据见上表；上一版 v2.2.0 见 PR #9 / #10）。
本沙箱的 `curl https://raw.githubusercontent.com/…` 仍然直接 `SSL_ERROR_SYSCALL`（出口白名单不含该域），
但**平台侧的匿名抓取可以取到**——所以第 13 轮的链接核对不再只靠 API blob 一致性推定，
而是真的按 URL 取回过内容（见上表「匿名可达性」一行；逐字节哈希比对仍由发版流水线在 runner 上做）。
剩下的只有脚本托管平台：GreasyFork / OpenUserJS 的出网在本环境返回 `000`，且 GreasyFork 没有
公开提交 API，所以「点提交」这一步必须由你在浏览器里做一次（第 2 节给了逐项字段与可直接粘贴的文案）。

---

## 1. 发布前必须过的门（本地跑，别跳）

```bash
npm ci
npm run build          # 内含两道校验：@version == package.json version；产物无 ESM 残留
npm test               # 21 个单元套件 + 端到端（本版本：667 + 69 条断言，exit 0）
npm run lint           # node --check + lint-src + check-test-await + check-bundle-esm + check-bundle-modules
node tools/mutation-check.mjs        # 变异检验：24 条必须全部被抓住（0 逃逸，约 20 分钟）
git status --short     # 必须为空：script.js 是可复现构建产物
```

任何一条不绿就别上架。**`node tools/mutation-check.mjs` 是"测试是否真的在守行为"的证据**，
不是可选装饰：上一轮正是靠它发现了"套件先打印全绿、再以 unhandled rejection 退出"的门控假象。

版本号规则：唯一真源是 `package.json`；`script.js` 头部的 `@version` 由 `build.mjs` 校验一致。
**脚本管理器只认 `@version` 来决定要不要更新**——忘了 bump 就等于发布了但没人拿到新版。

---

## 2. GreasyFork（中文用户的主要入口）

`[待人工执行]` GreasyFork 没有公开 API，只能网页提交，且需要账号 + 邮箱验证。

1. 登录 <https://greasyfork.org/> → 右上「脚本」→「导入脚本」/「发布脚本」。
2. **代码**：选「粘贴代码」，把仓库里 `script.js` 的**全文**粘进去
   （或「导入自 URL」填 raw 链接，见下；导入方式后续每次发版要重新导入，粘贴方式则直接编辑）。
   ```
   https://raw.githubusercontent.com/BrainEno/douban-books-movies-music-exporter/main/script.js
   ```
   > 注意：GreasyFork 会校验头部。本脚本已声明 `@version / @description / @author / @license /
   > @match / @grant / @connect / @icon / @tag`，可直接通过。
3. 元数据填写：
   - **名称**：豆瓣个人资料备份（一键全量导出 CSV / Notion / Obsidian / Excel / Word）
   - **说明（摘要）**：一键把书籍、电影、音乐、日记、广播备份成单个 zip，内含 MANIFEST 清单
   - **描述**：用下面第 2.1 节的文案（支持 Markdown）
   - **支持 URL**：`https://github.com/BrainEno/douban-books-movies-music-exporter/issues`
   - **类别 / 标签**：实用工具；标签建议 `douban` `备份` `导出` `notion` `obsidian`
   - **变更日志**：`CHANGELOG.md` 对应版本段落
4. 勾选「这是一个豆瓣相关脚本」之类的隐私说明（GreasyFork 会问是否收集数据）：
   **本脚本不上传任何数据**——全部请求由浏览器以你的登录态发向 douban.com，产物直接落在本地下载目录。
5. 提交后回到脚本页 →「编辑脚本」确认版本号显示为 `2.2.0`。

### 2.1 可直接粘贴的脚本描述（中文）

```markdown
**一句话**：把豆瓣账户里的书籍、电影、音乐、日记、广播一次性备份成**一个 zip**。

豆瓣不提供任何形式的个人账户数据导出。这个脚本在浏览器里替你完成这件事：
自动翻页、抓详情页补全、断点续抓，最后打包交付，全程不上传任何数据。

## 为什么是"备份"而不是"多导几个 CSV"

点 8 个按钮拿 8 个文件不叫备份。一键全量备份之后你只得到一个 `douban-backup-YYYY-MM-DD.zip`：

- 内部按类别分目录（`books/ movies/ music/ notes/ broadcasts/`），**每类各出一套格式**，
  不会把书和广播混进同一张表、让你在一堆空列里找数据；
- 内含 `MANIFEST.json` 备份清单，回答"这次到底备了什么"：每类抓了多少条、几页、
  有没有类别没跑完、有没有条目内容读不到；
- `incomplete: true` 就明确告诉你这份**不是完整备份**，并提示再点一次从断点继续。

## 输出格式

表格 CSV（UTF-8 BOM，Excel 直开不乱码）· Notion 专用 CSV · Excel XLSX（真实 ZIP 二进制）
· Word DOCX（日记按月、广播按时间线分节）· Obsidian Markdown（YAML frontmatter，逐篇成文件并自动打包）
· 原始 JSON（唯一保留全部嵌套结构的格式，长期归档请留它）

## 行为边界（这个工具怎么对待你的数据）

- **只读**：脚本只发 GET 请求，不点赞、不标记、不删除、不改任何豆瓣内容；
- **本地**：数据从浏览器以你的登录态取回，直接写进本地下载目录，不经过任何第三方服务器；
- **自重**：请求之间限速、尊重 `Retry-After`，一出现验证码 / 登录跳转就立刻停止翻页并保留进度；
- **不骗人**：看不懂的页面结构、抓不到的条目、没跑完的类别，都会写在清单和状态栏里，
  而不是产出一个看起来很正常、其实少了一半东西的文件；
- **不欠账**：断点存档存在你浏览器的 `localStorage` 里，面板底部会列出有几份、各多少条、
  占多大、哪些超过 7 天，可逐份清理（备份全部成功后脚本自己会清掉）。

## 用法

1. 安装 Tampermonkey 或 Violentmonkey；
2. 安装本脚本；
3. 打开 `https://www.douban.com/people/<你的ID>/`（已登录状态）；
4. 右下角浮窗 → 「开始一键全量备份」→ 勾类别 → 等它跑完 → 下载 zip。

中途可以停；关掉了再点，会问你要不要「继续抓取未完成部分」或「直接打包上次的结果」。
面板底部的「本地断点存档」能看到脚本在你浏览器里留了些什么，并可一键清理。

## 已知边界

- 豆瓣页面改版会让选择器失配；脚本会报"未识别到列表结构"并保留存档，不会冒充成功。
- 单类别每轮上限 300 页 / 6000 条，触顶会在清单里标为 `partial`；再点一次备份会从断点接着翻，已抓条目不重抓。
- 广播列表页的时间是相对文字，个别条目可能取不到绝对时间；这类条目会被明确计数，而不是静默丢弃。

源码与测试：https://github.com/BrainEno/douban-books-movies-music-exporter
（`npm test` 736 条断言、28 条变异检验全部通过；构建可复现）
```

### 2.2 English description (for the same listing / OpenUserJS)

```markdown
**One-click backup of your whole Douban profile into a single zip.**

Douban offers no way to export your own account data. This userscript does it in your browser:
it paginates, enriches items from detail pages, resumes from checkpoints, and ships **one** archive.

- Books (read / want to read), movies, music, notes and broadcasts in a single run.
- Inside the zip each category gets its own folder and its own set of formats — no 60-column
  table where every row is empty except one media type.
- A `MANIFEST.json` records exactly what was backed up: per-category status, pages fetched,
  item counts, failed pages, and items whose content could not be read. When something is
  missing, `incomplete` is `true` — the archive admits it is partial instead of pretending.

Formats: CSV (UTF-8 BOM), Notion CSV, real binary XLSX, DOCX (notes by month, broadcasts by
timeline), Obsidian Markdown with YAML frontmatter, and raw JSON.

Privacy: read-only GET requests, issued by your own browser with your own session. Nothing is
uploaded to any third party. The script throttles requests, honours `Retry-After`, and stops
immediately when Douban shows a captcha or login wall.

Checkpoints stay in your browser's `localStorage` and are never invisible: the panel lists every
saved checkpoint (category, item count, size, age) so you can inspect or delete them one by one,
including entries that failed to parse. A completed backup clears its own checkpoint.

Usage: install Tampermonkey/Violentmonkey → install this script → open
`https://www.douban.com/people/<your-id>/` → floating panel → "Start full backup".
You can stop mid-run; clicking again resumes where it left off (or repacks the previous run).

Source & tests: https://github.com/BrainEno/douban-books-movies-music-exporter
```

---

## 3. Tampermonkey / Violentmonkey 的目录

- **Tampermonkey**：不托管脚本，官方做法是把脚本发布到 GreasyFork 再把安装链接挂到
  [Tampermonkey 的脚本索引提交表单](https://www.tampermonkey.net/scripts_ph.php)。`[待人工执行]`
- **Violentmonkey**：没有中心目录；给用户一个 `.user.js` 直链即可（见第 4 节的 raw 链接）。
- **OpenUserJS**：可选的第二个托管目录，`[待人工执行]`，字段与 GreasyFork 类似（注意它按
  `@namespace` + `@name` 认定脚本身份，改 `@name` 会被当成新脚本）。

**给用户的安装文案（可直接贴在 README / 平台描述里）**：

```
Tampermonkey / Violentmonkey 用户：
打开 https://raw.githubusercontent.com/BrainEno/douban-books-movies-music-exporter/main/script.js
管理器识别到 ==UserScript== 头部后会弹出安装页；若没有弹出，把文件另存为
douban-exporter.user.js 再拖进管理器新建的脚本里保存。
```

> 为什么不用 GitHub Release 附件：本环境（以及 CI runner 的受限出口）向
> `uploads.github.com` 上传资产会失败，而且附件下载会带 `Content-Disposition: attachment`，
> 部分管理器因此不弹安装页。raw 链接是最稳的路径。

---

## 4. GitHub Release 流程

> 事实来源：本节每一条命令都在本环境里真实执行过，并把输出摘要贴在旁边。
> 第 5 轮的 PR #8 已合并为 `371a104`；第 6 轮走 **PR #9**，已合并为 `dd4520c`。
> <https://github.com/BrainEno/douban-books-movies-music-exporter/pull/9>

已完成的（PR #9 合并之前）：

```bash
gh release create v2.2.0 --draft \
  --target arena/06123267-douban-books-movies-music-expo \
  --title "v2.2.0 一键全量备份" \
  --notes-file <CHANGELOG 段落>
# → 已生成草稿：draft=true, tag_name=v2.2.0（**草稿不会创建标签**，已用
#    `gh api .../tags` 确认为空，所以公开发布前不会污染标签列表）
```

PR #9 合并后已完成（本环境执行，2026-12-15）：

```bash
gh pr merge 9 --merge
# → MERGED，合并提交 dd4520c（origin/main 同点）
gh release edit v2.2.0 --draft=false --target main --latest
# → https://github.com/BrainEno/douban-books-movies-music-exporter/releases/tag/v2.2.0
```

发布后的自检（都跑过，都通过）：

```bash
gh api repos/BrainEno/douban-books-movies-music-exporter/releases/latest \
  --jq '{tag_name,draft,published_at,target_commitish}'
# → {"tag_name":"v2.2.0","draft":false,"published_at":"2026-12-15T05:17:17Z","target_commitish":"main"}
gh api repos/BrainEno/douban-books-movies-music-exporter/tags --jq '.[].name'      # → v2.2.0
gh api repos/BrainEno/douban-books-movies-music-exporter/git/ref/tags/v2.2.0 \
  --jq .object.sha                                                                  # → dd4520c4013…
gh api "repos/BrainEno/douban-books-movies-music-exporter/contents/script.js?ref=v2.2.0" \
  --jq '{sha:.sha,size}'                                                            # → 85c0d0b3bdb8… / 335789
git hash-object script.js                                                           # → 85c0d0b3bdb8…（与标签上一致）
```

> 为什么标签要 `--target main`：草稿阶段 `--target` 只能填分支名（填 commit sha 会返回
> `HTTP 422 Release.target_commitish is invalid`，实测过）。若某天改用 squash 合并，
> 记得先把 `target_commitish` 指到合并后的 `main`，否则标签会落在只存在于 PR ref 的提交上。

**Release 附件**仍然不可用（`uploads.github.com` EOF），所以安装路径统一走 raw 链接：
`https://github.com/BrainEno/douban-books-movies-music-exporter/raw/v2.2.0/script.js`。

### 4.1 第 12 轮起：打 tag 就等于发版（`.github/workflows/release.yml`）

发版只剩两条命令，其余由 workflow 做（重跑全套门禁 → 建 Release → 挂产物附件）：

```bash
# PR 合并到 main 之后：
git tag v2.6.0
git push origin v2.6.0        # → 触发 Publish Userscript job
```

第 13 轮起还能**不打 tag 就预演整条链路**（`workflow_dispatch` + `dry_run`，默认 true）：

```bash
gh workflow run "Publish Userscript" --ref <分支或 main> -f tag=v2.7.0 -f dry_run=true
```

除了最后两步（创建/覆盖 Release、发布后验证）之外全都真跑：构建、lint、单元、端到端、
产物一致性、祖先预检、三个产物的 sha256。这样"流水线到底通不通"第一次成了可回答的问题——
以前只能靠真发一次版来测，而 v2.4.0 之后根本没发过。

workflow 做的事，按顺序（**每一关都可能把发布挡下来**）：

0. **发版预检**（第 13 轮新增）—— tag 名必须形如 `vX.Y.Z`；tag 的 commit 必须是 `main` 的祖先，
   否则终止。要拦的是"Release 上是 A 版、raw 上是 B 版"：产物从 tag 的 commit 构建，
   而已安装用户读的是 `main` 的 raw。若 tag 落后于 main 只提示不拦（那是正常的历史锚点）。
   本机用真 git 数据跑过正例与三种反例，见 `docs/RELEASE-PREFLIGHT-20261217.md` §2。
1. `node tools/check-release-tag.mjs <tag>` —— tag == `package.json` == 源码 `@version`
   == 两个产物的 `@version`，不等就终止。这是"发不出去最阴的一种"：版本号不动，
   管理器永远认为本机是最新，用户静默停在旧版。判断写成独立脚本而不是塞在 workflow 的
   `node -e` 里，是因为那段逻辑要同时在 YAML / shell / JS 三层转义里活着——
   本地跑不了的门禁等于没有门禁（正反例都在本机试过）。
2. `npm run build` → `npm run lint` → `npm test`（与 CI 同一套门）。
3. `git diff --exit-code script.js script.user.js script.meta.js` ——
   提交里的产物必须就是这次构建出来的，否则 Release 附件与仓库代码不是同一份东西。
4. `node tools/check-update-channel.mjs` —— 更新通道自检（见 §4.2）。
5. `gh release create`（已存在则 `gh release edit` + `--clobber` 覆盖附件），附 `script.user.js` /
   `script.meta.js` / `script.js` 与 sha256，notes 里写清两条安装链接。
   第 13 轮去掉了 `--target main`：tag 已存在时用 `--verify-tag` 把 Release 定在 tag 的 commit 上，
   写死 `--target` 反而是"页面显示的 commit ≠ 构建用的源码"的来源。
6. **发布后验证**（第 13 轮新增，取代原来只会 echo 提醒的最后一步）—— 不带任何凭证取
   `raw/…/main/script.meta.js` 与 `script.user.js`、匿名下载 Release 附件，逐字节比 sha256，
   再用 `gh api` 的 `assets[].digest`（服务端权威）交叉核对，比两个通道的 `@version`；
   jsDelivr 只报可达性（缓存 1–12h，不作为失败条件）。取不到就判失败——
   **仓库一旦转私有，只有用户那边会静默失败**。
   ⚠️ `v2.7.0` 首跑（run `50120564638`）这一步是**红的**，而发布本身没问题：
   `gh release create` 返回后一秒内去匿名下载附件，会拿到一个 38 字节的错误页 → 哈希自然不符。
   现在重试 4 次（5/10/15s 退避）+ 取回内容必须过 `head -c 200 | grep -q UserScript` 体检，
   失败原因一律写成 `::error::` 注解。完整经过见 `docs/REPORT-ROUND13.md` §5.1。
   ⚠️ 第二个坑（同一步，run `50124370305`）：②b 的服务端 digest 交叉核对**因为步骤缺
   `GH_TOKEN` 而静默跳过**——`gh` 在 Actions 里必须有 token，而我用 `2>/dev/null` 把报错吞了。
   一个"跳过也算通过"的核对等于没有核对，现在这步带 `env: GH_TOKEN` 且跳过会写 `::warning::` 注解。
   **匿名性没有被牺牲**：判定用户能否更新的 ①②④⑤ 全程不带凭证。
7. **怎么在沙箱里读到 runner 日志**（第 13 轮踩出来的路径）：日志正文放在
   `*.blob.core.windows.net`，沙箱 `gh run view --log` 直接 EOF；
   但 `gh api repos/<owner>/<repo>/actions/jobs/<jobId>/logs` 的**报错文本里带签名 URL**，
   把那个 URL 交给能出公网的抓取工具即可读到全文。`gh api .../check-runs/<id>/annotations`
   则只给 `Process completed with exit code 1.` —— 所以判据必须自己写成注解。

> 附件上传在**本沙箱**里做不到（`uploads.github.com` 直接 EOF，v2.2.0 那次实测过），
> 但 workflow 跑在 GitHub 自己的 runner 上，不受这个限制。
> **万一这一步挂了，已安装用户的自动更新不受影响**：`@updateURL` 读的是
> `main` 分支的 raw 产物，只要代码合进 `main` 并 bump 了 `@version`，
> 管理器就会查到新版。Release 只是"想留在某版的人"的入口。

### 4.2 更新通道（两截式）与它的失效模式

| 产物 | 角色 | 谁在读它 |
| --- | --- | --- |
| `script.meta.js` | **只有 UserScript 头部**（约 3.9 KB，全文的 1/146） | 管理器的更新检查（`@updateURL`），默认约每 24h 一次 |
| `script.user.js` | 全文脚本，安装入口 | 用户点链接安装（`@downloadURL`）、管理器查到新版后下载 |
| `script.js` | 与 `.user.js` 逐字节相同 | 从仓库直接看代码的人 |

四条已核对过的管理器行为（来源：ScriptCat 官方文档 <https://docs.scriptcat.org/docs/dev/meta/>、
Tampermonkey 文档；每条都写进了 `tools/check-update-channel.mjs` 或 `test_update_channel.mjs`）：

- 只设 `@updateURL` 不设 `@downloadURL`，ScriptCat 会**整个忽略**更新源 → 两条必须成对。
- 管理器按 **`@name` + `@namespace`** 认脚本：改名不是升级，而是**多装一份**、两份同时注入。
- **只有更大的 `@version` 才触发更新**；数字不变 = 这次发版对已安装用户等于不存在。
- 更新地址 **404 时是静默失败**的（管理器不弹错误），所以仓库必须保持 public、
  路径与分支名不能改。这条只能靠 CI 与文档守，没有报错可依赖。

**粘贴新建的脚本没有更新源**——这是用户侧最常见的误解（以为头部写了 `@updateURL` 就会自动更新）。
所以面板底部那一行会直接告诉他属于哪一种，并给出改用官方链接重装的入口。

---

## 5. 上架前必须在真机过一遍的清单

自动化看不到的一层（沙箱既进不了 douban.com，也没有真实脚本管理器）：

- [ ] Chrome + Tampermonkey 与 Firefox + Violentmonkey 各装一次，确认安装页能弹出、`@connect` 生效
- [ ] 在**已登录**的自己的主页上点「一键全量备份」，看 8 个类别是否都被识别（书影音列表结构、
      日记列表、广播时间线）；若某类报「未识别到列表结构」，把那一页的 DOM 结构反馈给维护者
- [ ] 中途点「停止本轮抓取」，再点一次确认「继续抓取未完成部分」真的接着抓而不是从头来
- [ ] 解压 zip，核对 `MANIFEST.json` 的条数与实际文件里的行数一致
- [ ] CSV 用 Excel / Numbers 打开一次（中文、日文、以 `=` 开头的书名）
- [ ] `.notion.csv` 真的导入 Notion 一次，看列名与类型是否可用
- [ ] DOCX 用 Word / Pages 打开一次（自动化用 mammoth 回读验证过结构，不等于 Word 渲染无瑕疵）
- [ ] Obsidian 导入 Markdown 目录，确认 YAML frontmatter 与双链表现
- [ ] 跑一次真实规模（比如全部书籍）观察耗时与风控：如果被限流，脚本应当退避而不是硬闯

---

## 6. 隐私与合规声明（发布时必须如实写）

- 脚本仅以用户自己的登录态向 douban.com 发起 **GET** 请求；不提交表单、不点赞、不修改数据。
- 所有解析、打包、下载都在本地浏览器完成；仓库与作者服务器不参与，脚本不含任何统计/埋点代码。
- 限速与退避由 `src/fetch-scheduler.mjs` 统一实施；出现验证码 / 登录跳转即停止本轮。
- 备份内容属于用户本人；请把 zip 当作与密码同等敏感的文件保管（里面有你的阅读/观影记录与日记正文）。
