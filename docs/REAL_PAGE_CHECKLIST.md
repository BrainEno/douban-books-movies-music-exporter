<!-- 本文件由 `npm run docs:checklist` 从 src/export-pure.mjs 与 src/collection-status.mjs 生成，请勿手改结论栏以外的内容。 -->

# 真机页面复验清单（第 10 轮 §三-5）

## 为什么需要这份清单

本仓库的自动化测试跑在**合成夹具**上：`tests/fixtures/` 里的 HTML 是手工按豆瓣通用结构整理的，
不是抓包快照（`tests/fixtures/PROVENANCE.json` 逐个登记了来源）。
登记为合成的夹具 40 份，登记为真实抓包的 0 份。

所以「单元测试全绿」只等于**解析器与装配层自洽**，不等于「豆瓣页面这样就能抓对」。
这份清单的作用是：把每一项还没有真机证据的结论明确写成「未验证」，
而不是让读报告的人以为 3533 处断言全绿就已经证明过线上行为。

## 怎么复验

1. 浏览器装 Tampermonkey/脚本猫，从 `script.user.js`（**必须以 .user.js 结尾**）安装本仓库构建产物；
2. 打开自己的豆瓣主页 → 面板点「一键全量备份」→ 在对话框里逐档勾选收藏状态；
3. 导出诊断包（面板底部「导出诊断包」，默认不含日记正文）与备份 zip；
4. 把两份 zip、截图、DOM 原文放进 evidence 目录，跑 `npm run evidence:check -- <目录>`；
5. 只有裁判没有 FAIL、且下面各表「实际」栏被真人填过，才算真机验证通过。

可复用的操作规程见 `skills/douban-live-evidence/SKILL.md`（含自动化取数配方与已知失败路径）。

## 一、收藏状态 × 抓取入口

| 媒体 | UI 状态词 | 脚本请求的 URL | 内部枚举 | 结论 | 实际抓到条数 | 缺失/异常 |
| --- | --- | --- | --- | --- | --- | --- |
| 书籍 | 想读 | `https://book.douban.com/people/<用户>/wish?start=0&sort=time&rating=all&filter=all&mode=list` | wish | 未验证 |  |  |
| 书籍 | 在读 | `https://book.douban.com/people/<用户>/do?start=0&sort=time&rating=all&filter=all&mode=list` | do | 未验证 |  |  |
| 书籍 | 读过 | `https://book.douban.com/people/<用户>/collect?start=0&sort=time&rating=all&filter=all&mode=list` | collect | 未验证 |  |  |
| 电影 | 想看 | `https://movie.douban.com/people/<用户>/wish?start=0&sort=time&rating=all&filter=all&mode=list` | wish | 未验证 |  |  |
| 电影 | 在看 | `https://movie.douban.com/people/<用户>/do?start=0&sort=time&rating=all&filter=all&mode=list` | do | 未验证 |  |  |
| 电影 | 看过 | `https://movie.douban.com/people/<用户>/collect?start=0&sort=time&rating=all&filter=all&mode=list` | collect | 未验证 |  |  |
| 音乐 | 想听 | `https://music.douban.com/people/<用户>/wish?start=0&sort=time&rating=all&filter=all&mode=list` | wish | 未验证 |  |  |
| 音乐 | 在听 | `https://music.douban.com/people/<用户>/do?start=0&sort=time&rating=all&filter=all&mode=list` | do | 未验证 |  |  |
| 音乐 | 听过 | `https://music.douban.com/people/<用户>/collect?start=0&sort=time&rating=all&filter=all&mode=list` | collect | 未验证 |  |  |

> 需要特别确认的三件事（沙箱里没法知道答案）：
> 1. **音乐站点的「在听」路径**是不是 `/do`（书籍、电影已按 `/do` 实现，来源是第三方抓取工具的公开文档，不是抓包）；
> 2. 豆瓣是否用 `?status=` 细分同一页面（脚本认这个参数，但没在真机上验证过它的取值集合）；
> 3. 每档状态的**总数**是否与豆瓣页面顶部显示的计数一致（少抓时能否从清单看出来）。

