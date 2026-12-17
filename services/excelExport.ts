import type * as XLSXTypes from "xlsx-js-style";

let _xlsxModule: typeof XLSXTypes | null = null;
let _xlsxLoadPromise: Promise<typeof XLSXTypes> | null = null;

async function loadXlsx(): Promise<typeof XLSXTypes> {
  if (_xlsxModule) return _xlsxModule;
  if (!_xlsxLoadPromise) {
    _xlsxLoadPromise = import("xlsx-js-style").then((mod) => {
      const resolved = (
        mod && "utils" in mod
          ? mod
          : (mod as unknown as { default: typeof XLSXTypes }).default
      ) as typeof XLSXTypes;
      _xlsxModule = resolved;
      return resolved;
    });
  }
  return _xlsxLoadPromise;
}

function getLoadedXlsx(): typeof XLSXTypes {
  if (!_xlsxModule) {
    throw new Error("Excel module is not loaded yet.");
  }
  return _xlsxModule;
}
import {
  MachineShiftRow,
  MachineMaster,
  MasterDataState,
  ItemGroup,
  ItemProductionRollup,
  ShiftItemProductionRow,
  QcBatchInspection,
  RunSheetItemRow,
  RunSheetMonthData,
} from "@/types";
import { calculateTotalBreakdown, buildCanonicalItemKey } from "@/services/storageService";
import { INITIAL_MACHINES, PRODUCTION_LINES } from "@/data/initialData";
import {
  computeAllocatedPlannedMinutes,
  calculateOeeMetrics,
  buildProductLineMachineMatrix,
  buildProductCategoryGroups,
  groupByLine,
  groupByShift,
  groupByPeriod,
  groupByMachine,
  buildGroupedMachineMatrix,
  sumBreakdownCategories,
  calculateMachineProductivity,
  resolveProductQcMetrics,
  EnrichedAnalyticsRow,
  OeeMetrics,
  ProductMatrixItem,
  MachineDetailAnalytics,
  MachineGroupByMode,
  MachineMatrixGroup,
} from "@/services/analyticsEngine";
import {
  getDowntimeCategoryByHeader,
  TOTAL_DOWNTIME_THEME,
} from "@/services/downtimePalette";
import { OEE_METRIC_COLORS, getDtCategoryColor } from "@/lib/metricColors";
import {
  extractCombinedSplitTotals,
  isMergedSplitGroup,
} from "@/lib/splitAllocation";
import { formatDisplayDate, formatDisplayDateRange } from "@/lib/dateFormat";
import {
  YesterdayLevel1Group,
  YesterdayLeafMachineRow,
  buildDtBreakdownPills,
  formatDtPillsSummaryText,
  formatGroupProductionExcelSummary,
} from "@/lib/yesterdayDt";

function formatMetricsDtBreakdownText(metrics: {
  breakdownTotals: OeeMetrics["breakdownTotals"];
  plannedMinutes: number;
}): string {
  return formatDtPillsSummaryText(
    buildDtBreakdownPills(metrics.breakdownTotals, metrics.plannedMinutes)
  );
}

// ============================================================================
// STYLING PALETTE & CONSTANTS (Lightweight Executive Design)
// ============================================================================

export const EXCEL_PALETTE = {
  // Brand & Slate Colors
  navySlate: "1E293B",     // #1E293B Title banner & Identity headers
  darkSlate: "0F172A",     // #0F172A Value text & table border
  mutedSlate: "475569",    // #475569 Key label text, Remarks header
  borderSlate: "64748B",   // #64748B Metadata outer border
  gridBorder: "CBD5E1",    // #CBD5E1 Table grid cell borders
  dividerBorder: "E2E8F0", // #E2E8F0 Section banner & totals footer fill
  softBg: "F8FAFC",        // #F8FAFC Metadata box & odd zebra row
  white: "FFFFFF",         // #FFFFFF Plain white
  kpiBorder: "94A3B8",     // #94A3B8 KPI box border

  // Semantic Header Groups
  royalBlue: "1D4ED8",     // #1D4ED8 Production / Output headers
  deepRose: "BE123C",      // #BE123C Rework header
  warmAmber: "B45309",     // #B45309 Breakdown category headers
  darkAmber: "92400E",     // #92400E Total BD header
  deepEmerald: "047857",   // #047857 OEE & Quality headers

  // Data Cell Semantic Tints & Text
  blueTint: "EFF6FF",      // #EFF6FF Actual / Good output cell tint
  roseTint: "FFF1F2",      // #FFF1F2 Rework cell tint (>0)
  roseText: "9F1239",      // #9F1239 Rework text (>0)
  amberTint: "FFFBEB",     // #FFFBEB Breakdown cell tint (>0)
  amberDarkText: "92400E", // #92400E Breakdown text (>0)
  totalBdTint: "FEF3C7",   // #FEF3C7 Total BD cell tint (>0)
  indigoTint: "EEF2FF",    // #EEF2FF Temp machine badge tint
  indigoText: "3730A3",    // #3730A3 Temp machine badge text

  // OEE Traffic-Light Tints
  oeeGreenBg: "DCFCE7",    // #DCFCE7 OEE >= 85%
  oeeGreenText: "166534",  // #166534
  oeeYellowBg: "FEF3C7",   // #FEF3C7 OEE 65-84.99%
  oeeYellowText: "92400E", // #92400E
  oeeRedBg: "FFE4E6",      // #FFE4E6 OEE < 65%
  oeeRedText: "9F1239",    // #9F1239
};

const round2 = (val: number) => Number((Number(val) || 0).toFixed(2));

// Border helpers for xlsx-js-style
const thinBorder = (rgb: string = EXCEL_PALETTE.gridBorder) => ({
  style: "thin",
  color: { rgb },
});
const mediumBorder = (rgb: string = EXCEL_PALETTE.navySlate) => ({
  style: "medium",
  color: { rgb },
});
const thickBorder = (rgb: string = EXCEL_PALETTE.navySlate) => ({
  style: "thick",
  color: { rgb },
});

// ============================================================================
// STYLING RULE ENGINE (Header Classification, Alignment & Formatting)
// ============================================================================

/**
 * Returns semantic header fill & font hex colors for column headers:
 * - Availability % / Productivity % / Quality %: distinct OEE_METRIC_COLORS tokens
 * - 8 Breakdown Categories: canonical DT_CATEGORY_COLORS header hex + white text
 * - Total BD / Downtime: TOTAL_DOWNTIME_THEME crimson + white text
 * - OEE & Finished QC KPIs: #047857 + white text
 */
export function getHeaderStyleColors(header: string): { fillRgb: string; fontRgb: string } {
  const norm = (header || "").trim().toLowerCase();

  // 0. Individual A / P / Q KPI columns (from lib/metricColors.ts)
  if (norm === "avail %" || norm === "availability %" || norm === "availability") {
    return {
      fillRgb: OEE_METRIC_COLORS.availability.excelFillHex,
      fontRgb: OEE_METRIC_COLORS.availability.excelTextHex,
    };
  }
  if (norm === "prod %" || norm === "productivity %" || norm === "productivity") {
    return {
      fillRgb: OEE_METRIC_COLORS.productivity.excelFillHex,
      fontRgb: OEE_METRIC_COLORS.productivity.excelTextHex,
    };
  }
  if (norm === "qual %" || norm === "quality %" || norm === "quality") {
    return {
      fillRgb: OEE_METRIC_COLORS.quality.excelFillHex,
      fontRgb: OEE_METRIC_COLORS.quality.excelTextHex,
    };
  }

  // 1. OEE & Finished Production KPIs (#047857)
  if (
    norm.includes("oee") ||
    norm.includes("avail") ||
    norm.includes("qual") ||
    norm.includes("finished") ||
    norm.includes("pre-qc") ||
    norm.includes("preqc") ||
    norm.includes("total prod") ||
    norm.includes("qc passed") ||
    norm === "day oee"
  ) {
    return { fillRgb: EXCEL_PALETTE.deepEmerald, fontRgb: EXCEL_PALETTE.white };
  }

  // 2. Breakdown / Downtime (Unified Canonical Palette)
  if (
    norm.includes("total bd") ||
    norm.includes("total downtime") ||
    norm === "bd %" ||
    norm === "downtime (m)" ||
    norm === "downtime (mins)" ||
    norm === "downtime" ||
    norm === "bd mins"
  ) {
    return { fillRgb: TOTAL_DOWNTIME_THEME.excelHeaderHex, fontRgb: EXCEL_PALETTE.white };
  }
  const dtColor = getDtCategoryColor(header) || getDowntimeCategoryByHeader(header);
  if (dtColor) {
    return { fillRgb: dtColor.excelHeaderHex, fontRgb: EXCEL_PALETTE.white };
  }
  if (norm.startsWith("bd_")) {
    return { fillRgb: EXCEL_PALETTE.warmAmber, fontRgb: EXCEL_PALETTE.white };
  }

  // 4. Production / Output (#1D4ED8)
  if (
    norm.includes("cycle time") ||
    norm.includes("avg ct") ||
    norm.includes("output") ||
    norm.includes("std") ||
    norm.includes("target") ||
    norm.includes("plan %") ||
    norm.includes("planned mins") ||
    norm.includes("operating mins") ||
    norm.includes("planned shift time") ||
    norm.includes("operating time") ||
    norm.includes("ideal run") ||
    norm === "ot (m)" ||
    norm.includes("overtime") ||
    norm.includes("eff %") ||
    norm.includes("efficiency") ||
    norm.includes("variance") ||
    norm.includes("spread") ||
    norm.includes("qty") ||
    norm.includes("combined") ||
    norm.includes("op combined") ||
    norm.includes("machine ops")
  ) {
    return { fillRgb: EXCEL_PALETTE.royalBlue, fontRgb: EXCEL_PALETTE.white };
  }

  // 5. Remarks (#475569)
  if (norm.includes("remark") || norm.includes("note")) {
    return { fillRgb: EXCEL_PALETTE.mutedSlate, fontRgb: EXCEL_PALETTE.white };
  }

  // 6. Identity / Context (#1E293B)
  return { fillRgb: EXCEL_PALETTE.navySlate, fontRgb: EXCEL_PALETTE.white };
}

export function getHeaderFill(header: string): string {
  return getHeaderStyleColors(header).fillRgb;
}

/**
 * Determines text alignment based on column semantics.
 */
export function getColumnAlignment(header: string): "left" | "center" | "right" {
  const norm = (header || "").trim().toLowerCase();

  // Short badges & identifiers -> center
  if (
    norm === "date" ||
    norm === "shift" ||
    norm === "temp?" ||
    norm === "is temp machine" ||
    norm === "run #" ||
    norm === "run no" ||
    norm === "sr no" ||
    norm === "split runs" ||
    norm === "split run?" ||
    norm === "split runs count" ||
    norm === "status" ||
    norm === "type" ||
    norm === "machine type" ||
    norm === "code" ||
    norm === "machine code" ||
    norm === "product code" ||
    norm === "part code" ||
    norm === "item code" ||
    norm === "item id" ||
    norm === "machine id" ||
    norm === "category code" ||
    norm === "shifts" ||
    norm === "active lines" ||
    norm === "machines count" ||
    norm === "runs count" ||
    norm === "shifts count" ||
    norm === "shifts operated"
  ) {
    return "center";
  }

  // Text descriptions -> left
  if (
    norm.includes("name") ||
    norm.includes("line") ||
    norm.includes("item") ||
    norm.includes("product") ||
    norm.includes("operation") ||
    norm.includes("operator") ||
    norm.includes("remark") ||
    norm.includes("note") ||
    norm.includes("category name") ||
    norm.includes("standard") ||
    norm.includes("formula") ||
    norm.includes("metric") ||
    norm === "best / worst shift"
  ) {
    return "left";
  }

  // All numeric, targets, outputs, and % -> right
  return "right";
}

/**
 * Returns explicit Excel number format string for clean display.
 */
export function getNumberFormat(header: string, sampleValue: unknown): string | undefined {
  const norm = (header || "").trim().toLowerCase();

  // Integer counts whose header contains "pre-qc" / "100%" / "machine ops"
  if (
    norm.includes("qc passed") ||
    norm.includes("total prod") ||
    norm.includes("pre-qc") ||
    norm.includes("preqc") ||
    norm.includes("machine ops actual") ||
    norm.includes("machine ops std")
  ) {
    if (typeof sampleValue === "number") {
      return "#,##0";
    }
    return undefined;
  }

  // Percentages: use '0.00"%"' so values like 87.5 display as 87.50% directly
  if (
    norm.includes("%") ||
    norm.includes("eff") ||
    norm.includes("avail") ||
    norm.includes("qual") ||
    norm.includes("oee") ||
    norm.includes("plan %")
  ) {
    if (typeof sampleValue === "number") {
      return '0.00"%"';
    }
    return undefined;
  }

  // Decimal minutes / rates: #,##0.00
  if (
    norm.includes("min") ||
    norm.includes("time") ||
    norm.includes("ct") ||
    norm.includes("no/disc") ||
    norm.includes("change") ||
    norm.includes("tool fixing") ||
    norm.includes("fixing") ||
    norm.includes("power") ||
    norm.includes("break down") ||
    norm.includes("fix/prog") ||
    norm.includes("rework") ||
    norm.includes("misc") ||
    norm.includes("bd") ||
    norm.includes("downtime")
  ) {
    if (typeof sampleValue === "number") {
      return "#,##0.00";
    }
    return undefined;
  }

  // Quantities / Integer counts: #,##0
  if (
    norm.includes("output") ||
    norm.includes("std") ||
    norm.includes("target") ||
    norm.includes("qty") ||
    norm.includes("count") ||
    norm.includes("runs") ||
    norm.includes("allocations") ||
    norm === "sr no" ||
    norm === "run no" ||
    norm === "run #" ||
    norm === "ot (m)" ||
    norm.includes("overtime")
  ) {
    if (typeof sampleValue === "number") {
      return "#,##0";
    }
    return undefined;
  }

  if (typeof sampleValue === "number") {
    return Number.isInteger(sampleValue) ? "#,##0" : "#,##0.00";
  }

  return undefined;
}

/**
 * Applies zebra striping and subtle semantic highlights to data cells:
 * - Actual / Good Output: soft blue tint #EFF6FF + bold on Actual
 * - Rework > 0: soft rose tint #FFF1F2 + bold #9F1239 text
 * - Breakdown > 0: soft warm tint #FFFBEB + #92400E text
 * - Total BD > 0: subtle #FEF3C7 tint + bold text
 * - OEE %: traffic-light conditional fill (>=85 green, 65-85 yellow, <65 red)
 * - Temp? badge: soft indigo #EEF2FF + bold #3730A3 text
 */
export function getDataCellStyle(
  header: string,
  rawVal: unknown,
  rowIndex: number,
  align: "left" | "center" | "right",
  numFmt?: string
): Record<string, unknown> {
  const norm = (header || "").trim().toLowerCase();
  const baseZebraBg = rowIndex % 2 === 0 ? EXCEL_PALETTE.white : EXCEL_PALETTE.softBg;

  let bg = baseZebraBg;
  let fontColor = EXCEL_PALETTE.darkSlate;
  let bold = false;

  // 1. Actual Output / Good Output / Machine Ops Actual
  if (
    norm.includes("actual output") ||
    norm.includes("machine ops actual") ||
    norm === "good output" ||
    norm === "good output (pcs)"
  ) {
    bg = EXCEL_PALETTE.blueTint;
    if (norm.includes("actual output") || norm.includes("machine ops actual")) {
      bold = true;
    }
  }

  // 2. Overtime (subtle amber tint when > 0)
  if (norm === "ot (m)" || norm.includes("overtime")) {
    const num = typeof rawVal === "number" ? rawVal : parseFloat(String(rawVal));
    if (!isNaN(num) && num > 0) {
      bg = EXCEL_PALETTE.amberTint;
      fontColor = EXCEL_PALETTE.amberDarkText;
      bold = true;
    }
  }

  // 3. Breakdown category summary badge column (Overview Sheet 1)
  if (norm === "category code") {
    const dtCategory = getDtCategoryColor(String(rawVal ?? ""));
    if (dtCategory) {
      bg = dtCategory.excelFillHex;
      fontColor = dtCategory.excelTextHex;
      bold = true;
    }
  }

  // 4. Breakdown category columns (exact canonical tint & text when > 0)
  const dtCategoryCol = getDtCategoryColor(header);
  if (dtCategoryCol) {
    const num = typeof rawVal === "number" ? rawVal : parseFloat(String(rawVal));
    if (!isNaN(num) && num > 0) {
      bg = dtCategoryCol.excelFillHex;
      fontColor = dtCategoryCol.excelTextHex;
      bold = true;
    }
  }

  // 5. Total BD / Downtime column
  const isTotalBdCol =
    norm.includes("total bd") ||
    norm.includes("total downtime") ||
    norm === "bd %" ||
    norm === "downtime (m)" ||
    norm === "downtime (mins)" ||
    norm === "downtime" ||
    norm === "bd mins";

  if (isTotalBdCol) {
    const num = typeof rawVal === "number" ? rawVal : parseFloat(String(rawVal));
    if (!isNaN(num) && num > 0) {
      bg = TOTAL_DOWNTIME_THEME.excelCellBgHex;
      fontColor = TOTAL_DOWNTIME_THEME.excelCellTextHex;
      bold = true;
    }
  }

  // 5B. Distinct A / P / Q Metric Columns (Sky Blue, Violet, Teal)
  if (norm === "avail %" || norm === "availability %" || norm === "availability") {
    const clean = typeof rawVal === "number" ? rawVal : parseFloat(String(rawVal || "").replace("%", "").trim());
    if (!isNaN(clean)) {
      bg = OEE_METRIC_COLORS.availability.excelFillHex;
      fontColor = OEE_METRIC_COLORS.availability.excelTextHex;
      bold = true;
    }
  } else if (norm === "prod %" || norm === "productivity %" || norm === "productivity") {
    const clean = typeof rawVal === "number" ? rawVal : parseFloat(String(rawVal || "").replace("%", "").trim());
    if (!isNaN(clean)) {
      bg = OEE_METRIC_COLORS.productivity.excelFillHex;
      fontColor = OEE_METRIC_COLORS.productivity.excelTextHex;
      bold = true;
    }
  } else if (norm === "qual %" || norm === "quality %" || norm === "quality") {
    const clean = typeof rawVal === "number" ? rawVal : parseFloat(String(rawVal || "").replace("%", "").trim());
    if (!isNaN(clean)) {
      bg = OEE_METRIC_COLORS.quality.excelFillHex;
      fontColor = OEE_METRIC_COLORS.quality.excelTextHex;
      bold = true;
    }
  }

  // 5C. OEE % traffic-light
  if (norm.includes("oee")) {
    let pctVal = NaN;
    if (typeof rawVal === "number") {
      pctVal = rawVal;
    } else if (typeof rawVal === "string") {
      const clean = rawVal.replace("%", "").trim();
      pctVal = parseFloat(clean);
    }

    if (!isNaN(pctVal)) {
      if (pctVal >= 85) {
        bg = EXCEL_PALETTE.oeeGreenBg;
        fontColor = EXCEL_PALETTE.oeeGreenText;
        bold = true;
      } else if (pctVal >= 65) {
        bg = EXCEL_PALETTE.oeeYellowBg;
        fontColor = EXCEL_PALETTE.oeeYellowText;
        bold = true;
      } else if (pctVal > 0) {
        bg = EXCEL_PALETTE.oeeRedBg;
        fontColor = EXCEL_PALETTE.oeeRedText;
        bold = true;
      }
    }
  }

  // 6. Temp? badge
  if (norm === "temp?" || norm === "is temp machine" || norm === "type" || norm === "machine type") {
    const str = String(rawVal || "").trim().toLowerCase();
    if (str === "yes" || str === "temp" || str.includes("temporary")) {
      bg = EXCEL_PALETTE.indigoTint;
      fontColor = EXCEL_PALETTE.indigoText;
      bold = true;
    }
  }

  return {
    fill: { fgColor: { rgb: bg } },
    font: {
      name: "Calibri",
      sz: 10,
      bold,
      color: { rgb: fontColor },
    },
    alignment: {
      vertical: "center",
      horizontal: align,
      wrapText: align === "left",
    },
    border: {
      top: thinBorder(EXCEL_PALETTE.gridBorder),
      bottom: thinBorder(EXCEL_PALETTE.gridBorder),
      left: thinBorder(EXCEL_PALETTE.gridBorder),
      right: thinBorder(EXCEL_PALETTE.gridBorder),
    },
    numFmt: numFmt || undefined,
  };
}

/**
 * Returns totals footer row cell style:
 * - Fill: #E2E8F0
 * - Font: bold #0F172A 10pt
 * - Medium top & bottom border #1E293B
 */
export function getTotalsCellStyle(
  align: "left" | "center" | "right",
  numFmt?: string
): Record<string, unknown> {
  return {
    fill: { fgColor: { rgb: EXCEL_PALETTE.dividerBorder } },
    font: {
      name: "Calibri",
      sz: 10,
      bold: true,
      color: { rgb: EXCEL_PALETTE.darkSlate },
    },
    alignment: {
      vertical: "center",
      horizontal: align,
    },
    border: {
      top: mediumBorder(EXCEL_PALETTE.navySlate),
      bottom: mediumBorder(EXCEL_PALETTE.navySlate),
      left: thinBorder(EXCEL_PALETTE.kpiBorder),
      right: thinBorder(EXCEL_PALETTE.kpiBorder),
    },
    numFmt: numFmt || undefined,
  };
}

// ============================================================================
// REUSABLE STYLED WORKSHEET BUILDER
// ============================================================================

export interface StyledWorksheetSection {
  sectionTitle?: string;
  headers?: string[];
  rows: (string | number)[][];
  totalsRow?: (string | number)[];
}

export interface StyledWorksheetOptions {
  title: string;
  metadata?: Array<{ label: string; value: string | number } | [string, string | number]>;
  kpiStrip?: Array<{ label: string; value: string | number }>;
  sectionTitle?: string;
  headers?: string[];
  rows?: (string | number)[][];
  totalsRow?: (string | number)[];
  extraSections?: StyledWorksheetSection[];
  dataMerges?: Array<{ startRowIndex: number; endRowIndex: number; colIndex: number }>;
  rowStyleHints?: Record<number, "group_header" | "group_subtotal">;
}

/**
 * Constructs a fully formatted, executive-styled XLSX.WorkSheet:
 * 1. Merged Title Banner (#1E293B, bold white 13pt, height 28)
 * 2. Metadata Info Box (#F8FAFC, bold #475569 labels, medium #64748B outer border)
 * 3. Compact 2-row boxed KPI strip (#E2E8F0 header + large 11pt values)
 * 4. Blank spacer row (height 12)
 * 5. Table Section Header Banner (#E2E8F0, thick bottom border #1E293B, height 22)
 * 6. Color-coded Main Table Header Row (semantic fills, white bold 10pt, height 26)
 * 7. Zebra data rows (10pt, thin grid, semantic highlights, height 19)
 * 8. Summary Totals Row (#E2E8F0, medium top/bottom border, height 22)
 * 9. Auto-fit column widths & freeze panes
 */
