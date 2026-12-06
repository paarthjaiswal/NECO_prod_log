"use client";
import React, { useState, useMemo, useEffect } from "react";
import Link from "next/link";
import { ROUTES, MasterDataSectionKey } from "@/lib/routes";
import {
  Sliders,
  Plus,
  Trash2,
  RotateCcw,
  User,
  Factory,
  Package,
  Timer,
  Layers,
  Edit2,
  Check,
  X,
  UserCheck,
} from "lucide-react";
import {
  MasterDataState,
  MachineMaster,
  ItemMaster,
  ProductionLineMaster,
  ShiftMaster,
  MachineItemCycleTime,
  ShiftType,
  OpenMachineParams,
  ShiftIncharge,
} from "@/types";
import {
  upsertMachineMaster,
  updateMachine,
  disableMachineMaster,
  upsertItemMaster,
  updateItemMaster,
  deleteItemMaster,
  addOperatorMaster,
  updateOperatorMaster,
  removeOperatorMaster,
  addShiftIncharge,
  toggleShiftInchargeStatus,
  updateShiftIncharge,
  deleteShiftIncharge,
  upsertMachineItemCycleTime,
  deleteMachineItemCycleTime,
  upsertProductionLine,
  deleteProductionLine,
  upsertShiftMaster,
  deleteShiftMaster,
} from "@/actions/shiftActions";
import {
  getUniqueItems,
  getCanonicalItemId,
  getSiblingItemIds,
} from "@/services/storageService";
import { useFeedback } from "@/context/FeedbackContext";

interface MasterDataSettingsProps {
  masterData: MasterDataState;
  activeSection?: MasterDataSectionKey;
  onRefreshMasterData: () => Promise<void> | void;
  onResetAllDemoData?: () => void;
  isAdmin?: boolean;
  isReadOnly?: boolean;
  onOpenMachine?: (params: OpenMachineParams) => void;
  onRenameOperator?: (oldName: string, newName: string) => void;
  onRenameItem?: (params: {
    id: string;
    oldName: string;
    oldCode?: string;
    oldOperation?: string;
    newName: string;
    newCode: string;
    newOperation?: string;
    operationRenames?: Array<{ oldOp: string; newOp: string }>;
  }) => void;
}

