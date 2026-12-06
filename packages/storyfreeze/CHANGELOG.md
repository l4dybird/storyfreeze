# storyfreeze

## 0.5.0

### Minor Changes

- 1d3b764: Render each capture at the viewport it is captured at. A worker used to render a story at whatever size its previous capture left the page, and resize it afterwards, so a story that reads the window size when it mounts could show the previous capture's size, and differ between runs with a different `--parallel` or capture order. A variant now has its viewport resolved with its root, and the worker resizes the page, or switches browser context across an emulation class, before the variant renders; crossing a class this way renders the story once instead of twice. A root is resized beforehand to the size the last root with the same viewport hint used, or else the size the Storybook indexer hint names; when that guess is wrong the root is rendered again at its capture size, so it never captures at the size of the capture before it. Stories that read the window size at mount may now capture differently, at the correct size.

  Console messages of a render that follows a context switch inside the same capture are forwarded again, and a context recycled every 128 captures opens at the next capture's viewport when it is known.

  Also: the Storybook indexer skips its second parse of story files that never mention `screenshot` or `viewport`, with the same tags as before, and `hover`, `focus`, and `click` no longer look the target up once just to warn when it is missing.

- f418f80: Capture each story up to 100ms sooner. When a render reaches its `completing` phase, Storybook sleeps a fixed 100ms before it checks for animations and runs `afterEach` hooks, and every capture waited for it. StoryFreeze now ends that sleep as soon as the timers of up to 100ms the story started, including the ones they start in turn, have run, and never later than Storybook's 100ms; Storybook's own animation check and the story's `afterEach` hooks then run as before, and readiness is still published from `afterEach`. Network requests are still awaited unless `--disable-wait-assets` is set. The visual commit waits for one painted frame instead of two when nothing changed since the story settled, and keeps two after an in-place resize or a `hover`, `focus`, or `click`. Other async work that used to finish inside the sleep, such as a Web Worker or `requestIdleCallback`, is no longer awaited; use `waitFor`, or `delay: 100` (`--delay 100`) for a fixed wait before each capture. On a benchmark of 216 captures on two CPUs, the median capture took 134ms instead of 208ms with one worker, and a four-worker run took 19% less time. Every screenshot matched 0.4.1 pixel for pixel across 13 runs at one, four, and eight workers.

## 0.4.1

### Patch Changes

- 5cfe750: Capture variants in batches by Chromium emulation class. Changing the device scale factor, mobile, or touch emulation recreates the browser context, which costs about a second per change. Each worker now runs all of its work in its current class, including same-class work stolen from other workers, before it changes class. Screenshots are unchanged. On a benchmark where every story has desktop and mobile variants, the run took 75% less time and recreated the context 4 times instead of 187.

## 0.4.0

### Minor Changes

- 1589163: Prepare for Storybook 11. The viewport and cost indexer now parses story files with its own Babel parser instead of Storybook's internal Babel AST, which Storybook 11 removed, reads CSF 4 factory files without a default export, and never fails a Storybook build over a scheduling hint. When Storybook has initialized but the StoryFreeze preview annotations are missing, as happens when a CSF 4 `definePreview` file does not register `storyfreeze/preview`, the CLI now stops at once with registration guidance instead of timing out.
- ee55e6d: Support Storybook 11. The peer range is now `^10.0.0 || ^11.0.0`. With a CSF 4 `.storybook/preview` that uses `definePreview`, register StoryFreeze with `import * as storyfreeze from 'storyfreeze/preview'` and `addons: [storyfreeze]`; Storybook 11 ignores addon preview annotations from `.storybook/main` for CSF 4 previews. Object previews and Storybook 10 projects need no changes.

## 0.3.0

### Minor Changes

- a5fa4f9: Generate viewport-profile hints from `parameters.screenshot.viewport` and `parameters.screenshot.viewports` so workers can keep matching emulation settings together. Balance intact viewport-profile groups across worker lanes by estimated capture cost, and balance multi-machine shards with versioned static cost hints by default. Add `--shard-strategy round-robin` for the legacy 0.2 shard assignment.
- eee7731: Add `--report <path>` to write a JSON capture report with run stage durations, per-worker load, and per-attempt outcomes and phase timings. The report is also written for failed or interrupted runs.

### Patch Changes

- a5fa4f9: Pipeline capture with bounded asynchronous atomic PNG writes while preserving output safety and fail-stop behavior.
- a5fa4f9: Avoid redundant touch-emulation protocol commands while preserving Playwright's viewport bookkeeping and the observable Chromium emulation state.
- a5fa4f9: Wake capture workers from Preview readiness notifications while retaining the validated state protocol and polling fallback.

