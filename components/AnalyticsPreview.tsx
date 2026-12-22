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
  IndianRupee,
} from "lucide-react";
import {
  MachineShiftRow,
  MasterDataState,
  ItemGroup,
  ShiftType,
  OpenMachineParams,
} from "@/types";
import { buildCanonicalItemKey } from "@/services/storageService";
import {
  buildCanonicalItemLookup,
  getItemGroupDisplayLabel,
  getItemGroupKey,
  matchesSelectedItemGroups,
  normalizeItemText,
  resolveCanonicalItem,
  UNGROUPED_GROUP_KEY,
} from "@/lib/itemKey";
import { formatDisplayDate, formatDisplayDateRange, formatDisplayDateWithWeekday } from "@/lib/dateFormat";
import { DatePickerInput } from "@/components/DatePickerInput";
import { DtBreakdownPills } from "@/components/DtBreakdownPills";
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
  PeriodShiftGroup,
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
    orderProgressByItemKey,
    historicalIncharges,
    qcInspections,
    qcAttributions,
    inchargeLookupMap,
    enrichedAllRows,
    selectDayMode,
    stepAnalyticsDay,
    selectLast7Mode,
    applyCustomRange,
    selectedLines,
    selectedShifts,
    selectedItemKeys,
    selectedMachineIds,
    selectedGroupKeys,
    activeFilterCount,
    applyFilters,
    clearAllFilters,
    removeFilterChip,
    periodGranularity,
    setPeriodGranularity,
    productMatrixView,
    setProductMatrixView,
    productGroupByItemGroup,
    setProductGroupByItemGroup,
    machineMatrixView,
    setMachineMatrixView,
    machineSortKey,
    setMachineSortKey,
    machineSortOrder,
    setMachineSortOrder,
    machineGroupBy,
    setMachineGroupBy,
    expandedTrendDates,
    setExpandedTrendDates,
    expandedShiftKeys,
    setExpandedShiftKeys,
  } = useAnalyticsState();

  const [collapsedMachineOpProducts, setCollapsedMachineOpProducts] = useState<
    Set<string>
  >(() => new Set());

  const canonicalItemLookup = useMemo(
    () =>
      buildCanonicalItemLookup(
        masterData?.items,
        [...historicalItemProduction, ...mtdItemProduction],
        masterData?.itemGroups
      ),
    [masterData?.items, masterData?.itemGroups, historicalItemProduction, mtdItemProduction]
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
            itemGroupId: resolved.itemGroupId,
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

    const itemCountByGroupKey: Record<string, number> = {};
    const countedItemKeys = new Set<string>();
    for (const it of masterData?.items || []) {
      const resolved = resolveRowCanonical({
        itemId: it.id,
        itemCode: it.itemCode,
        itemName: it.itemName,
      });
      if (!resolved || countedItemKeys.has(resolved.canonicalKey)) continue;
      countedItemKeys.add(resolved.canonicalKey);
      const gk = getItemGroupKey(resolved.itemGroupId);
      itemCountByGroupKey[gk] = (itemCountByGroupKey[gk] ?? 0) + 1;
    }

    const lines = Array.from(lineSet).sort((a, b) => a.localeCompare(b));
    const shifts = Array.from(shiftSet).sort(compareShiftsCanonicallyLocal);
    const machines = Array.from(machMap.values()).sort((a, b) => {
      const lCmp = a.line.localeCompare(b.line);
      if (lCmp !== 0) return lCmp;
      return a.name.localeCompare(b.name);
    });

    return { lines, shifts, itemCountByGroupKey, items, machines };
  }, [enrichedAllRows, historicalItemProduction, masterData, resolveRowCanonical]);

  const itemGroupIdByCanonicalKey = useMemo(() => {
    const map = new Map<string, number | null>();
    for (const it of masterData?.items || []) {
      const resolved = resolveRowCanonical({
        itemId: it.id,
        itemCode: it.itemCode,
        itemName: it.itemName,
      });
      if (!resolved) continue;
      const existing = map.get(resolved.canonicalKey);
      if (existing === undefined || (existing === null && resolved.itemGroupId != null)) {
        map.set(resolved.canonicalKey, resolved.itemGroupId);
      }
    }
    return map;
  }, [masterData?.items, resolveRowCanonical]);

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
    const hasGroupFilter = selectedGroupKeys.length > 0;
    const includeUngrouped = selectedGroupKeys.includes(UNGROUPED_GROUP_KEY);

    return enrichedAllRows.filter((r) => {
      if (lines.size > 0 && !lines.has((r.line || "").trim().toLowerCase())) {
        return false;
      }
      if (shifts.size > 0 && !shifts.has((r.shift || "").trim().toLowerCase())) {
        return false;
      }
      if (itemKeys.size > 0 || hasGroupFilter) {
        const hasItemIdentity = Boolean((r.itemName || "").trim() || (r.itemId || "").trim());
        if (!hasItemIdentity) {
          if (itemKeys.size > 0) return false;
          if (hasGroupFilter && !includeUngrouped) return false;
        } else {
          const rKey = resolveRowItemKey(r.itemName, undefined, r.itemId);
          if (itemKeys.size > 0 && !itemKeys.has(rKey)) return false;
          if (hasGroupFilter) {
            const gid = itemGroupIdByCanonicalKey.get(rKey) ?? null;
            if (!matchesSelectedItemGroups(gid, selectedGroupKeys)) return false;
          }
        }
      }
      if (machineIds.size > 0) {
        const mKey = (r.machineId || r.machineName || "").trim();
        if (!machineIds.has(mKey)) return false;
      }
      return true;
    });
  }, [enrichedAllRows, activeFilterSets, selectedGroupKeys, resolveRowItemKey, itemGroupIdByCanonicalKey]);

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
    const hasGroupFilter = selectedGroupKeys.length > 0;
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
      if (hasGroupFilter) {
        const gid = itemGroupIdByCanonicalKey.get(rKey) ?? null;
        if (!matchesSelectedItemGroups(gid, selectedGroupKeys)) return false;
      }
      if (machineFilteredItemKeys && !machineFilteredItemKeys.has(rKey)) {
        return false;
      }
      return true;
    });
  }, [historicalItemProduction, activeFilterSets, selectedGroupKeys, machineFilteredItemKeys, resolveRowItemKey, itemGroupIdByCanonicalKey]);

  // Filtered Month-To-Date Pre-QC production reflecting active filters
  const filteredMtdItemTotals = useMemo(() => {
    const { lines, shifts, itemKeys } = activeFilterSets;
    const hasGroupFilter = selectedGroupKeys.length > 0;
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
      if (hasGroupFilter) {
        const gid = itemGroupIdByCanonicalKey.get(rKey) ?? null;
        if (!matchesSelectedItemGroups(gid, selectedGroupKeys)) return false;
      }
      if (machineFilteredItemKeys && !machineFilteredItemKeys.has(rKey)) {
        return false;
      }
      return true;
    });
  }, [mtdItemProduction, activeFilterSets, selectedGroupKeys, machineFilteredItemKeys, resolveRowItemKey, itemGroupIdByCanonicalKey]);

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
    const hasGroupFilter = selectedGroupKeys.length > 0;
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
      if (hasGroupFilter) {
        const gid = itemGroupIdByCanonicalKey.get(qKey) ?? null;
        if (!matchesSelectedItemGroups(gid, selectedGroupKeys)) return false;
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
    selectedGroupKeys,
    inspectionIdsForMachines,
    machineFilteredItemKeys,
    resolveRowItemKey,
    itemGroupIdByCanonicalKey,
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
      mtdRangeLabel,
      masterData?.itemGroups
    );
  }, [
    filteredRows,
    filteredShiftItemTotals,
    masterData?.machines,
    filteredQcInspections,
    masterData?.items,
    filteredMtdItemTotals,
    mtdRangeLabel,
    masterData?.itemGroups,
  ]);

  const productGroupBuckets = useMemo(() => {
    const groupMetaMap = new Map<number, ItemGroup>();
    for (const g of masterData?.itemGroups || []) {
      groupMetaMap.set(g.id, g);
    }

    const logsByItemKey = new Map<string, EnrichedAnalyticsRow[]>();
    for (const r of filteredRows) {
      const k = resolveRowItemKey(r.itemName, undefined, r.itemId);
      if (!k) continue;
      const arr = logsByItemKey.get(k) || [];
      arr.push(r);
      logsByItemKey.set(k, arr);
    }

    const buckets = new Map<
      string,
      {
        key: string;
        group: ItemGroup | null;
        label: string;
        items: ProductMatrixItem[];
      }
    >();

    for (const prod of productMatrix) {
      const gid = prod.itemGroupId ?? null;
      const groupObj = gid != null ? groupMetaMap.get(gid) || null : null;
      const bucketKey = groupObj ? `grp_${groupObj.id}` : "__UNGROUPED__";
      const label = groupObj ? groupObj.name : "Ungrouped Items";
      const existing = buckets.get(bucketKey);
      if (existing) {
        existing.items.push(prod);
      } else {
        buckets.set(bucketKey, {
          key: bucketKey,
          group: groupObj,
          label,
          items: [prod],
        });
      }
    }

    return Array.from(buckets.values())
      .map((b) => {
        let rangePreQc = 0;
        let mtdPreQc = 0;
        let cumOrderProd = 0;
        const groupRows: EnrichedAnalyticsRow[] = [];
        for (const it of b.items) {
          rangePreQc += it.preQcProduction ?? it.finishedProduction ?? 0;
          mtdPreQc += it.cumulativeMtdProd ?? 0;
          const orderVal =
            orderProgressByItemKey[it.productKey] ??
            it.cumulativeMtdProd ??
            it.preQcProduction ??
            0;
          cumOrderProd += orderVal;
          const itemLogs = logsByItemKey.get(it.productKey);
          if (itemLogs) groupRows.push(...itemLogs);
        }
        const metrics = calculateOeeMetrics(groupRows);
        const orderQty = b.group?.orderQty ?? 0;
        const orderPct =
          orderQty > 0 ? Math.min(999, Math.round((cumOrderProd / orderQty) * 100)) : 0;
        const remainingQty = orderQty > 0 ? Math.max(0, orderQty - cumOrderProd) : 0;
        return {
          ...b,
          rangePreQc,
          mtdPreQc,
          cumOrderProd,
          orderQty,
          orderPct,
          remainingQty,
          metrics,
        };
      })
      .sort((a, b) => {
        if (a.group === null && b.group !== null) return 1;
        if (a.group !== null && b.group === null) return -1;
        return a.label.localeCompare(b.label);
      });
  }, [
    productMatrix,
    masterData?.itemGroups,
    filteredRows,
    resolveRowItemKey,
    orderProgressByItemKey,
  ]);

  // Tab 2: Line Rollups
  const lineRollups = useMemo(() => {
    return groupByLine(filteredRows, filteredShiftItemTotals, filteredQcInspections);
  }, [filteredRows, filteredShiftItemTotals, filteredQcInspections]);

  // Tab 3: Shift Rollups
  const shiftRollups = useMemo(() => {
    return groupByShift(
      filteredRows,
      filteredShiftItemTotals,
      filteredQcInspections,
      masterData?.items
    );
  }, [filteredRows, filteredShiftItemTotals, filteredQcInspections, masterData?.items]);

  const shiftDistinctPreQcItemCount = useMemo(() => {
    const keys = new Set<string>();
    for (const sh of shiftRollups) {
      for (const it of sh.producedItems) {
        if (it.preQcProd > 0) keys.add(it.canonicalKey);
      }
    }
    return keys.size;
  }, [shiftRollups]);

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
      filteredQcInspections,
      historicalIncharges
    );
  }, [
    filteredRows,
    periodGranularity,
    filteredShiftItemTotals,
    masterData?.items,
    filteredQcInspections,
    historicalIncharges,
  ]);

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

  const [expandedDayShiftItems, setExpandedDayShiftItems] = useState<Set<string>>(
    () => new Set()
  );

  const toggleDayShiftItem = (key: string) => {
    setExpandedDayShiftItems((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const expandCollapseShiftMachines = (
    periodKey: string,
    shiftGroup: PeriodShiftGroup,
    expand: boolean
  ) => {
    setExpandedDayShiftItems((prev) => {
      const next = new Set(prev);
      for (const item of shiftGroup.items) {
        if (item.machines.length === 0) continue;
        const k = `${periodKey}||${shiftGroup.shift}||${item.canonicalKey}`;
        if (expand) next.add(k);
        else next.delete(k);
      }
      return next;
    });
  };

  const buildDayMachineHref = useCallback(
    (machineId: string, dayIso: string) =>
      withAnalyticsParams(ROUTES.ANALYTICS_MACHINE_DETAIL(machineId), {
        preset: "day",
        from: dayIso,
        to: dayIso,
        productView: productMatrixView,
        machineView: machineMatrixView,
        groupBy: machineGroupBy,
      }),
    [productMatrixView, machineMatrixView, machineGroupBy]
  );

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

  const toggleCollapseMachineOpProduct = (key: string) => {
    setCollapsedMachineOpProducts((prev) => {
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
      group:
        selectedGroupKeys.length > 0
          ? selectedGroupKeys
              .map((gKey) => getItemGroupDisplayLabel(gKey, masterData?.itemGroups))
              .join(", ")
          : undefined,
      machine:
        selectedMachineIds.length > 0
          ? selectedMachineIds.map((id) => machineLabelById.get(id) || id).join(", ")
          : undefined,
    }),
    [
      fromDate,
      toDate,
      selectedLines,
      selectedShifts,
      selectedItemKeys,
      selectedGroupKeys,
      selectedMachineIds,
      itemLabelByKey,
      masterData?.itemGroups,
      machineLabelById,
    ]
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
        groupByItemGroup: productGroupByItemGroup,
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
    productGroupByItemGroup,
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
          viewMode: productMatrixView === "summary" ? "category" : "line_machine",
          groupByOperation: false,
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
          groupByItemGroup: productGroupByItemGroup,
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
      productGroupByItemGroup,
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
            {/* Control 1: Single-Day Pill Stepper ([ ◀ | Date | ▶ ]) */}
            <div className="inline-flex items-center gap-1.5">
              <div
                className={`inline-flex items-center rounded-lg border overflow-hidden transition-colors ${
                  isSingleDayActive
                    ? "border-slate-900 bg-slate-900 text-white shadow-2xs"
                    : "border-slate-300 bg-white text-slate-700"
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    setIsCustomRangeOpen(false);
                    stepAnalyticsDay(-1);
                  }}
                  className={`min-h-[40px] px-2.5 border-r transition-colors cursor-pointer ${
                    isSingleDayActive
                      ? "border-slate-700 hover:bg-slate-800 text-slate-100"
                      : "border-slate-200 hover:bg-slate-50 text-slate-600"
                  }`}
                  aria-label="Previous day"
                  title="Previous day"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <DatePickerInput
                  value={isSingleDayActive ? fromDate : todayIso}
                  max={todayIso}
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
                  className={`min-h-[40px] px-3 py-2 border-0 rounded-none transition-colors ${
                    isSingleDayActive
                      ? "bg-slate-900 text-white hover:bg-slate-800"
                      : "bg-white text-slate-700 hover:bg-slate-50"
                  }`}
                  title="Click to pick a single date"
                />
                <button
                  type="button"
                  disabled={isSingleDayActive && fromDate >= todayIso}
                  onClick={() => {
                    setIsCustomRangeOpen(false);
                    stepAnalyticsDay(1);
                  }}
                  className={`min-h-[40px] px-2.5 border-l transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                    isSingleDayActive
                      ? "border-slate-700 hover:bg-slate-800 text-slate-100"
                      : "border-slate-200 hover:bg-slate-50 text-slate-600"
                  }`}
                  aria-label="Next day"
                  title="Next day"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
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

            <Link
              href={ROUTES.ANALYTICS_SALES_PLAN}
              prefetch={true}
              className="min-h-[40px] px-3.5 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs sm:text-[13px] font-semibold inline-flex items-center gap-1.5 shadow-2xs transition-colors cursor-pointer"
              title="Open NSSL Sales Plan"
            >
              <IndianRupee className="w-3.5 h-3.5 shrink-0" />
              <span>Sales Plan</span>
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
          {selectedGroupKeys.map((gKey) => (
            <button
              key={`chip_group_${gKey}`}
              type="button"
              onClick={() => removeFilterChip("group", gKey)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-indigo-50 border border-indigo-300 text-xs font-semibold text-indigo-800 hover:bg-indigo-100 cursor-pointer transition-colors"
            >
              <span className="max-w-[180px] truncate">
                Group: {getItemGroupDisplayLabel(gKey, masterData?.itemGroups)}
              </span>
              <X className="w-3 h-3 text-indigo-400 shrink-0" />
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
                    onClick={() => setProductMatrixView("summary")}
                    className={`px-3 py-1.5 text-xs font-bold rounded-md transition-colors cursor-pointer ${
                      productMatrixView === "summary"
                        ? "bg-white text-slate-900 shadow-2xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Summary
                  </button>
                  <button
                    type="button"
                    onClick={() => setProductMatrixView("machineOp")}
                    className={`px-3 py-1.5 text-xs font-bold rounded-md transition-colors cursor-pointer ${
                      productMatrixView === "machineOp"
                        ? "bg-white text-slate-900 shadow-2xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    By Machine &amp; Operation
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => setProductGroupByItemGroup((prev) => !prev)}
                  className={`min-h-[36px] px-3 py-1.5 text-xs font-bold rounded-lg border inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                    productGroupByItemGroup
                      ? "bg-indigo-600 border-indigo-600 text-white shadow-2xs"
                      : "bg-white border-slate-300 text-slate-700 hover:bg-slate-50"
                  }`}
                  title="Roll up items under their parent Item Group & client blanket order"
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>Group by Item Group</span>
                </button>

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
              (() => {
                const renderProductCard = (prod: ProductMatrixItem) => {
                  const isMachineOpView = productMatrixView === "machineOp";
                  const isExpanded =
                    isMachineOpView && !collapsedMachineOpProducts.has(prod.productKey);
                  return (
                    <div
                      key={prod.productKey}
                      className="border border-slate-200 rounded-lg overflow-hidden bg-white shadow-2xs"
                    >
                      {/* Product Header Row */}
                      <div
                        onClick={
                          isMachineOpView
                            ? () => toggleCollapseMachineOpProduct(prod.productKey)
                            : undefined
                        }
                        className={`p-3 bg-slate-50 transition-colors flex flex-wrap items-center justify-between gap-3 ${
                          isMachineOpView ? "hover:bg-slate-100/80 cursor-pointer" : ""
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          {isMachineOpView && (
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
                          )}
                          <div>
                            <div className="flex items-center gap-2 flex-wrap">
                              <h4 className="text-sm font-extrabold text-slate-900">{prod.productName}</h4>
                              {prod.productCode && (
                                <span className="text-[11px] font-mono font-bold text-slate-600 bg-slate-200 px-1.5 py-0.5 rounded">
                                  {prod.productCode}
                                </span>
                              )}
                              {prod.itemGroupName && (
                                <span className="text-[10px] font-bold text-indigo-700 bg-indigo-50 border border-indigo-200 px-1.5 py-0.5 rounded">
                                  {prod.itemGroupName}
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
                          {!isMachineOpView && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setCollapsedMachineOpProducts((prev) => {
                                  if (!prev.has(prod.productKey)) return prev;
                                  const next = new Set(prev);
                                  next.delete(prod.productKey);
                                  return next;
                                });
                                setProductMatrixView("machineOp");
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded transition-colors cursor-pointer"
                              title="Show machine and operation breakdown for products"
                            >
                              <span>View machines →</span>
                            </button>
                          )}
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
                                Machine &amp; Operation Breakdown ({prod.matrix.length})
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

                                  <div className="pt-0.5">
                                    <DtBreakdownPills
                                      dtBreakdown={m.metrics.breakdownTotals}
                                      totalShiftMinutes={m.metrics.plannedMinutes}
                                      maxWidthClass=""
                                    />
                                  </div>
                                </div>
                              ))
                            )}
                          </div>

                          <div className="hidden md:block overflow-x-auto">
                            <table className="w-full text-xs text-left">
                              <thead className="bg-slate-900 text-slate-100 uppercase text-[10px] font-semibold">
                                <tr>
                                  <th className="px-3 py-2">Line</th>
                                  <th className="px-3 py-2">Machine</th>
                                  <th className="px-3 py-2">Operation</th>
                                  <th className="px-3 py-2 text-center">Runs</th>
                                  <th className="px-3 py-2 text-right">Target (Std)</th>
                                  <th className="px-3 py-2 text-right">Actual Output</th>
                                  <th className="px-3 py-2 text-right">Good Output</th>
                                  <th className="px-3 py-2 text-right">Downtime</th>
                                  <th className="px-3 py-2 whitespace-nowrap">DT Breakdown</th>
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
                                {prod.matrix.length === 0 ? (
                                  <tr>
                                    <td
                                      colSpan={14}
                                      className="px-3 py-4 text-center text-slate-400 italic font-sans"
                                    >
                                      No machine runs recorded for this item.
                                    </td>
                                  </tr>
                                ) : (
                                  prod.matrix.map((m, mIdx) => (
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
                                      <td className="px-3 py-2 align-middle">
                                        <DtBreakdownPills
                                          dtBreakdown={m.metrics.breakdownTotals}
                                          totalShiftMinutes={m.metrics.plannedMinutes}
                                        />
                                      </td>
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
                                  ))
                                )}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                };

                if (!productGroupByItemGroup) {
                  return <div className="space-y-3">{productMatrix.map(renderProductCard)}</div>;
                }

                return (
                  <div className="space-y-4">
                    {productGroupBuckets.map((grp) => {
                      const pctClamped = Math.min(100, Math.max(0, grp.orderPct));
                      const barColor =
                        grp.orderPct >= 100
                          ? "bg-emerald-500"
                          : grp.orderPct >= 65
                            ? "bg-indigo-600"
                            : "bg-amber-500";
                      return (
                        <div
                          key={grp.key}
                          className="rounded-xl border border-indigo-200/80 bg-white overflow-hidden shadow-2xs"
                        >
                          {/* Item Group Header Band */}
                          <div className="p-3.5 bg-gradient-to-r from-indigo-50/90 via-slate-50 to-white border-b border-indigo-200/70 space-y-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-3">
                              <div className="min-w-0 space-y-0.5">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <Layers className="w-4 h-4 text-indigo-600 shrink-0" />
                                  <h4 className="text-sm font-extrabold text-slate-900">
                                    {grp.label}
                                  </h4>
                                  {grp.group?.clientName && (
                                    <span className="text-[11px] font-semibold text-indigo-800 bg-indigo-100/80 px-2 py-0.5 rounded-full">
                                      {grp.group.clientName}
                                    </span>
                                  )}
                                  <span className="text-[11px] font-semibold text-slate-600 bg-white border border-slate-200 px-2 py-0.5 rounded-full">
                                    {grp.items.length}{" "}
                                    {grp.items.length === 1 ? "item" : "items"}
                                  </span>
                                  {grp.group?.orderStartDate && (
                                    <span className="text-[11px] text-slate-500">
                                      Order since {formatDisplayDate(grp.group.orderStartDate)}
                                    </span>
                                  )}
                                </div>
                              </div>

                              <div className="flex flex-wrap items-center gap-2.5 text-xs">
                                <div className="text-right px-2.5 py-1 bg-emerald-50 rounded border border-emerald-200">
                                  <span className="text-[10px] text-emerald-700 font-bold uppercase block tracking-wider">
                                    Range Prod (Pre-QC)
                                  </span>
                                  <span className="font-mono font-extrabold text-emerald-900 tabular-nums">
                                    {grp.rangePreQc.toLocaleString()} pcs
                                  </span>
                                </div>
                                <div className="text-right px-2.5 py-1 bg-slate-100 rounded border border-slate-200">
                                  <span className="text-[10px] text-slate-600 font-bold uppercase block tracking-wider">
                                    Cum. Prod (MTD)
                                  </span>
                                  <span className="font-mono font-extrabold text-slate-900 tabular-nums">
                                    {grp.mtdPreQc.toLocaleString()} pcs
                                  </span>
                                </div>
                                <div className="text-right pl-2 border-l border-slate-200">
                                  <span className="text-[10px] text-slate-500 uppercase block">
                                    Quality (Post-QC)
                                  </span>
                                  <span
                                    className={`font-mono font-bold ${OEE_METRIC_COLORS.quality.textClass}`}
                                  >
                                    {grp.metrics.qualityPct}%
                                  </span>
                                </div>
                                <div className="text-right pl-2 border-l border-slate-200">
                                  <span className="text-[10px] text-slate-500 uppercase block">
                                    Group OEE
                                  </span>
                                  <span
                                    className={`px-2 py-0.5 rounded text-xs font-black border ${getOeeBadgeClass(
                                      grp.metrics.oeePct
                                    )}`}
                                  >
                                    {grp.metrics.oeePct}%
                                  </span>
                                </div>
                              </div>
                            </div>

                            {/* Live Blanket Order Progress Bar */}
                            {grp.orderQty > 0 && (
                              <div className="space-y-1">
                                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                                  <span className="font-bold text-slate-700">
                                    Order Progress
                                  </span>
                                  <span className="font-mono font-bold text-slate-900 tabular-nums">
                                    {grp.cumOrderProd.toLocaleString()} /{" "}
                                    {grp.orderQty.toLocaleString()} pcs ({grp.orderPct}%) ·{" "}
                                    <span
                                      className={
                                        grp.remainingQty === 0
                                          ? "text-emerald-700"
                                          : "text-amber-700"
                                      }
                                    >
                                      {grp.remainingQty.toLocaleString()} left
                                    </span>
                                  </span>
                                </div>
                                <div className="w-full h-2 rounded-full bg-slate-200 overflow-hidden">
                                  <div
                                    className={`h-full rounded-full transition-all ${barColor}`}
                                    style={{ width: `${pctClamped}%` }}
                                  />
                                </div>
                              </div>
                            )}
                          </div>

                          {/* Group Member Cards */}
                          <div className="p-2.5 sm:p-3 space-y-2.5 bg-slate-50/40">
                            {grp.items.map(renderProductCard)}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })()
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

                    <div className="pt-1 border-t border-slate-100">
                      <DtBreakdownPills
                        dtBreakdown={l.metrics.breakdownTotals}
                        totalShiftMinutes={l.metrics.plannedMinutes}
                        maxWidthClass=""
                      />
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
                    <th className="px-3 py-2.5 whitespace-nowrap">DT Breakdown</th>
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
                      <td className="px-3 py-2 align-middle">
                        <DtBreakdownPills
                          dtBreakdown={l.metrics.breakdownTotals}
                          totalShiftMinutes={l.metrics.plannedMinutes}
                        />
                      </td>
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
                {lineRollups.length > 0 && (
                  <tfoot className="bg-slate-100 border-t-2 border-slate-300 font-mono font-bold text-slate-900 sticky bottom-0 z-10">
                    <tr>
                      <td colSpan={2} className="px-3 py-2.5 font-sans font-extrabold text-slate-900">
                        GRAND TOTALS ({lineRollups.length} {lineRollups.length === 1 ? "Line" : "Lines"})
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
                      <td className="px-3 py-2.5 text-right font-black text-emerald-800 bg-emerald-50/70 tabular-nums">
                        {lineRollups
                          .reduce((s, l) => s + (l.preQcProduction ?? l.finishedProduction ?? 0), 0)
                          .toLocaleString()}
                      </td>
                      <td className={`px-3 py-2.5 text-right tabular-nums ${TOTAL_DOWNTIME_THEME.textClass}`}>
                        {overallMetrics.downtimeMinutes}m
                      </td>
                      <td className="px-3 py-2 align-middle">
                        <DtBreakdownPills
                          dtBreakdown={overallMetrics.breakdownTotals}
                          totalShiftMinutes={overallMetrics.plannedMinutes}
                        />
                      </td>
                      <td className={`px-3 py-2.5 text-right tabular-nums ${OEE_METRIC_COLORS.availability.cellClass}`}>
                        {overallMetrics.availabilityPct}%
                      </td>
                      <td
                        className="px-3 py-2.5 text-right tabular-nums"
                        title={buildProductivityTooltip(overallMetrics.totalActual, overallProductivity)}
                      >
                        {renderProdBadge(overallProductivity.productivityPct)}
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
                    </tr>
                  </tfoot>
                )}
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
                            <div className="text-[9px] font-sans font-semibold text-emerald-700/80">
                              {s.preQcItemCount > 0
                                ? `${s.preQcItemCount} ${s.preQcItemCount === 1 ? "item" : "items"}`
                                : s.producedItems.length > 0
                                ? `${s.producedItems.length} WIP`
                                : "0 items"}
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

                        {s.producedItems.length > 0 && (
                          <div className="pt-1 border-t border-slate-100 flex flex-wrap gap-1">
                            {s.producedItems.slice(0, 4).map((it) => (
                              <span
                                key={it.canonicalKey}
                                className="px-1.5 py-0.5 rounded bg-emerald-50/80 border border-emerald-200 text-[10px] font-semibold text-slate-700"
                              >
                                {it.itemName}:{" "}
                                <strong className="font-mono text-emerald-800">
                                  {it.preQcProd > 0
                                    ? `${it.preQcProd.toLocaleString()} pcs`
                                    : `${it.machineOps.toLocaleString()} ops`}
                                </strong>
                              </span>
                            ))}
                            {s.producedItems.length > 4 && (
                              <span className="text-[10px] text-slate-500 self-center">
                                +{s.producedItems.length - 4} more
                              </span>
                            )}
                          </div>
                        )}

                        <div className="pt-1 border-t border-slate-100">
                          <DtBreakdownPills
                            dtBreakdown={s.metrics.breakdownTotals}
                            totalShiftMinutes={s.metrics.plannedMinutes}
                            maxWidthClass=""
                          />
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
                                className="p-2.5 flex items-start justify-between gap-2 text-xs"
                              >
                                <div className="min-w-0 space-y-1">
                                  <div className="font-mono font-bold text-slate-900">
                                    {formatDisplayDate(entry.date)} · {entry.line}
                                  </div>
                                  <div className="text-[11px] text-slate-600">
                                    Pre-QC:{" "}
                                    <strong className="text-emerald-700">
                                      {entry.qc.preQcProduction.toLocaleString()} pcs
                                    </strong>{" "}
                                    · OEE <strong>{entry.oeePct}%</strong>
                                  </div>
                                  {entry.items.length > 0 && (
                                    <div className="flex flex-wrap gap-1 pt-0.5">
                                      {entry.items.slice(0, 4).map((it) => (
                                        <span
                                          key={it.canonicalKey}
                                          className="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-[10px] font-medium text-slate-700"
                                        >
                                          {it.itemName}:{" "}
                                          <strong className="font-mono">
                                            {it.preQcProd > 0
                                              ? `${it.preQcProd.toLocaleString()} pcs`
                                              : `${it.machineOps.toLocaleString()} ops`}
                                          </strong>
                                        </span>
                                      ))}
                                      {entry.items.length > 4 && (
                                        <span className="text-[10px] text-slate-400 self-center">
                                          +{entry.items.length - 4} more
                                        </span>
                                      )}
                                    </div>
                                  )}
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
                    <th className="px-3 py-2.5 whitespace-nowrap">DT Breakdown</th>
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
                          <td
                            className="px-3 py-2 text-right text-emerald-700 font-black bg-emerald-50/50 align-top"
                            title={
                              s.producedItems.length > 0
                                ? s.producedItems
                                    .map((it) =>
                                      `${it.itemName}${it.itemCode ? ` (${it.itemCode})` : ""}: ${
                                        it.preQcProd > 0
                                          ? `${it.preQcProd.toLocaleString()} pcs`
                                          : `${it.machineOps.toLocaleString()} ops`
                                      }`
                                    )
                                    .join(" | ")
                                : undefined
                            }
                          >
                            <div className="tabular-nums whitespace-nowrap">
                              {(s.preQcProduction ?? s.finishedProduction ?? 0).toLocaleString()} pcs{" "}
                              <span className="text-[10px] font-sans font-semibold text-emerald-700/80">
                                ({s.preQcItemCount > 0
                                  ? `${s.preQcItemCount} ${s.preQcItemCount === 1 ? "item" : "items"}`
                                  : s.producedItems.length > 0
                                  ? `${s.producedItems.length} WIP`
                                  : "0 items"})
                              </span>
                            </div>
                            {s.producedItems.length > 0 && (
                              <div className="mt-1 flex flex-wrap justify-end gap-1 max-w-[260px] ml-auto font-sans font-normal">
                                {s.producedItems.slice(0, 4).map((it) => (
                                  <span
                                    key={it.canonicalKey}
                                    className="px-1.5 py-0.2 rounded bg-white border border-emerald-200 text-[10px] font-medium text-slate-700"
                                  >
                                    {it.itemName}:{" "}
                                    <span className="font-mono font-bold text-emerald-800">
                                      {it.preQcProd > 0
                                        ? it.preQcProd.toLocaleString()
                                        : `${it.machineOps.toLocaleString()} ops`}
                                    </span>
                                  </span>
                                ))}
                                {s.producedItems.length > 4 && (
                                  <span className="text-[10px] text-emerald-700 font-semibold self-center">
                                    +{s.producedItems.length - 4} more
                                  </span>
                                )}
                              </div>
                            )}
                          </td>
                          <td className={`px-3 py-2 text-right ${TOTAL_DOWNTIME_THEME.textClass}`}>{s.metrics.downtimeMinutes}m</td>
                          <td className="px-3 py-2 align-middle">
                            <DtBreakdownPills
                              dtBreakdown={s.metrics.breakdownTotals}
                              totalShiftMinutes={s.metrics.plannedMinutes}
                            />
                          </td>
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
                            <td colSpan={12} className="p-0 border-b border-slate-200 font-sans">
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
                                        <th className="px-3 py-2">Items Made</th>
                                        <th className="px-3 py-2 text-right">Machine Ops (Act / Std)</th>
                                        <th className="px-3 py-2 text-right">Plan %</th>
                                        <th className="px-3 py-2 text-right">BD (m)</th>
                                        <th className="px-3 py-2 whitespace-nowrap">DT Breakdown</th>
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
                                          <td colSpan={14} className="px-3 py-4 text-center text-slate-400 italic">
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
                                              {formatDisplayDate(entry.date)}
                                            </td>
                                            <td className="px-3 py-2 font-sans font-semibold text-slate-700 whitespace-nowrap">
                                              {entry.line}
                                            </td>
                                            <td className="px-3 py-2 text-center font-mono text-slate-600">
                                              {entry.machinesCount}
                                            </td>
                                            <td className="px-3 py-2 text-right font-mono tabular-nums bg-emerald-50/40 whitespace-nowrap">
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
                                            <td className="px-3 py-2 font-sans">
                                              {entry.items.length === 0 ? (
                                                <span className="text-slate-400 text-[11px]">—</span>
                                              ) : (
                                                <div
                                                  className="flex flex-wrap gap-1 max-w-[260px]"
                                                  title={entry.items
                                                    .map((it) =>
                                                      `${it.itemName}${it.itemCode ? ` (${it.itemCode})` : ""}: ${
                                                        it.preQcProd > 0
                                                          ? `${it.preQcProd.toLocaleString()} pcs`
                                                          : `${it.machineOps.toLocaleString()} ops`
                                                      }`
                                                    )
                                                    .join(" | ")}
                                                >
                                                  {entry.items.slice(0, 4).map((it) => (
                                                    <span
                                                      key={it.canonicalKey}
                                                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-[10px] font-medium text-slate-700"
                                                    >
                                                      <span className="font-semibold text-slate-900">
                                                        {it.itemName}
                                                      </span>
                                                      {it.itemCode &&
                                                        it.itemCode.trim().toLowerCase() !==
                                                          it.itemName.trim().toLowerCase() && (
                                                          <span className="font-mono text-[9px] text-slate-500">
                                                            ({it.itemCode})
                                                          </span>
                                                        )}
                                                      <span className="font-mono text-emerald-700 font-bold">
                                                        {it.preQcProd > 0
                                                          ? `${it.preQcProd.toLocaleString()}`
                                                          : `${it.machineOps.toLocaleString()} ops`}
                                                      </span>
                                                    </span>
                                                  ))}
                                                  {entry.items.length > 4 && (
                                                    <span className="text-[10px] text-slate-400 self-center">
                                                      +{entry.items.length - 4} more
                                                    </span>
                                                  )}
                                                </div>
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
                                            <td className="px-3 py-2 align-middle">
                                              <DtBreakdownPills
                                                dtBreakdown={entry.metrics?.breakdownTotals}
                                                totalShiftMinutes={entry.metrics?.plannedMinutes}
                                              />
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
                {shiftRollups.length > 0 && (
                  <tfoot className="bg-slate-100 border-t-2 border-slate-300 font-mono font-bold text-slate-900 sticky bottom-0 z-10">
                    <tr>
                      <td colSpan={2} className="px-3 py-2.5 font-sans font-extrabold text-slate-900">
                        GRAND TOTALS ({shiftRollups.length} {shiftRollups.length === 1 ? "Shift" : "Shifts"})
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
                      <td className="px-3 py-2.5 text-right font-black text-emerald-800 bg-emerald-50/70 tabular-nums">
                        <div>
                          {shiftRollups
                            .reduce((sum, sh) => sum + (sh.preQcProduction ?? sh.finishedProduction ?? 0), 0)
                            .toLocaleString()}{" "}
                          pcs
                        </div>
                        <div className="text-[10px] font-sans font-semibold text-emerald-700/80 whitespace-nowrap">
                          {shiftDistinctPreQcItemCount}{" "}
                          {shiftDistinctPreQcItemCount === 1 ? "item" : "items"}
                        </div>
                      </td>
                      <td className={`px-3 py-2.5 text-right tabular-nums ${TOTAL_DOWNTIME_THEME.textClass}`}>
                        {overallMetrics.downtimeMinutes}m
                      </td>
                      <td className="px-3 py-2 align-middle">
                        <DtBreakdownPills
                          dtBreakdown={overallMetrics.breakdownTotals}
                          totalShiftMinutes={overallMetrics.plannedMinutes}
                        />
                      </td>
                      <td className={`px-3 py-2.5 text-right tabular-nums ${OEE_METRIC_COLORS.availability.cellClass}`}>
                        {overallMetrics.availabilityPct}%
                      </td>
                      <td
                        className="px-3 py-2.5 text-right tabular-nums"
                        title={buildProductivityTooltip(overallMetrics.totalActual, overallProductivity)}
                      >
                        {renderProdBadge(overallProductivity.productivityPct)}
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
                    </tr>
                  </tfoot>
                )}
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

                        <div className="pt-1 border-t border-slate-100">
                          <DtBreakdownPills
                            dtBreakdown={p.metrics.breakdownTotals}
                            totalShiftMinutes={p.metrics.plannedMinutes}
                            maxWidthClass=""
                          />
                        </div>
                      </div>

                      {isExpanded && (
                        <div className="border-t border-slate-200 bg-slate-50 p-2.5 space-y-3">
                          {p.shifts.length === 0 ? (
                            <div className="p-3 text-center text-xs text-slate-400 italic bg-white rounded-lg border border-slate-200">
                              No shift production or machine logs recorded for this date.
                            </div>
                          ) : (
                            p.shifts.map((sg) => (
                              <div
                                key={`${p.periodKey}_mob_${sg.shift}`}
                                className="rounded-lg border border-slate-200 bg-white overflow-hidden shadow-2xs"
                              >
                                {/* Mobile Shift Section Header */}
                                <div className="px-3 py-2 bg-slate-100 border-b border-slate-200 flex items-center justify-between gap-2 flex-wrap">
                                  <div className="min-w-0 space-y-0.5">
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                      <span className="px-2 py-0.5 rounded bg-slate-900 text-white text-[11px] font-bold">
                                        {sg.shiftShortLabel}
                                      </span>
                                      {sg.incharges.map((inc) => (
                                        <span
                                          key={inc}
                                          className="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-[10px] font-semibold text-slate-700"
                                        >
                                          Sup: {inc}
                                        </span>
                                      ))}
                                    </div>
                                    <div className="text-[11px] text-slate-600 font-mono">
                                      Pre-QC:{" "}
                                      <strong className="text-emerald-700">
                                        {sg.totalPreQcProd.toLocaleString()} pcs
                                      </strong>{" "}
                                      · OEE:{" "}
                                      <strong className="text-slate-900">{sg.oeePct}%</strong>
                                    </div>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setShiftSheetModal({
                                        date: p.periodKey,
                                        shift: sg.shift,
                                        line: selectedLines.length === 1 ? selectedLines[0] : undefined,
                                      })
                                    }
                                    className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-bold text-blue-700 bg-white border border-blue-200 rounded shadow-2xs cursor-pointer"
                                  >
                                    <FileText className="w-3 h-3" />
                                    <span>Shift Sheet</span>
                                  </button>
                                </div>

                                {/* Mobile Unified Shift Items */}
                                <div className="divide-y divide-slate-200">
                                  {sg.items.map((item) => {
                                    const itemExpandKey = `${p.periodKey}||${sg.shift}||${item.canonicalKey}`;
                                    const isItemExpanded = expandedDayShiftItems.has(itemExpandKey);
                                    const hasMachines = item.machines.length > 0;

                                    return (
                                      <div key={itemExpandKey} className="p-2.5 space-y-1.5">
                                        {/* Row 1: Item Name + Code + Lines + OEE */}
                                        <div
                                          onClick={
                                            hasMachines
                                              ? () => toggleDayShiftItem(itemExpandKey)
                                              : undefined
                                          }
                                          className={`flex items-start justify-between gap-2 ${
                                            hasMachines ? "cursor-pointer" : ""
                                          }`}
                                        >
                                          <div className="min-w-0 flex items-start gap-1.5">
                                            {hasMachines && (
                                              <span className="mt-0.5 text-slate-500 shrink-0">
                                                {isItemExpanded ? (
                                                  <ChevronDown className="w-3.5 h-3.5 text-blue-600" />
                                                ) : (
                                                  <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                                                )}
                                              </span>
                                            )}
                                            <div className="min-w-0">
                                              <div className="flex items-center gap-1.5 flex-wrap">
                                                <span
                                                  className={`text-xs font-extrabold ${
                                                    item.isNoItemRow
                                                      ? "text-slate-600 italic"
                                                      : "text-slate-900"
                                                  }`}
                                                >
                                                  {item.itemName}
                                                </span>
                                                {item.itemCode &&
                                                  item.itemCode.trim().toLowerCase() !==
                                                    item.itemName.trim().toLowerCase() && (
                                                    <span className="px-1.5 py-0.2 rounded bg-slate-100 border border-slate-200 font-mono text-[10px] font-bold text-slate-700">
                                                      {item.itemCode}
                                                    </span>
                                                  )}
                                              </div>
                                              <div className="flex items-center gap-1 flex-wrap mt-0.5">
                                                {item.lines.map((ln) => (
                                                  <span
                                                    key={ln}
                                                    className="px-1.5 py-0.2 rounded bg-slate-100 text-[10px] font-semibold text-slate-700"
                                                  >
                                                    {ln}
                                                  </span>
                                                ))}
                                                {hasMachines && (
                                                  <span className="text-[10px] text-slate-500">
                                                    · {item.machineCount}{" "}
                                                    {item.machineCount === 1 ? "machine" : "machines"}
                                                  </span>
                                                )}
                                              </div>
                                            </div>
                                          </div>
                                          {hasMachines ? (
                                            <span
                                              className={`px-1.5 py-0.5 rounded text-[11px] font-black border shrink-0 ${getOeeBadgeClass(
                                                item.oeePct
                                              )}`}
                                            >
                                              {item.oeePct}%
                                            </span>
                                          ) : (
                                            <span className="text-[11px] text-slate-400 shrink-0">—</span>
                                          )}
                                        </div>

                                        {/* Row 2: Pre-QC Prod & Post-QC Pass together */}
                                        {!item.isNoItemRow && (
                                          <div className="flex items-center justify-between gap-2 flex-wrap text-[11px] bg-slate-50 border border-slate-200/80 rounded px-2 py-1">
                                            <span>
                                              Pre-QC Prod:{" "}
                                              <strong
                                                className={`font-mono ${
                                                  item.preQcProd > 0
                                                    ? "text-emerald-800"
                                                    : "text-slate-500"
                                                }`}
                                              >
                                                {item.preQcProd.toLocaleString()} pcs
                                              </strong>
                                            </span>
                                            {item.qcStatus === "completed" ? (
                                              <span
                                                className={`px-1.5 py-0.2 rounded border text-[10px] font-bold ${OEE_METRIC_COLORS.quality.badgeClass}`}
                                                title={`Passed: ${item.qcPassedQty} · Rework: ${item.qcReworkQty} · Rejected: ${item.qcRejectedQty}`}
                                              >
                                                QC Pass: {item.qcPassedQty}/{item.qcInspectedQty} ({item.qcPassPct}%)
                                              </span>
                                            ) : (
                                              <span className="px-1.5 py-0.2 rounded bg-slate-100 border border-slate-200 text-[10px] font-semibold text-slate-600">
                                                QC: Pending
                                              </span>
                                            )}
                                          </div>
                                        )}

                                        {/* Row 3: Machine Metrics (Ops, A, P, Q) */}
                                        {hasMachines ? (
                                          <div className="grid grid-cols-4 gap-1 text-[10px] font-mono text-center">
                                            <div className="px-1.5 py-1 rounded bg-slate-50 border border-slate-200 text-slate-800 font-bold">
                                              Ops: {item.actualOutput}/{item.targetOutput}
                                            </div>
                                            <div
                                              className={`px-1.5 py-1 rounded border ${OEE_METRIC_COLORS.availability.badgeClass}`}
                                            >
                                              A: {item.availabilityPct}%
                                            </div>
                                            <div className="px-1.5 py-1 rounded border border-violet-200 bg-violet-50 text-violet-800 font-bold">
                                              P:{" "}
                                              {item.productivityPct !== null
                                                ? `${item.productivityPct}%`
                                                : "–"}
                                            </div>
                                            <div
                                              className={`px-1.5 py-1 rounded border ${OEE_METRIC_COLORS.quality.badgeClass}`}
                                            >
                                              Q: {item.qualityPct}%
                                            </div>
                                          </div>
                                        ) : (
                                          <div className="text-[11px] text-slate-400 italic">
                                            No machine runs logged in this shift
                                          </div>
                                        )}

                                        {/* Row 4: DT Breakdown */}
                                        {hasMachines && (
                                          <div className="pt-0.5 flex items-center justify-between gap-2 flex-wrap">
                                            <DtBreakdownPills
                                              dtBreakdown={item.dtBreakdown}
                                              totalShiftMinutes={item.totalShiftMin}
                                              maxWidthClass=""
                                            />
                                            <span
                                              className={`text-[10px] font-mono font-bold ${TOTAL_DOWNTIME_THEME.textClass}`}
                                            >
                                              DT: {item.totalDowntimeMin}m
                                            </span>
                                          </div>
                                        )}

                                        {/* Expandable Machine Drawer */}
                                        {hasMachines && isItemExpanded && (
                                          <div className="mt-1.5 pl-2.5 border-l-2 border-slate-300 space-y-1.5">
                                            {item.machines.map((m) => (
                                              <div
                                                key={`${itemExpandKey}_mobm_${m.rowKey}`}
                                                className="p-2 rounded bg-slate-50 border border-slate-200 text-[11px] space-y-1"
                                              >
                                                <div className="flex items-start justify-between gap-2">
                                                  <div className="min-w-0">
                                                    {m.machineId ? (
                                                      <Link
                                                        href={buildDayMachineHref(m.machineId, p.periodKey)}
                                                        prefetch={true}
                                                        onClick={() =>
                                                          triggerRouteProgressStart(
                                                            buildDayMachineHref(m.machineId, p.periodKey)
                                                          )
                                                        }
                                                        className="font-bold text-blue-600 hover:underline inline-flex items-center gap-1"
                                                      >
                                                        <span>{m.machineName}</span>
                                                        <ExternalLink className="w-3 h-3 opacity-70" />
                                                      </Link>
                                                    ) : (
                                                      <span className="font-bold text-slate-900">
                                                        {m.machineName}
                                                      </span>
                                                    )}
                                                    <div className="text-[10px] text-slate-600">
                                                      {m.line} · {m.operation}
                                                      {m.operatorName !== "—" ? ` · ${m.operatorName}` : ""}
                                                    </div>
                                                  </div>
                                                  <span
                                                    className={`px-1.5 py-0.2 rounded text-[10px] font-extrabold border shrink-0 ${getOeeBadgeClass(
                                                      m.oeePct
                                                    )}`}
                                                  >
                                                    {m.oeePct}%
                                                  </span>
                                                </div>
                                                <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-slate-700">
                                                  <span>
                                                    Ops: <strong>{m.actualOutput}</strong> / {m.targetOutput}
                                                  </span>
                                                  <span className={TOTAL_DOWNTIME_THEME.textClass}>
                                                    DT: {m.totalDowntimeMin}m
                                                  </span>
                                                  <span>
                                                    A:{m.availabilityPct}% P:
                                                    {m.productivityPct !== null ? `${m.productivityPct}%` : "–"} Q:
                                                    {m.qualityPct}%
                                                  </span>
                                                </div>
                                                <DtBreakdownPills
                                                  dtBreakdown={m.dtBreakdown}
                                                  totalShiftMinutes={m.totalShiftMin}
                                                  maxWidthClass=""
                                                />
                                              </div>
                                            ))}
                                          </div>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>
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
                    <th className="px-3 py-2.5">
                      {periodGranularity === "day" ? "Date" : "ISO Week Range"}
                    </th>
                    <th className="px-3 py-2.5">Items Produced</th>
                    <th className="px-3 py-2.5 text-right">Target (Std)</th>
                    <th className="px-3 py-2.5 text-right">Actual Output</th>
                    <th className="px-3 py-2.5 text-right">Good Output</th>
                    <th className="px-3 py-2.5 text-right text-emerald-400" title="Authoritative Total Production (Pre-QC - 100% Assumed Passed)">Total Prod (Pre-QC)</th>
                    <th className="px-3 py-2.5 text-right">Downtime</th>
                    <th className="px-3 py-2.5 whitespace-nowrap">DT Breakdown</th>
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
                          <td className="px-3 py-2 align-middle">
                            <DtBreakdownPills
                              dtBreakdown={p.metrics.breakdownTotals}
                              totalShiftMinutes={p.metrics.plannedMinutes}
                            />
                          </td>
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
                          <tr className="bg-slate-50/90">
                            <td colSpan={12} className="p-0 border-b border-slate-200 font-sans">
                              <div className="p-3 space-y-3">
                                {isMachineOrOperatorScoped && (
                                  <div className="flex items-center justify-end">
                                    <span className="text-[10px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded">
                                      Pre-QC totals reflect full shift counts for matching items
                                    </span>
                                  </div>
                                )}

                                {p.shifts.length === 0 ? (
                                  <div className="p-4 text-center text-slate-400 italic bg-white border border-slate-200 rounded-md">
                                    No shift production or machine logs recorded for this date.
                                  </div>
                                ) : (
                                  p.shifts.map((sg) => {
                                    const expandableItems = sg.items.filter(
                                      (it) => it.machines.length > 0
                                    );
                                    const allMachinesExpanded =
                                      expandableItems.length > 0 &&
                                      expandableItems.every((it) =>
                                        expandedDayShiftItems.has(
                                          `${p.periodKey}||${sg.shift}||${it.canonicalKey}`
                                        )
                                      );

                                    return (
                                      <div
                                        key={`${p.periodKey}_desk_${sg.shift}`}
                                        className="bg-white border border-slate-200 rounded-lg overflow-hidden shadow-2xs"
                                      >
                                        {/* Shift Header Band */}
                                        <div className="px-3.5 py-2.5 bg-slate-100/90 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2.5">
                                          <div className="flex items-center gap-2 flex-wrap">
                                            <span
                                              className="px-2.5 py-0.5 rounded bg-slate-900 text-white text-xs font-extrabold tracking-wide"
                                              title={sg.shift}
                                            >
                                              {sg.shiftShortLabel}
                                            </span>
                                            {sg.incharges.map((inc) => (
                                              <span
                                                key={inc}
                                                className="px-2 py-0.5 rounded bg-white border border-slate-200 text-[11px] font-semibold text-slate-700"
                                              >
                                                Sup: {inc}
                                              </span>
                                            ))}
                                            <button
                                              type="button"
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                setShiftSheetModal({
                                                  date: p.periodKey,
                                                  shift: sg.shift,
                                                  line:
                                                    selectedLines.length === 1
                                                      ? selectedLines[0]
                                                      : undefined,
                                                });
                                              }}
                                              className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-bold text-blue-700 bg-white hover:bg-blue-50 border border-blue-200 rounded transition-colors cursor-pointer"
                                              title={`Inspect Daily Shift Sheet for ${formatDisplayDate(p.periodKey)} · ${sg.shiftShortLabel}`}
                                            >
                                              <FileText className="w-3 h-3" />
                                              <span>View Shift Sheet</span>
                                            </button>
                                            {expandableItems.length > 0 && (
                                              <button
                                                type="button"
                                                onClick={(e) => {
                                                  e.stopPropagation();
                                                  expandCollapseShiftMachines(
                                                    p.periodKey,
                                                    sg,
                                                    !allMachinesExpanded
                                                  );
                                                }}
                                                className="text-[11px] font-semibold text-slate-600 hover:text-slate-900 underline underline-offset-2 cursor-pointer"
                                              >
                                                {allMachinesExpanded
                                                  ? "Collapse Machines"
                                                  : "Expand Machines"}
                                              </button>
                                            )}
                                          </div>

                                          {/* Compact Shift Totals */}
                                          <div className="flex items-center gap-2.5 flex-wrap text-xs">
                                            <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 font-semibold">
                                              Pre-QC:{" "}
                                              <strong className="font-mono">
                                                {sg.totalPreQcProd.toLocaleString()} pcs
                                              </strong>
                                            </span>
                                            {sg.qcInspectedQty > 0 ? (
                                              <span
                                                className={`px-2 py-0.5 rounded border font-semibold ${OEE_METRIC_COLORS.quality.badgeClass}`}
                                                title={`Passed: ${sg.qcPassedQty} · Rework: ${sg.qcReworkQty} · Rejected: ${sg.qcRejectedQty}`}
                                              >
                                                QC Pass:{" "}
                                                <strong className="font-mono">
                                                  {sg.qcPassedQty}/{sg.qcInspectedQty}
                                                </strong>{" "}
                                                ({sg.qcPassPct}%)
                                              </span>
                                            ) : (
                                              <span className="px-2 py-0.5 rounded bg-slate-200/70 text-slate-600 text-[11px] font-semibold">
                                                QC: Pending
                                              </span>
                                            )}
                                            <span className="text-slate-700 font-mono">
                                              Ops: <strong>{sg.actualOutput.toLocaleString()}</strong>
                                            </span>
                                            <span
                                              className={`font-mono font-bold ${TOTAL_DOWNTIME_THEME.textClass}`}
                                            >
                                              DT: {sg.totalDowntimeMin}m
                                            </span>
                                            <DtBreakdownPills
                                              dtBreakdown={sg.dtBreakdown}
                                              totalShiftMinutes={sg.totalShiftMin}
                                              maxWidthClass="max-w-[240px]"
                                            />
                                            <span className="font-mono text-[11px] font-semibold inline-flex items-center gap-1 pl-1 border-l border-slate-300">
                                              <span className={OEE_METRIC_COLORS.availability.textClass}>
                                                {sg.availabilityPct}%
                                              </span>
                                              <span className="text-slate-400">·</span>
                                              <span
                                                className={
                                                  sg.productivityPct !== null
                                                    ? OEE_METRIC_COLORS.productivity.textClass
                                                    : "text-slate-400"
                                                }
                                              >
                                                {sg.productivityPct !== null
                                                  ? `${sg.productivityPct}%`
                                                  : "–"}
                                              </span>
                                              <span className="text-slate-400">·</span>
                                              <span className={OEE_METRIC_COLORS.quality.textClass}>
                                                {sg.qualityPct}%
                                              </span>
                                            </span>
                                            <span
                                              className={`px-2 py-0.5 rounded text-xs font-black border ${getOeeBadgeClass(
                                                sg.oeePct
                                              )}`}
                                            >
                                              {sg.oeePct}%
                                            </span>
                                          </div>
                                        </div>

                                        {/* Unified Item Table Inside Shift */}
                                        <div className="overflow-x-auto">
                                          <table className="w-full text-xs text-left">
                                            <thead className="bg-slate-800 text-slate-100 uppercase text-[10px] font-semibold">
                                              <tr>
                                                <th className="px-3 py-2">Item</th>
                                                <th className="px-3 py-2 text-right text-emerald-300 whitespace-nowrap">
                                                  Prod (Pre-QC)
                                                </th>
                                                <th className="px-3 py-2 text-right whitespace-nowrap">
                                                  QC Pass
                                                </th>
                                                <th className="px-3 py-2 text-right whitespace-nowrap">
                                                  Target / Ops
                                                </th>
                                                <th className="px-3 py-2 text-right">Downtime</th>
                                                <th className="px-3 py-2 whitespace-nowrap">
                                                  DT Breakdown
                                                </th>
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
                                              </tr>
                                            </thead>
                                            <tbody className="divide-y divide-slate-200">
                                              {sg.items.length === 0 ? (
                                                <tr>
                                                  <td
                                                    colSpan={10}
                                                    className="px-3 py-4 text-center text-slate-400 italic"
                                                  >
                                                    No items recorded for this shift.
                                                  </td>
                                                </tr>
                                              ) : (
                                                sg.items.map((item) => {
                                                  const itemExpandKey = `${p.periodKey}||${sg.shift}||${item.canonicalKey}`;
                                                  const isItemExpanded =
                                                    expandedDayShiftItems.has(itemExpandKey);
                                                  const hasMachines = item.machines.length > 0;

                                                  return (
                                                    <React.Fragment key={itemExpandKey}>
                                                      <tr
                                                        onClick={
                                                          hasMachines
                                                            ? () => toggleDayShiftItem(itemExpandKey)
                                                            : undefined
                                                        }
                                                        className={`transition-colors ${
                                                          hasMachines
                                                            ? isItemExpanded
                                                              ? "bg-sky-50/40 cursor-pointer"
                                                              : "hover:bg-slate-50/80 cursor-pointer"
                                                            : "hover:bg-slate-50/50"
                                                        }`}
                                                      >
                                                        {/* Item Column */}
                                                        <td className="px-3 py-2 font-sans">
                                                          <div className="flex items-start gap-1.5">
                                                            {hasMachines ? (
                                                              <span className="mt-0.5 text-slate-500 shrink-0">
                                                                {isItemExpanded ? (
                                                                  <ChevronDown className="w-3.5 h-3.5 text-blue-600" />
                                                                ) : (
                                                                  <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                                                                )}
                                                              </span>
                                                            ) : (
                                                              <span className="w-3.5 shrink-0" />
                                                            )}
                                                            <div className="min-w-0">
                                                              <div className="flex items-center gap-1.5 flex-wrap">
                                                                <span
                                                                  className={`font-bold ${
                                                                    item.isNoItemRow
                                                                      ? "text-slate-600 italic"
                                                                      : "text-slate-900"
                                                                  }`}
                                                                >
                                                                  {item.itemName}
                                                                </span>
                                                                {item.itemCode &&
                                                                  item.itemCode.trim().toLowerCase() !==
                                                                    item.itemName.trim().toLowerCase() && (
                                                                    <span className="text-[10px] font-mono font-bold text-slate-600 bg-slate-200 px-1.5 py-0.2 rounded">
                                                                      {item.itemCode}
                                                                    </span>
                                                                  )}
                                                                {item.lines.map((ln) => (
                                                                  <span
                                                                    key={ln}
                                                                    className="px-1.5 py-0.2 rounded bg-slate-100 border border-slate-200 text-[10px] font-semibold text-slate-700"
                                                                  >
                                                                    {ln}
                                                                  </span>
                                                                ))}
                                                                {hasMachines && (
                                                                  <span className="text-[10px] text-slate-500 font-medium">
                                                                    · {item.machineCount}{" "}
                                                                    {item.machineCount === 1
                                                                      ? "machine"
                                                                      : "machines"}
                                                                  </span>
                                                                )}
                                                                {item.splitRuns > 0 && (
                                                                  <span className="px-1.5 py-0.2 rounded bg-purple-100 text-purple-800 text-[10px] font-bold">
                                                                    {item.splitRuns} Split
                                                                  </span>
                                                                )}
                                                              </div>
                                                            </div>
                                                          </div>
                                                        </td>

                                                        {/* Prod (Pre-QC) */}
                                                        <td className="px-3 py-2 text-right font-mono tabular-nums bg-emerald-50/40 whitespace-nowrap">
                                                          {item.isNoItemRow ? (
                                                            <span className="text-slate-400">—</span>
                                                          ) : item.preQcProd > 0 ? (
                                                            <span className="font-extrabold text-emerald-800">
                                                              {item.preQcProd.toLocaleString()} pcs
                                                            </span>
                                                          ) : (
                                                            <span className="text-slate-400">0 pcs</span>
                                                          )}
                                                        </td>

                                                        {/* QC Pass */}
                                                        <td className="px-3 py-2 text-right whitespace-nowrap">
                                                          {item.isNoItemRow ? (
                                                            <span className="text-slate-400">—</span>
                                                          ) : item.qcStatus === "completed" ? (
                                                            <span
                                                              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[11px] font-bold font-mono tabular-nums ${OEE_METRIC_COLORS.quality.badgeClass}`}
                                                              title={`Passed: ${item.qcPassedQty} · Rework: ${item.qcReworkQty} · Rejected: ${item.qcRejectedQty}`}
                                                            >
                                                              {item.qcPassedQty}/{item.qcInspectedQty} (
                                                              {item.qcPassPct}%)
                                                            </span>
                                                          ) : (
                                                            <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-[10px] font-semibold text-slate-600">
                                                              Pending
                                                            </span>
                                                          )}
                                                        </td>

                                                        {/* Target / Ops */}
                                                        <td className="px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                                                          {hasMachines ? (
                                                            <>
                                                              <span className="font-bold text-slate-900">
                                                                {item.actualOutput.toLocaleString()}
                                                              </span>{" "}
                                                              <span className="text-slate-400 font-normal">
                                                                / {item.targetOutput.toLocaleString()}
                                                              </span>
                                                            </>
                                                          ) : (
                                                            <span className="text-slate-400">—</span>
                                                          )}
                                                        </td>

                                                        {/* Downtime */}
                                                        <td
                                                          className={`px-3 py-2 text-right font-mono tabular-nums ${TOTAL_DOWNTIME_THEME.textClass}`}
                                                        >
                                                          {hasMachines ? `${item.totalDowntimeMin}m` : "—"}
                                                        </td>

                                                        {/* DT Breakdown */}
                                                        <td className="px-3 py-2 align-middle">
                                                          {hasMachines ? (
                                                            <DtBreakdownPills
                                                              dtBreakdown={item.dtBreakdown}
                                                              totalShiftMinutes={item.totalShiftMin}
                                                            />
                                                          ) : (
                                                            <span className="text-slate-400 text-xs">—</span>
                                                          )}
                                                        </td>

                                                        {/* Avail % */}
                                                        <td
                                                          className={`px-3 py-2 text-right font-mono tabular-nums ${
                                                            hasMachines
                                                              ? OEE_METRIC_COLORS.availability.cellClass
                                                              : "text-slate-400"
                                                          }`}
                                                        >
                                                          {hasMachines ? `${item.availabilityPct}%` : "—"}
                                                        </td>

                                                        {/* Prod % */}
                                                        <td className="px-3 py-2 text-right font-mono tabular-nums">
                                                          {hasMachines
                                                            ? renderProdBadge(item.productivityPct)
                                                            : "—"}
                                                        </td>

                                                        {/* Quality % */}
                                                        <td
                                                          className={`px-3 py-2 text-right font-mono tabular-nums ${
                                                            hasMachines
                                                              ? OEE_METRIC_COLORS.quality.cellClass
                                                              : "text-slate-400"
                                                          }`}
                                                        >
                                                          {hasMachines ? `${item.qualityPct}%` : "—"}
                                                        </td>

                                                        {/* OEE % */}
                                                        <td className="px-3 py-2 text-right font-mono tabular-nums">
                                                          {hasMachines ? (
                                                            <span
                                                              className={`px-1.5 py-0.5 rounded text-[11px] font-extrabold border ${getOeeBadgeClass(
                                                                item.oeePct
                                                              )}`}
                                                            >
                                                              {item.oeePct}%
                                                            </span>
                                                          ) : (
                                                            <span className="text-slate-400">—</span>
                                                          )}
                                                        </td>
                                                      </tr>

                                                      {/* 1-Click Machine Drilldown Sub-Rows */}
                                                      {hasMachines &&
                                                        isItemExpanded &&
                                                        item.machines.map((m) => (
                                                          <tr
                                                            key={`${itemExpandKey}_m_${m.rowKey}`}
                                                            className="bg-slate-50/80 hover:bg-slate-100/70 transition-colors"
                                                          >
                                                            <td className="py-1.5 pr-3 pl-7 border-l-2 border-slate-300 font-sans">
                                                              <div className="flex items-center gap-1.5 flex-wrap">
                                                                <span className="text-slate-400">↳</span>
                                                                {m.machineId ? (
                                                                  <Link
                                                                    href={buildDayMachineHref(
                                                                      m.machineId,
                                                                      p.periodKey
                                                                    )}
                                                                    prefetch={true}
                                                                    onClick={(e) => {
                                                                      e.stopPropagation();
                                                                      triggerRouteProgressStart(
                                                                        buildDayMachineHref(
                                                                          m.machineId,
                                                                          p.periodKey
                                                                        )
                                                                      );
                                                                    }}
                                                                    className="font-bold text-blue-600 hover:text-blue-800 hover:underline inline-flex items-center gap-1"
                                                                    title={`Inspect ${m.machineName} on ${formatDisplayDate(p.periodKey)}`}
                                                                  >
                                                                    <span>{m.machineName}</span>
                                                                    <ExternalLink className="w-3 h-3 opacity-70" />
                                                                  </Link>
                                                                ) : (
                                                                  <span className="font-bold text-slate-800">
                                                                    {m.machineName}
                                                                  </span>
                                                                )}
                                                                {m.isTempMachine && (
                                                                  <span className="px-1 py-0.2 rounded bg-amber-100 text-amber-800 text-[10px] font-bold">
                                                                    TEMP
                                                                  </span>
                                                                )}
                                                                {m.isSplitRun && (
                                                                  <span className="px-1 py-0.2 rounded bg-purple-100 text-purple-800 text-[10px] font-bold">
                                                                    Run #{m.runNo}
                                                                  </span>
                                                                )}
                                                                {m.line && (
                                                                  <span className="px-1.5 py-0.2 rounded bg-slate-200/80 text-[10px] font-semibold text-slate-700">
                                                                    {m.line}
                                                                  </span>
                                                                )}
                                                                <span className="text-[11px] text-slate-600">
                                                                  {m.operation}
                                                                  {m.operatorName !== "—"
                                                                    ? ` · ${m.operatorName}`
                                                                    : ""}
                                                                </span>
                                                              </div>
                                                            </td>
                                                            <td className="px-3 py-1.5 text-right text-slate-400">
                                                              —
                                                            </td>
                                                            <td className="px-3 py-1.5 text-right text-slate-400">
                                                              —
                                                            </td>
                                                            <td className="px-3 py-1.5 text-right font-mono tabular-nums text-slate-800 whitespace-nowrap">
                                                              <span className="font-semibold">
                                                                {m.actualOutput.toLocaleString()}
                                                              </span>{" "}
                                                              <span className="text-slate-400">
                                                                / {m.targetOutput.toLocaleString()}
                                                              </span>
                                                            </td>
                                                            <td
                                                              className={`px-3 py-1.5 text-right font-mono tabular-nums ${TOTAL_DOWNTIME_THEME.textClass}`}
                                                            >
                                                              {m.totalDowntimeMin}m
                                                            </td>
                                                            <td className="px-3 py-1.5 align-middle">
                                                              <DtBreakdownPills
                                                                dtBreakdown={m.dtBreakdown}
                                                                totalShiftMinutes={m.totalShiftMin}
                                                              />
                                                            </td>
                                                            <td
                                                              className={`px-3 py-1.5 text-right font-mono tabular-nums ${OEE_METRIC_COLORS.availability.cellClass}`}
                                                            >
                                                              {m.availabilityPct}%
                                                            </td>
                                                            <td className="px-3 py-1.5 text-right font-mono tabular-nums">
                                                              {renderProdBadge(m.productivityPct)}
                                                            </td>
                                                            <td
                                                              className={`px-3 py-1.5 text-right font-mono tabular-nums ${OEE_METRIC_COLORS.quality.cellClass}`}
                                                            >
                                                              {m.qualityPct}%
                                                            </td>
                                                            <td className="px-3 py-1.5 text-right font-mono tabular-nums">
                                                              <span
                                                                className={`px-1.5 py-0.2 rounded text-[11px] font-bold border ${getOeeBadgeClass(
                                                                  m.oeePct
                                                                )}`}
                                                              >
                                                                {m.oeePct}%
                                                              </span>
                                                            </td>
                                                          </tr>
                                                        ))}
                                                    </React.Fragment>
                                                  );
                                                })
                                              )}
                                            </tbody>
                                          </table>
                                        </div>
                                      </div>
                                    );
                                  })
                                )}
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
                {periodRollups.length > 0 && (
                  <tfoot className="bg-slate-100 border-t-2 border-slate-300 font-mono font-bold text-slate-900 sticky bottom-0 z-10">
                    <tr>
                      <td colSpan={2} className="px-3 py-2.5 font-sans font-extrabold text-slate-900">
                        GRAND TOTALS ({periodRollups.length}{" "}
                        {periodGranularity === "day"
                          ? periodRollups.length === 1
                            ? "Day"
                            : "Days"
                          : periodRollups.length === 1
                          ? "Week"
                          : "Weeks"}
                        )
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
                      <td className="px-3 py-2.5 text-right font-black text-emerald-800 bg-emerald-50/70 tabular-nums">
                        {periodRollups
                          .reduce((sum, p) => sum + (p.preQcProduction ?? p.finishedProduction ?? 0), 0)
                          .toLocaleString()}
                      </td>
                      <td className={`px-3 py-2.5 text-right tabular-nums ${TOTAL_DOWNTIME_THEME.textClass}`}>
                        {overallMetrics.downtimeMinutes}m
                      </td>
                      <td className="px-3 py-2 align-middle">
                        <DtBreakdownPills
                          dtBreakdown={overallMetrics.breakdownTotals}
                          totalShiftMinutes={overallMetrics.plannedMinutes}
                        />
                      </td>
                      <td className={`px-3 py-2.5 text-right tabular-nums ${OEE_METRIC_COLORS.availability.cellClass}`}>
                        {overallMetrics.availabilityPct}%
                      </td>
                      <td
                        className="px-3 py-2.5 text-right tabular-nums"
                        title={buildProductivityTooltip(overallMetrics.totalActual, overallProductivity)}
                      >
                        {renderProdBadge(overallProductivity.productivityPct)}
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
                    </tr>
                  </tfoot>
                )}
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

                          <div className="pt-1 border-t border-slate-100">
                            <DtBreakdownPills
                              dtBreakdown={m.metrics.breakdownTotals}
                              totalShiftMinutes={m.metrics.plannedMinutes}
                              maxWidthClass=""
                            />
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
                      <th className="px-3 py-2.5 whitespace-nowrap">DT Breakdown</th>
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
                        <td colSpan={13} className="px-3 py-8 text-center text-slate-500 font-sans italic">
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
                              <td className="px-3 py-2 align-middle">
                                <DtBreakdownPills
                                  dtBreakdown={group.metrics.breakdownTotals}
                                  totalShiftMinutes={group.metrics.plannedMinutes}
                                />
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
                              <td className="px-3 py-2 align-middle">
                                <DtBreakdownPills
                                  dtBreakdown={m.metrics.breakdownTotals}
                                  totalShiftMinutes={m.metrics.plannedMinutes}
                                />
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
                        <td className="px-3 py-2 align-middle">
                          <DtBreakdownPills
                            dtBreakdown={overallMetrics.breakdownTotals}
                            totalShiftMinutes={overallMetrics.plannedMinutes}
                          />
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
        itemGroups={masterData?.itemGroups || []}
        itemCountByGroupKey={availableFilterOptions.itemCountByGroupKey}
        availableItems={availableFilterOptions.items}
        availableMachines={availableFilterOptions.machines}
        selectedLines={selectedLines}
        selectedShifts={selectedShifts}
        selectedGroupKeys={selectedGroupKeys}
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
