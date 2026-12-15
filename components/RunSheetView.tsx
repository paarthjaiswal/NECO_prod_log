"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowLeft,
  Calendar,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Edit3,
  FileSpreadsheet,
  Filter,
  History,
  Layers,
  RotateCcw,
  Save,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import {
  ItemGroup,
  ItemMaster,
  RunSheetDayCell,
  RunSheetItemRow,
  RunSheetMonthData,
  RunSheetRawMonthPayload,
} from "@/types";
import { buildCanonicalItemKey } from "@/services/storageService";
import {
  buildCanonicalItemLookup,
  getItemGroupDisplayLabel,
  getItemGroupKey,
  matchesSelectedItemGroups,
  resolveCanonicalItem,
} from "@/lib/itemKey";
import { ItemGroupFilterPopover } from "@/components/ItemGroupFilterControl";
import {
  carryOverPreviousMonthStock,
  getMonthlyRunSheet,
  saveRunSheetUpdates,
} from "@/actions/runSheetActions";
import { useDashboardShell } from "@/components/DashboardShellContext";
import { useFeedback } from "@/context/FeedbackContext";
import { ROUTES } from "@/lib/routes";
import { formatDisplayDate } from "@/lib/dateFormat";
import { Spinner } from "@/components/LoadingIndicators";

interface RunSheetViewProps {
  initialRaw: RunSheetRawMonthPayload;
  initialTodayIst: string;
}

type DayWindowMode = "full" | "to_today" | "first_half" | "second_half";

