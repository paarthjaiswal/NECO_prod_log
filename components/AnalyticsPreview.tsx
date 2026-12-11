"use client";
import React, { useState, useEffect, useMemo, useCallback } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Clock,
  FileSpreadsheet,
  Calendar,
  Layers,
  Package,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Cpu,
  History,
  FileText,
  RotateCcw,
  SlidersHorizontal,
  X,
} from "lucide-react";
import {
  MachineShiftRow,
  MasterDataState,
  ShiftType,
  OpenMachineParams,
} from "@/types";
import { buildCanonicalItemKey } from "@/services/storageService";
import {
  buildCanonicalItemLookup,
  normalizeItemText,
  resolveCanonicalItem,
} from "@/lib/itemKey";
import { formatDisplayDate, formatDisplayDateRange, formatDisplayDateWithWeekday } from "@/lib/dateFormat";
import { DatePickerInput } from "@/components/DatePickerInput";
import { Spinner, triggerRouteProgressStart } from "@/components/LoadingIndicators";
import {
  AnalyticsFilterModal,
  AnalyticsFilterOptionItem,
  AnalyticsFilterOptionMachine,
} from "@/components/AnalyticsFilterModal";
import { ExecutiveKpiStrip } from "@/components/ExecutiveKpiStrip";
import { useFeedback } from "@/context/FeedbackContext";
import {
  calculateOeeMetrics,
  buildProductLineMachineMatrix,
  groupByLine,
  groupByShift,
  groupByPeriod,
  groupByMachine,
  buildGroupedMachineMatrix,
  sumBreakdownCategories,
  calculateMachineProductivity,
  MachineProductivityMetrics,
  EnrichedAnalyticsRow,
  OeeMetrics,
  ProductMatrixItem,
  MachineRollupItem,
} from "@/services/analyticsEngine";
import { buildShiftLineInchargeKey } from "@/services/analyticsEngine";
import { ShiftSheetPreviewModal } from "./ShiftSheetPreviewModal";
import { ShiftSheetReadOnlyContent } from "./ShiftSheetReadOnlyContent";
import {
  AnalyticsTabKey,
  ROUTES,
  withAnalyticsParams,
} from "@/lib/routes";
import {
  useAnalyticsState,
} from "./AnalyticsStateContext";
import {
  TOTAL_DOWNTIME_THEME,
} from "@/services/downtimePalette";
import {
  DT_CATEGORY_COLORS,
  DtCategoryKey,
  OEE_METRIC_COLORS,
  getDtCategoryColor,
} from "@/lib/metricColors";

interface AnalyticsPreviewProps {
  rows?: MachineShiftRow[];
  selectedDate?: string;
  selectedShift?: ShiftType;
  selectedLine?: string;
  masterData?: MasterDataState;
  activeTab?: AnalyticsTabKey;
  onOpenMachine?: (params: OpenMachineParams) => void;
  onOpenShiftSheet?: (date: string, shift: string, line?: string) => void;
}

type TabType = "product" | "line" | "shift" | "period" | "machine" | "daily_sheet";

const MACHINE_DT_CATEGORIES: ReadonlyArray<{
  key: DtCategoryKey;
  label: string;
}> = [
  { key: "bdNoDisc", label: DT_CATEGORY_COLORS.bdNoDisc.shortLabel },
  { key: "bdChange", label: DT_CATEGORY_COLORS.bdChange.shortLabel },
  { key: "bdToolFixing", label: DT_CATEGORY_COLORS.bdToolFixing.shortLabel },
  { key: "bdPower", label: DT_CATEGORY_COLORS.bdPower.shortLabel },
  { key: "bdOperator", label: DT_CATEGORY_COLORS.bdOperator.shortLabel },
  { key: "bdMachine", label: DT_CATEGORY_COLORS.bdMachine.shortLabel },
  { key: "bdFixProg", label: DT_CATEGORY_COLORS.bdFixProg.shortLabel },
  { key: "bdRework", label: DT_CATEGORY_COLORS.bdRework.shortLabel },
  { key: "bdMisc", label: DT_CATEGORY_COLORS.bdMisc.shortLabel },
];

