---
name: Gom Feed
description: A compact, light working surface where Vietnamese sellers find and answer possible customers.
colors:
  ink-black: "#1c1a17"
  ink-black-hover: "#3a3631"
  ink-black-active: "#000000"
  on-ink: "#ffffff"
  warm-paper: "#fdfcfa"
  sheet-white: "#ffffff"
  hover-wash: "#f4f2ee"
  raised-tray: "#f6f4f0"
  hairline: "#e7e3dc"
  hairline-hover: "#d5cfc5"
  hairline-faint: "#efebe5"
  ink: "#1c1a17"
  ink-secondary: "rgb(28 26 23 / 0.78)"
  ink-muted: "rgb(28 26 23 / 0.66)"
  ink-subtle: "#a39d93"
  tone-ok: "#166534"
  tone-warn: "#854d0e"
  tone-err: "#b91c1c"
  tone-info: "#1d4ed8"
  tone-off: "#57534e"
  hot: "#b93c0a"
typography:
  display:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.625rem"
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: "-0.025em"
  headline:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.5rem"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "-0.025em"
  title:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 600
    lineHeight: 1.4
    letterSpacing: "-0.025em"
  body:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "-0.011em"
  label:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 500
    lineHeight: 1.4
    letterSpacing: "-0.011em"
  meta:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 400
    lineHeight: 1.33
  mono:
    fontFamily: "JetBrains Mono, ui-monospace, SF Mono, Menlo, monospace"
    fontSize: "0.8125rem"
    fontWeight: 400
rounded:
  xs: "4px"
  sm: "7.2px"
  md: "9.6px"
  lg: "12px"
  xl: "17px"
  full: "9999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
components:
  button-primary:
    backgroundColor: "{colors.ink-black}"
    textColor: "{colors.on-ink}"
    typography: "{typography.label}"
    rounded: "{rounded.lg}"
    padding: "0 12px"
    height: "36px"
  button-primary-hover:
    backgroundColor: "{colors.ink-black-hover}"
  button-outline:
    backgroundColor: "{colors.paper-grey}"
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    rounded: "{rounded.lg}"
    padding: "0 12px"
    height: "36px"
  button-ghost:
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    rounded: "{rounded.lg}"
    padding: "0 12px"
    height: "36px"
  input:
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    rounded: "{rounded.lg}"
    padding: "4px 12px"
    height: "36px"
  card:
    backgroundColor: "{colors.sheet-white}"
    textColor: "{colors.ink}"
    rounded: "{rounded.xl}"
    padding: "20px"
  status-badge-ok:
    textColor: "{colors.tone-ok}"
    typography: "{typography.meta}"
    rounded: "{rounded.full}"
    padding: "0 8px"
  nav-item-active:
    backgroundColor: "{colors.sheet-white}"
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    rounded: "{rounded.sm}"
    padding: "8px"
---

# Design System: Gom Feed

## Overview

**Creative North Star: "The Seller's Desk"**

Gom Feed is the desk a seller works at: light, tidy, and everything within reach. Posts, leads and drafts arrive from many sources at once, so the surface stays calm. It uses warm white paper, white sheets edged with hairlines, and one warm ink black that only ever points at what to do next. The ink is the same family as the text, so the page reads as quiet and premium rather than as a copy of Facebook; it means "act", never "decorate".

The desk is dense on purpose. Controls are 36px on desktop and their text is 14px like the body, and a list and its detail sit side by side from 1440px. On a phone the same desk opens up, with 40px controls and 16px input text, so iOS never zooms. Light and dark themes share every rule; only the values change.

Controls are compact and sure-handed: small, firm, and they answer the press with a slight scale. State is always a word on a tinted pill, never a color alone. Gom Feed must never look like a flashy MMO or spam tool, with loud gradients, blinking red badges or a "scraper" feel. The user's account is at stake, and the interface should look as careful as the product is.

**Key Characteristics:**
- A warm white ground (`warm-paper`) with white sheets and hairline edges; resting surfaces cast no shadow.
- One brand color, warm ink black, used for the primary action, focus, the selected mark and links. The only hue outside the status tones is `hot`, for a hot lead.
- Geist at small, tight sizes (12–26px), with JetBrains Mono for ids, counts and technical values.
- Status as text on a tinted pill with a dot: ok, warn, err, info, off.
- Desktop-first density; phones get larger touch targets, not a different design.

## Colors

A warm greyscale carries everything, and the warm ink black marks action. Dark mode turns the ink to paper (`#f3f0eb` fills with dark text).

