import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { CaptureReportRecorder } from './capture-report.js';
import { FileSystem } from './file.js';
import { Logger } from './logger.js';
import { assignStories, CaptureQueue, createScreenshotService, type ScreenshotWorker } from './screenshot-service.js';
import type { Story } from './story.js';
import type { MainOptions } from './types.js';

const story = (id: string, viewportProfileHint?: string, estimatedCostMs?: number): Story => ({
  id,
  kind: 'Example',
  story: id,
  version: 'v5',
  ...(viewportProfileHint ? { viewportProfileHint } : {}),
  ...(estimatedCostMs === undefined ? {} : { estimatedCostMs }),
});

describe(createScreenshotService, () => {
  const roots: string[] = [];

  async function output(parallel = 4) {
    const outDir = await fs.mkdtemp(path.join(os.tmpdir(), 'storyfreeze-service-'));
    roots.push(outDir);
    return new FileSystem({ outDir, flat: false, parallel } as MainOptions);
  }

  afterEach(async () => {
    await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true })));
  });

  it('balances viewport groups while keeping each group intact', () => {
    const assignments = assignStories(
      [story('mobile-b', 'mobile'), story('desktop-b', 'desktop'), story('mobile-a', 'mobile'), story('plain')],
      2,
    );
    expect(assignments.map(lane => lane.map(item => item.id))).toEqual([
      ['mobile-a', 'mobile-b'],
      ['plain', 'desktop-b'],
    ]);
  });

  it('uses estimated cost when balancing whole viewport groups', () => {
    // Two three-viewport stories cost as much as six plain ones. The expensive
    // group remains intact, while the cheaper group is placed on the other lane.
    const assignments = assignStories(
      [
        story('wide-a', 'wide', 1500),
        story('wide-b', 'wide', 1500),
        story('plain-a', 'plain'),
        story('plain-b', 'plain'),
        story('plain-c', 'plain'),
      ],
      2,
    );
    const lanes = assignments.map(lane => lane.map(item => item.id));
    expect(lanes).toEqual([
      ['wide-a', 'wide-b'],
      ['plain-a', 'plain-b', 'plain-c'],
    ]);
  });

  it('leaves a single viewport group intact for deterministic runtime stealing', () => {
    const assignments = assignStories([story('a'), story('b'), story('c', undefined, 2000)], 2);
    expect(assignments.map(lane => lane.map(item => item.id))).toEqual([['a', 'b', 'c'], []]);
  });

  it('falls back to the default estimate for a group without cost hints', () => {
    const assignments = assignStories(
      [story('hinted', 'wide', 900), story('plain-a', 'plain'), story('plain-b', 'plain')],
      2,
    );
    // 900 outweighs a single default 500, but not two of them.
    expect(assignments.map(lane => lane.map(item => item.id))).toEqual([['plain-a', 'plain-b'], ['hinted']]);
  });

  it('adds discovered variants to the same worker before its next story', async () => {
    const calls: string[] = [];
    const worker: ScreenshotWorker = {
      screenshot: vi.fn(async (_requestId, currentStory, variantKey) => {
        calls.push(`${currentStory.id}:${variantKey.keys.join('/') || 'default'}`);
        return {
          buffer: Buffer.from(calls.at(-1)!),
          succeeded: true,
          variantKeysToPush: variantKey.isDefault
            ? [
                { isDefault: false, keys: ['focused'] },
                { isDefault: false, keys: ['clicked'] },
              ]
            : [],
        };
      }),
    };
    const captured = await createScreenshotService({
      workers: [worker],
      stories: [story('a'), story('b')],
      fileSystem: await output(1),
      logger: new Logger('silent'),
      forwardConsoleLogs: false,
    }).execute();
    expect(captured).toBe(6);
    expect(calls.slice(0, 4)).toEqual(['a:default', 'a:focused', 'a:clicked', 'b:default']);
  });

  it('retries on the owning worker without duplicating the output', async () => {
    let attempts = 0;
    const worker: ScreenshotWorker = {
      screenshot: vi.fn(async () => ({
        buffer: attempts++ === 0 ? null : Buffer.from('ok'),
        succeeded: attempts > 1,
        variantKeysToPush: [],
      })),
    };
    await expect(
      createScreenshotService({
        workers: [worker],
        stories: [story('retry')],
        fileSystem: await output(1),
        logger: new Logger('silent'),
        forwardConsoleLogs: false,
      }).execute(),
    ).resolves.toBe(1);
    expect(worker.screenshot).toHaveBeenCalledTimes(2);
  });

  it('counts and logs a screenshot only once its background write has landed', async () => {
    const fileSystem = await output(1);
    let releaseWrite = () => {};
    const writeReleased = new Promise<void>(resolve => (releaseWrite = resolve));
    const realBegin = fileSystem.beginSaveScreenshot.bind(fileSystem);
    vi.spyOn(fileSystem, 'beginSaveScreenshot').mockImplementation((...args) => {
      const started = realBegin(...args);
      return { outputPath: started.outputPath, written: writeReleased.then(() => started.written) };
    });
    const logger = new Logger('normal');
    const logged: string[] = [];
    vi.spyOn(logger, 'log').mockImplementation((...message) => void logged.push(message.join(' ')));

    const worker: ScreenshotWorker = {
      screenshot: vi.fn(async () => ({ buffer: Buffer.from('png'), succeeded: true, variantKeysToPush: [] })),
    };
    const running = createScreenshotService({
      workers: [worker],
      stories: [story('deferred')],
      fileSystem,
      logger,
      forwardConsoleLogs: false,
    }).execute();

    // The capture loop has finished while the write is still outstanding, so
    // nothing may have been reported as stored yet.
    await vi.waitFor(() => expect(worker.screenshot).toHaveBeenCalledOnce());
    expect(logged.filter(line => line.includes('Screenshot stored'))).toHaveLength(0);

    releaseWrite();
    await expect(running).resolves.toBe(1);
    expect(logged.filter(line => line.includes('Screenshot stored'))).toHaveLength(1);
  });

  it('fails the run and stops every worker when a background write rejects', async () => {
    const fileSystem = await output(2);
    vi.spyOn(fileSystem, 'beginSaveScreenshot').mockImplementation((kind, storyName, suffix) => ({
      outputPath: `${kind}/${storyName}${suffix.join('_')}.png`,
      written: Promise.reject(new Error('disk full')),
    }));
    const captures: string[] = [];
    const worker: ScreenshotWorker = {
      screenshot: vi.fn(async (_requestId, currentStory) => {
        captures.push(currentStory.id);
        return { buffer: Buffer.from('png'), succeeded: true, variantKeysToPush: [] };
      }),
    };

    await expect(
      createScreenshotService({
        workers: [worker],
        stories: [story('a'), story('b'), story('c'), story('d'), story('e')],
        fileSystem,
        logger: new Logger('silent'),
        forwardConsoleLogs: false,
      }).execute(),
    ).rejects.toThrow('disk full');
    // Fail-stop: the queue is stopped as soon as the first write rejects rather
    // than after every story has been captured.
    expect(captures.length).toBeLessThan(5);
  });

  it('fails instead of hanging when success bookkeeping throws', async () => {
    const logger = new Logger('normal');
    vi.spyOn(logger, 'log').mockImplementation(() => {
      throw new Error('log failed');
    });
    const worker: ScreenshotWorker = {
      screenshot: vi.fn(async () => ({ buffer: Buffer.from('png'), succeeded: true, variantKeysToPush: [] })),
    };

    await expect(
      createScreenshotService({
        workers: [worker],
        stories: [story('logging')],
        fileSystem: await output(1),
        logger,
        forwardConsoleLogs: false,
      }).execute(),
    ).rejects.toThrow('log failed');
  });

  it('stops assignment after the first failure and drains the other in-flight worker', async () => {
    let markSecondStarted = () => {};
    const secondStarted = new Promise<void>(resolve => (markSecondStarted = resolve));
    let releaseSecond = () => {};
    const secondReleased = new Promise<void>(resolve => (releaseSecond = resolve));
    const calls: string[] = [];
    const first: ScreenshotWorker = {
      screenshot: vi.fn(async (_requestId, currentStory) => {
        calls.push(currentStory.id);
        await secondStarted;
        throw new Error('first failed');
      }),
    };
    const second: ScreenshotWorker = {
      screenshot: vi.fn(async (_requestId, currentStory) => {
        calls.push(currentStory.id);
        markSecondStarted();
        await secondReleased;
        return { buffer: Buffer.from('in-flight'), succeeded: true, variantKeysToPush: [] };
      }),
    };
    const running = createScreenshotService({
      workers: [first, second],
      stories: [story('a'), story('b'), story('c'), story('d')],
      fileSystem: await output(2),
      logger: new Logger('silent'),
      forwardConsoleLogs: false,
    }).execute();
    await secondStarted;
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    releaseSecond();
    await expect(running).rejects.toThrow('first failed');
    expect(calls.sort()).toEqual(['a', 'd']);
  });
  it('records every attempt outcome with worker phases and output write time', async () => {
    const fileSystem = await output(1);
    const outDir = roots.at(-1)!;
    const recorder = new CaptureReportRecorder('0.0.0-test', {}, outDir);
    const outcomes = new Map<string, number>();
    const worker: ScreenshotWorker = {
      screenshot: vi.fn(async (_requestId, currentStory, _variantKey, _retryCount, _logger, _console, _fs, phases) => {
        const count = (outcomes.get(currentStory.id) ?? 0) + 1;
        outcomes.set(currentStory.id, count);
        phases!.story = 1;
        if (currentStory.id === 'flaky' && count === 1) {
          return { buffer: null, succeeded: false, variantKeysToPush: [] };
        }
        if (currentStory.id === 'skipped') return { buffer: null, succeeded: true, variantKeysToPush: [] };
        phases!.screenshot = 2;
        return { buffer: Buffer.from(currentStory.id), succeeded: true, variantKeysToPush: [] };
      }),
    };

    await expect(
      createScreenshotService({
        workers: [worker],
        stories: [story('flaky'), story('skipped')],
        fileSystem,
        logger: new Logger('silent'),
        forwardConsoleLogs: false,
        recorder,
      }).execute(),
    ).resolves.toBe(1);

    const report = recorder.build('succeeded');
    expect(report.summary).toEqual({ attempts: 3, captured: 1, skipped: 1, retried: 1, failed: 0 });
    expect(report.attempts.map(item => [item.storyId, item.retryCount, item.outcome])).toEqual([
      ['flaky', 0, 'retried'],
      ['flaky', 1, 'captured'],
      ['skipped', 0, 'skipped'],
    ]);
    const captured = report.attempts.find(item => item.outcome === 'captured')!;
    expect(captured.output).toBe('Example/flaky.png');
    expect(captured.phases).toMatchObject({ story: 1, screenshot: 2 });
    expect(captured.phases.write).toBeGreaterThanOrEqual(0);
  });

  it('records a capture as failed when its background PNG write fails', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'storyfreeze-service-'));
    roots.push(root);
    const blocker = path.join(root, 'not-a-directory');
    await fs.writeFile(blocker, '');
    const recorder = new CaptureReportRecorder('0.0.0-test', {}, blocker);
    const worker: ScreenshotWorker = {
      screenshot: vi.fn(async () => ({ buffer: Buffer.from('png'), succeeded: true, variantKeysToPush: [] })),
    };
    await expect(
      createScreenshotService({
        workers: [worker],
        stories: [story('unwritable')],
        fileSystem: new FileSystem({ outDir: blocker, flat: false, parallel: 1 } as MainOptions),
        logger: new Logger('silent'),
        forwardConsoleLogs: false,
        recorder,
      }).execute(),
    ).rejects.toThrow();
    const [attempt] = recorder.build('failed').attempts;
    expect(attempt).toMatchObject({ storyId: 'unwritable', outcome: 'failed' });
    expect(attempt.error).toBeTruthy();
    expect(attempt).not.toHaveProperty('output');
    expect(attempt.phases.write).toBeGreaterThanOrEqual(0);
  });

  it('records the failing attempt before stopping the run', async () => {
    const recorder = new CaptureReportRecorder('0.0.0-test', {}, 'unused');
    const worker: ScreenshotWorker = {
      screenshot: vi.fn(async () => {
        throw new Error('render exploded');
      }),
    };
    await expect(
      createScreenshotService({
        workers: [worker],
        stories: [story('broken')],
        fileSystem: await output(1),
        logger: new Logger('silent'),
        forwardConsoleLogs: false,
        recorder,
      }).execute(),
    ).rejects.toThrow('render exploded');
    expect(recorder.build('failed').attempts).toMatchObject([
      { storyId: 'broken', outcome: 'failed', error: 'render exploded' },
    ]);
  });
});

