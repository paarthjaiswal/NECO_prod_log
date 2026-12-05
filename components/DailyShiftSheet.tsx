"use client";
import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import {
  Download,
  CheckCircle2,
  AlertTriangle,
  RotateCcw,
  ExternalLink,
  Info,
  Zap,
  Lock,
  UserPlus,
  PackagePlus,
  X,
  Plus,
  Pencil,
} from 'lucide-react';
import {
  MachineShiftRow,
  MasterDataState,
  ShiftType,
  ShiftLockInfo,
  OpenMachineParams,
  ShiftItemProductionRow,
} from '@/types';
import { ENFORCE_SHIFT_TIME_LOCKS } from '@/lib/editLockConfig';
import {
  calculateEfficiency,
  calculateTotalBreakdown,
  calculateDynamicStdOutput,
  resolveMachineItemTarget,
  getOperationsForItem,
  getUniqueItems,
  getCanonicalItemId,
  buildCanonicalItemKey,
  calculateDowntimePct,
  calculateMachineGroupTimeBalance,
  calculateSplitRowSuggestedStd,
  recalculateMachineGroupStdOutputs,
  normalizeOperationLabel,
  MachineGroupTimeBalance,
} from '@/services/storageService';
import {
  BdFieldKey,
  BD_UI_TO_BUFFER_KEY,
  getRowBdTrackKey,
  resolveMachineGroupTwoMinuteBuffer,
  MachineGroupBufferOutcome,
} from '@/lib/timeBuffer';
import {
  upsertMachineItemCycleTime,
  addOperatorMaster,
  upsertItemMaster,
  upsertMachineMaster,
} from '@/actions/shiftActions';
import { useFeedback } from '@/context/FeedbackContext';
import { ShiftInchargeBar } from './ShiftInchargeBar';
import { SupervisorRequiredModal } from './SupervisorRequiredModal';
import {
  BreakdownKey,
  BD_KEYS,
  DOWNTIME_PALETTE,
  TOTAL_DOWNTIME_THEME,
} from '@/services/downtimePalette';
import {
  allocateMergedSplitGroup,
  extractCombinedSplitTotals,
  isMergedSplitGroup,
  round2,
} from '@/lib/splitAllocation';

const BD_META = DOWNTIME_PALETTE;

const NAV_COLS = [
  'cycleTime',
  'overtimeMinutes',
  'stdOutput',
  'actualOutput',
  'noDisc',
  'change',
  'toolFixing',
  'power',
  'operator',
  'machineBreakdown',
  'fixProgSettings',
  'rework',
  'miscellaneous',
] as const;

interface DailyShiftSheetProps {
  rows: MachineShiftRow[];
  onRowsChange: (updatedRows: MachineShiftRow[]) => void;
  masterData: MasterDataState;
  onRefreshMasterData: () => Promise<void>;
  currentDate: string;
  currentShift: ShiftType;
  currentLine: string;
  isShiftLocked: boolean;
  isAdmin: boolean;
  onSaveShift: (rowsToSave: MachineShiftRow[], itemTotalsToSave?: ShiftItemProductionRow[], autoBalancedCount?: number) => Promise<void> | void;
  // Backwards compatibility props
  onSave?: (rowsToSave: MachineShiftRow[], itemTotalsToSave?: ShiftItemProductionRow[], autoBalancedCount?: number) => void | Promise<void>;
  isSaving?: boolean;
  selectedDate?: string;
  selectedShift?: ShiftType;
  selectedLine?: string;
  hasUnsavedDraft?: boolean;
  onDiscardDraft?: () => void;
  onExportExcel?: () => void;
  onOpenMachineInKiosk?: (machineId: string) => void;
  onOpenMachine?: (params: OpenMachineParams) => void;
  isReadOnly?: boolean;
  shiftLock?: ShiftLockInfo;
  shiftItemTotals?: ShiftItemProductionRow[];
  onShiftItemTotalsChange?: (totals: ShiftItemProductionRow[]) => void;
  shiftInchargeName?: string;
  savedShiftInchargeName?: string;
  onChangeShiftInchargeName?: (name: string) => void;
  onSaveShiftIncharge?: (name?: string) => Promise<void> | void;
  isSavingIncharge?: boolean;
  isShiftLoading?: boolean;
}