export function buildStyledWorksheet(options: StyledWorksheetOptions): XLSXTypes.WorkSheet {
  const XLSX = getLoadedXlsx();
  const ws: XLSXTypes.WorkSheet = {};
  const merges: XLSXTypes.Range[] = [];
  const rowHeights: Array<{ hpt: number }> = [];

  // Determine total column span
  const candidateHeaderLen = options.headers?.length || 0;
  const candidateExtraLen = Math.max(
    0,
    ...(options.extraSections || []).map((s) => s.headers?.length || (s.rows[0]?.length ?? 0))
  );
  const candidateKpiLen = options.kpiStrip?.length || 0;
  const totalCols = Math.max(candidateHeaderLen, candidateExtraLen, candidateKpiLen, 6);

  let currRow = 0;

  // --------------------------------------------------------------------------
  // 1. Title Banner Row (Merged A1 to totalCols - 1)
  // --------------------------------------------------------------------------
  merges.push({ s: { r: currRow, c: 0 }, e: { r: currRow, c: totalCols - 1 } });
  rowHeights.push({ hpt: 28 });

  for (let c = 0; c < totalCols; c++) {
    const addr = XLSX.utils.encode_cell({ r: currRow, c });
    ws[addr] = {
      v: c === 0 ? options.title.toUpperCase() : "",
      t: "s",
      s: {
        fill: { fgColor: { rgb: EXCEL_PALETTE.navySlate } },
        font: { name: "Calibri", sz: 13, bold: true, color: { rgb: EXCEL_PALETTE.white } },
        alignment: { vertical: "center", horizontal: "left" },
        border: {
          top: mediumBorder(EXCEL_PALETTE.darkSlate),
          bottom: mediumBorder(EXCEL_PALETTE.darkSlate),
          left: c === 0 ? mediumBorder(EXCEL_PALETTE.darkSlate) : undefined,
          right: c === totalCols - 1 ? mediumBorder(EXCEL_PALETTE.darkSlate) : undefined,
        },
      },
    };
  }
  currRow++;

  // --------------------------------------------------------------------------
  // 2. Metadata / Active Filters Block (Distinct Info Box)
  // --------------------------------------------------------------------------
  const rawMeta = options.metadata || [];
  const metaItems: Array<{ label: string; value: string | number }> = rawMeta.map((m) =>
    Array.isArray(m) ? { label: String(m[0]), value: m[1] } : m
  );

  if (metaItems.length > 0) {
    const useTwoColumnPairs = totalCols >= 8 && metaItems.length >= 2;
    const midCol = Math.floor(totalCols / 2);

    // Group items into rows
    const metaRowPairs: Array<Array<{ label: string; value: string | number }>> = [];
    if (useTwoColumnPairs) {
      for (let i = 0; i < metaItems.length; i += 2) {
        const pair = [metaItems[i]];
        if (i + 1 < metaItems.length) pair.push(metaItems[i + 1]);
        metaRowPairs.push(pair);
      }
    } else {
      metaItems.forEach((it) => metaRowPairs.push([it]));
    }

    const totalMetaRows = metaRowPairs.length;

    metaRowPairs.forEach((pair, rIdx) => {
      rowHeights.push({ hpt: 20 });
      const isFirst = rIdx === 0;
      const isLast = rIdx === totalMetaRows - 1 && (!options.kpiStrip || options.kpiStrip.length === 0);

      if (useTwoColumnPairs) {
        // Pair 1
        const it1 = pair[0];
        merges.push({ s: { r: currRow, c: 1 }, e: { r: currRow, c: midCol - 1 } });
        // Pair 2 (if present)
        if (pair[1]) {
          merges.push({ s: { r: currRow, c: midCol + 1 }, e: { r: currRow, c: totalCols - 1 } });
        } else {
          merges.push({ s: { r: currRow, c: midCol }, e: { r: currRow, c: totalCols - 1 } });
        }

        for (let c = 0; c < totalCols; c++) {
          let cellVal = "";
          let isLabel = false;

          if (c === 0) {
            cellVal = `${it1.label}:`;
            isLabel = true;
          } else if (c === 1) {
            cellVal = String(it1.value ?? "");
          } else if (c === midCol) {
            if (pair[1]) {
              cellVal = `${pair[1].label}:`;
              isLabel = true;
            }
          } else if (c === midCol + 1 && pair[1]) {
            cellVal = String(pair[1].value ?? "");
          }

          const addr = XLSX.utils.encode_cell({ r: currRow, c });
          ws[addr] = {
            v: cellVal,
            t: "s",
            s: {
              fill: { fgColor: { rgb: EXCEL_PALETTE.softBg } },
              font: {
                name: "Calibri",
                sz: 10,
                bold: isLabel,
                color: { rgb: isLabel ? EXCEL_PALETTE.mutedSlate : EXCEL_PALETTE.darkSlate },
              },
              alignment: { vertical: "center", horizontal: "left" },
              border: {
                top: isFirst ? mediumBorder(EXCEL_PALETTE.borderSlate) : thinBorder(EXCEL_PALETTE.dividerBorder),
                bottom: isLast ? mediumBorder(EXCEL_PALETTE.borderSlate) : thinBorder(EXCEL_PALETTE.dividerBorder),
                left: c === 0 ? mediumBorder(EXCEL_PALETTE.borderSlate) : undefined,
                right: c === totalCols - 1 ? mediumBorder(EXCEL_PALETTE.borderSlate) : undefined,
              },
            },
          };
        }
      } else {
        // Single pair per row
        const it = pair[0];
        merges.push({ s: { r: currRow, c: 1 }, e: { r: currRow, c: totalCols - 1 } });

        for (let c = 0; c < totalCols; c++) {
          const cellVal = c === 0 ? `${it.label}:` : c === 1 ? String(it.value ?? "") : "";
          const isLabel = c === 0;

          const addr = XLSX.utils.encode_cell({ r: currRow, c });
          ws[addr] = {
            v: cellVal,
            t: "s",
            s: {
              fill: { fgColor: { rgb: EXCEL_PALETTE.softBg } },
              font: {
                name: "Calibri",
                sz: 10,
                bold: isLabel,
                color: { rgb: isLabel ? EXCEL_PALETTE.mutedSlate : EXCEL_PALETTE.darkSlate },
              },
              alignment: { vertical: "center", horizontal: "left" },
              border: {
                top: isFirst ? mediumBorder(EXCEL_PALETTE.borderSlate) : thinBorder(EXCEL_PALETTE.dividerBorder),
                bottom: isLast ? mediumBorder(EXCEL_PALETTE.borderSlate) : thinBorder(EXCEL_PALETTE.dividerBorder),
                left: c === 0 ? mediumBorder(EXCEL_PALETTE.borderSlate) : undefined,
                right: c === totalCols - 1 ? mediumBorder(EXCEL_PALETTE.borderSlate) : undefined,
              },
            },
          };
        }
      }
      currRow++;
    });
  }

  // --------------------------------------------------------------------------
  // 3. Compact Summary KPI Strip (2 rows: Header + Large 11pt Value)
  // --------------------------------------------------------------------------
  if (options.kpiStrip && options.kpiStrip.length > 0) {
    const kpis = options.kpiStrip;
    const colsPerKpi = Math.max(1, Math.floor(totalCols / kpis.length));

    // KPI Header Row
    rowHeights.push({ hpt: 20 });
    const kpiHeaderRow = currRow;
    currRow++;

    // KPI Value Row
    rowHeights.push({ hpt: 24 });
    const kpiValRow = currRow;
    currRow++;

    kpis.forEach((kpi, kIdx) => {
      const startC = kIdx * colsPerKpi;
      const endC = kIdx === kpis.length - 1 ? totalCols - 1 : (kIdx + 1) * colsPerKpi - 1;

      if (endC > startC) {
        merges.push({ s: { r: kpiHeaderRow, c: startC }, e: { r: kpiHeaderRow, c: endC } });
        merges.push({ s: { r: kpiValRow, c: startC }, e: { r: kpiValRow, c: endC } });
      }

      for (let c = startC; c <= endC; c++) {
        // Header cell
        const hAddr = XLSX.utils.encode_cell({ r: kpiHeaderRow, c });
        ws[hAddr] = {
          v: c === startC ? kpi.label : "",
          t: "s",
          s: {
            fill: { fgColor: { rgb: EXCEL_PALETTE.dividerBorder } },
            font: { name: "Calibri", sz: 9, bold: true, color: { rgb: EXCEL_PALETTE.mutedSlate } },
            alignment: { vertical: "center", horizontal: "center" },
            border: {
              top: mediumBorder(EXCEL_PALETTE.borderSlate),
              bottom: thinBorder(EXCEL_PALETTE.kpiBorder),
              left: c === startC ? thinBorder(EXCEL_PALETTE.kpiBorder) : undefined,
              right: c === endC ? thinBorder(EXCEL_PALETTE.kpiBorder) : undefined,
            },
          },
        };

        // Value cell
        const vAddr = XLSX.utils.encode_cell({ r: kpiValRow, c });
        ws[vAddr] = {
          v: c === startC ? kpi.value : "",
          t: typeof kpi.value === "number" ? "n" : "s",
          s: {
            fill: { fgColor: { rgb: EXCEL_PALETTE.white } },
            font: { name: "Calibri", sz: 11, bold: true, color: { rgb: EXCEL_PALETTE.darkSlate } },
            alignment: { vertical: "center", horizontal: "center" },
            border: {
              top: thinBorder(EXCEL_PALETTE.kpiBorder),
              bottom: mediumBorder(EXCEL_PALETTE.borderSlate),
              left: c === startC ? thinBorder(EXCEL_PALETTE.kpiBorder) : undefined,
              right: c === endC ? thinBorder(EXCEL_PALETTE.kpiBorder) : undefined,
            },
          },
        };
      }
    });
  }

  // Helper to render a table block (Section Header, Table Headers, Rows, Totals)
  let freezeHeaderRowIdx = -1;

  const renderSectionBlock = (section: {
    sectionTitle?: string;
    headers?: string[];
    rows: (string | number)[][];
    totalsRow?: (string | number)[];
    isMainTable?: boolean;
  }) => {
    // 1. Clean blank spacer row (height 12)
    rowHeights.push({ hpt: 12 });
    currRow++;

    const secHeaders = section.headers || [];
    const secCols = Math.max(secHeaders.length, totalCols);

    // 2. Section Header Banner
    if (section.sectionTitle) {
      merges.push({ s: { r: currRow, c: 0 }, e: { r: currRow, c: secCols - 1 } });
      rowHeights.push({ hpt: 22 });

      for (let c = 0; c < secCols; c++) {
        const addr = XLSX.utils.encode_cell({ r: currRow, c });
        ws[addr] = {
          v: c === 0 ? section.sectionTitle.toUpperCase() : "",
          t: "s",
          s: {
            fill: { fgColor: { rgb: EXCEL_PALETTE.dividerBorder } },
            font: { name: "Calibri", sz: 10.5, bold: true, color: { rgb: EXCEL_PALETTE.darkSlate } },
            alignment: { vertical: "center", horizontal: "left" },
            border: {
              top: thinBorder(EXCEL_PALETTE.gridBorder),
              bottom: thickBorder(EXCEL_PALETTE.navySlate), // Thick bottom border makes start of table unmistakable
              left: thinBorder(EXCEL_PALETTE.gridBorder),
              right: thinBorder(EXCEL_PALETTE.gridBorder),
            },
          },
        };
      }
      currRow++;
    }

    // 3. Color-Coded Header Row
    if (secHeaders.length > 0) {
      rowHeights.push({ hpt: 26 });
      if (section.isMainTable && freezeHeaderRowIdx === -1) {
        freezeHeaderRowIdx = currRow + 1; // Freeze panes immediately below this header
      }

      secHeaders.forEach((h, c) => {
        const { fillRgb, fontRgb } = getHeaderStyleColors(h);
        const addr = XLSX.utils.encode_cell({ r: currRow, c });
        ws[addr] = {
          v: h,
          t: "s",
          s: {
            fill: { fgColor: { rgb: fillRgb } },
            font: { name: "Calibri", sz: 10, bold: true, color: { rgb: fontRgb } },
            alignment: { vertical: "center", horizontal: "center", wrapText: true },
            border: {
              top: thinBorder("475569"),
              bottom: mediumBorder(EXCEL_PALETTE.darkSlate),
              left: thinBorder("475569"),
              right: thinBorder("475569"),
            },
          },
        };
      });
      currRow++;
    }

    // 4. Data Rows (Zebra + Semantic Tints)
    if (section.isMainTable && options.dataMerges && options.dataMerges.length > 0) {
      options.dataMerges.forEach((dm) => {
        merges.push({
          s: { r: currRow + dm.startRowIndex, c: dm.colIndex },
          e: { r: currRow + dm.endRowIndex, c: dm.colIndex },
        });
      });
    }

    section.rows.forEach((row, rIdx) => {
      const hint = section.isMainTable ? options.rowStyleHints?.[rIdx] : undefined;
      rowHeights.push({ hpt: hint === "group_header" ? 21 : hint === "group_subtotal" ? 20 : 19 });

      row.forEach((val, c) => {
        const headerName = secHeaders[c] || "";
        const align = getColumnAlignment(headerName);
        const numFmt = getNumberFormat(headerName, val);
        let style = getDataCellStyle(headerName, val, rIdx, align, numFmt);

        if (hint === "group_header") {
          style = {
            fill: { fgColor: { rgb: EXCEL_PALETTE.dividerBorder } },
            font: { name: "Calibri", sz: 10, bold: true, color: { rgb: EXCEL_PALETTE.darkSlate } },
            alignment: { vertical: "center", horizontal: c === 0 ? "left" : align },
            border: {
              top: mediumBorder(EXCEL_PALETTE.borderSlate),
              bottom: thinBorder(EXCEL_PALETTE.kpiBorder),
              left: thinBorder(EXCEL_PALETTE.gridBorder),
              right: thinBorder(EXCEL_PALETTE.gridBorder),
            },
            numFmt: numFmt || undefined,
          };
        } else if (hint === "group_subtotal") {
          style = {
            fill: { fgColor: { rgb: EXCEL_PALETTE.softBg } },
            font: { name: "Calibri", sz: 9.5, bold: true, color: { rgb: EXCEL_PALETTE.darkSlate } },
            alignment: { vertical: "center", horizontal: align },
            border: {
              top: thinBorder(EXCEL_PALETTE.borderSlate),
              bottom: mediumBorder(EXCEL_PALETTE.borderSlate),
              left: thinBorder(EXCEL_PALETTE.gridBorder),
              right: thinBorder(EXCEL_PALETTE.gridBorder),
            },
            numFmt: numFmt || undefined,
          };
        }

        const addr = XLSX.utils.encode_cell({ r: currRow, c });
        ws[addr] = {
          v: val,
          t: typeof val === "number" ? "n" : "s",
          s: style,
        };
      });
      currRow++;
    });

    // 5. Totals Footer Row
    if (section.totalsRow && section.totalsRow.length > 0) {
      rowHeights.push({ hpt: 22 });

      section.totalsRow.forEach((val, c) => {
        const headerName = secHeaders[c] || "";
        const align = getColumnAlignment(headerName);
        const numFmt = getNumberFormat(headerName, val);
        const style = getTotalsCellStyle(align, numFmt);

        const addr = XLSX.utils.encode_cell({ r: currRow, c });
        ws[addr] = {
          v: val,
          t: typeof val === "number" ? "n" : "s",
          s: style,
        };
      });
      currRow++;
    }
  };

  // Render extra sections first (if any)
  if (options.extraSections && options.extraSections.length > 0) {
    options.extraSections.forEach((sec) => renderSectionBlock(sec));
  }

  // Render main data table
  if (options.headers && options.headers.length > 0) {
    renderSectionBlock({
      sectionTitle: options.sectionTitle || "MAIN DATA TABLE",
      headers: options.headers,
      rows: options.rows || [],
      totalsRow: options.totalsRow,
      isMainTable: true,
    });
  }

  // Set range
  ws["!ref"] = XLSX.utils.encode_range({
    s: { r: 0, c: 0 },
    e: { r: Math.max(currRow - 1, 0), c: totalCols - 1 },
  });
  ws["!merges"] = merges;
  ws["!rows"] = rowHeights;

  // Auto-fit column widths (min 10, max 36, +3 padding)
  const cols: Array<{ wch: number }> = [];
  for (let c = 0; c < totalCols; c++) {
    let maxLen = 10;
    // Check main headers
    if (options.headers && options.headers[c]) {
      maxLen = Math.max(maxLen, String(options.headers[c]).length);
    }
    // Check main rows
    if (options.rows) {
      for (let r = 0; r < Math.min(options.rows.length, 150); r++) {
        const v = options.rows[r]?.[c];
        if (v !== undefined && v !== null) {
          maxLen = Math.max(maxLen, String(v).length);
        }
      }
    }
    // Check totals
    if (options.totalsRow && options.totalsRow[c]) {
      maxLen = Math.max(maxLen, String(options.totalsRow[c]).length);
    }

    cols.push({ wch: Math.min(maxLen + 3, 38) });
  }
  ws["!cols"] = cols;

  // Set freeze panes on main table header
  if (freezeHeaderRowIdx > 0) {
    ws["!views"] = [{ state: "frozen", ySplit: freezeHeaderRowIdx }];
  }

  return ws;
}

// ============================================================================
// FORMATTERS & DATA ROW UTILITIES (PowerBI & Analytics Schema)
// ============================================================================

/**
 * Formats a MachineShiftRow to match the vw_powerbi_shift_logs schema:
 * includes cycle time, total working minutes, breakdown category minutes & percentages.
 */
export function formatRowForExport(row: MachineShiftRow): Record<string, string | number> {
  const totalWorking = Number(row.totalWorkingMinutes) || 1305;
  const noDisc = Number((Number(row.breakdown?.noDisc) || 0).toFixed(2));
  const change = Number((Number(row.breakdown?.change) || 0).toFixed(2));
  const toolFixing = Number((Number(row.breakdown?.toolFixing) || 0).toFixed(2));
  const power = Number((Number(row.breakdown?.power) || 0).toFixed(2));
  const operator = Number((Number(row.breakdown?.operator) || 0).toFixed(2));
  const machineBreakdown = Number((Number(row.breakdown?.machineBreakdown) || 0).toFixed(2));
  const fixProgSettings = Number((Number(row.breakdown?.fixProgSettings) || 0).toFixed(2));
  const reworkBd = Number((Number(row.breakdown?.rework) || 0).toFixed(2));
  const miscellaneous = Number((Number(row.breakdown?.miscellaneous) || 0).toFixed(2));
  const totalBd = Number(
    (noDisc + change + toolFixing + power + operator + machineBreakdown + fixProgSettings + reworkBd + miscellaneous).toFixed(2)
  );

  const eff =
    Number(row.stdOutput) > 0
      ? Math.round(((Number(row.actualOutput) || 0) / Number(row.stdOutput)) * 100)
      : 0;

  const noDiscPct =
    row.breakdownPct?.noDiscPct ??
    Number(((noDisc / totalWorking) * 100).toFixed(2));
  const changePct =
    row.breakdownPct?.changePct ??
    Number(((change / totalWorking) * 100).toFixed(2));
  const toolFixingPct =
    row.breakdownPct?.toolFixingPct ??
    Number(((toolFixing / totalWorking) * 100).toFixed(2));
  const powerPct =
    row.breakdownPct?.powerPct ??
    Number(((power / totalWorking) * 100).toFixed(2));
  const operatorPct =
    row.breakdownPct?.operatorPct ??
    Number(((operator / totalWorking) * 100).toFixed(2));
  const machineBdPct =
    row.breakdownPct?.machineBreakdownPct ??
    Number(((machineBreakdown / totalWorking) * 100).toFixed(2));
  const fixProgPct =
    row.breakdownPct?.fixProgSettingsPct ??
    Number(((fixProgSettings / totalWorking) * 100).toFixed(2));
  const reworkPct =
    row.breakdownPct?.reworkPct ??
    Number(((reworkBd / totalWorking) * 100).toFixed(2));
  const miscPct =
    row.breakdownPct?.miscellaneousPct ??
    Number(((miscellaneous / totalWorking) * 100).toFixed(2));
  const totalBdPct =
    row.breakdownPct?.totalBdPct ??
    Number(((totalBd / totalWorking) * 100).toFixed(2));

  return {
    "Date": formatDisplayDate(row.date),
    "Shift": row.shift,
    "Line": row.line || "Line 1",
    "Sr No": row.srNo,
    "Run No": row.runNo || 1,
    "Is Temp Machine": Boolean(row.isTempMachine || row.machineId?.startsWith("temp_")) ? "Yes" : "No",
    "Machine ID": row.machineId,
    "Machine Name": row.machineName,
    "Operator Name": row.operatorName || "",
    "Item ID": row.itemId || "",
    "Item Name": row.itemName || "",
    "Operation": row.operation || "",
    "Cycle Time": Number(row.cycleTime) || 0,
    "Total Working Mins": totalWorking,
    "Std Output": Number(row.stdOutput) || 0,
    "Actual Output": Number(row.actualOutput) || 0,
    "Efficiency %": eff,
    "NO/DISC (mins)": noDisc,
    "TOOL CHANGE (mins)": change,
    "TOOL FIXING (mins)": toolFixing,
    "POWER (mins)": power,
    "OPERATOR (mins)": operator,
    "BREAK DOWN (mins)": machineBreakdown,
    "FIX/PROG (mins)": fixProgSettings,
    "REWORK (mins)": reworkBd,
    "MISCELLANEOUS (mins)": miscellaneous,
    "Total BD Mins": totalBd,
    "NO/DISC %": noDiscPct,
    "TOOL CHANGE %": changePct,
    "TOOL FIXING %": toolFixingPct,
    "POWER %": powerPct,
    "OPERATOR %": operatorPct,
    "BREAK DOWN %": machineBdPct,
    "FIX/PROG %": fixProgPct,
    "REWORK %": reworkPct,
    "MISCELLANEOUS %": miscPct,
    "Total BD %": totalBdPct,
    "Remarks": row.remarks || "",
  };
}

const OEE_FORMULA_NOTE =
  "Availability = (Total Time − Power − Break Down) / Total Time | Productivity = (Actual × CT) / Available Time | Quality = Good Output / Actual Output (100% if Pending QC) | OEE = Availability × Productivity × Quality";

function formatProdExcel(pct: number | null | undefined): string {
  return pct !== null && pct !== undefined && Number.isFinite(pct) ? `${pct}%` : "–";
}

function formatEnrichedLogRow(r: EnrichedAnalyticsRow): (string | number)[] {
  const ct = Number(r.cycleTime) || 0;
  const ot = Math.max(0, Number(r.overtimeMinutes) || 0);
  const std = Number(r.stdOutput) || 0;
  const act = Number(r.actualOutput) || 0;
  const good = r.goodOutput !== undefined ? Number(r.goodOutput) : act;
  const planned = Number((Number(r.allocatedPlannedMinutes) || 0).toFixed(1));
  const oper = Number((Number(r.operatingMinutes) || 0).toFixed(1));
  const planPct = std > 0 ? Number(((act / std) * 100).toFixed(1)) : 0;

  const noDisc = Number((Number(r.breakdown?.noDisc) || 0).toFixed(2));
  const change = Number((Number(r.breakdown?.change) || 0).toFixed(2));
  const toolFixing = Number((Number(r.breakdown?.toolFixing) || 0).toFixed(2));
  const power = Number((Number(r.breakdown?.power) || 0).toFixed(2));
  const operator = Number((Number(r.breakdown?.operator) || 0).toFixed(2));
  const bd = Number((Number(r.breakdown?.machineBreakdown) || 0).toFixed(2));
  const fix = Number((Number(r.breakdown?.fixProgSettings) || 0).toFixed(2));
  const reworkBd = Number((Number(r.breakdown?.rework) || 0).toFixed(2));
  const misc = Number((Number(r.breakdown?.miscellaneous) || 0).toFixed(2));
  const totalBd = Number((noDisc + change + toolFixing + power + operator + bd + fix + reworkBd + misc).toFixed(2));

  const rowMetrics = calculateOeeMetrics([r]);

  return [
    formatDisplayDate(r.date),
    r.shift,
    r.line || "Line 1",
    r.machineName || r.machineId,
    r.machineId,
    r.isTempMachine ? "TEMP" : "Perm",
    r.runNo || 1,
    r.operatorName || "",
    r.itemName || "",
    r.itemId || "",
    r.operation || "",
    ct,
    ot,
    planned,
    oper,
    std,
    act,
    good,
    `${planPct}%`,
    noDisc,
    change,
    toolFixing,
    power,
    operator,
    bd,
    fix,
    reworkBd,
    misc,
    totalBd,
    `${rowMetrics.availabilityPct}%`,
    formatProdExcel(rowMetrics.productivityPctDisplay),
    `${rowMetrics.qualityPct}%`,
    `${rowMetrics.oeePct}%`,
    r.remarks || "",
  ];
}

export function sanitizeSheetName(name: string, usedNames?: Set<string>): string {
  let clean = (name || "Sheet")
    .replace(/[\\/?*[\]:]/g, "_")
    .trim()
    .slice(0, 31);
  if (!clean) clean = "Sheet";

  if (!usedNames) return clean;

  let candidate = clean;
  let counter = 2;
  while (usedNames.has(candidate)) {
    const suffix = `_${counter}`;
    const maxBaseLen = 31 - suffix.length;
    candidate = `${clean.slice(0, maxBaseLen)}${suffix}`;
    counter++;
  }
  usedNames.add(candidate);
  return candidate;
}

