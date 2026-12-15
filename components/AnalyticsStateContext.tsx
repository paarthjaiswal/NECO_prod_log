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
import { usePathname } from "next/navigation";
import { getAnalyticsBundle } from "@/actions/shiftActions";
import { useFeedback } from "@/context/FeedbackContext";
import {
  buildShiftLineInchargeLookup,
  EnrichedAnalyticsRow,
  enrichShiftLogs,
  MachineGroupByMode,
} from "@/services/analyticsEngine";
import {
  MachineShiftRow,
  MasterDataState,
  QcBatchInspection,
  QcDefectAttribution,
  ShiftItemProductionRow,
  ShiftLineInchargeRecord,
} from "@/types";

export type AnalyticsDateMode = "day" | "last7" | "custom";
export type AnalyticsPresetKey = AnalyticsDateMode;

export interface AnalyticsFilterSelection {
  lines: string[];
  shifts: string[];
  itemKeys: string[];
  machineIds: string[];
  groupKeys: string[];
}

export type MachineSortKey =
  | "oee"
  | "availability"
  | "productivity"
  | "quality"
  | "actual"
  | "downtime"
  | "name"
  | "totalBd"
  | "bdPct"
  | "bdNoDisc"
  | "bdChange"
  | "bdToolFixing"
  | "bdPower"
  | "bdOperator"
  | "bdMachine"
  | "bdFixProg"
  | "bdRework"
  | "bdMisc";

export type ProductMatrixView = "summary" | "machineOp";
export type MachineMatrixView = "oee" | "dt";
export type PeriodGranularity = "day" | "week";

function getLocalDateString(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function shiftIsoDateLocal(iso: string, deltaDays: number): string {
  const parts = (iso || "").split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => isNaN(n))) return iso;
  const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + deltaDays));
  return d.toISOString().slice(0, 10);
}

export function computeAnalyticsPresetDates(refDate?: string): {
  day: { from: string; to: string };
  last7: { from: string; to: string };
  today: { from: string; to: string };
} {
  const fallbackToday = getLocalDateString(new Date());
  const todayStr =
    refDate && /^\d{4}-\d{2}-\d{2}$/.test(refDate) ? refDate : fallbackToday;
  const last7From = shiftIsoDateLocal(todayStr, -6);

  return {
    day: { from: todayStr, to: todayStr },
    last7: { from: last7From, to: todayStr },
    today: { from: todayStr, to: todayStr },
  };
}

