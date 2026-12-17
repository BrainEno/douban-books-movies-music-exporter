# 第 13 轮 · 真实环境验证报告

日期：**2026-12-17** ｜ 分支 `arena/06123267-douban-books-movies-music-exporter` ｜ 版本 **v2.7.0**（未发布）
上一轮报告：`docs/REPORT-ROUND12.md`（v2.6.0 的提交/推送/Release 流程）

本轮的问题由用户直接提出：**"继续验证这个导出工具在真实环境里能不能用"**。
第 12 轮的代码都过了门禁，但门禁验的是"代码自洽"，不是"用户装得上、更新得动、导得进 Notion"。
所以本轮全部动作都指向**外部真值**：真实发一次版、读用户真实导出的文件、用 Notion 自己的 API 回读、
把新旧两版构建产物逐项对比。

---

## 1. 本轮验证了什么

| # | 要回答的问题 | 怎么验的 | 结论 | 证据 |
| --- | --- | --- | --- | --- |
| P1 | 日期归一是不是"理论上对"，还是真能拦住 Notion 会拒的值 | 把 Notion API 的实测反馈倒灌回函数；跨版本对照 | ✅ 拦得住，且**不新增丢值** | `test_notion_builder.mjs` F.7–F.9、`test_csv_audit.mjs` D 组、本文 §2 |
| P2 | 自动更新到底能不能成 | 逐条读源码 + 官方文档 + 匿名抓取线上产物 | 🟨 部分能确定，**"用户会不会真的收到新版"仍未验证** | [`docs/UPDATE-CHANNEL-EVIDENCE.md`](UPDATE-CHANNEL-EVIDENCE.md) |
| P3 | 发版流水线能不能真发出去 | 推 `v2.6.0` tag 真跑一次；补 `workflow_dispatch`+`dry_run`/预检/事后验证 | ✅ 流水线首跑 10 步全绿（run `50114175995`，5m0s） | 本文 §5、`docs/PUBLISHING.md` §4.1 |
| P4 | 用户交付的 CSV 在 Notion 里成什么样 | 读回用户上传的 4 个 `*.notion.csv`；查生产表；建测试库写入回读 | ✅ 根因定位（见 §3/§4） | `tools/audit-delivered-csv.mjs`、本文 §3、§4 |
| P5 | 文档有没有说谎 | README 安装段逐条比对线上（含死链核对） | ⚠️ **抓到一条真死链**，已修 | 本文 §6 |

---

## 2. 跨版本对照实验（本轮最有价值的一条）

做法：同一份**固定样本**（8 条含各种畸形日期的条目 + 5 篇日记/广播）分别喂给
旧构建（合并进 main 的 `b4c76e1`，v2.6.0）与新构建（HEAD，v2.7.0）的导出函数，比对
① 列名哈希 ② CSV 内容哈希 ③ 逐格日期值。旧构建用 `git worktree` 检出到 `/tmp/wt-b4c76e1` 后直接 `import` 其 `src/`。

**列结构完全一致**（四种媒体逐一相同）：

```
book  header 9a65329055fcf88c │ movie c93a06336c66ea65 │ music bdf77eed39cd1780 │ note 8352d13eff8381fc
（新旧两侧哈希一字不差）
```

→ 这条回答了一个用户视角的真问题：**"升级后我要不要重建 Notion 数据库？"——不用。**
列名没变，旧的库可以直接重新导入；变的是日期那一格的**内容**（`27a0ab6a349ceafe` → `b56fbf684f20f97d`，即修复本身）。

旧版会写出去、新版拦下来的三个值（都是真机文件里出现的形状）：

