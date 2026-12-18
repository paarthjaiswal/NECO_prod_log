"use client";

import React, { useState, useEffect, useMemo, useCallback, useRef } from "react";
import {
  CheckCircle2,
  AlertTriangle,
  Wrench,
  ArrowLeft,
  ArrowRight,
  Plus,
  Minus,
  Lock,
  UserPlus,
  PackagePlus,
  Edit2,
  X,
  Check,
  Search,
  Package,
  History,
  ArrowLeftRight,
} from "lucide-react";
import {
  BreakdownKey,
  BD_KEYS,
  DOWNTIME_PALETTE,
  TOTAL_DOWNTIME_THEME,
} from "@/services/downtimePalette";
import { getDtCategoryColor } from "@/lib/metricColors";
import { ENFORCE_SHIFT_TIME_LOCKS } from "@/lib/editLockConfig";
import { parseOperationsList } from "@/lib/itemOperations";
import {
  MachineShiftRow,
  MasterDataState,
  ShiftType,
  ShiftLockInfo,
  MachineMaster,
  ShiftItemProductionRow,
} from "@/types";
import { ShiftProductionSection } from "./ShiftProductionSection";
import { ShiftInchargeBar } from "./ShiftInchargeBar";
import { SupervisorRequiredModal } from "./SupervisorRequiredModal";
import {
  calculateEfficiency,
  calculateTotalBreakdown,
  calculateShiftTimeBalance,
  calculateMachineGroupTimeBalance,
  calculateSplitRowSuggestedStd,
  recalculateMachineGroupStdOutputs,
  calculateDowntimePct,
  getOperationsForItem,
  getUniqueItems,
  resolveMachineItemTarget,
  normalizeOperationLabel,
} from "@/services/storageService";
import {
  addOperatorMaster,
  getPreviousSameShiftMachineSetup,
  upsertItemMaster,
  upsertMachineMaster,
  upsertMachineItemCycleTime,
} from "@/actions/shiftActions";
import {
  allocateMergedSplitGroup,
  extractCombinedSplitTotals,
  isMergedSplitGroup,
  round2,
} from "@/lib/splitAllocation";
import {
  BdFieldKey,
  BD_UI_TO_BUFFER_KEY,
  getRowBdTrackKey,
  resolveMachineGroupTwoMinuteBuffer,
} from "@/lib/timeBuffer";
import { useFeedback } from "@/context/FeedbackContext";
import { detectPwaModeClient } from "./PwaRegistrar";
import { useOptionalDashboardShell } from "./DashboardShellContext";
import { formatDisplayDate } from "@/lib/dateFormat";
import { Spinner } from "@/components/LoadingIndicators";

export const PRODUCTION_STEP_ID = "__SHIFT_PRODUCTION__";

export interface OperatorKioskProps {
  masterData: MasterDataState;
  rows: MachineShiftRow[];
  selectedDate: string;
  selectedShift: ShiftType;
  selectedLine: string;
  onSaveMachine: (updatedRow: MachineShiftRow, autoBalancedCount?: number) => void;
  onSaveMachineRuns?: (updatedRuns: MachineShiftRow[], autoBalancedCount?: number) => void;
  shiftItemTotals?: ShiftItemProductionRow[];
  onShiftItemTotalsChange?: (totals: ShiftItemProductionRow[]) => void;
  onSaveShiftItemProduction?: (totals: ShiftItemProductionRow[]) => Promise<void> | void;
  shiftInchargeName?: string;
  savedShiftInchargeName?: string;
  onChangeShiftInchargeName?: (name: string) => void;
  onSaveShiftIncharge?: (name?: string) => Promise<void> | void;
  isSavingIncharge?: boolean;
  isShiftLoading?: boolean;
  onRefreshMasterData?: () => Promise<void>;
  onRowsChange?: (rows: MachineShiftRow[]) => void;
  isSaving?: boolean;
  selectedMachineId?: string | null;
  onSelectMachine?: (machineId: string | null, runNo?: number) => void;
  onSelectMachineId?: (machineId: string | null, runNo?: number) => void;
  initialRunNo?: number;
  keepRouteOnSupervisorBlock?: boolean;
  returnTab?: string | null;
  onReturnBack?: () => void;
  isAdmin?: boolean;
  isReadOnly?: boolean;
  isShiftLocked?: boolean;
  shiftLock?: ShiftLockInfo;
  isPwaMode?: boolean;
}

interface BreakdownMeta {
  key: BreakdownKey;
  label: string;
  sublabel: string;
  step1: number;
  step2: number;
  badgeBg: string;
  cardBorder: string;
  dotBg: string;
}

const BD_CONFIG: BreakdownMeta[] = [
  {
    key: "noDisc",
    label: DOWNTIME_PALETTE.noDisc.shortLabel,
    sublabel: DOWNTIME_PALETTE.noDisc.sublabel,
    step1: 5,
    step2: 15,
    badgeBg: DOWNTIME_PALETTE.noDisc.pillClass,
    cardBorder: DOWNTIME_PALETTE.noDisc.cardBorderClass,
    dotBg: DOWNTIME_PALETTE.noDisc.dotBgClass,
  },
  {
    key: "change",
    label: DOWNTIME_PALETTE.change.shortLabel,
    sublabel: DOWNTIME_PALETTE.change.sublabel,
    step1: 10,
    step2: 20,
    badgeBg: DOWNTIME_PALETTE.change.pillClass,
    cardBorder: DOWNTIME_PALETTE.change.cardBorderClass,
    dotBg: DOWNTIME_PALETTE.change.dotBgClass,
  },
  {
    key: "toolFixing",
    label: DOWNTIME_PALETTE.toolFixing.shortLabel,
    sublabel: DOWNTIME_PALETTE.toolFixing.sublabel,
    step1: 10,
    step2: 20,
    badgeBg: DOWNTIME_PALETTE.toolFixing.pillClass,
    cardBorder: DOWNTIME_PALETTE.toolFixing.cardBorderClass,
    dotBg: DOWNTIME_PALETTE.toolFixing.dotBgClass,
  },
  {
    key: "power",
    label: DOWNTIME_PALETTE.power.shortLabel,
    sublabel: DOWNTIME_PALETTE.power.sublabel,
    step1: 15,
    step2: 30,
    badgeBg: DOWNTIME_PALETTE.power.pillClass,
    cardBorder: DOWNTIME_PALETTE.power.cardBorderClass,
    dotBg: DOWNTIME_PALETTE.power.dotBgClass,
  },
  {
    key: "operator",
    label: DOWNTIME_PALETTE.operator.shortLabel,
    sublabel: DOWNTIME_PALETTE.operator.sublabel,
    step1: 5,
    step2: 15,
    badgeBg: DOWNTIME_PALETTE.operator.pillClass,
    cardBorder: DOWNTIME_PALETTE.operator.cardBorderClass,
    dotBg: DOWNTIME_PALETTE.operator.dotBgClass,
  },
  {
    key: "machineBreakdown",
    label: DOWNTIME_PALETTE.machineBreakdown.shortLabel,
    sublabel: DOWNTIME_PALETTE.machineBreakdown.sublabel,
    step1: 15,
    step2: 30,
    badgeBg: DOWNTIME_PALETTE.machineBreakdown.pillClass,
    cardBorder: DOWNTIME_PALETTE.machineBreakdown.cardBorderClass,
    dotBg: DOWNTIME_PALETTE.machineBreakdown.dotBgClass,
  },
  {
    key: "fixProgSettings",
    label: DOWNTIME_PALETTE.fixProgSettings.shortLabel,
    sublabel: DOWNTIME_PALETTE.fixProgSettings.sublabel,
    step1: 5,
    step2: 15,
    badgeBg: DOWNTIME_PALETTE.fixProgSettings.pillClass,
    cardBorder: DOWNTIME_PALETTE.fixProgSettings.cardBorderClass,
    dotBg: DOWNTIME_PALETTE.fixProgSettings.dotBgClass,
  },
  {
    key: "rework",
    label: DOWNTIME_PALETTE.rework.shortLabel,
    sublabel: DOWNTIME_PALETTE.rework.sublabel,
    step1: 5,
    step2: 15,
    badgeBg: DOWNTIME_PALETTE.rework.pillClass,
    cardBorder: DOWNTIME_PALETTE.rework.cardBorderClass,
    dotBg: DOWNTIME_PALETTE.rework.dotBgClass,
  },
  {
    key: "miscellaneous",
    label: DOWNTIME_PALETTE.miscellaneous.shortLabel,
    sublabel: DOWNTIME_PALETTE.miscellaneous.sublabel,
    step1: 5,
    step2: 15,
    badgeBg: DOWNTIME_PALETTE.miscellaneous.pillClass,
    cardBorder: DOWNTIME_PALETTE.miscellaneous.cardBorderClass,
    dotBg: DOWNTIME_PALETTE.miscellaneous.dotBgClass,
  },
];

const REMARKS_CHIPS = [
  "Tool wear insert changed",
  "Setup / program delay",
  "Feeder / power trip",
  "Operator tea / lunch break",
  "Disc shortage / waiting material",
  "Maintenance checked spindle",
];

type JobSetupFieldKey = "operator" | "item" | "operation" | "cycleTime";
type SaveMode = "save" | "save_and_next";

interface MissingFieldEntry {
  key: JobSetupFieldKey;
  label: string;
}

interface RunMissingFields {
  runNo: number;
  fields: MissingFieldEntry[];
}

interface MissingFieldsWarningState {
  machineName: string;
  isMultiRun: boolean;
  runs: RunMissingFields[];
}

interface PendingSaveIntent {
  mode: SaveMode;
  warning: MissingFieldsWarningState;
}

/**
 * Detects full-shift downtime where actual output is 0 and total logged DT across
 * all 7 categories already covers (or is within the ±2m auto-balance buffer of)
 * the effective shift target minutes (465m, 375m, + overtime, or split total).
 */
function isFullShiftDowntime(
  runsToSave: MachineShiftRow[],
  fallbackWorkingMinutes?: number
): boolean {
  if (!runsToSave || runsToSave.length === 0) return false;

  const isMerged = runsToSave.length >= 2 && isMergedSplitGroup(runsToSave);
  if (isMerged) {
    const combined = extractCombinedSplitTotals(runsToSave);
    const totalActual = runsToSave.reduce(
      (sum, r) => sum + Math.max(0, Number(r.actualOutput) || 0),
      0
    );
    const totalBd = round2(
      Math.max(0, combined.noDisc) +
        Math.max(0, combined.change) +
        Math.max(0, combined.toolFixing) +
        Math.max(0, combined.power) +
        Math.max(0, combined.operator) +
        Math.max(0, combined.machineBreakdown) +
        Math.max(0, combined.fixProgSettings) +
        Math.max(0, combined.rework) +
        Math.max(0, combined.miscellaneous)
    );
    const groupBaseSum = runsToSave.reduce(
      (sum, r) => sum + Math.max(0, Number(r.totalWorkingMinutes) || 0),
      0
    );
    const baseShift =
      Number(runsToSave[0]?.shiftWorkingMinutes) ||
      Number(fallbackWorkingMinutes) ||
      465;
    const shiftTargetMinutes =
      groupBaseSum > 0
        ? groupBaseSum
        : round2(baseShift + Math.max(0, combined.overtimeMinutes));

    return (
      totalActual === 0 &&
      totalBd > 0 &&
      shiftTargetMinutes > 0 &&
      (totalBd >= shiftTargetMinutes || shiftTargetMinutes - totalBd <= 2)
    );
  }

  const totalActual = runsToSave.reduce(
    (sum, r) => sum + Math.max(0, Number(r.actualOutput) || 0),
    0
  );
  const totalBd = round2(
    runsToSave.reduce((sum, r) => sum + calculateTotalBreakdown(r.breakdown), 0)
  );
  const firstRun = runsToSave[0];
  const baseShift =
    Number(firstRun?.shiftWorkingMinutes) ||
    Number(fallbackWorkingMinutes) ||
    Math.max(
      0,
      (Number(firstRun?.totalWorkingMinutes) || 0) -
        Math.max(0, Number(firstRun?.overtimeMinutes) || 0)
    ) ||
    465;
  const totalOt = runsToSave.reduce(
    (sum, r) => sum + Math.max(0, Number(r.overtimeMinutes) || 0),
    0
  );
  const shiftTargetMinutes = round2(baseShift + totalOt);

  return (
    totalActual === 0 &&
    totalBd > 0 &&
    shiftTargetMinutes > 0 &&
    (totalBd >= shiftTargetMinutes || shiftTargetMinutes - totalBd <= 2)
  );
}

function isRunActive(r: MachineShiftRow): boolean {
  return (
    Boolean((r.itemId || "").trim()) ||
    Boolean((r.itemName || "").trim()) ||
    Boolean((r.operatorName || "").trim()) ||
    Boolean((r.operation || "").trim()) ||
    (Number(r.actualOutput) || 0) > 0 ||
    (Number(r.overtimeMinutes) || 0) > 0 ||
    calculateTotalBreakdown(r.breakdown) > 0 ||
    (Number(r.cycleTime) || 0) > 0 ||
    Boolean((r.remarks || "").trim())
  );
}

function sanitizeRunForSave(run: MachineShiftRow): MachineShiftRow {
  return {
    ...run,
    operatorName: (run.operatorName ?? "").trim(),
    itemId: (run.itemId ?? "").trim(),
    itemName: (run.itemName ?? "").trim(),
    operation: (run.operation ?? "").trim(),
    remarks: (run.remarks ?? "").trim(),
    cycleTime: Number.isFinite(Number(run.cycleTime))
      ? Math.max(0, Number(run.cycleTime))
      : 0,
    stdOutput: Math.max(0, Math.round(Number(run.stdOutput) || 0)),
    actualOutput: Math.max(0, Math.round(Number(run.actualOutput) || 0)),
    rework: 0,
    overtimeMinutes: Math.max(0, Number(run.overtimeMinutes) || 0),
  };
}

type MachineBlockStatus = "zero_availability" | "filled" | "partial" | "pending";

interface MachineBlockSummary {
  status: MachineBlockStatus;
  operators: string[];
  items: string[];
  operations: string[];
  actualOutput: number;
  stdOutput: number;
  totalBd: number;
  overtimeMinutes: number;
  topBdKey: BreakdownKey | null;
  topBdLabel: string | null;
  isFullShiftDt: boolean;
  allSetupFilled: boolean;
  hasAnyData: boolean;
  isLogged: boolean;
}

function pushUniqueLabel(list: string[], seen: Set<string>, raw?: string | null) {
  const clean = (raw || "").trim();
  if (!clean) return;
  const key = clean.toLowerCase();
  if (!seen.has(key)) {
    seen.add(key);
    list.push(clean);
  }
}

/**
 * Computes compact progress & entered-field summary for a mini machine block
 * across single-row machines and Merged-DT / Separate-DT split machine groups.
 */
