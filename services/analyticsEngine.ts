/**
 * Pure TypeScript Manufacturing Analytics & OEE Calculation Engine
 * 
 * Computes:
 * - Split-aware allocated planned time (prevents planned minutes from being double-counted)
 * - Availability %, Performance %, Quality %, OEE %, and Plan Achievement %
 * - Multi-dimensional rollups: Product-to-Line-Machine Matrix, Line, Shift, Period (Day/Week), Machine
 * 
 * Ultra-lightweight with ZERO external libraries.
 */

import {
  MachineShiftRow,
  MachineMaster,
  ItemMaster,
  ItemGroup,
  MachineItemCycleTime,
  BreakdownMinutes,
  ShiftItemProductionRow,
  ShiftLineInchargeRecord,
  QcBatchInspection,
  QcDefectAttribution,
} from "@/types";
import { calculateTotalBreakdown, isShiftRowEmpty, buildCanonicalItemKey } from "@/services/storageService";
import { buildCanonicalItemLookup, resolveCanonicalItem, sanitizeDisplayItemCode } from "@/lib/itemKey";
import { formatDisplayDate } from "@/lib/dateFormat";

export interface EnrichedAnalyticsRow extends MachineShiftRow {
  allocatedPlannedMinutes: number;
  overtimeMinutes: number;
  isSplitRun: boolean;
  isMergedDt: boolean;
  isManualStd: boolean;
  totalBreakdownMinutes: number;
  operatingMinutes: number;
  idealRunMinutes: number;
  goodOutput: number;
  qcDefectQty: number;
  qcReworkQty: number;
  qcScrapQty: number;
  inchargeName: string;
}

export interface BreakdownTotals {
  noDisc: number;
  change: number;
  toolFixing: number;
  power: number;
  operator: number;
  machineBreakdown: number;
  fixProgSettings: number;
  rework: number;
  miscellaneous: number;
  total: number;
}

export const ASSUMED_QUALITY_RATE = 1;
export const ASSUMED_QUALITY_PCT = 100;

export interface OeeMetrics {
  plannedMinutes: number;
  downtimeMinutes: number;
  operatingMinutes: number;
  availableMinutes: number;
  availabilityLossMinutes: number;
  idealRunMinutes: number;
  netAvailableMinutes: number;
  excludedDtMinutes: number;
  productiveMinutes: number;
  effectiveTargetPcs: number;
  totalActual: number;
  totalStd: number;
  totalRework: number;
  goodOutput: number;
  totalQcDefects?: number;
  totalQcRework?: number;
  totalQcScrap?: number;
  availabilityPct: number;
  productivityPct: number;
  productivityPctDisplay: number | null;
  qualityPct: number;
  oeePct: number;
  planAchievementPct: number;
  breakdownTotals: BreakdownTotals;
  totalOvertimeMinutes: number;
  overtimeRowsCount: number;
  tempMachineRunsCount: number;
  splitRunsCount: number;
  rowCount: number;
}

export interface ProductMatrixRow {
  line: string;
  machineId: string;
  machineName: string;
  operation: string;
  isTempMachine: boolean;
  splitRunsCount: number;
  hasMergedDt?: boolean;
  runNos: number[];
  stdOutput: number;
  actualOutput: number;
  rework: number;
  goodOutput: number;
  breakdownMinutes: number;
  metrics: OeeMetrics;
  latestDate: string;
  latestShift: string;
  latestLine: string;
}

export interface ProductQcMetrics {
  preQcProduction: number;      // Authoritative count from shift_item_production.total_production
  inspectedQty?: number;        // Sum of inspected qty when QC records exist
  qcPassed: number;             // Real Post-QC passed qty when inspected, else preQcProduction
  qcRejected: number;           // Real Rework + Scrap when inspected, else 0
  qcPassPct: number;            // Real pass % when inspected, else preQcProduction > 0 ? 100 : 0
  isQcAssumed: boolean;         // true when no QC inspections exist yet
  hasLoggedProduction: boolean; // true if at least one shift_item_production row exists
}

/**
 * Post-QC resolver:
 * Strictly considers inspections where status === "completed" and inspectedQty > 0;
 * falls back cleanly to 100% assumed when uninspected / Pending QC / In Progress.
 */
export function resolveProductQcMetrics(
  preQcProduction: number,
  hasLoggedProduction: boolean = true,
  matchingInspections?: QcBatchInspection[]
): ProductQcMetrics {
  const prod = Math.max(0, Number(preQcProduction) || 0);
  const completedRows = (matchingInspections || []).filter(
    (i) =>
      (i.status || "").trim().toLowerCase() === "completed" &&
      (Number(i.inspectedQty) || 0) > 0
  );
  if (completedRows.length > 0) {
    const inspectedQty = completedRows.reduce(
      (sum, i) => sum + Math.max(0, Number(i.inspectedQty) || 0),
      0
    );
    const qcPassed = completedRows.reduce(
      (sum, i) => sum + Math.max(0, Number(i.passedQty) || 0),
      0
    );
    const qcRejected = completedRows.reduce(
      (sum, i) =>
        sum +
        Math.max(0, Number(i.reworkQty) || 0) +
        Math.max(0, Number(i.scrapQty) || 0),
      0
    );
    const qcPassPct =
      inspectedQty > 0 ? Number(((qcPassed / inspectedQty) * 100).toFixed(2)) : 0;
    return {
      preQcProduction: prod,
      inspectedQty,
      qcPassed,
      qcRejected,
      qcPassPct,
      isQcAssumed: false,
      hasLoggedProduction: hasLoggedProduction || inspectedQty > 0,
    };
  }

  return {
    preQcProduction: prod,
    qcPassed: prod,
    qcRejected: 0,
    qcPassPct: prod > 0 ? 100 : 0,
    isQcAssumed: true,
    hasLoggedProduction,
  };
}

export interface ProductOperationMachineRow {
  machineId: string;
  machineName: string;
  line: string;
  isTempMachine: boolean;
  splitRunsCount: number;
  hasMergedDt?: boolean;
  runsCount: number;
  minSrNo: number;
  stdOutput: number;
  actualOutput: number;
  goodOutput: number;
  rework: number;
  downtimeMinutes: number;
  planAchievementPct: number;
  availabilityPct: number;
  productivityPct: number | null;
  qualityPct: number;
  oeePct: number;
  breakdownTotals?: BreakdownTotals;
  metrics?: OeeMetrics;
}

export interface ProductOperationGroup {
  operationKey: string;          // normalized lowercase trimmed op, or "__unspecified__"
  operation: string;             // display label, or "Unspecified Operation"
  minSrNo: number;               // earliest machine sr_no in this operation to preserve line process order
  machinesCount: number;
  combinedActualOutput: number;  // sum of actualOutput across all machines doing this op on this item
  combinedStdOutput: number;     // sum of stdOutput across all machines doing this op
  combinedGoodOutput: number;
  combinedRework: number;
  combinedPlanAchievementPct: number;
  combinedAvailabilityPct: number;
  combinedProductivityPct: number | null;
  combinedQualityPct: number;
  combinedOeePct: number;        // computed via calculateOeeMetrics(opRows)
  metrics?: OeeMetrics;
  machines: ProductOperationMachineRow[];
}

export interface ProductCategoryMachineRow {
  line: string;
  machineId: string;
  machineName: string;
  machineCategory: string;
  isTempMachine: boolean;
  operations: string[];
  operation: string;
  runsCount: number;
  splitRunsCount: number;
  runNos: number[];
  hasMergedDt: boolean;
  stdOutput: number;
  actualOutput: number;
  rework: number;
  goodOutput: number;
  overtimeMinutes: number;
  downtimeMinutes: number;
  breakdownTotals: BreakdownTotals;
  availabilityPct: number;
  productivityPct: number | null;
  planAchievementPct: number;
  qualityPct: number;
  oeePct: number;
  metrics: OeeMetrics;
  minSrNo: number;
}

export interface ProductCategoryGroup {
  categoryKey: string;
  categoryName: string;
  machinesCount: number;
  runsCount: number;
  splitRunsCount: number;
  stdOutput: number;
  actualOutput: number;
  rework: number;
  goodOutput: number;
  overtimeMinutes: number;
  downtimeMinutes: number;
  availabilityPct: number;
  productivityPct: number | null;
  planAchievementPct: number;
  qualityPct: number;
  oeePct: number;
  metrics: OeeMetrics;
  machines: ProductCategoryMachineRow[];
}

export interface ProductMatrixItem {
  productKey: string;
  productName: string;
  productCode: string;
  itemGroupId?: number | null;
  itemGroupName?: string | null;
  metrics: OeeMetrics;
  lines: string[];
  matrix: ProductMatrixRow[];
  operationGroups: ProductOperationGroup[];
  categoryGroups: ProductCategoryGroup[];
  preQcProduction: number;
  finishedProduction: number; // Kept for backwards-compatibility aliased to preQcProduction
  cumulativeMtdProd?: number;
  cumulativeMtdRangeLabel?: string;
  dailyPreQcProduction: Record<string, number>;
  dailyFinishedProduction: Record<string, number>; // Kept for backwards-compatibility
  qcMetrics: ProductQcMetrics;
}

export interface ItemSummary {
  itemId: string;
  itemName: string;
  actualOutput: number;
  stdOutput: number;
  rework: number;
  goodOutput: number;
}

export interface LineRollupItem {
  line: string;
  metrics: OeeMetrics;
  itemsProduced: ItemSummary[];
  machineCount: number;
  permMachineCount: number;
  tempMachineCount: number;
  preQcProduction: number;
  finishedProduction: number;
  qcMetrics: ProductQcMetrics;
}

export interface ShiftProducedItemSummary {
  canonicalKey: string;
  itemName: string;
  itemCode: string;
  preQcProd: number;
  machineOps: number;
}

export interface ShiftDayLineEntry {
  date: string;                 // YYYY-MM-DD
  shift: string;                // full shift string
  line: string;                 // e.g. 'Line 4'
  machinesCount: number;
  qc: ProductQcMetrics;         // from resolveProductQcMetrics for (date, shift, line)
  items: ShiftProducedItemSummary[];
  machineOpsActual: number;
  machineOpsStd: number;
  rework: number;
  downtimeMinutes: number;
  planAchievementPct: number;
  availabilityPct: number;
  productivityPct: number | null;
  qualityPct: number;
  oeePct: number;
  metrics?: OeeMetrics;
}

export interface ShiftRollupItem {
  shift: string;
  metrics: OeeMetrics;
  topItems: ItemSummary[];
  preQcItemCount: number;
  producedItems: ShiftProducedItemSummary[];
  machineCount: number;
  preQcProduction: number;
  finishedProduction: number;
  qcMetrics: ProductQcMetrics;
  dailyEntries: ShiftDayLineEntry[];
}

export interface PeriodShiftMachineRow {
  rowKey: string;
  machineId: string;
  machineName: string;
  line: string;
  operation: string;
  operatorName: string;
  isTempMachine: boolean;
  runNo: number;
  isSplitRun: boolean;
  hasMergedDt?: boolean;
  targetOutput: number;
  actualOutput: number;
  goodOutput: number;
  totalDowntimeMin: number;
  totalShiftMin: number;
  dtBreakdown: BreakdownTotals;
  availabilityPct: number;
  productivityPct: number | null;
  qualityPct: number;
  oeePct: number;
}

export interface PeriodShiftItemRow {
  canonicalKey: string;
  itemName: string;
  itemCode: string;            // clean human code only, never raw item_..._<ts>
  lines: string[];             // sorted unique lines where this item ran/produced in this shift
  // Unified Pre-QC & Post-QC Batch metrics (for this exact Date + Shift + Item)
  preQcProd: number;           // SUM(shift_item_production.total_production)
  qcStatus: "completed" | "pending";
  qcInspectedQty: number;
  qcPassedQty: number;
  qcReworkQty: number;
  qcRejectedQty: number;
  qcPassPct: number | null;    // (qcPassedQty / qcInspectedQty) * 100 when completed, else null
  // Unified Machine & OEE metrics (for this exact Date + Shift + Item)
  machineCount: number;
  splitRuns: number;
  targetOutput: number;        // SUM(stdOutput)
  actualOutput: number;        // SUM(actualOutput) — Machine Ops
  goodOutput: number;          // SUM(goodOutput) — Post-QC Good Ops
  totalDowntimeMin: number;
  totalShiftMin: number;
  dtBreakdown: BreakdownTotals;
  availabilityPct: number;
  productivityPct: number | null;
  qualityPct: number;
  oeePct: number;
  machines: PeriodShiftMachineRow[];
  isNoItemRow?: boolean;       // true ONLY for full-shift DT / blank-item rows
}

export interface PeriodShiftGroup {
  shift: string;               // full shift label e.g. 'Shift A (7AM-3:30PM)' or 'Shift A'
  shiftShortLabel: string;     // 'Shift A', 'Shift B', 'Shift C'
  incharges: string[];         // shift supervisors recorded for this Date + Shift
  totalPreQcProd: number;
  qcPassedQty: number;
  qcInspectedQty: number;
  qcReworkQty: number;
  qcRejectedQty: number;
  qcStatus: "completed" | "partial" | "pending";
  qcPassPct: number | null;
  targetOutput: number;
  actualOutput: number;
  goodOutput: number;
  totalDowntimeMin: number;
  totalShiftMin: number;
  dtBreakdown: BreakdownTotals;
  availabilityPct: number;
  productivityPct: number | null;
  qualityPct: number;
  oeePct: number;
  items: PeriodShiftItemRow[];
}

export interface PeriodRollupItem {
  periodKey: string;
  periodLabel: string;
  metrics: OeeMetrics;
  itemsProduced: ItemSummary[];
  activeDates: string[];
  activeShifts: string[];
  activeLines: string[];
  preQcProduction: number;
  finishedProduction: number;
  qcMetrics: ProductQcMetrics;
  shifts: PeriodShiftGroup[];
}

export interface BreakdownCategoryTotals {
  bdNoDisc: number;
  bdChange: number;
  bdToolFixing: number;
  bdPower: number;
  bdOperator: number;
  bdMachine: number;
  bdFixProg: number;
  bdRework: number;
  bdMisc: number;
  totalBdMinutes: number;
  totalWorkingMinutes: number;
  bdPct: number;
  topBdCategory: string | null;
  topBdMinutes: number;
}

export interface MachineProductivityMetrics {
  productivityPct: number | null;
  netAvailableMinutes: number;
  excludedDtMinutes: number;
  productiveMinutes: number;
  effectiveTargetPcs: number;
}

export interface MachineRollupItem {
  machineId: string;
  machineName: string;
  line: string;
  isTempMachine: boolean;
  splitRunsCount: number;
  itemsProduced: ItemSummary[];
  metrics: OeeMetrics;
  breakdowns: BreakdownCategoryTotals;
  productivityPct: number | null;
  productivity: MachineProductivityMetrics;
  latestDate: string;
  latestShift: string;
  latestLine: string;
}

export type MachineGroupByMode = "none" | "line" | "item";

export interface MachineMatrixGroup {
  groupKey: string;
  groupLabel: string;
  groupSubLabel?: string;
  groupType: MachineGroupByMode;
  machinesCount: number;
  preQcProduction?: number;
  qcMetrics?: ProductQcMetrics;
  metrics: OeeMetrics;
  breakdowns: BreakdownCategoryTotals;
  productivityPct: number | null;
  productivity: MachineProductivityMetrics;
  machines: MachineRollupItem[];
}

/**
 * Filter out completely empty/unlogged rows (e.g. idle machines with zero targets and zero activity).
 */
