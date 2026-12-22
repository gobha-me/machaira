# Changelog

## 0.24.1

### Fixed
- #517 — Sign-in and owner setup now use 16px subtitles
- #519 — Body text is easier to read, and the accessibility audit checks the text size and spacing readers actually see
- #530 — The accent picker wraps buttons to keep Terracotta on one line. Keyboard focus has a distinct ring. In color themes, the selection badge has at least 3:1 edge contrast
- #531 — After filtering the map by similarity, the overview still shows connection density. Color themes vary line width and opacity. E-ink varies line width at full opacity
- #532 — The citation checker skips more schedule labels, including “Door 6:00” and “Classes 9:15”
- #533 — Passage tools keep keyboard focus as the view changes. Reader checks now cover 200% zoom and reduced motion
- #536 — The password hint in Settings stays readable on narrow and wide screens
- #538 — Study Partner citations have separate tap targets and even line spacing (closes #520)

### Maintenance
- #516 — Helm keeps the TTS and STT liveness probe defaults when reusing older values. Render tests cover the existing live image digest pin.
- #524 — The root test command runs all workspace suites
- #525, #526, #527 — Added tests for recorded audio validation, yearly reading schedules and translation visibility
- #528 — Reading plans use the shared Bible book names
- #529 — Root and workspace type checks leave build output untouched (closes #475)

## 0.24.0

### New
- #261 — Previous and next chapter buttons, plus swipe to change chapter (closes #241)
- #262 — Choosing a Bible book opens a chapter picker first (closes #236)
- #270 — Open installed General Book modules (such as devotionals) in their own reader (closes #243, #321)
- #282 — LSV poetry is shown with its line breaks (closes #233)
- #283 — Actions for selected verses in the reader (closes #232)
- #354 — Phone bottom navigation with five slots, a More sheet and an Aa text size button (closes #341)
- #419 — Settings groups advanced provider options after the daily settings, and links straight to Study partner (closes #237)
- #420 — Choose your reading and interface font: Default, Atkinson Hyperlegible, OpenDyslexic or Lexend (closes #271)
- #429 — A dyslexia-friendly reading preset in Settings (closes #278)
- #431 — Hide translations you don't use, per member; nothing is deleted (closes #289)
- #453 — Simple mode with just Read, Listen, Notes and Today's reading, and large labelled buttons (closes #275)
- #454 — Compare fonts side by side on the same verse, with "Hear this verse" (closes #338)
- #455 — A black-and-white E-ink theme (closes #255)
- #456 — A paged reading mode: tap or swipe to turn pages (closes #258)
- #460 — The Settings accent picker is labelled and follows the theme (closes #332)
- #473, #490, #503 — Study partner cites the verses it uses and links only verses that exist in your translation; unknown citations are marked "(unverified)", and citation links are 44 px tap targets on phones (closes #352, #489, #500)
- #498 — The font comparison's "Hear this verse" uses your chosen read-aloud voice order (closes #472)

### Accessibility
- #279 — Reader verse and playback controls are at least 44 px (closes #259)
- #280 — Highlight, selection and read-aloud states no longer rely on colour alone (closes #256)
- #284 — Respects your reduced-motion setting and your device's preference (closes #257)
- #379 — Study and Compare text follows your reader text size (closes #299)
- #389 — All Settings switches have names for screen readers (closes #316)
- #392, #393, #394, #395 — Readable text on the Study partner panel, the Library details drawer, and Journal tag and Library installed badges (closes #319, #320, #322, #323)
- #397 — Chapter and translation chips have matching tap targets (closes #345)
- #407 — Compare keeps keyboard focus within the passage's verses (closes #360)
- #414 — Overlapping dialogs keep keyboard focus in the front one (closes #367)
- #416 — Keyboard focus and the active option stay visible in the discovery search box (closes #369)
- #439 — Visible keyboard focus restored on form and graph controls (closes #435)
- #440, #441 — Settings theme choices and general-book labels stay readable with increased text spacing (closes #436, #437)
- #458 — Stronger contrast for inspected Map arcs (closes #443)
- #513 — E-ink Map arcs: the hovered or focused arc is solid black and heavier than every other arc, and similarity links show their L2 distance as text (closes #471)
- #462 — Font comparison cards have short names for screen readers (closes #459)
- #514 — Keyboard focus stays visible around reader pickers and passage panels (closes #434)
- Landmarks and headings: #386, #390, #391 (closes #315, #317, #318)

