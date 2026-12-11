"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowLeft,
  BarChart3,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Filter,
  Package,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
} from "lucide-react";
import {
  MasterDataState,
  QcBatchInspection,
  QcBatchStatus,
  QcBatchViewModel,
  QcDefectAttribution,
  QcDefectReason,
  QcInspector,
} from "@/types";
import { OEE_METRIC_COLORS } from "@/lib/metricColors";
import { ROUTES } from "@/lib/routes";
import { getQualityPageBundle } from "@/actions/qualityActions";
import { useFeedback } from "@/context/FeedbackContext";
import { useOptionalDashboardShell } from "./DashboardShellContext";
import { QcBatchInspectorModal } from "./QcBatchInspectorModal";
import { formatDisplayDate, formatDisplayDateRange } from "@/lib/dateFormat";
import { DatePickerInput } from "@/components/DatePickerInput";
import { Spinner } from "@/components/LoadingIndicators";

interface QualityDashboardClientProps {
  initialBatches: QcBatchViewModel[];
  initialInspectors: QcInspector[];
  initialDefectReasons: QcDefectReason[];
  masterData: MasterDataState;
  initialDate: string;
  initialFromDate?: string;
  initialToDate?: string;
}

type DatePreset = "today" | "yesterday" | "last7" | "custom";
type StatusFilter = "all" | QcBatchStatus;

function shiftDate(iso: string, deltaDays: number): string {
  const parts = iso.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => isNaN(n))) return iso;
  const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + deltaDays));
  return d.toISOString().slice(0, 10);
}

function getShortShift(shift: string): string {
  const s = (shift || "").trim();
  if (/^shift\s*a\b/i.test(s)) return "Shift A";
  if (/^shift\s*b\b/i.test(s)) return "Shift B";
  if (/^shift\s*c\b/i.test(s)) return "Shift C";
  return s;
}

function getShiftOrder(shift: string): number {
  const s = getShortShift(shift).toLowerCase();
  if (s === "shift a") return 1;
  if (s === "shift b") return 2;
  if (s === "shift c") return 3;
  return 9;
}

function getBatchPriority(batch: QcBatchViewModel): 0 | 1 | 2 {
  const insp = batch.inspection;
  if (!insp || insp.status === "pending") return 0;
  if (insp.status === "in_progress" || insp.batchQty !== batch.batchQty) {
    return 1;
  }
  return 2;
}

function getQualityPillClass(pct: number | null): string {
  if (pct === null) {
    return "bg-slate-100 text-slate-600 border-slate-200";
  }
  if (pct >= 98) return "bg-teal-100 text-teal-800 border-teal-300";
  if (pct >= 95) return "bg-emerald-100 text-emerald-800 border-emerald-300";
  if (pct >= 90) return "bg-amber-100 text-amber-800 border-amber-300";
  return "bg-rose-100 text-rose-800 border-rose-300";
}

