-- 1. Add Sales Plan columns to public.items
ALTER TABLE public.items
  ADD COLUMN IF NOT EXISTS sales_category   TEXT CHECK (sales_category IN ('domestic', 'export')),
  ADD COLUMN IF NOT EXISTS sales_plan_label TEXT,
  ADD COLUMN IF NOT EXISTS machining_rate   NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (machining_rate >= 0),
  ADD COLUMN IF NOT EXISTS selling_rate     NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (selling_rate >= 0),
  ADD COLUMN IF NOT EXISTS sales_remarks    TEXT;

-- 2. Seed initial NSSL Sales Plan categories, formal labels, rates, and remarks
--    Normalizes whitespace & casing so multi-space names (e.g. 'NEF  4  S  TYPE') and sibling rows match cleanly.
WITH seed_data (match_name, match_code, sales_category, sales_plan_label, machining_rate, selling_rate, sales_remarks) AS (
  VALUES
    ('a-4',          NULL,    'domestic', 'AVL-4 CYL. HEAD (BI)',             1100.00::NUMERIC(12,2),  1100.00::NUMERIC(12,2), 'JOB WORK'),
    ('dhurve',       NULL,    'domestic', 'AVL-4 CYL. HEAD (BI) DHRUV MODEL', 1229.02::NUMERIC(12,2),  5222.56::NUMERIC(12,2), 'JOB WORK'),
    ('nef 4 s type', NULL,    'domestic', 'NEF-4 (S-TYPE) CYL. HEAD',          950.00::NUMERIC(12,2),  5696.79::NUMERIC(12,2), 'JOB WORK'),
    ('nef-4-p-type', NULL,    'domestic', 'NEF-4 (P-TYPE) CYL. HEAD',          950.00::NUMERIC(12,2),  5696.79::NUMERIC(12,2), 'JOB WORK'),
    ('mef tier-iii', NULL,    'domestic', 'NEF-4 (T-III) CYL. HEAD',          1010.00::NUMERIC(12,2),  1010.00::NUMERIC(12,2), 'JOB WORK'),
    ('tier 3',       NULL,    'domestic', 'NEF-4 (T-III) CYL. HEAD (T-3)',    1010.00::NUMERIC(12,2),  1010.00::NUMERIC(12,2), 'JOB WORK'),
    ('vst',          NULL,    'domestic', 'GEAR BOX HSG. (VST)',              1485.60::NUMERIC(12,2),  1485.60::NUMERIC(12,2), 'SALE'),
    ('4-s.pp',       NULL,    'domestic', '4SP CYLINDER HEAD TATA MOTORS',    1160.00::NUMERIC(12,2),  1160.00::NUMERIC(12,2), 'JOB WORK'),
    ('5074',         NULL,    'export',   'U - 5074 CYL. HEAD (3-BORE)',      5225.00::NUMERIC(12,2), 14956.00::NUMERIC(12,2), 'SALE'),
    ('2932',         NULL,    'export',   'U - 2932 CYL. HEAD (6-BORE)',      6270.00::NUMERIC(12,2), 15583.00::NUMERIC(12,2), 'SALE'),
    ('itr',          '2932',  'export',   'U - 2932 CYL. HEAD (6-BORE) [ITR]',6270.00::NUMERIC(12,2), 15583.00::NUMERIC(12,2), 'SALE'),
    ('5073',         NULL,    'export',   'U - 5073 CYL. HEAD (6-BORE)',      6270.00::NUMERIC(12,2), 16190.00::NUMERIC(12,2), 'SALE'),
    ('11711',        NULL,    'export',   'U - 11711 / 11712 CYL.HEAD',       7200.00::NUMERIC(12,2), 17748.00::NUMERIC(12,2), 'SALE'),
    ('6425',         NULL,    'export',   'U - 6412 / 6425 CYL. HEAD',       7200.00::NUMERIC(12,2), 19420.00::NUMERIC(12,2), 'SALE'),
    ('6427',         NULL,    'export',   'U - 6409 / 6427 CYL.HEAD',      10083.00::NUMERIC(12,2), 31105.00::NUMERIC(12,2), 'SALE'),
    ('ur',           NULL,    'export',   'U - 40038 CYL.HEAD (6 BORE)',      6900.00::NUMERIC(12,2), 23085.00::NUMERIC(12,2), 'SALE')
)
UPDATE public.items i
SET
  sales_category   = s.sales_category,
  sales_plan_label = s.sales_plan_label,
  machining_rate   = s.machining_rate,
  selling_rate     = s.selling_rate,
  sales_remarks    = s.sales_remarks
FROM seed_data s
WHERE LOWER(REGEXP_REPLACE(BTRIM(i.item_name), '\s+', ' ', 'g')) = s.match_name
  AND (
    s.match_code IS NULL
    OR LOWER(REGEXP_REPLACE(BTRIM(COALESCE(i.item_code, '')), '\s+', ' ', 'g')) = s.match_code
  );

-- 3. Sales Plan Summary RPC:
--    - Deduplicates multi-operation sibling rows in public.items by canonical item_name
--    - Aggregates Pre-QC finished production quantity strictly from public.shift_item_production.total_production
--      (the exact same source used by the Monthly Run Sheet, never summing across machining operations)
--    - Uses LEFT JOIN + COALESCE(..., 0) so all items appear for rate & category management
DROP FUNCTION IF EXISTS public.get_sales_plan_summary(DATE, DATE);