export function isUnloggedEmptyRow(row: MachineShiftRow): boolean {
  return isShiftRowEmpty(row);
}

export function buildShiftLineInchargeKey(
  logDate: string,
  shift: string,
  line: string
): string {
  return `${(logDate || "").trim()}|${(shift || "").trim().toLowerCase()}|${(line || "")
    .trim()
    .toLowerCase()}`;
}

export function buildShiftLineInchargeLookup(
  records: ShiftLineInchargeRecord[] = []
): Map<string, string> {
  const map = new Map<string, string>();
  for (const rec of records) {
    const key = buildShiftLineInchargeKey(rec.logDate, rec.shift, rec.line);
    const name = (rec.inchargeName || "").trim();
    if (key && name) {
      map.set(key, name);
    }
  }
  return map;
}

/**
 * Step 1: Split-Aware Allocated Planned Time Helper
 * Groups logs by `${date}|${shift}|${line}|${machineId}` and allocates shift working minutes
 * proportionally across split runs so planned minutes are NEVER double-counted.
 */
export function computeAllocatedPlannedMinutes(
  logs: MachineShiftRow[],
  inchargeLookup?: Map<string, string> | ShiftLineInchargeRecord[]
): EnrichedAnalyticsRow[] {
  const resolvedInchargeMap =
    inchargeLookup instanceof Map
      ? inchargeLookup
      : Array.isArray(inchargeLookup)
      ? buildShiftLineInchargeLookup(inchargeLookup)
      : undefined;

  const resolveIncharge = (r: MachineShiftRow): string => {
    if (!resolvedInchargeMap) return "";
    return (
      resolvedInchargeMap.get(
        buildShiftLineInchargeKey(r.date || "", r.shift || "", r.line || "")
      ) || ""
    );
  };

  // 1. Drop untouched, unlogged placeholder rows
  const activeLogs = logs.filter((r) => !isUnloggedEmptyRow(r));

  // 2. Group by machine-shift key
  const groups = new Map<string, MachineShiftRow[]>();
  for (const row of activeLogs) {
    const key = `${row.date || ""}|${row.shift || ""}|${row.line || ""}|${row.machineId || row.machineName || ""}`;
    const list = groups.get(key) || [];
    list.push(row);
    groups.set(key, list);
  }

  const enrichedRows: EnrichedAnalyticsRow[] = [];

  for (const group of groups.values()) {
    const isSplit = group.length > 1;
    const groupTotalOt = group.reduce(
      (sum, r) => sum + Math.max(0, Number(r.overtimeMinutes) || 0),
      0
    );
    const baseCandidates = group.map((r) => {
      const explicitBase = Number(r.shiftWorkingMinutes) || 0;
      if (explicitBase > 0) return explicitBase;
      const rOt = Math.max(0, Number(r.overtimeMinutes) || 0);
      const rTotal = Number(r.totalWorkingMinutes) || 465;
      return Math.max(0, rTotal - rOt);
    });
    const baseShift = Math.max(...baseCandidates, 0) || 465;
    const shiftTotal = Number((baseShift + groupTotalOt).toFixed(2));

    if (!isSplit) {
      const r = group[0];
      const rOt = Math.max(0, Number(r.overtimeMinutes) || 0);
      const allocatedPlanned =
        Number(r.shiftWorkingMinutes) > 0
          ? Number((Number(r.shiftWorkingMinutes) + rOt).toFixed(2))
          : Number(r.totalWorkingMinutes) || 465;
      const bdMins = calculateTotalBreakdown(r.breakdown);
      const actual = Number(r.actualOutput) || 0;
      const ct = Number(r.cycleTime) || 0;

      enrichedRows.push({
        ...r,
        overtimeMinutes: rOt,
        allocatedPlannedMinutes: allocatedPlanned,
        isSplitRun: false,
        isMergedDt: Boolean(r.isMergedDt),
        isManualStd: Boolean(r.isManualStd),
        totalBreakdownMinutes: bdMins,
        operatingMinutes: Math.max(0, allocatedPlanned - bdMins),
        idealRunMinutes: Number((actual * ct).toFixed(2)),
        goodOutput: actual,
        qcDefectQty: 0,
        qcReworkQty: 0,
        qcScrapQty: 0,
        inchargeName: resolveIncharge(r),
      });
    } else if (group.some((r) => Boolean(r.isMergedDt))) {
      // Merged-DT split rows: each row's totalWorkingMinutes ALREADY holds its exact allocated slice
      // (summing to baseShiftMinutes + groupTotalOt without double-counting).
      group.forEach((r) => {
        const rOt = Math.max(0, Number(r.overtimeMinutes) || 0);
        const allocated = Number(r.totalWorkingMinutes) || 0;
        const bdMins = calculateTotalBreakdown(r.breakdown);
        const actual = Number(r.actualOutput) || 0;
        const ct = Number(r.cycleTime) || 0;

        enrichedRows.push({
          ...r,
          overtimeMinutes: rOt,
          allocatedPlannedMinutes: allocated,
          isSplitRun: true,
          isMergedDt: true,
          isManualStd: Boolean(r.isManualStd),
          totalBreakdownMinutes: bdMins,
          operatingMinutes: Math.max(0, allocated - bdMins),
          idealRunMinutes: Number((actual * ct).toFixed(2)),
          goodOutput: actual,
          qcDefectQty: 0,
          qcReworkQty: 0,
          qcScrapQty: 0,
          inchargeName: resolveIncharge(r),
        });
      });
    } else {
      // Separate-DT or legacy split runs for this machine-shift: compute proportional weights
      const rawSlices = group.map((r) => {
        const std = Number(r.stdOutput) || 0;
        const actual = Number(r.actualOutput) || 0;
        const ct = Number(r.cycleTime) || 0;
        const bd = calculateTotalBreakdown(r.breakdown);
        const prodWeight = std > 0 && ct > 0 ? std * ct : actual * ct;
        return prodWeight + bd;
      });

      const sumRawSlice = rawSlices.reduce((acc, val) => acc + val, 0);

      group.forEach((r, idx) => {
        let allocated: number;
        if (sumRawSlice > 0) {
          allocated = Number(((rawSlices[idx] / sumRawSlice) * shiftTotal).toFixed(2));
        } else {
          allocated = Number((shiftTotal / group.length).toFixed(2));
        }

        const rOt = Math.max(0, Number(r.overtimeMinutes) || 0);
        const bdMins = calculateTotalBreakdown(r.breakdown);
        const actual = Number(r.actualOutput) || 0;
        const ct = Number(r.cycleTime) || 0;

        enrichedRows.push({
          ...r,
          overtimeMinutes: rOt,
          allocatedPlannedMinutes: allocated,
          isSplitRun: true,
          isMergedDt: Boolean(r.isMergedDt),
          isManualStd: Boolean(r.isManualStd),
          totalBreakdownMinutes: bdMins,
          operatingMinutes: Math.max(0, allocated - bdMins),
          idealRunMinutes: Number((actual * ct).toFixed(2)),
          goodOutput: actual,
          qcDefectQty: 0,
          qcReworkQty: 0,
          qcScrapQty: 0,
          inchargeName: resolveIncharge(r),
        });
      });
    }
  }

  return enrichedRows;
}

function extractAnalyticsShiftCode(raw?: string | null): string {
  const s = (raw || "").trim();
  const m = s.match(/^(Shift\s+[A-Za-z0-9]+)/i);
  return (m ? m[1] : s).toLowerCase();
}

function normalizeOpName(raw?: string | null): string {
  return (raw || "").trim().replace(/\s+/g, " ").toLowerCase();
}

export function enrichShiftLogs(
  logs: MachineShiftRow[],
  inchargeLookup?: Map<string, string> | ShiftLineInchargeRecord[],
  qcDefectAttributions?: QcDefectAttribution[],
  qcInspections?: QcBatchInspection[]
): EnrichedAnalyticsRow[] {
  const enrichedRows = computeAllocatedPlannedMinutes(logs, inchargeLookup);

  if (qcDefectAttributions && qcDefectAttributions.length > 0) {
    // Defense-in-depth: if qcInspections are provided, strictly gate by status === 'completed'
    const completedInspectionIds = qcInspections
      ? new Set(
          qcInspections
            .filter((i) => (i.status || "").trim().toLowerCase() === "completed")
            .map((i) => i.id)
        )
      : null;

    const byLogId = new Map<string, EnrichedAnalyticsRow>();
    for (const r of enrichedRows) {
      if (r.id) byLogId.set(r.id, r);
    }

    const pickSingleBestRun = (candidates: EnrichedAnalyticsRow[]): EnrichedAnalyticsRow =>
      [...candidates].sort((a, b) => {
        const actDiff = (Number(b.actualOutput) || 0) - (Number(a.actualOutput) || 0);
        if (actDiff !== 0) return actDiff;
        return (Number(a.runNo) || 1) - (Number(b.runNo) || 1);
      })[0];

    // Track defect pieces per (targetRow, groupKey) to avoid double-charging the same physical batch set
    // on the same shift log while allowing distinct Rework Sets to accumulate cleanly.
    const reworkGroupsByRow = new Map<EnrichedAnalyticsRow, Map<string, number>>();
    const scrapGroupsByRow = new Map<EnrichedAnalyticsRow, Map<string, number>>();

    for (const attr of qcDefectAttributions) {
      if (
        completedInspectionIds &&
        (!attr.inspectionId || !completedInspectionIds.has(attr.inspectionId))
      ) {
        continue;
      }

      const qty = Math.max(0, Number(attr.defectQty) || 0);
      if (qty <= 0) continue;

      let targetRow: EnrichedAnalyticsRow | undefined;
      if (attr.shiftLogId) {
        targetRow = byLogId.get(attr.shiftLogId);
      }

      const attrDate = (attr.logDate || "").trim();
      const attrShift = extractAnalyticsShiftCode(attr.shift);
      const attrLine = (attr.line || "").trim().toLowerCase();
      const attrMachId = (attr.machineId || "").trim().toLowerCase();
      const attrMachName = (attr.machineName || "").trim().toLowerCase();
      const attrOp = normalizeOpName(attr.operation);
      const attrItem = (attr.itemName || "").trim().toLowerCase();

      if (!targetRow) {
        const sameMachineShiftRows = enrichedRows.filter((r) => {
          if ((r.date || "").trim() !== attrDate) return false;
          if (attrShift && extractAnalyticsShiftCode(r.shift) !== attrShift) return false;
          if (attrLine && (r.line || "").trim().toLowerCase() !== attrLine) return false;
          const rMachId = (r.machineId || "").trim().toLowerCase();
          const rMachName = (r.machineName || "").trim().toLowerCase();
          return (
            (attrMachId && rMachId === attrMachId) ||
            (attrMachName && rMachName === attrMachName)
          );
        });

        const opMatches = attrOp
          ? sameMachineShiftRows.filter((r) => normalizeOpName(r.operation) === attrOp)
          : [];
        const itemMatches =
          opMatches.length === 0 && attrItem
            ? sameMachineShiftRows.filter(
                (r) => (r.itemName || "").trim().toLowerCase() === attrItem
              )
            : [];

        const candidates =
          opMatches.length > 0
            ? opMatches
            : itemMatches.length > 0
              ? itemMatches
              : sameMachineShiftRows;

        if (candidates.length > 0) {
          targetRow = pickSingleBestRun(candidates);
        } else if (attr.isCrossShift) {
          // Cross-shift carryover fallback: find Machine on same date (prefer matching op/item)
          const sameDateMachineRows = enrichedRows.filter((r) => {
            if (attrDate && (r.date || "").trim() !== attrDate) return false;
            const rMachId = (r.machineId || "").trim().toLowerCase();
            const rMachName = (r.machineName || "").trim().toLowerCase();
            return (
              (attrMachId && rMachId === attrMachId) ||
              (attrMachName && rMachName === attrMachName)
            );
          });
          const crossOp = attrOp
            ? sameDateMachineRows.filter((r) => normalizeOpName(r.operation) === attrOp)
            : [];
          const crossItem =
            crossOp.length === 0 && attrItem
              ? sameDateMachineRows.filter(
                  (r) => (r.itemName || "").trim().toLowerCase() === attrItem
                )
              : [];
          const crossCandidates =
            crossOp.length > 0
              ? crossOp
              : crossItem.length > 0
                ? crossItem
                : sameDateMachineRows;
          if (crossCandidates.length > 0) {
            targetRow = pickSingleBestRun(crossCandidates);
          }
        }
      }

      if (targetRow) {
        const groupKey =
          attr.defectGroupId ||
          attr.id ||
          `${attr.inspectionId}:${attr.operation}:${attr.machineId || attr.machineName}`;
        const targetMap =
          attr.defectType === "scrap" ? scrapGroupsByRow : reworkGroupsByRow;
        let rowGroupMap = targetMap.get(targetRow);
        if (!rowGroupMap) {
          rowGroupMap = new Map<string, number>();
          targetMap.set(targetRow, rowGroupMap);
        }
        rowGroupMap.set(groupKey, Math.max(rowGroupMap.get(groupKey) || 0, qty));
      }
    }

    const affectedRows = new Set<EnrichedAnalyticsRow>([
      ...reworkGroupsByRow.keys(),
      ...scrapGroupsByRow.keys(),
    ]);
    for (const row of affectedRows) {
      let reworkTotal = 0;
      const rwMap = reworkGroupsByRow.get(row);
      if (rwMap) {
        for (const q of rwMap.values()) reworkTotal += q;
      }
      let scrapTotal = 0;
      const scMap = scrapGroupsByRow.get(row);
      if (scMap) {
        for (const q of scMap.values()) scrapTotal += q;
      }
      row.qcReworkQty = reworkTotal;
      row.qcScrapQty = scrapTotal;
      row.qcDefectQty = reworkTotal + scrapTotal;
      const act = Math.max(0, Number(row.actualOutput) || 0);
      row.goodOutput = Math.max(0, act - row.qcDefectQty);
    }
  }

  return enrichedRows;
}

function round2(n: number): number {
  return Number(n.toFixed(2));
}

/**
 * Step 2: Core OEE Calculator (Single Source of Truth)
 * Availability Loss = Power + Break Down
 * Available Time = Total Working Mins - (Power + Break Down)
 * Availability % = Available Time / Total Working Mins
 * Productivity % = (Actual Output × Cycle Time) / Available Time
 * Quality % = Good Output / Actual Output (100% when 0 QC defects / Pending QC)
 * OEE % = Availability × Productivity × Quality
 */