### Fixes
- #208 — Saved local provider keys are only sent to the endpoint they were saved for
- #182 — Standard SWORD module ZIPs install correctly (closes #166)
- #183 — Paired note markers no longer show in Geneva commentary (closes #164)
- #193 — SWORD XML entities and Strong's markup display correctly (closes #192, #196)
- #266, #267, #375, #417 — Journal notes and unfinished passage notes are no longer lost across overlapping loads, tabs, or moving between Read and Study; journal exports are never incomplete (closes #250, #252, #295, #370)
- #268, #374 — Reader navigation, passage text and read-aloud stay in step (closes #251, #294)
- #269 — Compare lines up passages across translations with different verse numbering (closes #249)
- #281, #384 — Reading-plan credit counts only eligible chapters, and only after the whole chapter is read aloud (closes #248, #304)
- #371 — Clear feedback on the account provisioning form (closes #235)
- #372, #376 — Journal search stays current, and highlight actions wait until the saved state is known (closes #291, #296)
- #377, #378, #424 — Meaning search uses the latest index, ranks scoped Apocrypha results correctly, and resumes an interrupted build instead of starting over (closes #297, #298, #334)
- #380, #402 — Read-aloud handles unexpected browser speech stops, and pause or resume works while audio is being prepared (closes #300, #253)
- #383, #405 — Scheduled chapter jumps and reading-plan restore no longer lose your current passage (closes #303, #358)
- #385, #398, #428 — Clear error messages for uninstall and provider failures, without exposing server details (closes #305, #349, #427)
- #399, #406, #408, #409 — Library, search and Map stay in step with installed and removed sources (closes #355, #359, #361, #362)
- #403 — Saved notes map to the matching verses across translations (closes #292)
- #404 — Search highlights match the snippet text (closes #357)
- #411, #413 — Journal tags and dictated text behave as expected while editing (closes #364, #366)
- #400 — Opening a conversation that was deleted no longer shows stale content (closes #356)
- #410 — Journal connection links open the right place (closes #363)
- #412 — Study partner questions stopped before they were sent can be recovered (closes #365)
- #415 — The Settings voice sample uses your browser voice (closes #368)
- #467, #468 — Hidden translations stay hidden in Compare, and the automatic translation fallback is named (closes #464, #463)
- #474 — Syncing reader preferences across devices changes only the settings you changed (closes #469)

### Behind the scenes
- Tests, accessibility audits, CI and docs: #224, #225, #226, #310, #373, #381, #382, #388, #396, #418, #421, #422, #423, #426, #438, #444, #445, #446, #448, #450, #451, #457, #461, #466, #485, #488, #492, #502
- #203, #205, #207 — Stricter handling of interrupted or malformed provider responses and repeated query parameters
- Schema migrates 16 → 19, forward-only, no down path (#398, #424, #431)
- Rollback: restore the pre-roll backup, then the 0.23.0 image `ghcr.io/gobha-me/machaira:0.23.0@sha256:6d66583afc7b35329af55a9893b2cdd4490db77ff05652c5808e29679ad2df4d`

## 0.23.0

- #344 — Show the translation code on phones and name the picker controls with code and full name
- #347 — Skip or split oversize embedding inputs instead of failing the rebuild (closes #346, fixes #348)
- Schema migrates 14 → 16, forward-only, no down path
- Rollback: restore the pre-roll backup, then the 0.22.0 image `ghcr.io/gobha-me/machaira:0.22.0@sha256:d4870251713e43677033cfd9edc191bbfa1aa22d758215435a5591361b925c8e`
