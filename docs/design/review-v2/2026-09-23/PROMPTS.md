# V2 全状态稿生成记录

日期：2026-09-23。工具：内置 ImageGen；8 次独立扩展生成，1 次局部文字校正。没有调用 CPA 或 CLI 图像接口。

## 公共提示词与参考

前 8 次调用的完整提示词由下面的公共前缀和对应编号正文直接拼接。均只附加已选方向 `docs/design/concepts-v2/2026-09-23/01-handbook.png` 为视觉参考；不是新风格探索。

```text
Use case: ui-mockup. Create production-quality Chinese WeChat mini-program UI state designs for 槐序行澜, as a faithful extension of the EXACT attached selected visual target. The attachment is a visual reference for design language and component styles, not an edit target. Do NOT redesign, switch palettes, introduce a new style or copy its three screens unchanged. New screens/states below must look like the same real app.

Locked visual invariants: warm ivory page #FAF8F2, deep pine-green primary #244F43, charcoal text, muted sage selected surfaces, restrained apricot for caution, elegant Chinese editorial/serif large headlines only as in reference, clear Chinese sans-serif 14–16px body and controls. Same 24px horizontal page padding, 8px spacing rhythm, same 12–16px corners, flat restrained UI, sparse green line icons, slim dividers, reference's watercolor lake/green-hills art only where needed. Scenic imagery is supporting not a giant background. Native WeChat page-title/navigation bar and small capsule menu, no custom fake OS chrome. No robotic avatar, chat walls, comfort/readiness score gauges, provider/model/token diagnostics, brown primary buttons, extra feature grids, or advertising. One dominant primary button in each state; secondary actions are quiet text/outline. Tap areas at least 44px and contrast at least 4.5:1 for body. Use authentic typed UI Chinese, accurate and legible.

Dimensions: every phone CONTENT viewport targets exactly 390x844 logical pixels. Arrange only the requested number of screens left to right, equally scaled, on a neutral narrow-gutter landscape review board. Use 24px gutters/margins, render high resolution. Preserve 390:844 content aspect ratio. No device/phone body/bezel/notch/Dynamic Island, status-bar clock/signal/battery, home indicator, device shadow, rounded device masks or browser chrome. No exterior concept headings or option numbers. Do not cram a long page into one screen: render the specified scroll position. Small state labels may appear above each viewport OUTSIDE app content only if needed to distinguish states.

Current date anchor 2026-09-23 Wednesday Asia/Shanghai. If dates are used: today 9月23日 周三; upcoming weekend 9月26日 周六 and 9月27日 周日. Dates unset must remain 第1天/第2天 and 日期未定, with no fabricated calendar date or forecast. All itinerary/place/timing content is UI demonstration, not a verified real travel recommendation; do not mark fake bookings or data as verified. Do not invent weather, price or transport facts unless explicitly marked 示例/估算.

Repository context: <LOCAL_LEGACY_REPO>, actual Taro WeChat app. The approved PRD centers one short adaptive interview leading to a complete plan; these are additional state mockups awaiting full visual approval, not implemented screens. Avoid adding features outside the exact state briefs.

```

## 01 首页有数据、加载、请求失败、搜索无结果

结果：01-home-states.png。

```text
BOARD: home and list states, FOUR screens left to right (4 x 390x844; board around 1680x892).
1 HOME WITH TRIPS. Native title 槐序行澜. Editorial heading “下一趟，慢慢出发。” small subline “你的安排都在这里”. An unobtrusive search row “搜索我的旅行”. Hero upcoming trip uses reference lake thumbnail, title “杭州，慢慢过两天”, “9月26日—9月27日 · 周末出发”, concise “少走路，午后留白”. Main full-width green button inside/under hero “查看这趟安排”. Under simple section heading “我的旅行” one compact row “苏州两日 · 日期未定 · 草案”, trailing chevron. One secondary text at bottom “再安排一趟”, NOT another dominant new action, no FAB, no score.
2 LOADING HOME. Same navigation and title, subtle greysage skeleton in the trip/title/button slots, readable line “正在找回你的安排…”. No fake trip text or enabled primary create button while data loading. No fabricated percentage, no giant spinner. Footer quiet “稍等片刻”.
3 HOME REQUEST FAILURE. Same navigation; small neutral line icon, title “暂时没连上”, supportive text “你的行程还在，连接恢复后再试一次。” One green button “重新加载”. No empty-trip illustration implying data deletion. Small “不会重新生成或修改行程” under button. This is data-fetch failure, not a model-generation failure.
4 SEARCH NO RESULTS. Native title “我的旅行”, real search input with text “厦门” and subtle clear icon, text action “取消”. Heading “没有找到这趟旅行”, subtitle “试试目的地或行程名称”. One green primary “清空搜索”. No fabricated result cards, no competing create CTA. Use calm spare layout.
Preserve reference design hierarchy, serif only large headings, same green buttons. Make all four screens distinct states with ample margins, do not crowd or clip.
```

