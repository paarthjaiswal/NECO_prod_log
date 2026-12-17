-- ============================================================================
-- TESTING DB ONLY — DO NOT RUN ON LIVE PRODUCTION DATABASE
-- ============================================================================
-- 90-Day Synthetic Stress & Pagination Endurance Test Seed Script
-- Purpose:
--   Generates 90 days x 3 shifts (~9,000+ shift_logs rows, shift_item_production,
--   qc_batch_inspections, qc_defect_attributions, and run_sheet_daily_dispatches)
--   strictly using existing Master Data (machines, items, shifts, production_lines).
--
-- Safety Guarantees:
--   1. Every synthetic row carries remarks = '__STRESS_TEST__' (and uses
--      ON CONFLICT DO NOTHING so real shift/dispatch rows are never overwritten).
--   2. Wrapped in an explicit transaction (BEGIN ... COMMIT).
--   3. Includes a standalone CLEANUP block at the bottom to wipe ONLY synthetic rows.
-- ============================================================================

BEGIN;

DO $$
DECLARE
  v_end_date        date := ((NOW() AT TIME ZONE 'Asia/Kolkata')::date - 1);
  v_start_date      date := ((NOW() AT TIME ZONE 'Asia/Kolkata')::date - 90);
  v_machine_count   integer;
  v_runs_per_mach   integer;
  v_inserted_logs   integer := 0;
  v_inserted_prod   integer := 0;
  v_inserted_qc     integer := 0;
  v_inserted_attr   integer := 0;
  v_inserted_disp   integer := 0;
