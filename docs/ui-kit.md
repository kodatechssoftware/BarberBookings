# UI Kit: architecture, usage and migration tracker

Implementation started: 2026-10-28. Historical migration checkpoints are retained below; current integration verification is recorded under Beauty v2 integration. Baseline: [UI audit](ui-kit-audit.md).

This is a working foundation with validated feature migrations, **not a claim that every feature composition has been migrated**. The shared control implementations are canonical; existing feature-level overrides and several audited compositions remain. The tracker below is the removal plan for those exceptions.

## Beauty v2 integration

The Beauty v2 source at `1ff9815` is integrated alongside the existing shared tokens, controls, fields, dialogs, cards and confirmations. V2's appointment requests, public team and reviews, feature settings, operational and consultation access, multi-service rescheduling, migrations and QA communication suppression retain their own workflows; new v2 screens have not been comprehensively redesigned around kit compositions. Their Button consumers now use the canonical `button` module and `brand` variant, not the removed `button-custom` module or a compatibility alias. The existing saved-absence editing and customer-token rescheduling eligibility behavior is retained.

Current integration verification includes TypeScript and production builds in both worktrees, a real application/PostgreSQL/browser request-lifecycle campaign in each, the shared migration and database-bootstrap suites through migration 0036, authorization checks, and location-clock-aware token slot coverage. The dedicated v2 UI project passed 22 cases in the baseline and 21 in KIT; KIT removes the obsolete permanently visible calendar CSS-state test and retains date selection/keyboard behavior in its navigation suite.

Interactive headed-browser checks used matching PostgreSQL-backed demo data and canonical first-admin setup; the generated administrator's email/password login was then exercised through both actual login forms. Both applications submitted a two-service public request without claiming immediate confirmation, registered an alternative time through Admin, accepted its secure fragment-token proposal, and persisted exactly one approved booking with both service segments. Admin agenda readback, recurring-expense loading, real XLSX responses and contained 390px report layouts were also exercised. Email/WhatsApp providers and delivery workers remained disabled; live certificate-provider storage, physical touch/soft-keyboard and screen-reader behavior were not exercised.

`npm run test:e2e:matrix` includes the dedicated v2 UI project. In KIT it also includes `npm run test:e2e:ui-kit`: those Beauty-specific composition scenarios run in their own fixture, while the shared Barber booking smoke file stays in the Barber project. The Barber runner and server share explicitly pinned branding/auth settings, so dotenv imports in test workers cannot leak the local deployment profile into expectations. Responsive measurements wait for settled geometry; lazy team photos are scrolled into view individually before image/card measurements.

Final browser-matrix coverage for the integrated checkouts:

| Worktree | Passed | Expected profile/location-mode skips |
| --- | --- | --- |
| Beauty-Development | 328 | 0 |
| Beauty-UI-Kit | 369 | 6 |

KIT's full matrix command completed successfully. The baseline total combines its successful initial phases with the affected establishment fixture and remaining phases rerun after explicitly clearing local map overrides. KIT's multi-location composition cases run in the multi-location leg rather than the single-location project. Obsolete copy-only public-cycle assertions were removed, not re-pinned; cancellation retry, assisted-rescheduling guards, label activation and invalid-token status behavior remain covered.

The standalone `npm run test:slot-interval` also passed eight unit/HTTP cases and one browser case in each worktree. Its HTTP and browser fixtures now explicitly select legacy auth and Barber identity instead of inheriting a local Beauty/canonical deployment configuration. The real canonical PostgreSQL lifecycle campaign remains a separate verification path.

## Architecture

Keep React 18, Tailwind 3, CVA and the existing Radix primitives. The kit layer introduces no replacement UI dependencies; upstream Beauty v2 dependency and lockfile updates are retained. UI code remains under `client/src/components/ui`; there is no second UI Kit directory, universal barrel, theme provider dependency or form-library migration. Routes remain lazy. The development showcase at **`/__ui`** is guarded by `import.meta.env.DEV`; its page module is absent from the production JavaScript build.

```text
client/src/
  design-system/breakpoints.ts       # Static Tailwind + JS media-query values
  styles/
    tokens/primitives.css            # Palette anchors, fonts, dimensions, motion, layers
    themes/brands.css                # Existing business palette combinations
    tokens/semantic.css              # Actions, controls, feedback, focus, surface roles
    tokens/components.css            # Control heights/padding, card/dialog/field roles
    components.css                   # Scoped state and reduced-motion rules
  index.css                         # Imports, existing base styles and remaining repairs
  components/ui/                    # Canonical primitives; direct module imports
  components/BrandedPendingOverlay.tsx # Application branding adapter
  components/admin/                 # Business workflows and compositions
  pages/UiKit.tsx                    # Interactive development documentation
```

The existing `BusinessConfigProvider` and branding resolver still decide the business identity. Tokens live on `html`, so Radix portals inherit the same palette as their triggers. Supported combinations remain classic-gold/dark, beauty-clean/light and barber-pole/dark demo. Native inputs receive the matching `color-scheme`. No untested Beauty dark theme is exposed.

## Token hierarchy and customization

Color custom properties contain **HSL channels**, e.g. `348 43% 48%`. Consume them through semantic Tailwind utilities or `hsl(var(--action))`. Do not put `#hex` or a complete `hsl(...)` value into a channel token. The legacy `*-border` properties used by some generated wrappers are explicitly documented full-color compatibility aliases in `semantic.css`.

| Layer | Main configuration | Consumer guidance |
| --- | --- | --- |
| Primitive | `--palette-*`, `--font-body`, `--font-display`, `--font-mono`, `--font-weight-*`, `--text-*`, `--leading-*`, `--space-*`, `--radius-*`, `--motion-*`, `--layer-*` | Configure foundations here; components ordinarily consume a semantic role |
| Existing theme roles | `--background`, `--foreground`, `--card`, `--popover`, `--primary`, `--secondary`, `--muted`, `--border` and foreground companions | Existing brand/surface consumers keep their meanings; `primary` remains decorative |
| Semantic | `--action`, `--action-hover`, `--action-foreground`, `--action-link`, `--selection`, `--selection-foreground`, `--focus`, `--control-*`, `--feedback-*`, `--danger-action*`, `--surface-hover`, `--surface-border`, `--scrim`, `--shadow-*` | Use `bg-action text-action-foreground`, `text-feedback-danger`, etc. for supported controls |
| Component | `--control-height-{sm,md,lg}`, `--control-height-compat`, `--control-radius`, `--control-padding`, `--button-padding`, `--card-radius`, `--card-padding`, `--dialog-radius`, `--field-gap` | Only real component boundaries are configurable; no option for each CSS declaration |

