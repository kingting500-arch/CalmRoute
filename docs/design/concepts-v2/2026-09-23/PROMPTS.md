# V2 三方向原始生成提示词

日期：2026-09-23。使用内置 ImageGen，三次独立调用；未使用 CLI 或 CPA 图像接口。

以下顺序按本次主对话中生成结果的实际展示顺序记录。全部使用相同的旧首页与详情图作历史产品参考，不是照搬旧稿。每张图是一套设计的三个关键屏。

## 显示顺序 1：01-handbook.png

```text
Use case: ui-mockup.
Create realistic, production-quality UI designs with clear hierarchy, strong typography, intentional imagery, and purposeful spacing.

Concept name: 清爽旅行手册. Create ONE coherent visual direction for the Chinese WeChat mini-program 槐序行澜, expressed in THREE side-by-side screens of the SAME app: home, adaptive interview, itinerary proposal. This is one design system, not three alternatives. No concept title or option number printed on the image.

Target dimensions: each app viewport is exactly 390 x 844 logical pixels. Arrange the three portrait viewports left-to-right with 24px neutral gutters and 24px outer margin, on a landscape review board of approximately 1266 x 892 logical pixels; render high resolution. Preserve each viewport's natural aspect ratio. App content only: no device bezel, phone body, notch, Dynamic Island, OS status bar/clock/signal/battery, home indicator, device shadow, rounded phone masks or browser chrome. Use restrained native WeChat top navigation with its small capsule menu as actual app navigation.

Reference images: attached first image is the old implemented home; second is old approved detail. They are product-context references ONLY, not edit targets. Keep the Chinese brand name and welcoming travel character. Redesign the architecture completely: do NOT reproduce brown CTA palette, comfort/readiness gauges, robot icon, technical service panels, enormous empty-state artwork or dashboard layout from references. The repository context is <LOCAL_LEGACY_REPO>; existing stack Taro components with native WeChat navigation. Approved PRD asks for comfortable travel planned for non-planners, an adaptive one-question-at-a-time interview followed by one complete plan.

Visual language: editorial travel handbook, quiet warm ivory #FAF8F2, deep pine green #244F43, near-black charcoal #252D29, muted sage #E8EEE7 and restrained apricot accents #E9BA90. Clean Chinese sans-serif body around 15px and medium-weight 26–28px headlines. Intentional 24px horizontal padding, 8px spacing system, elegant long horizontal dividers, mostly flat surfaces. Use typography and spacing before cards. Minimal rounded 12–16px surfaces only for the input, selected choice and the primary action. No nested cards, heavy shadows or unrelated tabs, badges, score rings, banners or promotions. One green dominant CTA per screen. Touch controls at least 44px high and high-contrast readable text.

LEFT SCREEN — home, no existing plans:
Native top title “槐序行澜”.
Large left-aligned headline on two lines exactly “这趟旅行，\n交给我安排。”
Smaller supporting text “告诉我一点想法，剩下的交给我。”
A modest narrow editorial illustration of a lake, path and distant green hills occupying at most 120px height, no photo or advertising. Below it one generous text input area with heading “想去哪，怎么玩？” and placeholder “比如：杭州两天，带妈妈，想轻松点”.
Main button “帮我安排” with a small right arrow. Small reassuring line “不必先做攻略，也不用填长表单”.
Single quiet secondary link near bottom “我的旅行”. Do not add search on this empty home or a second create/FAB action.

MIDDLE SCREEN — one adaptive preference question:
Native title “了解你的旅行”, back chevron.
Small unobtrusive answered-summary row “杭州 · 2 天 · 带妈妈”, editable affordance “修改”.
Large question “这两天，你更想怎么过？”
Supporting line “选最接近的就好，也可以交给我。”
Three spacious full-width answer rows with short title + subline:
“慢慢逛，多休息” / “少走一点，留些发呆的时间” — visibly selected in pale sage, dark green check mark.
“经典景点都看看” / “把第一次来值得去的地方排好”
“吃好喝好，随心走” / “围绕美食和街巷慢慢探索”
A subtle optional line/input “还有想补充的吗？”
Bottom anchored primary button “就按这个安排”.
Quiet text action “你帮我选”. No chat bubbles, avatar, chatbot mascot, rigid step 2/3 labels or fake progress.

RIGHT SCREEN — a generated complete proposal BEFORE adoption:
Native title “你的安排”.
Headline “杭州，慢慢过两天”
Subtitle “2 天 · 日期未定”
One-sentence explanation “少走回头路，午后留出休息。”
Simple day switch “第 1 天” selected, “第 2 天” unselected, compact “调整一下” text affordance.
Short visible timeline, elegant left time rail:
10:00 “西湖慢走” / “留 90 分钟，累了就坐一会儿”
12:00 “湖边午餐” / “餐厅待选，先留足吃饭时间”
13:30 “回住处休息” / “午后留白，不赶景点”
16:00 “河坊街闲逛” / “走走停停，傍晚再出门”
Use only a small scenic image strip or thumbnail if it materially improves hierarchy; no fake map. Timeline must be the visual focus, not statistics.
Before footer a quiet fact line “住宿未定，暂按市中心出发”.
Bottom anchored main button “就按这个走”.
No scores, no fabricated verified badges, no live weather/price, no booking claims. This is a visual mockup using illustrative itinerary content, not a factual travel recommendation.

Current date anchor: 2026-09-23 Wednesday Asia/Shanghai. Show only relative Day 1/Day 2 and “日期未定”; do not copy August dates from references or invent weather.
Keep all Chinese text crisp, accurate and readable. Fit each 390x844 first screen with real spacing; simplify rather than crowd. Polished shippable UI, not a moodboard, infographic or presentation slide.
```