| 样本原始值 | 旧版（b4c76e1）写出 | 新版（v2.7.0）写出 | 说明 |
| --- | --- | --- | --- |
| `2024-02-31` | `2024-02-31T00:00:00.000Z` | `""` | Notion API 明确回 `should be a valid ISO 8601 date string`，整格导入失败 |
| ISBN `978-7-02-004258-1` 被当成日期 | Notion `4258-01-01T00:00:00.000Z`；Obsidian `4258-01` | 两格都 `""` | **旧版会把 ISBN 的末段拼成一个公元 4258 年的日期**——比空着更糟 |
| `2024-13-01` | Notion `2024-13-01T00:00:00.000Z` | `""` | 月份越界 |
| `2010-09-10(威尼斯) 2011-03-18(大陆)` | `2010-09-10T00:00:00.000Z` | 同值 | 未变：仍取第一个合法日期（保留原语义，不假装是"上映日/引进日"） |

诚实标注两处**行为变化但没有更好**的地方：

1. Obsidian 侧 `2024-13-01` 现在输出 `published_at: 2024`（降级为只到年）。Dataview 会把它当数字而不是日期。
   这是刻意的（值不完整时宁可只到年，也不写一个不存在的日子），但**它不是"修好了"**，只是"不再撒谎"。
2. `buildDiaryPageFiles` 的整体哈希变了（上表第 2 行），意味着所有日记/广播 `.md` 文件的 frontmatter
   都可能变——用户如果按内容哈希做过同步/去重，会看到一批文件"被改动"。文件数不变（5 → 5）。

---

## 3. 交付文件审计（用户真实导出，不改一个字）

`node npm run csv:audit -- /tmp/arena-coding-uploads/*.notion.csv`：

| 文件 | 规模 | 日期列形状 |
| --- | --- | --- |
| `douban-movie.notion.csv` | 917 行 × 16 列 | `标记日期`：**slash_date 914 / empty 3** —— 一条都不是 ISO |
| `douban-music.notion.csv` | 544 行 × 15 列 | `标记日期`：**slash_date 544**（100%） |
| `douban-broadcast.notion.csv` | 1301 行 × 15 列 | `广播时间`：bare_date 1300 / empty 1（这列本来就是可导入的形状） |
| `douban-note.notion.csv` | 82 行 × 11 列 | `发布时间`：empty 82（100% 空） |

斜杠日期的实例（逐行读出，非猜测）：`2024/10/09 00:40:05`、`2017/11/16`、`2011/03/18 22:20:20`、`2025/11/25 20:12:10`。
另有一批行是 `2011/03/18 (标记 2011/03/18 读过)`（slash_date 146）、`2017 (标记 2023/11/05 想看)`（year_only 32）、
ISBN（other 5）、`待出版`（other 1）——**全部来自真机文件**。

用 v2.7.0 的 `toIsoDateOrEmpty` 重跑同一批列：movie 914/914、music 544/544、broadcast 1300/1300 变成
`importable_iso`（丢 0 行）。**这些文件正是用户实际拿到的那批**，不是测试夹具。

空列归因（脚本按「抓取状态」分桶）：作者 / ISBN / 出版社 / 豆瓣评分 / 评价人数 / 封面 / 类型 / 标签 / 出品人
——每一列的空值**全部**落在「只备列表页（未补详情）」一档，"详情备齐却空"的计数为 0。
→ 这些列空是"没抓详情页"，不是"导出映射错"。

---

## 4. Notion 侧：生产表读数 + 测试库写入回读

**生产表**（用户的 `豆瓣书籍.csv`，data source `439315cb-0ec8-8095-9b99-000bd17c9226`）：

- 共 **343** 页（与交付 CSV 行数吻合）。
- `标记日期` 属性**类型确实是 `date`**（`get_data_source` schema 里 `dSsA: {type: "date"}`）——
  所以"列不存在/类型错"这个解释是错的。
- 逐页读回 `props.标记日期`：**343 个全部为 `null`**；`filter {date.is_not_empty}` 查询返回**空集**。
- 同表里 `出版日期`（`%3E%5CT`）确实是 `rich_text`，343 个全空——因为它在 CSV 里本来就是空的。