### Primary
- **Ink Black** (`ink-black`): the fill of every primary button (17:1 with white), rings, focus outlines, the 2px selected-row rail, indicators and chart series one. Hover lightens to `ink-black-hover`, press goes to `ink-black-active`.
- **Links:** `text-link` is the ink itself, so a color difference cannot mark a link. A text link (`a.text-link`) always carries a 35% underline that turns solid on hover (`theme.css`).
- **Ink Wash** (`rgb(28 26 23 / 0.05)` light, `rgb(243 240 235 / 0.08)` dark): the tint of a selected row, card or segmented option, together with the rail.

### Neutral
- **Warm Paper** (`warm-paper`): the page ground behind everything.
- **Sheet White** (`sheet-white`): cards, panels, popovers and the active sidebar row.
- **Hover Wash** (`hover-wash`): hover and muted fills.
- **Raised Tray** (`raised-tray`): the sidebar and the track behind filter pills.
- **Hairline** (`hairline`): card rings, input strokes and dividers; `hairline-hover` on hover, `hairline-faint` for rules inside a panel.
- **Ink** (`ink`): primary text. `ink-secondary` for sidebar text, `ink-muted` for descriptions, meta and placeholders, `ink-subtle` only for decoration and never for text that has to be read.

### Status tones
Each tone is a dark foreground on its own 14–24% tint: `tone-ok` on green, `tone-warn` on amber, `tone-err` on red, `tone-info` on blue, `tone-off` on grey. The dark theme lifts each foreground (for example ok becomes `#4ade80`) and keeps the tint.

### Named Rules
**The One Ink Rule.** A solid ink fill or rail means "act here" or "you are here". If an element is ink-filled and clicking it does nothing, it is wrong.

**The Word-First Rule.** No state is shown by color alone. Every tone sits next to a word, and the badge's dot is decoration.

**The Token-Only Rule.** No raw hex or px in `.tsx`; everything goes through `tokens.css` and `theme.css` (enforced by `src/test/conventions.test.ts`).

## Typography

**Display Font:** Geist (with ui-sans-serif, system-ui)
**Body Font:** Geist (with ui-sans-serif, system-ui)
**Label/Mono Font:** JetBrains Mono (with ui-monospace, SF Mono, Menlo)

**Character:** one neutral grotesque used small and tight, slightly negative tracking on everything, bold only for headings and numbers. Both families load the `vietnamese` subset, so stacked diacritics (ặ, ẫ, ổ) render true.

### Hierarchy
- **Display** (700, 26px, 1.15): the headline number on a stat card. Uses tabular numerals.
- **Headline** (700, 24px, 1.2): a screen's title in its page header. One per screen.
- **Title** (600, 15px, 1.4): card and panel titles.
- **Body** (400, 14px, 1.5): the default text of the page and of post content.
- **Label** (500, 13px): nav rows, table cells, small buttons and descriptions. Default-size buttons, inputs and selects take 14px on desktop.
- **Meta** (400, 12px): timestamps, counts, badge text, panel feet. Nothing goes smaller.
- **Mono** (13px): ids, tokens, enroll commands and technical values.

### Named Rules
**The 12px Floor Rule.** No text below 12px, anywhere.

**The 16px Input Rule.** Below 901px, input and textarea text is 16px so iOS does not zoom on focus. Never add a size class to `Input` or `Textarea`.

## Layout

The app is a desktop web app first (designed at about 1440px). It uses an inset sidebar (248px) beside a content card that holds the viewport height and scrolls inside. The top bar is 56px. Below 901px the sidebar becomes a drawer and the page itself scrolls. The sidebar can collapse to an icon rail (Cmd/Ctrl+B), and the choice persists.

Breakpoints include their bound: 640px, 900px and 1180px, plus 1440px (`xl`), where a list and its detail sit side by side. Narrower than that, the detail opens in a dialog. A detail column is 420px, and a drawer or sheet 440px. Content spans the full width.

Spacing follows Tailwind's 4px steps. Cards pad 20px (12px for the small card), panel toolbars and heads pad 12–14px vertically and 16px horizontally, and page sections are separated by 24px. Stack with `gap`, not margins.

## Elevation & Depth

The desk is flat. Depth comes from tone (tinted paper, then white sheet, then raised tray) and from 1px hairline rings, not from shadows. Only what floats casts one, with a hairline built in so the edge holds in dark mode.

### Shadow Vocabulary
- **Subtle** (`none`): kept as a token for the active nav row and the sliding pill mark, which now stand out by their white fill on the tray alone.
- **Elevated** (`0 4px 12px -2px rgb(15 23 42 / 0.1), 0 0 0 1px rgb(15 23 42 / 0.06)`): popovers, menus, dialogs and the command menu, which float over the work.
- **Rail** (`inset 2px 0 0 var(--brand)`): the selected row or card, together with the ink wash.

