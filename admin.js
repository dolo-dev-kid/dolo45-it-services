// Dolo45 IT Services — referral tracking, admin analytics, owner admin
// (Wesley PIN rule), bookings with deposit + date confirmation, settings.
// Mirrors the proven Legendary Legacy merch-store pattern
// (dolo45-merch merch-store/analytics.js), adapted to this app's plain-http
// server and its MongoDB database `dolo45_it_services`.
//
// Referral links look like: https://dolo45-it-services-f6lr.onrender.com/?ref=DOLO45
// The site captures ?ref=CODE (sanitized/uppercased, default DOLO45), keeps
// it in localStorage, and sends it with track events, signups and bookings:
//   POST /api/track   {type:'visit'|'click'|'signup'|'booking', ref, item, visitor}
// Admin (owner only):
//   POST /api/admin/login        {pin} -> HttpOnly ll_admin session cookie
//   POST /api/admin/logout
//   POST /api/admin/change-pin   {currentPin,newPin}
//   GET  /api/admin/analytics    -> totals + by-referral + by-service
//   GET  /api/admin/bookings     -> booking list
//   POST /api/admin/booking-update {id,status?,depositStatus?,amountPaid?}
//   GET/POST /api/admin/settings -> {depositPercent} (Wesley's rule: 40% of
//   the service price, non-refundable; code default 40, admin may override)
// PIN rule (Wesley's house pattern): the starter ADMIN_PIN lives ONLY in the
// Render environment. It works only until the owner exchanges it: after the
// first sign-in the owner must choose his own PIN, the replacement is stored
// scrypt-hashed in Mongo (appSettings), and the starter is dead from then on.
// Storage: Mongo collections trackEvents / appSettings / bookings in DB
// dolo45_it_services when MONGODB_URI is set; otherwise in-memory fallback
// (counts reset on restart — /health says which is live).
const crypto = require('crypto');

const DB_NAME = 'dolo45_it_services';
const DEFAULT_REF = 'DOLO45';
const TRACKED_LINK = 'https://dolo45-it-services-f6lr.onrender.com/?ref=' + DEFAULT_REF;

const memEvents = [];
const memSettings = {};
const memBookings = [];
let dbCols = null, mongoTried = false, lastTry = 0;

function cleanRef(v) {
  const r = String(v || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 40);
  return r || DEFAULT_REF;
}
function sha(s) { return crypto.createHash('sha256').update(String(s)).digest('hex'); }
function hashPin(pin) { const salt = crypto.randomBytes(16).toString('hex'); const h = crypto.scryptSync(String(pin), salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex'); return `scrypt$16384$${salt}$${h}`; }
function checkPinHash(pin, stored) { try { const [, n, salt, h] = String(stored).split('$'); const calc = crypto.scryptSync(String(pin), salt, 64, { N: +n, r: 8, p: 1 }); return crypto.timingSafeEqual(calc, Buffer.from(h, 'hex')); } catch { return false; } }
const clean = (v, max) => String(v == null ? '' : v).trim().slice(0, max);

async function cols() {
  if (dbCols) return dbCols;
  if (!process.env.MONGODB_URI) return null;
  // Retry until the first successful connect (at most once every 15s) — a
  // transient failure at cold start must not latch the app into in-memory
  // mode for the life of the process.
  if (mongoTried && Date.now() - lastTry < 15000) return null;
  mongoTried = true; lastTry = Date.now();
  try {
    const { MongoClient } = require('mongodb');
    const c = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 8000 });
    await c.connect();
    await c.db(DB_NAME).command({ ping: 1 });
    const db = c.db(DB_NAME);
    dbCols = {
      events: db.collection('trackEvents'),
      settings: db.collection('appSettings'),
      bookings: db.collection('bookings'),
      quotes: db.collection('quotes'),
      users: db.collection('users'),
    };
    await dbCols.events.createIndex({ ts: -1 }).catch(() => {});
    await dbCols.bookings.createIndex({ createdAt: -1 }).catch(() => {});
    console.log('[admin] Mongo connected (' + DB_NAME + ')');
    return dbCols;
  } catch (e) {
    console.log('[admin] Mongo connect FAILED, using in-memory storage until the next retry:', String(e.message || e).slice(0, 200));
    return null;
  }
}
async function mongoConnected() { return !!(await cols()); }
function storageMode() { return process.env.MONGODB_URI ? 'mongo' : 'memory'; }

