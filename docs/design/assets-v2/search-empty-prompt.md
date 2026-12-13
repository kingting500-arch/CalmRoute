# 搜索无结果插画生成记录

- 模式：内置 ImageGen，单资产新生成，无付费 CLI。
- 视觉方向：`docs/design/approved-v2/01-home-states.png` 第四屏的搜索空态；已人工查看参考。
- 原图：`search-empty-illustration.png`。
- 网页图：`packages/client/src/assets/v2/search-empty.jpg`；等比缩放为 660×330，JPEG 质量 85，不重绘。
- 选择：采用首张原始生成结果，1774×887。背景定向校正尝试未进一步改善底色，因此未选用该尝试。
- 验证：无文字、无 UI、无手机框、无二维码；空白纸卡居中，深松绿放大镜手柄向右下方。背景视觉为奶油白但保留轻微水彩纸纹，并非像素级固定 `#FAF8F2`；未用代码改色或重绘。

## 实际生成提示词

```text
Use case: stylized-concept
Asset type: a single standalone raster illustration for a Chinese slow-travel app's search-no-results empty state. This is only the illustration asset, not a UI screen.
Primary request: A quiet minimal horizontal watercolor landscape with very pale sage-green distant hills and a few slender small trees, and a small blank upright itinerary paper card centered in front of the landscape. A deep pine-green magnifying glass overlaps the lower-right area of the paper; its circular lens faces the viewer and its handle extends diagonally down-right at roughly 45 degrees.
Scene/backdrop: completely uniform solid warm cream background #FAF8F2 extending all the way to every edge. Gentle faint watercolor hill shapes and small pale green trees fade naturally into this cream background.
Style/medium: refined understated editorial watercolor with soft translucent pale sage and mist-green washes; the magnifying glass has a clean slim pine-green outline. The itinerary card is softly rounded at corners, off-white and very subtle, fully blank.
Composition/framing: landscape canvas 2:1 aspect ratio; one small centered scene with ample cream margins, all elements fully visible. Hills form a low wide base behind the card; two slender trees on the left and one or two slender trees on the right. Card and magnifier together are modest in size and central, not a giant icon. Make the complete little illustration fill about 74% of the canvas width and 62% of its height.
Lighting/mood: calm, light, airy, reassuring, gentle.
Color palette: cream #FAF8F2 background, very light sage-green mountains and trees, deep pine green approximately #205C52 only for the magnifying glass. Keep high saturation and heavy contrast out of the landscape.
Constraints: exactly one illustration, zero text, no letters, no numbers, no typographic strokes, no horizontal writing lines on the card, no UI, no buttons, no search bar, no phone frame, no screen layout, no border around the canvas, no QR code, no logos, no watermark, no human figures. Do not recreate any phone screens. Paper card must remain blank.
```

## 背景定向校正提示词

```text
Use case: precise-object-edit
Input image: generated search-empty illustration, edit target.
Change only the blank background: replace all unpainted background with completely uniform solid cream #FAF8F2 (RGB 250, 248, 242), including every canvas edge. Remove background paper grain, vignetting, gradients and warm yellow discoloration. The blank background must be one flat digital color, not textured paper. Keep the pale watercolor mountains, small trees, blank itinerary card, and green magnifying glass unchanged in shape, position, scale, color and rendering. Preserve the 2:1 landscape canvas and full composition. Preserve the blank card with no writing. Add nothing. No UI, phone frame, text, symbols, QR code, logos or watermark.
```
