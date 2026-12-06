import { fileURLToPath } from 'node:url';
import { PlaywrightRuntime, type BrowserConsoleMessage, type BrowserSessionOptions } from './playwright-runtime.js';
import type { Story } from './story.js';
import type { ManagedStorybookConnection } from './managed-storybook-connection.js';
import type { MainOptions } from './types.js';
import type { Exposed, ScreenshotOptions, StrictScreenshotOptions, VariantKey, Viewport } from '../shared/types.js';
import {
  CaptureAttemptDidNotDrainError,
  InteractionTargetNotFoundError,
  InvalidCurrentStoryStateError,
  PreviewReadyTimeoutError,
  PreviewStateMismatchError,
} from './errors.js';
import {
  createBaseScreenshotOptions,
  extractVariantKeys,
  mergeScreenshotOptions,
  pickupWithVariantKey,
  variantKeyIdentifier,
  type InvalidVariantKeysReason,
} from '../shared/screenshot-options-helper.js';
import type { Logger } from './logger.js';
import { estimateScreenshotBufferReservation, type FileSystem } from './file.js';
import { ResourceWatcher } from './resource-watcher.js';
import { StoryNavigator } from './story-navigator.js';
import { CaptureDeadline } from './capture-deadline.js';
import {
  normalizeEmulationProfile,
  resolveViewport,
  emulationClassKey,
  sameEmulationClass,
  sameEmulationProfile,
  toViewport,
  viewportFromProfileHint,
} from './emulation-profile.js';
import { raceAgainstTimeout } from './async-utils.js';
import { isWorkerSessionProtocolFault } from './worker-session-protocol.js';
import { STORYFREEZE_NOTIFY_STATE_CHANGED_BINDING } from '../shared/preview-protocol.js';
import { measurePhase, type CapturePhaseTimings } from './capture-report.js';

const disableAnimationStylePath = fileURLToPath(new URL('../../assets/disable-animation.css', import.meta.url));
const maximumCapturesPerContext = 128;

interface ScreenshotResult {
  buffer: Buffer | null;
  succeeded: boolean;
  variantKeysToPush: VariantKey[];
  defaultVariantSuffix?: string;
  /** Emulation class of the browser context after the attempt, for class-aware scheduling. */
  emulationClass?: string;
}

/** One Playwright/Chromium process with one persistent managed Preview page. */
export class CapturingBrowser extends PlaywrightRuntime {
  private currentStory?: Story;
  private currentRetryCount = 0;
  private currentVariantKey: VariantKey = { isDefault: true, keys: [] };
  private viewport?: Viewport;
  private readonly baseScreenshotOptions: StrictScreenshotOptions;
  private resourceWatcher?: ResourceWatcher;
  private navigator?: StoryNavigator;
  private touched = false;
  /** Whether this attempt resized the page without re-rendering the story. */
  private resizedInPlace = false;
  /**
   * The viewport the last root capture of each viewport profile hint used ('' for
   * stories without one). Roots are sized to it before they render; a story
   * whose viewport turns out different is resized after rendering, as before.
   */
  private readonly rootViewportGuesses = new Map<string, Viewport>();
  /** The console listener of the running attempt, moved to each page a recreated context opens. */
  private attemptConsole?: { listener: (message: BrowserConsoleMessage) => void; unsubscribe: () => void };
  private capturesInContext = 0;

  constructor(
    private readonly connection: ManagedStorybookConnection,
    protected opt: MainOptions,
    private readonly workerId: number,
  ) {
    super(opt);
    this.baseScreenshotOptions = createBaseScreenshotOptions(opt);
  }

  private debug(...args: unknown[]) {
    this.opt.logger.debug(`[cid: ${this.workerId}]`, ...args);
  }

  protected override prepareSessionOptions(sessionOptions?: BrowserSessionOptions) {
    const initialViewport =
      sessionOptions?.viewport ?? resolveViewport(this.baseScreenshotOptions.viewport, this.getDeviceDescriptors());
    return initialViewport ? { ...sessionOptions, viewport: initialViewport } : sessionOptions;
  }

