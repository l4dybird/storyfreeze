import { describe, expect, it } from 'vite-plus/test';
import {
  emulationClassKey,
  normalizeEmulationProfile,
  sameEmulationClass,
  viewportFromProfileHint,
} from './emulation-profile.js';

describe(emulationClassKey, () => {
  it('agrees with sameEmulationClass, ignoring size and orientation', () => {
    const desktop = normalizeEmulationProfile({ width: 1200, height: 800 });
    const narrowDesktop = normalizeEmulationProfile({ width: 375, height: 667 });
    const mobile = normalizeEmulationProfile({ width: 375, height: 667, deviceScaleFactor: 2, isMobile: true });
    const touch = normalizeEmulationProfile({ width: 375, height: 667, hasTouch: true });

    expect(emulationClassKey(desktop)).toBe(emulationClassKey(narrowDesktop));
    expect(sameEmulationClass(desktop, narrowDesktop)).toBe(true);
    for (const other of [mobile, touch]) {
      expect(emulationClassKey(desktop)).not.toBe(emulationClassKey(other));
      expect(sameEmulationClass(desktop, other)).toBe(false);
    }
    expect(emulationClassKey(mobile)).toBe('2:mobile:mouse');
  });
});

describe(viewportFromProfileHint, () => {
  const devices = [
    {
      name: 'Pixel 7',
      viewport: { width: 412, height: 915, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true },
    },
  ];

  it('reads the object keys the Storybook indexer writes', () => {
    expect(viewportFromProfileHint('obj:375x667@2:m1:t0:oauto', devices)).toEqual({
      width: 375,
      height: 667,
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: false,
    });
    expect(viewportFromProfileHint('obj:1024x768@1:m0:t1:oportrait', devices)).toMatchObject({
      hasTouch: true,
      isLandscape: false,
    });
  });

  it('resolves names StoryFreeze knows and leaves the rest unknown', () => {
    expect(viewportFromProfileHint('1200x800', devices)).toEqual({ width: 1200, height: 800 });
    expect(viewportFromProfileHint('Pixel 7', devices)).toMatchObject({ width: 412, isMobile: true });
    expect(viewportFromProfileHint('mobile1', devices)).toBeUndefined();
    expect(viewportFromProfileHint('obj:0x667@2:m1:t0:oauto', devices)).toBeUndefined();
    expect(viewportFromProfileHint(undefined, devices)).toBeUndefined();
  });
});
