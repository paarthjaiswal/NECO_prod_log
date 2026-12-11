"use client";

import React, { useState, useEffect, useRef, useTransition, useMemo, useCallback } from "react";
import dynamic from "next/dynamic";
import Header from "@/components/Header";
import { DailyShiftSheet } from "@/components/DailyShiftSheet";
import { OperatorKiosk } from "@/components/OperatorKiosk";
import {
  ActiveTab,
  MachineMaster,
  MachineShiftRow,
  MasterDataState,
  ShiftType,
  ShiftLockInfo,
  OpenMachineParams,
  ShiftItemProductionRow,
} from "@/types";
import {
  getShiftSheetRows,
  saveShiftSheetRows,
  getShiftItemProduction,
  saveShiftItemProduction,
  getShiftLineIncharge,
  saveShiftLineIncharge,
  updateSingleMachineLog,
  saveMachineRuns,
  getMasterData,
  getFactoryTimeContext,
  checkShiftEditWindow,
} from "@/actions/shiftActions";
import {
  PRODUCTION_LINES,
  SHIFTS,
} from "@/data/initialData";
import {
  calculateMachineGroupTimeBalance,
  calculateTotalBreakdown,
  evaluateShiftLock,
  isShiftRowEmpty,
} from "@/services/storageService";
import { resolveMachineGroupTwoMinuteBuffer } from "@/lib/timeBuffer";
import { ENFORCE_SHIFT_TIME_LOCKS } from "@/lib/editLockConfig";
import { useFeedback } from "@/context/FeedbackContext";

// Lazy-loaded: zero RAM impact on shop-floor PCs unless clicked
const AnalyticsPreview = dynamic(
  () => import("@/components/AnalyticsPreview"),
  {
    loading: () => (
      <div className="p-6 text-sm text-slate-600">Loading Analytics...</div>
    ),
  }
);

const MasterDataSettings = dynamic(
  () => import("@/components/MasterDataSettings"),
  {
    loading: () => (
      <div className="p-6 text-sm text-slate-600">Loading Settings...</div>
    ),
  }
);

const DRAFT_STORAGE_KEY = "shopfloor_unsaved_draft";

const getDraftKey = (date: string, shift: string, line: string) =>
  `${DRAFT_STORAGE_KEY}:${date}:${shift}:${line}`;

const parseIstMs = (str?: string): number => {
  if (!str) return Date.now();
  const clean = str.trim().replace(" ", "T");
  const parsed =
    clean.includes("+") ||
    clean.includes("Z") ||
    (clean.length > 10 && clean.slice(10).includes("-"))
      ? new Date(clean).getTime()
      : new Date(`${clean}+05:30`).getTime();
  return Number.isNaN(parsed) ? Date.now() : parsed;
};

const formatMsToIstString = (ms: number): string => {
  const d = new Date(ms);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(d);
  const getPart = (type: string) =>
    parts.find((p) => p.type === type)?.value || "";
  const year = getPart("year");
  const month = getPart("month");
  const day = getPart("day");
  const hour = getPart("hour") === "24" ? "00" : getPart("hour");
  const minute = getPart("minute");
  const second = getPart("second");
  return `${year}-${month}-${day}T${hour}:${minute}:${second}+05:30`;
};

/**
 * Ensures that every permanent machine belonging to the target line in Master Data
 * (with status !== "disabled") exists in the rows array.
 * - Preserves existing machine runs and their user-entered data, ordered by runNo.
 * - Generates 1 default blank row with runNo: 1 for any line machine lacking rows.
 * - Normalizes srNo sequentially (1, 2, 3...) based on line machines order.
 * - Appends valid temporary machines (isTempMachine or machineId starts with "temp_") for this line.
 */
function isPopulatedUiRow(r: MachineShiftRow): boolean {
  return !isShiftRowEmpty(r);
}

