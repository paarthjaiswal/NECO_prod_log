<!-- PORTFOLIO:META:START
{
  "order": 1,
  "title": "NECO AMD Production & Downtime Tracker",
  "subtitle": "Shop-floor OEE, downtime & shift matrix",
  "timeframe": "Nov 2026",
  "span": "1x1",
  "previewType": "iframe",
  "skills": [
    "Next.js App Router",
    "TypeScript",
    "Supabase PostgreSQL",
    "Tailwind CSS v4",
    "ExcelJS / XLSX Reporting",
    "OEE Analytics Modeling"
  ],
  "techStack": [
    "Next.js 15",
    "React 19",
    "TypeScript",
    "Supabase PostgreSQL",
    "Tailwind CSS v4",
    "xlsx-js-style"
  ],
  "problem": "Manual paper shop-floor logs across multi-machine machining lines delay OEE visibility, double-count planned minutes during mid-shift job splits, and lack real-time downtime validation.",
  "outcome": "Built a full-stack shift production platform combining a keyboard-driven daily matrix, a touch-friendly machine kiosk cockpit, split-aware OEE analytics, IST grace-window locking, and styled multi-sheet Excel exports backed by Supabase PostgreSQL.",
  "impactMetric": "10 Supabase tables & 7-category OEE engine",
  "roleFit": "Full-Stack Engineer",
  "architectureFlow": [
    "Shop-Floor Sheet & Kiosk UI",
    "Next.js Server Actions",
    "Supabase PostgreSQL & RPCs",
    "OEE Engine & XLSX Export"
  ],
  "benchmarks": [
    { "label": "Browser Target", "value": "Chrome >= 109 / Firefox >= 115" },
    { "label": "Shift Window", "value": "IST Grace Lock (30m)" },
    { "label": "Data Model", "value": "10 Tables + 2 RPCs" }
  ],
  "schemaSnippet": "export interface MachineShiftRow {\n  id: string;\n  date: string;\n  shift: ShiftType;\n  line: string;\n  runNo?: number;\n  isMergedDt?: boolean;\n  machineId: string;\n  operatorName: string;\n  cycleTime: number;\n  totalWorkingMinutes: number;\n  stdOutput: number;\n  actualOutput: number;\n  breakdown: BreakdownMinutes;\n}"
}
PORTFOLIO:META:END -->

# NECO AMD — Shop-Floor Production & Downtime Tracker

> Full-stack shift logging, machine-level OEE & productivity analytics, and multi-sheet Excel reporting engineered for automotive machining lines.