### Named Rules
**The Flat Sheet Rule.** Cards and panels never take a drop shadow; they are edged by a hairline ring. Shadow is reserved for things that float.

## Shapes

Gently rounded and consistent, derived from one 12px radius. Every button and toggle of every size, every input, select and popover, and every bordered box inside a card (quotes, lists, invite or command blocks) use 12px (`lg`). Cards, panels and dialogs use 17px (`xl`). Smaller radii are only for parts nested inside a control: menu option rows 9.6px (`md`), sidebar rows, tags, channel icons and kbd 7.2px (`sm`), and the checkbox and tooltip arrow 4px (`xs`). Radii always come from this scale, never an arbitrary `rounded-[…]` value. Pills (filters, status badges, toasts) are fully round. Borders are always 1px hairlines; the only heavier line is the 2px brand rail or focus outline.

## Components

### Buttons
Compact and sure-handed.
- **Shape:** gently rounded (12px), 36px tall on desktop and 40px below 901px, 14px medium text (13px on mobile), 16px icons. Screens use the default size (`icon` for icon buttons). The one exception is row actions inside a table, which take `sm` (`icon-sm`), 28px on desktop and 40px on mobile, so rows stay dense; the eye toggle inside a password input is also `icon-sm`. Every size keeps the 12px radius. `conventions.test.ts` enforces both rules.
- **Primary:** ink black fill with white text (paper fill with dark text in dark mode). At most one per page head or drawer foot; a primary inside a detail panel (such as Claim) is allowed.
- **Outline / Ghost / Secondary:** a hairline-edged button on the page ground, a bare one that washes grey on hover, and a grey-tinted one for quiet actions.
- **Destructive:** red text on the red tint with a soft red border; on hover it fills solid red with white text.
- **States:** press scales to 0.97 (not under reduced motion), focus shows a 2px ink outline 2px off the edge, and disabled drops to 50% opacity. A pressed button whose request runs takes `loading`: a spinner in front (in place of its leading icon, or of the icon on an icon button), full opacity, `aria-busy`, its focus kept, and no second press. Buttons beside it that must wait (Cancel, Close, the other choice of a pair) stay `disabled`, without a spinner. Link-style buttons are not used.

### Chips and filter pills
- **Filter pills:** a single-choice row on a raised tray with a hairline, 28px pills (32px on mobile) in 13px text. A white mark slides under the pressed pill (250ms, ease-out-expo). A row too long scrolls sideways and never wraps.
- **Phone filters** (`components/data-table/mobile-filters.tsx`): below 901px every toolbar's filters sit behind one "Filters" button with the count in force; it opens a bottom sheet with every filter as a group of 40px chips that apply as they are tapped. The values in force show beside the button as 32px chips, each removed by a tap; that row scrolls sideways and never wraps. A search box stays on the button's row and the screen's buttons (reload, create) take the row under it, or the end of the button's row when there is no search box; a filter with more than 12 choices keeps its searchable list inside the sheet.
- **Status badge:** a fully round pill with the tone's text on its tint and a 5px dot. One size only.

### Cards / Containers
- **Corner Style:** 17px.
- **Background:** sheet white on the warm paper.
- **Shadow Strategy:** none; a 1px hairline ring (see Elevation).
- **Internal Padding:** 20px, or 12px for the small card.
- **Panel:** the card that holds a list or a detail, with a toolbar, title row, sections split by faint rules, and a count foot in 12px muted text.

### Inputs / Fields
- **Style:** a hairline stroke on a transparent background, 12px radius, 36px tall with 14px text (40px and 16px text on mobile), and muted placeholders.
- **Focus:** the border turns ink, with no ring or glow.
- **Option rows** (select, dropdown menu, command menu, table filter menu): 14px text and at least 32px tall on desktop; 13px and 40px on mobile, so a finger can hit them.
- **Error / Disabled:** a red border when invalid; 50% opacity and a grey fill when disabled.

### Navigation
- **Sidebar:** a raised tray with 13px rows, 16px icons and 6px row radius. Hover washes to white. The active row is white and medium weight. Counts sit at the row's end, and a failing source marks its icon with a red dot on the rail.
- **Top bar:** a breadcrumb of workspace and screen, with the live chip at the right.
- **Mobile:** the sidebar becomes a drawer.

### Toast
Inverse (ink on paper turned around), text only, bottom right, one at a time, gone after 2.6s. It slides in from the right in 200ms. It confirms a finished action; an error that needs action is never a toast.

