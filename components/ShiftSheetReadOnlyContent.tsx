"use client";
import React, { useMemo } from "react";
import { ExternalLink, Package, Clock, UserCheck, Layers } from "lucide-react";
import { ShiftItemProductionRow, QcBatchInspection } from "@/types";
import { calculateTotalBreakdown, buildCanonicalItemKey } from "@/services/storageService";
import {
  EnrichedAnalyticsRow,
  OeeMetrics,
  calculateOeeMetrics,
  resolveProductQcMetrics,
  buildShiftLineInchargeKey,
} from "@/services/analyticsEngine";
import {
  BD_KEYS,
  DOWNTIME_PALETTE,
  TOTAL_DOWNTIME_THEME,
} from "@/services/downtimePalette";
import { OEE_METRIC_COLORS } from "@/lib/metricColors";
import {
  extractCombinedSplitTotals,
  isMergedSplitGroup,
  round2,
} from "@/lib/splitAllocation";

export interface ShiftSheetReadOnlyContentProps {
  rows: EnrichedAnalyticsRow[];
  itemProdRows: ShiftItemProductionRow[];
  groupByShift?: boolean;
  onSelectMachine: (machineId: string, machineName: string, line: string) => void;
  emptyMessage?: string;
  shiftWorkingMinutesOverride?: number;
  shiftInchargeName?: string;
  inchargeLookup?: Map<string, string>;
  qcInspections?: QcBatchInspection[];
}

function getOeeBadgeClass(oee: number): string {
  if (oee >= 85) return "bg-emerald-100 text-emerald-800 border-emerald-300";
  if (oee >= 65) return "bg-amber-100 text-amber-800 border-amber-300";
  return "bg-rose-100 text-rose-800 border-rose-300";
}

function getShiftSortRank(shift: string): number {
  const s = (shift || "").trim().toLowerCase();
  if (/^shift\s*a\b/.test(s)) return 1;
  if (/^shift\s*b\b/.test(s)) return 2;
  if (/^shift\s*c\b/.test(s)) return 3;
  return 4;
}

function compareShiftsCanonically(a: string, b: string): number {
  const rA = getShiftSortRank(a);
  const rB = getShiftSortRank(b);
  if (rA !== rB) return rA - rB;
  return a.localeCompare(b);
}

function getDefaultWorkingMinutes(shift: string): number {
  const s = (shift || "").toLowerCase();
  if (s.includes("shift c")) return 375;
  return 465;
}

function sortSheetRows(list: EnrichedAnalyticsRow[]): EnrichedAnalyticsRow[] {
  return [...list].sort((a, b) => {
    const dCmp = (a.date || "").localeCompare(b.date || "");
    if (dCmp !== 0) return dCmp;
    const sCmp = compareShiftsCanonically(a.shift || "", b.shift || "");
    if (sCmp !== 0) return sCmp;
    const lCmp = (a.line || "").localeCompare(b.line || "", undefined, {
      numeric: true,
      sensitivity: "base",
    });
    if (lCmp !== 0) return lCmp;
    const srDiff = (Number(a.srNo) || 0) - (Number(b.srNo) || 0);
    if (srDiff !== 0) return srDiff;
    const nameCmp = (a.machineName || "").localeCompare(b.machineName || "");
    if (nameCmp !== 0) return nameCmp;
    const idCmp = (a.machineId || "").localeCompare(b.machineId || "");
    if (idCmp !== 0) return idCmp;
    return (Number(a.runNo) || 1) - (Number(b.runNo) || 1);
  });
}

function computeUniqueShiftMinutes(rows: EnrichedAnalyticsRow[], fallback?: number): number {
  if (rows.length === 0) return fallback || 0;
  // First aggregate base shift minutes per (date, shift, line, machine) so merged splits sum cleanly
  const machineBases = new Map<string, { shiftKey: string; baseMins: number }>();
  for (const r of rows) {
    const shiftKey = `${r.date || ""}__${(r.shift || "").toLowerCase()}`;
    const isTemp = Boolean(r.isTempMachine || r.machineId?.startsWith("temp_"));
    const machKey = `${shiftKey}__${(r.line || "").toLowerCase()}__${r.machineId || r.machineName}__${isTemp}`;
    const rOt = Math.max(0, Number(r.overtimeMinutes) || 0);
    if (r.isMergedDt) {
      const explicitBase = Number(r.shiftWorkingMinutes) || 0;
      if (explicitBase > 0) {
        machineBases.set(machKey, { shiftKey, baseMins: explicitBase });
      } else {
        const sliceBase = Math.max(0, (Number(r.totalWorkingMinutes) || 0) - rOt);
        const prev = machineBases.get(machKey);
        machineBases.set(machKey, {
          shiftKey,
          baseMins: (prev?.baseMins || 0) + sliceBase,
        });
      }
    } else {
      const mins =
        Number(r.shiftWorkingMinutes) ||
        Math.max(0, (Number(r.totalWorkingMinutes) || 0) - rOt) ||
        getDefaultWorkingMinutes(r.shift || "");
      const prev = machineBases.get(machKey);
      if (!prev || mins > prev.baseMins) {
        machineBases.set(machKey, { shiftKey, baseMins: mins });
      }
    }
  }

  const seenShiftKeys = new Map<string, number>();
  for (const { shiftKey, baseMins } of machineBases.values()) {
    if (!seenShiftKeys.has(shiftKey) || baseMins > (seenShiftKeys.get(shiftKey) || 0)) {
      seenShiftKeys.set(shiftKey, baseMins);
    }
  }
  let total = 0;
  for (const m of seenShiftKeys.values()) total += m;
  return Number(total.toFixed(2));
}

