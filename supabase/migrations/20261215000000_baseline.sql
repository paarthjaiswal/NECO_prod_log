--
-- PostgreSQL database dump
--

\restrict pji2MHlpLc3tQg8nw5WONH8lgtAobjy3qqu17LaDAiogya5IuAJvyuv62hyegaN

-- Dumped from database version 17.11
-- Dumped by pg_dump version 17.12

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: public; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA IF NOT EXISTS public;


--
-- Name: SCHEMA public; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON SCHEMA public IS 'standard public schema';


--
-- Name: check_shift_edit_window(date, text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.check_shift_edit_window(p_log_date date, p_shift text, p_buffer_minutes integer DEFAULT 30) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    AS $$
DECLARE
    v_now timestamp without time zone;
    v_shift_rec record;
    v_is_overnight boolean;
    v_shift_start_ts timestamp without time zone;
    v_shift_end_ts timestamp without time zone;
    v_lock_deadline_ts timestamp without time zone;
BEGIN
    v_now := (now() AT TIME ZONE 'Asia/Kolkata')::timestamp without time zone;

    SELECT start_time, end_time, display_name
    INTO v_shift_rec
    FROM public.shifts
    WHERE display_name = p_shift OR shift_code = p_shift
    LIMIT 1;

    IF NOT FOUND THEN
        RETURN jsonb_build_object(
            'is_editable', false,
            'status', 'invalid_shift',
            'reason', format('Shift definition not found for identifier: %s', p_shift),
            'server_now_ist', v_now,
            'lock_deadline_ist', null
        );
    END IF;

    v_is_overnight := (v_shift_rec.end_time <= v_shift_rec.start_time);

    v_shift_start_ts := p_log_date + v_shift_rec.start_time;

    IF v_is_overnight THEN
        v_shift_end_ts := (p_log_date + interval '1 day') + v_shift_rec.end_time;
    ELSE
        v_shift_end_ts := p_log_date + v_shift_rec.end_time;
    END IF;

    v_lock_deadline_ts := v_shift_end_ts + (p_buffer_minutes || ' minutes')::interval;

    IF v_now < v_shift_start_ts THEN
        RETURN jsonb_build_object(
            'is_editable', false,
            'status', 'future',
            'reason', 'This shift has not started yet.',
            'server_now_ist', v_now,
            'lock_deadline_ist', v_lock_deadline_ts
        );
    ELSIF v_now > v_lock_deadline_ts THEN
        RETURN jsonb_build_object(
            'is_editable', false,
            'status', 'locked',
            'reason', format('Shift locked — the %s-minute post-shift editing window has closed.', p_buffer_minutes),
            'server_now_ist', v_now,
            'lock_deadline_ist', v_lock_deadline_ts
        );
    ELSE
        RETURN jsonb_build_object(
            'is_editable', true,
            'status', 'open',
            'reason', null,
            'server_now_ist', v_now,
            'lock_deadline_ist', v_lock_deadline_ts
        );
    END IF;
END;
$$;


--
-- Name: get_factory_time_context(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_factory_time_context() RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    AS $$
DECLARE
    v_now_ist timestamp without time zone;
    v_time_ist time;
    v_current_date date;
    v_shift record;
    v_selected_shift text := NULL;
    v_active_date date := NULL;

    v_shift_start_ts timestamp without time zone;
    v_shift_end_ts timestamp without time zone;
    v_lock_deadline_ts timestamp without time zone;
    v_is_overnight boolean;
BEGIN
    v_now_ist := (now() AT TIME ZONE 'Asia/Kolkata')::timestamp without time zone;
    v_time_ist := v_now_ist::time;
    v_current_date := v_now_ist::date;

    -- Pass 1: Prioritize any shift currently inside its 30-minute post-shift grace buffer
    -- Between 00:00:00 and 00:30:00 IST, Shift B (15:30 -> 00:00) matches here with active_date = yesterday.
    FOR v_shift IN
        SELECT id, shift_code, display_name, start_time, end_time, sort_order
        FROM public.shifts
        WHERE is_active = true
        ORDER BY sort_order ASC
    LOOP
        v_is_overnight := (v_shift.end_time <= v_shift.start_time);

        IF v_is_overnight AND v_time_ist <= (v_shift.end_time + interval '30 minutes')::time THEN
            v_shift_start_ts := (v_current_date - interval '1 day') + v_shift.start_time;
            v_shift_end_ts := v_current_date + v_shift.end_time;
        ELSE
            v_shift_start_ts := v_current_date + v_shift.start_time;
            IF v_is_overnight THEN
                v_shift_end_ts := (v_current_date + interval '1 day') + v_shift.end_time;
            ELSE
                v_shift_end_ts := v_current_date + v_shift.end_time;
            END IF;
        END IF;

        v_lock_deadline_ts := v_shift_end_ts + interval '30 minutes';

        IF v_now_ist >= v_shift_end_ts AND v_now_ist <= v_lock_deadline_ts THEN
            v_selected_shift := v_shift.display_name;
            v_active_date := v_shift_start_ts::date;
            EXIT;
        END IF;
    END LOOP;

    -- Pass 2: Otherwise select the shift currently in progress
    -- At 00:31:00 IST, Shift B's grace period has ended, so Shift C (00:00 - 07:00) on today's date matches here.
    IF v_selected_shift IS NULL THEN
        FOR v_shift IN
            SELECT id, shift_code, display_name, start_time, end_time, sort_order
            FROM public.shifts
            WHERE is_active = true
            ORDER BY sort_order ASC
        LOOP
            v_is_overnight := (v_shift.end_time <= v_shift.start_time);

            IF v_is_overnight AND v_time_ist <= (v_shift.end_time + interval '30 minutes')::time THEN
                v_shift_start_ts := (v_current_date - interval '1 day') + v_shift.start_time;
                v_shift_end_ts := v_current_date + v_shift.end_time;
            ELSE
                v_shift_start_ts := v_current_date + v_shift.start_time;
                IF v_is_overnight THEN
                    v_shift_end_ts := (v_current_date + interval '1 day') + v_shift.end_time;
                ELSE
                    v_shift_end_ts := v_current_date + v_shift.end_time;
                END IF;
            END IF;

            IF v_now_ist >= v_shift_start_ts AND v_now_ist < v_shift_end_ts THEN
                v_selected_shift := v_shift.display_name;
                v_active_date := v_shift_start_ts::date;
                EXIT;
            END IF;
        END LOOP;
    END IF;

    -- Pass 3: Fallback safety
    IF v_selected_shift IS NULL THEN
        SELECT display_name INTO v_selected_shift
        FROM public.shifts
        WHERE is_active = true
        ORDER BY sort_order ASC
        LIMIT 1;

        IF v_time_ist >= time '00:00:00' AND v_time_ist <= time '00:30:00' THEN
            v_active_date := (v_current_date - interval '1 day')::date;
        ELSE
            v_active_date := v_current_date;
        END IF;

        IF v_selected_shift IS NULL THEN
            v_selected_shift := 'Shift A';
        END IF;
    END IF;

    RETURN jsonb_build_object(
        'server_now_ist', v_now_ist,
        'active_date', to_char(v_active_date, 'YYYY-MM-DD'),
        'auto_selected_shift', v_selected_shift
    );
END;
$$;


--
-- Name: rls_auto_enable(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.rls_auto_enable() RETURNS event_trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  cmd record;
  tbl name;
BEGIN
  FOR cmd IN
    SELECT *
    FROM pg_event_trigger_ddl_commands()
    WHERE command_tag IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
      AND object_type IN ('table','partitioned table')
  LOOP
     IF cmd.schema_name IS NOT NULL AND cmd.schema_name IN ('public') AND cmd.schema_name NOT IN ('pg_catalog','information_schema') AND cmd.schema_name NOT LIKE 'pg_toast%' AND cmd.schema_name NOT LIKE 'pg_temp%' THEN
      BEGIN
        SELECT c.relname INTO tbl FROM pg_catalog.pg_class c WHERE c.oid = cmd.objid;
        EXECUTE format('alter table if exists %I.%I enable row level security', cmd.schema_name, tbl);
        RAISE LOG 'rls_auto_enable: enabled RLS on %', cmd.object_identity;
      EXCEPTION
        WHEN OTHERS THEN
          RAISE LOG 'rls_auto_enable: failed to enable RLS on %', cmd.object_identity;
      END;
     ELSE
        RAISE LOG 'rls_auto_enable: skip % (either system schema or not in enforced list: %.)', cmd.object_identity, cmd.schema_name;
     END IF;
  END LOOP;
END;
$$;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: item_groups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.item_groups (
    id integer NOT NULL,
    name text NOT NULL,
    client_name text DEFAULT ''::text NOT NULL,
    order_qty integer DEFAULT 0 NOT NULL,
    order_start_date date,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT item_groups_order_qty_check CHECK ((order_qty >= 0))
);


--
-- Name: item_groups_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.item_groups ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME public.item_groups_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.items (
    id text NOT NULL,
    item_code text NOT NULL,
    item_name text NOT NULL,
    operation text NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    item_group_id integer
);


--
-- Name: machine_item_cycle_times; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.machine_item_cycle_times (
    id integer NOT NULL,
    machine_id text NOT NULL,
    item_id text NOT NULL,
    operation text NOT NULL,
    cycle_time numeric(10,2) DEFAULT 0.00 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: machine_item_cycle_times_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.machine_item_cycle_times_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: machine_item_cycle_times_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.machine_item_cycle_times_id_seq OWNED BY public.machine_item_cycle_times.id;


--
-- Name: machines; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.machines (
    id text NOT NULL,
    name text NOT NULL,
    code text NOT NULL,
    line text DEFAULT 'Line 1'::text,
    type text,
    status text DEFAULT 'active'::text,
    created_at timestamp with time zone DEFAULT now(),
    sort_order bigint DEFAULT 0,
    CONSTRAINT machines_status_check CHECK ((status = ANY (ARRAY['active'::text, 'maintenance'::text, 'idle'::text])))
);


--
-- Name: operators; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.operators (
    id integer NOT NULL,
    name text NOT NULL,
    is_active boolean DEFAULT true,
    created_at timestamp with time zone DEFAULT now(),
    CONSTRAINT operators_name_check CHECK ((length(name) < 25))
);


--
-- Name: operators_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.operators_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: operators_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.operators_id_seq OWNED BY public.operators.id;


--
-- Name: production_lines; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.production_lines (
    id text NOT NULL,
    name text NOT NULL,
    description text DEFAULT ''::text,
    daily_working_minutes numeric(10,2) DEFAULT 1305 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: qc_batch_inspections; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.qc_batch_inspections (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    batch_id uuid NOT NULL,
    log_date date NOT NULL,
    shift text NOT NULL,
    line text NOT NULL,
    item_key text NOT NULL,
    item_id text,
    item_code text DEFAULT ''::text NOT NULL,
    item_name text NOT NULL,
    batch_qty integer DEFAULT 0 NOT NULL,
    inspected_qty integer DEFAULT 0 NOT NULL,
    passed_qty integer DEFAULT 0 NOT NULL,
    rework_qty integer DEFAULT 0 NOT NULL,
    scrap_qty integer DEFAULT 0 NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    inspector_name text DEFAULT ''::text NOT NULL,
    remarks text DEFAULT ''::text NOT NULL,
    inspected_at timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT qc_batch_inspections_batch_qty_check CHECK ((batch_qty >= 0)),
    CONSTRAINT qc_batch_inspections_inspected_qty_check CHECK ((inspected_qty >= 0)),
    CONSTRAINT qc_batch_inspections_passed_qty_check CHECK ((passed_qty >= 0)),
    CONSTRAINT qc_batch_inspections_rework_qty_check CHECK ((rework_qty >= 0)),
    CONSTRAINT qc_batch_inspections_scrap_qty_check CHECK ((scrap_qty >= 0)),
    CONSTRAINT qc_batch_inspections_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'in_progress'::text, 'completed'::text]))),
    CONSTRAINT qc_batch_qty_balance_chk CHECK ((((passed_qty + rework_qty) + scrap_qty) = inspected_qty))
);


--
-- Name: qc_defect_attributions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.qc_defect_attributions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    inspection_id uuid NOT NULL,
    batch_id uuid NOT NULL,
    log_date date NOT NULL,
    shift text NOT NULL,
    line text NOT NULL,
    item_key text NOT NULL,
    item_name text NOT NULL,
    shift_log_id text,
    machine_id text NOT NULL,
    machine_name text NOT NULL,
    operation text NOT NULL,
    operator_name text DEFAULT ''::text NOT NULL,
    defect_type text DEFAULT 'rework'::text NOT NULL,
    defect_qty integer NOT NULL,
    defect_reason text DEFAULT ''::text NOT NULL,
    is_cross_shift boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    defect_group_id uuid,
    group_order integer DEFAULT 1 NOT NULL,
    CONSTRAINT qc_defect_attributions_defect_qty_check CHECK ((defect_qty > 0)),
    CONSTRAINT qc_defect_attributions_defect_type_check CHECK ((defect_type = ANY (ARRAY['rework'::text, 'scrap'::text])))
);