export const QualityDashboardClient: React.FC<QualityDashboardClientProps> = ({
  initialBatches,
  initialInspectors,
  initialDefectReasons,
  masterData,
  initialDate,
  initialFromDate,
  initialToDate,
}) => {
  const { runWithFeedback, setSourceLoading } = useFeedback();
  const dashboardShell = useOptionalDashboardShell();
  const [isMobileFiltersOpen, setIsMobileFiltersOpen] =
    useState<boolean>(false);

  const defaultFrom = initialFromDate || shiftDate(initialDate, -6);
  const defaultTo = initialToDate || initialDate;

  const [batches, setBatches] = useState<QcBatchViewModel[]>(initialBatches);
  const [inspectors, setInspectors] =
    useState<QcInspector[]>(initialInspectors);
  const [defectReasons, setDefectReasons] =
    useState<QcDefectReason[]>(initialDefectReasons);

  const [datePreset, setDatePreset] = useState<DatePreset>("last7");
  const [fromDate, setFromDate] = useState<string>(defaultFrom);
  const [toDate, setToDate] = useState<string>(defaultTo);
  const [customFrom, setCustomFrom] = useState<string>(defaultFrom);
  const [customTo, setCustomTo] = useState<string>(defaultTo);

  const [shiftFilter, setShiftFilter] = useState<string>("all");
  const [lineFilter, setLineFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [searchQuery, setSearchQuery] = useState<string>("");

  const [activeBatch, setActiveBatch] = useState<QcBatchViewModel | null>(null);
  const [isLoadingBatches, setIsLoadingBatches] = useState(false);
  const inFlightRangeRef = useRef<string>("");

  useEffect(() => {
    setSourceLoading("quality", isLoadingBatches);
    return () => setSourceLoading("quality", false);
  }, [isLoadingBatches, setSourceLoading]);

  const loadRange = useCallback(
    async (from: string, to: string) => {
      if (!from || !to) return;
      const rangeKey = `${from}_to_${to}`;
      if (inFlightRangeRef.current === rangeKey) return;
      inFlightRangeRef.current = rangeKey;
      setIsLoadingBatches(true);
      try {
        const freshBundle = await runWithFeedback(
          () => getQualityPageBundle(from, to),
          {
            loadingMessage: "Loading QC batches...",
            errorTitle: "Failed to load Quality batches",
          }
        );
        if (freshBundle) {
          setBatches(freshBundle.batches);
          setInspectors(freshBundle.inspectors);
          setDefectReasons(freshBundle.defectReasons);
        }
      } finally {
        if (inFlightRangeRef.current === rangeKey) {
          inFlightRangeRef.current = "";
        }
        setIsLoadingBatches(false);
      }
    },
    [runWithFeedback]
  );

  const handlePresetClick = async (preset: "today" | "yesterday" | "last7") => {
    setDatePreset(preset);
    let nextFrom = initialDate;
    let nextTo = initialDate;
    if (preset === "yesterday") {
      nextFrom = shiftDate(initialDate, -1);
      nextTo = nextFrom;
    } else if (preset === "last7") {
      nextFrom = shiftDate(initialDate, -6);
      nextTo = initialDate;
    }
    setFromDate(nextFrom);
    setToDate(nextTo);
    setCustomFrom(nextFrom);
    setCustomTo(nextTo);
    await loadRange(nextFrom, nextTo);
  };

  const handleApplyCustom = async () => {
    setDatePreset("custom");
    const nextFrom = customFrom || initialDate;
    const nextTo = customTo || nextFrom;
    setFromDate(nextFrom);
    setToDate(nextTo);
    await loadRange(nextFrom, nextTo);
  };

  const shiftOptions = useMemo(() => {
    const set = new Set<string>();
    (masterData.shifts || [])
      .filter((s) => s.isActive !== false)
      .forEach((s) => set.add(s.displayName));
    batches.forEach((b) => set.add(b.shift));
    return Array.from(set).filter(Boolean);
  }, [masterData.shifts, batches]);

  const lineOptions = useMemo(() => {
    const set = new Set<string>();
    (masterData.lines || [])
      .filter((l) => l.isActive !== false)
      .forEach((l) => set.add(l.name));
    batches.forEach((b) => set.add(b.line));
    return Array.from(set).filter(Boolean);
  }, [masterData.lines, batches]);

  // Filter & Bubble-Up Sort: Pending (0) -> In Progress / Qty Changed (1) -> Completed (2)
  const filteredBatches = useMemo(() => {
    const matching = batches.filter((b) => {
      const bStatus: QcBatchStatus = b.inspection?.status || "pending";
      if (statusFilter !== "all" && bStatus !== statusFilter) return false;
      if (
        shiftFilter !== "all" &&
        getShortShift(b.shift).toLowerCase() !==
          getShortShift(shiftFilter).toLowerCase() &&
        b.shift.toLowerCase() !== shiftFilter.toLowerCase()
      ) {
        return false;
      }
      if (
        lineFilter !== "all" &&
        b.line.trim().toLowerCase() !== lineFilter.trim().toLowerCase()
      ) {
        return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const matchItem =
          b.itemName.toLowerCase().includes(q) ||
          b.itemCode.toLowerCase().includes(q);
        const matchInspector = (b.inspection?.inspectorName || "")
          .toLowerCase()
          .includes(q);
        const matchMachine =
          b.attributions.some((a) =>
            a.machineName.toLowerCase().includes(q)
          ) ||
          b.candidateRuns.some((c) => c.machineName.toLowerCase().includes(q));
        if (!matchItem && !matchInspector && !matchMachine) return false;
      }
      return true;
    });

    matching.sort((a, b) => {
      const pDiff = getBatchPriority(a) - getBatchPriority(b);
      if (pDiff !== 0) return pDiff;
      const dateCmp = b.logDate.localeCompare(a.logDate);
      if (dateCmp !== 0) return dateCmp;
      const sCmp = getShiftOrder(a.shift) - getShiftOrder(b.shift);
      if (sCmp !== 0) return sCmp;
      const lCmp = a.line.localeCompare(b.line);
      if (lCmp !== 0) return lCmp;
      return a.itemName.localeCompare(b.itemName);
    });

    return matching;
  }, [batches, statusFilter, shiftFilter, lineFilter, searchQuery]);

  const needsInspectionBatches = useMemo(
    () => filteredBatches.filter((b) => getBatchPriority(b) < 2),
    [filteredBatches]
  );

  const completedBatches = useMemo(
    () => filteredBatches.filter((b) => getBatchPriority(b) === 2),
    [filteredBatches]
  );

  // Top KPI summary computed over filtered batches
  const kpis = useMemo(() => {
    let totalBatches = 0;
    let pendingBatches = 0;
    let totalBatchPcs = 0;
    let totalInspectedPcs = 0;
    let totalPassedPcs = 0;
    let totalReworkPcs = 0;
    let totalRejectedPcs = 0;

    for (const b of filteredBatches) {
      totalBatches++;
      totalBatchPcs += b.batchQty;
      if (!b.inspection || b.inspection.status === "pending") {
        pendingBatches++;
      }
      if (b.inspection) {
        totalInspectedPcs += b.inspection.inspectedQty;
        totalPassedPcs += b.inspection.passedQty;
        totalReworkPcs += b.inspection.reworkQty;
        totalRejectedPcs += b.inspection.scrapQty;
      }
    }

    const totalFailedPcs = totalReworkPcs + totalRejectedPcs;
    const batchQualityPct =
      totalInspectedPcs > 0
        ? Number(((totalPassedPcs / totalInspectedPcs) * 100).toFixed(1))
        : null;

    return {
      totalBatches,
      pendingBatches,
      totalBatchPcs,
      totalInspectedPcs,
      totalPassedPcs,
      totalReworkPcs,
      totalRejectedPcs,
      totalFailedPcs,
      batchQualityPct,
    };
  }, [filteredBatches]);

  const handleBatchSaved = useCallback(
    (
      batchId: string,
      inspection: QcBatchInspection,
      attributions: QcDefectAttribution[]
    ) => {
      setBatches((prev) =>
        prev.map((b) =>
          b.batchId === batchId ? { ...b, inspection, attributions } : b
        )
      );
      setActiveBatch(null);
    },
    []
  );

  const handleInspectorAdded = useCallback((inspector: QcInspector) => {
    setInspectors((prev) => {
      if (
        prev.some(
          (x) => x.name.toLowerCase() === inspector.name.toLowerCase()
        )
      ) {
        return prev;
      }
      return [...prev, inspector].sort((a, b) => a.name.localeCompare(b.name));
    });
  }, []);

  const handleDefectReasonAdded = useCallback((reason: QcDefectReason) => {
    setDefectReasons((prev) => {
      if (
        prev.some((x) => x.name.toLowerCase() === reason.name.toLowerCase())
      ) {
        return prev;
      }
      return [...prev, reason].sort((a, b) => a.name.localeCompare(b.name));
    });
  }, []);

  const renderBatchBlock = (batch: QcBatchViewModel) => {
    const insp = batch.inspection;
    const status: QcBatchStatus = insp?.status || "pending";
    const qtyChanged = Boolean(insp) && insp!.batchQty !== batch.batchQty;
    const isCompleted = status === "completed" && !qtyChanged;
    const qualityPct =
      insp && insp.inspectedQty > 0
        ? Number(((insp.passedQty / insp.inspectedQty) * 100).toFixed(1))
        : null;

    const cardBorderClass = qtyChanged
      ? "border-l-4 border-l-rose-500 bg-rose-50/25 border-rose-200 hover:border-rose-400"
      : status === "pending"
        ? "border-l-4 border-l-amber-500 bg-amber-50/25 border-amber-200 hover:border-amber-400"
        : status === "in_progress"
          ? "border-l-4 border-l-sky-500 bg-sky-50/25 border-sky-200 hover:border-sky-400"
          : "border-l-4 border-l-emerald-500 bg-white border-emerald-200 hover:border-emerald-400";

    const machineTotals = new Map<
      string,
      { label: string; groupMax: Map<string, number> }
    >();
    const reworkSetNumByGroupId = new Map<string, number>();
    let reworkSetCounter = 0;

    const sortedAttrs = [...batch.attributions].sort(
      (a, b) => (a.groupOrder ?? 1) - (b.groupOrder ?? 1)
    );

    for (const a of sortedAttrs) {
      const mLabel = (a.machineName || "").trim();
      if (!mLabel) continue;
      const mKey = (a.machineId || mLabel).trim().toLowerCase();
      const groupKey = `${a.defectType}:${a.defectGroupId || a.id}`;
      const qty = Math.max(0, Number(a.defectQty) || 0);

      let entry = machineTotals.get(mKey);
      if (!entry) {
        entry = { label: mLabel, groupMax: new Map() };
        machineTotals.set(mKey, entry);
      }
      entry.groupMax.set(
        groupKey,
        Math.max(entry.groupMax.get(groupKey) || 0, qty)
      );

      if (a.defectType === "rework" && a.defectGroupId) {
        if (!reworkSetNumByGroupId.has(a.defectGroupId)) {
          reworkSetCounter += 1;
          reworkSetNumByGroupId.set(a.defectGroupId, reworkSetCounter);
        }
      }
    }

    const tracedSummaryText = Array.from(machineTotals.values())
      .map((m) => {
        let total = 0;
        for (const q of m.groupMax.values()) total += q;
        return `${m.label} (-${total})`;
      })
      .join(", ");

    const tracedFullTooltip = sortedAttrs
      .map((a) => {
        const setNum =
          a.defectType === "rework" && a.defectGroupId
            ? reworkSetNumByGroupId.get(a.defectGroupId)
            : undefined;
        const prefix =
          a.defectType === "scrap"
            ? "Rejected"
            : setNum
              ? `Rework Set #${setNum}`
              : "Rework";
        return `${prefix} · ${a.machineName} · ${a.operation} (-${a.defectQty})${a.defectReason ? ` [${a.defectReason}]` : ""}`;
      })
      .join("\n");

    return (
      <div
        key={batch.batchId}
        role="button"
        tabIndex={0}
        onClick={() => setActiveBatch(batch)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setActiveBatch(batch);
          }
        }}
        className={`relative text-left p-3 md:p-2.5 rounded-lg border shadow-2xs hover:shadow-xs transition-all flex flex-col justify-between min-h-[124px] md:min-h-[116px] group cursor-pointer ${cardBorderClass}`}
      >
        <div className="space-y-1.5 min-w-0">
          {/* Row 1 (Header): Item Name on Left + Status Pill on Right */}
          <div className="flex items-start justify-between gap-1.5 min-w-0">
            <div className="min-w-0 flex-1">
              <h3
                className="font-bold text-xs text-slate-900 leading-tight group-hover:text-teal-700 transition-colors truncate"
                title={
                  batch.itemCode
                    ? `${batch.itemName} (${batch.itemCode})`
                    : batch.itemName
                }
              >
                {batch.itemName}
              </h3>
              {batch.itemCode && (
                <span className="text-[10px] font-mono text-slate-500 truncate block">
                  {batch.itemCode}
                </span>
              )}
            </div>

            {qtyChanged ? (
              <span
                className="shrink-0 px-1.5 py-0.5 rounded text-[9px] font-bold bg-rose-100 text-rose-800 border border-rose-300 inline-flex items-center gap-0.5 whitespace-nowrap"
                title={`Inspected against ${insp!.batchQty} pcs; Pre-QC is now ${batch.batchQty} pcs`}
              >
                <AlertTriangle className="w-2.5 h-2.5 shrink-0" />
                <span>Qty Changed</span>
              </span>
            ) : isCompleted ? (
              <span className="shrink-0 px-1.5 py-0.5 rounded text-[9px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200 inline-flex items-center gap-0.5 whitespace-nowrap">
                <CheckCircle2 className="w-2.5 h-2.5 shrink-0" />
                <span>Completed</span>
              </span>
            ) : status === "in_progress" ? (
              <span className="shrink-0 px-1.5 py-0.5 rounded text-[9px] font-bold bg-sky-100 text-sky-800 border border-sky-200 inline-flex items-center gap-0.5 whitespace-nowrap">
                <Clock className="w-2.5 h-2.5 shrink-0" />
                <span>In Progress</span>
              </span>
            ) : (
              <span className="shrink-0 px-1.5 py-0.5 rounded text-[9px] font-bold bg-amber-100 text-amber-800 border border-amber-300 whitespace-nowrap">
                Pending QC
              </span>
            )}
          </div>

          {/* Row 2 (Shift & Line Context): Date · Shift · Line + Batch Qty */}
          <div className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
            <div className="flex flex-wrap items-center gap-1 min-w-0">
              <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-mono font-semibold border border-slate-200">
                {formatDisplayDate(batch.logDate)}
              </span>
              <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-semibold border border-slate-200">
                {getShortShift(batch.shift)}
              </span>
              <span className="px-1.5 py-0.5 rounded bg-slate-800 text-white font-semibold">
                {batch.line}
              </span>
            </div>

            <span className="px-1.5 py-0.5 rounded bg-teal-50 text-teal-900 border border-teal-200 font-mono font-bold shrink-0">
              Batch: {batch.batchQty} pcs
            </span>
          </div>
        </div>

        {/* Row 3 (Quality Summary / Pending Prompt) */}
        <div className="mt-2 pt-1.5 border-t border-slate-200/80 space-y-1 min-w-0">
          {insp && (insp.inspectedQty > 0 || status !== "pending") ? (
            <>
              <div className="flex items-center justify-between gap-1.5 text-[10px] font-mono">
                <span
                  className={`px-1.5 py-0.5 rounded font-extrabold border shrink-0 ${getQualityPillClass(
                    qualityPct
                  )}`}
                >
                  {qualityPct !== null ? `${qualityPct}%` : "—"}
                </span>
                <div className="flex items-center gap-1.5 truncate">
                  <span className="font-bold text-emerald-700">
                    Pass:{insp.passedQty}
                  </span>
                  <span className="text-slate-300">·</span>
                  <span
                    className={
                      insp.reworkQty > 0
                        ? "font-bold text-amber-700"
                        : "text-slate-400"
                    }
                  >
                    Rew:{insp.reworkQty}
                  </span>
                  <span className="text-slate-300">·</span>
                  <span
                    className={
                      insp.scrapQty > 0
                        ? "font-bold text-rose-700"
                        : "text-slate-400"
                    }
                  >
                    Rej:{insp.scrapQty}
                  </span>
                </div>
              </div>
              {tracedSummaryText ? (
                <div
                  className="text-[10px] font-medium text-slate-600 truncate"
                  title={tracedFullTooltip}
                >
                  {tracedSummaryText}
                </div>
              ) : (
                <div className="text-[10px] text-slate-400 truncate">
                  {insp.inspectorName
                    ? `Inspector: ${insp.inspectorName}`
                    : "Click to view / edit QC"}
                </div>
              )}
            </>
          ) : (
            <div className="flex items-center justify-between gap-1 text-[10px] text-slate-500">
              <span className="truncate">
                {batch.candidateRuns.length > 0
                  ? `${batch.candidateRuns.length} machine run${batch.candidateRuns.length > 1 ? "s" : ""} logged`
                  : "No shift machine runs matched"}
              </span>
              <span className="font-bold text-teal-700 group-hover:underline shrink-0">
                Inspect →
              </span>
            </div>
          )}
        </div>
      </div>
    );
  };

  const activeMobileFilterCount =
    (datePreset !== "last7" ? 1 : 0) +
    (shiftFilter !== "all" ? 1 : 0) +
    (lineFilter !== "all" ? 1 : 0);

  const mobileRangeLabel =
    datePreset === "today"
      ? "Today"
      : datePreset === "yesterday"
        ? "Yesterday"
        : datePreset === "last7"
          ? "Last 7 Days"
          : formatDisplayDateRange(fromDate, toDate);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      {/* Header: Compact strip inside DashboardShellProvider, full standalone header only as fallback */}
      {dashboardShell ? (
        <div className="bg-white border-b border-slate-200 px-3 sm:px-5 py-2 flex items-center justify-between gap-2 shadow-2xs">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-teal-50 border border-teal-200 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-4 h-4 text-teal-700" />
            </div>
            <div className="min-w-0 flex items-center gap-2">
              <h1 className="text-sm sm:text-base font-extrabold tracking-tight text-slate-900 truncate">
                Post-QC Inspection
              </h1>
              <span className="text-[10px] uppercase tracking-wider font-bold px-1.5 py-0.5 rounded bg-teal-50 text-teal-800 border border-teal-200 shrink-0">
                Quality QC
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={isLoadingBatches}
              onClick={() => loadRange(fromDate, toDate)}
              className="min-h-[38px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold flex items-center gap-1.5 border border-slate-200 cursor-pointer disabled:opacity-60"
            >
              {isLoadingBatches ? (
                <Spinner size="xs" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" />
              )}
              <span>{isLoadingBatches ? "Loading..." : "Refresh"}</span>
            </button>
            <Link
              href={ROUTES.ANALYTICS_TAB("machine")}
              className="hidden md:inline-flex px-2.5 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold items-center gap-1.5 transition-colors shadow-2xs"
            >
              <BarChart3 className="w-3.5 h-3.5" />
              <span>Analytics & OEE</span>
            </Link>
          </div>
        </div>
      ) : (
        <header className="bg-slate-900 border-b border-slate-800 text-white sticky top-0 z-30 shadow-sm">
          <div className="w-full px-3 sm:px-5 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-3">
              <Link
                href={ROUTES.DAILY_SHEET}
                className="px-2.5 py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 hover:text-white text-xs font-semibold flex items-center gap-1.5 border border-slate-700 transition-colors"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>← Back to Production</span>
              </Link>
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-teal-950 border border-teal-500/40 flex items-center justify-center">
                  <ShieldCheck className="w-4 h-4 text-teal-400" />
                </div>
                <div>
                  <h1 className="text-sm sm:text-base font-extrabold tracking-tight flex items-center gap-2">
                    <span>Post-QC Quality Inspection & Traceability</span>
                    <span className="text-[10px] uppercase tracking-wider font-bold px-1.5 py-0.5 rounded bg-teal-950/90 text-teal-300 border border-teal-500/40">
                      Quality QC
                    </span>
                  </h1>
                  <p className="text-[11px] text-slate-400 hidden sm:block">
                    Inspect Pre-QC shift batches and attribute Rework / Rejected
                    counts back to Operations & Machines
                  </p>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={isLoadingBatches}
                onClick={() => loadRange(fromDate, toDate)}
                className="px-2.5 py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 border border-slate-700 cursor-pointer disabled:opacity-60"
              >
                {isLoadingBatches ? (
                  <Spinner size="xs" className="text-slate-200" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5" />
                )}
                <span>{isLoadingBatches ? "Loading..." : "Refresh"}</span>
              </button>
              <Link
                href={ROUTES.ANALYTICS_TAB("machine")}
                className="px-2.5 py-1.5 rounded bg-teal-600 hover:bg-teal-500 text-white text-xs font-bold flex items-center gap-1.5 transition-colors shadow-2xs"
              >
                <BarChart3 className="w-3.5 h-3.5" />
                <span>Analytics & OEE</span>
              </Link>
            </div>
          </div>
        </header>
      )}

      <main className="w-full max-w-none px-3 sm:px-5 py-3 sm:py-4 space-y-3.5 sm:space-y-4">
        {/* Mobile Collapsible Filters & Quick Chips (< md) */}
        <div className="md:hidden bg-white rounded-xl border border-slate-200 p-3 shadow-2xs space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0 text-xs text-slate-600 truncate">
              <span className="font-semibold text-slate-900">
                {mobileRangeLabel}
              </span>
              {" · "}
              <span>
                {shiftFilter === "all" ? "All Shifts" : getShortShift(shiftFilter)}
              </span>
              {" · "}
              <span>{lineFilter === "all" ? "All Lines" : lineFilter}</span>
            </div>
            <button
              type="button"
              onClick={() => setIsMobileFiltersOpen((v) => !v)}
              className={`min-h-[40px] px-3 py-1.5 rounded-lg border text-xs font-bold flex items-center gap-1.5 shrink-0 cursor-pointer transition-colors ${
                isMobileFiltersOpen || activeMobileFilterCount > 0
                  ? "bg-slate-900 border-slate-900 text-white"
                  : "bg-slate-50 border-slate-300 text-slate-800"
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>Filters</span>
              {activeMobileFilterCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-teal-500 text-white text-[10px] font-extrabold leading-none">
                  {activeMobileFilterCount}
                </span>
              )}
              {isMobileFiltersOpen ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
            </button>
          </div>

          <div className="relative">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              inputMode="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search item, code, machine, inspector..."
              className="w-full min-h-[44px] pl-9 pr-3 py-2 text-base bg-slate-50 border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-teal-600"
            />
          </div>

          {/* Horizontal Scrollable Status Chips */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
            {(
              [
                { id: "all", label: "All" },
                { id: "pending", label: "Pending QC" },
                { id: "in_progress", label: "In Progress" },
                { id: "completed", label: "Completed" },
              ] as const
            ).map((st) => (
              <button
                key={st.id}
                type="button"
                onClick={() => setStatusFilter(st.id)}
                className={`min-h-[38px] px-3 py-1.5 text-xs font-bold rounded-full border shrink-0 transition-colors cursor-pointer ${
                  statusFilter === st.id
                    ? "bg-slate-900 border-slate-900 text-white"
                    : "bg-slate-50 border-slate-200 text-slate-700"
                }`}
              >
                {st.label}
              </button>
            ))}
          </div>

          {isMobileFiltersOpen && (
            <div className="pt-2.5 border-t border-slate-200 space-y-2.5">
              <div className="grid grid-cols-2 gap-1.5">
                {(
                  [
                    { id: "today", label: "Today" },
                    { id: "yesterday", label: "Yesterday" },
                    { id: "last7", label: "Last 7 Days" },
                  ] as const
                ).map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => handlePresetClick(p.id)}
                    className={`min-h-[40px] px-3 py-1.5 text-xs font-bold rounded-lg transition-colors cursor-pointer ${
                      datePreset === p.id
                        ? "bg-slate-900 text-white"
                        : "bg-slate-100 text-slate-700"
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setDatePreset("custom")}
                  className={`min-h-[40px] px-3 py-1.5 text-xs font-bold rounded-lg transition-colors cursor-pointer ${
                    datePreset === "custom"
                      ? "bg-teal-700 text-white"
                      : "bg-slate-100 text-slate-700"
                  }`}
                >
                  Custom Range
                </button>
              </div>

              {datePreset === "custom" && (
                <div className="space-y-2 bg-slate-50 p-2.5 rounded-lg border border-slate-200">
                  <div className="grid grid-cols-2 gap-2">
                    <DatePickerInput
                      value={customFrom}
                      onChange={setCustomFrom}
                      aria-label="From Date"
                      showIcon={false}
                      className="w-full min-h-[44px] px-2.5 py-1.5 text-sm border border-slate-300 rounded-lg bg-white font-mono"
                    />
                    <DatePickerInput
                      value={customTo}
                      onChange={setCustomTo}
                      aria-label="To Date"
                      showIcon={false}
                      className="w-full min-h-[44px] px-2.5 py-1.5 text-sm border border-slate-300 rounded-lg bg-white font-mono"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleApplyCustom}
                    className="w-full min-h-[44px] px-3 py-2 text-xs font-extrabold rounded-lg bg-slate-900 text-white cursor-pointer"
                  >
                    Apply Date Range
                  </button>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <select
                  value={shiftFilter}
                  onChange={(e) => setShiftFilter(e.target.value)}
                  className="w-full min-h-[44px] px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg font-semibold text-slate-800"
                >
                  <option value="all">All Shifts</option>
                  {shiftOptions.map((s) => (
                    <option key={s} value={s}>
                      {getShortShift(s)}
                    </option>
                  ))}
                </select>

                <select
                  value={lineFilter}
                  onChange={(e) => setLineFilter(e.target.value)}
                  className="w-full min-h-[44px] px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg font-semibold text-slate-800"
                >
                  <option value="all">All Lines</option>
                  {lineOptions.map((l) => (
                    <option key={l} value={l}>
                      {l}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}
        </div>

        {/* Desktop Filter Bar (Unchanged) */}
        <div className="hidden md:block bg-white rounded-lg border border-slate-200 p-3 shadow-2xs space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1 mr-1">
                <Calendar className="w-3.5 h-3.5 text-slate-400" />
                <span>Range:</span>
              </span>
              {(
                [
                  { id: "today", label: "Today" },
                  { id: "yesterday", label: "Yesterday" },
                  { id: "last7", label: "Last 7 Days" },
                ] as const
              ).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => handlePresetClick(p.id)}
                  className={`px-2.5 py-1 text-xs font-semibold rounded transition-colors cursor-pointer ${
                    datePreset === p.id
                      ? "bg-slate-900 text-white"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                  }`}
                >
                  {p.label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setDatePreset("custom")}
                className={`px-2.5 py-1 text-xs font-semibold rounded transition-colors cursor-pointer ${
                  datePreset === "custom"
                    ? "bg-teal-700 text-white"
                    : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                }`}
              >
                Custom
              </button>

              {datePreset === "custom" && (
                <div className="flex flex-wrap items-center gap-1.5 ml-1">
                  <DatePickerInput
                    value={customFrom}
                    onChange={setCustomFrom}
                    aria-label="From Date"
                    showIcon={false}
                    className="px-2 py-1 text-xs border border-slate-300 rounded bg-white font-mono"
                  />
                  <span className="text-xs text-slate-400">to</span>
                  <DatePickerInput
                    value={customTo}
                    onChange={setCustomTo}
                    aria-label="To Date"
                    showIcon={false}
                    className="px-2 py-1 text-xs border border-slate-300 rounded bg-white font-mono"
                  />
                  <button
                    type="button"
                    onClick={handleApplyCustom}
                    className="px-2.5 py-1 text-xs font-bold rounded bg-slate-900 text-white hover:bg-slate-800 cursor-pointer"
                  >
                    Apply
                  </button>
                </div>
              )}
            </div>

            <div className="text-xs font-mono text-slate-500">
              Showing:{" "}
              <strong className="text-slate-800">
                {formatDisplayDateRange(fromDate, toDate)}
              </strong>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
            <Filter className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <select
              value={shiftFilter}
              onChange={(e) => setShiftFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded font-semibold text-slate-800"
            >
              <option value="all">All Shifts</option>
              {shiftOptions.map((s) => (
                <option key={s} value={s}>
                  {getShortShift(s)}
                </option>
              ))}
            </select>

            <select
              value={lineFilter}
              onChange={(e) => setLineFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded font-semibold text-slate-800"
            >
              <option value="all">All Lines</option>
              {lineOptions.map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </select>

            <div className="relative flex-1 min-w-[200px] max-w-xs">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search item, code, machine, inspector..."
                className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-teal-600"
              />
            </div>

            <div className="flex items-center gap-1 bg-slate-100 p-0.5 rounded-md ml-auto">
              {(
                [
                  { id: "all", label: "All" },
                  { id: "pending", label: "Pending QC" },
                  { id: "in_progress", label: "In Progress" },
                  { id: "completed", label: "Completed" },
                ] as const
              ).map((st) => (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => setStatusFilter(st.id)}
                  className={`px-2.5 py-1 text-[11px] font-bold rounded transition-colors cursor-pointer ${
                    statusFilter === st.id
                      ? "bg-white text-slate-900 shadow-2xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {st.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Compact 2x2 Mobile KPI Strip (< md) */}
        <div className="md:hidden grid grid-cols-2 gap-2">
          <div className="bg-white rounded-xl border border-slate-200 p-2.5 shadow-2xs">
            <div className="text-[10px] font-bold uppercase text-slate-500">
              Total Batches
            </div>
            <div className="text-lg font-black font-mono text-slate-900">
              {kpis.totalBatches}
            </div>
            <div className="text-[10px] text-slate-500 font-mono truncate">
              {kpis.totalBatchPcs.toLocaleString()} Pre-QC pcs
            </div>
          </div>

          <div className="bg-white rounded-xl border border-amber-200 p-2.5 shadow-2xs">
            <div className="text-[10px] font-bold uppercase text-amber-700 flex items-center gap-1">
              <Clock className="w-3 h-3" />
              <span>Pending QC</span>
            </div>
            <div className="text-lg font-black font-mono text-amber-700">
              {kpis.pendingBatches}
            </div>
            <div className="text-[10px] text-amber-700/80 font-mono truncate">
              {kpis.totalInspectedPcs.toLocaleString()} insp pcs
            </div>
          </div>

          <div className="bg-white rounded-xl border border-rose-200 p-2.5 shadow-2xs">
            <div className="text-[10px] font-bold uppercase text-rose-700">
              Rework + Rejected
            </div>
            <div className="text-lg font-black font-mono text-rose-700">
              {kpis.totalFailedPcs.toLocaleString()}
            </div>
            <div className="text-[10px] text-rose-700/80 font-mono truncate">
              {kpis.totalReworkPcs} Rew · {kpis.totalRejectedPcs} Rej
            </div>
          </div>

          <div
            className={`bg-white rounded-xl border p-2.5 shadow-2xs flex flex-col justify-between ${OEE_METRIC_COLORS.quality.cardBorderClass}`}
          >
            <div className="flex items-center justify-between text-[10px] font-bold uppercase">
              <span className={OEE_METRIC_COLORS.quality.textClass}>
                Quality %
              </span>
              <ShieldCheck
                className={`w-3.5 h-3.5 ${OEE_METRIC_COLORS.quality.iconClass}`}
              />
            </div>
            <div
              className={`text-lg font-black font-mono ${OEE_METRIC_COLORS.quality.textClass}`}
            >
              {kpis.batchQualityPct !== null
                ? `${kpis.batchQualityPct}%`
                : "Pending"}
            </div>
            <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden mt-1">
              <div
                className={`${OEE_METRIC_COLORS.quality.barClass} h-full rounded-full transition-all`}
                style={{
                  width: `${
                    kpis.batchQualityPct !== null
                      ? Math.min(100, kpis.batchQualityPct)
                      : 0
                  }%`,
                }}
              />
            </div>
          </div>
        </div>

        {/* Desktop 6-Card KPI Strip (Unchanged) */}
        <div className="hidden md:grid md:grid-cols-3 lg:grid-cols-6 gap-2.5">
          <div className="bg-white rounded-lg border border-slate-200 p-3 shadow-2xs">
            <div className="text-[11px] font-bold uppercase text-slate-500">
              Total Batches
            </div>
            <div className="text-xl font-black font-mono text-slate-900 mt-0.5">
              {kpis.totalBatches}
            </div>
            <div className="text-[11px] text-slate-500 font-mono">
              {kpis.totalBatchPcs.toLocaleString()} Pre-QC pcs
            </div>
          </div>

          <div className="bg-white rounded-lg border border-amber-200 p-3 shadow-2xs">
            <div className="text-[11px] font-bold uppercase text-amber-700 flex items-center gap-1">
              <Clock className="w-3 h-3" />
              <span>Pending QC</span>
            </div>
            <div className="text-xl font-black font-mono text-amber-700 mt-0.5">
              {kpis.pendingBatches}
            </div>
            <div className="text-[11px] text-amber-700/80">Awaiting check</div>
          </div>

          <div className="bg-white rounded-lg border border-slate-200 p-3 shadow-2xs">
            <div className="text-[11px] font-bold uppercase text-slate-500">
              Inspected Pcs
            </div>
            <div className="text-xl font-black font-mono text-slate-900 mt-0.5">
              {kpis.totalInspectedPcs.toLocaleString()}
            </div>
            <div className="text-[11px] text-slate-500 font-mono">
              of {kpis.totalBatchPcs.toLocaleString()} pcs
            </div>
          </div>

          <div className="bg-white rounded-lg border border-emerald-200 p-3 shadow-2xs">
            <div className="text-[11px] font-bold uppercase text-emerald-700">
              Passed Pcs
            </div>
            <div className="text-xl font-black font-mono text-emerald-700 mt-0.5">
              {kpis.totalPassedPcs.toLocaleString()}
            </div>
            <div className="text-[11px] text-emerald-700/80">Accepted</div>
          </div>

          <div className="bg-white rounded-lg border border-rose-200 p-3 shadow-2xs">
            <div className="text-[11px] font-bold uppercase text-rose-700">
              Failed (Rework + Rejected)
            </div>
            <div className="text-xl font-black font-mono text-rose-700 mt-0.5">
              {kpis.totalFailedPcs.toLocaleString()}
            </div>
            <div className="text-[11px] text-rose-700/80 font-mono">
              {kpis.totalReworkPcs} Rework · {kpis.totalRejectedPcs} Rejected
            </div>
          </div>

          <div
            className={`bg-white rounded-lg border p-3 shadow-2xs flex flex-col justify-between ${OEE_METRIC_COLORS.quality.cardBorderClass}`}
          >
            <div className="flex items-center justify-between text-[11px] font-bold uppercase">
              <span className={OEE_METRIC_COLORS.quality.textClass}>
                Batch Quality %
              </span>
              <ShieldCheck
                className={`w-3.5 h-3.5 ${OEE_METRIC_COLORS.quality.iconClass}`}
              />
            </div>
            <div
              className={`text-xl font-black font-mono mt-0.5 ${OEE_METRIC_COLORS.quality.textClass}`}
            >
              {kpis.batchQualityPct !== null
                ? `${kpis.batchQualityPct}%`
                : "Pending"}
            </div>
            <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden mt-1">
              <div
                className={`${OEE_METRIC_COLORS.quality.barClass} h-full rounded-full transition-all`}
                style={{
                  width: `${
                    kpis.batchQualityPct !== null
                      ? Math.min(100, kpis.batchQualityPct)
                      : 0
                  }%`,
                }}
              />
            </div>
          </div>
        </div>

        {/* Compact Batch Blocks: Pending & In Progress FIRST, Completed BELOW */}
        <div>
          {filteredBatches.length === 0 ? (
          <div className="bg-white rounded-lg border border-slate-200 p-10 text-center space-y-2">
            <Package className="w-8 h-8 text-slate-300 mx-auto" />
            <p className="text-sm font-bold text-slate-700">
              No Pre-QC Production Batches Found
            </p>
            <p className="text-xs text-slate-500">
              Enter finished production counts in Daily Shift Sheet or Machines
              Shift Production, or widen the date range above.
            </p>
          </div>
        ) : (
          <div className="space-y-5">
            {needsInspectionBatches.length > 0 && (
              <section className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-amber-500" />
                    <h2 className="text-xs sm:text-sm font-extrabold uppercase tracking-wider text-slate-800">
                      Needs QC Inspection (Pending & In Progress)
                    </h2>
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-900 border border-amber-300">
                      {needsInspectionBatches.length}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                  {needsInspectionBatches.map(renderBatchBlock)}
                </div>
              </section>
            )}

            {completedBatches.length > 0 && (
              <section className="space-y-2.5">
                <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-200">
                  <div className="flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-emerald-500" />
                    <h2 className="text-xs sm:text-sm font-extrabold uppercase tracking-wider text-slate-700">
                      Completed QC
                    </h2>
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
                      {completedBatches.length}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                  {completedBatches.map(renderBatchBlock)}
                </div>
              </section>
            )}
          </div>
          )}
        </div>
      </main>

      {activeBatch && (
        <QcBatchInspectorModal
          batch={activeBatch}
          masterData={masterData}
          inspectors={inspectors}
          defectReasons={defectReasons}
          onInspectorAdded={handleInspectorAdded}
          onDefectReasonAdded={handleDefectReasonAdded}
          onClose={() => setActiveBatch(null)}
          onSaved={handleBatchSaved}
        />
      )}
    </div>
  );
};
export default QualityDashboardClient;