## 显示顺序 2：02-warm-journal.png

```text
Use case: ui-mockup.
Create realistic, production-quality UI designs with clear hierarchy, strong typography, intentional imagery, and purposeful spacing.

Concept name: 温暖轻插画. Create ONE coherent visual direction for the Chinese WeChat mini-program 槐序行澜, shown in THREE side-by-side screens of the SAME app: home, adaptive interview, itinerary proposal. This is one independent cohesive concept, not three alternatives. Do not print a concept title or option number.

Target dimensions: each app content viewport is 390 x 844 logical pixels; place three portrait viewports left-to-right with 24px gutters and 24px outer margin, landscape board approximately 1266 x 892 logical pixels. Render high resolution, preserve natural viewport ratios. No device bezel, phone body, notch, Dynamic Island, OS status bar/clock/signal/battery, home indicator, browser chrome, device shadow or rounded phone masks. A simple native WeChat page-title row and small WeChat capsule menu belong inside the app.

References: attached old home and old detail are historical product context only, not edit targets. Keep exact brand “槐序行澜” and welcoming comfortable travel theme, but REPLACE the old dashboard hierarchy, old brown primary buttons and old score rings. Repository context <LOCAL_LEGACY_REPO>, Taro native WeChat components. This redesign serves people who do not want to plan: a small adaptive interview leads directly to one complete arrangement, never an empty trip or a long form.

Visual language: a soft, welcoming pocket travel journal with SMALL distinctive modern editorial illustrations. Pale apricot/cream #FFF9F0 page, forest-olive #405A44 primary buttons, warm near-black #33332D, faint butter #F5E7BE and washed sage #DDE8D9 accents. Clean rounded Chinese sans-serif typography ONLY, medium 26px headings and readable 15–16px body, no calligraphy/serif. Hand-painted paper-cut-like landscape vignettes, a tiny lake and a walking path, calm grown-up design, no mascot/emoji/robot. Illustrations are limited accents occupying at most 20% of a screen; text and usable actions lead. 20–24px horizontal padding, one grouped surface when needed, generously spaced divider-based lists, modest 18–22px corners, flat and quiet. One dominant deep-green CTA per screen. No nested cards, no heavy shadows/gradients, no unnecessary metrics or navigation. Controls at least 44px high with readable contrast.

LEFT SCREEN — no existing trips:
Native page title “槐序行澜”.
Small airy landscape vignette near the upper right, heading LEFT-ALIGNED and prominent: “这趟旅行，\n交给我安排。”
Subtitle “告诉我一点想法，剩下的交给我。”
Below, a warm grouped writing area reminiscent of a clean notebook, not a chat bubble: short label “想去哪，怎么玩？” followed by generous multiline input placeholder “比如：杭州两天，带妈妈，想轻松点”. Avoid giant empty hero or tiny low-contrast captions.
Primary CTA “帮我安排”.
Quiet reassurance “不必先做攻略，也不用填长表单”.
Low-key bottom “我的旅行” link. No search, duplicated new-trip button, floating plus, promotions, or unsupported surprise-destination feature.

MIDDLE SCREEN — adaptive question:
Native title “了解你的旅行”, back chevron.
Small summary text “杭州 · 2 天 · 带妈妈” and “修改”.
Headline “这两天，你更想怎么过？”
Support line “选最接近的就好，也可以交给我。”
Put THREE choices in ONE joined answer surface with generous row padding and simple dividers, not separate chat bubbles/cards:
“慢慢逛，多休息” / “少走一点，留些发呆的时间” — selected pale sage row and clear dark green tick.
“经典景点都看看” / “把第一次来值得去的地方排好”
“吃好喝好，随心走” / “围绕美食和街巷慢慢探索”
One tiny illustrative leaf/tea detail may be beside the question, no avatars.
Optional short text entry “还有想补充的吗？”
Anchored footer CTA “就按这个安排”; subordinate “你帮我选”.
No fixed step counts, questionnaires, progress gauge, chat history or model name.

RIGHT SCREEN — proposed two-day arrangement:
Native title “你的安排”.
Headline “杭州，慢慢过两天”.
Subline “2 天 · 日期未定”.
Brief recommendation “少走回头路，午后留出休息。”
Small day selector “第 1 天” active and “第 2 天”; quiet “调整一下”.
Use a friendly clean daily-journal layout: two light section captions “慢慢开始” and “午后留白”, four spacious chronological rows with a subtle continuous time rail. No giant cover image and NO PHOTOGRAPHIC THUMBNAILS. A small lake/path illustration tucked beside day heading is enough.
10:00 “西湖慢走” / “留 90 分钟，累了就坐一会儿”
12:00 “湖边午餐” / “餐厅待选，先留足吃饭时间”
13:30 “回住处休息” / “午后留白，不赶景点”
16:00 “河坊街闲逛” / “走走停停，傍晚再出门”
Quiet bottom assumption “住宿未定，暂按市中心出发”.
Bottom dominant button “就按这个走”.
Do not add confidence percentages, scores, provider panels, weather, exact prices, fake verified/booking badges or additional actions.
This is illustrative UI content, not a factual validated travel recommendation.

Current date anchor: 2026-09-23 Wednesday, Asia/Shanghai. Use only “第 1 天”, “第 2 天”, “日期未定”; never copy August dates from old reference.
Keep Chinese crisp, accurate and fully legible. Fit every first screen in the specified viewport with natural spacing, no clipped controls. A polished buildable UI concept, not a moodboard, collage of styles, infographic or presentation.
```