export interface AnalyticsStateContextValue {
  initialPresets: {
    day: { from: string; to: string };
    last7: { from: string; to: string };
    today: { from: string; to: string };
  };
  todayIso: string;
  activePreset: AnalyticsDateMode;
  setActivePreset: React.Dispatch<React.SetStateAction<AnalyticsDateMode>>;
  fromDate: string;
  setFromDate: React.Dispatch<React.SetStateAction<string>>;
  toDate: string;
  setToDate: React.Dispatch<React.SetStateAction<string>>;
  customFromInput: string;
  setCustomFromInput: React.Dispatch<React.SetStateAction<string>>;
  customToInput: string;
  setCustomToInput: React.Dispatch<React.SetStateAction<string>>;
  historicalLogs: MachineShiftRow[];
  historicalItemProduction: ShiftItemProductionRow[];
  mtdItemProduction: ShiftItemProductionRow[];
  orderProgressByItemKey: Record<string, number>;
  historicalIncharges: ShiftLineInchargeRecord[];
  qcInspections: QcBatchInspection[];
  qcAttributions: QcDefectAttribution[];
  mergedLogs: MachineShiftRow[];
  inchargeLookupMap: Map<string, string>;
  enrichedAllRows: EnrichedAnalyticsRow[];
  isAnalyticsLoading: boolean;
  fetchRange: (from: string, to: string) => Promise<void>;
  invalidateCache: () => void;
  selectDayMode: (dateIso?: string) => void;
  stepAnalyticsDay: (deltaDays: -1 | 1) => void;
  selectLast7Mode: () => void;
  applyCustomRange: (fromIso: string, toIso: string) => void;
  handleDateRangeChange: (from: string, to: string, preset?: string) => void;
  handleSelectSingleDateMode: () => void;
  handleSingleDateValueChange: (nextDate: string) => void;
  handleSelectCustomRangeMode: () => void;
  handleApplyCustomDates: () => void;
  selectedLines: string[];
  selectedShifts: string[];
  selectedItemKeys: string[];
  selectedMachineIds: string[];
  selectedGroupKeys: string[];
  activeFilterCount: number;
  applyFilters: (next: AnalyticsFilterSelection) => void;
  clearAllFilters: () => void;
  removeFilterChip: (
    type: "line" | "shift" | "item" | "machine" | "group",
    value: string
  ) => void;
  handleResetFilters: () => void;
  productGroupByItemGroup: boolean;
  setProductGroupByItemGroup: React.Dispatch<React.SetStateAction<boolean>>;
  periodGranularity: PeriodGranularity;
  setPeriodGranularity: React.Dispatch<React.SetStateAction<PeriodGranularity>>;
  productMatrixView: ProductMatrixView;
  setProductMatrixView: React.Dispatch<React.SetStateAction<ProductMatrixView>>;
  machineMatrixView: MachineMatrixView;
  setMachineMatrixView: React.Dispatch<React.SetStateAction<MachineMatrixView>>;
  machineSortKey: MachineSortKey;
  setMachineSortKey: React.Dispatch<React.SetStateAction<MachineSortKey>>;
  machineSortOrder: "asc" | "desc";
  setMachineSortOrder: React.Dispatch<React.SetStateAction<"asc" | "desc">>;
  machineGroupBy: MachineGroupByMode;
  setMachineGroupBy: React.Dispatch<React.SetStateAction<MachineGroupByMode>>;
  expandedProducts: Set<string>;
  setExpandedProducts: React.Dispatch<React.SetStateAction<Set<string>>>;
  expandedTrendDates: Set<string>;
  setExpandedTrendDates: React.Dispatch<React.SetStateAction<Set<string>>>;
  expandedShiftKeys: Set<string>;
  setExpandedShiftKeys: React.Dispatch<React.SetStateAction<Set<string>>>;
}

const AnalyticsStateContext = createContext<AnalyticsStateContextValue | null>(
  null
);

