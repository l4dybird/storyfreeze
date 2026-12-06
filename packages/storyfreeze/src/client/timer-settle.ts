/**
 * Storybook sleeps a fixed 100ms when a render reaches its `completing` phase,
 * before it checks for running animations and runs afterEach hooks. StoryFreeze
 * ends that sleep as soon as what it used to absorb has happened: the timers of
 * up to TRACKED_TIMER_MAX_DELAY_MS the story started, including ones they start
 * in turn, have run. The sleep never lasts longer than Storybook's 100ms.
 */
export const TRACKED_TIMER_MAX_DELAY_MS = 100;
/** The delay of Storybook's sleep before it checks for animations. */
export const STORYBOOK_ANIMATION_SLEEP_MS = 100;
const FRAME_FALLBACK_MS = 16;

export type TimerTracker = {
  pendingCount(): number;
  /**
   * Called when Storybook reports `completing`. Until the current task yields
   * to microtasks, the timers scheduled are Storybook's: they are not tracked,
   * and its fixed animation sleep ends once the story's short timers settle.
   */
  enterStorybookCompletion(): void;
  /**
   * Let already queued tasks run, then wait for tracked timers, and repeat
   * until a pass finds nothing pending or the budget runs out. Yielding first
   * matters: React flushes effects and re-renders in scheduler tasks, so the
   * timer an effect starts, or the render a timer callback triggers, can land
   * just after Storybook reports the render as complete.
   */
  settle(budgetMs: number, signal?: AbortSignal): Promise<void>;
};

type TimerHost = {
  setTimeout: typeof globalThis.setTimeout;
  clearTimeout: typeof globalThis.clearTimeout;
  queueMicrotask?: typeof globalThis.queueMicrotask;
  requestAnimationFrame?: (callback: () => void) => unknown;
  __STORYFREEZE_TIMER_TRACKER__?: TimerTracker;
};

type Callback = (...args: unknown[]) => unknown;

export function installTimerTracker(host: TimerHost): TimerTracker {
  const installed = host.__STORYFREEZE_TIMER_TRACKER__;
  if (installed) return installed;

  const nativeSetTimeout = host.setTimeout.bind(host);
  const nativeClearTimeout = host.clearTimeout.bind(host);
  const enqueueMicrotask = host.queueMicrotask
    ? host.queueMicrotask.bind(host)
    : (callback: () => void) => void Promise.resolve().then(callback);
  const pending = new Set<unknown>();
  const idleListeners = new Set<() => void>();
  let inStorybookCompletion = false;

  const notifyIfIdle = () => {
    if (pending.size > 0) return;
    for (const listener of Array.from(idleListeners)) listener();
  };

  const waitForPendingTimers = (budgetMs: number, signal?: AbortSignal) => {
    if (pending.size === 0 || budgetMs <= 0 || signal?.aborted) return Promise.resolve();
    return new Promise<void>(resolve => {
      const budget: { timer?: unknown } = {};
      const finish = () => {
        idleListeners.delete(finish);
        nativeClearTimeout(budget.timer as never);
        signal?.removeEventListener('abort', finish);
        resolve();
      };
      budget.timer = nativeSetTimeout(finish, budgetMs);
      idleListeners.add(finish);
      signal?.addEventListener('abort', finish, { once: true });
    });
  };

  const yieldToQueuedTasks = () =>
    new Promise<void>(resolve => {
      if (typeof MessageChannel === 'function') {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => {
          channel.port1.close();
          resolve();
        };
        channel.port2.postMessage(undefined);
      } else {
        nativeSetTimeout(resolve, 0);
      }
    });

  const nextFrame = (timeoutMs: number) =>
    new Promise<void>(resolve => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      if (typeof host.requestAnimationFrame === 'function') host.requestAnimationFrame(finish);
      nativeSetTimeout(finish, Math.max(0, Math.min(timeoutMs, FRAME_FALLBACK_MS)));
    });

  const settle = async (budgetMs: number, signal?: AbortSignal) => {
    const startedAt = Date.now();
    const remaining = () => budgetMs - (Date.now() - startedAt);
    while (!signal?.aborted && remaining() > 0) {
      await yieldToQueuedTasks();
      if (pending.size > 0) {
        await waitForPendingTimers(remaining(), signal);
        continue;
      }
      // Quiet for one frame: an effect that React flushed a little late has
      // had its chance to start a timer by now.
      await nextFrame(remaining());
      if (pending.size === 0) return;
    }
  };

  // Storybook's sleep: keep its 100ms as the cap, and end it early once the
  // story's short timers have run.
  const shortenedStorybookSleep = (handler: Callback, timeout: number, args: unknown[]) => {
    const sleep: { done: boolean; timer?: unknown } = { done: false };
    const wake = () => {
      if (sleep.done) return;
      sleep.done = true;
      nativeClearTimeout(sleep.timer as never);
      handler.apply(host, args);
    };
    sleep.timer = nativeSetTimeout(wake, timeout);
    void settle(timeout).then(wake);
    return sleep.timer;
  };

  const trackedSetTimeout = function (handler: unknown, timeout?: number, ...args: unknown[]) {
    const delay = Number(timeout) || 0;
    if (inStorybookCompletion) {
      return delay === STORYBOOK_ANIMATION_SLEEP_MS && typeof handler === 'function'
        ? shortenedStorybookSleep(handler as Callback, delay, args)
        : nativeSetTimeout(handler as never, timeout, ...args);
    }
    if (typeof handler !== 'function' || delay > TRACKED_TIMER_MAX_DELAY_MS) {
      return nativeSetTimeout(handler as never, timeout, ...args);
    }
    const id: unknown = nativeSetTimeout(
      (...callbackArgs: unknown[]) => {
        try {
          (handler as Callback).apply(host, callbackArgs);
        } finally {
          // Timers the callback scheduled are already pending, so a chain of
          // short timers keeps the tracker busy until its last link has run.
          pending.delete(id);
          notifyIfIdle();
        }
      },
      timeout,
      ...args,
    );
    pending.add(id);
    return id;
  };
  const trackedClearTimeout = function (id?: unknown) {
    if (pending.delete(id)) notifyIfIdle();
    return nativeClearTimeout(id as never);
  };

  host.setTimeout = trackedSetTimeout as unknown as typeof globalThis.setTimeout;
  host.clearTimeout = trackedClearTimeout as typeof globalThis.clearTimeout;

  const tracker: TimerTracker = {
    pendingCount: () => pending.size,
    enterStorybookCompletion() {
      if (inStorybookCompletion) return;
      inStorybookCompletion = true;
      enqueueMicrotask(() => {
        inStorybookCompletion = false;
      });
    },
    settle,
  };
  host.__STORYFREEZE_TIMER_TRACKER__ = tracker;
  return tracker;
}
