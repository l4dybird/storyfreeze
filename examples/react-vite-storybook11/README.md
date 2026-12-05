# Storybook 11 React/Vite fixture

The same stories as `examples/react-vite`, built with Storybook 11 in three
preview configurations:

- `.storybook`: object `preview.js`, as in Storybook 10
- `.storybook-csf4`: CSF 4 `definePreview` that registers `storyfreeze/preview`
- `.storybook-csf4-unregistered`: CSF 4 without StoryFreeze, which must fail at
  once with registration guidance

Run the compatibility protocol with `pnpm run test:e2e`. Keep `src/` and
`public/` identical to `examples/react-vite`; the protocol expects the same
screenshots.
