<!-- PORTFOLIO:META:START
{
  "order": 1,
  "title": "NECO AMD Production & Downtime Tracker",
  "subtitle": "Shop-floor OEE, downtime & shift matrix",
  "timeframe": "Nov - Dec 2026",
  "span": "1x1",
  "previewType": "iframe",
  "skills": [
    "Next.js App Router",
    "TypeScript",
    "Supabase PostgreSQL",
    "Tailwind CSS v4",
    "XLSX Reporting",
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
  "description": [
    {
      "label": "Problem",
      "text": "Manual paper shop-floor logs delayed OEE visibility, double-counted planned minutes across mid-shift job splits, and blurred machine operations with finished Pre-QC output."
    },
    {
      "label": "Outcome",
      "text": "Built a Next.js and Supabase platform combining a keyboard-driven daily matrix, a gated machine cockpit, split-aware OEE analytics, IST grace locking, and styled multi-sheet Excel exports."
    }
  ],
  "impactMetric": "10 Supabase tables & 7-category OEE engine",
  "roleFit": "Full-Stack Engineer",
  "architectureFlow": [
    "Shop-Floor Sheet & Kiosk UI",
    "Next.js Server Actions",
    "Cached Master Data",
    "Supabase PostgreSQL & RPCs",
    "OEE Engine & XLSX Export"
  ],
  "benchmarks": [
    { "label": "Browser Target", "value": "Chrome >= 109 / Firefox >= 115" },
    { "label": "Shift Lock & Region", "value": "30m IST Grace / Vercel bom1" },
    { "label": "Data Model", "value": "10 Tables + 2 RPCs" }
  ],
  "schemaSnippet": "export interface MachineShiftRow {\n  id: string;\n  date: string;\n  shift: ShiftType;\n  line: string;\n  runNo?: number;\n  isMergedDt?: boolean;\n  machineId: string;\n  operatorName: string;\n  cycleTime: number;\n  totalWorkingMinutes: number;\n  stdOutput: number;\n  actualOutput: number;\n  breakdown: BreakdownMinutes;\n}"
}
PORTFOLIO:META:END -->

# NECO AMD Production & Downtime Tracker

> Full-stack shop-floor shift logging, split-aware OEE & productivity analytics, and multi-sheet Excel reporting built for CNC/VMC machining lines.

## Overview

`neco-prod-next` replaces paper shop-floor production logs across multi-machine machining lines (`Shift A`, `Shift B`, and `Shift C` in `Asia/Kolkata`) with real-time PostgreSQL persistence, hard supervisor gating, and instant OEE reporting. Regular shop-floor users operate on `/` in open-book mode, while authenticated Unit Heads sign in at `/unit-head` to unlock historical overrides and master data edits.

- **Paper Log Bottlenecks:** Eliminates manual arithmetic errors by live-calculating targets, 7-category downtime totals, and full-shift time balances.
- **Mid-Shift Job Splits:** Prevents double-counting planned shift minutes and overtime when a machine runs multiple items or operations (`runNo > 1`).
- **Pre-QC vs. Operation Separation:** Tracks authoritative shift finished goods per item in `shift_item_production` without inflating counts across multi-step machining ops.
- **Shop-Floor Hardware Fit:** Dynamic-imports heavy analytics/admin views and converts Tailwind CSS v4 `oklch`/`color-mix` styles to sRGB/RGBA for `Chrome >= 109` on Windows 7 PCs.

## Key Features

- **Dual Synchronized Entry Views:** Offers an Arrow/Tab-navigable `DailyShiftSheet` spreadsheet matrix (with `localStorage` draft recovery) and an `OperatorKiosk` machine cockpit ending in `ShiftProductionSection`.
- **Hard Supervisor Gate & Dropdown:** Blocks shift entry, machine views, and saves (`SupervisorRequiredModal`) until an active or pre-used supervisor is chosen or added in `ShiftInchargeBar`.
- **Split-Run & Time Buffer Engine:** Allocates Merged-DT vs. Separate-DT runs (`lib/splitAllocation.ts`) and auto-reconciles ±2.0 minute rounding residuals on save (`lib/timeBuffer.ts`).
- **Unified OEE & 7-Category Downtime:** Computes `Availability %` (`(Total - Power - Break Down) / Total`), `Productivity %` (`(Actual * CT) / Available Time`), `Quality %` (`100%`), composite `OEE %`, and all 7 DT buckets (`NO/DISC`, `CHANGE`, `POWER`, `OPERATOR`, `BREAK DOWN`, `FIX/PROG`, `MISC.`).
- **Multi-Tab Analytics & Excel Exports:** Groups live data by Product, Line, Shift, Day/Week, Machine (`OEE Overview` & `View DT`), and read-only Daily Sheet, exporting color-styled `.xlsx` workbooks (`services/excelExport.ts`).
- **IST Grace-Period Locking:** Enforces server-grounded 30-minute post-shift edit windows via Supabase RPCs (`get_factory_time_context`, `check_shift_edit_window`) with automatic IST fallback (`utils/factoryTime.ts`).

## Tech Stack & Architecture

- **Frontend:** Next.js `15.5.29` (App Router), React `19.1.0`, TypeScript `5`, Tailwind CSS v4 (`@tailwindcss/postcss`), `lucide-react`
- **Backend & Auth:** Next.js Server Actions (`server-only`), `@supabase/ssr` cookie sessions for `/unit-head`, `unstable_cache` with `revalidateTag("master-data")`
- **Database & Hosting:** Supabase PostgreSQL (`@supabase/supabase-js`) across 10 tables and 2 RPCs, pinned to Vercel Mumbai (`bom1`)
- **Reporting & Compatibility:** `xlsx-js-style` / `xlsx` multi-sheet exporter and `postcss-legacy-color-fallback.cjs` (`chrome >= 109`, `firefox >= 115`)

```mermaid
flowchart LR
  UI["DailyShiftSheet & OperatorKiosk"] -->|"Server Actions"| Act["actions/shiftActions.ts"]
  SSR["app/page.tsx (searchParams SSR)"] -->|"Parallel Hydration"| Act
  Act -->|"unstable_cache (300s)"| DB["Supabase PostgreSQL (10 Tables + 2 RPCs)"]
  UI -->|"Lazy-Loaded Tabs"| Engine["analyticsEngine.ts & excelExport.ts"]
  Engine -->|"Range Queries"| Act
```

- **Search-Param SSR + Client History Sync:** `app/page.tsx` resolves `date`, `shift`, `line`, `tab`, and `machineId` directly on SSR while client switches use `window.history.replaceState` to avoid `_rsc` server refetches.
- **Race-Safe Fetching & Task Feedback:** Monotonic fetch IDs and `FeedbackContext` task deduplication keep rapid filter switches and cloud saves consistent without stale overwrites.
- **Generated-Column Hygiene:** Server upserts strip read-only PostgreSQL `GENERATED ALWAYS` breakdown totals and percentages before writing `shift_logs`.

## Run Locally

**Prerequisites:** Node.js `20+`, `npm`, and a Supabase project initialized from `supabase/migrations/20261201000000_initial_schema.sql`.

| Variable | Purpose |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Base URL of the Supabase project |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Public client/anon key from `.env.example` (`NEXT_PUBLIC_SUPABASE_ANON_KEY` also accepted) |
| `SUPABASE_SECRET_KEY` | Server-side secret key used by `createAdminClient()` in Server Actions |
| `UNIT_HEAD_EMAIL` | Optional login email for `/unit-head` (defaults to `unithead@neco.com`) |

### Deploying to a New Environment

1. **Create Supabase Project:** Select **Mumbai (`ap-south-1`)** to match `"regions": ["bom1"]` in `vercel.json`.
2. **Apply Schema:**
   - **CLI:** Run `npx supabase link --project-ref <NEW_PROJECT_REF>` and `npx supabase db push --remote`.
   - **SQL Editor (No CLI):** Paste `supabase/migrations/20261201000000_initial_schema.sql` into SQL Editor, run it, then run `NOTIFY pgrst, 'reload schema';`.
3. **Deploy App:** Deploy to Vercel (or your host) and paste the new Supabase URL and keys from `.env.example` into Environment Variables.

```bash
git clone https://github.com/paarthjaiswal/NECO_prod_log.git
cd NECO_prod_log
npm install
npx tsc --noEmit && npm run lint && npm run build
npm run dev        # Starts dev server on http://localhost:8080
npm run start      # Starts production server on http://localhost:3000
```