CREATE OR REPLACE FUNCTION public.get_sales_plan_summary(
  p_start_date DATE,
  p_end_date   DATE
)
RETURNS TABLE (
  item_id          TEXT,
  item_name        TEXT,
  sales_plan_label TEXT,
  sales_category   TEXT,
  sales_remarks    TEXT,
  pre_qc_qty       BIGINT,
  machining_rate   NUMERIC(12, 2),
  selling_rate     NUMERIC(12, 2),
  total_revenue    NUMERIC(14, 2),
  total_sale_value NUMERIC(14, 2)
)
LANGUAGE sql
STABLE
AS $$
  WITH canonical_items AS (
    SELECT
      LOWER(REGEXP_REPLACE(BTRIM(COALESCE(NULLIF(BTRIM(i.item_name), ''), i.item_code, i.id)), '\s+', ' ', 'g')) AS canon_key,
      MIN(i.id) AS item_id,
      MIN(REGEXP_REPLACE(BTRIM(COALESCE(NULLIF(BTRIM(i.item_name), ''), i.item_code, i.id)), '\s+', ' ', 'g')) AS item_name,
      LOWER(REGEXP_REPLACE(BTRIM(COALESCE(MAX(NULLIF(BTRIM(i.item_code), '')), '')), '\s+', ' ', 'g')) AS norm_code,
      ARRAY_AGG(i.id) AS sibling_ids,
      MAX(NULLIF(BTRIM(i.sales_plan_label), '')) AS sales_plan_label,
      MAX(NULLIF(BTRIM(i.sales_category), '')) AS sales_category,
      MAX(NULLIF(BTRIM(i.sales_remarks), '')) AS sales_remarks,
      COALESCE(MAX(i.machining_rate), 0)::NUMERIC(12, 2) AS machining_rate,
      COALESCE(MAX(i.selling_rate), 0)::NUMERIC(12, 2) AS selling_rate
    FROM public.items i
    GROUP BY 1
  ),
  prod_rows AS (
    SELECT
      sip.item_id,
      LOWER(REGEXP_REPLACE(BTRIM(COALESCE(sip.item_key, '')), '\s+', ' ', 'g')) AS norm_key,
      LOWER(REGEXP_REPLACE(BTRIM(COALESCE(sip.item_code, '')), '\s+', ' ', 'g')) AS norm_code,
      LOWER(REGEXP_REPLACE(BTRIM(COALESCE(sip.item_name, '')), '\s+', ' ', 'g')) AS norm_name,
      GREATEST(0, COALESCE(sip.total_production, 0))::BIGINT AS qty
    FROM public.shift_item_production sip
    WHERE (p_start_date IS NULL OR sip.log_date >= p_start_date)
      AND (p_end_date IS NULL OR sip.log_date <= p_end_date)
  ),
  resolved_qty AS (
    SELECT
      ci_match.item_id,
      SUM(p.qty)::BIGINT AS pre_qc_qty
    FROM prod_rows p
    CROSS JOIN LATERAL (
      SELECT ci.item_id
      FROM canonical_items ci
      WHERE (p.item_id IS NOT NULL AND BTRIM(p.item_id) = ANY(ci.sibling_ids))
         OR (p.norm_name <> '' AND ci.canon_key = p.norm_name)
         OR (p.norm_code <> '' AND ci.norm_code = p.norm_code)
         OR (p.norm_key <> '' AND (ci.norm_code = p.norm_key OR ci.canon_key = p.norm_key))
      ORDER BY
        CASE
          WHEN p.item_id IS NOT NULL AND BTRIM(p.item_id) = ANY(ci.sibling_ids) THEN 1
          WHEN p.norm_name <> '' AND ci.canon_key = p.norm_name THEN 2
          WHEN p.norm_code <> '' AND ci.norm_code = p.norm_code THEN 3
          ELSE 4
        END
      LIMIT 1
    ) ci_match
    GROUP BY ci_match.item_id
  )
  SELECT
    ci.item_id,
    ci.item_name,
    ci.sales_plan_label,
    ci.sales_category,
    ci.sales_remarks,
    COALESCE(rq.pre_qc_qty, 0)::BIGINT AS pre_qc_qty,
    ci.machining_rate,
    ci.selling_rate,
    (COALESCE(rq.pre_qc_qty, 0) * ci.machining_rate)::NUMERIC(14, 2) AS total_revenue,
    (COALESCE(rq.pre_qc_qty, 0) * ci.selling_rate)::NUMERIC(14, 2)   AS total_sale_value
  FROM canonical_items ci
  LEFT JOIN resolved_qty rq
    ON rq.item_id = ci.item_id
  ORDER BY
    CASE ci.sales_category
      WHEN 'domestic' THEN 1
      WHEN 'export' THEN 2
      ELSE 3
    END,
    total_sale_value DESC,
    COALESCE(ci.sales_plan_label, ci.item_name) ASC;
$$;

GRANT EXECUTE ON FUNCTION public.get_sales_plan_summary(DATE, DATE)
  TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