export function calculateOeeMetrics(enrichedRows: EnrichedAnalyticsRow[]): OeeMetrics {
  let sumWorkingMinutes = 0;
  let downtimeMinutes = 0;
  let idealRunMinutes = 0;
  let sumAvailableMinutes = 0;
  let availabilityLossMinutes = 0;
  let sumProductiveMinutes = 0;
  let effectiveTargetPcs = 0;
  let totalActual = 0;
  let totalStd = 0;
  const totalRework = 0;
  let goodOutput = 0;
  let totalQcDefects = 0;
  let totalQcRework = 0;
  let totalQcScrap = 0;

  let noDisc = 0;
  let change = 0;
  let toolFixing = 0;
  let power = 0;
  let operator = 0;
  let machineBreakdown = 0;
  let fixProgSettings = 0;
  let rework = 0;
  let miscellaneous = 0;

  let totalOvertimeMinutes = 0;
  let overtimeRowsCount = 0;
  let tempMachineRunsCount = 0;
  let splitRunsCount = 0;

  for (const r of enrichedRows) {
    const rowWorkingMins = Math.max(
      0,
      Number(r.allocatedPlannedMinutes ?? r.totalWorkingMinutes) || 0
    );
    const rowBd = Number(r.totalBreakdownMinutes) || 0;
    const actual = Number(r.actualOutput) || 0;
    const ct = Number(r.cycleTime) || 0;

    sumWorkingMinutes += rowWorkingMins;
    downtimeMinutes += rowBd;
    idealRunMinutes += Number(r.idealRunMinutes) || 0;
    totalActual += actual;
    totalStd += Number(r.stdOutput) || 0;

    const rOt = Math.max(0, Number(r.overtimeMinutes) || 0);
    if (rOt > 0) {
      totalOvertimeMinutes += rOt;
      overtimeRowsCount++;
    }
    const rowDefects = Math.max(0, Number(r.qcDefectQty) || 0);
    const rowGood = Math.max(0, actual - rowDefects);
    goodOutput += rowGood;
    totalQcDefects += rowDefects;
    totalQcRework += Math.max(0, Number(r.qcReworkQty) || 0);
    totalQcScrap += Math.max(0, Number(r.qcScrapQty) || 0);

    const b = r.breakdown;
    const rNoDisc = Math.max(0, Number(b?.noDisc) || 0);
    const rChange = Math.max(0, Number(b?.change) || 0);
    const rToolFixing = Math.max(0, Number(b?.toolFixing) || 0);
    const rPower = Math.max(0, Number(b?.power) || 0);
    const rOperator = Math.max(0, Number(b?.operator) || 0);
    const rMachineBd = Math.max(0, Number(b?.machineBreakdown) || 0);
    const rFix = Math.max(0, Number(b?.fixProgSettings) || 0);
    const rRework = Math.max(0, Number(b?.rework) || 0);
    const rMisc = Math.max(0, Number(b?.miscellaneous) || 0);

    noDisc += rNoDisc;
    change += rChange;
    toolFixing += rToolFixing;
    power += rPower;
    operator += rOperator;
    machineBreakdown += rMachineBd;
    fixProgSettings += rFix;
    rework += rRework;
    miscellaneous += rMisc;

    const rowLoss = rPower + rMachineBd;
    const rowAvailableMinutes = Math.max(0, rowWorkingMins - rowLoss);
    availabilityLossMinutes += rowLoss;
    sumAvailableMinutes += rowAvailableMinutes;
    sumProductiveMinutes += actual * ct;
    if (ct > 0) {
      effectiveTargetPcs += rowAvailableMinutes / ct;
    }

    if (r.isTempMachine) tempMachineRunsCount++;
    if (r.isSplitRun) splitRunsCount++;
  }

  const availabilityRate =
    sumWorkingMinutes > 0 ? sumAvailableMinutes / sumWorkingMinutes : 0;
  const productivityRate =
    sumAvailableMinutes > 0 ? sumProductiveMinutes / sumAvailableMinutes : 0;
  const qualityRate =
    totalActual > 0 ? Math.max(0, goodOutput) / totalActual : ASSUMED_QUALITY_RATE;

  const availabilityPct = round2(availabilityRate * 100);
  const productivityPct = round2(productivityRate * 100);
  const productivityPctDisplay =
    sumAvailableMinutes > 0 ? productivityPct : null;
  const qualityPct = round2(qualityRate * 100);
  const oeePct = round2(
    availabilityRate * productivityRate * qualityRate * 100
  );
  const planAchievementPct =
    totalStd > 0 ? round2((totalActual / totalStd) * 100) : 0;

  const plannedMinutes = round2(sumWorkingMinutes);
  downtimeMinutes = round2(downtimeMinutes);
  totalOvertimeMinutes = round2(totalOvertimeMinutes);
  const availableMinutes = round2(sumAvailableMinutes);
  availabilityLossMinutes = round2(availabilityLossMinutes);
  const operatingMinutes = round2(Math.max(0, sumWorkingMinutes - downtimeMinutes));
  idealRunMinutes = round2(idealRunMinutes);
  const netAvailableMinutes = availableMinutes;
  const excludedDtMinutes = availabilityLossMinutes;
  const productiveMinutes = round2(sumProductiveMinutes);
  effectiveTargetPcs = Number(effectiveTargetPcs.toFixed(1));

  return {
    plannedMinutes,
    downtimeMinutes,
    operatingMinutes,
    availableMinutes,
    availabilityLossMinutes,
    idealRunMinutes,
    netAvailableMinutes,
    excludedDtMinutes,
    productiveMinutes,
    effectiveTargetPcs,
    totalActual,
    totalStd,
    totalRework,
    goodOutput,
    totalQcDefects,
    totalQcRework,
    totalQcScrap,
    availabilityPct,
    productivityPct,
    productivityPctDisplay,
    qualityPct,
    oeePct,
    planAchievementPct,
    breakdownTotals: {
      noDisc: round2(noDisc),
      change: round2(change),
      toolFixing: round2(toolFixing),
      power: round2(power),
      operator: round2(operator),
      machineBreakdown: round2(machineBreakdown),
      fixProgSettings: round2(fixProgSettings),
      rework: round2(rework),
      miscellaneous: round2(miscellaneous),
      total: downtimeMinutes,
    },
    totalOvertimeMinutes,
    overtimeRowsCount,
    tempMachineRunsCount,
    splitRunsCount,
    rowCount: enrichedRows.length,
  };
}

export function calculateSingleRowOee(row: EnrichedAnalyticsRow): OeeMetrics {
  return calculateOeeMetrics([row]);
}

/**
 * Operation-Grouped Matrix Builder:
 * Groups an item's machine runs by operation so machines performing the same operation
 * on an item are clustered together with combined production totals.
 */
export function buildProductOperationGroups(
  productRows: EnrichedAnalyticsRow[]
): ProductOperationGroup[] {
  // 1. Group rows by normalized operationKey
  const opMap = new Map<string, { opDisplay: string; rows: EnrichedAnalyticsRow[] }>();

  for (const r of productRows) {
    const rawOp = (r.operation || "").trim();
    const opKey = rawOp.length > 0 ? rawOp.toLowerCase() : "__unspecified__";
    const opDisplay = rawOp.length > 0 ? rawOp : "Unspecified Operation";

    const entry = opMap.get(opKey) || { opDisplay, rows: [] };
    entry.rows.push(r);
    opMap.set(opKey, entry);
  }

  const operationGroups: ProductOperationGroup[] = [];

  for (const [opKey, { opDisplay, rows: opGroupRows }] of opMap.entries()) {
    // 2. Sub-group by (line, machineId || machineName, isTempMachine)
    const machineMap = new Map<string, EnrichedAnalyticsRow[]>();
    for (const r of opGroupRows) {
      const line = r.line || "Line 1";
      const mId = r.machineId || r.machineName || "Unknown";
      const isTemp = Boolean(r.isTempMachine);
      const subKey = `${line}__${mId}__${isTemp}`;
      const list = machineMap.get(subKey) || [];
      list.push(r);
      machineMap.set(subKey, list);
    }

    const machines: ProductOperationMachineRow[] = [];
    for (const machineOpRows of machineMap.values()) {
      const mMetrics = calculateOeeMetrics(machineOpRows);
      // Only include machines that actually produced or reworked on this item
      if (mMetrics.totalActual <= 0 && mMetrics.totalRework <= 0) continue;

      const s = machineOpRows[0];
      const minSrNo = Math.min(...machineOpRows.map((r) => Number(r.srNo) || 9999));

      machines.push({
        machineId: s.machineId || "",
        machineName: s.machineName || s.machineId || "Unknown",
        line: s.line || "Line 1",
        isTempMachine: machineOpRows.some((r) => r.isTempMachine),
        splitRunsCount: machineOpRows.filter((r) => r.isSplitRun).length,
        hasMergedDt: machineOpRows.some((r) => Boolean(r.isMergedDt)),
        runsCount: machineOpRows.length,
        minSrNo,
        stdOutput: mMetrics.totalStd,
        actualOutput: mMetrics.totalActual,
        goodOutput: mMetrics.goodOutput,
        rework: mMetrics.totalRework,
        downtimeMinutes: mMetrics.downtimeMinutes,
        planAchievementPct: mMetrics.planAchievementPct,
        availabilityPct: mMetrics.availabilityPct,
        productivityPct: mMetrics.productivityPctDisplay,
        qualityPct: mMetrics.qualityPct,
        oeePct: mMetrics.oeePct,
        breakdownTotals: mMetrics.breakdownTotals,
        metrics: mMetrics,
      });
    }

    if (machines.length === 0) continue;

    // 3. Sort machines inside this operation group by minSrNo ASC, then actualOutput DESC, then machineName ASC
    machines.sort((a, b) => {
      if (a.minSrNo !== b.minSrNo) return a.minSrNo - b.minSrNo;
      if (b.actualOutput !== a.actualOutput) return b.actualOutput - a.actualOutput;
      return a.machineName.localeCompare(b.machineName);
    });

    const combinedActualOutput = machines.reduce((acc, m) => acc + m.actualOutput, 0);
    const combinedStdOutput = machines.reduce((acc, m) => acc + m.stdOutput, 0);
    const combinedGoodOutput = machines.reduce((acc, m) => acc + m.goodOutput, 0);
    const combinedRework = machines.reduce((acc, m) => acc + m.rework, 0);
    const combinedPlanAchievementPct =
      combinedStdOutput > 0
        ? round2((combinedActualOutput / combinedStdOutput) * 100)
        : 0;

    const opMetrics = calculateOeeMetrics(opGroupRows);
    const combinedOeePct = opMetrics.oeePct;
    const groupMinSrNo = Math.min(...machines.map((m) => m.minSrNo));

    operationGroups.push({
      operationKey: opKey,
      operation: opDisplay,
      minSrNo: groupMinSrNo,
      machinesCount: machines.length,
      combinedActualOutput,
      combinedStdOutput,
      combinedGoodOutput,
      combinedRework,
      combinedPlanAchievementPct,
      combinedAvailabilityPct: opMetrics.availabilityPct,
      combinedProductivityPct: opMetrics.productivityPctDisplay,
      combinedQualityPct: opMetrics.qualityPct,
      combinedOeePct,
      metrics: opMetrics,
      machines,
    });
  }

  // 4. Sort operationGroups by minSrNo ASC, then operation ASC
  operationGroups.sort((a, b) => {
    if (a.minSrNo !== b.minSrNo) return a.minSrNo - b.minSrNo;
    return a.operation.localeCompare(b.operation);
  });

  return operationGroups;
}

export interface MachineCategoryLookup {
  byId: Map<string, string>;
  byName: Map<string, string>;
}

export function buildMachineCategoryLookup(
  machines?: MachineMaster[]
): MachineCategoryLookup {
  const byId = new Map<string, string>();
  const byName = new Map<string, string>();
  if (!machines || machines.length === 0) {
    return { byId, byName };
  }
  for (const m of machines) {
    const category = (m.type || "").trim();
    if (!category) continue;
    const idKey = (m.id || "").trim();
    const nameKey = (m.name || "").trim().toLowerCase();
    if (idKey && !byId.has(idKey)) byId.set(idKey, category);
    if (nameKey && !byName.has(nameKey)) byName.set(nameKey, category);
  }
  return { byId, byName };
}

export function resolveMachineCategory(
  row: { machineId?: string; machineName?: string; isTempMachine?: boolean },
  lookup?: MachineCategoryLookup
): string {
  if (lookup) {
    const idKey = (row.machineId || "").trim();
    if (idKey && lookup.byId.has(idKey)) {
      return lookup.byId.get(idKey)!;
    }
    const nameKey = (row.machineName || "").trim().toLowerCase();
    if (nameKey && lookup.byName.has(nameKey)) {
      return lookup.byName.get(nameKey)!;
    }
  }
  return row.isTempMachine ? "Temp Machines" : "Uncategorized";
}

function getCategorySortRank(categoryName: string): number {
  if (categoryName === "Temp Machines") return 1;
  if (categoryName === "Uncategorized") return 2;
  return 0;
}

function buildProductCategoryGroupsFromLookup(
  productRows: EnrichedAnalyticsRow[],
  lookup: MachineCategoryLookup
): ProductCategoryGroup[] {
  // 1. Group producing rows by resolved Machine Category (`public.machines.type`)
  const catMap = new Map<
    string,
    { categoryName: string; rows: EnrichedAnalyticsRow[] }
  >();

  for (const r of productRows) {
    const act = Number(r.actualOutput) || 0;
    const rew = Number(r.rework) || 0;
    if (act <= 0 && rew <= 0) continue;

    const categoryName = resolveMachineCategory(r, lookup);
    const categoryKey = categoryName.toLowerCase();
    const entry = catMap.get(categoryKey) || { categoryName, rows: [] };
    entry.rows.push(r);
    catMap.set(categoryKey, entry);
  }

  const categoryGroups: ProductCategoryGroup[] = [];

  for (const [categoryKey, { categoryName, rows: catRows }] of catMap.entries()) {
    // 2. Sub-group by (line, machineId || machineName, isTempMachine)
    const machineMap = new Map<string, EnrichedAnalyticsRow[]>();
    for (const r of catRows) {
      const line = r.line || "Line 1";
      const mId = r.machineId || r.machineName || "Unknown";
      const isTemp = Boolean(r.isTempMachine);
      const subKey = `${line}__${mId}__${isTemp}`;
      const list = machineMap.get(subKey) || [];
      list.push(r);
      machineMap.set(subKey, list);
    }

    const machines: ProductCategoryMachineRow[] = [];
    for (const machineCatRows of machineMap.values()) {
      const mMetrics = calculateOeeMetrics(machineCatRows);
      if (mMetrics.totalActual <= 0 && mMetrics.totalRework <= 0) continue;

      const s = machineCatRows[0];
      const minSrNo = Math.min(
        ...machineCatRows.map((r) => Number(r.srNo) || 9999)
      );
      const operations = Array.from(
        new Set(
          machineCatRows
            .map((r) => (r.operation || "").trim())
            .filter(Boolean)
        )
      );
      const runNos = Array.from(
        new Set(machineCatRows.map((r) => r.runNo || 1))
      ).sort((a, b) => a - b);

      machines.push({
        line: s.line || "Line 1",
        machineId: s.machineId || "",
        machineName: s.machineName || s.machineId || "Unknown",
        machineCategory: categoryName,
        isTempMachine: machineCatRows.some((r) => r.isTempMachine),
        operations,
        operation: operations.join(" / ") || "-",
        runsCount: machineCatRows.length,
        splitRunsCount: machineCatRows.filter((r) => r.isSplitRun).length,
        runNos,
        hasMergedDt: machineCatRows.some((r) => Boolean(r.isMergedDt)),
        stdOutput: mMetrics.totalStd,
        actualOutput: mMetrics.totalActual,
        rework: mMetrics.totalRework,
        goodOutput: mMetrics.goodOutput,
        overtimeMinutes: mMetrics.totalOvertimeMinutes,
        downtimeMinutes: mMetrics.downtimeMinutes,
        breakdownTotals: mMetrics.breakdownTotals,
        availabilityPct: mMetrics.availabilityPct,
        productivityPct: mMetrics.productivityPctDisplay,
        planAchievementPct: mMetrics.planAchievementPct,
        qualityPct: mMetrics.qualityPct,
        oeePct: mMetrics.oeePct,
        metrics: mMetrics,
        minSrNo,
      });
    }

    if (machines.length === 0) continue;

    // 3. Sort machines inside category by minSrNo ASC, line ASC, machineName ASC
    machines.sort((a, b) => {
      if (a.minSrNo !== b.minSrNo) return a.minSrNo - b.minSrNo;
      const lineCmp = a.line.localeCompare(b.line);
      if (lineCmp !== 0) return lineCmp;
      return a.machineName.localeCompare(b.machineName);
    });

    const catMetrics = calculateOeeMetrics(catRows);

    categoryGroups.push({
      categoryKey,
      categoryName,
      machinesCount: machines.length,
      runsCount: catMetrics.rowCount,
      splitRunsCount: catMetrics.splitRunsCount,
      stdOutput: catMetrics.totalStd,
      actualOutput: catMetrics.totalActual,
      rework: catMetrics.totalRework,
      goodOutput: catMetrics.goodOutput,
      overtimeMinutes: catMetrics.totalOvertimeMinutes,
      downtimeMinutes: catMetrics.downtimeMinutes,
      availabilityPct: catMetrics.availabilityPct,
      productivityPct: catMetrics.productivityPctDisplay,
      planAchievementPct: catMetrics.planAchievementPct,
      qualityPct: catMetrics.qualityPct,
      oeePct: catMetrics.oeePct,
      metrics: catMetrics,
      machines,
    });
  }

  // 4. Sort categoryGroups alphabetically ASC, putting Temp Machines and Uncategorized at the end
  categoryGroups.sort((a, b) => {
    const rankDiff =
      getCategorySortRank(a.categoryName) - getCategorySortRank(b.categoryName);
    if (rankDiff !== 0) return rankDiff;
    return a.categoryName.localeCompare(b.categoryName);
  });

  return categoryGroups;
}

