---
'storyfreeze': minor
---

Support Storybook 11. The peer range is now `^10.0.0 || ^11.0.0`. With a CSF 4 `.storybook/preview` that uses `definePreview`, register StoryFreeze with `import * as storyfreeze from 'storyfreeze/preview'` and `addons: [storyfreeze]`; Storybook 11 ignores addon preview annotations from `.storybook/main` for CSF 4 previews. Object previews and Storybook 10 projects need no changes.
