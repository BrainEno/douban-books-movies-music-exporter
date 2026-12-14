// ============================================================
// src/fetch-scheduler.mjs 单元测试（阶段 3+5）
//
// 全部使用假时钟 / 手动 deferred，因此断言是确定性的，不依赖真实计时器抖动。
// 重点守三条不变式：
//   1. 并发上限是硬上界（不会因为 bug 变成无界并发去打站点）
//   2. 并发**不放大请求频率**：发起时刻之差 ≥ 配置的限速间隔
//   3. runPool 永不 reject，且结果与输入严格等长同序（不静默丢条目）
// ============================================================

import assert from 'node:assert/strict';
import {
  SCHEDULER_DEFAULTS,
  ITEM_STATUS,
  createCancellationToken,
  createRateGate,
  createProgress,
  runPool,
  poolResultsToItems,
} from './src/fetch-scheduler.mjs';

let passed = 0;
let failed = 0;
const results = [];

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    results.push({ name, status: 'PASS' });
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    results.push({ name, status: 'FAIL', error: error.message });
    console.log(`  ✗ ${name}: ${error.message}`);
  }
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
const flush = async (n = 4) => {
  for (let i = 0; i < n; i++) await tick();
};

/** 假时钟：sleep(ms) 立刻 resolve，但把虚拟时间推进 ms */
function makeClock(start = 0) {
  let t = start;
  return {
    now: () => t,
    advance: (ms) => {
      t += ms;
    },
    sleep: (ms) => {
      t += Math.max(0, Number(ms) || 0);
      return Promise.resolve();
    },
    get t() {
      return t;
    },
  };
}

// ============================================================
// A. 限速闸门
// ============================================================

await test('A.1 第一次请求无需等待（不因为历史积压而罚站）', () => {
  const clock = makeClock(1000);
  const gate = createRateGate({ minStartIntervalMs: 2000, jitterRatio: 0, now: clock.now, sleep: clock.sleep });
  const first = gate.schedule();
  assert.equal(first.waitMs, 0, '首次发起不应等待');
  assert.equal(first.scheduledAt, 1000);
});

await test('A.2 连续发起的间隔严格 ≥ minStartIntervalMs（并发不放大请求频率的根据）', () => {
  const clock = makeClock(0);
  const gate = createRateGate({ minStartIntervalMs: 1500, jitterRatio: 0, now: clock.now, sleep: clock.sleep });
  const times = [];
  for (let i = 0; i < 6; i++) times.push(gate.schedule().scheduledAt);
  assert.deepEqual(times, [0, 1500, 3000, 4500, 6000, 7500], '应严格排队，绝不出现同一时刻两个请求');
  for (let i = 1; i < times.length; i++) {
    assert.ok(times[i] - times[i - 1] >= 1500, `第 ${i} 次间隔 ${times[i] - times[i - 1]} < 1500`);
  }
});

await test('A.3 抖动只加不减：random=0 → 等于下限，random=1 → 下限+满额抖动', () => {
  const zero = makeClock(0);
  const g0 = createRateGate({ minStartIntervalMs: 1000, jitterRatio: 0.5, random: () => 0, now: zero.now, sleep: zero.sleep });
  g0.schedule();
  assert.equal(g0.schedule().scheduledAt, 1000, 'random=0 时正好等于限速下限，不得更快');

  const full = makeClock(0);
  const g1 = createRateGate({ minStartIntervalMs: 1000, jitterRatio: 0.5, random: () => 1, now: full.now, sleep: full.sleep });
  g1.schedule();
  assert.equal(g1.schedule().scheduledAt, 1500, 'random=1 时应加满 50% 抖动');

  const mid = makeClock(0);
  const g2 = createRateGate({ minStartIntervalMs: 2000, jitterRatio: 0.25, random: () => 0.5, now: mid.now, sleep: mid.sleep });
  g2.schedule();
  assert.equal(g2.schedule().scheduledAt, 2000 + 250, '抖动 = min × ratio × random');
});

