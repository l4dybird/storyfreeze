import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { Story } from './story.js';
import type { VariantKey } from '../shared/types.js';

export const CAPTURE_REPORT_SCHEMA_VERSION = 1 as const;

/**
 * Wall time spent in each step of one capture attempt, in milliseconds.
 * Steps that did not run for an attempt are omitted.
 */
export type CapturePhaseTimings = Partial<
  Record<
    | 'contextRecycle'
    | 'story'
    | 'viewport'
    | 'interactions'
    | 'resources'
    | 'visualCommit'
    | 'screenshot'
    | 'cleanup'
    | 'write',
    number
  >
>;

export type CapturePhase = keyof CapturePhaseTimings;

export type CaptureAttemptOutcome = 'captured' | 'skipped' | 'retried' | 'failed';

export interface CaptureAttemptRecord {
  storyId: string;
  title: string;
  name: string;
  variant: string[];
  workerId: number;
  retryCount: number;
  outcome: CaptureAttemptOutcome;
  /** Milliseconds from the start of the run to the start of this attempt. */
  startMs: number;
  durationMs: number;
  phases: CapturePhaseTimings;
  /** Output path relative to the output directory, with `/` separators. */
  output?: string;
  error?: string;
}

export type CaptureRunStatus = 'succeeded' | 'failed' | 'interrupted';

export type CaptureRunStage = 'connect' | 'index' | 'boot' | 'capture' | 'dispose';

export interface CaptureReport {
  schemaVersion: typeof CAPTURE_REPORT_SCHEMA_VERSION;
  tool: { name: 'storyfreeze'; version: string };
  status: CaptureRunStatus;
  error?: string;
  startedAt: string;
  finishedAt: string;
  options: Record<string, unknown>;
  environment: {
    node: string;
    platform: string;
    arch: string;
    cpus: number;
    chromium?: string;
  };
  durations: { totalMs: number } & Partial<Record<`${CaptureRunStage}Ms`, number>>;
  stories: { indexed?: number; matched?: number; assigned?: number };
  summary: {
    attempts: number;
    captured: number;
    skipped: number;
    retried: number;
    failed: number;
  };
  workers: Array<{ id: number; attempts: number; captured: number; busyMs: number }>;
  attempts: CaptureAttemptRecord[];
}

export function roundMs(value: number) {
  return Math.round(value * 10) / 10;
}

/** Measures named phases into a mutable timing record. */
export async function measurePhase<T>(
  phases: CapturePhaseTimings | undefined,
  name: CapturePhase,
  operation: () => Promise<T>,
): Promise<T> {
  const startedAt = performance.now();
  try {
    return await operation();
  } finally {
    if (phases) phases[name] = roundMs((phases[name] ?? 0) + performance.now() - startedAt);
  }
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/** Collects run-level and per-attempt timings for `--report`. */
export class CaptureReportRecorder {
  private readonly startedAtWall = new Date();
  private readonly startedAt = performance.now();
  private readonly stages: Partial<Record<CaptureRunStage, number>> = {};
  private readonly attempts: Array<{ order: number; record: CaptureAttemptRecord }> = [];
  private readonly storyCounts: CaptureReport['stories'] = {};
  private chromium?: string;

  constructor(
    private readonly version: string,
    private readonly options: Record<string, unknown>,
    private readonly outDir: string,
  ) {}

  /** Milliseconds since the recorder was created. */
  elapsed(now = performance.now()) {
    return now - this.startedAt;
  }

  async stage<T>(name: CaptureRunStage, operation: () => Promise<T>): Promise<T> {
    const startedAt = performance.now();
    try {
      return await operation();
    } finally {
      this.stages[name] = roundMs((this.stages[name] ?? 0) + performance.now() - startedAt);
    }
  }

  setStoryCounts(counts: CaptureReport['stories']) {
    Object.assign(this.storyCounts, counts);
  }

  setChromium(executablePath: string) {
    this.chromium = executablePath;
  }

  recordAttempt(attempt: {
    story: Story;
    variantKey: VariantKey;
    workerId: number;
    retryCount: number;
    outcome: CaptureAttemptOutcome;
    startedAt: number;
    finishedAt: number;
    phases: CapturePhaseTimings;
    outputPath?: string;
    error?: unknown;
    /** Start order of the attempt. Asynchronous writes can record attempts out of order. */
    sequence?: number;
  }) {
    const record: CaptureAttemptRecord = {
      storyId: attempt.story.id,
      title: attempt.story.kind,
      name: attempt.story.story,
      variant: [...attempt.variantKey.keys],
      workerId: attempt.workerId,
      retryCount: attempt.retryCount,
      outcome: attempt.outcome,
      startMs: roundMs(this.elapsed(attempt.startedAt)),
      durationMs: roundMs(attempt.finishedAt - attempt.startedAt),
      phases: { ...attempt.phases },
      ...(attempt.outputPath
        ? { output: path.relative(path.resolve(this.outDir), attempt.outputPath).split(path.sep).join('/') }
        : {}),
      ...(attempt.error === undefined ? {} : { error: errorMessage(attempt.error) }),
    };
    this.attempts.push({ order: attempt.sequence ?? attempt.startedAt, record });
  }

  build(status: CaptureRunStatus, error?: unknown): CaptureReport {
    const attempts = [...this.attempts].sort((left, right) => left.order - right.order).map(({ record }) => record);
    const count = (outcome: CaptureAttemptOutcome) => attempts.filter(item => item.outcome === outcome).length;
    const workers = new Map<number, CaptureReport['workers'][number]>();
    for (const item of attempts) {
      const worker = workers.get(item.workerId) ?? { id: item.workerId, attempts: 0, captured: 0, busyMs: 0 };
      worker.attempts += 1;
      if (item.outcome === 'captured') worker.captured += 1;
      worker.busyMs = roundMs(worker.busyMs + item.durationMs);
      workers.set(item.workerId, worker);
    }
    const durations: CaptureReport['durations'] = { totalMs: roundMs(this.elapsed()) };
    for (const [name, value] of Object.entries(this.stages)) {
      durations[`${name as CaptureRunStage}Ms`] = value;
    }
    return {
      schemaVersion: CAPTURE_REPORT_SCHEMA_VERSION,
      tool: { name: 'storyfreeze', version: this.version },
      status,
      ...(error === undefined ? {} : { error: errorMessage(error) }),
      startedAt: this.startedAtWall.toISOString(),
      finishedAt: new Date().toISOString(),
      options: this.options,
      environment: {
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        cpus: os.availableParallelism?.() ?? os.cpus().length,
        ...(this.chromium ? { chromium: this.chromium } : {}),
      },
      durations,
      stories: { ...this.storyCounts },
      summary: {
        attempts: attempts.length,
        captured: count('captured'),
        skipped: count('skipped'),
        retried: count('retried'),
        failed: count('failed'),
      },
      workers: [...workers.values()].sort((left, right) => left.id - right.id),
      attempts,
    };
  }
}

/** Write the report through a temporary sibling so readers never see a partial file. */
export async function writeCaptureReport(reportPath: string, report: CaptureReport) {
  const destination = path.resolve(reportPath);
  await fs.mkdir(path.dirname(destination), { recursive: true });
  const temporaryPath = `${destination}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await fs.writeFile(temporaryPath, `${JSON.stringify(report, null, 2)}\n`);
    await fs.rename(temporaryPath, destination);
  } catch (error) {
    await fs.rm(temporaryPath, { force: true }).catch(() => undefined);
    throw error;
  }
  return destination;
}