## 0.2.0

### Minor Changes

- 074570e: Add opt-in Playwright browser-context isolation for parallel capture workers while keeping process isolation as the default. Reuse each worker's isolated context across viewport and device-emulation changes, while replacing it for retries and unhealthy recovery. Default the legacy fixed viewport delay to zero now that resource, metrics, and visual-commit waits provide explicit render-stability checks; users can still request an additional delay with `--viewport-delay`.
- fc9f796: Migrate workspace and release management to pnpm and Changesets.
- 0cd5738: Add manifest-first profile-aware scheduling, lazy process/context/hybrid/auto browser topology orchestration, deterministic context recycling, and the opt-in story-scoped capture protocol with generation and reset verification. Keep process isolation and strict fresh-navigation capture as compatibility defaults, with automatic strict fallback for unsafe or failed story sessions.
- 144b4dc: Require the StoryFreeze addon on externally served Storybook 10 builds and reduce the CLI to the supported managed, persistent, process-isolated runtime contract.
- 8cf60f3: Use Playwright as the default browser backend while retaining Puppeteer as an explicit fallback.
- 0756a15: Use one Playwright capture path with persistent managed Preview workers, deterministic viewport-aware queues, variant remounts, and bounded atomic screenshot output.

### Patch Changes

- 972182b: Keep an acquired PNG successful when post-capture pointer cleanup fails because the interacted element disappeared.
- 03f40c2: Apply `--capture-timeout` to the complete capture attempt and replace a timed-out browser session only after its in-flight operation has stopped.
- d0d186d: Avoid rebuilding StoryFreeze during dependency installation and package packing; repository and release workflows now build it explicitly once before consuming the tarball.
- b9d2c11: Export the documented public configuration types from the package root and validate the TypeScript contract from the packed package.
- 96630cd: Group statically resolvable Storybook viewport globals before capture so runtime-discovery stories avoid repeated viewport-triggered navigation.
- 0765a04: Add explicit preview mode selection and reject Storybook No Preview, error, and never-ready pages before capturing in simple mode.
- eab5a50: Keep trace output paths stable and harden Chromium and npm executable discovery.
- 68fe74e: Load only the selected browser adapter, isolate shared Chromium discovery, and remove unused runtime dependencies.
- 3f57c15: Expose the story-session reset context type and organize internal deterministic and capture-protocol contracts before the release candidate.
- 1501c11: Promote the validated alpha release to the first release candidate.
- 97fa9f1: Keep variant output paths inside the configured directory and reject ambiguous capture names instead of silently overwriting PNGs.
- f68e8c6: Reduce screenshot-buffer contention by measuring reservation pressure and sizing full-page reservations from the resolved layout dimensions.
- 12c4909: Remove the redundant metrics quiet window after three consecutive stable browser samples.
- fd76b9d: Reject Storybook preview redirects that discard or change the story and StoryFreeze request query parameters.
- 872b091: Apply runtime-discovered viewport orientation changes to the current page instead of navigating the Storybook preview a second time.
- 541c7b3: Resolve unspecified screenshot viewports from Storybook viewport globals without adding a filename suffix.
- cf4baea: Restore zero-configuration Chromium startup in root-run CI containers by disabling the browser sandbox by default. Explicit `browserLaunchOptions.chromiumSandbox` values continue to take precedence, and the sandbox can be enabled for hosted Storybooks in environments that support it.
- a61310c: Reuse managed Storybook Preview pages across stories while preserving capture output and worker isolation, and gate the release against StoryCapture performance.
- 12c31c0: Keep the Chromium sandbox enabled by default. Restricted containers can still opt out explicitly with `--browser-launch-options`.
- e17e183: Avoid repeating the preview's completed visual-commit wait when only resource activity occurred before capture.
- 48ccc34: Stop assigning capture requests after the first worker failure and wait for in-flight captures to settle before browser shutdown.
- 6073f9c: Stream Chromium trace chunks to a temporary file instead of concatenating the complete Playwright trace in memory.
- 6b8f9fb: Load the viewport indexer on Storybook 10.0-10.4 by falling back to Storybook 10.5's story-file matcher when the internal export is unavailable.
- 838d322: Reject fractional, non-finite, and out-of-range numeric CLI options and require the complete shard argument to contain positive integers.

## 0.2.0-rc.4

### Patch Changes

- cf4baea: Restore zero-configuration Chromium startup in root-run CI containers by disabling the browser sandbox by default. Explicit `browserLaunchOptions.chromiumSandbox` values continue to take precedence, and the sandbox can be enabled for hosted Storybooks in environments that support it.

## 0.2.0-rc.3

### Minor Changes

