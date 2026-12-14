-- মোহাম্মদিয়া লেজার v11 — D1 টেবিল
-- worker.js প্রথম রিকোয়েস্টেই এগুলো নিজে তৈরি করে, তাই এটা হাতে চালানো লাগে না।
-- কোনো ডিফল্ট ইউজার বা পিন নেই: সাইট প্রথমবার খুললে অ্যাডমিন অ্যাকাউন্ট তৈরি করতে বলবে।

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, username TEXT NOT NULL UNIQUE,
  pin_hash TEXT NOT NULL, pin_salt TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'STAFF',
  perms_json TEXT NOT NULL DEFAULT '{}', approved INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1, failed INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0, created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS ledger_meta (
  id TEXT PRIMARY KEY, json TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0, last_op TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS ledger_tx (
  id TEXT PRIMARY KEY, biz TEXT NOT NULL, type TEXT NOT NULL, party_id TEXT, bank_id TEXT,
  amount_p INTEGER NOT NULL, date TEXT NOT NULL, trashed INTEGER NOT NULL DEFAULT 0,
  deleted_by TEXT NOT NULL DEFAULT '', deleted_at TEXT NOT NULL DEFAULT '',
  json TEXT NOT NULL, ver INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tx_ver ON ledger_tx(ver);
CREATE INDEX IF NOT EXISTS idx_tx_biz ON ledger_tx(biz, trashed);