**测试库**（本轮新建，页名 `豆瓣导出·日期测试库（第13轮，勿填真实数据）`，
data source `439315cb-0ec8-81b0-b350-000bb15f0fd3`，与生产表不同，**未改动生产表任何一行**）：

| 写入的 `start` | API 反应 | 回读到的值 |
| --- | --- | --- |
| `2011-03-18T00:00:00.000Z` | ✅ 接受 | `2011-03-18T00:00:00.000+00:00` |
| `2011-03-01T00:00:00.000Z`（只到月，补日） | ✅ 接受 | `2011-03-01…` |
| `2017-11-16`（**斜杠**） | ❌ `validation_error`：`should be a valid ISO 8601 date string` | — |
| `2024-02-31`（不存在的日子） | ❌ 同上 | — |
| `2017`（只到年） | ✅ 接受 | **`2017-01-01`**（Notion 自己补成 1 月 1 日） |

最后一条很关键：**Notion 对"只到年"是宽容的，但它会把值悄悄补全成 1 月 1 日**。
这正是导出器选择留空（`""`）而不是写 `2017-01-01` 的理由——导入成功不等于数据诚实。
而斜杠日期**根本进不去**，这就是 §3 里 914/544 条标记日期整列变空的直接原因（三种证据同向）。

⚠️ 边界：API 能写入 ≠ Notion 网页端的 **CSV 导入器**会做同样的解析。
后者仍未验证（`fetch_page` 抓不到 Notion 帮助页正文，沙箱也不出网到 www.notion.so）。见 §8。

---

## 5. 发版流水线：首跑 + 三个 tag/Release

**真实首跑**：`v2.6.0` tag 一推上去就触发（`on: push: tags: v*`），run `50114175995`
（job `154518820093`）**10 步全绿，5m0s**：

```
检出 tag 对应的 commit ✓ → 安装 Node.js 22 ✓ → 安装依赖 ✓ → 校验 tag 与 @version 同源 ✓
→ 构建 Userscript ✓ → 门禁（lint + 单元 + 端到端）✓ → 产物与源码一致性检查 ✓
→ 发布到 GitHub Release ✓ → 验证与提醒 ✓
```

**产物逐字节核对**：`gh api repos/…/releases/tags/v2.6.0` 的 `assets[].digest` 与本机从
`b4c76e1` 重建的结果一致（`script.js` == `script.user.js` = `c1e207786b7e…`，
`script.meta.js` = `62a044ee0052…`，579,779 B / 3,977 B）。
→ 附件确实是从该 tag 的源码构建的，不是别处拷来的。第 12 轮"流水线从未真跑"的 TODO 关掉。

**补记的历史 tag/Release**（commit 由 `git log -S'"version": "X.Y.Z"' -- package.json` 定位到首次出现的提交）：

| tag | commit | 日期 | Release | 附件 |
| --- | --- | --- | --- | --- |
| `v2.4.0` | `ddeedd8` | 2026-06-17 | 已建（标题写「请勿安装旧版」） | ❌ 故意不挂 |
| `v2.5.0` | `0fd9a79` | 2026-06-17 | 同上 | ❌ |
| `v2.6.0` | `b4c76e1` | 2026-07-24 | 流水线自动发 | ✅ 三个产物 |

v2.4.0/v2.5.0 **不挂附件**的理由写在 notes 里：产物在该 commit 里已逐字节提交（`git ls-tree <tag> -- script.user.js` 有 blob），
用 tag 的 raw 地址就能取到与仓库完全相同的那份；事后拼附件反而制造"Release 上的二进制来自别处"的歧义。
两条 notes 都明说"当年的 `@updateURL` 指向整文件、且 `@connect` 缺 `raw.githubusercontent.com`，
所以**不要指望它们能自动升级到 2.6.0**"。

