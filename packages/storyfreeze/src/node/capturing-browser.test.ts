import { describe, expect, it, vi } from 'vite-plus/test';
import { CapturingBrowser } from './capturing-browser.js';
import { CaptureDeadline } from './capture-deadline.js';
import { InteractionTargetNotFoundError } from './errors.js';
import { Logger } from './logger.js';
import type { MainOptions } from './types.js';

function options(): MainOptions {
  return {
    serverOptions: { storybookUrl: 'https://example.test' },
    captureTimeout: 1000,
    captureMaxRetryCount: 1,
    delay: 0,
    viewports: ['800x600'],
    outDir: '__screenshots__',
    flat: false,
    include: [],
    exclude: [],
    disableCssAnimation: true,
    disableWaitAssets: false,
    forwardConsoleLogs: false,
    parallel: 4,
    shard: { shardNumber: 1, totalShards: 1, strategy: 'cost' },
    chromiumChannel: '*',
    chromiumPath: '',
    launchOptions: { headless: true },
    logger: new Logger('silent'),
  };
}

describe(CapturingBrowser, () => {
  it('recycles a context at the fixed 128-capture boundary', async () => {
    const browser = new CapturingBrowser({ url: 'https://example.test' } as never, options(), 0);
    const restart = vi.fn(async () => {});
    (browser as any).capturesInContext = 127;
    (browser as any).restartCaptureContext = restart;
    await (browser as any).recycleContextIfNeeded();
    expect(restart).not.toHaveBeenCalled();
    (browser as any).capturesInContext = 128;
    await (browser as any).recycleContextIfNeeded();
    expect(restart).toHaveBeenCalledOnce();
  });

  it('live-resizes desktop dimensions and recreates context across an emulation-class boundary', async () => {
    const browser = new CapturingBrowser({ url: 'https://example.test' } as never, options(), 0);
    const setViewport = vi.fn(async () => {});
    (browser as any).capturePage = { setViewport };
    (browser as any).currentStory = { id: 'story', kind: 'Story', story: 'Default', version: 'v5' };
    (browser as any).viewport = { width: 800, height: 600 };
    const deadline = new CaptureDeadline(1000, 'story');
    await (browser as any).setViewport({ viewport: { width: 1280, height: 720 } }, deadline);
    expect(setViewport).toHaveBeenCalledWith({ width: 1280, height: 720 });

    const restart = vi.fn(async () => {});
    const select = vi.fn(async () => ({}));
    (browser as any).restartCaptureContext = restart;
    (browser as any).setCurrentStory = select;
    (browser as any).viewport = { width: 1280, height: 720 };
    await (browser as any).setViewport(
      { viewport: { width: 414, height: 896, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } },
      deadline,
    );
    expect(restart).toHaveBeenCalledWith(undefined, {
      viewport: { width: 414, height: 896, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
    });
    expect(select).toHaveBeenCalledOnce();
    deadline.dispose();
  });

  it('exposes a readiness notification binding that reaches the current navigator', async () => {
    const browser = new CapturingBrowser({ url: 'https://example.test' } as never, options(), 0);
    const exposed = new Map<string, (...args: unknown[]) => unknown>();
    (browser as any).capturePage = {
      exposeFunction: vi.fn(async (name: string, handler: (...args: unknown[]) => unknown) => {
        exposed.set(name, handler);
      }),
    };

    await (browser as any).expose();
    expect([...exposed.keys()]).toEqual([
      'getBaseScreenshotOptions',
      'getCurrentVariantKey',
      '__STORYFREEZE_NOTIFY_PREVIEW_STATE_CHANGED__',
    ]);

    // expose() runs before the navigator exists, so the binding must tolerate
    // that and still reach the navigator once a context is up.
    expect(() => exposed.get('__STORYFREEZE_NOTIFY_PREVIEW_STATE_CHANGED__')!('ready')).not.toThrow();
    const notifyStateChanged = vi.fn();
    (browser as any).navigator = { notifyStateChanged };
    exposed.get('__STORYFREEZE_NOTIFY_PREVIEW_STATE_CHANGED__')!('ready');
    expect(notifyStateChanged).toHaveBeenCalledWith('ready');
  });

  describe('sizing the page before the story renders', () => {
    const story = { id: 'card--default', kind: 'Card', story: 'Default', version: 'v5' };
    const desktop = { width: 800, height: 600 };
    const wide = { width: 1200, height: 800 };
    const mobile = { width: 375, height: 667, deviceScaleFactor: 2, isMobile: true };

    function prepared(viewport: Record<string, unknown>) {
      const browser = new CapturingBrowser({ url: 'https://example.test' } as never, options(), 0);
      const calls: string[] = [];
      const setViewport = vi.fn(async (next: { width: number }) => {
        calls.push(`resize ${next.width}`);
      });
      const restart = vi.fn(async (_error: unknown, session: { viewport: { width: number } }) => {
        calls.push(`restart ${session.viewport.width}`);
        (browser as any).viewport = session.viewport;
      });
      (browser as any).capturePage = { setViewport, subscribeConsole: () => () => {} };
      (browser as any).restartCaptureContext = restart;
      (browser as any).viewport = viewport;
      return { browser, calls, setViewport, restart };
    }

    it('resizes in place before rendering a variant whose viewport is known', async () => {
      const { browser, calls } = prepared(desktop);
      const target = (browser as any).renderViewportFor(story, { isDefault: false, keys: ['WIDE'], viewport: wide });
      await (browser as any).prepareRenderViewport(target);
      expect(calls).toEqual(['resize 1200']);
      expect((browser as any).viewport).toEqual(wide);
    });

    it('switches context before rendering a variant in another emulation class, so it renders once', async () => {
      const { browser, calls } = prepared(desktop);
      const target = (browser as any).renderViewportFor(story, { isDefault: false, keys: ['SMALL'], viewport: mobile });
      await (browser as any).prepareRenderViewport(target);
      expect(calls).toEqual(['restart 375']);
    });

    it('leaves the page alone when it already has the viewport', async () => {
      const { browser, calls } = prepared(wide);
      await (browser as any).prepareRenderViewport({ viewport: { ...wide }, known: true });
      expect(calls).toEqual([]);
    });

    it('sizes a root to the last root viewport with the same hint, within the current class only', async () => {
      const { browser, calls } = prepared(desktop);
      const root = { isDefault: true, keys: [] };
      expect((browser as any).renderViewportFor(story, root)).toBeUndefined();

      (browser as any).rootViewportGuesses.set('', wide);
      await (browser as any).prepareRenderViewport((browser as any).renderViewportFor(story, root));
      expect(calls).toEqual(['resize 1200']);
      expect((browser as any).renderViewportFor({ ...story, viewportProfileHint: 'mobile1' }, root)).toBeUndefined();
      // Without a learned size, a hint the indexer wrote for a literal viewport is used.
      expect(
        (browser as any).renderViewportFor({ ...story, viewportProfileHint: 'obj:1024x768@1:m0:t0:oauto' }, root),
      ).toEqual({
        viewport: { width: 1024, height: 768, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
        known: false,
      });

      // A guess never recreates the context: a wrong one would cost a second switch.
      (browser as any).rootViewportGuesses.set('', mobile);
      await (browser as any).prepareRenderViewport((browser as any).renderViewportFor(story, root));
      expect(calls).toEqual(['resize 1200']);
    });

    it('sizes the page before it selects the story', async () => {
      const { browser, calls } = prepared(desktop);
      (browser as any).resourceWatcher = { clear: () => {} };
      (browser as any).navigator = { rootOptions: undefined, completeCapture: async () => {} };
      (browser as any).setCurrentStory = vi.fn(async () => {
        calls.push('render');
        return { skip: true };
      });
      const deadline = new CaptureDeadline(1000, 'story');
      await (browser as any).captureAttempt(
        'request',
        story,
        { isDefault: false, keys: ['WIDE'], viewport: wide },
        new Logger('silent'),
        false,
        { releaseScreenshotBuffer: () => {} },
        deadline,
      );
      deadline.dispose();
      expect(calls).toEqual(['resize 1200', 'render']);
    });

    it('tags variants with the viewport they capture at', () => {
      const browser = new CapturingBrowser({ url: 'https://example.test' } as never, options(), 0);
      const tagged = (browser as any).withEmulationClass(
        { variants: { SMALL: { viewport: mobile } } },
        { isDefault: false, keys: ['SMALL'] },
      );
      expect(tagged).toMatchObject({ keys: ['SMALL'], viewport: mobile, emulationClass: '2:mobile:mouse' });
    });
  });

  it('warns about a missing interaction target from the failed lookup itself, then fails the attempt', async () => {
    const opt = options();
    const warn = vi.spyOn(opt.logger, 'warn');
    const browser = new CapturingBrowser({ url: 'https://example.test' } as never, opt, 0);
    const hover = vi.fn(async (selector: string) => {
      throw new InteractionTargetNotFoundError(selector);
    });
    const click = vi.fn(async () => {
      throw new Error('detached');
    });
    (browser as any).capturePage = { hover, click };
    (browser as any).currentStory = { id: 'card--default', kind: 'Card', story: 'Default', version: 'v5' };

    await expect((browser as any).applyInteractions({ hover: '#missing' })).rejects.toBeInstanceOf(
      InteractionTargetNotFoundError,
    );
    expect(hover).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith('No matched element for "#missing" in story "card--default".');

    warn.mockClear();
    await expect((browser as any).applyInteractions({ click: '#button' })).rejects.toThrow('detached');
    expect(warn).not.toHaveBeenCalled();
  });
});
