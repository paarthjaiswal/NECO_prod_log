"use client";

import React from "react";
import { CheckCircle2, Clock, Cpu, Target } from "lucide-react";
import { OeeMetrics } from "@/services/analyticsEngine";
import { OEE_METRIC_COLORS } from "@/lib/metricColors";
import { TOTAL_DOWNTIME_THEME } from "@/services/downtimePalette";

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function getOeeCardClass(oee: number): string {
  if (oee >= 85) return "text-emerald-800 bg-emerald-50/90 border-emerald-200";
  if (oee >= 65) return "text-amber-800 bg-amber-50/90 border-amber-200";
  return "text-rose-800 bg-rose-50/90 border-rose-200";
}

function getPlanCardTokens(pct: number, hasTarget: boolean) {
  if (!hasTarget) {
    return {
      cardClass: "bg-white border-slate-200 border-t-4 border-t-slate-400",
      valueClass: "text-slate-700",
      barClass: "bg-slate-400",
      iconClass: "text-slate-500",
    };
  }
  if (pct >= 100) {
    return {
      cardClass: "bg-white border-emerald-200 border-t-4 border-t-emerald-500",
      valueClass: "text-emerald-700",
      barClass: "bg-emerald-500",
      iconClass: "text-emerald-600",
    };
  }
  if (pct >= 80) {
    return {
      cardClass: "bg-white border-amber-200 border-t-4 border-t-amber-500",
      valueClass: "text-amber-700",
      barClass: "bg-amber-500",
      iconClass: "text-amber-600",
    };
  }
  return {
    cardClass: "bg-white border-rose-200 border-t-4 border-t-rose-500",
    valueClass: "text-rose-700",
    barClass: "bg-rose-500",
    iconClass: "text-rose-600",
  };
}

interface ExecutiveKpiStripProps {
  metrics: OeeMetrics;
}

