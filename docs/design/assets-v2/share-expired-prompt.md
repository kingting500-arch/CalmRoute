# Share expired illustration

- Generation mode: built-in ImageGen, one new standalone illustration.
- Reference reviewed: `docs/design/approved-v2/07-share-states.png`, middle expired-share screen; visual guidance only, not cropped or flattened into an asset.
- Original: `docs/design/assets-v2/share-expired-illustration.png`
- Web asset: `packages/client/src/assets/v2/share-expired.png`
- Post-processing: deterministic proportional downscale only; no repainting or compositing.
- Original dimensions: 1774 x 887 px; web dimensions: 660 x 330 px (2:1 preserved rather than stretching to 660 x 360).
- Visual QA: inspected the generated original and final web asset; willow leaves, falling leaf, pale mountains and lake ripples present; no text, UI, QR code or device frame.
- Background QA: requested #faf8f2; generated cream background has slight natural variation (sampled web corners RGB 249,246,240 to 250,248,241), so this is not a pixel-exact flat fill. It was left unchanged to honor the no-repainting requirement.

## Prompt

```text
Use case: stylized-concept
Asset type: a single standalone raster illustration asset for a calm travel app's expired-share empty state, NOT a UI mockup.
Primary request: An elegant small willow branch with a few gently drooping and falling narrow willow leaves, muted low-saturation sage green, suspended above pale lake ripples and faint distant Chinese lake mountains.
Scene/backdrop: Completely plain solid warm cream background, exact intended base color #faf8f2. A very faint horizontal wash of still lake water in the lower half, soft distant mountain silhouettes and a small suggestion of low wooded shore. Water and mountain pigment fade naturally into the same cream background.
Subject: Centered delicate sage-green willow sprig, with two or three graceful leaves still attached and one detached leaf floating down toward concentric lake ripples.
Style/medium: Refined delicate hand-painted watercolor, restrained botanical detail and soft translucent pigment, subtle natural watercolor edges. Quiet, gentle, poetic and tasteful.
Composition/framing: One horizontal image, approximately 2:1 aspect ratio; landscape composition intended to downscale to around 660x360 px. Entire centered illustration visible, clear cream margins on all sides. Willow branch in the upper central area, pale mountains and water spread gently across the lower area, tiny concentric ripples near the center below the falling leaf. Main illustration occupies about 80 percent of width and 85 percent of height.
Color palette: Low-saturation sage green leaves, extremely pale gray-green mountains and lake, cream #faf8f2 background.
Constraints: Create ONLY the illustration, not an app screen. No words, no letters, no digits, no typography, no UI, no buttons, no cards, no QR code, no smartphone or device frame, no status bar, no icons, no border, no watermark, no logo. No people or extra objects. Background must stay a flat uniform warm cream outside the watercolor painting.
```
