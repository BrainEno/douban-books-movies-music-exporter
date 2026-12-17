<!-- 本文件由 `npm run docs:notion` 从 src/notion-schema.mjs 生成，请勿手改。 -->

# Notion 数据库迁移计划（按媒体分库）

幂等键：同一条豆瓣条目以 `条目ID`（广播用 `广播ID`）唯一，重复导入只更新不新建。
保护项：`我的评分`、`我的简评` 由用户在 Notion 侧改动时不覆盖（导出值仅在为空时写入）。

## 豆瓣书籍

- 唯一键：subjectId → 条目ID
- 展示列（18）：标题、阅读状态、作者、豆瓣评分、我的评分、出版社、出版日期、出版年份、ISBN、原作名、装帧、页数、丛书、内容简介、封面、豆瓣链接、我的简评、标记日期
- 默认隐藏的技术列：条目ID、抓取状态、抓取错误、编码状态、原始信息、导出时间
- 计划中（解析器当前拿不到，**不会用占位值糊上**）：评分人数
- 视图：全部书籍(table)、封面墙(gallery)、想读(table)、在读(table)、同步排错（技术）(table)

## 豆瓣影视

- 唯一键：subjectId → 条目ID
- 展示列（18）：标题、观看状态、导演、编剧、主演、豆瓣评分、我的评分、上映日期、年份、制片国家/地区、类型、语言、IMDb、内容简介、海报、豆瓣链接、我的简评、标记日期
- 默认隐藏的技术列：条目ID、抓取状态、抓取错误、编码状态、原始信息、导出时间
- 计划中（解析器当前拿不到，**不会用占位值糊上**）：获奖记录
- 视图：全部影视(table)、海报墙(gallery)、想看(table)、在看(table)、同步排错（技术）(table)

## 豆瓣音乐

- 唯一键：subjectId → 条目ID
- 展示列（18）：专辑名称、收听状态、艺术家/表演者、豆瓣评分、我的评分、唱片厂牌、发行日期、发行年份、唱片国家/地区、流派、介质、唱片数、条形码、专辑简介、封面、豆瓣链接、我的简评、标记日期
- 默认隐藏的技术列：条目ID、抓取状态、抓取错误、编码状态、原始信息、导出时间
- 计划中（解析器当前拿不到，**不会用占位值糊上**）：曲目列表
- 视图：全部音乐(table)、封面墙(gallery)、想听(table)、在听(table)、同步排错（技术）(table)

## 豆瓣日记

- 唯一键：subjectId → 条目ID
- 展示列（8）：标题、正文、发布时间、豆瓣原文链接、标签、图片链接、视频链接、关联条目
- 默认隐藏的技术列：条目ID、抓取状态、抓取错误、编码状态、原始信息、导出时间
- 黑名单已剔除：24 个媒体专属字段不出现在日记库
- 正文以页面内容块写入（Notion 页面属性有长度上限，长日记会被静默截断）
- 视图：全部日记(table)、按标签(table)、同步排错（技术）(table)

## 豆瓣广播

- 唯一键：broadcastId → 广播ID
- 展示列（10）：动态类型、广播时间、内容、转播来源、关联条目、图片链接、视频链接、内嵌链接、可见范围、广播链接
- 默认隐藏的技术列：条目ID、抓取状态、抓取错误、编码状态、原始信息、广播ID、导出时间
- 视图：全部广播(table)、带关联条目的(table)、同步排错（技术）(table)

## 落地顺序（本轮只声明口径，不改抓取行为）

### 豆瓣书籍