export function sanitizeFileName(name: string): string {
  return (name || "Export")
    .replace(/[\\/:*?"<>|\s]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export interface ActiveFiltersMetadata {
  reportTitle?: string;
  fromDate: string;
  toDate: string;
  line?: string;
  shift?: string;
  group?: string;
  product?: string;
  machine?: string;
  operator?: string;
  includeTemp?: boolean;
  tempOnly?: boolean;
  splitOnly?: boolean;
  otOnly?: boolean;
  exportedAt?: string;
}

const formatDateRangeValue = (fromDate: string, toDate: string): string =>
  formatDisplayDateRange(fromDate, toDate);

const formatDateRangeFileTag = (fromDate: string, toDate: string): string =>
  fromDate && toDate && fromDate === toDate ? fromDate : `${fromDate}_to_${toDate}`;

export function buildFilterMetadataRows(filters: ActiveFiltersMetadata): (string | number)[][] {
  const rows: (string | number)[][] = [];

  if (filters.reportTitle) {
    rows.push(["REPORT TITLE", filters.reportTitle]);
  }
  rows.push([
    filters.fromDate && filters.toDate && filters.fromDate === filters.toDate
      ? "DATE"
      : "DATE RANGE",
    formatDateRangeValue(filters.fromDate, filters.toDate),
  ]);
  rows.push(["LINE FILTER", filters.line && filters.line !== "all" ? filters.line : "All Lines"]);
  rows.push(["SHIFT FILTER", filters.shift && filters.shift !== "all" ? filters.shift : "All Shifts"]);
  if (filters.group && filters.group !== "all") {
    rows.push(["ITEM GROUP FILTER", filters.group]);
  }
  if (filters.product && filters.product !== "all") {
    rows.push(["PRODUCT FILTER", filters.product]);
  }
  if (filters.machine && filters.machine !== "all") {
    rows.push(["MACHINE FILTER", filters.machine]);
  }
  if (filters.operator && filters.operator !== "all") {
    rows.push(["OPERATOR FILTER", filters.operator]);
  }

  const toggles: string[] = [];
  if (filters.tempOnly) toggles.push("TEMP Only");
  else if (filters.includeTemp === false) toggles.push("Permanent Only (No TEMP)");
  else toggles.push("Include TEMP");

  if (filters.splitOnly) toggles.push("Split Runs Only");
  if (filters.otOnly) toggles.push("OT Only");

  rows.push(["TOGGLES / MODES", toggles.join(", ")]);
  rows.push(["EXPORTED AT", filters.exportedAt || new Date().toLocaleString()]);
  rows.push([]);

  return rows;
}

export function buildFilterMetadataList(filters: ActiveFiltersMetadata): Array<{ label: string; value: string | number }> {
  const list: Array<{ label: string; value: string | number }> = [];

  list.push({
    label:
      filters.fromDate && filters.toDate && filters.fromDate === filters.toDate
        ? "DATE"
        : "DATE RANGE",
    value: formatDateRangeValue(filters.fromDate, filters.toDate),
  });
  list.push({
    label: "LINE FILTER",
    value: filters.line && filters.line !== "all" ? filters.line : "All Lines",
  });
  list.push({
    label: "SHIFT FILTER",
    value: filters.shift && filters.shift !== "all" ? filters.shift : "All Shifts",
  });

  if (filters.group && filters.group !== "all") {
    list.push({ label: "ITEM GROUP FILTER", value: filters.group });
  }
  if (filters.product && filters.product !== "all") {
    list.push({ label: "PRODUCT FILTER", value: filters.product });
  }
  if (filters.machine && filters.machine !== "all") {
    list.push({ label: "MACHINE FILTER", value: filters.machine });
  }
  if (filters.operator && filters.operator !== "all") {
    list.push({ label: "OPERATOR FILTER", value: filters.operator });
  }

  const toggles: string[] = [];
  if (filters.tempOnly) toggles.push("TEMP Only");
  else if (filters.includeTemp === false) toggles.push("Permanent Only (No TEMP)");
  else toggles.push("Include TEMP");

  if (filters.splitOnly) toggles.push("Split Runs Only");
  if (filters.otOnly) toggles.push("OT Only");

  list.push({ label: "TOGGLES / MODES", value: toggles.join(", ") });
  list.push({ label: "OEE FORMULA", value: OEE_FORMULA_NOTE });
  list.push({ label: "EXPORTED AT", value: filters.exportedAt || new Date().toLocaleString() });

  return list;
}

// ============================================================================
// DATA BUILDERS (Line, Machine, Item & Product Matrix)
// ============================================================================

function buildLineEfficiencyData(
  rows: MachineShiftRow[],
  masterData?: MasterDataState
): { headers: string[]; data: (string | number)[][]; totals: (string | number)[] } {
  const lineNames =
    masterData?.lines && masterData.lines.length > 0
      ? masterData.lines.filter((l) => l.isActive !== false).map((l) => l.name)
      : PRODUCTION_LINES;

  const allMachines = masterData?.machines && masterData.machines.length > 0
    ? masterData.machines
    : INITIAL_MACHINES;

  const allEnriched = computeAllocatedPlannedMinutes(rows);
  const data: (string | number)[][] = [];

  let grandTotalMachines = 0;
  const grandActiveMachinesSet = new Set<string>();
  let grandStd = 0;
  let grandAct = 0;
  let grandShiftAStd = 0;
  let grandShiftAAct = 0;
  let grandShiftBStd = 0;
  let grandShiftBAct = 0;
  let grandShiftCStd = 0;
  let grandShiftCAct = 0;
  let grandBd = 0;

  for (const lineName of lineNames) {
    const lineMachines = allMachines.filter((m) => (m.line || "Line 1") === lineName);
    const totalLineMachines = lineMachines.length;
    grandTotalMachines += totalLineMachines;

    const lineRows = rows.filter((r) => (r.line || "Line 1") === lineName);
    const lineEnriched = allEnriched.filter((r) => (r.line || "Line 1") === lineName);
    const lineMetrics = calculateOeeMetrics(lineEnriched);

    const activeRows = lineRows.filter((r) => Number(r.stdOutput) > 0);

    const activeMachineIds = new Set(activeRows.map((r) => r.machineId || r.machineName));
    activeRows.forEach((r) => grandActiveMachinesSet.add(r.machineId || r.machineName));

    const lineStd = activeRows.reduce((acc, r) => acc + (Number(r.stdOutput) || 0), 0);
    const lineAct = activeRows.reduce((acc, r) => acc + (Number(r.actualOutput) || 0), 0);
    const lineVariance = lineAct - lineStd;
    const lineEff = lineStd > 0 ? Math.round((lineAct / lineStd) * 100) : 0;

    const filterShiftRows = (prefix: string) =>
      activeRows.filter((r) => (r.shift || "").toLowerCase().includes(prefix.toLowerCase()));

    const shiftARows = filterShiftRows("shift a");
    const shiftBRows = filterShiftRows("shift b");
    const shiftCRows = filterShiftRows("shift c");

    const shiftAStd = shiftARows.reduce((acc, r) => acc + (Number(r.stdOutput) || 0), 0);
    const shiftAAct = shiftARows.reduce((acc, r) => acc + (Number(r.actualOutput) || 0), 0);
    const shiftAEff = shiftAStd > 0 ? Math.round((shiftAAct / shiftAStd) * 100) : 0;

    const shiftBStd = shiftBRows.reduce((acc, r) => acc + (Number(r.stdOutput) || 0), 0);
    const shiftBAct = shiftBRows.reduce((acc, r) => acc + (Number(r.actualOutput) || 0), 0);
    const shiftBEff = shiftBStd > 0 ? Math.round((shiftBAct / shiftBStd) * 100) : 0;

    const shiftCStd = shiftCRows.reduce((acc, r) => acc + (Number(r.stdOutput) || 0), 0);
    const shiftCAct = shiftCRows.reduce((acc, r) => acc + (Number(r.actualOutput) || 0), 0);
    const shiftCEff = shiftCStd > 0 ? Math.round((shiftCAct / shiftCStd) * 100) : 0;

    const activeEffs: number[] = [];
    if (shiftAStd > 0) activeEffs.push(shiftAEff);
    if (shiftBStd > 0) activeEffs.push(shiftBEff);
    if (shiftCStd > 0) activeEffs.push(shiftCEff);
    const spread =
      activeEffs.length >= 2 ? Math.max(...activeEffs) - Math.min(...activeEffs) : 0;

    const totalBd = Number(lineRows.reduce((acc, r) => acc + calculateTotalBreakdown(r.breakdown), 0).toFixed(2));

    grandStd += lineStd;
    grandAct += lineAct;
    grandShiftAStd += shiftAStd;
    grandShiftAAct += shiftAAct;
    grandShiftBStd += shiftBStd;
    grandShiftBAct += shiftBAct;
    grandShiftCStd += shiftCStd;
    grandShiftCAct += shiftCAct;
    grandBd += totalBd;

    data.push([
      lineName,
      `${activeMachineIds.size} / ${totalLineMachines} active (${totalLineMachines > 0 ? Math.round((activeMachineIds.size / totalLineMachines) * 100) : 0}%)`,
      lineStd,
      lineAct,
      lineVariance,
      `${lineEff}%`,
      `${lineMetrics.availabilityPct}%`,
      formatProdExcel(lineMetrics.productivityPctDisplay),
      `${lineMetrics.qualityPct}%`,
      `${lineMetrics.oeePct}%`,
      shiftAStd,
      shiftAAct,
      shiftAStd > 0 ? `${shiftAEff}%` : "—",
      shiftBStd,
      shiftBAct,
      shiftBStd > 0 ? `${shiftBEff}%` : "—",
      shiftCStd,
      shiftCAct,
      shiftCStd > 0 ? `${shiftCEff}%` : "—",
      activeEffs.length >= 2 ? `${spread}%` : "—",
      totalBd,
    ]);
  }

  const plantMetrics = calculateOeeMetrics(allEnriched);
  const grandEff = grandStd > 0 ? Math.round((grandAct / grandStd) * 100) : 0;
  const grandShiftAEff = grandShiftAStd > 0 ? Math.round((grandShiftAAct / grandShiftAStd) * 100) : 0;
  const grandShiftBEff = grandShiftBStd > 0 ? Math.round((grandShiftBAct / grandShiftBStd) * 100) : 0;
  const grandShiftCEff = grandShiftCStd > 0 ? Math.round((grandShiftCAct / grandShiftCStd) * 100) : 0;

  const plantEffs: number[] = [];
  if (grandShiftAStd > 0) plantEffs.push(grandShiftAEff);
  if (grandShiftBStd > 0) plantEffs.push(grandShiftBEff);
  if (grandShiftCStd > 0) plantEffs.push(grandShiftCEff);
  const grandSpread =
    plantEffs.length >= 2 ? Math.max(...plantEffs) - Math.min(...plantEffs) : 0;

  const totals: (string | number)[] = [
    "TOTAL PLANT (ALL LINES)",
    `${grandActiveMachinesSet.size} / ${grandTotalMachines} active (${grandTotalMachines > 0 ? Math.round((grandActiveMachinesSet.size / grandTotalMachines) * 100) : 0}%)`,
    grandStd,
    grandAct,
    grandAct - grandStd,
    `${grandEff}%`,
    `${plantMetrics.availabilityPct}%`,
    formatProdExcel(plantMetrics.productivityPctDisplay),
    `${plantMetrics.qualityPct}%`,
    `${plantMetrics.oeePct}%`,
    grandShiftAStd,
    grandShiftAAct,
    grandShiftAStd > 0 ? `${grandShiftAEff}%` : "—",
    grandShiftBStd,
    grandShiftBAct,
    grandShiftBStd > 0 ? `${grandShiftBEff}%` : "—",
    grandShiftCStd,
    grandShiftCAct,
    grandShiftCStd > 0 ? `${grandShiftCEff}%` : "—",
    plantEffs.length >= 2 ? `${grandSpread}%` : "—",
    grandBd,
  ];

  const headers = [
    "Line Name",
    "Operating Machines",
    "Target (Std Pcs)",
    "Actual Output (Pcs)",
    "Variance (Pcs)",
    "Line Efficiency %",
    "Availability %",
    "Productivity %",
    "Quality %",
    "OEE %",
    "Shift A Target",
    "Shift A Actual",
    "Shift A Eff %",
    "Shift B Target",
    "Shift B Actual",
    "Shift B Eff %",
    "Shift C Target",
    "Shift C Actual",
    "Shift C Eff %",
    "Shift Spread %",
    "Total Downtime (mins)",
  ];

  return { headers, data, totals };
}

function buildMachineEfficiencyData(
  rows: MachineShiftRow[],
  masterData?: MasterDataState
): { headers: string[]; data: (string | number)[][] } {
  const allMachines = masterData?.machines && masterData.machines.length > 0
    ? masterData.machines
    : INITIAL_MACHINES;

  const allEnriched = computeAllocatedPlannedMinutes(rows);
  const baseMachineIds = new Set(allMachines.map((m) => m.id));
  const tempMachinesMap = new Map<
    string,
    { id: string; name: string; code: string; line: string; isTemp: boolean }
  >();

  for (const r of rows) {
    const isTemp = Boolean(
      r.isTempMachine ||
      r.machineId?.startsWith("temp_") ||
      !baseMachineIds.has(r.machineId)
    );
    if (isTemp && r.machineId && !tempMachinesMap.has(r.machineId)) {
      tempMachinesMap.set(r.machineId, {
        id: r.machineId,
        name: `${r.machineName || "Temp Machine"} (Temp)`,
        code: r.machineCode || "TEMP",
        line: r.line || "Line 1",
        isTemp: true,
      });
    }
  }

  const combinedMachines = [
    ...allMachines.map((m) => ({ ...m, isTemp: false })),
    ...Array.from(tempMachinesMap.values()),
  ];

  const headers = [
    "Machine Name",
    "Code",
    "Line",
    "Status",
    "Shifts Operated",
    "Scheduled Target (Std)",
    "Actual Output (Pcs)",
    "Variance",
    "Machine Efficiency %",
    "Availability %",
    "Productivity %",
    "Quality %",
    "OEE %",
    "Shift A Output",
    "Shift A Eff %",
    "Shift B Output",
    "Shift B Eff %",
    "Shift C Output",
    "Shift C Eff %",
    "Best / Worst Shift",
    "Shift Spread %",
    "Downtime (mins)",
  ];

  const data = combinedMachines.map((m) => {
    const machLogs = rows.filter(
      (r) => r.machineId === m.id || (!m.isTemp && r.machineName === m.name)
    );
    const activeLogs = machLogs.filter((r) => Number(r.stdOutput) > 0);

    const std = activeLogs.reduce((acc, r) => acc + (Number(r.stdOutput) || 0), 0);
    const act = activeLogs.reduce((acc, r) => acc + (Number(r.actualOutput) || 0), 0);
    const downtime = Number(machLogs.reduce((acc, r) => acc + calculateTotalBreakdown(r.breakdown), 0).toFixed(2));
    const eff = std > 0 ? Math.round((act / std) * 100) : 0;

    const filterShift = (prefix: string) =>
      activeLogs.filter((r) => (r.shift || "").toLowerCase().includes(prefix.toLowerCase()));

    const shiftA = filterShift("shift a");
    const shiftB = filterShift("shift b");
    const shiftC = filterShift("shift c");

    const aStd = shiftA.reduce((acc, r) => acc + (Number(r.stdOutput) || 0), 0);
    const aAct = shiftA.reduce((acc, r) => acc + (Number(r.actualOutput) || 0), 0);
    const aEff = aStd > 0 ? `${Math.round((aAct / aStd) * 100)}%` : "—";

    const bStd = shiftB.reduce((acc, r) => acc + (Number(r.stdOutput) || 0), 0);
    const bAct = shiftB.reduce((acc, r) => acc + (Number(r.actualOutput) || 0), 0);
    const bEff = bStd > 0 ? `${Math.round((bAct / bStd) * 100)}%` : "—";

    const cStd = shiftC.reduce((acc, r) => acc + (Number(r.stdOutput) || 0), 0);
    const cAct = shiftC.reduce((acc, r) => acc + (Number(r.actualOutput) || 0), 0);
    const cEff = cStd > 0 ? `${Math.round((cAct / cStd) * 100)}%` : "—";

    const activeShifts: { name: string; eff: number }[] = [];
    if (aStd > 0) activeShifts.push({ name: "Shift A", eff: Math.round((aAct / aStd) * 100) });
    if (bStd > 0) activeShifts.push({ name: "Shift B", eff: Math.round((bAct / bStd) * 100) });
    if (cStd > 0) activeShifts.push({ name: "Shift C", eff: Math.round((cAct / cStd) * 100) });

    const shiftsOperatedText = `${activeShifts.length} / 3 shifts`;

    let bestWorstText = "—";
    let shiftSpreadText = "—";
    if (activeShifts.length >= 2) {
      activeShifts.sort((x, y) => y.eff - x.eff);
      const best = activeShifts[0];
      const worst = activeShifts[activeShifts.length - 1];
      const diff = best.eff - worst.eff;
      shiftSpreadText = `${diff}%`;
      bestWorstText = `Best: ${best.name} (${best.eff}%) / Worst: ${worst.name} (${worst.eff}%) [Δ ${diff}%]`;
    } else if (activeShifts.length === 1) {
      bestWorstText = `${activeShifts[0].name} only (${activeShifts[0].eff}%)`;
    }

    const machEnriched = allEnriched.filter(
      (r) => r.machineId === m.id || (!m.isTemp && r.machineName === m.name)
    );
    const machMetrics = calculateOeeMetrics(machEnriched);

    return [
      m.name,
      m.code || "",
      m.line || "Line 1",
      activeLogs.length > 0 ? "Active" : "Idle / Unassigned",
      shiftsOperatedText,
      std,
      act,
      act - std,
      std > 0 ? `${eff}%` : "—",
      machMetrics.plannedMinutes > 0 ? `${machMetrics.availabilityPct}%` : "—",
      machMetrics.plannedMinutes > 0 ? formatProdExcel(machMetrics.productivityPctDisplay) : "—",
      machMetrics.totalActual > 0 ? `${machMetrics.qualityPct}%` : "—",
      machMetrics.plannedMinutes > 0 ? `${machMetrics.oeePct}%` : "—",
      aAct,
      aEff,
      bAct,
      bEff,
      cAct,
      cEff,
      bestWorstText,
      shiftSpreadText,
      downtime,
    ];
  });

  return { headers, data };
}

function buildItemProductionData(
  rows: MachineShiftRow[],
  itemRollups?: ItemProductionRollup[],
  masterData?: MasterDataState
): { headers: string[]; data: (string | number)[][] } {
  const itemLookup = new Map<string, { id?: string; itemCode: string; itemName: string }>();
  for (const it of (masterData?.items || [])) {
    const id = (it.id ?? "").trim().toLowerCase();
    const code = (it.itemCode ?? "").trim().toLowerCase();
    const name = (it.itemName ?? "").trim().toLowerCase();
    const info = { id: it.id, itemCode: it.itemCode || "", itemName: it.itemName || "" };
    if (id.length > 0) itemLookup.set(id, info);
    if (code.length > 0) itemLookup.set(code, info);
    if (name.length > 0) itemLookup.set(name, info);
  }

  const resolve = (rawId?: string, rawCode?: string, rawName?: string) => {
    const id = (rawId ?? "").trim();
    const code = (rawCode ?? "").trim();
    const name = (rawName ?? "").trim();
    const norm = (s: string) => s.toLowerCase();
    const matched =
      (id.length > 0 ? itemLookup.get(norm(id)) : null) ||
      (code.length > 0 ? itemLookup.get(norm(code)) : null) ||
      (name.length > 0 ? itemLookup.get(norm(name)) : null);

    const itemCode = matched?.itemCode || code || (id && !id.startsWith("item_") && !id.startsWith("it_") ? id : "—");
    const itemName = matched?.itemName || name || (itemCode !== "—" ? itemCode : "Unknown Part");
    const itemId = matched?.id || id || "";
    const canonicalKey = (itemCode !== "—" ? itemCode : itemId || itemName).toLowerCase();
    return { canonicalKey, itemId, itemCode, itemName };
  };

  const map = new Map<
    string,
    {
      canonicalKey: string;
      itemId: string;
      itemCode: string;
      itemName: string;
      periodAct: number;
      periodStd: number;
      periodRework: number;
      todayQty: number;
      mtdQty: number;
      tillNowQty: number;
      tillNowStd: number;
      tillNowRework: number;
    }
  >();

  if (itemRollups && itemRollups.length > 0) {
    for (const roll of itemRollups) {
      const resolved = resolve(roll.itemId, roll.itemCode, roll.itemName);
      if (!map.has(resolved.canonicalKey)) {
        map.set(resolved.canonicalKey, {
          canonicalKey: resolved.canonicalKey,
          itemId: resolved.itemId,
          itemCode: resolved.itemCode || "—",
          itemName: resolved.itemName,
          periodAct: 0,
          periodStd: 0,
          periodRework: 0,
          todayQty: 0,
          mtdQty: 0,
          tillNowQty: 0,
          tillNowStd: 0,
          tillNowRework: 0,
        });
      }
      const entry = map.get(resolved.canonicalKey)!;
      entry.todayQty += Number(roll.todayOutput) || 0;
      entry.mtdQty += Number(roll.mtdOutput) || 0;
      entry.tillNowQty += Number(roll.tillNowOutput) || 0;
      entry.tillNowStd += Number(roll.tillNowStd) || 0;
      entry.tillNowRework += Number(roll.tillNowRework) || 0;
    }
  }

  for (const r of rows) {
    const act = Number(r.actualOutput) || 0;
    const rew = Number(r.rework) || 0;
    if (act <= 0 && rew <= 0) continue;
    const rawId = (r.itemId ?? "").trim();
    const rawName = (r.itemName ?? "").trim();
    if (rawId.length === 0 && rawName.length === 0) continue;
    const resolved = resolve(rawId, undefined, rawName);
    if (!map.has(resolved.canonicalKey)) {
      map.set(resolved.canonicalKey, {
        canonicalKey: resolved.canonicalKey,
        itemId: resolved.itemId,
        itemCode: resolved.itemCode || "—",
        itemName: resolved.itemName || "Unknown Part",
        periodAct: 0,
        periodStd: 0,
        periodRework: 0,
        todayQty: 0,
        mtdQty: 0,
        tillNowQty: 0,
        tillNowStd: 0,
        tillNowRework: 0,
      });
    }

    const entry = map.get(resolved.canonicalKey)!;
    if (entry.itemCode === "—" && resolved.itemCode !== "—") {
      entry.itemCode = resolved.itemCode;
    }
    if ((!entry.itemName || entry.itemName === "Unknown Part") && resolved.itemName) {
      entry.itemName = resolved.itemName;
    }
    entry.periodAct += Number(r.actualOutput) || 0;
    entry.periodStd += Number(r.stdOutput) || 0;
    entry.periodRework += Number(r.rework) || 0;
  }

  const allEnriched = computeAllocatedPlannedMinutes(rows);
  const headers = [
    "Part Code",
    "Item Name",
    "Selected Period Qty",
    "Today Qty",
    "Month-to-Date (MTD) Qty",
    "Total Till Now Qty",
    "Till Now Target (Std)",
    "Period Efficiency %",
    "Availability %",
    "Productivity %",
    "Quality %",
    "OEE %",
  ];

  const data = Array.from(map.values())
    .sort((a, b) => b.periodAct - a.periodAct || b.tillNowQty - a.tillNowQty)
    .map((it) => {
      const itemEnriched = allEnriched.filter(
        (r) => resolve(r.itemId, undefined, r.itemName).canonicalKey === it.canonicalKey
      );
      const itemMetrics = calculateOeeMetrics(itemEnriched);
      return [
        it.itemCode,
        it.itemName,
        it.periodAct,
        it.todayQty,
        it.mtdQty,
        it.tillNowQty,
        it.tillNowStd,
        it.periodStd > 0 ? `${Math.round((it.periodAct / it.periodStd) * 100)}%` : "—",
        itemMetrics.plannedMinutes > 0 ? `${itemMetrics.availabilityPct}%` : "—",
        itemMetrics.plannedMinutes > 0 ? formatProdExcel(itemMetrics.productivityPctDisplay) : "—",
        itemMetrics.totalActual > 0 ? `${itemMetrics.qualityPct}%` : "—",
        itemMetrics.plannedMinutes > 0 ? `${itemMetrics.oeePct}%` : "—",
      ];
    });

  return { headers, data };
}

export function buildProductLineMachineMatrixData(
  rows: MachineShiftRow[]
): Record<string, string | number>[] {
  const enriched = computeAllocatedPlannedMinutes(rows);
  const matrixItems = buildProductLineMachineMatrix(enriched);
  const result: Record<string, string | number>[] = [];

  for (const prod of matrixItems) {
    for (const m of prod.matrix) {
      result.push({
        "Product Name": prod.productName,
        "Product Code": prod.productCode || "—",
        "Line": m.line,
        "Machine Name": m.machineName,
        "Machine ID": m.machineId,
        "Machine Type": m.isTempMachine ? "TEMP" : "Permanent",
        "Operation": m.operation,
        "Split Runs Count": m.splitRunsCount,
        "Run Numbers": m.runNos.join(", "),
        "Scheduled Target (Std)": m.stdOutput,
        "Actual Output (Pcs)": m.actualOutput,
        "Good Output (Pcs)": m.goodOutput,
        "Downtime (mins)": m.breakdownMinutes,
        "Availability %": `${m.metrics.availabilityPct}%`,
        "Productivity %": formatProdExcel(m.metrics.productivityPctDisplay),
        "Quality %": `${m.metrics.qualityPct}%`,
        "OEE %": `${m.metrics.oeePct}%`,
        "Plan Achievement %": `${m.metrics.planAchievementPct}%`,
        "Latest Date": m.latestDate ? formatDisplayDate(m.latestDate) : "",
        "Latest Shift": m.latestShift,
      });
    }
  }

  return result;
}

// ============================================================================
// EXPORT ACTION 1: Shift to Excel (Daily Shift Sheet / Multi-Sheet Export)
// ============================================================================

export async function exportShiftToExcel(
  rows: MachineShiftRow[],
  dateArg?: string,
  shiftArg?: string,
  lineArg?: string,
  customFilename?: string,
  masterData?: MasterDataState,
  itemRollups?: ItemProductionRollup[]
): Promise<void> {
  if (rows && rows.length > 0) {
    try {
      const XLSX = await loadXlsx();
      const wb = XLSX.utils.book_new();
      const sampleRow = rows[0];
      const date =
        dateArg ||
        sampleRow?.date ||
        new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(
          new Date()
        );
      const shift = shiftArg || sampleRow?.shift || "Shift A (7AM-3:30PM)";
      const line = lineArg || sampleRow?.line || "All_Lines";

      const commonMeta = [
        { label: "DATE", value: formatDisplayDate(date) },
        { label: "SHIFT", value: shift },
        { label: "LINE", value: line },
        { label: "OEE FORMULA", value: OEE_FORMULA_NOTE },
        { label: "EXPORTED AT", value: new Date().toLocaleString() },
      ];

      // Sheet 1: Line & Shift Efficiency
      const lineEff = buildLineEfficiencyData(rows, masterData);
      const ws1 = buildStyledWorksheet({
        title: "Line & Shift-Wise Efficiency Matrix",
        metadata: commonMeta,
        sectionTitle: "PRODUCTION LINES EFFICIENCY & TIME BALANCING",
        headers: lineEff.headers,
        rows: lineEff.data,
        totalsRow: lineEff.totals,
      });
      XLSX.utils.book_append_sheet(wb, ws1, "Line & Shift Efficiency");

      // Sheet 2: Machine & Shift Efficiency
      const machEff = buildMachineEfficiencyData(rows, masterData);
      const ws2 = buildStyledWorksheet({
        title: "Machine & Shift-Wise Efficiency Matrix",
        metadata: commonMeta,
        sectionTitle: "MACHINE EFFICIENCY & SHIFT PERFORMANCE MATRIX",
        headers: machEff.headers,
        rows: machEff.data,
      });
      XLSX.utils.book_append_sheet(wb, ws2, "Machine Efficiency");

      // Sheet 3: Item Production Summary
      const itemProd = buildItemProductionData(rows, itemRollups, masterData);
      if (itemProd.data.length > 0) {
        const ws3 = buildStyledWorksheet({
          title: "Item Production Summary",
          metadata: commonMeta,
          sectionTitle: "MANUFACTURING QUANTITIES & OEE BY COMPONENT",
          headers: itemProd.headers,
          rows: itemProd.data,
        });
        XLSX.utils.book_append_sheet(wb, ws3, "Item Production Summary");
      }

      // Sheet 4: Product-Line-Machine Matrix
      const matrixRecords = buildProductLineMachineMatrixData(rows);
      if (matrixRecords.length > 0) {
        const matrixHeaders = Object.keys(matrixRecords[0]);
        const matrixRows = matrixRecords.map((rec) => matrixHeaders.map((h) => rec[h] ?? ""));
        const ws4 = buildStyledWorksheet({
          title: "Product-Line-Machine Matrix (Traceability & Split Runs)",
          metadata: commonMeta,
          sectionTitle: "COMPONENT-TO-MACHINE TRACEABILITY MATRIX",
          headers: matrixHeaders,
          rows: matrixRows,
        });
        XLSX.utils.book_append_sheet(wb, ws4, "Product-Line-Machine Matrix");
      }

      // Sheet 5: Shift Logs Detail (vw_powerbi_shift_logs schema)
      const formattedDetail = rows.map(formatRowForExport);
      if (formattedDetail.length > 0) {
        const detailHeaders = Object.keys(formattedDetail[0]);
        const detailRows = formattedDetail.map((rec) => detailHeaders.map((h) => rec[h] ?? ""));
        const ws5 = buildStyledWorksheet({
          title: "Shift Logs Detail (PowerBI Schema)",
          metadata: commonMeta,
          sectionTitle: "RAW SHOP-FLOOR SHIFT PRODUCTION LOGS",
          headers: detailHeaders,
          rows: detailRows,
        });
        XLSX.utils.book_append_sheet(wb, ws5, "Shift Logs Detail");
      }

      const cleanLine = line.replace(/\s+/g, "_");
      const filename = customFilename || `neco_production_report_${date}_${cleanLine}.xlsx`;

      XLSX.writeFile(wb, filename);
      return;
    } catch (err) {
      console.warn("Client XLSX export failed, falling back to API route:", err);
    }
  }

  const sampleRow = rows?.[0];
  const date =
    dateArg ||
    sampleRow?.date ||
    new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(
      new Date()
    );
  const shift = shiftArg || sampleRow?.shift || "Shift A (7AM-3:30PM)";
  const line = lineArg || sampleRow?.line || "Line 1";

  const params = new URLSearchParams({
    format: "xlsx",
    date,
    shift,
    line,
  });

  window.location.href = `/api/export?${params.toString()}`;
}

export function exportHistoricalToCSV(
  rows?: MachineShiftRow[],
  dateFrom?: string,
  dateTo?: string,
  customFilename?: string
): void {
  if (rows && rows.length > 0) {
    try {
      const formatted = rows.map(formatRowForExport);
      const headers = Object.keys(formatted[0]);
      const csvRows = [
        headers.join(","),
        ...formatted.map((row) =>
          headers
            .map((h) => {
              const val = row[h] ?? "";
              const escaped = String(val).replace(/"/g, '""');
              return `"${escaped}"`;
            })
            .join(",")
        ),
      ];
      const csvContent = csvRows.join("\r\n");
      const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      const today = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Kolkata",
      }).format(new Date());
      const defaultFilename =
        dateFrom && dateTo
          ? `neco_production_logs_${dateFrom}_to_${dateTo}.csv`
          : `neco_production_logs_${today}.csv`;
      link.href = url;
      link.download = customFilename || defaultFilename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      return;
    } catch (err) {
      console.warn("Client CSV export failed, falling back to API route:", err);
    }
  }

  const params = new URLSearchParams({ format: "csv" });
  if (dateFrom) params.set("from", dateFrom);
  if (dateTo) params.set("to", dateTo);

  window.location.href = `/api/export?${params.toString()}`;
}

// ============================================================================
// EXPORT ACTION 2: Item Traceability Workbook
// ============================================================================

export interface ExportItemTraceabilityParams {
  product: ProductMatrixItem;
  itemRows: EnrichedAnalyticsRow[];
  activeFilters: {
    fromDate: string;
    toDate: string;
    line?: string;
    shift?: string;
    machine?: string;
    operator?: string;
    includeTemp?: boolean;
    tempOnly?: boolean;
    splitOnly?: boolean;
  };
  shiftItemTotals?: ShiftItemProductionRow[];
  viewMode?: "category" | "line_machine" | "operation";
  groupByOperation?: boolean;
  machines?: MachineMaster[];
}

export async function exportItemTraceabilityExcel(params: ExportItemTraceabilityParams): Promise<void> {
  const XLSX = await loadXlsx();
  const { product, itemRows, activeFilters, groupByOperation = false } = params;
  const effectiveViewMode: "category" | "line_machine" | "operation" =
    params.viewMode ?? (groupByOperation ? "operation" : "line_machine");
  const wb = XLSX.utils.book_new();
  const usedNames = new Set<string>();

  const overallMetrics = calculateOeeMetrics(itemRows);
  const metadataList = buildFilterMetadataList({
    reportTitle: `Product Traceability & Machine Matrix - ${product.productName}`,
    fromDate: activeFilters.fromDate,
    toDate: activeFilters.toDate,
    line: activeFilters.line,
    shift: activeFilters.shift,
    product: product.productName,
    machine: activeFilters.machine,
    operator: activeFilters.operator,
    includeTemp: activeFilters.includeTemp,
    tempOnly: activeFilters.tempOnly,
    splitOnly: activeFilters.splitOnly,
  });

  if (effectiveViewMode === "category") {
    metadataList.push({ label: "View Mode", value: "Grouped by Machine Category" });
  } else if (effectiveViewMode === "operation") {
    metadataList.push({ label: "View Mode", value: "Grouped by Operation" });
  } else {
    metadataList.push({ label: "View Mode", value: "By Line & Machine" });
  }

  // --------------------------------------------------------------------------
  // Sheet 1: Full Range Summary
  // --------------------------------------------------------------------------
  let sheet1Headers: string[];
  let sheet1Rows: (string | number)[][];
  let sheet1Totals: (string | number)[];
  const dataMerges: Array<{ startRowIndex: number; endRowIndex: number; colIndex: number }> = [];
  let sheet1RowStyleHints: Record<number, "group_header" | "group_subtotal"> | undefined;

  const categoryGroups =
    effectiveViewMode === "category"
      ? product.categoryGroups && product.categoryGroups.length > 0
        ? product.categoryGroups
        : buildProductCategoryGroups(itemRows, params.machines)
      : [];

  if (effectiveViewMode === "category" && categoryGroups.length > 0) {
    sheet1Headers = [
      "Category",
      "Line",
      "Machine",
      "Temp?",
      "Operation",
      "Split Runs",
      "Runs",
      "Std Output",
      "Actual Output",
      "Good Output",
      "Plan %",
      "OT (m)",
      "NO/DISC",
      "TOOL CHANGE",
      "TOOL FIXING",
      "POWER",
      "OPERATOR",
      "BREAK DOWN",
      "FIX/PROG",
      "REWORK",
      "MISC.",
      "Total BD (m)",
      "Avail %",
      "Prod %",
      "Qual %",
      "OEE %",
    ];

    sheet1Rows = [];
    sheet1RowStyleHints = {};

    for (const group of categoryGroups) {
      const headerIdx = sheet1Rows.length;
      sheet1RowStyleHints[headerIdx] = "group_header";
      sheet1Rows.push([
        group.categoryName,
        "—",
        `${group.machinesCount} ${group.machinesCount === 1 ? "Machine" : "Machines"}`,
        "—",
        "—",
        group.splitRunsCount > 0 ? `Split (${group.splitRunsCount})` : "—",
        group.runsCount,
        group.stdOutput,
        group.actualOutput,
        group.goodOutput,
        `${group.planAchievementPct}%`,
        group.overtimeMinutes,
        group.metrics.breakdownTotals.noDisc,
        group.metrics.breakdownTotals.change,
        group.metrics.breakdownTotals.toolFixing,
        group.metrics.breakdownTotals.power,
        group.metrics.breakdownTotals.operator,
        group.metrics.breakdownTotals.machineBreakdown,
        group.metrics.breakdownTotals.fixProgSettings,
        group.metrics.breakdownTotals.rework,
        group.metrics.breakdownTotals.miscellaneous,
        group.downtimeMinutes,
        `${group.availabilityPct}%`,
        formatProdExcel(group.productivityPct),
        `${group.qualityPct}%`,
        `${group.oeePct}%`,
      ]);

      for (const m of group.machines) {
        sheet1Rows.push([
          group.categoryName,
          m.line,
          m.machineName,
          m.isTempMachine ? "TEMP" : "Perm",
          m.operation,
          m.splitRunsCount > 0 ? `Split (${m.runNos.join(",")})` : "1",
          m.runsCount,
          m.stdOutput,
          m.actualOutput,
          m.goodOutput,
          `${m.planAchievementPct}%`,
          m.overtimeMinutes,
          m.breakdownTotals?.noDisc ?? 0,
          m.breakdownTotals?.change ?? 0,
          m.breakdownTotals?.toolFixing ?? 0,
          m.breakdownTotals?.power ?? 0,
          m.breakdownTotals?.operator ?? 0,
          m.breakdownTotals?.machineBreakdown ?? 0,
          m.breakdownTotals?.fixProgSettings ?? 0,
          m.breakdownTotals?.rework ?? 0,
          m.breakdownTotals?.miscellaneous ?? 0,
          m.downtimeMinutes,
          `${m.availabilityPct}%`,
          formatProdExcel(m.productivityPct),
          `${m.qualityPct}%`,
          `${m.oeePct}%`,
        ]);
      }

      const subIdx = sheet1Rows.length;
      sheet1RowStyleHints[subIdx] = "group_subtotal";
      sheet1Rows.push([
        `${group.categoryName} — Subtotal`,
        "—",
        `${group.machinesCount} M/c(s)`,
        "—",
        "—",
        group.splitRunsCount,
        group.runsCount,
        group.stdOutput,
        group.actualOutput,
        group.goodOutput,
        `${group.planAchievementPct}%`,
        group.overtimeMinutes,
        group.metrics.breakdownTotals.noDisc,
        group.metrics.breakdownTotals.change,
        group.metrics.breakdownTotals.toolFixing,
        group.metrics.breakdownTotals.power,
        group.metrics.breakdownTotals.operator,
        group.metrics.breakdownTotals.machineBreakdown,
        group.metrics.breakdownTotals.fixProgSettings,
        group.metrics.breakdownTotals.rework,
        group.metrics.breakdownTotals.miscellaneous,
        group.downtimeMinutes,
        `${group.availabilityPct}%`,
        formatProdExcel(group.productivityPct),
        `${group.qualityPct}%`,
        `${group.oeePct}%`,
      ]);
    }

    sheet1Totals = [
      "TOTALS / OVERALL",
      "-",
      `${categoryGroups.length} categories`,
      "-",
      "-",
      "-",
      overallMetrics.rowCount,
      overallMetrics.totalStd,
      overallMetrics.totalActual,
      overallMetrics.goodOutput,
      `${overallMetrics.planAchievementPct}%`,
      overallMetrics.totalOvertimeMinutes,
      overallMetrics.breakdownTotals.noDisc,
      overallMetrics.breakdownTotals.change,
      overallMetrics.breakdownTotals.toolFixing,
      overallMetrics.breakdownTotals.power,
      overallMetrics.breakdownTotals.operator,
      overallMetrics.breakdownTotals.machineBreakdown,
      overallMetrics.breakdownTotals.fixProgSettings,
      overallMetrics.breakdownTotals.rework,
      overallMetrics.breakdownTotals.miscellaneous,
      overallMetrics.downtimeMinutes,
      `${overallMetrics.availabilityPct}%`,
      formatProdExcel(overallMetrics.productivityPctDisplay),
      `${overallMetrics.qualityPct}%`,
      `${overallMetrics.oeePct}%`,
    ];
  } else if (
    effectiveViewMode === "operation" &&
    product.operationGroups &&
    product.operationGroups.length > 0
  ) {
    sheet1Headers = [
      "Operation",
      "Line",
      "Machine",
      "Temp?",
      "Split Runs",
      "Runs",
      "Std Output",
      "Actual Output",
      "Good Output",
      "Plan %",
      "Op Combined Prod",
      "NO/DISC",
      "TOOL CHANGE",
      "TOOL FIXING",
      "POWER",
      "OPERATOR",
      "BREAK DOWN",
      "FIX/PROG",
      "REWORK",
      "MISC.",
      "Total BD (m)",
      "Avail %",
      "Prod %",
      "Qual %",
      "OEE %",
    ];

    sheet1Rows = [];
    let rIdx = 0;

    for (const group of product.operationGroups) {
      const gLen = group.machines.length;
      if (gLen > 1) {
        dataMerges.push({ startRowIndex: rIdx, endRowIndex: rIdx + gLen - 1, colIndex: 0 });
        dataMerges.push({ startRowIndex: rIdx, endRowIndex: rIdx + gLen - 1, colIndex: 10 });
      }

      for (const m of group.machines) {
        sheet1Rows.push([
          group.operation,
          m.line,
          m.machineName,
          m.isTempMachine ? "TEMP" : "Perm",
          m.splitRunsCount > 0 ? "Split" : "1",
          m.runsCount,
          m.stdOutput,
          m.actualOutput,
          m.goodOutput,
          `${m.planAchievementPct}%`,
          group.combinedActualOutput,
          m.breakdownTotals?.noDisc ?? 0,
          m.breakdownTotals?.change ?? 0,
          m.breakdownTotals?.toolFixing ?? 0,
          m.breakdownTotals?.power ?? 0,
          m.breakdownTotals?.operator ?? 0,
          m.breakdownTotals?.machineBreakdown ?? 0,
          m.breakdownTotals?.fixProgSettings ?? 0,
          m.breakdownTotals?.rework ?? 0,
          m.breakdownTotals?.miscellaneous ?? 0,
          m.downtimeMinutes,
          `${m.availabilityPct}%`,
          formatProdExcel(m.productivityPct),
          `${m.qualityPct}%`,
          `${m.oeePct}%`,
        ]);
        rIdx++;
      }
    }

    sheet1Totals = [
      "TOTALS / OVERALL",
      "-",
      `${product.matrix.length} allocations`,
      "-",
      "-",
      overallMetrics.rowCount,
      overallMetrics.totalStd,
      overallMetrics.totalActual,
      overallMetrics.goodOutput,
      `${overallMetrics.planAchievementPct}%`,
      overallMetrics.totalActual,
      overallMetrics.breakdownTotals.noDisc,
      overallMetrics.breakdownTotals.change,
      overallMetrics.breakdownTotals.toolFixing,
      overallMetrics.breakdownTotals.power,
      overallMetrics.breakdownTotals.operator,
      overallMetrics.breakdownTotals.machineBreakdown,
      overallMetrics.breakdownTotals.fixProgSettings,
      overallMetrics.breakdownTotals.rework,
      overallMetrics.breakdownTotals.miscellaneous,
      overallMetrics.downtimeMinutes,
      `${overallMetrics.availabilityPct}%`,
      formatProdExcel(overallMetrics.productivityPctDisplay),
      `${overallMetrics.qualityPct}%`,
      `${overallMetrics.oeePct}%`,
    ];
  } else {
    sheet1Headers = [
      "Line",
      "Machine",
      "Temp?",
      "Split Runs",
      "Operation",
      "Runs",
      "Std Output",
      "Actual Output",
      "Good Output",
      "Plan %",
      "NO/DISC",
      "TOOL CHANGE",
      "TOOL FIXING",
      "POWER",
      "OPERATOR",
      "BREAK DOWN",
      "FIX/PROG",
      "REWORK",
      "MISC.",
      "Total BD (m)",
      "Avail %",
      "Prod %",
      "Qual %",
      "OEE %",
    ];

    sheet1Rows = product.matrix.map((m) => [
      m.line,
      m.machineName,
      m.isTempMachine ? "TEMP" : "Perm",
      m.splitRunsCount > 0 ? `Split (${m.runNos.join(",")})` : "1",
      m.operation,
      m.metrics.rowCount,
      m.stdOutput,
      m.actualOutput,
      m.goodOutput,
      `${m.metrics.planAchievementPct}%`,
      m.metrics.breakdownTotals.noDisc,
      m.metrics.breakdownTotals.change,
      m.metrics.breakdownTotals.toolFixing,
      m.metrics.breakdownTotals.power,
      m.metrics.breakdownTotals.operator,
      m.metrics.breakdownTotals.machineBreakdown,
      m.metrics.breakdownTotals.fixProgSettings,
      m.metrics.breakdownTotals.rework,
      m.metrics.breakdownTotals.miscellaneous,
      m.breakdownMinutes,
      `${m.metrics.availabilityPct}%`,
      formatProdExcel(m.metrics.productivityPctDisplay),
      `${m.metrics.qualityPct}%`,
      `${m.metrics.oeePct}%`,
    ]);

    sheet1Totals = [
      "TOTALS / OVERALL",
      `${product.matrix.length} allocations`,
      "-",
      "-",
      "-",
      product.matrix.reduce((acc, m) => acc + m.metrics.rowCount, 0),
      overallMetrics.totalStd,
      overallMetrics.totalActual,
      overallMetrics.goodOutput,
      `${overallMetrics.planAchievementPct}%`,
      overallMetrics.breakdownTotals.noDisc,
      overallMetrics.breakdownTotals.change,
      overallMetrics.breakdownTotals.toolFixing,
      overallMetrics.breakdownTotals.power,
      overallMetrics.breakdownTotals.operator,
      overallMetrics.breakdownTotals.machineBreakdown,
      overallMetrics.breakdownTotals.fixProgSettings,
      overallMetrics.breakdownTotals.rework,
      overallMetrics.breakdownTotals.miscellaneous,
      overallMetrics.downtimeMinutes,
      `${overallMetrics.availabilityPct}%`,
      formatProdExcel(overallMetrics.productivityPctDisplay),
      `${overallMetrics.qualityPct}%`,
      `${overallMetrics.oeePct}%`,
    ];
  }

  const sheet1Kpis = [
    { label: "OEE %", value: `${overallMetrics.oeePct}%` },
    { label: "Availability %", value: `${overallMetrics.availabilityPct}%` },
    { label: "Productivity %", value: formatProdExcel(overallMetrics.productivityPctDisplay) },
    { label: "Plan %", value: `${overallMetrics.planAchievementPct}%` },
    { label: "Quality %", value: `${overallMetrics.qualityPct}%` },
    { label: "Total Prod (Pre-QC)", value: `${(product.preQcProduction ?? product.finishedProduction ?? 0).toLocaleString()} pcs` },
    {
      label: product.cumulativeMtdRangeLabel
        ? `Cum. Prod (MTD: ${product.cumulativeMtdRangeLabel})`
        : "Cum. Prod (MTD)",
      value: `${(product.cumulativeMtdProd ?? 0).toLocaleString()} pcs`,
    },
    {
      label: "Quality Inspection",
      value: product.qcMetrics?.isQcAssumed
        ? `${overallMetrics.qualityPct}% (Pending QC)`
        : `${product.qcMetrics.qcPassPct}% Passed (${product.qcMetrics.qcPassed}/${product.qcMetrics.inspectedQty ?? product.preQcProduction})`,
    },
    { label: "Actual Output", value: overallMetrics.totalActual },
    { label: "Scheduled Target", value: overallMetrics.totalStd },
    { label: "Good Output", value: overallMetrics.goodOutput },
    { label: "Total Breakdown", value: `${overallMetrics.downtimeMinutes} mins` },
    {
      label: "Total OT Hours",
      value: `${(overallMetrics.totalOvertimeMinutes / 60).toFixed(1)} hrs (${overallMetrics.totalOvertimeMinutes}m)`,
    },
  ];

  const ws1 = buildStyledWorksheet({
    title: `Product Traceability & Machine Matrix — ${product.productName}`,
    metadata: metadataList,
    kpiStrip: sheet1Kpis,
    sectionTitle:
      effectiveViewMode === "category"
        ? "MACHINE-CATEGORY GROUPED PROCESS MATRIX"
        : effectiveViewMode === "operation"
          ? "OPERATION-GROUPED MACHINE PROCESS MATRIX"
          : "FULL-PERIOD LINE & MACHINE MATRIX",
    headers: sheet1Headers,
    rows: sheet1Rows,
    totalsRow: sheet1Totals,
    dataMerges: dataMerges.length > 0 ? dataMerges : undefined,
    rowStyleHints: sheet1RowStyleHints,
  });
  XLSX.utils.book_append_sheet(wb, ws1, sanitizeSheetName("Full Range Summary", usedNames));

  // --------------------------------------------------------------------------
  // Sheet 2: Day-Wise Overview
  // --------------------------------------------------------------------------
  const datesSet = new Set<string>();
  itemRows.forEach((r) => {
    if (r.date) datesSet.add(r.date);
  });
  const uniqueDatesDesc = Array.from(datesSet).sort((a, b) => b.localeCompare(a));

  const sheet2Headers = [
    "Date",
    "Active Lines",
    "Machines Count",
    "Shifts",
    "Std Output",
    "Actual Output",
    "Good Output",
    "Total Prod (Pre-QC)",
    "Plan %",
    "Total BD (m)",
    "Avail %",
    "Prod %",
    "Qual %",
    "OEE %",
  ];

  const sheet2Rows: (string | number)[][] = uniqueDatesDesc.map((d) => {
    const dRows = itemRows.filter((r) => r.date === d);
    const dMetrics = calculateOeeMetrics(dRows);
    const lines = Array.from(new Set(dRows.map((r) => r.line || "Line 1"))).sort().join(", ");
    const mCount = new Set(dRows.map((r) => r.machineId || r.machineName)).size;
    const shifts = Array.from(new Set(dRows.map((r) => r.shift))).sort().join(", ");
    const dayPreQc = product.dailyPreQcProduction?.[d] ?? product.dailyFinishedProduction?.[d] ?? 0;

    return [
      formatDisplayDate(d),
      lines,
      mCount,
      shifts,
      dMetrics.totalStd,
      dMetrics.totalActual,
      dMetrics.goodOutput,
      dayPreQc,
      `${dMetrics.planAchievementPct}%`,
      dMetrics.downtimeMinutes,
      `${dMetrics.availabilityPct}%`,
      formatProdExcel(dMetrics.productivityPctDisplay),
      `${dMetrics.qualityPct}%`,
      `${dMetrics.oeePct}%`,
    ];
  });

  const sheet2Totals: (string | number)[] = [
    "TOTAL / AVERAGE",
    product.lines.join(", "),
    product.matrix.length,
    "-",
    overallMetrics.totalStd,
    overallMetrics.totalActual,
    overallMetrics.goodOutput,
    product.preQcProduction ?? product.finishedProduction ?? 0,
    `${overallMetrics.planAchievementPct}%`,
    overallMetrics.downtimeMinutes,
    `${overallMetrics.availabilityPct}%`,
    formatProdExcel(overallMetrics.productivityPctDisplay),
    `${overallMetrics.qualityPct}%`,
    `${overallMetrics.oeePct}%`,
  ];

  const ws2 = buildStyledWorksheet({
    title: `Day-Wise Manufacturing Overview — ${product.productName}`,
    metadata: metadataList,
    sectionTitle: "CHRONOLOGICAL DAY-BY-DAY OUTPUT & OEE MATRIX",
    headers: sheet2Headers,
    rows: sheet2Rows,
    totalsRow: sheet2Totals,
  });
  XLSX.utils.book_append_sheet(wb, ws2, sanitizeSheetName("Day-Wise Overview", usedNames));

  // --------------------------------------------------------------------------
  // Sheets 3+: Day-Wise Matrix Sheets (Memory Guard <= 45 dates vs consolidated)
  // --------------------------------------------------------------------------
  const dayMatrixHeaders = [
    "Shift",
    "Line",
    "Machine",
    "Temp?",
    "Run #",
    "Operator",
    "Operation",
    "Cycle Time",
    "OT (m)",
    "Std Output",
    "Actual Output",
    "Good Output",
    "Plan %",
    "NO/DISC",
    "TOOL CHANGE",
    "TOOL FIXING",
    "POWER",
    "OPERATOR",
    "BREAK DOWN",
    "FIX/PROG",
    "REWORK",
    "MISC.",
    "Total BD (m)",
    "Avail %",
    "Prod %",
    "Qual %",
    "OEE %",
    "Remarks",
  ];

  if (uniqueDatesDesc.length <= 45) {
    for (const d of uniqueDatesDesc) {
      const dRows = itemRows.filter((r) => r.date === d);
      const dMetrics = calculateOeeMetrics(dRows);

      const dKpis = [
        { label: "Day OEE %", value: `${dMetrics.oeePct}%` },
        { label: "Daily Output", value: `${dMetrics.totalActual} / ${dMetrics.totalStd} pcs` },
        { label: "Good Output", value: `${dMetrics.goodOutput} pcs` },
        { label: "Total Downtime", value: `${dMetrics.downtimeMinutes} mins` },
      ];

      const sortedDRows = [...dRows].sort((a, b) => {
        const sCmp = (a.shift || "").localeCompare(b.shift || "");
        if (sCmp !== 0) return sCmp;
        const lCmp = (a.line || "").localeCompare(b.line || "");
        if (lCmp !== 0) return lCmp;
        return (a.machineName || "").localeCompare(b.machineName || "");
      });

      const dTableRows: (string | number)[][] = sortedDRows.map((r) => {
        const f = formatEnrichedLogRow(r);
        return [
          f[1], f[2], f[3], f[5], f[6], f[7], f[10], f[11], f[12], f[15], f[16], f[17], f[18],
          f[19], f[20], f[21], f[22], f[23], f[24], f[25], f[26], f[27], f[28], f[29], f[30], f[31], f[32], f[33],
        ];
      });

      const dTotals: (string | number)[] = [
        "DAILY TOTAL",
        "-",
        `${new Set(dRows.map((r) => r.machineId)).size} machines`,
        "-",
        dRows.length,
        "-",
        "-",
        "-",
        dMetrics.totalOvertimeMinutes,
        dMetrics.totalStd,
        dMetrics.totalActual,
        dMetrics.goodOutput,
        `${dMetrics.planAchievementPct}%`,
        dMetrics.breakdownTotals.noDisc,
        dMetrics.breakdownTotals.change,
        dMetrics.breakdownTotals.toolFixing,
        dMetrics.breakdownTotals.power,
        dMetrics.breakdownTotals.operator,
        dMetrics.breakdownTotals.machineBreakdown,
        dMetrics.breakdownTotals.fixProgSettings,
        dMetrics.breakdownTotals.rework,
        dMetrics.breakdownTotals.miscellaneous,
        dMetrics.downtimeMinutes,
        `${dMetrics.availabilityPct}%`,
        formatProdExcel(dMetrics.productivityPctDisplay),
        `${dMetrics.qualityPct}%`,
        `${dMetrics.oeePct}%`,
        "-",
      ];

      const displayDay = formatDisplayDate(d);
      const wsD = buildStyledWorksheet({
        title: `Day Matrix — ${displayDay} — ${product.productName}`,
        metadata: [
          { label: "DATE", value: displayDay },
          { label: "PRODUCT", value: product.productName },
          { label: "PRODUCT CODE", value: product.productCode || "—" },
          { label: "ACTIVE RUNS", value: `${dRows.length} runs` },
          { label: "OEE FORMULA", value: OEE_FORMULA_NOTE },
        ],
        kpiStrip: dKpis,
        sectionTitle: `MACHINE ALLOCATIONS & SHIFT PRODUCTION — ${displayDay}`,
        headers: dayMatrixHeaders,
        rows: dTableRows,
        totalsRow: dTotals,
      });
      XLSX.utils.book_append_sheet(
        wb,
        wsD,
        sanitizeSheetName(displayDay.replace(/\//g, "-"), usedNames)
      );
    }
  } else {
    // Consolidated sheet if > 45 dates
    const sortedAll = [...itemRows].sort((a, b) => {
      const dCmp = (b.date || "").localeCompare(a.date || "");
      if (dCmp !== 0) return dCmp;
      const sCmp = (a.shift || "").localeCompare(b.shift || "");
      if (sCmp !== 0) return sCmp;
      return (a.machineName || "").localeCompare(b.machineName || "");
    });

    const consolidatedHeaders = ["Date", ...dayMatrixHeaders];
    const consolidatedRows: (string | number)[][] = sortedAll.map((r) => {
      const f = formatEnrichedLogRow(r);
      return [
        f[0], f[1], f[2], f[3], f[5], f[6], f[7], f[10], f[11], f[12], f[15], f[16], f[17], f[18],
        f[19], f[20], f[21], f[22], f[23], f[24], f[25], f[26], f[27], f[28], f[29], f[30], f[31], f[32], f[33],
      ];
    });

    const consolidatedTotals: (string | number)[] = [
      "GRAND TOTAL",
      "-",
      "-",
      `${product.matrix.length} allocations`,
      "-",
      sortedAll.length,
      "-",
      "-",
      "-",
      overallMetrics.totalOvertimeMinutes,
      overallMetrics.totalStd,
      overallMetrics.totalActual,
      overallMetrics.goodOutput,
      `${overallMetrics.planAchievementPct}%`,
      overallMetrics.breakdownTotals.noDisc,
      overallMetrics.breakdownTotals.change,
      overallMetrics.breakdownTotals.toolFixing,
      overallMetrics.breakdownTotals.power,
      overallMetrics.breakdownTotals.operator,
      overallMetrics.breakdownTotals.machineBreakdown,
      overallMetrics.breakdownTotals.fixProgSettings,
      overallMetrics.breakdownTotals.rework,
      overallMetrics.breakdownTotals.miscellaneous,
      overallMetrics.downtimeMinutes,
      `${overallMetrics.availabilityPct}%`,
      formatProdExcel(overallMetrics.productivityPctDisplay),
      `${overallMetrics.qualityPct}%`,
      `${overallMetrics.oeePct}%`,
      "-",
      "-",
    ];

    const wsAll = buildStyledWorksheet({
      title: `Consolidated Day-Wise Machine Matrix — ${product.productName}`,
      metadata: metadataList,
      sectionTitle: "ALL-DAYS DETAILED SHIFT & MACHINE MATRIX",
      headers: consolidatedHeaders,
      rows: consolidatedRows,
      totalsRow: consolidatedTotals,
    });
    XLSX.utils.book_append_sheet(wb, wsAll, sanitizeSheetName("All Days Machine Matrix", usedNames));
  }

  const cleanName = sanitizeFileName(product.productName);
  const filename = `Item_${cleanName}_${formatDateRangeFileTag(
    activeFilters.fromDate,
    activeFilters.toDate
  )}.xlsx`;
  XLSX.writeFile(wb, filename);
}

function appendDailyShiftItemSheet(params: {
  wb: XLSXTypes.WorkBook;
  usedNames: Set<string>;
  filteredRows: EnrichedAnalyticsRow[];
  shiftItemTotals?: ShiftItemProductionRow[];
  masterData?: MasterDataState;
  qcInspections?: QcBatchInspection[];
  metadataList: { label: string; value: string | number }[];
  overallMetrics: OeeMetrics;
}): void {
  const XLSX = getLoadedXlsx();
  const {
    wb,
    usedNames,
    filteredRows,
    shiftItemTotals,
    masterData,
    qcInspections,
    metadataList,
    overallMetrics,
  } = params;
  const dailyPeriods = groupByPeriod(
    filteredRows,
    "day",
    shiftItemTotals,
    masterData?.items,
    qcInspections
  );

  const dsiHeaders = [
    "Date",
    "Shift",
    "Item",
    "Item Code",
    "Pre-QC Prod",
    "QC Pass",
    "Machine Ops",
    "Target (Std)",
    "Downtime (m)",
    "DT Breakdown",
    "Avail %",
    "Prod %",
    "Qual %",
    "OEE %",
  ];

  const dsiRows: (string | number)[][] = [];
  let totalPreQc = 0;
  let totalQcPassed = 0;
  let totalQcInspected = 0;
  let totalOpsActual = 0;
  let totalOpsStd = 0;
  let totalBd = 0;

  // Date DESC -> Canonical Shift -> Item
  for (const day of dailyPeriods) {
    for (const sg of day.shifts) {
      for (const item of sg.items) {
        totalPreQc += item.preQcProd;
        totalQcPassed += item.qcPassedQty;
        totalQcInspected += item.qcInspectedQty;
        totalOpsActual += item.actualOutput;
        totalOpsStd += item.targetOutput;
        totalBd += item.totalDowntimeMin;

        const hasMachines = item.machines.length > 0;
        const qcPassCell = item.isNoItemRow
          ? "—"
          : item.qcStatus === "completed"
          ? `${item.qcPassedQty}/${item.qcInspectedQty} (${item.qcPassPct}%)`
          : "Pending";

        dsiRows.push([
          day.periodLabel,
          sg.shiftShortLabel,
          item.itemName,
          item.itemCode || "—",
          item.isNoItemRow ? "—" : item.preQcProd,
          qcPassCell,
          hasMachines ? item.actualOutput : "—",
          hasMachines ? item.targetOutput : "—",
          hasMachines ? round2(item.totalDowntimeMin) : "—",
          hasMachines
            ? formatDtPillsSummaryText(
                buildDtBreakdownPills(item.dtBreakdown, item.totalShiftMin)
              )
            : "—",
          hasMachines ? `${item.availabilityPct}%` : "—",
          hasMachines ? formatProdExcel(item.productivityPct) : "—",
          hasMachines ? `${item.qualityPct}%` : "—",
          hasMachines ? `${item.oeePct}%` : "—",
        ]);
      }
    }
  }

  const totalQcCell =
    totalQcInspected > 0
      ? `${totalQcPassed}/${totalQcInspected} (${round2(
          (totalQcPassed / totalQcInspected) * 100
        )}%)`
      : "Pending";

  const dsiTotals: (string | number)[] = [
    "TOTALS / OVERALL",
    "—",
    `${dsiRows.length} shift-item rows`,
    "—",
    totalPreQc,
    totalQcCell,
    totalOpsActual,
    totalOpsStd,
    round2(totalBd),
    formatMetricsDtBreakdownText(overallMetrics),
    `${overallMetrics.availabilityPct}%`,
    formatProdExcel(overallMetrics.productivityPctDisplay),
    `${overallMetrics.qualityPct}%`,
    `${overallMetrics.oeePct}%`,
  ];

  const wsDsi = buildStyledWorksheet({
    title: "Daily Shift-Wise × Item Breakdown",
    metadata: metadataList,
    sectionTitle: "UNIFIED DAILY SHIFT-WISE PRODUCTION, POST-QC & MACHINE OEE",
    headers: dsiHeaders,
    rows: dsiRows,
    totalsRow: dsiTotals,
  });
  XLSX.utils.book_append_sheet(wb, wsDsi, sanitizeSheetName("Daily Shift-Item", usedNames));
}

// ============================================================================
// EXPORT ACTION 3: Filtered Analytics Comprehensive Workbook
// ============================================================================

export interface ExportFilteredAnalyticsParams {
  filteredRows: EnrichedAnalyticsRow[];
  activeFilters: ActiveFiltersMetadata;
  periodGranularity?: "day" | "week";
  masterData?: MasterDataState;
  shiftItemTotals?: ShiftItemProductionRow[];
  mtdItemTotals?: ShiftItemProductionRow[];
  mtdRangeLabel?: string;
  qcInspections?: QcBatchInspection[];
  groupByItemGroup?: boolean;
}

export async function exportFilteredAnalyticsWorkbook(params: ExportFilteredAnalyticsParams): Promise<void> {
  const XLSX = await loadXlsx();
  const {
    filteredRows,
    activeFilters,
    periodGranularity = "day",
    masterData,
    shiftItemTotals,
    mtdItemTotals,
    mtdRangeLabel,
    qcInspections = [],
    groupByItemGroup = false,
  } = params;
  const wb = XLSX.utils.book_new();
  const usedNames = new Set<string>();

  const overallMetrics = calculateOeeMetrics(filteredRows);
  const totalPreQc = (shiftItemTotals || []).reduce(
    (sum, r) => sum + (Number(r.totalProduction) || 0),
    0
  );
  const overallBatchQc = resolveProductQcMetrics(totalPreQc, totalPreQc > 0, qcInspections);

  const metadataList = buildFilterMetadataList({
    reportTitle: "Executive Manufacturing Analytics & OEE Report",
    ...activeFilters,
  });

  const overviewKpis = [
    { label: "Overall OEE %", value: `${overallMetrics.oeePct}%` },
    { label: "Availability %", value: `${overallMetrics.availabilityPct}%` },
    { label: "Productivity %", value: formatProdExcel(overallMetrics.productivityPctDisplay) },
    { label: "Plan %", value: `${overallMetrics.planAchievementPct}%` },
    { label: "Quality %", value: `${overallMetrics.qualityPct}%` },
    { label: "Total Prod (Pre-QC)", value: `${totalPreQc.toLocaleString()} pcs` },
    {
      label: "Quality Pass Rate",
      value: overallBatchQc.isQcAssumed
        ? `${overallMetrics.qualityPct}% (Pending QC)`
        : `${overallBatchQc.qcPassPct}% (${overallBatchQc.qcPassed}/${overallBatchQc.inspectedQty ?? totalPreQc})`,
    },
    { label: "Actual Output", value: overallMetrics.totalActual },
    { label: "Scheduled Target", value: overallMetrics.totalStd },
    { label: "Good Output", value: overallMetrics.goodOutput },
    { label: "Total Breakdown", value: `${overallMetrics.downtimeMinutes} mins` },
    {
      label: "Total OT Hours",
      value: `${(overallMetrics.totalOvertimeMinutes / 60).toFixed(1)} hrs (${overallMetrics.totalOvertimeMinutes}m)`,
    },
  ];

  // --------------------------------------------------------------------------
  // Sheet 1: Overview & Filters
  // --------------------------------------------------------------------------
  const oeeSection: StyledWorksheetSection = {
    sectionTitle: "EXECUTIVE OEE & PRODUCTIVITY KPIS",
    headers: ["Metric", "Value", "Standard / Formula"],
    rows: [
      [
        "Overall OEE %",
        `${overallMetrics.oeePct}%`,
        "Availability × Productivity × Quality (Post-QC)",
      ],
      [
        "Availability %",
        `${overallMetrics.availabilityPct}%`,
        "Operating Time / Planned Shift Time",
      ],
      [
        "Productivity %",
        formatProdExcel(overallMetrics.productivityPctDisplay),
        "(Actual × CT) / (Planned Time − Break Down − Power)",
      ],
      [
        "Quality %",
        `${overallMetrics.qualityPct}%`,
        overallMetrics.totalQcDefects && overallMetrics.totalQcDefects > 0
          ? `Post-QC (${overallMetrics.goodOutput}/${overallMetrics.totalActual} good · ${overallMetrics.totalQcDefects} defects)`
          : "Post-QC Quality (100% if Pending QC)",
      ],
      [
        "Plan Achievement %",
        `${overallMetrics.planAchievementPct}%`,
        "Actual Output / Scheduled Target (Std)",
      ],
    ],
  };

  const volumeSection: StyledWorksheetSection = {
    sectionTitle: "PRODUCTION VOLUME TOTALS",
    headers: ["Metric", "Value", "Unit"],
    rows: [
      ["Total Production (Pre-QC)", totalPreQc, "pcs"],
      [
        overallBatchQc.isQcAssumed ? "QC Passed Output (Pending QC)" : "QC Passed Output (Completed)",
        overallBatchQc.qcPassed,
        "pcs",
      ],
      [
        overallBatchQc.isQcAssumed ? "QC Rejected Output (Pending QC)" : "QC Failed Output (Rework + Rejected)",
        overallBatchQc.qcRejected,
        "pcs",
      ],
      ["Scheduled Target (Std)", overallMetrics.totalStd, "pcs"],
      ["Actual Output", overallMetrics.totalActual, "pcs"],
      ["Good Output", overallMetrics.goodOutput, "pcs"],
    ],
  };

  const timeSection: StyledWorksheetSection = {
    sectionTitle: "SHIFT TIME UTILIZATION TOTALS",
    headers: ["Metric", "Value", "Unit"],
    rows: [
      ["Planned Shift Time", overallMetrics.plannedMinutes, "mins"],
      ["Overtime Logged", overallMetrics.totalOvertimeMinutes, "mins"],
      [
        "Available Time (Excl. Power + Break Down)",
        overallMetrics.availableMinutes,
        "mins",
      ],
      [
        "Availability Loss (Power + Break Down)",
        overallMetrics.availabilityLossMinutes,
        "mins",
      ],
      ["Operating Time", overallMetrics.operatingMinutes, "mins"],
      ["Total Breakdown Downtime", overallMetrics.downtimeMinutes, "mins"],
      ["Ideal Run Time", overallMetrics.idealRunMinutes, "mins"],
      ["Total Shift Logs Analyzed", overallMetrics.rowCount, "runs"],
    ],
  };

  const dtHeaders = ["Category Code", "Category Name", "Downtime (mins)", "% of Total Downtime"];
  const dtRows = [
    [
      "NO/DISC",
      "No Operator / Discussion",
      overallMetrics.breakdownTotals.noDisc,
      overallMetrics.downtimeMinutes > 0
        ? `${Math.round((overallMetrics.breakdownTotals.noDisc / overallMetrics.downtimeMinutes) * 100)}%`
        : "0%",
    ],
    [
      "TOOL CHANGE",
      "Tool / Insert / Setup Change",
      overallMetrics.breakdownTotals.change,
      overallMetrics.downtimeMinutes > 0
        ? `${Math.round((overallMetrics.breakdownTotals.change / overallMetrics.downtimeMinutes) * 100)}%`
        : "0%",
    ],
    [
      "TOOL FIXING",
      "Tool Fixing / Adjustment",
      overallMetrics.breakdownTotals.toolFixing,
      overallMetrics.downtimeMinutes > 0
        ? `${Math.round((overallMetrics.breakdownTotals.toolFixing / overallMetrics.downtimeMinutes) * 100)}%`
        : "0%",
    ],
    [
      "POWER",
      "Power Interruption / Failure",
      overallMetrics.breakdownTotals.power,
      overallMetrics.downtimeMinutes > 0
        ? `${Math.round((overallMetrics.breakdownTotals.power / overallMetrics.downtimeMinutes) * 100)}%`
        : "0%",
    ],
    [
      "OPERATOR",
      "Operator Absence / Relief Delay",
      overallMetrics.breakdownTotals.operator,
      overallMetrics.downtimeMinutes > 0
        ? `${Math.round((overallMetrics.breakdownTotals.operator / overallMetrics.downtimeMinutes) * 100)}%`
        : "0%",
    ],
    [
      "BREAK DOWN",
      "Mechanical / Electrical Breakdown",
      overallMetrics.breakdownTotals.machineBreakdown,
      overallMetrics.downtimeMinutes > 0
        ? `${Math.round((overallMetrics.breakdownTotals.machineBreakdown / overallMetrics.downtimeMinutes) * 100)}%`
        : "0%",
    ],
    [
      "FIX/PROG",
      "Fixture / Program Settings Adjustment",
      overallMetrics.breakdownTotals.fixProgSettings,
      overallMetrics.downtimeMinutes > 0
        ? `${Math.round((overallMetrics.breakdownTotals.fixProgSettings / overallMetrics.downtimeMinutes) * 100)}%`
        : "0%",
    ],
    [
      "REWORK",
      "Rework / Re-Machining Time",
      overallMetrics.breakdownTotals.rework,
      overallMetrics.downtimeMinutes > 0
        ? `${Math.round((overallMetrics.breakdownTotals.rework / overallMetrics.downtimeMinutes) * 100)}%`
        : "0%",
    ],
    [
      "MISC.",
      "Miscellaneous / Shop Floor Unplanned",
      overallMetrics.breakdownTotals.miscellaneous,
      overallMetrics.downtimeMinutes > 0
        ? `${Math.round((overallMetrics.breakdownTotals.miscellaneous / overallMetrics.downtimeMinutes) * 100)}%`
        : "0%",
    ],
  ];
  const dtTotals = ["TOTAL", "Total Plant Downtime", overallMetrics.downtimeMinutes, "100%"];

  const ws1 = buildStyledWorksheet({
    title: "Executive Manufacturing Analytics & OEE Report",
    metadata: metadataList,
    kpiStrip: overviewKpis,
    extraSections: [oeeSection, volumeSection, timeSection],
    sectionTitle: "9-CATEGORY DOWNTIME SUMMARY",
    headers: dtHeaders,
    rows: dtRows,
    totalsRow: dtTotals,
  });
  XLSX.utils.book_append_sheet(wb, ws1, sanitizeSheetName("Overview & Filters", usedNames));

  // --------------------------------------------------------------------------
  // Sheet 2: By Product
  // --------------------------------------------------------------------------
  const products = buildProductLineMachineMatrix(
    filteredRows,
    shiftItemTotals,
    masterData?.machines,
    qcInspections,
    masterData?.items,
    mtdItemTotals,
    mtdRangeLabel,
    masterData?.itemGroups
  );
  const mtdHeaderLabel = mtdRangeLabel
    ? `Cum. Prod (MTD: ${mtdRangeLabel})`
    : "Cum. Prod (MTD)";
  const pHeaders = [
    "Product Name",
    "Product Code",
    "Item Group",
    "Lines",
    "Machine Allocations",
    "Target (Std)",
    "Actual Output",
    "Good Output",
    "Total Prod (Pre-QC)",
    mtdHeaderLabel,
    "Batch QC Pass %",
    "Plan %",
    "Downtime (m)",
    "Avail %",
    "Prod %",
    "Qual %",
    "OEE %",
  ];
  const pRows: (string | number)[][] = [];
  const pRowStyleHints: Record<number, "group_header" | "group_subtotal"> = {};

  const pushProductSummaryRow = (p: (typeof products)[number]) => {
    pRows.push([
      p.productName,
      p.productCode || "—",
      p.itemGroupName || "Ungrouped",
      p.lines.join(", ") || "—",
      p.matrix.length,
      p.metrics.totalStd,
      p.metrics.totalActual,
      p.metrics.goodOutput,
      p.preQcProduction ?? p.finishedProduction ?? 0,
      p.cumulativeMtdProd ?? 0,
      p.qcMetrics?.isQcAssumed
        ? "Pending QC (100%)"
        : `${p.qcMetrics.qcPassPct}%`,
      `${p.metrics.planAchievementPct}%`,
      p.metrics.downtimeMinutes,
      `${p.metrics.availabilityPct}%`,
      formatProdExcel(p.metrics.productivityPctDisplay),
      `${p.metrics.qualityPct}%`,
      `${p.metrics.oeePct}%`,
    ]);
  };

  if (groupByItemGroup) {
    const grpMap = new Map<string, { label: string; isUngrouped: boolean; items: (typeof products) }>();
    for (const p of products) {
      const key = p.itemGroupId != null ? `grp_${p.itemGroupId}` : "__UNGROUPED__";
      const label = p.itemGroupName || "Ungrouped Items";
      const entry = grpMap.get(key);
      if (entry) entry.items.push(p);
      else grpMap.set(key, { label, isUngrouped: p.itemGroupId == null, items: [p] });
    }
    const sortedGroups = Array.from(grpMap.values()).sort((a, b) => {
      if (a.isUngrouped !== b.isUngrouped) return a.isUngrouped ? 1 : -1;
      return a.label.localeCompare(b.label);
    });
    for (const grp of sortedGroups) {
      const grpAllocs = grp.items.reduce((s, p) => s + p.matrix.length, 0);
      const grpStd = grp.items.reduce((s, p) => s + p.metrics.totalStd, 0);
      const grpAct = grp.items.reduce((s, p) => s + p.metrics.totalActual, 0);
      const grpGood = grp.items.reduce((s, p) => s + p.metrics.goodOutput, 0);
      const grpPreQc = grp.items.reduce((s, p) => s + (p.preQcProduction ?? p.finishedProduction ?? 0), 0);
      const grpMtd = grp.items.reduce((s, p) => s + (p.cumulativeMtdProd ?? 0), 0);
      const grpDt = grp.items.reduce((s, p) => s + p.metrics.downtimeMinutes, 0);
      pRowStyleHints[pRows.length] = "group_subtotal";
      pRows.push([
        `GROUP: ${grp.label} (${grp.items.length} items)`,
        "—",
        grp.label,
        "—",
        grpAllocs,
        grpStd,
        grpAct,
        grpGood,
        grpPreQc,
        grpMtd,
        "—",
        grpStd > 0 ? `${Math.round((grpAct / grpStd) * 100)}%` : "0%",
        grpDt,
        "—",
        "—",
        "—",
        "—",
      ]);
      for (const p of grp.items) pushProductSummaryRow(p);
    }
  } else {
    for (const p of products) pushProductSummaryRow(p);
  }

  const pTotals = [
    "TOTALS / OVERALL",
    "-",
    "-",
    "-",
    products.reduce((acc, p) => acc + p.matrix.length, 0),
    overallMetrics.totalStd,
    overallMetrics.totalActual,
    overallMetrics.goodOutput,
    products.reduce((acc, p) => acc + (p.preQcProduction ?? p.finishedProduction ?? 0), 0),
    products.reduce((acc, p) => acc + (p.cumulativeMtdProd ?? 0), 0),
    "100.00%",
    `${overallMetrics.planAchievementPct}%`,
    overallMetrics.downtimeMinutes,
    `${overallMetrics.availabilityPct}%`,
    formatProdExcel(overallMetrics.productivityPctDisplay),
    `${overallMetrics.qualityPct}%`,
    `${overallMetrics.oeePct}%`,
  ];

  const ws2 = buildStyledWorksheet({
    title: "Manufacturing Analytics By Product",
    metadata: metadataList,
    sectionTitle: "PRODUCT TRACEABILITY & OEE PERFORMANCE",
    headers: pHeaders,
    rows: pRows,
    totalsRow: pTotals,
    rowStyleHints: Object.keys(pRowStyleHints).length > 0 ? pRowStyleHints : undefined,
  });
  XLSX.utils.book_append_sheet(wb, ws2, sanitizeSheetName("By Product", usedNames));

  // --------------------------------------------------------------------------
  // Sheet 3: By Line
  // --------------------------------------------------------------------------
  const lines = groupByLine(filteredRows, shiftItemTotals);
  const lHeaders = [
    "Line Name",
    "Total Machines",
    "Perm Machines",
    "Temp Machines",
    "Target (Std)",
    "Actual Output",
    "Good Output",
    "Total Prod (Pre-QC)",
    "Plan %",
    "Downtime (m)",
    "DT Breakdown",
    "Avail %",
    "Prod %",
    "Qual %",
    "OEE %",
  ];
  const lRows = lines.map((l) => [
    l.line,
    l.machineCount,
    l.permMachineCount,
    l.tempMachineCount,
    l.metrics.totalStd,
    l.metrics.totalActual,
    l.metrics.goodOutput,
    l.preQcProduction ?? l.finishedProduction ?? 0,
    `${l.metrics.planAchievementPct}%`,
    l.metrics.downtimeMinutes,
    formatMetricsDtBreakdownText(l.metrics),
    `${l.metrics.availabilityPct}%`,
    formatProdExcel(l.metrics.productivityPctDisplay),
    `${l.metrics.qualityPct}%`,
    `${l.metrics.oeePct}%`,
  ]);
  const lTotals = [
    "PLANT TOTAL",
    lines.reduce((acc, l) => acc + l.machineCount, 0),
    lines.reduce((acc, l) => acc + l.permMachineCount, 0),
    lines.reduce((acc, l) => acc + l.tempMachineCount, 0),
    overallMetrics.totalStd,
    overallMetrics.totalActual,
    overallMetrics.goodOutput,
    lines.reduce((acc, l) => acc + (l.preQcProduction ?? l.finishedProduction ?? 0), 0),
    `${overallMetrics.planAchievementPct}%`,
    overallMetrics.downtimeMinutes,
    formatMetricsDtBreakdownText(overallMetrics),
    `${overallMetrics.availabilityPct}%`,
    formatProdExcel(overallMetrics.productivityPctDisplay),
    `${overallMetrics.qualityPct}%`,
    `${overallMetrics.oeePct}%`,
  ];

  const ws3 = buildStyledWorksheet({
    title: "Manufacturing Analytics By Line",
    metadata: metadataList,
    sectionTitle: "PRODUCTION LINE EFFICIENCY & BALANCING",
    headers: lHeaders,
    rows: lRows,
    totalsRow: lTotals,
  });
  XLSX.utils.book_append_sheet(wb, ws3, sanitizeSheetName("By Line", usedNames));

  // --------------------------------------------------------------------------
  // Sheet 4: By Shift
  // --------------------------------------------------------------------------
  const shifts = groupByShift(filteredRows, shiftItemTotals, qcInspections, masterData?.items);
  const sDistinctPreQcKeys = new Set<string>();
  for (const s of shifts) {
    for (const it of s.producedItems) {
      if (it.preQcProd > 0) sDistinctPreQcKeys.add(it.canonicalKey);
    }
  }
  const sHeaders = [
    "Shift Name",
    "Active Machines",
    "Target (Std)",
    "Actual Output",
    "Good Output",
    "Total Prod (Pre-QC)",
    "Specific Items (Pre-QC)",
    "Items Produced",
    "Plan %",
    "Downtime (m)",
    "DT Breakdown",
    "Avail %",
    "Prod %",
    "Qual %",
    "OEE %",
  ];
  const sRows = shifts.map((s) => [
    s.shift,
    s.machineCount,
    s.metrics.totalStd,
    s.metrics.totalActual,
    s.metrics.goodOutput,
    s.preQcProduction ?? s.finishedProduction ?? 0,
    s.preQcItemCount,
    s.producedItems.length > 0
      ? s.producedItems
          .map((it) =>
            `${it.itemName}: ${
              it.preQcProd > 0
                ? `${it.preQcProd} pcs`
                : `${it.machineOps} ops`
            }`
          )
          .join(", ")
      : "—",
    `${s.metrics.planAchievementPct}%`,
    s.metrics.downtimeMinutes,
    formatMetricsDtBreakdownText(s.metrics),
    `${s.metrics.availabilityPct}%`,
    formatProdExcel(s.metrics.productivityPctDisplay),
    `${s.metrics.qualityPct}%`,
    `${s.metrics.oeePct}%`,
  ]);
  const sTotals = [
    "PLANT TOTAL",
    "-",
    overallMetrics.totalStd,
    overallMetrics.totalActual,
    overallMetrics.goodOutput,
    shifts.reduce((acc, s) => acc + (s.preQcProduction ?? s.finishedProduction ?? 0), 0),
    sDistinctPreQcKeys.size,
    `${sDistinctPreQcKeys.size} distinct items`,
    `${overallMetrics.planAchievementPct}%`,
    overallMetrics.downtimeMinutes,
    formatMetricsDtBreakdownText(overallMetrics),
    `${overallMetrics.availabilityPct}%`,
    formatProdExcel(overallMetrics.productivityPctDisplay),
    `${overallMetrics.qualityPct}%`,
    `${overallMetrics.oeePct}%`,
  ];

  const ws4 = buildStyledWorksheet({
    title: "Manufacturing Analytics By Shift",
    metadata: metadataList,
    sectionTitle: "SHIFT EFFICIENCY & PERFORMANCE COMPARISON",
    headers: sHeaders,
    rows: sRows,
    totalsRow: sTotals,
  });
  XLSX.utils.book_append_sheet(wb, ws4, sanitizeSheetName("By Shift", usedNames));

  // --------------------------------------------------------------------------
  // Sheet 5: By Day / By Week
  // --------------------------------------------------------------------------
  const periods = groupByPeriod(filteredRows, periodGranularity, shiftItemTotals, masterData?.items);
  const periodLabel = periodGranularity === "week" ? "ISO Week Range" : "Date";
  const perHeaders = [
    periodLabel,
    "Items Produced Count",
    "Target (Std)",
    "Actual Output",
    "Good Output",
    "Total Prod (Pre-QC)",
    "Plan %",
    "Downtime (m)",
    "DT Breakdown",
    "Avail %",
    "Prod %",
    "Qual %",
    "OEE %",
  ];
  const perRows = periods.map((p) => [
    p.periodLabel,
    p.itemsProduced.length,
    p.metrics.totalStd,
    p.metrics.totalActual,
    p.metrics.goodOutput,
    p.preQcProduction ?? p.finishedProduction ?? 0,
    `${p.metrics.planAchievementPct}%`,
    p.metrics.downtimeMinutes,
    formatMetricsDtBreakdownText(p.metrics),
    `${p.metrics.availabilityPct}%`,
    formatProdExcel(p.metrics.productivityPctDisplay),
    `${p.metrics.qualityPct}%`,
    `${p.metrics.oeePct}%`,
  ]);
  const perTotals = [
    "TOTAL / OVERALL",
    "-",
    overallMetrics.totalStd,
    overallMetrics.totalActual,
    overallMetrics.goodOutput,
    periods.reduce((acc, p) => acc + (p.preQcProduction ?? p.finishedProduction ?? 0), 0),
    `${overallMetrics.planAchievementPct}%`,
    overallMetrics.downtimeMinutes,
    formatMetricsDtBreakdownText(overallMetrics),
    `${overallMetrics.availabilityPct}%`,
    formatProdExcel(overallMetrics.productivityPctDisplay),
    `${overallMetrics.qualityPct}%`,
    `${overallMetrics.oeePct}%`,
  ];

  const ws5 = buildStyledWorksheet({
    title: `Chronological Trends (${periodGranularity === "week" ? "Weekly" : "Daily"})`,
    metadata: metadataList,
    sectionTitle: "CHRONOLOGICAL PERFORMANCE TRENDS",
    headers: perHeaders,
    rows: perRows,
    totalsRow: perTotals,
  });
  XLSX.utils.book_append_sheet(wb, ws5, sanitizeSheetName(periodGranularity === "week" ? "By Week" : "By Day", usedNames));

  // --------------------------------------------------------------------------
  // Sheet 5B: Daily Shift-Item Breakdown
  // --------------------------------------------------------------------------
  appendDailyShiftItemSheet({
    wb,
    usedNames,
    filteredRows,
    shiftItemTotals,
    masterData,
    qcInspections,
    metadataList,
    overallMetrics,
  });

  // --------------------------------------------------------------------------
  // Sheet 6: By Machine
  // --------------------------------------------------------------------------
  const machines = groupByMachine(filteredRows);
  const mHeaders = [
    "Machine Name",
    "Machine ID",
    "Line",
    "Type",
    "Split Runs Count",
    "Target (Std)",
    "Actual Output",
    "Good Output",
    "Plan %",
    "Downtime (m)",
    "DT Breakdown",
    "Avail %",
    "Prod %",
    "Qual %",
    "OEE %",
  ];
  const mRows = machines.map((m) => [
    m.machineName,
    m.machineId,
    m.line,
    m.isTempMachine ? "TEMP" : "Perm",
    m.splitRunsCount,
    m.metrics.totalStd,
    m.metrics.totalActual,
    m.metrics.goodOutput,
    `${m.metrics.planAchievementPct}%`,
    m.metrics.downtimeMinutes,
    formatMetricsDtBreakdownText(m.metrics),
    `${m.metrics.availabilityPct}%`,
    formatProdExcel(m.productivityPct),
    `${m.metrics.qualityPct}%`,
    `${m.metrics.oeePct}%`,
  ]);
  const mTotals = [
    "TOTALS / OVERALL",
    `${machines.length} machines`,
    "-",
    "-",
    machines.reduce((acc, m) => acc + m.splitRunsCount, 0),
    overallMetrics.totalStd,
    overallMetrics.totalActual,
    overallMetrics.goodOutput,
    `${overallMetrics.planAchievementPct}%`,
    overallMetrics.downtimeMinutes,
    formatMetricsDtBreakdownText(overallMetrics),
    `${overallMetrics.availabilityPct}%`,
    formatProdExcel(overallMetrics.productivityPctDisplay),
    `${overallMetrics.qualityPct}%`,
    `${overallMetrics.oeePct}%`,
  ];

  const ws6 = buildStyledWorksheet({
    title: "Manufacturing Analytics By Machine",
    metadata: metadataList,
    sectionTitle: "MACHINE RANKING & OEE COMPARISON",
    headers: mHeaders,
    rows: mRows,
    totalsRow: mTotals,
  });
  XLSX.utils.book_append_sheet(wb, ws6, sanitizeSheetName("By Machine", usedNames));

  // --------------------------------------------------------------------------
  // Sheet 7: Filtered Shift Logs
  // --------------------------------------------------------------------------
  const rawLogHeaders = [
    "Date",
    "Shift",
    "Line",
    "Machine",
    "Machine ID",
    "Temp?",
    "Run #",
    "Operator",
    "Item Name",
    "Item Code",
    "Operation",
    "Cycle Time",
    "OT (m)",
    "Planned Mins",
    "Operating Mins",
    "Std Output",
    "Actual Output",
    "Good Output",
    "Plan %",
    "NO/DISC",
    "TOOL CHANGE",
    "TOOL FIXING",
    "POWER",
    "OPERATOR",
    "BREAK DOWN",
    "FIX/PROG",
    "REWORK",
    "MISC.",
    "Total BD (m)",
    "Avail %",
    "Prod %",
    "Qual %",
    "OEE %",
    "Remarks",
  ];

  const sortedFiltered = [...filteredRows].sort((a, b) => {
    const dCmp = (b.date || "").localeCompare(a.date || "");
    if (dCmp !== 0) return dCmp;
    const sCmp = (a.shift || "").localeCompare(b.shift || "");
    if (sCmp !== 0) return sCmp;
    return (a.machineName || "").localeCompare(b.machineName || "");
  });

  const rawLogRows: (string | number)[][] = sortedFiltered.map(formatEnrichedLogRow);
  const rawLogTotals: (string | number)[] = [
    "TOTALS / OVERALL",
    "-",
    "-",
    "-",
    "-",
    "-",
    sortedFiltered.length,
    "-",
    "-",
    "-",
    "-",
    "-",
    overallMetrics.totalOvertimeMinutes,
    overallMetrics.plannedMinutes,
    overallMetrics.operatingMinutes,
    overallMetrics.totalStd,
    overallMetrics.totalActual,
    overallMetrics.goodOutput,
    `${overallMetrics.planAchievementPct}%`,
    overallMetrics.breakdownTotals.noDisc,
    overallMetrics.breakdownTotals.change,
    overallMetrics.breakdownTotals.toolFixing,
    overallMetrics.breakdownTotals.power,
    overallMetrics.breakdownTotals.operator,
    overallMetrics.breakdownTotals.machineBreakdown,
    overallMetrics.breakdownTotals.fixProgSettings,
    overallMetrics.breakdownTotals.rework,
    overallMetrics.breakdownTotals.miscellaneous,
    overallMetrics.downtimeMinutes,
    `${overallMetrics.availabilityPct}%`,
    formatProdExcel(overallMetrics.productivityPctDisplay),
    `${overallMetrics.qualityPct}%`,
    `${overallMetrics.oeePct}%`,
    "-",
  ];

  const ws7 = buildStyledWorksheet({
    title: "Filtered Shift Production Logs",
    metadata: metadataList,
    sectionTitle: "DETAILED AUDIT LOGS FOR ACTIVE FILTER RANGE",
    headers: rawLogHeaders,
    rows: rawLogRows,
    totalsRow: rawLogTotals,
  });
  XLSX.utils.book_append_sheet(wb, ws7, sanitizeSheetName("Filtered Shift Logs", usedNames));

  const filename = `Analytics_Report_${formatDateRangeFileTag(
    activeFilters.fromDate,
    activeFilters.toDate
  )}.xlsx`;
  XLSX.writeFile(wb, filename);
}

// ============================================================================
// EXPORT ACTION 4: Active Analytics Tab Workbook (2 Sheets)
// ============================================================================

export interface ExportActiveAnalyticsTabParams {
  tab: "product" | "line" | "shift" | "period" | "machine";
  filteredRows: EnrichedAnalyticsRow[];
  activeFilters: ActiveFiltersMetadata;
  periodGranularity?: "day" | "week";
  masterData?: MasterDataState;
  shiftItemTotals?: ShiftItemProductionRow[];
  mtdItemTotals?: ShiftItemProductionRow[];
  mtdRangeLabel?: string;
  qcInspections?: QcBatchInspection[];
  machineGroupBy?: MachineGroupByMode;
  groupedMachines?: MachineMatrixGroup[];
  machineMatrixView?: "oee" | "dt";
  groupByItemGroup?: boolean;
}

export async function exportActiveAnalyticsTabExcel(params: ExportActiveAnalyticsTabParams): Promise<void> {
  const XLSX = await loadXlsx();
  const {
    tab,
    filteredRows,
    activeFilters,
    periodGranularity = "day",
    masterData,
    shiftItemTotals,
    mtdItemTotals,
    mtdRangeLabel,
    qcInspections,
    machineGroupBy = "none",
    groupedMachines,
    machineMatrixView = "oee",
    groupByItemGroup = false,
  } = params;
  const wb = XLSX.utils.book_new();
  const usedNames = new Set<string>();

  const overallMetrics = calculateOeeMetrics(filteredRows);
  const metadataList = buildFilterMetadataList(activeFilters);

  let tabSheetTitle = "Analytics Matrix";
  let tabSectionTitle = "MAIN DATA TABLE";
  let tabHeaders: string[] = [];
  let tabRows: (string | number)[][] = [];
  let tabTotals: (string | number)[] = [];
  let tabRowStyleHints: Record<number, "group_header" | "group_subtotal"> | undefined;

  if (tab === "product") {
    tabSheetTitle = "Product Matrix";
    tabSectionTitle = "PRODUCT TRACEABILITY & SPLIT RUNS MATRIX";
    const mtdColHeader = mtdRangeLabel
      ? `Cum. Prod (MTD: ${mtdRangeLabel})`
      : "Cum. Prod (MTD)";
    tabHeaders = [
      "Product Name",
      "Product Code",
      "Item Group",
      "Total Prod (Pre-QC)",
      mtdColHeader,
      "Line",
      "Machine",
      "Temp?",
      "Split Runs",
      "Operation",
      "Runs",
      "Std Output",
      "Actual Output",
      "Good Output",
      "Plan %",
      "NO/DISC",
      "TOOL CHANGE",
      "TOOL FIXING",
      "POWER",
      "OPERATOR",
      "BREAK DOWN",
      "FIX/PROG",
      "REWORK",
      "MISC.",
      "Total BD (m)",
      "Avail %",
      "Prod %",
      "Qual %",
      "OEE %",
    ];

    const products = buildProductLineMachineMatrix(
      filteredRows,
      shiftItemTotals,
      masterData?.machines,
      qcInspections,
      masterData?.items,
      mtdItemTotals,
      mtdRangeLabel,
      masterData?.itemGroups
    );
    const appendProductMatrixRows = (p: (typeof products)[number]) => {
      const pPreQc = p.preQcProduction ?? p.finishedProduction ?? 0;
      const pMtd = p.cumulativeMtdProd ?? 0;
      const grpLabel = p.itemGroupName || "Ungrouped";
      if (p.matrix.length === 0) {
        tabRows.push([
          p.productName,
          p.productCode || "—",
          grpLabel,
          pPreQc,
          pMtd,
          p.lines.join(", ") || "—",
          "—",
          "—",
          "—",
          "—",
          0,
          0,
          0,
          0,
          "0%",
          0,
          0,
          0,
          0,
          0,
          0,
          0,
          0,
          0,
          0,
          "100%",
          "—",
          "100%",
          "0%",
        ]);
        return;
      }
      for (const m of p.matrix) {
        tabRows.push([
          p.productName,
          p.productCode || "—",
          grpLabel,
          pPreQc,
          pMtd,
          m.line,
          m.machineName,
          m.isTempMachine ? "TEMP" : "Perm",
          m.splitRunsCount > 0 ? `Split (${m.runNos.join(",")})` : "1",
          m.operation,
          m.metrics.rowCount,
          m.stdOutput,
          m.actualOutput,
          m.goodOutput,
          `${m.metrics.planAchievementPct}%`,
          m.metrics.breakdownTotals.noDisc,
          m.metrics.breakdownTotals.change,
          m.metrics.breakdownTotals.toolFixing,
          m.metrics.breakdownTotals.power,
          m.metrics.breakdownTotals.operator,
          m.metrics.breakdownTotals.machineBreakdown,
          m.metrics.breakdownTotals.fixProgSettings,
          m.metrics.breakdownTotals.rework,
          m.metrics.breakdownTotals.miscellaneous,
          m.breakdownMinutes,
          `${m.metrics.availabilityPct}%`,
          formatProdExcel(m.metrics.productivityPctDisplay),
          `${m.metrics.qualityPct}%`,
          `${m.metrics.oeePct}%`,
        ]);
      }
    };

    if (groupByItemGroup) {
      tabRowStyleHints = {};
      const grpMap = new Map<string, { label: string; isUngrouped: boolean; items: (typeof products) }>();
      for (const p of products) {
        const key = p.itemGroupId != null ? `grp_${p.itemGroupId}` : "__UNGROUPED__";
        const label = p.itemGroupName || "Ungrouped Items";
        const entry = grpMap.get(key);
        if (entry) entry.items.push(p);
        else grpMap.set(key, { label, isUngrouped: p.itemGroupId == null, items: [p] });
      }
      const sortedGroups = Array.from(grpMap.values()).sort((a, b) => {
        if (a.isUngrouped !== b.isUngrouped) return a.isUngrouped ? 1 : -1;
        return a.label.localeCompare(b.label);
      });
      for (const grp of sortedGroups) {
        const grpPreQc = grp.items.reduce((s, p) => s + (p.preQcProduction ?? p.finishedProduction ?? 0), 0);
        const grpMtd = grp.items.reduce((s, p) => s + (p.cumulativeMtdProd ?? 0), 0);
        const grpRuns = grp.items.reduce((s, p) => s + p.metrics.rowCount, 0);
        const grpStd = grp.items.reduce((s, p) => s + p.metrics.totalStd, 0);
        const grpAct = grp.items.reduce((s, p) => s + p.metrics.totalActual, 0);
        const grpGood = grp.items.reduce((s, p) => s + p.metrics.goodOutput, 0);
        const grpDt = grp.items.reduce((s, p) => s + p.metrics.downtimeMinutes, 0);
        tabRowStyleHints[tabRows.length] = "group_subtotal";
        tabRows.push([
          `GROUP: ${grp.label} (${grp.items.length} items)`,
          "—",
          grp.label,
          grpPreQc,
          grpMtd,
          "—",
          "—",
          "—",
          "—",
          "—",
          grpRuns,
          grpStd,
          grpAct,
          grpGood,
          grpStd > 0 ? `${Math.round((grpAct / grpStd) * 100)}%` : "0%",
          0,
          0,
          0,
          0,
          0,
          0,
          0,
          0,
          0,
          grpDt,
          "—",
          "—",
          "—",
          "—",
        ]);
        for (const p of grp.items) appendProductMatrixRows(p);
      }
    } else {
      for (const p of products) appendProductMatrixRows(p);
    }

    tabTotals = [
      "TOTALS / OVERALL",
      "-",
      "-",
      products.reduce((acc, p) => acc + (p.preQcProduction ?? p.finishedProduction ?? 0), 0),
      products.reduce((acc, p) => acc + (p.cumulativeMtdProd ?? 0), 0),
      "-",
      `${filteredRows.length} runs`,
      "-",
      "-",
      "-",
      overallMetrics.rowCount,
      overallMetrics.totalStd,
      overallMetrics.totalActual,
      overallMetrics.goodOutput,
      `${overallMetrics.planAchievementPct}%`,
      overallMetrics.breakdownTotals.noDisc,
      overallMetrics.breakdownTotals.change,
      overallMetrics.breakdownTotals.toolFixing,
      overallMetrics.breakdownTotals.power,
      overallMetrics.breakdownTotals.operator,
      overallMetrics.breakdownTotals.machineBreakdown,
      overallMetrics.breakdownTotals.fixProgSettings,
      overallMetrics.breakdownTotals.rework,
      overallMetrics.breakdownTotals.miscellaneous,
      overallMetrics.downtimeMinutes,
      `${overallMetrics.availabilityPct}%`,
      formatProdExcel(overallMetrics.productivityPctDisplay),
      `${overallMetrics.qualityPct}%`,
      `${overallMetrics.oeePct}%`,
    ];
  } else if (tab === "line") {
    tabSheetTitle = "Line Performance";
    tabSectionTitle = "PRODUCTION LINE EFFICIENCY & BALANCING";
    tabHeaders = [
      "Line Name",
      "Total Machines",
      "Perm Machines",
      "Temp Machines",
      "Target (Std)",
      "Actual Output",
      "Good Output",
      "Total Prod (Pre-QC)",
      "Plan %",
      "Downtime (m)",
      "DT Breakdown",
      "Avail %",
      "Prod %",
      "Qual %",
      "Line OEE %",
    ];

    const lines = groupByLine(filteredRows, shiftItemTotals);
    tabRows = lines.map((l) => [
      l.line,
      l.machineCount,
      l.permMachineCount,
      l.tempMachineCount,
      l.metrics.totalStd,
      l.metrics.totalActual,
      l.metrics.goodOutput,
      l.preQcProduction ?? l.finishedProduction ?? 0,
      `${l.metrics.planAchievementPct}%`,
      l.metrics.downtimeMinutes,
      formatMetricsDtBreakdownText(l.metrics),
      `${l.metrics.availabilityPct}%`,
      formatProdExcel(l.metrics.productivityPctDisplay),
      `${l.metrics.qualityPct}%`,
      `${l.metrics.oeePct}%`,
    ]);

    tabTotals = [
      "PLANT TOTAL",
      lines.reduce((acc, l) => acc + l.machineCount, 0),
      lines.reduce((acc, l) => acc + l.permMachineCount, 0),
      lines.reduce((acc, l) => acc + l.tempMachineCount, 0),
      overallMetrics.totalStd,
      overallMetrics.totalActual,
      overallMetrics.goodOutput,
      lines.reduce((acc, l) => acc + (l.preQcProduction ?? l.finishedProduction ?? 0), 0),
      `${overallMetrics.planAchievementPct}%`,
      overallMetrics.downtimeMinutes,
      formatMetricsDtBreakdownText(overallMetrics),
      `${overallMetrics.availabilityPct}%`,
      formatProdExcel(overallMetrics.productivityPctDisplay),
      `${overallMetrics.qualityPct}%`,
      `${overallMetrics.oeePct}%`,
    ];
  } else if (tab === "shift") {
    tabSheetTitle = "Shift Efficiency";
    tabSectionTitle = "SHIFT EFFICIENCY & COMPARISON";
    tabHeaders = [
      "Shift Name",
      "Active Machines",
      "Target (Std)",
      "Actual Output",
      "Good Output",
      "Total Prod (Pre-QC)",
      "Specific Items (Pre-QC)",
      "Items Produced",
      "Plan %",
      "Downtime (m)",
      "DT Breakdown",
      "Avail %",
      "Prod %",
      "Qual %",
      "Shift OEE %",
    ];

    const shifts = groupByShift(filteredRows, shiftItemTotals, qcInspections, masterData?.items);
    const shiftTabDistinctPreQcKeys = new Set<string>();
    for (const s of shifts) {
      for (const it of s.producedItems) {
        if (it.preQcProd > 0) shiftTabDistinctPreQcKeys.add(it.canonicalKey);
      }
    }
    tabRows = shifts.map((s) => [
      s.shift,
      s.machineCount,
      s.metrics.totalStd,
      s.metrics.totalActual,
      s.metrics.goodOutput,
      s.preQcProduction ?? s.finishedProduction ?? 0,
      s.preQcItemCount,
      s.producedItems.length > 0
        ? s.producedItems
            .map((it) =>
              `${it.itemName}: ${
                it.preQcProd > 0
                  ? `${it.preQcProd} pcs`
                  : `${it.machineOps} ops`
              }`
            )
            .join(", ")
        : "—",
      `${s.metrics.planAchievementPct}%`,
      s.metrics.downtimeMinutes,
      formatMetricsDtBreakdownText(s.metrics),
      `${s.metrics.availabilityPct}%`,
      formatProdExcel(s.metrics.productivityPctDisplay),
      `${s.metrics.qualityPct}%`,
      `${s.metrics.oeePct}%`,
    ]);

    tabTotals = [
      "PLANT TOTAL",
      "-",
      overallMetrics.totalStd,
      overallMetrics.totalActual,
      overallMetrics.goodOutput,
      shifts.reduce((acc, s) => acc + (s.preQcProduction ?? s.finishedProduction ?? 0), 0),
      shiftTabDistinctPreQcKeys.size,
      `${shiftTabDistinctPreQcKeys.size} distinct items`,
      `${overallMetrics.planAchievementPct}%`,
      overallMetrics.downtimeMinutes,
      formatMetricsDtBreakdownText(overallMetrics),
      `${overallMetrics.availabilityPct}%`,
      formatProdExcel(overallMetrics.productivityPctDisplay),
      `${overallMetrics.qualityPct}%`,
      `${overallMetrics.oeePct}%`,
    ];
  } else if (tab === "period") {
    tabSheetTitle = periodGranularity === "week" ? "Weekly Trends" : "Daily Trends";
    tabSectionTitle = `CHRONOLOGICAL PERFORMANCE TRENDS (${periodGranularity.toUpperCase()})`;
    const periodHeader = periodGranularity === "week" ? "ISO Week Range" : "Date";
    tabHeaders = [
      periodHeader,
      "Items Count",
      "Target (Std)",
      "Actual Output",
      "Good Output",
      "Total Prod (Pre-QC)",
      "Plan %",
      "Downtime (m)",
      "DT Breakdown",
      "Avail %",
      "Prod %",
      "Qual %",
      "Period OEE %",
    ];

    const periods = groupByPeriod(filteredRows, periodGranularity, shiftItemTotals, masterData?.items);
    tabRows = periods.map((p) => [
      p.periodLabel,
      p.itemsProduced.length,
      p.metrics.totalStd,
      p.metrics.totalActual,
      p.metrics.goodOutput,
      p.preQcProduction ?? p.finishedProduction ?? 0,
      `${p.metrics.planAchievementPct}%`,
      p.metrics.downtimeMinutes,
      formatMetricsDtBreakdownText(p.metrics),
      `${p.metrics.availabilityPct}%`,
      formatProdExcel(p.metrics.productivityPctDisplay),
      `${p.metrics.qualityPct}%`,
      `${p.metrics.oeePct}%`,
    ]);

    tabTotals = [
      "TOTAL / OVERALL",
      "-",
      overallMetrics.totalStd,
      overallMetrics.totalActual,
      overallMetrics.goodOutput,
      periods.reduce((acc, p) => acc + (p.preQcProduction ?? p.finishedProduction ?? 0), 0),
      `${overallMetrics.planAchievementPct}%`,
      overallMetrics.downtimeMinutes,
      formatMetricsDtBreakdownText(overallMetrics),
      `${overallMetrics.availabilityPct}%`,
      formatProdExcel(overallMetrics.productivityPctDisplay),
      `${overallMetrics.qualityPct}%`,
      `${overallMetrics.oeePct}%`,
    ];
  } else {
    // Machine
    if (machineMatrixView === "dt") {
      tabSheetTitle = "Machine Downtime Matrix";
      metadataList.push({
        label: "View Mode",
        value: "Machine Downtime Categories",
      });

      tabHeaders = [
        "Machine",
        "Line",
        "Runs",
        "NO/DISC",
        "TOOL CHANGE",
        "TOOL FIXING",
        "POWER",
        "OPERATOR",
        "BREAK DOWN",
        "FIX/PROG",
        "REWORK",
        "MISC.",
        "Total BD (m)",
        "BD %",
        "Top Cause",
      ];

      const grandDt = sumBreakdownCategories(filteredRows);
      let totalRuns = 0;

      if (machineGroupBy !== "none") {
        const groups =
          groupedMachines && groupedMachines.length > 0
            ? groupedMachines
            : buildGroupedMachineMatrix(
                filteredRows,
                machineGroupBy,
                (a, b) => b.breakdowns.totalBdMinutes - a.breakdowns.totalBdMinutes,
                shiftItemTotals,
                masterData?.items
              );

        metadataList.push({
          label: "Group Mode",
          value: machineGroupBy === "line" ? "Grouped by Line" : "Grouped by Item",
        });
        tabSectionTitle =
          machineGroupBy === "line"
            ? "MACHINE DOWNTIME CATEGORY MATRIX (GROUPED BY LINE)"
            : "MACHINE DOWNTIME CATEGORY MATRIX (GROUPED BY ITEM)";

        tabRowStyleHints = {};
        let totalMachineEntries = 0;

        for (const group of groups) {
          const displayGroupName = group.groupSubLabel
            ? `${group.groupLabel} (${group.groupSubLabel})`
            : group.groupLabel;

          const headerRowIdx = tabRows.length;
          tabRowStyleHints[headerRowIdx] = "group_header";
          tabRows.push([
            `${displayGroupName} (${group.machinesCount} ${group.machinesCount === 1 ? "Machine" : "Machines"})`,
            group.groupType === "item" && group.groupKey !== "__unspecified__"
              ? `Pre-QC: ${(group.preQcProduction ?? 0).toLocaleString()} pcs`
              : group.groupType === "line"
                ? group.groupLabel
                : "—",
            group.metrics.rowCount,
            group.breakdowns.bdNoDisc,
            group.breakdowns.bdChange,
            group.breakdowns.bdToolFixing,
            group.breakdowns.bdPower,
            group.breakdowns.bdOperator,
            group.breakdowns.bdMachine,
            group.breakdowns.bdFixProg,
            group.breakdowns.bdRework,
            group.breakdowns.bdMisc,
            group.breakdowns.totalBdMinutes,
            `${group.breakdowns.bdPct}%`,
            group.breakdowns.topBdCategory ?? "None",
          ]);

          for (const m of group.machines) {
            totalMachineEntries++;
            totalRuns += m.metrics.rowCount;
            tabRows.push([
              m.isTempMachine ? `${m.machineName} [TEMP]` : m.machineName,
              m.line,
              m.metrics.rowCount,
              m.breakdowns.bdNoDisc,
              m.breakdowns.bdChange,
              m.breakdowns.bdToolFixing,
              m.breakdowns.bdPower,
              m.breakdowns.bdOperator,
              m.breakdowns.bdMachine,
              m.breakdowns.bdFixProg,
              m.breakdowns.bdRework,
              m.breakdowns.bdMisc,
              m.breakdowns.totalBdMinutes,
              `${m.breakdowns.bdPct}%`,
              m.breakdowns.topBdCategory ?? "None",
            ]);
          }

          const subIdx = tabRows.length;
          tabRowStyleHints[subIdx] = "group_subtotal";
          tabRows.push([
            `${displayGroupName} — Subtotal`,
            `${group.machinesCount} machines`,
            group.metrics.rowCount,
            group.breakdowns.bdNoDisc,
            group.breakdowns.bdChange,
            group.breakdowns.bdToolFixing,
            group.breakdowns.bdPower,
            group.breakdowns.bdOperator,
            group.breakdowns.bdMachine,
            group.breakdowns.bdFixProg,
            group.breakdowns.bdRework,
            group.breakdowns.bdMisc,
            group.breakdowns.totalBdMinutes,
            `${group.breakdowns.bdPct}%`,
            group.breakdowns.topBdCategory ?? "None",
          ]);
        }

        tabTotals = [
          "TOTALS / OVERALL",
          `${totalMachineEntries} entries (${groups.length} groups)`,
          totalRuns || filteredRows.length,
          grandDt.bdNoDisc,
          grandDt.bdChange,
          grandDt.bdToolFixing,
          grandDt.bdPower,
          grandDt.bdOperator,
          grandDt.bdMachine,
          grandDt.bdFixProg,
          grandDt.bdRework,
          grandDt.bdMisc,
          grandDt.totalBdMinutes,
          `${grandDt.bdPct}%`,
          grandDt.topBdCategory ?? "None",
        ];
      } else {
        tabSectionTitle = "MACHINE DOWNTIME CATEGORY MATRIX";
        const machines =
          groupedMachines && groupedMachines[0]
            ? groupedMachines[0].machines
            : groupByMachine(filteredRows);

        tabRows = machines.map((m) => {
          totalRuns += m.metrics.rowCount;
          return [
            m.isTempMachine ? `${m.machineName} [TEMP]` : m.machineName,
            m.line,
            m.metrics.rowCount,
            m.breakdowns.bdNoDisc,
            m.breakdowns.bdChange,
            m.breakdowns.bdToolFixing,
            m.breakdowns.bdPower,
            m.breakdowns.bdOperator,
            m.breakdowns.bdMachine,
            m.breakdowns.bdFixProg,
            m.breakdowns.bdRework,
            m.breakdowns.bdMisc,
            m.breakdowns.totalBdMinutes,
            `${m.breakdowns.bdPct}%`,
            m.breakdowns.topBdCategory ?? "None",
          ];
        });

        tabTotals = [
          "TOTALS / OVERALL",
          `${machines.length} machines`,
          totalRuns || filteredRows.length,
          grandDt.bdNoDisc,
          grandDt.bdChange,
          grandDt.bdToolFixing,
          grandDt.bdPower,
          grandDt.bdOperator,
          grandDt.bdMachine,
          grandDt.bdFixProg,
          grandDt.bdRework,
          grandDt.bdMisc,
          grandDt.totalBdMinutes,
          `${grandDt.bdPct}%`,
          grandDt.topBdCategory ?? "None",
        ];
      }
    } else {
      tabSheetTitle = "Machine Matrix";
      const overallProductivity = calculateMachineProductivity(filteredRows);
      metadataList.push({
        label: "Productivity % Formula",
        value: "(Actual × Cycle Time) / Available Time",
      });

      if (machineGroupBy !== "none") {
        const groups =
          groupedMachines && groupedMachines.length > 0
            ? groupedMachines
            : buildGroupedMachineMatrix(
                filteredRows,
                machineGroupBy,
                (a, b) => b.metrics.oeePct - a.metrics.oeePct,
                shiftItemTotals,
                masterData?.items
              );

        const groupLabelTitle = machineGroupBy === "line" ? "Line Group" : "Item Group";
        metadataList.push({
          label: "Group Mode",
          value: machineGroupBy === "line" ? "Grouped by Line" : "Grouped by Item",
        });
        tabSectionTitle =
          machineGroupBy === "line"
            ? "MACHINE MATRIX & RANKING (GROUPED BY LINE)"
            : "MACHINE MATRIX & RANKING (GROUPED BY ITEM)";

        tabHeaders = [
          groupLabelTitle,
          "Machine Name",
          "Machine ID",
          "Line",
          "Type",
          "Split Runs",
          "Target (Std)",
          "Actual Output",
          "Good Output",
          "Plan %",
          "Downtime (m)",
          "DT Breakdown",
          "Avail %",
          "Prod %",
          "Qual %",
          "Machine OEE %",
        ];

        tabRowStyleHints = {};
        let totalMachinesAllocated = 0;
        let totalSplitRuns = 0;

        for (const group of groups) {
          const displayGroupName = group.groupSubLabel
            ? `${group.groupLabel} (${group.groupSubLabel})`
            : group.groupLabel;

          const headerRowIdx = tabRows.length;
          tabRowStyleHints[headerRowIdx] = "group_header";
          tabRows.push([
            displayGroupName,
            `${group.machinesCount} Machines`,
            group.groupType === "item" && group.groupKey !== "__unspecified__"
              ? `Pre-QC: ${(group.preQcProduction ?? 0).toLocaleString()} pcs`
              : "—",
            group.groupType === "line" ? group.groupLabel : "—",
            "—",
            group.machines.reduce((acc, m) => acc + m.splitRunsCount, 0),
            group.metrics.totalStd,
            group.metrics.totalActual,
            group.metrics.goodOutput,
            `${group.metrics.planAchievementPct}%`,
            group.metrics.downtimeMinutes,
            formatMetricsDtBreakdownText(group.metrics),
            `${group.metrics.availabilityPct}%`,
            formatProdExcel(group.productivityPct),
            `${group.metrics.qualityPct}%`,
            `${group.metrics.oeePct}%`,
          ]);

          for (const m of group.machines) {
            totalMachinesAllocated++;
            totalSplitRuns += m.splitRunsCount;
            tabRows.push([
              displayGroupName,
              m.machineName,
              m.machineId,
              m.line,
              m.isTempMachine ? "TEMP" : "Perm",
              m.splitRunsCount,
              m.metrics.totalStd,
              m.metrics.totalActual,
              m.metrics.goodOutput,
              `${m.metrics.planAchievementPct}%`,
              m.metrics.downtimeMinutes,
              formatMetricsDtBreakdownText(m.metrics),
              `${m.metrics.availabilityPct}%`,
              formatProdExcel(m.productivityPct),
              `${m.metrics.qualityPct}%`,
              `${m.metrics.oeePct}%`,
            ]);
          }

          const subIdx = tabRows.length;
          tabRowStyleHints[subIdx] = "group_subtotal";
          tabRows.push([
            `${displayGroupName} — Subtotal`,
            `${group.machinesCount} machines`,
            "—",
            "—",
            "—",
            group.machines.reduce((acc, m) => acc + m.splitRunsCount, 0),
            group.metrics.totalStd,
            group.metrics.totalActual,
            group.metrics.goodOutput,
            `${group.metrics.planAchievementPct}%`,
            group.metrics.downtimeMinutes,
            formatMetricsDtBreakdownText(group.metrics),
            `${group.metrics.availabilityPct}%`,
            formatProdExcel(group.productivityPct),
            `${group.metrics.qualityPct}%`,
            `${group.metrics.oeePct}%`,
          ]);
        }

        tabTotals = [
          "TOTALS / OVERALL",
          `${totalMachinesAllocated} machine entries (${groups.length} groups)`,
          "—",
          "—",
          "—",
          totalSplitRuns,
          overallMetrics.totalStd,
          overallMetrics.totalActual,
          overallMetrics.goodOutput,
          `${overallMetrics.planAchievementPct}%`,
          overallMetrics.downtimeMinutes,
          formatMetricsDtBreakdownText(overallMetrics),
          `${overallMetrics.availabilityPct}%`,
          formatProdExcel(overallProductivity.productivityPct),
          `${overallMetrics.qualityPct}%`,
          `${overallMetrics.oeePct}%`,
        ];
      } else {
        tabSectionTitle = "MACHINE MATRIX & RANKING";
        tabHeaders = [
          "Machine Name",
          "Machine ID",
          "Line",
          "Type",
          "Split Runs",
          "Target (Std)",
          "Actual Output",
          "Good Output",
          "Plan %",
          "Downtime (m)",
          "DT Breakdown",
          "Avail %",
          "Prod %",
          "Qual %",
          "Machine OEE %",
        ];

        const machines =
          groupedMachines && groupedMachines[0]
            ? groupedMachines[0].machines
            : groupByMachine(filteredRows);
        tabRows = machines.map((m) => [
          m.machineName,
          m.machineId,
          m.line,
          m.isTempMachine ? "TEMP" : "Perm",
          m.splitRunsCount,
          m.metrics.totalStd,
          m.metrics.totalActual,
          m.metrics.goodOutput,
          `${m.metrics.planAchievementPct}%`,
          m.metrics.downtimeMinutes,
          formatMetricsDtBreakdownText(m.metrics),
          `${m.metrics.availabilityPct}%`,
          formatProdExcel(m.productivityPct),
          `${m.metrics.qualityPct}%`,
          `${m.metrics.oeePct}%`,
        ]);

        tabTotals = [
          "TOTALS / OVERALL",
          `${machines.length} machines`,
          "-",
          "-",
          machines.reduce((acc, m) => acc + m.splitRunsCount, 0),
          overallMetrics.totalStd,
          overallMetrics.totalActual,
          overallMetrics.goodOutput,
          `${overallMetrics.planAchievementPct}%`,
          overallMetrics.downtimeMinutes,
          formatMetricsDtBreakdownText(overallMetrics),
          `${overallMetrics.availabilityPct}%`,
          formatProdExcel(overallProductivity.productivityPct),
          `${overallMetrics.qualityPct}%`,
          `${overallMetrics.oeePct}%`,
        ];
      }
    }
  }

  const ws1 = buildStyledWorksheet({
    title: tabSheetTitle,
    metadata: metadataList,
    sectionTitle: tabSectionTitle,
    headers: tabHeaders,
    rows: tabRows,
    totalsRow: tabTotals,
    rowStyleHints: tabRowStyleHints,
  });
  XLSX.utils.book_append_sheet(wb, ws1, sanitizeSheetName(tabSheetTitle, usedNames));

  // Supporting Daily Shift-Item sheet when exporting Chronological Trends (By Day)
  if (tab === "period" && periodGranularity === "day") {
    appendDailyShiftItemSheet({
      wb,
      usedNames,
      filteredRows,
      shiftItemTotals,
      masterData,
      qcInspections,
      metadataList,
      overallMetrics,
    });
  }

  // Sheet 2: Supporting Shift Logs
  const shiftLogsHeaders = [
    "Date",
    "Shift",
    "Line",
    "Machine",
    "Machine ID",
    "Temp?",
    "Run #",
    "Operator",
    "Item Name",
    "Item Code",
    "Operation",
    "Cycle Time",
    "OT (m)",
    "Planned Mins",
    "Operating Mins",
    "Std Output",
    "Actual Output",
    "Good Output",
    "Plan %",
    "NO/DISC",
    "TOOL CHANGE",
    "TOOL FIXING",
    "POWER",
    "OPERATOR",
    "BREAK DOWN",
    "FIX/PROG",
    "REWORK",
    "MISC.",
    "Total BD (m)",
    "Avail %",
    "Prod %",
    "Qual %",
    "OEE %",
    "Remarks",
  ];

  const sortedFiltered = [...filteredRows].sort((a, b) => {
    const dCmp = (b.date || "").localeCompare(a.date || "");
    if (dCmp !== 0) return dCmp;
    const sCmp = (a.shift || "").localeCompare(b.shift || "");
    if (sCmp !== 0) return sCmp;
    return (a.machineName || "").localeCompare(b.machineName || "");
  });

  const shiftLogsRows: (string | number)[][] = sortedFiltered.map(formatEnrichedLogRow);
  const shiftLogsTotals: (string | number)[] = [
    "TOTALS / OVERALL",
    "-",
    "-",
    "-",
    "-",
    "-",
    sortedFiltered.length,
    "-",
    "-",
    "-",
    "-",
    "-",
    overallMetrics.totalOvertimeMinutes,
    overallMetrics.plannedMinutes,
    overallMetrics.operatingMinutes,
    overallMetrics.totalStd,
    overallMetrics.totalActual,
    overallMetrics.goodOutput,
    `${overallMetrics.planAchievementPct}%`,
    overallMetrics.breakdownTotals.noDisc,
    overallMetrics.breakdownTotals.change,
    overallMetrics.breakdownTotals.toolFixing,
    overallMetrics.breakdownTotals.power,
    overallMetrics.breakdownTotals.operator,
    overallMetrics.breakdownTotals.machineBreakdown,
    overallMetrics.breakdownTotals.fixProgSettings,
    overallMetrics.breakdownTotals.rework,
    overallMetrics.breakdownTotals.miscellaneous,
    overallMetrics.downtimeMinutes,
    `${overallMetrics.availabilityPct}%`,
    formatProdExcel(overallMetrics.productivityPctDisplay),
    `${overallMetrics.qualityPct}%`,
    `${overallMetrics.oeePct}%`,
    "-",
  ];

  const ws2 = buildStyledWorksheet({
    title: "Supporting Shift Production Logs",
    metadata: metadataList,
    sectionTitle: "DETAILED LOGS MATCHING ACTIVE FILTER",
    headers: shiftLogsHeaders,
    rows: shiftLogsRows,
    totalsRow: shiftLogsTotals,
  });
  XLSX.utils.book_append_sheet(wb, ws2, sanitizeSheetName("Supporting Shift Logs", usedNames));

  const cleanTab = sanitizeFileName(tabSheetTitle);
  const filename = `Analytics_${cleanTab}_${formatDateRangeFileTag(
    activeFilters.fromDate,
    activeFilters.toDate
  )}.xlsx`;
  XLSX.writeFile(wb, filename);
}

// ============================================================================
// EXPORT ACTION 5: Machine Drilldown Detail Workbook (5 Sheets)
// ============================================================================

export interface ExportMachineDetailParams {
  machineAnalytics: MachineDetailAnalytics;
  fromDate: string;
  toDate: string;
  shiftFilter?: string;
  activeFilters?: {
    line?: string;
    operator?: string;
  };
}

export async function exportMachineDetailExcel(params: ExportMachineDetailParams): Promise<void> {
  const XLSX = await loadXlsx();
  const { machineAnalytics, fromDate, toDate, shiftFilter = "ALL" } = params;
  const {
    machineMeta,
    overallMetrics,
    configuredCapabilities,
    operationsPerformed,
    operatorBreakdown,
    dailySummary,
    shiftLogHistory,
  } = machineAnalytics;

  const wb = XLSX.utils.book_new();
  const usedNames = new Set<string>();

  const commonMeta = [
    { label: "MACHINE NAME", value: machineMeta.name },
    { label: "MACHINE ID", value: machineMeta.id },
    { label: "LINE", value: machineMeta.line },
    { label: "MACHINE TYPE", value: machineMeta.isTempMachine ? "Temporary Machine (TEMP)" : "Permanent Machine" },
    {
      label: fromDate && toDate && fromDate === toDate ? "DATE" : "DATE RANGE",
      value: formatDateRangeValue(fromDate, toDate),
    },
    { label: "SHIFT FILTER", value: shiftFilter },
    { label: "OEE FORMULA", value: OEE_FORMULA_NOTE },
    { label: "EXPORTED AT", value: new Date().toLocaleString() },
  ];

  // --------------------------------------------------------------------------
  // Sheet 1: Machine Summary
  // --------------------------------------------------------------------------
  const summaryKpis = [
    { label: "Machine OEE %", value: `${overallMetrics.oeePct}%` },
    { label: "Availability %", value: `${overallMetrics.availabilityPct}%` },
    { label: "Productivity %", value: formatProdExcel(overallMetrics.productivityPctDisplay) },
    { label: "Plan %", value: `${overallMetrics.planAchievementPct}%` },
    { label: "Quality %", value: `${overallMetrics.qualityPct}%` },
    { label: "Actual Output", value: `${overallMetrics.totalActual} pcs` },
    { label: "Target (Std)", value: `${overallMetrics.totalStd} pcs` },
    { label: "Good Output", value: `${overallMetrics.goodOutput} pcs` },
    { label: "Total Downtime", value: `${overallMetrics.downtimeMinutes} mins` },
    {
      label: "Total OT Hours",
      value: `${(overallMetrics.totalOvertimeMinutes / 60).toFixed(1)} hrs (${overallMetrics.totalOvertimeMinutes}m)`,
    },
  ];

  const oeeSection: StyledWorksheetSection = {
    sectionTitle: "OVERALL OEE & PRODUCTIVITY KPIS",
    headers: ["Metric", "Value", "Notes / Unit"],
    rows: [
      [
        "Machine OEE %",
        `${overallMetrics.oeePct}%`,
        "Availability × Productivity × Quality (100%)",
      ],
      [
        "Availability %",
        `${overallMetrics.availabilityPct}%`,
        "Operating Time / Planned Shift Time",
      ],
      [
        "Productivity %",
        formatProdExcel(overallMetrics.productivityPctDisplay),
        "(Actual × CT) / (Planned Time − Break Down − Power)",
      ],
      [
        "Quality %",
        `${overallMetrics.qualityPct}%`,
        overallMetrics.totalQcDefects && overallMetrics.totalQcDefects > 0
          ? `Post-QC (${overallMetrics.goodOutput}/${overallMetrics.totalActual} good · ${overallMetrics.totalQcDefects} defects)`
          : "Post-QC Quality (100% if Pending QC)",
      ],
      [
        "Plan Achievement %",
        `${overallMetrics.planAchievementPct}%`,
        "Actual Output / Scheduled Target (Std)",
      ],
    ],
  };

  const volumeSection: StyledWorksheetSection = {
    sectionTitle: "PRODUCTION VOLUME TOTALS",
    headers: ["Metric", "Value", "Unit"],
    rows: [
      ["Scheduled Target (Std)", overallMetrics.totalStd, "pcs"],
      ["Actual Output", overallMetrics.totalActual, "pcs"],
      ["Good Output", overallMetrics.goodOutput, "pcs"],
    ],
  };

  const timeSection: StyledWorksheetSection = {
    sectionTitle: "TIME UTILIZATION TOTALS",
    headers: ["Metric", "Value", "Unit"],
    rows: [
      ["Planned Shift Time", overallMetrics.plannedMinutes, "mins"],
      ["Overtime Logged", overallMetrics.totalOvertimeMinutes, "mins"],
      [
        "Available Time (Excl. Power + Break Down)",
        overallMetrics.availableMinutes,
        "mins",
      ],
      [
        "Availability Loss (Power + Break Down)",
        overallMetrics.availabilityLossMinutes,
        "mins",
      ],
      ["Operating Time", overallMetrics.operatingMinutes, "mins"],
      ["Total Breakdown Downtime", overallMetrics.downtimeMinutes, "mins"],
      ["Ideal Run Time", overallMetrics.idealRunMinutes, "mins"],
      ["Total Shift Runs", overallMetrics.rowCount, "runs"],
    ],
  };

  const dtHeaders = ["Category Code", "Category Name", "Downtime (mins)", "% of Total Downtime"];
  const dtRows = [
    [
      "NO/DISC",
      "No Operator / Discussion",
      overallMetrics.breakdownTotals.noDisc,
      overallMetrics.downtimeMinutes > 0
        ? `${Math.round((overallMetrics.breakdownTotals.noDisc / overallMetrics.downtimeMinutes) * 100)}%`
        : "0%",
    ],
    [
      "TOOL CHANGE",
      "Tool / Insert / Setup Change",
      overallMetrics.breakdownTotals.change,
      overallMetrics.downtimeMinutes > 0
        ? `${Math.round((overallMetrics.breakdownTotals.change / overallMetrics.downtimeMinutes) * 100)}%`
        : "0%",
    ],
    [
      "TOOL FIXING",
      "Tool Fixing / Adjustment",
      overallMetrics.breakdownTotals.toolFixing,
      overallMetrics.downtimeMinutes > 0
        ? `${Math.round((overallMetrics.breakdownTotals.toolFixing / overallMetrics.downtimeMinutes) * 100)}%`
        : "0%",
    ],
    [
      "POWER",
      "Power Interruption / Failure",
      overallMetrics.breakdownTotals.power,
      overallMetrics.downtimeMinutes > 0
        ? `${Math.round((overallMetrics.breakdownTotals.power / overallMetrics.downtimeMinutes) * 100)}%`
        : "0%",
    ],
    [
      "OPERATOR",
      "Operator Absence / Relief Delay",
      overallMetrics.breakdownTotals.operator,
      overallMetrics.downtimeMinutes > 0
        ? `${Math.round((overallMetrics.breakdownTotals.operator / overallMetrics.downtimeMinutes) * 100)}%`
        : "0%",
    ],
    [
      "BREAK DOWN",
      "Mechanical / Electrical Breakdown",
      overallMetrics.breakdownTotals.machineBreakdown,
      overallMetrics.downtimeMinutes > 0
        ? `${Math.round((overallMetrics.breakdownTotals.machineBreakdown / overallMetrics.downtimeMinutes) * 100)}%`
        : "0%",
    ],
    [
      "FIX/PROG",
      "Fixture / Program Settings Adjustment",
      overallMetrics.breakdownTotals.fixProgSettings,
      overallMetrics.downtimeMinutes > 0
        ? `${Math.round((overallMetrics.breakdownTotals.fixProgSettings / overallMetrics.downtimeMinutes) * 100)}%`
        : "0%",
    ],
    [
      "REWORK",
      "Rework / Re-Machining Time",
      overallMetrics.breakdownTotals.rework,
      overallMetrics.downtimeMinutes > 0
        ? `${Math.round((overallMetrics.breakdownTotals.rework / overallMetrics.downtimeMinutes) * 100)}%`
        : "0%",
    ],
    [
      "MISC.",
      "Miscellaneous / Shop Floor Unplanned",
      overallMetrics.breakdownTotals.miscellaneous,
      overallMetrics.downtimeMinutes > 0
        ? `${Math.round((overallMetrics.breakdownTotals.miscellaneous / overallMetrics.downtimeMinutes) * 100)}%`
        : "0%",
    ],
  ];
  const dtTotals = ["TOTAL", "Total Machine Downtime", overallMetrics.downtimeMinutes, "100%"];

  const ws1 = buildStyledWorksheet({
    title: `Machine Analytics Drilldown Report — ${machineMeta.name}`,
    metadata: commonMeta,
    kpiStrip: summaryKpis,
    extraSections: [oeeSection, volumeSection, timeSection],
    sectionTitle: "9-CATEGORY DOWNTIME BREAKDOWN",
    headers: dtHeaders,
    rows: dtRows,
    totalsRow: dtTotals,
  });
  XLSX.utils.book_append_sheet(wb, ws1, sanitizeSheetName("Machine Summary", usedNames));

  // --------------------------------------------------------------------------
  // Sheet 2: Capabilities & Ops
  // --------------------------------------------------------------------------
  const capSection: StyledWorksheetSection = {
    sectionTitle: "CONFIGURED MACHINE CAPABILITIES (MASTER DATA)",
    headers: ["Part / Item Name", "Item Code", "Operation", "Cycle Time (mins)"],
    rows:
      configuredCapabilities.length === 0
        ? [["No master capabilities configured for this machine", "-", "-", "-"]]
        : configuredCapabilities.map((c) => [c.itemName, c.itemCode || "—", c.operation, c.cycleTime]),
  };

  const opsHeaders = [
    "Part / Item Name",
    "Item Code",
    "Operation",
    "Runs",
    "Avg CT (mins)",
    "Target (Std)",
    "Actual Output",
    "Good Output",
    "Downtime (mins)",
    "Avail %",
    "Prod %",
    "Qual %",
    "OEE %",
  ];
  const opsRows =
    operationsPerformed.length === 0
      ? [["No production recorded for this machine in the selected period", "-", "-", "-", "-", "-", "-", "-", "-", "-", "-", "-", "-"]]
      : operationsPerformed.map((op) => [
          op.itemName,
          op.itemCode || "—",
          op.operation,
          op.runsCount,
          op.avgCycleTime,
          op.stdOutput,
          op.actualOutput,
          op.goodOutput,
          op.downtimeMinutes,
          `${op.availabilityPct}%`,
          formatProdExcel(op.productivityPct),
          `${op.qualityPct}%`,
          `${op.oeePct}%`,
        ]);
  const opsTotals =
    operationsPerformed.length === 0
      ? undefined
      : [
          "TOTALS / OVERALL",
          "-",
          "-",
          operationsPerformed.reduce((acc, o) => acc + o.runsCount, 0),
          "-",
          overallMetrics.totalStd,
          overallMetrics.totalActual,
          overallMetrics.goodOutput,
          overallMetrics.downtimeMinutes,
          `${overallMetrics.availabilityPct}%`,
          formatProdExcel(overallMetrics.productivityPctDisplay),
          `${overallMetrics.qualityPct}%`,
          `${overallMetrics.oeePct}%`,
        ];

  const ws2 = buildStyledWorksheet({
    title: `Machine Capabilities & Operations — ${machineMeta.name}`,
    metadata: commonMeta,
    extraSections: [capSection],
    sectionTitle: "OPERATIONS PERFORMED IN SELECTED PERIOD",
    headers: opsHeaders,
    rows: opsRows,
    totalsRow: opsTotals,
  });
  XLSX.utils.book_append_sheet(wb, ws2, sanitizeSheetName("Capabilities & Ops", usedNames));

  // --------------------------------------------------------------------------
  // Sheet 3: Operators
  // --------------------------------------------------------------------------
  const opHeaders = [
    "Operator Name",
    "Shifts Count",
    "Runs Count",
    "Items Worked",
    "Target (Std)",
    "Actual Output",
    "Good Output",
    "Downtime (mins)",
    "Plan %",
    "OEE %",
  ];
  const opRows =
    operatorBreakdown.length === 0
      ? [["No operators recorded for this machine", "-", "-", "-", "-", "-", "-", "-", "-", "-"]]
      : operatorBreakdown.map((ob) => [
          ob.operatorName,
          ob.shiftsCount,
          ob.runsCount,
          ob.itemsRun.join(", ") || "—",
          ob.stdOutput,
          ob.actualOutput,
          ob.goodOutput,
          ob.downtimeMinutes,
          `${ob.planAchievementPct}%`,
          `${ob.oeePct}%`,
        ]);
  const opTotals =
    operatorBreakdown.length === 0
      ? undefined
      : [
          "TOTALS / OVERALL",
          "-",
          operatorBreakdown.reduce((acc, o) => acc + o.runsCount, 0),
          "-",
          overallMetrics.totalStd,
          overallMetrics.totalActual,
          overallMetrics.goodOutput,
          overallMetrics.downtimeMinutes,
          `${overallMetrics.planAchievementPct}%`,
          `${overallMetrics.oeePct}%`,
        ];

  const ws3 = buildStyledWorksheet({
    title: `Operator Performance Breakdown — ${machineMeta.name}`,
    metadata: commonMeta,
    sectionTitle: "OPERATOR PERFORMANCE ON THIS MACHINE",
    headers: opHeaders,
    rows: opRows,
    totalsRow: opTotals,
  });
  XLSX.utils.book_append_sheet(wb, ws3, sanitizeSheetName("Operators", usedNames));

  // --------------------------------------------------------------------------
  // Sheet 4: Daily Breakdown (Separated by Date, Item, Operation)
  // --------------------------------------------------------------------------
  const dailyHeaders = [
    "Date",
    "Item Name",
    "Item Code",
    "Operation",
    "Shifts",
    "Runs",
    "Avg CT (mins)",
    "OT (m)",
    "Target (Std)",
    "Actual Output",
    "Good Output",
    "Downtime (mins)",
    "Avail %",
    "Prod %",
    "Qual %",
    "OEE %",
    "Type",
  ];
  const dailyRows =
    dailySummary.length === 0
      ? [["No daily production records found", "-", "-", "-", "-", "-", "-", "-", "-", "-", "-", "-", "-", "-", "-", "-", "-"]]
      : dailySummary.map((d) => [
          formatDisplayDate(d.date),
          d.itemName,
          d.itemCode || "—",
          d.operation,
          d.shiftsRun.join(", "),
          d.runsCount,
          d.avgCycleTime,
          d.overtimeMinutes,
          d.stdOutput,
          d.actualOutput,
          d.goodOutput,
          d.downtimeMinutes,
          `${d.availabilityPct}%`,
          d.isDowntimeOnly ? "—" : formatProdExcel(d.productivityPct),
          d.isDowntimeOnly ? "—" : `${d.qualityPct}%`,
          d.isDowntimeOnly ? "—" : `${d.oeePct}%`,
          d.isDowntimeOnly ? "Downtime Only" : "Production",
        ]);
  const dailyTotals =
    dailySummary.length === 0
      ? undefined
      : [
          "TOTALS / OVERALL",
          "-",
          "-",
          "-",
          "-",
          dailySummary.reduce((acc, d) => acc + d.runsCount, 0),
          "-",
          overallMetrics.totalOvertimeMinutes,
          overallMetrics.totalStd,
          overallMetrics.totalActual,
          overallMetrics.goodOutput,
          overallMetrics.downtimeMinutes,
          `${overallMetrics.availabilityPct}%`,
          formatProdExcel(overallMetrics.productivityPctDisplay),
          `${overallMetrics.qualityPct}%`,
          `${overallMetrics.oeePct}%`,
          "-",
        ];

  const ws4 = buildStyledWorksheet({
    title: `Daily Manufacturing Breakdown — ${machineMeta.name}`,
    metadata: commonMeta,
    sectionTitle: "DAILY BREAKDOWN SEPARATED BY ITEM & OPERATION",
    headers: dailyHeaders,
    rows: dailyRows,
    totalsRow: dailyTotals,
  });
  XLSX.utils.book_append_sheet(wb, ws4, sanitizeSheetName("Daily Breakdown", usedNames));

  // --------------------------------------------------------------------------
  // Sheet 5: Shift-by-Shift Logs
  // --------------------------------------------------------------------------
  const shiftLogHeaders = [
    "Date",
    "Shift",
    "Line",
    "Run #",
    "Split Run?",
    "Operator",
    "Item Name",
    "Operation",
    "Cycle Time",
    "OT (m)",
    "Target (Std)",
    "Actual Output",
    "Good Output",
    "NO/DISC",
    "TOOL CHANGE",
    "TOOL FIXING",
    "POWER",
    "OPERATOR",
    "BREAK DOWN",
    "FIX/PROG",
    "REWORK",
    "MISC.",
    "Total BD (m)",
    "Avail %",
    "Prod %",
    "Qual %",
    "OEE %",
    "Remarks",
  ];
  const shiftLogRows =
    shiftLogHistory.length === 0
      ? [["No shift logs found for this machine", "-", "-", "-", "-", "-", "-", "-", "-", "-", "-", "-", "-", "-", "-", "-", "-", "-", "-", "-", "-", "-", "-", "-", "-", "-", "-", "-"]]
      : shiftLogHistory.map((s) => {
          const sGood = s.actualOutput || 0;
          return [
            formatDisplayDate(s.date),
            s.shift,
            s.line,
            s.runNo,
            s.isSplitRun ? "Yes" : "No",
            s.operatorName,
            s.itemName,
            s.operation,
            s.cycleTime,
            s.overtimeMinutes,
            s.stdOutput,
            s.actualOutput,
            sGood,
            round2(s.breakdown?.noDisc || 0),
            round2(s.breakdown?.change || 0),
            round2(s.breakdown?.toolFixing || 0),
            round2(s.breakdown?.power || 0),
            round2(s.breakdown?.operator || 0),
            round2(s.breakdown?.machineBreakdown || 0),
            round2(s.breakdown?.fixProgSettings || 0),
            round2(s.breakdown?.rework || 0),
            round2(s.breakdown?.miscellaneous || 0),
            s.totalBdMinutes,
            `${s.availabilityPct}%`,
            formatProdExcel(s.productivityPct),
            `${s.qualityPct}%`,
            `${s.oeePct}%`,
            s.remarks || "",
          ];
        });
  const shiftLogTotals =
    shiftLogHistory.length === 0
      ? undefined
      : [
          "TOTALS / OVERALL",
          "-",
          "-",
          "-",
          "-",
          "-",
          "-",
          "-",
          "-",
          overallMetrics.totalOvertimeMinutes,
          overallMetrics.totalStd,
          overallMetrics.totalActual,
          overallMetrics.goodOutput,
          overallMetrics.breakdownTotals.noDisc,
          overallMetrics.breakdownTotals.change,
          overallMetrics.breakdownTotals.toolFixing,
          overallMetrics.breakdownTotals.power,
          overallMetrics.breakdownTotals.operator,
          overallMetrics.breakdownTotals.machineBreakdown,
          overallMetrics.breakdownTotals.fixProgSettings,
          overallMetrics.breakdownTotals.rework,
          overallMetrics.breakdownTotals.miscellaneous,
          overallMetrics.downtimeMinutes,
          `${overallMetrics.availabilityPct}%`,
          formatProdExcel(overallMetrics.productivityPctDisplay),
          `${overallMetrics.qualityPct}%`,
          `${overallMetrics.oeePct}%`,
          "-",
        ];

  const ws5 = buildStyledWorksheet({
    title: `Shift-by-Shift Production Logs — ${machineMeta.name}`,
    metadata: commonMeta,
    sectionTitle: "RAW SHIFT-BY-SHIFT EVENT HISTORY",
    headers: shiftLogHeaders,
    rows: shiftLogRows,
    totalsRow: shiftLogTotals,
  });
  XLSX.utils.book_append_sheet(wb, ws5, sanitizeSheetName("Shift-by-Shift Logs", usedNames));

  const cleanName = sanitizeFileName(machineMeta.name);
  const filename = `Machine_${cleanName}_${formatDateRangeFileTag(fromDate, toDate)}.xlsx`;
  XLSX.writeFile(wb, filename);
}

// ============================================================================
// EXPORT ACTION 6: Daily Sheet Tab View Workbook (2 Sheets)
// ============================================================================

export interface ExportDailySheetViewParams {
  date: string;
  line: string;
  shift: string;
  itemLabel: string;
  machineLabel: string;
  operatorLabel: string;
  inchargeLabel?: string;
  rows: EnrichedAnalyticsRow[];
  itemProdRows: ShiftItemProductionRow[];
  qcInspections?: QcBatchInspection[];
}

function getShiftSortRankExport(shift: string): number {
  const s = (shift || "").trim().toLowerCase();
  if (/^shift\s*a\b/.test(s)) return 1;
  if (/^shift\s*b\b/.test(s)) return 2;
  if (/^shift\s*c\b/.test(s)) return 3;
  return 4;
}

function compareShiftsExport(a: string, b: string): number {
  const rA = getShiftSortRankExport(a);
  const rB = getShiftSortRankExport(b);
  if (rA !== rB) return rA - rB;
  return a.localeCompare(b);
}

export async function exportDailySheetViewExcel(params: ExportDailySheetViewParams): Promise<void> {
  const XLSX = await loadXlsx();
  const {
    date,
    line,
    shift,
    itemLabel,
    machineLabel,
    operatorLabel,
    inchargeLabel,
    rows,
    itemProdRows,
    qcInspections = [],
  } = params;

  const wb = XLSX.utils.book_new();
  const usedNames = new Set<string>();
  const isAllShifts = shift === "all";

  const metadataList: Array<{ label: string; value: string | number }> = [
    { label: "Report", value: "Daily Shift Sheet View" },
    { label: "Date", value: date ? formatDisplayDate(date) : "—" },
    { label: "Line", value: line === "all" ? "All Lines" : line },
    { label: "Shift", value: isAllShifts ? "All Shifts" : shift },
    { label: "Shift / Line Incharge", value: inchargeLabel || "Not assigned" },
    { label: "Item", value: itemLabel || "All Items" },
    { label: "Machine", value: machineLabel || "All Machines" },
    { label: "Operator", value: operatorLabel || "All Operators" },
    { label: "Quality Basis", value: "Post-QC (Good / Actual; 100% if Pending QC)" },
    { label: "OEE Formula", value: OEE_FORMULA_NOTE },
    { label: "Exported At", value: new Date().toLocaleString() },
  ];

  // --------------------------------------------------------------------------
  // Sheet 1: Daily Shift Sheet
  // --------------------------------------------------------------------------
  const sortedRows = [...rows].sort((a, b) => {
    const dCmp = (a.date || "").localeCompare(b.date || "");
    if (dCmp !== 0) return dCmp;
    const sCmp = compareShiftsExport(a.shift || "", b.shift || "");
    if (sCmp !== 0) return sCmp;
    const lCmp = (a.line || "").localeCompare(b.line || "");
    if (lCmp !== 0) return lCmp;
    const srDiff = (Number(a.srNo) || 0) - (Number(b.srNo) || 0);
    if (srDiff !== 0) return srDiff;
    const mCmp = (a.machineName || "").localeCompare(b.machineName || "");
    if (mCmp !== 0) return mCmp;
    const idCmp = (a.machineId || "").localeCompare(b.machineId || "");
    if (idCmp !== 0) return idCmp;
    return (Number(a.runNo) || 1) - (Number(b.runNo) || 1);
  });

  const overallMetrics = calculateOeeMetrics(sortedRows);
  const overallBdPct =
    overallMetrics.plannedMinutes > 0
      ? round2((overallMetrics.downtimeMinutes / overallMetrics.plannedMinutes) * 100)
      : 0;

  const sheetHeaders = [
    ...(isAllShifts ? ["Shift"] : []),
    "Sr #",
    "Machine Name",
    "Line",
    "Operator",
    "Item",
    "Operation",
    "Cycle Time",
    "OT (m)",
    "Std Output",
    "Actual Output",
    "NO/DISC",
    "TOOL CHANGE",
    "TOOL FIXING",
    "POWER",
    "OPERATOR",
    "BREAK DOWN",
    "FIX/PROG",
    "REWORK",
    "MISC.",
    "Total BD (m)",
    "BD %",
    "OEE %",
    "Remarks",
  ];

  const shiftColOffset = isAllShifts ? 1 : 0;
  const mergedColIndices = [
    7 + shiftColOffset,  // OT (m)
    10 + shiftColOffset, // NO/DISC
    11 + shiftColOffset, // TOOL CHANGE
    12 + shiftColOffset, // TOOL FIXING
    13 + shiftColOffset, // POWER
    14 + shiftColOffset, // OPERATOR
    15 + shiftColOffset, // BREAK DOWN
    16 + shiftColOffset, // FIX/PROG
    17 + shiftColOffset, // REWORK
    18 + shiftColOffset, // MISC.
    19 + shiftColOffset, // Total BD (m)
    20 + shiftColOffset, // BD %
    21 + shiftColOffset, // OEE %
  ];
  const sheetDataMerges: Array<{ startRowIndex: number; endRowIndex: number; colIndex: number }> = [];
  const sheetRows: (string | number)[][] = [];

  let i = 0;
  while (i < sortedRows.length) {
    const r0 = sortedRows[i];
    const isTemp = Boolean(r0.isTempMachine || r0.machineId?.startsWith("temp_"));
    const gKey = `${r0.date || ""}__${(r0.shift || "").toLowerCase()}__${(r0.line || "").toLowerCase()}__${r0.machineId || r0.machineName || ""}__${isTemp}`;
    let j = i + 1;
    while (j < sortedRows.length) {
      const next = sortedRows[j];
      const nextIsTemp = Boolean(next.isTempMachine || next.machineId?.startsWith("temp_"));
      const nextKey = `${next.date || ""}__${(next.shift || "").toLowerCase()}__${(next.line || "").toLowerCase()}__${next.machineId || next.machineName || ""}__${nextIsTemp}`;
      if (nextKey !== gKey) break;
      j++;
    }

    const group = sortedRows.slice(i, j);
    const isMergedGroup = isMergedSplitGroup(group);

    if (isMergedGroup) {
      const combined = extractCombinedSplitTotals(group);
      const groupTotalBd = round2(
        combined.noDisc +
          combined.change +
          combined.toolFixing +
          combined.power +
          combined.operator +
          combined.machineBreakdown +
          combined.fixProgSettings +
          combined.rework +
          combined.miscellaneous
      );
      const groupWorkingMins = group.reduce(
        (sum, gr) => sum + (Number(gr.allocatedPlannedMinutes || gr.totalWorkingMinutes) || 0),
        0
      );
      const groupBdPct =
        groupWorkingMins > 0 ? round2((groupTotalBd / groupWorkingMins) * 100) : 0;
      const groupMetrics = calculateOeeMetrics(group);

      const startRowIndex = i;
      const endRowIndex = j - 1;
      for (const colIndex of mergedColIndices) {
        sheetDataMerges.push({ startRowIndex, endRowIndex, colIndex });
      }

      group.forEach((r, splitIdx) => {
        const isFirst = splitIdx === 0;
        sheetRows.push([
          ...(isAllShifts ? [r.shift || "—"] : []),
          Number(r.srNo) || i + splitIdx + 1,
          `${r.isTempMachine ? `${r.machineName} [TEMP]` : r.machineName || "—"} (R${r.runNo || splitIdx + 1})`,
          r.line || "—",
          (r.operatorName || "").trim() || "—",
          r.itemName || r.itemId || "—",
          r.operation || "—",
          Number(r.cycleTime) || 0,
          isFirst ? combined.overtimeMinutes : "",
          Number(r.stdOutput) || 0,
          Number(r.actualOutput) || 0,
          isFirst ? combined.noDisc : "",
          isFirst ? combined.change : "",
          isFirst ? combined.toolFixing : "",
          isFirst ? combined.power : "",
          isFirst ? combined.operator : "",
          isFirst ? combined.machineBreakdown : "",
          isFirst ? combined.fixProgSettings : "",
          isFirst ? combined.rework : "",
          isFirst ? combined.miscellaneous : "",
          isFirst ? groupTotalBd : "",
          isFirst ? `${groupBdPct}%` : "",
          isFirst ? `${groupMetrics.oeePct}%` : "",
          (r.remarks || "").trim() || "—",
        ]);
      });
    } else {
      group.forEach((r, offset) => {
        const bd = r.breakdown || {
          noDisc: 0,
          change: 0,
          toolFixing: 0,
          power: 0,
          operator: 0,
          machineBreakdown: 0,
          fixProgSettings: 0,
          rework: 0,
          miscellaneous: 0,
        };
        const totalBd = round2(Number(r.totalBreakdownMinutes) || calculateTotalBreakdown(bd));
        const bdPct =
          r.allocatedPlannedMinutes > 0
            ? round2((totalBd / r.allocatedPlannedMinutes) * 100)
            : 0;
        const rowMetrics = calculateOeeMetrics([r]);

        sheetRows.push([
          ...(isAllShifts ? [r.shift || "—"] : []),
          Number(r.srNo) || i + offset + 1,
          r.isTempMachine ? `${r.machineName} [TEMP]` : r.machineName || "—",
          r.line || "—",
          (r.operatorName || "").trim() || "—",
          r.itemName || r.itemId || "—",
          r.operation || "—",
          Number(r.cycleTime) || 0,
          Math.max(0, Number(r.overtimeMinutes) || 0),
          Number(r.stdOutput) || 0,
          Number(r.actualOutput) || 0,
          round2(bd.noDisc || 0),
          round2(bd.change || 0),
          round2(bd.toolFixing || 0),
          round2(bd.power || 0),
          round2(bd.operator || 0),
          round2(bd.machineBreakdown || 0),
          round2(bd.fixProgSettings || 0),
          round2(bd.rework || 0),
          round2(bd.miscellaneous || 0),
          totalBd,
          `${bdPct}%`,
          `${rowMetrics.oeePct}%`,
          (r.remarks || "").trim() || "—",
        ]);
      });
    }
    i = j;
  }

  const sheetTotals: (string | number)[] =
    sortedRows.length === 0
      ? []
      : [
          ...(isAllShifts ? ["TOTALS / OVERALL"] : []),
          isAllShifts ? `${sortedRows.length} runs` : "TOTALS / OVERALL",
          isAllShifts ? "—" : `${sortedRows.length} runs`,
          "—",
          "—",
          "—",
          "—",
          "—",
          overallMetrics.totalOvertimeMinutes,
          overallMetrics.totalStd,
          overallMetrics.totalActual,
          overallMetrics.breakdownTotals.noDisc,
          overallMetrics.breakdownTotals.change,
          overallMetrics.breakdownTotals.toolFixing,
          overallMetrics.breakdownTotals.power,
          overallMetrics.breakdownTotals.operator,
          overallMetrics.breakdownTotals.machineBreakdown,
          overallMetrics.breakdownTotals.fixProgSettings,
          overallMetrics.breakdownTotals.rework,
          overallMetrics.breakdownTotals.miscellaneous,
          overallMetrics.downtimeMinutes,
          `${overallBdPct}%`,
          `${overallMetrics.oeePct}%`,
          "—",
        ];

  const ws1 = buildStyledWorksheet({
    title: `Daily Shift Sheet — ${date || "All Dates"}`,
    metadata: metadataList,
    sectionTitle: isAllShifts
      ? "DAILY SHIFT SHEET (ALL SHIFTS · SHIFT A → B → C)"
      : `DAILY SHIFT SHEET — ${shift.toUpperCase()}`,
    headers: sheetHeaders,
    rows: sheetRows,
    totalsRow: sheetTotals.length > 0 ? sheetTotals : undefined,
    dataMerges: sheetDataMerges.length > 0 ? sheetDataMerges : undefined,
  });
  XLSX.utils.book_append_sheet(wb, ws1, sanitizeSheetName("Daily Shift Sheet", usedNames));

  // --------------------------------------------------------------------------
  // Sheet 2: Pre-QC Item Production
  // --------------------------------------------------------------------------
  const sortedProd = [...itemProdRows].sort((a, b) => {
    const sCmp = compareShiftsExport(a.shift || "", b.shift || "");
    if (sCmp !== 0) return sCmp;
    const lCmp = (a.line || "").localeCompare(b.line || "");
    if (lCmp !== 0) return lCmp;
    return (a.itemName || a.itemCode || "").localeCompare(b.itemName || b.itemCode || "");
  });

  const prodHeaders = [
    "Date",
    "Line",
    "Shift",
    "Item",
    "Total Prod (Pre-QC)",
    "QC Passed",
    "Remarks",
  ];

  let sumPreQc = 0;
  let sumQcPassed = 0;

  const prodRows: (string | number)[][] = sortedProd.map((p) => {
    const pKey = (p.itemKey || buildCanonicalItemKey(p.itemCode, p.itemName)).trim().toLowerCase();
    const matchedInsps = qcInspections.filter((insp) => {
      if (p.date && insp.logDate !== p.date) return false;
      if (p.line && (insp.line || "").trim().toLowerCase() !== p.line.trim().toLowerCase()) return false;
      if (p.shift && (insp.shift || "").trim().toLowerCase().slice(0, 7) !== p.shift.trim().toLowerCase().slice(0, 7)) return false;
      const iKey = (insp.itemKey || buildCanonicalItemKey(insp.itemCode, insp.itemName)).trim().toLowerCase();
      return iKey === pKey || (Boolean(p.id) && insp.batchId === p.id);
    });
    const qc = resolveProductQcMetrics(Number(p.totalProduction) || 0, true, matchedInsps);
    sumPreQc += qc.preQcProduction;
    sumQcPassed += qc.qcPassed;
    const itemDisplay =
      p.itemCode &&
      p.itemCode.trim().toLowerCase() !== (p.itemName || "").trim().toLowerCase()
        ? `${p.itemName || p.itemCode} (${p.itemCode})`
        : p.itemName || p.itemCode || p.itemKey;

    return [
      p.date ? formatDisplayDate(p.date) : date ? formatDisplayDate(date) : "—",
      p.line || "—",
      p.shift || "—",
      itemDisplay,
      qc.preQcProduction,
      qc.qcPassed,
      (p.remarks || "").trim() || "—",
    ];
  });

  const prodTotals: (string | number)[] =
    sortedProd.length === 0
      ? []
      : [
          "TOTALS",
          "—",
          "—",
          `${sortedProd.length} entries`,
          sumPreQc,
          sumQcPassed,
          "—",
        ];

  const ws2 = buildStyledWorksheet({
    title: `Pre-QC & Post-QC Item Production — ${date ? formatDisplayDate(date) : "All Dates"}`,
    metadata: metadataList,
    sectionTitle: "SHIFT FINISHED PRODUCTION (PRE-QC & COMPLETED QC PASSED)",
    headers: prodHeaders,
    rows: prodRows,
    totalsRow: prodTotals.length > 0 ? prodTotals : undefined,
  });
  XLSX.utils.book_append_sheet(wb, ws2, sanitizeSheetName("Pre-QC Item Production", usedNames));

  const lineTag = sanitizeFileName(line === "all" ? "AllLines" : line);
  const shiftTag = sanitizeFileName(shift === "all" ? "AllShifts" : shift);
  const filename = `DailySheet_${date || "Report"}_${lineTag}_${shiftTag}.xlsx`;
  XLSX.writeFile(wb, filename);
}

// ============================================================================
// MONTHLY RUN SHEET EXPORT (Opening Stock + Daily Prod vs Dispatch + Closing)
// ============================================================================

function formatRunSheetDayHeader(isoDate: string): string {
  const parts = isoDate.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => isNaN(n))) return isoDate;
  const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  const dayStr = String(parts[2]).padStart(2, "0");
  const monStr = d.toLocaleString("en-US", { month: "short", timeZone: "UTC" });
  return `${dayStr} ${monStr}`;
}

export async function exportRunSheetExcel(
  data: RunSheetMonthData,
  options?: {
    groupByItemGroup?: boolean;
    itemGroups?: ItemGroup[];
    activeGroupFilter?: string;
  }
): Promise<void> {
  const XLSX = await loadXlsx();
  const wb = XLSX.utils.book_new();
  const ws: XLSXTypes.WorkSheet = {};
  const merges: XLSXTypes.Range[] = [];
  const rowHeights: Array<{ hpt: number }> = [];

  const groupByItemGroup = Boolean(options?.groupByItemGroup);
  const activeGroupFilter = options?.activeGroupFilter;
  const groupMetaById = new Map<number, ItemGroup>();
  for (const g of options?.itemGroups || []) {
    groupMetaById.set(g.id, g);
  }

  const leftCols = 7; // Item Name, Item Code, Item Group, Opening Stock, Closing Stock, Total Prod, Total Disp
  const daySubCols = 5; // Prod, Cum. P, Disp, Cum. D, Stock
  const totalCols = leftCols + data.daysInMonth * daySubCols;

  let r = 0;

  // 1. Title Banner
  merges.push({ s: { r, c: 0 }, e: { r, c: totalCols - 1 } });
  rowHeights.push({ hpt: 28 });
  for (let c = 0; c < totalCols; c++) {
    const addr = XLSX.utils.encode_cell({ r, c });
    ws[addr] = {
      v: c === 0 ? `MONTHLY ITEM RUN SHEET — ${data.monthKey}${activeGroupFilter ? ` (Group: ${activeGroupFilter})` : ""}` : "",
      t: "s",
      s: {
        fill: { fgColor: { rgb: EXCEL_PALETTE.navySlate } },
        font: { name: "Calibri", sz: 13, bold: true, color: { rgb: EXCEL_PALETTE.white } },
        alignment: { vertical: "center", horizontal: "left" },
      },
    };
  }
  r++;

  // 2. Metadata Summary Row
  const summaryItems: Array<[string, string | number]> = [
    ["Month", data.monthKey],
    ["Items Shown", data.rows.length],
    ["Opening Stock", data.totals.openingStock],
    ["Month Production", data.totals.totalProd],
    ["Month Dispatch", data.totals.totalDispatch],
    ["Closing Stock", data.totals.currentStock],
    ...(activeGroupFilter
      ? ([["Item Group Filter", activeGroupFilter]] as Array<[string, string | number]>)
      : []),
  ];
  rowHeights.push({ hpt: 20 });
  summaryItems.forEach(([label, val], idx) => {
    const labelCol = idx * 2;
    const valCol = idx * 2 + 1;
    ws[XLSX.utils.encode_cell({ r, c: labelCol })] = {
      v: label,
      t: "s",
      s: {
        fill: { fgColor: { rgb: EXCEL_PALETTE.softBg } },
        font: { name: "Calibri", sz: 9, bold: true, color: { rgb: EXCEL_PALETTE.mutedSlate } },
        border: {
          top: thinBorder(EXCEL_PALETTE.gridBorder),
          bottom: thinBorder(EXCEL_PALETTE.gridBorder),
          left: thinBorder(EXCEL_PALETTE.gridBorder),
          right: thinBorder(EXCEL_PALETTE.gridBorder),
        },
      },
    };
    ws[XLSX.utils.encode_cell({ r, c: valCol })] = {
      v: val,
      t: typeof val === "number" ? "n" : "s",
      s: {
        fill: { fgColor: { rgb: EXCEL_PALETTE.white } },
        font: { name: "Calibri", sz: 10, bold: true, color: { rgb: EXCEL_PALETTE.darkSlate } },
        numFmt: typeof val === "number" ? "#,##0" : undefined,
        border: {
          top: thinBorder(EXCEL_PALETTE.gridBorder),
          bottom: thinBorder(EXCEL_PALETTE.gridBorder),
          left: thinBorder(EXCEL_PALETTE.gridBorder),
          right: thinBorder(EXCEL_PALETTE.gridBorder),
        },
      },
    };
  });
  r++;

  // 3. Spacer Row
  rowHeights.push({ hpt: 10 });
  r++;

  // 4. Two-Row Merged Table Headers
  const headerTopRow = r;
  const headerSubRow = r + 1;
  rowHeights.push({ hpt: 22 });
  rowHeights.push({ hpt: 20 });

  const pinnedLabels = [
    "Item Name",
    "Item Code",
    "Item Group",
    "Opening Stock",
    "Closing Stock",
    "Total Prod",
    "Total Disp",
  ];
  pinnedLabels.forEach((label, c) => {
    merges.push({ s: { r: headerTopRow, c }, e: { r: headerSubRow, c } });
    const headerFill =
      c === 4
        ? EXCEL_PALETTE.deepEmerald
        : c === 5
          ? EXCEL_PALETTE.royalBlue
          : c === 6
            ? "4338CA"
            : EXCEL_PALETTE.navySlate;
    [headerTopRow, headerSubRow].forEach((rr) => {
      ws[XLSX.utils.encode_cell({ r: rr, c })] = {
        v: rr === headerTopRow ? label : "",
        t: "s",
        s: {
          fill: { fgColor: { rgb: headerFill } },
          font: { name: "Calibri", sz: 10, bold: true, color: { rgb: EXCEL_PALETTE.white } },
          alignment: {
            vertical: "center",
            horizontal: c <= 2 ? "left" : "right",
            wrapText: true,
          },
          border: {
            top: mediumBorder(EXCEL_PALETTE.darkSlate),
            bottom: mediumBorder(EXCEL_PALETTE.darkSlate),
            left: thinBorder(EXCEL_PALETTE.borderSlate),
            right: thinBorder(EXCEL_PALETTE.borderSlate),
          },
        },
      };
    });
  });

  const subLabels = ["Prod", "Cum. P", "Disp", "Cum. D", "Stock"];
  data.dates.forEach((dateStr, dIdx) => {
    const startC = leftCols + dIdx * daySubCols;
    const endC = startC + daySubCols - 1;
    merges.push({ s: { r: headerTopRow, c: startC }, e: { r: headerTopRow, c: endC } });

    const dayHeaderFill = dIdx % 2 === 0 ? EXCEL_PALETTE.navySlate : "334155";
    for (let sc = 0; sc < daySubCols; sc++) {
      const c = startC + sc;
      ws[XLSX.utils.encode_cell({ r: headerTopRow, c })] = {
        v: sc === 0 ? formatRunSheetDayHeader(dateStr) : "",
        t: "s",
        s: {
          fill: { fgColor: { rgb: dayHeaderFill } },
          font: { name: "Calibri", sz: 10, bold: true, color: { rgb: EXCEL_PALETTE.white } },
          alignment: { vertical: "center", horizontal: "center" },
          border: {
            top: mediumBorder(EXCEL_PALETTE.darkSlate),
            bottom: thinBorder(EXCEL_PALETTE.borderSlate),
            left: sc === 0 ? mediumBorder(EXCEL_PALETTE.darkSlate) : thinBorder(EXCEL_PALETTE.borderSlate),
            right: sc === daySubCols - 1 ? mediumBorder(EXCEL_PALETTE.darkSlate) : thinBorder(EXCEL_PALETTE.borderSlate),
          },
        },
      };

      const subFill =
        sc === 0 || sc === 1
          ? EXCEL_PALETTE.royalBlue
          : sc === 2 || sc === 3
            ? "4338CA"
            : EXCEL_PALETTE.deepEmerald;
      ws[XLSX.utils.encode_cell({ r: headerSubRow, c })] = {
        v: subLabels[sc],
        t: "s",
        s: {
          fill: { fgColor: { rgb: subFill } },
          font: { name: "Calibri", sz: 9, bold: true, color: { rgb: EXCEL_PALETTE.white } },
          alignment: { vertical: "center", horizontal: "right" },
          border: {
            top: thinBorder(EXCEL_PALETTE.borderSlate),
            bottom: mediumBorder(EXCEL_PALETTE.darkSlate),
            left: sc === 0 ? mediumBorder(EXCEL_PALETTE.darkSlate) : thinBorder(EXCEL_PALETTE.borderSlate),
            right: sc === daySubCols - 1 ? mediumBorder(EXCEL_PALETTE.darkSlate) : thinBorder(EXCEL_PALETTE.borderSlate),
          },
        },
      };
    }
  });
  r += 2;
  const firstDataRow = r;

  // 5. Item Rows (optionally grouped with Group Subtotal Header Rows)
  const writeExcelRunSheetItemRow = (row: RunSheetItemRow, rowIdx: number) => {
    rowHeights.push({ hpt: 19 });
    const baseBg = rowIdx % 2 === 0 ? EXCEL_PALETTE.white : EXCEL_PALETTE.softBg;

    const pinnedVals: Array<string | number> = [
      row.itemName,
      row.itemCode || "—",
      row.itemGroupName || "Ungrouped",
      row.openingStock,
      row.currentStock,
      row.totalProd,
      row.totalDispatch,
    ];
    pinnedVals.forEach((val, c) => {
      const isNegativeStock = c === 4 && row.currentStock < 0;
      const cellBg = isNegativeStock
        ? EXCEL_PALETTE.oeeRedBg
        : c === 4
          ? EXCEL_PALETTE.oeeGreenBg
          : baseBg;
      const cellColor = isNegativeStock
        ? EXCEL_PALETTE.oeeRedText
        : c === 4
          ? EXCEL_PALETTE.oeeGreenText
          : EXCEL_PALETTE.darkSlate;
      ws[XLSX.utils.encode_cell({ r, c })] = {
        v: val,
        t: typeof val === "number" ? "n" : "s",
        s: {
          fill: { fgColor: { rgb: cellBg } },
          font: { name: "Calibri", sz: 10, bold: c === 0 || c === 4, color: { rgb: cellColor } },
          alignment: { vertical: "center", horizontal: c <= 2 ? "left" : "right" },
          numFmt: typeof val === "number" ? "#,##0" : undefined,
          border: {
            top: thinBorder(EXCEL_PALETTE.gridBorder),
            bottom: thinBorder(EXCEL_PALETTE.gridBorder),
            left: thinBorder(EXCEL_PALETTE.gridBorder),
            right: c === leftCols - 1 ? mediumBorder(EXCEL_PALETTE.navySlate) : thinBorder(EXCEL_PALETTE.gridBorder),
          },
        },
      };
    });

    row.days.forEach((dayCell, dIdx) => {
      const startC = leftCols + dIdx * daySubCols;
      const vals = [
        dayCell.prod,
        dayCell.cumProd,
        dayCell.dispatch,
        dayCell.cumDispatch,
        dayCell.closingStock,
      ];
      vals.forEach((val, sc) => {
        const c = startC + sc;
        const isNeg = sc === 4 && dayCell.closingStock < 0;
        const bg = isNeg
          ? EXCEL_PALETTE.oeeRedBg
          : sc === 0 && dayCell.prod > 0
            ? EXCEL_PALETTE.blueTint
            : sc === 2 && dayCell.dispatch > 0
              ? EXCEL_PALETTE.indigoTint
              : baseBg;
        const color = isNeg
          ? EXCEL_PALETTE.oeeRedText
          : sc === 1 || sc === 3
            ? EXCEL_PALETTE.mutedSlate
            : EXCEL_PALETTE.darkSlate;
        ws[XLSX.utils.encode_cell({ r, c })] = {
          v: val,
          t: "n",
          s: {
            fill: { fgColor: { rgb: bg } },
            font: { name: "Calibri", sz: 9, bold: (sc === 0 || sc === 2) && val > 0, color: { rgb: color } },
            alignment: { vertical: "center", horizontal: "right" },
            numFmt: "#,##0",
            border: {
              top: thinBorder(EXCEL_PALETTE.gridBorder),
              bottom: thinBorder(EXCEL_PALETTE.gridBorder),
              left: sc === 0 ? mediumBorder(EXCEL_PALETTE.borderSlate) : thinBorder(EXCEL_PALETTE.gridBorder),
              right: thinBorder(EXCEL_PALETTE.gridBorder),
            },
          },
        };
      });
    });

    r++;
  };

  if (groupByItemGroup) {
    const grpBuckets = new Map<
      string,
      { key: string; label: string; group: ItemGroup | null; items: RunSheetItemRow[] }
    >();
    for (const row of data.rows) {
      const gid = row.itemGroupId ?? null;
      const grp = gid != null ? groupMetaById.get(gid) ?? null : null;
      const bucketKey = grp ? `grp_${grp.id}` : "__UNGROUPED__";
      const label = grp ? grp.name : row.itemGroupName || "Ungrouped Items";
      const entry = grpBuckets.get(bucketKey);
      if (entry) entry.items.push(row);
      else grpBuckets.set(bucketKey, { key: bucketKey, label, group: grp, items: [row] });
    }
    const sortedSections = Array.from(grpBuckets.values()).sort((a, b) => {
      if (a.group === null && b.group !== null) return 1;
      if (a.group !== null && b.group === null) return -1;
      return a.label.localeCompare(b.label);
    });

    let globalRowIdx = 0;
    for (const section of sortedSections) {
      const grpOpen = section.items.reduce((s, it) => s + it.openingStock, 0);
      const grpCurrent = section.items.reduce((s, it) => s + it.currentStock, 0);
      const grpProd = section.items.reduce((s, it) => s + it.totalProd, 0);
      const grpDisp = section.items.reduce((s, it) => s + it.totalDispatch, 0);
      const grpOrderQty = section.group?.orderQty ?? 0;
      const grpOrderProd = section.items.reduce(
        (s, it) => s + (it.orderProgressQty ?? it.totalProd),
        0
      );
      const grpPct =
        grpOrderQty > 0
          ? Math.min(999, Math.round((grpOrderProd / grpOrderQty) * 100))
          : 0;

      rowHeights.push({ hpt: 21 });
      const grpBg = "EEF2FF";
      const grpPinned: Array<string | number> = [
        `${section.label} (${section.items.length} items)`,
        section.group?.clientName || "—",
        grpOrderQty > 0
          ? `Order: ${grpOrderProd.toLocaleString()}/${grpOrderQty.toLocaleString()} (${grpPct}%)`
          : section.label,
        grpOpen,
        grpCurrent,
        grpProd,
        grpDisp,
      ];
      grpPinned.forEach((val, c) => {
        ws[XLSX.utils.encode_cell({ r, c })] = {
          v: val,
          t: typeof val === "number" ? "n" : "s",
          s: {
            fill: { fgColor: { rgb: grpBg } },
            font: {
              name: "Calibri",
              sz: 10,
              bold: true,
              color: {
                rgb:
                  c === 4 && grpCurrent < 0
                    ? EXCEL_PALETTE.oeeRedText
                    : EXCEL_PALETTE.darkSlate,
              },
            },
            alignment: { vertical: "center", horizontal: c <= 2 ? "left" : "right" },
            numFmt: typeof val === "number" ? "#,##0" : undefined,
            border: {
              top: mediumBorder(EXCEL_PALETTE.borderSlate),
              bottom: thinBorder(EXCEL_PALETTE.borderSlate),
              left: thinBorder(EXCEL_PALETTE.kpiBorder),
              right:
                c === leftCols - 1
                  ? mediumBorder(EXCEL_PALETTE.navySlate)
                  : thinBorder(EXCEL_PALETTE.kpiBorder),
            },
          },
        };
      });

      data.dates.forEach((_, dIdx) => {
        const startC = leftCols + dIdx * daySubCols;
        let dProd = 0;
        let dCumProd = 0;
        let dDisp = 0;
        let dCumDisp = 0;
        let dClose = 0;
        for (const it of section.items) {
          const cell = it.days[dIdx];
          if (!cell) continue;
          dProd += cell.prod;
          dCumProd += cell.cumProd;
          dDisp += cell.dispatch;
          dCumDisp += cell.cumDispatch;
          dClose += cell.closingStock;
        }
        const vals = [dProd, dCumProd, dDisp, dCumDisp, dClose];
        vals.forEach((val, sc) => {
          const c = startC + sc;
          ws[XLSX.utils.encode_cell({ r, c })] = {
            v: val,
            t: "n",
            s: {
              fill: { fgColor: { rgb: grpBg } },
              font: {
                name: "Calibri",
                sz: 9,
                bold: true,
                color: {
                  rgb:
                    sc === 4 && dClose < 0
                      ? EXCEL_PALETTE.oeeRedText
                      : EXCEL_PALETTE.darkSlate,
                },
              },
              alignment: { vertical: "center", horizontal: "right" },
              numFmt: "#,##0",
              border: {
                top: mediumBorder(EXCEL_PALETTE.borderSlate),
                bottom: thinBorder(EXCEL_PALETTE.borderSlate),
                left:
                  sc === 0
                    ? mediumBorder(EXCEL_PALETTE.borderSlate)
                    : thinBorder(EXCEL_PALETTE.kpiBorder),
                right: thinBorder(EXCEL_PALETTE.kpiBorder),
              },
            },
          };
        });
      });

      r++;
      for (const row of section.items) {
        writeExcelRunSheetItemRow(row, globalRowIdx++);
      }
    }
  } else {
    data.rows.forEach((row, rowIdx) => {
      writeExcelRunSheetItemRow(row, rowIdx);
    });
  }

  // 6. Grand Total Footer Row
  if (data.rows.length > 0) {
    rowHeights.push({ hpt: 22 });
    const pinnedTotals: Array<string | number> = [
      `GRAND TOTALS (${data.rows.length} Items)`,
      "—",
      "—",
      data.totals.openingStock,
      data.totals.currentStock,
      data.totals.totalProd,
      data.totals.totalDispatch,
    ];
    pinnedTotals.forEach((val, c) => {
      ws[XLSX.utils.encode_cell({ r, c })] = {
        v: val,
        t: typeof val === "number" ? "n" : "s",
        s: {
          fill: { fgColor: { rgb: EXCEL_PALETTE.dividerBorder } },
          font: { name: "Calibri", sz: 10, bold: true, color: { rgb: EXCEL_PALETTE.darkSlate } },
          alignment: { vertical: "center", horizontal: c <= 2 ? "left" : "right" },
          numFmt: typeof val === "number" ? "#,##0" : undefined,
          border: {
            top: mediumBorder(EXCEL_PALETTE.navySlate),
            bottom: mediumBorder(EXCEL_PALETTE.navySlate),
            left: thinBorder(EXCEL_PALETTE.kpiBorder),
            right: c === leftCols - 1 ? mediumBorder(EXCEL_PALETTE.navySlate) : thinBorder(EXCEL_PALETTE.kpiBorder),
          },
        },
      };
    });

    data.totals.byDay.forEach((dayTot, dIdx) => {
      const startC = leftCols + dIdx * daySubCols;
      const vals = [
        dayTot.prod,
        dayTot.cumProd,
        dayTot.dispatch,
        dayTot.cumDispatch,
        dayTot.closingStock,
      ];
      vals.forEach((val, sc) => {
        const c = startC + sc;
        ws[XLSX.utils.encode_cell({ r, c })] = {
          v: val,
          t: "n",
          s: {
            fill: { fgColor: { rgb: EXCEL_PALETTE.dividerBorder } },
            font: { name: "Calibri", sz: 9, bold: true, color: { rgb: EXCEL_PALETTE.darkSlate } },
            alignment: { vertical: "center", horizontal: "right" },
            numFmt: "#,##0",
            border: {
              top: mediumBorder(EXCEL_PALETTE.navySlate),
              bottom: mediumBorder(EXCEL_PALETTE.navySlate),
              left: sc === 0 ? mediumBorder(EXCEL_PALETTE.borderSlate) : thinBorder(EXCEL_PALETTE.kpiBorder),
              right: thinBorder(EXCEL_PALETTE.kpiBorder),
            },
          },
        };
      });
    });

    r++;
  }

  ws["!ref"] = XLSX.utils.encode_range({
    s: { r: 0, c: 0 },
    e: { r: Math.max(0, r - 1), c: totalCols - 1 },
  });
  ws["!merges"] = merges;
  ws["!rows"] = rowHeights;

  const cols: Array<{ wch: number }> = [
    { wch: 24 },
    { wch: 11 },
    { wch: 18 },
    { wch: 13 },
    { wch: 13 },
    { wch: 11 },
    { wch: 11 },
  ];
  for (let d = 0; d < data.daysInMonth; d++) {
    cols.push({ wch: 8 }, { wch: 8 }, { wch: 8 }, { wch: 8 }, { wch: 9 });
  }
  ws["!cols"] = cols;
  ws["!views"] = [
    {
      state: "frozen",
      xSplit: leftCols,
      ySplit: firstDataRow,
      activeCell: XLSX.utils.encode_cell({ r: firstDataRow, c: leftCols }),
    },
  ];

  XLSX.utils.book_append_sheet(wb, ws, sanitizeSheetName(`Item Run Sheet ${data.monthKey}`, new Set()));
  XLSX.writeFile(wb, `Item_Run_Sheet_${sanitizeFileName(data.monthKey)}.xlsx`);
}

export interface ExportYesterdayReportParams {
  date: string;
  groups: YesterdayLevel1Group[];
  overallMetrics: OeeMetrics;
  groupByLabel: string;
  activeLineFilter?: string;
  activeGroupFilter?: string;
  uniqueMachinesCount: number;
}

export async function exportYesterdayReportExcel(
  params: ExportYesterdayReportParams
): Promise<void> {
  const {
    date,
    groups,
    overallMetrics,
    groupByLabel,
    activeLineFilter,
    activeGroupFilter,
    uniqueMachinesCount,
  } = params;
  const XLSX = await loadXlsx();
  const wb = XLSX.utils.book_new();
  const ws: XLSXTypes.WorkSheet = {};
  const merges: XLSXTypes.Range[] = [];
  const rowHeights: Array<{ hpt: number }> = [];

  const displayDate = formatDisplayDate(date);
  const fileDateTag = displayDate.replace(/\//g, "-");
  const headers = [
    "Line",
    "Machine / Group / Shift",
    "Runs",
    "Target (Std)",
    "Actual Output",
    "Good Output",
    "Downtime (m)",
    "DT Breakdown",
    "Avail %",
    "Prod %",
    "Qual %",
    "Machine OEE %",
  ];
  const totalCols = headers.length;
  let r = 0;

  // 1. Banner
  merges.push({ s: { r, c: 0 }, e: { r, c: totalCols - 1 } });
  rowHeights.push({ hpt: 28 });
  for (let c = 0; c < totalCols; c++) {
    ws[XLSX.utils.encode_cell({ r, c })] = {
      v:
        c === 0
          ? `LAST WORKING DAY PERFORMANCE REPORT — ${displayDate} · ${groupByLabel}${
              activeLineFilter && activeLineFilter !== "ALL"
                ? ` · ${activeLineFilter}`
                : ""
            }${activeGroupFilter ? ` · Group: ${activeGroupFilter}` : ""}`
          : "",
      t: "s",
      s: {
        fill: { fgColor: { rgb: EXCEL_PALETTE.navySlate } },
        font: {
          name: "Calibri",
          sz: 13,
          bold: true,
          color: { rgb: EXCEL_PALETTE.white },
        },
        alignment: { vertical: "center", horizontal: "left" },
      },
    };
  }
  r++;

  // 2. KPI Strip
  const totalRunsAll = groups.reduce((s, g) => s + g.runsCount, 0);
  const planPct =
    overallMetrics.totalStd > 0
      ? round2((overallMetrics.totalActual / overallMetrics.totalStd) * 100)
      : 0;
  const kpiPairs: Array<[string, string | number]> = [
    ["Report Date", displayDate],
    ["Plan Achieved", `${planPct.toFixed(1)}%`],
    ["Overall OEE", `${overallMetrics.oeePct}%`],
    ["Availability", `${overallMetrics.availabilityPct}%`],
    [
      "Productivity",
      overallMetrics.productivityPctDisplay !== null
        ? `${overallMetrics.productivityPctDisplay}%`
        : "—",
    ],
    ["Quality", `${overallMetrics.qualityPct}%`],
  ];
  rowHeights.push({ hpt: 20 });
  kpiPairs.forEach(([label, val], idx) => {
    const labelCol = idx * 2;
    const valCol = idx * 2 + 1;
    ws[XLSX.utils.encode_cell({ r, c: labelCol })] = {
      v: label,
      t: "s",
      s: {
        fill: { fgColor: { rgb: EXCEL_PALETTE.softBg } },
        font: {
          name: "Calibri",
          sz: 9,
          bold: true,
          color: { rgb: EXCEL_PALETTE.mutedSlate },
        },
        border: {
          top: thinBorder(EXCEL_PALETTE.gridBorder),
          bottom: thinBorder(EXCEL_PALETTE.gridBorder),
          left: thinBorder(EXCEL_PALETTE.gridBorder),
          right: thinBorder(EXCEL_PALETTE.gridBorder),
        },
      },
    };
    ws[XLSX.utils.encode_cell({ r, c: valCol })] = {
      v: val,
      t: "s",
      s: {
        fill: { fgColor: { rgb: EXCEL_PALETTE.white } },
        font: {
          name: "Calibri",
          sz: 10,
          bold: true,
          color: { rgb: EXCEL_PALETTE.darkSlate },
        },
        border: {
          top: thinBorder(EXCEL_PALETTE.gridBorder),
          bottom: thinBorder(EXCEL_PALETTE.gridBorder),
          left: thinBorder(EXCEL_PALETTE.gridBorder),
          right: thinBorder(EXCEL_PALETTE.gridBorder),
        },
      },
    };
  });
  r++;

  // Spacer
  rowHeights.push({ hpt: 8 });
  r++;

  // 3. Headers
  const headerRow = r;
  rowHeights.push({ hpt: 22 });
  headers.forEach((h, c) => {
    const { fillRgb, fontRgb } = getHeaderStyleColors(h);
    ws[XLSX.utils.encode_cell({ r, c })] = {
      v: h,
      t: "s",
      s: {
        fill: { fgColor: { rgb: fillRgb } },
        font: { name: "Calibri", sz: 10, bold: true, color: { rgb: fontRgb } },
        alignment: {
          vertical: "center",
          horizontal: c <= 1 || c === 7 ? "left" : c === 2 ? "center" : "right",
        },
        border: {
          top: mediumBorder(EXCEL_PALETTE.navySlate),
          bottom: mediumBorder(EXCEL_PALETTE.navySlate),
          left: thinBorder(EXCEL_PALETTE.gridBorder),
          right: thinBorder(EXCEL_PALETTE.gridBorder),
        },
      },
    };
  });
  r++;

  const writeMetricsRow = (
    cells: Array<string | number>,
    opts: {
      rowType: "line" | "machine" | "shift" | "total";
      oeePct: number;
    }
  ) => {
    rowHeights.push({ hpt: opts.rowType === "shift" ? 18 : 20 });
    const baseBg =
      opts.rowType === "line"
        ? EXCEL_PALETTE.dividerBorder
        : opts.rowType === "total"
          ? EXCEL_PALETTE.dividerBorder
          : opts.rowType === "shift"
            ? EXCEL_PALETTE.softBg
            : EXCEL_PALETTE.white;
    const isBold = opts.rowType !== "shift";
    const oeeFill =
      opts.oeePct >= 85
        ? EXCEL_PALETTE.oeeGreenBg
        : opts.oeePct >= 65
          ? EXCEL_PALETTE.oeeYellowBg
          : EXCEL_PALETTE.oeeRedBg;
    const oeeText =
      opts.oeePct >= 85
        ? EXCEL_PALETTE.oeeGreenText
        : opts.oeePct >= 65
          ? EXCEL_PALETTE.oeeYellowText
          : EXCEL_PALETTE.oeeRedText;

    cells.forEach((val, c) => {
      let cellFill = baseBg;
      let cellFontColor = EXCEL_PALETTE.darkSlate;
      if (c === 8) {
        cellFill = OEE_METRIC_COLORS.availability.excelFillHex;
        cellFontColor = OEE_METRIC_COLORS.availability.excelTextHex;
      } else if (c === 9) {
        cellFill = OEE_METRIC_COLORS.productivity.excelFillHex;
        cellFontColor = OEE_METRIC_COLORS.productivity.excelTextHex;
      } else if (c === 10) {
        cellFill = OEE_METRIC_COLORS.quality.excelFillHex;
        cellFontColor = OEE_METRIC_COLORS.quality.excelTextHex;
      } else if (c === 11) {
        cellFill = oeeFill;
        cellFontColor = oeeText;
      }

      ws[XLSX.utils.encode_cell({ r, c })] = {
        v: val,
        t: typeof val === "number" ? "n" : "s",
        s: {
          fill: { fgColor: { rgb: cellFill } },
          font: {
            name: "Calibri",
            sz: opts.rowType === "shift" ? 9 : 10,
            bold: isBold || c === 11,
            color: { rgb: cellFontColor },
          },
          alignment: {
            vertical: "center",
            horizontal:
              c <= 1 || c === 7 ? "left" : c === 2 ? "center" : "right",
            wrapText: c === 7,
          },
          numFmt:
            typeof val === "number"
              ? c >= 2 && c <= 6
                ? "#,##0"
                : undefined
              : undefined,
          border: {
            top:
              opts.rowType === "line" || opts.rowType === "total"
                ? mediumBorder(EXCEL_PALETTE.navySlate)
                : thinBorder(EXCEL_PALETTE.gridBorder),
            bottom:
              opts.rowType === "total"
                ? mediumBorder(EXCEL_PALETTE.navySlate)
                : thinBorder(EXCEL_PALETTE.gridBorder),
            left: thinBorder(EXCEL_PALETTE.gridBorder),
            right: thinBorder(EXCEL_PALETTE.gridBorder),
          },
        },
      };
    });
    r++;
  };

  const appendMachineAndShifts = (m: YesterdayLeafMachineRow) => {
    const opSuffix =
      m.shifts.length === 0 && m.operators.length > 0
        ? ` (${m.operators.join(", ")})`
        : "";
    writeMetricsRow(
      [
        m.line,
        `${m.machineName}${m.isTempMachine ? " [TEMP]" : ""}${opSuffix}`,
        m.runsCount,
        Math.round(m.metrics.totalStd),
        m.metrics.totalActual,
        m.metrics.goodOutput,
        m.metrics.downtimeMinutes,
        formatDtPillsSummaryText(m.dtPills),
        `${m.metrics.availabilityPct}%`,
        m.metrics.productivityPctDisplay !== null
          ? `${m.metrics.productivityPctDisplay}%`
          : "—",
        `${m.metrics.qualityPct}%`,
        `${m.metrics.oeePct}%`,
      ],
      { rowType: "machine", oeePct: m.metrics.oeePct }
    );

    for (const sh of m.shifts) {
      const shOps =
        sh.operators.length > 0 ? ` (${sh.operators.join(", ")})` : "";
      writeMetricsRow(
        [
          m.line,
          `   ↳ ${sh.shiftLabel}${shOps}`,
          sh.runsCount,
          Math.round(sh.metrics.totalStd),
          sh.metrics.totalActual,
          sh.metrics.goodOutput,
          sh.metrics.downtimeMinutes,
          formatDtPillsSummaryText(sh.dtPills),
          `${sh.metrics.availabilityPct}%`,
          sh.metrics.productivityPctDisplay !== null
            ? `${sh.metrics.productivityPctDisplay}%`
            : "—",
          `${sh.metrics.qualityPct}%`,
          `${sh.metrics.oeePct}%`,
        ],
        { rowType: "shift", oeePct: sh.metrics.oeePct }
      );
    }
  };

  for (const grp of groups) {
    if (grp.groupType !== "flat") {
      const countText =
        grp.subGroups.length > 0
          ? `${grp.subGroups.reduce((s, sg) => s + sg.machines.length, 0)} Machines`
          : `${grp.machines.length} Machines`;
      const prodSummaryText =
        grp.production && grp.production.totalPreQcProd > 0
          ? ` — Pre-QC: ${formatGroupProductionExcelSummary(grp.production)}`
          : "";
      writeMetricsRow(
        [
          grp.groupType === "line"
            ? grp.label
            : grp.groupType === "itemGroup"
              ? "ITEM GROUP"
              : grp.groupType.toUpperCase(),
          `${grp.label}${grp.subLabel ? ` [${grp.subLabel}]` : ""} (${countText})${prodSummaryText}`,
          grp.runsCount,
          Math.round(grp.metrics.totalStd),
          grp.metrics.totalActual,
          grp.metrics.goodOutput,
          grp.metrics.downtimeMinutes,
          formatDtPillsSummaryText(grp.dtPills),
          `${grp.metrics.availabilityPct}%`,
          grp.metrics.productivityPctDisplay !== null
            ? `${grp.metrics.productivityPctDisplay}%`
            : "—",
          `${grp.metrics.qualityPct}%`,
          `${grp.metrics.oeePct}%`,
        ],
        { rowType: "line", oeePct: grp.metrics.oeePct }
      );
    }

    if (grp.subGroups.length > 0) {
      for (const sub of grp.subGroups) {
        const subProdText =
          sub.production && sub.production.totalPreQcProd > 0
            ? ` — Pre-QC: ${formatGroupProductionExcelSummary(sub.production)}`
            : "";
        writeMetricsRow(
          [
            sub.groupType === "line"
              ? sub.label
              : sub.groupType === "itemGroup"
                ? "ITEM GROUP"
                : sub.groupType.toUpperCase(),
            `  ↳ ${sub.label}${sub.subLabel ? ` [${sub.subLabel}]` : ""} (${sub.machines.length} Machines)${subProdText}`,
            sub.runsCount,
            Math.round(sub.metrics.totalStd),
            sub.metrics.totalActual,
            sub.metrics.goodOutput,
            sub.metrics.downtimeMinutes,
            formatDtPillsSummaryText(sub.dtPills),
            `${sub.metrics.availabilityPct}%`,
            sub.metrics.productivityPctDisplay !== null
              ? `${sub.metrics.productivityPctDisplay}%`
              : "—",
            `${sub.metrics.qualityPct}%`,
            `${sub.metrics.oeePct}%`,
          ],
          { rowType: "line", oeePct: sub.metrics.oeePct }
        );
        for (const m of sub.machines) {
          appendMachineAndShifts(m);
        }
      }
    } else {
      for (const m of grp.machines) {
        appendMachineAndShifts(m);
      }
    }
  }

  if (uniqueMachinesCount > 0) {
    writeMetricsRow(
      [
        "ALL",
        `GRAND TOTALS (${uniqueMachinesCount} Unique Machines)`,
        totalRunsAll,
        Math.round(overallMetrics.totalStd),
        overallMetrics.totalActual,
        overallMetrics.goodOutput,
        overallMetrics.downtimeMinutes,
        "—",
        `${overallMetrics.availabilityPct}%`,
        overallMetrics.productivityPctDisplay !== null
          ? `${overallMetrics.productivityPctDisplay}%`
          : "—",
        `${overallMetrics.qualityPct}%`,
        `${overallMetrics.oeePct}%`,
      ],
      { rowType: "total", oeePct: overallMetrics.oeePct }
    );
  }

  ws["!ref"] = XLSX.utils.encode_range({
    s: { r: 0, c: 0 },
    e: { r: Math.max(0, r - 1), c: totalCols - 1 },
  });
  ws["!merges"] = merges;
  ws["!rows"] = rowHeights;
  ws["!cols"] = [
    { wch: 11 },
    { wch: 28 },
    { wch: 8 },
    { wch: 13 },
    { wch: 13 },
    { wch: 13 },
    { wch: 13 },
    { wch: 36 },
    { wch: 10 },
    { wch: 10 },
    { wch: 10 },
    { wch: 13 },
  ];
  ws["!views"] = [
    {
      state: "frozen",
      xSplit: 2,
      ySplit: headerRow + 1,
      activeCell: XLSX.utils.encode_cell({ r: headerRow + 1, c: 2 }),
    },
  ];

  XLSX.utils.book_append_sheet(
    wb,
    ws,
    sanitizeSheetName(`Yesterday ${displayDate}`, new Set())
  );
  XLSX.writeFile(
    wb,
    `Yesterday_Report_${sanitizeFileName(fileDateTag)}.xlsx`
  );
}
