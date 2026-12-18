# 自动更新：证据分级账本（第 13 轮 P2）

> **这份文件只干一件事**：把"自动更新能不能成"拆成一条条结论，并给每条结论标上它**凭什么成立**。
> 第 12 轮的报告里两类证据混在一起写，读的人分不清"代码里对"和"管理器里真的会这样"。
> 本轮按三级重排：
>
> | 级 | 含义 | 能拿来当什么用 |
> | --- | --- | --- |
> | 🟩 **源码/单元已验证** | 本仓库的代码与测试真跑过，命令与断言可复现 | 可以当作"我们这一侧没做错" |
> | 🟦 **官方文档确认** | 管理器/CDN 官方文档写明的行为 | 可以当作"设计前提"，但仍不等于本机真跑过 |
> | 🟨 **只能真机验证** | 需要浏览器 + 已装扩展 + 真实网络，本沙箱做不到 | **未验证**，等用户点一次才算数 |
>
> 规则：**🟨 一律写"未验证"**，不许因为🟩/🟦成立就把它推成成立。

清单里每条都给了复现命令（🟩）或来源（🟦）；🟨 给的是**怎么验、看什么算通过**。

---

## 一、九个问题（本轮按第 12 轮遗留 + 本轮新门禁重新列的九条）

第 13 轮的要求是"逐条回答九个问题并分三级标注证据"。原始九问的文字已不在本会话里，
下表是我按仓库内已记录的疑问（README 的五种情况、`docs/PUBLISHING.md` §4.2 失效模式、
第 12 轮报告遗留项）列出的九条。**如果其中哪条不是你原意的那一问，请指出来，我按同样的三级格式补答。**

### Q1 装完之后，管理器到底会不会自己去检查更新？

- 🟦 官方文档：Tampermonkey 约**每 24 小时**自动检查一次；ScriptCat 同样是定时检查。
  来源：`docs.scriptcat.org/docs/dev/meta/`（@updateURL 一节）、Tampermonkey 官方 wiki 的更新说明。
- 🟩 本仓库这一侧：`src/userscript-entry.js` 头部确实写了 `@updateURL` / `@downloadURL`，
  `tools/check-update-channel.mjs` 每次构建都会核（第 12 轮起的门禁），本轮实测：
  `check-update-channel: 通过 —— v2.7.0，meta 产物 3.88 KB（全文的 1/146），updateURL→.meta.js / downloadURL→.user.js 成对`
- 🟨 **未验证**：用户机器上的管理器实际有没有发起过那次请求（要看扩展的日志/网络面板）。

### Q2 检查更新时读的是哪个地址？读多少字节？

- 🟩 读的是 `@updateURL` 记录的地址，即 `…/main/script.meta.js`；该产物只含头部块。
  复现：`node tools/check-update-channel.mjs` 打印 meta 体积比，或直接看 `script.meta.js`（3,977 B vs 全文 570+ KB）。
- 🟦 ScriptCat 文档：更新检查拉的是 updateURL 指向的文件；**若只设 `@updateURL` 而不设 `@downloadURL`，更新源会被整体忽略**
  → 所以两条必须成对，这正是 `check-update-channel.mjs` 的硬断言之一。
- 🟨 未验证：真机上那次请求的实际字节数（浏览器 Network 面板）。

### Q3 靠什么判断"有新版本"？

- 🟦 两个管理器都是**只比 `@version` 数值**，且**只有更大才更新**（文档明确）。
- 🟩 `src/update-channel.mjs` 的 `compareVersions()` 是本仓库对同一规则的实现，
  `test_update_channel.mjs` A 组断言覆盖 `2.6.0 < 2.7.0`、`2.10.0 > 2.9.0`、相等、领先（ahead）等情形；
  三种状态 `current / available / ahead / failed` 都有断言。
- 🟩 因此"改代码不 bump 版本 = 用户永远收不到"这一条被 `tools/check-release-tag.mjs`
  与发版流水线双重挡住（本轮第一次真跑见 §三）。
- 🟨 未验证：管理器拿到 `ahead`（本地版本比线上大，例如装过测试版）时真机上怎么显示。

### Q4 更新会不会把我已有的脚本设置/存档弄丢？

- 🟩 脚本侧的存档一律走 `GM_getValue` / `GM_setValue`，**与更新机制无关**；更新只替换代码。
  `test_e2e.mjs` 的断点/存档场景（1B、2、恢复系列）跑的是同一份代码路径，90 项全绿。
- 🟦 文档未承诺"更新一定不重置用户脚本设置"——按实现走，`GM_*` 存在扩展自己的存储里，不随代码替换。
- 🟨 未验证：真机升级一次之后，断点存档与已存的导出方案（profile）是否原样还在。
  **验法**：升级前记下面板里"断点/已存方案"的条数，升级后再看一次。

### Q5 手动粘贴安装的脚本能自动更新吗？