**流水线本轮补的三样**（加法，触发方式与发布策略未变）：
① `workflow_dispatch` + `dry_run`（除了创建 Release 和事后验证之外全部真跑）；
② **发版预检**：tag 名格式 + `gh api` 确认 tag 的 commit 是 main 的祖先（拦住"Release 与 raw 不同源"），
本机用真 git 数据跑过 1 正例 + 3 反例；顺带删掉 `--target main`（改用 `--verify-tag`）；
③ **发布后匿名验证**：不带凭证取 `main` 的 raw 与 Release 附件比 sha256、比两个通道的 `@version`；
jsDelivr 只报可达性（缓存 1–12h，不作为失败条件）。
**首条 dry-run 真跑结果**：run `50117377006`（`gh workflow run "Publish Userscript" --ref <本轮分支> -f tag=v2.6.0 -f dry_run=true`）
→ **conclusion=success**，逐步为：

```
检出 tag 对应的 commit ✓ → 发版预检（tag 格式 + 与 main 的祖先关系）✓ → 安装 Node.js ✓ → 安装依赖 ✓
→ 校验 tag 与 @version 同源 ✓ → 构建 Userscript ✓ → 门禁（lint + 单元 + 端到端）✓ → 产物与源码一致性检查 ✓
→ 发布到 GitHub Release = skipped   → 发布后验证更新通道（匿名 HTTP + 逐字节哈希）= skipped
```

两步 `skipped` 正是想要的：它们由 `if: env.DRY_RUN != 'true'` 控制，说明 `--dry-run` 真的能"跑完整条链但不落地"。

> **一处自我纠正**：写本节时先怀疑过预检是"永远绿的假门禁"——因为上一轮的记忆里它像是一个
> 独立脚本 `tools/check-release-preflight.mjs`，而 workflow 上一步已经把仓库检出到 **tag 的 commit**，
> 历史 tag 的树里没有该文件，`node` 会 MODULE_NOT_FOUND。翻开 workflow 原文才确认：
> 预检是**内联 shell**（第 65–88 行），仓库里根本没有那个脚本文件（`ls tools/` 只有 `check-release-tag.mjs`），
> 也没有 `continue-on-error`。教训本身值得记：**"门禁存在"要按文件原文核对，不能凭写它时的印象**——
> 这条与第 12 轮"文档说发了 Release 而 Release 并不存在"是同一类错误。

**预检逻辑的本机重放**（把第 65–88 行原样抽出，在 `git worktree --detach` 里对着真 `origin` 跑）：

| # | 输入 | 实际输出 | exit |
| --- | --- | --- | --- |
| A | `RELEASE_TAG=v2.6.0 DRY_RUN=true`，HEAD=`b4c76e1`==main | `✓ tag 在 main 的历史里` | 0 |
| B | `RELEASE_TAG=v2.3.0`，HEAD 落后 main | `✓ …` + `ℹ 提醒：tag 落后于 main` | 0 |
| C | `RELEASE_TAG=v2.6`（名字不合规） | `✗ tag 名不合规：v2.6` | **1** |
| D | `RELEASE_TAG=v9.9.9`，HEAD=`20b88a4`（本轮分支提交，**不在 main 历史里**），dry-run | `✗ … 不是 main 的祖先` + `（dry-run：只报告，不中断）` | 0 |
| E | 同 D 但 `DRY_RUN=false` | `✗ … 不是 main 的祖先` | **1** |

注意 D/E 的差别是**设计如此**：dry-run 只报告，正式发版才挡——
所以"祖先关系不成立"必须在 `dry_run=false` 那一跑才算被真正拦住（E 组已证）。

---

### 5.1 `v2.7.0` 正式发版：Release 是好的，**红的是自家验证步骤**

PR #17 合并（main → `0c4ff95`）后打 tag `v2.7.0` → run `50120564638`：

```
检出 tag ✓ → 发版预检 ✓ → 构建 ✓ → 门禁（lint+单元+端到端）✓ → 产物与源码一致性 ✓ → 发布到 GitHub Release ✓
→ 发布后验证更新通道 = failure          ← 新加的第七步第一次真跑就红了
```

