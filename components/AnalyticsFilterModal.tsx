"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Cpu,
  Filter,
  Layers,
  Package,
  Clock,
  Search,
  X,
} from "lucide-react";
import { ItemGroup } from "@/types";
import { ItemGroupChecklist } from "@/components/ItemGroupFilterControl";
import { matchesSelectedItemGroups } from "@/lib/itemKey";

export interface AnalyticsFilterOptionItem {
  itemKey: string;
  itemName: string;
  itemCode?: string;
  itemGroupId?: number | null;
  hasData?: boolean;
  runsCount?: number;
}

export interface AnalyticsFilterOptionMachine {
  id: string;
  name: string;
  line: string;
  isTemp?: boolean;
}

interface AnalyticsFilterModalProps {
  isOpen: boolean;
  onClose: () => void;
  availableLines: string[];
  availableShifts: string[];
  itemGroups?: ItemGroup[];
  itemCountByGroupKey?: Record<string, number>;
  availableItems: AnalyticsFilterOptionItem[];
  availableMachines: AnalyticsFilterOptionMachine[];
  selectedLines: string[];
  selectedShifts: string[];
  selectedGroupKeys?: string[];
  selectedItemKeys: string[];
  selectedMachineIds: string[];
  onApply: (filters: {
    lines: string[];
    shifts: string[];
    groupKeys: string[];
    itemKeys: string[];
    machineIds: string[];
  }) => void;
}

function getShortShiftDisplay(shift: string): string {
  const s = (shift || "").trim();
  if (/^shift\s*a\b/i.test(s)) return "Shift A";
  if (/^shift\s*b\b/i.test(s)) return "Shift B";
  if (/^shift\s*c\b/i.test(s)) return "Shift C";
  const paren = s.indexOf("(");
  return paren > 0 ? s.slice(0, paren).trim() : s;
}