## 02 未定日期、时间冲突、偏好修改

结果：02-interview-states.png。

```text
BOARD: adaptive interview edge states, THREE screens (each 390x844) left to right.
1 DATE UNDECIDED. Native title “了解你的旅行”. Summary pill “杭州 · 2 天 · 带妈妈” with “修改”. Large question “准备哪天出发？” support “还没定也没关系，先把安排想好。” Three answer rows: “这个周末” / “9月26日—9月27日”; “选其他日期” / “按你的出发时间安排”; “日期还没定” / “先按第1天、第2天保存” selected muted sage with green check. Quiet reassurance “没有日期时，不生成对应天气预报”. One bottom primary “继续”. No forced calendar, no fake today default, no rigid step counter.
2 CONFLICT CLARIFICATION. Native title “确认一个小细节”. Main heading “这两项安排，时间撞上了”. Calm explanatory line “先保留你已经确定的返程。” A concise comparison showing user-entered constraints: 17:00 “杭州东返程车” small lock and “你已固定”; versus 16:00—18:00 “河坊街闲逛” with apricot “时间重叠”. Below one selected recommendation row “保留返程，调整闲逛时间”. Supporting text “其他回答不用重填”. One primary “按这个修改”. Secondary text “我来改时间”. This is correcting the user's contradictory preferences, not a scary system error. No model name or provider panels.
3 OPTIONAL PREFERENCE EDIT BOTTOM SHEET, not a mandatory new step. Dimmed itinerary proposal behind a bottom sheet occupying ~75% screen. Sheet title “修改这次的偏好”, close icon; compact grouped editable rows “目的地 / 杭州”, “时长 / 2 天”, “日期 / 还没定”, “节奏 / 慢慢逛，多休息”, “同行 / 带妈妈”. Small text “只用于这次安排”. Distinct note “已有固定项目会保留”. Primary “保存修改”. Quiet “取消”. Do not add unrelated settings, budget questionnaires, login fields or a long multi-step form. Bottom sheet design has same reference green and warm ivory, legible full-size rows.
Keep the adaptive interview a calm single-question experience. Match selected reference absolutely.
```

## 03 生成中、离开后恢复、生成失败、基础方案

结果：03-generation-states.png。

```text
BOARD: generation lifecycle, FOUR 390x844 screens left to right.
1 RUNNING GENERATION. Native title “正在安排”. Large heading “把这两天，安排得舒服一点。” Small modest lake/path vignette matching reference, no big hero. Summary “杭州 · 2 天 · 慢节奏”. Three honest stage rows: checked “已了解你的偏好”, active small spinner “正在安排每天路线”, inactive “接着检查是否太赶”. Do NOT show numerical percentage. Reassurance “可以先离开，回来继续看”. One green action “返回首页”; subtle “取消本次生成”.
2 RESUMABLE JOB ON HOME. Native title 槐序行澜. Normal compact home title “你的旅行，正在安排。” One task row/card “杭州两日” with status “正在检查路线”, subline “回答已保存，无需重新填写”. Dominant “查看进度”. Below quiet “我的旅行” and one compact existing trip “苏州两日 · 已保存”. No fake completion, no duplicate generate CTA.
3 GENERATION FAILURE. Native title “这次没安排好”. Small calm disconnected path illustration and headline “没关系，回答都还在。” Text “这次生成没有完成，你可以稍后重试。” Compact summary “杭州 · 2 天 · 带妈妈”. Primary “重新尝试”. Secondary “返回首页”. No technical 500, timeout stacks, provider/model names, no claim that a real plan exists or payment refunded. No auto-retry promise.
4 HONEST BASIC FALLBACK. Native title “先给你一份基础安排”. Small discreet amber note “个性化生成暂不可用”. Text “这份是基础路线，还没有完全按你的偏好调整。” Compact clear route preview “第1天 · 西湖周边慢走” / “第2天 · 老街与休息”, supporting “具体时间和住宿待你确认”. Primary “查看基础安排”. Secondary “保留回答，稍后再试”. Keep helpful and honest, not error-dominant; do not label fully verified or personalized or ready-to-go.
Fit text comfortably, maintain same selected design typography and buttons. All stage wording legible.
```