Beauty's blush brand color does not provide sufficient contrast for white button text. Its secondary text was darkened centrally after the migrated helper measured 4.497:1 on a panel, then adjusted to 40% lightness to also clear 4.5:1 on inset/muted surfaces. Its primary action uses the darker rose already identified in the audit; destructive actions use a separate tested pair. Brand buttons retain a rounded, elevated emphasis while using readable action colors. Do not globally redefine `--primary` to change actions: that also changes existing decorations and professional/booking presentation.

To change the operational palette, edit the appropriate theme block in `semantic.css`. For a runtime customization, set the same properties on `document.documentElement.style` and restore them when the customization ends. For example, a **light** palette adjustment:

```css
:root[data-brand-theme="beauty-clean"] {
  --action: 215 70% 38%;
  --action-hover: 215 70% 30%;
  --action-foreground: 0 0% 100%;
  --action-link: 215 70% 32%;
  --selection: 215 70% 30%;
  --selection-foreground: 0 0% 100%;
  --focus: 215 70% 30%;
}
```

Configure each foreground/background pair together and check hover, focus, disabled and selected states. The showcase's temporary customization demonstrates action fill, control radius and body font changes, including a portalled Select. It does not persist business configuration or introduce a production theme selector.

Typography keeps Playfair display headings and DM Sans body/operational controls. The font import now includes the actually used DM Sans 600 weight. Tailwind's supported font-size, weight, family and tracking utilities map to the centralized variables. Existing marketing display sizes and unreviewed heading rules remain exceptions. If replacing a font, update the font import/asset and its family token together.

Preferred spacing is the existing 4px family. Common 4/8/12/16/24/32px utilities now use `--space-1/2/3/4/6/8`; other valid Tailwind values remain available for actual layout needs. Change these carefully: they affect margins, gaps and dimensions throughout existing screens. Agenda pixels-per-minute, collision offsets, photo geometry, business intervals and price parsing are not tokens.

Radius roles separate controls (6px), cards (12px), dialogs (16px) and brand emphasis (pill). Adjust `--radius-md/xl/2xl` centrally or the component role for a narrower change. `--radius` in the original palette is a compatibility value, not the new control configuration point. `lib/utils.ts` registers the custom radius names with Tailwind Merge so variants and explicit radius utilities resolve predictably. Register any future custom radius role there as well as in Tailwind. Elevation uses `--shadow-raised` and `--shadow-modal`, with focus kept separate. Motion uses 150ms control feedback and the existing overlay animations; supported kit components disable nonessential motion under `prefers-reduced-motion`.

Breakpoints remain static in `design-system/breakpoints.ts` (640/768/1024/1280/1536). Tailwind and `useIsMobile` share them. Normal media queries cannot read inherited CSS variables. Existing specialized CSS media queries remain literal and need review if changing breakpoint values.

## Supported component APIs

Import each component from its module. Native props, controlled values, events and forwarded refs remain available. `className` is for positioning, width and composition; use supported variants for fill, focus and control size. Legacy callers still override appearance in some places; that is migration debt, not the recommended API.

| Component / module | Contract and important behavior |
| --- | --- |
| `Button`, `IconButton` / `button` | Variants `primary`, `secondary`, `outline`, `ghost`, `destructive`, `brand`, `link`. Sizes `sm`=36px, `md`=44px, `lg`=48px. Legacy omitted/`default`=40px and `icon`=40px remain until sizing is reviewed per consumer. `loading`, `loadingLabel`, native disabled and `asChild`; stable accessible name and retained label geometry while busy. Use a short busy label that fits the button. Disabled slotted links lose navigation and block child/parent activation handlers. `IconButton` requires `label` and accepts sm/md/lg. **Set `type="button"` for non-submit actions inside forms**; native implicit-submit semantics were deliberately preserved. |
| `Input`, `Textarea` | Native value/change/blur/type/required/readOnly/ref contracts. Input `controlSize="sm\|md\|lg"`, default sm=36px for compatibility; explicit md on migrated forms. Native numeric `size` is not repurposed. Both accept `invalid` and `aria-invalid`; textarea retains native rows/resizing and 80px minimum. |
| `Field` / `field` | One labelable control as its child; `label`, optional `id`, `help`, `error`, `required`, layout class. Generates a stable ID, connects label/help/error, preserves existing described-by IDs and invalid state, and uses the child's explicit ID if supplied. Error timing belongs to the feature. Does not require React Hook Form. Put it around `SelectTrigger`, not `Select.Root`. Use native fieldset/legend for multi-control groups. |
| `Select*` | Existing Radix composition preserved. Trigger supports `controlSize` and `invalid`. Popup stays opaque, scrollable, portalled and sized to its trigger, with Radix's available-height variables. Options, string IDs, sentinels and business selection rules remain external. |
| `Checkbox`, `RadioGroup/RadioGroupItem`, `Switch` | Retain Radix value/event and form participation contracts. Semantic checked colors/focus. Checkbox now distinguishes a mixed state with a minus glyph. Bind a Label by ID or supply an accessible name. |
| `RadioCardGroup`, `RadioCard`, `RadioCardIndicator` | Radix single-choice group with arrow-key navigation and one Tab entry point. Card requires `value`; supports disabled and existing Radix props. `variant="standard"` supplies content padding; `variant="media"` supplies an unpadded, clipped media surface. Optional Indicator adds a token-backed selected checkmark; the composition positions it. Children must be phrasing content, without nested actions. Name the group and each option; use `aria-describedby` for supplementary details. Permission and booking decisions remain in their features. |
| `Card*` | `variant="panel\|inset\|raised"` (default raised), `density="compact\|comfortable"` (default comfortable). Slots share centralized padding. `CardTitle asChild` lets the feature choose a real heading level independently of appearance. No implicit click behavior. |
| `Badge` | Existing `default`, `secondary`, `destructive`, `outline`, plus `success`, `warning`, `danger`, `info` variants. It is descriptive, not an action. Domain state-to-label/tone mapping stays outside the kit. |
| `Alert*` | `variant="default\|destructive\|success\|warning\|info"`. Default role is `note`; explicitly use `role="alert"` for actionable errors or `role="status"` for polite results. Existing feature error messages and validation timing are retained. |
| `Spinner`, `Skeleton` | Spinner sm/md/lg; supplying `label` creates a named status, omitting it makes the spinner decorative. Keep one announcement boundary per operation. Skeleton is decorative; features supply geometry. |
| `Dialog*` | Content `size="sm\|md\|lg\|xl"`, optional `scroll="content\|body"`, `mobileViewportAware`, `closeLabel`. Content scrolling uses one scroll region; body scrolling uses `DialogBody` between Header and optional Footer. The existing visualViewport/safe-area/focused-field extension is preserved. Default close label remains `Close` for existing contracts, including categories/extras; new callers should supply localized `Fechar`. Radix focus, portal and dismissal hooks remain available. |
| `ConfirmAction` | Replaces the two identical Admin/details helpers, the category-delete composition and recurring-series native confirmation. Title, description, confirm/cancel labels, `intent="primary\|destructive"`, one trigger child and `onConfirm`. **Closes immediately**. The caller handles async mutation guards and error reporting. Do not use it for a workflow that must remain open on save failure; use a controlled Dialog for that contract. |
| `AlertDialog*`, `Popover*`, `Tooltip*` | Keep distinct Radix behavior. Surfaces/layers are tokenized; they are not interchangeable. Existing application compositions still own popup modality, focus and bounded-date/time logic. |
| `PendingOverlay` | `active`, required `label`, optional `delayMs` (180), `visual`, layout class. Pure delayed status presentation. The owner must immediately lock submission/dismissal; the overlay is not a business mutex or focus trap. `BrandedPendingOverlay` supplies the existing logo resolution, fallback and initial outside `ui`. |
| `Tabs*` / `tabs` | Retains Radix controlled/uncontrolled value, automatic activation, focus and disabled contracts. `TabsList overflow="visible\|scroll"` (default visible); name each list. Scroll mode preserves horizontal panning and vertical page scrolling, exposes a thin scrollbar, and leaves room for the shared focus outline. Triggers use the 44px medium control height; the strip grows to include padding/scrollbar instead of forcing the former 48px height. Panel focus is visible. Capability filtering and mobile sticky positioning stay in Admin. |
| `SegmentedControl`, `SegmentedControlItem` / `segmented-control` | Existing Radix RadioGroup behavior with compact horizontal view-setting presentation; named group, item `value`, controlled `value`/`onValueChange` or `defaultValue`, disabled and orientation props. Each item contains phrasing content. Re-selecting the current option keeps it selected; arrows change the choice and skip disabled options. It has radio semantics, distinct from panel Tabs and independent toggle buttons. Give controlled values a valid initial option. |
| `FilterBar` / `filter-bar` | Required accessible `label`; `surface="panel\|plain"` (default panel), native div/ref props and layout class. Wraps on narrow screens. Layout only: compose Field/Select/Calendar/SegmentedControl and actions; queries, permissions, sentinels, validation and filter reset rules remain in the feature. It is a named group, without toolbar keyboard interception. |
| `Table*` | Semantic HTML slots with shared surface/border/row styling and a horizontal scroll container. Supply header scope, accessible name/caption, records and actions. No implicit sorting, filtering, pagination or whole-row click behavior. |
| `Toast*`, `Toaster` | Existing Radix toast/hook contract, queue and timing unchanged. Tokenized surface/layer, readable danger palette and named dismiss button. Keep the application-level Toaster; do not add one per screen. |

