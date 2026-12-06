import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { installTimerTracker, STORYBOOK_ANIMATION_SLEEP_MS, TRACKED_TIMER_MAX_DELAY_MS } from './timer-settle.js';

const FRAME_MS = 16;

/** A host on the fake clock; without MessageChannel, yields fall back to a 0ms timer. */
function createHost() {
  return {
    setTimeout: ((handler: () => void, timeout?: number, ...args: unknown[]) =>
      globalThis.setTimeout(handler, timeout, ...args)) as typeof globalThis.setTimeout,
    clearTimeout: ((id?: ReturnType<typeof setTimeout>) =>
      globalThis.clearTimeout(id)) as typeof globalThis.clearTimeout,
    queueMicrotask: globalThis.queueMicrotask.bind(globalThis),
    requestAnimationFrame: (callback: () => void) => globalThis.setTimeout(callback, FRAME_MS),
    cancelAnimationFrame: (handle: never) => globalThis.clearTimeout(handle),
  };
}

function track<T>(promise: Promise<T>) {
  const state = { done: false };
  void promise.then(() => {
    state.done = true;
  });
  return state;
}

describe(installTimerTracker, () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('waits for short timers and the short timers they schedule', async () => {
    const host = createHost();
    const tracker = installTimerTracker(host);
    const fired: string[] = [];
    host.setTimeout(() => {
      fired.push('first');
      host.setTimeout(() => fired.push('second'), 20);
    }, 20);
    expect(tracker.pendingCount()).toBe(1);

    const settled = track(tracker.settle(500));
    await vi.advanceTimersByTimeAsync(30);
    expect(fired).toEqual(['first']);
    expect(settled.done).toBe(false);
    await vi.advanceTimersByTimeAsync(20 + FRAME_MS + 1);
    expect(fired).toEqual(['first', 'second']);
    expect(settled.done).toBe(true);
  });

  it('does not track long timers', async () => {
    const host = createHost();
    const tracker = installTimerTracker(host);
    host.setTimeout(() => {}, TRACKED_TIMER_MAX_DELAY_MS + 1);
    expect(tracker.pendingCount()).toBe(0);

    const settled = track(tracker.settle(500));
    await vi.advanceTimersByTimeAsync(FRAME_MS + 1);
    expect(settled.done).toBe(true);
  });

  it('stops tracking a cleared timer', async () => {
    const host = createHost();
    const tracker = installTimerTracker(host);
    host.clearTimeout(host.setTimeout(() => {}, 50));
    expect(tracker.pendingCount()).toBe(0);

    const settled = track(tracker.settle(500));
    await vi.advanceTimersByTimeAsync(FRAME_MS + 1);
    expect(settled.done).toBe(true);
  });

  it('stops tracking a timer whose callback throws', async () => {
    const host = createHost();
    const tracker = installTimerTracker(host);
    host.setTimeout(() => {
      throw new Error('story bug');
    }, 10);

    await expect(vi.advanceTimersByTimeAsync(10)).rejects.toThrow('story bug');
    expect(tracker.pendingCount()).toBe(0);
  });

  it('waits another frame when a timer starts and finishes within the quiet frame', async () => {
    const host = createHost();
    const tracker = installTimerTracker(host);
    // A late effect starts a 0ms timer partway through the first quiet frame.
    globalThis.setTimeout(() => host.setTimeout(() => {}, 0), 5);

    const settled = track(tracker.settle(500));
    await vi.advanceTimersByTimeAsync(FRAME_MS + 1);
    expect(settled.done).toBe(false);
    await vi.advanceTimersByTimeAsync(FRAME_MS + 1);
    expect(settled.done).toBe(true);
  });

  it('notices a timer that is started shortly after the settle begins', async () => {
    const host = createHost();
    const tracker = installTimerTracker(host);
    let label = 'Loading';
    // An effect React flushes a moment after Storybook reports completion.
    globalThis.setTimeout(() => host.setTimeout(() => (label = 'Ready'), 20), 0);

    const settled = track(tracker.settle(500));
    await vi.advanceTimersByTimeAsync(20 + 2 * FRAME_MS + 2);
    expect(label).toBe('Ready');
    expect(settled.done).toBe(true);
  });

  it('gives up when the budget runs out', async () => {
    const host = createHost();
    const tracker = installTimerTracker(host);
    const poll = () => host.setTimeout(poll, 10);
    poll();

    const settled = track(tracker.settle(60));
    await vi.advanceTimersByTimeAsync(55);
    expect(settled.done).toBe(false);
    await vi.advanceTimersByTimeAsync(10);
    expect(settled.done).toBe(true);
  });

  it('returns as soon as it is aborted, also while waiting for a quiet frame', async () => {
    const host = createHost();
    const tracker = installTimerTracker(host);
    const controller = new AbortController();

    const settled = track(tracker.settle(500, controller.signal));
    await vi.advanceTimersByTimeAsync(1);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(settled.done).toBe(true);
  });

  it('returns as soon as it is aborted while yielding to queued tasks', async () => {
    const host = createHost();
    const tracker = installTimerTracker(host);
    const controller = new AbortController();

    const settled = track(tracker.settle(500, controller.signal));
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(settled.done).toBe(true);
  });

  it("ends Storybook's sleep once the story's short timers have run", async () => {
    const host = createHost();
    const tracker = installTimerTracker(host);
    let label = 'Loading';
    host.setTimeout(() => (label = 'Ready'), 25);

    tracker.enterStorybookCompletion();
    const labels: string[] = [];
    host.setTimeout(() => labels.push(label), STORYBOOK_ANIMATION_SLEEP_MS);
    host.setTimeout(() => {}, 5000);
    expect(tracker.pendingCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(25 + 2 * FRAME_MS);
    expect(labels).toEqual(['Ready']);
  });

  it("keeps Storybook's 100ms as the cap for a story that keeps starting timers", async () => {
    const host = createHost();
    const tracker = installTimerTracker(host);
    let polling = true;
    const poll = () => {
      if (polling) host.setTimeout(poll, 10);
    };
    poll();

    tracker.enterStorybookCompletion();
    let woke = false;
    host.setTimeout(() => (woke = true), STORYBOOK_ANIMATION_SLEEP_MS);
    await vi.advanceTimersByTimeAsync(STORYBOOK_ANIMATION_SLEEP_MS - 1);
    expect(woke).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(woke).toBe(true);
    polling = false;
  });

  it("honours clearTimeout on Storybook's shortened sleep", async () => {
    const host = createHost();
    const tracker = installTimerTracker(host);
    tracker.enterStorybookCompletion();
    let woke = false;
    const sleep = host.setTimeout(() => (woke = true), STORYBOOK_ANIMATION_SLEEP_MS);
    host.clearTimeout(sleep);

    await vi.advanceTimersByTimeAsync(2 * STORYBOOK_ANIMATION_SLEEP_MS);
    expect(woke).toBe(false);
  });

  it('tracks timers again once Storybook has yielded', async () => {
    const host = createHost();
    const tracker = installTimerTracker(host);
    tracker.enterStorybookCompletion();
    host.setTimeout(() => {}, 50);
    expect(tracker.pendingCount()).toBe(0);

    await Promise.resolve();
    host.setTimeout(() => {}, 50);
    expect(tracker.pendingCount()).toBe(1);
  });

  it('installs once per host', () => {
    const host = createHost();
    expect(installTimerTracker(host)).toBe(installTimerTracker(host));
  });
});
