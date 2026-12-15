"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FileSpreadsheet,
  History,
  Layers,
  X,
} from "lucide-react";
import {
  MachineShiftRow,
  QcBatchInspection,
  QcDefectAttribution,
  ShiftItemProductionRow,
  ShiftLineInchargeRecord,
} from "@/types";
import { getLastWorkingDayBundle } from "@/actions/shiftActions";
import { useDashboardShell } from "@/components/DashboardShellContext";
import { useFeedback } from "@/context/FeedbackContext";
import { ExecutiveKpiStrip } from "@/components/ExecutiveKpiStrip";
import { DatePickerInput } from "@/components/DatePickerInput";
import { DtBreakdownPills } from "@/components/DtBreakdownPills";
import { Spinner, triggerRouteProgressStart } from "@/components/LoadingIndicators";
import {
  buildCanonicalItemLookup,
  getItemGroupDisplayLabel,
  getItemGroupKey,
  matchesSelectedItemGroups,
  resolveCanonicalItem,
  UNGROUPED_GROUP_KEY,
} from "@/lib/itemKey";
import { ItemGroupFilterPopover } from "@/components/ItemGroupFilterControl";
import { formatDisplayDate } from "@/lib/dateFormat";
import { OEE_METRIC_COLORS } from "@/lib/metricColors";
import { TOTAL_DOWNTIME_THEME } from "@/services/downtimePalette";
import { ROUTES, withAnalyticsParams } from "@/lib/routes";
import {
  buildShiftLineInchargeLookup,
  calculateOeeMetrics,
  enrichShiftLogs,
  EnrichedAnalyticsRow,
} from "@/services/analyticsEngine";
import {
  buildYesterdayTree,
  createItemMetaResolver,
  getYesterdayGroupByButtonLabel,
  NO_ITEM_GROUP_KEY,
  YesterdayGroupProductionSummary,
  YesterdayLeafMachineRow,
  YesterdaySecondaryGroup,
  YesterdaySortKey,
} from "@/lib/yesterdayDt";

function getOeeBadgeClass(oee: number): string {
  if (oee >= 85) return "bg-emerald-100 text-emerald-800 border-emerald-300";
  if (oee >= 65) return "bg-amber-100 text-amber-800 border-amber-300";
  return "bg-rose-100 text-rose-800 border-rose-300";
}

function renderProdBadge(pct: number | null) {
  if (pct === null) {
    return <span className="text-slate-300 font-normal">–</span>;
  }
  return (
    <span
      className={`px-1.5 py-0.5 rounded text-[11px] font-bold border ${OEE_METRIC_COLORS.productivity.badgeClass}`}
    >
      {pct}%
    </span>
  );
}

function shiftIsoDateLocal(isoDate: string, deltaDays: number): string {
  const parts = (isoDate || "").split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => isNaN(n))) return isoDate;
  const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + deltaDays));
  return d.toISOString().slice(0, 10);
}