## 显示顺序 3：03-route-sheet.png

```text
Use case: ui-mockup.
Create realistic, production-quality UI designs with clear hierarchy, strong typography, intentional imagery, and purposeful spacing.

Concept name: 极简路线卡. Create ONE independent coherent visual direction for the Chinese WeChat mini-program 槐序行澜. Show THREE side-by-side app screens sharing this one design system: home, adaptive interview, itinerary proposal. These are three states of ONE concept, not alternatives. Do not print a concept title or option number.

Target dimensions: each portrait app viewport 390 x 844 logical pixels. Three viewports left-to-right, 24px gutters and 24px outer margin, approximately 1266 x 892 logical pixel landscape board rendered at high resolution. Preserve viewport proportions. Show app content only: NO phone/device bezel, body, notch, Dynamic Island, OS status bar, clock/signal/battery, home indicator, browser chrome, device shadow or rounded phone mask. Use the native WeChat top page title/menu capsule within each app view.

Attached references: image one old home implementation, image two old approved detail. Use only the brand “槐序行澜”, Chinese travel context and practical existing mini-program surface. This is a FULL redesign, not an edit or faithful clone: do not inherit old brown theme, robot/score dashboard, empty-state landscape illustration or decorative rounded containers. Repository <LOCAL_LEGACY_REPO>, native Taro/WeChat. Product helps non-planners enjoy being arranged: a short adaptive interview, one usable itinerary, local adjustments, not a long manual form.

Visual direction: refined utilitarian travel field guide, the cleanest and most typography-driven option. Near-white #F8FAF8 background, ink #1D2822, precise dark forest #254D3C accents, quiet grey-green hairlines #DCE3DC, a restrained pale lime #E3EDB9 highlight only for a selected state. Modern high-quality Chinese sans-serif throughout, firm 26–28px headings, 15–16px body. Strict left alignment, consistent 24px margins, generous vertical rhythm, 8–10px subtle corners. Flat surfaces and clear horizontal rules, no shadows, gradients, giant art, scenic photos, cartoons, paper texture, emojis, serif type, stats/gauges, badges or promotional blocks. NO hero illustration at all. One clear dark-green CTA per screen, minimum 44px touch targets.

LEFT SCREEN — home, no existing trips:
Native top title “槐序行澜”.
Large elegant text headline “这趟旅行，\n交给我安排。”
Small support “告诉我一点想法，剩下的交给我。”
Immediately prioritize an inviting large writing field, clean border, label “想去哪，怎么玩？” and placeholder “比如：杭州两天，带妈妈，想轻松点”. This is the hero UI, not an image. Keep it 140–180px tall with no separate enclosing card.
Main full-width green button “帮我安排” directly below input.
Quiet line “不必先做攻略，也不用填长表单”.
Use negative space instead of filling the screen with feature cards. Near lower third a single thin divider then understated secondary row “我的旅行” with simple arrow. No second creation CTA, FAB, empty-home search, preference chips or surprise destination.

MIDDLE SCREEN — adaptive one-question screen:
Native title “了解你的旅行”, back chevron.
Small answered summary “杭州 · 2 天 · 带妈妈” and right “修改”.
Question prominent “这两天，你更想怎么过？”
Support “选最接近的就好，也可以交给我。”
Three well-spaced selectable rows separated by thin lines, not three floating cards:
“慢慢逛，多休息” / “少走一点，留些发呆的时间” — selected with slim dark-green leading bar, a very subtle pale-lime fill and a dark check.
“经典景点都看看” / “把第一次来值得去的地方排好”
“吃好喝好，随心走” / “围绕美食和街巷慢慢探索”
No decorative icons on choice rows; let type lead. Optional single underlined entry “还有想补充的吗？”
Anchored primary “就按这个安排”; understated “你帮我选”.
No chatbot avatar, chat bubbles, history, score, progress fraction or fixed steps.

RIGHT SCREEN — itinerary proposal before adoption:
Native title “你的安排”.
Headline “杭州，慢慢过两天”.
Subtitle “2 天 · 日期未定”.
Short reason “少走回头路，午后留出休息。”
Compact UNDERLINED day tabs “第 1 天” active, “第 2 天”, with “调整一下” aligned opposite. No large cover image.
Create a beautifully readable route sheet, not dashboard cards: four spacious stops along a fine left guide line, numbered small outlined stop markers as route indices, time labels and strong place title on same row, then a concise description. Use a modest integrated tinted band ONLY around the first upcoming stop if needed. No fake cartographic map.
10:00 “西湖慢走” / “留 90 分钟，累了就坐一会儿”
12:00 “湖边午餐” / “餐厅待选，先留足吃饭时间”
13:30 “回住处休息” / “午后留白，不赶景点”
16:00 “河坊街闲逛” / “走走停停，傍晚再出门”
End with thin rule and quiet note “住宿未定，暂按市中心出发”.
Pinned primary button “就按这个走”.
Do not add weather/temperature, fake business hours, exact transit times, prices, booked/verified claims, comfort score, model/provider labels or extra action grids.
This is fictional UI demonstration content, not a verified travel recommendation.

Current date anchor 2026-09-23 Wednesday Asia/Shanghai. All visible itinerary dates remain relative “第 1 天/第 2 天” and “日期未定”; ignore the August dates in attached old references.
Chinese copy must be crisp and accurate, all text readable, never microscopic. Fit first screens naturally with no cut-off controls. Focused, polished, buildable WeChat UI rather than a pitch deck or generic SaaS dashboard.
```