describe(CaptureQueue, () => {
  const root = (id: string): Story => ({ id, kind: 'Bench', story: id, version: 'v5' });
  const variant = (keys: string[], emulationClass?: string) => ({
    isDefault: false,
    keys,
    ...(emulationClass ? { emulationClass } : {}),
  });
  const label = (request: { story: Story; variantKey: { keys: string[] }; retryCount: number }) =>
    `${request.story.id}${request.variantKey.keys.length ? `/${request.variantKey.keys.join('+')}` : ''}${
      request.retryCount ? `#${request.retryCount}` : ''
    }`;

  /**
   * Runs one worker to completion. Roots report the desktop class and push the
   * given variants; variants report their own class, as CapturingBrowser does.
   */
  function drain(queue: CaptureQueue, workerId: number, variantsByStory: Record<string, ReturnType<typeof variant>[]>) {
    const order: string[] = [];
    let classChanges = 0;
    let current: string | undefined;
    for (let request = queue.take(workerId); request; request = queue.take(workerId)) {
      order.push(label(request));
      const actual = request.variantKey.emulationClass ?? 'desktop';
      if (current !== undefined && actual !== current) classChanges += 1;
      current = actual;
      queue.observeClass(workerId, actual);
      if (request.variantKey.keys.length === 0) {
        queue.enqueueVariants(workerId, request.story, variantsByStory[request.story.id] ?? []);
      }
      queue.complete();
    }
    return { order, classChanges };
  }

  it('batches a worker by emulation class so it changes class once', () => {
    const queue = new CaptureQueue([[root('a'), root('b')]]);
    const result = drain(queue, 0, {
      a: [
        variant(['L'], 'desktop'),
        variant(['S'], 'mobile'),
        variant(['L', 'hover'], 'desktop'),
        variant(['S', 'hover'], 'mobile'),
      ],
      b: [variant(['L'], 'desktop'), variant(['S'], 'mobile')],
    });
    expect(result.order).toEqual(['a', 'a/L', 'a/L+hover', 'b', 'b/L', 'b/S', 'a/S', 'a/S+hover']);
    expect(result.classChanges).toBe(1);
    expect(queue.isDrained()).toBe(true);
  });

  it('keeps the definition order when no variant class is known', () => {
    const queue = new CaptureQueue([[root('a'), root('b')]]);
    const result = drain(queue, 0, {
      a: [variant(['L']), variant(['S']), variant(['L', 'hover'])],
      b: [variant(['S'])],
    });
    expect(result.order).toEqual(['a', 'a/L', 'a/S', 'a/L+hover', 'b', 'b/S']);
  });

  it('steals work in its own class before changing class', () => {
    const queue = new CaptureQueue([[root('a')], []]);
    const first = queue.take(0)!;
    queue.observeClass(0, 'desktop');
    queue.enqueueVariants(0, first.story, [
      variant(['L'], 'desktop'),
      variant(['S'], 'mobile'),
      variant(['L', 'hover'], 'desktop'),
      variant(['S', 'hover'], 'mobile'),
    ]);
    queue.complete();

    // Worker 1 is in the mobile class: it steals mobile work from the end of
    // worker 0's lane and leaves the desktop work to worker 0.
    queue.observeClass(1, 'mobile');
    expect(label(queue.take(1)!)).toBe('a/S+hover');
    queue.complete();
    expect(label(queue.take(1)!)).toBe('a/S');
    queue.complete();
    expect(label(queue.take(0)!)).toBe('a/L');
    queue.complete();
    // With no mobile work left anywhere, worker 1 takes desktop work.
    expect(label(queue.take(1)!)).toBe('a/L+hover');
    queue.complete();
    expect(queue.isDrained()).toBe(true);
  });

  it('retries a failed request next, in a fresh context, before batching resumes', () => {
    const queue = new CaptureQueue([[root('a')]]);
    const first = queue.take(0)!;
    queue.observeClass(0, 'desktop');
    queue.enqueueVariants(0, first.story, [variant(['S'], 'mobile'), variant(['L'], 'desktop')]);
    queue.complete();

    const desktop = queue.take(0)!;
    expect(label(desktop)).toBe('a/L');
    queue.complete();
    const mobile = queue.take(0)!;
    expect(label(mobile)).toBe('a/S');
    // The attempt failed; CapturingBrowser restarted the context. The retry runs
    // next with the next retry count, whatever class the worker was in.
    queue.retry(0, mobile);
    const retried = queue.take(0)!;
    expect(label(retried)).toBe('a/S#1');
    expect(retried.variantKey).toEqual(mobile.variantKey);
    queue.complete();
    expect(queue.isDrained()).toBe(true);
  });

  it('does not enqueue a variant twice when it is stolen and pushed again', () => {
    const queue = new CaptureQueue([[root('a')]]);
    const first = queue.take(0)!;
    queue.enqueueVariants(0, first.story, [variant(['S'], 'mobile')]);
    queue.enqueueVariants(0, first.story, [variant(['S'], 'mobile')]);
    queue.complete();
    expect(label(queue.take(0)!)).toBe('a/S');
    queue.complete();
    expect(queue.take(0)).toBeUndefined();
  });
});
