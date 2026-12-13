-- Cloudflare D1 Schema: Cash, Multi-Bank, POS/EMI, Staff Permissions & Sync
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    full_name TEXT NOT NULL,
    username TEXT NOT NULL UNIQUE,
    pin_code TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'STAFF',
    perms_json TEXT NOT NULL DEFAULT '{"addTx":true,"addPos":false,"bankTransfer":false,"deleteEdit":false}',
    is_approved INTEGER NOT NULL DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS businesses (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    opening_cash REAL NOT NULL DEFAULT 0,
    actual_cash REAL NOT NULL DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS user_sync_snapshots (
    user_id TEXT PRIMARY KEY,
    workspace_json TEXT NOT NULL,
    updated_at TEXT DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO users (id, full_name, username, pin_code, role, perms_json, is_approved)
VALUES ('u1', 'Sk Sobuj (Admin)', 'admin', '1234', 'ADMIN', '{"addTx":true,"addPos":true,"bankTransfer":true,"deleteEdit":true}', 1);
