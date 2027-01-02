// ==UserScript==
// @name         豆瓣个人资料备份（一键全量导出 CSV / Notion / Obsidian / Excel / Word）
// @namespace    https://github.com/BrainEno/douban-books-movies-music-exporter
// @version      2.11.1
// @description  一键备份豆瓣的书籍、电影、音乐、日记与广播：自动翻页、详情页补抓、断点续抓，打包成单个 zip（内含 MANIFEST.json 清单）；也可按类别导出 CSV / Notion CSV / Excel XLSX / Word DOCX / Obsidian Markdown / JSON。全程本地运行，不上传数据。
// @author       BrainEno
// @license      MIT
// @icon         https://www.douban.com/favicon.ico
// @tag          douban
// @tag          backup
// @tag          export
// @tag          notion
// @tag          obsidian
// @homepageURL  https://github.com/BrainEno/douban-books-movies-music-exporter
// @supportURL   https://github.com/BrainEno/douban-books-movies-music-exporter/issues
// 更新通道（REPORT.md §9 第 4 条）：没有 @updateURL 时，脚本猫/Tampermonkey 只会停在
// 安装那一刻的版本 —— 用户永远收不到修复，README 里的新版本特性也就成了空话。
// 这里指向仓库 main 分支的 raw 产物：URL 不随版本变化，脚本管理器拉回来后靠
// @version（由 build.mjs 与 package.json 强制对齐）判断是否真的有新版。
// 注：安装链接需要 .user.js 后缀才会被脚本猫识别（见 README「安装」一节），
// 但**更新检查**走的是已安装脚本记录的这条 URL，不受该限制影响。
//
// 第 12 轮 T1 改成「两截式」通道（ScriptCat 官方文档：只设 updateURL 而不设 downloadURL
// 时更新源会被整个忽略，所以两条必须成对出现）：
// updateURL 指向 script.meta.js —— **只有头部块**的几百字节产物（build.mjs 生成），
// 管理器每 24h 拉一次也几乎不花流量，靠其中的 version 字段判断有没有新版；
// downloadURL 指向 script.user.js —— 确认有新版之后才下载全文。
// 域名用 raw.githubusercontent.com 而不是 github.com/…/raw/：后者每次要多一次 302，
// 而更新检查在弱网环境下本来就容易失败，少一跳就少一次失败机会。
// （写这段说明时注意：本仓库的构建脚本按 "// 空格 @指令 值" 的行式解析头部，
//  注释里不要出现那种缩进形式，否则会被当成真指令 —— 已由正则收紧为只认单空格。）
// @downloadURL  https://raw.githubusercontent.com/BrainEno/douban-books-movies-music-exporter/main/script.user.js
// @updateURL    https://raw.githubusercontent.com/BrainEno/douban-books-movies-music-exporter/main/script.meta.js
// @noframes
// @match        https://www.douban.com/people/*
// @match        https://www.douban.com/doulist/*
// @match        https://www.douban.com/note/*
// @match        https://www.douban.com/people/*/notes*
// @match        https://book.douban.com/people/*/collect*
// @match        https://book.douban.com/people/*/wish*
// @match        https://book.douban.com/people/*/do*
// @match        https://movie.douban.com/people/*/collect*
// @match        https://movie.douban.com/people/*/wish*
// @match        https://movie.douban.com/people/*/do*
// @match        https://music.douban.com/people/*/collect*
// @match        https://music.douban.com/people/*/wish*
// @match        https://music.douban.com/people/*/do*
// @match        https://book.douban.com/mine*
// @match        https://movie.douban.com/mine*
// @match        https://music.douban.com/mine*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      douban.com
// @connect      book.douban.com
// @connect      movie.douban.com
// @connect      music.douban.com
// @connect      www.douban.com
// 面板里「检查更新」要跨域拉自己仓库的头部产物，不加这两条 @connect 的话
// GM_xmlhttpRequest 会被管理器直接拒绝（第 12 轮 T2）。
// @connect      raw.githubusercontent.com
// @connect      cdn.jsdelivr.net
// @connect      github.com
// ==/UserScript==

// 这份产物只有 UserScript 头部，供脚本管理器做更新检查；
// 它不是安装入口（不含代码），要装脚本请用 script.user.js。