### Empty, loading and waiting
Three states, each with one component, so the same situation looks the same on every screen.
- **Empty** (`components/ui/empty.tsx`): a list, table or card with nothing in it yet. It holds the line the screen already says (and an icon on a panel), plus the next action when there is one. A filter that matches nothing is not empty; the table says so in its own row. Never a hand-written centered paragraph.
- **Skeleton** (`components/ui/skeleton.tsx`, `TableSkeleton` for tables): content that is loading. It holds the shape of what will arrive, so the page does not jump when it does.
- **Spinner** (`components/ui/spinner.tsx`): a wait the person just started or a step that takes its time, such as a pressed button saving, a source being read, or a research step running. It sits inside the control or beside the step's words, never alone in the middle of a page. A button gets it through `<Button loading>`, never a hand-placed spinner; a menu item swaps its icon for one.

Onboarding follows the same rule: its pages arrive with their data, its spinners belong to the save button, the research steps and each source of the first read, and its research preview lines are skeletons.

### Lead radar (Tổng quan)
The workspace's Tổng quan opens on a radar of the last 24 hours of leads (`features/dashboard/radar/`, styled by `radar.css`). Unlike the Signal Room it stays on the desk's palette: warm paper, ink sweep, and orange only for hot leads.
- **Face.** One sector per channel, clockwise from the top; the radius is the lead's age by `detectedAt`, from the center (just now) to the rim (24 hours). The Gom Feed mark sits in the center. The sweep turns once every 4.2s and leaves an afterglow on the blips it passes; it stops while the workspace does not listen (the face fades and says why), while the tab is hidden, and under reduced motion.
- **Layout.** Three columns on a wide page (the scene is a container, `@6xl`): the dock of lead cards, the radar with the day's activity strip under it, and a rail (feed, "Nguồn đang nghe"). How to read the radar is an info icon in the top right corner of the radar's column; it opens on hover and on a press. Narrower, the radar and rail share a row and the dock takes the row under them; on a phone everything stacks.
- **Quiet channels.** A channel with sources but none switched on keeps a narrow grey slice (18°) at the end of the circle, with no name on the face; one label beside them reads "N kênh chưa bật" and, for a member who may manage sources, links to the sources that are off. Slices are weighted by the sources that are on plus the leads each channel caught in the day, so the channel with the leads has the room to show them. When nothing listens, every channel keeps an equal named slice.
- **Dust.** Posts the radar read in the day are faint specks (at most 140, thinned in proportion) in their channel's slice at their hour's radius. They are decoration: no focus, no name, and they never stand for a lead.
- **Activity strip.** 24 bars, one per hour from 24 hours ago to now; height is the posts first read in that hour. An hour that caught a lead is ink with a dot above it, orange when the lead is hot. The caption reads the day's totals ("24 giờ qua: …") and swaps to one hour: the hovered one, the tapped one, or the one the arrow keys reach, as the strip is one tab stop (a slider whose value text is the caption; Home and End jump, Escape returns to the day). It is as wide as the radar. One series, one axis, no legend.
- **Empty day.** With no lead in 24 hours the dock opens on "Vì sao chưa có khách?": one sentence of fact (posts read, posts on topic) and up to three ways out, each only for a member who may take it (set the industry, switch channels on, add a source, widen the product description). Under it "Khách gần nhất" shows the three newest older leads.
- **Blips.** A blip's size follows the score. Three states: open (filled, ink), hot (filled, `--hot`, from `HOT_SCORE` 0.75), held by anyone, the member included (hollow ring). A blip outside the channel filter fades and cannot take focus. The radar is one tab stop: the arrow keys walk the shown blips from the newest, Home and End jump to either end. Each blip is a button named in words: who, channel, age, tag and holder. Every lead of the day is drawn: leads of a channel that would sit within 7.5% of the face of each other share one counted blip (a pill with the number, hot when any of them is), which links to the lead list filtered to that channel and the last 24 hours (`?channel=…&since=24h`, as does the feed's row for leads caught in one minute) and is named by its count, channel, newest age and hot count. The face is up to 40rem wide.
- **Tags.** One word per lead, never a bare number: Nóng (`bg-hot-bg text-hot`, from 0.75), Đúng ý (`bg-ok-bg text-ok`), Đáng xem (`bg-off-bg text-off`).
- **Dock.** The ten newest leads under the filter. In the three-column layout it is as tall as the radar and rail beside it and its list scrolls under the heading: the scrollbar shows only under the pointer or with focus inside, and the top or bottom edge fades while cards wait past it; narrower, the cards wrap two and four across; on a phone they scroll sideways.
- **Lead card.** A flat `shadow-card` card in the dock: channel, age and tag; the author (a "Mới" pill for its first minute); the source; two lines of the post; a "Có để lại số" chip when the post holds a phone number. Its actions are the app's buttons at their default size on one row: Trả lời (secondary, as four cards would otherwise show four primary buttons), Zalo (ghost, when there is a number), and Nhận (ghost) or the holder's name.
- **Arrival motion.** Only a real lead plays it. The blip catches (620ms), two rings spread (1100ms, 180ms apart, orange for a hot lead), the mark turns a beat (640ms), a spark flies to the dock (560ms after 120ms), and the card rises into the first slot (420ms) with a tone ring that settles over 2.2s; the other cards slide aside (FLIP), a card that wraps fades in, a card that leaves fades out (140ms). The feed opens its new row (320ms) and the day's count rolls up (380ms). Leads that arrive together play 1.3s apart. Curve: `cubic-bezier(.16,1,.3,1)`. A claimed lead's blip bounces once (300ms) and turns hollow. Under reduced motion or in a hidden tab nothing moves; a polite live region reads each arrival and claim in every case.

