"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Layers, Search, X } from "lucide-react";
import { ItemGroup } from "@/types";
import {
  getGroupFilterButtonLabel,
  UNGROUPED_GROUP_KEY,
} from "@/lib/itemKey";

export interface ItemGroupChecklistProps {
  itemGroups: ItemGroup[];
  selectedKeys: string[];
  onChange: (nextKeys: string[]) => void;
  itemCountByGroupKey?: Record<string, number>;
  showSearch?: boolean;
  onAfterOnlySelect?: () => void;
}

export const ItemGroupChecklist: React.FC<ItemGroupChecklistProps> = ({
  itemGroups,
  selectedKeys,
  onChange,
  itemCountByGroupKey,
  showSearch,
  onAfterOnlySelect,
}) => {
  const [query, setQuery] = useState<string>("");
  const shouldShowSearch = showSearch ?? itemGroups.length > 6;

  const sortedGroups = useMemo(() => {
    const base = [...(itemGroups || [])].sort((a, b) =>
      a.name.localeCompare(b.name)
    );
    const q = query.trim().toLowerCase();
    if (!q) return base;
    return base.filter(
      (g) =>
        g.name.toLowerCase().includes(q) ||
        (g.clientName || "").toLowerCase().includes(q)
    );
  }, [itemGroups, query]);

  const ungroupedCount = itemCountByGroupKey?.[UNGROUPED_GROUP_KEY];
  const ungroupedMatchesQuery =
    !query.trim() || "ungrouped".includes(query.trim().toLowerCase());
  const showUngroupedRow =
    ungroupedMatchesQuery &&
    (itemCountByGroupKey === undefined ||
      (ungroupedCount ?? 0) > 0 ||
      selectedKeys.includes(UNGROUPED_GROUP_KEY));

  const toggleKey = (key: string) => {
    if (selectedKeys.includes(key)) {
      onChange(selectedKeys.filter((k) => k !== key));
    } else {
      onChange([...selectedKeys, key]);
    }
  };

  const selectOnly = (e: React.MouseEvent, key: string) => {
    e.preventDefault();
    e.stopPropagation();
    onChange([key]);
    onAfterOnlySelect?.();
  };

  return (
    <div className="space-y-2">
      {/* Header Bar */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-700">
          <Layers className="w-3.5 h-3.5 text-indigo-500" />
          <span>Item Groups</span>
          {selectedKeys.length > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-indigo-700 text-white text-[10px] font-bold">
              {selectedKeys.length} selected
            </span>
          )}
        </div>
        {selectedKeys.length > 0 && (
          <button
            type="button"
            onClick={() => onChange([])}
            className="text-xs font-semibold text-blue-600 hover:text-blue-800 cursor-pointer"
          >
            Show All
          </button>
        )}
      </div>

      {/* Optional Quick Search */}
      {shouldShowSearch && (
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            inputMode="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search item groups..."
            className="w-full min-h-[38px] md:min-h-0 pl-8 pr-3 py-1.5 text-sm md:text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:bg-white focus:border-slate-700 focus:outline-none"
          />
        </div>
      )}

      {/* Checklist Rows */}
      <div className="max-h-64 overflow-y-auto divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
        {sortedGroups.map((group) => {
          const key = String(group.id);
          const checked = selectedKeys.includes(key);
          const itemCount = itemCountByGroupKey?.[key];
          const subtitleParts: string[] = [];
          if (group.clientName?.trim()) subtitleParts.push(group.clientName.trim());
          if (typeof itemCount === "number") {
            subtitleParts.push(
              `${itemCount} ${itemCount === 1 ? "item" : "items"}`
            );
          }
          if (group.orderQty > 0) {
            subtitleParts.push(`Order ${group.orderQty.toLocaleString()}`);
          }

          return (
            <div
              key={key}
              onClick={() => toggleKey(key)}
              role="checkbox"
              aria-checked={checked}
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === " " || e.key === "Enter") {
                  e.preventDefault();
                  toggleKey(key);
                }
              }}
              className={`min-h-[42px] px-2.5 py-1.5 flex items-center justify-between gap-2 cursor-pointer select-none transition-colors ${
                checked ? "bg-indigo-50/60" : "hover:bg-slate-50"
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleKey(key)}
                  onClick={(e) => e.stopPropagation()}
                  className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600 shrink-0 cursor-pointer"
                />
                <div className="min-w-0">
                  <div className="text-xs font-bold text-slate-900 truncate">
                    {group.name}
                  </div>
                  {subtitleParts.length > 0 && (
                    <div className="text-[11px] text-slate-500 truncate">
                      {subtitleParts.join(" · ")}
                    </div>
                  )}
                </div>
              </div>

              <button
                type="button"
                onClick={(e) => selectOnly(e, key)}
                className="text-xs font-medium text-blue-600 hover:bg-blue-50 px-2 py-1 rounded shrink-0 cursor-pointer transition-colors"
                title={`View only ${group.name}`}
              >
                Only
              </button>
            </div>
          );
        })}

        {showUngroupedRow && (
          <div
            onClick={() => toggleKey(UNGROUPED_GROUP_KEY)}
            role="checkbox"
            aria-checked={selectedKeys.includes(UNGROUPED_GROUP_KEY)}
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === " " || e.key === "Enter") {
                e.preventDefault();
                toggleKey(UNGROUPED_GROUP_KEY);
              }
            }}
            className={`min-h-[42px] px-2.5 py-1.5 flex items-center justify-between gap-2 cursor-pointer select-none transition-colors ${
              selectedKeys.includes(UNGROUPED_GROUP_KEY)
                ? "bg-indigo-50/60"
                : "hover:bg-slate-50"
            }`}
          >
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              <input
                type="checkbox"
                checked={selectedKeys.includes(UNGROUPED_GROUP_KEY)}
                onChange={() => toggleKey(UNGROUPED_GROUP_KEY)}
                onClick={(e) => e.stopPropagation()}
                className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600 shrink-0 cursor-pointer"
              />
              <div className="min-w-0">
                <div className="text-xs font-bold text-slate-700 truncate">
                  Ungrouped
                </div>
                {typeof ungroupedCount === "number" && (
                  <div className="text-[11px] text-slate-400">
                    {ungroupedCount}{" "}
                    {ungroupedCount === 1 ? "item" : "items"}
                  </div>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={(e) => selectOnly(e, UNGROUPED_GROUP_KEY)}
              className="text-xs font-medium text-blue-600 hover:bg-blue-50 px-2 py-1 rounded shrink-0 cursor-pointer transition-colors"
              title="View only Ungrouped items"
            >
              Only
            </button>
          </div>
        )}

        {sortedGroups.length === 0 && !showUngroupedRow && (
          <div className="px-3 py-4 text-center text-xs text-slate-400">
            No matching item groups.
          </div>
        )}
      </div>
    </div>
  );
};

export interface ItemGroupFilterPopoverProps {
  itemGroups: ItemGroup[];
  selectedKeys: string[];
  onChange: (nextKeys: string[]) => void;
  itemCountByGroupKey?: Record<string, number>;
  align?: "left" | "right";
  className?: string;
}

export const ItemGroupFilterPopover: React.FC<ItemGroupFilterPopoverProps> = ({
  itemGroups,
  selectedKeys,
  onChange,
  itemCountByGroupKey,
  align = "right",
  className = "",
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setIsOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [isOpen]);

  const label = getGroupFilterButtonLabel(selectedKeys, itemGroups);
  const isFiltered = selectedKeys.length > 0;

  return (
    <div className={`relative ${className}`} ref={containerRef}>
      <div
        className={`inline-flex items-center rounded-lg border transition-colors ${
          isFiltered
            ? "bg-indigo-50 border-indigo-300 text-indigo-900 shadow-2xs"
            : isOpen
              ? "bg-slate-900 border-slate-900 text-white shadow-2xs"
              : "bg-white border-slate-300 text-slate-700 hover:bg-slate-50"
        }`}
      >
        <button
          type="button"
          onClick={() => setIsOpen((v) => !v)}
          aria-expanded={isOpen}
          className="min-h-[38px] md:min-h-[36px] px-3 py-1.5 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
        >
          <Layers className="w-3.5 h-3.5 shrink-0" />
          <span className="max-w-[160px] truncate">{label}</span>
          <ChevronDown
            className={`w-3.5 h-3.5 shrink-0 transition-transform ${
              isOpen ? "rotate-180" : ""
            }`}
          />
        </button>

        {isFiltered && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onChange([]);
            }}
            className="min-h-[38px] md:min-h-[36px] px-2 border-l border-indigo-200 text-indigo-600 hover:text-indigo-900 hover:bg-indigo-100/70 rounded-r-lg cursor-pointer"
            title="Clear group filter"
            aria-label="Clear group filter"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {isOpen && (
        <div
          className={`absolute ${
            align === "left" ? "left-0" : "right-0"
          } mt-1.5 w-72 sm:w-80 rounded-xl border border-slate-200 bg-white shadow-xl p-3 z-40`}
        >
          <ItemGroupChecklist
            itemGroups={itemGroups}
            selectedKeys={selectedKeys}
            onChange={onChange}
            itemCountByGroupKey={itemCountByGroupKey}
          />
        </div>
      )}
    </div>
  );
};
