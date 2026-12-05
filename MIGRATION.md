# Migration

<!-- toc -->

- [From 0.3 to 0.4: Storybook 11](#from-03-to-04-storybook-11)
- [From Storycapture 9 to StoryFreeze](#from-storycapture-9-to-storyfreeze)
- [From 0.2.0-rc.2 to the stable runtime contract](#from-020-rc2-to-the-stable-runtime-contract)
- [Migrating to the Playwright-only browser runtime](#migrating-to-the-playwright-only-browser-runtime)
- [Migrating the CLI to Gunshi](#migrating-the-cli-to-gunshi)
- [From storybook-chrome-screenshot 1.x to storyfreeze](#from-storybook-chrome-screenshot-1x-to-storyfreeze)
  - [Replace dependency](#replace-dependency)
  - [Replace decorators](#replace-decorators)
  - [Move global options from `setScreentshotOptions` to parameters](#move-global-options-from-setscreentshotoptions-to-parameters)
  - [Modify screenshot options](#modify-screenshot-options)
  - [CLI usage](#cli-usage)
  - [CLI options](#cli-options)
  - [Other deprecated features](#other-deprecated-features)
- [From zisui 1.x to storyfreeze](#from-zisui-1x-to-storyfreeze)
  - [Replace dependency](#replace-dependency-1)
  - [Add the managed addon](#add-the-managed-addon)
  - [Managed mode for React](#managed-mode-for-react)

<!-- tocstop -->

## From 0.3 to 0.4: Storybook 11

StoryFreeze 0.4 supports Storybook 10 and 11. Projects that stay on Storybook 10
need no changes.

To upgrade to Storybook 11, follow Storybook's own migration guide first.
Storybook 11 requires Node.js 22.12 or newer and TypeScript 5.9 or newer for
typed projects. StoryFreeze itself still runs on Node.js 22.

If `.storybook/preview` uses CSF 4 `definePreview`, which `storybook upgrade`
and new Storybook 11 projects use, also register StoryFreeze's preview
annotations there. Storybook ignores addon annotations from `.storybook/main` for
a CSF 4 preview:

```diff
// .storybook/preview.ts
import { definePreview } from '@storybook/react-vite';
+ import * as storyfreeze from 'storyfreeze/preview';

export default definePreview({
-  addons: [],
+  addons: [storyfreeze],
});
```

Keep `storyfreeze` in the `addons` of `.storybook/main` as well; it provides the
index hints. A missing preview registration makes the CLI stop on the first
story with this guidance.

`parameters.viewport.defaultViewport` was removed in Storybook 11. StoryFreeze
reads the viewport from `initialGlobals` or story `globals` instead, as Storybook
does.

## From Storycapture 9 to StoryFreeze

StoryFreeze is an independent project. It does not provide a `storycapture` CLI
alias, so remove the old package before installing StoryFreeze:

```sh
$ npm uninstall storycapture
$ npm install --save-dev storyfreeze
```

StoryFreeze requires Node.js 22 or newer and Storybook 10. It is published
as an ESM-only package, so replace CommonJS `require('storyfreeze')` calls with
ESM imports.

Update the addon package and direct API imports:

```diff
// .storybook/main.js
- addons: ['storycapture']
+ addons: ['storyfreeze']

- import { withScreenshot, isScreenshot } from 'storycapture';
+ import { isScreenshot } from 'storyfreeze';
```

Remove manual `withScreenshot` decorator registration. Storybook 10 loads it
from the addon automatically; move its options to `parameters.screenshot`.

Run the renamed CLI:

```diff
- npx storycapture http://localhost:6006
+ npx storyfreeze http://localhost:6006
```

The `STORYCAP_SHOW` environment variable is now `STORYFREEZE_SHOW`. The
`isScreenshot`, `ScreenshotOptions`, `Variants`, `Viewport`, and
`parameters.screenshot` APIs are unchanged. The `withScreenshot` export remains
available for direct integrations but must not be registered alongside the
addon. Screenshot output paths and filenames are also unchanged.

## From 0.2.0-rc.2 to the stable runtime contract

StoryFreeze now supports only Storybook 10 static or hosted builds with the
StoryFreeze addon. Start the server outside StoryFreeze, then pass its URL to
the CLI. The managed persistent Preview protocol, process-isolated workers, and
the 128-capture context lifetime are fixed runtime behavior.

Remove `--mode`, `--capture-protocol`, `--browser-isolation`, `--server-cmd`,
`--server-timeout`, `--trace`, `--metrics-watch-retry-count`,
`--viewport-delay`, `--reload-after-change-viewport`,
`--state-change-delay`, `--max-captures-per-context`, `--max-context-age`, and
`--list-devices`. Removed options are rejected instead of ignored.

Use `parameters.screenshot.waitFor` or `delay` for application-specific
settling. Start and stop the static server in the surrounding CI job. Chromium
diagnostics should use Playwright or the browser process directly. Public
screenshot options, output paths, and PNG semantics are unchanged.

StoryFreeze assumes that the target Storybook is controlled and trusted, and
keeps Chromium sandboxing disabled by default for compatibility with root-run
CI containers. Enable it explicitly in environments that support a sandbox,
especially for hosted Storybooks:

```sh
$ npx storyfreeze --browser-launch-options '{"chromiumSandbox":true}' https://storybook.example.com
```

## Migrating to the Playwright-only browser runtime

StoryFreeze uses Playwright exclusively. Browser installation remains explicit, so install the Chromium revision matched to StoryFreeze after installing or updating the package:

```sh
$ npx playwright-core@1.61.1 install chromium
$ npx storyfreeze http://localhost:9001
```

An existing Puppeteer-managed browser is not reused automatically. Environments that previously installed only `puppeteer` must install Playwright Chromium or provide `--chromium-path` or a supported `--chromium-channel`.

Remove `--browser-backend puppeteer`; StoryFreeze no longer exposes a backend selector. Replace the deprecated `--puppeteer-launch-config` alias with `--browser-launch-options` while preserving the same JSON object.

Screenshot paths, parallelism, capture options, and PNG behavior remain unchanged.

## Migrating the CLI to Gunshi

The StoryFreeze CLI now uses Gunshi and requires Node.js 22 or newer. Long
options use kebab-case, so update camelCase invocations such as
`--outDir` and `--captureMaxRetryCount` to `--out-dir` and
`--capture-max-retry-count`. Legacy camelCase and unknown
options are rejected.

Repeat `--include`, `--exclude`, or `--viewport` once for each value. Boolean
options no longer accept `--flag=true` or `--flag=false`; use the flag to
enable it, and use `--no-disable-css-animation` to override the default-enabled
CSS animation setting. Gunshi now provides `-h`/`--help` and `-v`/`--version`.

## From storybook-chrome-screenshot 1.x to storyfreeze

### Replace dependency

```sh
$ npm uninstall storybook-chrome-screenshot
$ npm install storyfreeze
```

And add StoryFreeze to the Storybook addons configuration:

```js
/* .storybook/main.js */
export default {
  addons: ['storyfreeze'],
};
```

### Replace decorators

`initScreenshot` decorator is already deleted so you should remove it from your SB configuration.

```js
/* Before */
/* .storybook/config.js */

import { addDecorator } from '@storybook/react';
import { initScreenshot, withScreenshot } from 'storybook-chrome-screenshot';

addDecorator(initScreenshot());
addDecorator(
  withScreenshot({
    /* Some options... */
  }),
);
```

```js
/* After */
/* .storybook/preview.js */

export const parameters = {
  screenshot: {
    /* Some options... */
  },
};
```

Use the `screenshot` parameter if you configure screenshot behavior in each story:

```js
import React from 'react';
import { storiesOf } from '@storybook/react';
import { Button } from './Button';

storiesOf('Button', module)
  .addParameters({
    screenshot: {
      /* Some options... */
    },
  })
  .add('with default style', () => <Button>Default</Button>);
```

### Move global options from `setScreentshotOptions` to parameters

SCS's `setScreentshotOptions` API is already deleted. Use Storybook parameters instead.

```js
/* Before */
/* .storybook/config.js */
import { setScreenshotOptions } from 'storybook-chrome-screenshot';

setScreenshotOptions({
  viewport: {
    width: 768,
    height: 400,
    deviceScaleFactor: 2,
  },
});
```

```js
/* After */
/* .storybook/preview.js */
export const parameters = {
  screenshot: {
    viewport: {
      width: 768,
      height: 400,
      deviceScaleFactor: 2,
    },
  },
};
```

### Modify screenshot options

Some fields of `ScreenshotOptions` are deprecated.

- `namespace` field is deleted. If you want to add suffix to eace story, use `defaultVariantSuffix`
- `filePattern` field is deleted
- `viewport` field can't accepts `Array`. If you want set multiple viewports, use `viewports` field or `--viewport` CLI option

### CLI usage

StoryFreeze accepts the URL of an already running static or hosted Storybook.
Start and stop the server in the surrounding command or CI job.

```sh
# Before
$ storybook-chrome-screenshot -p 8080 -h localhost -s ./public
```

```sh
# After
$ start-storybook -p 8080 -h localhost -s ./public
$ storyfreeze http://localhost:8080
```

### CLI options

Some CLI options of storybook-chrome-screenshot are deprecated.

- `--browser-timeout`: Configure the surrounding server job instead
- `--filter-kind`, `--filter-story`: Use `--include` instead of them

### Other deprecated features

We dropped supporting knobs. You can write story with corresponding properties if you want to capture overwriting stories' props.

## From zisui 1.x to storyfreeze

### Replace dependency

```sh
$ npm uninstall zisui
$ npm install storyfreeze
```

### Add the managed addon

StoryFreeze does not provide an addon-free mode. Add `storyfreeze` to the
Storybook addons before changing the CLI name:

```sh
# Before

$ zisui http://your.storybook.com
```

```sh
# After

$ storyfreeze http://your.storybook.com
```

### Managed mode for React

You had the following if you use zisui managed mode.

```js
/* .storybook/addons.js */

import 'zisui/register';
```

Replace the legacy registration with the Storybook addon configuration:

```js
/* .storybook/main.js */
export default {
  addons: ['storyfreeze'],
};
```

And you should edit `.storybook/config.js`:

```js
/* .storybook/config.js */

import { addDecorator } from '@storybook/react';
import { withScreenshot } from 'zisui';

addDecorator(withScreenshot({
  // Some screenshot options...
});
```

You should replace it as the following:

```js
/* .storybook/preview.js */

export const parameters = {
  screenshot: {
    // Some screenshot options...
  },
};
```

StoryFreeze uses Storybook's global parameters notation:

```js
/* .storybook/preview.js */

export const parameters = {
  screenshot: {
    // Some screenshot options...
  },
};
```