await test('A.4 任何 random() 返回值下都不会突破限速下限', () => {
  for (const r of [0, 0.1, 0.37, 0.5, 0.99, 1]) {
    const clock = makeClock(0);
    const gate = createRateGate({ minStartIntervalMs: 800, jitterRatio: 0.6, random: () => r, now: clock.now, sleep: clock.sleep });
    const a = gate.schedule().scheduledAt;
    const b = gate.schedule().scheduledAt;
    assert.ok(b - a >= 800, `random=${r} 时间隔 ${b - a} < 800`);
  }
});

await test('A.5 真实时间已经慢过闸门时不追赶、不突发（waitMs 不为负、时刻锚在当前）', () => {
  const clock = makeClock(0);
  const gate = createRateGate({ minStartIntervalMs: 1000, jitterRatio: 0, now: clock.now, sleep: clock.sleep });
  gate.schedule(); // 0
  gate.schedule(); // 1000
  clock.advance(9000); // 用户在页面上干了别的事，闸门落后于现实
  const next = gate.schedule();
  assert.equal(next.scheduledAt, 9000, '应以当前时间(9000)为基准，而不是把欠下的额度一次放出去');
  assert.equal(next.waitMs, 0, '已经到点就不该再等');
});

await test('A.6 stats() 汇总发起次数与累计等待时长', () => {
  const clock = makeClock(0);
  const gate = createRateGate({ minStartIntervalMs: 1000, jitterRatio: 0, now: clock.now, sleep: clock.sleep });
  const first = gate.schedule();
  const second = gate.schedule();
  assert.equal(first.waitMs, 0);
  assert.equal(second.waitMs, 1000, '第二次要等到 t=1000');
  const s = gate.stats();
  assert.equal(s.scheduledCount, 2);
  assert.equal(s.totalWaitedMs, 1000);
  assert.equal(s.nextAllowedAt, 1000);
});

await test('A.7 acquire() 会真的 sleep，且 sleep 时长等于 schedule() 的 waitMs', async () => {
  const clock = makeClock(0);
  const gate = createRateGate({ minStartIntervalMs: 1200, jitterRatio: 0, now: clock.now, sleep: clock.sleep });
  const a = await gate.acquire();
  assert.equal(a.waitMs, 0);
  assert.equal(clock.t, 0);
  const b = await gate.acquire();
  assert.equal(b.waitMs, 1200);
  assert.equal(clock.t, 1200, '虚拟时钟应被 sleep 推进（证明真的等了）');
});

await test('A.8 reset() 清零排队积压（熔断后重开不该继承旧积压）', () => {
  const clock = makeClock(5000);
  const gate = createRateGate({ minStartIntervalMs: 1000, jitterRatio: 0, now: clock.now, sleep: clock.sleep });
  gate.schedule();
  gate.schedule();
  gate.reset();
  const s = gate.stats();
  assert.equal(s.scheduledCount, 0);
  assert.equal(s.nextAllowedAt, null, '未排队时是 null（"没有历史"），不能是 0（那是"epoch 零点排过队"）');
  assert.equal(gate.schedule().waitMs, 0, 'reset 后首次发起应立即放行');
});

// ============================================================
// B. 取消令牌
// ============================================================

await test('B.1 初始未取消，cancel() 后状态与原因可读', () => {
  const token = createCancellationToken();
  assert.equal(token.cancelled, false);
  assert.equal(token.reason, '');
  assert.equal(token.cancel('用户点击取消'), true);
  assert.equal(token.cancelled, true);
  assert.equal(token.reason, '用户点击取消');
});

await test('B.2 重复取消幂等：第二次返回 false 且不覆盖第一次的原因', () => {
  const token = createCancellationToken();
  token.cancel('第一次');
  assert.equal(token.cancel('第二次'), false);
  assert.equal(token.reason, '第一次', '日志里必须能追溯到最初那次取消');
});