export const YesterdayReportView: React.FC = () => {
  const { setSourceLoading, notifySuccess, notifyError } = useFeedback();
  const { masterData } = useDashboardShell();

  const [defaultLastWorkingDate, setDefaultLastWorkingDate] = useState<
    string | null
  >(null);
  const [lastWorkingDate, setLastWorkingDate] = useState<string | null>(null);
  const [logs, setLogs] = useState<MachineShiftRow[]>([]);
  const [itemProduction, setItemProduction] = useState<
    ShiftItemProductionRow[]
  >([]);
  const [incharges, setIncharges] = useState<ShiftLineInchargeRecord[]>([]);
  const [qcInspections, setQcInspections] = useState<QcBatchInspection[]>([]);
  const [qcAttributions, setQcAttributions] = useState<QcDefectAttribution[]>(
    []
  );
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [hasLoaded, setHasLoaded] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Filters & Grouping
  const [selectedLineFilter, setSelectedLineFilter] = useState<string>("ALL");
  const [selectedGroupKeys, setSelectedGroupKeys] = useState<string[]>([]);
  const [groupByShift, setGroupByShift] = useState<boolean>(false);
  const [groupBySecondary, setGroupBySecondary] =
    useState<YesterdaySecondaryGroup>("line");
  const [isGroupByOpen, setIsGroupByOpen] = useState<boolean>(false);

  // Sorting & Expansion
  const [sortKey, setSortKey] = useState<YesterdaySortKey>("oee");
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">("desc");
  const [expandedMachineKeys, setExpandedMachineKeys] = useState<Set<string>>(
    new Set()
  );
  const [isExporting, setIsExporting] = useState<boolean>(false);

  const isMountedRef = useRef(true);
  const activeRequestIdRef = useRef(0);
  const groupByDropdownRef = useRef<HTMLDivElement | null>(null);

  const todayIst = useMemo(
    () =>
      new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Kolkata",
      }).format(new Date()),
    []
  );

  useEffect(() => {
    setSourceLoading("yesterday", isLoading);
    return () => setSourceLoading("yesterday", false);
  }, [isLoading, setSourceLoading]);

  // Close Group By popover on outside click or Escape
  useEffect(() => {
    if (!isGroupByOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (
        groupByDropdownRef.current &&
        !groupByDropdownRef.current.contains(e.target as Node)
      ) {
        setIsGroupByOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsGroupByOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [isGroupByOpen]);

  const fetchReportForDate = useCallback(
    async (exactDate?: string) => {
      const reqId = ++activeRequestIdRef.current;
      setIsLoading(true);
      setLoadError(null);
      try {
        const bundle = await getLastWorkingDayBundle(undefined, exactDate);
        if (!isMountedRef.current || reqId !== activeRequestIdRef.current) return;
        setLastWorkingDate(bundle.date);
        if (!exactDate) {
          setDefaultLastWorkingDate(bundle.date);
        }
        setLogs(bundle.logs || []);
        setItemProduction(bundle.itemProduction || []);
        setIncharges(bundle.incharges || []);
        setQcInspections(bundle.qcInspections || []);
        setQcAttributions(bundle.qcAttributions || []);
        setSelectedLineFilter("ALL");
        setExpandedMachineKeys(new Set());
        setHasLoaded(true);
      } catch (err) {
        if (!isMountedRef.current || reqId !== activeRequestIdRef.current) return;
        const msg =
          err instanceof Error ? err.message : "Failed to load day report.";
        setLoadError(msg);
        notifyError("Report Load Failed", msg);
      } finally {
        if (isMountedRef.current && reqId === activeRequestIdRef.current) {
          setIsLoading(false);
        }
      }
    },
    [notifyError]
  );

  useEffect(() => {
    isMountedRef.current = true;
    fetchReportForDate();
    return () => {
      isMountedRef.current = false;
      activeRequestIdRef.current += 1;
    };
  }, [fetchReportForDate]);

  const handleSelectReportDate = useCallback(
    (nextIsoDate: string) => {
      const cleaned = (nextIsoDate || "").trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(cleaned)) return;
      if (cleaned === lastWorkingDate) return;
      setLastWorkingDate(cleaned);
      fetchReportForDate(cleaned);
    },
    [lastWorkingDate, fetchReportForDate]
  );

  const inchargeLookupMap = useMemo(
    () => buildShiftLineInchargeLookup(incharges),
    [incharges]
  );

  const enrichedRows: EnrichedAnalyticsRow[] = useMemo(
    () =>
      enrichShiftLogs(logs, inchargeLookupMap, qcAttributions, qcInspections),
    [logs, inchargeLookupMap, qcAttributions, qcInspections]
  );

  const availableLines = useMemo(() => {
    const set = new Set<string>();
    for (const r of enrichedRows) {
      if (r.line?.trim()) set.add(r.line.trim());
    }
    for (const p of itemProduction) {
      if (p.line?.trim()) set.add(p.line.trim());
    }
    return Array.from(set).sort((a, b) => {
      const mA = /(\d+)/.exec(a);
      const mB = /(\d+)/.exec(b);
      if (mA && mB) {
        const d = Number(mA[1]) - Number(mB[1]);
        if (d !== 0) return d;
      }
      return a.localeCompare(b);
    });
  }, [enrichedRows, itemProduction]);

  const canonicalLookup = useMemo(
    () =>
      buildCanonicalItemLookup(
        masterData?.items,
        itemProduction,
        masterData?.itemGroups
      ),
    [masterData?.items, itemProduction, masterData?.itemGroups]
  );

  const itemCountByGroupKey = useMemo(() => {
    const counts: Record<string, number> = {};
    const seenKeys = new Set<string>();
    for (const it of masterData?.items || []) {
      const resolved = resolveCanonicalItem(
        { itemId: it.id, itemCode: it.itemCode, itemName: it.itemName },
        canonicalLookup
      );
      if (!resolved || seenKeys.has(resolved.canonicalKey)) continue;
      seenKeys.add(resolved.canonicalKey);
      const gk = getItemGroupKey(resolved.itemGroupId);
      counts[gk] = (counts[gk] ?? 0) + 1;
    }
    return counts;
  }, [masterData?.items, canonicalLookup]);

  const filteredRows = useMemo(() => {
    const hasGroupFilter = selectedGroupKeys.length > 0;
    const includeUngrouped = selectedGroupKeys.includes(UNGROUPED_GROUP_KEY);

    return enrichedRows.filter((r) => {
      if (
        selectedLineFilter !== "ALL" &&
        (r.line || "").trim() !== selectedLineFilter
      ) {
        return false;
      }
      if (hasGroupFilter) {
        const hasItemIdentity = Boolean(
          (r.itemName || "").trim() || (r.itemId || "").trim()
        );
        if (!hasItemIdentity) {
          if (!includeUngrouped) return false;
        } else {
          const resolved = resolveCanonicalItem(
            { itemId: r.itemId, itemName: r.itemName },
            canonicalLookup
          );
          if (
            !matchesSelectedItemGroups(
              resolved?.itemGroupId ?? null,
              selectedGroupKeys
            )
          ) {
            return false;
          }
        }
      }
      return true;
    });
  }, [enrichedRows, selectedLineFilter, selectedGroupKeys, canonicalLookup]);

  const filteredItemProduction = useMemo(() => {
    const hasGroupFilter = selectedGroupKeys.length > 0;
    return itemProduction.filter((p) => {
      if (
        selectedLineFilter !== "ALL" &&
        (p.line || "").trim() !== selectedLineFilter
      ) {
        return false;
      }
      if (hasGroupFilter) {
        const resolved = resolveCanonicalItem(
          {
            itemId: p.itemId,
            itemKey: p.itemKey,
            itemCode: p.itemCode,
            itemName: p.itemName,
          },
          canonicalLookup
        );
        if (
          !matchesSelectedItemGroups(
            resolved?.itemGroupId ?? null,
            selectedGroupKeys
          )
        ) {
          return false;
        }
      }
      return true;
    });
  }, [itemProduction, selectedLineFilter, selectedGroupKeys, canonicalLookup]);

  const filteredQcInspections = useMemo(() => {
    const hasGroupFilter = selectedGroupKeys.length > 0;
    return qcInspections.filter((q) => {
      if ((q.status || "").trim().toLowerCase() !== "completed") return false;
      if (
        selectedLineFilter !== "ALL" &&
        (q.line || "").trim() !== selectedLineFilter
      ) {
        return false;
      }
      if (hasGroupFilter) {
        const resolved = resolveCanonicalItem(
          {
            itemId: q.itemId,
            itemKey: q.itemKey,
            itemCode: q.itemCode,
            itemName: q.itemName,
          },
          canonicalLookup
        );
        if (
          !matchesSelectedItemGroups(
            resolved?.itemGroupId ?? null,
            selectedGroupKeys
          )
        ) {
          return false;
        }
      }
      return true;
    });
  }, [qcInspections, selectedLineFilter, selectedGroupKeys, canonicalLookup]);

  const overallMetrics = useMemo(
    () => calculateOeeMetrics(filteredRows),
    [filteredRows]
  );

  const resolveItem = useMemo(
    () =>
      createItemMetaResolver(
        masterData?.items,
        filteredItemProduction,
        masterData?.itemGroups
      ),
    [masterData?.items, filteredItemProduction, masterData?.itemGroups]
  );

  const treeGroups = useMemo(
    () =>
      buildYesterdayTree({
        enrichedRows: filteredRows,
        itemProduction: filteredItemProduction,
        qcInspections: filteredQcInspections,
        masterItems: masterData?.items,
        itemGroups: masterData?.itemGroups,
        groupByShift,
        groupBySecondary,
        resolveItem,
        sortKey,
        sortOrder,
      }),
    [
      filteredRows,
      filteredItemProduction,
      filteredQcInspections,
      masterData?.items,
      masterData?.itemGroups,
      groupByShift,
      groupBySecondary,
      resolveItem,
      sortKey,
      sortOrder,
    ]
  );

  const groupByButtonLabel = useMemo(
    () => getYesterdayGroupByButtonLabel(groupByShift, groupBySecondary),
    [groupByShift, groupBySecondary]
  );

  // Clear stale row-expansion keys when switching grouping structure
  useEffect(() => {
    setExpandedMachineKeys(new Set());
  }, [groupByShift, groupBySecondary]);

  const expandableKeys = useMemo(() => {
    if (groupByShift) return [];
    const keys: string[] = [];
    for (const grp of treeGroups) {
      for (const m of grp.machines) {
        if (m.shifts.length > 1) keys.push(m.rowKey);
      }
    }
    return keys;
  }, [treeGroups, groupByShift]);

  const allExpandableExpanded =
    expandableKeys.length > 0 &&
    expandableKeys.every((k) => expandedMachineKeys.has(k));

  const toggleExpandMachine = (rowKey: string) => {
    setExpandedMachineKeys((prev) => {
      const next = new Set(prev);
      if (next.has(rowKey)) next.delete(rowKey);
      else next.add(rowKey);
      return next;
    });
  };

  const handleToggleExpandAllShifts = () => {
    if (allExpandableExpanded) {
      setExpandedMachineKeys(new Set());
    } else {
      setExpandedMachineKeys(new Set(expandableKeys));
    }
  };

  const handleToggleShiftCheckbox = () => {
    setGroupByShift((prev) => !prev);
  };

  const handleToggleSecondaryCheckbox = (
    target: "line" | "item" | "itemGroup"
  ) => {
    setGroupBySecondary((prev) => (prev === target ? null : target));
  };

  const handleResetGrouping = () => {
    setGroupByShift(false);
    setGroupBySecondary("line");
  };

  const handleSort = (nextKey: YesterdaySortKey) => {
    if (sortKey === nextKey) {
      setSortOrder((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(nextKey);
      setSortOrder(
        nextKey === "machine" || nextKey === "line" ? "asc" : "desc"
      );
    }
  };

  const buildMachineDrilldownHref = useCallback(
    (machineId: string) => {
      const targetDate = lastWorkingDate || "";
      return withAnalyticsParams(ROUTES.ANALYTICS_MACHINE_DETAIL(machineId), {
        preset: "day",
        from: targetDate,
        to: targetDate,
      });
    },
    [lastWorkingDate]
  );

  const uniqueMachinesCount = useMemo(() => {
    const ids = new Set<string>();
    for (const r of filteredRows) {
      const id = (r.machineId || r.machineName || "").trim();
      if (id) ids.add(id);
    }
    return ids.size;
  }, [filteredRows]);

  const handleExportExcel = async () => {
    if (!lastWorkingDate || treeGroups.length === 0) {
      notifyError("No Data to Export", "No machine logs available for export.");
      return;
    }
    try {
      setIsExporting(true);
      const { exportYesterdayReportExcel } = await import(
        "@/services/excelExport"
      );
      const activeGroupFilterLabel =
        selectedGroupKeys.length > 0
          ? selectedGroupKeys
              .map((gk) => getItemGroupDisplayLabel(gk, masterData?.itemGroups))
              .join(", ")
          : undefined;
      await exportYesterdayReportExcel({
        date: lastWorkingDate,
        groups: treeGroups,
        overallMetrics,
        groupByLabel: groupByButtonLabel,
        activeLineFilter: selectedLineFilter,
        activeGroupFilter: activeGroupFilterLabel,
        uniqueMachinesCount,
      });
      notifySuccess(
        "Excel Export Complete",
        `Exported Yesterday Report (${formatDisplayDate(lastWorkingDate)} · ${groupByButtonLabel}).`
      );
    } catch (err) {
      console.error("Yesterday Excel export failed:", err);
      notifyError(
        "Export Failed",
        "An error occurred while exporting the Yesterday Report."
      );
    } finally {
      setIsExporting(false);
    }
  };

  const renderGroupProductionStrip = (
    production: YesterdayGroupProductionSummary | undefined,
    groupType: "shift" | "line" | "item" | "itemGroup" | "flat",
    options?: { compact?: boolean; orderQty?: number }
  ) => {
    const compact = Boolean(options?.compact);
    const orderQty = options?.orderQty ?? 0;
    const totalQty = production?.totalPreQcProd ?? 0;

    const fullLabel =
      groupType === "line"
        ? "Line Production (Pre-QC)"
        : groupType === "shift"
        ? "Shift Production (Pre-QC)"
        : groupType === "itemGroup"
        ? "Group Production (Pre-QC)"
        : groupType === "item"
        ? "Item Prod (Pre-QC)"
        : "Total Production (Pre-QC)";

    const shortLabel =
      groupType === "line"
        ? "Line Prod (Pre-QC)"
        : groupType === "shift"
        ? "Shift Prod (Pre-QC)"
        : groupType === "itemGroup"
        ? "Group Prod (Pre-QC)"
        : groupType === "item"
        ? "Prod (Pre-QC)"
        : "Total Prod (Pre-QC)";

    if (!production || totalQty <= 0) {
      return (
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-200/70 border border-slate-300/80 text-[10px] font-semibold text-slate-600">
            <span>{compact ? shortLabel : fullLabel}:</span>
            <strong className="font-mono">0 pcs</strong>
          </span>
          {groupType === "itemGroup" && orderQty > 0 && (
            <span className="inline-flex items-center px-2 py-0.5 rounded bg-indigo-50 border border-indigo-200 text-[10px] font-mono font-bold text-indigo-800">
              Order Target: {orderQty.toLocaleString()} pcs
            </span>
          )}
        </div>
      );
    }

    return (
      <div className="flex items-center gap-1.5 flex-wrap">
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-100 border border-emerald-300 text-[11px] font-bold text-emerald-900 whitespace-nowrap">
          <span>{compact ? shortLabel : fullLabel}:</span>
          <span className="font-mono font-extrabold">
            {totalQty.toLocaleString()} pcs
          </span>
        </span>
        {groupType === "itemGroup" && orderQty > 0 && (
          <span className="inline-flex items-center px-2 py-0.5 rounded bg-indigo-50 border border-indigo-200 text-[10px] font-mono font-bold text-indigo-800 whitespace-nowrap">
            Order Target: {orderQty.toLocaleString()} pcs
          </span>
        )}

        {groupType !== "item" &&
          production.items.map((it) => {
            const shiftSplitText =
              it.shiftBreakdown.length > 0
                ? ` (${it.shiftBreakdown
                    .map((sb) => `${sb.shift}: ${sb.qty.toLocaleString()}`)
                    .join(", ")})`
                : "";
            const qcText =
              it.qcStatus === "completed"
                ? ` · QC Pass: ${it.qcPassed}/${it.qcInspected} (${it.qcPassPct}%)`
                : " · QC: Pending";
            const tooltip = `${it.itemName}${
              it.itemCode ? ` (${it.itemCode})` : ""
            }: ${it.qty.toLocaleString()} pcs${shiftSplitText}${qcText}`;

            return (
              <span
                key={it.canonicalKey}
                title={tooltip}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white border border-emerald-200 text-[10px] font-semibold text-slate-800 shadow-2xs"
              >
                <span className="truncate max-w-[160px] sm:max-w-[220px]">
                  {it.itemName}
                </span>
                {it.itemCode &&
                  it.itemCode.trim().toLowerCase() !==
                    it.itemName.trim().toLowerCase() && (
                    <span className="text-[9px] font-mono text-slate-500">
                      ({it.itemCode})
                    </span>
                  )}
                <span className="font-mono font-bold text-emerald-700">
                  : {it.qty.toLocaleString()}
                </span>
              </span>
            );
          })}

        {production.qcInspectedTotal > 0 && (
          <span
            title={`Completed QC — Passed: ${production.qcPassedTotal} · Rework: ${production.qcReworkTotal} · Rejected: ${production.qcRejectedTotal}`}
            className={`inline-flex items-center px-2 py-0.5 rounded border text-[10px] font-bold whitespace-nowrap ${OEE_METRIC_COLORS.quality.badgeClass}`}
          >
            QC Pass: {production.qcPassedTotal}/{production.qcInspectedTotal} (
            {production.qcPassPct}%)
          </span>
        )}
      </div>
    );
  };

  const renderDesktopMachineBlock = (m: YesterdayLeafMachineRow) => {
    const isExpanded = !groupByShift && expandedMachineKeys.has(m.rowKey);
    const canExpand = !groupByShift && m.shifts.length > 1;
    return (
      <React.Fragment key={m.rowKey}>
        <tr className="hover:bg-slate-50/90 transition-colors">
          <td className="px-3 py-2 font-sans whitespace-nowrap">
            <div className="flex items-center gap-1.5 flex-wrap">
              {!groupByShift ? (
                <button
                  type="button"
                  disabled={!canExpand}
                  onClick={() => canExpand && toggleExpandMachine(m.rowKey)}
                  className={`inline-flex items-center gap-1.5 text-left ${
                    canExpand
                      ? "cursor-pointer text-slate-900 hover:text-blue-700"
                      : "cursor-default text-slate-900"
                  }`}
                  title={
                    canExpand
                      ? "Click to expand per-shift breakdown"
                      : "Single shift run"
                  }
                >
                  <span
                    className={`w-4 h-4 inline-flex items-center justify-center rounded ${
                      canExpand
                        ? "bg-slate-100 text-slate-700"
                        : "text-slate-300"
                    }`}
                  >
                    {isExpanded ? (
                      <ChevronDown className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5" />
                    )}
                  </span>
                  <span className="font-bold text-slate-900">
                    {m.machineName}
                  </span>
                </button>
              ) : (
                <span className="font-bold text-slate-900">{m.machineName}</span>
              )}
              {!groupByShift && (
                <span
                  className={`px-1.5 py-0.2 rounded text-[10px] font-semibold ${
                    canExpand
                      ? "bg-slate-100 text-slate-700 border border-slate-200"
                      : "text-slate-400"
                  }`}
                >
                  {m.shifts.length}{" "}
                  {m.shifts.length === 1 ? "shift" : "shifts"}
                </span>
              )}
              {groupByShift && m.operators.length > 0 && (
                <span className="text-[10px] text-slate-500 font-medium truncate max-w-[140px]">
                  ({m.operators.join(", ")})
                </span>
              )}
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
          <td className="px-2.5 py-2 font-sans font-medium text-slate-700 whitespace-nowrap">
            {m.line}
          </td>
          <td className="px-2.5 py-2 text-center tabular-nums">
            <span className="font-semibold text-slate-700">{m.runsCount}</span>
            {m.splitRunsCount > 0 && (
              <span className="ml-1 px-1.5 py-0.2 rounded bg-purple-100 text-purple-800 text-[10px] font-bold">
                Split
              </span>
            )}
          </td>
          <td className="px-2.5 py-2 text-right text-slate-600 tabular-nums">
            {Math.round(m.metrics.totalStd).toLocaleString()}
          </td>
          <td className="px-2.5 py-2 text-right font-bold text-slate-900 tabular-nums">
            {m.metrics.totalActual.toLocaleString()}
          </td>
          <td className="px-2.5 py-2 text-right font-bold text-emerald-700 tabular-nums">
            {m.metrics.goodOutput.toLocaleString()}
          </td>
          <td
            className={`px-2.5 py-2 text-right font-semibold tabular-nums ${TOTAL_DOWNTIME_THEME.textClass}`}
          >
            {m.metrics.downtimeMinutes}m
          </td>
          <td className="px-3 py-2 align-middle">
            <DtBreakdownPills pills={m.dtPills} />
          </td>
          <td
            className={`px-2.5 py-2 text-right tabular-nums ${OEE_METRIC_COLORS.availability.cellClass}`}
          >
            {m.metrics.availabilityPct}%
          </td>
          <td className="px-2.5 py-2 text-right tabular-nums">
            {renderProdBadge(m.metrics.productivityPctDisplay)}
          </td>
          <td
            className={`px-2.5 py-2 text-right tabular-nums ${OEE_METRIC_COLORS.quality.cellClass}`}
            title={`Good: ${m.metrics.goodOutput.toLocaleString()} / ${m.metrics.totalActual.toLocaleString()} pcs (${
              m.metrics.totalQcDefects ?? 0
            } QC defects: ${m.metrics.totalQcRework ?? 0} Rework, ${
              m.metrics.totalQcScrap ?? 0
            } Rejected)`}
          >
            {m.metrics.qualityPct}%
          </td>
          <td className="px-2.5 py-2 text-right">
            <span
              className={`px-2 py-0.5 rounded text-xs font-black border ${getOeeBadgeClass(
                m.metrics.oeePct
              )}`}
            >
              {m.metrics.oeePct}%
            </span>
          </td>
          <td className="px-2.5 py-2 text-center">
            <Link
              href={buildMachineDrilldownHref(m.machineId)}
              prefetch={true}
              onClick={() =>
                triggerRouteProgressStart(buildMachineDrilldownHref(m.machineId))
              }
              className="inline-flex p-1 text-slate-400 hover:text-blue-600 transition-colors"
              title="View Machine Analytics Drilldown"
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </Link>
          </td>
        </tr>

        {canExpand &&
          isExpanded &&
          m.shifts.map((sh) => (
            <tr
              key={sh.shiftKey}
              className="bg-slate-50/80 hover:bg-slate-100/70 transition-colors text-[11px]"
            >
              <td className="py-1.5 pr-3 pl-7 border-l-2 border-slate-300 font-sans whitespace-nowrap">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="px-1.5 py-0.5 rounded bg-slate-200 text-slate-800 text-[10px] font-bold">
                    {sh.shiftLabel}
                  </span>
                  {sh.operators.length > 0 && (
                    <span className="text-[11px] text-slate-600 truncate max-w-[160px]">
                      {sh.operators.join(", ")}
                    </span>
                  )}
                </div>
              </td>
              <td className="px-2.5 py-1.5 font-sans text-slate-500 whitespace-nowrap">
                {m.line}
              </td>
              <td className="px-2.5 py-1.5 text-center text-slate-600 tabular-nums">
                {sh.runsCount}
                {sh.splitRunsCount > 0 && (
                  <span className="ml-1 text-[10px] font-semibold text-purple-700">
                    (Split)
                  </span>
                )}
              </td>
              <td className="px-2.5 py-1.5 text-right text-slate-500 tabular-nums">
                {Math.round(sh.metrics.totalStd).toLocaleString()}
              </td>
              <td className="px-2.5 py-1.5 text-right font-semibold text-slate-800 tabular-nums">
                {sh.metrics.totalActual.toLocaleString()}
              </td>
              <td className="px-2.5 py-1.5 text-right font-semibold text-emerald-700 tabular-nums">
                {sh.metrics.goodOutput.toLocaleString()}
              </td>
              <td
                className={`px-2.5 py-1.5 text-right font-medium tabular-nums ${TOTAL_DOWNTIME_THEME.textClass}`}
              >
                {sh.metrics.downtimeMinutes}m
              </td>
              <td className="px-3 py-1.5 align-middle">
                <DtBreakdownPills pills={sh.dtPills} />
              </td>
              <td
                className={`px-2.5 py-1.5 text-right tabular-nums ${OEE_METRIC_COLORS.availability.cellClass}`}
              >
                {sh.metrics.availabilityPct}%
              </td>
              <td className="px-2.5 py-1.5 text-right tabular-nums">
                {renderProdBadge(sh.metrics.productivityPctDisplay)}
              </td>
              <td
                className={`px-2.5 py-1.5 text-right tabular-nums ${OEE_METRIC_COLORS.quality.cellClass}`}
                title={`Good: ${sh.metrics.goodOutput.toLocaleString()} / ${sh.metrics.totalActual.toLocaleString()} pcs (${
                  sh.metrics.totalQcDefects ?? 0
                } QC defects: ${sh.metrics.totalQcRework ?? 0} Rework, ${
                  sh.metrics.totalQcScrap ?? 0
                } Rejected)`}
              >
                {sh.metrics.qualityPct}%
              </td>
              <td className="px-2.5 py-1.5 text-right">
                <span
                  className={`px-1.5 py-0.5 rounded text-[11px] font-bold border ${getOeeBadgeClass(
                    sh.metrics.oeePct
                  )}`}
                >
                  {sh.metrics.oeePct}%
                </span>
              </td>
              <td className="px-2.5 py-1.5 text-center">
                <Link
                  href={buildMachineDrilldownHref(m.machineId)}
                  prefetch={true}
                  onClick={() =>
                    triggerRouteProgressStart(
                      buildMachineDrilldownHref(m.machineId)
                    )
                  }
                  className="inline-flex p-1 text-slate-300 hover:text-blue-600 transition-colors"
                  title="View Machine Analytics Drilldown"
                >
                  <ExternalLink className="w-3 h-3" />
                </Link>
              </td>
            </tr>
          ))}
      </React.Fragment>
    );
  };

  const renderMobileMachineCard = (m: YesterdayLeafMachineRow) => {
    const isExpanded = !groupByShift && expandedMachineKeys.has(m.rowKey);
    const canExpand = !groupByShift && m.shifts.length > 1;
    return (
      <div
        key={`mob_m_${m.rowKey}`}
        className="rounded-xl border border-slate-200 bg-white shadow-2xs overflow-hidden"
      >
        <div className="p-3 space-y-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                {canExpand ? (
                  <button
                    type="button"
                    onClick={() => toggleExpandMachine(m.rowKey)}
                    className="inline-flex items-center gap-1 text-left cursor-pointer"
                  >
                    {isExpanded ? (
                      <ChevronDown className="w-4 h-4 text-slate-600 shrink-0" />
                    ) : (
                      <ChevronRight className="w-4 h-4 text-slate-600 shrink-0" />
                    )}
                    <span className="text-sm font-extrabold text-slate-900 truncate">
                      {m.machineName}
                    </span>
                  </button>
                ) : (
                  <span className="text-sm font-extrabold text-slate-900 truncate">
                    {m.machineName}
                  </span>
                )}
                {m.isTempMachine && (
                  <span className="px-1 py-0.2 rounded bg-amber-100 text-amber-800 text-[10px] font-bold">
                    TEMP
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5 text-[11px] text-slate-500 mt-0.5 flex-wrap">
                <span className="font-semibold text-slate-700">{m.line}</span>
                <span>·</span>
                {!groupByShift && (
                  <>
                    <span>
                      {m.shifts.length}{" "}
                      {m.shifts.length === 1 ? "shift" : "shifts"}
                    </span>
                    <span>·</span>
                  </>
                )}
                <span>
                  {m.runsCount} {m.runsCount === 1 ? "run" : "runs"}
                </span>
                {groupByShift && m.operators.length > 0 && (
                  <>
                    <span>·</span>
                    <span className="truncate">{m.operators.join(", ")}</span>
                  </>
                )}
                {canExpand && (
                  <button
                    type="button"
                    onClick={() => toggleExpandMachine(m.rowKey)}
                    className="text-blue-600 font-semibold underline underline-offset-2 cursor-pointer"
                  >
                    {isExpanded ? "Hide shifts" : "View shifts"}
                  </button>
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
              <div className="text-[9px] font-sans text-slate-500 uppercase">
                Act / Target
              </div>
              <div className="font-bold text-slate-900">
                {m.metrics.totalActual.toLocaleString()} /{" "}
                {Math.round(m.metrics.totalStd).toLocaleString()}
              </div>
            </div>
            <div className="p-1.5 rounded bg-emerald-50 border border-emerald-200">
              <div className="text-[9px] font-sans text-emerald-700 uppercase">
                Good
              </div>
              <div className="font-bold text-emerald-800">
                {m.metrics.goodOutput.toLocaleString()}
              </div>
            </div>
            <div className="p-1.5 rounded bg-rose-50 border border-rose-200">
              <div className="text-[9px] font-sans text-rose-700 uppercase">
                Downtime
              </div>
              <div className={`font-bold ${TOTAL_DOWNTIME_THEME.textClass}`}>
                {m.metrics.downtimeMinutes}m
              </div>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-1.5 text-[11px] font-mono">
            <div
              className={`px-2 py-1 rounded border text-center ${OEE_METRIC_COLORS.availability.badgeClass}`}
            >
              A: {m.metrics.availabilityPct}%
            </div>
            <div className="px-2 py-1 rounded border border-violet-200 bg-violet-50 text-violet-800 font-bold text-center">
              P:{" "}
              {m.metrics.productivityPctDisplay !== null
                ? `${m.metrics.productivityPctDisplay}%`
                : "–"}
            </div>
            <div
              className={`px-2 py-1 rounded border text-center ${OEE_METRIC_COLORS.quality.badgeClass}`}
            >
              Q: {m.metrics.qualityPct}%
            </div>
          </div>

          {m.dtPills.length > 0 && (
            <div className="pt-1 border-t border-slate-100">
              <DtBreakdownPills pills={m.dtPills} maxWidthClass="" />
            </div>
          )}

          <div className="pt-1 flex justify-end">
            <Link
              href={buildMachineDrilldownHref(m.machineId)}
              prefetch={true}
              onClick={() =>
                triggerRouteProgressStart(buildMachineDrilldownHref(m.machineId))
              }
              className="inline-flex items-center gap-1 text-xs font-bold text-blue-600 hover:text-blue-800"
            >
              <span>Inspect Machine</span>
              <ExternalLink className="w-3 h-3" />
            </Link>
          </div>
        </div>

        {canExpand && isExpanded && (
          <div className="border-t border-slate-200 bg-slate-50/90 divide-y divide-slate-200">
            {m.shifts.map((sh) => (
              <div
                key={`mob_sh_${sh.shiftKey}`}
                className="p-3 pl-4 border-l-2 border-slate-300 space-y-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                    <span className="px-1.5 py-0.5 rounded bg-slate-200 text-slate-900 text-[10px] font-bold">
                      {sh.shiftLabel}
                    </span>
                    {sh.operators.length > 0 && (
                      <span className="text-[11px] text-slate-600 truncate">
                        {sh.operators.join(", ")}
                      </span>
                    )}
                  </div>
                  <span
                    className={`px-1.5 py-0.5 rounded text-[11px] font-black border shrink-0 ${getOeeBadgeClass(
                      sh.metrics.oeePct
                    )}`}
                  >
                    {sh.metrics.oeePct}%
                  </span>
                </div>
                <div className="flex items-center justify-between text-[11px] font-mono text-slate-700">
                  <span>
                    Act: <strong>{sh.metrics.totalActual}</strong> /{" "}
                    {Math.round(sh.metrics.totalStd)}
                  </span>
                  <span className="text-emerald-700 font-bold">
                    Good: {sh.metrics.goodOutput}
                  </span>
                  <span className={TOTAL_DOWNTIME_THEME.textClass}>
                    DT: {sh.metrics.downtimeMinutes}m
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-1.5 text-[10px] font-mono">
                  <div
                    className={`px-1.5 py-0.5 rounded border text-center ${OEE_METRIC_COLORS.availability.badgeClass}`}
                  >
                    A: {sh.metrics.availabilityPct}%
                  </div>
                  <div className="px-1.5 py-0.5 rounded border border-violet-200 bg-violet-50 text-violet-800 font-bold text-center">
                    P:{" "}
                    {sh.metrics.productivityPctDisplay !== null
                      ? `${sh.metrics.productivityPctDisplay}%`
                      : "–"}
                  </div>
                  <div
                    className={`px-1.5 py-0.5 rounded border text-center ${OEE_METRIC_COLORS.quality.badgeClass}`}
                  >
                    Q: {sh.metrics.qualityPct}%
                  </div>
                </div>
                {sh.dtPills.length > 0 && (
                  <DtBreakdownPills pills={sh.dtPills} maxWidthClass="" />
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="w-full space-y-4 pb-16 md:pb-12">
      {/* ==================================================================== */}
      {/* 1. HEADER BAR                                                        */}
      {/* ==================================================================== */}
      <div className="bg-white rounded-xl border border-slate-200 px-3.5 py-3 shadow-2xs space-y-2.5">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2.5 min-w-0">
            <Link
              href={ROUTES.ANALYTICS_TAB("product")}
              prefetch={true}
              onClick={() =>
                triggerRouteProgressStart(ROUTES.ANALYTICS_TAB("product"))
              }
              className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-700 hover:text-slate-900 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to Analytics</span>
            </Link>

            <div className="flex items-center gap-2 flex-wrap min-w-0">
              <h1 className="text-sm sm:text-base font-extrabold text-slate-900 flex items-center gap-1.5">
                <History className="w-4 h-4 text-slate-700 shrink-0" />
                <span>Yesterday&apos;s Performance</span>
              </h1>
              <div className="inline-flex items-center rounded-lg border border-slate-300 bg-slate-900 text-white overflow-hidden">
                <button
                  type="button"
                  disabled={!lastWorkingDate || isLoading}
                  onClick={() =>
                    lastWorkingDate &&
                    handleSelectReportDate(shiftIsoDateLocal(lastWorkingDate, -1))
                  }
                  className="min-h-[36px] px-2 hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed border-r border-slate-700 transition-colors cursor-pointer"
                  title="Previous day"
                  aria-label="Previous day"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <DatePickerInput
                  value={lastWorkingDate || ""}
                  max={todayIst}
                  disabled={isLoading}
                  onChange={handleSelectReportDate}
                  aria-label="Change report date"
                  iconClassName="w-3.5 h-3.5 text-slate-300 shrink-0"
                  textClassName="font-mono font-bold text-xs text-white"
                  className="min-h-[36px] px-2.5 py-1 bg-slate-900 hover:bg-slate-800 transition-colors"
                  title="Click to change report date"
                />
                <button
                  type="button"
                  disabled={
                    !lastWorkingDate || lastWorkingDate >= todayIst || isLoading
                  }
                  onClick={() =>
                    lastWorkingDate &&
                    handleSelectReportDate(shiftIsoDateLocal(lastWorkingDate, 1))
                  }
                  className="min-h-[36px] px-2 hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed border-l border-slate-700 transition-colors cursor-pointer"
                  title="Next day"
                  aria-label="Next day"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
              {defaultLastWorkingDate &&
                lastWorkingDate &&
                lastWorkingDate !== defaultLastWorkingDate && (
                  <button
                    type="button"
                    disabled={isLoading}
                    onClick={() =>
                      handleSelectReportDate(defaultLastWorkingDate)
                    }
                    className="min-h-[34px] px-2.5 py-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer transition-colors"
                    title={`Jump back to Last Working Day (${formatDisplayDate(
                      defaultLastWorkingDate
                    )})`}
                  >
                    Last Working Day
                  </button>
                )}
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {/* Item Groups Checkbox Popover */}
            <ItemGroupFilterPopover
              itemGroups={masterData?.itemGroups || []}
              selectedKeys={selectedGroupKeys}
              onChange={setSelectedGroupKeys}
              itemCountByGroupKey={itemCountByGroupKey}
              align="right"
            />

            {/* Group By Checkbox Popover Dropdown */}
            <div className="relative" ref={groupByDropdownRef}>
              <button
                type="button"
                onClick={() => setIsGroupByOpen((v) => !v)}
                aria-expanded={isGroupByOpen}
                className={`min-h-[38px] px-3 py-1.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                  isGroupByOpen || groupByShift || groupBySecondary !== "line"
                    ? "bg-slate-900 border-slate-900 text-white shadow-2xs"
                    : "bg-white border-slate-300 text-slate-700 hover:bg-slate-50"
                }`}
              >
                <Layers className="w-3.5 h-3.5 shrink-0" />
                <span>{groupByButtonLabel}</span>
                <ChevronDown
                  className={`w-3.5 h-3.5 shrink-0 transition-transform ${
                    isGroupByOpen ? "rotate-180" : ""
                  }`}
                />
              </button>

              {isGroupByOpen && (
                <div className="absolute right-0 mt-1.5 w-64 rounded-xl border border-slate-200 bg-white shadow-xl p-2 z-40 space-y-1">
                  <label className="min-h-[40px] px-2.5 py-1.5 rounded-lg hover:bg-slate-50 flex items-start gap-2.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={groupByShift}
                      onChange={handleToggleShiftCheckbox}
                      className="mt-0.5 h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900 cursor-pointer"
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-slate-900">
                        Shifts
                      </div>
                      <div className="text-[11px] text-slate-500 leading-tight">
                        Split Shift A, B, C separately
                      </div>
                    </div>
                  </label>

                  <div className="px-2.5 pt-1.5 pb-0.5 border-t border-slate-100">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      Sub-group (choose one)
                    </span>
                  </div>

                  <label className="min-h-[40px] px-2.5 py-1.5 rounded-lg hover:bg-slate-50 flex items-start gap-2.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={groupBySecondary === "line"}
                      onChange={() => handleToggleSecondaryCheckbox("line")}
                      className="mt-0.5 h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900 cursor-pointer"
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-slate-900">
                        Line
                      </div>
                      <div className="text-[11px] text-slate-500 leading-tight">
                        Group by production line (default)
                      </div>
                    </div>
                  </label>

                  <label className="min-h-[40px] px-2.5 py-1.5 rounded-lg hover:bg-slate-50 flex items-start gap-2.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={groupBySecondary === "item"}
                      onChange={() => handleToggleSecondaryCheckbox("item")}
                      className="mt-0.5 h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900 cursor-pointer"
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-slate-900">
                        Items
                      </div>
                      <div className="text-[11px] text-slate-500 leading-tight">
                        Group by item produced
                      </div>
                    </div>
                  </label>

                  <label className="min-h-[40px] px-2.5 py-1.5 rounded-lg hover:bg-slate-50 flex items-start gap-2.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={groupBySecondary === "itemGroup"}
                      onChange={() => handleToggleSecondaryCheckbox("itemGroup")}
                      className="mt-0.5 h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900 cursor-pointer"
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-slate-900">
                        Item Group
                      </div>
                      <div className="text-[11px] text-slate-500 leading-tight">
                        Group by client / item group
                      </div>
                    </div>
                  </label>

                  <div className="px-2.5 pt-2 pb-1 border-t border-slate-100 flex items-center justify-between gap-2">
                    <span className="text-[10px] text-slate-400 leading-tight">
                      Line, Items &amp; Item Group cannot be combined — pair one with Shifts.
                    </span>
                    <button
                      type="button"
                      onClick={handleResetGrouping}
                      className="text-[11px] font-bold text-slate-700 hover:text-slate-900 underline underline-offset-2 shrink-0 cursor-pointer"
                    >
                      Reset
                    </button>
                  </div>
                </div>
              )}
            </div>

            {!groupByShift && expandableKeys.length > 0 && (
              <button
                type="button"
                onClick={handleToggleExpandAllShifts}
                className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer transition-colors"
              >
                {allExpandableExpanded ? "Collapse All" : "Expand All Shifts"}
              </button>
            )}

            <button
              type="button"
              disabled={!hasLoaded || uniqueMachinesCount === 0 || isExporting}
              onClick={handleExportExcel}
              className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-600 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-2xs transition-colors cursor-pointer"
            >
              {isExporting ? (
                <Spinner size="xs" />
              ) : (
                <FileSpreadsheet className="w-3.5 h-3.5" />
              )}
              <span>{isExporting ? "Exporting..." : "Export Excel"}</span>
            </button>
          </div>
        </div>

        {/* Minimal Line Filter Strip (shown when multiple lines ran) */}
        {availableLines.length > 1 && (
          <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setSelectedLineFilter("ALL")}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold border transition-colors cursor-pointer ${
                selectedLineFilter === "ALL"
                  ? "bg-slate-900 border-slate-900 text-white"
                  : "bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100"
              }`}
            >
              All Lines
            </button>
            {availableLines.map((line) => (
              <button
                key={line}
                type="button"
                onClick={() => setSelectedLineFilter(line)}
                className={`px-2.5 py-1 rounded-md text-xs font-semibold border transition-colors cursor-pointer ${
                  selectedLineFilter === line
                    ? "bg-slate-900 border-slate-900 text-white"
                    : "bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100"
                }`}
              >
                {line}
              </button>
            ))}
          </div>
        )}

        {/* Active Item Group Chips */}
        {selectedGroupKeys.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-100">
            {selectedGroupKeys.map((gKey) => (
              <button
                key={`y_chip_grp_${gKey}`}
                type="button"
                onClick={() =>
                  setSelectedGroupKeys((prev) => prev.filter((k) => k !== gKey))
                }
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-indigo-50 border border-indigo-300 text-xs font-semibold text-indigo-800 hover:bg-indigo-100 cursor-pointer transition-colors"
              >
                <span className="max-w-[180px] truncate">
                  Group: {getItemGroupDisplayLabel(gKey, masterData?.itemGroups)}
                </span>
                <X className="w-3 h-3 text-indigo-400 shrink-0" />
              </button>
            ))}
            <button
              type="button"
              onClick={() => setSelectedGroupKeys([])}
              className="px-2 py-1 text-xs font-semibold text-slate-500 hover:text-slate-900 underline underline-offset-2 cursor-pointer"
            >
              Clear
            </button>
          </div>
        )}
      </div>

      {/* ==================================================================== */}
      {/* 2. COMPACT 5-CARD EXECUTIVE KPI STRIP                                */}
      {/* ==================================================================== */}
      <ExecutiveKpiStrip metrics={overallMetrics} />

      {/* ==================================================================== */}
      {/* 3. ERROR / EMPTY STATES                                              */}
      {/* ==================================================================== */}
      {loadError ? (
        <div className="bg-rose-50 border border-rose-200 rounded-xl p-6 text-center text-xs text-rose-800 font-semibold">
          {loadError}
        </div>
      ) : hasLoaded && treeGroups.length === 0 ? (
        <div className="bg-white border border-dashed border-slate-300 rounded-xl p-8 text-center text-xs text-slate-500">
          {lastWorkingDate
            ? `No machine logs found on ${formatDisplayDate(lastWorkingDate)}${
                selectedLineFilter !== "ALL" ? ` for ${selectedLineFilter}` : ""
              }.`
            : "No prior shift logs found in the database."}
        </div>
      ) : (
        <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden">
          {/* ================================================================ */}
          {/* MOBILE CARDS (< md)                                              */}
          {/* ================================================================ */}
          <div className="md:hidden p-3 space-y-3">
            {treeGroups.map((grp) => (
              <div key={`mob_grp_${grp.groupKey}`} className="space-y-2.5">
                {grp.groupType !== "flat" ? (
                  <div className="px-3 py-2 rounded-lg bg-slate-100 border border-slate-300 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-extrabold text-slate-900 truncate flex items-center gap-1.5">
                          <span>{grp.label}</span>
                          {grp.subLabel && (
                            <span className="px-1.5 py-0.2 rounded bg-slate-200 text-slate-600 text-[10px] font-mono">
                              {grp.subLabel}
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] text-slate-600">
                          {grp.subGroups.length > 0
                            ? `${grp.subGroups.length} ${
                                grp.subGroups[0].groupType === "line"
                                  ? "Lines"
                                  : grp.subGroups[0].groupType === "itemGroup"
                                  ? "Item Groups"
                                  : "Items"
                              }`
                            : `${grp.machines.length} ${
                                grp.machines.length === 1 ? "Machine" : "Machines"
                              }`}{" "}
                          · {grp.metrics.totalActual.toLocaleString()} pcs ·{" "}
                          {grp.metrics.downtimeMinutes}m DT
                        </div>
                      </div>
                      <span
                        className={`px-2 py-0.5 rounded text-xs font-black border shrink-0 ${getOeeBadgeClass(
                          grp.metrics.oeePct
                        )}`}
                      >
                        {grp.metrics.oeePct}%
                      </span>
                    </div>
                    {grp.groupKey !== `root__item:${NO_ITEM_GROUP_KEY}` && (
                      <div className="pt-1 border-t border-slate-200/80">
                        {renderGroupProductionStrip(grp.production, grp.groupType, {
                          compact: true,
                          orderQty: grp.orderQty,
                        })}
                      </div>
                    )}
                  </div>
                ) : (
                  grp.production &&
                  grp.production.totalPreQcProd > 0 && (
                    <div className="px-3 py-2 rounded-lg bg-emerald-50/70 border border-emerald-200">
                      {renderGroupProductionStrip(grp.production, "flat", {
                        compact: true,
                      })}
                    </div>
                  )
                )}

                {grp.subGroups.length > 0
                  ? grp.subGroups.map((sub) => (
                      <div
                        key={`mob_sub_${sub.groupKey}`}
                        className="pl-2 space-y-2 border-l-2 border-slate-200"
                      >
                        <div className="px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-200 space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="text-xs font-bold text-slate-800 truncate flex items-center gap-1.5">
                                <span>↳ {sub.label}</span>
                                {sub.subLabel && (
                                  <span className="px-1 py-0.2 rounded bg-slate-200 text-slate-600 text-[10px] font-mono">
                                    {sub.subLabel}
                                  </span>
                                )}
                              </div>
                              <div className="text-[10px] text-slate-500">
                                {sub.machines.length}{" "}
                                {sub.machines.length === 1
                                  ? "Machine"
                                  : "Machines"}{" "}
                                · {sub.metrics.totalActual.toLocaleString()} pcs
                              </div>
                            </div>
                            <span
                              className={`px-1.5 py-0.5 rounded text-[11px] font-black border shrink-0 ${getOeeBadgeClass(
                                sub.metrics.oeePct
                              )}`}
                            >
                              {sub.metrics.oeePct}%
                            </span>
                          </div>
                          {!sub.groupKey.endsWith(`item:${NO_ITEM_GROUP_KEY}`) && (
                            <div className="pt-1 border-t border-slate-200/70">
                              {renderGroupProductionStrip(
                                sub.production,
                                sub.groupType,
                                { compact: true, orderQty: sub.orderQty }
                              )}
                            </div>
                          )}
                        </div>
                        {sub.machines.length === 0 ? (
                          <div className="px-3 py-2 text-[11px] text-slate-400 italic bg-slate-50/60 rounded border border-slate-200">
                            No machine logs recorded (Pre-QC carryover production only).
                          </div>
                        ) : (
                          sub.machines.map((m) => renderMobileMachineCard(m))
                        )}
                      </div>
                    ))
                  : grp.machines.length === 0 ? (
                      <div className="px-3 py-2 text-[11px] text-slate-400 italic bg-slate-50/60 rounded border border-slate-200">
                        No machine logs recorded (Pre-QC carryover production only).
                      </div>
                    ) : (
                      grp.machines.map((m) => renderMobileMachineCard(m))
                    )}
              </div>
            ))}
          </div>

          {/* ================================================================ */}
          {/* DESKTOP TABLE (hidden md:block)                                  */}
          {/* ================================================================ */}
          <div className="hidden md:block overflow-x-auto overflow-y-auto max-h-[72vh]">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-900 text-slate-100 uppercase text-[10px] font-semibold sticky top-0 z-20 shadow-xs">
                <tr>
                  <th
                    onClick={() => handleSort("machine")}
                    className="px-3 py-2.5 cursor-pointer hover:text-white select-none whitespace-nowrap"
                  >
                    Machine
                    {sortKey === "machine" && (
                      <span className="ml-1 text-sky-300">
                        {sortOrder === "asc" ? "↑" : "↓"}
                      </span>
                    )}
                  </th>
                  <th
                    onClick={() => handleSort("line")}
                    className="px-2.5 py-2.5 cursor-pointer hover:text-white select-none whitespace-nowrap"
                  >
                    Line
                    {sortKey === "line" && (
                      <span className="ml-1 text-sky-300">
                        {sortOrder === "asc" ? "↑" : "↓"}
                      </span>
                    )}
                  </th>
                  <th className="px-2.5 py-2.5 text-center whitespace-nowrap">
                    Split Runs
                  </th>
                  <th
                    onClick={() => handleSort("target")}
                    className="px-2.5 py-2.5 text-right cursor-pointer hover:text-white select-none whitespace-nowrap"
                  >
                    Target (Std)
                    {sortKey === "target" && (
                      <span className="ml-1 text-sky-300">
                        {sortOrder === "asc" ? "↑" : "↓"}
                      </span>
                    )}
                  </th>
                  <th
                    onClick={() => handleSort("actual")}
                    className="px-2.5 py-2.5 text-right cursor-pointer hover:text-white select-none whitespace-nowrap"
                  >
                    Actual Output
                    {sortKey === "actual" && (
                      <span className="ml-1 text-sky-300">
                        {sortOrder === "asc" ? "↑" : "↓"}
                      </span>
                    )}
                  </th>
                  <th
                    onClick={() => handleSort("good")}
                    className="px-2.5 py-2.5 text-right cursor-pointer hover:text-white select-none whitespace-nowrap"
                  >
                    Good Output
                    {sortKey === "good" && (
                      <span className="ml-1 text-sky-300">
                        {sortOrder === "asc" ? "↑" : "↓"}
                      </span>
                    )}
                  </th>
                  <th
                    onClick={() => handleSort("downtime")}
                    className="px-2.5 py-2.5 text-right cursor-pointer hover:text-white select-none whitespace-nowrap"
                  >
                    Downtime
                    {sortKey === "downtime" && (
                      <span className="ml-1 text-sky-300">
                        {sortOrder === "asc" ? "↑" : "↓"}
                      </span>
                    )}
                  </th>
                  <th className="px-3 py-2.5 whitespace-nowrap">
                    DT Breakdown
                  </th>
                  <th
                    onClick={() => handleSort("availability")}
                    className={`px-2.5 py-2.5 text-right cursor-pointer hover:brightness-110 select-none whitespace-nowrap ${OEE_METRIC_COLORS.availability.darkHeaderClass}`}
                    title="Availability % = (Total Time − Power − Break Down) / Total Time"
                  >
                    Avail %
                    {sortKey === "availability" && (
                      <span className="ml-1 text-white">
                        {sortOrder === "asc" ? "↑" : "↓"}
                      </span>
                    )}
                  </th>
                  <th
                    onClick={() => handleSort("productivity")}
                    className={`px-2.5 py-2.5 text-right cursor-pointer hover:brightness-110 select-none whitespace-nowrap ${OEE_METRIC_COLORS.productivity.darkHeaderClass}`}
                    title="Productivity % = (Actual × CT) / Available Time"
                  >
                    Prod %
                    {sortKey === "productivity" && (
                      <span className="ml-1 text-white">
                        {sortOrder === "asc" ? "↑" : "↓"}
                      </span>
                    )}
                  </th>
                  <th
                    onClick={() => handleSort("quality")}
                    className={`px-2.5 py-2.5 text-right cursor-pointer hover:brightness-110 select-none whitespace-nowrap ${OEE_METRIC_COLORS.quality.darkHeaderClass}`}
                    title="Post-QC Quality % = Good Output / Actual Output (100% if Pending QC)"
                  >
                    Quality %
                    {sortKey === "quality" && (
                      <span className="ml-1 text-white">
                        {sortOrder === "asc" ? "↑" : "↓"}
                      </span>
                    )}
                  </th>
                  <th
                    onClick={() => handleSort("oee")}
                    className="px-2.5 py-2.5 text-right font-black cursor-pointer hover:text-emerald-300 select-none whitespace-nowrap"
                  >
                    Machine OEE
                    {sortKey === "oee" && (
                      <span className="ml-1 text-emerald-300">
                        {sortOrder === "asc" ? "↑" : "↓"}
                      </span>
                    )}
                  </th>
                  <th className="px-2.5 py-2.5 text-center whitespace-nowrap">
                    Jump
                  </th>
                </tr>
              </thead>

              <tbody className="divide-y divide-slate-100 font-mono">
                {!hasLoaded ? (
                  <tr>
                    <td
                      colSpan={13}
                      className="px-4 py-10 text-center text-slate-400 font-sans"
                    >
                      Loading last working day data...
                    </td>
                  </tr>
                ) : (
                  treeGroups.map((grp) => (
                    <React.Fragment key={grp.groupKey}>
                      {/* LEVEL 1 GROUP HEADER ROW (hidden in Flat mode) */}
                      {grp.groupType !== "flat" ? (
                        <>
                          <tr className="bg-slate-100/95 border-y border-slate-200 font-semibold text-slate-900">
                            <td colSpan={2} className="px-3 py-2 font-sans">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span
                                  className={`px-2 py-0.5 rounded text-xs font-extrabold ${
                                    grp.groupType === "shift"
                                      ? "bg-slate-900 text-white"
                                      : "bg-slate-200 text-slate-900"
                                  }`}
                                >
                                  {grp.label}
                                </span>
                                {grp.subLabel && (
                                  <span className="text-[10px] font-mono font-bold text-slate-600 bg-white border border-slate-200 px-1.5 py-0.5 rounded">
                                    {grp.subLabel}
                                  </span>
                                )}
                                <span className="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-700 text-[10px] font-bold">
                                  {grp.subGroups.length > 0
                                    ? `${grp.subGroups.reduce(
                                        (s, sg) => s + sg.machines.length,
                                        0
                                      )} Machines`
                                    : `${grp.machines.length} ${
                                        grp.machines.length === 1
                                          ? "Machine"
                                          : "Machines"
                                      }`}
                                </span>
                              </div>
                            </td>
                            <td className="px-2.5 py-2 text-center text-slate-700 tabular-nums">
                              {grp.runsCount}
                            </td>
                            <td className="px-2.5 py-2 text-right text-slate-700 tabular-nums">
                              {Math.round(grp.metrics.totalStd).toLocaleString()}
                            </td>
                            <td className="px-2.5 py-2 text-right font-bold text-slate-900 tabular-nums">
                              {grp.metrics.totalActual.toLocaleString()}
                            </td>
                            <td className="px-2.5 py-2 text-right font-bold text-emerald-700 tabular-nums">
                              {grp.metrics.goodOutput.toLocaleString()}
                            </td>
                            <td
                              className={`px-2.5 py-2 text-right tabular-nums ${TOTAL_DOWNTIME_THEME.textClass}`}
                            >
                              {grp.metrics.downtimeMinutes}m
                            </td>
                            <td className="px-3 py-2">
                              <DtBreakdownPills pills={grp.dtPills} />
                            </td>
                            <td
                              className={`px-2.5 py-2 text-right tabular-nums ${OEE_METRIC_COLORS.availability.cellClass}`}
                            >
                              {grp.metrics.availabilityPct}%
                            </td>
                            <td className="px-2.5 py-2 text-right tabular-nums">
                              {renderProdBadge(
                                grp.metrics.productivityPctDisplay
                              )}
                            </td>
                            <td
                              className={`px-2.5 py-2 text-right tabular-nums ${OEE_METRIC_COLORS.quality.cellClass}`}
                            >
                              {grp.metrics.qualityPct}%
                            </td>
                            <td className="px-2.5 py-2 text-right">
                              <span
                                className={`px-2 py-0.5 rounded text-xs font-black border ${getOeeBadgeClass(
                                  grp.metrics.oeePct
                                )}`}
                              >
                                {grp.metrics.oeePct}%
                              </span>
                            </td>
                            <td className="px-2.5 py-2" />
                          </tr>
                          {grp.groupKey !== `root__item:${NO_ITEM_GROUP_KEY}` && (
                            <tr className="bg-emerald-50/45 border-b border-emerald-200/70">
                              <td colSpan={13} className="px-3 py-1.5 font-sans">
                                {renderGroupProductionStrip(
                                  grp.production,
                                  grp.groupType,
                                  { orderQty: grp.orderQty }
                                )}
                              </td>
                            </tr>
                          )}
                        </>
                      ) : (
                        grp.production &&
                        grp.production.totalPreQcProd > 0 && (
                          <tr className="bg-emerald-50/50 border-b border-emerald-200/80">
                            <td colSpan={13} className="px-3 py-2 font-sans">
                              {renderGroupProductionStrip(grp.production, "flat")}
                            </td>
                          </tr>
                        )
                      )}

                      {/* LEVEL 2 SUB-GROUP HEADER + MACHINES OR LEVEL 1 MACHINES */}
                      {grp.subGroups.length > 0
                        ? grp.subGroups.map((sub) => (
                            <React.Fragment key={sub.groupKey}>
                              <tr className="bg-slate-50 border-b border-slate-200/80 font-semibold text-slate-800">
                                <td
                                  colSpan={2}
                                  className="py-1.5 pr-3 pl-6 border-l-2 border-slate-300 font-sans"
                                >
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <span className="text-slate-400">↳</span>
                                    <span className="font-bold text-slate-900 text-xs">
                                      {sub.label}
                                    </span>
                                    {sub.subLabel && (
                                      <span className="text-[10px] font-mono font-bold text-slate-600 bg-slate-200/80 px-1.5 py-0.5 rounded">
                                        {sub.subLabel}
                                      </span>
                                    )}
                                    <span className="px-1.5 py-0.2 rounded bg-slate-200/70 text-slate-700 text-[10px] font-semibold">
                                      {sub.machines.length}{" "}
                                      {sub.machines.length === 1
                                        ? "Machine"
                                        : "Machines"}
                                    </span>
                                  </div>
                                </td>
                                <td className="px-2.5 py-1.5 text-center text-slate-600 tabular-nums">
                                  {sub.runsCount}
                                </td>
                                <td className="px-2.5 py-1.5 text-right text-slate-700 tabular-nums">
                                  {Math.round(
                                    sub.metrics.totalStd
                                  ).toLocaleString()}
                                </td>
                                <td className="px-2.5 py-1.5 text-right font-bold text-slate-900 tabular-nums">
                                  {sub.metrics.totalActual.toLocaleString()}
                                </td>
                                <td className="px-2.5 py-1.5 text-right font-bold text-emerald-700 tabular-nums">
                                  {sub.metrics.goodOutput.toLocaleString()}
                                </td>
                                <td
                                  className={`px-2.5 py-1.5 text-right tabular-nums ${TOTAL_DOWNTIME_THEME.textClass}`}
                                >
                                  {sub.metrics.downtimeMinutes}m
                                </td>
                                <td className="px-3 py-1.5">
                                  <DtBreakdownPills pills={sub.dtPills} />
                                </td>
                                <td
                                  className={`px-2.5 py-1.5 text-right tabular-nums ${OEE_METRIC_COLORS.availability.cellClass}`}
                                >
                                  {sub.metrics.availabilityPct}%
                                </td>
                                <td className="px-2.5 py-1.5 text-right tabular-nums">
                                  {renderProdBadge(
                                    sub.metrics.productivityPctDisplay
                                  )}
                                </td>
                                <td
                                  className={`px-2.5 py-1.5 text-right tabular-nums ${OEE_METRIC_COLORS.quality.cellClass}`}
                                >
                                  {sub.metrics.qualityPct}%
                                </td>
                                <td className="px-2.5 py-1.5 text-right">
                                  <span
                                    className={`px-2 py-0.5 rounded text-[11px] font-black border ${getOeeBadgeClass(
                                      sub.metrics.oeePct
                                    )}`}
                                  >
                                    {sub.metrics.oeePct}%
                                  </span>
                                </td>
                                <td className="px-2.5 py-1.5" />
                              </tr>
                              {!sub.groupKey.endsWith(
                                `item:${NO_ITEM_GROUP_KEY}`
                              ) && (
                                <tr className="bg-emerald-50/30 border-b border-emerald-200/60">
                                  <td
                                    colSpan={13}
                                    className="py-1.5 pr-3 pl-6 border-l-2 border-slate-300 font-sans"
                                  >
                                    {renderGroupProductionStrip(
                                      sub.production,
                                      sub.groupType,
                                      { compact: true, orderQty: sub.orderQty }
                                    )}
                                  </td>
                                </tr>
                              )}
                              {sub.machines.length === 0 ? (
                                <tr>
                                  <td
                                    colSpan={13}
                                    className="py-2 pr-3 pl-6 border-l-2 border-slate-300 text-[11px] text-slate-400 italic font-sans"
                                  >
                                    No machine logs recorded in this group (Pre-QC carryover production only).
                                  </td>
                                </tr>
                              ) : (
                                sub.machines.map((m) =>
                                  renderDesktopMachineBlock(m)
                                )
                              )}
                            </React.Fragment>
                          ))
                        : grp.machines.length === 0 ? (
                            <tr>
                              <td
                                colSpan={13}
                                className="px-3 py-2 text-[11px] text-slate-400 italic font-sans"
                              >
                                No machine logs recorded in this group (Pre-QC carryover production only).
                              </td>
                            </tr>
                          ) : (
                            grp.machines.map((m) => renderDesktopMachineBlock(m))
                          )}
                    </React.Fragment>
                  ))
                )}
              </tbody>

              {hasLoaded && uniqueMachinesCount > 0 && (
                <tfoot className="bg-slate-100 border-t-2 border-slate-300 font-mono font-bold text-slate-900 sticky bottom-0 z-10">
                  <tr>
                    <td
                      colSpan={2}
                      className="px-3 py-2.5 font-sans font-extrabold text-slate-900"
                    >
                      GRAND TOTALS ({uniqueMachinesCount}{" "}
                      {uniqueMachinesCount === 1 ? "Machine" : "Machines"})
                    </td>
                    <td className="px-2.5 py-2.5 text-center tabular-nums">
                      {filteredRows.length}
                    </td>
                    <td className="px-2.5 py-2.5 text-right text-slate-700 tabular-nums">
                      {Math.round(overallMetrics.totalStd).toLocaleString()}
                    </td>
                    <td className="px-2.5 py-2.5 text-right font-black text-slate-900 tabular-nums">
                      {overallMetrics.totalActual.toLocaleString()}
                    </td>
                    <td className="px-2.5 py-2.5 text-right font-bold text-emerald-700 tabular-nums">
                      {overallMetrics.goodOutput.toLocaleString()}
                    </td>
                    <td
                      className={`px-2.5 py-2.5 text-right tabular-nums ${TOTAL_DOWNTIME_THEME.textClass}`}
                    >
                      {overallMetrics.downtimeMinutes}m
                    </td>
                    <td className="px-3 py-2.5 text-slate-400 font-sans text-[11px]">
                      —
                    </td>
                    <td
                      className={`px-2.5 py-2.5 text-right tabular-nums ${OEE_METRIC_COLORS.availability.cellClass}`}
                    >
                      {overallMetrics.availabilityPct}%
                    </td>
                    <td className="px-2.5 py-2.5 text-right tabular-nums">
                      {renderProdBadge(overallMetrics.productivityPctDisplay)}
                    </td>
                    <td
                      className={`px-2.5 py-2.5 text-right tabular-nums ${OEE_METRIC_COLORS.quality.cellClass}`}
                    >
                      {overallMetrics.qualityPct}%
                    </td>
                    <td className="px-2.5 py-2.5 text-right">
                      <span
                        className={`px-2 py-0.5 rounded text-xs font-black border ${getOeeBadgeClass(
                          overallMetrics.oeePct
                        )}`}
                      >
                        {overallMetrics.oeePct}%
                      </span>
                    </td>
                    <td className="px-2.5 py-2.5" />
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>
      )}
    </div>
  );
};

export default YesterdayReportView;
