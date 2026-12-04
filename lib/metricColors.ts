import {
  BreakdownKey,
  DOWNTIME_PALETTE,
  getDowntimeCategoryByHeader,
} from "@/services/downtimePalette";

export type DtCategoryKey =
  | "bdNoDisc"
  | "bdChange"
  | "bdToolFixing"
  | "bdPower"
  | "bdOperator"
  | "bdMachine"
  | "bdFixProg"
  | "bdRework"
  | "bdMisc";

export type OeeMetricKey = "availability" | "productivity" | "quality";

export interface DtCategoryColorToken {
  key: DtCategoryKey;
  breakdownKey: BreakdownKey;
  label: string;
  shortLabel: string;
  headerClass: string;
  cellTintClass: string;
  ringClass: string;
  badgeClass: string;
  barClass: string;
  dotClass: string;
  excelHeaderHex: string;
  excelFillHex: string;
  excelTextHex: string;
}

export const DT_CATEGORY_COLORS: Record<DtCategoryKey, DtCategoryColorToken> = {
  bdNoDisc: {
    key: "bdNoDisc",
    breakdownKey: "noDisc",
    label: DOWNTIME_PALETTE.noDisc.shortLabel,
    shortLabel: DOWNTIME_PALETTE.noDisc.shortLabel,
    headerClass: "bg-slate-700 text-white",
    cellTintClass: "bg-slate-200/75 text-slate-950 font-semibold",
    ringClass: "ring-1 ring-inset ring-slate-400 font-bold",
    badgeClass: DOWNTIME_PALETTE.noDisc.pillClass,
    barClass: DOWNTIME_PALETTE.noDisc.barBgClass,
    dotClass: DOWNTIME_PALETTE.noDisc.dotBgClass,
    excelHeaderHex: DOWNTIME_PALETTE.noDisc.excelHeaderHex,
    excelFillHex: DOWNTIME_PALETTE.noDisc.excelCellBgHex,
    excelTextHex: DOWNTIME_PALETTE.noDisc.excelCellTextHex,
  },
  bdChange: {
    key: "bdChange",
    breakdownKey: "change",
    label: DOWNTIME_PALETTE.change.shortLabel,
    shortLabel: DOWNTIME_PALETTE.change.shortLabel,
    headerClass: "bg-sky-700 text-white",
    cellTintClass: "bg-sky-200/65 text-sky-950 font-semibold",
    ringClass: "ring-1 ring-inset ring-sky-400 font-bold",
    badgeClass: DOWNTIME_PALETTE.change.pillClass,
    barClass: DOWNTIME_PALETTE.change.barBgClass,
    dotClass: DOWNTIME_PALETTE.change.dotBgClass,
    excelHeaderHex: DOWNTIME_PALETTE.change.excelHeaderHex,
    excelFillHex: DOWNTIME_PALETTE.change.excelCellBgHex,
    excelTextHex: DOWNTIME_PALETTE.change.excelCellTextHex,
  },
  bdToolFixing: {
    key: "bdToolFixing",
    breakdownKey: "toolFixing",
    label: DOWNTIME_PALETTE.toolFixing.shortLabel,
    shortLabel: DOWNTIME_PALETTE.toolFixing.shortLabel,
    headerClass: "bg-fuchsia-700 text-white",
    cellTintClass: "bg-fuchsia-200/65 text-fuchsia-950 font-semibold",
    ringClass: "ring-1 ring-inset ring-fuchsia-400 font-bold",
    badgeClass: DOWNTIME_PALETTE.toolFixing.pillClass,
    barClass: DOWNTIME_PALETTE.toolFixing.barBgClass,
    dotClass: DOWNTIME_PALETTE.toolFixing.dotBgClass,
    excelHeaderHex: DOWNTIME_PALETTE.toolFixing.excelHeaderHex,
    excelFillHex: DOWNTIME_PALETTE.toolFixing.excelCellBgHex,
    excelTextHex: DOWNTIME_PALETTE.toolFixing.excelCellTextHex,
  },
  bdPower: {
    key: "bdPower",
    breakdownKey: "power",
    label: DOWNTIME_PALETTE.power.shortLabel,
    shortLabel: DOWNTIME_PALETTE.power.shortLabel,
    headerClass: "bg-amber-700 text-white",
    cellTintClass: "bg-amber-200/70 text-amber-950 font-semibold",
    ringClass: "ring-1 ring-inset ring-amber-500 font-bold",
    badgeClass: DOWNTIME_PALETTE.power.pillClass,
    barClass: DOWNTIME_PALETTE.power.barBgClass,
    dotClass: DOWNTIME_PALETTE.power.dotBgClass,
    excelHeaderHex: DOWNTIME_PALETTE.power.excelHeaderHex,
    excelFillHex: DOWNTIME_PALETTE.power.excelCellBgHex,
    excelTextHex: DOWNTIME_PALETTE.power.excelCellTextHex,
  },
  bdOperator: {
    key: "bdOperator",
    breakdownKey: "operator",
    label: DOWNTIME_PALETTE.operator.shortLabel,
    shortLabel: DOWNTIME_PALETTE.operator.shortLabel,
    headerClass: "bg-purple-700 text-white",
    cellTintClass: "bg-purple-200/65 text-purple-950 font-semibold",
    ringClass: "ring-1 ring-inset ring-purple-400 font-bold",
    badgeClass: DOWNTIME_PALETTE.operator.pillClass,
    barClass: DOWNTIME_PALETTE.operator.barBgClass,
    dotClass: DOWNTIME_PALETTE.operator.dotBgClass,
    excelHeaderHex: DOWNTIME_PALETTE.operator.excelHeaderHex,
    excelFillHex: DOWNTIME_PALETTE.operator.excelCellBgHex,
    excelTextHex: DOWNTIME_PALETTE.operator.excelCellTextHex,
  },
  bdMachine: {
    key: "bdMachine",
    breakdownKey: "machineBreakdown",
    label: DOWNTIME_PALETTE.machineBreakdown.shortLabel,
    shortLabel: DOWNTIME_PALETTE.machineBreakdown.shortLabel,
    headerClass: "bg-orange-700 text-white",
    cellTintClass: "bg-orange-200/70 text-orange-950 font-semibold",
    ringClass: "ring-1 ring-inset ring-orange-400 font-bold",
    badgeClass: DOWNTIME_PALETTE.machineBreakdown.pillClass,
    barClass: DOWNTIME_PALETTE.machineBreakdown.barBgClass,
    dotClass: DOWNTIME_PALETTE.machineBreakdown.dotBgClass,
    excelHeaderHex: DOWNTIME_PALETTE.machineBreakdown.excelHeaderHex,
    excelFillHex: DOWNTIME_PALETTE.machineBreakdown.excelCellBgHex,
    excelTextHex: DOWNTIME_PALETTE.machineBreakdown.excelCellTextHex,
  },
  bdFixProg: {
    key: "bdFixProg",
    breakdownKey: "fixProgSettings",
    label: DOWNTIME_PALETTE.fixProgSettings.shortLabel,
    shortLabel: DOWNTIME_PALETTE.fixProgSettings.shortLabel,
    headerClass: "bg-indigo-700 text-white",
    cellTintClass: "bg-indigo-200/65 text-indigo-950 font-semibold",
    ringClass: "ring-1 ring-inset ring-indigo-400 font-bold",
    badgeClass: DOWNTIME_PALETTE.fixProgSettings.pillClass,
    barClass: DOWNTIME_PALETTE.fixProgSettings.barBgClass,
    dotClass: DOWNTIME_PALETTE.fixProgSettings.dotBgClass,
    excelHeaderHex: DOWNTIME_PALETTE.fixProgSettings.excelHeaderHex,
    excelFillHex: DOWNTIME_PALETTE.fixProgSettings.excelCellBgHex,
    excelTextHex: DOWNTIME_PALETTE.fixProgSettings.excelCellTextHex,
  },
  bdRework: {
    key: "bdRework",
    breakdownKey: "rework",
    label: DOWNTIME_PALETTE.rework.shortLabel,
    shortLabel: DOWNTIME_PALETTE.rework.shortLabel,
    headerClass: "bg-pink-700 text-white",
    cellTintClass: "bg-pink-200/65 text-pink-950 font-semibold",
    ringClass: "ring-1 ring-inset ring-pink-400 font-bold",
    badgeClass: DOWNTIME_PALETTE.rework.pillClass,
    barClass: DOWNTIME_PALETTE.rework.barBgClass,
    dotClass: DOWNTIME_PALETTE.rework.dotBgClass,
    excelHeaderHex: DOWNTIME_PALETTE.rework.excelHeaderHex,
    excelFillHex: DOWNTIME_PALETTE.rework.excelCellBgHex,
    excelTextHex: DOWNTIME_PALETTE.rework.excelCellTextHex,
  },
  bdMisc: {
    key: "bdMisc",
    breakdownKey: "miscellaneous",
    label: DOWNTIME_PALETTE.miscellaneous.shortLabel,
    shortLabel: DOWNTIME_PALETTE.miscellaneous.shortLabel,
    headerClass: "bg-teal-700 text-white",
    cellTintClass: "bg-teal-200/65 text-teal-950 font-semibold",
    ringClass: "ring-1 ring-inset ring-teal-400 font-bold",
    badgeClass: DOWNTIME_PALETTE.miscellaneous.pillClass,
    barClass: DOWNTIME_PALETTE.miscellaneous.barBgClass,
    dotClass: DOWNTIME_PALETTE.miscellaneous.dotBgClass,
    excelHeaderHex: DOWNTIME_PALETTE.miscellaneous.excelHeaderHex,
    excelFillHex: DOWNTIME_PALETTE.miscellaneous.excelCellBgHex,
    excelTextHex: DOWNTIME_PALETTE.miscellaneous.excelCellTextHex,
  },
};

