"use client";

import React, { useCallback } from "react";
import { useRouter } from "next/navigation";
import { OperatorKiosk, PRODUCTION_STEP_ID } from "@/components/OperatorKiosk";
import { useDashboardShell } from "@/components/DashboardShellContext";
import { triggerRouteProgressStart } from "@/components/LoadingIndicators";
import { ROUTES, withShiftParams } from "@/lib/routes";

export default function MachinesProductionPage() {
  const router = useRouter();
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
  } = useDashboardShell();

  const handleSelectMachineId = useCallback(
    (nextId: string | null, runNo?: number) => {
      const shiftParams = {
        date: selectedDate,
        shift: selectedShift,
        line: selectedLine,
      };
      if (nextId === null) {
        const targetUrl = withShiftParams(ROUTES.MACHINES, shiftParams);
        triggerRouteProgressStart(targetUrl);
        router.push(targetUrl);
        return;
      }
      if (nextId === PRODUCTION_STEP_ID) return;
      const url = withShiftParams(ROUTES.MACHINE_DETAIL(nextId), shiftParams);
      const finalUrl =
        runNo && runNo > 1 ? `${url}${url.includes("?") ? "&" : "?"}run=${runNo}` : url;
      triggerRouteProgressStart(finalUrl);
      router.push(finalUrl);
    },
    [router, selectedDate, selectedShift, selectedLine]
  );

  return (
    <OperatorKiosk
      key={`${selectedDate}_${selectedShift}_${selectedLine}`}
      rows={displayRows}
      masterData={masterData}
      selectedDate={selectedDate}
      selectedShift={selectedShift}
      selectedLine={selectedLine}
      selectedMachineId={PRODUCTION_STEP_ID}
      keepRouteOnSupervisorBlock={true}
      onSelectMachine={handleSelectMachineId}
      onSelectMachineId={handleSelectMachineId}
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
