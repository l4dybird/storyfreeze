import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vite-plus/test';
import { playwrightCoreVersion } from './package-version.js';

const readRepoFile = (name: string) => readFileSync(new URL(`../../../../${name}`, import.meta.url), 'utf8');
const userDocs = ['README.md', 'MIGRATION.md'] as const;

describe('documentation stays in sync with the package', () => {
  it('pins playwright-core to an exact version', () => {
    expect(playwrightCoreVersion).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it.each(userDocs)('%s installs the pinned playwright-core version', name => {
    const versions = [...readRepoFile(name).matchAll(/playwright-core@([^\s"'`]+)/g)].map(match => match[1]);
    expect(versions.length).toBeGreaterThan(0);
    expect(new Set(versions)).toEqual(new Set([playwrightCoreVersion]));
  });

  it('README does not show pre-Storybook 10 setup', () => {
    const readme = readRepoFile('README.md');
    for (const legacy of ['addParameters', 'start-storybook', 'module.exports']) {
      expect(readme, `README.md still mentions ${legacy}`).not.toContain(legacy);
    }
  });
});
