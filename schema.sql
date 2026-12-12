-- Cloudflare D1 (SQLite) Schema: Cash, Multi-Bank & Multi-Business Ledger
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    full_name TEXT NOT NULL,
    username TEXT NOT NULL UNIQUE,
    pin_code TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'USER',
    is_approved INTEGER NOT NULL DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS businesses (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    opening_cash REAL NOT NULL DEFAULT 0,
    actual_cash REAL NOT NULL DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS dynamic_groups (
    id TEXT PRIMARY KEY,
    business_id TEXT NOT NULL,
    name TEXT NOT NULL,
    group_type TEXT NOT NULL CHECK (group_type IN ('PARTY_LIKE', 'BANK_LIKE')),
    color TEXT DEFAULT 'emerald',
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS entities (
    id TEXT PRIMARY KEY,
    business_id TEXT NOT NULL,
    group_id TEXT NOT NULL,
    name TEXT NOT NULL,
    sub1 TEXT DEFAULT '',
    sub2 TEXT DEFAULT '',
    pos_name TEXT DEFAULT '',
    opening_balance REAL NOT NULL DEFAULT 0,
    is_archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS transactions (
    id TEXT PRIMARY KEY,
    business_id TEXT NOT NULL,
    target_id TEXT NOT NULL,
    tx_type TEXT NOT NULL CHECK (tx_type IN ('GIVEN', 'RECEIVED')),
    source_id TEXT NOT NULL,
    amount REAL NOT NULL CHECK (amount > 0),
    tx_date TEXT NOT NULL,
    note TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS bank_transfers (
    id TEXT PRIMARY KEY,
    business_id TEXT NOT NULL,
    mode TEXT NOT NULL CHECK (mode IN ('DEPOSIT', 'WITHDRAW', 'TRANSFER')),
    bank_id TEXT NOT NULL,
    to_bank_id TEXT DEFAULT NULL,
    amount REAL NOT NULL CHECK (amount > 0),
    tx_date TEXT NOT NULL,
    note TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS pos_emi_entries (
    id TEXT PRIMARY KEY,
    business_id TEXT NOT NULL,
    bank_id TEXT NOT NULL,
    shop_name TEXT NOT NULL,
    entry_type TEXT NOT NULL CHECK (entry_type IN ('POS', 'EMI')),
    product_details TEXT NOT NULL,
    amount REAL NOT NULL CHECK (amount > 0),
    deposit_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'UNSETTLED' CHECK (status IN ('UNSETTLED', 'SETTLED')),
    settled_date TEXT DEFAULT NULL,
    settled_from_id TEXT DEFAULT NULL,
    settled_note TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS closing_logs (
    id TEXT PRIMARY KEY,
    business_id TEXT NOT NULL,
    closing_date TEXT NOT NULL,
    expected_cash REAL NOT NULL,
    actual_cash REAL NOT NULL,
    difference REAL NOT NULL,
    net_bank_balance REAL NOT NULL DEFAULT 0,
    total_receivable REAL NOT NULL DEFAULT 0,
    note TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS user_sync_snapshots (
    user_id TEXT PRIMARY KEY,
    workspace_json TEXT NOT NULL,
    updated_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

INSERT OR IGNORE INTO users (id, full_name, username, pin_code, role, is_approved)
VALUES ('user_admin_1', 'মোহাম্মদিয়া অ্যাডমিন', 'admin', '1234', 'ADMIN', 1);

INSERT OR IGNORE INTO businesses (id, user_id, name, opening_cash, actual_cash)
VALUES ('biz_1', 'user_admin_1', 'মোহাম্মদিয়া ডিজিটাল', 700000, 485000);