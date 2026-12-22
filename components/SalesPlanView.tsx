"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  IndianRupee,
  Package,
  Printer,
  Search,
  Wrench,
} from "lucide-react";
import { SalesCategory, SalesPlanSummaryRow } from "@/types";
import { ROUTES } from "@/lib/routes";
import { formatDisplayDateRange } from "@/lib/dateFormat";
import { getSalesPlanSummary, updateItemRates } from "@/actions/salesPlanActions";
import { useFeedback } from "@/context/FeedbackContext";
import { Spinner } from "@/components/LoadingIndicators";

export interface SalesPlanViewProps {
  initialRows: SalesPlanSummaryRow[];
  initialStartDate: string;
  initialEndDate: string;
  initialSchemaError?: string | null;
}

interface RowDraft {
  machiningRate: string;
  sellingRate: string;
  salesCategory: SalesCategory | "";
  salesRemarks: string;
}

interface ComputedSalesPlanRow extends SalesPlanSummaryRow {
  effectiveMach: number;
  effectiveSell: number;
  effectiveCategory: SalesCategory | null;
  effectiveRemarks: string;
  isDirty: boolean;
}

interface GroupTotals {
  qty: number;
  revenue: number;
  saleValue: number;
}

const IS_READ_ONLY = process.env.NEXT_PUBLIC_READ_ONLY === "true";

