import { definePreview } from '@storybook/react-vite';

// Deliberately does not register storyfreeze/preview. StoryFreeze must stop at
// once with registration guidance instead of timing out on every story.
export default definePreview({
  addons: [],
});
