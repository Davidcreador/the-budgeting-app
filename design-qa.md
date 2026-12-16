# Presupuesto design review

final result: passed

Reviewed the redesign on top of main at `3a9428569810bd3cb6e4758bfad29613fc1bfba6`. The result covers the UI and tested interactions in Chromium. Production services and device permissions fall outside this result.

## Visual comparison

[Payment checklist](docs/evidence/phase-6/04-payment-checklist.png) · [Completed date](docs/evidence/phase-6/05-completed-payment.png) · [Offline view](docs/evidence/phase-1/08-offline-shell.png)

Compared the complete 852 × 1846 reference scaled to a 390 × 844 CSS viewport (approximately 2.18 image pixels per CSS pixel) with the production build captured at 390 × 844, DPR 1. The comparison used the same Spanish locale, December 2026, David, ₡676.300 remaining, ₡1.733.100 salary, ₡1.056.800 payments and 10 of 12 paid. November 30 is collapsed and December 15 is open with ₡65.000 due. All text, amounts, progress and controls are rendered by the app.

| Area | Focused comparison and outcome |
| --- | --- |
| Composition | The mountains end at about y=238 and the salary strip ends at y=309 in both views. The title, avatar, amount and dates follow the reference order. |
| Type and color | DM Sans Variable at weight 800 for the month and 820 for the roughly 44 px balance, Inter for body copy. Ivory #FDF9F3, ink #101C17 and green #005D37 keep text and actions legible. Negative balances include a minus sign and dark red. |
| Artwork | A dedicated landscape and transparent bird supply the illustration. The sky stays clear under the balance. Checked at phone and desktop widths. Minor differences in trees, birds and category glyphs are cosmetic (P3). |
| Payments | The 12 segments, calendar badges, two unpaid items, paid item and individual amounts fit in the first viewport. The primary action starts at y=716 versus roughly y=705 in the concept. The scrollable content clears the action and navigation. |
| Navigation | The current main branch has four destinations. Mes, Súper, Asistente and Más remain in the tab bar. Historial lives in Más. The account initial also opens Más. This is an intentional difference from the five-tab concept. |
| Other views | Applied the same typography, input states, icon language, focus rings, navigation and actions across access, months, expenses, recurring costs, extras, purchases, history, notes, assistant, settings, fallbacks and errors. Desktop keeps a centered 560 px reading column. |

## Iterations

- P1, resolved. The first month view showed two add actions together and buried unpaid items. Moved the date shortcut below its totals and put unpaid items first. Verified that quick add selects the open pay period and that either date can be expanded independently. A regression test also checks the amount displayed for a completed period with real payments that differ from the plan.
- P1, resolved. The payment shortcut's accessible name differed from its visible text. Removed the conflicting label and repeated the automated accessibility sweep.
- P2, resolved. Adjusted spacing around the pinned add action to remove a clipped line of totals. Put shopping items before notes and kept form actions accessible without repeated account controls.
- Compared the first two passes with the final month view. No open P0, P1 or P2 visual findings from these checks.

## Verification

- Production build, TypeScript, 100 app tests and 72 database tests passed. The database suite ran during setup. The redesign changes no database code.
- Ran Playwright tests against the production and simulated Supabase builds using system Chromium. Checked sign-in and recovery, account switching, month creation and totals, payment controls, navigation and scroll restoration, live refresh, assistant approval and voice flows, loading and offline states, install assets and reduced motion. No unexpected application errors in the checked flows.
- The local route sweep found no horizontal overflow or undersized targets at 360, 390, 430 and 1280 px. Axe-core reported no WCAG 2.1 A/AA violations on the tested local screens at 390 px. Also checked keyboard focus. These checks do not constitute a full accessibility audit.
- Headless capture missed the WebGPU color layer. Repeated the color and contrast test with a virtual display and headed Chromium using SwiftShader. All three tested balance states rendered the expected hues and met 4.5:1 for the sampled balance and label text. Pause, close animation and static fallback checks passed.
- Checked 65 screen and state captures and 33 component details in the workspace gallery and standalone HTML. All 98 images decoded in both versions. Verified category filtering, enlarged views, arrow keys, Escape, close and mobile width. Review files are workspace artifacts and stay outside the production build.

## Scope and implementation

The interactive preview uses browser-local demo storage. Gallery data is illustrative. Remote authentication, assistant replies and speech were simulated. The release sets `microphone=(self)` in `app/public/_headers`. Only the app’s own origin can request microphone access. Browser permission is still required.

The implementation is in [App.ts](app/src/App.ts), [MonthPage.ts](app/src/pages/mes/MonthPage.ts), [shared icons](app/src/components/Icon.ts), [tokens](app/src/styles/tokens.css), [fonts](app/src/styles/fonts.css), [shared styles](app/src/styles/cordillera.css) and the corresponding page and PWA files.