- 🟦 不能——新建脚本粘贴进去的条目**没有更新源记录**（ScriptCat/TM 都是从"安装 URL"才建立关联）。
- 🟩 本轮把这件事变成面板上看得见的信息：`currentInstallChannel()` + 面板底部版本行显示
  `v2.7.0 · 手动粘贴安装（不会自动更新）`，并给一条"改用官方链接重装"的入口。
  复现：`node test_e2e.mjs`（E2E.89 粘贴安装现场）与 `node test_update_channel.mjs`。
- 🟨 未验证：真机粘贴安装后面板是否确实显示那一行（这是唯一能证明"用户看得见"的一步）。

### Q6 国内能不能访问 `raw.githubusercontent.com`？要不要换 jsDelivr？

- 🟦 社区长期反馈 raw 在部分网络不稳定；jsDelivr `cdn.jsdelivr.net/gh/<user>/<repo>@<ref>/<path>` 可用，缓存 1–12h。
- 🟨→**本轮已升级为可达性实测（匿名，非沙箱内）**：
  - `https://raw.githubusercontent.com/…/main/script.meta.js` → 取到完整头部，`@version 2.6.0`，
    `@downloadURL` / `@updateURL` 两条成对，三个 `@connect` 齐备 ✓（取回时间 2026-12-17 UTC）
  - `https://cdn.jsdelivr.net/gh/…@main/script.user.js` → 取到全文，`@version 2.6.0` ✓
  - 注意：这两次是**文本层**核对（版本号、指令、配对关系），**不是逐字节哈希核对**——
    沙箱出口只放行 github.com / api.github.com / codeload / npm / pypi，
    `curl https://raw.githubusercontent.com/…` 直接 `SSL_ERROR_SYSCALL`，所以哈希比对只能由
    GitHub runner（发版流水线最后一步）或用户机器完成。
- 🟨 未验证：用户所在网络（台湾 / 大陆）对这两个域名的实际连通与速度。

### Q7 已合并 PR 之后，`main` 上的产物与 Release 附件是同一份吗？

- 🟩 本轮实测（见 §三）：`v2.6.0` 的 Release 附件 sha256 与本机从该 tag commit 重建的结果**逐字节一致**：
  `script.js` == `script.user.js` == `c1e207786b7e…`（579,779 B），`script.meta.js` == `62a044ee0052…`（3,977 B）
- 🟩 补发的三个历史版本同样核过：从 tag commit 重建 == 该 commit 提交的产物
  （v2.4.0 `d36648ff4afa…`、v2.5.0 `3ea0aab98721…`、v2.6.0 `c1e207786b7e…`）。
- 🟦 无需文档支持（这是 Git/GitHub 自身的确定性行为）。

### Q8 tag 与 `main` 不同步会不会让用户装到旧版？

- 🟩 本轮加了**祖先关系预检**：tag 的 commit 不在 `main` 历史里 → 发版流水线直接终止
  （dry-run 只报告）。本机用真 git 数据跑过正例 + 三种反例，见 `docs/RELEASE-PREFLIGHT-20261217.md` §2。
- 🟩 同时把 `gh release create --target main` 去掉：`--verify-tag` 已把 Release 定在 tag 的 commit 上，
  写死 `--target main` 才是"页面显示 A、构建用 B"的来源。
- 🟨 未验证：真机上从 Release 页安装与从 `main` raw 安装的差异（现在两者内容已由哈希钉住，剩的是操作差异）。

### Q9 出问题（404 / 断网 / 仓库转私有）时会不会静默失败？

- 🟦 会——文档与大量反馈都指向"更新检查失败不打扰用户"，这是这类失效最阴的地方。
- 🟩 本仓库两处对冲：面板里的「检查更新」按钮把结果**写在屏幕上**（`formatUpdateCheck()`，
  `available / current / ahead / failed` 四态各有断言），以及 `src/update-channel.mjs` 的
  `updateFallbacks()` 在失败时给出可点的备用地址而不是只报错。
- 🟨 未验证：断网/私有化真机场景下面板的提示是否可读、备用链接是否可点。

---

## 二、沙箱做不到的（明确列出，不冒充已通过）

1. **浏览器 + 已安装的 Tampermonkey / ScriptCat**：沙箱没有扩展运行环境，也没有图形浏览器。
   凡"管理器真的会不会去拉、拉了之后 UI 怎么显示"都只能真机验。
2. **豆瓣线上页面**：DOM 结构与选择器有效性（`docs/REAL_PAGE_CHECKLIST.md` 逐条列着未验项）。
3. **真实 Notion CSV 导入器**：本轮用 API 写了样本（见 `docs/REPORT-ROUND13.md` §P4），
   但 **CSV 导入是浏览器动作**，API 通过不等于导入器通过。
