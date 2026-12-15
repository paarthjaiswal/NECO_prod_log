import { DT_CATEGORY_COLORS } from "@/lib/metricColors";
import {
  buildCanonicalItemLookup,
  CanonicalItemLookup,
  getItemGroupKey,
  resolveCanonicalItem,
  sanitizeDisplayItemCode,
  UNGROUPED_GROUP_KEY,
} from "@/lib/itemKey";
import {
  BreakdownTotals,
  EnrichedAnalyticsRow,
  OeeMetrics,
  calculateOeeMetrics,
} from "@/services/analyticsEngine";
import { ItemGroup, ItemMaster, QcBatchInspection, ShiftItemProductionRow } from "@/types";

export type YesterdaySortKey =
  | "machine"
  | "line"
  | "target"
  | "actual"
  | "good"
  | "downtime"
  | "availability"
  | "productivity"
  | "quality"
  | "oee";

export type YesterdaySecondaryGroup = "line" | "item" | "itemGroup" | null;

export interface DtPillItem {
  key: keyof Omit<BreakdownTotals, "total">;
  shortLabel: string;
  fullLabel: string;
  minutes: number;
  minutesText: string;
  shiftPct: number;
  badgeClass: string;
  dotClass: string;
}

export interface YesterdayShiftSubRow {
  shiftKey: string;
  shiftLabel: string;
  runsCount: number;
  splitRunsCount: number;
  operators: string[];
  items: string[];
  metrics: OeeMetrics;
  dtPills: DtPillItem[];
}

export interface YesterdayLeafMachineRow {
  rowKey: string;
  machineId: string;
  machineName: string;
  line: string;
  isTempMachine: boolean;
  runsCount: number;
  splitRunsCount: number;
  operators: string[];
  metrics: OeeMetrics;
  dtPills: DtPillItem[];
  shifts: YesterdayShiftSubRow[];
}

export interface YesterdayGroupProductionItem {
  canonicalKey: string;
  itemName: string;
  itemCode: string;
  qty: number;
  shiftBreakdown: Array<{ shift: string; qty: number }>;
  qcPassed: number;
  qcInspected: number;
  qcRework: number;
  qcRejected: number;
  qcStatus: "completed" | "pending";
  qcPassPct: number | null;
}

export interface YesterdayGroupProductionSummary {
  totalPreQcProd: number;
  qcPassedTotal: number;
  qcInspectedTotal: number;
  qcReworkTotal: number;
  qcRejectedTotal: number;
  qcPassPct: number | null;
  items: YesterdayGroupProductionItem[];
}

export interface YesterdayLevel2Group {
  groupKey: string;
  groupType: "line" | "item" | "itemGroup";
  label: string;
  subLabel?: string;
  orderQty?: number;
  runsCount: number;
  metrics: OeeMetrics;
  dtPills: DtPillItem[];
  production?: YesterdayGroupProductionSummary;
  machines: YesterdayLeafMachineRow[];
}

export interface YesterdayLevel1Group {
  groupKey: string;
  groupType: "shift" | "line" | "item" | "itemGroup" | "flat";
  label: string;
  subLabel?: string;
  orderQty?: number;
  runsCount: number;
  metrics: OeeMetrics;
  dtPills: DtPillItem[];
  production?: YesterdayGroupProductionSummary;
  subGroups: YesterdayLevel2Group[];
  machines: YesterdayLeafMachineRow[];
}

// Legacy alias kept for compatibility
export type YesterdayMachineRow = YesterdayLeafMachineRow;
export type YesterdayLineGroup = YesterdayLevel1Group;

export const NO_ITEM_GROUP_KEY = "__NO_ITEM__";
export const NO_ITEM_GROUP_LABEL = "No Item / Full Downtime";