function getMachineBlockSummary(
  machRuns: MachineShiftRow[],
  itemCodeById: Map<string, string>,
  shiftWorkingMinutes?: number
): MachineBlockSummary {
  if (!machRuns || machRuns.length === 0) {
    return {
      status: "pending",
      operators: [],
      items: [],
      operations: [],
      actualOutput: 0,
      stdOutput: 0,
      totalBd: 0,
      overtimeMinutes: 0,
      topBdKey: null,
      topBdLabel: null,
      isFullShiftDt: false,
      allSetupFilled: false,
      hasAnyData: false,
      isLogged: false,
    };
  }

  const operators: string[] = [];
  const items: string[] = [];
  const operations: string[] = [];
  const seenOps = new Set<string>();
  const seenItems = new Set<string>();
  const seenOperations = new Set<string>();

  let actualOutput = 0;
  let stdOutput = 0;
  let hasRemarks = false;

  for (const r of machRuns) {
    pushUniqueLabel(operators, seenOps, r.operatorName);
    const resolvedItem =
      (r.itemName || "").trim() ||
      (r.itemId ? itemCodeById.get(r.itemId.trim()) || r.itemId.trim() : "");
    pushUniqueLabel(items, seenItems, resolvedItem);
    pushUniqueLabel(operations, seenOperations, normalizeOperationLabel(r.operation));

    actualOutput += Math.round(Math.max(0, Number(r.actualOutput) || 0));
    stdOutput += Math.round(Math.max(0, Number(r.stdOutput) || 0));
    if ((r.remarks || "").trim()) hasRemarks = true;
  }

  const isMerged = machRuns.length >= 2 && isMergedSplitGroup(machRuns);
  const bdTotals: Record<BreakdownKey, number> = {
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

  let overtimeMinutes = 0;
  if (isMerged) {
    const combined = extractCombinedSplitTotals(machRuns);
    overtimeMinutes = Math.max(0, combined.overtimeMinutes);
    for (const k of BD_KEYS) {
      bdTotals[k] = Math.max(0, combined[k] || 0);
    }
  } else {
    for (const r of machRuns) {
      overtimeMinutes += Math.max(0, Number(r.overtimeMinutes) || 0);
      for (const k of BD_KEYS) {
        bdTotals[k] += Math.max(0, Number(r.breakdown?.[k]) || 0);
      }
    }
  }

  let totalBd = 0;
  let topBdKey: BreakdownKey | null = null;
  let topBdVal = 0;
  for (const k of BD_KEYS) {
    const v = round2(bdTotals[k]);
    totalBd += v;
    if (v > topBdVal) {
      topBdVal = v;
      topBdKey = k;
    }
  }
  totalBd = round2(totalBd);
  const topBdLabel = topBdKey ? DOWNTIME_PALETTE[topBdKey].shortLabel : null;

  const rowShiftMins = shiftWorkingMinutes || machRuns[0]?.totalWorkingMinutes || 0;
  const isFullShiftDt = isFullShiftDowntime(machRuns, rowShiftMins);

  const activeRuns = machRuns.filter((r) => isRunActive(r));
  const allSetupFilled =
    activeRuns.length > 0 &&
    activeRuns.every((r) => getRowMissingJobSetupFields(r).length === 0);

  const hasAnyData =
    operators.length > 0 ||
    items.length > 0 ||
    operations.length > 0 ||
    actualOutput > 0 ||
    totalBd > 0 ||
    overtimeMinutes > 0 ||
    hasRemarks;

  const status: MachineBlockStatus = isFullShiftDt
    ? "zero_availability"
    : allSetupFilled && (actualOutput > 0 || totalBd > 0)
    ? "filled"
    : hasAnyData
    ? "partial"
    : "pending";

  const isLogged = status === "filled" || status === "zero_availability";

  return {
    status,
    operators,
    items,
    operations,
    actualOutput,
    stdOutput,
    totalBd,
    overtimeMinutes: round2(overtimeMinutes),
    topBdKey,
    topBdLabel,
    isFullShiftDt,
    allSetupFilled,
    hasAnyData,
    isLogged,
  };
}

/**
 * Evaluates the 4 Job & Cycle Setup fields on a machine run and returns any missing ones.
 */
function getRowMissingJobSetupFields(row: MachineShiftRow): MissingFieldEntry[] {
  const missing: MissingFieldEntry[] = [];
  if (!(row.operatorName ?? "").trim()) {
    missing.push({ key: "operator", label: "Operator" });
  }
  if (!(row.itemName ?? "").trim() && !(row.itemId ?? "").trim()) {
    missing.push({ key: "item", label: "Item" });
  }
  if (!(row.operation ?? "").trim()) {
    missing.push({ key: "operation", label: "Operation" });
  }
  const ct = Number(row.cycleTime);
  if (!Number.isFinite(ct) || ct <= 0) {
    missing.push({ key: "cycleTime", label: "Cycle Time" });
  }
  return missing;
}

/**
 * Collects missing Job & Cycle Setup fields across the run(s) being saved.
 * Returns null when every run has all 4 fields populated (fast save path).
 */
function getMissingJobSetupFields(
  runsToSave: MachineShiftRow[],
  machineName: string,
  isMultiRunSave: boolean
): MissingFieldsWarningState | null {
  const orderedRuns = [...runsToSave].sort(
    (a, b) => (Number(a.runNo) || 1) - (Number(b.runNo) || 1)
  );
  const runsWithMissing: RunMissingFields[] = [];

  for (const run of orderedRuns) {
    const fields = getRowMissingJobSetupFields(run);
    if (fields.length > 0) {
      runsWithMissing.push({
        runNo: Number(run.runNo) || 1,
        fields,
      });
    }
  }

  if (runsWithMissing.length === 0) return null;

  return {
    machineName: machineName || "this machine",
    isMultiRun: isMultiRunSave && orderedRuns.length > 1,
    runs: runsWithMissing,
  };
}

export function OperatorKiosk({
  masterData,
  rows,
  selectedDate,
  selectedShift,
  selectedLine,
  onSaveMachine,
  onSaveMachineRuns,
  shiftItemTotals: propShiftItemTotals,
  onShiftItemTotalsChange,
  onSaveShiftItemProduction,
  shiftInchargeName = "",
  savedShiftInchargeName,
  onChangeShiftInchargeName,
  onSaveShiftIncharge,
  isSavingIncharge = false,
  isShiftLoading = false,
  onRefreshMasterData,
  onRowsChange,
  isSaving = false,
  selectedMachineId: externalMachineId,
  onSelectMachine: externalOnSelectMachine,
  onSelectMachineId: externalOnSelectMachineId,
  initialRunNo,
  keepRouteOnSupervisorBlock = false,
  returnTab,
  onReturnBack,
  isAdmin = false,
  isReadOnly,
  isShiftLocked: externalShiftLocked = false,
  shiftLock,
  isPwaMode: propIsPwaMode,
}: OperatorKioskProps) {
  const rawIsShiftLocked = isReadOnly !== undefined ? isReadOnly : externalShiftLocked;
  const isShiftLocked = ENFORCE_SHIFT_TIME_LOCKS ? rawIsShiftLocked : false;
  const shellCtx = useOptionalDashboardShell();
  const [detectedPwaMode, setDetectedPwaMode] = useState(false);
  useEffect(() => {
    setDetectedPwaMode(detectPwaModeClient());
  }, []);
  const effectivePwaMode = propIsPwaMode ?? shellCtx?.isPwaMode ?? detectedPwaMode;
  const openPwaCheckInModal = shellCtx?.openPwaCheckInModal;
  const isSwitchingContext = shellCtx?.isSwitchingContext ?? false;
  const hasShellUnsavedDraft = shellCtx?.hasUnsavedDraft ?? false;
  const { runWithFeedback, notifySuccess, notifyError } = useFeedback();
  const { machines, operators, items } = masterData;
  const cycleTimes = useMemo(() => masterData.cycleTimes ?? [], [masterData.cycleTimes]);
  const uniqueItems = useMemo(() => getUniqueItems(items ?? []), [items]);
  const shiftItemTotals = useMemo(
    () => propShiftItemTotals ?? [],
    [propShiftItemTotals]
  );
  const totalPreQcPcs = useMemo(
    () =>
      shiftItemTotals.reduce(
        (sum, row) => sum + (Number(row.totalProduction) || 0),
        0
      ),
    [shiftItemTotals]
  );
  const hasSavedProduction = totalPreQcPcs > 0;

  // Master quick-add modals
  const [showAddOperatorModal, setShowAddOperatorModal] = useState(false);
  const [newOperatorName, setNewOperatorName] = useState("");

  const [showAddItemModal, setShowAddItemModal] = useState(false);
  const [newItemName, setNewItemName] = useState("");
  const [newItemCode, setNewItemCode] = useState("");
  const [newItemOperation, setNewItemOperation] = useState("");

  const [showAddOpInput, setShowAddOpInput] = useState(false);
  const [newOperationName, setNewOperationName] = useState("");
  const [newOperationCycleTime, setNewOperationCycleTime] = useState("");

  const [showAddMachineBar, setShowAddMachineBar] = useState(false);
  const [newMachineName, setNewMachineName] = useState("");
  const [newMachineCode, setNewMachineCode] = useState("");
  const [newMachineType, setNewMachineType] = useState("CNC");

  const [showAddTempMachineBar, setShowAddTempMachineBar] = useState(false);
  const [tempMachineName, setTempMachineName] = useState("");
  const [tempMachineCode, setTempMachineCode] = useState("");

  // Inline Machine Edit state (in single-machine view header)
  const [isEditingMachine, setIsEditingMachine] = useState(false);
  const [editMachineName, setEditMachineName] = useState("");
  const [editMachineCode, setEditMachineCode] = useState("");
  const [editMachineType, setEditMachineType] = useState("CNC");

  const [isInlineSaving, setIsInlineSaving] = useState(false);
  const [quickAddError, setQuickAddError] = useState<string | null>(null);
  const [isAutoFilling, setIsAutoFilling] = useState(false);
  const [hasUnsavedMachineEdits, setHasUnsavedMachineEdits] = useState(false);
  const [pendingAutoFill, setPendingAutoFill] = useState<{
    sourceDate: string;
    runs: Array<{
      runNo: number;
      operatorName: string;
      itemId: string;
      itemName: string;
      operation: string;
      cycleTime: number;
      isMergedDt: boolean;
    }>;
  } | null>(null);

  // Controlled/uncontrolled machine selection
  const [internalMachineId, setInternalMachineId] = useState<string | null>(null);
  const [activeRunNo, setActiveRunNo] = useState<number>(
    initialRunNo && initialRunNo > 0 ? initialRunNo : 1
  );

  useEffect(() => {
    if (initialRunNo && initialRunNo > 0) {
      setActiveRunNo(initialRunNo);
    }
  }, [initialRunNo]);

  const selectedMachineId =
    externalMachineId !== undefined ? externalMachineId : internalMachineId;
  const isProductionStep = selectedMachineId === PRODUCTION_STEP_ID;

  const onSelectMachineHandler = externalOnSelectMachine || externalOnSelectMachineId;

  const onSelectMachineId = useCallback(
    (machineId: string | null, runNo?: number) => {
      setActiveRunNo(runNo && runNo > 0 ? runNo : 1);
      if (onSelectMachineHandler) {
        onSelectMachineHandler(machineId, runNo);
      } else {
        setInternalMachineId(machineId);
      }
    },
    [onSelectMachineHandler]
  );

  // Hard Supervisor (Incharge) Gate
  const hasSupervisor = (shiftInchargeName ?? "").trim().length > 0;
  const isSupervisorBlocked = !hasSupervisor && !isShiftLocked;
  const [showSupervisorModal, setShowSupervisorModal] = useState(false);
  const [supervisorModalAction, setSupervisorModalAction] = useState<string>("open machine details");
  const [supervisorHighlightPulse, setSupervisorHighlightPulse] = useState(false);
  const supervisorInputRef = useRef<HTMLSelectElement | HTMLInputElement | null>(null);

  const openSupervisorGate = useCallback((actionLabel: string) => {
    setSupervisorModalAction(actionLabel);
    setShowSupervisorModal(true);
  }, []);

  const ensureSupervisorForAction = useCallback(
    (actionLabel: string): boolean => {
      if (hasSupervisor || isShiftLocked) return true;
      openSupervisorGate(actionLabel);
      return false;
    },
    [hasSupervisor, isShiftLocked, openSupervisorGate]
  );

  const handleFocusSupervisorInput = useCallback(() => {
    setSupervisorHighlightPulse(true);
    requestAnimationFrame(() => {
      const el = supervisorInputRef.current;
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
      el?.focus();
      if (el instanceof HTMLInputElement) el.select();
    });
  }, []);

  useEffect(() => {
    if (!supervisorHighlightPulse) return;
    const t = setTimeout(() => setSupervisorHighlightPulse(false), 1800);
    return () => clearTimeout(t);
  }, [supervisorHighlightPulse]);

  useEffect(() => {
    if (hasSupervisor && showSupervisorModal) {
      setShowSupervisorModal(false);
    }
  }, [hasSupervisor, showSupervisorModal]);

  // Exit any open machine/production view immediately if supervisor is cleared or shift has no supervisor
  useEffect(() => {
    if (
      isSupervisorBlocked &&
      !isShiftLoading &&
      !isSwitchingContext &&
      selectedMachineId !== null &&
      !keepRouteOnSupervisorBlock
    ) {
      onSelectMachineId(null);
    }
  }, [
    isSupervisorBlocked,
    isShiftLoading,
    isSwitchingContext,
    selectedMachineId,
    keepRouteOnSupervisorBlock,
    onSelectMachineId,
  ]);

  const attemptSelectMachine = useCallback(
    (machineId: string | null, actionLabel?: string, runNoToSelect?: number) => {
      if (machineId !== null) {
        const fallbackLabel =
          machineId === PRODUCTION_STEP_ID
            ? "open Shift Production"
            : "open machine details";
        if (!ensureSupervisorForAction(actionLabel || fallbackLabel)) {
          return;
        }
      }
      onSelectMachineId(machineId, runNoToSelect);
      if (runNoToSelect !== undefined) {
        setActiveRunNo(runNoToSelect);
      }
    },
    [ensureSupervisorForAction, onSelectMachineId]
  );

  const returnTabLabel = useMemo(() => {
    if (returnTab === "sheet") return "Daily Shift Sheet";
    if (returnTab === "analytics") return "Analytics & Power BI";
    if (returnTab === "settings" || returnTab === "master") return "Master Data";
    return "Previous View";
  }, [returnTab]);

  // Draft state & validation
  const [draft, setDraft] = useState<MachineShiftRow | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [saveSuccessMsg, setSaveSuccessMsg] = useState(false);
  const [pendingSaveIntent, setPendingSaveIntent] =
    useState<PendingSaveIntent | null>(null);
  const missingFieldsWarning = pendingSaveIntent?.warning ?? null;

  // Refs for focusing the first missing Job & Cycle Setup input
  const operatorSelectRef = useRef<HTMLSelectElement>(null);
  const itemSelectRef = useRef<HTMLSelectElement>(null);
  const operationSelectRef = useRef<HTMLSelectElement>(null);
  const operationTextRef = useRef<HTMLInputElement>(null);
  const cycleTimeInputRef = useRef<HTMLInputElement>(null);

  // Active breakdown field editing state (to prevent text jump on decimal typing)
  const [editingBdField, setEditingBdField] = useState<BreakdownKey | null>(null);
  const [editingBdText, setEditingBdText] = useState<string>("");
  const [lastEditedBdByKey, setLastEditedBdByKey] = useState<Record<string, BdFieldKey>>({});

  // Active cycle time input editing state
  const [editingCtText, setEditingCtText] = useState<string | null>(null);
  const [editingSplitCt, setEditingSplitCt] = useState<{ runNo: number; text: string } | null>(null);
  const [splitAddOpRunNo, setSplitAddOpRunNo] = useState<number | null>(null);
  const [quickAddTargetRunNo, setQuickAddTargetRunNo] = useState<number | null>(null);
  const splitFieldRefs = useRef<Record<string, HTMLSelectElement | HTMLInputElement | null>>({});

  // Grid view search & filter state
  const [gridSearchQuery, setGridSearchQuery] = useState("");
  const [gridStatusFilter, setGridStatusFilter] = useState<"all" | "active" | "pending" | "mismatch">("all");

  // Fetched shift minutes
  const activeShiftObj = masterData.shifts?.find(
    (s) => s.displayName === selectedShift || s.shiftCode === selectedShift
  );
  const shiftWorkingMinutes =
    activeShiftObj?.shiftWorkingMinutes ??
    rows[0]?.totalWorkingMinutes ??
    0;

  // Filter machines for current production line (including temporary machines for this shift)
  const lineMachines = useMemo(() => {
    const targetLine = (selectedLine || "Line 1").trim().toLowerCase();
    const perms = machines.filter(
      (m) =>
        (m.line || "Line 1").trim().toLowerCase() === targetLine &&
        (m.status || "").trim().toLowerCase() !== "disabled"
    );

    const tempMachines: MachineMaster[] = [];
    const seenTempIds = new Set<string>();

    for (const r of rows) {
      if ((r.line || "Line 1").trim().toLowerCase() !== targetLine) continue;
      const isTemp =
        Boolean(r.isTempMachine) === true &&
        String(r.machineId || "").startsWith("temp_");

      if (isTemp && !seenTempIds.has(r.machineId)) {
        seenTempIds.add(r.machineId);
        tempMachines.push({
          id: r.machineId,
          name: r.machineName || "Temp Machine",
          code: r.machineCode || "",
          line: r.line || selectedLine,
          type: "TEMP",
          status: "active",
        });
      }
    }

    return [...perms, ...tempMachines];
  }, [machines, rows, selectedLine]);

  // Lightweight memoized mini-card summaries & progress counters for the picker grid
  const {
    machineCardEntries,
    countActive,
    countLogged,
    countPending,
    countMismatch,
  } = useMemo(() => {
    const itemCodeById = new Map<string, string>();
    for (const it of items ?? []) {
      if (it.id) {
        itemCodeById.set(it.id.trim(), (it.itemName || it.itemCode || it.id).trim());
      }
    }

    const runsByMachineId = new Map<string, MachineShiftRow[]>();
    for (const r of rows) {
      if (!r.machineId) continue;
      const list = runsByMachineId.get(r.machineId);
      if (list) list.push(r);
      else runsByMachineId.set(r.machineId, [r]);
    }

    let activeCount = 0;
    let loggedCount = 0;
    let pendingCount = 0;
    let mismatchCount = 0;

    const entries = lineMachines.map((machine, index) => {
      const machRuns = runsByMachineId.get(machine.id) ?? [];
      const summary = getMachineBlockSummary(machRuns, itemCodeById, shiftWorkingMinutes);
      const rowShiftMins = shiftWorkingMinutes || machRuns[0]?.totalWorkingMinutes || 0;
      const balance = summary.hasAnyData
        ? calculateMachineGroupTimeBalance(machRuns, machine.id, rowShiftMins)
        : null;
      const cardBuffer =
        summary.hasAnyData && balance && !balance.isBalanced
          ? resolveMachineGroupTwoMinuteBuffer(machRuns, rowShiftMins, lastEditedBdByKey)
          : null;
      const isBufferCovered = Boolean(cardBuffer?.applied);
      const hasTimeMismatch = Boolean(
        summary.hasAnyData && balance && !balance.isBalanced && !isBufferCovered
      );

      if (hasTimeMismatch) mismatchCount++;
      if (summary.isLogged) loggedCount++;
      if (summary.hasAnyData) activeCount++;
      else pendingCount++;

      return {
        machine,
        index,
        machRuns,
        summary,
        balance,
        isBufferCovered,
        hasTimeMismatch,
        machIsMerged: machRuns.length >= 2 && isMergedSplitGroup(machRuns),
        isTemp:
          machine.type === "TEMP" ||
          machRuns.some((r) => r.isTempMachine || r.machineId?.startsWith("temp_")),
      };
    });

    return {
      machineCardEntries: entries,
      countActive: activeCount,
      countLogged: loggedCount,
      countPending: pendingCount,
      countMismatch: mismatchCount,
    };
  }, [lineMachines, rows, items, shiftWorkingMinutes, lastEditedBdByKey]);

  // Sync draft when selectedMachineId or activeRunNo changes (and auto-hydrate cycleTime if missing)
  useEffect(() => {
    setPendingSaveIntent(null);
    if (!selectedMachineId || selectedMachineId === PRODUCTION_STEP_ID) {
      setDraft(null);
      setValidationError(null);
      return;
    }

    const matchingRows = rows.filter((r) => r.machineId === selectedMachineId);
    const existingRow =
      matchingRows.find((r) => (r.runNo || 1) === activeRunNo) ||
      matchingRows[0] ||
      null;
    const machine =
      lineMachines.find((m) => m.id === selectedMachineId) ||
      machines.find((m) => m.id === selectedMachineId) ||
      (matchingRows[0]
        ? {
            id: matchingRows[0].machineId,
            name: matchingRows[0].machineName || "Temp Machine",
            code: matchingRows[0].machineCode || "TEMP",
            line: matchingRows[0].line || selectedLine,
            type: "TEMP",
            status: "active",
          }
        : undefined);

    if (existingRow) {
      if ((existingRow.runNo || 1) !== activeRunNo) {
        setActiveRunNo(existingRow.runNo || 1);
      }
      setDraft((prev) => {
        const isMergedExisting =
          matchingRows.length >= 2 && isMergedSplitGroup(matchingRows);
        const baseRow =
          !isShiftLocked &&
          prev &&
          prev.machineId === existingRow.machineId &&
          (prev.runNo || 1) === (existingRow.runNo || 1) &&
          prev.date === existingRow.date &&
          prev.shift === existingRow.shift &&
          prev.line === selectedLine
            ? prev
            : {
                ...existingRow,
                runNo: existingRow.runNo || 1,
                line: selectedLine,
                totalWorkingMinutes: isMergedExisting
                  ? existingRow.totalWorkingMinutes
                  : shiftWorkingMinutes || existingRow.totalWorkingMinutes,
              };

        // If item is already set but cycleTime is 0, auto-resolve from masterData.cycleTimes (only when editable)
        if (!isShiftLocked && baseRow.itemId && !(baseRow.cycleTime > 0) && cycleTimes.length > 0) {
          const target = resolveMachineItemTarget(
            baseRow.machineId,
            baseRow.itemId,
            items,
            cycleTimes,
            baseRow.operation || undefined,
            shiftWorkingMinutes,
            baseRow.machineName
          );
          if (target.cycleTime > 0) {
            return {
              ...baseRow,
              operation: baseRow.operation || target.operation,
              cycleTime: target.cycleTime,
              stdOutput: target.stdOutput || baseRow.stdOutput,
            };
          }
        }
        return baseRow;
      });
    } else if (machine) {
      setActiveRunNo(1);
      setDraft((prev) => {
        if (
          prev &&
          prev.machineId === machine.id &&
          prev.date === selectedDate &&
          prev.shift === selectedShift &&
          prev.line === selectedLine
        ) {
          return prev;
        }
        const idx = lineMachines.findIndex((m) => m.id === machine.id);

        return {
          id: `${selectedDate}_${selectedShift}_${selectedLine}_${machine.id}`,
          date: selectedDate,
          shift: selectedShift,
          line: selectedLine,
          srNo: idx >= 0 ? idx + 1 : 1,
          runNo: 1,
          isTempMachine: machine.type === "TEMP" || machine.id.startsWith("temp_"),
          machineId: machine.id,
          machineCode: machine.code || undefined,
          machineName: machine.name,
          operatorName: "",
          itemId: "",
          itemName: "",
          operation: "",
          cycleTime: 0,
          totalWorkingMinutes: shiftWorkingMinutes || 1305,
          stdOutput: 0,
          actualOutput: 0,
          rework: 0,
          breakdown: {
            noDisc: 0,
            change: 0,
            toolFixing: 0,
            power: 0,
            operator: 0,
            machineBreakdown: 0,
            fixProgSettings: 0,
            rework: 0,
            miscellaneous: 0,
          },
          remarks: "",
        };
      });
    }
    setValidationError(null);
  }, [
    selectedMachineId,
    activeRunNo,
    rows,
    machines,
    lineMachines,
    selectedDate,
    selectedShift,
    selectedLine,
    shiftWorkingMinutes,
    items,
    cycleTimes,
    isShiftLocked,
  ]);

  const rowShiftMins =
    shiftWorkingMinutes ||
    draft?.shiftWorkingMinutes ||
    Math.max(
      0,
      (draft?.totalWorkingMinutes || 0) - (Number(draft?.overtimeMinutes) || 0)
    ) ||
    0;

  // Active machine's run list
  const currentMachineRuns = useMemo(() => {
    if (!selectedMachineId) return [];
    const matched = rows.filter((r) => r.machineId === selectedMachineId);
    if (!draft) return matched;
    if (!matched.some((r) => (r.runNo || 1) === (draft.runNo || 1))) {
      return [...matched, draft];
    }
    return matched.map((r) => ((r.runNo || 1) === (draft.runNo || 1) ? draft : r));
  }, [rows, selectedMachineId, draft]);

  // Overall time balance across all runs of this machine
  const timeBalance = useMemo(() => {
    if (!selectedMachineId) {
      return calculateShiftTimeBalance(draft || ({} as MachineShiftRow), rowShiftMins);
    }
    return calculateMachineGroupTimeBalance(currentMachineRuns, selectedMachineId, rowShiftMins);
  }, [currentMachineRuns, selectedMachineId, draft, rowShiftMins]);

  const isMergedMode = useMemo(
    () => isMergedSplitGroup(currentMachineRuns),
    [currentMachineRuns]
  );

  // Replace all runs for the selected machine inside parent rows & keep active draft synced
  const applyMachineGroupUpdate = useCallback(
    (nextGroupRuns: MachineShiftRow[], preferredRunNo?: number) => {
      if (!selectedMachineId) return;
      const orderedGroup = [...nextGroupRuns].sort(
        (a, b) => (Number(a.runNo) || 1) - (Number(b.runNo) || 1)
      );
      let replaced = false;
      const rebuiltRows: MachineShiftRow[] = [];
      for (const r of rows) {
        if (r.machineId === selectedMachineId) {
          if (!replaced) {
            rebuiltRows.push(...orderedGroup);
            replaced = true;
          }
        } else {
          rebuiltRows.push(r);
        }
      }
      if (!replaced) {
        rebuiltRows.push(...orderedGroup);
      }

      if (onRowsChange) {
        onRowsChange(rebuiltRows);
      }

      const targetRunNo = preferredRunNo ?? (draft?.runNo || 1);
      const nextDraft =
        orderedGroup.find((r) => (r.runNo || 1) === targetRunNo) || orderedGroup[0] || null;
      if (nextDraft) {
        setDraft(nextDraft);
      }
      if (preferredRunNo !== undefined) {
        setActiveRunNo(preferredRunNo);
      }
      setHasUnsavedMachineEdits(true);
    },
    [selectedMachineId, rows, onRowsChange, draft?.runNo]
  );

  // Helper returning base shift minutes for this machine (excluding OT)
  const getBaseShiftMins = useCallback(
    (sampleRow?: MachineShiftRow | null) =>
      shiftWorkingMinutes ||
      Number(sampleRow?.shiftWorkingMinutes) ||
      Math.max(
        0,
        (Number(sampleRow?.totalWorkingMinutes) || 465) -
          (Number(sampleRow?.overtimeMinutes) || 0)
      ) ||
      465,
    [shiftWorkingMinutes]
  );

  // Update current active run draft, sync to rows, and recalculate proportional stdOutput
  const updateDraft = (updates: Partial<MachineShiftRow>) => {
    if (isShiftLocked || !draft) return;
    setValidationError(null);
    const updatedDraft: MachineShiftRow = { ...draft, ...updates };
    setDraft(updatedDraft);

    if (selectedMachineId) {
      const hasMatch = rows.some(
        (r) => r.machineId === selectedMachineId && (r.runNo || 1) === (draft.runNo || 1)
      );
      const syncedRows = hasMatch
        ? rows.map((r) =>
            r.machineId === selectedMachineId && (r.runNo || 1) === (draft.runNo || 1)
              ? updatedDraft
              : r
          )
        : [...rows, updatedDraft];

      const balanced = recalculateMachineGroupStdOutputs(
        syncedRows,
        selectedMachineId,
        shiftWorkingMinutes || draft.totalWorkingMinutes
      );

      const refreshedDraft = balanced.find(
        (r) => r.machineId === selectedMachineId && (r.runNo || 1) === (draft.runNo || 1)
      );
      if (
        refreshedDraft &&
        refreshedDraft.stdOutput !== updatedDraft.stdOutput &&
        currentMachineRuns.length === 1
      ) {
        setDraft(refreshedDraft);
      }
      if (onRowsChange) {
        onRowsChange(balanced);
      }
    }
    setHasUnsavedMachineEdits(true);
  };

  useEffect(() => {
    setPendingAutoFill(null);
    setHasUnsavedMachineEdits(false);
  }, [selectedMachineId, selectedDate, selectedShift, selectedLine]);

  const shortShiftCode = useMemo(() => {
    const parts = (selectedShift || "Shift A").trim().split(/\s+/);
    return parts.length >= 2 ? `${parts[0]} ${parts[1]}` : selectedShift;
  }, [selectedShift]);

  const handleOpenShiftLineSwitch = useCallback(
    (checkUnsavedChanges: boolean) => {
      if (!openPwaCheckInModal) return;
      const isDirty =
        hasUnsavedMachineEdits ||
        (selectedMachineId === PRODUCTION_STEP_ID && hasShellUnsavedDraft);
      if (checkUnsavedChanges && isDirty) {
        const proceed = window.confirm(
          "You have unsaved changes on this machine. Switch shift/line anyway?"
        );
        if (!proceed) return;
      }
      openPwaCheckInModal();
    },
    [
      openPwaCheckInModal,
      hasUnsavedMachineEdits,
      selectedMachineId,
      hasShellUnsavedDraft,
    ]
  );

  const applyAutoFillRuns = useCallback(
    (
      sourceDate: string,
      sourceRuns: Array<{
        runNo: number;
        operatorName: string;
        itemId: string;
        itemName: string;
        operation: string;
        cycleTime: number;
        isMergedDt: boolean;
      }>
    ) => {
      if (!selectedMachineId || sourceRuns.length === 0) return;
      const baseRun =
        draft ||
        currentMachineRuns[0] ||
        rows.find((r) => r.machineId === selectedMachineId);
      if (!baseRun) return;

      const baseShiftMins = getBaseShiftMins(baseRun);
      const isMultiRun = sourceRuns.length > 1;
      const makeMerged = isMultiRun && sourceRuns.some((r) => r.isMergedDt);
      const zeroBd = {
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

      const mappedGroup: MachineShiftRow[] = sourceRuns.map((sr, idx) => {
        const runNo = idx + 1;
        const matchedItem =
          (sr.itemId ? (items || []).find((it) => it.id === sr.itemId) : undefined) ||
          (sr.itemName
            ? (items || []).find(
                (it) =>
                  (it.itemName || "").trim().toLowerCase() ===
                  sr.itemName.trim().toLowerCase()
              )
            : undefined);
        const resolvedItemId = matchedItem?.id || sr.itemId || "";
        const resolvedItemName = matchedItem?.itemName || sr.itemName || "";
        const ct = Number(sr.cycleTime) || 0;

        // Fresh shift: Actual Output = 0, OT = 0, all 9 DTs = 0, Remarks = ""
        return {
          id:
            runNo === 1
              ? `${selectedDate}_${selectedShift}_${selectedLine}_${selectedMachineId}`
              : `${selectedDate}_${selectedShift}_${selectedLine}_${selectedMachineId}_r${runNo}`,
          date: selectedDate,
          shift: selectedShift,
          line: selectedLine,
          productionLine: selectedLine,
          srNo: baseRun.srNo,
          runNo,
          isTempMachine: Boolean(
            baseRun.isTempMachine || baseRun.machineId?.startsWith("temp_")
          ),
          isMergedDt: makeMerged,
          isManualStd: false,
          machineId: selectedMachineId,
          machineName: baseRun.machineName,
          machineCode: baseRun.machineCode,
          operatorName: sr.operatorName || "",
          itemId: resolvedItemId,
          itemName: resolvedItemName,
          operation: sr.operation || "",
          cycleTime: ct,
          stdOutput:
            !isMultiRun && ct > 0
              ? Math.floor(baseShiftMins / ct)
              : isMultiRun && !makeMerged && ct > 0
                ? Math.round(baseShiftMins / sourceRuns.length / ct)
                : 0,
          actualOutput: 0,
          rework: 0,
          overtimeMinutes: 0,
          shiftWorkingMinutes: baseShiftMins,
          totalWorkingMinutes: makeMerged ? 0 : baseShiftMins,
          breakdown: { ...zeroBd },
          remarks: "",
        };
      });

      const finalGroup = makeMerged
        ? allocateMergedSplitGroup(
            mappedGroup,
            {
              overtimeMinutes: 0,
              ...zeroBd,
            },
            baseShiftMins
          )
        : mappedGroup;

      applyMachineGroupUpdate(finalGroup, 1);
      setPendingAutoFill(null);
      notifySuccess(
        "Auto-Fill Applied",
        `Auto-filled ${finalGroup.length} run(s) from ${shortShiftCode} · ${formatDisplayDate(sourceDate)}`
      );
    },
    [
      selectedMachineId,
      draft,
      currentMachineRuns,
      rows,
      getBaseShiftMins,
      items,
      selectedDate,
      selectedShift,
      selectedLine,
      applyMachineGroupUpdate,
      notifySuccess,
      shortShiftCode,
    ]
  );

  const handleAutoFillFromPreviousShift = useCallback(async () => {
    if (!selectedMachineId || isShiftLocked || isAutoFilling) return;
    if (!ensureSupervisorForAction("auto-fill setup from previous shift")) {
      return;
    }

    setIsAutoFilling(true);
    setValidationError(null);
    try {
      const res = await getPreviousSameShiftMachineSetup(
        selectedMachineId,
        selectedShift,
        selectedDate
      );
      if (!res.found || !res.runs || res.runs.length === 0 || !res.sourceDate) {
        notifyError(
          "No Previous Setup Found",
          `No previous ${shortShiftCode} setup found for ${draft?.machineName || "this machine"}.`
        );
        return;
      }

      const hasExistingData = currentMachineRuns.some(
        (r) =>
          (r.operatorName || "").trim() !== "" ||
          (r.itemName || "").trim() !== "" ||
          (r.operation || "").trim() !== "" ||
          (Number(r.cycleTime) || 0) > 0 ||
          (Number(r.actualOutput) || 0) > 0 ||
          (Number(r.overtimeMinutes) || 0) > 0 ||
          calculateTotalBreakdown(r.breakdown) > 0
      );

      if (hasExistingData) {
        setPendingAutoFill({
          sourceDate: res.sourceDate,
          runs: res.runs,
        });
      } else {
        applyAutoFillRuns(res.sourceDate, res.runs);
      }
    } catch (err) {
      notifyError(
        "Auto-Fill Failed",
        err instanceof Error
          ? err.message
          : "Could not load previous shift setup."
      );
    } finally {
      setIsAutoFilling(false);
    }
  }, [
    selectedMachineId,
    isShiftLocked,
    isAutoFilling,
    ensureSupervisorForAction,
    selectedShift,
    selectedDate,
    shortShiftCode,
    draft?.machineName,
    currentMachineRuns,
    applyAutoFillRuns,
    notifyError,
  ]);

  // Update a specific split run inside a Combined-DT group and re-allocate immediately
  const updateSplitRun = useCallback(
    (runNo: number, updates: Partial<MachineShiftRow>) => {
      if (isShiftLocked || !selectedMachineId) return;
      setValidationError(null);
      const baseShiftMins = getBaseShiftMins(currentMachineRuns[0] || draft);
      const combined = extractCombinedSplitTotals(currentMachineRuns);
      const patched = currentMachineRuns.map((r) =>
        (r.runNo || 1) === runNo ? { ...r, ...updates, isMergedDt: true } : { ...r, isMergedDt: true }
      );
      const allocated = allocateMergedSplitGroup(patched, combined, baseShiftMins);
      applyMachineGroupUpdate(allocated);
    },
    [
      isShiftLocked,
      selectedMachineId,
      getBaseShiftMins,
      currentMachineRuns,
      draft,
      applyMachineGroupUpdate,
    ]
  );

  // Manual Std override / Auto reset on a split run
  const handleManualSplitStdChange = useCallback(
    (runNo: number, rawVal: string, resetToAuto = false) => {
      if (isShiftLocked) return;
      if (resetToAuto) {
        updateSplitRun(runNo, { isManualStd: false });
        return;
      }
      const parsedStd = rawVal === "" ? 0 : Math.max(0, parseInt(rawVal, 10) || 0);
      updateSplitRun(runNo, { stdOutput: parsedStd, isManualStd: true });
    },
    [isShiftLocked, updateSplitRun]
  );

  // Combined Overtime update across a Merged-DT split group
  const updateCombinedOvertime = useCallback(
    (nextOt: number) => {
      if (isShiftLocked || !selectedMachineId || currentMachineRuns.length < 2) return;
      setValidationError(null);
      const baseShiftMins = getBaseShiftMins(currentMachineRuns[0] || draft);
      const combined = extractCombinedSplitTotals(currentMachineRuns);
      const nextCombined = {
        ...combined,
        overtimeMinutes: Math.round(Math.max(0, nextOt)),
      };
      const flagged = currentMachineRuns.map((r) => ({ ...r, isMergedDt: true }));
      const allocated = allocateMergedSplitGroup(flagged, nextCombined, baseShiftMins);
      applyMachineGroupUpdate(allocated);
    },
    [
      isShiftLocked,
      selectedMachineId,
      currentMachineRuns,
      getBaseShiftMins,
      draft,
      applyMachineGroupUpdate,
    ]
  );

  // Combined Breakdown update across a Merged-DT split group
  const updateCombinedBreakdown = useCallback(
    (field: BreakdownKey, nextVal: number) => {
      if (isShiftLocked || !selectedMachineId || currentMachineRuns.length < 2) return;
      setValidationError(null);
      const baseShiftMins = getBaseShiftMins(currentMachineRuns[0] || draft);
      const combined = extractCombinedSplitTotals(currentMachineRuns);
      const nextCombined = {
        ...combined,
        [field]: round2(Math.max(0, nextVal)),
      };
      const flagged = currentMachineRuns.map((r) => ({ ...r, isMergedDt: true }));
      const allocated = allocateMergedSplitGroup(flagged, nextCombined, baseShiftMins);
      applyMachineGroupUpdate(allocated);
    },
    [
      isShiftLocked,
      selectedMachineId,
      currentMachineRuns,
      getBaseShiftMins,
      draft,
      applyMachineGroupUpdate,
    ]
  );

  // Toggle between Combined DT (1 Page) and Separate All
  const handleToggleMergedMode = useCallback(
    (makeMerged: boolean) => {
      if (isShiftLocked || !selectedMachineId || currentMachineRuns.length < 2) return;
      setValidationError(null);
      setEditingBdField(null);
      setEditingBdText("");
      setEditingCtText(null);
      setEditingSplitCt(null);
      setSplitAddOpRunNo(null);

      const baseShiftMins = getBaseShiftMins(currentMachineRuns[0] || draft);
      let nextGroup: MachineShiftRow[];
      if (!makeMerged) {
        // Combined DT -> Separate All: preserve current allocated DT/OT values per split
        const combined = extractCombinedSplitTotals(currentMachineRuns);
        const reconciled = allocateMergedSplitGroup(currentMachineRuns, combined, baseShiftMins);
        nextGroup = reconciled.map((r) => ({
          ...r,
          isMergedDt: false,
        }));
      } else {
        // Separate All -> Combined DT: combine OT & 7 BDs and re-allocate across splits
        const combined = extractCombinedSplitTotals(currentMachineRuns);
        const flagged = currentMachineRuns.map((r) => ({ ...r, isMergedDt: true }));
        nextGroup = allocateMergedSplitGroup(flagged, combined, baseShiftMins);
      }

      applyMachineGroupUpdate(nextGroup, draft?.runNo || 1);
    },
    [
      isShiftLocked,
      selectedMachineId,
      currentMachineRuns,
      getBaseShiftMins,
      draft,
      applyMachineGroupUpdate,
    ]
  );

  // Add a split run to this machine (initial split defaults to Combined DT = true)
  const handleAddSplitRun = () => {
    if (isShiftLocked || !selectedMachineId || !draft) return;
    if (!ensureSupervisorForAction("split machine runs")) return;
    setValidationError(null);
    const currentDraft = draft;
    const baseRun = currentDraft || rows.find((r) => r.machineId === selectedMachineId);
    if (!baseRun) return;

    const existingWithDraft: MachineShiftRow[] = rows.map((r) =>
      r.machineId === selectedMachineId && (r.runNo || 1) === (currentDraft.runNo || 1)
        ? currentDraft
        : r
    );
    const runsForMach = existingWithDraft
      .filter((r) => r.machineId === selectedMachineId)
      .sort((a, b) => (Number(a.runNo) || 1) - (Number(b.runNo) || 1));

    const isInitialSplit = runsForMach.length <= 1;
    const makeMerged = isInitialSplit ? true : isMergedSplitGroup(runsForMach);
    const existingCombined = extractCombinedSplitTotals(runsForMach);
    const baseShiftMins = getBaseShiftMins(baseRun);
    const nextRunNo = Math.max(...runsForMach.map((r) => r.runNo || 1), 0) + 1;

    const newRun: MachineShiftRow = {
      id: `${selectedDate}_${selectedShift}_${selectedLine}_${selectedMachineId}_r${nextRunNo}`,
      date: selectedDate,
      shift: selectedShift,
      line: selectedLine,
      productionLine: selectedLine,
      srNo: baseRun.srNo,
      runNo: nextRunNo,
      isTempMachine: Boolean(baseRun.isTempMachine || baseRun.machineId?.startsWith("temp_")),
      isMergedDt: makeMerged,
      isManualStd: false,
      machineId: selectedMachineId,
      machineName: baseRun.machineName,
      machineCode: baseRun.machineCode,
      operatorName: baseRun.operatorName || "",
      itemId: "",
      itemName: "",
      operation: "",
      cycleTime: 0,
      stdOutput: 0,
      actualOutput: 0,
      rework: 0,
      overtimeMinutes: 0,
      shiftWorkingMinutes: baseShiftMins,
      totalWorkingMinutes: makeMerged ? 0 : baseShiftMins,
      breakdown: {
        noDisc: 0,
        change: 0,
        toolFixing: 0,
        power: 0,
        operator: 0,
        machineBreakdown: 0,
        fixProgSettings: 0,
        rework: 0,
        miscellaneous: 0,
      },
      remarks: "",
    };

    if (makeMerged) {
      const nextGroupRaw = [
        ...runsForMach.map((r) => ({ ...r, isMergedDt: true })),
        newRun,
      ];
      const allocatedGroup = allocateMergedSplitGroup(
        nextGroupRaw,
        existingCombined,
        baseShiftMins
      );
      applyMachineGroupUpdate(allocatedGroup, nextRunNo);
      return;
    }

    const lastIdx = existingWithDraft.reduce(
      (last, r, i) => (r.machineId === selectedMachineId ? i : last),
      -1
    );
    const nextRows = [...existingWithDraft];
    if (lastIdx >= 0) {
      nextRows.splice(lastIdx + 1, 0, newRun);
    } else {
      nextRows.push(newRun);
    }

    const balancedRows = recalculateMachineGroupStdOutputs(
      nextRows,
      selectedMachineId,
      baseShiftMins
    );

    if (onRowsChange) {
      onRowsChange(balancedRows);
    }
    setActiveRunNo(nextRunNo);
    const newDraft = balancedRows.find(
      (r) => r.machineId === selectedMachineId && r.runNo === nextRunNo
    );
    if (newDraft) {
      setDraft(newDraft);
    }
  };

  // Remove a split run (restoring combined DT/OT when down to 1 remaining row)
  const handleRemoveSplitRun = (runNoToRemove: number) => {
    if (isShiftLocked || !selectedMachineId || runNoToRemove <= 1) return;
    setValidationError(null);
    setEditingSplitCt(null);
    setSplitAddOpRunNo(null);

    const existingWithDraft = rows.map((r) =>
      r.machineId === selectedMachineId && draft && (r.runNo || 1) === (draft.runNo || 1)
        ? draft
        : r
    );
    const machineRuns = existingWithDraft
      .filter((r) => r.machineId === selectedMachineId)
      .sort((a, b) => (Number(a.runNo) || 1) - (Number(b.runNo) || 1));

    const existingCombined = extractCombinedSplitTotals(machineRuns);
    const wasMerged = isMergedSplitGroup(machineRuns);
    const baseShiftMins = getBaseShiftMins(machineRuns[0] || draft);

    const filteredGroup = machineRuns
      .filter((r) => (r.runNo || 1) !== runNoToRemove)
      .map((r, idx) => {
        const nextNum = idx + 1;
        return {
          ...r,
          runNo: nextNum,
          id:
            nextNum === 1
              ? `${selectedDate}_${selectedShift}_${selectedLine}_${r.machineId}`
              : `${selectedDate}_${selectedShift}_${selectedLine}_${r.machineId}_r${nextNum}`,
        };
      });

    if (filteredGroup.length === 1) {
      const sole = filteredGroup[0];
      const ct = Number(sole.cycleTime) || 0;
      const effectiveMins = round2(baseShiftMins + existingCombined.overtimeMinutes);
      const finalSole: MachineShiftRow = {
        ...sole,
        isMergedDt: false,
        isManualStd: false,
        shiftWorkingMinutes: baseShiftMins,
        totalWorkingMinutes: effectiveMins,
        overtimeMinutes: existingCombined.overtimeMinutes,
        stdOutput: ct > 0 ? Math.floor(effectiveMins / ct) : 0,
        breakdown: {
          noDisc: existingCombined.noDisc,
          change: existingCombined.change,
          toolFixing: existingCombined.toolFixing,
          power: existingCombined.power,
          operator: existingCombined.operator,
          machineBreakdown: existingCombined.machineBreakdown,
          fixProgSettings: existingCombined.fixProgSettings,
          rework: existingCombined.rework,
          miscellaneous: existingCombined.miscellaneous,
        },
      };
      applyMachineGroupUpdate([finalSole], 1);
      return;
    }

    if (wasMerged) {
      const allocatedGroup = allocateMergedSplitGroup(
        filteredGroup,
        existingCombined,
        baseShiftMins
      );
      applyMachineGroupUpdate(allocatedGroup, 1);
      return;
    }

    const otherRows = existingWithDraft.filter((r) => r.machineId !== selectedMachineId);
    const combinedAll = [...otherRows, ...filteredGroup];
    const balancedRows = recalculateMachineGroupStdOutputs(
      combinedAll,
      selectedMachineId,
      baseShiftMins
    );
    const nextGroup = balancedRows.filter((r) => r.machineId === selectedMachineId);
    applyMachineGroupUpdate(nextGroup, 1);
  };

  // Switch active split run tab
  const handleSelectRun = (targetRunNo: number) => {
    if (!draft || (draft.runNo || 1) === targetRunNo) {
      setActiveRunNo(targetRunNo);
      return;
    }
    const currentDraft = draft;
    const syncedRows: MachineShiftRow[] = rows.map((r) =>
      r.machineId === selectedMachineId && (r.runNo || 1) === (currentDraft.runNo || 1)
        ? currentDraft
        : r
    );
    const balancedRows = recalculateMachineGroupStdOutputs(
      syncedRows,
      selectedMachineId!,
      shiftWorkingMinutes || currentDraft.totalWorkingMinutes
    );
    if (onRowsChange) {
      onRowsChange(balancedRows);
    }
    setActiveRunNo(targetRunNo);
    const targetDraft = balancedRows.find(
      (r) => r.machineId === selectedMachineId && (r.runNo || 1) === targetRunNo
    );
    if (targetDraft) {
      setDraft(targetDraft);
    }
    setValidationError(null);
  };

  // Item dropdown selection (Single/Separate mode)
  const handleItemSelect = (itemId: string) => {
    if (isShiftLocked || !draft) return;
    setValidationError(null);

    if (!itemId) {
      updateDraft({
        itemId: "",
        itemName: "",
        operation: "",
        cycleTime: 0,
        stdOutput: 0,
      });
      return;
    }

    const target = resolveMachineItemTarget(
      draft.machineId,
      itemId,
      items,
      cycleTimes,
      undefined,
      shiftWorkingMinutes,
      draft.machineName
    );

    const isSplit = currentMachineRuns.length > 1;
    const baseMins = shiftWorkingMinutes || draft.shiftWorkingMinutes || rowShiftMins || 465;
    const draftOt = Math.max(0, Number(draft.overtimeMinutes) || 0);
    const effectiveMins = baseMins + draftOt;
    const targetStd = isSplit
      ? calculateSplitRowSuggestedStd(rows, draft.id, target.cycleTime, baseMins)
      : target.cycleTime > 0
      ? Math.floor(effectiveMins / target.cycleTime)
      : 0;

    updateDraft({
      itemId,
      itemName: target.itemName,
      operation: target.operation,
      cycleTime: target.cycleTime,
      stdOutput: targetStd,
      shiftWorkingMinutes: baseMins,
      totalWorkingMinutes: effectiveMins,
    });
  };

  // Item dropdown selection for a split card in Combined DT mode
  const handleSplitItemSelect = (runNo: number, itemId: string) => {
    if (isShiftLocked) return;
    const run = currentMachineRuns.find((r) => (r.runNo || 1) === runNo);
    if (!run) return;
    if (!itemId) {
      updateSplitRun(runNo, {
        itemId: "",
        itemName: "",
        operation: "",
        cycleTime: 0,
        stdOutput: 0,
        isManualStd: false,
      });
      return;
    }

    const target = resolveMachineItemTarget(
      run.machineId,
      itemId,
      items,
      cycleTimes,
      undefined,
      shiftWorkingMinutes,
      run.machineName
    );
    updateSplitRun(runNo, {
      itemId,
      itemName: target.itemName,
      operation: target.operation,
      cycleTime: target.cycleTime,
    });
  };

  // Operation dropdown selection (Single/Separate mode)
  const handleOperationSelect = (operationName: string) => {
    if (isShiftLocked || !draft) return;
    setValidationError(null);

    if (!draft.itemId) {
      updateDraft({ operation: operationName });
      return;
    }

    const target = resolveMachineItemTarget(
      draft.machineId,
      draft.itemId,
      items,
      cycleTimes,
      operationName,
      shiftWorkingMinutes,
      draft.machineName
    );

    const isSplit = currentMachineRuns.length > 1;
    const baseMins = shiftWorkingMinutes || draft.shiftWorkingMinutes || rowShiftMins || 465;
    const draftOt = Math.max(0, Number(draft.overtimeMinutes) || 0);
    const effectiveMins = baseMins + draftOt;
    const targetStd = isSplit
      ? calculateSplitRowSuggestedStd(rows, draft.id, target.cycleTime, baseMins)
      : target.cycleTime > 0
      ? Math.floor(effectiveMins / target.cycleTime)
      : 0;

    updateDraft({
      operation: operationName,
      cycleTime: target.cycleTime,
      stdOutput: targetStd,
      shiftWorkingMinutes: baseMins,
      totalWorkingMinutes: effectiveMins,
    });
  };

  // Operation dropdown selection for a split card in Combined DT mode
  const handleSplitOperationSelect = (runNo: number, operationName: string) => {
    if (isShiftLocked) return;
    const run = currentMachineRuns.find((r) => (r.runNo || 1) === runNo);
    if (!run) return;
    if (!run.itemId) {
      updateSplitRun(runNo, { operation: operationName });
      return;
    }
    const target = resolveMachineItemTarget(
      run.machineId,
      run.itemId,
      items,
      cycleTimes,
      operationName,
      shiftWorkingMinutes,
      run.machineName
    );
    updateSplitRun(runNo, {
      operation: operationName,
      cycleTime: target.cycleTime,
    });
  };

  // Stepper helpers
  const handleAdjustActual = (delta: number) => {
    if (isShiftLocked || !draft) return;
    setValidationError(null);
    const newVal = Math.max(0, (draft.actualOutput || 0) + delta);
    updateDraft({ actualOutput: newVal });
  };

  const recordLastEditedBdField = useCallback(
    (field: BreakdownKey, isCombinedGroup: boolean, targetRow?: MachineShiftRow | null) => {
      const sample = targetRow || (isCombinedGroup ? currentMachineRuns[0] : draft) || draft;
      if (!sample) return;
      const trackKey = getRowBdTrackKey(sample, isCombinedGroup);
      const bufKey = BD_UI_TO_BUFFER_KEY[field];
      setLastEditedBdByKey((prev) =>
        prev[trackKey] === bufKey ? prev : { ...prev, [trackKey]: bufKey }
      );
    },
    [currentMachineRuns, draft]
  );

  // Breakdown step adjustment (+5, +15, etc.)
  const handleBreakdownStep = (field: BreakdownKey, delta: number) => {
    if (isShiftLocked || !draft) return;
    setValidationError(null);
    if (editingBdField === field) {
      setEditingBdField(null);
      setEditingBdText("");
    }
    if (isMergedMode && currentMachineRuns.length >= 2) {
      const combined = extractCombinedSplitTotals(currentMachineRuns);
      const nextVal = round2(Math.max(0, (Number(combined[field]) || 0) + delta));
      if (nextVal > 0) recordLastEditedBdField(field, true);
      updateCombinedBreakdown(field, nextVal);
      return;
    }
    const currentVal = Number(draft.breakdown?.[field]) || 0;
    const nextVal = Number(Math.max(0, currentVal + delta).toFixed(2));
    if (nextVal > 0) recordLastEditedBdField(field, false, draft);
    updateDraft({
      breakdown: {
        ...draft.breakdown,
        [field]: nextVal,
      },
    });
  };

  // 1-Tap Fill remaining unaccounted minutes
  const handleFillUnaccountedToField = (field: BreakdownKey, unaccountedMins: number) => {
    if (isShiftLocked || !draft || unaccountedMins <= 0) return;
    setValidationError(null);
    if (editingBdField === field) {
      setEditingBdField(null);
      setEditingBdText("");
    }
    if (isMergedMode && currentMachineRuns.length >= 2) {
      const combined = extractCombinedSplitTotals(currentMachineRuns);
      const nextVal = round2(Math.max(0, (Number(combined[field]) || 0) + unaccountedMins));
      if (nextVal > 0) recordLastEditedBdField(field, true);
      updateCombinedBreakdown(field, nextVal);
      return;
    }
    const currentVal = Number(draft.breakdown?.[field]) || 0;
    const nextVal = Number(Math.max(0, currentVal + unaccountedMins).toFixed(2));
    if (nextVal > 0) recordLastEditedBdField(field, false, draft);
    updateDraft({
      breakdown: {
        ...draft.breakdown,
        [field]: nextVal,
      },
    });
  };

  const handleQuickRemark = (chip: string) => {
    if (isShiftLocked || !draft) return;
    const existing = draft.remarks ? draft.remarks + "; " : "";
    updateDraft({ remarks: existing + chip });
  };

  // Create temporary machine
  const handleAddTempMachine = useCallback(() => {
    if (isShiftLocked) return;
    if (!ensureSupervisorForAction("add a temporary machine")) return;
    const trimmedName = tempMachineName.trim();
    if (!trimmedName) {
      alert("Please enter a Temporary Machine Name");
      return;
    }

    const lineSlug = selectedLine.toLowerCase().replace(/[^a-z0-9]+/g, "_");
    const tempId = `temp_${lineSlug}_${Date.now()}`;
    const maxSrNo = rows.reduce((max, r) => Math.max(max, Number(r.srNo) || 0), 0);
    const rowShiftMins = shiftWorkingMinutes || rows[0]?.totalWorkingMinutes || 1305;

    const newRow: MachineShiftRow = {
      id: `${selectedDate}_${selectedShift}_${selectedLine}_${tempId}`,
      date: selectedDate,
      shift: selectedShift,
      line: selectedLine,
      productionLine: selectedLine,
      srNo: maxSrNo + 1,
      runNo: 1,
      isTempMachine: true,
      machineId: tempId,
      machineCode: tempMachineCode.trim() || undefined,
      machineName: trimmedName,
      operatorName: "",
      itemId: "",
      itemName: "",
      operation: "",
      cycleTime: 0,
      totalWorkingMinutes: rowShiftMins,
      shiftWorkingMinutes: rowShiftMins,
      stdOutput: 0,
      actualOutput: 0,
      rework: 0,
      breakdown: {
        noDisc: 0,
        change: 0,
        toolFixing: 0,
        power: 0,
        operator: 0,
        machineBreakdown: 0,
        fixProgSettings: 0,
        rework: 0,
        miscellaneous: 0,
      },
      breakdownPct: {
        noDiscPct: 0,
        changePct: 0,
        toolFixingPct: 0,
        powerPct: 0,
        operatorPct: 0,
        machineBreakdownPct: 0,
        fixProgSettingsPct: 0,
        reworkPct: 0,
        miscellaneousPct: 0,
        totalBdMinutes: 0,
        totalBdPct: 0,
      },
      remarks: "",
    };

    if (onRowsChange) {
      onRowsChange([...rows, newRow]);
    }
    setTempMachineName("");
    setTempMachineCode("");
    setShowAddTempMachineBar(false);
    onSelectMachineId(tempId);
  }, [
    isShiftLocked,
    tempMachineName,
    tempMachineCode,
    selectedLine,
    selectedDate,
    selectedShift,
    rows,
    shiftWorkingMinutes,
    onRowsChange,
    onSelectMachineId,
    ensureSupervisorForAction,
  ]);

  // Master Data Quick Creates
  const handleQuickCreateOperator = async () => {
    if (!newOperatorName.trim()) return;
    setIsInlineSaving(true);
    setQuickAddError(null);
    try {
      await runWithFeedback(
        async () => {
          const res = await addOperatorMaster(newOperatorName);
          if (onRefreshMasterData) await onRefreshMasterData();

          if (draft) {
            const targetRunNo = quickAddTargetRunNo ?? (draft.runNo || 1);
            if (isMergedMode && currentMachineRuns.length >= 2) {
              updateSplitRun(targetRunNo, { operatorName: res.operator.name });
            } else {
              setDraft((prev) =>
                prev && (prev.runNo || 1) === targetRunNo
                  ? { ...prev, operatorName: res.operator.name }
                  : prev
              );
              if (onRowsChange) {
                const updated = rows.map((r) =>
                  r.machineId === draft.machineId && (r.runNo || 1) === targetRunNo
                    ? { ...r, operatorName: res.operator.name }
                    : r
                );
                onRowsChange(updated);
              }
            }
          }
          setQuickAddTargetRunNo(null);
          setNewOperatorName("");
          setShowAddOperatorModal(false);
          return res;
        },
        {
          loadingMessage: "Adding operator...",
          successTitle: "Operator Added",
          successDetail: `"${newOperatorName.trim()}" registered`,
          errorTitle: "Failed to Add Operator",
        }
      );
    } catch (err) {
      console.error("Failed to create operator:", err);
      setQuickAddError(err instanceof Error ? err.message : "Error creating operator");
    } finally {
      setIsInlineSaving(false);
    }
  };

  const handleQuickCreateItem = async () => {
    if (!newItemName.trim() || !newItemCode.trim() || !newItemOperation.trim()) return;
    setIsInlineSaving(true);
    setQuickAddError(null);
    try {
      await runWithFeedback(
        async () => {
          const res = await upsertItemMaster({
            itemName: newItemName,
            itemCode: newItemCode,
            operation: newItemOperation,
          });
          if (onRefreshMasterData) await onRefreshMasterData();

          if (draft) {
            const targetRunNo = quickAddTargetRunNo ?? (draft.runNo || 1);
            if (isMergedMode && currentMachineRuns.length >= 2) {
              updateSplitRun(targetRunNo, {
                itemId: res.item.id,
                itemName: res.item.itemName,
                operation: res.item.operation,
              });
            } else {
              const ct = Number(draft.cycleTime) || 0;
              const shiftMins =
                Number(draft.shiftWorkingMinutes ?? draft.totalWorkingMinutes) ||
                shiftWorkingMinutes ||
                465;
              const std = ct > 0 ? Math.floor(shiftMins / ct) : draft.stdOutput;

              const updatedDraft = {
                ...draft,
                itemId: res.item.id,
                itemName: res.item.itemName,
                operation: res.item.operation,
                stdOutput: std,
              };
              if ((draft.runNo || 1) === targetRunNo) {
                setDraft(updatedDraft);
              }

              if (onRowsChange) {
                const updated = rows.map((r) =>
                  r.machineId === draft.machineId && (r.runNo || 1) === targetRunNo
                    ? {
                        ...r,
                        itemId: res.item.id,
                        itemName: res.item.itemName,
                        operation: res.item.operation,
                        stdOutput: ct > 0 ? Math.floor(shiftMins / ct) : r.stdOutput,
                      }
                    : r
                );
                onRowsChange(updated);
              }
            }
          }
          setQuickAddTargetRunNo(null);
          setNewItemName("");
          setNewItemCode("");
          setNewItemOperation("");
          setShowAddItemModal(false);
          return res;
        },
        {
          loadingMessage: "Adding component item...",
          successTitle: "Item Added",
          successDetail: `"${newItemName.trim()}" registered`,
          errorTitle: "Failed to Add Item",
        }
      );
    } catch (err) {
      console.error("Failed to create item:", err);
      setQuickAddError(err instanceof Error ? err.message : "Error creating item");
    } finally {
      setIsInlineSaving(false);
    }
  };

  const openAddOperationModal = (runNo?: number) => {
    const targetRow =
      runNo !== undefined && isMergedMode
        ? currentMachineRuns.find((r) => (r.runNo || 1) === runNo)
        : draft;
    if (!targetRow?.itemId) {
      notifyError(
        "Select Item First",
        "Please select an Item / Component before adding a new Operation."
      );
      return;
    }
    setSplitAddOpRunNo(runNo ?? null);
    setNewOperationName("");
    setNewOperationCycleTime("");
    setQuickAddError(null);
    setShowAddOpInput(true);
  };

  const handleQuickCreateOperation = async () => {
    const opName = newOperationName.trim();
    const targetRunNo = splitAddOpRunNo ?? (draft?.runNo || 1);
    const targetRow =
      (isMergedMode
        ? currentMachineRuns.find((r) => (r.runNo || 1) === targetRunNo)
        : draft) || draft;
    if (!targetRow?.itemId) {
      setQuickAddError("Please select an Item first.");
      return;
    }
    if (!opName) {
      setQuickAddError("Please enter an operation name.");
      return;
    }

    const ctRaw = newOperationCycleTime.trim();
    const ctParsed = ctRaw === "" ? 0 : parseFloat(ctRaw);
    if (ctRaw !== "" && (Number.isNaN(ctParsed) || ctParsed < 0)) {
      setQuickAddError("Cycle time must be a valid non-negative number.");
      return;
    }
    const cleanOp = normalizeOperationLabel(opName) || opName;
    const ctRounded = ctParsed > 0 ? Number(ctParsed.toFixed(2)) : 0;

    // Prevent silent duplicate creation inside the same item
    const currentItem = items.find((i) => i.id === targetRow.itemId);
    if (currentItem) {
      const cleanCode = (currentItem.itemCode || "").trim().toLowerCase();
      const cleanName = (currentItem.itemName || "").trim().toLowerCase();
      const siblingOps = items.filter((it) => {
        const sameCode = cleanCode && (it.itemCode || "").trim().toLowerCase() === cleanCode;
        const sameName = cleanName && (it.itemName || "").trim().toLowerCase() === cleanName;
        return it.id === currentItem.id || sameCode || sameName;
      });
      const alreadyExists = siblingOps.some((it) =>
        parseOperationsList(it.operation).some(
          (op) => op.toLowerCase() === cleanOp.toLowerCase()
        )
      );
      if (alreadyExists) {
        setQuickAddError(`Operation "${cleanOp}" already exists for this item.`);
        return;
      }
    }

    setIsInlineSaving(true);
    setQuickAddError(null);
    try {
      await runWithFeedback(
        async () => {
          if (currentItem) {
            if (!normalizeOperationLabel(currentItem.operation)) {
              await upsertItemMaster({
                ...currentItem,
                operation: cleanOp,
              });
            } else {
              await upsertItemMaster({
                itemCode: currentItem.itemCode,
                itemName: currentItem.itemName,
                operation: cleanOp,
              });
            }
          }

          const baseMins =
            shiftWorkingMinutes || targetRow.shiftWorkingMinutes || rowShiftMins || 465;
          const otMins = Math.max(0, Number(targetRow.overtimeMinutes) || 0);
          const effectiveMins = baseMins + otMins;
          const ctToSave = ctRounded > 0 ? ctRounded : targetRow.cycleTime || 0;
          const stdToSave =
            ctToSave > 0 ? Math.floor(effectiveMins / ctToSave) : targetRow.stdOutput || 0;

          if (
            targetRow.machineId &&
            !targetRow.machineId.startsWith("temp_") &&
            !targetRow.isTempMachine &&
            targetRow.itemId &&
            ctToSave > 0
          ) {
            const ctRes = await upsertMachineItemCycleTime({
              machineId: targetRow.machineId,
              itemId: targetRow.itemId,
              operation: cleanOp,
              cycleTime: ctToSave,
              stdOutput: stdToSave,
            });
            if (ctRes && ctRes.success === false) {
              throw new Error(ctRes.error || "Failed to save cycle time.");
            }
          }

          if (onRefreshMasterData) await onRefreshMasterData();

          if (isMergedMode && currentMachineRuns.length >= 2) {
            if (ctRounded > 0) {
              updateSplitRun(targetRunNo, {
                operation: cleanOp,
                cycleTime: ctRounded,
              });
            } else {
              handleSplitOperationSelect(targetRunNo, cleanOp);
            }
          } else if (ctRounded > 0 && draft) {
            const isSplit = currentMachineRuns.length > 1;
            const targetStd = isSplit
              ? calculateSplitRowSuggestedStd(rows, draft.id, ctRounded, baseMins)
              : Math.floor(effectiveMins / ctRounded);
            updateDraft({
              operation: cleanOp,
              cycleTime: ctRounded,
              stdOutput: targetStd,
              shiftWorkingMinutes: baseMins,
              totalWorkingMinutes: effectiveMins,
            });
          } else {
            handleOperationSelect(cleanOp);
          }

          setShowAddOpInput(false);
          setSplitAddOpRunNo(null);
          setNewOperationName("");
          setNewOperationCycleTime("");
        },
        {
          loadingMessage: "Adding operation...",
          successTitle: "Operation Added",
          successDetail: `"${cleanOp}" saved & selected`,
          errorTitle: "Failed to Add Operation",
        }
      );
    } catch (err) {
      console.error("Failed to add operation:", err);
      setQuickAddError(err instanceof Error ? err.message : "Error adding operation");
    } finally {
      setIsInlineSaving(false);
    }
  };

  const handleQuickCreateMachine = async () => {
    if (!newMachineName.trim() || !newMachineCode.trim()) return;
    setIsInlineSaving(true);
    try {
      await runWithFeedback(
        async () => {
          const res = await upsertMachineMaster({
            name: newMachineName,
            code: newMachineCode,
            machineType: newMachineType,
            productionLine: selectedLine,
            sortOrder: lineMachines.length + 1,
          });
          if (onRefreshMasterData) await onRefreshMasterData();

          if (onRowsChange) {
            const newRow: MachineShiftRow = {
              id: `${selectedDate}_${selectedShift}_${selectedLine}_${res.machine.id}`,
              date: selectedDate,
              shift: selectedShift,
              productionLine: selectedLine,
              line: selectedLine,
              srNo: rows.length + 1,
              machineId: res.machine.id,
              machineCode: res.machine.code,
              machineName: res.machine.name,
              operatorName: "",
              itemId: "",
              itemName: "",
              operation: "",
              cycleTime: 0,
              totalWorkingMinutes: shiftWorkingMinutes || 465,
              stdOutput: 0,
              actualOutput: 0,
              rework: 0,
              breakdown: {
                noDisc: 0,
                change: 0,
                toolFixing: 0,
                power: 0,
                operator: 0,
                machineBreakdown: 0,
                fixProgSettings: 0,
                rework: 0,
                miscellaneous: 0,
              },
              remarks: "",
            };
            onRowsChange([...rows, newRow]);
          }
          setNewMachineName("");
          setNewMachineCode("");
          setNewMachineType("CNC");
          setShowAddMachineBar(false);
          return res;
        },
        {
          loadingMessage: "Adding machine...",
          successTitle: "Machine Added",
          successDetail: `"${newMachineName.trim()}" added to ${selectedLine}`,
          errorTitle: "Failed to Add Machine",
        }
      );
    } catch (err) {
      console.error("Failed to create machine inline:", err);
    } finally {
      setIsInlineSaving(false);
    }
  };

  const handleUpdateMachineDetails = async () => {
    if (!draft || !editMachineName.trim() || !editMachineCode.trim()) return;
    setIsInlineSaving(true);
    try {
      await runWithFeedback(
        async () => {
          const res = await upsertMachineMaster({
            id: draft.machineId,
            name: editMachineName.trim(),
            code: editMachineCode.trim(),
            machineType: editMachineType,
            productionLine: selectedLine,
          });
          if (onRefreshMasterData) await onRefreshMasterData();

          setDraft((prev) =>
            prev
              ? {
                  ...prev,
                  machineName: res.machine.name,
                  machineCode: res.machine.code,
                }
              : null
          );

          if (onRowsChange) {
            const updated = rows.map((r) =>
              r.machineId === draft.machineId
                ? { ...r, machineName: res.machine.name, machineCode: res.machine.code }
                : r
            );
            onRowsChange(updated);
          }

          setIsEditingMachine(false);
          return res;
        },
        {
          loadingMessage: "Saving machine...",
          successTitle: "Machine Updated",
          successDetail: `Updated ${editMachineName.trim()}`,
          errorTitle: "Failed to Update Machine",
        }
      );
    } catch (err) {
      console.error("Failed to update machine:", err);
      alert(err instanceof Error ? err.message : "Failed to update machine");
    } finally {
      setIsInlineSaving(false);
    }
  };

  // Build the list of run(s) targeted for save
  const getRunsForSave = useCallback((): MachineShiftRow[] => {
    if (!draft || !selectedMachineId) return [];
    const allMachineRuns = rows
      .filter((r) => r.machineId === selectedMachineId)
      .map((r) => ((r.runNo || 1) === (draft.runNo || 1) ? draft : r));
    return allMachineRuns.length > 0 ? allMachineRuns : [draft];
  }, [draft, selectedMachineId, rows]);

  // Focus the first missing Job & Cycle Setup input when returning to edit
  const focusJobSetupField = useCallback(
    (fieldKey: JobSetupFieldKey, runNo?: number) => {
      if (isMergedMode && currentMachineRuns.length >= 2 && runNo !== undefined) {
        const el = splitFieldRefs.current[`${runNo}_${fieldKey}`];
        if (el) {
          el.scrollIntoView({ block: "center", behavior: "smooth" });
          el.focus();
          return;
        }
      }
      if (fieldKey === "operator") {
        operatorSelectRef.current?.focus();
      } else if (fieldKey === "item") {
        itemSelectRef.current?.focus();
      } else if (fieldKey === "operation") {
        (operationSelectRef.current || operationTextRef.current)?.focus();
      } else if (fieldKey === "cycleTime") {
        cycleTimeInputRef.current?.focus();
      }
    },
    [isMergedMode, currentMachineRuns.length]
  );

  // Executes save flow (applying ±2m buffer & Merged DT reconciliation first).
  // When bypassValidation is true (confirmed via "Save Anyway" / "Save & Next Anyway"),
  // secondary setup/balance checks are skipped so incomplete entries always persist cleanly.
  const executeSave = (options?: { bypassValidation?: boolean }): boolean => {
    if (isShiftLocked || isSaving || !draft || !selectedMachineId) return false;
    if (!ensureSupervisorForAction("save machine details")) return false;

    const bypassValidation = Boolean(options?.bypassValidation);

    let runsToSave = getRunsForSave().map(sanitizeRunForSave);
    const baseShiftMins = getBaseShiftMins(runsToSave[0] || draft);
    if (isMergedSplitGroup(runsToSave)) {
      const combined = extractCombinedSplitTotals(runsToSave);
      runsToSave = allocateMergedSplitGroup(runsToSave, combined, baseShiftMins);
    }

    let autoBalancedCount = 0;
    const bufferOutcome = resolveMachineGroupTwoMinuteBuffer(
      runsToSave,
      baseShiftMins,
      lastEditedBdByKey
    );
    if (bufferOutcome.applied) {
      runsToSave = bufferOutcome.rows.map(sanitizeRunForSave);
      autoBalancedCount = bufferOutcome.adjustedCount;
      setEditingBdField(null);
      setEditingBdText("");
      applyMachineGroupUpdate(runsToSave);
    }

    const hasAnyActivity = runsToSave.some((r) => isRunActive(r));

    if (hasAnyActivity && !bypassValidation) {
      const activeShiftMins = shiftWorkingMinutes || draft.totalWorkingMinutes;
      const balance = calculateMachineGroupTimeBalance(runsToSave, selectedMachineId, activeShiftMins);

      if (!balance.isBalanced) {
        if (balance.missingCycleTime) {
          setValidationError(
            `Cycle Time is 0! Actual output was entered on ${draft.machineName}, but Cycle Time is missing. Please enter Cycle Time or select a configured Item.`
          );
        } else if (balance.isProductionExceeded) {
          setValidationError(
            `Wrong Entry: Productive time (${balance.productionMinutes}m) exceeds total shift duration (${balance.shiftMinutes} mins)! Please reduce Actual Output or verify Cycle Time.`
          );
        } else if (balance.isOver) {
          setValidationError(
            `Wrong Entry: Productive time (${balance.productionMinutes}m) + Breakdown (${balance.loggedBreakdownMinutes}m) = ${balance.totalAccountedMinutes} mins, which exceeds shift duration (${balance.shiftMinutes} mins) by ${Math.abs(balance.unaccountedMinutes)} mins!`
          );
        } else {
          setValidationError(
            `Missing Breakdown Time: Shift is ${balance.shiftMinutes} mins. Productive time is ${balance.productionMinutes} mins, leaving ${balance.requiredBreakdownMinutes} mins of breakdown time. You have logged ${balance.loggedBreakdownMinutes} mins — please fill the remaining ${balance.unaccountedMinutes} mins in Breakdown.`
          );
        }
        return false;
      }
    }

    setValidationError(null);

    if (onSaveMachineRuns) {
      onSaveMachineRuns(runsToSave, autoBalancedCount);
    } else {
      const targetSingle = runsToSave.find((r) => (r.runNo || 1) === (draft.runNo || 1)) || draft;
      const otMins = Math.round(Math.max(0, Number(targetSingle.overtimeMinutes) || 0));
      const baseMins = shiftWorkingMinutes || targetSingle.shiftWorkingMinutes || rowShiftMins || 465;
      onSaveMachine(
        sanitizeRunForSave({
          ...targetSingle,
          overtimeMinutes: otMins,
          shiftWorkingMinutes: baseMins,
          totalWorkingMinutes: baseMins + otMins,
        }),
        autoBalancedCount
      );
    }

    setHasUnsavedMachineEdits(false);
    setSaveSuccessMsg(true);
    setTimeout(() => setSaveSuccessMsg(false), 2500);
    return true;
  };

  // Prev / Next Machine Navigation
  const allNavigableMachines = useMemo(() => {
    if (
      draft &&
      selectedMachineId &&
      selectedMachineId !== PRODUCTION_STEP_ID &&
      !lineMachines.some((m) => m.id === selectedMachineId)
    ) {
      return [
        ...lineMachines,
        {
          id: draft.machineId,
          name: draft.machineName || "Temp Machine",
          code: draft.machineCode || "",
          line: draft.line || selectedLine,
          type: "TEMP",
          status: "active",
        },
      ];
    }
    return lineMachines;
  }, [lineMachines, draft, selectedMachineId, selectedLine]);

  const currentIdx = allNavigableMachines.findIndex((m) => m.id === selectedMachineId);
  const lastLineMachine =
    allNavigableMachines.length > 0
      ? allNavigableMachines[allNavigableMachines.length - 1]
      : null;
  const isLastMachine =
    currentIdx >= 0 && currentIdx === allNavigableMachines.length - 1;
  const prevMachine = currentIdx > 0 ? allNavigableMachines[currentIdx - 1] : null;
  const nextMachine =
    currentIdx >= 0 && currentIdx < allNavigableMachines.length - 1
      ? allNavigableMachines[currentIdx + 1]
      : null;

  const handlePrevMachine = useCallback(() => {
    if (isProductionStep) {
      if (lastLineMachine) {
        attemptSelectMachine(lastLineMachine.id, `open ${lastLineMachine.name}`);
        if (typeof window !== "undefined") {
          window.scrollTo({ top: 0, behavior: "instant" });
        }
      }
      return;
    }
    if (prevMachine) {
      attemptSelectMachine(prevMachine.id, `open ${prevMachine.name}`);
      if (typeof window !== "undefined") {
        window.scrollTo({ top: 0, behavior: "instant" });
      }
    }
  }, [isProductionStep, lastLineMachine, prevMachine, attemptSelectMachine]);

  const handleNextMachine = useCallback(() => {
    if (nextMachine) {
      attemptSelectMachine(nextMachine.id, `open ${nextMachine.name}`);
      if (typeof window !== "undefined") {
        window.scrollTo({ top: 0, behavior: "instant" });
      }
      return;
    }
    if (isLastMachine) {
      attemptSelectMachine(PRODUCTION_STEP_ID, "open Shift Production");
      if (typeof window !== "undefined") {
        window.scrollTo({ top: 0, behavior: "instant" });
      }
    }
  }, [nextMachine, isLastMachine, attemptSelectMachine]);

  // Submit entry:
  // 1) Supervisor gate remains a hard block.
  // 2) Full-shift downtime (actual = 0 & totalBd >= target or within ±2m buffer) saves directly with 0 popups.
  // 3) Otherwise, prompt if 1+ Job & Cycle Setup fields are missing, allowing "Save Anyway" / "Save & Next Anyway".
  const handleSubmit = (e?: React.FormEvent, advanceAfterSave = false) => {
    if (e) e.preventDefault();
    if (isShiftLocked || isSaving || !draft || !selectedMachineId || isProductionStep) return;
    if (!ensureSupervisorForAction("save machine details")) return;

    const saveMode: SaveMode = advanceAfterSave ? "save_and_next" : "save";
    const runsToSave = getRunsForSave();
    const checkedRuns = onSaveMachineRuns ? runsToSave : [draft];
    const fullShiftDt = isFullShiftDowntime(
      checkedRuns,
      shiftWorkingMinutes || draft.totalWorkingMinutes
    );

    if (!fullShiftDt) {
      const missingSummary = getMissingJobSetupFields(
        checkedRuns,
        draft.machineName,
        Boolean(onSaveMachineRuns)
      );

      if (missingSummary) {
        setPendingSaveIntent({ mode: saveMode, warning: missingSummary });
        return;
      }
    }

    const didSave = executeSave();
    if (didSave && saveMode === "save_and_next") {
      handleNextMachine();
    }
  };

  const handleGoBackAndFill = useCallback(() => {
    const firstMissingRun = pendingSaveIntent?.warning.runs[0];
    const firstMissingField = firstMissingRun?.fields[0]?.key;
    setPendingSaveIntent(null);

    if (!firstMissingRun || !firstMissingField) return;
    if (isMergedMode && currentMachineRuns.length >= 2) {
      requestAnimationFrame(() =>
        focusJobSetupField(firstMissingField, firstMissingRun.runNo)
      );
      return;
    }

    const currentRunNo = draft?.runNo || 1;
    if (firstMissingRun.runNo !== currentRunNo) {
      setActiveRunNo(firstMissingRun.runNo);
      requestAnimationFrame(() => {
        requestAnimationFrame(() => focusJobSetupField(firstMissingField));
      });
    } else {
      requestAnimationFrame(() => focusJobSetupField(firstMissingField));
    }
  }, [
    pendingSaveIntent,
    isMergedMode,
    currentMachineRuns.length,
    draft?.runNo,
    focusJobSetupField,
  ]);

  const handleConfirmSaveAnyway = () => {
    if (isSaving) return;
    const mode: SaveMode = pendingSaveIntent?.mode ?? "save";
    setPendingSaveIntent(null);
    const didSave = executeSave({ bypassValidation: true });
    if (didSave && mode === "save_and_next") {
      handleNextMachine();
    }
  };

  // Close missing-fields modal on Escape
  useEffect(() => {
    if (!missingFieldsWarning) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        handleGoBackAndFill();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [missingFieldsWarning, handleGoBackAndFill]);

  // Close quick-add modals on Escape
  useEffect(() => {
    if (!showAddOperatorModal && !showAddItemModal && !showAddOpInput) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape" && !isInlineSaving) {
        setShowAddOperatorModal(false);
        setShowAddItemModal(false);
        setShowAddOpInput(false);
        setSplitAddOpRunNo(null);
        setQuickAddError(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showAddOperatorModal, showAddItemModal, showAddOpInput, isInlineSaving]);

  // Render quick add modals
  const renderQuickAddModals = () => {
    if (!showAddOperatorModal && !showAddItemModal && !showAddOpInput) return null;

    const targetOpRunNo = splitAddOpRunNo ?? (draft?.runNo || 1);
    const targetOpRow =
      (isMergedMode
        ? currentMachineRuns.find((r) => (r.runNo || 1) === targetOpRunNo)
        : draft) || draft;
    const targetOpItem = items.find((i) => i.id === targetOpRow?.itemId);
    const closeAllQuickModals = () => {
      if (isInlineSaving) return;
      setShowAddOperatorModal(false);
      setShowAddItemModal(false);
      setShowAddOpInput(false);
      setSplitAddOpRunNo(null);
      setNewOperatorName("");
      setNewItemCode("");
      setNewItemName("");
      setNewItemOperation("");
      setNewOperationName("");
      setNewOperationCycleTime("");
      setQuickAddError(null);
    };

    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-2xs"
        role="dialog"
        aria-modal="true"
        onClick={closeAllQuickModals}
      >
        <div
          className="bg-white rounded-xl shadow-2xl border border-slate-200 w-full max-w-md overflow-hidden"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="px-4 py-3 bg-slate-900 text-white flex items-center justify-between">
            <div className="flex items-center gap-2">
              {showAddOperatorModal ? (
                <UserPlus className="w-4 h-4 text-emerald-400" />
              ) : showAddOpInput ? (
                <Wrench className="w-4 h-4 text-emerald-400" />
              ) : (
                <PackagePlus className="w-4 h-4 text-emerald-400" />
              )}
              <h3 className="text-sm font-bold tracking-tight">
                {showAddOperatorModal
                  ? "Add New Operator"
                  : showAddOpInput
                  ? "Add New Operation"
                  : "Add New Item & Operation"}
              </h3>
            </div>
            <button
              type="button"
              disabled={isInlineSaving}
              onClick={closeAllQuickModals}
              className="text-slate-400 hover:text-white p-1 rounded disabled:opacity-40 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {showAddOperatorModal ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleQuickCreateOperator();
              }}
              className="p-4 space-y-3.5"
            >
              {quickAddError && (
                <div className="p-2 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded font-medium">
                  {quickAddError}
                </div>
              )}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Operator Full Name *
                </label>
                <input
                  type="text"
                  inputMode="text"
                  enterKeyHint="done"
                  autoFocus
                  required
                  value={newOperatorName}
                  onChange={(e) => setNewOperatorName(e.target.value)}
                  placeholder="e.g. Ramesh Kumar"
                  className="w-full min-h-[44px] md:min-h-0 text-base md:text-sm px-3 py-2 border border-slate-300 rounded-md focus:border-slate-800 focus:outline-none"
                />
              </div>
              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  disabled={isInlineSaving}
                  onClick={() => {
                    setShowAddOperatorModal(false);
                    setNewOperatorName("");
                  }}
                  className="px-3 py-1.5 text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isInlineSaving || !newOperatorName.trim()}
                  className="px-4 py-1.5 text-xs font-bold text-white bg-slate-900 hover:bg-slate-800 disabled:bg-slate-400 rounded shadow-xs transition-colors inline-flex items-center gap-1.5"
                >
                  {isInlineSaving && <Spinner size="xs" />}
                  <span>{isInlineSaving ? "Adding..." : "Add & Assign"}</span>
                </button>
              </div>
            </form>
          ) : showAddOpInput ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleQuickCreateOperation();
              }}
              className="p-4 space-y-3.5"
            >
              <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-xs space-y-0.5">
                <div className="text-slate-500 font-medium">
                  Machine:{" "}
                  <strong className="text-slate-900">
                    {targetOpRow?.machineName || "Selected Machine"}
                  </strong>
                  {isMergedMode && currentMachineRuns.length >= 2 && (
                    <span className="ml-1.5 font-mono text-indigo-700 font-bold">
                      (Run #{targetOpRunNo})
                    </span>
                  )}
                </div>
                <div className="text-slate-500 font-medium">
                  Item:{" "}
                  <strong className="text-slate-900">
                    {targetOpItem
                      ? `${targetOpItem.itemCode ? `${targetOpItem.itemCode} — ` : ""}${targetOpItem.itemName}`
                      : targetOpRow?.itemName || "—"}
                  </strong>
                </div>
              </div>

              {quickAddError && (
                <div className="p-2 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded font-medium">
                  {quickAddError}
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Operation Name *
                </label>
                <input
                  type="text"
                  inputMode="text"
                  enterKeyHint="next"
                  autoFocus
                  required
                  value={newOperationName}
                  onChange={(e) => {
                    setNewOperationName(e.target.value);
                    if (quickAddError) setQuickAddError(null);
                  }}
                  placeholder="e.g. OP-20 / Milling"
                  className="w-full min-h-[44px] md:min-h-0 text-base md:text-sm px-3 py-2 border border-slate-300 rounded-md focus:border-slate-800 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Cycle Time (min){" "}
                  <span className="font-normal text-slate-500">(optional)</span>
                </label>
                <input
                  type="number"
                  step="any"
                  min="0"
                  inputMode="decimal"
                  enterKeyHint="done"
                  value={newOperationCycleTime}
                  onChange={(e) => {
                    setNewOperationCycleTime(e.target.value);
                    if (quickAddError) setQuickAddError(null);
                  }}
                  placeholder="e.g. 1.25"
                  className="w-full min-h-[44px] md:min-h-0 text-base md:text-sm px-3 py-2 border border-slate-300 rounded-md font-mono focus:border-slate-800 focus:outline-none"
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  If entered, saves standard cycle time for this machine &amp; recalculates Std Output immediately.
                </p>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  disabled={isInlineSaving}
                  onClick={closeAllQuickModals}
                  className="min-h-[40px] md:min-h-0 px-3 py-1.5 text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded transition-colors cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isInlineSaving || !newOperationName.trim()}
                  className="min-h-[40px] md:min-h-0 px-4 py-1.5 text-xs font-bold text-white bg-slate-900 hover:bg-slate-800 disabled:bg-slate-400 rounded shadow-xs transition-colors inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {isInlineSaving && <Spinner size="xs" />}
                  <span>{isInlineSaving ? "Saving..." : "Add Operation"}</span>
                </button>
              </div>
            </form>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleQuickCreateItem();
              }}
              className="p-4 space-y-3"
            >
              {quickAddError && (
                <div className="p-2 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded font-medium">
                  {quickAddError}
                </div>
              )}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Item Code / Part No. *
                </label>
                <input
                  type="text"
                  inputMode="text"
                  enterKeyHint="next"
                  autoFocus
                  required
                  value={newItemCode}
                  onChange={(e) => setNewItemCode(e.target.value)}
                  placeholder="e.g. DRG-101"
                  className="w-full min-h-[44px] md:min-h-0 text-base md:text-sm px-3 py-2 border border-slate-300 rounded font-mono focus:border-slate-800 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Item / Component Name *
                </label>
                <input
                  type="text"
                  inputMode="text"
                  enterKeyHint="next"
                  required
                  value={newItemName}
                  onChange={(e) => setNewItemName(e.target.value)}
                  placeholder="e.g. Differential Housing"
                  className="w-full min-h-[44px] md:min-h-0 text-base md:text-sm px-3 py-2 border border-slate-300 rounded focus:border-slate-800 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Operation Description *
                </label>
                <input
                  type="text"
                  inputMode="text"
                  enterKeyHint="done"
                  required
                  value={newItemOperation}
                  onChange={(e) => setNewItemOperation(e.target.value)}
                  placeholder="e.g. OP-10 Turning"
                  className="w-full min-h-[44px] md:min-h-0 text-base md:text-sm px-3 py-2 border border-slate-300 rounded focus:border-slate-800 focus:outline-none"
                />
              </div>
              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  disabled={isInlineSaving}
                  onClick={() => {
                    setShowAddItemModal(false);
                    setNewItemCode("");
                    setNewItemName("");
                    setNewItemOperation("");
                  }}
                  className="px-3 py-1.5 text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={
                    isInlineSaving ||
                    !newItemName.trim() ||
                    !newItemCode.trim() ||
                    !newItemOperation.trim()
                  }
                  className="px-4 py-1.5 text-xs font-bold text-white bg-slate-900 hover:bg-slate-800 disabled:bg-slate-400 rounded shadow-xs transition-colors inline-flex items-center gap-1.5"
                >
                  {isInlineSaving && <Spinner size="xs" />}
                  <span>{isInlineSaving ? "Adding..." : "Add & Select"}</span>
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    );
  };

  const renderShiftInchargeStrip = () =>
    onChangeShiftInchargeName ? (
      <ShiftInchargeBar
        compact
        autoSaveOnSelectOrBlur
        shiftIncharges={masterData?.shiftIncharges ?? []}
        usedShiftIncharges={masterData?.usedShiftIncharges ?? []}
        value={shiftInchargeName}
        savedValue={savedShiftInchargeName}
        onChange={onChangeShiftInchargeName}
        onSave={onSaveShiftIncharge}
        onRefreshMasterData={onRefreshMasterData}
        selectedShift={selectedShift}
        selectedLine={selectedLine}
        isReadOnly={isShiftLocked}
        isSaving={isSavingIncharge}
        isLoading={isShiftLoading}
        inputRef={supervisorInputRef}
        highlightPulse={supervisorHighlightPulse}
        isRequiredMissing={!hasSupervisor && !isShiftLocked && !isShiftLoading}
      />
    ) : null;

  const handleSaveShiftProductionClick = () => {
    if (!ensureSupervisorForAction("save shift production")) return;
    onSaveShiftItemProduction?.(shiftItemTotals);
  };

  const renderSupervisorModal = () => (
    <SupervisorRequiredModal
      isOpen={showSupervisorModal}
      logDate={selectedDate}
      shift={selectedShift}
      line={selectedLine}
      attemptedAction={supervisorModalAction}
      onClose={() => setShowSupervisorModal(false)}
      onFocusSupervisor={handleFocusSupervisorInput}
    />
  );

  // ============================================================================
  // FINAL STEP: SHIFT PRODUCTION (PRE-QC) VIEW
  // ============================================================================
  if (isProductionStep && !isSupervisorBlocked) {
    return (
      <div
        className={`w-full space-y-3 ${
          effectivePwaMode ? "pb-36 md:pb-16 lg:pb-6" : "pb-24 lg:pb-6"
        }`}
      >
        {/* Shift Lock Banner */}
        {isShiftLocked && (
          <div className="bg-rose-950 border border-rose-500/60 rounded-lg p-2.5 sm:p-3 text-rose-100 flex flex-wrap items-center justify-between gap-2 shadow-xs text-xs font-semibold">
            <div className="flex items-center gap-2">
              <Lock className="w-4 h-4 text-rose-400 shrink-0" />
              <span>{shiftLock?.reason || "Shift Locked — 30-minute grace window expired."}</span>
            </div>
            <span className="text-[10px] font-bold uppercase tracking-wider bg-rose-900 text-rose-200 px-2 py-0.5 rounded border border-rose-700">
              Read-Only
            </span>
          </div>
        )}

        {/* Grace Period Banner */}
        {!isShiftLocked && shiftLock?.status === "grace_period" && (
          <div className="bg-amber-950 border border-amber-500/60 rounded-lg p-2.5 sm:p-3 text-amber-100 flex flex-wrap items-center justify-between gap-2 shadow-xs text-xs font-semibold">
            <div className="flex items-center gap-2">
              <span className="text-sm animate-pulse">⏳</span>
              <span>
                Shift ended — <strong>{shiftLock.remainingMinutes} mins left</strong> to complete logging.
              </span>
            </div>
            <span className="text-[10px] font-bold uppercase tracking-wider bg-amber-800 text-amber-100 px-2 py-0.5 rounded border border-amber-600">
              Grace Active
            </span>
          </div>
        )}

        {/* Sticky Top Header */}
        <div className="bg-slate-900 text-white rounded-lg px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 shadow-2xs">
          <div className="flex items-center gap-2 flex-wrap min-w-0">
            <button
              type="button"
              onClick={() => onSelectMachineId(null)}
              className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white text-xs font-semibold flex items-center gap-1 transition-colors shrink-0 cursor-pointer"
              title="Return to machines grid"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Machines</span>
            </button>

            {lastLineMachine && (
              <button
                type="button"
                onClick={handlePrevMachine}
                className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 hover:text-white text-xs font-semibold flex items-center gap-1 transition-colors shrink-0 border border-slate-700 cursor-pointer"
                title={`Back to last machine: ${lastLineMachine.name}`}
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>← Back to Last Machine</span>
              </button>
            )}

            {effectivePwaMode && openPwaCheckInModal && (
              <button
                type="button"
                onClick={() => handleOpenShiftLineSwitch(true)}
                className="min-h-[38px] md:min-h-0 px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-emerald-300 hover:text-emerald-200 text-xs font-semibold flex items-center gap-1 transition-colors shrink-0 cursor-pointer"
                title="Switch Date, Shift, Line, or Supervisor"
              >
                <ArrowLeftRight className="w-3.5 h-3.5 shrink-0" />
                <span>Shift / Line</span>
              </button>
            )}

            <div className="flex items-center gap-2 flex-wrap min-w-0 pl-1">
              <Package className="w-4 h-4 text-emerald-400 shrink-0" />
              <h2 className="text-sm sm:text-base font-extrabold text-white tracking-tight">
                Final Step — Shift Production (Pre-QC)
              </h2>
              <span className="text-[11px] text-slate-300 font-mono">
                {formatDisplayDate(selectedDate)} · {selectedShift} · {selectedLine}
              </span>
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                  hasSavedProduction
                    ? "bg-emerald-900/90 text-emerald-200 border-emerald-500/50"
                    : "bg-amber-900/90 text-amber-200 border-amber-500/50"
                }`}
              >
                {hasSavedProduction
                  ? `Saved (${totalPreQcPcs.toLocaleString()} pcs)`
                  : "Pending"}
              </span>
            </div>
          </div>

          {!isShiftLocked && onSaveShiftItemProduction && (
            <button
              type="button"
              disabled={isSaving}
              onClick={handleSaveShiftProductionClick}
              className="px-3.5 py-1.5 rounded-md font-bold text-xs uppercase tracking-wider bg-emerald-600 hover:bg-emerald-500 text-white flex items-center gap-1.5 shadow-xs transition-colors cursor-pointer disabled:opacity-50"
            >
              {isSaving ? <Spinner size="xs" /> : <Check className="w-3.5 h-3.5" />}
              <span>{isSaving ? "Saving..." : "Save Shift Production"}</span>
            </button>
          )}
        </div>

        {/* Main Pre-QC Production Table */}
        {renderShiftInchargeStrip()}

        <ShiftProductionSection
          key={`${selectedDate}_${selectedShift}_${selectedLine}`}
          rows={rows}
          items={items ?? []}
          shiftItemTotals={shiftItemTotals}
          onShiftItemTotalsChange={onShiftItemTotalsChange}
          selectedDate={selectedDate}
          selectedShift={selectedShift}
          selectedLine={selectedLine}
          isReadOnly={isShiftLocked}
          isSaving={isSaving}
          title={`Final Step — Shift Production (Pre-QC) · ${formatDisplayDate(selectedDate)} · ${selectedShift} · ${selectedLine}`}
          subtitle="Review all items produced on this shift, verify or add manual items, and save Pre-QC finished production counts."
          badgeText={
            hasSavedProduction
              ? `Saved (${totalPreQcPcs.toLocaleString()} pcs)`
              : "Pending Entry"
          }
          saveButtonLabel="Save Shift Production"
          onSave={
            onSaveShiftItemProduction
              ? handleSaveShiftProductionClick
              : undefined
          }
        />

        {/* Desktop Bottom Navigation Strip */}
        <div className="hidden lg:flex items-center justify-between gap-2 pt-2 border-t border-slate-200">
          <button
            type="button"
            onClick={handlePrevMachine}
            disabled={!lastLineMachine}
            className="h-8 px-3 text-xs font-medium rounded-md border border-slate-300 bg-white hover:bg-slate-50 disabled:bg-slate-100 disabled:text-slate-400 text-slate-700 flex items-center gap-1.5 transition-colors cursor-pointer disabled:cursor-not-allowed"
          >
            <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
            <span>
              {lastLineMachine
                ? `Back to Last Machine (${lastLineMachine.name})`
                : "Back to Machines"}
            </span>
          </button>

          <span className="text-xs font-mono font-semibold text-emerald-700">
            Final Step · Shift Production (Pre-QC): {totalPreQcPcs.toLocaleString()} pcs
          </span>

          {!isShiftLocked && onSaveShiftItemProduction ? (
            <button
              type="button"
              disabled={isSaving}
              onClick={handleSaveShiftProductionClick}
              className="h-8 px-3.5 text-xs font-bold rounded-md bg-emerald-600 hover:bg-emerald-500 text-white flex items-center gap-1.5 transition-colors shadow-xs cursor-pointer disabled:opacity-50"
            >
              {isSaving ? <Spinner size="xs" /> : <Check className="w-3.5 h-3.5 shrink-0" />}
              <span>{isSaving ? "Saving..." : "Save Shift Production"}</span>
            </button>
          ) : (
            <span className="text-xs text-slate-400">Read-Only</span>
          )}
        </div>

        {/* Mobile Sticky Bottom Bar */}
        <div
          className={`lg:hidden fixed left-0 right-0 z-40 bg-white/95 backdrop-blur-xs border-t border-slate-200 px-3 py-2 shadow-lg flex items-center justify-between gap-2 ${
            effectivePwaMode ? "bottom-[56px] md:bottom-0" : "bottom-0"
          }`}
        >
          <button
            type="button"
            onClick={handlePrevMachine}
            disabled={!lastLineMachine}
            className="min-h-[40px] px-3 rounded-md border border-slate-300 bg-white active:bg-slate-100 disabled:opacity-40 text-xs font-semibold text-slate-800 flex items-center gap-1 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
            <span>Last Machine</span>
          </button>

          {!isShiftLocked && onSaveShiftItemProduction && (
            <button
              type="button"
              disabled={isSaving}
              onClick={handleSaveShiftProductionClick}
              className="min-h-[42px] px-4 rounded-lg font-bold text-xs text-white bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 flex items-center gap-1.5 shadow-md cursor-pointer disabled:opacity-50"
            >
              {isSaving ? <Spinner size="xs" /> : <Check className="w-4 h-4 shrink-0" />}
              <span>{isSaving ? "Saving..." : "Save Shift Production"}</span>
            </button>
          )}
        </div>
        {renderSupervisorModal()}
      </div>
    );
  }

  // ============================================================================
  // PART 1: HIGH-DENSITY MACHINE PICKER GRID (when no machine is selected or supervisor missing)
  // ============================================================================
  if (isSupervisorBlocked || !selectedMachineId || !draft) {
    // Filter memoized machine card entries by status pill & search query
    const filteredEntries = machineCardEntries.filter((entry) => {
      const { machine, machRuns, summary, hasTimeMismatch } = entry;
      if (gridStatusFilter === "active" && !summary.hasAnyData) return false;
      if (gridStatusFilter === "pending" && summary.hasAnyData) return false;
      if (gridStatusFilter === "mismatch" && !hasTimeMismatch) return false;

      if (gridSearchQuery.trim()) {
        const q = gridSearchQuery.toLowerCase();
        const matchesName = (machine.name || "").toLowerCase().includes(q);
        const matchesCode = (machine.code || "").toLowerCase().includes(q);
        const matchesItem =
          summary.items.some((it) => it.toLowerCase().includes(q)) ||
          machRuns.some((r) => (r.itemName || "").toLowerCase().includes(q));
        const matchesOp =
          summary.operators.some((op) => op.toLowerCase().includes(q)) ||
          summary.operations.some((op) => op.toLowerCase().includes(q));
        if (!matchesName && !matchesCode && !matchesItem && !matchesOp) return false;
      }
      return true;
    });

    return (
      <div className="w-full space-y-3">
        {/* Shift Lock Banner */}
        {isShiftLocked && (
          <div className="bg-rose-950 border border-rose-500/60 rounded-lg p-2.5 sm:p-3 text-rose-100 flex flex-wrap items-center justify-between gap-2 shadow-xs text-xs font-semibold">
            <div className="flex items-center gap-2">
              <Lock className="w-4 h-4 text-rose-400 shrink-0" />
              <span>{shiftLock?.reason || "Shift Locked — 30-minute grace window expired."}</span>
            </div>
            <span className="text-[10px] font-bold uppercase tracking-wider bg-rose-900 text-rose-200 px-2 py-0.5 rounded border border-rose-700">
              Read-Only
            </span>
          </div>
        )}

        {/* Grace Period Banner */}
        {!isShiftLocked && shiftLock?.status === "grace_period" && (
          <div className="bg-amber-950 border border-amber-500/60 rounded-lg p-2.5 sm:p-3 text-amber-100 flex flex-wrap items-center justify-between gap-2 shadow-xs text-xs font-semibold">
            <div className="flex items-center gap-2">
              <span className="text-sm animate-pulse">⏳</span>
              <span>
                Shift ended — <strong>{shiftLock.remainingMinutes} mins left</strong> to complete logging.
              </span>
            </div>
            <span className="text-[10px] font-bold uppercase tracking-wider bg-amber-800 text-amber-100 px-2 py-0.5 rounded border border-amber-600">
              Grace Active
            </span>
          </div>
        )}

        {/* PWA Active Shift Context Bar with Change Shift / Line Trigger */}
        {effectivePwaMode && openPwaCheckInModal && (
          <div className="bg-white rounded-lg border border-slate-200 px-3 py-2.5 shadow-2xs flex flex-wrap items-center justify-between gap-2.5">
            <div className="min-w-0">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 leading-none mb-1">
                Active Shift
              </div>
              <div className="text-xs sm:text-sm font-extrabold text-slate-900 flex flex-wrap items-center gap-1.5">
                <span className="px-1.5 py-0.5 rounded bg-teal-50 text-teal-800 border border-teal-200">
                  {selectedLine}
                </span>
                <span>·</span>
                <span>{shortShiftCode}</span>
                <span>·</span>
                <span className="font-mono text-slate-700">{formatDisplayDate(selectedDate)}</span>
                {shiftInchargeName?.trim() && (
                  <>
                    <span>·</span>
                    <span className="text-slate-600 font-semibold truncate">
                      {shiftInchargeName.trim()}
                    </span>
                  </>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => handleOpenShiftLineSwitch(false)}
              className="min-h-[44px] px-3.5 py-2 text-sm font-semibold rounded-lg bg-slate-900 hover:bg-slate-800 text-white active:scale-[0.98] transition-all flex items-center gap-1.5 shrink-0 shadow-xs cursor-pointer"
            >
              <ArrowLeftRight className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>Change Shift / Line</span>
            </button>
          </div>
        )}

        {/* Top Control Strip */}
        {renderShiftInchargeStrip()}

        {isSupervisorBlocked && !isShiftLoading && (
          <div className="bg-amber-50 border border-amber-300 border-l-4 border-l-rose-500 rounded-lg px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-950 shadow-2xs">
            <div className="flex items-center gap-2 font-semibold">
              <Lock className="w-3.5 h-3.5 text-rose-600 shrink-0" />
              <span>
                Machine entry locked — enter <strong>Shift / Line Supervisor</strong> above before opening any machine or production step
              </span>
            </div>
            <button
              type="button"
              onClick={handleFocusSupervisorInput}
              className="px-2.5 py-1 rounded bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold transition-colors cursor-pointer"
            >
              Enter Supervisor
            </button>
          </div>
        )}

        <div className="bg-white p-2.5 rounded-lg border border-slate-200 shadow-2xs flex flex-wrap items-center justify-between gap-2">
          {/* Left: Search input */}
          <div className="relative flex-1 min-w-[180px] max-w-xs">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              inputMode="search"
              enterKeyHint="search"
              placeholder="Filter machine, part, operator..."
              value={gridSearchQuery}
              onChange={(e) => setGridSearchQuery(e.target.value)}
              className="w-full min-h-[44px] md:min-h-0 pl-8 pr-3 py-1.5 text-base md:text-xs bg-slate-50 border border-slate-200 rounded-md text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-slate-800 focus:outline-none"
            />
          </div>

          {/* Center: Status filter pills + Logged progress counter */}
          <div className="flex items-center gap-1 bg-slate-100 p-0.5 rounded-md flex-wrap">
            <span
              className="px-2 py-1 text-[11px] font-mono font-bold text-slate-700 bg-white/80 border border-slate-200 rounded"
              title="Completed machines (Filled + 0% Availability full-shift DT)"
            >
              Logged: {countLogged} / {lineMachines.length}
            </span>
            <button
              type="button"
              onClick={() => setGridStatusFilter("all")}
              className={`px-2.5 py-1 text-[11px] font-bold rounded transition-colors ${
                gridStatusFilter === "all"
                  ? "bg-white text-slate-900 shadow-2xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              All ({lineMachines.length})
            </button>
            <button
              type="button"
              onClick={() => setGridStatusFilter("active")}
              className={`px-2.5 py-1 text-[11px] font-bold rounded transition-colors ${
                gridStatusFilter === "active"
                  ? "bg-emerald-600 text-white shadow-2xs"
                  : "text-emerald-800 hover:bg-emerald-50"
              }`}
            >
              Active ({countActive})
            </button>
            <button
              type="button"
              onClick={() => setGridStatusFilter("pending")}
              className={`px-2.5 py-1 text-[11px] font-bold rounded transition-colors ${
                gridStatusFilter === "pending"
                  ? "bg-slate-700 text-white shadow-2xs"
                  : "text-slate-600 hover:bg-slate-200"
              }`}
            >
              Pending ({countPending})
            </button>
            {countMismatch > 0 && (
              <button
                type="button"
                onClick={() => setGridStatusFilter("mismatch")}
                className={`px-2.5 py-1 text-[11px] font-bold rounded transition-colors ${
                  gridStatusFilter === "mismatch"
                    ? "bg-rose-600 text-white shadow-2xs"
                    : "text-rose-700 hover:bg-rose-50"
                }`}
              >
                Mismatch ({countMismatch})
              </button>
            )}
            <span className="hidden sm:inline-block h-4 w-px bg-slate-300 mx-0.5" />
            <button
              type="button"
              onClick={() => attemptSelectMachine(PRODUCTION_STEP_ID, "open Shift Production")}
              className={`px-2.5 py-1 text-[11px] font-bold rounded flex items-center gap-1.5 transition-colors cursor-pointer ${
                isSupervisorBlocked
                  ? "bg-slate-100 text-slate-600 border border-slate-300 hover:border-rose-300"
                  : hasSavedProduction
                  ? "bg-teal-50 text-teal-800 border border-teal-300 hover:bg-teal-100"
                  : "bg-amber-50 text-amber-800 border border-amber-300 hover:bg-amber-100"
              }`}
              title={
                isSupervisorBlocked
                  ? "Locked — enter Shift / Line Supervisor first"
                  : "Open Final Step: Shift Production (Pre-QC)"
              }
            >
              {isSupervisorBlocked ? (
                <Lock className="w-3 h-3 text-rose-500 shrink-0" />
              ) : (
                <Package className="w-3 h-3 shrink-0" />
              )}
              <span>Production</span>
              <span className="font-mono">
                {isSupervisorBlocked
                  ? "Locked"
                  : hasSavedProduction
                  ? `${totalPreQcPcs.toLocaleString()} pcs`
                  : "Pending"}
              </span>
            </button>
          </div>

          {/* Right: + Add Temp Machine & Quick Action buttons */}
          {!isShiftLocked && (
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => {
                  if (!ensureSupervisorForAction("add a temporary machine")) return;
                  setShowAddTempMachineBar((prev) => !prev);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-bold rounded bg-amber-600 hover:bg-amber-500 text-white shadow-2xs transition-colors cursor-pointer"
                title="Add temporary machine to this shift (not saved to Master Data)"
              >
                <Plus className="w-3 h-3" />
                <span>+ Temp Machine</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!ensureSupervisorForAction("add a permanent machine")) return;
                  setShowAddMachineBar((prev) => !prev);
                }}
                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold rounded bg-slate-900 hover:bg-slate-800 text-white shadow-2xs transition-colors cursor-pointer"
              >
                <Plus className="w-3 h-3 text-emerald-400" />
                <span>Machine</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!ensureSupervisorForAction("add an operator")) return;
                  setShowAddOperatorModal(true);
                }}
                className="hidden sm:inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold rounded bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-300 transition-colors"
              >
                <UserPlus className="w-3 h-3 text-emerald-600" />
                <span>Operator</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!ensureSupervisorForAction("add an item")) return;
                  setShowAddItemModal(true);
                }}
                className="hidden sm:inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold rounded bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-300 transition-colors"
              >
                <PackagePlus className="w-3 h-3 text-emerald-600" />
                <span>Item</span>
              </button>
            </div>
          )}
        </div>

        {/* Inline Add Machine Strip */}
        {showAddMachineBar && !isShiftLocked && (
          <div className="flex flex-wrap items-center gap-2 p-2.5 bg-slate-50 border border-slate-300 rounded-lg shadow-2xs">
            <span className="text-xs font-bold text-slate-700">
              New Permanent Machine ({selectedLine}):
            </span>
            <input
              type="text"
              inputMode="text"
              enterKeyHint="next"
              placeholder="Machine Name (e.g. MAKINO-130)"
              value={newMachineName}
              onChange={(e) => setNewMachineName(e.target.value)}
              className="min-h-[44px] md:min-h-0 px-2 py-1 text-base md:text-xs border border-slate-300 rounded bg-white text-slate-900 focus:outline-none focus:border-slate-800"
            />
            <input
              type="text"
              inputMode="text"
              enterKeyHint="done"
              placeholder="Code (e.g. MC-130)"
              value={newMachineCode}
              onChange={(e) => setNewMachineCode(e.target.value)}
              className="min-h-[44px] md:min-h-0 px-2 py-1 text-base md:text-xs border border-slate-300 rounded bg-white text-slate-900 w-28 md:w-24 font-mono focus:outline-none focus:border-slate-800"
            />
            <select
              value={newMachineType}
              onChange={(e) => setNewMachineType(e.target.value)}
              className="px-2 py-1 text-xs border border-slate-300 rounded bg-white text-slate-800"
            >
              <option value="CNC">CNC</option>
              <option value="VMC">VMC</option>
              <option value="SPM">SPM</option>
              <option value="LATHE">LATHE</option>
            </select>
            <button
              type="button"
              disabled={isInlineSaving || !newMachineName.trim() || !newMachineCode.trim()}
              onClick={handleQuickCreateMachine}
              className="px-3 py-1 text-xs font-bold bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded shadow-2xs transition-colors inline-flex items-center gap-1.5"
            >
              {isInlineSaving && <Spinner size="xs" />}
              <span>{isInlineSaving ? "Saving..." : "Create Machine"}</span>
            </button>
            <button
              type="button"
              onClick={() => setShowAddMachineBar(false)}
              className="px-2 py-1 text-xs text-slate-600 hover:text-slate-800"
            >
              Cancel
            </button>
          </div>
        )}

        {/* Inline Add Temp Machine Strip */}
        {showAddTempMachineBar && !isShiftLocked && (
          <div className="flex flex-wrap items-center gap-2 p-2.5 bg-amber-50 border border-amber-300 rounded-lg shadow-2xs">
            <span className="text-xs font-bold text-amber-900 flex items-center gap-1">
              <span className="px-1.5 py-0.2 rounded text-[9px] bg-amber-500 text-slate-950 font-black tracking-wider uppercase">
                TEMP
              </span>
              <span>Temporary Machine:</span>
            </span>
            <input
              type="text"
              inputMode="text"
              enterKeyHint="next"
              placeholder="Machine Name * (e.g. EXTRA-CNC-01)"
              value={tempMachineName}
              onChange={(e) => setTempMachineName(e.target.value)}
              className="min-h-[44px] md:min-h-0 px-2 py-1 text-base md:text-xs border border-amber-300 rounded bg-white text-slate-900 font-medium placeholder-slate-400 focus:outline-none focus:border-amber-600"
            />
            <input
              type="text"
              inputMode="text"
              enterKeyHint="done"
              placeholder="Code (Optional)"
              value={tempMachineCode}
              onChange={(e) => setTempMachineCode(e.target.value)}
              className="min-h-[44px] md:min-h-0 px-2 py-1 text-base md:text-xs border border-amber-300 rounded bg-white text-slate-900 font-mono placeholder-slate-400 w-32 md:w-28 focus:outline-none focus:border-amber-600"
            />
            <button
              type="button"
              onClick={handleAddTempMachine}
              className="px-3 py-1 text-xs font-bold bg-amber-600 hover:bg-amber-500 text-white rounded transition-colors cursor-pointer"
            >
              Add & Open
            </button>
            <button
              type="button"
              onClick={() => {
                setShowAddTempMachineBar(false);
                setTempMachineName("");
                setTempMachineCode("");
              }}
              className="px-2 py-1 text-xs text-slate-600 hover:text-slate-800"
            >
              Cancel
            </button>
          </div>
        )}

        {/* Responsive High-Density Machine Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-2 sm:gap-2.5">
          {filteredEntries.map((entry) => {
            const {
              machine,
              index,
              machRuns,
              summary,
              balance,
              hasTimeMismatch,
              machIsMerged,
              isTemp,
            } = entry;

            const efficiency =
              summary.stdOutput > 0
                ? calculateEfficiency(summary.actualOutput, summary.stdOutput)
                : 0;
            const topBdColor = summary.topBdKey
              ? getDtCategoryColor(summary.topBdKey)
              : null;

            const cardBorderClass = isSupervisorBlocked
              ? "border-l-4 border-l-slate-400 bg-slate-50/85 border-slate-300 hover:border-rose-300 opacity-90"
              : summary.status === "zero_availability"
              ? "border-l-4 border-l-rose-500 bg-rose-50/30 border-rose-200 hover:border-rose-400"
              : hasTimeMismatch
              ? balance!.missingCycleTime || balance!.isProductionExceeded || balance!.isOver
                ? "border-l-4 border-l-rose-500 bg-rose-50/25 border-slate-200 hover:border-rose-400"
                : "border-l-4 border-l-amber-500 bg-amber-50/25 border-slate-200 hover:border-amber-400"
              : summary.status === "filled"
              ? "border-l-4 border-l-emerald-500 bg-white border-emerald-200 hover:border-emerald-400"
              : summary.status === "partial"
              ? "border-l-4 border-l-amber-500 bg-amber-50/25 border-amber-200 hover:border-amber-400"
              : "border-l-4 border-l-slate-300 bg-slate-50/60 border-slate-200 hover:border-slate-400";

            const primaryItemLabel =
              summary.items.length > 1
                ? `${summary.items[0]} +${summary.items.length - 1}`
                : summary.items[0] || "";
            const primaryOpLabel =
              summary.operators.length > 1
                ? `${summary.operators[0]} +${summary.operators.length - 1}`
                : summary.operators[0] || "";
            const primaryOperationLabel =
              summary.operations.length > 1
                ? `${summary.operations[0]} +${summary.operations.length - 1}`
                : summary.operations[0] || "";

            return (
              <div
                key={machine.id}
                role="button"
                tabIndex={0}
                onClick={() => attemptSelectMachine(machine.id, `open ${machine.name}`)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    attemptSelectMachine(machine.id, `open ${machine.name}`);
                  }
                }}
                className={`relative text-left p-2.5 rounded-lg border shadow-2xs hover:shadow-xs transition-all flex flex-col justify-between min-h-[118px] group cursor-pointer ${cardBorderClass}`}
              >
                <div className="space-y-1 min-w-0">
                  {/* Row 1 (Header): Machine Name (+ TEMP / Splits) on Left, Status Badge on Right */}
                  <div className="flex items-start justify-between gap-1.5 min-w-0">
                    <div className="flex items-center gap-1 min-w-0 flex-1">
                      <span className="text-[10px] font-mono font-bold text-slate-400 shrink-0">
                        #{index + 1}
                      </span>
                      <h3
                        className="font-bold text-xs text-slate-900 leading-tight group-hover:text-blue-700 transition-colors truncate"
                        title={machine.name}
                      >
                        {machine.name}
                      </h3>
                    </div>

                    {isSupervisorBlocked ? (
                      <span className="shrink-0 text-[9px] font-bold text-rose-700 bg-rose-50 border border-rose-200 px-1.5 py-0.5 rounded flex items-center gap-0.5 whitespace-nowrap">
                        <Lock className="w-2.5 h-2.5 shrink-0" />
                        <span>Locked</span>
                      </span>
                    ) : summary.status === "zero_availability" ? (
                      <span className="shrink-0 px-1.5 py-0.5 rounded text-[9px] font-bold bg-rose-100 text-rose-800 border border-rose-200 whitespace-nowrap">
                        0% Availability
                      </span>
                    ) : summary.status === "filled" ? (
                      <span className="shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[9px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200 whitespace-nowrap">
                        <Check className="w-2.5 h-2.5 shrink-0" />
                        <span>Filled</span>
                      </span>
                    ) : summary.status === "partial" ? (
                      <span className="shrink-0 px-1.5 py-0.5 rounded text-[9px] font-bold bg-amber-100 text-amber-800 border border-amber-200 whitespace-nowrap">
                        Partial
                      </span>
                    ) : (
                      <span className="shrink-0 px-1.5 py-0.5 rounded text-[9px] font-bold bg-slate-100 text-slate-500 border border-slate-200 whitespace-nowrap">
                        Pending
                      </span>
                    )}
                  </div>

                  {/* Compact auxiliary tags only when split / OT / TEMP */}
                  {(machRuns.length > 1 || summary.overtimeMinutes > 0 || isTemp) && (
                    <div className="flex items-center gap-1 flex-wrap">
                      {machRuns.length > 1 && (
                        <span
                          className={`px-1 py-0.2 rounded text-[9px] font-bold ${
                            machIsMerged
                              ? "bg-indigo-100 text-indigo-800 border border-indigo-200"
                              : "bg-blue-100 text-blue-800"
                          }`}
                        >
                          {machIsMerged ? `${machRuns.length} Splits` : `${machRuns.length} Runs · Sep`}
                        </span>
                      )}
                      {summary.overtimeMinutes > 0 && (
                        <span className="px-1 py-0.2 rounded bg-amber-100 text-amber-900 text-[9px] font-mono font-bold border border-amber-300">
                          +{summary.overtimeMinutes}m OT
                        </span>
                      )}
                      {isTemp && (
                        <span className="px-1 py-0.2 rounded bg-amber-100 text-amber-900 text-[8px] font-black uppercase tracking-wider">
                          TEMP
                        </span>
                      )}
                    </div>
                  )}

                  {/* Row 2 & Row 3: Entered Progress Details */}
                  {summary.status === "zero_availability" ? (
                    <div className="space-y-1 pt-0.5 min-w-0">
                      <div
                        className="rounded px-1.5 py-0.5 bg-rose-50/90 border border-rose-200 text-[10px] flex items-center gap-1 min-w-0"
                        title={`${summary.totalBd}m DT${summary.topBdLabel ? ` · ${summary.topBdLabel}` : ""}`}
                      >
                        <span className="font-mono font-bold text-rose-900 tabular-nums shrink-0">
                          {summary.totalBd}m DT
                        </span>
                        {summary.topBdLabel && (
                          <>
                            <span className="text-rose-300 shrink-0">·</span>
                            <span
                              className={`px-1 py-0.2 rounded text-[9px] font-bold truncate ${
                                topBdColor?.badgeClass || "bg-rose-100 text-rose-800"
                              }`}
                            >
                              {summary.topBdLabel}
                            </span>
                          </>
                        )}
                      </div>
                      {(primaryOpLabel || primaryItemLabel) && (
                        <p
                          className="text-[10px] text-slate-600 truncate"
                          title={[
                            summary.operators.length > 0 ? `Op: ${summary.operators.join(", ")}` : "",
                            summary.items.join(", "),
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        >
                          {[primaryOpLabel ? `Op: ${primaryOpLabel}` : "", primaryItemLabel]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                      )}
                    </div>
                  ) : summary.status === "partial" || summary.status === "filled" ? (
                    <div className="space-y-0.5 pt-0.5 min-w-0">
                      {/* Line A: Item + Actual Output */}
                      <div className="flex items-center justify-between gap-1.5 min-w-0 text-xs">
                        <span
                          className={`min-w-0 truncate font-medium ${
                            primaryItemLabel ? "text-slate-800" : "text-slate-400"
                          }`}
                          title={summary.items.join(", ") || undefined}
                        >
                          {primaryItemLabel || "—"}
                        </span>
                        {(summary.actualOutput > 0 || summary.status === "filled") && (
                          <span className="shrink-0 tabular-nums font-mono font-bold px-1.5 py-0.2 rounded text-[10px] bg-slate-900 text-white">
                            Act: {summary.actualOutput}
                          </span>
                        )}
                      </div>

                      {/* Line B: Operator + Operation (only render entered fields) */}
                      {(primaryOpLabel || primaryOperationLabel) && (
                        <div className="flex items-center gap-1 min-w-0 text-[10px] text-slate-600">
                          {primaryOpLabel && (
                            <span
                              className={`font-semibold text-slate-700 truncate ${
                                primaryOperationLabel ? "max-w-[48%] shrink-0" : "min-w-0"
                              }`}
                              title={summary.operators.join(", ")}
                            >
                              Op: {primaryOpLabel}
                            </span>
                          )}
                          {primaryOpLabel && primaryOperationLabel && (
                            <span className="text-slate-300 shrink-0">·</span>
                          )}
                          {primaryOperationLabel && (
                            <span
                              className="min-w-0 truncate text-slate-600"
                              title={summary.operations.join(", ")}
                            >
                              {primaryOperationLabel}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  ) : null}

                  {/* Separate-mode quick run selection pills */}
                  {machRuns.length >= 2 && !machIsMerged && (
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {[...machRuns]
                        .sort((a, b) => (Number(a.runNo) || 1) - (Number(b.runNo) || 1))
                        .map((runRow, rIdx) => {
                          const runNum = Number(runRow.runNo) || rIdx + 1;
                          return (
                            <button
                              key={runRow.id || runNum}
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                attemptSelectMachine(machine.id, `open ${machine.name}`, runNum);
                              }}
                              className="px-1.5 py-0.5 rounded bg-slate-100 hover:bg-blue-600 hover:text-white text-[9px] font-mono font-bold text-slate-700 border border-slate-200 transition-colors"
                            >
                              Run {runNum}
                            </button>
                          );
                        })}
                    </div>
                  )}
                </div>

                {/* Card Footer: Metrics & Time / Lock State */}
                <div className="pt-1.5 mt-1 border-t border-slate-100 text-[10px] flex items-center justify-between gap-1 text-slate-600 font-mono">
                  {isSupervisorBlocked ? (
                    <span className="text-rose-700/80 flex items-center justify-between w-full font-sans font-semibold">
                      <span>Enter supervisor to unlock</span>
                      <Lock className="w-3 h-3 shrink-0" />
                    </span>
                  ) : summary.status === "zero_availability" ? (
                    <>
                      <span className="text-rose-700 font-sans font-semibold">Full-Shift DT</span>
                      <span className="text-emerald-700 font-bold tabular-nums">
                        ✓ {balance?.shiftMinutes || summary.totalBd}m
                      </span>
                    </>
                  ) : summary.hasAnyData ? (
                    <>
                      <span className="truncate">
                        {summary.stdOutput > 0 ? (
                          <>
                            <strong className="text-slate-900">{summary.actualOutput}</strong> / {summary.stdOutput}
                            {efficiency > 0 ? ` (${efficiency}%)` : ""}
                          </>
                        ) : summary.totalBd > 0 ? (
                          <span>{summary.totalBd}m BD</span>
                        ) : (
                          <span className="font-sans text-amber-700">In progress</span>
                        )}
                      </span>
                      <span className="shrink-0">
                        {hasTimeMismatch ? (
                          <span className="text-rose-700 font-bold flex items-center gap-0.5">
                            <AlertTriangle className="w-2.5 h-2.5 shrink-0" />
                            <span>
                              {balance!.missingCycleTime
                                ? "No CT"
                                : balance!.isProductionExceeded || balance!.isOver
                                ? "Over"
                                : `+${balance!.unaccountedMinutes}m`}
                            </span>
                          </span>
                        ) : balance?.isBalanced ? (
                          <span className="text-emerald-700 font-bold">
                            ✓ {balance.isFullTargetBalanced && (balance.cycleRemainderMinutes ?? 0) > 0 ? `${balance.cycleRemainderMinutes}m rem.` : `${balance.shiftMinutes}m`}
                          </span>
                        ) : (
                          <span className="text-amber-700 font-semibold">{summary.totalBd}m BD</span>
                        )}
                      </span>
                    </>
                  ) : (
                    <span className="text-slate-400 flex items-center justify-between w-full">
                      <span>Click to log</span>
                      <ArrowRight className="w-3 h-3 opacity-0 group-hover:opacity-100 transition-opacity" />
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Final Step Divider + Shift Production (Pre-QC) Step Card */}
        <div className="pt-2 border-t-2 border-slate-200">
          <button
            type="button"
            onClick={() => attemptSelectMachine(PRODUCTION_STEP_ID, "open Shift Production")}
            className={`w-full text-left p-3 sm:p-3.5 rounded-lg border-2 shadow-2xs hover:shadow-xs transition-all flex flex-wrap items-center justify-between gap-3 cursor-pointer ${
              isSupervisorBlocked
                ? "bg-slate-50 border-slate-300 hover:border-rose-300 opacity-90"
                : hasSavedProduction
                ? "bg-emerald-50/50 border-emerald-300 hover:border-emerald-500"
                : "bg-teal-50/40 border-teal-300 hover:border-teal-500"
            }`}
          >
            <div className="flex items-center gap-3 min-w-0">
              <div
                className={`w-9 h-9 rounded-lg text-white flex items-center justify-center shrink-0 shadow-2xs ${
                  isSupervisorBlocked ? "bg-slate-500" : "bg-emerald-600"
                }`}
              >
                {isSupervisorBlocked ? (
                  <Lock className="w-4 h-4" />
                ) : (
                  <Package className="w-5 h-5" />
                )}
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[10px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded bg-slate-900 text-emerald-300">
                    Final Step
                  </span>
                  <h3 className="text-sm font-extrabold text-slate-900">
                    Shift Production (Pre-QC)
                  </h3>
                  {isSupervisorBlocked ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border bg-rose-50 text-rose-700 border-rose-200">
                      <Lock className="w-2.5 h-2.5 shrink-0" />
                      <span>Locked</span>
                    </span>
                  ) : (
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                        hasSavedProduction
                          ? "bg-emerald-100 text-emerald-800 border-emerald-300"
                          : "bg-amber-100 text-amber-800 border-amber-300"
                      }`}
                    >
                      {hasSavedProduction
                        ? `Saved (${totalPreQcPcs.toLocaleString()} pcs)`
                        : "Pending"}
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-600 mt-0.5">
                  Enter authoritative Pre-QC finished production counts for {selectedLine} ·{" "}
                  {selectedShift} ({formatDisplayDate(selectedDate)})
                </p>
              </div>
            </div>

            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-slate-900 text-white text-xs font-bold shrink-0">
              {isSupervisorBlocked ? (
                <>
                  <Lock className="w-3.5 h-3.5 text-rose-300" />
                  <span>Locked · Enter Supervisor</span>
                </>
              ) : (
                <>
                  <span>{hasSavedProduction ? "Review / Edit Production" : "Enter Production"}</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </>
              )}
            </span>
          </button>
        </div>

        {renderQuickAddModals()}
        {renderSupervisorModal()}
      </div>
    );
  }

  // ============================================================================
  // PART 2: ZERO-SCROLL DESKTOP COCKPIT & MOBILE HANDHELD WORKSPACE
  // ============================================================================
  const totalBreakdown = calculateTotalBreakdown(draft.breakdown);
  const efficiency =
    draft.stdOutput > 0
      ? calculateEfficiency(draft.actualOutput, draft.stdOutput)
      : 0;

  // Active run productive minutes and total accounted
  const runProdMins = Number(
    ((Number(draft.actualOutput) || 0) * (Number(draft.cycleTime) || 0)).toFixed(1)
  );
  const runTotalMins = Number((runProdMins + totalBreakdown).toFixed(1));

  // Machine total output and efficiency across all runs
  const totalMachAct = currentMachineRuns.reduce((sum, r) => sum + (Number(r.actualOutput) || 0), 0);
  const totalMachStd = currentMachineRuns.reduce((sum, r) => sum + (Number(r.stdOutput) || 0), 0);
  const machEfficiency = totalMachStd > 0 ? calculateEfficiency(totalMachAct, totalMachStd) : efficiency;

  // Operations list for active item (preserving special characters as atomic labels)
  const baseDraftOperations = draft.itemId
    ? getOperationsForItem(
        draft.itemId,
        items,
        cycleTimes,
        draft.machineId,
        draft.machineName
      )
    : [];
  const curDraftOp = normalizeOperationLabel(draft.operation);
  const draftOperations =
    curDraftOp &&
    !baseDraftOperations.some(
      (o) => normalizeOperationLabel(o).toLowerCase() === curDraftOp.toLowerCase()
    )
      ? [...baseDraftOperations, curDraftOp]
      : baseDraftOperations;

  const kioskBufferOutcome = resolveMachineGroupTwoMinuteBuffer(
    currentMachineRuns,
    rowShiftMins,
    lastEditedBdByKey
  );

  const hasEnteredOutputOrBd =
    (draft.actualOutput || 0) > 0 ||
    totalBreakdown > 0 ||
    (!!draft.itemId && draft.cycleTime > 0) ||
    currentMachineRuns.some(
      (r) => (r.actualOutput || 0) > 0 || calculateTotalBreakdown(r.breakdown) > 0
    );

  const hasEntryError =
    hasEnteredOutputOrBd && !timeBalance.isBalanced && !kioskBufferOutcome.applied;

  const isUnifiedSplitView = currentMachineRuns.length >= 2 && isMergedMode;
  const combinedTotals = extractCombinedSplitTotals(currentMachineRuns);
  const combinedTotalBd = round2(
    combinedTotals.noDisc +
      combinedTotals.change +
      combinedTotals.toolFixing +
      combinedTotals.power +
      combinedTotals.operator +
      combinedTotals.machineBreakdown +
      combinedTotals.fixProgSettings +
      combinedTotals.rework +
      combinedTotals.miscellaneous
  );

  // Shift progress bar percentages (including Overtime)
  const effectiveShiftMins = timeBalance.shiftMinutes || rowShiftMins;
  const draftOvertimeMins = Math.max(0, Number(draft.overtimeMinutes) || 0);
  const activeOvertimeMins = isUnifiedSplitView
    ? combinedTotals.overtimeMinutes
    : draftOvertimeMins;
  const totalMachineOtMins = currentMachineRuns.reduce(
    (sum, r) => sum + Math.max(0, Number(r.overtimeMinutes) || 0),
    0
  );
  const prodPct =
    effectiveShiftMins > 0
      ? Math.min(100, Math.round((timeBalance.productionMinutes / effectiveShiftMins) * 100))
      : 0;
  const bdPct =
    effectiveShiftMins > 0
      ? Math.min(100 - prodPct, Math.round((timeBalance.loggedBreakdownMinutes / effectiveShiftMins) * 100))
      : 0;

  // Shared 9-category Breakdown & Downtime section for both Single/Separate and Unified Combined-DT views
  const renderBreakdownCardGrid = (opts: {
    isCombined: boolean;
    bdValues: Record<BreakdownKey, number>;
    totalBdMins: number;
    pctDenominator: number;
  }) => (
    <div className="bg-rose-50/20 p-2.5 sm:p-3 rounded-lg border-2 border-rose-200 border-t-4 border-t-rose-500 shadow-xs space-y-2.5">
      {/* Header Strip with Unaccounted Time status */}
      <div className="flex items-center justify-between text-xs font-bold text-rose-950 border-b-2 border-rose-200/80 pb-2 flex-wrap gap-1.5">
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className={`w-2 h-2 rounded-full ${TOTAL_DOWNTIME_THEME.dotBgClass}`} />
          <span>Breakdown &amp; Downtime Minutes</span>
          {opts.isCombined && (
            <span className="text-[10px] font-semibold px-1.5 py-0.2 rounded bg-indigo-50 text-indigo-800 border border-indigo-200">
              Combined Shift DT
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 font-mono text-[11px] flex-wrap">
          <span className="text-slate-600">
            {opts.isCombined ? "Total BD (m):" : "Run BD:"}{" "}
            <strong className={TOTAL_DOWNTIME_THEME.textClass}>{opts.totalBdMins}m</strong>
          </span>

          {opts.isCombined && (
            <span className="text-slate-600 bg-slate-100 border border-slate-200 px-1.5 py-0.2 rounded font-bold">
              BD %: {calculateDowntimePct(opts.totalBdMins, opts.pctDenominator)}%
            </span>
          )}

          {timeBalance.isBalanced ? (
            <span className="text-emerald-700 bg-emerald-100 border border-emerald-300 px-1.5 py-0.2 rounded font-bold flex items-center gap-1">
              <CheckCircle2 className="w-3 h-3 text-emerald-600" />
              <span>
                {timeBalance.isFullTargetBalanced && (timeBalance.cycleRemainderMinutes ?? 0) > 0
                  ? `Balanced ✓ (100% Target · ${timeBalance.cycleRemainderMinutes}m rem.)`
                  : "Balanced"}
              </span>
            </span>
          ) : kioskBufferOutcome.applied ? (
            <span
              className="text-teal-900 bg-teal-100 border border-teal-300 px-1.5 py-0.2 rounded font-bold flex items-center gap-1"
              title={`Within ±2m buffer — will auto-adjust into ${kioskBufferOutcome.targetLabel} on Save`}
            >
              <CheckCircle2 className="w-3 h-3 text-teal-600 shrink-0" />
              <span>
                {kioskBufferOutcome.delta > 0 ? `+${kioskBufferOutcome.delta}m` : `${kioskBufferOutcome.delta}m`} → {kioskBufferOutcome.targetLabel}
              </span>
            </span>
          ) : (
            <span
              className={`px-1.5 py-0.2 rounded font-bold flex items-center gap-1 ${
                timeBalance.isProductionExceeded || timeBalance.isOver
                  ? "bg-rose-100 text-rose-800 border border-rose-300"
                  : "bg-amber-100 text-amber-900 border border-amber-300"
              }`}
            >
              <AlertTriangle className="w-3 h-3 shrink-0" />
              <span>
                {timeBalance.isProductionExceeded
                  ? "Exceeds Shift"
                  : timeBalance.isOver
                  ? `Over +${Math.abs(timeBalance.unaccountedMinutes)}m`
                  : `Fill +${timeBalance.unaccountedMinutes}m`}
              </span>
            </span>
          )}
        </div>
      </div>

      {/* 9 Breakdown Cards in tight responsive grid */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
        {BD_CONFIG.map((cfg) => {
          const val = Number(opts.bdValues[cfg.key]) || 0;
          const catDowntimePct = calculateDowntimePct(val, opts.pctDenominator);

          return (
            <div
              key={cfg.key}
              className={`p-2 rounded-lg border bg-slate-50/50 hover:bg-slate-50 transition-colors flex flex-col justify-between ${cfg.cardBorder}`}
            >
              {/* Top Row: Label & % Pill */}
              <div className="flex items-center justify-between gap-1 mb-1">
                <span
                  className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-800 truncate"
                  title={cfg.sublabel}
                >
                  <span className={`w-2 h-2 rounded-full shrink-0 ${cfg.dotBg}`} />
                  <span className="truncate">{cfg.label}</span>
                </span>
                <span
                  className={`text-[9px] font-bold font-mono px-1 py-0.2 rounded border ${cfg.badgeBg}`}
                >
                  {catDowntimePct}%
                </span>
              </div>

              {/* Middle: Decimal Input */}
              <div className="my-1">
                <input
                  type="number"
                  step="any"
                  min="0"
                  inputMode="decimal"
                  disabled={isShiftLocked}
                  value={
                    editingBdField === cfg.key
                      ? editingBdText
                      : val > 0
                      ? val
                      : ""
                  }
                  onFocus={() => {
                    setEditingBdField(cfg.key);
                    setEditingBdText(val > 0 ? String(val) : "");
                  }}
                  onChange={(e) => {
                    setEditingBdText(e.target.value);
                    const parsed = parseFloat(e.target.value);
                    const nextNum =
                      !isNaN(parsed) && parsed >= 0
                        ? Number(parsed.toFixed(2))
                        : e.target.value === ""
                        ? 0
                        : null;
                    if (nextNum === null) return;
                    if (nextNum > 0) {
                      recordLastEditedBdField(cfg.key, opts.isCombined);
                    }
                    if (opts.isCombined) {
                      updateCombinedBreakdown(cfg.key, nextNum);
                    } else {
                      updateDraft({
                        breakdown: {
                          ...draft.breakdown,
                          [cfg.key]: nextNum,
                        },
                      });
                    }
                  }}
                  onBlur={() => {
                    setEditingBdField(null);
                    setEditingBdText("");
                  }}
                  placeholder="0"
                  className="w-full min-h-[44px] md:min-h-[32px] text-base md:text-sm font-semibold font-mono text-center bg-white border border-slate-300 rounded-md focus:border-slate-800 focus:outline-none"
                />
              </div>

              {/* Bottom Action Row: Quick add chips & 1-tap Fill */}
              <div className="flex items-center justify-between gap-1 mt-0.5 pt-1 border-t border-slate-200/60">
                <div className="flex items-center gap-0.5">
                  <button
                    type="button"
                    disabled={isShiftLocked}
                    onClick={() => handleBreakdownStep(cfg.key, cfg.step1)}
                    className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white hover:bg-slate-200 text-slate-700 border border-slate-200 transition-colors"
                  >
                    +{cfg.step1}
                  </button>
                  <button
                    type="button"
                    disabled={isShiftLocked}
                    onClick={() => handleBreakdownStep(cfg.key, cfg.step2)}
                    className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white hover:bg-slate-200 text-slate-700 border border-slate-200 transition-colors"
                  >
                    +{cfg.step2}
                  </button>
                </div>

                {!isShiftLocked && !timeBalance.isFullTargetBalanced && timeBalance.unaccountedMinutes > 0.01 && (
                  <button
                    type="button"
                    onClick={() =>
                      handleFillUnaccountedToField(cfg.key, timeBalance.unaccountedMinutes)
                    }
                    className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white shadow-2xs transition-colors shrink-0 cursor-pointer"
                    title={`Assign remaining ${timeBalance.unaccountedMinutes} mins to ${cfg.label}`}
                  >
                    Fill {timeBalance.unaccountedMinutes}m
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {opts.isCombined && (
        <p className="text-[11px] text-slate-500 border-t-2 border-slate-200 pt-2">
          Combined shift downtime is automatically allocated across split runs on save.
        </p>
      )}
    </div>
  );

  return (
    <div
      className={`w-full space-y-2 ${
        effectivePwaMode ? "pb-44 md:pb-20 lg:pb-4" : ""
      }`}
    >
      {/* Shift Lock Banner (Compact) */}
      {isShiftLocked && (
        <div className="bg-rose-950 border border-rose-500/60 rounded-md p-2 text-rose-100 flex items-center justify-between text-xs">
          <div className="flex items-center gap-1.5 font-semibold">
            <Lock className="w-3.5 h-3.5 text-rose-400 shrink-0" />
            <span>{shiftLock?.reason || "Shift Locked (Read-Only)"}</span>
          </div>
          <span className="text-[10px] font-bold uppercase bg-rose-900 text-rose-200 px-1.5 py-0.2 rounded border border-rose-700">
            Read-Only
          </span>
        </div>
      )}

      {/* Validation Alert */}
      {validationError && (
        <div className="bg-rose-50 border border-rose-300 rounded-md p-2 text-rose-900 text-xs flex items-center justify-between gap-2 shadow-2xs animate-in fade-in">
          <div className="flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
            <span className="font-medium">{validationError}</span>
          </div>
          <button
            type="button"
            onClick={() => setValidationError(null)}
            className="text-rose-500 hover:text-rose-800 p-0.5"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Success Notification */}
      {saveSuccessMsg && (
        <div className="bg-emerald-50 border border-emerald-300 rounded-md p-2 text-emerald-900 text-xs flex items-center gap-1.5 shadow-2xs animate-in fade-in">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <span className="font-semibold">Machine entry saved successfully!</span>
        </div>
      )}

      {/* 1. Compact Sticky Top Header */}
      <div className="bg-slate-900 text-white rounded-lg px-3 py-2 flex flex-wrap items-center justify-between gap-2 shadow-2xs">
        {/* Left: Navigation & Machine Identification */}
        <div className="flex items-center gap-2 flex-wrap min-w-0">
          <button
            type="button"
            onClick={() => onSelectMachineId(null)}
            className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white text-xs font-semibold flex items-center gap-1 transition-colors shrink-0"
            title="Return to machines grid"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Machines</span>
          </button>

          {returnTab && onReturnBack && (
            <button
              type="button"
              onClick={onReturnBack}
              className="px-2 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center gap-1 transition-colors shrink-0 shadow-2xs"
              title={`Return back to ${returnTabLabel}`}
            >
              <ArrowLeft className="w-3 h-3" />
              <span>Back to {returnTabLabel}</span>
            </button>
          )}

          {effectivePwaMode && openPwaCheckInModal && (
            <button
              type="button"
              onClick={() => handleOpenShiftLineSwitch(true)}
              className="min-h-[38px] md:min-h-0 px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-emerald-300 hover:text-emerald-200 text-xs font-semibold flex items-center gap-1 transition-colors shrink-0 cursor-pointer"
              title="Switch Date, Shift, Line, or Supervisor"
            >
              <ArrowLeftRight className="w-3.5 h-3.5 shrink-0" />
              <span>Shift / Line</span>
            </button>
          )}

          {/* Machine Name & Badges */}
          {isEditingMachine ? (
            <div className="flex items-center gap-1 bg-slate-800 p-1 rounded border border-slate-700">
              <input
                type="text"
                inputMode="text"
                enterKeyHint="next"
                value={editMachineName}
                onChange={(e) => setEditMachineName(e.target.value)}
                className="px-1.5 py-0.5 text-base md:text-xs bg-slate-900 border border-slate-600 rounded text-white font-bold w-28"
                placeholder="Name"
              />
              <input
                type="text"
                inputMode="text"
                enterKeyHint="done"
                value={editMachineCode}
                onChange={(e) => setEditMachineCode(e.target.value)}
                className="px-1.5 py-0.5 text-base md:text-xs bg-slate-900 border border-slate-600 rounded text-white font-mono w-20 md:w-16"
                placeholder="Code"
              />
              <select
                value={editMachineType}
                onChange={(e) => setEditMachineType(e.target.value)}
                className="px-1 py-0.5 text-xs bg-slate-900 border border-slate-600 rounded text-white"
              >
                <option value="CNC">CNC</option>
                <option value="VMC">VMC</option>
                <option value="SPM">SPM</option>
                <option value="LATHE">LATHE</option>
              </select>
              <button
                type="button"
                disabled={isInlineSaving}
                onClick={handleUpdateMachineDetails}
                className="p-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white"
                title="Save changes"
              >
                <Check className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={() => setIsEditingMachine(false)}
                className="p-1 rounded bg-slate-700 text-slate-300"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-1.5 flex-wrap min-w-0">
              <h2 className="text-sm sm:text-base font-extrabold text-white tracking-tight">
                {draft.machineName}
              </h2>
              {(draft.isTempMachine || draft.machineId?.startsWith("temp_")) && (
                <span className="px-1.5 py-0.2 rounded text-[9px] bg-amber-500 text-slate-950 font-black tracking-wider uppercase">
                  TEMP
                </span>
              )}
              {!isShiftLocked && !(draft.isTempMachine || draft.machineId?.startsWith("temp_")) && (
                <button
                  type="button"
                  onClick={() => {
                    const m = machines.find((mac) => mac.id === draft.machineId);
                    setEditMachineName(draft.machineName);
                    setEditMachineCode(m?.code || "");
                    setEditMachineType(m?.type || "CNC");
                    setIsEditingMachine(true);
                  }}
                  className="p-1 text-slate-400 hover:text-emerald-400 transition-colors"
                  title="Edit machine details"
                >
                  <Edit2 className="w-3.5 h-3.5" />
                </button>
              )}
              <span className="text-[11px] text-slate-400 font-mono">
                {selectedLine} · {formatDisplayDate(draft.date)} ({draft.shift.split(" ")[0]})
              </span>
            </div>
          )}

          {/* Prev/Next arrows + Direct Final Step Production Pill */}
          <div className="flex items-center gap-1.5">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={handlePrevMachine}
                disabled={!prevMachine}
                className="p-1 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-30 text-slate-300 cursor-pointer disabled:cursor-not-allowed"
                title={prevMachine ? `Previous machine: ${prevMachine.name}` : "First machine"}
              >
                <ArrowLeft className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={handleNextMachine}
                disabled={!nextMachine && !isLastMachine}
                className="p-1 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-30 text-slate-300 cursor-pointer disabled:cursor-not-allowed"
                title={
                  nextMachine
                    ? `Next machine: ${nextMachine.name}`
                    : isLastMachine
                    ? "Next: Shift Production (Pre-QC)"
                    : "Last step"
                }
              >
                <ArrowRight className="w-3 h-3" />
              </button>
            </div>

            <span className="h-4 w-px bg-slate-700" />

            {!isShiftLocked && (
              <button
                type="button"
                disabled={isAutoFilling}
                onClick={() => void handleAutoFillFromPreviousShift()}
                className="min-h-[38px] md:min-h-0 px-2.5 py-1 md:py-0.5 rounded text-[11px] font-bold flex items-center gap-1.5 border border-sky-400/50 bg-sky-950/90 hover:bg-sky-900 text-sky-200 transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap"
                title={`Copy Operator, Item, Operation, Cycle Time & Split Setup from last ${shortShiftCode} (keeps today's output & DT at 0)`}
              >
                {isAutoFilling ? (
                  <Spinner size="xs" className="text-sky-300" />
                ) : (
                  <History className="w-3.5 h-3.5 text-sky-300 shrink-0" />
                )}
                <span>Auto-Fill Last {shortShiftCode}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => attemptSelectMachine(PRODUCTION_STEP_ID, "open Shift Production")}
              className={`px-2 py-0.5 rounded text-[11px] font-bold flex items-center gap-1.5 border transition-colors cursor-pointer ${
                hasSavedProduction
                  ? "bg-emerald-950/90 text-emerald-200 border-emerald-500/50 hover:bg-emerald-900"
                  : "bg-teal-950/90 text-teal-200 border-teal-500/50 hover:bg-teal-900"
              }`}
              title="Jump to Final Step: Shift Production (Pre-QC)"
            >
              <Package className="w-3 h-3 text-emerald-400 shrink-0" />
              <span className="hidden sm:inline">Production</span>
              <span
                className={`px-1 py-0.2 rounded text-[9px] font-mono ${
                  hasSavedProduction
                    ? "bg-emerald-500/20 text-emerald-200"
                    : "bg-amber-500/20 text-amber-200"
                }`}
              >
                {hasSavedProduction ? `Saved (${totalPreQcPcs.toLocaleString()} pcs)` : "Pending"}
              </span>
            </button>
          </div>
        </div>

        {/* Center: Overtime (mins) Input & Quick Presets */}
        <div className="flex flex-wrap items-center gap-1.5 bg-slate-950/70 px-2.5 py-1 rounded border border-slate-800 text-xs">
          <span className="text-[11px] font-bold text-amber-300 whitespace-nowrap">
            {isUnifiedSplitView ? "Shared OT (mins):" : "Overtime (mins):"}
          </span>
          <input
            type="number"
            min="0"
            step="1"
            inputMode="numeric"
            pattern="[0-9]*"
            disabled={isShiftLocked}
            value={activeOvertimeMins > 0 ? activeOvertimeMins : ""}
            onChange={(e) => {
              const ot = Math.round(Math.max(0, parseInt(e.target.value, 10) || 0));
              if (isUnifiedSplitView) {
                updateCombinedOvertime(ot);
                return;
              }
              const baseMins = shiftWorkingMinutes || draft.shiftWorkingMinutes || rowShiftMins || 465;
              updateDraft({
                overtimeMinutes: ot,
                shiftWorkingMinutes: baseMins,
                totalWorkingMinutes: baseMins + ot,
              });
            }}
            placeholder="0"
            className="w-16 md:w-14 min-h-[38px] md:min-h-0 px-1.5 py-0.5 text-center font-mono font-bold text-base md:text-xs rounded bg-slate-900 border border-amber-500/60 text-amber-200 focus:outline-none focus:border-amber-400 disabled:opacity-50"
          />
          {!isShiftLocked && (
            <div className="flex items-center gap-1">
              {[30, 60, 90, 120].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => {
                    const nextOt = activeOvertimeMins + preset;
                    if (isUnifiedSplitView) {
                      updateCombinedOvertime(nextOt);
                      return;
                    }
                    const baseMins = shiftWorkingMinutes || draft.shiftWorkingMinutes || rowShiftMins || 465;
                    updateDraft({
                      overtimeMinutes: nextOt,
                      shiftWorkingMinutes: baseMins,
                      totalWorkingMinutes: baseMins + nextOt,
                    });
                  }}
                  className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-amber-500/20 hover:bg-amber-500 hover:text-slate-950 text-amber-200 border border-amber-500/40 transition-colors cursor-pointer"
                >
                  +{preset}m
                </button>
              ))}
              {activeOvertimeMins > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    if (isUnifiedSplitView) {
                      updateCombinedOvertime(0);
                      return;
                    }
                    const baseMins = shiftWorkingMinutes || draft.shiftWorkingMinutes || rowShiftMins || 465;
                    updateDraft({
                      overtimeMinutes: 0,
                      shiftWorkingMinutes: baseMins,
                      totalWorkingMinutes: baseMins,
                    });
                  }}
                  className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-rose-950 hover:bg-rose-800 text-rose-200 border border-rose-700 cursor-pointer"
                  title="Clear overtime"
                >
                  Clear
                </button>
              )}
            </div>
          )}
        </div>

        {/* Center/Right: Desktop Shift Time Balance Meter & Primary Save Button (Zero-Scroll PC) */}
        <div className="hidden lg:flex items-center gap-3">
          {/* Shift Time Balance Meter */}
          <div className="flex items-center gap-2 bg-slate-950/80 px-2.5 py-1 rounded border border-slate-800 text-xs font-mono">
            <div className="flex flex-col gap-0.5">
              <div className="flex items-center justify-between text-[10px] text-slate-400 gap-3">
                <span>
                  Prod: <strong className="text-emerald-400">{timeBalance.productionMinutes}m</strong>
                </span>
                <span>
                  BD: <strong className={TOTAL_DOWNTIME_THEME.textDarkClass}>{timeBalance.loggedBreakdownMinutes}m</strong>
                </span>
                <span>
                  Total:{" "}
                  <strong
                    className={
                      timeBalance.isBalanced
                        ? "text-emerald-400"
                        : timeBalance.isOver
                        ? "text-rose-400"
                        : "text-amber-400"
                    }
                  >
                    {timeBalance.totalAccountedMinutes} / {effectiveShiftMins}m
                  </strong>
                  {totalMachineOtMins > 0 && (
                    <span className="ml-1 text-amber-300 font-bold">(+{totalMachineOtMins}m OT)</span>
                  )}
                </span>
              </div>
              {/* Slim CSS Progress Bar */}
              <div className="w-44 h-1.5 bg-slate-800 rounded-full overflow-hidden flex border border-slate-700">
                <div
                  style={{ width: `${prodPct}%` }}
                  className="bg-emerald-400 h-full"
                  title={`Production: ${timeBalance.productionMinutes}m`}
                />
                <div
                  style={{ width: `${bdPct}%` }}
                  className={`${TOTAL_DOWNTIME_THEME.dotBgClass} h-full`}
                  title={`Breakdown: ${timeBalance.loggedBreakdownMinutes}m`}
                />
              </div>
            </div>

            {/* Status Icon */}
            {timeBalance.isBalanced ? (
              <span className="text-emerald-400 flex items-center gap-0.5 text-[11px] font-bold">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span>OK</span>
              </span>
            ) : kioskBufferOutcome.applied ? (
              <span
                className="text-teal-300 flex items-center gap-0.5 text-[11px] font-bold"
                title={`Within ±2m buffer — will auto-adjust into ${kioskBufferOutcome.targetLabel} on Save`}
              >
                <CheckCircle2 className="w-3.5 h-3.5 text-teal-400 shrink-0" />
                <span>
                  {kioskBufferOutcome.delta > 0 ? `+${kioskBufferOutcome.delta}m` : `${kioskBufferOutcome.delta}m`} → {kioskBufferOutcome.targetLabel}
                </span>
              </span>
            ) : (
              <span className="text-amber-400 flex items-center gap-0.5 text-[11px] font-bold">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                <span>
                  {timeBalance.isProductionExceeded
                    ? "Exceeds"
                    : timeBalance.isOver
                    ? `+${Math.abs(timeBalance.unaccountedMinutes)}m`
                    : `+${timeBalance.unaccountedMinutes}m`}
                </span>
              </span>
            )}
          </div>

          {/* Desktop Primary Save Buttons */}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={isSaving || isShiftLocked}
              onClick={() => handleSubmit()}
              className={`px-3 py-1.5 rounded-md font-bold text-xs uppercase tracking-wider flex items-center gap-1.5 transition-colors shadow-xs cursor-pointer disabled:cursor-not-allowed ${
                isShiftLocked
                  ? "bg-slate-700 text-slate-400"
                  : hasEntryError
                  ? "bg-amber-500 hover:bg-amber-600 text-slate-950 font-black animate-pulse"
                  : "bg-emerald-600 hover:bg-emerald-500 text-white"
              }`}
              title={
                isShiftLocked
                  ? "Shift is locked"
                  : hasEntryError
                  ? "Shift time balance mismatch — please verify production and breakdown minutes"
                  : "Save machine entry"
              }
            >
              {isSaving ? <Spinner size="xs" /> : <Check className="w-3.5 h-3.5" />}
              <span>{isSaving ? "Saving..." : "Save Entry"}</span>
            </button>

            {(nextMachine || isLastMachine) && (
              <button
                type="button"
                disabled={isSaving || isShiftLocked}
                onClick={() => handleSubmit(undefined, true)}
                className={`px-3 py-1.5 rounded-md font-bold text-xs tracking-wide flex items-center gap-1 transition-colors shadow-xs cursor-pointer disabled:cursor-not-allowed ${
                  isShiftLocked
                    ? "bg-slate-800 text-slate-500"
                    : isLastMachine
                    ? "bg-teal-600 hover:bg-teal-500 text-white"
                    : "bg-blue-600 hover:bg-blue-500 text-white"
                }`}
                title={
                  isLastMachine
                    ? "Save this machine and continue to Final Step: Shift Production (Pre-QC)"
                    : `Save this machine and advance to ${nextMachine?.name}`
                }
              >
                {isSaving && <Spinner size="xs" />}
                <span>
                  {isSaving
                    ? "Saving..."
                    : isLastMachine
                    ? "Save & Next: Production →"
                    : "Save & Next →"}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>

      {pendingAutoFill && (
        <div className="bg-sky-50 border border-sky-300 rounded-lg p-2.5 text-xs text-sky-950 flex flex-wrap items-center justify-between gap-2 shadow-2xs">
          <div className="flex items-center gap-2 font-semibold">
            <History className="w-4 h-4 text-sky-600 shrink-0" />
            <span>
              Replace current setup with {shortShiftCode} ({formatDisplayDate(pendingAutoFill.sourceDate)} ·{" "}
              {pendingAutoFill.runs.length}{" "}
              {pendingAutoFill.runs.length === 1 ? "run" : "runs"})?{" "}
              <span className="font-normal text-sky-800">
                (Actual Output &amp; Downtime will be reset to 0)
              </span>
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() =>
                applyAutoFillRuns(pendingAutoFill.sourceDate, pendingAutoFill.runs)
              }
              className="min-h-[36px] px-3 py-1 rounded bg-sky-700 hover:bg-sky-800 text-white font-bold cursor-pointer"
            >
              Replace Setup
            </button>
            <button
              type="button"
              onClick={() => setPendingAutoFill(null)}
              className="min-h-[36px] px-2.5 py-1 rounded border border-sky-300 bg-white hover:bg-sky-100 text-sky-900 font-semibold cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* 2. Persistent Shift / Line Incharge Bar + Unified Split Control Bar */}
      {renderShiftInchargeStrip()}

      <div className="bg-white px-3 py-2 rounded-lg border-2 border-slate-300 shadow-xs space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            {currentMachineRuns.length >= 2 && (
              <>
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-indigo-100 text-indigo-800 border border-indigo-200 shrink-0">
                  {currentMachineRuns.length} Split Runs
                </span>

                {/* Mode Segmented Toggle — Always stays on the left side */}
                <div className="inline-flex items-center rounded-md bg-slate-100 p-0.5 border border-slate-300 text-[11px] font-bold shrink-0">
                  <button
                    type="button"
                    disabled={isShiftLocked}
                    onClick={() => {
                      if (!isMergedMode) handleToggleMergedMode(true);
                    }}
                    className={`px-2.5 py-1 rounded transition-colors cursor-pointer disabled:opacity-50 ${
                      isMergedMode
                        ? "bg-slate-900 text-white shadow-2xs"
                        : "text-slate-600 hover:text-slate-900 hover:bg-white/70"
                    }`}
                  >
                    Combined DT (1 Page)
                  </button>
                  <button
                    type="button"
                    disabled={isShiftLocked}
                    onClick={() => {
                      if (isMergedMode) handleToggleMergedMode(false);
                    }}
                    className={`px-2.5 py-1 rounded transition-colors cursor-pointer disabled:opacity-50 ${
                      !isMergedMode
                        ? "bg-slate-900 text-white shadow-2xs"
                        : "text-slate-600 hover:text-slate-900 hover:bg-white/70"
                    }`}
                  >
                    Separate All
                  </button>
                </div>

                <span className="hidden sm:inline-block h-5 w-px bg-slate-300 shrink-0" />
              </>
            )}

            {!isUnifiedSplitView && (
              <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                <span className="text-[11px] font-bold text-slate-600 shrink-0">
                  Runs:
                </span>

                {currentMachineRuns.map((r, idx) => {
                  const runNum = r.runNo || idx + 1;
                  const isSelected = (draft.runNo || 1) === runNum;
                  const rProd = (Number(r.actualOutput) || 0) * (Number(r.cycleTime) || 0);
                  const rBd = calculateTotalBreakdown(r.breakdown);
                  const rTotalMins = Math.round(rProd + rBd);

                  return (
                    <div
                      key={r.id || runNum}
                      className={`inline-flex items-center rounded-md border text-xs font-semibold transition-all shrink-0 ${
                        isSelected
                          ? "bg-blue-600 text-white border-blue-700 shadow-2xs"
                          : "bg-slate-100 hover:bg-slate-200 text-slate-700 border-slate-300"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => handleSelectRun(runNum)}
                        className="px-2.5 py-1 flex items-center gap-1 cursor-pointer"
                      >
                        <span>Run #{runNum}</span>
                        <span
                          className={`text-[10px] font-mono ${
                            isSelected ? "text-blue-100" : "text-slate-500"
                          }`}
                        >
                          ({rTotalMins}m)
                        </span>
                      </button>

                      {/* Remove button for split runs (run > 1) */}
                      {!isShiftLocked && runNum > 1 && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleRemoveSplitRun(runNum);
                          }}
                          className={`pr-1.5 pl-0.5 hover:text-rose-300 cursor-pointer ${
                            isSelected ? "text-blue-200" : "text-slate-400 hover:text-rose-600"
                          }`}
                          title={`Delete Run #${runNum}`}
                        >
                          <X className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* + Add Split / + Split Run Button */}
            {!isShiftLocked && (
              <button
                type="button"
                onClick={handleAddSplitRun}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-bold rounded-md bg-slate-900 hover:bg-slate-800 text-white shadow-2xs transition-colors shrink-0 cursor-pointer"
                title="Add another split run to this machine"
              >
                <Plus className="w-3 h-3 text-emerald-400" />
                <span>{isUnifiedSplitView ? "+ Add Split" : "+ Split Run"}</span>
              </button>
            )}
          </div>

          {/* Right: Combined Machine Totals */}
          {currentMachineRuns.length > 1 && (
            <div className="text-[11px] text-slate-600 font-mono shrink-0">
              Machine Total: <strong className="text-slate-900">{totalMachAct}</strong> /{" "}
              {totalMachStd} pcs ({machEfficiency}%)
            </div>
          )}
        </div>

        {/* Combined Shift Time Balance Bar (Shown in Unified Combined DT mode) */}
        {isUnifiedSplitView && (
          <div className="border-t-2 border-slate-200 pt-2">
            <div className="bg-slate-50 border border-slate-200 rounded-md px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
              <div className="flex flex-wrap items-center gap-3 text-slate-700">
                <span>
                  Planned:{" "}
                  <strong className="text-slate-900">{effectiveShiftMins}m</strong>
                  {totalMachineOtMins > 0 && (
                    <span className="ml-1 text-[10px] text-amber-700 font-bold">
                      (+{totalMachineOtMins}m OT)
                    </span>
                  )}
                </span>
                <span>
                  Total Prod:{" "}
                  <strong className="text-emerald-700">{timeBalance.productionMinutes}m</strong>
                </span>
                <span>
                  Combined DT:{" "}
                  <strong className={TOTAL_DOWNTIME_THEME.textClass}>{combinedTotalBd}m</strong>
                </span>
                <span>
                  Balance:{" "}
                  {timeBalance.isBalanced ? (
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-emerald-100 text-emerald-800 border border-emerald-300 font-bold">
                      0m ✓
                    </span>
                  ) : kioskBufferOutcome.applied ? (
                    <span
                      className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-teal-100 text-teal-900 border border-teal-300 font-bold"
                      title={`Within ±2m buffer — will auto-adjust into ${kioskBufferOutcome.targetLabel} on Save`}
                    >
                      {kioskBufferOutcome.delta > 0 ? `+${kioskBufferOutcome.delta}m` : `${kioskBufferOutcome.delta}m`} → {kioskBufferOutcome.targetLabel}
                    </span>
                  ) : (
                    <span
                      className={`inline-flex items-center gap-1 px-1.5 py-0.2 rounded font-bold border ${
                        timeBalance.isProductionExceeded || timeBalance.isOver
                          ? "bg-rose-100 text-rose-800 border-rose-300"
                          : "bg-amber-100 text-amber-900 border-amber-300"
                      }`}
                    >
                      {timeBalance.isProductionExceeded
                        ? "Exceeds"
                        : timeBalance.isOver
                        ? `-${Math.abs(timeBalance.unaccountedMinutes)}m (Over)`
                        : `+${timeBalance.unaccountedMinutes}m`}
                    </span>
                  )}
                </span>
              </div>

              <div className="w-full sm:w-44 h-1.5 bg-slate-200 rounded-full overflow-hidden flex border border-slate-300">
                <div
                  style={{ width: `${prodPct}%` }}
                  className="bg-emerald-500 h-full"
                  title={`Total Production: ${timeBalance.productionMinutes}m`}
                />
                <div
                  style={{ width: `${bdPct}%` }}
                  className={`${TOTAL_DOWNTIME_THEME.dotBgClass} h-full`}
                  title={`Combined Breakdown: ${combinedTotalBd}m`}
                />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 3. Main Workspace: Unified Single Page (when Combined DT) OR Standard 2-Column Cockpit */}
      {isUnifiedSplitView ? (
        <div className="space-y-3 border-t-2 border-slate-300 pt-2.5 pb-32 lg:pb-1">
          {/* Band 2: Per-Split Run Cards (Stacked Vertically with Clear Split Dividers) */}
          <div className="space-y-2.5">
            {[...currentMachineRuns]
              .sort((a, b) => (Number(a.runNo) || 1) - (Number(b.runNo) || 1))
              .map((run, splitIdx) => {
                const runNum = Number(run.runNo) || 1;
                const splitProdMins = round2(
                  (Number(run.actualOutput) || 0) * (Number(run.cycleTime) || 0)
                );
                const splitAllocMins = round2(Number(run.totalWorkingMinutes) || 0);
                const splitEff =
                  run.stdOutput > 0
                    ? calculateEfficiency(run.actualOutput, run.stdOutput)
                    : 0;
                const baseSplitOps = run.itemId
                  ? getOperationsForItem(
                      run.itemId,
                      items,
                      cycleTimes,
                      run.machineId,
                      run.machineName
                    )
                  : [];
                const cleanRunOp = normalizeOperationLabel(run.operation);
                const splitOperations =
                  cleanRunOp &&
                  !baseSplitOps.some(
                    (o) => normalizeOperationLabel(o).toLowerCase() === cleanRunOp.toLowerCase()
                  )
                    ? [...baseSplitOps, cleanRunOp]
                    : baseSplitOps;
                const splitMissingFields = getRowMissingJobSetupFields(run);
                const splitMissingOp = !(run.operatorName ?? "").trim();
                const splitMissingItem = !(run.itemName ?? "").trim() && !(run.itemId ?? "").trim();
                const splitMissingOperation = !(run.operation ?? "").trim();
                const splitMissingCt = !(Number(run.cycleTime) > 0);
                const splitMissingActual = (Number(run.actualOutput) || 0) <= 0;

                return (
                  <React.Fragment key={run.id || runNum}>
                    {splitIdx > 0 && (
                      <div className="flex items-center gap-2 py-0.5">
                        <div className="flex-1 border-t-2 border-dashed border-slate-300" />
                        <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-slate-500 bg-slate-100 border border-slate-300 px-2 py-0.5 rounded-full">
                          Split Run #{runNum}
                        </span>
                        <div className="flex-1 border-t-2 border-dashed border-slate-300" />
                      </div>
                    )}
                    <div className="bg-white rounded-lg border-2 border-slate-300 border-l-4 border-l-blue-600 shadow-xs p-3 space-y-2.5">
                      {/* Split Card Header */}
                      <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50/80 border-b-2 border-slate-200 -mx-3 -mt-3 px-3 py-2 rounded-t-md">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="inline-flex items-center px-2 py-0.5 rounded bg-blue-600 text-white text-xs font-bold font-mono">
                            Run {runNum}
                          </span>
                          <span className="text-xs font-mono text-slate-600">
                            Prod: <strong className="text-slate-900">{splitProdMins}m</strong>
                          </span>
                          <span className="text-xs font-mono text-slate-500">
                            Alloc: <strong className="text-slate-800">{splitAllocMins}m</strong>
                          </span>
                          {run.isManualStd && (
                            <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-bold">
                              <span>Manual Std</span>
                              {!isShiftLocked && (
                                <button
                                  type="button"
                                  onClick={() => handleManualSplitStdChange(runNum, "", true)}
                                  className="underline text-amber-950 hover:text-blue-700 cursor-pointer"
                                >
                                  Reset to Auto
                                </button>
                              )}
                            </span>
                          )}
                        </div>

                        {!isShiftLocked && runNum > 1 && (
                          <button
                            type="button"
                            onClick={() => handleRemoveSplitRun(runNum)}
                            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded transition-colors cursor-pointer"
                          >
                            <X className="w-3 h-3" />
                            <span>Remove Split</span>
                          </button>
                        )}
                      </div>

                      {/* 2-Column Per-Split Body with Explicit Divider Between Setup & Output */}
                      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 lg:gap-0 lg:divide-x-2 lg:divide-slate-200">
                        {/* Section A: Job & Cycle Setup */}
                        <div className="space-y-2 bg-sky-50/45 border-2 border-sky-200 border-t-4 border-t-sky-500 rounded-lg p-2.5 lg:mr-2.5">
                          <div className="flex items-center justify-between gap-1.5 text-xs font-bold text-sky-950 border-b-2 border-sky-200 pb-1.5">
                            <span className="flex items-center gap-1.5">
                              <Wrench className="w-3.5 h-3.5 text-sky-600" />
                              <span>Job &amp; Cycle Setup</span>
                            </span>
                            {isFullShiftDowntime(
                              currentMachineRuns,
                              effectiveShiftMins
                            ) ? (
                              <span className="px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
                                Full-Shift DT — Setup details optional
                              </span>
                            ) : splitMissingFields.length > 0 ? (
                              <span className="px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300">
                                {splitMissingFields.length} Empty
                              </span>
                            ) : (
                              <span className="px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
                                Complete ✓
                              </span>
                            )}
                          </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                          {/* Operator */}
                          <div>
                            <label className="flex items-center justify-between text-[11px] font-semibold text-slate-700 mb-0.5">
                              <span>Operator *</span>
                              {splitMissingOp && (
                                <span className="text-[9px] font-bold text-amber-700">Empty</span>
                              )}
                            </label>
                            <div className="flex gap-1">
                              <select
                                ref={(el) => {
                                  splitFieldRefs.current[`${runNum}_operator`] = el;
                                }}
                                disabled={isShiftLocked}
                                value={run.operatorName || ""}
                                onChange={(e) =>
                                  updateSplitRun(runNum, { operatorName: e.target.value })
                                }
                                className={`w-full min-h-[40px] lg:min-h-[32px] text-sm lg:text-xs px-2 py-1 border rounded-md focus:border-sky-700 focus:outline-none disabled:bg-slate-100 ${
                                  splitMissingOp && !isShiftLocked
                                    ? "bg-amber-50/90 border-amber-400 text-amber-950 font-semibold"
                                    : "bg-white border-sky-200 text-slate-900"
                                }`}
                              >
                                <option value="">— Select Operator —</option>
                                {operators.map((op) => (
                                  <option key={op} value={op}>
                                    {op}
                                  </option>
                                ))}
                              </select>
                              {!isShiftLocked && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setQuickAddTargetRunNo(runNum);
                                    setShowAddOperatorModal(true);
                                  }}
                                  className="p-1.5 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-600 shrink-0"
                                  title="Add Operator"
                                >
                                  <Plus className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </div>

                          {/* Item */}
                          <div>
                            <label className="flex items-center justify-between text-[11px] font-semibold text-slate-700 mb-0.5">
                              <span>Part / Component *</span>
                              {splitMissingItem && (
                                <span className="text-[9px] font-bold text-amber-700">Empty</span>
                              )}
                            </label>
                            <div className="flex gap-1">
                              <select
                                ref={(el) => {
                                  splitFieldRefs.current[`${runNum}_item`] = el;
                                }}
                                disabled={isShiftLocked}
                                value={run.itemId || ""}
                                onChange={(e) => handleSplitItemSelect(runNum, e.target.value)}
                                className={`w-full min-h-[40px] lg:min-h-[32px] text-sm lg:text-xs px-2 py-1 border rounded-md focus:border-sky-700 focus:outline-none disabled:bg-slate-100 ${
                                  splitMissingItem && !isShiftLocked
                                    ? "bg-amber-50/90 border-amber-400 text-amber-950 font-semibold"
                                    : "bg-white border-sky-200 text-slate-900"
                                }`}
                              >
                                <option value="">— Select Item —</option>
                                {uniqueItems.map((it) => (
                                  <option key={it.id} value={it.id}>
                                    {it.itemCode} — {it.itemName}
                                  </option>
                                ))}
                              </select>
                              {!isShiftLocked && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setQuickAddTargetRunNo(runNum);
                                    setShowAddItemModal(true);
                                  }}
                                  className="p-1.5 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-600 shrink-0"
                                  title="Add Item"
                                >
                                  <Plus className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </div>

                          {/* Operation */}
                          <div>
                            <label className="flex items-center justify-between text-[11px] font-semibold text-slate-700 mb-0.5">
                              <span>Operation</span>
                              {splitMissingOperation && (
                                <span className="text-[9px] font-bold text-amber-700">Empty</span>
                              )}
                            </label>
                            <div className="flex gap-1">
                              {splitOperations.length > 0 ? (
                                <select
                                  ref={(el) => {
                                    splitFieldRefs.current[`${runNum}_operation`] = el;
                                  }}
                                  disabled={isShiftLocked}
                                  value={run.operation || ""}
                                  onChange={(e) =>
                                    handleSplitOperationSelect(runNum, e.target.value)
                                  }
                                  className={`w-full min-h-[44px] md:min-h-[32px] text-base md:text-xs px-2 py-1 border rounded-md focus:border-sky-700 focus:outline-none disabled:bg-slate-100 ${
                                    splitMissingOperation && !isShiftLocked
                                      ? "bg-amber-50/90 border-amber-400 text-amber-950 font-semibold"
                                      : "bg-white border-sky-200 text-slate-900"
                                  }`}
                                >
                                  <option value="">— Select Operation —</option>
                                  {splitOperations.map((op) => (
                                    <option key={op} value={op}>
                                      {op}
                                    </option>
                                  ))}
                                </select>
                              ) : (
                                <input
                                  ref={(el) => {
                                    splitFieldRefs.current[`${runNum}_operation`] = el;
                                  }}
                                  type="text"
                                  inputMode="text"
                                  enterKeyHint="next"
                                  disabled={isShiftLocked}
                                  placeholder="e.g. OP-10"
                                  value={run.operation || ""}
                                  onChange={(e) =>
                                    updateSplitRun(runNum, { operation: e.target.value })
                                  }
                                  className={`w-full min-h-[44px] md:min-h-[32px] text-base md:text-xs px-2 py-1 border rounded-md focus:border-sky-700 focus:outline-none disabled:bg-slate-100 ${
                                    splitMissingOperation && !isShiftLocked
                                      ? "bg-amber-50/90 border-amber-400 text-amber-950 font-semibold"
                                      : "bg-white border-sky-200 text-slate-900"
                                  }`}
                                />
                              )}
                              {!isShiftLocked && (
                                <button
                                  type="button"
                                  onClick={() => openAddOperationModal(runNum)}
                                  className="min-h-[44px] md:min-h-0 px-2.5 md:p-1.5 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-600 shrink-0 cursor-pointer"
                                  title="Add Operation"
                                >
                                  <Plus className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </div>

                          {/* Cycle Time */}
                          <div>
                            <label className="flex items-center justify-between text-[11px] font-semibold text-slate-700 mb-0.5">
                              <span>Cycle Time (min) *</span>
                              {splitMissingCt && (
                                <span className="text-[9px] font-bold text-amber-700">Empty</span>
                              )}
                            </label>
                            <input
                              ref={(el) => {
                                splitFieldRefs.current[`${runNum}_cycleTime`] = el;
                              }}
                              type="number"
                              step="any"
                              min="0"
                              inputMode="decimal"
                              disabled={isShiftLocked}
                              value={
                                editingSplitCt && editingSplitCt.runNo === runNum
                                  ? editingSplitCt.text
                                  : run.cycleTime > 0
                                  ? run.cycleTime
                                  : ""
                              }
                              onFocus={() =>
                                setEditingSplitCt({
                                  runNo: runNum,
                                  text: run.cycleTime > 0 ? String(run.cycleTime) : "",
                                })
                              }
                              onChange={(e) => {
                                const raw = e.target.value;
                                setEditingSplitCt({ runNo: runNum, text: raw });
                                const ctVal = parseFloat(raw);
                                if (!isNaN(ctVal) && ctVal >= 0) {
                                  updateSplitRun(runNum, {
                                    cycleTime: Number(ctVal.toFixed(2)),
                                  });
                                } else if (raw === "") {
                                  updateSplitRun(runNum, { cycleTime: 0 });
                                }
                              }}
                              onBlur={() => setEditingSplitCt(null)}
                              placeholder="e.g. 1.25"
                              className={`w-full min-h-[44px] md:min-h-[32px] text-base md:text-xs px-2 py-1 font-mono font-semibold border rounded-md focus:border-sky-700 focus:outline-none disabled:bg-slate-100 ${
                                splitMissingCt && !isShiftLocked
                                  ? "bg-amber-50/90 border-amber-400 text-amber-950"
                                  : "bg-white border-sky-200 text-slate-900"
                              }`}
                            />
                          </div>
                        </div>
                      </div>

                      {/* Section B: Production & Output */}
                      <div className="space-y-2 bg-emerald-50/35 border-2 border-emerald-200 border-t-4 border-t-emerald-500 rounded-lg p-2.5 lg:ml-2.5">
                        <div className="flex items-center justify-between text-xs font-bold text-emerald-950 border-b-2 border-emerald-200 pb-1.5">
                          <span className="flex items-center gap-1.5">
                            <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                            <span>Production &amp; Output</span>
                          </span>
                          <div className="flex items-center gap-1.5 text-[10px] font-mono">
                            {splitMissingActual && (
                              <span className="font-sans px-1.5 py-0.2 rounded-full font-bold bg-amber-100 text-amber-900 border border-amber-300">
                                Pending Qty
                              </span>
                            )}
                            <span className="text-slate-500">Run Eff:</span>
                            <span
                              className={`font-bold px-1.5 py-0.2 rounded ${
                                splitEff >= 90
                                  ? "bg-emerald-100 text-emerald-800"
                                  : splitEff >= 75
                                  ? "bg-amber-100 text-amber-800"
                                  : "bg-rose-100 text-rose-800"
                              }`}
                            >
                              {splitEff}%
                            </span>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-2 text-xs">
                          {/* Std Output */}
                          <div>
                            <label className="block text-[11px] font-semibold text-slate-700 mb-0.5">
                              Std Output
                            </label>
                            <input
                              type="number"
                              min="0"
                              inputMode="numeric"
                              pattern="[0-9]*"
                              disabled={isShiftLocked}
                              value={run.stdOutput || ""}
                              onChange={(e) =>
                                handleManualSplitStdChange(runNum, e.target.value)
                              }
                              placeholder="0"
                              className={`w-full min-h-[44px] md:min-h-[32px] text-base md:text-xs text-center font-mono font-bold rounded-md focus:outline-none ${
                                run.isManualStd
                                  ? "bg-amber-50 border border-amber-400 text-amber-950 focus:border-amber-600"
                                  : "bg-blue-50/40 border border-blue-300 text-slate-900 focus:border-blue-600"
                              }`}
                            />
                          </div>

                          {/* Actual Output */}
                          <div>
                            <label className="block text-[11px] font-bold text-slate-900 mb-0.5">
                              Actual Output *
                            </label>
                            <input
                              type="number"
                              min="0"
                              inputMode="numeric"
                              pattern="[0-9]*"
                              disabled={isShiftLocked}
                              value={run.actualOutput > 0 ? run.actualOutput : ""}
                              onChange={(e) =>
                                updateSplitRun(runNum, {
                                  actualOutput: Math.max(
                                    0,
                                    parseInt(e.target.value, 10) || 0
                                  ),
                                })
                              }
                              placeholder="0"
                              className={`w-full min-h-[44px] md:min-h-[32px] text-base md:text-sm text-center font-mono font-black text-slate-900 border-2 rounded-md focus:border-emerald-600 focus:outline-none ${
                                splitMissingActual && !isShiftLocked
                                  ? "bg-amber-50/90 border-amber-400"
                                  : "bg-white border-emerald-400"
                              }`}
                            />
                          </div>
                        </div>

                        {/* Remarks */}
                        <div className="border-t border-slate-200 pt-2">
                          <label className="block text-[11px] font-semibold text-slate-700 mb-0.5">
                            Remarks
                          </label>
                          <input
                            type="text"
                            inputMode="text"
                            enterKeyHint="done"
                            disabled={isShiftLocked}
                            placeholder={`Remarks for Run ${runNum}...`}
                            value={run.remarks || ""}
                            onChange={(e) =>
                              updateSplitRun(runNum, { remarks: e.target.value })
                            }
                            className="w-full min-h-[44px] md:min-h-[30px] text-base md:text-xs px-2 py-1 bg-white border border-slate-300 rounded-md focus:border-slate-800 focus:outline-none"
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                  </React.Fragment>
                );
              })}
          </div>

          {/* Band 3: Shared Combined Breakdown & Downtime Minutes */}
          <div className="border-t-2 border-slate-300 pt-3">
            {renderBreakdownCardGrid({
              isCombined: true,
              bdValues: {
                noDisc: combinedTotals.noDisc,
                change: combinedTotals.change,
                toolFixing: combinedTotals.toolFixing,
                power: combinedTotals.power,
                operator: combinedTotals.operator,
                machineBreakdown: combinedTotals.machineBreakdown,
                fixProgSettings: combinedTotals.fixProgSettings,
                rework: combinedTotals.rework,
                miscellaneous: combinedTotals.miscellaneous,
              },
              totalBdMins: combinedTotalBd,
              pctDenominator: effectiveShiftMins,
            })}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-2.5 border-t-2 border-slate-300 pt-2.5 pb-32 lg:pb-1">
        {/* ==================================================================== */}
        {/* LEFT COLUMN (Job Details, Production Output & Remarks) */}
        {/* ==================================================================== */}
        <div className="lg:col-span-5 flex flex-col gap-2.5">
          {/* CARD A: Job & Component Setup */}
          {(() => {
            const draftMissingFields = getRowMissingJobSetupFields(draft);
            const draftIsFullShiftDt = isFullShiftDowntime(
              [draft],
              shiftWorkingMinutes || draft.totalWorkingMinutes
            );
            const draftMissingOp = !(draft.operatorName ?? "").trim();
            const draftMissingItem = !(draft.itemName ?? "").trim() && !(draft.itemId ?? "").trim();
            const draftMissingOperation = !(draft.operation ?? "").trim();
            const draftMissingCt = !(Number(draft.cycleTime) > 0);
            return (
          <div className="bg-sky-50/45 p-2.5 sm:p-3 rounded-lg border-2 border-sky-200 border-t-4 border-t-sky-500 shadow-xs space-y-2">
            <div className="flex items-center justify-between text-xs font-bold text-sky-950 border-b-2 border-sky-200 pb-1.5">
              <span className="flex items-center gap-1.5">
                <Wrench className="w-3.5 h-3.5 text-sky-600" />
                <span>Job & Cycle Setup</span>
              </span>
              <div className="flex items-center gap-1.5">
                {draftIsFullShiftDt ? (
                  <span className="px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
                    Full-Shift DT — Setup details optional
                  </span>
                ) : draftMissingFields.length > 0 ? (
                  <span className="px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300">
                    {draftMissingFields.length} Empty
                  </span>
                ) : (
                  <span className="px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
                    Complete ✓
                  </span>
                )}
                <span className="text-[10px] font-mono text-sky-700/70">
                  Run #{draft.runNo || 1}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
              {/* Operator Dropdown */}
              <div>
                <label className="flex items-center justify-between text-[11px] font-semibold text-slate-700 mb-0.5">
                  <span>Operator *</span>
                  {draftMissingOp && (
                    <span className="text-[9px] font-bold text-amber-700">Empty</span>
                  )}
                </label>
                <div className="flex gap-1">
                  <select
                    ref={operatorSelectRef}
                    disabled={isShiftLocked}
                    value={draft.operatorName || ""}
                    onChange={(e) => updateDraft({ operatorName: e.target.value })}
                    className={`w-full min-h-[44px] lg:min-h-[34px] text-base lg:text-xs px-2 py-1 border rounded-md focus:border-sky-700 focus:outline-none disabled:bg-slate-100 ${
                      draftMissingOp && !isShiftLocked
                        ? "bg-amber-50/90 border-amber-400 text-amber-950 font-semibold"
                        : "bg-white border-sky-200 text-slate-900"
                    }`}
                  >
                    <option value="">— Select Operator —</option>
                    {operators.map((op) => (
                      <option key={op} value={op}>
                        {op}
                      </option>
                    ))}
                  </select>
                  {!isShiftLocked && (
                    <button
                      type="button"
                      onClick={() => setShowAddOperatorModal(true)}
                      className="p-1.5 rounded border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-600 shrink-0"
                      title="Add Operator"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Item Dropdown */}
              <div>
                <label className="flex items-center justify-between text-[11px] font-semibold text-slate-700 mb-0.5">
                  <span>Part / Component *</span>
                  {draftMissingItem && (
                    <span className="text-[9px] font-bold text-amber-700">Empty</span>
                  )}
                </label>
                <div className="flex gap-1">
                  <select
                    ref={itemSelectRef}
                    disabled={isShiftLocked}
                    value={draft.itemId || ""}
                    onChange={(e) => handleItemSelect(e.target.value)}
                    className={`w-full min-h-[44px] lg:min-h-[34px] text-base lg:text-xs px-2 py-1 border rounded-md focus:border-sky-700 focus:outline-none disabled:bg-slate-100 ${
                      draftMissingItem && !isShiftLocked
                        ? "bg-amber-50/90 border-amber-400 text-amber-950 font-semibold"
                        : "bg-white border-sky-200 text-slate-900"
                    }`}
                  >
                    <option value="">— Select Item —</option>
                    {uniqueItems.map((it) => (
                      <option key={it.id} value={it.id}>
                        {it.itemCode} — {it.itemName}
                      </option>
                    ))}
                  </select>
                  {!isShiftLocked && (
                    <button
                      type="button"
                      onClick={() => setShowAddItemModal(true)}
                      className="p-1.5 rounded border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-600 shrink-0"
                      title="Add Item"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Operation Dropdown */}
              <div>
                <label className="flex items-center justify-between text-[11px] font-semibold text-slate-700 mb-0.5">
                  <span>Operation</span>
                  {draftMissingOperation && (
                    <span className="text-[9px] font-bold text-amber-700">Empty</span>
                  )}
                </label>
                <div className="flex gap-1">
                  {draftOperations.length > 0 ? (
                    <select
                      ref={operationSelectRef}
                      disabled={isShiftLocked}
                      value={draft.operation || ""}
                      onChange={(e) => handleOperationSelect(e.target.value)}
                      className={`w-full min-h-[44px] lg:min-h-[34px] text-base lg:text-xs px-2 py-1 border rounded-md focus:border-sky-700 focus:outline-none disabled:bg-slate-100 ${
                        draftMissingOperation && !isShiftLocked
                          ? "bg-amber-50/90 border-amber-400 text-amber-950 font-semibold"
                          : "bg-white border-sky-200 text-slate-900"
                      }`}
                    >
                      <option value="">— Select Operation —</option>
                      {draftOperations.map((op) => (
                        <option key={op} value={op}>
                          {op}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      ref={operationTextRef}
                      type="text"
                      inputMode="text"
                      enterKeyHint="next"
                      disabled={isShiftLocked}
                      placeholder="e.g. OP-10"
                      value={draft.operation || ""}
                      onChange={(e) => updateDraft({ operation: e.target.value })}
                      className={`w-full min-h-[44px] md:min-h-[34px] text-base md:text-xs px-2 py-1 border rounded-md focus:border-sky-700 focus:outline-none disabled:bg-slate-100 ${
                        draftMissingOperation && !isShiftLocked
                          ? "bg-amber-50/90 border-amber-400 text-amber-950 font-semibold"
                          : "bg-white border-sky-200 text-slate-900"
                      }`}
                    />
                  )}
                  {!isShiftLocked && (
                    <button
                      type="button"
                      onClick={() => openAddOperationModal()}
                      className="min-h-[44px] md:min-h-0 px-2.5 md:p-1.5 rounded border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-600 shrink-0 cursor-pointer"
                      title="Add Operation"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Cycle Time (min) */}
              <div>
                <label className="flex items-center justify-between text-[11px] font-semibold text-slate-700 mb-0.5">
                  <span>Cycle Time (min) *</span>
                  {draftMissingCt && (
                    <span className="text-[9px] font-bold text-amber-700">Empty</span>
                  )}
                </label>
                <input
                  ref={cycleTimeInputRef}
                  type="number"
                  step="any"
                  min="0"
                  inputMode="decimal"
                  disabled={isShiftLocked}
                  value={
                    editingCtText !== null
                      ? editingCtText
                      : draft.cycleTime > 0
                      ? draft.cycleTime
                      : ""
                  }
                  onFocus={() => setEditingCtText(draft.cycleTime > 0 ? String(draft.cycleTime) : "")}
                  onChange={(e) => {
                    setEditingCtText(e.target.value);
                    const ctVal = parseFloat(e.target.value);
                    if (!isNaN(ctVal) && ctVal >= 0) {
                      const isSplit = currentMachineRuns.length > 1;
                      const baseMins = shiftWorkingMinutes || draft.shiftWorkingMinutes || rowShiftMins || 465;
                      const shiftMins = baseMins + totalMachineOtMins;
                      const newStd = isSplit
                        ? draft.stdOutput
                        : ctVal > 0
                        ? Math.floor(shiftMins / ctVal)
                        : 0;
                      updateDraft({
                        cycleTime: Number(ctVal.toFixed(2)),
                        stdOutput: newStd,
                      });
                    }
                  }}
                  onBlur={() => setEditingCtText(null)}
                  placeholder="e.g. 1.25"
                  className={`w-full min-h-[44px] md:min-h-[34px] text-base md:text-xs px-2 py-1 font-mono font-semibold border rounded-md focus:border-sky-700 focus:outline-none disabled:bg-slate-100 ${
                    draftMissingCt && !isShiftLocked
                      ? "bg-amber-50/90 border-amber-400 text-amber-950"
                      : "bg-white border-sky-200 text-slate-900"
                  }`}
                />
              </div>
            </div>
          </div>
            );
          })()}

          {/* CARD B: Production Output & Efficiency */}
          <div className="bg-emerald-50/35 p-2.5 sm:p-3 rounded-lg border-2 border-emerald-200 border-t-4 border-t-emerald-500 shadow-xs space-y-2">
            <div className="flex items-center justify-between text-xs font-bold text-emerald-950 border-b-2 border-emerald-200 pb-1.5">
              <span className="flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                <span>Production &amp; Output</span>
              </span>
              <div className="flex items-center gap-2 text-[10px] font-mono">
                {(Number(draft.actualOutput) || 0) <= 0 && totalBreakdown <= 0 && (
                  <span className="font-sans px-1.5 py-0.2 rounded-full font-bold bg-amber-100 text-amber-900 border border-amber-300">
                    Pending Qty
                  </span>
                )}
                <span className="text-slate-500">Run Eff:</span>
                <span
                  className={`font-bold px-1.5 py-0.2 rounded ${
                    efficiency >= 90
                      ? "bg-emerald-100 text-emerald-800"
                      : efficiency >= 75
                      ? "bg-amber-100 text-amber-800"
                      : "bg-rose-100 text-rose-800"
                  }`}
                >
                  {efficiency}%
                </span>
              </div>
            </div>

            {/* 2-Column Input Grid */}
            <div className="grid grid-cols-2 gap-2 text-xs">
              {/* Std Output */}
              <div>
                <label className="block text-[11px] font-semibold text-slate-700 mb-0.5">
                  Std Target {currentMachineRuns.length > 1 && "(Split)"}
                </label>
                {currentMachineRuns.length === 1 && !isAdmin ? (
                  <div className="w-full min-h-[44px] lg:min-h-[34px] px-2 py-1 bg-slate-50 border border-slate-200 rounded-md text-slate-700 font-mono font-bold flex items-center justify-center text-sm lg:text-xs">
                    {draft.stdOutput} pcs
                  </div>
                ) : (
                  <input
                    type="number"
                    min="0"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    disabled={isShiftLocked}
                    value={draft.stdOutput || ""}
                    onChange={(e) =>
                      updateDraft({
                        stdOutput: Math.max(0, parseInt(e.target.value, 10) || 0),
                      })
                    }
                    placeholder="0"
                    className="w-full min-h-[44px] md:min-h-[34px] text-base md:text-xs text-center font-mono font-bold bg-blue-50/40 border border-blue-300 rounded-md focus:border-blue-600 focus:outline-none"
                  />
                )}
                {currentMachineRuns.length > 1 && draft.stdOutput > 0 && draft.cycleTime > 0 && (
                  <div className="text-[9px] font-mono text-slate-500 text-center mt-0.5 truncate">
                    ~{Number((draft.stdOutput * draft.cycleTime).toFixed(1))}m
                  </div>
                )}
              </div>

              {/* Actual Output */}
              <div>
                <label className="block text-[11px] font-bold text-slate-900 mb-0.5">
                  Actual Output *
                </label>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={isShiftLocked || (draft.actualOutput || 0) <= 0}
                    onClick={() => handleAdjustActual(-1)}
                    className="lg:hidden min-h-[44px] px-2 bg-slate-100 active:bg-slate-200 rounded text-slate-700 font-bold"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <input
                    type="number"
                    min="0"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    disabled={isShiftLocked}
                    value={draft.actualOutput > 0 ? draft.actualOutput : draft.actualOutput === 0 ? "" : ""}
                    onChange={(e) =>
                      updateDraft({
                        actualOutput: Math.max(0, parseInt(e.target.value, 10) || 0),
                      })
                    }
                    placeholder="0"
                    className={`w-full min-h-[44px] md:min-h-[34px] text-base md:text-sm text-center font-mono font-black text-slate-900 border-2 rounded-md focus:border-emerald-600 focus:outline-none ${
                      (Number(draft.actualOutput) || 0) <= 0 && totalBreakdown <= 0 && !isShiftLocked
                        ? "bg-amber-50/90 border-amber-400"
                        : "bg-white border-emerald-400"
                    }`}
                  />
                  <button
                    type="button"
                    disabled={isShiftLocked}
                    onClick={() => handleAdjustActual(1)}
                    className="lg:hidden min-h-[44px] px-2 bg-slate-100 active:bg-slate-200 rounded text-slate-700 font-bold"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>

            {/* Inline Metrics Strip */}
            <div className="bg-slate-50 p-1.5 rounded border border-slate-200 text-[11px] font-mono flex items-center justify-between text-slate-600">
              <span>
                Prod: <strong className="text-slate-900">{runProdMins}m</strong>
              </span>
              <span>
                BD: <strong className={TOTAL_DOWNTIME_THEME.textClass}>{totalBreakdown}m</strong>
              </span>
              <span>
                Run Total: <strong className="text-slate-900">{runTotalMins}m</strong>
              </span>
            </div>
          </div>

          {/* CARD C: Remarks & Quick Chips */}
          <div className="bg-white p-2.5 rounded-lg border-2 border-slate-300 shadow-xs space-y-1.5">
            <label className="block text-[11px] font-bold text-slate-800 border-b-2 border-slate-200 pb-1">
              Shift Remarks / Problem Description
            </label>
            <input
              type="text"
              inputMode="text"
              enterKeyHint="done"
              disabled={isShiftLocked}
              placeholder="e.g. Insert changed at 11am; disc variation"
              value={draft.remarks || ""}
              onChange={(e) => updateDraft({ remarks: e.target.value })}
              className="w-full min-h-[44px] md:min-h-[32px] text-base md:text-xs px-2.5 py-1 bg-white border border-slate-300 rounded-md focus:border-slate-800 focus:outline-none"
            />
            {/* Quick Chips */}
            {!isShiftLocked && (
              <div className="flex flex-wrap gap-1 pt-0.5">
                {REMARKS_CHIPS.map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => handleQuickRemark(chip)}
                    className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-600 border border-slate-200 transition-colors"
                  >
                    + {chip}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* ==================================================================== */}
        {/* RIGHT COLUMN (9-Category Breakdown Matrix) */}
        {/* ==================================================================== */}
        <div className="lg:col-span-7 flex flex-col gap-2 border-t-2 border-slate-300 pt-2.5 lg:border-t-0 lg:pt-0 lg:border-l-2 lg:border-slate-300 lg:pl-3">
          {renderBreakdownCardGrid({
            isCombined: false,
            bdValues: {
              noDisc: Number(draft.breakdown?.noDisc) || 0,
              change: Number(draft.breakdown?.change) || 0,
              toolFixing: Number(draft.breakdown?.toolFixing) || 0,
              power: Number(draft.breakdown?.power) || 0,
              operator: Number(draft.breakdown?.operator) || 0,
              machineBreakdown: Number(draft.breakdown?.machineBreakdown) || 0,
              fixProgSettings: Number(draft.breakdown?.fixProgSettings) || 0,
              rework: Number(draft.breakdown?.rework) || 0,
              miscellaneous: Number(draft.breakdown?.miscellaneous) || 0,
            },
            totalBdMins: totalBreakdown,
            pctDenominator: rowShiftMins,
          })}
        </div>
      </div>
      )}

      {/* Desktop Bottom Navigation Strip (hidden lg:flex - Keep Zero-Scroll Compact) */}
      <div className="hidden lg:flex items-center justify-between gap-2 mt-2 pt-2 border-t border-slate-200">
        <button
          type="button"
          onClick={handlePrevMachine}
          disabled={!prevMachine}
          className="h-8 px-3 text-xs font-medium rounded-md border border-slate-300 bg-white hover:bg-slate-50 disabled:bg-slate-100 disabled:text-slate-400 disabled:border-slate-200 text-slate-700 flex items-center gap-1.5 transition-colors max-w-[280px] cursor-pointer disabled:cursor-not-allowed"
          title={prevMachine ? `Go to ${prevMachine.name}` : "First machine on this line"}
        >
          <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">
            {prevMachine ? `Prev: ${prevMachine.name}` : "First Machine"}
          </span>
        </button>

        <div className="flex items-center gap-2 text-xs font-mono font-medium text-slate-500">
          <span>
            Machine {currentIdx >= 0 ? currentIdx + 1 : 1} of {allNavigableMachines.length}
          </span>
          <span className="h-3.5 w-px bg-slate-300" />
          <button
            type="button"
            onClick={() => attemptSelectMachine(PRODUCTION_STEP_ID, "open Shift Production")}
            className={`px-2 py-0.5 rounded-full text-[11px] font-sans font-bold border transition-colors cursor-pointer ${
              hasSavedProduction
                ? "bg-emerald-50 text-emerald-800 border-emerald-300 hover:bg-emerald-100"
                : "bg-teal-50 text-teal-800 border-teal-300 hover:bg-teal-100"
            }`}
          >
            Final Step: Production (
            {hasSavedProduction ? `Saved ${totalPreQcPcs.toLocaleString()} pcs` : "Pending"})
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleNextMachine}
            disabled={!nextMachine && !isLastMachine}
            className={`h-8 px-3 text-xs font-medium rounded-md border flex items-center gap-1.5 transition-colors max-w-[260px] cursor-pointer disabled:cursor-not-allowed ${
              isLastMachine
                ? "border-teal-300 bg-teal-50 hover:bg-teal-100 text-teal-900 font-bold"
                : "border-slate-300 bg-white hover:bg-slate-50 disabled:bg-slate-100 disabled:text-slate-400 disabled:border-slate-200 text-slate-700"
            }`}
            title={
              nextMachine
                ? `Go to ${nextMachine.name}`
                : isLastMachine
                ? "Go to Final Step: Shift Production (Pre-QC)"
                : "Last step"
            }
          >
            <span className="truncate">
              {nextMachine
                ? `Next: ${nextMachine.name}`
                : isLastMachine
                ? "Next: Production →"
                : "Last Machine"}
            </span>
            {!isLastMachine && <ArrowRight className="w-3.5 h-3.5 shrink-0" />}
          </button>

          {!isShiftLocked && (nextMachine || isLastMachine) && (
            <button
              type="button"
              disabled={isSaving}
              onClick={() => handleSubmit(undefined, true)}
              className={`h-8 px-3.5 text-xs font-bold rounded-md text-white flex items-center gap-1.5 transition-colors shadow-xs cursor-pointer disabled:opacity-50 ${
                isLastMachine
                  ? "bg-emerald-600 hover:bg-emerald-500"
                  : "bg-blue-600 hover:bg-blue-500"
              }`}
              title={
                isLastMachine
                  ? "Save current machine and proceed to Shift Production (Pre-QC)"
                  : `Save current machine and proceed to ${nextMachine?.name}`
              }
            >
              {isSaving ? <Spinner size="xs" /> : <Check className="w-3.5 h-3.5 shrink-0" />}
              <span>{isSaving ? "Saving..." : isLastMachine ? "Save & Next: Production →" : "Save & Next →"}</span>
            </button>
          )}
        </div>
      </div>

      {/* 4. Mobile Sticky Bottom Action Bar (< 1024px) */}
      <div
        className={`lg:hidden fixed left-0 right-0 z-40 bg-white/95 backdrop-blur-xs border-t border-slate-200 px-3 py-2 shadow-lg space-y-2 ${
          effectivePwaMode ? "bottom-[56px] md:bottom-0" : "bottom-0"
        }`}
      >
        {/* Mobile Machine Navigation Row */}
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={handlePrevMachine}
            disabled={!prevMachine}
            className="min-h-[38px] px-2.5 rounded-md border border-slate-300 bg-white active:bg-slate-100 disabled:bg-slate-100 disabled:text-slate-400 disabled:border-slate-200 text-xs font-semibold text-slate-800 flex items-center gap-1 truncate max-w-[40%] shadow-2xs transition-colors cursor-pointer disabled:cursor-not-allowed"
            title={prevMachine ? `Go to ${prevMachine.name}` : "First machine"}
          >
            <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">{prevMachine ? prevMachine.name : "Prev"}</span>
          </button>

          <span className="text-[11px] font-mono font-medium text-slate-500 shrink-0">
            {currentIdx >= 0 ? currentIdx + 1 : 1} / {allNavigableMachines.length}
          </span>

          <button
            type="button"
            onClick={handleNextMachine}
            disabled={!nextMachine && !isLastMachine}
            className={`min-h-[38px] px-2.5 rounded-md border text-xs font-semibold flex items-center justify-end gap-1 truncate max-w-[44%] shadow-2xs transition-colors cursor-pointer disabled:cursor-not-allowed ${
              isLastMachine
                ? "border-teal-300 bg-teal-50 active:bg-teal-100 text-teal-900 font-bold"
                : "border-slate-300 bg-white active:bg-slate-100 disabled:bg-slate-100 disabled:text-slate-400 disabled:border-slate-200 text-slate-800"
            }`}
            title={
              nextMachine
                ? `Go to ${nextMachine.name}`
                : isLastMachine
                ? "Next: Shift Production (Pre-QC)"
                : "Last step"
            }
          >
            <span className="truncate">
              {nextMachine
                ? nextMachine.name
                : isLastMachine
                ? "Next: Production →"
                : "Next"}
            </span>
            {!isLastMachine && <ArrowRight className="w-3.5 h-3.5 shrink-0" />}
          </button>
        </div>

        {/* Balance & Save Entry Row */}
        <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-100">
          <div className="min-w-0 flex items-center gap-1.5">
            {timeBalance.isBalanced ? (
              <span className="inline-flex items-center gap-1 text-xs font-bold text-emerald-700 font-mono">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>
                  {timeBalance.isFullTargetBalanced && (timeBalance.cycleRemainderMinutes ?? 0) > 0
                    ? `Balanced ✓ (100% Target · ${timeBalance.cycleRemainderMinutes}m rem.)`
                    : `Balanced ${timeBalance.shiftMinutes}m ✓`}
                </span>
              </span>
            ) : kioskBufferOutcome.applied ? (
              <span
                className="inline-flex items-center gap-1 text-xs font-bold text-teal-800 font-mono"
                title={`Within ±2m buffer — will auto-adjust into ${kioskBufferOutcome.targetLabel} on Save`}
              >
                <CheckCircle2 className="w-4 h-4 text-teal-600 shrink-0" />
                <span className="truncate">
                  {kioskBufferOutcome.delta > 0 ? `+${kioskBufferOutcome.delta}m` : `${kioskBufferOutcome.delta}m`} → {kioskBufferOutcome.targetLabel}
                </span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-xs font-bold text-rose-700 font-mono">
                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                <span className="truncate">
                  {timeBalance.isProductionExceeded
                    ? "Exceeds Shift"
                    : timeBalance.isOver
                    ? `Over +${Math.abs(timeBalance.unaccountedMinutes)}m`
                    : `Fill +${timeBalance.unaccountedMinutes}m BD`}
                </span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={isSaving || isShiftLocked}
              onClick={() => handleSubmit()}
              className={`min-h-[42px] px-3.5 rounded-lg font-bold text-xs text-white flex items-center justify-center gap-1 shadow-md transition-colors ${
                isShiftLocked
                  ? "bg-slate-400 cursor-not-allowed"
                  : hasEntryError
                  ? "bg-amber-600 hover:bg-amber-700"
                  : "bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800"
              }`}
            >
              {isSaving ? <Spinner size="xs" /> : <Check className="w-3.5 h-3.5" />}
              <span>{isSaving ? "Saving..." : "Save"}</span>
            </button>

            {(nextMachine || isLastMachine) && !isShiftLocked && (
              <button
                type="button"
                disabled={isSaving}
                onClick={() => handleSubmit(undefined, true)}
                className={`min-h-[42px] px-3 rounded-lg font-bold text-xs text-white flex items-center justify-center gap-1 shadow-md transition-colors ${
                  isLastMachine
                    ? "bg-teal-600 hover:bg-teal-700"
                    : "bg-blue-600 hover:bg-blue-700"
                }`}
              >
                {isSaving && <Spinner size="xs" />}
                <span>{isSaving ? "Saving..." : isLastMachine ? "Save & Next: Prod →" : "Save & Next →"}</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {missingFieldsWarning && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60"
          role="dialog"
          aria-modal="true"
          aria-labelledby="missing-setup-title"
          onClick={handleGoBackAndFill}
        >
          <div
            className="max-w-md w-full bg-white rounded-xl shadow-xl border border-slate-200 p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-full bg-amber-100 border border-amber-300 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5 text-amber-600" />
              </div>
              <div className="min-w-0">
                <h3
                  id="missing-setup-title"
                  className="text-sm font-bold text-slate-900"
                >
                  Missing Job &amp; Cycle Setup Info
                </h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  The following field(s) are empty for{" "}
                  <span className="font-semibold text-slate-800">
                    {missingFieldsWarning.machineName}
                  </span>
                  :
                </p>
              </div>
            </div>

            {missingFieldsWarning.isMultiRun ? (
              <div className="space-y-2 bg-slate-50 border border-slate-200 rounded-lg p-3">
                {missingFieldsWarning.runs.map((runItem) => (
                  <div
                    key={runItem.runNo}
                    className="flex flex-wrap items-center gap-1.5 text-xs"
                  >
                    <span className="font-mono font-bold text-slate-700 mr-0.5">
                      Run {runItem.runNo}:
                    </span>
                    {runItem.fields.map((field) => (
                      <span
                        key={field.key}
                        className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-100 text-amber-900 border border-amber-300"
                      >
                        {field.label}
                      </span>
                    ))}
                  </div>
                ))}
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-lg p-3">
                {missingFieldsWarning.runs[0]?.fields.map((field) => (
                  <span
                    key={field.key}
                    className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-100 text-amber-900 border border-amber-300"
                  >
                    {field.label}
                  </span>
                ))}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={handleGoBackAndFill}
                className="px-3.5 py-2 text-xs font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-300 rounded-lg transition-colors cursor-pointer"
              >
                Go Back &amp; Fill
              </button>
              <button
                type="button"
                disabled={isSaving}
                onClick={handleConfirmSaveAnyway}
                className="px-4 py-2 text-xs font-bold text-slate-950 bg-amber-500 hover:bg-amber-400 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg shadow-xs transition-colors cursor-pointer inline-flex items-center gap-1.5"
              >
                {isSaving && <Spinner size="xs" />}
                <span>
                  {isSaving
                    ? "Saving..."
                    : pendingSaveIntent?.mode === "save_and_next"
                    ? "Save & Next Anyway"
                    : "Save Anyway"}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {renderQuickAddModals()}
      {renderSupervisorModal()}
    </div>
  );
}