export function AnalyticsStateProvider({
  rows,
  selectedDate,
  saveVersion = 0,
  children,
}: {
  rows: MachineShiftRow[];
  selectedDate: string;
  masterData?: MasterDataState;
  saveVersion?: number;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const isAnalyticsRoute = Boolean(
    pathname?.startsWith("/analytics") &&
      !pathname?.startsWith("/analytics/run-sheet") &&
      !pathname?.startsWith("/analytics/yesterday")
  );
  const { runWithFeedback, cancelLoadingKey, setSourceLoading } = useFeedback();

  const initialPresets = useMemo(
    () => computeAnalyticsPresetDates(selectedDate),
    [selectedDate]
  );

  const [activePreset, setActivePreset] = useState<AnalyticsDateMode>("last7");
  const [fromDate, setFromDate] = useState<string>(initialPresets.last7.from);
  const [toDate, setToDate] = useState<string>(initialPresets.last7.to);
  const [customFromInput, setCustomFromInput] = useState<string>(
    initialPresets.last7.from
  );
  const [customToInput, setCustomToInput] = useState<string>(
    initialPresets.last7.to
  );
  const [isUrlHydrated, setIsUrlHydrated] = useState<boolean>(false);

  const [historicalLogs, setHistoricalLogs] = useState<MachineShiftRow[]>([]);
  const [historicalItemProduction, setHistoricalItemProduction] = useState<
    ShiftItemProductionRow[]
  >([]);
  const [mtdItemProduction, setMtdItemProduction] = useState<
    ShiftItemProductionRow[]
  >([]);
  const [orderProgressByItemKey, setOrderProgressByItemKey] = useState<
    Record<string, number>
  >({});
  const [historicalIncharges, setHistoricalIncharges] = useState<
    ShiftLineInchargeRecord[]
  >([]);
  const [qcInspections, setQcInspections] = useState<QcBatchInspection[]>([]);
  const [qcAttributions, setQcAttributions] = useState<QcDefectAttribution[]>([]);
  const [isAnalyticsLoading, setIsAnalyticsLoading] = useState<boolean>(
    isAnalyticsRoute
  );
  const [hasSettledRange, setHasSettledRange] = useState<string>("");

  // Multi-select filter arrays (empty array = All)
  const [selectedLines, setSelectedLines] = useState<string[]>([]);
  const [selectedShifts, setSelectedShifts] = useState<string[]>([]);
  const [selectedItemKeys, setSelectedItemKeys] = useState<string[]>([]);
  const [selectedMachineIds, setSelectedMachineIds] = useState<string[]>([]);
  const [selectedGroupKeys, setSelectedGroupKeys] = useState<string[]>([]);
  const [productGroupByItemGroup, setProductGroupByItemGroup] =
    useState<boolean>(false);

  const [periodGranularity, setPeriodGranularity] =
    useState<PeriodGranularity>("day");
  const [productMatrixView, setProductMatrixView] =
    useState<ProductMatrixView>("summary");
  const [machineMatrixView, setMachineMatrixView] =
    useState<MachineMatrixView>("oee");
  const [machineSortKey, setMachineSortKey] = useState<MachineSortKey>("oee");
  const [machineSortOrder, setMachineSortOrder] = useState<"asc" | "desc">(
    "desc"
  );
  const [machineGroupBy, setMachineGroupBy] =
    useState<MachineGroupByMode>("line");
  const [expandedProducts, setExpandedProducts] = useState<Set<string>>(
    new Set()
  );
  const [expandedTrendDates, setExpandedTrendDates] = useState<Set<string>>(
    new Set()
  );
  const [expandedShiftKeys, setExpandedShiftKeys] = useState<Set<string>>(
    new Set()
  );

  // Hydrate analytics query params once on mount if landing directly on /analytics/*
  useEffect(() => {
    if (typeof window === "undefined") {
      setIsUrlHydrated(true);
      return;
    }
    try {
      if (window.location.pathname.startsWith("/analytics")) {
        const sp = new URLSearchParams(window.location.search);
        const qPreset = sp.get("preset");
        const qFrom = sp.get("from");
        const qTo = sp.get("to");
        const qProdView = sp.get("productView");
        const qMachView = sp.get("machineView") as MachineMatrixView | null;
        const qGroupBy = sp.get("groupBy") as MachineGroupByMode | null;

        const validFrom = qFrom && /^\d{4}-\d{2}-\d{2}$/.test(qFrom) ? qFrom : null;
        const validTo = qTo && /^\d{4}-\d{2}-\d{2}$/.test(qTo) ? qTo : null;

        if (validFrom && validTo) {
          const [resolvedFrom, resolvedTo] =
            validFrom <= validTo ? [validFrom, validTo] : [validTo, validFrom];
          setFromDate(resolvedFrom);
          setToDate(resolvedTo);
          setCustomFromInput(resolvedFrom);
          setCustomToInput(resolvedTo);

          if (qPreset === "day" || qPreset === "last7" || qPreset === "custom") {
            setActivePreset(qPreset);
          } else if (resolvedFrom === resolvedTo) {
            setActivePreset("day");
          } else if (
            resolvedFrom === initialPresets.last7.from &&
            resolvedTo === initialPresets.last7.to
          ) {
            setActivePreset("last7");
          } else {
            setActivePreset("custom");
          }
        } else if (qPreset) {
          if (qPreset === "day" || qPreset === "today" || qPreset === "single") {
            setActivePreset("day");
            setFromDate(initialPresets.day.from);
            setToDate(initialPresets.day.to);
            setCustomFromInput(initialPresets.day.from);
            setCustomToInput(initialPresets.day.to);
          } else if (qPreset === "last7") {
            setActivePreset("last7");
            setFromDate(initialPresets.last7.from);
            setToDate(initialPresets.last7.to);
            setCustomFromInput(initialPresets.last7.from);
            setCustomToInput(initialPresets.last7.to);
          } else if (qPreset === "custom") {
            setActivePreset("custom");
          } else {
            setActivePreset("last7");
            setFromDate(initialPresets.last7.from);
            setToDate(initialPresets.last7.to);
            setCustomFromInput(initialPresets.last7.from);
            setCustomToInput(initialPresets.last7.to);
          }
        }
        if (qProdView === "summary" || qProdView === "category") {
          setProductMatrixView("summary");
        } else if (
          qProdView === "machineOp" ||
          qProdView === "line_machine" ||
          qProdView === "lineMachine" ||
          qProdView === "operation"
        ) {
          setProductMatrixView("machineOp");
        }
        if (qMachView && (["oee", "dt"] as const).includes(qMachView)) {
          setMachineMatrixView(qMachView);
        }
        if (
          qGroupBy &&
          (["none", "line", "shift", "line_shift", "item"] as const).includes(
            qGroupBy
          )
        ) {
          setMachineGroupBy(qGroupBy);
        }
        const qGroups = sp.get("groups");
        if (qGroups) {
          const parsedKeys = qGroups
            .split(",")
            .map((v) => v.trim())
            .filter(Boolean);
          if (parsedKeys.length > 0) {
            setSelectedGroupKeys(Array.from(new Set(parsedKeys)));
          }
        }
      }
    } catch {
      // Ignore URL parsing errors
    } finally {
      setIsUrlHydrated(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep analytics URL query parameters synced with replaceState ONLY while on /analytics/*
  useEffect(() => {
    if (!isUrlHydrated || !isAnalyticsRoute || typeof window === "undefined") {
      return;
    }
    if (!window.location.pathname.startsWith("/analytics")) return;
    try {
      const sp = new URLSearchParams(window.location.search);
      sp.set("preset", activePreset);
      if (fromDate) sp.set("from", fromDate);
      if (toDate) sp.set("to", toDate);
      sp.set("productView", productMatrixView);
      sp.set("machineView", machineMatrixView);
      sp.set("groupBy", machineGroupBy);
      if (selectedGroupKeys.length > 0) {
        sp.set("groups", selectedGroupKeys.join(","));
      } else {
        sp.delete("groups");
      }
      const qs = sp.toString();
      const nextUrl = qs
        ? `${window.location.pathname}?${qs}`
        : window.location.pathname;
      const currentFull = `${window.location.pathname}${window.location.search}`;
      if (nextUrl !== currentFull) {
        window.history.replaceState(null, "", nextUrl);
      }
    } catch {
      // ignore
    }
  }, [
    isUrlHydrated,
    isAnalyticsRoute,
    activePreset,
    fromDate,
    toDate,
    productMatrixView,
    machineMatrixView,
    machineGroupBy,
    selectedGroupKeys,
  ]);

  const lastFetchedRangeRef = useRef<string>("");
  const inFlightRangeRef = useRef<string>("");
  const fetchIdRef = useRef<number>(0);
  const isMountedRef = useRef<boolean>(true);
  const lastSeenQcUpdatedAtRef = useRef<string>(
    typeof window !== "undefined"
      ? (() => {
          try {
            return localStorage.getItem("neco_qc_last_updated_at") || "";
          } catch {
            return "";
          }
        })()
      : ""
  );

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      fetchIdRef.current += 1;
      cancelLoadingKey("analytics-fetch");
    };
  }, [cancelLoadingKey]);

  const fetchRange = useCallback(
    async (from: string, to: string) => {
      if (!from || !to) return;
      const rangeKey = `${from}_to_${to}`;
      if (
        lastFetchedRangeRef.current === rangeKey ||
        inFlightRangeRef.current === rangeKey
      ) {
        return;
      }
      lastFetchedRangeRef.current = rangeKey;
      inFlightRangeRef.current = rangeKey;
      const currentFetchId = ++fetchIdRef.current;
      setIsAnalyticsLoading(true);

      try {
        await runWithFeedback(
          async () => {
            try {
              const bundle = await getAnalyticsBundle(from, to);
              if (!isMountedRef.current || currentFetchId !== fetchIdRef.current) {
                return bundle.logs;
              }
              setHistoricalLogs(bundle.logs || []);
              setHistoricalItemProduction(bundle.itemProduction || []);
              setMtdItemProduction(bundle.mtdItemProduction || []);
              setOrderProgressByItemKey(bundle.orderProgressByItemKey || {});
              setHistoricalIncharges(bundle.shiftLineIncharges || []);
              setQcInspections(bundle.qcInspections || []);
              setQcAttributions(bundle.qcAttributions || []);
              return bundle.logs;
            } catch (err) {
              if (currentFetchId === fetchIdRef.current) {
                lastFetchedRangeRef.current = "";
              }
              throw err;
            }
          },
          {
            loadingMessage: "Loading analytics data...",
            errorTitle: "Analytics Fetch Failed",
            taskKey: "analytics-fetch",
          }
        );
      } finally {
        if (inFlightRangeRef.current === rangeKey) {
          inFlightRangeRef.current = "";
        }
        if (isMountedRef.current && currentFetchId === fetchIdRef.current) {
          setHasSettledRange(rangeKey);
          setIsAnalyticsLoading(false);
        }
      }
    },
    [runWithFeedback]
  );

  // Lazy-fetch only when entering /analytics/* or changing range while in /analytics/*
  // Also auto-invalidate cache if QC inspections were updated on /quality or another tab
  useEffect(() => {
    if (!isUrlHydrated || !isAnalyticsRoute) return;
    if (typeof window !== "undefined") {
      try {
        const latestQcTs = localStorage.getItem("neco_qc_last_updated_at") || "";
        if (latestQcTs && latestQcTs !== lastSeenQcUpdatedAtRef.current) {
          lastSeenQcUpdatedAtRef.current = latestQcTs;
          lastFetchedRangeRef.current = "";
        }
      } catch {
        // ignore
      }
    }
    fetchRange(fromDate, toDate);
  }, [isUrlHydrated, isAnalyticsRoute, fetchRange, fromDate, toDate]);

  useEffect(() => {
    if (!isUrlHydrated || !isAnalyticsRoute || typeof window === "undefined") {
      return;
    }
    const checkQcFreshness = () => {
      try {
        const latestQcTs = localStorage.getItem("neco_qc_last_updated_at") || "";
        if (latestQcTs && latestQcTs !== lastSeenQcUpdatedAtRef.current) {
          lastSeenQcUpdatedAtRef.current = latestQcTs;
          lastFetchedRangeRef.current = "";
          fetchRange(fromDate, toDate);
        }
      } catch {
        // ignore
      }
    };
    window.addEventListener("focus", checkQcFreshness);
    window.addEventListener("storage", checkQcFreshness);
    return () => {
      window.removeEventListener("focus", checkQcFreshness);
      window.removeEventListener("storage", checkQcFreshness);
    };
  }, [isUrlHydrated, isAnalyticsRoute, fetchRange, fromDate, toDate]);

  const invalidateCache = useCallback(() => {
    lastFetchedRangeRef.current = "";
    if (isAnalyticsRoute) {
      setIsAnalyticsLoading(true);
    }
  }, [isAnalyticsRoute]);

  useEffect(() => {
    if (saveVersion > 0) {
      lastFetchedRangeRef.current = "";
    }
  }, [saveVersion]);

  const beginLoadingIfRangeChanged = useCallback(
    (nextFrom: string, nextTo: string) => {
      if (!isAnalyticsRoute || !nextFrom || !nextTo) return;
      if (lastFetchedRangeRef.current !== `${nextFrom}_to_${nextTo}`) {
        setIsAnalyticsLoading(true);
      }
    },
    [isAnalyticsRoute]
  );

  const todayIso = initialPresets.day.from;

  const selectDayMode = useCallback(
    (dateIso?: string) => {
      const target =
        dateIso && /^\d{4}-\d{2}-\d{2}$/.test(dateIso) ? dateIso : todayIso;
      beginLoadingIfRangeChanged(target, target);
      setActivePreset("day");
      setFromDate(target);
      setToDate(target);
      setCustomFromInput(target);
      setCustomToInput(target);
    },
    [todayIso, beginLoadingIfRangeChanged]
  );

  const stepAnalyticsDay = useCallback(
    (deltaDays: -1 | 1) => {
      const candidate = activePreset === "day" ? fromDate : toDate;
      const anchor =
        candidate && /^\d{4}-\d{2}-\d{2}$/.test(candidate)
          ? candidate
          : todayIso;
      const nextIso = shiftIsoDateLocal(anchor, deltaDays);
      selectDayMode(nextIso);
    },
    [activePreset, fromDate, toDate, todayIso, selectDayMode]
  );

  const selectLast7Mode = useCallback(() => {
    const { from, to } = initialPresets.last7;
    beginLoadingIfRangeChanged(from, to);
    setActivePreset("last7");
    setFromDate(from);
    setToDate(to);
    setCustomFromInput(from);
    setCustomToInput(to);
  }, [initialPresets.last7, beginLoadingIfRangeChanged]);

  const applyCustomRange = useCallback(
    (rawFrom: string, rawTo: string) => {
      const fallback = fromDate || todayIso;
      const candidateFrom = /^\d{4}-\d{2}-\d{2}$/.test(rawFrom) ? rawFrom : fallback;
      const candidateTo = /^\d{4}-\d{2}-\d{2}$/.test(rawTo)
        ? rawTo
        : toDate || candidateFrom;
      const [nextFrom, nextTo] =
        candidateFrom <= candidateTo
          ? [candidateFrom, candidateTo]
          : [candidateTo, candidateFrom];

      setActivePreset("custom");
      setCustomFromInput(nextFrom);
      setCustomToInput(nextTo);
      beginLoadingIfRangeChanged(nextFrom, nextTo);

      if (nextFrom === fromDate && nextTo === toDate) {
        lastFetchedRangeRef.current = "";
        setIsAnalyticsLoading(true);
        fetchRange(nextFrom, nextTo);
      } else {
        setFromDate(nextFrom);
        setToDate(nextTo);
      }
    },
    [fromDate, toDate, todayIso, beginLoadingIfRangeChanged, fetchRange]
  );

  const handleDateRangeChange = useCallback(
    (from: string, to: string, preset?: string) => {
      if (preset === "day" || preset === "today" || preset === "single") {
        const target =
          from && /^\d{4}-\d{2}-\d{2}$/.test(from) ? from : todayIso;
        selectDayMode(target);
        return;
      }
      if (preset === "last7") {
        selectLast7Mode();
        return;
      }
      if (from && to) {
        applyCustomRange(from, to);
      } else {
        selectLast7Mode();
      }
    },
    [todayIso, selectDayMode, selectLast7Mode, applyCustomRange]
  );

  const handleSelectSingleDateMode = useCallback(() => {
    selectDayMode(todayIso);
  }, [selectDayMode, todayIso]);

  const handleSingleDateValueChange = useCallback(
    (nextDate: string) => {
      selectDayMode(nextDate);
    },
    [selectDayMode]
  );

  const handleSelectCustomRangeMode = useCallback(() => {
    const fallback = fromDate || toDate || todayIso;
    const nextFrom = fromDate || fallback;
    const nextTo = toDate || fallback;
    setCustomFromInput(nextFrom);
    setCustomToInput(nextTo);
    setActivePreset("custom");
  }, [fromDate, toDate, todayIso]);

  const handleApplyCustomDates = useCallback(() => {
    applyCustomRange(customFromInput, customToInput);
  }, [applyCustomRange, customFromInput, customToInput]);

  const applyFilters = useCallback((next: AnalyticsFilterSelection) => {
    setSelectedLines(next.lines);
    setSelectedShifts(next.shifts);
    setSelectedItemKeys(next.itemKeys);
    setSelectedMachineIds(next.machineIds);
    setSelectedGroupKeys(next.groupKeys);
  }, []);

  const clearAllFilters = useCallback(() => {
    setSelectedLines([]);
    setSelectedShifts([]);
    setSelectedItemKeys([]);
    setSelectedMachineIds([]);
    setSelectedGroupKeys([]);
  }, []);

  const removeFilterChip = useCallback(
    (type: "line" | "shift" | "item" | "machine" | "group", value: string) => {
      if (type === "line") {
        setSelectedLines((prev) => prev.filter((v) => v !== value));
      } else if (type === "shift") {
        setSelectedShifts((prev) => prev.filter((v) => v !== value));
      } else if (type === "item") {
        setSelectedItemKeys((prev) => prev.filter((v) => v !== value));
      } else if (type === "machine") {
        setSelectedMachineIds((prev) => prev.filter((v) => v !== value));
      } else if (type === "group") {
        setSelectedGroupKeys((prev) => prev.filter((v) => v !== value));
      }
    },
    []
  );

  const activeFilterCount =
    selectedLines.length +
    selectedShifts.length +
    selectedItemKeys.length +
    selectedMachineIds.length +
    selectedGroupKeys.length;

  const handleResetFilters = clearAllFilters;

  const mergedLogs = useMemo(() => {
    const map = new Map<string, MachineShiftRow>();
    historicalLogs.forEach((log) => {
      const key =
        log.id ||
        `${log.date}_${log.shift}_${log.line}_${log.machineId}_${log.runNo || 1}`;
      map.set(key, log);
    });
    rows.forEach((row) => {
      const key =
        row.id ||
        `${row.date}_${row.shift}_${row.line}_${row.machineId}_${row.runNo || 1}`;
      map.set(key, row);
    });
    return Array.from(map.values());
  }, [historicalLogs, rows]);

  const inchargeLookupMap = useMemo(
    () => buildShiftLineInchargeLookup(historicalIncharges),
    [historicalIncharges]
  );

  const enrichedAllRows = useMemo(
    () => enrichShiftLogs(mergedLogs, inchargeLookupMap, qcAttributions, qcInspections),
    [mergedLogs, inchargeLookupMap, qcAttributions, qcInspections]
  );

  const expectedRangeKey =
    isAnalyticsRoute && isUrlHydrated && fromDate && toDate
      ? `${fromDate}_to_${toDate}`
      : "";
  const effectiveIsAnalyticsLoading =
    isAnalyticsLoading ||
    (Boolean(expectedRangeKey) && hasSettledRange !== expectedRangeKey);

  useEffect(() => {
    setSourceLoading("analytics", effectiveIsAnalyticsLoading);
    return () => setSourceLoading("analytics", false);
  }, [effectiveIsAnalyticsLoading, setSourceLoading]);

  const value: AnalyticsStateContextValue = {
    initialPresets,
    todayIso,
    activePreset,
    setActivePreset,
    fromDate,
    setFromDate,
    toDate,
    setToDate,
    customFromInput,
    setCustomFromInput,
    customToInput,
    setCustomToInput,
    historicalLogs,
    historicalItemProduction,
    mtdItemProduction,
    orderProgressByItemKey,
    historicalIncharges,
    qcInspections,
    qcAttributions,
    mergedLogs,
    inchargeLookupMap,
    enrichedAllRows,
    isAnalyticsLoading: effectiveIsAnalyticsLoading,
    fetchRange,
    invalidateCache,
    selectDayMode,
    stepAnalyticsDay,
    selectLast7Mode,
    applyCustomRange,
    handleDateRangeChange,
    handleSelectSingleDateMode,
    handleSingleDateValueChange,
    handleSelectCustomRangeMode,
    handleApplyCustomDates,
    selectedLines,
    selectedShifts,
    selectedItemKeys,
    selectedMachineIds,
    selectedGroupKeys,
    activeFilterCount,
    applyFilters,
    clearAllFilters,
    removeFilterChip,
    handleResetFilters,
    productGroupByItemGroup,
    setProductGroupByItemGroup,
    periodGranularity,
    setPeriodGranularity,
    productMatrixView,
    setProductMatrixView,
    machineMatrixView,
    setMachineMatrixView,
    machineSortKey,
    setMachineSortKey,
    machineSortOrder,
    setMachineSortOrder,
    machineGroupBy,
    setMachineGroupBy,
    expandedProducts,
    setExpandedProducts,
    expandedTrendDates,
    setExpandedTrendDates,
    expandedShiftKeys,
    setExpandedShiftKeys,
  };

  return (
    <AnalyticsStateContext.Provider value={value}>
      {children}
    </AnalyticsStateContext.Provider>
  );
}

export function useAnalyticsState(): AnalyticsStateContextValue {
  const ctx = useContext(AnalyticsStateContext);
  if (!ctx) {
    throw new Error(
      "useAnalyticsState must be used inside <AnalyticsStateProvider>"
    );
  }
  return ctx;
}
