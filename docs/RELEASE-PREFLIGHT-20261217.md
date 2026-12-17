# 发版预检报告（第 13 轮 · 2026-12-17 UTC）

> 日期口径：本机 `date -u` = 2026-12-17（UTC），用户本地已是 12-18。文件名一律用 UTC 日期，与
> `docs/REAL-RUN-A-20261217.md` 同规则。

用户授权的两件事：**补 `v2.4.0` / `v2.5.0` / `v2.6.0` 三个缺失的 tag 与 Release**、
**建一个独立的 Notion 测试库**。本轮不做"顺手多发一个版本"，所以这份报告先把
"要动什么、依据是什么、动完怎么核对"写清楚，再执行。

原则（第 13 轮约束）：不覆盖既有 Release、不改历史、不动已有 tag、不换发布策略。
本文件里每一条"实测"都是本机跑过的命令，未跑过的明确标 **未验证**。

---

## 1. 版本 ↔ commit ↔ 产物 对照表

| tag | commit | 日期 | package.json | 源码 `@version` | 产物 `@version` | 产物 sha256（`script.user.js`） |
| --- | --- | --- | --- | --- | --- | --- |
| `v2.4.0` | `ddeedd8` | 2026-12-16 | 2.4.0 ✓ | 2.4.0 ✓ | 2.4.0 ✓ | `d36648ff4afa50e0470417fc8b1db077f235e108be31bd373913eb172db835e3`（415,191 B） |
| `v2.5.0` | `0fd9a79` | 2026-12-17 | 2.5.0 ✓ | 2.5.0 ✓ | 2.5.0 ✓ | `3ea0aab987210772faf0fb898dc19182d6f1726bafd8c69b30f53be0e7c1e2f4`（565,524 B） |
| `v2.6.0` | `b4c76e1` | 2026-12-18 合并 PR #16 | 2.6.0 ✓ | 2.6.0 ✓ | 2.6.0 ✓ | `c1e207786b7ef919618c32ecf148a74a9bd6d3a01c553d2f1934f64818ce0be5`（579,779 B） |
| （待发布）`v2.7.0` | 本轮 P1 的 commit，**合并进 main 之后** | — | 2.7.0 | 2.7.0 | 2.7.0 | `b6537c87749c6dd932a5ac62b2a890ba6ff9b73d71116071963b4c7e4ff13d01` |

commit 选择依据（不是拍脑袋，是查 `git log -S'"version": "X.Y.Z"' -- package.json` 得到的**首次出现该版本号的提交**）：

- `v2.4.0` → `ddeedd8`「v2.4.0：Obsidian 导出重做 + 真机报告 §9 的 9 条问题逐条修复」
- `v2.5.0` → `0fd9a79`「第 11 轮：按真机产物 run-a-enrich-off 修四处口径」
- `v2.6.0` → `b4c76e1`＝**当前 main**（PR #16 的合并提交，内含第 12 轮全部改动）

`v2.6.0` 不打在 `c9c16b7`（PR 分支上的版本号 bump 提交）而是打在合并提交上，理由：
合并提交才是 main 的历史，`--verify-tag` 与"tag 必须是 main 的祖先"这条新预检都以它为准；
两者内容相同（PR 是 fast-forward 式合入，无冲突解决），但只有合并提交在 main 上稳定存在。

## 2. 三个 tag 都是 main 的祖先（新预检的正例）

```
$ RELEASE_TAG=v2.6.0 DRY_RUN=true bash -e /tmp/preflight.sh   # 取自 workflow 的同一段脚本
目标 tag: v2.6.0   dry-run: true
tag commit: b4c76e1f2232d6452b870d535b665e43d4dd0764
main commit: b4c76e1f2232d6452b870d535b665e43d4dd0764
✓ tag 在 main 的历史里 —— Release 产物与 raw 通道同源
```

