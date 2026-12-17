# 第 11 轮任务书与落地记录（真机数据驱动的一轮）

日期：2026-12-17｜基线：`main`（PR #14 已于 2026-12-17T02:45:51Z 合并）｜脚本版本：2.4.0 → 本轮 2.5.0

## 0. 这一轮的输入为什么不一样

前十轮全部靠合成夹具 + 用户口头反馈推进。这一轮第一次拿到**可逐项核对的真机产物**：
Google Drive 里的 `run-a-enrich-off.backup.zip`（16,998,511 B / 1256 个条目 / `scriptVersion=2.4.0`）
+ 4 份已导入 Notion 的 CSV + v2.3.0 真机报告 + 两张截图。审计结论与证据身份写在
`docs/REAL-RUN-A-20261217.md`，本文件只写"因此改了什么、还欠什么"。

同时按用户的要求收敛工作方式：**不再把"请你再导一轮"当默认手段**——
本轮 4 项改动全部在离线（jsdom 驱动构建产物 + 纯函数单测）里可验证，
只留 1 项需要用户跑，并把它写成"一次跑完覆盖 4 个未知"的最小请求。

## 1. 本轮已落地（4 项，均有测试）

### 一、字段勾选按类别重新对账（真机缺陷 §2-3，最高优先）

- 现象：广播 full CSV 26 列，缺 `广播ID / 动态类型 / 转播来源 / 关联条目 / 可见性`；
  同目录 JSON 里这些键都有值 → 列是被裁的，不是没抓到。
- 根因：`douban_media_export_pref:fields` 是**跨媒体共用**的一个键；在日记页勾的 30/30
  被一键备份原样恢复并套给五个类别。UI 层已有的 `reconcileProfileFields()` 只在
  "有方案"那条路上生效，挡不住"记忆回填"这条路。
- 改法：新增 `groupAllowedFieldIds()` / `groupConditionalFieldGroups()` / `reconcileFieldsForGroup()`
  （`src/export-pure.mjs`），`deliverBackup` 打包每个类别前过一次，结果写进
  `MANIFEST.fieldAudit`，话术由 `describeFieldAudit()` 统一给（清单 / README / 完成提示同一句）。
- 关键点：条件字段组**必须两组一起交给对账逻辑**（日记组与广播组共用 5 个 id），
  只交当前那一组会让"方案表过态"的判断被共享列污染，广播专属列又被裁掉——
  这就是 K.1 这条测试存在的理由（写第一版时正好踩到）。
- 边界：轻量方案（只勾几列）仍然被尊重，只强行带回正文与发布时间并明确说明；
  书影音批次不得出现广播/日记专属列（E2E.59 + K.3 继续钉住）。

### 二、计数口径对账（真机缺陷 §2-2）

- 现象：`tasks[broadcasts].items=1304`，包内 CSV/JSON 都是 1301 行，`dedupe.mergedCount=0`，
  差额 3 条在产物里查无来路。
- 真因：`recordBackupPage` 的 `items` 记的是**每页解析条数**（含跨页重复），
  去重发生在 `mergeItemsIntoState`（记进 `duplicates`）。数据没错，是清单头部只念了那个虚高的数。
- 改法：`buildBackupCountAudit()` 产出 `parsed → stored → delivered` 三段差额，进
  `MANIFEST.countAudit` 与 `README.txt`；`unaccounted = parsed - stored - duplicates`
  非零才是真问题，那时才进 `warnings`（并因此标 incomplete）。正常情况只出"说明"，不吓人。

### 三、抓不到的内容分永久/可重试（真机缺陷 §2-4）

- 现象：`fetchFailed=90`，全是广播；完成提示与 README 让用户"重新运行只补这些条目"。
  实际 90 条全是原帖已删除 / 仅作者本人可见 / 空壳，重跑一万次也不会带回内容。
- 改法：`classifyFetchFailure()`（`src/fetch-status.mjs`，按 `visibility` 与豆瓣原文案判定）→
  `summarizeFetchStatuses()` 产出 `failureKinds` → `totals.unreadable` / `totals.fetchFailedKinds` /
  `contentFetch`（日记与广播的内容账，以前它们完全不在 `fetchStatus` 这本账里）；
  `incomplete` 不再被 permanent 失败触发，措辞改成"这部分重跑也没用"。
- 这是**有意的口径变更**，动到了 `AGENTS.md` 里那条 incomplete 不变量，已把新规则与理由写回该文件。

### 四、翻页上限从"累计"改成"本轮"（真机缺陷 §2-1，唯一会导致数据永远备不完的一条）

- 现象：广播停在 `pages=120 / stoppedBy=达到单任务页数上限 120`，该账号约 3,140 条广播。
- 真因：判据用累计 `task.pages`，第二轮开始就永远 ≥120 → 每轮只多翻一页。
- 改法：`runPages` / `runItems` 记账，上限只比本轮值；默认 120→300 页、3600→6000 条；
  停止原因改成可执行的话（"再点一次会从下一页接着抓，已抓条目不重抓"）；
  `restoreBackupTasks()` 白名单加 4 个字段（累计值保留、本轮值清零）；
  清单每行同时给累计与本轮；README 的类别行加"本轮 +N 条 / M 页"。
