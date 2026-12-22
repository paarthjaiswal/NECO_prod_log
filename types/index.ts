// Allow dynamic shift names from public.shifts while keeping autocomplete for defaults
export type ShiftType =
  | 'Shift A (7AM-3:30PM)'
  | 'Shift B (3:30PM-12AM)'
  | 'Shift C (12AM-7AM)'
  | (string & {});

export interface ProductionLineMaster {
  id: string;                  // e.g. 'line_1'
  name: string;                // e.g. 'Line 1'
  description?: string;
  dailyWorkingMinutes: number; // Default 1305
  isActive: boolean;
  sortOrder: number;
}

export interface ShiftMaster {
  id: string;
  shiftCode: string;
  displayName: ShiftType;
  startTime: string;
  endTime: string;
  restBreakMinutes?: number;
  cleaningBreakMinutes?: number;
  shiftWorkingMinutes: number;
  totalWorkingMinutesRef: number;
  isActive: boolean;
  sortOrder: number;
}

export interface MachineItemCycleTime {
  id?: number;
  machineId: string;
  itemId: string;
  operation: string;
  cycleTime: number; // Time to produce 1 unit
  stdOutput?: number; // Specific target output for this Machine + Item + Operation
  isActive?: boolean;
}

export interface ItemGroup {
  id: number;
  name: string;
  clientName: string;
  orderQty: number;
  orderStartDate: string | null; // YYYY-MM-DD or null
  isActive: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export type SalesCategory = "domestic" | "export";

export interface ItemMaster {
  id: string;
  itemCode: string;
  itemName: string;
  operation: string;
  stdOutput?: number;
  itemGroupId?: number | null;
  itemGroupName?: string | null;
  salesCategory?: SalesCategory | null;
  salesPlanLabel?: string | null;
  machiningRate?: number;
  sellingRate?: number;
  salesRemarks?: string | null;
}

export interface SalesPlanSummaryRow {
  itemId: string;
  itemCode?: string;
  itemName: string;
  salesPlanLabel?: string | null;
  salesCategory?: SalesCategory | null;
  salesRemarks?: string | null;
  itemGroupName?: string | null;
  preQcQty: number;
  machiningRate: number;
  sellingRate: number;
  totalRevenue: number;
  totalSaleValue: number;
}

export interface ShiftItemProductionRow {
  id?: string;
  date: string;
  shift: ShiftType;
  line: string;
  itemKey: string;
  itemId?: string | null;
  itemCode: string;
  itemName: string;
  totalProduction: number;
  remarks?: string;
}

export interface ItemProductionRollup {
  itemId: string;
  itemCode?: string;
  itemName: string;
  todayOutput: number;
  mtdOutput: number;
  tillNowOutput: number;
  tillNowStd: number;
  tillNowRework: number;
  todayFinished?: number;
  mtdFinished?: number;
  tillNowFinished?: number;
}

export interface BreakdownMinutes {
  noDisc: number;
  change: number;
  toolFixing?: number;
  power: number;
  operator: number;
  machineBreakdown: number;
  fixProgSettings: number;
  rework?: number;
  miscellaneous: number;
}

export interface BreakdownPercentages {
  noDiscPct: number;
  changePct: number;
  toolFixingPct?: number;
  powerPct: number;
  operatorPct: number;
  machineBreakdownPct?: number;
  fixProgSettingsPct?: number;
  reworkPct?: number;
  miscellaneousPct?: number;
  totalBdMinutes: number;
  totalBdPct: number;
}

export interface MachineShiftRow {
  id: string;
  date: string;
  shift: ShiftType;
  line: string;
  productionLine?: string; // Line alias
  srNo: number;
  runNo?: number;              // Multi-Run / Split Row index (1, 2, 3...)
  isTempMachine?: boolean;     // Temporary machine for this shift (not in Master Data)
  isMergedDt?: boolean;        // Merged Downtime mode across split runs of a machine (default true when split)
  isManualStd?: boolean;       // Supervisor manually overrode Std Output for this split run
  machineId: string;
  machineCode?: string;
  machineName: string;
  operatorName: string;
  itemId: string;
  itemName: string;
  operation: string;
  cycleTime: number;           // NEW: Snapshotted cycle time
  totalWorkingMinutes: number; // NEW: Effective planned working time (baseShiftMinutes + overtimeMinutes)
  shiftWorkingMinutes?: number; // Base shift working minutes (without machine overtime)
  overtimeMinutes?: number;    // Machine-level overtime minutes for this row (default 0)
  stdOutput: number;
  actualOutput: number;
  rework: number;
  breakdown: BreakdownMinutes;
  breakdownPct?: BreakdownPercentages; // NEW: Read-only generated % from Postgres
  remarks: string;
  updatedAt?: string;
}

export interface MachineMaster {
  id: string;
  name: string;
  code: string;
  line?: string;
  type?: string;
  status?: 'active' | 'maintenance' | 'idle' | 'disabled' | string;
  sortOrder?: number;
}

export interface ShiftIncharge {
  id: number;
  name: string;
  isActive: boolean;
  createdAt?: string;
}

export interface ShiftLineInchargeRecord {
  id?: string;
  logDate: string;
  shift: string;
  line: string;
  inchargeName: string;
  updatedAt?: string;
}

export interface MasterDataState {
  machines: MachineMaster[];
  operators: string[];
  shiftIncharges?: ShiftIncharge[];
  usedShiftIncharges?: string[];
  items: ItemMaster[];
  itemGroups?: ItemGroup[];
  lines?: ProductionLineMaster[];           // NEW: Dynamic lines from DB
  shifts?: ShiftMaster[];                   // NEW: Dynamic shifts from DB
  cycleTimes?: MachineItemCycleTime[];      // NEW: M:N cycle time lookup array
}

export type ActiveTab = 'sheet' | 'kiosk' | 'analytics' | 'settings' | 'quality';

export interface OpenMachineParams {
  machineId: string;
  date?: string;
  shift?: ShiftType;
  line?: string;
  fromTab?: ActiveTab | 'master' | string;
}

export interface ShiftLockInfo {
  isEditable: boolean;
  status: 'open' | 'grace_period' | 'locked' | 'future' | 'admin_override';
  reason: string | null;
  lockDeadlineText?: string;
  remainingMinutes?: number;
}

export interface FactoryTimeContext {
  serverNowIst: string; // ISO/timestamp string from Supabase in Asia/Kolkata
  activeDate: string;   // YYYY-MM-DD
  autoSelectedShift: ShiftType;
}

export type QcBatchStatus = 'pending' | 'in_progress' | 'completed';
export type QcDefectType = 'rework' | 'scrap';

export interface QcInspector {
  id: number;
  name: string;
  isActive: boolean;
  createdAt?: string;
}

export interface QcDefectReason {
  id: number;
  name: string;
  isActive: boolean;
  createdAt?: string;
}

export interface QcDefectAttribution {
  id: string;
  inspectionId: string;
  batchId: string;
  logDate: string;
  shift: string;
  line: string;
  itemKey: string;
  itemName: string;
  shiftLogId?: string | null;
  machineId?: string | null;
  machineName: string;
  operation: string;
  operatorName: string;
  defectType: QcDefectType;
  defectQty: number;
  defectReason: string;
  isCrossShift: boolean;
  defectGroupId?: string | null;
  groupOrder?: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface QcBatchInspection {
  id: string;
  batchId: string;
  logDate: string;
  shift: string;
  line: string;
  itemKey: string;
  itemId?: string | null;
  itemCode: string;
  itemName: string;
  batchQty: number;
  inspectedQty: number;
  passedQty: number;
  reworkQty: number;
  scrapQty: number;
  status: QcBatchStatus;
  inspectorName: string;
  remarks: string;
  inspectedAt?: string | null;
  updatedAt?: string | null;
}

export interface QcCandidateMachineOp {
  shiftLogId: string;
  logDate: string;
  shift: string;
  line: string;
  machineId: string;
  machineName: string;
  operation: string;
  operatorName: string;
  actualOutput: number;
}

export interface QcBatchViewModel {
  batchId: string;
  logDate: string;
  shift: string;
  line: string;
  itemKey: string;
  itemId?: string | null;
  itemCode: string;
  itemName: string;
  batchQty: number;
  batchRemarks: string;
  inspection: QcBatchInspection | null;
  attributions: QcDefectAttribution[];
  candidateRuns: QcCandidateMachineOp[];
}

export interface RunSheetShiftLineBreakdown {
  shift: string;
  line: string;
  qty: number;
}

export interface RunSheetDayCell {
  date: string;
  day: number;
  prod: number;
  cumProd: number;
  dispatch: number;
  cumDispatch: number;
  closingStock: number;
  breakdown: RunSheetShiftLineBreakdown[];
}

export interface RunSheetItemRow {
  itemKey: string;
  itemCode: string;
  itemName: string;
  itemGroupId?: number | null;
  itemGroupName?: string | null;
  openingStock: number;
  totalProd: number;
  totalDispatch: number;
  currentStock: number;
  orderProgressQty?: number;
  days: RunSheetDayCell[];
}

export interface RunSheetMonthData {
  monthKey: string;
  daysInMonth: number;
  dates: string[];
  rows: RunSheetItemRow[];
  totals: {
    openingStock: number;
    totalProd: number;
    totalDispatch: number;
    currentStock: number;
    byDay: RunSheetDayCell[];
  };
}

export interface RunSheetRawMonthPayload {
  monthKey: string;
  daysInMonth: number;
  dates: string[];
  prodByItemDate: Record<string, number>;
  breakdownByItemDate: Record<string, RunSheetShiftLineBreakdown[]>;
  openingStockByItem: Record<string, number>;
  dispatchByItemDate: Record<string, number>;
  extraItems: Array<{
    itemKey: string;
    itemCode: string;
    itemName: string;
  }>;
  orderProgressByItemKey?: Record<string, number>;
  schemaError?: string | null;
}
