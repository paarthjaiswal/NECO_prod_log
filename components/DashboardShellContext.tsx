"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { usePathname, useRouter } from "next/navigation";
import Link from "next/link";
import { BarChart3, ClipboardCheck, Monitor, Sliders } from "lucide-react";
import Header from "@/components/Header";
import { AnalyticsStateProvider } from "@/components/AnalyticsStateContext";
import { triggerRouteProgressStart } from "@/components/LoadingIndicators";
import { detectPwaModeClient } from "@/components/PwaRegistrar";
import {
  LEGACY_QC_INSPECTOR_STORAGE_KEY,
  PWA_DEPARTMENT_STORAGE_KEY,
  PWA_LAST_LINE_STORAGE_KEY,
  PWA_QC_INSPECTOR_STORAGE_KEY,
  PWA_SESSION_CHECKED_IN_KEY,
  PWA_SUPERVISOR_STORAGE_KEY,
  PwaCheckInPayload,
  PwaDepartment,
  PwaShiftCheckInModal,
} from "@/components/PwaShiftCheckInModal";
import {
  ActiveTab,
  MachineMaster,
  MachineShiftRow,
  MasterDataState,
  OpenMachineParams,
  ShiftItemProductionRow,
  ShiftLockInfo,
  ShiftType,
} from "@/types";
import {
  checkShiftEditWindow,
  getFactoryTimeContext,
  getMasterData,
  getShiftContextBundle,
  saveMachineRuns,
  saveShiftItemProduction,
  saveShiftLineIncharge,
  saveShiftSheetRows,
  switchPwaShiftContext,
  updateSingleMachineLog,
} from "@/actions/shiftActions";
import { PRODUCTION_LINES, SHIFTS } from "@/data/initialData";
import { ENFORCE_SHIFT_TIME_LOCKS } from "@/lib/editLockConfig";
import {
  calculateMachineGroupTimeBalance,
  calculateTotalBreakdown,
  evaluateShiftLock,
  isShiftRowEmpty,
} from "@/services/storageService";
import { resolveMachineGroupTwoMinuteBuffer } from "@/lib/timeBuffer";
import { useFeedback } from "@/context/FeedbackContext";
import { ROUTES, withShiftParams } from "@/lib/routes";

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

    const matchingRows = (currentRows || []).filter((r) => {
      if (r.isTempMachine || String(r.machineId || "").startsWith("temp_"))
        return false;
      if (r.date && normTargetDate && r.date.trim() !== normTargetDate)
        return false;
      if (r.line && targetLine && normalize(r.line) !== targetLine)
        return false;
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
      const byRunNo = new Map<number, MachineShiftRow>();
      for (const r of matchingRows) {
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
      const isMergedGroup =
        deduplicatedRuns.length >= 2 &&
        deduplicatedRuns.every((r) => Boolean(r.isMergedDt));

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
      (Boolean(r.isTempMachine) === true ||
        String(r.machineId || "").startsWith("temp_")) &&
      (!r.date || !normTargetDate || r.date.trim() === normTargetDate) &&
      (!r.line || normalize(r.line || line || "Line 1") === targetLine) &&
      (!r.shift ||
        !targetShiftCode ||
        !extractCode(r.shift) ||
        extractCode(r.shift) === targetShiftCode)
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
      deduplicatedRuns.length >= 2 &&
      deduplicatedRuns.every((r) => Boolean(r.isMergedDt));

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

  // 3. Final deduplication pass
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
    } else if (!isPopulatedUiRow(existing) && isPopulatedUiRow(row)) {
      runMap.set(runNo, row);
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

export interface DashboardShellContextValue {
  masterData: MasterDataState;
  availableLines: string[];
  availableShifts: ShiftType[];
  selectedDate: string;
  setSelectedDate: (date: string) => void;
  selectedShift: ShiftType;
  setSelectedShift: (shift: ShiftType) => void;
  selectedLine: string;
  setSelectedLine: (line: string) => void;
  displayRows: MachineShiftRow[];
  shiftItemTotals: ShiftItemProductionRow[];
  setShiftItemTotals: React.Dispatch<
    React.SetStateAction<ShiftItemProductionRow[]>
  >;
  shiftInchargeName: string;
  setShiftInchargeName: React.Dispatch<React.SetStateAction<string>>;
  savedShiftInchargeName: string;
  isSavingIncharge: boolean;
  isShiftLoading: boolean;
  hasUnsavedDraft: boolean;
  isSaving: boolean;
  isAdmin: boolean;
  isShiftLocked: boolean;
  shiftLock: ShiftLockInfo;
  isPwaMode: boolean;
  pwaDepartment: PwaDepartment | null;
  pwaQcInspectorName: string;
  isSwitchingContext: boolean;
  openPwaCheckInModal: () => void;
  returnTab: ActiveTab | "master" | string | null;
  setReturnTab: React.Dispatch<
    React.SetStateAction<ActiveTab | "master" | string | null>
  >;
  handleRowsChange: (updatedRows: MachineShiftRow[]) => void;
  handleDiscardDraft: () => Promise<void>;
  handleSaveShiftIncharge: (nameOverride?: string) => Promise<void>;
  handleSaveShiftSheet: (
    rowsToSave: MachineShiftRow[],
    itemTotalsToSave?: ShiftItemProductionRow[],
    autoBalancedCountParam?: number
  ) => Promise<void>;
  handleSaveSingleKioskRow: (
    singleRow: MachineShiftRow,
    autoBalancedCount?: number
  ) => Promise<void>;
  handleSaveMachineRuns: (
    machineRuns: MachineShiftRow[],
    autoBalancedCount?: number
  ) => Promise<void>;
  handleSaveKioskShiftProduction: (
    totalsToSave: ShiftItemProductionRow[]
  ) => Promise<void>;
  handleRefreshMasterData: () => Promise<void>;
  handleRenameOperator: (oldName: string, newName: string) => void;
  handleRenameItem: (params: {
    id: string;
    oldName: string;
    oldCode?: string;
    oldOperation?: string;
    newName: string;
    newCode: string;
    newOperation?: string;
    operationRenames?: Array<{ oldOp: string; newOp: string }>;
  }) => void;
  handleExportExcel: () => void;
  handleResetDemo: () => Promise<void>;
  handleOpenMachinePage: (params: OpenMachineParams) => void;
  handleOpenShiftSheet: (date: string, shift: string, line?: string) => void;
}

const DashboardShellContext = createContext<DashboardShellContextValue | null>(
  null
);

export interface DashboardShellProviderProps {
  initialMasterData: MasterDataState;
  initialDate: string;
  initialShift: ShiftType;
  initialLine: string;
  isAdmin?: boolean;
  serverNowIst: string;
  children: React.ReactNode;
}

function getActiveTabFromPathname(pathname: string | null): ActiveTab {
  if (!pathname) return "sheet";
  if (pathname.startsWith("/machines")) return "kiosk";
  if (pathname.startsWith("/analytics")) return "analytics";
  if (pathname.startsWith("/quality")) return "quality";
  if (pathname.startsWith("/master-data")) return "settings";
  return "sheet";
}

export function DashboardShellProvider({
  initialMasterData,
  initialDate,
  initialShift,
  initialLine,
  isAdmin = false,
  serverNowIst = "",
  children,
}: DashboardShellProviderProps) {
  const pathname = usePathname();
  const router = useRouter();
  const activeTab = getActiveTabFromPathname(pathname);

  const [returnTab, setReturnTab] = useState<ActiveTab | "master" | string | null>(
    null
  );
  const [masterData, setMasterData] =
    useState<MasterDataState>(initialMasterData);

  const availableLines = useMemo(() => {
    const active = masterData.lines
      ?.filter((l) => l.isActive !== false)
      .map((l) => l.name);
    return active && active.length > 0 ? active : PRODUCTION_LINES;
  }, [masterData.lines]);

  const availableShifts = useMemo(() => {
    const active = masterData.shifts
      ?.filter((s) => s.isActive !== false)
      .map((s) => s.displayName as ShiftType);
    return active && active.length > 0 ? active : (SHIFTS as ShiftType[]);
  }, [masterData.shifts]);

  const [selectedDate, setSelectedDateState] = useState<string>(initialDate);
  const [selectedShift, setSelectedShiftState] =
    useState<ShiftType>(initialShift);
  const [selectedLine, setSelectedLineState] = useState<string>(initialLine);
  const [shiftItemTotals, setShiftItemTotals] = useState<
    ShiftItemProductionRow[]
  >([]);
  const [shiftInchargeName, setShiftInchargeName] = useState<string>("");
  const [savedShiftInchargeName, setSavedShiftInchargeName] =
    useState<string>("");
  const [isSavingIncharge, setIsSavingIncharge] = useState<boolean>(false);
  const [isShiftLoading, setIsShiftLoading] = useState<boolean>(true);
  const [settledShiftKey, setSettledShiftKey] = useState<string>("");
  const [isUrlHydrated, setIsUrlHydrated] = useState<boolean>(false);
  const [saveVersion, setSaveVersion] = useState<number>(0);

  // Scoped Mobile PWA Mode (?pwa=1 or standalone installed app)
  const [isPwaMode, setIsPwaMode] = useState<boolean>(false);
  const [pwaDepartment, setPwaDepartment] = useState<PwaDepartment | null>(
    null
  );
  const [pwaQcInspectorName, setPwaQcInspectorName] = useState<string>("");
  const [isSwitchingContext, setIsSwitchingContext] = useState<boolean>(false);
  const [isPwaCheckInOpen, setIsPwaCheckInOpen] = useState<boolean>(false);
  const [isManualPwaCheckInOpen, setIsManualPwaCheckInOpen] =
    useState<boolean>(false);
  const [pwaSessionCheckedIn, setPwaSessionCheckedIn] = useState<boolean>(false);
  const pendingCheckInSupervisorRef = useRef<{
    key: string;
    name: string;
  } | null>(null);
  const skipNextShiftFetchKeyRef = useRef<string | null>(null);
  const isSwitchingContextRef = useRef<boolean>(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const updatePwa = () => {
      const detected = detectPwaModeClient();
      setIsPwaMode(detected);
      if (detected) {
        try {
          const rawDept = localStorage.getItem(PWA_DEPARTMENT_STORAGE_KEY);
          if (rawDept === "production" || rawDept === "quality") {
            setPwaDepartment(rawDept);
          }
          const savedQc = (
            localStorage.getItem(PWA_QC_INSPECTOR_STORAGE_KEY) ||
            localStorage.getItem(LEGACY_QC_INSPECTOR_STORAGE_KEY) ||
            ""
          ).trim();
          if (savedQc) {
            setPwaQcInspectorName(savedQc);
          }
          const checked =
            sessionStorage.getItem(PWA_SESSION_CHECKED_IN_KEY) === "1";
          setPwaSessionCheckedIn(checked);
          if (!checked) {
            setIsManualPwaCheckInOpen(false);
            setIsPwaCheckInOpen(true);
          }
        } catch {
          setIsManualPwaCheckInOpen(false);
          setIsPwaCheckInOpen(true);
        }
      }
    };
    updatePwa();

    const mq = window.matchMedia("(display-mode: standalone)");
    const onMqChange = () => updatePwa();
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", onMqChange);
      return () => mq.removeEventListener("change", onMqChange);
    }
  }, []);

  // Redirect disallowed desktop routes based on active PWA department role
  useEffect(() => {
    if (!isPwaMode || !pathname) return;
    if (pwaDepartment === "quality") {
      const isAllowed =
        pathname.startsWith("/quality") || pathname.startsWith("/analytics");
      if (!isAllowed) {
        router.replace(ROUTES.QUALITY);
      }
      return;
    }
    const isAllowed =
      pathname.startsWith("/machines") ||
      pathname.startsWith("/analytics") ||
      pathname.startsWith("/master-data");
    if (!isAllowed) {
      router.replace(
        withShiftParams(ROUTES.MACHINES, {
          date: selectedDate,
          shift: selectedShift,
          line: selectedLine,
        })
      );
    }
  }, [
    isPwaMode,
    pwaDepartment,
    pathname,
    router,
    selectedDate,
    selectedShift,
    selectedLine,
  ]);

  const syncShiftUrl = useCallback(
    (date: string, shift: ShiftType, line: string) => {
      if (typeof window === "undefined") return;
      const curPath = window.location.pathname;
      if (
        !curPath.startsWith("/daily-sheet") &&
        !curPath.startsWith("/machines")
      ) {
        return;
      }
      try {
        const params = new URLSearchParams(window.location.search);
        if (date) params.set("date", date);
        if (shift) params.set("shift", shift);
        if (line) params.set("line", line);
        const queryString = params.toString();
        const newUrl = queryString ? `${curPath}?${queryString}` : curPath;
        const currentFull = `${curPath}${window.location.search}`;
        if (newUrl !== currentFull) {
          window.history.replaceState(null, "", newUrl);
        }
      } catch {
        // ignore replaceState errors
      }
    },
    []
  );

  const needsShiftData = Boolean(
    pathname &&
      (pathname.startsWith("/daily-sheet") || pathname.startsWith("/machines"))
  );

  const setSelectedDate = useCallback(
    (date: string) => {
      if (needsShiftData && date && date !== selectedDate) {
        setIsShiftLoading(true);
      }
      setSelectedDateState(date);
      syncShiftUrl(date, selectedShift, selectedLine);
    },
    [needsShiftData, selectedDate, selectedShift, selectedLine, syncShiftUrl]
  );

  const setSelectedShift = useCallback(
    (shift: ShiftType) => {
      if (needsShiftData && shift && shift !== selectedShift) {
        setIsShiftLoading(true);
      }
      setSelectedShiftState(shift);
      syncShiftUrl(selectedDate, shift, selectedLine);
    },
    [needsShiftData, selectedDate, selectedShift, selectedLine, syncShiftUrl]
  );

  const setSelectedLine = useCallback(
    (line: string) => {
      if (needsShiftData && line && line !== selectedLine) {
        setIsShiftLoading(true);
      }
      setSelectedLineState(line);
      syncShiftUrl(selectedDate, selectedShift, line);
    },
    [needsShiftData, selectedDate, selectedShift, selectedLine, syncShiftUrl]
  );

  // Hydrate initial URL query params (?date=&shift=&line=) once before initial fetch
  useEffect(() => {
    if (typeof window === "undefined") {
      setIsUrlHydrated(true);
      return;
    }
    try {
      const searchParams = new URLSearchParams(window.location.search);
      const qDate = searchParams.get("date");
      const qShift = searchParams.get("shift") as ShiftType | null;
      const qLine = searchParams.get("line");

      if (qDate && /^\d{4}-\d{2}-\d{2}$/.test(qDate) && qDate !== initialDate) {
        setSelectedDateState(qDate);
      }
      if (
        qShift &&
        availableShifts.includes(qShift) &&
        qShift !== initialShift
      ) {
        setSelectedShiftState(qShift);
      }
      if (qLine && availableLines.includes(qLine) && qLine !== initialLine) {
        setSelectedLineState(qLine);
      }
    } catch {
      // ignore
    } finally {
      setIsUrlHydrated(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Re-sync context filters when browser Back/Forward lands on a route with explicit ?date=&shift=&line=
  const applyUrlQueryIfPresent = useCallback(() => {
    if (typeof window === "undefined") return;
    if (isSwitchingContextRef.current) return;
    const curPath = window.location.pathname;
    if (
      !curPath.startsWith("/daily-sheet") &&
      !curPath.startsWith("/machines")
    ) {
      return;
    }
    try {
      const sp = new URLSearchParams(window.location.search);
      const qDate = sp.get("date");
      const qShift = sp.get("shift") as ShiftType | null;
      const qLine = sp.get("line");
      if (qDate && /^\d{4}-\d{2}-\d{2}$/.test(qDate)) {
        setSelectedDateState((prev) => (prev !== qDate ? qDate : prev));
      }
      if (qShift && availableShifts.includes(qShift)) {
        setSelectedShiftState((prev) => (prev !== qShift ? qShift : prev));
      }
      if (qLine && availableLines.includes(qLine)) {
        setSelectedLineState((prev) => (prev !== qLine ? qLine : prev));
      }
    } catch {
      // ignore
    }
  }, [availableLines, availableShifts]);

  useEffect(() => {
    if (!isUrlHydrated) return;
    applyUrlQueryIfPresent();
  }, [pathname, isUrlHydrated, applyUrlQueryIfPresent]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPopState = () => applyUrlQueryIfPresent();
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [applyUrlQueryIfPresent]);

  // Live server-anchored clock state
  const [currentServerNowIst, setCurrentServerNowIst] = useState<string>(
    serverNowIst || formatMsToIstString(Date.now())
  );
  const baseServerMsRef = useRef<number>(parseIstMs(serverNowIst));
  const basePerfMsRef = useRef<number>(
    typeof performance !== "undefined" ? performance.now() : 0
  );

  useEffect(() => {
    if (serverNowIst) {
      baseServerMsRef.current = parseIstMs(serverNowIst);
      basePerfMsRef.current =
        typeof performance !== "undefined" ? performance.now() : 0;
      setCurrentServerNowIst(serverNowIst);
    }
  }, [serverNowIst]);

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

  const shiftLock: ShiftLockInfo = useMemo(() => {
    return evaluateShiftLock(
      selectedDate,
      selectedShift,
      masterData.shifts ?? [],
      currentServerNowIst,
      isAdmin,
      30
    );
  }, [
    selectedDate,
    selectedShift,
    masterData.shifts,
    currentServerNowIst,
    isAdmin,
  ]);

  const [isShiftLocked, setIsShiftLocked] = useState<boolean>(
    ENFORCE_SHIFT_TIME_LOCKS && !isAdmin && !shiftLock.isEditable
  );
  const initialLockCheckSkippedRef = useRef(true);

  useEffect(() => {
    if (!ENFORCE_SHIFT_TIME_LOCKS || isAdmin) {
      setIsShiftLocked(false);
      return;
    }
    setIsShiftLocked(!shiftLock.isEditable);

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
  }, [
    selectedDate,
    selectedShift,
    initialDate,
    initialShift,
    isAdmin,
    shiftLock.isEditable,
  ]);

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

  const [currentShiftRows, setCurrentShiftRows] = useState<MachineShiftRow[]>(
    () =>
      ensureAllLineMachinesInRows(
        [],
        (initialMasterData.machines || []).filter((m) => {
          const mLine = (m.line || "Line 1").trim().toLowerCase();
          return (
            mLine === (initialLine || "Line 1").trim().toLowerCase() &&
            (m.status || "").trim().toLowerCase() !== "disabled"
          );
        }),
        initialDate,
        initialShift,
        initialLine,
        1305
      )
  );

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
  const [savingCount, setSavingCount] = useState<number>(0);
  const isSaving = savingCount > 0;
  const {
    runWithFeedback,
    cancelLoadingKey,
    setSourceLoading,
    notifySuccess,
    notifyError,
  } = useFeedback();
  const shiftFetchIdRef = useRef<number>(0);
  const inFlightShiftKeyRef = useRef<string>("");

  useEffect(() => {
    return () => {
      shiftFetchIdRef.current += 1;
      cancelLoadingKey("shift-sheet-fetch");
    };
  }, [cancelLoadingKey]);

  const draftKey = getDraftKey(selectedDate, selectedShift, selectedLine);
  const fetchedShiftKeyRef = useRef<string>("");
  const writeDraftTimerRef = useRef<NodeJS.Timeout | null>(null);

  const writeDraft = useCallback(
    (rows: MachineShiftRow[]) => {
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
          // Prune oldest shift drafts beyond 15 entries so 1GB Win7/PWA storage stays bounded
          const draftEntries: Array<{ key: string; updatedAt: string }> = [];
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (!k || !k.startsWith("neco_shift_draft_")) continue;
            let updatedAt = "";
            try {
              const raw = localStorage.getItem(k);
              if (raw) {
                const parsed = JSON.parse(raw) as { updatedAt?: string };
                updatedAt = parsed.updatedAt || "";
              }
            } catch {
              // treat malformed entries as oldest
            }
            draftEntries.push({ key: k, updatedAt });
          }
          if (draftEntries.length > 15) {
            draftEntries
              .filter((e) => e.key !== draftKey)
              .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
              .slice(0, draftEntries.length - 15)
              .forEach((e) => localStorage.removeItem(e.key));
          }
        } catch {
          // Ignore storage errors
        }
      }, 300);
    },
    [draftKey, selectedDate, selectedShift, selectedLine]
  );

  useEffect(() => {
    return () => {
      if (writeDraftTimerRef.current) {
        clearTimeout(writeDraftTimerRef.current);
      }
    };
  }, []);

  // Route-aware lazy shift loading: ONLY fetch shift logs on /daily-sheet or /machines*
  useEffect(() => {
    if (!isUrlHydrated || !needsShiftData) return;
    const shiftKey = `${selectedDate}|${selectedShift}|${selectedLine}`;
    if (skipNextShiftFetchKeyRef.current === shiftKey) {
      skipNextShiftFetchKeyRef.current = null;
      fetchedShiftKeyRef.current = shiftKey;
      return;
    }
    if (
      fetchedShiftKeyRef.current === shiftKey ||
      inFlightShiftKeyRef.current === shiftKey
    ) {
      return;
    }
    fetchedShiftKeyRef.current = shiftKey;
    inFlightShiftKeyRef.current = shiftKey;

    let isMounted = true;
    const currentFetchId = ++shiftFetchIdRef.current;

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

    if (!isShiftLocked) {
      try {
        const activeDraftKey = getDraftKey(
          selectedDate,
          selectedShift,
          selectedLine
        );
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
            const validMachineIds = new Set(
              masterData.machines.map((m) => m.id)
            );
            const validRows = parsed.rows.filter(
              (r: MachineShiftRow) =>
                validMachineIds.has(r.machineId) ||
                (Boolean(r.isTempMachine) === true &&
                  String(r.machineId || "").startsWith("temp_"))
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
              getShiftContextBundle(selectedDate, selectedShift, selectedLine)
                .then((bundle) => {
                  if (
                    isMounted &&
                    currentFetchId === shiftFetchIdRef.current
                  ) {
                    const cleanInc = (bundle.shiftInchargeName || "").trim();
                    const pendingSup = pendingCheckInSupervisorRef.current;
                    const expectedKey = `${selectedDate}|${selectedShift}|${selectedLine}`;
                    const resolvedInc =
                      cleanInc ||
                      (pendingSup && pendingSup.key === expectedKey
                        ? pendingSup.name
                        : "");
                    setShiftInchargeName(resolvedInc);
                    setSavedShiftInchargeName(resolvedInc);
                    setShiftItemTotals(bundle.shiftItemTotals || []);
                  }
                })
                .catch(() => {})
                .finally(() => {
                  if (inFlightShiftKeyRef.current === shiftKey) {
                    inFlightShiftKeyRef.current = "";
                  }
                  if (
                    isMounted &&
                    currentFetchId === shiftFetchIdRef.current
                  ) {
                    setSettledShiftKey(shiftKey);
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
        // Ignore malformed localStorage
      }
    }

    runWithFeedback(
      async () => {
        const bundle = await getShiftContextBundle(
          selectedDate,
          selectedShift,
          selectedLine
        );
        if (isMounted && currentFetchId === shiftFetchIdRef.current) {
          const reconciled = ensureAllLineMachinesInRows(
            bundle.rows || [],
            currentLineMachines,
            selectedDate,
            selectedShift,
            selectedLine,
            activeShiftWorkingMinutes
          );
          const cleanInc = (bundle.shiftInchargeName || "").trim();
          const pendingSup = pendingCheckInSupervisorRef.current;
          const expectedKey = `${selectedDate}|${selectedShift}|${selectedLine}`;
          const resolvedInc =
            cleanInc ||
            (pendingSup && pendingSup.key === expectedKey
              ? pendingSup.name
              : "");
          setCurrentShiftRows(reconciled);
          setShiftItemTotals(bundle.shiftItemTotals || []);
          setShiftInchargeName(resolvedInc);
          setSavedShiftInchargeName(resolvedInc);
          setHasUnsavedDraft(false);
        }
        return bundle.rows;
      },
      {
        loadingMessage: `Loading ${selectedLine} (${selectedShift})...`,
        errorTitle: "Failed to load shift sheet",
        taskKey: "shift-sheet-fetch",
      }
    ).finally(() => {
      if (inFlightShiftKeyRef.current === shiftKey) {
        inFlightShiftKeyRef.current = "";
      }
      if (isMounted && currentFetchId === shiftFetchIdRef.current) {
        setSettledShiftKey(shiftKey);
        setIsShiftLoading(false);
      }
    });

    return () => {
      isMounted = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isUrlHydrated, needsShiftData, selectedDate, selectedShift, selectedLine]);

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
        const bundle = await getShiftContextBundle(
          selectedDate,
          selectedShift,
          selectedLine
        );
        const reconciled = ensureAllLineMachinesInRows(
          bundle.rows || [],
          currentLineMachines,
          selectedDate,
          selectedShift,
          selectedLine,
          activeShiftWorkingMinutes
        );
        if (currentFetchId === shiftFetchIdRef.current) {
          const cleanInc = (bundle.shiftInchargeName || "").trim();
          setCurrentShiftRows(reconciled);
          setShiftItemTotals(bundle.shiftItemTotals || []);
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
      const filtered = existing.filter(
        (n) => n.trim().toLowerCase() !== clean.toLowerCase()
      );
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
        setSaveVersion((v) => v + 1);
        notifySuccess(
          res.inchargeName ? "Shift Incharge Saved" : "Shift Incharge Cleared",
          `${selectedLine} • ${selectedShift}: ${res.inchargeName || "Unassigned"}`
        );
      }
    } catch (err) {
      console.error("Failed to save shift line incharge:", err);
      notifyError(
        "Could Not Save Incharge",
        err instanceof Error
          ? err.message
          : "Failed to save Shift / Line Incharge."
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

    const activeShiftObj = masterData.shifts?.find(
      (s) => s.displayName === selectedShift || s.shiftCode === selectedShift
    );
    const shiftWorkingMinutes =
      activeShiftObj?.shiftWorkingMinutes ??
      rowsToSave[0]?.totalWorkingMinutes ??
      0;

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
          shiftWorkingMinutes ||
            mRows[0]?.shiftWorkingMinutes ||
            mRows[0]?.totalWorkingMinutes ||
            0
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
    const machineBalances = new Map<
      string,
      ReturnType<typeof calculateMachineGroupTimeBalance>
    >();

    touchedMachineIds.forEach((mId) => {
      const balance = calculateMachineGroupTimeBalance(
        workingRows,
        mId,
        shiftWorkingMinutes
      );
      machineBalances.set(mId, balance);
      if (!balance.isBalanced) {
        unbalancedMachineIds.push(mId);
      }
    });

    if (unbalancedMachineIds.length > 0) {
      const firstBadId = unbalancedMachineIds[0];
      const bal = machineBalances.get(firstBadId)!;
      const firstBadRow = workingRows.find((r) => r.machineId === firstBadId)!;
      let details = "";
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

    setSavingCount((c) => c + 1);
    try {
      await runWithFeedback(
        async () => {
          const totalsToSave =
            itemTotalsToSave !== undefined ? itemTotalsToSave : shiftItemTotals;
          const cleanIncharge = shiftInchargeName.trim();
          const [result, , incRes] = await Promise.all([
            saveShiftSheetRows(sanitizedRows),
            saveShiftItemProduction(
              selectedDate,
              selectedShift,
              selectedLine,
              totalsToSave
            ),
            saveShiftLineIncharge(
              selectedDate,
              selectedShift,
              selectedLine,
              cleanIncharge
            ),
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
            setSaveVersion((v) => v + 1);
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
    } finally {
      setSavingCount((c) => Math.max(0, c - 1));
    }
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

    setSavingCount((c) => c + 1);
    try {
      await runWithFeedback(
        async () => {
          const cleanIncharge = shiftInchargeName.trim();
          const shouldSyncIncharge =
            cleanIncharge !== savedShiftInchargeName.trim();
          const [result, incRes] = await Promise.all([
            updateSingleMachineLog(rowToSave),
            shouldSyncIncharge
              ? saveShiftLineIncharge(
                  selectedDate,
                  selectedShift,
                  selectedLine,
                  cleanIncharge
                )
              : Promise.resolve(null),
          ]);
          if (incRes?.success) {
            setShiftInchargeName(incRes.inchargeName);
            setSavedShiftInchargeName(incRes.inchargeName);
            recordUsedShiftIncharge(incRes.inchargeName);
          }
          if (result?.success && result?.row) {
            const exists = displayRows.some(
              (r) =>
                r.machineId === result.row.machineId &&
                (r.runNo || 1) === (result.row.runNo || 1)
            );
            const updatedRows = exists
              ? displayRows.map((r) =>
                  r.machineId === result.row.machineId &&
                  (r.runNo || 1) === (result.row.runNo || 1)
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
            setSaveVersion((v) => v + 1);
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
    } finally {
      setSavingCount((c) => Math.max(0, c - 1));
    }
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

    setSavingCount((c) => c + 1);
    try {
      await runWithFeedback(
        async () => {
          const cleanIncharge = shiftInchargeName.trim();
          const shouldSyncIncharge =
            cleanIncharge !== savedShiftInchargeName.trim();
          const [result, incRes] = await Promise.all([
            saveMachineRuns(sanitizedRuns),
            shouldSyncIncharge
              ? saveShiftLineIncharge(
                  selectedDate,
                  selectedShift,
                  selectedLine,
                  cleanIncharge
                )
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
            setSaveVersion((v) => v + 1);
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
    } finally {
      setSavingCount((c) => Math.max(0, c - 1));
    }
  };

  const handleSaveKioskShiftProduction = async (
    totalsToSave: ShiftItemProductionRow[]
  ) => {
    if (isShiftLocked) {
      alert("Shift is locked — changes cannot be saved.");
      return;
    }

    const sanitizedTotals: ShiftItemProductionRow[] = (totalsToSave || []).map(
      (t) => ({
        ...t,
        date: selectedDate || t.date,
        shift: selectedShift || t.shift,
        line: selectedLine || t.line,
      })
    );

    const totalPcs = sanitizedTotals.reduce(
      (sum, r) => sum + (Number(r.totalProduction) || 0),
      0
    );

    setSavingCount((c) => c + 1);
    try {
      await runWithFeedback(
        async () => {
          const cleanIncharge = shiftInchargeName.trim();
          const shouldSyncIncharge =
            cleanIncharge !== savedShiftInchargeName.trim();
          const [result, incRes] = await Promise.all([
            saveShiftItemProduction(
              selectedDate,
              selectedShift,
              selectedLine,
              sanitizedTotals
            ),
            shouldSyncIncharge
              ? saveShiftLineIncharge(
                  selectedDate,
                  selectedShift,
                  selectedLine,
                  cleanIncharge
                )
              : Promise.resolve(null),
          ]);
          if (incRes?.success) {
            setShiftInchargeName(incRes.inchargeName);
            setSavedShiftInchargeName(incRes.inchargeName);
            recordUsedShiftIncharge(incRes.inchargeName);
          }
          if (result?.success) {
            setShiftItemTotals(sanitizedTotals);
            setSaveVersion((v) => v + 1);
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
    } finally {
      setSavingCount((c) => Math.max(0, c - 1));
    }
  };

  const handleRefreshMasterData = async () => {
    await runWithFeedback(
      async () => {
        const freshMaster = await getMasterData();
        setMasterData(freshMaster);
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
        params.oldOperation.trim().toLowerCase() !==
          params.newOperation.trim().toLowerCase()
      ) {
        renameMap.set(
          params.oldOperation.trim().toLowerCase(),
          params.newOperation.trim()
        );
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
    if (
      !window.confirm(
        "Reload shift rows fresh from database and clear local draft?"
      )
    )
      return;
    try {
      localStorage.removeItem(draftKey);
    } catch {
      // ignore
    }
    await runWithFeedback(
      async () => {
        const bundle = await getShiftContextBundle(
          selectedDate,
          selectedShift,
          selectedLine
        );
        const reconciled = ensureAllLineMachinesInRows(
          bundle.rows || [],
          currentLineMachines,
          selectedDate,
          selectedShift,
          selectedLine,
          activeShiftWorkingMinutes
        );
        setCurrentShiftRows(reconciled);
        setShiftItemTotals(bundle.shiftItemTotals || []);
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

  const handleOpenMachinePage = useCallback(
    (params: OpenMachineParams) => {
      const nextDate = params.date || selectedDate;
      const nextShift = params.shift || selectedShift;
      const matchedLine = params.line
        ? availableLines.find(
            (l) => l.trim().toLowerCase() === params.line!.trim().toLowerCase()
          ) || params.line
        : selectedLine;

      const isContextChanging =
        nextDate !== selectedDate ||
        nextShift !== selectedShift ||
        matchedLine !== selectedLine;
      if (isContextChanging) setIsShiftLoading(true);
      if (nextDate !== selectedDate) setSelectedDateState(nextDate);
      if (nextShift !== selectedShift) setSelectedShiftState(nextShift);
      if (matchedLine !== selectedLine) setSelectedLineState(matchedLine);

      setReturnTab(params.fromTab ?? activeTab);
      const targetUrl = withShiftParams(ROUTES.MACHINE_DETAIL(params.machineId), {
        date: nextDate,
        shift: nextShift,
        line: matchedLine,
      });
      triggerRouteProgressStart(targetUrl);
      router.push(targetUrl);
    },
    [selectedDate, selectedShift, selectedLine, availableLines, activeTab, router]
  );

  const handleOpenShiftSheet = useCallback(
    (date: string, shift: string, line?: string) => {
      const nextDate = date || selectedDate;
      const nextShift = (shift as ShiftType) || selectedShift;
      const matchedLine = line
        ? availableLines.find(
            (l) => l.trim().toLowerCase() === line.trim().toLowerCase()
          ) || selectedLine
        : selectedLine;

      const isContextChanging =
        nextDate !== selectedDate ||
        nextShift !== selectedShift ||
        matchedLine !== selectedLine;
      if (isContextChanging) setIsShiftLoading(true);
      if (nextDate !== selectedDate) setSelectedDateState(nextDate);
      if (nextShift !== selectedShift) setSelectedShiftState(nextShift);
      if (matchedLine !== selectedLine) setSelectedLineState(matchedLine);

      setReturnTab(null);
      const targetUrl = withShiftParams(ROUTES.DAILY_SHEET, {
        date: nextDate,
        shift: nextShift,
        line: matchedLine,
      });
      triggerRouteProgressStart(targetUrl);
      router.push(targetUrl);
    },
    [selectedDate, selectedShift, selectedLine, availableLines, router]
  );

  const openPwaCheckInModal = useCallback(() => {
    setIsManualPwaCheckInOpen(true);
    setIsPwaCheckInOpen(true);
  }, []);

  const closePwaCheckInModal = useCallback(() => {
    setIsManualPwaCheckInOpen(false);
    setIsPwaCheckInOpen(false);
  }, []);

  const applyPwaShiftSwitch = useCallback(
    async ({
      department,
      supervisorName,
      qcInspectorName,
      date: nextDate,
      shift: nextShift,
      line: nextLine,
    }: PwaCheckInPayload) => {
      if (department === "quality") {
        const cleanQc = (qcInspectorName || "").trim();
        if (typeof window !== "undefined") {
          try {
            localStorage.setItem(PWA_DEPARTMENT_STORAGE_KEY, "quality");
            if (cleanQc) {
              localStorage.setItem(PWA_QC_INSPECTOR_STORAGE_KEY, cleanQc);
              localStorage.setItem(LEGACY_QC_INSPECTOR_STORAGE_KEY, cleanQc);
            }
            sessionStorage.setItem(PWA_SESSION_CHECKED_IN_KEY, "1");
          } catch {
            // ignore storage errors
          }
        }
        setPwaDepartment("quality");
        if (cleanQc) {
          setPwaQcInspectorName(cleanQc);
        }
        setPwaSessionCheckedIn(true);
        setIsManualPwaCheckInOpen(false);
        setIsPwaCheckInOpen(false);
        if (!pathname?.startsWith("/quality")) {
          triggerRouteProgressStart(ROUTES.QUALITY);
          router.replace(ROUTES.QUALITY);
        }
        return;
      }

      let storedSup = "";
      if (typeof window !== "undefined") {
        try {
          storedSup = (
            localStorage.getItem(PWA_SUPERVISOR_STORAGE_KEY) || ""
          ).trim();
        } catch {
          // ignore
        }
      }
      const resolvedSupervisor =
        supervisorName.trim() || shiftInchargeName.trim() || storedSup;

      if (typeof window !== "undefined") {
        try {
          localStorage.setItem(PWA_DEPARTMENT_STORAGE_KEY, "production");
          if (resolvedSupervisor) {
            localStorage.setItem(
              PWA_SUPERVISOR_STORAGE_KEY,
              resolvedSupervisor
            );
          }
          if (nextLine) {
            localStorage.setItem(PWA_LAST_LINE_STORAGE_KEY, nextLine);
          }
          sessionStorage.setItem(PWA_SESSION_CHECKED_IN_KEY, "1");
        } catch {
          // ignore storage errors
        }
      }
      setPwaDepartment("production");

      const targetKey = `${nextDate}|${nextShift}|${nextLine}`;
      skipNextShiftFetchKeyRef.current = targetKey;
      fetchedShiftKeyRef.current = targetKey;
      isSwitchingContextRef.current = true;
      setIsSwitchingContext(true);
      const fetchId = ++shiftFetchIdRef.current;
      pendingCheckInSupervisorRef.current = {
        key: targetKey,
        name: resolvedSupervisor,
      };
      cancelLoadingKey("shift-sheet-fetch");

      const targetLineLower = (nextLine || "Line 1").trim().toLowerCase();
      const targetLineMachines = (masterData.machines || [])
        .filter((m) => {
          const mLine = (m.line || "Line 1").trim().toLowerCase();
          if (mLine !== targetLineLower) return false;
          return (m.status || "").trim().toLowerCase() !== "disabled";
        })
        .sort((a, b) => {
          const orderA = typeof a.sortOrder === "number" ? a.sortOrder : 9999;
          const orderB = typeof b.sortOrder === "number" ? b.sortOrder : 9999;
          if (orderA !== orderB) return orderA - orderB;
          return (a.name || "").localeCompare(b.name || "");
        });

      const nextShiftCode = nextShift.startsWith("Shift")
        ? nextShift.split(" ")[0] + " " + nextShift.split(" ")[1]
        : nextShift;
      const nextShiftMins =
        masterData.shifts?.find(
          (s) =>
            s.displayName === nextShift ||
            s.shiftCode === nextShift ||
            s.shiftCode === nextShiftCode
        )?.shiftWorkingMinutes ?? 1305;

      // Optimistic instant UI state + close modal immediately
      setCurrentShiftRows(
        ensureAllLineMachinesInRows(
          [],
          targetLineMachines,
          nextDate,
          nextShift,
          nextLine,
          nextShiftMins
        )
      );
      setHasUnsavedDraft(false);
      setShiftInchargeName(resolvedSupervisor);
      if (resolvedSupervisor) {
        setSavedShiftInchargeName(resolvedSupervisor);
        recordUsedShiftIncharge(resolvedSupervisor);
      }
      setSelectedDateState(nextDate);
      setSelectedShiftState(nextShift);
      setSelectedLineState(nextLine);
      setIsShiftLoading(true);
      setPwaSessionCheckedIn(true);
      setIsManualPwaCheckInOpen(false);
      setIsPwaCheckInOpen(false);

      if (pathname !== ROUTES.MACHINES) {
        const targetUrl = withShiftParams(ROUTES.MACHINES, {
          date: nextDate,
          shift: nextShift,
          line: nextLine,
        });
        triggerRouteProgressStart(targetUrl);
        router.replace(targetUrl);
      } else {
        syncShiftUrl(nextDate, nextShift, nextLine);
      }

      try {
        const result = await runWithFeedback(
          () =>
            switchPwaShiftContext({
              date: nextDate,
              shift: nextShift,
              line: nextLine,
              supervisorName: resolvedSupervisor,
            }),
          {
            loadingMessage: `Loading ${nextLine} (${nextShift})...`,
            errorTitle: "Could Not Switch Shift / Line",
            taskKey: "shift-sheet-fetch",
          }
        );
        if (!result || fetchId !== shiftFetchIdRef.current) return;

        const reconciled = ensureAllLineMachinesInRows(
          result.rows || [],
          targetLineMachines,
          nextDate,
          nextShift,
          nextLine,
          nextShiftMins
        );
        const finalSupervisor =
          (result.shiftInchargeName || "").trim() || resolvedSupervisor;

        setCurrentShiftRows(reconciled);
        setShiftItemTotals(result.shiftItemTotals || []);
        setShiftInchargeName(finalSupervisor);
        setSavedShiftInchargeName(finalSupervisor);
        if (finalSupervisor) {
          recordUsedShiftIncharge(finalSupervisor);
        }
        setSaveVersion((v) => v + 1);
      } finally {
        if (fetchId === shiftFetchIdRef.current) {
          setSettledShiftKey(targetKey);
          setIsShiftLoading(false);
        }
        isSwitchingContextRef.current = false;
        setIsSwitchingContext(false);
      }
    },
    [
      shiftInchargeName,
      cancelLoadingKey,
      masterData.machines,
      masterData.shifts,
      recordUsedShiftIncharge,
      pathname,
      router,
      syncShiftUrl,
      runWithFeedback,
    ]
  );

  const currentShiftKey =
    isUrlHydrated && selectedDate && selectedShift && selectedLine
      ? `${selectedDate}|${selectedShift}|${selectedLine}`
      : "";
  const effectiveIsShiftLoading =
    needsShiftData &&
    (isShiftLoading ||
      (Boolean(currentShiftKey) && settledShiftKey !== currentShiftKey));

  useEffect(() => {
    setSourceLoading("shift", effectiveIsShiftLoading);
    return () => setSourceLoading("shift", false);
  }, [effectiveIsShiftLoading, setSourceLoading]);

  const value: DashboardShellContextValue = {
    masterData,
    availableLines,
    availableShifts,
    selectedDate,
    setSelectedDate,
    selectedShift,
    setSelectedShift,
    selectedLine,
    setSelectedLine,
    displayRows,
    shiftItemTotals,
    setShiftItemTotals,
    shiftInchargeName,
    setShiftInchargeName,
    savedShiftInchargeName,
    isSavingIncharge,
    isShiftLoading: effectiveIsShiftLoading,
    hasUnsavedDraft,
    isSaving,
    isAdmin,
    isShiftLocked,
    shiftLock,
    isPwaMode,
    pwaDepartment,
    pwaQcInspectorName,
    isSwitchingContext,
    openPwaCheckInModal,
    returnTab,
    setReturnTab,
    handleRowsChange,
    handleDiscardDraft,
    handleSaveShiftIncharge,
    handleSaveShiftSheet,
    handleSaveSingleKioskRow,
    handleSaveMachineRuns,
    handleSaveKioskShiftProduction,
    handleRefreshMasterData,
    handleRenameOperator,
    handleRenameItem,
    handleExportExcel,
    handleResetDemo,
    handleOpenMachinePage,
    handleOpenShiftSheet,
  };

  const pwaQueryParams = {
    date: selectedDate,
    shift: selectedShift,
    line: selectedLine,
  };

  return (
    <DashboardShellContext.Provider value={value}>
      <AnalyticsStateProvider
        rows={displayRows}
        selectedDate={selectedDate}
        masterData={masterData}
        saveVersion={saveVersion}
      >
        <div className="min-h-screen bg-slate-50 text-slate-900 overflow-x-clip">
          <Header
            activeTab={activeTab}
            selectedDate={selectedDate}
            setSelectedDate={setSelectedDate}
            selectedShift={selectedShift}
            setSelectedShift={setSelectedShift}
            selectedLine={selectedLine}
            setSelectedLine={setSelectedLine}
            productionLines={availableLines}
            shifts={availableShifts}
            hasUnsavedChanges={hasUnsavedDraft}
            onSaveShiftLog={() =>
              handleSaveShiftSheet(displayRows, shiftItemTotals)
            }
            onExportExcel={handleExportExcel}
            onResetDemo={handleResetDemo}
            isSaving={isSaving}
            isAdmin={isAdmin}
            isShiftLocked={isShiftLocked}
            shiftLock={shiftLock}
            isPwaMode={isPwaMode}
            pwaDepartment={pwaDepartment}
            pwaQcInspectorName={pwaQcInspectorName}
            shiftInchargeName={shiftInchargeName}
            onOpenPwaCheckIn={openPwaCheckInModal}
          />
          <main
            className={`w-full max-w-none px-2 xl:px-3 py-3 ${
              isPwaMode ? "pb-20 md:pb-3" : ""
            }`}
          >
            {children}
          </main>

          {/* Role-Scoped Mobile PWA Fixed Bottom Navigation */}
          {isPwaMode && (
            <nav
              aria-label="Mobile Shop-Floor Navigation"
              className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-slate-900 border-t border-slate-800 pb-[env(safe-area-inset-bottom)] shadow-2xl"
            >
              {pwaDepartment === "quality" ? (
                <div className="grid grid-cols-2">
                  <Link
                    href={ROUTES.QUALITY}
                    prefetch={true}
                    className={`min-h-[60px] flex flex-col items-center justify-center gap-1 text-xs font-bold transition-colors ${
                      activeTab === "quality"
                        ? "text-amber-400 bg-slate-800/70"
                        : "text-slate-300 hover:text-white"
                    }`}
                  >
                    <ClipboardCheck className="w-5 h-5" />
                    <span>Quality</span>
                  </Link>
                  <Link
                    href={ROUTES.ANALYTICS_TAB("product")}
                    prefetch={true}
                    className={`min-h-[60px] flex flex-col items-center justify-center gap-1 text-xs font-bold border-l border-slate-800 transition-colors ${
                      activeTab === "analytics"
                        ? "text-teal-400 bg-slate-800/70"
                        : "text-slate-300 hover:text-white"
                    }`}
                  >
                    <BarChart3 className="w-5 h-5" />
                    <span>Analytics</span>
                  </Link>
                </div>
              ) : (
                <div className="grid grid-cols-3">
                  <Link
                    href={withShiftParams(ROUTES.MACHINES, pwaQueryParams)}
                    prefetch={true}
                    className={`min-h-[60px] flex flex-col items-center justify-center gap-1 text-xs font-bold transition-colors ${
                      activeTab === "kiosk"
                        ? "text-emerald-400 bg-slate-800/70"
                        : "text-slate-300 hover:text-white"
                    }`}
                  >
                    <Monitor className="w-5 h-5" />
                    <span>Machines</span>
                  </Link>
                  <Link
                    href={ROUTES.ANALYTICS_TAB("product")}
                    prefetch={true}
                    className={`min-h-[60px] flex flex-col items-center justify-center gap-1 text-xs font-bold border-l border-slate-800 transition-colors ${
                      activeTab === "analytics"
                        ? "text-teal-400 bg-slate-800/70"
                        : "text-slate-300 hover:text-white"
                    }`}
                  >
                    <BarChart3 className="w-5 h-5" />
                    <span>Analytics</span>
                  </Link>
                  <Link
                    href={ROUTES.MASTER_DATA_TAB("machines")}
                    prefetch={true}
                    className={`min-h-[60px] flex flex-col items-center justify-center gap-1 text-xs font-bold border-l border-slate-800 transition-colors ${
                      activeTab === "settings"
                        ? "text-emerald-400 bg-slate-800/70"
                        : "text-slate-300 hover:text-white"
                    }`}
                  >
                    <Sliders className="w-5 h-5" />
                    <span>Master Data</span>
                  </Link>
                </div>
              )}
            </nav>
          )}

          {/* First-Time Onboarding, Department Role & Check-In Modal in PWA Mode */}
          {isPwaMode && isUrlHydrated && (
            <PwaShiftCheckInModal
              isOpen={isPwaCheckInOpen}
              mode={isManualPwaCheckInOpen ? "switch" : "startup"}
              canCancel={isManualPwaCheckInOpen || pwaSessionCheckedIn}
              onClose={closePwaCheckInModal}
              shiftIncharges={masterData.shiftIncharges ?? []}
              usedShiftIncharges={masterData.usedShiftIncharges ?? []}
              availableShifts={availableShifts}
              availableLines={availableLines}
              defaultDate={selectedDate || initialDate}
              defaultShift={selectedShift || initialShift}
              defaultLine={selectedLine || initialLine}
              defaultDepartment={pwaDepartment}
              initialSupervisorName={shiftInchargeName}
              initialQcInspectorName={pwaQcInspectorName}
              onConfirmCheckIn={applyPwaShiftSwitch}
            />
          )}
        </div>
      </AnalyticsStateProvider>
    </DashboardShellContext.Provider>
  );
}

export function useOptionalDashboardShell(): DashboardShellContextValue | null {
  return useContext(DashboardShellContext);
}

export function useDashboardShell(): DashboardShellContextValue {
  const ctx = useContext(DashboardShellContext);
  if (!ctx) {
    throw new Error(
      "useDashboardShell must be used inside <DashboardShellProvider>"
    );
  }
  return ctx;
}