export function buildProductCategoryGroups(
  productRows: EnrichedAnalyticsRow[],
  machines?: MachineMaster[]
): ProductCategoryGroup[] {
  return buildProductCategoryGroupsFromLookup(
    productRows,
    buildMachineCategoryLookup(machines)
  );
}

/**
 * Step 3A: Product-to-Line/Machine Traceability Matrix
 * Groups by Product (canonical itemName / itemId), returning overall OEE + Line & Machine Matrix Table.
 */
export function buildProductLineMachineMatrix(
  enrichedRows: EnrichedAnalyticsRow[],
  shiftItemTotals?: ShiftItemProductionRow[],
  machines?: MachineMaster[],
  qcInspections?: QcBatchInspection[],
  masterItems?: ItemMaster[],
  mtdItemTotals?: ShiftItemProductionRow[],
  mtdRangeLabel?: string,
  itemGroups?: ItemGroup[]
): ProductMatrixItem[] {
  const categoryLookup = buildMachineCategoryLookup(machines);
  const canonicalLookup = buildCanonicalItemLookup(
    masterItems,
    [...(shiftItemTotals || []), ...(mtdItemTotals || [])],
    itemGroups
  );

  // 1. Bucket shift_logs rows strictly by canonicalKey
  const productMap = new Map<
    string,
    {
      displayName: string;
      displayCode: string;
      itemGroupId: number | null;
      itemGroupName: string | null;
      rows: EnrichedAnalyticsRow[];
    }
  >();

  for (const r of enrichedRows) {
    const rawName = (r.itemName ?? "").trim();
    const rawId = (r.itemId ?? "").trim();
    if (rawName.length === 0 && rawId.length === 0) continue;
    const act = Number(r.actualOutput) || 0;
    const rew = Number(r.rework) || 0;
    if (act <= 0 && rew <= 0) continue;

    const resolved = resolveCanonicalItem(
      { itemId: rawId, itemName: rawName },
      canonicalLookup
    );
    if (!resolved) continue;

    const existing = productMap.get(resolved.canonicalKey);
    if (existing) {
      existing.rows.push(r);
      if (!existing.displayCode && resolved.displayCode) {
        existing.displayCode = resolved.displayCode;
      }
      if (existing.itemGroupId == null && resolved.itemGroupId != null) {
        existing.itemGroupId = resolved.itemGroupId;
        existing.itemGroupName = resolved.itemGroupName;
      }
    } else {
      productMap.set(resolved.canonicalKey, {
        displayName: resolved.displayName,
        displayCode: resolved.displayCode,
        itemGroupId: resolved.itemGroupId,
        itemGroupName: resolved.itemGroupName,
        rows: [r],
      });
    }
  }

  // 2. Pre-bucket selected-range shift_item_production by canonicalKey (zero duplicates)
  const prodByKey = new Map<
    string,
    {
      displayName: string;
      displayCode: string;
      itemGroupId: number | null;
      itemGroupName: string | null;
      rows: ShiftItemProductionRow[];
      preQcProduction: number;
      dailyPreQc: Record<string, number>;
      lines: Set<string>;
    }
  >();

  for (const p of shiftItemTotals || []) {
    const resolved = resolveCanonicalItem(
      {
        itemId: p.itemId,
        itemKey: p.itemKey,
        itemCode: p.itemCode,
        itemName: p.itemName,
      },
      canonicalLookup
    );
    if (!resolved) continue;

    const qty = Number(p.totalProduction) || 0;
    const lineName = (p.line || "Line 1").trim() || "Line 1";
    const existing = prodByKey.get(resolved.canonicalKey);
    if (existing) {
      existing.rows.push(p);
      existing.preQcProduction += qty;
      existing.lines.add(lineName);
      if (p.date) {
        existing.dailyPreQc[p.date] = (existing.dailyPreQc[p.date] || 0) + qty;
      }
      if (!existing.displayCode && resolved.displayCode) {
        existing.displayCode = resolved.displayCode;
      }
      if (existing.itemGroupId == null && resolved.itemGroupId != null) {
        existing.itemGroupId = resolved.itemGroupId;
        existing.itemGroupName = resolved.itemGroupName;
      }
    } else {
      const dailyPreQc: Record<string, number> = {};
      if (p.date) dailyPreQc[p.date] = qty;
      prodByKey.set(resolved.canonicalKey, {
        displayName: resolved.displayName,
        displayCode: resolved.displayCode,
        itemGroupId: resolved.itemGroupId,
        itemGroupName: resolved.itemGroupName,
        rows: [p],
        preQcProduction: qty,
        dailyPreQc,
        lines: new Set([lineName]),
      });
    }
  }

  // 3. Pre-bucket Month-To-Date production totals by canonicalKey
  const mtdByKey = new Map<string, number>();
  for (const m of mtdItemTotals || []) {
    const resolved = resolveCanonicalItem(
      {
        itemId: m.itemId,
        itemKey: m.itemKey,
        itemCode: m.itemCode,
        itemName: m.itemName,
      },
      canonicalLookup
    );
    if (!resolved) continue;
    const qty = Number(m.totalProduction) || 0;
    mtdByKey.set(
      resolved.canonicalKey,
      (mtdByKey.get(resolved.canonicalKey) || 0) + qty
    );
  }

  // 4. Pre-bucket QC inspections by canonicalKey
  const qcByKey = new Map<string, QcBatchInspection[]>();
  for (const insp of qcInspections || []) {
    const resolved = resolveCanonicalItem(
      {
        itemId: insp.itemId,
        itemKey: insp.itemKey,
        itemCode: insp.itemCode,
        itemName: insp.itemName,
      },
      canonicalLookup
    );
    if (!resolved) continue;
    const list = qcByKey.get(resolved.canonicalKey) || [];
    list.push(insp);
    qcByKey.set(resolved.canonicalKey, list);
  }

  const result: ProductMatrixItem[] = [];

  for (const [key, bucket] of productMap.entries()) {
    const { rows } = bucket;
    const overallMetrics = calculateOeeMetrics(rows);

    // Group by Line -> Machine -> Operation
    const subMap = new Map<string, EnrichedAnalyticsRow[]>();
    for (const r of rows) {
      const line = r.line || "Line 1";
      const mId = r.machineId || r.machineName || "Unknown";
      const op = (r.operation || "Default").trim();
      const subKey = `${line}__${mId}__${op.toLowerCase()}`;
      const subList = subMap.get(subKey) || [];
      subList.push(r);
      subMap.set(subKey, subList);
    }

    const matrix: ProductMatrixRow[] = [];
    for (const subRows of subMap.values()) {
      const std = subRows.reduce((acc, r) => acc + (Number(r.stdOutput) || 0), 0);
      const act = subRows.reduce((acc, r) => acc + (Number(r.actualOutput) || 0), 0);
      const rew = subRows.reduce((acc, r) => acc + (Number(r.rework) || 0), 0);
      const good = subRows.reduce((acc, r) => acc + (r.goodOutput || 0), 0);
      const bd = subRows.reduce((acc, r) => acc + (r.totalBreakdownMinutes || 0), 0);

      // Only show machines under a product's Product Traceability & Machine Matrix if they actually produced/ran that product
      if (act <= 0 && rew <= 0) continue;

      const s = subRows[0];
      const line = s.line || "Line 1";
      const machineId = s.machineId || "";
      const machineName = s.machineName || s.machineId || "Unknown";
      const operation = s.operation || "-";
      const isTemp = subRows.some((r) => r.isTempMachine);
      const splitCount = subRows.filter((r) => r.isSplitRun).length;
      const hasMergedDt = subRows.some((r) => Boolean(r.isMergedDt));
      const runNos = Array.from(new Set(subRows.map((r) => r.runNo || 1))).sort((a, b) => a - b);

      // Latest contextual date & shift
      const sortedByDate = [...subRows].sort((a, b) => (b.date || "").localeCompare(a.date || ""));
      const latest = sortedByDate[0];

      matrix.push({
        line,
        machineId,
        machineName,
        operation,
        isTempMachine: isTemp,
        splitRunsCount: splitCount,
        hasMergedDt,
        runNos,
        stdOutput: std,
        actualOutput: act,
        rework: rew,
        goodOutput: good,
        breakdownMinutes: Number(bd.toFixed(2)),
        metrics: calculateOeeMetrics(subRows),
        latestDate: latest?.date || "",
        latestShift: latest?.shift || "",
        latestLine: latest?.line || line,
      });
    }

    if (matrix.length === 0) continue;

    // Sort matrix by Line then Machine
    matrix.sort((a, b) => {
      const lineCmp = a.line.localeCompare(b.line);
      if (lineCmp !== 0) return lineCmp;
      return a.machineName.localeCompare(b.machineName);
    });

    const prodEntry = prodByKey.get(key);
    const lineSet = new Set(rows.map((r) => r.line || "Line 1"));
    if (prodEntry) {
      prodEntry.lines.forEach((l) => lineSet.add(l));
    }
    const lines = Array.from(lineSet).sort();

    const preQcProduction = prodEntry?.preQcProduction ?? 0;
    const hasLoggedProduction = Boolean(prodEntry && prodEntry.rows.length > 0);
    const dailyPreQc = prodEntry?.dailyPreQc ?? {};
    const productName = bucket.displayName || prodEntry?.displayName || key;
    const productCode = bucket.displayCode || prodEntry?.displayCode || "";
    const itemGroupId = bucket.itemGroupId ?? prodEntry?.itemGroupId ?? null;
    const itemGroupName = bucket.itemGroupName ?? prodEntry?.itemGroupName ?? null;

    const matchingInspections = qcByKey.get(key) || [];
    const qcMetrics = resolveProductQcMetrics(
      preQcProduction,
      hasLoggedProduction,
      matchingInspections
    );
    const operationGroups = buildProductOperationGroups(rows);
    const categoryGroups = buildProductCategoryGroupsFromLookup(
      rows,
      categoryLookup
    );
    const cumulativeMtdProd = mtdByKey.get(key) ?? 0;

    result.push({
      productKey: key,
      productName,
      productCode,
      itemGroupId,
      itemGroupName,
      metrics: overallMetrics,
      lines,
      matrix,
      operationGroups,
      categoryGroups,
      preQcProduction,
      finishedProduction: preQcProduction,
      cumulativeMtdProd,
      cumulativeMtdRangeLabel: mtdRangeLabel || "",
      dailyPreQcProduction: dailyPreQc,
      dailyFinishedProduction: dailyPreQc,
      qcMetrics,
    });
  }

  // Include ONLY items that genuinely have totalProduction > 0 in shift_item_production
  // and zero matching shift_logs rows anywhere in the filtered range
  const presentKeys = new Set(result.map((r) => r.productKey));
  for (const [k, prodEntry] of prodByKey.entries()) {
    if (presentKeys.has(k)) continue;
    if (prodEntry.preQcProduction <= 0) continue;

    const lines = Array.from(prodEntry.lines).sort();
    const matchingInspections = qcByKey.get(k) || [];
    const qcMetrics = resolveProductQcMetrics(
      prodEntry.preQcProduction,
      true,
      matchingInspections
    );
    const cumulativeMtdProd = mtdByKey.get(k) ?? 0;

    result.push({
      productKey: k,
      productName: prodEntry.displayName || k,
      productCode: prodEntry.displayCode || "",
      itemGroupId: prodEntry.itemGroupId ?? null,
      itemGroupName: prodEntry.itemGroupName ?? null,
      metrics: calculateOeeMetrics([]),
      lines,
      matrix: [],
      operationGroups: [],
      categoryGroups: [],
      preQcProduction: prodEntry.preQcProduction,
      finishedProduction: prodEntry.preQcProduction,
      cumulativeMtdProd,
      cumulativeMtdRangeLabel: mtdRangeLabel || "",
      dailyPreQcProduction: prodEntry.dailyPreQc,
      dailyFinishedProduction: prodEntry.dailyPreQc,
      qcMetrics,
    });
  }

  // Sort products by Actual Output descending, fallback to Finished Production
  result.sort((a, b) => {
    if (b.metrics.totalActual !== a.metrics.totalActual) {
      return b.metrics.totalActual - a.metrics.totalActual;
    }
    return b.finishedProduction - a.finishedProduction;
  });
  return result;
}

/**
 * Step 3B: Group By Line
 */
export function groupByLine(
  enrichedRows: EnrichedAnalyticsRow[],
  shiftItemTotals?: ShiftItemProductionRow[],
  qcInspections?: QcBatchInspection[]
): LineRollupItem[] {
  const lineMap = new Map<string, EnrichedAnalyticsRow[]>();

  for (const r of enrichedRows) {
    const line = r.line || "Line 1";
    const list = lineMap.get(line) || [];
    list.push(r);
    lineMap.set(line, list);
  }

  const result: LineRollupItem[] = [];

  for (const [line, rows] of lineMap.entries()) {
    const metrics = calculateOeeMetrics(rows);

    // Summarize items (only products actually produced or reworked)
    const itemMap = new Map<string, ItemSummary>();
    for (const r of rows) {
      const act = Number(r.actualOutput) || 0;
      const rew = Number(r.rework) || 0;
      if (act <= 0 && rew <= 0) continue;
      const rawName = (r.itemName ?? "").trim();
      const rawId = (r.itemId ?? "").trim();
      if (rawName.length === 0 && rawId.length === 0) continue;
      const name = rawName.length > 0 ? rawName : rawId;
      const id = rawId.length > 0 ? rawId : name;
      const key = `${id.toLowerCase()}__${name.toLowerCase()}`;
      const existing = itemMap.get(key) || {
        itemId: id,
        itemName: name,
        actualOutput: 0,
        stdOutput: 0,
        rework: 0,
        goodOutput: 0,
      };
      existing.actualOutput += act;
      existing.stdOutput += Number(r.stdOutput) || 0;
      existing.rework += rew;
      existing.goodOutput += Number(r.goodOutput) || 0;
      itemMap.set(key, existing);
    }

    const itemsProduced = Array.from(itemMap.values()).sort(
      (a, b) => b.actualOutput - a.actualOutput
    );

    const machines = new Set(rows.map((r) => r.machineId || r.machineName));
    const tempMachines = new Set(
      rows.filter((r) => r.isTempMachine).map((r) => r.machineId || r.machineName)
    );
    const permMachinesCount = machines.size - tempMachines.size;

    const linePreQc = (shiftItemTotals || [])
      .filter((r) => (r.line || "Line 1").toLowerCase() === line.toLowerCase())
      .reduce((sum, r) => sum + (Number(r.totalProduction) || 0), 0);
    const lineHasLogged = (shiftItemTotals || []).some(
      (r) => (r.line || "Line 1").toLowerCase() === line.toLowerCase()
    );
    const lineInspections = (qcInspections || []).filter(
      (i) => (i.line || "Line 1").trim().toLowerCase() === line.trim().toLowerCase()
    );
    const qcMetrics = resolveProductQcMetrics(linePreQc, lineHasLogged, lineInspections);

    result.push({
      line,
      metrics,
      itemsProduced,
      machineCount: machines.size,
      permMachineCount: Math.max(0, permMachinesCount),
      tempMachineCount: tempMachines.size,
      preQcProduction: linePreQc,
      finishedProduction: linePreQc,
      qcMetrics,
    });
  }

  result.sort((a, b) => a.line.localeCompare(b.line));
  return result;
}