export const DT_CATEGORY_LIST: ReadonlyArray<DtCategoryColorToken> = [
  DT_CATEGORY_COLORS.bdNoDisc,
  DT_CATEGORY_COLORS.bdChange,
  DT_CATEGORY_COLORS.bdToolFixing,
  DT_CATEGORY_COLORS.bdPower,
  DT_CATEGORY_COLORS.bdOperator,
  DT_CATEGORY_COLORS.bdMachine,
  DT_CATEGORY_COLORS.bdFixProg,
  DT_CATEGORY_COLORS.bdRework,
  DT_CATEGORY_COLORS.bdMisc,
];

const BD_TO_DT_KEY: Record<BreakdownKey, DtCategoryKey> = {
  noDisc: "bdNoDisc",
  change: "bdChange",
  toolFixing: "bdToolFixing",
  power: "bdPower",
  operator: "bdOperator",
  machineBreakdown: "bdMachine",
  fixProgSettings: "bdFixProg",
  rework: "bdRework",
  miscellaneous: "bdMisc",
};

export function getDtCategoryColor(
  keyOrLabel: string | null | undefined
): DtCategoryColorToken | null {
  const raw = (keyOrLabel || "").trim();
  if (!raw) return null;
  if (raw in DT_CATEGORY_COLORS) {
    return DT_CATEGORY_COLORS[raw as DtCategoryKey];
  }
  if (raw in BD_TO_DT_KEY) {
    return DT_CATEGORY_COLORS[BD_TO_DT_KEY[raw as BreakdownKey]];
  }
  const paletteMatch = getDowntimeCategoryByHeader(raw);
  if (paletteMatch) {
    return DT_CATEGORY_COLORS[BD_TO_DT_KEY[paletteMatch.key]];
  }
  return null;
}

