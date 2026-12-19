--
-- PostgreSQL database dump
--

\restrict wnUhcwUdIgC2Qb5dhLe7iYAclYVbrWuzF6Lo9UQNwEQfHPtzycjT6cbFxeqgnqz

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

CREATE SCHEMA public;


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
-- Data for Name: item_groups; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.item_groups (id, name, client_name, order_qty, order_start_date, is_active, created_at, updated_at) FROM stdin;
1	NEF -4		0	\N	t	2026-12-15 08:55:18.28412+00	2026-12-15 08:55:17.773+00
2	Tata Motors		0	\N	t	2026-12-15 08:56:29.05041+00	2026-12-15 08:56:28.625+00
3	AVL		0	\N	t	2026-12-15 08:56:48.09957+00	2026-12-15 08:56:47.942+00
4	others		0	\N	t	2026-12-15 08:57:52.866947+00	2026-12-15 08:57:52.617+00
5	ITR		0	\N	t	2026-12-15 08:59:45.502545+00	2026-12-15 08:59:45.081+00
\.


--
-- Data for Name: items; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.items (id, item_code, item_name, operation, created_at, item_group_id) FROM stdin;
item_4_s_p_1795078105154	4-S.P	4-S.Pp	Top-Finish-Milling, Bottom-Rough-Milling, Injector, Valve Seat / Valve Guide	2026-11-19 08:48:25.750912+00	2
item_4_s_p_1796373092462	4-S.P	4-S.Pp	top rough milling	2026-12-04 08:31:32.885559+00	2
item_4_s_p_1796377218125	4-S.P	4-S.Pp	Bottom Rough	2026-12-04 09:40:18.195003+00	2
item_4_s_p_1796377323973	4-S.P	4-S.Pp	Bottom Dowel	2026-12-04 09:42:04.233484+00	2
item_4_s_p_1796378732207	4-S.P	4-S.Pp	injector pad mill	2026-12-04 10:05:32.568942+00	2
item_4_s_p_1796465022725	4-S.P	4-S.Pp	injector	2026-12-05 10:03:43.129404+00	2
item_4_s_p_1796902500770	4-S.P	4-S.Pp	Side Finish Milling	2026-12-10 11:35:01.110946+00	2
item_4_s_p_1796974772795	4-S.P	4-S.Pp	Bottom Finish Milling	2026-12-11 07:39:33.271134+00	2
item_vst_1797043665267	VST	VST	150	2026-12-12 02:47:45.681425+00	4
item_vst_1797059578660	VST	VST	3rd Setup	2026-12-12 07:12:59.354762+00	4
item_5074_1796903563347	5074	Ur	Griding	2026-12-10 11:52:43.749904+00	5
item_5074_1796982392700	5074	Ur	Exhaust face finish milling	2026-12-11 09:46:32.773128+00	5
item_40038_1796982595004	40038	Ur	T/B grinding	2026-12-11 09:49:55.106914+00	5
item_40038_1797279701670	40038	Ur	V\\S Cutting	2026-12-14 20:21:42.348926+00	5
item_mef_t3_1797362379831	MEF-T3	MEF TIER-III	V\\S V\\G O|\\G	2026-12-15 19:19:41.066004+00	1
item_mef_t3_1795934249992	MEF-T3	MEF TIER-III	Dowel + MB	2026-11-29 06:37:30.856688+00	1
it_mef_t3_side_rough_milling	MEF-T3	MEF TIER-III	Side-Rough-Milling	2026-11-16 06:44:40.308821+00	1
it_mef_t3_injector	MEF-T3	MEF TIER-III	Injector	2026-11-16 06:44:40.308821+00	1
it_mef_t3_rear_frount_milling	MEF-T3	MEF TIER-III	Rear & Frount-Milling	2026-11-16 06:44:40.308821+00	1
it_mef_t3_top_operation	MEF-T3	MEF TIER-III	Top-Operation	2026-11-16 06:44:40.308821+00	1
it_mef_t3_bottom_finish	MEF-T3	MEF TIER-III	Bottom-Finish	2026-11-16 06:44:40.308821+00	1
item_mef_tier_iii_1794807910521	MEF-T3	MEF TIER-III	Bottom-Rough	2026-11-16 05:45:11.403566+00	1
it_mef_t3_top_finish_milling	MEF-T3	MEF TIER-III	Top-Finish-Milling	2026-11-16 06:44:40.308821+00	1
item_2932_1797321610259	2932	ITR	Side finish	2026-12-15 08:00:10.640669+00	\N
it_mef_t3_side_finish_milling	MEF-T3	MEF TIER-III	Side-Finish-Milling	2026-11-16 06:44:40.308821+00	1
	MEF-T3	MEF TIER-III	Dowel	2026-11-16 07:01:40.725374+00	1
item_a_4_1795151636759	A-4	A-4	OP-10 Turning, Side-Rough-Milling, VS\\V4, Injector, Top Rough Milling	2026-11-20 05:13:57.578292+00	\N
item_dhurve_1795862671016	Dhurve	Dhurve	Top Finish Milling, Section KK, Side Drilling	2026-11-28 10:44:31.615997+00	3
item_nef_4_s_type_1797102977352	NEF_4 S TYPE	NEF  4  S  TYPE	INJECTOR	2026-12-12 19:16:17.929512+00	1
item_nef_4_s_type_1797103110959	NEF_4 S TYPE	NEF  4  S  TYPE	REAR FRONT SIDE FINISH MILLING	2026-12-12 19:18:31.290681+00	1
item_nef_4_s_type_1797103227593	NEF_4 S TYPE	NEF  4  S  TYPE	SIDE ROUGH MILLING	2026-12-12 19:20:27.950951+00	1
item_nef_4_1794912366297	NEF-4	NEF-4-P-TYPE	Dowel, Rear-Front Milling, Side-Rough-Milling, Side-Finish-Milling, Top-Operation, Bottom-Finish-Milling, Top-Finish-Milling, Bottom-Rough, Injector, Valve saet / Valve Guide + Side Welch Plug, Push Rod + LB	2026-11-17 10:46:07.166469+00	1
item_nef_4_1795933833706	NEF-4	NEF-4-P-TYPE	Top + Side Drilling	2026-11-29 06:30:34.523128+00	1
item_nef_4_1796901543730	NEF-4	NEF-4-P-TYPE	Top rough milling	2026-12-10 11:19:04.10051+00	1
item_nef_4_1796974053497	NEF-4	NEF-4-P-TYPE	Top Finish Milling	2026-12-11 07:27:33.98791+00	1
item_nef_4_1796974883011	NEF-4	NEF-4-P-TYPE	MB Operation	2026-12-11 07:41:23.422549+00	1
item_nef_4_1796975264875	NEF-4	NEF-4-P-TYPE	Vs +VG +Oil Gallery	2026-12-11 07:47:45.260146+00	1
item_itr_1797088884874	ITR	11711	SF	2026-12-12 15:21:25.310131+00	5
item_itr_1797103461282	ITR	5073	S.F	2026-12-12 19:24:21.71144+00	5
item_itr_1797279532554	ITR	5074	V\\S Cutting	2026-12-14 20:18:52.966247+00	5
item_itr_1797321735854	ITR	5073	Top/bottom grinding	2026-12-15 08:02:16.317618+00	5
item_a_4_1796974493262	A-4	A-4	Dowel	2026-12-11 07:34:53.648012+00	\N
item_t_3_1797321195832	T - 3	Tier 3	TR	2026-12-15 07:53:16.274703+00	\N
item_nef_4_1796975393131	NEF-4	NEF-4-P-TYPE	VS/ VG +Oil Gallery	2026-12-11 07:49:53.506571+00	1
item_nef_4_1797196687729	NEF-4	NEF-4-P-TYPE	Vs+Vg+Oil Gallery+S.D	2026-12-13 21:18:08.178263+00	1
item_dhurve_1795946894523	Dhurve	Dhurve	Top rough Milling	2026-11-29 10:08:15.093293+00	3
item_dhurve_1795947022886	Dhurve	Dhurve	Side Rough Milling	2026-11-29 10:10:24.125897+00	3
item_dhurve_1795947130622	Dhurve	Dhurve	Side Finish Milling	2026-11-29 10:12:11.26171+00	3
item_dhurve_1796974265982	Dhurve	Dhurve	Top Drilling Operation	2026-12-11 07:31:06.54526+00	3
item_dhurve_1796974456917	Dhurve	Dhurve	Bottom Dowel	2026-12-11 07:34:17.228867+00	3
item_mef_t3_1795945629865	MEF-T3	MEF TIER-III	Top operation+ Side Drilling	2026-11-29 09:47:10.757743+00	1
item_mef_t3_1796377187776	MEF-T3	MEF TIER-III	top Rough	2026-12-04 09:39:48.09125+00	1
item_mef_t3_1797296638025	MEF-T3	MEF TIER-III	Top Finish Milling	2026-12-15 01:03:58.48832+00	1
item_mef_t3_1797320536658	MEF-T3	MEF TIER-III	MB opera	2026-12-15 07:42:16.884731+00	1
item_mef_t3_1797325046895_0	MEF-T3	MEF TIER-III	swap	2026-12-15 08:57:26.933408+00	1
item_mef_t3_1797325046895_1	MEF-T3	MEF TIER-III	SWAP/VS/V4	2026-12-15 08:57:26.933408+00	1
item_mef_t3_1797325046895_2	MEF-T3	MEF TIER-III	Dowel	2026-12-15 08:57:26.933408+00	1
item_mef_t3_1797325046895_3	MEF-T3	MEF TIER-III	Rear-Front-Side-Finish-milling	2026-12-15 08:57:26.933408+00	1
item_r_nakhale_1797478509944	R.NAKHALE	R.NAKHALE	sd	2026-12-17 03:35:10.723833+00	\N
item_t_3_1797501485879	T - 3	Tier 3	Top Finish Milling	2026-12-17 09:58:06.373504+00	\N
item_t_3_1797501615972	T - 3	Tier 3	MB Operation	2026-12-17 10:00:16.370059+00	\N
item_t_3_1797533472467	T - 3	Tier 3	VS/VS+S.S+O.H+OIL GALLERY+SIDE W.P	2026-12-17 18:51:13.085253+00	\N
item_t_3_1797533589701	T - 3	Tier 3	REAR FRONT FINISH MILLING	2026-12-17 18:53:09.885559+00	\N
item_t_3_1797533731975	T - 3	Tier 3	BOTTOM ROUGH MILLING	2026-12-17 18:55:32.76963+00	\N
item_t_3_1797533790377	T - 3	Tier 3	DOWEL	2026-12-17 18:56:30.50184+00	\N
item_t_3_1797533952339	T - 3	Tier 3	INJECTOR	2026-12-17 18:59:12.976765+00	\N
item_t_3_1797534211894	T - 3	Tier 3	SIDE ROUGH MILLING	2026-12-17 19:03:32.360119+00	\N
item_t_3_1797534830631	T - 3	Tier 3	SIDE FINISH MILLING	2026-12-17 19:13:50.779154+00	\N
item_t_3_1797535452376	T - 3	Tier 3	TOP+SIDE DRILLING	2026-12-17 19:24:13.015459+00	\N
item_t_3_1797535596258	T - 3	Tier 3	TOP DRILLING	2026-12-17 19:26:36.905485+00	\N
item_t_3_1797535686829	T - 3	Tier 3	BOTTOM FINISH MILLING	2026-12-17 19:28:07.52999+00	\N
item_4_s_p_1797572119690	4-S.P	4-S.Pp	Oil Hole	2026-12-18 05:35:20.57802+00	2
item_4_s_p_1797561619730	4-S.P	4-S.Pp	Vs-VG+SD OPN.	2026-12-18 02:40:20.36262+00	2
item_4_s_p_1796975049521	4-S.P	4-S.Pp	Top Drilling Operation	2026-12-11 07:44:09.862013+00	2
item_4_s_p_1796975652769	4-S.P	4-S.Pp	Side Drilling +Oil Hole +Push Rod	2026-12-11 07:54:13.179181+00	2
item_4_s_p_1797241846045	4-S.P	4-S.Pp	S/D WP	2026-12-14 09:50:46.504572+00	2
item_4_s_p_1797309306778	4-S.P	4-S.Pp	Full Side Drilling Operation	2026-12-15 04:35:07.010512+00	2
item_4_s_p_1797321437932	4-S.P	4-S.Pp	Push Rod	2026-12-15 07:57:18.155554+00	2
item_itr_1797603157650	ITR	6427	30	2026-12-18 14:12:38.349195+00	5
item_itr_1797384512925	ITR	2932	60	2026-12-16 01:28:33.056251+00	5
item_itr_1797524334259	ITR	6425	25	2026-12-17 16:18:55.031921+00	5
item_itr_1797531186680	ITR	2932	T\\B Grinder	2026-12-17 18:13:07.335592+00	5
\.


--
-- Data for Name: machine_item_cycle_times; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.machine_item_cycle_times (id, machine_id, item_id, operation, cycle_time, is_active, updated_at) FROM stdin;
173	m1794806659468	it_mef_t3_injector	Dowel	9.50	t	2026-11-19 08:50:26.03+00
158	m1794806766894	it_mef_t3_injector	Injector	15.50	t	2026-11-19 08:50:26.03+00
159	m1794806845149	it_mef_t3_injector	Rear & Frount-Milling	25.00	t	2026-11-19 08:50:26.03+00
160	m1794806871203	it_mef_t3_injector	Side-Rough-Milling	10.00	t	2026-11-19 08:50:26.03+00
161	m1794806899884	it_mef_t3_injector	Side-Finish-Milling	14.00	t	2026-11-19 08:50:26.03+00
239	m1794807031457	it_mef_t3_injector	Injector	19.00	t	2026-11-19 08:50:26.03+00
12	m1794806331493	item_mef_tier_iii_1794807910521	Bottom-Rough	8.00	t	2026-11-16 05:46:30.284+00
14	m1794806331493	it_mef_t3_top_finish_milling	Injector	9.00	t	2026-11-16 07:02:49.776+00
163	m1794807111190	it_mef_t3_injector	Top-Operation	8.00	t	2026-11-19 08:50:26.031+00
164	m1794807141176	it_mef_t3_injector	Bottom-Finish	8.00	t	2026-11-19 08:50:26.031+00
16	m1794806659468	it_mef_t3_top_finish_milling	Dowel	9.50	t	2026-11-19 09:09:42.482+00
18	m1794806766894	it_mef_t3_top_finish_milling	Injector	15.50	t	2026-11-19 09:09:42.482+00
19	m1794806845149	it_mef_t3_top_finish_milling	Rear & Frount-Milling	25.00	t	2026-11-19 09:09:42.482+00
20	m1794806871203	it_mef_t3_top_finish_milling	Side-Rough-Milling	10.00	t	2026-11-19 09:09:42.482+00
21	m1794806899884	it_mef_t3_top_finish_milling	Side-Finish-Milling	14.00	t	2026-11-19 09:09:42.482+00
66	m1794806331493	it_mef_t3_top_finish_milling	Top-Finish-Milling	5.00	t	2026-11-17 06:09:02.152+00
26	m1794806331493	it_mef_t3_top_finish_milling	Bottom-Rough	8.00	t	2026-11-17 09:00:17.25+00
99	m1794806331493	it_mef_t3_top_finish_milling	adfssaf	5.00	t	2026-11-17 06:41:18.043+00
23	m1794807111190	it_mef_t3_top_finish_milling	Top-Operation	8.00	t	2026-11-19 09:09:42.482+00
24	m1794807141176	it_mef_t3_top_finish_milling	Bottom-Finish	8.00	t	2026-11-19 09:09:42.482+00
354	m_31_1795076621316	item_nef_4_1794912366297	Side-Finish-Milling	12.00	t	2026-12-11 09:56:46.524+00
364	m_128_1795076674244	item_a_4_1795151636759	Injector	16.00	t	2026-11-28 08:30:29.041+00
15	m1794807288800	it_mef_t3_top_finish_milling	Top-Finish-Milling	20.00	t	2026-11-17 09:00:17.25+00
22	m1794807031457	it_mef_t3_top_finish_milling	Injector	19.00	t	2026-11-17 09:00:17.25+00
387	m_121_1795076644617	item_4_s_p_1795078105154	Injector	38.00	t	2026-12-18 18:16:46.113+00
316	m1794807111190	item_nef_4_1794912366297	Top-Operation	8.00	t	2026-12-18 01:24:59.306+00
389	m_128_1795076674244	item_4_s_p_1795078105154	Valve Seat / Valve Guide	19.00	t	2026-12-17 18:47:13.182+00
162	m1794807058599	it_mef_t3_injector	Top-Finish-Milling	11.00	t	2026-11-19 06:02:06.073+00
356	m_129_1795076715163	item_nef_4_1794912366297	Injector	7.00	t	2026-11-28 08:30:29.041+00
103	m1794806331493	it_mef_t3_rear_frount_milling	Bottom-Rough	8.00	t	2026-11-29 06:33:55.261+00
306	m1794806899884	it_mef_t3_rear_frount_milling	Side-Finish-Milling	14.00	t	2026-11-19 09:27:33.757+00
291	m1794806659468	item_nef_4_1794912366297	Dowel	16.00	t	2026-12-11 10:08:49.728+00
355	m_121_1795076644617	item_a_4_1795151636759	VS\\V4	23.00	t	2026-12-05 10:08:00.981+00
301	m1794806766894	item_nef_4_1794912366297	Injector	15.50	t	2026-11-29 06:15:44.778+00
305	m1794806871203	item_nef_4_1794912366297	Side-Rough-Milling	10.00	t	2026-12-11 10:10:56.733+00
362	m_121_1795076644617	item_4_s_p_1795078105154	Top-Finish-Milling	38.00	t	2026-12-18 20:53:40.241+00
307	m1794806899884	item_nef_4_1794912366297	Side-Finish-Milling	14.00	t	2026-11-29 06:15:44.778+00
347	m_129_1795076715163	it_mef_t3_side_rough_milling	SWAP/vs/v4	18.00	t	2026-11-20 05:37:39.064+00
349	m_106_1795076738876	it_mef_t3_side_finish_milling	Rear-Front-Side-Finish-milling	18.00	t	2026-11-20 05:37:39.064+00
308	m1794807111190	it_mef_t3_rear_frount_milling	Top-Operation	8.00	t	2026-11-19 09:41:02.18+00
318	m1794807141176	item_nef_4_1794912366297	Dowel	8.00	t	2026-11-19 09:41:02.18+00
309	m1794807141176	it_mef_t3_rear_frount_milling	Bottom-Finish	8.00	t	2026-11-19 09:41:02.18+00
172	m1794806331493	it_mef_t3_injector	Bottom-Rough	8.00	t	2026-11-19 09:46:12.151+00
322	m1794806766894	item_nef_4_1794912366297	Dowel	15.50	t	2026-11-19 09:46:12.151+00
376	m_129_1795076715163	item_nef_4_1794912366297	Top-Finish-Milling	7.00	t	2026-11-28 08:30:29.041+00
252	m1794806331493	item_nef_4_1794912366297	Bottom-Rough	8.00	t	2026-11-28 08:43:09.533+00
351	m_129_1795076715163	it_mef_t3_injector	SWAP/vs/v4	18.00	t	2026-11-20 06:28:55.573+00
353	m_102_1795076439589	item_4_s_p_1795078105154	Bottom-Rough-Milling	20.00	t	2026-11-20 06:38:06.564+00
363	m_128_1795076674244	item_4_s_p_1795078105154	Top-Finish-Milling	14.00	t	2026-11-28 08:30:14.595+00
217	m1794807288800	item_nef_4_1794912366297	Top-Finish-Milling	12.00	t	2026-11-28 08:44:42.964+00
357	m_129_1795076715163	item_nef_4_1794912366297	Side-Finish-Milling	9.00	t	2026-11-28 08:30:14.595+00
329	m1794806659468	it_mef_t3_rear_frount_milling	Dowel	9.50	t	2026-11-29 06:33:55.261+00
395	m_102_1795076439589	item_a_4_1795151636759	Top Rough Milling	12.00	t	2026-11-28 11:14:03.929+00
300	m1794806766894	it_mef_t3_rear_frount_milling	Injector	15.50	t	2026-11-29 06:33:55.261+00
385	m_13_1795076473854	item_dhurve_1795862671016	Top Finish Milling	12.00	t	2026-11-28 11:14:03.929+00
276	m1794807288800	item_4_s_p_1795078105154	Top-Finish-Milling	12.00	t	2026-12-18 10:02:16.87+00
391	m_64_1795076695494	item_dhurve_1795862671016	Section KK	8.00	t	2026-11-28 11:14:03.929+00
393	m_129_1795076715163	item_nef_4_1794912366297	Valve saet / Valve Guide + Side Welch Plug	19.00	t	2026-11-28 11:14:03.929+00
302	m1794806845149	it_mef_t3_rear_frount_milling	Rear & Frount-Milling	15.50	t	2026-11-29 06:33:55.261+00
303	m1794806845149	item_nef_4_1794912366297	Rear-Front Milling	25.00	t	2026-11-29 06:33:55.261+00
304	m1794806871203	it_mef_t3_rear_frount_milling	Side-Rough-Milling	10.00	t	2026-11-29 06:33:55.261+00
394	m_129_1795076715163	item_nef_4_1794912366297	Push Rod + LB	6.00	t	2026-11-28 11:14:03.929+00
403	m_106_1795076738876	item_dhurve_1795862671016	Side Drilling	22.00	t	2026-11-28 11:14:03.929+00
404	m_106_1795076738876	item_nef_4_1794912366297	Rear-Front Milling	14.00	t	2026-11-28 11:14:03.929+00
438	m1794807031457	item_nef_4_1794912366297	Injector	19.00	t	2026-11-29 06:15:44.778+00
524	m_102_1795076439589	item_dhurve_1795862671016	Top rough Milling	12.00	t	2026-11-29 10:21:23.998+00
525	m_13_1795076473854	item_dhurve_1795946894523	Top Finish Milling	12.00	t	2026-11-29 10:21:23.998+00
534	m_64_1795076695494	item_dhurve_1795947130622	Section KK	8.00	t	2026-12-12 09:54:11.398+00
527	m_45_1795076599362	item_dhurve_1795947022886	Side Finish Milling	12.00	t	2026-11-29 10:21:23.998+00
535	m_129_1795076715163	item_mef_t3_1795934249992	SWAP/vs/v4	18.00	t	2026-11-29 10:21:23.998+00
536	m_106_1795076738876	item_mef_t3_1795934249992	Rear-Front-Side-Finish-milling	18.00	t	2026-11-29 10:21:23.998+00
537	m_106_1795076738876	item_dhurve_1795947130622	Side Drilling	22.00	t	2026-11-29 10:21:23.998+00
561	m1794806899884	it_mef_t3_bottom_finish	Side-Finish-Milling	14.00	t	2026-12-05 10:17:46.815+00
538	m1794806331493	item_mef_t3_1795934249992	Bottom-Rough	8.00	t	2026-12-03 10:42:04.248+00
539	m1794806659468	item_mef_t3_1795934249992	Dowel	9.50	t	2026-12-03 10:42:04.248+00
546	m1794806845149	item_mef_t3_1795934249992	Rear & Frount-Milling	25.00	t	2026-12-03 10:42:04.248+00
547	m1794806871203	item_mef_t3_1795934249992	Side-Rough-Milling	10.00	t	2026-12-03 10:42:04.248+00
476	m1794806659468	it_mef_t3_side_finish_milling	Dowel + MB	16.00	t	2026-11-29 07:41:05.834+00
548	m1794806899884	item_mef_t3_1795934249992	Side-Finish-Milling	14.00	t	2026-12-03 10:46:46.626+00
549	m1794807031457	item_mef_t3_1795934249992	Injector	19.00	t	2026-12-03 10:49:25.519+00
550	m1794807111190	item_mef_t3_1795934249992	Top-Operation	8.00	t	2026-12-03 10:55:57.296+00
551	m1794807141176	item_mef_t3_1795934249992	Bottom-Finish	8.00	t	2026-12-03 10:57:19.931+00
542	m1794806766894	item_mef_t3_1795934249992	Injector	15.50	t	2026-12-03 11:06:10.415+00
555	m_30_1796297205700	it_mef_t3_rear_frount_milling	top Rough	13.50	t	2026-12-04 09:39:48.424+00
559	m1794806845149	it_mef_t3_bottom_finish	Rear & Frount-Milling	25.00	t	2026-12-19 01:16:03.249+00
475	m1794806331493	it_mef_t3_side_finish_milling	Bottom-Rough	8.00	t	2026-11-29 10:03:46.793+00
478	m1794806659468	it_mef_t3_side_finish_milling	Dowel	9.50	t	2026-11-29 10:03:46.793+00
480	m1794806766894	it_mef_t3_side_finish_milling	Injector	15.50	t	2026-11-29 10:03:46.793+00
485	m1794806845149	it_mef_t3_side_finish_milling	Rear & Frount-Milling	25.00	t	2026-11-29 10:03:46.793+00
486	m1794806871203	it_mef_t3_side_finish_milling	Side-Rough-Milling	10.00	t	2026-11-29 10:03:46.793+00
487	m1794806899884	it_mef_t3_side_finish_milling	Side-Finish-Milling	14.00	t	2026-11-29 10:03:46.793+00
488	m1794807031457	it_mef_t3_side_finish_milling	Injector	19.00	t	2026-11-29 10:03:46.793+00
511	m1794807058599	it_mef_t3_side_finish_milling	Top operation+ Side Drilling	11.00	t	2026-11-29 10:03:46.793+00
557	m1794806659468	it_mef_t3_bottom_finish	Dowel	9.50	t	2026-12-19 01:24:19.468+00
558	m1794806766894	it_mef_t3_bottom_finish	Injector	15.50	t	2026-12-19 01:25:05.655+00
522	m1794807111190	item_mef_t3_1795945629865	Top-Operation	8.00	t	2026-11-29 10:03:46.793+00
457	m1794807058599	item_nef_4_1794912366297	Top + Side Drilling	13.00	t	2026-12-18 01:24:40.837+00
327	m1794807141176	item_nef_4_1794912366297	Bottom-Finish-Milling	8.00	t	2026-12-18 01:25:41.543+00
563	m_129_1795076715163	it_mef_t3_bottom_finish	SWAP/vs/v4	19.00	t	2026-12-05 10:08:47.836+00
578	m1794807058599	it_mef_t3_bottom_finish	Top operation+ Side Drilling	11.00	t	2026-12-19 01:25:47.396+00
569	m_106_1795076738876	it_mef_t3_bottom_finish	Rear-Front-Side-Finish-milling	18.00	t	2026-12-19 01:34:34.118+00
556	m1794806331493	it_mef_t3_bottom_finish	Bottom-Rough	8.00	t	2026-12-18 18:14:32.978+00
497	m1794807058599	item_nef_4_1795933833706	Top + Side Drilling	13.00	t	2026-12-11 20:04:33.561+00
465	m1794807111190	item_nef_4_1795933833706	Top-Operation	8.00	t	2026-12-11 20:04:33.561+00
583	m_13_1795076473854	item_4_s_p_1796373092462	Top-Finish-Milling, Bottom-Rough-Milling, Injector, Valve Seat / Valve Guide	15.00	t	2026-12-10 10:47:10.824+00
526	m_97_1795076528245	item_dhurve_1795946894523	Side Rough Milling	10.00	t	2026-12-10 10:48:31.158+00
564	m_121_1795076644617	item_4_s_p_1796373092462	injector	38.00	t	2026-12-10 10:51:17.71+00
571	m_102_1795076439589	item_4_s_p_1796373092462	top rough milling	12.00	t	2026-12-06 09:54:16.019+00
509	m_129_1795076715163	item_nef_4_1795933833706	Valve saet / Valve Guide + Side Welch Plug	19.00	t	2026-12-11 09:59:54.911+00
586	m_31_1795076621316	item_mef_tier_iii_1794807910521	Side-Finish-Milling, Rear-Front-Side-Finish-milling	12.00	t	2026-12-06 09:54:16.019+00
554	m_102_1795076439589	item_4_s_p_1795078105154	top rough milling	12.00	t	2026-12-18 09:51:23.102+00
589	m_106_1795076738876	item_mef_tier_iii_1794807910521	Rear-Front-Side-Finish-milling	18.00	t	2026-12-06 09:54:16.019+00
567	m_128_1795076674244	item_4_s_p_1796373092462	Valve Seat / Valve Guide	19.00	t	2026-12-10 10:52:12.836+00
474	m1794807141176	item_nef_4_1795933833706	Bottom-Finish-Milling	8.00	t	2026-12-11 20:04:33.561+00
560	m1794806871203	it_mef_t3_bottom_finish	Side-Rough-Milling	10.00	t	2026-12-18 18:14:32.978+00
579	m1794807111190	it_mef_t3_bottom_finish	Top-Operation	8.00	t	2026-12-18 18:14:32.978+00
580	m1794807141176	it_mef_t3_bottom_finish	Bottom-Finish	8.00	t	2026-12-18 18:14:32.978+00
761	m_125_1796297508716	item_4_s_p_1796974772795	Bottom Rough	15.00	t	2026-12-12 09:47:58.873+00
693	m_125_1796297508716	item_4_s_p_1796377218125	Bottom Rough	15.00	t	2026-12-11 18:28:18.34+00
613	m1794807141176	item_nef_4_1795933833706	Dowel	8.00	t	2026-12-08 10:08:09.194+00
614	m_102_1795076439589	item_4_s_p_1796373092462	Bottom-Rough-Milling	20.00	t	2026-12-10 10:45:42.956+00
617	m_2_1795076496861	item_dhurve_1795946894523	Top rough Milling	10.00	t	2026-12-10 10:48:05.188+00
619	m_45_1795076599362	item_dhurve_1795946894523	Side Finish Milling	12.00	t	2026-12-10 10:49:17.001+00
697	m_26_1796297637573	item_4_s_p_1796377218125	Side Finish Milling	29.00	t	2026-12-11 18:28:18.34+00
621	m_31_1795076621316	item_nef_4_1795933833706	Side-Finish-Milling	12.00	t	2026-12-10 10:50:27.028+00
624	m_64_1795076695494	item_dhurve_1795946894523	Section KK	8.00	t	2026-12-10 10:52:35.531+00
626	m1794806659468	item_mef_tier_iii_1794807910521	Dowel	9.50	t	2026-12-10 10:52:46.973+00
630	m_106_1795076738876	item_nef_4_1795933833706	Rear-Front Milling	14.00	t	2026-12-10 10:55:53.519+00
749	m_102_1795076439589	item_4_s_p_1796377218125	Bottom-Rough-Milling	20.00	t	2026-12-12 02:40:54.39+00
602	m1794806899884	item_nef_4_1795933833706	Side-Finish-Milling	14.00	t	2026-12-10 11:02:18.923+00
639	m_30_1796297205700	item_nef_4_1795933833706	Top rough milling	13.50	t	2026-12-10 11:21:28.052+00
640	m_125_1796297508716	item_4_s_p_1796378732207	Bottom Rough	15.00	t	2026-12-10 11:25:14.625+00
641	m_1200_1796297541363	item_4_s_p_1796378732207	Bottom Dowel	12.00	t	2026-12-10 11:26:06.601+00
642	m_21_1796297591740	item_4_s_p_1796378732207	injector pad mill	17.00	t	2026-12-10 11:27:27.51+00
694	m_1200_1796297541363	item_4_s_p_1796377218125	Bottom Dowel	12.00	t	2026-12-16 01:33:36.966+00
645	m_80_1796297660322	item_5074_1796903563347	Griding	70.00	t	2026-12-10 11:54:28.709+00
647	m_2_1795076496861	item_dhurve_1795947130622	Top rough Milling	10.00	t	2026-12-11 02:24:37.36+00
651	m1794807288800	item_4_s_p_1796377218125	Top-Finish-Milling	20.00	t	2026-12-11 02:51:31.602+00
652	m1796901656916	item_dhurve_1795946894523	Top Drilling Operation	20.00	t	2026-12-11 07:31:50.813+00
656	m_125_1796297508716	item_4_s_p_1796975652769	Bottom Rough	15.00	t	2026-12-11 09:42:19.492+00
657	m1796901599884	item_4_s_p_1796975652769	Bottom Finish Milling	9.00	t	2026-12-11 09:43:03.521+00
658	m_1200_1796297541363	item_4_s_p_1796975652769	Bottom Dowel	12.00	t	2026-12-11 09:43:24.519+00
660	m_21_1796297591740	item_4_s_p_1796975652769	injector pad mill	17.00	t	2026-12-11 09:45:05.19+00
661	m1796901643074	item_4_s_p_1796975652769	Top Drilling Operation	45.00	t	2026-12-11 09:45:43.245+00
662	m1796901656916	item_dhurve_1796974265982	Top Drilling Operation	20.00	t	2026-12-11 09:46:24.407+00
704	m_31_1795076621316	item_nef_4_1796974883011	Side-Finish-Milling	12.00	t	2026-12-13 01:30:58.236+00
663	m_25_1796297623602	item_5074_1796903563347	Exhaust face finish milling	25.00	t	2026-12-11 09:47:06.678+00
643	m_26_1796297637573	item_4_s_p_1796373092462	Side Finish Milling	29.00	t	2026-12-11 09:48:14.742+00
668	m1796901740872	item_4_s_p_1796975652769	Side Drilling +Oil Hole +Push Rod	29.00	t	2026-12-11 09:48:29.45+00
669	m_80_1796297660322	item_40038_1796982595004	T/B grinding	60.00	t	2026-12-11 09:52:54.858+00
670	m_80_1796297660322	item_5074_1796982392700	Griding	70.00	t	2026-12-11 09:52:54.858+00
672	m_121_1795076644617	item_4_s_p_1795078105154	injector	38.00	t	2026-12-11 09:58:04.928+00
730	m1794806766894	item_nef_4_1796974883011	Injector	15.50	t	2026-12-15 10:07:29.257+00
731	m1794806845149	item_nef_4_1796974883011	Rear-Front Milling	15.50	t	2026-12-15 10:07:58.494+00
691	m1796901740872	item_4_s_p_1796377218125	Side Drilling +Oil Hole +Push Rod	29.00	t	2026-12-11 18:25:47.197+00
689	m1796901643074	item_4_s_p_1796377218125	Top Drilling Operation	40.00	t	2026-12-17 10:01:15.432+00
655	m_30_1796297205700	item_nef_4_1796974883011	Top rough milling	13.50	t	2026-12-12 18:30:28.92+00
732	m1794806871203	item_nef_4_1796974883011	Side-Rough-Milling	10.00	t	2026-12-15 10:08:18.637+00
605	m1794806331493	item_nef_4_1795933833706	Bottom-Rough	8.00	t	2026-12-11 20:04:33.561+00
598	m1794806659468	item_nef_4_1795933833706	Dowel	16.00	t	2026-12-11 20:04:33.561+00
599	m1794806766894	item_nef_4_1795933833706	Injector	15.50	t	2026-12-11 20:04:33.561+00
600	m1794806845149	item_nef_4_1795933833706	Rear-Front Milling	15.50	t	2026-12-11 20:04:33.561+00
601	m1794806871203	item_nef_4_1795933833706	Side-Rough-Milling	10.00	t	2026-12-11 20:04:33.561+00
755	m1796901673643	item_a_4_1796974493262	Dowel	11.00	t	2026-12-15 01:11:23.469+00
748	m1794806899884	item_nef_4_1796974883011	Side-Finish-Milling	14.00	t	2026-12-12 10:03:10.237+00
742	m1794807141176	item_nef_4_1796974883011	Dowel	8.00	t	2026-12-15 10:11:56.402+00
763	m_21_1796297591740	item_4_s_p_1796974772795	injector pad mill	17.00	t	2026-12-12 18:30:28.92+00
666	m1796901709838	item_nef_4_1796974053497	Vs +VG +Oil Gallery	16.00	t	2026-12-13 18:46:03.086+00
754	m_129_1795076715163	item_nef_4_1796974883011	Injector	7.00	t	2026-12-12 09:54:18.27+00
695	m_21_1796297591740	item_4_s_p_1796377218125	injector pad mill	17.00	t	2026-12-12 01:56:46.882+00
646	m_13_1795076473854	item_4_s_p_1796377218125	Top-Finish-Milling, Bottom-Rough-Milling, Injector, Valve Seat / Valve Guide	15.00	t	2026-12-12 02:41:28.152+00
751	m_97_1795076528245	item_dhurve_1795947130622	Side Rough Milling	10.00	t	2026-12-12 02:42:25.625+00
648	m_45_1795076599362	item_dhurve_1795947130622	Side Finish Milling	12.00	t	2026-12-12 02:42:57.321+00
765	m_26_1796297637573	item_4_s_p_1796974772795	Side Finish Milling	29.00	t	2026-12-12 18:30:28.92+00
733	m1794807058599	item_nef_4_1796974883011	Top + Side Drilling	13.00	t	2026-12-15 10:10:26.058+00
728	m1794806331493	item_nef_4_1796974883011	Bottom-Rough	8.00	t	2026-12-13 01:36:47.809+00
762	m_1200_1796297541363	item_4_s_p_1796974772795	Bottom Dowel	12.00	t	2026-12-12 09:48:47.913+00
696	m_25_1796297623602	item_5074_1796982392700	Exhaust face finish milling	25.00	t	2026-12-12 09:50:05.985+00
727	m_128_1795076674244	item_4_s_p_1796377218125	Valve Seat / Valve Guide	19.00	t	2026-12-13 10:05:36.417+00
756	m_106_1795076738876	item_vst_1797043665267	3rd Setup	150.00	t	2026-12-12 09:57:50.267+00
729	m1794806659468	item_nef_4_1796974883011	Dowel	16.00	t	2026-12-13 01:36:47.809+00
687	m1796901599884	item_4_s_p_1796377218125	Bottom Finish Milling	9.00	t	2026-12-13 10:00:57.853+00
654	m1796901569412	item_nef_4_1796974883011	Top Finish Milling	12.00	t	2026-12-12 18:18:25.446+00
734	m1794807111190	item_nef_4_1796974883011	Top-Operation	8.00	t	2026-12-15 10:11:03.433+00
699	m_121_1795076644617	item_4_s_p_1796377218125	injector	38.00	t	2026-12-17 09:56:10.415+00
772	m_106_1795076738876	item_nef_4_1796974883011	Rear-Front Milling	14.00	t	2026-12-12 09:57:50.267+00
788	m1794807141176	item_nef_4_1796974883011	Bottom-Finish-Milling	8.00	t	2026-12-12 10:06:08.234+00
875	m1796901740872	item_4_s_p_1796377323973	Side Drilling +Oil Hole +Push Rod	29.00	t	2026-12-13 18:46:03.086+00
758	m1796901599884	item_4_s_p_1796974772795	Bottom Finish Milling	9.00	t	2026-12-12 18:18:25.446+00
659	m1796901624498	item_nef_4_1796974883011	MB Operation	12.00	t	2026-12-12 18:18:25.446+00
780	m1796901643074	item_4_s_p_1796974772795	Top Drilling Operation	45.00	t	2026-12-12 18:18:25.446+00
799	m1796901740872	item_4_s_p_1796974772795	Side Drilling +Oil Hole +Push Rod	29.00	t	2026-12-12 18:18:25.446+00
801	m_25_1796297623602	item_itr_1797088884874	SF	30.00	t	2026-12-12 18:30:28.92+00
698	m_80_1796297660322	item_40038_1796982595004	Griding	70.00	t	2026-12-12 18:30:28.92+00
810	m_121_1795076644617	item_4_s_p_1796974772795	injector	38.00	t	2026-12-13 01:31:03.661+00
811	m1794806766894	item_nef_4_s_type_1797102977352	INJECTOR	15.50	t	2026-12-13 01:36:47.809+00
815	m1794806845149	item_nef_4_s_type_1797103110959	REAR FRONT SIDE FINISH MILLING	15.50	t	2026-12-13 01:36:47.809+00
816	m1794806871203	item_nef_4_s_type_1797103110959	SIDE ROUGH MILLING	10.00	t	2026-12-13 01:36:47.809+00
898	m_114_1796297676971	item_40038_1796982595004	T/B grinding	40.00	t	2026-12-14 01:36:27.611+00
858	m_31_1795076621316	item_nef_4_1796974053497	Side-Finish-Milling	12.00	t	2026-12-14 01:16:38.688+00
830	m_30_1796297205700	item_nef_4_1796974053497	Top rough milling	13.50	t	2026-12-14 01:32:59.85+00
854	m_102_1795076439589	item_4_s_p_1796377323973	Bottom-Rough-Milling	12.00	t	2026-12-14 10:14:19.029+00
808	m_13_1795076473854	item_nef_4_1796974053497	Top Finish Milling	13.00	t	2026-12-14 10:14:19.029+00
1003	m_1200_1796297541363	item_4_s_p_1796465022725	Push Rod	12.00	t	2026-12-15 07:57:18.546+00
933	m_121_1795076644617	item_4_s_p_1796377323973	injector	38.00	t	2026-12-14 10:14:19.029+00
942	m1796901569412	item_nef_4_1797196687729	Top Finish Milling	12.00	t	2026-12-14 10:07:19.538+00
838	m1796901569412	item_nef_4_1796974053497	Top Finish Milling	12.00	t	2026-12-14 01:41:45.862+00
851	m_80_1796297660322	item_itr_1797088884874	S.F	60.00	t	2026-12-13 09:56:45.148+00
934	m_128_1795076674244	item_4_s_p_1796377323973	Valve Seat / Valve Guide	19.00	t	2026-12-14 10:14:19.029+00
855	m1796901624498	item_nef_4_1796974053497	MB Operation	12.00	t	2026-12-14 01:41:45.862+00
921	m_128_1795076674244	item_4_s_p_1796377323973	S/D WP	10.00	t	2026-12-14 10:14:19.029+00
1005	m_30_1796297205700	item_t_3_1797321195832	TR	13.50	t	2026-12-19 01:09:22.602+00
861	m_106_1795076738876	item_vst_1797059578660	3rd Setup	150.00	t	2026-12-14 10:14:19.029+00
880	m1796901709838	item_nef_4_1796974053497	Vs+Vg+Oil Gallery+S.D	22.00	t	2026-12-14 01:41:45.862+00
965	m_114_1796297676971	item_40038_1796982595004	V\\S Cutting	60.00	t	2026-12-14 20:21:42.882+00
922	m_30_1796297205700	item_nef_4_1797196687729	Top rough milling	13.50	t	2026-12-14 09:53:25.4+00
862	m1794806331493	item_nef_4_1796974053497	Bottom-Rough	8.00	t	2026-12-14 10:14:08.566+00
977	m1796901569412	item_nef_4_1794912366297	Top Finish Milling	12.00	t	2026-12-15 01:11:23.469+00
978	m1796901569412	item_mef_t3_1797296638025	Top Finish Milling	12.00	t	2026-12-15 01:11:23.469+00
968	m_30_1796297205700	it_mef_t3_top_operation	top Rough	13.50	t	2026-12-15 00:58:58.607+00
653	m1796901673643	item_a_4_1795151636759	Dowel	11.00	t	2026-12-17 18:30:26.994+00
852	m_80_1796297660322	item_itr_1797103461282	S.F	60.00	t	2026-12-15 00:58:58.607+00
986	m1794806331493	item_nef_4_1797196687729	Bottom-Rough	8.00	t	2026-12-15 01:33:55.583+00
939	m1794806659468	item_nef_4_1797196687729	Dowel	9.50	t	2026-12-15 01:33:55.583+00
896	m1794807141176	item_nef_4_1796974053497	Dowel	8.00	t	2026-12-14 01:36:23.044+00
863	m1794806659468	item_nef_4_1796974053497	Dowel	16.00	t	2026-12-14 10:14:08.566+00
846	m_125_1796297508716	item_4_s_p_1796377323973	Bottom Rough	15.00	t	2026-12-14 09:54:31.522+00
847	m_1200_1796297541363	item_4_s_p_1796377323973	Bottom Dowel	12.00	t	2026-12-14 09:55:43.064+00
831	m_21_1796297591740	item_4_s_p_1796377323973	injector pad mill	17.00	t	2026-12-14 09:56:06.808+00
909	m1796901599884	item_4_s_p_1796377323973	Bottom Finish Milling	9.00	t	2026-12-15 01:11:23.469+00
974	m1796901624498	item_nef_4_1797196687729	MB Operation	12.00	t	2026-12-15 01:11:23.469+00
839	m1796901643074	item_4_s_p_1796377323973	Top Drilling Operation	45.00	t	2026-12-15 01:11:23.469+00
833	m_26_1796297637573	item_4_s_p_1796377323973	Side Finish Milling	29.00	t	2026-12-14 09:57:38.043+00
983	m1796901709838	item_nef_4_1797196687729	Vs+Vg+Oil Gallery+S.D	16.00	t	2026-12-15 01:11:23.469+00
988	m1794806766894	item_nef_4_1797196687729	Injector	15.50	t	2026-12-15 01:33:55.583+00
864	m1794806766894	item_nef_4_1796974053497	Injector	15.50	t	2026-12-14 10:14:08.566+00
865	m1794806845149	item_nef_4_1796974053497	Rear-Front Milling	15.50	t	2026-12-14 10:14:08.566+00
866	m1794806871203	item_nef_4_1796974053497	Side-Rough-Milling	10.00	t	2026-12-14 10:14:08.566+00
867	m1794807288800	item_4_s_p_1796377323973	Top-Finish-Milling	12.00	t	2026-12-14 10:14:08.566+00
945	m1794807058599	item_nef_4_1797196687729	Top + Side Drilling	7.00	t	2026-12-14 10:14:08.566+00
946	m1794807111190	item_nef_4_1797196687729	Top-Operation	8.00	t	2026-12-14 10:14:08.566+00
826	m1794807141176	item_nef_4_1796974053497	Bottom-Finish-Milling	8.00	t	2026-12-14 10:14:08.566+00
971	m_114_1796297676971	item_40038_1797279701670	V\\S Cutting	40.00	t	2026-12-15 00:58:58.607+00
972	m_114_1796297676971	item_5074_1796903563347	T/B grinding	30.00	t	2026-12-15 00:58:58.607+00
973	m1796901569412	it_mef_t3_top_operation	Top Finish Milling	12.00	t	2026-12-15 01:03:58.903+00
1007	m_1200_1796297541363	item_4_s_p_1795078105154	Bottom Dowel	12.00	t	2026-12-19 01:12:56.887+00
1000	m1794807141176	item_nef_4_1797196687729	Bottom-Finish-Milling	8.00	t	2026-12-15 01:34:12.035+00
989	m1794806845149	item_nef_4_1797196687729	Rear-Front Milling	25.00	t	2026-12-16 01:35:10.341+00
990	m1794806871203	item_nef_4_1797196687729	Side-Rough-Milling	10.00	t	2026-12-15 01:33:55.583+00
817	m1794807058599	item_nef_4_1796974053497	Top + Side Drilling	13.00	t	2026-12-15 01:33:55.583+00
818	m1794807111190	item_nef_4_1796974053497	Top-Operation	8.00	t	2026-12-15 01:33:55.583+00
932	m_31_1795076621316	item_nef_4_1797196687729	Side-Finish-Milling	12.00	t	2026-12-15 10:01:28.036+00
690	m1796901709838	item_nef_4_1796974883011	Vs +VG +Oil Gallery	16.00	t	2026-12-15 10:12:38.696+00
832	m_25_1796297623602	item_itr_1797103461282	SF	30.00	t	2026-12-16 01:33:46.813+00
1010	m_25_1796297623602	item_2932_1797321610259	Side finish	25.00	t	2026-12-17 10:34:01.127+00
1006	m_125_1796297508716	item_4_s_p_1795078105154	Bottom Rough	15.00	t	2026-12-18 18:12:46.745+00
1004	m_80_1796297660322	item_itr_1797103461282	Top/bottom grinding	60.00	t	2026-12-15 09:53:48.258+00
1014	m_128_1795076674244	item_4_s_p_1796465022725	Full Side Drilling Operation	11.00	t	2026-12-15 10:02:49.062+00
1015	m_106_1795076738876	item_mef_t3_1797325046895_1	Rear-Front-Side-Finish-milling	18.00	t	2026-12-15 10:03:59.003+00
1016	m1794806331493	item_mef_t3_1797325046895_1	Bottom-Rough	8.00	t	2026-12-15 10:05:18.56+00
1017	m1794806659468	item_mef_t3_1797325046895_1	Dowel	16.00	t	2026-12-15 10:06:43.571+00
1025	m1796901569412	item_mef_t3_1795945629865	Top Finish Milling	12.00	t	2026-12-15 10:12:32.299+00
1027	m1796901624498	item_mef_t3_1795945629865	MB opera	12.00	t	2026-12-15 10:12:32.299+00
1028	m1796901643074	item_4_s_p_1797309306778	Top Drilling Operation	45.00	t	2026-12-15 10:12:32.299+00
1031	m1796901709838	item_mef_t3_1797325046895_1	V\\S V\\G O|\\G	16.00	t	2026-12-15 19:19:41.609+00
1033	m_30_1796297205700	item_mef_t3_1797325046895_3	top Rough	13.50	t	2026-12-16 01:30:38.086+00
1094	m_30_1796297205700	item_t_3_1797501485879	TR	13.50	t	2026-12-17 10:34:01.127+00
1039	m_80_1796297660322	item_itr_1797384512925	60	60.00	t	2026-12-16 01:34:00.98+00
1040	m_114_1796297676971	item_itr_1797279532554	S.F	37.00	t	2026-12-16 01:34:10.324+00
1095	m_125_1796297508716	item_4_s_p_1797241846045	Bottom Rough	15.00	t	2026-12-17 10:34:01.127+00
1096	m_1200_1796297541363	item_4_s_p_1797241846045	Push Rod	18.00	t	2026-12-17 10:34:01.127+00
1032	m1794806331493	item_mef_t3_1797325046895_3	Bottom-Rough	8.00	t	2026-12-16 01:35:01.56+00
1034	m1794806659468	item_mef_t3_1797325046895_3	Dowel	9.50	t	2026-12-16 01:35:04.478+00
1043	m1794806766894	item_mef_t3_1797325046895_3	Injector	15.50	t	2026-12-16 01:35:07.133+00
1045	m1794806871203	item_mef_t3_1797325046895_3	Side-Rough-Milling	10.00	t	2026-12-16 01:35:13.531+00
1046	m1794807031457	item_mef_t3_1797325046895_3	Injector	19.00	t	2026-12-16 01:35:25.854+00
1097	m_21_1796297591740	item_4_s_p_1797241846045	injector pad mill	17.00	t	2026-12-17 10:34:01.127+00
1129	m1796901569412	it_mef_t3_bottom_finish	Top Finish Milling	17.00	t	2026-12-17 18:30:26.994+00
1049	m1794807141176	item_nef_4_1796901543730	Dowel	8.00	t	2026-12-16 01:35:42.983+00
1061	m_31_1795076621316	item_nef_4_1796901543730	Side-Finish-Milling	12.00	t	2026-12-16 01:38:07.561+00
1062	m_106_1795076738876	item_mef_t3_1797325046895_3	Rear-Front-Side-Finish-milling	18.00	t	2026-12-16 01:38:07.561+00
1055	m1796901569412	item_mef_t3_1797362379831	Top Finish Milling	12.00	t	2026-12-16 01:39:37.302+00
1060	m1796901624498	item_mef_t3_1797325046895_1	MB opera	12.00	t	2026-12-16 01:39:37.302+00
1066	m1796901709838	item_nef_4_1796901543730	Vs +VG +Oil Gallery	16.00	t	2026-12-16 01:39:37.302+00
1072	m_102_1795076439589	item_4_s_p_1796377218125	top rough milling	12.00	t	2026-12-17 09:54:56.789+00
1073	m_13_1795076473854	item_nef_4_1796901543730	Top Finish Milling	13.00	t	2026-12-17 09:55:02.67+00
1074	m_31_1795076621316	item_mef_t3_1797362379831	Side-Finish-Milling, Rear-Front-Side-Finish-milling	12.00	t	2026-12-17 09:55:46.215+00
1076	m_128_1795076674244	item_4_s_p_1796377218125	Side Drilling +Oil Hole +Push Rod	11.00	t	2026-12-17 09:56:50.099+00
1078	m_106_1795076738876	item_mef_t3_1797362379831	Rear-Front-Side-Finish-milling	18.00	t	2026-12-17 09:58:40.01+00
1079	m1796901569412	item_t_3_1797501485879	Top Finish Milling	17.00	t	2026-12-17 09:59:05.313+00
1080	m1794806331493	item_mef_t3_1797362379831	Bottom-Rough	8.00	t	2026-12-17 10:00:07.681+00
1081	m1796901624498	item_t_3_1797501485879	MB Operation	12.00	t	2026-12-17 10:00:58.863+00
1083	m1794806659468	item_mef_t3_1797362379831	Dowel	9.50	t	2026-12-17 10:01:15.43+00
1084	m1794806766894	item_mef_t3_1797362379831	Injector	15.50	t	2026-12-17 10:01:51.804+00
1085	m1794806845149	item_mef_t3_1797362379831	Rear & Frount-Milling	25.00	t	2026-12-17 10:02:10.15+00
1086	m1794806871203	item_mef_t3_1797362379831	Side-Rough-Milling	10.00	t	2026-12-17 10:02:35.272+00
1087	m1796901709838	item_nef_4_1795933833706	Vs +VG +Oil Gallery	16.00	t	2026-12-17 10:02:49.724+00
1047	m1794807058599	item_nef_4_1796901543730	Top + Side Drilling	13.00	t	2026-12-17 10:06:11.223+00
1048	m1794807111190	item_nef_4_1796901543730	Top-Operation	8.00	t	2026-12-17 10:06:14.431+00
1090	m1794807141176	item_nef_4_1796901543730	Bottom-Finish-Milling	8.00	t	2026-12-17 10:06:22.974+00
1026	m1796901599884	item_4_s_p_1795078105154	Bottom Finish Milling	9.00	t	2026-12-18 10:10:10.061+00
1114	m1796901624498	it_mef_t3_bottom_finish	MB opera	12.00	t	2026-12-17 18:30:26.994+00
1140	m_129_1795076715163	item_t_3_1797321195832	VS/VS+S.S+O.H+OIL GALLERY+SIDE W.P	20.00	t	2026-12-17 18:51:57.12+00
1106	m_30_1796297205700	it_mef_t3_bottom_finish	top Rough	13.50	t	2026-12-17 18:29:43.562+00
1158	m1794807058599	item_t_3_1797321195832	TOP+SIDE DRILLING	14.50	t	2026-12-18 01:24:40.837+00
1112	m_80_1796297660322	item_itr_1797384512925	T\\B Grinder	60.00	t	2026-12-17 18:29:43.562+00
1126	m_114_1796297676971	item_itr_1797279532554	V\\S Cutting	37.00	t	2026-12-17 18:29:43.563+00
1127	m_114_1796297676971	item_itr_1797088884874	V\\S Cutting	37.00	t	2026-12-17 18:29:43.563+00
1008	m_1200_1796297541363	item_4_s_p_1795078105154	Push Rod	18.00	t	2026-12-19 01:12:56.887+00
1117	m1796901709838	it_mef_t3_bottom_finish	V\\S V\\G O|\\G	16.00	t	2026-12-17 18:30:26.994+00
1118	m1796901709838	item_nef_4_1794912366297	Vs +VG +Oil Gallery	16.00	t	2026-12-17 18:30:26.994+00
1137	m_31_1795076621316	item_t_3_1797321195832	TR	12.00	t	2026-12-17 18:40:55.831+00
1139	m_128_1795076674244	item_4_s_p_1795078105154	Full Side Drilling Operation	26.00	t	2026-12-17 18:47:13.182+00
1142	m_106_1795076738876	item_t_3_1797321195832	REAR FRONT FINISH MILLING	18.00	t	2026-12-17 18:53:24.035+00
1160	m1794807141176	item_t_3_1797321195832	BOTTOM FINISH MILLING	8.00	t	2026-12-18 01:25:41.543+00
1146	m1794806659468	item_t_3_1797321195832	DOWEL	9.50	t	2026-12-17 18:58:31.787+00
1148	m1794806766894	item_t_3_1797321195832	INJECTOR	15.50	t	2026-12-17 19:01:29.903+00
1150	m1794806845149	item_t_3_1797321195832	REAR FRONT FINISH MILLING	25.00	t	2026-12-17 19:02:38.039+00
1151	m1794806871203	item_t_3_1797321195832	SIDE ROUGH MILLING	10.00	t	2026-12-17 19:04:04.729+00
1144	m1794806331493	item_t_3_1797321195832	BOTTOM ROUGH MILLING	8.00	t	2026-12-18 01:14:11.314+00
1077	m1796901569412	item_t_3_1797321195832	Top Finish Milling	12.00	t	2026-12-19 01:19:49.494+00
1157	m_31_1795076621316	item_t_3_1797321195832	SIDE FINISH MILLING	12.00	t	2026-12-18 01:23:19.997+00
1110	m_25_1796297623602	item_itr_1797524334259	SF	25.00	t	2026-12-18 10:04:07.971+00
1159	m1794807111190	item_t_3_1797321195832	TOP DRILLING	8.00	t	2026-12-18 01:24:59.306+00
1115	m1796901643074	item_4_s_p_1795078105154	Top Drilling Operation	45.00	t	2026-12-18 01:30:10.424+00
1009	m_21_1796297591740	item_4_s_p_1795078105154	injector pad mill	17.00	t	2026-12-18 18:12:46.745+00
1201	m1794807031457	it_mef_t3_bottom_finish	Injector	19.00	t	2026-12-18 10:02:16.87+00
1233	m_25_1796297623602	item_itr_1797603157650	SF	30.00	t	2026-12-18 18:12:46.745+00
1171	m_80_1796297660322	item_itr_1797524334259	S.F	65.00	t	2026-12-18 18:12:46.745+00
1128	m_114_1796297676971	item_itr_1797103461282	V\\S Cutting	37.00	t	2026-12-18 18:12:46.745+00
1184	m1796901740872	item_4_s_p_1795078105154	Oil Hole	12.00	t	2026-12-18 18:13:51.355+00
1267	m_13_1795076473854	item_4_s_p_1795078105154	Top-Finish-Milling, Bottom-Rough-Milling, Injector, Valve Seat / Valve Guide	12.00	t	2026-12-18 18:16:46.113+00
1182	m_128_1795076674244	item_4_s_p_1795078105154	Vs-VG+SD OPN.	26.00	t	2026-12-18 18:16:46.113+00
1011	m_26_1796297637573	item_4_s_p_1795078105154	Side Finish Milling	29.00	t	2026-12-19 01:14:40.517+00
1284	m_80_1796297660322	item_itr_1797603157650	S.F	60.00	t	2026-12-19 01:15:29.736+00
1286	m_114_1796297676971	item_itr_1797103461282	S.F	37.00	t	2026-12-19 01:17:06.655+00
1177	m_114_1796297676971	item_itr_1797384512925	S.F	37.00	t	2026-12-19 01:17:06.655+00
1179	m1796901624498	item_t_3_1797321195832	MB Operation	12.00	t	2026-12-19 01:21:02.911+00
1181	m1796901709838	item_t_3_1797321195832	VS/VS+S.S+O.H+OIL GALLERY+SIDE W.P	20.00	t	2026-12-19 01:24:08.596+00
1186	m_31_1795076621316	it_mef_t3_bottom_finish	Side-Finish-Milling, Rear-Front-Side-Finish-milling	12.00	t	2026-12-19 01:27:08.459+00
1188	m_129_1795076715163	it_mef_t3_bottom_finish	V\\S V\\G O|\\G	20.00	t	2026-12-19 01:34:23.02+00
\.


--
-- Data for Name: machines; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.machines (id, name, code, line, type, status, created_at, sort_order) FROM stdin;
m1794806331493	PRECITIC-99	99	Line 2	VMC / CNC	active	2026-11-16 05:19:13.891436+00	31
m1794806659468	AGNI-108	108	Line 2		active	2026-11-16 05:24:41.929191+00	32
m1794806766894	TOPPER TT-760-18	760-18	Line 2		active	2026-11-16 05:26:07.953452+00	37
m1794806845149	AMS-14	14	Line 2		active	2026-11-16 05:27:25.896044+00	38
m1794806871203	DUPLEX-98	98	Line 2		active	2026-11-16 05:27:51.925056+00	39
m1794806899884	BFW(H)-62	62	Line 2		active	2026-11-16 05:28:20.258205+00	40
m1794806992256	MAKINO SLIM -38	38	Line 2		active	2026-11-16 05:30:02.472155+00	42
m1794807031457	SUPERMAX-04	04	Line 2		active	2026-11-16 05:30:32.133125+00	43
m1794807058599	MAZAK-122	122	Line 2		active	2026-11-16 05:31:31.785849+00	44
m1794807111190	AGNI-109	109	Line 2		active	2026-11-16 05:31:51.583282+00	45
m1794807141176	BFW-61	61	Line 2		active	2026-11-16 05:32:47.06703+00	46
m1794807288800	CCCP-131	131	Line 2		active	2026-11-16 05:35:25.463147+00	43
m_102_1795076439589	WMW(V)-102	102	Line 1	Conventional	active	2026-11-19 08:20:40.393287+00	1
m_13_1795076473854	JIUH-YEH-13	13	Line 1	Conventional	active	2026-11-19 08:21:14.392053+00	2
m_97_1795076528245	DUPLEX-97	97	Line 1	CNC	active	2026-11-19 08:22:08.928335+00	4
m_45_1795076599362	WMW-45	45	Line 1	CNC	active	2026-11-19 08:23:19.987538+00	5
m_121_1795076644617	MAZAK-121	121	Line 1	CNC	active	2026-11-19 08:24:05.179534+00	7
m_128_1795076674244	MAKENO-128	128	Line 1	CNC	active	2026-11-19 08:24:34.799036+00	8
m_64_1795076695494	R-D-64	64	Line 1	CNC	active	2026-11-19 08:24:55.7537+00	9
m_129_1795076715163	MEKENO-129	129	Line 1	CNC	active	2026-11-19 08:25:15.766873+00	10
m_106_1795076738876	BFW-106	106	Line 1	CNC	active	2026-11-19 08:25:39.465632+00	11
m1795849712817	U. URADE	MC-24	Line 1	VMC / CNC	active	2026-11-28 07:08:41.803515+00	24
m_2_1795076496861	FEELER-2	2	Line 1	VMC / CNC	active	2026-11-19 08:21:37.47844+00	3
m_30_1796297205700	WMW-30	30	Line 3	Conventional	active	2026-12-03 11:26:45.763778+00	1
m_125_1796297508716	BFW-125	125	Line 3	Conventional	active	2026-12-03 11:31:49.070211+00	2
m_1200_1796297541363	FEELAR-1200	1200	Line 3	VMC	active	2026-12-03 11:32:21.582774+00	3
m_21_1796297591740	SANCO-21	21	Line 3	CNC	active	2026-12-03 11:33:12.010065+00	4
m_22_1796297609210	SANCO-22	22	Line 3	CNC	active	2026-12-03 11:33:29.615923+00	5
m_25_1796297623602	SANCO-25	25	Line 3	CNC	active	2026-12-03 11:33:43.967118+00	6
m_26_1796297637573	SANCO-26	26	Line 3	CNC	active	2026-12-03 11:33:57.657972+00	7
m_80_1796297660322	S.GRINDER	80	Line 3	Conventional	active	2026-12-03 11:34:20.387608+00	8
m_114_1796297676971	SERDI-114	114	Line 3	Conventional	active	2026-12-03 11:34:37.297528+00	9
m1796901569412	JIUH -YEH - 29	JIUH-YEH-29	line 4	CNC	active	2026-12-10 11:19:32.274534+00	34
m1796901599884	BFW-60	BFW-60	line 4	Conventional	active	2026-12-10 11:20:02.704551+00	35
m1796901624498	FEELER -1	FEELER 1	line 4	VMC	active	2026-12-10 11:20:27.090329+00	36
m1796901643074	AGNI -110	AGNI 110	line 4	VMC	active	2026-12-10 11:20:45.679691+00	37
m1796901656916	HMT-112	HMT-112	line 4	VMC	active	2026-12-10 11:20:59.527871+00	38
m1796901673643	SUPERMAX-1	SUPERMAX-1	line 4	VMC	active	2026-12-10 11:21:16.565154+00	39
m1796901693962	TOPPER-1100	TT1100	line 4	VMC	active	2026-12-10 11:21:36.866187+00	40
m1796901740872	BFW-107	BFW 107	line 4	HMC	active	2026-12-10 11:22:23.670462+00	42
m1796901709838	MAKINO - 130	MAKINO 130	line 4	HMC	active	2026-12-10 11:21:52.557332+00	41
m_31_1795076621316	WMW-31	31	Line 1	CNC	active	2026-11-19 08:23:41.957271+00	6
\.


--
-- Data for Name: operators; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.operators (id, name, is_active, created_at) FROM stdin;
12	S.Thakre	t	2026-11-16 05:41:14.631903+00
14	O.Sing	t	2026-11-16 05:41:36.804297+00
15	T.Thakre	t	2026-11-16 05:42:31.922062+00
16	N.Meshra	t	2026-11-16 05:50:24.604997+00
17	C.Shivankar	t	2026-11-16 05:52:05.765115+00
19	R.Dhakate	t	2026-11-16 06:28:55.201703+00
20	S.Baisare	t	2026-11-16 06:29:22.969134+00
21	D.Dongre	t	2026-11-16 06:29:36.127969+00
22	A.Shende	t	2026-11-16 06:29:49.754012+00
23	G.Rathod	t	2026-11-16 06:30:05.592776+00
28	H.Sawane	t	2026-11-19 05:42:43.720846+00
30	A.Bhandarker	t	2026-11-19 05:52:02.846106+00
34	H.Misal	t	2026-11-19 06:14:46.156016+00
35	S.Pachekar	t	2026-11-19 06:20:40.3002+00
37	P.Gajbhiya	t	2026-11-19 06:24:40.531226+00
39	A.Nurati	t	2026-11-19 06:27:31.405873+00
41	R.shekh	t	2026-11-19 06:51:47.644507+00
45	C.Bhivankar	t	2026-11-19 07:06:39.70473+00
46	S.Khangare	t	2026-11-19 07:09:43.364454+00
47	O.giri	t	2026-11-19 07:19:00.344516+00
133	N.ISHAWARKAR	t	2026-12-11 19:55:55.845299+00
56	V.Bayman & P.Gajbhiye	t	2026-11-19 10:06:39.422163+00
33	R.Umare	t	2026-11-19 06:11:23.211864+00
51	V.Baymore	t	2026-11-19 07:42:31.369929+00
53	S.Masram	t	2026-11-19 09:14:51.562555+00
62	A.Chpudhary	t	2026-11-20 06:23:32.185728+00
67	P.Dandekar	t	2026-11-28 06:46:13.946625+00
68	N. Chikhale	t	2026-11-28 07:02:08.699562+00
69	R.Urade	t	2026-11-28 07:09:50.265278+00
70	A. Sambharkar	t	2026-11-28 08:41:44.622677+00
71	M. Dauriya	t	2026-11-28 08:46:43.480275+00
72	A.Nourati	t	2026-11-28 10:43:34.514199+00
73	P Dongare	t	2026-11-28 10:47:29.279802+00
74	H Banothe	t	2026-11-28 10:52:42.413749+00
75	R. Dhakate	t	2026-11-28 10:58:21.159847+00
76	Y. Kale	t	2026-11-28 11:08:57.803468+00
77	R.Dewase	t	2026-11-28 11:28:58.767938+00
78	A.Uikey	t	2026-11-28 11:30:55.017172+00
79	S.Humane	t	2026-11-29 06:06:02.892916+00
80	M.Dasariya	t	2026-11-29 06:08:08.970225+00
81	P Uikey	t	2026-11-29 06:21:37.664266+00
82	R.Kargaokar	t	2026-11-29 06:23:24.461904+00
83	S.Undiryale	t	2026-11-29 06:27:43.97541+00
84	S.Prajapati	t	2026-11-29 07:31:10.870609+00
85	Y. Kambale	t	2026-11-29 07:32:48.147398+00
86	B.Zagekar	t	2026-11-29 07:34:18.063053+00
87	S.Bhagat	t	2026-11-29 07:36:27.287562+00
88	D.Agase	t	2026-11-29 07:40:28.411063+00
89	R.Andhare	t	2026-11-29 09:42:10.767148+00
90	S.Raut	t	2026-11-29 09:54:14.652709+00
91	R.Wagare	t	2026-11-29 10:03:27.285114+00
92	J.Khobragade	t	2026-11-29 10:07:44.399984+00
93	No Operater	t	2026-12-03 11:05:40.39747+00
94	A.shrirame	t	2026-12-04 08:30:41.854863+00
96	R.Chaure	t	2026-12-04 09:36:27.037027+00
97	C.Bhujade	t	2026-12-04 09:37:50.806949+00
99	S.barde	t	2026-12-04 09:41:25.818796+00
100	s.wasnik	t	2026-12-05 08:42:58.283536+00
101	s.thakare	t	2026-12-05 09:00:14.472778+00
102	v.ukey	t	2026-12-05 09:06:32.119745+00
103	A.Shreerame	t	2026-12-05 09:18:55.640278+00
104	p.uikey	t	2026-12-06 07:30:52.923148+00
105	p.ukey	t	2026-12-06 07:31:19.137982+00
106	A.shendre	t	2026-12-07 06:58:08.611591+00
107	N.meshram	t	2026-12-07 08:36:03.171224+00
108	N.Dange	t	2026-12-10 10:44:53.803063+00
109	S. Bitlaye	t	2026-12-10 10:59:07.835385+00
110	T. Rathod	t	2026-12-10 11:06:30.785286+00
111	P. Gajbhiye	t	2026-12-10 11:22:55.520047+00
112	S. Sahare	t	2026-12-10 11:26:52.88715+00
113	S. Sangole	t	2026-12-10 11:28:52.770093+00
114	p.patle	t	2026-12-11 02:55:11.331792+00
115	R. Neware	t	2026-12-11 07:25:54.174265+00
116	A. Darwai	t	2026-12-11 07:37:55.137197+00
117	R.Kaware	t	2026-12-11 07:43:05.996948+00
118	M.kurjekar	t	2026-12-11 14:18:24.63609+00
120	K.Nerkar	t	2026-12-11 14:21:36.922425+00
121	R.chavare	t	2026-12-11 14:23:04.041251+00
122	No.Opertar	t	2026-12-11 14:25:45.352042+00
123	A.Sontake	t	2026-12-11 14:28:14.307249+00
124	O.P.Singh	t	2026-12-11 14:30:55.783127+00
125	M.Kurjekar	t	2026-12-11 17:52:11.5804+00
127	S.Panchaghre	t	2026-12-11 18:04:26.657611+00
128	A.Bhandarkar	t	2026-12-11 18:12:55.528612+00
98	P.Bhadang	t	2026-12-04 09:38:31.566179+00
130	p.bhadang	t	2026-12-11 19:07:46.153289+00
131	S.Thikare	t	2026-12-11 19:14:57.909484+00
132	S.Lillhare	t	2026-12-11 19:22:04.476849+00
134	D.Giri	t	2026-12-12 02:37:01.994554+00
135	R.Rathod	t	2026-12-12 02:38:57.082015+00
136	A.Dupare	t	2026-12-12 02:54:08.112677+00
137	Sanam	t	2026-12-12 16:02:29.39221+00
138	P.Patle	t	2026-12-12 16:04:10.914943+00
139	M.Kurjrkar	t	2026-12-12 16:39:15.680487+00
140	S.Sangole	t	2026-12-12 18:25:27.606769+00
141	S . Sheikh	t	2026-12-13 09:52:52.5402+00
142	sanam	t	2026-12-13 15:35:55.402854+00
143	N.Chikhale / S.lilhare	t	2026-12-13 15:38:10.654772+00
146	V.KAGDE	t	2026-12-14 19:27:17.068009+00
144	R.Neware	t	2026-12-14 10:05:55.307047+00
145	Rohit	t	2026-12-14 10:08:15.413455+00
149	R.NAKHALE	t	2026-12-17 07:53:35.582182+00
150	M.Kunjewar	t	2026-12-17 10:18:46.630521+00
151	K Rarkatta	t	2026-12-17 16:15:09.058899+00
152	R.RATHOD	t	2026-12-17 19:25:31.175014+00
153	P.gujarkar	t	2026-12-18 02:41:25.16146+00
154	Nchikhle/p.patle	t	2026-12-18 13:59:42.172929+00
\.


--
-- Data for Name: production_lines; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.production_lines (id, name, description, daily_working_minutes, is_active, sort_order, created_at) FROM stdin;
line_2	Line 2		1305.00	t	2	2026-11-06 04:08:29.321097+00
line_3	Line 3		1305.00	t	4	2026-11-06 04:08:29.321097+00
line_1	Line 1		1305.00	t	1	2026-11-06 04:08:29.321097+00
line_4	line 4		1305.00	t	4	2026-11-06 09:19:51.788833+00
\.


--
-- Data for Name: qc_batch_inspections; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.qc_batch_inspections (id, batch_id, log_date, shift, line, item_key, item_id, item_code, item_name, batch_qty, inspected_qty, passed_qty, rework_qty, scrap_qty, status, inspector_name, remarks, inspected_at, updated_at) FROM stdin;
\.


--
-- Data for Name: qc_defect_attributions; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.qc_defect_attributions (id, inspection_id, batch_id, log_date, shift, line, item_key, item_name, shift_log_id, machine_id, machine_name, operation, operator_name, defect_type, defect_qty, defect_reason, is_cross_shift, created_at, updated_at, defect_group_id, group_order) FROM stdin;
\.


--
-- Data for Name: qc_defect_reasons; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.qc_defect_reasons (id, name, is_active, created_at) FROM stdin;
\.


--
-- Data for Name: qc_inspectors; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.qc_inspectors (id, name, is_active, created_at) FROM stdin;
\.


--
-- Data for Name: run_sheet_daily_dispatches; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.run_sheet_daily_dispatches (id, dispatch_date, item_key, item_name, dispatch_qty, remarks, updated_at) FROM stdin;
\.


--
-- Data for Name: run_sheet_opening_stock; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.run_sheet_opening_stock (id, month_key, item_key, item_name, opening_stock, updated_at) FROM stdin;
\.


--
-- Data for Name: shift_incharges; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.shift_incharges (id, name, is_active, created_at) FROM stdin;
2	P.Nilatkar	t	2026-12-03 10:30:30.532097+00
3	A.Gedam	t	2026-12-03 10:30:41.241431+00
4	M. Makode	t	2026-12-03 11:02:55.39642+00
5	S.Kawadkar	t	2026-12-03 11:26:00.122205+00
6	P.Gaikwad	t	2026-12-04 09:35:49.78164+00
7	D.Lilahare	t	2026-12-10 10:42:54.574534+00
8	P.Mulatkar	t	2026-12-10 11:06:56.716623+00
9	P.Bhomale	t	2026-12-11 10:33:35.756692+00
10	R.Barwar	t	2026-12-11 14:16:19.493025+00
11	R.s.	t	2026-12-13 15:24:31.104446+00
12	R.S.Thakur	t	2026-12-13 15:25:26.179333+00
13	D.PATIL	t	2026-12-17 03:30:11.572793+00
\.


--
-- Data for Name: shift_item_production; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.shift_item_production (id, log_date, shift, line, item_key, item_id, item_code, item_name, total_production, remarks, updated_at) FROM stdin;
826f9813-656c-4664-93d3-e3292c657dba	2026-11-28	Shift A (7AM-3:30PM)	Line 1	4-s.p	item_4_s_p_1795078105154	4-S.P	4-S.Pp	19		2026-11-28 11:14:05.574+00
50807e33-9119-4fa1-82d0-03e6c16f0126	2026-12-03	Shift A (7AM-3:30PM)	Line 2	mef-t3	item_mef_t3_1795934249992	MEF-T3	MEF TIER-III	11		2026-12-03 10:57:38.926+00
b15b7211-1e7d-410a-8b0a-0a060420848f	2026-12-05	Shift A (7AM-3:30PM)	Line 2	mef-t3	it_mef_t3_bottom_finish	MEF-T3	MEF TIER-III	42		2026-12-05 10:21:36.848+00
d62228de-01a5-4497-b2f6-f4555f1531ff	2026-12-12	Shift A (7AM-3:30PM)	Line 2	nef-4	item_nef_4_1796974883011	NEF-4	NEF-4-P-TYPE	26		2026-12-12 10:06:21.137+00
325187fb-7ced-4a95-a956-ee8243fccb47	2026-12-06	Shift A (7AM-3:30PM)	Line 2	mef-t3	item_mef_tier_iii_1794807910521	MEF-T3	MEF TIER-III	15		2026-12-06 10:03:28.342+00
a2dcfa6f-fef4-466f-b7e0-413ebec0d929	2026-12-07	Shift A (7AM-3:30PM)	Line 2	mef-t3	item_mef_tier_iii_1794807910521	MEF-T3	MEF TIER-III	30		2026-12-07 10:10:04.838+00
917c35ca-bfb2-45d5-b6ec-3e6388dcefb3	2026-12-08	Shift A (7AM-3:30PM)	Line 1	4-s.p	item_4_s_p_1796373092462	4-S.P	4-S.Pp	18		2026-12-08 10:02:02.64+00
d12141d2-c4dd-4201-9044-80927541e1ef	2026-12-08	Shift A (7AM-3:30PM)	Line 2	nef-4	item_nef_4_1795933833706	NEF-4	NEF-4-P-TYPE	23		2026-12-08 10:08:09.595+00
abd326cd-3ed9-40e3-b5f1-c1d7c2f69896	2026-12-10	Shift A (7AM-3:30PM)	Line 1	4-s.p	item_4_s_p_1796373092462	4-S.P	4-S.Pp	6		2026-12-10 10:58:49.225+00
9f2b900d-1283-4175-94bd-038238d1be69	2026-12-10	Shift A (7AM-3:30PM)	Line 2	nef-4	item_nef_4_1795933833706	NEF-4	NEF-4-P-TYPE	5		2026-12-10 11:12:42.155+00
dfeb0532-5d7c-4ec8-8aae-9a804214c0f7	2026-12-17	Shift B (3:30PM-12AM)	Line 2	nef-4	item_nef_4_1794912366297	NEF-4	NEF-4-P-TYPE	24		2026-12-17 19:11:08.35+00
733ffddb-40a9-4604-bec3-35d937e64572	2026-12-11	Shift A (7AM-3:30PM)	Line 1	4-s.p	item_4_s_p_1796377218125	4-S.P	4-S.Pp	12		2026-12-11 10:02:16.541+00
185fcb5b-fe30-4cbd-8640-8c6f38ddc0be	2026-12-11	Shift A (7AM-3:30PM)	Line 2	nef-4	item_nef_4_1795933833706	NEF-4	NEF-4-P-TYPE	27		2026-12-11 10:13:49.061+00
b1050a7d-de83-4a93-9c23-49f3491e497e	2026-12-06	Shift A (7AM-3:30PM)	Line 1	vst	\N	vst	vstr	1		2026-12-06 09:55:15.171+00
c05bff66-5b97-49a5-9c1c-f7a929b0a98a	2026-12-10	Shift A (7AM-3:30PM)	Line 1	vst	\N	vst	vstr	2		2026-12-10 10:58:49.225+00
85cc0ecf-e45b-4558-9dd1-258763eea18b	2026-12-14	Shift A (7AM-3:30PM)	Line 2	nef-4	item_nef_4_1796974053497	NEF-4	NEF-4-P-TYPE	6		2026-12-14 10:14:09.194+00
938578bc-2f47-4a82-95b9-3aeb237d9719	2026-12-14	Shift A (7AM-3:30PM)	Line 1	4-s.p	item_4_s_p_1796377323973	4-S.P	4-S.Pp	3		2026-12-14 10:14:19.561+00
40fb5513-80bc-4c7c-978a-613013526eda	2026-12-17	Shift C (12AM-7AM)	Line 2	nef-4	item_nef_4_1794912366297	NEF-4	NEF-4-P-TYPE	10		2026-12-18 01:28:04.619+00
df2906c8-5eaf-420a-9685-75f2cc0777ab	2026-12-17	Shift C (12AM-7AM)	Line 2	mef-t3	\N	MEF-T3	MEF TIER-III	15		2026-12-18 01:28:04.619+00
df65a86d-fd96-4ae5-8d63-15b0ffcfd860	2026-12-14	Shift C (12AM-7AM)	Line 2	nef-4	item_nef_4_1796974053497	NEF-4	NEF-4-P-TYPE	17		2026-12-15 01:34:46.213+00
1ec87ff6-feac-4668-8ef4-cfbd940fce6d	2026-12-10	Shift C (12AM-7AM)	Line 2	nef-4	item_nef_4_1795933833706	NEF-4	NEF-4-P-TYPE	24		2026-12-11 20:04:38.668+00
37443b69-5d47-4513-b5ef-dd3a43c4921d	2026-12-15	Shift A (7AM-3:30PM)	Line 2	nef-4	item_nef_4_1796974883011	NEF-4	NEF-4-P-TYPE	14		2026-12-15 10:12:13.157+00
51d221cc-492b-4ad5-bd38-2edff18b4c01	2026-12-15	Shift C (12AM-7AM)	Line 2	nef-4	item_nef_4_1797196687729	NEF-4	NEF-4-P-TYPE	22		2026-12-16 01:34:49.657+00
56499f79-f039-4566-8b05-5ccc099ae7b5	2026-12-12	Shift C (12AM-7AM)	Line 2	nef-4	item_nef_4_1796974883011	NEF-4	NEF-4-P-TYPE	3		2026-12-13 01:40:27.65+00
09273bed-5fa8-4645-84c9-4b100d5ea124	2026-12-11	Shift C (12AM-7AM)	Line 2	nef-4	item_nef_4_1796974883011	NEF-4	NEF-4-P-TYPE	20		2026-12-12 01:42:30.984+00
43da0b86-3174-41d3-a866-a9430ad04b7a	2026-12-12	Shift A (7AM-3:30PM)	Line 1	4-s.p	item_4_s_p_1796377218125	4-S.P	4-S.Pp	13		2026-12-12 09:59:02.894+00
0335caf1-2aa0-40bb-ac3a-2c49caf4ae06	2026-12-12	Shift C (12AM-7AM)	Line 2	nef_4 s type	item_nef_4_s_type_1797102977352	NEF_4 S TYPE	NEF  4  S  TYPE	14		2026-12-13 01:40:27.65+00
e8253d64-9a62-49ac-b2fb-4729cb836f9e	2026-12-13	Shift A (7AM-3:30PM)	Line 1	4-s.p	item_4_s_p_1796377323973	4-S.P	4-S.Pp	13		2026-12-13 10:06:50.428+00
d5d55129-a888-4802-bf25-5fc9150b4677	2026-12-13	Shift A (7AM-3:30PM)	Line 1	vst	item_vst_1797059578660	VST	VST	2		2026-12-13 10:06:50.428+00
6914d164-022c-4cf5-b401-2536baf2501a	2026-12-13	Shift A (7AM-3:30PM)	Line 2	nef-4	item_nef_4_1796974053497	NEF-4	NEF-4-P-TYPE	27		2026-12-13 10:17:40.089+00
456f4ba2-a5c3-4354-9398-3b5311f4bca9	2026-12-18	Shift A (7AM-3:30PM)	Line 2	mef-t3	it_mef_t3_bottom_finish	MEF-T3	MEF TIER-III	31		2026-12-18 10:02:55.983+00
c97e8e3f-add7-4b89-bead-6fc788b8edde	2026-12-17	Shift A (7AM-3:30PM)	Line 2	nef-4	item_nef_4_1796901543730	NEF-4	NEF-4-P-TYPE	4		2026-12-17 10:06:35.266+00
7b92d7ab-d77d-41a2-b536-7dccb03eca67	2026-12-18	Shift B (3:30PM-12AM)	Line 2	mef-t3	it_mef_t3_bottom_finish	MEF-T3	MEF TIER-III	31		2026-12-18 18:14:36.045+00
9f63247c-4f7d-410c-8b10-1d0760631b11	2026-12-18	Shift B (3:30PM-12AM)	Line 1	4-s.p	item_4_s_p_1795078105154	4-S.P	4-S.Pp	9		2026-12-18 18:16:46.449+00
8629d9bd-1a96-49f5-8413-70afd1e69613	2026-12-18	Shift C (12AM-7AM)	Line 2	mef-t3	it_mef_t3_bottom_finish	MEF-T3	MEF TIER-III	32		2026-12-19 01:26:13.483+00
\.


--
-- Data for Name: shift_line_incharges; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.shift_line_incharges (id, log_date, shift, line, incharge_name, updated_at) FROM stdin;
4109dea8-3eff-46af-a845-097cd72b1d6a	2026-12-01	Shift C (12AM-7AM)	Line 1	grg	2026-12-01 05:19:33.332+00
aaf2f711-dbbe-4fb3-8389-0261bbd840ae	2026-12-11	Shift B (3:30PM-12AM)	Line 1	P.Bhomale	2026-12-11 10:33:36.326+00
d88f9c44-4150-4d20-bc82-fc2a2294e46a	2026-12-01	Shift B (3:30PM-12AM)	line 4	P.Bhomale	2026-12-11 12:11:38.293+00
51331e69-fbca-4122-9abd-66e02559103d	2026-12-03	Shift A (7AM-3:30PM)	Line 2	P.Nilatkar	2026-12-03 10:42:04.866+00
27aea18a-c044-4e08-bb98-1b2171db2d3f	2026-12-03	Shift B (3:30PM-12AM)	Line 3	S.Kawadkar	2026-12-03 11:35:09.763+00
f9d6c866-cec7-422e-8662-c0ad1261126c	2026-12-13	Shift A (7AM-3:30PM)	Line 3	P.Gaikwad	2026-12-13 10:03:31.218+00
c3219a3f-5f2f-428c-aa99-bce1a08a8399	2026-12-04	Shift A (7AM-3:30PM)	Line 1	P.Nilatkar	2026-12-04 09:10:32.082+00
ebc03cd4-9e8c-4b11-8ce3-3cc62b1ffe04	2026-12-04	Shift A (7AM-3:30PM)	Line 3	P.Gaikwad	2026-12-04 09:35:50.332+00
fca5751d-1c1c-4b5c-88f4-070d64b50fe1	2026-12-04	Shift A (7AM-3:30PM)	line 4	P.Gaikwad	2026-12-04 10:02:06.399+00
7d68b935-fd6f-48a3-a779-56ccb0055b1a	2026-12-04	Shift A (7AM-3:30PM)	Line 2	A.Gedam	2026-12-04 10:13:19.643+00
754470dd-e777-46d8-8f2f-1a2659010783	2026-12-01	Shift B (3:30PM-12AM)	Line 3	S.Kawadkar	2026-12-11 17:50:30.576+00
7ddcac14-4bf8-44e3-841e-90022896f38d	2026-12-11	Shift B (3:30PM-12AM)	line 4	P.Bhomale	2026-12-11 18:25:47.899+00
03159a16-3ead-483c-8a77-5bf48bcd76ca	2026-12-11	Shift B (3:30PM-12AM)	Line 3	S.Kawadkar	2026-12-11 18:28:19.037+00
c2537d6b-48d2-4dd8-a77a-86b2f70e2a44	2026-12-01	Shift A (7AM-3:30PM)	Line 3	S.Kawadkar	2026-12-11 18:54:38.814+00
cd8b9336-16ae-40fe-8bcc-e2ef8d3d2f3a	2026-12-04	Shift B (3:30PM-12AM)	Line 1	A.Gedam	2026-12-04 11:24:02.851+00
d7e00f5a-bc19-4c3e-a6b0-e4d287f52f0a	2026-12-03	Shift B (3:30PM-12AM)	Line 2	M. Makode	2026-12-05 06:02:25.745+00
30a714aa-bc98-4dd0-ad1a-1ae8810fca43	2026-12-05	Shift A (7AM-3:30PM)	Line 2	P.Nilatkar	2026-12-05 08:36:34.429+00
26134816-ee9c-4d43-9ad1-2780ca7b9270	2026-12-05	Shift A (7AM-3:30PM)	Line 1	P.Nilatkar	2026-12-05 09:04:22.029+00
7e93d105-9943-40a4-a9da-1e9c0a01d484	2026-12-06	Shift A (7AM-3:30PM)	Line 2	A.Gedam	2026-12-06 07:29:00.722+00
30705e3e-edad-48f1-b49b-f85b0daa332d	2026-12-01	Shift C (12AM-7AM)	Line 3	S.Kawadkar	2026-12-11 18:58:11.918+00
244ea0a9-9307-4336-a353-040e6b80e45e	2026-12-06	Shift A (7AM-3:30PM)	Line 1	P.Nilatkar	2026-12-06 09:54:16.458+00
16c89f3f-28e7-407f-b1d2-3f0ad1e22255	2026-12-07	Shift A (7AM-3:30PM)	Line 1	P.Nilatkar	2026-12-07 06:53:43.442+00
ca57182f-bae2-4034-bd93-61d4247b6d9c	2026-12-07	Shift A (7AM-3:30PM)	Line 2	A.Gedam	2026-12-07 08:33:07.644+00
ca367d67-0182-4b1a-84ed-6f53b91e700f	2026-12-08	Shift A (7AM-3:30PM)	Line 1	P.Nilatkar	2026-12-08 06:57:30.512+00
16c6f15e-58b3-4253-be40-1cbf9201162a	2026-12-08	Shift A (7AM-3:30PM)	Line 2	A.Gedam	2026-12-08 10:08:09.78+00
b500ffa4-c56b-4655-ab6f-47922608b579	2026-12-11	Shift C (12AM-7AM)	Line 3	S.Kawadkar	2026-12-11 18:58:44.42+00
a431310c-9cf7-49a7-a384-b6cfd4231076	2026-12-11	Shift C (12AM-7AM)	line 4	S.Kawadkar	2026-12-11 19:10:16.813+00
99f9ba49-a5b1-48d9-b51f-e540f09f91dc	2026-12-14	Shift A (7AM-3:30PM)	Line 3	P.Gaikwad	2026-12-14 09:51:57.183+00
746bae3f-7eaa-4a20-af33-5e2593251fe8	2026-12-10	Shift A (7AM-3:30PM)	line 4	P.Mulatkar	2026-12-10 11:06:57.198+00
8f9451f6-b465-48bc-aa25-56d18fe1c34d	2026-12-10	Shift B (3:30PM-12AM)	Line 1	M. Makode	2026-12-10 11:10:51.575+00
a120f8da-f818-4445-872c-84435d792a9e	2026-12-10	Shift A (7AM-3:30PM)	Line 1	M. Makode	2026-12-10 11:11:12.839+00
e6fd3530-26b2-448a-8b6e-36f353eae22b	2026-12-10	Shift A (7AM-3:30PM)	Line 2	M. Makode	2026-12-10 11:11:41.582+00
8452940c-8f4e-41f5-80e4-0fc59caf5551	2026-12-10	Shift C (12AM-7AM)	Line 2	A.Gedam	2026-12-11 20:04:34.016+00
7684d671-1629-42d3-a657-5bf58f0dbbd6	2026-12-10	Shift B (3:30PM-12AM)	Line 3	P.Gaikwad	2026-12-10 11:33:38.864+00
02a23ae2-cfda-46de-bee8-36214b34b64a	2026-12-11	Shift C (12AM-7AM)	Line 2	A.Gedam	2026-12-12 01:31:49.68+00
a67da648-71ee-4b27-a6c7-b9f1a494c99a	2026-12-11	Shift C (12AM-7AM)	Line 1	P.Nilatkar	2026-12-12 01:39:11.018+00
90cfc986-af08-4e8b-86d8-39234bde44f3	2026-12-10	Shift C (12AM-7AM)	Line 1	P.Nilatkar	2026-12-10 19:10:10.215+00
20ece5d0-76e9-4513-a2e7-1cd0272bb3b8	2026-12-11	Shift A (7AM-3:30PM)	Line 1	D.Lilahare	2026-12-11 02:20:19.862+00
e4b5977d-22c0-4f66-ae6a-792576405cf8	2026-12-11	Shift A (7AM-3:30PM)	line 4	P.Mulatkar	2026-12-11 02:54:18.848+00
95b18d9e-b62c-4bda-8569-9eac0dfdc05b	2026-12-12	Shift A (7AM-3:30PM)	Line 2	M. Makode	2026-12-12 02:32:54.192+00
3ddc2d00-9f6f-45c6-859f-59f3b1d59467	2026-12-10	Shift A (7AM-3:30PM)	Line 3	P.Gaikwad	2026-12-11 07:42:58.95+00
1e21cc0c-81bb-44e4-93bc-bf133856ccd6	2026-12-14	Shift A (7AM-3:30PM)	line 4	P.Bhomale	2026-12-14 10:07:20.277+00
7bec360a-4e1e-481a-958b-ebfa5b298eee	2026-12-11	Shift A (7AM-3:30PM)	Line 2	M. Makode	2026-12-12 02:38:16.725+00
43f3890a-12d5-4b30-99a7-bb2e0575f5f0	2026-12-13	Shift B (3:30PM-12AM)	line 4	P.Bhomale	2026-12-13 18:46:03.615+00
ea5e21eb-94a8-471e-9432-2ad4007be78a	2026-12-12	Shift A (7AM-3:30PM)	Line 1	D.Lilahare	2026-12-12 02:40:04.707+00
14f62b30-5941-4c89-b63c-84819186ab9a	2026-12-12	Shift A (7AM-3:30PM)	line 4	P.Mulatkar	2026-12-12 02:49:35.896+00
158a3422-493d-4b20-909e-f816b9690074	2026-12-12	Shift A (7AM-3:30PM)	Line 3	P.Gaikwad	2026-12-12 09:46:02.353+00
b366c902-425d-4e33-a93e-b76e61562da6	2026-12-11	Shift A (7AM-3:30PM)	Line 3	P.Gaikwad	2026-12-12 09:55:33.513+00
0a591fec-c952-4e6e-8f66-552fbf855188	2026-12-12	Shift B (3:30PM-12AM)	Line 2	R.Barwar	2026-12-12 15:37:24.198+00
24b02304-b74f-4ba8-b375-72bada941e8b	2026-12-12	Shift B (3:30PM-12AM)	Line 1	P.Mulatkar	2026-12-12 16:16:04.342+00
a36bf0d6-61e2-4e58-97d3-c17c9b994e7e	2026-12-12	Shift B (3:30PM-12AM)	line 4	P.Bhomale	2026-12-12 18:18:25.863+00
fe92f96c-18c7-471f-889b-d84c01e5c49e	2026-12-12	Shift B (3:30PM-12AM)	Line 3	S.Kawadkar	2026-12-12 18:30:29.486+00
035756c3-42c1-461b-aaad-4f0d208ba23b	2026-12-12	Shift C (12AM-7AM)	Line 1	P.Nilatkar	2026-12-12 19:09:01.144+00
4ba0ecb2-5087-4dc8-b284-5983deae3960	2026-12-12	Shift C (12AM-7AM)	Line 2	A.Gedam	2026-12-13 01:36:48.405+00
aa96d34b-85df-4655-a855-4e7a28bd5f74	2026-12-12	Shift C (12AM-7AM)	Line 3	S.Kawadkar	2026-12-13 01:55:32.219+00
205079f2-6227-4b95-bead-2f66a839fe9c	2026-12-12	Shift C (12AM-7AM)	line 4	S.Kawadkar	2026-12-13 02:02:19.799+00
73988d57-5d09-4809-aa1e-878e479b9357	2026-12-13	Shift A (7AM-3:30PM)	Line 2	M. Makode	2026-12-13 02:59:28.715+00
831ba1a0-2181-4495-a671-5e613cb87cbf	2026-12-13	Shift A (7AM-3:30PM)	line 4	P.Mulatkar	2026-12-13 03:13:48.905+00
6179c81e-3723-4671-bbf0-cafd0509f8cb	2026-12-13	Shift C (12AM-7AM)	Line 3	S.Kawadkar	2026-12-13 19:10:59.105+00
0fc417bc-881b-4c31-9fa7-8faa1ee5bc32	2026-12-13	Shift A (7AM-3:30PM)	Line 1	S.Kawadkar	2026-12-13 19:18:58.729+00
3922fe33-c691-4eb7-83e0-c3fb96007819	2026-12-01	Shift C (12AM-7AM)	line 4	S.Kawadkar	2026-12-13 21:13:45.579+00
cc45a1d5-437a-48d2-9957-1426f452aa74	2026-12-14	Shift A (7AM-3:30PM)	Line 2	M. Makode	2026-12-14 10:14:09.55+00
1214e99e-0f03-4c1c-9711-abda00a0f299	2026-12-15	Shift A (7AM-3:30PM)	Line 2	M. Makode	2026-12-15 04:26:36.274+00
ed4fda33-698b-4880-8853-4c174ce68259	2026-12-13	Shift C (12AM-7AM)	line 4	S.Kawadkar	2026-12-14 01:41:46.33+00
51912408-78d8-4ac3-a1c1-3e9d5aa7be7c	2026-12-14	Shift C (12AM-7AM)	Line 3	S.Kawadkar	2026-12-15 00:58:59.049+00
a24c4440-eadb-44c1-a2cf-0eacd21a1764	2026-12-14	Shift C (12AM-7AM)	line 4	S.Kawadkar	2026-12-15 01:11:23.914+00
3d556412-7f62-4d82-9c20-9b7fa7fe36da	2026-12-14	Shift A (7AM-3:30PM)	Line 1	S.Kawadkar	2026-12-14 23:11:01.696+00
38ec7f49-ed9b-41d5-a054-0e554313cc05	2026-12-14	Shift C (12AM-7AM)	Line 1	P.Nilatkar	2026-12-15 01:25:15.435+00
3eecfc0f-32e0-49e7-a3d2-78232bf80596	2026-12-14	Shift C (12AM-7AM)	Line 2	A.Gedam	2026-12-15 01:33:56.099+00
b0690365-ea7a-4b29-adb8-aa97667dd0a0	2026-12-15	Shift A (7AM-3:30PM)	Line 3	P.Gaikwad	2026-12-15 09:47:55.023+00
daa42c97-cf93-4ccb-80c3-fef4cb85a920	2026-12-15	Shift A (7AM-3:30PM)	line 4	P.Bhomale	2026-12-15 10:12:32.846+00
c556696a-435c-41ec-8d28-0d92435e1cc0	2026-12-15	Shift A (7AM-3:30PM)	Line 1	S.Kawadkar	2026-12-15 19:09:44.975+00
c106f207-97b6-4a27-ba4f-df6f9374d9be	2026-12-15	Shift C (12AM-7AM)	Line 3	S.Kawadkar	2026-12-15 19:10:00.428+00
90cd05a9-fe95-4a49-901f-bba76d37a1e9	2026-12-15	Shift C (12AM-7AM)	Line 1	P.Nilatkar	2026-12-16 01:38:08.043+00
c9f1a910-a6d1-46b5-a6fd-b50f4220b2bb	2026-12-16	Shift C (12AM-7AM)	Line 2	A.Gedam	2026-12-16 01:27:46.648+00
e3501e90-751e-4b8a-befc-7a0730172e19	2026-12-15	Shift C (12AM-7AM)	Line 2	A.Gedam	2026-12-16 01:34:49.758+00
4ae649e1-c5a3-4e56-ab6c-83af961c1df9	2026-12-15	Shift C (12AM-7AM)	line 4	S.Kawadkar	2026-12-16 01:39:37.775+00
37550e99-73ab-4f59-b999-1e93b6e6d1c1	2026-12-17	Shift A (7AM-3:30PM)	Line 1	P.Nilatkar	2026-12-17 03:26:19.998+00
6c35d6cc-4882-4a6f-95ae-f10fbc76a1ed	2026-12-17	Shift A (7AM-3:30PM)	Line 2	D.PATIL	2026-12-17 03:30:12.355+00
36ce8cad-6a4d-43c0-9058-37a2f18f9564	2026-12-17	Shift A (7AM-3:30PM)	line 4	P.Mulatkar	2026-12-17 08:43:05.515+00
b6086a3d-18c3-43a6-ac8a-b9c9397d9c1f	2026-12-17	Shift A (7AM-3:30PM)	Line 3	R.S.Thakur	2026-12-17 10:34:01.622+00
a8471edb-185b-430e-a29c-f62da77edad6	2026-12-17	Shift B (3:30PM-12AM)	Line 1	M. Makode	2026-12-17 18:09:15.021+00
ea6860e7-7d44-40a6-9252-be282e358734	2026-12-17	Shift B (3:30PM-12AM)	Line 3	S.Kawadkar	2026-12-17 18:29:44.084+00
ff3b6dee-1438-4b89-885b-be0ab774f093	2026-12-17	Shift B (3:30PM-12AM)	line 4	S.Kawadkar	2026-12-17 18:30:27.524+00
1695470e-2a87-4735-ae1b-0d102bdb9850	2026-12-17	Shift B (3:30PM-12AM)	Line 2	M. Makode	2026-12-17 18:54:21.002+00
58439889-aae6-4df5-9b5b-e0bb26e2a737	2026-12-17	Shift C (12AM-7AM)	Line 1	D.Lilahare	2026-12-17 19:11:51.628+00
a9e9f012-c5d7-4e87-983a-23fed7d9667e	2026-12-17	Shift C (12AM-7AM)	Line 2	M. Makode	2026-12-17 19:16:25.92+00
55f4c8e6-2e34-4339-81ee-5875ad1c3fff	2026-12-17	Shift C (12AM-7AM)	Line 3	P.Gaikwad	2026-12-18 01:20:11.191+00
40416754-2c64-4831-bdc0-f8ac1ac76f63	2026-12-17	Shift C (12AM-7AM)	line 4	P.Gaikwad	2026-12-18 01:27:22.72+00
d799097c-c450-4d11-b3a5-44cf121cc59f	2026-12-18	Shift A (7AM-3:30PM)	line 4	P.Mulatkar	2026-12-18 05:21:01.978+00
928e6aa1-f321-4e9e-94b7-195fdbbb8d4e	2026-12-18	Shift A (7AM-3:30PM)	Line 1	P.Nilatkar	2026-12-18 09:51:23.569+00
f8436c0b-cbec-4a18-a347-fbe834e8132a	2026-12-18	Shift A (7AM-3:30PM)	Line 2	P.Nilatkar	2026-12-18 10:02:17.478+00
9a469709-7e4a-4595-8419-6f8fc1604b67	2026-12-18	Shift A (7AM-3:30PM)	Line 3	R.S.Thakur	2026-12-18 10:04:08.498+00
1e020edb-531c-4e9f-bc1f-8b4de74bcd43	2026-12-18	Shift B (3:30PM-12AM)	Line 3	S.Kawadkar	2026-12-18 18:13:06.048+00
fe183f08-2aff-47e2-b569-41a69a838787	2026-12-18	Shift B (3:30PM-12AM)	line 4	P.Bhomale	2026-12-18 18:13:51.766+00
149797dc-9f4a-4475-9b6d-95e8f8a88a55	2026-12-18	Shift B (3:30PM-12AM)	Line 2	A.Gedam	2026-12-18 18:14:33.401+00
81218e12-ee7d-47c5-99f1-d7921cd7faea	2026-12-18	Shift B (3:30PM-12AM)	Line 1	P.Nilatkar	2026-12-18 18:16:46.577+00
76937f89-7462-4216-995b-c44a2b808e60	2026-12-18	Shift C (12AM-7AM)	Line 1	D.Lilahare	2026-12-18 20:50:27.79+00
d42e11b7-f94a-435a-b4b4-c4fccd59433e	2026-12-18	Shift C (12AM-7AM)	Line 2	M. Makode	2026-12-18 20:56:56.993+00
dddb1305-4752-4da2-aa88-a647c81709c2	2026-12-18	Shift C (12AM-7AM)	Line 3	P.Gaikwad	2026-12-19 01:07:44.8+00
7034f52e-ff04-47d0-b11b-fb4158e258fd	2026-12-18	Shift C (12AM-7AM)	line 4	P.Gaikwad	2026-12-19 01:18:08.677+00
91b74149-d27c-40ad-b1e8-e5990c0b6af7	2026-12-19	Shift A (7AM-3:30PM)	Line 1	P.Nilatkar	2026-12-19 03:03:02.274+00
00ddb603-0d75-4b4d-8eb1-487a46d1e6e4	2026-12-19	Shift A (7AM-3:30PM)	Line 2	D.PATIL	2026-12-19 03:07:26.056+00
71a2472c-c2dc-4df7-a044-278eeeafd197	2026-12-19	Shift A (7AM-3:30PM)	line 4	P.Mulatkar	2026-12-19 03:08:33.169+00
\.


--
-- Data for Name: shift_logs; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.shift_logs (id, log_date, shift, line, sr_no, machine_id, machine_name, operator_name, item_id, item_name, operation, std_output, actual_output, rework, bd_no_disc, bd_change, bd_power, bd_operator, remarks, updated_at, cycle_time, total_working_minutes, bd_machine, bd_fix_prog, run_no, is_temp_machine, bd_misc, overtime_minutes, is_merged_dt, is_manual_std, bd_tool_fixing, bd_tool_fixing_pct, bd_rework, bd_rework_pct) FROM stdin;
2026-11-12_Shift B (3:30PM-12AM)_Line 1_m_129_1795076715163	2026-11-12	Shift B (3:30PM-12AM)	Line 1	10	m_129_1795076715163	MEKENO-129	A.Chpudhary	it_mef_t3_injector	MEF TIER-III	SWAP/vs/v4	25	19	0	123.00	0.00	0.00	0.00		2026-11-20 06:25:00.084+00	18.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift B (3:30PM-12AM)_Line 2_m1794806331493	2026-11-16	Shift B (3:30PM-12AM)	Line 2	1	m1794806331493	PRECITIC-99		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-19 09:27:32.093+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift B (3:30PM-12AM)_Line 1_m_102_1795076439589	2026-11-12	Shift B (3:30PM-12AM)	Line 1	1	m_102_1795076439589	WMW(V)-102		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-20 06:25:00.084+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift B (3:30PM-12AM)_Line 1_m_13_1795076473854	2026-11-12	Shift B (3:30PM-12AM)	Line 1	2	m_13_1795076473854	JIUH-YEH-13		\N			0	0	0	0.00	0.00	0.00	0.00		2026-11-20 06:25:00.084+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift B (3:30PM-12AM)_Line 1_m_2_1795076496861	2026-11-12	Shift B (3:30PM-12AM)	Line 1	3	m_2_1795076496861	FEELER-2		\N			0	0	0	0.00	0.00	0.00	0.00		2026-11-20 06:25:00.084+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift B (3:30PM-12AM)_Line 1_m_97_1795076528245	2026-11-12	Shift B (3:30PM-12AM)	Line 1	4	m_97_1795076528245	DUPLEX-97		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-20 06:25:00.084+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift B (3:30PM-12AM)_Line 1_m_45_1795076599362	2026-11-12	Shift B (3:30PM-12AM)	Line 1	5	m_45_1795076599362	WMW-45		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-20 06:25:00.084+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift B (3:30PM-12AM)_Line 1_m_121_1795076644617	2026-11-12	Shift B (3:30PM-12AM)	Line 1	7	m_121_1795076644617	MAZAK-121		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-20 06:25:00.084+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift B (3:30PM-12AM)_Line 1_m_128_1795076674244	2026-11-12	Shift B (3:30PM-12AM)	Line 1	8	m_128_1795076674244	MAKENO-128		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-20 06:25:00.084+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift B (3:30PM-12AM)_Line 1_m_106_1795076738876	2026-11-12	Shift B (3:30PM-12AM)	Line 1	11	m_106_1795076738876	BFW-106		\N			0	0	0	0.00	0.00	0.00	0.00		2026-11-20 06:25:00.084+00	0.00	465.00	0.00	465.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift B (3:30PM-12AM)_Line 1_m_13_1795076473854	2026-11-26	Shift B (3:30PM-12AM)	Line 1	2	m_13_1795076473854	JIUH-YEH-13		\N			0	0	0	0.00	0.00	0.00	315.00		2026-11-28 08:29:43.312+00	0.00	465.00	150.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift B (3:30PM-12AM)_Line 1_m_2_1795076496861	2026-11-26	Shift B (3:30PM-12AM)	Line 1	3	m_2_1795076496861	FEELER-2		\N			0	0	0	0.00	0.00	0.00	0.00		2026-11-28 08:29:43.312+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-17_Shift A (7AM-3:30PM)_Line 2_m1794806766894	2026-11-17	Shift A (7AM-3:30PM)	Line 2	3	m1794806766894	TOPPER TT-760-18	Nisha & Kushi	item_nef_4_1794912366297	NEF-4-P-TYPE	Dowel	30	24	0	0.00	0.00	0.00	0.00		2026-11-19 09:46:10.344+00	15.50	465.00	93.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-17_Shift A (7AM-3:30PM)_Line 2_m1794806845149	2026-11-17	Shift A (7AM-3:30PM)	Line 2	4	m1794806845149	AMS-14	Chabbu	item_nef_4_1794912366297	NEF-4-P-TYPE	Rear-Front Milling	30	21	0	0.00	20.00	0.00	0.00		2026-11-19 09:46:10.344+00	15.50	465.00	80.00	20.00	1	f	19.50	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift B (3:30PM-12AM)_Line 2_m1794806659468	2026-11-16	Shift B (3:30PM-12AM)	Line 2	2	m1794806659468	AGNI-108	V.Baymore	item_nef_4_1794912366297	NEF-4-P-TYPE	Dowel	29	23	0	0.00	10.00	0.00	7.00		2026-11-19 09:27:32.093+00	16.00	465.00	70.00	10.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift B (3:30PM-12AM)_Line 2_m1794806871203	2026-11-16	Shift B (3:30PM-12AM)	Line 2	5	m1794806871203	DUPLEX-98	Rohit	it_mef_t3_rear_frount_milling	MEF TIER-III	Side-Rough-Milling	5	5	0	0.00	0.00	0.00	0.00		2026-11-19 09:27:32.093+00	10.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift B (3:30PM-12AM)_Line 2_m1794806899884	2026-11-16	Shift B (3:30PM-12AM)	Line 2	6	m1794806899884	BFW(H)-62	Mauer	it_mef_t3_rear_frount_milling	MEF TIER-III	Side-Finish-Milling	5	5	0	0.00	0.00	0.00	0.00		2026-11-19 09:27:32.093+00	14.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift B (3:30PM-12AM)_Line 1_m_97_1795076528245	2026-11-26	Shift B (3:30PM-12AM)	Line 1	4	m_97_1795076528245	DUPLEX-97		\N			0	0	0	465.00	0.00	0.00	0.00		2026-11-28 08:29:43.312+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift C (12AM-7AM)_Line 1_m_129_1795076715163	2026-11-12	Shift C (12AM-7AM)	Line 1	10	m_129_1795076715163	MEKENO-129	Pratik	it_mef_t3_injector	MEF TIER-III	SWAP/vs/v4	20	17	0	19.00	0.00	0.00	0.00		2026-11-20 06:28:54.942+00	18.00	375.00	50.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift B (3:30PM-12AM)_Line 1_m_45_1795076599362	2026-11-26	Shift B (3:30PM-12AM)	Line 1	5	m_45_1795076599362	WMW-45		\N			0	0	0	465.00	0.00	0.00	0.00		2026-11-28 08:29:43.312+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift A (7AM-3:30PM)_Line 2_m1794806331493	2026-11-12	Shift A (7AM-3:30PM)	Line 2	1	m1794806331493	PRECITIC-99		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-19 06:02:04.6+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift A (7AM-3:30PM)_Line 2_m1794806659468	2026-11-12	Shift A (7AM-3:30PM)	Line 2	2	m1794806659468	AGNI-108		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-19 06:02:04.6+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift C (12AM-7AM)_Line 1_m_102_1795076439589	2026-11-12	Shift C (12AM-7AM)	Line 1	1	m_102_1795076439589	WMW(V)-102		\N			0	0	0	0.00	0.00	0.00	375.00		2026-11-20 06:28:54.941+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift C (12AM-7AM)_Line 1_m_13_1795076473854	2026-11-12	Shift C (12AM-7AM)	Line 1	2	m_13_1795076473854	JIUH-YEH-13		\N			0	0	0	0.00	0.00	0.00	0.00		2026-11-20 06:28:54.941+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift C (12AM-7AM)_Line 1_m_2_1795076496861	2026-11-12	Shift C (12AM-7AM)	Line 1	3	m_2_1795076496861	FEELER-2		\N			0	0	0	0.00	0.00	0.00	0.00		2026-11-20 06:28:54.941+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift C (12AM-7AM)_Line 1_m_97_1795076528245	2026-11-12	Shift C (12AM-7AM)	Line 1	4	m_97_1795076528245	DUPLEX-97		\N			0	0	0	0.00	0.00	0.00	375.00		2026-11-20 06:28:54.941+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift C (12AM-7AM)_Line 1_m_45_1795076599362	2026-11-12	Shift C (12AM-7AM)	Line 1	5	m_45_1795076599362	WMW-45		\N			0	0	0	375.00	0.00	0.00	0.00		2026-11-20 06:28:54.941+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift C (12AM-7AM)_Line 1_m_31_1795076621316	2026-11-12	Shift C (12AM-7AM)	Line 1	6	m_31_1795076621316	MWM-31		\N			0	0	0	375.00	0.00	0.00	0.00		2026-11-20 06:28:54.941+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift C (12AM-7AM)_Line 1_m_121_1795076644617	2026-11-12	Shift C (12AM-7AM)	Line 1	7	m_121_1795076644617	MAZAK-121		\N			0	0	0	0.00	0.00	0.00	375.00		2026-11-20 06:28:54.941+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-17_Shift A (7AM-3:30PM)_Line 2_m1794806659468	2026-11-17	Shift A (7AM-3:30PM)	Line 2	2	m1794806659468	AGNI-108	T.Thakre	item_nef_4_1794912366297	NEF-4-P-TYPE	Dowel	48	30	0	15.00	0.00	0.00	0.00		2026-11-19 09:46:10.344+00	9.50	465.00	165.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-17_Shift A (7AM-3:30PM)_Line 2_m1794806871203	2026-11-17	Shift A (7AM-3:30PM)	Line 2	5	m1794806871203	DUPLEX-98	R.Dhakate	item_nef_4_1794912366297	NEF-4-P-TYPE	Side-Rough-Milling	46	19	0	275.00	0.00	0.00	0.00		2026-11-19 09:46:10.344+00	10.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-17_Shift A (7AM-3:30PM)_Line 2_m1794806899884	2026-11-17	Shift A (7AM-3:30PM)	Line 2	6	m1794806899884	BFW(H)-62	S.Baisare	item_nef_4_1794912366297	NEF-4-P-TYPE	Side-Finish-Milling	33	21	0	171.00	0.00	0.00	0.00		2026-11-19 09:46:10.344+00	14.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift C (12AM-7AM)_Line 1_m_128_1795076674244	2026-11-12	Shift C (12AM-7AM)	Line 1	8	m_128_1795076674244	MAKENO-128		\N			0	0	0	0.00	0.00	0.00	375.00		2026-11-20 06:28:54.942+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift B (3:30PM-12AM)_Line 1_m_31_1795076621316	2026-11-26	Shift B (3:30PM-12AM)	Line 1	6	m_31_1795076621316	MWM-31	O.Sing	item_nef_4_1794912366297	NEF-4-P-TYPE	Side-Finish-Milling	38	10	0	0.00	0.00	0.00	345.00		2026-11-28 08:29:43.312+00	12.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift B (3:30PM-12AM)_Line 1_m_121_1795076644617	2026-11-26	Shift B (3:30PM-12AM)	Line 1	7	m_121_1795076644617	MAZAK-121	P.Dandekar	item_a_4_1795151636759	A-4	VS\\V4	20	18	0	0.00	0.00	0.00	0.00		2026-11-28 08:29:43.312+00	23.00	465.00	20.00	25.00	1	f	6.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift B (3:30PM-12AM)_Line 1_m_128_1795076674244	2026-11-26	Shift B (3:30PM-12AM)	Line 1	8	m_128_1795076674244	MAKENO-128		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-28 08:29:43.312+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-17_Shift A (7AM-3:30PM)_Line 2_m1794807111190	2026-11-17	Shift A (7AM-3:30PM)	Line 2	11	m1794807111190	AGNI-109	D.Dongre	item_nef_4_1794912366297	NEF-4-P-TYPE	Top-Operation	58	24	0	201.00	0.00	0.00	0.00		2026-11-19 09:46:10.344+00	8.00	465.00	72.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-17_Shift A (7AM-3:30PM)_Line 2_m1794807141176	2026-11-17	Shift A (7AM-3:30PM)	Line 2	12	m1794807141176	BFW-61	G.Rathod	item_nef_4_1794912366297	NEF-4-P-TYPE	Bottom-Finish-Milling	58	26	0	153.00	0.00	0.00	0.00		2026-11-19 09:46:10.344+00	8.00	465.00	0.00	0.00	1	f	104.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift B (3:30PM-12AM)_Line 1_m_129_1795076715163	2026-11-26	Shift B (3:30PM-12AM)	Line 1	10	m_129_1795076715163	MEKENO-129	Vinay	item_nef_4_1794912366297	NEF-4-P-TYPE	Injector	1	20	0	0.00	0.00	0.00	0.00		2026-11-28 08:29:43.312+00	17.50	465.00	0.00	0.00	1	f	3.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift B (3:30PM-12AM)_Line 1_m_129_1795076715163_r2	2026-11-26	Shift B (3:30PM-12AM)	Line 1	10	m_129_1795076715163	MEKENO-129	Vinay	item_nef_4_1794912366297	NEF-4-P-TYPE	Side-Finish-Milling	31	3	0	0.00	60.00	0.00	0.00		2026-11-28 08:29:43.312+00	14.00	465.00	0.00	10.00	2	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift A (7AM-3:30PM)_Line 2_m1794806766894	2026-11-12	Shift A (7AM-3:30PM)	Line 2	3	m1794806766894	TOPPER TT-760-18	N.Meshra	it_mef_t3_injector	MEF TIER-III	Injector	30	24	0	0.00	0.00	0.00	0.00		2026-11-19 06:02:04.6+00	15.50	465.00	13.00	0.00	1	f	80.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift B (3:30PM-12AM)_Line 1_m_106_1795076738876	2026-11-26	Shift B (3:30PM-12AM)	Line 1	11	m_106_1795076738876	BFW-106		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-28 08:29:43.312+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift A (7AM-3:30PM)_Line 2_m1794807031457	2026-11-12	Shift A (7AM-3:30PM)	Line 2	9	m1794807031457	SUPERMAX-04		\N			0	0	0	0.00	0.00	0.00	0.00		2026-11-19 06:02:04.6+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-17_Shift A (7AM-3:30PM)_Line 2_m1794807288800	2026-11-17	Shift A (7AM-3:30PM)	Line 2	8	m1794807288800	CCCP-131		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-19 09:46:10.344+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-15_Shift C (12AM-7AM)_Line 2_m1794807288800	2026-11-15	Shift C (12AM-7AM)	Line 2	8	m1794807288800	CCCP-131		\N			0	0	0	0.00	0.00	0.00	375.00		2026-11-19 08:38:12.082+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-15_Shift C (12AM-7AM)_Line 2_m1794807031457	2026-11-15	Shift C (12AM-7AM)	Line 2	9	m1794807031457	SUPERMAX-04		\N			0	0	0	0.00	0.00	0.00	375.00		2026-11-19 08:38:12.082+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-15_Shift C (12AM-7AM)_Line 2_m1794807058599	2026-11-15	Shift C (12AM-7AM)	Line 2	10	m1794807058599	MAZAK-122		\N			0	0	0	0.00	0.00	0.00	0.00		2026-11-19 08:38:12.082+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-14_Shift A (7AM-3:30PM)_Line 2_m1794807031457	2026-11-14	Shift A (7AM-3:30PM)	Line 2	9	m1794807031457	SUPERMAX-04		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-19 08:49:12.943+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift B (3:30PM-12AM)_Line 2_m1794807031457	2026-11-12	Shift B (3:30PM-12AM)	Line 2	9	m1794807031457	SUPERMAX-04		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-19 06:19:23.235+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift B (3:30PM-12AM)_Line 2_m1794807111190	2026-11-12	Shift B (3:30PM-12AM)	Line 2	11	m1794807111190	AGNI-109		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-19 06:19:23.235+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift B (3:30PM-12AM)_Line 2_m1794807141176	2026-11-12	Shift B (3:30PM-12AM)	Line 2	12	m1794807141176	BFW-61		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-19 06:19:23.235+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift C (12AM-7AM)_Line 2_m1794806331493	2026-11-12	Shift C (12AM-7AM)	Line 2	1	m1794806331493	PRECITIC-99		\N			0	0	0	0.00	0.00	0.00	375.00		2026-11-19 06:29:23.784+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift C (12AM-7AM)_Line 2_m1794807031457	2026-11-12	Shift C (12AM-7AM)	Line 2	9	m1794807031457	SUPERMAX-04		\N			0	0	0	0.00	0.00	0.00	375.00		2026-11-19 06:29:23.784+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift C (12AM-7AM)_Line 2_m1794807058599	2026-11-12	Shift C (12AM-7AM)	Line 2	10	m1794807058599	MAZAK-122		\N			0	0	0	0.00	0.00	0.00	0.00		2026-11-19 06:29:23.784+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift C (12AM-7AM)_Line 2_m1794807111190	2026-11-12	Shift C (12AM-7AM)	Line 2	11	m1794807111190	AGNI-109		\N			0	0	0	0.00	0.00	0.00	375.00		2026-11-19 06:29:23.784+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift C (12AM-7AM)_Line 2_m1794807141176	2026-11-12	Shift C (12AM-7AM)	Line 2	12	m1794807141176	BFW-61		\N			0	0	0	375.00	0.00	0.00	0.00		2026-11-19 06:29:23.784+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-13_Shift A (7AM-3:30PM)_Line 2_m1794807031457	2026-11-13	Shift A (7AM-3:30PM)	Line 2	9	m1794807031457	SUPERMAX-04		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-19 06:43:06.83+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-13_Shift A (7AM-3:30PM)_Line 2_m1794807058599	2026-11-13	Shift A (7AM-3:30PM)	Line 2	10	m1794807058599	MAZAK-122		\N			0	0	0	0.00	0.00	0.00	0.00		2026-11-19 06:43:06.83+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-13_Shift A (7AM-3:30PM)_Line 2_m1794807141176	2026-11-13	Shift A (7AM-3:30PM)	Line 2	12	m1794807141176	BFW-61		\N			0	0	0	465.00	0.00	0.00	0.00		2026-11-19 06:43:06.83+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-13_Shift C (12AM-7AM)_Line 2_m1794806331493	2026-11-13	Shift C (12AM-7AM)	Line 2	1	m1794806331493	PRECITIC-99		\N			0	0	0	0.00	0.00	0.00	375.00		2026-11-19 06:56:31.76+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-13_Shift C (12AM-7AM)_Line 2_m1794806659468	2026-11-13	Shift C (12AM-7AM)	Line 2	2	m1794806659468	AGNI-108		\N			0	0	0	0.00	0.00	0.00	375.00		2026-11-19 06:56:31.76+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-14_Shift B (3:30PM-12AM)_Line 2_m1794806766894	2026-11-14	Shift B (3:30PM-12AM)	Line 2	3	m1794806766894	TOPPER TT-760-18		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-19 07:20:31.748+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-14_Shift B (3:30PM-12AM)_Line 2_m1794807031457	2026-11-14	Shift B (3:30PM-12AM)	Line 2	9	m1794807031457	SUPERMAX-04		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-19 07:20:31.748+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-14_Shift B (3:30PM-12AM)_Line 2_m1794807058599	2026-11-14	Shift B (3:30PM-12AM)	Line 2	10	m1794807058599	MAZAK-122		\N			0	0	0	0.00	0.00	0.00	0.00		2026-11-19 07:20:31.748+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-14_Shift C (12AM-7AM)_Line 2_m1794806331493	2026-11-14	Shift C (12AM-7AM)	Line 2	1	m1794806331493	PRECITIC-99		\N			0	0	0	0.00	0.00	0.00	375.00		2026-11-19 07:30:08.219+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-14_Shift C (12AM-7AM)_Line 2_m1794807288800	2026-11-14	Shift C (12AM-7AM)	Line 2	8	m1794807288800	CCCP-131		\N			0	0	0	0.00	0.00	0.00	375.00		2026-11-19 07:30:08.219+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-14_Shift C (12AM-7AM)_Line 2_m1794807031457	2026-11-14	Shift C (12AM-7AM)	Line 2	9	m1794807031457	SUPERMAX-04		\N			0	0	0	0.00	0.00	0.00	375.00		2026-11-19 07:30:08.219+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-14_Shift C (12AM-7AM)_Line 2_m1794807058599	2026-11-14	Shift C (12AM-7AM)	Line 2	10	m1794807058599	MAZAK-122		\N			0	0	0	0.00	0.00	0.00	0.00		2026-11-19 07:30:08.219+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift A (7AM-3:30PM)_Line 2_m1794807058599	2026-11-12	Shift A (7AM-3:30PM)	Line 2	10	m1794807058599	MAZAK-122	A.Shende	it_mef_t3_injector	MEF TIER-III	Top-Finish-Milling	42	11	0	24.00	0.00	0.00	0.00		2026-11-19 06:02:04.6+00	11.00	465.00	240.00	0.00	1	f	80.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift A (7AM-3:30PM)_Line 2_m1794807111190	2026-11-12	Shift A (7AM-3:30PM)	Line 2	11	m1794807111190	AGNI-109	A.Bhandarker	it_mef_t3_injector	MEF TIER-III	Top-Operation	58	27	0	58.00	20.00	0.00	0.00		2026-11-19 06:02:04.6+00	8.00	465.00	81.00	10.00	1	f	80.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-15_Shift A (7AM-3:30PM)_Line 2_m1794807058599	2026-11-15	Shift A (7AM-3:30PM)	Line 2	10	m1794807058599	MAZAK-122		\N			0	0	0	0.00	0.00	0.00	0.00		2026-11-19 08:50:24.599+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift A (7AM-3:30PM)_Line 2_m1794807031457	2026-11-16	Shift A (7AM-3:30PM)	Line 2	9	m1794807031457	SUPERMAX-04		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-19 09:09:40.695+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift A (7AM-3:30PM)_Line 2_m1794807058599	2026-11-16	Shift A (7AM-3:30PM)	Line 2	10	m1794807058599	MAZAK-122		\N			0	0	0	0.00	0.00	0.00	0.00		2026-11-19 09:09:40.695+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift C (12AM-7AM)_Line 2_m1794807031457	2026-11-16	Shift C (12AM-7AM)	Line 2	9	m1794807031457	SUPERMAX-04		\N			0	0	0	0.00	0.00	0.00	375.00		2026-11-19 09:41:00.489+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift C (12AM-7AM)_Line 2_m1794807058599	2026-11-16	Shift C (12AM-7AM)	Line 2	10	m1794807058599	MAZAK-122		\N			0	0	0	0.00	0.00	0.00	0.00		2026-11-19 09:41:00.489+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-17_Shift B (3:30PM-12AM)_Line 2_m1794806331493	2026-11-17	Shift B (3:30PM-12AM)	Line 2	1	m1794806331493	PRECITIC-99		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-19 10:08:56.203+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-17_Shift B (3:30PM-12AM)_Line 2_m1794807031457	2026-11-17	Shift B (3:30PM-12AM)	Line 2	9	m1794807031457	SUPERMAX-04		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-19 10:08:56.203+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-17_Shift B (3:30PM-12AM)_Line 2_m1794807058599	2026-11-17	Shift B (3:30PM-12AM)	Line 2	10	m1794807058599	MAZAK-122		\N			0	0	0	0.00	0.00	0.00	0.00		2026-11-19 10:08:56.203+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-17_Shift C (12AM-7AM)_Line 2_m1794807031457	2026-11-17	Shift C (12AM-7AM)	Line 2	9	m1794807031457	SUPERMAX-04		\N			0	0	0	0.00	0.00	0.00	375.00		2026-11-19 10:19:10.335+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-17_Shift C (12AM-7AM)_Line 2_m1794807058599	2026-11-17	Shift C (12AM-7AM)	Line 2	10	m1794807058599	MAZAK-122		\N			0	0	0	0.00	0.00	0.00	0.00		2026-11-19 10:19:10.335+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift A (7AM-3:30PM)_Line 1_m_13_1795076473854	2026-11-12	Shift A (7AM-3:30PM)	Line 1	2	m_13_1795076473854	JIUH-YEH-13		\N			0	0	0	0.00	0.00	0.00	0.00		2026-11-20 05:37:37.941+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift C (12AM-7AM)_Line 1_m_64_1795076695494	2026-11-12	Shift C (12AM-7AM)	Line 1	9	m_64_1795076695494	R-D-64		\N			0	0	0	375.00	0.00	0.00	0.00		2026-11-20 06:28:54.942+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift C (12AM-7AM)_Line 1_m_106_1795076738876	2026-11-12	Shift C (12AM-7AM)	Line 1	11	m_106_1795076738876	BFW-106		\N			0	0	0	0.00	0.00	0.00	0.00		2026-11-20 06:28:54.942+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift A (7AM-3:30PM)_Line 1_m_102_1795076439589	2026-11-26	Shift A (7AM-3:30PM)	Line 1	1	m_102_1795076439589	WMW(V)-102		\N			0	0	0	465.00	0.00	0.00	0.00		2026-11-28 08:30:13.739+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift A (7AM-3:30PM)_Line 1_m_13_1795076473854	2026-11-26	Shift A (7AM-3:30PM)	Line 1	2	m_13_1795076473854	JIUH-YEH-13		\N			0	0	0	0.00	0.00	0.00	0.00		2026-11-28 08:30:13.739+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift A (7AM-3:30PM)_Line 1_m_2_1795076496861	2026-11-26	Shift A (7AM-3:30PM)	Line 1	3	m_2_1795076496861	FEELER-2		\N			0	0	0	0.00	0.00	0.00	0.00		2026-11-28 08:30:13.739+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift A (7AM-3:30PM)_Line 1_m_97_1795076528245	2026-11-26	Shift A (7AM-3:30PM)	Line 1	4	m_97_1795076528245	DUPLEX-97		\N			0	0	0	465.00	0.00	0.00	0.00		2026-11-28 08:30:13.739+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift A (7AM-3:30PM)_Line 1_m_45_1795076599362	2026-11-26	Shift A (7AM-3:30PM)	Line 1	5	m_45_1795076599362	WMW-45		\N			0	0	0	465.00	0.00	0.00	0.00		2026-11-28 08:30:13.739+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift A (7AM-3:30PM)_Line 1_m_31_1795076621316	2026-11-26	Shift A (7AM-3:30PM)	Line 1	6	m_31_1795076621316	MWM-31		\N			0	0	0	465.00	0.00	0.00	0.00		2026-11-28 08:30:13.739+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift A (7AM-3:30PM)_Line 1_m_121_1795076644617	2026-11-26	Shift A (7AM-3:30PM)	Line 1	7	m_121_1795076644617	MAZAK-121	A.Chpudhary	item_4_s_p_1795078105154	4-S.Pp	Top-Finish-Milling	6	5	0	0.00	0.00	0.00	0.00		2026-11-28 08:30:13.739+00	70.00	465.00	50.00	45.00	1	f	20.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift A (7AM-3:30PM)_Line 1_m_106_1795076738876	2026-11-26	Shift A (7AM-3:30PM)	Line 1	11	m_106_1795076738876	BFW-106		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-28 08:30:13.739+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift A (7AM-3:30PM)_Line 2_m1794806845149_r2	2026-12-10	Shift A (7AM-3:30PM)	Line 2	4	m1794806845149	AMS-14	N.meshram	\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-10 10:57:52.877+00	0.00	0.00	0.00	0.00	2	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-10_Shift A (7AM-3:30PM)_Line 3_m_25_1796297623602	2026-12-10	Shift A (7AM-3:30PM)	Line 3	6	m_25_1796297623602	SANCO-25	No Operater	\N			0	0	0	0.00	0.00	0.00	465.00		2026-12-10 11:30:59.866+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_line 4_m1796901693962	2026-12-11	Shift A (7AM-3:30PM)	line 4	7	m1796901693962	TOPPER-1100	No Operater	\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-11 09:46:39.743+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_Line 3_m_114_1796297676971	2026-12-11	Shift A (7AM-3:30PM)	Line 3	9	m_114_1796297676971	SERDI-114	No Operater	\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-11 09:53:25.84+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_Line 2_m1794806899884	2026-12-11	Shift A (7AM-3:30PM)	Line 2	6	m1794806899884	BFW(H)-62	No Operater	\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-11 10:11:04.004+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift C (12AM-7AM)_Line 1_m_13_1795076473854	2026-12-10	Shift C (12AM-7AM)	Line 1	2	m_13_1795076473854	JIUH-YEH-13		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-11 19:59:26.472+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift C (12AM-7AM)_Line 1_m_2_1795076496861	2026-12-10	Shift C (12AM-7AM)	Line 1	3	m_2_1795076496861	FEELER-2		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-11 19:59:31.862+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift A (7AM-3:30PM)_Line 1_m_128_1795076674244	2026-11-26	Shift A (7AM-3:30PM)	Line 1	8	m_128_1795076674244	MAKENO-128	S.Pachekar	item_4_s_p_1795078105154	4-S.Pp	Top-Finish-Milling	0	13	0	0.00	0.00	0.00	0.00		2026-11-28 08:30:13.739+00	14.00	465.00	0.00	30.00	1	f	20.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift A (7AM-3:30PM)_Line 1_m_128_1795076674244_r2	2026-11-26	Shift A (7AM-3:30PM)	Line 1	8	m_128_1795076674244	MAKENO-128	S.Pachekar	item_a_4_1795151636759	A-4	Injector	33	12	0	0.00	0.00	0.00	0.00		2026-11-28 08:30:13.739+00	14.00	465.00	0.00	65.00	2	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-13_Shift B (3:30PM-12AM)_Line 2_m1794806331493	2026-11-13	Shift B (3:30PM-12AM)	Line 2	1	m1794806331493	PRECITIC-99		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-19 06:49:43.372+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-13_Shift B (3:30PM-12AM)_Line 2_m1794806659468	2026-11-13	Shift B (3:30PM-12AM)	Line 2	2	m1794806659468	AGNI-108		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-19 06:49:43.372+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-13_Shift B (3:30PM-12AM)_Line 2_m1794806766894	2026-11-13	Shift B (3:30PM-12AM)	Line 2	3	m1794806766894	TOPPER TT-760-18		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-19 06:49:43.372+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-13_Shift B (3:30PM-12AM)_Line 2_m1794806845149	2026-11-13	Shift B (3:30PM-12AM)	Line 2	4	m1794806845149	AMS-14		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-19 06:49:43.372+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-13_Shift B (3:30PM-12AM)_Line 2_m1794806871203	2026-11-13	Shift B (3:30PM-12AM)	Line 2	5	m1794806871203	DUPLEX-98		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-19 06:49:43.372+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-13_Shift B (3:30PM-12AM)_Line 2_m1794806899884	2026-11-13	Shift B (3:30PM-12AM)	Line 2	6	m1794806899884	BFW(H)-62		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-19 06:49:43.372+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-13_Shift B (3:30PM-12AM)_Line 2_m1794807031457	2026-11-13	Shift B (3:30PM-12AM)	Line 2	9	m1794807031457	SUPERMAX-04		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-19 06:49:43.372+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-13_Shift B (3:30PM-12AM)_Line 2_m1794807058599	2026-11-13	Shift B (3:30PM-12AM)	Line 2	10	m1794807058599	MAZAK-122		\N			0	0	0	0.00	0.00	0.00	0.00		2026-11-19 06:49:43.372+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift A (7AM-3:30PM)_Line 1_m_129_1795076715163	2026-11-26	Shift A (7AM-3:30PM)	Line 1	10	m_129_1795076715163	MEKENO-129	Pratik	item_nef_4_1794912366297	NEF-4-P-TYPE	Side-Finish-Milling	0	24	0	0.00	0.00	0.00	0.00		2026-11-28 08:30:13.739+00	9.00	465.00	0.00	20.00	1	f	25.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift A (7AM-3:30PM)_Line 1_m_129_1795076715163_r2	2026-11-26	Shift A (7AM-3:30PM)	Line 1	10	m_129_1795076715163	MEKENO-129	Pratik	item_nef_4_1794912366297	NEF-4-P-TYPE	Injector	54	24	0	0.00	0.00	0.00	0.00		2026-11-28 08:30:13.739+00	8.50	465.00	0.00	0.00	2	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift C (12AM-7AM)_Line 1_m_102_1795076439589	2026-11-26	Shift C (12AM-7AM)	Line 1	1	m_102_1795076439589	WMW(V)-102		\N			0	0	0	375.00	0.00	0.00	0.00		2026-11-28 08:30:28.558+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift C (12AM-7AM)_Line 1_m_13_1795076473854	2026-11-26	Shift C (12AM-7AM)	Line 1	2	m_13_1795076473854	JIUH-YEH-13		\N			0	0	0	375.00	0.00	0.00	0.00		2026-11-28 08:30:28.558+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift C (12AM-7AM)_Line 1_m_2_1795076496861	2026-11-26	Shift C (12AM-7AM)	Line 1	3	m_2_1795076496861	FEELER-2		\N			0	0	0	0.00	0.00	0.00	0.00		2026-11-28 08:30:28.558+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-13_Shift B (3:30PM-12AM)_Line 2_m1794807111190	2026-11-13	Shift B (3:30PM-12AM)	Line 2	11	m1794807111190	AGNI-109	yiri	it_mef_t3_injector	MEF TIER-III	Top-Operation	58	11	0	317.00	0.00	0.00	0.00		2026-11-19 06:49:43.372+00	8.00	465.00	60.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift C (12AM-7AM)_Line 1_m_97_1795076528245	2026-11-26	Shift C (12AM-7AM)	Line 1	4	m_97_1795076528245	DUPLEX-97		\N			0	0	0	375.00	0.00	0.00	0.00		2026-11-28 08:30:28.558+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift C (12AM-7AM)_Line 1_m_45_1795076599362	2026-11-26	Shift C (12AM-7AM)	Line 1	5	m_45_1795076599362	WMW-45		\N			0	0	0	375.00	0.00	0.00	0.00		2026-11-28 08:30:28.558+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift C (12AM-7AM)_Line 1_m_31_1795076621316	2026-11-26	Shift C (12AM-7AM)	Line 1	6	m_31_1795076621316	MWM-31	N. Chikhale	item_nef_4_1794912366297	NEF-4-P-TYPE	Side-Finish-Milling	31	8	8	0.00	0.00	0.00	90.00		2026-11-28 08:30:28.558+00	12.00	375.00	0.00	90.00	1	f	99.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-13_Shift C (12AM-7AM)_Line 2_m1794807058599	2026-11-13	Shift C (12AM-7AM)	Line 2	10	m1794807058599	MAZAK-122		\N			0	0	0	0.00	0.00	0.00	0.00		2026-11-19 06:56:31.76+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift C (12AM-7AM)_Line 1_m_121_1795076644617	2026-11-26	Shift C (12AM-7AM)	Line 1	7	m_121_1795076644617	MAZAK-121	R.Urade	item_a_4_1795151636759	A-4	VS\\V4	16	15	0	0.00	0.00	0.00	0.00		2026-11-28 08:30:28.558+00	23.00	375.00	20.00	0.00	1	f	10.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift C (12AM-7AM)_Line 1_m_128_1795076674244	2026-11-26	Shift C (12AM-7AM)	Line 1	8	m_128_1795076674244	MAKENO-128	R.Umare	item_a_4_1795151636759	A-4	Injector	23	21	0	24.00	0.00	0.00	0.00		2026-11-28 08:30:28.558+00	16.00	375.00	15.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift C (12AM-7AM)_Line 1_m_64_1795076695494	2026-11-26	Shift C (12AM-7AM)	Line 1	9	m_64_1795076695494	R-D-64		\N			0	0	0	0.00	0.00	0.00	375.00		2026-11-28 08:30:28.558+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift C (12AM-7AM)_Line 1_m_129_1795076715163	2026-11-26	Shift C (12AM-7AM)	Line 1	10	m_129_1795076715163	MEKENO-129	A.Chpudhary	item_nef_4_1794912366297	NEF-4-P-TYPE	Injector	26	26	0	0.00	0.00	0.00	0.00		2026-11-28 08:30:28.558+00	7.00	375.00	0.00	0.00	1	f	1.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift C (12AM-7AM)_Line 1_m_129_1795076715163_r2	2026-11-26	Shift C (12AM-7AM)	Line 1	10	m_129_1795076715163	MEKENO-129	A.Chpudhary	item_nef_4_1794912366297	NEF-4-P-TYPE	Top-Finish-Milling	27	26	0	0.00	0.00	0.00	0.00		2026-11-28 08:30:28.558+00	7.00	375.00	0.00	10.00	2	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift C (12AM-7AM)_Line 1_m_106_1795076738876	2026-11-26	Shift C (12AM-7AM)	Line 1	11	m_106_1795076738876	BFW-106		\N			0	0	0	0.00	0.00	0.00	0.00		2026-11-28 08:30:28.558+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift A (7AM-3:30PM)_Line 2_m1794806845149	2026-11-28	Shift A (7AM-3:30PM)	Line 2	4	m1794806845149	AMS-14	N.Meshra	item_nef_4_1794912366297	NEF-4-P-TYPE	Rear-Front Milling	30	27	0	0.00	10.00	0.00	0.00		2026-11-29 06:15:44.283+00	15.50	465.00	25.00	10.00	1	f	1.50	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift A (7AM-3:30PM)_Line 2_m1794806871203	2026-11-28	Shift A (7AM-3:30PM)	Line 2	5	m1794806871203	DUPLEX-98	C.Shivankar	item_nef_4_1794912366297	NEF-4-P-TYPE	Side-Rough-Milling	46	46	0	0.00	0.00	0.00	0.00		2026-11-29 06:15:44.283+00	10.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift A (7AM-3:30PM)_Line 2_m1794806899884	2026-11-28	Shift A (7AM-3:30PM)	Line 2	6	m1794806899884	BFW(H)-62	C.Shivankar	item_nef_4_1794912366297	NEF-4-P-TYPE	Side-Finish-Milling	33	6	0	0.00	0.00	0.00	0.00		2026-11-29 06:15:44.283+00	14.00	465.00	381.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift A (7AM-3:30PM)_Line 2_m1794807031457	2026-11-28	Shift A (7AM-3:30PM)	Line 2	9	m1794807031457	SUPERMAX-04	S.Khangare	item_nef_4_1794912366297	NEF-4-P-TYPE	Injector	24	13	0	156.00	0.00	0.00	0.00		2026-11-29 06:15:44.283+00	19.00	465.00	0.00	60.00	1	f	2.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift A (7AM-3:30PM)_Line 2_m1794807058599	2026-11-28	Shift A (7AM-3:30PM)	Line 2	10	m1794807058599	MAZAK-122		item_nef_4_1794912366297	NEF-4-P-TYPE	Push Rod + LB	0	0	0	0.00	0.00	0.00	0.00		2026-11-29 06:15:44.283+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift A (7AM-3:30PM)_Line 2_m1794807111190	2026-11-28	Shift A (7AM-3:30PM)	Line 2	11	m1794807111190	AGNI-109	S.Humane	item_nef_4_1794912366297	NEF-4-P-TYPE	Top-Operation	58	35	0	0.00	0.00	0.00	0.00		2026-11-29 06:15:44.283+00	8.00	465.00	150.00	35.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-29_Shift A (7AM-3:30PM)_Line 1_m_64_1795076695494	2026-11-29	Shift A (7AM-3:30PM)	Line 1	9	m_64_1795076695494	R-D-64		item_dhurve_1795947130622	Dhurve	Section KK	58	3	0	431.00	0.00	0.00	0.00		2026-11-29 10:21:22.694+00	8.00	465.00	0.00	0.00	1	f	10.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-29_Shift A (7AM-3:30PM)_Line 1_m_129_1795076715163	2026-11-29	Shift A (7AM-3:30PM)	Line 1	10	m_129_1795076715163	MEKENO-129	S.Humane	item_mef_t3_1795934249992	MEF TIER-III	SWAP/vs/v4	25	17	0	0.00	100.00	0.00	0.00		2026-11-29 10:21:22.694+00	18.00	465.00	15.00	0.00	1	f	44.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-29_Shift A (7AM-3:30PM)_Line 1_m_106_1795076738876	2026-11-29	Shift A (7AM-3:30PM)	Line 1	11	m_106_1795076738876	BFW-106	Y. Kale	item_mef_t3_1795934249992	MEF TIER-III	Rear-Front-Side-Finish-milling	13	12	0	0.00	0.00	0.00	0.00		2026-11-29 10:21:22.694+00	18.00	230.37	0.00	14.37	1	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-11-29_Shift A (7AM-3:30PM)_Line 1_m_106_1795076738876_r2	2026-11-29	Shift A (7AM-3:30PM)	Line 1	11	m_106_1795076738876	BFW-106	Y. Kale	item_dhurve_1795947130622	Dhurve	Side Drilling	11	10	0	0.00	0.00	0.00	0.00		2026-11-29 10:21:22.694+00	22.00	234.63	0.00	14.63	2	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-04_Shift A (7AM-3:30PM)_Line 2_m1794806871203	2026-12-04	Shift A (7AM-3:30PM)	Line 2	5	m1794806871203	DUPLEX-98	R. Dhakate	it_mef_t3_bottom_finish	MEF TIER-III	Side-Rough-Milling	46	21	0	255.00	0.00	0.00	0.00		2026-12-04 10:26:44.665+00	10.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-13_Shift C (12AM-7AM)_Line 2_m1794806899884	2026-11-13	Shift C (12AM-7AM)	Line 2	6	m1794806899884	BFW(H)-62	Jivan	it_mef_t3_injector	MEF TIER-III	Side-Finish-Milling	26	8	0	0.00	0.00	0.00	263.00		2026-11-19 06:56:31.76+00	14.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-05_Shift A (7AM-3:30PM)_Line 2_m1794807141176	2026-12-05	Shift A (7AM-3:30PM)	Line 2	12	m1794807141176	BFW-61	A.Shende	it_mef_t3_bottom_finish	MEF TIER-III	Bottom-Finish	58	42	0	0.00	0.00	0.00	0.00		2026-12-05 10:21:09.297+00	8.00	465.00	129.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-13_Shift C (12AM-7AM)_Line 2_m1794807111190	2026-11-13	Shift C (12AM-7AM)	Line 2	11	m1794807111190	AGNI-109	yashkale	it_mef_t3_injector	MEF TIER-III	Top-Operation	46	23	0	121.00	0.00	0.00	0.00		2026-11-19 06:56:31.76+00	8.00	375.00	70.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-14_Shift B (3:30PM-12AM)_Line 2_m1794806331493	2026-11-14	Shift B (3:30PM-12AM)	Line 2	1	m1794806331493	PRECITIC-99		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-19 07:20:31.748+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-14_Shift B (3:30PM-12AM)_Line 2_m1794806659468	2026-11-14	Shift B (3:30PM-12AM)	Line 2	2	m1794806659468	AGNI-108		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-19 07:20:31.748+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift A (7AM-3:30PM)_Line 2_m1794806331493	2026-11-26	Shift A (7AM-3:30PM)	Line 2	1	m1794806331493	PRECITIC-99	A. Sambharkar	item_nef_4_1794912366297	NEF-4-P-TYPE	Bottom-Rough	58	26	0	237.00	0.00	0.00	0.00		2026-11-28 08:43:08.165+00	8.00	465.00	0.00	0.00	1	f	20.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift A (7AM-3:30PM)_Line 2_m1794807141176	2026-11-28	Shift A (7AM-3:30PM)	Line 2	12	m1794807141176	BFW-61	M.Dasariya	item_nef_4_1794912366297	NEF-4-P-TYPE	Bottom-Finish-Milling	58	29	0	146.00	0.00	0.00	0.00		2026-11-29 06:15:44.283+00	8.00	465.00	87.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift A (7AM-3:30PM)_Line 2_m1794807058599	2026-12-10	Shift A (7AM-3:30PM)	Line 2	10	m1794807058599	MAZAK-122	S.Bhagat	item_nef_4_1795933833706	NEF-4-P-TYPE	Top + Side Drilling	34	3	0	386.00	0.00	20.00	0.00		2026-12-10 11:05:40.871+00	13.50	465.00	18.50	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift A (7AM-3:30PM)_Line 3_m_125_1796297508716	2026-12-10	Shift A (7AM-3:30PM)	Line 3	2	m_125_1796297508716	BFW-125	P. Gajbhiye	item_4_s_p_1796378732207	4-S.Pp	Bottom Rough	31	15	0	0.00	0.00	0.00	45.00		2026-12-10 11:25:14.409+00	15.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	195.00	0.00	0.00	0.00
2026-12-03_Shift A (7AM-3:30PM)_Line 2_m1794806331493	2026-12-03	Shift A (7AM-3:30PM)	Line 2	1	m1794806331493	PRECITIC-99	H.Sawane	item_mef_t3_1795934249992	MEF TIER-III	Bottom-Rough	58	26	0	212.00	0.00	0.00	0.00		2026-12-03 10:42:04.094+00	8.00	465.00	45.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-03_Shift A (7AM-3:30PM)_Line 2_m1794806659468	2026-12-03	Shift A (7AM-3:30PM)	Line 2	2	m1794806659468	AGNI-108	P Uikey	item_mef_t3_1795934249992	MEF TIER-III	Dowel	48	24	0	0.00	0.00	0.00	0.00		2026-12-03 10:42:04.094+00	9.50	465.00	90.00	50.00	1	f	97.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-04_Shift A (7AM-3:30PM)_Line 2_m1794806899884	2026-12-04	Shift A (7AM-3:30PM)	Line 2	6	m1794806899884	BFW(H)-62	D.Dongre	it_mef_t3_bottom_finish	MEF TIER-III	Side-Finish-Milling	33	33	0	0.00	0.00	0.00	0.00		2026-12-04 10:27:05.272+00	14.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-05_Shift A (7AM-3:30PM)_Line 1_m_13_1795076473854	2026-12-05	Shift A (7AM-3:30PM)	Line 1	2	m_13_1795076473854	JIUH-YEH-13	S.Undiryale	item_4_s_p_1796373092462	4-S.Pp	top rough milling	0	0	0	0.00	0.00	0.00	0.00		2026-12-05 09:32:51.864+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-06_Shift A (7AM-3:30PM)_Line 2_m1794806992256	2026-12-06	Shift A (7AM-3:30PM)	Line 2	7	m1794806992256	MAKINO SLIM -38		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-06 07:34:01.525+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-08_Shift A (7AM-3:30PM)_Line 2_m1794806766894	2026-12-08	Shift A (7AM-3:30PM)	Line 2	3	m1794806766894	TOPPER TT-760-18	N.meshram	item_nef_4_1795933833706	NEF-4-P-TYPE	Injector	30	25	0	57.50	0.00	0.00	0.00		2026-12-08 10:08:09.052+00	15.50	465.00	20.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-08_Shift A (7AM-3:30PM)_Line 2_m1794806845149	2026-12-08	Shift A (7AM-3:30PM)	Line 2	4	m1794806845149	AMS-14	C.Shivankar	item_nef_4_1795933833706	NEF-4-P-TYPE	Rear-Front Milling	30	21	0	74.50	20.00	0.00	0.00		2026-12-08 10:08:09.052+00	15.50	465.00	25.00	20.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-08_Shift A (7AM-3:30PM)_Line 2_m1794806871203	2026-12-08	Shift A (7AM-3:30PM)	Line 2	5	m1794806871203	DUPLEX-98	R. Dhakate	item_nef_4_1795933833706	NEF-4-P-TYPE	Side-Rough-Milling	46	25	0	215.00	0.00	0.00	0.00		2026-12-08 10:08:09.052+00	10.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift A (7AM-3:30PM)_Line 1_m_102_1795076439589	2026-12-10	Shift A (7AM-3:30PM)	Line 1	1	m_102_1795076439589	WMW(V)-102	No Operater	item_4_s_p_1796373092462	4-S.Pp	Bottom-Rough-Milling	23	0	0	465.00	0.00	0.00	0.00		2026-12-10 10:45:42.824+00	20.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift A (7AM-3:30PM)_Line 1_m_64_1795076695494	2026-12-10	Shift A (7AM-3:30PM)	Line 1	9	m_64_1795076695494	R-D-64	No Operater	item_dhurve_1795946894523	Dhurve	Section KK	58	0	0	465.00	0.00	0.00	0.00		2026-12-10 10:52:35.148+00	8.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift A (7AM-3:30PM)_Line 2_m1794806845149	2026-12-10	Shift A (7AM-3:30PM)	Line 2	4	m1794806845149	AMS-14	N.meshram	item_nef_4_1795933833706	NEF-4-P-TYPE	Rear-Front Milling	30	23	0	43.00	10.00	45.00	0.00		2026-12-10 10:57:52.877+00	15.50	465.00	0.00	0.00	1	f	0.00	0.00	t	f	10.50	0.00	0.00	0.00
2026-12-10_Shift A (7AM-3:30PM)_Line 3_m_26_1796297637573	2026-12-10	Shift A (7AM-3:30PM)	Line 3	7	m_26_1796297637573	SANCO-26	S. Sangole	item_4_s_p_1796373092462	4-S.Pp	Side Finish Milling	16	10	0	130.00	30.00	0.00	0.00		2026-12-10 11:39:22.091+00	29.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	15.00	0.00	0.00	0.00
2026-12-10_Shift A (7AM-3:30PM)_Line 3_m_80_1796297660322	2026-12-10	Shift A (7AM-3:30PM)	Line 3	8	m_80_1796297660322	S.GRINDER	S.barde	item_5074_1796903563347	Ur	Griding	6	2	0	0.00	0.00	0.00	265.00		2026-12-10 11:54:28.548+00	70.00	465.00	60.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_Line 1_m_13_1795076473854	2026-12-11	Shift A (7AM-3:30PM)	Line 1	2	m_13_1795076473854	JIUH-YEH-13	No Operater	item_4_s_p_1796377218125	4-S.Pp	Top-Finish-Milling, Bottom-Rough-Milling, Injector, Valve Seat / Valve Guide	31	0	0	465.00	0.00	0.00	0.00		2026-12-11 02:23:35.933+00	15.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_Line 1_m_2_1795076496861	2026-12-11	Shift A (7AM-3:30PM)	Line 1	3	m_2_1795076496861	FEELER-2	No Operater	item_dhurve_1795947130622	Dhurve	Top rough Milling	46	0	0	0.00	0.00	0.00	0.00		2026-12-11 02:24:37.241+00	10.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_Line 1_m_97_1795076528245	2026-12-11	Shift A (7AM-3:30PM)	Line 1	4	m_97_1795076528245	DUPLEX-97	No Operater	item_a_4_1795151636759	A-4	OP-10 Turning, Side-Rough-Milling, VS\\V4, Injector, Top Rough Milling	0	0	0	465.00	0.00	0.00	0.00		2026-12-11 02:25:25.97+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_Line 1_m_45_1795076599362	2026-12-11	Shift A (7AM-3:30PM)	Line 1	5	m_45_1795076599362	WMW-45	No Operater	item_dhurve_1795947130622	Dhurve	Side Finish Milling	38	0	0	465.00	0.00	0.00	0.00		2026-12-11 02:25:57.563+00	12.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-15_Shift B (3:30PM-12AM)_Line 2_m1794806331493	2026-11-15	Shift B (3:30PM-12AM)	Line 2	1	m1794806331493	PRECITIC-99		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-19 07:53:20.329+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-15_Shift B (3:30PM-12AM)_Line 2_m1794806845149	2026-11-15	Shift B (3:30PM-12AM)	Line 2	4	m1794806845149	AMS-14		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-19 07:53:20.329+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift A (7AM-3:30PM)_Line 2_m1794807288800	2026-11-26	Shift A (7AM-3:30PM)	Line 2	8	m1794807288800	CCCP-131	A.Nurati	item_nef_4_1794912366297	NEF-4-P-TYPE	Top-Finish-Milling	38	27	0	101.00	0.00	0.00	0.00		2026-11-28 08:44:41.406+00	12.00	465.00	0.00	20.00	1	f	20.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-03_Shift A (7AM-3:30PM)_Line 2_m1794806766894	2026-12-03	Shift A (7AM-3:30PM)	Line 2	3	m1794806766894	TOPPER TT-760-18	N.Meshra	item_mef_t3_1795934249992	MEF TIER-III	Injector	30	23	0	0.00	43.50	0.00	0.00		2026-12-03 10:42:04.094+00	15.50	465.00	65.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-04_Shift A (7AM-3:30PM)_Line 2_m1794806992256	2026-12-04	Shift A (7AM-3:30PM)	Line 2	7	m1794806992256	MAKINO SLIM -38	No Operater	\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-04 10:28:40.62+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-05_Shift A (7AM-3:30PM)_Line 1_m_121_1795076644617	2026-12-05	Shift A (7AM-3:30PM)	Line 1	7	m_121_1795076644617	MAZAK-121	v.ukey	item_a_4_1795151636759	A-4	VS\\V4	2	1	0	0.00	0.00	0.00	0.00		2026-12-05 10:08:00.811+00	23.00	50.21	2.16	25.05	1	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-05_Shift A (7AM-3:30PM)_Line 1_m_121_1795076644617_r2	2026-12-05	Shift A (7AM-3:30PM)	Line 1	7	m_121_1795076644617	MAZAK-121	v.ukey	item_4_s_p_1796373092462	4-S.Pp	injector	11	5	0	0.00	0.00	0.00	0.00		2026-12-05 10:08:00.811+00	38.00	414.79	17.84	206.95	2	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-05_Shift A (7AM-3:30PM)_Line 1_m_121_1795076644617_r3	2026-12-05	Shift A (7AM-3:30PM)	Line 1	7	m_121_1795076644617	MAZAK-121	v.ukey	\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-05 10:08:00.811+00	0.00	0.00	0.00	0.00	3	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-05_Shift A (7AM-3:30PM)_Line 1_m_121_1795076644617_r4	2026-12-05	Shift A (7AM-3:30PM)	Line 1	7	m_121_1795076644617	MAZAK-121	v.ukey	\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-05 10:08:00.811+00	0.00	0.00	0.00	0.00	4	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-11-28_Shift B (3:30PM-12AM)_Line 2_m1794806331493	2026-11-28	Shift B (3:30PM-12AM)	Line 2	1	m1794806331493	PRECITIC-99	O.Sing	it_mef_t3_rear_frount_milling	MEF TIER-III	Bottom-Rough	58	23	0	281.00	0.00	0.00	0.00		2026-11-29 06:33:53.858+00	8.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift B (3:30PM-12AM)_Line 2_m1794806659468	2026-11-28	Shift B (3:30PM-12AM)	Line 2	2	m1794806659468	AGNI-108	T.Thakre	it_mef_t3_rear_frount_milling	MEF TIER-III	Dowel	48	30	0	30.00	0.00	0.00	0.00		2026-11-29 06:33:53.858+00	9.50	465.00	130.00	0.00	1	f	20.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift B (3:30PM-12AM)_Line 2_m1794806766894	2026-11-28	Shift B (3:30PM-12AM)	Line 2	3	m1794806766894	TOPPER TT-760-18	P Uikey	it_mef_t3_rear_frount_milling	MEF TIER-III	Injector	30	26	0	0.00	0.00	0.00	0.00		2026-11-29 06:33:53.859+00	15.50	465.00	62.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift B (3:30PM-12AM)_Line 2_m1794806845149	2026-11-28	Shift B (3:30PM-12AM)	Line 2	4	m1794806845149	AMS-14	R.Kargaokar	it_mef_t3_rear_frount_milling	MEF TIER-III	Rear & Frount-Milling	7	8	0	0.00	0.00	0.00	0.00		2026-11-29 06:33:53.859+00	15.50	115.00	0.00	0.00	1	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-11-28_Shift B (3:30PM-12AM)_Line 2_m1794806845149_r2	2026-11-28	Shift B (3:30PM-12AM)	Line 2	4	m1794806845149	AMS-14	R.Kargaokar	item_nef_4_1794912366297	NEF-4-P-TYPE	Rear-Front Milling	14	0	0	0.00	0.00	0.00	0.00		2026-11-29 06:33:53.859+00	25.00	350.00	30.00	311.00	2	f	0.00	0.00	t	t	0.00	0.00	0.00	0.00
2026-11-28_Shift B (3:30PM-12AM)_Line 2_m1794806871203	2026-11-28	Shift B (3:30PM-12AM)	Line 2	5	m1794806871203	DUPLEX-98	S.Undiryale	it_mef_t3_rear_frount_milling	MEF TIER-III	Side-Rough-Milling	46	25	0	185.00	0.00	0.00	0.00		2026-11-29 06:33:53.859+00	10.00	465.00	0.00	30.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift B (3:30PM-12AM)_Line 2_m1794807058599	2026-11-28	Shift B (3:30PM-12AM)	Line 2	10	m1794807058599	MAZAK-122	A.Shende	item_nef_4_1794912366297	NEF-4-P-TYPE	Top + Side Drilling	46	27	0	195.00	0.00	0.00	0.00		2026-11-29 06:33:53.859+00	10.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-06_Shift A (7AM-3:30PM)_Line 2_m1794807288800	2026-12-06	Shift A (7AM-3:30PM)	Line 2	8	m1794807288800	CCCP-131		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-06 07:34:18.237+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-08_Shift A (7AM-3:30PM)_Line 2_m1794806899884	2026-12-08	Shift A (7AM-3:30PM)	Line 2	6	m1794806899884	BFW(H)-62	D.Dongre	item_nef_4_1795933833706	NEF-4-P-TYPE	Side-Finish-Milling	33	18	0	193.00	0.00	0.00	0.00		2026-12-08 10:08:09.052+00	14.00	465.00	0.00	20.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift A (7AM-3:30PM)_Line 1_m_13_1795076473854	2026-12-10	Shift A (7AM-3:30PM)	Line 1	2	m_13_1795076473854	JIUH-YEH-13	B.Zagekar	item_4_s_p_1796373092462	4-S.Pp	Top-Finish-Milling, Bottom-Rough-Milling, Injector, Valve Seat / Valve Guide	31	9	0	280.00	0.00	0.00	0.00		2026-12-10 10:47:10.643+00	15.00	465.00	20.00	30.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-15_Shift A (7AM-3:30PM)_Line 2_m1794807288800	2026-11-15	Shift A (7AM-3:30PM)	Line 2	8	m1794807288800	CCCP-131	O.Sing	item_4_s_p_1795078105154	4-S.Pp	Top-Finish-Milling	23	15	0	165.00	0.00	0.00	0.00		2026-11-19 08:50:24.599+00	20.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-15_Shift B (3:30PM-12AM)_Line 2_m1794806871203	2026-11-15	Shift B (3:30PM-12AM)	Line 2	5	m1794806871203	DUPLEX-98	P.Gajbhiya	it_mef_t3_injector	MEF TIER-III	Side-Rough-Milling	46	13	0	0.00	0.00	0.00	210.00		2026-11-19 07:53:20.329+00	10.00	465.00	0.00	0.00	1	f	125.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-15_Shift A (7AM-3:30PM)_Line 2_m1794806766894	2026-11-15	Shift A (7AM-3:30PM)	Line 2	3	m1794806766894	TOPPER TT-760-18	N.Meshra	it_mef_t3_injector	MEF TIER-III	Injector	30	29	0	0.00	0.00	0.00	0.00		2026-11-19 08:50:24.599+00	15.50	465.00	15.50	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-15_Shift A (7AM-3:30PM)_Line 2_m1794806845149	2026-11-15	Shift A (7AM-3:30PM)	Line 2	4	m1794806845149	AMS-14	C.Shivankar	it_mef_t3_injector	MEF TIER-III	Rear & Frount-Milling	18	11	0	145.00	10.00	0.00	0.00		2026-11-19 08:50:24.599+00	25.00	465.00	25.00	10.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-15_Shift A (7AM-3:30PM)_Line 2_m1794806871203	2026-11-15	Shift A (7AM-3:30PM)	Line 2	5	m1794806871203	DUPLEX-98	R.Dhakate	it_mef_t3_injector	MEF TIER-III	Side-Rough-Milling	46	25	0	215.00	0.00	0.00	0.00		2026-11-19 08:50:24.599+00	10.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-15_Shift A (7AM-3:30PM)_Line 2_m1794806899884	2026-11-15	Shift A (7AM-3:30PM)	Line 2	6	m1794806899884	BFW(H)-62	S.Baisare	it_mef_t3_injector	MEF TIER-III	Side-Finish-Milling	33	28	0	73.00	0.00	0.00	0.00		2026-11-19 08:50:24.599+00	14.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-26_Shift A (7AM-3:30PM)_Line 2_m1794806659468	2026-11-26	Shift A (7AM-3:30PM)	Line 2	2	m1794806659468	AGNI-108	M. Dauriya	item_nef_4_1794912366297	NEF-4-P-TYPE	Dowel	48	32	0	85.00	0.00	0.00	0.00		2026-11-28 08:48:57.525+00	9.50	465.00	20.00	10.00	1	f	46.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-15_Shift B (3:30PM-12AM)_Line 2_m1794807288800	2026-11-15	Shift B (3:30PM-12AM)	Line 2	8	m1794807288800	CCCP-131	A.Bhandarker	item_nef_4_1794912366297	NEF-4-P-TYPE	Top-Finish-Milling	23	9	0	0.00	0.00	0.00	285.00		2026-11-19 07:53:20.329+00	20.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-15_Shift B (3:30PM-12AM)_Line 2_m1794807031457	2026-11-15	Shift B (3:30PM-12AM)	Line 2	9	m1794807031457	SUPERMAX-04		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-19 07:53:20.329+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-15_Shift B (3:30PM-12AM)_Line 2_m1794807058599	2026-11-15	Shift B (3:30PM-12AM)	Line 2	10	m1794807058599	MAZAK-122		\N			0	0	0	0.00	0.00	0.00	0.00		2026-11-19 07:53:20.329+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-15_Shift B (3:30PM-12AM)_Line 2_m1794807141176	2026-11-15	Shift B (3:30PM-12AM)	Line 2	12	m1794807141176	BFW-61		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-19 07:53:20.329+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift B (3:30PM-12AM)_Line 2_m1794807111190	2026-11-28	Shift B (3:30PM-12AM)	Line 2	11	m1794807111190	AGNI-109	P.Dandekar	item_nef_4_1795933833706	NEF-4-P-TYPE	Top-Operation	58	18	0	0.00	0.00	0.00	0.00		2026-11-29 06:33:53.859+00	8.00	465.00	321.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-03_Shift A (7AM-3:30PM)_Line 2_m1794806845149	2026-12-03	Shift A (7AM-3:30PM)	Line 2	4	m1794806845149	AMS-14	C.Shivankar	item_mef_t3_1795934249992	MEF TIER-III	Rear & Frount-Milling	18	16	0	0.00	0.00	0.00	0.00		2026-12-03 10:42:04.094+00	25.00	465.00	65.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-03_Shift A (7AM-3:30PM)_Line 2_m1794806871203	2026-12-03	Shift A (7AM-3:30PM)	Line 2	5	m1794806871203	DUPLEX-98	R.Dhakate	item_mef_t3_1795934249992	MEF TIER-III	Side-Rough-Milling	46	19	0	190.00	40.00	0.00	0.00		2026-12-03 10:42:04.094+00	10.00	465.00	45.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-15_Shift C (12AM-7AM)_Line 2_m1794806331493_r2	2026-11-15	Shift C (12AM-7AM)	Line 2	1	m1794806331493	PRECITIC-99	Jivan	item_nef_4_1794912366297	NEF-4-P-TYPE	Bottom-Rough	13	13	0	0.00	0.00	0.00	0.00		2026-11-19 08:38:12.082+00	8.00	375.00	0.00	23.00	2	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-04_Shift A (7AM-3:30PM)_Line 2_m1794807288800	2026-12-04	Shift A (7AM-3:30PM)	Line 2	8	m1794807288800	CCCP-131	No Operater	\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-04 10:29:09.485+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-05_Shift A (7AM-3:30PM)_Line 1_m_128_1795076674244	2026-12-05	Shift A (7AM-3:30PM)	Line 1	8	m_128_1795076674244	MAKENO-128	A.Shreerame	item_4_s_p_1796373092462	4-S.Pp	Valve Seat / Valve Guide	24	1	0	0.00	0.00	0.00	0.00		2026-12-05 10:08:29.773+00	19.00	465.00	0.00	446.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-06_Shift A (7AM-3:30PM)_Line 2_m1794807031457	2026-12-06	Shift A (7AM-3:30PM)	Line 2	9	m1794807031457	SUPERMAX-04		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-06 07:34:31.321+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-08_Shift A (7AM-3:30PM)_Line 2_m1794806992256	2026-12-08	Shift A (7AM-3:30PM)	Line 2	7	m1794806992256	MAKINO SLIM -38		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-08 10:08:09.052+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-15_Shift B (3:30PM-12AM)_Line 2_m1794806899884	2026-11-15	Shift B (3:30PM-12AM)	Line 2	6	m1794806899884	BFW(H)-62	P.Gajbhiya	it_mef_t3_injector	MEF TIER-III	Side-Finish-Milling	33	16	0	0.00	0.00	0.00	210.00		2026-11-19 07:53:20.329+00	14.00	465.00	0.00	0.00	1	f	31.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift A (7AM-3:30PM)_Line 1_m_2_1795076496861	2026-12-10	Shift A (7AM-3:30PM)	Line 1	3	m_2_1795076496861	FEELER-2	No Operater	item_dhurve_1795946894523	Dhurve	Top rough Milling	46	0	0	0.00	0.00	0.00	0.00		2026-12-10 10:48:04.877+00	10.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift A (7AM-3:30PM)_Line 2_m1794806659468	2026-12-10	Shift A (7AM-3:30PM)	Line 2	2	m1794806659468	AGNI-108	V.Baymore	item_nef_4_1795933833706	NEF-4-P-TYPE	Dowel	29	19	0	0.00	40.00	0.00	0.00		2026-12-10 10:52:46.749+00	16.00	465.00	100.00	0.00	1	f	0.00	0.00	t	f	21.00	0.00	0.00	0.00
2026-12-10_Shift A (7AM-3:30PM)_Line 2_m1794806659468_r2	2026-12-10	Shift A (7AM-3:30PM)	Line 2	2	m1794806659468	AGNI-108	V.Baymore	item_mef_tier_iii_1794807910521	MEF TIER-III	Dowel	0	0	0	0.00	0.00	0.00	0.00		2026-12-10 10:52:46.749+00	9.50	0.00	0.00	0.00	2	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-11-15_Shift B (3:30PM-12AM)_Line 2_m1794807111190	2026-11-15	Shift B (3:30PM-12AM)	Line 2	11	m1794807111190	AGNI-109	O.giri	it_mef_t3_injector	MEF TIER-III	Top-Operation	58	19	0	256.00	0.00	0.00	0.00		2026-11-19 07:53:20.329+00	8.00	465.00	57.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift A (7AM-3:30PM)_Line 2_m1794806871203	2026-12-10	Shift A (7AM-3:30PM)	Line 2	5	m1794806871203	DUPLEX-98	S. Bitlaye	item_nef_4_1795933833706	NEF-4-P-TYPE	Side-Rough-Milling	46	23	0	215.00	0.00	20.00	0.00		2026-12-10 11:00:04.492+00	10.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-15_Shift C (12AM-7AM)_Line 2_m1794806331493	2026-11-15	Shift C (12AM-7AM)	Line 2	1	m1794806331493	PRECITIC-99	Jivan	it_mef_t3_injector	MEF TIER-III	Bottom-Rough	31	26	0	0.00	0.00	0.00	0.00		2026-11-19 08:38:12.081+00	8.00	375.00	0.00	40.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-15_Shift C (12AM-7AM)_Line 2_m1794806659468	2026-11-15	Shift C (12AM-7AM)	Line 2	2	m1794806659468	AGNI-108	Saehin	it_mef_t3_injector	MEF TIER-III	Dowel	23	21	0	0.00	0.00	0.00	0.00		2026-11-19 08:38:12.082+00	16.00	375.00	20.00	19.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-15_Shift C (12AM-7AM)_Line 2_m1794806766894	2026-11-15	Shift C (12AM-7AM)	Line 2	3	m1794806766894	TOPPER TT-760-18	R.shekh	it_mef_t3_injector	MEF TIER-III	Injector	24	23	0	0.00	0.00	0.00	0.00		2026-11-19 08:38:12.082+00	15.50	375.00	18.50	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-15_Shift C (12AM-7AM)_Line 2_m1794806845149	2026-11-15	Shift C (12AM-7AM)	Line 2	4	m1794806845149	AMS-14	P.Gajbhiya	it_mef_t3_injector	MEF TIER-III	Rear & Frount-Milling	15	13	0	0.00	25.00	0.00	0.00		2026-11-19 08:38:12.082+00	25.00	375.00	25.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-15_Shift C (12AM-7AM)_Line 2_m1794806871203	2026-11-15	Shift C (12AM-7AM)	Line 2	5	m1794806871203	DUPLEX-98	Rohit	it_mef_t3_injector	MEF TIER-III	Side-Rough-Milling	37	27	0	105.00	0.00	0.00	0.00		2026-11-19 08:38:12.082+00	10.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-15_Shift C (12AM-7AM)_Line 2_m1794806899884	2026-11-15	Shift C (12AM-7AM)	Line 2	6	m1794806899884	BFW(H)-62	Arun	it_mef_t3_injector	MEF TIER-III	Side-Finish-Milling	26	26	0	0.00	0.00	0.00	0.00		2026-11-19 08:38:12.082+00	14.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-14_Shift A (7AM-3:30PM)_Line 2_m1794807058599	2026-11-14	Shift A (7AM-3:30PM)	Line 2	10	m1794807058599	MAZAK-122		\N			0	0	0	0.00	0.00	0.00	0.00		2026-11-19 08:49:12.943+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift A (7AM-3:30PM)_Line 1_m_97_1795076528245	2026-12-10	Shift A (7AM-3:30PM)	Line 1	4	m_97_1795076528245	DUPLEX-97	No Operater	item_dhurve_1795946894523	Dhurve	Side Rough Milling	46	0	0	465.00	0.00	0.00	0.00		2026-12-10 10:48:31.046+00	10.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift A (7AM-3:30PM)_Line 1_m_129_1795076715163	2026-12-10	Shift A (7AM-3:30PM)	Line 1	10	m_129_1795076715163	MEKENO-129	No Operater	item_nef_4_1795933833706	NEF-4-P-TYPE	Valve saet / Valve Guide + Side Welch Plug	24	0	0	0.00	0.00	0.00	0.00		2026-12-10 10:53:20.088+00	19.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift A (7AM-3:30PM)_Line 1_m_13_1795076473854	2026-11-28	Shift A (7AM-3:30PM)	Line 1	2	m_13_1795076473854	JIUH-YEH-13	A.Nourati	item_dhurve_1795862671016	Dhurve	Top Finish Milling	38	19	0	237.00	0.00	0.00	0.00		2026-11-28 11:14:03.443+00	12.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift A (7AM-3:30PM)_Line 2_m1794806331493	2026-11-16	Shift A (7AM-3:30PM)	Line 2	1	m1794806331493	PRECITIC-99	S.Thakre	item_nef_4_1794912366297	NEF-4-P-TYPE	Bottom-Rough	58	45	0	45.00	0.00	30.00	0.00	just did	2026-11-19 09:09:40.693+00	8.00	465.00	0.00	30.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift B (3:30PM-12AM)_Line 2_m1794807141176	2026-11-28	Shift B (3:30PM-12AM)	Line 2	12	m1794807141176	BFW-61		item_nef_4_1795933833706	NEF-4-P-TYPE	Bottom-Finish-Milling	58	23	0	220.00	60.00	0.00	0.00		2026-11-29 06:33:53.859+00	8.00	465.00	0.00	0.00	1	f	1.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift A (7AM-3:30PM)_Line 2_m1794806659468_r2	2026-11-16	Shift A (7AM-3:30PM)	Line 2	2	m1794806659468	AGNI-108	T.Thakre	item_nef_4_1794912366297	NEF-4-P-TYPE	Dowel	14	14	0	0.00	8.50	0.00	0.00		2026-11-19 09:09:40.694+00	16.00	465.00	20.00	10.00	2	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-03_Shift A (7AM-3:30PM)_Line 2_m1794806899884	2026-12-03	Shift A (7AM-3:30PM)	Line 2	6	m1794806899884	BFW(H)-62	S.Baisare	item_mef_t3_1795934249992	MEF TIER-III	Side-Finish-Milling	33	19	0	154.00	0.00	0.00	0.00		2026-12-03 10:46:46.487+00	14.00	465.00	45.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-04_Shift A (7AM-3:30PM)_Line 2_m1794807031457	2026-12-04	Shift A (7AM-3:30PM)	Line 2	9	m1794807031457	SUPERMAX-04	No Operater	\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-04 10:29:46.113+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-05_Shift A (7AM-3:30PM)_Line 1_m_106_1795076738876	2026-12-05	Shift A (7AM-3:30PM)	Line 1	11	m_106_1795076738876	BFW-106	P.Dandekar	it_mef_t3_bottom_finish	MEF TIER-III	Rear-Front-Side-Finish-milling	17	15	0	16.07	0.00	0.00	0.00		2026-12-05 10:09:44.447+00	18.00	298.93	0.00	0.00	1	f	12.86	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-05_Shift A (7AM-3:30PM)_Line 1_m_106_1795076738876_r2	2026-12-05	Shift A (7AM-3:30PM)	Line 1	11	m_106_1795076738876	BFW-106	P.Dandekar	item_vst_1796462751698	vstr	third setup	1	1	0	8.93	0.00	0.00	0.00		2026-12-05 10:09:44.447+00	150.00	166.07	0.00	0.00	2	f	7.14	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-10_Shift A (7AM-3:30PM)_Line 2_m1794806899884	2026-12-10	Shift A (7AM-3:30PM)	Line 2	6	m1794806899884	BFW(H)-62	C.Shivankar	item_nef_4_1795933833706	NEF-4-P-TYPE	Side-Finish-Milling	33	9	0	40.00	0.00	0.00	0.00		2026-12-10 11:02:18.819+00	14.00	465.00	299.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-06_Shift A (7AM-3:30PM)_Line 1_m_102_1795076439589	2026-12-06	Shift A (7AM-3:30PM)	Line 1	1	m_102_1795076439589	WMW(V)-102	No Operater	item_4_s_p_1796373092462	4-S.Pp	top rough milling	38	0	0	465.00	0.00	0.00	0.00		2026-12-06 09:54:15.905+00	12.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-08_Shift A (7AM-3:30PM)_Line 2_m1794807288800	2026-12-08	Shift A (7AM-3:30PM)	Line 2	8	m1794807288800	CCCP-131		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-08 10:08:09.052+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift A (7AM-3:30PM)_Line 2_m1794807111190	2026-12-10	Shift A (7AM-3:30PM)	Line 2	11	m1794807111190	AGNI-109	T. Rathod	item_nef_4_1795933833706	NEF-4-P-TYPE	Top-Operation	58	4	0	383.00	0.00	0.00	0.00		2026-12-10 11:07:29.792+00	8.00	465.00	50.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift B (3:30PM-12AM)_Line 2_m1794806871203_r2	2026-11-16	Shift B (3:30PM-12AM)	Line 2	5	m1794806871203	DUPLEX-98	Rohit	item_nef_4_1794912366297	NEF-4-P-TYPE	Side-Rough-Milling	41	10	0	0.00	0.00	0.00	315.00		2026-11-19 09:27:32.093+00	10.00	465.00	0.00	0.00	2	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift B (3:30PM-12AM)_Line 2_m1794806899884_r2	2026-11-16	Shift B (3:30PM-12AM)	Line 2	6	m1794806899884	BFW(H)-62	Mauer	item_nef_4_1794912366297	NEF-4-P-TYPE	Side-Finish-Milling	28	10	0	0.00	0.00	0.00	255.00		2026-11-19 09:27:32.093+00	14.00	465.00	0.00	0.00	2	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift C (12AM-7AM)_Line 2_m1794806331493	2026-11-16	Shift C (12AM-7AM)	Line 2	1	m1794806331493	PRECITIC-99	Jivan	item_nef_4_1794912366297	NEF-4-P-TYPE	Bottom-Rough	46	41	0	0.00	0.00	0.00	0.00		2026-11-19 09:41:00.488+00	8.00	375.00	0.00	47.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift B (3:30PM-12AM)_Line 2_m1794806845149_r2	2026-11-16	Shift B (3:30PM-12AM)	Line 2	4	m1794806845149	AMS-14	R.Umare	item_nef_4_1794912366297	NEF-4-P-TYPE	Rear-Front Milling	18	18	0	0.00	0.00	0.00	0.00		2026-11-19 09:27:32.093+00	15.50	465.00	0.00	0.00	2	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift B (3:30PM-12AM)_Line 2_m1794806766894_r2	2026-11-16	Shift B (3:30PM-12AM)	Line 2	3	m1794806766894	TOPPER TT-760-18	S.Masram	item_nef_4_1794912366297	NEF-4-P-TYPE	Injector	19	19	0	0.00	0.00	0.00	0.00		2026-11-19 09:27:32.093+00	15.50	465.00	0.00	0.00	2	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift A (7AM-3:30PM)_Line 3_m_1200_1796297541363	2026-12-10	Shift A (7AM-3:30PM)	Line 3	3	m_1200_1796297541363	FEELAR-1200	S.barde	item_4_s_p_1796378732207	4-S.Pp	Bottom Dowel	38	12	0	0.00	0.00	0.00	321.00		2026-12-10 11:26:06.411+00	12.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-14_Shift A (7AM-3:30PM)_Line 2_m1794807111190	2026-11-14	Shift A (7AM-3:30PM)	Line 2	11	m1794807111190	AGNI-109	S.Khangare	it_mef_t3_injector	MEF TIER-III	Top-Operation	58	19	0	256.00	0.00	0.00	0.00		2026-11-19 08:49:12.943+00	8.00	465.00	57.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift A (7AM-3:30PM)_Line 3_m_114_1796297676971	2026-12-10	Shift A (7AM-3:30PM)	Line 3	9	m_114_1796297676971	SERDI-114	No Operater	\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-10 11:48:18.979+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift C (12AM-7AM)_Line 1_m_45_1795076599362	2026-12-11	Shift C (12AM-7AM)	Line 1	5	m_45_1795076599362	WMW-45		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-12 01:39:10.273+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift C (12AM-7AM)_Line 2_m1794806659468	2026-11-16	Shift C (12AM-7AM)	Line 2	2	m1794806659468	AGNI-108	Saehin	item_nef_4_1794912366297	NEF-4-P-TYPE	Dowel	4	4	0	0.00	0.00	0.00	0.00		2026-11-19 09:41:00.488+00	16.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift C (12AM-7AM)_Line 2_m1794806659468_r2	2026-11-16	Shift C (12AM-7AM)	Line 2	2	m1794806659468	AGNI-108	Saehin	item_nef_4_1794912366297	NEF-4-P-TYPE	Dowel	38	27	0	0.00	23.00	0.00	0.00		2026-11-19 09:41:00.488+00	9.00	375.00	45.00	0.00	2	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift C (12AM-7AM)_Line 2_m1794806766894	2026-11-16	Shift C (12AM-7AM)	Line 2	3	m1794806766894	TOPPER TT-760-18	R.shekh	item_nef_4_1794912366297	NEF-4-P-TYPE	Injector	24	22	0	14.00	0.00	0.00	0.00		2026-11-19 09:41:00.488+00	15.50	375.00	20.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift C (12AM-7AM)_Line 2_m1794806845149	2026-11-16	Shift C (12AM-7AM)	Line 2	4	m1794806845149	AMS-14	P.Gajbhiya	item_nef_4_1794912366297	NEF-4-P-TYPE	Rear-Front Milling	24	19	0	0.00	45.50	0.00	0.00		2026-11-19 09:41:00.488+00	15.50	375.00	25.00	10.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift C (12AM-7AM)_Line 2_m1794806871203	2026-11-16	Shift C (12AM-7AM)	Line 2	5	m1794806871203	DUPLEX-98	Rohit	item_nef_4_1794912366297	NEF-4-P-TYPE	Side-Rough-Milling	37	24	0	135.00	0.00	0.00	0.00		2026-11-19 09:41:00.488+00	10.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift C (12AM-7AM)_Line 2_m1794806899884	2026-11-16	Shift C (12AM-7AM)	Line 2	6	m1794806899884	BFW(H)-62	Arun	item_nef_4_1794912366297	NEF-4-P-TYPE	Side-Finish-Milling	26	24	0	39.00	0.00	0.00	0.00		2026-11-19 09:41:00.489+00	14.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-03_Shift A (7AM-3:30PM)_Line 2_m1794807031457	2026-12-03	Shift A (7AM-3:30PM)	Line 2	9	m1794807031457	SUPERMAX-04	R.Kargaokar	item_mef_t3_1795934249992	MEF TIER-III	Injector	24	5	0	0.00	150.00	0.00	0.00		2026-12-03 10:49:25.362+00	19.00	465.00	165.00	55.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-05_Shift A (7AM-3:30PM)_Line 1_m_2_1795076496861	2026-12-05	Shift A (7AM-3:30PM)	Line 1	3	m_2_1795076496861	FEELER-2		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-05 08:25:02.748+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift A (7AM-3:30PM)_Line 1_m_31_1795076621316	2026-11-28	Shift A (7AM-3:30PM)	Line 1	6	m_31_1795076621316	MWM-31	P Dongare	item_nef_4_1794912366297	NEF-4-P-TYPE	Side-Finish-Milling	38	20	0	60.00	0.00	0.00	0.00		2026-11-28 11:14:03.443+00	12.00	465.00	0.00	165.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift C (12AM-7AM)_Line 2_m1794807111190	2026-11-16	Shift C (12AM-7AM)	Line 2	11	m1794807111190	AGNI-109	Sagar	item_nef_4_1794912366297	NEF-4-P-TYPE	Top-Operation	28	3	0	144.00	0.00	0.00	0.00		2026-11-19 09:41:00.489+00	8.00	375.00	63.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift C (12AM-7AM)_Line 2_m1794807141176	2026-11-16	Shift C (12AM-7AM)	Line 2	12	m1794807141176	BFW-61	Nivarati	item_nef_4_1794912366297	NEF-4-P-TYPE	Dowel	45	2	0	144.00	0.00	0.00	0.00		2026-11-19 09:41:00.489+00	8.00	375.00	63.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-05_Shift A (7AM-3:30PM)_Line 1_m_102_1795076439589	2026-12-05	Shift A (7AM-3:30PM)	Line 1	1	m_102_1795076439589	WMW(V)-102	S.Baisare	item_4_s_p_1796373092462	4-S.Pp	top rough milling	38	17	0	261.00	0.00	0.00	0.00		2026-12-05 10:11:15.874+00	12.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift C (12AM-7AM)_Line 2_m1794806331493	2026-11-28	Shift C (12AM-7AM)	Line 2	1	m1794806331493	PRECITIC-99	D.Dongre	it_mef_t3_side_finish_milling	MEF TIER-III	Bottom-Rough	46	30	0	135.00	0.00	0.00	0.00		2026-11-29 07:41:04.438+00	8.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-17_Shift B (3:30PM-12AM)_Line 2_m1794806845149	2026-11-17	Shift B (3:30PM-12AM)	Line 2	4	m1794806845149	AMS-14	Prajapati	item_nef_4_1794912366297	NEF-4-P-TYPE	Rear-Front Milling	30	26	0	0.00	10.00	0.00	0.00		2026-11-19 10:08:56.203+00	15.50	465.00	27.00	25.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-17_Shift B (3:30PM-12AM)_Line 2_m1794806871203	2026-11-17	Shift B (3:30PM-12AM)	Line 2	5	m1794806871203	DUPLEX-98	Rohit	item_nef_4_1794912366297	NEF-4-P-TYPE	Side-Rough-Milling	46	26	0	205.00	0.00	0.00	0.00		2026-11-19 10:08:56.203+00	10.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-17_Shift B (3:30PM-12AM)_Line 2_m1794806899884	2026-11-17	Shift B (3:30PM-12AM)	Line 2	6	m1794806899884	BFW(H)-62	H.Misal	item_nef_4_1794912366297	NEF-4-P-TYPE	Side-Finish-Milling	33	26	0	101.00	0.00	0.00	0.00		2026-11-19 10:08:56.203+00	14.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-06_Shift A (7AM-3:30PM)_Line 1_m_13_1795076473854	2026-12-06	Shift A (7AM-3:30PM)	Line 1	2	m_13_1795076473854	JIUH-YEH-13	S.Undiryale	item_4_s_p_1796373092462	4-S.Pp	Top-Finish-Milling, Bottom-Rough-Milling, Injector, Valve Seat / Valve Guide	31	0	0	465.00	0.00	0.00	0.00		2026-12-06 09:54:15.905+00	15.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-08_Shift A (7AM-3:30PM)_Line 2_m1794807031457	2026-12-08	Shift A (7AM-3:30PM)	Line 2	9	m1794807031457	SUPERMAX-04		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-08 10:08:09.052+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift A (7AM-3:30PM)_Line 1_m_45_1795076599362	2026-12-10	Shift A (7AM-3:30PM)	Line 1	5	m_45_1795076599362	WMW-45	No Operater	item_dhurve_1795946894523	Dhurve	Side Finish Milling	38	0	0	465.00	0.00	0.00	0.00		2026-12-10 10:49:16.884+00	12.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift A (7AM-3:30PM)_Line 2_m1794806331493	2026-12-10	Shift A (7AM-3:30PM)	Line 2	1	m1794806331493	PRECITIC-99	N.Dange	item_nef_4_1795933833706	NEF-4-P-TYPE	Bottom-Rough	58	28	0	181.00	0.00	0.00	0.00		2026-12-10 10:49:19.882+00	8.00	465.00	20.00	0.00	1	f	0.00	0.00	f	f	40.00	0.00	0.00	0.00
2026-11-17_Shift B (3:30PM-12AM)_Line 2_m1794807111190	2026-11-17	Shift B (3:30PM-12AM)	Line 2	11	m1794807111190	AGNI-109	V.Bayman & P.Gajbhiye	item_nef_4_1794912366297	NEF-4-P-TYPE	Top-Operation	58	22	0	13.00	0.00	0.00	210.00		2026-11-19 10:08:56.204+00	8.00	465.00	66.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-17_Shift B (3:30PM-12AM)_Line 2_m1794807141176	2026-11-17	Shift B (3:30PM-12AM)	Line 2	12	m1794807141176	BFW-61	Akshay & Chikhate	item_nef_4_1794912366297	NEF-4-P-TYPE	Bottom-Finish-Milling	58	17	0	60.00	0.00	0.00	269.00		2026-11-19 10:08:56.204+00	8.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-17_Shift B (3:30PM-12AM)_Line 2_m1794806766894	2026-11-17	Shift B (3:30PM-12AM)	Line 2	3	m1794806766894	TOPPER TT-760-18	S.Masram	item_nef_4_1794912366297	NEF-4-P-TYPE	Injector	30	27	0	0.00	0.00	0.00	0.00		2026-11-19 10:08:56.203+00	15.50	465.00	46.50	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift A (7AM-3:30PM)_Line 2_m1794806766894	2026-12-10	Shift A (7AM-3:30PM)	Line 2	3	m1794806766894	TOPPER TT-760-18	S.Masram	item_nef_4_1795933833706	NEF-4-P-TYPE	Injector	30	18	0	86.00	50.00	0.00	0.00		2026-12-10 10:54:12.067+00	15.50	465.00	40.00	0.00	1	f	0.00	0.00	f	f	10.00	0.00	0.00	0.00
2026-11-28_Shift C (12AM-7AM)_Line 2_m1794806766894	2026-11-28	Shift C (12AM-7AM)	Line 2	3	m1794806766894	TOPPER TT-760-18	S.Masram	it_mef_t3_side_finish_milling	MEF TIER-III	Injector	24	20	0	0.00	10.00	0.00	0.00		2026-11-29 07:41:04.438+00	15.50	375.00	40.00	15.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-17_Shift C (12AM-7AM)_Line 2_m1794806766894	2026-11-17	Shift C (12AM-7AM)	Line 2	3	m1794806766894	TOPPER TT-760-18	R.shekh	item_nef_4_1794912366297	NEF-4-P-TYPE	Injector	17	11	0	0.00	26.00	0.00	0.00		2026-11-19 10:19:10.335+00	15.50	375.00	20.00	50.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-03_Shift A (7AM-3:30PM)_Line 2_m1794807111190	2026-12-03	Shift A (7AM-3:30PM)	Line 2	11	m1794807111190	AGNI-109	A.Shende	item_mef_t3_1795934249992	MEF TIER-III	Top-Operation	58	16	0	0.00	30.00	0.00	0.00		2026-12-03 10:55:57.189+00	8.00	465.00	243.00	10.00	1	f	54.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-17_Shift C (12AM-7AM)_Line 2_m1794806845149	2026-11-17	Shift C (12AM-7AM)	Line 2	4	m1794806845149	AMS-14	snambharkar	item_nef_4_1794912366297	NEF-4-P-TYPE	Rear-Front Milling	20	17	0	0.00	21.50	0.00	0.00		2026-11-19 10:19:10.335+00	15.50	375.00	25.00	15.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift A (7AM-3:30PM)_Line 1_m_121_1795076644617	2026-11-28	Shift A (7AM-3:30PM)	Line 1	7	m_121_1795076644617	MAZAK-121	Saehin	item_4_s_p_1795078105154	4-S.Pp	Injector	12	3	0	0.00	0.00	0.00	0.00		2026-11-28 11:14:03.443+00	38.00	465.00	351.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-17_Shift C (12AM-7AM)_Line 2_m1794806871203	2026-11-17	Shift C (12AM-7AM)	Line 2	5	m1794806871203	DUPLEX-98	Rohit	item_nef_4_1794912366297	NEF-4-P-TYPE	Side-Rough-Milling	37	18	0	175.00	0.00	0.00	0.00		2026-11-19 10:19:10.335+00	10.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-17_Shift C (12AM-7AM)_Line 2_m1794806899884	2026-11-17	Shift C (12AM-7AM)	Line 2	6	m1794806899884	BFW(H)-62	P.Gajbhiya	item_nef_4_1794912366297	NEF-4-P-TYPE	Side-Finish-Milling	26	5	0	0.00	0.00	0.00	0.00		2026-11-19 10:19:10.335+00	14.00	375.00	305.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-05_Shift A (7AM-3:30PM)_Line 1_m_97_1795076528245	2026-12-05	Shift A (7AM-3:30PM)	Line 1	4	m_97_1795076528245	DUPLEX-97		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-05 08:25:24.092+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-05_Shift A (7AM-3:30PM)_Line 2_m1794806331493	2026-12-05	Shift A (7AM-3:30PM)	Line 2	1	m1794806331493	PRECITIC-99	H.Sawane	it_mef_t3_bottom_finish	MEF TIER-III	Bottom-Rough	58	35	0	165.00	0.00	0.00	0.00		2026-12-05 10:12:24.884+00	8.00	465.00	0.00	20.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-17_Shift C (12AM-7AM)_Line 2_m1794807111190	2026-11-17	Shift C (12AM-7AM)	Line 2	11	m1794807111190	AGNI-109	Mukesh	item_nef_4_1794912366297	NEF-4-P-TYPE	Top-Operation	46	21	0	99.00	0.00	0.00	0.00		2026-11-19 10:19:10.335+00	8.00	375.00	108.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-17_Shift C (12AM-7AM)_Line 2_m1794807141176	2026-11-17	Shift C (12AM-7AM)	Line 2	12	m1794807141176	BFW-61	Nivarati	item_nef_4_1794912366297	NEF-4-P-TYPE	Bottom-Finish-Milling	46	26	0	59.00	0.00	0.00	0.00		2026-11-19 10:19:10.335+00	8.00	375.00	78.00	30.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift A (7AM-3:30PM)_Line 1_m_31_1795076621316	2026-12-10	Shift A (7AM-3:30PM)	Line 1	6	m_31_1795076621316	MWM-31	S.Khangare	item_nef_4_1795933833706	NEF-4-P-TYPE	Side-Finish-Milling	38	12	0	271.00	0.00	0.00	0.00		2026-12-10 10:50:26.916+00	12.00	465.00	20.00	30.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift A (7AM-3:30PM)_Line 1_m_106_1795076738876	2026-12-10	Shift A (7AM-3:30PM)	Line 1	11	m_106_1795076738876	BFW-106	S.Prajapati	item_vst_1796462751698	vstr	third setup	3	2	0	0.00	20.00	0.00	0.00		2026-12-10 10:55:53.351+00	150.00	465.00	40.00	50.00	1	f	55.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-10_Shift A (7AM-3:30PM)_Line 1_m_106_1795076738876_r2	2026-12-10	Shift A (7AM-3:30PM)	Line 1	11	m_106_1795076738876	BFW-106	S.Prajapati	item_nef_4_1795933833706	NEF-4-P-TYPE	Rear-Front Milling	0	0	0	0.00	0.00	0.00	0.00		2026-12-10 10:55:53.351+00	14.00	0.00	0.00	0.00	2	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-11-28_Shift C (12AM-7AM)_Line 2_m1794806659468	2026-11-28	Shift C (12AM-7AM)	Line 2	2	m1794806659468	AGNI-108	V.Baymore	it_mef_t3_side_finish_milling	MEF TIER-III	Dowel	27	22	0	0.00	0.00	0.00	0.00		2026-11-29 07:41:04.438+00	9.50	256.97	41.11	0.00	1	f	6.85	0.00	t	f	0.00	0.00	0.00	0.00
2026-11-28_Shift C (12AM-7AM)_Line 2_m1794806659468_r2	2026-11-28	Shift C (12AM-7AM)	Line 2	2	m1794806659468	AGNI-108	V.Baymore	it_mef_t3_side_finish_milling	MEF TIER-III	Dowel + MB	7	6	0	0.00	0.00	0.00	0.00		2026-11-29 07:41:04.438+00	16.00	118.03	18.89	0.00	2	f	3.15	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-10_Shift A (7AM-3:30PM)_Line 2_m1794806992256	2026-12-10	Shift A (7AM-3:30PM)	Line 2	7	m1794806992256	MAKINO SLIM -38		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-10 11:03:31.047+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-06_Shift A (7AM-3:30PM)_Line 1_m_2_1795076496861	2026-12-06	Shift A (7AM-3:30PM)	Line 1	3	m_2_1795076496861	FEELER-2		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-06 09:54:15.905+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-08_Shift A (7AM-3:30PM)_Line 2_m1794807058599	2026-12-08	Shift A (7AM-3:30PM)	Line 2	10	m1794807058599	MAZAK-122	s.wasnik	item_nef_4_1795933833706	NEF-4-P-TYPE	Top + Side Drilling	34	23	0	154.50	0.00	0.00	0.00		2026-12-08 10:08:09.052+00	13.50	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift A (7AM-3:30PM)_Line 2_m1794807141176	2026-12-10	Shift A (7AM-3:30PM)	Line 2	12	m1794807141176	BFW-61	H.Misal	item_nef_4_1795933833706	NEF-4-P-TYPE	Bottom-Finish-Milling	58	5	0	410.00	0.00	0.00	0.00		2026-12-10 11:08:44.408+00	8.00	465.00	15.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-14_Shift A (7AM-3:30PM)_Line 2_m1794807288800	2026-11-14	Shift A (7AM-3:30PM)	Line 2	8	m1794807288800	CCCP-131	O.Sing	item_4_s_p_1795078105154	4-S.Pp	Top-Finish-Milling	23	15	4	0.00	0.00	0.00	0.00		2026-11-19 08:49:12.943+00	20.00	465.00	100.00	65.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift A (7AM-3:30PM)_Line 2_m1794807288800	2026-11-16	Shift A (7AM-3:30PM)	Line 2	8	m1794807288800	CCCP-131	O.Sing	item_4_s_p_1795078105154	4-S.Pp	Top-Finish-Milling	23	17	0	95.00	0.00	30.00	0.00		2026-11-19 09:09:40.694+00	20.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift A (7AM-3:30PM)_Line 3_m_21_1796297591740	2026-12-10	Shift A (7AM-3:30PM)	Line 3	4	m_21_1796297591740	SANCO-21	S. Sahare	item_4_s_p_1796378732207	4-S.Pp	injector pad mill	27	7	0	346.00	0.00	0.00	0.00		2026-12-10 11:27:27.356+00	17.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift A (7AM-3:30PM)_Line 3_m_22_1796297609210	2026-12-10	Shift A (7AM-3:30PM)	Line 3	5	m_22_1796297609210	SANCO-22	No Operater	\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-10 11:27:52.659+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-17_Shift B (3:30PM-12AM)_Line 2_m1794806659468	2026-11-17	Shift B (3:30PM-12AM)	Line 2	2	m1794806659468	AGNI-108	V.Baymore	item_nef_4_1794912366297	NEF-4-P-TYPE	Dowel	10	9	0	0.00	0.00	0.00	0.00		2026-11-19 10:08:56.203+00	16.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift B (3:30PM-12AM)_Line 2_m1794807031457	2026-11-16	Shift B (3:30PM-12AM)	Line 2	9	m1794807031457	SUPERMAX-04		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-19 09:27:32.093+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift B (3:30PM-12AM)_Line 2_m1794807058599	2026-11-16	Shift B (3:30PM-12AM)	Line 2	10	m1794807058599	MAZAK-122		\N			0	0	0	0.00	0.00	0.00	0.00		2026-11-19 09:27:32.093+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-05_Shift A (7AM-3:30PM)_Line 1_m_45_1795076599362	2026-12-05	Shift A (7AM-3:30PM)	Line 1	5	m_45_1795076599362	WMW-45		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-05 08:25:41.101+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift C (12AM-7AM)_Line 2_m1794806845149	2026-11-28	Shift C (12AM-7AM)	Line 2	4	m1794806845149	AMS-14	S.Prajapati	it_mef_t3_side_finish_milling	MEF TIER-III	Rear & Frount-Milling	15	13	0	0.00	10.00	0.00	0.00		2026-11-29 07:41:04.438+00	25.00	375.00	25.00	10.00	1	f	5.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift A (7AM-3:30PM)_Line 1_m_128_1795076674244	2026-11-28	Shift A (7AM-3:30PM)	Line 1	8	m_128_1795076674244	MAKENO-128	H Banothe	item_4_s_p_1795078105154	4-S.Pp	Valve Seat / Valve Guide	27	19	0	122.00	0.00	0.00	0.00		2026-11-28 11:14:03.443+00	17.00	465.00	0.00	20.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-05_Shift A (7AM-3:30PM)_Line 2_m1794806659468	2026-12-05	Shift A (7AM-3:30PM)	Line 2	2	m1794806659468	AGNI-108	P Uikey	it_mef_t3_bottom_finish	MEF TIER-III	Dowel	29	25	0	0.00	0.00	0.00	0.00		2026-12-05 10:15:34.131+00	16.00	465.00	65.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift B (3:30PM-12AM)_Line 2_m1794807111190	2026-11-16	Shift B (3:30PM-12AM)	Line 2	11	m1794807111190	AGNI-109	Prajapati	it_mef_t3_rear_frount_milling	MEF TIER-III	Top-Operation	58	25	0	150.00	0.00	0.00	0.00		2026-11-19 09:27:32.093+00	8.00	465.00	115.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift B (3:30PM-12AM)_Line 2_m1794807141176	2026-11-16	Shift B (3:30PM-12AM)	Line 2	12	m1794807141176	BFW-61	H.Misal	it_mef_t3_rear_frount_milling	MEF TIER-III	Bottom-Finish	58	23	0	281.00	0.00	0.00	0.00		2026-11-19 09:27:32.093+00	8.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-17_Shift A (7AM-3:30PM)_Line 2_m1794806331493	2026-11-17	Shift A (7AM-3:30PM)	Line 2	1	m1794806331493	PRECITIC-99	O.Sing	it_mef_t3_injector	MEF TIER-III	Bottom-Rough	58	31	0	177.00	0.00	0.00	0.00	rnrnrn	2026-11-19 09:46:10.344+00	8.00	465.00	0.00	40.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift B (3:30PM-12AM)_Line 2_m1794806845149	2026-11-16	Shift B (3:30PM-12AM)	Line 2	4	m1794806845149	AMS-14	R.Umare	it_mef_t3_rear_frount_milling	MEF TIER-III	Rear & Frount-Milling	7	5	0	10.00	16.00	0.00	0.00		2026-11-19 09:27:32.093+00	25.00	465.00	25.00	10.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift B (3:30PM-12AM)_Line 2_m1794806766894	2026-11-16	Shift B (3:30PM-12AM)	Line 2	3	m1794806766894	TOPPER TT-760-18	S.Masram	it_mef_t3_rear_frount_milling	MEF TIER-III	Injector	11	2	0	0.00	89.50	0.00	0.00		2026-11-19 09:27:32.093+00	15.50	465.00	20.00	30.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift A (7AM-3:30PM)_Line 2_m1794806845149	2026-11-12	Shift A (7AM-3:30PM)	Line 2	4	m1794806845149	AMS-14	H.Sawane	it_mef_t3_injector	MEF TIER-III	Rear & Frount-Milling	18	12	0	0.00	10.00	0.00	40.00		2026-11-19 06:02:04.6+00	25.00	465.00	25.00	10.00	1	f	80.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift A (7AM-3:30PM)_Line 2_m1794806871203	2026-11-12	Shift A (7AM-3:30PM)	Line 2	5	m1794806871203	DUPLEX-98	Bhadong	it_mef_t3_injector	MEF TIER-III	Side-Rough-Milling	46	34	0	45.00	0.00	0.00	0.00		2026-11-19 06:02:04.6+00	10.00	465.00	0.00	0.00	1	f	80.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift A (7AM-3:30PM)_Line 2_m1794806899884	2026-11-12	Shift A (7AM-3:30PM)	Line 2	6	m1794806899884	BFW(H)-62	O.Sing	it_mef_t3_injector	MEF TIER-III	Side-Finish-Milling	33	25	0	35.00	0.00	0.00	0.00		2026-11-19 06:02:04.6+00	14.00	465.00	0.00	0.00	1	f	80.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift C (12AM-7AM)_Line 2_m1794806871203	2026-11-28	Shift C (12AM-7AM)	Line 2	5	m1794806871203	DUPLEX-98	Y. Kambale	it_mef_t3_side_finish_milling	MEF TIER-III	Side-Rough-Milling	37	26	0	95.00	0.00	0.00	0.00		2026-11-29 07:41:04.438+00	10.00	375.00	0.00	20.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-17_Shift B (3:30PM-12AM)_Line 2_m1794806659468_r2	2026-11-17	Shift B (3:30PM-12AM)	Line 2	2	m1794806659468	AGNI-108	V.Baymore	it_mef_t3_rear_frount_milling	MEF TIER-III	Dowel	32	14	0	0.00	0.00	0.00	50.00		2026-11-19 10:08:56.203+00	9.50	465.00	40.00	20.00	2	f	78.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift C (12AM-7AM)_Line 2_m1794806899884	2026-11-28	Shift C (12AM-7AM)	Line 2	6	m1794806899884	BFW(H)-62	B.Zagekar	it_mef_t3_side_finish_milling	MEF TIER-III	Side-Finish-Milling	26	20	0	0.00	0.00	0.00	0.00		2026-11-29 07:41:04.438+00	14.00	375.00	0.00	90.00	1	f	5.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift C (12AM-7AM)_Line 2_m1794807031457	2026-11-28	Shift C (12AM-7AM)	Line 2	9	m1794807031457	SUPERMAX-04	S.Bhagat	it_mef_t3_side_finish_milling	MEF TIER-III	Injector	19	13	0	0.00	0.00	0.00	0.00		2026-11-29 07:41:04.438+00	19.00	375.00	128.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-03_Shift A (7AM-3:30PM)_Line 2_m1794807141176	2026-12-03	Shift A (7AM-3:30PM)	Line 2	12	m1794807141176	BFW-61	G.Rathod	item_mef_t3_1795934249992	MEF TIER-III	Bottom-Finish	58	11	0	299.00	0.00	0.00	0.00		2026-12-03 10:57:19.793+00	8.00	465.00	78.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-06_Shift A (7AM-3:30PM)_Line 1_m_97_1795076528245	2026-12-06	Shift A (7AM-3:30PM)	Line 1	4	m_97_1795076528245	DUPLEX-97		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-06 09:54:15.905+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-08_Shift A (7AM-3:30PM)_Line 2_m1794807111190	2026-12-08	Shift A (7AM-3:30PM)	Line 2	11	m1794807111190	AGNI-109	A.Shende	item_nef_4_1795933833706	NEF-4-P-TYPE	Top-Operation	58	21	0	174.00	30.00	0.00	0.00		2026-12-08 10:08:09.052+00	8.00	465.00	83.00	10.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift A (7AM-3:30PM)_Line 1_m_121_1795076644617	2026-12-10	Shift A (7AM-3:30PM)	Line 1	7	m_121_1795076644617	MAZAK-121	R.Urade	item_4_s_p_1796373092462	4-S.Pp	injector	12	3	0	0.00	0.00	0.00	0.00		2026-12-10 10:51:17.604+00	38.00	465.00	351.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift A (7AM-3:30PM)_Line 2_m1794807288800	2026-12-10	Shift A (7AM-3:30PM)	Line 2	8	m1794807288800	CCCP-131		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-10 11:03:49.897+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift A (7AM-3:30PM)_Line 3_m_30_1796297205700	2026-12-10	Shift A (7AM-3:30PM)	Line 3	1	m_30_1796297205700	WMW-30	R.Chaure	item_nef_4_1795933833706	NEF-4-P-TYPE	Top rough milling	34	26	0	0.00	30.00	0.00	80.00		2026-12-10 11:21:27.894+00	13.50	465.00	0.00	0.00	1	f	4.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-06_Shift A (7AM-3:30PM)_Line 1_m_45_1795076599362	2026-12-06	Shift A (7AM-3:30PM)	Line 1	5	m_45_1795076599362	WMW-45		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-06 09:54:15.905+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-06_Shift A (7AM-3:30PM)_Line 1_m_31_1795076621316	2026-12-06	Shift A (7AM-3:30PM)	Line 1	6	m_31_1795076621316	MWM-31	A.Uikey	item_mef_tier_iii_1794807910521	MEF TIER-III	Side-Finish-Milling, Rear-Front-Side-Finish-milling	38	4	0	115.00	0.00	0.00	0.00		2026-12-06 09:54:15.905+00	12.00	465.00	0.00	0.00	1	f	302.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift A (7AM-3:30PM)_Line 1_m_64_1795076695494	2026-11-28	Shift A (7AM-3:30PM)	Line 1	9	m_64_1795076695494	R-D-64	R. Dhakate	item_dhurve_1795862671016	Dhurve	Section KK	58	12	0	369.00	0.00	0.00	0.00		2026-11-28 11:14:03.443+00	8.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift A (7AM-3:30PM)_Line 2_m1794807141176	2026-11-12	Shift A (7AM-3:30PM)	Line 2	12	m1794807141176	BFW-61	G.Rathod	it_mef_t3_injector	MEF TIER-III	Bottom-Finish	58	27	0	169.00	0.00	0.00	0.00		2026-11-19 06:02:04.6+00	8.00	465.00	0.00	0.00	1	f	80.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift B (3:30PM-12AM)_Line 2_m1794806331493	2026-11-12	Shift B (3:30PM-12AM)	Line 2	1	m1794806331493	PRECITIC-99	Nikhil	it_mef_t3_injector	MEF TIER-III	Bottom-Rough	58	35	0	175.00	0.00	0.00	0.00		2026-11-19 06:19:23.235+00	8.00	465.00	0.00	10.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift B (3:30PM-12AM)_Line 2_m1794806659468	2026-11-12	Shift B (3:30PM-12AM)	Line 2	2	m1794806659468	AGNI-108	Prajapati	it_mef_t3_injector	MEF TIER-III	Dowel	28	6	0	0.00	0.00	0.00	0.00		2026-11-19 06:19:23.235+00	16.00	465.00	0.00	19.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift B (3:30PM-12AM)_Line 2_m1794806659468_r2	2026-11-12	Shift B (3:30PM-12AM)	Line 2	2	m1794806659468	AGNI-108	Prajapati	it_mef_t3_injector	MEF TIER-III	Dowel	1	1	0	0.00	0.00	0.00	340.00		2026-11-19 06:19:23.235+00	10.00	465.00	0.00	0.00	2	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift B (3:30PM-12AM)_Line 2_m1794806845149	2026-11-12	Shift B (3:30PM-12AM)	Line 2	4	m1794806845149	AMS-14	Prajapati	it_mef_t3_injector	MEF TIER-III	Rear & Frount-Milling	18	17	0	0.00	0.00	0.00	0.00		2026-11-19 06:19:23.235+00	25.00	465.00	20.00	20.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift B (3:30PM-12AM)_Line 2_m1794806899884	2026-11-12	Shift B (3:30PM-12AM)	Line 2	6	m1794806899884	BFW(H)-62	H.Misal	it_mef_t3_injector	MEF TIER-III	Side-Finish-Milling	33	13	6	199.00	0.00	0.00	0.00		2026-11-19 06:19:23.235+00	14.00	465.00	84.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift C (12AM-7AM)_Line 2_m1794807058599	2026-11-28	Shift C (12AM-7AM)	Line 2	10	m1794807058599	MAZAK-122	R.Umare	item_nef_4_1795933833706	NEF-4-P-TYPE	Top + Side Drilling	37	31	0	45.00	0.00	0.00	0.00		2026-11-29 07:41:04.438+00	10.00	375.00	20.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-05_Shift A (7AM-3:30PM)_Line 1_m_31_1795076621316	2026-12-05	Shift A (7AM-3:30PM)	Line 1	6	m_31_1795076621316	MWM-31		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-05 08:26:04.211+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-05_Shift A (7AM-3:30PM)_Line 2_m1794806766894	2026-12-05	Shift A (7AM-3:30PM)	Line 2	3	m1794806766894	TOPPER TT-760-18	N.Meshra	it_mef_t3_bottom_finish	MEF TIER-III	Injector	30	27	0	26.50	0.00	0.00	0.00		2026-12-05 10:15:55.123+00	15.50	465.00	20.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-15_Shift C (12AM-7AM)_Line 2_m1794807111190	2026-11-15	Shift C (12AM-7AM)	Line 2	11	m1794807111190	AGNI-109	yashkale	it_mef_t3_injector	MEF TIER-III	Top-Operation	46	23	0	102.00	0.00	0.00	0.00		2026-11-19 08:38:12.082+00	8.00	375.00	89.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-15_Shift C (12AM-7AM)_Line 2_m1794807141176	2026-11-15	Shift C (12AM-7AM)	Line 2	12	m1794807141176	BFW-61	Nivarati	it_mef_t3_injector	MEF TIER-III	Bottom-Finish	46	34	0	0.00	0.00	0.00	0.00		2026-11-19 08:38:12.082+00	8.00	375.00	103.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift B (3:30PM-12AM)_Line 2_m1794806766894	2026-11-12	Shift B (3:30PM-12AM)	Line 2	3	m1794806766894	TOPPER TT-760-18	R.Umare	it_mef_t3_injector	MEF TIER-III	Injector	30	16	0	0.00	0.00	0.00	217.00		2026-11-19 06:19:23.235+00	15.50	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-06_Shift A (7AM-3:30PM)_Line 1_m_121_1795076644617	2026-12-06	Shift A (7AM-3:30PM)	Line 1	7	m_121_1795076644617	MAZAK-121	v.ukey	item_4_s_p_1796373092462	4-S.Pp	injector	12	0	0	0.00	0.00	0.00	0.00		2026-12-06 09:54:15.906+00	38.00	465.00	360.00	105.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-06_Shift A (7AM-3:30PM)_Line 1_m_128_1795076674244	2026-12-06	Shift A (7AM-3:30PM)	Line 1	8	m_128_1795076674244	MAKENO-128	A.Shreerame	item_4_s_p_1796373092462	4-S.Pp	Valve Seat / Valve Guide	24	0	0	400.00	35.00	0.00	0.00		2026-12-06 09:54:15.906+00	19.00	465.00	0.00	30.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-06_Shift A (7AM-3:30PM)_Line 1_m_64_1795076695494	2026-12-06	Shift A (7AM-3:30PM)	Line 1	9	m_64_1795076695494	R-D-64		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-06 09:54:15.906+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift C (12AM-7AM)_Line 2_m1794806659468	2026-11-12	Shift C (12AM-7AM)	Line 2	2	m1794806659468	AGNI-108	S.Pachekar	it_mef_t3_injector	MEF TIER-III	Dowel	23	21	0	0.00	0.00	0.00	0.00		2026-11-19 06:29:23.784+00	16.00	375.00	20.00	19.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift C (12AM-7AM)_Line 2_m1794806766894	2026-11-12	Shift C (12AM-7AM)	Line 2	3	m1794806766894	TOPPER TT-760-18	Rehan Shekh	it_mef_t3_injector	MEF TIER-III	Injector	24	21	0	29.50	0.00	0.00	0.00		2026-11-19 06:29:23.784+00	15.50	375.00	20.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift C (12AM-7AM)_Line 2_m1794806845149	2026-11-12	Shift C (12AM-7AM)	Line 2	4	m1794806845149	AMS-14	P.Gajbhiya	it_mef_t3_injector	MEF TIER-III	Rear & Frount-Milling	15	13	0	0.00	15.00	0.00	0.00		2026-11-19 06:29:23.784+00	25.00	375.00	15.00	20.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift C (12AM-7AM)_Line 2_m1794806871203	2026-11-12	Shift C (12AM-7AM)	Line 2	5	m1794806871203	DUPLEX-98	Rohit	it_mef_t3_injector	MEF TIER-III	Side-Rough-Milling	37	17	0	175.00	0.00	0.00	0.00		2026-11-19 06:29:23.784+00	10.00	375.00	0.00	30.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift C (12AM-7AM)_Line 2_m1794806899884	2026-11-12	Shift C (12AM-7AM)	Line 2	6	m1794806899884	BFW(H)-62	A.Nurati	it_mef_t3_injector	MEF TIER-III	Side-Finish-Milling	26	15	0	125.00	0.00	0.00	0.00		2026-11-19 06:29:23.784+00	14.00	375.00	0.00	40.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-13_Shift A (7AM-3:30PM)_Line 2_m1794806331493	2026-11-13	Shift A (7AM-3:30PM)	Line 2	1	m1794806331493	PRECITIC-99	H.Sawane	it_mef_t3_injector	MEF TIER-III	Bottom-Rough	58	38	0	81.00	0.00	0.00	0.00	something happend for 40 min	2026-11-19 06:43:06.829+00	8.00	465.00	0.00	40.00	1	f	40.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-13_Shift A (7AM-3:30PM)_Line 2_m1794806659468	2026-11-13	Shift A (7AM-3:30PM)	Line 2	2	m1794806659468	AGNI-108	T.Thakre	it_mef_t3_injector	MEF TIER-III	Dowel	43	31	0	48.00	0.00	0.00	0.00		2026-11-19 06:43:06.83+00	9.50	465.00	20.00	0.00	1	f	40.50	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-13_Shift A (7AM-3:30PM)_Line 2_m1794806659468_r2	2026-11-13	Shift A (7AM-3:30PM)	Line 2	2	m1794806659468	AGNI-108	T.Thakre	it_mef_t3_injector	MEF TIER-III	Dowel	3	2	0	0.00	0.00	0.00	0.00		2026-11-19 06:43:06.83+00	16.00	465.00	30.00	0.00	2	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-13_Shift A (7AM-3:30PM)_Line 2_m1794806766894	2026-11-13	Shift A (7AM-3:30PM)	Line 2	3	m1794806766894	TOPPER TT-760-18	N.Meshra	it_mef_t3_injector	MEF TIER-III	Injector	30	20	0	25.00	40.00	0.00	0.00		2026-11-19 06:43:06.83+00	15.50	465.00	20.00	30.00	1	f	40.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-13_Shift A (7AM-3:30PM)_Line 2_m1794806845149	2026-11-13	Shift A (7AM-3:30PM)	Line 2	4	m1794806845149	AMS-14	D.Dongre	it_mef_t3_injector	MEF TIER-III	Rear & Frount-Milling	18	15	0	0.00	10.00	0.00	0.00		2026-11-19 06:43:06.83+00	25.00	465.00	25.00	10.00	1	f	45.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-13_Shift A (7AM-3:30PM)_Line 2_m1794806871203	2026-11-13	Shift A (7AM-3:30PM)	Line 2	5	m1794806871203	DUPLEX-98	R.Dhakate	it_mef_t3_injector	MEF TIER-III	Side-Rough-Milling	46	23	0	0.00	0.00	0.00	0.00		2026-11-19 06:43:06.83+00	10.00	465.00	0.00	0.00	1	f	235.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-13_Shift A (7AM-3:30PM)_Line 2_m1794806899884	2026-11-13	Shift A (7AM-3:30PM)	Line 2	6	m1794806899884	BFW(H)-62	C.Shivankar	it_mef_t3_injector	MEF TIER-III	Side-Finish-Milling	33	18	0	0.00	0.00	0.00	0.00		2026-11-19 06:43:06.83+00	14.00	465.00	0.00	0.00	1	f	213.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift C (12AM-7AM)_Line 2_m1794807111190	2026-11-28	Shift C (12AM-7AM)	Line 2	11	m1794807111190	AGNI-109	S.Bhagat	item_nef_4_1795933833706	NEF-4-P-TYPE	Top-Operation	46	32	0	99.00	0.00	0.00	0.00		2026-11-29 07:41:04.438+00	8.00	375.00	20.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift C (12AM-7AM)_Line 2_m1794807141176	2026-11-28	Shift C (12AM-7AM)	Line 2	12	m1794807141176	BFW-61	D.Agase	item_nef_4_1795933833706	NEF-4-P-TYPE	Bottom-Finish-Milling	46	33	0	111.00	0.00	0.00	0.00		2026-11-29 07:41:04.438+00	8.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-05_Shift A (7AM-3:30PM)_Line 1_m_64_1795076695494	2026-12-05	Shift A (7AM-3:30PM)	Line 1	9	m_64_1795076695494	R-D-64		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-05 10:08:39.475+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-13_Shift A (7AM-3:30PM)_Line 2_m1794807111190	2026-11-13	Shift A (7AM-3:30PM)	Line 2	11	m1794807111190	AGNI-109	A.Shende	it_mef_t3_injector	MEF TIER-III	Top-Operation	58	38	0	0.00	0.00	0.00	0.00		2026-11-19 06:43:06.83+00	8.00	465.00	121.00	0.00	1	f	40.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-13_Shift B (3:30PM-12AM)_Line 2_m1794807141176	2026-11-13	Shift B (3:30PM-12AM)	Line 2	12	m1794807141176	BFW-61	H.Misal	it_mef_t3_injector	MEF TIER-III	Bottom-Finish	58	32	0	209.00	0.00	0.00	0.00		2026-11-19 06:49:43.372+00	8.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-05_Shift A (7AM-3:30PM)_Line 2_m1794806845149	2026-12-05	Shift A (7AM-3:30PM)	Line 2	4	m1794806845149	AMS-14	C.Shivankar	it_mef_t3_bottom_finish	MEF TIER-III	Rear & Frount-Milling	18	13	0	75.00	40.00	0.00	0.00		2026-12-05 10:16:41.273+00	25.00	465.00	25.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift A (7AM-3:30PM)_Line 1_m_102_1795076439589	2026-11-28	Shift A (7AM-3:30PM)	Line 1	1	m_102_1795076439589	WMW(V)-102		item_a_4_1795151636759	A-4	Top Rough Milling	38	17	0	0.00	0.00	0.00	0.00		2026-11-28 11:14:03.443+00	12.00	465.00	200.00	61.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-13_Shift C (12AM-7AM)_Line 2_m1794806766894	2026-11-13	Shift C (12AM-7AM)	Line 2	3	m1794806766894	TOPPER TT-760-18	R.shekh	it_mef_t3_injector	MEF TIER-III	Injector	24	15	0	122.50	0.00	0.00	0.00		2026-11-19 06:56:31.76+00	15.50	375.00	20.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift A (7AM-3:30PM)_Line 1_m_2_1795076496861	2026-11-28	Shift A (7AM-3:30PM)	Line 1	3	m_2_1795076496861	FEELER-2		\N			0	0	0	0.00	0.00	0.00	0.00		2026-11-28 11:14:03.443+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift A (7AM-3:30PM)_Line 1_m_97_1795076528245	2026-11-28	Shift A (7AM-3:30PM)	Line 1	4	m_97_1795076528245	DUPLEX-97		\N			0	0	0	465.00	0.00	0.00	0.00		2026-11-28 11:14:03.443+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift A (7AM-3:30PM)_Line 1_m_45_1795076599362	2026-11-28	Shift A (7AM-3:30PM)	Line 1	5	m_45_1795076599362	WMW-45		\N			0	0	0	465.00	0.00	0.00	0.00		2026-11-28 11:14:03.443+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift A (7AM-3:30PM)_Line 1_m_129_1795076715163	2026-11-28	Shift A (7AM-3:30PM)	Line 1	10	m_129_1795076715163	MEKENO-129	Pratik	item_nef_4_1794912366297	NEF-4-P-TYPE	Valve saet / Valve Guide + Side Welch Plug	10	8	0	17.08	0.00	0.00	0.00		2026-11-28 11:14:03.443+00	19.00	198.54	0.00	0.00	1	f	29.46	0.00	t	f	0.00	0.00	0.00	0.00
2026-11-28_Shift A (7AM-3:30PM)_Line 1_m_129_1795076715163_r2	2026-11-28	Shift A (7AM-3:30PM)	Line 1	10	m_129_1795076715163	MEKENO-129	Pratik	item_nef_4_1794912366297	NEF-4-P-TYPE	Push Rod + LB	44	34	0	22.92	0.00	0.00	0.00		2026-11-28 11:14:03.443+00	6.00	266.46	0.00	0.00	2	f	39.54	0.00	t	f	0.00	0.00	0.00	0.00
2026-11-13_Shift C (12AM-7AM)_Line 2_m1794806871203	2026-11-13	Shift C (12AM-7AM)	Line 2	5	m1794806871203	DUPLEX-98	Rohit	it_mef_t3_injector	MEF TIER-III	Side-Rough-Milling	37	19	0	185.00	0.00	0.00	0.00		2026-11-19 06:56:31.76+00	10.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-13_Shift C (12AM-7AM)_Line 2_m1794807141176	2026-11-13	Shift C (12AM-7AM)	Line 2	12	m1794807141176	BFW-61	Nivarati	it_mef_t3_injector	MEF TIER-III	Bottom-Finish	46	34	0	0.00	0.00	0.00	0.00		2026-11-19 06:56:31.76+00	8.00	375.00	103.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-14_Shift A (7AM-3:30PM)_Line 2_m1794806331493	2026-11-14	Shift A (7AM-3:30PM)	Line 2	1	m1794806331493	PRECITIC-99	S.Thakre	it_mef_t3_injector	MEF TIER-III	Bottom-Rough	58	41	0	0.00	0.00	0.00	117.00		2026-11-19 08:49:12.943+00	8.00	465.00	0.00	20.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-14_Shift A (7AM-3:30PM)_Line 2_m1794806659468	2026-11-14	Shift A (7AM-3:30PM)	Line 2	2	m1794806659468	AGNI-108	T.Thakre	it_mef_t3_injector	MEF TIER-III	Dowel	37	24	0	25.00	0.00	0.00	0.00		2026-11-19 08:49:12.943+00	9.50	465.00	100.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-14_Shift A (7AM-3:30PM)_Line 2_m1794806659468_r2	2026-11-14	Shift A (7AM-3:30PM)	Line 2	2	m1794806659468	AGNI-108	T.Thakre	it_mef_t3_injector	MEF TIER-III	Dowel	7	7	0	0.00	0.00	0.00	0.00		2026-11-19 08:49:12.943+00	16.00	465.00	0.00	0.00	2	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-14_Shift A (7AM-3:30PM)_Line 2_m1794806766894	2026-11-14	Shift A (7AM-3:30PM)	Line 2	3	m1794806766894	TOPPER TT-760-18	N.Meshra	it_mef_t3_injector	MEF TIER-III	Injector	30	13	0	123.50	50.00	0.00	0.00		2026-11-19 08:49:12.943+00	15.50	465.00	50.00	40.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-14_Shift A (7AM-3:30PM)_Line 2_m1794806845149	2026-11-14	Shift A (7AM-3:30PM)	Line 2	4	m1794806845149	AMS-14	C.Bhivankar	it_mef_t3_injector	MEF TIER-III	Rear & Frount-Milling	18	11	0	145.00	10.00	0.00	0.00		2026-11-19 08:49:12.943+00	25.00	465.00	25.00	10.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-14_Shift A (7AM-3:30PM)_Line 2_m1794806871203	2026-11-14	Shift A (7AM-3:30PM)	Line 2	5	m1794806871203	DUPLEX-98	R.Dhakate	it_mef_t3_injector	MEF TIER-III	Side-Rough-Milling	46	18	0	285.00	0.00	0.00	0.00		2026-11-19 08:49:12.943+00	10.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-14_Shift A (7AM-3:30PM)_Line 2_m1794806899884	2026-11-14	Shift A (7AM-3:30PM)	Line 2	6	m1794806899884	BFW(H)-62	D.Dongre	it_mef_t3_injector	MEF TIER-III	Side-Finish-Milling	33	25	0	115.00	0.00	0.00	0.00		2026-11-19 08:49:12.943+00	14.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-14_Shift B (3:30PM-12AM)_Line 2_m1794806871203	2026-11-14	Shift B (3:30PM-12AM)	Line 2	5	m1794806871203	DUPLEX-98	P.Gajbhiya	it_mef_t3_injector	MEF TIER-III	Side-Rough-Milling	46	10	0	0.00	0.00	0.00	365.00		2026-11-19 07:20:31.748+00	10.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-14_Shift B (3:30PM-12AM)_Line 2_m1794806899884	2026-11-14	Shift B (3:30PM-12AM)	Line 2	6	m1794806899884	BFW(H)-62	P.Gajbhiya	it_mef_t3_injector	MEF TIER-III	Side-Finish-Milling	33	15	0	0.00	0.00	0.00	255.00		2026-11-19 07:20:31.748+00	14.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-04_Shift A (7AM-3:30PM)_Line 2_m1794806331493	2026-12-04	Shift A (7AM-3:30PM)	Line 2	1	m1794806331493	PRECITIC-99	H.Sawane	it_mef_t3_bottom_finish	MEF TIER-III	Bottom-Rough	58	37	0	169.00	0.00	0.00	0.00		2026-12-04 10:13:18.773+00	8.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift A (7AM-3:30PM)_Line 1_m_106_1795076738876	2026-11-28	Shift A (7AM-3:30PM)	Line 1	11	m_106_1795076738876	BFW-106	Y. Kale	item_dhurve_1795862671016	Dhurve	Side Drilling	21	16	0	0.00	0.00	0.00	0.00		2026-11-28 11:14:03.443+00	22.00	465.00	0.00	40.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-14_Shift B (3:30PM-12AM)_Line 2_m1794807111190	2026-11-14	Shift B (3:30PM-12AM)	Line 2	11	m1794807111190	AGNI-109	O.giri	it_mef_t3_injector	MEF TIER-III	Top-Operation	58	28	0	96.00	0.00	0.00	0.00		2026-11-19 07:20:31.748+00	8.00	465.00	85.00	60.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-14_Shift B (3:30PM-12AM)_Line 2_m1794807141176	2026-11-14	Shift B (3:30PM-12AM)	Line 2	12	m1794807141176	BFW-61	H.Misal	it_mef_t3_injector	MEF TIER-III	Bottom-Finish	58	28	0	180.00	61.00	0.00	0.00		2026-11-19 07:20:31.748+00	8.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift A (7AM-3:30PM)_Line 1_m_106_1795076738876_r2	2026-11-28	Shift A (7AM-3:30PM)	Line 1	11	m_106_1795076738876	BFW-106	Y. Kale	item_nef_4_1794912366297	NEF-4-P-TYPE	Rear-Front Milling	0	5	0	0.00	0.00	0.00	0.00		2026-11-28 11:14:03.443+00	14.00	465.00	0.00	0.00	2	f	3.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-14_Shift C (12AM-7AM)_Line 2_m1794806659468	2026-11-14	Shift C (12AM-7AM)	Line 2	2	m1794806659468	AGNI-108	Pratap	it_mef_t3_injector	MEF TIER-III	Dowel	23	22	0	0.00	0.00	0.00	0.00		2026-11-19 07:30:08.219+00	16.00	375.00	0.00	0.00	1	f	23.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-14_Shift C (12AM-7AM)_Line 2_m1794806766894	2026-11-14	Shift C (12AM-7AM)	Line 2	3	m1794806766894	TOPPER TT-760-18	Rehan Shekh	it_mef_t3_injector	MEF TIER-III	Injector	24	23	0	0.00	0.00	0.00	0.00		2026-11-19 07:30:08.219+00	15.50	375.00	18.50	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-14_Shift C (12AM-7AM)_Line 2_m1794806845149	2026-11-14	Shift C (12AM-7AM)	Line 2	4	m1794806845149	AMS-14	Saehin	it_mef_t3_injector	MEF TIER-III	Rear & Frount-Milling	15	13	0	0.00	20.00	0.00	0.00		2026-11-19 07:30:08.219+00	25.00	375.00	25.00	0.00	1	f	5.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-14_Shift C (12AM-7AM)_Line 2_m1794806871203	2026-11-14	Shift C (12AM-7AM)	Line 2	5	m1794806871203	DUPLEX-98	P.Gajbhiya	it_mef_t3_injector	MEF TIER-III	Side-Rough-Milling	37	26	0	95.00	0.00	0.00	0.00		2026-11-19 07:30:08.219+00	10.00	375.00	0.00	20.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-14_Shift C (12AM-7AM)_Line 2_m1794806899884	2026-11-14	Shift C (12AM-7AM)	Line 2	6	m1794806899884	BFW(H)-62	Arun	it_mef_t3_injector	MEF TIER-III	Side-Finish-Milling	26	23	0	0.00	0.00	0.00	0.00		2026-11-19 07:30:08.219+00	14.00	375.00	0.00	53.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift C (12AM-7AM)_Line 1_m_129_1795076715163	2026-11-28	Shift C (12AM-7AM)	Line 1	10	m_129_1795076715163	MEKENO-129	A.Chpudhary	item_nef_4_1795933833706	NEF-4-P-TYPE	Valve saet / Valve Guide + Side Welch Plug	19	17	0	32.00	10.00	0.00	0.00		2026-11-29 07:43:04.686+00	19.00	375.00	0.00	10.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-05_Shift A (7AM-3:30PM)_Line 2_m1794806871203	2026-12-05	Shift A (7AM-3:30PM)	Line 2	5	m1794806871203	DUPLEX-98	A.Uikey	it_mef_t3_bottom_finish	MEF TIER-III	Side-Rough-Milling	46	20	0	235.00	0.00	0.00	0.00		2026-12-05 10:17:18.99+00	10.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	30.00	0.00	0.00	0.00
2026-12-05_Shift A (7AM-3:30PM)_Line 1_m_129_1795076715163	2026-12-05	Shift A (7AM-3:30PM)	Line 1	10	m_129_1795076715163	MEKENO-129	No Operater	it_mef_t3_bottom_finish	MEF TIER-III	SWAP/vs/v4	24	0	0	0.00	0.00	0.00	0.00		2026-12-05 10:08:47.725+00	19.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift A (7AM-3:30PM)_Line 2_m1794807031457	2026-12-10	Shift A (7AM-3:30PM)	Line 2	9	m1794807031457	SUPERMAX-04		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-10 11:04:05.089+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-04_Shift A (7AM-3:30PM)_Line 2_m1794806659468	2026-12-04	Shift A (7AM-3:30PM)	Line 2	2	m1794806659468	AGNI-108	P Uikey	it_mef_t3_bottom_finish	MEF TIER-III	Dowel	29	17	0	0.00	0.00	0.00	0.00		2026-12-04 10:24:13.761+00	16.00	465.00	110.00	0.00	1	f	83.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-14_Shift C (12AM-7AM)_Line 2_m1794807111190	2026-11-14	Shift C (12AM-7AM)	Line 2	11	m1794807111190	AGNI-109	yashkale	it_mef_t3_injector	MEF TIER-III	Top-Operation	46	23	0	101.00	0.00	0.00	0.00		2026-11-19 07:30:08.219+00	8.00	375.00	90.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-14_Shift C (12AM-7AM)_Line 2_m1794807141176	2026-11-14	Shift C (12AM-7AM)	Line 2	12	m1794807141176	BFW-61	Nivarati	it_mef_t3_injector	MEF TIER-III	Bottom-Finish	46	23	0	191.00	0.00	0.00	0.00		2026-11-19 07:30:08.219+00	8.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-14_Shift B (3:30PM-12AM)_Line 2_m1794806845149	2026-11-14	Shift B (3:30PM-12AM)	Line 2	4	m1794806845149	AMS-14	R.Umare	it_mef_t3_injector	MEF TIER-III	Rear & Frount-Milling	18	15	0	25.00	20.00	0.00	0.00		2026-11-19 07:20:31.748+00	25.00	465.00	25.00	20.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift A (7AM-3:30PM)_Line 2_m1794806331493	2026-11-28	Shift A (7AM-3:30PM)	Line 2	1	m1794806331493	PRECITIC-99	R.Dewase	it_mef_t3_rear_frount_milling	MEF TIER-III	Bottom-Rough	58	37	0	129.00	0.00	0.00	0.00		2026-11-29 06:15:44.283+00	8.00	465.00	0.00	40.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-15_Shift A (7AM-3:30PM)_Line 2_m1794807031457	2026-11-15	Shift A (7AM-3:30PM)	Line 2	9	m1794807031457	SUPERMAX-04	D.Dongre	it_mef_t3_injector	MEF TIER-III	Injector	24	17	0	102.00	0.00	0.00	0.00		2026-11-19 08:50:24.599+00	19.00	465.00	0.00	40.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift B (3:30PM-12AM)_Line 1_m_129_1795076715163	2026-11-28	Shift B (3:30PM-12AM)	Line 1	10	m_129_1795076715163	MEKENO-129	P Uikey	item_nef_4_1795933833706	NEF-4-P-TYPE	Valve saet / Valve Guide + Side Welch Plug	24	22	0	47.00	0.00	0.00	0.00		2026-11-29 07:44:15.013+00	19.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-15_Shift A (7AM-3:30PM)_Line 2_m1794807111190	2026-11-15	Shift A (7AM-3:30PM)	Line 2	11	m1794807111190	AGNI-109	A.Shende	it_mef_t3_injector	MEF TIER-III	Top-Operation	58	21	0	204.00	0.00	0.00	0.00		2026-11-19 08:50:24.599+00	8.00	465.00	93.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-15_Shift A (7AM-3:30PM)_Line 2_m1794807141176	2026-11-15	Shift A (7AM-3:30PM)	Line 2	12	m1794807141176	BFW-61	G.Rathod	it_mef_t3_injector	MEF TIER-III	Bottom-Finish	58	20	0	225.00	0.00	0.00	0.00	missing	2026-11-19 08:50:24.599+00	8.00	465.00	0.00	0.00	1	f	80.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-15_Shift B (3:30PM-12AM)_Line 2_m1794806766894	2026-11-15	Shift B (3:30PM-12AM)	Line 2	3	m1794806766894	TOPPER TT-760-18	R.Umare	it_mef_t3_injector	MEF TIER-III	Injector	30	26	0	0.00	0.00	0.00	22.00		2026-11-19 07:53:20.329+00	15.50	465.00	40.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-15_Shift B (3:30PM-12AM)_Line 2_m1794806659468	2026-11-15	Shift B (3:30PM-12AM)	Line 2	2	m1794806659468	AGNI-108	V.Baymore	it_mef_t3_injector	MEF TIER-III	Dowel	29	24	0	0.00	0.00	0.00	61.00		2026-11-19 07:53:20.329+00	16.00	465.00	20.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-14_Shift A (7AM-3:30PM)_Line 2_m1794807141176	2026-11-14	Shift A (7AM-3:30PM)	Line 2	12	m1794807141176	BFW-61	G.Rathod	it_mef_t3_injector	MEF TIER-III	Bottom-Finish	58	19	0	313.00	0.00	0.00	0.00		2026-11-19 08:49:12.943+00	8.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-15_Shift A (7AM-3:30PM)_Line 2_m1794806331493	2026-11-15	Shift A (7AM-3:30PM)	Line 2	1	m1794806331493	PRECITIC-99	S.Thakre	it_mef_t3_injector	MEF TIER-III	Bottom-Rough	58	56	0	0.00	0.00	0.00	0.00		2026-11-19 08:50:24.599+00	8.00	465.00	0.00	17.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-15_Shift A (7AM-3:30PM)_Line 2_m1794806659468	2026-11-15	Shift A (7AM-3:30PM)	Line 2	2	m1794806659468	AGNI-108	T.Thakre	it_mef_t3_injector	MEF TIER-III	Dowel	27	24	0	0.00	0.00	0.00	0.00		2026-11-19 08:50:24.599+00	9.50	465.00	20.00	0.00	1	f	9.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-15_Shift A (7AM-3:30PM)_Line 2_m1794806659468_r2	2026-11-15	Shift A (7AM-3:30PM)	Line 2	2	m1794806659468	AGNI-108	T.Thakre	it_mef_t3_injector	MEF TIER-III	Dowel	13	8	0	0.00	0.00	0.00	0.00		2026-11-19 08:50:24.599+00	16.00	465.00	80.00	0.00	2	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift A (7AM-3:30PM)_Line 2_m1794806659468	2026-11-16	Shift A (7AM-3:30PM)	Line 2	2	m1794806659468	AGNI-108	T.Thakre	it_mef_t3_top_finish_milling	MEF TIER-III	Dowel	25	15	0	0.00	0.00	30.00	0.00		2026-11-19 09:09:40.694+00	9.50	465.00	0.00	30.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift A (7AM-3:30PM)_Line 2_m1794806766894	2026-11-16	Shift A (7AM-3:30PM)	Line 2	3	m1794806766894	TOPPER TT-760-18	Nisha & Kushi	it_mef_t3_top_finish_milling	MEF TIER-III	Injector	30	21	0	0.00	59.50	30.00	0.00		2026-11-19 09:09:40.694+00	15.50	465.00	20.00	30.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift A (7AM-3:30PM)_Line 2_m1794806845149	2026-11-16	Shift A (7AM-3:30PM)	Line 2	4	m1794806845149	AMS-14	Chabbu	it_mef_t3_top_finish_milling	MEF TIER-III	Rear & Frount-Milling	18	4	0	0.00	10.00	30.00	290.00		2026-11-19 09:09:40.694+00	25.00	465.00	25.00	10.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift A (7AM-3:30PM)_Line 2_m1794806871203	2026-11-16	Shift A (7AM-3:30PM)	Line 2	5	m1794806871203	DUPLEX-98	R.Dhakate	it_mef_t3_top_finish_milling	MEF TIER-III	Side-Rough-Milling	46	23	0	205.00	0.00	30.00	0.00		2026-11-19 09:09:40.694+00	10.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift A (7AM-3:30PM)_Line 2_m1794806899884	2026-11-16	Shift A (7AM-3:30PM)	Line 2	6	m1794806899884	BFW(H)-62	S.Baisare	it_mef_t3_top_finish_milling	MEF TIER-III	Side-Finish-Milling	33	26	0	71.00	0.00	30.00	0.00		2026-11-19 09:09:40.694+00	14.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-05_Shift A (7AM-3:30PM)_Line 2_m1794806992256	2026-12-05	Shift A (7AM-3:30PM)	Line 2	7	m1794806992256	MAKINO SLIM -38	No Operater	\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-05 08:40:07.191+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-05_Shift A (7AM-3:30PM)_Line 2_m1794806899884	2026-12-05	Shift A (7AM-3:30PM)	Line 2	6	m1794806899884	BFW(H)-62	D.Dongre	it_mef_t3_bottom_finish	MEF TIER-III	Side-Finish-Milling	33	22	0	117.00	0.00	0.00	0.00		2026-12-05 10:17:46.717+00	14.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	40.00	0.00	0.00	0.00
2026-11-16_Shift A (7AM-3:30PM)_Line 2_m1794807111190	2026-11-16	Shift A (7AM-3:30PM)	Line 2	11	m1794807111190	AGNI-109	D.Dongre	it_mef_t3_top_finish_milling	MEF TIER-III	Top-Operation	58	20	0	215.00	0.00	30.00	0.00		2026-11-19 09:09:40.695+00	8.00	465.00	60.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift A (7AM-3:30PM)_Line 2_m1794807141176	2026-11-16	Shift A (7AM-3:30PM)	Line 2	12	m1794807141176	BFW-61	G.Rathod	it_mef_t3_top_finish_milling	MEF TIER-III	Bottom-Finish	58	33	0	171.00	0.00	30.00	0.00		2026-11-19 09:09:40.695+00	8.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift C (12AM-7AM)_Line 2_m1794807111190_r2	2026-11-16	Shift C (12AM-7AM)	Line 2	11	m1794807111190	AGNI-109	Sagar	it_mef_t3_rear_frount_milling	MEF TIER-III	Top-Operation	18	18	0	0.00	0.00	0.00	0.00		2026-11-19 09:41:00.489+00	8.00	375.00	0.00	0.00	2	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-16_Shift C (12AM-7AM)_Line 2_m1794807141176_r2	2026-11-16	Shift C (12AM-7AM)	Line 2	12	m1794807141176	BFW-61	Nivarati	it_mef_t3_rear_frount_milling	MEF TIER-III	Bottom-Finish	19	19	0	0.00	0.00	0.00	0.00		2026-11-19 09:41:00.489+00	8.00	375.00	0.00	0.00	2	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift A (7AM-3:30PM)_Line 2_m1794806659468	2026-11-28	Shift A (7AM-3:30PM)	Line 2	2	m1794806659468	AGNI-108	A.Uikey	item_nef_4_1794912366297	NEF-4-P-TYPE	Dowel	48	35	0	42.00	0.00	0.00	0.00		2026-11-29 06:15:44.283+00	9.50	465.00	45.00	20.50	1	f	25.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-29_Shift A (7AM-3:30PM)_Line 2_m1794806331493	2026-11-29	Shift A (7AM-3:30PM)	Line 2	1	m1794806331493	PRECITIC-99	R.Wagare	it_mef_t3_side_finish_milling	MEF TIER-III	Bottom-Rough	58	31	0	217.00	0.00	0.00	0.00		2026-11-29 10:03:45.46+00	8.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-29_Shift A (7AM-3:30PM)_Line 2_m1794806659468	2026-11-29	Shift A (7AM-3:30PM)	Line 2	2	m1794806659468	AGNI-108	A.Uikey	it_mef_t3_side_finish_milling	MEF TIER-III	Dowel	48	29	0	0.00	70.00	0.00	0.00		2026-11-29 10:03:45.46+00	9.50	465.00	119.50	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-29_Shift A (7AM-3:30PM)_Line 2_m1794806766894	2026-11-29	Shift A (7AM-3:30PM)	Line 2	3	m1794806766894	TOPPER TT-760-18	R.shekh	it_mef_t3_side_finish_milling	MEF TIER-III	Injector	30	28	0	0.00	0.00	0.00	0.00		2026-11-29 10:03:45.46+00	15.50	465.00	20.00	0.00	1	f	11.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-17_Shift C (12AM-7AM)_Line 2_m1794806331493	2026-11-17	Shift C (12AM-7AM)	Line 2	1	m1794806331493	PRECITIC-99	Jivan	it_mef_t3_rear_frount_milling	MEF TIER-III	Bottom-Rough	46	12	0	279.00	0.00	0.00	0.00		2026-11-19 10:19:10.335+00	8.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-17_Shift C (12AM-7AM)_Line 2_m1794806659468	2026-11-17	Shift C (12AM-7AM)	Line 2	2	m1794806659468	AGNI-108	Pratap	it_mef_t3_rear_frount_milling	MEF TIER-III	Dowel	23	22	0	0.00	0.00	0.00	0.00		2026-11-19 10:19:10.335+00	16.00	375.00	23.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-17_Shift C (12AM-7AM)_Line 2_m1794806766894_r2	2026-11-17	Shift C (12AM-7AM)	Line 2	3	m1794806766894	TOPPER TT-760-18	R.shekh	it_mef_t3_rear_frount_milling	MEF TIER-III	Injector	7	7	0	0.00	0.00	0.00	0.00		2026-11-19 10:19:10.335+00	15.50	375.00	0.00	0.00	2	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-17_Shift C (12AM-7AM)_Line 2_m1794806845149_r2	2026-11-17	Shift C (12AM-7AM)	Line 2	4	m1794806845149	AMS-14	snambharkar	it_mef_t3_rear_frount_milling	MEF TIER-III	Rear & Frount-Milling	2	2	0	0.00	0.00	0.00	0.00		2026-11-19 10:19:10.335+00	25.00	375.00	0.00	0.00	2	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-17_Shift C (12AM-7AM)_Line 2_m1794806871203_r2	2026-11-17	Shift C (12AM-7AM)	Line 2	5	m1794806871203	DUPLEX-98	Rohit	it_mef_t3_rear_frount_milling	MEF TIER-III	Side-Rough-Milling	2	2	0	0.00	0.00	0.00	0.00		2026-11-19 10:19:10.335+00	10.00	375.00	0.00	0.00	2	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-29_Shift A (7AM-3:30PM)_Line 2_m1794806845149	2026-11-29	Shift A (7AM-3:30PM)	Line 2	4	m1794806845149	AMS-14	A. Sambharkar	it_mef_t3_side_finish_milling	MEF TIER-III	Rear & Frount-Milling	18	14	0	0.00	90.00	0.00	0.00		2026-11-29 10:03:45.46+00	25.00	465.00	25.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-29_Shift A (7AM-3:30PM)_Line 2_m1794806871203	2026-11-29	Shift A (7AM-3:30PM)	Line 2	5	m1794806871203	DUPLEX-98	R. Dhakate	it_mef_t3_side_finish_milling	MEF TIER-III	Side-Rough-Milling	46	36	0	65.00	40.00	0.00	0.00		2026-11-29 10:03:45.46+00	10.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-29_Shift A (7AM-3:30PM)_Line 2_m1794806899884	2026-11-29	Shift A (7AM-3:30PM)	Line 2	6	m1794806899884	BFW(H)-62	C.Shivankar	it_mef_t3_side_finish_milling	MEF TIER-III	Side-Finish-Milling	33	28	4	0.00	0.00	0.00	0.00		2026-11-29 10:03:45.46+00	14.00	465.00	0.00	0.00	1	f	73.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-29_Shift A (7AM-3:30PM)_Line 2_m1794807031457	2026-11-29	Shift A (7AM-3:30PM)	Line 2	9	m1794807031457	SUPERMAX-04	S.Khangare	it_mef_t3_side_finish_milling	MEF TIER-III	Injector	24	16	0	0.00	40.00	0.00	0.00		2026-11-29 10:03:45.46+00	19.00	465.00	95.00	15.00	1	f	11.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-29_Shift A (7AM-3:30PM)_Line 2_m1794807058599	2026-11-29	Shift A (7AM-3:30PM)	Line 2	10	m1794807058599	MAZAK-122	S.Raut	it_mef_t3_side_finish_milling	MEF TIER-III	Top operation+ Side Drilling	37	19	0	0.00	52.47	0.00	0.00		2026-11-29 10:03:45.46+00	11.00	406.63	127.67	0.00	1	f	17.49	0.00	t	f	0.00	0.00	0.00	0.00
2026-11-29_Shift A (7AM-3:30PM)_Line 2_m1794807058599_r2	2026-11-29	Shift A (7AM-3:30PM)	Line 2	10	m1794807058599	MAZAK-122	S.Raut	item_nef_4_1795933833706	NEF-4-P-TYPE	Top + Side Drilling	6	3	0	0.00	7.53	0.00	0.00		2026-11-29 10:03:45.46+00	10.00	58.37	18.33	0.00	2	f	2.51	0.00	t	f	0.00	0.00	0.00	0.00
2026-11-29_Shift A (7AM-3:30PM)_Line 2_m1794807111190	2026-11-29	Shift A (7AM-3:30PM)	Line 2	11	m1794807111190	AGNI-109	S.Humane	item_nef_4_1795933833706	NEF-4-P-TYPE	Top-Operation	52	34	0	0.00	0.00	0.00	0.00		2026-11-29 10:03:45.461+00	8.00	416.05	142.26	0.00	1	f	1.79	0.00	t	f	0.00	0.00	0.00	0.00
2026-11-29_Shift A (7AM-3:30PM)_Line 2_m1794807111190_r2	2026-11-29	Shift A (7AM-3:30PM)	Line 2	11	m1794807111190	AGNI-109	S.Humane	item_mef_t3_1795945629865	MEF TIER-III	Top-Operation	6	4	0	0.00	0.00	0.00	0.00		2026-11-29 10:03:45.461+00	8.00	48.95	16.74	0.00	2	f	0.21	0.00	t	f	0.00	0.00	0.00	0.00
2026-11-29_Shift A (7AM-3:30PM)_Line 2_m1794807141176	2026-11-29	Shift A (7AM-3:30PM)	Line 2	12	m1794807141176	BFW-61	M.Dasariya	item_nef_4_1795933833706	NEF-4-P-TYPE	Bottom-Finish-Milling	58	32	0	113.00	0.00	0.00	0.00		2026-11-29 10:03:45.461+00	8.00	465.00	96.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-04_Shift A (7AM-3:30PM)_Line 2_m1794806766894	2026-12-04	Shift A (7AM-3:30PM)	Line 2	3	m1794806766894	TOPPER TT-760-18	N.Meshra	it_mef_t3_bottom_finish	MEF TIER-III	Injector	30	14	0	208.00	20.00	0.00	0.00		2026-12-04 10:25:11.543+00	15.50	465.00	0.00	0.00	1	f	20.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-05_Shift A (7AM-3:30PM)_Line 2_m1794807288800	2026-12-05	Shift A (7AM-3:30PM)	Line 2	8	m1794807288800	CCCP-131	No Operater	\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-05 08:46:44.056+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-05_Shift A (7AM-3:30PM)_Line 2_m1794807058599	2026-12-05	Shift A (7AM-3:30PM)	Line 2	10	m1794807058599	MAZAK-122	s.wasnik	it_mef_t3_bottom_finish	MEF TIER-III	Top operation+ Side Drilling	32	25	0	70.00	0.00	0.00	0.00		2026-12-05 10:19:28.949+00	14.50	465.00	30.00	0.00	1	f	2.50	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-08_Shift A (7AM-3:30PM)_Line 2_m1794806331493	2026-12-08	Shift A (7AM-3:30PM)	Line 2	1	m1794806331493	PRECITIC-99	H.Sawane	item_nef_4_1795933833706	NEF-4-P-TYPE	Bottom-Rough	58	25	0	225.00	0.00	0.00	0.00		2026-12-08 10:08:09.051+00	8.00	465.00	0.00	40.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift A (7AM-3:30PM)_Line 1_m_129_1795076715163	2026-11-12	Shift A (7AM-3:30PM)	Line 1	10	m_129_1795076715163	MEKENO-129	Vinay	it_mef_t3_side_rough_milling	MEF TIER-III	SWAP/vs/v4	25	11	0	110.00	35.00	0.00	0.00		2026-11-20 05:37:37.942+00	18.00	465.00	0.00	45.00	1	f	77.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift A (7AM-3:30PM)_Line 1_m_106_1795076738876	2026-11-12	Shift A (7AM-3:30PM)	Line 1	11	m_106_1795076738876	BFW-106	H.Sawane	it_mef_t3_side_finish_milling	MEF TIER-III	Rear-Front-Side-Finish-milling	25	1	0	0.00	0.00	0.00	0.00		2026-11-20 05:37:37.942+00	18.00	465.00	367.00	0.00	1	f	80.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift A (7AM-3:30PM)_Line 1_m_2_1795076496861	2026-11-12	Shift A (7AM-3:30PM)	Line 1	3	m_2_1795076496861	FEELER-2		\N			0	0	0	0.00	0.00	0.00	0.00		2026-11-20 05:37:37.941+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift A (7AM-3:30PM)_Line 1_m_97_1795076528245	2026-11-12	Shift A (7AM-3:30PM)	Line 1	4	m_97_1795076528245	DUPLEX-97		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-20 05:37:37.941+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift A (7AM-3:30PM)_Line 1_m_45_1795076599362	2026-11-12	Shift A (7AM-3:30PM)	Line 1	5	m_45_1795076599362	WMW-45		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-20 05:37:37.941+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift A (7AM-3:30PM)_Line 1_m_31_1795076621316	2026-11-12	Shift A (7AM-3:30PM)	Line 1	6	m_31_1795076621316	MWM-31		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-20 05:37:37.941+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-12_Shift A (7AM-3:30PM)_Line 1_m_128_1795076674244	2026-11-12	Shift A (7AM-3:30PM)	Line 1	8	m_128_1795076674244	MAKENO-128		\N			0	0	0	0.00	0.00	0.00	465.00		2026-11-20 05:37:37.941+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-29_Shift A (7AM-3:30PM)_Line 1_m_2_1795076496861	2026-11-29	Shift A (7AM-3:30PM)	Line 1	3	m_2_1795076496861	FEELER-2		\N			0	0	0	0.00	0.00	0.00	0.00		2026-11-29 10:21:22.694+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-29_Shift A (7AM-3:30PM)_Line 1_m_97_1795076528245	2026-11-29	Shift A (7AM-3:30PM)	Line 1	4	m_97_1795076528245	DUPLEX-97	D.Dongre	item_dhurve_1795946894523	Dhurve	Side Rough Milling	46	8	0	385.00	0.00	0.00	0.00		2026-11-29 10:21:22.694+00	10.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-29_Shift A (7AM-3:30PM)_Line 1_m_45_1795076599362	2026-11-29	Shift A (7AM-3:30PM)	Line 1	5	m_45_1795076599362	WMW-45	N.Meshra	item_dhurve_1795947022886	Dhurve	Side Finish Milling	38	5	0	405.00	0.00	0.00	0.00		2026-11-29 10:21:22.694+00	12.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-29_Shift A (7AM-3:30PM)_Line 1_m_128_1795076674244	2026-11-29	Shift A (7AM-3:30PM)	Line 1	8	m_128_1795076674244	MAKENO-128	H Banothe	item_4_s_p_1795078105154	4-S.Pp	Valve Seat / Valve Guide	27	3	0	394.00	0.00	0.00	0.00		2026-11-29 10:21:22.694+00	17.00	465.00	0.00	20.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift A (7AM-3:30PM)_Line 2_m1794806766894	2026-11-28	Shift A (7AM-3:30PM)	Line 2	3	m1794806766894	TOPPER TT-760-18	R.shekh	it_mef_t3_rear_frount_milling	MEF TIER-III	Injector	30	2	0	0.00	0.00	0.00	0.00		2026-11-29 06:15:44.283+00	15.50	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-28_Shift A (7AM-3:30PM)_Line 2_m1794806766894_r2	2026-11-28	Shift A (7AM-3:30PM)	Line 2	3	m1794806766894	TOPPER TT-760-18	R.shekh	item_nef_4_1794912366297	NEF-4-P-TYPE	Injector	0	17	0	20.00	61.00	0.00	0.00		2026-11-29 06:15:44.283+00	15.50	465.00	20.00	10.00	2	f	59.50	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-29_Shift A (7AM-3:30PM)_Line 1_m_102_1795076439589	2026-11-29	Shift A (7AM-3:30PM)	Line 1	1	m_102_1795076439589	WMW(V)-102	J.Khobragade	item_dhurve_1795862671016	Dhurve	Top rough Milling	38	36	0	0.00	0.00	0.00	0.00		2026-11-29 10:21:22.694+00	12.00	465.00	0.00	30.00	1	f	3.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-11-29_Shift A (7AM-3:30PM)_Line 1_m_13_1795076473854	2026-11-29	Shift A (7AM-3:30PM)	Line 1	2	m_13_1795076473854	JIUH-YEH-13	A.Nourati	item_dhurve_1795946894523	Dhurve	Top Finish Milling	38	32	0	0.00	0.00	0.00	0.00		2026-11-29 10:21:22.694+00	12.00	465.00	60.00	0.00	1	f	21.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-04_Shift A (7AM-3:30PM)_Line 2_m1794806845149	2026-12-04	Shift A (7AM-3:30PM)	Line 2	4	m1794806845149	AMS-14	C.Shivankar	it_mef_t3_bottom_finish	MEF TIER-III	Rear & Frount-Milling	18	13	0	95.00	20.00	0.00	0.00		2026-12-04 10:26:11.58+00	25.00	465.00	25.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-05_Shift A (7AM-3:30PM)_Line 2_m1794807031457	2026-12-05	Shift A (7AM-3:30PM)	Line 2	9	m1794807031457	SUPERMAX-04	No Operater	\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-05 08:47:05.045+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-05_Shift A (7AM-3:30PM)_Line 2_m1794807111190	2026-12-05	Shift A (7AM-3:30PM)	Line 2	11	m1794807111190	AGNI-109	R.Kargaokar	it_mef_t3_bottom_finish	MEF TIER-III	Top-Operation	58	22	0	143.00	0.00	0.00	0.00		2026-12-05 10:20:15.855+00	8.00	465.00	80.00	0.00	1	f	66.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-06_Shift A (7AM-3:30PM)_Line 1_m_129_1795076715163	2026-12-06	Shift A (7AM-3:30PM)	Line 1	10	m_129_1795076715163	MEKENO-129	No Operater	\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-06 09:54:15.906+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-06_Shift A (7AM-3:30PM)_Line 1_m_106_1795076738876	2026-12-06	Shift A (7AM-3:30PM)	Line 1	11	m_106_1795076738876	BFW-106	P.Dandekar	item_mef_tier_iii_1794807910521	MEF TIER-III	Rear-Front-Side-Finish-milling	16	13	0	0.00	18.28	0.00	0.00		2026-12-06 09:54:15.906+00	18.00	283.36	0.00	31.08	1	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-06_Shift A (7AM-3:30PM)_Line 1_m_106_1795076738876_r2	2026-12-06	Shift A (7AM-3:30PM)	Line 1	11	m_106_1795076738876	BFW-106	P.Dandekar	item_vst_1796462751698	vstr	third setup	1	1	0	0.00	11.72	0.00	0.00		2026-12-06 09:54:15.906+00	150.00	181.64	0.00	19.92	2	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-08_Shift A (7AM-3:30PM)_Line 2_m1794806659468	2026-12-08	Shift A (7AM-3:30PM)	Line 2	2	m1794806659468	AGNI-108	P Uikey	item_nef_4_1795933833706	NEF-4-P-TYPE	Dowel	29	22	0	0.00	20.00	0.00	0.00		2026-12-08 10:08:09.051+00	16.00	465.00	20.00	73.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-08_Shift A (7AM-3:30PM)_Line 2_m1794807141176	2026-12-08	Shift A (7AM-3:30PM)	Line 2	12	m1794807141176	BFW-61	G.Rathod	item_nef_4_1795933833706	NEF-4-P-TYPE	Dowel	58	23	0	212.00	0.00	0.00	0.00		2026-12-08 10:08:09.052+00	8.00	465.00	69.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift A (7AM-3:30PM)_Line 1_m_128_1795076674244	2026-12-10	Shift A (7AM-3:30PM)	Line 1	8	m_128_1795076674244	MAKENO-128	R.Umare	item_4_s_p_1796373092462	4-S.Pp	Valve Seat / Valve Guide	24	6	0	0.00	0.00	0.00	0.00		2026-12-10 10:52:12.702+00	19.00	465.00	30.00	321.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_line 4_m1796901569412	2026-12-11	Shift A (7AM-3:30PM)	line 4	1	m1796901569412	JIUH -YEH - 29	R. Neware	item_nef_4_1796974883011	NEF-4-P-TYPE	Top Finish Milling	38	30	0	0.00	60.00	20.00	0.00		2026-12-11 09:41:13.249+00	12.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	25.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_Line 3_m_30_1796297205700	2026-12-11	Shift A (7AM-3:30PM)	Line 3	1	m_30_1796297205700	WMW-30	R.Chaure	item_nef_4_1796974883011	NEF-4-P-TYPE	Top rough milling	34	30	0	0.00	0.00	20.00	0.00		2026-12-11 09:41:15.713+00	13.50	465.00	0.00	0.00	1	f	0.00	0.00	f	f	40.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_Line 3_m_125_1796297508716	2026-12-11	Shift A (7AM-3:30PM)	Line 3	2	m_125_1796297508716	BFW-125	B.Zagekar	item_4_s_p_1796975652769	4-S.Pp	Bottom Rough	31	23	0	0.00	0.00	20.00	100.00		2026-12-11 09:42:18.999+00	15.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_line 4_m1796901599884	2026-12-11	Shift A (7AM-3:30PM)	line 4	2	m1796901599884	BFW-60	A. Darwai	item_4_s_p_1796975652769	4-S.Pp	Bottom Finish Milling	51	20	0	265.00	0.00	20.00	0.00		2026-12-11 09:43:03.206+00	9.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_Line 3_m_1200_1796297541363	2026-12-11	Shift A (7AM-3:30PM)	Line 3	3	m_1200_1796297541363	FEELAR-1200	A. Darwai	item_4_s_p_1796975652769	4-S.Pp	Bottom Dowel	38	8	0	0.00	0.00	20.00	349.00		2026-12-11 09:43:24.383+00	12.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_line 4_m1796901624498	2026-12-11	Shift A (7AM-3:30PM)	line 4	3	m1796901624498	FEELER -1	p.patle	item_nef_4_1796974883011	NEF-4-P-TYPE	MB Operation	38	10	0	300.00	0.00	20.00	0.00		2026-12-11 09:44:02.755+00	12.00	465.00	25.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_Line 3_m_21_1796297591740	2026-12-11	Shift A (7AM-3:30PM)	Line 3	4	m_21_1796297591740	SANCO-21	S. Sahare	item_4_s_p_1796975652769	4-S.Pp	injector pad mill	27	10	0	275.00	0.00	20.00	0.00		2026-12-11 09:45:05.053+00	17.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_Line 3_m_22_1796297609210	2026-12-11	Shift A (7AM-3:30PM)	Line 3	5	m_22_1796297609210	SANCO-22	No Operater	\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-11 09:45:34.456+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_line 4_m1796901643074	2026-12-11	Shift A (7AM-3:30PM)	line 4	4	m1796901643074	AGNI -110	R.Kaware	item_4_s_p_1796975652769	4-S.Pp	Top Drilling Operation	10	6	0	145.00	20.00	20.00	0.00		2026-12-11 09:45:43.041+00	45.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	10.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_line 4_m1796901656916	2026-12-11	Shift A (7AM-3:30PM)	line 4	5	m1796901656916	HMT-112	No Operater	item_dhurve_1796974265982	Dhurve	Top Drilling Operation	23	0	0	0.00	0.00	0.00	0.00		2026-12-11 09:46:24.167+00	20.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_line 4_m1796901673643	2026-12-11	Shift A (7AM-3:30PM)	line 4	6	m1796901673643	SUPERMAX-1	No Operater	item_a_4_1795151636759	A-4	Dowel	42	0	0	465.00	0.00	0.00	0.00		2026-12-11 09:46:32.474+00	11.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_Line 3_m_25_1796297623602	2026-12-11	Shift A (7AM-3:30PM)	Line 3	6	m_25_1796297623602	SANCO-25	S.barde	item_5074_1796903563347	Ur	Exhaust face finish milling	18	4	0	0.00	0.00	20.00	345.00		2026-12-11 09:47:06.554+00	25.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_line 4_m1796901709838	2026-12-11	Shift A (7AM-3:30PM)	line 4	8	m1796901709838	MAKINO - 130	A.Shende	item_nef_4_1796974053497	NEF-4-P-TYPE	Vs +VG +Oil Gallery	29	27	0	0.00	0.00	20.00	0.00		2026-12-11 09:47:22.366+00	16.00	465.00	13.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_Line 3_m_26_1796297637573	2026-12-11	Shift A (7AM-3:30PM)	Line 3	7	m_26_1796297637573	SANCO-26	S.barde	item_4_s_p_1796373092462	4-S.Pp	Side Finish Milling	16	8	0	0.00	30.00	20.00	173.00		2026-12-11 09:48:14.617+00	29.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	10.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_line 4_m1796901740872	2026-12-11	Shift A (7AM-3:30PM)	line 4	9	m1796901740872	BFW-107	p.patle	item_4_s_p_1796975652769	4-S.Pp	Side Drilling +Oil Hole +Push Rod	16	3	0	30.00	0.00	20.00	0.00		2026-12-11 09:48:29.342+00	29.00	465.00	328.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_Line 3_m_80_1796297660322	2026-12-11	Shift A (7AM-3:30PM)	Line 3	8	m_80_1796297660322	S.GRINDER	S. Sangole	item_40038_1796982595004	Ur	T/B grinding	6	6	0	0.00	0.00	16.74	0.00		2026-12-11 09:52:54.672+00	60.00	389.30	0.00	0.00	1	f	12.56	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_Line 3_m_80_1796297660322_r2	2026-12-11	Shift A (7AM-3:30PM)	Line 3	8	m_80_1796297660322	S.GRINDER	S. Sangole	item_5074_1796982392700	Ur	Griding	1	1	0	0.00	0.00	3.26	0.00		2026-12-11 09:52:54.672+00	70.00	75.70	0.00	0.00	2	f	2.44	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_Line 1_m_31_1795076621316	2026-12-11	Shift A (7AM-3:30PM)	Line 1	6	m_31_1795076621316	WMW-31	D.Dongre	item_nef_4_1794912366297	NEF-4-P-TYPE	Side-Finish-Milling	38	18	0	180.00	0.00	20.00	0.00		2026-12-11 09:56:46.325+00	12.00	465.00	19.00	30.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_Line 1_m_129_1795076715163	2026-12-11	Shift A (7AM-3:30PM)	Line 1	10	m_129_1795076715163	MEKENO-129	No Operater	item_nef_4_1795933833706	NEF-4-P-TYPE	Valve saet / Valve Guide + Side Welch Plug	24	0	0	0.00	0.00	0.00	0.00		2026-12-11 09:59:54.647+00	19.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_Line 2_m1794806992256	2026-12-11	Shift A (7AM-3:30PM)	Line 2	7	m1794806992256	MAKINO SLIM -38	No Operater	item_nef_4_1795933833706	NEF-4-P-TYPE	Top + Side Drilling	0	0	0	465.00	0.00	0.00	0.00		2026-12-11 10:11:15.739+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_Line 2_m1794807288800	2026-12-11	Shift A (7AM-3:30PM)	Line 2	8	m1794807288800	CCCP-131	No Operater	\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-11 10:11:41.555+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_Line 2_m1794807031457	2026-12-11	Shift A (7AM-3:30PM)	Line 2	9	m1794807031457	SUPERMAX-04	No Operater	\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-11 10:11:47.357+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_Line 1_m_121_1795076644617	2026-12-11	Shift A (7AM-3:30PM)	Line 1	7	m_121_1795076644617	MAZAK-121	R.Urade	item_4_s_p_1795078105154	4-S.Pp	injector	12	7	0	0.00	0.00	20.00	0.00		2026-12-11 09:58:04.791+00	38.00	465.00	179.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_Line 1_m_128_1795076674244	2026-12-11	Shift A (7AM-3:30PM)	Line 1	8	m_128_1795076674244	MAKENO-128	R.Umare	item_4_s_p_1795078105154	4-S.Pp	Valve Seat / Valve Guide	24	12	0	167.00	0.00	20.00	0.00		2026-12-11 09:59:45.942+00	19.00	465.00	50.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_Line 1_m_64_1795076695494	2026-12-11	Shift A (7AM-3:30PM)	Line 1	9	m_64_1795076695494	R-D-64	No Operater	item_dhurve_1795947130622	Dhurve	Section KK	58	0	0	465.00	0.00	0.00	0.00		2026-12-11 09:59:51.408+00	8.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_Line 1_m_106_1795076738876	2026-12-11	Shift A (7AM-3:30PM)	Line 1	11	m_106_1795076738876	BFW-106	S.Prajapati	item_vst_1796462751698	vstr	third setup	3	2	0	0.00	0.00	0.00	0.00		2026-12-11 10:01:21.67+00	150.00	465.00	30.00	40.00	1	f	95.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_Line 2_m1794806331493	2026-12-11	Shift A (7AM-3:30PM)	Line 2	1	m1794806331493	PRECITIC-99	N.Dange	item_nef_4_1795933833706	NEF-4-P-TYPE	Bottom-Rough	58	25	0	250.00	0.00	15.00	0.00		2026-12-11 10:03:46.099+00	8.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_Line 2_m1794806659468	2026-12-11	Shift A (7AM-3:30PM)	Line 2	2	m1794806659468	AGNI-108	V.Baymore	item_nef_4_1795933833706	NEF-4-P-TYPE	Dowel	0	18	0	0.00	0.00	9.04	0.00		2026-12-11 10:08:49.603+00	9.50	232.50	40.40	12.06	1	f	0.00	0.00	t	t	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_Line 2_m1794806659468_r2	2026-12-11	Shift A (7AM-3:30PM)	Line 2	2	m1794806659468	AGNI-108	V.Baymore	item_nef_4_1794912366297	NEF-4-P-TYPE	Dowel	0	12	0	0.00	0.00	5.96	0.00		2026-12-11 10:08:49.603+00	16.00	232.50	26.60	7.94	2	f	0.00	0.00	t	t	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_Line 2_m1794806766894	2026-12-11	Shift A (7AM-3:30PM)	Line 2	3	m1794806766894	TOPPER TT-760-18	N.meshram	item_nef_4_1795933833706	NEF-4-P-TYPE	Injector	30	14	0	213.00	0.00	15.00	0.00		2026-12-11 10:09:12.375+00	15.50	465.00	20.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_Line 2_m1794806845149	2026-12-11	Shift A (7AM-3:30PM)	Line 2	4	m1794806845149	AMS-14	A.Uikey	item_nef_4_1795933833706	NEF-4-P-TYPE	Rear-Front Milling	30	18	0	126.00	10.00	15.00	0.00		2026-12-11 10:10:15.954+00	15.50	465.00	25.00	0.00	1	f	0.00	0.00	f	f	10.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_Line 2_m1794806871203	2026-12-11	Shift A (7AM-3:30PM)	Line 2	5	m1794806871203	DUPLEX-98	S. Bitlaye	item_nef_4_1794912366297	NEF-4-P-TYPE	Side-Rough-Milling	46	20	0	220.00	0.00	15.00	0.00		2026-12-11 10:10:56.622+00	10.00	465.00	0.00	30.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_Line 2_m1794807058599	2026-12-11	Shift A (7AM-3:30PM)	Line 2	10	m1794807058599	MAZAK-122	S.Masram	item_nef_4_1795933833706	NEF-4-P-TYPE	Top + Side Drilling	35	29	0	0.00	0.00	15.00	0.00		2026-12-11 10:12:24.402+00	13.00	465.00	73.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_Line 2_m1794807111190	2026-12-11	Shift A (7AM-3:30PM)	Line 2	11	m1794807111190	AGNI-109	S.Khangare	item_nef_4_1795933833706	NEF-4-P-TYPE	Top-Operation	58	28	0	52.00	0.00	15.00	0.00		2026-12-11 10:12:52.97+00	8.00	465.00	174.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift A (7AM-3:30PM)_Line 2_m1794807141176	2026-12-11	Shift A (7AM-3:30PM)	Line 2	12	m1794807141176	BFW-61	H.Misal	item_nef_4_1795933833706	NEF-4-P-TYPE	Bottom-Finish-Milling	58	27	0	153.00	0.00	15.00	0.00		2026-12-11 10:13:32.769+00	8.00	465.00	81.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift B (3:30PM-12AM)_line 4_m1796901569412	2026-12-11	Shift B (3:30PM-12AM)	line 4	1	m1796901569412	JIUH -YEH - 29	p.patle	item_nef_4_1796974883011	NEF-4-P-TYPE	Top Finish Milling	38	31	0	3.00	0.00	0.00	30.00		2026-12-11 18:25:46.975+00	12.00	465.00	0.00	60.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift B (3:30PM-12AM)_line 4_m1796901599884	2026-12-11	Shift B (3:30PM-12AM)	line 4	2	m1796901599884	BFW-60	No Operater	item_4_s_p_1796377218125	4-S.Pp	Bottom Finish Milling	51	0	0	0.00	0.00	0.00	465.00		2026-12-11 18:25:46.975+00	9.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift B (3:30PM-12AM)_line 4_m1796901624498	2026-12-11	Shift B (3:30PM-12AM)	line 4	3	m1796901624498	FEELER -1		item_nef_4_1796974883011	NEF-4-P-TYPE	MB Operation	38	0	0	0.00	0.00	0.00	465.00		2026-12-11 18:25:46.975+00	12.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift B (3:30PM-12AM)_line 4_m1796901643074	2026-12-11	Shift B (3:30PM-12AM)	line 4	4	m1796901643074	AGNI -110	N. Chikhale	item_4_s_p_1796377218125	4-S.Pp	Top Drilling Operation	10	9	0	30.00	20.00	0.00	0.00		2026-12-11 18:25:46.975+00	45.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	10.00	0.00	0.00	0.00
2026-12-11_Shift B (3:30PM-12AM)_line 4_m1796901656916	2026-12-11	Shift B (3:30PM-12AM)	line 4	5	m1796901656916	HMT-112		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-11 18:25:46.975+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift B (3:30PM-12AM)_line 4_m1796901673643	2026-12-11	Shift B (3:30PM-12AM)	line 4	6	m1796901673643	SUPERMAX-1		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-11 18:25:46.975+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift B (3:30PM-12AM)_line 4_m1796901693962	2026-12-11	Shift B (3:30PM-12AM)	line 4	7	m1796901693962	TOPPER-1100		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-11 18:25:46.975+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift B (3:30PM-12AM)_line 4_m1796901709838	2026-12-11	Shift B (3:30PM-12AM)	line 4	8	m1796901709838	MAKINO - 130	A.Bhandarkar	item_nef_4_1796974883011	NEF-4-P-TYPE	Vs +VG +Oil Gallery	29	27	0	0.00	20.00	0.00	0.00		2026-12-11 18:25:46.975+00	16.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	13.00	0.00	0.00	0.00
2026-12-11_Shift B (3:30PM-12AM)_line 4_m1796901740872	2026-12-11	Shift B (3:30PM-12AM)	line 4	9	m1796901740872	BFW-107		item_4_s_p_1796377218125	4-S.Pp	Side Drilling +Oil Hole +Push Rod	16	0	0	0.00	0.00	0.00	0.00		2026-12-11 18:25:46.975+00	29.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift B (3:30PM-12AM)_Line 3_m_30_1796297205700	2026-12-11	Shift B (3:30PM-12AM)	Line 3	1	m_30_1796297205700	WMW-30	M.Kurjekar	item_nef_4_1796974883011	NEF-4-P-TYPE	Top rough milling	34	29	0	0.00	0.00	0.00	0.00		2026-12-11 18:28:18.171+00	13.50	465.00	24.00	0.00	1	f	0.00	0.00	f	f	49.50	0.00	0.00	0.00
2026-12-11_Shift B (3:30PM-12AM)_Line 3_m_125_1796297508716	2026-12-11	Shift B (3:30PM-12AM)	Line 3	2	m_125_1796297508716	BFW-125	K.Nerkar	item_4_s_p_1796377218125	4-S.Pp	Bottom Rough	31	8	0	345.00	0.00	0.00	0.00		2026-12-11 18:28:18.171+00	15.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift B (3:30PM-12AM)_Line 3_m_1200_1796297541363	2026-12-11	Shift B (3:30PM-12AM)	Line 3	3	m_1200_1796297541363	FEELAR-1200	K.Nerkar	item_4_s_p_1796377218125	4-S.Pp	Bottom Dowel	38	16	0	249.00	0.00	0.00	0.00		2026-12-11 18:28:18.172+00	12.00	465.00	24.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift B (3:30PM-12AM)_Line 3_m_21_1796297591740	2026-12-11	Shift B (3:30PM-12AM)	Line 3	4	m_21_1796297591740	SANCO-21	S.Panchaghre	item_4_s_p_1796377218125	4-S.Pp	injector pad mill	27	10	0	280.00	0.00	0.00	0.00		2026-12-11 18:28:18.172+00	17.00	465.00	15.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift B (3:30PM-12AM)_Line 3_m_22_1796297609210	2026-12-11	Shift B (3:30PM-12AM)	Line 3	5	m_22_1796297609210	SANCO-22		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-11 18:28:18.172+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift B (3:30PM-12AM)_Line 3_m_25_1796297623602	2026-12-11	Shift B (3:30PM-12AM)	Line 3	6	m_25_1796297623602	SANCO-25	No.Opertar	item_5074_1796982392700	Ur	Exhaust face finish milling	18	0	0	0.00	0.00	0.00	465.00		2026-12-11 18:28:18.172+00	25.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift B (3:30PM-12AM)_Line 3_m_26_1796297637573	2026-12-11	Shift B (3:30PM-12AM)	Line 3	7	m_26_1796297637573	SANCO-26	A.Sontake	item_4_s_p_1796377218125	4-S.Pp	Side Finish Milling	16	10	0	175.00	0.00	0.00	0.00		2026-12-11 18:28:18.172+00	29.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift B (3:30PM-12AM)_Line 3_m_80_1796297660322	2026-12-11	Shift B (3:30PM-12AM)	Line 3	8	m_80_1796297660322	S.GRINDER	O.P.Singh	item_40038_1796982595004	Ur	Griding	6	5	0	0.00	0.00	0.00	95.00		2026-12-11 18:28:18.172+00	70.00	465.00	20.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift B (3:30PM-12AM)_Line 3_m_114_1796297676971	2026-12-11	Shift B (3:30PM-12AM)	Line 3	9	m_114_1796297676971	SERDI-114	No Operater	item_5074_1796982392700	Ur	T/B grinding	0	0	0	0.00	0.00	0.00	465.00		2026-12-11 18:28:18.172+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift C (12AM-7AM)_Line 1_m_97_1795076528245	2026-12-10	Shift C (12AM-7AM)	Line 1	4	m_97_1795076528245	DUPLEX-97		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-11 19:59:34.512+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift C (12AM-7AM)_Line 1_m_102_1795076439589	2026-12-10	Shift C (12AM-7AM)	Line 1	1	m_102_1795076439589	WMW(V)-102		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-11 19:59:22.902+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift C (12AM-7AM)_Line 1_m_45_1795076599362	2026-12-10	Shift C (12AM-7AM)	Line 1	5	m_45_1795076599362	WMW-45		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-11 19:59:36.94+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift C (12AM-7AM)_Line 1_m_31_1795076621316	2026-12-10	Shift C (12AM-7AM)	Line 1	6	m_31_1795076621316	WMW-31	P.Dandekar	item_nef_4_1796974883011	NEF-4-P-TYPE	Side-Finish-Milling	31	21	0	93.00	0.00	0.00	0.00		2026-12-11 19:59:40.542+00	12.00	375.00	0.00	30.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift C (12AM-7AM)_Line 1_m_121_1795076644617	2026-12-10	Shift C (12AM-7AM)	Line 1	7	m_121_1795076644617	MAZAK-121	v.ukey	item_4_s_p_1796377218125	4-S.Pp	injector	9	2	0	40.00	0.00	0.00	0.00		2026-12-11 19:59:52.97+00	38.00	375.00	259.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift C (12AM-7AM)_Line 1_m_128_1795076674244	2026-12-10	Shift C (12AM-7AM)	Line 1	8	m_128_1795076674244	MAKENO-128		\N			0	0	0	0.00	0.00	0.00	375.00		2026-12-11 19:59:56.395+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift C (12AM-7AM)_Line 1_m_64_1795076695494	2026-12-10	Shift C (12AM-7AM)	Line 1	9	m_64_1795076695494	R-D-64		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-11 20:00:00.103+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift C (12AM-7AM)_Line 1_m_129_1795076715163	2026-12-10	Shift C (12AM-7AM)	Line 1	10	m_129_1795076715163	MEKENO-129		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-11 20:00:03.492+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift C (12AM-7AM)_Line 1_m_106_1795076738876	2026-12-10	Shift C (12AM-7AM)	Line 1	11	m_106_1795076738876	BFW-106		\N			0	0	0	0.00	0.00	0.00	375.00		2026-12-11 20:00:08.085+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift C (12AM-7AM)_Line 1_m_102_1795076439589	2026-12-11	Shift C (12AM-7AM)	Line 1	1	m_102_1795076439589	WMW(V)-102		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-12 01:39:10.273+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift C (12AM-7AM)_Line 1_m_13_1795076473854	2026-12-11	Shift C (12AM-7AM)	Line 1	2	m_13_1795076473854	JIUH-YEH-13	No Operater	\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-12 01:39:10.273+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift C (12AM-7AM)_Line 1_m_2_1795076496861	2026-12-11	Shift C (12AM-7AM)	Line 1	3	m_2_1795076496861	FEELER-2		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-12 01:39:10.273+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift C (12AM-7AM)_Line 1_m_97_1795076528245	2026-12-11	Shift C (12AM-7AM)	Line 1	4	m_97_1795076528245	DUPLEX-97		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-12 01:39:10.273+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift C (12AM-7AM)_Line 2_m1794806331493	2026-12-10	Shift C (12AM-7AM)	Line 2	1	m1794806331493	PRECITIC-99	S.Thakre	item_nef_4_1795933833706	NEF-4-P-TYPE	Bottom-Rough	46	24	0	183.00	0.00	0.00	0.00		2026-12-11 20:04:33.44+00	8.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift C (12AM-7AM)_Line 2_m1794806659468	2026-12-10	Shift C (12AM-7AM)	Line 2	2	m1794806659468	AGNI-108	A.Shreerame	item_nef_4_1795933833706	NEF-4-P-TYPE	Dowel	23	19	0	0.00	0.00	0.00	0.00		2026-12-11 20:04:33.44+00	16.00	375.00	51.00	20.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift C (12AM-7AM)_Line 2_m1794806766894	2026-12-10	Shift C (12AM-7AM)	Line 2	3	m1794806766894	TOPPER TT-760-18	H.Sawane	item_nef_4_1795933833706	NEF-4-P-TYPE	Injector	24	19	0	45.50	0.00	0.00	0.00		2026-12-11 20:04:33.44+00	15.50	375.00	35.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift C (12AM-7AM)_Line 2_m1794806845149	2026-12-10	Shift C (12AM-7AM)	Line 2	4	m1794806845149	AMS-14	R.Kargaokar	item_nef_4_1795933833706	NEF-4-P-TYPE	Rear-Front Milling	24	17	0	51.50	10.00	0.00	0.00		2026-12-11 20:04:33.44+00	15.50	375.00	40.00	10.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift C (12AM-7AM)_Line 2_m1794806871203	2026-12-10	Shift C (12AM-7AM)	Line 2	5	m1794806871203	DUPLEX-98	S.Undiryale	item_nef_4_1795933833706	NEF-4-P-TYPE	Side-Rough-Milling	37	16	0	215.00	0.00	0.00	0.00		2026-12-11 20:04:33.44+00	10.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift C (12AM-7AM)_Line 2_m1794806899884	2026-12-10	Shift C (12AM-7AM)	Line 2	6	m1794806899884	BFW(H)-62		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-11 20:04:33.44+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift C (12AM-7AM)_Line 2_m1794806992256	2026-12-10	Shift C (12AM-7AM)	Line 2	7	m1794806992256	MAKINO SLIM -38		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-11 20:04:33.44+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift C (12AM-7AM)_Line 2_m1794807288800	2026-12-10	Shift C (12AM-7AM)	Line 2	8	m1794807288800	CCCP-131		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-11 20:04:33.44+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift C (12AM-7AM)_Line 2_m1794807031457	2026-12-10	Shift C (12AM-7AM)	Line 2	9	m1794807031457	SUPERMAX-04		\N			0	0	0	0.00	0.00	0.00	375.00		2026-12-11 20:04:33.44+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift C (12AM-7AM)_Line 2_m1794807058599	2026-12-10	Shift C (12AM-7AM)	Line 2	10	m1794807058599	MAZAK-122	s.wasnik	item_nef_4_1795933833706	NEF-4-P-TYPE	Top + Side Drilling	28	23	0	61.00	0.00	0.00	0.00		2026-12-11 20:04:33.44+00	13.00	375.00	15.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift C (12AM-7AM)_Line 2_m1794807111190	2026-12-10	Shift C (12AM-7AM)	Line 2	11	m1794807111190	AGNI-109	A.Shende	item_nef_4_1795933833706	NEF-4-P-TYPE	Top-Operation	46	23	0	102.00	0.00	0.00	0.00		2026-12-11 20:04:33.44+00	8.00	375.00	89.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-10_Shift C (12AM-7AM)_Line 2_m1794807141176	2026-12-10	Shift C (12AM-7AM)	Line 2	12	m1794807141176	BFW-61	G.Rathod	item_nef_4_1795933833706	NEF-4-P-TYPE	Bottom-Finish-Milling	46	24	0	111.00	0.00	0.00	0.00		2026-12-11 20:04:33.44+00	8.00	375.00	72.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift C (12AM-7AM)_Line 1_m_31_1795076621316	2026-12-11	Shift C (12AM-7AM)	Line 1	6	m_31_1795076621316	WMW-31	A.Shreerame	item_nef_4_1796974883011	NEF-4-P-TYPE	Side-Finish-Milling	31	25	0	75.00	0.00	0.00	0.00		2026-12-12 01:39:10.273+00	12.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift C (12AM-7AM)_Line 1_m_121_1795076644617	2026-12-11	Shift C (12AM-7AM)	Line 1	7	m_121_1795076644617	MAZAK-121	v.ukey	item_4_s_p_1796377218125	4-S.Pp	injector	9	6	0	62.00	35.00	0.00	0.00		2026-12-12 01:39:10.273+00	38.00	375.00	20.00	30.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift C (12AM-7AM)_Line 1_m_128_1795076674244	2026-12-11	Shift C (12AM-7AM)	Line 1	8	m_128_1795076674244	MAKENO-128	No Operater	item_4_s_p_1796377218125	4-S.Pp	Valve Seat / Valve Guide	19	0	0	0.00	0.00	0.00	375.00		2026-12-12 01:39:10.273+00	19.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift C (12AM-7AM)_Line 1_m_64_1795076695494	2026-12-11	Shift C (12AM-7AM)	Line 1	9	m_64_1795076695494	R-D-64		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-12 01:39:10.273+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift C (12AM-7AM)_Line 1_m_129_1795076715163	2026-12-11	Shift C (12AM-7AM)	Line 1	10	m_129_1795076715163	MEKENO-129		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-12 01:39:10.273+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift C (12AM-7AM)_Line 1_m_106_1795076738876	2026-12-11	Shift C (12AM-7AM)	Line 1	11	m_106_1795076738876	BFW-106		\N			0	0	0	0.00	0.00	0.00	375.00		2026-12-12 01:39:10.273+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift C (12AM-7AM)_Line 2_m1794807111190	2026-12-11	Shift C (12AM-7AM)	Line 2	11	m1794807111190	AGNI-109	A.Shende	item_nef_4_1796974883011	NEF-4-P-TYPE	Top-Operation	46	17	0	188.00	0.00	0.00	0.00		2026-12-12 01:31:49.156+00	8.00	375.00	51.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift C (12AM-7AM)_Line 2_m1794806331493	2026-12-11	Shift C (12AM-7AM)	Line 2	1	m1794806331493	PRECITIC-99	S.Thakre	item_nef_4_1796974883011	NEF-4-P-TYPE	Bottom-Rough	46	24	0	183.00	0.00	0.00	0.00		2026-12-12 01:31:49.156+00	8.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift C (12AM-7AM)_Line 2_m1794806659468	2026-12-11	Shift C (12AM-7AM)	Line 2	2	m1794806659468	AGNI-108	P Uikey	item_nef_4_1796974883011	NEF-4-P-TYPE	Dowel	23	22	0	0.00	0.00	0.00	0.00		2026-12-12 01:31:49.156+00	16.00	375.00	23.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift C (12AM-7AM)_Line 2_m1794806766894	2026-12-11	Shift C (12AM-7AM)	Line 2	3	m1794806766894	TOPPER TT-760-18	H.Sawane	item_nef_4_1796974883011	NEF-4-P-TYPE	Injector	24	21	0	29.50	0.00	0.00	0.00		2026-12-12 01:31:49.156+00	15.50	375.00	20.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift C (12AM-7AM)_Line 2_m1794806845149	2026-12-11	Shift C (12AM-7AM)	Line 2	4	m1794806845149	AMS-14	R.Kargaokar	item_nef_4_1796974883011	NEF-4-P-TYPE	Rear-Front Milling	24	11	0	59.50	60.00	0.00	0.00		2026-12-12 01:31:49.156+00	15.50	375.00	25.00	60.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift C (12AM-7AM)_Line 2_m1794806871203	2026-12-11	Shift C (12AM-7AM)	Line 2	5	m1794806871203	DUPLEX-98	N.ISHAWARKAR	item_nef_4_1796974883011	NEF-4-P-TYPE	Side-Rough-Milling	37	20	0	175.00	0.00	0.00	0.00		2026-12-12 01:31:49.156+00	10.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift C (12AM-7AM)_Line 2_m1794806899884	2026-12-11	Shift C (12AM-7AM)	Line 2	6	m1794806899884	BFW(H)-62		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-12 01:31:49.156+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift C (12AM-7AM)_Line 2_m1794806992256	2026-12-11	Shift C (12AM-7AM)	Line 2	7	m1794806992256	MAKINO SLIM -38		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-12 01:31:49.156+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift C (12AM-7AM)_Line 2_m1794807288800	2026-12-11	Shift C (12AM-7AM)	Line 2	8	m1794807288800	CCCP-131		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-12 01:31:49.156+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift C (12AM-7AM)_Line 2_m1794807031457	2026-12-11	Shift C (12AM-7AM)	Line 2	9	m1794807031457	SUPERMAX-04		\N			0	0	0	0.00	0.00	0.00	375.00		2026-12-12 01:31:49.156+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift C (12AM-7AM)_Line 2_m1794807058599	2026-12-11	Shift C (12AM-7AM)	Line 2	10	m1794807058599	MAZAK-122	s.wasnik	item_nef_4_1796974883011	NEF-4-P-TYPE	Top + Side Drilling	28	18	0	141.00	0.00	0.00	0.00		2026-12-12 01:31:49.156+00	13.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift C (12AM-7AM)_Line 2_m1794807141176	2026-12-11	Shift C (12AM-7AM)	Line 2	12	m1794807141176	BFW-61	A.Nourati	item_nef_4_1796974883011	NEF-4-P-TYPE	Dowel	46	20	0	155.00	0.00	0.00	0.00		2026-12-12 01:32:21.44+00	8.00	375.00	60.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift C (12AM-7AM)_Line 3_m_21_1796297591740	2026-12-11	Shift C (12AM-7AM)	Line 3	4	m_21_1796297591740	SANCO-21	P.Bhadang	item_4_s_p_1796377218125	4-S.Pp	injector pad mill	22	4	0	307.00	0.00	0.00	0.00		2026-12-12 01:56:46.729+00	17.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-11_Shift C (12AM-7AM)_Line 3_m_22_1796297609210	2026-12-11	Shift C (12AM-7AM)	Line 3	5	m_22_1796297609210	SANCO-22	No Operater	\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-12 01:56:50.589+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_Line 1_m_102_1795076439589	2026-12-12	Shift A (7AM-3:30PM)	Line 1	1	m_102_1795076439589	WMW(V)-102	No Operater	item_4_s_p_1796377218125	4-S.Pp	Bottom-Rough-Milling	23	0	0	465.00	0.00	0.00	0.00		2026-12-12 02:40:54.296+00	20.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_Line 1_m_13_1795076473854	2026-12-12	Shift A (7AM-3:30PM)	Line 1	2	m_13_1795076473854	JIUH-YEH-13	No Operater	item_4_s_p_1796377218125	4-S.Pp	Top-Finish-Milling, Bottom-Rough-Milling, Injector, Valve Seat / Valve Guide	31	0	0	465.00	0.00	0.00	0.00		2026-12-12 02:41:28.037+00	15.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_Line 1_m_2_1795076496861	2026-12-12	Shift A (7AM-3:30PM)	Line 1	3	m_2_1795076496861	FEELER-2	No Operater	\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-12 02:41:56.496+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_Line 1_m_97_1795076528245	2026-12-12	Shift A (7AM-3:30PM)	Line 1	4	m_97_1795076528245	DUPLEX-97	No Operater	item_dhurve_1795947130622	Dhurve	Side Rough Milling	46	0	0	465.00	0.00	0.00	0.00		2026-12-12 02:42:25.485+00	10.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_Line 1_m_45_1795076599362	2026-12-12	Shift A (7AM-3:30PM)	Line 1	5	m_45_1795076599362	WMW-45	No Operater	item_dhurve_1795947130622	Dhurve	Side Finish Milling	38	0	0	465.00	0.00	0.00	0.00		2026-12-12 02:42:57.105+00	12.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_Line 1_m_64_1795076695494	2026-12-12	Shift A (7AM-3:30PM)	Line 1	9	m_64_1795076695494	R-D-64	No Operater	item_dhurve_1795947130622	Dhurve	Section KK	58	0	0	465.00	0.00	0.00	0.00		2026-12-12 09:54:11.313+00	8.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_Line 1_m_129_1795076715163	2026-12-12	Shift A (7AM-3:30PM)	Line 1	10	m_129_1795076715163	MEKENO-129	No Operater	item_nef_4_1796974883011	NEF-4-P-TYPE	Injector	66	0	0	0.00	0.00	0.00	0.00		2026-12-12 09:54:18.009+00	7.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_Line 2_m1794806899884	2026-12-12	Shift A (7AM-3:30PM)	Line 2	6	m1794806899884	BFW(H)-62	No Operater	item_nef_4_1796974883011	NEF-4-P-TYPE	Side-Finish-Milling	33	0	0	0.00	0.00	0.00	0.00		2026-12-12 10:03:10.125+00	14.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_Line 2_m1794806992256	2026-12-12	Shift A (7AM-3:30PM)	Line 2	7	m1794806992256	MAKINO SLIM -38	No Operater	\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-12 10:03:16.713+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_Line 2_m1794807288800	2026-12-12	Shift A (7AM-3:30PM)	Line 2	8	m1794807288800	CCCP-131	No Operater	\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-12 10:03:19.675+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_Line 2_m1794807031457	2026-12-12	Shift A (7AM-3:30PM)	Line 2	9	m1794807031457	SUPERMAX-04	No Operater	\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-12 10:03:22.484+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_Line 3_m_30_1796297205700	2026-12-12	Shift A (7AM-3:30PM)	Line 3	1	m_30_1796297205700	WMW-30	R.chavare	item_nef_4_1796974883011	NEF-4-P-TYPE	Top rough milling	34	23	0	0.00	0.00	0.00	124.50		2026-12-12 09:46:57.096+00	13.50	465.00	0.00	0.00	1	f	0.00	0.00	f	f	30.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_Line 3_m_125_1796297508716	2026-12-12	Shift A (7AM-3:30PM)	Line 3	2	m_125_1796297508716	BFW-125	R.chavare	item_4_s_p_1796974772795	4-S.Pp	Bottom Rough	31	4	0	405.00	0.00	0.00	0.00		2026-12-12 09:47:58.763+00	15.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_Line 3_m_1200_1796297541363	2026-12-12	Shift A (7AM-3:30PM)	Line 3	3	m_1200_1796297541363	FEELAR-1200	S.Khangare	item_4_s_p_1796974772795	4-S.Pp	Bottom Dowel	38	21	0	153.00	0.00	0.00	0.00		2026-12-12 09:48:47.817+00	12.00	465.00	60.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_Line 3_m_21_1796297591740	2026-12-12	Shift A (7AM-3:30PM)	Line 3	4	m_21_1796297591740	SANCO-21	S. Sahare	item_4_s_p_1796974772795	4-S.Pp	injector pad mill	27	10	0	295.00	0.00	0.00	0.00		2026-12-12 09:49:17.024+00	17.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_Line 3_m_22_1796297609210	2026-12-12	Shift A (7AM-3:30PM)	Line 3	5	m_22_1796297609210	SANCO-22	No Operater	\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-12 09:49:37.02+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_Line 3_m_25_1796297623602	2026-12-12	Shift A (7AM-3:30PM)	Line 3	6	m_25_1796297623602	SANCO-25	No.Opertar	item_5074_1796982392700	Ur	Exhaust face finish milling	18	0	0	0.00	0.00	0.00	465.00		2026-12-12 09:50:05.864+00	25.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_Line 3_m_26_1796297637573	2026-12-12	Shift A (7AM-3:30PM)	Line 3	7	m_26_1796297637573	SANCO-26	S.barde	item_4_s_p_1796974772795	4-S.Pp	Side Finish Milling	16	5	0	320.00	0.00	0.00	0.00		2026-12-12 09:50:53.701+00	29.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_Line 3_m_80_1796297660322	2026-12-12	Shift A (7AM-3:30PM)	Line 3	8	m_80_1796297660322	S.GRINDER	S. Sangole	item_40038_1796982595004	Ur	Griding	7	7	0	0.00	0.00	0.00	0.00		2026-12-12 09:53:04.533+00	65.00	465.00	0.00	0.00	1	f	10.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_Line 1_m_121_1795076644617	2026-12-12	Shift A (7AM-3:30PM)	Line 1	7	m_121_1795076644617	MAZAK-121	R.Urade	item_4_s_p_1796377218125	4-S.Pp	injector	12	7	0	139.00	0.00	0.00	0.00		2026-12-12 09:53:26.921+00	38.00	465.00	60.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_Line 3_m_114_1796297676971	2026-12-12	Shift A (7AM-3:30PM)	Line 3	9	m_114_1796297676971	SERDI-114	No Operater	\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-12 09:53:32.457+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_Line 1_m_128_1795076674244	2026-12-12	Shift A (7AM-3:30PM)	Line 1	8	m_128_1795076674244	MAKENO-128	R.Umare	item_4_s_p_1796377218125	4-S.Pp	Valve Seat / Valve Guide	24	13	0	138.00	0.00	0.00	0.00		2026-12-12 09:54:00.663+00	19.00	465.00	80.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_Line 1_m_106_1795076738876	2026-12-12	Shift A (7AM-3:30PM)	Line 1	11	m_106_1795076738876	BFW-106	S.Prajapati	item_vst_1797043665267	VST	3rd Setup	1	1	0	0.00	0.00	0.00	0.00		2026-12-12 09:57:50.092+00	150.00	150.00	0.00	0.00	1	f	0.00	0.00	t	t	0.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_Line 1_m_106_1795076738876_r2	2026-12-12	Shift A (7AM-3:30PM)	Line 1	11	m_106_1795076738876	BFW-106	S.Prajapati	item_nef_4_1796974883011	NEF-4-P-TYPE	Rear-Front Milling	23	13	0	0.00	20.00	0.00	0.00		2026-12-12 09:57:50.092+00	14.00	315.00	83.00	20.00	2	f	0.00	0.00	t	f	10.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_Line 1_m_31_1795076621316	2026-12-12	Shift A (7AM-3:30PM)	Line 1	6	m_31_1795076621316	WMW-31	D.Dongre	item_nef_4_1796974883011	NEF-4-P-TYPE	Side-Finish-Milling	38	31	0	53.00	0.00	0.00	0.00		2026-12-12 09:58:31.492+00	12.00	465.00	40.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_Line 2_m1794806331493	2026-12-12	Shift A (7AM-3:30PM)	Line 2	1	m1794806331493	PRECITIC-99	N.Dange	item_nef_4_1796974883011	NEF-4-P-TYPE	Bottom-Rough	58	15	0	345.00	0.00	0.00	0.00		2026-12-12 09:59:29.919+00	8.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_line 4_m1796901569412	2026-12-12	Shift A (7AM-3:30PM)	line 4	1	m1796901569412	JIUH -YEH - 29	R. Neware	item_nef_4_1796974883011	NEF-4-P-TYPE	Top Finish Milling	38	13	0	0.00	0.00	0.00	0.00		2026-12-12 10:00:03.664+00	12.00	465.00	309.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_line 4_m1796901599884	2026-12-12	Shift A (7AM-3:30PM)	line 4	2	m1796901599884	BFW-60	p.patle	item_4_s_p_1796974772795	4-S.Pp	Bottom Finish Milling	51	9	0	384.00	0.00	0.00	0.00		2026-12-12 10:00:08.454+00	9.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_Line 2_m1794806659468	2026-12-12	Shift A (7AM-3:30PM)	Line 2	2	m1794806659468	AGNI-108	V.Baymore	item_nef_4_1796974883011	NEF-4-P-TYPE	Dowel	6	5	0	0.00	2.19	0.00	0.00		2026-12-12 10:00:40.824+00	16.00	101.92	13.15	0.00	1	f	4.38	0.00	t	f	2.19	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_Line 2_m1794806659468_r2	2026-12-12	Shift A (7AM-3:30PM)	Line 2	2	m1794806659468	AGNI-108	V.Baymore	item_nef_4_1796974883011	NEF-4-P-TYPE	Dowel	38	30	0	0.00	7.81	0.00	0.00		2026-12-12 10:00:40.824+00	9.50	363.08	46.85	0.00	2	f	15.62	0.00	t	f	7.81	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_line 4_m1796901624498	2026-12-12	Shift A (7AM-3:30PM)	line 4	3	m1796901624498	FEELER -1	A.Dupare	item_nef_4_1796974883011	NEF-4-P-TYPE	MB Operation	38	26	0	113.00	10.00	0.00	0.00		2026-12-12 10:01:27.811+00	12.00	465.00	20.00	0.00	1	f	0.00	0.00	f	f	10.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_Line 2_m1794806766894	2026-12-12	Shift A (7AM-3:30PM)	Line 2	3	m1794806766894	TOPPER TT-760-18	N.meshram	item_nef_4_1796974883011	NEF-4-P-TYPE	Injector	30	25	0	0.00	27.50	0.00	0.00		2026-12-12 10:01:31.11+00	15.50	465.00	40.00	0.00	1	f	0.00	0.00	f	f	10.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_line 4_m1796901673643	2026-12-12	Shift A (7AM-3:30PM)	line 4	6	m1796901673643	SUPERMAX-1	No Operater	item_a_4_1796974493262	A-4	Dowel	42	0	0	465.00	0.00	0.00	0.00		2026-12-12 10:02:39.171+00	11.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_line 4_m1796901693962	2026-12-12	Shift A (7AM-3:30PM)	line 4	7	m1796901693962	TOPPER-1100		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-12 10:02:44.482+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_line 4_m1796901643074	2026-12-12	Shift A (7AM-3:30PM)	line 4	4	m1796901643074	AGNI -110	R.Kaware	item_4_s_p_1796974772795	4-S.Pp	Top Drilling Operation	10	8	0	65.00	0.00	0.00	0.00		2026-12-12 10:02:21.094+00	45.00	465.00	40.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_Line 2_m1794806845149	2026-12-12	Shift A (7AM-3:30PM)	Line 2	4	m1794806845149	AMS-14	A.Uikey	item_nef_4_1796974883011	NEF-4-P-TYPE	Rear-Front Milling	30	18	0	0.00	10.00	0.00	0.00		2026-12-12 10:02:27.35+00	15.50	465.00	165.00	0.00	1	f	0.00	0.00	f	f	11.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_line 4_m1796901656916	2026-12-12	Shift A (7AM-3:30PM)	line 4	5	m1796901656916	HMT-112		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-12 10:02:31.665+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_Line 2_m1794806871203	2026-12-12	Shift A (7AM-3:30PM)	Line 2	5	m1794806871203	DUPLEX-98	S. Bitlaye	item_nef_4_1796974883011	NEF-4-P-TYPE	Side-Rough-Milling	46	38	0	85.00	0.00	0.00	0.00		2026-12-12 10:03:04.137+00	10.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_line 4_m1796901709838	2026-12-12	Shift A (7AM-3:30PM)	line 4	8	m1796901709838	MAKINO - 130	A.shendre	item_nef_4_1796974883011	NEF-4-P-TYPE	Vs +VG +Oil Gallery	29	25	0	0.00	25.00	0.00	0.00		2026-12-12 10:03:32.028+00	16.00	465.00	20.00	0.00	1	f	0.00	0.00	f	f	20.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_line 4_m1796901740872	2026-12-12	Shift A (7AM-3:30PM)	line 4	9	m1796901740872	BFW-107		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-12 10:03:47.436+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_Line 2_m1794807058599	2026-12-12	Shift A (7AM-3:30PM)	Line 2	10	m1794807058599	MAZAK-122	D.Giri	item_nef_4_1796974883011	NEF-4-P-TYPE	Top + Side Drilling	35	26	0	37.00	10.00	0.00	0.00		2026-12-12 10:04:07.565+00	13.00	465.00	70.00	0.00	1	f	0.00	0.00	f	f	10.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_Line 2_m1794807111190	2026-12-12	Shift A (7AM-3:30PM)	Line 2	11	m1794807111190	AGNI-109	R.Rathod	item_nef_4_1796974883011	NEF-4-P-TYPE	Top-Operation	58	26	0	104.00	0.00	0.00	0.00		2026-12-12 10:05:28.525+00	8.00	465.00	153.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift A (7AM-3:30PM)_Line 2_m1794807141176	2026-12-12	Shift A (7AM-3:30PM)	Line 2	12	m1794807141176	BFW-61	H.Misal	item_nef_4_1796974883011	NEF-4-P-TYPE	Bottom-Finish-Milling	58	26	0	179.00	0.00	0.00	0.00		2026-12-12 10:06:07.936+00	8.00	465.00	78.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift B (3:30PM-12AM)_line 4_m1796901569412	2026-12-12	Shift B (3:30PM-12AM)	line 4	1	m1796901569412	JIUH -YEH - 29		item_nef_4_1796974883011	NEF-4-P-TYPE	Top Finish Milling	38	0	0	0.00	0.00	0.00	0.00		2026-12-12 18:18:25.34+00	12.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift B (3:30PM-12AM)_line 4_m1796901599884	2026-12-12	Shift B (3:30PM-12AM)	line 4	2	m1796901599884	BFW-60		item_4_s_p_1796974772795	4-S.Pp	Bottom Finish Milling	51	0	0	465.00	0.00	0.00	0.00		2026-12-12 18:18:25.34+00	9.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift B (3:30PM-12AM)_line 4_m1796901624498	2026-12-12	Shift B (3:30PM-12AM)	line 4	3	m1796901624498	FEELER -1	Sanam	item_nef_4_1796974883011	NEF-4-P-TYPE	MB Operation	38	11	0	333.00	0.00	0.00	0.00		2026-12-12 18:18:25.34+00	12.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift B (3:30PM-12AM)_line 4_m1796901643074	2026-12-12	Shift B (3:30PM-12AM)	line 4	4	m1796901643074	AGNI -110	N. Chikhale	item_4_s_p_1796974772795	4-S.Pp	Top Drilling Operation	10	9	0	0.00	0.00	0.00	0.00		2026-12-12 18:18:25.34+00	45.00	465.00	60.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift B (3:30PM-12AM)_line 4_m1796901656916	2026-12-12	Shift B (3:30PM-12AM)	line 4	5	m1796901656916	HMT-112		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-12 18:18:25.34+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift B (3:30PM-12AM)_line 4_m1796901673643	2026-12-12	Shift B (3:30PM-12AM)	line 4	6	m1796901673643	SUPERMAX-1		item_a_4_1795151636759	A-4	Dowel	42	0	0	465.00	0.00	0.00	0.00		2026-12-12 18:18:25.34+00	11.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift B (3:30PM-12AM)_line 4_m1796901693962	2026-12-12	Shift B (3:30PM-12AM)	line 4	7	m1796901693962	TOPPER-1100		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-12 18:18:25.34+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift B (3:30PM-12AM)_line 4_m1796901709838	2026-12-12	Shift B (3:30PM-12AM)	line 4	8	m1796901709838	MAKINO - 130	A.Bhandarker	item_nef_4_1796974883011	NEF-4-P-TYPE	Vs +VG +Oil Gallery	29	26	0	0.00	15.00	0.00	0.00		2026-12-12 18:18:25.34+00	16.00	465.00	20.00	0.00	1	f	0.00	0.00	f	f	14.00	0.00	0.00	0.00
2026-12-12_Shift B (3:30PM-12AM)_line 4_m1796901740872	2026-12-12	Shift B (3:30PM-12AM)	line 4	9	m1796901740872	BFW-107		item_4_s_p_1796974772795	4-S.Pp	Side Drilling +Oil Hole +Push Rod	16	0	0	0.00	0.00	0.00	0.00		2026-12-12 18:18:25.34+00	29.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift B (3:30PM-12AM)_Line 3_m_30_1796297205700	2026-12-12	Shift B (3:30PM-12AM)	Line 3	1	m_30_1796297205700	WMW-30	M.Kurjrkar	item_nef_4_1796974883011	NEF-4-P-TYPE	Top rough milling	34	30	0	0.00	0.00	0.00	0.00		2026-12-12 18:30:28.782+00	13.50	465.00	0.00	0.00	1	f	0.00	0.00	f	f	60.00	0.00	0.00	0.00
2026-12-12_Shift B (3:30PM-12AM)_Line 3_m_125_1796297508716	2026-12-12	Shift B (3:30PM-12AM)	Line 3	2	m_125_1796297508716	BFW-125		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-12 18:30:28.782+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift B (3:30PM-12AM)_Line 3_m_1200_1796297541363	2026-12-12	Shift B (3:30PM-12AM)	Line 3	3	m_1200_1796297541363	FEELAR-1200		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-12 18:30:28.782+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift B (3:30PM-12AM)_Line 3_m_21_1796297591740	2026-12-12	Shift B (3:30PM-12AM)	Line 3	4	m_21_1796297591740	SANCO-21	K.Nerkar	item_4_s_p_1796974772795	4-S.Pp	injector pad mill	27	9	0	312.00	0.00	0.00	0.00		2026-12-12 18:30:28.782+00	17.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift B (3:30PM-12AM)_Line 3_m_22_1796297609210	2026-12-12	Shift B (3:30PM-12AM)	Line 3	5	m_22_1796297609210	SANCO-22		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-12 18:30:28.782+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift B (3:30PM-12AM)_Line 3_m_25_1796297623602	2026-12-12	Shift B (3:30PM-12AM)	Line 3	6	m_25_1796297623602	SANCO-25	O.P.Singh	item_itr_1797088884874	11711	SF	15	6	0	0.00	0.00	0.00	240.00		2026-12-12 18:30:28.782+00	30.00	465.00	0.00	45.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift B (3:30PM-12AM)_Line 3_m_26_1796297637573	2026-12-12	Shift B (3:30PM-12AM)	Line 3	7	m_26_1796297637573	SANCO-26	A.Sontake	item_4_s_p_1796974772795	4-S.Pp	Side Finish Milling	16	10	0	175.00	0.00	0.00	0.00		2026-12-12 18:30:28.782+00	29.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift B (3:30PM-12AM)_Line 3_m_80_1796297660322	2026-12-12	Shift B (3:30PM-12AM)	Line 3	8	m_80_1796297660322	S.GRINDER	S.Sangole	item_40038_1796982595004	Ur	Griding	6	4	0	185.00	0.00	0.00	0.00		2026-12-12 18:30:28.782+00	70.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift B (3:30PM-12AM)_Line 3_m_114_1796297676971	2026-12-12	Shift B (3:30PM-12AM)	Line 3	9	m_114_1796297676971	SERDI-114		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-12 18:30:28.782+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_Line 1_m_102_1795076439589	2026-12-12	Shift C (12AM-7AM)	Line 1	1	m_102_1795076439589	WMW(V)-102		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-13 01:30:39.254+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_Line 1_m_13_1795076473854	2026-12-12	Shift C (12AM-7AM)	Line 1	2	m_13_1795076473854	JIUH-YEH-13	A.Nourati	item_nef_4_1796974053497	NEF-4-P-TYPE	Top Finish Milling	28	28	0	0.00	0.00	0.00	0.00		2026-12-13 01:30:44.081+00	13.00	375.00	0.00	11.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_Line 1_m_2_1795076496861	2026-12-12	Shift C (12AM-7AM)	Line 1	3	m_2_1795076496861	FEELER-2		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-13 01:30:47.705+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_Line 1_m_97_1795076528245	2026-12-12	Shift C (12AM-7AM)	Line 1	4	m_97_1795076528245	DUPLEX-97		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-13 01:30:51.694+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_Line 1_m_45_1795076599362	2026-12-12	Shift C (12AM-7AM)	Line 1	5	m_45_1795076599362	WMW-45		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-13 01:30:53.836+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_Line 1_m_31_1795076621316	2026-12-12	Shift C (12AM-7AM)	Line 1	6	m_31_1795076621316	WMW-31	A.Shreerame	item_nef_4_1796974883011	NEF-4-P-TYPE	Side-Finish-Milling	31	25	0	45.00	0.00	0.00	0.00		2026-12-13 01:30:58.153+00	12.00	375.00	0.00	30.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_Line 1_m_121_1795076644617	2026-12-12	Shift C (12AM-7AM)	Line 1	7	m_121_1795076644617	MAZAK-121	v.ukey	item_4_s_p_1796974772795	4-S.Pp	injector	9	8	0	21.00	0.00	0.00	0.00		2026-12-13 01:31:03.559+00	38.00	375.00	50.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_Line 1_m_128_1795076674244	2026-12-12	Shift C (12AM-7AM)	Line 1	8	m_128_1795076674244	MAKENO-128		\N			0	0	0	0.00	0.00	0.00	375.00		2026-12-13 01:31:08.995+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_Line 1_m_64_1795076695494	2026-12-12	Shift C (12AM-7AM)	Line 1	9	m_64_1795076695494	R-D-64		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-13 01:31:11.94+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_Line 1_m_129_1795076715163	2026-12-12	Shift C (12AM-7AM)	Line 1	10	m_129_1795076715163	MEKENO-129		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-13 01:31:15.001+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_Line 1_m_106_1795076738876	2026-12-12	Shift C (12AM-7AM)	Line 1	11	m_106_1795076738876	BFW-106		\N			0	0	0	0.00	0.00	0.00	375.00		2026-12-13 01:31:17.767+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_Line 2_m1794806331493	2026-12-12	Shift C (12AM-7AM)	Line 2	1	m1794806331493	PRECITIC-99	s.thakare	item_nef_4_1796974883011	NEF-4-P-TYPE	Bottom-Rough	46	30	0	135.00	0.00	0.00	0.00		2026-12-13 01:36:47.708+00	8.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_Line 2_m1794806659468	2026-12-12	Shift C (12AM-7AM)	Line 2	2	m1794806659468	AGNI-108	P Uikey	item_nef_4_1796974883011	NEF-4-P-TYPE	Dowel	23	19	0	51.00	0.00	0.00	0.00		2026-12-13 01:36:47.708+00	16.00	375.00	20.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_Line 2_m1794806766894	2026-12-12	Shift C (12AM-7AM)	Line 2	3	m1794806766894	TOPPER TT-760-18	H.Sawane	item_nef_4_s_type_1797102977352	NEF  4  S  TYPE	INJECTOR	24	21	0	29.50	0.00	0.00	0.00		2026-12-13 01:36:47.708+00	15.50	375.00	20.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_Line 2_m1794806845149	2026-12-12	Shift C (12AM-7AM)	Line 2	4	m1794806845149	AMS-14	R.Kargaokar	item_nef_4_s_type_1797103110959	NEF  4  S  TYPE	REAR FRONT SIDE FINISH MILLING	24	21	0	0.00	10.00	0.00	0.00		2026-12-13 01:36:47.708+00	15.50	375.00	25.50	14.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_Line 2_m1794806871203	2026-12-12	Shift C (12AM-7AM)	Line 2	5	m1794806871203	DUPLEX-98	N.ISHAWARKAR	item_nef_4_s_type_1797103110959	NEF  4  S  TYPE	SIDE ROUGH MILLING	37	22	0	155.00	0.00	0.00	0.00		2026-12-13 01:36:47.708+00	10.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_Line 2_m1794806899884	2026-12-12	Shift C (12AM-7AM)	Line 2	6	m1794806899884	BFW(H)-62		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-13 01:36:47.708+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_Line 2_m1794806992256	2026-12-12	Shift C (12AM-7AM)	Line 2	7	m1794806992256	MAKINO SLIM -38		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-13 01:36:47.708+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_Line 2_m1794807288800	2026-12-12	Shift C (12AM-7AM)	Line 2	8	m1794807288800	CCCP-131		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-13 01:36:47.708+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_Line 2_m1794807031457	2026-12-12	Shift C (12AM-7AM)	Line 2	9	m1794807031457	SUPERMAX-04		\N			0	0	0	0.00	0.00	0.00	375.00		2026-12-13 01:36:47.708+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_Line 2_m1794807058599	2026-12-12	Shift C (12AM-7AM)	Line 2	10	m1794807058599	MAZAK-122	s.wasnik	item_nef_4_1796974053497	NEF-4-P-TYPE	Top + Side Drilling	28	18	0	141.00	0.00	0.00	0.00		2026-12-13 01:36:47.708+00	13.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_Line 2_m1794807111190	2026-12-12	Shift C (12AM-7AM)	Line 2	11	m1794807111190	AGNI-109	P.Dandekar	item_nef_4_1796974053497	NEF-4-P-TYPE	Top-Operation	46	17	0	188.00	0.00	0.00	0.00		2026-12-13 01:36:47.708+00	8.00	375.00	51.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_Line 2_m1794807141176	2026-12-12	Shift C (12AM-7AM)	Line 2	12	m1794807141176	BFW-61	A.Shende	item_nef_4_1796974053497	NEF-4-P-TYPE	Bottom-Finish-Milling	46	17	0	188.00	0.00	0.00	0.00		2026-12-13 01:38:03.716+00	8.00	375.00	51.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_Line 3_m_30_1796297205700	2026-12-12	Shift C (12AM-7AM)	Line 3	1	m_30_1796297205700	WMW-30	C.Bhujade	item_nef_4_1796974053497	NEF-4-P-TYPE	Top rough milling	27	25	0	0.00	0.00	0.00	0.00		2026-12-13 01:55:31.563+00	13.50	375.00	0.00	0.00	1	f	0.00	0.00	f	f	37.50	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_Line 3_m_125_1796297508716	2026-12-12	Shift C (12AM-7AM)	Line 3	2	m_125_1796297508716	BFW-125		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-13 01:55:31.563+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_Line 3_m_1200_1796297541363	2026-12-12	Shift C (12AM-7AM)	Line 3	3	m_1200_1796297541363	FEELAR-1200		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-13 01:55:31.563+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_Line 3_m_21_1796297591740	2026-12-12	Shift C (12AM-7AM)	Line 3	4	m_21_1796297591740	SANCO-21	p.bhadang	item_4_s_p_1796377323973	4-S.Pp	injector pad mill	22	5	0	290.00	0.00	0.00	0.00		2026-12-13 01:55:31.563+00	17.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_Line 3_m_22_1796297609210	2026-12-12	Shift C (12AM-7AM)	Line 3	5	m_22_1796297609210	SANCO-22		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-13 01:55:31.563+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_Line 3_m_25_1796297623602	2026-12-12	Shift C (12AM-7AM)	Line 3	6	m_25_1796297623602	SANCO-25	O.P.Singh	item_itr_1797103461282	5073	SF	12	10	0	0.00	0.00	0.00	0.00		2026-12-13 01:55:31.563+00	30.00	375.00	0.00	75.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_Line 3_m_26_1796297637573	2026-12-12	Shift C (12AM-7AM)	Line 3	7	m_26_1796297637573	SANCO-26	p.bhadang	item_4_s_p_1796377323973	4-S.Pp	Side Finish Milling	12	5	0	230.00	0.00	0.00	0.00		2026-12-13 01:55:31.563+00	29.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_Line 3_m_80_1796297660322	2026-12-12	Shift C (12AM-7AM)	Line 3	8	m_80_1796297660322	S.GRINDER		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-13 01:55:31.564+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_Line 3_m_114_1796297676971	2026-12-12	Shift C (12AM-7AM)	Line 3	9	m_114_1796297676971	SERDI-114		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-13 01:55:31.564+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_line 4_m1796901569412	2026-12-12	Shift C (12AM-7AM)	line 4	1	m1796901569412	JIUH -YEH - 29	p.uikey	item_nef_4_1796974053497	NEF-4-P-TYPE	Top Finish Milling	31	0	0	0.00	0.00	0.00	0.00		2026-12-13 02:02:19.125+00	12.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_line 4_m1796901599884	2026-12-12	Shift C (12AM-7AM)	line 4	2	m1796901599884	BFW-60		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-13 02:02:19.125+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_line 4_m1796901624498	2026-12-12	Shift C (12AM-7AM)	line 4	3	m1796901624498	FEELER -1		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-13 02:02:19.125+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_line 4_m1796901643074	2026-12-12	Shift C (12AM-7AM)	line 4	4	m1796901643074	AGNI -110	N. Chikhale	item_4_s_p_1796377323973	4-S.Pp	Top Drilling Operation	8	3	0	240.00	0.00	0.00	0.00		2026-12-13 02:02:19.125+00	45.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_line 4_m1796901656916	2026-12-12	Shift C (12AM-7AM)	line 4	5	m1796901656916	HMT-112		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-13 02:02:19.125+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_line 4_m1796901673643	2026-12-12	Shift C (12AM-7AM)	line 4	6	m1796901673643	SUPERMAX-1		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-13 02:02:19.125+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_line 4_m1796901693962	2026-12-12	Shift C (12AM-7AM)	line 4	7	m1796901693962	TOPPER-1100		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-13 02:02:19.126+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_line 4_m1796901709838	2026-12-12	Shift C (12AM-7AM)	line 4	8	m1796901709838	MAKINO - 130	S.Lillhare	item_nef_4_1796974053497	NEF-4-P-TYPE	Vs +VG +Oil Gallery	23	21	0	0.00	20.00	0.00	0.00		2026-12-13 02:02:19.126+00	16.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	19.00	0.00	0.00	0.00
2026-12-12_Shift C (12AM-7AM)_line 4_m1796901740872	2026-12-12	Shift C (12AM-7AM)	line 4	9	m1796901740872	BFW-107		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-13 02:02:19.126+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_line 4_m1796901599884	2026-12-13	Shift A (7AM-3:30PM)	line 4	2	m1796901599884	BFW-60	R. Neware	item_4_s_p_1796377218125	4-S.Pp	Bottom Finish Milling	51	0	0	465.00	0.00	0.00	0.00		2026-12-13 10:00:57.667+00	9.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_Line 1_m_102_1795076439589	2026-12-13	Shift A (7AM-3:30PM)	Line 1	1	m_102_1795076439589	WMW(V)-102	S. Sahare	item_4_s_p_1796377323973	4-S.Pp	Bottom-Rough-Milling	38	5	0	345.00	0.00	0.00	0.00		2026-12-13 10:02:12.999+00	12.00	465.00	0.00	0.00	1	f	60.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_line 4_m1796901643074	2026-12-13	Shift A (7AM-3:30PM)	line 4	4	m1796901643074	AGNI -110	No Operater	\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-13 10:02:29.117+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_line 4_m1796901656916	2026-12-13	Shift A (7AM-3:30PM)	line 4	5	m1796901656916	HMT-112	No Operater	\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-13 10:02:42.029+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_line 4_m1796901673643	2026-12-13	Shift A (7AM-3:30PM)	line 4	6	m1796901673643	SUPERMAX-1	No Operater	\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-13 10:02:51.657+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_Line 1_m_2_1795076496861	2026-12-13	Shift A (7AM-3:30PM)	Line 1	3	m_2_1795076496861	FEELER-2	No Operater	\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-13 10:03:14.406+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_Line 1_m_97_1795076528245	2026-12-13	Shift A (7AM-3:30PM)	Line 1	4	m_97_1795076528245	DUPLEX-97	No Operater	\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-13 10:03:20.374+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_Line 1_m_45_1795076599362	2026-12-13	Shift A (7AM-3:30PM)	Line 1	5	m_45_1795076599362	WMW-45	No Operater	\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-13 10:03:29.249+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_Line 1_m_64_1795076695494	2026-12-13	Shift A (7AM-3:30PM)	Line 1	9	m_64_1795076695494	R-D-64	No.Opertar	\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-13 10:05:40.567+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_Line 1_m_129_1795076715163	2026-12-13	Shift A (7AM-3:30PM)	Line 1	10	m_129_1795076715163	MEKENO-129	No Operater	\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-13 10:05:44.301+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_Line 2_m1794806899884	2026-12-13	Shift A (7AM-3:30PM)	Line 2	6	m1794806899884	BFW(H)-62	No Operater	\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-13 10:14:33.715+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_Line 2_m1794806992256	2026-12-13	Shift A (7AM-3:30PM)	Line 2	7	m1794806992256	MAKINO SLIM -38	No Operater	\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-13 10:14:37.819+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_Line 2_m1794807288800	2026-12-13	Shift A (7AM-3:30PM)	Line 2	8	m1794807288800	CCCP-131	S.Bhagat	item_4_s_p_1796377323973	4-S.Pp	Top-Finish-Milling	38	2	0	291.00	0.00	0.00	0.00		2026-12-13 10:15:27.714+00	12.00	465.00	0.00	90.00	1	f	60.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_Line 2_m1794807031457	2026-12-13	Shift A (7AM-3:30PM)	Line 2	9	m1794807031457	SUPERMAX-04	No Operater	\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-13 10:15:33.639+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_Line 3_m_30_1796297205700	2026-12-13	Shift A (7AM-3:30PM)	Line 3	1	m_30_1796297205700	WMW-30	R.Chaure	item_nef_4_1796974053497	NEF-4-P-TYPE	Top rough milling	34	26	0	0.00	0.00	0.00	0.00		2026-12-13 09:50:24.165+00	13.50	465.00	0.00	24.00	1	f	60.00	0.00	f	f	30.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_Line 3_m_125_1796297508716	2026-12-13	Shift A (7AM-3:30PM)	Line 3	2	m_125_1796297508716	BFW-125	No Operater	item_4_s_p_1796377323973	4-S.Pp	Bottom Rough	31	0	0	465.00	0.00	0.00	0.00		2026-12-13 09:50:47.027+00	15.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_Line 3_m_1200_1796297541363	2026-12-13	Shift A (7AM-3:30PM)	Line 3	3	m_1200_1796297541363	FEELAR-1200	S.barde	item_4_s_p_1796377323973	4-S.Pp	Bottom Dowel	38	1	0	273.00	0.00	0.00	0.00		2026-12-13 09:51:53.019+00	12.00	465.00	0.00	120.00	1	f	60.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_Line 3_m_21_1796297591740	2026-12-13	Shift A (7AM-3:30PM)	Line 3	4	m_21_1796297591740	SANCO-21	No Operater	item_4_s_p_1796377323973	4-S.Pp	injector pad mill	27	0	0	465.00	0.00	0.00	0.00		2026-12-13 09:52:13.091+00	17.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_Line 3_m_22_1796297609210	2026-12-13	Shift A (7AM-3:30PM)	Line 3	5	m_22_1796297609210	SANCO-22	No Operater	\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-13 09:52:28.011+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_Line 3_m_25_1796297623602	2026-12-13	Shift A (7AM-3:30PM)	Line 3	6	m_25_1796297623602	SANCO-25	S . Sheikh	item_itr_1797103461282	5073	SF	18	14	0	0.00	30.00	0.00	0.00		2026-12-13 09:54:30.039+00	25.00	465.00	0.00	0.00	1	f	60.00	0.00	f	f	25.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_Line 3_m_26_1796297637573	2026-12-13	Shift A (7AM-3:30PM)	Line 3	7	m_26_1796297637573	SANCO-26	No Operater	item_4_s_p_1796377323973	4-S.Pp	Side Finish Milling	16	0	0	465.00	0.00	0.00	0.00		2026-12-13 09:55:06.32+00	29.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_Line 3_m_80_1796297660322	2026-12-13	Shift A (7AM-3:30PM)	Line 3	8	m_80_1796297660322	S.GRINDER	S. Sangole	item_itr_1797088884874	11711	S.F	7	6	0	0.00	0.00	0.00	0.00		2026-12-13 09:56:44.987+00	60.00	398.57	0.00	0.00	1	f	38.57	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_Line 3_m_80_1796297660322_r2	2026-12-13	Shift A (7AM-3:30PM)	Line 3	8	m_80_1796297660322	S.GRINDER	S. Sangole	item_itr_1797103461282	5073	S.F	1	1	0	0.00	0.00	0.00	0.00		2026-12-13 09:56:44.987+00	60.00	66.43	0.00	0.00	2	f	6.43	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_Line 3_m_114_1796297676971	2026-12-13	Shift A (7AM-3:30PM)	Line 3	9	m_114_1796297676971	SERDI-114	No.Opertar	item_40038_1796982595004	Ur		0	0	0	0.00	0.00	0.00	465.00		2026-12-13 09:57:37.566+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_line 4_m1796901569412	2026-12-13	Shift A (7AM-3:30PM)	line 4	1	m1796901569412	JIUH -YEH - 29	No Operater	\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-13 10:00:47.439+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_line 4_m1796901624498	2026-12-13	Shift A (7AM-3:30PM)	line 4	3	m1796901624498	FEELER -1	p.patle	item_nef_4_1796974053497	NEF-4-P-TYPE	MB Operation	38	19	0	177.00	0.00	0.00	0.00		2026-12-13 10:02:14.037+00	12.00	465.00	0.00	0.00	1	f	60.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_line 4_m1796901693962	2026-12-13	Shift A (7AM-3:30PM)	line 4	7	m1796901693962	TOPPER-1100	No Operater	\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-13 10:03:03.921+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_Line 1_m_13_1795076473854	2026-12-13	Shift A (7AM-3:30PM)	Line 1	2	m_13_1795076473854	JIUH-YEH-13	S.Masram	item_nef_4_1796974053497	NEF-4-P-TYPE	Top Finish Milling	35	23	0	36.00	20.00	0.00	0.00		2026-12-13 10:03:08.094+00	13.00	465.00	0.00	0.00	1	f	60.00	0.00	f	f	50.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_line 4_m1796901709838	2026-12-13	Shift A (7AM-3:30PM)	line 4	8	m1796901709838	MAKINO - 130	A.shendre	item_nef_4_1796974053497	NEF-4-P-TYPE	Vs +VG +Oil Gallery	29	22	0	0.00	0.00	0.00	0.00		2026-12-13 10:04:00.642+00	16.00	465.00	25.00	0.00	1	f	60.00	0.00	f	f	28.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_line 4_m1796901740872	2026-12-13	Shift A (7AM-3:30PM)	line 4	9	m1796901740872	BFW-107	No Operater	\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-13 10:04:13.669+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_Line 1_m_31_1795076621316	2026-12-13	Shift A (7AM-3:30PM)	Line 1	6	m_31_1795076621316	WMW-31	D.Dongre	item_nef_4_1796974053497	NEF-4-P-TYPE	Side-Finish-Milling	38	21	0	109.00	0.00	0.00	0.00		2026-12-13 10:04:32.441+00	12.00	465.00	0.00	20.00	1	f	60.00	0.00	f	f	0.00	0.00	24.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_Line 1_m_121_1795076644617	2026-12-13	Shift A (7AM-3:30PM)	Line 1	7	m_121_1795076644617	MAZAK-121	R.Urade	item_4_s_p_1796377218125	4-S.Pp	injector	12	4	0	233.00	0.00	0.00	0.00		2026-12-13 10:05:01.791+00	38.00	465.00	20.00	0.00	1	f	60.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_Line 1_m_128_1795076674244	2026-12-13	Shift A (7AM-3:30PM)	Line 1	8	m_128_1795076674244	MAKENO-128	R.Umare	item_4_s_p_1796377218125	4-S.Pp	Valve Seat / Valve Guide	24	13	0	0.00	0.00	0.00	0.00		2026-12-13 10:05:36.293+00	19.00	465.00	0.00	0.00	1	f	60.00	0.00	f	f	158.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_Line 1_m_106_1795076738876	2026-12-13	Shift A (7AM-3:30PM)	Line 1	11	m_106_1795076738876	BFW-106	S.Prajapati	item_vst_1797059578660	VST	3rd Setup	3	2	0	65.00	0.00	0.00	0.00		2026-12-13 10:06:13.182+00	150.00	465.00	0.00	40.00	1	f	60.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_Line 2_m1794806331493	2026-12-13	Shift A (7AM-3:30PM)	Line 2	1	m1794806331493	PRECITIC-99	N.Dange	item_nef_4_1796974053497	NEF-4-P-TYPE	Bottom-Rough	58	28	0	141.00	0.00	0.00	0.00		2026-12-13 10:08:05.974+00	8.00	465.00	0.00	0.00	1	f	60.00	0.00	f	f	40.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_Line 2_m1794806659468	2026-12-13	Shift A (7AM-3:30PM)	Line 2	2	m1794806659468	AGNI-108	V.Baymore	item_nef_4_1796974053497	NEF-4-P-TYPE	Dowel	4	3	0	0.00	2.80	0.00	0.00		2026-12-13 10:11:07.01+00	16.00	65.17	2.80	0.00	1	f	10.16	0.00	t	f	1.40	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_Line 2_m1794806659468_r2	2026-12-13	Shift A (7AM-3:30PM)	Line 2	2	m1794806659468	AGNI-108	V.Baymore	item_nef_4_1796974053497	NEF-4-P-TYPE	Dowel	42	31	0	0.00	17.20	0.00	0.00		2026-12-13 10:11:07.01+00	9.50	399.83	17.20	0.00	2	f	62.34	0.00	t	f	8.60	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_Line 2_m1794806766894	2026-12-13	Shift A (7AM-3:30PM)	Line 2	3	m1794806766894	TOPPER TT-760-18	C.Shivankar	item_nef_4_1796974053497	NEF-4-P-TYPE	Injector	30	18	0	66.00	20.00	0.00	0.00		2026-12-13 10:12:22.605+00	15.50	465.00	20.00	0.00	1	f	60.00	0.00	f	f	20.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_Line 2_m1794806845149	2026-12-13	Shift A (7AM-3:30PM)	Line 2	4	m1794806845149	AMS-14	A.Uikey	item_nef_4_1796974053497	NEF-4-P-TYPE	Rear-Front Milling	30	21	0	34.00	10.00	0.00	0.00		2026-12-13 10:13:09.326+00	15.50	465.00	25.50	0.00	1	f	60.00	0.00	f	f	10.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_Line 2_m1794806871203	2026-12-13	Shift A (7AM-3:30PM)	Line 2	5	m1794806871203	DUPLEX-98	S. Bitlaye	item_nef_4_1796974053497	NEF-4-P-TYPE	Side-Rough-Milling	46	21	0	165.00	0.00	0.00	0.00		2026-12-13 10:14:28.502+00	10.00	465.00	0.00	0.00	1	f	60.00	0.00	f	f	30.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_Line 2_m1794807058599	2026-12-13	Shift A (7AM-3:30PM)	Line 2	10	m1794807058599	MAZAK-122	D.Giri	item_nef_4_1796974053497	NEF-4-P-TYPE	Top + Side Drilling	35	27	0	34.00	0.00	0.00	0.00		2026-12-13 10:15:59.616+00	13.00	465.00	20.00	0.00	1	f	60.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_Line 2_m1794807111190	2026-12-13	Shift A (7AM-3:30PM)	Line 2	11	m1794807111190	AGNI-109	R.Rathod	item_nef_4_1796974053497	NEF-4-P-TYPE	Top-Operation	58	27	0	108.00	0.00	0.00	0.00		2026-12-13 10:16:23.935+00	8.00	465.00	81.00	0.00	1	f	60.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift A (7AM-3:30PM)_Line 2_m1794807141176	2026-12-13	Shift A (7AM-3:30PM)	Line 2	12	m1794807141176	BFW-61	H.Misal	item_nef_4_1796974053497	NEF-4-P-TYPE	Bottom-Finish-Milling	58	27	0	88.00	0.00	0.00	0.00		2026-12-13 10:17:11.574+00	8.00	465.00	81.00	0.00	1	f	60.00	0.00	f	f	20.00	0.00	0.00	0.00
2026-12-13_Shift B (3:30PM-12AM)_line 4_m1796901569412	2026-12-13	Shift B (3:30PM-12AM)	line 4	1	m1796901569412	JIUH -YEH - 29	N.Chikhale / S.lilhare	item_nef_4_1796974053497	NEF-4-P-TYPE	Top Finish Milling	38	20	0	125.00	20.00	0.00	0.00		2026-12-13 18:46:02.914+00	12.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	60.00	0.00	20.00	0.00
2026-12-13_Shift B (3:30PM-12AM)_line 4_m1796901599884	2026-12-13	Shift B (3:30PM-12AM)	line 4	2	m1796901599884	BFW-60		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-13 18:46:02.914+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift B (3:30PM-12AM)_line 4_m1796901624498	2026-12-13	Shift B (3:30PM-12AM)	line 4	3	m1796901624498	FEELER -1	sanam	item_nef_4_1796974053497	NEF-4-P-TYPE	MB Operation	38	33	0	30.00	0.00	0.00	0.00		2026-12-13 18:46:02.914+00	12.00	465.00	0.00	0.00	1	f	39.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift B (3:30PM-12AM)_line 4_m1796901643074	2026-12-13	Shift B (3:30PM-12AM)	line 4	4	m1796901643074	AGNI -110		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-13 18:46:02.914+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift B (3:30PM-12AM)_line 4_m1796901656916	2026-12-13	Shift B (3:30PM-12AM)	line 4	5	m1796901656916	HMT-112		item_4_s_p_1796377323973	4-S.Pp	Bottom Dowel	0	0	0	0.00	0.00	0.00	0.00		2026-12-13 18:46:02.914+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift B (3:30PM-12AM)_line 4_m1796901673643	2026-12-13	Shift B (3:30PM-12AM)	line 4	6	m1796901673643	SUPERMAX-1		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-13 18:46:02.914+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift B (3:30PM-12AM)_line 4_m1796901693962	2026-12-13	Shift B (3:30PM-12AM)	line 4	7	m1796901693962	TOPPER-1100		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-13 18:46:02.914+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift B (3:30PM-12AM)_line 4_m1796901709838	2026-12-13	Shift B (3:30PM-12AM)	line 4	8	m1796901709838	MAKINO - 130	A.Bhandarkar	item_nef_4_1796974053497	NEF-4-P-TYPE	Vs +VG +Oil Gallery	29	28	0	0.00	0.00	0.00	0.00		2026-12-13 18:46:02.914+00	16.00	465.00	17.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift B (3:30PM-12AM)_line 4_m1796901740872	2026-12-13	Shift B (3:30PM-12AM)	line 4	9	m1796901740872	BFW-107		item_4_s_p_1796377323973	4-S.Pp	Side Drilling +Oil Hole +Push Rod	16	0	0	0.00	0.00	0.00	0.00		2026-12-13 18:46:02.914+00	29.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_Line 1_m_102_1795076439589	2026-12-14	Shift C (12AM-7AM)	Line 1	1	m_102_1795076439589	WMW(V)-102		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-15 01:25:14.611+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_Line 1_m_13_1795076473854	2026-12-14	Shift C (12AM-7AM)	Line 1	2	m_13_1795076473854	JIUH-YEH-13		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-15 01:25:14.611+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift C (12AM-7AM)_Line 3_m_30_1796297205700	2026-12-13	Shift C (12AM-7AM)	Line 3	1	m_30_1796297205700	WMW-30	C.Bhujade	item_nef_4_1796974053497	NEF-4-P-TYPE	Top rough milling	27	25	0	37.50	0.00	0.00	0.00		2026-12-14 01:32:59.577+00	13.50	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift C (12AM-7AM)_Line 3_m_125_1796297508716	2026-12-13	Shift C (12AM-7AM)	Line 3	2	m_125_1796297508716	BFW-125		item_4_s_p_1796377323973	4-S.Pp	Bottom Rough	25	0	0	375.00	0.00	0.00	0.00		2026-12-14 01:33:07.303+00	15.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift C (12AM-7AM)_Line 3_m_1200_1796297541363	2026-12-13	Shift C (12AM-7AM)	Line 3	3	m_1200_1796297541363	FEELAR-1200		item_4_s_p_1796377323973	4-S.Pp	Bottom Dowel	31	0	0	375.00	0.00	0.00	0.00		2026-12-14 01:33:13.072+00	12.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift C (12AM-7AM)_Line 3_m_21_1796297591740	2026-12-13	Shift C (12AM-7AM)	Line 3	4	m_21_1796297591740	SANCO-21		item_4_s_p_1796377323973	4-S.Pp	injector pad mill	22	0	0	375.00	0.00	0.00	0.00		2026-12-14 01:33:18.514+00	17.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift C (12AM-7AM)_Line 3_m_22_1796297609210	2026-12-13	Shift C (12AM-7AM)	Line 3	5	m_22_1796297609210	SANCO-22		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-14 01:33:22.619+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift C (12AM-7AM)_Line 3_m_25_1796297623602	2026-12-13	Shift C (12AM-7AM)	Line 3	6	m_25_1796297623602	SANCO-25	No Operater	item_itr_1797103461282	5073	SF	12	0	0	0.00	0.00	0.00	375.00		2026-12-14 01:33:26.653+00	30.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift C (12AM-7AM)_Line 3_m_26_1796297637573	2026-12-13	Shift C (12AM-7AM)	Line 3	7	m_26_1796297637573	SANCO-26		item_4_s_p_1796377323973	4-S.Pp	Side Finish Milling	12	0	0	375.00	0.00	0.00	0.00		2026-12-14 01:33:32.173+00	29.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift C (12AM-7AM)_Line 3_m_80_1796297660322	2026-12-13	Shift C (12AM-7AM)	Line 3	8	m_80_1796297660322	S.GRINDER	O.P.Singh	item_itr_1797103461282	5073	S.F	6	6	0	0.00	0.00	0.00	0.00		2026-12-14 01:35:20.384+00	60.00	375.00	0.00	0.00	1	f	15.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift C (12AM-7AM)_Line 3_m_114_1796297676971	2026-12-13	Shift C (12AM-7AM)	Line 3	9	m_114_1796297676971	SERDI-114	A.Sontake	item_40038_1796982595004	Ur	T/B grinding	9	5	0	0.00	0.00	0.00	175.00		2026-12-14 01:36:27.363+00	40.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_Line 1_m_106_1795076738876	2026-12-14	Shift C (12AM-7AM)	Line 1	11	m_106_1795076738876	BFW-106		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-15 01:25:14.611+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_Line 2_m1794806331493	2026-12-14	Shift C (12AM-7AM)	Line 2	1	m1794806331493	PRECITIC-99	S.Thakre	item_nef_4_1797196687729	NEF-4-P-TYPE	Bottom-Rough	46	19	0	223.00	0.00	0.00	0.00		2026-12-15 01:33:55.485+00	8.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_Line 2_m1794806659468	2026-12-14	Shift C (12AM-7AM)	Line 2	2	m1794806659468	AGNI-108	p.ukey	item_nef_4_1797196687729	NEF-4-P-TYPE	Dowel	29	24	0	0.00	0.00	0.00	0.00		2026-12-15 01:33:55.485+00	9.50	277.60	49.60	0.00	1	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-13_Shift C (12AM-7AM)_line 4_m1796901569412	2026-12-13	Shift C (12AM-7AM)	line 4	1	m1796901569412	JIUH -YEH - 29	N. Chikhale	item_nef_4_1796974053497	NEF-4-P-TYPE	Top Finish Milling	31	23	0	69.00	0.00	0.00	0.00		2026-12-14 01:41:45.756+00	12.00	375.00	30.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift C (12AM-7AM)_line 4_m1796901599884	2026-12-13	Shift C (12AM-7AM)	line 4	2	m1796901599884	BFW-60		item_4_s_p_1796377323973	4-S.Pp	Bottom Finish Milling	41	0	0	375.00	0.00	0.00	0.00		2026-12-14 01:41:45.756+00	9.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift C (12AM-7AM)_line 4_m1796901624498	2026-12-13	Shift C (12AM-7AM)	line 4	3	m1796901624498	FEELER -1	S.Thikare	item_nef_4_1796974053497	NEF-4-P-TYPE	MB Operation	31	27	0	21.00	0.00	0.00	0.00		2026-12-14 01:41:45.757+00	12.00	375.00	30.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift C (12AM-7AM)_line 4_m1796901643074	2026-12-13	Shift C (12AM-7AM)	line 4	4	m1796901643074	AGNI -110		item_4_s_p_1796377323973	4-S.Pp	Top Drilling Operation	8	0	0	375.00	0.00	0.00	0.00		2026-12-14 01:41:45.757+00	45.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift C (12AM-7AM)_line 4_m1796901656916	2026-12-13	Shift C (12AM-7AM)	line 4	5	m1796901656916	HMT-112		\N			0	0	0	0.00	0.00	0.00	375.00		2026-12-14 01:41:45.757+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift C (12AM-7AM)_line 4_m1796901673643	2026-12-13	Shift C (12AM-7AM)	line 4	6	m1796901673643	SUPERMAX-1		item_a_4_1795151636759	A-4	Dowel	34	0	0	375.00	0.00	0.00	0.00		2026-12-14 01:41:45.757+00	11.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_Line 2_m1794806659468_r2	2026-12-14	Shift C (12AM-7AM)	Line 2	2	m1794806659468	AGNI-108	p.ukey	item_nef_4_1797196687729	NEF-4-P-TYPE	Dowel	6	5	0	0.00	0.00	0.00	0.00		2026-12-15 01:33:55.485+00	16.00	97.40	17.40	0.00	2	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_Line 2_m1794806766894	2026-12-14	Shift C (12AM-7AM)	Line 2	3	m1794806766894	TOPPER TT-760-18	P.Dandekar	item_nef_4_1797196687729	NEF-4-P-TYPE	Injector	24	19	0	20.50	20.00	0.00	0.00		2026-12-15 01:33:55.485+00	15.50	375.00	20.00	20.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_Line 2_m1794806845149	2026-12-14	Shift C (12AM-7AM)	Line 2	4	m1794806845149	AMS-14	R.Kargaokar	item_nef_4_1797196687729	NEF-4-P-TYPE	Rear-Front Milling	24	21	0	0.00	14.00	0.00	0.00		2026-12-15 01:33:55.485+00	15.50	375.00	25.50	10.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_Line 2_m1794806871203	2026-12-14	Shift C (12AM-7AM)	Line 2	5	m1794806871203	DUPLEX-98	S.Undiryale	item_nef_4_1797196687729	NEF-4-P-TYPE	Side-Rough-Milling	37	31	0	65.00	0.00	0.00	0.00		2026-12-15 01:33:55.485+00	10.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_Line 2_m1794806899884	2026-12-14	Shift C (12AM-7AM)	Line 2	6	m1794806899884	BFW(H)-62		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-15 01:33:55.485+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_Line 2_m1794806992256	2026-12-14	Shift C (12AM-7AM)	Line 2	7	m1794806992256	MAKINO SLIM -38		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-15 01:33:55.485+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_Line 2_m1794807288800	2026-12-14	Shift C (12AM-7AM)	Line 2	8	m1794807288800	CCCP-131		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-15 01:33:55.485+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_Line 2_m1794807031457	2026-12-14	Shift C (12AM-7AM)	Line 2	9	m1794807031457	SUPERMAX-04		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-15 01:33:55.485+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift C (12AM-7AM)_line 4_m1796901693962	2026-12-13	Shift C (12AM-7AM)	line 4	7	m1796901693962	TOPPER-1100		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-14 01:41:45.757+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift C (12AM-7AM)_line 4_m1796901709838	2026-12-13	Shift C (12AM-7AM)	line 4	8	m1796901709838	MAKINO - 130	v.ukey	item_nef_4_1796974053497	NEF-4-P-TYPE	Vs+Vg+Oil Gallery+S.D	17	15	0	0.00	0.00	0.00	0.00		2026-12-14 01:41:45.757+00	22.00	375.00	15.00	30.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-13_Shift C (12AM-7AM)_line 4_m1796901740872	2026-12-13	Shift C (12AM-7AM)	line 4	9	m1796901740872	BFW-107		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-14 01:41:45.757+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift A (7AM-3:30PM)_Line 3_m_30_1796297205700	2026-12-14	Shift A (7AM-3:30PM)	Line 3	1	m_30_1796297205700	WMW-30	R.Chaure	item_nef_4_1797196687729	NEF-4-P-TYPE	Top rough milling	34	24	0	0.00	0.00	0.00	0.00		2026-12-14 09:53:25.178+00	13.50	465.00	90.00	0.00	1	f	0.00	0.00	f	f	51.00	0.00	0.00	0.00
2026-12-14_Shift A (7AM-3:30PM)_Line 3_m_125_1796297508716	2026-12-14	Shift A (7AM-3:30PM)	Line 3	2	m_125_1796297508716	BFW-125	S.barde	item_4_s_p_1796377323973	4-S.Pp	Bottom Rough	31	9	0	330.00	0.00	0.00	0.00		2026-12-14 09:54:31.35+00	15.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift A (7AM-3:30PM)_Line 3_m_1200_1796297541363	2026-12-14	Shift A (7AM-3:30PM)	Line 3	3	m_1200_1796297541363	FEELAR-1200	S . Sheikh	item_4_s_p_1796377323973	4-S.Pp	Bottom Dowel	38	2	0	150.00	0.00	0.00	0.00		2026-12-14 09:55:42.738+00	12.00	465.00	0.00	291.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift A (7AM-3:30PM)_Line 3_m_21_1796297591740	2026-12-14	Shift A (7AM-3:30PM)	Line 3	4	m_21_1796297591740	SANCO-21	No.Opertar	item_4_s_p_1796377323973	4-S.Pp	injector pad mill	27	0	0	465.00	0.00	0.00	0.00		2026-12-14 09:56:06.63+00	17.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift A (7AM-3:30PM)_Line 3_m_22_1796297609210	2026-12-14	Shift A (7AM-3:30PM)	Line 3	5	m_22_1796297609210	SANCO-22	No Operater	\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-14 09:56:21.098+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift A (7AM-3:30PM)_Line 3_m_25_1796297623602	2026-12-14	Shift A (7AM-3:30PM)	Line 3	6	m_25_1796297623602	SANCO-25	S . Sheikh	item_itr_1797103461282	5073	SF	18	6	0	0.00	0.00	0.00	315.00		2026-12-14 09:57:04.619+00	25.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift A (7AM-3:30PM)_Line 3_m_26_1796297637573	2026-12-14	Shift A (7AM-3:30PM)	Line 3	7	m_26_1796297637573	SANCO-26	No Operater	item_4_s_p_1796377323973	4-S.Pp	Side Finish Milling	16	0	0	465.00	0.00	0.00	0.00		2026-12-14 09:57:37.897+00	29.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift A (7AM-3:30PM)_Line 3_m_80_1796297660322	2026-12-14	Shift A (7AM-3:30PM)	Line 3	8	m_80_1796297660322	S.GRINDER	S. Sangole	item_itr_1797103461282	5073	S.F	7	7	0	0.00	0.00	0.00	0.00		2026-12-14 09:58:19.422+00	60.00	465.00	30.00	0.00	1	f	15.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift A (7AM-3:30PM)_Line 3_m_114_1796297676971	2026-12-14	Shift A (7AM-3:30PM)	Line 3	9	m_114_1796297676971	SERDI-114	No Operater	\N			0	0	0	0.00	0.00	0.00	465.00		2026-12-14 09:58:42.643+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift A (7AM-3:30PM)_Line 1_m_102_1795076439589	2026-12-14	Shift A (7AM-3:30PM)	Line 1	1	m_102_1795076439589	WMW(V)-102	S. Sahare	item_4_s_p_1796377323973	4-S.Pp	Bottom-Rough-Milling	38	25	0	165.00	0.00	0.00	0.00		2026-12-14 10:14:18.851+00	12.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift A (7AM-3:30PM)_Line 1_m_13_1795076473854	2026-12-14	Shift A (7AM-3:30PM)	Line 1	2	m_13_1795076473854	JIUH-YEH-13	No Operater	item_nef_4_1796974053497	NEF-4-P-TYPE	Top Finish Milling	35	0	0	0.00	0.00	0.00	465.00		2026-12-14 10:14:18.851+00	13.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift A (7AM-3:30PM)_Line 2_m1794806899884	2026-12-14	Shift A (7AM-3:30PM)	Line 2	6	m1794806899884	BFW(H)-62		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-14 10:14:08.323+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift A (7AM-3:30PM)_Line 2_m1794806992256	2026-12-14	Shift A (7AM-3:30PM)	Line 2	7	m1794806992256	MAKINO SLIM -38		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-14 10:14:08.323+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift A (7AM-3:30PM)_line 4_m1796901569412	2026-12-14	Shift A (7AM-3:30PM)	line 4	1	m1796901569412	JIUH -YEH - 29	R.Neware	item_nef_4_1797196687729	NEF-4-P-TYPE	Top Finish Milling	38	26	0	78.00	0.00	0.00	0.00		2026-12-14 10:07:19.379+00	12.00	465.00	15.00	60.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift A (7AM-3:30PM)_Line 2_m1794806331493	2026-12-14	Shift A (7AM-3:30PM)	Line 2	1	m1794806331493	PRECITIC-99	S.Masram	item_nef_4_1796974053497	NEF-4-P-TYPE	Bottom-Rough	58	29	0	203.00	0.00	0.00	0.00		2026-12-14 10:14:08.323+00	8.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	30.00	0.00	0.00	0.00
2026-12-14_Shift A (7AM-3:30PM)_Line 2_m1794806659468	2026-12-14	Shift A (7AM-3:30PM)	Line 2	2	m1794806659468	AGNI-108	V.Baymore	item_nef_4_1796974053497	NEF-4-P-TYPE	Dowel	1	1	0	3.40	0.00	0.00	0.00		2026-12-14 10:14:08.323+00	16.00	20.24	0.85	0.00	1	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-14_Shift A (7AM-3:30PM)_Line 2_m1794806659468_r2	2026-12-14	Shift A (7AM-3:30PM)	Line 2	2	m1794806659468	AGNI-108	V.Baymore	item_nef_4_1797196687729	NEF-4-P-TYPE	Dowel	47	37	0	74.60	0.00	0.00	0.00		2026-12-14 10:14:08.323+00	9.50	444.76	18.65	0.00	2	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-14_Shift A (7AM-3:30PM)_Line 2_m1794806766894	2026-12-14	Shift A (7AM-3:30PM)	Line 2	3	m1794806766894	TOPPER TT-760-18	N.meshram	item_nef_4_1796974053497	NEF-4-P-TYPE	Injector	30	24	0	0.00	60.00	0.00	0.00		2026-12-14 10:14:08.323+00	15.50	465.00	20.00	0.00	1	f	0.00	0.00	f	f	13.00	0.00	0.00	0.00
2026-12-14_Shift A (7AM-3:30PM)_Line 2_m1794806845149	2026-12-14	Shift A (7AM-3:30PM)	Line 2	4	m1794806845149	AMS-14	A.Uikey	item_nef_4_1796974053497	NEF-4-P-TYPE	Rear-Front Milling	30	23	0	0.00	23.50	0.00	0.00		2026-12-14 10:14:08.323+00	15.50	465.00	25.00	0.00	1	f	0.00	0.00	f	f	60.00	0.00	0.00	0.00
2026-12-14_Shift A (7AM-3:30PM)_Line 2_m1794806871203	2026-12-14	Shift A (7AM-3:30PM)	Line 2	5	m1794806871203	DUPLEX-98	S. Bitlaye	item_nef_4_1796974053497	NEF-4-P-TYPE	Side-Rough-Milling	46	13	0	0.00	0.00	0.00	0.00		2026-12-14 10:14:08.323+00	10.00	465.00	335.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift A (7AM-3:30PM)_Line 2_m1794807288800	2026-12-14	Shift A (7AM-3:30PM)	Line 2	8	m1794807288800	CCCP-131	H.Misal	item_4_s_p_1796377323973	4-S.Pp	Top-Finish-Milling	38	22	0	201.00	0.00	0.00	0.00		2026-12-14 10:14:08.323+00	12.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift A (7AM-3:30PM)_Line 2_m1794807031457	2026-12-14	Shift A (7AM-3:30PM)	Line 2	9	m1794807031457	SUPERMAX-04		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-14 10:14:08.323+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift A (7AM-3:30PM)_Line 2_m1794807058599	2026-12-14	Shift A (7AM-3:30PM)	Line 2	10	m1794807058599	MAZAK-122	S.Prajapati	item_nef_4_1797196687729	NEF-4-P-TYPE	Top + Side Drilling	66	12	0	0.00	0.00	0.00	0.00		2026-12-14 10:14:08.323+00	7.00	465.00	381.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift A (7AM-3:30PM)_Line 2_m1794807111190	2026-12-14	Shift A (7AM-3:30PM)	Line 2	11	m1794807111190	AGNI-109	S.Khangare	item_nef_4_1797196687729	NEF-4-P-TYPE	Top-Operation	58	8	0	377.00	0.00	0.00	0.00		2026-12-14 10:14:08.323+00	8.00	465.00	24.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift A (7AM-3:30PM)_Line 1_m_128_1795076674244_r2	2026-12-14	Shift A (7AM-3:30PM)	Line 1	8	m_128_1795076674244	MAKENO-128	R.Umare	item_4_s_p_1796377323973	4-S.Pp	S/D WP	7	1	0	0.00	0.00	0.00	0.00		2026-12-14 10:14:18.851+00	10.00	69.40	0.00	17.91	2	f	41.49	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-14_Shift A (7AM-3:30PM)_Line 1_m_64_1795076695494	2026-12-14	Shift A (7AM-3:30PM)	Line 1	9	m_64_1795076695494	R-D-64		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-14 10:14:18.851+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift A (7AM-3:30PM)_Line 1_m_106_1795076738876	2026-12-14	Shift A (7AM-3:30PM)	Line 1	11	m_106_1795076738876	BFW-106	S.Prajapati	item_vst_1797059578660	VST	3rd Setup	3	0	0	0.00	0.00	0.00	0.00		2026-12-14 10:14:18.851+00	150.00	465.00	0.00	465.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift A (7AM-3:30PM)_Line 2_m1794807141176	2026-12-14	Shift A (7AM-3:30PM)	Line 2	12	m1794807141176	BFW-61	R.Rathod	item_nef_4_1796974053497	NEF-4-P-TYPE	Bottom-Finish-Milling	58	6	0	399.00	0.00	0.00	0.00		2026-12-14 10:14:08.323+00	8.00	465.00	18.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift A (7AM-3:30PM)_Line 1_m_2_1795076496861	2026-12-14	Shift A (7AM-3:30PM)	Line 1	3	m_2_1795076496861	FEELER-2		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-14 10:14:18.851+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift A (7AM-3:30PM)_Line 1_m_97_1795076528245	2026-12-14	Shift A (7AM-3:30PM)	Line 1	4	m_97_1795076528245	DUPLEX-97		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-14 10:14:18.851+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift A (7AM-3:30PM)_Line 1_m_45_1795076599362	2026-12-14	Shift A (7AM-3:30PM)	Line 1	5	m_45_1795076599362	WMW-45		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-14 10:14:18.851+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift A (7AM-3:30PM)_Line 1_m_31_1795076621316	2026-12-14	Shift A (7AM-3:30PM)	Line 1	6	m_31_1795076621316	WMW-31	D.Dongre	item_nef_4_1797196687729	NEF-4-P-TYPE	Side-Finish-Milling	38	20	0	195.00	0.00	0.00	0.00		2026-12-14 10:14:18.851+00	12.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	30.00	0.00	0.00	0.00
2026-12-14_Shift A (7AM-3:30PM)_Line 1_m_121_1795076644617	2026-12-14	Shift A (7AM-3:30PM)	Line 1	7	m_121_1795076644617	MAZAK-121	R.Urade	item_4_s_p_1796377323973	4-S.Pp	injector	12	0	0	465.00	0.00	0.00	0.00		2026-12-14 10:14:18.851+00	38.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift A (7AM-3:30PM)_Line 1_m_128_1795076674244	2026-12-14	Shift A (7AM-3:30PM)	Line 1	8	m_128_1795076674244	MAKENO-128	R.Umare	item_4_s_p_1796377323973	4-S.Pp	Valve Seat / Valve Guide	21	3	0	0.00	0.00	0.00	0.00		2026-12-14 10:14:18.851+00	19.00	395.60	0.00	102.09	1	f	236.51	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-14_Shift A (7AM-3:30PM)_Line 1_m_129_1795076715163	2026-12-14	Shift A (7AM-3:30PM)	Line 1	10	m_129_1795076715163	MEKENO-129		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-14 10:14:18.851+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift A (7AM-3:30PM)_line 4_m1796901740872	2026-12-14	Shift A (7AM-3:30PM)	line 4	9	m1796901740872	BFW-107		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-14 10:16:13.872+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_Line 3_m_30_1796297205700	2026-12-14	Shift C (12AM-7AM)	Line 3	1	m_30_1796297205700	WMW-30	C.Bhujade	it_mef_t3_top_operation	MEF TIER-III	top Rough	27	16	0	0.00	0.00	0.00	0.00		2026-12-15 00:58:58.442+00	13.50	375.00	0.00	159.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_Line 3_m_125_1796297508716	2026-12-14	Shift C (12AM-7AM)	Line 3	2	m_125_1796297508716	BFW-125		\N			0	0	0	0.00	0.00	0.00	375.00		2026-12-15 00:58:58.442+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_Line 3_m_1200_1796297541363	2026-12-14	Shift C (12AM-7AM)	Line 3	3	m_1200_1796297541363	FEELAR-1200		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-15 00:58:58.442+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_Line 3_m_21_1796297591740	2026-12-14	Shift C (12AM-7AM)	Line 3	4	m_21_1796297591740	SANCO-21		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-15 00:58:58.442+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_Line 3_m_22_1796297609210	2026-12-14	Shift C (12AM-7AM)	Line 3	5	m_22_1796297609210	SANCO-22		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-15 00:58:58.442+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_Line 3_m_25_1796297623602	2026-12-14	Shift C (12AM-7AM)	Line 3	6	m_25_1796297623602	SANCO-25	p.bhadang	item_itr_1797103461282	5073	SF	12	11	0	45.00	0.00	0.00	0.00		2026-12-15 00:58:58.442+00	30.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_Line 3_m_26_1796297637573	2026-12-14	Shift C (12AM-7AM)	Line 3	7	m_26_1796297637573	SANCO-26		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-15 00:58:58.442+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_Line 3_m_80_1796297660322	2026-12-14	Shift C (12AM-7AM)	Line 3	8	m_80_1796297660322	S.GRINDER	O.P.Singh	item_itr_1797103461282	5073	S.F	6	6	0	0.00	0.00	0.00	0.00		2026-12-15 00:58:58.442+00	60.00	375.00	0.00	0.00	1	f	15.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_Line 3_m_114_1796297676971	2026-12-14	Shift C (12AM-7AM)	Line 3	9	m_114_1796297676971	SERDI-114	A.Sontake	item_40038_1797279701670	Ur	V\\S Cutting	7	7	0	0.00	0.00	0.00	0.00		2026-12-15 00:58:58.442+00	40.00	283.78	0.00	0.00	1	f	3.78	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_Line 3_m_114_1796297676971_r2	2026-12-14	Shift C (12AM-7AM)	Line 3	9	m_114_1796297676971	SERDI-114	A.Sontake	item_5074_1796903563347	Ur	T/B grinding	3	3	0	0.00	0.00	0.00	0.00		2026-12-15 00:58:58.443+00	30.00	91.22	0.00	0.00	2	f	1.22	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_line 4_m1796901569412	2026-12-14	Shift C (12AM-7AM)	line 4	1	m1796901569412	JIUH -YEH - 29	N. Chikhale	item_nef_4_1794912366297	NEF-4-P-TYPE	Top Finish Milling	15	9	0	0.00	0.00	0.00	0.00		2026-12-15 01:11:23.324+00	12.00	177.63	9.47	51.63	1	f	8.53	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_line 4_m1796901643074	2026-12-14	Shift C (12AM-7AM)	line 4	4	m1796901643074	AGNI -110	No Operater	item_4_s_p_1796377323973	4-S.Pp	Top Drilling Operation	8	0	0	0.00	0.00	0.00	375.00		2026-12-15 01:11:23.324+00	45.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_Line 1_m_121_1795076644617	2026-12-15	Shift A (7AM-3:30PM)	Line 1	7	m_121_1795076644617	MAZAK-121		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-15 10:01:49.473+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_Line 1_m_64_1795076695494	2026-12-15	Shift A (7AM-3:30PM)	Line 1	9	m_64_1795076695494	R-D-64		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-15 10:02:54.971+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_Line 1_m_129_1795076715163	2026-12-15	Shift A (7AM-3:30PM)	Line 1	10	m_129_1795076715163	MEKENO-129		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-15 10:03:00.605+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_Line 1_m_106_1795076738876	2026-12-15	Shift A (7AM-3:30PM)	Line 1	11	m_106_1795076738876	BFW-106	C.Shivankar	item_mef_t3_1797325046895_1	MEF TIER-III	Rear-Front-Side-Finish-milling	25	8	0	281.00	0.00	0.00	0.00		2026-12-15 10:03:58.809+00	18.00	465.00	40.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_line 4_m1796901569412_r2	2026-12-14	Shift C (12AM-7AM)	line 4	1	m1796901569412	JIUH -YEH - 29	N. Chikhale	item_mef_t3_1797296638025	MEF TIER-III	Top Finish Milling	16	10	0	0.00	0.00	0.00	0.00		2026-12-15 01:11:23.324+00	12.00	197.37	10.53	57.37	2	f	9.47	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_line 4_m1796901599884	2026-12-14	Shift C (12AM-7AM)	line 4	2	m1796901599884	BFW-60	No Operater	item_4_s_p_1796377323973	4-S.Pp	Bottom Finish Milling	41	0	0	0.00	0.00	0.00	375.00		2026-12-15 01:11:23.324+00	9.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_line 4_m1796901624498	2026-12-14	Shift C (12AM-7AM)	line 4	3	m1796901624498	FEELER -1	S.Thikare	item_nef_4_1797196687729	NEF-4-P-TYPE	MB Operation	31	26	0	0.00	0.00	0.00	0.00		2026-12-15 01:11:23.324+00	12.00	375.00	60.00	0.00	1	f	3.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_line 4_m1796901656916	2026-12-14	Shift C (12AM-7AM)	line 4	5	m1796901656916	HMT-112	No Operater	item_4_s_p_1796377323973	4-S.Pp	Top Drilling Operation	0	0	0	0.00	0.00	0.00	375.00		2026-12-15 01:11:23.324+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_line 4_m1796901673643	2026-12-14	Shift C (12AM-7AM)	line 4	6	m1796901673643	SUPERMAX-1		item_a_4_1796974493262	A-4	Dowel	34	0	0	375.00	0.00	0.00	0.00		2026-12-15 01:11:23.324+00	11.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_line 4_m1796901693962	2026-12-14	Shift C (12AM-7AM)	line 4	7	m1796901693962	TOPPER-1100		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-15 01:11:23.324+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_line 4_m1796901709838	2026-12-14	Shift C (12AM-7AM)	line 4	8	m1796901709838	MAKINO - 130	A.Shreerame	item_nef_4_1797196687729	NEF-4-P-TYPE	Vs+Vg+Oil Gallery+S.D	23	13	0	0.00	158.00	0.00	0.00		2026-12-15 01:11:23.324+00	16.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	9.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_line 4_m1796901740872	2026-12-14	Shift C (12AM-7AM)	line 4	9	m1796901740872	BFW-107		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-15 01:11:23.324+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_Line 1_m_2_1795076496861	2026-12-14	Shift C (12AM-7AM)	Line 1	3	m_2_1795076496861	FEELER-2		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-15 01:25:14.611+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_Line 1_m_97_1795076528245	2026-12-14	Shift C (12AM-7AM)	Line 1	4	m_97_1795076528245	DUPLEX-97		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-15 01:25:14.611+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_Line 1_m_45_1795076599362	2026-12-14	Shift C (12AM-7AM)	Line 1	5	m_45_1795076599362	WMW-45		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-15 01:25:14.611+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_Line 1_m_31_1795076621316	2026-12-14	Shift C (12AM-7AM)	Line 1	6	m_31_1795076621316	WMW-31	V.KAGDE	item_nef_4_1797196687729	NEF-4-P-TYPE	Side-Finish-Milling	31	21	0	93.00	0.00	0.00	0.00		2026-12-15 01:25:14.611+00	12.00	375.00	0.00	30.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_Line 1_m_121_1795076644617	2026-12-14	Shift C (12AM-7AM)	Line 1	7	m_121_1795076644617	MAZAK-121		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-15 01:25:14.611+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_Line 1_m_128_1795076674244	2026-12-14	Shift C (12AM-7AM)	Line 1	8	m_128_1795076674244	MAKENO-128		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-15 01:25:14.611+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_Line 1_m_64_1795076695494	2026-12-14	Shift C (12AM-7AM)	Line 1	9	m_64_1795076695494	R-D-64		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-15 01:25:14.611+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_Line 1_m_129_1795076715163	2026-12-14	Shift C (12AM-7AM)	Line 1	10	m_129_1795076715163	MEKENO-129		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-15 01:25:14.611+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_Line 2_m1794807058599	2026-12-14	Shift C (12AM-7AM)	Line 2	10	m1794807058599	MAZAK-122	s.wasnik	item_nef_4_1796974053497	NEF-4-P-TYPE	Top + Side Drilling	28	17	0	44.00	0.00	0.00	0.00		2026-12-15 01:33:55.485+00	13.00	375.00	20.00	90.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_Line 2_m1794807111190	2026-12-14	Shift C (12AM-7AM)	Line 2	11	m1794807111190	AGNI-109	A.Shende	item_nef_4_1796974053497	NEF-4-P-TYPE	Top-Operation	46	15	0	190.00	0.00	0.00	0.00		2026-12-15 01:33:55.485+00	8.00	375.00	65.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-14_Shift C (12AM-7AM)_Line 2_m1794807141176	2026-12-14	Shift C (12AM-7AM)	Line 2	12	m1794807141176	BFW-61	G.Rathod	item_nef_4_1797196687729	NEF-4-P-TYPE	Bottom-Finish-Milling	46	17	0	188.00	0.00	0.00	0.00		2026-12-15 01:34:11.951+00	8.00	375.00	51.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_Line 1_m_13_1795076473854	2026-12-15	Shift A (7AM-3:30PM)	Line 1	2	m_13_1795076473854	JIUH-YEH-13		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-15 10:00:30.462+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_Line 1_m_2_1795076496861	2026-12-15	Shift A (7AM-3:30PM)	Line 1	3	m_2_1795076496861	FEELER-2		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-15 10:00:38.344+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_Line 1_m_97_1795076528245	2026-12-15	Shift A (7AM-3:30PM)	Line 1	4	m_97_1795076528245	DUPLEX-97		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-15 10:00:49.201+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_Line 1_m_45_1795076599362	2026-12-15	Shift A (7AM-3:30PM)	Line 1	5	m_45_1795076599362	WMW-45		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-15 10:00:55.185+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_Line 2_m1794806899884	2026-12-15	Shift A (7AM-3:30PM)	Line 2	6	m1794806899884	BFW(H)-62		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-15 10:08:24.07+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_Line 2_m1794807031457	2026-12-15	Shift A (7AM-3:30PM)	Line 2	9	m1794807031457	SUPERMAX-04		\N			0	0	0	345.00	0.00	0.00	0.00		2026-12-15 10:09:29.818+00	0.00	465.00	0.00	120.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_Line 3_m_30_1796297205700	2026-12-15	Shift A (7AM-3:30PM)	Line 3	1	m_30_1796297205700	WMW-30	R.Chaure	item_t_3_1797321195832	Tier 3	TR	34	23	0	0.00	0.00	0.00	0.00		2026-12-15 09:49:11.161+00	13.50	465.00	124.50	0.00	1	f	0.00	0.00	f	f	30.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_Line 3_m_125_1796297508716	2026-12-15	Shift A (7AM-3:30PM)	Line 3	2	m_125_1796297508716	BFW-125	P.Gajbhiya	item_4_s_p_1795078105154	4-S.Pp	Bottom Rough	31	16	0	225.00	0.00	0.00	0.00		2026-12-15 09:49:48.956+00	15.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_Line 3_m_1200_1796297541363	2026-12-15	Shift A (7AM-3:30PM)	Line 3	3	m_1200_1796297541363	FEELAR-1200	S.barde	item_4_s_p_1795078105154	4-S.Pp	Bottom Dowel	10	1	0	45.00	0.00	0.00	0.00		2026-12-15 09:51:20.784+00	12.00	116.25	0.00	59.25	1	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_Line 3_m_1200_1796297541363_r2	2026-12-15	Shift A (7AM-3:30PM)	Line 3	3	m_1200_1796297541363	FEELAR-1200	S.barde	item_4_s_p_1795078105154	4-S.Pp	Push Rod	19	2	0	135.00	0.00	0.00	0.00		2026-12-15 09:51:20.784+00	18.00	348.75	0.00	177.75	2	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_Line 3_m_21_1796297591740	2026-12-15	Shift A (7AM-3:30PM)	Line 3	4	m_21_1796297591740	SANCO-21	S. Sahare	item_4_s_p_1795078105154	4-S.Pp	injector pad mill	27	6	0	363.00	0.00	0.00	0.00		2026-12-15 09:51:47.574+00	17.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_Line 3_m_22_1796297609210	2026-12-15	Shift A (7AM-3:30PM)	Line 3	5	m_22_1796297609210	SANCO-22	No Operater	\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-15 09:51:58.747+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_Line 3_m_25_1796297623602	2026-12-15	Shift A (7AM-3:30PM)	Line 3	6	m_25_1796297623602	SANCO-25	S.barde	item_2932_1797321610259	ITR	Side finish	18	4	0	0.00	0.00	0.00	365.00		2026-12-15 09:52:43.551+00	25.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_Line 3_m_26_1796297637573	2026-12-15	Shift A (7AM-3:30PM)	Line 3	7	m_26_1796297637573	SANCO-26	S . Sheikh	item_4_s_p_1795078105154	4-S.Pp	Side Finish Milling	16	10	0	175.00	0.00	0.00	0.00		2026-12-15 09:53:15.085+00	29.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_Line 3_m_80_1796297660322	2026-12-15	Shift A (7AM-3:30PM)	Line 3	8	m_80_1796297660322	S.GRINDER	S. Sangole	item_itr_1797103461282	5073	Top/bottom grinding	7	7	0	0.00	0.00	0.00	0.00		2026-12-15 09:53:48.117+00	60.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	45.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_Line 3_m_114_1796297676971	2026-12-15	Shift A (7AM-3:30PM)	Line 3	9	m_114_1796297676971	SERDI-114	No Operater	\N			0	0	0	0.00	0.00	0.00	465.00		2026-12-15 09:54:00.578+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_Line 1_m_102_1795076439589	2026-12-15	Shift A (7AM-3:30PM)	Line 1	1	m_102_1795076439589	WMW(V)-102		\N			0	0	0	210.00	0.00	0.00	255.00		2026-12-15 10:00:22.934+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_Line 1_m_31_1795076621316	2026-12-15	Shift A (7AM-3:30PM)	Line 1	6	m_31_1795076621316	WMW-31	D.Dongre	item_nef_4_1797196687729	NEF-4-P-TYPE	Side-Finish-Milling	38	31	0	0.00	0.00	0.00	0.00		2026-12-15 10:01:27.776+00	12.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	93.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_Line 1_m_128_1795076674244	2026-12-15	Shift A (7AM-3:30PM)	Line 1	8	m_128_1795076674244	MAKENO-128	R.Umare	item_4_s_p_1796465022725	4-S.Pp	Full Side Drilling Operation	42	22	0	0.00	30.00	0.00	0.00		2026-12-15 10:02:48.855+00	11.00	465.00	0.00	183.00	1	f	0.00	0.00	f	f	10.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_Line 2_m1794806331493	2026-12-15	Shift A (7AM-3:30PM)	Line 2	1	m1794806331493	PRECITIC-99	B.Zagekar	item_mef_t3_1797325046895_1	MEF TIER-III	Bottom-Rough	58	29	0	203.00	0.00	0.00	0.00		2026-12-15 10:05:18.38+00	8.00	465.00	0.00	30.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_Line 2_m1794806659468	2026-12-15	Shift A (7AM-3:30PM)	Line 2	2	m1794806659468	AGNI-108	V.Baymore	item_mef_t3_1797325046895_1	MEF TIER-III	Dowel	16	12	0	0.00	0.00	0.00	0.00		2026-12-15 10:06:43.414+00	16.00	252.56	38.02	16.29	1	f	6.25	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_Line 2_m1794806659468_r2	2026-12-15	Shift A (7AM-3:30PM)	Line 2	2	m1794806659468	AGNI-108	V.Baymore	item_mef_t3_1797325046895_1	MEF TIER-III	Dowel	22	17	0	0.00	0.00	0.00	0.00		2026-12-15 10:06:43.414+00	9.50	212.44	31.98	13.71	2	f	5.25	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_Line 2_m1794806766894	2026-12-15	Shift A (7AM-3:30PM)	Line 2	3	m1794806766894	TOPPER TT-760-18	C.Shivankar	item_nef_4_1796974883011	NEF-4-P-TYPE	Injector	30	20	0	0.00	100.00	0.00	0.00		2026-12-15 10:07:29.121+00	15.50	465.00	20.00	25.00	1	f	0.00	0.00	f	f	10.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_Line 2_m1794806845149	2026-12-15	Shift A (7AM-3:30PM)	Line 2	4	m1794806845149	AMS-14	A.Uikey	item_nef_4_1796974883011	NEF-4-P-TYPE	Rear-Front Milling	30	25	0	0.00	10.50	0.00	0.00		2026-12-15 10:07:58.301+00	15.50	465.00	57.00	0.00	1	f	0.00	0.00	f	f	10.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_Line 2_m1794806871203	2026-12-15	Shift A (7AM-3:30PM)	Line 2	5	m1794806871203	DUPLEX-98	S. Bitlaye	item_nef_4_1796974883011	NEF-4-P-TYPE	Side-Rough-Milling	46	23	0	205.00	0.00	0.00	0.00		2026-12-15 10:08:18.511+00	10.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	30.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_Line 2_m1794806992256	2026-12-15	Shift A (7AM-3:30PM)	Line 2	7	m1794806992256	MAKINO SLIM -38		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-15 10:08:28.849+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_Line 2_m1794807288800	2026-12-15	Shift A (7AM-3:30PM)	Line 2	8	m1794807288800	CCCP-131	B.Zagekar	item_4_s_p_1795078105154	4-S.Pp	Top-Finish-Milling	38	4	0	417.00	0.00	0.00	0.00		2026-12-15 10:08:57.132+00	12.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_Line 2_m1794807058599	2026-12-15	Shift A (7AM-3:30PM)	Line 2	10	m1794807058599	MAZAK-122	S.Masram	item_nef_4_1796974883011	NEF-4-P-TYPE	Top + Side Drilling	35	15	0	270.00	0.00	0.00	0.00		2026-12-15 10:10:25.898+00	13.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_Line 2_m1794807111190	2026-12-15	Shift A (7AM-3:30PM)	Line 2	11	m1794807111190	AGNI-109	R.Rathod	item_nef_4_1796974883011	NEF-4-P-TYPE	Top-Operation	58	15	0	280.00	0.00	0.00	0.00		2026-12-15 10:11:02.964+00	8.00	465.00	65.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_Line 2_m1794807141176	2026-12-15	Shift A (7AM-3:30PM)	Line 2	12	m1794807141176	BFW-61	H.Misal	item_nef_4_1796974883011	NEF-4-P-TYPE	Dowel	58	14	0	311.00	0.00	0.00	0.00		2026-12-15 10:11:56.211+00	8.00	465.00	42.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_line 4_m1796901569412	2026-12-15	Shift A (7AM-3:30PM)	line 4	1	m1796901569412	JIUH -YEH - 29	R.Neware	item_mef_t3_1795945629865	MEF TIER-III	Top Finish Milling	38	33	0	39.00	0.00	0.00	0.00		2026-12-15 10:12:32.125+00	12.00	465.00	0.00	30.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_line 4_m1796901599884	2026-12-15	Shift A (7AM-3:30PM)	line 4	2	m1796901599884	BFW-60	Rohit	item_4_s_p_1795078105154	4-S.Pp	Bottom Finish Milling	51	20	0	255.00	0.00	0.00	0.00		2026-12-15 10:12:32.125+00	9.00	465.00	0.00	30.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_line 4_m1796901624498	2026-12-15	Shift A (7AM-3:30PM)	line 4	3	m1796901624498	FEELER -1	A.Dupare	item_mef_t3_1795945629865	MEF TIER-III	MB opera	38	25	0	0.00	0.00	0.00	0.00		2026-12-15 10:12:32.125+00	12.00	465.00	165.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_line 4_m1796901643074	2026-12-15	Shift A (7AM-3:30PM)	line 4	4	m1796901643074	AGNI -110	p.patle	item_4_s_p_1797309306778	4-S.Pp	Top Drilling Operation	10	6	0	155.00	0.00	0.00	0.00		2026-12-15 10:12:32.125+00	45.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	40.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_line 4_m1796901656916	2026-12-15	Shift A (7AM-3:30PM)	line 4	5	m1796901656916	HMT-112		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-15 10:12:32.125+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_line 4_m1796901673643	2026-12-15	Shift A (7AM-3:30PM)	line 4	6	m1796901673643	SUPERMAX-1		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-15 10:12:32.125+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_line 4_m1796901693962	2026-12-15	Shift A (7AM-3:30PM)	line 4	7	m1796901693962	TOPPER-1100		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-15 10:12:32.125+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_line 4_m1796901740872	2026-12-15	Shift A (7AM-3:30PM)	line 4	9	m1796901740872	BFW-107		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-15 10:12:32.125+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_line 4_m1796901709838	2026-12-15	Shift A (7AM-3:30PM)	line 4	8	m1796901709838	MAKINO - 130	A.shendre	item_nef_4_1796974883011	NEF-4-P-TYPE	Vs +VG +Oil Gallery	29	15	0	0.00	140.00	0.00	0.00		2026-12-15 10:12:38.561+00	16.00	465.00	60.00	25.00	1	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-15_Shift A (7AM-3:30PM)_line 4_m1796901709838_r2	2026-12-15	Shift A (7AM-3:30PM)	line 4	8	m1796901709838	MAKINO - 130	A.shendre	item_nef_4_1796974883011	NEF-4-P-TYPE	Vs +VG +Oil Gallery	0	0	0	0.00	0.00	0.00	0.00		2026-12-15 10:12:38.561+00	16.00	0.00	0.00	0.00	2	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_Line 3_m_30_1796297205700	2026-12-15	Shift C (12AM-7AM)	Line 3	1	m_30_1796297205700	WMW-30	C.Bhujade	item_mef_t3_1797325046895_3	MEF TIER-III	top Rough	27	25	0	0.00	0.00	0.00	0.00		2026-12-16 01:30:37.987+00	13.50	375.00	0.00	0.00	1	f	0.00	0.00	f	f	37.50	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_Line 3_m_125_1796297508716	2026-12-15	Shift C (12AM-7AM)	Line 3	2	m_125_1796297508716	BFW-125		\N			0	0	0	0.00	0.00	0.00	375.00		2026-12-16 01:30:58.565+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_Line 3_m_1200_1796297541363	2026-12-15	Shift C (12AM-7AM)	Line 3	3	m_1200_1796297541363	FEELAR-1200	p.bhadang	item_4_s_p_1796377218125	4-S.Pp	Bottom Dowel	31	14	0	157.00	0.00	0.00	0.00		2026-12-16 01:33:36.806+00	12.00	375.00	50.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_Line 3_m_21_1796297591740	2026-12-15	Shift C (12AM-7AM)	Line 3	4	m_21_1796297591740	SANCO-21	No Operater	item_4_s_p_1795078105154	4-S.Pp	injector pad mill	22	0	0	0.00	0.00	0.00	375.00		2026-12-16 01:33:40.512+00	17.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_Line 3_m_22_1796297609210	2026-12-15	Shift C (12AM-7AM)	Line 3	5	m_22_1796297609210	SANCO-22		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-16 01:33:43.378+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_Line 3_m_25_1796297623602	2026-12-15	Shift C (12AM-7AM)	Line 3	6	m_25_1796297623602	SANCO-25	No Operater	item_itr_1797103461282	5073	SF	12	0	0	0.00	0.00	0.00	375.00		2026-12-16 01:33:46.713+00	30.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_Line 3_m_26_1796297637573	2026-12-15	Shift C (12AM-7AM)	Line 3	7	m_26_1796297637573	SANCO-26	No Operater	item_4_s_p_1795078105154	4-S.Pp	Side Finish Milling	12	0	0	0.00	0.00	0.00	375.00		2026-12-16 01:33:49.428+00	29.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_Line 3_m_80_1796297660322	2026-12-15	Shift C (12AM-7AM)	Line 3	8	m_80_1796297660322	S.GRINDER	O.P.Singh	item_itr_1797384512925	2932	60	6	6	0	0.00	0.00	0.00	0.00		2026-12-16 01:34:00.838+00	60.00	375.00	0.00	0.00	1	f	15.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_Line 3_m_114_1796297676971	2026-12-15	Shift C (12AM-7AM)	Line 3	9	m_114_1796297676971	SERDI-114	A.Sontake	item_itr_1797279532554	5074	S.F	10	10	0	0.00	0.00	0.00	0.00		2026-12-16 01:34:09.943+00	37.00	375.00	0.00	0.00	1	f	5.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_Line 2_m1794806659468	2026-12-15	Shift C (12AM-7AM)	Line 2	2	m1794806659468	AGNI-108	v.ukey	item_mef_t3_1797325046895_3	MEF TIER-III	Dowel	8	6	0	6.67	2.15	0.00	0.00		2026-12-16 01:35:04.32+00	9.50	80.66	12.69	2.15	1	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_Line 2_m1794806331493	2026-12-15	Shift C (12AM-7AM)	Line 2	1	m1794806331493	PRECITIC-99	S.Thakre	item_mef_t3_1797325046895_3	MEF TIER-III	Bottom-Rough	46	24	0	183.00	0.00	0.00	0.00		2026-12-16 01:35:01.275+00	8.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_line 4_m1796901569412	2026-12-15	Shift C (12AM-7AM)	line 4	1	m1796901569412	JIUH -YEH - 29	S.Thikare	item_mef_t3_1797362379831	MEF TIER-III	Top Finish Milling	31	24	0	40.00	0.00	0.00	0.00		2026-12-16 01:39:37.212+00	12.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	47.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_Line 2_m1794806659468_r2	2026-12-15	Shift C (12AM-7AM)	Line 2	2	m1794806659468	AGNI-108	v.ukey	item_mef_t3_1797325046895_3	MEF TIER-III	Dowel	18	13	0	24.33	7.85	0.00	0.00		2026-12-16 01:35:04.32+00	16.00	294.34	46.31	7.85	2	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_Line 2_m1794806766894	2026-12-15	Shift C (12AM-7AM)	Line 2	3	m1794806766894	TOPPER TT-760-18	H.Sawane	item_mef_t3_1797325046895_3	MEF TIER-III	Injector	24	23	0	0.00	0.00	0.00	0.00		2026-12-16 01:35:06.867+00	15.50	375.00	18.50	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_Line 2_m1794806845149	2026-12-15	Shift C (12AM-7AM)	Line 2	4	m1794806845149	AMS-14	A.Uikey	item_nef_4_1797196687729	NEF-4-P-TYPE	Rear-Front Milling	15	0	0	0.00	0.00	0.00	0.00		2026-12-16 01:35:10.094+00	25.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_Line 2_m1794806871203	2026-12-15	Shift C (12AM-7AM)	Line 2	5	m1794806871203	DUPLEX-98	S.Undiryale	item_mef_t3_1797325046895_3	MEF TIER-III	Side-Rough-Milling	37	25	0	125.00	0.00	0.00	0.00		2026-12-16 01:35:13.015+00	10.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_Line 2_m1794806899884	2026-12-15	Shift C (12AM-7AM)	Line 2	6	m1794806899884	BFW(H)-62		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-16 01:35:16.673+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_Line 2_m1794806992256	2026-12-15	Shift C (12AM-7AM)	Line 2	7	m1794806992256	MAKINO SLIM -38		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-16 01:35:19.722+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_Line 2_m1794807288800	2026-12-15	Shift C (12AM-7AM)	Line 2	8	m1794807288800	CCCP-131		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-16 01:35:22.79+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_Line 2_m1794807031457	2026-12-15	Shift C (12AM-7AM)	Line 2	9	m1794807031457	SUPERMAX-04	R.Kargaokar	item_mef_t3_1797325046895_3	MEF TIER-III	Injector	19	2	0	0.00	30.00	0.00	0.00		2026-12-16 01:35:25.734+00	19.00	375.00	0.00	307.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_Line 2_m1794807058599	2026-12-15	Shift C (12AM-7AM)	Line 2	10	m1794807058599	MAZAK-122	s.wasnik	item_nef_4_1796901543730	NEF-4-P-TYPE	Top + Side Drilling	28	21	0	82.00	0.00	0.00	0.00		2026-12-16 01:35:28.094+00	13.00	375.00	20.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_Line 2_m1794807111190	2026-12-15	Shift C (12AM-7AM)	Line 2	11	m1794807111190	AGNI-109	A.Shende	item_nef_4_1796901543730	NEF-4-P-TYPE	Top-Operation	46	21	0	124.00	0.00	0.00	0.00		2026-12-16 01:35:33.773+00	8.00	375.00	83.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_Line 2_m1794807141176	2026-12-15	Shift C (12AM-7AM)	Line 2	12	m1794807141176	BFW-61	G.Rathod	item_nef_4_1796901543730	NEF-4-P-TYPE	Dowel	46	22	0	133.00	0.00	0.00	0.00		2026-12-16 01:35:42.889+00	8.00	375.00	66.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_Line 1_m_102_1795076439589	2026-12-15	Shift C (12AM-7AM)	Line 1	1	m_102_1795076439589	WMW(V)-102		\N			0	0	0	0.00	0.00	0.00	375.00		2026-12-16 01:38:07.474+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_Line 1_m_128_1795076674244	2026-12-15	Shift C (12AM-7AM)	Line 1	8	m_128_1795076674244	MAKENO-128		\N			0	0	0	0.00	0.00	0.00	375.00		2026-12-16 01:38:07.475+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_line 4_m1796901599884	2026-12-15	Shift C (12AM-7AM)	line 4	2	m1796901599884	BFW-60	No Operater	\N			0	0	0	0.00	0.00	0.00	375.00		2026-12-16 01:39:37.212+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_Line 1_m_13_1795076473854	2026-12-15	Shift C (12AM-7AM)	Line 1	2	m_13_1795076473854	JIUH-YEH-13		\N			0	0	0	0.00	0.00	0.00	375.00		2026-12-16 01:38:07.474+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_Line 1_m_2_1795076496861	2026-12-15	Shift C (12AM-7AM)	Line 1	3	m_2_1795076496861	FEELER-2		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-16 01:38:07.474+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_Line 1_m_97_1795076528245	2026-12-15	Shift C (12AM-7AM)	Line 1	4	m_97_1795076528245	DUPLEX-97		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-16 01:38:07.475+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_Line 1_m_45_1795076599362	2026-12-15	Shift C (12AM-7AM)	Line 1	5	m_45_1795076599362	WMW-45		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-16 01:38:07.475+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_Line 1_m_31_1795076621316	2026-12-15	Shift C (12AM-7AM)	Line 1	6	m_31_1795076621316	WMW-31	V.KAGDE	item_nef_4_1796901543730	NEF-4-P-TYPE	Side-Finish-Milling	31	30	0	0.00	0.00	0.00	0.00		2026-12-16 01:38:07.475+00	12.00	375.00	0.00	15.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_Line 1_m_121_1795076644617	2026-12-15	Shift C (12AM-7AM)	Line 1	7	m_121_1795076644617	MAZAK-121		\N			0	0	0	0.00	0.00	0.00	375.00		2026-12-16 01:38:07.475+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_Line 1_m_64_1795076695494	2026-12-15	Shift C (12AM-7AM)	Line 1	9	m_64_1795076695494	R-D-64		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-16 01:38:07.475+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_Line 1_m_129_1795076715163	2026-12-15	Shift C (12AM-7AM)	Line 1	10	m_129_1795076715163	MEKENO-129		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-16 01:38:07.475+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_Line 1_m_106_1795076738876	2026-12-15	Shift C (12AM-7AM)	Line 1	11	m_106_1795076738876	BFW-106	A.Nourati	item_mef_t3_1797325046895_3	MEF TIER-III	Rear-Front-Side-Finish-milling	20	16	0	52.00	0.00	0.00	0.00		2026-12-16 01:38:07.475+00	18.00	375.00	35.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_line 4_m1796901624498	2026-12-15	Shift C (12AM-7AM)	line 4	3	m1796901624498	FEELER -1	S.Thikare	item_mef_t3_1797325046895_1	MEF TIER-III	MB opera	31	3	0	0.00	0.00	0.00	339.00		2026-12-16 01:39:37.212+00	12.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_line 4_m1796901643074	2026-12-15	Shift C (12AM-7AM)	line 4	4	m1796901643074	AGNI -110	N. Chikhale	item_4_s_p_1796377218125	4-S.Pp	Top Drilling Operation	8	6	0	75.00	0.00	0.00	0.00		2026-12-16 01:39:37.212+00	45.00	375.00	30.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_line 4_m1796901656916	2026-12-15	Shift C (12AM-7AM)	line 4	5	m1796901656916	HMT-112		\N			0	0	0	0.00	0.00	0.00	375.00		2026-12-16 01:39:37.212+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_line 4_m1796901673643	2026-12-15	Shift C (12AM-7AM)	line 4	6	m1796901673643	SUPERMAX-1		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-16 01:39:37.212+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_line 4_m1796901693962	2026-12-15	Shift C (12AM-7AM)	line 4	7	m1796901693962	TOPPER-1100		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-16 01:39:37.212+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_line 4_m1796901709838	2026-12-15	Shift C (12AM-7AM)	line 4	8	m1796901709838	MAKINO - 130	A.Shreerame	item_nef_4_1796901543730	NEF-4-P-TYPE	Vs +VG +Oil Gallery	23	22	0	0.00	0.00	0.00	0.00		2026-12-16 01:39:37.212+00	16.00	375.00	0.00	23.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-15_Shift C (12AM-7AM)_line 4_m1796901740872	2026-12-15	Shift C (12AM-7AM)	line 4	9	m1796901740872	BFW-107		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-16 01:39:37.212+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_line 4_m1796901673643	2026-12-17	Shift A (7AM-3:30PM)	line 4	6	m1796901673643	SUPERMAX-1	No.Opertar	\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-17 10:01:27.526+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_Line 1_m_102_1795076439589	2026-12-17	Shift A (7AM-3:30PM)	Line 1	1	m_102_1795076439589	WMW(V)-102	A.Shreerame	item_4_s_p_1796377218125	4-S.Pp	top rough milling	38	8	0	0.00	0.00	0.00	349.00		2026-12-17 09:54:56.42+00	12.00	465.00	20.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_Line 1_m_13_1795076473854	2026-12-17	Shift A (7AM-3:30PM)	Line 1	2	m_13_1795076473854	JIUH-YEH-13	No Operater	item_nef_4_1796901543730	NEF-4-P-TYPE	Top Finish Milling	35	0	0	465.00	0.00	0.00	0.00		2026-12-17 09:55:02.555+00	13.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_Line 1_m_2_1795076496861	2026-12-17	Shift A (7AM-3:30PM)	Line 1	3	m_2_1795076496861	FEELER-2		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-17 09:55:05.12+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_Line 1_m_97_1795076528245	2026-12-17	Shift A (7AM-3:30PM)	Line 1	4	m_97_1795076528245	DUPLEX-97		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-17 09:55:08.159+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_Line 1_m_45_1795076599362	2026-12-17	Shift A (7AM-3:30PM)	Line 1	5	m_45_1795076599362	WMW-45		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-17 09:55:09.609+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_Line 1_m_31_1795076621316	2026-12-17	Shift A (7AM-3:30PM)	Line 1	6	m_31_1795076621316	WMW-31	D.Dongre	item_mef_t3_1797362379831	MEF TIER-III	Side-Finish-Milling, Rear-Front-Side-Finish-milling	38	16	0	223.00	0.00	0.00	0.00		2026-12-17 09:55:46.076+00	12.00	465.00	0.00	50.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_Line 1_m_121_1795076644617	2026-12-17	Shift A (7AM-3:30PM)	Line 1	7	m_121_1795076644617	MAZAK-121	A.Shreerame	item_4_s_p_1796377218125	4-S.Pp	injector	12	4	0	0.00	0.00	0.00	0.00		2026-12-17 09:56:09.995+00	38.00	465.00	313.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_Line 1_m_128_1795076674244	2026-12-17	Shift A (7AM-3:30PM)	Line 1	8	m_128_1795076674244	MAKENO-128	H Banothe	item_4_s_p_1796377218125	4-S.Pp	Side Drilling +Oil Hole +Push Rod	42	24	0	0.00	0.00	0.00	0.00		2026-12-17 09:56:49.872+00	11.00	465.00	180.00	21.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_Line 1_m_64_1795076695494	2026-12-17	Shift A (7AM-3:30PM)	Line 1	9	m_64_1795076695494	R-D-64		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-17 09:56:53.493+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_Line 1_m_129_1795076715163	2026-12-17	Shift A (7AM-3:30PM)	Line 1	10	m_129_1795076715163	MEKENO-129		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-17 09:56:56.615+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_Line 1_m_106_1795076738876	2026-12-17	Shift A (7AM-3:30PM)	Line 1	11	m_106_1795076738876	BFW-106	S.Raut	item_mef_t3_1797362379831	MEF TIER-III	Rear-Front-Side-Finish-milling	25	23	0	0.00	10.00	0.00	0.00		2026-12-17 09:58:39.886+00	18.00	465.00	31.00	10.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_line 4_m1796901656916	2026-12-17	Shift A (7AM-3:30PM)	line 4	5	m1796901656916	HMT-112	No Operater	\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-17 10:01:22.151+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_line 4_m1796901693962	2026-12-17	Shift A (7AM-3:30PM)	line 4	7	m1796901693962	TOPPER-1100	No Operater	\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-17 10:01:34.974+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_line 4_m1796901569412	2026-12-17	Shift A (7AM-3:30PM)	line 4	1	m1796901569412	JIUH -YEH - 29	N. Chikhale	item_t_3_1797501485879	Tier 3	Top Finish Milling	27	21	0	0.00	0.00	0.00	0.00		2026-12-17 09:59:05.164+00	17.00	465.00	80.00	0.00	1	f	0.00	0.00	f	f	28.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_line 4_m1796901599884	2026-12-17	Shift A (7AM-3:30PM)	line 4	2	m1796901599884	BFW-60	No Operater	\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-17 09:59:11.8+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_Line 2_m1794806331493	2026-12-17	Shift A (7AM-3:30PM)	Line 2	1	m1794806331493	PRECITIC-99	J.Khobragade	item_mef_t3_1797362379831	MEF TIER-III	Bottom-Rough	58	22	0	229.00	0.00	0.00	0.00		2026-12-17 10:00:07.54+00	8.00	465.00	20.00	40.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_line 4_m1796901624498	2026-12-17	Shift A (7AM-3:30PM)	line 4	3	m1796901624498	FEELER -1	S. Sahare	item_t_3_1797501485879	Tier 3	MB Operation	38	33	0	0.00	10.00	0.00	0.00		2026-12-17 10:00:58.729+00	12.00	465.00	50.00	0.00	1	f	0.00	0.00	f	f	9.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_Line 2_m1794806659468	2026-12-17	Shift A (7AM-3:30PM)	Line 2	2	m1794806659468	AGNI-108	R. Dhakate	item_mef_t3_1797362379831	MEF TIER-III	Dowel	24	16	0	0.00	0.00	0.00	0.00		2026-12-17 10:01:15.158+00	9.50	226.54	74.54	0.00	1	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_Line 2_m1794806659468_r2	2026-12-17	Shift A (7AM-3:30PM)	Line 2	2	m1794806659468	AGNI-108	R. Dhakate	item_mef_t3_1797362379831	MEF TIER-III	Dowel	15	10	0	0.00	0.00	0.00	0.00		2026-12-17 10:01:15.158+00	16.00	238.46	78.46	0.00	2	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_line 4_m1796901643074	2026-12-17	Shift A (7AM-3:30PM)	line 4	4	m1796901643074	AGNI -110	A.Bhandarkar	item_4_s_p_1796377218125	4-S.Pp	Top Drilling Operation	11	6	0	195.00	0.00	0.00	0.00		2026-12-17 10:01:15.282+00	40.00	465.00	30.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_Line 2_m1794806766894	2026-12-17	Shift A (7AM-3:30PM)	Line 2	3	m1794806766894	TOPPER TT-760-18	R.shekh	item_mef_t3_1797362379831	MEF TIER-III	Injector	30	22	0	0.00	34.00	0.00	0.00		2026-12-17 10:01:51.675+00	15.50	465.00	40.00	50.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_Line 2_m1794806845149	2026-12-17	Shift A (7AM-3:30PM)	Line 2	4	m1794806845149	AMS-14	N.meshram	item_mef_t3_1797362379831	MEF TIER-III	Rear & Frount-Milling	18	1	0	0.00	0.00	0.00	0.00		2026-12-17 10:02:09.982+00	25.00	465.00	440.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_Line 2_m1794806871203	2026-12-17	Shift A (7AM-3:30PM)	Line 2	5	m1794806871203	DUPLEX-98	S. Bitlaye	item_mef_t3_1797362379831	MEF TIER-III	Side-Rough-Milling	46	22	0	0.00	30.00	0.00	0.00		2026-12-17 10:02:35.001+00	10.00	465.00	200.00	15.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_Line 2_m1794806899884	2026-12-17	Shift A (7AM-3:30PM)	Line 2	6	m1794806899884	BFW(H)-62		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-17 10:02:39.289+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_line 4_m1796901709838	2026-12-17	Shift A (7AM-3:30PM)	line 4	8	m1796901709838	MAKINO - 130	S.Lillhare	item_nef_4_1795933833706	NEF-4-P-TYPE	Vs +VG +Oil Gallery	29	22	0	0.00	43.00	0.00	0.00		2026-12-17 10:02:49.182+00	16.00	465.00	30.00	0.00	1	f	20.00	0.00	f	f	20.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_line 4_m1796901740872	2026-12-17	Shift A (7AM-3:30PM)	line 4	9	m1796901740872	BFW-107	No.Opertar	\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-17 10:02:56.955+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_Line 2_m1794807111190	2026-12-17	Shift A (7AM-3:30PM)	Line 2	11	m1794807111190	AGNI-109		item_nef_4_1796901543730	NEF-4-P-TYPE	Top-Operation	58	4	0	401.00	0.00	0.00	0.00		2026-12-17 10:06:14.16+00	8.00	465.00	32.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_Line 2_m1794806992256	2026-12-17	Shift A (7AM-3:30PM)	Line 2	7	m1794806992256	MAKINO SLIM -38		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-17 10:06:01.475+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_Line 2_m1794807288800	2026-12-17	Shift A (7AM-3:30PM)	Line 2	8	m1794807288800	CCCP-131		\N			0	0	0	0.00	0.00	0.00	465.00		2026-12-17 10:06:04.916+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_Line 2_m1794807031457	2026-12-17	Shift A (7AM-3:30PM)	Line 2	9	m1794807031457	SUPERMAX-04		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-17 10:06:08.259+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_Line 2_m1794807058599	2026-12-17	Shift A (7AM-3:30PM)	Line 2	10	m1794807058599	MAZAK-122	R.NAKHALE	item_nef_4_1796901543730	NEF-4-P-TYPE	Top + Side Drilling	35	3	0	0.00	0.00	0.00	0.00		2026-12-17 10:06:11.109+00	13.00	465.00	426.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_Line 2_m1794807141176	2026-12-17	Shift A (7AM-3:30PM)	Line 2	12	m1794807141176	BFW-61	M.Dasariya	item_nef_4_1796901543730	NEF-4-P-TYPE	Bottom-Finish-Milling	58	4	0	421.00	0.00	0.00	0.00		2026-12-17 10:06:22.856+00	8.00	465.00	12.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_Line 3_m_30_1796297205700	2026-12-17	Shift A (7AM-3:30PM)	Line 3	1	m_30_1796297205700	WMW-30	M.Kunjewar	item_t_3_1797501485879	Tier 3	TR	34	2	0	0.00	0.00	0.00	0.00		2026-12-17 10:34:00.999+00	13.50	465.00	438.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_Line 3_m_125_1796297508716	2026-12-17	Shift A (7AM-3:30PM)	Line 3	2	m_125_1796297508716	BFW-125		item_4_s_p_1797241846045	4-S.Pp	Bottom Rough	31	0	0	0.00	0.00	0.00	465.00		2026-12-17 10:34:00.999+00	15.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_line 4_m1796901693962	2026-12-17	Shift B (3:30PM-12AM)	line 4	7	m1796901693962	TOPPER-1100		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-17 18:30:26.86+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_Line 2_m1794807031457	2026-12-18	Shift C (12AM-7AM)	Line 2	9	m1794807031457	SUPERMAX-04		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-18 21:00:17.015+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_Line 3_m_25_1796297623602	2026-12-18	Shift C (12AM-7AM)	Line 3	6	m_25_1796297623602	SANCO-25	No Operater	\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-19 01:14:05.696+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_Line 3_m_1200_1796297541363	2026-12-17	Shift A (7AM-3:30PM)	Line 3	3	m_1200_1796297541363	FEELAR-1200	S.barde	item_4_s_p_1797241846045	4-S.Pp	Push Rod	25	16	0	0.00	0.00	0.00	112.00		2026-12-17 10:34:00.999+00	18.00	465.00	65.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_Line 3_m_21_1796297591740	2026-12-17	Shift A (7AM-3:30PM)	Line 3	4	m_21_1796297591740	SANCO-21	S.barde	item_4_s_p_1797241846045	4-S.Pp	injector pad mill	27	5	0	0.00	0.00	0.00	350.00		2026-12-17 10:34:00.999+00	17.00	465.00	30.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_Line 3_m_22_1796297609210	2026-12-17	Shift A (7AM-3:30PM)	Line 3	5	m_22_1796297609210	SANCO-22		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-17 10:34:00.999+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_Line 3_m_25_1796297623602	2026-12-17	Shift A (7AM-3:30PM)	Line 3	6	m_25_1796297623602	SANCO-25	O.P.Singh	item_2932_1797321610259	ITR	Side finish	18	12	0	0.00	0.00	0.00	0.00		2026-12-17 10:34:00.999+00	25.00	465.00	29.00	136.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_Line 3_m_26_1796297637573	2026-12-17	Shift A (7AM-3:30PM)	Line 3	7	m_26_1796297637573	SANCO-26	M.kurjekar	item_4_s_p_1795078105154	4-S.Pp	Side Finish Milling	16	6	0	0.00	0.00	0.00	261.00		2026-12-17 10:34:00.999+00	29.00	465.00	30.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_Line 3_m_80_1796297660322	2026-12-17	Shift A (7AM-3:30PM)	Line 3	8	m_80_1796297660322	S.GRINDER		\N			0	0	0	0.00	0.00	0.00	465.00		2026-12-17 10:34:00.999+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift A (7AM-3:30PM)_Line 3_m_114_1796297676971	2026-12-17	Shift A (7AM-3:30PM)	Line 3	9	m_114_1796297676971	SERDI-114		\N			0	0	0	0.00	0.00	0.00	465.00		2026-12-17 10:34:00.999+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_Line 3_m_30_1796297205700	2026-12-17	Shift B (3:30PM-12AM)	Line 3	1	m_30_1796297205700	WMW-30	No Operater	it_mef_t3_bottom_finish	MEF TIER-III	top Rough	34	0	0	0.00	0.00	0.00	0.00		2026-12-17 18:29:43.39+00	13.50	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_Line 3_m_125_1796297508716	2026-12-17	Shift B (3:30PM-12AM)	Line 3	2	m_125_1796297508716	BFW-125	No Operater	item_4_s_p_1795078105154	4-S.Pp	Bottom Rough	31	0	0	465.00	0.00	0.00	0.00		2026-12-17 18:29:43.39+00	15.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_Line 3_m_1200_1796297541363	2026-12-17	Shift B (3:30PM-12AM)	Line 3	3	m_1200_1796297541363	FEELAR-1200	K Rarkatta	item_4_s_p_1795078105154	4-S.Pp	Push Rod	25	5	0	0.00	0.00	0.00	345.00		2026-12-17 18:29:43.39+00	18.00	465.00	30.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_Line 3_m_21_1796297591740	2026-12-17	Shift B (3:30PM-12AM)	Line 3	4	m_21_1796297591740	SANCO-21	R.chavare	item_4_s_p_1795078105154	4-S.Pp	injector pad mill	27	13	0	244.00	0.00	0.00	0.00		2026-12-17 18:29:43.39+00	17.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_Line 3_m_22_1796297609210	2026-12-17	Shift B (3:30PM-12AM)	Line 3	5	m_22_1796297609210	SANCO-22		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-17 18:29:43.39+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_line 4_m1796901599884	2026-12-17	Shift B (3:30PM-12AM)	line 4	2	m1796901599884	BFW-60	No Operater	item_4_s_p_1795078105154	4-S.Pp	Bottom Finish Milling	51	0	0	465.00	0.00	0.00	0.00		2026-12-17 18:30:26.86+00	9.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_line 4_m1796901624498	2026-12-17	Shift B (3:30PM-12AM)	line 4	3	m1796901624498	FEELER -1	S.Thikare	it_mef_t3_bottom_finish	MEF TIER-III	MB opera	38	23	0	25.00	0.00	0.00	44.00		2026-12-17 18:30:26.86+00	12.00	465.00	120.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_line 4_m1796901643074	2026-12-17	Shift B (3:30PM-12AM)	line 4	4	m1796901643074	AGNI -110	No Operater	item_4_s_p_1795078105154	4-S.Pp	Top Drilling Operation	10	0	0	465.00	0.00	0.00	0.00		2026-12-17 18:30:26.86+00	45.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_line 4_m1796901656916	2026-12-17	Shift B (3:30PM-12AM)	line 4	5	m1796901656916	HMT-112	No Operater	item_4_s_p_1795078105154	4-S.Pp	Top-Finish-Milling	0	0	0	465.00	0.00	0.00	0.00		2026-12-17 18:30:26.86+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_line 4_m1796901673643	2026-12-17	Shift B (3:30PM-12AM)	line 4	6	m1796901673643	SUPERMAX-1	No Operater	item_a_4_1795151636759	A-4	Dowel	42	0	0	465.00	0.00	0.00	0.00		2026-12-17 18:30:26.86+00	11.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_Line 3_m_25_1796297623602	2026-12-17	Shift B (3:30PM-12AM)	Line 3	6	m_25_1796297623602	SANCO-25	C.Bhujade	item_itr_1797524334259	6425	SF	18	17	0	0.00	0.00	0.00	0.00		2026-12-17 18:29:43.39+00	25.00	465.00	40.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_Line 3_m_26_1796297637573	2026-12-17	Shift B (3:30PM-12AM)	Line 3	7	m_26_1796297637573	SANCO-26	p.bhadang	item_4_s_p_1795078105154	4-S.Pp	Side Finish Milling	16	11	0	116.00	0.00	0.00	0.00		2026-12-17 18:29:43.39+00	29.00	465.00	30.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_Line 3_m_80_1796297660322	2026-12-17	Shift B (3:30PM-12AM)	Line 3	8	m_80_1796297660322	S.GRINDER	S. Sangole	item_itr_1797384512925	2932	T\\B Grinder	7	4	0	0.00	0.00	0.00	225.00		2026-12-17 18:29:43.39+00	60.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_Line 3_m_114_1796297676971	2026-12-17	Shift B (3:30PM-12AM)	Line 3	9	m_114_1796297676971	SERDI-114	A.Sontake	item_itr_1797279532554	5074	V\\S Cutting	2	2	0	0.00	0.00	0.00	0.00		2026-12-17 18:29:43.39+00	37.00	84.55	10.55	0.00	1	f	0.00	0.00	t	t	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_Line 3_m_114_1796297676971_r2	2026-12-17	Shift B (3:30PM-12AM)	Line 3	9	m_114_1796297676971	SERDI-114	A.Sontake	item_itr_1797088884874	11711	V\\S Cutting	6	6	0	0.00	0.00	0.00	0.00		2026-12-17 18:29:43.39+00	37.00	253.64	31.64	0.00	2	f	0.00	0.00	t	t	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_Line 3_m_114_1796297676971_r3	2026-12-17	Shift B (3:30PM-12AM)	Line 3	9	m_114_1796297676971	SERDI-114	A.Sontake	item_itr_1797103461282	5073	V\\S Cutting	3	3	0	0.00	0.00	0.00	0.00		2026-12-17 18:29:43.39+00	37.00	126.81	15.81	0.00	3	f	0.00	0.00	t	t	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_line 4_m1796901569412	2026-12-17	Shift B (3:30PM-12AM)	line 4	1	m1796901569412	JIUH -YEH - 29	N. Chikhale	it_mef_t3_bottom_finish	MEF TIER-III	Top Finish Milling	27	20	0	0.00	55.00	0.00	0.00		2026-12-17 18:30:26.86+00	17.00	465.00	30.00	0.00	1	f	0.00	0.00	f	f	40.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_line 4_m1796901709838	2026-12-17	Shift B (3:30PM-12AM)	line 4	8	m1796901709838	MAKINO - 130	A.shendre	it_mef_t3_bottom_finish	MEF TIER-III	V\\S V\\G O|\\G	19	18	0	0.00	0.00	0.00	0.00		2026-12-17 18:30:26.86+00	16.00	298.93	0.00	0.00	1	f	10.93	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_line 4_m1796901709838_r2	2026-12-17	Shift B (3:30PM-12AM)	line 4	8	m1796901709838	MAKINO - 130	A.shendre	item_nef_4_1794912366297	NEF-4-P-TYPE	Vs +VG +Oil Gallery	10	10	0	0.00	0.00	0.00	0.00		2026-12-17 18:30:26.861+00	16.00	166.07	0.00	0.00	2	f	6.07	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_line 4_m1796901740872	2026-12-17	Shift B (3:30PM-12AM)	line 4	9	m1796901740872	BFW-107		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-17 18:30:26.861+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_Line 1_m_102_1795076439589	2026-12-17	Shift B (3:30PM-12AM)	Line 1	1	m_102_1795076439589	WMW(V)-102	S.Thakre	item_4_s_p_1795078105154	4-S.Pp	top rough milling	38	27	0	111.00	0.00	0.00	0.00		2026-12-17 18:38:40.298+00	12.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	30.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_Line 1_m_13_1795076473854	2026-12-17	Shift B (3:30PM-12AM)	Line 1	2	m_13_1795076473854	JIUH-YEH-13		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-17 18:38:58.938+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_Line 1_m_2_1795076496861	2026-12-17	Shift B (3:30PM-12AM)	Line 1	3	m_2_1795076496861	FEELER-2		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-17 18:39:12.167+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_Line 1_m_97_1795076528245	2026-12-17	Shift B (3:30PM-12AM)	Line 1	4	m_97_1795076528245	DUPLEX-97		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-17 18:39:24.011+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_Line 1_m_45_1795076599362	2026-12-17	Shift B (3:30PM-12AM)	Line 1	5	m_45_1795076599362	WMW-45		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-17 18:39:35.422+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_Line 1_m_31_1795076621316	2026-12-17	Shift B (3:30PM-12AM)	Line 1	6	m_31_1795076621316	WMW-31	V.KAGDE	item_t_3_1797321195832	Tier 3	TR	38	32	0	81.00	0.00	0.00	0.00		2026-12-17 18:40:55.662+00	12.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_Line 1_m_121_1795076644617	2026-12-17	Shift B (3:30PM-12AM)	Line 1	7	m_121_1795076644617	MAZAK-121		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-17 18:41:06.048+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_Line 1_m_128_1795076674244	2026-12-17	Shift B (3:30PM-12AM)	Line 1	8	m_128_1795076674244	MAKENO-128	S.Pachekar	item_4_s_p_1795078105154	4-S.Pp	Valve Seat / Valve Guide	4	1	0	0.00	0.00	0.00	52.83		2026-12-17 18:47:13.084+00	19.00	71.83	0.00	0.00	1	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_Line 1_m_128_1795076674244_r2	2026-12-17	Shift B (3:30PM-12AM)	Line 1	8	m_128_1795076674244	MAKENO-128	S.Pachekar	item_4_s_p_1795078105154	4-S.Pp	Full Side Drilling Operation	15	4	0	0.00	0.00	0.00	289.17	VS DIA  ABNORMAL PB	2026-12-17 18:47:13.084+00	26.00	393.17	0.00	0.00	2	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_Line 1_m_64_1795076695494	2026-12-17	Shift B (3:30PM-12AM)	Line 1	9	m_64_1795076695494	R-D-64		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-17 18:47:24.157+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_Line 1_m_129_1795076715163	2026-12-17	Shift B (3:30PM-12AM)	Line 1	10	m_129_1795076715163	MEKENO-129	R.Kargaokar	item_t_3_1797321195832	Tier 3	VS/VS+S.S+O.H+OIL GALLERY+SIDE W.P	23	9	0	0.00	50.00	0.00	0.00		2026-12-17 18:51:57.026+00	20.00	465.00	180.00	0.00	1	f	0.00	0.00	f	f	55.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_Line 1_m_106_1795076738876	2026-12-17	Shift B (3:30PM-12AM)	Line 1	11	m_106_1795076738876	BFW-106	P.Dandekar	item_t_3_1797321195832	Tier 3	REAR FRONT FINISH MILLING	25	25	0	0.00	0.00	0.00	0.00		2026-12-17 18:53:23.908+00	18.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_Line 2_m1794806331493	2026-12-17	Shift B (3:30PM-12AM)	Line 2	1	m1794806331493	PRECITIC-99	A.Shende	item_t_3_1797321195832	Tier 3	BOTTOM ROUGH MILLING	58	21	0	297.00	0.00	0.00	0.00		2026-12-17 18:55:50.052+00	8.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_Line 2_m1794806659468	2026-12-17	Shift B (3:30PM-12AM)	Line 2	2	m1794806659468	AGNI-108	P Uikey	item_t_3_1797321195832	Tier 3	DOWEL	48	30	0	0.00	10.00	0.00	0.00	PALLET CLEANING	2026-12-17 18:58:31.688+00	9.50	465.00	130.00	0.00	1	f	20.00	0.00	f	f	20.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_Line 2_m1794806766894	2026-12-17	Shift B (3:30PM-12AM)	Line 2	3	m1794806766894	TOPPER TT-760-18	S.Masram	item_t_3_1797321195832	Tier 3	INJECTOR	30	23	0	0.00	60.00	0.00	0.00		2026-12-17 19:01:29.696+00	15.50	465.00	20.50	0.00	1	f	0.00	0.00	f	f	28.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_Line 2_m1794806845149	2026-12-17	Shift B (3:30PM-12AM)	Line 2	4	m1794806845149	AMS-14	H.Sawane	item_t_3_1797321195832	Tier 3	REAR FRONT FINISH MILLING	18	12	0	0.00	10.00	0.00	0.00		2026-12-17 19:02:37.931+00	25.00	465.00	145.00	0.00	1	f	0.00	0.00	f	f	10.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_Line 2_m1794806871203	2026-12-17	Shift B (3:30PM-12AM)	Line 2	5	m1794806871203	DUPLEX-98	v.ukey	item_t_3_1797321195832	Tier 3	SIDE ROUGH MILLING	46	28	0	155.00	0.00	0.00	0.00		2026-12-17 19:04:04.563+00	10.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	30.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_Line 2_m1794806899884	2026-12-17	Shift B (3:30PM-12AM)	Line 2	6	m1794806899884	BFW(H)-62		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-17 19:04:14.636+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_Line 2_m1794806992256	2026-12-17	Shift B (3:30PM-12AM)	Line 2	7	m1794806992256	MAKINO SLIM -38		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-17 19:04:28.797+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_Line 2_m1794807288800	2026-12-17	Shift B (3:30PM-12AM)	Line 2	8	m1794807288800	CCCP-131	A.Shreerame	item_4_s_p_1795078105154	4-S.Pp	Top-Finish-Milling	38	2	0	0.00	60.00	0.00	381.00		2026-12-17 19:05:25.261+00	12.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_Line 2_m1794807031457	2026-12-17	Shift B (3:30PM-12AM)	Line 2	9	m1794807031457	SUPERMAX-04		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-17 19:05:37.258+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_Line 2_m1794807058599	2026-12-17	Shift B (3:30PM-12AM)	Line 2	10	m1794807058599	MAZAK-122	D.Giri	item_nef_4_1794912366297	NEF-4-P-TYPE	Top + Side Drilling	35	25	0	0.00	0.00	0.00	0.00		2026-12-17 19:06:41.105+00	13.00	465.00	140.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_Line 2_m1794807111190	2026-12-17	Shift B (3:30PM-12AM)	Line 2	11	m1794807111190	AGNI-109	s.wasnik	item_nef_4_1794912366297	NEF-4-P-TYPE	Top-Operation	58	24	0	201.00	0.00	0.00	0.00		2026-12-17 19:07:54.4+00	8.00	465.00	72.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift B (3:30PM-12AM)_Line 2_m1794807141176	2026-12-17	Shift B (3:30PM-12AM)	Line 2	12	m1794807141176	BFW-61	G.Rathod	item_nef_4_1794912366297	NEF-4-P-TYPE	Bottom-Finish-Milling	58	24	0	201.00	0.00	0.00	0.00		2026-12-17 19:10:26.875+00	8.00	465.00	72.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_Line 1_m_102_1795076439589	2026-12-17	Shift C (12AM-7AM)	Line 1	1	m_102_1795076439589	WMW(V)-102		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-17 19:12:23.255+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_Line 1_m_13_1795076473854	2026-12-17	Shift C (12AM-7AM)	Line 1	2	m_13_1795076473854	JIUH-YEH-13		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-17 19:12:35.889+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_Line 1_m_2_1795076496861	2026-12-17	Shift C (12AM-7AM)	Line 1	3	m_2_1795076496861	FEELER-2		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-17 19:12:44.438+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_Line 1_m_97_1795076528245	2026-12-17	Shift C (12AM-7AM)	Line 1	4	m_97_1795076528245	DUPLEX-97		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-17 19:12:54.831+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_Line 1_m_45_1795076599362	2026-12-17	Shift C (12AM-7AM)	Line 1	5	m_45_1795076599362	WMW-45		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-17 19:13:06.156+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_Line 1_m_121_1795076644617	2026-12-17	Shift C (12AM-7AM)	Line 1	7	m_121_1795076644617	MAZAK-121		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-17 19:14:46.108+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_Line 1_m_128_1795076674244	2026-12-17	Shift C (12AM-7AM)	Line 1	8	m_128_1795076674244	MAKENO-128		\N			0	0	0	0.00	0.00	0.00	375.00		2026-12-17 19:15:01.993+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_Line 1_m_64_1795076695494	2026-12-17	Shift C (12AM-7AM)	Line 1	9	m_64_1795076695494	R-D-64		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-17 19:15:21.973+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_Line 1_m_129_1795076715163	2026-12-17	Shift C (12AM-7AM)	Line 1	10	m_129_1795076715163	MEKENO-129		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-17 19:15:43.529+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_Line 2_m1794806899884	2026-12-17	Shift C (12AM-7AM)	Line 2	6	m1794806899884	BFW(H)-62		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-17 19:21:19.701+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_Line 2_m1794807031457	2026-12-17	Shift C (12AM-7AM)	Line 2	9	m1794807031457	SUPERMAX-04		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-17 19:22:04.732+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_Line 2_m1794806331493	2026-12-17	Shift C (12AM-7AM)	Line 2	1	m1794806331493	PRECITIC-99	H.Misal	item_t_3_1797321195832	Tier 3	BOTTOM ROUGH MILLING	46	14	0	263.00	0.00	0.00	0.00		2026-12-18 01:14:11.183+00	8.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_Line 2_m1794807288800	2026-12-17	Shift C (12AM-7AM)	Line 2	8	m1794807288800	CCCP-131	B.Zagekar	item_4_s_p_1795078105154	4-S.Pp	Top-Finish-Milling	31	23	0	69.00	0.00	0.00	0.00		2026-12-18 01:15:04.576+00	12.00	375.00	0.00	30.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_Line 3_m_30_1796297205700	2026-12-17	Shift C (12AM-7AM)	Line 3	1	m_30_1796297205700	WMW-30	No.Opertar	\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-18 01:20:37.459+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_Line 3_m_125_1796297508716	2026-12-17	Shift C (12AM-7AM)	Line 3	2	m_125_1796297508716	BFW-125	R.Chaure	item_4_s_p_1795078105154	4-S.Pp	Bottom Rough	25	14	0	15.00	0.00	0.00	0.00		2026-12-18 01:21:17.619+00	15.00	375.00	150.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_Line 3_m_1200_1796297541363	2026-12-17	Shift C (12AM-7AM)	Line 3	3	m_1200_1796297541363	FEELAR-1200	S . Sheikh	item_4_s_p_1795078105154	4-S.Pp	Push Rod	20	20	0	0.00	0.00	0.00	0.00		2026-12-18 01:22:07.106+00	18.00	375.00	0.00	0.00	1	f	15.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_Line 3_m_21_1796297591740	2026-12-17	Shift C (12AM-7AM)	Line 3	4	m_21_1796297591740	SANCO-21	No Operater	\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-18 01:22:27.022+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_Line 3_m_22_1796297609210	2026-12-17	Shift C (12AM-7AM)	Line 3	5	m_22_1796297609210	SANCO-22	No Operater	\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-18 01:22:46.39+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_Line 1_m_31_1795076621316	2026-12-17	Shift C (12AM-7AM)	Line 1	6	m_31_1795076621316	WMW-31	A.Nourati	item_t_3_1797321195832	Tier 3	SIDE FINISH MILLING	31	28	0	39.00	0.00	0.00	0.00		2026-12-18 01:23:19.874+00	12.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_Line 3_m_25_1796297623602	2026-12-17	Shift C (12AM-7AM)	Line 3	6	m_25_1796297623602	SANCO-25	S. Sangole	item_itr_1797524334259	6425	SF	15	12	0	0.00	0.00	0.00	75.00		2026-12-18 01:23:32.608+00	25.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_Line 3_m_26_1796297637573	2026-12-17	Shift C (12AM-7AM)	Line 3	7	m_26_1796297637573	SANCO-26	No Operater	\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-18 01:23:56.263+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_Line 2_m1794807058599	2026-12-17	Shift C (12AM-7AM)	Line 2	10	m1794807058599	MAZAK-122	D.Giri	item_nef_4_1794912366297	NEF-4-P-TYPE	Top + Side Drilling	9	8	0	0.00	0.00	0.00	0.00		2026-12-18 01:24:40.701+00	13.00	111.27	5.93	1.34	1	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_Line 2_m1794807058599_r2	2026-12-17	Shift C (12AM-7AM)	Line 2	10	m1794807058599	MAZAK-122	D.Giri	item_t_3_1797321195832	Tier 3	TOP+SIDE DRILLING	18	17	0	0.00	0.00	0.00	0.00		2026-12-18 01:24:40.701+00	14.50	263.73	14.07	3.16	2	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_Line 3_m_80_1796297660322	2026-12-17	Shift C (12AM-7AM)	Line 3	8	m_80_1796297660322	S.GRINDER	S. Sangole	item_itr_1797524334259	6425	S.F	6	1	0	0.00	0.00	0.00	0.00		2026-12-18 01:24:41.486+00	60.00	375.00	315.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_Line 2_m1794807111190	2026-12-17	Shift C (12AM-7AM)	Line 2	11	m1794807111190	AGNI-109	R.RATHOD	item_nef_4_1794912366297	NEF-4-P-TYPE	Top-Operation	14	8	0	27.38	0.00	0.00	0.00		2026-12-18 01:24:59.138+00	8.00	115.38	24.00	0.00	1	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_Line 2_m1794807111190_r2	2026-12-17	Shift C (12AM-7AM)	Line 2	11	m1794807111190	AGNI-109	R.RATHOD	item_t_3_1797321195832	Tier 3	TOP DRILLING	32	18	0	61.62	0.00	0.00	0.00		2026-12-18 01:24:59.138+00	8.00	259.62	54.00	0.00	2	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_Line 2_m1794807141176	2026-12-17	Shift C (12AM-7AM)	Line 2	12	m1794807141176	BFW-61	D.Agase	item_nef_4_1794912366297	NEF-4-P-TYPE	Bottom-Finish-Milling	19	10	0	40.00	0.00	0.00	0.00		2026-12-18 01:25:41.452+00	8.00	150.00	30.00	0.00	1	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_Line 2_m1794807141176_r2	2026-12-17	Shift C (12AM-7AM)	Line 2	12	m1794807141176	BFW-61	D.Agase	item_t_3_1797321195832	Tier 3	BOTTOM FINISH MILLING	28	15	0	60.00	0.00	0.00	0.00		2026-12-18 01:25:41.452+00	8.00	225.00	45.00	0.00	2	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_Line 3_m_114_1796297676971	2026-12-17	Shift C (12AM-7AM)	Line 3	9	m_114_1796297676971	SERDI-114	A.Sontake	item_itr_1797103461282	5073	V\\S Cutting	9	9	0	0.00	0.00	0.00	0.00		2026-12-18 01:26:05.117+00	37.00	337.50	0.00	0.00	1	f	4.50	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_Line 3_m_114_1796297676971_r2	2026-12-17	Shift C (12AM-7AM)	Line 3	9	m_114_1796297676971	SERDI-114	A.Sontake	item_itr_1797384512925	2932	S.F	1	1	0	0.00	0.00	0.00	0.00		2026-12-18 01:26:05.118+00	37.00	37.50	0.00	0.00	2	f	0.50	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_line 4_m1796901569412	2026-12-17	Shift C (12AM-7AM)	line 4	1	m1796901569412	JIUH -YEH - 29	P. Gajbhiye	item_t_3_1797321195832	Tier 3	Top Finish Milling	22	17	0	0.00	0.00	0.00	30.00		2026-12-18 01:28:31.908+00	17.00	375.00	0.00	21.00	1	f	0.00	0.00	f	f	35.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_line 4_m1796901599884	2026-12-17	Shift C (12AM-7AM)	line 4	2	m1796901599884	BFW-60	No Operater	\N			0	0	0	0.00	0.00	0.00	375.00		2026-12-18 01:28:52.274+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_line 4_m1796901624498	2026-12-17	Shift C (12AM-7AM)	line 4	3	m1796901624498	FEELER -1	R.Kaware	item_t_3_1797321195832	Tier 3	MB Operation	31	27	0	30.00	0.00	0.00	0.00		2026-12-18 01:29:31.72+00	12.00	375.00	0.00	0.00	1	f	21.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_line 4_m1796901643074	2026-12-17	Shift C (12AM-7AM)	line 4	4	m1796901643074	AGNI -110	No Operater	item_4_s_p_1795078105154	4-S.Pp	Top Drilling Operation	8	0	0	375.00	0.00	0.00	0.00		2026-12-18 01:30:10.308+00	45.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_line 4_m1796901656916	2026-12-17	Shift C (12AM-7AM)	line 4	5	m1796901656916	HMT-112	No Operater	item_4_s_p_1795078105154	4-S.Pp	Top Drilling Operation	0	0	0	375.00	0.00	0.00	0.00		2026-12-18 01:31:07.747+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_line 4_m1796901673643	2026-12-17	Shift C (12AM-7AM)	line 4	6	m1796901673643	SUPERMAX-1	No Operater	\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-18 01:31:28.317+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_line 4_m1796901693962	2026-12-17	Shift C (12AM-7AM)	line 4	7	m1796901693962	TOPPER-1100	No Operater	\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-18 01:31:46.643+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_line 4_m1796901709838	2026-12-17	Shift C (12AM-7AM)	line 4	8	m1796901709838	MAKINO - 130	P.Patle	item_t_3_1797321195832	Tier 3	VS/VS+S.S+O.H+OIL GALLERY+SIDE W.P	18	18	0	0.00	0.00	0.00	0.00		2026-12-18 01:32:38.286+00	20.00	375.00	0.00	0.00	1	f	15.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-17_Shift C (12AM-7AM)_line 4_m1796901740872	2026-12-17	Shift C (12AM-7AM)	line 4	9	m1796901740872	BFW-107	No Operater	\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-18 01:33:02.526+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_Line 1_m_13_1795076473854	2026-12-18	Shift A (7AM-3:30PM)	Line 1	2	m_13_1795076473854	JIUH-YEH-13		\N			0	0	0	365.00	0.00	0.00	0.00		2026-12-18 09:51:22.969+00	0.00	465.00	0.00	100.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_line 4_m1796901656916	2026-12-18	Shift A (7AM-3:30PM)	line 4	5	m1796901656916	HMT-112	No Operater	\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-18 10:11:06.688+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_line 4_m1796901673643	2026-12-18	Shift A (7AM-3:30PM)	line 4	6	m1796901673643	SUPERMAX-1	No Operater	\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-18 10:11:15.115+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_line 4_m1796901693962	2026-12-18	Shift A (7AM-3:30PM)	line 4	7	m1796901693962	TOPPER-1100	No Operater	\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-18 10:11:20.756+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_Line 3_m_30_1796297205700	2026-12-18	Shift A (7AM-3:30PM)	Line 3	1	m_30_1796297205700	WMW-30		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-18 10:04:07.821+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_Line 3_m_125_1796297508716	2026-12-18	Shift A (7AM-3:30PM)	Line 3	2	m_125_1796297508716	BFW-125		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-18 10:04:07.821+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_Line 3_m_22_1796297609210	2026-12-18	Shift A (7AM-3:30PM)	Line 3	5	m_22_1796297609210	SANCO-22		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-18 10:04:07.821+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_Line 3_m_114_1796297676971	2026-12-18	Shift A (7AM-3:30PM)	Line 3	9	m_114_1796297676971	SERDI-114		\N			0	0	0	0.00	0.00	0.00	465.00		2026-12-18 10:04:07.821+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_line 4_m1796901599884	2026-12-18	Shift A (7AM-3:30PM)	line 4	2	m1796901599884	BFW-60	No.Opertar	item_4_s_p_1795078105154	4-S.Pp	Bottom Finish Milling	51	3	0	0.00	0.00	0.00	228.00		2026-12-18 10:10:09.898+00	9.00	465.00	210.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_line 4_m1796901643074	2026-12-18	Shift A (7AM-3:30PM)	line 4	4	m1796901643074	AGNI -110	No Operater	\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-18 10:10:59.665+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_Line 3_m_22_1796297609210	2026-12-18	Shift B (3:30PM-12AM)	Line 3	5	m_22_1796297609210	SANCO-22		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-18 18:12:46.561+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_Line 3_m_26_1796297637573	2026-12-18	Shift B (3:30PM-12AM)	Line 3	7	m_26_1796297637573	SANCO-26	No Operater	item_4_s_p_1795078105154	4-S.Pp	Side Finish Milling	16	0	0	465.00	0.00	0.00	0.00		2026-12-18 18:12:46.562+00	29.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_Line 3_m_21_1796297591740	2026-12-18	Shift C (12AM-7AM)	Line 3	4	m_21_1796297591740	SANCO-21	No Operater	\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-19 01:13:15.601+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_Line 1_m_102_1795076439589	2026-12-18	Shift A (7AM-3:30PM)	Line 1	1	m_102_1795076439589	WMW(V)-102	A.Shreerame	item_4_s_p_1795078105154	4-S.Pp	top rough milling	38	1	0	453.00	0.00	0.00	0.00		2026-12-18 09:51:22.969+00	12.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_Line 1_m_2_1795076496861	2026-12-18	Shift A (7AM-3:30PM)	Line 1	3	m_2_1795076496861	FEELER-2		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-18 09:51:22.969+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_Line 1_m_97_1795076528245	2026-12-18	Shift A (7AM-3:30PM)	Line 1	4	m_97_1795076528245	DUPLEX-97		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-18 09:51:22.969+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_Line 1_m_45_1795076599362	2026-12-18	Shift A (7AM-3:30PM)	Line 1	5	m_45_1795076599362	WMW-45		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-18 09:51:22.969+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_Line 1_m_31_1795076621316	2026-12-18	Shift A (7AM-3:30PM)	Line 1	6	m_31_1795076621316	WMW-31	D.Dongre	it_mef_t3_bottom_finish	MEF TIER-III	Side-Finish-Milling, Rear-Front-Side-Finish-milling	33	27	0	0.00	0.00	0.00	0.00		2026-12-18 09:51:22.969+00	14.00	465.00	70.00	17.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_Line 1_m_121_1795076644617	2026-12-18	Shift A (7AM-3:30PM)	Line 1	7	m_121_1795076644617	MAZAK-121		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-18 09:51:22.969+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_Line 1_m_128_1795076674244	2026-12-18	Shift A (7AM-3:30PM)	Line 1	8	m_128_1795076674244	MAKENO-128	H Banothe	item_4_s_p_1795078105154	4-S.Pp	Vs-VG+SD OPN.	17	9	0	0.00	0.00	0.00	0.00		2026-12-18 09:51:22.969+00	26.00	465.00	0.00	231.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_Line 1_m_64_1795076695494	2026-12-18	Shift A (7AM-3:30PM)	Line 1	9	m_64_1795076695494	R-D-64		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-18 09:51:22.969+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_Line 1_m_129_1795076715163	2026-12-18	Shift A (7AM-3:30PM)	Line 1	10	m_129_1795076715163	MEKENO-129	P.gujarkar	it_mef_t3_bottom_finish	MEF TIER-III	V\\S V\\G O|\\G	23	0	0	0.00	0.00	0.00	0.00		2026-12-18 09:51:22.969+00	20.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_Line 1_m_106_1795076738876	2026-12-18	Shift A (7AM-3:30PM)	Line 1	11	m_106_1795076738876	BFW-106	S.Raut	it_mef_t3_bottom_finish	MEF TIER-III	Rear-Front-Side-Finish-milling	25	23	0	0.00	0.00	0.00	0.00		2026-12-18 09:51:22.969+00	18.00	465.00	20.00	31.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_Line 2_m1794806331493	2026-12-18	Shift A (7AM-3:30PM)	Line 2	1	m1794806331493	PRECITIC-99	S.Pachekar	it_mef_t3_bottom_finish	MEF TIER-III	Bottom-Rough	58	12	0	369.00	0.00	0.00	0.00		2026-12-18 10:02:16.701+00	8.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_Line 3_m_1200_1796297541363	2026-12-18	Shift A (7AM-3:30PM)	Line 3	3	m_1200_1796297541363	FEELAR-1200	S.barde	item_4_s_p_1795078105154	4-S.Pp	Bottom Dowel	4	2	0	9.95	0.00	0.00	9.30		2026-12-18 10:04:07.821+00	12.00	43.26	0.00	0.00	1	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_Line 3_m_1200_1796297541363_r2	2026-12-18	Shift A (7AM-3:30PM)	Line 3	3	m_1200_1796297541363	FEELAR-1200	S.barde	item_4_s_p_1795078105154	4-S.Pp	Push Rod	23	13	0	97.05	0.00	0.00	90.70		2026-12-18 10:04:07.821+00	18.00	421.74	0.00	0.00	2	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_Line 3_m_21_1796297591740	2026-12-18	Shift A (7AM-3:30PM)	Line 3	4	m_21_1796297591740	SANCO-21		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-18 10:04:07.821+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_Line 3_m_25_1796297623602	2026-12-18	Shift A (7AM-3:30PM)	Line 3	6	m_25_1796297623602	SANCO-25	M.kurjekar	item_itr_1797524334259	6425	SF	18	11	0	120.00	0.00	0.00	0.00		2026-12-18 10:04:07.821+00	25.00	465.00	0.00	70.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_Line 3_m_25_1796297623602	2026-12-18	Shift B (3:30PM-12AM)	Line 3	6	m_25_1796297623602	SANCO-25	C.Bhujade	item_itr_1797603157650	6427	SF	15	2	0	405.00	0.00	0.00	0.00		2026-12-18 18:12:46.562+00	30.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_Line 3_m_80_1796297660322	2026-12-18	Shift B (3:30PM-12AM)	Line 3	8	m_80_1796297660322	S.GRINDER	S.Sangole	item_itr_1797524334259	6425	S.F	7	7	0	0.00	0.00	0.00	10.00		2026-12-18 18:12:46.562+00	65.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_Line 3_m_22_1796297609210	2026-12-18	Shift C (12AM-7AM)	Line 3	5	m_22_1796297609210	SANCO-22	No Operater	\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-19 01:13:39.078+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_Line 2_m1794807058599_r2	2026-12-18	Shift A (7AM-3:30PM)	Line 2	10	m1794807058599	MAZAK-122	R.NAKHALE	it_mef_t3_bottom_finish	MEF TIER-III	Top operation+ Side Drilling	5	5	0	0.00	1.38	0.00	0.00		2026-12-18 10:02:16.702+00	14.50	75.50	0.00	1.62	2	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_Line 2_m1794806659468	2026-12-18	Shift A (7AM-3:30PM)	Line 2	2	m1794806659468	AGNI-108	R. Dhakate	it_mef_t3_bottom_finish	MEF TIER-III	Dowel	48	43	0	0.00	20.50	0.00	0.00		2026-12-18 10:02:16.701+00	9.50	465.00	20.00	16.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_Line 2_m1794806766894	2026-12-18	Shift A (7AM-3:30PM)	Line 2	3	m1794806766894	TOPPER TT-760-18	R.shekh	it_mef_t3_bottom_finish	MEF TIER-III	Injector	30	30	0	0.00	0.00	0.00	0.00		2026-12-18 10:02:16.701+00	15.50	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_Line 2_m1794806845149	2026-12-18	Shift A (7AM-3:30PM)	Line 2	4	m1794806845149	AMS-14	N.meshram	it_mef_t3_bottom_finish	MEF TIER-III	Rear & Frount-Milling	18	7	0	0.00	10.00	0.00	0.00		2026-12-18 10:02:16.702+00	25.00	465.00	270.00	10.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_Line 2_m1794806871203	2026-12-18	Shift A (7AM-3:30PM)	Line 2	5	m1794806871203	DUPLEX-98	S. Bitlaye	it_mef_t3_bottom_finish	MEF TIER-III	Side-Rough-Milling	46	32	0	115.00	0.00	0.00	0.00		2026-12-18 10:02:16.702+00	10.00	465.00	0.00	30.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_Line 2_m1794806899884	2026-12-18	Shift A (7AM-3:30PM)	Line 2	6	m1794806899884	BFW(H)-62		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-18 10:02:16.702+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_Line 2_m1794806992256	2026-12-18	Shift A (7AM-3:30PM)	Line 2	7	m1794806992256	MAKINO SLIM -38		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-18 10:02:16.702+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_Line 2_m1794807288800	2026-12-18	Shift A (7AM-3:30PM)	Line 2	8	m1794807288800	CCCP-131	J.Khobragade	item_4_s_p_1795078105154	4-S.Pp	Top-Finish-Milling	38	11	0	323.00	0.00	0.00	0.00		2026-12-18 10:02:16.702+00	12.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	10.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_Line 2_m1794807031457	2026-12-18	Shift A (7AM-3:30PM)	Line 2	9	m1794807031457	SUPERMAX-04	No Operater	it_mef_t3_bottom_finish	MEF TIER-III	Injector	24	0	0	0.00	0.00	0.00	0.00		2026-12-18 10:02:16.702+00	19.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_Line 2_m1794807058599	2026-12-18	Shift A (7AM-3:30PM)	Line 2	10	m1794807058599	MAZAK-122	R.NAKHALE	it_mef_t3_bottom_finish	MEF TIER-III	Top operation+ Side Drilling	35	34	0	0.00	7.12	0.00	0.00		2026-12-18 10:02:16.702+00	11.00	389.50	0.00	8.38	1	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_Line 2_m1794807111190	2026-12-18	Shift A (7AM-3:30PM)	Line 2	11	m1794807111190	AGNI-109	P.gujarkar	it_mef_t3_bottom_finish	MEF TIER-III	Top-Operation	58	35	0	0.00	0.00	0.00	0.00		2026-12-18 10:02:16.702+00	8.00	465.00	175.00	10.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_Line 2_m1794807141176	2026-12-18	Shift A (7AM-3:30PM)	Line 2	12	m1794807141176	BFW-61	M.Dasariya	it_mef_t3_bottom_finish	MEF TIER-III	Bottom-Finish	58	31	0	124.00	0.00	0.00	0.00		2026-12-18 10:02:22.737+00	8.00	465.00	93.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_Line 3_m_26_1796297637573	2026-12-18	Shift A (7AM-3:30PM)	Line 3	7	m_26_1796297637573	SANCO-26	M.Kunjewar	item_4_s_p_1795078105154	4-S.Pp	Side Finish Milling	16	1	0	436.00	0.00	0.00	0.00		2026-12-18 10:04:07.821+00	29.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_Line 3_m_80_1796297660322	2026-12-18	Shift A (7AM-3:30PM)	Line 3	8	m_80_1796297660322	S.GRINDER	O.P.Singh	item_itr_1797524334259	6425	S.F	7	3	0	0.00	0.00	0.00	0.00		2026-12-18 10:04:07.821+00	60.00	465.00	285.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_line 4_m1796901624498	2026-12-18	Shift A (7AM-3:30PM)	line 4	3	m1796901624498	FEELER -1	S. Sahare	item_t_3_1797321195832	Tier 3	MB Operation	38	34	0	0.00	0.00	0.00	0.00		2026-12-18 10:10:53.304+00	12.00	465.00	0.00	0.00	1	f	57.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_line 4_m1796901709838	2026-12-18	Shift A (7AM-3:30PM)	line 4	8	m1796901709838	MAKINO - 130	A.Bhandarkar	item_t_3_1797321195832	Tier 3	VS/VS+S.S+O.H+OIL GALLERY+SIDE W.P	23	21	0	0.00	10.00	0.00	0.00		2026-12-18 10:12:14.898+00	20.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	35.00	0.00	0.00	0.00
2026-12-18_Shift A (7AM-3:30PM)_line 4_m1796901740872	2026-12-18	Shift A (7AM-3:30PM)	line 4	9	m1796901740872	BFW-107	S.Lillhare	item_4_s_p_1795078105154	4-S.Pp	Oil Hole	38	20	0	0.00	0.00	0.00	0.00		2026-12-18 10:12:55.11+00	12.00	465.00	80.00	0.00	1	f	55.00	0.00	f	f	90.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_Line 3_m_30_1796297205700	2026-12-18	Shift B (3:30PM-12AM)	Line 3	1	m_30_1796297205700	WMW-30	C.Bhujade	item_t_3_1797321195832	Tier 3	TR	34	27	0	0.00	0.00	0.00	0.00		2026-12-18 18:12:46.561+00	13.50	465.00	100.50	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_Line 3_m_125_1796297508716	2026-12-18	Shift B (3:30PM-12AM)	Line 3	2	m_125_1796297508716	BFW-125	R.Chaure	item_4_s_p_1795078105154	4-S.Pp	Bottom Rough	31	11	0	0.00	0.00	0.00	150.00		2026-12-18 18:12:46.561+00	15.00	465.00	150.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_Line 3_m_1200_1796297541363	2026-12-18	Shift B (3:30PM-12AM)	Line 3	3	m_1200_1796297541363	FEELAR-1200	P.Bhadang	item_4_s_p_1795078105154	4-S.Pp	Bottom Dowel	6	2	0	45.44	0.00	0.00	0.00		2026-12-18 18:12:46.561+00	12.00	74.40	4.80	0.00	1	f	0.16	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_Line 3_m_1200_1796297541363_r2	2026-12-18	Shift B (3:30PM-12AM)	Line 3	3	m_1200_1796297541363	FEELAR-1200	P.Bhadang	item_4_s_p_1795078105154	4-S.Pp	Push Rod	22	7	0	238.56	0.00	0.00	0.00		2026-12-18 18:12:46.561+00	18.00	390.60	25.20	0.00	2	f	0.84	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_Line 3_m_21_1796297591740	2026-12-18	Shift B (3:30PM-12AM)	Line 3	4	m_21_1796297591740	SANCO-21	No Operater	item_4_s_p_1795078105154	4-S.Pp	injector pad mill	27	0	0	465.00	0.00	0.00	0.00		2026-12-18 18:12:46.561+00	17.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_Line 3_m_114_1796297676971	2026-12-18	Shift B (3:30PM-12AM)	Line 3	9	m_114_1796297676971	SERDI-114	A.Sontake	item_itr_1797103461282	5073	V\\S Cutting	12	6	0	0.00	0.00	0.00	243.00		2026-12-18 18:12:46.562+00	37.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_line 4_m1796901569412	2026-12-18	Shift B (3:30PM-12AM)	line 4	1	m1796901569412	JIUH -YEH - 29	Nchikhle/p.patle	item_t_3_1797321195832	Tier 3	Top Finish Milling	3	10	0	0.00	0.00	0.00	0.00		2026-12-18 18:13:51.215+00	17.00	50.35	0.00	0.00	1	f	0.00	0.00	t	t	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_line 4_m1796901569412_r2	2026-12-18	Shift B (3:30PM-12AM)	line 4	1	m1796901569412	JIUH -YEH - 29	Nchikhle/p.patle	item_t_3_1797321195832	Tier 3	Top Finish Milling	35	16	0	0.00	0.00	0.00	0.00		2026-12-18 18:13:51.215+00	12.00	414.65	103.00	0.00	2	f	0.00	0.00	t	t	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_line 4_m1796901599884	2026-12-18	Shift B (3:30PM-12AM)	line 4	2	m1796901599884	BFW-60		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-18 18:13:51.215+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_line 4_m1796901624498	2026-12-18	Shift B (3:30PM-12AM)	line 4	3	m1796901624498	FEELER -1	S.Thikare	item_t_3_1797321195832	Tier 3	MB Operation	38	31	0	0.00	20.00	0.00	0.00		2026-12-18 18:13:51.215+00	12.00	465.00	63.00	0.00	1	f	0.00	0.00	f	f	10.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_line 4_m1796901643074	2026-12-18	Shift B (3:30PM-12AM)	line 4	4	m1796901643074	AGNI -110		\N			0	0	0	0.00	0.00	0.00	465.00		2026-12-18 18:13:51.215+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_line 4_m1796901656916	2026-12-18	Shift B (3:30PM-12AM)	line 4	5	m1796901656916	HMT-112		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-18 18:13:51.215+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_line 4_m1796901673643	2026-12-18	Shift B (3:30PM-12AM)	line 4	6	m1796901673643	SUPERMAX-1		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-18 18:13:51.215+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_line 4_m1796901693962	2026-12-18	Shift B (3:30PM-12AM)	line 4	7	m1796901693962	TOPPER-1100		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-18 18:13:51.215+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_line 4_m1796901709838	2026-12-18	Shift B (3:30PM-12AM)	line 4	8	m1796901709838	MAKINO - 130	A.shendre	item_t_3_1797321195832	Tier 3	VS/VS+S.S+O.H+OIL GALLERY+SIDE W.P	23	17	0	0.00	40.00	0.00	0.00		2026-12-18 18:13:51.215+00	20.00	465.00	65.00	0.00	1	f	0.00	0.00	f	f	20.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_line 4_m1796901740872	2026-12-18	Shift B (3:30PM-12AM)	line 4	9	m1796901740872	BFW-107	S.Lillhare	item_4_s_p_1795078105154	4-S.Pp	Oil Hole	38	30	0	65.00	30.00	0.00	0.00		2026-12-18 18:13:51.215+00	12.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	10.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_Line 2_m1794806331493	2026-12-18	Shift B (3:30PM-12AM)	Line 2	1	m1794806331493	PRECITIC-99	S.Thakre	it_mef_t3_bottom_finish	MEF TIER-III	Bottom-Rough	58	28	0	241.00	0.00	0.00	0.00		2026-12-18 18:14:32.863+00	8.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_Line 2_m1794806659468	2026-12-18	Shift B (3:30PM-12AM)	Line 2	2	m1794806659468	AGNI-108	P Uikey	it_mef_t3_bottom_finish	MEF TIER-III	Dowel	27	19	0	53.12	0.00	0.00	0.00		2026-12-18 18:14:32.864+00	9.50	258.65	25.03	0.00	1	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_Line 1_m_45_1795076599362	2026-12-18	Shift B (3:30PM-12AM)	Line 1	5	m_45_1795076599362	WMW-45		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-18 18:16:45.985+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_Line 1_m_31_1795076621316	2026-12-18	Shift B (3:30PM-12AM)	Line 1	6	m_31_1795076621316	WMW-31	V.KAGDE	it_mef_t3_bottom_finish	MEF TIER-III	Side-Finish-Milling, Rear-Front-Side-Finish-milling	33	33	0	0.00	0.00	0.00	0.00		2026-12-18 18:16:45.985+00	14.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_Line 1_m_64_1795076695494	2026-12-18	Shift B (3:30PM-12AM)	Line 1	9	m_64_1795076695494	R-D-64		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-18 18:16:45.985+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_Line 2_m1794807058599	2026-12-18	Shift B (3:30PM-12AM)	Line 2	10	m1794807058599	MAZAK-122	D.Giri	it_mef_t3_bottom_finish	MEF TIER-III	Top operation+ Side Drilling	42	30	0	115.00	0.00	0.00	0.00		2026-12-18 18:14:32.864+00	11.00	465.00	20.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_Line 2_m1794807111190	2026-12-18	Shift B (3:30PM-12AM)	Line 2	11	m1794807111190	AGNI-109	s.wasnik	it_mef_t3_bottom_finish	MEF TIER-III	Top-Operation	58	31	0	124.00	0.00	0.00	0.00		2026-12-18 18:14:32.864+00	8.00	465.00	93.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_Line 1_m_13_1795076473854	2026-12-18	Shift B (3:30PM-12AM)	Line 1	2	m_13_1795076473854	JIUH-YEH-13	A.shrirame	item_4_s_p_1795078105154	4-S.Pp	Top-Finish-Milling, Bottom-Rough-Milling, Injector, Valve Seat / Valve Guide	38	9	0	0.00	0.00	0.00	207.00		2026-12-18 18:16:45.985+00	12.00	465.00	150.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_Line 1_m_128_1795076674244	2026-12-18	Shift B (3:30PM-12AM)	Line 1	8	m_128_1795076674244	MAKENO-128	R.Kargaokar	item_4_s_p_1795078105154	4-S.Pp	Vs-VG+SD OPN.	17	9	0	231.00	0.00	0.00	0.00		2026-12-18 18:16:45.985+00	26.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_Line 1_m_129_1795076715163	2026-12-18	Shift B (3:30PM-12AM)	Line 1	10	m_129_1795076715163	MEKENO-129	v.ukey	it_mef_t3_bottom_finish	MEF TIER-III	V\\S V\\G O|\\G	22	17	0	0.00	0.00	0.00	0.00		2026-12-18 18:16:45.985+00	20.50	465.00	116.50	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_Line 1_m_106_1795076738876	2026-12-18	Shift B (3:30PM-12AM)	Line 1	11	m_106_1795076738876	BFW-106	P.Dandekar	it_mef_t3_bottom_finish	MEF TIER-III	Rear-Front-Side-Finish-milling	25	23	0	0.00	0.00	0.00	0.00		2026-12-18 18:16:45.985+00	18.00	465.00	51.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_Line 2_m1794807141176	2026-12-18	Shift B (3:30PM-12AM)	Line 2	12	m1794807141176	BFW-61	A.Shende	it_mef_t3_bottom_finish	MEF TIER-III	Bottom-Finish	58	31	0	124.00	0.00	0.00	0.00		2026-12-18 18:14:32.864+00	8.00	465.00	93.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_Line 2_m1794806659468_r2	2026-12-18	Shift B (3:30PM-12AM)	Line 2	2	m1794806659468	AGNI-108	P Uikey	it_mef_t3_bottom_finish	MEF TIER-III	Dowel	13	9	0	42.38	0.00	0.00	0.00		2026-12-18 18:14:32.864+00	16.00	206.35	19.97	0.00	2	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_Line 2_m1794806766894	2026-12-18	Shift B (3:30PM-12AM)	Line 2	3	m1794806766894	TOPPER TT-760-18	H.Sawane	it_mef_t3_bottom_finish	MEF TIER-III	Injector	30	29	0	0.00	0.00	0.00	0.00		2026-12-18 18:14:32.864+00	15.50	465.00	15.50	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_Line 2_m1794806845149	2026-12-18	Shift B (3:30PM-12AM)	Line 2	4	m1794806845149	AMS-14		\N			0	0	0	0.00	0.00	0.00	285.00		2026-12-18 18:14:32.864+00	0.00	465.00	180.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_Line 2_m1794806871203	2026-12-18	Shift B (3:30PM-12AM)	Line 2	5	m1794806871203	DUPLEX-98	S.Undiryale	it_mef_t3_bottom_finish	MEF TIER-III	Side-Rough-Milling	46	26	0	205.00	0.00	0.00	0.00		2026-12-18 18:14:32.864+00	10.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_Line 2_m1794806899884	2026-12-18	Shift B (3:30PM-12AM)	Line 2	6	m1794806899884	BFW(H)-62		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-18 18:14:32.864+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_Line 2_m1794806992256	2026-12-18	Shift B (3:30PM-12AM)	Line 2	7	m1794806992256	MAKINO SLIM -38		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-18 18:14:32.864+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_Line 2_m1794807288800	2026-12-18	Shift B (3:30PM-12AM)	Line 2	8	m1794807288800	CCCP-131		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-18 18:14:32.864+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_Line 2_m1794807031457	2026-12-18	Shift B (3:30PM-12AM)	Line 2	9	m1794807031457	SUPERMAX-04		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-18 18:14:32.864+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_Line 1_m_102_1795076439589	2026-12-18	Shift B (3:30PM-12AM)	Line 1	1	m_102_1795076439589	WMW(V)-102		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-18 18:16:45.985+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_Line 1_m_2_1795076496861	2026-12-18	Shift B (3:30PM-12AM)	Line 1	3	m_2_1795076496861	FEELER-2		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-18 18:16:45.985+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_Line 1_m_97_1795076528245	2026-12-18	Shift B (3:30PM-12AM)	Line 1	4	m_97_1795076528245	DUPLEX-97		\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-18 18:16:45.985+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift B (3:30PM-12AM)_Line 1_m_121_1795076644617	2026-12-18	Shift B (3:30PM-12AM)	Line 1	7	m_121_1795076644617	MAZAK-121	A.Shreerame	item_4_s_p_1795078105154	4-S.Pp	Injector	12	3	0	0.00	0.00	0.00	0.00		2026-12-18 18:16:45.985+00	38.00	465.00	351.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_Line 1_m_102_1795076439589	2026-12-18	Shift C (12AM-7AM)	Line 1	1	m_102_1795076439589	WMW(V)-102		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-18 20:50:41.443+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_Line 1_m_13_1795076473854	2026-12-18	Shift C (12AM-7AM)	Line 1	2	m_13_1795076473854	JIUH-YEH-13		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-18 20:50:51.016+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_Line 1_m_2_1795076496861	2026-12-18	Shift C (12AM-7AM)	Line 1	3	m_2_1795076496861	FEELER-2		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-18 20:50:59.612+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_Line 1_m_97_1795076528245	2026-12-18	Shift C (12AM-7AM)	Line 1	4	m_97_1795076528245	DUPLEX-97		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-18 20:51:16.575+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_Line 1_m_45_1795076599362	2026-12-18	Shift C (12AM-7AM)	Line 1	5	m_45_1795076599362	WMW-45		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-18 20:51:31.579+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_Line 1_m_121_1795076644617	2026-12-18	Shift C (12AM-7AM)	Line 1	7	m_121_1795076644617	MAZAK-121	R.Urade	item_4_s_p_1795078105154	4-S.Pp	Top-Finish-Milling	9	1	0	0.00	0.00	0.00	0.00		2026-12-18 20:53:40.107+00	38.00	375.00	337.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_Line 1_m_128_1795076674244	2026-12-18	Shift C (12AM-7AM)	Line 1	8	m_128_1795076674244	MAKENO-128		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-18 20:53:50.259+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_Line 1_m_64_1795076695494	2026-12-18	Shift C (12AM-7AM)	Line 1	9	m_64_1795076695494	R-D-64		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-18 20:54:18.723+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_Line 2_m1794806899884	2026-12-18	Shift C (12AM-7AM)	Line 2	6	m1794806899884	BFW(H)-62		\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-18 20:59:44.098+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_Line 2_m1794806992256	2026-12-18	Shift C (12AM-7AM)	Line 2	7	m1794806992256	MAKINO SLIM -38		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-18 20:59:56.274+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_Line 2_m1794807288800	2026-12-18	Shift C (12AM-7AM)	Line 2	8	m1794807288800	CCCP-131		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-18 21:00:06.029+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_Line 3_m_30_1796297205700	2026-12-18	Shift C (12AM-7AM)	Line 3	1	m_30_1796297205700	WMW-30	R.Chaure	item_t_3_1797321195832	Tier 3	TR	27	25	0	0.00	0.00	0.00	0.00		2026-12-19 01:09:22.458+00	13.50	375.00	0.00	0.00	1	f	3.50	0.00	f	f	34.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_Line 3_m_125_1796297508716	2026-12-18	Shift C (12AM-7AM)	Line 3	2	m_125_1796297508716	BFW-125	No Operater	\N			0	0	0	0.00	0.00	0.00	375.00		2026-12-19 01:10:02.793+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_Line 3_m_1200_1796297541363	2026-12-18	Shift C (12AM-7AM)	Line 3	3	m_1200_1796297541363	FEELAR-1200	S . Sheikh	item_4_s_p_1795078105154	4-S.Pp	Bottom Dowel	23	8	0	87.27	56.73	0.00	0.00		2026-12-19 01:12:56.749+00	12.00	272.73	25.45	0.00	1	f	0.00	0.00	t	f	7.27	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_Line 3_m_1200_1796297541363_r2	2026-12-18	Shift C (12AM-7AM)	Line 3	3	m_1200_1796297541363	FEELAR-1200	S . Sheikh	item_4_s_p_1795078105154	4-S.Pp	Push Rod	6	2	0	32.73	21.27	0.00	0.00		2026-12-19 01:12:56.749+00	18.00	102.27	9.55	0.00	2	f	0.00	0.00	t	f	2.73	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_Line 3_m_26_1796297637573	2026-12-18	Shift C (12AM-7AM)	Line 3	7	m_26_1796297637573	SANCO-26	No Operater	item_4_s_p_1795078105154	4-S.Pp	Side Finish Milling	12	0	0	375.00	0.00	0.00	0.00		2026-12-19 01:14:40.379+00	29.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_Line 3_m_80_1796297660322	2026-12-18	Shift C (12AM-7AM)	Line 3	8	m_80_1796297660322	S.GRINDER	S.Sangole	item_itr_1797603157650	6427	S.F	6	5	0	75.00	0.00	0.00	0.00		2026-12-19 01:15:29.601+00	60.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_Line 2_m1794806845149	2026-12-18	Shift C (12AM-7AM)	Line 2	4	m1794806845149	AMS-14	P. Gajbhiye	it_mef_t3_bottom_finish	MEF TIER-III	Rear & Frount-Milling	15	6	0	0.00	0.00	0.00	0.00		2026-12-19 01:16:03.165+00	25.00	375.00	0.00	225.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_Line 3_m_114_1796297676971	2026-12-18	Shift C (12AM-7AM)	Line 3	9	m_114_1796297676971	SERDI-114	A.Sontake	item_itr_1797103461282	5073	S.F	6	5	0	23.33	0.00	0.00	0.00		2026-12-19 01:17:06.439+00	37.00	208.33	0.00	0.00	1	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_Line 3_m_114_1796297676971_r2	2026-12-18	Shift C (12AM-7AM)	Line 3	9	m_114_1796297676971	SERDI-114	A.Sontake	item_itr_1797384512925	2932	S.F	5	4	0	18.67	0.00	0.00	0.00		2026-12-19 01:17:06.439+00	37.00	166.67	0.00	0.00	2	f	0.00	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_line 4_m1796901569412	2026-12-18	Shift C (12AM-7AM)	line 4	1	m1796901569412	JIUH -YEH - 29	R. Neware	item_t_3_1797321195832	Tier 3	Top Finish Milling	31	29	0	0.00	0.00	0.00	0.00		2026-12-19 01:19:49.365+00	12.00	375.00	0.00	11.00	1	f	16.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_line 4_m1796901599884	2026-12-18	Shift C (12AM-7AM)	line 4	2	m1796901599884	BFW-60	No Operater	\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-19 01:20:13.401+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_line 4_m1796901624498	2026-12-18	Shift C (12AM-7AM)	line 4	3	m1796901624498	FEELER -1	R.Kaware	item_t_3_1797321195832	Tier 3	MB Operation	31	28	0	0.00	0.00	0.00	0.00		2026-12-19 01:21:02.727+00	12.00	375.00	0.00	20.00	1	f	19.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_line 4_m1796901643074	2026-12-18	Shift C (12AM-7AM)	line 4	4	m1796901643074	AGNI -110	No Operater	\N			0	0	0	0.00	0.00	0.00	375.00		2026-12-19 01:21:28.193+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_line 4_m1796901656916	2026-12-18	Shift C (12AM-7AM)	line 4	5	m1796901656916	HMT-112	No Operater	\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-19 01:21:54.734+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_line 4_m1796901673643	2026-12-18	Shift C (12AM-7AM)	line 4	6	m1796901673643	SUPERMAX-1	No Operater	\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-19 01:22:10.034+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_line 4_m1796901693962	2026-12-18	Shift C (12AM-7AM)	line 4	7	m1796901693962	TOPPER-1100	No Operater	\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-19 01:22:30.9+00	0.00	375.00	375.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_line 4_m1796901709838	2026-12-18	Shift C (12AM-7AM)	line 4	8	m1796901709838	MAKINO - 130	p.patle	item_t_3_1797321195832	Tier 3	VS/VS+S.S+O.H+OIL GALLERY+SIDE W.P	18	18	0	0.00	0.00	0.00	0.00		2026-12-19 01:24:08.459+00	20.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_Line 2_m1794806659468	2026-12-18	Shift C (12AM-7AM)	Line 2	2	m1794806659468	AGNI-108	V.Baymore	it_mef_t3_bottom_finish	MEF TIER-III	Dowel	32	27	0	0.00	0.00	0.00	0.00		2026-12-19 01:24:19.375+00	9.50	300.12	28.01	0.00	1	f	15.61	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_Line 2_m1794806659468_r2	2026-12-18	Shift C (12AM-7AM)	Line 2	2	m1794806659468	AGNI-108	V.Baymore	it_mef_t3_bottom_finish	MEF TIER-III	Dowel	5	4	0	0.00	0.00	0.00	0.00		2026-12-19 01:24:19.375+00	16.00	74.88	6.99	0.00	2	f	3.89	0.00	t	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_line 4_m1796901740872	2026-12-18	Shift C (12AM-7AM)	line 4	9	m1796901740872	BFW-107	No Operater	\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-19 01:24:22.48+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_Line 2_m1794806766894	2026-12-18	Shift C (12AM-7AM)	Line 2	3	m1794806766894	TOPPER TT-760-18	S.Masram	it_mef_t3_bottom_finish	MEF TIER-III	Injector	24	23	0	0.00	0.00	0.00	0.00		2026-12-19 01:25:05.534+00	15.50	375.00	18.50	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_Line 2_m1794807058599	2026-12-18	Shift C (12AM-7AM)	Line 2	10	m1794807058599	MAZAK-122	D.Giri	it_mef_t3_bottom_finish	MEF TIER-III	Top operation+ Side Drilling	34	32	0	0.00	0.00	0.00	0.00		2026-12-19 01:25:47.028+00	11.00	375.00	23.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_Line 1_m_31_1795076621316	2026-12-18	Shift C (12AM-7AM)	Line 1	6	m_31_1795076621316	WMW-31	A.Nourati	it_mef_t3_bottom_finish	MEF TIER-III	Side-Finish-Milling, Rear-Front-Side-Finish-milling	31	22	0	71.00	0.00	0.00	0.00		2026-12-19 01:27:08.311+00	12.00	375.00	0.00	40.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_Line 1_m_129_1795076715163	2026-12-18	Shift C (12AM-7AM)	Line 1	10	m_129_1795076715163	MEKENO-129	S.Bhagat	it_mef_t3_bottom_finish	MEF TIER-III	V\\S V\\G O|\\G	20	20	0	0.00	0.00	0.00	0.00		2026-12-19 01:34:22.927+00	20.00	405.00	0.00	0.00	1	f	0.00	30.00	f	f	0.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_Line 1_m_106_1795076738876	2026-12-18	Shift C (12AM-7AM)	Line 1	11	m_106_1795076738876	BFW-106	S.Prajapati	it_mef_t3_bottom_finish	MEF TIER-III	Rear-Front-Side-Finish-milling	20	20	0	0.00	5.00	0.00	0.00		2026-12-19 01:34:34.034+00	18.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	10.00	0.00	0.00	0.00
2026-12-18_Shift C (12AM-7AM)_Line 1_m1795849712817	2026-12-18	Shift C (12AM-7AM)	Line 1	12	m1795849712817	U. URADE		\N			0	0	0	375.00	0.00	0.00	0.00		2026-12-19 01:34:57.782+00	0.00	375.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-19_Shift A (7AM-3:30PM)_line 4_m1796901599884	2026-12-19	Shift A (7AM-3:30PM)	line 4	2	m1796901599884	BFW-60	No Operater	\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-19 03:09:10.741+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-19_Shift A (7AM-3:30PM)_line 4_m1796901673643	2026-12-19	Shift A (7AM-3:30PM)	line 4	6	m1796901673643	SUPERMAX-1	No Operater	\N			0	0	0	465.00	0.00	0.00	0.00		2026-12-19 03:09:41.745+00	0.00	465.00	0.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
2026-12-19_Shift A (7AM-3:30PM)_line 4_m1796901693962	2026-12-19	Shift A (7AM-3:30PM)	line 4	7	m1796901693962	TOPPER-1100	No Operater	\N			0	0	0	0.00	0.00	0.00	0.00		2026-12-19 03:10:02.988+00	0.00	465.00	465.00	0.00	1	f	0.00	0.00	f	f	0.00	0.00	0.00	0.00
\.


--
-- Data for Name: shifts; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.shifts (id, shift_code, display_name, start_time, end_time, shift_working_minutes, is_active, sort_order, created_at, rest_break_minutes, cleaning_break_minutes) FROM stdin;
shift_a	Shift A	Shift A (7AM-3:30PM)	07:00:00	15:30:00	465.00	t	1	2026-11-06 04:08:29.321097+00	30	15
shift_b	Shift B	Shift B (3:30PM-12AM)	15:30:00	00:00:00	465.00	t	2	2026-11-06 04:08:29.321097+00	30	15
shift_c	Shift C	Shift C (12AM-7AM)	00:00:00	07:00:00	375.00	t	3	2026-11-06 04:08:29.321097+00	30	15
\.


--
-- Name: item_groups_id_seq; Type: SEQUENCE SET; Schema: public; Owner: -
--

SELECT pg_catalog.setval('public.item_groups_id_seq', 5, true);


--
-- Name: machine_item_cycle_times_id_seq; Type: SEQUENCE SET; Schema: public; Owner: -
--

SELECT pg_catalog.setval('public.machine_item_cycle_times_id_seq', 1298, true);


--
-- Name: operators_id_seq; Type: SEQUENCE SET; Schema: public; Owner: -
--

SELECT pg_catalog.setval('public.operators_id_seq', 154, true);


--
-- Name: qc_defect_reasons_id_seq; Type: SEQUENCE SET; Schema: public; Owner: -
--

SELECT pg_catalog.setval('public.qc_defect_reasons_id_seq', 1, false);


--
-- Name: qc_inspectors_id_seq; Type: SEQUENCE SET; Schema: public; Owner: -
--

SELECT pg_catalog.setval('public.qc_inspectors_id_seq', 1, false);


--
-- Name: shift_incharges_id_seq; Type: SEQUENCE SET; Schema: public; Owner: -
--

SELECT pg_catalog.setval('public.shift_incharges_id_seq', 13, true);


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

\unrestrict wnUhcwUdIgC2Qb5dhLe7iYAclYVbrWuzF6Lo9UQNwEQfHPtzycjT6cbFxeqgnqz