BEGIN
  SELECT COUNT(*) INTO v_machine_count
  FROM public.machines
  WHERE COALESCE(status, 'active') <> 'disabled';

  IF v_machine_count = 0 THEN
    RAISE EXCEPTION 'No active rows found in public.machines. Seed Master Data first.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.items) THEN
    RAISE EXCEPTION 'No rows found in public.items. Seed Master Data items first.';
  END IF;

  -- Ensure 90 days x 3 shifts x machines x runs_per_mach >= 9,450 rows even on smaller staging DBs
  v_runs_per_mach := GREATEST(1, CEIL(105.0 / v_machine_count)::integer);

  -- 1. Seed 90 days x 3 shifts of shift_logs (skips GENERATED ALWAYS *_pct / total_bd_* columns)
  WITH day_series AS (
    SELECT d::date AS log_date,
           (d::date - v_start_date) AS day_idx
    FROM generate_series(v_start_date, v_end_date, interval '1 day') AS d
  ),
  shift_pool AS (
    SELECT s.display_name AS shift_name,
           COALESCE(NULLIF(s.shift_working_minutes, 0), 465.00) AS work_mins,
           ROW_NUMBER() OVER (ORDER BY s.sort_order ASC, s.display_name ASC) AS shift_ord
    FROM public.shifts s
    WHERE s.is_active = true
  ),
  active_machines AS (
    SELECT m.id,
           m.name,
           COALESCE(NULLIF(TRIM(m.line), ''), 'Line 1') AS line_name,
           ROW_NUMBER() OVER (ORDER BY COALESCE(m.sort_order, 9999), m.name, m.id) AS mach_ord
    FROM public.machines m
    WHERE COALESCE(m.status, 'active') <> 'disabled'
  ),
  canonical_items AS (
    SELECT DISTINCT ON (LOWER(REGEXP_REPLACE(TRIM(i.item_name), '\s+', ' ', 'g')))
           i.id AS item_id,
           COALESCE(NULLIF(TRIM(i.item_code), ''), i.id) AS item_code,
           TRIM(i.item_name) AS item_name,
           COALESCE(NULLIF(TRIM(i.operation), ''), 'CNC Turning') AS raw_op,
           ROW_NUMBER() OVER (ORDER BY i.item_name, i.id) AS item_ord
    FROM public.items i
    WHERE TRIM(COALESCE(i.item_name, '')) <> ''
  ),
  item_cnt AS (
    SELECT GREATEST(COUNT(*), 1) AS total_items FROM canonical_items
  ),
  run_series AS (
    SELECT r AS run_no
    FROM generate_series(1, v_runs_per_mach) AS r
  ),
  log_candidates AS (
    SELECT
      ds.log_date,
      ds.day_idx,
      sp.shift_name,
      sp.work_mins,
      sp.shift_ord,
      am.line_name,
      am.id AS machine_id,
      am.name AS machine_name,
      am.mach_ord,
      rs.run_no,
      ci.item_id,
      ci.item_name,
      TRIM(SPLIT_PART(ci.raw_op, ',', 1)) AS operation_name,
      ROUND((sp.work_mins / v_runs_per_mach)::numeric, 2) AS run_mins,
      ((ds.day_idx + sp.shift_ord + am.mach_ord + rs.run_no) % 60)::numeric(10,2) AS dt_power,
      ((ds.day_idx + am.mach_ord) % 25)::numeric(10,2) AS dt_change
    FROM day_series ds
    CROSS JOIN shift_pool sp
    CROSS JOIN active_machines am
    CROSS JOIN run_series rs
    CROSS JOIN item_cnt ic
    JOIN canonical_items ci
      ON ci.item_ord = (((ds.day_idx + sp.shift_ord + am.mach_ord + rs.run_no) % ic.total_items) + 1)
  )
  INSERT INTO public.shift_logs (
    id,
    log_date,
    shift,
    line,
    sr_no,
    run_no,
    machine_id,
    machine_name,
    is_temp_machine,
    operator_name,
    item_id,
    item_name,
    operation,
    cycle_time,
    total_working_minutes,
    overtime_minutes,
    std_output,
    actual_output,
    rework,
    bd_no_disc,
    bd_change,
    bd_power,
    bd_operator,
    bd_machine,
    bd_fix_prog,
    bd_misc,
    bd_tool_fixing,
    bd_tool_fixing_pct,
    bd_rework,
    bd_rework_pct,
    is_merged_dt,
    is_manual_std,
    remarks
  )
  SELECT
    CASE
      WHEN lc.run_no = 1 THEN
        to_char(lc.log_date, 'YYYY-MM-DD') || '_' || lc.shift_name || '_' || lc.line_name || '_' || lc.machine_id
      ELSE
        to_char(lc.log_date, 'YYYY-MM-DD') || '_' || lc.shift_name || '_' || lc.line_name || '_' || lc.machine_id || '_r' || lc.run_no
    END AS id,
    lc.log_date,
    lc.shift_name,
    lc.line_name,
    lc.mach_ord::integer AS sr_no,
    lc.run_no,
    lc.machine_id,
    lc.machine_name,
    false AS is_temp_machine,
    'Stress Test Op ' || ((lc.mach_ord % 12) + 1) AS operator_name,
    lc.item_id,
    lc.item_name,
    COALESCE(NULLIF(lc.operation_name, ''), 'CNC Turning') AS operation,
    45.00 AS cycle_time,
    lc.run_mins AS total_working_minutes,
    0.00 AS overtime_minutes,
    GREATEST(10, ROUND((GREATEST(0, lc.run_mins - lc.dt_power - lc.dt_change) * 60.0) / 45.0)::integer) AS std_output,
    GREATEST(8, ROUND(((GREATEST(0, lc.run_mins - lc.dt_power - lc.dt_change) * 60.0) / 45.0) * 0.92)::integer) AS actual_output,
    0 AS rework,
    0.00 AS bd_no_disc,
    lc.dt_change AS bd_change,
    lc.dt_power AS bd_power,
    0.00 AS bd_operator,
    0.00 AS bd_machine,
    0.00 AS bd_fix_prog,
    0.00 AS bd_misc,
    0.00 AS bd_tool_fixing,
    0.00 AS bd_tool_fixing_pct,
    0.00 AS bd_rework,
    0.00 AS bd_rework_pct,
    false AS is_merged_dt,
    false AS is_manual_std,
    '__STRESS_TEST__' AS remarks
  FROM log_candidates lc
  ON CONFLICT DO NOTHING;

  GET DIAGNOSTICS v_inserted_logs = ROW_COUNT;

  -- 2. Seed shift_item_production derived cleanly from the synthetic shift_logs above
  WITH prod_agg AS (
    SELECT
      sl.log_date,
      sl.shift,
      sl.line,
      LOWER(REGEXP_REPLACE(TRIM(COALESCE(NULLIF(i.item_code, ''), sl.item_name)), '\s+', ' ', 'g')) AS item_key,
      MAX(sl.item_id) AS item_id,
      MAX(COALESCE(NULLIF(TRIM(i.item_code), ''), '')) AS item_code,
      MAX(sl.item_name) AS item_name,
      GREATEST(20, ROUND(AVG(sl.actual_output))::integer) AS total_production
    FROM public.shift_logs sl
    LEFT JOIN public.items i ON i.id = sl.item_id
    WHERE sl.remarks = '__STRESS_TEST__'
      AND sl.log_date BETWEEN v_start_date AND v_end_date
      AND TRIM(COALESCE(sl.item_name, '')) <> ''
    GROUP BY
      sl.log_date,
      sl.shift,
      sl.line,
      LOWER(REGEXP_REPLACE(TRIM(COALESCE(NULLIF(i.item_code, ''), sl.item_name)), '\s+', ' ', 'g'))
  )
  INSERT INTO public.shift_item_production (
    log_date,
    shift,
    line,
    item_key,
    item_id,
    item_code,
    item_name,
    total_production,
    remarks
  )
  SELECT
    pa.log_date,
    pa.shift,
    pa.line,
    pa.item_key,
    pa.item_id,
    pa.item_code,
    pa.item_name,
    pa.total_production,
    '__STRESS_TEST__'
  FROM prod_agg pa
  ON CONFLICT (log_date, shift, line, item_key) DO NOTHING;

  GET DIAGNOSTICS v_inserted_prod = ROW_COUNT;

  -- 3. Seed qc_batch_inspections (~85% completed, ~10% in_progress, ~5% pending)
  WITH batches AS (
    SELECT
      sip.id AS batch_id,
      sip.log_date,
      sip.shift,
      sip.line,
      sip.item_key,
      sip.item_id,
      sip.item_code,
      sip.item_name,
      sip.total_production AS batch_qty,
      ROW_NUMBER() OVER (ORDER BY sip.log_date, sip.shift, sip.line, sip.item_key) AS rn
    FROM public.shift_item_production sip
    WHERE sip.remarks = '__STRESS_TEST__'
  ),
  calc AS (
    SELECT
      b.*,
      CASE
        WHEN (b.rn % 20) = 0 THEN 'pending'
        WHEN (b.rn % 10) = 0 THEN 'in_progress'
        ELSE 'completed'
      END AS status,
      CASE
        WHEN (b.rn % 20) = 0 THEN 0
        WHEN (b.rn % 10) = 0 THEN GREATEST(1, b.batch_qty / 2)
        ELSE b.batch_qty
      END AS inspected_qty,
      CASE
        WHEN (b.rn % 20) = 0 THEN 0
        WHEN (b.rn % 4) = 0 THEN LEAST(2, GREATEST(0, b.batch_qty - 2))
        ELSE 0
      END AS rework_qty,
      CASE
        WHEN (b.rn % 20) = 0 THEN 0
        WHEN (b.rn % 7) = 0 THEN LEAST(1, GREATEST(0, b.batch_qty - 3))
        ELSE 0
      END AS scrap_qty
    FROM batches b
  )
  INSERT INTO public.qc_batch_inspections (
    batch_id,
    log_date,
    shift,
    line,
    item_key,
    item_id,
    item_code,
    item_name,
    batch_qty,
    inspected_qty,
    passed_qty,
    rework_qty,
    scrap_qty,
    status,
    inspector_name,
    remarks,
    inspected_at
  )
  SELECT
    c.batch_id,
    c.log_date,
    c.shift,
    c.line,
    c.item_key,
    c.item_id,
    c.item_code,
    c.item_name,
    c.batch_qty,
    c.inspected_qty,
    GREATEST(0, c.inspected_qty - LEAST(c.inspected_qty, c.rework_qty + c.scrap_qty)) AS passed_qty,
    CASE WHEN (c.rework_qty + c.scrap_qty) <= c.inspected_qty THEN c.rework_qty ELSE 0 END AS rework_qty,
    CASE WHEN (c.rework_qty + c.scrap_qty) <= c.inspected_qty THEN c.scrap_qty ELSE 0 END AS scrap_qty,
    c.status,
    'Stress QC Inspector',
    '__STRESS_TEST__',
    CASE WHEN c.status = 'completed' THEN NOW() ELSE NULL END
  FROM calc c
  WHERE c.status <> 'pending'
  ON CONFLICT (batch_id) DO NOTHING;

  GET DIAGNOSTICS v_inserted_qc = ROW_COUNT;

  -- 4. Seed qc_defect_attributions for completed rework & scrap batches
  INSERT INTO public.qc_defect_attributions (
    inspection_id,
    batch_id,
    log_date,
    shift,
    line,
    item_key,
    item_name,
    shift_log_id,
    machine_id,
    machine_name,
    operation,
    operator_name,
    defect_type,
    defect_qty,
    defect_reason,
    is_cross_shift,
    defect_group_id,
    group_order
  )
  SELECT
    qbi.id,
    qbi.batch_id,
    qbi.log_date,
    qbi.shift,
    qbi.line,
    qbi.item_key,
    qbi.item_name,
    sl.id,
    sl.machine_id,
    sl.machine_name,
    COALESCE(NULLIF(sl.operation, ''), 'CNC Turning'),
    COALESCE(sl.operator_name, ''),
    'rework',
    qbi.rework_qty,
    '__STRESS_TEST__',
    false,
    gen_random_uuid(),
    1
  FROM public.qc_batch_inspections qbi
  CROSS JOIN LATERAL (
    SELECT sl_inner.*
    FROM public.shift_logs sl_inner
    WHERE sl_inner.remarks = '__STRESS_TEST__'
      AND sl_inner.log_date = qbi.log_date
      AND sl_inner.shift = qbi.shift
      AND sl_inner.line = qbi.line
      AND sl_inner.item_name = qbi.item_name
    ORDER BY sl_inner.run_no ASC
    LIMIT 1
  ) sl
  WHERE qbi.remarks = '__STRESS_TEST__'
    AND qbi.status = 'completed'
    AND qbi.rework_qty > 0
    AND NOT EXISTS (
      SELECT 1 FROM public.qc_defect_attributions qda
      WHERE qda.inspection_id = qbi.id AND qda.defect_type = 'rework'
    );

  GET DIAGNOSTICS v_inserted_attr = ROW_COUNT;

  INSERT INTO public.qc_defect_attributions (
    inspection_id,
    batch_id,
    log_date,
    shift,
    line,
    item_key,
    item_name,
    shift_log_id,
    machine_id,
    machine_name,
    operation,
    operator_name,
    defect_type,
    defect_qty,
    defect_reason,
    is_cross_shift,
    defect_group_id,
    group_order
  )
  SELECT
    qbi.id,
    qbi.batch_id,
    qbi.log_date,
    qbi.shift,
    qbi.line,
    qbi.item_key,
    qbi.item_name,
    sl.id,
    sl.machine_id,
    sl.machine_name,
    COALESCE(NULLIF(sl.operation, ''), 'CNC Turning'),
    COALESCE(sl.operator_name, ''),
    'scrap',
    qbi.scrap_qty,
    '__STRESS_TEST__',
    false,
    NULL,
    1
  FROM public.qc_batch_inspections qbi
  CROSS JOIN LATERAL (
    SELECT sl_inner.*
    FROM public.shift_logs sl_inner
    WHERE sl_inner.remarks = '__STRESS_TEST__'
      AND sl_inner.log_date = qbi.log_date
      AND sl_inner.shift = qbi.shift
      AND sl_inner.line = qbi.line
      AND sl_inner.item_name = qbi.item_name
    ORDER BY sl_inner.run_no ASC
    LIMIT 1
  ) sl
  WHERE qbi.remarks = '__STRESS_TEST__'
    AND qbi.status = 'completed'
    AND qbi.scrap_qty > 0
    AND NOT EXISTS (
      SELECT 1 FROM public.qc_defect_attributions qda
      WHERE qda.inspection_id = qbi.id AND qda.defect_type = 'scrap'
    );

  -- 5. Seed run_sheet_daily_dispatches (~90 days x synthetic items)
  INSERT INTO public.run_sheet_daily_dispatches (
    dispatch_date,
    item_key,
    item_name,
    dispatch_qty,
    remarks
  )
  SELECT
    sip.log_date AS dispatch_date,
    sip.item_key,
    MAX(sip.item_name) AS item_name,
    GREATEST(0, ROUND(SUM(sip.total_production) * 0.85)::integer) AS dispatch_qty,
    '__STRESS_TEST__'
  FROM public.shift_item_production sip
  WHERE sip.remarks = '__STRESS_TEST__'
  GROUP BY sip.log_date, sip.item_key
  ON CONFLICT (dispatch_date, item_key) DO NOTHING;

  GET DIAGNOSTICS v_inserted_disp = ROW_COUNT;

  RAISE NOTICE 'Stress seed complete: shift_logs=%, shift_item_production=%, qc_inspections=%, qc_rework_attrs=%, dispatches=%',
    v_inserted_logs, v_inserted_prod, v_inserted_qc, v_inserted_attr, v_inserted_disp;
END $$;

COMMIT;

-- ============================================================================
-- CLEANUP SECTION (RUN THIS BLOCK ALONE TO REMOVE ONLY SYNTHETIC STRESS DATA)
-- ============================================================================
/*
BEGIN;

DELETE FROM public.qc_defect_attributions
WHERE defect_reason = '__STRESS_TEST__'
   OR inspection_id IN (
     SELECT id FROM public.qc_batch_inspections WHERE remarks = '__STRESS_TEST__'
   );

DELETE FROM public.qc_batch_inspections
WHERE remarks = '__STRESS_TEST__';

DELETE FROM public.shift_item_production
WHERE remarks = '__STRESS_TEST__';

DELETE FROM public.shift_logs
WHERE remarks = '__STRESS_TEST__';

DELETE FROM public.run_sheet_daily_dispatches
WHERE remarks = '__STRESS_TEST__';

COMMIT;
*/