`v2.4.0` / `v2.5.0` 是 main 历史上的普通提交（`git merge-base --is-ancestor` 成立），
所以"Release 上的产物比 raw 上旧"这件事**只会在文档里说明，不构成通道错配**：
raw / jsDelivr 的 `@main` 永远给最新版，这三个 tag 只是历史锚点。

反例同样跑过：拿尚未合并的本轮提交打 `v0.0.0`，正式模式 `exit 1`、dry-run 模式只报告 `exit 0`、
tag 名写成 `2.7.0-rc1` 时 `exit 1`（三条都在本机 `bash -e` 下验证，见 `docs/PUBLISHING.md` §4.1）。

## 3. 构建可复现性：从 tag 的 commit 重建 == 提交进仓库的产物

这是"补发历史 Release 到底该传什么"的关键。三个版本都在**独立 worktree** 里用该 commit 自带的
`build.mjs` 重建，并与该 commit 提交的产物比哈希：

| 版本 | 提交的 `script.js` | 本机重建 | 结论 |
| --- | --- | --- | --- |
| v2.4.0 | `d36648ff4afa…` | `d36648ff4afa…` | ✓ 逐字节一致 |
| v2.5.0 | `3ea0aab98721…` | `3ea0aab98721…` | ✓ 逐字节一致 |
| v2.6.0 | `c1e207786b7e…` | `c1e207786b7e…` | ✓ 逐字节一致，且**连续重建两次**仍一致 |

推论：旧 Release 页面**不需要**重新上传二进制——`https://raw.githubusercontent.com/<repo>/<tag>/script.user.js`
取到的就是该版本提交里的那份，哈希可核对。所以 v2.4.0 / v2.5.0 的 Release 用「notes + tag 的 raw 链接 + sha256」
的形式补发，不塞入 2026-12-18 重建的文件（那会让人误以为那是当年发布的原件）。

> 表里的哈希一律由 `sha256sum` 直接取值粘贴，不手抄；发布 notes 同源于此。

## 4. 更新通道在各版本的真实形状（源码核对，非推测）

| 版本 | `@updateURL` | `@downloadURL` | 有 `script.meta.js`？ | 检查更新的代价 |
| --- | --- | --- | --- | --- |
| v2.4.0 / v2.5.0 | `github.com/.../raw/main/script.user.js` | 同上 | ✗ 不存在 | 每 24h 搬**整份 415–565 KB**，且多一次 302 |
| v2.6.0 起 | `raw.githubusercontent.com/.../main/script.meta.js` | `…/main/script.user.js` | ✓ 3.88 KB | 只读头部（全文的 1/146） |

也就是说：**v2.4.0 起就绑了更新源**（不是"v2.6.0 才有更新通道"），v2.6.0 改的是"检查时不必搬全文"。
README 第 12 轮的写法容易读成后者，本轮一并改掉。

## 5. 本次会执行 / 不会执行的写操作

会做：

1. `git tag v2.4.0 ddeedd8` / `v2.5.0 0fd9a79` / `v2.6.0 b4c76e1`（**轻量标签**，与既有
   `v2.2.0` / `v2.3.0` 同风格：`git cat-file -t v2.3.0` → `commit`）
2. `git push origin v2.4.0 v2.5.0 v2.6.0`。其中只有 `v2.6.0` 会触发 `Publish Userscript`
   —— 因为 GitHub 用的是**该 tag commit 上的 workflow 文件**，而 `ddeedd8` / `0fd9a79`
   还没有 `.github/workflows/release.yml`（第 12 轮才加的，实测 `git cat-file -e <c>:.github/workflows/release.yml`）
3. `v2.4.0` / `v2.5.0` 用 `gh release create --verify-tag` 手动补 Release（notes 只写
   历史说明、raw 链接、sha256，并明确标注"补记，请勿安装旧版"）
4. 用**新** workflow 对 `v2.6.0` 先 dry-run（`dry_run=true`）、再跑一次 `dry_run=false`：
   后者会走"Release 已存在 → 覆盖附件与说明"的分支，这正是用户要求验证的重跑行为

