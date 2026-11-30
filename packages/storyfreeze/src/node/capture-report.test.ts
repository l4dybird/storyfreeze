import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import {
  CAPTURE_REPORT_SCHEMA_VERSION,
  CaptureReportRecorder,
  measurePhase,
  writeCaptureReport,
  type CapturePhaseTimings,
} from './capture-report.js';
import type { Story } from './story.js';

const story = (id: string): Story => ({ id, kind: 'Example/Button', story: id, version: 'v5' });

describe(measurePhase, () => {
  it('accumulates repeated phases and records a phase that throws', async () => {
    const phases: CapturePhaseTimings = {};
    await measurePhase(phases, 'cleanup', async () => {});
    await measurePhase(phases, 'cleanup', async () => {});
    await expect(
      measurePhase(phases, 'story', async () => {
        throw new Error('render failed');
      }),
    ).rejects.toThrow('render failed');
    expect(phases.cleanup).toBeGreaterThanOrEqual(0);
    expect(phases.story).toBeGreaterThanOrEqual(0);
    expect(Object.keys(phases).sort()).toEqual(['cleanup', 'story']);
  });

  it('runs the operation without a timing record', async () => {
    await expect(measurePhase(undefined, 'story', async () => 'ok')).resolves.toBe('ok');
  });
});

describe(CaptureReportRecorder, () => {
  it('summarizes attempts per outcome and worker in start order', () => {
    const outDir = path.resolve('shots');
    const recorder = new CaptureReportRecorder('1.2.3', { parallel: 2 }, 'shots');
    const t0 = performance.now();
    recorder.setStoryCounts({ indexed: 3, matched: 2 });
    recorder.setStoryCounts({ assigned: 2 });
    recorder.setChromium('/usr/bin/chromium');
    recorder.recordAttempt({
      story: story('b'),
      variantKey: { isDefault: false, keys: ['hovered'] },
      workerId: 1,
      retryCount: 0,
      outcome: 'captured',
      startedAt: t0 + 20,
      finishedAt: t0 + 50,
      phases: { story: 10, screenshot: 15 },
      outputPath: path.join(outDir, 'Example', 'Button', 'b_hovered.png'),
    });
    recorder.recordAttempt({
      story: story('a'),
      variantKey: { isDefault: true, keys: [] },
      workerId: 0,
      retryCount: 0,
      outcome: 'retried',
      startedAt: t0 + 10,
      finishedAt: t0 + 15,
      phases: { story: 5 },
    });
    recorder.recordAttempt({
      story: story('a'),
      variantKey: { isDefault: true, keys: [] },
      workerId: 0,
      retryCount: 1,
      outcome: 'failed',
      startedAt: t0 + 30,
      finishedAt: t0 + 40,
      phases: {},
      error: new Error('boom'),
    });

    const report = recorder.build('failed', new Error('boom'));

    expect(report).toMatchObject({
      schemaVersion: CAPTURE_REPORT_SCHEMA_VERSION,
      tool: { name: 'storyfreeze', version: '1.2.3' },
      status: 'failed',
      error: 'boom',
      options: { parallel: 2 },
      environment: { chromium: '/usr/bin/chromium', node: process.version },
      stories: { indexed: 3, matched: 2, assigned: 2 },
      summary: { attempts: 3, captured: 1, skipped: 0, retried: 1, failed: 1 },
      workers: [
        { id: 0, attempts: 2, captured: 0, busyMs: 15 },
        { id: 1, attempts: 1, captured: 1, busyMs: 30 },
      ],
    });
    expect(report.attempts.map(item => `${item.storyId}:${item.outcome}`)).toEqual([
      'a:retried',
      'b:captured',
      'a:failed',
    ]);
    expect(report.attempts[1]).toMatchObject({
      title: 'Example/Button',
      variant: ['hovered'],
      durationMs: 30,
      output: 'Example/Button/b_hovered.png',
    });
    expect(report.attempts[2].error).toBe('boom');
    expect(report.attempts[0]).not.toHaveProperty('output');
  });
});

describe(writeCaptureReport, () => {
  const roots: string[] = [];

  afterEach(async () => {
    await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true })));
  });

  it('creates parent directories and leaves no temporary files', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'storyfreeze-report-'));
    roots.push(root);
    const report = new CaptureReportRecorder('1.2.3', {}, root).build('succeeded');
    const written = await writeCaptureReport(path.join(root, 'nested', 'report.json'), report);

    expect(JSON.parse(await fs.readFile(written, 'utf8'))).toMatchObject({ status: 'succeeded', attempts: [] });
    expect(await fs.readdir(path.dirname(written))).toEqual(['report.json']);
  });
});
