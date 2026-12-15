// 断点存档（src/state.mjs）单元测试 —— 阶段 1 修复 P0-6 的回归防线
//
// 设计要点：本文件**不启动浏览器、不加载 script.js**，而是把一个"可注入的 storage 适配器"
// 交给生产模块，直接用真实的 QuotaExceededError 语义（按载荷大小拒绝）驱动它。
// 这与 test_e2e.mjs 的场景 6 是互补关系：
//   - 本文件锁住存档层的纯逻辑（降级阶梯、节流、永不抛错的契约）；
//   - test_e2e.mjs 锁住"生产调用链真的用上了这套存档层"（而不是又写了一份）。

import assert from 'node:assert/strict';

import {
  STORAGE_PREFIX,
  getStorageKey,
  createNewState,
  validatePersistedState,
  readState,
  slimItem,
  toPersistedState,
  isQuotaError,
  persistState,
  removeState,
  listStateKeys,
  enumerateStorageKeys,
  getPreferenceKey,
  createCheckpointPolicy,
  createSerializedTask,
  stateMediaLabel,
  CHECKPOINT_ITEM_INTERVAL,
  CHECKPOINT_TIME_INTERVAL_MS,
  LITE_EXCLUDED_FIELDS,
  MINIMAL_FIELDS,
  FLOW_PAGE_KEEP,
  BROADCAST_BODY_KEEP,
  toPersistedBackup,
} from './src/state.mjs';
import { mergeItemsIntoState } from './src/export-pure.mjs';

// ============================================================
// 测试运行器
// ============================================================

const results = [];