发布本身没问题：`gh api .../releases/tags/v2.7.0` 给出三个附件，
`script.js` == `script.user.js` == `sha256:b6537c87749c6dd9…`（581,874 B）、
`script.meta.js` = `sha256:60fed12120290a9b…`（3,977 B）——**与服务端 digest 完全等于本次构建**。

验证步骤的内部输出（这一步才是关键）：

```
── ① raw 通道     ✓ script.meta.js：raw == 本次构建（60fed12120290a9b…）
                  ✓ script.user.js：raw == 本次构建（b6537c87749c6dd9…）
── ② Release 附件  ✗ script.user.js：附件=0019dfc4b32d63c1… 构建=b6537c87749c6dd9…
                  ✓ script.meta.js / ✓ script.js
── ③ 头部一致性    meta=2.7.0 user=2.7.0 ✓     ── ④ main 的产物 == 本次 Release 产物 ✓
── ⑤ jsDelivr     HTTP 200，取到 579779 字节，@version 2.6.0   ← 缓存滞后，只报不判（按设计）
```

**根因**：`gh release create` 返回后仅 ~1 秒就去匿名下载，附件的重定向目标尚未就绪，
`curl -sSL` 取回的是一个 **38 字节的错误页**，于是"附件哈希不符"。
证据是服务端 digest 与构建一致、且同一批附件里另外两个当场就比中了——
是**自家门禁的竞态**，不是发布坏了。

**修法**（已写进同一个 commit 的 workflow）：
① `fetch_check()` 重试 4 次（5/10/15s 退避）；② 取回内容必须**先过体检**
（`head -c 200 | grep -q UserScript`——把"取到错误页"和"取到文件"区分开，光判 `-s` 非空不够）；
③ 不再 `grep /tmp/build-sha256.txt`，直接跟本地构建文件比 `sha256sum`；
④ 新增 **②b 服务端 digest 交叉核对**（`gh api` 的 `assets[].digest` 是权威）；
⑤ 所有失败改写成 `::error::` **注解**——见下。

**顺带解决了一个环境问题**：沙箱读不到 runner 日志正文（日志存在
`*.blob.core.windows.net`，不在出网白名单，`gh run view --log` 直接 EOF），
而 `gh api .../actions/jobs/<id>/logs` 会在报错文本里返回**签名 URL**，
把那个 URL 交给平台侧抓取工具就能读到全文（本轮就是靠它拿到上面的输出）。
这条已记进 `docs/PUBLISHING.md`，同时门禁也把所有判据写成注解（`api.github.com` 可取），
不再依赖"能看日志"这个前提。

**验证步骤本体的本机重放**（`curl`/`gh` 打桩，把 step 的 `run:` 原样抽出来跑）：

| 模式 | 注入的情况 | 期望 | 实测 |
| --- | --- | --- | --- |
| `ok` | 一切正常 | 通过 | `exit 0` ✓ |
| `race` | 附件前 3 次返回 38 字节错误页 | 重试后通过 | 3 次 `↻` 后全部 ✓，`exit 0` ✓ |
| `stale-meta` | raw 的 `script.meta.js` 仍是 2.6.0 | 挡下 | `exit 1` + 两条 `::error::` ✓ |
| `tampered` | 附件内容真的与构建不同 | 挡下 | `exit 1`，②与②b 都抓到 ✓ |

即：**竞态不再误报，真不一致仍然必须挡下**——两者都要有测试，否则修一个竞态就会顺手把门禁修瞎。

### 5.2 修好后的重跑（run `50124370305`）：绿了，但**又抓出一个静默跳过**

PR #18 合并后从 `main` 重新派发（`--ref main -f tag=v2.7.0 -f dry_run=false`），
这次走的是**「Release 已存在」那条分支**（`gh release edit` + `gh release upload --clobber`）——也是第一次真跑这条路。
结果：11 步全绿，最后一步的内部输出是

