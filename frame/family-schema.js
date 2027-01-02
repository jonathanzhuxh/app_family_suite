/**
 * Canonical SQLite v2 DDL for app_family_suite.
 * Mirrors family SQLite schema 100% — consumed by both frame/family-db.js and frame/family-export.js.
 */

export const FINANCE_SCHEMA_SQL = `
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS fin_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS fin_fx_rates (
  currency TEXT PRIMARY KEY CHECK (length(currency) = 3 AND currency = upper(currency)),
  to_sgd REAL NOT NULL CHECK (to_sgd > 0),
  minor_scale INTEGER NOT NULL DEFAULT 100 CHECK (minor_scale IN (1, 100, 1000)),
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS fin_accounts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  owner TEXT NOT NULL CHECK (owner IN ('Jonathan', 'ShinyRyo', 'Jerry')),
  account_type TEXT NOT NULL CHECK (account_type IN ('cash', 'debit', 'credit', 'asset')),
  currency TEXT NOT NULL DEFAULT 'SGD' REFERENCES fin_fx_rates(currency),
  sort_order INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  notes TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS fin_categories (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('expense', 'income')),
  group_name TEXT NOT NULL,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  updated_at TEXT NOT NULL,
  UNIQUE (kind, group_name, name)
);
CREATE TABLE IF NOT EXISTS fin_transactions (
  id TEXT PRIMARY KEY,
  tx_date TEXT NOT NULL,
  tx_time TEXT NOT NULL DEFAULT '00:00',
  kind TEXT NOT NULL CHECK (kind IN ('expense', 'income', 'transfer', 'balance_update')),
  category_id TEXT REFERENCES fin_categories(id),
  account_id TEXT NOT NULL REFERENCES fin_accounts(id),
  to_account_id TEXT REFERENCES fin_accounts(id),
  amount_minor INTEGER NOT NULL,
  currency TEXT NOT NULL REFERENCES fin_fx_rates(currency),
  fx_rate_to_sgd REAL CHECK (fx_rate_to_sgd IS NULL OR fx_rate_to_sgd > 0),
  to_amount_minor INTEGER CHECK (to_amount_minor IS NULL OR to_amount_minor >= 0),
  to_currency TEXT REFERENCES fin_fx_rates(currency),
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL CHECK (created_by IN ('Jonathan', 'ShinyRyo', 'Jerry', 'import')),
  include_in_stats INTEGER NOT NULL DEFAULT 1 CHECK (include_in_stats IN (0, 1)),
  include_in_budget INTEGER NOT NULL DEFAULT 1 CHECK (include_in_budget IN (0, 1)),
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL CHECK (updated_by IN ('Jonathan', 'ShinyRyo', 'Jerry', 'import')),
  CHECK (
    (kind IN ('expense', 'income') AND category_id IS NOT NULL AND to_account_id IS NULL AND amount_minor > 0)
    OR (kind = 'transfer' AND to_account_id IS NOT NULL AND to_account_id != account_id AND category_id IS NULL AND amount_minor > 0 AND include_in_stats = 0 AND include_in_budget = 0)
    OR (kind = 'balance_update' AND category_id IS NULL AND to_account_id IS NULL AND include_in_stats = 0 AND include_in_budget = 0)
  )
);
CREATE INDEX IF NOT EXISTS idx_fin_tx_date ON fin_transactions(tx_date DESC, tx_time DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_fin_tx_account ON fin_transactions(account_id, tx_date);
CREATE INDEX IF NOT EXISTS idx_fin_tx_to_account ON fin_transactions(to_account_id, tx_date);
CREATE INDEX IF NOT EXISTS idx_fin_tx_category ON fin_transactions(category_id);
CREATE INDEX IF NOT EXISTS idx_fin_tx_cp ON fin_transactions(kind, account_id, tx_date DESC, tx_time DESC, updated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_fin_tx_stats ON fin_transactions(include_in_stats, kind, tx_date);
CREATE TABLE IF NOT EXISTS fin_budgets (
  id TEXT PRIMARY KEY,
  year_month TEXT NOT NULL,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('total', 'group', 'category')),
  scope_key TEXT NOT NULL,
  amount_sgd_minor INTEGER NOT NULL CHECK (amount_sgd_minor >= 0),
  updated_at TEXT NOT NULL,
  UNIQUE (year_month, scope_type, scope_key)
);
CREATE INDEX IF NOT EXISTS idx_fin_budgets_ym ON fin_budgets(year_month, scope_type, scope_key);
CREATE TABLE IF NOT EXISTS fin_recurring (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  group_name TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL CHECK (kind IN ('expense', 'income', 'transfer')),
  category_id TEXT REFERENCES fin_categories(id),
  account_id TEXT NOT NULL REFERENCES fin_accounts(id),
  to_account_id TEXT REFERENCES fin_accounts(id),
  amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0),
  currency TEXT NOT NULL REFERENCES fin_fx_rates(currency),
  to_amount_minor INTEGER CHECK (to_amount_minor IS NULL OR to_amount_minor >= 0),
  to_currency TEXT REFERENCES fin_fx_rates(currency),
  note TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE VIEW IF NOT EXISTS v_fin_account_balances AS
WITH latest_cp AS (
  SELECT
    account_id,
    amount_minor AS cp_amount_minor,
    tx_date AS cp_date,
    tx_time AS cp_time,
    updated_at AS cp_updated_at,
    id AS cp_id,
    ROW_NUMBER() OVER (
      PARTITION BY account_id
      ORDER BY tx_date DESC, tx_time DESC, updated_at DESC, id DESC
    ) AS rn
  FROM fin_transactions
  WHERE kind = 'balance_update'
),
cp AS (
  SELECT account_id, cp_amount_minor, cp_date, cp_time, cp_updated_at, cp_id
  FROM latest_cp
  WHERE rn = 1
),
deltas AS (
  SELECT
    a.id AS account_id,
    COALESCE(SUM(
      CASE
        WHEN t.kind = 'income' AND t.account_id = a.id THEN t.amount_minor
        WHEN t.kind = 'expense' AND t.account_id = a.id THEN -t.amount_minor
        WHEN t.kind = 'transfer' AND t.account_id = a.id AND t.to_account_id = a.id THEN 0
        WHEN t.kind = 'transfer' AND t.account_id = a.id THEN -t.amount_minor
        WHEN t.kind = 'transfer' AND t.to_account_id = a.id THEN COALESCE(t.to_amount_minor, t.amount_minor)
        ELSE 0
      END
    ), 0) AS delta_minor
  FROM fin_accounts a
  LEFT JOIN cp ON cp.account_id = a.id
  LEFT JOIN fin_transactions t
    ON t.kind IN ('income', 'expense', 'transfer')
   AND (t.account_id = a.id OR t.to_account_id = a.id)
   AND (
     cp.cp_date IS NULL
     OR (t.tx_date > cp.cp_date)
     OR (t.tx_date = cp.cp_date AND t.tx_time > cp.cp_time)
     OR (
       t.tx_date = cp.cp_date
       AND t.tx_time = cp.cp_time
       AND (
         t.updated_at > cp.cp_updated_at
         OR (t.updated_at = cp.cp_updated_at AND t.id > cp.cp_id)
       )
     )
   )
  GROUP BY a.id
),
totals AS (
  SELECT
    a.id, a.name, a.owner, a.account_type, a.currency, a.sort_order, a.archived,
    (COALESCE(cp.cp_amount_minor, 0) + COALESCE(d.delta_minor, 0)) AS balance_minor,
    COALESCE(fx.minor_scale, 100) AS minor_scale,
    fx.to_sgd AS to_sgd,
    cp.cp_date AS last_calibrated_date
  FROM fin_accounts a
  LEFT JOIN cp ON cp.account_id = a.id
  LEFT JOIN deltas d ON d.account_id = a.id
  LEFT JOIN fin_fx_rates fx ON fx.currency = a.currency
)
SELECT
  id, name, owner, account_type, currency, sort_order, archived, balance_minor,
  ROUND(CAST(balance_minor AS REAL) / minor_scale, CASE WHEN minor_scale = 1 THEN 0 ELSE 2 END) AS balance,
  to_sgd,
  CASE
    WHEN to_sgd IS NULL THEN NULL
    ELSE CAST(ROUND((CAST(balance_minor AS REAL) / minor_scale) * to_sgd * 100.0) AS INTEGER)
  END AS balance_sgd_minor,
  CASE
    WHEN to_sgd IS NULL THEN NULL
    ELSE ROUND(CAST(CAST(ROUND((CAST(balance_minor AS REAL) / minor_scale) * to_sgd * 100.0) AS INTEGER) AS REAL) / 100.0, 2)
  END AS balance_sgd,
  last_calibrated_date
FROM totals;
CREATE VIEW IF NOT EXISTS v_fin_monthly_summary AS
WITH per_tx AS (
  SELECT
    substr(t.tx_date, 1, 7) AS year_month,
    t.kind,
    CAST(ROUND((CAST(t.amount_minor AS REAL) / COALESCE(fx.minor_scale, 100)) * COALESCE(t.fx_rate_to_sgd, fx.to_sgd) * 100.0) AS INTEGER) AS sgd_minor
  FROM fin_transactions t
  LEFT JOIN fin_fx_rates fx ON fx.currency = t.currency
  WHERE t.kind IN ('income', 'expense') AND t.include_in_stats = 1
),
agg AS (
  SELECT
    year_month,
    COALESCE(SUM(CASE WHEN kind = 'income' THEN sgd_minor ELSE 0 END), 0) AS income_sgd_minor,
    COALESCE(SUM(CASE WHEN kind = 'expense' THEN sgd_minor ELSE 0 END), 0) AS expense_sgd_minor,
    COUNT(*) AS tx_count
  FROM per_tx
  GROUP BY year_month
)
SELECT
  year_month,
  income_sgd_minor,
  expense_sgd_minor,
  (income_sgd_minor - expense_sgd_minor) AS net_sgd_minor,
  ROUND(CAST(income_sgd_minor AS REAL) / 100.0, 2) AS income_sgd,
  ROUND(CAST(expense_sgd_minor AS REAL) / 100.0, 2) AS expense_sgd,
  ROUND(CAST(income_sgd_minor - expense_sgd_minor AS REAL) / 100.0, 2) AS net_sgd,
  tx_count
FROM agg;
`;

