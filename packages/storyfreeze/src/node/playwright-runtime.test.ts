import { describe, expect, it, vi } from 'vite-plus/test';
import { PlaywrightRuntime } from './playwright-runtime.js';

const playwright = vi.hoisted(() => ({
  executablePath: vi.fn(() => process.execPath),
  launch: vi.fn(),
}));

vi.mock('playwright-core', () => ({
  chromium: playwright,
}));

function runtimeFixture() {
  let connected = true;
  const cdp = { send: vi.fn(async (_method: string, _params?: unknown) => ({})) };
  const page = {
    exposeFunction: vi.fn(async () => {}),
    isClosed: vi.fn(() => false),
    setViewportSize: vi.fn(async () => {}),
  };
  const context = {
    close: vi.fn(async () => {}),
    newCDPSession: vi.fn(async () => cdp),
    newPage: vi.fn(async () => page),
  };
  const browser = {
    close: vi.fn(async () => {
      connected = false;
    }),
    isConnected: vi.fn(() => connected),
    newContext: vi.fn(async () => context),
  };
  playwright.launch.mockReset().mockResolvedValue(browser);
  playwright.executablePath.mockReset().mockReturnValue(process.execPath);
  return { browser, cdp, context, page };
}

describe(PlaywrightRuntime, () => {
  it('waits for an in-flight launch and closes the browser created after close began', async () => {
    const fixture = runtimeFixture();
    let releaseLaunch = () => {};
    const launchGate = new Promise<void>(resolve => (releaseLaunch = resolve));
    playwright.launch.mockImplementation(async () => {
      await launchGate;
      return fixture.browser;
    });
    const runtime = new PlaywrightRuntime({});
    const booting = runtime.boot();
    await vi.waitFor(() => expect(playwright.launch).toHaveBeenCalledOnce());

    let closeSettled = false;
    const closing = runtime.close().then(() => (closeSettled = true));
    await Promise.resolve();
    expect(closeSettled).toBe(false);
    releaseLaunch();

    await expect(booting).rejects.toThrow('superseded by close');
    await closing;
    expect(fixture.browser.close).toHaveBeenCalledOnce();
  });

  it('rejects boot on abort while close drains the finite in-flight launch', async () => {
    const fixture = runtimeFixture();
    let releaseLaunch = () => {};
    const launchGate = new Promise<void>(resolve => (releaseLaunch = resolve));
    playwright.launch.mockImplementation(async () => {
      await launchGate;
      return fixture.browser;
    });
    const controller = new AbortController();
    const runtime = new PlaywrightRuntime({});
    const booting = runtime.boot(undefined, controller.signal);
    await vi.waitFor(() => expect(playwright.launch).toHaveBeenCalledOnce());

    controller.abort(new Error('cancelled'));
    await expect(booting).rejects.toThrow('cancelled');
    releaseLaunch();
    await runtime.close();
    expect(fixture.browser.close).toHaveBeenCalledOnce();
  });

  it('forwards every explicit Playwright launch option while owning the resolved executable path', async () => {
    runtimeFixture();
    const runtime = new PlaywrightRuntime({
      launchOptions: {
        args: ['--custom-browser-argument'],
        chromiumSandbox: true,
        headless: false,
        proxy: { server: 'http://proxy.test:8080' },
        timeout: 12_345,
      },
    });
    await runtime.boot();
    expect(playwright.launch).toHaveBeenCalledWith({
      args: ['--custom-browser-argument'],
      chromiumSandbox: true,
      executablePath: process.execPath,
      headless: false,
      proxy: { server: 'http://proxy.test:8080' },
      timeout: 12_345,
    });
    await runtime.close();
  });

  it('closes the context and browser when post-launch page setup fails', async () => {
    const fixture = runtimeFixture();
    class FailingRuntime extends PlaywrightRuntime {
      protected override async onBooted() {
        throw new Error('setup failed');
      }
    }
    const runtime = new FailingRuntime({});
    await expect(runtime.boot()).rejects.toThrow('setup failed');
    expect(fixture.context.close).toHaveBeenCalledOnce();
    expect(fixture.browser.close).toHaveBeenCalledOnce();
  });

  it('recreates only the context and makes repeated close calls safe', async () => {
    const fixture = runtimeFixture();
    class TestRuntime extends PlaywrightRuntime {
      recreate() {
        return this.recreateContext({ viewport: { width: 414, height: 896, isMobile: true, hasTouch: true } });
      }
    }
    const runtime = new TestRuntime({});
    await runtime.boot({ viewport: { width: 1280, height: 720 } });
    expect(playwright.launch).toHaveBeenCalledWith({
      chromiumSandbox: false,
      executablePath: process.execPath,
      headless: true,
      timeout: 30_000,
    });
    await runtime.recreate();
    expect(playwright.launch).toHaveBeenCalledOnce();
    expect(fixture.browser.newContext).toHaveBeenCalledTimes(2);
    expect(fixture.context.close).toHaveBeenCalledOnce();

    await Promise.all([runtime.close(), runtime.close()]);
    expect(fixture.browser.close).toHaveBeenCalledOnce();
  });

  it('replaces a disabled launch timeout with the finite lifecycle default', async () => {
    runtimeFixture();
    const runtime = new PlaywrightRuntime({ launchOptions: { timeout: 0 } });
    await runtime.boot();
    expect(playwright.launch).toHaveBeenCalledWith({
      chromiumSandbox: false,
      executablePath: process.execPath,
      headless: true,
      timeout: 30_000,
    });
    await runtime.close();
  });

  it('reuses context touch emulation and sends CDP only when touch changes', async () => {
    const fixture = runtimeFixture();
    class TestRuntime extends PlaywrightRuntime {
      resize(viewport: { width: number; height: number; hasTouch?: boolean }) {
        return this.page.setViewport(viewport);
      }
    }
    const runtime = new TestRuntime({});
    await runtime.boot({ viewport: { width: 800, height: 600 } });
    const touchCalls = () =>
      fixture.cdp.send.mock.calls.filter(call => call[0] === 'Emulation.setTouchEmulationEnabled');
    // BrowserContext already establishes the initial touch state.
    expect(touchCalls()).toHaveLength(0);

    await runtime.resize({ width: 1024, height: 768 });
    await runtime.resize({ width: 1280, height: 720 });
    // Width/height changes must not re-send an unchanged touch state.
    expect(touchCalls()).toHaveLength(0);
    // Device metrics still follow every resize.
    expect(fixture.cdp.send.mock.calls.filter(call => call[0] === 'Emulation.setDeviceMetricsOverride')).toHaveLength(
      3,
    );

    await runtime.resize({ width: 1280, height: 720, hasTouch: true });
    expect(touchCalls()).toHaveLength(1);
    expect(touchCalls().at(-1)?.[1]).toEqual({ enabled: true, maxTouchPoints: 1 });
    await runtime.close();
  });

  it('keeps Playwright viewport bookkeeping in sync before the raw device override', async () => {
    const fixture = runtimeFixture();
    class TestRuntime extends PlaywrightRuntime {
      resize(viewport: { width: number; height: number; deviceScaleFactor?: number; isMobile?: boolean }) {
        return this.page.setViewport(viewport);
      }
    }
    const runtime = new TestRuntime({});
    await runtime.boot({
      viewport: { width: 800, height: 600, deviceScaleFactor: 2, isMobile: true },
    });
    const metricCalls = () =>
      fixture.cdp.send.mock.calls.filter(call => call[0] === 'Emulation.setDeviceMetricsOverride');
    expect(metricCalls()).toHaveLength(1);
    expect(fixture.page.setViewportSize).toHaveBeenCalledOnce();
    expect(fixture.page.setViewportSize).toHaveBeenLastCalledWith({ width: 800, height: 600 });

    await runtime.resize({ width: 600, height: 800, deviceScaleFactor: 2, isMobile: true });
    expect(metricCalls()).toHaveLength(2);
    expect(fixture.page.setViewportSize).toHaveBeenCalledTimes(2);
    expect(fixture.page.setViewportSize).toHaveBeenLastCalledWith({ width: 600, height: 800 });
    await runtime.close();
  });

  it('caps an explicit launch timeout at the lifecycle safety limit', async () => {
    runtimeFixture();
    const runtime = new PlaywrightRuntime({ launchOptions: { timeout: 1_000_000_000 } });
    await runtime.boot();
    expect(playwright.launch).toHaveBeenCalledWith({
      chromiumSandbox: false,
      executablePath: process.execPath,
      headless: true,
      timeout: 30_000,
    });
    await runtime.close();
  });
});