/**
 * Step 3C: Group By Shift
 */
export function groupByShift(
  enrichedRows: EnrichedAnalyticsRow[],
  shiftItemTotals?: ShiftItemProductionRow[],
  qcInspections?: QcBatchInspection[],
  masterItems?: ItemMaster[]
): ShiftRollupItem[] {
  const canonicalLookup = buildCanonicalItemLookup(masterItems, shiftItemTotals);

  const shiftMap = new Map<string, { label: string; rows: EnrichedAnalyticsRow[] }>();

  for (const r of enrichedRows) {
    const rawShift = (r.shift || "Shift A").trim() || "Shift A";
    const sKey = extractAnalyticsShiftCode(rawShift) || rawShift.toLowerCase();
    const existing = shiftMap.get(sKey) || { label: rawShift, rows: [] };
    if (rawShift.length > existing.label.length) existing.label = rawShift;
    existing.rows.push(r);
    shiftMap.set(sKey, existing);
  }

  // Union shifts that only have shiftItemTotals logged
  if (shiftItemTotals && shiftItemTotals.length > 0) {
    for (const p of shiftItemTotals) {
      const rawShift = (p.shift || "Shift A").trim() || "Shift A";
      const sKey = extractAnalyticsShiftCode(rawShift) || rawShift.toLowerCase();
      if (!shiftMap.has(sKey)) {
        shiftMap.set(sKey, { label: rawShift, rows: [] });
      }
    }
  }

  const buildCanonicalShiftItems = (
    logRows: EnrichedAnalyticsRow[],
    prodRows: ShiftItemProductionRow[]
  ): { items: ShiftProducedItemSummary[]; preQcItemCount: number } => {
    const acc = new Map<string, ShiftProducedItemSummary>();

    for (const p of prodRows) {
      const qty = Math.max(0, Number(p.totalProduction) || 0);
      const resolved = resolveCanonicalItem(
        {
          itemId: p.itemId,
          itemKey: p.itemKey,
          itemCode: p.itemCode,
          itemName: p.itemName,
        },
        canonicalLookup
      );
      const key =
        resolved?.canonicalKey ||
        (p.itemKey || p.itemName || p.itemCode || "").trim().toUpperCase();
      if (!key) continue;
      if (qty <= 0) continue;

      const existing = acc.get(key) || {
        canonicalKey: key,
        itemName: resolved?.displayName || (p.itemName || p.itemCode || key).trim(),
        itemCode: resolved?.displayCode || sanitizeDisplayItemCode(p.itemCode, p.itemId),
        preQcProd: 0,
        machineOps: 0,
      };
      existing.preQcProd += qty;
      acc.set(key, existing);
    }

    for (const r of logRows) {
      const act = Math.max(0, Number(r.actualOutput) || 0);
      const rew = Math.max(0, Number(r.rework) || 0);
      if (act <= 0 && rew <= 0) continue;
      const resolved = resolveCanonicalItem(
        { itemId: r.itemId, itemName: r.itemName },
        canonicalLookup
      );
      if (!resolved) continue;

      const existing = acc.get(resolved.canonicalKey) || {
        canonicalKey: resolved.canonicalKey,
        itemName: resolved.displayName,
        itemCode: resolved.displayCode,
        preQcProd: 0,
        machineOps: 0,
      };
      existing.machineOps += act;
      acc.set(resolved.canonicalKey, existing);
    }

    const items = Array.from(acc.values()).sort((a, b) => {
      if (b.preQcProd !== a.preQcProd) return b.preQcProd - a.preQcProd;
      if (b.machineOps !== a.machineOps) return b.machineOps - a.machineOps;
      return a.itemName.localeCompare(b.itemName);
    });

    const preQcItemCount = items.filter((it) => it.preQcProd > 0).length;
    return { items, preQcItemCount };
  };

  const result: ShiftRollupItem[] = [];

  for (const [shiftCode, { label: shift, rows }] of shiftMap.entries()) {
    const metrics = calculateOeeMetrics(rows);

    const itemMap = new Map<string, ItemSummary>();
    for (const r of rows) {
      const act = Number(r.actualOutput) || 0;
      const rew = Number(r.rework) || 0;
      if (act <= 0 && rew <= 0) continue;
      const rawName = (r.itemName ?? "").trim();
      const rawId = (r.itemId ?? "").trim();
      if (rawName.length === 0 && rawId.length === 0) continue;
      const name = rawName.length > 0 ? rawName : rawId;
      const id = rawId.length > 0 ? rawId : name;
      const key = `${id.toLowerCase()}__${name.toLowerCase()}`;
      const existing = itemMap.get(key) || {
        itemId: id,
        itemName: name,
        actualOutput: 0,
        stdOutput: 0,
        rework: 0,
        goodOutput: 0,
      };
      existing.actualOutput += act;
      existing.stdOutput += Number(r.stdOutput) || 0;
      existing.rework += rew;
      existing.goodOutput += Number(r.goodOutput) || 0;
      itemMap.set(key, existing);
    }

    const topItems = Array.from(itemMap.values()).sort((a, b) => b.actualOutput - a.actualOutput);
    const machines = new Set(rows.map((r) => r.machineId || r.machineName));

    const shiftProdRows = (shiftItemTotals || []).filter(
      (r) => extractAnalyticsShiftCode(r.shift || "Shift A") === shiftCode
    );
    const { items: producedItems, preQcItemCount } = buildCanonicalShiftItems(
      rows,
      shiftProdRows
    );
    const shiftPreQc = shiftProdRows.reduce((sum, r) => sum + (Number(r.totalProduction) || 0), 0);
    const shiftHasLogged = shiftProdRows.length > 0;
    const shiftInspections = (qcInspections || []).filter(
      (i) => extractAnalyticsShiftCode(i.shift) === shiftCode
    );
    const qcMetrics = resolveProductQcMetrics(shiftPreQc, shiftHasLogged, shiftInspections);

    // Union (date, line) pairs from both enrichedRows and shiftProdRows
    const dateLineMap = new Map<
      string,
      {
        date: string;
        line: string;
        logRows: EnrichedAnalyticsRow[];
        prodRows: ShiftItemProductionRow[];
      }
    >();

    for (const r of rows) {
      const dateStr = r.date || "";
      if (!dateStr) continue;
      const lineStr = r.line || "Line 1";
      const dlKey = `${dateStr}__${lineStr.toLowerCase()}`;
      let entry = dateLineMap.get(dlKey);
      if (!entry) {
        entry = { date: dateStr, line: lineStr, logRows: [], prodRows: [] };
        dateLineMap.set(dlKey, entry);
      }
      entry.logRows.push(r);
    }

    for (const p of shiftProdRows) {
      const dateStr = p.date || "";
      if (!dateStr) continue;
      const lineStr = p.line || "Line 1";
      const dlKey = `${dateStr}__${lineStr.toLowerCase()}`;
      let entry = dateLineMap.get(dlKey);
      if (!entry) {
        entry = { date: dateStr, line: lineStr, logRows: [], prodRows: [] };
        dateLineMap.set(dlKey, entry);
      }
      entry.prodRows.push(p);
    }

    const dailyEntries: ShiftDayLineEntry[] = Array.from(dateLineMap.values()).map((entry) => {
      const dlPreQc = entry.prodRows.reduce((sum, p) => sum + (Number(p.totalProduction) || 0), 0);
      const dlInspections = shiftInspections.filter(
        (i) =>
          i.logDate === entry.date &&
          (i.line || "Line 1").trim().toLowerCase() === entry.line.trim().toLowerCase()
      );
      const dlQc = resolveProductQcMetrics(dlPreQc, entry.prodRows.length > 0, dlInspections);
      const dlMetrics = calculateOeeMetrics(entry.logRows);
      const dlMachines = new Set(
        entry.logRows.map((r) => r.machineId || r.machineName).filter(Boolean)
      );
      const { items: dlItems } = buildCanonicalShiftItems(entry.logRows, entry.prodRows);

      return {
        date: entry.date,
        shift,
        line: entry.line,
        machinesCount: dlMachines.size,
        qc: dlQc,
        items: dlItems,
        machineOpsActual: dlMetrics.totalActual,
        machineOpsStd: dlMetrics.totalStd,
        rework: dlMetrics.totalRework,
        downtimeMinutes: dlMetrics.downtimeMinutes,
        planAchievementPct: dlMetrics.planAchievementPct,
        availabilityPct: dlMetrics.availabilityPct,
        productivityPct: dlMetrics.productivityPctDisplay,
        qualityPct: dlMetrics.qualityPct,
        oeePct: dlMetrics.oeePct,
        metrics: dlMetrics,
      };
    });

    dailyEntries.sort((a, b) => {
      const dCmp = b.date.localeCompare(a.date);
      if (dCmp !== 0) return dCmp;
      return a.line.localeCompare(b.line);
    });

    result.push({
      shift,
      metrics,
      topItems,
      preQcItemCount,
      producedItems,
      machineCount: machines.size,
      preQcProduction: shiftPreQc,
      finishedProduction: shiftPreQc,
      qcMetrics,
      dailyEntries,
    });
  }

  result.sort((a, b) => compareShiftsCanonically(a.shift, b.shift));
  return result;
}

/**
 * Helper to get ISO Week info (e.g. "2026-W47", label: "W47 (16 Nov – 22 Nov 2026)")
 */
export function getIsoWeekInfo(dateStr: string): {
  weekKey: string;
  label: string;
  weekNumber: number;
  year: number;
} {
  const d = new Date(dateStr + "T00:00:00Z");
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0, Sunday = 6
  d.setUTCDate(d.getUTCDate() - day + 3);
  const firstThursday = d.getTime();
  d.setUTCMonth(0, 1);
  if (d.getUTCDay() !== 4) {
    d.setUTCMonth(0, 1 + ((4 - d.getUTCDay() + 7) % 7));
  }
  const weekNumber = 1 + Math.ceil((firstThursday - d.getTime()) / 604800000);
  const targetYear = new Date(firstThursday).getUTCFullYear();

  const srcDate = new Date(dateStr + "T00:00:00Z");
  const dayOffset = (srcDate.getUTCDay() + 6) % 7;
  const monday = new Date(srcDate);
  monday.setUTCDate(srcDate.getUTCDate() - dayOffset);
  const sunday = new Date(monday);
  sunday.setUTCDate(monday.getUTCDate() + 6);

  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const monStr = `${monday.getUTCDate()} ${months[monday.getUTCMonth()]}`;
  const sunStr = `${sunday.getUTCDate()} ${months[sunday.getUTCMonth()]}`;
  const weekKey = `${targetYear}-W${String(weekNumber).padStart(2, "0")}`;
  const label = `W${weekNumber} (${monStr} – ${sunStr})`;

  return { weekKey, label, weekNumber, year: targetYear };
}

function getShiftShortLabel(shift: string): string {
  const s = (shift || "").trim();
  if (/^shift\s*a\b/i.test(s)) return "Shift A";
  if (/^shift\s*b\b/i.test(s)) return "Shift B";
  if (/^shift\s*c\b/i.test(s)) return "Shift C";
  const parenIdx = s.indexOf("(");
  if (parenIdx > 0) return s.slice(0, parenIdx).trim();
  return s || "Unknown";
}

function getShiftSortRank(shift: string): number {
  const s = (shift || "").trim();
  if (/^shift\s*a\b/i.test(s)) return 1;
  if (/^shift\s*b\b/i.test(s)) return 2;
  if (/^shift\s*c\b/i.test(s)) return 3;
  return 4;
}

function compareShiftsCanonically(a: string, b: string): number {
  const rA = getShiftSortRank(a);
  const rB = getShiftSortRank(b);
  if (rA !== rB) return rA - rB;
  return a.localeCompare(b);
}