export const SCHEMA_DDL = Object.freeze({
  finance: FINANCE_SCHEMA_SQL,
  storage: `
CREATE TABLE IF NOT EXISTS storage_categories (
  name TEXT PRIMARY KEY,
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS storage_items (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL REFERENCES storage_categories(name) ON UPDATE CASCADE,
  stock INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
  stock_note TEXT NOT NULL DEFAULT '',
  opened INTEGER NOT NULL DEFAULT 0 CHECK (opened >= 0),
  opened_note TEXT NOT NULL DEFAULT '',
  unit TEXT NOT NULL DEFAULT '',
  low_threshold INTEGER NOT NULL DEFAULT 1 CHECK (low_threshold >= 0),
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL CHECK (updated_by IN ('Jonathan', 'ShinyRyo', 'Jerry'))
);
CREATE INDEX IF NOT EXISTS idx_storage_category ON storage_items(category, name);
`,
  health: `
CREATE TABLE IF NOT EXISTS health_profile (
  member TEXT NOT NULL CHECK (member IN ('Jonathan', 'ShinyRyo', 'Jerry')),
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL CHECK (updated_by IN ('Jonathan', 'ShinyRyo', 'Jerry')),
  PRIMARY KEY (member, key)
);
CREATE TABLE IF NOT EXISTS health_measurements (
  id TEXT PRIMARY KEY,
  member TEXT NOT NULL DEFAULT 'Jerry' CHECK (member IN ('Jonathan', 'ShinyRyo', 'Jerry')),
  record_date TEXT NOT NULL,
  height_cm REAL CHECK (height_cm IS NULL OR height_cm > 0),
  weight_kg REAL CHECK (weight_kg IS NULL OR weight_kg > 0),
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL CHECK (updated_by IN ('Jonathan', 'ShinyRyo', 'Jerry')),
  CHECK (height_cm IS NOT NULL OR weight_kg IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_health_meas_member_date ON health_measurements(member, record_date DESC);
CREATE TABLE IF NOT EXISTS health_medical (
  id TEXT PRIMARY KEY,
  member TEXT NOT NULL DEFAULT 'Jerry' CHECK (member IN ('Jonathan', 'ShinyRyo', 'Jerry')),
  record_date TEXT NOT NULL,
  record_type TEXT NOT NULL CHECK (record_type IN ('vaccine', 'visit', 'dental', 'checkup', 'other')),
  item TEXT NOT NULL,
  clinic TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL CHECK (updated_by IN ('Jonathan', 'ShinyRyo', 'Jerry'))
);
CREATE INDEX IF NOT EXISTS idx_health_med_member_date ON health_medical(member, record_date DESC, record_type);
`,
  journal: `
CREATE TABLE IF NOT EXISTS journal_entries (
  id TEXT PRIMARY KEY,
  member TEXT NOT NULL DEFAULT 'family' CHECK (member IN ('family', 'Jonathan', 'ShinyRyo', 'Jerry')),
  record_date TEXT NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT 'Jonathan' CHECK (created_by IN ('Jonathan', 'ShinyRyo', 'Jerry')),
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL DEFAULT 'Jonathan' CHECK (updated_by IN ('Jonathan', 'ShinyRyo', 'Jerry'))
);
CREATE INDEX IF NOT EXISTS idx_journal_date ON journal_entries(record_date DESC);
`,
  tasks: `
CREATE TABLE IF NOT EXISTS family_tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  category TEXT NOT NULL CHECK (length(trim(category)) > 0),
  target_date TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'done')),
  completed_date TEXT NOT NULL DEFAULT '',
  doc_path TEXT NOT NULL DEFAULT '',
  doc_paths TEXT NOT NULL DEFAULT '[]',
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL DEFAULT 'Jonathan' CHECK (updated_by IN ('Jonathan', 'ShinyRyo', 'Jerry'))
);
CREATE INDEX IF NOT EXISTS idx_tasks_status_date ON family_tasks(status, target_date);
`,
  vault: `
CREATE TABLE IF NOT EXISTS vault_items (
  id TEXT PRIMARY KEY,
  member TEXT NOT NULL DEFAULT 'family' CHECK (member IN ('family', 'Jonathan', 'ShinyRyo', 'Jerry')),
  category TEXT NOT NULL CHECK (category IN ('id_doc', 'bank_card', 'contract', 'contact')),
  title TEXT NOT NULL,
  identifier TEXT NOT NULL DEFAULT '',
  expiry_date TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL DEFAULT 'Jonathan' CHECK (updated_by IN ('Jonathan', 'ShinyRyo', 'Jerry'))
);
CREATE INDEX IF NOT EXISTS idx_vault_cat_expiry ON vault_items(category, expiry_date);
`,
  weather: `
CREATE TABLE IF NOT EXISTS weather_events (
  id TEXT PRIMARY KEY,
  member TEXT NOT NULL CHECK (member IN ('Jonathan', 'ShinyRyo', 'Jerry')),
  kind TEXT NOT NULL CHECK (kind IN ('sunny', 'rainy', 'moderate_rain', 'heavy_rain')),
  points INTEGER NOT NULL DEFAULT 1 CHECK (points BETWEEN 1 AND 10),
  title TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  record_date TEXT NOT NULL,
  resolved INTEGER NOT NULL DEFAULT 0 CHECK (resolved IN (0, 1)),
  resolve_note TEXT NOT NULL DEFAULT '',
  resolved_date TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL CHECK (created_by IN ('Jonathan', 'ShinyRyo', 'Jerry')),
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL CHECK (updated_by IN ('Jonathan', 'ShinyRyo', 'Jerry'))
);
CREATE INDEX IF NOT EXISTS idx_weather_member_date ON weather_events(member, record_date DESC, kind, resolved);
`,
  wishlist: `
CREATE TABLE IF NOT EXISTS wishlist_items (
  id TEXT PRIMARY KEY,
  member TEXT NOT NULL CHECK (member IN ('family', 'Jonathan', 'ShinyRyo', 'Jerry')),
  category TEXT NOT NULL CHECK (category IN ('eat', 'play', 'buy', 'visit', 'do')),
  title TEXT NOT NULL,
  location_url TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
  note TEXT NOT NULL DEFAULT '',
  completed_date TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL CHECK (created_by IN ('Jonathan', 'ShinyRyo', 'Jerry')),
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL CHECK (updated_by IN ('Jonathan', 'ShinyRyo', 'Jerry'))
);
CREATE INDEX IF NOT EXISTS idx_wishlist_status_cat ON wishlist_items(status, category, member);
`,
  outings: `
CREATE TABLE IF NOT EXISTS outings_places (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  environment TEXT NOT NULL DEFAULT 'outdoor' CHECK (environment IN ('indoor', 'outdoor', 'mixed')),
  rain_friendly INTEGER NOT NULL DEFAULT 0 CHECK (rain_friendly IN (0, 1)),
  cost_type TEXT NOT NULL DEFAULT 'free' CHECK (cost_type IN ('free', 'paid')),
  rating INTEGER NOT NULL DEFAULT 4 CHECK (rating BETWEEN 1 AND 5),
  visit_count INTEGER NOT NULL DEFAULT 1 CHECK (visit_count >= 0),
  last_visited TEXT NOT NULL DEFAULT '',
  dining_note TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT 'Jonathan' CHECK (created_by IN ('Jonathan', 'ShinyRyo', 'Jerry')),
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL DEFAULT 'Jonathan' CHECK (updated_by IN ('Jonathan', 'ShinyRyo', 'Jerry'))
);
CREATE INDEX IF NOT EXISTS idx_outings_env_rating ON outings_places(environment, rain_friendly, rating DESC);
`,
});
