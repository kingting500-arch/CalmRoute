# Network error illustration

Generation mode: built-in ImageGen; one newly generated illustration, not a crop of the approved UI mockup.

Use case: illustration-story
Asset type: isolated horizontal network-error empty-state illustration for a calm Chinese travel mini-program.
Primary request: a delicate, very pale sage-green watercolor illustration of Hangzhou West Lake, distant rolling mountains, a little traditional pagoda on the far right bank, and still lake water with soft reflections. Above the middle of the lake, place one simple disconnected wireless-network symbol: three softly rounded sage-green Wi-Fi arcs and a small dot, with a small darker muted-green circular badge containing a cream-white X overlapping its lower-right side. The symbol must be clear but quiet, using clean softly painted shapes.
Composition/framing: a wide, approximately 2:1 isolated scene on a 1320 by 720 horizontal canvas, intended to be downscaled to 660 by 360. The watercolor landscape occupies the lower two-thirds with mountains and water tapering into generous clean negative space; the Wi-Fi symbol floats in the upper-middle, visually integrated but separate from the landscape. Keep the whole illustration inside the image with comfortable margins. Small pale tree masses on both banks, sparse fine water ripples, and one small pagoda only.
Style/medium: refined airy East Asian watercolor on a smooth cream surface, feather-soft edges, minimal and understated, matching an elegant editorial travel-app empty state. Soft low-contrast brush texture only within the painted subjects. No photorealism, no 3D, no hard dark outlines.
Color palette: pale desaturated celadon and sage greens, misty pale blue-green hills, a muted forest-green disconnect badge, all very gentle. Exact flat background color #faf8f2 everywhere outside the painting; no paper grain on the background, no shadow, no vignette, no border.
Constraints: produce only the illustration asset, not an app screenshot. No text of any language, no labels, no letters except the simple geometric X inside the small status badge, no buttons, no navigation, no UI layout, no QR code, no phone frame, no watermark, no logo, no people, no extra objects.

## Targeted refinement

Refine this same illustration into an isolated empty-state asset, not an edge-to-edge panorama. Keep the same pale sage watercolor art direction, the centered disconnected Wi-Fi arcs with circular X badge, one small pagoda on the right, distant mountains and still lake. The single change is the background and outer containment: use an absolutely flat solid cream #faf8f2 background with NO paper grain, NO noise, NO texture, NO vignette anywhere outside the painted watercolor objects. Make the entire painted scene and all trees sit comfortably inside the canvas with about 8 percent clean empty margin at left and right, and feather the landscape and reflections to the flat cream background rather than running off the edge. Make the side trees smaller to maintain the airy empty-state feeling. The background must be a smooth uniform flat color, not watercolor paper. Wide 11:6 canvas. No text, no labels, no UI, no phone, no watermark. Preserve the Wi-Fi symbol and gentle lake scene.

## Output

- Source: `network-illustration.png` (1698 x 926).
- Web asset: `packages/client/src/assets/v2/network-error.jpg` (660 x 330, JPEG quality 85, 19,809 bytes).
- Web processing: deterministic centered crop from 1698 x 926 to 1698 x 849 (empty upper/lower margin only), high-quality bicubic downscaling, and JPEG compression; no recoloring, compositing, or drawing edits. The temporary Web PNG was removed after the requested JPEG replacement.
- QA: visually checked against the third state of `approved-v2/07-share-states.png`; the scene and disconnected Wi-Fi motif are present, no text/UI/phone/QR code. Background is generated warm cream and may differ by a few RGB values from the requested exact CSS hex; it is not pixel-guaranteed #faf8f2.
