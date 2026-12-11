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

export type AnalyticsPresetKey =
  | "today"
  | "yesterday"
  | "thisWeek"
  | "lastWeek"
  | "thisMonth"
  | "single"
  | "custom";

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

export type ProductMatrixView = "category" | "line_machine" | "operation";
export type MachineMatrixView = "oee" | "dt";
export type PeriodGranularity = "day" | "week";

function getLocalDateString(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function computeAnalyticsPresetDates(refDate?: string): Record<
  "today" | "yesterday" | "thisWeek" | "lastWeek" | "thisMonth",
  { from: string; to: string }
> {
  const now = refDate ? new Date(refDate + "T00:00:00") : new Date();
  const todayStr = getLocalDateString(now);

  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayStr = getLocalDateString(yesterday);

  // This Week (Monday to today)
  const dayOfWeek = (now.getDay() + 6) % 7; // Monday = 0
  const thisWeekMon = new Date(now);
  thisWeekMon.setDate(now.getDate() - dayOfWeek);
  const thisWeekStr = getLocalDateString(thisWeekMon);

  // Last Week (Monday to Sunday of last week)
  const lastWeekMon = new Date(thisWeekMon);
  lastWeekMon.setDate(thisWeekMon.getDate() - 7);
  const lastWeekSun = new Date(thisWeekMon);
  lastWeekSun.setDate(thisWeekMon.getDate() - 1);

  // This Month (1st of month to today)
  const thisMonth1st = new Date(now.getFullYear(), now.getMonth(), 1);
  const thisMonthStr = getLocalDateString(thisMonth1st);

  return {
    today: { from: todayStr, to: todayStr },
    yesterday: { from: yesterdayStr, to: yesterdayStr },
    thisWeek: { from: thisWeekStr, to: todayStr },
    lastWeek: {
      from: getLocalDateString(lastWeekMon),
      to: getLocalDateString(lastWeekSun),
    },
    thisMonth: { from: thisMonthStr, to: todayStr },
  };
}

export interface AnalyticsStateContextValue {
  initialPresets: Record<
    "today" | "yesterday" | "thisWeek" | "lastWeek" | "thisMonth",
    { from: string; to: string }
  >;
  activePreset: AnalyticsPresetKey;
  setActivePreset: React.Dispatch<React.SetStateAction<AnalyticsPresetKey>>;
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
  historicalIncharges: ShiftLineInchargeRecord[];
  qcInspections: QcBatchInspection[];
  qcAttributions: QcDefectAttribution[];
  mergedLogs: MachineShiftRow[];
  inchargeLookupMap: Map<string, string>;
  enrichedAllRows: EnrichedAnalyticsRow[];
  isAnalyticsLoading: boolean;
  fetchRange: (from: string, to: string) => Promise<void>;
  invalidateCache: () => void;
  handleDateRangeChange: (from: string, to: string, preset?: string) => void;
  handleSelectPreset: (
    key: "today" | "yesterday" | "thisWeek" | "lastWeek" | "thisMonth"
  ) => void;
  handleSelectSingleDateMode: () => void;
  handleSingleDateValueChange: (nextDate: string) => void;
  handleSelectCustomRangeMode: () => void;
  handleApplyCustomDates: () => void;
  filterProduct: string;
  setFilterProduct: React.Dispatch<React.SetStateAction<string>>;
  filterLine: string;
  setFilterLine: React.Dispatch<React.SetStateAction<string>>;
  filterShift: string;
  setFilterShift: React.Dispatch<React.SetStateAction<string>>;
  filterMachine: string;
  setFilterMachine: React.Dispatch<React.SetStateAction<string>>;
  filterOperator: string;
  setFilterOperator: React.Dispatch<React.SetStateAction<string>>;
  filterIncharge: string;
  setFilterIncharge: React.Dispatch<React.SetStateAction<string>>;
  includeTempMachines: boolean;
  setIncludeTempMachines: React.Dispatch<React.SetStateAction<boolean>>;
  tempOnly: boolean;
  setTempOnly: React.Dispatch<React.SetStateAction<boolean>>;
  splitRunsOnly: boolean;
  setSplitRunsOnly: React.Dispatch<React.SetStateAction<boolean>>;
  otOnly: boolean;
  setOtOnly: React.Dispatch<React.SetStateAction<boolean>>;
  handleResetFilters: () => void;
  periodGranularity: PeriodGranularity;
  setPeriodGranularity: React.Dispatch<React.SetStateAction<PeriodGranularity>>;
  productSearch: string;
  setProductSearch: React.Dispatch<React.SetStateAction<string>>;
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
    pathname?.startsWith("/analytics") && !pathname?.startsWith("/analytics/run-sheet")
  );
  const { runWithFeedback, cancelLoadingKey, setSourceLoading } = useFeedback();

  const initialPresets = useMemo(
    () => computeAnalyticsPresetDates(selectedDate),
    [selectedDate]
  );

  const [activePreset, setActivePreset] =
    useState<AnalyticsPresetKey>("thisWeek");
  const [fromDate, setFromDate] = useState<string>(initialPresets.thisWeek.from);
  const [toDate, setToDate] = useState<string>(initialPresets.thisWeek.to);
  const [customFromInput, setCustomFromInput] = useState<string>(
    initialPresets.thisWeek.from
  );
  const [customToInput, setCustomToInput] = useState<string>(
    initialPresets.thisWeek.to
  );
  const [isUrlHydrated, setIsUrlHydrated] = useState<boolean>(false);

  const [historicalLogs, setHistoricalLogs] = useState<MachineShiftRow[]>([]);
  const [historicalItemProduction, setHistoricalItemProduction] = useState<
    ShiftItemProductionRow[]
  >([]);
  const [historicalIncharges, setHistoricalIncharges] = useState<
    ShiftLineInchargeRecord[]
  >([]);
  const [qcInspections, setQcInspections] = useState<QcBatchInspection[]>([]);
  const [qcAttributions, setQcAttributions] = useState<QcDefectAttribution[]>([]);
  const [isAnalyticsLoading, setIsAnalyticsLoading] = useState<boolean>(
    isAnalyticsRoute
  );
  const [hasSettledRange, setHasSettledRange] = useState<string>("");

  // Facets & sub-view state preserved across route switches
  const [filterProduct, setFilterProduct] = useState<string>("all");
  const [filterLine, setFilterLine] = useState<string>("all");
  const [filterShift, setFilterShift] = useState<string>("all");
  const [filterMachine, setFilterMachine] = useState<string>("all");
  const [filterOperator, setFilterOperator] = useState<string>("all");
  const [filterIncharge, setFilterIncharge] = useState<string>("all");
  const [includeTempMachines, setIncludeTempMachines] = useState<boolean>(true);
  const [tempOnly, setTempOnly] = useState<boolean>(false);
  const [splitRunsOnly, setSplitRunsOnly] = useState<boolean>(false);
  const [otOnly, setOtOnly] = useState<boolean>(false);

  const [periodGranularity, setPeriodGranularity] =
    useState<PeriodGranularity>("day");
  const [productSearch, setProductSearch] = useState<string>("");
  const [productMatrixView, setProductMatrixView] =
    useState<ProductMatrixView>("category");
  const [machineMatrixView, setMachineMatrixView] =
    useState<MachineMatrixView>("oee");
  const [machineSortKey, setMachineSortKey] = useState<MachineSortKey>("oee");
  const [machineSortOrder, setMachineSortOrder] = useState<"asc" | "desc">(
    "desc"
  );
  const [machineGroupBy, setMachineGroupBy] =
    useState<MachineGroupByMode>("none");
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
        const qPreset = sp.get("preset") as AnalyticsPresetKey | null;
        const qFrom = sp.get("from");
        const qTo = sp.get("to");
        const qProdView = sp.get("productView") as ProductMatrixView | null;
        const qMachView = sp.get("machineView") as MachineMatrixView | null;
        const qGroupBy = sp.get("groupBy") as MachineGroupByMode | null;

        if (
          qPreset &&
          (
            [
              "today",
              "yesterday",
              "thisWeek",
              "lastWeek",
              "thisMonth",
              "single",
              "custom",
            ] as const
          ).includes(qPreset)
        ) {
          setActivePreset(qPreset);
          if (
            (!qFrom || !qTo) &&
            (qPreset === "today" ||
              qPreset === "yesterday" ||
              qPreset === "thisWeek" ||
              qPreset === "lastWeek" ||
              qPreset === "thisMonth")
          ) {
            setFromDate(initialPresets[qPreset].from);
            setToDate(initialPresets[qPreset].to);
            setCustomFromInput(initialPresets[qPreset].from);
            setCustomToInput(initialPresets[qPreset].to);
          }
        }
        if (qFrom && /^\d{4}-\d{2}-\d{2}$/.test(qFrom)) {
          setFromDate(qFrom);
          setCustomFromInput(qFrom);
        }
        if (qTo && /^\d{4}-\d{2}-\d{2}$/.test(qTo)) {
          setToDate(qTo);
          setCustomToInput(qTo);
        }
        if (
          qProdView &&
          (["category", "line_machine", "operation"] as const).includes(
            qProdView
          )
        ) {
          setProductMatrixView(qProdView);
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

  const handleDateRangeChange = useCallback(
    (from: string, to: string, preset?: string) => {
      const presetKey =
        preset &&
        (
          [
            "today",
            "yesterday",
            "thisWeek",
            "lastWeek",
            "thisMonth",
            "single",
            "custom",
          ] as const
        ).includes(preset as AnalyticsPresetKey)
          ? (preset as AnalyticsPresetKey)
          : "custom";

      let resolvedFrom = from;
      let resolvedTo = to;
      if (
        (!resolvedFrom || !resolvedTo) &&
        (presetKey === "today" ||
          presetKey === "yesterday" ||
          presetKey === "thisWeek" ||
          presetKey === "lastWeek" ||
          presetKey === "thisMonth")
      ) {
        resolvedFrom = initialPresets[presetKey].from;
        resolvedTo = initialPresets[presetKey].to;
      }
      if (!resolvedFrom || !resolvedTo) return;

      beginLoadingIfRangeChanged(resolvedFrom, resolvedTo);
      setFromDate(resolvedFrom);
      setToDate(resolvedTo);
      setCustomFromInput(resolvedFrom);
      setCustomToInput(resolvedTo);
      setActivePreset(presetKey);
    },
    [initialPresets, beginLoadingIfRangeChanged]
  );

  const handleSelectPreset = useCallback(
    (key: "today" | "yesterday" | "thisWeek" | "lastWeek" | "thisMonth") => {
      const dates = initialPresets[key];
      beginLoadingIfRangeChanged(dates.from, dates.to);
      setActivePreset(key);
      setFromDate(dates.from);
      setToDate(dates.to);
      setCustomFromInput(dates.from);
      setCustomToInput(dates.to);
    },
    [initialPresets, beginLoadingIfRangeChanged]
  );

  const handleSelectSingleDateMode = useCallback(() => {
    const targetDate = toDate || fromDate || initialPresets.today.from;
    beginLoadingIfRangeChanged(targetDate, targetDate);
    setActivePreset("single");
    setFromDate(targetDate);
    setToDate(targetDate);
    setCustomFromInput(targetDate);
    setCustomToInput(targetDate);
  }, [toDate, fromDate, initialPresets, beginLoadingIfRangeChanged]);

  const handleSingleDateValueChange = useCallback(
    (nextDate: string) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(nextDate)) return;
      beginLoadingIfRangeChanged(nextDate, nextDate);
      setActivePreset("single");
      setFromDate(nextDate);
      setToDate(nextDate);
      setCustomFromInput(nextDate);
      setCustomToInput(nextDate);
    },
    [beginLoadingIfRangeChanged]
  );

  const handleSelectCustomRangeMode = useCallback(() => {
    const fallback = fromDate || toDate || initialPresets.today.from;
    const nextFrom = fromDate || fallback;
    const nextTo = toDate || fallback;
    setCustomFromInput(nextFrom);
    setCustomToInput(nextTo);
    setActivePreset("custom");
  }, [fromDate, toDate, initialPresets]);

  const handleApplyCustomDates = useCallback(() => {
    const nextFrom = customFromInput || fromDate || initialPresets.today.from;
    const nextTo = customToInput || toDate || nextFrom;
    setActivePreset("custom");
    beginLoadingIfRangeChanged(nextFrom, nextTo);
    if (nextFrom === fromDate && nextTo === toDate) {
      lastFetchedRangeRef.current = "";
      setIsAnalyticsLoading(true);
      fetchRange(nextFrom, nextTo);
    } else {
      setFromDate(nextFrom);
      setToDate(nextTo);
    }
  }, [
    customFromInput,
    customToInput,
    fromDate,
    toDate,
    initialPresets,
    fetchRange,
    beginLoadingIfRangeChanged,
  ]);

  const handleResetFilters = useCallback(() => {
    setFilterProduct("all");
    setFilterLine("all");
    setFilterShift("all");
    setFilterMachine("all");
    setFilterOperator("all");
    setFilterIncharge("all");
    setIncludeTempMachines(true);
    setTempOnly(false);
    setSplitRunsOnly(false);
    setOtOnly(false);
  }, []);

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
    historicalIncharges,
    qcInspections,
    qcAttributions,
    mergedLogs,
    inchargeLookupMap,
    enrichedAllRows,
    isAnalyticsLoading: effectiveIsAnalyticsLoading,
    fetchRange,
    invalidateCache,
    handleDateRangeChange,
    handleSelectPreset,
    handleSelectSingleDateMode,
    handleSingleDateValueChange,
    handleSelectCustomRangeMode,
    handleApplyCustomDates,
    filterProduct,
    setFilterProduct,
    filterLine,
    setFilterLine,
    filterShift,
    setFilterShift,
    filterMachine,
    setFilterMachine,
    filterOperator,
    setFilterOperator,
    filterIncharge,
    setFilterIncharge,
    includeTempMachines,
    setIncludeTempMachines,
    tempOnly,
    setTempOnly,
    splitRunsOnly,
    setSplitRunsOnly,
    otOnly,
    setOtOnly,
    handleResetFilters,
    periodGranularity,
    setPeriodGranularity,
    productSearch,
    setProductSearch,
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
