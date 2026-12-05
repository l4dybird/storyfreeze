import { definePreview } from '@storybook/react-vite';
import * as storyfreeze from 'storyfreeze/preview';

// CSF 4: Storybook builds the preview only from definePreview, so StoryFreeze's
// preview annotations must be registered here as well as in main.js.
export default definePreview({
  addons: [storyfreeze],
  parameters: {
    screenshot: {
      viewports: {
        LARGE: {
          width: 1200,
          height: 800,
        },
        SMALL: {
          width: 375,
          height: 667,
          deviceScaleFactor: 2,
          isMobile: true,
        },
      },
    },
  },
});