| 列名 | 取数字段 | 必填 | 类型 |
| --- | --- | --- | --- |
| 标题 | title | ✓ | 文本 |
| 阅读状态 | status | ✓ | 文本 |
| 作者 | creators |  | 文本 |
| 豆瓣评分 | doubanRating |  | number |
| 我的评分 | myRating |  | number |
| 出版社 | publisherOrStudio |  | 文本 |
| 出版日期 | dateText |  | 文本 |
| 出版年份 | year |  | number |
| ISBN | identifier |  | 文本 |
| 原作名 | originalTitle |  | 文本 |
| 装帧 | binding |  | 文本 |
| 页数 | pages |  | 文本 |
| 丛书 | series |  | 文本 |
| 内容简介 | summary |  | 文本 |
| 封面 | cover |  | url |
| 豆瓣链接 | link | ✓ | url |
| 我的简评 | comment |  | 文本 |
| 标记日期 | markedAt |  | date |
| 评分人数 | ratingCount |  | 待解析器支持 |

### 豆瓣影视

| 列名 | 取数字段 | 必填 | 类型 |
| --- | --- | --- | --- |
| 标题 | title | ✓ | 文本 |
| 观看状态 | status | ✓ | 文本 |
| 导演 | director |  | 文本 |
| 编剧 | writers |  | 文本 |
| 主演 | casts |  | 文本 |
| 豆瓣评分 | doubanRating |  | number |
| 我的评分 | myRating |  | number |
| 上映日期 | dateText |  | 文本 |
| 年份 | year |  | number |
| 制片国家/地区 | countryOrRegion |  | 文本 |
| 类型 | genre |  | 文本 |
| 语言 | language |  | 文本 |
| IMDb | imdb |  | 文本 |
| 内容简介 | summary |  | 文本 |
| 海报 | cover |  | url |
| 豆瓣链接 | link | ✓ | url |
| 我的简评 | comment |  | 文本 |
| 标记日期 | markedAt |  | date |
| 获奖记录 | awards |  | 待解析器支持 |

### 豆瓣音乐

| 列名 | 取数字段 | 必填 | 类型 |
| --- | --- | --- | --- |
| 专辑名称 | title | ✓ | 文本 |
| 收听状态 | status | ✓ | 文本 |
| 艺术家/表演者 | creators |  | 文本 |
| 豆瓣评分 | doubanRating |  | number |
| 我的评分 | myRating |  | number |
| 唱片厂牌 | publisherOrStudio |  | 文本 |
| 发行日期 | dateText |  | 文本 |
| 发行年份 | year |  | number |
| 唱片国家/地区 | countryOrRegion |  | 文本 |
| 流派 | genre |  | 文本 |
| 介质 | medium |  | 文本 |
| 唱片数 | discCount |  | 文本 |
| 条形码 | identifier |  | 文本 |
| 曲目列表 | tracklist |  | 待解析器支持 |
| 专辑简介 | summary |  | 文本 |
| 封面 | cover |  | url |
| 豆瓣链接 | link | ✓ | url |
| 我的简评 | comment |  | 文本 |
| 标记日期 | markedAt |  | date |

### 豆瓣日记

| 列名 | 取数字段 | 必填 | 类型 |
| --- | --- | --- | --- |
| 标题 | title | ✓ | 文本 |
| 正文 | bodyMarkdown | ✓ | 页面内容 |
| 发布时间 | publishedAt | ✓ | date |
| 豆瓣原文链接 | link | ✓ | url |
| 标签 | tags |  | 文本 |
| 图片链接 | images |  | 文本 |
| 视频链接 | videos |  | 文本 |
| 关联条目 | embeddedLinks |  | 文本 |

### 豆瓣广播

| 列名 | 取数字段 | 必填 | 类型 |
| --- | --- | --- | --- |
| 动态类型 | activityLabel | ✓ | 文本 |
| 广播时间 | publishedAt | ✓ | date |
| 内容 | bodyMarkdown |  | 页面内容 |
| 转播来源 | repost |  | 文本 |
| 关联条目 | subjectRef |  | 文本 |
| 图片链接 | images |  | 文本 |
| 视频链接 | videos |  | 文本 |
| 内嵌链接 | embeddedLinks |  | 文本 |
| 可见范围 | visibility |  | 文本 |
| 广播链接 | link | ✓ | url |
