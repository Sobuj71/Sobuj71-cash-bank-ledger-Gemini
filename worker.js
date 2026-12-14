// Cloudflare Worker: লগইন, ইউজার, আর সবার জন্য একটাই শেয়ার করা লেজার (D1)।
// সব লেখা /api/ops দিয়ে যায়; সার্ভার নিজে অনুমতি আর হিসাব যাচাই করে।
import './ledger-core.js';

const C = globalThis.LedgerCore;

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Max-Age': '86400'
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...corsHeaders }
  });
}
function fail(error, status = 400) { return json({ success: false, error }, status); }

const SESSION_DAYS = 30;
const MAX_FAILS = 5;
const LOCK_MINUTES = 15;
const PBKDF2_ITER = 100000;
const USER_RE = /^[a-z0-9._-]{3,30}$/;
const PIN_RE = /^\d{6,12}$/;
const MAX_OPS = 200;

// ---------- টেবিল (প্রথমবার নিজে থেকেই তৈরি হয়; schema.sql-এও একই জিনিস আছে) ----------
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
     id TEXT PRIMARY KEY, name TEXT NOT NULL, username TEXT NOT NULL UNIQUE,
     pin_hash TEXT NOT NULL, pin_salt TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'STAFF',
     perms_json TEXT NOT NULL DEFAULT '{}', approved INTEGER NOT NULL DEFAULT 0,
     active INTEGER NOT NULL DEFAULT 1, failed INTEGER NOT NULL DEFAULT 0,
     locked_until INTEGER NOT NULL DEFAULT 0, created_at TEXT DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS sessions (
     token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)`,
  `CREATE TABLE IF NOT EXISTS ledger_meta (
     id TEXT PRIMARY KEY, json TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0, last_op TEXT NOT NULL DEFAULT '')`,
  `CREATE TABLE IF NOT EXISTS ledger_tx (
     id TEXT PRIMARY KEY, biz TEXT NOT NULL, type TEXT NOT NULL, party_id TEXT, bank_id TEXT,
     amount_p INTEGER NOT NULL, date TEXT NOT NULL, trashed INTEGER NOT NULL DEFAULT 0,
     deleted_by TEXT NOT NULL DEFAULT '', deleted_at TEXT NOT NULL DEFAULT '',
     json TEXT NOT NULL, ver INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_tx_ver ON ledger_tx(ver)`,
  `CREATE INDEX IF NOT EXISTS idx_tx_biz ON ledger_tx(biz, trashed)`
];

let schemaReady = false;
async function ensureSchema(env) {
  if (schemaReady) return;
  await env.DB.batch(SCHEMA.map(s => env.DB.prepare(s)));
  await env.DB.prepare(`INSERT OR IGNORE INTO ledger_meta (id, json, version, last_op) VALUES ('ws', ?, 0, '')`)
    .bind(JSON.stringify(C.emptyMeta())).run();
  schemaReady = true;
}

// ---------- ক্রিপ্টো ----------
const enc = new TextEncoder();
function hex(buf) { return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join(''); }
function randomHex(n) { const a = new Uint8Array(n); crypto.getRandomValues(a); return hex(a); }
async function sha256(s) { return hex(await crypto.subtle.digest('SHA-256', enc.encode(s))); }
async function hashPin(pin, saltHex) {
  const key = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits']);
  const salt = new Uint8Array(saltHex.match(/../g).map(h => parseInt(h, 16)));
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITER }, key, 256);
  return hex(bits);
}
function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

function publicUser(u) {
  return {
    id: u.id, name: u.name, username: u.username, role: u.role,
    perms: u.role === 'ADMIN' ? { addTx: true, addPos: true, bankTransfer: true, deleteEdit: true } : C.cleanPerms(JSON.parse(u.perms_json || '{}')),
    approved: !!u.approved, active: !!u.active
  };
}

async function newSession(env, userId) {
  const token = randomHex(32);
  const expires = Date.now() + SESSION_DAYS * 86400000;
  await env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .bind(await sha256(token), userId, expires).run();
  return token;
}

async function authUser(request, env) {
  const h = request.headers.get('Authorization') || '';
  const m = h.match(/^Bearer ([a-f0-9]{64})$/);
  if (!m) return null;
  const tokenHash = await sha256(m[1]);
  const row = await env.DB.prepare(
    `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1 AND u.approved = 1`
  ).bind(tokenHash, Date.now()).first();
  return row ? { row, user: publicUser(row), tokenHash } : null;
}

async function readBody(request) {
  try { return await request.json(); } catch { return null; }
}

function cleanUsername(v) { return String(v || '').trim().toLowerCase(); }

// ---------- লেজার পড়া ----------
function txFromRow(r) {
  const t = JSON.parse(r.json);
  t.trashed = !!r.trashed;
  t.deletedBy = r.deleted_by || '';
  t.deletedAt = r.deleted_at || '';
  return t;
}

async function readMeta(env) {
  const row = await env.DB.prepare(`SELECT json, version FROM ledger_meta WHERE id = 'ws'`).first();
  return { meta: JSON.parse(row.json), version: row.version };
}

// সক্রিয় লেনদেনের যোগফল (পার্টি/ব্যাংক অনুযায়ী) — ক্লোজিংয়ের হিসাবের জন্য
async function aggregateTx(env, bizId) {
  const { results } = await env.DB.prepare(
    `SELECT type, party_id, bank_id, SUM(amount_p) AS p FROM ledger_tx
     WHERE biz = ? AND trashed = 0 GROUP BY type, party_id, bank_id`
  ).bind(bizId).all();
  return results.map(r => ({ biz: bizId, type: r.type, partyId: r.party_id, bankId: r.bank_id, amount: C.fromP(r.p), trashed: false }));
}

// ---------- একটা কাজ (op) প্রস্তুত করা ----------
// Returns { error } or { stmts: [fn(guard) => statement] } after changing meta in place.
async function prepareOp(env, meta, op, user) {
  if (!op || typeof op !== 'object') return { error: 'কাজটা বোঝা যায়নি' };
  if (!C.allowed(user, op)) return { error: 'এই কাজের অনুমতি আপনার নেই' };
  const now = new Date().toISOString();

  if (op.type === 'addTx') {
    const biz = meta.businesses[op.biz];
    if (!biz) return { error: 'ব্যবসা পাওয়া যায়নি' };
    if (!op.tx || !C.isId(op.tx.id)) return { error: 'লেনদেনের আইডি সঠিক নয়' };
    const exists = await env.DB.prepare('SELECT 1 FROM ledger_tx WHERE id = ?').bind(op.tx.id).first();
    if (exists) return { stmts: [], noop: true };
    const v = C.validateTxInput(biz, op.tx);
    if (!v.ok) return { error: v.error };
    const tx = v.tx;
    if (tx.type === 'GIVEN' || tx.type === 'RECEIVED') {
      let p = C.findPartyByName(biz, tx.party);
      if (!p) { p = { id: 'p_' + tx.id, name: tx.party, phone: '', route: '', openingDue: 0 }; biz.parties.push(p); }
      tx.partyId = p.id; tx.party = p.name;
    }
    Object.assign(tx, { biz: op.biz, by: user.name, at: now });
    return {
      stmts: [guard => env.DB.prepare(
        `INSERT INTO ledger_tx (id, biz, type, party_id, bank_id, amount_p, date, trashed, json, ver)
         SELECT ?, ?, ?, ?, ?, ?, ?, 0, ?, (SELECT version FROM ledger_meta WHERE id = 'ws')
         WHERE (SELECT last_op FROM ledger_meta WHERE id = 'ws') = ?`
      ).bind(tx.id, op.biz, tx.type, tx.partyId || null, tx.bankId || null, C.toP(tx.amount), tx.date, JSON.stringify(tx), guard)]
    };
  }

  if (op.type === 'trashTx' || op.type === 'restoreTx') {
    if (!C.isId(op.id)) return { error: 'লেনদেন পাওয়া যায়নি' };
    const row = await env.DB.prepare('SELECT trashed FROM ledger_tx WHERE id = ? AND biz = ?').bind(op.id, String(op.biz)).first();
    if (!row) return { error: 'লেনদেন পাওয়া যায়নি' };
    const trash = op.type === 'trashTx' ? 1 : 0;
    if (row.trashed === trash) return { stmts: [], noop: true };
    return {
      stmts: [guard => env.DB.prepare(
        `UPDATE ledger_tx SET trashed = ?, deleted_by = ?, deleted_at = ?, ver = (SELECT version FROM ledger_meta WHERE id = 'ws')
         WHERE id = ? AND (SELECT last_op FROM ledger_meta WHERE id = 'ws') = ?`
      ).bind(trash, trash ? user.name : '', trash ? now : '', op.id, guard)]
    };
  }

  if (op.type === 'addClosing') {
    const biz = meta.businesses[op.biz];
    if (!biz) return { error: 'ব্যবসা পাওয়া যায়নি' };
    const txs = await aggregateTx(env, op.biz);
    const err = C.applyLocal({ meta, transactions: txs }, op, user);
    return err ? { error: err } : { stmts: [] };
  }

  // বাকি সব কাজ শুধু meta বদলায়
  if (op.type === 'addParty' && op.party && !C.isId(op.party.id)) return { error: 'পার্টির আইডি সঠিক নয়' };
  if (op.type === 'addBank' && op.bank && !C.isId(op.bank.id)) return { error: 'ব্যাংকের আইডি সঠিক নয়' };
  const err = C.applyLocal({ meta, transactions: [] }, op, user);
  return err ? { error: err } : { stmts: [] };
}

async function runOp(env, op, user) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const { meta, version } = await readMeta(env);
    const prep = await prepareOp(env, meta, op, user);
    if (prep.error) return { ok: false, error: prep.error };
    if (prep.noop) return { ok: true };
    const guard = C.newId('op');
    const batch = [
      env.DB.prepare(`UPDATE ledger_meta SET json = ?, version = version + 1, last_op = ? WHERE id = 'ws' AND version = ?`)
        .bind(JSON.stringify(meta), guard, version),
      ...prep.stmts.map(f => f(guard))
    ];
    try {
      const res = await env.DB.batch(batch);
      if (res[0].meta.changes === 1) return { ok: true };
    } catch (e) {
      // একই আইডি একসাথে দুইবার এলে PRIMARY KEY আটকায়; আবার চেষ্টা করলে noop হবে
      if (attempt === 5) return { ok: false, error: 'সেভ হয়নি, আবার চেষ্টা করুন' };
    }
  }
  return { ok: false, error: 'অনেকে একসাথে লিখছে, আবার চেষ্টা করুন' };
}

// ---------- পুরোনো ডেটা / ব্যাকআপ তোলা (শুধু অ্যাডমিন, লেজার খালি থাকলে) ----------
async function importData(env, raw, user) {
  const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM ledger_tx').first();
  if (count.n > 0) return fail('সার্ভারের লেজারে আগেই লেনদেন আছে, তাই পুরোনো ডেটা বসানো হয়নি', 409);
  let data;
  try { data = C.importAny(raw); } catch (e) { return fail(e.message); }
  if (data.transactions.length > 20000) return fail('একবারে ২০,০০০-এর বেশি লেনদেন তোলা যায় না');
  const { version } = await readMeta(env);
  const guard = C.newId('imp');
  const stmts = [env.DB.prepare(`UPDATE ledger_meta SET json = ?, version = version + 1, last_op = ? WHERE id = 'ws' AND version = ?`)
    .bind(JSON.stringify(data.meta), guard, version)];
  const COLS = 11; // প্রতি সারিতে প্যারামিটার; D1-এ এক স্টেটমেন্টে সর্বোচ্চ ১০০ (একটা যায় guard-এ)
  const PER = Math.floor(99 / COLS);
  for (let i = 0; i < data.transactions.length; i += PER) {
    const chunk = data.transactions.slice(i, i + PER);
    const values = [];
    const params = [];
    for (const t of chunk) {
      values.push('(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
      const body = Object.assign({}, t);
      delete body.trashed; delete body.deletedBy; delete body.deletedAt;
      params.push(t.id, t.biz, t.type, t.partyId || null, t.bankId || null, C.toP(t.amount), t.date,
        t.trashed ? 1 : 0, t.deletedBy || '', t.deletedAt || '', JSON.stringify(body));
    }
    // guard মিললে তবেই বসে: প্রথম স্টেটমেন্ট (meta) না বদলালে কোনো লেনদেনও বসবে না
    stmts.push(env.DB.prepare(
      `INSERT INTO ledger_tx (id, biz, type, party_id, bank_id, amount_p, date, trashed, deleted_by, deleted_at, json, ver)
       SELECT column1, column2, column3, column4, column5, column6, column7, column8, column9, column10, column11,
              (SELECT version FROM ledger_meta WHERE id = 'ws')
       FROM (VALUES ${values.join(', ')})
       WHERE (SELECT last_op FROM ledger_meta WHERE id = 'ws') = ?`
    ).bind(...params, guard));
  }
  const res = await env.DB.batch(stmts);
  if (res[0].meta.changes !== 1) return fail('একই সময়ে অন্য কেউ লিখছিল, আবার চেষ্টা করুন', 409);
  return json({ success: true, transactions: data.transactions.length, by: user.name });
}

// ---------- রাউট ----------
async function handleApi(request, env, url) {
  await ensureSchema(env);
  const path = url.pathname;
  const method = request.method;

  if (path === '/api/status' && method === 'GET') {
    const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'ADMIN' AND active = 1 AND approved = 1`).first();
    return json({ success: true, setupNeeded: n.n === 0 });
  }

  // প্রথম অ্যাডমিন — শুধু তখনই চলে যখন কোনো অ্যাডমিন নেই
  if (path === '/api/setup' && method === 'POST') {
    const b = await readBody(request) || {};
    const name = C.str(b.name, 80), username = cleanUsername(b.username), pin = String(b.pin || '');
    if (!name || !USER_RE.test(username)) return fail('নাম আর ইউজার আইডি (৩-৩০ অক্ষর, a-z, 0-9) দিন');
    if (!PIN_RE.test(pin)) return fail('পিন ৬ থেকে ১২ সংখ্যার হতে হবে');
    const salt = randomHex(16);
    const id = C.newId('u');
    const res = await env.DB.prepare(
      `INSERT INTO users (id, name, username, pin_hash, pin_salt, role, perms_json, approved, active)
       SELECT ?, ?, ?, ?, ?, 'ADMIN', '{}', 1, 1
       WHERE NOT EXISTS (SELECT 1 FROM users WHERE role = 'ADMIN' AND active = 1 AND approved = 1)`
    ).bind(id, name, username, await hashPin(pin, salt), salt).run().catch(() => null);
    if (!res || res.meta.changes !== 1) return fail('অ্যাডমিন আগেই তৈরি আছে, অথবা ইউজার আইডিটা নেওয়া', 409);
    const token = await newSession(env, id);
    const row = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
    return json({ success: true, token, user: publicUser(row) });
  }

  if (path === '/api/login' && method === 'POST') {
    const b = await readBody(request) || {};
    const username = cleanUsername(b.username), pin = String(b.pin || '');
    const row = await env.DB.prepare('SELECT * FROM users WHERE username = ?').bind(username).first();
    const bad = () => fail('ইউজার আইডি বা পিন সঠিক নয়', 401);
    if (!row) { await hashPin(pin || '0', randomHex(16)); return bad(); }
    if (row.locked_until > Date.now()) {
      const min = Math.ceil((row.locked_until - Date.now()) / 60000);
      return fail(`বারবার ভুল পিনের জন্য ${min} মিনিট লক আছে`, 429);
    }
    const ok = safeEqual(await hashPin(pin, row.pin_salt), row.pin_hash);
    if (!ok) {
      const failed = row.failed + 1;
      const lock = failed >= MAX_FAILS ? Date.now() + LOCK_MINUTES * 60000 : 0;
      await env.DB.prepare('UPDATE users SET failed = ?, locked_until = ? WHERE id = ?')
        .bind(lock ? 0 : failed, lock, row.id).run();
      return bad();
    }
    if (!row.active) return fail('এই অ্যাকাউন্ট বন্ধ করা আছে', 403);
    if (!row.approved) return fail('অ্যাডমিন এখনো আপনার অ্যাকাউন্ট চালু করেননি', 403);
    await env.DB.prepare('UPDATE users SET failed = 0, locked_until = 0 WHERE id = ?').bind(row.id).run();
    await env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(Date.now()).run();
    return json({ success: true, token: await newSession(env, row.id), user: publicUser(row) });
  }

  // নতুন অ্যাকাউন্টের আবেদন — অ্যাডমিন চালু না করা পর্যন্ত লগইন হবে না, কোনো অনুমতিও থাকে না
  if (path === '/api/signup' && method === 'POST') {
    const b = await readBody(request) || {};
    const name = C.str(b.name, 80), username = cleanUsername(b.username), pin = String(b.pin || '');
    if (!name || !USER_RE.test(username)) return fail('নাম আর ইউজার আইডি (৩-৩০ অক্ষর, a-z, 0-9) দিন');
    if (!PIN_RE.test(pin)) return fail('পিন ৬ থেকে ১২ সংখ্যার হতে হবে');
    const pending = await env.DB.prepare('SELECT COUNT(*) AS n FROM users WHERE approved = 0').first();
    if (pending.n >= 20) return fail('অনেক আবেদন জমে আছে, অ্যাডমিনকে বলুন', 429);
    const salt = randomHex(16);
    const res = await env.DB.prepare(
      `INSERT OR IGNORE INTO users (id, name, username, pin_hash, pin_salt, role, perms_json, approved, active)
       VALUES (?, ?, ?, ?, ?, 'STAFF', '{}', 0, 1)`
    ).bind(C.newId('u'), name, username, await hashPin(pin, salt), salt).run();
    if (res.meta.changes !== 1) return fail('এই ইউজার আইডি আগেই নেওয়া', 409);
    return json({ success: true });
  }

  const auth = await authUser(request, env);
  if (!auth) return fail('আবার লগইন করুন', 401);
  const me = auth.user;

  if (path === '/api/logout' && method === 'POST') {
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(auth.tokenHash).run();
    return json({ success: true });
  }
  if (path === '/api/me' && method === 'GET') return json({ success: true, user: me });

  if (path === '/api/me/pin' && method === 'POST') {
    const b = await readBody(request) || {};
    if (!safeEqual(await hashPin(String(b.oldPin || ''), auth.row.pin_salt), auth.row.pin_hash)) return fail('পুরোনো পিন সঠিক নয়', 401);
    if (!PIN_RE.test(String(b.newPin || ''))) return fail('নতুন পিন ৬ থেকে ১২ সংখ্যার হতে হবে');
    const salt = randomHex(16);
    await env.DB.batch([
      env.DB.prepare('UPDATE users SET pin_hash = ?, pin_salt = ? WHERE id = ?').bind(await hashPin(String(b.newPin), salt), salt, me.id),
      env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').bind(me.id, auth.tokenHash)
    ]);
    return json({ success: true });
  }

  if (path === '/api/sync' && method === 'GET') {
    const since = Math.max(0, Math.floor(Number(url.searchParams.get('since')) || 0));
    const { meta, version } = await readMeta(env);
    const { results } = await env.DB.prepare('SELECT * FROM ledger_tx WHERE ver > ? ORDER BY ver').bind(since).all();
    return json({ success: true, version, meta, full: since === 0, tx: results.map(txFromRow), user: me });
  }

  if (path === '/api/ops' && method === 'POST') {
    const b = await readBody(request) || {};
    const ops = Array.isArray(b.ops) ? b.ops.slice(0, MAX_OPS) : [];
    const results = [];
    for (const op of ops) results.push(Object.assign({ opId: op && op.opId }, await runOp(env, op, me)));
    return json({ success: true, results });
  }

  if (path === '/api/import' && method === 'POST') {
    if (me.role !== 'ADMIN') return fail('শুধু অ্যাডমিন ডেটা তুলতে পারেন', 403);
    const b = await readBody(request);
    return importData(env, b && b.data, me);
  }

  // ---------- ইউজার ব্যবস্থাপনা (শুধু অ্যাডমিন) ----------
  if (path.startsWith('/api/users')) {
    if (me.role !== 'ADMIN') return fail('শুধু অ্যাডমিন এটা পারেন', 403);
    if (path === '/api/users' && method === 'GET') {
      const { results } = await env.DB.prepare('SELECT * FROM users ORDER BY created_at').all();
      return json({ success: true, users: results.map(publicUser) });
    }
    if (path === '/api/users' && method === 'POST') {
      const b = await readBody(request) || {};
      const name = C.str(b.name, 80), username = cleanUsername(b.username), pin = String(b.pin || '');
      if (!name || !USER_RE.test(username)) return fail('নাম আর ইউজার আইডি (৩-৩০ অক্ষর, a-z, 0-9) দিন');
      if (!PIN_RE.test(pin)) return fail('পিন ৬ থেকে ১২ সংখ্যার হতে হবে');
      const salt = randomHex(16);
      const res = await env.DB.prepare(
        `INSERT OR IGNORE INTO users (id, name, username, pin_hash, pin_salt, role, perms_json, approved, active)
         VALUES (?, ?, ?, ?, ?, 'STAFF', ?, 1, 1)`
      ).bind(C.newId('u'), name, username, await hashPin(pin, salt), salt, JSON.stringify(C.cleanPerms(b.perms))).run();
      if (res.meta.changes !== 1) return fail('এই ইউজার আইডি আগেই নেওয়া', 409);
      return json({ success: true });
    }
    const m = path.match(/^\/api\/users\/([A-Za-z0-9_-]{1,64})$/);
    if (m && method === 'POST') {
      const target = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(m[1]).first();
      if (!target) return fail('ইউজার পাওয়া যায়নি', 404);
      const b = await readBody(request) || {};
      const sets = [], params = [];
      let killSessions = false;
      const losesAdmin = target.role === 'ADMIN' && (b.role === 'STAFF' || b.active === false || b.approved === false);
      if (losesAdmin) {
        if (target.id === me.id) return fail('নিজের অ্যাডমিন বা অ্যাকাউন্ট নিজে বন্ধ করা যায় না');
        const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'ADMIN' AND active = 1 AND approved = 1`).first();
        if (n.n <= 1) return fail('শেষ অ্যাডমিনকে সরানো যায় না');
      }
      if (b.perms) { sets.push('perms_json = ?'); params.push(JSON.stringify(C.cleanPerms(b.perms))); }
      if (typeof b.approved === 'boolean') { sets.push('approved = ?'); params.push(b.approved ? 1 : 0); if (!b.approved) killSessions = true; }
      if (typeof b.active === 'boolean') { sets.push('active = ?'); params.push(b.active ? 1 : 0); if (!b.active) killSessions = true; }
      if (b.role === 'ADMIN' || b.role === 'STAFF') { sets.push('role = ?'); params.push(b.role); killSessions = killSessions || b.role !== target.role; }
      if (b.pin != null) {
        if (!PIN_RE.test(String(b.pin))) return fail('পিন ৬ থেকে ১২ সংখ্যার হতে হবে');
        const salt = randomHex(16);
        sets.push('pin_hash = ?', 'pin_salt = ?', 'failed = 0', 'locked_until = 0');
        params.push(await hashPin(String(b.pin), salt), salt);
        killSessions = true;
      }
      if (!sets.length) return fail('কিছু বদলানো হয়নি');
      const stmts = [env.DB.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).bind(...params, target.id)];
      if (killSessions && target.id !== me.id) stmts.push(env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(target.id));
      await env.DB.batch(stmts);
      return json({ success: true });
    }
  }

  return fail('পাওয়া যায়নি', 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      if (request.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
      try {
        return await handleApi(request, env, url);
      } catch (err) {
        console.error(err);
        return fail('সার্ভারে সমস্যা হয়েছে, আবার চেষ্টা করুন', 500);
      }
    }
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return fail('পাওয়া যায়নি', 404);
  }
};
