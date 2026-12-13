# 详情页旅行意境缩略图

- 生成方式：内置 ImageGen，一次生成一张 2×2 图集，再确定性裁切和等比缩放。
- 性质：AI 旅行意境插画，不是地点、餐厅或住宿的核验实景照片。
- 视觉参考：`docs/design/approved-v2/04-trip-states.png`；奶油白、松绿和自然色的柔和写实水彩。
- 原图：`trip-thumbnails-atlas.png`。
- 最终输出：`thumb-lake.jpg`、`thumb-meal.jpg`、`thumb-rest.jpg`、`thumb-street.jpg`，位于 `packages/client/src/assets/v2/`，均为 240×240。
- 原图检查：1254×1254，四等分边界 627px；左上湖、右上午餐、左下休息角、右下老街，未见文字、人物、边框。
- 导出检查：JPEG 质量 84，四张依次为 18,609 / 17,984 / 14,150 / 18,291 字节，均小于 25,000 字节；仅确定性裁切、等比缩放和压缩，无重绘。

## 实际生成提示词

```text
Use case: stylized-concept
Asset type: one 2-by-2 atlas of square travel mood thumbnails for a slow-travel app. These are illustrative atmosphere images, NOT verified documentary photographs of real places, restaurants, or accommodation.
Primary request: Generate exactly four equally sized square scenes in a precise 2x2 grid on a square canvas. No gaps, borders, frames, white gutters, rounded corners, captions, or panel labels. Each quadrant is independently composed and the scene fully fills that quadrant. The vertical and horizontal divisions are exactly at the canvas midpoint so the result can be cropped into four square image assets.
Top-left quadrant: a peaceful Hangzhou West Lake-inspired shoreline, jade-green water, a near-side stone lakeside walking path and simple stone railing, softly hanging willow branches, hazy pine-green wooded hills in the background. No people.
Top-right quadrant: a comforting Chinese lunch on a modest natural wood restaurant table, a ceramic serving bowl with a warmly colored freshly cooked Chinese dish with vegetables, a small bowl of rice, a small cup of tea, and chopsticks. Appetizing but understated. No hands or people.
Bottom-left quadrant: a quiet small guesthouse resting corner, a beautifully made bed with soft cream linen beside a natural wood window and a small warm lamp, muted sage-green garden visible through the window. Soft late-afternoon light, restful and uncluttered. No people.
Bottom-right quadrant: an atmospheric Jiangnan old street, traditional dark timber and white plaster shopfronts with grey tiled roofs, a narrow stone-paved lane, a few warm orange lanterns, gentle late-afternoon light. No people, no signs with writing.
Style/medium: harmonious refined soft realistic watercolor illustration, grounded perspective and material detail, restrained painterly edges, detailed enough to read clearly after downscaling to 240x240. Not cartoon, not line-art, not flat vector.
Lighting/mood: calm, slow, inviting, natural soft light.
Color palette: warm cream, pine green, sage green, natural wood brown, quiet slate grey, subdued amber food and lantern highlights. Balanced natural colors, no neon saturation.
Constraints: one square image only; exact 2x2 equal quadrant arrangement; no text or writing of any kind, no numbers, no logos, no QR codes, no watermark, no people or body parts, no UI, no phone frame, no border or whitespace around/between quadrants. Do not blend scenes across quadrant boundaries.
```