export function ensureAllLineMachinesInRows(
  currentRows: MachineShiftRow[],
  lineMachines: MachineMaster[],
  date: string,
  shift: ShiftType,
  line: string,
  shiftWorkingMinutes: number
): MachineShiftRow[] {
  const normalize = (s?: string | null) => (s || "").trim().toLowerCase();
  const extractCode = (s?: string | null) => {
    if (!s) return "";
    const m = s.trim().match(/^(Shift\s+[A-Za-z0-9]+)/i);
    return m ? m[1].toLowerCase() : s.trim().toLowerCase();
  };
  const normTargetDate = (date || "").trim();
  const targetShiftCode = extractCode(shift);
  const targetLine = normalize(line || "Line 1");
  const result: MachineShiftRow[] = [];
  const assignedRowIds = new Set<string>();

  // 1. Permanent machines in lineMachines order
  lineMachines.forEach((machine, mIdx) => {
    const srNo = mIdx + 1;
    const machNormName = normalize(machine.name);

    // Checks whether machine already exists in currentRows using both machine.id OR machine.name
    const matchingRows = (currentRows || []).filter((r) => {
      if (r.isTempMachine || String(r.machineId || "").startsWith("temp_")) return false;
      // Guard against rows belonging to a different date, shift, or line
      if (r.date && normTargetDate && r.date.trim() !== normTargetDate) return false;
      if (r.line && targetLine && normalize(r.line) !== targetLine) return false;
      if (r.shift && targetShiftCode) {
        const rShiftCode = extractCode(r.shift);
        if (rShiftCode && rShiftCode !== targetShiftCode) return false;
      }

      return (
        r.machineId === machine.id ||
        Boolean(machNormName && normalize(r.machineName) === machNormName)
      );
    });

    if (matchingRows.length > 0) {
      // Deduplicate runs with the same runNo: keep populated over empty
      const byRunNo = new Map<number, MachineShiftRow>();
      for (const r of matchingRows) {
        const runNo = Number(r.runNo) || 1;
        const existing = byRunNo.get(runNo);
        if (!existing) {
          byRunNo.set(runNo, r);
        } else {
          if (!isPopulatedUiRow(existing) && isPopulatedUiRow(r)) {
            byRunNo.set(runNo, r);
          }
        }
      }

      const deduplicatedRuns = Array.from(byRunNo.values()).sort(
        (a, b) => (Number(a.runNo) || 1) - (Number(b.runNo) || 1)
      );
      const isMergedGroup =
        deduplicatedRuns.length >= 2 && deduplicatedRuns.every((r) => Boolean(r.isMergedDt));

      deduplicatedRuns.forEach((r, runIdx) => {
        if (r.id) assignedRowIds.add(r.id);
        const otMins = Math.max(0, Number(r.overtimeMinutes) || 0);
        const baseMins =
          shiftWorkingMinutes ||
          r.shiftWorkingMinutes ||
          Math.max(0, (r.totalWorkingMinutes || 1305) - otMins) ||
          1305;
        result.push({
          ...r,
          date: date || r.date,
          shift: shift || r.shift,
          line: line || r.line,
          srNo,
          runNo: Number(r.runNo) || runIdx + 1,
          isTempMachine: false,
          machineId: machine.id,
          machineName: machine.name,
          machineCode: machine.code || r.machineCode || undefined,
          totalWorkingMinutes: isMergedGroup
            ? Number(r.totalWorkingMinutes) || baseMins
            : baseMins + otMins,
          shiftWorkingMinutes: baseMins,
          overtimeMinutes: otMins,
        });
      });
    } else {
      result.push({
        id: `${date}_${shift}_${line}_${machine.id}`,
        date,
        shift,
        line,
        srNo,
        runNo: 1,
        isTempMachine: false,
        machineId: machine.id,
        machineName: machine.name,
        machineCode: machine.code || undefined,
        operatorName: "",
        itemId: "",
        itemName: "",
        operation: "",
        cycleTime: 0,
        totalWorkingMinutes: shiftWorkingMinutes || 1305,
        shiftWorkingMinutes: shiftWorkingMinutes || 1305,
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
      });
    }
  });

  // 2. Temporary machines for this line
  const tempRows = (currentRows || []).filter(
    (r) =>
      !assignedRowIds.has(r.id) &&
      (Boolean(r.isTempMachine) === true || String(r.machineId || "").startsWith("temp_")) &&
      (!r.date || !normTargetDate || r.date.trim() === normTargetDate) &&
      (!r.line || normalize(r.line || line || "Line 1") === targetLine) &&
      (!r.shift || !targetShiftCode || !extractCode(r.shift) || extractCode(r.shift) === targetShiftCode)
  );

  const tempGroups = new Map<string, MachineShiftRow[]>();
  for (const r of tempRows) {
    const key = r.machineId;
    if (!tempGroups.has(key)) {
      tempGroups.set(key, []);
    }
    tempGroups.get(key)!.push(r);
  }

  let nextSrNo = lineMachines.length + 1;
  for (const [, runs] of tempGroups.entries()) {
    const byRunNo = new Map<number, MachineShiftRow>();
    for (const r of runs) {
      const runNo = Number(r.runNo) || 1;
      const existing = byRunNo.get(runNo);
      if (!existing) {
        byRunNo.set(runNo, r);
      } else if (!isPopulatedUiRow(existing) && isPopulatedUiRow(r)) {
        byRunNo.set(runNo, r);
      }
    }
    const deduplicatedRuns = Array.from(byRunNo.values()).sort(
      (a, b) => (Number(a.runNo) || 1) - (Number(b.runNo) || 1)
    );

    const isMergedTempGroup =
      deduplicatedRuns.length >= 2 && deduplicatedRuns.every((r) => Boolean(r.isMergedDt));

    deduplicatedRuns.forEach((r, runIdx) => {
      const otMins = Math.max(0, Number(r.overtimeMinutes) || 0);
      const baseMins =
        shiftWorkingMinutes ||
        r.shiftWorkingMinutes ||
        Math.max(0, (r.totalWorkingMinutes || 1305) - otMins) ||
        1305;
      result.push({
        ...r,
        date: date || r.date,
        shift: shift || r.shift,
        line: line || r.line,
        srNo: nextSrNo,
        runNo: Number(r.runNo) || runIdx + 1,
        isTempMachine: true,
        totalWorkingMinutes: isMergedTempGroup
          ? Number(r.totalWorkingMinutes) || baseMins
          : baseMins + otMins,
        shiftWorkingMinutes: baseMins,
        overtimeMinutes: otMins,
      });
    });
    nextSrNo++;
  }

  // 3. Final deduplication pass:
  // Group rows by canonical key (row.machineId || normalize(row.machineName)).
  // If a machine has multiple rows with the same runNo, keep ONLY the populated row (or first row)
  // and discard the duplicate empty row.
  const finalGrouped = new Map<string, Map<number, MachineShiftRow>>();
  const finalOrderedKeys: string[] = [];

  for (const row of result) {
    const canonKey = row.machineId || normalize(row.machineName);
    if (!finalGrouped.has(canonKey)) {
      finalGrouped.set(canonKey, new Map());
      finalOrderedKeys.push(canonKey);
    }
    const runMap = finalGrouped.get(canonKey)!;
    const runNo = Number(row.runNo) || 1;
    const existing = runMap.get(runNo);
    if (!existing) {
      runMap.set(runNo, row);
    } else {
      if (!isPopulatedUiRow(existing) && isPopulatedUiRow(row)) {
        runMap.set(runNo, row);
      }
    }
  }

  const finalResult: MachineShiftRow[] = [];
  for (const key of finalOrderedKeys) {
    const runMap = finalGrouped.get(key)!;
    const sortedRuns = Array.from(runMap.values()).sort(
      (a, b) => (Number(a.runNo) || 1) - (Number(b.runNo) || 1)
    );
    finalResult.push(...sortedRuns);
  }

  return finalResult;
}

export interface DashboardClientProps {
  initialMasterData: MasterDataState;
  initialRows: MachineShiftRow[];
  initialShiftItemTotals?: ShiftItemProductionRow[];
  initialShiftInchargeName?: string;
  initialDate: string;
  initialShift: ShiftType;
  initialLine: string;
  initialTab?: ActiveTab;
  initialMachineId?: string | null;
  isAdmin?: boolean;
  serverNowIst: string;
}