## 04 出发前、在途中、详情下半屏

结果：04-trip-states.png。

```text
BOARD: adopted trip detail, THREE screens left to right, each 390x844. Small external labels may read 出发前 / 在途中 / 详情下半屏.
1 BEFORE DEPARTURE, saved dated trip. Native title “杭州两日”, quiet share icon/menu. Main heading “杭州，慢慢过两天”. Subline “9月26日—9月27日 · 周六出发”. Same narrow scenic lake photo from visual reference, then short reassuring “安排已保存，随时都能调整。” Underlined/pill day selector “第1天” / “第2天”, selected day 1. Timeline visible with 10:00 “西湖慢走”, 12:00 “湖边午餐”, 13:30 “回住处休息”, 16:00 “河坊街闲逛”; short sublines as selected original. Quiet compact amber notice “住宿未定，暂按市中心出发”. Primary “查看完整安排”. Secondary “调整一下” as small text, not a second green button. No readyness/comfort scores.
2 ON THE TRIP. Native title “今天的安排”. Small date “9月23日 周三 · 第1天”. Big heading “下一站，西湖慢走”. Small text “10:00 开始 · 今天不赶路”. The next-stop panel is the visual focus, landscape thumbnail, place name “西湖”, support “路线与路况以导航结果为准”. One prominent green button “导航过去”. Below two quiet equal secondary text actions “已到达” and “今天先跳过”. Simple remaining itinerary list “12:00 湖边午餐” “13:30 回住处休息” “16:00 河坊街闲逛”. Small link “查看全部行程”. No fake live GPS, no made-up route duration, no weather claim, no automatic check-in. Navigation is the only dominant action.
3 LONG PAGE LOWER SCROLL POSITION. Native title “杭州两日”, day 2 tab visible. Main visible section “第2天 · 留点余地”. Timeline 10:00 “老街早餐” subline “餐厅待选”; 11:30 “自由安排” subline “把时间留给喜欢的地方”; 15:30 “准备返程” subline “预留前往车站的时间”; 17:00 “杭州东返程车” small lock “你已固定”. Below divider an EXPANDED light suggestion “想再轻松一点？” with rationale “返程当天少安排一个活动，空出整理行李的时间。” inline text “预览调整”. Then collapsed simple rows “出发清单” and “分享与海报”. Bottom single primary “调整这一天”. This is lower scroll position, not an entire long page squeezed into one viewport. No metric dashboard, no duplicate adopt button on a saved trip.
Maintain selected style, accurate Chinese, native nav, one dominant action per screen, useful information above the fold.
```

## 05 调整预览、固定保护、预览过期、应用与撤销

结果：05-adjustment-states.png。

