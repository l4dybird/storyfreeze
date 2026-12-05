# ADR-017: Support Storybook 10 and 11 from one package

- Status: Accepted
- Date: 2026-12-05
- Applies to: StoryFreeze 0.4
- Amends: ADR-016 (supported Storybook versions)

## Context

Storybook 11.0.0 was released on 2026-12-01. StoryFreeze 0.3 could not load
there: its preset imported `storybook/internal/babel`, which Storybook 11
removed, so the Storybook build itself failed. `storybook/internal/csf-tools`
also replaced its Babel AST with ESTree nodes parsed by OXC.

Storybook 11 makes CSF 4 (`definePreview`) the default. For a CSF 4 preview,
`@storybook/builder-vite` 11 builds the project annotations only from
`definePreview(...)` (`preview.default.composed`) and ignores addon preview
annotations contributed by presets. A project that lists StoryFreeze only in
`.storybook/main` therefore built without StoryFreeze's preview hooks, and the
CLI timed out on every story and failed after retries.

Most teams will stay on Storybook 10 for some time after a major release.

## Decision

One StoryFreeze release supports both Storybook 10 and 11: the peer range is
`^10.0.0 || ^11.0.0`.

- **Indexer.** Storybook still decides which stories exist through
  `loadCsf().indexInputs`, whose shape is the same in 10 and 11. StoryFreeze
  parses story files for its scheduling hints with its own `@babel/parser` and
  `@babel/types` instead of Storybook's internal AST, and finds the meta and
  story declarations itself, including CSF 4 factory files without a default
  export. When StoryFreeze cannot parse a file, it returns Storybook's inputs
  without hints. A hint never fails a Storybook build.
- **CSF 4 registration.** Users register the existing `storyfreeze/preview`
  subpath as a namespace, `definePreview({ addons: [storyfreeze] })`. This is the
  form `storybook dev` uses when it registers community addons, it type-checks
  under `strict`, and it needs no Storybook-specific export in the main entry.
  `definePreviewAddon` is not used. The preset and preview paths are exclusive,
  so registering in both `main` and `definePreview` does not run the hooks twice.
- **Missing registration.** `storyfreeze/preview` publishes its state while
  Storybook loads the project annotations, before the preview store exists.
  When Storybook reports it has initialized and that state is absent, the CLI
  throws `PreviewAddonNotLoadedError` with the registration snippet. The check
  is ordered, not timed, so a slow first story cannot trigger it.
- **Runtime floors.** StoryFreeze keeps `engines.node` at `>=22`. Node.js 22.12
  and TypeScript 5.9 are Storybook 11's own requirements and are documented
  rather than imposed on Storybook 10 users. StoryFreeze builds with TypeScript
  5.9.
- **Release gate.** CI runs the Storybook 10 fixture and a Storybook 11 fixture
  as separate jobs. The Storybook 11 fixture shares the Storybook 10 stories,
  which its protocol enforces byte for byte, and builds three previews: an
  object preview, a CSF 4 preview with the registration, and a CSF 4 preview
  without it. The first two must produce decoded-RGBA-identical screenshots,
  and the third must stop at once with the guidance. Both protocols require a
  StoryFreeze index tag on every story, proving the preset loaded.

## Consequences

- Storybook 10 users upgrade without changes.
- Storybook 11 users with a CSF 4 preview add two lines to
  `.storybook/preview`. The CLI explains the change when it is missing.
- StoryFreeze carries `@babel/parser` and `@babel/types` as dependencies.
- The Storybook 11 fixture duplicates the Storybook 10 stories; the protocol
  fails when they drift.
- Dropping Storybook 10 later removes the dual-version notes and the Storybook
  10 fixture. It does not require another indexer change.