Example form:

```tsx
<Field id="customer-name" label="Nome" help="Como prefere ser tratada?" error={nameError} required>
  <Input controlSize="md" value={name} onChange={e => setName(e.target.value)} />
</Field>
<Button type="submit" size="md" loading={saving} loadingLabel="A guardar…">
  Guardar cliente
</Button>
```

Example selector and dialog:

```tsx
<Select value={locationId} onValueChange={setLocationId}>
  <Field label="Localização">
    <SelectTrigger controlSize="md"><SelectValue placeholder="Escolha" /></SelectTrigger>
  </Field>
  <SelectContent>{locations.map(location => <SelectItem key={location.id} value={String(location.id)}>{location.name}</SelectItem>)}</SelectContent>
</Select>

<Dialog open={open} onOpenChange={next => { if (!saving) setOpen(next); }}>
  <DialogContent size="lg" scroll="body" mobileViewportAware closeLabel="Fechar">
    <DialogHeader><DialogTitle>Editar</DialogTitle><DialogDescription>Atualize os dados.</DialogDescription></DialogHeader>
    <DialogBody>{/* fields */}</DialogBody>
    <DialogFooter>{/* cancel/save actions */}</DialogFooter>
  </DialogContent>
</Dialog>
```

For a field inside a nested overlay, preserve the original Radix focus hooks. For a pending mutation, disable relevant controls and guard event handlers in the feature even if the button/overlay is disabled. The internal-cost example retains its synchronous ref guard, exact-cent parser and retry context.

## Migration tracker

Statuses distinguish adopting the shared primitive from finishing every feature's visual composition.

