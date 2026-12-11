"use client";

import React, { useCallback } from "react";
import { useParams, useRouter } from "next/navigation";
import { MachineAnalyticsView } from "@/components/MachineAnalyticsView";
import { useDashboardShell } from "@/components/DashboardShellContext";
import { useAnalyticsState } from "@/components/AnalyticsStateContext";
import { triggerRouteProgressStart } from "@/components/LoadingIndicators";
import { ROUTES, withAnalyticsParams } from "@/lib/routes";

export default function AnalyticsMachineDetailPage() {
  const params = useParams<{ machineId: string }>();
  const router = useRouter();
  const rawId = Array.isArray(params?.machineId)
    ? params.machineId[0]
    : params?.machineId || "";
  const machineId = decodeURIComponent(rawId);

  const { masterData, handleOpenMachinePage } = useDashboardShell();
  const {
    enrichedAllRows,
    qcAttributions,
    fromDate,
    toDate,
    activePreset,
    productMatrixView,
    machineMatrixView,
    machineGroupBy,
    handleDateRangeChange,
  } = useAnalyticsState();

  const analyticsQuery = React.useMemo(
    () => ({
      preset: activePreset,
      from: fromDate,
      to: toDate,
      productView: productMatrixView,
      machineView: machineMatrixView,
      groupBy: machineGroupBy,
    }),
    [
      activePreset,
      fromDate,
      toDate,
      productMatrixView,
      machineMatrixView,
      machineGroupBy,
    ]
  );

  const handleSelectMachine = useCallback(
    (nextMachineId: string) => {
      const targetUrl = withAnalyticsParams(
        ROUTES.ANALYTICS_MACHINE_DETAIL(nextMachineId),
        analyticsQuery
      );
      triggerRouteProgressStart(targetUrl);
      router.push(targetUrl);
    },
    [router, analyticsQuery]
  );

  const handleBackToAnalytics = useCallback(() => {
    const targetUrl = withAnalyticsParams(
      ROUTES.ANALYTICS_TAB("machine"),
      analyticsQuery
    );
    triggerRouteProgressStart(targetUrl);
    router.push(targetUrl);
  }, [router, analyticsQuery]);

  return (
    <div className="w-full space-y-4 pb-12">
      <MachineAnalyticsView
        machineId={machineId}
        onSelectMachine={handleSelectMachine}
        onBackToAnalytics={handleBackToAnalytics}
        onOpenShiftEntry={handleOpenMachinePage}
        enrichedRows={enrichedAllRows}
        masterData={
          masterData || {
            lines: [],
            machines: [],
            items: [],
            operators: [],
            cycleTimes: [],
          }
        }
        fromDate={fromDate}
        toDate={toDate}
        activePreset={activePreset}
        onDateRangeChange={handleDateRangeChange}
        qcDefectAttributions={qcAttributions}
      />
    </div>
  );
}