```text
BOARD: controlled adjustments and undo, FOUR 390x844 screens left to right.
1 ADJUSTMENT PREVIEW. Native title “调整预览”. Heading “晚点出门，也来得及。” Subline “只调整第1天 · 3处时间变化”. Three clean before→after comparison rows: “西湖慢走 10:00 → 11:00”, “湖边午餐 12:00 → 12:30”, “回住处休息 13:30 → 14:00”. Muted sage unchanged row “第2天 17:00 返程车 · 你已固定” with lock. Concise bottom line “确认后才会修改，其他安排保持不变”. Primary “确认这次调整”. Secondary “先不改”. No automatically applied badges.
2 LOCKED ITEM. Native title “固定安排”. Small lock icon. Headline “这项安排，会替你保留。” Row “第2天 · 17:00” / “杭州东返程车” / “你已固定”. Paragraph “自动调整不会改动这项。如果你要改时间，可以手动编辑。” Primary “保留固定，调整其他”. Text link “我来编辑这项”. Keep calm, owner-controlled, no bright-red error.
3 STALE PREVIEW CONFLICT. Native title “调整预览”. Headline “行程刚刚更新了”. Text “这份预览已经过期，还没有修改你的行程。” Small old-preview comparison faded behind an outlined notice “请根据最新安排重新预览”. Primary “刷新预览”. Secondary “返回行程”. No technical 409, no raw revisions, no forced overwrite or green success.
4 APPLIED CHANGE WITH UNDO. Native title “杭州两日”. Compact success surface “已按新节奏更新” and visible small text button “撤销这次调整”. Timeline updated “11:00 西湖慢走”, “12:30 湖边午餐”, “14:00 回住处休息”, “16:00 河坊街闲逛”. Narrow note “返程安排未变”. Reference scenic image as a very small top strip only, timeline readable. Primary “查看完整行程”. Undo is visibly available and separate from the primary, not hidden in a menu.
Match selected reference UI, enough whitespace, no score rings or large route maps.
```

## 06 新增校验、交通编辑、地图权限拒绝、保存失败（已修正）

结果：06-editor-states.png。

```text
BOARD: node editing, FOUR 390x844 screens left to right. These are secondary manual-edit screens, not the new onboarding. Use compact legible sans-serif form fields and selected reference ivory/green controls, fixed bottom save button above safe padding. No hero illustration.
1 ADD / FIELD VALIDATION. Native “新增安排”. Small type selector “景点” selected, “餐饮”, “休息”, “交通”. Title field label “名称” currently blank with placeholder “给这项安排起个名字”, visible short field error “请填写名称” in restrained warm red. Place row “地点 / 搜索或手动填写”. Date “9月26日”, time fields “10:00” and “11:30”, note “结束时间需晚于开始时间”. Optional textarea “备注（选填）”. Bottom primary “保存安排”. No unrelated preferences.
2 EDIT LOCKED TRANSPORT. Native “编辑安排”. Type “交通”. Filled fields “名称 / 杭州东返程车”, “车站 / 杭州东站”, “日期 / 9月27日”, “出发时间 / 17:00”. A green switch ON beside “固定这项安排”; support “自动调整时保留时间与地点”. Optional note “提前到站，预留检票时间”. Bottom green “保存修改”. Quiet text “删除这项” at a safe separated position. This is user-entered sample data, not a purchased booking.
3 MAP PERMISSION DENIED. Native “编辑安排”. Existing title “西湖慢走”. Location section shows muted amber notice “未开启位置权限” and text “仍可手动填写地点，内容不会丢失”. Text action “去设置”, clearly subordinate. Manual location input filled “西湖”; note “手动地点尚未校验，暂不能直接导航”. Other visible fields “9月26日”, “10:00—11:30”, optional remarks. Bottom primary “保存修改”. Do not force permissions to save, do not display made-up map coordinates.
4 SAVE FAILED PRESERVING FORM. Native “编辑安排”. Top inline warm red banner “保存没成功，填写内容仍保留”. The same populated form “西湖慢走”, “西湖”, “9月26日”, “10:00—11:30”, note “走累了就找地方坐一会儿”. Bottom primary “重新保存”. Small subordinate “稍后再试”. No green success toast or clearing form. Keep actual values readable.
Use clear labels, field-level errors, consistent spacing. No dense decorative cards around every row.
```

## 07 分享有效、失效、暂时请求失败

结果：07-share-states.png。