| Audit family | Implemented | Remaining / exit condition |
| --- | --- | --- |
| Foundations | Existing brand palettes moved into one theme file; layered token files imported once; Tailwind maps common typography, spacing, radii and semantic colors; portal inheritance and static breakpoints | Remove remaining literal roles in legacy feature repairs as their callers migrate; no new unreviewed theme combinations |
| Competing Buttons | All 21 `button-custom` importers now use `button`; old file and both obsolete brand CSS recipes deleted. 48 Button variant attributes/conditional branches migrated from gold to brand; obsolete variant aliases removed. Calendar/AlertDialog/internal wrappers share the same recipe | Replace local height/color overrides screen by screen; migrate omitted/default 40px sizing and old icon-only buttons to explicit sizes/IconButton |
| Fields | One control recipe for Input/Textarea/Select; Field compositions across Setup, UserInvite, BarberInvite, InternalCostsManager, ServiceCategoriesManager, ExtrasManager, RecurringExpensesManager, Admin login and expense entry, service/professional create/edit, compensation, LocationsTab, both association dialogs, appointment, weekly-agenda, dashboard and report-export filters; error panels/loading APIs adopted | Admin appointment forms still contain manual Label/help/error composition; preserve validation timing during adoption |
| Choice controls | Shared checkbox/radio/switch tokens; mixed checkbox presentation; UserAccessManager radio cards retain capability restrictions. Booking service/professional cards use RadioCardGroup with keyboard navigation, semantic surfaces, names/descriptions and selected indicators; media variant and reduced-motion behavior covered. Extras pricing adopts the standard variant with its amount-reset contract preserved | Public location/payment actions have different contracts and remain distinct. Time-slot toggles retain their separate clearable selection policy |
| Cards and feedback | Card variants/density; semantic Badge/Alert; named route Spinner; migrated auth/internal-cost/category/extras/recurring-expense/service-catalogue/location/professional-form colors; Toast dismissal name. Service categories use wrapping badges, association/global-edit notices use semantic alerts. Recurring series use inset cards, status badges and an explicit load-error/retry state. Inactive extras retain explicit status labels and enabled editing without whole-row opacity reducing readability | Custom status maps, result/empty states and most feature skeleton/spinner markup remain; finance summary rows retain legacy styling |
| Dialogs | Shared sizes/surfaces/scroll API and larger named close target; existing viewport tracking preserved; internal costs/extras/recurring/service/professional/location/association editors adopt content scrolling, category manager adopts body scrolling and the edit dialog adopts a canonical size | Appointment dialogs continue their current inner/outer scroll classes. Move each to explicit body/content layout only after touch/soft-keyboard checks |
| Confirmation | Two duplicate ConfirmAction functions, category-delete markup and recurring-series `window.confirm` replaced by one intent-based shared component in four feature modules. Cancellation/focus restoration and post-confirm mutation are covered | Richer payment/completion dialogs remain separate; async close-on-success requires an explicit future workflow contract |
| Pending state | Both appointment consumers use BrandedPendingOverlay; pure UI primitive has no business imports; old business-coupled UI module deleted | Retain caller mutation locks and current delay; no further adapter needed for these two consumers |
| Tables | Admin blacklist uses Table parts, semantic headers/name and existing removal behavior; local table recipe removed | Appointment whole-row record lists are deliberately not converted into tables; no speculative pagination abstraction |
| Navigation / layouts | Canonical Radix Tabs with named panels, semantic selected states and horizontal overflow; FilterBar reused by appointment, weekly-agenda, dashboard and report-export filters; persistent SegmentedControl for day/upcoming; explicit shared week-navigation buttons | ActionGroup/AuthLayout/PublicFlowLayout remain; introduce compositions only for demonstrated reuse; no new sidebar |
| Calendar / rich fields / scheduling | Calendar buttons share canonical recipe; Select/Popover/Input consumers inherit tokens; existing time/phone/money algorithms retained | Calendar class maps, time-slot visuals, bounded picker, phone composition and schedule-row chrome remain specialized. Agenda geometry is a justified permanent exception |
| Showcase / docs | `__ui`, this guide and linked audit status; real theme, portal, validation and interaction examples | Add states alongside each future adoption; do not list a dormant generated wrapper as supported simply because its file exists |

### CSS coexistence and removal rules

`index.css` still contains the legacy Admin/public/Home repair selectors; **do not delete them wholesale**. Removing 100+ lines from this file by moving palettes is organization, not proof that all duplication is gone. Genuine removals include the second Button recipe, unused `.brand-primary-button`/`.brand-default-button` rules, `.shadcn-card` repair rules, duplicate ConfirmAction markup and blacklist table chrome.

Canonical fields opt out of the old generic input/textarea/combobox repairs via `.ui-control`; Select popup/items opt out via stable `data-ui` attributes. Canonical cards/dialogs use semantic surfaces directly. Utility-color translation rules still apply to unconverted feature children, including controls whose callers supply legacy colors. Therefore a root theme change is reliable for the migrated APIs/screens, but some unconverted overrides intentionally retain their legacy colors.

Remaining selector scopes and retirement gates:

- **Admin**: `.text-white`/gray/border/background substring repairs, generic labels/native controls and raw button chrome. Tab-specific repair rules have been removed. Consumers include remaining Admin sections, WeeklyAgenda record/grid bodies, AppointmentsTab record rows and appointment dialogs. Remove each family only after those callers use semantic roles. Internal-cost/category/extras/recurring children and expense entry now use semantic classes; they do not justify deleting rules needed by sibling features.
- **Public booking/self-service**: calendar/date/slot/phone state maps and text translations remain. They encode availability/selection combinations and are protected by existing browser checks. Migrate shared presentation only; compare selected/eligible values before deleting maps.
- **Home**: keep hero, image, logo, layout and brand art direction. Separate useful marketing styles from legacy text-color translations before removing the latter.
- **Dormant wrappers**: chart/sidebar tokens, remaining generated elevation hooks and optional wrappers/dependencies are not supported by this tranche. Reassess reachability before removal; do not adopt unused Recharts/RHF/Sidebar modules just to complete a catalog.

Remaining layout-local values (agenda geometry, popover available-height variables, phone prefix width, marketing image sizes and dialog visual viewport measurements) are legitimate. Runtime CSS variables do not make business or measured geometry into design tokens.

## Validation and maintenance

Use the isolated memory-store [UI Kit Playwright configuration](../playwright.ui-kit.config.ts). It explicitly selects legacy auth for the existing seed, disables outbound integrations and retains canonical UI mocks where those tests require them. Do not run these mutations against a shared database.

```bash
npm run check
npm run build
npx playwright test --config=playwright.ui-kit.config.ts tests/e2e/ui-kit.spec.ts
npx tsx --test tests/unit/money-input.test.ts tests/unit/appointment-time-options.test.ts tests/unit/international-phone-numbers.test.ts
```

The browser contracts cover named controls, mixed checkbox state, radio arrows, Field help/error IDs, stable busy labels, disabled anchor navigation, theme/radius changes including portals, nested dialog Escape/focus restoration, confirmation cancel/confirm, toast dismissal, delayed pending status, exact-cent internal-cost create/edit/error recovery and blacklist removal. Showcase checks include all three themes at 1440, 390 and 320px. Real screenshots are generated in `test-results`; they are manually inspected artifacts, not pixel-diff baselines.

Existing bootstrap/invitation/access, Beauty public/admin contrast, appointment-time and finance checks are also used. The initial broad form test exposed a pre-existing race around closing the category dialog; the test now waits for autofocus and entry-animation completion, then verifies dismissal explicitly. Immediate Escape during entry was not repaired in the underlying Radix interaction and remains an edge case to revisit. The public color test polls for the settled contrast after CSS transitions. No contrast threshold was reduced. Radio keyboard tests hold the arrow until Radix's asynchronous focus step has selected the option, then release it.

Manual before/after inspection caught two additional regressions before completion: relative positioning in the shared Button recipe overrode DayPicker's arrow positions, and the default Tailwind Merge configuration did not recognize the new radius roles. Positioning now belongs to the rendered Button, while the recipe remains usable by DayPicker. Radius roles are registered centrally. Browser assertions now protect the calendar positioning and primary/brand radius distinction.

### Validation record

| Check | Result |
| --- | --- |
| `npm run check` | Passed |
| `npm run build` | Client and server passed; no showcase JavaScript chunk/text in the production output |
| Combined UI Kit/Beauty/auth/appointment-time/finance suite below | 24 passed, 1 expected Barber-only skip under the Beauty configuration |
| Four selected Barber booking/payment smoke tests | 4 passed; real booking/cancellation, slow-payment duplicate guards, error/retry recovery, manual creation/edit guards |
| Two legacy invitation presentation tests | 2 passed; Barber accessible password labels and Beauty wording/route compatibility |
| Money, appointment-time and international-phone unit suites | 15 passed |
| `git diff --check` and local documentation links | Passed |

