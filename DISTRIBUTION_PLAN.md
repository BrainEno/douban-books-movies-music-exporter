# 发布计划：Grizzly / Greasemonkey 用户脚本平台

## 目标
将本脚本发布到用户脚本平台，提升影响力，让更多豆瓣用户能方便地将书影音目录导出到 Notion。

## 目标平台

| 平台 | 地址 | 优先级 | 备注 |
|------|------|--------|------|
| GreasyFork | https://greasyfork.org | 高 | 中文用户最熟悉的用户脚本平台，审核较快 |
| GitHub (本仓库) | https://github.com/BrainEno/douban-books-movies-music-exporter | 高 | 已有仓库，可作为源码托管和更新来源 |
| OpenUserJS | https://openuserjs.org | 中 | 另一个主流平台，审核宽松 |
| Grizzly | https://grizzly.connect | 低 | 较新平台，受众相对较小 |

## 发布前检查清单

- [ ] 确认 `script.js` 包含完整的 `// ==UserScript==` 元数据块（已更新名称、版本、描述）
- [ ] 确认 `@match` 规则覆盖所有目标页面（豆瓣个人主页、豆列）
- [ ] 确认无 product-import 残留代码（已清理）
- [ ] 确认语法检查通过（`node --check script.js`）
- [ ] 确认 README 与实际脚本文件名一致（`script.js`）
- [ ] 准备脚本截图（导出面板、字段预选对话框、Notion 导入效果）
- [ ] 准备中英文简要说明

## 元数据建议（GreasyFork / OpenUserJS）

- 名称：豆瓣书影音目录导出（Notion CSV 版）
- 描述：批量导出豆瓣书籍、电影、音乐目录；自动翻页并抓取详情页；导出通用表格 CSV、Notion 专用 CSV、JSON 备份；支持多语言条目（含日语）与字段预选
- 分类：书影音 / 效率工具 / 导出
- 标签：douban, notion, csv, export, books, movies, music

## 更新流程

1. 在本仓库修改 `script.js`
2. 更新 `// @version` 元数据
3. 更新 `README.md`
4. 提交并 push 到 `main` 分支
5. 在 GreasyFork / OpenUserJS 上提交新版本（或关联 GitHub 作为源）

## 预期影响

- 让更多豆瓣用户发现可将数据导出到 Notion 的工具
- 通过平台评价和反馈，持续改进选择器和字段映射
- 作为本项目的官方分发渠道，减少用户手动复制脚本的门槛

---

# Excel / Obsidian 导出支持评估

## Excel (.xlsx) 导出

### 可行性：中等

用户脚本运行在浏览器中，无原生 Node.js 环境，难以直接使用 `xlsx` 等库。可行方案：

1. **CSV 作为中间格式**：已支持导出通用表格 CSV，用户可在 Excel 中直接打开。这是最简单、无需额外依赖的方案。
2. **客户端 XLSX 生成**：引入 `SheetJS` (cdnjs) 通过 `GM_xmlhttpRequest` 加载，在浏览器端生成 `.xlsx` 并触发下载。缺点是体积较大（数百 KB），会增加脚本体积和加载时间。
3. **服务器端转换**：不适用，本脚本纯前端，无后端。

### 建议
保持现状：导出 CSV，文档中说明用户可在 Excel 中直接打开。如用户强烈需求，再考虑引入 SheetJS。

## Obsidian Markdown 导出

### 可行性：高

Obsidian 笔记基于 Markdown 文件，导出为 Markdown 格式相对简单：

1. 每个条目生成一个 Markdown 文件（或一个汇总文件），包含标题、评分、作者/创作者、标记日期、简评、封面链接等。
2. 使用 YAML frontmatter 方便 Obsidian 属性和 Dataview 插件查询。
3. 可打包为 ZIP 下载，或逐个提供复制按钮。

### 建议
作为后续扩展优先级中等的功能实现。可在字段预选中增加"Obsidian Markdown"格式选项，生成适合 Obsidian 导入的 `.md` 文件。

### 示例 Markdown 结构

```markdown
---
title: 《书名》
media_type: book
status: collect
author: 作者名
douban_rating: 8.5
my_rating: 5
marked_at: 2024-01-15
douban_url: https://book.douban.com/subject/1234567
cover: https://img3.doubanio.com/...
subject_id: 1234567
---

# 书名

作者：作者名  
豆瓣评分：8.5 | 我的评分：★★★★★  
标记日期：2024-01-15  

[豆瓣条目](https://book.douban.com/subject/1234567)

![封面](https://img3.doubanio.com/...)

## 简评

...

## 摘要

...
```

## 优先级排序

1. **高**：Grizzly / GreasyFork 发布（提升影响力）
2. **中**：Obsidian Markdown 导出（实现简单，用户价值明确）
3. **低**：Excel .xlsx 直接输出（CSV 已满足大部分需求，SheetJS 会显著增加脚本体积）