export const getDtColorByLabel = getDtCategoryColor;

export interface OeeMetricColorToken {
  key: OeeMetricKey;
  label: string;
  shortLabel: string;
  cardBorderClass: string;
  cardAccentClass: string;
  headerClass: string;
  darkHeaderClass: string;
  barClass: string;
  badgeClass: string;
  cellClass: string;
  textClass: string;
  iconClass: string;
  excelFillHex: string;
  excelTextHex: string;
}

export const OEE_METRIC_COLORS: Record<OeeMetricKey, OeeMetricColorToken> = {
  availability: {
    key: "availability",
    label: "Availability",
    shortLabel: "Avail %",
    cardBorderClass: "border-sky-200 border-t-4 border-t-sky-500",
    cardAccentClass: "bg-sky-50/70",
    headerClass: "bg-sky-50 text-sky-900 border-b border-sky-200",
    darkHeaderClass: "bg-sky-950/90 text-sky-200 border-b border-sky-700",
    barClass: "bg-sky-500",
    badgeClass: "bg-sky-100 text-sky-800 border-sky-200",
    cellClass: "bg-sky-50/40 text-sky-800 font-semibold",
    textClass: "text-sky-700",
    iconClass: "text-sky-600",
    excelFillHex: "E0F2FE",
    excelTextHex: "0369A1",
  },
  productivity: {
    key: "productivity",
    label: "Productivity",
    shortLabel: "Prod %",
    cardBorderClass: "border-violet-200 border-t-4 border-t-violet-500",
    cardAccentClass: "bg-violet-50/70",
    headerClass: "bg-violet-50 text-violet-900 border-b border-violet-200",
    darkHeaderClass: "bg-violet-950/90 text-violet-200 border-b border-violet-700",
    barClass: "bg-violet-500",
    badgeClass: "bg-violet-100 text-violet-800 border-violet-200",
    cellClass: "bg-violet-50/40 text-violet-800 font-semibold",
    textClass: "text-violet-700",
    iconClass: "text-violet-600",
    excelFillHex: "EDE9FE",
    excelTextHex: "6D28D9",
  },
  quality: {
    key: "quality",
    label: "Quality",
    shortLabel: "Qual %",
    cardBorderClass: "border-teal-200 border-t-4 border-t-teal-500",
    cardAccentClass: "bg-teal-50/70",
    headerClass: "bg-teal-50 text-teal-900 border-b border-teal-200",
    darkHeaderClass: "bg-teal-950/90 text-teal-200 border-b border-teal-700",
    barClass: "bg-teal-500",
    badgeClass: "bg-teal-100 text-teal-800 border-teal-200",
    cellClass: "bg-teal-50/40 text-teal-800 font-semibold",
    textClass: "text-teal-700",
    iconClass: "text-teal-600",
    excelFillHex: "CCFBF1",
    excelTextHex: "0F766E",
  },
};