Reproduce the combined browser suite:

```bash
npx playwright test --config=playwright.ui-kit.config.ts \
  tests/e2e/ui-kit.spec.ts \
  tests/e2e/auth-bootstrap-ui.spec.ts \
  tests/e2e/auth-user-invite-ui.spec.ts \
  tests/e2e/auth-user-access-ui.spec.ts \
  tests/e2e/appointment-time-selector.spec.ts \
  tests/e2e/beauty-financial-clarity.spec.ts \
  tests/e2e/beauty-admin-contrast.spec.ts \
  tests/e2e/beauty-booking-visual-states.spec.ts
```

For the selected default-config Barber smoke tests, explicitly pin `AUTH_RUNTIME_MODE=legacy`, `APP_ENV=development`, `BUSINESS_VERTICAL=barber`, `BUSINESS_THEME=classic-gold`, empty `BUSINESS_BRANDING_PROFILE`, `VITE_SHOP_LOGO_URL=/images/logo.jpg`, and both `APPOINTMENT_NOTIFICATION_EVENTS_ENABLED=false` and `NOTIFICATION_OUTBOX_WORKER_ENABLED=false`. Otherwise local `.env` branding/auth can change the fixture. The existing Playwright configuration provides synthetic memory storage and disables sending integrations. Select the four tests whose titles start with `completes a real customer booking and cancellation`, `blocks double-submit and competing appointment actions`, `unlocks payment controls`, and `manual creation and appointment editing each submit`.

The two invitation checks use the same pinned environment with `npx playwright test tests/e2e/business-public-cycle-copy.spec.ts --grep 'public invite keeps|public invite uses'`.

Rendered inspection includes Beauty booking before/after, the migrated internal-cost dialog, blacklist, and the three-theme showcase. This does **not** claim full visual regression coverage, screen-reader conformance, real mobile soft-keyboard testing or review of every route/permission combination. Keep those checks in the next adoption tranche, especially for appointment dialogs and clickable booking cards.

Contribution rules:

1. Prefer an existing component and semantic role. A new variant needs an actual consumer and state contract; do not add speculative wrappers.
2. Keep business hooks, schema, currency/phone parsing, permission rules and mutations outside `components/ui`.
3. Add the new state to `__ui`; validate keyboard, naming, focus, contrast, three themes and narrow width. Use role/name test locators rather than generated class strings.
4. Preserve refs, native props, controlled values, submit type and callback contracts. Do not replace a payment action with a radio setting or an interactive record list with a passive table.
5. Keep legacy imports deleted. Do not reintroduce `button-custom`, an independent button recipe or utility-substring theme fixes for new components.
6. Remove old selectors only after an import/selector search and affected-screen validation. Keep one-off geometry local; do not create a token for every distinct number.

### Booking choice migration

Booking's service and professional cards now use the same radio-card implementation as access-profile choices. Category headings remain outside the radio buttons. Names, prices, descriptions and durations remain available, with secondary information connected using `aria-describedby`. The professional photo fallback and responsive crops remain feature-owned. The media variant removes duplicated card chrome; selected checkmarks provide a non-color cue. Hover/tap scaling is suppressed for reduced motion. The shared reduced-motion rules now emit after Tailwind utilities, preventing generated transition/animation declarations from overriding the preference.

Both booking orders retain their original filtering and reset behavior. In Beauty, selecting or re-selecting a service clears the professional, date and time. In Barber, the selected service continues filtering professionals when navigating back; choosing no preference exposes the eligible service list. Arrow navigation selects a persistent value without advancing the step or submitting a booking. Location transitions and payment actions are not radio settings.

The new `booking-choice-cards.spec.ts` uses synthetic catalogue/availability responses to test Tab/Space/arrows, traversal across categories, hidden/incompatible records, no preference, photo fallback, dependent resets and reduced motion. Screenshots were rendered and inspected at desktop and narrow widths; no pixel-baseline comparison or screen-reader conformance is claimed for these new card compositions. The third `barber-pole` palette remains a showcase/demo palette; deployed business runtime fixtures support classic-gold and beauty-clean.

Follow-up validation on 2026-10-29: TypeScript and the production build passed. Browser checks passed for the two new choice flows, five showcase/internal-cost/blacklist scenarios, four access-management scenarios, three existing public visual-state scenarios, the real booking/cancellation smoke test, and all seven Beauty service-buffer scenarios (22 checks). The fresh worktree used the committed lockfile without dependency changes.

The complete service-buffer file must run in order: its earlier tests create the catalogue used by the last test. Its availability-window test also had a stale bound calculated before shifting the appointment time; the same failure was reproduced at the unchanged demo baseline `8cdd20c`. The test now checks the shifted end minus one minute and selects that hour explicitly. It waits for the nested popover's entry animation before testing Escape, then asserts that only the popover closed. No scheduling logic or bounds were relaxed.

Run the focused choice/showcase checks with:

```bash
npx playwright test --config=playwright.ui-kit.config.ts tests/e2e/booking-choice-cards.spec.ts tests/e2e/ui-kit.spec.ts
AUTH_RUNTIME_MODE=legacy npx playwright test --config=playwright.beauty-buffers.config.ts tests/e2e/beauty-service-buffers.spec.ts
```

### Category and extras migration

`ServiceCategoriesManager` and `ExtrasManager` now compose the existing kit rather than defining local control, dialog and error-panel appearances. Seven additional `Field` compositions preserve IDs, autofocus, required/max-length rules, money normalization and events. Category reorder/delete icon actions use `IconButton`; deletion uses the same immediate-close `ConfirmAction` as Admin/details. Creating, renaming, toggling and ordering categories retain their synchronous mutation guard and cache invalidation. A failed rename keeps its edit dialog open, while deleting a category still leaves its services intact.

Extras pricing uses a named radio-card group with a selected checkmark and native fieldset/legend. Switching between fixed and variable still clears the amount; exact-cent parsing, financial-rule values, applicable-service IDs, future-online eligibility and location scoping remain feature-owned. Applicable services form a separately named group, with the existing switch names and empty-selection-means-all policy. Failed saves retain the whole form and permit retry. Loading buttons preserve their accessible action names and the existing duplicate-submit guard. The error remains a form-level alert: server errors are not incorrectly attached to every field.

