# Design QA

> 2026-12-16 更新：以下早期紀錄（2px/min、手機雙欄 dropdown 等）已被後續改版取代，只作歷史參考。現行規格：手機單欄、節目卡按內容高度展開（最少 48px）、四欄桌面、跨午夜重疊並排顯示、同日改動截齊並標示結束時間估計。現行行為以 README 同程式碼為準。

Reference: user-supplied calendar screenshot, used locally as a structural reference and not published.

Target layout:

- Time runs vertically on the left from 00:00 to 24:00.
- Channels run horizontally across a sticky header.
- Programme blocks are positioned and sized from their real start and end times.

Checks performed:

- Desktop production build plus local browser QA: 1044 × 478 viewport, 14 channel headers, 25 hourly labels, 613 programme blocks.
- Mobile browser QA: 390 × 844 viewport, no page-level horizontal overflow; the EPG itself scrolls horizontally.
- Mobile density QA: the EPG now starts around y=288 with about 556px visible in a 390 × 844 viewport; two channel columns fit beside the time axis.
- Mobile channel navigation: two native channel dropdowns are shown above the EPG, and selecting a channel scrolls horizontally to that channel.
- Programme density: 30-minute blocks now render at 60px tall, giving room for the time row plus wrapped titles.
- Desktop channel density: desktop EPG shows four channels beside the time axis at a time, with horizontal scroll for the remaining channels.
- Channel priority: first visible channels are 31, 77, 81, 99, followed by the remaining channels in their original order.
- Date navigation: next day and previous day both update the selected schedule.
- Filters and search: operator filtering and programme search both update the grid.
- Current time: red time line is centered on first load within 1px in desktop and mobile QA; “跳到而家” control uses the same centered position.
- Live state: currently airing programme blocks render with a high-contrast light background, accent outline, and “播放中” badge.
- Programme text: each non-micro programme block uses a consistent metadata/title/description structure, with metadata shown as `HH:mm-HH:mm (N分鐘)`.

Issues found and fixed:

- P1: short programme blocks produced crowded text. Blocks under 18px now render as clean timeline markers with details available from their link title.
- P1: the mobile date input caused page-level horizontal overflow. It is hidden at the mobile breakpoint; arrows and the seven-day strip remain available.
- P2: symbolic text controls were replaced with Phosphor icons.
- P1: first-load current-time scroll ignored the sticky header height, leaving the red line below center. Scroll calculation now includes header height.
- P2: currently airing blocks were not visually distinct enough. Live blocks now use high-contrast highlighting.
- P2: programme block typography was inconsistent. Blocks now use the same metadata/title/optional-description layout.
- P1: mobile chrome left the actual EPG using only about half the screen. Mobile header, date controls, filters, summary, and picker spacing were compacted; the guide summary is hidden on mobile.
- P1: mobile users could only swipe across many channels. Two mobile-only dropdowns now jump directly to selected channels while preserving horizontal swipe.
- P2: compact programme blocks put time and title on one row. Compact blocks now keep the title on the next line.
- P2: desktop top chrome wasted vertical space. Header, date controls, week strip, controls, and guide summary were reduced.
- P1: 30-minute programme blocks were too short for long programme names. The minute scale now uses 2px per minute, so 30-minute blocks are 60px tall.
- P1: long programme titles were truncated by single-line ellipsis. Programme titles and descriptions now wrap naturally inside the block.
- P2: wide desktop screens showed too many channels at once. Desktop channel width now fits four channels beside the time axis.

Final result: passed.

## 2026-10-11 content-sized programme update

The older checks above describe historical layouts. Current delta measures a shared ProgrammeContent component for all cards, including five-minute/no-description items; each has a minimum 48px touch height. ResizeObserver watches intrinsic content and font loading. A shared piecewise timeline maps cards, ticks, now-line and scroll targets. Real source overlaps use separate lanes without changing programme labels.

Automated geometry checks cover one/five/fifteen-minute items, simulated long-title/preview intrinsic heights at narrow widths and large fonts, shared-axis alignment, midnight clips, source overlap lanes, minimum targets, channel 81 and arbitrary channel selection, duplicate-slot swaps, latest-request guards and the browser-visible viewport intersection. They do not prove actual text wrapping or touch interaction.

No Mac browser surface is available for local visual QA. Parent cloud QA of the published predecessor independently found blank 12.5px five-minute cards and a jump target at y=696 on a 1165×757 desktop viewport. Responsive CSS at 666px was checked by ordinary browser zoom, not genuine mobile emulation. Actual visual inspection of this change remains pending; publication is tracked in GitHub PR and workflow history.
