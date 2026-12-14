// ============================================================
// 抓取调度器（阶段 3+5）：限速闸门 + 并发池 + 取消令牌 + 熔断
//
// 为什么单独成模块：
// 阶段 1 之前的抓取循环是 `for (item of items) { await fetch(); await sleep(2000) }`，
// 一条 1000 条目的列表要跑 ≈ (2000ms 限速 + 请求往返 + 2000ms 收尾 sleep) × 1000 ≈ 60 min，
// 而且中途无法停止 —— 用户只能关页面，靠断点存档补救。
//
// 这里把三件事拆开，各自可单测：
//   1. **限速闸门（RateGate）**：只约束「请求发起时刻」的最小间隔（含正向抖动）。
//      这是豆瓣风控真正看的维度，所以**并发不会放大请求频率**，见下面 createRateGate 的注释。
//   2. **并发池（runPool）**：允许多个请求的「等待响应」时间重叠。
//      在同样的发起间隔下，收益来自不再串行干等 RTT。
//   3. **取消令牌 / 熔断信号**：未启动的条目立刻停止派发，已启动的让它自然结束，
//      结果里区分 `completed / failed / skipped / notStarted`，绝不静默丢数据。
//
// 本模块**不做任何 DOM / 网络调用**，`sleep` / `now` / `random` 全部可注入，
// 因此在 Node 里用假时钟就能确定性地断言并发上界与发起间隔（见 test_scheduler.mjs）。
// ============================================================

export const SCHEDULER_DEFAULTS = Object.freeze({
  // 同时处于「已发出、未返回」状态的请求数上限。
  // 2 是刻意保守的值：1 等于退回旧行为，>3 对豆瓣这种站点收益递减而风控风险上升。
  concurrency: 2,
  // 两次「请求发起」之间的最小间隔（毫秒），对应旧实现的 RATE_LIMIT_MS。
  minStartIntervalMs: 2000,
  // 抖动比例：实际间隔 = min × (1 + ratio × random())，**只加不减**。
  // 固定间隔是最容易被风控识别的特征，加正向抖动打散节奏又不会突破限速下限。
  jitterRatio: 0.25,
});

export const ITEM_STATUS = Object.freeze({
  COMPLETED: 'completed', // worker 正常返回
  FAILED: 'failed', // worker 抛错（含被判定为可重试后仍失败）
  SKIPPED: 'skipped', // 按 shouldSkip 判定无需处理（例如已 completed）
  NOT_STARTED: 'notStarted', // 取消 / 熔断导致从未派发
});

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

// ------------------------------------------------------------
// 取消令牌
// ------------------------------------------------------------

export function createCancellationToken() {
  let cancelled = false;
  let reason = '';
  const listeners = [];
  return {
    get cancelled() {
      return cancelled;
    },
    get reason() {
      return reason;
    },
    /** 幂等：重复取消保留第一次的原因，便于日志里追溯用户到底点了几次 */
    cancel(why = 'cancelled') {
      if (cancelled) return false;
      cancelled = true;
      reason = String(why);
      // 监听器异常不得影响取消本身（这是用户唯一能挣脱死循环的入口）
      for (const fn of listeners) {
        try {
          fn(reason);
        } catch (_) {
          /* ignore */
        }
      }
      return true;
    },
    onCancel(fn) {
      if (typeof fn === 'function') listeners.push(fn);
      if (cancelled) {
        try {
          fn(reason);
        } catch (_) {
          /* ignore */
        }
      }
      return () => {
        const i = listeners.indexOf(fn);
        if (i >= 0) listeners.splice(i, 1);
      };
    },
    throwIfCancelled() {
      if (cancelled) {
        const err = new Error(`cancelled:${reason}`);
        err.cancelled = true;
        throw err;
      }
    },
  };
}

// ------------------------------------------------------------
// 限速闸门
// ------------------------------------------------------------

/**
 * 决定「下一次请求最早可以在什么时刻发起」。
 *
 * 关键不变式（有单测 A.2/A.3 守着）：
 *   任意两次 schedule() 返回的 scheduledAt 之差 ≥ minStartIntervalMs
 *   抖动只增不减 → 永远不可能比配置的限速更快
 *   并发调用 schedule() 时，排队时刻依次累加，**不会有两个请求落在同一时刻**
 *
 * 这就是「并发不等于放大请求频率」的实现依据：闸门按发起时刻排队，
 * 并发只是让多个请求的响应等待时间重叠。
 */
