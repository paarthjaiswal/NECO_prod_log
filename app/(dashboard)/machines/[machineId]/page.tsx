"use client";

import React, { useCallback, useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { OperatorKiosk, PRODUCTION_STEP_ID } from "@/components/OperatorKiosk";
import { useDashboardShell } from "@/components/DashboardShellContext";
import { triggerRouteProgressStart } from "@/components/LoadingIndicators";
import { ROUTES, withShiftParams } from "@/lib/routes";

export default function MachineDetailPage() {
  const router = useRouter();
  const params = useParams<{ machineId: string }>();
  const rawMachineId = params?.machineId || "";
  const machineId = decodeURIComponent(
    Array.isArray(rawMachineId) ? rawMachineId[0] : rawMachineId
  );

  const [initialRunNo, setInitialRunNo] = useState<number>(1);
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const qRun = Number(
        new URLSearchParams(window.location.search).get("run")
      );
      if (Number.isFinite(qRun) && qRun > 0) {
        setInitialRunNo(qRun);
      } else {
        setInitialRunNo(1);
      }
    } catch {
      setInitialRunNo(1);
    }
  }, [machineId]);

  const {
    selectedDate,
    selectedShift,
    selectedLine,
    displayRows,
    masterData,
    handleSaveSingleKioskRow,
    handleSaveMachineRuns,
    shiftItemTotals,
    setShiftItemTotals,
    handleSaveKioskShiftProduction,
    shiftInchargeName,
    savedShiftInchargeName,
    setShiftInchargeName,
    handleSaveShiftIncharge,
    isSavingIncharge,
    isShiftLoading,
    handleRefreshMasterData,
    handleRowsChange,
    isSaving,
    isAdmin,
    isShiftLocked,
    shiftLock,
    isPwaMode,
    returnTab,
    setReturnTab,
  } = useDashboardShell();

  const handleSelectMachineId = useCallback(
    (nextId: string | null, runNo?: number) => {
      const shiftParams = {
        date: selectedDate,
        shift: selectedShift,
        line: selectedLine,
      };
      if (nextId === null) {
        setReturnTab(null);
        const backUrl = withShiftParams(ROUTES.MACHINES, shiftParams);
        triggerRouteProgressStart(backUrl);
        router.push(backUrl);
        return;
      }
      const basePath =
        nextId === PRODUCTION_STEP_ID
          ? ROUTES.MACHINES_PRODUCTION
          : ROUTES.MACHINE_DETAIL(nextId);
      const url = withShiftParams(basePath, shiftParams);
      const finalUrl =
        runNo && runNo > 1 && nextId !== PRODUCTION_STEP_ID
          ? `${url}${url.includes("?") ? "&" : "?"}run=${runNo}`
          : url;
      triggerRouteProgressStart(finalUrl);
      router.push(finalUrl);
    },
    [router, selectedDate, selectedShift, selectedLine, setReturnTab]
  );

  const handleReturnBack = useCallback(() => {
    const prevTab = returnTab;
    setReturnTab(null);
    if (prevTab === "sheet") {
      const targetUrl = withShiftParams(ROUTES.DAILY_SHEET, {
        date: selectedDate,
        shift: selectedShift,
        line: selectedLine,
      });
      triggerRouteProgressStart(targetUrl);
      router.push(targetUrl);
    } else if (prevTab === "analytics") {
      triggerRouteProgressStart(ROUTES.ANALYTICS_TAB("product"));
      router.push(ROUTES.ANALYTICS_TAB("product"));
    } else if (prevTab === "settings" || prevTab === "master") {
      triggerRouteProgressStart(ROUTES.MASTER_DATA_TAB("machines"));
      router.push(ROUTES.MASTER_DATA_TAB("machines"));
    } else {
      triggerRouteProgressStart();
      router.back();
    }
  }, [
    returnTab,
    setReturnTab,
    router,
    selectedDate,
    selectedShift,
    selectedLine,
  ]);

  return (
    <OperatorKiosk
      key={`${selectedDate}_${selectedShift}_${selectedLine}`}
      rows={displayRows}
      masterData={masterData}
      selectedDate={selectedDate}
      selectedShift={selectedShift}
      selectedLine={selectedLine}
      selectedMachineId={machineId}
      initialRunNo={initialRunNo}
      keepRouteOnSupervisorBlock={true}
      onSelectMachine={handleSelectMachineId}
      onSelectMachineId={handleSelectMachineId}
      returnTab={returnTab}
      onReturnBack={handleReturnBack}
      onSaveMachine={handleSaveSingleKioskRow}
      onSaveMachineRuns={handleSaveMachineRuns}
      shiftItemTotals={shiftItemTotals}
      onShiftItemTotalsChange={setShiftItemTotals}
      onSaveShiftItemProduction={handleSaveKioskShiftProduction}
      shiftInchargeName={shiftInchargeName}
      savedShiftInchargeName={savedShiftInchargeName}
      onChangeShiftInchargeName={setShiftInchargeName}
      onSaveShiftIncharge={handleSaveShiftIncharge}
      isSavingIncharge={isSavingIncharge}
      isShiftLoading={isShiftLoading}
      onRefreshMasterData={handleRefreshMasterData}
      onRowsChange={handleRowsChange}
      isSaving={isSaving}
      isAdmin={isAdmin}
      isReadOnly={isShiftLocked}
      isShiftLocked={isShiftLocked}
      shiftLock={shiftLock}
      isPwaMode={isPwaMode}
    />
  );
}