await test('B.3 监听器：订阅时触发 + 取消前订阅的也触发；late subscribe 立即补触发', () => {
  const seen = [];
  const token = createCancellationToken();
  const off = token.onCancel((reason) => seen.push(`a:${reason}`));
  token.onCancel((reason) => seen.push(`b:${reason}`));
  token.cancel('user');
  assert.deepEqual(seen, ['a:user', 'b:user']);
  token.onCancel((reason) => seen.push(`late:${reason}`));
  assert.deepEqual(seen, ['a:user', 'b:user', 'late:user'], '已取消后订阅也必须立即收到（否则新代码路径会漏判）');
  off();
});

await test('B.4 监听器抛错不影响取消本身', () => {
  const token = createCancellationToken();
  token.onCancel(() => {
    throw new Error('listener boom');
  });
  let got = null;
  token.onCancel((r) => {
    got = r;
  });
  assert.doesNotThrow(() => token.cancel('boom-test'));
  assert.equal(token.cancelled, true);
  assert.equal(got, 'boom-test', '后面的监听器必须照常收到');
});

await test('B.5 throwIfCancelled 抛出带 cancelled 标记的错误（供上层区分用户取消与真实失败）', () => {
  const token = createCancellationToken();
  assert.doesNotThrow(() => token.throwIfCancelled());
  token.cancel('user');
  assert.throws(() => token.throwIfCancelled(), /cancelled:user/);
  try {
    token.throwIfCancelled();
  } catch (error) {
    assert.equal(error.cancelled, true);
  }
});

// ============================================================
// C. 进度计数
// ============================================================

await test('C.1 percent 单调不减、上限 100、total=0 时为 0', () => {
  const p = createProgress(4);
  assert.equal(p.percent(), 0);
  let last = -1;
  for (let i = 0; i < 4; i++) {
    p.tick(ITEM_STATUS.COMPLETED);
    assert.ok(p.percent() >= last);
    last = p.percent();
  }
  assert.equal(last, 100);
  assert.equal(createProgress(0).percent(), 0, '空列表不得出现 NaN/除零');
  assert.equal(createProgress(0).etaMs(), 0);
});

await test('C.2 按结果类型分别计入 succeeded / failed，notStarted 不算成功也不算失败', () => {
  const p = createProgress(5);
  p.tick(ITEM_STATUS.COMPLETED);
  p.tick(ITEM_STATUS.SKIPPED);
  p.tick(ITEM_STATUS.FAILED);
  p.tick(ITEM_STATUS.NOT_STARTED);
  const s = p.snapshot();
  assert.equal(s.done, 4);
  assert.equal(s.succeeded, 2);
  assert.equal(s.failed, 1);
  assert.equal(s.total, 5);
});

await test('C.3 snapshot 字段齐全，可直接渲染状态栏', () => {
  const p = createProgress(2);
  p.tick(ITEM_STATUS.COMPLETED);
  const s = p.snapshot();
  for (const key of ['total', 'done', 'succeeded', 'failed', 'percent', 'etaMs']) {
    assert.ok(key in s, `snapshot 缺少 ${key}`);
    assert.equal(typeof s[key], 'number');
  }
  assert.equal(p.etaMs() >= 0, true);
});

// ============================================================
// D. 并发池
// ============================================================

await test('D.1 并发上限是硬上界：同时 in-flight 永不超过 concurrency', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const hold = [];
  const { results: out, stats } = await (async () => {
    const items = [1, 2, 3, 4, 5];
    const worker = (item) =>
      new Promise((resolve) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        hold.push(() => {
          inFlight -= 1;
          resolve(item);
        });
      });
    const p = runPool({ items, worker, concurrency: 2 });
    await flush();
    // 一次只放行一个，逼出真实重叠
    while (hold.length) {
      const release = hold.shift();
      release();
      await flush(2);
    }
    return p;
  })();
  assert.ok(maxInFlight <= 2, `并发上限被突破：maxInFlight=${maxInFlight}`);
  assert.equal(stats.maxInFlight, maxInFlight, 'stats 里的峰值应与实测一致');
  assert.equal(out.length, 5);
  assert.equal(stats.completed, 5);
});