function shiftMonthKey(monthKey: string, deltaMonths: number): string {
  const parts = monthKey.split("-").map(Number);
  if (parts.length !== 2 || parts.some((n) => isNaN(n))) return monthKey;
  const d = new Date(Date.UTC(parts[0], parts[1] - 1 + deltaMonths, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function formatDayShort(isoDate: string): { dayNum: string; monShort: string } {
  const parts = isoDate.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => isNaN(n))) {
    return { dayNum: isoDate, monShort: "" };
  }
  const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  return {
    dayNum: String(parts[2]).padStart(2, "0"),
    monShort: d.toLocaleString("en-US", { month: "short", timeZone: "UTC" }),
  };
}

function formatMonthTitle(monthKey: string): string {
  const parts = monthKey.split("-").map(Number);
  if (parts.length !== 2 || parts.some((n) => isNaN(n))) return monthKey;
  const d = new Date(Date.UTC(parts[0], parts[1] - 1, 1));
  return d.toLocaleString("en-US", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

function formatShortShift(shift: string): string {
  const s = (shift || "").trim();
  if (/^shift\s*a\b/i.test(s)) return "Shift A";
  if (/^shift\s*b\b/i.test(s)) return "Shift B";
  if (/^shift\s*c\b/i.test(s)) return "Shift C";
  const paren = s.indexOf("(");
  return paren > 0 ? s.slice(0, paren).trim() : s;
}

function formatCompactLine(line: string): string {
  const m = /^line\s*(\d+)/i.exec((line || "").trim());
  return m ? `L${m[1]}` : (line || "").trim();
}

function formatCompactShift(shift: string): string {
  const s = (shift || "").trim();
  const m = /^shift\s*([a-z0-9]+)/i.exec(s);
  return m ? m[1].toUpperCase() : formatShortShift(s);
}

export const RunSheetView: React.FC<RunSheetViewProps> = ({
  initialRaw,
  initialTodayIst,
}) => {
  const { masterData, isPwaMode } = useDashboardShell();
  const { runWithFeedback, setSourceLoading, notifyError, notifySuccess } = useFeedback();

  const [raw, setRaw] = useState<RunSheetRawMonthPayload>(initialRaw);
  const [monthKey, setMonthKey] = useState<string>(initialRaw.monthKey);
  const [dayWindow, setDayWindow] = useState<DayWindowMode>("full");
  const [itemSearch, setItemSearch] = useState<string>("");
  const [selectedGroupKeys, setSelectedGroupKeys] = useState<string[]>([]);
  const [groupByItemGroup, setGroupByItemGroup] = useState<boolean>(false);
  const [activeItemsOnly, setActiveItemsOnly] = useState<boolean>(false);
  const [showDailyStock, setShowDailyStock] = useState<boolean>(false);
  const [isEditMode, setIsEditMode] = useState<boolean>(false);
  const [isMobileFiltersOpen, setIsMobileFiltersOpen] =
    useState<boolean>(false);
  const [isLoadingMonth, setIsLoadingMonth] = useState<boolean>(false);
  const [isSavingSheet, setIsSavingSheet] = useState<boolean>(false);
  const inFlightMonthRef = useRef<string>("");

  useEffect(() => {
    setSourceLoading("runSheet", isLoadingMonth);
    return () => setSourceLoading("runSheet", false);
  }, [isLoadingMonth, setSourceLoading]);

  // Draft edits keyed by canonical itemKey and `${itemKey}__${date}`
  const [openingDrafts, setOpeningDrafts] = useState<Record<string, number>>(
    {}
  );
  const [dispatchDrafts, setDispatchDrafts] = useState<Record<string, number>>(
    {}
  );

  // Mobile card expansion state
  const [expandedItems, setExpandedItems] = useState<Set<string>>(
    () => new Set()
  );
  const [showAllDaysForItem, setShowAllDaysForItem] = useState<Set<string>>(
    () => new Set()
  );

  const currentIstMonth = initialTodayIst.slice(0, 7);
  const isCurrentMonth = monthKey === currentIstMonth;

  const dirtyOpeningKeys = useMemo(
    () =>
      Object.keys(openingDrafts).filter(
        (key) => openingDrafts[key] !== (raw.openingStockByItem[key] ?? 0)
      ),
    [openingDrafts, raw.openingStockByItem]
  );

  const dirtyDispatchKeys = useMemo(
    () =>
      Object.keys(dispatchDrafts).filter(
        (key) => dispatchDrafts[key] !== (raw.dispatchByItemDate[key] ?? 0)
      ),
    [dispatchDrafts, raw.dispatchByItemDate]
  );

  const dirtyCount = dirtyOpeningKeys.length + dirtyDispatchKeys.length;

  const handleLoadMonth = useCallback(
    async (targetMonthKey: string) => {
      if (!/^\d{4}-\d{2}$/.test(targetMonthKey)) return;
      if (inFlightMonthRef.current === targetMonthKey) return;
      if (dirtyCount > 0) {
        const proceed = window.confirm(
          `You have ${dirtyCount} unsaved Stock/Dispatch change(s). Discard changes and switch to ${targetMonthKey}?`
        );
        if (!proceed) return;
      }

      inFlightMonthRef.current = targetMonthKey;
      setIsLoadingMonth(true);
      try {
        const fresh = await runWithFeedback(
          () => getMonthlyRunSheet(targetMonthKey),
          {
            loadingMessage: `Loading Item Run Sheet (${targetMonthKey})...`,
            errorTitle: "Could Not Load Run Sheet",
          }
        );
        if (fresh) {
          setRaw(fresh);
          setMonthKey(fresh.monthKey);
          setOpeningDrafts({});
          setDispatchDrafts({});
          if (
            dayWindow === "to_today" &&
            fresh.monthKey !== initialTodayIst.slice(0, 7)
          ) {
            setDayWindow("full");
          }
        }
      } finally {
        if (inFlightMonthRef.current === targetMonthKey) {
          inFlightMonthRef.current = "";
        }
        setIsLoadingMonth(false);
      }
    },
    [dirtyCount, runWithFeedback, dayWindow, initialTodayIst]
  );

  const itemGroups = useMemo(
    () => masterData.itemGroups ?? [],
    [masterData.itemGroups]
  );

  const itemGroupById = useMemo(() => {
    const map = new Map<number, ItemGroup>();
    for (const g of itemGroups) {
      map.set(g.id, g);
    }
    return map;
  }, [itemGroups]);

  const canonicalLookup = useMemo(
    () => buildCanonicalItemLookup(masterData.items || [], [], itemGroups),
    [masterData.items, itemGroups]
  );

  // Deduplicate masterData.items using the exact canonical buildCanonicalItemKey
  // rule used by saveShiftItemProduction, and merge with DB-discovered items.
  const deduplicatedItems = useMemo(() => {
    const itemMap = new Map<
      string,
      {
        itemKey: string;
        itemCode: string;
        itemName: string;
        itemGroupId: number | null;
        itemGroupName: string | null;
      }
    >();

    const mergeItemMeta = (
      rawKey: string,
      rawCode?: string | null,
      rawName?: string | null,
      explicitGroupId?: number | null,
      explicitGroupName?: string | null
    ) => {
      const canonical = rawKey.trim().toLowerCase();
      if (!canonical) return;
      const cleanCode = (rawCode || "").trim();
      const cleanName = (rawName || "").trim();
      const resolved = resolveCanonicalItem(
        { itemKey: canonical, itemCode: cleanCode, itemName: cleanName },
        canonicalLookup
      );
      const gid = explicitGroupId ?? resolved?.itemGroupId ?? null;
      const gname =
        explicitGroupName ??
        resolved?.itemGroupName ??
        (gid != null ? itemGroupById.get(gid)?.name ?? null : null);

      const prev = itemMap.get(canonical);
      if (!prev) {
        itemMap.set(canonical, {
          itemKey: canonical,
          itemCode: cleanCode,
          itemName: cleanName || cleanCode || canonical,
          itemGroupId: gid,
          itemGroupName: gname,
        });
      } else {
        const nextGid = prev.itemGroupId ?? gid;
        const nextGname =
          prev.itemGroupName ??
          (nextGid != null ? itemGroupById.get(nextGid)?.name ?? gname : null);
        itemMap.set(canonical, {
          itemKey: canonical,
          itemCode: prev.itemCode || cleanCode,
          itemName:
            prev.itemName && prev.itemName !== prev.itemKey
              ? prev.itemName
              : cleanName || prev.itemName || cleanCode || canonical,
          itemGroupId: nextGid,
          itemGroupName: nextGname,
        });
      }
    };

    for (const item of (masterData.items || []) as ItemMaster[]) {
      if (!item) continue;
      const key = buildCanonicalItemKey(item.itemCode, item.itemName);
      if (!key) continue;
      const gname =
        item.itemGroupName ??
        (item.itemGroupId != null
          ? itemGroupById.get(item.itemGroupId)?.name ?? null
          : null);
      mergeItemMeta(
        key,
        item.itemCode,
        item.itemName,
        item.itemGroupId ?? null,
        gname
      );
    }

    for (const ex of raw.extraItems || []) {
      mergeItemMeta(ex.itemKey, ex.itemCode, ex.itemName);
    }

    return Array.from(itemMap.values()).sort((a, b) =>
      a.itemName.localeCompare(b.itemName)
    );
  }, [masterData.items, raw.extraItems, canonicalLookup, itemGroupById]);

  const itemCountByGroupKey = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const item of deduplicatedItems) {
      const gk = getItemGroupKey(item.itemGroupId);
      counts[gk] = (counts[gk] ?? 0) + 1;
    }
    return counts;
  }, [deduplicatedItems]);

  // Compute full Day 1..daysInMonth cumulative inventory math for every unique item
  const filteredMonthData: RunSheetMonthData = useMemo(() => {
    const q = itemSearch.trim().toLowerCase();
    const rows: RunSheetItemRow[] = [];

    for (const item of deduplicatedItems) {
      if (!matchesSelectedItemGroups(item.itemGroupId, selectedGroupKeys)) {
        continue;
      }

      if (
        q &&
        !item.itemName.toLowerCase().includes(q) &&
        !item.itemCode.toLowerCase().includes(q) &&
        !item.itemKey.includes(q) &&
        !(item.itemGroupName || "").toLowerCase().includes(q)
      ) {
        continue;
      }

      const openingStock = Math.max(
        0,
        Math.round(
          openingDrafts[item.itemKey] ??
            raw.openingStockByItem[item.itemKey] ??
            0
        )
      );

      let cumProd = 0;
      let cumDispatch = 0;
      const days: RunSheetDayCell[] = [];

      for (let idx = 0; idx < raw.dates.length; idx++) {
        const dateStr = raw.dates[idx];
        const cellKey = `${item.itemKey}__${dateStr}`;
        const prod = Math.max(
          0,
          Math.round(raw.prodByItemDate[cellKey] ?? 0)
        );
        const dispatch = Math.max(
          0,
          Math.round(
            dispatchDrafts[cellKey] ?? raw.dispatchByItemDate[cellKey] ?? 0
          )
        );
        const breakdown = raw.breakdownByItemDate[cellKey] || [];

        cumProd += prod;
        cumDispatch += dispatch;
        const closingStock = openingStock + cumProd - cumDispatch;

        days.push({
          date: dateStr,
          day: idx + 1,
          prod,
          cumProd,
          dispatch,
          cumDispatch,
          closingStock,
          breakdown,
        });
      }

      if (
        activeItemsOnly &&
        openingStock === 0 &&
        cumProd === 0 &&
        cumDispatch === 0
      ) {
        continue;
      }

      rows.push({
        itemKey: item.itemKey,
        itemCode: item.itemCode,
        itemName: item.itemName,
        itemGroupId: item.itemGroupId,
        itemGroupName: item.itemGroupName,
        orderProgressQty:
          raw.orderProgressByItemKey?.[item.itemKey] ?? cumProd,
        openingStock,
        totalProd: cumProd,
        totalDispatch: cumDispatch,
        currentStock: openingStock + cumProd - cumDispatch,
        days,
      });
    }

    let totOpen = 0;
    let totProd = 0;
    let totDisp = 0;
    let totCurrent = 0;

    const byDay: RunSheetDayCell[] = raw.dates.map((dateStr, idx) => ({
      date: dateStr,
      day: idx + 1,
      prod: 0,
      cumProd: 0,
      dispatch: 0,
      cumDispatch: 0,
      closingStock: 0,
      breakdown: [],
    }));

    for (const row of rows) {
      totOpen += row.openingStock;
      totProd += row.totalProd;
      totDisp += row.totalDispatch;
      totCurrent += row.currentStock;

      for (let i = 0; i < row.days.length; i++) {
        const c = row.days[i];
        byDay[i].prod += c.prod;
        byDay[i].cumProd += c.cumProd;
        byDay[i].dispatch += c.dispatch;
        byDay[i].cumDispatch += c.cumDispatch;
        byDay[i].closingStock += c.closingStock;
      }
    }

    return {
      monthKey: raw.monthKey,
      daysInMonth: raw.daysInMonth,
      dates: raw.dates,
      rows,
      totals: {
        openingStock: totOpen,
        totalProd: totProd,
        totalDispatch: totDisp,
        currentStock: totCurrent,
        byDay,
      },
    };
  }, [
    deduplicatedItems,
    selectedGroupKeys,
    itemSearch,
    activeItemsOnly,
    openingDrafts,
    dispatchDrafts,
    raw,
  ]);

  const groupedRunSheetSections = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        group: ItemGroup | null;
        label: string;
        items: RunSheetItemRow[];
      }
    >();

    for (const row of filteredMonthData.rows) {
      const gid = row.itemGroupId ?? null;
      const grp = gid != null ? itemGroupById.get(gid) ?? null : null;
      const bucketKey = grp ? `grp_${grp.id}` : "__UNGROUPED__";
      const label = grp ? grp.name : row.itemGroupName || "Ungrouped Items";
      const existing = map.get(bucketKey);
      if (existing) {
        existing.items.push(row);
      } else {
        map.set(bucketKey, {
          key: bucketKey,
          group: grp,
          label,
          items: [row],
        });
      }
    }

    return Array.from(map.values())
      .map((section) => {
        let openingStock = 0;
        let currentStock = 0;
        let totalProd = 0;
        let totalDispatch = 0;
        let cumOrderProd = 0;
        const byDay: RunSheetDayCell[] = filteredMonthData.dates.map(
          (dateStr, idx) => ({
            date: dateStr,
            day: idx + 1,
            prod: 0,
            cumProd: 0,
            dispatch: 0,
            cumDispatch: 0,
            closingStock: 0,
            breakdown: [],
          })
        );

        for (const r of section.items) {
          openingStock += r.openingStock;
          currentStock += r.currentStock;
          totalProd += r.totalProd;
          totalDispatch += r.totalDispatch;
          cumOrderProd += r.orderProgressQty ?? r.totalProd;
          for (let i = 0; i < r.days.length; i++) {
            const c = r.days[i];
            byDay[i].prod += c.prod;
            byDay[i].cumProd += c.cumProd;
            byDay[i].dispatch += c.dispatch;
            byDay[i].cumDispatch += c.cumDispatch;
            byDay[i].closingStock += c.closingStock;
          }
        }

        const orderQty = section.group?.orderQty ?? 0;
        const orderPct =
          orderQty > 0
            ? Math.min(999, Math.round((cumOrderProd / orderQty) * 100))
            : 0;

        return {
          ...section,
          openingStock,
          currentStock,
          totalProd,
          totalDispatch,
          cumOrderProd,
          orderQty,
          orderPct,
          byDay,
        };
      })
      .sort((a, b) => {
        if (a.group === null && b.group !== null) return 1;
        if (a.group !== null && b.group === null) return -1;
        return a.label.localeCompare(b.label);
      });
  }, [filteredMonthData, itemGroupById]);

  // Visible day indices (Cum. P, Cum. D, and Stock ALWAYS start from Day 1!)
  const visibleDayIndices = useMemo(() => {
    const indices: number[] = [];
    const todayDayNum = isCurrentMonth ? Number(initialTodayIst.slice(8, 10)) : 31;

    for (let i = 0; i < raw.daysInMonth; i++) {
      const dayNum = i + 1;
      if (dayWindow === "first_half" && dayNum > 15) continue;
      if (dayWindow === "second_half" && dayNum < 16) continue;
      if (dayWindow === "to_today" && isCurrentMonth && dayNum > todayDayNum) {
        continue;
      }
      indices.push(i);
    }
    return indices;
  }, [raw.daysInMonth, dayWindow, isCurrentMonth, initialTodayIst]);

  const itemNameByKey = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of deduplicatedItems) {
      map.set(item.itemKey, item.itemName);
    }
    return map;
  }, [deduplicatedItems]);

  const handleOpeningChange = (itemKey: string, valStr: string) => {
    const next = Math.max(0, Math.round(Number(valStr) || 0));
    setOpeningDrafts((prev) => ({
      ...prev,
      [itemKey]: next,
    }));
  };

  const handleDispatchChange = (
    itemKey: string,
    dateStr: string,
    valStr: string
  ) => {
    const next = Math.max(0, Math.round(Number(valStr) || 0));
    setDispatchDrafts((prev) => ({
      ...prev,
      [`${itemKey}__${dateStr}`]: next,
    }));
  };

  const handleDiscardChanges = () => {
    setOpeningDrafts({});
    setDispatchDrafts({});
    notifySuccess("Discarded unsaved edits", "Reverted to saved values.");
  };

  const handleSaveChanges = async () => {
    if (dirtyCount === 0) return;

    const openingStocks = dirtyOpeningKeys.map((itemKey) => ({
      itemKey,
      itemName: itemNameByKey.get(itemKey) || itemKey,
      openingStock: openingDrafts[itemKey] ?? 0,
    }));

    const dispatches = dirtyDispatchKeys.map((cellKey) => {
      const sepIdx = cellKey.lastIndexOf("__");
      const itemKey = cellKey.slice(0, sepIdx);
      const dispatchDate = cellKey.slice(sepIdx + 2);
      return {
        itemKey,
        itemName: itemNameByKey.get(itemKey) || itemKey,
        dispatchDate,
        dispatchQty: dispatchDrafts[cellKey] ?? 0,
      };
    });

    setIsSavingSheet(true);
    try {
      const res = await runWithFeedback(
        () =>
          saveRunSheetUpdates({
            monthKey: raw.monthKey,
            openingStocks,
            dispatches,
          }),
        {
          loadingMessage: "Saving Item Opening Stock & Dispatches...",
          successTitle: "Item Run Sheet Saved",
          successDetail: `Saved ${openingStocks.length} opening stock & ${dispatches.length} dispatch entries.`,
          errorTitle: "Failed to Save Run Sheet",
        }
      );

      if (res?.success) {
        setRaw((prev) => {
          const nextOpen = { ...prev.openingStockByItem };
          for (const o of openingStocks) {
            nextOpen[o.itemKey] = o.openingStock;
          }
          const nextDisp = { ...prev.dispatchByItemDate };
          for (const d of dispatches) {
            nextDisp[`${d.itemKey}__${d.dispatchDate}`] = d.dispatchQty;
          }
          return {
            ...prev,
            openingStockByItem: nextOpen,
            dispatchByItemDate: nextDisp,
          };
        });
        setOpeningDrafts({});
        setDispatchDrafts({});
      }
    } finally {
      setIsSavingSheet(false);
    }
  };

  const handleCarryOverLastMonth = async () => {
    const res = await runWithFeedback(
      () => carryOverPreviousMonthStock(raw.monthKey),
      {
        loadingMessage: "Calculating previous month's closing inventory...",
        errorTitle: "Carry Over Failed",
      }
    );
    if (!res) return;

    const entries = Object.entries(res.closingStockByItem);
    if (entries.length === 0) {
      notifyError(
        "No Previous Month Stock",
        `No Opening Stock, item production, or dispatch records found for ${res.prevMonthKey}.`
      );
      return;
    }

    setOpeningDrafts((prev) => {
      const next = { ...prev };
      for (const item of deduplicatedItems) {
        const carried = res.closingStockByItem[item.itemKey];
        if (typeof carried === "number") {
          next[item.itemKey] = carried;
        }
      }
      return next;
    });
    setIsEditMode(true);
    notifySuccess(
      `Loaded Closing Stock from ${res.prevMonthKey}`,
      "Review Opening Stock values and click Save Changes to persist."
    );
  };

  const toggleExpandItem = (itemKey: string) => {
    setExpandedItems((prev) => {
      const next = new Set(prev);
      if (next.has(itemKey)) next.delete(itemKey);
      else next.add(itemKey);
      return next;
    });
  };

  const toggleShowAllDays = (itemKey: string) => {
    setShowAllDaysForItem((prev) => {
      const next = new Set(prev);
      if (next.has(itemKey)) next.delete(itemKey);
      else next.add(itemKey);
      return next;
    });
  };

  const buildDayTooltip = (d: RunSheetDayCell): string => {
    const breakdownText =
      d.prod > 0 && d.breakdown.length > 0
        ? ` (${d.breakdown
            .map((b) => {
              const lineLabel = b.line || "Line";
              const shiftLabel = formatShortShift(b.shift) || "Shift";
              return `${lineLabel} · ${shiftLabel}: ${b.qty}`;
            })
            .join(", ")})`
        : "";
    return `${formatDisplayDate(d.date)} · Total Prod: ${d.prod}${breakdownText} · Cum. P: ${d.cumProd} · Disp: ${d.dispatch} (Cum. D: ${d.cumDispatch}) · Stock: ${d.closingStock}`;
  };

  const subColCount = showDailyStock ? 5 : 4;

  return (
    <div
      className={`w-full space-y-3.5 ${
        isEditMode && dirtyCount > 0 ? "pb-28 md:pb-12" : "pb-12"
      }`}
    >
      {/* ==================================================================== */}
      {/* TOP TOOLBAR                                                          */}
      {/* ==================================================================== */}
      <div className="bg-white rounded-xl border border-slate-200 p-3 shadow-2xs space-y-2.5">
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
                <span>Monthly Run Sheet (Items)</span>
                <span className="hidden sm:inline-flex px-2 py-0.5 rounded bg-indigo-50 text-indigo-800 border border-indigo-200 text-[10px] font-bold uppercase tracking-wider">
                  {formatMonthTitle(monthKey)}
                </span>
              </h1>
              <p className="text-[11px] text-slate-500 hidden md:block">
                Opening Inventory + Finished Production (All Shifts &amp; Lines)
                vs. Daily Dispatches &amp; Closing Stock
              </p>
            </div>
          </div>

          {/* Right: Month Switcher + Primary Actions */}
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="inline-flex items-center bg-slate-50 border border-slate-300 rounded-lg overflow-hidden">
              <button
                type="button"
                onClick={() => handleLoadMonth(shiftMonthKey(monthKey, -1))}
                className="min-h-[38px] md:min-h-0 px-2 py-1.5 text-slate-700 hover:bg-slate-200 border-r border-slate-200 cursor-pointer"
                title="Previous Month"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <input
                type="month"
                value={monthKey}
                onChange={(e) => {
                  if (e.target.value) handleLoadMonth(e.target.value);
                }}
                className="px-2 py-1 text-xs sm:text-sm font-mono font-bold text-slate-900 bg-transparent focus:outline-none cursor-pointer"
                aria-label="Select Run Sheet Month"
              />
              <button
                type="button"
                onClick={() => handleLoadMonth(shiftMonthKey(monthKey, 1))}
                className="min-h-[38px] md:min-h-0 px-2 py-1.5 text-slate-700 hover:bg-slate-200 border-l border-slate-200 cursor-pointer"
                title="Next Month"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => setIsEditMode((v) => !v)}
              className={`min-h-[38px] md:min-h-0 px-3 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 border transition-colors cursor-pointer ${
                isEditMode
                  ? "bg-amber-600 border-amber-700 text-white shadow-2xs"
                  : "bg-white border-slate-300 text-slate-800 hover:bg-slate-100"
              }`}
            >
              <Edit3 className="w-3.5 h-3.5" />
              <span>
                {isEditMode ? "Editing Active" : "Edit Stock / Dispatch"}
              </span>
            </button>

            <button
              type="button"
              onClick={async () => {
                try {
                  const { exportRunSheetExcel } = await import(
                    "@/services/excelExport"
                  );
                  const activeGroupFilterLabel =
                    selectedGroupKeys.length > 0
                      ? selectedGroupKeys
                          .map((gk) => getItemGroupDisplayLabel(gk, itemGroups))
                          .join(", ")
                      : undefined;
                  await exportRunSheetExcel(filteredMonthData, {
                    groupByItemGroup,
                    itemGroups,
                    activeGroupFilter: activeGroupFilterLabel,
                  });
                } catch (err) {
                  console.error("Run sheet export failed:", err);
                  notifyError("Export Failed", "Could not export Item Run Sheet.");
                }
              }}
              disabled={filteredMonthData.rows.length === 0}
              className="min-h-[38px] md:min-h-0 px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-600 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-2xs cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Export Excel</span>
              <span className="sm:hidden">Excel</span>
            </button>
          </div>
        </div>

        {/* Mobile Search & Filter Drawer Toggle (< md) */}
        <div className="md:hidden flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
          <div className="relative flex-1">
            <Search className="w-4 h-4 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              inputMode="search"
              value={itemSearch}
              onChange={(e) => setItemSearch(e.target.value)}
              placeholder="Search item name or code..."
              className="w-full min-h-[40px] pl-8 pr-2.5 py-1.5 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
            />
          </div>
          <button
            type="button"
            onClick={() => setIsMobileFiltersOpen((v) => !v)}
            className={`min-h-[40px] px-3 py-1.5 rounded-lg border text-xs font-bold inline-flex items-center gap-1.5 shrink-0 cursor-pointer ${
              isMobileFiltersOpen ||
              activeItemsOnly ||
              dayWindow !== "full" ||
              selectedGroupKeys.length > 0 ||
              groupByItemGroup
                ? "bg-slate-900 border-slate-900 text-white"
                : "bg-slate-50 border-slate-300 text-slate-800"
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>Options</span>
            {isMobileFiltersOpen ? (
              <ChevronUp className="w-3.5 h-3.5" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5" />
            )}
          </button>
        </div>

        {/* Expanded Filter Controls (Always visible on md+, collapsible on mobile) */}
        <div
          className={`${
            isMobileFiltersOpen ? "block" : "hidden md:flex"
          } flex-wrap items-center justify-between gap-2.5 pt-2 border-t border-slate-100 space-y-2.5 md:space-y-0`}
        >
          {/* Left: Day Window Pills + Item Search + Active Items Toggle */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap items-center gap-1 bg-slate-100 p-0.5 rounded-lg border border-slate-200">
              {(
                [
                  {
                    id: "full",
                    label: `Full Month (1–${raw.daysInMonth})`,
                    show: true,
                  },
                  { id: "to_today", label: "Up to Today", show: isCurrentMonth },
                  { id: "first_half", label: "1st Half (1–15)", show: true },
                  { id: "second_half", label: "2nd Half (16–End)", show: true },
                ] as const
              )
                .filter((w) => w.show)
                .map((w) => (
                  <button
                    key={w.id}
                    type="button"
                    onClick={() => setDayWindow(w.id)}
                    className={`min-h-[34px] md:min-h-0 px-2.5 py-1 text-xs font-bold rounded-md transition-colors cursor-pointer ${
                      dayWindow === w.id
                        ? "bg-slate-900 text-white shadow-2xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    {w.label}
                  </button>
                ))}
            </div>

            <div className="relative hidden md:block w-52">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                inputMode="search"
                value={itemSearch}
                onChange={(e) => setItemSearch(e.target.value)}
                placeholder="Search item name or code..."
                className="w-full pl-8 pr-2.5 py-1 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:bg-white focus:outline-none focus:border-slate-700"
              />
            </div>

            <ItemGroupFilterPopover
              itemGroups={itemGroups}
              selectedKeys={selectedGroupKeys}
              onChange={setSelectedGroupKeys}
              itemCountByGroupKey={itemCountByGroupKey}
              align="left"
            />

            <button
              type="button"
              onClick={() => setGroupByItemGroup((v) => !v)}
              className={`min-h-[38px] md:min-h-0 px-2.5 py-1 rounded-lg border text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                groupByItemGroup
                  ? "bg-indigo-600 border-indigo-600 text-white shadow-2xs"
                  : "bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100"
              }`}
              title="Group Run Sheet rows under Item Groups with subtotals and order progress"
            >
              <Layers className="w-3.5 h-3.5" />
              <span>Group by Item Group</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveItemsOnly((v) => !v)}
              className={`min-h-[36px] md:min-h-0 px-2.5 py-1 rounded-lg border text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                activeItemsOnly
                  ? "bg-teal-700 border-teal-700 text-white shadow-2xs"
                  : "bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100"
              }`}
              title="Hide items with 0 Opening Stock, 0 Production, and 0 Dispatch this month"
            >
              <Filter className="w-3 h-3" />
              <span>Active Items Only</span>
            </button>
          </div>

          {/* Right: Daily Stock Toggle & Edit Actions */}
          <div className="flex flex-wrap items-center gap-2">
            <label className="hidden md:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-50 border border-slate-200 text-xs font-bold text-slate-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={showDailyStock}
                onChange={(e) => setShowDailyStock(e.target.checked)}
                className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
              />
              <span>Show Daily Stock</span>
            </label>

            {isEditMode && (
              <button
                type="button"
                onClick={handleCarryOverLastMonth}
                className="min-h-[38px] md:min-h-0 px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                title="Pre-fill Opening Stock from previous month's closing inventory"
              >
                <History className="w-3.5 h-3.5" />
                <span>Carry Over Last Month</span>
              </button>
            )}

            {dirtyCount > 0 && (
              <>
                <button
                  type="button"
                  onClick={handleDiscardChanges}
                  className="min-h-[38px] md:min-h-0 px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-300 text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Discard</span>
                </button>
                <button
                  type="button"
                  disabled={isSavingSheet}
                  onClick={handleSaveChanges}
                  className="min-h-[38px] md:min-h-0 px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold inline-flex items-center gap-1.5 shadow-2xs cursor-pointer disabled:opacity-60"
                >
                  {isSavingSheet ? <Spinner size="xs" /> : <Save className="w-3.5 h-3.5" />}
                  <span>{isSavingSheet ? "Saving..." : `Save Changes (${dirtyCount})`}</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Active Item Group Chips */}
        {selectedGroupKeys.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-100">
            {selectedGroupKeys.map((gKey) => (
              <button
                key={`rs_chip_grp_${gKey}`}
                type="button"
                onClick={() =>
                  setSelectedGroupKeys((prev) => prev.filter((k) => k !== gKey))
                }
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-indigo-50 border border-indigo-300 text-xs font-semibold text-indigo-800 hover:bg-indigo-100 cursor-pointer transition-colors"
              >
                <span className="max-w-[180px] truncate">
                  Group: {getItemGroupDisplayLabel(gKey, itemGroups)}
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
      {/* SCHEMA MIGRATION BANNER (Only shown if DB lacks item_key columns)    */}
      {/* ==================================================================== */}
      {raw.schemaError && (
        <div className="bg-amber-50 border border-amber-300 rounded-xl p-3 text-xs text-amber-950 flex items-start gap-2.5 shadow-2xs">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <div className="space-y-1 min-w-0">
            <div className="font-extrabold">
              Supabase Run Sheet tables need item-based column update
            </div>
            <p className="text-amber-900">
              {raw.schemaError} Live finished production from{" "}
              <code className="font-mono font-bold">shift_item_production</code>{" "}
              is still shown below. Run{" "}
              <code className="font-mono font-bold">
                supabase/migrations/20261210000000_item_run_sheet.sql
              </code>{" "}
              in your Supabase SQL Editor to enable saving Opening Stock &amp;
              Daily Dispatches.
            </p>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* 4 SUMMARY KPI CARDS (2x2 Mobile, 4-Col Desktop)                      */}
      {/* ==================================================================== */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3">
        <div className="bg-white rounded-xl border border-slate-200 p-3 sm:p-3.5 shadow-2xs">
          <div className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-slate-500">
            Opening Inventory
          </div>
          <div className="text-xl sm:text-2xl font-black font-mono text-slate-900 mt-0.5">
            {filteredMonthData.totals.openingStock.toLocaleString()}
          </div>
          <div className="text-[10px] sm:text-[11px] text-slate-500 mt-0.5">
            Start of {formatMonthTitle(monthKey)}
          </div>
        </div>

        <div className="bg-white rounded-xl border border-sky-200 p-3 sm:p-3.5 shadow-2xs">
          <div className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-sky-700">
            Month Production
          </div>
          <div className="text-xl sm:text-2xl font-black font-mono text-sky-700 mt-0.5">
            {filteredMonthData.totals.totalProd.toLocaleString()}
          </div>
          <div className="text-[10px] sm:text-[11px] text-sky-700/80 mt-0.5">
            All shifts &amp; lines (Pre-QC)
          </div>
        </div>

        <div className="bg-white rounded-xl border border-indigo-200 p-3 sm:p-3.5 shadow-2xs">
          <div className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-indigo-700">
            Month Dispatched
          </div>
          <div className="text-xl sm:text-2xl font-black font-mono text-indigo-700 mt-0.5">
            {filteredMonthData.totals.totalDispatch.toLocaleString()}
          </div>
          <div className="text-[10px] sm:text-[11px] text-indigo-700/80 mt-0.5">
            Total dispatched pcs
          </div>
        </div>

        <div
          className={`bg-white rounded-xl border p-3 sm:p-3.5 shadow-2xs ${
            filteredMonthData.totals.currentStock < 0
              ? "border-rose-300 bg-rose-50/40"
              : "border-emerald-200"
          }`}
        >
          <div
            className={`text-[10px] sm:text-[11px] font-bold uppercase tracking-wider ${
              filteredMonthData.totals.currentStock < 0
                ? "text-rose-700"
                : "text-emerald-700"
            }`}
          >
            Current Stock (Inventory)
          </div>
          <div
            className={`text-xl sm:text-2xl font-black font-mono mt-0.5 ${
              filteredMonthData.totals.currentStock < 0
                ? "text-rose-700"
                : "text-emerald-700"
            }`}
          >
            {filteredMonthData.totals.currentStock.toLocaleString()}
          </div>
          <div className="text-[10px] sm:text-[11px] text-slate-500 mt-0.5">
            Opening + Prod − Disp
          </div>
        </div>
      </div>

      {/* ==================================================================== */}
      {/* MOBILE CARD VIEW (< md)                                              */}
      {/* ==================================================================== */}
      <div className="md:hidden space-y-2.5">
        {filteredMonthData.rows.length === 0 ? (
          <div className="bg-white rounded-xl border border-slate-200 p-8 text-center text-xs text-slate-500">
            No items match the current Search / Active Items filter.
          </div>
        ) : (() => {
          const renderMobileCard = (row: RunSheetItemRow) => {
            const isExpanded = expandedItems.has(row.itemKey);
            const showAll = showAllDaysForItem.has(row.itemKey);
            const isNegTotalStock = row.currentStock < 0;
            const visibleDaysList = visibleDayIndices.map((i) => row.days[i]);
            const mobileDays = showAll
              ? visibleDaysList
              : visibleDaysList.filter(
                  (d) =>
                    d.prod > 0 || d.dispatch > 0 || d.date === initialTodayIst
                );

            const hasDistinctCode =
              row.itemCode &&
              row.itemCode.trim().toLowerCase() !==
                row.itemName.trim().toLowerCase();

            return (
              <div
                key={`mob_rs_${row.itemKey}`}
                className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden"
              >
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => toggleExpandItem(row.itemKey)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      toggleExpandItem(row.itemKey);
                    }
                  }}
                  className="p-3.5 space-y-2.5 cursor-pointer"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      {isExpanded ? (
                        <ChevronDown className="w-4 h-4 text-blue-600 shrink-0" />
                      ) : (
                        <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                      )}
                      <div className="min-w-0">
                        <h3 className="text-sm font-extrabold text-slate-900 truncate">
                          {row.itemName}
                        </h3>
                        {(hasDistinctCode || row.itemGroupName) && (
                          <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
                            {hasDistinctCode && (
                              <span className="inline-block px-1.5 py-0.2 rounded bg-slate-100 border border-slate-200 text-[10px] font-mono font-semibold text-slate-700">
                                {row.itemCode}
                              </span>
                            )}
                            {row.itemGroupName && (
                              <span className="inline-block px-1.5 py-0.2 rounded bg-indigo-50 border border-indigo-200 text-[10px] font-semibold text-indigo-700">
                                {row.itemGroupName}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    <span
                      className={`px-2 py-0.5 rounded-lg border text-xs font-mono font-black shrink-0 ${
                        isNegTotalStock
                          ? "bg-rose-100 text-rose-800 border-rose-300"
                          : "bg-emerald-100 text-emerald-800 border-emerald-300"
                      }`}
                    >
                      In Stock: {row.currentStock.toLocaleString()}
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-1.5 text-center font-mono text-[11px]">
                    <div
                      className="p-1.5 rounded-lg bg-slate-50 border border-slate-200"
                      onClick={(e) => {
                        if (isEditMode) e.stopPropagation();
                      }}
                    >
                      <div className="text-[9px] font-sans font-bold text-slate-500 uppercase">
                        Open
                      </div>
                      {isEditMode ? (
                        <input
                          type="number"
                          inputMode="numeric"
                          pattern="[0-9]*"
                          min={0}
                          value={row.openingStock}
                          onFocus={(e) => e.currentTarget.select()}
                          onChange={(e) =>
                            handleOpeningChange(row.itemKey, e.target.value)
                          }
                          className="w-full min-h-[40px] mt-0.5 px-1.5 py-1 text-base font-mono font-bold text-center bg-white border border-amber-400 rounded text-slate-900"
                        />
                      ) : (
                        <div className="font-bold text-slate-900 mt-0.5">
                          {row.openingStock.toLocaleString()}
                        </div>
                      )}
                    </div>

                    <div className="p-1.5 rounded-lg bg-sky-50 border border-sky-200">
                      <div className="text-[9px] font-sans font-bold text-sky-700 uppercase">
                        Prod
                      </div>
                      <div className="font-extrabold text-sky-800 mt-0.5">
                        {row.totalProd.toLocaleString()}
                      </div>
                    </div>

                    <div className="p-1.5 rounded-lg bg-indigo-50 border border-indigo-200">
                      <div className="text-[9px] font-sans font-bold text-indigo-700 uppercase">
                        Disp
                      </div>
                      <div className="font-extrabold text-indigo-800 mt-0.5">
                        {row.totalDispatch.toLocaleString()}
                      </div>
                    </div>
                  </div>
                </div>

                {isExpanded && (
                  <div className="border-t border-slate-200 bg-slate-50 p-2.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600 flex items-center gap-1">
                        <Calendar className="w-3.5 h-3.5 text-slate-400" />
                        <span>Day-by-Day Item Flow</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => toggleShowAllDays(row.itemKey)}
                        className="px-2 py-1 rounded bg-white border border-slate-300 text-[11px] font-bold text-slate-700 cursor-pointer"
                      >
                        {showAll
                          ? "Active Days Only"
                          : `Show All Days (${visibleDaysList.length})`}
                      </button>
                    </div>

                    {mobileDays.length === 0 ? (
                      <div className="p-3 text-center text-xs text-slate-400 italic bg-white rounded-lg border border-slate-200">
                        No production or dispatch recorded on visible days. Tap
                        &quot;Show All Days&quot; to enter dispatches.
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        {mobileDays.map((d) => {
                          const isNegDay = d.closingStock < 0;
                          const isToday = d.date === initialTodayIst;
                          return (
                            <div
                              key={d.date}
                              className={`p-2.5 rounded-lg border bg-white space-y-1.5 ${
                                isToday
                                  ? "border-blue-300 bg-blue-50/30"
                                  : "border-slate-200"
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-mono font-extrabold text-slate-900">
                                  {formatDisplayDate(d.date)}
                                  {isToday && (
                                    <span className="ml-1.5 px-1.5 py-0.2 rounded bg-blue-100 text-blue-800 text-[9px] font-sans uppercase">
                                      Today
                                    </span>
                                  )}
                                </span>
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[11px] font-mono font-bold border ${
                                    isNegDay
                                      ? "bg-rose-100 text-rose-800 border-rose-300"
                                      : "bg-emerald-50 text-emerald-800 border-emerald-200"
                                  }`}
                                >
                                  Stk: {d.closingStock.toLocaleString()}
                                </span>
                              </div>

                              <div className="grid grid-cols-2 gap-2 text-xs font-mono">
                                <div className="p-1.5 rounded bg-sky-50/70 border border-sky-200 space-y-1">
                                  <div className="text-[10px] font-sans text-sky-700 font-semibold">
                                    Prod / Cum. P
                                  </div>
                                  <div className="font-bold text-slate-900">
                                    {d.prod > 0 ? d.prod.toLocaleString() : "—"}{" "}
                                    <span className="text-slate-400 font-normal">
                                      / {d.cumProd.toLocaleString()}
                                    </span>
                                  </div>
                                  {d.prod > 0 && d.breakdown.length > 0 && (
                                    <div className="flex flex-wrap gap-1 pt-0.5">
                                      {d.breakdown.map((b, bIdx) => (
                                        <span
                                          key={`${b.line}_${b.shift}_${bIdx}`}
                                          className="px-1 py-0.2 rounded bg-white border border-sky-200 text-[9px] font-bold text-sky-800"
                                        >
                                          {formatCompactLine(b.line)}·
                                          {formatCompactShift(b.shift)}:{" "}
                                          {b.qty}
                                        </span>
                                      ))}
                                    </div>
                                  )}
                                </div>

                                <div className="p-1.5 rounded bg-indigo-50/70 border border-indigo-200">
                                  <div className="text-[10px] font-sans text-indigo-700 font-semibold">
                                    Disp / Cum. D
                                  </div>
                                  {isEditMode ? (
                                    <div className="flex items-center gap-1 mt-0.5">
                                      <input
                                        type="number"
                                        inputMode="numeric"
                                        pattern="[0-9]*"
                                        min={0}
                                        value={d.dispatch}
                                        onFocus={(e) =>
                                          e.currentTarget.select()
                                        }
                                        onChange={(e) =>
                                          handleDispatchChange(
                                            row.itemKey,
                                            d.date,
                                            e.target.value
                                          )
                                        }
                                        className="w-20 min-h-[40px] px-2 py-1 text-base font-mono font-bold bg-white border border-amber-400 rounded text-slate-900"
                                      />
                                      <span className="text-[11px] text-slate-500">
                                        / {d.cumDispatch}
                                      </span>
                                    </div>
                                  ) : (
                                    <div className="font-bold text-slate-900">
                                      {d.dispatch > 0
                                        ? d.dispatch.toLocaleString()
                                        : "—"}{" "}
                                      <span className="text-slate-400 font-normal">
                                        / {d.cumDispatch.toLocaleString()}
                                      </span>
                                    </div>
                                  )}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          };

          if (!groupByItemGroup) {
            return filteredMonthData.rows.map(renderMobileCard);
          }

          return groupedRunSheetSections.map((section) => (
            <div key={`mob_grp_${section.key}`} className="space-y-2">
              <div className="bg-indigo-50/90 border border-indigo-200 rounded-xl p-3 space-y-2 shadow-2xs">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <Layers className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                      <span className="text-xs font-extrabold text-slate-900">
                        {section.label}
                      </span>
                      <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-white border border-indigo-200 text-indigo-800">
                        {section.items.length}{" "}
                        {section.items.length === 1 ? "item" : "items"}
                      </span>
                    </div>
                    {section.group?.clientName && (
                      <div className="text-[11px] text-slate-600 mt-0.5">
                        {section.group.clientName}
                      </div>
                    )}
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded-lg border text-[11px] font-mono font-black shrink-0 ${
                      section.currentStock < 0
                        ? "bg-rose-100 text-rose-800 border-rose-300"
                        : "bg-emerald-100 text-emerald-800 border-emerald-300"
                    }`}
                  >
                    Stk: {section.currentStock.toLocaleString()}
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-1.5 text-center font-mono text-[11px]">
                  <div className="p-1 rounded bg-white border border-indigo-100">
                    <span className="text-[9px] font-sans text-slate-500 block uppercase">
                      Open
                    </span>
                    <strong className="text-slate-900">
                      {section.openingStock.toLocaleString()}
                    </strong>
                  </div>
                  <div className="p-1 rounded bg-white border border-sky-200">
                    <span className="text-[9px] font-sans text-sky-700 block uppercase">
                      Prod
                    </span>
                    <strong className="text-sky-800">
                      {section.totalProd.toLocaleString()}
                    </strong>
                  </div>
                  <div className="p-1 rounded bg-white border border-indigo-200">
                    <span className="text-[9px] font-sans text-indigo-700 block uppercase">
                      Disp
                    </span>
                    <strong className="text-indigo-800">
                      {section.totalDispatch.toLocaleString()}
                    </strong>
                  </div>
                </div>

                {section.orderQty > 0 && (
                  <div className="text-[11px] font-mono font-bold text-indigo-900 bg-white border border-indigo-200 rounded-lg px-2.5 py-1 flex items-center justify-between gap-2">
                    <span className="font-sans text-indigo-700">Order Progress</span>
                    <span>
                      {section.cumOrderProd.toLocaleString()} /{" "}
                      {section.orderQty.toLocaleString()} ({section.orderPct}%)
                    </span>
                  </div>
                )}
              </div>

              <div className="space-y-2 pl-2 border-l-2 border-indigo-200">
                {section.items.map(renderMobileCard)}
              </div>
            </div>
          ));
        })()}
      </div>

      {/* ==================================================================== */}
      {/* DESKTOP MATRIX TABLE (Pinned Left 5 Cols + Scrollable Day Grid)      */}
      {/* ==================================================================== */}
      <div className="hidden md:block bg-white rounded-xl border border-slate-300 shadow-2xs overflow-hidden">
        <div className="overflow-x-auto overflow-y-auto max-h-[72vh]">
          <table className="border-collapse text-[11px] text-left w-max min-w-full">
            <thead className="sticky top-0 z-30">
              {/* Row 1 Header: Pinned Left Labels (rowSpan=2) + Day Headers */}
              <tr className="bg-slate-900 text-white text-[10px] uppercase font-bold tracking-wider">
                <th
                  rowSpan={2}
                  className="sticky left-0 z-40 w-[200px] min-w-[200px] max-w-[200px] px-2.5 py-2 bg-slate-900 border-b border-r border-slate-700 align-middle"
                >
                  Item
                </th>
                <th
                  rowSpan={2}
                  className="sticky left-[200px] z-40 w-[86px] min-w-[86px] max-w-[86px] px-2 py-2 text-right bg-slate-900 border-b border-r border-slate-700 align-middle"
                >
                  Open Stock
                </th>
                <th
                  rowSpan={2}
                  className="sticky left-[286px] z-40 w-[82px] min-w-[82px] max-w-[82px] px-2 py-2 text-right bg-emerald-950 border-b border-r border-slate-700 align-middle text-emerald-200"
                >
                  In Stock
                </th>
                <th
                  rowSpan={2}
                  className="sticky left-[368px] z-40 w-[76px] min-w-[76px] max-w-[76px] px-2 py-2 text-right bg-blue-950 border-b border-r border-slate-700 align-middle text-sky-200"
                >
                  Tot. Prod
                </th>
                <th
                  rowSpan={2}
                  className="sticky left-[444px] z-40 w-[76px] min-w-[76px] max-w-[76px] px-2 py-2 text-right bg-indigo-950 border-b border-r-2 border-slate-600 align-middle text-indigo-200 shadow-[4px_0_8px_-2px_rgba(15,23,42,0.3)]"
                >
                  Tot. Disp
                </th>

                {visibleDayIndices.map((dayIdx) => {
                  const dateStr = raw.dates[dayIdx];
                  const { dayNum, monShort } = formatDayShort(dateStr);
                  const isToday = dateStr === initialTodayIst;
                  return (
                    <th
                      key={`h_${dateStr}`}
                      colSpan={subColCount}
                      className={`px-2 py-1.5 text-center border-b border-r-2 border-slate-600 whitespace-nowrap ${
                        isToday
                          ? "bg-blue-700 text-white"
                          : dayIdx % 2 === 0
                            ? "bg-slate-900 text-slate-100"
                            : "bg-slate-800 text-slate-200"
                      }`}
                    >
                      {dayNum} {monShort}
                      {isToday ? " · TODAY" : ""}
                    </th>
                  );
                })}
              </tr>

              {/* Row 2 Header: Metric Sub-Headers per Day */}
              <tr className="bg-slate-800 text-slate-200 text-[9px] uppercase font-bold">
                {visibleDayIndices.map((dayIdx) => {
                  const dateStr = raw.dates[dayIdx];
                  const isToday = dateStr === initialTodayIst;
                  const subHdrBg = isToday ? "bg-blue-900/90" : "bg-slate-800";
                  return (
                    <React.Fragment key={`sub_${dateStr}`}>
                      <th
                        className={`px-1.5 py-1 text-right border-b border-r border-slate-700 min-w-[46px] text-sky-300 ${subHdrBg}`}
                      >
                        Prod
                      </th>
                      <th
                        className={`px-1.5 py-1 text-right border-b border-r border-slate-700 min-w-[50px] text-sky-200/80 ${subHdrBg}`}
                      >
                        Cum. P
                      </th>
                      <th
                        className={`px-1.5 py-1 text-right border-b border-r border-slate-700 min-w-[48px] text-indigo-300 ${subHdrBg}`}
                      >
                        Disp
                      </th>
                      <th
                        className={`px-1.5 py-1 text-right border-b ${
                          showDailyStock
                            ? "border-r border-slate-700"
                            : "border-r-2 border-slate-600"
                        } min-w-[50px] text-indigo-200/80 ${subHdrBg}`}
                      >
                        Cum. D
                      </th>
                      {showDailyStock && (
                        <th
                          className={`px-1.5 py-1 text-right border-b border-r-2 border-slate-600 min-w-[52px] text-emerald-300 ${subHdrBg}`}
                        >
                          Stk
                        </th>
                      )}
                    </React.Fragment>
                  );
                })}
              </tr>
            </thead>

            <tbody className="divide-y divide-slate-200 font-mono">
              {filteredMonthData.rows.length === 0 ? (
                <tr>
                  <td
                    colSpan={5 + visibleDayIndices.length * subColCount}
                    className="px-4 py-10 text-center text-slate-500 font-sans italic"
                  >
                    No items match the current Search / Active Items filter.
                  </td>
                </tr>
              ) : (() => {
                const renderDesktopItemRow = (row: RunSheetItemRow, rIdx: number) => {
                  const rowBg = rIdx % 2 === 0 ? "bg-white" : "bg-slate-50";
                  const isNegStock = row.currentStock < 0;
                  const hasDistinctCode =
                    row.itemCode &&
                    row.itemCode.trim().toLowerCase() !==
                      row.itemName.trim().toLowerCase();

                  return (
                    <tr
                      key={row.itemKey}
                      className={`${rowBg} hover:bg-sky-50/40 transition-colors`}
                    >
                      {/* Pinned 1: Item */}
                      <td
                        className={`sticky left-0 z-20 w-[200px] min-w-[200px] max-w-[200px] px-2.5 py-1.5 border-r border-slate-200 font-sans ${rowBg}`}
                      >
                        <div className="flex items-center justify-between gap-1.5 min-w-0">
                          <span
                            className="font-bold text-slate-900 truncate"
                            title={
                              hasDistinctCode
                                ? `${row.itemName} (${row.itemCode})`
                                : row.itemName
                            }
                          >
                            {row.itemName}
                          </span>
                          {hasDistinctCode && (
                            <span className="px-1 py-0.2 rounded bg-slate-100 border border-slate-200 text-[9px] font-mono font-semibold text-slate-600 shrink-0">
                              {row.itemCode}
                            </span>
                          )}
                        </div>
                        {row.itemGroupName && (
                          <div className="mt-0.5">
                            <span className="inline-block px-1.5 py-0.2 rounded bg-indigo-50 border border-indigo-200/80 text-[9px] font-semibold text-indigo-700 truncate max-w-full">
                              {row.itemGroupName}
                            </span>
                          </div>
                        )}
                      </td>

                      {/* Pinned 2: Open Stock */}
                      <td
                        className={`sticky left-[200px] z-20 w-[86px] min-w-[86px] max-w-[86px] px-2 py-1.5 text-right border-r border-slate-200 ${rowBg}`}
                      >
                        {isEditMode ? (
                          <input
                            type="number"
                            inputMode="numeric"
                            pattern="[0-9]*"
                            min={0}
                            value={row.openingStock}
                            onFocus={(e) => e.currentTarget.select()}
                            onChange={(e) =>
                              handleOpeningChange(row.itemKey, e.target.value)
                            }
                            className="w-full px-1.5 py-0.5 text-right font-mono font-bold text-xs bg-amber-50 border border-amber-400 rounded text-slate-900 focus:outline-none focus:ring-1 focus:ring-amber-500"
                          />
                        ) : (
                          <span className="font-semibold text-slate-800">
                            {row.openingStock.toLocaleString()}
                          </span>
                        )}
                      </td>

                      {/* Pinned 3: In Stock */}
                      <td
                        className={`sticky left-[286px] z-20 w-[82px] min-w-[82px] max-w-[82px] px-2 py-1.5 text-right border-r border-slate-200 ${rowBg}`}
                      >
                        <span
                          className={`inline-block px-1.5 py-0.5 rounded text-[11px] font-black border ${
                            isNegStock
                              ? "bg-rose-100 text-rose-800 border-rose-300"
                              : "bg-emerald-50 text-emerald-800 border-emerald-200"
                          }`}
                          title={
                            isNegStock
                              ? "Dispatch exceeds Opening Stock + Cumulative Production"
                              : `In Stock = ${row.openingStock} + ${row.totalProd} - ${row.totalDispatch}`
                          }
                        >
                          {row.currentStock.toLocaleString()}
                        </span>
                      </td>

                      {/* Pinned 4: Tot. Prod */}
                      <td
                        className={`sticky left-[368px] z-20 w-[76px] min-w-[76px] max-w-[76px] px-2 py-1.5 text-right font-extrabold text-sky-800 border-r border-slate-200 ${rowBg}`}
                      >
                        {row.totalProd.toLocaleString()}
                      </td>

                      {/* Pinned 5: Tot. Disp */}
                      <td
                        className={`sticky left-[444px] z-20 w-[76px] min-w-[76px] max-w-[76px] px-2 py-1.5 text-right font-extrabold text-indigo-800 border-r-2 border-slate-300 shadow-[4px_0_8px_-2px_rgba(15,23,42,0.12)] ${rowBg}`}
                      >
                        {row.totalDispatch.toLocaleString()}
                      </td>

                      {/* Day Columns */}
                      {visibleDayIndices.map((dayIdx) => {
                        const d = row.days[dayIdx];
                        const isToday = d.date === initialTodayIst;
                        const isNegDay = d.closingStock < 0;
                        const dayTooltip = buildDayTooltip(d);
                        const todayTint = isToday ? "bg-blue-50/40" : "";

                        return (
                          <React.Fragment key={`${row.itemKey}_${d.date}`}>
                            {/* Prod */}
                            <td
                              className={`px-1.5 py-1.5 text-right border-r border-slate-100 tabular-nums ${
                                d.prod > 0
                                  ? "bg-sky-50/60 font-bold text-sky-900"
                                  : `text-slate-300 ${todayTint}`
                              }`}
                              title={dayTooltip}
                            >
                              {d.prod > 0 ? d.prod.toLocaleString() : "—"}
                            </td>

                            {/* Cum. P */}
                            <td
                              className={`px-1.5 py-1.5 text-right border-r border-slate-100 tabular-nums text-slate-600 ${todayTint}`}
                              title={dayTooltip}
                            >
                              {d.cumProd > 0 ? d.cumProd.toLocaleString() : "—"}
                            </td>

                            {/* Disp */}
                            <td
                              className={`px-1 py-1 text-right border-r border-slate-100 tabular-nums ${
                                !isEditMode && d.dispatch > 0
                                  ? "bg-indigo-50/60 font-bold text-indigo-900"
                                  : `text-slate-300 ${todayTint}`
                              }`}
                              title={dayTooltip}
                            >
                              {isEditMode ? (
                                <input
                                  type="number"
                                  inputMode="numeric"
                                  pattern="[0-9]*"
                                  min={0}
                                  value={d.dispatch}
                                  onFocus={(e) => e.currentTarget.select()}
                                  onChange={(e) =>
                                    handleDispatchChange(
                                      row.itemKey,
                                      d.date,
                                      e.target.value
                                    )
                                  }
                                  className="w-12 px-1 py-0.5 text-right font-mono font-bold text-[11px] bg-amber-50 border border-amber-300 rounded text-slate-900 focus:outline-none focus:ring-1 focus:ring-amber-500"
                                />
                              ) : d.dispatch > 0 ? (
                                d.dispatch.toLocaleString()
                              ) : (
                                "—"
                              )}
                            </td>

                            {/* Cum. D */}
                            <td
                              className={`px-1.5 py-1.5 text-right ${
                                showDailyStock
                                  ? "border-r border-slate-100"
                                  : "border-r-2 border-slate-300"
                              } tabular-nums text-slate-600 ${todayTint}`}
                              title={dayTooltip}
                            >
                              {d.cumDispatch > 0
                                ? d.cumDispatch.toLocaleString()
                                : "—"}
                            </td>

                            {/* Optional Stk */}
                            {showDailyStock && (
                              <td
                                className={`px-1.5 py-1.5 text-right border-r-2 border-slate-300 tabular-nums font-bold ${
                                  isNegDay
                                    ? "bg-rose-100 text-rose-800"
                                    : "text-emerald-800 bg-emerald-50/35"
                                }`}
                                title={
                                  isNegDay
                                    ? `Dispatch exceeds Opening Stock + Cumulative Production (${dayTooltip})`
                                    : dayTooltip
                                }
                              >
                                {d.closingStock.toLocaleString()}
                              </td>
                            )}
                          </React.Fragment>
                        );
                      })}
                    </tr>
                  );
                };

                if (!groupByItemGroup) {
                  return filteredMonthData.rows.map((row, rIdx) =>
                    renderDesktopItemRow(row, rIdx)
                  );
                }

                return groupedRunSheetSections.map((section) => {
                  const grpBg = "bg-indigo-50";
                  const isNegGrpStock = section.currentStock < 0;
                  return (
                    <React.Fragment key={`dt_grp_${section.key}`}>
                      <tr className="bg-indigo-50/90 border-y-2 border-indigo-200 font-mono font-extrabold text-slate-900">
                        <td
                          className={`sticky left-0 z-20 w-[200px] min-w-[200px] max-w-[200px] px-2.5 py-2 border-r border-indigo-200 font-sans ${grpBg}`}
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <Layers className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                            <span className="truncate text-xs font-extrabold text-slate-900">
                              {section.label}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 flex-wrap mt-0.5 text-[10px] font-semibold">
                            <span className="text-indigo-700">
                              {section.items.length}{" "}
                              {section.items.length === 1 ? "item" : "items"}
                            </span>
                            {section.group?.clientName && (
                              <span className="text-slate-500 truncate">
                                · {section.group.clientName}
                              </span>
                            )}
                          </div>
                          {section.orderQty > 0 && (
                            <div className="mt-1">
                              <span className="inline-block px-1.5 py-0.2 rounded bg-white border border-indigo-200 text-[9px] font-mono font-bold text-indigo-800">
                                Order: {section.cumOrderProd.toLocaleString()} /{" "}
                                {section.orderQty.toLocaleString()} ({section.orderPct}%)
                              </span>
                            </div>
                          )}
                        </td>
                        <td
                          className={`sticky left-[200px] z-20 w-[86px] min-w-[86px] max-w-[86px] px-2 py-2 text-right border-r border-indigo-200 tabular-nums ${grpBg}`}
                        >
                          {section.openingStock.toLocaleString()}
                        </td>
                        <td
                          className={`sticky left-[286px] z-20 w-[82px] min-w-[82px] max-w-[82px] px-2 py-2 text-right border-r border-indigo-200 tabular-nums ${grpBg} ${
                            isNegGrpStock ? "text-rose-700" : "text-emerald-800"
                          }`}
                        >
                          {section.currentStock.toLocaleString()}
                        </td>
                        <td
                          className={`sticky left-[368px] z-20 w-[76px] min-w-[76px] max-w-[76px] px-2 py-2 text-right border-r border-indigo-200 tabular-nums text-sky-900 ${grpBg}`}
                        >
                          {section.totalProd.toLocaleString()}
                        </td>
                        <td
                          className={`sticky left-[444px] z-20 w-[76px] min-w-[76px] max-w-[76px] px-2 py-2 text-right border-r-2 border-indigo-300 tabular-nums text-indigo-900 shadow-[4px_0_8px_-2px_rgba(15,23,42,0.12)] ${grpBg}`}
                        >
                          {section.totalDispatch.toLocaleString()}
                        </td>
                        {visibleDayIndices.map((dayIdx) => {
                          const gd = section.byDay[dayIdx];
                          return (
                            <React.Fragment key={`${section.key}_${gd.date}`}>
                              <td className="px-1.5 py-2 text-right border-r border-indigo-100 tabular-nums text-sky-900">
                                {gd.prod > 0 ? gd.prod.toLocaleString() : "—"}
                              </td>
                              <td className="px-1.5 py-2 text-right border-r border-indigo-100 tabular-nums text-slate-700">
                                {gd.cumProd > 0 ? gd.cumProd.toLocaleString() : "—"}
                              </td>
                              <td className="px-1.5 py-2 text-right border-r border-indigo-100 tabular-nums text-indigo-900">
                                {gd.dispatch > 0 ? gd.dispatch.toLocaleString() : "—"}
                              </td>
                              <td
                                className={`px-1.5 py-2 text-right ${
                                  showDailyStock
                                    ? "border-r border-indigo-100"
                                    : "border-r-2 border-indigo-300"
                                } tabular-nums text-slate-700`}
                              >
                                {gd.cumDispatch > 0
                                  ? gd.cumDispatch.toLocaleString()
                                  : "—"}
                              </td>
                              {showDailyStock && (
                                <td
                                  className={`px-1.5 py-2 text-right border-r-2 border-indigo-300 tabular-nums ${
                                    gd.closingStock < 0
                                      ? "text-rose-700"
                                      : "text-emerald-800"
                                  }`}
                                >
                                  {gd.closingStock.toLocaleString()}
                                </td>
                              )}
                            </React.Fragment>
                          );
                        })}
                      </tr>
                      {section.items.map((row, rIdx) =>
                        renderDesktopItemRow(row, rIdx)
                      )}
                    </React.Fragment>
                  );
                });
              })()}
            </tbody>

            {/* Grand Total Footer Row */}
            {filteredMonthData.rows.length > 0 && (
              <tfoot className="sticky bottom-0 z-30 bg-slate-100 font-mono font-extrabold text-slate-900 border-t-2 border-slate-400">
                <tr>
                  <td className="sticky left-0 z-40 w-[200px] min-w-[200px] max-w-[200px] px-2.5 py-2 bg-slate-100 border-r border-slate-300 font-sans text-xs uppercase">
                    Totals ({filteredMonthData.rows.length} Items)
                  </td>
                  <td className="sticky left-[200px] z-40 w-[86px] min-w-[86px] max-w-[86px] px-2 py-2 text-right bg-slate-100 border-r border-slate-300 tabular-nums">
                    {filteredMonthData.totals.openingStock.toLocaleString()}
                  </td>
                  <td
                    className={`sticky left-[286px] z-40 w-[82px] min-w-[82px] max-w-[82px] px-2 py-2 text-right bg-slate-100 border-r border-slate-300 tabular-nums ${
                      filteredMonthData.totals.currentStock < 0
                        ? "text-rose-700"
                        : "text-emerald-800"
                    }`}
                  >
                    {filteredMonthData.totals.currentStock.toLocaleString()}
                  </td>
                  <td className="sticky left-[368px] z-40 w-[76px] min-w-[76px] max-w-[76px] px-2 py-2 text-right bg-slate-100 border-r border-slate-300 tabular-nums text-sky-800">
                    {filteredMonthData.totals.totalProd.toLocaleString()}
                  </td>
                  <td className="sticky left-[444px] z-40 w-[76px] min-w-[76px] max-w-[76px] px-2 py-2 text-right bg-slate-100 border-r-2 border-slate-400 tabular-nums text-indigo-800 shadow-[4px_0_8px_-2px_rgba(15,23,42,0.15)]">
                    {filteredMonthData.totals.totalDispatch.toLocaleString()}
                  </td>

                  {visibleDayIndices.map((dayIdx) => {
                    const tot = filteredMonthData.totals.byDay[dayIdx];
                    return (
                      <React.Fragment key={`tot_${tot.date}`}>
                        <td className="px-1.5 py-2 text-right border-r border-slate-200 tabular-nums text-sky-900">
                          {tot.prod > 0 ? tot.prod.toLocaleString() : "—"}
                        </td>
                        <td className="px-1.5 py-2 text-right border-r border-slate-200 tabular-nums text-slate-700">
                          {tot.cumProd > 0 ? tot.cumProd.toLocaleString() : "—"}
                        </td>
                        <td className="px-1.5 py-2 text-right border-r border-slate-200 tabular-nums text-indigo-900">
                          {tot.dispatch > 0
                            ? tot.dispatch.toLocaleString()
                            : "—"}
                        </td>
                        <td
                          className={`px-1.5 py-2 text-right ${
                            showDailyStock
                              ? "border-r border-slate-200"
                              : "border-r-2 border-slate-400"
                          } tabular-nums text-slate-700`}
                        >
                          {tot.cumDispatch > 0
                            ? tot.cumDispatch.toLocaleString()
                            : "—"}
                        </td>
                        {showDailyStock && (
                          <td
                            className={`px-1.5 py-2 text-right border-r-2 border-slate-400 tabular-nums ${
                              tot.closingStock < 0
                                ? "text-rose-700"
                                : "text-emerald-800"
                            }`}
                          >
                            {tot.closingStock.toLocaleString()}
                          </td>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>

      {/* Sticky Mobile Bottom Save Bar when editing with dirty changes */}
      {isEditMode && dirtyCount > 0 && (
        <div
          className={`md:hidden fixed inset-x-0 z-30 bg-slate-900 border-t border-slate-700 px-3 py-2.5 flex items-center justify-between gap-2 shadow-2xl ${
            isPwaMode ? "bottom-[60px]" : "bottom-0 pb-safe"
          }`}
        >
          <span className="text-xs font-bold text-slate-200 truncate">
            {dirtyCount} unsaved change{dirtyCount > 1 ? "s" : ""}
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleDiscardChanges}
              className="min-h-[40px] px-3 py-1.5 rounded-lg bg-slate-800 text-slate-200 border border-slate-600 text-xs font-bold cursor-pointer"
            >
              Discard
            </button>
            <button
              type="button"
              disabled={isSavingSheet}
              onClick={handleSaveChanges}
              className="min-h-[40px] px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
            >
              {isSavingSheet ? <Spinner size="xs" /> : <Save className="w-3.5 h-3.5" />}
              <span>{isSavingSheet ? "Saving..." : "Save Changes"}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default RunSheetView;