- 144b4dc: Require the StoryFreeze addon on externally served Storybook 10 builds and reduce the CLI to the supported managed, persistent, process-isolated runtime contract.
- 0756a15: Use one Playwright capture path with persistent managed Preview workers, deterministic viewport-aware queues, variant remounts, and bounded atomic screenshot output.

## 0.2.0-rc.2

### Patch Changes

- 12c4909: Remove the redundant metrics quiet window after three consecutive stable browser samples.

## 0.2.0-rc.1

### Patch Changes

- a61310c: Reuse managed Storybook Preview pages across stories while preserving capture output and worker isolation, and gate the release against StoryCapture performance.

## 0.2.0-rc.0

### Patch Changes

- 3f57c15: Expose the story-session reset context type and organize internal deterministic and capture-protocol contracts before the release candidate.
- Promote the validated alpha release to the first release candidate.

## 0.2.0-alpha.9

### Patch Changes

- 6b8f9fb: Load the viewport indexer on Storybook 10.0-10.4 by falling back to Storybook 10.5's story-file matcher when the internal export is unavailable.

## 0.2.0-alpha.8

### Patch Changes

- 872b091: Apply runtime-discovered viewport orientation changes to the current page instead of navigating the Storybook preview a second time.

## 0.2.0-alpha.7

### Patch Changes

- 96630cd: Group statically resolvable Storybook viewport globals before capture so runtime-discovery stories avoid repeated viewport-triggered navigation.

## 0.2.0-alpha.6

### Patch Changes

- e17e183: Avoid repeating the preview's completed visual-commit wait when only resource activity occurred before capture.

## 0.2.0-alpha.5

### Patch Changes

- f68e8c6: Reduce screenshot-buffer contention by measuring reservation pressure and sizing full-page reservations from the resolved layout dimensions.

## 0.2.0-alpha.4

### Minor Changes

- 0cd5738: Add manifest-first profile-aware scheduling, lazy process/context/hybrid/auto browser topology orchestration, deterministic context recycling, and the opt-in story-scoped capture protocol with generation and reset verification. Keep process isolation and strict fresh-navigation capture as compatibility defaults, with automatic strict fallback for unsafe or failed story sessions.

## 0.2.0-alpha.3

### Patch Changes

- d0d186d: Avoid rebuilding StoryFreeze during dependency installation and package packing; repository and release workflows now build it explicitly once before consuming the tarball.
- b9d2c11: Export the documented public configuration types from the package root and validate the TypeScript contract from the packed package.

## 0.2.0-alpha.2

### Patch Changes

- 541c7b3: Resolve unspecified screenshot viewports from Storybook viewport globals without adding a filename suffix.

## 0.2.0-alpha.1

### Patch Changes

- 0765a04: Add explicit preview mode selection and reject Storybook No Preview, error, and never-ready pages before capturing in simple mode.
- fd76b9d: Reject Storybook preview redirects that discard or change the story and StoryFreeze request query parameters.

## 0.2.0-alpha.0

### Minor Changes

- 074570e: Add opt-in Playwright browser-context isolation for parallel capture workers while keeping process isolation as the default. Reuse each worker's isolated context across viewport and device-emulation changes, while replacing it for retries and unhealthy recovery. Default the legacy fixed viewport delay to zero now that resource, metrics, and visual-commit waits provide explicit render-stability checks; users can still request an additional delay with `--viewport-delay`.
- fc9f796: Migrate workspace and release management to pnpm and Changesets.
- 8cf60f3: Use Playwright as the default browser backend while retaining Puppeteer as an explicit fallback.

### Patch Changes

- 972182b: Keep an acquired PNG successful when post-capture pointer cleanup fails because the interacted element disappeared.
- 03f40c2: Apply `--capture-timeout` to the complete capture attempt and replace a timed-out browser session only after its in-flight operation has stopped.
- eab5a50: Keep trace output paths stable and harden Chromium and npm executable discovery.
- 68fe74e: Load only the selected browser adapter, isolate shared Chromium discovery, and remove unused runtime dependencies.
- 97fa9f1: Keep variant output paths inside the configured directory and reject ambiguous capture names instead of silently overwriting PNGs.
- 12c31c0: Keep the Chromium sandbox enabled by default. Restricted containers can still opt out explicitly with `--browser-launch-options`.
- 48ccc34: Stop assigning capture requests after the first worker failure and wait for in-flight captures to settle before browser shutdown.
- 6073f9c: Stream Chromium trace chunks to a temporary file instead of concatenating the complete Playwright trace in memory.
- 838d322: Reject fractional, non-finite, and out-of-range numeric CLI options and require the complete shard argument to contain positive integers.