![Next.js](https://img.shields.io/badge/Next.js-15.5-black?logo=next.js)
![React](https://img.shields.io/badge/React-19.1-149eca?logo=react)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178c6?logo=typescript)
![Supabase](https://img.shields.io/badge/Supabase-PostgreSQL-3ecf8e?logo=supabase)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-v4-06b6d4?logo=tailwindcss)

---

## About the Project

**NECO AMD Production & Downtime Tracker** (`neco-prod-next`) is a shop-floor operations web application built for an Automotive & Machining Division. It replaces paper shift logs with synchronized digital entry across CNC/VMC/SPM production lines (`Shift A`, `Shift B`, and `Shift C` in `Asia/Kolkata`), enforces shift time-balance accounting, tracks authoritative Pre-QC finished production per item, attaches shift/line incharges per `(log_date, shift, line)`, and turns raw run records into multi-angle OEE analytics and formatted Excel reports.

Two workflows are built around real factory users:
- **Supervisors & Operators (`/`)**: Open-book shop-floor access to log full-line spreadsheets (**Daily Shift Sheet**), step machine-by-machine through a compact touch/PC **Machines (`OperatorKiosk`)** cockpit, record **Shift Production (Pre-QC)**, and explore **Analytics**.
- **Unit Head (`/unit-head`)**: Elevated Supabase-authenticated administrator mode enabling locked/historical shift overrides, master data renames/deletions, and shift-lock bypasses.

---

## The Problem & Why I Built It

Machining floors track dozens of machines per line across three shifts, often running on legacy Windows shop-floor PCs (targeting `Chrome >= 109` / `Firefox >= 115`) with tight memory budgets:

1. **Paper Log Reconciliation Bottlenecks**: Computing standard targets, 7-category downtime totals, and OEE manually at shift end led to arithmetic mismatches and delayed visibility for plant leadership.
2. **Mid-Shift Job Splits Double-Counting Planned Minutes**: When a single machine runs two or three items/operations in one shift (`run_no > 1`), naive aggregation counts the shift duration (`465m` or `375m`) multiple times and corrupts machine Availability and OEE.
3. **Pre-QC Finished Goods vs. Machine Operation Output**: An item passes through multiple sequential machine operations, so summing operation counts inflates actual finished production. Authoritative shift finished counts needed a dedicated `shift_item_production` ledger separate from per-machine OEE.
4. **Legacy Browser Color Compatibility**: Tailwind CSS v4 emits modern `oklch` and `color-mix` color functions that fail to render on older Chrome builds (`< 111`) running on older factory PCs, requiring build-time PostCSS sRGB/RGBA fallbacks.

---

## Key Features

- **Dual Synchronized Data-Entry Modes**:
  - **Daily Shift Sheet (`DailyShiftSheet.tsx`)**: Color-coded, keyboard-navigable (`Arrow` / `Enter` / `Tab`) spreadsheet matrix with section bands (`Job & Cycle Setup`, `OT`, `Production & Output`, `7-Category Breakdown`, `Remarks/Efficiency`), Quick BD toolbar, localStorage draft recovery, and Pre-QC production table.
  - **Machines Page (`OperatorKiosk.tsx`)**: High-density machine status grid (`Active` / `Pending` / `Setup Incomplete` / `Mismatch`), single-machine cockpit, non-blocking **Missing Job & Cycle Setup Info** modal before saving, `Save & Next` navigation, and a final **Shift Production (Pre-QC)** step (`ShiftProductionSection.tsx`).
- **Split-Run Accounting & ±2 Minute Time Balance Buffer**:
  - Supports **Combined DT (Merged Shift Downtime)** and **Separate DT** per split machine run (`lib/splitAllocation.ts`), proportionally allocating planned working minutes and overtime without double-counting.
  - Built-in ±2.0 minute residual buffer (`lib/timeBuffer.ts`) automatically adjusts small rounding differences into the last edited downtime category on save so shifts balance cleanly to `0m`.
- **Shift / Line Incharge Tracking**:
  - Dedicated directory (`public.shift_incharges`) and per `(log_date, shift, line)` ledger (`public.shift_line_incharges`) synced live across `DailyShiftSheet`, `OperatorKiosk`, read-only shift previews, analytics facet filters, and Excel headers via `ShiftInchargeBar.tsx`.
- **Single-Source-of-Truth OEE & 7-Category Downtime Engine (`services/analyticsEngine.ts`)**:
  - **Availability %**: `(Planned - Total BD) / Planned × 100` (Sky Blue)
  - **Productivity %**: `(Actual × Cycle Time) / (Planned - Break Down - Power) × 100` (Violet)
  - **Quality %**: `100%` Pre-QC assumed (Teal)
  - **OEE %**: `Availability × Productivity × Quality`
  - **7 Standardized Breakdown Categories**: `NO/DISC`, `CHANGE`, `POWER`, `OPERATOR`, `BREAK DOWN`, `FIX/PROG`, `MISC.` with unified Tailwind & Excel tokens (`lib/metricColors.ts`, `services/downtimePalette.ts`).
- **Multi-Tab Analytics & Styled Excel Exports**:
  - Interactive views (`AnalyticsPreview.tsx`, `MachineAnalyticsView.tsx`, `ShiftSheetReadOnlyContent.tsx`): **By Product** (Category, Operation Combined, Line & Machine), **By Line**, **By Shift**, **By Day / Week** (expandable daily breakdown), **By Machine** (`OEE Overview` & `View DT` 7-category matrix), and **Daily Sheet** preview.
  - Multi-sheet color-styled `.xlsx` workbooks (`services/excelExport.ts` using `xlsx-js-style`) for shift sheets, filtered analytics, item traceability, active matrix tabs, machine drilldowns, and Daily Sheet exports.
- **IST Factory Clock & Grace-Period Locking**:
  - Server-authoritative time context via Supabase RPCs (`get_factory_time_context`, `check_shift_edit_window`) with automatic IST fallback (`utils/factoryTime.ts`), enforcing a 30-minute post-shift edit grace window unless overridden by Unit Head.

---

## Tech Stack

- **Frontend**: Next.js `15.5.29` (App Router), React `19.1.0`, TypeScript `5` (`strict: true`), Tailwind CSS v4 (`@tailwindcss/postcss`), `lucide-react`
- **Legacy Browser Compatibility**: Custom PostCSS sRGB/RGBA fallback plugin (`postcss-legacy-color-fallback.cjs`) targeting `chrome >= 109` and `firefox >= 115`
- **Backend & Auth**: Next.js Server Actions (`server-only`), Supabase Auth cookie session for Unit Head (`@supabase/ssr`)
- **Database**: Supabase PostgreSQL (`@supabase/supabase-js`) across 10 tables and 2 RPC functions, including PostgreSQL `GENERATED ALWAYS` breakdown totals/percentages on `shift_logs`
- **Analytics & Reporting**: Pure TypeScript aggregation engine (`services/analyticsEngine.ts`) and `xlsx-js-style` / `xlsx` workbook generator (`services/excelExport.ts`)

---

## Architecture

```mermaid
flowchart LR
  subgraph Client["Shop-Floor Client (React 19 + Tailwind CSS v4)"]
    UI["DashboardClient\n(DailyShiftSheet | OperatorKiosk | MasterData)"]
    Analytics["Lazy-Loaded AnalyticsPreview\n& MachineAnalyticsView"]
    Excel["excelExport.ts\n(xlsx-js-style Workbooks)"]
  end

  subgraph Server["Next.js 15 App Router & Server Actions"]
    Page["app/page.tsx (SSR Initial Hydration)"]
    ShiftAct["actions/shiftActions.ts"]
    AuthAct["actions/authActions.ts"]
  end

  subgraph DB["Supabase PostgreSQL"]
    Tables["10 Tables: shift_logs, shift_item_production,\nshift_line_incharges, shift_incharges,\nmachines, operators, items, cycle_times,\nproduction_lines, shifts"]
    RPCs["RPCs: get_factory_time_context,\ncheck_shift_edit_window"]
  end

  Page -->|Initial Parallel Fetch| ShiftAct
  UI <-->|Mutations & Sync| ShiftAct
  AuthAct <-->|Unit Head Session| DB
  ShiftAct <-->|Admin Client Queries & Upserts| Tables
  ShiftAct -->|IST Clock & Lock Checks| RPCs
  Analytics -->|Range Queries| ShiftAct
  Analytics -->|Enriched Rows| Excel
```

### Key Architectural Decisions

- **SSR Parallel Hydration + Lazy Analytics**: `app/page.tsx` loads time context, master data, active shift rows, item Pre-QC totals, and line incharge in two fast `Promise.all` stages, while `AnalyticsPreview` and `MasterDataSettings` are dynamically imported (`next/dynamic`) to keep shop-floor memory usage low.
- **Race-Safe Fetching & Feedback Deduplication**: `DashboardClient.tsx` and `AnalyticsPreview.tsx` guard async requests with monotonic `fetchIdRef` counters and `FeedbackContext` `taskKey` deduplication so rapid date/shift/line switches never leave stale data or stuck loading overlays.
- **Zero-Schema-Change Generated Columns Respect**: `saveShiftSheetRows`, `updateSingleMachineLog`, and `saveMachineRuns` strip read-only PostgreSQL generated fields before upserting into `shift_logs`.

### Project Structure

```text
neco-prod-next/
├── actions/
│   ├── authActions.ts                 # Unit Head cookie + Supabase Auth actions
│   └── shiftActions.ts                # Server actions for logs, master data, Pre-QC & incharges
├── app/
│   ├── unit-head/page.tsx             # Unit Head admin login route
│   ├── globals.css                    # Tailwind CSS v4 global styles
│   ├── layout.tsx                     # Root layout + FeedbackProvider
│   └── page.tsx                       # SSR entry hydrating DashboardClient
├── components/
│   ├── AnalyticsPreview.tsx           # 6-tab analytics workspace + client-side facet filters
│   ├── DailyShiftSheet.tsx            # Keyboard-driven full-line shift log matrix
│   ├── DashboardClient.tsx            # Top-level state coordinator, drafts, and sync
│   ├── Header.tsx                     # Global Date / Shift / Line selector & navigation
│   ├── MachineAnalyticsView.tsx       # Individual machine OEE & operations drilldown
│   ├── MasterDataSettings.tsx         # Machines, Operators, Incharges, Items & Timings UI
│   ├── OperatorKiosk.tsx              # Machines picker grid, split cockpit & final Pre-QC step
│   ├── ShiftInchargeBar.tsx           # Shared searchable Shift / Line Incharge bar
│   ├── ShiftProductionSection.tsx     # Reusable Shift Finished Production (Pre-QC) table
│   ├── ShiftSheetPreviewModal.tsx     # Read-only shift sheet modal
│   └── ShiftSheetReadOnlyContent.tsx  # Shared read-only shift table & Pre-QC viewer
├── context/
│   └── FeedbackContext.tsx            # Task-deduplicated loading overlay & toast notifications
├── data/
│   └── initialData.ts                 # Fallback default lines, shifts & baseline metadata
├── lib/
│   ├── metricColors.ts                # Unified Tailwind & Excel tokens for A/P/Q & 7 DT categories
│   ├── splitAllocation.ts             # Pure Merged-DT split target & minute allocation math
│   └── timeBuffer.ts                  # ±2.0 minute auto-balance buffer helper
├── services/
│   ├── analyticsEngine.ts             # Row enrichment, OEE/Productivity math & rollups
│   ├── downtimePalette.ts             # Canonical 7-category breakdown theme definitions
│   ├── excelExport.ts                 # Multi-sheet styled .xlsx report builders
│   └── storageService.ts              # Client calculations, time-balance checks & canonical keys
├── types/
│   └── index.ts                       # Core TypeScript domain models
├── utils/
│   ├── factoryTime.ts                 # Asia/Kolkata fallback shift & grace-window resolver
│   └── supabase/server.ts             # SSR session client & elevated admin client
├── next.config.ts
├── postcss.config.mjs
└── postcss-legacy-color-fallback.cjs  # PostCSS plugin converting oklch/color-mix to sRGB
```

---

## Getting Started (Run Locally)

### Prerequisites

- **Node.js** 20+ and **npm**
- A **Supabase** project configured with the application schema (`machines`, `operators`, `shift_incharges`, `items`, `production_lines`, `shifts`, `machine_item_cycle_times`, `shift_logs`, `shift_item_production`, `shift_line_incharges`) and RPCs (`get_factory_time_context`, `check_shift_edit_window`)

### Environment Variables

Create a `.env.local` file in the project root with the following variables (all referenced in `utils/supabase/server.ts` and `actions/authActions.ts`):

| Variable | Required | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Yes | Base URL of your Supabase project |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Yes* | Public anon key used by `createSessionClient` (`NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` is accepted as an alternative) |
| `SUPABASE_SECRET_KEY` | Yes | Service/secret key used server-side by `createAdminClient` in Server Actions |
| `UNIT_HEAD_EMAIL` | No | Email used for `/unit-head` Supabase password sign-in (defaults to `unithead@neco.com`) |

### Installation & Run

```bash
# 1. Clone the repository
git clone https://github.com/paarthjaiswal/NECO_prod_log.git
cd NECO_prod_log

# 2. Install dependencies
npm install

# 3. Run typecheck and lint
npx tsc --noEmit
npm run lint

# 4. Start development server
npm run dev
# Or with Turbopack:
npm run dev:turbo

# 5. Build and run in production mode
npm run build
npm run start
```

Open [http://localhost:3000](http://localhost:3000) for the shop-floor dashboard, or [http://localhost:3000/unit-head](http://localhost:3000/unit-head) for Unit Head sign-in.
