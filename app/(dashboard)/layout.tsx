import React from "react";
import { DashboardShellProvider } from "@/components/DashboardShellContext";
import {
  getFactoryTimeContext,
  getMasterData,
} from "@/actions/shiftActions";
import { getIsUnitHead } from "@/actions/authActions";
import { getFallbackFactoryTimeContext } from "@/utils/factoryTime";
import { PRODUCTION_LINES, SHIFTS } from "@/data/initialData";
import { MasterDataState, ShiftType } from "@/types";

export const dynamic = "force-dynamic";

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  let initialMasterData: MasterDataState = {
    machines: [],
    operators: [],
    items: [],
  };
  let initialDate = "";
  let initialShift: ShiftType = SHIFTS[0] as ShiftType;
  let initialLine: string = PRODUCTION_LINES?.[0] ?? "Line 1";
  let isAdmin = false;
  let serverNowIst = "";

  try {
    const [timeContext, isHead, fetchedMaster] = await Promise.all([
      getFactoryTimeContext(),
      getIsUnitHead(),
      getMasterData(),
    ]);

    isAdmin = isHead;
    serverNowIst = timeContext.serverNowIst;
    initialDate = timeContext.activeDate;
    initialShift = timeContext.autoSelectedShift;

    if (fetchedMaster) {
      initialMasterData = fetchedMaster;
    }

    const activeMasterLines = (initialMasterData.lines ?? [])
      .filter((l) => l.isActive !== false)
      .map((l) => l.name)
      .filter(Boolean);
    const activeLines =
      activeMasterLines.length > 0 ? activeMasterLines : PRODUCTION_LINES;
    initialLine = activeLines[0] ?? PRODUCTION_LINES?.[0] ?? "Line 1";
  } catch (error) {
    console.error("Supabase unreachable or error loading layout shell:", error);
    const fallbackCtx = getFallbackFactoryTimeContext();
    initialDate = fallbackCtx.activeDate;
    initialShift = fallbackCtx.autoSelectedShift;
    serverNowIst = fallbackCtx.serverNowIst;
    initialLine = PRODUCTION_LINES?.[0] ?? "Line 1";
  }

  return (
    <DashboardShellProvider
      initialMasterData={initialMasterData}
      initialDate={initialDate}
      initialShift={initialShift}
      initialLine={initialLine}
      isAdmin={isAdmin}
      serverNowIst={serverNowIst}
    >
      {children}
    </DashboardShellProvider>
  );
}