export const ShiftSheetReadOnlyContent: React.FC<ShiftSheetReadOnlyContentProps> = ({
  rows,
  itemProdRows,
  groupByShift = false,
  onSelectMachine,
  emptyMessage,
  shiftWorkingMinutesOverride,
  shiftInchargeName,
  inchargeLookup,
  qcInspections = [],
}) => {
  const sortedRows = useMemo(() => sortSheetRows(rows), [rows]);
  const totalsMetrics = useMemo(() => calculateOeeMetrics(sortedRows), [sortedRows]);

  const distinctLinesCount = useMemo(() => {
    const set = new Set<string>();
    for (const r of sortedRows) {
      if (r.line) set.add(r.line);
    }
    return set.size;
  }, [sortedRows]);

  const uniqueMachinesCount = useMemo(() => {
    const set = new Set<string>();
    for (const r of sortedRows) {
      set.add(r.machineId || r.machineName || "unknown");
    }
    return set.size;
  }, [sortedRows]);

  const workingMinutes = useMemo(
    () => computeUniqueShiftMinutes(sortedRows, shiftWorkingMinutesOverride),
    [sortedRows, shiftWorkingMinutesOverride]
  );

  const totalPreQc = useMemo(
    () => itemProdRows.reduce((s, p) => s + (Number(p.totalProduction) || 0), 0),
    [itemProdRows]
  );

  const totalBdPct = useMemo(() => {
    if (totalsMetrics.plannedMinutes <= 0) return 0;
    return Number(
      ((totalsMetrics.downtimeMinutes / totalsMetrics.plannedMinutes) * 100).toFixed(1)
    );
  }, [totalsMetrics]);

  // Group into Shift A -> Shift B -> Shift C when groupByShift === true
  const shiftSections = useMemo(() => {
    if (!groupByShift) return [];
    const map = new Map<string, EnrichedAnalyticsRow[]>();
    for (const r of sortedRows) {
      const sh = r.shift || "Unknown Shift";
      const list = map.get(sh) || [];
      list.push(r);
      map.set(sh, list);
    }
    const orderedShifts = Array.from(map.keys()).sort(compareShiftsCanonically);
    return orderedShifts.map((shiftName) => {
      const sRows = sortSheetRows(map.get(shiftName) || []);
      const sMetrics = calculateOeeMetrics(sRows);
      const sBdPct =
        sMetrics.plannedMinutes > 0
          ? Number(((sMetrics.downtimeMinutes / sMetrics.plannedMinutes) * 100).toFixed(1))
          : 0;
      const sWorkingMins = computeUniqueShiftMinutes(sRows, getDefaultWorkingMinutes(shiftName));
      const sLines = Array.from(new Set(sRows.map((r) => r.line).filter(Boolean))).sort((a, b) =>
        a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" })
      );
      const shiftDate = sRows[0]?.date || "";
      const sInchargeSet = new Set<string>();
      for (const sr of sRows) {
        const direct = (sr.inchargeName || "").trim();
        const lookedUp =
          direct ||
          (inchargeLookup && shiftDate
            ? inchargeLookup.get(
                buildShiftLineInchargeKey(sr.date || shiftDate, sr.shift || shiftName, sr.line || "")
              ) || ""
            : "");
        if (lookedUp) sInchargeSet.add(lookedUp);
      }
      if (sInchargeSet.size === 0 && inchargeLookup && shiftDate && sLines.length > 0) {
        for (const ln of sLines) {
          const val = inchargeLookup.get(buildShiftLineInchargeKey(shiftDate, shiftName, ln));
          if (val) sInchargeSet.add(val);
        }
      }
      return {
        shift: shiftName,
        rows: sRows,
        metrics: sMetrics,
        bdPct: sBdPct,
        workingMinutes: sWorkingMins,
        lines: sLines,
        inchargeLabel: Array.from(sInchargeSet).join(", "),
      };
    });
  }, [groupByShift, sortedRows, inchargeLookup]);

  const resolvedOverallIncharge = useMemo(() => {
    const explicit = (shiftInchargeName || "").trim();
    if (explicit) return explicit;
    const set = new Set<string>();
    for (const r of sortedRows) {
      const clean = (r.inchargeName || "").trim();
      if (clean) set.add(clean);
    }
    return Array.from(set).join(", ");
  }, [shiftInchargeName, sortedRows]);

  const sortedProdRows = useMemo(() => {
    return [...itemProdRows].sort((a, b) => {
      if (groupByShift) {
        const sCmp = compareShiftsCanonically(a.shift || "", b.shift || "");
        if (sCmp !== 0) return sCmp;
      }
      const lCmp = (a.line || "").localeCompare(b.line || "", undefined, {
        numeric: true,
        sensitivity: "base",
      });
      if (lCmp !== 0) return lCmp;
      return (a.itemName || a.itemCode || "").localeCompare(b.itemName || b.itemCode || "");
    });
  }, [itemProdRows, groupByShift]);

  const distinctProdLinesCount = useMemo(() => {
    const set = new Set<string>();
    for (const p of sortedProdRows) {
      if (p.line) set.add(p.line.trim().toLowerCase());
    }
    return set.size;
  }, [sortedProdRows]);

  interface MergedGroupRenderContext {
    rowSpan: number;
    isFirst: boolean;
    combined: ReturnType<typeof extractCombinedSplitTotals>;
    groupTotalBd: number;
    groupBdPct: string;
    groupAccountedMins: number;
    groupPlannedMins: number;
    groupOeePct: number;
    groupMetrics: OeeMetrics;
  }

  const renderSectionRows = (rowsList: EnrichedAnalyticsRow[]) => {
    const elements: React.ReactNode[] = [];
    const showLineSeparators = distinctLinesCount > 1;
    let lastRenderedLineKey: string | null = null;

    let i = 0;
    while (i < rowsList.length) {
      const r = rowsList[i];
      const currentLineName = (r.line || "").trim() || "Unassigned Line";
      const currentLineKey = currentLineName.toLowerCase();

      if (showLineSeparators && currentLineKey !== lastRenderedLineKey) {
        lastRenderedLineKey = currentLineKey;
        const lineRows = rowsList.filter(
          (lr) => ((lr.line || "").trim() || "Unassigned Line").toLowerCase() === currentLineKey
        );
        const lineMetrics = calculateOeeMetrics(lineRows);
        const lineMachineSet = new Set<string>();
        let lineIncharge = "";
        for (const lr of lineRows) {
          lineMachineSet.add(lr.machineId || lr.machineName || "unknown");
          if (!lineIncharge) {
            const direct = (lr.inchargeName || "").trim();
            const lookedUp =
              direct ||
              (inchargeLookup && lr.date
                ? inchargeLookup.get(
                    buildShiftLineInchargeKey(lr.date, lr.shift || "", lr.line || "")
                  ) || ""
                : "");
            if (lookedUp) lineIncharge = lookedUp;
          }
        }

        elements.push(
          <tr
            key={`line_sep_${r.shift || "sh"}_${currentLineKey}_${i}`}
            className="bg-indigo-50/75 border-t-2 border-b border-indigo-200"
          >
            <td
              colSpan={22}
              className="px-3 py-1.5 border-l-4 border-l-indigo-600 font-sans"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-indigo-600 text-white text-[10px] font-extrabold uppercase tracking-wider shadow-2xs">
                    <Layers className="w-3 h-3" />
                    <span>{currentLineName}</span>
                  </span>
                  <span className="text-[11px] font-semibold text-slate-600">
                    {lineMachineSet.size} M/c · {lineRows.length}{" "}
                    {lineRows.length === 1 ? "run" : "runs"}
                  </span>
                  {lineIncharge && (
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white border border-indigo-200 text-[10px] font-semibold text-indigo-900">
                      <span className="text-slate-500">Incharge:</span>
                      <span>{lineIncharge}</span>
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2 text-[11px] font-mono text-slate-700">
                  <span>
                    Act:{" "}
                    <strong className="text-slate-900">
                      {lineMetrics.totalActual.toLocaleString()}
                    </strong>{" "}
                    <span className="text-slate-400">
                      / {lineMetrics.totalStd.toLocaleString()}
                    </span>
                  </span>
                  <span
                    className={`px-1.5 py-0.2 rounded text-[10px] font-extrabold border ${getOeeBadgeClass(
                      lineMetrics.oeePct
                    )}`}
                  >
                    OEE {lineMetrics.oeePct}%
                  </span>
                </div>
              </div>
            </td>
          </tr>
        );
      }

      const isTemp = Boolean(r.isTempMachine || r.machineId?.startsWith("temp_"));
      const gKey = `${r.date || ""}__${(r.shift || "").toLowerCase()}__${(r.line || "").toLowerCase()}__${r.machineId || r.machineName || ""}__${isTemp}`;
      let j = i + 1;
      while (j < rowsList.length) {
        const next = rowsList[j];
        const nextIsTemp = Boolean(next.isTempMachine || next.machineId?.startsWith("temp_"));
        const nextKey = `${next.date || ""}__${(next.shift || "").toLowerCase()}__${(next.line || "").toLowerCase()}__${next.machineId || next.machineName || ""}__${nextIsTemp}`;
        if (nextKey !== gKey) break;
        j++;
      }
      const group = rowsList.slice(i, j);
      const isMergedGroup = isMergedSplitGroup(group);

      if (isMergedGroup) {
        const combined = extractCombinedSplitTotals(group);
        const groupTotalBd = round2(
          combined.noDisc +
            combined.change +
            combined.toolFixing +
            combined.power +
            combined.operator +
            combined.machineBreakdown +
            combined.fixProgSettings +
            combined.rework +
            combined.miscellaneous
        );
        const groupWorkingMins = group.reduce(
          (sum, gr) => sum + (Number(gr.allocatedPlannedMinutes || gr.totalWorkingMinutes) || 0),
          0
        );
        const groupBdPct =
          groupWorkingMins > 0 ? ((groupTotalBd / groupWorkingMins) * 100).toFixed(1) : "0.0";
        const groupMetrics = calculateOeeMetrics(group);
        const groupAccountedMins = Math.round(
          group.reduce((sum, gr) => sum + (Number(gr.idealRunMinutes) || 0), 0) + groupTotalBd
        );
        const groupPlannedMins = Math.round(groupWorkingMins);

        group.forEach((gr, splitIdx) => {
          elements.push(
            renderMachineRow(gr, i + splitIdx, {
              rowSpan: group.length,
              isFirst: splitIdx === 0,
              combined,
              groupTotalBd,
              groupBdPct,
              groupAccountedMins,
              groupPlannedMins,
              groupOeePct: groupMetrics.oeePct,
              groupMetrics,
            })
          );
        });
      } else {
        group.forEach((gr, offset) => {
          elements.push(renderMachineRow(gr, i + offset));
        });
      }

      i = j;
    }
    return elements;
  };

  const renderMachineRow = (
    row: EnrichedAnalyticsRow,
    idx: number,
    mergedCtx?: MergedGroupRenderContext
  ) => {
    const bd = row.breakdown || {
      noDisc: 0,
      change: 0,
      toolFixing: 0,
      power: 0,
      operator: 0,
      machineBreakdown: 0,
      fixProgSettings: 0,
      rework: 0,
      miscellaneous: 0,
    };
    const totalBd = Number(row.totalBreakdownMinutes) || calculateTotalBreakdown(bd);
    const bdPct =
      row.allocatedPlannedMinutes > 0
        ? ((totalBd / row.allocatedPlannedMinutes) * 100).toFixed(1)
        : "0.0";
    const rowMetrics = calculateOeeMetrics([row]);
    const accountedMins = Math.round((row.idealRunMinutes || 0) + totalBd);
    const plannedMins = Math.round(row.allocatedPlannedMinutes || 0);
    const rowOt = Math.max(0, Number(row.overtimeMinutes) || 0);
    const displayOt = mergedCtx ? mergedCtx.combined.overtimeMinutes : rowOt;

    return (
      <tr
        key={row.id || `${row.shift}_${row.line}_${row.machineId}_${row.runNo || 1}_${idx}`}
        className={`hover:bg-slate-50 transition-colors ${
          mergedCtx?.isFirst && idx > 0 ? "border-t-2 border-slate-300" : ""
        } ${displayOt > 0 ? "bg-amber-50/35" : ""}`}
      >
        <td className="px-2 py-1.5 border-r border-slate-200 text-center font-mono text-slate-500">
          {row.srNo || idx + 1}
        </td>
        <td className="px-2.5 py-1.5 border-r border-slate-200 font-sans">
          <div className="flex items-center gap-1 flex-wrap">
            {row.machineId ? (
              <button
                type="button"
                onClick={() =>
                  onSelectMachine(
                    row.machineId,
                    row.machineName || row.machineId,
                    row.line || ""
                  )
                }
                className="font-bold text-blue-600 hover:text-blue-800 hover:underline inline-flex items-center gap-1 cursor-pointer text-left"
                title="Open Machine Analytics Drilldown"
              >
                <span>{row.machineName}</span>
                <ExternalLink className="w-2.5 h-2.5 opacity-60 shrink-0" />
              </button>
            ) : (
              <span className="font-bold text-slate-900">{row.machineName}</span>
            )}
            {distinctLinesCount > 1 && row.line && (
              <span className="px-1 rounded bg-slate-100 border border-slate-200 text-slate-600 text-[9px] font-semibold">
                {row.line}
              </span>
            )}
            {row.isTempMachine && (
              <span className="px-1 rounded bg-amber-100 text-amber-800 text-[9px] font-bold">
                TEMP
              </span>
            )}
            {row.isSplitRun && (
              <span className="px-1 rounded bg-purple-100 text-purple-800 text-[9px] font-bold">
                R{row.runNo || 1}
              </span>
            )}
            {mergedCtx?.isFirst && (
              <span
                className="px-1 rounded bg-sky-100 text-sky-800 border border-sky-200 text-[9px] font-bold"
                title="Shift downtime merged across split runs"
              >
                Merged DT
              </span>
            )}
            {displayOt > 0 && (!mergedCtx || mergedCtx.isFirst) && (
              <span className="px-1 rounded bg-amber-100 text-amber-900 border border-amber-300 text-[9px] font-mono font-bold">
                +{displayOt}m OT
              </span>
            )}
          </div>
        </td>
        <td className="px-2 py-1.5 border-r border-slate-200 text-slate-700">
          {(row.operatorName || "").trim() || <span className="text-slate-400">—</span>}
        </td>
        <td className="px-2 py-1.5 border-r border-slate-200 font-semibold text-slate-800">
          {row.itemName || row.itemId || <span className="text-slate-400 font-normal">—</span>}
        </td>
        <td className="px-2 py-1.5 border-r border-slate-200 text-slate-600">
          {row.operation || <span className="text-slate-400">—</span>}
        </td>
        <td className="px-2 py-1.5 border-r border-slate-200 text-right font-mono tabular-nums text-slate-600">
          {Number(row.cycleTime) > 0 ? row.cycleTime : "—"}
        </td>
        {(!mergedCtx || mergedCtx.isFirst) && (
          <td
            rowSpan={mergedCtx ? mergedCtx.rowSpan : undefined}
            className={`px-2 py-1.5 border-r border-slate-200 text-right font-mono tabular-nums ${
              mergedCtx ? "bg-sky-50/40 border-l border-slate-200 align-middle" : ""
            } ${
              displayOt > 0 ? "bg-amber-100/70 text-amber-900 font-bold" : "text-slate-400"
            }`}
          >
            {displayOt > 0 ? `+${displayOt}m` : "0"}
          </td>
        )}
        <td className="px-2 py-1.5 border-r border-slate-200 text-right font-mono tabular-nums text-slate-700">
          {(Number(row.stdOutput) || 0).toLocaleString()}
        </td>
        <td className="px-2 py-1.5 border-r border-slate-200 text-right font-mono tabular-nums font-bold text-slate-900 bg-sky-50/50">
          {(Number(row.actualOutput) || 0).toLocaleString()}
        </td>
        {(!mergedCtx || mergedCtx.isFirst) &&
          BD_KEYS.map((bdKey) => {
            const num = mergedCtx
              ? Number(mergedCtx.combined[bdKey]) || 0
              : Number(bd?.[bdKey]) || 0;
            return (
              <td
                key={bdKey}
                rowSpan={mergedCtx ? mergedCtx.rowSpan : undefined}
                className={`px-1.5 py-1.5 border-r border-slate-200 text-right font-mono tabular-nums ${
                  mergedCtx ? "bg-sky-50/40 border-l border-slate-200 align-middle" : ""
                } ${
                  num > 0 ? DOWNTIME_PALETTE[bdKey].readonlyCellClass : "text-slate-300"
                }`}
              >
                {num > 0 ? num : "0"}
              </td>
            );
          })}
        {(!mergedCtx || mergedCtx.isFirst) && (
          <td
            rowSpan={mergedCtx ? mergedCtx.rowSpan : undefined}
            className={`px-2 py-1.5 border-r border-slate-200 text-right font-mono tabular-nums font-bold ${
              mergedCtx ? "bg-sky-50/40 border-l border-slate-200 align-middle" : ""
            } ${
              (mergedCtx ? mergedCtx.groupTotalBd : totalBd) > 0
                ? TOTAL_DOWNTIME_THEME.cellClass
                : "text-slate-400"
            }`}
          >
            {mergedCtx ? mergedCtx.groupTotalBd : totalBd}m
          </td>
        )}
        {(!mergedCtx || mergedCtx.isFirst) && (
          <td
            rowSpan={mergedCtx ? mergedCtx.rowSpan : undefined}
            className={`px-2 py-1.5 border-r border-slate-200 text-right font-mono tabular-nums text-slate-600 ${
              mergedCtx ? "bg-sky-50/40 border-l border-slate-200 align-middle" : ""
            }`}
          >
            {mergedCtx ? mergedCtx.groupBdPct : bdPct}%
          </td>
        )}
        {(!mergedCtx || mergedCtx.isFirst) && (
          <td
            rowSpan={mergedCtx ? mergedCtx.rowSpan : undefined}
            className={`px-2 py-1.5 border-r border-slate-200 text-right font-mono tabular-nums whitespace-nowrap ${
              mergedCtx ? "bg-sky-50/40 border-l border-slate-200 align-middle" : ""
            }`}
          >
            <div className="flex items-center justify-end gap-1.5">
              <span className="text-[10px] text-slate-500">
                {mergedCtx ? mergedCtx.groupAccountedMins : accountedMins}/
                {mergedCtx ? mergedCtx.groupPlannedMins : plannedMins}m
              </span>
              <span
                className={`px-1.5 py-0.2 rounded text-[10px] font-extrabold border ${getOeeBadgeClass(
                  mergedCtx ? mergedCtx.groupOeePct : rowMetrics.oeePct
                )}`}
                title={(() => {
                  const m = mergedCtx ? mergedCtx.groupMetrics : rowMetrics;
                  const pStr = m.productivityPctDisplay !== null ? `${m.productivityPctDisplay}%` : "–";
                  return `OEE = Availability (${m.availabilityPct}%) × Productivity (${pStr}) × Quality (${m.qualityPct}%) = ${m.oeePct}%`;
                })()}
              >
                {mergedCtx ? mergedCtx.groupOeePct : rowMetrics.oeePct}%
              </span>
            </div>
          </td>
        )}
        <td
          className="px-2 py-1.5 text-slate-600 max-w-48 truncate"
          title={row.remarks || ""}
        >
          {(row.remarks || "").trim() || <span className="text-slate-300">—</span>}
        </td>
      </tr>
    );
  };

  const renderTotalsRow = (
    label: string,
    metrics: OeeMetrics,
    bdPct: number,
    variant: "subtotal" | "footer",
    key?: string
  ) => {
    const isFooter = variant === "footer";
    return (
      <tr
        key={key}
        className={
          isFooter
            ? "bg-slate-100 border-t-2 border-slate-300 font-bold text-slate-900"
            : "bg-slate-100/80 border-t border-b-2 border-slate-300 font-bold text-slate-800"
        }
      >
        <td
          colSpan={6}
          className="px-2.5 py-2 border-r border-slate-300 uppercase text-[10px] tracking-wider"
        >
          {label}
        </td>
        <td className="px-2 py-2 border-r border-slate-300 text-right font-mono tabular-nums text-amber-800">
          {metrics.totalOvertimeMinutes > 0 ? `+${metrics.totalOvertimeMinutes}m` : "0"}
        </td>
        <td className="px-2 py-2 border-r border-slate-300 text-right font-mono tabular-nums">
          {metrics.totalStd.toLocaleString()}
        </td>
        <td className="px-2 py-2 border-r border-slate-300 text-right font-mono tabular-nums bg-sky-100/70 text-slate-900">
          {metrics.totalActual.toLocaleString()}
        </td>
        {BD_KEYS.map((bdKey) => {
          const val = metrics.breakdownTotals[bdKey];
          return (
            <td
              key={bdKey}
              className={`px-1.5 py-2 border-r border-slate-300 text-right font-mono tabular-nums ${
                val > 0 ? DOWNTIME_PALETTE[bdKey].readonlyCellClass : "text-slate-400"
              }`}
            >
              {val}
            </td>
          );
        })}
        <td
          className={`px-2 py-2 border-r border-slate-300 text-right font-mono tabular-nums ${TOTAL_DOWNTIME_THEME.subtotalCellClass}`}
        >
          {metrics.downtimeMinutes}m
        </td>
        <td className="px-2 py-2 border-r border-slate-300 text-right font-mono tabular-nums">
          {bdPct}%
        </td>
        <td className="px-2 py-2 border-r border-slate-300 text-right font-mono tabular-nums">
          <span
            className={`px-1.5 py-0.5 rounded text-[11px] font-black border ${getOeeBadgeClass(
              metrics.oeePct
            )}`}
            title={`OEE = Availability (${metrics.availabilityPct}%) × Productivity (${metrics.productivityPctDisplay !== null ? `${metrics.productivityPctDisplay}%` : "–"}) × Quality (${metrics.qualityPct}%)`}
          >
            {metrics.oeePct}%
          </span>
        </td>
        <td className="px-2 py-2 text-[10px] text-slate-600 font-normal">
          Plan: {metrics.planAchievementPct}% ·{" "}
          <span className={`font-semibold ${OEE_METRIC_COLORS.availability.textClass}`}>
            A: {metrics.availabilityPct}%
          </span>{" "}
          ·{" "}
          <span
            className={`font-semibold ${
              metrics.productivityPctDisplay !== null
                ? OEE_METRIC_COLORS.productivity.textClass
                : "text-slate-400"
            }`}
          >
            P: {metrics.productivityPctDisplay !== null ? `${metrics.productivityPctDisplay}%` : "–"}
          </span>{" "}
          ·{" "}
          <span className={`font-semibold ${OEE_METRIC_COLORS.quality.textClass}`}>
            Q: {metrics.qualityPct}%
          </span>
        </td>
      </tr>
    );
  };

  return (
    <div className="space-y-3">
      {/* Shift / Line Incharge Read-Only Metadata Strip */}
      <div className="bg-white border border-slate-200 rounded-md px-3 py-2 shadow-2xs flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2">
          <UserCheck className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
          <span className="font-bold text-slate-700">Incharge:</span>
          {resolvedOverallIncharge ? (
            <span className="px-2 py-0.5 rounded bg-indigo-50 text-indigo-800 border border-indigo-200 font-bold">
              {resolvedOverallIncharge}
            </span>
          ) : (
            <span className="text-slate-400 italic font-medium">Not assigned</span>
          )}
        </div>
        {groupByShift && shiftSections.length > 0 && (
          <span className="text-[11px] text-slate-500">
            Per-shift incharge details shown on each shift divider below
          </span>
        )}
      </div>

      {/* Compact KPI Strip Above Table */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
        <div className="bg-white border border-slate-200 rounded-md px-3 py-2 shadow-2xs">
          <div className="flex items-center justify-between gap-1">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
              Working Mins
            </span>
            {totalsMetrics.totalOvertimeMinutes > 0 && (
              <span className="px-1 rounded bg-amber-100 text-amber-900 border border-amber-300 text-[9px] font-mono font-bold">
                +{totalsMetrics.totalOvertimeMinutes}m OT
              </span>
            )}
          </div>
          <span className="text-sm font-mono font-extrabold text-slate-900">
            {workingMinutes > 0 ? `${workingMinutes.toLocaleString()}m` : "—"}
          </span>
        </div>

        <div className="bg-white border border-slate-200 rounded-md px-3 py-2 shadow-2xs">
          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block">
            Machines / Runs
          </span>
          <span className="text-sm font-mono font-extrabold text-slate-900">
            {uniqueMachinesCount} M/c{" "}
            <span className="text-xs font-normal text-slate-500">
              · {sortedRows.length} Runs
            </span>
          </span>
        </div>

        <div className="bg-emerald-50/70 border border-emerald-200 rounded-md px-3 py-2 shadow-2xs">
          <div className="flex items-center justify-between gap-1">
            <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-700">
              Total Prod (Pre-QC)
            </span>
            <span className="text-[9px] font-bold bg-emerald-100 text-emerald-800 px-1 rounded">
              100% QC
            </span>
          </div>
          <span className="text-sm font-mono font-black text-emerald-900">
            {totalPreQc.toLocaleString()} pcs
          </span>
        </div>

        <div className="bg-white border border-slate-200 rounded-md px-3 py-2 shadow-2xs">
          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block">
            Machine Ops (Act / Std)
          </span>
          <span className="text-sm font-mono font-extrabold text-slate-900">
            {totalsMetrics.totalActual.toLocaleString()}{" "}
            <span className="text-xs font-normal text-slate-400">
              / {totalsMetrics.totalStd.toLocaleString()}
            </span>
          </span>
        </div>

        <div className={`border rounded-md px-3 py-2 shadow-2xs ${TOTAL_DOWNTIME_THEME.kpiBgClass}`}>
          <span className={`text-[10px] font-bold uppercase tracking-wider block ${TOTAL_DOWNTIME_THEME.textClass}`}>
            Total BD (m)
          </span>
          <span className={`text-sm font-mono font-extrabold ${TOTAL_DOWNTIME_THEME.textClass}`}>
            {totalsMetrics.downtimeMinutes}m{" "}
            <span className="text-xs font-normal text-slate-600">({totalBdPct}%)</span>
          </span>
        </div>

        <div className="bg-white border border-slate-200 rounded-md px-3 py-2 shadow-2xs">
            <span
              className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block"
              title="OEE = Availability × Productivity × Quality (Post-QC; 100% if Pending QC)"
            >
              Machine OEE %
            </span>
            <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
              <span
                className={`px-2 py-0.5 rounded text-xs font-black border ${getOeeBadgeClass(
                  totalsMetrics.oeePct
                )}`}
                title="OEE = Availability × Productivity × Quality (Post-QC; 100% if Pending QC)"
              >
                {totalsMetrics.oeePct}%
              </span>
              <span
                className="text-[10px] font-mono inline-flex items-center gap-1 flex-wrap"
                title={`Availability = (Total Time − Power − Break Down) / Total Time | Productivity = (Actual × CT) / Available Time | Quality = Good (${totalsMetrics.goodOutput}) / Actual (${totalsMetrics.totalActual})`}
              >
              <span className={`px-1 py-0.2 rounded border font-bold ${OEE_METRIC_COLORS.availability.badgeClass}`}>
                A:{totalsMetrics.availabilityPct}%
              </span>
              <span
                className={`px-1 py-0.2 rounded border font-bold ${
                  totalsMetrics.productivityPctDisplay !== null
                    ? OEE_METRIC_COLORS.productivity.badgeClass
                    : "bg-slate-100 text-slate-400 border-slate-200"
                }`}
              >
                P:{totalsMetrics.productivityPctDisplay !== null ? `${totalsMetrics.productivityPctDisplay}%` : "–"}
              </span>
              <span className={`px-1 py-0.2 rounded border font-bold ${OEE_METRIC_COLORS.quality.badgeClass}`}>
                Q:{totalsMetrics.qualityPct}%
              </span>
            </span>
          </div>
        </div>
      </div>

      {/* Main Shift Table (Desktop unchanged) + Mobile Stacked Cards (< md) */}
      <div className="bg-white rounded-lg border border-slate-300 shadow-2xs overflow-hidden">
        <div className="md:hidden divide-y divide-slate-200">
          {sortedRows.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500 italic">
              {emptyMessage || "No machine log rows recorded for this selection."}
            </div>
          ) : (
            sortedRows.map((row, idx) => {
              const bd = row.breakdown || {
                noDisc: 0,
                change: 0,
                toolFixing: 0,
                power: 0,
                operator: 0,
                machineBreakdown: 0,
                fixProgSettings: 0,
                rework: 0,
                miscellaneous: 0,
              };
              const totalBd =
                Number(row.totalBreakdownMinutes) || calculateTotalBreakdown(bd);
              const rowMetrics = calculateOeeMetrics([row]);
              const rowOt = Math.max(0, Number(row.overtimeMinutes) || 0);
              const nonZeroDt = BD_KEYS.filter(
                (k) => (Number(bd[k]) || 0) > 0
              );

              const prevRow = idx > 0 ? sortedRows[idx - 1] : null;
              const shiftChanged =
                groupByShift &&
                (!prevRow ||
                  (prevRow.shift || "").trim().toLowerCase() !==
                    (row.shift || "").trim().toLowerCase());
              const lineChanged =
                distinctLinesCount > 1 &&
                (!prevRow ||
                  shiftChanged ||
                  (prevRow.line || "").trim().toLowerCase() !==
                    (row.line || "").trim().toLowerCase());

              return (
                <React.Fragment
                  key={`mob_sr_${row.id || `${row.shift}_${row.line}_${row.machineId}_${idx}`}`}
                >
                  {shiftChanged && (
                    <div className="px-3 py-1.5 bg-sky-50 border-y border-slate-300 flex items-center gap-1.5 text-xs font-extrabold text-slate-900">
                      <Clock className="w-3.5 h-3.5 text-blue-700" />
                      <span>{row.shift}</span>
                    </div>
                  )}
                  {lineChanged && (
                    <div className="px-3 py-1.5 bg-indigo-50/80 border-l-4 border-l-indigo-600 border-y border-indigo-200 flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-indigo-600 text-white text-[10px] font-extrabold uppercase tracking-wider">
                        <Layers className="w-3 h-3" />
                        <span>{(row.line || "").trim() || "Unassigned Line"}</span>
                      </span>
                    </div>
                  )}
                  <div className={`p-3 space-y-2 ${rowOt > 0 ? "bg-amber-50/35" : ""}`}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {row.machineId ? (
                          <button
                            type="button"
                            onClick={() =>
                              onSelectMachine(
                                row.machineId,
                                row.machineName || row.machineId,
                                row.line || ""
                              )
                            }
                            className="text-sm font-extrabold text-blue-600 inline-flex items-center gap-1 text-left cursor-pointer"
                          >
                            <span>{row.machineName}</span>
                            <ExternalLink className="w-3 h-3 opacity-70" />
                          </button>
                        ) : (
                          <span className="text-sm font-extrabold text-slate-900">
                            {row.machineName}
                          </span>
                        )}
                        {row.line && (
                          <span className="px-1.5 py-0.2 rounded bg-slate-100 border border-slate-200 text-[10px] font-semibold text-slate-700">
                            {row.line}
                          </span>
                        )}
                        {row.isSplitRun && (
                          <span className="px-1.5 py-0.2 rounded bg-purple-100 text-purple-800 text-[10px] font-bold">
                            R{row.runNo || 1}
                          </span>
                        )}
                        {rowOt > 0 && (
                          <span className="px-1.5 py-0.2 rounded bg-amber-100 text-amber-900 text-[10px] font-mono font-bold">
                            +{rowOt}m OT
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-600 mt-0.5">
                        <strong className="text-slate-800">
                          {row.itemName || row.itemId || "—"}
                        </strong>{" "}
                        · {row.operation || "—"}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {row.shift} · Op: {(row.operatorName || "").trim() || "—"}
                      </div>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded text-xs font-black border shrink-0 ${getOeeBadgeClass(
                        rowMetrics.oeePct
                      )}`}
                    >
                      {rowMetrics.oeePct}%
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-1.5 text-center font-mono text-[11px]">
                    <div className="p-1.5 rounded bg-sky-50 border border-sky-200">
                      <div className="text-[9px] font-sans text-sky-700 uppercase">Actual</div>
                      <div className="font-extrabold text-slate-900">
                        {(Number(row.actualOutput) || 0).toLocaleString()}
                      </div>
                    </div>
                    <div className="p-1.5 rounded bg-slate-50 border border-slate-200">
                      <div className="text-[9px] font-sans text-slate-500 uppercase">Target</div>
                      <div className="font-bold text-slate-700">
                        {(Number(row.stdOutput) || 0).toLocaleString()}
                      </div>
                    </div>
                    <div className="p-1.5 rounded bg-rose-50 border border-rose-200">
                      <div className="text-[9px] font-sans text-rose-700 uppercase">Total BD</div>
                      <div className={`font-bold ${TOTAL_DOWNTIME_THEME.textClass}`}>
                        {totalBd}m
                      </div>
                    </div>
                  </div>

                  {nonZeroDt.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {nonZeroDt.map((k) => (
                        <span
                          key={k}
                          className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${DOWNTIME_PALETTE[k].chipClass}`}
                        >
                          {DOWNTIME_PALETTE[k].shortLabel}: {Number(bd[k])}m
                        </span>
                      ))}
                    </div>
                  )}

                  {(row.remarks || "").trim() && (
                    <div className="text-[11px] text-slate-500 italic">
                      Note: {row.remarks}
                    </div>
                  )}
                  </div>
                </React.Fragment>
              );
            })
          )}
        </div>

        <div className="hidden md:block overflow-x-auto overflow-y-auto max-h-[65vh] min-h-[260px]">
          <table className="w-full text-[11px] text-left border-collapse">
            <thead className="sticky top-0 z-20 shadow-xs">
              <tr className="bg-slate-900 text-slate-100 border-b border-slate-800 text-[10px] uppercase tracking-wider font-semibold">
                <th rowSpan={2} className="px-2 py-2 border-r border-slate-800 text-center w-10">
                  Sr #
                </th>
                <th rowSpan={2} className="px-2.5 py-2 border-r border-slate-800 min-w-32">
                  Machine
                </th>
                <th rowSpan={2} className="px-2 py-2 border-r border-slate-800 min-w-28">
                  Operator
                </th>
                <th rowSpan={2} className="px-2 py-2 border-r border-slate-800 min-w-32">
                  Item
                </th>
                <th rowSpan={2} className="px-2 py-2 border-r border-slate-800 min-w-28">
                  Operation
                </th>
                <th rowSpan={2} className="px-2 py-2 border-r border-slate-800 text-right">
                  CT
                </th>
                <th
                  rowSpan={2}
                  className="px-2 py-2 border-r border-slate-800 text-right bg-amber-950/60 text-amber-200"
                  title="Machine overtime minutes added to base shift time"
                >
                  OT (m)
                </th>
                <th rowSpan={2} className="px-2 py-2 border-r border-slate-800 text-right">
                  Std
                </th>
                <th
                  rowSpan={2}
                  className="px-2 py-2 border-r border-slate-800 text-right bg-slate-800"
                >
                  Actual
                </th>
                <th
                  colSpan={9}
                  className={`px-2 py-1 border-r border-slate-800 text-center bg-slate-800 font-bold ${TOTAL_DOWNTIME_THEME.textDarkClass}`}
                >
                  Breakdown (Minutes)
                </th>
                <th
                  rowSpan={2}
                  className={`px-2 py-2 border-r border-slate-800 text-right bg-slate-800 ${TOTAL_DOWNTIME_THEME.textDarkClass}`}
                >
                  Total BD (m)
                </th>
                <th rowSpan={2} className="px-2 py-2 border-r border-slate-800 text-right">
                  BD %
                </th>
                <th rowSpan={2} className="px-2 py-2 border-r border-slate-800 text-right">
                  Balance / OEE %
                </th>
                <th rowSpan={2} className="px-2 py-2 min-w-32">
                  Remarks
                </th>
              </tr>
              <tr className="bg-slate-800 text-slate-300 border-b border-slate-700 text-[9px] font-bold text-center">
                {BD_KEYS.map((bdKey, idx) => (
                  <th
                    key={bdKey}
                    className={`px-1.5 py-1 border-r ${
                      idx === BD_KEYS.length - 1 ? "border-slate-800" : "border-slate-700"
                    } ${DOWNTIME_PALETTE[bdKey].darkHeaderTextClass}`}
                  >
                    <span className="inline-flex items-center gap-1">
                      <span className={`w-1.5 h-1.5 rounded-full ${DOWNTIME_PALETTE[bdKey].dotBgClass}`} />
                      {DOWNTIME_PALETTE[bdKey].shortLabel}
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {sortedRows.length === 0 ? (
                <tr>
                  <td colSpan={22} className="px-4 py-8 text-center text-slate-500 italic">
                    {emptyMessage || "No machine log rows recorded for this selection."}
                  </td>
                </tr>
              ) : groupByShift ? (
                shiftSections.map((sec) => (
                  <React.Fragment key={sec.shift}>
                    <tr className="bg-sky-50/90 border-t-2 border-slate-300">
                      <td colSpan={22} className="px-3 py-2 font-sans">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <Clock className="w-3.5 h-3.5 text-blue-700" />
                            <span className="font-extrabold text-slate-900 text-xs">
                              {sec.shift}
                            </span>
                            <span className="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-[10px] font-mono font-bold text-slate-700">
                              {sec.workingMinutes}m Shift
                            </span>
                            {sec.lines.length > 0 && (
                              <span className="text-[10px] font-semibold text-slate-500">
                                ({sec.lines.join(", ")})
                              </span>
                            )}
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-slate-200 text-[10px] font-semibold">
                              <span className="text-slate-500">Incharge:</span>
                              {sec.inchargeLabel ? (
                                <span className="font-bold text-indigo-800">{sec.inchargeLabel}</span>
                              ) : (
                                <span className="text-slate-400 italic">Not assigned</span>
                              )}
                            </span>
                          </div>
                          <span className="text-[11px] font-mono text-slate-600">
                            {sec.rows.length} machine runs · OEE {sec.metrics.oeePct}%
                          </span>
                        </div>
                      </td>
                    </tr>
                    {renderSectionRows(sec.rows)}
                    {renderTotalsRow(
                      `${sec.shift} Subtotal (${sec.rows.length} rows)`,
                      sec.metrics,
                      sec.bdPct,
                      "subtotal",
                      `${sec.shift}__subtotal`
                    )}
                  </React.Fragment>
                ))
              ) : (
                renderSectionRows(sortedRows)
              )}
            </tbody>
            {sortedRows.length > 0 && (
              <tfoot className="sticky bottom-0 z-10 shadow-[0_-2px_6px_rgba(0,0,0,0.12)]">
                {renderTotalsRow(
                  groupByShift
                    ? `Day Total (${sortedRows.length} rows)`
                    : `Shift Totals (${sortedRows.length} rows)`,
                  totalsMetrics,
                  totalBdPct,
                  "footer"
                )}
              </tfoot>
            )}
          </table>
        </div>
      </div>

      {/* Shift Finished Production (Pre-QC) Section */}
      <div className="bg-white rounded-lg border border-slate-200 shadow-2xs overflow-hidden">
        <div className="bg-slate-900 text-white px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Package className="w-4 h-4 text-emerald-400" />
            <span className="text-xs font-bold">Shift Finished Production (Pre-QC)</span>
            <span className="text-[10px] font-bold uppercase tracking-wider bg-emerald-900/80 text-emerald-300 border border-emerald-500/40 px-2 py-0.5 rounded">
              Pre-QC · 100% QC Assumed
            </span>
          </div>
          <span className="text-xs font-mono font-bold text-emerald-300">
            Total: {totalPreQc.toLocaleString()} pcs
          </span>
        </div>

        {sortedProdRows.length === 0 ? (
          <div className="p-4 text-center text-xs text-slate-500 italic">
            No Pre-QC shift production logged for this selection.
          </div>
        ) : (
          <>
            <div className="md:hidden divide-y divide-slate-200">
              {sortedProdRows.map((p, idx) => {
                const pKey = (
                  p.itemKey || buildCanonicalItemKey(p.itemCode, p.itemName)
                )
                  .trim()
                  .toLowerCase();
                const matchedInsps = qcInspections.filter((insp) => {
                  if (p.date && insp.logDate !== p.date) return false;
                  if (
                    p.line &&
                    (insp.line || "").trim().toLowerCase() !==
                      p.line.trim().toLowerCase()
                  ) {
                    return false;
                  }
                  if (
                    p.shift &&
                    (insp.shift || "").trim().toLowerCase().slice(0, 7) !==
                      p.shift.trim().toLowerCase().slice(0, 7)
                  ) {
                    return false;
                  }
                  const iKey = (
                    insp.itemKey ||
                    buildCanonicalItemKey(insp.itemCode, insp.itemName)
                  )
                    .trim()
                    .toLowerCase();
                  return (
                    iKey === pKey || (Boolean(p.id) && insp.batchId === p.id)
                  );
                });
                const qc = resolveProductQcMetrics(
                  Number(p.totalProduction) || 0,
                  true,
                  matchedInsps
                );
                return (
                  <div
                    key={`mob_prod_${p.id || `${p.shift}_${p.line}_${p.itemKey}_${idx}`}`}
                    className="p-3 space-y-1.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-slate-900">
                          {p.itemName || p.itemCode || p.itemKey}
                        </div>
                        <div className="text-[10px] text-slate-500">
                          {p.shift} {p.line ? `· ${p.line}` : ""}
                        </div>
                      </div>
                      <div className="text-right font-mono text-xs shrink-0">
                        <div className="font-extrabold text-emerald-800">
                          {qc.preQcProduction.toLocaleString()} pcs
                        </div>
                        <div className="text-[10px] text-teal-700 font-semibold">
                          QC Pass: {qc.qcPassed.toLocaleString()}{" "}
                          {!qc.isQcAssumed ? `(${qc.qcPassPct}%)` : ""}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-100 text-slate-700 uppercase text-[10px] font-bold border-b border-slate-200">
                <tr>
                  <th className="px-3 py-2">Item</th>
                  {groupByShift && <th className="px-3 py-2">Shift</th>}
                  <th className="px-3 py-2 text-right">Total Production (Pre-QC)</th>
                  <th className="px-3 py-2 text-right">QC Passed</th>
                  <th className="px-3 py-2">Remarks</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {sortedProdRows.map((p, idx) => {
                  const pKey = (p.itemKey || buildCanonicalItemKey(p.itemCode, p.itemName)).trim().toLowerCase();
                  const matchedInsps = qcInspections.filter((insp) => {
                    if (p.date && insp.logDate !== p.date) return false;
                    if (p.line && (insp.line || "").trim().toLowerCase() !== p.line.trim().toLowerCase()) return false;
                    if (p.shift && (insp.shift || "").trim().toLowerCase().slice(0, 7) !== p.shift.trim().toLowerCase().slice(0, 7)) return false;
                    const iKey = (insp.itemKey || buildCanonicalItemKey(insp.itemCode, insp.itemName)).trim().toLowerCase();
                    return iKey === pKey || (Boolean(p.id) && insp.batchId === p.id);
                  });
                  const qc = resolveProductQcMetrics(Number(p.totalProduction) || 0, true, matchedInsps);
                  const prevProd = idx > 0 ? sortedProdRows[idx - 1] : null;
                  const prodShiftChanged =
                    groupByShift &&
                    (!prevProd ||
                      (prevProd.shift || "").trim().toLowerCase() !==
                        (p.shift || "").trim().toLowerCase());
                  const prodLineChanged =
                    distinctProdLinesCount > 1 &&
                    (!prevProd ||
                      prodShiftChanged ||
                      (prevProd.line || "").trim().toLowerCase() !==
                        (p.line || "").trim().toLowerCase());
                  return (
                    <React.Fragment key={p.id || `${p.shift}_${p.line}_${p.itemKey}_${idx}`}>
                      {prodLineChanged && (
                        <tr className="bg-indigo-50/70 border-t border-b border-indigo-200">
                          <td
                            colSpan={groupByShift ? 5 : 4}
                            className="px-3 py-1 border-l-4 border-l-indigo-600 font-sans"
                          >
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-indigo-600 text-white text-[10px] font-extrabold uppercase tracking-wider">
                              <Layers className="w-3 h-3" />
                              <span>{(p.line || "").trim() || "Unassigned Line"}</span>
                            </span>
                          </td>
                        </tr>
                      )}
                      <tr className="hover:bg-slate-50">
                      <td className="px-3 py-2 font-sans">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {p.itemCode && (
                            <span className="font-mono font-bold text-slate-600 bg-slate-100 border border-slate-200 px-1.5 py-0.5 rounded text-[10px]">
                              {p.itemCode}
                            </span>
                          )}
                          <span className="font-bold text-slate-900">
                            {p.itemName || p.itemCode || p.itemKey}
                          </span>
                          {p.line && (
                            <span className="text-[10px] text-slate-500 bg-slate-100 px-1.5 py-0.2 rounded">
                              {p.line}
                            </span>
                          )}
                        </div>
                      </td>
                      {groupByShift && (
                        <td className="px-3 py-2 font-sans text-slate-700 whitespace-nowrap">
                          {p.shift}
                        </td>
                      )}
                      <td className="px-3 py-2 text-right font-mono tabular-nums font-extrabold text-emerald-800 bg-emerald-50/40">
                        {qc.preQcProduction.toLocaleString()} pcs
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums font-bold text-emerald-700">
                        {qc.qcPassed.toLocaleString()} pcs
                        {!qc.isQcAssumed && (
                          <span className="ml-1 text-[10px] font-semibold text-teal-700">
                            ({qc.qcPassPct}%)
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-slate-600">
                        {(p.remarks || "").trim() || <span className="text-slate-300">—</span>}
                      </td>
                      </tr>
                    </React.Fragment>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="bg-slate-100 border-t-2 border-slate-300 font-bold text-slate-900">
                  <td colSpan={groupByShift ? 2 : 1} className="px-3 py-2 uppercase text-[10px] tracking-wider">
                    Pre-QC Totals ({sortedProdRows.length} entries)
                  </td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums text-emerald-900 bg-emerald-100/60">
                    {totalPreQc.toLocaleString()} pcs
                  </td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums text-emerald-800">
                    {sortedProdRows
                      .reduce((sum, p) => {
                        const pKey = (p.itemKey || buildCanonicalItemKey(p.itemCode, p.itemName)).trim().toLowerCase();
                        const matchedInsps = qcInspections.filter((insp) => {
                          if (p.date && insp.logDate !== p.date) return false;
                          if (p.line && (insp.line || "").trim().toLowerCase() !== p.line.trim().toLowerCase()) return false;
                          if (p.shift && (insp.shift || "").trim().toLowerCase().slice(0, 7) !== p.shift.trim().toLowerCase().slice(0, 7)) return false;
                          const iKey = (insp.itemKey || buildCanonicalItemKey(insp.itemCode, insp.itemName)).trim().toLowerCase();
                          return iKey === pKey || (Boolean(p.id) && insp.batchId === p.id);
                        });
                        return sum + resolveProductQcMetrics(Number(p.totalProduction) || 0, true, matchedInsps).qcPassed;
                      }, 0)
                      .toLocaleString()}{" "}
                    pcs
                  </td>
                  <td className="px-3 py-2" />
                </tr>
              </tfoot>
            </table>
          </div>
          </>
        )}
      </div>
    </div>
  );
};