function buildCanonicalItemResolver(
  masterItems?: ItemMaster[],
  shiftItemTotals?: ShiftItemProductionRow[]
): (r: EnrichedAnalyticsRow) => { key: string; code: string; name: string } | null {
  const lookup = buildCanonicalItemLookup(masterItems, shiftItemTotals);
  return (r: EnrichedAnalyticsRow) => {
    const resolved = resolveCanonicalItem(
      { itemId: r.itemId, itemName: r.itemName },
      lookup
    );
    if (!resolved) return null;
    return {
      key: resolved.canonicalKey,
      code: resolved.displayCode,
      name: resolved.displayName,
    };
  };
}
export function groupByPeriod(
  enrichedRows: EnrichedAnalyticsRow[],
  granularity: "day" | "week",
  shiftItemTotals?: ShiftItemProductionRow[],
  masterItems?: ItemMaster[],
  qcInspections?: QcBatchInspection[],
  incharges?: ShiftLineInchargeRecord[]
): PeriodRollupItem[] {
  const periodMap = new Map<string, { label: string; rows: EnrichedAnalyticsRow[] }>();

  for (const r of enrichedRows) {
    const dateStr = r.date || "";
    if (!dateStr) continue;

    let periodKey: string;
    let periodLabel: string;

    if (granularity === "day") {
      periodKey = dateStr;
      periodLabel = formatDisplayDate(dateStr);
    } else {
      const weekInfo = getIsoWeekInfo(dateStr);
      periodKey = weekInfo.weekKey;
      periodLabel = weekInfo.label;
    }

    const existing = periodMap.get(periodKey) || { label: periodLabel, rows: [] };
    existing.rows.push(r);
    periodMap.set(periodKey, existing);
  }

  // Also include any period keys present in shiftItemTotals
  if (shiftItemTotals && shiftItemTotals.length > 0) {
    for (const p of shiftItemTotals) {
      const dateStr = p.date || "";
      if (!dateStr) continue;
      let pKey: string;
      let pLabel: string;
      if (granularity === "day") {
        pKey = dateStr;
        pLabel = formatDisplayDate(dateStr);
      } else {
        const weekInfo = getIsoWeekInfo(dateStr);
        pKey = weekInfo.weekKey;
        pLabel = weekInfo.label;
      }
      if (!periodMap.has(pKey)) {
        periodMap.set(pKey, { label: pLabel, rows: [] });
      }
    }
  }

  // Build canonical item lookup ONCE so shift_logs, shift_item_production, and qc_batch_inspections merge cleanly
  const canonicalLookup =
    granularity === "day"
      ? buildCanonicalItemLookup(masterItems, shiftItemTotals)
      : null;

  const result: PeriodRollupItem[] = [];

  for (const [periodKey, { label, rows }] of periodMap.entries()) {
    const metrics = calculateOeeMetrics(rows);

    const itemMap = new Map<string, ItemSummary>();
    for (const r of rows) {
      const act = Number(r.actualOutput) || 0;
      const rew = Number(r.rework) || 0;
      if (act <= 0 && rew <= 0) continue;
      const rawName = (r.itemName ?? "").trim();
      const rawId = (r.itemId ?? "").trim();
      if (rawName.length === 0 && rawId.length === 0) continue;
      const name = rawName.length > 0 ? rawName : rawId;
      const id = rawId.length > 0 ? rawId : name;
      const key = `${id.toLowerCase()}__${name.toLowerCase()}`;
      const existing = itemMap.get(key) || {
        itemId: id,
        itemName: name,
        actualOutput: 0,
        stdOutput: 0,
        rework: 0,
        goodOutput: 0,
      };
      existing.actualOutput += act;
      existing.stdOutput += Number(r.stdOutput) || 0;
      existing.rework += rew;
      existing.goodOutput += Number(r.goodOutput) || 0;
      itemMap.set(key, existing);
    }

    const itemsProduced = Array.from(itemMap.values()).sort((a, b) => b.actualOutput - a.actualOutput);
    const activeDates = Array.from(new Set(rows.map((r) => r.date).filter(Boolean) as string[])).sort();
    const activeShifts = Array.from(new Set(rows.map((r) => r.shift).filter(Boolean) as string[])).sort();
    const activeLines = Array.from(new Set(rows.map((r) => r.line).filter(Boolean) as string[])).sort();

    const matchingProdRows = (shiftItemTotals || []).filter((r) => {
      if (!r.date) return false;
      if (granularity === "day") return r.date === periodKey;
      return getIsoWeekInfo(r.date).weekKey === periodKey;
    });

    const periodPreQc = matchingProdRows.reduce((sum, r) => sum + (Number(r.totalProduction) || 0), 0);
    const periodHasLogged = matchingProdRows.length > 0;
    const matchingPeriodInspections = (qcInspections || []).filter((i) => {
      if (!i.logDate) return false;
      if ((i.status || "").trim().toLowerCase() !== "completed") return false;
      if (granularity === "day") return i.logDate === periodKey;
      return getIsoWeekInfo(i.logDate).weekKey === periodKey;
    });
    const qcMetrics = resolveProductQcMetrics(
      periodPreQc,
      periodHasLogged,
      matchingPeriodInspections
    );

    // Unified Day -> Shift -> Item -> Machines hierarchy (for granularity === "day")
    const shifts: PeriodShiftGroup[] = [];

    if (granularity === "day" && canonicalLookup) {
      const NO_ITEM_KEY = "__NO_ITEM__";

      interface ShiftItemAcc {
        canonicalKey: string;
        itemName: string;
        itemCode: string;
        isNoItemRow: boolean;
        linesSet: Set<string>;
        preQcProd: number;
        qcInspectedQty: number;
        qcPassedQty: number;
        qcReworkQty: number;
        qcRejectedQty: number;
        logRows: EnrichedAnalyticsRow[];
      }

      interface ShiftAcc {
        shiftCode: string;
        shiftLabel: string;
        inchargesSet: Set<string>;
        linesSet: Set<string>;
        logRows: EnrichedAnalyticsRow[];
        totalPreQcProd: number;
        items: Map<string, ShiftItemAcc>;
      }

      const shiftAccMap = new Map<string, ShiftAcc>();

      const getOrCreateShiftAcc = (rawShift?: string | null): ShiftAcc => {
        const displayShift = (rawShift || "").trim() || "Unknown Shift";
        const code = extractAnalyticsShiftCode(displayShift) || displayShift.toLowerCase();
        let acc = shiftAccMap.get(code);
        if (!acc) {
          acc = {
            shiftCode: code,
            shiftLabel: displayShift,
            inchargesSet: new Set<string>(),
            linesSet: new Set<string>(),
            logRows: [],
            totalPreQcProd: 0,
            items: new Map<string, ShiftItemAcc>(),
          };
          shiftAccMap.set(code, acc);
        } else if (displayShift.length > acc.shiftLabel.length) {
          acc.shiftLabel = displayShift;
        }
        return acc;
      };

      const getOrCreateItemAcc = (
        shiftAcc: ShiftAcc,
        canonicalKey: string,
        itemName: string,
        itemCode: string,
        isNoItemRow: boolean
      ): ShiftItemAcc => {
        let itemAcc = shiftAcc.items.get(canonicalKey);
        if (!itemAcc) {
          itemAcc = {
            canonicalKey,
            itemName,
            itemCode,
            isNoItemRow,
            linesSet: new Set<string>(),
            preQcProd: 0,
            qcInspectedQty: 0,
            qcPassedQty: 0,
            qcReworkQty: 0,
            qcRejectedQty: 0,
            logRows: [],
          };
          shiftAcc.items.set(canonicalKey, itemAcc);
        } else {
          if (!itemAcc.itemCode && itemCode) itemAcc.itemCode = itemCode;
          if ((!itemAcc.itemName || itemAcc.itemName === itemAcc.canonicalKey) && itemName) {
            itemAcc.itemName = itemName;
          }
        }
        return itemAcc;
      };

      // Source A: shift_logs
      for (const r of rows) {
        const shiftAcc = getOrCreateShiftAcc(r.shift);
        shiftAcc.logRows.push(r);
        if (r.line) shiftAcc.linesSet.add(r.line.trim());
        if (r.inchargeName && r.inchargeName.trim()) {
          shiftAcc.inchargesSet.add(r.inchargeName.trim());
        }

        const resolved = resolveCanonicalItem(
          { itemId: r.itemId, itemName: r.itemName },
          canonicalLookup
        );
        const isNoItem = !resolved;
        const itemAcc = getOrCreateItemAcc(
          shiftAcc,
          resolved ? resolved.canonicalKey : NO_ITEM_KEY,
          resolved ? resolved.displayName : "No Item / Full Downtime",
          resolved ? resolved.displayCode : "",
          isNoItem
        );
        if (r.line) itemAcc.linesSet.add(r.line.trim());
        itemAcc.logRows.push(r);
      }

      // Source B: shift_item_production
      for (const p of matchingProdRows) {
        const shiftAcc = getOrCreateShiftAcc(p.shift);
        const qty = Math.max(0, Number(p.totalProduction) || 0);
        shiftAcc.totalPreQcProd += qty;
        if (p.line) shiftAcc.linesSet.add(p.line.trim());

        const resolved = resolveCanonicalItem(
          {
            itemId: p.itemId,
            itemKey: p.itemKey,
            itemCode: p.itemCode,
            itemName: p.itemName,
          },
          canonicalLookup
        );
        const canonicalKey =
          resolved?.canonicalKey ||
          (p.itemKey || p.itemName || p.itemCode || "").trim().toUpperCase();
        if (!canonicalKey) continue;

        const itemAcc = getOrCreateItemAcc(
          shiftAcc,
          canonicalKey,
          resolved?.displayName || (p.itemName || p.itemCode || canonicalKey).trim(),
          resolved?.displayCode || sanitizeDisplayItemCode(p.itemCode, p.itemId),
          false
        );
        if (p.line) itemAcc.linesSet.add(p.line.trim());
        itemAcc.preQcProd += qty;
      }

      // Source C: completed qc_batch_inspections
      for (const q of matchingPeriodInspections) {
        if ((Number(q.inspectedQty) || 0) <= 0) continue;
        const shiftAcc = getOrCreateShiftAcc(q.shift);
        if (q.line) shiftAcc.linesSet.add(q.line.trim());

        const resolved = resolveCanonicalItem(
          {
            itemId: q.itemId,
            itemKey: q.itemKey,
            itemCode: q.itemCode,
            itemName: q.itemName,
          },
          canonicalLookup
        );
        const canonicalKey =
          resolved?.canonicalKey ||
          (q.itemKey || q.itemName || q.itemCode || "").trim().toUpperCase();
        if (!canonicalKey) continue;

        const itemAcc = getOrCreateItemAcc(
          shiftAcc,
          canonicalKey,
          resolved?.displayName || (q.itemName || q.itemCode || canonicalKey).trim(),
          resolved?.displayCode || sanitizeDisplayItemCode(q.itemCode, q.itemId),
          false
        );
        if (q.line) itemAcc.linesSet.add(q.line.trim());
        itemAcc.qcInspectedQty += Math.max(0, Number(q.inspectedQty) || 0);
        itemAcc.qcPassedQty += Math.max(0, Number(q.passedQty) || 0);
        itemAcc.qcReworkQty += Math.max(0, Number(q.reworkQty) || 0);
        itemAcc.qcRejectedQty += Math.max(0, Number(q.scrapQty) || 0);
      }

      // Attach any recorded shift_line_incharges for this date + shift
      if (incharges && incharges.length > 0) {
        for (const rec of incharges) {
          if (rec.logDate !== periodKey) continue;
          const name = (rec.inchargeName || "").trim();
          if (!name) continue;
          const recShiftCode = extractAnalyticsShiftCode(rec.shift);
          const shiftAcc = shiftAccMap.get(recShiftCode);
          if (!shiftAcc) continue;
          const recLine = (rec.line || "").trim();
          if (shiftAcc.linesSet.size === 0 || !recLine || shiftAcc.linesSet.has(recLine)) {
            shiftAcc.inchargesSet.add(name);
          }
        }
      }

      const orderedShiftAccs = Array.from(shiftAccMap.values()).sort((a, b) =>
        compareShiftsCanonically(a.shiftLabel, b.shiftLabel)
      );

      for (const shiftAcc of orderedShiftAccs) {
        const shiftMetrics = calculateOeeMetrics(shiftAcc.logRows);

        const shiftItems: PeriodShiftItemRow[] = Array.from(shiftAcc.items.values()).map(
          (itemAcc) => {
            const itemMetrics = calculateOeeMetrics(itemAcc.logRows);
            const hasCompletedQc = itemAcc.qcInspectedQty > 0;
            const qcPassPct = hasCompletedQc
              ? round2((itemAcc.qcPassedQty / itemAcc.qcInspectedQty) * 100)
              : null;

            const uniqueMachines = new Set<string>();
            let splitRuns = 0;

            const machines: PeriodShiftMachineRow[] = itemAcc.logRows.map((r, rIdx) => {
              const mId = (r.machineId || r.machineName || `machine_${rIdx}`).trim();
              uniqueMachines.add(mId);
              if (r.isSplitRun) splitRuns++;
              const rowMetrics = calculateOeeMetrics([r]);
              return {
                rowKey: r.id || `${mId}_${r.runNo || 1}_${rIdx}`,
                machineId: r.machineId || "",
                machineName: r.machineName || mId,
                line: r.line || "",
                operation: (r.operation || "").trim() || "—",
                operatorName: (r.operatorName || "").trim() || "—",
                isTempMachine: Boolean(r.isTempMachine),
                runNo: Number(r.runNo) || 1,
                isSplitRun: Boolean(r.isSplitRun),
                hasMergedDt: Boolean(r.isMergedDt),
                targetOutput: rowMetrics.totalStd,
                actualOutput: rowMetrics.totalActual,
                goodOutput: rowMetrics.goodOutput,
                totalDowntimeMin: rowMetrics.downtimeMinutes,
                totalShiftMin: rowMetrics.plannedMinutes,
                dtBreakdown: rowMetrics.breakdownTotals,
                availabilityPct: rowMetrics.availabilityPct,
                productivityPct: rowMetrics.productivityPctDisplay,
                qualityPct: rowMetrics.qualityPct,
                oeePct: rowMetrics.oeePct,
              };
            });

            machines.sort((a, b) => {
              const lCmp = a.line.localeCompare(b.line);
              if (lCmp !== 0) return lCmp;
              const mCmp = a.machineName.localeCompare(b.machineName);
              if (mCmp !== 0) return mCmp;
              return a.runNo - b.runNo;
            });

            return {
              canonicalKey: itemAcc.canonicalKey,
              itemName: itemAcc.itemName,
              itemCode: itemAcc.itemCode,
              lines: Array.from(itemAcc.linesSet).sort((a, b) => a.localeCompare(b)),
              preQcProd: itemAcc.preQcProd,
              qcStatus: hasCompletedQc ? "completed" : "pending",
              qcInspectedQty: itemAcc.qcInspectedQty,
              qcPassedQty: itemAcc.qcPassedQty,
              qcReworkQty: itemAcc.qcReworkQty,
              qcRejectedQty: itemAcc.qcRejectedQty,
              qcPassPct,
              machineCount: uniqueMachines.size,
              splitRuns,
              targetOutput: itemMetrics.totalStd,
              actualOutput: itemMetrics.totalActual,
              goodOutput: itemMetrics.goodOutput,
              totalDowntimeMin: itemMetrics.downtimeMinutes,
              totalShiftMin: itemMetrics.plannedMinutes,
              dtBreakdown: itemMetrics.breakdownTotals,
              availabilityPct: itemMetrics.availabilityPct,
              productivityPct: itemMetrics.productivityPctDisplay,
              qualityPct: itemMetrics.qualityPct,
              oeePct: itemMetrics.oeePct,
              machines,
              isNoItemRow: itemAcc.isNoItemRow,
            };
          }
        );

        // Sort: regular items first (Pre-QC DESC, Machine Ops DESC, DT DESC, Name ASC), No Item / Full Downtime always bottom
        shiftItems.sort((a, b) => {
          const aNo = a.isNoItemRow ? 1 : 0;
          const bNo = b.isNoItemRow ? 1 : 0;
          if (aNo !== bNo) return aNo - bNo;
          if (b.preQcProd !== a.preQcProd) return b.preQcProd - a.preQcProd;
          if (b.actualOutput !== a.actualOutput) return b.actualOutput - a.actualOutput;
          if (b.totalDowntimeMin !== a.totalDowntimeMin) {
            return b.totalDowntimeMin - a.totalDowntimeMin;
          }
          return a.itemName.localeCompare(b.itemName);
        });

        const shiftQcInspected = shiftItems.reduce((s, it) => s + it.qcInspectedQty, 0);
        const shiftQcPassed = shiftItems.reduce((s, it) => s + it.qcPassedQty, 0);
        const shiftQcRework = shiftItems.reduce((s, it) => s + it.qcReworkQty, 0);
        const shiftQcRejected = shiftItems.reduce((s, it) => s + it.qcRejectedQty, 0);
        const shiftQcPassPct =
          shiftQcInspected > 0
            ? round2((shiftQcPassed / shiftQcInspected) * 100)
            : null;
        const prodItems = shiftItems.filter((it) => !it.isNoItemRow && it.preQcProd > 0);
        const completedProdItems = prodItems.filter((it) => it.qcStatus === "completed");
        const shiftQcStatus: "completed" | "partial" | "pending" =
          shiftQcInspected === 0
            ? "pending"
            : prodItems.length > 0 && completedProdItems.length < prodItems.length
            ? "partial"
            : "completed";

        shifts.push({
          shift: shiftAcc.shiftLabel,
          shiftShortLabel: getShiftShortLabel(shiftAcc.shiftLabel),
          incharges: Array.from(shiftAcc.inchargesSet).sort((a, b) => a.localeCompare(b)),
          totalPreQcProd: shiftAcc.totalPreQcProd,
          qcPassedQty: shiftQcPassed,
          qcInspectedQty: shiftQcInspected,
          qcReworkQty: shiftQcRework,
          qcRejectedQty: shiftQcRejected,
          qcStatus: shiftQcStatus,
          qcPassPct: shiftQcPassPct,
          targetOutput: shiftMetrics.totalStd,
          actualOutput: shiftMetrics.totalActual,
          goodOutput: shiftMetrics.goodOutput,
          totalDowntimeMin: shiftMetrics.downtimeMinutes,
          totalShiftMin: shiftMetrics.plannedMinutes,
          dtBreakdown: shiftMetrics.breakdownTotals,
          availabilityPct: shiftMetrics.availabilityPct,
          productivityPct: shiftMetrics.productivityPctDisplay,
          qualityPct: shiftMetrics.qualityPct,
          oeePct: shiftMetrics.oeePct,
          items: shiftItems,
        });
      }
    }

    result.push({
      periodKey,
      periodLabel: label,
      metrics,
      itemsProduced,
      activeDates,
      activeShifts,
      activeLines,
      preQcProduction: periodPreQc,
      finishedProduction: periodPreQc,
      qcMetrics,
      shifts,
    });
  }

  // Sort descending by periodKey (newest first)
  result.sort((a, b) => b.periodKey.localeCompare(a.periodKey));
  return result;
}

