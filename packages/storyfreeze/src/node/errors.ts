export class InvalidCurrentStoryStateError extends Error {
  name = 'InvalidCurrentStoryStateError';

  constructor() {
    super();
    this.message = 'Fail to screenshot. The current story is not set.';
  }
}

export class CaptureAttemptTimeoutError extends Error {
  name = 'CaptureAttemptTimeoutError';

  constructor(timeout: number, requestId: string) {
    super(`Capture ${requestId} did not finish within ${timeout} msec.`);
  }
}

export class CaptureAttemptDidNotDrainError extends Error {
  name = 'CaptureAttemptDidNotDrainError';

  constructor(message: string, cause: unknown) {
    super(message, { cause });
  }
}

export class PreviewProtocolVersionError extends Error {
  name = 'PreviewProtocolVersionError';

  constructor(expected: number, actual: unknown) {
    super(`StoryFreeze preview protocol mismatch. Expected ${expected}, received ${JSON.stringify(actual)}.`);
  }
}

export class PreviewStateValidationError extends Error {
  name = 'PreviewStateValidationError';

  constructor(detail: string) {
    super(`Invalid StoryFreeze preview state: ${detail}.`);
  }
}

export class PreviewAddonVersionMismatchError extends Error {
  name = 'PreviewAddonVersionMismatchError';

  constructor(expected: string, actual: unknown) {
    super(`StoryFreeze addon version mismatch. CLI ${expected}, preview ${JSON.stringify(actual)}.`);
  }
}

export class PreviewStateMismatchError extends Error {
  name = 'PreviewStateMismatchError';

  constructor(expected: { storyId: string; requestId: string }, actual: { storyId: unknown; requestId: unknown }) {
    super(
      `StoryFreeze preview state is stale. Expected story ${JSON.stringify(expected.storyId)} request ${JSON.stringify(
        expected.requestId,
      )}, received story ${JSON.stringify(actual.storyId)} request ${JSON.stringify(actual.requestId)}.`,
    );
  }
}

export class PreviewRenderError extends Error {
  name = 'PreviewRenderError';

  constructor(storyId: string, error: { name: string; message: string; stack?: string }) {
    super(`StoryFreeze preview failed for ${JSON.stringify(storyId)}: ${error.name}: ${error.message}`);
    if (error.stack) this.stack = error.stack;
  }
}

/**
 * Storybook initialized its preview, but the StoryFreeze preview annotations
 * never ran. They publish their state while Storybook loads the project
 * annotations, before the preview store exists, so this is decided by order,
 * not by a timeout, and never depends on how slow a story renders.
 */
export class PreviewAddonNotLoadedError extends Error {
  name = 'PreviewAddonNotLoadedError';

  constructor(url: string) {
    super(
      [
        `Storybook loaded ${url}, but the StoryFreeze preview annotations are not part of this build.`,
        'With CSF 4 (`definePreview` in .storybook/preview), Storybook ignores addon annotations from .storybook/main; register StoryFreeze in the preview instead:',
        "  import * as storyfreeze from 'storyfreeze/preview';",
        '  export default definePreview({ addons: [storyfreeze], /* ... */ });',
        "Otherwise, add 'storyfreeze' to `addons` in .storybook/main and rebuild Storybook.",
      ].join('\n'),
    );
  }
}

export class PreviewReadyTimeoutError extends Error {
  name = 'PreviewReadyTimeoutError';

  constructor(timeout: number, url: string, expected: { storyId: string; requestId: string }, lastState: unknown) {
    super(
      `StoryFreeze preview did not become ready in ${timeout} msec. URL: ${url}; storyId: ${expected.storyId}; requestId: ${
        expected.requestId
      }; lastState: ${JSON.stringify(lastState)}.${
        lastState === undefined
          ? ' The StoryFreeze addon did not publish managed Preview state; verify that the addon is installed in this static build.'
          : ''
      }`,
    );
  }
}

export class PreviewUrlRedirectError extends Error {
  name = 'PreviewUrlRedirectError';

  constructor(expectedUrl: string, actualUrl: string, storyId: string, requestId: string) {
    super(
      `Storybook preview navigation lost its required query parameters after a redirect. Expected id=${JSON.stringify(
        storyId,
      )} and storyfreezeRequestId=${JSON.stringify(requestId)} at ${expectedUrl}, but the browser reached ${
        actualUrl || '(an empty URL)'
      }. The static server may be redirecting /iframe.html and discarding its query string. If you use serve, add {"cleanUrls": false} to serve.json.`,
    );
  }
}

export class InteractionTargetNotFoundError extends Error {
  name = 'InteractionTargetNotFoundError';

  constructor(readonly selector: string) {
    super(`No element found for selector: ${selector}`);
  }
}