async function test(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name}`);
  } catch (error) {
    results.push({ name, ok: false, error });
    console.log(`  ✗ ${name}: ${error.message}`);
  }
}

// ============================================================
// 测试用 storage 适配器
// ============================================================

function quotaError() {
  const err = new Error('The quota has been exceeded.');
  err.name = 'QuotaExceededError';
  return err;
}

/**
 * 容量受限的 localStorage 替身。
 * @param {number} capacity 每个键值的字节上限
 * @param {object} [opts]   { throwOnRead, throwOnRemove, alwaysThrow }
 */
function makeStorage(capacity = Infinity, opts = {}) {
  const store = new Map();
  const log = [];
  return {
    store,
    log,
    get length() {
      return store.size;
    },
    key(i) {
      return [...store.keys()][i] ?? null;
    },
    keys() {
      return [...store.keys()];
    },
    getItem(key) {
      if (opts.throwOnRead) throw new Error('SecurityError: storage disabled');
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      log.push({ key, bytes: String(value).length });
      if (opts.alwaysThrow) throw quotaError();
      if (String(value).length > capacity) throw quotaError();
      store.set(key, String(value));
    },
    removeItem(key) {
      if (opts.throwOnRemove) throw new Error('remove not allowed');
      store.delete(key);
    },
  };
}

function sampleState(overrides = {}) {
  return {
    runId: 'run-1',
    sourceId: 'test',
    media: 'book',
    mode: 'collect',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    visitedStarts: [0],
    items: [
      {
        media: 'book',
        mediaType: 'book',
        subjectId: '100001',
        title: '三体',
        link: 'https://book.douban.com/subject/100001/',
        status: '在读',
        markedAt: '2023-01-01',
        myRating: '9',
        fetchStatus: 'completed',
        fetchError: '',
        // 体积最大的两个字段：模拟真实详情页抓取结果
        rawInfo: { 作者: '刘慈欣', 出版社: '重庆出版社', filler: 'x'.repeat(600) },
        bodyMarkdown: 'y'.repeat(600),
        bodyText: 'z'.repeat(600),
        intro: 'w'.repeat(200),
      },
    ],
    ...overrides,
  };
}

// ============================================================
// A. 键名与状态形状
// ============================================================

console.log('\n--- A. 键名与状态形状 ---');

await test('A.1 存储键格式与历史版本一致（不能让老用户的断点存档失效）', () => {
  assert.equal(getStorageKey('test', 'book', 'collect'), `${STORAGE_PREFIX}:test:book:collect`);
  assert.equal(STORAGE_PREFIX, 'douban_media_export_state');
});

await test('A.2 createNewState 含 items/visitedStarts/persistLevel 等必备字段', () => {
  const state = createNewState('u', 'note', 'note', () => Date.parse('2026-05-05T00:00:00Z'));
  assert.equal(state.sourceId, 'u');
  assert.equal(state.media, 'note');
  assert.equal(state.mode, 'note');
  assert.deepEqual(state.items, []);
  assert.deepEqual(state.visitedStarts, []);
  assert.equal(state.persistLevel, 'full');
  assert.ok(state.runId.startsWith('1777'), `runId 应基于注入时钟：${state.runId}`);
  assert.ok(!Number.isNaN(Date.parse(state.createdAt)));
});

await test('A.3 validatePersistedState 拒绝缺字段/类型错误的存档', () => {
  assert.equal(validatePersistedState(null).valid, false);
  assert.equal(validatePersistedState(null).reason, 'empty');
  assert.equal(validatePersistedState([]).valid, false);
  assert.equal(validatePersistedState({ items: 'x' }).reason, 'items-not-array');
  assert.equal(
    validatePersistedState({ items: [], sourceId: 'a', media: 'book', mode: 'collect' }).reason,
    'visitedStarts-not-array',
  );
  assert.equal(
    validatePersistedState({ items: [], visitedStarts: [], media: 'book', mode: 'collect' }).reason,
    'missing-identity',
  );
  assert.equal(
    validatePersistedState({
      items: [],
      visitedStarts: [],
      sourceId: 'a',
      media: 'book',
      mode: 'collect',
    }).valid,
    true,
  );
});

// ============================================================
// B. 读取
// ============================================================

console.log('\n--- B. 读取存档 ---');

await test('B.1 无存档时返回 null 且不报错', () => {
  const storage = makeStorage();
  assert.equal(readState(storage, getStorageKey('nobody', 'book', 'collect')), null);
});

await test('B.2 JSON 损坏时返回 null 并回调原因（旧实现是 throw，会让脚本一进页面就崩）', () => {
  const storage = makeStorage();
  const key = getStorageKey('test', 'book', 'collect');
  storage.setItem(key, '{"items": [ 坏的 JSON');
  let reason = null;
  const out = readState(storage, key, { onCorrupted: (info) => (reason = info.reason) });
  assert.equal(out, null);
  assert.equal(reason, 'json-parse-failed');
});

await test('B.3 storage.getItem 抛错（无痕模式/策略禁用）也不冒泡', () => {
  const storage = makeStorage(Infinity, { throwOnRead: true });
  let reason = null;
  const out = readState(storage, 'whatever', { onCorrupted: (info) => (reason = info.reason) });
  assert.equal(out, null);
  assert.equal(reason, 'read-failed');
});

await test('B.4 历史存档（日记条目只有 mediaType）读回来时被补齐 media 真源', () => {
  const storage = makeStorage();
  const key = getStorageKey('test', 'note', 'note');
  storage.setItem(
    key,
    JSON.stringify({
      runId: 'r',
      sourceId: 'test',
      media: 'note',
      mode: 'note',
      visitedStarts: [0],
      items: [{ mediaType: 'note', subjectId: '2001', title: '旧存档', fetchStatus: 'completed' }],
    }),
  );
  const state = readState(storage, key);
  assert.equal(state.items[0].media, 'note', 'P0-2：读回的旧条目必须补上 media');
  assert.equal(state.items[0].mediaType, 'note');
  assert.equal(state.persistLevel, 'full', '旧存档没有档位字段时按 full 处理');
});

// ============================================================
// C. 载荷压缩（降级阶梯）
// ============================================================

console.log('\n--- C. 载荷压缩 ---');

await test('C.1 slimItem full 档原样返回', () => {
  const item = sampleState().items[0];
  assert.equal(slimItem(item, 'full'), item);
});

await test('C.2 lite 档剥离大字段并标记档位', () => {
  const out = slimItem(sampleState().items[0], 'lite');
  LITE_EXCLUDED_FIELDS.forEach((field) => {
    assert.ok(!(field in out), `lite 档应剥离 ${field}`);
  });
  assert.equal(out.persistLevel, 'lite');
  assert.equal(out.title, '三体', '标题等关键字段必须保留');
  assert.equal(out.subjectId, '100001');
});

await test('C.3 minimal 档只保留索引字段，且保留去重必需的 subjectId/fetchStatus', () => {
  const out = slimItem(sampleState().items[0], 'minimal');
  Object.keys(out).forEach((field) => {
    assert.ok(MINIMAL_FIELDS.includes(field), `minimal 档不应包含 ${field}`);
  });
  assert.equal(out.subjectId, '100001');
  assert.equal(out.fetchStatus, 'completed');
  assert.equal(out.persistLevel, 'minimal');
});

await test('C.4 toPersistedState 不改动传入的内存 state（导出仍需要完整数据）', () => {
  const state = sampleState();
  const payload = toPersistedState(state, 'lite');
  assert.ok(state.items[0].rawInfo, '内存里的 rawInfo 不能被删掉');
  assert.ok(payload.items[0].rawInfo === undefined, '落盘载荷应没有 rawInfo');
  assert.deepEqual(payload.visitedStarts, state.visitedStarts);
  assert.notEqual(payload.visitedStarts, state.visitedStarts, 'visitedStarts 应是拷贝，避免共享引用');
});

await test('C.5 isQuotaError 覆盖各浏览器的错误形态', () => {
  assert.equal(isQuotaError(quotaError()), true);
  const firefox = new Error('Storage is full.');
  firefox.name = 'NS_ERROR_DOM_QUOTA_REACHED';
  assert.equal(isQuotaError(firefox), true);
  assert.equal(isQuotaError(new Error('the quota was exceeded')), true);
  assert.equal(isQuotaError(new Error('Permission denied')), false);
  assert.equal(isQuotaError(undefined), false);
});

// ============================================================
// D. 写入（核心契约：永不抛错）
// ============================================================

console.log('\n--- D. 写入契约 ---');

await test('D.1 容量充足时按 full 档写入成功', () => {
  const storage = makeStorage();
  const state = sampleState();
  const result = persistState(storage, getStorageKey('test', 'book', 'collect'), state);
  assert.equal(result.ok, true);
  assert.equal(result.level, 'full');
  assert.equal(state.persistLevel, 'full');
  assert.ok(result.bytes > 0);
});

await test('D.2 载荷超限 → 自动降到 lite 档并保存成功（P0-6 的关键行为）', () => {
  const fullBytes = JSON.stringify(toPersistedState(sampleState(), 'full')).length;
  const liteBytes = JSON.stringify(toPersistedState(sampleState(), 'lite')).length;
  assert.ok(fullBytes > liteBytes, '前置：full 载荷应比 lite 大');
  const capacity = Math.floor((fullBytes + liteBytes) / 2);
  const storage = makeStorage(capacity);
  const state = sampleState();
  const result = persistState(storage, 'k', state);
  assert.equal(result.ok, true, '应降级写入成功');
  assert.equal(result.level, 'lite');
  assert.equal(state.persistLevel, 'lite');
  assert.equal(result.attempts.length, 2, '应有 full 失败 + lite 成功两次尝试');
  assert.equal(result.attempts[0].level, 'full');
  assert.equal(result.attempts[0].quota, true, '应识别为配额错误');
  const stored = JSON.parse(storage.getItem('k'));
  assert.equal(stored.items[0].rawInfo, undefined);
  assert.equal(stored.items[0].title, '三体');
});

await test('D.3 lite 也放不下 → 继续降到 minimal，至少保住续抓索引', () => {
  const liteBytes = JSON.stringify(toPersistedState(sampleState(), 'lite')).length;
  const minimalBytes = JSON.stringify(toPersistedState(sampleState(), 'minimal')).length;
  const capacity = Math.floor((liteBytes + minimalBytes) / 2);
  const storage = makeStorage(capacity);
  const state = sampleState();
  const result = persistState(storage, 'k', state);
  assert.equal(result.level, 'minimal');
  const stored = JSON.parse(storage.getItem('k'));
  assert.equal(stored.items.length, 1, 'minimal 档仍要留下条目，否则刷新等于白抓');
  assert.equal(stored.items[0].subjectId, '100001');
});

await test('D.4 存储完全写不进 → 返回 ok:false，绝不抛错（旧实现 throw 掉整次导出）', () => {
  const storage = makeStorage(Infinity, { alwaysThrow: true });
  const state = sampleState();
  let messages = [];
  const result = persistState(storage, 'k', state, {
    logger: (kind, detail) => messages.push([kind, detail]),
  });
  assert.equal(result.ok, false);
  assert.equal(result.level, null);
  assert.equal(result.quota, true);
  assert.equal(result.attempts.length, 3, 'full/lite/minimal 三档都试过');
  assert.ok(messages.some(([kind]) => kind === 'persist-failed'), '应通知调用方');
  assert.equal(state.items[0].rawInfo !== undefined, true, '内存数据不受影响');
});

await test('D.5 非配额类异常也不冒泡（无痕模式 / 禁用存储）', () => {
  const storage = {
    getItem: () => null,
    setItem() {
      throw new Error('SecurityError: The operation is insecure.');
    },
    removeItem() {},
  };
  const result = persistState(storage, 'k', sampleState());
  assert.equal(result.ok, false);
});

await test('D.6 可自定义档位顺序（留给后续迁移 IndexedDB 时复用）', () => {
  const storage = makeStorage(1); // 什么都写不进去
  const result = persistState(storage, 'k', sampleState(), { levels: ['minimal'] });
  assert.equal(result.attempts.length, 1);
  assert.equal(result.ok, false);
});

await test('D.7 removeState 抛错被吞掉并回调', () => {
  const storage = makeStorage(Infinity, { throwOnRemove: true });
  let logged = null;
  const result = removeState(storage, 'k', { logger: (kind, detail) => (logged = [kind, detail]) });
  assert.equal(result.ok, false);
  assert.equal(logged[0], 'clear-failed');
  assert.equal(removeState(makeStorage(), 'k').ok, true);
});

await test('D.8 listStateKeys 只列出本脚本的存档', () => {
  const storage = makeStorage();
  storage.setItem(getStorageKey('a', 'book', 'collect'), '{}');
  storage.setItem(getPreferenceKey('panel-collapsed'), '1');
  storage.setItem('unrelated:key', 'x');
  // 历史遗留：旧版把面板折叠状态写进了 state 前缀，于是 listStateKeys 把它当成
  // 一份"未完成的导出任务"（面板会误报未完成任务数量）。现在必须被过滤掉。
  storage.setItem(`${STORAGE_PREFIX}:panel-collapsed`, '1');
  const keys = listStateKeys(storage);
  assert.deepEqual(keys, [getStorageKey('a', 'book', 'collect')], JSON.stringify(keys));
  assert.ok(keys.every((k) => k.startsWith(`${STORAGE_PREFIX}:`)));
  // I.8 真实 localStorage 的形状：只有 length + key(i)，**没有 keys()**
  const asRealLocalStorage = {
    store: new Map([
      ['douban_media_export_state:u:book:collect', '{}'],
      ['douban_media_export_pref:formats', '{}'],
      ['unrelated:key', '1'],
    ]),
    getItem(k) {
      return this.store.has(k) ? this.store.get(k) : null;
    },
    key(i) {
      return [...this.store.keys()][i] ?? null;
    },
    get length() {
      return this.store.size;
    },
  };
  assert.deepEqual(listStateKeys(asRealLocalStorage), ['douban_media_export_state:u:book:collect'], '真实 localStorage 没有 keys()，必须退到 length + key(i) 枚举');
  assert.deepEqual(enumerateStorageKeys(asRealLocalStorage).length, 3);
  assert.deepEqual(enumerateStorageKeys({ getItem() {} }), [], '既没有 keys() 也没有 length 时退化为空数组');
});

// ============================================================
// E. checkpoint 节流
// ============================================================

console.log('\n--- E. checkpoint 节流 ---');

await test('E.1 第一条一定写（保证"刷新即有进度"）', () => {
  const policy = createCheckpointPolicy({ now: () => 0 });
  assert.equal(policy.shouldWrite(1), true);
});

await test('E.2 未达条数阈值且未到时间间隔时不写（把 O(n²) 压成 O(n/20)）', () => {
  let clock = 0;
  const policy = createCheckpointPolicy({ itemInterval: 3, timeIntervalMs: 5000, now: () => clock });
  policy.markWritten(1);
  clock = 1000;
  assert.equal(policy.shouldWrite(2), false, '第 2 条：距上次 1 条，未到阈值');
  clock = 6000;
  assert.equal(policy.shouldWrite(2), true, '超过时间间隔应放行');
  policy.markWritten(2);
  clock = 6100;
  assert.equal(policy.shouldWrite(4), false, '第 4 条：仍差 2 条');
  assert.equal(policy.shouldWrite(5), true, '第 5 条：达到 itemInterval');
});

await test('E.3 默认阈值合理（20 条 / 3 秒）且 stats 可用于断言写入次数', () => {
  assert.equal(CHECKPOINT_ITEM_INTERVAL, 20);
  assert.equal(CHECKPOINT_TIME_INTERVAL_MS, 3000);
  const policy = createCheckpointPolicy({ itemInterval: 2, timeIntervalMs: 1e9 });
  policy.markWritten(1);
  policy.markWritten(3);
  assert.deepEqual(policy.stats().writes, 2);
  policy.reset();
  assert.equal(policy.stats().writes, 0);
  assert.equal(policy.shouldWrite(1), true, 'reset 后重新允许首次写入');
});

// ============================================================
// F. 杂项
// ============================================================

console.log('\n--- F. 杂项 ---');

await test('F.1 stateMediaLabel 与 export-pure 的媒体判定同源', () => {
  assert.equal(stateMediaLabel({ mediaType: 'NOTE' }), 'note');
  assert.equal(stateMediaLabel({ media: 'Movie' }), 'movie');
  assert.equal(stateMediaLabel({}), 'unknown');
  assert.equal(stateMediaLabel(null), 'unknown');
});

// ============================================================
// G. 串行化写入（阶段 3 并发抓取的必需品）
// ============================================================

console.log('\n--- G. 串行化写入 ---');

const deferred = () => {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
};

await test('G.1 任务进行中再次 run 不会并发执行，只排队最后一次参数', async () => {
  const gate = deferred();
  const calls = [];
  const task = createSerializedTask(async (arg) => {
    calls.push(arg);
    await gate.promise;
    return arg;
  });
  const p1 = task.run('a');
  const p2 = task.run('b');
  const p3 = task.run('c');
  await Promise.resolve();
  assert.deepEqual(calls, ['a'], '第二个任务必须等第一个结束');
  gate.resolve();
  await Promise.all([p1, p2, p3]);
  assert.deepEqual(calls, ['a', 'c'], '中间态 b 被合并掉（只保留最新一份，避免整档重复序列化）');
  assert.equal(task.stats().coalesced, 1);
});

await test('G.2 read-modify-write 交错被消除：两条泳道并发存档不会互相覆盖丢条目', async () => {
  // 复现旧隐患：并发抓取时若两个 checkpoint 同时"读 state → 合并 → 写回"，
  // 后写的那份用的是自己看到的旧快照，整档覆盖会把先写进去的条目直接抹掉。
  const state = { items: [] };
  const snapshots = [];
  let blockFirst = null; // 只在第一个任务里当门闩
  const task = createSerializedTask(async (items) => {
    if (blockFirst) await blockFirst;
    mergeItemsIntoState(state, items);
    snapshots.push(state.items.map((i) => i.subjectId).sort().join(','));
  });
  const gate = deferred();
  blockFirst = gate.promise;
  const first = task.run([{ subjectId: '1', media: 'book', title: 'A', fetchStatus: 'completed' }]);
  await Promise.resolve(); // 让第一个任务真正进入并被门闩卡住
  blockFirst = null; // 第二个任务不必再卡
  const second = task.run([{ subjectId: '2', media: 'book', title: 'B', fetchStatus: 'completed' }]);
  const third = task.run([{ subjectId: '3', media: 'book', title: 'C', fetchStatus: 'completed' }]);
  gate.resolve();
  await Promise.all([first, second, third]);
  const ids = state.items.map((i) => i.subjectId).sort();
  assert.deepEqual(ids, ['1', '3'], `未合并的中间态应被压成最后一次，且已写入的不能丢，实际 ${ids.join(',')}`);
  assert.equal(snapshots.length, 2, '第二次与第三次写应合并成一次执行');
});

await test('G.3 任务抛错既不 reject 也不卡死后续调用', async () => {
  let n = 0;
  const task = createSerializedTask(async () => {
    n += 1;
    if (n === 1) throw new Error('QuotaExceeded');
    return 'ok';
  });
  await task.run();
  assert.equal(task.stats().lastError, 'QuotaExceeded');
  await task.run();
  assert.equal(n, 2);
  assert.equal(task.pending(), false);
});

await test('G.4 pending() 在排队与执行期间为真、收尾后为假', async () => {
  const gate = deferred();
  const task = createSerializedTask(async () => gate.promise);
  assert.equal(task.pending(), false);
  const p = task.run();
  await Promise.resolve();
  assert.equal(task.pending(), true);
  const p2 = task.run();
  gate.resolve();
  await Promise.all([p, p2]);
  assert.equal(task.pending(), false);
});

await test('G.5 同步任务同样串行，且 run() 总返回 Promise', async () => {
  const order = [];
  const task = createSerializedTask((arg) => {
    order.push(arg);
  });
  const r = task.run('x');
  assert.equal(typeof r.then, 'function');
  task.run('y');
  await r;
  await new Promise((res) => setImmediate(res));
  assert.deepEqual(order, ['x', 'y']);
});

await test('G.7 run() 必须等队列彻底清空才 resolve（否则 clearState 会被残留写复活）', async () => {
  // 场景：抓取结束 → await 最后一次 checkpoint → clearState()。
  // 若 run() 只把参数挂上队就 resolve，clearState 之后那次写才落地 → 存档被复活。
  const log = [];
  let release = null;
  const task = createSerializedTask(async (arg) => {
    if (arg === 'hold') await new Promise((r) => (release = r));
    log.push(arg);
  });
  const first = task.run('hold'); // 真正开始执行并卡住
  await Promise.resolve();
  const queued = task.run('last'); // 被排队
  let queuedResolved = false;
  queued.then(() => {
    queuedResolved = true;
  });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(queuedResolved, false, '队列还没清空时 run() 不得提前 resolve');
  release();
  await Promise.all([first, queued]);
  assert.equal(queuedResolved, true);
  assert.deepEqual(log, ['hold', 'last']);
  assert.equal(task.pending(), false);
});

await test('G.6 传函数以外的东西直接 TypeError（编程错误不静默）', () => {
  assert.throws(() => createSerializedTask(null), TypeError);
});


// ============================================================
// H. 广播流程元数据与正文降级（第 5 轮）
//
// 为什么这几条必须存在：toPersistedState 是**白名单**式的，新加的
// state.broadcast（时间筛选范围 + 每页早停证据）一度被静默丢掉，
// 表现是"续抓时又问一遍范围、早停永远攒不够证据"。
// 而 lite 档原本会剥离 bodyMarkdown —— 对书影音无所谓（详情页能再抓），
// 对广播就等于"备份出来是一片空正文"，且原帖可能已被删除，无从恢复。
// ============================================================

console.log('\n--- H. 广播流程元数据与正文降级 ---');

const bcItem = (id, body) => ({
  media: 'broadcast',
  mediaType: 'broadcast',
  subjectId: id,
  broadcastId: id,
  title: `广播 ${id}`,
  bodyMarkdown: body,
  publishedAt: '2026-10-01T10:00:00.000Z',
  fetchStatus: 'completed',
});

await test('H.1 流程元数据（筛选范围 + 页证据）随 full 档落盘并读回', () => {
  const state = {
    runId: 'r1', sourceId: 'test', media: 'broadcast', mode: 'broadcast',
    createdAt: 'x', updatedAt: 'x', items: [], visitedStarts: [0],
    broadcast: { filter: { mode: 'year', year: 2026 }, filterLabel: '2026 年', pages: [{ start: 0, rows: [] }, { start: 30, rows: [] }] },
  };
  const payload = toPersistedState(state, 'full');
  assert.ok(payload.broadcast, '白名单必须放行 broadcast 元数据，否则续抓时范围丢失');
  assert.deepEqual(payload.broadcast.filter, { mode: 'year', year: 2026 });
  assert.equal(payload.broadcast.pages.length, 2);
  const storage = makeStorage();
  storage.setItem(getStorageKey('test', 'broadcast', 'broadcast'), JSON.stringify(payload));
  const back = readState(storage, getStorageKey('test', 'broadcast', 'broadcast'));
  assert.deepEqual(back.broadcast.filter, { mode: 'year', year: 2026 }, '读回的存档要能直接接着用');
  assert.equal(back.broadcast.pages.length, 2);
});

await test('H.2 非广播流程不写 broadcast 字段（旧存档形状不变）', () => {
  const payload = toPersistedState({ runId: 'r', sourceId: 's', media: 'book', mode: 'collect', items: [], visitedStarts: [] }, 'full');
  assert.equal('broadcast' in payload, false, `书影音存档里不该出现该字段：${Object.keys(payload).join(',')}`);
});

await test('H.3 降级档位只保留尾部页证据（早停只需最后 N 页，载荷必须递减）', () => {
  const pages = Array.from({ length: 80 }, (_, i) => ({ start: i * 30, rows: [{ publishedAt: '2026-01-01T00:00:00.000Z', fetchStatus: 'completed' }] }));
  const state = { runId: 'r', sourceId: 's', media: 'broadcast', mode: 'broadcast', items: [], visitedStarts: [], broadcast: { filter: { mode: 'all' }, pages } };
  const full = toPersistedState(state, 'full');
  const lite = toPersistedState(state, 'lite');
  const minimal = toPersistedState(state, 'minimal');
  assert.equal(full.broadcast.pages.length, FLOW_PAGE_KEEP.full, 'full 档应有上限（无限增长会顶满配额）');
  assert.equal(full.broadcast.pages[full.broadcast.pages.length - 1].start, 79 * 30, '保留的必须是**最后**几页');
  assert.ok(lite.broadcast.pages.length < full.broadcast.pages.length, 'lite 必须比 full 小');
  assert.ok(minimal.broadcast.pages.length >= 2, `minimal 至少留 2 页，否则早停判定永远凑不齐证据：${minimal.broadcast.pages.length}`);
});

await test('H.4 广播正文在 lite 档截断保留而不是整段剥离', () => {
  const long = '肉'.repeat(6000);
  const slim = slimItem(bcItem('4001', long), 'lite');
  assert.ok(slim.bodyMarkdown && slim.bodyMarkdown.length > 0, 'lite 档丢掉广播正文等于导出空白备份');
  assert.ok(slim.bodyMarkdown.length <= BROADCAST_BODY_KEEP.lite, `应截断到上限，实际 ${slim.bodyMarkdown.length}`);
  assert.equal(slim.bodyTruncated, true, '截断必须留标记，不能假装是全文');
  const short = slimItem(bcItem('4002', '短正文'), 'lite');
  assert.equal(short.bodyMarkdown, '短正文');
  assert.equal(short.bodyTruncated, undefined, '没截断就不该打标记');
});

await test('H.5 minimal 档仍留正文摘录，且不影响其它媒体的剥离规则', () => {
  const slim = slimItem(bcItem('4003', '甲'.repeat(2000)), 'minimal');
  assert.ok(slim.bodyMarkdown.length > 0 && slim.bodyMarkdown.length <= BROADCAST_BODY_KEEP.minimal);
  assert.equal(slim.bodyTruncated, true);
  // 日记/书影音维持原状：lite 依旧剥离正文（回归保护，别把老策略一起改了）
  const note = slimItem({ media: 'note', mediaType: 'note', subjectId: '2001', title: 'n', bodyMarkdown: 'x'.repeat(100), bodyText: 'y' }, 'lite');
  assert.equal(note.bodyMarkdown, undefined, '日记正文仍按原规则剥离（详情页可再抓）');
  assert.ok(LITE_EXCLUDED_FIELDS.includes('bodyMarkdown'));
});

await test('H.6 截断标记经过 JSON 往返后仍在（导出层据此提示用户）', () => {
  const state = { runId: 'r', sourceId: 'test', media: 'broadcast', mode: 'broadcast', visitedStarts: [], items: [bcItem('4004', '乙'.repeat(9000))] };
  // 容量卡在 full 与 lite 之间：迫使降级，才能验证"截断 + 标记"这条链路真的走通
  const fullBytes = JSON.stringify(toPersistedState(state, 'full')).length;
  const storage = makeStorage(fullBytes - 1);
  const key = getStorageKey('test', 'broadcast', 'broadcast');
  const res = persistState(storage, key, state);
  assert.equal(res.ok, true, '降级后应至少写进 lite 档');
  assert.equal(res.level, 'lite', `本例应落在 lite 档，实际 ${res.level}`);
  const back = readState(storage, key);
  assert.equal(back.items[0].bodyTruncated, true, `往返后标记丢失：${JSON.stringify(Object.keys(back.items[0]))}`);
  assert.ok(back.items[0].bodyMarkdown.length < 9000);
});

await test('H.7 陈旧页证据不会污染读回的存档形状（手改/旧版存档给空壳而非 undefined）', () => {
  const key = getStorageKey('test', 'broadcast', 'broadcast');
  const storage = makeStorage();
  storage.setItem(key, JSON.stringify({ runId: 'r', sourceId: 'test', media: 'broadcast', mode: 'broadcast', items: [], visitedStarts: [], broadcast: { filter: { mode: 'all' } } }));
  const back = readState(storage, key);
  assert.ok(Array.isArray(back.broadcast.pages), '缺 pages 时应补空数组，不能让 decideStopPaging 拿到 undefined');
});

console.log('\n--- I. 一键备份任务表的持久化 ---');

function backupState() {
  return {
    runId: 'r', sourceId: 'backup-braineno', media: 'backup', mode: 'full',
    visitedStarts: [],
    items: [{ media: 'book', mediaType: 'book', subjectId: '100001', title: '三体', link: 'https://book.douban.com/subject/100001/', fetchStatus: 'pending' }],
    backup: {
      startedAt: '2026-12-13T00:00:00.000Z',
      scope: { 'book-collect': true, 'notes': true },
      filter: { mode: 'year', year: 2024 },
      filterLabel: '2024 年',
      skippedByFilter: 4,
      tasks: [
        { key: 'book-collect', label: '书籍 · 读过', kind: 'subject', media: 'book', mode: 'collect', host: 'book.douban.com', path: 'collect', people: 'braineno', url: 'https://book.douban.com/people/braineno/collect?start=30', status: 'partial', pages: 2, items: 32, added: 30, duplicates: 2, failedPages: 1, error: 'HTTP 403', stoppedBy: '达到页数上限', startedAt: 'a', finishedAt: 'b' },
        { key: 'notes', label: '日记', kind: 'note', media: 'note', mode: 'note', status: 'done', pages: 1, items: 4, added: 4, duplicates: 0, failedPages: 0, error: '', stoppedBy: '' },
      ],
    },
  };
}

await test('I.1 任务表必须进存档：丢了它"从断点继续"就是从头再抓一遍', () => {
  const persisted = toPersistedState(backupState(), 'full');
  assert.ok(persisted.backup, `持久化把 backup 丢了：${Object.keys(persisted).join(',')}`);
  assert.equal(persisted.backup.tasks.length, 2);
  assert.equal(persisted.backup.tasks[0].status, 'partial');
  assert.equal(persisted.backup.tasks[0].pages, 2, '断点页码必须留住');
  assert.equal(persisted.backup.tasks[0].url, 'https://book.douban.com/people/braineno/collect?start=30');
});

await test('I.2 落盘再读回：续跑要用的字段一个都不能少', () => {
  const key = getStorageKey('backup-braineno', 'backup', 'full');
  const storage = makeStorage();
  const res = persistState(storage, key, backupState());
  assert.equal(res.ok, true);
  const back = readState(storage, key);
  const task = back.backup.tasks[0];
  for (const field of ['key', 'media', 'mode', 'url', 'status', 'pages', 'items', 'added', 'duplicates', 'failedPages', 'error', 'stoppedBy']) {
    assert.ok(field in task, `读回后缺 ${field}`);
  }
  assert.deepEqual(back.backup.scope, { 'book-collect': true, notes: true }, '范围也要留住：清单得知道这次故意没备什么');
  assert.deepEqual(back.backup.filter, { mode: 'year', year: 2024 });
  assert.equal(back.backup.filterLabel, '2024 年');
  assert.equal(back.backup.startedAt, '2026-12-13T00:00:00.000Z');
  assert.equal(back.backup.skippedByFilter, 4);
});

await test('I.3 非备份流程不写 backup 字段（旧存档形状不变）', () => {
  const plain = { runId: 'r', sourceId: 'x', media: 'book', mode: 'collect', items: [], visitedStarts: [] };
  assert.equal('backup' in toPersistedState(plain, 'full'), false);
  assert.equal(toPersistedBackup(undefined), null);
  assert.equal(toPersistedBackup({ filter: { mode: 'all' } }), null, '没有任务表就不算备份存档');
});

await test('I.4 降级档保留全部任务键（少一个键=该类别被当成从没跑过）', () => {
  for (const level of ['lite', 'minimal']) {
    const out = toPersistedBackup(backupState().backup, level);
    assert.deepEqual(out.tasks.map((t) => t.key), ['book-collect', 'notes'], `${level} 档任务表不完整`);
    assert.equal(out.tasks[0].pages, 2, `${level} 档丢了断点页码`);
    assert.equal(out.tasks[0].status, 'partial');
    assert.equal('label' in out.tasks[0], false, `${level} 档应丢掉可重建的展示字段`);
    assert.equal(out.scope['book-collect'], true);
  }
});

await test('I.5 任务表里的脏数据不炸存档（null 条目被剔除，其余照常）', () => {
  const dirty = { tasks: [null, 'x', { key: 'notes', status: 'done', pages: 1, items: 1 }], scope: null };
  const out = toPersistedBackup(dirty);
  assert.deepEqual(out.tasks.map((t) => t.key), ['notes']);
  assert.equal('scope' in out, false);
});

await test('I.6 读回时给 tasks 补空壳，而不是让上层拿到 undefined', () => {
  const key = getStorageKey('backup-braineno', 'backup', 'full');
  const storage = makeStorage();
  storage.setItem(key, JSON.stringify({ runId: 'r', sourceId: 'backup-braineno', media: 'backup', mode: 'full', items: [], visitedStarts: [], backup: { scope: { notes: true } } }));
  const back = readState(storage, key);
  assert.ok(Array.isArray(back.backup.tasks), '缺 tasks 时应补空数组');
  assert.deepEqual(back.backup.scope, { notes: true });
});

await test('I.7 存档体积随任务表可控（8 类 × 全字段仍是 KB 级，不会挤爆配额）', () => {
  const tasks = [];
  for (let i = 0; i < 8; i += 1) {
    tasks.push({ key: `t${i}`, label: 'x'.repeat(40), url: 'https://book.douban.com/people/x/collect?start=0', status: 'done', pages: i, items: i * 30, added: 0, duplicates: 0, failedPages: 0, error: '', stoppedBy: '' });
  }
  const bytes = JSON.stringify(toPersistedBackup({ tasks })).length;
  assert.ok(bytes < 4096, `任务表存档 ${bytes}B，过大`);
});

// ============================================================
// 汇总
// ============================================================

const passed = results.filter((r) => r.ok).length;
const failed = results.length - passed;

console.log(`\n===== 断点存档测试结果: ${passed} 通过, ${failed} 失败 =====\n`);

if (failed > 0) {
  results
    .filter((r) => !r.ok)
    .forEach((r) => {
      console.log(`  ✗ ${r.name}`);
      console.log(`    ${String(r.error.message).split('\n').join('\n    ')}`);
    });
  process.exit(1);
}