4. **逐字节比对公网上的文件**：`raw.githubusercontent.com` / `cdn.jsdelivr.net` / `uploads.github.com`
   都不在沙箱出口白名单里；本轮用 GitHub 的 `assets[].digest` 字段替代了附件侧的下载比对。

## 三、本轮真跑出来的新证据（🟩/🟦 之外，这是"真环境"）

| 事项 | 结果 | 依据 |
| --- | --- | --- |
| 发版流水线首次真跑 | **成功**，10 步全绿，耗时 5m0s | run `50114175995`（`gh run view --job 154518820093`）触发方式 = tag push `v2.6.0` |
| `校验 tag 与 @version 同源` | ✓（该门禁自写下以来第一次真执行） | 同上，步骤 5 |
| `产物与源码一致性检查` | ✓（提交产物 == runner 重建） | 同上，步骤 8 |
| Release 附件 == 本机重建 | ✓ 三个文件 sha256 全等 | `gh api .../releases/tags/v2.6.0` 的 `assets[].digest` |
| `Latest` 标记 | 自动落到 **v2.6.0**（最高语义版本），不用手改 | `gh release list` |
| raw `@main` 匿名可读 | ✓ `@version 2.6.0`，两条 URL 成对 | 本轮 fetch 记录（§Q6） |
| jsDelivr `@main` 匿名可读 | ✓ 全文可取，`@version 2.6.0` | 本轮 fetch 记录（§Q6） |
| 历史补发 | `v2.4.0` / `v2.5.0` 两个 Release 已建（无附件，理由见预检报告） | `gh release list` |
| **流水线 dry-run 首跑** | **成功**；`发布到 GitHub Release` 与 `发布后验证更新通道` 两步按 `if: env.DRY_RUN != 'true'` 正确 **skipped** | run `50117377006`（`workflow_dispatch`，`tag=v2.6.0 dry_run=true`，跑在本轮分支 ref 上） |
| **`v2.7.0` 正式发版**（PR #17 合并 → tag → run `50120564638`） | Release 与三个附件都正常：`gh api` 服务端 digest `script.js` == `script.user.js` = `b6537c87749c6dd9…`、`script.meta.js` = `60fed12120290a9b…`；raw `@main` 与之逐字节相同；`meta`/`user` 的 `@version` 都是 2.7.0 | run 日志（用 §二 的签名 URL 路径读到） |
| **但"发布后验证"这一步首跑红了** | 不是发布坏了：附件刚上传完 1 秒就去匿名下载，拿到 **38 字节错误页** → 哈希不符。已加重试 + 内容体检 + 服务端 digest 交叉核对，并用 `curl`/`gh` 打桩在本机重放 4 种模式（正常 / 竞态 / meta 落后 / 附件被换） | `docs/REPORT-ROUND13.md` §5.1 |
| **修好后的重跑** run `50124370305` | 11 步全绿：② 三个附件匿名下载全部 == 构建；③ `meta=user=2.7.0`；④ `main` == Release。首次走通「Release 已存在 → `gh release edit` + `upload --clobber`」这条路 | run 日志 |
| 重跑同时抓到：②b 因缺 `GH_TOKEN` **静默跳过** | 已补 env 并把跳过改成 `::warning::` 注解（`api.github.com` 可读，不依赖日志正文） | `docs/REPORT-ROUND13.md` §5.2 |
| **最终派发** run `50127064244`（`--ref main`） | 11 步全绿，①②②b③④⑤ **六个子检查全部真执行并通过**（服务端 digest == 构建 ×3）；check-run 注解只剩 Node 20 弃用警告 | run 日志 + `gh api .../check-runs/<id>/annotations` |
| jsDelivr 缓存滞后（**实测到区间**） | 发布 18:05:10Z 当时仍返回 **2.6.0**（579,779 B），18:23 已返回 **2.7.0**（581,874 B）→ 本仓库观测滞后 5–18 分钟；仍**只报不判** | 两次 run 日志 ⑤ |
| `--clobber` 重传后服务端 digest 不变 | `b6537c87749c6dd9…` / `60fed12120290a9b…` 与首跑完全相同 → 同一源码两次构建逐字节一致（构建可复现，真环境版） | `gh api .../releases/tags/v2.7.0` |
| 发版预检的 shell 本体 | 本机重放 **5 组**：正例 2（==main / 落后于 main）、反例 3（tag 名不合规 `exit 1`、非祖先 dry-run 只报告 `exit 0`、非祖先正式模式 `exit 1`） | 从 `.github/workflows/release.yml` 第 65–88 行**原样抽出**（`awk NR>=65 && NR<=88`）后在 `git worktree --detach` 里跑，`origin` 指向真 GitHub |

> **这张表是本轮相对第 12 轮最实质的变化**：第 12 轮只能写"流水线已写好但从未跑过"，
> 本轮它跑过一次并且产物可核对。仍然剩下的只有 🟨 那一条链：管理器在用户机器上的实际行为。
