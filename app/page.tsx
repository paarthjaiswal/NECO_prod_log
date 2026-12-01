import DashboardClient from "@/components/DashboardClient";
import {
  getMasterData,
  getShiftSheetRows,
  getShiftItemProduction,
  getShiftLineIncharge,
  getFactoryTimeContext,
} from "@/actions/shiftActions";
import { getIsUnitHead } from "@/actions/authActions";
import { getFallbackFactoryTimeContext } from "@/utils/factoryTime";
import { PRODUCTION_LINES, SHIFTS } from "@/data/initialData";
import {
  ActiveTab,
  MasterDataState,
  MachineShiftRow,
  ShiftType,
  ShiftItemProductionRow,
} from "@/types";

export const dynamic = "force-dynamic";

interface HomePageProps {
  searchParams?: Promise<{
    tab?: string;
    date?: string;
    shift?: string;
    line?: string;
    machineId?: string;
  }>;
}

export default async function HomePage({ searchParams }: HomePageProps) {
  const resolvedParams = (await searchParams) ?? {};

  let initialMasterData: MasterDataState = {
    machines: [],
    operators: [],
    items: [],
  };

  let initialRows: MachineShiftRow[] = [];
  let initialShiftItemTotals: ShiftItemProductionRow[] = [];
  let initialShiftInchargeName = "";
  let initialDate = "";
  let initialShift: ShiftType = "Shift A (7AM-3:30PM)";
  let initialLine: string = PRODUCTION_LINES?.[0] ?? "Line 1";
  let initialTab: ActiveTab = "sheet";
  let initialMachineId: string | null = null;
  let isAdmin = false;
  let serverNowIst = "";

  const qTab = (resolvedParams.tab || "").trim();
  if (qTab === "sheet" || qTab === "kiosk" || qTab === "analytics" || qTab === "settings") {
    initialTab = qTab;
  }
  const qMachineId = (resolvedParams.machineId || "").trim();
  if (initialTab === "kiosk" && qMachineId) {
    initialMachineId = qMachineId;
  }

  try {
    const [timeContext, isHead, fetchedMaster] = await Promise.all([
      getFactoryTimeContext(),
      getIsUnitHead(),
      getMasterData(),
    ]);

    isAdmin = isHead;
    serverNowIst = timeContext.serverNowIst;

    if (fetchedMaster) {
      initialMasterData = fetchedMaster;
    }

    const activeMasterLines = (initialMasterData.lines ?? [])
      .filter((l) => l.isActive !== false)
      .map((l) => l.name)
      .filter(Boolean);
    const activeLines =
      activeMasterLines.length > 0 ? activeMasterLines : PRODUCTION_LINES;

    const activeMasterShifts = (initialMasterData.shifts ?? [])
      .filter((s) => s.isActive !== false);
    const activeShiftNames =
      activeMasterShifts.length > 0
        ? (activeMasterShifts.map((s) => s.displayName) as ShiftType[])
        : (SHIFTS as ShiftType[]);

    const qDate = (resolvedParams.date || "").trim();
    initialDate = /^\d{4}-\d{2}-\d{2}$/.test(qDate)
      ? qDate
      : timeContext.activeDate;

    const qShift = (resolvedParams.shift || "").trim();
    const matchedShift = qShift
      ? activeShiftNames.find(
          (s) => s.trim().toLowerCase() === qShift.toLowerCase()
        ) ??
        (activeMasterShifts.find(
          (s) => (s.shiftCode || "").trim().toLowerCase() === qShift.toLowerCase()
        )?.displayName as ShiftType | undefined)
      : undefined;
    initialShift = matchedShift ?? timeContext.autoSelectedShift;

    const qLine = (resolvedParams.line || "").trim();
    const matchedLine = qLine
      ? activeLines.find(
          (l) => l.trim().toLowerCase() === qLine.toLowerCase()
        )
      : undefined;
    initialLine = matchedLine ?? activeLines[0] ?? PRODUCTION_LINES?.[0] ?? "Line 1";

    const [freshRows, freshItemProd, freshInchargeName] = await Promise.all([
      getShiftSheetRows(initialDate, initialShift, initialLine),
      getShiftItemProduction(initialDate, initialShift, initialLine),
      getShiftLineIncharge(initialDate, initialShift, initialLine),
    ]);
    initialRows = freshRows;
    initialShiftItemTotals = freshItemProd;
    initialShiftInchargeName = freshInchargeName || "";
  } catch (error) {
    console.error(
      "Supabase unreachable or error on initial load:",
      error
    );
    if (!initialDate || !serverNowIst) {
      // Safe fallback if timeContext failed completely
      const fallbackCtx = getFallbackFactoryTimeContext();
      const qDate = (resolvedParams.date || "").trim();
      if (!initialDate) {
        initialDate = /^\d{4}-\d{2}-\d{2}$/.test(qDate)
          ? qDate
          : fallbackCtx.activeDate;
      }
      if (!serverNowIst) serverNowIst = fallbackCtx.serverNowIst;
      const qShift = (resolvedParams.shift || "").trim();
      const fallbackMatchedShift = qShift
        ? (SHIFTS as ShiftType[]).find(
            (s) => s.trim().toLowerCase() === qShift.toLowerCase()
          )
        : undefined;
      initialShift = fallbackMatchedShift ?? fallbackCtx.autoSelectedShift;
    }
    const qLine = (resolvedParams.line || "").trim();
    const fallbackMatchedLine = qLine
      ? PRODUCTION_LINES.find(
          (l) => l.trim().toLowerCase() === qLine.toLowerCase()
        )
      : undefined;
    if (fallbackMatchedLine) {
      initialLine = fallbackMatchedLine;
    }
    initialRows = [];
    initialShiftItemTotals = [];
  }

  return (
    <DashboardClient
      initialMasterData={initialMasterData}
      initialRows={initialRows}
      initialShiftItemTotals={initialShiftItemTotals}
      initialShiftInchargeName={initialShiftInchargeName}
      initialDate={initialDate}
      initialShift={initialShift}
      initialLine={initialLine}
      initialTab={initialTab}
      initialMachineId={initialMachineId}
      isAdmin={isAdmin}
      serverNowIst={serverNowIst}
    />
  );
}