- 老存档没有 `runPages` 时**保守退回累计口径**（宁可多说"没备完"，绝不谎称完整）——N.7 钉住。

## 2. 测试与门

| 套件 | 变化 |
| --- | --- |
| `test_export_pure.mjs` | 新增 K.1~K.6（按类别对账、真实方案形状、表头落地） |
| `test_fetch_status.mjs` | 新增 D.1~D.6（permanent/retryable 判定、措辞不许再骗人重跑） |
| `test_backup_plan.mjs` | 新增 M.1~M.6（计数对账，含真机那组 1304/1301/3）与 N.1~N.7（本轮上限、续跑预算、老存档保守）；G.5 的清单行快照补 4 个新字段 |
| `test_e2e.mjs` | 新增 E2E.88（用日记页的字段记忆跑一键备份，断言广播表头补回 5 列 + 书表不被污染 + README 说明）；E2E.58 的 incomplete 断言按新口径改写 |
| 文档 | `README.md`（清单字段表、上限说明、按类别对账说明）、`docs/PUBLISHING.md`、`AGENTS.md`（两条不变量更新）、`docs/REAL-RUN-A-20261217.md` |

## 2b. 门禁记录（跑完才写在这里，不预先声称）

| 门 | 命令 | 结果 |
| --- | --- | --- |
| 构建可复现 | `npm run build` ×2 | `script.js` 565,524 B，两次 `md5 = 1a314df43e2ddb4f11eaf80228e2304b`（一致）；别名产物 `script.user.js` 同步 |
| 静态门 | `npm run lint` | 通过：`lint-src` 33 文件、`check-test-await` 30 套件 998 处顶层 `test()` 全部 await、无 ESM 残留、接线完整、`NOTION_SCHEMA.md` 与 `REAL_PAGE_CHECKLIST.md` 与字段表一致 |
| 单测 | `npm run test:unit` | **29 套件 / 918 通过 / 0 失败**（第 10 轮基线 893 → 本轮 +25 项） |
| 端到端 | `node test_e2e.mjs`（跑的是构建产物） | **87 通过 / 0 失败**（新增 E2E.88；E2E.58 按新 `incomplete` 口径改写） |
| CI | GitHub Actions `CI` 的 `test` job | `50006209628` / `50006419110` / `50006427837` 三次均 **success**（4m48s ~ 4m53s） |

过程里被门禁抓到的一次自伤：`BACKUP_GROUP_DIRS` 在编辑时被误删了 `['broadcast','broadcasts']` 一行，
`test_backup_plan.mjs` A.6「类别目录名覆盖所有任务的 media」与四条端到端立刻变红——
那条断言存在的意义就是拦这个，本次确实拦住了。

## 3. 从真机数据里读出来、但本轮**没有**动的（附理由）

1. **日记正文永远补不到**：`isDetailEnrichable()` 明确排除 note/broadcast，
   所以"补抓详情"对 82 篇日记是空操作。要做的是新增"日记详情补抓"这条独立链路
   （正文/标签/图片/视频/关联条目），涉及网络层与新的解析入口，工作量比本轮四项加起来还大，
   且**必须先有真机 fixture 才敢写选择器**（Obsidian 那张截图证明正文里曾混进豆瓣页面的
   `<script>` 源码，说明这条链路的形状我并没有实测过）。已列为第 12 轮第一项。
2. **状态词三套说法**（待补抓详情 / 仅列表页（未补详情） / 已补详情）：`FETCH_STATUSES` 五值不能扩，
   改中文口径会连带 `docs/NOTION_SCHEMA.md`、Notion 单选选项与用户已导入的库，收益不抵风险。
   本轮先把"广播的已补详情其实=列表页带正文"这件事写进清单说明，第 12 轮再谈词表。
3. **日记批次里 11 列永久为空**（ISBN/定价/流派/豆瓣评分…）：截图里字段对话框给出 30/30 就是这份目录。
   裁列与"宁可多列不悄悄丢字段"的既有取向冲突，需要先定口径再改。
4. **`totals.undated=83` 没有可定位清单**：需要"哪 83 条"的行级导出，属于新功能不是修 bug。
5. v2.3.0 报告的 §9-1/2/3（每页弹恢复框、存方案后本次导出被取消、"已翻 1 页"不刷新）：
   本包是 repack 运行，**没有覆盖这些交互**，所以本轮既不声称已修也不声称仍在，
   已并入 §4 的那一次真机请求里顺带确认。

## 4. 还欠用户的东西（合并成一次）

见 `docs/REAL-RUN-A-20261217.md` §4.1：一次「一键全量备份 + 勾选补抓详情页」，
跑完给我 `MANIFEST.json` / `README.txt` / 两个 CSV 表头。它能同时覆盖：
详情页补抓是否真的增量、上限改 300 页后广播能否一轮备完、`countAudit`/`fieldAudit` 在真机上的输出、
以及 §9-1/2/3 那三条交互是否还在。

## 5. 本轮明确不主张的结论

- 不主张"日记正文已能备份"：没做，也没有证据。
- 不主张"Notion 列类型正确"：只看了用户导入后的 CSV，没拿到数据源 schema（那张表未共享给连接）。
- 不主张"广播已能一轮备完"：300 页/6000 条的新上限只在单测与 E2E 里成立，真机需要再跑一次确认。
