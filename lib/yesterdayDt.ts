import { DT_CATEGORY_COLORS } from "@/lib/metricColors";
import { buildCanonicalItemKey } from "@/services/storageService";
import {
  BreakdownTotals,
  EnrichedAnalyticsRow,
  OeeMetrics,
  calculateOeeMetrics,
} from "@/services/analyticsEngine";
import { ItemMaster, ShiftItemProductionRow } from "@/types";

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

export type YesterdaySecondaryGroup = "line" | "item" | null;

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

export interface YesterdayLevel2Group {
  groupKey: string;
  groupType: "line" | "item";
  label: string;
  subLabel?: string;
  runsCount: number;
  metrics: OeeMetrics;
  dtPills: DtPillItem[];
  machines: YesterdayLeafMachineRow[];
}

export interface YesterdayLevel1Group {
  groupKey: string;
  groupType: "shift" | "line" | "item" | "flat";
  label: string;
  subLabel?: string;
  runsCount: number;
  metrics: OeeMetrics;
  dtPills: DtPillItem[];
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
}

export type ItemMetaResolver = (row: EnrichedAnalyticsRow) => ResolvedItemMeta;

export function createItemMetaResolver(
  masterItems?: ItemMaster[],
  itemProdRows?: ShiftItemProductionRow[]
): ItemMetaResolver {
  const idMap = new Map<string, ResolvedItemMeta>();
  const nameMap = new Map<string, ResolvedItemMeta>();
  const codeMap = new Map<string, ResolvedItemMeta>();

  for (const it of masterItems || []) {
    const code = (it.itemCode || "").trim();
    const name = (it.itemName || "").trim();
    const key = buildCanonicalItemKey(code, name);
    if (!key) continue;
    const meta: ResolvedItemMeta = {
      key,
      label: name || code || key,
      code: code || undefined,
    };
    if (it.id) idMap.set(it.id.trim().toLowerCase(), meta);
    if (name) nameMap.set(name.toLowerCase(), meta);
    if (code) codeMap.set(code.toLowerCase(), meta);
  }

  for (const p of itemProdRows || []) {
    const code = (p.itemCode || "").trim();
    const name = (p.itemName || "").trim();
    const key = (p.itemKey || buildCanonicalItemKey(code, name))
      .trim()
      .toLowerCase();
    if (!key) continue;
    const meta: ResolvedItemMeta = {
      key,
      label: name || code || key,
      code: code || undefined,
    };
    if (p.itemId && !idMap.has(p.itemId.trim().toLowerCase())) {
      idMap.set(p.itemId.trim().toLowerCase(), meta);
    }
    if (name && !nameMap.has(name.toLowerCase())) {
      nameMap.set(name.toLowerCase(), meta);
    }
    if (code && !codeMap.has(code.toLowerCase())) {
      codeMap.set(code.toLowerCase(), meta);
    }
  }

  return (row: EnrichedAnalyticsRow): ResolvedItemMeta => {
    const rawName = (row.itemName || "").trim();
    const rawId = (row.itemId || "").trim();
    if (!rawName && !rawId) {
      return { key: NO_ITEM_GROUP_KEY, label: NO_ITEM_GROUP_LABEL };
    }
    const nId = rawId.toLowerCase();
    const nName = rawName.toLowerCase();
    const matched =
      (nId && (idMap.get(nId) || codeMap.get(nId))) ||
      (nName && (nameMap.get(nName) || codeMap.get(nName)));
    if (matched) return matched;
    const key =
      buildCanonicalItemKey(undefined, rawName) ||
      buildCanonicalItemKey(rawId, undefined) ||
      NO_ITEM_GROUP_KEY;
    if (key === NO_ITEM_GROUP_KEY) {
      return { key: NO_ITEM_GROUP_KEY, label: NO_ITEM_GROUP_LABEL };
    }
    return { key, label: rawName || rawId };
  };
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
  secondary: Exclude<YesterdaySecondaryGroup, null>,
  parentPath: string,
  includeShiftChildren: boolean,
  resolveItem: ItemMetaResolver,
  sortKey: YesterdaySortKey,
  sortOrder: "asc" | "desc"
): YesterdayLevel2Group[] {
  const buckets = new Map<
    string,
    { label: string; subLabel?: string; rows: EnrichedAnalyticsRow[] }
  >();

  for (const r of sliceRows) {
    if (secondary === "line") {
      const line = (r.line || "Unassigned").trim() || "Unassigned";
      const existing = buckets.get(line);
      if (existing) existing.rows.push(r);
      else buckets.set(line, { label: line, rows: [r] });
    } else {
      const itemMeta = resolveItem(r);
      const existing = buckets.get(itemMeta.key);
      if (existing) existing.rows.push(r);
      else {
        buckets.set(itemMeta.key, {
          label: itemMeta.label,
          subLabel: itemMeta.code,
          rows: [r],
        });
      }
    }
  }

  const entries = Array.from(buckets.entries()).sort(([kA, vA], [kB, vB]) => {
    if (secondary === "line") {
      return compareLineNames(vA.label, vB.label);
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
    return {
      groupKey,
      groupType: secondary,
      label: entry.label,
      subLabel: entry.subLabel,
      runsCount: entry.rows.length,
      metrics,
      dtPills,
      machines,
    };
  });
}

export function buildYesterdayTree(params: {
  enrichedRows: EnrichedAnalyticsRow[];
  groupByShift: boolean;
  groupBySecondary: YesterdaySecondaryGroup;
  resolveItem: ItemMetaResolver;
  sortKey: YesterdaySortKey;
  sortOrder: "asc" | "desc";
}): YesterdayLevel1Group[] {
  const {
    enrichedRows,
    groupByShift,
    groupBySecondary,
    resolveItem,
    sortKey,
    sortOrder,
  } = params;

  if (enrichedRows.length === 0) return [];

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
    return [
      {
        groupKey: "__all__",
        groupType: "flat",
        label: "All Machines",
        runsCount: enrichedRows.length,
        metrics,
        dtPills,
        subGroups: [],
        machines,
      },
    ];
  }

  // Case 2: Shifts at Level 1 (Shift only OR Shift -> Line / Shift -> Item)
  if (groupByShift) {
    const byShift = new Map<string, EnrichedAnalyticsRow[]>();
    for (const r of enrichedRows) {
      const sLabel = getShortShiftLabel(r.shift);
      const list = byShift.get(sLabel) || [];
      list.push(r);
      byShift.set(sLabel, list);
    }

    const shiftEntries = Array.from(byShift.entries()).sort(([a], [b]) => {
      const rankDiff = getShiftSortRank(a) - getShiftSortRank(b);
      return rankDiff !== 0 ? rankDiff : a.localeCompare(b);
    });

    return shiftEntries.map(([shiftLabel, sRows]) => {
      const groupKey = `shift:${shiftLabel}`;
      const metrics = calculateOeeMetrics(sRows);
      const dtPills = buildDtBreakdownPills(
        metrics.breakdownTotals,
        metrics.plannedMinutes
      );

      if (groupBySecondary) {
        const subGroups = groupSliceBySecondary(
          sRows,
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
          runsCount: sRows.length,
          metrics,
          dtPills,
          subGroups,
          machines: [],
        };
      }

      const machines = buildLeafMachineRows(
        sRows,
        groupKey,
        false,
        sortKey,
        sortOrder
      );
      return {
        groupKey,
        groupType: "shift",
        label: shiftLabel,
        runsCount: sRows.length,
        metrics,
        dtPills,
        subGroups: [],
        machines,
      };
    });
  }

  // Case 3: Single Secondary Level (Line only OR Item only)
  const secondary = groupBySecondary!;
  const groups = groupSliceBySecondary(
    enrichedRows,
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
    runsCount: g.runsCount,
    metrics: g.metrics,
    dtPills: g.dtPills,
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
  if (groupByShift && groupBySecondary === null) return "Group by: Shift";
  if (!groupByShift && groupBySecondary === "line") return "Group by: Line";
  if (!groupByShift && groupBySecondary === "item") return "Group by: Item";
  return "Group by: None";
}