const DT_PILL_DEFINITIONS: ReadonlyArray<{
  key: keyof Omit<BreakdownTotals, "total">;
  shortLabel: string;
  fullLabel: string;
  badgeClass: string;
  dotClass: string;
}> = [
  {
    key: "noDisc",
    shortLabel: "Disc",
    fullLabel: "NO/DISC (Material)",
    badgeClass: DT_CATEGORY_COLORS.bdNoDisc.badgeClass,
    dotClass: DT_CATEGORY_COLORS.bdNoDisc.dotClass,
  },
  {
    key: "change",
    shortLabel: "Tool Chg",
    fullLabel: "TOOL CHANGE (Tool/Setup)",
    badgeClass: DT_CATEGORY_COLORS.bdChange.badgeClass,
    dotClass: DT_CATEGORY_COLORS.bdChange.dotClass,
  },
  {
    key: "toolFixing",
    shortLabel: "Tool Fix",
    fullLabel: "TOOL FIXING (Setting/Fixture)",
    badgeClass: DT_CATEGORY_COLORS.bdToolFixing.badgeClass,
    dotClass: DT_CATEGORY_COLORS.bdToolFixing.dotClass,
  },
  {
    key: "power",
    shortLabel: "Power",
    fullLabel: "POWER (Electrical)",
    badgeClass: DT_CATEGORY_COLORS.bdPower.badgeClass,
    dotClass: DT_CATEGORY_COLORS.bdPower.dotClass,
  },
  {
    key: "operator",
    shortLabel: "Operator",
    fullLabel: "OPERATOR (Delay)",
    badgeClass: DT_CATEGORY_COLORS.bdOperator.badgeClass,
    dotClass: DT_CATEGORY_COLORS.bdOperator.dotClass,
  },
  {
    key: "machineBreakdown",
    shortLabel: "B/D",
    fullLabel: "BREAK DOWN (Machine)",
    badgeClass: DT_CATEGORY_COLORS.bdMachine.badgeClass,
    dotClass: DT_CATEGORY_COLORS.bdMachine.dotClass,
  },
  {
    key: "fixProgSettings",
    shortLabel: "Fix/Prog",
    fullLabel: "FIX/PROG Settings",
    badgeClass: DT_CATEGORY_COLORS.bdFixProg.badgeClass,
    dotClass: DT_CATEGORY_COLORS.bdFixProg.dotClass,
  },
  {
    key: "rework",
    shortLabel: "Rework",
    fullLabel: "REWORK (Minutes)",
    badgeClass: DT_CATEGORY_COLORS.bdRework.badgeClass,
    dotClass: DT_CATEGORY_COLORS.bdRework.dotClass,
  },
  {
    key: "miscellaneous",
    shortLabel: "Misc",
    fullLabel: "MISCELLANEOUS",
    badgeClass: DT_CATEGORY_COLORS.bdMisc.badgeClass,
    dotClass: DT_CATEGORY_COLORS.bdMisc.dotClass,
  },
];

