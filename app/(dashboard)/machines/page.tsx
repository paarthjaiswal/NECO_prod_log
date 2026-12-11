"use client";

import React, { useCallback } from "react";
import { useRouter } from "next/navigation";
import { OperatorKiosk, PRODUCTION_STEP_ID } from "@/components/OperatorKiosk";
import { useDashboardShell } from "@/components/DashboardShellContext";
import { triggerRouteProgressStart } from "@/components/LoadingIndicators";
import { ROUTES, withShiftParams } from "@/lib/routes";

export default function MachinesDirectoryPage() {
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
    (machineId: string | null, runNo?: number) => {
      if (!machineId) return;
      const basePath =
        machineId === PRODUCTION_STEP_ID
          ? ROUTES.MACHINES_PRODUCTION
          : ROUTES.MACHINE_DETAIL(machineId);
      const url = withShiftParams(basePath, {
        date: selectedDate,
        shift: selectedShift,
        line: selectedLine,
      });
      const finalUrl =
        runNo && runNo > 1 && machineId !== PRODUCTION_STEP_ID
          ? `${url}${url.includes("?") ? "&" : "?"}run=${runNo}`
          : url;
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
      selectedMachineId={null}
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