## 二、字段 × 媒体（列表页 / 详情页分别能不能拿到）

### 书籍（book.douban.com）

| 导出列 | 字段 id | 预期来源 | 结论 | 实际值样例 | 缺失原因 |
| --- | --- | --- | --- | --- | --- |
| 标题 / Name | title | 列表页可见 | 未验证 |  |  |
| 类型 / Media Type | mediaType | 列表页可见 | 未验证 |  |  |
| 标记状态 / Status | status | 列表页可见 | 未验证 |  |  |
| 创作者 / Creator | creators | 列表页可见 | 未验证 |  |  |
| 作者 / Author | author | 列表页可见 | 未验证 |  |  |
| 国家/地区 / Country / Region | countryOrRegion | 列表页可见 | 未验证 |  |  |
| 豆瓣评分 / Douban Rating | doubanRating | 列表页可见 | 未验证 |  |  |
| 我的评分 / My Rating | myRating | 列表页可见 | 未验证 |  |  |
| 标记日期 / Marked At | markedAt | 列表页可见 | 未验证 |  |  |
| 发行/出版日期 / Release / Publish Date | dateText | 列表页可见 | 未验证 |  |  |
| 年份 / Year | year | 列表页可见 | 未验证 |  |  |
| 出版社/片源地区/厂牌 / Publisher / Studio / Label | publisherOrStudio | 列表页可见 | 未验证 |  |  |
| ISBN/条形码/IMDb / Identifier | identifier | 列表页可见 | 未验证 |  |  |
| 定价 / Price | price | 列表页可见 | 未验证 |  |  |
| 流派/类型 / Genre | genre | 列表页可见 | 未验证 |  |  |
| 简评 / Comment | comment | 列表页可见 | 未验证 |  |  |
| 摘要 / Summary | summary | 列表页可见 | 未验证 |  |  |
| 封面链接 / Cover URL | cover | 列表页可见 | 未验证 |  |  |
| 条目链接 / Douban URL | link | 列表页可见 | 未验证 |  |  |
| 原作名 / Original Title | originalTitle | 详情页专属 | 未验证 |  |  |
| 装帧 / Binding | binding | 详情页专属 | 未验证 |  |  |
| 页数 / Pages | pages | 详情页专属 | 未验证 |  |  |
| 丛书 / Series | series | 详情页专属 | 未验证 |  |  |
| 版次 / Edition | edition | 详情页专属 | 未验证 |  |  |
| 条目ID / Subject ID | subjectId | 列表页可见 | 未验证 |  |  |
| 原始信息 / Raw Info | rawInfo | 列表页可见 | 未验证 |  |  |
| 编码状态 / Encoding Status | encodingStatus | 列表页可见 | 未验证 |  |  |
| 抓取状态 / Fetch Status | fetchStatus | 列表页可见 | 未验证 |  |  |
| 抓取错误 / Fetch Error | fetchError | 列表页可见 | 未验证 |  |  |

### 电影（movie.douban.com）

