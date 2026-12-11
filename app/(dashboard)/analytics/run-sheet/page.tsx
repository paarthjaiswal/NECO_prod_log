import React from "react";
import { getFactoryTimeContext } from "@/actions/shiftActions";
import { getMonthlyRunSheet } from "@/actions/runSheetActions";
import RunSheetView from "@/components/RunSheetView";

export const dynamic = "force-dynamic";

export default async function AnalyticsRunSheetPage() {
  const timeCtx = await getFactoryTimeContext();
  const initialMonthKey = timeCtx.activeDate.slice(0, 7);
  const initialRaw = await getMonthlyRunSheet(initialMonthKey);

  return (
    <RunSheetView
      initialRaw={initialRaw}
      initialTodayIst={timeCtx.activeDate}
    />
  );
}