  protected override async onBooted(sessionOptions?: BrowserSessionOptions) {
    this.viewport = sessionOptions?.viewport
      ? toViewport(normalizeEmulationProfile(sessionOptions.viewport))
      : resolveViewport(this.baseScreenshotOptions.viewport, this.getDeviceDescriptors());
    this.capturesInContext = 0;
    this.followConsoleToNewPage();
    await this.expose();
    this.resourceWatcher = new ResourceWatcher(this.page).init();
    this.navigator = new StoryNavigator(this.page, new URL(this.connection.url), this.workerId);
  }

  protected override async onClosing() {
    const watcher = this.resourceWatcher;
    this.resourceWatcher = undefined;
    this.navigator = undefined;
    try {
      watcher?.dispose();
    } catch {
      // Browser cleanup remains authoritative when listener removal fails.
    }
  }

  /**
   * Subscribes to the console for one attempt. An attempt can recreate the
   * context (to switch emulation class), so the subscription moves to the new
   * page; otherwise the story's logs from that render would be lost.
   */
  private subscribeAttemptConsole(listener: (message: BrowserConsoleMessage) => void) {
    const subscription = { listener, unsubscribe: this.page.subscribeConsole(listener) };
    this.attemptConsole = subscription;
    return () => {
      if (this.attemptConsole === subscription) this.attemptConsole = undefined;
      subscription.unsubscribe();
    };
  }

  private followConsoleToNewPage() {
    const subscription = this.attemptConsole;
    if (!subscription) return;
    try {
      subscription.unsubscribe();
    } catch {
      // The old page is closed; its listener went with it.
    }
    subscription.unsubscribe = this.page.subscribeConsole(subscription.listener);
  }

  private async expose() {
    const exposed: Exposed = {
      getBaseScreenshotOptions: () => this.baseScreenshotOptions,
      getCurrentVariantKey: () => this.currentVariantKey,
    };
    await Promise.all(Object.entries(exposed).map(([name, handler]) => this.page.exposeFunction(name, handler)));
    // Preview-driven readiness. The navigator is created after expose(), so the
    // lookup is deliberately deferred to call time.
    await this.page.exposeFunction(STORYFREEZE_NOTIFY_STATE_CHANGED_BINDING, (status: string) => {
      this.navigator?.notifyStateChanged(status);
    });
  }

  private async addStyles() {
    if (this.opt.disableCssAnimation) await this.page.addStyleFile(disableAnimationStylePath);
  }

  private async setCurrentStory(story: Story, deadline: CaptureDeadline) {
    this.currentStory = story;
    this.debug('Set story', story.id);
    if (this.navigator!.canSelectStory) {
      await this.navigator!.selectStory(story.id);
    } else {
      await this.navigator!.navigate(story.id, deadline.navigationTimeout(), this.currentRetryCount);
      await this.addStyles();
    }
    const options = await this.navigator!.waitForReady(deadline.remaining(), deadline.signal);
    if (!(await this.navigator!.detectWorkerSessionSupport())) {
      throw new Error('StoryFreeze requires its managed persistent Preview protocol, but the addon is unavailable.');
    }
    return options;
  }

  private async restartCaptureContext(originalError?: unknown, sessionOptions?: BrowserSessionOptions) {
    this.currentStory = undefined;
    this.viewport = undefined;
    this.touched = false;
    try {
      await this.recreateContext(sessionOptions);
    } catch (restartError) {
      if (originalError !== undefined) {
        throw new AggregateError([originalError, restartError], 'Failed to restart the Playwright capture worker.');
      }
      throw restartError;
    }
  }

  /** Recycles at the 128-capture boundary, opening the new context at the next capture's viewport when known. */
  private async recycleContextIfNeeded(next?: { viewport: Viewport; known: boolean }) {
    if (this.capturesInContext < maximumCapturesPerContext) return;
    const viewport = next?.known ? next.viewport : this.viewport;
    await this.restartCaptureContext(undefined, viewport ? { viewport } : undefined);
  }

  private async setViewport(options: StrictScreenshotOptions, deadline: CaptureDeadline) {
    if (!this.currentStory) throw new InvalidCurrentStoryStateError();
    this.resizedInPlace = false;
    const resolved = resolveViewport(options.viewport, this.getDeviceDescriptors());
    if (!resolved) {
      this.opt.logger.warn(
        `Skip screenshot for ${this.opt.logger.color.yellow(JSON.stringify(this.currentStory))} because viewport ${this.opt.logger.color.magenta(String(options.viewport))} is unknown.`,
      );
      return false;
    }
    const nextProfile = normalizeEmulationProfile(resolved);
    const currentProfile = this.viewport ? normalizeEmulationProfile(this.viewport) : undefined;
    if (!currentProfile || !sameEmulationProfile(currentProfile, nextProfile)) {
      if (currentProfile && !sameEmulationClass(currentProfile, nextProfile)) {
        const story = this.currentStory;
        await this.restartCaptureContext(undefined, { viewport: resolved });
        await this.setCurrentStory(story, deadline);
      } else {
        await this.page.setViewport(resolved);
        this.viewport = resolved;
        this.resizedInPlace = true;
      }
    }
    return true;
  }

