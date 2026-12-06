---
'storyfreeze': minor
---

Render each capture at the viewport it is captured at. A worker used to render a story at whatever size its previous capture left the page, and resize it afterwards, so a story that reads the window size when it mounts could show the previous capture's size, and differ between runs with a different `--parallel` or capture order. A variant now has its viewport resolved with its root, and the worker resizes the page, or switches browser context across an emulation class, before the variant renders; crossing a class this way renders the story once instead of twice. A root is resized beforehand to the size the last root with the same viewport hint used, or else the size the Storybook indexer hint names; when that guess is wrong the root is rendered again at its capture size, so it never captures at the size of the capture before it. Stories that read the window size at mount may now capture differently, at the correct size.

Console messages of a render that follows a context switch inside the same capture are forwarded again, and a context recycled every 128 captures opens at the next capture's viewport when it is known.

Also: the Storybook indexer skips its second parse of story files that never mention `screenshot` or `viewport`, with the same tags as before, and `hover`, `focus`, and `click` no longer look the target up once just to warn when it is missing.
