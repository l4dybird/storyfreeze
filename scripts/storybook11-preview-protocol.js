#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const {
  assertCapture,
  assertCapturesConcurrently,
  assertStaticBuild,
  assertVisualParity,
  findScreenshots,
  managedScreenshotPaths,
  requireSuccess,
  runPnpm,
  startVitePreview,
  stopServer,
  waitForServer,
} = require('./storybook-preview-protocol.js');

const notLoadedMessage = 'the StoryFreeze preview annotations are not part of this build';
const registrationHint = "import * as storyfreeze from 'storyfreeze/preview'";
// The unregistered build must fail on the first story instead of timing out on
// every story with retries; this is well under one capture timeout plus retries.
const unregisteredBudgetMs = 30_000;

const repoDir = path.resolve(__dirname, '..');
const storybook10FixtureDir = path.join(repoDir, 'examples/react-vite');
const storybook11FixtureDir = path.join(repoDir, 'examples/react-vite-storybook11');

function listFiles(root, relative = '') {
  const directory = path.join(root, relative);
  return fs
    .readdirSync(directory, { withFileTypes: true })
    .flatMap(entry => {
      const child = path.posix.join(relative, entry.name);
      return entry.isDirectory() ? listFiles(root, child) : [child];
    })
    .sort();
}

/**
 * The Storybook 11 fixture repeats the Storybook 10 stories so the protocol can
 * expect the same screenshots. Fail as soon as the copies drift apart.
 */
function assertFixtureSourcesMatch() {
  for (const directoryName of ['src', 'public']) {
    const expectedRoot = path.join(storybook10FixtureDir, directoryName);
    const actualRoot = path.join(storybook11FixtureDir, directoryName);
    const expected = listFiles(expectedRoot);
    const actual = listFiles(actualRoot);
    if (JSON.stringify(expected) !== JSON.stringify(actual)) {
      throw new Error(
        `examples/react-vite-storybook11/${directoryName} lists different files than examples/react-vite.`,
      );
    }
    const changed = expected.filter(
      file => !fs.readFileSync(path.join(expectedRoot, file)).equals(fs.readFileSync(path.join(actualRoot, file))),
    );
    if (changed.length > 0) {
      throw new Error(
        `Keep examples/react-vite-storybook11/${directoryName} identical to examples/react-vite: ${changed.join(', ')}.`,
      );
    }
  }
}

async function withPreview(directoryName, port, run) {
  const preview = startVitePreview(directoryName, port);
  try {
    await waitForServer(preview, `http://127.0.0.1:${port}/index.json`);
    await run();
  } finally {
    await stopServer(preview);
  }
}

function assertUnregisteredFailsFast() {
  const script = 'storyfreeze:csf4-unregistered-static';
  const startedAt = Date.now();
  const capture = runPnpm(script);
  const elapsed = Date.now() - startedAt;

  if (capture.status === 0) throw new Error(`${script} must fail when StoryFreeze is not registered in definePreview.`);
  for (const fragment of [notLoadedMessage, registrationHint]) {
    if (!capture.output.includes(fragment)) throw new Error(`${script} did not explain the missing registration.`);
  }
  if (capture.output.includes('Retry to screenshot this story')) {
    throw new Error(`${script} retried stories instead of stopping at once.`);
  }
  if (elapsed > unregisteredBudgetMs) {
    throw new Error(`${script} took ${elapsed} msec; it must stop without waiting for capture timeouts.`);
  }
  const screenshots = findScreenshots('__screenshots__/csf4-unregistered-static');
  if (screenshots.length > 0) throw new Error(`${script} wrote ${screenshots.length} screenshots.`);
  console.log(`Verified ${script} stopped in ${elapsed} msec with registration guidance.`);
}

async function main() {
  assertFixtureSourcesMatch();
  requireSuccess('clear', 'Failed to clear the Storybook 11 fixture.');
  // Type-checks both previews against the installed StoryFreeze tarball, so the
  // CSF 4 registration snippet in the docs is verified with the published types.
  requireSuccess('typecheck:preview', 'Both Storybook 11 previews must type-check against StoryFreeze.');
  for (const [script, directoryName] of [
    ['build-storybook:managed', 'storybook-static/managed'],
    ['build-storybook:csf4', 'storybook-static/csf4'],
    ['build-storybook:csf4-unregistered', 'storybook-static/csf4-unregistered'],
  ]) {
    requireSuccess(script, `The Storybook 11 static build must succeed: ${script}.`);
    assertStaticBuild(directoryName);
  }

  await withPreview('storybook-static/managed', 9013, () =>
    assertCapturesConcurrently([
      {
        script: 'storyfreeze:managed-static',
        directoryName: '__screenshots__/managed-static',
        expectedPaths: managedScreenshotPaths,
        extraFragments: ['Found 3 stories.', 'Started 3 persistent capture workers.'],
      },
      {
        script: 'storyfreeze:reuse-static',
        directoryName: '__screenshots__/reuse-static',
        expectedPaths: managedScreenshotPaths,
        extraFragments: ['Found 3 stories.', 'Started 1 persistent capture workers.'],
      },
    ]),
  );

  await withPreview('storybook-static/csf4', 9014, async () =>
    assertCapture({
      script: 'storyfreeze:csf4-static',
      directoryName: '__screenshots__/csf4-static',
      expectedPaths: managedScreenshotPaths,
      extraFragments: ['Found 3 stories.', 'Started 3 persistent capture workers.'],
    }),
  );

  // CSF 4 changes only how the preview is assembled; every capture must match
  // the object-preview build pixel for pixel.
  assertVisualParity('__screenshots__/managed-static', ['__screenshots__/reuse-static', '__screenshots__/csf4-static']);

  await withPreview('storybook-static/csf4-unregistered', 9015, async () => assertUnregisteredFailsFast());

  console.log(
    'Verified Storybook 11 object-preview and CSF 4 builds, cross-configuration visual parity, and missing-registration guidance.',
  );
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