export const DailyShiftSheet: React.FC<DailyShiftSheetProps> = ({
  rows,
  onRowsChange,
  masterData,
  onRefreshMasterData,
  currentDate: propCurrentDate,
  selectedDate: propSelectedDate,
  currentShift: propCurrentShift,
  selectedShift: propSelectedShift,
  currentLine: propCurrentLine,
  selectedLine: propSelectedLine,
  isShiftLocked: externalShiftLocked = false,
  isAdmin = false,
  onSaveShift: propOnSaveShift,
  onSave: propOnSave,
  isSaving = false,
  hasUnsavedDraft = false,
  onDiscardDraft,
  onExportExcel,
  onOpenMachineInKiosk,
  onOpenMachine,
  isReadOnly: propReadOnly,
  shiftLock,
  shiftItemTotals: propShiftItemTotals,
  onShiftItemTotalsChange,
  shiftInchargeName = '',
  savedShiftInchargeName,
  onChangeShiftInchargeName,
  onSaveShiftIncharge,
  isSavingIncharge = false,
  isShiftLoading = false,
}) => {
  const currentDate = propCurrentDate ?? propSelectedDate ?? "";
  const selectedDate = currentDate;
  const currentShift = propCurrentShift ?? propSelectedShift ?? ("Shift A (7AM-3:30PM)" as ShiftType);
  const selectedShift = currentShift;
  const currentLine = propCurrentLine ?? propSelectedLine ?? "Line 1";
  const selectedLine = currentLine;
  const rawIsReadOnly = propReadOnly !== undefined ? propReadOnly : externalShiftLocked;
  const isReadOnly = ENFORCE_SHIFT_TIME_LOCKS ? rawIsReadOnly : false;
  const isShiftLocked = isReadOnly;
  const { runWithFeedback } = useFeedback();
  const onSaveShift = propOnSaveShift ?? propOnSave ?? (async () => {});
  const operators = useMemo(() => masterData?.operators ?? [], [masterData?.operators]);
  const items = useMemo(() => masterData?.items ?? [], [masterData?.items]);
  const uniqueItems = useMemo(() => getUniqueItems(items), [items]);
  const cycleTimes = useMemo(() => masterData?.cycleTimes ?? [], [masterData?.cycleTimes]);

  // Hard Supervisor (Incharge) Gate
  const hasSupervisor = (shiftInchargeName ?? '').trim().length > 0;
  const isSupervisorMissing = !hasSupervisor && !isShiftLocked;
  const [showSupervisorModal, setShowSupervisorModal] = useState(false);
  const [supervisorModalAction, setSupervisorModalAction] = useState<string>('enter daily shift details');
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
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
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

  // --------------------------------------------------------------------------
  // SHIFT FINISHED PRODUCTION (Item Totals) State & Logic
  // --------------------------------------------------------------------------
  const [manualItemKeys, setManualItemKeys] = useState<string[]>([]);
  const itemTotalsMap = useMemo(() => {
    const map = new Map<
      string,
      {
        totalProduction: number;
        remarks: string;
        itemCode: string;
        itemName: string;
        itemId?: string | null;
      }
    >();
    if (propShiftItemTotals) {
      for (const t of propShiftItemTotals) {
        const k = t.itemKey || buildCanonicalItemKey(t.itemCode, t.itemName);
        if (k) {
          map.set(k, {
            totalProduction: Number(t.totalProduction) || 0,
            remarks: t.remarks || "",
            itemCode: t.itemCode || "",
            itemName: t.itemName || "",
            itemId: t.itemId || null,
          });
        }
      }
    }
    return map;
  }, [propShiftItemTotals]);

  // Derive unique products and their machine ops from machine rows above
  const machineOpsByItemKey = useMemo(() => {
    const map = new Map<
      string,
      {
        itemCode: string;
        itemName: string;
        itemId: string;
        opsMap: Map<string, number>;
      }
    >();

    for (const r of rows) {
      const matchItem = items.find((it) => it.id === r.itemId);
      const itemCode = (matchItem?.itemCode || "").trim();
      const itemName = (r.itemName || matchItem?.itemName || "").trim();
      const itemKey = buildCanonicalItemKey(itemCode, itemName);
      if (!itemKey) continue;

      if (!map.has(itemKey)) {
        map.set(itemKey, {
          itemCode,
          itemName,
          itemId: r.itemId || "",
          opsMap: new Map<string, number>(),
        });
      }

      const entry = map.get(itemKey)!;
      if (!entry.itemCode && itemCode) entry.itemCode = itemCode;
      if (!entry.itemName && itemName) entry.itemName = itemName;
      if (!entry.itemId && r.itemId) entry.itemId = r.itemId;

      const op = (r.operation || "-").trim();
      const act = Number(r.actualOutput) || 0;
      entry.opsMap.set(op, (entry.opsMap.get(op) || 0) + act);
    }
    return map;
  }, [rows, items]);

  // Combine machine items, saved items, and manually added items
  const displayedFinishedItems = useMemo(() => {
    const allKeys = new Set<string>();
    for (const k of machineOpsByItemKey.keys()) allKeys.add(k);
    for (const k of itemTotalsMap.keys()) allKeys.add(k);
    for (const k of manualItemKeys) allKeys.add(k);

    const list: Array<{
      itemKey: string;
      itemCode: string;
      itemName: string;
      itemId?: string | null;
      hasMachineRows: boolean;
      opsSummary: Array<{ op: string; totalAct: number }>;
      totalProduction: number;
      remarks: string;
    }> = [];

    for (const key of allKeys) {
      const machineStat = machineOpsByItemKey.get(key);
      const savedStat = itemTotalsMap.get(key);

      const masterMatch = items.find(
        (it) => buildCanonicalItemKey(it.itemCode, it.itemName) === key
      );

      const itemCode =
        machineStat?.itemCode || savedStat?.itemCode || masterMatch?.itemCode || "";
      const itemName =
        machineStat?.itemName || savedStat?.itemName || masterMatch?.itemName || key;
      const itemId =
        machineStat?.itemId || savedStat?.itemId || masterMatch?.id || null;
      const hasMachineRows = Boolean(machineStat);

      const opsSummary: Array<{ op: string; totalAct: number }> = [];
      if (machineStat) {
        for (const [op, totalAct] of machineStat.opsMap.entries()) {
          opsSummary.push({ op, totalAct });
        }
      }

      const totalProduction = savedStat?.totalProduction ?? 0;
      const remarks = savedStat?.remarks ?? "";

      list.push({
        itemKey: key,
        itemCode,
        itemName,
        itemId,
        hasMachineRows,
        opsSummary,
        totalProduction,
        remarks,
      });
    }

    return list.sort((a, b) => {
      if (a.hasMachineRows !== b.hasMachineRows) {
        return a.hasMachineRows ? -1 : 1;
      }
      return (a.itemCode || a.itemName).localeCompare(b.itemCode || b.itemName);
    });
  }, [machineOpsByItemKey, itemTotalsMap, manualItemKeys, items]);

  const availableToAddItems = useMemo(() => {
    const presentKeys = new Set(displayedFinishedItems.map((d) => d.itemKey));
    return uniqueItems.filter((it) => {
      const k = buildCanonicalItemKey(it.itemCode, it.itemName);
      return k && !presentKeys.has(k);
    });
  }, [displayedFinishedItems, uniqueItems]);

  const handleUpdateFinishedItem = (
    itemKey: string,
    field: "totalProduction" | "remarks",
    value: string | number
  ) => {
    if (isReadOnly || !onShiftItemTotalsChange) return;
    if (!ensureSupervisorForAction("enter finished production details")) return;
    const currentList = propShiftItemTotals || [];
    let found = false;
    const nextList: ShiftItemProductionRow[] = currentList.map((row) => {
      const k = row.itemKey || buildCanonicalItemKey(row.itemCode, row.itemName);
      if (k === itemKey) {
        found = true;
        return {
          ...row,
          [field]:
            field === "totalProduction"
              ? Math.max(0, parseInt(String(value), 10) || 0)
              : String(value),
        };
      }
      return row;
    });

    if (!found) {
      const dItem = displayedFinishedItems.find((d) => d.itemKey === itemKey);
      nextList.push({
        date: currentDate,
        shift: currentShift,
        line: currentLine,
        itemKey,
        itemId: dItem?.itemId || null,
        itemCode: dItem?.itemCode || "",
        itemName: dItem?.itemName || "",
        totalProduction:
          field === "totalProduction"
            ? Math.max(0, parseInt(String(value), 10) || 0)
            : 0,
        remarks: field === "remarks" ? String(value) : "",
      });
    }

    onShiftItemTotalsChange(nextList);
  };

  const handleAddManualItem = (itemId: string) => {
    if (isReadOnly) return;
    if (!ensureSupervisorForAction("add an item to finished production")) return;
    const match = items.find((it) => it.id === itemId);
    if (!match) return;
    const key = buildCanonicalItemKey(match.itemCode, match.itemName);
    if (!key) return;

    setManualItemKeys((prev) => (prev.includes(key) ? prev : [...prev, key]));
  };

  const handleRemoveManualItem = (itemKey: string) => {
    if (isReadOnly) return;
    if (!ensureSupervisorForAction("modify finished production items")) return;
    setManualItemKeys((prev) => prev.filter((k) => k !== itemKey));
    if (onShiftItemTotalsChange && propShiftItemTotals) {
      const nextList = propShiftItemTotals.filter((row) => {
        const k = row.itemKey || buildCanonicalItemKey(row.itemCode, row.itemName);
        return k !== itemKey;
      });
      onShiftItemTotalsChange(nextList);
    }
  };

  const totalFinishedPcsThisShift = useMemo(() => {
    return displayedFinishedItems.reduce(
      (sum, item) => sum + (Number(item.totalProduction) || 0),
      0
    );
  }, [displayedFinishedItems]);

  // Memoized operations lookup map to prevent 16x regex/array filtering on every keystroke
  const getOperations = useMemo(() => {
    const map = new Map<string, string[]>();
    return (itemId: string, machineId?: string, machineName?: string) => {
      const key = `${itemId}::${machineId || ''}::${machineName || ''}`;
      let cached = map.get(key);
      if (!cached) {
        cached = getOperationsForItem(itemId, items, cycleTimes, machineId, machineName);
        map.set(key, cached);
      }
      return cached;
    };
  }, [items, cycleTimes]);

  // Fetched dynamically from public.shifts in Supabase
  const activeShiftObj = useMemo(() => {
    return masterData?.shifts?.find(
      (s) =>
        s.displayName === selectedShift ||
        s.shiftCode === selectedShift ||
        (s.shiftCode && selectedShift.toLowerCase().startsWith(s.shiftCode.toLowerCase()))
    );
  }, [masterData?.shifts, selectedShift]);

  const shiftDisplayLabel = useMemo(() => {
    if (activeShiftObj?.startTime && activeShiftObj?.endTime) {
      const formatTime = (t: string) => {
        const parts = t.trim().split(":");
        const h = parseInt(parts[0], 10);
        if (isNaN(h)) return t;
        const m = parseInt(parts[1] || "0", 10);
        const ampm = h >= 12 ? "PM" : "AM";
        const h12 = h % 12 === 0 ? 12 : h % 12;
        const mStr = m > 0 ? `:${String(m).padStart(2, "0")}` : "";
        return `${h12}${mStr} ${ampm}`;
      };
      const code = activeShiftObj.shiftCode || selectedShift.split(" ")[0] || "Shift";
      return `${code} (${formatTime(activeShiftObj.startTime)} – ${formatTime(activeShiftObj.endTime)})`;
    }

    const lower = (selectedShift || "").toLowerCase();
    if (
      lower.startsWith("shift c") ||
      lower.includes("12am-7am") ||
      lower.includes("10pm-6am") ||
      lower.includes("12am") ||
      lower.includes("10pm")
    ) {
      return "Shift C (12:00 AM – 7:00 AM)";
    }
    if (
      lower.startsWith("shift b") ||
      lower.includes("3:30pm-12am") ||
      lower.includes("2pm-10pm") ||
      lower.includes("3:30pm") ||
      lower.includes("2pm") ||
      lower.includes("15:30")
    ) {
      return "Shift B (3:30 PM – 12:00 AM)";
    }
    if (
      lower.startsWith("shift a") ||
      lower.includes("7am-3:30pm") ||
      lower.includes("6am-2pm") ||
      lower.includes("7am") ||
      lower.includes("6am")
    ) {
      return "Shift A (7:00 AM – 3:30 PM)";
    }
    return selectedShift;
  }, [activeShiftObj, selectedShift]);

  const shiftWorkingMinutes =
    activeShiftObj?.shiftWorkingMinutes ??
    rows[0]?.shiftWorkingMinutes ??
    Math.max(
      0,
      (rows[0]?.totalWorkingMinutes || 0) - (Number(rows[0]?.overtimeMinutes) || 0)
    ) ??
    0;

  const hasUnsavedChanges = hasUnsavedDraft;
  const tableScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = tableScrollRef.current;
    if (!el) return;

    let tablePending = 0;
    let pagePending = 0;
    let rafId: number | null = null;

    const cancelAnim = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      tablePending = 0;
      pagePending = 0;
    };

    const step = () => {
      rafId = null;
      const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);

      if (Math.abs(tablePending) > 0.25) {
        const delta =
          Math.abs(tablePending) <= 1.2 ? tablePending : tablePending * 0.35;
        const prevTop = el.scrollTop;
        const nextTop = Math.min(maxScroll, Math.max(0, prevTop + delta));
        el.scrollTop = nextTop;
        tablePending -= delta;

        // Hit table top or bottom cleanly — clear leftover table momentum
        if (
          (delta > 0 && nextTop >= maxScroll - 0.5) ||
          (delta < 0 && nextTop <= 0.5) ||
          Math.abs(el.scrollTop - prevTop) < 0.05
        ) {
          tablePending = 0;
        }
      } else {
        tablePending = 0;
      }

      if (Math.abs(pagePending) > 0.25) {
        const delta =
          Math.abs(pagePending) <= 1.2 ? pagePending : pagePending * 0.35;
        const prevY = window.scrollY;
        window.scrollBy({ top: delta, behavior: "auto" });
        pagePending -= delta;

        if (Math.abs(window.scrollY - prevY) < 0.05) {
          pagePending = 0;
        }
      } else {
        pagePending = 0;
      }

      if (Math.abs(tablePending) > 0.25 || Math.abs(pagePending) > 0.25) {
        rafId = requestAnimationFrame(step);
      }
    };

    const scheduleStep = () => {
      if (rafId === null) {
        rafId = requestAnimationFrame(step);
      }
    };

    const handleWheel = (e: WheelEvent) => {
      // Ignore zoom gestures and predominantly horizontal scrolling
      if (e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.deltaY === 0) return;

      const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
      // If table doesn't overflow vertically, let the page scroll natively
      if (maxScroll <= 1) {
        cancelAnim();
        return;
      }

      // Normalize deltaY across pixel (Chrome), line (Firefox on Windows), and page modes
      const deltaY =
        e.deltaMode === 1
          ? e.deltaY * 34
          : e.deltaMode === 2
            ? e.deltaY * window.innerHeight
            : e.deltaY;

      e.preventDefault();

      const curTop = el.scrollTop;
      const canTableScrollDown = curTop < maxScroll - 1;
      const canTableScrollUp = curTop > 1;

      if (deltaY > 0) {
        // Reversing direction? Clear opposite residual momentum immediately
        if (tablePending < 0) tablePending = 0;
        if (pagePending < 0) pagePending = 0;

        if (canTableScrollDown) {
          pagePending = 0;
          tablePending += deltaY;
        } else {
          el.scrollTop = maxScroll;
          tablePending = 0;
          pagePending += deltaY;
        }
      } else {
        // Reversing direction? Clear opposite residual momentum immediately
        if (tablePending > 0) tablePending = 0;
        if (pagePending > 0) pagePending = 0;

        if (canTableScrollUp) {
          pagePending = 0;
          tablePending += deltaY;
        } else {
          el.scrollTop = 0;
          tablePending = 0;
          pagePending += deltaY;
        }
      }

      scheduleStep();
    };

    el.addEventListener("wheel", handleWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", handleWheel);
      cancelAnim();
    };
  }, []);

  // Tracks which row + BD cell is currently focused for quick-add buttons (defaults to row 0, noDisc)
  const [activeBdCell, setActiveBdCell] = useState<{
    rowIndex: number;
    field: BreakdownKey;
  }>({ rowIndex: 0, field: 'noDisc' });

  // Tracks active text being typed in breakdown cells so mid-entry decimals like "12." are not swallowed
  const [bdDrafts, setBdDrafts] = useState<Record<string, string>>({});

  // Tracks the latest edited (>0) breakdown category per row ID / Merged-DT machine group for the ±2m save buffer
  const [lastEditedBdByKey, setLastEditedBdByKey] = useState<Record<string, BdFieldKey>>({});

  // State for Line-Wide Bulk Breakdown Applier (e.g., Power Cut across all machines)
  const [bulkBdField, setBulkBdField] = useState<BreakdownKey>('power');
  const [bulkBdMinutes, setBulkBdMinutes] = useState<string>('');

  // Guard: ensure each machine run is unique, keeping populated rows over duplicate blank rows
  const cleanRows = useMemo(() => {
    if (!rows || rows.length <= 1) return rows;

    const normalize = (s?: string | null) => (s || "").trim().toLowerCase();
    const extractCode = (s?: string | null) => {
      if (!s) return "";
      const m = s.trim().match(/^(Shift\s+[A-Za-z0-9]+)/i);
      return m ? m[1].toLowerCase() : s.trim().toLowerCase();
    };
    const targetShiftCode = extractCode(currentShift);

    const isPopulated = (r: MachineShiftRow) => {
      const bdTotal = calculateTotalBreakdown(r.breakdown);

      return (
        (Number(r.actualOutput) || 0) > 0 ||
        (Number(r.stdOutput) || 0) > 0 ||
        (Number(r.overtimeMinutes) || 0) > 0 ||
        Boolean(r.operatorName && r.operatorName.trim()) ||
        Boolean(r.itemId && r.itemId.trim()) ||
        Boolean(r.itemName && r.itemName.trim()) ||
        Boolean(r.operation && r.operation.trim()) ||
        (Number(r.cycleTime) || 0) > 0 ||
        bdTotal > 0 ||
        Boolean(r.remarks && r.remarks.trim())
      );
    };

    const grouped = new Map<string, Map<number, MachineShiftRow>>();
    const orderedKeys: string[] = [];

    for (const r of rows) {
      // Guard against rows belonging to a different shift
      if (r.shift && targetShiftCode) {
        const rCode = extractCode(r.shift);
        if (rCode && rCode !== targetShiftCode) continue;
      }

      const key = `${r.machineId || normalize(r.machineName)}::${Boolean(r.isTempMachine || r.machineId?.startsWith("temp_"))}`;
      if (!grouped.has(key)) {
        grouped.set(key, new Map());
        orderedKeys.push(key);
      }
      const runMap = grouped.get(key)!;
      const runNo = Number(r.runNo) || 1;
      const existing = runMap.get(runNo);
      if (!existing) {
        runMap.set(runNo, r);
      } else {
        if (!isPopulated(existing) && isPopulated(r)) {
          runMap.set(runNo, r);
        }
      }
    }

    const cleaned: MachineShiftRow[] = [];
    for (const key of orderedKeys) {
      const runMap = grouped.get(key)!;
      const sorted = Array.from(runMap.values()).sort(
        (a, b) => (Number(a.runNo) || 1) - (Number(b.runNo) || 1)
      );
      cleaned.push(...sorted);
    }

    const isSameOrder =
      cleaned.length === rows.length &&
      cleaned.every((r, idx) => r === rows[idx]);

    return isSameOrder ? rows : cleaned;
  }, [rows, currentShift]);

  // Synchronize with parent if duplicate rows were present
  useEffect(() => {
    if (cleanRows.length !== rows.length) {
      onRowsChange(cleanRows);
    }
  }, [cleanRows, rows.length, onRowsChange]);

  // Apply a patch to one row (single onRowsChange call -> single draft write)
  const updateRow = useCallback(
    (index: number, updatedFields: Partial<MachineShiftRow>) => {
      if (isShiftLocked) return;
      if (!ensureSupervisorForAction('enter daily shift details')) return;
      const targetRow = cleanRows[index] || rows[index];
      if (!targetRow) return;
      const targetMachineId = targetRow.machineId;

      const actualIndex = rows.findIndex(
        (r) =>
          (targetRow.id && r.id === targetRow.id) ||
          (r.machineId === targetRow.machineId && (r.runNo || 1) === (targetRow.runNo || 1))
      );
      const matchIdx = actualIndex >= 0 ? actualIndex : index;

      const updatedRows = rows.map((r, i) =>
        i === matchIdx
          ? {
              ...r,
              date: currentDate || r.date,
              shift: currentShift || r.shift,
              line: currentLine || r.line,
              ...updatedFields,
            }
          : r
      );
      if (targetMachineId) {
        const rowShiftMins = shiftWorkingMinutes || updatedRows[matchIdx]?.totalWorkingMinutes || 1305;
        const recomputed = recalculateMachineGroupStdOutputs(updatedRows, targetMachineId, rowShiftMins);
        onRowsChange(recomputed);
      } else {
        onRowsChange(updatedRows);
      }
    },
    [isShiftLocked, ensureSupervisorForAction, cleanRows, rows, onRowsChange, shiftWorkingMinutes, currentDate, currentShift, currentLine]
  );

  // Split machine row into multiple runs (defaults to Merged DT = true)
  const handleSplitMachineRow = useCallback(
    (rowIndex: number) => {
      if (isShiftLocked) return;
      if (!ensureSupervisorForAction('split machine runs')) return;
      const baseRow = cleanRows[rowIndex] || rows[rowIndex];
      if (!baseRow) return;

      const isTemp = Boolean(baseRow.isTempMachine || baseRow.machineId?.startsWith("temp_"));
      const machineRuns = rows.filter(
        (r) =>
          r.machineId === baseRow.machineId &&
          Boolean(r.isTempMachine || r.machineId?.startsWith("temp_")) === isTemp
      );
      const nextRunNo = machineRuns.length + 1;
      const isInitialSplit = machineRuns.length <= 1;
      const makeMerged = isInitialSplit ? true : isMergedSplitGroup(machineRuns);
      const existingCombined = extractCombinedSplitTotals(machineRuns);

      const baseShiftMins =
        shiftWorkingMinutes ||
        Number(baseRow.shiftWorkingMinutes) ||
        Math.max(0, (Number(baseRow.totalWorkingMinutes) || 465) - (Number(baseRow.overtimeMinutes) || 0)) ||
        465;

      const newSubRow: MachineShiftRow = {
        id: `${baseRow.date}_${baseRow.shift}_${baseRow.line}_${baseRow.machineId}_r${nextRunNo}`,
        date: baseRow.date,
        shift: baseRow.shift,
        line: baseRow.line,
        productionLine: baseRow.productionLine,
        srNo: baseRow.srNo,
        runNo: nextRunNo,
        isTempMachine: isTemp,
        isMergedDt: makeMerged,
        isManualStd: false,
        machineId: baseRow.machineId,
        machineCode: baseRow.machineCode,
        machineName: baseRow.machineName,
        operatorName: baseRow.operatorName || "",
        itemId: "",
        itemName: "",
        operation: "",
        cycleTime: 0,
        totalWorkingMinutes: 0,
        shiftWorkingMinutes: baseShiftMins,
        overtimeMinutes: 0,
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

      const nextGroupRaw = [
        ...machineRuns.map((r) => ({
          ...r,
          isMergedDt: makeMerged,
          isManualStd: isInitialSplit ? false : Boolean(r.isManualStd),
        })),
        newSubRow,
      ];

      const nextGroupFinal = makeMerged
        ? allocateMergedSplitGroup(nextGroupRaw, existingCombined, baseShiftMins)
        : nextGroupRaw;

      let inserted = false;
      const updatedRows: MachineShiftRow[] = [];
      for (const r of rows) {
        const rIsTemp = Boolean(r.isTempMachine || r.machineId?.startsWith("temp_"));
        if (r.machineId === baseRow.machineId && rIsTemp === isTemp) {
          if (!inserted) {
            updatedRows.push(...nextGroupFinal);
            inserted = true;
          }
        } else {
          updatedRows.push(r);
        }
      }
      if (!inserted) updatedRows.push(...nextGroupFinal);

      if (makeMerged) {
        setBdDrafts({});
        onRowsChange(updatedRows);
      } else {
        const balancedRows = recalculateMachineGroupStdOutputs(
          updatedRows,
          baseRow.machineId,
          baseShiftMins
        );
        onRowsChange(balancedRows);
      }
    },
    [isShiftLocked, ensureSupervisorForAction, cleanRows, rows, shiftWorkingMinutes, onRowsChange]
  );

  // Remove a split sub-row (restoring full combined DT/OT onto sole remaining row when back to 1)
  const handleRemoveSplitRow = useCallback(
    (rowIndex: number) => {
      if (isShiftLocked) return;
      const targetRow = cleanRows[rowIndex] || rows[rowIndex];
      if (!targetRow || (targetRow.runNo || 1) <= 1) return;

      const isTemp = Boolean(targetRow.isTempMachine || targetRow.machineId?.startsWith("temp_"));
      const machineRuns = rows.filter(
        (r) =>
          r.machineId === targetRow.machineId &&
          Boolean(r.isTempMachine || r.machineId?.startsWith("temp_")) === isTemp
      );
      const existingCombined = extractCombinedSplitTotals(machineRuns);
      const wasMerged = isMergedSplitGroup(machineRuns);
      const baseShiftMins =
        shiftWorkingMinutes ||
        Number(targetRow.shiftWorkingMinutes) ||
        465;

      const filteredGroup = machineRuns
        .filter((r) =>
          targetRow.id
            ? r.id !== targetRow.id
            : (r.runNo || 1) !== (targetRow.runNo || 1)
        )
        .map((r, idx) => ({
          ...r,
          runNo: idx + 1,
          id:
            idx === 0
              ? `${r.date}_${r.shift}_${r.line}_${r.machineId}`
              : `${r.date}_${r.shift}_${r.line}_${r.machineId}_r${idx + 1}`,
        }));

      let finalGroup: MachineShiftRow[];
      if (filteredGroup.length === 1) {
        const sole = filteredGroup[0];
        const ct = Number(sole.cycleTime) || 0;
        const effectiveMins = round2(baseShiftMins + existingCombined.overtimeMinutes);
        finalGroup = [
          {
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
          },
        ];
      } else if (wasMerged) {
        finalGroup = allocateMergedSplitGroup(filteredGroup, existingCombined, baseShiftMins);
      } else {
        finalGroup = filteredGroup;
      }

      let replaced = false;
      const rebuiltRows: MachineShiftRow[] = [];
      for (const r of rows) {
        const rIsTemp = Boolean(r.isTempMachine || r.machineId?.startsWith("temp_"));
        if (r.machineId === targetRow.machineId && rIsTemp === isTemp) {
          if (!replaced) {
            rebuiltRows.push(...finalGroup);
            replaced = true;
          }
        } else {
          rebuiltRows.push(r);
        }
      }

      setBdDrafts({});
      if (filteredGroup.length >= 2 && !wasMerged) {
        onRowsChange(recalculateMachineGroupStdOutputs(rebuiltRows, targetRow.machineId, baseShiftMins));
      } else {
        onRowsChange(rebuiltRows);
      }
    },
    [isShiftLocked, cleanRows, rows, shiftWorkingMinutes, onRowsChange]
  );

  // Toggle between Merged DT and Separate DT for a split machine
  const handleToggleMergedDt = useCallback(
    (machineId: string, isTemp: boolean, makeMerged: boolean) => {
      if (isShiftLocked) return;
      const machineRuns = rows.filter(
        (r) =>
          r.machineId === machineId &&
          Boolean(r.isTempMachine || r.machineId?.startsWith("temp_")) === isTemp
      );
      if (machineRuns.length < 2) return;

      const baseShiftMins =
        shiftWorkingMinutes || Number(machineRuns[0]?.shiftWorkingMinutes) || 465;

      let nextGroup: MachineShiftRow[];
      if (!makeMerged) {
        // Merged DT -> Separate DT: preserve current allocated per-row values
        nextGroup = machineRuns.map((r) => ({
          ...r,
          isMergedDt: false,
        }));
      } else {
        // Separate DT -> Merged DT: sum current OT & 7 BDs and re-allocate
        const combined = extractCombinedSplitTotals(machineRuns);
        const flagged = machineRuns.map((r) => ({ ...r, isMergedDt: true }));
        nextGroup = allocateMergedSplitGroup(flagged, combined, baseShiftMins);
      }

      let replaced = false;
      const updatedRows: MachineShiftRow[] = [];
      for (const r of rows) {
        const rIsTemp = Boolean(r.isTempMachine || r.machineId?.startsWith("temp_"));
        if (r.machineId === machineId && rIsTemp === isTemp) {
          if (!replaced) {
            updatedRows.push(...nextGroup);
            replaced = true;
          }
        } else {
          updatedRows.push(r);
        }
      }

      setBdDrafts({});
      onRowsChange(updatedRows);
    },
    [isShiftLocked, rows, shiftWorkingMinutes, onRowsChange]
  );

  // Manual Std override inside a split machine (and 1-click Auto reset)
  const handleManualStdChange = useCallback(
    (rowIndex: number, rawVal: string, resetToAuto = false) => {
      if (isShiftLocked) return;
      const targetRow = cleanRows[rowIndex] || rows[rowIndex];
      if (!targetRow) return;

      const isTemp = Boolean(targetRow.isTempMachine || targetRow.machineId?.startsWith("temp_"));
      const machineRuns = rows.filter(
        (r) =>
          r.machineId === targetRow.machineId &&
          Boolean(r.isTempMachine || r.machineId?.startsWith("temp_")) === isTemp
      );
      const parsedStd = resetToAuto
        ? 0
        : rawVal === ""
        ? 0
        : Math.max(0, parseInt(rawVal, 10) || 0);

      if (isMergedSplitGroup(machineRuns)) {
        const baseShiftMins =
          shiftWorkingMinutes || Number(targetRow.shiftWorkingMinutes) || 465;
        const combined = extractCombinedSplitTotals(machineRuns);
        const flaggedGroup = machineRuns.map((r) => {
          const isMatch = targetRow.id
            ? r.id === targetRow.id
            : (r.runNo || 1) === (targetRow.runNo || 1);
          if (!isMatch) return r;
          return resetToAuto
            ? { ...r, isManualStd: false }
            : { ...r, stdOutput: parsedStd, isManualStd: true };
        });
        const allocatedGroup = allocateMergedSplitGroup(flaggedGroup, combined, baseShiftMins);

        let replaced = false;
        const nextRows: MachineShiftRow[] = [];
        for (const r of rows) {
          const rIsTemp = Boolean(r.isTempMachine || r.machineId?.startsWith("temp_"));
          if (r.machineId === targetRow.machineId && rIsTemp === isTemp) {
            if (!replaced) {
              nextRows.push(...allocatedGroup);
              replaced = true;
            }
          } else {
            nextRows.push(r);
          }
        }
        onRowsChange(nextRows);
      } else {
        updateRow(
          rowIndex,
          resetToAuto
            ? { isManualStd: false }
            : { stdOutput: parsedStd, isManualStd: true }
        );
      }
    },
    [isShiftLocked, cleanRows, rows, shiftWorkingMinutes, onRowsChange, updateRow]
  );

  // Remove an entire temporary machine (all runs for that machineId)
  const handleRemoveTempMachine = useCallback(
    (rowIndex: number) => {
      if (isShiftLocked) return;
      const targetRow = rows[rowIndex];
      if (!targetRow || (!targetRow.isTempMachine && !targetRow.machineId?.startsWith("temp_"))) return;

      const remainingRows = rows.filter((r) => r.machineId !== targetRow.machineId);
      // Renumber srNo sequentially per distinct machine
      let currentSrNo = 0;
      let lastSeenMachineId = "";
      const renumbered = remainingRows.map((r) => {
        if (r.machineId !== lastSeenMachineId) {
          lastSeenMachineId = r.machineId;
          currentSrNo++;
        }
        return {
          ...r,
          srNo: currentSrNo,
        };
      });

      onRowsChange(renumbered);
    },
    [isShiftLocked, rows, onRowsChange]
  );

  // Apply patches to many rows at once (avoids stale-closure overwrites from looping updateRow)
  const patchRows = (
    fn: (row: MachineShiftRow, idx: number) => Partial<MachineShiftRow> | null
  ) => {
    if (isShiftLocked) return;
    onRowsChange(
      rows.map((row, idx) => {
        const patch = fn(row, idx);
        return patch ? { ...row, ...patch } : row;
      })
    );
  };

  // Auto-populate stored Cycle Time for any row that has an Item configured but cycleTime is 0
  useEffect(() => {
    if (isShiftLocked || !cycleTimes || cycleTimes.length === 0 || rows.length === 0) return;

    let hasUpdates = false;
    const updated = rows.map((row) => {
      if (!row.itemId || row.cycleTime > 0) return row;
      const target = resolveMachineItemTarget(
        row.machineId,
        row.itemId,
        items,
        cycleTimes,
        row.operation || undefined,
        shiftWorkingMinutes,
        row.machineName
      );
      if (target.cycleTime > 0) {
        hasUpdates = true;
        return {
          ...row,
          operation: row.operation || target.operation,
          cycleTime: target.cycleTime,
          stdOutput: target.stdOutput || row.stdOutput,
        };
      }
      return row;
    });

    if (hasUpdates) {
      onRowsChange(updated);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isShiftLocked, cycleTimes, items, shiftWorkingMinutes]);

  // 1. When Item changes: auto-select default operation & fetch matching Cycle Time + Std Output
  const handleItemChange = useCallback(
    (index: number, itemId: string) => {
      if (isShiftLocked) return;
      const currentRow = rows[index];
      if (!itemId) {
        updateRow(index, {
          itemId: '',
          itemName: '',
          operation: '',
          cycleTime: 0,
          stdOutput: 0,
        });
        return;
      }

      const target = resolveMachineItemTarget(
        currentRow.machineId,
        itemId,
        items,
        cycleTimes,
        undefined, // Let helper pick the operation & cycle time for this machine + item
        shiftWorkingMinutes,
        currentRow.machineName
      );

      const isSplitMachine = rows.filter((r) => r.machineId === currentRow.machineId).length > 1;
      const otMins = Math.max(0, Number(currentRow.overtimeMinutes) || 0);
      const baseMins = shiftWorkingMinutes || currentRow.shiftWorkingMinutes || 465;
      const effectiveWorking = baseMins + otMins;
      const targetStd = isSplitMachine
        ? calculateSplitRowSuggestedStd(rows, currentRow.id, target.cycleTime, baseMins)
        : calculateDynamicStdOutput(target.cycleTime, effectiveWorking);

      updateRow(index, {
        itemId,
        itemName: target.itemName,
        operation: target.operation,
        cycleTime: target.cycleTime,
        stdOutput: targetStd,
        shiftWorkingMinutes: baseMins,
        totalWorkingMinutes: effectiveWorking,
      });
    },
    [isShiftLocked, rows, items, cycleTimes, shiftWorkingMinutes, updateRow]
  );

  // 2. When Operation changes: re-fetch Cycle Time for (Machine + Item + selected Operation)
  const handleOperationChange = useCallback(
    (index: number, operationName: string) => {
      if (isShiftLocked) return;
      const currentRow = rows[index];
      if (!currentRow.itemId) {
        updateRow(index, { operation: operationName });
        return;
      }

      const target = resolveMachineItemTarget(
        currentRow.machineId,
        currentRow.itemId,
        items,
        cycleTimes,
        operationName,
        shiftWorkingMinutes,
        currentRow.machineName
      );

      const isSplitMachine = rows.filter((r) => r.machineId === currentRow.machineId).length > 1;
      const otMins = Math.max(0, Number(currentRow.overtimeMinutes) || 0);
      const baseMins = shiftWorkingMinutes || currentRow.shiftWorkingMinutes || 465;
      const effectiveWorking = baseMins + otMins;
      const targetStd = isSplitMachine
        ? calculateSplitRowSuggestedStd(rows, currentRow.id, target.cycleTime, baseMins)
        : calculateDynamicStdOutput(target.cycleTime, effectiveWorking);

      updateRow(index, {
        operation: operationName,
        cycleTime: target.cycleTime,
        stdOutput: targetStd,
        shiftWorkingMinutes: baseMins,
        totalWorkingMinutes: effectiveWorking,
      });
    },
    [isShiftLocked, rows, items, cycleTimes, shiftWorkingMinutes, updateRow]
  );

  const handleFieldChange = <K extends keyof MachineShiftRow>(
    index: number,
    field: K,
    value: MachineShiftRow[K]
  ) => {
    updateRow(index, { [field]: value });
  };
  const handleItemSelect = handleItemChange;

  // Inline "+ Add" & Machine Edit states
  const [quickAddOperatorRowIdx, setQuickAddOperatorRowIdx] = useState<number | null>(null);
  const [newOperatorName, setNewOperatorName] = useState("");

  const [quickAddItemRowIdx, setQuickAddItemRowIdx] = useState<number | null>(null);
  const [newItemName, setNewItemName] = useState("");
  const [newItemCode, setNewItemCode] = useState("");
  const [newItemOperation, setNewItemOperation] = useState("");

  const [quickAddOpRowIdx, setQuickAddOpRowIdx] = useState<number | null>(null);
  const [newOperationName, setNewOperationName] = useState("");

  const [showAddMachineBar, setShowAddMachineBar] = useState(false);
  const [newMachineName, setNewMachineName] = useState("");
  const [newMachineCode, setNewMachineCode] = useState("");
  const [newMachineType, setNewMachineType] = useState("CNC");

  const [showAddTempMachineBar, setShowAddTempMachineBar] = useState(false);
  const [tempMachineName, setTempMachineName] = useState("");
  const [tempMachineCode, setTempMachineCode] = useState("");

  const [editingMachineId, setEditingMachineId] = useState<string | null>(null);
  const [editMachineName, setEditMachineName] = useState("");
  const [editMachineCode, setEditMachineCode] = useState("");
  const [editMachineType, setEditMachineType] = useState("CNC");

  const [isInlineSaving, setIsInlineSaving] = useState(false);
  const [quickAddError, setQuickAddError] = useState<string | null>(null);

  // 1. Create Operator inline & assign to row
  const handleQuickCreateOperator = async (rowIndex: number) => {
    if (!newOperatorName.trim()) return;
    setIsInlineSaving(true);
    setQuickAddError(null);
    try {
      await runWithFeedback(
        async () => {
          const res = await addOperatorMaster(newOperatorName);
          await onRefreshMasterData();
          const updated = [...rows];
          updated[rowIndex] = { ...updated[rowIndex], operatorName: res.operator.name };
          onRowsChange(updated);
          setNewOperatorName("");
          setQuickAddOperatorRowIdx(null);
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
      console.error("Failed to create operator inline:", err);
      setQuickAddError(err instanceof Error ? err.message : "Error creating operator");
    } finally {
      setIsInlineSaving(false);
    }
  };

  // 2. Create Item + Operation inline & assign to row
  const handleQuickCreateItem = async (rowIndex: number) => {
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
          await onRefreshMasterData();
          const updated = [...rows];
          const targetRow = updated[rowIndex];
          const ct = Number(targetRow.cycleTime) || 0;
          const shiftMins =
            Number(targetRow.shiftWorkingMinutes ?? targetRow.totalWorkingMinutes) ||
            shiftWorkingMinutes ||
            465;

          updated[rowIndex] = {
            ...targetRow,
            itemId: res.item.id,
            itemName: res.item.itemName,
            operation: res.item.operation,
            stdOutput: ct > 0 ? Math.floor(shiftMins / ct) : targetRow.stdOutput,
          };
          onRowsChange(updated);
          setNewItemName("");
          setNewItemCode("");
          setNewItemOperation("");
          setQuickAddItemRowIdx(null);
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
      console.error("Failed to create item inline:", err);
      setQuickAddError(err instanceof Error ? err.message : "Error creating item");
    } finally {
      setIsInlineSaving(false);
    }
  };

  // 2B. Create/Add Operation inline & assign to row
  const handleQuickCreateOperation = async (rowIndex: number) => {
    const opName = newOperationName.trim();
    if (!opName) return;
    const currentRow = rows[rowIndex];
    if (!currentRow?.itemId) {
      alert("Please select an item first before adding an operation.");
      return;
    }

    setIsInlineSaving(true);
    setQuickAddError(null);
    try {
      await runWithFeedback(
        async () => {
          const currentItem = items.find((i) => i.id === currentRow.itemId);
          if (currentItem) {
            const cleanOp = normalizeOperationLabel(opName);
            const cleanCode = (currentItem.itemCode || "").trim().toLowerCase();
            const cleanName = (currentItem.itemName || "").trim().toLowerCase();
            const siblingOps = items.filter((it) => {
              const sameCode = cleanCode && (it.itemCode || "").trim().toLowerCase() === cleanCode;
              const sameName = cleanName && (it.itemName || "").trim().toLowerCase() === cleanName;
              return it.id === currentItem.id || sameCode || sameName;
            });
            const alreadyExists = siblingOps.some(
              (it) => normalizeOperationLabel(it.operation).toLowerCase() === cleanOp.toLowerCase()
            );
            if (!alreadyExists) {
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
          }

          if (
            currentRow.machineId &&
            !currentRow.machineId.startsWith("temp_") &&
            !currentRow.isTempMachine &&
            currentRow.itemId &&
            (currentRow.cycleTime || 0) > 0
          ) {
            await upsertMachineItemCycleTime({
              machineId: currentRow.machineId,
              itemId: currentRow.itemId,
              operation: opName,
              cycleTime: currentRow.cycleTime || 0,
              stdOutput: currentRow.stdOutput || 0,
            });
          }

          await onRefreshMasterData();
          handleOperationChange(rowIndex, opName);
          setQuickAddOpRowIdx(null);
          setNewOperationName("");
        },
        {
          loadingMessage: "Adding operation...",
          successTitle: "Operation Added",
          successDetail: `"${opName}" saved`,
          errorTitle: "Failed to Add Operation",
        }
      );
    } catch (err) {
      console.error("Failed to add operation inline:", err);
      setQuickAddError(err instanceof Error ? err.message : "Error adding operation");
    } finally {
      setIsInlineSaving(false);
    }
  };

  // 3. Add New Machine to current line & append row immediately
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
            productionLine: currentLine,
            sortOrder: rows.length + 1,
          });
          await onRefreshMasterData();

          const activeShiftObj = masterData.shifts?.find(
            (s) => s.displayName === currentShift || s.shiftCode === currentShift
          );
          const shiftWorkingMinutesVal = activeShiftObj?.shiftWorkingMinutes ?? 465;
          const lineObj = masterData.lines?.find(
            (l) => l.name === currentLine || l.id === currentLine
          );
          const totalWorkingMinutes = lineObj?.dailyWorkingMinutes ?? 1305;

          const newRow: MachineShiftRow = {
            id: `${currentDate}_${currentShift}_${currentLine}_${res.machine.id}`,
            date: currentDate,
            shift: currentShift,
            productionLine: currentLine,
            line: currentLine,
            srNo: rows.length + 1,
            machineId: res.machine.id,
            machineCode: res.machine.code,
            machineName: res.machine.name,
            operatorName: "",
            itemId: "",
            itemName: "",
            operation: "",
            cycleTime: 0,
            stdOutput: 0,
            actualOutput: 0,
            rework: 0,
            breakdown: { noDisc: 0, change: 0, toolFixing: 0, power: 0, operator: 0, machineBreakdown: 0, fixProgSettings: 0, rework: 0, miscellaneous: 0 },
            remarks: "",
            shiftWorkingMinutes: shiftWorkingMinutesVal,
            totalWorkingMinutes,
          };

          const normNew = newMachineName.trim().toLowerCase();
          const alreadyExists = rows.some(
            (r) =>
              r.machineId === res.machine.id ||
              (r.machineName && r.machineName.trim().toLowerCase() === normNew)
          );

          if (!alreadyExists) {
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
          successDetail: `"${newMachineName.trim()}" added to ${currentLine}`,
          errorTitle: "Failed to Add Machine",
        }
      );
    } catch (err) {
      console.error("Failed to create machine inline:", err);
    } finally {
      setIsInlineSaving(false);
    }
  };

  // 4. Inline Rename / Edit Machine
  const handleSaveMachineEdit = async (machineId: string) => {
    if (!editMachineName.trim() || !editMachineCode.trim()) return;
    setIsInlineSaving(true);
    try {
      await runWithFeedback(
        async () => {
          const res = await upsertMachineMaster({
            id: machineId,
            name: editMachineName,
            code: editMachineCode,
            machineType: editMachineType,
            productionLine: currentLine,
          });
          await onRefreshMasterData();

          const updated = rows.map((r) =>
            r.machineId === machineId
              ? { ...r, machineName: res.machine.name, machineCode: res.machine.code }
              : r
          );
          onRowsChange(updated);
          setEditingMachineId(null);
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
      console.error("Failed to edit machine inline:", err);
    } finally {
      setIsInlineSaving(false);
    }
  };

  // 5. Add Temporary Machine for this shift (not saved to Master Data)
  const handleAddTempMachine = useCallback(() => {
    if (isShiftLocked) return;
    if (!ensureSupervisorForAction('add a temporary machine')) return;
    const trimmedName = tempMachineName.trim();
    if (!trimmedName) {
      alert("Please enter a Temporary Machine Name");
      return;
    }

    const lineSlug = currentLine.toLowerCase().replace(/[^a-z0-9]+/g, "_");
    const tempId = `temp_${lineSlug}_${Date.now()}`;
    const maxSrNo = rows.reduce((max, r) => Math.max(max, Number(r.srNo) || 0), 0);
    const rowShiftMins =
      shiftWorkingMinutes ||
      rows[0]?.shiftWorkingMinutes ||
      rows[0]?.totalWorkingMinutes ||
      1305;

    const newRow: MachineShiftRow = {
      id: `${currentDate}_${currentShift}_${currentLine}_${tempId}`,
      date: currentDate,
      shift: currentShift,
      line: currentLine,
      productionLine: currentLine,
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

    const normTemp = tempMachineName.trim().toLowerCase();
    const alreadyExists = rows.some(
      (r) =>
        r.machineId === tempId ||
        (r.machineName && r.machineName.trim().toLowerCase() === normTemp)
    );

    if (!alreadyExists) {
      onRowsChange([...rows, newRow]);
    }
    setTempMachineName("");
    setTempMachineCode("");
    setShowAddTempMachineBar(false);
  }, [
    isShiftLocked,
    tempMachineName,
    tempMachineCode,
    currentLine,
    currentDate,
    currentShift,
    rows,
    shiftWorkingMinutes,
    onRowsChange,
    ensureSupervisorForAction,
  ]);

  // 6. Cycle Time Change Handler (Live stdOutput Recalculation)
  const handleCycleTimeChange = (rowIndex: number, rawVal: string) => {
    if (isShiftLocked) return;
    if (!ensureSupervisorForAction('enter daily shift details')) return;
    const newCt = Math.max(0, Number(rawVal) || 0);
    const row = rows[rowIndex];
    if (!row) return;
    const baseMins =
      shiftWorkingMinutes ||
      Number(row.shiftWorkingMinutes) ||
      Math.max(0, (Number(row.totalWorkingMinutes) || 465) - (Number(row.overtimeMinutes) || 0)) ||
      465;

    const isTemp = Boolean(row.isTempMachine || row.machineId?.startsWith("temp_"));
    const machRuns = rows.filter(
      (r) =>
        r.machineId === row.machineId &&
        Boolean(r.isTempMachine || r.machineId?.startsWith("temp_")) === isTemp
    );
    if (machRuns.length > 1) {
      if (isMergedSplitGroup(machRuns)) {
        const updated = rows.map((r, i) => (i === rowIndex ? { ...r, cycleTime: newCt } : r));
        const recomputed = recalculateMachineGroupStdOutputs(updated, row.machineId, baseMins);
        onRowsChange(recomputed);
      } else {
        const suggestedStd = calculateSplitRowSuggestedStd(rows, row.id, newCt, baseMins);
        const updated = rows.map((r, i) =>
          i === rowIndex ? { ...r, cycleTime: newCt, stdOutput: suggestedStd } : r
        );
        onRowsChange(updated);
      }
    } else {
      const updated = rows.map((r, i) => (i === rowIndex ? { ...r, cycleTime: newCt } : r));
      const recomputed = recalculateMachineGroupStdOutputs(updated, row.machineId, baseMins);
      onRowsChange(recomputed);
    }
  };

  // 6B. Machine Overtime Change Handler (baseShiftMinutes + overtimeMinutes -> Live Std Output & Time Balance)
  const handleOvertimeChange = (rowIndex: number, rawVal: string) => {
    if (isShiftLocked) return;
    if (!ensureSupervisorForAction('enter overtime minutes')) return;
    const targetRow = cleanRows[rowIndex] || rows[rowIndex];
    if (!targetRow) return;

    const newOt = round2(Math.max(0, Number(rawVal) || 0));
    const isTemp = Boolean(targetRow.isTempMachine || targetRow.machineId?.startsWith("temp_"));
    const machineRuns = rows.filter(
      (r) =>
        r.machineId === targetRow.machineId &&
        Boolean(r.isTempMachine || r.machineId?.startsWith("temp_")) === isTemp
    );
    const baseMins =
      shiftWorkingMinutes ||
      Number(targetRow.shiftWorkingMinutes) ||
      Math.max(0, (Number(targetRow.totalWorkingMinutes) || 465) - (Number(targetRow.overtimeMinutes) || 0)) ||
      465;

    if (isMergedSplitGroup(machineRuns)) {
      const combined = extractCombinedSplitTotals(machineRuns);
      const allocatedGroup = allocateMergedSplitGroup(
        machineRuns,
        { ...combined, overtimeMinutes: newOt },
        baseMins
      );
      let replaced = false;
      const nextRows: MachineShiftRow[] = [];
      for (const r of rows) {
        const rIsTemp = Boolean(r.isTempMachine || r.machineId?.startsWith("temp_"));
        if (r.machineId === targetRow.machineId && rIsTemp === isTemp) {
          if (!replaced) {
            nextRows.push(...allocatedGroup);
            replaced = true;
          }
        } else {
          nextRows.push(r);
        }
      }
      onRowsChange(nextRows);
      return;
    }

    const matchIdx = rows.findIndex(
      (r) =>
        (targetRow.id && r.id === targetRow.id) ||
        (r.machineId === targetRow.machineId && (r.runNo || 1) === (targetRow.runNo || 1))
    );
    const idx = matchIdx >= 0 ? matchIdx : rowIndex;
    const row = rows[idx];
    if (!row) return;

    const updated = rows.map((r, i) =>
      i === idx
        ? {
            ...r,
            overtimeMinutes: newOt,
            shiftWorkingMinutes: baseMins,
            totalWorkingMinutes: baseMins + newOt,
          }
        : r
    );
    const recomputed = recalculateMachineGroupStdOutputs(updated, row.machineId, baseMins);
    onRowsChange(recomputed);
  };

  // Handle Breakdown Sub-column update (supports Merged-DT split allocation cleanly)
  const handleBreakdownChange = useCallback(
    (index: number, field: BreakdownKey, val: number) => {
      if (isShiftLocked) return;
      if (!ensureSupervisorForAction('enter breakdown minutes')) return;
      const targetRow = cleanRows[index] || rows[index];
      if (!targetRow) return;
      const safeVal = isNaN(val) ? 0 : round2(Math.max(0, val));

      const isTemp = Boolean(targetRow.isTempMachine || targetRow.machineId?.startsWith("temp_"));
      const machineRuns = rows.filter(
        (r) =>
          r.machineId === targetRow.machineId &&
          Boolean(r.isTempMachine || r.machineId?.startsWith("temp_")) === isTemp
      );
      const isMerged = isMergedSplitGroup(machineRuns);

      if (safeVal > 0) {
        const trackKey = getRowBdTrackKey(targetRow, isMerged);
        const bufKey = BD_UI_TO_BUFFER_KEY[field];
        setLastEditedBdByKey((prev) =>
          prev[trackKey] === bufKey ? prev : { ...prev, [trackKey]: bufKey }
        );
      }

      if (isMerged) {
        const baseMins =
          shiftWorkingMinutes || Number(targetRow.shiftWorkingMinutes) || 465;
        const combined = extractCombinedSplitTotals(machineRuns);
        const allocatedGroup = allocateMergedSplitGroup(
          machineRuns,
          { ...combined, [field]: safeVal },
          baseMins
        );
        let replaced = false;
        const nextRows: MachineShiftRow[] = [];
        for (const r of rows) {
          const rIsTemp = Boolean(r.isTempMachine || r.machineId?.startsWith("temp_"));
          if (r.machineId === targetRow.machineId && rIsTemp === isTemp) {
            if (!replaced) {
              nextRows.push(...allocatedGroup);
              replaced = true;
            }
          } else {
            nextRows.push(r);
          }
        }
        onRowsChange(nextRows);
        return;
      }

      const current = targetRow.breakdown || {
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
      updateRow(index, {
        breakdown: {
          ...current,
          [field]: safeVal,
        },
      });
    },
    [isShiftLocked, ensureSupervisorForAction, cleanRows, rows, shiftWorkingMinutes, onRowsChange, updateRow]
  );

  // Quick-adjust the currently focused BD cell (+5, +10, +15, +30, +60, -5, Clear)
  const handleQuickAdjustBd = (deltaOrExact: number, mode: 'add' | 'set' = 'add') => {
    if (isShiftLocked) return;
    if (!ensureSupervisorForAction('enter breakdown minutes')) return;
    const active = activeBdCell || { rowIndex: 0, field: 'noDisc' };
    const targetRow = cleanRows[active.rowIndex] || rows[active.rowIndex] || rows[0];
    if (!targetRow) return;

    const isTemp = Boolean(targetRow.isTempMachine || targetRow.machineId?.startsWith("temp_"));
    const machineRuns = rows.filter(
      (r) =>
        r.machineId === targetRow.machineId &&
        Boolean(r.isTempMachine || r.machineId?.startsWith("temp_")) === isTemp
    );
    const currentVal = isMergedSplitGroup(machineRuns)
      ? extractCombinedSplitTotals(machineRuns)[active.field]
      : Number(targetRow.breakdown?.[active.field] ?? 0);

    setBdDrafts({});
    const nextVal =
      mode === 'set'
        ? Number(Math.max(0, deltaOrExact).toFixed(2))
        : Number(Math.max(0, currentVal + deltaOrExact).toFixed(2));

    handleBreakdownChange(active.rowIndex, active.field, nextVal);
  };

  // Auto-balance unaccounted minutes into the active BD column (or noDisc if none focused on that row)
  const handleFillUnaccountedBd = (rowIndex: number, preferredField?: BreakdownKey) => {
    if (isShiftLocked) return;
    if (!ensureSupervisorForAction('enter breakdown minutes')) return;
    const row = cleanRows[rowIndex] || rows[rowIndex];
    if (!row) return;

    const rowShiftMins = shiftWorkingMinutes || row.shiftWorkingMinutes || row.totalWorkingMinutes;
    const balance = calculateMachineGroupTimeBalance(cleanRows, row.machineId, rowShiftMins);
    if (balance.unaccountedMinutes <= 0) return;

    const targetField: BreakdownKey =
      preferredField ??
      (activeBdCell?.rowIndex === rowIndex ? activeBdCell.field : 'noDisc');

    const isTemp = Boolean(row.isTempMachine || row.machineId?.startsWith("temp_"));
    const machineRuns = rows.filter(
      (r) =>
        r.machineId === row.machineId &&
        Boolean(r.isTempMachine || r.machineId?.startsWith("temp_")) === isTemp
    );
    const currentVal = isMergedSplitGroup(machineRuns)
      ? extractCombinedSplitTotals(machineRuns)[targetField]
      : Number(row.breakdown?.[targetField] ?? 0);

    setBdDrafts({});
    const nextVal = Number((currentVal + balance.unaccountedMinutes).toFixed(2));
    handleBreakdownChange(rowIndex, targetField, nextVal);
    setActiveBdCell({ rowIndex, field: targetField });
  };

  // Apply bulk breakdown minutes across all machines on the line (e.g., Power Cut)
  const handleApplyBulkLineBd = () => {
    if (isShiftLocked) return;
    if (!ensureSupervisorForAction('apply line-wide breakdown')) return;
    const minsToAdd = parseFloat(bulkBdMinutes);
    if (isNaN(minsToAdd) || minsToAdd <= 0) return;

    setBdDrafts({});
    const seenMergedKeys = new Set<string>();
    const updated: MachineShiftRow[] = [];
    const recordedTrackKeys: Record<string, BdFieldKey> = {};
    const bulkBufKey = BD_UI_TO_BUFFER_KEY[bulkBdField];

    for (const row of rows) {
      const isTemp = Boolean(row.isTempMachine || row.machineId?.startsWith("temp_"));
      const gKey = `${row.machineId}::${isTemp}`;
      const machineRuns = rows.filter(
        (r) =>
          r.machineId === row.machineId &&
          Boolean(r.isTempMachine || r.machineId?.startsWith("temp_")) === isTemp
      );

      if (isMergedSplitGroup(machineRuns)) {
        if (seenMergedKeys.has(gKey)) continue;
        seenMergedKeys.add(gKey);
        recordedTrackKeys[getRowBdTrackKey(row, true)] = bulkBufKey;
        const baseMins = shiftWorkingMinutes || Number(row.shiftWorkingMinutes) || 465;
        const combined = extractCombinedSplitTotals(machineRuns);
        const allocated = allocateMergedSplitGroup(
          machineRuns,
          { ...combined, [bulkBdField]: round2(combined[bulkBdField] + minsToAdd) },
          baseMins
        );
        updated.push(...allocated);
      } else {
        recordedTrackKeys[getRowBdTrackKey(row, false)] = bulkBufKey;
        const currentBd = row.breakdown || {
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
        const prevVal = Number(currentBd[bulkBdField] || 0);
        updated.push({
          ...row,
          breakdown: {
            ...currentBd,
            [bulkBdField]: Number((prevVal + minsToAdd).toFixed(2)),
          },
        });
      }
    }
    setLastEditedBdByKey((prev) => ({ ...prev, ...recordedTrackKeys }));
    onRowsChange(updated);
    setBulkBdMinutes('');
  };

  // Apply bulk line overtime (+30m/+60m/+90m/+120m or Clear) to active machines (or all primary runs if none active)
  const handleApplyBulkLineOt = (minsOrClear: number | 'clear') => {
    if (isShiftLocked) return;
    if (!ensureSupervisorForAction('apply overtime minutes')) return;
    const hasActive = activeMachineIds.size > 0;
    const seenMach = new Set<string>();
    const touchedIds = new Set<string>();

    let updated = rows.map((row) => {
      const baseMins =
        shiftWorkingMinutes ||
        Number(row.shiftWorkingMinutes) ||
        Math.max(0, (Number(row.totalWorkingMinutes) || 465) - (Number(row.overtimeMinutes) || 0)) ||
        465;

      if (minsOrClear === 'clear') {
        touchedIds.add(row.machineId);
        return {
          ...row,
          overtimeMinutes: 0,
          shiftWorkingMinutes: baseMins,
          totalWorkingMinutes: baseMins,
        };
      }

      const isTargetMachine = !hasActive || activeMachineIds.has(row.machineId);
      const isPrimaryRunForMachine = !seenMach.has(row.machineId);
      if (row.machineId) seenMach.add(row.machineId);

      if (!isTargetMachine || !isPrimaryRunForMachine) {
        return row;
      }

      touchedIds.add(row.machineId);
      const nextOt = Math.round(Math.max(0, (Number(row.overtimeMinutes) || 0) + minsOrClear));
      return {
        ...row,
        overtimeMinutes: nextOt,
        shiftWorkingMinutes: baseMins,
        totalWorkingMinutes: baseMins + nextOt,
      };
    });

    touchedIds.forEach((mId) => {
      const mRow = updated.find((r) => r.machineId === mId);
      const baseMins = shiftWorkingMinutes || Number(mRow?.shiftWorkingMinutes) || 465;
      updated = recalculateMachineGroupStdOutputs(updated, mId, baseMins);
    });

    onRowsChange(updated);
  };

  // Excel-style Arrow Key & Enter navigation across numeric cells
  const handleGridKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement>,
    rowIndex: number,
    colKey: string
  ) => {
    if (
      !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter'].includes(e.key)
    ) {
      return;
    }

    let nextRow = rowIndex;
    let nextCol = colKey;

    if (e.key === 'ArrowUp') {
      nextRow = rowIndex - 1;
    } else if (e.key === 'ArrowDown' || e.key === 'Enter') {
      nextRow = rowIndex + 1;
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const colIdx = NAV_COLS.indexOf(colKey as (typeof NAV_COLS)[number]);
      if (colIdx !== -1) {
        const targetIdx = e.key === 'ArrowLeft' ? colIdx - 1 : colIdx + 1;
        if (targetIdx >= 0 && targetIdx < NAV_COLS.length) {
          nextCol = NAV_COLS[targetIdx];
        } else {
          return;
        }
      }
    }

    const isMergedCol =
      nextCol === 'overtimeMinutes' ||
      (BD_KEYS as readonly string[]).includes(nextCol);

    if (isMergedCol) {
      if (e.key === 'ArrowDown' || e.key === 'Enter') {
        const currMeta = splitGroupMeta[rowIndex];
        if (currMeta?.isMergedGroup) {
          nextRow = currMeta.splitStartIndex + currMeta.splits.length;
        }
      } else if (e.key === 'ArrowUp') {
        const targetMeta = splitGroupMeta[nextRow];
        if (targetMeta?.isMergedGroup) {
          nextRow = targetMeta.splitStartIndex;
        }
      } else {
        const targetMeta = splitGroupMeta[nextRow];
        if (targetMeta?.isMergedGroup) {
          nextRow = targetMeta.splitStartIndex;
        }
      }
    }

    const targetInput = document.querySelector<HTMLInputElement>(
      `input[data-grid-cell="${nextRow}-${nextCol}"]`
    );
    if (targetInput) {
      e.preventDefault();
      targetInput.focus();
      targetInput.select();
    }
  };

  // Reset current shift sheet to blank rows
  const handleClearSheet = () => {
    if (isShiftLocked) return;
    if (!ensureSupervisorForAction('clear shift sheet rows')) return;
    if (window.confirm('Clear all inputs on this shift sheet?')) {
      setBdDrafts({});
      patchRows(() => ({
        operatorName: '',
        itemId: '',
        itemName: '',
        operation: '',
        cycleTime: 0,
        shiftWorkingMinutes: shiftWorkingMinutes,
        totalWorkingMinutes: shiftWorkingMinutes,
        overtimeMinutes: 0,
        isMergedDt: false,
        isManualStd: false,
        stdOutput: 0,
        actualOutput: 0,
        rework: 0,
        breakdown: { noDisc: 0, change: 0, toolFixing: 0, power: 0, operator: 0, machineBreakdown: 0, fixProgSettings: 0, rework: 0, miscellaneous: 0 },
        remarks: '',
      }));
    }
  };

  const handleSaveWithValidation = () => {
    if (isShiftLocked) {
      alert(shiftLock?.reason || 'Shift is locked. Data is read-only.');
      return;
    }
    if (!ensureSupervisorForAction('save daily shift details')) return;

    // Step A: Normalize working minutes cleanly and apply ±2m buffer to touched machine groups
    const normalizedPreBuffer = cleanRows.map((r) => {
      const otMins = round2(Math.max(0, Number(r.overtimeMinutes) || 0));
      const baseMins =
        shiftWorkingMinutes ||
        Number(r.shiftWorkingMinutes) ||
        Math.max(0, (Number(r.totalWorkingMinutes) || 1305) - otMins) ||
        1305;
      return {
        ...r,
        date: currentDate || r.date,
        shift: currentShift || r.shift,
        line: currentLine || r.line,
        overtimeMinutes: otMins,
        shiftWorkingMinutes: baseMins,
        totalWorkingMinutes: r.isMergedDt
          ? round2(Math.max(0, Number(r.totalWorkingMinutes) || 0))
          : round2(baseMins + otMins),
      };
    });

    const uniqueMachineIds = Array.from(new Set(normalizedPreBuffer.map((r) => r.machineId)));
    const adjustedByMachineId = new Map<string, MachineShiftRow[]>();
    let autoBalancedCount = 0;

    for (const mId of uniqueMachineIds) {
      const mRows = normalizedPreBuffer.filter((r) => r.machineId === mId);
      const isTouched = mRows.some(
        (r) =>
          !!r.itemId ||
          !!r.operatorName ||
          (r.actualOutput || 0) > 0 ||
          (r.overtimeMinutes || 0) > 0 ||
          calculateTotalBreakdown(r.breakdown) > 0 ||
          (r.cycleTime || 0) > 0
      );
      if (!isTouched) {
        adjustedByMachineId.set(mId, mRows);
        continue;
      }

      const rowShiftMins = shiftWorkingMinutes || mRows[0]?.shiftWorkingMinutes || mRows[0]?.totalWorkingMinutes || 1305;
      const bufOutcome = resolveMachineGroupTwoMinuteBuffer(
        mRows,
        rowShiftMins,
        lastEditedBdByKey
      );
      if (bufOutcome.applied) {
        autoBalancedCount += bufOutcome.adjustedCount;
        adjustedByMachineId.set(mId, bufOutcome.rows);
      } else {
        adjustedByMachineId.set(mId, mRows);
      }
    }

    const seenOrderMachines = new Set<string>();
    const bufferedRows: MachineShiftRow[] = [];
    for (const r of normalizedPreBuffer) {
      if (seenOrderMachines.has(r.machineId)) continue;
      seenOrderMachines.add(r.machineId);
      bufferedRows.push(...(adjustedByMachineId.get(r.machineId) || [r]));
    }

    if (autoBalancedCount > 0) {
      setBdDrafts({});
      onRowsChange(bufferedRows);
    }

    // Group rows by machineId to validate each machine group after applying buffer
    const unbalancedGroups: { machineId: string; machineName: string; balance: MachineGroupTimeBalance; firstRow: MachineShiftRow }[] = [];

    for (const mId of uniqueMachineIds) {
      const mRows = bufferedRows.filter((r) => r.machineId === mId);
      const isTouched = mRows.some(
        (r) =>
          !!r.itemId ||
          !!r.operatorName ||
          (r.actualOutput || 0) > 0 ||
          (r.overtimeMinutes || 0) > 0 ||
          calculateTotalBreakdown(r.breakdown) > 0 ||
          (r.cycleTime || 0) > 0
      );
      if (!isTouched) continue;

      const rowShiftMins = shiftWorkingMinutes || mRows[0]?.shiftWorkingMinutes || mRows[0]?.totalWorkingMinutes || 1305;
      const bal = calculateMachineGroupTimeBalance(bufferedRows, mId, rowShiftMins);
      if (!bal.isBalanced) {
        unbalancedGroups.push({
          machineId: mId,
          machineName: mRows[0]?.machineName || "Machine",
          balance: bal,
          firstRow: mRows[0],
        });
      }
    }

    if (unbalancedGroups.length > 0) {
      const firstBad = unbalancedGroups[0];
      const bal = firstBad.balance;
      let details = '';
      if (bal.missingCycleTime) {
        details =
          `• ERROR: Actual output was entered on a run, but Cycle Time is 0!\n` +
          `• Productive time cannot be verified. Please select an Item with a cycle time or enter cycle time.`;
      } else if (bal.isProductionExceeded) {
        details =
          `• ERROR: Combined actual output time (${bal.productionMinutes}m) across ${bal.runCount} run(s) exceeds shift duration (${bal.shiftMinutes} mins)!\n` +
          `• Productive time alone is greater than shift timing. Please reduce Actual Output or verify cycle time.`;
      } else if (bal.isOver) {
        details =
          `• ERROR: Combined productive time (${bal.productionMinutes}m) + breakdown (${bal.loggedBreakdownMinutes}m) = ${bal.totalAccountedMinutes} mins, which exceeds shift duration (${bal.shiftMinutes} mins) by ${Math.abs(bal.unaccountedMinutes)} mins!\n` +
          `• Combined time across all split runs on this machine must NOT exceed shift duration—it must be exactly equal.`;
      } else {
        details =
          `• Combined Output Time: ${bal.productionMinutes} mins\n` +
          `• Required Breakdown / Downtime: ${bal.requiredBreakdownMinutes} mins\n` +
          `• Currently Logged Breakdown: ${bal.loggedBreakdownMinutes} mins\n\n` +
          `• Please fill the remaining ${bal.unaccountedMinutes} mins in Breakdown columns so combined machine time equals ${bal.shiftMinutes} mins.`;
      }

      alert(
        `Shift Time Mismatch on ${firstBad.machineName} (${bal.runCount > 1 ? `${bal.runCount} split runs` : `Row #${firstBad.firstRow.srNo}`}):\n\n` +
          `• Shift Duration (from DB): ${bal.shiftMinutes} mins\n` +
          details
      );
      return;
    }

    const finishedTotalsToSave: ShiftItemProductionRow[] = displayedFinishedItems
      .filter((it) => (Number(it.totalProduction) || 0) > 0 || (it.remarks || "").trim().length > 0)
      .map((it) => ({
        date: currentDate,
        shift: currentShift,
        line: currentLine,
        itemKey: it.itemKey,
        itemId: it.itemId || null,
        itemCode: it.itemCode,
        itemName: it.itemName,
        totalProduction: it.totalProduction,
        remarks: it.remarks,
      }));

    onSaveShift(bufferedRows, finishedTotalsToSave, autoBalancedCount);
  };

  // Split group metadata for contiguous merged DT rowSpan rendering
  const splitGroupMeta = useMemo(() => {
    const meta = new Array<{
      splits: MachineShiftRow[];
      splitIndex: number;
      splitStartIndex: number;
      isSplitMachine: boolean;
      isMergedGroup: boolean;
      combinedTotals: ReturnType<typeof extractCombinedSplitTotals>;
    }>(cleanRows.length);

    let i = 0;
    while (i < cleanRows.length) {
      const r = cleanRows[i];
      const key = `${r.machineId || r.machineName}::${Boolean(r.isTempMachine || r.machineId?.startsWith("temp_"))}`;
      let j = i + 1;
      while (j < cleanRows.length) {
        const next = cleanRows[j];
        const nextKey = `${next.machineId || next.machineName}::${Boolean(next.isTempMachine || next.machineId?.startsWith("temp_"))}`;
        if (nextKey !== key) break;
        j++;
      }
      const splits = cleanRows.slice(i, j);
      const isSplitMachine = splits.length >= 2;
      const isMergedGroup = isMergedSplitGroup(splits);
      const combinedTotals = extractCombinedSplitTotals(splits);

      for (let k = 0; k < splits.length; k++) {
        meta[i + k] = {
          splits,
          splitIndex: k,
          splitStartIndex: i,
          isSplitMachine,
          isMergedGroup,
          combinedTotals,
        };
      }
      i = j;
    }
    return meta;
  }, [cleanRows]);

  // Calculations for summary footer row
  const totalOtMinutes = round2(cleanRows.reduce((acc, r) => acc + Math.max(0, Number(r.overtimeMinutes) || 0), 0));
  const otMachineCount = new Set(
    cleanRows.filter((r) => (Number(r.overtimeMinutes) || 0) > 0).map((r) => r.machineId)
  ).size;
  const totalStd = cleanRows.reduce((acc, r) => acc + (Number(r.stdOutput) || 0), 0);
  const totalAct = cleanRows.reduce((acc, r) => acc + (Number(r.actualOutput) || 0), 0);
  const totalNoDisc = Number(cleanRows.reduce((acc, r) => acc + (Number(r.breakdown?.noDisc) || 0), 0).toFixed(2));
  const totalChange = Number(cleanRows.reduce((acc, r) => acc + (Number(r.breakdown?.change) || 0), 0).toFixed(2));
  const totalToolFixing = Number(cleanRows.reduce((acc, r) => acc + (Number(r.breakdown?.toolFixing) || 0), 0).toFixed(2));
  const totalPower = Number(cleanRows.reduce((acc, r) => acc + (Number(r.breakdown?.power) || 0), 0).toFixed(2));
  const totalOperator = Number(cleanRows.reduce((acc, r) => acc + (Number(r.breakdown?.operator) || 0), 0).toFixed(2));
  const totalMachineBd = Number(cleanRows.reduce((acc, r) => acc + (Number(r.breakdown?.machineBreakdown) || 0), 0).toFixed(2));
  const totalFixProg = Number(cleanRows.reduce((acc, r) => acc + (Number(r.breakdown?.fixProgSettings) || 0), 0).toFixed(2));
  const totalReworkBd = Number(cleanRows.reduce((acc, r) => acc + (Number(r.breakdown?.rework) || 0), 0).toFixed(2));
  const totalMisc = Number(cleanRows.reduce((acc, r) => acc + (Number(r.breakdown?.miscellaneous) || 0), 0).toFixed(2));
  const grandBreakdown = Number(
    (totalNoDisc + totalChange + totalToolFixing + totalPower + totalOperator + totalMachineBd + totalFixProg + totalReworkBd + totalMisc).toFixed(2)
  );
  const overallEfficiency = totalStd > 0 ? Math.round((totalAct / totalStd) * 100) : 0;
  const activeMachineCount = useMemo(() => {
    return new Set(
      cleanRows
        .filter((r) => (Number(r.stdOutput) || 0) > 0 || (Number(r.actualOutput) || 0) > 0)
        .map((r) => r.machineId)
    ).size;
  }, [cleanRows]);

  // Machine group time balances & ±2m buffer previews
  const machineBalances = useMemo(() => {
    const map = new Map<string, MachineGroupTimeBalance>();
    const mIds = new Set(cleanRows.map((r) => r.machineId));
    mIds.forEach((mId) => {
      const bal = calculateMachineGroupTimeBalance(cleanRows, mId, shiftWorkingMinutes);
      map.set(mId, bal);
    });
    return map;
  }, [cleanRows, shiftWorkingMinutes]);

  const machineBufferOutcomes = useMemo(() => {
    const map = new Map<string, MachineGroupBufferOutcome>();
    const mIds = new Set(cleanRows.map((r) => r.machineId));
    mIds.forEach((mId) => {
      const mRows = cleanRows.filter((r) => r.machineId === mId);
      const baseMins =
        shiftWorkingMinutes || Number(mRows[0]?.shiftWorkingMinutes) || Number(mRows[0]?.totalWorkingMinutes) || 0;
      map.set(
        mId,
        resolveMachineGroupTwoMinuteBuffer(mRows, baseMins, lastEditedBdByKey)
      );
    });
    return map;
  }, [cleanRows, shiftWorkingMinutes, lastEditedBdByKey]);

  const activeMachineIds = useMemo(() => {
    const set = new Set<string>();
    cleanRows.forEach((r) => {
      const isTouched =
        !!r.itemId ||
        !!r.operatorName ||
        (r.actualOutput || 0) > 0 ||
        (r.overtimeMinutes || 0) > 0 ||
        calculateTotalBreakdown(r.breakdown) > 0 ||
        (r.cycleTime || 0) > 0;
      if (isTouched && r.machineId) set.add(r.machineId);
    });
    return set;
  }, [cleanRows]);

  const unbalancedMachineIds = useMemo(() => {
    const bad = new Set<string>();
    activeMachineIds.forEach((mId) => {
      const bal = machineBalances.get(mId);
      const buf = machineBufferOutcomes.get(mId);
      if (bal && !bal.isBalanced && !buf?.applied) bad.add(mId);
    });
    return bad;
  }, [activeMachineIds, machineBalances, machineBufferOutcomes]);

  const unbalancedCount = unbalancedMachineIds.size;

  // Footer downtime %: total minutes vs. available minutes of machines that are in use
  const footerWorkingMinutes = cleanRows.reduce((acc, r) => {
    const inUse = (Number(r.stdOutput) || 0) > 0 || calculateTotalBreakdown(r.breakdown) > 0;
    return inUse ? acc + (r.totalWorkingMinutes || shiftWorkingMinutes) : acc;
  }, 0);
  const renderFooterPct = (mins: number) =>
    mins > 0 && footerWorkingMinutes > 0 ? (
      <div className="text-[10px] leading-none text-slate-400 font-normal mt-0.5">
        ({calculateDowntimePct(mins, footerWorkingMinutes)}%)
      </div>
    ) : null;

  // Derive active row & its remaining unaccounted BD balance for the Quick BD Strip
  const focusedRow = cleanRows[activeBdCell?.rowIndex ?? 0] || cleanRows[0] || null;
  const focusedRowBalance =
    focusedRow
      ? calculateMachineGroupTimeBalance(
          cleanRows,
          focusedRow.machineId,
          shiftWorkingMinutes || focusedRow.totalWorkingMinutes
        )
      : null;

  return (
    <div className="w-full space-y-2">
      {/* Fixed / Sticky Top Controls: Banners, Action Buttons, and Quick BD Bar */}
      <div className="sticky top-0 md:top-[64px] z-30 bg-slate-50 space-y-2 pb-1 pt-0.5">
        {/* Shift Lock Banner */}
      {isReadOnly && (
        <div className="bg-rose-950 border border-rose-500/60 rounded-lg p-3 text-rose-100 flex flex-wrap items-center justify-between gap-2.5 sm:gap-3 shadow-md">
          <div className="flex flex-wrap items-center gap-2 sm:gap-2.5 text-xs font-semibold">
            <Lock className="w-4 h-4 text-rose-400 shrink-0" />
            <span>
              Past/Future Shift — Read-Only View (Unit Head login required to edit)
            </span>
            {shiftLock?.lockDeadlineText && (
              <span className="text-rose-300 font-mono text-[11px] bg-rose-900/60 px-2 py-0.5 rounded border border-rose-700/60">
                Locked at: {shiftLock.lockDeadlineText}
              </span>
            )}
          </div>
          <span className="text-[11px] font-bold uppercase tracking-wider bg-rose-900 text-rose-200 px-2.5 py-0.5 rounded border border-rose-700 shrink-0">
            Read-Only
          </span>
        </div>
      )}

      {/* Grace Period Warning Banner */}
      {!isShiftLocked && shiftLock?.status === 'grace_period' && (
        <div className="bg-amber-950 border border-amber-500/60 rounded-lg p-3 text-amber-100 flex flex-wrap items-center justify-between gap-2.5 sm:gap-3 shadow-md">
          <div className="flex flex-wrap items-center gap-2 sm:gap-2.5 text-xs font-semibold">
            <span className="text-base leading-none animate-pulse">⏳</span>
            <span>
              Shift has concluded. Grace period active — <strong>{shiftLock.remainingMinutes} mins remaining</strong> before shift permanently locks.
            </span>
            {shiftLock?.lockDeadlineText && (
              <span className="text-amber-200 font-mono text-[11px] bg-amber-900/60 px-2 py-0.5 rounded border border-amber-600/60">
                Lock Deadline: {shiftLock.lockDeadlineText}
              </span>
            )}
          </div>
          <span className="text-[11px] font-bold uppercase tracking-wider bg-amber-800 text-amber-100 px-2.5 py-0.5 rounded border border-amber-600 shrink-0">
            Grace Window
          </span>
        </div>
      )}

      {/* Top Action Bar matching factory paper log instructions */}
      <div className="bg-white rounded-lg border border-slate-200 p-3 sm:p-4 shadow-2xs flex flex-wrap items-center justify-between gap-3 sm:gap-4">
        <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
          <div className="bg-slate-900 text-white px-2.5 sm:px-3 py-1.5 rounded text-xs font-semibold flex flex-wrap items-center gap-1.5 sm:gap-2">
            <span className="text-emerald-400 font-bold uppercase">{selectedLine}</span>
            <span className="text-slate-600">·</span>
            <span className="text-slate-400">SHIFT:</span>
            <span>{shiftDisplayLabel}</span>
            {shiftWorkingMinutes > 0 && (
              <>
                <span className="text-slate-600">·</span>
                <span className="text-amber-300 font-mono">{shiftWorkingMinutes}m</span>
              </>
            )}
            {totalOtMinutes > 0 && (
              <>
                <span className="text-slate-600">·</span>
                <span className="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-400/50 text-amber-300 font-mono font-bold text-[11px]">
                  +{totalOtMinutes}m OT ({otMachineCount} mach)
                </span>
              </>
            )}
          </div>
          <div className="text-xs text-slate-600 flex flex-wrap items-center gap-2">
            <span className="hidden md:inline">Date: <strong className="text-slate-900">{selectedDate}</strong></span>
            <span className="hidden md:inline">·</span>
            <span className="hidden md:inline">Active Machines: <strong className="text-emerald-700">{activeMachineCount} / {cleanRows.length}</strong></span>
            <span className="hidden md:inline">·</span>
            <span className="hidden md:inline">Line Target: <strong className="text-slate-900">{totalStd} pcs</strong></span>
            <span className="hidden md:inline">·</span>
            {unbalancedCount > 0 ? (
              <span
                className="px-2 py-0.5 rounded bg-rose-100 text-rose-800 font-bold border border-rose-300 flex items-center gap-1 animate-pulse"
                title={`${unbalancedCount} machines have shift time mismatches. Total productive time + breakdown must equal ${shiftWorkingMinutes}m.`}
              >
                <AlertTriangle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                <span>{unbalancedCount} Time {unbalancedCount === 1 ? 'Mismatch' : 'Mismatches'}</span>
              </span>
            ) : activeMachineCount > 0 ? (
              <span
                className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 font-bold border border-emerald-300 flex items-center gap-1"
                title={`All ${activeMachineCount} active machines are time-balanced (Productive + Breakdown = ${shiftWorkingMinutes}m)`}
              >
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span>All {activeMachineCount} Balanced</span>
              </span>
            ) : null}
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {!isShiftLocked && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  if (!ensureSupervisorForAction('add a machine')) return;
                  setShowAddMachineBar((prev) => !prev);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded bg-slate-800 text-white hover:bg-slate-700"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Machine
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!ensureSupervisorForAction('add a temporary machine')) return;
                  setShowAddTempMachineBar((prev) => !prev);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded bg-amber-600 text-white hover:bg-amber-500 shadow-2xs"
                title="Add temporary machine for this shift (not saved in Master Data)"
              >
                <Plus className="w-3.5 h-3.5" />
                + Add Temp Machine
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!ensureSupervisorForAction('add an operator')) return;
                  setQuickAddOperatorRowIdx(0);
                  setNewOperatorName('');
                  setQuickAddError(null);
                }}
                className="px-2.5 py-1.5 text-xs text-slate-700 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 border border-slate-300 rounded font-medium flex items-center gap-1.5 transition-colors"
                title="Quick Add new Operator to Master Data"
              >
                <UserPlus className="w-3.5 h-3.5 text-blue-600" />
                <span className="hidden sm:inline">+ Operator</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!ensureSupervisorForAction('add an item')) return;
                  setQuickAddItemRowIdx(0);
                  setNewItemCode('');
                  setNewItemName('');
                  setNewItemOperation('OP-10 Turning');
                  setQuickAddError(null);
                }}
                className="px-2.5 py-1.5 text-xs text-slate-700 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 border border-slate-300 rounded font-medium flex items-center gap-1.5 transition-colors"
                title="Quick Add new Item & Operation to Master Data"
              >
                <PackagePlus className="w-3.5 h-3.5 text-emerald-600" />
                <span className="hidden sm:inline">+ Item</span>
              </button>
            </div>
          )}

          {!isShiftLocked && (
            <button
              onClick={handleClearSheet}
              className="px-2.5 py-1.5 text-xs text-rose-700 hover:text-rose-800 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded font-medium flex items-center gap-1 transition-colors"
              title="Clear all rows for this shift"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Clear Sheet</span>
            </button>
          )}

          {onExportExcel && (
            <button
              onClick={onExportExcel}
              className="px-3 py-1.5 text-xs font-semibold text-slate-800 hover:text-slate-950 bg-emerald-100 hover:bg-emerald-200/80 border border-emerald-300 rounded flex items-center gap-1.5 transition-colors shadow-2xs"
            >
              <Download className="w-3.5 h-3.5 text-emerald-700" />
              <span>Export to Excel (.xlsx)</span>
            </button>
          )}

          {!isShiftLocked && hasUnsavedDraft && onDiscardDraft && (
            <div className="flex items-center gap-2 bg-amber-100 text-amber-900 border border-amber-300 px-3 py-1 rounded text-xs font-medium">
              <span>Unsaved local draft</span>
              <button
                type="button"
                onClick={onDiscardDraft}
                disabled={isSaving}
                className="underline hover:text-amber-950 ml-1 disabled:opacity-50"
              >
                Discard
              </button>
            </div>
          )}

          {!isReadOnly && (
            <button
              type="button"
              onClick={handleSaveWithValidation}
              disabled={isSaving}
              className={`px-4 py-1.5 text-xs font-bold rounded flex items-center gap-1.5 transition-colors shadow-xs disabled:opacity-60 disabled:cursor-not-allowed ${
                unbalancedCount > 0
                  ? 'bg-rose-600 hover:bg-rose-700 text-white ring-2 ring-rose-300 ring-offset-1'
                  : hasUnsavedChanges
                  ? 'bg-amber-500 hover:bg-amber-400 text-slate-950 ring-2 ring-amber-300 ring-offset-1'
                  : 'bg-slate-900 hover:bg-slate-800 text-white'
              }`}
            >
              {isSaving ? (
                <span>Saving to Cloud...</span>
              ) : unbalancedCount > 0 ? (
                <>
                  <AlertTriangle className="w-3.5 h-3.5" />
                  <span>Save Shift Log ({unbalancedCount} Error{unbalancedCount > 1 ? 's' : ''})</span>
                </>
              ) : hasUnsavedChanges ? (
                <>
                  <AlertTriangle className="w-3.5 h-3.5" />
                  <span>Save Shift Log *</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Shift Log Synced</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {/* Shift / Line Incharge Bar (synced with Machines page) */}
      {onChangeShiftInchargeName && (
        <ShiftInchargeBar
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
          isReadOnly={isReadOnly}
          isSaving={isSavingIncharge}
          isLoading={isShiftLoading}
          inputRef={supervisorInputRef}
          highlightPulse={supervisorHighlightPulse}
          isRequiredMissing={!hasSupervisor && !isShiftLocked && !isShiftLoading}
        />
      )}

      {/* Quick Breakdown Entry & Line-Wide Bulk Action Strip: Hidden when Shift is Locked */}
      {!isShiftLocked && (
        <div
          className="relative"
          onFocusCapture={(e) => {
            if (!isSupervisorMissing) return;
            e.preventDefault();
            (e.target as HTMLElement)?.blur?.();
            openSupervisorGate('enter breakdown or overtime details');
          }}
          onKeyDownCapture={(e) => {
            if (!isSupervisorMissing) return;
            if (e.key === 'Tab' || e.key === 'Shift' || e.key === 'Escape') return;
            e.preventDefault();
            openSupervisorGate('enter breakdown or overtime details');
          }}
        >
          {isSupervisorMissing && (
            <div
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                openSupervisorGate('enter breakdown or overtime details');
              }}
              title="Enter Shift / Line Supervisor above to unlock Quick BD & Overtime controls"
              className="absolute inset-0 z-20 cursor-not-allowed bg-slate-50/35 rounded-lg"
            />
          )}
        <div className="bg-amber-50/35 border border-amber-200 border-l-4 border-l-amber-500 rounded-lg px-3 py-2 flex flex-wrap items-center justify-between gap-3 text-xs shadow-2xs">
          {/* Left: Context-Sensitive Quick-Add Buttons for the Focused BD Cell */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-bold text-slate-700 flex items-center gap-1 mr-1">
              <Zap className="w-3.5 h-3.5 text-amber-500" />
              <span>Quick BD:</span>
            </span>

            {/* Machine Selector */}
            <div className="flex items-center gap-1 bg-slate-100 rounded px-2 py-0.5 border border-slate-300">
              <span className="text-[11px] font-semibold text-slate-500">Machine:</span>
              <select
                value={activeBdCell.rowIndex}
                onChange={(e) =>
                  setActiveBdCell({
                    rowIndex: Number(e.target.value),
                    field: activeBdCell.field,
                  })
                }
                className="bg-transparent font-bold text-slate-900 text-xs focus:outline-none cursor-pointer"
              >
                {cleanRows.map((r, i) => {
                  const runLabel = (r.runNo || 1) > 1 ? `#${r.srNo}.${r.runNo} ${r.machineName} (Run #${r.runNo})` : `#${r.srNo} ${r.machineName}`;
                  return (
                    <option key={r.id || `${r.machineId}-${r.runNo || 1}`} value={i}>
                      {runLabel}
                    </option>
                  );
                })}
              </select>
            </div>

            {/* Breakdown Field Pills */}
            <div className="flex flex-wrap items-center gap-1">
              {BD_KEYS.map((k) => {
                const isSelected = activeBdCell.field === k;
                return (
                  <button
                    key={k}
                    type="button"
                    onClick={() =>
                      setActiveBdCell({
                        rowIndex: activeBdCell.rowIndex,
                        field: k,
                      })
                    }
                    className={`px-2 py-0.5 rounded text-xs font-bold transition-all cursor-pointer border ${
                      isSelected
                        ? `${BD_META[k].pillClass} ring-2 ring-blue-300 shadow-2xs`
                        : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {BD_META[k].shortLabel}
                  </button>
                );
              })}
            </div>

            {/* 1-Click Adjust Buttons: Always available */}
            {[5, 10, 15, 30, 45, 60].map((mins) => (
              <button
                key={mins}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => handleQuickAdjustBd(mins, 'add')}
                className="px-2 py-1 bg-slate-100 hover:bg-slate-900 hover:text-white text-slate-800 font-mono font-bold rounded border border-slate-300 transition-colors cursor-pointer"
              >
                +{mins}m
              </button>
            ))}

            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => handleQuickAdjustBd(-5, 'add')}
              className="px-2 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 font-mono font-semibold rounded border border-slate-300 cursor-pointer"
            >
              -5m
            </button>

            {focusedRowBalance && (focusedRowBalance.isOver || focusedRowBalance.isProductionExceeded) && (
              <span className="px-2.5 py-1 bg-rose-100 text-rose-800 font-mono font-bold rounded border border-rose-300 flex items-center gap-1">
                <AlertTriangle className="w-3.5 h-3.5 text-rose-600" />
                <span>
                  Exceeds Shift by {Math.abs(focusedRowBalance.unaccountedMinutes)}m ({focusedRowBalance.totalAccountedMinutes}m / {focusedRowBalance.shiftMinutes}m)
                </span>
              </span>
            )}

            {focusedRowBalance && !focusedRowBalance.isFullTargetBalanced && focusedRowBalance.unaccountedMinutes > 0 && (
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => handleFillUnaccountedBd(activeBdCell.rowIndex, activeBdCell.field)}
                className="px-2.5 py-1 bg-amber-500 hover:bg-amber-400 text-slate-950 font-mono font-bold rounded shadow-2xs flex items-center gap-1 cursor-pointer animate-pulse"
                title="Fill exact remaining unaccounted shift minutes into this cell"
              >
                <AlertTriangle className="w-3.5 h-3.5" />
                <span>+Fill Balance ({focusedRowBalance.unaccountedMinutes}m)</span>
              </button>
            )}

            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => handleQuickAdjustBd(0, 'set')}
              className="px-2 py-1 bg-rose-50 hover:bg-rose-100 text-rose-700 font-semibold rounded border border-rose-200 cursor-pointer"
            >
              Clear (0)
            </button>
          </div>

          {/* Right: Line-Wide Bulk Breakdown & Overtime Appliers */}
          <div className="flex flex-wrap items-center gap-2 border-t sm:border-t-0 sm:border-l border-slate-200 pt-2 sm:pt-0 sm:pl-3 w-full sm:w-auto">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-semibold text-slate-600 whitespace-nowrap">Line-Wide BD:</span>
              <select
                value={bulkBdField}
                onChange={(e) => setBulkBdField(e.target.value as BreakdownKey)}
                className="border border-slate-300 rounded px-2 py-1 text-xs bg-slate-50 font-medium text-slate-800 focus:outline-none focus:border-slate-800"
              >
                <option value="power">POWER (All Machines)</option>
                <option value="noDisc">NO/DISC (All Machines)</option>
                <option value="change">TOOL CHANGE (All Machines)</option>
                <option value="toolFixing">TOOL FIXING (All Machines)</option>
                <option value="operator">OPERATOR (All Machines)</option>
                <option value="machineBreakdown">BREAK DOWN (All Machines)</option>
                <option value="fixProgSettings">FIX/PROG SETTINGS (All Machines)</option>
                <option value="rework">REWORK (All Machines)</option>
                <option value="miscellaneous">MISCELLANEOUS (All Machines)</option>
              </select>
              <input
                type="number"
                min="0"
                step="0.01"
                placeholder="Mins"
                value={bulkBdMinutes}
                onChange={(e) => setBulkBdMinutes(e.target.value)}
                className="w-16 border border-slate-300 rounded px-2 py-1 text-xs font-mono text-center focus:outline-none focus:border-slate-800"
              />
              <button
                type="button"
                onClick={handleApplyBulkLineBd}
                disabled={!bulkBdMinutes || Number(bulkBdMinutes) <= 0}
                className="bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 text-white px-2.5 py-1 rounded text-xs font-semibold whitespace-nowrap transition-colors"
              >
                + Apply to All
              </button>
            </div>

            {/* + Line OT Helper */}
            <div
              className="flex flex-wrap items-center gap-1 border-t sm:border-t-0 sm:border-l border-slate-200 pt-1.5 sm:pt-0 sm:pl-2.5"
              title="Add overtime minutes across active machines on this line (or all machines if none active yet)"
            >
              <span className="font-bold text-amber-800 whitespace-nowrap">+ Line OT:</span>
              {[30, 60, 90, 120].map((otMins) => (
                <button
                  key={otMins}
                  type="button"
                  onClick={() => handleApplyBulkLineOt(otMins)}
                  className="px-2 py-1 bg-amber-50 hover:bg-amber-500 hover:text-slate-950 text-amber-900 font-mono font-bold rounded border border-amber-300 transition-colors cursor-pointer"
                >
                  +{otMins}m
                </button>
              ))}
              {totalOtMinutes > 0 && (
                <button
                  type="button"
                  onClick={() => handleApplyBulkLineOt('clear')}
                  className="px-2 py-1 bg-rose-50 hover:bg-rose-100 text-rose-700 font-semibold rounded border border-rose-200 cursor-pointer"
                >
                  Clear OT
                </button>
              )}
            </div>
          </div>
        </div>
        </div>
      )}

      {/* Inline Quick Add Machine Bar */}
      {showAddMachineBar && !isShiftLocked && (
        <div className="flex flex-wrap items-center gap-2 p-2.5 bg-slate-100 border border-slate-300 rounded-md mb-2">
          <span className="text-xs font-semibold text-slate-700">
            New Machine ({currentLine}):
          </span>
          <input
            type="text"
            placeholder="Machine Name (e.g. MAKINO-130)"
            value={newMachineName}
            onChange={(e) => setNewMachineName(e.target.value)}
            className="px-2 py-1 text-xs border border-slate-300 rounded bg-white"
          />
          <input
            type="text"
            placeholder="Code (e.g. MC-130)"
            value={newMachineCode}
            onChange={(e) => setNewMachineCode(e.target.value)}
            className="px-2 py-1 text-xs border border-slate-300 rounded bg-white w-28"
          />
          <select
            value={newMachineType}
            onChange={(e) => setNewMachineType(e.target.value)}
            className="px-2 py-1 text-xs border border-slate-300 rounded bg-white"
          >
            <option value="CNC">CNC</option>
            <option value="VMC">VMC</option>
            <option value="HMC">HMC</option>
            <option value="SPM">SPM</option>
            <option value="Conventional">Conventional</option>
          </select>
          <button
            type="button"
            disabled={isInlineSaving}
            onClick={handleQuickCreateMachine}
            className="px-2.5 py-1 text-xs font-semibold bg-emerald-600 text-white rounded hover:bg-emerald-700"
          >
            {isInlineSaving ? "Adding..." : "Save & Append Row"}
          </button>
          <button
            type="button"
            onClick={() => setShowAddMachineBar(false)}
            className="px-2 py-1 text-xs text-slate-600 hover:text-slate-900"
          >
            Cancel
          </button>
        </div>
      )}

      {/* Inline Add Temp Machine Bar */}
      {showAddTempMachineBar && !isShiftLocked && (
        <div className="flex flex-wrap items-center gap-2 p-2.5 bg-amber-50/90 border border-amber-300 rounded-md mb-2 shadow-2xs">
          <span className="text-xs font-bold text-amber-900 flex items-center gap-1.5">
            <span className="px-1.5 py-0.5 rounded text-[10px] bg-amber-500 text-slate-950 font-black tracking-wider uppercase">
              TEMP
            </span>
            <span>Add Temp Machine ({currentLine}):</span>
          </span>
          <input
            type="text"
            placeholder="Machine Name * (e.g. CNC-EXTRA-01)"
            value={tempMachineName}
            onChange={(e) => setTempMachineName(e.target.value)}
            className="px-2 py-1 text-xs border border-amber-300 rounded bg-white font-medium text-slate-900 placeholder-slate-400 focus:outline-none focus:border-amber-600"
          />
          <input
            type="text"
            placeholder="Code / Note (Optional)"
            value={tempMachineCode}
            onChange={(e) => setTempMachineCode(e.target.value)}
            className="px-2 py-1 text-xs border border-amber-300 rounded bg-white font-mono text-slate-900 placeholder-slate-400 w-36 focus:outline-none focus:border-amber-600"
          />
          <button
            type="button"
            onClick={handleAddTempMachine}
            className="px-3 py-1 text-xs font-bold bg-amber-600 hover:bg-amber-500 text-white rounded transition-colors shadow-2xs cursor-pointer"
          >
            + Add to Sheet
          </button>
          <button
            type="button"
            onClick={() => {
              setShowAddTempMachineBar(false);
              setTempMachineName("");
              setTempMachineCode("");
            }}
            className="px-2 py-1 text-xs text-slate-600 hover:text-slate-900 cursor-pointer"
          >
            Cancel
          </button>
        </div>
      )}
      </div>

      {/* Subtle Supervisor Lock Banner */}
      {isSupervisorMissing && !isShiftLoading && (
        <div className="bg-amber-50 border border-amber-300 border-l-4 border-l-rose-500 rounded-lg px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-950 shadow-2xs">
          <div className="flex items-center gap-2 font-semibold">
            <Lock className="w-3.5 h-3.5 text-rose-600 shrink-0" />
            <span>
              Sheet locked — enter <strong>Shift / Line Supervisor</strong> above to start filling data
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

      {/* Interactive Paper Log Sheet + Shift Finished Production (Gated until Supervisor filled) */}
      <div
        className="relative z-10 space-y-3"
        aria-disabled={isSupervisorMissing}
        onFocusCapture={(e) => {
          if (!isSupervisorMissing) return;
          e.preventDefault();
          (e.target as HTMLElement)?.blur?.();
          openSupervisorGate('enter daily shift details');
        }}
        onKeyDownCapture={(e) => {
          if (!isSupervisorMissing) return;
          if (e.key === 'Tab' || e.key === 'Shift' || e.key === 'Escape') return;
          e.preventDefault();
          openSupervisorGate('enter daily shift details');
        }}
      >
        {isSupervisorMissing && (
          <div
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              openSupervisorGate('enter daily shift details');
            }}
            title="Enter Shift / Line Supervisor above to unlock data entry"
            className="absolute inset-0 z-30 cursor-not-allowed bg-slate-50/35 rounded-lg"
          />
        )}
      <div className="bg-white rounded-lg border border-slate-300 shadow-xs overflow-hidden flex flex-col">
        <div
          ref={tableScrollRef}
          className="overflow-x-auto overflow-y-auto overscroll-y-contain max-h-[68vh] min-h-[380px]"
        >
          <table className="w-full text-xs text-left border-collapse select-none">
            {/* Exact Grouped Table Header */}
            <thead className="sticky top-0 z-20 bg-slate-900 shadow-xs">
              <tr className="bg-slate-900 text-slate-100 border-b border-slate-800 text-[11px] uppercase tracking-wider font-semibold">
                <th rowSpan={2} className="px-2.5 py-2.5 border-r border-slate-800 text-center w-12">
                  SR. NO
                </th>
                <th rowSpan={2} className="px-3 py-2.5 border-r-2 border-r-sky-400/50 min-w-35">
                  MACHINE
                </th>
                <th rowSpan={2} className="px-2.5 py-2.5 border-r border-sky-900 border-t-2 border-t-sky-400 bg-sky-950/90 text-sky-100 min-w-37.5">
                  NAME OF OPERATOR
                </th>
                <th rowSpan={2} className="px-2.5 py-2.5 border-r border-sky-900 border-t-2 border-t-sky-400 bg-sky-950/90 text-sky-100 min-w-42.5">
                  ITEM
                </th>
                <th rowSpan={2} className="px-2.5 py-2.5 border-r border-sky-900 border-t-2 border-t-sky-400 bg-sky-950/90 text-sky-100 min-w-42.5">
                  OPERATION
                </th>
                <th rowSpan={2} className="px-2 py-2.5 border-r-2 border-r-sky-400/60 border-t-2 border-t-sky-400 bg-sky-950/90 text-sky-100 text-center w-22">
                  CYCLE TIME
                </th>
                <th
                  rowSpan={2}
                  className="px-2 py-2.5 border-r border-amber-900 border-t-2 border-t-amber-400 text-center w-18 bg-amber-950/85 text-amber-200"
                  title="Machine overtime minutes added to base shift time"
                >
                  OT (m)
                </th>
                <th rowSpan={2} className="px-2 py-2.5 border-r border-emerald-900 border-t-2 border-t-emerald-400 bg-emerald-950/85 text-emerald-100 text-center w-20">
                  STD O/PUT
                </th>
                <th rowSpan={2} className="px-2 py-2.5 border-r-2 border-r-emerald-400/60 border-t-2 border-t-emerald-400 bg-emerald-900/90 text-emerald-50 text-center w-20">
                  ACT. O/PUT
                </th>
                <th
                  colSpan={9}
                  className={`px-2 py-1.5 border-r border-rose-900 border-t-2 border-t-rose-400 text-center bg-rose-950/75 font-bold tracking-normal ${TOTAL_DOWNTIME_THEME.textDarkClass}`}
                >
                  BREAKDOWN (MINUTES)
                </th>
                <th
                  rowSpan={2}
                  className={`px-1 py-2 border-r-2 border-r-rose-400/60 border-t-2 border-t-rose-400 text-center w-[74px] xl:w-[88px] bg-rose-950/75 ${TOTAL_DOWNTIME_THEME.textDarkClass}`}
                  title="Total Breakdown & Shift Time Balance"
                >
                  TOTAL BD
                </th>
                <th
                  rowSpan={2}
                  className="px-1.5 py-2 border-r border-violet-900 border-t-2 border-t-violet-400 bg-violet-950/75 text-violet-100 w-[88px] xl:w-[115px] max-w-[120px]"
                >
                  REMARKS
                </th>
                <th
                  rowSpan={2}
                  className="px-1 py-2 border-r border-violet-900 border-t-2 border-t-violet-400 bg-violet-950/75 text-violet-100 text-center w-[72px] xl:w-[88px]"
                  title="Efficiency % & Shift Time Balance (Avail · Prod · Qual)"
                >
                  Eff. / Bal
                </th>
                <th rowSpan={2} className="px-1 py-2 border-t-2 border-t-violet-400 bg-violet-950/75 text-violet-100 text-center w-11">
                  KIOSK
                </th>
              </tr>
              <tr className="bg-slate-800 text-slate-300 border-b border-slate-700 text-[10px] font-bold text-center">
                <th className={`px-1.5 py-1 border-r border-slate-700 w-16 ${BD_META.noDisc.darkHeaderTextClass}`} title="Disc or raw material shortage">
                  <span className="inline-flex items-center gap-1"><span className={`w-1.5 h-1.5 rounded-full ${BD_META.noDisc.dotBgClass}`} />NO/DISC</span>
                </th>
                <th className={`px-1.5 py-1 border-r border-slate-700 w-16 ${BD_META.change.darkHeaderTextClass}`} title="Tool change / setup time">
                  <span className="inline-flex items-center gap-1"><span className={`w-1.5 h-1.5 rounded-full ${BD_META.change.dotBgClass}`} />TOOL CHANGE</span>
                </th>
                <th className={`px-1.5 py-1 border-r border-slate-700 w-16 ${BD_META.toolFixing.darkHeaderTextClass}`} title="Tool fixing / adjustment time">
                  <span className="inline-flex items-center gap-1"><span className={`w-1.5 h-1.5 rounded-full ${BD_META.toolFixing.dotBgClass}`} />TOOL FIXING</span>
                </th>
                <th className={`px-1.5 py-1 border-r border-slate-700 w-16 ${BD_META.power.darkHeaderTextClass}`} title="Power interruption">
                  <span className="inline-flex items-center gap-1"><span className={`w-1.5 h-1.5 rounded-full ${BD_META.power.dotBgClass}`} />POWER</span>
                </th>
                <th className={`px-1.5 py-1 border-r border-slate-700 w-16 ${BD_META.operator.darkHeaderTextClass}`} title="Operator delay / absentee">
                  <span className="inline-flex items-center gap-1"><span className={`w-1.5 h-1.5 rounded-full ${BD_META.operator.dotBgClass}`} />OPERATOR</span>
                </th>
                <th className={`px-1.5 py-1 border-r border-slate-700 w-18 ${BD_META.machineBreakdown.darkHeaderTextClass}`} title="Machine / mechanical breakdown">
                  <span className="inline-flex items-center gap-1"><span className={`w-1.5 h-1.5 rounded-full ${BD_META.machineBreakdown.dotBgClass}`} />BREAK DOWN</span>
                </th>
                <th className={`px-1.5 py-1 border-r border-slate-700 w-20 ${BD_META.fixProgSettings.darkHeaderTextClass}`} title="Fixture or program setting time">
                  <span className="inline-flex items-center gap-1"><span className={`w-1.5 h-1.5 rounded-full ${BD_META.fixProgSettings.dotBgClass}`} />FIX/PROG</span>
                </th>
                <th className={`px-1.5 py-1 border-r border-slate-700 w-18 ${BD_META.rework.darkHeaderTextClass}`} title="Rework / re-machining downtime">
                  <span className="inline-flex items-center gap-1"><span className={`w-1.5 h-1.5 rounded-full ${BD_META.rework.dotBgClass}`} />REWORK</span>
                </th>
                <th className={`px-1.5 py-1 border-r border-slate-800 w-18 ${BD_META.miscellaneous.darkHeaderTextClass}`} title="Miscellaneous downtime">
                  <span className="inline-flex items-center gap-1"><span className={`w-1.5 h-1.5 rounded-full ${BD_META.miscellaneous.dotBgClass}`} />MISC.</span>
                </th>
              </tr>
            </thead>

            {/* Table Rows (16 fixed machine rows) */}
            <tbody className="divide-y divide-slate-200">
              {cleanRows.map((row, index) => {
                const hasTarget = row.stdOutput > 0;
                const efficiency = hasTarget ? calculateEfficiency(row.actualOutput, row.stdOutput) : 0;
                const isUnderperforming = hasTarget && row.actualOutput < row.stdOutput;
                const _isRowConfigured = !!row.operatorName && !!row.itemName;
                void _isRowConfigured;
                const rowOperations = row.itemId
                  ? getOperations(row.itemId, row.machineId, row.machineName)
                  : [];
                const rowShiftMins =
                  shiftWorkingMinutes ||
                  row.shiftWorkingMinutes ||
                  Math.max(0, (row.totalWorkingMinutes || 0) - (Number(row.overtimeMinutes) || 0)) ||
                  row.totalWorkingMinutes;
                const timeBalance = machineBalances.get(row.machineId) || calculateMachineGroupTimeBalance(cleanRows, row.machineId, rowShiftMins);
                const bufferOutcome = machineBufferOutcomes.get(row.machineId);
                const rowWorkingMinutes = timeBalance.shiftMinutes || row.totalWorkingMinutes || shiftWorkingMinutes;
                const rowMeta = splitGroupMeta[index] || {
                  splits: [row],
                  splitIndex: 0,
                  splitStartIndex: index,
                  isSplitMachine: false,
                  isMergedGroup: false,
                  combinedTotals: extractCombinedSplitTotals([row]),
                };
                const { splits, splitIndex, isSplitMachine, isMergedGroup, combinedTotals } = rowMeta;
                const pct = (mins: number) => calculateDowntimePct(mins, rowWorkingMinutes);
                const rowOtMins = Math.max(0, Number(row.overtimeMinutes) || 0);
                const displayOtMins = isMergedGroup ? combinedTotals.overtimeMinutes : rowOtMins;
                const groupBdTotal = round2(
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
                const rowSummary = timeBalance.rowBreakdownSummary?.[row.id] ?? {
                  prodMins: timeBalance.rowProductionMinutes?.[row.id] ?? Number(((row.actualOutput || 0) * (row.cycleTime || 0)).toFixed(2)),
                  bdMins: timeBalance.rowBreakdownMinutes?.[row.id] ?? calculateTotalBreakdown(row.breakdown),
                  rowTotalMins: Number(((timeBalance.rowProductionMinutes?.[row.id] ?? Number(((row.actualOutput || 0) * (row.cycleTime || 0)).toFixed(2))) + (timeBalance.rowBreakdownMinutes?.[row.id] ?? calculateTotalBreakdown(row.breakdown))).toFixed(2)),
                };
                const runProdMins = rowSummary.prodMins;
                const runBdMins = rowSummary.bdMins;
                const isMachineActive = activeMachineIds.has(row.machineId);
                const isRowInvalid = isMachineActive && !timeBalance.isBalanced;
                const isOperatorMissing = !(row.operatorName || "").trim();
                const isItemMissing = !(row.itemId || "").trim() && !(row.itemName || "").trim();
                const isOperationMissing = !(row.operation || "").trim();
                const isCtMissing = !(Number(row.cycleTime) > 0);
                const hasPartialRowData =
                  isMachineActive ||
                  !isOperatorMissing ||
                  !isItemMissing ||
                  !isOperationMissing ||
                  !isCtMissing ||
                  (Number(row.actualOutput) || 0) > 0 ||
                  runBdMins > 0;
                const isActualMissingOnStarted =
                  !isOperatorMissing &&
                  !isItemMissing &&
                  (Number(row.actualOutput) || 0) <= 0 &&
                  runBdMins <= 0;

                return (
                  <tr
                    key={row.id || index}
                    className={`transition-colors ${
                      splitIndex === 0 && index > 0 ? 'border-t-2 border-slate-300' : ''
                    } ${
                      isRowInvalid
                        ? timeBalance.missingCycleTime || timeBalance.isProductionExceeded || timeBalance.isOver
                          ? 'bg-rose-50/70 hover:bg-rose-100/60 border-l-4 border-l-rose-600'
                          : 'bg-amber-50/50 hover:bg-amber-100/50 border-l-4 border-l-amber-500'
                        : isMachineActive && timeBalance.isBalanced
                        ? displayOtMins > 0
                          ? 'border-l-4 border-l-emerald-500 bg-amber-50/35 hover:bg-amber-50/60'
                          : 'border-l-4 border-l-emerald-500 hover:bg-emerald-50/20'
                        : displayOtMins > 0
                        ? 'border-l-4 border-l-amber-400 bg-amber-50/35 hover:bg-amber-50/60'
                        : isUnderperforming
                        ? 'border-l-2 border-l-amber-400 hover:bg-slate-50/80'
                        : index % 2 === 0
                        ? 'bg-white hover:bg-slate-50/80'
                        : 'bg-slate-50/40 hover:bg-slate-50/80'
                    }`}
                  >
                    {/* 1. SR. NO */}
                    <td className="px-2 py-2 text-center font-mono font-semibold text-slate-600 border-r border-slate-200">
                      {(row.runNo || 1) === 1 ? (
                        <span>{row.srNo}</span>
                      ) : (
                        <span className="inline-block px-1.5 py-0.5 rounded text-[10px] font-bold bg-slate-200 text-slate-700 border border-slate-300">
                          {row.srNo}.{row.runNo}
                        </span>
                      )}
                    </td>

                    {/* 2. MACHINE */}
                    <td className="px-2 py-1.5 border-r border-slate-200 font-medium text-slate-800">
                      {editingMachineId === row.machineId ? (
                        <div className="flex flex-col gap-1 min-w-[150px]">
                          <input
                            type="text"
                            value={editMachineName}
                            onChange={(e) => setEditMachineName(e.target.value)}
                            className="px-1.5 py-0.5 text-xs border border-blue-400 rounded bg-white"
                            placeholder="Name"
                          />
                          <div className="flex gap-1">
                            <input
                              type="text"
                              value={editMachineCode}
                              onChange={(e) => setEditMachineCode(e.target.value)}
                              className="px-1.5 py-0.5 text-[11px] border border-slate-300 rounded bg-white w-16"
                              placeholder="Code"
                            />
                            <select
                              value={editMachineType}
                              onChange={(e) => setEditMachineType(e.target.value)}
                              className="px-1 py-0.5 text-[11px] border border-slate-300 rounded bg-white"
                            >
                              <option value="CNC">CNC</option>
                              <option value="VMC">VMC</option>
                              <option value="HMC">HMC</option>
                              <option value="SPM">SPM</option>
                              <option value="Conventional">Conv.</option>
                            </select>
                          </div>
                          <div className="flex gap-1">
                            <button
                              type="button"
                              disabled={isInlineSaving}
                              onClick={() => handleSaveMachineEdit(row.machineId)}
                              className="px-1.5 py-0.5 text-[10px] font-semibold bg-blue-600 text-white rounded"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingMachineId(null)}
                              className="px-1.5 py-0.5 text-[10px] bg-slate-200 text-slate-700 rounded"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (row.runNo || 1) === 1 ? (
                        <div className="flex items-center justify-between gap-1 group">
                          <div>
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <button
                                type="button"
                                onClick={() => {
                                  if (onOpenMachine) {
                                    onOpenMachine({ machineId: row.machineId, date: currentDate, shift: currentShift, line: currentLine, fromTab: "sheet" });
                                  } else {
                                    onOpenMachineInKiosk?.(row.machineId);
                                  }
                                }}
                                className="text-left font-semibold text-slate-900 hover:text-blue-700 hover:underline cursor-pointer text-xs leading-tight"
                                title="Open machine page for this date & shift"
                              >
                                {row.machineName}
                              </button>
                              {(row.isTempMachine || row.machineId.startsWith("temp_")) && (
                                <span className="px-1.5 py-0.5 rounded text-[9px] font-black tracking-wider uppercase bg-amber-100 text-amber-900 border border-amber-300">
                                  TEMP
                                </span>
                              )}
                              {displayOtMins > 0 && (
                                <span
                                  className="px-1.5 py-0.5 rounded text-[9px] font-mono font-bold bg-amber-100 text-amber-900 border border-amber-300"
                                  title={`+${displayOtMins}m Overtime added (${rowWorkingMinutes}m effective planned time)`}
                                >
                                  +{displayOtMins}m OT
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                              <span className="text-[10px] text-slate-400">{row.machineCode}</span>
                              {isSplitMachine && splitIndex === 0 && (
                                <div
                                  className="inline-flex items-center rounded border border-slate-300 bg-slate-100 p-0.5 text-[9px] font-bold"
                                  title="Toggle between Merged Shift Downtime (shared across splits) and Separate per-split Downtime"
                                >
                                  <button
                                    type="button"
                                    disabled={isShiftLocked}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (!isMergedGroup) {
                                        handleToggleMergedDt(
                                          row.machineId,
                                          Boolean(row.isTempMachine || row.machineId.startsWith("temp_")),
                                          true
                                        );
                                      }
                                    }}
                                    className={`px-1.5 py-0.2 rounded transition-colors ${
                                      isMergedGroup
                                        ? 'bg-sky-600 text-white shadow-2xs'
                                        : 'text-slate-600 hover:text-slate-900 cursor-pointer'
                                    } disabled:cursor-not-allowed`}
                                  >
                                    Merged DT
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isShiftLocked}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (isMergedGroup) {
                                        handleToggleMergedDt(
                                          row.machineId,
                                          Boolean(row.isTempMachine || row.machineId.startsWith("temp_")),
                                          false
                                        );
                                      }
                                    }}
                                    className={`px-1.5 py-0.2 rounded transition-colors ${
                                      !isMergedGroup
                                        ? 'bg-slate-800 text-white shadow-2xs'
                                        : 'text-slate-600 hover:text-slate-900 cursor-pointer'
                                    } disabled:cursor-not-allowed`}
                                  >
                                    Separate DT
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>
                          <div className="flex items-center gap-1">
                            {!isShiftLocked && (
                              <button
                                type="button"
                                title="Split row / add another run on this machine"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleSplitMachineRow(index);
                                }}
                                className="px-1.5 py-0.5 text-[10px] font-bold rounded bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-300 flex items-center gap-0.5 transition-colors cursor-pointer"
                              >
                                <Plus className="w-2.5 h-2.5 text-blue-600" />
                                <span>Split</span>
                              </button>
                            )}
                            {!isShiftLocked && !(row.isTempMachine || row.machineId.startsWith("temp_")) && (
                              <button
                                type="button"
                                title="Edit machine name/code/type"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const mMeta = masterData.machines?.find((m) => m.id === row.machineId);
                                  setEditingMachineId(row.machineId);
                                  setEditMachineName(row.machineName);
                                  setEditMachineCode(row.machineCode || mMeta?.code || "");
                                  setEditMachineType(mMeta?.type || "CNC");
                                }}
                                className="opacity-30 group-hover:opacity-100 p-1 text-slate-500 hover:text-blue-600 rounded"
                              >
                                <Pencil className="w-3 h-3" />
                              </button>
                            )}
                            {!isShiftLocked && (row.isTempMachine || row.machineId.startsWith("temp_")) && (
                              <button
                                type="button"
                                title={`Remove Temporary Machine "${row.machineName}"`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleRemoveTempMachine(index);
                                }}
                                className="p-1 text-rose-500 hover:text-rose-700 hover:bg-rose-50 rounded cursor-pointer"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-center justify-between gap-1 pl-2 border-l-2 border-blue-400">
                          <div>
                            <div className="text-xs font-bold text-blue-800 flex items-center gap-1 flex-wrap">
                              <span>↳ Run #{row.runNo}</span>
                              <button
                                type="button"
                                onClick={() => {
                                  if (onOpenMachine) {
                                    onOpenMachine({ machineId: row.machineId, date: currentDate, shift: currentShift, line: currentLine, fromTab: "sheet" });
                                  } else {
                                    onOpenMachineInKiosk?.(row.machineId);
                                  }
                                }}
                                className="text-left font-normal text-slate-500 hover:text-blue-700 hover:underline cursor-pointer text-[10px]"
                                title="Open machine page for this date & shift"
                              >
                                ({row.machineName})
                              </button>
                              {(row.isTempMachine || row.machineId.startsWith("temp_")) && (
                                <span className="px-1.5 py-0.2 rounded text-[8px] font-black tracking-wider uppercase bg-amber-100 text-amber-900 border border-amber-300">
                                  TEMP
                                </span>
                              )}
                            </div>
                          </div>
                          {!isShiftLocked && (
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                title="Add another split run on this machine"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleSplitMachineRow(index);
                                }}
                                className="p-1 text-slate-500 hover:text-blue-600 hover:bg-slate-100 rounded cursor-pointer"
                              >
                                <Plus className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                title={`Remove Run #${row.runNo}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleRemoveSplitRow(index);
                                }}
                                className="p-1 text-rose-500 hover:text-rose-700 hover:bg-rose-50 rounded cursor-pointer"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </td>

                    {/* 3. NAME OF OPERATOR */}
                    <td className={`px-1.5 py-1 border-r border-slate-200 ${hasPartialRowData && isOperatorMissing ? "bg-amber-50/75" : ""}`}>
                      {quickAddOperatorRowIdx === index ? (
                        <div className="flex items-center gap-1">
                          <input
                            type="text"
                            autoFocus
                            placeholder="Operator name..."
                            value={newOperatorName}
                            onChange={(e) => setNewOperatorName(e.target.value)}
                            onKeyDown={(e) => e.key === "Enter" && handleQuickCreateOperator(index)}
                            className="w-28 px-1.5 py-0.5 text-xs border border-blue-400 rounded"
                          />
                          <button
                            type="button"
                            disabled={isInlineSaving}
                            onClick={() => handleQuickCreateOperator(index)}
                            className="px-1.5 py-0.5 text-[10px] font-semibold bg-blue-600 text-white rounded"
                          >
                            Add
                          </button>
                          <button
                            type="button"
                            onClick={() => setQuickAddOperatorRowIdx(null)}
                            className="px-1 py-0.5 text-[10px] text-slate-500"
                          >
                            ✕
                          </button>
                        </div>
                      ) : (
                        <select
                          disabled={isShiftLocked}
                          value={row.operatorName || ""}
                            onChange={(e) => {
                              if (e.target.value === "__ADD_NEW__") {
                                setNewOperatorName("");
                                setQuickAddOperatorRowIdx(index);
                                return;
                              }
                              handleFieldChange(index, "operatorName", e.target.value);
                            }}
                            className={`w-full text-xs border rounded px-1.5 py-1 focus:outline-none ${
                              isOperatorMissing && !isShiftLocked
                                ? hasPartialRowData
                                  ? "bg-amber-100/90 border-amber-400 text-amber-950 font-semibold"
                                  : "bg-amber-50/45 border-amber-200 text-slate-600"
                                : "bg-transparent border-slate-200 text-slate-900"
                            }`}
                          >
                          <option value="">-- Select --</option>
                          {operators.map((op) => (
                            <option key={op} value={op}>
                              {op}
                            </option>
                          ))}
                          {!isShiftLocked && (
                            <option value="__ADD_NEW__" className="font-semibold text-blue-600">
                              + Add New Operator...
                            </option>
                          )}
                        </select>
                      )}
                    </td>

                    {/* 4. ITEM */}
                    <td className={`px-1.5 py-1 border-r border-slate-200 ${hasPartialRowData && isItemMissing ? "bg-amber-50/75" : ""}`}>
                      {quickAddItemRowIdx === index ? (
                        <div className="flex flex-col gap-1 p-1.5 bg-blue-50 border border-blue-300 rounded min-w-[210px]">
                          <input
                            type="text"
                            autoFocus
                            placeholder="Item Name (e.g. Brake Disc)"
                            value={newItemName}
                            onChange={(e) => setNewItemName(e.target.value)}
                            className="px-1.5 py-0.5 text-xs border border-slate-300 rounded bg-white"
                          />
                          <div className="flex gap-1">
                            <input
                              type="text"
                              placeholder="Part Code (ND-101)"
                              value={newItemCode}
                              onChange={(e) => setNewItemCode(e.target.value)}
                              className="w-1/2 px-1.5 py-0.5 text-xs border border-slate-300 rounded bg-white"
                            />
                            <input
                              type="text"
                              placeholder="Operation (OP-10)"
                              value={newItemOperation}
                              onChange={(e) => setNewItemOperation(e.target.value)}
                              className="w-1/2 px-1.5 py-0.5 text-xs border border-slate-300 rounded bg-white"
                            />
                          </div>
                          <div className="flex justify-end gap-1 mt-0.5">
                            <button
                              type="button"
                              onClick={() => setQuickAddItemRowIdx(null)}
                              className="px-2 py-0.5 text-[10px] bg-slate-200 rounded"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              disabled={isInlineSaving}
                              onClick={() => handleQuickCreateItem(index)}
                              className="px-2 py-0.5 text-[10px] font-semibold bg-blue-600 text-white rounded"
                            >
                              {isInlineSaving ? "Saving..." : "Save & Select"}
                            </button>
                          </div>
                        </div>
                      ) : (
                        <select
                          disabled={isShiftLocked}
                          value={getCanonicalItemId(row.itemId, items)}
                          onChange={(e) => {
                            if (e.target.value === "__ADD_NEW__") {
                              setNewItemName("");
                              setNewItemCode("");
                              setNewItemOperation(row.operation || "OP-10 Turning");
                              setQuickAddItemRowIdx(index);
                              return;
                            }
                            if (e.target.value === "__ADD_NEW_OP__") {
                              setNewOperationName("");
                              setQuickAddOpRowIdx(index);
                              return;
                            }
                            handleItemSelect(index, e.target.value);
                          }}
                          className={`w-full text-xs border rounded px-1.5 py-1 focus:outline-none ${
                            isItemMissing && !isShiftLocked
                              ? hasPartialRowData
                                ? "bg-amber-100/90 border-amber-400 text-amber-950 font-semibold"
                                : "bg-amber-50/45 border-amber-200 text-slate-600"
                              : "bg-transparent border-slate-200 text-slate-900"
                          }`}
                        >
                          <option value="">-- Select Item --</option>
                          {uniqueItems.map((item) => {
                            const label =
                              item.itemCode &&
                              item.itemCode.trim().toLowerCase() !==
                                item.itemName.trim().toLowerCase()
                                ? `${item.itemName} (${item.itemCode})`
                                : item.itemName;
                            return (
                              <option key={item.id} value={item.id}>
                                {label}
                              </option>
                            );
                          })}
                          {row.itemId &&
                            !uniqueItems.some(
                              (u) =>
                                u.id === getCanonicalItemId(row.itemId, items)
                            ) && (
                              <option value={row.itemId}>
                                {row.itemName || row.itemId}
                              </option>
                            )}
                          {!isShiftLocked && (
                            <>
                              <option value="__ADD_NEW__" className="font-semibold text-blue-600">
                                + Add New Item...
                              </option>
                              {row.itemId && (
                                <option value="__ADD_NEW_OP__" className="font-semibold text-emerald-600">
                                  + Add New Operation for {row.itemName || "Selected Item"}...
                                </option>
                              )}
                            </>
                          )}
                        </select>
                      )}
                    </td>

                    {/* 5. OPERATION */}
                    <td className={`px-1.5 py-1 border-r border-slate-200 ${hasPartialRowData && row.itemId && isOperationMissing ? "bg-amber-50/75" : ""}`}>
                      {quickAddOpRowIdx === index ? (
                        <div className="flex flex-col gap-1 p-1.5 bg-emerald-50 border border-emerald-300 rounded min-w-[190px]">
                          <input
                            type="text"
                            autoFocus
                            placeholder="Operation (e.g. OP-20 Boring)"
                            value={newOperationName}
                            onChange={(e) => setNewOperationName(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                handleQuickCreateOperation(index);
                              }
                              if (e.key === "Escape") setQuickAddOpRowIdx(null);
                            }}
                            className="px-1.5 py-0.5 text-xs border border-slate-300 rounded bg-white focus:outline-none focus:border-emerald-600"
                          />
                          <div className="flex justify-end gap-1 mt-0.5">
                            <button
                              type="button"
                              onClick={() => setQuickAddOpRowIdx(null)}
                              className="px-2 py-0.5 text-[10px] bg-slate-200 rounded hover:bg-slate-300"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              disabled={isInlineSaving || !newOperationName.trim()}
                              onClick={() => handleQuickCreateOperation(index)}
                              className="px-2 py-0.5 text-[10px] font-semibold bg-emerald-600 text-white rounded hover:bg-emerald-700 disabled:opacity-50"
                            >
                              {isInlineSaving ? "Saving..." : "Save & Select"}
                            </button>
                          </div>
                        </div>
                      ) : !row.itemId ? (
                        <span className="block px-2 py-1 text-xs text-slate-400 italic">
                          — Select Item First —
                        </span>
                      ) : (
                        <div className="flex items-center gap-1 w-full">
                          <select
                            value={row.operation || ""}
                            disabled={isShiftLocked}
                            onChange={(e) => {
                              if (e.target.value === "__ADD_NEW_OP__") {
                                setNewOperationName("");
                                setQuickAddOpRowIdx(index);
                                return;
                              }
                              handleOperationChange(index, e.target.value);
                            }}
                            className={`w-full px-1.5 py-1 rounded border ${
                              isOperationMissing && !isShiftLocked
                                ? "bg-amber-100/90 border-amber-400 text-amber-950 font-semibold"
                                : "bg-transparent border-transparent text-slate-900 font-medium"
                            } ${
                              isShiftLocked
                                ? "cursor-not-allowed opacity-75"
                                : "hover:border-slate-300 focus:border-slate-800 focus:bg-white cursor-pointer"
                            } text-xs focus:outline-none`}
                          >
                            <option value="">— Select Operation —</option>
                            {rowOperations.map((op) => (
                              <option key={op} value={op}>
                                {op}
                              </option>
                            ))}
                            {row.operation && !rowOperations.includes(row.operation) && (
                              <option key={row.operation} value={row.operation}>
                                {row.operation}
                              </option>
                            )}
                            {!isShiftLocked && (
                              <option value="__ADD_NEW_OP__" className="font-semibold text-emerald-600">
                                + Add New Operation...
                              </option>
                            )}
                          </select>
                          {!isShiftLocked && (
                            <button
                              type="button"
                              title="Add new operation for this item"
                              onClick={() => {
                                setNewOperationName("");
                                setQuickAddOpRowIdx(index);
                              }}
                              className="p-1 text-slate-400 hover:text-emerald-600 transition-colors shrink-0"
                            >
                              <Plus className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      )}
                    </td>

                    {/* 5B. CYCLE TIME */}
                    <td className={`px-1.5 py-1 border-r-2 border-r-sky-200 text-center ${hasPartialRowData && isCtMissing ? "bg-amber-50/75" : ""}`}>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        disabled={isShiftLocked}
                        value={row.cycleTime || ""}
                        placeholder="0.00"
                        onFocus={(e) => e.target.select()}
                        onClick={(e) => (e.target as HTMLInputElement).select()}
                        onChange={(e) => handleCycleTimeChange(index, e.target.value)}
                        className={`w-16 text-right text-xs px-1.5 py-1 border rounded disabled:bg-slate-100 focus:outline-none ${
                          hasPartialRowData && isCtMissing && !isShiftLocked
                            ? "bg-amber-100/90 border-amber-400 text-amber-950 font-bold"
                            : "bg-white border-slate-200 text-slate-900"
                        }`}
                      />
                    </td>

                    {/* 5C. MACHINE OVERTIME (MINS) — Merged across splits when isMergedGroup */}
                    {(!isMergedGroup || splitIndex === 0) && (
                      <td
                        rowSpan={isMergedGroup ? splits.length : undefined}
                        className={`px-1.5 py-1 border-r border-slate-200 text-center ${
                          isMergedGroup
                            ? 'bg-sky-50/40 border-l border-slate-200 align-middle'
                            : displayOtMins > 0
                            ? 'bg-amber-50/70'
                            : ''
                        }`}
                      >
                        <input
                          type="number"
                          step={isMergedGroup ? '0.01' : '1'}
                          min="0"
                          disabled={isShiftLocked}
                          readOnly={isShiftLocked}
                          data-grid-cell={`${index}-overtimeMinutes`}
                          value={displayOtMins > 0 ? displayOtMins : ''}
                          placeholder="0"
                          onFocus={(e) => e.target.select()}
                          onClick={(e) => (e.target as HTMLInputElement).select()}
                          onKeyDown={(e) => handleGridKeyDown(e, index, 'overtimeMinutes')}
                          onChange={(e) => handleOvertimeChange(index, e.target.value)}
                          title={
                            isShiftLocked
                              ? 'Shift is locked (Read-Only)'
                              : `Machine overtime in minutes (Effective Planned = ${rowWorkingMinutes}m)`
                          }
                          className={`w-14 mx-auto text-center font-mono text-xs px-1 py-1 rounded border focus:outline-none ${
                            isShiftLocked
                              ? 'bg-slate-100 text-slate-500 border-slate-200 cursor-not-allowed'
                              : displayOtMins > 0
                              ? 'bg-amber-100 text-amber-950 font-bold border-amber-400 focus:border-amber-600'
                              : 'bg-white text-slate-500 border-slate-200 hover:border-slate-300 focus:border-amber-500'
                          }`}
                        />
                        {isMergedGroup && (
                          <div className="text-[9px] font-semibold text-sky-700 mt-0.5">
                            Shift OT
                          </div>
                        )}
                      </td>
                    )}

                    {/* 6. STD O/PUT */}
                    <td className="px-1 py-1 border-r border-slate-200 text-center">
                      <input
                        type="number"
                        min="0"
                        readOnly={isReadOnly || (!isAdmin && !isSplitMachine)}
                        disabled={isShiftLocked || (!isAdmin && !isSplitMachine)}
                        value={row.stdOutput || ""}
                        placeholder="0"
                        onFocus={(e) => e.target.select()}
                        onClick={(e) => (e.target as HTMLInputElement).select()}
                        onChange={(e) => {
                          if (!isAdmin && !isSplitMachine) return;
                          if (isSplitMachine) {
                            handleManualStdChange(index, e.target.value, false);
                            return;
                          }
                          const raw = e.target.value;
                          const parsed = raw === '' ? 0 : parseInt(raw, 10);
                          updateRow(index, { stdOutput: isNaN(parsed) ? 0 : Math.max(0, parsed) });
                        }}
                        title={
                          isShiftLocked
                            ? "Shift is locked (Read-Only)"
                            : isSplitMachine
                            ? row.isManualStd
                              ? "Manual Std Output Target (click × below to revert to Auto)"
                              : "Auto-allocated Split Run Std Output (type to set manual override)"
                            : !isAdmin
                            ? "Auto-calculated from Shift Minutes ÷ Cycle Time (Unit Head only)"
                            : undefined
                        }
                        className={`w-16 mx-auto text-center font-mono font-semibold px-1 py-1 rounded border ${
                          isShiftLocked
                            ? "bg-slate-100 text-slate-500 border-slate-200 cursor-not-allowed"
                            : isSplitMachine
                            ? row.isManualStd
                              ? "bg-amber-50 text-amber-950 border-amber-400 hover:border-amber-500 focus:border-amber-600 font-bold"
                              : "bg-white text-slate-900 border-slate-300 hover:border-slate-400 focus:border-blue-600 focus:bg-white font-bold"
                            : !isAdmin
                            ? "bg-slate-100 text-slate-500 border-slate-200 cursor-not-allowed"
                            : "text-slate-700 bg-transparent border-transparent hover:border-slate-300 focus:border-slate-800 focus:bg-white"
                        } focus:outline-none`}
                      />
                      {isSplitMachine && (
                        <div className="flex items-center justify-center gap-1 mt-0.5 text-[10px] font-mono">
                          {row.stdOutput > 0 && row.cycleTime > 0 && (
                            <span className="text-slate-400">
                              ({Number((row.stdOutput * row.cycleTime).toFixed(1))}m)
                            </span>
                          )}
                          {isMergedGroup && row.isManualStd && (
                            <span className="inline-flex items-center gap-0.5 px-1 rounded bg-amber-100 text-amber-900 border border-amber-300 text-[9px] font-sans font-bold">
                              <span>Manual</span>
                              {!isShiftLocked && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleManualStdChange(index, "", true);
                                  }}
                                  className="text-amber-700 hover:text-rose-700 font-extrabold cursor-pointer ml-0.5"
                                  title="Clear manual Std override and revert to Auto calculation"
                                >
                                  ×
                                </button>
                              )}
                            </span>
                          )}
                        </div>
                      )}
                    </td>

                    {/* 7. ACT. O/PUT */}
                    <td className="px-1 py-1 border-r-2 border-r-emerald-200 text-center bg-slate-50/80">
                      <input
                        type="number"
                        min="0"
                        disabled={isShiftLocked}
                        readOnly={isShiftLocked}
                        data-grid-cell={`${index}-actualOutput`}
                        value={row.actualOutput > 0 ? row.actualOutput : ''}
                        placeholder="0"
                        onFocus={(e) => e.target.select()}
                        onClick={(e) => (e.target as HTMLInputElement).select()}
                        onKeyDown={(e) => handleGridKeyDown(e, index, 'actualOutput')}
                        onChange={(e) => {
                          const raw = e.target.value;
                          const parsed = raw === '' ? 0 : parseInt(raw, 10);
                          updateRow(index, { actualOutput: isNaN(parsed) ? 0 : Math.max(0, parsed) });
                        }}
                        title={
                          isShiftLocked
                            ? 'Shift is locked (Read-Only)'
                            : timeBalance.missingCycleTime
                            ? `ERROR: Actual output (${row.actualOutput} pcs) entered, but cycle time is 0!`
                            : timeBalance.isProductionExceeded
                            ? `ERROR: Actual output (${row.actualOutput} pcs × ${row.cycleTime}m = ${timeBalance.productionMinutes}m) alone exceeds shift duration (${timeBalance.shiftMinutes}m)!`
                            : undefined
                        }
                        className={`w-16 mx-auto text-center font-mono font-bold px-1 py-1 rounded border ${
                          timeBalance.isProductionExceeded || timeBalance.missingCycleTime
                            ? 'bg-rose-100 text-rose-900 border-rose-500 ring-2 ring-rose-300'
                            : timeBalance.isOver
                            ? 'bg-rose-50 text-rose-900 border-rose-400'
                            : isActualMissingOnStarted
                            ? 'bg-amber-100/85 text-amber-950 border-amber-400'
                            : isUnderperforming
                            ? 'bg-amber-50 text-amber-900 border-amber-300'
                            : efficiency >= 90 && hasTarget
                            ? 'bg-emerald-50 text-emerald-900 border-emerald-300'
                            : 'bg-white text-slate-900 border-slate-200'
                        } ${
                          isShiftLocked ? 'cursor-not-allowed opacity-75' : 'focus:border-slate-800'
                        } focus:outline-none`}
                      />
                    </td>

                    {/* 8. BREAKDOWN SUB-COLUMNS (NO/DISC, TOOL CHANGE, TOOL FIXING, POWER, OPERATOR, BREAK DOWN, FIX/PROG, REWORK, MISC) — Merged across splits when isMergedGroup */}
                    {(!isMergedGroup || splitIndex === 0) &&
                      BD_KEYS.map((bdKey) => {
                        const val = isMergedGroup
                          ? Number(combinedTotals[bdKey] ?? 0)
                          : Number(row.breakdown?.[bdKey] ?? 0);
                        const cellKey = `${index}_${bdKey}`;
                        const isFocused =
                          activeBdCell?.rowIndex === index && activeBdCell?.field === bdKey;

                        return (
                          <td
                            key={bdKey}
                            rowSpan={isMergedGroup ? splits.length : undefined}
                            className={`px-1 py-1 border-r border-slate-200 text-center transition-colors ${
                              isMergedGroup ? 'bg-sky-50/40 border-l border-slate-200 align-middle' : ''
                            } ${
                              isFocused
                                ? 'bg-blue-50/60'
                                : val > 0
                                ? BD_META[bdKey].cellBackdropClass
                                : ''
                            }`}
                          >
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              disabled={isShiftLocked}
                              readOnly={isShiftLocked}
                              data-grid-cell={`${index}-${bdKey}`}
                              value={
                                bdDrafts[cellKey] !== undefined
                                  ? bdDrafts[cellKey]
                                  : val > 0
                                  ? String(val)
                                  : ''
                              }
                              placeholder="0"
                              onFocus={(e) => {
                                e.target.select();
                                setActiveBdCell({ rowIndex: index, field: bdKey });
                                setBdDrafts((prev) => ({
                                  ...prev,
                                  [cellKey]: val > 0 ? String(val) : '',
                                }));
                              }}
                              onBlur={() => {
                                setBdDrafts((prev) => {
                                  if (prev[cellKey] === undefined) return prev;
                                  const next = { ...prev };
                                  delete next[cellKey];
                                  return next;
                                });
                              }}
                              onClick={(e) => (e.target as HTMLInputElement).select()}
                              onKeyDown={(e) => handleGridKeyDown(e, index, bdKey)}
                              onChange={(e) => {
                                const raw = e.target.value;
                                setBdDrafts((prev) => ({
                                  ...prev,
                                  [cellKey]: raw,
                                }));
                                const parsed = parseFloat(raw);
                                handleBreakdownChange(
                                  index,
                                  bdKey,
                                  raw === '' || isNaN(parsed) ? 0 : Number(Math.max(0, parsed).toFixed(2))
                                );
                              }}
                              className={`w-13 mx-auto text-center font-mono text-xs px-1 py-1 rounded border transition-colors focus:outline-none ${
                                isShiftLocked
                                  ? val > 0
                                    ? `${BD_META[bdKey].activeCellClass} cursor-not-allowed`
                                    : 'cursor-not-allowed opacity-75 border-transparent bg-transparent text-slate-400'
                                  : isFocused
                                  ? 'border-blue-600 ring-2 ring-blue-200 bg-white font-bold text-slate-900'
                                  : val > 0
                                  ? BD_META[bdKey].activeCellClass
                                  : 'text-slate-400 border-transparent hover:border-slate-300 bg-transparent'
                              }`}
                            />
                            {val > 0 && (
                              <div className="text-[10px] leading-none text-slate-700 font-semibold mt-0.5">
                                ({pct(val)}%)
                              </div>
                            )}
                          </td>
                        );
                      })}

                    {/* TOTAL BD & SHIFT TIME BALANCE — Merged across splits when isMergedGroup */}
                    {(!isMergedGroup || splitIndex === 0) && (
                      <td
                        rowSpan={isMergedGroup ? splits.length : undefined}
                        className={`px-1 py-1 border-r-2 border-r-rose-200 text-center font-mono text-[11px] w-[74px] xl:w-[88px] ${
                          isMergedGroup ? 'border-l border-slate-200 align-middle' : ''
                        } ${
                          !isMachineActive
                            ? isMergedGroup
                              ? 'bg-sky-50/40'
                              : 'bg-slate-50/60'
                            : isRowInvalid
                            ? timeBalance.missingCycleTime || timeBalance.isProductionExceeded || timeBalance.isOver
                              ? 'bg-rose-50/80'
                              : 'bg-amber-50/80'
                            : 'bg-emerald-50/30'
                        }`}
                        title={
                          isMachineActive
                            ? isMergedGroup || isSplitMachine
                              ? `Mach Total: ${timeBalance.productionMinutes}m Prod + ${timeBalance.loggedBreakdownMinutes}m BD = ${timeBalance.totalAccountedMinutes}m / ${timeBalance.shiftMinutes}m`
                              : `${runBdMins}m BD | ${runProdMins}m Prod · Mach Total: ${timeBalance.totalAccountedMinutes}m / ${timeBalance.shiftMinutes}m`
                            : 'Idle / No production logged'
                        }
                      >
                        {!isMachineActive ? (
                          <span className="text-slate-400 font-normal">0</span>
                        ) : (
                          <div className="leading-tight space-y-0.5 flex flex-col items-center">
                            <span
                              className={`text-[11px] font-bold tabular-nums leading-tight ${
                                (isMergedGroup ? groupBdTotal : runBdMins) > 0
                                  ? `px-1 py-0.2 rounded border ${TOTAL_DOWNTIME_THEME.badgeClass}`
                                  : 'text-slate-700'
                              }`}
                            >
                              {isMergedGroup ? `${groupBdTotal}m` : `${runBdMins}m`}
                            </span>
                            {timeBalance.missingCycleTime ? (
                              <span
                                className="inline-block px-1 py-0.2 rounded bg-rose-200 text-rose-950 font-extrabold text-[10px] leading-tight border border-rose-400"
                                title={timeBalance.errorMessage}
                              >
                                Set CT
                              </span>
                            ) : bufferOutcome?.applied ? (
                              <span
                                className="inline-flex items-center gap-0.5 px-1 py-0.2 rounded bg-teal-100 text-teal-900 font-bold text-[10px] leading-tight tabular-nums border border-teal-300"
                                title={`Within ±2m buffer — will auto-adjust into ${bufferOutcome.targetLabel} on Save`}
                              >
                                <CheckCircle2 className="w-2.5 h-2.5 text-teal-600 shrink-0" />
                                <span>
                                  {bufferOutcome.delta > 0 ? `+${bufferOutcome.delta}m` : `${bufferOutcome.delta}m`}
                                </span>
                              </span>
                            ) : timeBalance.isProductionExceeded ? (
                              <span
                                className="inline-block px-1 py-0.2 rounded bg-rose-200 text-rose-950 font-extrabold text-[10px] leading-tight tabular-nums border border-rose-400"
                                title={timeBalance.errorMessage}
                              >
                                &gt;{timeBalance.shiftMinutes}m
                              </span>
                            ) : timeBalance.isOver ? (
                              <span
                                className="inline-block px-1 py-0.2 rounded bg-rose-100 text-rose-900 font-extrabold text-[10px] leading-tight tabular-nums border border-rose-300"
                                title={timeBalance.errorMessage}
                              >
                                +{Math.abs(timeBalance.unaccountedMinutes)}m
                              </span>
                            ) : timeBalance.unaccountedMinutes > 0 ? (
                              <button
                                type="button"
                                disabled={isShiftLocked}
                                onClick={() => !isShiftLocked && handleFillUnaccountedBd(index)}
                                className={`inline-flex items-center gap-0.5 px-1 py-0.2 rounded font-bold text-[10px] leading-tight tabular-nums transition-colors border ${
                                  isShiftLocked
                                    ? 'bg-slate-100 text-slate-500 border-slate-200 cursor-not-allowed'
                                    : 'bg-amber-100 hover:bg-amber-200 text-amber-900 border-amber-300 cursor-pointer'
                                }`}
                                title={
                                  isShiftLocked
                                    ? 'Shift is locked (Read-Only)'
                                    : `Machine Group: Productive (${timeBalance.productionMinutes}m) + Breakdown (${timeBalance.loggedBreakdownMinutes}m) = ${timeBalance.totalAccountedMinutes}m. Click to auto-fill +${timeBalance.unaccountedMinutes}m into ${
                                        activeBdCell?.rowIndex === index
                                          ? BD_META[activeBdCell.field].shortLabel
                                          : 'NO/DISC'
                                      } of this run so total time equals ${timeBalance.shiftMinutes}m`
                                }
                              >
                                <span>-{timeBalance.unaccountedMinutes}m</span>
                                {!isShiftLocked && <span className="underline font-extrabold">+Fill</span>}
                              </button>
                            ) : (
                              <span
                                className="inline-flex items-center gap-0.5 px-1 py-0.2 rounded bg-emerald-100 text-emerald-800 font-bold text-[10px] leading-tight tabular-nums border border-emerald-300"
                                title={
                                  timeBalance.isFullTargetBalanced && (timeBalance.cycleRemainderMinutes ?? 0) > 0
                                    ? `Balanced ✓ (100% Target · ${timeBalance.cycleRemainderMinutes}m rem.)`
                                    : `${timeBalance.shiftMinutes}m Balanced (0m unaccounted)`
                                }
                              >
                                <CheckCircle2 className="w-2.5 h-2.5 text-emerald-600 shrink-0" />
                                <span>0m</span>
                              </span>
                            )}
                          </div>
                        )}
                      </td>
                    )}

                    {/* 10. REMARKS */}
                    <td className="px-1 py-1 border-r border-slate-200 w-[88px] xl:w-[115px] max-w-[120px]">
                      <input
                        type="text"
                        disabled={isShiftLocked}
                        readOnly={isShiftLocked}
                        value={row.remarks}
                        onChange={(e) => updateRow(index, { remarks: e.target.value })}
                        placeholder="Note..."
                        title={row.remarks || 'Add remark'}
                        className={`w-full bg-transparent px-1.5 py-1 rounded border border-transparent truncate ${
                          isShiftLocked
                            ? 'cursor-not-allowed opacity-75'
                            : 'hover:border-slate-300 focus:border-slate-800 focus:bg-white'
                        } text-xs text-slate-800 focus:outline-none`}
                      />
                    </td>

                    {/* 11. EFFICIENCY % & BALANCE */}
                    <td
                      className="px-1 py-1 text-center border-r border-slate-200 font-mono w-[72px] xl:w-[88px]"
                      title={
                        isMachineActive
                          ? `Eff: ${hasTarget ? `${efficiency}%` : '—'} | Mach Total: ${timeBalance.productionMinutes}m Prod + ${timeBalance.loggedBreakdownMinutes}m BD = ${timeBalance.totalAccountedMinutes}m / ${timeBalance.shiftMinutes}m${
                              bufferOutcome?.applied
                                ? ` | Within ±2m buffer → ${bufferOutcome.targetLabel}`
                                : ''
                            }`
                          : 'Idle / No target'
                      }
                    >
                      <div className="flex flex-col items-center justify-center gap-0.5 leading-tight">
                        {!hasTarget ? (
                          <span className="text-slate-400 font-normal text-[11px] leading-tight">—</span>
                        ) : (
                          <span
                            className={`inline-block px-1.5 py-0.5 rounded text-[11px] leading-tight tabular-nums font-bold ${
                              efficiency >= 90
                                ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                                : efficiency >= 75
                                ? 'bg-amber-100 text-amber-800 border border-amber-300'
                                : 'bg-rose-100 text-rose-800 border border-rose-300'
                            }`}
                          >
                            {efficiency}%
                          </span>
                        )}
                        {isMachineActive && (
                          <span
                            className={`inline-block px-1 py-0.2 rounded text-[10px] leading-tight tabular-nums font-semibold ${
                              bufferOutcome?.applied
                                ? 'bg-teal-50 text-teal-800 border border-teal-200'
                                : timeBalance.missingCycleTime || timeBalance.isProductionExceeded || timeBalance.isOver
                                ? 'bg-rose-50 text-rose-700 border border-rose-200'
                                : timeBalance.unaccountedMinutes > 0
                                ? 'bg-amber-50 text-amber-800 border border-amber-200'
                                : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            }`}
                          >
                            {bufferOutcome?.applied
                              ? `${bufferOutcome.delta > 0 ? `+${bufferOutcome.delta}m` : `${bufferOutcome.delta}m`}`
                              : timeBalance.missingCycleTime
                              ? 'CT?'
                              : timeBalance.isProductionExceeded || timeBalance.isOver
                              ? `+${Math.abs(timeBalance.unaccountedMinutes)}m`
                              : timeBalance.unaccountedMinutes > 0
                              ? `-${timeBalance.unaccountedMinutes}m`
                              : '0m'}
                          </span>
                        )}
                      </div>
                    </td>

                    {/* ACTION / KIOSK LINK */}
                    <td className="px-1 py-1 text-center w-11">
                      <button
                        type="button"
                        onClick={() => {
                          if (onOpenMachine) {
                            onOpenMachine({ machineId: row.machineId, date: currentDate, shift: currentShift, line: currentLine, fromTab: "sheet" });
                          } else {
                            onOpenMachineInKiosk?.(row.machineId);
                          }
                        }}
                        title={`Open ${row.machineName} in Operator Kiosk`}
                        className="p-1 text-slate-400 hover:text-slate-900 hover:bg-slate-200 rounded transition-colors"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>

            {/* Exact Grouped Summary Footer */}
            <tfoot className="sticky bottom-0 z-20 shadow-[0_-3px_6px_rgba(0,0,0,0.18)]">
              <tr className="bg-slate-900 text-slate-100 font-bold border-t-2 border-slate-700 text-xs">
                <td colSpan={2} className="px-3 py-3 border-r border-slate-800 text-left">
                  SHIFT TOTALS ({activeMachineCount} Active Machines)
                </td>
                <td className="px-2 py-3 border-r border-slate-800 text-slate-400 font-normal">
                  —
                </td>
                <td className="px-2 py-3 border-r border-slate-800 text-slate-400 font-normal">
                  —
                </td>
                <td className="px-2 py-3 border-r border-slate-800 text-slate-400 font-normal">
                  —
                </td>
                <td className="px-2 py-3 border-r border-slate-800 text-center text-slate-400 font-normal">
                  —
                </td>
                <td className="px-2 py-3 border-r border-slate-800 text-center font-mono text-amber-300">
                  {totalOtMinutes > 0 ? (
                    <div>
                      <div>+{totalOtMinutes}m</div>
                      <div className="text-[10px] text-amber-400/80 font-normal">({otMachineCount} mach)</div>
                    </div>
                  ) : (
                    <span className="text-slate-500 font-normal">0m</span>
                  )}
                </td>
                <td className="px-2 py-3 border-r border-slate-800 text-center font-mono text-slate-200">
                  {totalStd}
                </td>
                <td className="px-2 py-3 border-r border-slate-800 text-center font-mono text-emerald-400 bg-slate-800">
                  {totalAct}
                </td>
                <td className={`px-1 py-3 border-r border-slate-800 text-center font-mono ${BD_META.noDisc.darkFooterTextClass}`}>
                  {totalNoDisc}m
                  {renderFooterPct(totalNoDisc)}
                </td>
                <td className={`px-1 py-3 border-r border-slate-800 text-center font-mono ${BD_META.change.darkFooterTextClass}`}>
                  {totalChange}m
                  {renderFooterPct(totalChange)}
                </td>
                <td className={`px-1 py-3 border-r border-slate-800 text-center font-mono ${BD_META.toolFixing.darkFooterTextClass}`}>
                  {totalToolFixing}m
                  {renderFooterPct(totalToolFixing)}
                </td>
                <td className={`px-1 py-3 border-r border-slate-800 text-center font-mono ${BD_META.power.darkFooterTextClass}`}>
                  {totalPower}m
                  {renderFooterPct(totalPower)}
                </td>
                <td className={`px-1 py-3 border-r border-slate-800 text-center font-mono ${BD_META.operator.darkFooterTextClass}`}>
                  {totalOperator}m
                  {renderFooterPct(totalOperator)}
                </td>
                <td className={`px-1 py-3 border-r border-slate-800 text-center font-mono ${BD_META.machineBreakdown.darkFooterTextClass}`}>
                  {totalMachineBd}m
                  {renderFooterPct(totalMachineBd)}
                </td>
                <td className={`px-1 py-3 border-r border-slate-800 text-center font-mono ${BD_META.fixProgSettings.darkFooterTextClass}`}>
                  {totalFixProg}m
                  {renderFooterPct(totalFixProg)}
                </td>
                <td className={`px-1 py-3 border-r border-slate-800 text-center font-mono ${BD_META.rework.darkFooterTextClass}`}>
                  {totalReworkBd}m
                  {renderFooterPct(totalReworkBd)}
                </td>
                <td className={`px-1 py-3 border-r border-slate-800 text-center font-mono ${BD_META.miscellaneous.darkFooterTextClass}`}>
                  {totalMisc}m
                  {renderFooterPct(totalMisc)}
                </td>
                <td className={`px-2 py-3 border-r border-slate-800 text-center font-mono bg-slate-800 ${TOTAL_DOWNTIME_THEME.textDarkClass}`}>
                  {grandBreakdown}m
                  {renderFooterPct(grandBreakdown)}
                </td>
                <td
                  className="px-1 py-2 border-r border-slate-800 text-[10px] leading-tight w-[88px] xl:w-[115px] max-w-[120px]"
                  title={
                    unbalancedCount > 0
                      ? `Variance: ${totalAct - totalStd >= 0 ? `+${totalAct - totalStd}` : `${totalAct - totalStd}`} pcs | ${unbalancedCount} machine(s) have time mismatches`
                      : `Variance: ${totalAct - totalStd >= 0 ? `+${totalAct - totalStd}` : `${totalAct - totalStd}`} pcs | All active machines balanced (${shiftWorkingMinutes}m${totalOtMinutes > 0 ? ` + ${totalOtMinutes}m OT` : ''})`
                  }
                >
                  <div className="text-slate-300 font-semibold truncate tabular-nums">
                    Var: {totalAct - totalStd >= 0 ? `+${totalAct - totalStd}` : `${totalAct - totalStd}`}
                  </div>
                  {unbalancedCount > 0 ? (
                    <div className="mt-0.5 text-rose-300 font-bold flex items-center gap-0.5 truncate">
                      <AlertTriangle className="w-2.5 h-2.5 text-rose-400 shrink-0" />
                      <span className="truncate">{unbalancedCount} err</span>
                    </div>
                  ) : activeMachineCount > 0 ? (
                    <div className="mt-0.5 text-emerald-400 font-semibold flex items-center gap-0.5 truncate">
                      <CheckCircle2 className="w-2.5 h-2.5 text-emerald-400 shrink-0" />
                      <span className="truncate">Balanced</span>
                    </div>
                  ) : null}
                </td>
                <td className="px-1 py-2 border-r border-slate-800 text-center font-mono text-xs w-[72px] xl:w-[88px]">
                  <span
                    className={`inline-block px-1.5 py-0.5 rounded tabular-nums ${
                      overallEfficiency >= 90
                        ? 'bg-emerald-500 text-slate-950 font-extrabold'
                        : overallEfficiency >= 75
                        ? 'bg-amber-400 text-slate-950 font-extrabold'
                        : 'bg-rose-500 text-white font-extrabold'
                    }`}
                  >
                    {overallEfficiency}%
                  </span>
                </td>
                <td className="px-1 py-2 w-11"></td>
              </tr>
            </tfoot>
          </table>
        </div>

        {/* Legend & Factory Supervisor Instructions */}
        <div className="bg-slate-50 border-t border-slate-200 px-4 py-3 flex flex-wrap items-center justify-between gap-4 text-xs text-slate-600">
          <div className="flex items-center gap-4 flex-wrap">
            <span className="font-semibold text-slate-700 flex items-center gap-1">
              <Info className="w-3.5 h-3.5 text-slate-400" /> Efficiency Thresholds:
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded bg-emerald-500 inline-block" />
              <span>Target Met: <strong>≥ 90%</strong></span>
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded bg-amber-500 inline-block" />
              <span>Moderate: <strong>75% – 89%</strong></span>
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded bg-rose-500 inline-block" />
              <span>Critical Shortfall: <strong>&lt; 75%</strong></span>
            </span>
          </div>

          <div className="text-slate-500 text-[11px]">
            Arrow Keys / Enter / TAB navigate cells. Click &apos;+Fill&apos; badge to auto-balance shift minutes.
          </div>
        </div>
      </div>

      {/* ================================================================= */}
      {/* SHIFT FINISHED PRODUCTION (TOTAL ITEM PRODUCTION PER SHIFT)       */}
      {/* ================================================================= */}
      <div className="bg-white rounded-lg border-2 border-teal-300 border-t-4 border-t-teal-600 shadow-2xs overflow-hidden mt-3">
        {/* Header Strip */}
        <div className="bg-teal-950 text-white px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded bg-teal-900 border border-teal-500/60 flex items-center justify-center text-teal-300 font-bold text-sm">
              📦
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-sm font-bold tracking-tight text-white">
                  Shift Finished Production (Item Totals)
                </h3>
                <span className="text-[10px] font-bold uppercase tracking-wider bg-teal-900 text-teal-200 border border-teal-500/40 px-2 py-0.5 rounded">
                  Authoritative Finished Output
                </span>
                {displayedFinishedItems.some((it) => it.totalProduction <= 0) && (
                  <span className="text-[10px] font-bold uppercase tracking-wider bg-amber-500/20 text-amber-200 border border-amber-400/50 px-2 py-0.5 rounded">
                    {displayedFinishedItems.filter((it) => it.totalProduction <= 0).length} Pending Entry
                  </span>
                )}
              </div>
              <p className="text-[11px] text-teal-200/80 mt-0.5">
                Enter total finished pieces produced for each item on this shift. Machine OEE above is tracked separately.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            {/* Quick Add Product Dropdown */}
            {!isReadOnly && availableToAddItems.length > 0 && (
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-slate-400 font-medium">Add Item:</span>
                <select
                  value=""
                  onChange={(e) => {
                    if (e.target.value) handleAddManualItem(e.target.value);
                  }}
                  className="bg-slate-800 border border-slate-700 text-white text-xs rounded px-2.5 py-1.5 focus:outline-none focus:border-emerald-500 cursor-pointer"
                >
                  <option value="" disabled>
                    + Add Item to Shift...
                  </option>
                  {availableToAddItems.map((it) => (
                    <option key={it.id} value={it.id}>
                      {it.itemCode ? `[${it.itemCode}] ` : ""}{it.itemName}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {!isReadOnly && (
              <button
                type="button"
                onClick={handleSaveWithValidation}
                disabled={isSaving}
                className={`px-3.5 py-1.5 text-xs font-bold rounded flex items-center gap-1.5 transition-colors shadow-xs disabled:opacity-60 disabled:cursor-not-allowed ${
                  unbalancedCount > 0
                    ? 'bg-rose-600 hover:bg-rose-700 text-white'
                    : 'bg-emerald-600 hover:bg-emerald-500 text-slate-950'
                }`}
              >
                {isSaving ? (
                  <span>Saving to Cloud...</span>
                ) : (
                  <span>Save Shift & Finished Output</span>
                )}
              </button>
            )}
          </div>
        </div>

        {/* Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-teal-50/90 border-b border-teal-200 text-teal-950 font-bold uppercase tracking-wider text-[11px]">
                <th className="py-2.5 px-3">Item Code & Name</th>
                <th className="py-2.5 px-3">Machine Ops Logged (Reference Only)</th>
                <th className="py-2.5 px-3 w-48 text-right">Total Production (Finished Pcs)</th>
                <th className="py-2.5 px-3 w-64">Remarks (Optional)</th>
                {!isReadOnly && <th className="py-2.5 px-3 w-16 text-center">Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {displayedFinishedItems.length === 0 ? (
                <tr>
                  <td colSpan={isReadOnly ? 4 : 5} className="py-8 text-center text-slate-500 italic">
                    No products assigned to machine rows above yet. Assign an item to a machine or use &apos;+ Add Item&apos; above.
                  </td>
                </tr>
              ) : (
                displayedFinishedItems.map((item) => {
                  const isMissingFinishedQty = (Number(item.totalProduction) || 0) <= 0;
                  return (
                  <tr
                    key={item.itemKey}
                    className={`transition-colors ${
                      isMissingFinishedQty
                        ? 'bg-amber-50/45 hover:bg-amber-50/75'
                        : 'hover:bg-teal-50/30'
                    }`}
                  >
                    {/* Item Code & Name */}
                    <td className="py-2.5 px-3">
                      <div className="flex items-center gap-2 flex-wrap">
                        {item.itemCode && (
                          <span className="font-mono font-bold text-slate-700 bg-slate-100 border border-slate-200 px-1.5 py-0.5 rounded text-[11px]">
                            {item.itemCode}
                          </span>
                        )}
                        <span className="font-semibold text-slate-900">
                          {item.itemName}
                        </span>
                        {!item.hasMachineRows && (
                          <span className="text-[10px] font-bold uppercase tracking-wider bg-amber-100 text-amber-800 border border-amber-300 px-1.5 py-0.2 rounded">
                            Manual
                          </span>
                        )}
                        {isMissingFinishedQty && (
                          <span className="text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300 px-1.5 py-0.2 rounded">
                            Pending Qty
                          </span>
                        )}
                      </div>
                    </td>

                    {/* Machine Ops Logged */}
                    <td className="py-2.5 px-3">
                      {item.opsSummary.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {item.opsSummary.map((op, idx) => (
                            <span
                              key={idx}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-700 text-[11px] font-mono"
                            >
                              <strong className="text-slate-900">{op.op}:</strong>{" "}
                              <span>{op.totalAct.toLocaleString()} pcs</span>
                            </span>
                          ))}
                        </div>
                      ) : (
                        <span className="text-slate-400 text-[11px] italic">
                          No machine operations logged on this shift
                        </span>
                      )}
                    </td>

                    {/* Total Production (Finished Pcs) Input */}
                    <td className="py-2 px-3 text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        <input
                          type="number"
                          min="0"
                          step="1"
                          disabled={isReadOnly}
                          value={item.totalProduction > 0 ? item.totalProduction : ""}
                          placeholder="0"
                          onChange={(e) =>
                            handleUpdateFinishedItem(item.itemKey, "totalProduction", e.target.value)
                          }
                          className={`w-36 text-right font-mono font-bold text-sm px-2.5 py-1 rounded border focus:bg-white text-slate-900 focus:outline-none disabled:bg-slate-100 disabled:text-slate-500 ${
                            isMissingFinishedQty && !isReadOnly
                              ? 'border-amber-400 bg-amber-50/80 focus:border-amber-600 ring-1 ring-amber-200'
                              : 'border-teal-400 bg-emerald-50/40 focus:border-teal-600'
                          }`}
                        />
                        <span className="text-[11px] font-medium text-slate-500 w-7 text-left">
                          pcs
                        </span>
                      </div>
                    </td>

                    {/* Remarks Input */}
                    <td className="py-2 px-3">
                      <input
                        type="text"
                        disabled={isReadOnly}
                        value={item.remarks || ""}
                        placeholder="e.g. Packed for dispatch"
                        onChange={(e) =>
                          handleUpdateFinishedItem(item.itemKey, "remarks", e.target.value)
                        }
                        className="w-full text-xs px-2.5 py-1 rounded border border-slate-200 focus:border-slate-600 bg-slate-50 focus:bg-white text-slate-800 focus:outline-none disabled:bg-slate-100 disabled:text-slate-500"
                      />
                    </td>

                    {/* Action (Remove manual item only) */}
                    {!isReadOnly && (
                      <td className="py-2 px-3 text-center">
                        {!item.hasMachineRows ? (
                          <button
                            type="button"
                            onClick={() => handleRemoveManualItem(item.itemKey)}
                            title="Remove manual item from finished list"
                            className="text-slate-400 hover:text-rose-600 p-1 rounded hover:bg-rose-50 transition-colors"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        ) : (
                          <span
                            className="text-[10px] text-slate-400 font-mono"
                            title="Derived from shift machine row above"
                          >
                            —
                          </span>
                        )}
                      </td>
                    )}
                  </tr>
                  );
                })
              )}
            </tbody>
            <tfoot className="bg-slate-50 border-t-2 border-slate-300 font-bold text-xs">
              <tr>
                <td colSpan={2} className="py-2.5 px-3 text-slate-700">
                  Total Finished Pcs This Shift:
                </td>
                <td className="py-2.5 px-3 text-right font-mono text-sm text-emerald-700 font-black">
                  {totalFinishedPcsThisShift.toLocaleString()} pcs
                </td>
                <td colSpan={isReadOnly ? 1 : 2} className="py-2.5 px-3 text-slate-500 text-[11px] font-normal">
                  Authoritative finished goods count for {selectedLine} • {selectedShift}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
      </div>

      <SupervisorRequiredModal
        isOpen={showSupervisorModal}
        logDate={currentDate}
        shift={currentShift}
        line={currentLine}
        attemptedAction={supervisorModalAction}
        onClose={() => setShowSupervisorModal(false)}
        onFocusSupervisor={handleFocusSupervisorInput}
      />

      {/* Compact Inline Modal / Popover for Quick Creating Operators & Items */}
      {(quickAddOperatorRowIdx !== null || quickAddItemRowIdx !== null) && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs">
          <div className="bg-white rounded-xl shadow-2xl border border-slate-200 w-full max-w-md overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            {/* Header */}
            <div className="px-5 py-3.5 bg-slate-900 text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                {quickAddOperatorRowIdx !== null ? (
                  <UserPlus className="w-4 h-4 text-emerald-400" />
                ) : (
                  <PackagePlus className="w-4 h-4 text-emerald-400" />
                )}
                <h3 className="text-sm font-bold tracking-tight">
                  {quickAddOperatorRowIdx !== null
                    ? 'Add New Operator'
                    : 'Add New Item & Operation'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (isInlineSaving) return;
                  setQuickAddOperatorRowIdx(null);
                  setQuickAddItemRowIdx(null);
                  setNewOperatorName('');
                  setNewItemCode('');
                  setNewItemName('');
                  setNewItemOperation('');
                }}
                className="text-slate-400 hover:text-white p-1 rounded transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Form Body */}
            {quickAddOperatorRowIdx !== null ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (quickAddOperatorRowIdx !== null) {
                    handleQuickCreateOperator(quickAddOperatorRowIdx);
                  }
                }}
                className="p-5 space-y-4"
              >
                {quickAddError && (
                  <div className="p-2.5 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-md font-medium">
                    {quickAddError}
                  </div>
                )}
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Operator Full Name *
                  </label>
                  <input
                    type="text"
                    autoFocus
                    required
                    value={newOperatorName}
                    onChange={(e) => setNewOperatorName(e.target.value)}
                    placeholder="e.g. Ramesh Kumar"
                    className="w-full text-xs px-3 py-2 border border-slate-300 rounded-md focus:border-slate-800 focus:outline-none"
                  />
                  {quickAddOperatorRowIdx !== null && rows[quickAddOperatorRowIdx] && (
                    <p className="mt-1.5 text-[11px] text-slate-500">
                      Will be assigned immediately to machine{' '}
                      <strong>{rows[quickAddOperatorRowIdx].machineName}</strong>.
                    </p>
                  )}
                </div>
                <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    disabled={isInlineSaving}
                    onClick={() => {
                      setQuickAddOperatorRowIdx(null);
                      setNewOperatorName('');
                    }}
                    className="px-3 py-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isInlineSaving || !newOperatorName.trim()}
                    className="px-4 py-1.5 text-xs font-bold text-white bg-slate-900 hover:bg-slate-800 disabled:bg-slate-400 rounded-md shadow-xs transition-colors"
                  >
                    {isInlineSaving ? 'Adding...' : 'Add & Assign'}
                  </button>
                </div>
              </form>
            ) : (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (quickAddItemRowIdx !== null) {
                    handleQuickCreateItem(quickAddItemRowIdx);
                  }
                }}
                className="p-5 space-y-3.5"
              >
                {quickAddError && (
                  <div className="p-2.5 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-md font-medium">
                    {quickAddError}
                  </div>
                )}
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Item Code / Part No. *
                  </label>
                  <input
                    type="text"
                    autoFocus
                    required
                    value={newItemCode}
                    onChange={(e) => setNewItemCode(e.target.value)}
                    placeholder="e.g. DRG-101"
                    className="w-full text-xs px-3 py-2 border border-slate-300 rounded-md font-mono focus:border-slate-800 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Item / Component Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={newItemName}
                    onChange={(e) => setNewItemName(e.target.value)}
                    placeholder="e.g. Differential Housing"
                    className="w-full text-xs px-3 py-2 border border-slate-300 rounded-md focus:border-slate-800 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Operation Description *
                  </label>
                  <input
                    type="text"
                    required
                    value={newItemOperation}
                    onChange={(e) => setNewItemOperation(e.target.value)}
                    placeholder="e.g. OP-10 Turning"
                    className="w-full text-xs px-3 py-2 border border-slate-300 rounded-md focus:border-slate-800 focus:outline-none"
                  />
                  {quickAddItemRowIdx !== null && rows[quickAddItemRowIdx] && (
                    <p className="mt-1.5 text-[11px] text-slate-500">
                      Will be assigned immediately to machine{' '}
                      <strong>{rows[quickAddItemRowIdx].machineName}</strong>.
                    </p>
                  )}
                </div>
                <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    disabled={isInlineSaving}
                    onClick={() => {
                      setQuickAddItemRowIdx(null);
                      setNewItemCode('');
                      setNewItemName('');
                      setNewItemOperation('');
                    }}
                    className="px-3 py-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={
                      isInlineSaving ||
                      !newItemCode.trim() ||
                      !newItemName.trim() ||
                      !newItemOperation.trim()
                    }
                    className="px-4 py-1.5 text-xs font-bold text-white bg-slate-900 hover:bg-slate-800 disabled:bg-slate-400 rounded-md shadow-xs transition-colors"
                  >
                    {isInlineSaving ? 'Adding...' : 'Add & Assign'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default DailyShiftSheet;