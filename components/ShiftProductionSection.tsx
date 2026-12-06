"use client";
import React, { useMemo, useState } from "react";
import { Package, X } from "lucide-react";
import {
  ItemMaster,
  MachineShiftRow,
  ShiftItemProductionRow,
  ShiftType,
} from "@/types";
import { buildCanonicalItemKey, getUniqueItems } from "@/services/storageService";

export interface DisplayedFinishedItem {
  itemKey: string;
  itemCode: string;
  itemName: string;
  itemId?: string | null;
  hasMachineRows: boolean;
  opsSummary: Array<{ op: string; totalAct: number }>;
  totalProduction: number;
  remarks: string;
}

export function computeDisplayedFinishedItems({
  rows,
  items,
  shiftItemTotals,
  manualItemKeys = [],
}: {
  rows: MachineShiftRow[];
  items: ItemMaster[];
  shiftItemTotals?: ShiftItemProductionRow[];
  manualItemKeys?: string[];
}): DisplayedFinishedItem[] {
  const itemTotalsMap = new Map<
    string,
    {
      totalProduction: number;
      remarks: string;
      itemCode: string;
      itemName: string;
      itemId?: string | null;
    }
  >();

  if (shiftItemTotals) {
    for (const t of shiftItemTotals) {
      const k = t.itemKey || buildCanonicalItemKey(t.itemCode, t.itemName);
      if (k) {
        itemTotalsMap.set(k, {
          totalProduction: Number(t.totalProduction) || 0,
          remarks: t.remarks || "",
          itemCode: t.itemCode || "",
          itemName: t.itemName || "",
          itemId: t.itemId || null,
        });
      }
    }
  }

  const machineOpsByItemKey = new Map<
    string,
    {
      itemCode: string;
      itemName: string;
      itemId: string;
      opsMap: Map<string, number>;
    }
  >();

  for (const r of rows) {
    const matchItem = items.find((it) => it.id === r.itemId);
    const itemCode = (matchItem?.itemCode || "").trim();
    const itemName = (r.itemName || matchItem?.itemName || "").trim();
    const itemKey = buildCanonicalItemKey(itemCode, itemName);
    if (!itemKey) continue;

    if (!machineOpsByItemKey.has(itemKey)) {
      machineOpsByItemKey.set(itemKey, {
        itemCode,
        itemName,
        itemId: r.itemId || "",
        opsMap: new Map<string, number>(),
      });
    }

    const entry = machineOpsByItemKey.get(itemKey)!;
    if (!entry.itemCode && itemCode) entry.itemCode = itemCode;
    if (!entry.itemName && itemName) entry.itemName = itemName;
    if (!entry.itemId && r.itemId) entry.itemId = r.itemId;

    const op = (r.operation || "-").trim();
    const act = Number(r.actualOutput) || 0;
    entry.opsMap.set(op, (entry.opsMap.get(op) || 0) + act);
  }

  const allKeys = new Set<string>();
  for (const k of machineOpsByItemKey.keys()) allKeys.add(k);
  for (const k of itemTotalsMap.keys()) allKeys.add(k);
  for (const k of manualItemKeys) allKeys.add(k);

  const list: DisplayedFinishedItem[] = [];

  for (const key of allKeys) {
    const machineStat = machineOpsByItemKey.get(key);
    const savedStat = itemTotalsMap.get(key);

    const masterMatch = items.find(
      (it) => buildCanonicalItemKey(it.itemCode, it.itemName) === key
    );

    const itemCode =
      machineStat?.itemCode || savedStat?.itemCode || masterMatch?.itemCode || "";
    const itemName =
      machineStat?.itemName || savedStat?.itemName || masterMatch?.itemName || key;
    const itemId =
      machineStat?.itemId || savedStat?.itemId || masterMatch?.id || null;
    const hasMachineRows = Boolean(machineStat);

    const opsSummary: Array<{ op: string; totalAct: number }> = [];
    if (machineStat) {
      for (const [op, totalAct] of machineStat.opsMap.entries()) {
        opsSummary.push({ op, totalAct });
      }
    }

    const totalProduction = savedStat?.totalProduction ?? 0;
    const remarks = savedStat?.remarks ?? "";

    list.push({
      itemKey: key,
      itemCode,
      itemName,
      itemId,
      hasMachineRows,
      opsSummary,
      totalProduction,
      remarks,
    });
  }

  return list.sort((a, b) => {
    if (a.hasMachineRows !== b.hasMachineRows) {
      return a.hasMachineRows ? -1 : 1;
    }
    return (a.itemCode || a.itemName).localeCompare(b.itemCode || b.itemName);
  });
}

