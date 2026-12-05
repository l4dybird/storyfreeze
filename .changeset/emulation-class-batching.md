---
'storyfreeze': patch
---

Capture variants in batches by Chromium emulation class. Changing the device scale factor, mobile, or touch emulation recreates the browser context, which costs about a second per change. Each worker now runs all of its work in its current class, including same-class work stolen from other workers, before it changes class. Screenshots are unchanged. On a benchmark where every story has desktop and mobile variants, the run took 75% less time and recreated the context 4 times instead of 187.
