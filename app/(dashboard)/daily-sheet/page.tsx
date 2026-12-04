"use client";

import React from "react";
import { DailyShiftSheet } from "@/components/DailyShiftSheet";
import { useDashboardShell } from "@/components/DashboardShellContext";

export default function DailySheetPage() {
  const {
    selectedDate,
    selectedShift,
    selectedLine,
    displayRows,
    masterData,
    handleRowsChange,
    handleSaveShiftSheet,
    shiftItemTotals,
    setShiftItemTotals,
    shiftInchargeName,
    savedShiftInchargeName,
    setShiftInchargeName,
    handleSaveShiftIncharge,
    isSavingIncharge,
    isShiftLoading,
    isSaving,
    hasUnsavedDraft,
    handleDiscardDraft,
    handleExportExcel,
    handleOpenMachinePage,
    handleRefreshMasterData,
    isAdmin,
    isShiftLocked,
    shiftLock,
  } = useDashboardShell();

  return (
    <DailyShiftSheet
      key={`${selectedDate}_${selectedShift}_${selectedLine}`}
      rows={displayRows}
      masterData={masterData}
      onRowsChange={handleRowsChange}
      onSave={handleSaveShiftSheet}
      onSaveShift={handleSaveShiftSheet}
      shiftItemTotals={shiftItemTotals}
      onShiftItemTotalsChange={setShiftItemTotals}
      shiftInchargeName={shiftInchargeName}
      savedShiftInchargeName={savedShiftInchargeName}
      onChangeShiftInchargeName={setShiftInchargeName}
      onSaveShiftIncharge={handleSaveShiftIncharge}
      isSavingIncharge={isSavingIncharge}
      isShiftLoading={isShiftLoading}
      isSaving={isSaving}
      currentDate={selectedDate}
      selectedDate={selectedDate}
      currentShift={selectedShift}
      selectedShift={selectedShift}
      currentLine={selectedLine}
      selectedLine={selectedLine}
      hasUnsavedDraft={hasUnsavedDraft}
      onDiscardDraft={handleDiscardDraft}
      onExportExcel={handleExportExcel}
      onOpenMachineInKiosk={(machineId?: string) => {
        if (machineId) handleOpenMachinePage({ machineId, fromTab: "sheet" });
      }}
      onOpenMachine={handleOpenMachinePage}
      onRefreshMasterData={handleRefreshMasterData}
      isAdmin={isAdmin}
      isReadOnly={isShiftLocked}
      isShiftLocked={isShiftLocked}
      shiftLock={shiftLock}
    />
  );
}
