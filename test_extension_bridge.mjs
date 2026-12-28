import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  EXT_FETCH_MESSAGE_TYPE,
  isExtensionRuntime,
  getExtensionVersion,
  sendExtensionFetch,
  isAllowedExtensionFetchUrl,
} from './src/platform-bridge.mjs';
import { extractMatchPatterns, buildManifestObject } from './tools/build-extension.mjs';
import { parseZip } from './src/zip-builder.mjs';

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  ✗ ${name}: ${err.message}`);
  }
}

console.log('\n===== Chrome / Edge MV3 扩展桥接与打包测试 =====');

await test('isExtensionRuntime 正确区分油猴环境与扩展环境', () => {
  assert.equal(isExtensionRuntime({}), false);
  assert.equal(isExtensionRuntime({ chrome: {} }), false);
  assert.equal(isExtensionRuntime({ chrome: { runtime: { id: '' } } }), false);
  assert.equal(
    isExtensionRuntime({ chrome: { runtime: { id: 'abcdefg', sendMessage: () => {} } } }),
    true
  );
});

await test('getExtensionVersion 读取 manifest.version 并在非扩展环境回退 fallback', () => {
  assert.equal(getExtensionVersion('2.9.0', {}), '2.9.0');
  const mockEnv = {
    chrome: {
      runtime: {
        id: 'ext-1',
        sendMessage: () => {},
        getManifest: () => ({ version: '2.9.9' }),
      },
    },
  };
  assert.equal(getExtensionVersion('2.9.0', mockEnv), '2.9.9');
});

await test('sendExtensionFetch 成功回传 HTML 与状态码', async () => {
  let sentPayload = null;
  const mockEnv = {
    chrome: {
      runtime: {
        id: 'ext-1',
        lastError: null,
        sendMessage(payload, cb) {
          sentPayload = payload;
          cb({ ok: true, status: 200, text: '<html>豆瓣</html>', retryAfter: '', finalUrl: payload.url });
        },
      },
    },
  };
  const res = await sendExtensionFetch({ url: 'https://book.douban.com/subject/123/', timeoutMs: 12000 }, mockEnv);
  assert.equal(sentPayload.type, EXT_FETCH_MESSAGE_TYPE);
  assert.equal(sentPayload.anonymous, false);
  assert.equal(res.status, 200);
  assert.equal(res.text, '<html>豆瓣</html>');
});

await test('sendExtensionFetch 遇到 HTTP 429 与 Retry-After 透传标准错误格式', async () => {
  const mockEnv = {
    chrome: {
      runtime: {
        id: 'ext-1',
        lastError: null,
        sendMessage(_payload, cb) {
          cb({ ok: false, status: 429, retryAfter: '15', error: 'HTTP 429' });
        },
      },
    },
  };
  await assert.rejects(
    () => sendExtensionFetch({ url: 'https://movie.douban.com/subject/999/' }, mockEnv),
    (err) => err && /HTTP 429 retry-after:15/.test(err.message) && err.httpStatus === 429
  );
});

await test('sendExtensionFetch 遇到超时与 runtime.lastError 正确拒绝', async () => {
  const timeoutEnv = {
    chrome: {
      runtime: {
        id: 'ext-1',
        sendMessage(_p, cb) { cb({ ok: false, timeout: true }); },
      },
    },
  };
  await assert.rejects(() => sendExtensionFetch({ url: 'https://www.douban.com/' }, timeoutEnv), /timeout/);

  const lastErrEnv = {
    chrome: {
      runtime: {
        id: 'ext-1',
        lastError: { message: 'Receiving end does not exist.' },
        sendMessage(_p, cb) { cb(undefined); },
      },
    },
  };
  await assert.rejects(() => sendExtensionFetch({ url: 'https://www.douban.com/' }, lastErrEnv), /Receiving end/);
});

await test('isAllowedExtensionFetchUrl 严格限制域名白名单（拒绝非 https 与未知域）', () => {
  assert.equal(isAllowedExtensionFetchUrl('https://book.douban.com/people/test/collect'), true);
  assert.equal(isAllowedExtensionFetchUrl('https://www.douban.com/people/test/'), true);
  assert.equal(isAllowedExtensionFetchUrl('https://raw.githubusercontent.com/BrainEno/x/main/script.meta.js'), true);
  assert.equal(isAllowedExtensionFetchUrl('http://book.douban.com/people/test/collect'), false);
  assert.equal(isAllowedExtensionFetchUrl('https://evil-douban.com/steal'), false);
  assert.equal(isAllowedExtensionFetchUrl('file:///etc/passwd'), false);
});

await test('buildManifestObject 生成合规 MV3 manifest 且与 @match / package.json 对齐', () => {
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf-8'));
  const entry = fs.readFileSync('src/userscript-entry.js', 'utf-8');
  const matches = extractMatchPatterns(entry);
  const manifest = buildManifestObject(pkg, matches);
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.version, pkg.version);
  assert.ok(manifest.description.length <= 132, `Chrome Web Store 限制 description <= 132 字符，实际 ${manifest.description.length}`);
  assert.deepEqual(manifest.content_scripts[0].matches, matches);
  assert.ok(matches.some((m) => m.includes('/do*')), '应包含 /do 列表页匹配规则');
});

await test('已构建的 dist/extension 产物与 zip 包完整有效（如已执行 build:ext）', () => {
  const outDir = path.resolve('dist/extension');
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf-8'));
  const zipPath = path.resolve(`dist/douban-exporter-extension-v${pkg.version}.zip`);
  if (!fs.existsSync(outDir)) return;
  for (const rel of ['manifest.json', 'background.js', 'content.js', 'popup.html', 'popup.js', 'icons/icon16.png', 'icons/icon48.png', 'icons/icon128.png']) {
    assert.ok(fs.existsSync(path.join(outDir, rel)), `缺少扩展文件: ${rel}`);
  }
  const icon128 = fs.readFileSync(path.join(outDir, 'icons/icon128.png'));
  assert.equal(icon128[0], 0x89);
  assert.equal(icon128[1], 0x50);
  if (fs.existsSync(zipPath)) {
    const parsed = parseZip(new Uint8Array(fs.readFileSync(zipPath)));
    assert.equal((parsed.errors || []).length, 0, `扩展 zip 校验失败: ${(parsed.errors || []).join(', ')}`);
    assert.ok(parsed.entries.some((e) => e.name === 'manifest.json'));
    assert.ok(parsed.entries.some((e) => e.name === 'content.js'));
  }
});

console.log(`\n===== 扩展桥接测试结果: ${passed} 通过, ${failed} 失败 =====\n`);
if (failed > 0) process.exit(1);