| 导出列 | 字段 id | 预期来源 | 结论 | 实际值样例 | 缺失原因 |
| --- | --- | --- | --- | --- | --- |
| 标题 / Name | title | 列表页可见 | 未验证 |  |  |
| 类型 / Media Type | mediaType | 列表页可见 | 未验证 |  |  |
| 标记状态 / Status | status | 列表页可见 | 未验证 |  |  |
| 创作者 / Creator | creators | 列表页可见 | 未验证 |  |  |
| 作者 / Author | author | 列表页可见 | 未验证 |  |  |
| 国家/地区 / Country / Region | countryOrRegion | 列表页可见 | 未验证 |  |  |
| 豆瓣评分 / Douban Rating | doubanRating | 列表页可见 | 未验证 |  |  |
| 我的评分 / My Rating | myRating | 列表页可见 | 未验证 |  |  |
| 标记日期 / Marked At | markedAt | 列表页可见 | 未验证 |  |  |
| 发行/出版日期 / Release / Publish Date | dateText | 列表页可见 | 未验证 |  |  |
| 年份 / Year | year | 列表页可见 | 未验证 |  |  |
| 出版社/片源地区/厂牌 / Publisher / Studio / Label | publisherOrStudio | 列表页可见 | 未验证 |  |  |
| ISBN/条形码/IMDb / Identifier | identifier | 列表页可见 | 未验证 |  |  |
| 定价 / Price | price | 列表页可见 | 未验证 |  |  |
| 流派/类型 / Genre | genre | 列表页可见 | 未验证 |  |  |
| 简评 / Comment | comment | 列表页可见 | 未验证 |  |  |
| 摘要 / Summary | summary | 列表页可见 | 未验证 |  |  |
| 封面链接 / Cover URL | cover | 列表页可见 | 未验证 |  |  |
| 条目链接 / Douban URL | link | 列表页可见 | 未验证 |  |  |
| 语言 / Language | language | 详情页专属 | 未验证 |  |  |
| 导演 / Director | director | 详情页专属 | 未验证 |  |  |
| 编剧 / Writer | writers | 详情页专属 | 未验证 |  |  |
| 主演 / Cast | casts | 详情页专属 | 未验证 |  |  |
| IMDb 编号 / IMDb ID | imdb | 详情页专属 | 未验证 |  |  |
| 条目ID / Subject ID | subjectId | 列表页可见 | 未验证 |  |  |
| 原始信息 / Raw Info | rawInfo | 列表页可见 | 未验证 |  |  |
| 编码状态 / Encoding Status | encodingStatus | 列表页可见 | 未验证 |  |  |
| 抓取状态 / Fetch Status | fetchStatus | 列表页可见 | 未验证 |  |  |
| 抓取错误 / Fetch Error | fetchError | 列表页可见 | 未验证 |  |  |

### 音乐（music.douban.com）

| 导出列 | 字段 id | 预期来源 | 结论 | 实际值样例 | 缺失原因 |
| --- | --- | --- | --- | --- | --- |
| 标题 / Name | title | 列表页可见 | 未验证 |  |  |
| 类型 / Media Type | mediaType | 列表页可见 | 未验证 |  |  |
| 标记状态 / Status | status | 列表页可见 | 未验证 |  |  |
| 创作者 / Creator | creators | 列表页可见 | 未验证 |  |  |
| 作者 / Author | author | 列表页可见 | 未验证 |  |  |
| 国家/地区 / Country / Region | countryOrRegion | 列表页可见 | 未验证 |  |  |
| 豆瓣评分 / Douban Rating | doubanRating | 列表页可见 | 未验证 |  |  |
| 我的评分 / My Rating | myRating | 列表页可见 | 未验证 |  |  |
| 标记日期 / Marked At | markedAt | 列表页可见 | 未验证 |  |  |
| 发行/出版日期 / Release / Publish Date | dateText | 列表页可见 | 未验证 |  |  |
| 年份 / Year | year | 列表页可见 | 未验证 |  |  |
| 出版社/片源地区/厂牌 / Publisher / Studio / Label | publisherOrStudio | 列表页可见 | 未验证 |  |  |
| ISBN/条形码/IMDb / Identifier | identifier | 列表页可见 | 未验证 |  |  |
| 定价 / Price | price | 列表页可见 | 未验证 |  |  |
| 流派/类型 / Genre | genre | 列表页可见 | 未验证 |  |  |
| 简评 / Comment | comment | 列表页可见 | 未验证 |  |  |
| 摘要 / Summary | summary | 列表页可见 | 未验证 |  |  |
| 封面链接 / Cover URL | cover | 列表页可见 | 未验证 |  |  |
| 条目链接 / Douban URL | link | 列表页可见 | 未验证 |  |  |
| 介质 / Format | medium | 详情页专属 | 未验证 |  |  |
| 唱片数 / Discs | discCount | 详情页专属 | 未验证 |  |  |
| 条目ID / Subject ID | subjectId | 列表页可见 | 未验证 |  |  |
| 原始信息 / Raw Info | rawInfo | 列表页可见 | 未验证 |  |  |
| 编码状态 / Encoding Status | encodingStatus | 列表页可见 | 未验证 |  |  |
| 抓取状态 / Fetch Status | fetchStatus | 列表页可见 | 未验证 |  |  |
| 抓取错误 / Fetch Error | fetchError | 列表页可见 | 未验证 |  |  |