export const MasterDataSettings: React.FC<MasterDataSettingsProps> = ({
  masterData,
  activeSection,
  onRefreshMasterData,
  onResetAllDemoData,
  isAdmin = false,
  onOpenMachine,
  onRenameOperator,
  onRenameItem,
}) => {
  const machines = masterData.machines.filter((m) => m.status !== "idle");
  const { operators, items } = masterData;
  const shiftIncharges = useMemo(
    () => masterData.shiftIncharges ?? [],
    [masterData.shiftIncharges]
  );

  const lineOptions: { id: string; name: string; description?: string | null }[] =
    masterData.lines && masterData.lines.length > 0
      ? masterData.lines
      : [
          { id: "line_1", name: "Line 1", description: "CNC Line" },
          { id: "line_2", name: "Line 2", description: "VMC Line" },
          { id: "line_3", name: "Line 3", description: "Heavy SPM" },
        ];

  const subTab:
    | "machines"
    | "operators"
    | "incharges"
    | "items"
    | "cycle_times"
    | "lines_shifts" =
    activeSection === "cycle-times"
      ? "cycle_times"
      : activeSection === "lines-shifts"
        ? "lines_shifts"
        : activeSection || "machines";

  const [isSubmitting, setIsSubmitting] = useState(false);
  const { runWithFeedback } = useFeedback();

  // ==========================================================================
  // SUB-TAB 1, 2, 3 STATE & HANDLERS (MACHINES, OPERATORS, INCHARGES, ITEMS)
  // ==========================================================================
  const [newOperatorName, setNewOperatorName] = useState("");
  const [newInchargeName, setNewInchargeName] = useState("");
  const [editingInchargeId, setEditingInchargeId] = useState<number | null>(null);
  const [editInchargeName, setEditInchargeName] = useState<string>("");

  const [newMachineName, setNewMachineName] = useState("");
  const [newMachineCode, setNewMachineCode] = useState("");
  const [newMachineType, setNewMachineType] = useState("VMC / CNC");
  const [newMachineLine, setNewMachineLine] = useState("Line 1");
  const [machineLineFilter, setMachineLineFilter] = useState("all");

  // Edit Machine Modal state
  const [editingMachine, setEditingMachine] = useState<MachineMaster | null>(null);
  const [editMachineName, setEditMachineName] = useState<string>("");
  const [editMachineCode, setEditMachineCode] = useState<string>("");
  const [editMachineLine, setEditMachineLine] = useState<string>("Line 1");
  const [editMachineType, setEditMachineType] = useState<string>("");
  const [editMachineStatus, setEditMachineStatus] = useState<
    "active" | "inactive" | "maintenance"
  >("active");
  const [editMachineSortOrder, setEditMachineSortOrder] = useState<string>("");
  const [isSavingMachine, setIsSavingMachine] = useState<boolean>(false);

  const machineCategoryOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const m of masterData.machines || []) {
      const t = (m.type || "").trim();
      if (t && !seen.has(t.toLowerCase())) {
        seen.set(t.toLowerCase(), t);
      }
    }
    return Array.from(seen.values()).sort((a, b) => a.localeCompare(b));
  }, [masterData.machines]);

  useEffect(() => {
    if (!editingMachine) return;
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape" && !isSavingMachine) {
        setEditingMachine(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [editingMachine, isSavingMachine]);

  const openEditMachineModal = (m: MachineMaster) => {
    setEditingMachine(m);
    setEditMachineName(m.name || "");
    setEditMachineCode(m.code || "");
    setEditMachineLine(m.line || lineOptions[0]?.name || "Line 1");
    setEditMachineType(m.type || "");
    const normStatus = (m.status || "").trim().toLowerCase();
    setEditMachineStatus(
      normStatus === "inactive" || normStatus === "maintenance"
        ? normStatus
        : "active"
    );
    setEditMachineSortOrder(
      typeof m.sortOrder === "number" && Number.isFinite(m.sortOrder)
        ? String(m.sortOrder)
        : ""
    );
  };

  const handleSaveMachineEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingMachine || isSavingMachine) return;
    const cleanName = editMachineName.trim();
    const cleanCode = editMachineCode.trim();
    if (!cleanName || !cleanCode) {
      alert("Machine Name and Asset Code are required.");
      return;
    }

    const parsedSort =
      editMachineSortOrder.trim() === ""
        ? undefined
        : Number(editMachineSortOrder.trim());
    if (parsedSort !== undefined && !Number.isFinite(parsedSort)) {
      alert("Sort Order must be a valid number.");
      return;
    }

    setIsSavingMachine(true);
    try {
      await runWithFeedback(
        async () => {
          const res = await updateMachine({
            id: editingMachine.id,
            name: cleanName,
            code: cleanCode,
            line: editMachineLine || lineOptions[0]?.name || "Line 1",
            type: editMachineType.trim() || null,
            status: editMachineStatus,
            sortOrder: parsedSort,
          });
          if (!res.success) {
            throw new Error(res.error || "Failed to update machine.");
          }
          await onRefreshMasterData();
          setEditingMachine(null);
          return res.data;
        },
        {
          loadingMessage: "Updating machine details...",
          successTitle: "Machine Updated",
          successDetail: `Saved changes for "${cleanName}" (${cleanCode})`,
          errorTitle: "Failed to Update Machine",
        }
      );
    } finally {
      setIsSavingMachine(false);
    }
  };

  const [newItemName, setNewItemName] = useState("");
  const [newItemCode, setNewItemCode] = useState("");
  const [newOperation, setNewOperation] = useState("");

  // Inline edit state for Operators & Items
  const [editingOperator, setEditingOperator] = useState<string | null>(null);
  const [editOperatorName, setEditOperatorName] = useState<string>("");

  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editItemName, setEditItemName] = useState<string>("");
  const [editItemCode, setEditItemCode] = useState<string>("");
  const [editSingleOp, setEditSingleOp] = useState<string>("");
  const [isMultiOpEdit, setIsMultiOpEdit] = useState<boolean>(false);
  const [editOpEntries, setEditOpEntries] = useState<
    Array<{ id: string; original: string; current: string }>
  >([]);

  const handleAddMachine = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMachineName.trim()) return;

    const nextNumber = masterData.machines.length + 1;
    const newMachine: MachineMaster = {
      id: `m${Date.now()}`,
      name: newMachineName.trim().toUpperCase(),
      code: newMachineCode.trim().toUpperCase() || `MC-${nextNumber}`,
      line: newMachineLine,
      type: newMachineType.trim(),
      status: "active",
    };

    await runWithFeedback(
      async () => {
        await upsertMachineMaster(newMachine, nextNumber);
        await onRefreshMasterData();
        setNewMachineName("");
        setNewMachineCode("");
      },
      {
        loadingMessage: "Adding machine to matrix...",
        successTitle: "Machine Added",
        successDetail: `Added "${newMachine.name}" to plant directory`,
        errorTitle: "Failed to Add Machine",
      }
    );
  };

  const handleDeleteMachine = async (id: string, name: string) => {
    if (machines.length <= 1) {
      alert("At least one machine must remain in the factory matrix.");
      return;
    }
    if (window.confirm(`Delete machine "${name}" from master data?`)) {
      await runWithFeedback(
        async () => {
          await disableMachineMaster(id);
          await onRefreshMasterData();
        },
        {
          loadingMessage: "Removing machine...",
          successTitle: "Machine Removed",
          successDetail: `Machine "${name}" removed from directory`,
          errorTitle: "Failed to Remove Machine",
        }
      );
    }
  };

  const handleAddOperator = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = newOperatorName.trim();
    if (!cleanName) return;
    if (operators.includes(cleanName)) {
      alert("This operator name already exists.");
      return;
    }

    await runWithFeedback(
      async () => {
        await addOperatorMaster(cleanName);
        await onRefreshMasterData();
        setNewOperatorName("");
      },
      {
        loadingMessage: "Registering operator...",
        successTitle: "Operator Added",
        successDetail: `Operator "${cleanName}" registered`,
        errorTitle: "Failed to Add Operator",
      }
    );
  };

  const handleDeleteOperator = async (opName: string) => {
    if (operators.length <= 1) {
      alert("At least one operator must remain in master records.");
      return;
    }
    if (window.confirm(`Remove operator "${opName}"?`)) {
      await runWithFeedback(
        async () => {
          await removeOperatorMaster(opName);
          await onRefreshMasterData();
        },
        {
          loadingMessage: "Removing operator...",
          successTitle: "Operator Removed",
          successDetail: `Operator "${opName}" deleted`,
          errorTitle: "Failed to Remove Operator",
        }
      );
    }
  };

  const handleSaveOperatorEdit = async (oldName: string) => {
    const cleanNewName = editOperatorName.trim();
    if (!cleanNewName) {
      alert("Operator name cannot be empty.");
      return;
    }
    if (cleanNewName === oldName) {
      setEditingOperator(null);
      return;
    }
    if (
      operators.some(
        (o) =>
          o.toLowerCase() === cleanNewName.toLowerCase() &&
          o.toLowerCase() !== oldName.toLowerCase()
      )
    ) {
      alert("An operator with this name already exists.");
      return;
    }

    await runWithFeedback(
      async () => {
        await updateOperatorMaster({ oldName, newName: cleanNewName });
        if (onRenameOperator) {
          onRenameOperator(oldName, cleanNewName);
        }
        await onRefreshMasterData();
        setEditingOperator(null);
      },
      {
        loadingMessage: "Updating operator...",
        successTitle: "Operator Updated",
        successDetail: `Renamed "${oldName}" to "${cleanNewName}"`,
        errorTitle: "Could Not Update Operator",
      }
    );
  };

  const handleAddIncharge = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = newInchargeName.trim();
    if (!cleanName) return;
    if (
      shiftIncharges.some(
        (inc) => inc.isActive && inc.name.toLowerCase() === cleanName.toLowerCase()
      )
    ) {
      alert("This Shift / Line Incharge name already exists.");
      return;
    }

    await runWithFeedback(
      async () => {
        await addShiftIncharge(cleanName);
        await onRefreshMasterData();
        setNewInchargeName("");
      },
      {
        loadingMessage: "Registering Shift / Line Incharge...",
        successTitle: "Incharge Added",
        successDetail: `Incharge "${cleanName}" registered`,
        errorTitle: "Failed to Add Incharge",
      }
    );
  };

  const handleToggleIncharge = async (incharge: ShiftIncharge) => {
    await runWithFeedback(
      async () => {
        await toggleShiftInchargeStatus(incharge.id, !incharge.isActive);
        await onRefreshMasterData();
      },
      {
        loadingMessage: "Updating Incharge status...",
        successTitle: incharge.isActive ? "Incharge Deactivated" : "Incharge Activated",
        successDetail: `${incharge.name} is now ${incharge.isActive ? "inactive" : "active"}`,
        errorTitle: "Failed to Update Incharge Status",
      }
    );
  };

  const handleSaveInchargeEdit = async (incharge: ShiftIncharge) => {
    const cleanNewName = editInchargeName.trim();
    if (!cleanNewName) {
      alert("Incharge name cannot be empty.");
      return;
    }
    if (cleanNewName === incharge.name) {
      setEditingInchargeId(null);
      return;
    }
    if (
      shiftIncharges.some(
        (inc) =>
          inc.id !== incharge.id &&
          inc.name.toLowerCase() === cleanNewName.toLowerCase()
      )
    ) {
      alert("A Shift / Line Incharge with this name already exists.");
      return;
    }

    await runWithFeedback(
      async () => {
        await updateShiftIncharge({
          id: incharge.id,
          oldName: incharge.name,
          newName: cleanNewName,
        });
        await onRefreshMasterData();
        setEditingInchargeId(null);
      },
      {
        loadingMessage: "Updating Shift / Line Incharge...",
        successTitle: "Incharge Updated",
        successDetail: `Renamed "${incharge.name}" to "${cleanNewName}"`,
        errorTitle: "Could Not Update Incharge",
      }
    );
  };

  const handleDeleteIncharge = async (incharge: ShiftIncharge) => {
    if (window.confirm(`Delete Shift / Line Incharge "${incharge.name}"?`)) {
      await runWithFeedback(
        async () => {
          await deleteShiftIncharge(incharge.id);
          await onRefreshMasterData();
        },
        {
          loadingMessage: "Removing Shift / Line Incharge...",
          successTitle: "Incharge Removed",
          successDetail: `"${incharge.name}" removed from directory`,
          errorTitle: "Failed to Remove Incharge",
        }
      );
    }
  };

  const handleAddItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newItemName.trim() || !newOperation.trim()) return;

    const newItem: ItemMaster = {
      id: `it_${Date.now()}`,
      itemCode: newItemCode.trim().toUpperCase() || `P-${items.length + 1}`,
      itemName: newItemName.trim(),
      operation: newOperation.trim(),
    };

    await runWithFeedback(
      async () => {
        await upsertItemMaster(newItem);
        await onRefreshMasterData();
        setNewItemName("");
        setNewItemCode("");
        setNewOperation("");
      },
      {
        loadingMessage: "Registering component...",
        successTitle: "Component Added",
        successDetail: `Component "${newItem.itemName}" registered`,
        errorTitle: "Failed to Add Component",
      }
    );
  };

  const handleDeleteItem = async (id: string, name: string) => {
    if (items.length <= 1) {
      alert("At least one item must remain in master directory.");
      return;
    }
    if (window.confirm(`Delete part item "${name}"?`)) {
      await runWithFeedback(
        async () => {
          await deleteItemMaster(id);
          await onRefreshMasterData();
        },
        {
          loadingMessage: "Deleting component item...",
          successTitle: "Item Deleted",
          successDetail: `Component "${name}" removed`,
          errorTitle: "Failed to Delete Item",
        }
      );
    }
  };

  const handleSaveItemEdit = async (it: ItemMaster) => {
    const cleanName = editItemName.trim();
    const cleanCode = editItemCode.trim().toUpperCase();
    if (!cleanName) {
      alert("Item name cannot be empty.");
      return;
    }
    if (!cleanCode) {
      alert("Item code cannot be empty.");
      return;
    }

    let newOperation = "";
    const operationRenames: Array<{ oldOp: string; newOp: string }> = [];

    if (isMultiOpEdit) {
      const opList: string[] = [];
      const seen = new Set<string>();
      for (const entry of editOpEntries) {
        const cur = entry.current.trim();
        if (cur && !seen.has(cur.toLowerCase())) {
          seen.add(cur.toLowerCase());
          opList.push(cur);
        }
        const orig = entry.original.trim();
        if (orig && cur && orig.toLowerCase() !== cur.toLowerCase()) {
          operationRenames.push({ oldOp: orig, newOp: cur });
        }
      }
      if (opList.length === 0) {
        alert("At least one operation is required.");
        return;
      }
      newOperation = opList.join(", ");
    } else {
      newOperation = editSingleOp.trim();
      if (!newOperation) {
        alert("Operation cannot be empty.");
        return;
      }
      const oldOp = (it.operation || "").trim();
      if (oldOp && oldOp.toLowerCase() !== newOperation.toLowerCase()) {
        operationRenames.push({ oldOp, newOp: newOperation });
      }
    }

    const isSameName = cleanName === it.itemName;
    const isSameCode = cleanCode === (it.itemCode || "");
    const isSameOp = newOperation === (it.operation || "").trim();
    const hasRenames = operationRenames.length > 0;

    if (isSameName && isSameCode && isSameOp && !hasRenames) {
      setEditingItemId(null);
      return;
    }

    await runWithFeedback(
      async () => {
        const res = await updateItemMaster({
          id: it.id,
          oldName: it.itemName,
          oldCode: it.itemCode,
          oldOperation: it.operation || "",
          newName: cleanName,
          newCode: cleanCode,
          newOperation: newOperation,
          operationRenames,
        });

        if (onRenameItem) {
          onRenameItem({
            id: it.id,
            oldName: it.itemName,
            oldCode: it.itemCode,
            oldOperation: it.operation || "",
            newName: cleanName,
            newCode: cleanCode,
            newOperation: newOperation,
            operationRenames: res?.renames ?? operationRenames,
          });
        }
        await onRefreshMasterData();
        setEditingItemId(null);
      },
      {
        loadingMessage: "Updating item & operations...",
        successTitle: "Item & Operations Updated",
        successDetail: `Updated ${cleanName} (${cleanCode})`,
        errorTitle: "Could Not Update Item",
      }
    );
  };

  // ==========================================================================
  // SUB-TAB 4 HANDLERS: MACHINE x ITEM CYCLE TIMES
  // ==========================================================================
  const [ctMachineId, setCtMachineId] = useState<string>(machines[0]?.id ?? "");
  const [ctItemId, setCtItemId] = useState<string>("");
  const [ctOperation, setCtOperation] = useState<string>("");
  // Stored as string so typing '54' never becomes '054'
  const [ctCycleTime, setCtCycleTime] = useState<string>("");

  const uniqueItems = useMemo(
    () => getUniqueItems(masterData.items ?? []),
    [masterData.items]
  );

  // Extract all operations for the selected item (supports comma-separated or multiple rows with same itemCode/itemName)
  const availableOperations = useMemo(() => {
    if (!ctItemId) return [];
    const siblingIds = getSiblingItemIds(ctItemId, masterData.items ?? []);
    const siblingSet = new Set(siblingIds.map((s) => s.toLowerCase()));

    const matchingItems = (masterData.items ?? []).filter((i) => {
      if (!i) return false;
      return i.id && siblingSet.has(i.id.toLowerCase());
    });

    const opsByLower = new Map<string, string>();
    const addOp = (raw?: string | null) => {
      const clean = (raw || "").trim().replace(/\s+/g, " ");
      if (!clean) return;
      const key = clean.toLowerCase();
      if (!opsByLower.has(key)) opsByLower.set(key, clean);
    };

    matchingItems.forEach((item) => {
      addOp(item.operation);
    });

    // Also include operations configured in machine_item_cycle_times for this item
    (masterData.cycleTimes ?? [])
      .filter((ct) => ct.itemId && siblingSet.has(ct.itemId.toLowerCase()))
      .forEach((ct) => {
        addOp(ct.operation);
      });

    return Array.from(opsByLower.values());
  }, [ctItemId, masterData.items, masterData.cycleTimes]);

  // Auto-fills Operation and existing Cycle Time when Machine, Item, or Operation changes
  const handleSelectCycleTimeTriple = (
    machineId: string,
    itemId: string,
    explicitOperation?: string
  ) => {
    setCtMachineId(machineId);
    setCtItemId(itemId);

    const siblingIds = getSiblingItemIds(itemId, masterData.items ?? []);
    const siblingSet = new Set(siblingIds.map((s) => s.toLowerCase()));

    const selectedItem = (masterData.items ?? []).find(
      (i) => i.id && (i.id === itemId || siblingSet.has(i.id.toLowerCase()))
    );
    if (!selectedItem && siblingIds.length === 0) {
      setCtOperation("");
      setCtCycleTime("");
      return;
    }

    // Determine operation list for this item without splitting on special characters
    const matchingItems = (masterData.items ?? []).filter(
      (i) => i.id && siblingSet.has(i.id.toLowerCase())
    );
    const opsByLower = new Map<string, string>();
    const pushOp = (raw?: string | null) => {
      const clean = (raw || "").trim().replace(/\s+/g, " ");
      if (!clean) return;
      const key = clean.toLowerCase();
      if (!opsByLower.has(key)) opsByLower.set(key, clean);
    };
    matchingItems.forEach((item) => pushOp(item.operation));
    (masterData.cycleTimes ?? [])
      .filter((ct) => ct.itemId && siblingSet.has(ct.itemId.toLowerCase()))
      .forEach((ct) => pushOp(ct.operation));
    const opsList = Array.from(opsByLower.values());

    const chosenOp = explicitOperation ?? opsList[0] ?? selectedItem?.operation ?? "";
    setCtOperation(chosenOp);

    const existingCt = (masterData.cycleTimes ?? []).find(
      (ct) =>
        ct.machineId === machineId &&
        (ct.itemId === itemId || siblingSet.has((ct.itemId || "").toLowerCase())) &&
        ct.operation.toLowerCase() === chosenOp.toLowerCase()
    );

    if (existingCt && existingCt.cycleTime > 0) {
      setCtCycleTime(String(existingCt.cycleTime));
    } else {
      setCtCycleTime("");
    }
  };

  const handleSaveCycleTime = async (e: React.FormEvent) => {
    e.preventDefault();
    const numericCycleTime = parseFloat(ctCycleTime);
    if (!ctMachineId || !ctItemId || !ctOperation.trim() || isNaN(numericCycleTime) || numericCycleTime <= 0) {
      alert("Error: Please enter a valid Cycle Time greater than 0.");
      return;
    }

    setIsSubmitting(true);
    try {
      await runWithFeedback(
        async () => {
          await upsertMachineItemCycleTime({
            machineId: ctMachineId,
            itemId: ctItemId,
            operation: ctOperation.trim(),
            cycleTime: numericCycleTime,
          });
          await onRefreshMasterData();
        },
        {
          loadingMessage: "Saving cycle time...",
          successTitle: "Cycle Time Saved",
          successDetail: `Cycle time configured for ${ctOperation.trim()}`,
          errorTitle: "Failed to Save Cycle Time",
        }
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDeleteCycleTime = async (id?: number) => {
    if (typeof id !== "number") return;
    if (!window.confirm("Remove this cycle time entry?")) return;

    setIsSubmitting(true);
    try {
      await runWithFeedback(
        async () => {
          await deleteMachineItemCycleTime(id);
          await onRefreshMasterData();
        },
        {
          loadingMessage: "Removing cycle time...",
          successTitle: "Cycle Time Removed",
          successDetail: "Entry deleted from lookup table",
          errorTitle: "Failed to Remove Cycle Time",
        }
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  // ==========================================================================
  // SUB-TAB 5 HANDLERS: LINES & SHIFTS
  // ==========================================================================
  const [newLineName, setNewLineName] = useState("");
  const [newLineDesc, setNewLineDesc] = useState("");
  const [newLineMinutes, setNewLineMinutes] = useState<string>("1305");

  // New Shift Form State
  const [newShiftCode, setNewShiftCode] = useState("");
  const [newShiftDisplay, setNewShiftDisplay] = useState("");
  const [newShiftStart, setNewShiftStart] = useState("07:00");
  const [newShiftEnd, setNewShiftEnd] = useState("15:30");
  const [newShiftMins, setNewShiftMins] = useState<string>("465");

  const [lineEdits, setLineEdits] = useState<Record<string, string>>({});
  const [shiftEdits, setShiftEdits] = useState<
    Record<
      string,
      {
        startTime: string;
        endTime: string;
        shiftWorkingMinutes: string;
      }
    >
  >({});

  const handleAddProductionLine = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newLineName.trim()) return;

    setIsSubmitting(true);
    try {
      const cleanName = newLineName.trim();
      const generatedId = cleanName.toLowerCase().replace(/\s+/g, "_");
      await runWithFeedback(
        async () => {
          await upsertProductionLine({
            id: generatedId,
            name: cleanName,
            description: newLineDesc.trim(),
            dailyWorkingMinutes: parseFloat(newLineMinutes) || 1305,
            isActive: true,
            sortOrder: (masterData.lines?.length ?? 3) + 1,
          });
          setNewLineName("");
          setNewLineDesc("");
          setNewLineMinutes("1305");
          await onRefreshMasterData();
        },
        {
          loadingMessage: "Adding production line...",
          successTitle: "Line Added",
          successDetail: `Added line "${cleanName}"`,
          errorTitle: "Failed to Add Line",
        }
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleUpdateLineMinutes = async (line: ProductionLineMaster) => {
    const rawVal = lineEdits[line.id];
    const updatedMins = rawVal !== undefined ? parseFloat(rawVal) : line.dailyWorkingMinutes;

    setIsSubmitting(true);
    try {
      await runWithFeedback(
        async () => {
          await upsertProductionLine({
            id: line.id,
            name: line.name,
            description: line.description ?? "",
            dailyWorkingMinutes: updatedMins || 1305,
            isActive: line.isActive,
            sortOrder: line.sortOrder,
          });
          await onRefreshMasterData();
        },
        {
          loadingMessage: "Updating line hours...",
          successTitle: "Line Updated",
          successDetail: `Updated ${line.name} working time to ${updatedMins || 1305} mins`,
          errorTitle: "Failed to Update Line",
        }
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDeleteLine = async (line: ProductionLineMaster) => {
    if ((masterData.lines?.length ?? 0) <= 1) {
      alert("At least one production line must remain active.");
      return;
    }
    if (!window.confirm(`Delete production line "${line.name}"?`)) return;

    setIsSubmitting(true);
    try {
      await runWithFeedback(
        async () => {
          await deleteProductionLine(line.id);
          await onRefreshMasterData();
        },
        {
          loadingMessage: "Deleting production line...",
          successTitle: "Line Deleted",
          successDetail: `Deleted line "${line.name}"`,
          errorTitle: "Failed to Delete Line",
        }
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleAddShift = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newShiftCode.trim()) return;

    const code = newShiftCode.trim();
    const display =
      newShiftDisplay.trim() || `${code} (${newShiftStart}-${newShiftEnd})`;
    const generatedId = code.toLowerCase().replace(/\s+/g, "_");

    setIsSubmitting(true);
    try {
      await runWithFeedback(
        async () => {
          await upsertShiftMaster({
            id: generatedId,
            shiftCode: code,
            displayName: display as ShiftType,
            startTime: `${newShiftStart}:00`,
            endTime: `${newShiftEnd}:00`,
            restBreakMinutes: 30,
            cleaningBreakMinutes: 15,
            shiftWorkingMinutes: parseFloat(newShiftMins) || 465,
            totalWorkingMinutesRef: 1305,
            isActive: true,
            sortOrder: (masterData.shifts?.length ?? 3) + 1,
          });
          setNewShiftCode("");
          setNewShiftDisplay("");
          setNewShiftMins("465");
          await onRefreshMasterData();
        },
        {
          loadingMessage: "Adding shift...",
          successTitle: "Shift Added",
          successDetail: `Added shift "${display}"`,
          errorTitle: "Failed to Add Shift",
        }
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleUpdateShift = async (shift: ShiftMaster) => {
    const draft = shiftEdits[shift.id] ?? {
      startTime: shift.startTime,
      endTime: shift.endTime,
      shiftWorkingMinutes: String(shift.shiftWorkingMinutes),
    };

    setIsSubmitting(true);
    try {
      await runWithFeedback(
        async () => {
          await upsertShiftMaster({
            id: shift.id,
            shiftCode: shift.shiftCode,
            displayName: shift.displayName as ShiftType,
            startTime: draft.startTime,
            endTime: draft.endTime,
            restBreakMinutes: shift.restBreakMinutes ?? 30,
            cleaningBreakMinutes: shift.cleaningBreakMinutes ?? 15,
            shiftWorkingMinutes: parseFloat(draft.shiftWorkingMinutes) || 465,
            totalWorkingMinutesRef: shift.totalWorkingMinutesRef ?? 1305,
            isActive: shift.isActive,
            sortOrder: shift.sortOrder,
          });
          await onRefreshMasterData();
        },
        {
          loadingMessage: "Updating shift timing...",
          successTitle: "Shift Updated",
          successDetail: `Updated ${shift.displayName}`,
          errorTitle: "Failed to Update Shift",
        }
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDeleteShift = async (shift: ShiftMaster) => {
    if ((masterData.shifts?.length ?? 0) <= 1) {
      alert("At least one shift must remain active.");
      return;
    }
    if (!window.confirm(`Delete shift "${shift.displayName}"?`)) return;

    setIsSubmitting(true);
    try {
      await runWithFeedback(
        async () => {
          await deleteShiftMaster(shift.id);
          await onRefreshMasterData();
        },
        {
          loadingMessage: "Deleting shift...",
          successTitle: "Shift Deleted",
          successDetail: `Deleted shift "${shift.displayName}"`,
          errorTitle: "Failed to Delete Shift",
        }
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="w-full space-y-6">
      {/* Top Banner */}
      <div className="bg-white rounded-lg border border-slate-200 p-4 shadow-2xs flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-bold text-slate-900 tracking-tight flex items-center gap-2">
            <Sliders className="w-4 h-4 text-slate-700" />
            <span>Master Data & Factory Parameters</span>
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Manage client machines, operators, components, machine cycle times, and shift timings.
          </p>
        </div>

        {onResetAllDemoData && (
          <button
            onClick={onResetAllDemoData}
            className="px-3 py-1.5 text-xs text-rose-700 hover:text-rose-900 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded font-semibold flex items-center gap-1.5 transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset All Demo Data to Defaults</span>
          </button>
        )}
      </div>

      {/* Sub Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-2">
        <Link
          href={ROUTES.MASTER_DATA_TAB("machines")}
          prefetch={true}
          className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold transition-colors ${
            subTab === "machines"
              ? "bg-slate-900 text-white"
              : "text-slate-600 hover:text-slate-900 hover:bg-slate-100"
          }`}
        >
          <Factory className="w-3.5 h-3.5" />
          <span>Machines Directory ({machines.length})</span>
        </Link>

        <Link
          href={ROUTES.MASTER_DATA_TAB("operators")}
          prefetch={true}
          className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold transition-colors ${
            subTab === "operators"
              ? "bg-slate-900 text-white"
              : "text-slate-600 hover:text-slate-900 hover:bg-slate-100"
          }`}
        >
          <User className="w-3.5 h-3.5" />
          <span>Shift Operators ({operators.length})</span>
        </Link>

        <Link
          href={ROUTES.MASTER_DATA_TAB("incharges")}
          prefetch={true}
          className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold transition-colors ${
            subTab === "incharges"
              ? "bg-slate-900 text-white"
              : "text-slate-600 hover:text-slate-900 hover:bg-slate-100"
          }`}
        >
          <UserCheck className="w-3.5 h-3.5" />
          <span>Shift / Line Incharges ({shiftIncharges.length})</span>
        </Link>

        <Link
          href={ROUTES.MASTER_DATA_TAB("items")}
          prefetch={true}
          className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold transition-colors ${
            subTab === "items"
              ? "bg-slate-900 text-white"
              : "text-slate-600 hover:text-slate-900 hover:bg-slate-100"
          }`}
        >
          <Package className="w-3.5 h-3.5" />
          <span>Components & Operations ({items.length})</span>
        </Link>

        <Link
          href={ROUTES.MASTER_DATA_TAB("cycle-times")}
          prefetch={true}
          className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold transition-colors ${
            subTab === "cycle_times"
              ? "bg-slate-900 text-white"
              : "text-slate-600 hover:text-slate-900 hover:bg-slate-100"
          }`}
        >
          <Timer className="w-3.5 h-3.5" />
          <span>Machine × Item Cycle Times ({(masterData.cycleTimes ?? []).length})</span>
        </Link>

        <Link
          href={ROUTES.MASTER_DATA_TAB("lines-shifts")}
          prefetch={true}
          className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-bold transition-colors ${
            subTab === "lines_shifts"
              ? "bg-slate-900 text-white"
              : "text-slate-600 hover:text-slate-900 hover:bg-slate-100"
          }`}
        >
          <Layers className="w-3.5 h-3.5" />
          <span>Lines, Shifts & Working Time</span>
        </Link>
      </div>

      {/* SUB-TAB 1: MACHINES */}
      {subTab === "machines" && (
        <div className="space-y-5">
          <form
            onSubmit={handleAddMachine}
            className="bg-white p-4 rounded-lg border border-slate-200 shadow-2xs space-y-3"
          >
            <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
              <Plus className="w-3.5 h-3.5 text-emerald-600" />
              <span>Add New Shop Floor Machine</span>
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Machine Name (e.g. MAZAK-122) <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  inputMode="text"
                  enterKeyHint="next"
                  placeholder="e.g. MAZAK-122"
                  value={newMachineName}
                  onChange={(e) => setNewMachineName(e.target.value)}
                  className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 text-base md:text-xs border border-slate-300 rounded focus:border-slate-800 focus:outline-none"
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Production Line <span className="text-rose-500">*</span>
                </label>
                <select
                  value={newMachineLine}
                  onChange={(e) => setNewMachineLine(e.target.value)}
                  className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 text-base md:text-xs border border-slate-300 rounded focus:border-slate-800 focus:outline-none bg-white font-medium"
                >
                  {lineOptions.map((line) => (
                    <option key={line.id} value={line.name}>
                      {`${line.name}${line.description ? ` (${line.description})` : ""}`}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Machine Code
                </label>
                <input
                  type="text"
                  inputMode="text"
                  enterKeyHint="next"
                  placeholder="e.g. MZ-122"
                  value={newMachineCode}
                  onChange={(e) => setNewMachineCode(e.target.value)}
                  className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 text-base md:text-xs border border-slate-300 rounded focus:border-slate-800 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Equipment Category
                </label>
                <input
                  type="text"
                  inputMode="text"
                  enterKeyHint="done"
                  list="machine-category-options"
                  placeholder="e.g. CNC Turning, VMC"
                  value={newMachineType}
                  onChange={(e) => setNewMachineType(e.target.value)}
                  className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 text-base md:text-xs border border-slate-300 rounded focus:border-slate-800 focus:outline-none"
                />
                <datalist id="machine-category-options">
                  {machineCategoryOptions.map((cat) => (
                    <option key={cat} value={cat} />
                  ))}
                </datalist>
              </div>
            </div>

            <div className="flex justify-end pt-1">
              <button
                type="submit"
                className="px-4 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded text-xs font-bold flex items-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5 text-emerald-400" />
                <span>Add Machine to Floor Matrix</span>
              </button>
            </div>
          </form>

          <div className="bg-white rounded-lg border border-slate-200 overflow-hidden shadow-2xs">
            <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-3 text-xs">
              <span className="font-bold text-slate-800">
                Machines Directory (
                {
                  machines.filter(
                    (m) =>
                      machineLineFilter === "all" ||
                      (m.line || "Line 1") === machineLineFilter
                  ).length
                }{" "}
                shown)
              </span>

              <div className="flex items-center gap-2">
                <span className="text-slate-500 font-medium">Filter by Line:</span>
                <select
                  value={machineLineFilter}
                  onChange={(e) => setMachineLineFilter(e.target.value)}
                  className="bg-white border border-slate-300 rounded px-2 py-1 text-xs font-medium text-slate-800 focus:outline-none focus:border-slate-800"
                >
                  <option value="all">All Lines</option>
                  {lineOptions.map((line) => (
                    <option key={line.id} value={line.name}>
                      {line.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <table className="w-full text-xs text-left">
              <thead className="bg-slate-900 text-slate-100 uppercase text-[11px] font-semibold">
                <tr>
                  <th className="px-3 py-2.5 text-center w-14">#</th>
                  <th className="px-3 py-2.5">Machine Label</th>
                  <th className="px-3 py-2.5">Production Line</th>
                  <th className="px-3 py-2.5">Asset Code</th>
                  <th className="px-3 py-2.5">Category / Type</th>
                  <th className="px-3 py-2.5 text-center">Status</th>
                  <th className="px-3 py-2.5 text-right w-24">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {machines
                  .filter(
                    (m) =>
                      machineLineFilter === "all" ||
                      (m.line || "Line 1") === machineLineFilter
                  )
                  .map((m, idx) => {
                    const normStatus = (m.status || "active").trim().toLowerCase();
                    const statusBadge =
                      normStatus === "maintenance"
                        ? {
                            label: "Maintenance",
                            cls: "bg-amber-100 text-amber-800",
                          }
                        : normStatus === "inactive"
                          ? {
                              label: "Inactive",
                              cls: "bg-slate-200 text-slate-700",
                            }
                          : {
                              label: "Operational",
                              cls: "bg-emerald-100 text-emerald-800",
                            };

                    return (
                      <tr key={m.id} className="hover:bg-slate-50">
                        <td className="px-3 py-2 text-center font-mono font-bold text-slate-500">
                          {idx + 1}
                        </td>
                        <td className="px-3 py-2 font-bold text-slate-900">
                          {onOpenMachine ? (
                            <button
                              type="button"
                              onClick={() =>
                                onOpenMachine({
                                  machineId: m.id,
                                  line: m.line,
                                  fromTab: "master",
                                })
                              }
                              className="text-left font-bold text-slate-900 hover:text-blue-700 hover:underline cursor-pointer"
                              title={`Open ${m.name} in Operator Kiosk`}
                            >
                              {m.name}
                            </button>
                          ) : (
                            m.name
                          )}
                        </td>
                        <td className="px-3 py-2">
                          <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-slate-100 text-slate-800 border border-slate-200">
                            {m.line || "Line 1"}
                          </span>
                        </td>
                        <td className="px-3 py-2 font-mono text-slate-600">{m.code}</td>
                        <td className="px-3 py-2 text-slate-600">
                          {m.type?.trim() ? (
                            m.type
                          ) : (
                            <span className="text-slate-400 italic">Uncategorized</span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-center">
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-semibold ${statusBadge.cls}`}
                          >
                            {statusBadge.label}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-right">
                          <div className="inline-flex items-center justify-end gap-1">
                            <button
                              type="button"
                              onClick={() => openEditMachineModal(m)}
                              className="p-1 text-slate-400 hover:text-blue-600 transition-colors cursor-pointer"
                              title={`Edit ${m.name}`}
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>
                            {isAdmin && (
                              <button
                                type="button"
                                onClick={() => handleDeleteMachine(m.id, m.name)}
                                className="p-1 text-slate-400 hover:text-rose-600 transition-colors cursor-pointer"
                                title="Delete machine"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SUB-TAB 2: OPERATORS */}
      {subTab === "operators" && (
        <div className="space-y-5">
          <form
            onSubmit={handleAddOperator}
            className="bg-white p-4 rounded-lg border border-slate-200 shadow-2xs space-y-3"
          >
            <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
              <Plus className="w-3.5 h-3.5 text-emerald-600" />
              <span>Register New Operator / Technician</span>
            </h3>

            <div className="flex items-center gap-3">
              <input
                type="text"
                inputMode="text"
                enterKeyHint="done"
                placeholder="Full Name (e.g. Kailash Chand)"
                value={newOperatorName}
                onChange={(e) => setNewOperatorName(e.target.value)}
                className="flex-1 min-h-[44px] md:min-h-0 px-3 py-1.5 text-base md:text-xs border border-slate-300 rounded focus:border-slate-800 focus:outline-none"
                required
              />
              <button
                type="submit"
                className="px-4 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5 text-emerald-400" />
                <span>Add Operator</span>
              </button>
            </div>
          </form>

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
            {operators.map((op, idx) => {
              const isEditing = editingOperator === op;
              return (
                <div
                  key={op}
                  className="bg-white p-3 rounded-lg border border-slate-200 shadow-2xs flex items-center justify-between gap-2"
                >
                  {isEditing ? (
                    <div className="flex items-center gap-1.5 flex-1 min-w-0">
                      <input
                        type="text"
                        inputMode="text"
                        enterKeyHint="done"
                        value={editOperatorName}
                        onChange={(e) => setEditOperatorName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            handleSaveOperatorEdit(op);
                          } else if (e.key === "Escape") {
                            setEditingOperator(null);
                          }
                        }}
                        autoFocus
                        className="flex-1 min-h-[44px] md:min-h-0 px-2 py-1 text-base md:text-xs font-bold border border-slate-300 rounded focus:border-slate-800 focus:outline-none bg-slate-50 focus:bg-white"
                        placeholder="Operator Name"
                      />
                      <button
                        type="button"
                        onClick={() => handleSaveOperatorEdit(op)}
                        className="px-2 py-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded text-[11px] font-bold flex items-center gap-1 shadow-2xs cursor-pointer"
                        title="Save (Enter)"
                      >
                        <Check className="w-3 h-3" />
                        <span>Save</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingOperator(null)}
                        className="px-2 py-1 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded text-[11px] font-semibold cursor-pointer"
                        title="Cancel (Esc)"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-7 h-7 rounded bg-slate-100 flex items-center justify-center font-bold text-slate-700 text-xs shrink-0">
                          {op.charAt(0)}
                        </div>
                        <div className="min-w-0">
                          <h4 className="font-bold text-xs text-slate-900 truncate">{op}</h4>
                          <span className="text-[10px] text-slate-500 font-mono">
                            Operator #{idx + 1}
                          </span>
                        </div>
                      </div>

                      {isAdmin && (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingOperator(op);
                              setEditOperatorName(op);
                            }}
                            className="p-1 text-slate-400 hover:text-blue-600 transition-colors cursor-pointer"
                            title="Edit operator name"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteOperator(op)}
                            className="p-1 text-slate-400 hover:text-rose-600 transition-colors cursor-pointer"
                            title="Remove operator"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* SUB-TAB 2B: SHIFT / LINE INCHARGES */}
      {subTab === "incharges" && (
        <div className="space-y-5">
          <form
            onSubmit={handleAddIncharge}
            className="bg-white p-4 rounded-lg border border-slate-200 shadow-2xs space-y-3"
          >
            <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
              <Plus className="w-3.5 h-3.5 text-emerald-600" />
              <span>Register Shift / Line Incharge (or Unit Head)</span>
            </h3>

            <div className="flex items-center gap-3">
              <input
                type="text"
                inputMode="text"
                enterKeyHint="done"
                placeholder="e.g., Ramesh Kumar or Unit Head"
                value={newInchargeName}
                onChange={(e) => setNewInchargeName(e.target.value)}
                className="flex-1 min-h-[44px] md:min-h-0 px-3 py-1.5 text-base md:text-xs border border-slate-300 rounded focus:border-slate-800 focus:outline-none"
                required
              />
              <button
                type="submit"
                className="px-4 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded text-xs font-bold flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5 text-emerald-400" />
                <span>Add Incharge</span>
              </button>
            </div>
          </form>

          {shiftIncharges.length === 0 ? (
            <div className="bg-white p-6 rounded-lg border border-slate-200 text-center text-xs text-slate-500 italic">
              No Shift / Line Incharges registered yet. Add your line supervisors or Unit Head above.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
              {shiftIncharges.map((inc, idx) => {
                const isEditing = editingInchargeId === inc.id;
                return (
                  <div
                    key={inc.id || inc.name}
                    className={`bg-white p-3 rounded-lg border shadow-2xs flex items-center justify-between gap-2 ${
                      inc.isActive ? "border-slate-200" : "border-slate-200 bg-slate-50/70 opacity-75"
                    }`}
                  >
                    {isEditing ? (
                      <div className="flex items-center gap-1.5 flex-1 min-w-0">
                        <input
                          type="text"
                          inputMode="text"
                          enterKeyHint="done"
                          value={editInchargeName}
                          onChange={(e) => setEditInchargeName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              handleSaveInchargeEdit(inc);
                            } else if (e.key === "Escape") {
                              setEditingInchargeId(null);
                            }
                          }}
                          autoFocus
                          className="flex-1 min-h-[44px] md:min-h-0 px-2 py-1 text-base md:text-xs font-bold border border-slate-300 rounded focus:border-slate-800 focus:outline-none bg-slate-50 focus:bg-white"
                          placeholder="Incharge Name"
                        />
                        <button
                          type="button"
                          onClick={() => handleSaveInchargeEdit(inc)}
                          className="px-2 py-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded text-[11px] font-bold flex items-center gap-1 shadow-2xs cursor-pointer"
                          title="Save (Enter)"
                        >
                          <Check className="w-3 h-3" />
                          <span>Save</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingInchargeId(null)}
                          className="px-2 py-1 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded text-[11px] font-semibold cursor-pointer"
                          title="Cancel (Esc)"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className="w-7 h-7 rounded bg-indigo-50 border border-indigo-200 flex items-center justify-center font-bold text-indigo-700 text-xs shrink-0">
                            {inc.name.charAt(0).toUpperCase()}
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <h4 className="font-bold text-xs text-slate-900 truncate">
                                {inc.name}
                              </h4>
                              <span
                                className={`px-1.5 py-0.2 rounded text-[9px] font-bold border shrink-0 ${
                                  inc.isActive
                                    ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                                    : "bg-slate-100 text-slate-500 border-slate-300"
                                }`}
                              >
                                {inc.isActive ? "Active" : "Inactive"}
                              </span>
                            </div>
                            <span className="text-[10px] text-slate-500 font-mono">
                              Incharge #{idx + 1}
                            </span>
                          </div>
                        </div>

                        {isAdmin && (
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleToggleIncharge(inc)}
                              className={`px-1.5 py-0.5 rounded text-[10px] font-bold border transition-colors cursor-pointer ${
                                inc.isActive
                                  ? "bg-slate-100 hover:bg-amber-50 text-slate-600 hover:text-amber-700 border-slate-300"
                                  : "bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border-emerald-300"
                              }`}
                              title={inc.isActive ? "Mark inactive" : "Mark active"}
                            >
                              {inc.isActive ? "Disable" : "Enable"}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingInchargeId(inc.id);
                                setEditInchargeName(inc.name);
                              }}
                              className="p-1 text-slate-400 hover:text-blue-600 transition-colors cursor-pointer"
                              title="Edit incharge name"
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteIncharge(inc)}
                              className="p-1 text-slate-400 hover:text-rose-600 transition-colors cursor-pointer"
                              title="Remove incharge"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* SUB-TAB 3: ITEMS & OPERATIONS (Std Output Removed) */}
      {subTab === "items" && (
        <div className="space-y-5">
          <form
            onSubmit={handleAddItem}
            className="bg-white p-4 rounded-lg border border-slate-200 shadow-2xs space-y-3"
          >
            <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
              <Plus className="w-3.5 h-3.5 text-emerald-600" />
              <span>Define New Machining Part & Operations</span>
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Item / Part Name <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  inputMode="text"
                  enterKeyHint="next"
                  placeholder="e.g. Pinion Gear PG-90"
                  value={newItemName}
                  onChange={(e) => setNewItemName(e.target.value)}
                  className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 text-base md:text-xs border border-slate-300 rounded focus:border-slate-800 focus:outline-none"
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Part Code
                </label>
                <input
                  type="text"
                  inputMode="text"
                  enterKeyHint="next"
                  placeholder="e.g. PG-90"
                  value={newItemCode}
                  onChange={(e) => setNewItemCode(e.target.value)}
                  className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 text-base md:text-xs border border-slate-300 rounded focus:border-slate-800 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Operation(s) <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  inputMode="text"
                  enterKeyHint="done"
                  placeholder="e.g. OP-10 Turning (or OP-10, OP-20)"
                  value={newOperation}
                  onChange={(e) => setNewOperation(e.target.value)}
                  className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 text-base md:text-xs border border-slate-300 rounded focus:border-slate-800 focus:outline-none"
                  required
                />
              </div>
            </div>

            <div className="flex justify-end pt-1">
              <button
                type="submit"
                className="px-4 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded text-xs font-bold flex items-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5 text-emerald-400" />
                <span>Register Part</span>
              </button>
            </div>
          </form>

          <div className="bg-white rounded-lg border border-slate-200 overflow-hidden shadow-2xs">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-900 text-slate-100 uppercase text-[11px] font-semibold">
                <tr>
                  <th className="px-3 py-2.5">Part Code</th>
                  <th className="px-3 py-2.5">Component / Item Name</th>
                  <th className="px-3 py-2.5">Operations</th>
                  <th className="px-3 py-2.5 text-right w-24">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {items.map((it) => {
                  const isEditing = editingItemId === it.id;
                  return (
                    <tr key={it.id} className="hover:bg-slate-50 transition-colors">
                      <td className="px-3 py-2 font-mono font-bold text-slate-700">
                        {isEditing ? (
                          <input
                            type="text"
                            inputMode="text"
                            enterKeyHint="next"
                            value={editItemCode}
                            onChange={(e) => setEditItemCode(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                handleSaveItemEdit(it);
                              } else if (e.key === "Escape") {
                                setEditingItemId(null);
                              }
                            }}
                            className="w-full max-w-[140px] min-h-[44px] md:min-h-0 px-2 py-1 text-base md:text-xs font-mono font-bold border border-slate-300 rounded focus:border-slate-800 focus:outline-none bg-slate-50 focus:bg-white"
                            placeholder="Part Code"
                          />
                        ) : (
                          it.itemCode
                        )}
                      </td>
                      <td className="px-3 py-2 font-bold text-slate-900">
                        {isEditing ? (
                          <input
                            type="text"
                            inputMode="text"
                            enterKeyHint="next"
                            value={editItemName}
                            onChange={(e) => setEditItemName(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                handleSaveItemEdit(it);
                              } else if (e.key === "Escape") {
                                setEditingItemId(null);
                              }
                            }}
                            autoFocus
                            className="w-full min-h-[44px] md:min-h-0 px-2 py-1 text-base md:text-xs font-bold border border-slate-300 rounded focus:border-slate-800 focus:outline-none bg-slate-50 focus:bg-white"
                            placeholder="Component / Item Name"
                          />
                        ) : (
                          it.itemName
                        )}
                      </td>
                      <td className="px-3 py-2 text-slate-600">
                        {isEditing ? (
                          isMultiOpEdit ? (
                            <div className="space-y-1.5 py-1">
                              <div className="flex flex-wrap gap-1.5 items-center">
                                {editOpEntries.map((entry, idx) => (
                                  <div
                                    key={entry.id}
                                    className="inline-flex items-center gap-1 bg-slate-100 border border-slate-300 rounded px-1.5 py-0.5 text-xs"
                                  >
                                    <input
                                      type="text"
                                      inputMode="text"
                                      enterKeyHint="done"
                                      value={entry.current}
                                      onChange={(e) => {
                                        const val = e.target.value;
                                        setEditOpEntries((prev) =>
                                          prev.map((op) =>
                                            op.id === entry.id ? { ...op, current: val } : op
                                          )
                                        );
                                      }}
                                      onKeyDown={(e) => {
                                        if (e.key === "Enter") {
                                          e.preventDefault();
                                          handleSaveItemEdit(it);
                                        } else if (e.key === "Escape") {
                                          setEditingItemId(null);
                                        }
                                      }}
                                      className="w-24 px-1 py-0.5 bg-white border border-slate-200 rounded text-xs text-slate-800 font-medium focus:outline-none focus:border-slate-800"
                                      placeholder={`Op #${idx + 1}`}
                                    />
                                    {editOpEntries.length > 1 && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setEditOpEntries((prev) =>
                                            prev.filter((op) => op.id !== entry.id)
                                          );
                                        }}
                                        className="text-slate-400 hover:text-rose-600 cursor-pointer p-0.5"
                                        title="Remove operation"
                                      >
                                        <X className="w-3 h-3" />
                                      </button>
                                    )}
                                  </div>
                                ))}
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditOpEntries((prev) => [
                                      ...prev,
                                      {
                                        id: `op_${Date.now()}_${Math.random()}`,
                                        original: "",
                                        current: "",
                                      },
                                    ]);
                                  }}
                                  className="inline-flex items-center gap-0.5 px-2 py-0.5 text-[11px] font-semibold text-blue-700 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded cursor-pointer"
                                  title="Add another operation"
                                >
                                  <Plus className="w-3 h-3" />
                                  <span>Add Op</span>
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="flex items-center gap-1.5">
                              <input
                                type="text"
                                inputMode="text"
                                enterKeyHint="done"
                                value={editSingleOp}
                                onChange={(e) => setEditSingleOp(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") {
                                    e.preventDefault();
                                    handleSaveItemEdit(it);
                                  } else if (e.key === "Escape") {
                                    setEditingItemId(null);
                                  }
                                }}
                                className="w-full min-h-[44px] md:min-h-0 px-2 py-1 text-base md:text-xs border border-slate-300 rounded focus:border-slate-800 focus:outline-none bg-slate-50 focus:bg-white"
                                placeholder="Operation (e.g. OP-10 Turning)"
                              />
                              <button
                                type="button"
                                onClick={() => {
                                  const parts = editSingleOp
                                    .split(",")
                                    .map((p) => p.trim())
                                    .filter(Boolean);
                                  const initial =
                                    parts.length > 0 ? parts : [editSingleOp.trim() || ""];
                                  setEditOpEntries(
                                    initial.map((p, idx) => ({
                                      id: `op_${idx}_${Date.now()}`,
                                      original: p,
                                      current: p,
                                    }))
                                  );
                                  setIsMultiOpEdit(true);
                                }}
                                className="shrink-0 px-1.5 py-1 text-[10px] font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded cursor-pointer"
                                title="Split into multiple operations"
                              >
                                + Multi-Op
                              </button>
                            </div>
                          )
                        ) : (
                          it.operation
                        )}
                      </td>
                      <td className="px-3 py-2 text-right">
                        {isEditing ? (
                          <div className="flex items-center justify-end gap-1">
                            <button
                              type="button"
                              onClick={() => handleSaveItemEdit(it)}
                              className="p-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded cursor-pointer transition-colors shadow-2xs"
                              title="Save (Enter)"
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingItemId(null)}
                              className="p-1 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded cursor-pointer transition-colors"
                              title="Cancel (Esc)"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : (
                          isAdmin && (
                            <div className="flex items-center justify-end gap-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingItemId(it.id);
                                  setEditItemName(it.itemName);
                                  setEditItemCode(it.itemCode || "");
                                  const rawOp = (it.operation || "").trim();
                                  const isMulti = rawOp.includes(",");
                                  if (isMulti) {
                                    const parts = rawOp
                                      .split(",")
                                      .map((p) => p.trim())
                                      .filter(Boolean);
                                    setEditOpEntries(
                                      parts.map((p, idx) => ({
                                        id: `op_${idx}_${Date.now()}`,
                                        original: p,
                                        current: p,
                                      }))
                                    );
                                    setIsMultiOpEdit(true);
                                    setEditSingleOp("");
                                  } else {
                                    setEditSingleOp(rawOp);
                                    setIsMultiOpEdit(false);
                                    setEditOpEntries([]);
                                  }
                                }}
                                className="p-1 text-slate-400 hover:text-blue-600 transition-colors cursor-pointer"
                                title="Edit item name, code & operation"
                              >
                                <Edit2 className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteItem(it.id, it.itemName)}
                                className="p-1 text-slate-400 hover:text-rose-600 transition-colors cursor-pointer"
                                title="Delete component"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          )
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SUB-TAB 4: MACHINE x ITEM CYCLE TIMES */}
      {subTab === "cycle_times" && (
        <div className="space-y-6">
          <form
            onSubmit={handleSaveCycleTime}
            className="bg-white p-4 rounded border border-slate-200 shadow-sm space-y-4"
          >
            <div className="flex items-center justify-between flex-wrap gap-2">
              <h3 className="text-sm font-bold text-slate-900">
                Assign Machine × Item Cycle Time
              </h3>
              <span className="text-xs text-slate-500">
                Standard output is auto-calculated from Cycle Time and operational shift minutes
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              {/* 1. Machine Dropdown */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Machine
                </label>
                <select
                  value={ctMachineId}
                  onChange={(e) =>
                    handleSelectCycleTimeTriple(e.target.value, ctItemId)
                  }
                  className="w-full min-h-[44px] md:min-h-0 border border-slate-300 rounded px-2.5 py-1.5 text-base md:text-sm bg-white"
                  required
                >
                  <option value="">Select Machine...</option>
                  {machines.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} ({m.line})
                    </option>
                  ))}
                </select>
              </div>

              {/* 2. Part / Item Dropdown */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Part / Item
                </label>
                <select
                  value={getCanonicalItemId(ctItemId, masterData.items ?? [])}
                  onChange={(e) =>
                    handleSelectCycleTimeTriple(ctMachineId, e.target.value)
                  }
                  className="w-full min-h-[44px] md:min-h-0 border border-slate-300 rounded px-2.5 py-1.5 text-base md:text-sm bg-white"
                  required
                >
                  <option value="">Select Item...</option>
                  {uniqueItems.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.itemCode &&
                      item.itemCode.trim().toLowerCase() !==
                        item.itemName.trim().toLowerCase()
                        ? `${item.itemCode} — ${item.itemName}`
                        : item.itemName}
                    </option>
                  ))}
                  {ctItemId &&
                    !uniqueItems.some(
                      (u) =>
                        u.id ===
                        getCanonicalItemId(ctItemId, masterData.items ?? [])
                    ) && (
                      <option value={ctItemId}>
                        {masterData.items.find((i) => i.id === ctItemId)
                          ?.itemName || ctItemId}
                      </option>
                    )}
                </select>
              </div>

              {/* 3. Operation: Dropdown ONLY if multiple operations exist for this item */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Operation
                </label>
                {availableOperations.length > 1 ? (
                  <select
                    value={ctOperation}
                    onChange={(e) =>
                      handleSelectCycleTimeTriple(
                        ctMachineId,
                        ctItemId,
                        e.target.value
                      )
                    }
                    className="w-full min-h-[44px] md:min-h-0 border border-slate-300 rounded px-2.5 py-1.5 text-base md:text-sm bg-white font-medium"
                    required
                  >
                    {availableOperations.map((op) => (
                      <option key={op} value={op}>
                        {op}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    inputMode="text"
                    enterKeyHint="next"
                    value={ctOperation}
                    onChange={(e) => setCtOperation(e.target.value)}
                    placeholder="e.g. OP-10 Turning"
                    className="w-full min-h-[44px] md:min-h-0 border border-slate-300 rounded px-2.5 py-1.5 text-base md:text-sm"
                    required
                  />
                )}
              </div>

              {/* 4. Cycle Time (Fixed sticky-0 bug) + Save Button */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Cycle Time
                </label>
                <div className="flex gap-2">
                  <input
                    type="number"
                    inputMode="decimal"
                    step="any"
                    min="0.01"
                    placeholder="e.g. 54"
                    value={ctCycleTime}
                    onChange={(e) => setCtCycleTime(e.target.value)}
                    onFocus={(e) => e.target.select()}
                    className="w-full min-h-[44px] md:min-h-0 border border-slate-300 rounded px-2.5 py-1.5 text-base md:text-sm font-mono"
                    required
                  />
                  <button
                    type="submit"
                    disabled={
                      isSubmitting || !ctMachineId || !ctItemId || !ctCycleTime
                    }
                    className="min-h-[44px] md:min-h-0 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-400 text-white px-4 py-1.5 rounded text-xs font-semibold shrink-0"
                  >
                    {isSubmitting ? "Saving..." : "Save"}
                  </button>
                </div>
              </div>
            </div>
          </form>

          <div className="bg-white rounded border border-slate-200 shadow-sm overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-100 border-b border-slate-200 text-slate-700">
                  <th className="py-2.5 px-3 font-semibold">Machine</th>
                  <th className="py-2.5 px-3 font-semibold">Line</th>
                  <th className="py-2.5 px-3 font-semibold">Item Code & Name</th>
                  <th className="py-2.5 px-3 font-semibold">Operation</th>
                  <th className="py-2.5 px-3 font-semibold text-right">
                    Cycle Time
                  </th>
                  <th className="py-2.5 px-3 font-semibold text-right">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {(masterData.cycleTimes ?? []).length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-6 text-center text-slate-500">
                      No machine-specific cycle times configured yet. Use the form
                      above to add one.
                    </td>
                  </tr>
                ) : (
                  (masterData.cycleTimes ?? []).map((ct: MachineItemCycleTime) => {
                    const machineObj = masterData.machines.find(
                      (m) => m.id === ct.machineId
                    );
                    const itemObj = masterData.items.find(
                      (i) => i.id === ct.itemId
                    );

                    return (
                      <tr
                        key={
                          ct.id ??
                          `${ct.machineId}_${ct.itemId}_${ct.operation}`
                        }
                        className="hover:bg-slate-50"
                      >
                        <td className="py-2 px-3 font-medium text-slate-900">
                          {onOpenMachine ? (
                            <button
                              type="button"
                              onClick={() =>
                                onOpenMachine({
                                  machineId: ct.machineId,
                                  line: machineObj?.line,
                                  fromTab: "master",
                                })
                              }
                              className="text-left font-medium text-slate-900 hover:text-blue-700 hover:underline cursor-pointer"
                              title={`Open ${machineObj?.name ?? ct.machineId} in Operator Kiosk`}
                            >
                              {machineObj?.name ?? ct.machineId}
                            </button>
                          ) : (
                            machineObj?.name ?? ct.machineId
                          )}
                        </td>
                        <td className="py-2 px-3 text-slate-600">
                          {machineObj?.line ?? "-"}
                        </td>
                        <td className="py-2 px-3 text-slate-800">
                          {itemObj
                            ? `${itemObj.itemCode} — ${itemObj.itemName}`
                            : ct.itemId}
                        </td>
                        <td className="py-2 px-3 text-slate-600">
                          {ct.operation}
                        </td>
                        <td className="py-2 px-3 text-right font-mono font-semibold text-blue-700">
                          {Number(ct.cycleTime).toFixed(2)}
                        </td>
                        <td className="py-2 px-3 text-right space-x-3">
                          <button
                            type="button"
                            onClick={() => {
                              setCtMachineId(ct.machineId);
                              setCtItemId(
                                getCanonicalItemId(
                                  ct.itemId,
                                  masterData.items ?? []
                                )
                              );
                              setCtOperation(ct.operation);
                              setCtCycleTime(String(ct.cycleTime));
                            }}
                            className="text-blue-600 hover:underline font-medium"
                          >
                            Edit
                          </button>
                          {isAdmin && (
                            <button
                              type="button"
                              disabled={isSubmitting}
                              onClick={() => handleDeleteCycleTime(ct.id)}
                              className="text-red-600 hover:underline font-medium disabled:opacity-50"
                            >
                              Delete
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SUB-TAB 5: PRODUCTION LINES & SHIFTS */}
      {subTab === "lines_shifts" && (
        <div className="space-y-8">
          {/* Production Lines Section */}
          <div className="bg-white p-4 rounded border border-slate-200 shadow-sm space-y-4">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Production Lines & Daily Working Minutes
              </h3>
              <p className="text-xs text-slate-500">
                Default factory schedule is 21.75 hours (1305 minutes — 24h minus 135m breaks). Updating
                working minutes applies to new shifts while keeping historical
                logs locked.
              </p>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-100 border-b border-slate-200 text-slate-700">
                    <th className="py-2 px-3 font-semibold">Line ID</th>
                    <th className="py-2 px-3 font-semibold">Line Name</th>
                    <th className="py-2 px-3 font-semibold">
                      Daily Working Minutes (Default: 1305m)
                    </th>
                    <th className="py-2 px-3 font-semibold text-right">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {(masterData.lines ?? []).map((line: ProductionLineMaster) => {
                    const currentMinsStr =
                      lineEdits[line.id] ?? String(line.dailyWorkingMinutes);
                    const numericMins = parseFloat(currentMinsStr) || 0;

                    return (
                      <tr key={line.id} className="hover:bg-slate-50">
                        <td className="py-2 px-3 font-mono text-slate-500">
                          {line.id}
                        </td>
                        <td className="py-2 px-3 font-semibold text-slate-900">
                          {line.name}
                        </td>
                        <td className="py-2 px-3">
                          <input
                            type="number"
                            min="1"
                            step="1"
                            inputMode="numeric"
                            pattern="[0-9]*"
                            disabled={!isAdmin}
                            value={currentMinsStr}
                            onChange={(e) =>
                              setLineEdits((prev) => ({
                                ...prev,
                                [line.id]: e.target.value,
                              }))
                            }
                            className={`w-28 min-h-[44px] md:min-h-0 border border-slate-300 rounded px-2 py-1 text-base md:text-xs font-mono ${
                              !isAdmin ? "bg-slate-100 text-slate-500 cursor-not-allowed" : ""
                            }`}
                          />
                          <span className="ml-2 text-slate-500">
                            mins ({(numericMins / 60).toFixed(2)} hrs)
                          </span>
                        </td>
                        <td className="py-2 px-3 text-right space-x-2">
                          {isAdmin && (
                            <>
                              <button
                                type="button"
                                disabled={isSubmitting}
                                onClick={() => handleUpdateLineMinutes(line)}
                                className="bg-slate-900 hover:bg-slate-800 disabled:bg-slate-400 text-white px-3 py-1 rounded text-xs font-medium"
                              >
                                Update Line
                              </button>
                              <button
                                type="button"
                                disabled={isSubmitting}
                                onClick={() => handleDeleteLine(line)}
                                className="text-rose-600 hover:text-rose-800 px-2 py-1 rounded text-xs font-medium"
                              >
                                Delete
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <form
              onSubmit={handleAddProductionLine}
              className="pt-3 border-t border-slate-200 flex flex-wrap items-end gap-3"
            >
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  New Line Name
                </label>
                <input
                  type="text"
                  inputMode="text"
                  enterKeyHint="next"
                  value={newLineName}
                  onChange={(e) => setNewLineName(e.target.value)}
                  placeholder="e.g. Line 4"
                  className="min-h-[44px] md:min-h-0 border border-slate-300 rounded px-2.5 py-1.5 text-base md:text-xs"
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Description (Optional)
                </label>
                <input
                  type="text"
                  inputMode="text"
                  enterKeyHint="next"
                  value={newLineDesc}
                  onChange={(e) => setNewLineDesc(e.target.value)}
                  placeholder="Heavy CNC Bay"
                  className="min-h-[44px] md:min-h-0 border border-slate-300 rounded px-2.5 py-1.5 text-base md:text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Daily Working Minutes
                </label>
                <input
                  type="number"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  value={newLineMinutes}
                  onChange={(e) => setNewLineMinutes(e.target.value)}
                  className="w-28 min-h-[44px] md:min-h-0 border border-slate-300 rounded px-2.5 py-1.5 text-base md:text-xs font-mono"
                  required
                />
              </div>
              <button
                type="submit"
                disabled={isSubmitting || !newLineName.trim()}
                className="bg-blue-600 hover:bg-blue-700 disabled:bg-slate-400 text-white px-4 py-1.5 rounded text-xs font-semibold"
              >
                + Add Production Line
              </button>
            </form>
          </div>

          {/* Shifts Section (Total Ref Mins Removed + Add/Delete Shift Added) */}
          <div className="bg-white p-4 rounded border border-slate-200 shadow-sm space-y-4">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Shifts & Shift Working Minutes
              </h3>
              <p className="text-xs text-slate-500">
                Configure shift start/end timings and shift working minutes (e.g. 465m / 375m per shift).
              </p>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-100 border-b border-slate-200 text-slate-700">
                    <th className="py-2 px-3 font-semibold">Code</th>
                    <th className="py-2 px-3 font-semibold">Display Name</th>
                    <th className="py-2 px-3 font-semibold">Start Time</th>
                    <th className="py-2 px-3 font-semibold">End Time</th>
                    <th className="py-2 px-3 font-semibold">Shift Working Mins</th>
                    <th className="py-2 px-3 font-semibold text-right">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {(masterData.shifts ?? []).map((shift: ShiftMaster) => {
                    const current = shiftEdits[shift.id] ?? {
                      startTime: shift.startTime,
                      endTime: shift.endTime,
                      shiftWorkingMinutes: String(shift.shiftWorkingMinutes),
                    };

                    const updateDraft = (patch: Partial<typeof current>) => {
                      setShiftEdits((prev) => ({
                        ...prev,
                        [shift.id]: { ...current, ...patch },
                      }));
                    };

                    return (
                      <tr key={shift.id} className="hover:bg-slate-50">
                        <td className="py-2 px-3 font-semibold text-slate-900">
                          {shift.shiftCode}
                        </td>
                        <td className="py-2 px-3 text-slate-800">
                          {shift.displayName}
                        </td>
                        <td className="py-2 px-3">
                          <input
                            type="time"
                            disabled={!isAdmin}
                            value={current.startTime.slice(0, 5)}
                            onChange={(e) =>
                              updateDraft({ startTime: `${e.target.value}:00` })
                            }
                            className={`border border-slate-300 rounded px-2 py-1 text-xs font-mono ${
                              !isAdmin ? "bg-slate-100 text-slate-500 cursor-not-allowed" : ""
                            }`}
                          />
                        </td>
                        <td className="py-2 px-3">
                          <input
                            type="time"
                            disabled={!isAdmin}
                            value={current.endTime.slice(0, 5)}
                            onChange={(e) =>
                              updateDraft({ endTime: `${e.target.value}:00` })
                            }
                            className={`border border-slate-300 rounded px-2 py-1 text-xs font-mono ${
                              !isAdmin ? "bg-slate-100 text-slate-500 cursor-not-allowed" : ""
                            }`}
                          />
                        </td>
                        <td className="py-2 px-3">
                          <input
                            type="number"
                            inputMode="numeric"
                            pattern="[0-9]*"
                            disabled={!isAdmin}
                            value={current.shiftWorkingMinutes}
                            onChange={(e) =>
                              updateDraft({
                                shiftWorkingMinutes: e.target.value,
                              })
                            }
                            className={`w-24 min-h-[44px] md:min-h-0 border border-slate-300 rounded px-2 py-1 text-base md:text-xs font-mono ${
                              !isAdmin ? "bg-slate-100 text-slate-500 cursor-not-allowed" : ""
                            }`}
                          />
                          <span className="ml-1.5 text-slate-500">mins</span>
                        </td>
                        <td className="py-2 px-3 text-right space-x-2">
                          {isAdmin && (
                            <>
                              <button
                                type="button"
                                disabled={isSubmitting}
                                onClick={() => handleUpdateShift(shift)}
                                className="bg-slate-900 hover:bg-slate-800 disabled:bg-slate-400 text-white px-3 py-1 rounded text-xs font-medium"
                              >
                                Save Shift
                              </button>
                              <button
                                type="button"
                                disabled={isSubmitting}
                                onClick={() => handleDeleteShift(shift)}
                                className="text-rose-600 hover:text-rose-800 px-2 py-1 rounded text-xs font-medium"
                              >
                                Delete
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Add New Shift Form */}
            {isAdmin && (
              <form
                onSubmit={handleAddShift}
                className="pt-3 border-t border-slate-200 flex flex-wrap items-end gap-3"
              >
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Shift Code
                  </label>
                  <input
                    type="text"
                    inputMode="text"
                    enterKeyHint="next"
                    value={newShiftCode}
                    onChange={(e) => setNewShiftCode(e.target.value)}
                    placeholder="e.g. Shift D"
                    className="w-28 min-h-[44px] md:min-h-0 border border-slate-300 rounded px-2.5 py-1.5 text-base md:text-xs"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Display Name (Optional)
                  </label>
                  <input
                    type="text"
                    inputMode="text"
                    enterKeyHint="next"
                    value={newShiftDisplay}
                    onChange={(e) => setNewShiftDisplay(e.target.value)}
                    placeholder="e.g. Shift D (General)"
                    className="w-44 min-h-[44px] md:min-h-0 border border-slate-300 rounded px-2.5 py-1.5 text-base md:text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Start Time
                  </label>
                  <input
                    type="time"
                    value={newShiftStart}
                    onChange={(e) => setNewShiftStart(e.target.value)}
                    className="border border-slate-300 rounded px-2.5 py-1.5 text-xs font-mono"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    End Time
                  </label>
                  <input
                    type="time"
                    value={newShiftEnd}
                    onChange={(e) => setNewShiftEnd(e.target.value)}
                    className="border border-slate-300 rounded px-2.5 py-1.5 text-xs font-mono"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Shift Working Mins
                  </label>
                  <input
                    type="number"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    value={newShiftMins}
                    onChange={(e) => setNewShiftMins(e.target.value)}
                    className="w-24 min-h-[44px] md:min-h-0 border border-slate-300 rounded px-2.5 py-1.5 text-base md:text-xs font-mono"
                    required
                  />
                </div>
                <button
                  type="submit"
                  disabled={isSubmitting || !newShiftCode.trim()}
                  className="bg-blue-600 hover:bg-blue-700 disabled:bg-slate-400 text-white px-4 py-1.5 rounded text-xs font-semibold"
                >
                  + Add Shift
                </button>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Edit Machine Modal */}
      {editingMachine && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-[1px] flex items-center justify-center p-4"
          onClick={() => {
            if (!isSavingMachine) setEditingMachine(null);
          }}
        >
          <div
            className="bg-white rounded-xl border border-slate-200 shadow-2xl max-w-lg w-full overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 bg-slate-900 text-white flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold flex items-center gap-2">
                  <Edit2 className="w-4 h-4 text-sky-400" />
                  <span>Edit Machine Details</span>
                </h3>
                <p className="text-[11px] text-slate-300 mt-0.5 font-mono">
                  ID: {editingMachine.id} · Code: {editingMachine.code}
                </p>
              </div>
              <button
                type="button"
                disabled={isSavingMachine}
                onClick={() => setEditingMachine(null)}
                className="p-1 text-slate-400 hover:text-white rounded transition-colors cursor-pointer disabled:opacity-50"
                title="Close (Esc)"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveMachineEdit} className="p-5 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Machine Name <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    inputMode="text"
                    enterKeyHint="next"
                    value={editMachineName}
                    onChange={(e) => setEditMachineName(e.target.value)}
                    placeholder="e.g. MAZAK-122"
                    className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 text-base md:text-xs border border-slate-300 rounded focus:border-slate-800 focus:outline-none"
                    required
                    disabled={isSavingMachine}
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Asset / Machine Code <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    inputMode="text"
                    enterKeyHint="next"
                    value={editMachineCode}
                    onChange={(e) => setEditMachineCode(e.target.value)}
                    placeholder="e.g. MZ-122"
                    className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 text-base md:text-xs border border-slate-300 rounded focus:border-slate-800 focus:outline-none font-mono"
                    required
                    disabled={isSavingMachine}
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Production Line
                  </label>
                  <select
                    value={editMachineLine}
                    onChange={(e) => setEditMachineLine(e.target.value)}
                    className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 text-base md:text-xs border border-slate-300 rounded focus:border-slate-800 focus:outline-none bg-white font-medium"
                    disabled={isSavingMachine}
                  >
                    {lineOptions.map((line) => (
                      <option key={line.id} value={line.name}>
                        {`${line.name}${line.description ? ` (${line.description})` : ""}`}
                      </option>
                    ))}
                    {editMachineLine &&
                      !lineOptions.some((l) => l.name === editMachineLine) && (
                        <option value={editMachineLine}>{editMachineLine}</option>
                      )}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Equipment Category / Type
                  </label>
                  <input
                    type="text"
                    inputMode="text"
                    enterKeyHint="next"
                    list="machine-category-options"
                    value={editMachineType}
                    onChange={(e) => setEditMachineType(e.target.value)}
                    placeholder="e.g. VMC, CNC Turning, HMC"
                    className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 text-base md:text-xs border border-slate-300 rounded focus:border-slate-800 focus:outline-none"
                    disabled={isSavingMachine}
                  />
                  <p className="text-[10px] text-slate-500 mt-1">
                    Used to group machines by category in Analytics
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Status
                  </label>
                  <select
                    value={editMachineStatus}
                    onChange={(e) =>
                      setEditMachineStatus(
                        e.target.value as "active" | "inactive" | "maintenance"
                      )
                    }
                    className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 text-base md:text-xs border border-slate-300 rounded focus:border-slate-800 focus:outline-none bg-white font-medium"
                    disabled={isSavingMachine}
                  >
                    <option value="active">Operational (active)</option>
                    <option value="maintenance">Maintenance (maintenance)</option>
                    <option value="inactive">Inactive (inactive)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Display Sort Order
                  </label>
                  <input
                    type="number"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    value={editMachineSortOrder}
                    onChange={(e) => setEditMachineSortOrder(e.target.value)}
                    placeholder="e.g. 1"
                    className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 text-base md:text-xs border border-slate-300 rounded focus:border-slate-800 focus:outline-none font-mono"
                    disabled={isSavingMachine}
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  disabled={isSavingMachine}
                  onClick={() => setEditingMachine(null)}
                  className="px-3.5 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded transition-colors cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={
                    isSavingMachine ||
                    !editMachineName.trim() ||
                    !editMachineCode.trim()
                  }
                  className="px-4 py-1.5 text-xs font-bold text-white bg-slate-900 hover:bg-slate-800 disabled:bg-slate-400 rounded transition-colors cursor-pointer flex items-center gap-1.5"
                >
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                  <span>{isSavingMachine ? "Saving..." : "Save Changes"}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default MasterDataSettings;