export function formatDtMinutesCompact(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return "0";
  const rounded = Math.round(val * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/**
 * Builds non-zero Downtime pill items strictly sorted descending by minutes.
 */
export function buildDtBreakdownPills(
  breakdowns: BreakdownTotals,
  plannedMinutes: number
): DtPillItem[] {
  const pills: DtPillItem[] = [];
  for (const def of DT_PILL_DEFINITIONS) {
    const rawMins = Number(breakdowns[def.key]) || 0;
    if (rawMins <= 0) continue;
    const shiftPct =
      plannedMinutes > 0
        ? Math.round((rawMins / plannedMinutes) * 1000) / 10
        : 0;
    pills.push({
      key: def.key,
      shortLabel: def.shortLabel,
      fullLabel: def.fullLabel,
      minutes: rawMins,
      minutesText: formatDtMinutesCompact(rawMins),
      shiftPct,
      badgeClass: def.badgeClass,
      dotClass: def.dotClass,
    });
  }
  pills.sort((a, b) => b.minutes - a.minutes);
  return pills;
}

export function formatDtPillsSummaryText(pills: DtPillItem[]): string {
  if (!pills || pills.length === 0) return "—";
  return pills.map((p) => `${p.shortLabel}: ${p.minutesText}`).join(", ");
}

function getShortShiftLabel(shift: string): string {
  const s = (shift || "").trim();
  if (/^shift\s*a\b/i.test(s)) return "Shift A";
  if (/^shift\s*b\b/i.test(s)) return "Shift B";
  if (/^shift\s*c\b/i.test(s)) return "Shift C";
  const paren = s.indexOf("(");
  return paren > 0 ? s.slice(0, paren).trim() : s || "Shift";
}

function getShiftSortRank(shiftLabel: string): number {
  const s = shiftLabel.trim().toLowerCase();
  if (/^shift\s*a\b/.test(s)) return 1;
  if (/^shift\s*b\b/.test(s)) return 2;
  if (/^shift\s*c\b/.test(s)) return 3;
  return 4;
}

function compareLineNames(a: string, b: string): number {
  const mA = /(\d+)/.exec(a);
  const mB = /(\d+)/.exec(b);
  if (mA && mB) {
    const diff = Number(mA[1]) - Number(mB[1]);
    if (diff !== 0) return diff;
  }
  return a.localeCompare(b);
}

export interface ResolvedItemMeta {
  key: string;
  label: string;
  code?: string;
  itemGroupId?: number | null;
  itemGroupName?: string | null;
}

export type ItemMetaResolver = (row: EnrichedAnalyticsRow) => ResolvedItemMeta;

function resolveCanonicalKeyFromProdOrQc(
  row: {
    itemId?: string | null;
    itemKey?: string | null;
    itemCode?: string | null;
    itemName?: string | null;
  },
  lookup: CanonicalItemLookup
): { key: string; label: string; code: string } | null {
  const resolved = resolveCanonicalItem(row, lookup);
  if (resolved) {
    return {
      key: resolved.canonicalKey,
      label: resolved.displayName,
      code: resolved.displayCode,
    };
  }
  const fallbackKey = (
    row.itemName ||
    row.itemCode ||
    row.itemKey ||
    row.itemId ||
    ""
  )
    .trim()
    .toUpperCase();
  if (!fallbackKey) return null;
  return {
    key: fallbackKey,
    label: (row.itemName || row.itemCode || fallbackKey).trim(),
    code: sanitizeDisplayItemCode(row.itemCode, row.itemId),
  };
}

export function createItemMetaResolver(
  masterItems?: ItemMaster[],
  itemProdRows?: ShiftItemProductionRow[],
  itemGroups?: ItemGroup[]
): ItemMetaResolver {
  const lookup = buildCanonicalItemLookup(masterItems, itemProdRows, itemGroups);

  return (row: EnrichedAnalyticsRow): ResolvedItemMeta => {
    const resolved = resolveCanonicalItem(
      { itemId: row.itemId, itemName: row.itemName },
      lookup
    );
    if (!resolved) {
      return {
        key: NO_ITEM_GROUP_KEY,
        label: NO_ITEM_GROUP_LABEL,
        itemGroupId: null,
        itemGroupName: null,
      };
    }
    return {
      key: resolved.canonicalKey,
      label: resolved.displayName,
      code: resolved.displayCode || undefined,
      itemGroupId: resolved.itemGroupId,
      itemGroupName: resolved.itemGroupName,
    };
  };
}

export function summarizeGroupProduction(
  rows: ShiftItemProductionRow[],
  completedQc: QcBatchInspection[],
  lookup: CanonicalItemLookup
): YesterdayGroupProductionSummary {
  const accMap = new Map<
    string,
    {
      canonicalKey: string;
      itemName: string;
      itemCode: string;
      qty: number;
      byShift: Map<string, number>;
      qcPassed: number;
      qcInspected: number;
      qcRework: number;
      qcRejected: number;
    }
  >();

  let totalPreQcProd = 0;

  for (const r of rows) {
    const qty = Math.max(0, Number(r.totalProduction) || 0);
    if (qty <= 0) continue;
    const meta = resolveCanonicalKeyFromProdOrQc(r, lookup);
    if (!meta) continue;
    totalPreQcProd += qty;

    let entry = accMap.get(meta.key);
    if (!entry) {
      entry = {
        canonicalKey: meta.key,
        itemName: meta.label,
        itemCode: meta.code,
        qty: 0,
        byShift: new Map<string, number>(),
        qcPassed: 0,
        qcInspected: 0,
        qcRework: 0,
        qcRejected: 0,
      };
      accMap.set(meta.key, entry);
    }
    entry.qty += qty;
    const sLabel = getShortShiftLabel(r.shift);
    entry.byShift.set(sLabel, (entry.byShift.get(sLabel) || 0) + qty);
  }

  let qcPassedTotal = 0;
  let qcInspectedTotal = 0;
  let qcReworkTotal = 0;
  let qcRejectedTotal = 0;

  for (const q of completedQc) {
    if ((q.status || "").trim().toLowerCase() !== "completed") continue;
    const insp = Math.max(0, Number(q.inspectedQty) || 0);
    if (insp <= 0) continue;
    const passed = Math.max(0, Number(q.passedQty) || 0);
    const rew = Math.max(0, Number(q.reworkQty) || 0);
    const rej = Math.max(0, Number(q.scrapQty) || 0);

    qcInspectedTotal += insp;
    qcPassedTotal += passed;
    qcReworkTotal += rew;
    qcRejectedTotal += rej;

    const meta = resolveCanonicalKeyFromProdOrQc(q, lookup);
    if (!meta) continue;
    const entry = accMap.get(meta.key);
    if (entry) {
      entry.qcInspected += insp;
      entry.qcPassed += passed;
      entry.qcRework += rew;
      entry.qcRejected += rej;
    }
  }

  const items: YesterdayGroupProductionItem[] = Array.from(accMap.values())
    .map((e) => {
      const shiftBreakdown = Array.from(e.byShift.entries())
        .sort(([a], [b]) => {
          const rankDiff = getShiftSortRank(a) - getShiftSortRank(b);
          return rankDiff !== 0 ? rankDiff : a.localeCompare(b);
        })
        .map(([shift, qty]) => ({ shift, qty }));

      const completed = e.qcInspected > 0;
      const qcPassPct = completed
        ? Math.round((e.qcPassed / e.qcInspected) * 1000) / 10
        : null;

      return {
        canonicalKey: e.canonicalKey,
        itemName: e.itemName,
        itemCode: e.itemCode,
        qty: e.qty,
        shiftBreakdown,
        qcPassed: e.qcPassed,
        qcInspected: e.qcInspected,
        qcRework: e.qcRework,
        qcRejected: e.qcRejected,
        qcStatus: completed ? ("completed" as const) : ("pending" as const),
        qcPassPct,
      };
    })
    .sort((a, b) => {
      if (b.qty !== a.qty) return b.qty - a.qty;
      return a.itemName.localeCompare(b.itemName);
    });

  const qcPassPct =
    qcInspectedTotal > 0
      ? Math.round((qcPassedTotal / qcInspectedTotal) * 1000) / 10
      : null;

  return {
    totalPreQcProd,
    qcPassedTotal,
    qcInspectedTotal,
    qcReworkTotal,
    qcRejectedTotal,
    qcPassPct,
    items,
  };
}

export function formatGroupProductionExcelSummary(
  prod?: YesterdayGroupProductionSummary
): string {
  if (!prod || prod.totalPreQcProd <= 0) return "0 pcs";
  if (prod.items.length === 0) {
    return `${prod.totalPreQcProd.toLocaleString()} pcs`;
  }
  const itemsText = prod.items
    .map((it) => `${it.itemName}: ${it.qty.toLocaleString()}`)
    .join(", ");
  return `${prod.totalPreQcProd.toLocaleString()} pcs (${itemsText})`;
}

export function compareYesterdayMachines(
  a: YesterdayLeafMachineRow,
  b: YesterdayLeafMachineRow,
  sortKey: YesterdaySortKey,
  sortOrder: "asc" | "desc"
): number {
  if (sortKey === "productivity") {
    const aVal = a.metrics.productivityPctDisplay;
    const bVal = b.metrics.productivityPctDisplay;
    if (aVal === null && bVal === null) {
      return a.machineName.localeCompare(b.machineName);
    }
    if (aVal === null) return 1;
    if (bVal === null) return -1;
    const diff = aVal - bVal;
    if (diff === 0) return a.machineName.localeCompare(b.machineName);
    return sortOrder === "desc" ? -diff : diff;
  }

  let diff = 0;
  if (sortKey === "machine") {
    diff = a.machineName.localeCompare(b.machineName);
  } else if (sortKey === "line") {
    diff = compareLineNames(a.line, b.line);
  } else if (sortKey === "target") {
    diff = a.metrics.totalStd - b.metrics.totalStd;
  } else if (sortKey === "actual") {
    diff = a.metrics.totalActual - b.metrics.totalActual;
  } else if (sortKey === "good") {
    diff = a.metrics.goodOutput - b.metrics.goodOutput;
  } else if (sortKey === "downtime") {
    diff = a.metrics.downtimeMinutes - b.metrics.downtimeMinutes;
  } else if (sortKey === "availability") {
    diff = a.metrics.availabilityPct - b.metrics.availabilityPct;
  } else if (sortKey === "quality") {
    diff = a.metrics.qualityPct - b.metrics.qualityPct;
  } else {
    diff = a.metrics.oeePct - b.metrics.oeePct;
  }

  if (diff === 0) return a.machineName.localeCompare(b.machineName);
  return sortOrder === "desc" ? -diff : diff;
}

function buildLeafMachineRows(
  sliceRows: EnrichedAnalyticsRow[],
  groupPathPrefix: string,
  includeShiftChildren: boolean,
  sortKey: YesterdaySortKey,
  sortOrder: "asc" | "desc"
): YesterdayLeafMachineRow[] {
  const byMachine = new Map<string, EnrichedAnalyticsRow[]>();
  for (const r of sliceRows) {
    const mId = (r.machineId || r.machineName || "Unknown").trim();
    const list = byMachine.get(mId) || [];
    list.push(r);
    byMachine.set(mId, list);
  }

  const machines: YesterdayLeafMachineRow[] = [];
  for (const [machineId, mRows] of byMachine.entries()) {
    const first = mRows[0];
    const machineName = (first?.machineName || machineId).trim();
    const lineSet = new Set<string>();
    const opSet = new Set<string>();
    for (const r of mRows) {
      if (r.line?.trim()) lineSet.add(r.line.trim());
      if (r.operatorName?.trim()) opSet.add(r.operatorName.trim());
    }
    const line =
      Array.from(lineSet).sort(compareLineNames).join(", ") || "Unassigned";
    const isTempMachine = mRows.some((r) => Boolean(r.isTempMachine));
    const metrics = calculateOeeMetrics(mRows);
    const dtPills = buildDtBreakdownPills(
      metrics.breakdownTotals,
      metrics.plannedMinutes
    );
    const splitRunsCount = mRows.filter((r) => r.isSplitRun).length;
    const rowKey = `${groupPathPrefix}__${machineId}`;

    let shifts: YesterdayShiftSubRow[] = [];
    if (includeShiftChildren) {
      const byShift = new Map<string, EnrichedAnalyticsRow[]>();
      for (const r of mRows) {
        const sLabel = getShortShiftLabel(r.shift);
        const sList = byShift.get(sLabel) || [];
        sList.push(r);
        byShift.set(sLabel, sList);
      }

      shifts = Array.from(byShift.entries())
        .sort(([a], [b]) => {
          const rankDiff = getShiftSortRank(a) - getShiftSortRank(b);
          return rankDiff !== 0 ? rankDiff : a.localeCompare(b);
        })
        .map(([shiftLabel, sRows]) => {
          const sMetrics = calculateOeeMetrics(sRows);
          const sPills = buildDtBreakdownPills(
            sMetrics.breakdownTotals,
            sMetrics.plannedMinutes
          );
          const sOpSet = new Set<string>();
          const sItemSet = new Set<string>();
          for (const sr of sRows) {
            if (sr.operatorName?.trim()) sOpSet.add(sr.operatorName.trim());
            if (sr.itemName?.trim()) sItemSet.add(sr.itemName.trim());
          }
          return {
            shiftKey: `${rowKey}__${shiftLabel}`,
            shiftLabel,
            runsCount: sRows.length,
            splitRunsCount: sRows.filter((r) => r.isSplitRun).length,
            operators: Array.from(sOpSet),
            items: Array.from(sItemSet),
            metrics: sMetrics,
            dtPills: sPills,
          };
        });
    }

    machines.push({
      rowKey,
      machineId,
      machineName,
      line,
      isTempMachine,
      runsCount: mRows.length,
      splitRunsCount,
      operators: Array.from(opSet),
      metrics,
      dtPills,
      shifts,
    });
  }

  machines.sort((a, b) => compareYesterdayMachines(a, b, sortKey, sortOrder));
  return machines;
}

function groupSliceBySecondary(
  sliceRows: EnrichedAnalyticsRow[],
  sliceProdRows: ShiftItemProductionRow[],
  sliceQcRows: QcBatchInspection[],
  lookup: CanonicalItemLookup,
  itemGroupById: Map<number, ItemGroup>,
  secondary: Exclude<YesterdaySecondaryGroup, null>,
  parentPath: string,
  includeShiftChildren: boolean,
  resolveItem: ItemMetaResolver,
  sortKey: YesterdaySortKey,
  sortOrder: "asc" | "desc"
): YesterdayLevel2Group[] {
  const buckets = new Map<
    string,
    {
      label: string;
      subLabel?: string;
      orderQty?: number;
      rows: EnrichedAnalyticsRow[];
      prodRows: ShiftItemProductionRow[];
      qcRows: QcBatchInspection[];
    }
  >();

  const getOrCreateBucket = (
    key: string,
    label: string,
    subLabel?: string,
    orderQty?: number
  ) => {
    let b = buckets.get(key);
    if (!b) {
      b = { label, subLabel, orderQty, rows: [], prodRows: [], qcRows: [] };
      buckets.set(key, b);
    } else {
      if (!b.subLabel && subLabel) b.subLabel = subLabel;
      if (b.orderQty === undefined && orderQty !== undefined) b.orderQty = orderQty;
    }
    return b;
  };

  const resolveItemGroupBucketArgs = (
    itemGroupId: number | null | undefined,
    itemGroupName?: string | null
  ): { key: string; label: string; subLabel?: string; orderQty?: number } => {
    const gKey = getItemGroupKey(itemGroupId);
    if (gKey === UNGROUPED_GROUP_KEY) {
      return { key: UNGROUPED_GROUP_KEY, label: "Ungrouped" };
    }
    const gMeta =
      typeof itemGroupId === "number" ? itemGroupById.get(itemGroupId) : undefined;
    return {
      key: gKey,
      label: gMeta?.name || itemGroupName || `Group #${gKey}`,
      subLabel: gMeta?.clientName || undefined,
      orderQty: gMeta?.orderQty && gMeta.orderQty > 0 ? gMeta.orderQty : undefined,
    };
  };

  for (const r of sliceRows) {
    if (secondary === "line") {
      const line = (r.line || "Unassigned").trim() || "Unassigned";
      getOrCreateBucket(line, line).rows.push(r);
    } else if (secondary === "itemGroup") {
      const itemMeta = resolveItem(r);
      const args = resolveItemGroupBucketArgs(
        itemMeta.itemGroupId,
        itemMeta.itemGroupName
      );
      getOrCreateBucket(args.key, args.label, args.subLabel, args.orderQty).rows.push(r);
    } else {
      const itemMeta = resolveItem(r);
      getOrCreateBucket(itemMeta.key, itemMeta.label, itemMeta.code).rows.push(r);
    }
  }

  // Merge Pre-QC production rows into matching secondary bucket (preserving carryover-only lines/items/groups)
  for (const p of sliceProdRows) {
    const qty = Math.max(0, Number(p.totalProduction) || 0);
    if (qty <= 0) continue;
    if (secondary === "line") {
      const line = (p.line || "Unassigned").trim() || "Unassigned";
      getOrCreateBucket(line, line).prodRows.push(p);
    } else if (secondary === "itemGroup") {
      const resolved = resolveCanonicalItem(
        { itemId: p.itemId, itemKey: p.itemKey, itemCode: p.itemCode, itemName: p.itemName },
        lookup
      );
      const args = resolveItemGroupBucketArgs(
        resolved?.itemGroupId,
        resolved?.itemGroupName
      );
      getOrCreateBucket(args.key, args.label, args.subLabel, args.orderQty).prodRows.push(p);
    } else {
      const meta = resolveCanonicalKeyFromProdOrQc(p, lookup);
      if (!meta) continue;
      getOrCreateBucket(meta.key, meta.label, meta.code || undefined).prodRows.push(p);
    }
  }

  // Attach completed QC rows strictly into matching buckets
  for (const q of sliceQcRows) {
    if ((q.status || "").trim().toLowerCase() !== "completed") continue;
    if (secondary === "line") {
      const line = (q.line || "Unassigned").trim() || "Unassigned";
      const existing = buckets.get(line);
      if (existing) existing.qcRows.push(q);
    } else if (secondary === "itemGroup") {
      const resolved = resolveCanonicalItem(
        { itemId: q.itemId, itemKey: q.itemKey, itemCode: q.itemCode, itemName: q.itemName },
        lookup
      );
      const args = resolveItemGroupBucketArgs(
        resolved?.itemGroupId,
        resolved?.itemGroupName
      );
      const existing = buckets.get(args.key);
      if (existing) existing.qcRows.push(q);
    } else {
      const meta = resolveCanonicalKeyFromProdOrQc(q, lookup);
      if (!meta) continue;
      const existing = buckets.get(meta.key);
      if (existing) existing.qcRows.push(q);
    }
  }

  const entries = Array.from(buckets.entries()).sort(([kA, vA], [kB, vB]) => {
    if (secondary === "line") {
      return compareLineNames(vA.label, vB.label);
    }
    if (secondary === "itemGroup") {
      if (kA === UNGROUPED_GROUP_KEY && kB !== UNGROUPED_GROUP_KEY) return 1;
      if (kB === UNGROUPED_GROUP_KEY && kA !== UNGROUPED_GROUP_KEY) return -1;
      return vA.label.localeCompare(vB.label);
    }
    if (kA === NO_ITEM_GROUP_KEY && kB !== NO_ITEM_GROUP_KEY) return 1;
    if (kB === NO_ITEM_GROUP_KEY && kA !== NO_ITEM_GROUP_KEY) return -1;
    return vA.label.localeCompare(vB.label);
  });

  return entries.map(([key, entry]) => {
    const groupKey = `${parentPath}__${secondary}:${key}`;
    const metrics = calculateOeeMetrics(entry.rows);
    const dtPills = buildDtBreakdownPills(
      metrics.breakdownTotals,
      metrics.plannedMinutes
    );
    const machines = buildLeafMachineRows(
      entry.rows,
      groupKey,
      includeShiftChildren,
      sortKey,
      sortOrder
    );
    const production = summarizeGroupProduction(
      entry.prodRows,
      entry.qcRows,
      lookup
    );
    return {
      groupKey,
      groupType: secondary,
      label: entry.label,
      subLabel: entry.subLabel,
      orderQty: entry.orderQty,
      runsCount: entry.rows.length,
      metrics,
      dtPills,
      production,
      machines,
    };
  });
}

export function buildYesterdayTree(params: {
  enrichedRows: EnrichedAnalyticsRow[];
  itemProduction?: ShiftItemProductionRow[];
  qcInspections?: QcBatchInspection[];
  masterItems?: ItemMaster[];
  itemGroups?: ItemGroup[];
  groupByShift: boolean;
  groupBySecondary: YesterdaySecondaryGroup;
  resolveItem?: ItemMetaResolver;
  sortKey: YesterdaySortKey;
  sortOrder: "asc" | "desc";
}): YesterdayLevel1Group[] {
  const {
    enrichedRows,
    itemProduction = [],
    qcInspections = [],
    masterItems = [],
    itemGroups = [],
    groupByShift,
    groupBySecondary,
    resolveItem: passedResolveItem,
    sortKey,
    sortOrder,
  } = params;

  const hasProdRows = itemProduction.some(
    (p) => Math.max(0, Number(p.totalProduction) || 0) > 0
  );
  if (enrichedRows.length === 0 && !hasProdRows) return [];

  const itemGroupById = new Map<number, ItemGroup>();
  for (const g of itemGroups) {
    if (g && typeof g.id === "number") itemGroupById.set(g.id, g);
  }

  const lookup = buildCanonicalItemLookup(masterItems, itemProduction, itemGroups);
  const resolveItem =
    passedResolveItem ||
    createItemMetaResolver(masterItems, itemProduction, itemGroups);
  const completedQc = qcInspections.filter(
    (q) =>
      (q.status || "").trim().toLowerCase() === "completed" &&
      (Number(q.inspectedQty) || 0) > 0
  );

  const includeShiftChildren = !groupByShift;

  // Case 1: 0 Levels (Flat)
  if (!groupByShift && groupBySecondary === null) {
    const metrics = calculateOeeMetrics(enrichedRows);
    const dtPills = buildDtBreakdownPills(
      metrics.breakdownTotals,
      metrics.plannedMinutes
    );
    const machines = buildLeafMachineRows(
      enrichedRows,
      "flat",
      true,
      sortKey,
      sortOrder
    );
    const production = summarizeGroupProduction(
      itemProduction,
      completedQc,
      lookup
    );
    return [
      {
        groupKey: "__all__",
        groupType: "flat",
        label: "All Machines",
        runsCount: enrichedRows.length,
        metrics,
        dtPills,
        production,
        subGroups: [],
        machines,
      },
    ];
  }

  // Case 2: Shifts at Level 1 (Shift only OR Shift -> Line / Shift -> Item)
  if (groupByShift) {
    const byShift = new Map<
      string,
      {
        rows: EnrichedAnalyticsRow[];
        prodRows: ShiftItemProductionRow[];
        qcRows: QcBatchInspection[];
      }
    >();
    const ensureShift = (sLabel: string) => {
      let bucket = byShift.get(sLabel);
      if (!bucket) {
        bucket = { rows: [], prodRows: [], qcRows: [] };
        byShift.set(sLabel, bucket);
      }
      return bucket;
    };

    for (const r of enrichedRows) {
      ensureShift(getShortShiftLabel(r.shift)).rows.push(r);
    }
    for (const p of itemProduction) {
      if (Math.max(0, Number(p.totalProduction) || 0) <= 0) continue;
      ensureShift(getShortShiftLabel(p.shift)).prodRows.push(p);
    }
    for (const q of completedQc) {
      const sLabel = getShortShiftLabel(q.shift);
      const bucket = byShift.get(sLabel);
      if (bucket) bucket.qcRows.push(q);
    }

    const shiftEntries = Array.from(byShift.entries()).sort(([a], [b]) => {
      const rankDiff = getShiftSortRank(a) - getShiftSortRank(b);
      return rankDiff !== 0 ? rankDiff : a.localeCompare(b);
    });

    return shiftEntries.map(([shiftLabel, bucket]) => {
      const groupKey = `shift:${shiftLabel}`;
      const metrics = calculateOeeMetrics(bucket.rows);
      const dtPills = buildDtBreakdownPills(
        metrics.breakdownTotals,
        metrics.plannedMinutes
      );
      const production = summarizeGroupProduction(
        bucket.prodRows,
        bucket.qcRows,
        lookup
      );

      if (groupBySecondary) {
        const subGroups = groupSliceBySecondary(
          bucket.rows,
          bucket.prodRows,
          bucket.qcRows,
          lookup,
          itemGroupById,
          groupBySecondary,
          groupKey,
          false,
          resolveItem,
          sortKey,
          sortOrder
        );
        return {
          groupKey,
          groupType: "shift",
          label: shiftLabel,
          runsCount: bucket.rows.length,
          metrics,
          dtPills,
          production,
          subGroups,
          machines: [],
        };
      }

      const machines = buildLeafMachineRows(
        bucket.rows,
        groupKey,
        false,
        sortKey,
        sortOrder
      );
      return {
        groupKey,
        groupType: "shift",
        label: shiftLabel,
        runsCount: bucket.rows.length,
        metrics,
        dtPills,
        production,
        subGroups: [],
        machines,
      };
    });
  }

  // Case 3: Single Secondary Level (Line only OR Item only OR Item Group only)
  const secondary = groupBySecondary!;
  const groups = groupSliceBySecondary(
    enrichedRows,
    itemProduction,
    completedQc,
    lookup,
    itemGroupById,
    secondary,
    "root",
    includeShiftChildren,
    resolveItem,
    sortKey,
    sortOrder
  );

  return groups.map((g) => ({
    groupKey: g.groupKey,
    groupType: g.groupType,
    label: g.label,
    subLabel: g.subLabel,
    orderQty: g.orderQty,
    runsCount: g.runsCount,
    metrics: g.metrics,
    dtPills: g.dtPills,
    production: g.production,
    subGroups: [],
    machines: g.machines,
  }));
}

export function getYesterdayGroupByButtonLabel(
  groupByShift: boolean,
  groupBySecondary: YesterdaySecondaryGroup
): string {
  if (groupByShift && groupBySecondary === "line") return "Group by: Shift → Line";
  if (groupByShift && groupBySecondary === "item") return "Group by: Shift → Item";
  if (groupByShift && groupBySecondary === "itemGroup")
    return "Group by: Shift → Item Group";
  if (groupByShift && groupBySecondary === null) return "Group by: Shift";
  if (!groupByShift && groupBySecondary === "line") return "Group by: Line";
  if (!groupByShift && groupBySecondary === "item") return "Group by: Item";
  if (!groupByShift && groupBySecondary === "itemGroup")
    return "Group by: Item Group";
  return "Group by: None";
}