// ---- Settings -------------------------------------------------------------
async function getSetting(key) {
  const c = await cols();
  if (c) { try { const s = await c.settings.findOne({ _id: key }); return s ? s.value : null; } catch { return null; } }
  return key in memSettings ? memSettings[key] : null;
}
async function setSetting(key, value) {
  const c = await cols();
  if (c) { try { await c.settings.updateOne({ _id: key }, { $set: { value } }, { upsert: true }); return; } catch { /* fall through */ } }
  memSettings[key] = value;
}
// Deposit rule (Wesley, 2026-12-25): the deposit is a PERCENT of the service
// price — 40% by default, non-refundable, balance due before completion.
// An admin-set percent in settings wins; DEPOSIT_PERCENT env is the seed;
// otherwise the code default of 40 applies — including while Mongo is down
// (settings fall back to memory, then to this default). Always a number.
const DEFAULT_DEPOSIT_PERCENT = 40;
async function depositPercent() {
  const v = await getSetting('depositPercent');
  if (typeof v === 'number' && isFinite(v) && v >= 0 && v <= 100) return v;
  const env = process.env.DEPOSIT_PERCENT;
  if (env != null && String(env).trim() !== '') {
    const n = Number(env);
    if (isFinite(n) && n >= 0 && n <= 100) return n;
  }
  return DEFAULT_DEPOSIT_PERCENT;
}
// Split a price into deposit + balance at the current percent. The balance
// is price-minus-deposit so the two always add back up to the price.
function splitDeposit(price, pct) {
  if (typeof price !== 'number' || !isFinite(price) || price < 0) return { deposit: null, balance: null };
  const deposit = Math.round(price * pct) / 100;
  return { deposit, balance: Math.round((price - deposit) * 100) / 100 };
}

// ---- Tracking ---------------------------------------------------------------
async function recordEvent(ev) {
  const e = {
    type: ['visit', 'click', 'signup', 'booking'].includes(ev.type) ? ev.type : 'visit',
    ref: cleanRef(ev.ref),
    item: clean(ev.item, 120),
    account: clean(ev.account, 120),
    visitor: ev.visitor ? sha(String(ev.visitor)).slice(0, 24) : '', // hashed, no raw ids stored
    ts: new Date(),
  };
  const c = await cols();
  if (c) { try { await c.events.insertOne(e); return e; } catch (err) { console.log('[admin] event insert failed, keeping in memory:', String(err.message || err).slice(0, 120)); } }
  memEvents.push(e);
  if (memEvents.length > 20000) memEvents.splice(0, memEvents.length - 20000);
  return e;
}
async function allEvents() {
  const c = await cols();
  if (c) { try { return await c.events.find({}).sort({ ts: 1 }).limit(100000).toArray(); } catch { /* fall through */ } }
  return memEvents.slice();
}

// ---- Admin PIN / session ----------------------------------------------------
async function pinState() {
  const changed = await getSetting('adminPinHash');
  return { envPin: process.env.ADMIN_PIN || null, changedHash: changed || null };
}
async function verifyAdminPin(pin) {
  const st = await pinState();
  if (st.changedHash) return checkPinHash(pin, st.changedHash);
  if (st.envPin) {
    const a = Buffer.from(sha(String(pin)));
    const b = Buffer.from(sha(st.envPin));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  return false;
}
async function mustChangePin() {
  const st = await pinState();
  return !!(st.envPin && !st.changedHash);
}
async function adminConfigured() {
  const st = await pinState();
  return !!(st.envPin || st.changedHash);
}
function sessionSecret() { return process.env.JWT_SECRET || process.env.ADMIN_PIN || 'dolo45-it-admin-dev-only'; }
function signAdminSession() {
  const body = Buffer.from(JSON.stringify({ role: 'admin', exp: Date.now() + 30 * 86400 * 1000 })).toString('base64url');
  const sig = crypto.createHmac('sha256', sessionSecret()).update(body).digest('base64url');
  return body + '.' + sig;
}
function adminSessionValid(req) {
  const m = String(req.headers.cookie || '').match(/(?:^|;\s*)ll_admin=([^;]+)/);
  if (!m) return false;
  try {
    const parts = decodeURIComponent(m[1]).split('.');
    if (parts.length !== 2) return false;
    const exp = crypto.createHmac('sha256', sessionSecret()).update(parts[0]).digest('base64url');
    if (!crypto.timingSafeEqual(Buffer.from(parts[1]), Buffer.from(exp))) return false;
    return JSON.parse(Buffer.from(parts[0], 'base64url').toString()).exp > Date.now();
  } catch { return false; }
}
function adminSessionCookie(req, clear) {
  const secure = String(req.headers['x-forwarded-proto'] || '').includes('https') || process.env.NODE_ENV === 'production';
  return `ll_admin=${clear ? '' : encodeURIComponent(signAdminSession())}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${clear ? 0 : 30 * 86400}${secure && !clear ? '; Secure' : ''}`;
}
const loginHits = new Map();
function loginRate(ip) { const now = Date.now(); const arr = (loginHits.get(ip) || []).filter(t => now - t < 900000); arr.push(now); loginHits.set(ip, arr); return arr.length <= 10; }

// ---- Bookings -----------------------------------------------------------------
async function createBooking(doc) {
  const c = await cols();
  if (c) { const r = await c.bookings.insertOne(doc); doc._id = r.insertedId; return doc; }
  doc._id = 'mem-' + crypto.randomUUID();
  memBookings.push(doc);
  return doc;
}
async function listBookings(limit) {
  const c = await cols();
  if (c) { try { return await c.bookings.find({}).sort({ createdAt: -1 }).limit(limit || 500).toArray(); } catch { /* fall through */ } }
  return memBookings.slice().sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, limit || 500);
}
async function userBookings(accountId) {
  const all = await listBookings(1000);
  return all.filter(b => String(b.accountId) === String(accountId)).slice(0, 100);
}
async function updateBooking(id, patch) {
  const c = await cols();
  if (c) {
    const { ObjectId } = require('mongodb');
    let oid; try { oid = new ObjectId(String(id)); } catch { return false; }
    const r = await c.bookings.updateOne({ _id: oid }, { $set: { ...patch, updatedAt: new Date() } });
    return r.matchedCount > 0;
  }
  const b = memBookings.find(x => String(x._id) === String(id));
  if (!b) return false;
  Object.assign(b, patch, { updatedAt: new Date() });
  return true;
}
// Revenue actually in hand: the full amount paid when the owner marked it,
// otherwise the deposit once the owner confirmed receiving it.
function bookingRevenue(b) {
  if (typeof b.amountPaid === 'number' && isFinite(b.amountPaid) && b.amountPaid > 0) return b.amountPaid;
  if (b.depositStatus === 'received' && typeof b.depositAmount === 'number' && b.depositAmount > 0) return b.depositAmount;
  return 0;
}
function publicBooking(b) {
  return {
    id: String(b._id), service: b.service, date: b.date, timePref: b.timePref || '',
    details: b.details || '', contact: b.contact || '', budget: b.budget || '',
    accountName: b.accountName || '', account: b.account || '',
    ref: b.ref || DEFAULT_REF, status: b.status,
    servicePrice: (typeof b.servicePrice === 'number') ? b.servicePrice : null,
    depositPercent: (typeof b.depositPercent === 'number') ? b.depositPercent : null,
    balanceAmount: (typeof b.balanceAmount === 'number') ? b.balanceAmount : null,
    depositAmount: (typeof b.depositAmount === 'number') ? b.depositAmount : null,
    depositStatus: b.depositStatus, amountPaid: (typeof b.amountPaid === 'number') ? b.amountPaid : null,
    createdAt: b.createdAt, updatedAt: b.updatedAt || null,
  };
}

