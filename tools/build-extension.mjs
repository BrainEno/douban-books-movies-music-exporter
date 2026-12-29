// 单仓库双产物构建脚本：将同一套 src/ 核心代码打包为 Chrome / Edge Manifest V3 扩展。
// 产物：
//   - dist/extension/                             可直接用 Chrome / Edge「加载已解压的扩展程序」安装
//   - dist/douban-exporter-extension-vX.Y.Z.zip   可直接上传 Chrome Web Store / Microsoft Edge Add-ons

import esbuild from 'esbuild';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { createZip, parseZip } from '../src/zip-builder.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const SOURCE = path.join(ROOT, 'src', 'userscript-entry.js');
const EXT_SRC_DIR = path.join(ROOT, 'extension');
const DIST_DIR = path.join(ROOT, 'dist');
const OUT_DIR = path.join(DIST_DIR, 'extension');
const ICONS_DIR = path.join(OUT_DIR, 'icons');

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

/**
 * 纯 Node 生成抗锯齿圆角豆瓣绿 PNG 图标（零外部图形依赖）。
 */
function renderExtensionIconPng(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const radius = size * 0.22;
  const cx = size / 2;
  const cy = size / 2;

  for (let y = 0; y < size; y++) {
    const rowOffset = y * (size * 4 + 1);
    raw[rowOffset] = 0; // filter = None
    for (let x = 0; x < size; x++) {
      const px = x + 0.5;
      const py = y + 0.5;

      // 圆角矩形符号距离
      const dx = Math.max(Math.abs(px - cx) - (size / 2 - radius), 0);
      const dy = Math.max(Math.abs(py - cy) - (size / 2 - radius), 0);
      const dist = Math.hypot(dx, dy) - radius;

      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;

      if (dist <= 0.5) {
        const cov = Math.max(0, Math.min(1, 0.5 - dist));
        // 豆瓣绿背景 (#1b7f4b) + 轻微纵向渐变
        const t = y / Math.max(1, size - 1);
        r = Math.round(27 - t * 6);
        g = Math.round(138 - t * 24);
        b = Math.round(80 - t * 14);
        a = Math.round(255 * cov);

        // 白色极简归档盒 / 书签图标（居中清晰可辨）
        const nx = px / size;
        const ny = py / size;
        const inTopLid = nx >= 0.22 && nx <= 0.78 && ny >= 0.24 && ny <= 0.36;
        const inBoxBody = nx >= 0.26 && nx <= 0.74 && ny >= 0.41 && ny <= 0.76;
        const inSlot = nx >= 0.40 && nx <= 0.60 && ny >= 0.50 && ny <= 0.57;
        const inWhite = (inTopLid || inBoxBody) && !inSlot;
        if (inWhite) {
          r = 255;
          g = 255;
          b = 255;
        }
      }

      const off = rowOffset + 1 + x * 4;
      raw[off] = r;
      raw[off + 1] = g;
      raw[off + 2] = b;
      raw[off + 3] = a;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export function extractMatchPatterns(sourceContent) {
  const headerMatch = sourceContent.match(/\/\/ ==UserScript==[\s\S]*?\/\/ ==\/UserScript==/);
  if (!headerMatch) throw new Error('未找到 UserScript 头部，无法提取 @match 规则');
  const matches = [];
  for (const m of headerMatch[0].matchAll(/^\/\/ @match\s+(\S+)/gm)) {
    matches.push(m[1].trim());
  }
  if (!matches.length) throw new Error('UserScript 头部缺少 @match 规则');
  return matches;
}

export function buildManifestObject(pkg, matches) {
  return {
    manifest_version: 3,
    name: '豆瓣个人资料备份（书影音 / 日记 / 广播导出）',
    short_name: '豆瓣备份导出',
    version: pkg.version,
    description: '一键备份豆瓣书籍、电影、音乐、日记与广播，支持按媒介分表导出 Excel / Notion / Obsidian / Word / CSV / JSON。全程本地运行，不上传数据。',
    icons: {
      16: 'icons/icon16.png',
      48: 'icons/icon48.png',
      128: 'icons/icon128.png',
    },
    action: {
      default_title: '豆瓣个人资料备份',
      default_popup: 'popup.html',
      default_icon: {
        16: 'icons/icon16.png',
        48: 'icons/icon48.png',
        128: 'icons/icon128.png',
      },
    },
    background: {
      service_worker: 'background.js',
    },
    host_permissions: [
      'https://*.douban.com/*',
      'https://raw.githubusercontent.com/*',
      'https://cdn.jsdelivr.net/*',
    ],
    content_scripts: [
      {
        matches,
        js: ['content.js'],
        run_at: 'document_idle',
        all_frames: false,
      },
    ],
  };
}

function collectFilesRecursive(baseDir, relPrefix = '') {
  const entries = [];
  for (const entry of fs.readdirSync(baseDir, { withFileTypes: true })) {
    const full = path.join(baseDir, entry.name);
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      entries.push(...collectFilesRecursive(full, rel));
    } else {
      entries.push({ name: rel, data: new Uint8Array(fs.readFileSync(full)) });
    }
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name));
}

async function buildExtension() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8'));
  const sourceContent = fs.readFileSync(SOURCE, 'utf-8');
  const userScriptMatch = sourceContent.match(/\/\/ ==UserScript==[\s\S]*?\/\/ ==\/UserScript==\n/);
  if (!userScriptMatch) {
    console.error('错误：未找到 UserScript 头部');
    process.exit(1);
  }

  const matches = extractMatchPatterns(sourceContent);
  const bodyContent = sourceContent.slice(userScriptMatch.index + userScriptMatch[0].length);
  const tempEntry = path.join(ROOT, 'src', '.temp_ext_entry.js');
  fs.writeFileSync(tempEntry, bodyContent, 'utf-8');

  fs.mkdirSync(ICONS_DIR, { recursive: true });

  try {
    const contentOut = path.join(OUT_DIR, 'content.js');
    const result = await esbuild.build({
      entryPoints: [tempEntry],
      outfile: contentOut,
      bundle: true,
      platform: 'browser',
      format: 'iife',
      globalName: 'doubanExporterExt',
      legalComments: 'none',
      minify: false,
      sourcemap: false,
      define: {
        'process.env.NODE_ENV': '"production"',
        '__DBX_VERSION__': JSON.stringify(pkg.version),
      },
    });
    if (result.errors.length > 0) {
      for (const err of result.errors) console.error(err.text);
      process.exit(1);
    }

    // 打包 Service Worker（使 background.js 共享 src/text-encoding.mjs 的字节级防乱码解码器）
    const bgResult = await esbuild.build({
      entryPoints: [path.join(EXT_SRC_DIR, 'background.js')],
      outfile: path.join(OUT_DIR, 'background.js'),
      bundle: true,
      platform: 'browser',
      format: 'iife',
      legalComments: 'none',
      minify: false,
      sourcemap: false,
    });
    if (bgResult.errors.length > 0) {
      for (const err of bgResult.errors) console.error(err.text);
      process.exit(1);
    }

    // 打包 Popup 脚本（共享 src/extension-popup-logic.mjs 并在构建时注入版本号）
    const popupResult = await esbuild.build({
      entryPoints: [path.join(EXT_SRC_DIR, 'popup.js')],
      outfile: path.join(OUT_DIR, 'popup.js'),
      bundle: true,
      platform: 'browser',
      format: 'iife',
      legalComments: 'none',
      minify: false,
      sourcemap: false,
      define: {
        '__DBX_VERSION__': JSON.stringify(pkg.version),
      },
    });
    if (popupResult.errors.length > 0) {
      for (const err of popupResult.errors) console.error(err.text);
      process.exit(1);
    }

    // 注入当前版本号并输出 popup.html（彻底消除硬编码旧版本号）
    const popupHtmlRaw = fs.readFileSync(path.join(EXT_SRC_DIR, 'popup.html'), 'utf-8');
    const popupHtmlOut = popupHtmlRaw.replace(/\{\{EXT_VERSION\}\}/g, `v${pkg.version}`);
    fs.writeFileSync(path.join(OUT_DIR, 'popup.html'), popupHtmlOut, 'utf-8');

    // 生成 PNG 图标
    for (const size of [16, 48, 128]) {
      fs.writeFileSync(path.join(ICONS_DIR, `icon${size}.png`), renderExtensionIconPng(size));
    }

    // 写入 manifest.json
    const manifest = buildManifestObject(pkg, matches);
    fs.writeFileSync(path.join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf-8');

    // 打包成可直接提交 Chrome Web Store / Edge Add-ons 的 zip
    const zipEntries = collectFilesRecursive(OUT_DIR);
    const zipBytes = createZip(zipEntries);
    const parsed = parseZip(zipBytes);
    if (parsed.errors && parsed.errors.length > 0) {
      throw new Error('扩展 zip 自检失败: ' + parsed.errors.join('; '));
    }

    const zipName = `douban-exporter-extension-v${pkg.version}.zip`;
    const zipPath = path.join(DIST_DIR, zipName);
    fs.writeFileSync(zipPath, Buffer.from(zipBytes));

    console.log(`扩展构建完成: ${path.relative(ROOT, OUT_DIR)}`);
    console.log(`发布压缩包: ${path.relative(ROOT, zipPath)} (${(zipBytes.length / 1024).toFixed(2)} KB, ${parsed.entries.length} 个文件)`);
    console.log(`已同步 ${matches.length} 条 @match 规则，支持 Chrome / Edge Manifest V3`);
  } finally {
    try { fs.unlinkSync(tempEntry); } catch {}
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (isMain) {
  buildExtension().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
