import { DT_CATEGORY_COLORS } from "@/lib/metricColors";
import {
  BreakdownTotals,
  EnrichedAnalyticsRow,
  OeeMetrics,
  calculateOeeMetrics,
} from "@/services/analyticsEngine";

export type YesterdaySortKey =
  | "machine"
  | "target"
  | "actual"
  | "good"
  | "downtime"
  | "availability"
  | "productivity"
  | "quality"
  | "oee";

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

export interface YesterdayMachineRow {
  rowKey: string;
  machineId: string;
  machineName: string;
  line: string;
  isTempMachine: boolean;
  runsCount: number;
  splitRunsCount: number;
  metrics: OeeMetrics;
  dtPills: DtPillItem[];
  shifts: YesterdayShiftSubRow[];
}

export interface YesterdayLineGroup {
  line: string;
  machines: YesterdayMachineRow[];
  metrics: OeeMetrics;
  dtPills: DtPillItem[];
}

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

export function compareYesterdayMachines(
  a: YesterdayMachineRow,
  b: YesterdayMachineRow,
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

export function buildYesterdayLineGroups(
  enrichedRows: EnrichedAnalyticsRow[],
  sortKey: YesterdaySortKey,
  sortOrder: "asc" | "desc"
): YesterdayLineGroup[] {
  const byLine = new Map<string, EnrichedAnalyticsRow[]>();
  for (const r of enrichedRows) {
    const line = (r.line || "Unassigned").trim() || "Unassigned";
    const list = byLine.get(line) || [];
    list.push(r);
    byLine.set(line, list);
  }

  const lineNames = Array.from(byLine.keys()).sort(compareLineNames);
  const groups: YesterdayLineGroup[] = [];

  for (const line of lineNames) {
    const lineRows = byLine.get(line) || [];
    const byMachine = new Map<string, EnrichedAnalyticsRow[]>();

    for (const r of lineRows) {
      const mId = (r.machineId || r.machineName || "Unknown").trim();
      const list = byMachine.get(mId) || [];
      list.push(r);
      byMachine.set(mId, list);
    }

    const machines: YesterdayMachineRow[] = [];
    for (const [machineId, mRows] of byMachine.entries()) {
      const first = mRows[0];
      const machineName = (first?.machineName || machineId).trim();
      const isTempMachine = mRows.some((r) => Boolean(r.isTempMachine));
      const metrics = calculateOeeMetrics(mRows);
      const dtPills = buildDtBreakdownPills(
        metrics.breakdownTotals,
        metrics.plannedMinutes
      );
      const splitRunsCount = mRows.filter((r) => r.isSplitRun).length;

      // Group per shift
      const byShift = new Map<string, EnrichedAnalyticsRow[]>();
      for (const r of mRows) {
        const sLabel = getShortShiftLabel(r.shift);
        const sList = byShift.get(sLabel) || [];
        sList.push(r);
        byShift.set(sLabel, sList);
      }

      const shifts: YesterdayShiftSubRow[] = Array.from(byShift.entries())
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
          const opSet = new Set<string>();
          const itemSet = new Set<string>();
          for (const sr of sRows) {
            if (sr.operatorName?.trim()) opSet.add(sr.operatorName.trim());
            if (sr.itemName?.trim()) itemSet.add(sr.itemName.trim());
          }
          return {
            shiftKey: `${line}__${machineId}__${shiftLabel}`,
            shiftLabel,
            runsCount: sRows.length,
            splitRunsCount: sRows.filter((r) => r.isSplitRun).length,
            operators: Array.from(opSet),
            items: Array.from(itemSet),
            metrics: sMetrics,
            dtPills: sPills,
          };
        });

      machines.push({
        rowKey: `${line}__${machineId}`,
        machineId,
        machineName,
        line,
        isTempMachine,
        runsCount: mRows.length,
        splitRunsCount,
        metrics,
        dtPills,
        shifts,
      });
    }

    machines.sort((a, b) =>
      compareYesterdayMachines(a, b, sortKey, sortOrder)
    );

    const lineMetrics = calculateOeeMetrics(lineRows);
    const linePills = buildDtBreakdownPills(
      lineMetrics.breakdownTotals,
      lineMetrics.plannedMinutes
    );

    groups.push({
      line,
      machines,
      metrics: lineMetrics,
      dtPills: linePills,
    });
  }

  return groups;
}
