import { describe, expect, it } from 'vite-plus/test';
import { installTimerTracker, STORYBOOK_ANIMATION_SLEEP_MS, TRACKED_TIMER_MAX_DELAY_MS } from './timer-settle.js';

function createHost() {
  return {
    setTimeout: globalThis.setTimeout.bind(globalThis) as typeof globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout.bind(globalThis) as typeof globalThis.clearTimeout,
    queueMicrotask: globalThis.queueMicrotask.bind(globalThis),
    requestAnimationFrame: (callback: () => void) => globalThis.setTimeout(callback, 1),
  };
}

const elapsed = async (operation: Promise<unknown>) => {
  const startedAt = Date.now();
  await operation;
  return Date.now() - startedAt;
};

describe(installTimerTracker, () => {
  it('waits for short timers and the short timers they schedule', async () => {
    const host = createHost();
    const tracker = installTimerTracker(host);
    const fired: string[] = [];
    host.setTimeout(() => {
      fired.push('first');
      host.setTimeout(() => fired.push('second'), 20);
    }, 20);

    expect(tracker.pendingCount()).toBe(1);
    await tracker.settle(500);

    expect(fired).toEqual(['first', 'second']);
    expect(tracker.pendingCount()).toBe(0);
  });

  it('does not track long timers', async () => {
    const host = createHost();
    const tracker = installTimerTracker(host);
    const timer = host.setTimeout(() => {}, TRACKED_TIMER_MAX_DELAY_MS + 1);

    expect(tracker.pendingCount()).toBe(0);
    expect(await elapsed(tracker.settle(500))).toBeLessThan(80);
    host.clearTimeout(timer);
  });

  it('stops tracking a cleared timer', async () => {
    const host = createHost();
    const tracker = installTimerTracker(host);
    const timer = host.setTimeout(() => {}, 50);
    host.clearTimeout(timer);

    expect(tracker.pendingCount()).toBe(0);
    expect(await elapsed(tracker.settle(500))).toBeLessThan(40);
  });

  it("ends Storybook's sleep once the story's short timers have run", async () => {
    const host = createHost();
    const tracker = installTimerTracker(host);
    let label = 'Loading';
    host.setTimeout(() => (label = 'Ready'), 25);

    tracker.enterStorybookCompletion();
    const startedAt = Date.now();
    const sleep = new Promise<string>(resolve => host.setTimeout(() => resolve(label), STORYBOOK_ANIMATION_SLEEP_MS));
    const cap = host.setTimeout(() => {}, 5000);
    expect(tracker.pendingCount()).toBe(1);

    await expect(sleep).resolves.toBe('Ready');
    expect(Date.now() - startedAt).toBeLessThan(STORYBOOK_ANIMATION_SLEEP_MS - 20);
    host.clearTimeout(cap);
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
    const took = await elapsed(new Promise(resolve => host.setTimeout(resolve, STORYBOOK_ANIMATION_SLEEP_MS)));
    polling = false;
    expect(took).toBeGreaterThanOrEqual(STORYBOOK_ANIMATION_SLEEP_MS - 5);
    expect(took).toBeLessThan(STORYBOOK_ANIMATION_SLEEP_MS + 60);
  });

  it('tracks timers again once Storybook has yielded', async () => {
    const host = createHost();
    const tracker = installTimerTracker(host);
    tracker.enterStorybookCompletion();
    const storybookTimer = host.setTimeout(() => {}, 50);
    expect(tracker.pendingCount()).toBe(0);

    await Promise.resolve();
    const storyTimer = host.setTimeout(() => {}, 50);
    expect(tracker.pendingCount()).toBe(1);
    host.clearTimeout(storybookTimer);
    host.clearTimeout(storyTimer);
  });

  it('gives up when the budget runs out', async () => {
    const host = createHost();
    const tracker = installTimerTracker(host);
    let polling = true;
    const poll = () => {
      if (polling) host.setTimeout(poll, 10);
    };
    poll();

    const took = await elapsed(tracker.settle(60));
    polling = false;
    expect(took).toBeGreaterThanOrEqual(55);
    expect(took).toBeLessThan(200);
  });

  it('stops waiting when aborted', async () => {
    const host = createHost();
    const tracker = installTimerTracker(host);
    const timer = host.setTimeout(() => {}, 90);
    const controller = new AbortController();
    const settling = tracker.settle(500, controller.signal);
    controller.abort();

    expect(await elapsed(settling)).toBeLessThan(60);
    host.clearTimeout(timer);
  });

  it('notices a timer that is started shortly after the settle begins', async () => {
    const host = createHost();
    const tracker = installTimerTracker(host);
    let label = 'Loading';
    // An effect React flushes a moment after Storybook reports completion.
    globalThis.setTimeout(() => host.setTimeout(() => (label = 'Ready'), 20), 0);

    await tracker.settle(500);
    expect(label).toBe('Ready');
  });

  it('installs once per host', () => {
    const host = createHost();
    expect(installTimerTracker(host)).toBe(installTimerTracker(host));
  });
});