export function sumBreakdownCategories(
  rows: EnrichedAnalyticsRow[]
): BreakdownCategoryTotals {
  let bdNoDisc = 0;
  let bdChange = 0;
  let bdToolFixing = 0;
  let bdPower = 0;
  let bdOperator = 0;
  let bdMachine = 0;
  let bdFixProg = 0;
  let bdRework = 0;
  let bdMisc = 0;
  let totalBdMinutes = 0;
  let totalWorkingMinutes = 0;

  for (const r of rows) {
    totalWorkingMinutes += Number(r.allocatedPlannedMinutes) || 0;
    totalBdMinutes += Number(r.totalBreakdownMinutes) || 0;
    const b = r.breakdown;
    if (b) {
      bdNoDisc += Number(b.noDisc) || 0;
      bdChange += Number(b.change) || 0;
      bdToolFixing += Number(b.toolFixing) || 0;
      bdPower += Number(b.power) || 0;
      bdOperator += Number(b.operator) || 0;
      bdMachine += Number(b.machineBreakdown) || 0;
      bdFixProg += Number(b.fixProgSettings) || 0;
      bdRework += Number(b.rework) || 0;
      bdMisc += Number(b.miscellaneous) || 0;
    }
  }

  bdNoDisc = round2(bdNoDisc);
  bdChange = round2(bdChange);
  bdToolFixing = round2(bdToolFixing);
  bdPower = round2(bdPower);
  bdOperator = round2(bdOperator);
  bdMachine = round2(bdMachine);
  bdFixProg = round2(bdFixProg);
  bdRework = round2(bdRework);
  bdMisc = round2(bdMisc);
  totalBdMinutes = round2(totalBdMinutes);
  totalWorkingMinutes = round2(totalWorkingMinutes);

  const bdPct =
    totalWorkingMinutes > 0
      ? round2((totalBdMinutes / totalWorkingMinutes) * 100)
      : 0;

  const categories: Array<[string, number]> = [
    ["NO/DISC", bdNoDisc],
    ["TOOL CHANGE", bdChange],
    ["TOOL FIXING", bdToolFixing],
    ["POWER", bdPower],
    ["OPERATOR", bdOperator],
    ["BREAK DOWN", bdMachine],
    ["FIX/PROG", bdFixProg],
    ["REWORK", bdRework],
    ["MISC.", bdMisc],
  ];

  let topBdCategory: string | null = null;
  let topBdMinutes = 0;
  for (const [label, mins] of categories) {
    if (mins > topBdMinutes) {
      topBdMinutes = mins;
      topBdCategory = label;
    }
  }

  return {
    bdNoDisc,
    bdChange,
    bdToolFixing,
    bdPower,
    bdOperator,
    bdMachine,
    bdFixProg,
    bdRework,
    bdMisc,
    totalBdMinutes,
    totalWorkingMinutes,
    bdPct,
    topBdCategory,
    topBdMinutes,
  };
}

export function calculateMachineProductivity(
  rows: EnrichedAnalyticsRow[]
): MachineProductivityMetrics {
  const m = calculateOeeMetrics(rows);
  return {
    productivityPct: m.productivityPctDisplay,
    netAvailableMinutes: m.netAvailableMinutes,
    excludedDtMinutes: m.excludedDtMinutes,
    productiveMinutes: m.productiveMinutes,
    effectiveTargetPcs: m.effectiveTargetPcs,
  };
}

function buildMachineRollupItem(mId: string, rows: EnrichedAnalyticsRow[]): MachineRollupItem {
  const s = rows[0];
  const machineName = s.machineName || s.machineId || mId;
  const line = s.line || "Line 1";
  const isTemp = rows.some((r) => r.isTempMachine);
  const splitCount = rows.filter((r) => r.isSplitRun).length;
  const metrics = calculateOeeMetrics(rows);
  const breakdowns = sumBreakdownCategories(rows);
  const productivity: MachineProductivityMetrics = {
    productivityPct: metrics.productivityPctDisplay,
    netAvailableMinutes: metrics.netAvailableMinutes,
    excludedDtMinutes: metrics.excludedDtMinutes,
    productiveMinutes: metrics.productiveMinutes,
    effectiveTargetPcs: metrics.effectiveTargetPcs,
  };

  const itemMap = new Map<string, ItemSummary>();
  for (const r of rows) {
    const act = Number(r.actualOutput) || 0;
    const rew = Number(r.rework) || 0;
    if (act <= 0 && rew <= 0) continue;
    const rawName = (r.itemName ?? "").trim();
    const rawId = (r.itemId ?? "").trim();
    if (rawName.length === 0 && rawId.length === 0) continue;
    const name = rawName.length > 0 ? rawName : rawId;
    const id = rawId.length > 0 ? rawId : name;
    const key = `${id.toLowerCase()}__${name.toLowerCase()}`;
    const existing = itemMap.get(key) || {
      itemId: id,
      itemName: name,
      actualOutput: 0,
      stdOutput: 0,
      rework: 0,
      goodOutput: 0,
    };
    existing.actualOutput += act;
    existing.stdOutput += Number(r.stdOutput) || 0;
    existing.rework += rew;
    existing.goodOutput += Number(r.goodOutput) || 0;
    itemMap.set(key, existing);
  }

  const itemsProduced = Array.from(itemMap.values()).sort((a, b) => b.actualOutput - a.actualOutput);
  const sortedByDate = [...rows].sort((a, b) => (b.date || "").localeCompare(a.date || ""));
  const latest = sortedByDate[0];

  return {
    machineId: mId,
    machineName,
    line,
    isTempMachine: isTemp,
    splitRunsCount: splitCount,
    itemsProduced,
    metrics,
    breakdowns,
    productivityPct: productivity.productivityPct,
    productivity,
    latestDate: latest?.date || "",
    latestShift: latest?.shift || "",
    latestLine: latest?.line || line,
  };
}

/**
 * Step 3E: Group By Machine
 */
export function groupByMachine(enrichedRows: EnrichedAnalyticsRow[]): MachineRollupItem[] {
  const machineMap = new Map<string, EnrichedAnalyticsRow[]>();

  for (const r of enrichedRows) {
    const mId = r.machineId || r.machineName || "Unknown";
    const list = machineMap.get(mId) || [];
    list.push(r);
    machineMap.set(mId, list);
  }

  const result: MachineRollupItem[] = [];
  for (const [mId, rows] of machineMap.entries()) {
    result.push(buildMachineRollupItem(mId, rows));
  }
  return result;
}

/**
 * Step 3F: Grouped Machine Matrix Builder ('none' | 'line' | 'item')
 * Preserves active sort comparator within every group.
 */
export function buildGroupedMachineMatrix(
  enrichedRows: EnrichedAnalyticsRow[],
  groupBy: MachineGroupByMode,
  sortFn: (a: MachineRollupItem, b: MachineRollupItem) => number,
  filteredItemProdRows?: ShiftItemProductionRow[],
  masterItems?: ItemMaster[],
  qcInspections?: QcBatchInspection[]
): MachineMatrixGroup[] {
  if (enrichedRows.length === 0) return [];

  if (groupBy === "none") {
    const machines = groupByMachine(enrichedRows).sort(sortFn);
    if (machines.length === 0) return [];
    const productivity = calculateMachineProductivity(enrichedRows);
    return [
      {
        groupKey: "__all__",
        groupLabel: "All Machines",
        groupType: "none",
        machinesCount: machines.length,
        metrics: calculateOeeMetrics(enrichedRows),
        breakdowns: sumBreakdownCategories(enrichedRows),
        productivityPct: productivity.productivityPct,
        productivity,
        machines,
      },
    ];
  }

  if (groupBy === "line") {
    const lineRowsMap = new Map<string, EnrichedAnalyticsRow[]>();
    for (const r of enrichedRows) {
      const line = (r.line || "Line 1").trim() || "Line 1";
      const list = lineRowsMap.get(line) || [];
      list.push(r);
      lineRowsMap.set(line, list);
    }

    const groups: MachineMatrixGroup[] = [];
    for (const [line, lineRows] of lineRowsMap.entries()) {
      const machines = groupByMachine(lineRows).sort(sortFn);
      const productivity = calculateMachineProductivity(lineRows);
      groups.push({
        groupKey: line.toLowerCase(),
        groupLabel: line,
        groupType: "line",
        machinesCount: machines.length,
        metrics: calculateOeeMetrics(lineRows),
        breakdowns: sumBreakdownCategories(lineRows),
        productivityPct: productivity.productivityPct,
        productivity,
        machines,
      });
    }

    groups.sort((a, b) => a.groupLabel.localeCompare(b.groupLabel));
    return groups;
  }

  // groupBy === 'item'
  const resolveItemMeta = buildCanonicalItemResolver(masterItems, filteredItemProdRows);

  const itemBuckets = new Map<
    string,
    {
      itemKey: string;
      itemCode: string;
      itemName: string;
      rows: EnrichedAnalyticsRow[];
      machineSubMap: Map<string, EnrichedAnalyticsRow[]>;
    }
  >();

  for (const r of enrichedRows) {
    const meta = resolveItemMeta(r);
    const itemKey = meta ? meta.key : "__unspecified__";
    const itemName = meta ? meta.name : "Unspecified Item";
    const itemCode = meta ? meta.code : "";

    let bucket = itemBuckets.get(itemKey);
    if (!bucket) {
      bucket = {
        itemKey,
        itemCode,
        itemName,
        rows: [],
        machineSubMap: new Map<string, EnrichedAnalyticsRow[]>(),
      };
      itemBuckets.set(itemKey, bucket);
    } else {
      if (!bucket.itemCode && itemCode) bucket.itemCode = itemCode;
      if (!bucket.itemName && itemName) bucket.itemName = itemName;
    }

    bucket.rows.push(r);
    const subKey = `${(r.line || "Line 1").toLowerCase()}__${(r.machineId || r.machineName || "Unknown").toLowerCase()}__${r.isTempMachine ? "1" : "0"}`;
    const subList = bucket.machineSubMap.get(subKey) || [];
    subList.push(r);
    bucket.machineSubMap.set(subKey, subList);
  }

  const groups: MachineMatrixGroup[] = [];
  for (const bucket of itemBuckets.values()) {
    const machines: MachineRollupItem[] = [];
    for (const subRows of bucket.machineSubMap.values()) {
      const s = subRows[0];
      const mId = s.machineId || s.machineName || "Unknown";
      machines.push(buildMachineRollupItem(mId, subRows));
    }
    machines.sort(sortFn);

    let preQcProduction = 0;
    let hasLogged = false;
    if (bucket.itemKey !== "__unspecified__" && filteredItemProdRows && filteredItemProdRows.length > 0) {
      for (const p of filteredItemProdRows) {
        const pCode = (p.itemCode || "").trim();
        const pName = (p.itemName || "").trim();
        const pKey = (p.itemKey || buildCanonicalItemKey(pCode, pName)).trim().toLowerCase();
        const matches =
          pKey === bucket.itemKey ||
          (bucket.itemCode && pCode && pCode.toLowerCase() === bucket.itemCode.toLowerCase()) ||
          (bucket.itemName && pName && pName.toLowerCase() === bucket.itemName.toLowerCase());
        if (matches) {
          hasLogged = true;
          preQcProduction += Number(p.totalProduction) || 0;
        }
      }
    }

    const itemInspections = (qcInspections || []).filter(
      (i) =>
        (i.itemKey || buildCanonicalItemKey(i.itemCode, i.itemName)).trim().toLowerCase() ===
          bucket.itemKey ||
        (bucket.itemCode && i.itemCode.trim().toLowerCase() === bucket.itemCode.trim().toLowerCase()) ||
        (bucket.itemName && i.itemName.trim().toLowerCase() === bucket.itemName.trim().toLowerCase())
    );
    const qcMetrics = resolveProductQcMetrics(preQcProduction, hasLogged, itemInspections);
    const productivity = calculateMachineProductivity(bucket.rows);

    groups.push({
      groupKey: bucket.itemKey,
      groupLabel: bucket.itemName,
      groupSubLabel:
        bucket.itemCode &&
        bucket.itemCode.trim().toLowerCase() !== bucket.itemName.trim().toLowerCase()
          ? bucket.itemCode
          : undefined,
      groupType: "item",
      machinesCount: machines.length,
      preQcProduction,
      qcMetrics,
      metrics: calculateOeeMetrics(bucket.rows),
      breakdowns: sumBreakdownCategories(bucket.rows),
      productivityPct: productivity.productivityPct,
      productivity,
      machines,
    });
  }

  // Sort item groups by itemName ASC, putting "Unspecified Item" last
  groups.sort((a, b) => {
    const aUnspec = a.groupKey === "__unspecified__";
    const bUnspec = b.groupKey === "__unspecified__";
    if (aUnspec !== bUnspec) return aUnspec ? 1 : -1;
    return a.groupLabel.localeCompare(b.groupLabel);
  });

  return groups;
}

// ============================================================================
// STEP 4: MACHINE DETAIL ANALYTICS BUILDER (MachineAnalyticsView)
// ============================================================================

export interface MachineConfiguredCapability {
  itemId: string;
  itemCode: string;
  itemName: string;
  operation: string;
  cycleTime: number;
  ranInPeriod: boolean;
  periodActualOutput: number;
  periodRunsCount: number;
}

export interface MachineOperationPerformed {
  itemCode: string;
  itemName: string;
  operation: string;
  runsCount: number;
  avgCycleTime: number;
  stdOutput: number;
  actualOutput: number;
  rework: number;
  goodOutput: number;
  downtimeMinutes: number;
  availabilityPct: number;
  productivityPct: number | null;
  qualityPct: number;
  oeePct: number;
  metrics?: OeeMetrics;
}

export interface MachineOperatorBreakdown {
  operatorName: string;
  shiftsCount: number;
  runsCount: number;
  itemsRun: string[];
  stdOutput: number;
  actualOutput: number;
  rework: number;
  goodOutput: number;
  downtimeMinutes: number;
  planAchievementPct: number;
  availabilityPct: number;
  productivityPct: number | null;
  qualityPct: number;
  oeePct: number;
}

export interface MachineDailySummary {
  rowKey: string;
  date: string;
  itemId: string;
  itemCode: string;
  itemName: string;
  operation: string;
  isDowntimeOnly: boolean;
  shiftsRun: string[];
  runsCount: number;
  avgCycleTime: number;
  stdOutput: number;
  actualOutput: number;
  rework: number;
  goodOutput: number;
  overtimeMinutes: number;
  downtimeMinutes: number;
  planAchievementPct: number;
  availabilityPct: number;
  productivityPct: number | null;
  qualityPct: number;
  oeePct: number;
  metrics?: OeeMetrics;
}