await test('D.2 并发确实生效：不传 rateGate 时同时派发 concurrency 个任务', async () => {
  let dispatched = 0;
  let peak = 0;
  const holds = [];
  const items = [1, 2, 3, 4, 5, 6];
  const worker = (item) =>
    new Promise((resolve) => {
      dispatched += 1;
      peak = Math.max(peak, dispatched);
      holds.push(() => {
        dispatched -= 1;
        resolve(item);
      });
    });
  const promise = runPool({ items, worker, concurrency: 3 });
  await flush();
  assert.equal(peak, 3, `应该同时挂着 3 个任务，实际峰值 ${peak}`);
  while (holds.length) {
    holds.shift()();
    await flush(2);
  }
  const { stats } = await promise;
  assert.equal(stats.maxInFlight, 3);
  assert.equal(stats.completed, 6);
});

await test('D.3 结果顺序与输入严格一致（乱序完成不影响导出顺序）', async () => {
  const items = [10, 20, 30, 40];
  // 越靠后的条目越快返回，制造乱序
  const worker = async (item) => {
    const delay = (items.length - item / 10) * 5;
    await new Promise((r) => setTimeout(r, delay));
    return { id: item };
  };
  const { results: out } = await runPool({ items, worker, concurrency: 4 });
  assert.deepEqual(
    out.map((r) => r.index),
    [0, 1, 2, 3],
  );
  assert.deepEqual(
    out.map((r) => r.item),
    items,
    'results[i].item 必须是原输入第 i 项',
  );
  assert.deepEqual(
    out.map((r) => r.value.id),
    [10, 20, 30, 40],
  );
});

await test('D.4 worker 抛错被记为 failed 且带上错误文本，其余条目照常完成（runPool 永不 reject）', async () => {
  const items = ['a', 'b', 'c'];
  const worker = async (item) => {
    if (item === 'b') throw new Error('HTTP 503');
    return item.toUpperCase();
  };
  const out = await runPool({ items, worker, concurrency: 2 });
  assert.equal(out.results[0].status, ITEM_STATUS.COMPLETED);
  assert.equal(out.results[1].status, ITEM_STATUS.FAILED);
  assert.equal(out.results[1].error, 'HTTP 503');
  assert.equal(typeof out.results[1].error, 'string', '错误必须是字符串（要进 localStorage 存档）');
  assert.equal(out.results[2].status, ITEM_STATUS.COMPLETED);
  assert.equal(out.stats.failed, 1);
  assert.equal(out.stats.completed, 2);
});

await test('D.5 worker 抛非 Error（字符串 / undefined）也不会崩，且不会写入对象', async () => {
  const worker = async (item) => {
    if (item === 0) throw 'just a string';
    if (item === 1) throw undefined;
    return item;
  };
  const { results: out, stats } = await runPool({ items: [0, 1, 2], worker, concurrency: 1 });
  assert.equal(out[0].status, ITEM_STATUS.FAILED);
  assert.equal(out[0].error, 'just a string');
  assert.equal(out[1].status, ITEM_STATUS.FAILED);
  assert.equal(out[1].error, 'unknown error');
  assert.equal(stats.completed, 1);
});

await test('D.6 shouldSkip 命中的条目不进 worker（已 completed 的条目不重复请求详情页）', async () => {
  const items = [{ fetchStatus: 'completed', id: 1 }, { fetchStatus: 'pending', id: 2 }, { fetchStatus: 'completed', id: 3 }];
  const seen = [];
  const { results: out, stats } = await runPool({
    items,
    worker: async (item) => {
      seen.push(item.id);
      return { ...item, fetchStatus: 'completed' };
    },
    concurrency: 2,
    shouldSkip: (item) => item.fetchStatus === 'completed',
  });
  assert.deepEqual(seen, [2], '只有未完成条目该被请求');
  assert.equal(out[0].status, ITEM_STATUS.SKIPPED);
  assert.equal(out[0].value, items[0], 'skipped 必须原样透传（不能重新解析丢字段）');
  assert.equal(stats.skipped, 2);
  assert.equal(stats.completed, 1);
});

