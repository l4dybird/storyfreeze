/**
 * Storybook sleeps a fixed 100ms when a render reaches its `completing` phase,
 * before it checks for running animations and runs afterEach hooks. StoryFreeze
 * ends that sleep as soon as what it used to absorb has happened: the timers of
 * up to TRACKED_TIMER_MAX_DELAY_MS the story started, including ones they start
 * in turn, have run. The sleep never lasts longer than Storybook's 100ms, and if
 * Storybook stops scheduling it the way this expects, it simply runs in full.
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
   * until a pass finds nothing pending and no timer activity for one frame, or
   * the budget runs out. Yielding first matters: React flushes effects and
   * re-renders in scheduler tasks, so the timer an effect starts, or the render
   * a timer callback triggers, can land just after Storybook reports the render
   * as complete.
   */
  settle(budgetMs: number, signal?: AbortSignal): Promise<void>;
};

type TimerHost = {
  setTimeout: typeof globalThis.setTimeout;
  clearTimeout: typeof globalThis.clearTimeout;
  queueMicrotask?: typeof globalThis.queueMicrotask;
  requestAnimationFrame?: (callback: () => void) => unknown;
  cancelAnimationFrame?: (handle: never) => void;
  MessageChannel?: typeof MessageChannel;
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
  /** Cancels a shortened Storybook sleep, keyed by the id its setTimeout returned. */
  const shortenedSleeps = new Map<unknown, () => void>();
  /** Bumped whenever a tracked timer starts or ends, so a quiet frame can be told from a busy one. */
  let activity = 0;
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
      const Channel = host.MessageChannel;
      if (typeof Channel !== 'function') {
        nativeSetTimeout(resolve, 0);
        return;
      }
      const channel = new Channel();
      channel.port1.onmessage = () => {
        channel.port1.close();
        channel.port2.close();
        resolve();
      };
      channel.port2.postMessage(undefined);
    });

  const nextFrame = (timeoutMs: number, signal?: AbortSignal) =>
    new Promise<void>(resolve => {
      const frame: { done: boolean; handle?: unknown; timer?: unknown } = { done: false };
      const finish = () => {
        if (frame.done) return;
        frame.done = true;
        nativeClearTimeout(frame.timer as never);
        if (frame.handle !== undefined) host.cancelAnimationFrame?.(frame.handle as never);
        signal?.removeEventListener('abort', finish);
        resolve();
      };
      if (typeof host.requestAnimationFrame === 'function') {
        frame.handle = host.requestAnimationFrame(() => {
          frame.handle = undefined;
          finish();
        });
      }
      frame.timer = nativeSetTimeout(finish, Math.max(0, Math.min(timeoutMs, FRAME_FALLBACK_MS)));
      signal?.addEventListener('abort', finish, { once: true });
      if (signal?.aborted) finish();
    });

  const settle = async (budgetMs: number, signal?: AbortSignal) => {
    const startedAt = Date.now();
    const remaining = () => budgetMs - (Date.now() - startedAt);
    const stop = () => !!signal?.aborted || remaining() <= 0;
    while (!stop()) {
      await yieldToQueuedTasks();
      if (stop()) return;
      if (pending.size > 0) {
        await waitForPendingTimers(remaining(), signal);
        continue;
      }
      // Quiet for one frame: an effect that React flushed a little late has
      // had its chance to start a timer by now, and a timer that started and
      // finished within the frame still counts as activity.
      const before = activity;
      await nextFrame(remaining(), signal);
      if (pending.size === 0 && activity === before) return;
    }
  };

  // Storybook's sleep: keep its 100ms as the cap, end it early once the story's
  // short timers have run, and honour clearTimeout on the id it returns.
  const shortenedStorybookSleep = (handler: Callback, timeout: number, args: unknown[]) => {
    const controller = new AbortController();
    const sleep: { done: boolean; timer?: unknown } = { done: false };
    const end = () => {
      if (sleep.done) return false;
      sleep.done = true;
      controller.abort();
      nativeClearTimeout(sleep.timer as never);
      shortenedSleeps.delete(sleep.timer);
      return true;
    };
    const wake = () => {
      if (end()) handler.apply(host, args);
    };
    sleep.timer = nativeSetTimeout(wake, timeout);
    shortenedSleeps.set(sleep.timer, end);
    void settle(timeout, controller.signal).then(wake);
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
          activity += 1;
          notifyIfIdle();
        }
      },
      timeout,
      ...args,
    );
    pending.add(id);
    activity += 1;
    return id;
  };
  const trackedClearTimeout = function (id?: unknown) {
    shortenedSleeps.get(id)?.();
    if (pending.delete(id)) {
      activity += 1;
      notifyIfIdle();
    }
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