不会做：

- 不动 `v2.2.0` / `v2.3.0` 两个既有 Release（含 `Latest` 标记以外的字段一律不改）
- 不删不改任何已推送的 tag；不 `--force` 推送；不改写历史
- 不把发布策略改成"按 Release 安装"（现有用户的更新链在 `@main` 的 raw 上，改指向会断）
- 不在 PR #17 合并前打 `v2.7.0`（那样 Release 产物与 main 的 raw 不是同一份，
  正是新预检要拦的情形）

## 6. 发完之后必须核对的清单（脚本化，第 5 步会真跑）

```
1) gh release list                       → 出现 v2.4.0 / v2.5.0 / v2.6.0
2) gh api .../tags                        → 五个 tag 都在，sha 与本表一致
3) 匿名取 raw/main/script.meta.js         → @version 与 raw/main/script.user.js 相同
4) 匿名取 raw/v2.6.0/script.user.js       → sha256 == c1e207786b7e…
5) Release 附件 sha256 == 该 commit 的产物 == 3) 里 workflow 构建出的那份
6) README 里"已发布版本"的说法与 GitHub Releases 页面一致
```

第 3–5 条只能从**能出公网的机器**上做：本沙箱 `curl https://raw.githubusercontent.com/…`
直接 `SSL_ERROR_SYSCALL`（TLS 被拦），`uploads.github.com` 自第 12 轮起就是 EOF。
所以这几条由 GitHub runner（workflow 的新最后一步）执行，日志留档；
本地只补做了 `fetch_page` 的可达性抽查。**没做成的验证会明确列在 §7，不冒充已通过。**

## 7. 本轮仍然验证不了的（诚实清单）

- 脚本管理器（Tampermonkey / ScriptCat）**在浏览器里**真的发起更新检查并升级：
  沙箱无浏览器扩展运行环境，只能证明"该升级的判据成立"（@version 变大、URL 可达、形状正确）
- 用户装过 2.6.0 后能否自动升到 2.7.0：逻辑上成立（`compareVersions` + 管理器只在
  `@version` 更大时更新），但需要用户真机点一次「检查更新」
- 旧用户从 `github.com/.../raw/...`（302 那条）迁到 `raw.githubusercontent.com` 的
  实际跟随情况：取决于管理器是否接受 updateURL 变更，属真机项
- jsDelivr 的缓存延迟（1–12h）：只能事后抽查，不能预先证明

---

## 8. 本文写完之后发生的事（补记）

- **流水线首跑**：推 `v2.6.0` tag → run `50114175995`，10 步全绿 / 5m0s，
  Release 附件 `assets[].digest` 与本机从 `b4c76e1` 重建的结果逐字节一致。
  第 12 轮 §9.3 的 TODO-8（"流水线从未真跑"）关闭。
- **dry-run 首跑**：run `50117377006`（`workflow_dispatch`，`tag=v2.6.0 dry_run=true`，本轮分支 ref）
  → success，且 `发布到 GitHub Release` / `发布后验证更新通道` 两步正确 `skipped`。
- §6 清单第 3–4 条（匿名取 raw）由平台侧抓取工具做掉了：`raw/…/main/script.meta.js` 与
  `cdn.jsdelivr.net/gh/…@main/script.user.js` 均可读，`@version 2.6.0`；
  顺带发现 **`raw/…/v2.3.0/script.user.js` 取不到**（该 tag 树里没有这个文件）→ README 的固定版本链接已改。
  第 5 条（Release 附件 == 构建）由流水线在 runner 上核对；沙箱 `curl` 到 raw 仍是 `SSL_ERROR_SYSCALL`，
  `gh run view --log` 也取不到日志正文（`results-receiver.actions.githubusercontent.com` 直接 EOF）——
  这两条限制要写进环境说明，别让人以为流水线日志可以本地复查。
