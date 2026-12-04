import { BreakdownMinutes, MachineShiftRow } from "@/types";
import { BreakdownKey } from "@/services/downtimePalette";
import {
  allocateMergedSplitGroup,
  extractCombinedSplitTotals,
  isMergedSplitGroup,
  round2,
} from "@/lib/splitAllocation";
import {
  calculateMachineGroupTimeBalance,
  calculateTotalBreakdown,
} from "@/services/storageService";

export const BALANCE_BUFFER_MINUTES = 2.0;

export const BD_FIELD_KEYS = [
  "bdNoDisc",
  "bdChange",
  "bdToolFixing",
  "bdPower",
  "bdOperator",
  "bdMachine",
  "bdFixProg",
  "bdRework",
  "bdMisc",
] as const;

export type BdFieldKey = (typeof BD_FIELD_KEYS)[number];

export const BD_UI_TO_BUFFER_KEY: Record<BreakdownKey, BdFieldKey> = {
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

export const BD_BUFFER_TO_UI_KEY: Record<BdFieldKey, BreakdownKey> = {
  bdNoDisc: "noDisc",
  bdChange: "change",
  bdToolFixing: "toolFixing",
  bdPower: "power",
  bdOperator: "operator",
  bdMachine: "machineBreakdown",
  bdFixProg: "fixProgSettings",
  bdRework: "rework",
  bdMisc: "miscellaneous",
};

export const BD_FIELD_LABELS: Record<BdFieldKey, string> = {
  bdNoDisc: "NO/DISC",
  bdChange: "TOOL CHANGE",
  bdToolFixing: "TOOL FIXING",
  bdPower: "POWER",
  bdOperator: "OPERATOR",
  bdMachine: "BREAK DOWN",
  bdFixProg: "FIX/PROG",
  bdRework: "REWORK",
  bdMisc: "MISC.",
};

export interface TimeBufferInput {
  workingMinutes: number;
  prodMinutes: number;
  breakdowns: Record<BdFieldKey, number>;
  lastEditedBdField?: BdFieldKey | null;
}

export interface TimeBufferResult {
  applied: boolean;
  targetField: BdFieldKey | null;
  delta: number;
  balance: number;
  breakdowns: Record<BdFieldKey, number>;
}

export function toBufferBreakdowns(
  bd?: Partial<BreakdownMinutes> | null
): Record<BdFieldKey, number> {
  return {
    bdNoDisc: Math.max(0, round2(Number(bd?.noDisc) || 0)),
    bdChange: Math.max(0, round2(Number(bd?.change) || 0)),
    bdToolFixing: Math.max(0, round2(Number(bd?.toolFixing) || 0)),
    bdPower: Math.max(0, round2(Number(bd?.power) || 0)),
    bdOperator: Math.max(0, round2(Number(bd?.operator) || 0)),
    bdMachine: Math.max(0, round2(Number(bd?.machineBreakdown) || 0)),
    bdFixProg: Math.max(0, round2(Number(bd?.fixProgSettings) || 0)),
    bdRework: Math.max(0, round2(Number(bd?.rework) || 0)),
    bdMisc: Math.max(0, round2(Number(bd?.miscellaneous) || 0)),
  };
}

export function fromBufferBreakdowns(
  buf: Record<BdFieldKey, number>
): BreakdownMinutes {
  return {
    noDisc: Math.max(0, round2(buf.bdNoDisc)),
    change: Math.max(0, round2(buf.bdChange)),
    toolFixing: Math.max(0, round2(buf.bdToolFixing)),
    power: Math.max(0, round2(buf.bdPower)),
    operator: Math.max(0, round2(buf.bdOperator)),
    machineBreakdown: Math.max(0, round2(buf.bdMachine)),
    fixProgSettings: Math.max(0, round2(buf.bdFixProg)),
    rework: Math.max(0, round2(buf.bdRework)),
    miscellaneous: Math.max(0, round2(buf.bdMisc)),
  };
}

function normalizeBufferBreakdowns(
  breakdowns: Record<BdFieldKey, number>
): Record<BdFieldKey, number> {
  return {
    bdNoDisc: Math.max(0, round2(Number(breakdowns.bdNoDisc) || 0)),
    bdChange: Math.max(0, round2(Number(breakdowns.bdChange) || 0)),
    bdToolFixing: Math.max(0, round2(Number(breakdowns.bdToolFixing) || 0)),
    bdPower: Math.max(0, round2(Number(breakdowns.bdPower) || 0)),
    bdOperator: Math.max(0, round2(Number(breakdowns.bdOperator) || 0)),
    bdMachine: Math.max(0, round2(Number(breakdowns.bdMachine) || 0)),
    bdFixProg: Math.max(0, round2(Number(breakdowns.bdFixProg) || 0)),
    bdRework: Math.max(0, round2(Number(breakdowns.bdRework) || 0)),
    bdMisc: Math.max(0, round2(Number(breakdowns.bdMisc) || 0)),
  };
}

/**
 * Pure ±2.0 minute time balance buffer resolver.
 * Never alters negative totals into negative downtime, and returns
 * a fresh breakdowns object without mutating the input.
 */
export function applyTwoMinuteBalanceBuffer(
  input: TimeBufferInput
): TimeBufferResult {
  const normalized = normalizeBufferBreakdowns(input.breakdowns);
  const totalBd = round2(
    BD_FIELD_KEYS.reduce((sum, key) => sum + normalized[key], 0)
  );
  const safeWorking = Math.max(0, round2(Number(input.workingMinutes) || 0));
  const safeProd = Math.max(0, round2(Number(input.prodMinutes) || 0));
  const balance = round2(safeWorking - safeProd - totalBd);

  if (balance === 0 || Math.abs(balance) > BALANCE_BUFFER_MINUTES) {
    return {
      applied: false,
      targetField: null,
      delta: 0,
      balance,
      breakdowns: normalized,
    };
  }

  let targetField: BdFieldKey | null = null;
  const preferred = input.lastEditedBdField ?? null;

  if (balance > 0) {
    // Shortfall up to +2.0m: add into last edited >0, else largest >0, else bdMisc
    if (preferred && normalized[preferred] > 0) {
      targetField = preferred;
    } else {
      let maxKey: BdFieldKey | null = null;
      let maxVal = 0;
      for (const key of BD_FIELD_KEYS) {
        if (normalized[key] > maxVal) {
          maxVal = normalized[key];
          maxKey = key;
        }
      }
      targetField = maxKey ?? "bdMisc";
    }
  } else {
    // Slight over-entry down to -2.0m: subtract from last edited >= |balance|, else largest >= |balance|
    const absBal = round2(Math.abs(balance));
    if (preferred && round2(normalized[preferred] - absBal) >= 0) {
      targetField = preferred;
    } else {
      let maxKey: BdFieldKey | null = null;
      let maxVal = -1;
      for (const key of BD_FIELD_KEYS) {
        if (round2(normalized[key] - absBal) >= 0 && normalized[key] > maxVal) {
          maxVal = normalized[key];
          maxKey = key;
        }
      }
      targetField = maxKey;
    }
  }

  if (!targetField) {
    return {
      applied: false,
      targetField: null,
      delta: 0,
      balance,
      breakdowns: normalized,
    };
  }

  const nextVal = Math.max(0, round2(normalized[targetField] + balance));
  return {
    applied: true,
    targetField,
    delta: balance,
    balance,
    breakdowns: {
      ...normalized,
      [targetField]: nextVal,
    },
  };
}

/**
 * Read-only preview helper using identical target-selection rules for live badges.
 */
export function previewTwoMinuteBuffer(
  input: TimeBufferInput
): TimeBufferResult {
  return applyTwoMinuteBalanceBuffer(input);
}

/**
 * Tracking key for recording the last edited breakdown field per row or Merged-DT group.
 */
export function getRowBdTrackKey(
  row: Pick<MachineShiftRow, "id" | "machineId" | "runNo" | "isTempMachine">,
  isMergedGroup: boolean
): string {
  if (isMergedGroup) {
    const isTemp = Boolean(row.isTempMachine || row.machineId?.startsWith("temp_"));
    return `merged::${row.machineId}::${isTemp ? "temp" : "perm"}`;
  }
  return row.id || `${row.machineId}_r${row.runNo || 1}`;
}

function isUntouchedBufferRow(r: MachineShiftRow): boolean {
  return (
    (Number(r.actualOutput) || 0) <= 0 &&
    calculateTotalBreakdown(r.breakdown) <= 0 &&
    (Number(r.overtimeMinutes) || 0) <= 0 &&
    !(r.remarks || "").trim()
  );
}

export interface MachineGroupBufferOutcome {
  rows: MachineShiftRow[];
  applied: boolean;
  adjustedCount: number;
  targetField: BdFieldKey | null;
  targetLabel: string | null;
  delta: number;
}

/**
 * Evaluates and (optionally) applies the ±2m balance buffer cleanly to one machine's runs
 * (Single row, Merged-DT split group, or Separate-DT split group).
 */
export function resolveMachineGroupTwoMinuteBuffer(
  machineRuns: MachineShiftRow[],
  baseShiftMinutes: number,
  lastEditedBdByKey?: Record<string, BdFieldKey>
): MachineGroupBufferOutcome {
  if (!machineRuns || machineRuns.length === 0) {
    return {
      rows: machineRuns,
      applied: false,
      adjustedCount: 0,
      targetField: null,
      targetLabel: null,
      delta: 0,
    };
  }

  const machineId = machineRuns[0].machineId;
  const bal = calculateMachineGroupTimeBalance(machineRuns, machineId, baseShiftMinutes);

  if (
    bal.isBalanced ||
    bal.missingCycleTime ||
    bal.isFullTargetBalanced ||
    Math.abs(bal.unaccountedMinutes) > BALANCE_BUFFER_MINUTES
  ) {
    return {
      rows: machineRuns,
      applied: false,
      adjustedCount: 0,
      targetField: null,
      targetLabel: null,
      delta: 0,
    };
  }

  const effectiveBaseMins =
    Number(baseShiftMinutes) ||
    Number(machineRuns[0]?.shiftWorkingMinutes) ||
    465;

  // Case A: Merged-DT multi-run split group
  if (isMergedSplitGroup(machineRuns)) {
    const combined = extractCombinedSplitTotals(machineRuns);
    const groupWorkingMins = round2(effectiveBaseMins + combined.overtimeMinutes);
    const trackKey = getRowBdTrackKey(machineRuns[0], true);
    const bufResult = applyTwoMinuteBalanceBuffer({
      workingMinutes: groupWorkingMins,
      prodMinutes: bal.productionMinutes,
      breakdowns: toBufferBreakdowns({
        noDisc: combined.noDisc,
        change: combined.change,
        toolFixing: combined.toolFixing,
        power: combined.power,
        operator: combined.operator,
        machineBreakdown: combined.machineBreakdown,
        fixProgSettings: combined.fixProgSettings,
        rework: combined.rework,
        miscellaneous: combined.miscellaneous,
      }),
      lastEditedBdField: lastEditedBdByKey?.[trackKey] ?? null,
    });

    if (!bufResult.applied || !bufResult.targetField) {
      return {
        rows: machineRuns,
        applied: false,
        adjustedCount: 0,
        targetField: null,
        targetLabel: null,
        delta: 0,
      };
    }

    const updatedBd = fromBufferBreakdowns(bufResult.breakdowns);
    const allocatedRuns = allocateMergedSplitGroup(
      machineRuns,
      {
        ...combined,
        noDisc: updatedBd.noDisc,
        change: updatedBd.change,
        toolFixing: updatedBd.toolFixing,
        power: updatedBd.power,
        operator: updatedBd.operator,
        machineBreakdown: updatedBd.machineBreakdown,
        fixProgSettings: updatedBd.fixProgSettings,
        rework: updatedBd.rework,
        miscellaneous: updatedBd.miscellaneous,
      },
      effectiveBaseMins
    );

    return {
      rows: allocatedRuns,
      applied: true,
      adjustedCount: allocatedRuns.length,
      targetField: bufResult.targetField,
      targetLabel: BD_FIELD_LABELS[bufResult.targetField],
      delta: bufResult.delta,
    };
  }

  // Case B: Single run OR Separate-DT split runs
  // Skip if all runs are untouched empty ghost rows
  const activeIndices: number[] = [];
  machineRuns.forEach((r, idx) => {
    if (
      !isUntouchedBufferRow(r) ||
      Boolean((r.itemId || "").trim()) ||
      Boolean((r.operatorName || "").trim()) ||
      (Number(r.cycleTime) || 0) > 0
    ) {
      activeIndices.push(idx);
    }
  });
  if (activeIndices.length === 0) {
    return {
      rows: machineRuns,
      applied: false,
      adjustedCount: 0,
      targetField: null,
      targetLabel: null,
      delta: 0,
    };
  }

  // Prioritize runs with an explicit lastEditedBdByKey, then runs with >0 BD, then remaining active runs
  const sortedCandidates = [...activeIndices].sort((aIdx, bIdx) => {
    const rowA = machineRuns[aIdx];
    const rowB = machineRuns[bIdx];
    const hasPrefA = lastEditedBdByKey?.[getRowBdTrackKey(rowA, false)] ? 1 : 0;
    const hasPrefB = lastEditedBdByKey?.[getRowBdTrackKey(rowB, false)] ? 1 : 0;
    if (hasPrefA !== hasPrefB) return hasPrefB - hasPrefA;
    const bdA = calculateTotalBreakdown(rowA.breakdown);
    const bdB = calculateTotalBreakdown(rowB.breakdown);
    return bdB - bdA;
  });

  const groupWorkingMins = bal.shiftMinutes;
  const totalProd = bal.productionMinutes;
  const totalBd = bal.loggedBreakdownMinutes;

  for (const idx of sortedCandidates) {
    const targetRow = machineRuns[idx];
    const rProd = round2((Number(targetRow.actualOutput) || 0) * (Number(targetRow.cycleTime) || 0));
    const rBd = calculateTotalBreakdown(targetRow.breakdown);
    const otherProd = round2(totalProd - rProd);
    const otherBd = round2(totalBd - rBd);
    const effectiveCandidateWorking = round2(groupWorkingMins - otherProd - otherBd);

    const trackKey = getRowBdTrackKey(targetRow, false);
    const bufResult = applyTwoMinuteBalanceBuffer({
      workingMinutes: effectiveCandidateWorking,
      prodMinutes: rProd,
      breakdowns: toBufferBreakdowns(targetRow.breakdown),
      lastEditedBdField: lastEditedBdByKey?.[trackKey] ?? null,
    });

    if (bufResult.applied && bufResult.targetField) {
      const updatedRows = machineRuns.map((r, pos) =>
        pos === idx
          ? {
              ...r,
              breakdown: fromBufferBreakdowns(bufResult.breakdowns),
            }
          : r
      );
      return {
        rows: updatedRows,
        applied: true,
        adjustedCount: 1,
        targetField: bufResult.targetField,
        targetLabel: BD_FIELD_LABELS[bufResult.targetField],
        delta: bufResult.delta,
      };
    }
  }

  return {
    rows: machineRuns,
    applied: false,
    adjustedCount: 0,
    targetField: null,
    targetLabel: null,
    delta: 0,
  };
}
