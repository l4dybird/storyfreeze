import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { Logger } from './logger.js';
import { bootCaptureWorkers, filterStories, main, type CaptureWorker } from './main.js';
import type { MainOptions } from './types.js';

describe(filterStories, () => {
  const stories = [
    { id: 'button--primary', title: 'Button', name: 'Primary' },
    { id: 'button--secondary', title: 'Button', name: 'Secondary' },
    { id: 'form--input', title: 'Form', name: 'Input' },
  ];

  it('applies include and exclude patterns without changing deterministic index order', () => {
    expect(filterStories(stories, ['Button/**'], ['**/Secondary']).map(story => story.id)).toEqual(['button--primary']);
  });
});

describe(bootCaptureWorkers, () => {
  it('starts closing immediately after the first failure and drains delayed boots', async () => {
    const events: string[] = [];
    let release = () => {};
    const delayed = new Promise<void>(resolve => (release = resolve));
    const failingWorker = {
      boot: vi.fn(async () => Promise.reject(new Error('first failed'))),
      close: vi.fn(async () => {}),
    };
    const delayedWorker = {
      boot: vi.fn(async () => {
        await delayed;
        events.push('boot completed');
        return delayedWorker;
      }),
      close: vi.fn(async () => {
        events.push('close started');
        await delayed;
        events.push('close completed');
      }),
    };
    const workers = [failingWorker, delayedWorker];
    const booting = bootCaptureWorkers(workers);
    await vi.waitFor(() => expect(workers[1].close).toHaveBeenCalledOnce());
    expect(events).toEqual(['close started']);
    release();
    await expect(booting).rejects.toThrow('first failed');
    expect(workers.every(worker => worker.close.mock.calls.length === 1)).toBe(true);
    expect(events).toEqual(['close started', 'boot completed', 'close completed']);
  });

  it('starts closing immediately when startup is aborted and then drains every boot', async () => {
    const controller = new AbortController();
    const events: string[] = [];
    const releases: Array<() => void> = [];
    const workers = [0, 1].map(index => {
      let release = () => {};
      const delayed = new Promise<void>(resolve => (release = resolve));
      releases.push(release);
      const worker = {
        boot: vi.fn(async (_options, signal?: AbortSignal) => {
          if (signal?.aborted) throw signal.reason;
          return new Promise<typeof worker>((resolve, reject) => {
            const onAbort = () => reject(signal?.reason);
            signal?.addEventListener('abort', onAbort, { once: true });
            void delayed.then(() => {
              signal?.removeEventListener('abort', onAbort);
              if (signal?.aborted) return;
              events.push(`boot ${index}`);
              resolve(worker);
            });
          });
        }),
        close: vi.fn(async () => {
          events.push(`close ${index}`);
          await delayed;
        }),
      };
      return worker;
    });
    const booting = bootCaptureWorkers(workers, controller.signal);
    const rejection = expect(booting).rejects.toThrow('cancelled');
    controller.abort(new Error('cancelled'));
    await vi.waitFor(() => expect(workers.every(worker => worker.close.mock.calls.length === 1)).toBe(true));
    expect(events).toEqual(['close 0', 'close 1']);
    releases.forEach(release => release());
    await rejection;
    expect(workers.every(worker => worker.close.mock.calls.length === 1)).toBe(true);
    expect(events).toEqual(['close 0', 'close 1']);
    expect(workers.every(worker => worker.boot.mock.calls[0][1] === controller.signal)).toBe(true);
    expect(releases).toHaveLength(2);
  });
});