export interface ShiftProductionSectionProps {
  rows: MachineShiftRow[];
  items: ItemMaster[];
  shiftItemTotals?: ShiftItemProductionRow[];
  onShiftItemTotalsChange?: (nextTotals: ShiftItemProductionRow[]) => void;
  selectedDate: string;
  selectedShift: ShiftType;
  selectedLine: string;
  isReadOnly?: boolean;
  isSaving?: boolean;
  title?: string;
  subtitle?: string;
  badgeText?: string;
  saveButtonLabel?: string;
  saveButtonHasWarning?: boolean;
  onSave?: () => void;
  headerExtraAction?: React.ReactNode;
  className?: string;
}

export const ShiftProductionSection: React.FC<ShiftProductionSectionProps> = ({
  rows,
  items,
  shiftItemTotals = [],
  onShiftItemTotalsChange,
  selectedDate,
  selectedShift,
  selectedLine,
  isReadOnly = false,
  isSaving = false,
  title = "Shift Finished Production (Item Totals)",
  subtitle = "Enter total finished pieces produced for each item on this shift. Machine OEE above is tracked separately.",
  badgeText = "Authoritative Finished Output",
  saveButtonLabel = "Save Shift Production",
  saveButtonHasWarning = false,
  onSave,
  headerExtraAction,
  className = "",
}) => {
  const [manualItemKeys, setManualItemKeys] = useState<string[]>([]);
  const uniqueItems = useMemo(() => getUniqueItems(items), [items]);

  const displayedFinishedItems = useMemo(
    () =>
      computeDisplayedFinishedItems({
        rows,
        items,
        shiftItemTotals,
        manualItemKeys,
      }),
    [rows, items, shiftItemTotals, manualItemKeys]
  );

  const availableToAddItems = useMemo(() => {
    const presentKeys = new Set(displayedFinishedItems.map((d) => d.itemKey));
    return uniqueItems.filter((it) => {
      const k = buildCanonicalItemKey(it.itemCode, it.itemName);
      return k && !presentKeys.has(k);
    });
  }, [displayedFinishedItems, uniqueItems]);

  const handleUpdateFinishedItem = (
    itemKey: string,
    field: "totalProduction" | "remarks",
    value: string | number
  ) => {
    if (isReadOnly || !onShiftItemTotalsChange) return;
    const currentList = shiftItemTotals || [];
    let found = false;
    const nextList: ShiftItemProductionRow[] = currentList.map((row) => {
      const k = row.itemKey || buildCanonicalItemKey(row.itemCode, row.itemName);
      if (k === itemKey) {
        found = true;
        return {
          ...row,
          [field]:
            field === "totalProduction"
              ? Math.max(0, parseInt(String(value), 10) || 0)
              : String(value),
        };
      }
      return row;
    });

    if (!found) {
      const dItem = displayedFinishedItems.find((d) => d.itemKey === itemKey);
      nextList.push({
        date: selectedDate,
        shift: selectedShift,
        line: selectedLine,
        itemKey,
        itemId: dItem?.itemId || null,
        itemCode: dItem?.itemCode || "",
        itemName: dItem?.itemName || "",
        totalProduction:
          field === "totalProduction"
            ? Math.max(0, parseInt(String(value), 10) || 0)
            : 0,
        remarks: field === "remarks" ? String(value) : "",
      });
    }

    onShiftItemTotalsChange(nextList);
  };

  const handleAddManualItem = (itemId: string) => {
    if (isReadOnly) return;
    const match = items.find((it) => it.id === itemId);
    if (!match) return;
    const key = buildCanonicalItemKey(match.itemCode, match.itemName);
    if (!key) return;
    setManualItemKeys((prev) => (prev.includes(key) ? prev : [...prev, key]));
  };

  const handleRemoveManualItem = (itemKey: string) => {
    if (isReadOnly) return;
    setManualItemKeys((prev) => prev.filter((k) => k !== itemKey));
    if (onShiftItemTotalsChange && shiftItemTotals) {
      const nextList = shiftItemTotals.filter((row) => {
        const k = row.itemKey || buildCanonicalItemKey(row.itemCode, row.itemName);
        return k !== itemKey;
      });
      onShiftItemTotalsChange(nextList);
    }
  };

  const totalFinishedPcsThisShift = useMemo(
    () =>
      displayedFinishedItems.reduce(
        (sum, item) => sum + (Number(item.totalProduction) || 0),
        0
      ),
    [displayedFinishedItems]
  );

  return (
    <div
      className={`bg-white rounded-lg border-2 border-teal-300 border-t-4 border-t-teal-600 shadow-2xs overflow-hidden ${className}`}
    >
      {/* Header Strip */}
      <div className="bg-teal-950 text-white px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded bg-teal-900 border border-teal-500/60 flex items-center justify-center text-teal-300 font-bold text-sm shrink-0">
            <Package className="w-4 h-4" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-sm font-bold tracking-tight text-white">
                {title}
              </h3>
              <span className="text-[10px] font-bold uppercase tracking-wider bg-teal-900 text-teal-200 border border-teal-500/40 px-2 py-0.5 rounded">
                {badgeText}
              </span>
              {displayedFinishedItems.some((it) => it.totalProduction <= 0) && (
                <span className="text-[10px] font-bold uppercase tracking-wider bg-amber-500/20 text-amber-200 border border-amber-400/50 px-2 py-0.5 rounded">
                  {displayedFinishedItems.filter((it) => it.totalProduction <= 0).length} Pending Entry
                </span>
              )}
            </div>
            <p className="text-[11px] text-teal-200/80 mt-0.5">{subtitle}</p>
          </div>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          {headerExtraAction}

          {/* Quick Add Product Dropdown */}
          {!isReadOnly && availableToAddItems.length > 0 && (
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] text-slate-400 font-medium">
                Add Item:
              </span>
              <select
                value=""
                onChange={(e) => {
                  if (e.target.value) handleAddManualItem(e.target.value);
                }}
                className="min-h-[44px] md:min-h-0 bg-slate-800 border border-slate-700 text-white text-base md:text-xs rounded px-2.5 py-1.5 focus:outline-none focus:border-emerald-500 cursor-pointer"
              >
                <option value="" disabled>
                  + Add Item to Shift...
                </option>
                {availableToAddItems.map((it) => (
                  <option key={it.id} value={it.id}>
                    {it.itemCode ? `[${it.itemCode}] ` : ""}
                    {it.itemName}
                  </option>
                ))}
              </select>
            </div>
          )}

          {!isReadOnly && onSave && (
            <button
              type="button"
              onClick={onSave}
              disabled={isSaving}
              className={`px-3.5 py-1.5 text-xs font-bold rounded flex items-center gap-1.5 transition-colors shadow-xs cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed ${
                saveButtonHasWarning
                  ? "bg-rose-600 hover:bg-rose-700 text-white"
                  : "bg-emerald-600 hover:bg-emerald-500 text-slate-950"
              }`}
            >
              <span>{isSaving ? "Saving to Cloud..." : saveButtonLabel}</span>
            </button>
          )}
        </div>
      </div>

      {/* Table */}
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="bg-teal-50/90 border-b border-teal-200 text-teal-950 font-bold uppercase tracking-wider text-[11px]">
              <th className="py-2.5 px-3">Item Code &amp; Name</th>
              <th className="py-2.5 px-3">Machine Ops Logged (Reference Only)</th>
              <th className="py-2.5 px-3 w-48 text-right">
                Total Production (Pre-QC Pcs)
              </th>
              <th className="py-2.5 px-3 w-64">Remarks (Optional)</th>
              {!isReadOnly && (
                <th className="py-2.5 px-3 w-16 text-center">Action</th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {displayedFinishedItems.length === 0 ? (
              <tr>
                <td
                  colSpan={isReadOnly ? 4 : 5}
                  className="py-8 text-center text-slate-500 italic"
                >
                  No products assigned to machine rows yet. Assign an item to a
                  machine or use &apos;+ Add Item&apos; above.
                </td>
              </tr>
            ) : (
              displayedFinishedItems.map((item) => {
                const isMissingQty = (Number(item.totalProduction) || 0) <= 0;
                return (
                <tr
                  key={item.itemKey}
                  className={`transition-colors ${
                    isMissingQty
                      ? "bg-amber-50/45 hover:bg-amber-50/75"
                      : "hover:bg-teal-50/30"
                  }`}
                >
                  {/* Item Code & Name */}
                  <td className="py-2.5 px-3">
                    <div className="flex items-center gap-2 flex-wrap">
                      {item.itemCode && (
                        <span className="font-mono font-bold text-slate-700 bg-slate-100 border border-slate-200 px-1.5 py-0.5 rounded text-[11px]">
                          {item.itemCode}
                        </span>
                      )}
                      <span className="font-semibold text-slate-900">
                        {item.itemName}
                      </span>
                      {!item.hasMachineRows && (
                        <span className="text-[10px] font-bold uppercase tracking-wider bg-amber-100 text-amber-800 border border-amber-300 px-1.5 py-0.2 rounded">
                          Manual
                        </span>
                      )}
                      {isMissingQty && (
                        <span className="text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300 px-1.5 py-0.2 rounded">
                          Pending Qty
                        </span>
                      )}
                    </div>
                  </td>

                  {/* Machine Ops Logged */}
                  <td className="py-2.5 px-3">
                    {item.opsSummary.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {item.opsSummary.map((op, idx) => (
                          <span
                            key={idx}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-700 text-[11px] font-mono"
                          >
                            <strong className="text-slate-900">{op.op}:</strong>{" "}
                            <span>{op.totalAct.toLocaleString()} pcs</span>
                          </span>
                        ))}
                      </div>
                    ) : (
                      <span className="text-slate-400 text-[11px] italic">
                        No machine operations logged on this shift
                      </span>
                    )}
                  </td>

                  {/* Total Production (Pre-QC Pcs) Input */}
                  <td className="py-2 px-3 text-right">
                    <div className="flex items-center justify-end gap-1.5">
                      <input
                        type="number"
                        min="0"
                        step="1"
                        inputMode="numeric"
                        pattern="[0-9]*"
                        disabled={isReadOnly}
                        value={
                          item.totalProduction > 0 ? item.totalProduction : ""
                        }
                        placeholder="0"
                        onChange={(e) =>
                          handleUpdateFinishedItem(
                            item.itemKey,
                            "totalProduction",
                            e.target.value
                          )
                        }
                        className={`w-36 min-h-[44px] md:min-h-0 text-right font-mono font-bold text-base md:text-sm px-2.5 py-1 rounded border focus:bg-white text-slate-900 focus:outline-none disabled:bg-slate-100 disabled:text-slate-500 ${
                          isMissingQty && !isReadOnly
                            ? "border-amber-400 bg-amber-50/80 focus:border-amber-600 ring-1 ring-amber-200"
                            : "border-teal-400 bg-emerald-50/40 focus:border-teal-600"
                        }`}
                      />
                      <span className="text-[11px] font-medium text-slate-500 w-7 text-left">
                        pcs
                      </span>
                    </div>
                  </td>

                  {/* Remarks Input */}
                  <td className="py-2 px-3">
                    <input
                      type="text"
                      inputMode="text"
                      enterKeyHint="done"
                      disabled={isReadOnly}
                      value={item.remarks || ""}
                      placeholder="e.g. Packed for dispatch"
                      onChange={(e) =>
                        handleUpdateFinishedItem(
                          item.itemKey,
                          "remarks",
                          e.target.value
                        )
                      }
                      className="w-full min-h-[44px] md:min-h-0 text-base md:text-xs px-2.5 py-1 rounded border border-slate-200 focus:border-slate-600 bg-slate-50 focus:bg-white text-slate-800 focus:outline-none disabled:bg-slate-100 disabled:text-slate-500"
                    />
                  </td>

                  {/* Action (Remove manual item only) */}
                  {!isReadOnly && (
                    <td className="py-2 px-3 text-center">
                      {!item.hasMachineRows ? (
                        <button
                          type="button"
                          onClick={() => handleRemoveManualItem(item.itemKey)}
                          title="Remove manual item from finished list"
                          className="text-slate-400 hover:text-rose-600 p-1 rounded hover:bg-rose-50 transition-colors cursor-pointer"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      ) : (
                        <span
                          className="text-[10px] text-slate-400 font-mono"
                          title="Derived from shift machine row"
                        >
                          —
                        </span>
                      )}
                    </td>
                  )}
                </tr>
                );
              })
            )}
          </tbody>
          <tfoot className="bg-slate-50 border-t-2 border-slate-300 font-bold text-xs">
            <tr>
              <td colSpan={2} className="py-2.5 px-3 text-slate-700">
                Total Finished Pcs This Shift:
              </td>
              <td className="py-2.5 px-3 text-right font-mono text-sm text-emerald-700 font-black">
                {totalFinishedPcsThisShift.toLocaleString()} pcs
              </td>
              <td
                colSpan={isReadOnly ? 1 : 2}
                className="py-2.5 px-3 text-slate-500 text-[11px] font-normal"
              >
                Authoritative Pre-QC count for {selectedLine} · {selectedShift}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
};