--
-- Name: qc_defect_reasons; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.qc_defect_reasons (
    id integer NOT NULL,
    name text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: qc_defect_reasons_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.qc_defect_reasons ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME public.qc_defect_reasons_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: qc_inspectors; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.qc_inspectors (
    id integer NOT NULL,
    name text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: qc_inspectors_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.qc_inspectors ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME public.qc_inspectors_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: run_sheet_daily_dispatches; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.run_sheet_daily_dispatches (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    dispatch_date date NOT NULL,
    item_key text NOT NULL,
    item_name text DEFAULT ''::text NOT NULL,
    dispatch_qty integer DEFAULT 0 NOT NULL,
    remarks text DEFAULT ''::text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT run_sheet_daily_dispatches_dispatch_qty_check CHECK ((dispatch_qty >= 0))
);


--
-- Name: run_sheet_opening_stock; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.run_sheet_opening_stock (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    month_key text NOT NULL,
    item_key text NOT NULL,
    item_name text DEFAULT ''::text NOT NULL,
    opening_stock integer DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT run_sheet_opening_stock_month_key_check CHECK ((month_key ~ '^\d{4}-\d{2}$'::text)),
    CONSTRAINT run_sheet_opening_stock_opening_stock_check CHECK ((opening_stock >= 0))
);


--
-- Name: shift_incharges; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.shift_incharges (
    id integer NOT NULL,
    name text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: shift_incharges_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.shift_incharges ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME public.shift_incharges_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: shift_item_production; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.shift_item_production (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    log_date date NOT NULL,
    shift text NOT NULL,
    line text NOT NULL,
    item_key text NOT NULL,
    item_id text,
    item_code text DEFAULT ''::text NOT NULL,
    item_name text NOT NULL,
    total_production integer DEFAULT 0 NOT NULL,
    remarks text DEFAULT ''::text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT shift_item_production_total_production_check CHECK ((total_production >= 0))
);


--
-- Name: shift_line_incharges; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.shift_line_incharges (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    log_date date NOT NULL,
    shift text NOT NULL,
    line text NOT NULL,
    incharge_name text DEFAULT ''::text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: shift_logs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.shift_logs (
    id text NOT NULL,
    log_date date NOT NULL,
    shift text NOT NULL,
    line text NOT NULL,
    sr_no integer NOT NULL,
    machine_id text,
    machine_name text NOT NULL,
    operator_name text DEFAULT ''::text,
    item_id text DEFAULT ''::text,
    item_name text DEFAULT ''::text,
    operation text DEFAULT ''::text,
    std_output integer DEFAULT 0,
    actual_output integer DEFAULT 0,
    rework integer DEFAULT 0,
    bd_no_disc numeric(10,2) DEFAULT 0.00,
    bd_change numeric(10,2) DEFAULT 0.00,
    bd_power numeric(10,2) DEFAULT 0.00,
    bd_operator numeric(10,2) DEFAULT 0.00,
    remarks text DEFAULT ''::text,
    updated_at timestamp with time zone DEFAULT now(),
    cycle_time numeric(10,2) DEFAULT 0.00 NOT NULL,
    total_working_minutes numeric(10,2) DEFAULT 1350.00 NOT NULL,
    bd_machine numeric(10,2) DEFAULT 0.00,
    bd_fix_prog numeric(10,2) DEFAULT 0.00,
    bd_no_disc_pct numeric(6,2) GENERATED ALWAYS AS (round(((COALESCE(bd_no_disc, (0)::numeric) / NULLIF(total_working_minutes, (0)::numeric)) * 100.0), 2)) STORED,
    bd_change_pct numeric(6,2) GENERATED ALWAYS AS (round(((COALESCE(bd_change, (0)::numeric) / NULLIF(total_working_minutes, (0)::numeric)) * 100.0), 2)) STORED,
    bd_power_pct numeric(6,2) GENERATED ALWAYS AS (round(((COALESCE(bd_power, (0)::numeric) / NULLIF(total_working_minutes, (0)::numeric)) * 100.0), 2)) STORED,
    bd_operator_pct numeric(6,2) GENERATED ALWAYS AS (round(((COALESCE(bd_operator, (0)::numeric) / NULLIF(total_working_minutes, (0)::numeric)) * 100.0), 2)) STORED,
    bd_machine_pct numeric(6,2) GENERATED ALWAYS AS (round(((COALESCE(bd_machine, (0)::numeric) / NULLIF(total_working_minutes, (0)::numeric)) * 100.0), 2)) STORED,
    bd_fix_prog_pct numeric(6,2) GENERATED ALWAYS AS (round(((COALESCE(bd_fix_prog, (0)::numeric) / NULLIF(total_working_minutes, (0)::numeric)) * 100.0), 2)) STORED,
    run_no integer DEFAULT 1 NOT NULL,
    is_temp_machine boolean DEFAULT false NOT NULL,
    bd_misc numeric(10,2) DEFAULT 0.00 NOT NULL,
    bd_misc_pct numeric(6,2) GENERATED ALWAYS AS (round(((COALESCE(bd_misc, (0)::numeric) / NULLIF(total_working_minutes, (0)::numeric)) * 100.0), 2)) STORED,
    total_bd_minutes numeric(10,2) GENERATED ALWAYS AS (((((((COALESCE(bd_no_disc, (0)::numeric) + COALESCE(bd_change, (0)::numeric)) + COALESCE(bd_power, (0)::numeric)) + COALESCE(bd_operator, (0)::numeric)) + COALESCE(bd_machine, (0)::numeric)) + COALESCE(bd_fix_prog, (0)::numeric)) + COALESCE(bd_misc, (0)::numeric))) STORED,
    total_bd_pct numeric(6,2) GENERATED ALWAYS AS (round(((((((((COALESCE(bd_no_disc, (0)::numeric) + COALESCE(bd_change, (0)::numeric)) + COALESCE(bd_power, (0)::numeric)) + COALESCE(bd_operator, (0)::numeric)) + COALESCE(bd_machine, (0)::numeric)) + COALESCE(bd_fix_prog, (0)::numeric)) + COALESCE(bd_misc, (0)::numeric)) / NULLIF(total_working_minutes, (0)::numeric)) * 100.0), 2)) STORED,
    overtime_minutes numeric(8,2) DEFAULT 0 NOT NULL,
    is_merged_dt boolean DEFAULT false NOT NULL,
    is_manual_std boolean DEFAULT false NOT NULL,
    bd_tool_fixing numeric(8,2) DEFAULT 0 NOT NULL,
    bd_tool_fixing_pct numeric(6,2) DEFAULT 0 NOT NULL,
    bd_rework numeric(8,2) DEFAULT 0 NOT NULL,
    bd_rework_pct numeric(6,2) DEFAULT 0 NOT NULL,
    CONSTRAINT shift_logs_bd_rework_check CHECK ((bd_rework >= (0)::numeric)),
    CONSTRAINT shift_logs_bd_tool_fixing_check CHECK ((bd_tool_fixing >= (0)::numeric)),
    CONSTRAINT shift_logs_overtime_minutes_check CHECK ((overtime_minutes >= (0)::numeric))
);


--
-- Name: shifts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.shifts (
    id text NOT NULL,
    shift_code text NOT NULL,
    display_name text NOT NULL,
    start_time time without time zone NOT NULL,
    end_time time without time zone NOT NULL,
    shift_working_minutes numeric(10,2) DEFAULT 450.00 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    rest_break_minutes integer DEFAULT 30 NOT NULL,
    cleaning_break_minutes integer DEFAULT 15 NOT NULL
);


--
-- Name: vw_powerbi_shift_logs; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.vw_powerbi_shift_logs AS
 SELECT id,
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
    std_output,
    actual_output,
    rework,
    bd_no_disc,
    bd_no_disc_pct,
    bd_change,
    bd_change_pct,
    bd_power,
    bd_power_pct,
    bd_operator,
    bd_operator_pct,
    bd_machine,
    bd_machine_pct,
    bd_fix_prog,
    bd_fix_prog_pct,
    bd_misc,
    bd_misc_pct,
    total_bd_minutes,
    total_bd_pct,
        CASE
            WHEN (COALESCE(std_output, 0) > 0) THEN round((((COALESCE(actual_output, 0))::numeric / (std_output)::numeric) * 100.0), 2)
            ELSE (0)::numeric
        END AS efficiency_pct,
    remarks,
    updated_at
   FROM public.shift_logs s;


--
-- Name: machine_item_cycle_times id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_item_cycle_times ALTER COLUMN id SET DEFAULT nextval('public.machine_item_cycle_times_id_seq'::regclass);


--
-- Name: operators id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.operators ALTER COLUMN id SET DEFAULT nextval('public.operators_id_seq'::regclass);


--
-- Name: item_groups item_groups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.item_groups
    ADD CONSTRAINT item_groups_pkey PRIMARY KEY (id);


--
-- Name: items items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.items
    ADD CONSTRAINT items_pkey PRIMARY KEY (id);


--
-- Name: machine_item_cycle_times machine_item_cycle_times_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_item_cycle_times
    ADD CONSTRAINT machine_item_cycle_times_pkey PRIMARY KEY (id);


--
-- Name: machines machines_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machines
    ADD CONSTRAINT machines_pkey PRIMARY KEY (id);


--
-- Name: operators operators_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.operators
    ADD CONSTRAINT operators_name_key UNIQUE (name);


--
-- Name: operators operators_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.operators
    ADD CONSTRAINT operators_pkey PRIMARY KEY (id);


--
-- Name: production_lines production_lines_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.production_lines
    ADD CONSTRAINT production_lines_name_key UNIQUE (name);


--
-- Name: production_lines production_lines_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.production_lines
    ADD CONSTRAINT production_lines_pkey PRIMARY KEY (id);


--
-- Name: qc_batch_inspections qc_batch_inspections_batch_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.qc_batch_inspections
    ADD CONSTRAINT qc_batch_inspections_batch_id_key UNIQUE (batch_id);


--
-- Name: qc_batch_inspections qc_batch_inspections_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.qc_batch_inspections
    ADD CONSTRAINT qc_batch_inspections_pkey PRIMARY KEY (id);


--
-- Name: qc_defect_attributions qc_defect_attributions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.qc_defect_attributions
    ADD CONSTRAINT qc_defect_attributions_pkey PRIMARY KEY (id);


--
-- Name: qc_defect_reasons qc_defect_reasons_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.qc_defect_reasons
    ADD CONSTRAINT qc_defect_reasons_pkey PRIMARY KEY (id);


--
-- Name: qc_inspectors qc_inspectors_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.qc_inspectors
    ADD CONSTRAINT qc_inspectors_pkey PRIMARY KEY (id);


--
-- Name: run_sheet_daily_dispatches run_sheet_daily_dispatches_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.run_sheet_daily_dispatches
    ADD CONSTRAINT run_sheet_daily_dispatches_pkey PRIMARY KEY (id);


--
-- Name: run_sheet_daily_dispatches run_sheet_daily_dispatches_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.run_sheet_daily_dispatches
    ADD CONSTRAINT run_sheet_daily_dispatches_unique UNIQUE (dispatch_date, item_key);


--
-- Name: run_sheet_opening_stock run_sheet_opening_stock_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.run_sheet_opening_stock
    ADD CONSTRAINT run_sheet_opening_stock_pkey PRIMARY KEY (id);


--
-- Name: run_sheet_opening_stock run_sheet_opening_stock_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.run_sheet_opening_stock
    ADD CONSTRAINT run_sheet_opening_stock_unique UNIQUE (month_key, item_key);


--
-- Name: shift_incharges shift_incharges_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shift_incharges
    ADD CONSTRAINT shift_incharges_pkey PRIMARY KEY (id);


--
-- Name: shift_item_production shift_item_production_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shift_item_production
    ADD CONSTRAINT shift_item_production_pkey PRIMARY KEY (id);


--
-- Name: shift_line_incharges shift_line_incharges_date_shift_line_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shift_line_incharges
    ADD CONSTRAINT shift_line_incharges_date_shift_line_key UNIQUE (log_date, shift, line);


--
-- Name: shift_line_incharges shift_line_incharges_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shift_line_incharges
    ADD CONSTRAINT shift_line_incharges_pkey PRIMARY KEY (id);


--
-- Name: shift_logs shift_logs_log_date_shift_line_machine_run_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shift_logs
    ADD CONSTRAINT shift_logs_log_date_shift_line_machine_run_key UNIQUE (log_date, shift, line, machine_id, run_no);


--
-- Name: shift_logs shift_logs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shift_logs
    ADD CONSTRAINT shift_logs_pkey PRIMARY KEY (id);


--
-- Name: shifts shifts_display_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shifts
    ADD CONSTRAINT shifts_display_name_key UNIQUE (display_name);


--
-- Name: shifts shifts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shifts
    ADD CONSTRAINT shifts_pkey PRIMARY KEY (id);


--
-- Name: shifts shifts_shift_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shifts
    ADD CONSTRAINT shifts_shift_code_key UNIQUE (shift_code);


--
-- Name: machine_item_cycle_times uq_machine_item_operation; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_item_cycle_times
    ADD CONSTRAINT uq_machine_item_operation UNIQUE (machine_id, item_id, operation);


--
-- Name: shift_item_production uq_shift_item_production; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shift_item_production
    ADD CONSTRAINT uq_shift_item_production UNIQUE (log_date, shift, line, item_key);


--
-- Name: idx_mict_lookup; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_mict_lookup ON public.machine_item_cycle_times USING btree (machine_id, item_id, operation);


--
-- Name: idx_shift_item_prod_date_shift_line; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_shift_item_prod_date_shift_line ON public.shift_item_production USING btree (log_date, shift, line);


--
-- Name: idx_shift_item_prod_item_key; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_shift_item_prod_item_key ON public.shift_item_production USING btree (item_key, log_date);


--
-- Name: idx_shift_logs_filter; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_shift_logs_filter ON public.shift_logs USING btree (log_date, shift, line);


--
-- Name: item_groups_name_lower_uidx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX item_groups_name_lower_uidx ON public.item_groups USING btree (lower(btrim(name)));


--
-- Name: items_item_group_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX items_item_group_id_idx ON public.items USING btree (item_group_id);


--
-- Name: qc_batch_inspections_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX qc_batch_inspections_date_idx ON public.qc_batch_inspections USING btree (log_date, shift, line);


--
-- Name: qc_defect_attributions_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX qc_defect_attributions_date_idx ON public.qc_defect_attributions USING btree (log_date, shift, line);


--
-- Name: qc_defect_attributions_group_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX qc_defect_attributions_group_idx ON public.qc_defect_attributions USING btree (inspection_id, defect_type, group_order, defect_group_id);


--
-- Name: qc_defect_attributions_machine_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX qc_defect_attributions_machine_idx ON public.qc_defect_attributions USING btree (machine_id, log_date);


--
-- Name: qc_defect_reasons_name_lower_uidx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX qc_defect_reasons_name_lower_uidx ON public.qc_defect_reasons USING btree (lower(btrim(name)));


--
-- Name: qc_inspectors_name_lower_uidx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX qc_inspectors_name_lower_uidx ON public.qc_inspectors USING btree (lower(btrim(name)));


--
-- Name: run_sheet_daily_dispatches_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX run_sheet_daily_dispatches_date_idx ON public.run_sheet_daily_dispatches USING btree (dispatch_date, item_key);


--
-- Name: run_sheet_opening_stock_month_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX run_sheet_opening_stock_month_idx ON public.run_sheet_opening_stock USING btree (month_key);


--
-- Name: shift_incharges_name_lower_uidx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX shift_incharges_name_lower_uidx ON public.shift_incharges USING btree (lower(btrim(name)));


--
-- Name: shift_line_incharges_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX shift_line_incharges_date_idx ON public.shift_line_incharges USING btree (log_date);


--
-- Name: machine_item_cycle_times fk_mict_item; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_item_cycle_times
    ADD CONSTRAINT fk_mict_item FOREIGN KEY (item_id) REFERENCES public.items(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: machine_item_cycle_times fk_mict_machine; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.machine_item_cycle_times
    ADD CONSTRAINT fk_mict_machine FOREIGN KEY (machine_id) REFERENCES public.machines(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: items items_item_group_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.items
    ADD CONSTRAINT items_item_group_id_fkey FOREIGN KEY (item_group_id) REFERENCES public.item_groups(id) ON DELETE SET NULL;


--
-- Name: qc_batch_inspections qc_batch_inspections_batch_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.qc_batch_inspections
    ADD CONSTRAINT qc_batch_inspections_batch_id_fkey FOREIGN KEY (batch_id) REFERENCES public.shift_item_production(id) ON DELETE CASCADE;


--
-- Name: qc_defect_attributions qc_defect_attributions_batch_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.qc_defect_attributions
    ADD CONSTRAINT qc_defect_attributions_batch_id_fkey FOREIGN KEY (batch_id) REFERENCES public.shift_item_production(id) ON DELETE CASCADE;


--
-- Name: qc_defect_attributions qc_defect_attributions_inspection_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.qc_defect_attributions
    ADD CONSTRAINT qc_defect_attributions_inspection_id_fkey FOREIGN KEY (inspection_id) REFERENCES public.qc_batch_inspections(id) ON DELETE CASCADE;


--
-- Name: shift_item_production shift_item_production_item_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shift_item_production
    ADD CONSTRAINT shift_item_production_item_id_fkey FOREIGN KEY (item_id) REFERENCES public.items(id) ON DELETE SET NULL;


--
-- Name: items Allow all access to items; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Allow all access to items" ON public.items USING (true) WITH CHECK (true);


--
-- Name: machines Allow all access to machines; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Allow all access to machines" ON public.machines USING (true) WITH CHECK (true);


--
-- Name: operators Allow all access to operators; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Allow all access to operators" ON public.operators USING (true) WITH CHECK (true);


--
-- Name: shift_logs Allow all access to shift_logs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Allow all access to shift_logs" ON public.shift_logs USING (true) WITH CHECK (true);


--
-- Name: item_groups; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.item_groups ENABLE ROW LEVEL SECURITY;

--
-- Name: items; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.items ENABLE ROW LEVEL SECURITY;

--
-- Name: machine_item_cycle_times; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.machine_item_cycle_times ENABLE ROW LEVEL SECURITY;

--
-- Name: machines; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.machines ENABLE ROW LEVEL SECURITY;

--
-- Name: operators; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.operators ENABLE ROW LEVEL SECURITY;

--
-- Name: production_lines; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.production_lines ENABLE ROW LEVEL SECURITY;

--
-- Name: qc_batch_inspections; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.qc_batch_inspections ENABLE ROW LEVEL SECURITY;

--
-- Name: qc_defect_attributions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.qc_defect_attributions ENABLE ROW LEVEL SECURITY;

--
-- Name: qc_defect_reasons; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.qc_defect_reasons ENABLE ROW LEVEL SECURITY;

--
-- Name: qc_inspectors; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.qc_inspectors ENABLE ROW LEVEL SECURITY;

--
-- Name: run_sheet_daily_dispatches; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.run_sheet_daily_dispatches ENABLE ROW LEVEL SECURITY;

--
-- Name: run_sheet_opening_stock; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.run_sheet_opening_stock ENABLE ROW LEVEL SECURITY;

--
-- Name: shift_incharges; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.shift_incharges ENABLE ROW LEVEL SECURITY;

--
-- Name: shift_item_production; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.shift_item_production ENABLE ROW LEVEL SECURITY;

--
-- Name: shift_line_incharges; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.shift_line_incharges ENABLE ROW LEVEL SECURITY;

--
-- Name: shift_logs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.shift_logs ENABLE ROW LEVEL SECURITY;

--
-- Name: shifts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.shifts ENABLE ROW LEVEL SECURITY;

--
-- PostgreSQL database dump complete
--

\unrestrict pji2MHlpLc3tQg8nw5WONH8lgtAobjy3qqu17LaDAiogya5IuAJvyuv62hyegaN