```text
BOARD: public sharing, THREE 390x844 screens left to right.
1 VALID SHARED ITINERARY. Native title “朋友分享的旅行”. Editorial heading “杭州，慢慢过两天”. “9月26日—9月27日 · 2天”. Same beautiful narrow reference lake photo. Caption “少走回头路，午后留出休息。” Day tabs 第1天 / 第2天. Read-only timeline 10:00 西湖慢走, 12:00 湖边午餐, 13:30 回住处休息, 16:00 河坊街闲逛, concise sublines. One primary bottom “保存为我的行程”. Fine print “保存后可按你的喜好调整”. No original owner's private interview, budget, private notes, login IDs, management buttons, QR or score. It is not secretly editable.
2 EXPIRED OR REVOKED LINK. Native title “分享已失效”. A restrained link/leaf vignette. Headline “这份分享，暂时打不开了。” Text “链接可能已过期或被取消，请朋友重新分享。” Primary “返回首页”. No protected itinerary preview or owner data. Do not call it a network failure, do not offer a retry button that suggests expiry will resolve.
3 TEMPORARY SHARE LOAD FAILURE. Native title “查看分享”. Small neutral network icon. Headline “暂时没加载出来”. Text “可能是网络开了个小差，可以再试一次。” Primary “重新加载”. Secondary “返回首页”. No “已失效” label because this is a transient load error. No leaked raw HTTP error or empty fabricated itinerary.
Maintain reference's comfortable adult tone and clear typography; no new brand or layout language.
```

## 08 海报预览、生成中、相册权限拒绝

结果：08-poster-states.png。

```text
BOARD: poster sharing and album permission, THREE 390x844 screens.
1 POSTER PREVIEW READY. Native title “旅行海报”. A centered printable portrait poster sitting on the ivory app surface, NOT a phone frame. Poster uses same selected brand palette, top small 槐序行澜, editorial headline “杭州，慢慢过两天”, date “9月26日—9月27日”, tasteful landscape lake illustration/photographic strip consistent with reference. Short readable summaries “第1天 · 西湖慢走，午后留白” and “第2天 · 老街闲逛，从容返程”. Bottom a small circular code area CLEARLY labeled “示意码” (nonfunctional demo, do not imply actually scannable). Poster must omit private remarks and preference interview. Under preview short text “分享一份舒服的安排”. One green primary “保存到相册”; quiet “返回行程”.
2 POSTER GENERATING. Native title “旅行海报”. A faded/skeleton poster silhouette with real design layout hints, centered unobtrusive spinner and text “正在生成海报…”. Small support “完成后就可以保存”. Bottom disabled muted button “生成中…”. Secondary “返回行程”. Do not show fake progress percentage or enabled save while unavailable; no error.
3 ALBUM PERMISSION DENIED. Native title “旅行海报”. Ready poster in dimmed background same as screen1. App-owned explanatory bottom sheet (not a forged OS permission dialog), heading “还差一步，允许保存到相册”, description “打开设置后开启相册权限，就能把这张海报保存下来。行程不会受到影响。” Primary “打开设置”; quiet “暂不保存”. No forced permission to view itinerary, no claim already saved, no real personal data. Keep native top navigation visible.
Use same selected typography/art direction, clean readable Chinese, generous spacing and comfortable tap targets.
```

## 编辑页局部校正

初稿：exec-3f6b1ec6-47db-486b-ab72-48fa0911fed4.png。校正结果：exec-ae3fdc2a-6197-4792-8b27-0d5b1f866c22.png，交付目录只收录校正稿。

参考/编辑目标为初稿本身，使用以下完整提示词：

```text
Use case: text-localization / precise UI text correction.
The attached image is the EDIT TARGET, a four-screen Chinese WeChat node-editor UI board.
Make exactly ONE tiny text change and preserve everything else: in the LEFTMOST screen only, the field under “结束时间” currently shows “11:30”. Replace that value with “09:30”. The start time remains “10:00”. This intentionally invalid end-before-start example makes the red field error “结束时间需晚于开始时间” truthful.
Preserve the other three screens unchanged, including their valid “10:00” and “11:30” times. Preserve all forms, names, icons, colors, dimensions, whitespace, title, typography and overall composition. Do not redraw into a different design, add content, change error text, or alter any other time. Output the same four-screen board at the original aspect ratio and resolution.
```