export const AnalyticsFilterModal: React.FC<AnalyticsFilterModalProps> = ({
  isOpen,
  onClose,
  availableLines,
  availableShifts,
  itemGroups = [],
  itemCountByGroupKey,
  availableItems,
  availableMachines,
  selectedLines,
  selectedShifts,
  selectedGroupKeys = [],
  selectedItemKeys,
  selectedMachineIds,
  onApply,
}) => {
  const [draftLines, setDraftLines] = useState<string[]>(selectedLines);
  const [draftShifts, setDraftShifts] = useState<string[]>(selectedShifts);
  const [draftGroupKeys, setDraftGroupKeys] =
    useState<string[]>(selectedGroupKeys);
  const [draftItemKeys, setDraftItemKeys] =
    useState<string[]>(selectedItemKeys);
  const [draftMachineIds, setDraftMachineIds] =
    useState<string[]>(selectedMachineIds);
  const [itemSearch, setItemSearch] = useState<string>("");
  const [showMachines, setShowMachines] = useState<boolean>(
    selectedMachineIds.length > 0
  );

  // Sync fresh draft state only when modal opens
  useEffect(() => {
    if (!isOpen) return;
    setDraftLines(selectedLines);
    setDraftShifts(selectedShifts);
    setDraftGroupKeys(selectedGroupKeys);
    setDraftItemKeys(selectedItemKeys);
    setDraftMachineIds(selectedMachineIds);
    setItemSearch("");
    setShowMachines(selectedMachineIds.length > 0);
  }, [
    isOpen,
    selectedLines,
    selectedShifts,
    selectedGroupKeys,
    selectedItemKeys,
    selectedMachineIds,
  ]);

  // Close cleanly on Escape
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose]);

  const toggleValue = (
    setter: React.Dispatch<React.SetStateAction<string[]>>,
    val: string
  ) => {
    setter((prev) =>
      prev.includes(val) ? prev.filter((x) => x !== val) : [...prev, val]
    );
  };

  const filteredItems = useMemo(() => {
    const q = itemSearch.trim().toLowerCase();
    const scoped =
      draftGroupKeys.length > 0
        ? availableItems.filter((it) =>
            matchesSelectedItemGroups(it.itemGroupId, draftGroupKeys)
          )
        : availableItems;
    const sorted = [...scoped].sort((a, b) => {
      if (Boolean(a.hasData) !== Boolean(b.hasData)) {
        return a.hasData ? -1 : 1;
      }
      return a.itemName.localeCompare(b.itemName);
    });
    if (!q) return sorted;
    return sorted.filter(
      (it) =>
        it.itemName.toLowerCase().includes(q) ||
        (it.itemCode || "").toLowerCase().includes(q) ||
        it.itemKey.toLowerCase().includes(q)
    );
  }, [availableItems, itemSearch, draftGroupKeys]);

  if (!isOpen) return null;

  const draftCount =
    draftLines.length +
    draftShifts.length +
    draftGroupKeys.length +
    draftItemKeys.length +
    draftMachineIds.length;

  const handleResetAll = () => {
    setDraftLines([]);
    setDraftShifts([]);
    setDraftGroupKeys([]);
    setDraftItemKeys([]);
    setDraftMachineIds([]);
  };

  const handleApply = () => {
    onApply({
      lines: draftLines,
      shifts: draftShifts,
      groupKeys: draftGroupKeys,
      itemKeys: draftItemKeys,
      machineIds: draftMachineIds,
    });
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px] flex items-end md:items-center justify-center p-0 md:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="analytics-filter-modal-title"
      onClick={onClose}
    >
      <div
        className="bg-white w-full h-full md:h-auto md:max-h-[88vh] md:max-w-xl md:rounded-2xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 bg-white border-b border-slate-200 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center">
              <Filter className="w-4 h-4 text-slate-700" />
            </div>
            <div>
              <h2
                id="analytics-filter-modal-title"
                className="text-base font-bold text-slate-900"
              >
                Filter Analytics
              </h2>
              <p className="text-xs text-slate-500">
                Select one or more options, or leave empty to view all data.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close filters"
            className="p-2 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Multi-Select Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-6">
          {/* Section 1: Lines */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-700">
                <Layers className="w-3.5 h-3.5 text-slate-400" />
                <span>Production Lines</span>
                {draftLines.length > 0 && (
                  <span className="px-2 py-0.5 rounded-full bg-slate-900 text-white text-[10px] font-bold">
                    {draftLines.length} selected
                  </span>
                )}
              </div>
              {draftLines.length > 0 && (
                <button
                  type="button"
                  onClick={() => setDraftLines([])}
                  className="text-xs font-semibold text-blue-600 hover:text-blue-800 cursor-pointer"
                >
                  All
                </button>
              )}
            </div>

            <div className="flex flex-wrap gap-2">
              {availableLines.map((line) => {
                const selected = draftLines.includes(line);
                return (
                  <button
                    key={line}
                    type="button"
                    onClick={() => toggleValue(setDraftLines, line)}
                    className={`min-h-[42px] px-3.5 py-2 rounded-xl border text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                      selected
                        ? "bg-slate-900 border-slate-900 text-white shadow-2xs"
                        : "bg-white border-slate-300 text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    {selected && <Check className="w-3.5 h-3.5 text-emerald-400" />}
                    <span>{line}</span>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Section 2: Shifts */}
          <section className="space-y-2.5 pt-2 border-t border-slate-100">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-700">
                <Clock className="w-3.5 h-3.5 text-slate-400" />
                <span>Shifts</span>
                {draftShifts.length > 0 && (
                  <span className="px-2 py-0.5 rounded-full bg-slate-900 text-white text-[10px] font-bold">
                    {draftShifts.length} selected
                  </span>
                )}
              </div>
              {draftShifts.length > 0 && (
                <button
                  type="button"
                  onClick={() => setDraftShifts([])}
                  className="text-xs font-semibold text-blue-600 hover:text-blue-800 cursor-pointer"
                >
                  All
                </button>
              )}
            </div>

            <div className="flex flex-wrap gap-2">
              {availableShifts.map((shift) => {
                const selected = draftShifts.includes(shift);
                return (
                  <button
                    key={shift}
                    type="button"
                    title={shift}
                    onClick={() => toggleValue(setDraftShifts, shift)}
                    className={`min-h-[42px] px-3.5 py-2 rounded-xl border text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                      selected
                        ? "bg-slate-900 border-slate-900 text-white shadow-2xs"
                        : "bg-white border-slate-300 text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    {selected && <Check className="w-3.5 h-3.5 text-emerald-400" />}
                    <span>{getShortShiftDisplay(shift)}</span>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Section 2b: Item Groups (Checkboxes + 1-click Only + Ungrouped) */}
          <section className="pt-2 border-t border-slate-100">
            <ItemGroupChecklist
              itemGroups={itemGroups}
              selectedKeys={draftGroupKeys}
              onChange={setDraftGroupKeys}
              itemCountByGroupKey={itemCountByGroupKey}
            />
          </section>

          {/* Section 3: Items (Multi-Select with Search Inside Modal) */}
          <section className="space-y-2.5 pt-2 border-t border-slate-100">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-700">
                <Package className="w-3.5 h-3.5 text-slate-400" />
                <span>Items</span>
                {draftItemKeys.length > 0 && (
                  <span className="px-2 py-0.5 rounded-full bg-slate-900 text-white text-[10px] font-bold">
                    {draftItemKeys.length} selected
                  </span>
                )}
              </div>
              {draftItemKeys.length > 0 && (
                <button
                  type="button"
                  onClick={() => setDraftItemKeys([])}
                  className="text-xs font-semibold text-blue-600 hover:text-blue-800 cursor-pointer"
                >
                  All
                </button>
              )}
            </div>

            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                inputMode="search"
                value={itemSearch}
                onChange={(e) => setItemSearch(e.target.value)}
                placeholder="Find item..."
                className="w-full min-h-[42px] pl-9 pr-3 py-2 text-base md:text-sm bg-slate-50 border border-slate-200 rounded-xl text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-slate-500"
              />
            </div>

            <div className="max-h-56 overflow-y-auto pr-1 grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              {filteredItems.length === 0 ? (
                <div className="col-span-full py-6 text-center text-xs text-slate-400">
                  No matching items found.
                </div>
              ) : (
                filteredItems.map((it) => {
                  const selected = draftItemKeys.includes(it.itemKey);
                  return (
                    <button
                      key={it.itemKey}
                      type="button"
                      onClick={() => toggleValue(setDraftItemKeys, it.itemKey)}
                      className={`min-h-[42px] px-3 py-2 rounded-xl border text-left flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                        selected
                          ? "bg-slate-900 border-slate-900 text-white"
                          : "bg-white border-slate-200 text-slate-800 hover:bg-slate-50"
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold truncate">
                          {it.itemName}
                        </div>
                        {it.itemCode &&
                          it.itemCode.toLowerCase() !==
                            it.itemName.toLowerCase() && (
                            <div
                              className={`text-[10px] font-mono truncate ${
                                selected ? "text-slate-300" : "text-slate-400"
                              }`}
                            >
                              {it.itemCode}
                            </div>
                          )}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {it.hasData && (
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold ${
                              selected
                                ? "bg-slate-700 text-slate-200"
                                : "bg-slate-100 text-slate-600"
                            }`}
                          >
                            {it.runsCount || 1}
                          </span>
                        )}
                        <span
                          className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                            selected
                              ? "bg-emerald-500 border-emerald-500 text-slate-950"
                              : "border-slate-300 bg-white"
                          }`}
                        >
                          {selected && <Check className="w-3 h-3 stroke-[3]" />}
                        </span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </section>

          {/* Section 4: Specific Machines (Optional, Collapsed by Default) */}
          <section className="pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setShowMachines((v) => !v)}
              className="w-full py-1.5 flex items-center justify-between text-left cursor-pointer"
            >
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-700">
                <Cpu className="w-3.5 h-3.5 text-slate-400" />
                <span>Filter Specific Machines (Optional)</span>
                {draftMachineIds.length > 0 && (
                  <span className="px-2 py-0.5 rounded-full bg-slate-900 text-white text-[10px] font-bold">
                    {draftMachineIds.length} selected
                  </span>
                )}
              </div>
              <span className="text-slate-500">
                {showMachines ? (
                  <ChevronUp className="w-4 h-4" />
                ) : (
                  <ChevronDown className="w-4 h-4" />
                )}
              </span>
            </button>

            {showMachines && (
              <div className="mt-2.5 space-y-2">
                {draftMachineIds.length > 0 && (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => setDraftMachineIds([])}
                      className="text-xs font-semibold text-blue-600 hover:text-blue-800 cursor-pointer"
                    >
                      All Machines
                    </button>
                  </div>
                )}
                <div className="max-h-48 overflow-y-auto pr-1 grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  {availableMachines.map((m) => {
                    const selected = draftMachineIds.includes(m.id);
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => toggleValue(setDraftMachineIds, m.id)}
                        className={`min-h-[40px] px-3 py-1.5 rounded-xl border text-left flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                          selected
                            ? "bg-slate-900 border-slate-900 text-white"
                            : "bg-white border-slate-200 text-slate-800 hover:bg-slate-50"
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-semibold truncate">
                            {m.name}
                          </div>
                          <div
                            className={`text-[10px] ${
                              selected ? "text-slate-300" : "text-slate-400"
                            }`}
                          >
                            {m.line}
                            {m.isTemp ? " · TEMP" : ""}
                          </div>
                        </div>
                        <span
                          className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                            selected
                              ? "bg-emerald-500 border-emerald-500 text-slate-950"
                              : "border-slate-300 bg-white"
                          }`}
                        >
                          {selected && <Check className="w-3 h-3 stroke-[3]" />}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </section>
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))] bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-3 shrink-0">
          <button
            type="button"
            onClick={handleResetAll}
            disabled={draftCount === 0}
            className="text-xs font-semibold text-slate-600 hover:text-slate-900 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
          >
            Reset All
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[42px] px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-bold transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleApply}
              className="min-h-[42px] px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold transition-colors shadow-xs cursor-pointer"
            >
              {draftCount > 0
                ? `Apply Filters (${draftCount})`
                : "Show All Data"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