  /**
   * Tags a variant with the viewport and emulation class it will capture in, so
   * the queue can batch by class and the worker can size the page before render.
   */
  private withEmulationClass(mergedRoot: ScreenshotOptions, variant: VariantKey): VariantKey {
    const options = mergeScreenshotOptions(this.baseScreenshotOptions, pickupWithVariantKey(mergedRoot, variant));
    const viewport = resolveViewport(options.viewport, this.getDeviceDescriptors());
    return viewport
      ? { ...variant, emulationClass: emulationClassKey(normalizeEmulationProfile(viewport)), viewport }
      : variant;
  }

  /**
   * The viewport to render a capture at: a variant's own, resolved with its root.
   * For a root it is a guess: the size the last root with the same hint used,
   * or else the size the hint itself names.
   */
  private renderViewportFor(story: Story, variantKey: VariantKey): { viewport: Viewport; known: boolean } | undefined {
    if (!variantKey.isDefault) return variantKey.viewport ? { viewport: variantKey.viewport, known: true } : undefined;
    const guess =
      this.rootViewportGuesses.get(story.viewportProfileHint ?? '') ??
      viewportFromProfileHint(story.viewportProfileHint, this.getDeviceDescriptors());
    return guess ? { viewport: guess, known: false } : undefined;
  }

  /**
   * Sizes the page before the story renders, so it mounts at the size it is
   * captured at, independent of what the worker captured before. Crossing an
   * emulation class recreates the context, which is only worth it when the
   * viewport is known; a guess for a root stays within the current class.
   */
  private async prepareRenderViewport(target: { viewport: Viewport; known: boolean }) {
    const next = normalizeEmulationProfile(target.viewport);
    const current = this.viewport ? normalizeEmulationProfile(this.viewport) : undefined;
    if (current && sameEmulationProfile(current, next)) return;
    if (current && !sameEmulationClass(current, next)) {
      if (target.known) await this.restartCaptureContext(undefined, { viewport: target.viewport });
      return;
    }
    await this.page.setViewport(target.viewport);
    this.viewport = target.viewport;
  }

  private warnInvalidVariants(reason: InvalidVariantKeysReason | null) {
    if (!reason) return;
    if (reason.type === 'notFound') {
      this.opt.logger.warn(`Invalid variant '${reason.to}' in story ${this.currentStory!.id}.`);
    } else {
      this.opt.logger.warn(`Circular variants ${reason.refs.join(' -> ')} in story ${this.currentStory!.id}.`);
    }
  }

  /** Applies one interaction; a missing target is warned about here and still fails the attempt. */
  private async interact(selector: string, action: (selector: string) => Promise<void>) {
    try {
      await action(selector);
    } catch (error) {
      if (error instanceof InteractionTargetNotFoundError && this.currentStory) {
        this.opt.logger.warn(`No matched element for "${selector}" in story "${this.currentStory.id}".`);
      }
      throw error;
    }
  }

  private async applyInteractions(options: StrictScreenshotOptions) {
    this.touched = false;
    if (options.hover) {
      await this.interact(options.hover, selector => this.page.hover(selector));
      this.touched = true;
    }
    if (options.focus) {
      await this.interact(options.focus, selector => this.page.focus(selector));
      this.touched = true;
    }
    if (options.click) {
      await this.interact(options.click, selector => this.page.click(selector));
      this.touched = true;
    }
  }

  private async waitForResources(options: StrictScreenshotOptions, deadline: CaptureDeadline) {
    if (!options.waitAssets && !options.waitImages) return;
    const result = await this.resourceWatcher!.waitForRequestsComplete({
      timeoutMs: deadline.remaining(3000),
      signal: deadline.signal,
    });
    if (result.didTimeout) {
      this.opt.logger.warn(`Resources did not settle within 3000 msec for story ${this.currentStory?.id}.`);
    }
  }