This tranche removed the two managers' literal white/gray/red visual recipes, local loader markup, ad hoc control sizes and category confirmation markup. No dependency or schema changes were needed. Legacy global repair selectors remain for unmigrated siblings. The shared transition declaration now names colors and shadows explicitly: the previous duration-only declaration implicitly transitioned all properties, making a focused input's outline animate from 3px/zero-offset to 2px/2px-offset. Focus geometry now appears immediately, with a browser assertion protecting it.

Validation on 2026-10-29: TypeScript and the production client/server build passed. Six category/extras browser checks plus the existing delayed extras/service submit check passed. The three-theme showcase, internal costs, blacklist, both booking-choice flows and the two applicable Beauty Admin contrast checks also passed: **16 distinct checks, one expected Barber-only skip**. The Beauty form check was repeated to capture the migrated screens. Tests used disposable synthetic memory stores with sending integrations disabled.

Rendered category and extras dialogs were inspected in classic-gold and Beauty at narrow and desktop widths, including pricing focus, the portalled financial selector and failed-save recovery. Screenshot capture now finishes animations, and new catalogue artifacts use Playwright's per-test output paths. These are manual rendered inspections, not pixel-diff baselines or real-device soft-keyboard checks. The category regression now checks ordered radio names instead of the superseded clickable-card headings and filters the expected catalogue by the selected professional's assignments, so unrelated service creation does not produce a false failure.

Reproduce the catalogue checks with the pinned Barber environment described above:

```bash
npx playwright test tests/e2e/service-categories.spec.ts tests/e2e/admin-extras.spec.ts \
  tests/e2e/booking-smoke.spec.ts \
  --grep 'service categories|Admin Extras catalogue|Extras and service creation reject duplicate'
npx playwright test --config=playwright.ui-kit.config.ts \
  tests/e2e/ui-kit.spec.ts tests/e2e/booking-choice-cards.spec.ts tests/e2e/beauty-admin-contrast.spec.ts
```

Development is isolated in `Beauty-UI-Kit` on `feat/centralized-ui-kit`, branched from `beauty-development` at `8cdd20c`. The original `Beauty-Development` worktree remains on that demo baseline, with its pre-existing local query-tool changes untouched. No branch was pushed or merged.

### Expense and recurring-series migration

The Reports expense-entry form and all recurring-series/occurrence editors now use the kit: 19 additional Field compositions, explicit control sizes, semantic card/status/error surfaces, content-scrolling dialogs and loading buttons. Visible labels now associate with the actual controls, and scope/date helper messages use `aria-describedby`. Date widgets remain native date inputs or the existing Calendar/Popover as appropriate; they were not replaced with a new date library. The expense calendar trigger retains its displayed date in its accessible name and returns focus when dismissed.

The recurring manager retains its native history disclosure and all date/version/state rules. Amount parsers, trimming, query scopes, recurrence payloads, idempotency keys and synchronous duplicate guards are unchanged. Only series without occurrences expose deletion; its browser `window.confirm` was replaced by the shared destructive confirmation, which initially focuses Cancel and performs no mutation on cancellation. A failed series-list request now displays a retryable Alert instead of an empty-state message. Existing editor cancellation/dismissal during a request remains unchanged; this migration does not introduce a new transaction-cancellation policy.

The darker inset surface exposed a secondary-text contrast gap: the previous 42% lightness role calculated at 4.25:1 on that background. The central Beauty role is now 40%, and a rendered-browser assertion requires at least 4.5:1 for series secondary text. This improves other consumers through the same token, without a local color override. The three-theme showcase and existing public/Admin contrast checks were rerun.

Validation completed across 2026-10-29/30: production client/server build and TypeScript passed; 13 checks passed in the combined recurrence, finance, showcase, Admin contrast and public visual-state suite, with one expected Barber-only skip. The existing Barber expense create/summarize/export/delete test also passed. All nine recurrence and money unit checks passed. Recurrence UI coverage includes load-error retry, pause/resume/end payloads and lower date bounds, occurrence-only restrictions, failed-save retry, duplicate submits, future-version editing, confirmation cancellation/focus restoration, filtering and keyboard history disclosure. The financial regression exercises the real synthetic-memory API; the detailed recurrence workflow uses controlled responses to inspect request contracts.

Rendered pause and occurrence dialogs, the desktop series panel and the mobile expense-entry form were inspected. Native date formatting follows the browser locale. No real-device keyboard or screen-reader conformance is claimed. At that checkpoint report export filters and finance summary rows were still legacy compositions; the filter migration is described below, while summary rows remain on the tracker.

```bash
npx playwright test --config=playwright.ui-kit.config.ts \
  tests/e2e/beauty-recurring-expenses.spec.ts tests/e2e/beauty-financial-clarity.spec.ts \
  tests/e2e/ui-kit.spec.ts tests/e2e/beauty-admin-contrast.spec.ts tests/e2e/beauty-booking-visual-states.spec.ts
# With the pinned Barber environment described above:
npx playwright test tests/e2e/booking-smoke.spec.ts --grep 'adds, summarizes, exports and removes a business expense'
NODE_ENV=test BUSINESS_VERTICAL=beauty npx tsx --test tests/unit/business-expense-recurrence.test.ts tests/unit/money-input.test.ts
```

### Service catalogue migration

Admin's service create/edit dialogs now consume shared fields, explicit medium controls, loading buttons and viewport-aware content scrolling. Sixteen additional field definitions replace manual label/control styling; buffer guidance and local base-price/duration hints are associated with their controls. The category popup's two custom class recipes were deleted in favor of the shared Select surface, layer and selected-state tokens. Service cards now use semantic prices/text, real heading elements, wrapping category badges and shared warning alerts. Long category names remain usable on narrow screens.

The two forms remain distinct compositions for a reason: creation uses controlled values and a single-line description; editing reads existing input IDs within `data-edit-service-form`, supports a multiline description, and conditionally exposes global versus location-specific fields. Those bindings, IDs, capability gates and mutation bodies are unchanged. Creation lists active categories only; editing also retains the assigned inactive category. Prices retain the existing number-input/cents conversion. A failed edit retains both uncontrolled field drafts and the controlled category draft. Save now keeps its accessible name while showing a busy label, and both existing pending-dismissal guards remain in place.

Validation on 2026-10-30: TypeScript and production build passed. Nine distinct browser checks passed, with one expected Barber-only skip: the new real-memory service CRUD/pending/retry contract, two applicable Beauty Admin contrast checks, all three category checks, existing agenda-label and delayed-create checks, and the location-specific service workflow. The latter now asserts that the editor submits `priceOverride`/`durationOverride` without global `price`/`duration`, and checks booking's per-location terms through the current radio control rather than an obsolete clickable-div XPath. No backend bounds or test contrast thresholds were weakened.