```
── ① raw   ✓ script.meta.js：raw == 本次构建（60fed12120290a9b…）   ✓ script.user.js（b6537c87749c6dd9…）
── ② 附件  ✓ script.user.js  ✓ script.meta.js  ✓ script.js            ← 上一跑这里 ✗，重试+体检后好了
── ②b     ⚠ 取不到 Release 元数据（gh api 失败），跳过 ②b              ← 新问题
── ③      meta=2.7.0 user=2.7.0 本次构建=2.7.0 ✓
── ④      ✓ main 的产物 == 本次 Release 产物
── ⑤      HTTP 200，取到 581874 字节，@version 2.7.0
发布后验证通过
```

**②b 是我自己新加的交叉核对，它根本没执行**：那一步没给 `GH_TOKEN`，`gh` 在自动化环境里直接报错，
而我把失败写成了 `2>/dev/null` + `⚠ 跳过` → 步骤照样绿。这就是本轮上午刚写进文档的
"**永远绿的假门禁**"那一类，只不过这次是我自己造的。已修：补 `env: GH_TOKEN`，
并把跳过改成 `::warning::` **注解** + 收尾再提醒一次（注解走 `api.github.com` 可读，不依赖日志正文）。
harness 因此多了两种模式：`ok+NO_TOKEN`（必须仍然绿，但要留下警告）、
`tampered+NO_TOKEN`（没有 ②b 也必须靠 ② 挡下）→ 6 种模式实测 `exit` 全符合预期。

**顺带量到一个真数字**：`v2.7.0` 发布于 18:05:10Z，jsDelivr `@main` 在 **18:05 仍返回 2.6.0**（579,779 B），
到 **18:23 已返回 2.7.0**（581,874 B）。所以本仓库观察到的镜像滞后在 **5–18 分钟**之间——
比文档常写的"最长 12 小时"短得多，但仍足够长到**不能拿镜像当发布成功的判据**（⑤ 只报不判是对的）。

另外附件被 `--clobber` 重传之后 `gh api` 的 `assets[].digest` 与首跑完全相同
（`b6537c87749c6dd9…` / `60fed12120290a9b…`）——**同一份源码两次构建逐字节一致**，
这算是顺带把"构建可复现"在真环境里证了一次。

### 5.3 最终一次派发（run `50127064244`，`--ref main`）：六个子检查**全部真执行**并通过

```
① raw   ✓ meta（60fed12120290a9b…）  ✓ user（b6537c87749c6dd9…）
② 附件  ✓ script.user.js  ✓ script.meta.js  ✓ script.js         ← 匿名下载
②b      ✓ 三个附件的服务端 digest == 本次构建                      ← 补上 GH_TOKEN 后终于执行
③       meta=2.7.0 user=2.7.0 本次构建=2.7.0 ✓
④       ✓ main 的产物 == 本次 Release 产物
⑤       jsDelivr HTTP 200，581,874 B，@version 2.7.0
→ 发布后验证通过（11 步全绿，check-run 注解里只剩 Node 20 弃用警告）
```

这一步才算把"发版后用户能不能拿到更新"变成**流水线自己会检查的事**，而不是一句 echo 提醒。
三次派发的对比本身就是本轮最值得记的结论：`50120564638` 红在竞态 → `50124370305` 绿但 ②b 静默跳过
→ `50127064244` 绿且六项全跑。**"绿了"不等于"检查跑到了"**，这条要写进发版手册。

## 6. README 逐条核对：抓到一条真死链

本轮用平台侧的匿名抓取按 URL 取回过线上内容（沙箱 `curl` 仍到不了 raw，见 §8）：