export const ExecutiveKpiStrip: React.FC<ExecutiveKpiStripProps> = ({
  metrics,
}) => {
  const totalActualOutput = metrics.totalActual || 0;
  const totalTargetOutput = metrics.totalStd || 0;
  const hasTarget = totalTargetOutput > 0;
  const planAchievedPct = hasTarget
    ? round2((totalActualOutput / totalTargetOutput) * 100)
    : 0;
  const planTokens = getPlanCardTokens(planAchievedPct, hasTarget);

  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
      {/* CARD 1: Overall OEE */}
      <div
        className={`px-3 py-2 rounded-xl border shadow-2xs flex flex-col justify-between ${getOeeCardClass(
          metrics.oeePct
        )}`}
        title={`OEE = Availability (${metrics.availabilityPct}%) × Productivity (${
          metrics.productivityPctDisplay !== null
            ? `${metrics.productivityPctDisplay}%`
            : "–"
        }) × Quality (${metrics.qualityPct}%)`}
      >
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wide truncate">
            Overall OEE
          </span>
          <span className="text-lg sm:text-xl font-extrabold tabular-nums leading-none shrink-0">
            {metrics.oeePct}%
          </span>
        </div>
        <div className="w-full bg-white/50 rounded-full h-1 overflow-hidden my-1.5">
          <div
            className="bg-current h-full rounded-full opacity-75 transition-all duration-300"
            style={{ width: `${Math.min(100, metrics.oeePct)}%` }}
          />
        </div>
        <div className="text-[11px] font-mono opacity-85 truncate">
          Avail {metrics.availableMinutes.toFixed(0)}m · Act{" "}
          {metrics.totalActual.toLocaleString()}
        </div>
      </div>

      {/* CARD 2: Availability */}
      <div
        className={`bg-white px-3 py-2 rounded-xl border shadow-2xs flex flex-col justify-between ${OEE_METRIC_COLORS.availability.cardBorderClass}`}
        title="Availability % = (Total Time − Power − Break Down) / Total Time"
      >
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-600 flex items-center gap-1 min-w-0 truncate">
            <Clock
              className={`w-3.5 h-3.5 shrink-0 ${OEE_METRIC_COLORS.availability.iconClass}`}
            />
            <span className="truncate">Availability</span>
          </span>
          <span
            className={`text-lg sm:text-xl font-extrabold tabular-nums leading-none shrink-0 ${OEE_METRIC_COLORS.availability.textClass}`}
          >
            {metrics.availabilityPct}%
          </span>
        </div>
        <div className="w-full bg-slate-100 rounded-full h-1 overflow-hidden my-1.5">
          <div
            className={`${OEE_METRIC_COLORS.availability.barClass} h-full rounded-full transition-all duration-300`}
            style={{ width: `${Math.min(100, metrics.availabilityPct)}%` }}
          />
        </div>
        <div className="text-[11px] font-mono text-slate-600 truncate">
          {metrics.availableMinutes.toLocaleString()}m · Loss{" "}
          <span className={TOTAL_DOWNTIME_THEME.textClass}>
            {metrics.availabilityLossMinutes.toLocaleString()}m
          </span>
        </div>
      </div>

      {/* CARD 3: Productivity */}
      <div
        className={`bg-white px-3 py-2 rounded-xl border shadow-2xs flex flex-col justify-between ${OEE_METRIC_COLORS.productivity.cardBorderClass}`}
        title={`Prod Mins: ${metrics.productiveMinutes}m / Available Time: ${metrics.netAvailableMinutes}m · Actual: ${metrics.totalActual.toLocaleString()} pcs / Target: ${metrics.effectiveTargetPcs.toLocaleString()} pcs`}
      >
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-600 flex items-center gap-1 min-w-0 truncate">
            <Cpu
              className={`w-3.5 h-3.5 shrink-0 ${OEE_METRIC_COLORS.productivity.iconClass}`}
            />
            <span className="truncate">Productivity</span>
          </span>
          <span
            className={`text-lg sm:text-xl font-extrabold tabular-nums leading-none shrink-0 ${
              metrics.productivityPctDisplay !== null
                ? OEE_METRIC_COLORS.productivity.textClass
                : "text-slate-400"
            }`}
          >
            {metrics.productivityPctDisplay !== null
              ? `${metrics.productivityPctDisplay}%`
              : "–"}
          </span>
        </div>
        <div className="w-full bg-slate-100 rounded-full h-1 overflow-hidden my-1.5">
          <div
            className={`${OEE_METRIC_COLORS.productivity.barClass} h-full rounded-full transition-all duration-300`}
            style={{ width: `${Math.min(100, metrics.productivityPct)}%` }}
          />
        </div>
        <div className="text-[11px] font-mono text-slate-600 truncate">
          {metrics.productiveMinutes.toLocaleString()}m /{" "}
          {metrics.availableMinutes.toLocaleString()}m
        </div>
      </div>

      {/* CARD 4: Quality */}
      <div
        className={`bg-white px-3 py-2 rounded-xl border shadow-2xs flex flex-col justify-between ${OEE_METRIC_COLORS.quality.cardBorderClass}`}
        title={`Post-QC Quality = Good Output (${metrics.goodOutput}) / Actual (${metrics.totalActual}) — ${metrics.totalQcDefects ?? 0} QC defects (${metrics.totalQcRework ?? 0} Rework, ${metrics.totalQcScrap ?? 0} Rejected)`}
      >
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-600 flex items-center gap-1 min-w-0 truncate">
            <CheckCircle2
              className={`w-3.5 h-3.5 shrink-0 ${OEE_METRIC_COLORS.quality.iconClass}`}
            />
            <span className="truncate">Quality</span>
          </span>
          <span
            className={`text-lg sm:text-xl font-extrabold tabular-nums leading-none shrink-0 ${OEE_METRIC_COLORS.quality.textClass}`}
          >
            {metrics.qualityPct}%
          </span>
        </div>
        <div className="w-full bg-slate-100 rounded-full h-1 overflow-hidden my-1.5">
          <div
            className={`${OEE_METRIC_COLORS.quality.barClass} h-full rounded-full transition-all duration-300`}
            style={{ width: `${Math.min(100, metrics.qualityPct)}%` }}
          />
        </div>
        <div className="text-[11px] font-mono text-emerald-700 font-semibold truncate">
          Good: {metrics.goodOutput.toLocaleString()} pcs
          {(metrics.totalQcDefects ?? 0) > 0 && (
            <span className={`ml-1 ${OEE_METRIC_COLORS.quality.textClass}`}>
              (-{metrics.totalQcDefects})
            </span>
          )}
        </div>
      </div>

      {/* CARD 5 (Rightmost): Plan Achieved */}
      <div
        className={`col-span-2 sm:col-span-1 px-3 py-2 rounded-xl border shadow-2xs flex flex-col justify-between ${planTokens.cardClass}`}
        title={
          hasTarget
            ? `Plan Achieved = Actual (${totalActualOutput.toLocaleString()}) / Target (${Math.round(totalTargetOutput).toLocaleString()})`
            : "Plan Achieved = Actual / Target (No target set)"
        }
      >
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-600 flex items-center gap-1 min-w-0 truncate">
            <Target className={`w-3.5 h-3.5 shrink-0 ${planTokens.iconClass}`} />
            <span className="truncate">Plan Achieved</span>
          </span>
          <span
            className={`text-lg sm:text-xl font-extrabold tabular-nums leading-none shrink-0 ${planTokens.valueClass}`}
          >
            {hasTarget ? `${planAchievedPct.toFixed(1)}%` : "—"}
          </span>
        </div>
        <div className="w-full bg-slate-100 rounded-full h-1 overflow-hidden my-1.5">
          <div
            className={`${planTokens.barClass} h-full rounded-full transition-all duration-300`}
            style={{ width: `${Math.min(100, hasTarget ? planAchievedPct : 0)}%` }}
          />
        </div>
        <div className="text-[11px] font-mono text-slate-600 truncate">
          {totalActualOutput.toLocaleString()} /{" "}
          {Math.round(totalTargetOutput).toLocaleString()} pcs
        </div>
      </div>
    </div>
  );
};

export default ExecutiveKpiStrip;