await test('D.7 运行中取消：未派发的条目全部标为 notStarted 并带原因，结果仍然等长同序', async () => {
  const items = Array.from({ length: 6 }, (_, i) => i);
  const token = createCancellationToken();
  const started = [];
  const holds = [];
  const worker = (item) =>
    new Promise((resolve) => {
      started.push(item);
      holds.push(() => resolve(item));
    });
  const promise = runPool({ items, worker, concurrency: 2, token });
  await flush();
  assert.equal(started.length, 2, '先跑 2 条');
  holds.shift()();
  await flush(3);
  assert.equal(started.length, 3, '第 3 条应被派发');
  token.cancel('用户点了取消');
  holds.shift()();
  holds.shift()();
  await flush(4);
  const { results: out, stats } = await promise;
  assert.equal(out.length, 6, '结果必须等长');
  assert.equal(out.map((r) => r.index).join(','), '0,1,2,3,4,5');
  const notStarted = out.filter((r) => r.status === ITEM_STATUS.NOT_STARTED);
  assert.equal(notStarted.length, 3, `未派发条目应为 3，实际 ${notStarted.length}`);
  for (const r of notStarted) {
    assert.match(String(r.reason), /cancelled:用户点了取消/, 'notStarted 必须带原因');
  }
  assert.equal(stats.notStarted, 3);
  assert.equal(stats.stoppedReason, 'cancelled:用户点了取消');
  assert.equal(started.length, 3, '取消后绝不能再派发新请求');
});

await test('D.8 熔断（isBlocked）与取消走同一套停发逻辑，原因用 blockedReason 标注', async () => {
  const items = Array.from({ length: 5 }, (_, i) => i);
  let blocked = false;
  const started = [];
  const { results: out, stats } = await runPool({
    items,
    worker: async (item) => {
      started.push(item);
      if (item === 0) blocked = true; // 第 1 条就命中风控
      return item;
    },
    concurrency: 1,
    isBlocked: () => blocked,
    blockedReason: 'blocked:检测到验证页',
  });
  assert.equal(started.length, 1, '熔断后不得继续打第 2 个请求');
  assert.equal(out[0].status, ITEM_STATUS.COMPLETED);
  assert.equal(out.filter((r) => r.status === ITEM_STATUS.NOT_STARTED).length, 4);
  assert.equal(stats.stoppedReason, 'blocked:检测到验证页');
  assert.match(out[4].reason, /检测到验证页/);
});

await test('D.9 配合限速闸门：派发时刻之差 ≥ 限速间隔（并发没有偷放请求）', async () => {
  const clock = makeClock(0);
  const gate = createRateGate({ minStartIntervalMs: 1000, jitterRatio: 0, now: clock.now, sleep: clock.sleep });
  const dispatches = [];
  const items = [1, 2, 3, 4];
  const { stats } = await runPool({
    items,
    worker: async (item) => {
      await clock.sleep(50);
      return item;
    },
    concurrency: 2,
    rateGate: gate,
    onDispatch: ({ scheduledAt }) => dispatches.push(scheduledAt),
    sleep: clock.sleep,
  });
  assert.equal(dispatches.length, 4);
  for (let i = 1; i < dispatches.length; i++) {
    assert.ok(dispatches[i] - dispatches[i - 1] >= 1000, `第 ${i} 次派发只隔了 ${dispatches[i] - dispatches[i - 1]}ms`);
  }
  assert.equal(stats.started ?? stats.completed, 4, '4 条都应完成');
});

await test('D.10 onItemSettled 每条恰好一次且抛错不拖垮整轮；onDispatch 只对真正派发的条目触发', async () => {
  const items = [1, 2, 3];
  let settled = 0;
  const dispatched = [];
  const { results: out } = await runPool({
    items,
    worker: async (item) => {
      if (item === 3) throw new Error('nope');
      return item;
    },
    concurrency: 2,
    onItemSettled: () => {
      settled += 1;
      throw new Error('回调故意炸');
    },
    onDispatch: ({ index }) => dispatched.push(index),
  });
  assert.equal(settled, 3, '回调抛错也必须每条都调用一次');
  assert.deepEqual(dispatched.sort((a, b) => a - b), [0, 1, 2]);
  assert.equal(out[2].status, ITEM_STATUS.FAILED);
});