### 日记（www.douban.com/people/<用户>/notes）

| 导出列 | 字段 id | 预期来源 | 结论 | 实际值样例 | 缺失原因 |
| --- | --- | --- | --- | --- | --- |
| 正文 / Body | bodyMarkdown | 列表页/详情页 | 未验证 |  |  |
| 发布时间 / Published At | publishedAt | 列表页/详情页 | 未验证 |  |  |
| 标签 / Tags | tags | 列表页/详情页 | 未验证 |  |  |
| 图片链接 / Image URLs | images | 列表页/详情页 | 未验证 |  |  |
| 视频链接 / Video URLs | videos | 列表页/详情页 | 未验证 |  |  |
| 关联条目 / Linked Subjects | embeddedLinks | 列表页/详情页 | 未验证 |  |  |

### 广播（www.douban.com/people/<user>/statuses）

| 导出列 | 字段 id | 预期来源 | 结论 | 实际值样例 | 缺失原因 |
| --- | --- | --- | --- | --- | --- |
| 动态类型 / Activity | activityLabel | 列表页 | 未验证 |  |  |
| 发布时间 / Published At | publishedAt | 列表页 | 未验证 |  |  |
| 广播内容 / Body | bodyMarkdown | 列表页 | 未验证 |  |  |
| 转播来源 / Repost Of | repost | 列表页 | 未验证 |  |  |
| 关联条目 / Linked Subject | subjectRef | 列表页 | 未验证 |  |  |
| 图片链接 / Image URLs | images | 列表页 | 未验证 |  |  |
| 视频链接 / Video URLs | videos | 列表页 | 未验证 |  |  |
| 内嵌链接 / Links | embeddedLinks | 列表页 | 未验证 |  |  |
| 广播ID / Broadcast ID | broadcastId | 列表页 | 未验证 |  |  |
| 可见性 / Visibility | visibility | 列表页 | 未验证 |  |  |

## 三、交付端（Notion / Obsidian / 诊断包）

| 项目 | 结论 | 证据路径 |
| --- | --- | --- |
| Notion 五库 CSV 导入后列类型正确（评分=数字、状态=单选、日期=日期） | 未验证 |  |
| Notion 各库只出现该媒体的列（书籍库里没有导演/介质） | 未验证 |  |
| 日记库属性里不含书影音列（DIARY_BANNED_FIELD_IDS 白名单） | 未验证 |  |
| 日记正文以 page content 落地，长正文不被 2000 字属性上限截断 | 未验证 |  |
| Obsidian 导入后 `.base` 引用存在、不同版本落成不同文件、文件名特殊字符不冲突 | 未验证 |  |
| 收藏状态筛选在 Notion / Obsidian 产物里同样生效 | 未验证 |  |
| 单类别导出（不是"一键备份"）交付前的收藏状态二次筛选，真实页面上也能筛对 | 未验证 |  |
| 「直接打包上次的结果」：清单 repackOnly / incomplete 与 README「本轮没有抓取」措辞符合真实存档 | 未验证 |  |
| 断点存档跨版本往返：v2.3 的 8 项任务表升级成 11 项后不丢记账、不丢 emptyConfirmed | 未验证 |  |
| 诊断包内不含 cookie / 授权头 / 未同意的日记正文 | 未验证 |  |
| 脚本猫里「更新脚本」能拿到新版本（@updateURL 指向 main） | 未验证 |  |

## 四、填表的规矩

- 「结论」只允许写 `已验证` / `部分验证` / `未验证` / `验证失败`，并附 evidence 目录里的文件路径；
- 没有证据就留 `未验证`。**不允许**为了让报告好看把合成夹具的结果写成真机结论（第 10 轮任务书明令禁止）；
- 新增字段列时先改 `src/export-pure.mjs`，再跑 `npm run docs:checklist`，本清单会自动多出待填行。

