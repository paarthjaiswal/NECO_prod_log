"use client";

import React from "react";
import { BreakdownTotals } from "@/services/analyticsEngine";
import { buildDtBreakdownPills, DtPillItem } from "@/lib/yesterdayDt";

/**
 * Maps all 9 DT categories, filters strictly to non-zero minutes (`> 0`),
 * and sorts descending by duration so the biggest downtime drivers appear first.
 */
export function getSortedNonZeroDt(
  dtBreakdown: BreakdownTotals | null | undefined,
  totalShiftMinutes = 0
): DtPillItem[] {
  if (!dtBreakdown) return [];
  return buildDtBreakdownPills(dtBreakdown, totalShiftMinutes);
}

type DtBreakdownPillsProps =
  | {
      dtBreakdown: BreakdownTotals | null | undefined;
      totalShiftMinutes?: number;
      maxWidthClass?: string;
      pills?: never;
    }
  | {
      pills: DtPillItem[];
      maxWidthClass?: string;
      dtBreakdown?: never;
      totalShiftMinutes?: never;
    };

export const DtBreakdownPills: React.FC<DtBreakdownPillsProps> = (props) => {
  const resolvedPills =
    props.pills !== undefined
      ? props.pills
      : getSortedNonZeroDt(props.dtBreakdown, props.totalShiftMinutes ?? 0);

  if (!resolvedPills || resolvedPills.length === 0) {
    return <span className="text-slate-400 text-xs">—</span>;
  }

  const maxWidthClass =
    props.maxWidthClass !== undefined ? props.maxWidthClass : "max-w-[260px]";

  return (
    <div className={`flex flex-wrap gap-1 ${maxWidthClass} font-sans`.trim()}>
      {resolvedPills.map((p) => (
        <span
          key={p.key}
          title={`${p.fullLabel}: ${p.minutesText}m (${p.shiftPct}% of shift time)`}
          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-semibold whitespace-nowrap leading-tight ${p.badgeClass}`}
        >
          <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${p.dotClass}`} />
          <span>
            {p.shortLabel}: {p.minutesText}
          </span>
        </span>
      ))}
    </div>
  );
};
