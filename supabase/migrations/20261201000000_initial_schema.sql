


SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;


CREATE SCHEMA IF NOT EXISTS "public";


ALTER SCHEMA "public" OWNER TO "pg_database_owner";


COMMENT ON SCHEMA "public" IS 'standard public schema';



CREATE OR REPLACE FUNCTION "public"."check_shift_edit_window"("p_log_date" "date", "p_shift" "text", "p_buffer_minutes" integer DEFAULT 30) RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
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


ALTER FUNCTION "public"."check_shift_edit_window"("p_log_date" "date", "p_shift" "text", "p_buffer_minutes" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_factory_time_context"() RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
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


ALTER FUNCTION "public"."get_factory_time_context"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."rls_auto_enable"() RETURNS "event_trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'pg_catalog'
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


ALTER FUNCTION "public"."rls_auto_enable"() OWNER TO "postgres";

SET default_tablespace = '';

SET default_table_access_method = "heap";


CREATE TABLE IF NOT EXISTS "public"."items" (
    "id" "text" NOT NULL,
    "item_code" "text" NOT NULL,
    "item_name" "text" NOT NULL,
    "operation" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"()
);


ALTER TABLE "public"."items" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."machine_item_cycle_times" (
    "id" integer NOT NULL,
    "machine_id" "text" NOT NULL,
    "item_id" "text" NOT NULL,
    "operation" "text" NOT NULL,
    "cycle_time" numeric(10,2) DEFAULT 0.00 NOT NULL,
    "is_active" boolean DEFAULT true NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."machine_item_cycle_times" OWNER TO "postgres";


CREATE SEQUENCE IF NOT EXISTS "public"."machine_item_cycle_times_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."machine_item_cycle_times_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."machine_item_cycle_times_id_seq" OWNED BY "public"."machine_item_cycle_times"."id";



CREATE TABLE IF NOT EXISTS "public"."machines" (
    "id" "text" NOT NULL,
    "name" "text" NOT NULL,
    "code" "text" NOT NULL,
    "line" "text" DEFAULT 'Line 1'::"text",
    "type" "text",
    "status" "text" DEFAULT 'active'::"text",
    "created_at" timestamp with time zone DEFAULT "now"(),
    "sort_order" bigint DEFAULT 0,
    CONSTRAINT "machines_status_check" CHECK (("status" = ANY (ARRAY['active'::"text", 'maintenance'::"text", 'idle'::"text"])))
);


ALTER TABLE "public"."machines" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."operators" (
    "id" integer NOT NULL,
    "name" "text" NOT NULL,
    "is_active" boolean DEFAULT true,
    "created_at" timestamp with time zone DEFAULT "now"()
);


ALTER TABLE "public"."operators" OWNER TO "postgres";


CREATE SEQUENCE IF NOT EXISTS "public"."operators_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."operators_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."operators_id_seq" OWNED BY "public"."operators"."id";



CREATE TABLE IF NOT EXISTS "public"."production_lines" (
    "id" "text" NOT NULL,
    "name" "text" NOT NULL,
    "description" "text" DEFAULT ''::"text",
    "daily_working_minutes" numeric(10,2) DEFAULT 1305 NOT NULL,
    "is_active" boolean DEFAULT true NOT NULL,
    "sort_order" integer DEFAULT 0 NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."production_lines" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."shift_incharges" (
    "id" integer NOT NULL,
    "name" "text" NOT NULL,
    "is_active" boolean DEFAULT true NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."shift_incharges" OWNER TO "postgres";


ALTER TABLE "public"."shift_incharges" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."shift_incharges_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."shift_item_production" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "log_date" "date" NOT NULL,
    "shift" "text" NOT NULL,
    "line" "text" NOT NULL,
    "item_key" "text" NOT NULL,
    "item_id" "text",
    "item_code" "text" DEFAULT ''::"text" NOT NULL,
    "item_name" "text" NOT NULL,
    "total_production" integer DEFAULT 0 NOT NULL,
    "remarks" "text" DEFAULT ''::"text" NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "shift_item_production_total_production_check" CHECK (("total_production" >= 0))
);


ALTER TABLE "public"."shift_item_production" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."shift_line_incharges" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "log_date" "date" NOT NULL,
    "shift" "text" NOT NULL,
    "line" "text" NOT NULL,
    "incharge_name" "text" DEFAULT ''::"text" NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."shift_line_incharges" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."shift_logs" (
    "id" "text" NOT NULL,
    "log_date" "date" NOT NULL,
    "shift" "text" NOT NULL,
    "line" "text" NOT NULL,
    "sr_no" integer NOT NULL,
    "machine_id" "text",
    "machine_name" "text" NOT NULL,
    "operator_name" "text" DEFAULT ''::"text",
    "item_id" "text" DEFAULT ''::"text",
    "item_name" "text" DEFAULT ''::"text",
    "operation" "text" DEFAULT ''::"text",
    "std_output" integer DEFAULT 0,
    "actual_output" integer DEFAULT 0,
    "rework" integer DEFAULT 0,
    "bd_no_disc" numeric(10,2) DEFAULT 0.00,
    "bd_change" numeric(10,2) DEFAULT 0.00,
    "bd_power" numeric(10,2) DEFAULT 0.00,
    "bd_operator" numeric(10,2) DEFAULT 0.00,
    "remarks" "text" DEFAULT ''::"text",
    "updated_at" timestamp with time zone DEFAULT "now"(),
    "cycle_time" numeric(10,2) DEFAULT 0.00 NOT NULL,
    "total_working_minutes" numeric(10,2) DEFAULT 1350.00 NOT NULL,
    "bd_machine" numeric(10,2) DEFAULT 0.00,
    "bd_fix_prog" numeric(10,2) DEFAULT 0.00,
    "bd_no_disc_pct" numeric(6,2) GENERATED ALWAYS AS ("round"(((COALESCE("bd_no_disc", (0)::numeric) / NULLIF("total_working_minutes", (0)::numeric)) * 100.0), 2)) STORED,
    "bd_change_pct" numeric(6,2) GENERATED ALWAYS AS ("round"(((COALESCE("bd_change", (0)::numeric) / NULLIF("total_working_minutes", (0)::numeric)) * 100.0), 2)) STORED,
    "bd_power_pct" numeric(6,2) GENERATED ALWAYS AS ("round"(((COALESCE("bd_power", (0)::numeric) / NULLIF("total_working_minutes", (0)::numeric)) * 100.0), 2)) STORED,
    "bd_operator_pct" numeric(6,2) GENERATED ALWAYS AS ("round"(((COALESCE("bd_operator", (0)::numeric) / NULLIF("total_working_minutes", (0)::numeric)) * 100.0), 2)) STORED,
    "bd_machine_pct" numeric(6,2) GENERATED ALWAYS AS ("round"(((COALESCE("bd_machine", (0)::numeric) / NULLIF("total_working_minutes", (0)::numeric)) * 100.0), 2)) STORED,
    "bd_fix_prog_pct" numeric(6,2) GENERATED ALWAYS AS ("round"(((COALESCE("bd_fix_prog", (0)::numeric) / NULLIF("total_working_minutes", (0)::numeric)) * 100.0), 2)) STORED,
    "run_no" integer DEFAULT 1 NOT NULL,
    "is_temp_machine" boolean DEFAULT false NOT NULL,
    "bd_misc" numeric(10,2) DEFAULT 0.00 NOT NULL,
    "bd_misc_pct" numeric(6,2) GENERATED ALWAYS AS ("round"(((COALESCE("bd_misc", (0)::numeric) / NULLIF("total_working_minutes", (0)::numeric)) * 100.0), 2)) STORED,
    "total_bd_minutes" numeric(10,2) GENERATED ALWAYS AS (((((((COALESCE("bd_no_disc", (0)::numeric) + COALESCE("bd_change", (0)::numeric)) + COALESCE("bd_power", (0)::numeric)) + COALESCE("bd_operator", (0)::numeric)) + COALESCE("bd_machine", (0)::numeric)) + COALESCE("bd_fix_prog", (0)::numeric)) + COALESCE("bd_misc", (0)::numeric))) STORED,
    "total_bd_pct" numeric(6,2) GENERATED ALWAYS AS ("round"(((((((((COALESCE("bd_no_disc", (0)::numeric) + COALESCE("bd_change", (0)::numeric)) + COALESCE("bd_power", (0)::numeric)) + COALESCE("bd_operator", (0)::numeric)) + COALESCE("bd_machine", (0)::numeric)) + COALESCE("bd_fix_prog", (0)::numeric)) + COALESCE("bd_misc", (0)::numeric)) / NULLIF("total_working_minutes", (0)::numeric)) * 100.0), 2)) STORED,
    "overtime_minutes" numeric(8,2) DEFAULT 0 NOT NULL,
    "is_merged_dt" boolean DEFAULT false NOT NULL,
    "is_manual_std" boolean DEFAULT false NOT NULL,
    CONSTRAINT "shift_logs_overtime_minutes_check" CHECK (("overtime_minutes" >= (0)::numeric))
);


ALTER TABLE "public"."shift_logs" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."shifts" (
    "id" "text" NOT NULL,
    "shift_code" "text" NOT NULL,
    "display_name" "text" NOT NULL,
    "start_time" time without time zone NOT NULL,
    "end_time" time without time zone NOT NULL,
    "shift_working_minutes" numeric(10,2) DEFAULT 450.00 NOT NULL,
    "is_active" boolean DEFAULT true NOT NULL,
    "sort_order" integer DEFAULT 0 NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "rest_break_minutes" integer DEFAULT 30 NOT NULL,
    "cleaning_break_minutes" integer DEFAULT 15 NOT NULL
);


ALTER TABLE "public"."shifts" OWNER TO "postgres";


CREATE OR REPLACE VIEW "public"."vw_powerbi_shift_logs" AS
 SELECT "id",
    "log_date",
    "shift",
    "line",
    "sr_no",
    "run_no",
    "machine_id",
    "machine_name",
    "is_temp_machine",
    "operator_name",
    "item_id",
    "item_name",
    "operation",
    "cycle_time",
    "total_working_minutes",
    "std_output",
    "actual_output",
    "rework",
    "bd_no_disc",
    "bd_no_disc_pct",
    "bd_change",
    "bd_change_pct",
    "bd_power",
    "bd_power_pct",
    "bd_operator",
    "bd_operator_pct",
    "bd_machine",
    "bd_machine_pct",
    "bd_fix_prog",
    "bd_fix_prog_pct",
    "bd_misc",
    "bd_misc_pct",
    "total_bd_minutes",
    "total_bd_pct",
        CASE
            WHEN (COALESCE("std_output", 0) > 0) THEN "round"((((COALESCE("actual_output", 0))::numeric / ("std_output")::numeric) * 100.0), 2)
            ELSE (0)::numeric
        END AS "efficiency_pct",
    "remarks",
    "updated_at"
   FROM "public"."shift_logs" "s";


ALTER VIEW "public"."vw_powerbi_shift_logs" OWNER TO "postgres";


ALTER TABLE ONLY "public"."machine_item_cycle_times" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."machine_item_cycle_times_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."operators" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."operators_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."items"
    ADD CONSTRAINT "items_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."machine_item_cycle_times"
    ADD CONSTRAINT "machine_item_cycle_times_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."machines"
    ADD CONSTRAINT "machines_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."operators"
    ADD CONSTRAINT "operators_name_key" UNIQUE ("name");



ALTER TABLE ONLY "public"."operators"
    ADD CONSTRAINT "operators_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."production_lines"
    ADD CONSTRAINT "production_lines_name_key" UNIQUE ("name");



ALTER TABLE ONLY "public"."production_lines"
    ADD CONSTRAINT "production_lines_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."shift_incharges"
    ADD CONSTRAINT "shift_incharges_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."shift_item_production"
    ADD CONSTRAINT "shift_item_production_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."shift_line_incharges"
    ADD CONSTRAINT "shift_line_incharges_date_shift_line_key" UNIQUE ("log_date", "shift", "line");



ALTER TABLE ONLY "public"."shift_line_incharges"
    ADD CONSTRAINT "shift_line_incharges_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."shift_logs"
    ADD CONSTRAINT "shift_logs_log_date_shift_line_machine_run_key" UNIQUE ("log_date", "shift", "line", "machine_id", "run_no");



ALTER TABLE ONLY "public"."shift_logs"
    ADD CONSTRAINT "shift_logs_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."shifts"
    ADD CONSTRAINT "shifts_display_name_key" UNIQUE ("display_name");



ALTER TABLE ONLY "public"."shifts"
    ADD CONSTRAINT "shifts_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."shifts"
    ADD CONSTRAINT "shifts_shift_code_key" UNIQUE ("shift_code");



ALTER TABLE ONLY "public"."machine_item_cycle_times"
    ADD CONSTRAINT "uq_machine_item_operation" UNIQUE ("machine_id", "item_id", "operation");



ALTER TABLE ONLY "public"."shift_item_production"
    ADD CONSTRAINT "uq_shift_item_production" UNIQUE ("log_date", "shift", "line", "item_key");



CREATE INDEX "idx_mict_lookup" ON "public"."machine_item_cycle_times" USING "btree" ("machine_id", "item_id", "operation");



CREATE INDEX "idx_shift_item_prod_date_shift_line" ON "public"."shift_item_production" USING "btree" ("log_date", "shift", "line");



CREATE INDEX "idx_shift_item_prod_item_key" ON "public"."shift_item_production" USING "btree" ("item_key", "log_date");



CREATE INDEX "idx_shift_logs_filter" ON "public"."shift_logs" USING "btree" ("log_date", "shift", "line");



CREATE UNIQUE INDEX "shift_incharges_name_lower_uidx" ON "public"."shift_incharges" USING "btree" ("lower"("btrim"("name")));



CREATE INDEX "shift_line_incharges_date_idx" ON "public"."shift_line_incharges" USING "btree" ("log_date");



ALTER TABLE ONLY "public"."machine_item_cycle_times"
    ADD CONSTRAINT "fk_mict_item" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON UPDATE CASCADE ON DELETE CASCADE;



ALTER TABLE ONLY "public"."machine_item_cycle_times"
    ADD CONSTRAINT "fk_mict_machine" FOREIGN KEY ("machine_id") REFERENCES "public"."machines"("id") ON UPDATE CASCADE ON DELETE CASCADE;



ALTER TABLE ONLY "public"."shift_item_production"
    ADD CONSTRAINT "shift_item_production_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE SET NULL;



CREATE POLICY "Allow all access to items" ON "public"."items" USING (true) WITH CHECK (true);



CREATE POLICY "Allow all access to machines" ON "public"."machines" USING (true) WITH CHECK (true);



CREATE POLICY "Allow all access to operators" ON "public"."operators" USING (true) WITH CHECK (true);



CREATE POLICY "Allow all access to shift_logs" ON "public"."shift_logs" USING (true) WITH CHECK (true);



ALTER TABLE "public"."items" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."machine_item_cycle_times" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."machines" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."operators" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."production_lines" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."shift_incharges" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."shift_item_production" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."shift_line_incharges" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."shift_logs" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."shifts" ENABLE ROW LEVEL SECURITY;


GRANT USAGE ON SCHEMA "public" TO "postgres";
GRANT USAGE ON SCHEMA "public" TO "anon";
GRANT USAGE ON SCHEMA "public" TO "authenticated";
GRANT USAGE ON SCHEMA "public" TO "service_role";



GRANT ALL ON FUNCTION "public"."check_shift_edit_window"("p_log_date" "date", "p_shift" "text", "p_buffer_minutes" integer) TO "anon";
GRANT ALL ON FUNCTION "public"."check_shift_edit_window"("p_log_date" "date", "p_shift" "text", "p_buffer_minutes" integer) TO "authenticated";
GRANT ALL ON FUNCTION "public"."check_shift_edit_window"("p_log_date" "date", "p_shift" "text", "p_buffer_minutes" integer) TO "service_role";



GRANT ALL ON FUNCTION "public"."get_factory_time_context"() TO "anon";
GRANT ALL ON FUNCTION "public"."get_factory_time_context"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_factory_time_context"() TO "service_role";



GRANT ALL ON FUNCTION "public"."rls_auto_enable"() TO "anon";
GRANT ALL ON FUNCTION "public"."rls_auto_enable"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."rls_auto_enable"() TO "service_role";



GRANT ALL ON TABLE "public"."items" TO "anon";
GRANT ALL ON TABLE "public"."items" TO "authenticated";
GRANT ALL ON TABLE "public"."items" TO "service_role";



GRANT ALL ON TABLE "public"."machine_item_cycle_times" TO "anon";
GRANT ALL ON TABLE "public"."machine_item_cycle_times" TO "authenticated";
GRANT ALL ON TABLE "public"."machine_item_cycle_times" TO "service_role";



GRANT ALL ON SEQUENCE "public"."machine_item_cycle_times_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."machine_item_cycle_times_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."machine_item_cycle_times_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."machines" TO "anon";
GRANT ALL ON TABLE "public"."machines" TO "authenticated";
GRANT ALL ON TABLE "public"."machines" TO "service_role";



GRANT ALL ON TABLE "public"."operators" TO "anon";
GRANT ALL ON TABLE "public"."operators" TO "authenticated";
GRANT ALL ON TABLE "public"."operators" TO "service_role";



GRANT ALL ON SEQUENCE "public"."operators_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."operators_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."operators_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."production_lines" TO "anon";
GRANT ALL ON TABLE "public"."production_lines" TO "authenticated";
GRANT ALL ON TABLE "public"."production_lines" TO "service_role";



GRANT ALL ON TABLE "public"."shift_incharges" TO "anon";
GRANT ALL ON TABLE "public"."shift_incharges" TO "authenticated";
GRANT ALL ON TABLE "public"."shift_incharges" TO "service_role";



GRANT ALL ON SEQUENCE "public"."shift_incharges_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."shift_incharges_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."shift_incharges_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."shift_item_production" TO "anon";
GRANT ALL ON TABLE "public"."shift_item_production" TO "authenticated";
GRANT ALL ON TABLE "public"."shift_item_production" TO "service_role";



GRANT ALL ON TABLE "public"."shift_line_incharges" TO "anon";
GRANT ALL ON TABLE "public"."shift_line_incharges" TO "authenticated";
GRANT ALL ON TABLE "public"."shift_line_incharges" TO "service_role";



GRANT ALL ON TABLE "public"."shift_logs" TO "anon";
GRANT ALL ON TABLE "public"."shift_logs" TO "authenticated";
GRANT ALL ON TABLE "public"."shift_logs" TO "service_role";



GRANT ALL ON TABLE "public"."shifts" TO "anon";
GRANT ALL ON TABLE "public"."shifts" TO "authenticated";
GRANT ALL ON TABLE "public"."shifts" TO "service_role";



GRANT ALL ON TABLE "public"."vw_powerbi_shift_logs" TO "anon";
GRANT ALL ON TABLE "public"."vw_powerbi_shift_logs" TO "authenticated";
GRANT ALL ON TABLE "public"."vw_powerbi_shift_logs" TO "service_role";



ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "service_role";






ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "service_role";






ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "service_role";







