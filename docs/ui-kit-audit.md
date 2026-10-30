# UI Kit Audit and Design System Architecture

> **Implementation status — 2026-10-30:** The foundation, canonical controls and initial feature migrations are implemented, followed by keyboard-operable Booking choices, category/extras/service catalogue forms, expense entry, recurring-series editors, location/association forms, professional catalogue/compensation forms, Admin navigation and appointment filters. See the [UI Kit guide and migration tracker](ui-kit.md) for supported APIs, validation and remaining exceptions. This audit retains its original source-baseline findings; line anchors may have moved. The application-wide migration is not yet complete. Development continues separately on `feat/centralized-ui-kit`; the original `beauty-development` demo worktree is preserved.

**Date:** 27 October 2026 · **Source baseline:** `8cdd20c`, plus the current working tree · **Original baseline status:** analysis and proposal; no application implementation at that point.

## 1. Executive Summary

The application has a recognizable visual direction and substantial reusable infrastructure. It does **not** need a replacement frontend framework or a new general-purpose component library. It needs a consistent contract between its existing tokens, Radix-based controls, and feature compositions.

Retain React, TypeScript, Tailwind 3, the local shadcn-style component source, Radix behavior primitives, Lucide icons, and the current brand identities. Establish one Button implementation, semantic surface/text/action/feedback tokens, accessible field composition, and explicit component variants. Move feature-specific styling into compositions incrementally; do not redesign the appointment domain during this migration.

The most significant findings are:

| Finding | Evidence | Architectural consequence |
| --- | --- | --- |
| There are two incompatible shared Buttons. | [button-custom.tsx](ui-kit.md#migration-tracker) has fixed 36/40/48px heights, a `gold` variant, and a two-pixel offset focus ring. [button.tsx](../client/src/components/ui/button.tsx#L6) has 32/36/40px minimum heights, a one-pixel ring, and references missing styling hooks. | Consolidate through compatibility adapters; include Calendar and AlertDialog actions, which use the less common implementation internally. |
| Theme adaptation is mostly a specificity patch over dark-theme markup. | [index.css](../client/src/index.css#L282) translates literal utilities within Admin, public booking, self-service pages, and Home. There are 270 occurrences of the Beauty root selector. | Replace hardcoded intentions with semantic tokens before deleting override rules. Preserve portal styling throughout. |
| Some selection controls are inaccessible by keyboard. | Service cards at [Booking.tsx:432](../client/src/pages/Booking.tsx#L432) and professional cards around [Booking.tsx:976](../client/src/pages/Booking.tsx#L976) use clickable `div`/`motion.div` elements. | Introduce an accessible choice-card pattern; this is a behavioral correction, not just a visual cleanup. |
| UI infrastructure exists but adoption is uneven. | 49 files in `components/ui`; 22 have direct imports from elsewhere in `client/src`. Shared Form, Table, Alert, and Skeleton have no direct feature consumers. | Audit adoption before adding components or dependencies. Dormant source is not evidence that the application uses that behavior. |
| Feature workflows contain valuable behavior that generic controls must not absorb. | Visual-viewport-aware dialogs, time-slot eligibility, off-grid existing appointment times, recurrence, financial snapshots, permissions, and location-specific schedules. | Keep domain adapters above the UI Kit. Share presentation and interaction primitives, not unrelated business rules. |
| The design-token configuration is incomplete. | `--radius` is disconnected from Tailwind radii; `--card-border`, button border tokens, and several font/sidebar/chart variables are referenced without global definitions. | Publish and validate a complete token contract. Do not activate unused component families just to justify their tokens. |

### Scope and confidence

This is a **source-based audit**, covering all 116 TypeScript/TSX files under `client/src`, the complete 49-module UI directory, all nine route page modules, all 17 admin component modules, global CSS, Tailwind/PostCSS/Vite configuration, package manifests and lockfile, shared business/theme/presentation helpers, and relevant existing UI tests. `Admin.tsx` is 6,080 lines, `Booking.tsx` 1,405, `WeeklyAgenda.tsx` 1,546, and `AppointmentDetailsDialog.tsx` 1,943 at this baseline.

No server was started, application workflow submitted, database altered, screenshot baseline produced, or test suite executed for this documentation-only task. Rendered contrast, assistive-technology behavior, browser-specific layout, and visual appearance still require the validation in section 12. Source-confirmed defects and potential rendering risks are distinguished below. Mathematical color-pair checks are not claims of complete rendered-page accessibility.

Pre-existing changes to `package.json` and untracked `script/db-query.ts` were left untouched. The unrelated `proud-breeze-0016` Worker subproject is not part of the React UI import tree.

### Counting method

Counts are a static snapshot, not DOM instance counts or bundle-size measurements. TypeScript AST traversal counted import declarations, JSX opening/self-closing tags, `style` attributes, and whitespace-separated utility candidates in string literals and template fragments under `client/src`. Comments were excluded; conditional branches and dormant UI source were included. Exact utility tokens are reported separately from responsive/state-prefixed tokens. Dynamically assembled classes can be undercounted. Inline style counts exclude objects passed through other props, such as Recharts `contentStyle`, and imperative `style.setProperty` calls.

The CSS inventory counts source declarations/expressions, including repeated theme definitions; it is not a computed-style inventory. All proposed values, APIs, folders, and migration actions below are recommendations, not changes already made.

## 2. Current Frontend Architecture

### Stack and dependency roles

Versions below are resolved in [package-lock.json](../package-lock.json), not guesses based on package ranges or claims about the latest upstream releases. Build scripts and dependency declarations are in [package.json](../package.json).

| Area | Current implementation | Assessment |
| --- | --- | --- |
| Rendering | React and React DOM 18.3.1; TypeScript 5.6.3; `createRoot` in [main.tsx](../client/src/main.tsx#L1) | Client-rendered SPA; local `"use client"` wrapper directives do not make this a Next.js/RSC application. |
| Build | Vite 7.3.7 with React plugin; [vite.config.ts](../vite.config.ts) sets `client` as root, aliases, branding metadata transformation, and `dist/public` output. [script/build.ts](../script/build.ts) coordinates client/server builds. | Express hosts development/production assets. Preserve existing lazy route boundaries. |
| Styling | Tailwind **3.4.19**, PostCSS 8.5.31, Autoprefixer; [postcss.config.js](../postcss.config.js), [tailwind.config.ts](../tailwind.config.ts), and [index.css](../client/src/index.css) | No application SCSS/Sass, Less, CSS Modules, or styled-components system found. JSX utilities, one global CSS file, and runtime inline styles dominate. |
| Potential toolchain confusion | `@tailwindcss/vite` 4.2.2 is installed but absent from the Vite plugin list; `tw-animate-css` is declared but not imported in the inspected frontend. | Do not interpret installed packages as an active Tailwind 4 migration. Audit removal separately after build dependency verification. |
| Component foundation | [components.json](../components.json) records shadcn `new-york`, neutral base, TSX, CSS variables. Local source uses Radix packages, CVA 0.7.1, `clsx`, `tailwind-merge`. | These are owned source components, not a centrally enforced visual system. `cn()` merges utility conflicts but cannot override the global specificity layer reliably. |
| Interaction libraries | Radix Select 2.2.6 and Dialog 1.1.15, plus Checkbox, Switch, Tabs, Popover, Toast, RadioGroup, etc.; cmdk 1.1.1 | Retain tested interaction primitives. Select, action menus, searchable options, and arbitrary popovers are different behaviors. |
| Dates and scheduling | react-day-picker 8.10.1; date-fns; domain utilities in [availability.ts](../client/src/lib/availability.ts), [calendar.ts](../client/src/lib/calendar.ts), and [appointment-time-options.ts](../client/src/lib/appointment-time-options.ts) | Calendar styling is shared; eligibility, timezone conversion, service buffers, and occupancy are feature/domain concerns. |
| Navigation/data | Wouter 3.9.0; TanStack Query 5.99.0 | Route transitions and server-state management belong above UI primitives. |
| Forms | Native React state and handlers dominate. React Hook Form 7.72.1 is imported only by dormant [ui/form.tsx](../client/src/components/ui/form.tsx). | Do not require a form-library rewrite to introduce accessible fields. Zod/resolvers being installed does not mean these screen forms use them. |
| Icons/motion/charts | Lucide React 0.453.0; Framer Motion 11.18.2 in Home/Booking/Cancellation/Reschedule; Recharts 2.15.4 | Retain Lucide and motion where useful; Recharts is referenced only by chart modules with no discovered live importer. No `react-icons` or `next-themes` imports found in `client/src`. |
| Dormant optional integrations | Embla, Vaul, input-otp, react-resizable-panels appear only in unused UI modules. | No package deletion until dependency and import reachability are rechecked. Avoid a barrel that eagerly exposes every optional integration. |

### Organization and composition

`client/src/App.tsx` composes QueryClientProvider → BusinessConfigProvider → document branding → TooltipProvider → Toaster and Router. All page modules are lazy-loaded. Business config is fetched before normal route rendering; a full-page loading fallback appears first. [BusinessConfigProvider.tsx](../client/src/business/BusinessConfigProvider.tsx#L17) supplies a role-alert error fallback.

| Current location | Responsibility and coupling |
| --- | --- |
| `pages/` | Routes, page layouts, local presentation helpers, validation, domain orchestration, and API interaction coexist. Admin is a large tabbed application within one route. |
| `components/ui/` | Mostly Radix/HTML wrappers. `MutationPendingOverlay` is an exception: it imports business branding and logo resolution. |
| `components/admin/` | Appointment, schedule, catalogue, finance, locations, and access compositions. Several components fetch data and own mutations. |
| `components/` | Cross-feature PhoneInput and AppointmentCommercialSummary. The latter is a commercial-domain component, not a generic Card. |
| `business/`, `shared/business/` | Runtime profile, business wording, feature flags, brand identity, and theme selection. |
| `hooks/`, `lib/` | Query hooks, active location, availability, currency input parsing, presentation policy, and routing preloads. |

### Routes and main surfaces

The authoritative route map is [App.tsx:35](../client/src/App.tsx#L35).

| Route | Surface and major UI |
| --- | --- |
| `/` | Home: fixed public navigation, hero CTAs, opening-hours card, service catalogue, professional cards, location choices/map, footer. |
| `/book`, `/booking` | Same Booking component: location selection; four-step service/professional/date/contact flow; confirmation. Step order varies by business profile; not two separate implementations. |
| `/admin` | Login, then capability-dependent tabs: agenda/dashboard, appointments, team, services, extras, internal costs, hours/settings, locations, users, blacklist, reports/expenses. [Admin.tsx:4420](../client/src/pages/Admin.tsx#L4420). |
| `/cancel/:token` | Appointment summary, late-cancellation warning, cancellation action, error/not-found/already-cancelled/result states. |
| `/reschedule/:token` | Appointment context, date/calendar and time choices, assisted-only exception for manual outside-hours bookings, success/unavailable states. |
| `/barber-invite/:token` | Legacy professional invitation/password form. |
| `/user-invite` | Canonical user invitation/password flow; distinct access and token behavior from the legacy route. |
| `/setup` | One-time first-administrator setup; loading/unavailable/validation/pending states. |
| Fallback | Hardcoded light, English developer-oriented 404 page. |

### Existing themes, responsive behavior, and accessibility

The CSS default is dark **classic-gold**. Runtime business themes are `classic-gold` and light **beauty-clean** in [shared/business/themes.ts](../shared/business/themes.ts). Demo branding adds dark **barber-pole** through [branding.ts](../client/src/lib/branding.ts#L38); a non-demo `VITE_BRAND_THEME=barber-pole` is explicitly resolved back to classic-gold. [docs/business-branding.md](business-branding.md) describes precedence. Brand identity also includes metadata, image fallbacks, maps, and copy; it is broader than a color theme.

The root gets `data-brand-theme`. Admin mounts `data-admin-surface="true"` on the document root and removes it on unmount ([Admin.tsx:1539](../client/src/pages/Admin.tsx#L1539)); that flag reaches body portals that are outside `.admin-shell`. Tailwind has `darkMode: ["class"]`, but there is no general dark/light preference provider or paired `.dark` semantic palette. The dormant chart wrapper generates `.dark`-scoped chart colors independently.

Responsive design uses mobile-first utilities, grid-to-row changes, fixed/sticky navigation, scrollable tab/date strips, and separate mobile/desktop agenda renderings. The agenda switches some presentations at `lg`, while the unused sidebar's [use-mobile.tsx](../client/src/hooks/use-mobile.tsx#L3) uses 768px. These need not share a breakpoint: they solve different layout requirements.

Accessibility foundations include Radix focus/keyboard behavior, visible control rings, `sr-only` text, named icon actions, linked errors in Booking, status announcements in newer invitation/self-service screens, semantic native `details`, and keyboard-accessible appointment-row buttons. Gaps include clickable non-interactive booking cards, unassociated labels, ad hoc radio semantics, inconsistent announcements, and absent reduced-motion handling in the inspected app. Radix alone does not make its compositions accessible.

## 3. UI Component Inventory

The tables below inventory implementation, usage, ownership, states/styling, third-party involvement, and proposed disposition. **Shared** means an existing shared source module, **feature** means domain/page-specific, and **duplicated** means equivalent presentation or behavior is independently authored. Appendix A provides the complete direct-import usage ledger for all UI modules, including dormant ones.

### Actions, inputs, and form composition

| Pattern / ownership | Implementation and use | Variants, states, styling, dependency | Recommendation and behavior to preserve |
| --- | --- | --- | --- |
| Main Button / shared, duplicated foundation | [button-custom](ui-kit.md#migration-tracker), imported by 21 non-UI modules, including seven pages and 14 admin modules | CVA + Radix Slot; default/destructive/outline/secondary/ghost/link/gold; default/sm/lg/icon; hover, focus-visible, disabled. Pending indicators supplied by callers. `gold` invokes global brand gradients and transforms. | Consolidate into canonical Button. Rename `gold` to a brand-intent variant through an adapter; preserve refs, `asChild`, events, submit types and current pending behavior. |
| Alternate Button / shared | [button](../client/src/components/ui/button.tsx); Setup directly; Calendar, AlertDialog, Carousel, Pagination, Sidebar internally | Different heights, SVG defaults, focus width; missing `hover-elevate`, `active-elevate-2`, `--button-outline`, border variables; no link/gold variants | Merge, not merely delete. Internal `buttonVariants()` consumers are part of the migration. Default native button type must be explicit without silently breaking existing submit buttons. |
| Icon buttons and action groups / shared usage, duplicated composition | Calendar nav; category move/edit/delete [ServiceCategoriesManager:200](../client/src/components/admin/ServiceCategoriesManager.tsx#L200); appointment actions; Admin team row actions | Shared Button plus `h-7`, `h-8`, `h-10`, manual icon margins, labels/title. Groups use grid/flex and 420px exceptions. | Add IconButton with required accessible name and ActionGroup layout. Do not infer names from Tooltip or `title` alone. Preserve permissions and disabled boundary conditions. |
| Segmented views / feature, duplicated | Day/upcoming in [AppointmentsTab:157](../client/src/components/admin/AppointmentsTab.tsx#L157); agenda view controls in [WeeklyAgenda](../client/src/components/admin/WeeklyAgenda.tsx) | Buttons with `aria-pressed`, manual borders, backgrounds and selected classes; dormant ToggleGroup is unused | Wrap a single-selection segmented pattern where it changes a view setting; retain Tabs for tab panels. Do not change navigation semantics simply to share appearance. |
| Input / shared with extensive overrides | [input](../client/src/components/ui/input.tsx); 16 direct non-UI importers, 98 JSX Input sites across all scanned source | Native input props/ref, 36px height, 16px text then 14px at md, 6px radius, focus ring and disabled opacity. Text/email/password/number/date/time/color/file uses; no built-in invalid visual variant. | Retain native behavior; add size, invalid, readOnly treatment and adornment support. Keep number/date/time/file behavior distinct; avoid a single input type that reparses all values. |
| Textarea / shared | [textarea](../client/src/components/ui/textarea.tsx), five importers: Admin, appointment details, extras, costs, recurring expenses | 80px minimum height, native resizing, mobile/desktop text size, shared Input-like colors/focus | Retain with matching field tokens and density; preserve multiline semantics and limits. |
| Select / shared, visually diverged at call sites | [select](../client/src/components/ui/select.tsx); 10 admin/page importers, 36 trigger sites | Radix single select; 36px baseline overridden to 40/44/48px; placeholder, disabled item, focused/highlighted option, selected check; body portal at z=100; available-height scrolling | Keep Select for finite single values. Add size/density and stable popup styling. Preserve keyboard/typeahead, string/sentinel values, menu scrolling, trigger width, and placement inside dialogs. |
| Searchable country selector / shared composite | [InternationalPhoneInput:59](../client/src/components/InternationalPhoneInput.tsx#L59); Booking, manual appointment dialog, Admin blacklist | Popover + cmdk + Input; native button with combobox role, country flag/dial code, 126px trigger, search/empty/selected states, `aria-invalid`/description support, responsive popup width | Retain phone-domain wrapper above generic Combobox and Field. Preserve country detection, formatting, optional/required differences, paste, input mode, 245-country search, and country changes. It is not interchangeable with Select. |
| Checkbox / shared | [checkbox](../client/src/components/ui/checkbox.tsx); Admin service selection, extras/cost selections in appointment dialogs, access capabilities | Radix 16px control; checked/disabled/focus styles; props permit indeterminate, but visual treatment is check-based and has no distinct mixed icon | Retain; define checked/mixed/invalid visuals and a larger label hit area. Revalidate indeterminate behavior before exposing it as a supported kit state. |
| RadioGroup and radio cards / shared + duplicated | [radio-group](../client/src/components/ui/radio-group.tsx) in Extras pricing; handwritten `role=radio` cards in [UserAccessManager:330](../client/src/components/admin/UserAccessManager.tsx#L330) | Radix radios versus ordinary buttons with `aria-checked`; access cards have no roving tabindex/arrow-key implementation in source | Use a shared RadioCardGroup built on RadioGroup. Preserve administrator grant limits and last-administrator disabling in the feature. |
| Switch and labeled setting row / shared + duplicated | [switch](../client/src/components/ui/switch.tsx); eight importers, 17 JSX sites | Radix checked/unchecked, focus and disabled; 44×24px track; mixed label binding patterns; used for visibility, hours, recurrence/options, applicability | Retain Switch, add SettingRow. Distinguish immediately saved toggles from draft-form toggles; do not make the UI component auto-save. Audit location visibility switch naming. |
| Field/Label/error/help / duplicated composition | [label](../client/src/components/ui/label.tsx), Booking contact fields [1288](../client/src/pages/Booking.tsx#L1288), Setup, invitation forms, Admin CRUD | Radix Label used directly alongside native labels; manual `space-y-2`, errors and help. Shared RHF [form](../client/src/components/ui/form.tsx) has no consumers. Some Admin labels lack `htmlFor`/matching IDs. | Introduce library-independent Field and FieldGroup with IDs, descriptions, errors, required/optional text. Preserve validation timing and business validation; retain RHF as optional adapter, not a prerequisite. |
| Currency/quantity/duration inputs / feature, repeated | [money-input.ts](../client/src/lib/money-input.ts); Extras/Costs/Recurring managers; appointment extras; Admin service/compensation fields [1263](../client/src/pages/Admin.tsx#L1263) | Decimal string input with blur normalization in some forms; `type=number step=.01` in others; amount-cents conversion and min/max rules differ | Share MoneyField presentation and existing parsing utilities; keep allowed ranges, fixed/variable prices, quantity rules, and financial meaning in adapters. Do not coerce incomplete input on each keystroke. |
| Photo picker and professional colors / feature | `BarberPhotoPicker` [Admin:888](../client/src/pages/Admin.tsx#L888), `BarberColorField` [1361](../client/src/pages/Admin.tsx#L1361), [professional-presentation.ts](../client/src/lib/professional-presentation.ts) | File input, preview/fallback, image conversion; swatches with inline colors and native color editor | Retain domain wrappers; extract generic file-field/error and swatch-choice presentation only when useful. Preserve file validation, photo payload processing, and persisted professional color identity. |
| Association dialogs / feature | [AssociateBarberDialog](../client/src/components/admin/AssociateBarberDialog.tsx) and [AssociateServiceDialog](../client/src/components/admin/AssociateServiceDialog.tsx), mounted by Admin | Radix Dialog + Select/Input; loading/error/empty lists, saving guard, active-location queries; service association adds local price/duration/buffer fields | Retain separate workflows over shared Modal/Field/Select. Professional association and service terms have different payloads, defaults, eligibility and cache invalidation; consolidate their shell, not their domain logic. |

No native `<select>` tags were found in the scanned TSX. The observed dropdown divergence is between Radix Select configurations, cmdk country search, and the custom time popover—not multiple confirmed native-select implementations.

### Dates, choices, and domain selections

| Pattern / ownership | Implementation and use | Variants, states, styling, dependency | Recommendation and behavior to preserve |
| --- | --- | --- | --- |
| Base Calendar / shared | [calendar](../client/src/components/ui/calendar.tsx); Booking, Reschedule, AppointmentsTab, manual blocking, Admin report/expense dates | DayPicker 8; 36px cells, 28px nav; selected/today/outside/disabled/range styles; `classNames` overrides; Portuguese locale supplied by consumers | Retain as Calendar primitive; build DatePicker composition with Field + Popover. Preserve localization, focus, date bounds and selection modes. Do not upgrade DayPicker while consolidating visuals. |
| Booking availability calendar / duplicated feature styling | [Booking:1130](../client/src/pages/Booking.tsx#L1130), [Reschedule:232](../client/src/pages/Reschedule.tsx#L232); shared `booking-calendar-*` CSS | Booking expands to grid-based full-width cells, availability dots and unavailable/past modifiers. Reschedule has smaller days and primarily public-window disabling. Beauty explicitly styles combined today+disabled states. | Share visual state classes/tokens, retain separate eligibility adapters. Booking and rescheduling cannot blindly share `disabled(date)` logic. |
| Public time-slot choice / duplicated | [Booking:1221](../client/src/pages/Booking.tsx#L1221), [Reschedule:275](../client/src/pages/Reschedule.tsx#L275) | Native buttons; available/selected/unavailable, disabled, `aria-pressed`, `data-slot-state`; different column counts and selected transforms. Booking clicking again clears; Reschedule keeps the selected value. | Extract TimeSlotChoice/Grid presentation with explicit clearable policy. Preserve buffers, booking window, selected professional, timezone and reschedule self-exclusion outside the component. |
| Admin time selection / distinct domain modes | Slot Button grid in [AppointmentBlockDialog:605](../client/src/components/admin/AppointmentBlockDialog.tsx#L605); Select in [AppointmentDetailsDialog:648](../client/src/components/admin/AppointmentDetailsDialog.tsx#L648) | Blocking supports multiple times; manual bookings require one; edit options preserve an existing off-grid time. Pending/availability states differ from public booking. | Share slot/control presentation; retain separate block, create and edit adapters. Do not remove a historical time merely because it is outside today's interval grid. |
| Availability-window time picker / shared feature component | [AvailabilityWindowTimePicker](../client/src/components/admin/AvailabilityWindowTimePicker.tsx); create/edit appointment dialogs | Modal Popover, separate hour/minute columns, min/max clamping, roving tab index and ArrowUp/ArrowDown, focus/scroll-to-selection, close on minute click | Retain and wrap as bounded TimePicker only if its behavior is needed elsewhere. A generic Select replacement would lose range and keyboard rules. |
| Weekly hours editor / duplicated feature composition | Shop hours in [Admin:5579](../client/src/pages/Admin.tsx#L5579), professional hours in [BarberLocationScheduleDialog:124](../client/src/components/admin/BarberLocationScheduleDialog.tsx#L124) | Day switches, native time inputs, add/remove periods, disabled saving, inherited/explicit schedules; multi-location dialog fetches fresh rows before editing | Extract DayScheduleRow/TimeRangeFields presentation; keep inheritance and mutation adapters separate. Empty schedule means inherit, not closed week. |
| Service/professional/location choice cards / feature with inconsistent interaction | [Booking:432](../client/src/pages/Booking.tsx#L432), [Booking:820](../client/src/pages/Booking.tsx#L820), [Home:456](../client/src/pages/Home.tsx#L456) | Service/professional choices use clickable divs; location choices use buttons; selected borders/glows, loading skeletons, responsive grids; Home location choices expose `aria-pressed` | Adopt accessible ChoiceCard or RadioCardGroup for persistent selection; action-only location transitions may remain buttons. Preserve no-preference professional, step resets, image fallback and service-first order. |
| Payment options / shared domain component | [AppointmentPaymentOptions](../client/src/components/admin/AppointmentPaymentOptions.tsx); create and completion flows | Native buttons, icons, descriptions, pressed/pending/busy/disabled; cash/card/voucher/gift | Keep domain component; reuse selectable/action-card styling. Selection can trigger a mutation, so do not impose radio “change on arrow navigation” behavior on payment actions. |

### Content, navigation, overlays, and feedback

| Pattern / ownership | Implementation and use | Variants, states, styling, dependency | Recommendation and behavior to preserve |
| --- | --- | --- | --- |
| Card/Panel / shared + duplicated wrappers | [card](../client/src/components/ui/card.tsx), 12 direct non-UI importers; many raw bordered divs in Booking/Admin/managers | 12px radius, `p-6` slots, card colors; missing card-border token; arbitrary class overrides; `.shadcn-card` activates Beauty shadow/border patches | Retain Card and add documented surface/density variants. CardTitle renders a div: support explicit heading semantics without forcing every card to be a heading. |
| Service and professional display cards / feature | [Home:372](../client/src/pages/Home.tsx#L372), [Home:412](../client/src/pages/Home.tsx#L412), Admin team/service grids | Read-only catalogue vs management actions vs selectable booking cards; different crop, density, price display and fallback policies | Share Media/Surface/Typography foundations. Keep DisplayCard, ChoiceCard and ManagementCard distinct compositions. Home rounds prices to zero decimals while Booking uses two; standardize formatting deliberately. |
| Metric cards, day summary, commercial summaries / feature with repeated layouts | `TodayOverviewPanel`, `SimpleBusinessDashboard`, `AuditLogPanel` in [Admin:419](../client/src/pages/Admin.tsx#L419); [AppointmentDaySummary](../client/src/components/admin/AppointmentDaySummary.tsx); [AppointmentCommercialSummary](../client/src/components/AppointmentCommercialSummary.tsx) | Counts, money, progress bars, status colors; EUR formatting; extras snapshot ordering; commercial summary intentionally returns null when extras are absent | Extract MetricCard/DescriptionList/Amount presentation. Keep revenue vs nominal value vs costs and appointment snapshot math outside the kit. |
| Charts / dormant feature source and shared wrapper | [DashboardChartCard:31](../client/src/components/admin/DashboardChartCard.tsx#L31) and [ui/chart](../client/src/components/ui/chart.tsx); no importer of either module found. Active Admin uses `SimpleBusinessDashboard` with HTML summaries/bars. | Recharts daily area / professional bar charts, responsive container, 280/260px plot height; hardcoded dark tooltip, gray axes, blue/green series | Treat chart styling as latent debt. If charts are restored, wrap chrome, tooltip and series colors while preserving units; otherwise evaluate removal. Do not activate ChartContainer merely to consolidate unused source. |
| Responsive appointment list / feature | [AppointmentsTab:255](../client/src/components/admin/AppointmentsTab.tsx#L255), mobile/crowded rows in [WeeklyAgenda:725](../client/src/components/admin/WeeklyAgenda.tsx#L725) | Grid rows are buttons, not HTML tables; desktop column header and mobile stacked labels; whole-row activation, focus outline, status badge | Retain as interactive RecordList with explicit list structure. Do not force it into Table or nest action buttons inside its button rows. |
| Actual table / page-local | Blacklist [Admin:5103](../client/src/pages/Admin.tsx#L5103); shared [ui/table](../client/src/components/ui/table.tsx) unused | Native table with uppercase header, row dividers and unblock action; shared Table offers overflow wrapper and selected/hover row styling | Adopt semantic Table parts, then verify mobile overflow, header associations and button names. No data-grid library needed for current scope. |
| Filters, ordering and pagination / duplicated feature controls | AppointmentsTab, WeeklyAgenda, dashboard/report filters, [RecurringExpensesManager:228](../client/src/components/admin/RecurringExpensesManager.tsx#L228), category reorder buttons | Date/professional/status filters, range pickers, status Select; categories reorder explicitly, records often sort in code | Extract FilterBar layout and reuse typed controls. No active general pagination or interactive table-sort component found; shared Pagination is dormant. Do not invent client-side paging without a data/API requirement. |
| Disclosure / mixed shared and native | Radix Collapsible in both appointment dialogs; native details in Locations, RecurringExpenses history and UserAccess extra permissions | Controlled open state with custom trigger vs browser disclosure; borders, spacing and arrows vary; shared Accordion unused | Use Disclosure presentation for one region; retain native semantics where sufficient. Accordion is justified only for grouped sections with its own keyboard rules. |
| Admin Tabs / shared primitive, feature shell | [tabs](../client/src/components/ui/tabs.tsx); only Admin imports it | Radix tab panels; 48px horizontal strip overrides 40px primitive; capability-gated tabs; sticky on small screens; hidden scrollbar | Retain; add overflow/density variants with discoverable scrolling and visible keyboard focus. Keep permission filtering in Admin. |
| Public/admin/auth layouts / duplicated | Home fixed navigation; Booking sticky header and fixed mobile action footer [1375](../client/src/pages/Booking.tsx#L1375); Admin header; setup/invite centered cards | Different container widths, title styles, breakpoint padding and safe areas; Home desktop section links hidden below md | Extract Container/PageHeader/ActionBar/AuthLayout where repetition is real. Do not force marketing, booking and dense administration into one layout. Sidebar/breadcrumb/menu primitives are not active navigation. |
| Booking stepper / page-local | [Booking:258](../client/src/pages/Booking.tsx#L258) | Four labels, current/completed/future styles, dynamic progress width, `aria-current=step`, animated transitions, 10px small labels | Retain booking-specific step composition over a small Stepper presentation. Step order and navigation validation remain in booking flow. |
| Dialog / shared, size/scrolling duplicated | [dialog:32](../client/src/components/ui/dialog.tsx#L32); 13 non-UI importers, 28 JSX content sites | Radix portal/focus/overlay; default max-w-lg; 95vw, calc widths, 85/90vh, 90dvh and full inner scrolling variants; optional visualViewport tracking | Standardize size and scroll layout while retaining mobileViewportAware behavior. Inner-scroll create dialog and whole-content-scroll edit dialog require separate supported configurations. |
| Confirm dialogs / duplicated | `ConfirmAction` in [Admin:1428](../client/src/pages/Admin.tsx#L1428) and [AppointmentDetailsDialog:1118](../client/src/components/admin/AppointmentDetailsDialog.tsx#L1118); category AlertDialog; `window.confirm` in [RecurringExpensesManager:171](../client/src/components/admin/RecurringExpensesManager.tsx#L171) | Radix AlertDialog vs native blocking confirmation; async actions often invoked with `void`; completion has multi-step payment/extras state | Extract simple ConfirmDialog with explicit pending/error/close policy. Keep appointment completion as a workflow dialog. Preserve cancellation safety and backend restrictions. |
| Popover and command search / shared | [popover](../client/src/components/ui/popover.tsx), [command](../client/src/components/ui/command.tsx); calendars, phone, bounded time picker | Portal z=50; align/offset/collision defaults; phone search has empty state and selected check. CommandDialog export is not used by features. | Retain distinct building blocks; centralize floating-surface styles and layering. Modal time popover and non-modal dropdown must not silently exchange focus behavior. |
| Toasts / shared | [toast](../client/src/components/ui/toast.tsx), [toaster](../client/src/components/ui/toaster.tsx), [use-toast](../client/src/hooks/use-toast.ts) across mutations | Radix default/destructive, swipe animation, top mobile/bottom-right desktop, one-toast limit; removal delay 1,000,000ms applies after dismiss, not visible duration | Retain and expand semantic feedback variants if needed. Label close button, preserve announcements/dismissal and avoid silently discarding useful errors behind later messages. |
| Alerts/status banners / duplicated | Inline errors and warnings in Booking, Cancellation, Setup, managers, access forms; [ui/alert](../client/src/components/ui/alert.tsx) unused | Red/orange/emerald utility palettes, inconsistent alert/status roles, inline paragraph vs framed panel | Adopt Alert/InlineMessage with tone and announcement intent. Server failures, validation help, empty results and success messages are separate states. |
| Badges/status chips / shared + duplicated | [badge](../client/src/components/ui/badge.tsx) in Extras/Costs/Users; [Admin:2785](../client/src/pages/Admin.tsx#L2785) status map; spans in Appointments, Locations, Agenda | Rounded-md shared badge vs pill 10/11/12px chips; default/secondary/destructive/outline; arbitrary status colors and missing outline token | Add semantic Badge; domain StatusBadge maps appointment/user/location states to labels and tones. Retain words/icons; color is not the sole status cue. |
| Loading/empty/result states / duplicated | [App:27](../client/src/App.tsx#L27), Home opening/services skeletons, [Booking:208](../client/src/pages/Booking.tsx#L208), BookingEmptyState, [Cancellation:35](../client/src/pages/Cancellation.tsx#L35), managers | 57 exact `animate-spin` occurrences; inline Lucide/CSS spinners; custom skeleton shapes; some `role=status`, some silent; error/empty messages vary | Introduce Spinner, Skeleton, EmptyState and ResultState. Keep geometry-specific skeleton compositions and loading-vs-refetch distinctions in features. |
| Mutation blocking overlay / shared but domain-coupled | [mutation-pending-overlay](ui-kit.md#migration-tracker), create/edit/details/completion dialogs | Delayed 180ms visibility, logo fallback, status/live announcement, z=80; callers separately guard mutations and closing | Split pure PendingOverlay from branded application wrapper. An overlay is not a keyboard interaction lock: preserve disabled controls, fieldsets, pending guards and dismissal policy. |
| Agenda / feature-specific, not a generic Table | [WeeklyAgenda](../client/src/components/admin/WeeklyAgenda.tsx) | Day/week layouts, occupancy/buffer stripes, overlap/crowded groups, resource colors, drag/drop, date strip, mobile lists, absolute geometry; 32 inline `style` sites | Retain domain renderer. Reuse controls/surfaces/status/text; keep temporal geometry and collision calculations local. Preserve a non-drag edit route and mobile alternatives. |
| Typography/icons/layout / repeated foundations | Global headings, Tailwind utility strings, [use-business-service-icon.ts](../client/src/business/use-business-service-icon.ts), Lucide imports in 44 files | Two principal font families, many size/weight overrides; icons 12–32px and larger feedback glyphs; no shared Stack/FieldRow/Container APIs | Retain fonts and Lucide; define role-based type/icon/layout conventions. Keep brand asset sizing and agenda geometry component-specific. |

### Dormant UI families: inventory, not an implementation backlog

All rows below refer to modules under [components/ui](../client/src/components/ui). Except where noted, no direct non-UI import was found. Styling is local Tailwind + `cn`; CVA is additionally used where variants are listed. These wrappers are not proven accessible in this application until exercised.

| Modules | Existing behavior and styling | Disposition |
| --- | --- | --- |
| [accordion](../client/src/components/ui/accordion.tsx), [alert](../client/src/components/ui/alert.tsx) | Radix open/closed disclosure animation; HTML role-alert with default/destructive CVA variants | Alert is a near-term adoption candidate. Accordion stays dormant unless grouped disclosure is required. |
| [aspect-ratio](../client/src/components/ui/aspect-ratio.tsx), [avatar](../client/src/components/ui/avatar.tsx) | Radix ratio; circular image/fallback with 40px default avatar | Retain on demand. Existing professional photos use domain fallback policies; do not replace them mechanically. |
| [breadcrumb](../client/src/components/ui/breadcrumb.tsx), [navigation-menu](../client/src/components/ui/navigation-menu.tsx) | HTML/Slot breadcrumb with current-page state; Radix navigation with open/content motion | Do not introduce new navigation solely because these files exist. |
| [dropdown-menu](../client/src/components/ui/dropdown-menu.tsx), [context-menu](../client/src/components/ui/context-menu.tsx), [menubar](../client/src/components/ui/menubar.tsx) | Radix action menus; submenus, disabled/highlighted, checkbox/radio items, separators and shortcut styling | Keep separate from Select/Combobox. Adopt only for real action-menu requirements; localize accessible copy. |
| [drawer](../client/src/components/ui/drawer.tsx), [sheet](../client/src/components/ui/sheet.tsx) | Vaul bottom drawer; Radix dialog-based sheet with top/right/bottom/left variants and transition durations | No active drawer requirement. Sheet is imported only by dormant Sidebar. Do not replace mobile dialogs before preserving viewport/keyboard behavior. |
| [hover-card](../client/src/components/ui/hover-card.tsx), [tooltip](../client/src/components/ui/tooltip.tsx) | Radix floating content, z=50, semantic popover colors, side animations | TooltipProvider is mounted, but no feature Tooltip instances found. Never hide essential explanations behind hover-only UI. |
| [carousel](../client/src/components/ui/carousel.tsx) | Embla, horizontal/vertical orientation, keyboard arrows, previous/next disabled states | Retain dormant; no reason to convert current service/team grids to a carousel. |
| [chart](../client/src/components/ui/chart.tsx) | Recharts context/config, generated series CSS, light/dark mappings, tooltip/legend customization | Both this wrapper and DashboardChartCard are unreferenced; evaluate only if a real chart requirement returns. |
| [form](../client/src/components/ui/form.tsx) | RHF provider/controller + Radix Label/Slot; error IDs and described-by composition | Optional adapter after library-independent Field. Do not migrate every form to RHF as part of visual consolidation. |
| [input-otp](../client/src/components/ui/input-otp.tsx), [slider](../client/src/components/ui/slider.tsx), [progress](../client/src/components/ui/progress.tsx) | OTP slots/fake caret; Radix range; Radix progress with percentage transform | Dormant. OTP's caret animation needs configuration verification before adoption. No active MFA/OTP UI was inferred from this file. |
| [pagination](../client/src/components/ui/pagination.tsx), [table](../client/src/components/ui/table.tsx) | HTML navigation/anchor pages with active state; semantic table slots, overflow and hover/selected row | Table adoption is justified for blacklist. Pagination waits for a real dataset/navigation requirement. |
| [resizable](../client/src/components/ui/resizable.tsx), [scroll-area](../client/src/components/ui/scroll-area.tsx), [separator](../client/src/components/ui/separator.tsx) | Resizable panels and handle orientation; Radix scrollbars; Radix orientation/decorative separator | Keep native scroll for agenda initially. Separator has only a dormant Sidebar importer. |
| [sidebar](../client/src/components/ui/sidebar.tsx) | 727-line context, desktop/mobile sheet, collapse modes, cookie/keyboard handling, submenu/skeleton helpers and sidebar variables | No active sidebar. Quarantine from the supported kit catalog; adopting it would add a new navigation system and token contract. |
| [skeleton](../client/src/components/ui/skeleton.tsx) | Rounded, pulsing accent surface; imported only by Sidebar | Reuse as primitive with semantic skeleton tokens; retain feature-specific placeholder geometry. |
| [toggle](../client/src/components/ui/toggle.tsx), [toggle-group](../client/src/components/ui/toggle-group.tsx) | Radix on/off and single/multiple group behavior; default/outline, default/sm/lg CVA sizing | Evaluate for SegmentedControl; do not confuse independent toggles with tab panels or immediate payment actions. |

## 4. Design Token and Styling Inventory

### Existing configuration and cascade

The primary styling sources are [index.css](../client/src/index.css) (1,027 lines), [tailwind.config.ts](../tailwind.config.ts), wrapper-level classes and feature JSX. There are **81 custom-property declarations covering 32 unique names** in index.css. Most names are repeated across three themes. There are **120 literal `hsl(...)` expressions with 89 distinct exact strings**, excluding `hsl(var(...))`; alpha differences count as distinct. This is evidence of scattered roles, not a recommendation to create 89 color tokens.

Theme-variable blocks precede `@layer base`; many later theme repair rules are unlayered and select utility strings or ARIA roles. This matters more than class order: `cn()`/tailwind-merge cannot resolve a stylesheet selector such as `.admin-shell button[class*="border-white"]` against a component variant.

### Color roles and gaps

| Role | Classic default | Beauty | Additional observations |
| --- | --- | --- | --- |
| Canvas / text | `0 0% 8%` / `45 20% 96%` | `35 38% 97%` / `25 14% 29%` | Good existing brand distinction; preserve. |
| Card and popover | `0 0% 12%` | `40 43% 99%` | Popover variables intentionally keep menus opaque. Card/popover-specific border variables in Tailwind are undefined. |
| Primary / on-primary | `43 74% 49%` / `0 0% 10%` | `348 42% 68%` / white | Beauty primary is decorative blush but also used as action fill, selection, text, and focus source. Those roles need separation. |
| Secondary / muted | `0 0% 15%` / `0 0% 20%` | `32 31% 92%` / `31 22% 90%` | Features also use many alpha-background utilities for similar panels. |
| Muted text | `0 0% 60%` | `25 10% 46%` | Admin repairs use darker helper `24 10% 38%`; no consistent cross-surface secondary-text role. |
| Accent / ring | `43 74% 55%` / `43 74% 49%` | `42 43% 67%` / same accent | Brand accent, item highlight and focus should not automatically share one value. |
| Destructive / on-destructive | `0 84% 60%` / near-white | `355 70% 58%` / white | Used separately from repeated `red-*`/`rose-*` errors; establish text/fill/subtle/border roles. |
| Feedback | No complete semantic palette | Admin-only literal green/amber/red/blue corrections | Tailwind `status.online/away/busy/offline` contains hardcoded RGB values, but these are not the actual appointment status model. |
| Branding | `--brand-gradient-from/to`, highlight, red | Blush gradient, gold highlight | `gold-*` names now style multiple brands. Keep decorative gradients separate from accessible action/selection fills. |
| Form-specific | Mostly inherited | Six `--admin-form-*` variables for text/label/help/placeholder/disabled fill/text | Promote reusable roles to Field tokens; retain true surface differences through explicit scope. |

Source references: [base/theme declarations](../client/src/index.css#L7), [Admin color repairs](../client/src/index.css#L305), [public booking repairs](../client/src/index.css#L561), [Tailwind colors](../tailwind.config.ts#L14).

**Contrast risk, calculated from declared opaque pairs:** Beauty primary `hsl(348 42% 68%)` with white is approximately **2.68:1**; Beauty destructive with white is approximately **4.03:1**. The existing darker Admin action fill `hsl(348 43% 48%)` with white is approximately **5.46:1** and selected booking fill `hsl(348 46% 35%)` approximately **8.55:1**. These calculations show that the base pair is unsafe for normal-size text; actual elements may use repaired colors, opacity, gradients or different foregrounds and need rendered verification. WCAG's normal-text target is 4.5:1 and large-text target 3:1, with exceptions including inactive controls. [W3C contrast guidance](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html).

### Frequent utility values

These are exact-token source occurrences and distinct-file counts, including dormant UI source. They illustrate migration reach; they do not count rendered elements.

| Token/value | Occurrences / files | Example and meaning |
| --- | --- | --- |
| `border-white/10` | 403 / 27 | [CommercialSummary:34](../client/src/components/AppointmentCommercialSummary.tsx#L34); cards, inputs, dialogs and rows all use this unrelated-to-role value. |
| `text-white` | 293 / 24 | [CommercialSummary:39](../client/src/components/AppointmentCommercialSummary.tsx#L39); often means ordinary body text, not literally white. |
| `text-gray-400` / `text-gray-500` / `text-gray-300` | 202 / 20; 110 / 16; 77 / 16 | [AppointmentBlockDialog](../client/src/components/admin/AppointmentBlockDialog.tsx#L266), [AppointmentsTab](../client/src/components/admin/AppointmentsTab.tsx#L238); overlapping helper, metadata, disabled and secondary roles. |
| `bg-background` / `bg-card` | 135 / 35; 134 / 24 | Already semantic; retain and clarify canvas vs field vs nested-surface use. |
| `text-primary` / `text-muted-foreground` / `text-foreground` | 127 / 25; 29 / 20; 19 / 16 | Semantic text adoption is much lower than hardcoded white/gray adoption. |
| `bg-background/50` / `/60` | 32 / 8; 29 / 6 | [AppointmentBlockDialog:292](../client/src/components/admin/AppointmentBlockDialog.tsx#L292); same conceptual inset surface uses varying transparency. |
| `bg-red-500/10` | 20 / 8 | Errors, warnings and destructive hints; distinct intents are not centrally represented. |
| `gap-2` / `gap-3` / `gap-4` | 163 / 31; 98 / 16; 69 / 19 | 8/12/16px at the normal root size; useful existing scale. |
| `space-y-2` / `p-3` / `p-4` / `p-6` | 131 / 22; 74 / 17; 76 / 21; 17 / 9 | Field gap and surface padding; responsive alternatives are additional occurrences. |
| `rounded-md` / `rounded-lg` / `rounded-xl` / `rounded-full` | 77 / 33; 91 / 18; 107 / 16; 71 / 22 | 6/9/12px and pill under current config; Beauty later overrides some controls/cards. |
| `text-xs` / `text-sm` | 274 / 27; 273 / 53 | 12/14px defaults; metadata frequently as prominent as body text. |
| `text-[10px]` / `text-[11px]` | 22 / 5; 23 / 6 | Agenda/status/stepper labels; responsive-prefixed variants are excluded from these counts. |
| `font-bold` / `font-semibold` / `font-medium` | 129 / 19; 110 / 27; 64 / 26 | 700/600/500 requests, with some requested font weights not loaded by the font import. |
| `shadow-lg` / `shadow-md` / `shadow-sm` | 15 / 12; 9 / 8; 5 / 2 | Mixed standard elevation plus many bespoke CSS shadows. |
| `h-9` / `h-10` / `h-11` / `h-12` | 19 / 13; 40 / 16; 37 / 9; 22 / 8 | 36/40/44/48px; includes icons/containers as well as controls, so not a control-only count. |

### Typography

[index.css:1](../client/src/index.css#L1) loads Playfair Display 400/600/700 plus italic 400, and DM Sans 400/500/700. Body uses `--font-body`; all h1–h6 receive display font, bold, tight tracking and initially white text. Beauty supplies a heading color correction. Tailwind maps `font-display` and `font-body` correctly, but `font-sans`, `font-serif`, and `font-mono` reference undefined variables. DM Sans 600 and Beauty's Playfair 500 are requested in styles but not explicitly loaded by this import; verify actual browser fallback/synthesis.

The main utility scale is 12, 14, 16, 18, 20, 24 and 30px with their Tailwind default line heights, expanding to marketing headings of 48/72px. Outliers include 10px, 11px, 0.8rem and hero clamps. [Beauty hero CSS](../client/src/index.css#L852) uses `clamp(2.8rem,6vw,5.9rem)`, line-height .98, tracking -.035em; mobile uses another clamp. These are legitimate display-specific values. Conversely, repeated metadata sizes/weights should become text roles rather than continuing to proliferate.

Letter spacing mixes `tracking-tight`, `wide`, `wider`, `widest`, 0.16/0.22/0.24/0.28em eyebrow values, and negative hero/title tracking. Keep a compact label/eyebrow/display vocabulary. Do not normalize editorial headlines to form typography or add a token for every line-height found.

### Spacing, dimensions, radii, borders and elevation

Tailwind's existing quarter-rem spacing ladder is broadly coherent. Recurrent gaps are 8/12/16px, form blocks 16/24px, and surfaces 12/16/24px. Public content uses max-w-md, 2xl, 3xl, 5xl and 6xl; Admin uses a full-width container. Form dialogs mix max-w-lg/xl/2xl/3xl with 95vw, 94vw and viewport-minus-gutter widths. Standardize roles, not every width.

`--radius` is 8px by default and 18px in Beauty, but Tailwind explicitly defines sm=3px, md=6px, lg=9px rather than deriving them from it. `rounded-xl` remains Tailwind's 12px; `rounded-2xl` is 16px; Beauty marketing cards are overridden to 24px and CTAs to pills. This disconnect means changing `--radius` does not centrally restyle the app.

One-pixel borders dominate; two-pixel borders/rings are selection/focus/loading cues. Dashed borders mark empty states, schedule availability/buffers and some disabled calendar states; those have different meanings. Shadows include Tailwind elevations, colored glows, inset field shadows, and 29 distinct exact `box-shadow` declaration values in global CSS (30 declarations, including `none`). The repeated inset field value appears twice. `shadow-xs` appears four times in Button/Badge but is absent from the active Tailwind 3 default shadow scale and project extensions.

**Do not tokenize these as global design decisions:** appointment `top`/`height`/column geometry, percent progress, user-assigned professional colors, uploaded photo crop dimensions, map ratios, and hero art positioning. Of 43 JSX `style` attributes, 37 are outside `ui`; 32 are in WeeklyAgenda. Most are legitimate runtime data/geometry, not styling duplication. [WeeklyAgenda buffer rendering](../client/src/components/admin/WeeklyAgenda.tsx#L135), [Booking step progress](../client/src/pages/Booking.tsx#L271), and [Home map](../client/src/pages/Home.tsx#L512) illustrate the distinction.

### Breakpoints, layers, motion and icons

| Concern | Existing inventory | Implication |
| --- | --- | --- |
| Breakpoints | Tailwind default sm=640, md=768, lg=1024, xl=1280, 2xl=1536; no custom `screens`. `min-[420px]` for narrow action rows; CSS max-width 639px and 640px; JS sidebar threshold 768. | Preserve content-driven layout switches. Align exclusive/inclusive rules at 640px where currently overlapping. CSS variables cannot directly supply normal media-query breakpoints. |
| Page layers | Home/Booking headers z=50; Admin mobile tabs z=30; booking mobile footer z=40 | These compete numerically with dialogs/floating content despite different roles. |
| Overlays | Dialog/AlertDialog/Popover/Tooltip mostly z=50; Select and Toast z=100; pending overlay z=80; edit-time Select override z=70; barber-pole decoration z=100 | Define layer roles and nested overlay behavior. Larger numbers alone do not solve stacking contexts, focus or inertness. |
| Motion | 57 exact `animate-spin`, 14 `animate-pulse`; 200/300ms common utility transitions, 700ms photo treatment, Framer transitions (e.g. 0.3s steps); Radix data-state animations; accordion 0.2s | No app `prefers-reduced-motion` or `useReducedMotion` handling found. Separate feedback presence from decorative movement. |
| Icons | 44 files import Lucide; common utility heights 16px (154), 20px (38), 14px (26), 12px (20), counting all matching uses | Keep Lucide as canonical; icon size counts also include other elements. Use 16px default controls, 20px leading/navigation, 24px feature headings; larger feedback art separately. Country flags are textual emoji. |

### Undefined or disconnected token contracts

Global definitions are absent for `--card-border`, `--popover-border`, `--primary-border`, `--secondary-border`, `--muted-border`, `--accent-border`, `--destructive-border`, `--button-outline`, `--badge-outline`, `--chart-1` through `--chart-5`, the sidebar color family, and `--font-sans/serif/mono`. Some affect live components (Card, Setup Button, Badge, Calendar/AlertDialog button styles); others only matter if dormant components are adopted.

Do not classify Radix-generated measurement properties, chart-local `--color-*`, sidebar-local width properties, or the dialog's runtime `--dialog-visual-viewport-*` properties as missing global tokens. Likewise, `hover-elevate` and `active-elevate-2` are missing class implementations, not missing color variables. [Button](../client/src/components/ui/button.tsx#L9), [Badge](../client/src/components/ui/badge.tsx#L9), [Tailwind configuration](../tailwind.config.ts) and [Dialog viewport synchronization](../client/src/components/ui/dialog.tsx#L77) make these distinctions explicit.

## 5. Duplication and Inconsistency Report

Priority reflects user impact and migration order, not an assertion that every item is a production incident. Complexity is relative: **S** isolated primitive/composition, **M** several consumers or adapters, **L** cross-surface/domain-sensitive. Risk describes migration regressions. V=visual, B=behavior/accessibility, A=architecture.

| Priority / type | Problem and affected source | Impact | Proposed consolidation | Complexity / migration risk |
| --- | --- | --- | --- | --- |
| P0 / B | Click-only service and professional choices in Booking; manual radio cards in UserAccessManager | Keyboard users cannot operate some booking selections; access cards do not implement radio arrow navigation | ChoiceCard and RadioCardGroup with explicit semantics; preserve selected IDs, order, resets and permission constraints | M / high: interaction changes on core booking and access paths |
| P0 / V+A | Base Beauty action pairs are low contrast; semantic intent overloaded; index.css translates literal utilities by route and role | New screens/portals outside repair scopes can regress without changing a token; maintainers cannot predict colors from class names | Separate decorative brand, action, selected, feedback, field and text tokens; migrate per surface with contrast checks | L / high: global cascade and portal reach |
| P0 / B | Unbound labels in Admin login/CRUD, inconsistent invalid/described-by wiring; anonymous visibility switch in Locations | Labels visible to sighted users may not name controls; errors inconsistent for assistive technology | Field/SettingRow with IDs and error/help relationships; retain native validation and feature rules | M / medium: IDs, form submission and focus need checking |
| P1 / V+A | Two Button sources, divergent sizes/rings/SVG rules and missing hooks | Setup, calendars and confirmations differ from primary app actions; wrappers propagate drift | Single CVA Button plus compatibility exports and IconButton; normalize sizes deliberately | M / high because of indirect consumers and form defaults |
| P1 / V+A | Undefined live border/outline variables, dead `--radius`, unsupported `shadow-xs` | Intended configuration silently has no effect; visual result depends on fallback CSS | Complete supported tokens, connect radius roles, replace invalid hooks; quarantine dormant contracts | S–M / medium: formerly invalid declarations may suddenly become visible |
| P1 / V+B | 36/40/44/48px Select/Input/Button controls and 28/32px row actions mix without density contract | Misalignment, inconsistent hit areas and mobile comfort | Common sm/md/lg sizes, component-specific calendar/table exceptions, documented label hit areas | M / medium: dense layouts may overflow |
| P1 / B+A | Dialog widths/scroll ownership vary; portals use route-global styling; pending closing guards vary | Keyboard, nested select, soft keyboard and scroll regressions are easy to introduce | Shared Modal layout/size contracts over existing Dialog; explicit busy policy; nested layer tests | L / high: retain visualViewport code and each workflow's save/close rules |
| P1 / B+A | Duplicated ConfirmAction and native confirm; async confirm often closes without awaiting result | Inconsistent cancellation/error recovery and mutation feedback | Controlled ConfirmDialog with awaitable action and explicit auto-close policy; adapters for old callers | M / high: do not accidentally retry or double-submit destructive actions |
| P1 / V+A | Badge vs custom spans; several status palettes; semantic colors mixed with professional identity colors | New statuses require edits in multiple views; color meaning can drift | Badge tones + domain-specific status mappings; separate identity color tokens/data | M / medium: labels/status values must remain exhaustive |
| P1 / V+B | Repeated calendar and time-slot style overrides obscure distinct eligibility and selection behavior | A visual “merge” can alter booking availability or off-grid edit behavior | Shared Calendar/DatePicker/TimeSlot presentation and separate public/create/block/edit adapters | L / high: scheduling regressions have operational impact |
| P1 / B+V | Loading/error/empty states and pending content are independently authored | Silent loaders, variable layout shift, errors mistaken for empty data | Spinner/Skeleton/EmptyState/InlineMessage; pure PendingOverlay plus brand composition | M / medium: preserve refetch states and mutation locking |
| P3 / V+A | Fixed dark chart tooltip/axes and different blue series values in dormant DashboardChartCard | Latent theme leakage if the currently unreferenced component is restored | Review/remove dormant source, or use ChartFrame/ChartTooltip and semantic series tokens if a chart requirement returns | M / medium on activation: chart units, overflow and labels need validation |
| P2 / V+B | New canonical invite uses semantic text while legacy BarberInvite still uses white/gray outside public/admin repair shells; 404 is hardcoded light/English | Authentication and error routes do not reliably participate in the brand system | Shared AuthLayout/ResultState; semantic copy/foregrounds; keep endpoints/token flows separate | M / low–medium |
| P2 / V+A | Repeated bordered cards, field rows, empty panels, metric and filter layouts embedded in large files | Changes require scattered edits and arbitrary overrides | Extract only recurring compositions; move Admin feature sections gradually after primitive stabilization | L overall / medium per isolated screen |
| P2 / B | Some navigation wraps Button in Link; Home already uses Button `asChild` with Link | Nested interactive elements risk focus/activation inconsistencies | Canonical link-button composition producing one anchor; preserve preloading handlers | S / low–medium; verify actual rendered DOM |
| P2 / V+B | Font weight import gaps, tiny metadata labels, no reduced-motion handling, inconsistent focus | Synthesized typography and uneven readability/motion experience | Loaded-weight contract, type roles, common focus treatment, reduced-motion policy | M / medium: text wrapping and layout dimensions change |
| P3 / A | Dormant primitives/integrations and unconnected Tailwind 4 plugin coexist with active system | Catalog appears more mature than actual adoption; accidental activation creates new contracts | Mark supported vs dormant; optional dependency cleanup after reachability/build validation | S–M / low only after proof of no consumers |

**Merge:** Button variants; Field wrappers; status visual treatment; common date-picker chrome; empty/loading/result surfaces; simple confirmation dialogs; filter/action layout; repeated schedule-row presentation.

**Keep separate:** Select vs searchable Combobox vs Menu vs Popover; static Card vs selectable card vs row action; Tabs vs segmented view preference; Calendar vs weekly operational agenda; public booking vs administrative availability policies; native time/date input vs bounded two-column time picker; simple confirmation vs payment/completion workflow; brand identity vs appointment status vs professional identity colors. Similar appearance is not sufficient evidence of interchangeable behavior.

## 6. Proposed Design System

### Architecture decision

Evolve the local UI foundation in place. Keep `client/src/components/ui` as the supported primitive API during migration; use direct module imports to preserve existing lazy-loading behavior. Add a clearly separated composition layer and a token directory. A separate published package or monorepo is not justified by the current single-client repository.

```mermaid
flowchart TD
  P[Primitive values: palette, scale, font families] --> S[Semantic roles: surface, text, action, feedback]
  T[Brand and color-scheme configuration] --> S
  S --> C[Component tokens: control, popup, calendar, dialog]
  C --> U[UI primitives: Button, Field, Select, Card, Dialog]
  U --> R[Reusable compositions: DatePicker, FilterBar, ResultState]
  R --> F[Feature compositions: Booking, Agenda, Access, Finance]
  D[Business rules, API state, permissions and copy] --> F
```

The arrows are dependency directions: primitives must not import business hooks, API clients, appointment schemas, router state, or permission checks. Feature compositions may depend on all lower layers. `MutationPendingOverlay` currently violates this boundary and should become a generic overlay plus an application-branded wrapper.

### Token layers and ownership

| Layer | Examples | Ownership and constraints |
| --- | --- | --- |
| Primitive | Brand palettes, neutral palette, spacing ladder, font families and available weights, radius/elevation scales | Design-system source only. Feature code does not consume raw palette names. Retain existing palette character rather than copying a new library theme. |
| Semantic | `surface.canvas`, `surface.panel`, `surface.inset`, `surface.overlay`; `text.primary/secondary/disabled/inverse`; `border.subtle/control/strong`; `action.primary.*`; `selection.*`; `feedback.success/warning/danger/info.*`; `focus.ring` | Global contract, complete for every supported theme. Each color pair has a foreground and background role. A brand color is not inherently an accessible action color. |
| Component | `control.height.sm/md/lg`, `control.radius`, `field.placeholder`, `dialog.width.*`, `calendar.day.*`, `menu.item.active`, `badge.padding`, `overlay.scrim` | Add only where behavior/geometry or real independent configuration demands it. Default to semantic values; avoid one token for every CSS property of every component. |
| UI implementation | CVA variants, Radix wrappers, native semantics, state attributes | Stable supported props; tokens decide visual values. Components own focus, layout, disabled and invalid presentation. |
| Feature composition | PublicAvailabilityCalendar, AppointmentTimeSelect, ScheduleEditor, PaymentOptions, ProfessionalCard, AccessEditor | Domain policy, formatting, data, permissions and localized copy. Can provide data-dependent CSS variables for legitimate visualization/identity. |

### Single source of truth and Tailwind integration

Use CSS custom properties as the runtime source for color roles, fonts, radii, elevations and component state values. Keep the current **space-separated HSL channels** convention while migration aliases exist, because Tailwind's `hsl(var(--token) / <alpha-value>)` mappings already depend on it. Do not mix complete `hsl(...)` functions and channels under the same token contract.

Tailwind remains the authoring tool for layout, responsive rules and variant recipes. Its configuration should map semantic names to CSS variables; it should not contain a second independent palette. CSS custom properties inherit and participate in the cascade, enabling a runtime root theme switch without regenerating utility CSS. [MDN custom-property documentation](https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Cascading_variables/Using_custom_properties).

An illustrative contract, **not implementation**, is:

```css
/* Token files own values; components consume intentions. */
/* Example Beauty action pair drawn from the existing legibility layer. */
[data-brand-theme="beauty-clean"] {
  --ds-palette-action: 348 43% 48%;
  --ds-color-action-primary: var(--ds-palette-action);
  --ds-color-on-action-primary: 0 0% 100%;
}
/* Existing utility names can remain aliases until their consumers migrate. */
/* Example: --primary: var(--ds-color-action-primary); */
```

Do **not** apply that alias globally as the first change: current `primary` also controls brand decoration, chart fills and professional/selection styling. Introduce explicit roles, migrate those consumers, then decide when the compatibility alias changes. Retain old values for untouched routes during the transition.

Keep breakpoints in one typed/static configuration consumed by Tailwind and any JS media-query helper, because normal CSS media queries cannot use inherited custom-property values. The spacing ladder can remain the existing Tailwind scale initially; document the approved subset and introduce CSS aliases only for dimensions that genuinely need runtime adjustment. This avoids an unnecessary build-time token generator and prevents two sources for the same values.

### Theme, scope and portal model

1. Preserve business-theme resolution and brand metadata precedence. UI components receive visual tokens; they do not re-resolve business identity.
2. Treat **brand** and **color scheme** as separate axes. Initially support the existing combinations: classic-gold/dark, beauty-clean/light, barber-pole/dark demo. A future `data-color-scheme` can select a complete tested palette; do not expose a Beauty-dark toggle before that palette exists.
3. Keep global theme variables on `html` so body portals inherit them. If public/admin density or surface differences are needed, use an explicit scope/provider and propagate its attributes/token values to portal content or a scoped portal container. DOM ancestry under `.admin-shell` alone cannot style portals.
4. Give tokens deterministic defaults before runtime config resolves; confirm loading/error fallbacks remain legible. Preserve the current runtime-config gating. Theme selection should not create a permanent first-paint mismatch.
5. Use semantic state selectors such as `data-state`, `aria-invalid`, `aria-selected` and supported component attributes. Replace rules that search arbitrary class substrings or globally restyle every `[role=option]`.
6. Keep native control `color-scheme`, popup contrast, forced-color presentation and focus behavior in the validation matrix. A Tailwind `dark:` class is not a substitute for a full semantic theme.

### What may be globally configured

Globally adjustable: brand palette and decorative treatment; semantic text/surfaces/actions/feedback; typography families and loaded-weight contract; approved spacing/density presets; control/card radius roles; elevation levels; focus treatment; motion preferences/durations; default control sizes; layer roles; locale-aware UI labels supplied through application composition.

Component-specific: Calendar day/cell/nav geometry, dialog size presets and scroll strategy, phone prefix width, tooltip max width, chart plot height, compact row padding, icon size relative to the component, heading role and layout-specific truncation. These can use shared scales without becoming global toggles.

Feature/data-specific: agenda pixel-per-minute and collision geometry; booking interval/buffers/timezone; price/currency validation rules; recurrence bounds; permission grants; professional identity color; photo processing and crop; location maps; hero artwork and copy. These do not belong in a theme object.

### API and override policy

- Preserve native props, refs and controlled/uncontrolled conventions where the existing wrapper supports them. Prefer explicit `variant`, `size`, `tone`, `density`, `invalid`, `loading` and `selectionMode` over arbitrary color/height props.
- Make component state visible through stable attributes and semantic markup. Add focused APIs only when supported by multiple consumers or a clear behavioral boundary.
- Keep `className` as a documented escape hatch for outer layout—width, grid placement, margins—not a parallel mechanism for altering fill, focus, border, radius or disabled styling. Review exceptional visual overrides and promote repeated ones to variants.
- A `loading` Button needs a stable accessible name, `aria-busy`, layout-preserving indicator and a defined duplicate-activation policy. For `asChild` anchors, disabled behavior must be implemented deliberately; a `disabled` attribute on an anchor does not disable navigation.
- Field owns naming/help/error relationships, not validation rules. A string error from React state must work as well as a form-library adapter. Do not generate described-by references to absent elements.
- Keep third-party implementation details behind wrappers but do not erase necessary capabilities such as Select portal placement, Calendar modifiers, Dialog focus hooks or Popover modality. Expose narrowly typed escape hatches where current workflows require them.

## 7. Proposed UI Kit Component Catalog

The following is the **supported target catalog**, not a request to implement every dormant file. P0 means first foundation tranche; P1 follows once tokens/actions are stable; P2 is feature adoption or demand-driven work.

| Component | Proposed contract | Foundation / scope | Priority |
| --- | --- | --- | --- |
| Button | `variant: primary \| secondary \| outline \| ghost \| destructive \| brand \| link`; `size: sm \| md \| lg`; `loading`, `loadingLabel`, `asChild`, native type/props/ref | Single CVA recipe; explicit loading/disabled/focus/pressed policy. Brand variant supports marketing emphasis without defining business identity. | P0 |
| IconButton | Button variant/size + required accessible `label`, icon child | Square hit area, decorative icon, optional Tooltip; no label inferred from icon shape | P0 |
| TextField / Textarea | Native input/textarea attributes; `size`, `invalid`, adornments; Field composition | Preserve date/time/file/native types; specialized wrappers below add parsing | P0 |
| Field / FieldGroup | `id`, label, help, error, required/optional; control slot; group legend | DOM-first labeling and descriptions; optional RHF adapter | P0 |
| Select | Existing Radix composition; consistent `size`, `invalid`, placeholder/empty/disabled contract | Finite single choice, portal/keyboard preserved; no business options inside | P0 |
| Checkbox / RadioGroup / Switch | Existing controlled values, disabled/invalid, labeled wrappers; mixed checkbox state | Radix; common focus and hit-area policy; distinct semantics | P0 |
| Surface / Card | `variant: panel \| inset \| raised`; `density: compact \| comfortable`; slots, explicit title element | Semantic surfaces, not clickable by default | P0 |
| Badge / InlineMessage | Badge `tone`; message `tone`, optional icon, announcement intent | Semantic feedback; StatusBadge remains a feature adapter | P0 |
| Spinner / Skeleton | Spinner label and size; Skeleton shape/width/height supplied by composition | Status region at one meaningful boundary; skeleton decoration hidden from assistive technology | P0 |
| Dialog / Modal | `size: sm \| md \| lg \| xl`; `scroll: content \| body`; heading/description; footer; viewport policy; controlled open | Retain Radix and visualViewport extension; explicit focus return and pending dismissal behavior | P1 |
| ConfirmDialog | Title/description; confirm/cancel labels; intent; pending/error; awaitable confirm; close-on-success policy | Radix AlertDialog; reusable simple workflow only | P1 |
| Popover / Tooltip / Menu | Existing primitive contracts, unified floating surface/layer tokens | Different modality and interaction semantics; Menu remains optional until adopted | P1 |
| Combobox | Selected value, options or composed items, search text, loading/empty/error, label, disabled | Popover + cmdk adapter; preserve keyboard/listbox semantics, verify focus restoration | P1 |
| DatePicker / Calendar | Date value/change, locale, min/max/disabled/modifiers, popup label; Calendar mode where needed | DayPicker 8 + Popover + Field; domain adapters calculate eligibility | P1 |
| SegmentedControl | Single controlled value, labeled options/group, disabled options | Radix-backed single-selection setting; not a replacement for panel Tabs | P1 |
| RadioCardGroup / ChoiceCard | Labelled selection group/value; card description/icon/media; disabled/selected | Keyboard-operable persistent choice; separate action-card recipe for immediate actions | P1 |
| Tabs / Disclosure | Controlled value/open, orientation/overflow as justified; labeled triggers/content | Retain Radix Tabs/Collapsible or native details for simple uncontrolled disclosure | P1 |
| Alert / EmptyState / ResultState | Tone, title, description, optional action/icon; busy/error/retry kept distinct | Reuse across route fallbacks, load failures, empty lists and outcomes | P1 |
| Toast / Toaster | Intent, title/description, optional action, dismissal label/duration policy | Retain Radix; review one-toast policy separately from visual migration | P1 |
| PendingOverlay | Active, label, delay, optional supplied visual; no branding hook | Generic presentation only; application BrandedPendingOverlay supplies assets | P1 |
| Container / Stack / Inline / FieldRow | Approved width/gap/alignment/wrap props; semantic `as` where needed | Small layout vocabulary; do not wrap every div | P1 |
| PageHeader / SectionHeader / ActionGroup / FilterBar | Title/description/actions; responsive alignment and wrapping | Reusable compositions, feature content provided by caller | P1 |
| Table / RecordList | Semantic table slots or accessible whole-row records, respectively; density/empty/loading contracts | Distinct components; paging/sort state supplied when actually required | P2 |
| MoneyField / PhoneField | Draft-string value and change/blur hooks; locale/country context; Field naming | Application-shared adapters over kit inputs; money/phone domain helpers retained | P2 |
| TimeSlotChoice / bounded TimePicker | Selected/available/busy, optional clearable; time-range constraints for bounded picker | Presentation reusable; feature adapters supply policy and options | P2 |
| MetricCard / DescriptionList; optional ChartFrame | Label/value/help; label-value pairs; optional chart title/description/legend/tooltip | Formatting passed in or application-shared; charts are demand-driven because existing chart modules are unreferenced | P2 / charts deferred |

Illustrative API usage, **not code to be introduced during this audit**:

```tsx
<Field id="service-name" label="Nome" error={errors.name} required>
  <TextField value={name} onChange={onNameChange} size="md" />
</Field>

<Button type="submit" variant="primary" loading={saving}
  loadingLabel="A guardar...">Guardar</Button>

<Dialog open={open} onOpenChange={onOpenChange}>
  <Modal size="lg" scroll="body" title="Editar marcação">
    {/* Feature-owned fields, validation, permissions and mutation state. */}
  </Modal>
</Dialog>
```

The eventual Field implementation must guarantee the ID/error bindings shown by this shorthand, either through a documented control slot/context or explicit generated props. It must not depend on consumers remembering invisible conventions.

## 8. Recommended Folder/Module Structure

Retain current import paths while introducing responsibility boundaries. This is a proposed end state, not a required mass file move.

```text
client/src/
  styles/
    tokens/
      primitives.css           # Foundational palette, font and dimensional values
      semantic.css             # Complete default role assignments
      components.css           # Only necessary component token aliases
    themes/
      classic-gold.css
      beauty-clean.css
      barber-pole.css
    base.css                   # Body, focus baseline, reduced motion, native defaults
    legacy-overrides.css       # Temporary, explicitly owned retirement list
  design-system/
    breakpoints.ts             # Static thresholds for Tailwind and JS consumers
    contracts.ts               # Supported variant/size/tone contracts where shared
  components/
    ui/                        # Owned low-level primitives; no app imports
      button.tsx
      input.tsx
      field.tsx
      select.tsx
      dialog.tsx
      ...
    patterns/                  # Domain-free multi-primitive compositions
      date-picker.tsx
      confirm-dialog.tsx
      filter-bar.tsx
      empty-state.tsx
      result-state.tsx
      ...
    application/               # Shared app adapters: branding, money, phone, status
      branded-pending-overlay.tsx
      phone-field.tsx
      money-field.tsx
      appointment-status-badge.tsx
      ...
    admin/                     # Existing feature compositions migrate in place first
  features/                    # Optional gradual extraction from large page files
    booking/
    agenda/
    catalogue/
    finance/
    access/
  pages/                       # Route composition and screen orchestration
  business/                    # Existing brand/profile/copy resolution
  lib/                         # Existing domain helpers; relocate only for a clear reason
  index.css                    # Explicit ordered entry point into style layers
docs/
  ui-kit-audit.md
  ui-kit/                      # Future component contracts and migration decisions
tests/
  e2e/                        # Existing behavior + future isolated visual/keyboard checks
```

Keep `button-custom.tsx` as a temporary compatibility export/adapter once the canonical implementation exists. Do not create a permanent second design-system directory containing duplicate primitives. Likewise, do not re-export all optional charts/carousels/drawers through a single eager barrel.

The supported catalog should be documented independently from dormant source. A small development-only component gallery can use the existing React/Vite toolchain; Storybook is an optional later decision, not a prerequisite or dependency recommendation for this task.

## 9. Existing-to-Proposed Component Mapping

| Existing implementation | Target | Adapter / preservation requirement | Eventual retirement |
| --- | --- | --- | --- |
| `button-custom` + `button`; internal `buttonVariants` | Canonical Button/IconButton | Map default→primary, gold→brand, sizes explicitly; retain old sizing through compatibility variants until each screen is verified | Second recipe, missing elevate hooks, obsolete brand utility selectors after migration |
| Direct Label/Input/help/error divs | Field + TextField/Textarea | Controlled values and error timing unchanged; IDs and native input semantics added correctly | Repeated label/helper/error classes and applicable admin-form repair selectors |
| Direct SelectTrigger class overrides | Select sizes + Field | Preserve string IDs, `all`/`none` sentinels, popup width, modal nesting and selected values | Per-screen height/fill/text/outline overrides |
| PhoneInput Popover/Command composition | Application PhoneField + kit Combobox | Preserve existing phone formatting/detection and public/admin optionality; no generic international parsing in Combobox | Only duplicated presentation; keep phone-domain helpers |
| `type=number` money fields and normalized decimal fields | MoneyField adapters | Respect cents conversion, draft values, bounds, zero/negative policies, financial snapshots | Repeated input decoration; parsing consolidation only with domain tests |
| Access role buttons, Booking click-only choices | RadioCardGroup/ChoiceCard | Access permission constraints and booking step resets remain external; immediate actions remain buttons | Handwritten radio keyboard behavior and click-only div semantics |
| Public/native/calendar popup dates | Calendar + DatePicker + domain adapters | Locale, calendar day vs timestamp distinction, bounds, disabled rules and focus | Repeated calendar visual class maps; not availability code |
| Public slots, admin block slots, edit-time Select | TimeSlotChoice plus separate adapters | Preserve deselection, multiple blocking, off-grid current time and available/disabled states | Duplicated slot visuals only |
| Bounded window picker | Retained TimePicker composition | Keep hour/minute clamping, roving focus, scroll and minute-click close | Repeated picker-specific classes if absorbed by tokens |
| Shop/professional schedule rows | TimeRangeFields/DayScheduleRow | Separate shop and location-professional save/inheritance adapters | Repeated row layout; never collapse empty=inherited semantics |
| Two ConfirmAction helpers, native confirm | ConfirmDialog | Retain trigger behavior; explicitly decide await/error/close semantics per action | Duplicate helpers and `window.confirm` after workflow tests |
| Manual/edit/details/completion dialogs | Dialog/Modal layouts + existing workflows | Busy closing guards; inner vs outer scroll; viewport tracking; nested overlays; completion payment state | Repeated size/border/background classes, then scoped portal repair CSS |
| Inline alert panels and shared unused Alert | Alert/InlineMessage | Keep announcement intent and user-facing content; separate validation from load error | Red/amber panel class strings and matching repair selectors |
| Shared Badge + custom status spans | Badge + domain StatusBadge | Preserve all status labels/meanings and non-color cues | Repeated status class maps only once semantic mapping adopted |
| Raw bordered panels and Card overrides | Surface/Card density variants | Preserve document semantics, layout and nested interactions | `.shadcn-card` theme patch after final consumers migrate |
| Appointment list grid/button rows | RecordList + AppointmentRow composition | Whole-row keyboard activation; mobile labels; no nested controls | Repeated chrome; keep appointment-specific content |
| Blacklist native table | Table parts | Preserve unblock action, empty row, headers and horizontal scroll | Local table styling after verification |
| Home/Booking/Locations custom skeletons | Skeleton primitive + feature skeleton compositions | Preserve reserved geometry, aria-busy and delay/refetch behavior | Raw repeated pulse/color classes |
| PageLoader and inline spinners | Spinner/LoadingState | Localized label and appropriate live-region boundary; avoid duplicate announcements | Repeated spinner construction |
| Branded MutationPendingOverlay in ui | PendingOverlay + BrandedPendingOverlay | Preserve delay, fallback, status announcement and caller's mutation guards | Business imports from the primitive layer |
| Cancellation StatusScreen, Reschedule outcomes, 404 | ResultState/PublicFlowLayout | Preserve distinct outcome semantics and navigation; replace developer-oriented 404 copy in a future change | Repeated full-page status layout and hardcoded gray/white palettes |
| Admin/Setup/invite centered forms | AuthLayout + Field | Retain separate canonical/legacy/bootstrap protocols and credential-clearing behavior | Duplicated auth card shell; no endpoint merge |
| Active dashboard summaries/bars; dormant chart wrappers | MetricCard/DescriptionList now; ChartFrame/ChartTooltip only if charts are adopted | Keep data loading boundaries and snapshot/financial meaning; do not add a chart dependency to an active route unnecessarily | Duplicate panel chrome; dormant hardcoded chart presentation if removed or restored through adapters |
| Home catalogue/team and Admin management cards | Feature cards over Surface/Typography/Media | Static, selective and management behaviors remain distinct; retain brand-specific photo/logo rules | Low-level visual duplication, not all card components |
| Admin tabs, filter bars, action rows | Tabs/FilterBar/ActionGroup | Capability filtering and location switching stay in feature composition | Custom layout strings where variants cover them |
| Entire WeeklyAgenda | Retained agenda renderer over kit controls | Preserve occupancy, buffers, collisions, dragged appointment eligibility and mobile list alternative | Only replaced control/surface CSS; runtime geometry remains |

## 10. Visual Consistency Rules

### Preserve the existing visual identity

There **is** meaningful consistency to preserve: Playfair display typography, DM Sans body copy, restrained neutral surfaces, gold/rose brand accents, rounded panels, Lucide icons, and distinct marketing vs operational layouts. Beauty's warm ivory/rose/gold direction and classic Barber's charcoal/gold direction should remain recognizable. The darker Beauty action and selected-state colors already introduced for legibility are a better control baseline than the decorative blush primary.

Canonical starting points are the semantic Input/Select/Radix interactions, newer Booking field error relationships, the named button-based appointment rows, opaque Select popups, location schedule label/fieldset patterns, and viewport-aware appointment dialogs. Retain these while unifying styling. Redesign click-only cards, missing token contracts, anonymous controls, ad hoc confirmation behavior and utility-substring theme repairs.

### Recommended palette and type roles

| Area | Rule |
| --- | --- |
| Surfaces | Separate canvas, panel, inset, overlay and scrim. Default forms/popups use opaque surfaces; transparency is deliberate marketing/overlay treatment. |
| Brand | Decorative blush/gold/red remains in brand roles. Primary actions use a tested high-contrast fill/on-fill pair; selection has its own fill/text/border roles. |
| Feedback | Success=green, warning=amber, danger=red/rose, information=blue with complete text/subtle/fill/border pairs per theme. Domain states map explicitly; “cancelled” is not automatically the same as a destructive button. |
| Professional identity | Preserve persisted per-professional colors independently of success/error/status. Show name or marker alongside color. Theme palettes supply defaults, not reinterpret existing stored identities. |
| Display | Playfair for marketing hero and major page headings; preserve fluid hero treatment as marketing-specific. Choose an actually loaded display weight or load the required weight deliberately. |
| Operational headings | DM Sans 600/700 for dense panel/field hierarchy; Playfair can remain at major Admin page headings. Stop globally forcing every h3–h6 into display typography. |
| Body | 16px/24px for public/form reading; 14px/20px for compact admin body. Form controls stay at least 16px text on mobile where already supported. |
| Labels and help | 14px medium labels, 12px/16px short metadata; longer helper/error text 14px/20px. Retire 10/11px essential instructions progressively. |
| Hierarchy | Proposed page titles 30–36px, section titles 20–24px, panel titles 18–20px. Marketing display is an explicit exception. Semantic h1/h2/h3 levels remain independent of visual size. |
| Numeric content | Use tabular numerals where alignment matters. Shared EUR/date formatting should preserve cents and location timezone; do not round away service-price precision incidentally. |

### Dimensions and elevation

Use the established 4px family with 2px adjustments where needed: 2, 4, 8, 12, 16, 24, 32, 48 and 64px as the preferred spacing subset. Keep 20px where existing layouts justify it; do not rewrite all valid Tailwind spacing to satisfy a rigid grid. Field label/control gap is 8px, related fields 16px, sections 24–32px, panel padding 16px compact / 24px comfortable.

Proposed target control sizes are **36px small**, **44px medium/default**, **48px large**; this builds on the already common 44px admin toolbar and 48px booking controls. A compatibility adapter preserves current 40px defaults until each consumer migrates. Marketing CTA can retain 52px. Icon hit areas follow control size; glyph size does not determine target size. Calendar compact geometry is a documented exception with explicit target/spacing checks. The 44px default is a project usability target, not a claim that WCAG AA universally requires 44px: WCAG 2.2's minimum target criterion is 24×24 CSS pixels with specified exceptions. [W3C target-size guidance](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html).

Use radius roles: control=6–8px initially, panel=12px, large modal/panel=16px, marketing Beauty card=24px, pill=9999px. Theme configuration may adjust a role, but should not make all operational controls pill-shaped merely because marketing CTAs are pills. Existing 3/6/9px recipes remain through compatibility until deliberate visual review.

Use three purposeful elevations: flat/bordered, raised panel/menu, modal. Keep focus rings separate from elevation shadows and brand glows. For Beauty, adopt the existing restrained warm shadows as candidates; dark themes need borders more than increasingly opaque black shadows. Review scrim opacity per theme instead of assuming black/80 everywhere.

### Interaction-state contract

| State | Required presentation and behavior |
| --- | --- |
| Rest | Clear label, contrast, semantic surface and border; stable dimensions |
| Hover | Predictable fill/border change for interactive elements; no information available only on hover |
| Focus-visible | Consistent two-pixel visible ring/outline with offset where suitable; no clipping inside tabs, lists or scroll containers; contrast against adjacent surfaces verified |
| Active/pressed | Brief activation feedback; persistent selection uses `aria-pressed`, radio checked state, or appropriate selected state—not an unlabelled color swap |
| Selected | Fill/border plus check/label or semantic state; keep selected-today/selected-outside/disabled combinations explicit in calendars |
| Disabled | Native disabled where supported, reason nearby when important, readable disabled text; do not simulate disabling using pointer-events alone |
| Read-only | Distinct from disabled: value can generally be focused/copied; no fake disabled appearance that hides useful data |
| Loading | Named busy/status state, stable label/width, duplicate activation blocked appropriately; long content retains context while refetching |
| Invalid | Error text plus border/icon where useful, `aria-invalid`, existing help/error descriptions connected; retain touched/submit validation timing |
| Success/warning/error | Text and icon/tone where useful; choose live-region urgency by effect, not by color; avoid multiple competing announcements |

Reduce nonessential scale/slide/lift motion when requested; preserve a static indication of busy/selected state. Standard durations can be 150ms for simple feedback, 200ms for overlays and 300ms for intentional page transitions, with reduced-motion alternatives. Do not animate agenda geometry during operations in a way that obscures the target time.

### Responsive and accessibility conventions

Keep mobile-first layouts and content-driven breakpoints. Form grids collapse before labels/controls become cramped. Toolbars wrap, action groups retain order, and dialogs stay within the visual viewport with safe-area padding. Public actions may remain sticky with enough content bottom padding; avoid obscuring focused fields. Agenda retains explicit horizontal scrolling where time/resource information requires it, plus its mobile list alternative. Do not hide all overflow merely to make an overflow test pass.

Use native semantic elements first, then the existing Radix primitives. Ensure every icon action has a name, every dialog has a title, every input has a label, and every interactive card is keyboard-operable. Preserve modal focus trapping, Escape policy and trigger focus restoration; Radix exposes the relevant hooks and portal composition. [Radix Dialog documentation](https://www.radix-ui.com/primitives/docs/components/dialog).

Review long Portuguese labels, 200% text enlargement, browser zoom/reflow, keyboard-only paths, touch use, forced colors and reduced motion. Do not infer conformance from an automated scan or from the presence of ARIA attributes alone.

## 11. Incremental Migration Strategy

### Ordered tranches and dependencies

| Phase | Work and first adopters | Dependencies | Completion/rollback boundary |
| --- | --- | --- | --- |
| 0 — Baseline and contracts | Record current public/admin/auth states in all existing themes; identify supported UI modules; document behavior contracts for booking/calendar/dialog/phone/access; create a small isolated component fixture/gallery if useful | This audit; controlled synthetic fixtures | Approved visual/behavior baselines and known defects recorded. No wholesale visual baseline replacement. |
| 1 — Token foundation | Define complete semantic roles and compatibility aliases, static breakpoint source, focus/motion/radius contracts; keep old CSS repair layer intact initially | Baselines | Existing screens remain unchanged except explicit fixes. Token contract has no unresolved supported variables. Rollback is limited to token mappings. |
| 2 — Most-used controls | Canonical Button/IconButton, Input/Textarea/Select sizing, Field/SettingRow, Checkbox/Radio/Switch, semantic Card/Badge | Token foundation | Pilot on Setup and an isolated manager form such as InternalCostsManager; then invitation screens and simple catalogue forms. Preserve adapters for existing imports. |
| 3 — Selection and feedback | RadioCardGroup/ChoiceCard, Spinner/Skeleton/InlineMessage/EmptyState/ResultState, simple ConfirmDialog | Fields/actions + explicit interaction contracts | Fix Booking keyboard selections and Access radio keyboard behavior in separately reviewed changes; migrate one confirmation workflow at a time. |
| 4 — Overlays and rich fields | Modal size/scroll variants, Popover/Combobox/DatePicker, phone and money adapters, pure pending overlay | Controls + portal token/scope model | Pilot a simple dialog, then nested category manager, then appointment create/edit/details/payment. Verify soft keyboard and all dismissal paths before deleting overrides. |
| 5 — Repeated screen compositions | FilterBar, ActionGroup, RecordList, Table blacklist, metric/summary chrome, Auth/PublicFlow layouts | Stable primitives and overlays | Migrate one Admin tab or public route per change. Preserve permission gates, active location and data loading behavior. |
| 6 — Scheduling presentation | Shared Calendar states, TimeSlot/Grid, schedule rows; replace agenda control chrome | Date/time behavioral fixtures + stable kit | Keep availability/math untouched initially; compare eligibility sets and off-grid time behavior. Separate any behavior correction from visual consolidation. |
| 7 — Cleanup and adoption guardrails | Remove zero-consumer compatibility recipes/selectors; evaluate dormant modules/dependencies; document supported catalog and contribution rules | Successful migration of every selector/import dependent | Delete in small patches with import/selector searches and theme checks. Do not leave a permanent legacy style system. |

These are dependency-ordered work packages, not a calendar estimate. P0 accessibility fixes can land early through the new primitives while broader styling migration continues. Large Admin file decomposition should follow stable boundaries; moving thousands of lines and changing their behavior/appearance in one patch makes review harder.

### CSS coexistence and removal strategy

Create an explicit inventory of legacy selectors and their remaining consumer scopes. Move the existing override CSS into a named legacy file only as a behavior-preserving operation; **moving it into a cascade layer changes precedence** and is not merely file organization. Preserve ordering while migrating.

For each screen or component subtree:

1. Record the current theme, responsive and interaction states, including known defects.
2. Replace feature-level color/size overrides with supported component variants and semantic utilities.
3. Verify portals inherit the intended theme/scope without relying on ancestor utility-string selectors.
4. Remove only the now-obsolete selectors for that migrated scope; compare against the agreed baseline in every affected theme.
5. Keep a short remaining-consumers list for each compatibility alias/selector and delete it once empty.

Candidate retirements include Admin/public/Home `.text-white`/gray/border translations, substring selectors on buttons, `.shadcn-card` theme repair, duplicated booking calendar maps, unused `.booking-phone-*` selectors after confirming their current class consumers, `gold-gradient-text`/`gold-border` names if no longer referenced, and the obsolete Button variant recipe. Some `home-*` selectors are legitimate art direction and should move to the Home composition instead of being removed.

Do not globally replace `text-white` with `text-foreground`: text on dark media, inverse buttons and overlays may legitimately be white. Similarly, replacing every `bg-primary` without inspecting its intent can change charts, markers, checked controls and branding. Do not remove a default theme variable just because a specialized route currently overrides it.

### Regression controls and adapters

- Keep old import paths and props working during each tranche, with explicit deprecation notes and a finite usage list. Avoid a global switch that changes both old and new component semantics at once.
- Preserve existing test IDs and stable role/name locators unless the change corrects accessibility; update CSS-class-based tests deliberately when selectors retire.
- Keep location/query state, booking-window rules, service duration/buffers, snapshot prices, recurrence and permission checks in their existing domain layers during visual work.
- Review default `type`, `asChild`, ref forwarding and keyboard event handling when wrapping controls. Avoid nested anchors/buttons and form nesting.
- Handle async close behavior explicitly: save success may close; save failure must retain context; pending lock and Escape behavior must match the feature's requirements. Simple presentation wrappers must not introduce duplicate mutation calls.
- Preserve route lazy imports; the currently unreferenced chart modules should not become eagerly imported as a side effect. Do not pull optional heavy integrations into the public booking bundle via a universal UI export.
- If a visual change reveals a domain bug, record it separately and give the behavioral change its own validation rather than hiding it in a style migration.

## 12. Validation and Maintenance Plan

### Existing tests to retain and extend

| Area | Existing evidence | Future migration validation |
| --- | --- | --- |
| Brand and public layout | [branding.spec.ts](../tests/e2e/branding.spec.ts), [beauty-ana-isabel-branding.spec.ts](../tests/e2e/beauty-ana-isabel-branding.spec.ts), [home-team-layout.spec.ts](../tests/e2e/home-team-layout.spec.ts), [location-maps.spec.ts](../tests/e2e/location-maps.spec.ts) | Brand assets/copy, location data, hero/team geometry, long labels and no unintended document overflow |
| Beauty colors | [beauty-admin-contrast.spec.ts](../tests/e2e/beauty-admin-contrast.spec.ts), [beauty-booking-visual-states.spec.ts](../tests/e2e/beauty-booking-visual-states.spec.ts) | All semantic foreground/background states, portals, hover/focus, selected/today/outside/disabled combinations; add uncovered auth/error screens and other themes |
| Booking behavior | [booking-smoke.spec.ts](../tests/e2e/booking-smoke.spec.ts), [business-booking-copy.spec.ts](../tests/e2e/business-booking-copy.spec.ts), [public-booking-window.spec.ts](../tests/e2e/public-booking-window.spec.ts), [booking-slot-interval.spec.ts](../tests/e2e/booking-slot-interval.spec.ts) | Service-first/professional-first flows, no-preference selection, clearing/reselection, allowed dates/time slots, focus progression and keyboard-only completion |
| Appointment edits and details | [appointment-time-selector.spec.ts](../tests/e2e/appointment-time-selector.spec.ts), [manual-outside-hours.spec.ts](../tests/e2e/manual-outside-hours.spec.ts), [manual-booking-extras.spec.ts](../tests/e2e/manual-booking-extras.spec.ts), [beauty-service-buffers.spec.ts](../tests/e2e/beauty-service-buffers.spec.ts) | Off-grid current time, configured grid, nested menus, buffers, windows, completion/payment, duplicate-submit prevention and error recovery |
| Finance and recurrence | [beauty-financial-clarity.spec.ts](../tests/e2e/beauty-financial-clarity.spec.ts), [beauty-recurring-expenses.spec.ts](../tests/e2e/beauty-recurring-expenses.spec.ts) | Prices/cents, value received vs nominal totals, costs, recurring-series history and destructive confirmation policies |
| Identity/access | [auth-user-access-ui.spec.ts](../tests/e2e/auth-user-access-ui.spec.ts), [auth-capability-ui.spec.ts](../tests/e2e/auth-capability-ui.spec.ts), [auth-bootstrap-ui.spec.ts](../tests/e2e/auth-bootstrap-ui.spec.ts), [auth-user-invite-ui.spec.ts](../tests/e2e/auth-user-invite-ui.spec.ts) | Last-administrator/self-protection, grant ceilings, scope changes, legacy/canonical separation, form labels and radio keyboard behavior |
| Loading and data isolation | [admin-loading.spec.ts](../tests/e2e/admin-loading.spec.ts), [home-data-loading.spec.ts](../tests/e2e/home-data-loading.spec.ts), [home-services-loading.spec.ts](../tests/e2e/home-services-loading.spec.ts), [canonical-multi-location.spec.ts](../tests/e2e/canonical-multi-location.spec.ts) | Initial loading vs background refresh, empty vs failure, layout reservation, correct location after switching, stale form prevention |
| Domain utility contracts | Unit tests for [availability](../tests/unit/availability.test.ts), [money input](../tests/unit/money-input.test.ts), [time options](../tests/unit/appointment-time-options.test.ts), [phone numbers](../tests/unit/international-phone-numbers.test.ts), [availability windows](../tests/unit/appointment-availability-windows.test.ts) | Run when adapters touch these contracts; avoid new tests that merely repeat class strings |

The existing Beauty tests inspect computed colors, selected controls, focus and overflow, and save screenshots. No `toHaveScreenshot` baseline assertions or axe integration were found in the inspected test tree/package manifest. A saved screenshot is evidence for review, not an automated visual regression assertion. Existing contrast helpers inspect selected foreground/background pairs and some sample elements; they do not prove contrast over every transparent/gradient/composited surface or all states.

### Validation matrix for each migrated component/screen

- **Themes:** Beauty light, classic-gold dark, demo barber-pole dark; only add other color-scheme combinations when supported and tested.
- **Widths:** representative 390px mobile and 1280/1440px desktop, plus 320px narrow, 640/768/1024px boundaries where relevant, and 420px action-row behavior. Check real touch/soft-keyboard behavior for long forms, not only resized desktop screenshots.
- **State fixtures:** populated, long content, empty, load error/retry, initial loading, background refresh, disabled, read-only, invalid, pending mutation, mutation failure/success, selected and unselected. Freeze dates/animations where appropriate for reproducible comparisons.
- **Keyboard:** Tab/Shift+Tab order; Enter/Space activation; radio/listbox/calendar arrows; Escape; nested overlay focus restoration; no focus hidden under sticky bars; accessible alternative to drag-and-drop.
- **Semantics:** control labels, heading hierarchy, dialog titles/descriptions, live-region behavior, selected/expanded/checked states, stable accessible names while loading, table/list structure. Manually sample a screen reader on high-risk flows.
- **Visuals:** token pairs including hover/focus/selected, contrast after actual compositing, hit targets, truncation/wrapping, no clipped focus rings, no unintentional document overflow, reduced motion and forced colors.
- **Behavior:** compare selected values and available-option sets before/after; test pending guards, error recovery, location switches and permission-dependent visibility. Preserve API payloads for presentation-only migrations.

Use isolated synthetic fixtures. [playwright.config.ts](../playwright.config.ts) already starts a separate memory-storage server and disables normal external messaging integrations; specialized configurations cover Beauty, multi-location and production-runtime cases. Confirm the selected configuration explicitly activates the intended brand/auth/storage mode—Beauty-only tests can skip under the wrong vertical. Do not run the audit or future migration tests against an arbitrary existing development database. Tests requiring Postgres should use disposable data/stores appropriate to their suite.

For future code changes, run `npm run check` and the relevant build/test checks in addition to focused UI validation. For this documentation-only audit, validation is limited to source/reference/count review and confirming that the only new task artifact is this document.

### Definition of done for a migrated pattern

A pattern is migrated when it uses supported semantic tokens and variants, its accessible naming/state contract is explicit, its consumers preserve their required behavior, affected themes and responsive states have been reviewed, and its obsolete duplicate recipe/selectors have a removal path. Passing a screenshot alone does not satisfy this definition.

Maintain a small supported-component catalog with examples of states, dependencies and allowed overrides. Require new shared variants to identify a real consumer or repeated need. Record exceptions such as agenda geometry and marketing art direction. Add lightweight checks for new unresolved supported tokens, new imports from deprecated Button paths, missing names on IconButton, and new unapproved literal palette usage; allow documented media/identity/chart-data exceptions. Avoid banning every arbitrary value or forcing every feature into a generic component.

The architecture can support future dark mode and configurable brands with the present stack. Its success depends on completing the semantic contract and adopting it consistently, rather than expanding the number of wrappers in `components/ui`.

## Appendix A. Complete UI Module Usage Ledger

The counts below are direct import declarations from non-UI `client/src` files. They are not rendered-instance counts. UI-to-UI imports are listed separately so that, for example, Calendar and AlertDialog dependencies on Button are not mistaken for unused code. `toast` includes a type import from the toast hook; `tooltip` is imported by App for its provider. A zero here is not permission to remove a module or its dependency without a fresh reachability check.

| UI implementation | Direct non-UI importers | UI-internal importers |
| --- | --- | --- |
| [accordion](../client/src/components/ui/accordion.tsx) | 0: none | none |
| [alert-dialog](../client/src/components/ui/alert-dialog.tsx) | 3: [AppointmentDetailsDialog](../client/src/components/admin/AppointmentDetailsDialog.tsx#L16), [ServiceCategoriesManager](../client/src/components/admin/ServiceCategoriesManager.tsx#L7), [Admin](../client/src/pages/Admin.tsx#L19) | none |
| [alert](../client/src/components/ui/alert.tsx) | 0: none | none |
| [aspect-ratio](../client/src/components/ui/aspect-ratio.tsx) | 0: none | none |
| [avatar](../client/src/components/ui/avatar.tsx) | 0: none | none |
| [badge](../client/src/components/ui/badge.tsx) | 3: [ExtrasManager](../client/src/components/admin/ExtrasManager.tsx#L4), [InternalCostsManager](../client/src/components/admin/InternalCostsManager.tsx#L4), [UserAccessManager](../client/src/components/admin/UserAccessManager.tsx#L32) | none |
| [breadcrumb](../client/src/components/ui/breadcrumb.tsx) | 0: none | none |
| [button-custom](ui-kit.md#migration-tracker) | 21: [AppointmentBlockDialog](../client/src/components/admin/AppointmentBlockDialog.tsx#L15), [AppointmentDetailsDialog](../client/src/components/admin/AppointmentDetailsDialog.tsx#L14), [AppointmentsTab](../client/src/components/admin/AppointmentsTab.tsx#L5), [AssociateBarberDialog](../client/src/components/admin/AssociateBarberDialog.tsx#L5), [AssociateServiceDialog](../client/src/components/admin/AssociateServiceDialog.tsx#L5), [AvailabilityWindowTimePicker](../client/src/components/admin/AvailabilityWindowTimePicker.tsx#L3), [BarberLocationScheduleDialog](../client/src/components/admin/BarberLocationScheduleDialog.tsx#L9), [ExtrasManager](../client/src/components/admin/ExtrasManager.tsx#L5), [InternalCostsManager](../client/src/components/admin/InternalCostsManager.tsx#L5), [LocationsTab](../client/src/components/admin/LocationsTab.tsx#L8), [RecurringExpensesManager](../client/src/components/admin/RecurringExpensesManager.tsx#L5), [ServiceCategoriesManager](../client/src/components/admin/ServiceCategoriesManager.tsx#L4), [UserAccessManager](../client/src/components/admin/UserAccessManager.tsx#L33), [WeeklyAgenda](../client/src/components/admin/WeeklyAgenda.tsx#L5), [Admin](../client/src/pages/Admin.tsx#L14), [BarberInvite](../client/src/pages/BarberInvite.tsx#L5), [Booking](../client/src/pages/Booking.tsx#L6), [Cancellation](../client/src/pages/Cancellation.tsx#L4), [Home](../client/src/pages/Home.tsx#L5), [Reschedule](../client/src/pages/Reschedule.tsx#L7), [UserInvite](../client/src/pages/UserInvite.tsx#L4) | none |
| [button](../client/src/components/ui/button.tsx) | 1: [Setup](../client/src/pages/Setup.tsx#L4) | [alert-dialog](../client/src/components/ui/alert-dialog.tsx#L5), [calendar](../client/src/components/ui/calendar.tsx#L6), [carousel](../client/src/components/ui/carousel.tsx#L8), [pagination](../client/src/components/ui/pagination.tsx#L5), [sidebar](../client/src/components/ui/sidebar.tsx#L10) |
| [calendar](../client/src/components/ui/calendar.tsx) | 5: [AppointmentBlockDialog](../client/src/components/admin/AppointmentBlockDialog.tsx#L16), [AppointmentsTab](../client/src/components/admin/AppointmentsTab.tsx#L7), [Admin](../client/src/pages/Admin.tsx#L38), [Booking](../client/src/pages/Booking.tsx#L11), [Reschedule](../client/src/pages/Reschedule.tsx#L8) | none |
| [card](../client/src/components/ui/card.tsx) | 12: [DashboardChartCard](../client/src/components/admin/DashboardChartCard.tsx#L2), [ExtrasManager](../client/src/components/admin/ExtrasManager.tsx#L6), [InternalCostsManager](../client/src/components/admin/InternalCostsManager.tsx#L6), [LocationsTab](../client/src/components/admin/LocationsTab.tsx#L9), [RecurringExpensesManager](../client/src/components/admin/RecurringExpensesManager.tsx#L6), [UserAccessManager](../client/src/components/admin/UserAccessManager.tsx#L34), [WeeklyAgenda](../client/src/components/admin/WeeklyAgenda.tsx#L6), [Admin](../client/src/pages/Admin.tsx#L41), [BarberInvite](../client/src/pages/BarberInvite.tsx#L6), [Setup](../client/src/pages/Setup.tsx#L5), [UserInvite](../client/src/pages/UserInvite.tsx#L5), [not-found](../client/src/pages/not-found.tsx#L1) | none |
| [carousel](../client/src/components/ui/carousel.tsx) | 0: none | none |
| [chart](../client/src/components/ui/chart.tsx) | 0: none | none |
| [checkbox](../client/src/components/ui/checkbox.tsx) | 4: [AppointmentBlockDialog](../client/src/components/admin/AppointmentBlockDialog.tsx#L17), [AppointmentDetailsDialog](../client/src/components/admin/AppointmentDetailsDialog.tsx#L28), [UserAccessManager](../client/src/components/admin/UserAccessManager.tsx#L35), [Admin](../client/src/pages/Admin.tsx#L36) | none |
| [collapsible](../client/src/components/ui/collapsible.tsx) | 2: [AppointmentBlockDialog](../client/src/components/admin/AppointmentBlockDialog.tsx#L18), [AppointmentDetailsDialog](../client/src/components/admin/AppointmentDetailsDialog.tsx#L29) | none |
| [command](../client/src/components/ui/command.tsx) | 1: [InternationalPhoneInput](../client/src/components/InternationalPhoneInput.tsx#L3) | none |
| [context-menu](../client/src/components/ui/context-menu.tsx) | 0: none | none |
| [dialog](../client/src/components/ui/dialog.tsx) | 13: [AppointmentBlockDialog](../client/src/components/admin/AppointmentBlockDialog.tsx#L19), [AppointmentDetailsDialog](../client/src/components/admin/AppointmentDetailsDialog.tsx#L15), [AssociateBarberDialog](../client/src/components/admin/AssociateBarberDialog.tsx#L6), [AssociateServiceDialog](../client/src/components/admin/AssociateServiceDialog.tsx#L6), [BarberLocationScheduleDialog](../client/src/components/admin/BarberLocationScheduleDialog.tsx#L10), [ExtrasManager](../client/src/components/admin/ExtrasManager.tsx#L7), [InternalCostsManager](../client/src/components/admin/InternalCostsManager.tsx#L7), [LocationsTab](../client/src/components/admin/LocationsTab.tsx#L10), [RecurringExpensesManager](../client/src/components/admin/RecurringExpensesManager.tsx#L7), [ServiceCategoriesManager](../client/src/components/admin/ServiceCategoriesManager.tsx#L18), [UserAccessManager](../client/src/components/admin/UserAccessManager.tsx#L36), [WeeklyAgenda](../client/src/components/admin/WeeklyAgenda.tsx#L8), [Admin](../client/src/pages/Admin.tsx#L18) | [command](../client/src/components/ui/command.tsx#L7) |
| [drawer](../client/src/components/ui/drawer.tsx) | 0: none | none |
| [dropdown-menu](../client/src/components/ui/dropdown-menu.tsx) | 0: none | none |
| [form](../client/src/components/ui/form.tsx) | 0: none | none |
| [hover-card](../client/src/components/ui/hover-card.tsx) | 0: none | none |
| [input-otp](../client/src/components/ui/input-otp.tsx) | 0: none | none |
| [input](../client/src/components/ui/input.tsx) | 16: [InternationalPhoneInput](../client/src/components/InternationalPhoneInput.tsx#L11), [AppointmentBlockDialog](../client/src/components/admin/AppointmentBlockDialog.tsx#L20), [AppointmentDetailsDialog](../client/src/components/admin/AppointmentDetailsDialog.tsx#L27), [AssociateServiceDialog](../client/src/components/admin/AssociateServiceDialog.tsx#L7), [BarberLocationScheduleDialog](../client/src/components/admin/BarberLocationScheduleDialog.tsx#L11), [ExtrasManager](../client/src/components/admin/ExtrasManager.tsx#L15), [InternalCostsManager](../client/src/components/admin/InternalCostsManager.tsx#L8), [LocationsTab](../client/src/components/admin/LocationsTab.tsx#L11), [RecurringExpensesManager](../client/src/components/admin/RecurringExpensesManager.tsx#L8), [ServiceCategoriesManager](../client/src/components/admin/ServiceCategoriesManager.tsx#L5), [UserAccessManager](../client/src/components/admin/UserAccessManager.tsx#L44), [Admin](../client/src/pages/Admin.tsx#L30), [BarberInvite](../client/src/pages/BarberInvite.tsx#L7), [Booking](../client/src/pages/Booking.tsx#L14), [Setup](../client/src/pages/Setup.tsx#L6), [UserInvite](../client/src/pages/UserInvite.tsx#L6) | [sidebar](../client/src/components/ui/sidebar.tsx#L11) |
| [label](../client/src/components/ui/label.tsx) | 13: [AppointmentBlockDialog](../client/src/components/admin/AppointmentBlockDialog.tsx#L21), [AppointmentDetailsDialog](../client/src/components/admin/AppointmentDetailsDialog.tsx#L30), [AssociateServiceDialog](../client/src/components/admin/AssociateServiceDialog.tsx#L8), [ExtrasManager](../client/src/components/admin/ExtrasManager.tsx#L17), [InternalCostsManager](../client/src/components/admin/InternalCostsManager.tsx#L9), [LocationsTab](../client/src/components/admin/LocationsTab.tsx#L12), [RecurringExpensesManager](../client/src/components/admin/RecurringExpensesManager.tsx#L9), [UserAccessManager](../client/src/components/admin/UserAccessManager.tsx#L45), [Admin](../client/src/pages/Admin.tsx#L31), [BarberInvite](../client/src/pages/BarberInvite.tsx#L8), [Booking](../client/src/pages/Booking.tsx#L15), [Setup](../client/src/pages/Setup.tsx#L7), [UserInvite](../client/src/pages/UserInvite.tsx#L7) | [form](../client/src/components/ui/form.tsx#L16) |
| [menubar](../client/src/components/ui/menubar.tsx) | 0: none | none |
| [mutation-pending-overlay](ui-kit.md#migration-tracker) | 2: [AppointmentBlockDialog](../client/src/components/admin/AppointmentBlockDialog.tsx#L14), [AppointmentDetailsDialog](../client/src/components/admin/AppointmentDetailsDialog.tsx#L62) | none |
| [navigation-menu](../client/src/components/ui/navigation-menu.tsx) | 0: none | none |
| [pagination](../client/src/components/ui/pagination.tsx) | 0: none | none |
| [popover](../client/src/components/ui/popover.tsx) | 5: [InternationalPhoneInput](../client/src/components/InternationalPhoneInput.tsx#L12), [AppointmentBlockDialog](../client/src/components/admin/AppointmentBlockDialog.tsx#L23), [AppointmentsTab](../client/src/components/admin/AppointmentsTab.tsx#L8), [AvailabilityWindowTimePicker](../client/src/components/admin/AvailabilityWindowTimePicker.tsx#L4), [Admin](../client/src/pages/Admin.tsx#L39) | none |
| [progress](../client/src/components/ui/progress.tsx) | 0: none | none |
| [radio-group](../client/src/components/ui/radio-group.tsx) | 1: [ExtrasManager](../client/src/components/admin/ExtrasManager.tsx#L18) | none |
| [resizable](../client/src/components/ui/resizable.tsx) | 0: none | none |
| [scroll-area](../client/src/components/ui/scroll-area.tsx) | 0: none | none |
| [select](../client/src/components/ui/select.tsx) | 10: [AppointmentBlockDialog](../client/src/components/admin/AppointmentBlockDialog.tsx#L24), [AppointmentDetailsDialog](../client/src/components/admin/AppointmentDetailsDialog.tsx#L32), [AppointmentsTab](../client/src/components/admin/AppointmentsTab.tsx#L6), [AssociateBarberDialog](../client/src/components/admin/AssociateBarberDialog.tsx#L7), [AssociateServiceDialog](../client/src/components/admin/AssociateServiceDialog.tsx#L9), [ExtrasManager](../client/src/components/admin/ExtrasManager.tsx#L19), [RecurringExpensesManager](../client/src/components/admin/RecurringExpensesManager.tsx#L10), [UserAccessManager](../client/src/components/admin/UserAccessManager.tsx#L46), [WeeklyAgenda](../client/src/components/admin/WeeklyAgenda.tsx#L7), [Admin](../client/src/pages/Admin.tsx#L34) | none |
| [separator](../client/src/components/ui/separator.tsx) | 0: none | [sidebar](../client/src/components/ui/sidebar.tsx#L12) |
| [sheet](../client/src/components/ui/sheet.tsx) | 0: none | [sidebar](../client/src/components/ui/sidebar.tsx#L13) |
| [sidebar](../client/src/components/ui/sidebar.tsx) | 0: none | none |
| [skeleton](../client/src/components/ui/skeleton.tsx) | 0: none | [sidebar](../client/src/components/ui/sidebar.tsx#L20) |
| [slider](../client/src/components/ui/slider.tsx) | 0: none | none |
| [switch](../client/src/components/ui/switch.tsx) | 8: [AppointmentBlockDialog](../client/src/components/admin/AppointmentBlockDialog.tsx#L25), [AppointmentDetailsDialog](../client/src/components/admin/AppointmentDetailsDialog.tsx#L33), [BarberLocationScheduleDialog](../client/src/components/admin/BarberLocationScheduleDialog.tsx#L12), [ExtrasManager](../client/src/components/admin/ExtrasManager.tsx#L20), [InternalCostsManager](../client/src/components/admin/InternalCostsManager.tsx#L10), [LocationsTab](../client/src/components/admin/LocationsTab.tsx#L13), [ServiceCategoriesManager](../client/src/components/admin/ServiceCategoriesManager.tsx#L6), [Admin](../client/src/pages/Admin.tsx#L35) | none |
| [table](../client/src/components/ui/table.tsx) | 0: none | none |
| [tabs](../client/src/components/ui/tabs.tsx) | 1: [Admin](../client/src/pages/Admin.tsx#L42) | none |
| [textarea](../client/src/components/ui/textarea.tsx) | 5: [AppointmentDetailsDialog](../client/src/components/admin/AppointmentDetailsDialog.tsx#L31), [ExtrasManager](../client/src/components/admin/ExtrasManager.tsx#L16), [InternalCostsManager](../client/src/components/admin/InternalCostsManager.tsx#L11), [RecurringExpensesManager](../client/src/components/admin/RecurringExpensesManager.tsx#L11), [Admin](../client/src/pages/Admin.tsx#L33) | none |
| [toast](../client/src/components/ui/toast.tsx) | 1: [use-toast](../client/src/hooks/use-toast.ts#L3) | [toaster](../client/src/components/ui/toaster.tsx#L2) |
| [toaster](../client/src/components/ui/toaster.tsx) | 1: [App](../client/src/App.tsx#L5) | none |
| [toggle-group](../client/src/components/ui/toggle-group.tsx) | 0: none | none |
| [toggle](../client/src/components/ui/toggle.tsx) | 0: none | [toggle-group](../client/src/components/ui/toggle-group.tsx#L8) |
| [tooltip](../client/src/components/ui/tooltip.tsx) | 1: [App](../client/src/App.tsx#L6) | [sidebar](../client/src/components/ui/sidebar.tsx#L21) |

## Appendix B. Audit Recheck Notes

Useful source-only rechecks from the repository root:

```bash
rg --files client/src -g '*.tsx' -g '*.ts'
rg -n 'components/ui/' client/src
rg -n 'className=|style=|aria-|data-slot-state' client/src/pages client/src/components
rg -n -- '--[a-zA-Z-]+:|@media|box-shadow|font-|z-index' client/src/index.css
rg -n 'hover-elevate|active-elevate|shadow-xs|next-themes|react-icons' client/src tailwind.config.ts
rg -n 'toHaveScreenshot|screenshot|contrast|overflow' tests/e2e
```

For exact reproduction of the occurrence tables, parse the TypeScript/TSX source with the repository TypeScript version, visit string literals and template text fragments, split their text on whitespace, and group exact utility strings by token and file. Count JSX `style` attributes independently. This intentionally counts both sides of conditional variants and includes dormant modules; it does not attempt to infer the rendered DOM. Exclude node_modules, build output, assets and test source from those frontend utility counts. Count global CSS HSL expressions separately and exclude expressions containing `var`.

Source-line anchors refer to the audit baseline and may move during migration. Re-run usage and selector checks before deleting anything.