export default function DashboardClient({
  initialMasterData,
  initialRows,
  initialShiftItemTotals = [],
  initialShiftInchargeName = "",
  initialDate,
  initialShift,
  initialLine,
  initialTab = "sheet",
  initialMachineId = null,
  isAdmin = false,
  serverNowIst = "",
}: DashboardClientProps) {
  const [activeTab, setActiveTab] = useState<ActiveTab>(initialTab);
  const [selectedMachineId, setSelectedMachineId] = useState<string | null>(initialMachineId);
  const [returnTab, setReturnTab] = useState<ActiveTab | "master" | string | null>(null);
  const [masterData, setMasterData] =
    useState<MasterDataState>(initialMasterData);

  // Derive active production lines from masterData (fallback to PRODUCTION_LINES)
  const availableLines = useMemo(() => {
    const active = masterData.lines
      ?.filter((l) => l.isActive !== false)
      .map((l) => l.name);
    return active && active.length > 0 ? active : PRODUCTION_LINES;
  }, [masterData.lines]);

  // Derive active shifts from masterData (fallback to SHIFTS)
  const availableShifts = useMemo(() => {
    const active = masterData.shifts
      ?.filter((s) => s.isActive !== false)
      .map((s) => s.displayName as ShiftType);
    return active && active.length > 0 ? active : (SHIFTS as ShiftType[]);
  }, [masterData.shifts]);

  // Active filter state
  const [selectedDate, setSelectedDate] = useState<string>(initialDate);
  const [selectedShift, setSelectedShift] = useState<ShiftType>(initialShift);
  const [selectedLine, setSelectedLine] = useState<string>(initialLine);
  const [shiftItemTotals, setShiftItemTotals] =
    useState<ShiftItemProductionRow[]>(initialShiftItemTotals);
  const [shiftInchargeName, setShiftInchargeName] = useState<string>(
    initialShiftInchargeName
  );
  const [savedShiftInchargeName, setSavedShiftInchargeName] = useState<string>(
    initialShiftInchargeName
  );
  const [isSavingIncharge, setIsSavingIncharge] = useState<boolean>(false);
  const [isShiftLoading, setIsShiftLoading] = useState<boolean>(false);

  // Read URL query parameters on initial mount ONLY when they diverge from SSR-hydrated values
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const searchParams = new URLSearchParams(window.location.search);
      const qTab = searchParams.get("tab") as ActiveTab | null;
      const qDate = searchParams.get("date");
      const qShift = searchParams.get("shift") as ShiftType | null;
      const qLine = searchParams.get("line");
      const qMachineId = searchParams.get("machineId");

      if (qTab && ["sheet", "kiosk", "analytics", "settings"].includes(qTab) && qTab !== initialTab) {
        setActiveTab(qTab);
      }
      if (qDate && /^\d{4}-\d{2}-\d{2}$/.test(qDate) && qDate !== initialDate) {
        setSelectedDate(qDate);
      }
      if (qShift && availableShifts.includes(qShift) && qShift !== initialShift) {
        setSelectedShift(qShift);
      }
      if (qLine && availableLines.includes(qLine) && qLine !== initialLine) {
        setSelectedLine(qLine);
      }
      if (qMachineId && qMachineId !== initialMachineId) {
        setSelectedMachineId(qMachineId);
      }
    } catch {
      // Ignore URL parsing errors on restricted environments
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep URL query parameters synced via window.history.replaceState
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const params = new URLSearchParams(window.location.search);
      if (activeTab && activeTab !== "sheet") params.set("tab", activeTab);
      else params.delete("tab");
      if (selectedDate) params.set("date", selectedDate);
      if (selectedShift) params.set("shift", selectedShift);
      if (selectedLine) params.set("line", selectedLine);
      if (activeTab === "kiosk" && selectedMachineId) {
        params.set("machineId", selectedMachineId);
      } else {
        params.delete("machineId");
      }
      if (activeTab !== "analytics") {
        params.delete("analyticsMachineId");
      }

      const queryString = params.toString();
      const newUrl = queryString ? `${window.location.pathname}?${queryString}` : window.location.pathname;
      window.history.replaceState(null, "", newUrl);
    } catch {
      // Ignore replaceState errors on older/sandboxed browsers
    }
  }, [activeTab, selectedDate, selectedShift, selectedLine, selectedMachineId]);

  // Unified callback to navigate directly to a machine detail view in OperatorKiosk
  const handleOpenMachinePage = useCallback(
    (params: OpenMachineParams) => {
      if (params.date && params.date !== selectedDate) setSelectedDate(params.date);
      if (params.shift && params.shift !== selectedShift) setSelectedShift(params.shift);
      if (params.line && params.line !== selectedLine) setSelectedLine(params.line);
      setSelectedMachineId(params.machineId);
      setReturnTab(params.fromTab ?? activeTab);
      setActiveTab("kiosk");
    },
    [selectedDate, selectedShift, selectedLine, activeTab]
  );

  // Tab switch handler: clears machine drilldown & returnTab
  const handleTabChange = useCallback((newTab: ActiveTab) => {
    setSelectedMachineId(null);
    setReturnTab(null);
    setActiveTab(newTab);
    if (typeof window !== "undefined") {
      try {
        const searchParams = new URLSearchParams(window.location.search);
        if (searchParams.has("analyticsMachineId")) {
          searchParams.delete("analyticsMachineId");
          const qStr = searchParams.toString();
          const newUrl = qStr ? `${window.location.pathname}?${qStr}` : window.location.pathname;
          window.history.replaceState(null, "", newUrl);
          window.dispatchEvent(new Event("popstate"));
        }
      } catch {
        // ignore
      }
    }
  }, []);

  // Live server-anchored clock state
  const [currentServerNowIst, setCurrentServerNowIst] = useState<string>(
    serverNowIst || formatMsToIstString(Date.now())
  );
  const baseServerMsRef = useRef<number>(parseIstMs(serverNowIst));
  const basePerfMsRef = useRef<number>(
    typeof performance !== "undefined" ? performance.now() : 0
  );

  // Re-anchor clock if serverNowIst prop refreshes from Server Component
  useEffect(() => {
    if (serverNowIst) {
      baseServerMsRef.current = parseIstMs(serverNowIst);
      basePerfMsRef.current =
        typeof performance !== "undefined" ? performance.now() : 0;
      setCurrentServerNowIst(serverNowIst);
    }
  }, [serverNowIst]);

  // 30-second interval advancing server time using monotonic elapsed time
  useEffect(() => {
    const timer = setInterval(() => {
      const elapsed =
        typeof performance !== "undefined"
          ? performance.now() - basePerfMsRef.current
          : 0;
      const currentMs = baseServerMsRef.current + elapsed;
      setCurrentServerNowIst(formatMsToIstString(currentMs));
    }, 30_000);

    return () => clearInterval(timer);
  }, []);

  // Periodic background clock sync (every 5 min) — avoids blocking initial load or filter switches
  useEffect(() => {
    let isMounted = true;
    const syncTimer = setInterval(() => {
      getFactoryTimeContext()
        .then((ctx) => {
          if (isMounted && ctx?.serverNowIst) {
            baseServerMsRef.current = parseIstMs(ctx.serverNowIst);
            basePerfMsRef.current =
              typeof performance !== "undefined" ? performance.now() : 0;
            setCurrentServerNowIst(ctx.serverNowIst);
          }
        })
        .catch(() => {});
    }, 300_000);
    return () => {
      isMounted = false;
      clearInterval(syncTimer);
    };
  }, []);

  // Compute shift lock info based strictly on server time
  const shiftLock: ShiftLockInfo = useMemo(() => {
    return evaluateShiftLock(
      selectedDate,
      selectedShift,
      masterData.shifts ?? [],
      currentServerNowIst,
      isAdmin,
      30
    );
  }, [selectedDate, selectedShift, masterData.shifts, currentServerNowIst, isAdmin]);

  const [isShiftLocked, setIsShiftLocked] = useState<boolean>(
    ENFORCE_SHIFT_TIME_LOCKS && !isAdmin && !shiftLock.isEditable
  );
  const initialLockCheckSkippedRef = useRef(true);

  // Check editability whenever selectedDate or selectedShift changes via server action wrapper
  useEffect(() => {
    if (!ENFORCE_SHIFT_TIME_LOCKS || isAdmin) {
      setIsShiftLocked(false);
      return;
    }

    // Synchronously set optimistic lock state from client-evaluated shiftLock
    setIsShiftLocked(!shiftLock.isEditable);

    // Skip redundant server round-trip on initial mount when hydrated from SSR serverNowIst
    if (
      initialLockCheckSkippedRef.current &&
      selectedDate === initialDate &&
      selectedShift === initialShift
    ) {
      initialLockCheckSkippedRef.current = false;
      return;
    }
    initialLockCheckSkippedRef.current = false;

    let isMounted = true;
    checkShiftEditWindow(selectedDate, selectedShift, 30)
      .then((windowResult) => {
        if (isMounted) {
          setIsShiftLocked(
            ENFORCE_SHIFT_TIME_LOCKS && !isAdmin && !windowResult.is_editable
          );
        }
      })
      .catch(() => {
        if (isMounted) {
          setIsShiftLocked(
            ENFORCE_SHIFT_TIME_LOCKS && !isAdmin && !shiftLock.isEditable
          );
        }
      });

    return () => {
      isMounted = false;
    };
  }, [selectedDate, selectedShift, initialDate, initialShift, isAdmin, shiftLock.isEditable]);

  // Unified callback to jump directly from Analytics to the editable Daily Shift Sheet tab
  const handleOpenShiftSheet = useCallback(
    (date: string, shift: string, line?: string) => {
      if (date) setSelectedDate(date);
      if (shift) setSelectedShift(shift as ShiftType);
      if (line) {
        const matchedLine = availableLines.find(
          (l) => l.trim().toLowerCase() === line.trim().toLowerCase()
        );
        if (matchedLine) {
          setSelectedLine(matchedLine);
        }
      }
      setSelectedMachineId(null);
      setReturnTab(null);
      setActiveTab("sheet");
    },
    [availableLines]
  );

  // Derive active machines for the currently selected line
  const currentLineMachines = useMemo(() => {
    const targetLine = (selectedLine || "Line 1").trim().toLowerCase();
    return (masterData.machines || [])
      .filter((m) => {
        const mLine = (m.line || "Line 1").trim().toLowerCase();
        if (mLine !== targetLine) return false;
        const status = (m.status || "").trim().toLowerCase();
        return status !== "disabled";
      })
      .sort((a, b) => {
        const orderA = typeof a.sortOrder === "number" ? a.sortOrder : 9999;
        const orderB = typeof b.sortOrder === "number" ? b.sortOrder : 9999;
        if (orderA !== orderB) return orderA - orderB;
        return (a.name || "").localeCompare(b.name || "");
      });
  }, [masterData.machines, selectedLine]);

  const activeShiftWorkingMinutes = useMemo(() => {
    const shiftCode = selectedShift.startsWith("Shift")
      ? selectedShift.split(" ")[0] + " " + selectedShift.split(" ")[1]
      : selectedShift;
    const matchedShift = masterData.shifts?.find(
      (s) =>
        s.displayName === selectedShift ||
        s.shiftCode === selectedShift ||
        s.shiftCode === shiftCode
    );
    return matchedShift?.shiftWorkingMinutes ?? 1305;
  }, [masterData.shifts, selectedShift]);

  const [currentShiftRows, setCurrentShiftRows] = useState<MachineShiftRow[]>(() => {
    const targetLine = (initialLine || "Line 1").trim().toLowerCase();
    const initialLineMachines = (initialMasterData.machines || [])
      .filter((m) => {
        const mLine = (m.line || "Line 1").trim().toLowerCase();
        if (mLine !== targetLine) return false;
        const status = (m.status || "").trim().toLowerCase();
        return status !== "disabled";
      })
      .sort((a, b) => {
        const orderA = typeof a.sortOrder === "number" ? a.sortOrder : 9999;
        const orderB = typeof b.sortOrder === "number" ? b.sortOrder : 9999;
        if (orderA !== orderB) return orderA - orderB;
        return (a.name || "").localeCompare(b.name || "");
      });

    const shiftCode = initialShift.startsWith("Shift")
      ? initialShift.split(" ")[0] + " " + initialShift.split(" ")[1]
      : initialShift;
    const matchedShift = initialMasterData.shifts?.find(
      (s) =>
        s.displayName === initialShift ||
        s.shiftCode === initialShift ||
        s.shiftCode === shiftCode
    );
    const shiftMins = matchedShift?.shiftWorkingMinutes ?? 1305;

    return ensureAllLineMachinesInRows(
      initialRows,
      initialLineMachines,
      initialDate,
      initialShift,
      initialLine,
      shiftMins
    );
  });

  const displayRows = useMemo(() => {
    return ensureAllLineMachinesInRows(
      currentShiftRows,
      currentLineMachines,
      selectedDate,
      selectedShift,
      selectedLine,
      activeShiftWorkingMinutes
    );
  }, [
    currentShiftRows,
    currentLineMachines,
    selectedDate,
    selectedShift,
    selectedLine,
    activeShiftWorkingMinutes,
  ]);

  const [hasUnsavedDraft, setHasUnsavedDraft] = useState<boolean>(false);
  const [isPending] = useTransition();

  const { runWithFeedback, cancelLoadingKey, notifySuccess, notifyError } = useFeedback();
  const shiftFetchIdRef = useRef<number>(0);

  useEffect(() => {
    return () => {
      shiftFetchIdRef.current += 1;
      cancelLoadingKey("shift-sheet-fetch");
    };
  }, [cancelLoadingKey]);

  const draftKey = getDraftKey(selectedDate, selectedShift, selectedLine);
  const prevFilterRef = useRef<{
    date: string;
    shift: ShiftType;
    line: string;
  }>({
    date: selectedDate,
    shift: selectedShift,
    line: selectedLine,
  });

  // On mount, restore unsaved local draft if one exists for the initial selection (runs strictly on client after hydration)
  useEffect(() => {
    if (isShiftLocked) return;
    try {
      const initialDraftKey = getDraftKey(initialDate, initialShift, initialLine);
      const rawDraft = localStorage.getItem(initialDraftKey);
      if (rawDraft) {
        const parsed = JSON.parse(rawDraft);
        if (
          parsed.date === initialDate &&
          parsed.shift === initialShift &&
          parsed.line === initialLine &&
          Array.isArray(parsed.rows) &&
          parsed.rows.length > 0
        ) {
          const validMachineIds = new Set(masterData.machines.map((m) => m.id));
          const validRows = parsed.rows.filter(
            (r: MachineShiftRow) =>
              validMachineIds.has(r.machineId) ||
              (Boolean(r.isTempMachine) === true && String(r.machineId || "").startsWith("temp_"))
          );

          if (validRows.length > 0) {
            const reconciled = ensureAllLineMachinesInRows(
              validRows,
              currentLineMachines,
              selectedDate,
              selectedShift,
              selectedLine,
              activeShiftWorkingMinutes
            );
            setCurrentShiftRows(reconciled);
            setHasUnsavedDraft(true);
          }
        }
      }
    } catch {
      // ignore
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const writeDraftTimerRef = useRef<NodeJS.Timeout | null>(null);

  const writeDraft = (rows: MachineShiftRow[]) => {
    if (writeDraftTimerRef.current) {
      clearTimeout(writeDraftTimerRef.current);
    }
    writeDraftTimerRef.current = setTimeout(() => {
      try {
        localStorage.setItem(
          draftKey,
          JSON.stringify({
            date: selectedDate,
            shift: selectedShift,
            line: selectedLine,
            rows,
            updatedAt: new Date().toISOString(),
          })
        );
      } catch {
        // Ignore storage errors (quota / restricted kiosk browsers)
      }
    }, 300);
  };

  // Clean up debounce timer on unmount
  useEffect(() => {
    return () => {
      if (writeDraftTimerRef.current) {
        clearTimeout(writeDraftTimerRef.current);
      }
    };
  }, []);

  // Restore matching local draft, otherwise fetch fresh rows from Supabase, ONLY when filters (date, shift, line) change
  useEffect(() => {
    // Strictly verify if date, shift, or line genuinely changed
    const filterChanged =
      selectedDate !== prevFilterRef.current.date ||
      selectedShift !== prevFilterRef.current.shift ||
      selectedLine !== prevFilterRef.current.line;

    if (!filterChanged) {
      return;
    }

    prevFilterRef.current = {
      date: selectedDate,
      shift: selectedShift,
      line: selectedLine,
    };

    let isMounted = true;
    const currentFetchId = ++shiftFetchIdRef.current;

    // Immediately replace currentShiftRows with clean default rows for the new selection
    // so stale rows from the previous shift/date/line are NEVER retained or merged
    const cleanDefaultRows = ensureAllLineMachinesInRows(
      [],
      currentLineMachines,
      selectedDate,
      selectedShift,
      selectedLine,
      activeShiftWorkingMinutes
    );
    setCurrentShiftRows(cleanDefaultRows);
    setHasUnsavedDraft(false);
    setShiftInchargeName("");
    setSavedShiftInchargeName("");
    setIsShiftLoading(true);

    // Do NOT restore unsaved localStorage draft if shift is locked
    if (!isShiftLocked) {
      try {
        const activeDraftKey = getDraftKey(selectedDate, selectedShift, selectedLine);
        const rawDraft = localStorage.getItem(activeDraftKey);
        if (rawDraft) {
          const parsed = JSON.parse(rawDraft);
          if (
            parsed.date === selectedDate &&
            parsed.shift === selectedShift &&
            parsed.line === selectedLine &&
            Array.isArray(parsed.rows) &&
            parsed.rows.length > 0
          ) {
            const validMachineIds = new Set(masterData.machines.map((m) => m.id));
            const validRows = parsed.rows.filter(
              (r: MachineShiftRow) =>
                validMachineIds.has(r.machineId) ||
                (Boolean(r.isTempMachine) === true && String(r.machineId || "").startsWith("temp_"))
            );

            if (validRows.length > 0) {
              const reconciled = ensureAllLineMachinesInRows(
                validRows,
                currentLineMachines,
                selectedDate,
                selectedShift,
                selectedLine,
                activeShiftWorkingMinutes
              );
              setCurrentShiftRows(reconciled);
              setHasUnsavedDraft(true);
              cancelLoadingKey("shift-sheet-fetch");
              getShiftLineIncharge(selectedDate, selectedShift, selectedLine)
                .then((incName) => {
                  if (isMounted && currentFetchId === shiftFetchIdRef.current) {
                    const cleanInc = (incName || "").trim();
                    setShiftInchargeName(cleanInc);
                    setSavedShiftInchargeName(cleanInc);
                  }
                })
                .catch(() => {})
                .finally(() => {
                  if (isMounted && currentFetchId === shiftFetchIdRef.current) {
                    setIsShiftLoading(false);
                  }
                });
              return;
            } else {
              localStorage.removeItem(activeDraftKey);
            }
          }
        }
      } catch {
        // Ignore malformed localStorage data
      }
    }

    runWithFeedback(
      async () => {
        const [freshRows, freshItemProd, freshIncharge] = await Promise.all([
          getShiftSheetRows(selectedDate, selectedShift, selectedLine),
          getShiftItemProduction(selectedDate, selectedShift, selectedLine),
          getShiftLineIncharge(selectedDate, selectedShift, selectedLine),
        ]);
        if (isMounted && currentFetchId === shiftFetchIdRef.current) {
          const reconciled = ensureAllLineMachinesInRows(
            freshRows,
            currentLineMachines,
            selectedDate,
            selectedShift,
            selectedLine,
            activeShiftWorkingMinutes
          );
          const cleanInc = (freshIncharge || "").trim();
          setCurrentShiftRows(reconciled);
          setShiftItemTotals(freshItemProd || []);
          setShiftInchargeName(cleanInc);
          setSavedShiftInchargeName(cleanInc);
          setHasUnsavedDraft(false);
        }
        return freshRows;
      },
      {
        loadingMessage: `Loading ${selectedLine} (${selectedShift})...`,
        errorTitle: "Failed to load shift sheet",
        taskKey: "shift-sheet-fetch",
      }
    ).finally(() => {
      if (isMounted && currentFetchId === shiftFetchIdRef.current) {
        setIsShiftLoading(false);
      }
    });

    return () => {
      isMounted = false;
      shiftFetchIdRef.current += 1;
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDate, selectedShift, selectedLine]);

  const handleRowsChange = (updatedRows: MachineShiftRow[]) => {
    if (isShiftLocked) return;
    setCurrentShiftRows(updatedRows);
    setHasUnsavedDraft(true);
    writeDraft(updatedRows);
  };

  const handleDiscardDraft = async () => {
    try {
      localStorage.removeItem(draftKey);
    } catch {
      // ignore
    }
    setHasUnsavedDraft(false);
    const currentFetchId = ++shiftFetchIdRef.current;
    setIsShiftLoading(true);

    await runWithFeedback(
      async () => {
        const [freshRows, freshItemProd, freshIncharge] = await Promise.all([
          getShiftSheetRows(selectedDate, selectedShift, selectedLine),
          getShiftItemProduction(selectedDate, selectedShift, selectedLine),
          getShiftLineIncharge(selectedDate, selectedShift, selectedLine),
        ]);
        const reconciled = ensureAllLineMachinesInRows(
          freshRows,
          currentLineMachines,
          selectedDate,
          selectedShift,
          selectedLine,
          activeShiftWorkingMinutes
        );
        if (currentFetchId === shiftFetchIdRef.current) {
          const cleanInc = (freshIncharge || "").trim();
          setCurrentShiftRows(reconciled);
          setShiftItemTotals(freshItemProd || []);
          setShiftInchargeName(cleanInc);
          setSavedShiftInchargeName(cleanInc);
        }
        return reconciled;
      },
      {
        loadingMessage: "Reloading from server...",
        successTitle: "Draft Discarded",
        successDetail: "Restored last saved server data",
        errorTitle: "Could not reload shift rows",
        taskKey: "shift-sheet-fetch",
      }
    ).finally(() => {
      if (currentFetchId === shiftFetchIdRef.current) {
        setIsShiftLoading(false);
      }
    });
  };

  const recordUsedShiftIncharge = useCallback((name: string) => {
    const clean = (name || "").trim();
    if (!clean) return;
    setMasterData((prev) => {
      const existing = prev.usedShiftIncharges ?? [];
      const filtered = existing.filter((n) => n.trim().toLowerCase() !== clean.toLowerCase());
      return {
        ...prev,
        usedShiftIncharges: [clean, ...filtered],
      };
    });
  }, []);

  const handleSaveShiftIncharge = async (nameOverride?: string) => {
    if (isShiftLocked) {
      alert("Shift is locked — changes cannot be saved.");
      return;
    }
    const targetName = (
      nameOverride !== undefined ? nameOverride : shiftInchargeName
    ).trim();
    if (targetName === savedShiftInchargeName.trim()) return;

    setIsSavingIncharge(true);
    try {
      const res = await saveShiftLineIncharge(
        selectedDate,
        selectedShift,
        selectedLine,
        targetName
      );
      if (res?.success) {
        setShiftInchargeName(res.inchargeName);
        setSavedShiftInchargeName(res.inchargeName);
        recordUsedShiftIncharge(res.inchargeName);
        notifySuccess(
          res.inchargeName ? "Shift Incharge Saved" : "Shift Incharge Cleared",
          `${selectedLine} • ${selectedShift}: ${res.inchargeName || "Unassigned"}`
        );
      }
    } catch (err) {
      console.error("Failed to save shift line incharge:", err);
      notifyError(
        "Could Not Save Incharge",
        err instanceof Error ? err.message : "Failed to save Shift / Line Incharge."
      );
    } finally {
      setIsSavingIncharge(false);
    }
  };

  const handleSaveShiftSheet = async (
    rowsToSave: MachineShiftRow[],
    itemTotalsToSave?: ShiftItemProductionRow[],
    autoBalancedCountParam?: number
  ) => {
    if (isShiftLocked) {
      alert(shiftLock.reason || "Shift is locked. Data is read-only.");
      return;
    }

    // Validate shift time accounting
    const activeShiftObj = masterData.shifts?.find(
      (s) => s.displayName === selectedShift || s.shiftCode === selectedShift
    );
    const shiftWorkingMinutes =
      activeShiftObj?.shiftWorkingMinutes ??
      rowsToSave[0]?.totalWorkingMinutes ??
      0;

    // Apply ±2m buffer automatically if triggered directly (e.g. Header "Save Shift Log *" button)
    let workingRows = rowsToSave;
    let totalAutoBalanced = autoBalancedCountParam ?? 0;

    if (autoBalancedCountParam === undefined) {
      const mIds = Array.from(new Set(rowsToSave.map((r) => r.machineId)));
      const adjustedByMachine = new Map<string, MachineShiftRow[]>();
      for (const mId of mIds) {
        const mRows = rowsToSave.filter((r) => r.machineId === mId);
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
          adjustedByMachine.set(mId, mRows);
          continue;
        }
        const bufOutcome = resolveMachineGroupTwoMinuteBuffer(
          mRows,
          shiftWorkingMinutes || mRows[0]?.shiftWorkingMinutes || mRows[0]?.totalWorkingMinutes || 0
        );
        if (bufOutcome.applied) {
          totalAutoBalanced += bufOutcome.adjustedCount;
          adjustedByMachine.set(mId, bufOutcome.rows);
        } else {
          adjustedByMachine.set(mId, mRows);
        }
      }
      if (totalAutoBalanced > 0) {
        const seen = new Set<string>();
        const nextBuffered: MachineShiftRow[] = [];
        for (const r of rowsToSave) {
          if (seen.has(r.machineId)) continue;
          seen.add(r.machineId);
          nextBuffered.push(...(adjustedByMachine.get(r.machineId) || [r]));
        }
        workingRows = nextBuffered;
        setCurrentShiftRows(nextBuffered);
      }
    }

    const touchedMachineIds = new Set<string>();
    workingRows.forEach((row) => {
      const isTouched =
        !!row.itemId ||
        !!row.operatorName ||
        (row.actualOutput || 0) > 0 ||
        (row.overtimeMinutes || 0) > 0 ||
        calculateTotalBreakdown(row.breakdown) > 0 ||
        (row.cycleTime || 0) > 0;
      if (isTouched) {
        touchedMachineIds.add(row.machineId);
      }
    });

    const unbalancedMachineIds: string[] = [];
    const machineBalances = new Map<string, ReturnType<typeof calculateMachineGroupTimeBalance>>();

    touchedMachineIds.forEach((mId) => {
      const balance = calculateMachineGroupTimeBalance(workingRows, mId, shiftWorkingMinutes);
      machineBalances.set(mId, balance);
      if (!balance.isBalanced) {
        unbalancedMachineIds.push(mId);
      }
    });

    if (unbalancedMachineIds.length > 0) {
      const firstBadId = unbalancedMachineIds[0];
      const bal = machineBalances.get(firstBadId)!;
      const firstBadRow = workingRows.find((r) => r.machineId === firstBadId)!;
      let details = '';
      if (bal.missingCycleTime) {
        details =
          `• ERROR: Actual output was entered on ${firstBadRow.machineName}, but Cycle Time is 0!\n` +
          `• Productive time cannot be verified. Please select an Item with a cycle time or enter cycle time.`;
      } else if (bal.isProductionExceeded) {
        details =
          `• ERROR: Total productive time across all runs on ${firstBadRow.machineName} (${bal.productionMinutes} mins) exceeds shift duration (${bal.shiftMinutes} mins)!\n` +
          `• Productive time alone is greater than shift timing. Please reduce Actual Output or verify cycle time.`;
      } else if (bal.isOver) {
        details =
          `• ERROR: Total productive time (${bal.productionMinutes}m) + breakdown (${bal.loggedBreakdownMinutes}m) = ${bal.totalAccountedMinutes} mins, which exceeds shift duration (${bal.shiftMinutes} mins) by ${Math.abs(bal.unaccountedMinutes)} mins!\n` +
          `• Total productive time + total breakdown time across all runs on ${firstBadRow.machineName} must NOT exceed shift duration—it must be exactly equal.`;
      } else {
        details =
          `• Total Productive Time: ${bal.productionMinutes} mins\n` +
          `• Required Breakdown / Downtime: ${bal.requiredBreakdownMinutes} mins\n` +
          `• Currently Logged Breakdown: ${bal.loggedBreakdownMinutes} mins\n\n` +
          `• Please fill the remaining ${bal.unaccountedMinutes} mins in Breakdown columns so total time for ${firstBadRow.machineName} equals ${bal.shiftMinutes} mins.`;
      }

      alert(
        `Shift Time Mismatch on ${firstBadRow.machineName} (Row #${firstBadRow.srNo}):\n\n` +
          `• Shift Duration (from DB): ${bal.shiftMinutes} mins\n` +
          details
      );
      return;
    }

    const sanitizedRows = workingRows.map((r) => ({
      ...r,
      shift: selectedShift || r.shift,
      date: selectedDate || r.date,
      line: selectedLine || r.line,
    }));

    const bufferToastSuffix =
      totalAutoBalanced > 0
        ? ` (auto-balanced ${totalAutoBalanced} ${totalAutoBalanced === 1 ? "row" : "rows"} within ±2m buffer)`
        : "";

    await runWithFeedback(
      async () => {
        const totalsToSave = itemTotalsToSave !== undefined ? itemTotalsToSave : shiftItemTotals;
        const cleanIncharge = shiftInchargeName.trim();
        const [result, , incRes] = await Promise.all([
          saveShiftSheetRows(sanitizedRows),
          saveShiftItemProduction(selectedDate, selectedShift, selectedLine, totalsToSave),
          saveShiftLineIncharge(selectedDate, selectedShift, selectedLine, cleanIncharge),
        ]);
        if (result?.success && result?.rows) {
          const reconciled = ensureAllLineMachinesInRows(
            result.rows,
            currentLineMachines,
            selectedDate,
            selectedShift,
            selectedLine,
            activeShiftWorkingMinutes
          );
          setCurrentShiftRows(reconciled);
          if (itemTotalsToSave !== undefined) {
            setShiftItemTotals(itemTotalsToSave);
          }
          if (incRes?.success) {
            setShiftInchargeName(incRes.inchargeName);
            setSavedShiftInchargeName(incRes.inchargeName);
            recordUsedShiftIncharge(incRes.inchargeName);
          }
          setHasUnsavedDraft(false);
          try {
            localStorage.removeItem(draftKey);
          } catch {
            /* ignore */
          }
          return result;
        }
        throw new Error("Save operation failed on server.");
      },
      {
        loadingMessage: "Saving shift log & finished production...",
        successTitle: "Shift Log Saved",
        successDetail: `${selectedLine} • ${selectedShift} synced to database${bufferToastSuffix}`,
        errorTitle: "Could Not Save Shift Log",
      }
    );
  };

  const handleSaveSingleKioskRow = async (
    singleRow: MachineShiftRow,
    autoBalancedCount = 0
  ) => {
    if (isShiftLocked) {
      alert("Shift is locked — changes cannot be saved.");
      return;
    }

    const rowToSave: MachineShiftRow = {
      ...singleRow,
      shift: selectedShift || singleRow.shift,
      date: selectedDate || singleRow.date,
      line: selectedLine || singleRow.line,
    };

    const bufferToastSuffix =
      autoBalancedCount > 0
        ? ` (auto-balanced ${autoBalancedCount} ${autoBalancedCount === 1 ? "row" : "rows"} within ±2m buffer)`
        : "";

    await runWithFeedback(
      async () => {
        const cleanIncharge = shiftInchargeName.trim();
        const shouldSyncIncharge = cleanIncharge !== savedShiftInchargeName.trim();
        const [result, incRes] = await Promise.all([
          updateSingleMachineLog(rowToSave),
          shouldSyncIncharge
            ? saveShiftLineIncharge(selectedDate, selectedShift, selectedLine, cleanIncharge)
            : Promise.resolve(null),
        ]);
        if (incRes?.success) {
          setShiftInchargeName(incRes.inchargeName);
          setSavedShiftInchargeName(incRes.inchargeName);
          recordUsedShiftIncharge(incRes.inchargeName);
        }
        if (result?.success && result?.row) {
          const exists = displayRows.some(
            (r) => r.machineId === result.row.machineId && (r.runNo || 1) === (result.row.runNo || 1)
          );
          const updatedRows = exists
            ? displayRows.map((r) =>
                r.machineId === result.row.machineId && (r.runNo || 1) === (result.row.runNo || 1)
                  ? result.row
                  : r
              )
            : [...displayRows, result.row];
          const reconciled = ensureAllLineMachinesInRows(
            updatedRows,
            currentLineMachines,
            selectedDate,
            selectedShift,
            selectedLine,
            activeShiftWorkingMinutes
          );
          setCurrentShiftRows(reconciled);
          if (hasUnsavedDraft) writeDraft(reconciled);
          return result;
        }
        throw new Error("Failed to save kiosk machine log.");
      },
      {
        loadingMessage: "Saving machine entry...",
        successTitle: "Machine Entry Saved",
        successDetail: `${singleRow.machineName} updated successfully${bufferToastSuffix}`,
        errorTitle: "Could Not Save Machine Entry",
      }
    );
  };

  const handleSaveMachineRuns = async (
    machineRuns: MachineShiftRow[],
    autoBalancedCount = 0
  ) => {
    if (isShiftLocked) {
      alert("Shift is locked — changes cannot be saved.");
      return;
    }
    if (!machineRuns || machineRuns.length === 0) return;

    const sanitizedRuns = machineRuns.map((r) => ({
      ...r,
      shift: selectedShift || r.shift,
      date: selectedDate || r.date,
      line: selectedLine || r.line,
    }));

    const bufferToastSuffix =
      autoBalancedCount > 0
        ? ` (auto-balanced ${autoBalancedCount} ${autoBalancedCount === 1 ? "row" : "rows"} within ±2m buffer)`
        : "";

    await runWithFeedback(
      async () => {
        const cleanIncharge = shiftInchargeName.trim();
        const shouldSyncIncharge = cleanIncharge !== savedShiftInchargeName.trim();
        const [result, incRes] = await Promise.all([
          saveMachineRuns(sanitizedRuns),
          shouldSyncIncharge
            ? saveShiftLineIncharge(selectedDate, selectedShift, selectedLine, cleanIncharge)
            : Promise.resolve(null),
        ]);
        if (incRes?.success) {
          setShiftInchargeName(incRes.inchargeName);
          setSavedShiftInchargeName(incRes.inchargeName);
          recordUsedShiftIncharge(incRes.inchargeName);
        }
        if (result?.success && result?.rows) {
          const targetMachineId = sanitizedRuns[0].machineId;
          const firstTargetIdx = displayRows.findIndex(
            (r) => r.machineId === targetMachineId
          );
          const filteredRows = displayRows.filter(
            (r) => r.machineId !== targetMachineId
          );

          const newRows = [...filteredRows];
          if (firstTargetIdx >= 0) {
            newRows.splice(firstTargetIdx, 0, ...result.rows);
          } else {
            newRows.push(...result.rows);
          }

          const reconciled = ensureAllLineMachinesInRows(
            newRows,
            currentLineMachines,
            selectedDate,
            selectedShift,
            selectedLine,
            activeShiftWorkingMinutes
          );
          setCurrentShiftRows(reconciled);
          if (hasUnsavedDraft) writeDraft(reconciled);
          return result;
        }
        throw new Error("Failed to save machine runs.");
      },
      {
        loadingMessage: "Saving machine runs...",
        successTitle: "Machine Runs Saved",
        successDetail: `${sanitizedRuns[0]?.machineName || "Machine"} runs synced to database${bufferToastSuffix}`,
        errorTitle: "Could Not Save Machine Runs",
      }
    );
  };

  const handleSaveKioskShiftProduction = async (
    totalsToSave: ShiftItemProductionRow[]
  ) => {
    if (isShiftLocked) {
      alert("Shift is locked — changes cannot be saved.");
      return;
    }

    const sanitizedTotals: ShiftItemProductionRow[] = (totalsToSave || []).map((t) => ({
      ...t,
      date: selectedDate || t.date,
      shift: selectedShift || t.shift,
      line: selectedLine || t.line,
    }));

    const totalPcs = sanitizedTotals.reduce(
      (sum, r) => sum + (Number(r.totalProduction) || 0),
      0
    );

    await runWithFeedback(
      async () => {
        const cleanIncharge = shiftInchargeName.trim();
        const shouldSyncIncharge = cleanIncharge !== savedShiftInchargeName.trim();
        const [result, incRes] = await Promise.all([
          saveShiftItemProduction(
            selectedDate,
            selectedShift,
            selectedLine,
            sanitizedTotals
          ),
          shouldSyncIncharge
            ? saveShiftLineIncharge(selectedDate, selectedShift, selectedLine, cleanIncharge)
            : Promise.resolve(null),
        ]);
        if (incRes?.success) {
          setShiftInchargeName(incRes.inchargeName);
          setSavedShiftInchargeName(incRes.inchargeName);
          recordUsedShiftIncharge(incRes.inchargeName);
        }
        if (result?.success) {
          setShiftItemTotals(sanitizedTotals);
          return result;
        }
        throw new Error("Could not save shift production.");
      },
      {
        loadingMessage: "Saving Shift Production (Pre-QC)...",
        successTitle: "Shift Production Saved",
        successDetail: `${selectedLine} • ${selectedShift} Pre-QC synced (${totalPcs.toLocaleString()} pcs)`,
        errorTitle: "Could Not Save Shift Production",
      }
    );
  };

  const handleRefreshMasterData = async () => {
    await runWithFeedback(
      async () => {
        const freshMaster = await getMasterData();
        setMasterData(freshMaster);
        // Non-destructively merge masterData.machines into currentShiftRows (preserving all user inputs and unsaved edits)
        const targetLine = (selectedLine || "Line 1").trim().toLowerCase();
        const updatedLineMachines = (freshMaster.machines || [])
          .filter((m) => {
            const mLine = (m.line || "Line 1").trim().toLowerCase();
            if (mLine !== targetLine) return false;
            const status = (m.status || "").trim().toLowerCase();
            return status !== "disabled";
          })
          .sort((a, b) => {
            const orderA = typeof a.sortOrder === "number" ? a.sortOrder : 9999;
            const orderB = typeof b.sortOrder === "number" ? b.sortOrder : 9999;
            if (orderA !== orderB) return orderA - orderB;
            return (a.name || "").localeCompare(b.name || "");
          });
        setCurrentShiftRows((prevRows) =>
          ensureAllLineMachinesInRows(
            prevRows,
            updatedLineMachines,
            selectedDate,
            selectedShift,
            selectedLine,
            activeShiftWorkingMinutes
          )
        );
        return freshMaster;
      },
      {
        loadingMessage: "Syncing master data...",
        errorTitle: "Could not sync master data",
      }
    );
  };

  const handleRenameOperator = (oldName: string, newName: string) => {
    setCurrentShiftRows((prevRows) => {
      const updated = prevRows.map((r) =>
        r.operatorName === oldName ? { ...r, operatorName: newName } : r
      );
      if (hasUnsavedDraft) {
        writeDraft(updated);
      }
      return updated;
    });
  };

  const handleRenameItem = (params: {
    id: string;
    oldName: string;
    oldCode?: string;
    oldOperation?: string;
    newName: string;
    newCode: string;
    newOperation?: string;
    operationRenames?: Array<{ oldOp: string; newOp: string }>;
  }) => {
    setCurrentShiftRows((prevRows) => {
      const renameMap = new Map<string, string>();
      if (params.operationRenames && params.operationRenames.length > 0) {
        for (const ren of params.operationRenames) {
          if (ren.oldOp && ren.newOp) {
            renameMap.set(ren.oldOp.trim().toLowerCase(), ren.newOp.trim());
          }
        }
      } else if (
        params.oldOperation &&
        params.newOperation &&
        params.oldOperation.trim().toLowerCase() !== params.newOperation.trim().toLowerCase()
      ) {
        renameMap.set(params.oldOperation.trim().toLowerCase(), params.newOperation.trim());
      }

      const updated = prevRows.map((r) => {
        if (
          r.itemId === params.id ||
          (params.oldName && r.itemName === params.oldName)
        ) {
          let updatedOp = r.operation;
          if (r.operation) {
            const matchedNewOp = renameMap.get(r.operation.trim().toLowerCase());
            if (matchedNewOp) {
              updatedOp = matchedNewOp;
            }
          }
          return {
            ...r,
            itemName: params.newName,
            itemId: r.itemId || params.id,
            operation: updatedOp,
          };
        }
        return r;
      });
      if (hasUnsavedDraft) {
        writeDraft(updated);
      }
      return updated;
    });
  };

  const handleExportExcel = async () => {
    const { exportShiftToExcel } = await import("@/services/excelExport");
    await exportShiftToExcel(
      displayRows,
      `${selectedDate}_${selectedLine}`,
      selectedShift,
      selectedLine,
      undefined,
      masterData
    );
  };

  const handleResetDemo = async () => {
    if (isShiftLocked) {
      alert(shiftLock.reason || "Shift is locked. Data cannot be reset.");
      return;
    }
    if (!window.confirm("Reload shift rows fresh from database and clear local draft?")) return;
    try {
      localStorage.removeItem(draftKey);
    } catch {
      // ignore
    }
    await runWithFeedback(
      async () => {
        const [freshRows, freshItemProd] = await Promise.all([
          getShiftSheetRows(selectedDate, selectedShift, selectedLine),
          getShiftItemProduction(selectedDate, selectedShift, selectedLine),
        ]);
        const reconciled = ensureAllLineMachinesInRows(
          freshRows,
          currentLineMachines,
          selectedDate,
          selectedShift,
          selectedLine,
          activeShiftWorkingMinutes
        );
        setCurrentShiftRows(reconciled);
        setShiftItemTotals(freshItemProd || []);
        setHasUnsavedDraft(false);
        return reconciled;
      },
      {
        loadingMessage: "Reloading from database...",
        successTitle: "Shift Reloaded",
        successDetail: "Loaded fresh machines from database",
        errorTitle: "Failed to reload",
      }
    );
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 overflow-x-clip">
      <Header
        activeTab={activeTab}
        setActiveTab={handleTabChange}
        selectedDate={selectedDate}
        setSelectedDate={setSelectedDate}
        selectedShift={selectedShift}
        setSelectedShift={setSelectedShift}
        selectedLine={selectedLine}
        setSelectedLine={setSelectedLine}
        productionLines={availableLines}
        shifts={availableShifts}
        hasUnsavedChanges={hasUnsavedDraft}
        onSaveShiftLog={() => handleSaveShiftSheet(displayRows, shiftItemTotals)}
        onExportExcel={handleExportExcel}
        onResetDemo={handleResetDemo}
        isSaving={isPending}
        isAdmin={isAdmin}
        isShiftLocked={isShiftLocked}
        shiftLock={shiftLock}
      />

      <main className="w-full px-2 sm:px-3 py-3">
        {activeTab === "sheet" && (
          <DailyShiftSheet
            key={`${selectedDate}_${selectedShift}_${selectedLine}`}
            rows={displayRows}
            masterData={masterData}
            onRowsChange={handleRowsChange}
            onSave={handleSaveShiftSheet}
            onSaveShift={handleSaveShiftSheet}
            shiftItemTotals={shiftItemTotals}
            onShiftItemTotalsChange={setShiftItemTotals}
            shiftInchargeName={shiftInchargeName}
            savedShiftInchargeName={savedShiftInchargeName}
            onChangeShiftInchargeName={setShiftInchargeName}
            onSaveShiftIncharge={handleSaveShiftIncharge}
            isSavingIncharge={isSavingIncharge}
            isShiftLoading={isShiftLoading}
            isSaving={isPending}
            currentDate={selectedDate}
            selectedDate={selectedDate}
            currentShift={selectedShift}
            selectedShift={selectedShift}
            currentLine={selectedLine}
            selectedLine={selectedLine}
            hasUnsavedDraft={hasUnsavedDraft}
            onDiscardDraft={handleDiscardDraft}
            onExportExcel={handleExportExcel}
            onOpenMachineInKiosk={(machineId?: string) => {
              if (machineId) handleOpenMachinePage({ machineId, fromTab: "sheet" });
            }}
            onOpenMachine={handleOpenMachinePage}
            onRefreshMasterData={handleRefreshMasterData}
            isAdmin={isAdmin}
            isReadOnly={isShiftLocked}
            isShiftLocked={isShiftLocked}
            shiftLock={shiftLock}
          />
        )}

        {activeTab === "kiosk" && (
          <OperatorKiosk
            key={`${selectedDate}_${selectedShift}_${selectedLine}`}
            rows={displayRows}
            masterData={masterData}
            selectedDate={selectedDate}
            selectedShift={selectedShift}
            selectedLine={selectedLine}
            selectedMachineId={selectedMachineId}
            onSelectMachine={setSelectedMachineId}
            onSelectMachineId={setSelectedMachineId}
            returnTab={returnTab}
            onReturnBack={() => {
              if (returnTab) {
                const targetTab: ActiveTab = returnTab === "master" ? "settings" : (returnTab as ActiveTab);
                setActiveTab(targetTab);
                setSelectedMachineId(null);
                setReturnTab(null);
              }
            }}
            onSaveMachine={handleSaveSingleKioskRow}
            onSaveMachineRuns={handleSaveMachineRuns}
            shiftItemTotals={shiftItemTotals}
            onShiftItemTotalsChange={setShiftItemTotals}
            onSaveShiftItemProduction={handleSaveKioskShiftProduction}
            shiftInchargeName={shiftInchargeName}
            savedShiftInchargeName={savedShiftInchargeName}
            onChangeShiftInchargeName={setShiftInchargeName}
            onSaveShiftIncharge={handleSaveShiftIncharge}
            isSavingIncharge={isSavingIncharge}
            isShiftLoading={isShiftLoading}
            onRefreshMasterData={handleRefreshMasterData}
            onRowsChange={handleRowsChange}
            isSaving={isPending}
            isAdmin={isAdmin}
            isReadOnly={isShiftLocked}
            isShiftLocked={isShiftLocked}
            shiftLock={shiftLock}
          />
        )}

        {activeTab === "analytics" && (
          <AnalyticsPreview
            rows={displayRows}
            selectedDate={selectedDate}
            selectedShift={selectedShift}
            selectedLine={selectedLine}
            masterData={masterData}
            onOpenMachine={handleOpenMachinePage}
            onOpenShiftSheet={handleOpenShiftSheet}
          />
        )}

        {activeTab === "settings" && (
          <MasterDataSettings
            masterData={masterData}
            onRefreshMasterData={handleRefreshMasterData}
            onResetAllDemoData={handleResetDemo}
            isAdmin={isAdmin}
            isReadOnly={isShiftLocked}
            onOpenMachine={handleOpenMachinePage}
            onRenameOperator={handleRenameOperator}
            onRenameItem={handleRenameItem}
          />
        )}
      </main>
    </div>
  );
}