describe('main capture report', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    await Promise.all(cleanups.splice(0).map(cleanup => cleanup()));
  });

  async function fixture() {
    const index = {
      v: 5,
      entries: {
        'button--primary': { type: 'story', id: 'button--primary', title: 'Button', name: 'Primary' },
        'button--docs': { type: 'docs', id: 'button--docs', title: 'Button', name: 'Docs' },
        'form--input': { type: 'story', id: 'form--input', title: 'Form', name: 'Input' },
      },
    };
    const server = http.createServer((request, response) => {
      if (request.url?.startsWith('/index.json')) {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(index));
        return;
      }
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end('<!doctype html>');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'storyfreeze-main-'));
    cleanups.push(
      () => new Promise<void>(resolve => server.close(() => resolve())),
      () => fs.rm(root, { recursive: true, force: true }),
    );
    const options = {
      serverOptions: { storybookUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` },
      outDir: path.join(root, 'shots'),
      flat: false,
      include: [],
      exclude: [],
      delay: 0,
      viewports: ['800x600'],
      parallel: 2,
      shard: { shardNumber: 1, totalShards: 1, strategy: 'cost' },
      captureTimeout: 5_000,
      captureMaxRetryCount: 1,
      disableCssAnimation: true,
      disableWaitAssets: false,
      forwardConsoleLogs: false,
      chromiumChannel: '*',
      chromiumPath: '',
      launchOptions: {},
      logger: new Logger('silent'),
      reportPath: path.join(root, 'reports', 'run.json'),
    } as MainOptions;
    return { root, options };
  }

  function fakeWorker(screenshot: CaptureWorker['screenshot']): CaptureWorker {
    const worker: CaptureWorker = {
      executablePath: '/fake/chromium',
      boot: vi.fn(async () => worker),
      close: vi.fn(async () => {}),
      screenshot,
    };
    return worker;
  }

  it('writes a succeeded report with run stages and story counts', async () => {
    const { options } = await fixture();
    const captured = await main(options, {
      createCaptureWorker: () =>
        fakeWorker(async (_requestId, story, _variantKey, _retryCount, _logger, _console, _fs, phases) => {
          phases!.story = 3;
          return { buffer: Buffer.from(story.id), succeeded: true, variantKeysToPush: [] };
        }),
    });
    expect(captured).toBe(2);

    const report = JSON.parse(await fs.readFile(options.reportPath!, 'utf8'));
    expect(report).toMatchObject({
      schemaVersion: 1,
      status: 'succeeded',
      options: { parallel: 2, shard: '1/1', storybookUrl: options.serverOptions.storybookUrl },
      environment: { chromium: '/fake/chromium' },
      stories: { indexed: 2, matched: 2, assigned: 2 },
      summary: { attempts: 2, captured: 2, skipped: 0, retried: 0, failed: 0 },
    });
    expect(Object.keys(report.durations).sort()).toEqual([
      'bootMs',
      'captureMs',
      'connectMs',
      'disposeMs',
      'indexMs',
      'totalMs',
    ]);
    expect(report.attempts.map((item: { output: string }) => item.output).sort()).toEqual([
      'Button/Primary.png',
      'Form/Input.png',
    ]);
  });

  it('writes a failed report and still surfaces the capture error', async () => {
    const { options } = await fixture();
    await expect(
      main(options, {
        createCaptureWorker: () =>
          fakeWorker(async () => {
            throw new Error('render exploded');
          }),
      }),
    ).rejects.toThrow('render exploded');
    const report = JSON.parse(await fs.readFile(options.reportPath!, 'utf8'));
    expect(report).toMatchObject({ status: 'failed', error: 'render exploded' });
    expect(report.summary.failed).toBeGreaterThanOrEqual(1);
  });

  it('fails an otherwise successful run when the requested report cannot be written', async () => {
    const { root, options } = await fixture();
    const blocker = path.join(root, 'not-a-directory');
    await fs.writeFile(blocker, '');
    await expect(
      main(
        { ...options, reportPath: path.join(blocker, 'run.json') },
        {
          createCaptureWorker: () =>
            fakeWorker(async (_requestId, story) => ({
              buffer: Buffer.from(story.id),
              succeeded: true,
              variantKeysToPush: [],
            })),
        },
      ),
    ).rejects.toThrow('Failed to write the capture report');
  });
});