export interface MachineShiftLogHistoryItem {
  id: string;
  date: string;
  shift: string;
  line: string;
  runNo: number;
  isSplitRun: boolean;
  operatorName: string;
  itemName: string;
  operation: string;
  cycleTime: number;
  overtimeMinutes: number;
  stdOutput: number;
  actualOutput: number;
  rework: number;
  totalBdMinutes: number;
  breakdown: BreakdownMinutes;
  availabilityPct: number;
  productivityPct: number | null;
  qualityPct: number;
  oeePct: number;
  metrics?: OeeMetrics;
  remarks: string;
}

export interface MachineDetailAnalytics {
  machineMeta: {
    id: string;
    name: string;
    line: string;
    isTempMachine: boolean;
  };
  overallMetrics: OeeMetrics;
  configuredCapabilities: MachineConfiguredCapability[];
  operationsPerformed: MachineOperationPerformed[];
  operatorBreakdown: MachineOperatorBreakdown[];
  dailySummary: MachineDailySummary[];
  shiftLogHistory: MachineShiftLogHistoryItem[];
}

export function buildMachineDetailAnalytics(params: {
  machineId: string;
  machineName?: string;
  enrichedRows: EnrichedAnalyticsRow[];
  masterData: {
    machines: MachineMaster[];
    items: ItemMaster[];
    cycleTimes: MachineItemCycleTime[];
  };
  shiftFilter?: string;
}): MachineDetailAnalytics {
  const normId = (params.machineId || "").trim();
  const normName = (params.machineName || "").trim().toLowerCase();

  // 1. Filter rows for this machine
  let machineRows = params.enrichedRows.filter((r) => {
    if (normId && r.machineId === normId) return true;
    if (normName && !r.machineId && (r.machineName || "").trim().toLowerCase() === normName) {
      return true;
    }
    return false;
  });

  if (params.shiftFilter && params.shiftFilter.toUpperCase() !== "ALL") {
    const sf = params.shiftFilter.trim().toLowerCase();
    machineRows = machineRows.filter((r) => (r.shift || "").trim().toLowerCase() === sf);
  }

  // 2. Machine Meta
  const found = params.masterData.machines.find(
    (m) =>
      (normId && m.id === normId) ||
      (normName && (m.name || "").trim().toLowerCase() === normName)
  );

  const machineMeta = {
    id: found?.id || normId || machineRows[0]?.machineId || "Unknown",
    name: found?.name || params.machineName || machineRows[0]?.machineName || "Unknown Machine",
    line: found?.line || machineRows[0]?.line || "Line 1",
    isTempMachine: Boolean(
      found?.id?.startsWith("temp_") ||
        machineRows[0]?.isTempMachine ||
        normId.startsWith("temp_")
    ),
  };

  // 3. Overall Metrics
  const overallMetrics = calculateOeeMetrics(machineRows);

  // 4. Configured Capabilities
  const itemMap = new Map<string, ItemMaster>();
  for (const it of params.masterData.items) {
    if (it.id) itemMap.set(it.id.trim().toLowerCase(), it);
    if (it.itemCode) itemMap.set(it.itemCode.trim().toLowerCase(), it);
    if (it.itemName) itemMap.set(it.itemName.trim().toLowerCase(), it);
  }

  const rawCts = (params.masterData.cycleTimes || []).filter(
    (ct) => ct.machineId === normId || (found && ct.machineId === found.id)
  );

  const configuredCapabilities: MachineConfiguredCapability[] = rawCts.map((ct) => {
    const rawCtItemId = (ct.itemId || "").trim().toLowerCase();
    const it = itemMap.get(rawCtItemId);
    const itemCode = it?.itemCode || "";
    const itemName = it?.itemName || ct.itemId;
    const op = (ct.operation || "").trim();
    const cycleTime = Number(ct.cycleTime) || 0;

    // Check performance in current period
    const matchingRows = machineRows.filter((r) => {
      const matchItem =
        (r.itemId && r.itemId.trim().toLowerCase() === rawCtItemId) ||
        (it && r.itemName && r.itemName.trim().toLowerCase() === it.itemName.trim().toLowerCase());
      const matchOp =
        !op || !r.operation || r.operation.trim().toLowerCase() === op.toLowerCase();
      return matchItem && matchOp;
    });

    const periodActualOutput = matchingRows.reduce(
      (sum, r) => sum + (Number(r.actualOutput) || 0),
      0
    );
    const periodRunsCount = matchingRows.length;
    const ranInPeriod = periodRunsCount > 0 && periodActualOutput > 0;

    return {
      itemId: ct.itemId,
      itemCode,
      itemName,
      operation: op,
      cycleTime,
      ranInPeriod,
      periodActualOutput,
      periodRunsCount,
    };
  });

  configuredCapabilities.sort((a, b) => {
    if (a.ranInPeriod !== b.ranInPeriod) return a.ranInPeriod ? -1 : 1;
    return a.itemName.localeCompare(b.itemName);
  });

  // 5. Operations Performed
  const activeOpRows = machineRows.filter((r) => {
    const hasItem = Boolean((r.itemId || "").trim() || (r.itemName || "").trim());
    const hasOutput = (Number(r.actualOutput) || 0) > 0 || (Number(r.rework) || 0) > 0;
    return hasItem && hasOutput;
  });

  const opGroupMap = new Map<string, EnrichedAnalyticsRow[]>();
  for (const r of activeOpRows) {
    const itemKey = (r.itemId || r.itemName || "").trim().toLowerCase();
    const opKey = (r.operation || "").trim().toLowerCase();
    const key = `${itemKey}::${opKey}`;
    const list = opGroupMap.get(key) || [];
    list.push(r);
    opGroupMap.set(key, list);
  }

  const operationsPerformed: MachineOperationPerformed[] = [];
  for (const groupRows of opGroupMap.values()) {
    const s = groupRows[0];
    const rawItemId = (s.itemId || "").trim().toLowerCase();
    const it = itemMap.get(rawItemId);
    const itemCode = it?.itemCode || "";
    const itemName = it?.itemName || s.itemName || s.itemId || "Unknown Part";
    const operation = s.operation || "—";
    const runsCount = groupRows.length;

    const totalCt = groupRows.reduce((sum, r) => sum + (Number(r.cycleTime) || 0), 0);
    const avgCycleTime = Number((totalCt / (runsCount || 1)).toFixed(2));

    const stdOutput = groupRows.reduce((sum, r) => sum + (Number(r.stdOutput) || 0), 0);
    const actualOutput = groupRows.reduce((sum, r) => sum + (Number(r.actualOutput) || 0), 0);
    const rework = groupRows.reduce((sum, r) => sum + (Number(r.rework) || 0), 0);
    const goodOutput = groupRows.reduce((sum, r) => sum + (r.goodOutput || 0), 0);
    const downtimeMinutes = Number(
      groupRows.reduce((sum, r) => sum + (r.totalBreakdownMinutes || 0), 0).toFixed(2)
    );

    const groupMetrics = calculateOeeMetrics(groupRows);

    operationsPerformed.push({
      itemCode,
      itemName,
      operation,
      runsCount,
      avgCycleTime,
      stdOutput,
      actualOutput,
      rework,
      goodOutput,
      downtimeMinutes,
      availabilityPct: groupMetrics.availabilityPct,
      productivityPct: groupMetrics.productivityPctDisplay,
      qualityPct: groupMetrics.qualityPct,
      oeePct: groupMetrics.oeePct,
      metrics: groupMetrics,
    });
  }

  operationsPerformed.sort((a, b) => b.actualOutput - a.actualOutput);

  // 6. Operator Breakdown
  const opMap = new Map<string, EnrichedAnalyticsRow[]>();
  for (const r of machineRows) {
    const opName = (r.operatorName || "").trim() || "Unassigned";
    const list = opMap.get(opName) || [];
    list.push(r);
    opMap.set(opName, list);
  }

  const operatorBreakdown: MachineOperatorBreakdown[] = [];
  for (const [opName, opRows] of opMap.entries()) {
    const shiftsSet = new Set(opRows.map((r) => `${r.date || ""}__${r.shift || ""}`));
    const itemsSet = new Set(
      opRows.map((r) => r.itemName || r.itemId).filter(Boolean) as string[]
    );
    const opMetrics = calculateOeeMetrics(opRows);

    operatorBreakdown.push({
      operatorName: opName,
      shiftsCount: shiftsSet.size,
      runsCount: opRows.length,
      itemsRun: Array.from(itemsSet),
      stdOutput: opMetrics.totalStd,
      actualOutput: opMetrics.totalActual,
      rework: opMetrics.totalRework,
      goodOutput: opMetrics.goodOutput,
      downtimeMinutes: opMetrics.downtimeMinutes,
      planAchievementPct: opMetrics.planAchievementPct,
      availabilityPct: opMetrics.availabilityPct,
      productivityPct: opMetrics.productivityPctDisplay,
      qualityPct: opMetrics.qualityPct,
      oeePct: opMetrics.oeePct,
    });
  }

  operatorBreakdown.sort((a, b) => {
    if (b.shiftsCount !== a.shiftsCount) return b.shiftsCount - a.shiftsCount;
    return b.actualOutput - a.actualOutput;
  });

  // 7. Daily Summary - grouped by (date, item, operation)
  const dayGroupMap = new Map<string, EnrichedAnalyticsRow[]>();
  for (const r of machineRows) {
    const rawDate = r.date || "Unknown";
    const rawItem = (r.itemId || r.itemName || "").trim();
    const rawOp = (r.operation || "").trim();

    let itemKey = rawItem.toLowerCase();
    let opKey = rawOp.toLowerCase();

    if (!itemKey) {
      itemKey = "__NO_ITEM__";
      opKey = "";
    }

    const groupKey = `${rawDate}::${itemKey}::${opKey}`;
    const list = dayGroupMap.get(groupKey) || [];
    list.push(r);
    dayGroupMap.set(groupKey, list);
  }

  // Pre-index masterData items for fast lookup by id, code, or name
  const itemMasterMap = new Map<string, ItemMaster>();
  (params.masterData.items || []).forEach((it) => {
    if (it.id) itemMasterMap.set(it.id.trim().toLowerCase(), it);
    if (it.itemCode) itemMasterMap.set(it.itemCode.trim().toLowerCase(), it);
    if (it.itemName) itemMasterMap.set(it.itemName.trim().toLowerCase(), it);
  });

  const dailySummary: MachineDailySummary[] = [];
  for (const [groupKey, groupRows] of dayGroupMap.entries()) {
    const firstRow = groupRows[0];
    const date = firstRow.date || "Unknown";
    const rawItem = (firstRow.itemId || firstRow.itemName || "").trim();
    const isDowntimeOnly = !rawItem;

    let itemId = firstRow.itemId || "";
    let itemCode = "";
    let itemName = firstRow.itemName || firstRow.itemId || "";
    let operation = firstRow.operation || "—";

    if (isDowntimeOnly) {
      itemName = "No Item / Downtime Only";
      itemCode = "";
      itemId = "";
      operation = "—";
    } else {
      const lookupKey = (itemId || itemCode || itemName).trim().toLowerCase();
      const matched = itemMasterMap.get(lookupKey);
      if (matched) {
        if (!itemCode && matched.itemCode) itemCode = matched.itemCode;
        if ((!itemName || itemName === itemId) && matched.itemName) itemName = matched.itemName;
        if (!itemId && matched.id) itemId = matched.id;
      }
    }

    const shiftsRun = Array.from(
      new Set(groupRows.map((r) => r.shift).filter(Boolean) as string[])
    ).sort();

    const groupMetrics = calculateOeeMetrics(groupRows);

    const ctRows = groupRows.filter((r) => Number(r.cycleTime) > 0);
    const avgCycleTime =
      ctRows.length > 0
        ? Math.round(
            (ctRows.reduce((sum, r) => sum + Number(r.cycleTime), 0) / ctRows.length) * 10
          ) / 10
        : 0;

    const planAchievementPct =
      groupMetrics.totalStd > 0
        ? Math.round((groupMetrics.totalActual / groupMetrics.totalStd) * 1000) / 10
        : groupMetrics.totalActual > 0
        ? 100
        : 0;

    dailySummary.push({
      rowKey: groupKey,
      date,
      itemId,
      itemCode,
      itemName,
      operation,
      isDowntimeOnly,
      shiftsRun,
      runsCount: groupRows.length,
      avgCycleTime,
      stdOutput: groupMetrics.totalStd,
      actualOutput: groupMetrics.totalActual,
      rework: groupMetrics.totalRework,
      goodOutput: groupMetrics.goodOutput,
      overtimeMinutes: groupMetrics.totalOvertimeMinutes,
      downtimeMinutes: groupMetrics.downtimeMinutes,
      planAchievementPct,
      availabilityPct: groupMetrics.availabilityPct,
      productivityPct: groupMetrics.productivityPctDisplay,
      qualityPct: groupMetrics.qualityPct,
      oeePct: groupMetrics.oeePct,
      metrics: groupMetrics,
    });
  }

  // Sort dailySummary:
  // by date DESC, then isDowntimeOnly ASC (real production items first), then actualOutput DESC, then itemName ASC
  dailySummary.sort((a, b) => {
    const dCmp = b.date.localeCompare(a.date);
    if (dCmp !== 0) return dCmp;

    if (a.isDowntimeOnly !== b.isDowntimeOnly) {
      return a.isDowntimeOnly ? 1 : -1;
    }

    const outDiff = b.actualOutput - a.actualOutput;
    if (outDiff !== 0) return outDiff;

    return a.itemName.localeCompare(b.itemName);
  });

  // 8. Shift Log History
  const sortedRows = [...machineRows].sort((a, b) => {
    const dCmp = (b.date || "").localeCompare(a.date || "");
    if (dCmp !== 0) return dCmp;
    const sCmp = (a.shift || "").localeCompare(b.shift || "");
    if (sCmp !== 0) return sCmp;
    return (Number(a.runNo) || 1) - (Number(b.runNo) || 1);
  });

  const shiftLogHistory: MachineShiftLogHistoryItem[] = sortedRows.map((r) => {
    const rowMetrics = calculateOeeMetrics([r]);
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

    return {
      id: r.id,
      date: r.date,
      shift: r.shift,
      line: r.line,
      runNo: Number(r.runNo) || 1,
      isSplitRun: Boolean(r.isSplitRun),
      operatorName: (r.operatorName || "").trim() || "Unassigned",
      itemName: r.itemName || r.itemId || "—",
      operation: r.operation || "—",
      cycleTime: Number(r.cycleTime) || 0,
      overtimeMinutes: Math.max(0, Number(r.overtimeMinutes) || 0),
      stdOutput: Number(r.stdOutput) || 0,
      actualOutput: Number(r.actualOutput) || 0,
      rework: Number(r.rework) || 0,
      totalBdMinutes: Number(r.totalBreakdownMinutes) || 0,
      breakdown: bd,
      availabilityPct: rowMetrics.availabilityPct,
      productivityPct: rowMetrics.productivityPctDisplay,
      qualityPct: rowMetrics.qualityPct,
      oeePct: rowMetrics.oeePct,
      metrics: rowMetrics,
      remarks: r.remarks || "",
    };
  });

  return {
    machineMeta,
    overallMetrics,
    configuredCapabilities,
    operationsPerformed,
    operatorBreakdown,
    dailySummary,
    shiftLogHistory,
  };
}