// ---- Analytics aggregation ------------------------------------------------------
async function analyticsData() {
  const events = await allEvents();
  const bookings = await listBookings(5000);
  const byRef = {};
  const visitors = new Set();
  let visits = 0, clicks = 0, signups = 0;
  const refRow = (ref) => byRef[ref] || (byRef[ref] = { ref, visits: 0, visitors: new Set(), clicks: 0, signups: 0, bookings: 0, depositsConfirmed: 0, revenue: 0 });
  for (const e of events) {
    const r = refRow(e.ref || DEFAULT_REF);
    if (e.type === 'visit') { visits++; r.visits++; if (e.visitor) { visitors.add((e.ref || '') + ':' + e.visitor); r.visitors.add(e.visitor); } }
    else if (e.type === 'click') { clicks++; r.clicks++; }
    else if (e.type === 'signup') { signups++; r.signups++; }
  }
  let depositsConfirmed = 0, revenue = 0;
  const byService = {};
  for (const b of bookings) {
    const r = refRow(b.ref || DEFAULT_REF);
    r.bookings++;
    if (b.depositStatus === 'received') { depositsConfirmed++; r.depositsConfirmed++; }
    const rev = bookingRevenue(b);
    revenue += rev; r.revenue += rev;
    const s = byService[b.service] || (byService[b.service] = { service: b.service, bookings: 0, revenue: 0 });
    s.bookings++; s.revenue += rev;
  }
  const depPct = await depositPercent();
  const connected = !!(await cols());
  return {
    ok: true,
    storage: connected ? 'mongo' : 'memory',
    trackedLink: TRACKED_LINK,
    depositPercent: depPct,
    depositConfigured: true,
    totals: {
      visits, uniqueVisitors: visitors.size, clicks, signups,
      bookings: bookings.length, depositsConfirmed,
      revenue: Math.round(revenue * 100) / 100,
    },
    byRef: Object.values(byRef).map(r => ({
      ref: r.ref, visits: r.visits, visitors: r.visitors.size, clicks: r.clicks,
      signups: r.signups, bookings: r.bookings, depositsConfirmed: r.depositsConfirmed,
      revenue: Math.round(r.revenue * 100) / 100,
    })).sort((a, b) => b.revenue - a.revenue || b.visits - a.visits || b.bookings - a.bookings),
    byService: Object.values(byService).map(s => ({ ...s, revenue: Math.round(s.revenue * 100) / 100 })).sort((a, b) => b.bookings - a.bookings),
    generatedAt: new Date().toISOString(),
  };
}

module.exports = {
  cleanRef, DEFAULT_REF, TRACKED_LINK, storageMode, hashPin,
  recordEvent, getSetting, setSetting, depositPercent, splitDeposit, DEFAULT_DEPOSIT_PERCENT,
  pinState, verifyAdminPin, mustChangePin, adminConfigured,
  adminSessionValid, adminSessionCookie, loginRate,
  createBooking, listBookings, userBookings, updateBooking, publicBooking,
  analyticsData, _cols: cols, mongoConnected,
};