export function createRateGate(options = {}) {
  const opts = { ...SCHEDULER_DEFAULTS, ...options };
  const random = typeof opts.random === 'function' ? opts.random : Math.random;
  const now = typeof opts.now === 'function' ? opts.now : (() => Date.now());
  const sleep = typeof opts.sleep === 'function' ? opts.sleep : defaultSleep;
  const minInterval = Math.max(0, Number(opts.minStartIntervalMs) || 0);
  const jitterRatio = Math.min(Math.max(0, Number(opts.jitterRatio) || 0), 1);

  // lastScheduledAt = 上一次**发起**的时刻；scheduledCount 兼任"是否排过队"的判定，
  // 不能用 nextAllowedAt === 0 当哨兵（测试 A.5/A.9 抓到的就是这个坑：
  // 假时钟从 0 开始时，哨兵会把第二次请求误判成"从没排过队"从而立刻放行，限速直接失效）。
  let lastScheduledAt = null;
  let scheduledCount = 0;
  let totalWaitedMs = 0;

  const schedule = () => {
    const current = now();
    const jitter = jitterRatio > 0 ? Math.round(minInterval * jitterRatio * random()) : 0;
    // 首次立即放行；之后是「距上一次发起至少 min+jitter」与「不早于当前时刻」的较大者。
    // 取 max 有两个作用：① 真实时间已经慢过闸门时不追赶、不突发（A.5）；
    // ② 绝不因为"上次排队很早"而允许两个请求落在同一时刻。
    const scheduledAt = lastScheduledAt === null ? current : Math.max(current, lastScheduledAt + minInterval + jitter);
    lastScheduledAt = scheduledAt;
    scheduledCount += 1;
    const waitMs = Math.max(0, scheduledAt - current);
    totalWaitedMs += waitMs;
    return { scheduledAt, waitMs, index: scheduledCount };
  };

  const acquire = async () => {
    const info = schedule();
    if (info.waitMs > 0) await sleep(info.waitMs);
    return info;
  };

  return {
    schedule,
    acquire,
    nextAllowedAt: () => lastScheduledAt,
    stats: () => ({ scheduledCount, totalWaitedMs, nextAllowedAt: lastScheduledAt }),
    /** 熔断/取消后把排队时刻清零：下一轮不该被上一轮的积压影响 */
    reset: () => {
      lastScheduledAt = null;
      scheduledCount = 0;
      totalWaitedMs = 0;
    },
  };
}

// ------------------------------------------------------------
// 进度计数（面板上显示 x/y 与百分比、剩余预估）
// ------------------------------------------------------------

export function createProgress(total) {
  const totalItems = Math.max(0, Number(total) || 0);
  let done = 0;
  let succeeded = 0;
  let failed = 0;
  const startedAt = Date.now();
  return {
    get total() {
      return totalItems;
    },
    get done() {
      return done;
    },
    get succeeded() {
      return succeeded;
    },
    get failed() {
      return failed;
    },
    tick(outcome) {
      done += 1;
      if (outcome === ITEM_STATUS.COMPLETED || outcome === ITEM_STATUS.SKIPPED) succeeded += 1;
      else if (outcome === ITEM_STATUS.FAILED) failed += 1;
      return done;
    },
    percent() {
      if (totalItems === 0) return 0;
      return Math.min(100, Math.round((done / totalItems) * 100));
    },
    /** 简单线性 ETA：用已完成条目的平均耗时外推剩余条目 */
    etaMs() {
      if (done === 0 || done >= totalItems) return 0;
      const avg = (Date.now() - startedAt) / done;
      return Math.round(avg * (totalItems - done));
    },
    snapshot() {
      return {
        total: totalItems,
        done,
        succeeded,
        failed,
        percent: this.percent(),
        etaMs: this.etaMs(),
      };
    },
  };
}

// ------------------------------------------------------------
// 并发池
// ------------------------------------------------------------

/**
 * @param {object} config
 * @param {Array} config.items 待处理条目（结果顺序与输入严格一致）
 * @param {(item, index) => Promise<any>} config.worker 真正的抓取函数；抛错会被记为 failed
 * @param {number} [config.concurrency] 并发上限
 * @param {object} [config.rateGate] createRateGate() 的返回值；不传则不限速
 * @param {object} [config.token] createCancellationToken() 的返回值
 * @param {() => boolean} [config.isBlocked] 熔断判定（风控），与取消等价处理但原因不同
 * @param {(item, index) => boolean} [config.shouldSkip] 返回 true 表示无需处理（透传）
 * @param {(result) => void} [config.onItemSettled] 每条结束时的回调（进度/存档节流）
 * @param {(info) => void} [config.onDispatch] 每条真正发起前的回调（用于状态栏）
 * @returns {Promise<{results: Array, stats: object}>} **永不 reject**
 */