  private async interruptAttempt(attempt: Promise<unknown>) {
    const closing = this.discardContext();
    void closing.catch(() => {});
    const result = await raceAgainstTimeout(
      Promise.allSettled([attempt, closing]).then(() => undefined),
      1000,
    );
    return !result.timedOut;
  }

  async screenshot(
    requestId: string,
    story: Story,
    variantKey: VariantKey,
    retryCount: number,
    logger: Logger,
    forwardConsoleLogs: boolean,
    fileSystem: FileSystem,
    phases?: CapturePhaseTimings,
  ): Promise<ScreenshotResult> {
    this.currentVariantKey = variantKey;
    this.currentRetryCount = retryCount;
    const deadline = new CaptureDeadline(this.opt.captureTimeout, requestId, this.opt.signal);
    let abandoned = false;
    let retainedBuffer: Buffer | null = null;
    const releaseAbandonedBuffer = () => {
      if (abandoned) fileSystem.releaseScreenshotBuffer(retainedBuffer);
    };
    const attempt = (async () => {
      await measurePhase(phases, 'contextRecycle', () =>
        this.recycleContextIfNeeded(this.renderViewportFor(story, variantKey)),
      );
      const result = await this.captureAttempt(
        requestId,
        story,
        variantKey,
        logger,
        forwardConsoleLogs,
        fileSystem,
        deadline,
        phases,
      );
      if (result.buffer) this.capturesInContext += 1;
      retainedBuffer = result.buffer;
      releaseAbandonedBuffer();
      return this.viewport
        ? { ...result, emulationClass: emulationClassKey(normalizeEmulationProfile(this.viewport)) }
        : result;
    })();

    try {
      return await Promise.race([attempt, deadline.interruption]);
    } catch (error) {
      abandoned = true;
      releaseAbandonedBuffer();
      const interrupted = deadline.signal.aborted || error instanceof PreviewReadyTimeoutError;
      if (interrupted) {
        const interruption = this.opt.signal?.aborted
          ? this.opt.signal.reason instanceof Error
            ? this.opt.signal.reason
            : new Error('StoryFreeze was interrupted.')
          : deadline.timeoutError;
        if (!(await this.interruptAttempt(attempt))) {
          throw new CaptureAttemptDidNotDrainError(
            'The interrupted capture did not stop after its browser context was closed.',
            interruption,
          );
        }
        if (!this.opt.signal?.aborted && retryCount < this.opt.captureMaxRetryCount) {
          this.opt.logger.warn(`${interruption.message} Retry to screenshot this story after this sequence.`);
          await this.boot();
          return { buffer: null, succeeded: false, variantKeysToPush: [] };
        }
        throw interruption;
      }

      const recoverable =
        retryCount < this.opt.captureMaxRetryCount &&
        !this.opt.signal?.aborted &&
        (!this.isSessionHealthy() || isWorkerSessionProtocolFault(error) || error instanceof PreviewStateMismatchError);
      if (!recoverable) throw error;
      await this.restartCaptureContext(error);
      return { buffer: null, succeeded: false, variantKeysToPush: [] };
    } finally {
      deadline.dispose();
    }
  }