function formatInr(amount: number): string {
  return `₹${(Number(amount) || 0).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function roundMoney(val: number): number {
  if (!Number.isFinite(val) || val < 0) return 0;
  return Number(val.toFixed(2));
}

function getMonthBounds(monthKey: string): { start: string; end: string } {
  const [yStr, mStr] = monthKey.split("-");
  const y = Number(yStr) || new Date().getFullYear();
  const m = Number(mStr) || 1;
  const lastDay = new Date(y, m, 0).getDate();
  const mm = String(m).padStart(2, "0");
  const dd = String(lastDay).padStart(2, "0");
  return {
    start: `${y}-${mm}-01`,
    end: `${y}-${mm}-${dd}`,
  };
}

function shiftMonthKey(monthKey: string, delta: number): string {
  const [yStr, mStr] = monthKey.split("-");
  const d = new Date(Number(yStr), (Number(mStr) || 1) - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function formatMonthTitle(monthKey: string): string {
  const [yStr, mStr] = monthKey.split("-");
  const d = new Date(Number(yStr), (Number(mStr) || 1) - 1, 1);
  return d.toLocaleDateString("en-US", { month: "short", year: "numeric" });
}

function sumGroupRows(list: ComputedSalesPlanRow[]): GroupTotals {
  let qty = 0;
  let revenue = 0;
  let saleValue = 0;
  for (const r of list) {
    qty += r.preQcQty;
    revenue += r.totalRevenue;
    saleValue += r.totalSaleValue;
  }
  return {
    qty,
    revenue: roundMoney(revenue),
    saleValue: roundMoney(saleValue),
  };
}

function csvEscape(val: unknown): string {
  const s = String(val ?? "");
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export const SalesPlanView: React.FC<SalesPlanViewProps> = ({
  initialRows,
  initialStartDate,
  initialEndDate,
  initialSchemaError = null,
}) => {
  const { runWithFeedback, notifyError } = useFeedback();

  const [rows, setRows] = useState<SalesPlanSummaryRow[]>(initialRows);
  const [startDate, setStartDate] = useState<string>(initialStartDate);
  const [endDate, setEndDate] = useState<string>(initialEndDate);
  const [fromInput, setFromInput] = useState<string>(initialStartDate);
  const [toInput, setToInput] = useState<string>(initialEndDate);
  const [activeMonthKey, setActiveMonthKey] = useState<string>(
    initialStartDate.slice(0, 7)
  );
  const [schemaError, setSchemaError] = useState<string | null>(
    initialSchemaError
  );
  const [isLoading, setIsLoading] = useState<boolean>(false);

  const [searchQuery, setSearchQuery] = useState<string>("");
  const [hideZeroQty, setHideZeroQty] = useState<boolean>(false);
  const [drafts, setDrafts] = useState<Record<string, RowDraft>>({});
  const [savingItemIds, setSavingItemIds] = useState<Record<string, boolean>>(
    {}
  );

  const loadRange = async (nextStart: string, nextEnd: string) => {
    if (!nextStart || !nextEnd) return;
    const normStart = nextStart <= nextEnd ? nextStart : nextEnd;
    const normEnd = nextStart <= nextEnd ? nextEnd : nextStart;
    setIsLoading(true);
    try {
      const res = await runWithFeedback(
        async () => getSalesPlanSummary(normStart, normEnd),
        {
          loadingMessage: `Loading NSSL Sales Plan (${formatDisplayDateRange(normStart, normEnd)})...`,
          errorTitle: "Could Not Load Sales Plan",
        }
      );
      if (res) {
        setRows(res.rows);
        setStartDate(res.startDate);
        setEndDate(res.endDate);
        setFromInput(res.startDate);
        setToInput(res.endDate);
        setActiveMonthKey(res.startDate.slice(0, 7));
        setSchemaError(res.schemaError ?? null);
        setDrafts({});
      }
    } finally {
      setIsLoading(false);
    }
  };

  const handleSelectMonth = (monthKey: string) => {
    if (!/^\d{4}-\d{2}$/.test(monthKey)) return;
    const bounds = getMonthBounds(monthKey);
    setActiveMonthKey(monthKey);
    void loadRange(bounds.start, bounds.end);
  };

  const isFullActiveMonth = useMemo(() => {
    const bounds = getMonthBounds(activeMonthKey);
    return startDate === bounds.start && endDate === bounds.end;
  }, [activeMonthKey, startDate, endDate]);

  // Live recalculated rows reflecting unsaved inline edits
  const computedRows = useMemo<ComputedSalesPlanRow[]>(() => {
    return rows.map((row) => {
      const draft = drafts[row.itemId];
      const parsedMach =
        draft !== undefined
          ? draft.machiningRate.trim() === ""
            ? 0
            : Number(draft.machiningRate)
          : row.machiningRate;
      const parsedSell =
        draft !== undefined
          ? draft.sellingRate.trim() === ""
            ? 0
            : Number(draft.sellingRate)
          : row.sellingRate;
      const effectiveMach =
        Number.isFinite(parsedMach) && parsedMach >= 0
          ? roundMoney(parsedMach)
          : row.machiningRate;
      const effectiveSell =
        Number.isFinite(parsedSell) && parsedSell >= 0
          ? roundMoney(parsedSell)
          : row.sellingRate;

      const effectiveCategory: SalesCategory | null =
        draft !== undefined
          ? draft.salesCategory === "domestic" || draft.salesCategory === "export"
            ? draft.salesCategory
            : null
          : row.salesCategory ?? null;

      const effectiveRemarks =
        draft !== undefined ? draft.salesRemarks : row.salesRemarks || "";

      const totalRevenue = roundMoney(row.preQcQty * effectiveMach);
      const totalSaleValue = roundMoney(row.preQcQty * effectiveSell);
      const isDirty =
        draft !== undefined &&
        (effectiveMach !== row.machiningRate ||
          effectiveSell !== row.sellingRate ||
          effectiveCategory !== (row.salesCategory ?? null) ||
          effectiveRemarks.trim() !== (row.salesRemarks || "").trim());

      return {
        ...row,
        effectiveMach,
        effectiveSell,
        effectiveCategory,
        effectiveRemarks,
        totalRevenue,
        totalSaleValue,
        isDirty,
      };
    });
  }, [rows, drafts]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return computedRows.filter((r) => {
      if (hideZeroQty && r.preQcQty <= 0) return false;
      if (!q) return true;
      return (
        (r.salesPlanLabel || "").toLowerCase().includes(q) ||
        r.itemName.toLowerCase().includes(q) ||
        (r.itemCode || "").toLowerCase().includes(q) ||
        (r.effectiveRemarks || "").toLowerCase().includes(q) ||
        (r.itemGroupName || "").toLowerCase().includes(q)
      );
    });
  }, [computedRows, hideZeroQty, searchQuery]);

  const { domesticRows, exportRows, unassignedRows } = useMemo(() => {
    const dom: ComputedSalesPlanRow[] = [];
    const exp: ComputedSalesPlanRow[] = [];
    const un: ComputedSalesPlanRow[] = [];
    for (const r of filteredRows) {
      if (r.effectiveCategory === "domestic") dom.push(r);
      else if (r.effectiveCategory === "export") exp.push(r);
      else un.push(r);
    }
    return { domesticRows: dom, exportRows: exp, unassignedRows: un };
  }, [filteredRows]);

  const domesticTotals = useMemo(() => sumGroupRows(domesticRows), [domesticRows]);
  const exportTotals = useMemo(() => sumGroupRows(exportRows), [exportRows]);
  const unassignedTotals = useMemo(() => sumGroupRows(unassignedRows), [unassignedRows]);

  // Domestic + Export totals (KPI strip + Grand Total row)
  const domExpTotals = useMemo<GroupTotals>(() => {
    return {
      qty: domesticTotals.qty + exportTotals.qty,
      revenue: roundMoney(domesticTotals.revenue + exportTotals.revenue),
      saleValue: roundMoney(domesticTotals.saleValue + exportTotals.saleValue),
    };
  }, [domesticTotals, exportTotals]);

  const allTotals = useMemo<GroupTotals>(() => {
    return {
      qty: domExpTotals.qty + unassignedTotals.qty,
      revenue: roundMoney(domExpTotals.revenue + unassignedTotals.revenue),
      saleValue: roundMoney(domExpTotals.saleValue + unassignedTotals.saleValue),
    };
  }, [domExpTotals, unassignedTotals]);

  const handleDraftChange = <K extends keyof RowDraft>(
    row: SalesPlanSummaryRow,
    field: K,
    value: RowDraft[K]
  ) => {
    if (IS_READ_ONLY) return;
    setDrafts((prev) => {
      const existing = prev[row.itemId] ?? {
        machiningRate: String(row.machiningRate),
        sellingRate: String(row.sellingRate),
        salesCategory: row.salesCategory ?? "",
        salesRemarks: row.salesRemarks ?? "",
      };
      return {
        ...prev,
        [row.itemId]: {
          ...existing,
          [field]: value,
        },
      };
    });
  };

  const handleSaveRow = async (
    row: ComputedSalesPlanRow,
    options?: { onlyIfDirty?: boolean; overrideCategory?: SalesCategory | "" }
  ) => {
    if (IS_READ_ONLY) return;
    const draft = drafts[row.itemId];
    const targetCategory: SalesCategory | null =
      options?.overrideCategory !== undefined
        ? options.overrideCategory === "domestic" || options.overrideCategory === "export"
          ? options.overrideCategory
          : null
        : row.effectiveCategory;

    const effectiveDirty =
      options?.overrideCategory !== undefined
        ? targetCategory !== (row.salesCategory ?? null) || row.isDirty
        : row.isDirty;

    if (options?.onlyIfDirty && !effectiveDirty) return;
    if (savingItemIds[row.itemId]) return;

    const machNum =
      draft !== undefined
        ? draft.machiningRate.trim() === ""
          ? 0
          : Number(draft.machiningRate)
        : row.machiningRate;
    const sellNum =
      draft !== undefined
        ? draft.sellingRate.trim() === ""
          ? 0
          : Number(draft.sellingRate)
        : row.sellingRate;

    if (!Number.isFinite(machNum) || machNum < 0) {
      notifyError("Invalid Rate", "Machining rate must be 0 or greater.");
      return;
    }
    if (!Number.isFinite(sellNum) || sellNum < 0) {
      notifyError("Invalid Rate", "Selling rate must be 0 or greater.");
      return;
    }

    const nextMach = roundMoney(machNum);
    const nextSell = roundMoney(sellNum);
    const nextRemarks = (
      draft !== undefined ? draft.salesRemarks : row.salesRemarks || ""
    ).trim();

    if (
      nextMach === row.machiningRate &&
      nextSell === row.sellingRate &&
      targetCategory === (row.salesCategory ?? null) &&
      nextRemarks === (row.salesRemarks || "").trim()
    ) {
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[row.itemId];
        return next;
      });
      return;
    }

    setSavingItemIds((prev) => ({ ...prev, [row.itemId]: true }));
    try {
      const res = await runWithFeedback(
        async () =>
          updateItemRates({
            itemId: row.itemId,
            itemName: row.itemName,
            machiningRate: nextMach,
            sellingRate: nextSell,
            salesCategory: targetCategory,
            salesRemarks: nextRemarks || null,
          }),
        {
          loadingMessage: `Saving ${row.salesPlanLabel || row.itemName}...`,
          successTitle: "Sales Plan Updated",
          successDetail: `${row.salesPlanLabel || row.itemName}: Mach ${formatInr(nextMach)} · Sell ${formatInr(nextSell)}`,
          errorTitle: "Failed to Update Item",
        }
      );

      if (res) {
        setRows((prev) =>
          prev.map((r) =>
            r.itemId === row.itemId
              ? {
                  ...r,
                  machiningRate: res.machiningRate,
                  sellingRate: res.sellingRate,
                  salesCategory: res.salesCategory,
                  salesRemarks: res.salesRemarks,
                  totalRevenue: roundMoney(r.preQcQty * res.machiningRate),
                  totalSaleValue: roundMoney(r.preQcQty * res.sellingRate),
                }
              : r
          )
        );
        setDrafts((prev) => {
          const next = { ...prev };
          delete next[row.itemId];
          return next;
        });
      }
    } finally {
      setSavingItemIds((prev) => {
        const next = { ...prev };
        delete next[row.itemId];
        return next;
      });
    }
  };

  const handleExportCsv = () => {
    const header = [
      "Category",
      "Sr. No.",
      "Sales Plan Label",
      "Item Name",
      "Item Code",
      "Pre-QC Qty",
      "M/C'ing Rate (INR)",
      "Revenue (INR)",
      "Selling Rate (INR)",
      "Sale Value (INR)",
      "Remarks",
    ];
    const lines: string[] = [header.map(csvEscape).join(",")];

    const appendSection = (
      sectionLabel: string,
      list: ComputedSalesPlanRow[],
      sub: GroupTotals
    ) => {
      if (list.length === 0) return;
      list.forEach((r, idx) => {
        lines.push(
          [
            sectionLabel,
            idx + 1,
            r.salesPlanLabel || r.itemName,
            r.itemName,
            r.itemCode || "",
            r.preQcQty,
            r.effectiveMach.toFixed(2),
            r.totalRevenue.toFixed(2),
            r.effectiveSell.toFixed(2),
            r.totalSaleValue.toFixed(2),
            r.effectiveRemarks,
          ]
            .map(csvEscape)
            .join(",")
        );
      });
      lines.push(
        [
          `${sectionLabel} Subtotal`,
          "",
          "",
          "",
          "",
          sub.qty,
          "",
          sub.revenue.toFixed(2),
          "",
          sub.saleValue.toFixed(2),
          "",
        ]
          .map(csvEscape)
          .join(",")
      );
    };

    appendSection("DOMESTIC ITEM", domesticRows, domesticTotals);
    appendSection("EXPORT ITEM", exportRows, exportTotals);
    appendSection("UNASSIGNED", unassignedRows, unassignedTotals);

    lines.push(
      [
        "Grand Total (Domestic + Export)",
        "",
        "",
        "",
        "",
        domExpTotals.qty,
        "",
        domExpTotals.revenue.toFixed(2),
        "",
        domExpTotals.saleValue.toFixed(2),
        "",
      ]
        .map(csvEscape)
        .join(",")
    );

    const blob = new Blob([lines.join("\n")], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `NSSL_Sales_Plan_${startDate}_to_${endDate}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const tableColCount = IS_READ_ONLY ? 8 : 10;

  const renderDesktopGroupSection = (
    title: string,
    accentClass: string,
    badgeClass: string,
    subtotalLabel: string,
    list: ComputedSalesPlanRow[],
    subtotal: GroupTotals
  ) => {
    if (list.length === 0) return null;
    return (
      <>
        <tr className={`${accentClass} border-t-2 border-b border-slate-300`}>
          <td colSpan={tableColCount} className="px-3.5 py-2 font-sans">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span
                  className={`px-2 py-0.5 rounded text-[10px] font-black uppercase tracking-wider border ${badgeClass}`}
                >
                  {title}
                </span>
                <span className="text-[11px] font-semibold text-slate-600">
                  {list.length} {list.length === 1 ? "item" : "items"}
                </span>
              </div>
              <span className="text-[11px] font-mono font-bold text-slate-700">
                Pre-QC: {subtotal.qty.toLocaleString("en-IN")} · Revenue:{" "}
                {formatInr(subtotal.revenue)} · Sale: {formatInr(subtotal.saleValue)}
              </span>
            </div>
          </td>
        </tr>

        {list.map((row, idx) => {
          const draft = drafts[row.itemId];
          const isSavingRow = Boolean(savingItemIds[row.itemId]);
          const machDisplay =
            draft !== undefined ? draft.machiningRate : String(row.machiningRate);
          const sellDisplay =
            draft !== undefined ? draft.sellingRate : String(row.sellingRate);
          const remarksDisplay =
            draft !== undefined ? draft.salesRemarks : row.salesRemarks || "";
          const categoryDisplay =
            draft !== undefined ? draft.salesCategory : row.salesCategory ?? "";

          return (
            <tr
              key={row.itemId}
              className={`hover:bg-slate-50 transition-colors ${
                row.isDirty ? "bg-amber-50/40" : ""
              }`}
            >
              <td className="px-3 py-2.5 text-center font-mono text-slate-500 border-r border-slate-200">
                {idx + 1}
              </td>
              <td className="px-3.5 py-2.5 border-r border-slate-200">
                <div className="font-bold text-slate-900">
                  {row.salesPlanLabel || row.itemName}
                </div>
                <div className="flex items-center gap-1.5 flex-wrap mt-0.5 text-[10px] text-slate-500">
                  {row.salesPlanLabel &&
                    row.salesPlanLabel.trim().toLowerCase() !==
                      row.itemName.trim().toLowerCase() && (
                      <span>{row.itemName}</span>
                    )}
                  {row.itemCode && (
                    <span className="font-mono font-semibold text-slate-600 bg-slate-100 border border-slate-200 px-1 py-0.2 rounded">
                      {row.itemCode}
                    </span>
                  )}
                </div>
              </td>
              <td className="px-3 py-2.5 text-right font-mono tabular-nums font-bold text-slate-900 border-r border-slate-200">
                {row.preQcQty.toLocaleString("en-IN")}
              </td>
              <td className="px-3 py-2.5 text-right border-r border-slate-200">
                {IS_READ_ONLY ? (
                  <span className="font-mono tabular-nums text-slate-700">
                    {formatInr(row.machiningRate)}
                  </span>
                ) : (
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    inputMode="decimal"
                    aria-label={`Machining rate for ${row.salesPlanLabel || row.itemName}`}
                    value={machDisplay}
                    disabled={isSavingRow}
                    onChange={(e) =>
                      handleDraftChange(row, "machiningRate", e.target.value)
                    }
                    onBlur={() => void handleSaveRow(row, { onlyIfDirty: true })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void handleSaveRow(row);
                      }
                    }}
                    className="w-24 px-2 py-1 text-right font-mono tabular-nums text-xs border border-slate-300 rounded bg-white focus:border-slate-800 focus:outline-none"
                  />
                )}
              </td>
              <td className="px-3 py-2.5 text-right font-mono tabular-nums font-bold text-indigo-900 bg-indigo-50/30 border-r border-slate-200">
                {formatInr(row.totalRevenue)}
              </td>
              <td className="px-3 py-2.5 text-right border-r border-slate-200">
                {IS_READ_ONLY ? (
                  <span className="font-mono tabular-nums text-slate-700">
                    {formatInr(row.sellingRate)}
                  </span>
                ) : (
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    inputMode="decimal"
                    aria-label={`Selling rate for ${row.salesPlanLabel || row.itemName}`}
                    value={sellDisplay}
                    disabled={isSavingRow}
                    onChange={(e) =>
                      handleDraftChange(row, "sellingRate", e.target.value)
                    }
                    onBlur={() => void handleSaveRow(row, { onlyIfDirty: true })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void handleSaveRow(row);
                      }
                    }}
                    className="w-24 px-2 py-1 text-right font-mono tabular-nums text-xs border border-slate-300 rounded bg-white focus:border-slate-800 focus:outline-none"
                  />
                )}
              </td>
              <td className="px-3 py-2.5 text-right font-mono tabular-nums font-extrabold text-emerald-900 bg-emerald-50/40 border-r border-slate-200">
                {formatInr(row.totalSaleValue)}
              </td>
              <td className="px-3 py-2.5 border-r border-slate-200">
                {IS_READ_ONLY ? (
                  <span className="text-[11px] font-semibold text-slate-600 uppercase">
                    {row.salesRemarks || "—"}
                  </span>
                ) : (
                  <input
                    type="text"
                    inputMode="text"
                    aria-label={`Remarks for ${row.salesPlanLabel || row.itemName}`}
                    value={remarksDisplay}
                    disabled={isSavingRow}
                    placeholder="JOB WORK / SALE"
                    onChange={(e) =>
                      handleDraftChange(row, "salesRemarks", e.target.value)
                    }
                    onBlur={() => void handleSaveRow(row, { onlyIfDirty: true })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void handleSaveRow(row);
                      }
                    }}
                    className="w-28 px-2 py-1 text-[11px] uppercase border border-slate-300 rounded bg-white focus:border-slate-800 focus:outline-none"
                  />
                )}
              </td>
              {!IS_READ_ONLY && (
                <>
                  <td className="px-2.5 py-2.5 border-r border-slate-200">
                    <select
                      value={categoryDisplay}
                      disabled={isSavingRow}
                      aria-label={`Category for ${row.salesPlanLabel || row.itemName}`}
                      onChange={(e) => {
                        const nextCat = e.target.value as SalesCategory | "";
                        handleDraftChange(row, "salesCategory", nextCat);
                        void handleSaveRow(row, { overrideCategory: nextCat });
                      }}
                      className="px-1.5 py-1 text-[11px] font-semibold border border-slate-300 rounded bg-white focus:border-slate-800 focus:outline-none cursor-pointer"
                    >
                      <option value="">Unassigned</option>
                      <option value="domestic">Domestic</option>
                      <option value="export">Export</option>
                    </select>
                  </td>
                  <td className="px-2.5 py-2.5 text-right">
                    <button
                      type="button"
                      disabled={isSavingRow || !row.isDirty}
                      onClick={() => void handleSaveRow(row)}
                      className={`px-2.5 py-1 rounded text-[11px] font-bold inline-flex items-center gap-1 transition-colors cursor-pointer ${
                        row.isDirty
                          ? "bg-emerald-700 hover:bg-emerald-800 text-white shadow-2xs"
                          : "bg-slate-100 text-slate-400 cursor-default"
                      }`}
                    >
                      {isSavingRow ? (
                        <Spinner size="xs" />
                      ) : (
                        <Check className="w-3 h-3" />
                      )}
                      <span>{isSavingRow ? "..." : "Save"}</span>
                    </button>
                  </td>
                </>
              )}
            </tr>
          );
        })}

        <tr className="bg-slate-100/90 border-t border-b-2 border-slate-300 font-bold text-slate-900">
          <td
            colSpan={2}
            className="px-3.5 py-2 uppercase text-[10px] tracking-wider border-r border-slate-300"
          >
            {subtotalLabel} ({list.length} {list.length === 1 ? "item" : "items"})
          </td>
          <td className="px-3 py-2 text-right font-mono tabular-nums border-r border-slate-300">
            {subtotal.qty.toLocaleString("en-IN")}
          </td>
          <td className="px-3 py-2 text-right text-slate-400 border-r border-slate-300">
            —
          </td>
          <td className="px-3 py-2 text-right font-mono tabular-nums text-indigo-950 bg-indigo-100/50 border-r border-slate-300">
            {formatInr(subtotal.revenue)}
          </td>
          <td className="px-3 py-2 text-right text-slate-400 border-r border-slate-300">
            —
          </td>
          <td className="px-3 py-2 text-right font-mono tabular-nums text-emerald-950 bg-emerald-100/60 border-r border-slate-300">
            {formatInr(subtotal.saleValue)}
          </td>
          <td colSpan={IS_READ_ONLY ? 1 : 3} className="px-3 py-2" />
        </tr>
      </>
    );
  };

  const renderMobileGroupSection = (
    title: string,
    badgeClass: string,
    subtotalLabel: string,
    list: ComputedSalesPlanRow[],
    subtotal: GroupTotals
  ) => {
    if (list.length === 0) return null;
    return (
      <div>
        <div className="px-3.5 py-2 bg-slate-100 border-y border-slate-300 flex items-center justify-between gap-2">
          <span
            className={`px-2 py-0.5 rounded text-[10px] font-black uppercase tracking-wider border ${badgeClass}`}
          >
            {title}
          </span>
          <span className="text-[11px] font-mono font-bold text-slate-700">
            {subtotal.qty.toLocaleString("en-IN")} pcs · {formatInr(subtotal.saleValue)}
          </span>
        </div>

        <div className="divide-y divide-slate-200">
          {list.map((row, idx) => {
            const draft = drafts[row.itemId];
            const isSavingRow = Boolean(savingItemIds[row.itemId]);
            const machDisplay =
              draft !== undefined ? draft.machiningRate : String(row.machiningRate);
            const sellDisplay =
              draft !== undefined ? draft.sellingRate : String(row.sellingRate);
            const remarksDisplay =
              draft !== undefined ? draft.salesRemarks : row.salesRemarks || "";
            const categoryDisplay =
              draft !== undefined ? draft.salesCategory : row.salesCategory ?? "";

            return (
              <div key={`mob_sp_${row.itemId}`} className="p-3.5 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-extrabold text-slate-900 break-words">
                      <span className="text-slate-400 font-mono mr-1.5">#{idx + 1}</span>
                      {row.salesPlanLabel || row.itemName}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 mt-0.5 text-[10px] text-slate-500">
                      {row.salesPlanLabel &&
                        row.salesPlanLabel.trim().toLowerCase() !==
                          row.itemName.trim().toLowerCase() && <span>{row.itemName}</span>}
                      {row.itemCode && (
                        <span className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 font-mono font-bold text-slate-700">
                          {row.itemCode}
                        </span>
                      )}
                      {IS_READ_ONLY && row.salesRemarks && (
                        <span className="px-1.5 py-0.5 rounded bg-slate-100 font-bold text-slate-600 uppercase">
                          {row.salesRemarks}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-[10px] uppercase font-bold text-slate-500">
                      Pre-QC Qty
                    </div>
                    <div className="text-sm font-mono font-extrabold text-slate-900 tabular-nums">
                      {row.preQcQty.toLocaleString("en-IN")}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div className="p-2 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
                    <span className="text-[10px] font-bold uppercase text-slate-500 block">
                      M/C&apos;ing Rate (₹)
                    </span>
                    {IS_READ_ONLY ? (
                      <div className="font-mono font-bold text-slate-800">
                        {formatInr(row.machiningRate)}
                      </div>
                    ) : (
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        inputMode="decimal"
                        value={machDisplay}
                        disabled={isSavingRow}
                        onChange={(e) =>
                          handleDraftChange(row, "machiningRate", e.target.value)
                        }
                        onBlur={() => void handleSaveRow(row, { onlyIfDirty: true })}
                        className="w-full min-h-[38px] px-2 py-1 text-sm font-mono border border-slate-300 rounded bg-white"
                      />
                    )}
                    <div className="text-[11px] font-mono font-bold text-indigo-800">
                      Rev: {formatInr(row.totalRevenue)}
                    </div>
                  </div>

                  <div className="p-2 rounded-lg bg-emerald-50/50 border border-emerald-200 space-y-1">
                    <span className="text-[10px] font-bold uppercase text-emerald-800 block">
                      Selling Rate (₹)
                    </span>
                    {IS_READ_ONLY ? (
                      <div className="font-mono font-bold text-slate-800">
                        {formatInr(row.sellingRate)}
                      </div>
                    ) : (
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        inputMode="decimal"
                        value={sellDisplay}
                        disabled={isSavingRow}
                        onChange={(e) =>
                          handleDraftChange(row, "sellingRate", e.target.value)
                        }
                        onBlur={() => void handleSaveRow(row, { onlyIfDirty: true })}
                        className="w-full min-h-[38px] px-2 py-1 text-sm font-mono border border-slate-300 rounded bg-white"
                      />
                    )}
                    <div className="text-[11px] font-mono font-bold text-emerald-900">
                      Sale: {formatInr(row.totalSaleValue)}
                    </div>
                  </div>
                </div>

                {!IS_READ_ONLY && (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 flex-1 min-w-0">
                      <select
                        value={categoryDisplay}
                        disabled={isSavingRow}
                        onChange={(e) => {
                          const nextCat = e.target.value as SalesCategory | "";
                          handleDraftChange(row, "salesCategory", nextCat);
                          void handleSaveRow(row, { overrideCategory: nextCat });
                        }}
                        className="min-h-[36px] px-2 py-1 text-xs font-semibold border border-slate-300 rounded bg-white"
                      >
                        <option value="">Unassigned</option>
                        <option value="domestic">Domestic</option>
                        <option value="export">Export</option>
                      </select>
                      <input
                        type="text"
                        value={remarksDisplay}
                        disabled={isSavingRow}
                        placeholder="Remarks"
                        onChange={(e) =>
                          handleDraftChange(row, "salesRemarks", e.target.value)
                        }
                        onBlur={() => void handleSaveRow(row, { onlyIfDirty: true })}
                        className="flex-1 min-w-[100px] min-h-[36px] px-2 py-1 text-xs uppercase border border-slate-300 rounded bg-white"
                      />
                    </div>
                    {row.isDirty && (
                      <button
                        type="button"
                        disabled={isSavingRow}
                        onClick={() => void handleSaveRow(row)}
                        className="min-h-[36px] px-3 py-1 rounded-md bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                      >
                        {isSavingRow ? (
                          <Spinner size="xs" />
                        ) : (
                          <Check className="w-3.5 h-3.5" />
                        )}
                        <span>Save</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="px-3.5 py-2 bg-slate-100/90 border-t border-slate-300 flex items-center justify-between text-xs font-bold text-slate-800">
          <span className="uppercase text-[10px] tracking-wider">{subtotalLabel}</span>
          <span className="font-mono text-emerald-900">
            Rev: {formatInr(subtotal.revenue)} · Sale: {formatInr(subtotal.saleValue)}
          </span>
        </div>
      </div>
    );
  };

  return (
    <div className="w-full space-y-3.5 pb-12">
      {/* ==================================================================== */}
      {/* TOP TOOLBAR                                                          */}
      {/* ==================================================================== */}
      <div className="bg-white rounded-xl border border-slate-200 p-3 shadow-2xs space-y-2.5 print:hidden">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <Link
              href={ROUTES.ANALYTICS_TAB("product")}
              prefetch={true}
              className="min-h-[38px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold inline-flex items-center gap-1.5 border border-slate-200 transition-colors shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Back to Analytics</span>
              <span className="sm:hidden">Analytics</span>
            </Link>
            <div className="min-w-0">
              <h1 className="text-sm sm:text-base font-extrabold text-slate-900 tracking-tight truncate flex items-center gap-2">
                <span>NSSL Sales Plan</span>
                <span className="hidden sm:inline-flex px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 text-[10px] font-bold uppercase tracking-wider">
                  {isFullActiveMonth
                    ? formatMonthTitle(activeMonthKey)
                    : formatDisplayDateRange(startDate, endDate)}
                </span>
              </h1>
              <p className="text-[11px] text-slate-500 hidden md:block">
                Pre-QC Finished Production (Domestic + Export) × Machining Rate &amp; Selling Rate
              </p>
            </div>
          </div>

          {/* Month Quick Switcher + Export/Print */}
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="inline-flex items-center bg-slate-50 border border-slate-300 rounded-lg overflow-hidden">
              <button
                type="button"
                disabled={isLoading}
                onClick={() =>
                  handleSelectMonth(shiftMonthKey(activeMonthKey, -1))
                }
                className="min-h-[38px] md:min-h-0 px-2 py-1.5 text-slate-700 hover:bg-slate-200 border-r border-slate-200 cursor-pointer disabled:opacity-50"
                title="Previous Month"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <input
                type="month"
                value={activeMonthKey}
                disabled={isLoading}
                onChange={(e) => {
                  if (e.target.value) handleSelectMonth(e.target.value);
                }}
                className="px-2 py-1 text-xs sm:text-sm font-mono font-bold text-slate-900 bg-transparent focus:outline-none cursor-pointer"
                aria-label="Select Sales Plan Month"
              />
              <button
                type="button"
                disabled={isLoading}
                onClick={() =>
                  handleSelectMonth(shiftMonthKey(activeMonthKey, 1))
                }
                className="min-h-[38px] md:min-h-0 px-2 py-1.5 text-slate-700 hover:bg-slate-200 border-l border-slate-200 cursor-pointer disabled:opacity-50"
                title="Next Month"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            <button
              type="button"
              onClick={handleExportCsv}
              disabled={filteredRows.length === 0}
              className="min-h-[38px] md:min-h-0 px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-600 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-2xs cursor-pointer"
              title="Export Sales Plan to CSV"
            >
              <Download className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Export CSV</span>
              <span className="sm:hidden">CSV</span>
            </button>

            <button
              type="button"
              onClick={() => window.print()}
              disabled={filteredRows.length === 0}
              className="min-h-[38px] md:min-h-0 px-3 py-1.5 rounded-lg bg-white hover:bg-slate-100 disabled:opacity-50 text-slate-800 border border-slate-300 text-xs font-bold inline-flex items-center gap-1.5 shadow-2xs cursor-pointer"
              title="Print Sales Plan"
            >
              <Printer className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Print</span>
            </button>
          </div>
        </div>

        {/* Row 2: Custom Date Range + Search + Zero-Qty Toggle */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5 text-xs">
              <span className="font-semibold text-slate-600">From:</span>
              <input
                type="date"
                value={fromInput}
                onChange={(e) => setFromInput(e.target.value)}
                className="min-h-[36px] md:min-h-0 px-2 py-1 text-xs font-mono border border-slate-300 rounded-md bg-white text-slate-800"
                aria-label="Start Date"
              />
            </div>
            <div className="flex items-center gap-1.5 text-xs">
              <span className="font-semibold text-slate-600">To:</span>
              <input
                type="date"
                value={toInput}
                onChange={(e) => setToInput(e.target.value)}
                className="min-h-[36px] md:min-h-0 px-2 py-1 text-xs font-mono border border-slate-300 rounded-md bg-white text-slate-800"
                aria-label="End Date"
              />
            </div>
            <button
              type="button"
              disabled={isLoading || !fromInput || !toInput}
              onClick={() => void loadRange(fromInput, toInput)}
              className="min-h-[36px] md:min-h-0 px-3 py-1 rounded-md bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              {isLoading && <Spinner size="xs" />}
              <span>Apply Range</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter item, code, remarks..."
                className="min-h-[36px] md:min-h-0 pl-8 pr-2.5 py-1 text-xs border border-slate-300 rounded-md bg-white text-slate-800 w-52 focus:border-slate-700 focus:outline-none"
              />
            </div>

            <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={hideZeroQty}
                onChange={(e) => setHideZeroQty(e.target.checked)}
                className="rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
              />
              <span>Hide zero-qty items</span>
            </label>
          </div>
        </div>
      </div>

      {/* Print-only title */}
      <div className="hidden print:block mb-2">
        <h2 className="text-lg font-extrabold text-slate-900">
          NSSL Sales Plan —{" "}
          {isFullActiveMonth
            ? formatMonthTitle(activeMonthKey)
            : formatDisplayDateRange(startDate, endDate)}
        </h2>
      </div>

      {/* Schema Migration Warning */}
      {schemaError && (
        <div className="bg-amber-50 border border-amber-300 text-amber-900 rounded-xl px-4 py-3 text-xs font-medium">
          <strong className="font-bold">Database Migration Needed: </strong>
          {schemaError}
        </div>
      )}

      {/* ==================================================================== */}
      {/* TOP KPI SUMMARY CARDS (Domestic + Export)                            */}
      {/* ==================================================================== */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="bg-white rounded-xl border border-slate-200 p-3.5 shadow-2xs flex items-center justify-between gap-3">
          <div>
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 block">
              Total Pre-QC Qty Made
            </span>
            <span className="text-xl sm:text-2xl font-mono font-extrabold text-slate-900 tabular-nums">
              {domExpTotals.qty.toLocaleString("en-IN")}
            </span>
            <span className="block text-[11px] text-slate-500 mt-0.5">
              Domestic: {domesticTotals.qty.toLocaleString("en-IN")} · Export:{" "}
              {exportTotals.qty.toLocaleString("en-IN")}
            </span>
          </div>
          <div className="w-10 h-10 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center shrink-0">
            <Package className="w-5 h-5 text-slate-700" />
          </div>
        </div>

        <div className="bg-white rounded-xl border border-indigo-200 p-3.5 shadow-2xs flex items-center justify-between gap-3">
          <div>
            <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-700 block">
              Total Revenue (Domestic + Export)
            </span>
            <span className="text-xl sm:text-2xl font-mono font-extrabold text-indigo-950 tabular-nums">
              {formatInr(domExpTotals.revenue)}
            </span>
            <span className="block text-[11px] text-slate-500 mt-0.5">
              Dom: {formatInr(domesticTotals.revenue)} · Exp:{" "}
              {formatInr(exportTotals.revenue)}
            </span>
          </div>
          <div className="w-10 h-10 rounded-lg bg-indigo-50 border border-indigo-200 flex items-center justify-center shrink-0">
            <Wrench className="w-5 h-5 text-indigo-700" />
          </div>
        </div>

        <div className="bg-emerald-50/70 rounded-xl border border-emerald-200 p-3.5 shadow-2xs flex items-center justify-between gap-3">
          <div>
            <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-800 block">
              Total Sale Value (Domestic + Export)
            </span>
            <span className="text-xl sm:text-2xl font-mono font-black text-emerald-950 tabular-nums">
              {formatInr(domExpTotals.saleValue)}
            </span>
            <span className="block text-[11px] text-emerald-700 mt-0.5">
              Dom: {formatInr(domesticTotals.saleValue)} · Exp:{" "}
              {formatInr(exportTotals.saleValue)}
            </span>
          </div>
          <div className="w-10 h-10 rounded-lg bg-emerald-100 border border-emerald-300 flex items-center justify-center shrink-0">
            <IndianRupee className="w-5 h-5 text-emerald-800" />
          </div>
        </div>
      </div>

      {/* ==================================================================== */}
      {/* GROUPED NSSL SALES PLAN TABLE                                        */}
      {/* ==================================================================== */}
      <div className="bg-white rounded-xl border border-slate-300 shadow-2xs overflow-hidden">
        {filteredRows.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500 italic">
            {isLoading
              ? "Loading Sales Plan items..."
              : "No items match the current Sales Plan filters."}
          </div>
        ) : (
          <>
            {/* Mobile Stacked View */}
            <div className="md:hidden">
              {renderMobileGroupSection(
                "DOMESTIC ITEM",
                "bg-sky-100 text-sky-900 border-sky-300",
                "Domestic Subtotal",
                domesticRows,
                domesticTotals
              )}
              {renderMobileGroupSection(
                "EXPORT ITEM",
                "bg-amber-100 text-amber-900 border-amber-300",
                "Export Subtotal",
                exportRows,
                exportTotals
              )}
              {renderMobileGroupSection(
                "UNASSIGNED",
                "bg-slate-200 text-slate-800 border-slate-300",
                "Unassigned Subtotal",
                unassignedRows,
                unassignedTotals
              )}
              <div className="px-3.5 py-3 bg-slate-900 text-white flex items-center justify-between text-xs font-bold">
                <span className="uppercase tracking-wider text-[10px]">
                  Grand Total (Domestic + Export)
                </span>
                <span className="font-mono text-emerald-300">
                  {domExpTotals.qty.toLocaleString("en-IN")} pcs ·{" "}
                  {formatInr(domExpTotals.saleValue)}
                </span>
              </div>
            </div>

            {/* Desktop Grouped Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-xs text-left border-collapse">
                <thead className="bg-slate-900 text-slate-100 text-[10px] uppercase tracking-wider font-bold border-b border-slate-800">
                  <tr>
                    <th className="px-3 py-2.5 text-center w-14 border-r border-slate-800">
                      Sr. No.
                    </th>
                    <th className="px-3.5 py-2.5 border-r border-slate-800 min-w-56">
                      Item
                    </th>
                    <th className="px-3 py-2.5 text-right border-r border-slate-800">
                      Pre-QC Qty
                    </th>
                    <th className="px-3 py-2.5 text-right border-r border-slate-800">
                      M/C&apos;ing Rate (₹)
                    </th>
                    <th className="px-3 py-2.5 text-right border-r border-slate-800 bg-slate-800">
                      Revenue (₹)
                    </th>
                    <th className="px-3 py-2.5 text-right border-r border-slate-800">
                      Selling Rate (₹)
                    </th>
                    <th className="px-3 py-2.5 text-right border-r border-slate-800 bg-slate-800">
                      Sale Value (₹)
                    </th>
                    <th className="px-3 py-2.5 border-r border-slate-800">
                      Remarks
                    </th>
                    {!IS_READ_ONLY && (
                      <>
                        <th className="px-2.5 py-2.5 border-r border-slate-800">
                          Category
                        </th>
                        <th className="px-2.5 py-2.5 text-right w-20">
                          Save
                        </th>
                      </>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {renderDesktopGroupSection(
                    "DOMESTIC ITEM",
                    "bg-sky-50/80",
                    "bg-sky-100 text-sky-900 border-sky-300",
                    "Domestic Subtotal",
                    domesticRows,
                    domesticTotals
                  )}
                  {renderDesktopGroupSection(
                    "EXPORT ITEM",
                    "bg-amber-50/80",
                    "bg-amber-100 text-amber-900 border-amber-300",
                    "Export Subtotal",
                    exportRows,
                    exportTotals
                  )}
                  {renderDesktopGroupSection(
                    "UNASSIGNED",
                    "bg-slate-100/80",
                    "bg-slate-200 text-slate-800 border-slate-300",
                    "Unassigned Subtotal",
                    unassignedRows,
                    unassignedTotals
                  )}
                </tbody>
                <tfoot>
                  <tr className="bg-slate-900 text-white border-t-2 border-slate-700 font-bold">
                    <td
                      colSpan={2}
                      className="px-3.5 py-3 uppercase text-[11px] tracking-wider border-r border-slate-800"
                    >
                      Grand Total (Domestic + Export)
                    </td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums border-r border-slate-800">
                      {domExpTotals.qty.toLocaleString("en-IN")}
                    </td>
                    <td className="px-3 py-3 text-right text-slate-500 border-r border-slate-800">
                      —
                    </td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums text-indigo-200 bg-slate-800 border-r border-slate-700">
                      {formatInr(domExpTotals.revenue)}
                    </td>
                    <td className="px-3 py-3 text-right text-slate-500 border-r border-slate-800">
                      —
                    </td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums font-black text-emerald-300 bg-slate-800 border-r border-slate-700">
                      {formatInr(domExpTotals.saleValue)}
                    </td>
                    <td
                      colSpan={IS_READ_ONLY ? 1 : 3}
                      className="px-3 py-3 text-[11px] font-normal text-slate-300"
                    >
                      {unassignedRows.length > 0 &&
                      (unassignedTotals.qty > 0 ||
                        unassignedTotals.revenue > 0 ||
                        unassignedTotals.saleValue > 0)
                        ? `All items incl. unassigned: ${allTotals.qty.toLocaleString("en-IN")} pcs · ${formatInr(allTotals.saleValue)}`
                        : `${domesticRows.length + exportRows.length} categorized items`}
                    </td>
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

export default SalesPlanView;
