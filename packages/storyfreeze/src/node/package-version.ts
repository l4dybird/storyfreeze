import { readFileSync } from 'node:fs';

const packageJson = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
  version: string;
  dependencies: Record<string, string>;
};

export const packageVersion = packageJson.version;

/** The exact playwright-core version StoryFreeze is pinned to and tested with. */
export const playwrightCoreVersion = packageJson.dependencies['playwright-core'];
