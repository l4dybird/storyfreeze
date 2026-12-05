---
'storyfreeze': minor
---

Prepare for Storybook 11. The viewport and cost indexer now parses story files with its own Babel parser instead of Storybook's internal Babel AST, which Storybook 11 removed, reads CSF 4 factory files without a default export, and never fails a Storybook build over a scheduling hint. When Storybook has initialized but the StoryFreeze preview annotations are missing, as happens when a CSF 4 `definePreview` file does not register `storyfreeze/preview`, the CLI now stops at once with registration guidance instead of timing out.