await test('D.11 空列表立刻返回，不卡泳道、不产生 undefined 结果', async () => {
  const { results: out, stats } = await runPool({ items: [], worker: async () => 1, concurrency: 3 });
  assert.deepEqual(out, []);
  assert.equal(stats.total, 0);
  assert.equal(stats.completed, 0);
});

await test('D.12 concurrency 大于条目数时不空转（泳道数收敛到条目数）', async () => {
  const seen = [];
  const { stats } = await runPool({
    items: ['a', 'b'],
    worker: async (item) => {
      seen.push(item);
      return item;
    },
    concurrency: 8,
  });
  assert.equal(stats.laneCount, 2);
  assert.equal(seen.length, 2);
});

await test('D.13 缺少 worker 属于编程错误，直接抛 TypeError（不静默返回空结果）', async () => {
  await assert.rejects(() => runPool({ items: [1] }), TypeError);
});

await test('D.14 取消发生在请求进行中：在途的自然结束，之后绝不再派发', async () => {
  const clock = makeClock(0);
  const gate = createRateGate({ minStartIntervalMs: 1000, jitterRatio: 0, now: clock.now, sleep: clock.sleep });
  const token = createCancellationToken();
  const started = [];
  const holds = [];
  const items = [1, 2, 3, 4, 5];
  const worker = (item) =>
    new Promise((resolve) => {
      started.push(item);
      holds.push(() => resolve(item));
    });
  const promise = runPool({ items, worker, concurrency: 2, rateGate: gate, token, sleep: clock.sleep });
  await flush();
  // 假时钟的 sleep 是瞬间推进虚拟时间，所以两条泳道都能走完排队；
  // 这里真正要守的是「取消之后不再有新派发」，而不是假时钟下的实时排队。
  assert.equal(started.length, 2, `首发应并发 2 条，实际 ${started.join(',')}`);
  const scheduledAfterFirstDispatch = gate.stats().scheduledCount;
  token.cancel('第一条之后就撤');
  // 释放全部在途请求：泳道回到循环顶部会先查停发条件，因此不应再派发新任务
  while (holds.length) holds.shift()();
  await flush(8);
  const { results: out, stats } = await promise;
  assert.equal(out.length, 5, '结果必须等长');
  assert.equal(started.length, 2, `取消后仍在发请求：${started.join(',')}`);
  assert.equal(gate.stats().scheduledCount, scheduledAfterFirstDispatch, '取消后闸门不应再接单');
  assert.equal(out.filter((r) => r.status === ITEM_STATUS.NOT_STARTED).length, 3);
  assert.equal(stats.stoppedReason, 'cancelled:第一条之后就撤');
});