function formatDtMinutes(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return "0";
  const rounded = Number(val.toFixed(2));
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

function getBdPctBadgeClass(bdPct: number): string {
  if (bdPct > 30) return "bg-rose-50 text-rose-700 border-rose-200";
  if (bdPct >= 15) return "bg-amber-50 text-amber-700 border-amber-200";
  return "bg-emerald-50 text-emerald-700 border-emerald-200";
}

function getProductivityBadgeClass(): string {
  return OEE_METRIC_COLORS.productivity.badgeClass;
}

function buildProductivityTooltip(
  actualOutput: number,
  prod?: Pick<
    MachineProductivityMetrics,
    "effectiveTargetPcs" | "netAvailableMinutes" | "excludedDtMinutes" | "productiveMinutes"
  >
): string {
  if (!prod) {
    return "Productivity % = (Actual × CT) / Available Time";
  }
  return `Prod Mins: ${prod.productiveMinutes}m / Available Time: ${prod.netAvailableMinutes}m · Actual: ${actualOutput.toLocaleString()} pcs / Target: ${prod.effectiveTargetPcs.toLocaleString()} pcs`;
}

function renderProdBadge(pct: number | null, boldClass = "font-bold") {
  if (pct === null) {
    return <span className="text-slate-300 font-normal">–</span>;
  }
  return (
    <span
      className={`px-1.5 py-0.5 rounded text-[11px] ${boldClass} border ${getProductivityBadgeClass()}`}
    >
      {pct}%
    </span>
  );
}

function formatDateWithWeekday(dateStr: string): string {
    if (!dateStr) return "—";
    return formatDisplayDateWithWeekday(dateStr);
}

function getShortShiftLabel(shift: string): string {
  const s = (shift || "").trim();
  if (/^shift\s*a\b/i.test(s)) return "Shift A";
  if (/^shift\s*b\b/i.test(s)) return "Shift B";
  if (/^shift\s*c\b/i.test(s)) return "Shift C";
  const parenIdx = s.indexOf("(");
  return parenIdx > 0 ? s.slice(0, parenIdx).trim() : s;
}

function compareShiftsCanonicallyLocal(a: string, b: string): number {
  const rank = (sh: string) => {
    const s = (sh || "").trim().toLowerCase();
    if (/^shift\s*a\b/.test(s)) return 1;
    if (/^shift\s*b\b/.test(s)) return 2;
    if (/^shift\s*c\b/.test(s)) return 3;
    return 4;
  };
  const rA = rank(a);
  const rB = rank(b);
  if (rA !== rB) return rA - rB;
  return a.localeCompare(b);
}

export const AnalyticsPreview: React.FC<AnalyticsPreviewProps> = ({
  masterData,
  activeTab: activeTabProp = "product",
  onOpenShiftSheet,
}) => {
  const router = useRouter();
  const { notifySuccess, notifyError } = useFeedback();
  const [isFilterModalOpen, setIsFilterModalOpen] = useState<boolean>(false);
  const [isCustomRangeOpen, setIsCustomRangeOpen] = useState<boolean>(false);
  const [isExportingFiltered, setIsExportingFiltered] = useState<boolean>(false);
  const [isExportingTab, setIsExportingTab] = useState<boolean>(false);
  const [exportingItemKey, setExportingItemKey] = useState<string | null>(null);
  const {
    todayIso,
    activePreset,
    fromDate,
    toDate,
    customFromInput,
    setCustomFromInput,
    customToInput,
    setCustomToInput,
    historicalItemProduction,
    mtdItemProduction,
    historicalIncharges,
    qcInspections,
    qcAttributions,
    inchargeLookupMap,
    enrichedAllRows,
    selectDayMode,
    selectLast7Mode,
    applyCustomRange,
    selectedLines,
    selectedShifts,
    selectedItemKeys,
    selectedMachineIds,
    activeFilterCount,
    applyFilters,
    clearAllFilters,
    removeFilterChip,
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
  } = useAnalyticsState();

  const canonicalItemLookup = useMemo(
    () =>
      buildCanonicalItemLookup(masterData?.items, [
        ...historicalItemProduction,
        ...mtdItemProduction,
      ]),
    [masterData?.items, historicalItemProduction, mtdItemProduction]
  );

  const resolveRowCanonical = useCallback(
    (input: {
      itemId?: string | null;
      itemKey?: string | null;
      itemCode?: string | null;
      itemName?: string | null;
    }) => resolveCanonicalItem(input, canonicalItemLookup),
    [canonicalItemLookup]
  );

  const resolveRowItemKey = useCallback(
    (
      itemName?: string | null,
      itemCode?: string | null,
      itemId?: string | null,
      explicitKey?: string | null
    ) => {
      const resolved = resolveRowCanonical({
        itemId,
        itemKey: explicitKey,
        itemCode,
        itemName,
      });
      return resolved ? resolved.canonicalKey : "";
    },
    [resolveRowCanonical]
  );

  const activeTab: TabType =
    activeTabProp === "daily-sheet" ? "daily_sheet" : activeTabProp;

  const handleSelectAnalyticsMachine = useCallback(
    (machineId: string | null) => {
      if (machineId) {
        const targetUrl = withAnalyticsParams(
          ROUTES.ANALYTICS_MACHINE_DETAIL(machineId),
          {
            preset: activePreset,
            from: fromDate,
            to: toDate,
            productView: productMatrixView,
            machineView: machineMatrixView,
            groupBy: machineGroupBy,
          }
        );
        triggerRouteProgressStart(targetUrl);
        router.push(targetUrl);
      } else {
        const targetUrl = withAnalyticsParams(ROUTES.ANALYTICS_TAB("machine"), {
          preset: activePreset,
          from: fromDate,
          to: toDate,
          productView: productMatrixView,
          machineView: machineMatrixView,
          groupBy: machineGroupBy,
        });
        triggerRouteProgressStart(targetUrl);
        router.push(targetUrl);
      }
    },
    [
      router,
      activePreset,
      fromDate,
      toDate,
      productMatrixView,
      machineMatrixView,
      machineGroupBy,
    ]
  );

  // Available options for the multi-select Filter Modal
  const availableFilterOptions = useMemo(() => {
    const lineSet = new Set<string>();
    const shiftSet = new Set<string>(["Shift A", "Shift B", "Shift C"]);
    const itemMap = new Map<string, AnalyticsFilterOptionItem>();
    const machMap = new Map<string, AnalyticsFilterOptionMachine>();

    if (masterData?.lines) {
      for (const l of masterData.lines) {
        if (l.name?.trim()) lineSet.add(l.name.trim());
      }
    }
    if (masterData?.machines) {
      for (const m of masterData.machines) {
        const id = (m.id || "").trim();
        if (!id) continue;
        machMap.set(id, {
          id,
          name: (m.name || m.code || id).trim(),
          line: (m.line || "Other").trim(),
          isTemp: Boolean(m.id?.startsWith("temp_")),
        });
        if (m.line?.trim()) lineSet.add(m.line.trim());
      }
    }
    if (masterData?.items) {
      for (const it of masterData.items) {
        const resolved = resolveRowCanonical({
          itemId: it.id,
          itemCode: it.itemCode,
          itemName: it.itemName,
        });
        if (!resolved) continue;
        if (!itemMap.has(resolved.canonicalKey)) {
          itemMap.set(resolved.canonicalKey, {
            itemKey: resolved.canonicalKey,
            itemName: resolved.displayName,
            itemCode: resolved.displayCode || undefined,
            hasData: false,
            runsCount: 0,
          });
        }
      }
    }

    for (const r of enrichedAllRows) {
      if (r.line?.trim()) lineSet.add(r.line.trim());
      if (r.shift?.trim()) shiftSet.add(r.shift.trim());

      const mId = (r.machineId || r.machineName || "").trim();
      if (mId && !machMap.has(mId)) {
        machMap.set(mId, {
          id: mId,
          name: (r.machineName || mId).trim(),
          line: (r.line || "Other").trim(),
          isTemp: Boolean(r.isTempMachine),
        });
      }

      const resolved = resolveRowCanonical({
        itemId: r.itemId,
        itemName: r.itemName,
      });
      if (resolved) {
        const existing = itemMap.get(resolved.canonicalKey);
        if (existing) {
          existing.hasData = true;
          existing.runsCount = (existing.runsCount || 0) + 1;
          if (!existing.itemCode && resolved.displayCode) {
            existing.itemCode = resolved.displayCode;
          }
        } else {
          itemMap.set(resolved.canonicalKey, {
            itemKey: resolved.canonicalKey,
            itemName: resolved.displayName,
            itemCode: resolved.displayCode || undefined,
            hasData: true,
            runsCount: 1,
          });
        }
      }
    }

    for (const itemProd of historicalItemProduction) {
      if (itemProd.line?.trim()) lineSet.add(itemProd.line.trim());
      if (itemProd.shift?.trim()) shiftSet.add(itemProd.shift.trim());

      const resolved = resolveRowCanonical({
        itemId: itemProd.itemId,
        itemKey: itemProd.itemKey,
        itemCode: itemProd.itemCode,
        itemName: itemProd.itemName,
      });
      if (resolved) {
        const existing = itemMap.get(resolved.canonicalKey);
        if (existing) {
          existing.hasData = true;
          if (!existing.itemCode && resolved.displayCode) {
            existing.itemCode = resolved.displayCode;
          }
        } else {
          itemMap.set(resolved.canonicalKey, {
            itemKey: resolved.canonicalKey,
            itemName: resolved.displayName,
            itemCode: resolved.displayCode || undefined,
            hasData: true,
            runsCount: 0,
          });
        }
      }
    }

    const items = Array.from(itemMap.values()).sort((a, b) => {
      if (Boolean(a.hasData) !== Boolean(b.hasData)) return a.hasData ? -1 : 1;
      return a.itemName.localeCompare(b.itemName);
    });

    const lines = Array.from(lineSet).sort((a, b) => a.localeCompare(b));
    const shifts = Array.from(shiftSet).sort(compareShiftsCanonicallyLocal);
    const machines = Array.from(machMap.values()).sort((a, b) => {
      const lCmp = a.line.localeCompare(b.line);
      if (lCmp !== 0) return lCmp;
      return a.name.localeCompare(b.name);
    });

    return { lines, shifts, items, machines };
  }, [enrichedAllRows, historicalItemProduction, masterData, resolveRowCanonical]);

  const itemLabelByKey = useMemo(() => {
    const map = new Map<string, string>();
    for (const it of availableFilterOptions.items) {
      map.set(it.itemKey, it.itemName);
    }
    return map;
  }, [availableFilterOptions.items]);

  const machineLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of availableFilterOptions.machines) {
      map.set(m.id, m.name);
    }
    return map;
  }, [availableFilterOptions.machines]);

  const activeFilterSets = useMemo(
    () => ({
      lines: new Set(selectedLines.map((l) => l.trim().toLowerCase())),
      shifts: new Set(selectedShifts.map((s) => s.trim().toLowerCase())),
      itemKeys: new Set(selectedItemKeys.map((k) => normalizeItemText(k))),
      machineIds: new Set(selectedMachineIds.map((m) => m.trim())),
    }),
    [selectedLines, selectedShifts, selectedItemKeys, selectedMachineIds]
  );

  // Filtered rows for analytics calculations (instant 0ms client-side multi-select)
  const filteredRows: EnrichedAnalyticsRow[] = useMemo(() => {
    const { lines, shifts, itemKeys, machineIds } = activeFilterSets;
    return enrichedAllRows.filter((r) => {
      if (lines.size > 0 && !lines.has((r.line || "").trim().toLowerCase())) {
        return false;
      }
      if (shifts.size > 0 && !shifts.has((r.shift || "").trim().toLowerCase())) {
        return false;
      }
      if (itemKeys.size > 0) {
        const rKey = resolveRowItemKey(r.itemName, undefined, r.itemId);
        if (!itemKeys.has(rKey)) return false;
      }
      if (machineIds.size > 0) {
        const mKey = (r.machineId || r.machineName || "").trim();
        if (!machineIds.has(mKey)) return false;
      }
      return true;
    });
  }, [enrichedAllRows, activeFilterSets, resolveRowItemKey]);

  const machineFilteredItemKeys = useMemo(() => {
    if (activeFilterSets.machineIds.size === 0) return null;
    const keys = new Set<string>();
    for (const r of filteredRows) {
      const rKey = resolveRowItemKey(r.itemName, undefined, r.itemId);
      if (rKey) keys.add(rKey);
    }
    return keys;
  }, [activeFilterSets.machineIds.size, filteredRows, resolveRowItemKey]);

  // Filtered shift-level finished goods totals reflecting active filters
  const filteredShiftItemTotals = useMemo(() => {
    const { lines, shifts, itemKeys } = activeFilterSets;
    return historicalItemProduction.filter((r) => {
      if (lines.size > 0 && !lines.has((r.line || "").trim().toLowerCase())) {
        return false;
      }
      if (shifts.size > 0 && !shifts.has((r.shift || "").trim().toLowerCase())) {
        return false;
      }
      const rKey = resolveRowItemKey(r.itemName, r.itemCode, r.itemId, r.itemKey);
      if (itemKeys.size > 0 && !itemKeys.has(rKey)) {
        return false;
      }
      if (machineFilteredItemKeys && !machineFilteredItemKeys.has(rKey)) {
        return false;
      }
      return true;
    });
  }, [historicalItemProduction, activeFilterSets, machineFilteredItemKeys, resolveRowItemKey]);

  // Filtered Month-To-Date Pre-QC production reflecting active filters
  const filteredMtdItemTotals = useMemo(() => {
    const { lines, shifts, itemKeys } = activeFilterSets;
    return mtdItemProduction.filter((r) => {
      if (lines.size > 0 && !lines.has((r.line || "").trim().toLowerCase())) {
        return false;
      }
      if (shifts.size > 0 && !shifts.has((r.shift || "").trim().toLowerCase())) {
        return false;
      }
      const rKey = resolveRowItemKey(r.itemName, r.itemCode, r.itemId, r.itemKey);
      if (itemKeys.size > 0 && !itemKeys.has(rKey)) {
        return false;
      }
      if (machineFilteredItemKeys && !machineFilteredItemKeys.has(rKey)) {
        return false;
      }
      return true;
    });
  }, [mtdItemProduction, activeFilterSets, machineFilteredItemKeys, resolveRowItemKey]);

  const monthStartIso = useMemo(
    () => (toDate && /^\d{4}-\d{2}-\d{2}$/.test(toDate) ? `${toDate.slice(0, 7)}-01` : ""),
    [toDate]
  );
  const mtdRangeLabel = useMemo(
    () => (monthStartIso && toDate ? formatDisplayDateRange(monthStartIso, toDate) : ""),
    [monthStartIso, toDate]
  );

  const inspectionIdsForMachines = useMemo(() => {
    const ids = new Set<string>();
    if (activeFilterSets.machineIds.size === 0) return ids;
    for (const a of qcAttributions) {
      const mKey = (a.machineId || a.machineName || "").trim();
      if (mKey && activeFilterSets.machineIds.has(mKey) && a.inspectionId) {
        ids.add(a.inspectionId);
      }
    }
    return ids;
  }, [qcAttributions, activeFilterSets.machineIds]);

  const filteredQcInspections = useMemo(() => {
    const { lines, shifts, itemKeys, machineIds } = activeFilterSets;
    return qcInspections.filter((q) => {
      if (lines.size > 0 && !lines.has((q.line || "").trim().toLowerCase())) {
        return false;
      }
      if (shifts.size > 0 && !shifts.has((q.shift || "").trim().toLowerCase())) {
        return false;
      }
      const qKey = resolveRowItemKey(q.itemName, q.itemCode, q.itemId, q.itemKey);
      if (itemKeys.size > 0 && !itemKeys.has(qKey)) {
        return false;
      }
      if (machineIds.size > 0 && itemKeys.size === 0) {
        const hasBlamedMachine = inspectionIdsForMachines.has(q.id);
        const ranOnMachine = machineFilteredItemKeys ? machineFilteredItemKeys.has(qKey) : false;
        if (!hasBlamedMachine && !ranOnMachine) return false;
      }
      return true;
    });
  }, [
    qcInspections,
    activeFilterSets,
    inspectionIdsForMachines,
    machineFilteredItemKeys,
    resolveRowItemKey,
  ]);

  // Overall OEE Metrics reflecting active filters
  const overallMetrics: OeeMetrics = useMemo(() => {
    return calculateOeeMetrics(filteredRows);
  }, [filteredRows]);

  // --------------------------------------------------------------------------
  // WORKSPACE TABS & ROLLUPS (State hosted in AnalyticsStateContext)
  // --------------------------------------------------------------------------

  // Tab 1: Product Matrix
  const productMatrix = useMemo(() => {
    return buildProductLineMachineMatrix(
      filteredRows,
      filteredShiftItemTotals,
      masterData?.machines,
      filteredQcInspections,
      masterData?.items,
      filteredMtdItemTotals,
      mtdRangeLabel
    );
  }, [
    filteredRows,
    filteredShiftItemTotals,
    masterData?.machines,
    filteredQcInspections,
    masterData?.items,
    filteredMtdItemTotals,
    mtdRangeLabel,
  ]);

  // Tab 2: Line Rollups
  const lineRollups = useMemo(() => {
    return groupByLine(filteredRows, filteredShiftItemTotals, filteredQcInspections);
  }, [filteredRows, filteredShiftItemTotals, filteredQcInspections]);

  // Tab 3: Shift Rollups
  const shiftRollups = useMemo(() => {
    return groupByShift(filteredRows, filteredShiftItemTotals, filteredQcInspections);
  }, [filteredRows, filteredShiftItemTotals, filteredQcInspections]);

  const [shiftSheetModal, setShiftSheetModal] = useState<{
    date: string;
    shift: string;
    line?: string;
  } | null>(null);

  const isMachineOrOperatorScoped = selectedMachineIds.length > 0;
  const hasActiveScopeFilter = activeFilterCount > 0;

  // Tab 4: Period Rollups
  const periodRollups = useMemo(() => {
    return groupByPeriod(
      filteredRows,
      periodGranularity,
      filteredShiftItemTotals,
      masterData?.items,
      filteredQcInspections
    );
  }, [filteredRows, periodGranularity, filteredShiftItemTotals, masterData?.items, filteredQcInspections]);

  // Auto-expand single date row in Chronological Trends when in Single Date mode
  useEffect(() => {
    if (
      activePreset === "day" &&
      periodGranularity === "day" &&
      periodRollups.length === 1
    ) {
      const onlyKey = periodRollups[0].periodKey;
      setExpandedTrendDates((prev) => (prev.has(onlyKey) ? prev : new Set([onlyKey])));
    }
  }, [activePreset, periodGranularity, periodRollups, setExpandedTrendDates]);

  const toggleExpandTrendDate = (dateKey: string) => {
    setExpandedTrendDates((prev) => {
      const next = new Set(prev);
      if (next.has(dateKey)) next.delete(dateKey);
      else next.add(dateKey);
      return next;
    });
  };

  const toggleExpandShift = (shiftKey: string) => {
    setExpandedShiftKeys((prev) => {
      const next = new Set(prev);
      if (next.has(shiftKey)) next.delete(shiftKey);
      else next.add(shiftKey);
      return next;
    });
  };

  const handleChangePeriodGranularity = (mode: "day" | "week") => {
    setPeriodGranularity(mode);
    setExpandedTrendDates(new Set());
  };

  const machineComparator = useCallback(
    (a: MachineRollupItem, b: MachineRollupItem) => {
      if (machineSortKey === "productivity") {
        const aVal = a.productivityPct;
        const bVal = b.productivityPct;
        if (aVal === null && bVal === null) {
          return a.machineName.localeCompare(b.machineName);
        }
        if (aVal === null) return 1;
        if (bVal === null) return -1;
        const prodDiff = aVal - bVal;
        if (prodDiff === 0) return a.machineName.localeCompare(b.machineName);
        return machineSortOrder === "desc" ? -prodDiff : prodDiff;
      }

      let diff = 0;
      if (machineSortKey === "oee") diff = a.metrics.oeePct - b.metrics.oeePct;
      else if (machineSortKey === "availability") diff = a.metrics.availabilityPct - b.metrics.availabilityPct;
      else if (machineSortKey === "quality") diff = a.metrics.qualityPct - b.metrics.qualityPct;
      else if (machineSortKey === "actual") diff = a.metrics.totalActual - b.metrics.totalActual;
      else if (machineSortKey === "downtime" || machineSortKey === "totalBd") {
        diff = a.breakdowns.totalBdMinutes - b.breakdowns.totalBdMinutes;
      } else if (machineSortKey === "bdPct") diff = a.breakdowns.bdPct - b.breakdowns.bdPct;
      else if (machineSortKey === "bdNoDisc") diff = a.breakdowns.bdNoDisc - b.breakdowns.bdNoDisc;
      else if (machineSortKey === "bdChange") diff = a.breakdowns.bdChange - b.breakdowns.bdChange;
      else if (machineSortKey === "bdToolFixing") diff = a.breakdowns.bdToolFixing - b.breakdowns.bdToolFixing;
      else if (machineSortKey === "bdPower") diff = a.breakdowns.bdPower - b.breakdowns.bdPower;
      else if (machineSortKey === "bdOperator") diff = a.breakdowns.bdOperator - b.breakdowns.bdOperator;
      else if (machineSortKey === "bdMachine") diff = a.breakdowns.bdMachine - b.breakdowns.bdMachine;
      else if (machineSortKey === "bdFixProg") diff = a.breakdowns.bdFixProg - b.breakdowns.bdFixProg;
      else if (machineSortKey === "bdRework") diff = a.breakdowns.bdRework - b.breakdowns.bdRework;
      else if (machineSortKey === "bdMisc") diff = a.breakdowns.bdMisc - b.breakdowns.bdMisc;
      else diff = a.machineName.localeCompare(b.machineName);

      if (diff === 0) return a.machineName.localeCompare(b.machineName);
      return machineSortOrder === "desc" ? -diff : diff;
    },
    [machineSortKey, machineSortOrder]
  );

  const handleMachineColumnSort = useCallback(
    (key: typeof machineSortKey) => {
      if (machineSortKey === key) {
        setMachineSortOrder((prev) => (prev === "asc" ? "desc" : "asc"));
      } else {
        setMachineSortKey(key);
        setMachineSortOrder(key === "name" ? "asc" : "desc");
      }
    },
    [machineSortKey, setMachineSortKey, setMachineSortOrder]
  );

  // Tab 5: Machine Rollups (Flat + Grouped)
  const groupedMachineMatrix = useMemo(() => {
    return buildGroupedMachineMatrix(
      filteredRows,
      machineGroupBy,
      machineComparator,
      filteredShiftItemTotals,
      masterData?.items,
      filteredQcInspections
    );
  }, [filteredRows, machineGroupBy, machineComparator, filteredShiftItemTotals, masterData?.items, filteredQcInspections]);

  const machineRollups = useMemo(() => {
    return groupByMachine(filteredRows).sort(machineComparator);
  }, [filteredRows, machineComparator]);

  const machineDtGrandTotals = useMemo(
    () => sumBreakdownCategories(filteredRows),
    [filteredRows]
  );

  const overallProductivity = useMemo(
    () => calculateMachineProductivity(filteredRows),
    [filteredRows]
  );

  // --------------------------------------------------------------------------
  // TAB 6: DAILY SHEET TAB STATE, FACETS & FILTERING (Zero DB refetch)
  // --------------------------------------------------------------------------
  const availableDailySheetDates = useMemo(() => {
    const dateSet = new Set<string>();
    for (const r of enrichedAllRows) {
      if (r.date) dateSet.add(r.date);
    }
    for (const p of historicalItemProduction) {
      if (p.date) dateSet.add(p.date);
    }
    return Array.from(dateSet).sort((a, b) => b.localeCompare(a));
  }, [enrichedAllRows, historicalItemProduction]);

  const [dsDate, setDsDate] = useState<string>("");
  const [dsLine, setDsLine] = useState<string>("all");
  const [dsShift, setDsShift] = useState<string>("all");
  const [dsItemKey, setDsItemKey] = useState<string>("all");
  const [dsMachineId, setDsMachineId] = useState<string>("all");
  const [dsOperator, setDsOperator] = useState<string>("all");

  // Snap dsDate cleanly when top date range changes (auto-sync when single day is active)
  useEffect(() => {
    if (fromDate && toDate && fromDate === toDate) {
      if (dsDate !== fromDate) setDsDate(fromDate);
      return;
    }
    if (availableDailySheetDates.length === 0) {
      if (dsDate !== "") setDsDate("");
    } else if (!dsDate || !availableDailySheetDates.includes(dsDate)) {
      setDsDate(availableDailySheetDates[0]);
    }
  }, [fromDate, toDate, availableDailySheetDates, dsDate]);

  // Canonical item key resolver across masterData & shift_item_production
  const dsItemResolver = useMemo(() => {
    const idMap = new Map<string, { key: string; code: string; name: string }>();
    const nameMap = new Map<string, { key: string; code: string; name: string }>();
    const codeMap = new Map<string, { key: string; code: string; name: string }>();

    for (const it of masterData?.items || []) {
      const code = (it.itemCode || "").trim();
      const name = (it.itemName || "").trim();
      const key = buildCanonicalItemKey(code, name);
      if (!key) continue;
      const meta = { key, code, name: name || code };
      if (it.id) idMap.set(it.id.trim().toLowerCase(), meta);
      if (name) nameMap.set(name.toLowerCase(), meta);
      if (code) codeMap.set(code.toLowerCase(), meta);
    }
    for (const p of historicalItemProduction) {
      const code = (p.itemCode || "").trim();
      const name = (p.itemName || "").trim();
      const key = (p.itemKey || buildCanonicalItemKey(code, name)).trim().toLowerCase();
      if (!key) continue;
      const meta = { key, code, name: name || code || key };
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

    return (rawId?: string | null, rawName?: string | null, rawCode?: string | null) => {
      const nId = (rawId || "").trim().toLowerCase();
      const nName = (rawName || "").trim().toLowerCase();
      const nCode = (rawCode || "").trim().toLowerCase();
      const matched =
        (nCode && codeMap.get(nCode)) ||
        (nId && (idMap.get(nId) || codeMap.get(nId))) ||
        (nName && nameMap.get(nName));
      if (matched) return matched;
      const key = buildCanonicalItemKey(rawCode, rawName) || buildCanonicalItemKey(rawId, undefined);
      if (!key) return null;
      return {
        key,
        code: (rawCode || "").trim(),
        name: (rawName || rawCode || rawId || "").trim() || key,
      };
    };
  }, [masterData?.items, historicalItemProduction]);

  // Sync top-bar filters into Daily Sheet selectors when top-bar filters change
  useEffect(() => {
    setDsLine(selectedLines.length === 1 ? selectedLines[0] : "all");
  }, [selectedLines]);

  useEffect(() => {
    setDsShift(selectedShifts.length === 1 ? selectedShifts[0] : "all");
  }, [selectedShifts]);

  useEffect(() => {
    if (selectedItemKeys.length === 1) {
      const label = itemLabelByKey.get(selectedItemKeys[0]) || selectedItemKeys[0];
      const resolved = dsItemResolver(null, label, null);
      setDsItemKey(resolved ? resolved.key : selectedItemKeys[0].toLowerCase());
    } else {
      setDsItemKey("all");
    }
  }, [selectedItemKeys, itemLabelByKey, dsItemResolver]);

  useEffect(() => {
    setDsMachineId(selectedMachineIds.length === 1 ? selectedMachineIds[0] : "all");
  }, [selectedMachineIds]);

  useEffect(() => {
    setDsOperator("all");
  }, []);

  // Dynamic options derived from the selected date
  const dsDateLogs = useMemo(() => {
    if (!dsDate) return [];
    return enrichedAllRows.filter((r) => (r.date || "") === dsDate);
  }, [enrichedAllRows, dsDate]);

  const dsDateProd = useMemo(() => {
    if (!dsDate) return [];
    return historicalItemProduction.filter((p) => (p.date || "") === dsDate);
  }, [historicalItemProduction, dsDate]);

  const dsOptions = useMemo(() => {
    const lineSet = new Set<string>();
    const shiftSet = new Set<string>();
    const itemMap = new Map<string, { key: string; code: string; name: string }>();
    const machineMap = new Map<string, { id: string; name: string }>();
    const operatorSet = new Set<string>();

    for (const r of dsDateLogs) {
      if (r.line) lineSet.add(r.line);
      if (r.shift) shiftSet.add(r.shift);
      const itemMeta = dsItemResolver(r.itemId, r.itemName, undefined);
      if (itemMeta && !itemMap.has(itemMeta.key)) {
        itemMap.set(itemMeta.key, itemMeta);
      }
      const lineMatches =
        dsLine === "all" || (r.line || "").toLowerCase() === dsLine.toLowerCase();
      if (lineMatches) {
        const mId = r.machineId || r.machineName;
        if (mId && !machineMap.has(mId)) {
          machineMap.set(mId, { id: mId, name: r.machineName || mId });
        }
        const op = (r.operatorName || "").trim();
        if (op) operatorSet.add(op);
      }
    }

    for (const p of dsDateProd) {
      if (p.line) lineSet.add(p.line);
      if (p.shift) shiftSet.add(p.shift);
      const itemMeta = dsItemResolver(p.itemId, p.itemName, p.itemCode);
      if (itemMeta && !itemMap.has(itemMeta.key)) {
        itemMap.set(itemMeta.key, itemMeta);
      }
    }

    // Preserve currently selected filter values so dropdowns never trap the user
    if (dsLine !== "all") lineSet.add(dsLine);
    if (dsShift !== "all") shiftSet.add(dsShift);
    if (dsItemKey !== "all" && !itemMap.has(dsItemKey)) {
      itemMap.set(dsItemKey, { key: dsItemKey, code: "", name: dsItemKey });
    }
    if (dsMachineId !== "all" && !machineMap.has(dsMachineId)) {
      const mMatch = availableFilterOptions.machines.find((m) => m.id === dsMachineId);
      machineMap.set(dsMachineId, { id: dsMachineId, name: mMatch?.name || dsMachineId });
    }
    if (dsOperator !== "all") operatorSet.add(dsOperator);

    return {
      lines: Array.from(lineSet).sort((a, b) => a.localeCompare(b)),
      shifts: Array.from(shiftSet).sort(compareShiftsCanonicallyLocal),
      items: Array.from(itemMap.values()).sort((a, b) => a.name.localeCompare(b.name)),
      machines: Array.from(machineMap.values()).sort((a, b) => a.name.localeCompare(b.name)),
      operators: Array.from(operatorSet).sort((a, b) => a.localeCompare(b)),
    };
  }, [
    dsDateLogs,
    dsDateProd,
    dsItemResolver,
    dsLine,
    dsShift,
    dsItemKey,
    dsMachineId,
    dsOperator,
    availableFilterOptions.machines,
  ]);

  const dailySheetRows = useMemo(() => {
    return dsDateLogs.filter((r) => {
      if (dsLine !== "all" && (r.line || "").toLowerCase() !== dsLine.toLowerCase()) {
        return false;
      }
      if (dsShift !== "all" && (r.shift || "").toLowerCase() !== dsShift.toLowerCase()) {
        return false;
      }
      if (dsItemKey !== "all") {
        const meta = dsItemResolver(r.itemId, r.itemName, undefined);
        if (!meta || meta.key !== dsItemKey) return false;
      }
      if (dsMachineId !== "all") {
        const target = dsMachineId.toLowerCase();
        const matchId = (r.machineId || "").toLowerCase() === target;
        const matchName = (r.machineName || "").toLowerCase() === target;
        if (!matchId && !matchName) return false;
      }
      if (
        dsOperator !== "all" &&
        (r.operatorName || "").trim().toLowerCase() !== dsOperator.toLowerCase()
      ) {
        return false;
      }
      return true;
    });
  }, [dsDateLogs, dsLine, dsShift, dsItemKey, dsMachineId, dsOperator, dsItemResolver]);

  const dailySheetItemProdRows = useMemo(() => {
    const base = dsDateProd.filter((p) => {
      if (dsLine !== "all" && (p.line || "").toLowerCase() !== dsLine.toLowerCase()) {
        return false;
      }
      if (dsShift !== "all" && (p.shift || "").toLowerCase() !== dsShift.toLowerCase()) {
        return false;
      }
      if (dsItemKey !== "all") {
        const meta = dsItemResolver(p.itemId, p.itemName, p.itemCode);
        if (!meta || meta.key !== dsItemKey) return false;
      }
      return true;
    });

    // If granular Machine or Operator filter is active, scope Pre-QC rows to (shift, line, itemKey) tuples touched
    if (dsMachineId !== "all" || dsOperator !== "all") {
      const touched = new Set<string>();
      for (const r of dailySheetRows) {
        const meta = dsItemResolver(r.itemId, r.itemName, undefined);
        if (!meta) continue;
        touched.add(
          `${(r.shift || "").toLowerCase()}__${(r.line || "").toLowerCase()}__${meta.key}`
        );
      }
      return base.filter((p) => {
        const meta = dsItemResolver(p.itemId, p.itemName, p.itemCode);
        if (!meta) return false;
        return touched.has(
          `${(p.shift || "").toLowerCase()}__${(p.line || "").toLowerCase()}__${meta.key}`
        );
      });
    }

    return base;
  }, [dsDateProd, dsLine, dsShift, dsItemKey, dsMachineId, dsOperator, dsItemResolver, dailySheetRows]);

  const dsInchargeLabel = useMemo(() => {
    if (!dsDate) return "";
    if (dsLine !== "all" && dsShift !== "all") {
      const direct = inchargeLookupMap.get(
        buildShiftLineInchargeKey(dsDate, dsShift, dsLine)
      );
      if (direct) return direct;
    }
    const set = new Set<string>();
    for (const r of dailySheetRows) {
      const clean = (r.inchargeName || "").trim();
      if (clean) set.add(clean);
    }
    if (set.size === 0) {
      for (const rec of historicalIncharges) {
        if ((rec.logDate || "") !== dsDate) continue;
        if (dsLine !== "all" && (rec.line || "").toLowerCase() !== dsLine.toLowerCase()) continue;
        if (dsShift !== "all" && (rec.shift || "").toLowerCase() !== dsShift.toLowerCase()) continue;
        const clean = (rec.inchargeName || "").trim();
        if (clean) set.add(clean);
      }
    }
    return Array.from(set).join(", ");
  }, [dsDate, dsLine, dsShift, dailySheetRows, inchargeLookupMap, historicalIncharges]);

  const handleExportDailySheetExcel = useCallback(async () => {
    try {
      if (!dsDate || (dailySheetRows.length === 0 && dailySheetItemProdRows.length === 0)) {
        notifyError(
          "No Daily Sheet Data",
          "No shift logs or Pre-QC production entries match the current Daily Sheet filters."
        );
        return;
      }
      const selectedItemObj = dsOptions.items.find((it) => it.key === dsItemKey);
      const selectedMachObj = dsOptions.machines.find((m) => m.id === dsMachineId);
      const { exportDailySheetViewExcel } = await import("@/services/excelExport");
      await exportDailySheetViewExcel({
        date: dsDate,
        line: dsLine,
        shift: dsShift,
        inchargeLabel: dsInchargeLabel,
        itemLabel:
          dsItemKey === "all"
            ? "All Items"
            : selectedItemObj
            ? selectedItemObj.code &&
              selectedItemObj.code.toLowerCase() !== selectedItemObj.name.toLowerCase()
              ? `${selectedItemObj.name} (${selectedItemObj.code})`
              : selectedItemObj.name
            : dsItemKey,
        machineLabel:
          dsMachineId === "all" ? "All Machines" : selectedMachObj?.name || dsMachineId,
        operatorLabel: dsOperator === "all" ? "All Operators" : dsOperator,
        rows: dailySheetRows,
        itemProdRows: dailySheetItemProdRows,
        qcInspections,
      });
      notifySuccess(
        "Daily Sheet Exported",
        `Exported Daily Shift Sheet for ${formatDisplayDate(dsDate)} (${dsLine === "all" ? "All Lines" : dsLine}).`
      );
    } catch (err) {
      console.error("Daily sheet Excel export failed:", err);
      notifyError("Export Failed", "Failed to export Daily Sheet Excel workbook.");
    }
  }, [
    dsDate,
    dsLine,
    dsShift,
    dsInchargeLabel,
    dsItemKey,
    dsMachineId,
    dsOperator,
    dsOptions.items,
    dsOptions.machines,
    dailySheetRows,
    dailySheetItemProdRows,
    qcInspections,
    notifySuccess,
    notifyError,
  ]);

  const toggleExpandProduct = (key: string) => {
    setExpandedProducts((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  // --------------------------------------------------------------------------
  // EXPORT HANDLERS & METADATA
  // --------------------------------------------------------------------------
  const activeFiltersMeta = useMemo(
    () => ({
      fromDate,
      toDate,
      line: selectedLines.length > 0 ? selectedLines.join(", ") : undefined,
      shift: selectedShifts.length > 0 ? selectedShifts.join(", ") : undefined,
      product:
        selectedItemKeys.length > 0
          ? selectedItemKeys.map((k) => itemLabelByKey.get(k) || k).join(", ")
          : undefined,
      machine:
        selectedMachineIds.length > 0
          ? selectedMachineIds.map((id) => machineLabelById.get(id) || id).join(", ")
          : undefined,
    }),
    [fromDate, toDate, selectedLines, selectedShifts, selectedItemKeys, selectedMachineIds, itemLabelByKey, machineLabelById]
  );

  const handleExportFilteredWorkbook = useCallback(async () => {
    try {
      if (filteredRows.length === 0) {
        notifyError("No Data to Export", "The current filters returned 0 records. Adjust filters to export.");
        return;
      }
      setIsExportingFiltered(true);
      const { exportFilteredAnalyticsWorkbook } = await import("@/services/excelExport");
      await exportFilteredAnalyticsWorkbook({
        filteredRows,
        activeFilters: activeFiltersMeta,
        periodGranularity,
        masterData,
        shiftItemTotals: filteredShiftItemTotals,
        mtdItemTotals: filteredMtdItemTotals,
        mtdRangeLabel,
        qcInspections: filteredQcInspections,
      });
      notifySuccess(
        "Excel Export Complete",
        `Exported filtered analytics report (${filteredRows.length} logs, ${formatDisplayDateRange(fromDate, toDate)}).`
      );
    } catch (err) {
      console.error("Filtered Excel export failed:", err);
      notifyError("Export Failed", "An error occurred while generating the filtered Excel workbook.");
    } finally {
      setIsExportingFiltered(false);
    }
  }, [
    filteredRows,
    activeFiltersMeta,
    periodGranularity,
    masterData,
    filteredShiftItemTotals,
    filteredMtdItemTotals,
    mtdRangeLabel,
    filteredQcInspections,
    fromDate,
    toDate,
    notifySuccess,
    notifyError,
  ]);

  const handleExportItemTraceability = useCallback(
    async (e: React.MouseEvent, prod: ProductMatrixItem) => {
      e.stopPropagation();
      try {
        const itemRows = filteredRows.filter((r) => {
          const rKey = resolveRowItemKey(r.itemName, undefined, r.itemId);
          return rKey === prod.productKey;
        });

        if (itemRows.length === 0) {
          notifyError(
            "No Item Data",
            `No shift logs found for product "${prod.productName}" with active filters.`
          );
          return;
        }

        setExportingItemKey(prod.productKey);
        const { exportItemTraceabilityExcel } = await import("@/services/excelExport");
        await exportItemTraceabilityExcel({
          product: prod,
          itemRows,
          activeFilters: activeFiltersMeta,
          shiftItemTotals: filteredShiftItemTotals,
          viewMode: productMatrixView,
          groupByOperation: productMatrixView === "operation",
          machines: masterData?.machines,
        });

        notifySuccess(
          "Product Traceability Exported",
          `Exported multi-sheet workbook for ${prod.productName} (${itemRows.length} machine runs).`
        );
      } catch (err) {
        console.error("Item traceability Excel export failed:", err);
        notifyError("Export Failed", `Failed to generate Excel for ${prod.productName}.`);
      } finally {
        setExportingItemKey(null);
      }
    },
    [
      filteredRows,
      resolveRowItemKey,
      activeFiltersMeta,
      filteredShiftItemTotals,
      productMatrixView,
      masterData?.machines,
      notifySuccess,
      notifyError,
    ]
  );

  const handleExportActiveTab = useCallback(
    async (tabKey: TabType) => {
      if (tabKey === "daily_sheet") {
        setIsExportingTab(true);
        try {
          await handleExportDailySheetExcel();
        } finally {
          setIsExportingTab(false);
        }
        return;
      }
      try {
        if (filteredRows.length === 0) {
          notifyError("No Data to Export", "The current filters returned 0 records. Adjust filters to export.");
          return;
        }

        setIsExportingTab(true);
        const { exportActiveAnalyticsTabExcel } = await import("@/services/excelExport");
        await exportActiveAnalyticsTabExcel({
          tab: tabKey,
          filteredRows,
          activeFilters: activeFiltersMeta,
          periodGranularity,
          masterData,
          shiftItemTotals: filteredShiftItemTotals,
          mtdItemTotals: filteredMtdItemTotals,
          mtdRangeLabel,
          qcInspections: filteredQcInspections,
          machineGroupBy,
          groupedMachines: groupedMachineMatrix,
          machineMatrixView,
        });

        const tabNames: Record<Exclude<TabType, "daily_sheet">, string> = {
          product: "Product Traceability Matrix",
          line: "Line Performance Matrix",
          shift: "Shift Efficiency Matrix",
          period:
            periodGranularity === "week"
              ? "Weekly Manufacturing Matrix"
              : "Daily Manufacturing Matrix",
          machine:
            machineMatrixView === "dt"
              ? "Machine Downtime Matrix"
              : "Machine Performance Matrix",
        };

        notifySuccess(
          "Tab Export Complete",
          `Exported ${tabNames[tabKey]} (${formatDisplayDateRange(fromDate, toDate)}).`
        );
      } catch (err) {
        console.error("Tab Excel export failed:", err);
        notifyError("Export Failed", "An error occurred while generating the tab Excel workbook.");
      } finally {
        setIsExportingTab(false);
      }
    },
    [
      handleExportDailySheetExcel,
      filteredRows,
      activeFiltersMeta,
      periodGranularity,
      masterData,
      filteredShiftItemTotals,
      filteredMtdItemTotals,
      mtdRangeLabel,
      filteredQcInspections,
      machineGroupBy,
      groupedMachineMatrix,
      machineMatrixView,
      fromDate,
      toDate,
      notifySuccess,
      notifyError,
    ]
  );

  const getOeeBadgeClass = (oee: number) => {
    if (oee >= 85) return "bg-emerald-100 text-emerald-800 border-emerald-300";
    if (oee >= 65) return "bg-amber-100 text-amber-800 border-amber-300";
    return "bg-rose-100 text-rose-800 border-rose-300";
  };

  const isSingleDayActive = activePreset === "day";
  const singleDayButtonText = isSingleDayActive
    ? fromDate === todayIso
      ? `Today · ${formatDisplayDate(fromDate)}`
      : `Date: ${formatDisplayDate(fromDate)}`
    : `Today · ${formatDisplayDate(todayIso)}`;
  const customButtonText =
    activePreset === "custom"
      ? formatDisplayDateRange(fromDate, toDate)
      : "Custom Range";

  return (
    <div className="relative w-full space-y-4 pb-12">
      {/* ==================================================================== */}
      {/* BARE-MINIMUM CALM TOP BAR (Desktop & Mobile)                         */}
      {/* ==================================================================== */}
      <div className="relative bg-white rounded-xl border border-slate-200 px-3.5 py-3 shadow-2xs">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2.5">
          {/* Left: Strictly 3 Date Controls */}
          <div className="flex flex-wrap items-center gap-2">
            {/* Control 1: Single-Day Pill (1-click Date Picker) */}
            <div className="inline-flex items-center gap-1">
              <DatePickerInput
                value={isSingleDayActive ? fromDate : todayIso}
                displayText={singleDayButtonText}
                onClick={() => {
                  setIsCustomRangeOpen(false);
                  if (!isSingleDayActive) {
                    selectDayMode(todayIso);
                  }
                }}
                onChange={(v) => {
                  if (v) {
                    setIsCustomRangeOpen(false);
                    selectDayMode(v);
                  }
                }}
                aria-label="Select single date"
                iconClassName={`w-3.5 h-3.5 shrink-0 ${
                  isSingleDayActive ? "text-slate-200" : "text-slate-500"
                }`}
                textClassName="font-sans font-semibold text-xs sm:text-[13px]"
                className={`min-h-[40px] px-3.5 py-2 rounded-lg border transition-colors ${
                  isSingleDayActive
                    ? "bg-slate-900 border-slate-900 text-white shadow-2xs"
                    : "bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100"
                }`}
              />
              {isSingleDayActive && fromDate !== todayIso && (
                <button
                  type="button"
                  onClick={() => selectDayMode(todayIso)}
                  className="min-h-[40px] px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-600 hover:text-slate-900 cursor-pointer transition-colors"
                  title="Jump back to Today"
                >
                  Today
                </button>
              )}
            </div>

            {/* Control 2: Last 7 Days */}
            <button
              type="button"
              onClick={() => {
                setIsCustomRangeOpen(false);
                selectLast7Mode();
              }}
              className={`min-h-[40px] px-3.5 py-2 rounded-lg border text-xs sm:text-[13px] font-semibold transition-colors cursor-pointer ${
                activePreset === "last7"
                  ? "bg-slate-900 border-slate-900 text-white shadow-2xs"
                  : "bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100"
              }`}
            >
              Last 7 Days
            </button>

            {/* Control 3: Custom Range Popover Trigger */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setIsCustomRangeOpen((v) => !v)}
                className={`min-h-[40px] px-3.5 py-2 rounded-lg border text-xs sm:text-[13px] font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                  activePreset === "custom"
                    ? "bg-slate-900 border-slate-900 text-white shadow-2xs"
                    : "bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100"
                }`}
              >
                <Calendar
                  className={`w-3.5 h-3.5 shrink-0 ${
                    activePreset === "custom" ? "text-slate-200" : "text-slate-500"
                  }`}
                />
                <span>{customButtonText}</span>
              </button>

              {isCustomRangeOpen && (
                <>
                  <div
                    className="fixed inset-0 z-30"
                    onClick={() => setIsCustomRangeOpen(false)}
                    aria-hidden="true"
                  />
                  <div className="absolute left-0 top-full mt-2 z-40 w-[290px] sm:w-[320px] bg-white rounded-xl border border-slate-200 shadow-xl p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-900">
                        Custom Date Range
                      </span>
                      <button
                        type="button"
                        onClick={() => setIsCustomRangeOpen(false)}
                        className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
                        aria-label="Close date range popover"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-2.5">
                      <div className="space-y-1">
                        <label className="text-[11px] font-semibold text-slate-600 block">
                          From
                        </label>
                        <DatePickerInput
                          value={customFromInput}
                          onChange={(v) => setCustomFromInput(v)}
                          aria-label="From Date"
                          className="w-full min-h-[40px] px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-300 rounded-lg text-slate-900"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11px] font-semibold text-slate-600 block">
                          To
                        </label>
                        <DatePickerInput
                          value={customToInput}
                          onChange={(v) => setCustomToInput(v)}
                          aria-label="To Date"
                          className="w-full min-h-[40px] px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-300 rounded-lg text-slate-900"
                        />
                      </div>
                    </div>
                    <div className="flex items-center justify-end gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setIsCustomRangeOpen(false)}
                        className="min-h-[38px] px-3 py-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          applyCustomRange(customFromInput, customToInput);
                          setIsCustomRangeOpen(false);
                        }}
                        className="min-h-[38px] px-4 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-bold cursor-pointer shadow-2xs"
                      >
                        Apply
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Right: Strictly 3 Clean Action Buttons */}
          <div className="flex items-center gap-2 flex-wrap sm:flex-nowrap">
            <button
              type="button"
              onClick={() => {
                setIsCustomRangeOpen(false);
                setIsFilterModalOpen(true);
              }}
              className={`min-h-[40px] px-3.5 py-2 rounded-lg border text-xs sm:text-[13px] font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                activeFilterCount > 0
                  ? "bg-slate-900 border-slate-900 text-white shadow-2xs"
                  : "bg-white border-slate-300 text-slate-700 hover:bg-slate-50"
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
              <span>Filters</span>
              {activeFilterCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-teal-500 text-white text-[10px] font-extrabold leading-none">
                  {activeFilterCount}
                </span>
              )}
            </button>

            <Link
              href={ROUTES.ANALYTICS_YESTERDAY}
              prefetch={true}
              className="min-h-[40px] px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs sm:text-[13px] font-semibold inline-flex items-center gap-1.5 shadow-2xs transition-colors cursor-pointer"
              title="Open Last Working Day Machine Report (Grouped by Line)"
            >
              <History className="w-3.5 h-3.5 shrink-0" />
              <span>Yesterday</span>
            </Link>

            <Link
              href={ROUTES.ANALYTICS_RUN_SHEET}
              prefetch={true}
              className="min-h-[40px] px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs sm:text-[13px] font-semibold inline-flex items-center gap-1.5 shadow-2xs transition-colors cursor-pointer"
              title="Open Monthly Run Sheet"
            >
              <Calendar className="w-3.5 h-3.5 shrink-0" />
              <span>Run Sheet</span>
            </Link>

            <button
              type="button"
              disabled={filteredRows.length === 0 || isExportingFiltered}
              onClick={handleExportFilteredWorkbook}
              className="min-h-[40px] px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed text-slate-800 text-xs sm:text-[13px] font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              title="Export filtered analytics report to Excel"
            >
              {isExportingFiltered ? (
                <Spinner size="xs" />
              ) : (
                <FileSpreadsheet className="w-3.5 h-3.5 shrink-0 text-emerald-700" />
              )}
              <span>{isExportingFiltered ? "Exporting..." : "Export"}</span>
            </button>
          </div>
        </div>
      </div>

      {/* ==================================================================== */}
      {/* ACTIVE FILTER CHIPS ROW (Hidden completely when 0 filters active)    */}
      {/* ==================================================================== */}
      {activeFilterCount > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 px-1">
          {selectedLines.map((line) => (
            <button
              key={`chip_line_${line}`}
              type="button"
              onClick={() => removeFilterChip("line", line)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer transition-colors"
            >
              <span>{line}</span>
              <X className="w-3 h-3 text-slate-400" />
            </button>
          ))}
          {selectedShifts.map((shift) => (
            <button
              key={`chip_shift_${shift}`}
              type="button"
              onClick={() => removeFilterChip("shift", shift)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer transition-colors"
            >
              <span>{getShortShiftLabel(shift)}</span>
              <X className="w-3 h-3 text-slate-400" />
            </button>
          ))}
          {selectedItemKeys.map((itemKey) => (
            <button
              key={`chip_item_${itemKey}`}
              type="button"
              onClick={() => removeFilterChip("item", itemKey)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer transition-colors"
            >
              <span className="max-w-[180px] truncate">
                {itemLabelByKey.get(itemKey) || itemKey}
              </span>
              <X className="w-3 h-3 text-slate-400 shrink-0" />
            </button>
          ))}
          {selectedMachineIds.map((machineId) => (
            <button
              key={`chip_mach_${machineId}`}
              type="button"
              onClick={() => removeFilterChip("machine", machineId)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer transition-colors"
            >
              <span className="max-w-[160px] truncate">
                {machineLabelById.get(machineId) || machineId}
              </span>
              <X className="w-3 h-3 text-slate-400 shrink-0" />
            </button>
          ))}
          <button
            type="button"
            onClick={clearAllFilters}
            className="px-2 py-1 text-xs font-semibold text-slate-500 hover:text-slate-900 underline underline-offset-2 cursor-pointer"
          >
            Clear all
          </button>
        </div>
      )}

      {/* ==================================================================== */}
      {/* COMPACT 5-CARD EXECUTIVE KPI STRIP                                   */}
      {/* ==================================================================== */}
      <ExecutiveKpiStrip metrics={overallMetrics} />

      {/* ==================================================================== */}
      {/* ANALYTICS WORKSPACE                                                  */}
      {/* ==================================================================== */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden">
        {/* Clean Section Tabs */}
        <div className="flex border-b border-slate-200 bg-slate-50/80 overflow-x-auto">
          {[
            { id: "product", slug: "product" as AnalyticsTabKey, label: "By Product", icon: Package },
            { id: "machine", slug: "machine" as AnalyticsTabKey, label: "By Machine", icon: Cpu },
            { id: "line", slug: "line" as AnalyticsTabKey, label: "By Line", icon: Layers },
            { id: "shift", slug: "shift" as AnalyticsTabKey, label: "By Shift", icon: Clock },
            { id: "period", slug: "period" as AnalyticsTabKey, label: "By Day", icon: Calendar },
            { id: "daily_sheet", slug: "daily-sheet" as AnalyticsTabKey, label: "Daily Sheet", icon: FileText },
          ].map((t) => {
            const Icon = t.icon;
            const isActive = activeTab === t.id;
            return (
              <Link
                key={t.id}
                href={withAnalyticsParams(ROUTES.ANALYTICS_TAB(t.slug), {
                  preset: activePreset,
                  from: fromDate,
                  to: toDate,
                  productView: productMatrixView,
                  machineView: machineMatrixView,
                  groupBy: machineGroupBy,
                })}
                prefetch={true}
                className={`min-h-[44px] px-4 py-2.5 text-xs sm:text-[13px] font-bold flex items-center gap-2 border-b-2 whitespace-nowrap cursor-pointer transition-colors ${
                  isActive
                    ? "border-slate-900 text-slate-900 bg-white"
                    : "border-transparent text-slate-500 hover:text-slate-900 hover:bg-slate-100/70"
                }`}
              >
                <Icon className={`w-3.5 h-3.5 ${isActive ? "text-slate-900" : "text-slate-400"}`} />
                <span>{t.label}</span>
              </Link>
            );
          })}
        </div>

        {/* TAB 1: BY PRODUCT */}
        {activeTab === "product" && (
          <div className="p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Product Performance</h3>
                <p className="text-xs text-slate-500">
                  Pre-QC production, machine operations, and Post-QC quality by item.
                </p>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                {/* 2-Way View Toggle */}
                <div className="inline-flex p-0.5 bg-slate-100 border border-slate-200 rounded-lg">
                  <button
                    type="button"
                    onClick={() => setProductMatrixView("category")}
                    className={`px-3 py-1.5 text-xs font-bold rounded-md transition-colors cursor-pointer ${
                      productMatrixView === "category"
                        ? "bg-white text-slate-900 shadow-2xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Summary
                  </button>
                  <button
                    type="button"
                    onClick={() => setProductMatrixView("line_machine")}
                    className={`px-3 py-1.5 text-xs font-bold rounded-md transition-colors cursor-pointer ${
                      productMatrixView !== "category"
                        ? "bg-white text-slate-900 shadow-2xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    By Machine &amp; Operation
                  </button>
                </div>

                <button
                  type="button"
                  disabled={productMatrix.length === 0 || isExportingTab}
                  onClick={() => handleExportActiveTab("product")}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-white bg-emerald-700 hover:bg-emerald-600 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg shadow-2xs transition-colors cursor-pointer"
                  title="Export Product Performance to Excel"
                >
                  {isExportingTab ? (
                    <Spinner size="xs" />
                  ) : (
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                  )}
                  <span>{isExportingTab ? "Exporting..." : "Export"}</span>
                </button>
              </div>
            </div>

            {productMatrix.length === 0 ? (
              <div className="p-8 text-center text-slate-500 text-xs bg-slate-50 rounded border border-dashed border-slate-300">
                No product manufacturing data found for current filters.
              </div>
            ) : (
              <div className="space-y-3">
                {productMatrix.map((prod) => {
                  const isExpanded = expandedProducts.has(prod.productKey);
                  return (
                    <div
                      key={prod.productKey}
                      className="border border-slate-200 rounded-lg overflow-hidden bg-white shadow-2xs"
                    >
                      {/* Product Header Row */}
                      <div
                        onClick={() => toggleExpandProduct(prod.productKey)}
                        className="p-3 bg-slate-50 hover:bg-slate-100/80 transition-colors cursor-pointer flex flex-wrap items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <button
                            type="button"
                            className="p-1 text-slate-500 hover:text-slate-800 rounded cursor-pointer"
                          >
                            {isExpanded ? (
                              <ChevronDown className="w-4 h-4" />
                            ) : (
                              <ChevronRight className="w-4 h-4" />
                            )}
                          </button>
                          <div>
                            <div className="flex items-center gap-2">
                              <h4 className="text-sm font-extrabold text-slate-900">{prod.productName}</h4>
                              {prod.productCode && (
                                <span className="text-[11px] font-mono font-bold text-slate-600 bg-slate-200 px-1.5 py-0.5 rounded">
                                  {prod.productCode}
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-500 flex items-center gap-2 mt-0.5">
                              <span>Lines: {prod.lines.join(", ") || "—"}</span>
                              <span>•</span>
                              <span>{prod.matrix.length} machine allocations</span>
                            </div>
                          </div>
                        </div>

                        {/* Product KPI Mini Bar */}
                        <div className="flex items-center gap-2.5 sm:gap-3 flex-wrap text-xs">
                          <div className="text-right px-2.5 py-1 bg-emerald-50 rounded border border-emerald-200">
                            <span className="text-[10px] text-emerald-700 font-bold uppercase block tracking-wider">
                              Total Prod (Pre-QC)
                            </span>
                            <span className="font-mono font-extrabold text-emerald-800 text-xs tabular-nums">
                              {(prod.preQcProduction ?? prod.finishedProduction ?? 0).toLocaleString()} pcs
                            </span>
                            <span className={`text-[9px] block font-medium ${prod.qcMetrics.isQcAssumed ? "text-emerald-600" : OEE_METRIC_COLORS.quality.textClass}`}>
                              {prod.qcMetrics.isQcAssumed
                                ? "Post-QC: Pending (100%)"
                                : `Batch QC: ${prod.qcMetrics.qcPassPct}% (${prod.qcMetrics.qcPassed}/${prod.qcMetrics.inspectedQty ?? prod.preQcProduction})`}
                            </span>
                          </div>
                          <div
                            className="text-right px-2.5 py-1 bg-slate-100 rounded border border-slate-200"
                            title={
                              mtdRangeLabel
                                ? `Cumulative Pre-QC production from ${mtdRangeLabel}`
                                : `Cumulative Pre-QC production till ${formatDisplayDate(toDate)}`
                            }
                          >
                            <span className="text-[10px] text-slate-600 font-bold uppercase block tracking-wider">
                              Cum. Prod (MTD)
                            </span>
                            <span className="font-mono font-extrabold text-slate-900 text-xs tabular-nums">
                              {(prod.cumulativeMtdProd ?? 0).toLocaleString()} pcs
                            </span>
                            <span className="text-[9px] block font-medium text-slate-500">
                              Till {formatDisplayDate(toDate)}
                            </span>
                          </div>
                          <div className="text-right">
                            <span className="text-[10px] text-slate-500 uppercase block">Machine Ops</span>
                            <span className="font-mono font-bold text-slate-900">
                              {prod.metrics.totalActual.toLocaleString()} ops
                            </span>
                          </div>
                          <div className="text-right">
                            <span className="text-[10px] text-slate-500 uppercase block">Good Ops</span>
                            <span className="font-mono font-bold text-emerald-700">
                              {prod.metrics.goodOutput.toLocaleString()} ops
                            </span>
                          </div>
                          <div className="text-right pl-2 border-l border-slate-200">
                            <span className="text-[10px] text-slate-500 uppercase block">
                              Avail · Prod · Qual
                            </span>
                            <span
                              className="font-mono text-[11px] font-semibold inline-flex items-center gap-1"
                              title={`Availability % (Excl. Power+BD) · Productivity % ((Actual×CT)/Available Time) · Post-QC Quality: ${prod.metrics.goodOutput} / ${prod.metrics.totalActual} good (${prod.metrics.totalQcDefects ?? 0} defects)`}
                            >
                              <span className={OEE_METRIC_COLORS.availability.textClass}>
                                {prod.metrics.availabilityPct}%
                              </span>
                              <span className="text-slate-300">·</span>
                              <span
                                className={
                                  prod.metrics.productivityPctDisplay !== null
                                    ? OEE_METRIC_COLORS.productivity.textClass
                                    : "text-slate-400"
                                }
                              >
                                {prod.metrics.productivityPctDisplay !== null
                                  ? `${prod.metrics.productivityPctDisplay}%`
                                  : "–"}
                              </span>
                              <span className="text-slate-300">·</span>
                              <span className={OEE_METRIC_COLORS.quality.textClass}>
                                {prod.metrics.qualityPct}%
                              </span>
                            </span>
                          </div>
                          <div className="text-right pl-2 border-l border-slate-200">
                            <span className="text-[10px] text-slate-500 uppercase block">Machine OEE</span>
                            <span
                              className={`px-2 py-0.5 rounded text-xs font-black border ${getOeeBadgeClass(
                                prod.metrics.oeePct
                              )}`}
                              title="OEE = Availability × Productivity × Quality (Post-QC, 100% if Pending QC)"
                            >
                              {prod.metrics.oeePct}%
                            </span>
                          </div>
                          <button
                            type="button"
                            disabled={exportingItemKey === prod.productKey}
                            onClick={(e) => handleExportItemTraceability(e, prod)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-bold text-white bg-emerald-700 hover:bg-emerald-600 disabled:opacity-60 rounded shadow-2xs transition-colors cursor-pointer ml-1"
                            title={`Export multi-sheet Excel workbook for ${prod.productName}`}
                          >
                            {exportingItemKey === prod.productKey ? (
                              <Spinner size="xs" />
                            ) : (
                              <FileSpreadsheet className="w-3 h-3" />
                            )}
                            <span>{exportingItemKey === prod.productKey ? "Exporting..." : "Export Excel"}</span>
                          </button>
                        </div>
                      </div>

                      {/* Product Expanded Line & Machine Matrix Table */}
                      {isExpanded && (
                        <div className="border-t border-slate-200">
                          <div className="bg-slate-100/80 px-3 py-1.5 border-b border-slate-200 flex items-center justify-between text-xs font-semibold text-slate-700">
                            <span className="flex items-center gap-1.5">
                              <Cpu className="w-3.5 h-3.5 text-blue-600" />
                              <span>
                                {productMatrixView === "category"
                                  ? `Category Groups (${prod.categoryGroups.length}) · ${prod.matrix.length} Machine Allocations`
                                  : productMatrixView === "operation"
                                    ? `Operation Groups (${prod.operationGroups.length}) · ${prod.matrix.length} Machine Allocations`
                                    : `Machine Allocations (${prod.matrix.length})`}
                              </span>
                            </span>
                            <button
                              type="button"
                              disabled={exportingItemKey === prod.productKey}
                              onClick={(e) => handleExportItemTraceability(e, prod)}
                              className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-bold text-emerald-800 bg-emerald-100 hover:bg-emerald-200 disabled:opacity-60 border border-emerald-300 rounded transition-colors cursor-pointer"
                              title={`Export multi-sheet Excel workbook for ${prod.productName}`}
                            >
                              {exportingItemKey === prod.productKey ? (
                                <Spinner size="xs" />
                              ) : (
                                <FileSpreadsheet className="w-3 h-3" />
                              )}
                              <span>{exportingItemKey === prod.productKey ? "Exporting..." : "Export Item Excel"}</span>
                            </button>
                          </div>
                          <div className="md:hidden divide-y divide-slate-200 bg-white">
                            {prod.matrix.length === 0 ? (
                              <div className="p-4 text-center text-xs text-slate-400 italic">
                                No machine runs recorded for this item.
                              </div>
                            ) : (
                              prod.matrix.map((m, mIdx) => (
                                <div key={`${prod.productKey}_mob_${mIdx}`} className="p-3 space-y-2">
                                  <div className="flex items-start justify-between gap-2">
                                    <div className="min-w-0">
                                      <button
                                        type="button"
                                        onClick={() => handleSelectAnalyticsMachine(m.machineId)}
                                        className="text-sm font-extrabold text-blue-600 hover:text-blue-800 inline-flex items-center gap-1 text-left cursor-pointer"
                                      >
                                        <span className="truncate">{m.machineName}</span>
                                        <ExternalLink className="w-3.5 h-3.5 shrink-0 opacity-70" />
                                      </button>
                                      <div className="text-[11px] text-slate-600 flex flex-wrap items-center gap-1.5 mt-0.5">
                                        <span className="font-semibold text-slate-800">{m.line}</span>
                                        <span>·</span>
                                        <span>{m.operation}</span>
                                        {m.isTempMachine && (
                                          <span className="px-1.5 py-0.2 rounded bg-amber-100 text-amber-800 text-[10px] font-bold">
                                            TEMP
                                          </span>
                                        )}
                                        {m.splitRunsCount > 0 && (
                                          <span className="px-1.5 py-0.2 rounded bg-purple-100 text-purple-800 text-[10px] font-bold">
                                            Split ({m.runNos.join(",")})
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                    <span
                                      className={`px-2 py-0.5 rounded text-xs font-black border shrink-0 ${getOeeBadgeClass(
                                        m.metrics.oeePct
                                      )}`}
                                    >
                                      {m.metrics.oeePct}%
                                    </span>
                                  </div>

                                  <div className="grid grid-cols-3 gap-1.5 text-center font-mono text-[11px]">
                                    <div className="p-1.5 rounded bg-slate-50 border border-slate-200">
                                      <div className="text-[9px] font-sans text-slate-500 uppercase">Act / Target</div>
                                      <div className="font-bold text-slate-900">
                                        {m.actualOutput} / {m.stdOutput}
                                      </div>
                                    </div>
                                    <div className="p-1.5 rounded bg-emerald-50/70 border border-emerald-200">
                                      <div className="text-[9px] font-sans text-emerald-700 uppercase">Good</div>
                                      <div className="font-bold text-emerald-800">{m.goodOutput}</div>
                                    </div>
                                    <div className="p-1.5 rounded bg-rose-50/70 border border-rose-200">
                                      <div className="text-[9px] font-sans text-rose-700 uppercase">Downtime</div>
                                      <div className={`font-bold ${TOTAL_DOWNTIME_THEME.textClass}`}>
                                        {m.breakdownMinutes}m
                                      </div>
                                    </div>
                                  </div>

                                  <div className="grid grid-cols-3 gap-1.5 text-[11px] font-mono">
                                    <div className={`px-2 py-1 rounded border text-center ${OEE_METRIC_COLORS.availability.badgeClass}`}>
                                      A: {m.metrics.availabilityPct}%
                                    </div>
                                    <div className="px-2 py-1 rounded border border-violet-200 bg-violet-50 text-violet-800 font-bold text-center">
                                      P: {m.metrics.productivityPctDisplay !== null ? `${m.metrics.productivityPctDisplay}%` : "–"}
                                    </div>
                                    <div className={`px-2 py-1 rounded border text-center ${OEE_METRIC_COLORS.quality.badgeClass}`}>
                                      Q: {m.metrics.qualityPct}%
                                    </div>
                                  </div>
                                </div>
                              ))
                            )}
                          </div>

                          <div className="hidden md:block overflow-x-auto">
                            {productMatrixView === "category" ? (
                              <table className="w-full text-xs text-left">
                                <thead className="bg-slate-900 text-slate-100 uppercase text-[10px] font-semibold">
                                  <tr>
                                    <th className="px-3 py-2">Category / Machine</th>
                                    <th className="px-3 py-2">Line</th>
                                    <th className="px-3 py-2">Operation</th>
                                    <th className="px-3 py-2 text-center">Runs</th>
                                    <th className="px-3 py-2 text-right">Actual / Target</th>
                                    <th className="px-3 py-2 text-right">Good</th>
                                    <th className="px-3 py-2 text-right">OT (m)</th>
                                    <th className="px-3 py-2 text-right">BD (m)</th>
                                    <th
                                      className={`px-3 py-2 text-right ${OEE_METRIC_COLORS.availability.darkHeaderClass}`}
                                    >
                                      Avail %
                                    </th>
                                    <th
                                      className={`px-3 py-2 text-right ${OEE_METRIC_COLORS.productivity.darkHeaderClass}`}
                                      title="Productivity % = (Actual × CT) / Available Time"
                                    >
                                      Prod %
                                    </th>
                                    <th
                                      className={`px-3 py-2 text-right ${OEE_METRIC_COLORS.quality.darkHeaderClass}`}
                                    >
                                      Qual %
                                    </th>
                                    <th className="px-3 py-2 text-right font-black">OEE %</th>
                                    <th className="px-3 py-2 text-center">Jump</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {prod.categoryGroups.length === 0 ? (
                                    <tr>
                                      <td colSpan={13} className="px-3 py-4 text-center text-slate-400 italic font-sans">
                                        No machine runs recorded for this item.
                                      </td>
                                    </tr>
                                  ) : (
                                    prod.categoryGroups.map((group) => (
                                      <React.Fragment key={group.categoryKey}>
                                        <tr className="bg-slate-100 border-t-2 border-slate-300 font-semibold text-slate-800">
                                          <td colSpan={3} className="px-3 py-2 font-sans">
                                            <div className="flex items-center gap-2 flex-wrap">
                                              <span className="font-bold text-slate-900">
                                                {group.categoryName}
                                              </span>
                                              <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-slate-200 text-slate-800">
                                                {group.machinesCount} {group.machinesCount === 1 ? "M/c" : "M/cs"}
                                              </span>
                                              <span className="text-[10px] font-medium text-slate-500">
                                                {group.runsCount} {group.runsCount === 1 ? "run" : "runs"}
                                              </span>
                                            </div>
                                          </td>
                                          <td className="px-3 py-2 text-center font-mono text-[11px] text-slate-700">
                                            {group.splitRunsCount > 0 ? (
                                              <span className="px-1.5 py-0.5 rounded bg-purple-100 text-purple-800 text-[10px] font-bold font-sans">
                                                Split ({group.splitRunsCount})
                                              </span>
                                            ) : (
                                              group.runsCount
                                            )}
                                          </td>
                                          <td className="px-3 py-2 text-right font-mono">
                                            <div className="font-bold text-slate-900">
                                              {group.actualOutput.toLocaleString()}{" "}
                                              <span className="text-slate-500 font-normal">
                                                / {group.stdOutput.toLocaleString()}
                                              </span>
                                            </div>
                                            <div className="text-[10px] text-slate-600 font-sans">
                                              {group.planAchievementPct}% Plan
                                            </div>
                                          </td>
                                          <td className="px-3 py-2 text-right font-mono text-emerald-700">
                                            {group.goodOutput.toLocaleString()}
                                          </td>
                                          <td className="px-3 py-2 text-right font-mono text-slate-700">
                                            {group.overtimeMinutes > 0 ? `+${group.overtimeMinutes}m` : "—"}
                                          </td>
                                          <td className={`px-3 py-2 text-right font-mono ${TOTAL_DOWNTIME_THEME.textClass}`}>
                                            {group.downtimeMinutes}m
                                          </td>
                                          <td
                                            className={`px-3 py-2 text-right font-mono ${OEE_METRIC_COLORS.availability.cellClass}`}
                                          >
                                            {group.availabilityPct}%
                                          </td>
                                          <td
                                            className="px-3 py-2 text-right font-mono tabular-nums"
                                            title={buildProductivityTooltip(group.actualOutput, group.metrics)}
                                          >
                                            {renderProdBadge(group.productivityPct)}
                                          </td>
                                          <td
                                            className={`px-3 py-2 text-right font-mono ${OEE_METRIC_COLORS.quality.cellClass}`}
                                          >
                                            {group.qualityPct}%
                                          </td>
                                          <td className="px-3 py-2 text-right font-mono font-black">
                                            <span
                                              className={`px-1.5 py-0.5 rounded text-[11px] font-extrabold border ${getOeeBadgeClass(
                                                group.oeePct
                                              )}`}
                                            >
                                              {group.oeePct}%
                                            </span>
                                          </td>
                                          <td className="px-3 py-2 text-center text-slate-400">—</td>
                                        </tr>

                                        {group.machines.map((m, mIdx) => (
                                          <tr
                                            key={`${group.categoryKey}_${m.machineId || m.machineName}_${m.line}_${mIdx}`}
                                            className="hover:bg-slate-50 border-t border-slate-200 transition-colors"
                                          >
                                            <td className="px-3 py-2 pl-6 font-sans">
                                              <div className="flex items-center gap-1.5 flex-wrap">
                                                <button
                                                  type="button"
                                                  onClick={() => handleSelectAnalyticsMachine(m.machineId)}
                                                  className="font-bold text-blue-600 hover:text-blue-800 hover:underline flex items-center gap-1 cursor-pointer"
                                                  title="View Machine Analytics Drilldown"
                                                >
                                                  <span>{m.machineName}</span>
                                                  <ExternalLink className="w-3 h-3 opacity-60" />
                                                </button>
                                                {m.isTempMachine && (
                                                  <span className="px-1 py-0.2 rounded bg-amber-100 text-amber-800 text-[10px] font-bold">
                                                    TEMP
                                                  </span>
                                                )}
                                              </div>
                                            </td>
                                            <td className="px-3 py-2 font-sans font-medium text-slate-700 whitespace-nowrap">
                                              {m.line}
                                            </td>
                                            <td className="px-3 py-2 font-sans text-slate-600">
                                              {m.operation}
                                            </td>
                                            <td className="px-3 py-2 text-center font-mono">
                                              {m.splitRunsCount > 0 ? (
                                                <span
                                                  className="px-1.5 py-0.5 rounded bg-purple-100 text-purple-800 text-[10px] font-bold font-sans"
                                                  title={
                                                    m.hasMergedDt
                                                      ? "Shift downtime allocated across split runs"
                                                      : "Split machine runs"
                                                  }
                                                >
                                                  Split ({m.runNos.join(",")})
                                                </span>
                                              ) : (
                                                <span className="text-slate-500">{m.runsCount || 1}</span>
                                              )}
                                            </td>
                                            <td className="px-3 py-2 text-right font-mono">
                                              <div className="font-bold text-slate-900">
                                                {m.actualOutput.toLocaleString()}{" "}
                                                <span className="text-slate-400 font-normal">
                                                  / {m.stdOutput.toLocaleString()}
                                                </span>
                                              </div>
                                              <div className="text-[10px] text-slate-500 font-sans">
                                                {m.planAchievementPct}% Plan
                                              </div>
                                            </td>
                                            <td className="px-3 py-2 text-right font-mono text-emerald-700 font-bold">
                                              {m.goodOutput.toLocaleString()}
                                            </td>
                                            <td className="px-3 py-2 text-right font-mono text-slate-600">
                                              {m.overtimeMinutes > 0 ? `+${m.overtimeMinutes}m` : "—"}
                                            </td>
                                            <td className={`px-3 py-2 text-right font-mono ${TOTAL_DOWNTIME_THEME.textClass}`}>
                                              {m.downtimeMinutes}m
                                            </td>
                                            <td
                                              className={`px-3 py-2 text-right font-mono ${OEE_METRIC_COLORS.availability.cellClass}`}
                                            >
                                              {m.availabilityPct}%
                                            </td>
                                            <td
                                              className="px-3 py-2 text-right font-mono tabular-nums"
                                              title={buildProductivityTooltip(m.actualOutput, m.metrics)}
                                            >
                                              {renderProdBadge(m.productivityPct)}
                                            </td>
                                            <td
                                              className={`px-3 py-2 text-right font-mono ${OEE_METRIC_COLORS.quality.cellClass}`}
                                            >
                                              {m.qualityPct}%
                                            </td>
                                            <td className="px-3 py-2 text-right font-mono font-black">
                                              <span
                                                className={`px-1.5 py-0.5 rounded text-[11px] font-extrabold border ${getOeeBadgeClass(
                                                  m.oeePct
                                                )}`}
                                              >
                                                {m.oeePct}%
                                              </span>
                                            </td>
                                            <td className="px-3 py-2 text-center font-sans">
                                              <button
                                                type="button"
                                                onClick={() => handleSelectAnalyticsMachine(m.machineId)}
                                                className="p-1 text-slate-400 hover:text-blue-600 transition-colors cursor-pointer"
                                                title="View Machine Analytics Drilldown"
                                              >
                                                <ExternalLink className="w-3.5 h-3.5" />
                                              </button>
                                            </td>
                                          </tr>
                                        ))}
                                      </React.Fragment>
                                    ))
                                  )}
                                </tbody>
                              </table>
                            ) : productMatrixView === "operation" ? (
                              <table className="w-full text-xs text-left">
                                <thead className="bg-slate-900 text-slate-100 uppercase text-[10px] font-semibold">
                                  <tr>
                                    <th className="px-3 py-2">Operation</th>
                                    <th className="px-3 py-2">Machine</th>
                                    <th className="px-3 py-2">Line</th>
                                    <th className="px-3 py-2 text-center">Runs</th>
                                    <th className="px-3 py-2 text-right">Actual / Target</th>
                                    <th className="px-3 py-2 text-right">BD (m)</th>
                                    <th
                                      className={`px-3 py-2 text-right ${OEE_METRIC_COLORS.availability.darkHeaderClass}`}
                                    >
                                      Avail %
                                    </th>
                                    <th
                                      className={`px-3 py-2 text-right ${OEE_METRIC_COLORS.productivity.darkHeaderClass}`}
                                      title="Productivity % = (Actual × CT) / Available Time"
                                    >
                                      Prod %
                                    </th>
                                    <th
                                      className={`px-3 py-2 text-right ${OEE_METRIC_COLORS.quality.darkHeaderClass}`}
                                    >
                                      Qual %
                                    </th>
                                    <th className="px-3 py-2 text-right font-black">OEE %</th>
                                    <th className="px-3 py-2 text-right font-bold text-sky-300">Op Combined Prod</th>
                                    <th className="px-3 py-2 text-center">Jump</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {prod.operationGroups.length === 0 ? (
                                    <tr>
                                      <td colSpan={12} className="px-3 py-4 text-center text-slate-400 italic font-sans">
                                        No machine operations recorded for this item.
                                      </td>
                                    </tr>
                                  ) : (
                                    prod.operationGroups.map((group, gIdx) =>
                                      group.machines.map((m, mIdx) => (
                                        <tr
                                          key={`${group.operationKey}_${m.machineId}_${m.line}_${mIdx}`}
                                          className={`hover:bg-slate-50 transition-colors ${
                                            gIdx > 0 && mIdx === 0
                                              ? "border-t-2 border-slate-300"
                                              : "border-t border-slate-200"
                                          }`}
                                        >
                                          {/* Operation Name with Rowspan */}
                                          {mIdx === 0 && (
                                            <td
                                              rowSpan={group.machines.length}
                                              className="px-3 py-2 font-sans font-semibold text-slate-800 align-top bg-slate-50/60 border-r border-slate-200"
                                            >
                                              <div className="flex items-start justify-between gap-1.5">
                                                <span className="font-bold text-slate-900">{group.operation}</span>
                                                <span
                                                  className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 ${
                                                    group.machinesCount > 1
                                                      ? "bg-indigo-100 text-indigo-800 border border-indigo-200"
                                                      : "bg-slate-200 text-slate-700"
                                                  }`}
                                                >
                                                  {group.machinesCount} {group.machinesCount === 1 ? "M/c" : "M/cs"}
                                                </span>
                                              </div>
                                            </td>
                                          )}

                                          {/* Machine Name & TEMP Badge */}
                                          <td className="px-3 py-2 font-sans">
                                            <div className="flex items-center gap-1.5 flex-wrap">
                                              <button
                                                type="button"
                                                onClick={() => handleSelectAnalyticsMachine(m.machineId)}
                                                className="font-bold text-blue-600 hover:text-blue-800 hover:underline flex items-center gap-1 cursor-pointer"
                                                title="View Machine Analytics Drilldown"
                                              >
                                                <span>{m.machineName}</span>
                                                <ExternalLink className="w-3 h-3 opacity-60" />
                                              </button>
                                              {m.isTempMachine && (
                                                <span className="px-1 py-0.2 rounded bg-amber-100 text-amber-800 text-[10px] font-bold">
                                                  TEMP
                                                </span>
                                              )}
                                            </div>
                                          </td>

                                          {/* Line */}
                                          <td className="px-3 py-2 font-sans font-medium text-slate-700 whitespace-nowrap">
                                            {m.line}
                                          </td>

                                          {/* Runs */}
                                          <td className="px-3 py-2 text-center font-mono">
                                            {m.splitRunsCount > 0 ? (
                                              <span
                                                className="px-1.5 py-0.5 rounded bg-purple-100 text-purple-800 text-[10px] font-bold font-sans"
                                                title={
                                                  m.hasMergedDt
                                                    ? "Shift downtime allocated across split runs"
                                                    : "Split machine runs"
                                                }
                                              >
                                                Split ({m.splitRunsCount})
                                              </span>
                                            ) : (
                                              <span className="text-slate-400">{m.runsCount || 1}</span>
                                            )}
                                          </td>

                                          {/* Actual / Target with Plan % */}
                                          <td className="px-3 py-2 text-right font-mono">
                                            <div className="font-bold text-slate-900">
                                              {m.actualOutput.toLocaleString()}{" "}
                                              <span className="text-slate-400 font-normal">
                                                / {m.stdOutput.toLocaleString()}
                                              </span>
                                            </div>
                                            <div className="text-[10px] text-slate-500 font-sans">
                                              {m.planAchievementPct}% Plan
                                            </div>
                                          </td>

                                          {/* Downtime (m) */}
                                          <td className={`px-3 py-2 text-right font-mono ${TOTAL_DOWNTIME_THEME.textClass}`}>
                                            {m.downtimeMinutes}m
                                          </td>

                                          {/* Avail % */}
                                          <td
                                            className={`px-3 py-2 text-right font-mono ${OEE_METRIC_COLORS.availability.cellClass}`}
                                          >
                                            {m.availabilityPct}%
                                          </td>

                                          {/* Prod % */}
                                          <td
                                            className="px-3 py-2 text-right font-mono tabular-nums"
                                            title={buildProductivityTooltip(m.actualOutput, m.metrics)}
                                          >
                                            {renderProdBadge(m.productivityPct)}
                                          </td>

                                          {/* Qual % */}
                                          <td
                                            className={`px-3 py-2 text-right font-mono ${OEE_METRIC_COLORS.quality.cellClass}`}
                                          >
                                            {m.qualityPct}%
                                          </td>

                                          {/* OEE % */}
                                          <td className="px-3 py-2 text-right font-mono font-black">
                                            <span
                                              className={`px-1.5 py-0.5 rounded text-[11px] font-extrabold border ${getOeeBadgeClass(
                                                m.oeePct
                                              )}`}
                                            >
                                              {m.oeePct}%
                                            </span>
                                          </td>

                                          {/* Op Combined Prod with Rowspan */}
                                          {mIdx === 0 && (
                                            <td
                                              rowSpan={group.machines.length}
                                              className="px-3 py-2 text-right bg-sky-50/50 align-middle border-l border-slate-200"
                                            >
                                              <div className="font-mono font-black text-slate-900 text-xs">
                                                {group.combinedActualOutput.toLocaleString()} pcs
                                              </div>
                                              <div className="text-[10px] text-slate-500 font-sans">
                                                Std: {group.combinedStdOutput.toLocaleString()} ·{" "}
                                                <span className="font-semibold text-slate-700">
                                                  {group.combinedPlanAchievementPct}%
                                                </span>
                                              </div>
                                              <div className="mt-0.5">
                                                <span
                                                  className={`inline-block px-1.5 py-0.2 rounded text-[10px] font-extrabold border ${getOeeBadgeClass(
                                                    group.combinedOeePct
                                                  )}`}
                                                  title={`Op A: ${group.combinedAvailabilityPct}% · P: ${group.combinedProductivityPct !== null ? `${group.combinedProductivityPct}%` : "–"} · Q: ${group.combinedQualityPct}%`}
                                                >
                                                  Op OEE: {group.combinedOeePct}%
                                                </span>
                                              </div>
                                            </td>
                                          )}

                                          {/* Jump Button */}
                                          <td className="px-3 py-2 text-center font-sans">
                                            <button
                                              type="button"
                                              onClick={() => handleSelectAnalyticsMachine(m.machineId)}
                                              className="p-1 text-slate-400 hover:text-blue-600 transition-colors cursor-pointer"
                                              title="View Machine Analytics Drilldown"
                                            >
                                              <ExternalLink className="w-3.5 h-3.5" />
                                            </button>
                                          </td>
                                        </tr>
                                      ))
                                    )
                                  )}
                                </tbody>
                              </table>
                            ) : (
                              <table className="w-full text-xs text-left">
                                <thead className="bg-slate-900 text-slate-100 uppercase text-[10px] font-semibold">
                                  <tr>
                                    <th className="px-3 py-2">Line</th>
                                    <th className="px-3 py-2">Machine</th>
                                    <th className="px-3 py-2">Operation</th>
                                    <th className="px-3 py-2 text-center">Runs</th>
                                    <th className="px-3 py-2 text-right">Target</th>
                                    <th className="px-3 py-2 text-right">Actual</th>
                                    <th className="px-3 py-2 text-right">Good</th>
                                    <th className="px-3 py-2 text-right">Downtime</th>
                                    <th
                                      className={`px-3 py-2 text-right ${OEE_METRIC_COLORS.availability.darkHeaderClass}`}
                                    >
                                      Avail %
                                    </th>
                                    <th
                                      className={`px-3 py-2 text-right ${OEE_METRIC_COLORS.productivity.darkHeaderClass}`}
                                      title="Productivity % = (Actual × CT) / Available Time"
                                    >
                                      Prod %
                                    </th>
                                    <th
                                      className={`px-3 py-2 text-right ${OEE_METRIC_COLORS.quality.darkHeaderClass}`}
                                    >
                                      Qual %
                                    </th>
                                    <th className="px-3 py-2 text-right font-black">OEE %</th>
                                    <th className="px-3 py-2 text-center">Jump</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100 font-mono">
                                  {prod.matrix.map((m, mIdx) => (
                                    <tr key={mIdx} className="hover:bg-slate-50 transition-colors">
                                      <td className="px-3 py-2 font-sans font-medium text-slate-700 whitespace-nowrap">
                                        {m.line}
                                      </td>
                                      <td className="px-3 py-2 font-sans">
                                        <div className="flex items-center gap-1.5 flex-wrap">
                                          <button
                                            type="button"
                                            onClick={() =>
                                              handleSelectAnalyticsMachine(m.machineId)
                                            }
                                            className="font-bold text-blue-600 hover:text-blue-800 hover:underline flex items-center gap-1 cursor-pointer"
                                            title="View Machine Analytics Drilldown"
                                          >
                                            <span>{m.machineName}</span>
                                            <ExternalLink className="w-3 h-3 opacity-60" />
                                          </button>
                                          {m.isTempMachine && (
                                            <span className="px-1 py-0.2 rounded bg-amber-100 text-amber-800 text-[10px] font-bold">
                                              TEMP
                                            </span>
                                          )}
                                        </div>
                                      </td>
                                      <td className="px-3 py-2 font-sans text-slate-600">{m.operation}</td>
                                      <td className="px-3 py-2 text-center">
                                        {m.splitRunsCount > 0 ? (
                                          <span
                                            className="px-1.5 py-0.5 rounded bg-purple-100 text-purple-800 text-[10px] font-bold"
                                            title={
                                              m.hasMergedDt
                                                ? "Shift downtime allocated across split runs"
                                                : "Split machine runs"
                                            }
                                          >
                                            Split ({m.runNos.join(",")})
                                          </span>
                                        ) : (
                                          <span className="text-slate-400">1</span>
                                        )}
                                      </td>
                                      <td className="px-3 py-2 text-right text-slate-600">{m.stdOutput}</td>
                                      <td className="px-3 py-2 text-right font-bold text-slate-900">{m.actualOutput}</td>
                                      <td className="px-3 py-2 text-right text-emerald-700 font-bold">{m.goodOutput}</td>
                                      <td className={`px-3 py-2 text-right ${TOTAL_DOWNTIME_THEME.textClass}`}>{m.breakdownMinutes}m</td>
                                      <td
                                        className={`px-3 py-2 text-right ${OEE_METRIC_COLORS.availability.cellClass}`}
                                      >
                                        {m.metrics.availabilityPct}%
                                      </td>
                                      <td
                                        className="px-3 py-2 text-right tabular-nums"
                                        title={buildProductivityTooltip(m.actualOutput, m.metrics)}
                                      >
                                        {renderProdBadge(m.metrics.productivityPctDisplay)}
                                      </td>
                                      <td
                                        className={`px-3 py-2 text-right ${OEE_METRIC_COLORS.quality.cellClass}`}
                                      >
                                        {m.metrics.qualityPct}%
                                      </td>
                                      <td className="px-3 py-2 text-right font-black">
                                        <span
                                          className={`px-1.5 py-0.5 rounded text-[11px] font-extrabold border ${getOeeBadgeClass(
                                            m.metrics.oeePct
                                          )}`}
                                        >
                                          {m.metrics.oeePct}%
                                        </span>
                                      </td>
                                      <td className="px-3 py-2 text-center font-sans">
                                        <button
                                          type="button"
                                          onClick={() =>
                                            handleSelectAnalyticsMachine(m.machineId)
                                          }
                                          className="p-1 text-slate-400 hover:text-blue-600 transition-colors cursor-pointer"
                                          title="View Machine Analytics Drilldown"
                                        >
                                          <ExternalLink className="w-3.5 h-3.5" />
                                        </button>
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* TAB 2: BY LINE */}
        {activeTab === "line" && (
          <div className="p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Production Line Performance & OEE Comparison</h3>
                <p className="text-xs text-slate-500">
                  Line-by-line efficiency, downtime, and item breakdown across the selected period.
                </p>
              </div>
              <button
                type="button"
                disabled={lineRollups.length === 0 || isExportingTab}
                onClick={() => handleExportActiveTab("line")}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-white bg-emerald-700 hover:bg-emerald-600 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg shadow-2xs transition-colors cursor-pointer"
                title="Export Line Performance Matrix to Excel"
              >
                {isExportingTab ? (
                  <Spinner size="xs" />
                ) : (
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                )}
                <span>{isExportingTab ? "Exporting..." : "Export"}</span>
              </button>
            </div>

            <div className="md:hidden space-y-2.5">
              {lineRollups.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500 bg-slate-50 rounded-lg border border-dashed border-slate-300">
                  No line data for current filters.
                </div>
              ) : (
                lineRollups.map((l) => (
                  <div
                    key={`mob_line_${l.line}`}
                    className="p-3 rounded-xl border border-slate-200 bg-white shadow-2xs space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <h4 className="text-sm font-extrabold text-slate-900">{l.line}</h4>
                          {l.metrics.totalOvertimeMinutes > 0 && (
                            <span className="px-1.5 py-0.2 rounded bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-mono font-bold">
                              +{l.metrics.totalOvertimeMinutes}m OT
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-500 mt-0.5">
                          {l.machineCount} machines ({l.permMachineCount} perm / {l.tempMachineCount} temp)
                        </p>
                      </div>
                      <span
                        className={`px-2 py-0.5 rounded text-xs font-black border shrink-0 ${getOeeBadgeClass(
                          l.metrics.oeePct
                        )}`}
                      >
                        {l.metrics.oeePct}%
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-1.5 text-center font-mono text-[11px]">
                      <div className="p-1.5 rounded bg-emerald-50 border border-emerald-200">
                        <div className="text-[9px] font-sans text-emerald-700 uppercase">Pre-QC</div>
                        <div className="font-extrabold text-emerald-800">
                          {(l.preQcProduction ?? l.finishedProduction ?? 0).toLocaleString()}
                        </div>
                      </div>
                      <div className="p-1.5 rounded bg-slate-50 border border-slate-200">
                        <div className="text-[9px] font-sans text-slate-500 uppercase">Act / Std</div>
                        <div className="font-bold text-slate-900">
                          {l.metrics.totalActual.toLocaleString()} / {l.metrics.totalStd.toLocaleString()}
                        </div>
                      </div>
                      <div className="p-1.5 rounded bg-rose-50 border border-rose-200">
                        <div className="text-[9px] font-sans text-rose-700 uppercase">BD Mins</div>
                        <div className={`font-bold ${TOTAL_DOWNTIME_THEME.textClass}`}>
                          {l.metrics.downtimeMinutes}m
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-1.5 text-[11px] font-mono">
                      <div className={`px-2 py-1 rounded border text-center ${OEE_METRIC_COLORS.availability.badgeClass}`}>
                        A: {l.metrics.availabilityPct}%
                      </div>
                      <div className="px-2 py-1 rounded border border-violet-200 bg-violet-50 text-violet-800 font-bold text-center">
                        P: {l.metrics.productivityPctDisplay !== null ? `${l.metrics.productivityPctDisplay}%` : "–"}
                      </div>
                      <div className={`px-2 py-1 rounded border text-center ${OEE_METRIC_COLORS.quality.badgeClass}`}>
                        Q: {l.metrics.qualityPct}%
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="hidden md:block overflow-x-auto overflow-y-auto max-h-[68vh] border border-slate-200 rounded-lg">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-900 text-slate-100 uppercase text-[10px] font-semibold sticky top-0 z-20 shadow-xs">
                  <tr>
                    <th className="px-3 py-2.5">Line Name</th>
                    <th className="px-3 py-2.5 text-center">Machines (Perm / Temp)</th>
                    <th className="px-3 py-2.5 text-right">Target (Std)</th>
                    <th className="px-3 py-2.5 text-right">Actual Output</th>
                    <th className="px-3 py-2.5 text-right">Good Output</th>
                    <th className="px-3 py-2.5 text-right text-emerald-400" title="Authoritative Total Production (Pre-QC - 100% Assumed Passed)">Total Prod (Pre-QC)</th>
                    <th className="px-3 py-2.5 text-right">Downtime</th>
                    <th
                      className={`px-3 py-2.5 text-right ${OEE_METRIC_COLORS.availability.darkHeaderClass}`}
                    >
                      Availability
                    </th>
                    <th
                      className={`px-3 py-2.5 text-right ${OEE_METRIC_COLORS.productivity.darkHeaderClass}`}
                      title="Productivity % = (Actual × CT) / Available Time (Working Mins − Power − Break Down)"
                    >
                      Productivity
                    </th>
                    <th
                      className={`px-3 py-2.5 text-right ${OEE_METRIC_COLORS.quality.darkHeaderClass}`}
                    >
                      Quality
                    </th>
                    <th className="px-3 py-2.5 text-right font-black">Line OEE</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono">
                  {lineRollups.map((l) => (
                    <tr key={l.line} className="hover:bg-slate-50">
                      <td className="px-3 py-2 font-sans font-bold text-slate-900 whitespace-nowrap">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span>{l.line}</span>
                          {l.metrics.totalOvertimeMinutes > 0 && (
                            <span className="px-1.5 py-0.2 rounded bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-mono font-bold">
                              +{l.metrics.totalOvertimeMinutes}m OT
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2 text-center font-sans text-slate-600">
                        {l.machineCount} total ({l.permMachineCount} perm / {l.tempMachineCount} temp)
                      </td>
                      <td className="px-3 py-2 text-right text-slate-600">{l.metrics.totalStd.toLocaleString()}</td>
                      <td className="px-3 py-2 text-right font-bold text-slate-900">
                        {l.metrics.totalActual.toLocaleString()}
                      </td>
                      <td className="px-3 py-2 text-right text-emerald-700 font-bold">
                        {l.metrics.goodOutput.toLocaleString()}
                      </td>
                      <td className="px-3 py-2 text-right text-emerald-700 font-black bg-emerald-50/50">
                        {(l.preQcProduction ?? l.finishedProduction ?? 0).toLocaleString()}
                      </td>
                      <td className={`px-3 py-2 text-right ${TOTAL_DOWNTIME_THEME.textClass}`}>{l.metrics.downtimeMinutes}m</td>
                      <td className={`px-3 py-2 text-right ${OEE_METRIC_COLORS.availability.cellClass}`}>
                        {l.metrics.availabilityPct}%
                      </td>
                      <td
                        className="px-3 py-2 text-right tabular-nums"
                        title={buildProductivityTooltip(l.metrics.totalActual, l.metrics)}
                      >
                        {renderProdBadge(l.metrics.productivityPctDisplay)}
                      </td>
                      <td className={`px-3 py-2 text-right ${OEE_METRIC_COLORS.quality.cellClass}`}>
                        {l.metrics.qualityPct}%
                      </td>
                      <td className="px-3 py-2 text-right">
                        <span
                          className={`px-2 py-0.5 rounded text-xs font-black border ${getOeeBadgeClass(
                            l.metrics.oeePct
                          )}`}
                        >
                          {l.metrics.oeePct}%
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 3: BY SHIFT */}
        {activeTab === "shift" && (
          <div className="p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Shift-Wise Efficiency & OEE Comparison</h3>
                <p className="text-xs text-slate-500">
                  Analysis across Shift A, Shift B, and Shift C. Click any shift row to inspect day-by-day shift sheets.
                </p>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                {shiftRollups.length > 0 && (
                  <div className="inline-flex items-center gap-1 bg-slate-100 border border-slate-200 p-0.5 rounded">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedShiftKeys(new Set(shiftRollups.map((s) => s.shift)))
                      }
                      className="px-2 py-1 text-[11px] font-bold text-slate-700 hover:bg-white hover:text-slate-900 rounded transition-colors cursor-pointer"
                    >
                      Expand All
                    </button>
                    <button
                      type="button"
                      onClick={() => setExpandedShiftKeys(new Set())}
                      disabled={expandedShiftKeys.size === 0}
                      className="px-2 py-1 text-[11px] font-bold text-slate-700 hover:bg-white hover:text-slate-900 disabled:opacity-40 disabled:cursor-not-allowed rounded transition-colors cursor-pointer"
                    >
                      Collapse All
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  disabled={shiftRollups.length === 0 || isExportingTab}
                  onClick={() => handleExportActiveTab("shift")}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-white bg-emerald-700 hover:bg-emerald-600 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg shadow-2xs transition-colors cursor-pointer"
                  title="Export Shift Efficiency Matrix to Excel"
                >
                  {isExportingTab ? (
                    <Spinner size="xs" />
                  ) : (
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                  )}
                  <span>{isExportingTab ? "Exporting..." : "Export"}</span>
                </button>
              </div>
            </div>

            <div className="md:hidden space-y-2.5">
              {shiftRollups.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500 bg-slate-50 rounded-lg border border-dashed border-slate-300">
                  No shift data for current filters.
                </div>
              ) : (
                shiftRollups.map((s) => {
                  const isExpanded = expandedShiftKeys.has(s.shift);
                  return (
                    <div
                      key={`mob_shift_${s.shift}`}
                      className="rounded-xl border border-slate-200 bg-white shadow-2xs overflow-hidden"
                    >
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={() => toggleExpandShift(s.shift)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            toggleExpandShift(s.shift);
                          }
                        }}
                        className="p-3 space-y-2 cursor-pointer"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0">
                            {isExpanded ? (
                              <ChevronDown className="w-4 h-4 text-blue-600 shrink-0" />
                            ) : (
                              <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                            )}
                            <div className="min-w-0">
                              <h4 className="text-sm font-extrabold text-slate-900 truncate">
                                {s.shift}
                              </h4>
                              <p className="text-[11px] text-slate-500">
                                {s.machineCount} machines · {s.dailyEntries.length}{" "}
                                {s.dailyEntries.length === 1 ? "day" : "days"}
                              </p>
                            </div>
                          </div>
                          <span
                            className={`px-2 py-0.5 rounded text-xs font-black border shrink-0 ${getOeeBadgeClass(
                              s.metrics.oeePct
                            )}`}
                          >
                            {s.metrics.oeePct}%
                          </span>
                        </div>

                        <div className="grid grid-cols-3 gap-1.5 text-center font-mono text-[11px]">
                          <div className="p-1.5 rounded bg-emerald-50 border border-emerald-200">
                            <div className="text-[9px] font-sans text-emerald-700 uppercase">Pre-QC</div>
                            <div className="font-extrabold text-emerald-800">
                              {(s.preQcProduction ?? s.finishedProduction ?? 0).toLocaleString()}
                            </div>
                          </div>
                          <div className="p-1.5 rounded bg-slate-50 border border-slate-200">
                            <div className="text-[9px] font-sans text-slate-500 uppercase">Act / Std</div>
                            <div className="font-bold text-slate-900">
                              {s.metrics.totalActual.toLocaleString()} / {s.metrics.totalStd.toLocaleString()}
                            </div>
                          </div>
                          <div className="p-1.5 rounded bg-rose-50 border border-rose-200">
                            <div className="text-[9px] font-sans text-rose-700 uppercase">BD Mins</div>
                            <div className={`font-bold ${TOTAL_DOWNTIME_THEME.textClass}`}>
                              {s.metrics.downtimeMinutes}m
                            </div>
                          </div>
                        </div>

                        <div className="grid grid-cols-3 gap-1.5 text-[11px] font-mono">
                          <div className={`px-2 py-1 rounded border text-center ${OEE_METRIC_COLORS.availability.badgeClass}`}>
                            A: {s.metrics.availabilityPct}%
                          </div>
                          <div className="px-2 py-1 rounded border border-violet-200 bg-violet-50 text-violet-800 font-bold text-center">
                            P: {s.metrics.productivityPctDisplay !== null ? `${s.metrics.productivityPctDisplay}%` : "–"}
                          </div>
                          <div className={`px-2 py-1 rounded border text-center ${OEE_METRIC_COLORS.quality.badgeClass}`}>
                            Q: {s.metrics.qualityPct}%
                          </div>
                        </div>
                      </div>

                      {isExpanded && (
                        <div className="border-t border-slate-200 bg-slate-50 divide-y divide-slate-200">
                          {s.dailyEntries.length === 0 ? (
                            <div className="p-3 text-center text-xs text-slate-400 italic">
                              No daily shift records found.
                            </div>
                          ) : (
                            s.dailyEntries.map((entry) => (
                              <div
                                key={`${entry.date}_${entry.line}`}
                                className="p-2.5 flex items-center justify-between gap-2 text-xs"
                              >
                                <div className="min-w-0">
                                  <div className="font-mono font-bold text-slate-900">
                                    {entry.date} · {entry.line}
                                  </div>
                                  <div className="text-[11px] text-slate-600">
                                    Pre-QC:{" "}
                                    <strong className="text-emerald-700">
                                      {entry.qc.preQcProduction.toLocaleString()} pcs
                                    </strong>{" "}
                                    · OEE <strong>{entry.oeePct}%</strong>
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setShiftSheetModal({
                                      date: entry.date,
                                      shift: entry.shift,
                                      line: entry.line,
                                    })
                                  }
                                  className="min-h-[38px] px-2.5 py-1 rounded-lg bg-blue-50 text-blue-700 border border-blue-200 text-xs font-bold shrink-0 cursor-pointer"
                                >
                                  View Sheet
                                </button>
                              </div>
                            ))
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            <div className="hidden md:block overflow-x-auto overflow-y-auto max-h-[68vh] border border-slate-200 rounded-lg">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-900 text-slate-100 uppercase text-[10px] font-semibold sticky top-0 z-20 shadow-xs">
                  <tr>
                    <th className="px-3 py-2.5">Shift Name</th>
                    <th className="px-3 py-2.5 text-center">Active Machines</th>
                    <th className="px-3 py-2.5 text-right">Target (Std)</th>
                    <th className="px-3 py-2.5 text-right">Actual Output</th>
                    <th className="px-3 py-2.5 text-right">Good Output</th>
                    <th className="px-3 py-2.5 text-right text-emerald-400" title="Authoritative Total Production (Pre-QC - 100% Assumed Passed)">Total Prod (Pre-QC)</th>
                    <th className="px-3 py-2.5 text-right">Downtime</th>
                    <th
                      className={`px-3 py-2.5 text-right ${OEE_METRIC_COLORS.availability.darkHeaderClass}`}
                    >
                      Availability
                    </th>
                    <th
                      className={`px-3 py-2.5 text-right ${OEE_METRIC_COLORS.productivity.darkHeaderClass}`}
                      title="Productivity % = (Actual × CT) / Available Time (Working Mins − Power − Break Down)"
                    >
                      Productivity
                    </th>
                    <th
                      className={`px-3 py-2.5 text-right ${OEE_METRIC_COLORS.quality.darkHeaderClass}`}
                    >
                      Quality
                    </th>
                    <th className="px-3 py-2.5 text-right font-black">Shift OEE</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono">
                  {shiftRollups.map((s) => {
                    const isExpanded = expandedShiftKeys.has(s.shift);
                    return (
                      <React.Fragment key={s.shift}>
                        <tr
                          onClick={() => toggleExpandShift(s.shift)}
                          className={`cursor-pointer transition-colors ${
                            isExpanded ? "bg-sky-50/50" : "hover:bg-slate-50"
                          }`}
                        >
                          <td className="px-3 py-2 font-sans font-bold text-slate-900 whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              {isExpanded ? (
                                <ChevronDown className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                              ) : (
                                <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                              )}
                              <span>{s.shift}</span>
                              <span className="text-[10px] font-normal text-slate-400">
                                ({s.dailyEntries.length} {s.dailyEntries.length === 1 ? "day" : "days"})
                              </span>
                              {s.metrics.totalOvertimeMinutes > 0 && (
                                <span className="px-1.5 py-0.2 rounded bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-mono font-bold">
                                  +{s.metrics.totalOvertimeMinutes}m OT
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-3 py-2 text-center font-sans text-slate-600">{s.machineCount}</td>
                          <td className="px-3 py-2 text-right text-slate-600">{s.metrics.totalStd.toLocaleString()}</td>
                          <td className="px-3 py-2 text-right font-bold text-slate-900">
                            {s.metrics.totalActual.toLocaleString()}
                          </td>
                          <td className="px-3 py-2 text-right text-emerald-700 font-bold">
                            {s.metrics.goodOutput.toLocaleString()}
                          </td>
                          <td className="px-3 py-2 text-right text-emerald-700 font-black bg-emerald-50/50">
                            {(s.preQcProduction ?? s.finishedProduction ?? 0).toLocaleString()}
                          </td>
                          <td className={`px-3 py-2 text-right ${TOTAL_DOWNTIME_THEME.textClass}`}>{s.metrics.downtimeMinutes}m</td>
                          <td className={`px-3 py-2 text-right ${OEE_METRIC_COLORS.availability.cellClass}`}>
                            {s.metrics.availabilityPct}%
                          </td>
                          <td
                            className="px-3 py-2 text-right tabular-nums"
                            title={buildProductivityTooltip(s.metrics.totalActual, s.metrics)}
                          >
                            {renderProdBadge(s.metrics.productivityPctDisplay)}
                          </td>
                          <td className={`px-3 py-2 text-right ${OEE_METRIC_COLORS.quality.cellClass}`}>
                            {s.metrics.qualityPct}%
                          </td>
                          <td className="px-3 py-2 text-right">
                            <span
                              className={`px-2 py-0.5 rounded text-xs font-black border ${getOeeBadgeClass(
                                s.metrics.oeePct
                              )}`}
                            >
                              {s.metrics.oeePct}%
                            </span>
                          </td>
                        </tr>

                        {isExpanded && (
                          <tr className="bg-slate-50/80">
                            <td colSpan={11} className="p-0 border-b border-slate-200 font-sans">
                              <div className="p-3 space-y-2">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="text-xs font-extrabold text-slate-800">
                                    {s.shift} — Day-by-Day Shift Breakdown ({s.dailyEntries.length} entries)
                                  </span>
                                  {isMachineOrOperatorScoped && (
                                    <span className="text-[10px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded">
                                      Pre-QC totals reflect full shift counts
                                    </span>
                                  )}
                                </div>

                                <div className="overflow-x-auto bg-white border border-slate-200 rounded-md shadow-2xs">
                                  <table className="w-full text-xs text-left">
                                    <thead className="bg-slate-800 text-slate-100 uppercase text-[10px] font-semibold">
                                      <tr>
                                        <th className="px-3 py-2">Date</th>
                                        <th className="px-3 py-2">Line</th>
                                        <th className="px-3 py-2 text-center">Machines</th>
                                        <th className="px-3 py-2 text-right text-emerald-300">Total Prod (Pre-QC)</th>
                                        <th className="px-3 py-2 text-right">Machine Ops (Act / Std)</th>
                                        <th className="px-3 py-2 text-right">Plan %</th>
                                        <th className="px-3 py-2 text-right">BD (m)</th>
                                        <th
                                          className={`px-3 py-2 text-right ${OEE_METRIC_COLORS.availability.darkHeaderClass}`}
                                        >
                                          Avail %
                                        </th>
                                        <th
                                          className={`px-3 py-2 text-right ${OEE_METRIC_COLORS.productivity.darkHeaderClass}`}
                                          title="Productivity % = (Actual × CT) / Available Time"
                                        >
                                          Prod %
                                        </th>
                                        <th
                                          className={`px-3 py-2 text-right ${OEE_METRIC_COLORS.quality.darkHeaderClass}`}
                                        >
                                          Qual %
                                        </th>
                                        <th className="px-3 py-2 text-right font-black">OEE %</th>
                                        <th className="px-3 py-2 text-center">Actions</th>
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-200">
                                      {s.dailyEntries.length === 0 ? (
                                        <tr>
                                          <td colSpan={12} className="px-3 py-4 text-center text-slate-400 italic">
                                            No daily shift records found for this shift.
                                          </td>
                                        </tr>
                                      ) : (
                                        s.dailyEntries.map((entry) => (
                                          <tr
                                            key={`${entry.date}_${entry.line}`}
                                            className="hover:bg-slate-50/80 transition-colors"
                                          >
                                            <td className="px-3 py-2 font-mono font-bold text-slate-900 whitespace-nowrap">
                                              {entry.date}
                                            </td>
                                            <td className="px-3 py-2 font-sans font-semibold text-slate-700 whitespace-nowrap">
                                              {entry.line}
                                            </td>
                                            <td className="px-3 py-2 text-center font-mono text-slate-600">
                                              {entry.machinesCount}
                                            </td>
                                            <td className="px-3 py-2 text-right font-mono tabular-nums bg-emerald-50/40">
                                              {entry.qc.hasLoggedProduction ? (
                                                <span className="font-extrabold text-emerald-800">
                                                  {entry.qc.preQcProduction.toLocaleString()} pcs
                                                </span>
                                              ) : (
                                                <span className="text-slate-400 text-[11px] font-sans">
                                                  0 (Not Logged)
                                                </span>
                                              )}
                                            </td>
                                            <td className="px-3 py-2 text-right font-mono tabular-nums">
                                              <span className="font-bold text-slate-900">
                                                {entry.machineOpsActual.toLocaleString()}
                                              </span>{" "}
                                              <span className="text-slate-400">
                                                / {entry.machineOpsStd.toLocaleString()}
                                              </span>
                                            </td>
                                            <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-700">
                                              {entry.planAchievementPct}%
                                            </td>
                                            <td className={`px-3 py-2 text-right font-mono tabular-nums ${TOTAL_DOWNTIME_THEME.textClass}`}>
                                              {entry.downtimeMinutes}m
                                            </td>
                                            <td
                                              className={`px-3 py-2 text-right font-mono tabular-nums ${OEE_METRIC_COLORS.availability.cellClass}`}
                                            >
                                              {entry.availabilityPct}%
                                            </td>
                                            <td
                                              className="px-3 py-2 text-right font-mono tabular-nums"
                                              title={buildProductivityTooltip(entry.machineOpsActual, entry.metrics)}
                                            >
                                              {renderProdBadge(entry.productivityPct)}
                                            </td>
                                            <td
                                              className={`px-3 py-2 text-right font-mono tabular-nums ${OEE_METRIC_COLORS.quality.cellClass}`}
                                            >
                                              {entry.qualityPct}%
                                            </td>
                                            <td className="px-3 py-2 text-right font-mono tabular-nums">
                                              <span
                                                className={`px-1.5 py-0.5 rounded text-[11px] font-extrabold border ${getOeeBadgeClass(
                                                  entry.oeePct
                                                )}`}
                                              >
                                                {entry.oeePct}%
                                              </span>
                                            </td>
                                            <td className="px-3 py-2 text-center whitespace-nowrap">
                                              <div className="inline-flex items-center gap-1">
                                                <button
                                                  type="button"
                                                  onClick={(e) => {
                                                    e.stopPropagation();
                                                    setShiftSheetModal({
                                                      date: entry.date,
                                                      shift: entry.shift,
                                                      line: entry.line,
                                                    });
                                                  }}
                                                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded transition-colors cursor-pointer"
                                                  title="Inspect full Daily Shift Sheet layout"
                                                >
                                                  <FileText className="w-3 h-3" />
                                                  <span>View Shift Sheet</span>
                                                </button>
                                                {onOpenShiftSheet && (
                                                  <button
                                                    type="button"
                                                    onClick={(e) => {
                                                      e.stopPropagation();
                                                      onOpenShiftSheet(entry.date, entry.shift, entry.line);
                                                    }}
                                                    className="inline-flex items-center gap-0.5 px-1.5 py-1 text-[11px] font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded transition-colors cursor-pointer"
                                                    title="Jump to editable Daily Shift Sheet tab"
                                                  >
                                                    <span>Open</span>
                                                    <ExternalLink className="w-2.5 h-2.5" />
                                                  </button>
                                                )}
                                              </div>
                                            </td>
                                          </tr>
                                        ))
                                      )}
                                    </tbody>
                                  </table>
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 4: BY DAY / WEEK */}
        {activeTab === "period" && (
          <div className="p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Chronological Manufacturing Trends</h3>
                <p className="text-xs text-slate-500">
                  {periodGranularity === "day"
                    ? "Track day-by-day output and OEE. Click any date row to expand its Shift A / B / C × Item breakdown."
                    : "Track weekly manufacturing output and OEE progression."}
                </p>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                {periodGranularity === "day" && periodRollups.length > 0 && (
                  <div className="inline-flex items-center gap-1 bg-slate-100 border border-slate-200 p-0.5 rounded">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedTrendDates(new Set(periodRollups.map((p) => p.periodKey)))
                      }
                      className="px-2 py-1 text-[11px] font-bold text-slate-700 hover:bg-white hover:text-slate-900 rounded transition-colors cursor-pointer"
                    >
                      Expand All
                    </button>
                    <button
                      type="button"
                      onClick={() => setExpandedTrendDates(new Set())}
                      disabled={expandedTrendDates.size === 0}
                      className="px-2 py-1 text-[11px] font-bold text-slate-700 hover:bg-white hover:text-slate-900 disabled:opacity-40 disabled:cursor-not-allowed rounded transition-colors cursor-pointer"
                    >
                      Collapse All
                    </button>
                  </div>
                )}
                <div className="flex items-center gap-1 bg-slate-100 p-1 rounded">
                  <button
                    type="button"
                    onClick={() => handleChangePeriodGranularity("day")}
                    className={`px-3 py-1 text-xs font-bold rounded cursor-pointer transition-colors ${
                      periodGranularity === "day"
                        ? "bg-white text-slate-900 shadow-2xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Daily View
                  </button>
                  <button
                    type="button"
                    onClick={() => handleChangePeriodGranularity("week")}
                    className={`px-3 py-1 text-xs font-bold rounded cursor-pointer transition-colors ${
                      periodGranularity === "week"
                        ? "bg-white text-slate-900 shadow-2xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Weekly View
                  </button>
                </div>
                <button
                  type="button"
                  disabled={periodRollups.length === 0 || isExportingTab}
                  onClick={() => handleExportActiveTab("period")}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-white bg-emerald-700 hover:bg-emerald-600 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg shadow-2xs transition-colors cursor-pointer"
                  title={`Export ${periodGranularity === "week" ? "Weekly" : "Daily"} Manufacturing Matrix to Excel`}
                >
                  {isExportingTab ? (
                    <Spinner size="xs" />
                  ) : (
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                  )}
                  <span>{isExportingTab ? "Exporting..." : "Export"}</span>
                </button>
              </div>
            </div>

            <div className="md:hidden space-y-2.5">
              {periodRollups.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500 bg-slate-50 rounded-lg border border-dashed border-slate-300">
                  No period data for current filters.
                </div>
              ) : (
                periodRollups.map((p) => {
                  const isDayMode = periodGranularity === "day";
                  const isExpanded = isDayMode && expandedTrendDates.has(p.periodKey);
                  return (
                    <div
                      key={`mob_period_${p.periodKey}`}
                      className="rounded-xl border border-slate-200 bg-white shadow-2xs overflow-hidden"
                    >
                      <div
                        onClick={isDayMode ? () => toggleExpandTrendDate(p.periodKey) : undefined}
                        className={`p-3 space-y-2 ${isDayMode ? "cursor-pointer" : ""}`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0">
                            {isDayMode &&
                              (isExpanded ? (
                                <ChevronDown className="w-4 h-4 text-blue-600 shrink-0" />
                              ) : (
                                <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                              ))}
                            <div className="min-w-0">
                              <h4 className="text-sm font-extrabold text-slate-900 truncate">
                                {p.periodLabel}
                              </h4>
                              <p className="text-[11px] text-slate-500 truncate">
                                {p.itemsProduced.length} items produced
                              </p>
                            </div>
                          </div>
                          <span
                            className={`px-2 py-0.5 rounded text-xs font-black border shrink-0 ${getOeeBadgeClass(
                              p.metrics.oeePct
                            )}`}
                          >
                            {p.metrics.oeePct}%
                          </span>
                        </div>

                        <div className="grid grid-cols-3 gap-1.5 text-center font-mono text-[11px]">
                          <div className="p-1.5 rounded bg-emerald-50 border border-emerald-200">
                            <div className="text-[9px] font-sans text-emerald-700 uppercase">Pre-QC</div>
                            <div className="font-extrabold text-emerald-800">
                              {(p.preQcProduction ?? p.finishedProduction ?? 0).toLocaleString()}
                            </div>
                          </div>
                          <div className="p-1.5 rounded bg-slate-50 border border-slate-200">
                            <div className="text-[9px] font-sans text-slate-500 uppercase">Act / Std</div>
                            <div className="font-bold text-slate-900">
                              {p.metrics.totalActual.toLocaleString()} / {p.metrics.totalStd.toLocaleString()}
                            </div>
                          </div>
                          <div className="p-1.5 rounded bg-rose-50 border border-rose-200">
                            <div className="text-[9px] font-sans text-rose-700 uppercase">BD Mins</div>
                            <div className={`font-bold ${TOTAL_DOWNTIME_THEME.textClass}`}>
                              {p.metrics.downtimeMinutes}m
                            </div>
                          </div>
                        </div>

                        <div className="grid grid-cols-3 gap-1.5 text-[11px] font-mono">
                          <div className={`px-2 py-1 rounded border text-center ${OEE_METRIC_COLORS.availability.badgeClass}`}>
                            A: {p.metrics.availabilityPct}%
                          </div>
                          <div className="px-2 py-1 rounded border border-violet-200 bg-violet-50 text-violet-800 font-bold text-center">
                            P: {p.metrics.productivityPctDisplay !== null ? `${p.metrics.productivityPctDisplay}%` : "–"}
                          </div>
                          <div className={`px-2 py-1 rounded border text-center ${OEE_METRIC_COLORS.quality.badgeClass}`}>
                            Q: {p.metrics.qualityPct}%
                          </div>
                        </div>
                      </div>

                      {isExpanded && (
                        <div className="border-t border-slate-200 bg-slate-50 p-2.5 space-y-2">
                          {p.shiftTotals.length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                              {p.shiftTotals.map((st) => (
                                <button
                                  key={st.shift}
                                  type="button"
                                  onClick={() =>
                                    setShiftSheetModal({
                                      date: p.periodKey,
                                      shift: st.shift,
                                      line: selectedLines.length === 1 ? selectedLines[0] : undefined,
                                    })
                                  }
                                  className="px-2 py-1 rounded-lg bg-white border border-slate-200 text-[11px] font-semibold text-slate-800 cursor-pointer"
                                >
                                  {st.shiftShortLabel}:{" "}
                                  <strong className="text-emerald-700">
                                    {st.preQcProduction.toLocaleString()} pcs
                                  </strong>{" "}
                                  · {st.oeePct}%
                                </button>
                              ))}
                            </div>
                          )}
                          {p.itemShiftBreakdown.map((item) => (
                            <div
                              key={item.itemKey}
                              className="p-2 rounded-lg bg-white border border-slate-200 text-xs space-y-1"
                            >
                              <div className="font-bold text-slate-900">
                                {item.itemName}
                              </div>
                              <div className="text-[11px] text-slate-600">
                                Day Pre-QC:{" "}
                                <strong className="text-emerald-700 font-mono">
                                  {item.dayQc.preQcProduction.toLocaleString()} pcs
                                </strong>{" "}
                                · Machine Ops:{" "}
                                <strong className="font-mono">
                                  {item.dayMachineOpsActual.toLocaleString()}
                                </strong>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            <div className="hidden md:block overflow-x-auto overflow-y-auto max-h-[68vh] border border-slate-200 rounded-lg">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-900 text-slate-100 uppercase text-[10px] font-semibold sticky top-0 z-20 shadow-xs">
                  <tr>
                    <th className="px-3 py-2.5">
                      {periodGranularity === "day" ? "Date" : "ISO Week Range"}
                    </th>
                    <th className="px-3 py-2.5">Items Produced</th>
                    <th className="px-3 py-2.5 text-right">Target (Std)</th>
                    <th className="px-3 py-2.5 text-right">Actual Output</th>
                    <th className="px-3 py-2.5 text-right">Good Output</th>
                    <th className="px-3 py-2.5 text-right text-emerald-400" title="Authoritative Total Production (Pre-QC - 100% Assumed Passed)">Total Prod (Pre-QC)</th>
                    <th className="px-3 py-2.5 text-right">Downtime</th>
                    <th
                      className={`px-3 py-2.5 text-right ${OEE_METRIC_COLORS.availability.darkHeaderClass}`}
                    >
                      Avail %
                    </th>
                    <th
                      className={`px-3 py-2.5 text-right ${OEE_METRIC_COLORS.productivity.darkHeaderClass}`}
                      title="Productivity % = (Actual × CT) / Available Time (Working Mins − Power − Break Down)"
                    >
                      Prod %
                    </th>
                    <th
                      className={`px-3 py-2.5 text-right ${OEE_METRIC_COLORS.quality.darkHeaderClass}`}
                    >
                      Qual %
                    </th>
                    <th className="px-3 py-2.5 text-right font-black">Period OEE</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono">
                  {periodRollups.map((p) => {
                    const isDayMode = periodGranularity === "day";
                    const isExpanded = isDayMode && expandedTrendDates.has(p.periodKey);

                    return (
                      <React.Fragment key={p.periodKey}>
                        <tr
                          onClick={isDayMode ? () => toggleExpandTrendDate(p.periodKey) : undefined}
                          className={`transition-colors ${
                            isDayMode
                              ? isExpanded
                                ? "bg-sky-50/50 cursor-pointer"
                                : "hover:bg-slate-50 cursor-pointer"
                              : "hover:bg-slate-50"
                          }`}
                        >
                          <td className="px-3 py-2 font-sans font-bold text-slate-900 whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              {isDayMode && (
                                <span className="text-slate-500">
                                  {isExpanded ? (
                                    <ChevronDown className="w-3.5 h-3.5 text-blue-600" />
                                  ) : (
                                    <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                                  )}
                                </span>
                              )}
                              <span>{p.periodLabel}</span>
                              {p.metrics.totalOvertimeMinutes > 0 && (
                                <span className="px-1.5 py-0.2 rounded bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-mono font-bold">
                                  +{p.metrics.totalOvertimeMinutes}m OT
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-3 py-2 font-sans">
                            <div className="flex flex-wrap gap-1 max-w-xs">
                              {p.itemsProduced.slice(0, 3).map((it) => (
                                <span
                                  key={it.itemId}
                                  className="px-1.5 py-0.5 rounded bg-slate-100 text-[10px] font-medium text-slate-700"
                                  title={`${it.itemName}: ${it.actualOutput} pcs`}
                                >
                                  {it.itemName}: {it.actualOutput}
                                </span>
                              ))}
                              {p.itemsProduced.length > 3 && (
                                <span className="text-[10px] text-slate-400">
                                  +{p.itemsProduced.length - 3} more
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-3 py-2 text-right text-slate-600">{p.metrics.totalStd.toLocaleString()}</td>
                          <td className="px-3 py-2 text-right font-bold text-slate-900">
                            {p.metrics.totalActual.toLocaleString()}
                          </td>
                          <td className="px-3 py-2 text-right text-emerald-700 font-bold">
                            {p.metrics.goodOutput.toLocaleString()}
                          </td>
                          <td className="px-3 py-2 text-right text-emerald-700 font-black bg-emerald-50/50">
                            {(p.preQcProduction ?? p.finishedProduction ?? 0).toLocaleString()}
                          </td>
                          <td className={`px-3 py-2 text-right ${TOTAL_DOWNTIME_THEME.textClass}`}>{p.metrics.downtimeMinutes}m</td>
                          <td className={`px-3 py-2 text-right ${OEE_METRIC_COLORS.availability.cellClass}`}>
                            {p.metrics.availabilityPct}%
                          </td>
                          <td
                            className="px-3 py-2 text-right tabular-nums"
                            title={buildProductivityTooltip(p.metrics.totalActual, p.metrics)}
                          >
                            {renderProdBadge(p.metrics.productivityPctDisplay)}
                          </td>
                          <td className={`px-3 py-2 text-right ${OEE_METRIC_COLORS.quality.cellClass}`}>
                            {p.metrics.qualityPct}%
                          </td>
                          <td className="px-3 py-2 text-right">
                            <span
                              className={`px-2 py-0.5 rounded text-xs font-black border ${getOeeBadgeClass(
                                p.metrics.oeePct
                              )}`}
                            >
                              {p.metrics.oeePct}%
                            </span>
                          </td>
                        </tr>

                        {isExpanded && (
                          <tr className="bg-slate-50/80">
                            <td colSpan={11} className="p-0 border-b border-slate-200 font-sans">
                              <div className="p-3 space-y-2.5">
                                {/* Mini Header Strip */}
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="text-xs font-extrabold text-slate-800">
                                      {p.periodLabel} — Shift-Wise Item Production
                                    </span>
                                    {isMachineOrOperatorScoped && (
                                      <span className="text-[10px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded">
                                        Pre-QC totals reflect full shift counts
                                      </span>
                                    )}
                                  </div>
                                  {p.shiftTotals.length > 0 && (
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      {p.shiftTotals.map((st) => (
                                        <span
                                          key={st.shift}
                                          title={`${st.shift} · OEE ${st.oeePct}%`}
                                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-slate-200 text-[11px] text-slate-700 shadow-2xs"
                                        >
                                          <span className="font-bold text-slate-900">
                                            {st.shiftShortLabel}:
                                          </span>
                                          <span className="font-mono font-bold text-emerald-700">
                                            {st.preQcProduction.toLocaleString()} pcs
                                          </span>
                                          <span className="text-slate-400">
                                            (Ops:{" "}
                                            <span className="font-mono font-semibold text-slate-700">
                                              {st.machineOpsActual.toLocaleString()}
                                            </span>
                                            )
                                          </span>
                                        </span>
                                      ))}
                                    </div>
                                  )}
                                </div>

                                {/* Nested Item x Shift Table */}
                                <div className="overflow-x-auto bg-white border border-slate-200 rounded-md shadow-2xs">
                                  <table className="w-full text-xs text-left">
                                    <thead className="bg-slate-800 text-slate-100 uppercase text-[10px] font-semibold">
                                      <tr>
                                        <th className="px-3 py-2">Item</th>
                                        <th className="px-3 py-2">Shift</th>
                                        <th className="px-3 py-2 text-right text-emerald-300">
                                          Total Prod (Pre-QC)
                                        </th>
                                        <th
                                          className="px-3 py-2 text-right text-emerald-300"
                                          title="Post-QC Passed qty (100% assumed if Pending QC)"
                                        >
                                          QC Passed
                                        </th>
                                        <th className="px-3 py-2 text-right">Machine Ops (Act / Std)</th>
                                        <th className="px-3 py-2 text-right">BD (m)</th>
                                        <th
                                          className={`px-3 py-2 text-right ${OEE_METRIC_COLORS.availability.darkHeaderClass}`}
                                        >
                                          Avail %
                                        </th>
                                        <th
                                          className={`px-3 py-2 text-right ${OEE_METRIC_COLORS.productivity.darkHeaderClass}`}
                                          title="Productivity % = (Actual × CT) / Available Time"
                                        >
                                          Prod %
                                        </th>
                                        <th
                                          className={`px-3 py-2 text-right ${OEE_METRIC_COLORS.quality.darkHeaderClass}`}
                                        >
                                          Qual %
                                        </th>
                                        <th className="px-3 py-2 text-right font-black">OEE %</th>
                                        <th className="px-3 py-2 text-center">Action</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {p.itemShiftBreakdown.length === 0 ? (
                                        <tr>
                                          <td
                                            colSpan={11}
                                            className="px-3 py-4 text-center text-slate-400 italic"
                                          >
                                            No item-level production or machine logs recorded for this date.
                                          </td>
                                        </tr>
                                      ) : (
                                        p.itemShiftBreakdown.map((item, itemIdx) =>
                                          item.shifts.map((shiftRow, idx) => (
                                            <tr
                                              key={`${item.itemKey}_${shiftRow.shift}`}
                                              className={`hover:bg-slate-50/80 transition-colors ${
                                                idx === 0 && itemIdx > 0
                                                  ? "border-t-2 border-slate-300"
                                                  : idx > 0
                                                  ? "border-t border-slate-200"
                                                  : ""
                                              }`}
                                            >
                                              {idx === 0 && (
                                                <td
                                                  rowSpan={item.shifts.length}
                                                  className="px-3 py-2 align-top bg-slate-50/60 border-r border-slate-200"
                                                >
                                                  <div className="flex items-center gap-1.5 flex-wrap">
                                                    <span className="font-bold text-slate-900">
                                                      {item.itemName}
                                                    </span>
                                                    {item.itemCode &&
                                                      item.itemCode.trim().toLowerCase() !==
                                                        item.itemName.trim().toLowerCase() && (
                                                        <span className="text-[10px] font-mono font-bold text-slate-600 bg-slate-200 px-1.5 py-0.5 rounded">
                                                          {item.itemCode}
                                                        </span>
                                                      )}
                                                  </div>
                                                  <div className="mt-1 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[10px] text-emerald-800 font-semibold">
                                                    <span>Day Pre-QC:</span>
                                                    <span className="font-mono font-bold tabular-nums">
                                                      {item.dayQc.preQcProduction.toLocaleString()} pcs
                                                    </span>
                                                    <span className="text-emerald-500">·</span>
                                                    <span>Ops:</span>
                                                    <span className="font-mono font-bold tabular-nums">
                                                      {item.dayMachineOpsActual.toLocaleString()}
                                                    </span>
                                                  </div>
                                                </td>
                                              )}

                                              <td className="px-3 py-2 whitespace-nowrap">
                                                <span
                                                  className="inline-flex items-center px-2 py-0.5 rounded bg-slate-100 border border-slate-200 text-[11px] font-bold text-slate-800"
                                                  title={shiftRow.shift}
                                                >
                                                  {shiftRow.shiftShortLabel}
                                                </span>
                                              </td>

                                              <td className="px-3 py-2 text-right font-mono tabular-nums bg-emerald-50/40">
                                                {shiftRow.qc.hasLoggedProduction ? (
                                                  <span className="font-extrabold text-emerald-800">
                                                    {shiftRow.qc.preQcProduction.toLocaleString()}
                                                  </span>
                                                ) : (
                                                  <span className="text-slate-400 text-[11px] font-sans">
                                                    0 (Not Logged)
                                                  </span>
                                                )}
                                              </td>

                                              <td className="px-3 py-2 text-right font-mono tabular-nums">
                                                <span
                                                  className={
                                                    shiftRow.qc.hasLoggedProduction
                                                      ? "font-bold text-emerald-700"
                                                      : "text-slate-400"
                                                  }
                                                >
                                                  {shiftRow.qc.qcPassed.toLocaleString()}
                                                </span>
                                              </td>

                                              <td className="px-3 py-2 text-right font-mono tabular-nums">
                                                {shiftRow.machineRunsCount > 0 ? (
                                                  <>
                                                    <div className="font-bold text-slate-900">
                                                      {shiftRow.machineOpsActual.toLocaleString()}{" "}
                                                      <span className="text-slate-400 font-normal">
                                                        / {shiftRow.machineOpsStd.toLocaleString()}
                                                      </span>
                                                    </div>
                                                    <div className="text-[10px] text-slate-500 font-sans">
                                                      {shiftRow.planAchievementPct}% Plan
                                                    </div>
                                                  </>
                                                ) : (
                                                  <span className="text-[11px] text-slate-400 font-sans">
                                                    No machine logs
                                                  </span>
                                                )}
                                              </td>

                                              <td className={`px-3 py-2 text-right font-mono tabular-nums ${TOTAL_DOWNTIME_THEME.textClass}`}>
                                                {shiftRow.machineRunsCount > 0
                                                  ? `${shiftRow.downtimeMinutes}m`
                                                  : "—"}
                                              </td>

                                              <td
                                                className={`px-3 py-2 text-right font-mono tabular-nums ${
                                                  shiftRow.machineRunsCount > 0
                                                    ? OEE_METRIC_COLORS.availability.cellClass
                                                    : "text-slate-400"
                                                }`}
                                              >
                                                {shiftRow.machineRunsCount > 0
                                                  ? `${shiftRow.availabilityPct}%`
                                                  : "—"}
                                              </td>

                                              <td
                                                className="px-3 py-2 text-right font-mono tabular-nums"
                                                title={
                                                  shiftRow.machineRunsCount > 0
                                                    ? buildProductivityTooltip(shiftRow.machineOpsActual, shiftRow.metrics)
                                                    : undefined
                                                }
                                              >
                                                {shiftRow.machineRunsCount > 0
                                                  ? renderProdBadge(shiftRow.productivityPct)
                                                  : "—"}
                                              </td>

                                              <td
                                                className={`px-3 py-2 text-right font-mono tabular-nums ${
                                                  shiftRow.machineRunsCount > 0
                                                    ? OEE_METRIC_COLORS.quality.cellClass
                                                    : "text-slate-400"
                                                }`}
                                              >
                                                {shiftRow.machineRunsCount > 0
                                                  ? `${shiftRow.qualityPct}%`
                                                  : "—"}
                                              </td>

                                              <td className="px-3 py-2 text-right font-mono tabular-nums">
                                                {shiftRow.machineRunsCount > 0 ? (
                                                  <span
                                                    className={`px-1.5 py-0.5 rounded text-[11px] font-extrabold border ${getOeeBadgeClass(
                                                      shiftRow.oeePct
                                                    )}`}
                                                  >
                                                    {shiftRow.oeePct}%
                                                  </span>
                                                ) : (
                                                  <span className="text-slate-400">—</span>
                                                )}
                                              </td>

                                              <td className="px-3 py-2 text-center whitespace-nowrap">
                                                <button
                                                  type="button"
                                                  onClick={(e) => {
                                                    e.stopPropagation();
                                                    setShiftSheetModal({
                                                      date: p.periodKey,
                                                      shift: shiftRow.shift,
                                                      line: selectedLines.length === 1 ? selectedLines[0] : undefined,
                                                    });
                                                  }}
                                                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded transition-colors cursor-pointer"
                                                  title={`View Daily Shift Sheet for ${formatDisplayDate(p.periodKey)} · ${shiftRow.shiftShortLabel}`}
                                                >
                                                  <FileText className="w-3 h-3" />
                                                  <span>View Shift Sheet</span>
                                                </button>
                                              </td>
                                            </tr>
                                          ))
                                        )
                                      )}
                                    </tbody>
                                  </table>
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 5: BY MACHINE */}
        {activeTab === "machine" && (
          <div className="p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Machine Performance &amp; Downtime</h3>
                <p className="text-xs text-slate-500">
                  OEE, output, and 9-category breakdown across machines. Click column headers to sort.
                </p>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                {/* OEE Overview vs Downtime Breakdown 2-Way Toggle */}
                <div className="inline-flex p-0.5 bg-slate-100 border border-slate-200 rounded-lg">
                  <button
                    type="button"
                    onClick={() => setMachineMatrixView("oee")}
                    className={`px-3 py-1.5 text-xs font-bold rounded-md transition-colors cursor-pointer ${
                      machineMatrixView === "oee"
                        ? "bg-white text-slate-900 shadow-2xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    OEE Overview
                  </button>
                  <button
                    type="button"
                    onClick={() => setMachineMatrixView("dt")}
                    className={`px-3 py-1.5 text-xs font-bold rounded-md transition-colors cursor-pointer ${
                      machineMatrixView === "dt"
                        ? "bg-rose-600 text-white shadow-2xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                    title="Show all 9 downtime categories per machine"
                  >
                    Downtime Breakdown
                  </button>
                </div>

                {/* Subtle Group by Line Toggle */}
                <button
                  type="button"
                  onClick={() =>
                    setMachineGroupBy(machineGroupBy === "line" ? "none" : "line")
                  }
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors cursor-pointer ${
                    machineGroupBy === "line"
                      ? "bg-slate-900 border-slate-900 text-white shadow-2xs"
                      : "bg-white border-slate-300 text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  Group by Line
                </button>

                <button
                  type="button"
                  disabled={machineRollups.length === 0 || isExportingTab}
                  onClick={() => handleExportActiveTab("machine")}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-white bg-emerald-700 hover:bg-emerald-600 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg shadow-2xs transition-colors cursor-pointer"
                  title={
                    machineMatrixView === "dt"
                      ? "Export Machine Downtime Breakdown to Excel"
                      : "Export Machine Performance to Excel"
                  }
                >
                  {isExportingTab ? (
                    <Spinner size="xs" />
                  ) : (
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                  )}
                  <span>{isExportingTab ? "Exporting..." : "Export"}</span>
                </button>
              </div>
            </div>

            <div className="md:hidden space-y-3">
              {groupedMachineMatrix.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500 bg-slate-50 rounded-lg border border-dashed border-slate-300">
                  No machine logs found for current filters.
                </div>
              ) : (
                groupedMachineMatrix.map((group) => (
                  <div key={`mob_grp_${group.groupKey}`} className="space-y-2">
                    {machineGroupBy !== "none" && (
                      <div className="px-3 py-2 rounded-lg bg-slate-100 border border-slate-300 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-extrabold text-slate-900 truncate">
                            {group.groupLabel}
                          </div>
                          <div className="text-[10px] text-slate-600">
                            {group.machinesCount} {group.machinesCount === 1 ? "Machine" : "Machines"}
                          </div>
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded text-xs font-black border shrink-0 ${getOeeBadgeClass(
                            group.metrics.oeePct
                          )}`}
                        >
                          {group.metrics.oeePct}%
                        </span>
                      </div>
                    )}

                    {group.machines.map((m) =>
                      machineMatrixView === "dt" ? (
                        <div
                          key={`mob_dt_${group.groupKey}_${m.machineId}_${m.line}`}
                          className="p-3 rounded-xl border border-slate-200 bg-white shadow-2xs space-y-2.5"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <button
                                type="button"
                                onClick={() => handleSelectAnalyticsMachine(m.machineId)}
                                className="text-sm font-extrabold text-blue-600 hover:text-blue-800 inline-flex items-center gap-1 text-left cursor-pointer"
                              >
                                <span className="truncate">{m.machineName}</span>
                                <ExternalLink className="w-3.5 h-3.5 shrink-0 opacity-70" />
                              </button>
                              <div className="text-[11px] text-slate-500 mt-0.5">
                                {m.line} · {m.metrics.rowCount} runs
                              </div>
                            </div>
                            <div className="text-right shrink-0">
                              <span
                                className={`px-2 py-0.5 rounded text-[11px] font-bold border ${getBdPctBadgeClass(
                                  m.breakdowns.bdPct
                                )}`}
                              >
                                {formatDtMinutes(m.breakdowns.totalBdMinutes)}m ({m.breakdowns.bdPct}%)
                              </span>
                            </div>
                          </div>

                          <div className="grid grid-cols-3 gap-1.5">
                            {MACHINE_DT_CATEGORIES.map((cat) => {
                              const val = m.breakdowns[cat.key];
                              const catColor = DT_CATEGORY_COLORS[cat.key];
                              return (
                                <div
                                  key={cat.key}
                                  className={`p-1.5 rounded border text-center ${
                                    val > 0 ? catColor.cellTintClass : "bg-slate-50 border-slate-200 text-slate-400"
                                  }`}
                                >
                                  <div className="text-[9px] font-bold uppercase truncate">
                                    {cat.label}
                                  </div>
                                  <div className="text-xs font-mono font-bold mt-0.5">
                                    {val > 0 ? `${formatDtMinutes(val)}m` : "–"}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      ) : (
                        <div
                          key={`mob_oee_${group.groupKey}_${m.machineId}_${m.line}`}
                          className="p-3 rounded-xl border border-slate-200 bg-white shadow-2xs space-y-2"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <button
                                type="button"
                                onClick={() => handleSelectAnalyticsMachine(m.machineId)}
                                className="text-sm font-extrabold text-blue-600 hover:text-blue-800 inline-flex items-center gap-1 text-left cursor-pointer"
                              >
                                <span className="truncate">{m.machineName}</span>
                                <ExternalLink className="w-3.5 h-3.5 shrink-0 opacity-70" />
                              </button>
                              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600 mt-0.5">
                                <span className="font-semibold">{m.line}</span>
                                {m.isTempMachine && (
                                  <span className="px-1 py-0.2 rounded bg-amber-100 text-amber-800 text-[10px] font-bold">
                                    TEMP
                                  </span>
                                )}
                                {m.metrics.totalOvertimeMinutes > 0 && (
                                  <span className="px-1 py-0.2 rounded bg-amber-100 text-amber-900 text-[10px] font-mono font-bold">
                                    +{m.metrics.totalOvertimeMinutes}m OT
                                  </span>
                                )}
                              </div>
                            </div>
                            <span
                              className={`px-2 py-0.5 rounded text-xs font-black border shrink-0 ${getOeeBadgeClass(
                                m.metrics.oeePct
                              )}`}
                            >
                              {m.metrics.oeePct}%
                            </span>
                          </div>

                          <div className="grid grid-cols-3 gap-1.5 text-center font-mono text-[11px]">
                            <div className="p-1.5 rounded bg-slate-50 border border-slate-200">
                              <div className="text-[9px] font-sans text-slate-500 uppercase">Act / Std</div>
                              <div className="font-bold text-slate-900">
                                {m.metrics.totalActual.toLocaleString()} / {m.metrics.totalStd.toLocaleString()}
                              </div>
                            </div>
                            <div className="p-1.5 rounded bg-emerald-50 border border-emerald-200">
                              <div className="text-[9px] font-sans text-emerald-700 uppercase">Good</div>
                              <div className="font-bold text-emerald-800">
                                {m.metrics.goodOutput.toLocaleString()}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => setMachineMatrixView("dt")}
                              className="p-1.5 rounded bg-rose-50 border border-rose-200 text-center cursor-pointer"
                            >
                              <div className="text-[9px] font-sans text-rose-700 uppercase">Downtime</div>
                              <div className={`font-bold ${TOTAL_DOWNTIME_THEME.textClass}`}>
                                {m.metrics.downtimeMinutes}m
                              </div>
                            </button>
                          </div>

                          <div className="grid grid-cols-3 gap-1.5 text-[11px] font-mono">
                            <div className={`px-2 py-1 rounded border text-center ${OEE_METRIC_COLORS.availability.badgeClass}`}>
                              A: {m.metrics.availabilityPct}%
                            </div>
                            <div className="px-2 py-1 rounded border border-violet-200 bg-violet-50 text-violet-800 font-bold text-center">
                              P: {m.productivityPct !== null ? `${m.productivityPct}%` : "–"}
                            </div>
                            <div className={`px-2 py-1 rounded border text-center ${OEE_METRIC_COLORS.quality.badgeClass}`}>
                              Q: {m.metrics.qualityPct}%
                            </div>
                          </div>
                        </div>
                      )
                    )}
                  </div>
                ))
              )}
            </div>

            <div className="hidden md:block overflow-x-auto overflow-y-auto max-h-[68vh] border border-slate-200 rounded-lg">
              {machineMatrixView === "dt" ? (
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-900 text-slate-100 uppercase text-[10px] font-semibold sticky top-0 z-20 shadow-xs">
                    <tr>
                      <th
                        onClick={() => handleMachineColumnSort("name")}
                        className="px-3 py-2.5 cursor-pointer hover:text-white select-none whitespace-nowrap"
                        title="Sort by Machine Name"
                      >
                        Machine{" "}
                        {machineSortKey === "name" && (
                          <span className="ml-0.5 text-sky-300">
                            {machineSortOrder === "asc" ? "↑" : "↓"}
                          </span>
                        )}
                      </th>
                      <th className="px-3 py-2.5 whitespace-nowrap">Line</th>
                      <th className="px-3 py-2.5 text-center whitespace-nowrap">Runs</th>
                      {MACHINE_DT_CATEGORIES.map((cat) => {
                        const isActiveSort = machineSortKey === cat.key;
                        const catColor = DT_CATEGORY_COLORS[cat.key];
                        return (
                          <th
                            key={cat.key}
                            onClick={() => handleMachineColumnSort(cat.key)}
                            className={`px-2.5 py-2.5 text-right cursor-pointer hover:brightness-110 select-none whitespace-nowrap border-l border-slate-800/40 ${catColor.headerClass}`}
                            title={`Sort by ${cat.label} downtime`}
                          >
                            {cat.label}
                            {isActiveSort && (
                              <span className="ml-1 text-white">
                                {machineSortOrder === "asc" ? "↑" : "↓"}
                              </span>
                            )}
                          </th>
                        );
                      })}
                      <th
                        onClick={() => handleMachineColumnSort("totalBd")}
                        className="px-3 py-2.5 text-right font-black cursor-pointer hover:text-white select-none whitespace-nowrap bg-slate-800/80"
                        title="Sort by Total Breakdown Minutes"
                      >
                        Total BD (m)
                        {(machineSortKey === "totalBd" || machineSortKey === "downtime") && (
                          <span className="ml-1 text-sky-300">
                            {machineSortOrder === "asc" ? "↑" : "↓"}
                          </span>
                        )}
                      </th>
                      <th
                        onClick={() => handleMachineColumnSort("bdPct")}
                        className="px-3 py-2.5 text-right cursor-pointer hover:text-white select-none whitespace-nowrap"
                        title="Sort by Breakdown %"
                      >
                        BD %
                        {machineSortKey === "bdPct" && (
                          <span className="ml-1 text-sky-300">
                            {machineSortOrder === "asc" ? "↑" : "↓"}
                          </span>
                        )}
                      </th>
                      <th className="px-3 py-2.5 text-center whitespace-nowrap">Top Cause</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono">
                    {groupedMachineMatrix.length === 0 ? (
                      <tr>
                        <td colSpan={15} className="px-3 py-8 text-center text-slate-500 font-sans italic">
                          No machine logs found for current filters.
                        </td>
                      </tr>
                    ) : (
                      groupedMachineMatrix.map((group) => (
                        <React.Fragment key={group.groupKey}>
                          {machineGroupBy !== "none" && (
                            <tr className="bg-slate-100 border-t-2 border-slate-300 font-semibold text-slate-900">
                              <td colSpan={2} className="px-3 py-2 font-sans">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="font-extrabold text-slate-900 text-xs">
                                    {group.groupLabel}
                                  </span>
                                  {group.groupSubLabel && (
                                    <span className="text-[10px] font-mono font-bold text-slate-600 bg-slate-200 px-1.5 py-0.5 rounded">
                                      {group.groupSubLabel}
                                    </span>
                                  )}
                                  <span className="px-1.5 py-0.5 rounded bg-slate-200/80 text-slate-700 text-[10px] font-bold">
                                    {group.machinesCount}{" "}
                                    {group.machinesCount === 1 ? "Machine" : "Machines"}
                                  </span>
                                  {group.groupType === "item" &&
                                    group.groupKey !== "__unspecified__" && (
                                      <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 border border-emerald-200 text-[10px] font-bold">
                                        Pre-QC: {(group.preQcProduction ?? 0).toLocaleString()} pcs
                                      </span>
                                    )}
                                </div>
                              </td>
                              <td className="px-3 py-2 text-center font-mono text-slate-700">
                                {group.metrics.rowCount}
                              </td>
                              {MACHINE_DT_CATEGORIES.map((cat) => {
                                const val = group.breakdowns[cat.key];
                                const catColor = DT_CATEGORY_COLORS[cat.key];
                                return (
                                  <td
                                    key={cat.key}
                                    className={`px-2.5 py-2 text-right tabular-nums ${
                                      val > 0 ? catColor.cellTintClass : "text-slate-400"
                                    }`}
                                  >
                                    {val <= 0 ? (
                                      <span className="text-slate-300 font-normal">–</span>
                                    ) : (
                                      formatDtMinutes(val)
                                    )}
                                  </td>
                                );
                              })}
                              <td className="px-3 py-2 text-right font-bold tabular-nums text-slate-900 bg-rose-50/50">
                                {group.breakdowns.totalBdMinutes <= 0 ? (
                                  <span className="text-slate-400">0m</span>
                                ) : (
                                  `${formatDtMinutes(group.breakdowns.totalBdMinutes)}m`
                                )}
                              </td>
                              <td className="px-3 py-2 text-right tabular-nums">
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[11px] font-bold border ${getBdPctBadgeClass(
                                    group.breakdowns.bdPct
                                  )}`}
                                >
                                  {group.breakdowns.bdPct}%
                                </span>
                              </td>
                              <td className="px-3 py-2 text-center font-sans">
                                {group.breakdowns.topBdCategory ? (
                                  (() => {
                                    const topColor = getDtCategoryColor(group.breakdowns.topBdCategory);
                                    return (
                                      <span
                                        className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold border whitespace-nowrap ${
                                          topColor?.badgeClass ||
                                          "bg-rose-100 text-rose-800 border-rose-200"
                                        }`}
                                      >
                                        {group.breakdowns.topBdCategory}
                                      </span>
                                    );
                                  })()
                                ) : (
                                  <span className="text-[11px] text-slate-400 font-medium">
                                    None
                                  </span>
                                )}
                              </td>
                            </tr>
                          )}

                          {group.machines.map((m) => (
                            <tr
                              key={`${group.groupKey}_${m.machineId}_${m.line}`}
                              className="hover:bg-slate-50 transition-colors"
                            >
                              <td className="px-3 py-2 font-sans whitespace-nowrap">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleSelectAnalyticsMachine(m.machineId)
                                    }
                                    className="font-bold text-blue-600 hover:text-blue-800 hover:underline flex items-center gap-1 cursor-pointer"
                                    title="View Machine Analytics Drilldown"
                                  >
                                    <span>{m.machineName}</span>
                                    <ExternalLink className="w-3 h-3 opacity-60" />
                                  </button>
                                  {m.isTempMachine && (
                                    <span className="px-1 py-0.2 rounded bg-amber-100 text-amber-800 text-[10px] font-bold">
                                      TEMP
                                    </span>
                                  )}
                                  {m.splitRunsCount > 0 && (
                                    <span className="px-1.5 py-0.2 rounded bg-purple-100 text-purple-800 text-[10px] font-bold">
                                      {m.splitRunsCount} Split
                                    </span>
                                  )}
                                  {m.metrics.totalOvertimeMinutes > 0 && (
                                    <span className="px-1.5 py-0.2 rounded bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-mono font-bold">
                                      +{m.metrics.totalOvertimeMinutes}m OT
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="px-3 py-2 font-sans whitespace-nowrap">
                                <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200 text-[10px] font-semibold">
                                  {m.line}
                                </span>
                              </td>
                              <td className="px-3 py-2 text-center tabular-nums text-slate-700">
                                {m.metrics.rowCount}
                              </td>
                              {MACHINE_DT_CATEGORIES.map((cat) => {
                                const val = m.breakdowns[cat.key];
                                const isTop =
                                  val > 0 && m.breakdowns.topBdCategory === cat.label;
                                const catColor = DT_CATEGORY_COLORS[cat.key];
                                return (
                                  <td
                                    key={cat.key}
                                    className={`px-2.5 py-2 text-right tabular-nums ${
                                      val > 0
                                        ? `${catColor.cellTintClass} ${isTop ? catColor.ringClass : ""}`
                                        : "text-slate-400"
                                    }`}
                                  >
                                    {val <= 0 ? (
                                      <span className="text-slate-300 font-normal">–</span>
                                    ) : (
                                      formatDtMinutes(val)
                                    )}
                                  </td>
                                );
                              })}
                              <td className="px-3 py-2 text-right font-bold tabular-nums text-slate-900 bg-rose-50/40">
                                {m.breakdowns.totalBdMinutes <= 0 ? (
                                  <span className="text-slate-300 font-normal">–</span>
                                ) : (
                                  `${formatDtMinutes(m.breakdowns.totalBdMinutes)}m`
                                )}
                              </td>
                              <td className="px-3 py-2 text-right tabular-nums">
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[11px] font-bold border ${getBdPctBadgeClass(
                                    m.breakdowns.bdPct
                                  )}`}
                                >
                                  {m.breakdowns.bdPct}%
                                </span>
                              </td>
                              <td className="px-3 py-2 text-center font-sans">
                                {m.breakdowns.topBdCategory ? (
                                  (() => {
                                    const topColor = getDtCategoryColor(m.breakdowns.topBdCategory);
                                    return (
                                      <span
                                        className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold border whitespace-nowrap ${
                                          topColor?.badgeClass ||
                                          "bg-rose-100 text-rose-800 border-rose-200"
                                        }`}
                                      >
                                        {m.breakdowns.topBdCategory}
                                      </span>
                                    );
                                  })()
                                ) : (
                                  <span className="text-[11px] text-slate-400">None</span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </React.Fragment>
                      ))
                    )}
                  </tbody>
                  {groupedMachineMatrix.length > 0 && (
                    <tfoot className="bg-slate-100 border-t-2 border-slate-300 font-mono font-bold text-slate-900 sticky bottom-0 z-10">
                      <tr>
                        <td colSpan={2} className="px-3 py-2.5 font-sans font-extrabold text-slate-900">
                          GRAND TOTALS (
                          {machineGroupBy !== "none"
                            ? `${groupedMachineMatrix.length} Groups · `
                            : ""}
                          {groupedMachineMatrix.reduce((acc, g) => acc + g.machines.length, 0)} Machines)
                        </td>
                        <td className="px-3 py-2.5 text-center tabular-nums">
                          {filteredRows.length}
                        </td>
                        {MACHINE_DT_CATEGORIES.map((cat) => {
                          const val = machineDtGrandTotals[cat.key];
                          const catColor = DT_CATEGORY_COLORS[cat.key];
                          return (
                            <td
                              key={cat.key}
                              className={`px-2.5 py-2.5 text-right tabular-nums ${
                                val > 0 ? catColor.cellTintClass : "text-slate-400"
                              }`}
                            >
                              {val <= 0 ? (
                                <span className="text-slate-400 font-normal">–</span>
                              ) : (
                                formatDtMinutes(val)
                              )}
                            </td>
                          );
                        })}
                        <td className="px-3 py-2.5 text-right tabular-nums font-black text-rose-800 bg-rose-100/60">
                          {formatDtMinutes(machineDtGrandTotals.totalBdMinutes)}m
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[11px] font-extrabold border ${getBdPctBadgeClass(
                              machineDtGrandTotals.bdPct
                            )}`}
                          >
                            {machineDtGrandTotals.bdPct}%
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-center font-sans">
                          {machineDtGrandTotals.topBdCategory ? (
                            (() => {
                              const topColor = getDtCategoryColor(machineDtGrandTotals.topBdCategory);
                              return (
                                <span
                                  className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-extrabold border whitespace-nowrap ${
                                    topColor?.badgeClass ||
                                    "bg-rose-100 text-rose-800 border-rose-200"
                                  }`}
                                >
                                  {machineDtGrandTotals.topBdCategory}
                                </span>
                              );
                            })()
                          ) : (
                            <span className="text-[11px] text-slate-400">None</span>
                          )}
                        </td>
                      </tr>
                    </tfoot>
                  )}
                </table>
              ) : (
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-900 text-slate-100 uppercase text-[10px] font-semibold sticky top-0 z-20 shadow-xs">
                    <tr>
                      <th className="px-3 py-2.5">Machine</th>
                      <th className="px-3 py-2.5">Line</th>
                      <th className="px-3 py-2.5 text-center">Split Runs</th>
                      <th className="px-3 py-2.5 text-right">Target (Std)</th>
                      <th className="px-3 py-2.5 text-right">Actual Output</th>
                      <th className="px-3 py-2.5 text-right">Good Output</th>
                      <th className="px-3 py-2.5 text-right">Downtime</th>
                      <th
                        onClick={() => handleMachineColumnSort("availability")}
                        className={`px-3 py-2.5 text-right cursor-pointer hover:brightness-110 select-none whitespace-nowrap ${OEE_METRIC_COLORS.availability.darkHeaderClass}`}
                        title="Availability % = (Total Time − Power − Break Down) / Total Time"
                      >
                        Avail %
                        {machineSortKey === "availability" && (
                          <span className="ml-1 text-white">
                            {machineSortOrder === "asc" ? "↑" : "↓"}
                          </span>
                        )}
                      </th>
                      <th
                        onClick={() => handleMachineColumnSort("productivity")}
                        className={`px-3 py-2.5 text-right cursor-pointer hover:brightness-110 select-none whitespace-nowrap ${OEE_METRIC_COLORS.productivity.darkHeaderClass}`}
                        title="Productivity % = (Actual × CT) / Available Time"
                      >
                        Prod %
                        {machineSortKey === "productivity" && (
                          <span className="ml-1 text-white">
                            {machineSortOrder === "asc" ? "↑" : "↓"}
                          </span>
                        )}
                      </th>
                      <th
                        onClick={() => handleMachineColumnSort("quality")}
                        className={`px-3 py-2.5 text-right cursor-pointer hover:brightness-110 select-none whitespace-nowrap ${OEE_METRIC_COLORS.quality.darkHeaderClass}`}
                        title="Post-QC Quality % = Good Output / Actual Output (100% if Pending QC)"
                      >
                        Qual %
                        {machineSortKey === "quality" && (
                          <span className="ml-1 text-white">
                            {machineSortOrder === "asc" ? "↑" : "↓"}
                          </span>
                        )}
                      </th>
                      <th
                        onClick={() => handleMachineColumnSort("oee")}
                        className="px-3 py-2.5 text-right font-black cursor-pointer hover:text-emerald-300 select-none whitespace-nowrap"
                        title="OEE % = Availability × Productivity × Quality"
                      >
                        Machine OEE
                        {machineSortKey === "oee" && (
                          <span className="ml-1 text-emerald-300">
                            {machineSortOrder === "asc" ? "↑" : "↓"}
                          </span>
                        )}
                      </th>
                      <th className="px-3 py-2.5 text-center">Jump</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono">
                    {groupedMachineMatrix.length === 0 ? (
                      <tr>
                        <td colSpan={12} className="px-3 py-8 text-center text-slate-500 font-sans italic">
                          No machine logs found for current filters.
                        </td>
                      </tr>
                    ) : (
                      groupedMachineMatrix.map((group) => (
                        <React.Fragment key={group.groupKey}>
                          {machineGroupBy !== "none" && (
                            <tr className="bg-slate-100 border-t-2 border-slate-300 font-semibold text-slate-900">
                              <td colSpan={3} className="px-3 py-2 font-sans">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="font-extrabold text-slate-900 text-xs">
                                    {group.groupLabel}
                                  </span>
                                  {group.groupSubLabel && (
                                    <span className="text-[10px] font-mono font-bold text-slate-600 bg-slate-200 px-1.5 py-0.5 rounded">
                                      {group.groupSubLabel}
                                    </span>
                                  )}
                                  <span className="px-1.5 py-0.5 rounded bg-slate-200/80 text-slate-700 text-[10px] font-bold">
                                    {group.machinesCount}{" "}
                                    {group.machinesCount === 1 ? "Machine" : "Machines"}
                                  </span>
                                  {group.groupType === "item" &&
                                    group.groupKey !== "__unspecified__" && (
                                      <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 border border-emerald-200 text-[10px] font-bold">
                                        Pre-QC: {(group.preQcProduction ?? 0).toLocaleString()} pcs
                                      </span>
                                    )}
                                </div>
                              </td>
                              <td className="px-3 py-2 text-right text-slate-700">
                                {group.metrics.totalStd.toLocaleString()}
                              </td>
                              <td className="px-3 py-2 text-right font-bold text-slate-900">
                                {group.metrics.totalActual.toLocaleString()}
                              </td>
                              <td className="px-3 py-2 text-right font-bold text-emerald-700">
                                {group.metrics.goodOutput.toLocaleString()}
                              </td>
                              <td className={`px-3 py-2 text-right ${TOTAL_DOWNTIME_THEME.textClass}`}>
                                <button
                                  type="button"
                                  onClick={() => setMachineMatrixView("dt")}
                                  className="inline-flex items-center justify-end font-semibold underline decoration-dotted underline-offset-2 hover:decoration-solid hover:text-rose-800 transition-colors cursor-pointer"
                                  title="Switch to View DT (9 breakdown categories)"
                                >
                                  {group.metrics.downtimeMinutes}m
                                </button>
                              </td>
                              <td className={`px-3 py-2 text-right ${OEE_METRIC_COLORS.availability.cellClass}`}>
                                {group.metrics.availabilityPct}%
                              </td>
                              <td
                                className="px-3 py-2 text-right tabular-nums"
                                title={buildProductivityTooltip(
                                  group.metrics.totalActual,
                                  group.productivity
                                )}
                              >
                                {renderProdBadge(group.productivityPct)}
                              </td>
                              <td className={`px-3 py-2 text-right ${OEE_METRIC_COLORS.quality.cellClass}`}>
                                {group.metrics.qualityPct}%
                              </td>
                              <td className="px-3 py-2 text-right">
                                <span
                                  className={`px-2 py-0.5 rounded text-xs font-black border ${getOeeBadgeClass(
                                    group.metrics.oeePct
                                  )}`}
                                >
                                  {group.metrics.oeePct}%
                                </span>
                              </td>
                              <td className="px-3 py-2" />
                            </tr>
                          )}

                          {group.machines.map((m) => (
                            <tr
                              key={`${group.groupKey}_${m.machineId}_${m.line}`}
                              className="hover:bg-slate-50 transition-colors"
                            >
                              <td className="px-3 py-2 font-sans whitespace-nowrap">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleSelectAnalyticsMachine(m.machineId)
                                    }
                                    className="font-bold text-blue-600 hover:text-blue-800 hover:underline flex items-center gap-1 cursor-pointer"
                                    title="View Machine Analytics Drilldown"
                                  >
                                    <span>{m.machineName}</span>
                                    <ExternalLink className="w-3 h-3 opacity-60" />
                                  </button>
                                  {m.isTempMachine && (
                                    <span className="px-1 py-0.2 rounded bg-amber-100 text-amber-800 text-[10px] font-bold">
                                      TEMP
                                    </span>
                                  )}
                                  {m.metrics.totalOvertimeMinutes > 0 && (
                                    <span className="px-1.5 py-0.2 rounded bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-mono font-bold">
                                      +{m.metrics.totalOvertimeMinutes}m OT
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="px-3 py-2 font-sans font-medium text-slate-700 whitespace-nowrap">
                                {m.line}
                              </td>
                              <td className="px-3 py-2 text-center">
                                {m.splitRunsCount > 0 ? (
                                  <span className="px-1.5 py-0.5 rounded bg-purple-100 text-purple-800 text-[10px] font-bold">
                                    {m.splitRunsCount} Split
                                  </span>
                                ) : (
                                  <span className="text-slate-400">—</span>
                                )}
                              </td>
                              <td className="px-3 py-2 text-right text-slate-600">
                                {m.metrics.totalStd.toLocaleString()}
                              </td>
                              <td className="px-3 py-2 text-right font-bold text-slate-900">
                                {m.metrics.totalActual.toLocaleString()}
                              </td>
                              <td className="px-3 py-2 text-right text-emerald-700 font-bold">
                                {m.metrics.goodOutput.toLocaleString()}
                              </td>
                              <td className={`px-3 py-2 text-right ${TOTAL_DOWNTIME_THEME.textClass}`}>
                                <button
                                  type="button"
                                  onClick={() => setMachineMatrixView("dt")}
                                  className="inline-flex items-center justify-end font-semibold underline decoration-dotted underline-offset-2 hover:decoration-solid hover:text-rose-800 transition-colors cursor-pointer"
                                  title="Switch to View DT (9 breakdown categories)"
                                >
                                  {m.metrics.downtimeMinutes}m
                                </button>
                              </td>
                              <td className={`px-3 py-2 text-right ${OEE_METRIC_COLORS.availability.cellClass}`}>
                                {m.metrics.availabilityPct}%
                              </td>
                              <td
                                className="px-3 py-2 text-right tabular-nums"
                                title={buildProductivityTooltip(
                                  m.metrics.totalActual,
                                  m.productivity
                                )}
                              >
                                {renderProdBadge(m.productivityPct)}
                              </td>
                              <td
                                className={`px-3 py-2 text-right ${OEE_METRIC_COLORS.quality.cellClass}`}
                                title={`Good: ${m.metrics.goodOutput.toLocaleString()} / ${m.metrics.totalActual.toLocaleString()} pcs (${m.metrics.totalQcDefects ?? 0} QC defects: ${m.metrics.totalQcRework ?? 0} Rework, ${m.metrics.totalQcScrap ?? 0} Rejected)`}
                              >
                                {m.metrics.qualityPct}%
                              </td>
                              <td className="px-3 py-2 text-right">
                                <span
                                  className={`px-2 py-0.5 rounded text-xs font-black border ${getOeeBadgeClass(
                                    m.metrics.oeePct
                                  )}`}
                                >
                                  {m.metrics.oeePct}%
                                </span>
                              </td>
                              <td className="px-3 py-2 text-center font-sans">
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleSelectAnalyticsMachine(m.machineId)
                                  }
                                  className="p-1 text-slate-400 hover:text-blue-600 transition-colors cursor-pointer"
                                  title="View Machine Analytics Drilldown"
                                >
                                  <ExternalLink className="w-3.5 h-3.5" />
                                </button>
                              </td>
                            </tr>
                          ))}
                        </React.Fragment>
                      ))
                    )}
                  </tbody>
                  {groupedMachineMatrix.length > 0 && (
                    <tfoot className="bg-slate-100 border-t-2 border-slate-300 font-mono font-bold text-slate-900 sticky bottom-0 z-10">
                      <tr>
                        <td colSpan={3} className="px-3 py-2.5 font-sans font-extrabold text-slate-900">
                          GRAND TOTALS (
                          {machineGroupBy !== "none"
                            ? `${groupedMachineMatrix.length} Groups · `
                            : ""}
                          {groupedMachineMatrix.reduce((acc, g) => acc + g.machines.length, 0)} Machines)
                        </td>
                        <td className="px-3 py-2.5 text-right text-slate-700 tabular-nums">
                          {overallMetrics.totalStd.toLocaleString()}
                        </td>
                        <td className="px-3 py-2.5 text-right font-black text-slate-900 tabular-nums">
                          {overallMetrics.totalActual.toLocaleString()}
                        </td>
                        <td className="px-3 py-2.5 text-right font-bold text-emerald-700 tabular-nums">
                          {overallMetrics.goodOutput.toLocaleString()}
                        </td>
                        <td className={`px-3 py-2.5 text-right tabular-nums ${TOTAL_DOWNTIME_THEME.textClass}`}>
                          <button
                            type="button"
                            onClick={() => setMachineMatrixView("dt")}
                            className="inline-flex items-center justify-end font-bold underline decoration-dotted underline-offset-2 hover:decoration-solid hover:text-rose-800 transition-colors cursor-pointer"
                            title="Switch to View DT (9 breakdown categories)"
                          >
                            {overallMetrics.downtimeMinutes}m
                          </button>
                        </td>
                        <td className={`px-3 py-2.5 text-right tabular-nums ${OEE_METRIC_COLORS.availability.cellClass}`}>
                          {overallMetrics.availabilityPct}%
                        </td>
                        <td
                          className="px-3 py-2.5 text-right tabular-nums"
                          title={buildProductivityTooltip(
                            overallMetrics.totalActual,
                            overallProductivity
                          )}
                        >
                          {overallProductivity.productivityPct === null ? (
                            <span className="text-slate-400 font-normal">–</span>
                          ) : (
                            <span
                              className={`px-1.5 py-0.5 rounded text-[11px] font-extrabold border ${getProductivityBadgeClass()}`}
                            >
                              {overallProductivity.productivityPct}%
                            </span>
                          )}
                        </td>
                        <td className={`px-3 py-2.5 text-right tabular-nums ${OEE_METRIC_COLORS.quality.cellClass}`}>
                          {overallMetrics.qualityPct}%
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <span
                            className={`px-2 py-0.5 rounded text-xs font-black border ${getOeeBadgeClass(
                              overallMetrics.oeePct
                            )}`}
                          >
                            {overallMetrics.oeePct}%
                          </span>
                        </td>
                        <td className="px-3 py-2.5" />
                      </tr>
                    </tfoot>
                  )}
                </table>
              )}
            </div>
          </div>
        )}

        {/* TAB 6: DAILY SHEET (INLINE SHIFT SHEET VIEW) */}
        {activeTab === "daily_sheet" && (() => {
          const currentDateIdx = availableDailySheetDates.indexOf(dsDate);
          const hasPrevDate =
            currentDateIdx >= 0 && currentDateIdx < availableDailySheetDates.length - 1;
          const hasNextDate = currentDateIdx > 0;
          const openTargetLine =
            dsLine !== "all"
              ? dsLine
              : dailySheetRows[0]?.line || dsOptions.lines[0] || "";
          const openTargetShift =
            dsShift !== "all"
              ? dsShift
              : dailySheetRows[0]?.shift || dsOptions.shifts[0] || "";
          const hasGranularFilter =
            dsItemKey !== "all" ||
            dsMachineId !== "all" ||
            dsOperator !== "all" ||
            dsShift !== "all";

          return (
            <div className="p-4 space-y-4">
              {/* Row 1 & Row 2 Full-Width Control Bar */}
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-2.5">
                {/* Row 1: Date Navigator, Line Pills, Shift Pills & Actions */}
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex flex-wrap items-center gap-2.5">
                    {/* Date Navigator */}
                    <div className="inline-flex items-center bg-white border border-slate-300 rounded-md shadow-2xs overflow-hidden">
                      <button
                        type="button"
                        disabled={!hasPrevDate}
                        onClick={() =>
                          hasPrevDate &&
                          setDsDate(availableDailySheetDates[currentDateIdx + 1])
                        }
                        className="px-2 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed border-r border-slate-200 inline-flex items-center gap-0.5 cursor-pointer"
                        title="Previous active date"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" />
                        <span>Prev</span>
                      </button>
                      <select
                        value={dsDate}
                        onChange={(e) => setDsDate(e.target.value)}
                        disabled={availableDailySheetDates.length === 0}
                        className="px-2.5 py-1.5 text-xs font-mono font-bold text-slate-900 bg-white focus:outline-none cursor-pointer"
                        aria-label="Select Daily Sheet Date"
                      >
                        {availableDailySheetDates.length === 0 ? (
                          <option value="">No dates in range</option>
                        ) : (
                          availableDailySheetDates.map((d) => (
                            <option key={d} value={d}>
                              {formatDateWithWeekday(d)}
                            </option>
                          ))
                        )}
                      </select>
                      <button
                        type="button"
                        disabled={!hasNextDate}
                        onClick={() =>
                          hasNextDate &&
                          setDsDate(availableDailySheetDates[currentDateIdx - 1])
                        }
                        className="px-2 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed border-l border-slate-200 inline-flex items-center gap-0.5 cursor-pointer"
                        title="Next active date"
                      >
                        <span>Next</span>
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    {/* Line Pills */}
                    <div className="inline-flex items-center gap-1 bg-slate-200/70 p-0.5 rounded-md border border-slate-200 flex-wrap">
                      <button
                        type="button"
                        onClick={() => setDsLine("all")}
                        className={`px-2.5 py-1 text-xs font-bold rounded transition-colors cursor-pointer ${
                          dsLine === "all"
                            ? "bg-white text-slate-900 shadow-2xs"
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        All Lines
                      </button>
                      {dsOptions.lines.map((line) => (
                        <button
                          key={line}
                          type="button"
                          onClick={() => setDsLine(line)}
                          className={`px-2.5 py-1 text-xs font-bold rounded transition-colors cursor-pointer ${
                            dsLine.toLowerCase() === line.toLowerCase()
                              ? "bg-blue-600 text-white shadow-2xs"
                              : "text-slate-600 hover:text-slate-900 hover:bg-white/60"
                          }`}
                        >
                          {line}
                        </button>
                      ))}
                    </div>

                    {/* Shift Pills */}
                    <div className="inline-flex items-center gap-1 bg-slate-200/70 p-0.5 rounded-md border border-slate-200 flex-wrap">
                      <button
                        type="button"
                        onClick={() => setDsShift("all")}
                        className={`px-2.5 py-1 text-xs font-bold rounded transition-colors cursor-pointer ${
                          dsShift === "all"
                            ? "bg-white text-slate-900 shadow-2xs"
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        All Shifts
                      </button>
                      {dsOptions.shifts.map((shift) => (
                        <button
                          key={shift}
                          type="button"
                          onClick={() => setDsShift(shift)}
                          title={shift}
                          className={`px-2.5 py-1 text-xs font-bold rounded transition-colors cursor-pointer ${
                            dsShift.toLowerCase() === shift.toLowerCase()
                              ? "bg-slate-900 text-white shadow-2xs"
                              : "text-slate-600 hover:text-slate-900 hover:bg-white/60"
                          }`}
                        >
                          {getShortShiftLabel(shift)}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Right-Aligned Actions */}
                  <div className="flex items-center gap-2 flex-wrap">
                    {onOpenShiftSheet && dsDate && (
                      <button
                        type="button"
                        disabled={!openTargetShift || !openTargetLine}
                        onClick={() =>
                          onOpenShiftSheet(dsDate, openTargetShift, openTargetLine)
                        }
                        title={
                          openTargetShift && openTargetLine
                            ? `Open editable Daily Shift Sheet for ${formatDisplayDate(dsDate)} · ${getShortShiftLabel(
                                openTargetShift
                              )} · ${openTargetLine}`
                            : "Select a date with active shift data"
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-emerald-950 bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 disabled:cursor-not-allowed rounded shadow-2xs transition-colors cursor-pointer"
                      >
                        <span>Open in Daily Shift Sheet</span>
                        <ExternalLink className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={
                        !dsDate ||
                        (dailySheetRows.length === 0 && dailySheetItemProdRows.length === 0)
                      }
                      onClick={handleExportDailySheetExcel}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-white bg-emerald-700 hover:bg-emerald-600 disabled:opacity-50 disabled:cursor-not-allowed rounded shadow-2xs transition-colors cursor-pointer"
                      title="Export current Daily Sheet selection to styled Excel"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5" />
                      <span>Export Daily Sheet Excel</span>
                    </button>
                  </div>
                </div>

                {/* Row 2: Item & Granular Filters */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex items-center gap-1.5 text-xs">
                      <span className="font-semibold text-slate-600">Item:</span>
                      <select
                        value={dsItemKey}
                        onChange={(e) => setDsItemKey(e.target.value)}
                        className="bg-white border border-slate-300 rounded px-2 py-1 text-xs font-semibold text-slate-800 max-w-52"
                      >
                        <option value="all">All Items</option>
                        {dsOptions.items.map((it) => (
                          <option key={it.key} value={it.key}>
                            {it.code && it.code.toLowerCase() !== it.name.toLowerCase()
                              ? `${it.name} [${it.code}]`
                              : it.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="flex items-center gap-1.5 text-xs">
                      <span className="font-semibold text-slate-600">Machine:</span>
                      <select
                        value={dsMachineId}
                        onChange={(e) => setDsMachineId(e.target.value)}
                        className="bg-white border border-slate-300 rounded px-2 py-1 text-xs font-semibold text-slate-800 max-w-48"
                      >
                        <option value="all">All Machines</option>
                        {dsOptions.machines.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="flex items-center gap-1.5 text-xs">
                      <span className="font-semibold text-slate-600">Operator:</span>
                      <select
                        value={dsOperator}
                        onChange={(e) => setDsOperator(e.target.value)}
                        className="bg-white border border-slate-300 rounded px-2 py-1 text-xs font-semibold text-slate-800 max-w-44"
                      >
                        <option value="all">All Operators</option>
                        {dsOptions.operators.map((op) => (
                          <option key={op} value={op}>
                            {op}
                          </option>
                        ))}
                      </select>
                    </div>

                    {hasGranularFilter && (
                      <button
                        type="button"
                        onClick={() => {
                          setDsItemKey("all");
                          setDsMachineId("all");
                          setDsOperator("all");
                          setDsShift("all");
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-bold text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded transition-colors cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>Reset Sheet Filters</span>
                      </button>
                    )}
                  </div>

                  {(dsMachineId !== "all" || dsOperator !== "all") && (
                    <span className="text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded">
                      Showing filtered machine rows — Pre-QC Shift Production reflects shift-level item totals.
                    </span>
                  )}
                </div>
              </div>

              {/* Full-Width Inline Daily Shift Sheet Table + Pre-QC Card */}
              <ShiftSheetReadOnlyContent
                rows={dailySheetRows}
                itemProdRows={dailySheetItemProdRows}
                groupByShift={dsShift === "all"}
                shiftInchargeName={dsInchargeLabel}
                inchargeLookup={inchargeLookupMap}
                qcInspections={qcInspections}
                emptyMessage={
                  dsDate
                    ? `No machine log rows recorded for ${formatDisplayDate(dsDate)} matching the selected sheet filters.`
                    : "No production logs loaded in the selected date range."
                }
                onSelectMachine={(machineId) => handleSelectAnalyticsMachine(machineId)}
              />
            </div>
          );
        })()}
      </div>

      <AnalyticsFilterModal
        isOpen={isFilterModalOpen}
        onClose={() => setIsFilterModalOpen(false)}
        availableLines={availableFilterOptions.lines}
        availableShifts={availableFilterOptions.shifts}
        availableItems={availableFilterOptions.items}
        availableMachines={availableFilterOptions.machines}
        selectedLines={selectedLines}
        selectedShifts={selectedShifts}
        selectedItemKeys={selectedItemKeys}
        selectedMachineIds={selectedMachineIds}
        onApply={applyFilters}
      />

      <ShiftSheetPreviewModal
        isOpen={Boolean(shiftSheetModal)}
        date={shiftSheetModal?.date || ""}
        shift={shiftSheetModal?.shift || ""}
        initialLine={shiftSheetModal?.line}
        allRows={enrichedAllRows}
        filteredRows={filteredRows}
        allItemProduction={historicalItemProduction}
        filteredItemProduction={filteredShiftItemTotals}
        hasActiveScopeFilter={hasActiveScopeFilter}
        inchargeLookup={inchargeLookupMap}
        qcInspections={qcInspections}
        onClose={() => setShiftSheetModal(null)}
        onSelectMachine={(machineId) => handleSelectAnalyticsMachine(machineId)}
        onOpenShiftSheet={onOpenShiftSheet}
      />
    </div>
  );
};

export default AnalyticsPreview;