| README 里的说法 | 线上实际 |
| --- | --- |
| 安装链接 `raw/…/main/script.user.js` | ✅ 可取（72 块全文），`@version 2.6.0` |
| 固定版本示例 `raw/…/**v2.3.0**/script.user.js` | ❌ **取不到**——`script.user.js` 是第 12 轮才产出的文件，`git ls-tree v2.3.0` 里没有它（blob 只有 `script.js`）→ 链接 404 |
| `raw/…/main/script.meta.js`（更新源） | ✅ 可取，头部块小文件；`@updateURL`/`@downloadURL` 成对、三个 `@connect` 齐备 |
| jsDelivr 备用 `cdn.jsdelivr.net/gh/…@main/script.user.js` | ✅ 可取全文（返回的是 markdown 转义后的文本，只适合读，不适合比哈希） |
| 「仓库上目前真实存在的 tag 只有 v2.2.0 / v2.3.0」「Latest 还指着 v2.3.0」 | ❌ 已过期（现在有 5 个 tag，Latest = v2.6.0） |

**已改**：固定版本示例换成 `v2.6.0`，并加一句"别用 v2.4.0 以前的 tag 固定版本（那里面没有 `script.user.js`，
而脚本猫不认没有 `.user.js` 后缀的安装链接）"；tag/Latest 现状段落重写；`docs/PUBLISHING.md` §0 的状态表补三行。

---

## 7. 门禁数字

| 门禁 | 结果 |
| --- | --- |
| `npm run lint` | ✅ 0（含文档一致性检查、产物已提交检查） |
| `npm test` | ✅ **1055 通过 / 0 失败 / 32 套件** |
| 端到端 | ✅ **90 通过 / 0 失败**（真跑 v2.6.0 产物的 88 项 + 2 个 P1 断言） |
| `test_notion_builder.mjs` | ✅ 40 通过 / 0 失败（新增 F.7–F.9：年份上限、闰年/月末、日非法→整格留空） |
| `test_csv_audit.mjs` | ✅ 14 通过 / 0 失败（本轮新增） |
| `tools/check-test-await.mjs` | ✅ 32 套件 / 1048 顶层 test 全部合规 |
| `tools/check-update-channel.mjs` | ✅ 通过（`script.meta.js` 3.88 KB，全文的 1/146） |
| `npm run build` + 产物提交 | ✅ 一致（`git diff --exit-code` 三产物为空） |
| E2E「P0 不丢内容」 | ✅ 456 → 456（0 丢行） |

---

## 8. 仍未验证 / 下一轮建议

按风险排序：

1. **Notion 浏览器端 CSV 导入器**——本轮全部 API 证据都成立，但用户走的其实是网页拖拽导入。
   需要一个能操作浏览器的环境：导入一份 `markedAt: 2011-03-18` 的 CSV，看 `标记日期` 是否落成日期属性。
   （这是"能不能用"最直接的最后一环。）
2. **真实安装 + 真实自动更新**（Tampermonkey / 脚本猫 / Violentmonkey 各一次）：面板底部是否显示"已绑定更新源"、
   发新版后是否真的查到、升级后设置与存档是否还在。判据见 `docs/UPDATE-CHANNEL-EVIDENCE.md` 第六节。
3. **国内 / 台湾网络下 raw 与 jsDelivr 的可达性**——决定要不要把更新源默认改到 jsDelivr 或加镜像轮询。
4. **匿名 HTTP 验证只能由 runner 做**：沙箱对 `raw.githubusercontent.com` 直接 `SSL_ERROR_SYSCALL`；
   本轮链接核对是靠平台侧抓取工具，**不是**靠沙箱网络，逐字节哈希比对全部留给流水线 §4.1 第 6 步。
5. `v2.7.0` 已正式发版（见 §5.1）：Release 三个附件齐、`main` 与产物同源、`@version` 一致。
   但**「发布后验证」这一步首跑是红的**（自家竞态，非发布问题），已修；
   修好后的重跑才算证明，别把"代码修了"当成"门禁通过了"。
6. 版本卫生遗留：`v2.4.0` / `v2.5.0` 同日的 `package.json` 都写着 2.4.0（第 12 轮记过），
   `@version 2.4.0` 自 2026-06-17 起未变过——**不影响已装用户**（2.6.0 的 `@version` 变大即触发更新），
   但说明"每次提交都 bump 版本"这条纪律还没真正建立。