Mobile creation and desktop editing were rendered and inspected, including a long category name, buffer fields, focus rings and failed-save recovery. The new test also requires the create button to be fully reachable within the mobile viewport and preserves exact create/edit payloads. These checks do not replace real soft-keyboard or screen-reader testing, or cover every canonical permission combination.

```bash
npx playwright test --config=playwright.ui-kit.config.ts \
  tests/e2e/ui-kit-service-catalogue.spec.ts tests/e2e/beauty-admin-contrast.spec.ts
# With the pinned Barber environment described above:
npx playwright test tests/e2e/service-categories.spec.ts tests/e2e/booking-smoke.spec.ts \
  --grep 'service categories|uses manual and automatic service agenda labels|Extras and service creation reject duplicate'
npx playwright test --config=playwright.multilocation.config.ts --grep 'o mesmo serviço usa preço'
```

Remaining adoption covers record/feedback compositions, professional archive/visibility/invitation actions and report summary rows. Appointment forms and scrolling, calendar states and schedule rows follow their existing domain regression fixtures. A wholesale Admin/Booking rewrite is not required.


### Location and association migration

`LocationsTab`, `AssociateServiceDialog` and `AssociateBarberDialog` now use 14 additional Field compositions, explicit medium controls, shared loading actions and viewport-aware content-scrolling dialogs. Location cards/statuses, loading placeholders and map actions consume semantic Card/Badge/Skeleton/Button styles. Native map disclosure remains keyboard-operable. Its local layout is retained; no speculative accordion abstraction was added. The visibility switch now has an associated visible label and description, including when disabled for the primary location.

All mutation handlers, payloads, parsing, scope keys, invalidation and synchronous save/dismissal guards remain unchanged. New locations inherit the primary timezone and start hidden. Editing preserves custom links even when their disclosure is collapsed; resetting maps only clears the two map fields. Location-plan limits and primary-location visibility rules remain intact. Service association retains base-value prefill, exact-cent local terms and conditional Beauty buffers. Closing it clears its selection; closing the professional association deliberately retains its selection. Their different reset policies remain feature-owned. The service selector's visible label now matches its existing accessible name, “Serviço a associar”.

Validation on 2026-10-30: TypeScript and production build passed. Eight distinct browser checks passed: the three new location/association workflows in both Beauty and Barber, plus the existing four-location isolation/maps/team/permissions/report workflow and per-location service pricing/duration workflow. New tests use controlled responses on an isolated memory-store server to verify exact request bodies, failed-save drafts/retry, pending dismissal/duplicate guards, keyboard selection/disclosure/visibility, map reset, focus restoration, mobile save reachability and capacity limits. The two existing workflows exercise the synthetic-memory API end to end. No dependencies, backend schemas or data stores changed.

Mobile and desktop screens were rendered and inspected in both palettes, including long location names, custom-map help, the labelled switch, professional association and service buffer fields. These are rendered inspections, not pixel-baseline comparisons or physical mobile keyboard tests. Location-list query errors still use the legacy behavior and should receive a dedicated retry/empty-state review; the association query errors now use semantic Alerts. At that checkpoint, professional catalogue forms, schedule dialogs, navigation and reports remained separate tracker items; professional forms are covered by the next tranche below.

Reproduce with the pinned Barber environment above, using `BUSINESS_VERTICAL=beauty BUSINESS_THEME=beauty-clean` for the three Beauty scenarios:

```bash
npx playwright test --config=playwright.multilocation.config.ts tests/e2e/ui-kit-locations.spec.ts
npx playwright test --config=playwright.multilocation.config.ts \
  --grep 'isola quatro lojas|o mesmo serviço usa preço'
```


### Professional catalogue forms and compositions

The create/edit professional dialogs and shared compensation composition now use 13 further Field definitions, explicit control sizes, loading actions and viewport-aware content scrolling. The photo and service-assignment groups use native fieldsets/legends with semantic surfaces and associated guidance. Color presets use named IconButtons, an explicit pressed state and primary/outline variants; the custom-color input stays native. Professional colors remain record data, not design tokens. The existing image conversion, 25 MB input limit, optimized output and fallback logo logic are unchanged. Photo removal is a reversible draft action with an outline button.

Creation retains controlled fields, all-services preselection and its separate single-line bio input. Editing retains uncontrolled IDs/readback, multiline bio trimming, email-access guards and explicit avatar/service/compensation drafts. Empty service selection still means none. Changing financial models keeps their draft inputs while the existing converter sends only the active model's effective values. The converter, rounding/clamping, email rules and all mutation bodies remain unchanged. Successful editing clears drafts; failed editing preserves them. The shared profile and location financial/service capabilities remain separate; a restricted editor cannot submit hidden global identity, avatar or email fields.

Active profile cards now use semantic surfaces/text, larger edit/access actions and the shared remove IconButton. Their image geometry, live access status and permission predicates are preserved. Legacy archive rows, invite/visibility actions, team loading/error/empty presentation and scheduling dialogs still need a later composition pass. This is completion of the profile form migration, not removal of every legacy team style.

Validation on 2026-10-30: TypeScript and production client/server build passed. Eleven distinct browser checks passed, with one expected Barber-only skip: two new professional form/capability scenarios, four existing access-management scenarios, two applicable Beauty Admin contrast scenarios, and the existing Barber photo optimization, email-access update and public-bio update/removal scenarios. The new workflow verifies exact creation/commission/rent/none payloads, uppercase color normalization, photo removal, empty service assignments, omission of unchanged drafts, keyboard presets/checkboxes, mobile save reachability, duplicate/pending dismissal guards and failed-save retry. Canonical capability coverage uses controlled frontend identity responses and asserts the submitted field subset; it is not a replacement for backend authorization tests. The other profile mutations exercise the isolated synthetic-memory API.

Mobile creation and desktop compensation editing were rendered and inspected, including selected colors, wrapped service names, empty assignments, native color controls and financial guidance. Existing physical-keyboard, screen-reader and full permission-matrix limitations remain. No dependencies, schemas or backend behavior changed.

```bash
npx playwright test --config=playwright.ui-kit.config.ts \
  tests/e2e/ui-kit-professionals.spec.ts tests/e2e/auth-user-access-ui.spec.ts tests/e2e/beauty-admin-contrast.spec.ts
# With the pinned Barber environment described above:
npx playwright test tests/e2e/booking-smoke.spec.ts \
  --grep 'reduces large barber photos|administrator to add a barber login email|administrator to update and remove the public barber bio'
```