## Signal Room

The Signal Room (`/admin/signals`, styled by `src/features/admin/signals/signal-room.css`) is an intentional exception to The Seller's Desk. It is an operator's wall screen in the back office, watched from across a room rather than worked at, so it is dark, glowing and animated where the desk is light, flat and still. Sellers never see it. Nothing outside its route takes these colors or faces, and nothing in it is a pattern for the app.

**Scope.** The route's frame carries `.signal-shell` (no sidebar), and the room's own variables live on `.signal-shell` and `.signal-room` only. Buttons, pills and the top bar are the app's components, valued from the room's palette through the app's variables (`--background`, `--card`, `--border`, `--brand` and so on), so they keep their sizes, radius and states. The raw hex lives in the CSS file; `.tsx` files stay on tokens, which `conventions.test.ts` already holds because it scans only `.ts` and `.tsx`.

### Palette
- **Void** (`--sr-void`, `#04060e`): the sky behind everything, under radial washes of `#0d1c4d`, `#1a1040` and `#07223f` and two layers of twinkling stars.
- **Ground** (`--background` `#070d24`, `--card` `#0b1330`, `--muted` `#101a3d`, `--accent` `#13204a`): the room's surfaces from back to front.
- **Lines** (`--sr-line` `#1f2c52`, `--sr-line-2` `#16203d`, hover `#2c3d70`): panel edges and rules.
- **Text** (`--sr-ice` `#dbe8ff` for text, `--sr-dim` `#93a3c8` for secondary text).
- **Signal** (`--sr-cyan` `#43d6ff`, `--sr-blue` `#2f6bff`): flows, the hub orb, focus rings and glows.
- **Status** (`--sr-ok` `#3ee8a5`, `--sr-warn` `#ffc35a`, `--sr-bad` `#ff6b81`, `--sr-off` `#55638c`). The Word-First Rule still holds: every tone sits next to its word.

### Type scale
- **Display face:** Chakra Petch (`signal-font.ts`, loaded with the room only) for the room's title and the hub orb. Body text stays Geist and numbers stay JetBrains Mono.
- **Sizes:** 12px meta and chip labels, 13px body, 14px panel text, 16px orb label, 20px step counts, 26px room title and chip numbers, 30px stat numbers. Below 640px the title drops to 22px and chip numbers to 20px.
- The 12px Floor Rule holds here too.

### Motion
Stars twinkle, signals travel along the flows, and counts roll up as they arrive. Under reduced motion all of it stops.

## Do's and Don'ts

### Do:
- **Do** use the shared `Button`, `Input`, `Textarea` and `Card` at their default sizes on every screen, onboarding included; prototypes are only references.
- **Do** keep one primary button per page head or drawer foot.
- **Do** show every state as a word on a tinted pill (ok, warn, err, info, off).
- **Do** use the brand tokens (`--brand`, `--brand-strong`) for ink fills, rails and rings; never a raw black.
- **Do** end every animation at once under reduced motion; spinners only slow down.
- **Do** check every screen at 1440px first, then at phone width.

### Don't:
- **Don't** make it look like a flashy MMO or spam tool: no loud gradients, no blinking or pulsing red badges, no "scraper" aesthetic.
- **Don't** give cards or panels a drop shadow.
- **Don't** add height, weight, font-size or pill overrides to a control for one flow.
- **Don't** use text below 12px, or `ink-subtle` for text people must read.
- **Don't** put raw hex or px values in `.tsx` files.
- **Don't** use the `primary-light` or `invert-light` badge variants, link-style buttons, or a badge size other than the default.
