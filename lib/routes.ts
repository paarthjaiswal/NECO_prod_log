export type AnalyticsTabKey =
  | "product"
  | "machine"
  | "line"
  | "shift"
  | "period"
  | "daily-sheet";

export const ANALYTICS_TABS: readonly AnalyticsTabKey[] = [
  "product",
  "machine",
  "line",
  "shift",
  "period",
  "daily-sheet",
];

export type MasterDataSectionKey =
  | "machines"
  | "operators"
  | "incharges"
  | "items"
  | "cycle-times"
  | "lines-shifts";

export const MASTER_DATA_SECTIONS: readonly MasterDataSectionKey[] = [
  "machines",
  "operators",
  "incharges",
  "items",
  "cycle-times",
  "lines-shifts",
];

export function normalizeAnalyticsTab(
  raw?: string | null
): AnalyticsTabKey {
  if (!raw) return "product";
  const lower = raw.toLowerCase();
  if (lower === "daily_sheet" || lower === "daily-sheet") return "daily-sheet";
  if (
    lower === "product" ||
    lower === "machine" ||
    lower === "line" ||
    lower === "shift" ||
    lower === "period"
  ) {
    return lower;
  }
  return "product";
}

export function normalizeMasterDataSection(
  raw?: string | null
): MasterDataSectionKey {
  if (!raw) return "machines";
  const lower = raw.toLowerCase();
  if (lower === "cycle_times" || lower === "cycle-times") return "cycle-times";
  if (
    lower === "lines_shifts" ||
    lower === "lines-shifts" ||
    lower === "lines" ||
    lower === "shifts"
  ) {
    return "lines-shifts";
  }
  if (
    lower === "machines" ||
    lower === "operators" ||
    lower === "incharges" ||
    lower === "items"
  ) {
    return lower;
  }
  return "machines";
}

export const ROUTES = {
  ROOT: "/",
  DAILY_SHEET: "/daily-sheet",
  MACHINES: "/machines",
  MACHINE_DETAIL: (id: string) => `/machines/${encodeURIComponent(id)}`,
  MACHINES_PRODUCTION: "/machines/production",
  ANALYTICS: "/analytics",
  ANALYTICS_TAB: (tab: AnalyticsTabKey) => `/analytics/${tab}`,
  ANALYTICS_RUN_SHEET: "/analytics/run-sheet",
  ANALYTICS_SALES_PLAN: "/analytics/sales-plan",
  ANALYTICS_YESTERDAY: "/analytics/yesterday",
  ANALYTICS_MACHINE_DETAIL: (id: string) =>
    `/analytics/machine/${encodeURIComponent(id)}`,
  MASTER_DATA: "/master-data",
  MASTER_DATA_TAB: (section: MasterDataSectionKey) =>
    `/master-data/${section}`,
  QUALITY: "/quality",
  UNIT_HEAD: "/unit-head",
} as const;

export function withShiftParams(
  path: string,
  params: { date?: string; shift?: string; line?: string }
): string {
  const sp = new URLSearchParams();
  if (params.date) sp.set("date", params.date);
  if (params.shift) sp.set("shift", params.shift);
  if (params.line) sp.set("line", params.line);
  const qs = sp.toString();
  return qs ? `${path}?${qs}` : path;
}

export function withAnalyticsParams(
  path: string,
  params: {
    preset?: string;
    from?: string;
    to?: string;
    productView?: string;
    machineView?: string;
    groupBy?: string;
  }
): string {
  const sp = new URLSearchParams();
  if (params.preset) sp.set("preset", params.preset);
  if (params.from) sp.set("from", params.from);
  if (params.to) sp.set("to", params.to);
  if (params.productView) sp.set("productView", params.productView);
  if (params.machineView) sp.set("machineView", params.machineView);
  if (params.groupBy) sp.set("groupBy", params.groupBy);
  const qs = sp.toString();
  return qs ? `${path}?${qs}` : path;
}