export async function runPool(config = {}) {
  const {
    items = [],
    worker,
    concurrency = SCHEDULER_DEFAULTS.concurrency,
    rateGate = null,
    token = null,
    isBlocked = null,
    shouldSkip = null,
    onItemSettled = null,
    onDispatch = null,
    blockedReason = 'blocked',
    sleep = defaultSleep,
  } = config;

  if (typeof worker !== 'function') {
    // 配置错误不该在运行时静默：抛出来（这不属于"业务失败"，而是编程错误）
    throw new TypeError('runPool 需要 worker 函数');
  }

  const lanes = Math.max(1, Math.min(Number(concurrency) || 1, items.length || 1));
  const results = new Array(items.length);
  let cursor = 0;
  let inFlight = 0;
  let maxInFlight = 0;
  const startedAt = Date.now();
  const counters = { completed: 0, failed: 0, skipped: 0, notStarted: 0 };

  // blockedReason 允许传字符串或函数：调用方的熔断原因（如"检测到验证页"）是运行中才出现的，
  // 若在配置时求值会永远是空串。
  const resolveBlockedReason = () =>
    typeof blockedReason === 'function' ? String(blockedReason()) : String(blockedReason);

  const stopReason = () => {
    if (token && token.cancelled) return `cancelled:${token.reason}`;
    if (typeof isBlocked === 'function' && isBlocked()) return resolveBlockedReason();
    return null;
  };

  const settle = (index, result) => {
    results[index] = result;
    counters[result.status] = (counters[result.status] || 0) + 1;
    if (typeof onItemSettled === 'function') {
      try {
        onItemSettled(result, index);
      } catch (_) {
        /* 回调异常不得拖垮抓取 */
      }
    }
  };

  const laneLoop = async (laneId) => {
    while (true) {
      const reason = stopReason();
      if (reason) {
        // 本泳道退出；剩余条目由下面的补洞循环统一标为 notStarted
        break;
      }
      const index = cursor++;
      if (index >= items.length) break;
      const item = items[index];

      if (typeof shouldSkip === 'function' && shouldSkip(item, index)) {
        settle(index, { index, item, status: ITEM_STATUS.SKIPPED, value: item, reason: 'already-done' });
        continue;
      }

      let gateInfo = null;
      if (rateGate) {
        // 等待闸门期间也可能被取消：拿到额度后还要再判一次
        gateInfo = await rateGate.acquire();
        const reason2 = stopReason();
        if (reason2) {
          settle(index, {
            index,
            item,
            status: ITEM_STATUS.NOT_STARTED,
            value: item,
            reason: reason2,
            dispatchedAt: gateInfo.scheduledAt,
          });
          break;
        }
      }

      if (typeof onDispatch === 'function') {
        try {
          // 把闸门给的**发起时刻**一并交出去：调用方（日志/测试）需要逐条的 scheduledAt，
          // 而不是共享计数器里的最新值 —— 测试 D.9 一开始就是读 stats() 才出现假阴性。
          onDispatch({ item, index, laneId, scheduledAt: gateInfo ? gateInfo.scheduledAt : null, waitedMs: gateInfo ? gateInfo.waitMs : 0 });
        } catch (_) {
          /* ignore */
        }
      }

      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      const dispatchedAt = gateInfo ? gateInfo.scheduledAt : null;
      try {
        const value = await worker(item, index);
        settle(index, { index, item, status: ITEM_STATUS.COMPLETED, value, dispatchedAt });
      } catch (error) {
        // 永不向上抛：抓取失败属于业务结果，不是调度器故障。
        // 错误对象可能被序列化，这里只留字符串（旧实现直接把 Error 塞进 state 也修掉了）。
        settle(index, {
          index,
          item,
          status: ITEM_STATUS.FAILED,
          value: item,
          dispatchedAt,
          error: String((error && error.message) || error || 'unknown error'),
        });
      } finally {
        inFlight -= 1;
      }
    }
  };

  const laneCount = Math.max(1, lanes);
  await Promise.all(
    Array.from({ length: laneCount }, (_, i) => laneLoop(i)).map((p) =>
      // 泳道本身若因编程错误抛出，也要保证 runPool 不 reject（契约 S.4）
      p.catch(() => undefined),
    ),
  );

  // 补洞：泳道提前退出（取消/熔断）后未落位的槽位
  for (let i = 0; i < items.length; i++) {
    if (!results[i]) {
      results[i] = {
        index: i,
        item: items[i],
        status: ITEM_STATUS.NOT_STARTED,
        value: items[i],
        reason: stopReason() || 'not-dispatched',
      };
      counters.notStarted += 1;
    }
  }

  return {
    results,
    stats: {
      total: items.length,
      laneCount,
      maxInFlight,
      ...counters,
      elapsedMs: Date.now() - startedAt,
      stoppedReason: stopReason(),
    },
  };
}

/**
 * 便捷封装：把 runPool 的结果映射回「与输入等长的条目数组」。
 * 调用方只需要关心 status，不再自己拼 fetchStatus。
 */
export function poolResultsToItems(results, overrides = {}) {
  const { notStartedError, failedTransformer } = overrides;
  return results.map((r) => {
    if (r.status === ITEM_STATUS.COMPLETED) return r.value;
    if (r.status === ITEM_STATUS.SKIPPED) return r.item;
    if (r.status === ITEM_STATUS.FAILED) {
      const base = { ...r.item, fetchStatus: 'failed', fetchError: r.error };
      return typeof failedTransformer === 'function' ? failedTransformer(base, r) : base;
    }
    return {
      ...r.item,
      fetchStatus: 'pending',
      fetchError: typeof notStartedError === 'function' ? notStartedError(r) : notStartedError || r.reason || '未抓取',
    };
  });
}
