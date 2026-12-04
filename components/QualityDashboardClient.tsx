"use client";

import React, { useCallback, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowLeft,
  BarChart3,
  Calendar,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Filter,
  Package,
  RefreshCw,
  Search,
  ShieldCheck,
} from "lucide-react";
import {
  MasterDataState,
  QcBatchInspection,
  QcBatchStatus,
  QcBatchViewModel,
  QcDefectAttribution,
} from "@/types";
import { OEE_METRIC_COLORS } from "@/lib/metricColors";
import { ROUTES } from "@/lib/routes";
import { getQualityBatchesForRange } from "@/actions/qualityActions";
import { useFeedback } from "@/context/FeedbackContext";
import { QcBatchInspectorModal } from "./QcBatchInspectorModal";

interface QualityDashboardClientProps {
  initialBatches: QcBatchViewModel[];
  masterData: MasterDataState;
  initialDate: string;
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
  masterData,
  initialDate,
}) => {
  const { runWithFeedback } = useFeedback();

  const [batches, setBatches] = useState<QcBatchViewModel[]>(initialBatches);
  const [datePreset, setDatePreset] = useState<DatePreset>("today");
  const [fromDate, setFromDate] = useState<string>(initialDate);
  const [toDate, setToDate] = useState<string>(initialDate);
  const [customFrom, setCustomFrom] = useState<string>(initialDate);
  const [customTo, setCustomTo] = useState<string>(initialDate);

  const [shiftFilter, setShiftFilter] = useState<string>("all");
  const [lineFilter, setLineFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [searchQuery, setSearchQuery] = useState<string>("");

  const [activeBatch, setActiveBatch] = useState<QcBatchViewModel | null>(null);

  const loadRange = useCallback(
    async (from: string, to: string) => {
      if (!from || !to) return;
      const fresh = await runWithFeedback(
        () => getQualityBatchesForRange(from, to),
        {
          loadingMessage: "Loading QC batches...",
          errorTitle: "Failed to load Quality batches",
        }
      );
      if (fresh) {
        setBatches(fresh);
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

  const filteredBatches = useMemo(() => {
    return batches.filter((b) => {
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
  }, [batches, statusFilter, shiftFilter, lineFilter, searchQuery]);

  // Top KPI summary computed over filtered batches
  const kpis = useMemo(() => {
    let totalBatches = 0;
    let pendingBatches = 0;
    let totalBatchPcs = 0;
    let totalInspectedPcs = 0;
    let totalPassedPcs = 0;
    let totalReworkPcs = 0;
    let totalScrapPcs = 0;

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
        totalScrapPcs += b.inspection.scrapQty;
      }
    }

    const totalFailedPcs = totalReworkPcs + totalScrapPcs;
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
      totalScrapPcs,
      totalFailedPcs,
      batchQualityPct,
    };
  }, [filteredBatches]);

  // Group batches strictly as Date -> Shift -> Line -> Item
  const groupedSections = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        logDate: string;
        shift: string;
        line: string;
        items: QcBatchViewModel[];
      }
    >();

    for (const b of filteredBatches) {
      const key = `${b.logDate}|${b.shift}|${b.line}`;
      let group = map.get(key);
      if (!group) {
        group = {
          key,
          logDate: b.logDate,
          shift: b.shift,
          line: b.line,
          items: [],
        };
        map.set(key, group);
      }
      group.items.push(b);
    }

    return Array.from(map.values());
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

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      {/* Top Industrial Header */}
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
                  Inspect Pre-QC shift batches and attribute rework / scrap back
                  to exact Operations & Machines
                </p>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => loadRange(fromDate, toDate)}
              className="px-2.5 py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 border border-slate-700 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Refresh</span>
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

      <main className="w-full max-w-7xl mx-auto px-3 sm:px-5 py-4 space-y-4">
        {/* Top Filter Bar */}
        <div className="bg-white rounded-lg border border-slate-200 p-3 shadow-2xs space-y-2.5">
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
                  <input
                    type="date"
                    value={customFrom}
                    onChange={(e) => setCustomFrom(e.target.value)}
                    className="px-2 py-1 text-xs border border-slate-300 rounded bg-white font-mono"
                  />
                  <span className="text-xs text-slate-400">to</span>
                  <input
                    type="date"
                    value={customTo}
                    onChange={(e) => setCustomTo(e.target.value)}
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
                {fromDate === toDate ? fromDate : `${fromDate} → ${toDate}`}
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

        {/* Top KPI Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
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
              Failed (Rework + Scrap)
            </div>
            <div className="text-xl font-black font-mono text-rose-700 mt-0.5">
              {kpis.totalFailedPcs.toLocaleString()}
            </div>
            <div className="text-[11px] text-rose-700/80 font-mono">
              {kpis.totalReworkPcs} Rework · {kpis.totalScrapPcs} Scrap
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

        {/* Grouped Batch Queue (Date -> Shift -> Line -> Item) */}
        {groupedSections.length === 0 ? (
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
          <div className="space-y-4">
            {groupedSections.map((group) => {
              const gInspected = group.items.reduce(
                (s, b) => s + (b.inspection?.inspectedQty || 0),
                0
              );
              const gPassed = group.items.reduce(
                (s, b) => s + (b.inspection?.passedQty || 0),
                0
              );
              const gBatchPcs = group.items.reduce((s, b) => s + b.batchQty, 0);
              const gQualityPct =
                gInspected > 0
                  ? Number(((gPassed / gInspected) * 100).toFixed(1))
                  : null;

              return (
                <section
                  key={group.key}
                  className="bg-white rounded-lg border border-slate-200 shadow-2xs overflow-hidden"
                >
                  {/* Group Section Header */}
                  <div className="bg-slate-900 text-white px-3.5 py-2 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs font-bold">
                      <span className="font-mono text-teal-300">
                        {group.logDate}
                      </span>
                      <span className="text-slate-500">·</span>
                      <span>{getShortShift(group.shift)}</span>
                      <span className="text-slate-500">·</span>
                      <span className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-white">
                        {group.line}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                      <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-200 font-mono">
                        {group.items.length}{" "}
                        {group.items.length === 1 ? "Batch" : "Batches"} ·{" "}
                        {gInspected > 0
                          ? `${gPassed}/${gInspected} Passed`
                          : `${gBatchPcs} Pre-QC`}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded font-bold border ${getQualityPillClass(
                          gQualityPct
                        )}`}
                      >
                        {gQualityPct !== null
                          ? `${gQualityPct}% Quality`
                          : "Pending QC"}
                      </span>
                    </div>
                  </div>

                  {/* Batch Rows */}
                  <div className="divide-y divide-slate-100">
                    {group.items.map((batch) => {
                      const insp = batch.inspection;
                      const status: QcBatchStatus = insp?.status || "pending";
                      const failedQty = insp
                        ? insp.reworkQty + insp.scrapQty
                        : 0;
                      const qualityPct =
                        insp && insp.inspectedQty > 0
                          ? Number(
                              (
                                (insp.passedQty / insp.inspectedQty) *
                                100
                              ).toFixed(1)
                            )
                          : null;
                      const qtyChanged =
                        Boolean(insp) && insp!.batchQty !== batch.batchQty;

                      return (
                        <div
                          key={batch.batchId}
                          className="p-3 sm:px-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 hover:bg-slate-50/70 transition-colors"
                        >
                          {/* Left: Item Identity & Traced Machines */}
                          <div className="space-y-1.5 min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-extrabold text-slate-900">
                                {batch.itemName}
                              </span>
                              {batch.itemCode && (
                                <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200 font-mono text-[11px]">
                                  {batch.itemCode}
                                </span>
                              )}

                              {/* Status Pill */}
                              {status === "completed" ? (
                                <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300 text-[10px] font-bold inline-flex items-center gap-1">
                                  <CheckCircle2 className="w-3 h-3" />
                                  <span>Completed</span>
                                </span>
                              ) : status === "in_progress" ? (
                                <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-300 text-[10px] font-bold inline-flex items-center gap-1">
                                  <Clock className="w-3 h-3" />
                                  <span>In Progress</span>
                                </span>
                              ) : (
                                <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-slate-300 text-[10px] font-bold">
                                  Pending QC
                                </span>
                              )}

                              {qtyChanged && (
                                <span
                                  className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-400 text-[10px] font-bold inline-flex items-center gap-1"
                                  title={`Inspected against ${insp!.batchQty} pcs; current Pre-QC is ${batch.batchQty} pcs`}
                                >
                                  <AlertTriangle className="w-3 h-3 text-amber-600" />
                                  <span>Qty Changed</span>
                                </span>
                              )}
                            </div>

                            {/* Traced Machine Summary Pills */}
                            {batch.attributions.length > 0 ? (
                              <div className="flex flex-wrap items-center gap-1.5">
                                {batch.attributions.map((attr) => (
                                  <span
                                    key={attr.id}
                                    className={`px-2 py-0.5 rounded text-[11px] font-semibold border ${
                                      attr.defectType === "scrap"
                                        ? "bg-rose-50 text-rose-800 border-rose-200"
                                        : "bg-amber-50 text-amber-900 border-amber-200"
                                    }`}
                                    title={
                                      attr.defectReason ||
                                      `${attr.defectType} attributed to ${attr.machineName}`
                                    }
                                  >
                                    {attr.machineName} · {attr.operation} (-
                                    {attr.defectQty})
                                  </span>
                                ))}
                              </div>
                            ) : (
                              <div className="text-[11px] text-slate-500">
                                {batch.candidateRuns.length > 0 ? (
                                  <span>
                                    Shift Ops:{" "}
                                    {batch.candidateRuns
                                      .map(
                                        (c) =>
                                          `${c.machineName} (${
                                            c.operation || "Default"
                                          })`
                                      )
                                      .join(", ")}
                                  </span>
                                ) : (
                                  <span>
                                    No matching machine runs logged on this
                                    shift
                                  </span>
                                )}
                              </div>
                            )}
                          </div>

                          {/* Right: Counts, Rating, Action */}
                          <div className="flex flex-wrap items-center gap-3 shrink-0">
                            <div className="flex items-center gap-3 text-xs font-mono">
                              <div className="text-right">
                                <div className="text-[10px] font-sans uppercase font-bold text-slate-400">
                                  Batch Qty
                                </div>
                                <div className="font-bold text-slate-900">
                                  {batch.batchQty} pcs
                                </div>
                              </div>

                              <div className="text-right">
                                <div className="text-[10px] font-sans uppercase font-bold text-slate-400">
                                  Pass / Fail
                                </div>
                                {insp ? (
                                  <div>
                                    <span className="font-bold text-emerald-700">
                                      {insp.passedQty}
                                    </span>
                                    <span className="text-slate-400"> / </span>
                                    <span
                                      className={
                                        failedQty > 0
                                          ? "font-bold text-rose-700"
                                          : "text-slate-500"
                                      }
                                    >
                                      {failedQty}
                                    </span>
                                    {failedQty > 0 && (
                                      <span className="text-[10px] text-slate-500 ml-1">
                                        ({insp.reworkQty}R/{insp.scrapQty}S)
                                      </span>
                                    )}
                                  </div>
                                ) : (
                                  <span className="text-slate-400">—</span>
                                )}
                              </div>

                              <span
                                className={`px-2 py-1 rounded-md text-xs font-extrabold border min-w-[64px] text-center ${getQualityPillClass(
                                  qualityPct
                                )}`}
                              >
                                {qualityPct !== null ? `${qualityPct}%` : "—"}
                              </span>
                            </div>

                            <button
                              type="button"
                              onClick={() => setActiveBatch(batch)}
                              className="px-3 py-1.5 rounded-md bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold flex items-center gap-1.5 transition-colors shadow-2xs cursor-pointer"
                            >
                              <ClipboardCheck className="w-3.5 h-3.5" />
                              <span>Inspect / Edit QC</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </main>

      {activeBatch && (
        <QcBatchInspectorModal
          batch={activeBatch}
          masterData={masterData}
          onClose={() => setActiveBatch(null)}
          onSaved={handleBatchSaved}
        />
      )}
    </div>
  );
};
export default QualityDashboardClient;
