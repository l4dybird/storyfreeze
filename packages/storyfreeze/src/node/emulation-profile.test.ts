import { describe, expect, it } from 'vite-plus/test';
import { emulationClassKey, normalizeEmulationProfile, sameEmulationClass } from './emulation-profile.js';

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
