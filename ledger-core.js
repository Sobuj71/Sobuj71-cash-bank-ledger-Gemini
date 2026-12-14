// ledger-core.js — হিসাবের নিয়ম, ব্রাউজার আর Cloudflare Worker দুই জায়গাতেই একই ফাইল চলে।
// Shared ledger rules: validation of operations, money math in poisha, metrics and
// conversion of the old v10 phone data / backups into the v11 shape.
(function (root) {
  'use strict';

  const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const TX_TYPES = ['GIVEN', 'RECEIVED', 'POS', 'EMI'];
  const PERM_KEYS = ['addTx', 'addPos', 'bankTransfer', 'deleteEdit'];
  const MAX_AMOUNT = 100000000000; // ১০ হাজার কোটি টাকা

  // টাকা -> পয়সা (পূর্ণসংখ্যা), যাতে যোগ-বিয়োগে দশমিকের ভুল না হয়
  function toP(x) {
    const n = Number(x);
    return Number.isFinite(n) ? Math.round(n * 100) : 0;
  }
  function fromP(p) { return p / 100; }
  function money(x) { return fromP(toP(x)); }

  function str(v, max) { return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max); }
  function normName(v) { return str(v, 80).toLowerCase(); }
  function isId(v) { return typeof v === 'string' && ID_RE.test(v); }

  function isDate(v) {
    if (typeof v !== 'string' || !DATE_RE.test(v)) return false;
    const d = new Date(v + 'T00:00:00Z');
    return !isNaN(d) && d.toISOString().slice(0, 10) === v;
  }

  // ডিভাইসের নিজের (বাংলাদেশ) সময় ধরে আজকের তারিখ; toISOString() UTC দেয়, তাই রাত ১২টা-সকাল ৬টায় আগের দিন হয়ে যেত
  function todayLocal(d) {
    d = d || new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function newId(prefix) {
    let rnd = '';
    const c = (root.crypto && root.crypto.getRandomValues) ? root.crypto : null;
    if (c) {
      const a = new Uint8Array(6);
      c.getRandomValues(a);
      rnd = Array.from(a, b => b.toString(16).padStart(2, '0')).join('');
    } else {
      rnd = Math.random().toString(16).slice(2, 14);
    }
    return `${prefix}_${Date.now().toString(36)}${rnd}`;
  }

  function can(user, key) {
    if (!user) return false;
    if (user.role === 'ADMIN') return true;
    return !!(user.perms && user.perms[key]);
  }

  function cleanPerms(p) {
    const out = {};
    for (const k of PERM_KEYS) out[k] = !!(p && p[k]);
    return out;
  }

  function emptyBiz(name) {
    return { name: str(name, 80) || 'ব্যবসা', openingCash: 0, actualCash: 0, parties: [], banks: [], closings: [] };
  }

  function emptyMeta() {
    return {
      bizOrder: ['biz_1', 'biz_2'],
      businesses: {
        biz_1: emptyBiz('মোহাম্মদিয়া ডিজিটাল'),
        biz_2: emptyBiz('মোহাম্মদিয়া টেলিকম')
      }
    };
  }

  function findPartyByName(biz, name) {
    const n = normName(name);
    return biz.parties.find(p => normName(p.name) === n) || null;
  }

  // ---------- লেনদেন যাচাই (server আর app দুটোই ব্যবহার করে) ----------
  // Returns { ok:true, tx } or { ok:false, error }. Does not touch the meta.
  function validateTxInput(biz, input) {
    if (!input || typeof input !== 'object') return { ok: false, error: 'লেনদেনের তথ্য নেই' };
    if (!isId(input.id)) return { ok: false, error: 'লেনদেনের আইডি সঠিক নয়' };
    const type = input.type;
    if (!TX_TYPES.includes(type)) return { ok: false, error: 'লেনদেনের ধরন সঠিক নয়' };
    const date = input.date || todayLocal();
    if (!isDate(date)) return { ok: false, error: 'তারিখ সঠিক নয়' };
    const note = str(input.note, 200);
    const tx = { id: input.id, type, date, note };

    if (type === 'GIVEN' || type === 'RECEIVED') {
      const amount = money(input.amount);
      if (!(amount > 0) || amount > MAX_AMOUNT) return { ok: false, error: 'টাকার পরিমাণ সঠিক নয়' };
      const name = str(input.partyName, 80);
      if (!name) return { ok: false, error: 'পার্টির নাম দিন' };
      tx.amount = amount;
      tx.party = name;
    } else if (type === 'POS') {
      const gross = money(input.gross);
      const feePct = Number(input.feePct || 0);
      if (!(gross > 0) || gross > MAX_AMOUNT) return { ok: false, error: 'POS টাকার পরিমাণ সঠিক নয়' };
      if (!Number.isFinite(feePct) || feePct < 0 || feePct >= 100) return { ok: false, error: 'চার্জ % ০ থেকে ১০০-এর মধ্যে দিন' };
      if (!biz.banks.some(b => b.id === input.bankId)) return { ok: false, error: 'ব্যাংক পাওয়া যায়নি' };
      tx.gross = gross;
      tx.feePct = Math.round(feePct * 100) / 100;
      tx.amount = fromP(Math.round(toP(gross) * (100 - tx.feePct) / 100));
      tx.bankId = input.bankId;
      if (!(tx.amount > 0)) return { ok: false, error: 'চার্জ বাদে টাকা শূন্য হয়ে যায়' };
    } else { // EMI
      const total = money(input.total);
      const months = Math.floor(Number(input.months));
      if (!(total > 0) || total > MAX_AMOUNT) return { ok: false, error: 'মোট দাম সঠিক নয়' };
      if (!(months >= 1 && months <= 120)) return { ok: false, error: 'কিস্তির মাস ১ থেকে ১২০ দিন' };
      if (!biz.banks.some(b => b.id === input.bankId)) return { ok: false, error: 'ব্যাংক পাওয়া যায়নি' };
      tx.total = total;
      tx.months = months;
      tx.amount = fromP(Math.round(toP(total) / months));
      tx.bankId = input.bankId;
    }
    return { ok: true, tx };
  }

  // কোন কাজে কোন অনুমতি লাগে
  function opPermission(op) {
    switch (op && op.type) {
      case 'addTx': return (op.tx && (op.tx.type === 'POS' || op.tx.type === 'EMI')) ? 'addPos' : 'addTx';
      case 'trashTx': case 'restoreTx': case 'editParty': return 'deleteEdit';
      case 'addParty': case 'setActualCash': case 'addClosing': return 'addTx';
      case 'addBank': case 'editBank': case 'setOpeningCash': case 'addBusiness': case 'renameBusiness': return 'ADMIN';
      default: return null;
    }
  }

  function allowed(user, op) {
    const need = opPermission(op);
    if (!need) return false;
    if (need === 'ADMIN') return !!user && user.role === 'ADMIN';
    return can(user, need);
  }

  // ---------- হিসাব ----------
  // txs: সব লেনদেন (trashed সহ); শুধু trashed=false গুলো হিসাবে ধরা হয়
  function metrics(meta, txs, bizId) {
    const biz = meta.businesses[bizId];
    if (!biz) return null;
    const live = txs.filter(t => t.biz === bizId && !t.trashed);
    const dueP = {};
    for (const p of biz.parties) dueP[p.id] = toP(p.openingDue);
    const bankP = {};
    const posP = {};
    for (const b of biz.banks) { bankP[b.id] = toP(b.openingBalance); posP[b.id] = toP(b.legacyPos); }
    for (const t of live) {
      if (t.type === 'GIVEN' && t.partyId in dueP) dueP[t.partyId] += toP(t.amount);
      else if (t.type === 'RECEIVED' && t.partyId in dueP) dueP[t.partyId] -= toP(t.amount);
      else if ((t.type === 'POS' || t.type === 'EMI') && t.bankId in bankP) {
        bankP[t.bankId] += toP(t.amount);
        posP[t.bankId] += toP(t.amount);
      }
    }
    let totalDueP = 0;
    for (const k in dueP) totalDueP += dueP[k];
    let totalBankP = 0, openingBankP = 0;
    for (const b of biz.banks) { totalBankP += bankP[b.id]; openingBankP += toP(b.openingBalance) - toP(b.legacyPos); }
    const expectedP = toP(biz.openingCash) - totalDueP;
    const diffP = toP(biz.actualCash) - expectedP;
    const due = {}, bank = {}, pos = {};
    for (const k in dueP) due[k] = fromP(dueP[k]);
    for (const k in bankP) { bank[k] = fromP(bankP[k]); pos[k] = fromP(posP[k]); }
    return {
      partyDue: due, bankBalance: bank, bankPos: pos,
      totalDue: fromP(totalDueP), totalBank: fromP(totalBankP),
      openingCapital: fromP(toP(biz.openingCash) + openingBankP),
      expectedCash: fromP(expectedP), diff: fromP(diffP)
    };
  }

  // ---------- পুরোনো ডেটা / ব্যাকআপ রূপান্তর ----------
  function cleanParty(p, i) {
    return {
      id: isId(p && p.id) ? p.id : 'pm_' + i,
      name: str(p && p.name, 80) || ('পার্টি ' + (i + 1)),
      phone: str(p && p.phone, 30), route: str(p && p.route, 80),
      openingDue: money(p && p.openingDue)
    };
  }
  function cleanBank(b, i) {
    return {
      id: isId(b && b.id) ? b.id : 'bm_' + i,
      name: str(b && b.name, 80) || ('ব্যাংক ' + (i + 1)),
      acc: str(b && b.acc, 40),
      openingBalance: money(b && b.openingBalance),
      legacyPos: money(b && b.legacyPos)
    };
  }
  function cleanClosing(c, i) {
    const expected = money(c && c.expected), actual = money(c && c.actual);
    return {
      id: isId(c && c.id) ? c.id : 'cm_' + i,
      date: isDate(c && c.date) ? c.date : '1970-01-01',
      expected, actual, diff: fromP(toP(actual) - toP(expected)),
      note: str(c && c.note, 200), by: str(c && c.by, 80), at: str(c && c.at, 40)
    };
  }

  // v11 backup ({format, meta, transactions}) অথবা পুরোনো v10 ফোন-ডেটা ({users, businesses:{...given/received}})
  // Returns { meta, transactions } in v11 shape, or throws.
  function importAny(raw) {
    if (!raw || typeof raw !== 'object') throw new Error('ফাইলটা চেনা যায়নি');
    if (raw.format === 'mohammadia-ledger-v11' && raw.meta && Array.isArray(raw.transactions)) return importV11(raw);
    if (raw.businesses && typeof raw.businesses === 'object') return importV10(raw);
    throw new Error('এটা এই লেজারের ব্যাকআপ নয়');
  }

  function importV11(raw) {
    const meta = { bizOrder: [], businesses: {} };
    const order = Array.isArray(raw.meta.bizOrder) ? raw.meta.bizOrder : Object.keys(raw.meta.businesses || {});
    for (const id of order) {
      const b = raw.meta.businesses && raw.meta.businesses[id];
      if (!isId(id) || !b || meta.businesses[id]) continue;
      meta.bizOrder.push(id);
      meta.businesses[id] = {
        name: str(b.name, 80) || 'ব্যবসা',
        openingCash: money(b.openingCash), actualCash: money(b.actualCash),
        parties: (b.parties || []).map(cleanParty),
        banks: (b.banks || []).map(cleanBank),
        closings: (b.closings || []).map(cleanClosing)
      };
    }
    if (!meta.bizOrder.length) throw new Error('ব্যাকআপে কোনো ব্যবসা নেই');
    const seen = new Set();
    const transactions = [];
    for (const t of raw.transactions) {
      const biz = meta.businesses[t && t.biz];
      if (!biz || !isId(t.id) || seen.has(t.id)) continue;
      const input = { id: t.id, type: t.type, date: t.date, note: t.note, amount: t.amount, partyName: t.party, gross: t.gross, feePct: t.feePct, total: t.total, months: t.months, bankId: t.bankId };
      const party = t.partyId && biz.parties.find(p => p.id === t.partyId);
      if (party) input.partyName = party.name;
      const v = validateTxInput(biz, input);
      if (!v.ok) continue;
      const tx = v.tx;
      if (tx.type === 'GIVEN' || tx.type === 'RECEIVED') {
        let p = party || findPartyByName(biz, tx.party);
        if (!p) { p = cleanParty({ id: 'p_' + tx.id, name: tx.party }, 0); biz.parties.push(p); }
        tx.partyId = p.id;
      }
      tx.biz = t.biz; tx.by = str(t.by, 80); tx.at = str(t.at, 40);
      tx.trashed = !!t.trashed; tx.deletedBy = str(t.deletedBy, 80); tx.deletedAt = str(t.deletedAt, 40);
      seen.add(tx.id);
      transactions.push(tx);
    }
    return { meta, transactions };
  }

  // পুরোনো অ্যাপ পার্টির given/received আলাদা গুনত, আর ডিলিট করলে সেটা কমাত না।
  // এখানে পাওনা = শুরুর পাওনা + লেনদেন থেকে হিসাব; ডিলিট (ট্র্যাশ) করা লেনদেন বাদ যায়।
  function importV10(raw) {
    const meta = { bizOrder: [], businesses: {} };
    const transactions = [];
    const seen = new Set();
    let n = 0;
    for (const bizId of Object.keys(raw.businesses)) {
      const ob = raw.businesses[bizId];
      if (!isId(bizId) || !ob || typeof ob !== 'object') continue;
      const biz = emptyBiz(ob.name);
      biz.openingCash = money(ob.openingCash);
      biz.actualCash = money(ob.actualCash);
      const oldParties = Array.isArray(ob.parties) ? ob.parties : [];
      const netByName = {};
      const addTx = (t, trashed) => {
        if (!t || typeof t !== 'object') return;
        const type = t.type === 'RECEIVED' ? 'RECEIVED' : 'GIVEN';
        const id = isId(t.id) && !seen.has(t.id) ? t.id : 'tm_' + (n++);
        const date = isDate(t.date) ? t.date : todayLocal();
        const amount = money(t.amount);
        const name = str(t.party, 80);
        if (!(amount > 0) || !name) return;
        const key = normName(name);
        netByName[key] = (netByName[key] || 0) + (type === 'GIVEN' ? toP(amount) : -toP(amount));
        seen.add(id);
        transactions.push({ id, biz: bizId, type, date, amount, party: name, note: str(t.note, 200), by: '', at: '', trashed, deletedBy: '', deletedAt: '' });
      };
      (Array.isArray(ob.transactions) ? ob.transactions : []).forEach(t => addTx(t, false));
      (Array.isArray(ob.trash) ? ob.trash : []).forEach(t => addTx(t, true));
      oldParties.forEach((p, i) => {
        const cp = cleanParty({ id: p && p.id, name: p && p.name, phone: p && p.phone, route: p && p.route }, i);
        if (biz.parties.some(x => x.id === cp.id)) cp.id = 'pm_' + bizId + '_' + i;
        const counter = toP(p && p.given) - toP(p && p.received);
        cp.openingDue = fromP(counter - (netByName[normName(cp.name)] || 0));
        biz.parties.push(cp);
      });
      biz.banks = (Array.isArray(ob.banks) ? ob.banks : []).map((b, i) => cleanBank({ id: b && b.id, name: b && b.name, acc: b && b.acc, openingBalance: b && b.balance, legacyPos: b && b.posHeld }, i));
      biz.closings = (Array.isArray(ob.closings) ? ob.closings : []).map(cleanClosing);
      meta.bizOrder.push(bizId);
      meta.businesses[bizId] = biz;
    }
    if (!meta.bizOrder.length) throw new Error('পুরোনো ডেটায় কোনো ব্যবসা নেই');
    for (const t of transactions) {
      const biz = meta.businesses[t.biz];
      let p = findPartyByName(biz, t.party);
      if (!p) { p = cleanParty({ id: 'p_' + t.id, name: t.party }, 0); biz.parties.push(p); }
      t.partyId = p.id;
    }
    return { meta, transactions };
  }

  // ---------- অ্যাপে অপেক্ষমাণ (অফলাইন) কাজ লোকালি বসানো ----------
  // সার্ভারের নিয়মের সাথে মিল রেখে, যাতে নেট না থাকলেও স্ক্রিনে ঠিক হিসাব দেখা যায়।
  function applyLocal(state, op, user) {
    const meta = state.meta;
    const biz = meta.businesses[op.biz];
    if (op.type === 'addBusiness') {
      if (!isId(op.id) || meta.businesses[op.id]) return 'ব্যবসা যোগ করা যায়নি';
      meta.businesses[op.id] = emptyBiz(op.name);
      meta.bizOrder.push(op.id);
      return null;
    }
    if (!biz) return 'ব্যবসা পাওয়া যায়নি';
    const now = new Date().toISOString();
    switch (op.type) {
      case 'addTx': {
        if (state.transactions.some(t => t.id === op.tx.id)) return null;
        const v = validateTxInput(biz, op.tx);
        if (!v.ok) return v.error;
        const tx = v.tx;
        if (tx.type === 'GIVEN' || tx.type === 'RECEIVED') {
          let p = findPartyByName(biz, tx.party);
          if (!p) { p = { id: 'p_' + tx.id, name: tx.party, phone: '', route: '', openingDue: 0 }; biz.parties.push(p); }
          tx.partyId = p.id; tx.party = p.name;
        }
        Object.assign(tx, { biz: op.biz, by: user ? user.name : '', at: now, trashed: false, deletedBy: '', deletedAt: '' });
        state.transactions.push(tx);
        return null;
      }
      case 'trashTx': case 'restoreTx': {
        const t = state.transactions.find(x => x.id === op.id && x.biz === op.biz);
        if (!t) return 'লেনদেন পাওয়া যায়নি';
        t.trashed = op.type === 'trashTx';
        t.deletedBy = t.trashed ? (user ? user.name : '') : '';
        t.deletedAt = t.trashed ? now : '';
        return null;
      }
      case 'addParty': {
        const name = str(op.party && op.party.name, 80);
        if (!name || !isId(op.party.id)) return 'পার্টির নাম দিন';
        if (findPartyByName(biz, name)) return 'এই নামে পার্টি আগেই আছে';
        biz.parties.push({ id: op.party.id, name, phone: str(op.party.phone, 30), route: str(op.party.route, 80), openingDue: 0 });
        return null;
      }
      case 'editParty': {
        const p = biz.parties.find(x => x.id === op.id);
        if (!p) return 'পার্টি পাওয়া যায়নি';
        const name = str(op.name, 80);
        if (!name) return 'পার্টির নাম দিন';
        const other = findPartyByName(biz, name);
        if (other && other.id !== p.id) return 'এই নামে আরেকটা পার্টি আছে';
        p.name = name; p.phone = str(op.phone, 30); p.route = str(op.route, 80);
        return null;
      }
      case 'addBank': {
        const name = str(op.bank && op.bank.name, 80);
        if (!name || !isId(op.bank.id) || biz.banks.some(b => b.id === op.bank.id)) return 'ব্যাংকের নাম দিন';
        biz.banks.push({ id: op.bank.id, name, acc: str(op.bank.acc, 40), openingBalance: money(op.bank.openingBalance), legacyPos: 0 });
        return null;
      }
      case 'editBank': {
        const b = biz.banks.find(x => x.id === op.id);
        if (!b) return 'ব্যাংক পাওয়া যায়নি';
        const name = str(op.name, 80);
        if (!name) return 'ব্যাংকের নাম দিন';
        b.name = name; b.acc = str(op.acc, 40); b.openingBalance = money(op.openingBalance);
        return null;
      }
      case 'setActualCash': biz.actualCash = money(op.amount); return null;
      case 'setOpeningCash': biz.openingCash = money(op.amount); return null;
      case 'renameBusiness': { const name = str(op.name, 80); if (!name) return 'নাম দিন'; biz.name = name; return null; }
      case 'addClosing': {
        if (!isId(op.closing && op.closing.id)) return 'ক্লোজিং সেভ হয়নি';
        if (biz.closings.some(c => c.id === op.closing.id)) return null;
        const m = metrics(meta, state.transactions, op.biz);
        const date = isDate(op.closing.date) ? op.closing.date : todayLocal();
        biz.closings.push({ id: op.closing.id, date, expected: m.expectedCash, actual: money(biz.actualCash), diff: m.diff, note: str(op.closing.note, 200), by: user ? user.name : '', at: now });
        return null;
      }
      default: return 'অজানা কাজ';
    }
  }

  const api = {
    ID_RE, TX_TYPES, PERM_KEYS, toP, fromP, money, str, normName, isId, isDate, todayLocal, newId,
    can, cleanPerms, emptyBiz, emptyMeta, findPartyByName, validateTxInput, opPermission, allowed,
    metrics, importAny, applyLocal, cleanParty, cleanBank, cleanClosing
  };
  root.LedgerCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