### Admin navigation and appointment filters

Admin's Radix tabs now consume one semantic recipe, with named tab lists, 44px triggers, visible panel focus and a horizontal overflow option. The old Admin-only trigger recipe, fixed-height scrolling CSS and Beauty tab/color/shadow overrides were removed. A thin scrollbar and partially visible adjacent tabs expose overflow; focus has space inside the scroll boundary. The strip can grow beyond the former 48px height to accommodate its controls and scrollbar. Mobile stickiness remains feature-owned, with its existing z-index 30 represented by `--layer-sticky`, below dialogs and popups. Permission-based tab inclusion, value changes, panel mounting and Radix activation remain unchanged.

`FilterBar` now serves both the appointment list and weekly agenda. Five additional Field definitions associate the professional/status/date labels with their controls. Week arrows use named IconButtons; their handlers, agenda geometry and date calculations are unchanged. The agenda retains the raised Card variant. Day/upcoming uses a Radix-backed SegmentedControl with a persistent single value, arrow navigation and radio semantics. The static “Hoje em diante” message is now passive text instead of a focusable button with pointer events suppressed. The date popup retains DayPicker, keyboard selection and focus restoration. Queries still distinguish selected date from upcoming, retain professional scope, and keep list and agenda status filters independent.

The audit's reference to a second segmented selector in WeeklyAgenda is stale: the inspected component renders week navigation and day cards, with no parallel segmented view setting. No speculative second consumer was added. The showcase documents Tabs, SegmentedControl and FilterBar with disabled states, keyboard behavior and runtime theme changes. An unrelated defect exposed during token review was corrected in the recently migrated service-assignment labels: `border-selection`/`bg-selection` were unsupported Tailwind utilities; their correct mapped role is `selected`. A rendered assertion now distinguishes checked and unchecked surfaces.

Validation on 2026-10-30: TypeScript and production client/server build passed. Twenty-six distinct browser checks passed, with one expected Barber-only skip. The navigation/form/showcase checks cover all three showcase palettes, 320/390/1440px widths, unclipped tab focus, Home/End/arrows, named panels, disabled options, re-selection, runtime palette/radius changes and reduced motion. The new appointment-filter scenario checks date/professional query parameters, status persistence, calendar keyboard selection, empty results and opening the manual appointment dialog without a mutation. Existing contrast, permission, appointment-time, scheduling/status, horizontal-panning, multi-location popup-layering and manual appointment workflows were also exercised. See the commands below for the focused sets; these use isolated synthetic memory stores and controlled responses, never production data.

Rendered Admin tabs, desktop/mobile filters and the showcase were inspected. The new color comparisons poll settled computed values rather than capturing a transient CSS transition as an expected color. Existing upcoming-view test locators now target the explicit radio role. No contrast thresholds or domain bounds were relaxed. No new dependencies or backend changes were introduced. At that checkpoint appointment record chrome, calendar color maps, report filters, team actions and scheduling editors remained on the tracker; the later report-filter migration is described below. This tranche does not claim full-route, screen-reader or physical touch/soft-keyboard coverage.

```bash
npx playwright test --config=playwright.ui-kit.config.ts \
  tests/e2e/ui-kit-navigation.spec.ts tests/e2e/ui-kit.spec.ts \
  tests/e2e/ui-kit-professionals.spec.ts tests/e2e/auth-user-access-ui.spec.ts \
  tests/e2e/appointment-time-selector.spec.ts tests/e2e/beauty-admin-contrast.spec.ts
# With the pinned Barber environment described above:
npx playwright test tests/e2e/booking-smoke.spec.ts \
  --grep 'shows agenda only|filters every agenda status|locks the admin navigation tabs|keeps horizontal agenda panning|waits for barber and service names|hides administrator-only agenda actions'
npx playwright test --config=playwright.multilocation.config.ts --grep 'dropdown opaco sobre os tabs'
npx playwright test tests/e2e/manual-booking-extras.spec.ts tests/e2e/manual-outside-hours.spec.ts \
  --grep 'renders and edits snapshot Extras coherently|shows the agreed custom terms|reopens and edits a custom appointment'
```

### Admin login and finance filters

Admin login identity and password now use shared Fields, associating the visible labels with the required inputs without changing placeholders, password/autocomplete settings, form submission or failed-login recovery. The header's “Ver Site” action uses the existing slotted Button/Link composition, leaving one navigable anchor and preserving logout independently.

Dashboard period/professional and report-export start/end/professional controls use named FilterBar groups and shared Fields. The date controls remain the existing portalled Popover/Calendar, with the field name and selected date in each trigger's accessible name. The report calendars now open on their selected month so initial keyboard focus reaches the selected day, correcting the previous current-month default. Professional filters remain Radix Selects; selected values, active/historical options, capability gates, location scope, date validation and export/query behavior remain feature-owned. Historical-professional help is associated with its selector. The self-only professional remains passive rather than an editable filter. Appointment forms and report/finance summary rows remain migration debt.

Before the Beauty v2 integration, the parent recorded TypeScript and production client/server builds passing in both Beauty-Development and Beauty-UI-Kit, with these targeted browser results. They do not verify the integrated checkout:

| Check | Result |
| --- | --- |
| Admin navigation, login-label activation/Enter retry, report calendar keyboard/date validation and export scope | 4 passed |
| Existing Admin vertical/finance contracts | 5 passed |
| Saved absence editing and public-cycle behavior | 4 passed |
| Location-clock-aware 60-minute customer-token reschedule regression | 1 passed in each worktree |

At that earlier checkpoint, the parent also exercised the running UI-Kit at 1440px and 390px: labels focused the login fields, an incorrect password could be retried with Enter, “Ver Site” rendered one anchor, the dashboard request retained the selected period/professional, and a real XLSX export returned HTTP 200 with the selected date range and professional. Report calendars opened on the selected month, focused the selected day and restored trigger focus on Escape; the mobile document remained within its viewport.

```bash
AUTH_RUNTIME_MODE=legacy BUSINESS_VERTICAL=beauty \
  npx playwright test --config=playwright.ui-kit.config.ts tests/e2e/ui-kit-navigation.spec.ts
# With the pinned Barber environment described above:
npx playwright test tests/e2e/business-admin-copy.spec.ts
npx playwright test --config=playwright.slot-interval.config.ts
```

These checks use isolated synthetic data, not a production database or outbound integrations. The memory-store report fixture still exposes the known SQL-backed recurring-series load error; this tranche does not establish recurring-expense persistence or an exhaustive capability/location matrix. Earlier validation records above remain separate, and physical touch/soft-keyboard and screen-reader coverage are still not claimed.