  private async captureAttempt(
    requestId: string,
    story: Story,
    variantKey: VariantKey,
    logger: Logger,
    forwardConsoleLogs: boolean,
    fileSystem: FileSystem,
    deadline: CaptureDeadline,
    phases?: CapturePhaseTimings,
  ): Promise<ScreenshotResult> {
    this.resourceWatcher!.clear();
    const unsubscribeConsole = this.subscribeAttemptConsole((message: BrowserConsoleMessage) => {
      const text = `From ${requestId} (${message.type}): ${message.text}`;
      if (!forwardConsoleLogs) logger.debug(text);
      else if (message.type === 'warning') logger.warn(text);
      else if (message.type === 'error') logger.error(text);
      else logger.log(text);
    });
    let buffer: Buffer | null = null;
    let result: ScreenshotResult | undefined;
    let attemptFailure: { error: unknown } | undefined;

    try {
      const renderViewport = this.renderViewportFor(story, variantKey);
      if (renderViewport) await measurePhase(phases, 'viewport', () => this.prepareRenderViewport(renderViewport));
      const emittedOptions = await measurePhase(phases, 'story', () => this.setCurrentStory(story, deadline));
      const rootOptions = this.navigator!.rootOptions ?? emittedOptions;
      const mergedRoot = mergeScreenshotOptions(this.baseScreenshotOptions, rootOptions);
      const merged = mergeScreenshotOptions(
        this.baseScreenshotOptions,
        pickupWithVariantKey(mergedRoot, this.currentVariantKey),
      );
      const [invalidReason, variants] = extractVariantKeys(mergedRoot);
      this.warnInvalidVariants(invalidReason);
      const variantKeysToPush = this.currentVariantKey.isDefault
        ? variants.map(variant => this.withEmulationClass(mergedRoot, variant))
        : [];

      if (merged.skip) {
        await Promise.race([this.waitForDebugInput(), deadline.interruption]);
        result = { buffer: null, succeeded: true, variantKeysToPush, defaultVariantSuffix: '' };
      } else if (await measurePhase(phases, 'viewport', () => this.setViewport(merged, deadline))) {
        if (variantKey.isDefault && this.viewport) {
          this.rootViewportGuesses.set(story.viewportProfileHint ?? '', this.viewport);
        }
        if (this.resizedInPlace) {
          // The guess was wrong and the story mounted at another size. Render it
          // again at this one, so what it captures does not depend on the
          // capture before it. Only a wrong guess pays for this. The first
          // selection must be completed before the story is selected again;
          // nothing was captured, so no variant's reset hook runs.
          await this.navigator!.completeCapture('');
          await measurePhase(phases, 'story', () => this.setCurrentStory(story, deadline));
          this.resizedInPlace = false;
        }
        await measurePhase(phases, 'interactions', () => this.applyInteractions(merged));
        await measurePhase(phases, 'resources', () => this.waitForResources(merged, deadline));
        const visual = await measurePhase(phases, 'visualCommit', () =>
          this.page.waitForVisualCommit(
            {
              // The story settled at its capture size before readiness was
              // published; only an interaction since then gets the extra frame
              // (see VisualCommitOptions).
              frames: this.touched ? 2 : 1,
              paintFallbackMs: 250,
              timeoutMs: deadline.remaining(3000),
            },
            deadline.signal,
          ),
        );
        if (visual.didTimeout) this.opt.logger.warn(`Visual commit timed out for story ${story.id}; capturing anyway.`);

        buffer = await measurePhase(phases, 'screenshot', () =>
          this.page.screenshot(
            {
              fullPage: merged.fullPage,
              omitBackground: merged.omitBackground,
              captureBeyondViewport: merged.captureBeyondViewport,
              clip: merged.clip ?? undefined,
            },
            (dimensions, capture) =>
              fileSystem.captureScreenshot(estimateScreenshotBufferReservation(dimensions), capture, deadline.signal),
          ),
        );
        await measurePhase(phases, 'cleanup', async () => {
          if (this.touched) {
            await this.page
              .resetPointer()
              .catch(error => this.debug('Pointer reset failed; remount will isolate state.', error));
            this.touched = false;
          }
          await Promise.race([this.waitForDebugInput(), deadline.interruption]);
        });
        result = {
          buffer,
          succeeded: true,
          variantKeysToPush,
          defaultVariantSuffix: emittedOptions.defaultVariantSuffix,
        };
      } else {
        result = { buffer: null, succeeded: true, variantKeysToPush: [] };
      }
    } catch (error) {
      attemptFailure = { error };
    }

    let cleanupFailure: { error: unknown } | undefined;
    try {
      unsubscribeConsole();
    } catch (error) {
      cleanupFailure = { error };
    }
    try {
      await measurePhase(phases, 'cleanup', async () => {
        await this.navigator?.completeCapture(variantKeyIdentifier(variantKey.keys));
      });
    } catch (error) {
      cleanupFailure = cleanupFailure ? { error: new AggregateError([cleanupFailure.error, error]) } : { error };
    }
    if (attemptFailure || cleanupFailure) {
      fileSystem.releaseScreenshotBuffer(buffer);
      if (attemptFailure && cleanupFailure) {
        throw new AggregateError([attemptFailure.error, cleanupFailure.error], 'Capture and cleanup both failed.');
      }
      throw (attemptFailure ?? cleanupFailure)!.error;
    }
    return result!;
  }
}