await test('D.15 闸门排队期间被取消：已占额度作废，worker 不被调用（阶段 3 的停发保证）', async () => {
  // 用一个"由测试控制何时醒来"的 sleep，才能让泳道真正停在闸门里等取消：
  // 假时钟的 sleep 瞬间返回，三条泳道会在同一个 tick 内全部拿到额度，测不到这条分支。
  let now = 0;
  const pendingSleeps = [];
  const controlledSleep = (ms) =>
    new Promise((resolve) => {
      now += Math.max(0, Number(ms) || 0);
      pendingSleeps.push(resolve);
    });
  const gate = createRateGate({ minStartIntervalMs: 500, jitterRatio: 0, now: () => now, sleep: controlledSleep });
  const token = createCancellationToken();
  const started = [];
  const holds = [];
  const promise = runPool({
    items: [1, 2, 3],
    worker: (item) =>
      new Promise((resolve) => {
        started.push(item);
        holds.push(() => resolve(item));
      }),
    concurrency: 3,
    rateGate: gate,
    token,
    sleep: controlledSleep,
  });
  await flush(3);
  assert.equal(started.length, 1, `首发应只有 1 条拿到额度（其余在闸门里等），实际 ${started.join(',')}`);
  assert.ok(pendingSleeps.length >= 2, '两条泳道应挂在闸门 sleep 上');
  token.cancel('闸门期间取消');
  while (pendingSleeps.length) pendingSleeps.shift()(); // 让排队者醒来 -> 立刻看到已取消
  while (holds.length) holds.shift()();
  await flush(8);
  const { results: out, stats } = await promise;
  assert.equal(out.length, 3);
  assert.equal(started.length, 1, `额度作废后不得调用 worker，实际 started=${started.join(',')}`);
  assert.equal(out.filter((r) => r.status === ITEM_STATUS.NOT_STARTED).length, 2);
  assert.equal(stats.completed, 1);
  assert.equal(stats.stoppedReason, 'cancelled:闸门期间取消');
});

// ============================================================
// E. 结果映射
// ============================================================

await test('E.1 poolResultsToItems：四种状态各自映射到正确的 fetchStatus / fetchError', () => {
  const results = [
    { index: 0, item: { id: 0, title: '原样' }, status: ITEM_STATUS.COMPLETED, value: { id: 0, title: '抓到了', fetchStatus: 'completed' } },
    { index: 1, item: { id: 1, fetchStatus: 'completed' }, status: ITEM_STATUS.SKIPPED, value: { id: 1, fetchStatus: 'completed' } },
    { index: 2, item: { id: 2, title: '失败项' }, status: ITEM_STATUS.FAILED, error: 'HTTP 503' },
    { index: 3, item: { id: 3, title: '未抓项' }, status: ITEM_STATUS.NOT_STARTED, reason: 'cancelled:用户取消' },
  ];
  const out = poolResultsToItems(results);
  assert.equal(out[0].title, '抓到了', 'completed 用 worker 返回值');
  assert.equal(out[1].id, 1, 'skipped 用原条目');
  assert.equal(out[2].fetchStatus, 'failed');
  assert.equal(out[2].fetchError, 'HTTP 503');
  assert.equal(out[3].fetchStatus, 'pending', '未派发是 pending（下次可续抓），不是 failed');
  assert.match(out[3].fetchError, /用户取消/);
});

await test('E.2 poolResultsToItems 支持自定义失败映射（补 fetchAttempts / updatedAt）', () => {
  const results = [
    { index: 0, item: { id: 0, fetchAttempts: 2 }, status: ITEM_STATUS.FAILED, error: 'boom' },
    { index: 1, item: { id: 1 }, status: ITEM_STATUS.NOT_STARTED, reason: 'blocked:限流' },
  ];
  const out = poolResultsToItems(results, {
    failedTransformer: (base) => ({ ...base, fetchAttempts: (base.fetchAttempts || 0) + 1, mark: 'x' }),
    notStartedError: (r) => `未尝试：${r.reason}`,
  });
  assert.equal(out[0].fetchAttempts, 3);
  assert.equal(out[0].mark, 'x');
  assert.equal(out[1].fetchError, '未尝试：blocked:限流');
});

await test('E.3 默认常量不被调用方改写（Object.freeze 生效）', () => {
  assert.equal(SCHEDULER_DEFAULTS.concurrency, 2);
  assert.equal(Object.isFrozen(SCHEDULER_DEFAULTS), true);
  assert.equal(Object.isFrozen(ITEM_STATUS), true);
});

// ============================================================
// 总结
// ============================================================

console.log(`\n===== 抓取调度器测试结果: ${passed} 通过, ${failed} 失败 =====\n`);
if (failed > 0) {
  console.log('失败的测试:');
  results.forEach((r) => {
    if (r.status === 'FAIL') console.log(`  ✗ ${r.name}: ${r.error}`);
  });
  process.exit(1);
} else {
  console.log('所有调度器测试通过。\n');
}
