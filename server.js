// Dolo45 IT Services — Wesley Robinson, Pittsburgh PA.
// Client-facing services site with customer accounts, bookings and an
// owner admin. Accounts are FREE (auth.js) — customers only pay for
// services rendered. Booking terms (Wesley, 2026-12-25): a deposit of
// 40% of the service price is required to book and deposits are
// non-refundable; the remaining balance is due before the service is
// completed; simple add-ins and tweaks are free for the first 30 days;
// routine maintenance is a recurring payment. The owner confirms the
// date and the deposit from /admin. The 40% is a code default in
// admin.js (admin-settable percent, DEPOSIT_PERCENT env seed).
// Quotes and bookings are stored in MongoDB (dolo45_it_services) and
// referral activity is tracked by admin.js (?ref=CODE, default DOLO45).
const http = require('http');
const fs = require('fs');
const path = require('path');
const { handleAuth, mailConfigured, currentUser } = require('./auth.js');
const adm = require('./admin.js');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const SERVICES = [
  'IT Work / Computer Repair',
  'Web Design & Development',
  'Software & App Development',
  'Computer Engineering',
  'Graphics & Branding',
  'Point of Sale Setup',
  'Business Plan',
  'Proposal Writing',
  'Contracts & Agreements',
  'Managed IT',
  'Remote Access Services',
  'Something Else',
];

// --- MongoDB quotes (lazy, cached) ---
let quotesCol = null;
async function getQuotes() {
  if (quotesCol) return quotesCol;
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI not set');
  const { MongoClient } = require('mongodb');
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 8000 });
  await client.connect();
  quotesCol = client.db('dolo45_it_services').collection('quotes');
  return quotesCol;
}

function json(res, code, obj, headers) {
  res.writeHead(code, { 'Content-Type': 'application/json', ...(headers || {}) });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 65536) { reject(new Error('too large')); req.destroy(); }
    });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error('bad json')); }
    });
    req.on('error', reject);
  });
}

const PRICES = JSON.parse(fs.readFileSync(path.join(__dirname, 'prices.json'), 'utf8'));
// Starting price per booking service: the lowest one-time (flat / "from")
// price in that category in prices.json. Categories with no one-time price
// (e.g. Managed IT, priced per computer/month) get null — their total is
// confirmed in writing with the quote, and the 40% deposit applies to that
// total. "Something Else" has no price until quoted.
const SERVICE_PRICE = {};
for (const svc of PRICES.services) {
  if (!['flat', 'from'].includes(svc.unit)) continue;
  if (SERVICE_PRICE[svc.category] == null || svc.price_usd < SERVICE_PRICE[svc.category]) {
    SERVICE_PRICE[svc.category] = svc.price_usd;
  }
}
async function servicePricing() {
  const pct = await adm.depositPercent();
  return SERVICES.map((service) => {
    const price = SERVICE_PRICE[service] != null ? SERVICE_PRICE[service] : null;
    const split = adm.splitDeposit(price, pct);
    return { service, price, depositAmount: split.deposit, balanceAmount: split.balance };
  });
}
const DEPOSIT_TERMS = '40% of the total is due as a deposit to book \u2014 deposits are non-refundable. The remaining balance is due before your service is completed.';
function payments() {
  const defs = [['PayPal','PAYPAL_LINK'],['Venmo','VENMO_LINK'],['Apple Pay','APPLE_PAY_LINK'],['Chime','CHIME_LINK'],['OnePay','ONEPAY_HANDLE']];
  return defs.map(([name, env]) => { const v = process.env[env] || null; const isUrl = !!v && /^https?:\/\//i.test(v); return { name, url: isUrl ? v : null, handle: v && !isUrl ? v : null, available: !!v }; });
}
async function handleAi(req, res, b) {
  const q = String(b.message || '').toLowerCase().slice(0, 500);
  if (!q) return json(res, 400, { ok:false, error:'Ask me about a price.' });
  const stop = new Set(['how','much','cost','price','for','the','a','an','do','you','charge','what','is','to','me','please']);
  const words = q.replace(/[^a-z0-9 ]/g,' ').split(/\s+/).filter(w => w.length > 2 && !stop.has(w));
  const scored = PRICES.services.map(svc => {
    const hay = (svc.name + ' ' + svc.category + ' ' + svc.notes).toLowerCase();
    return { svc, score: words.reduce((a,w) => a + (hay.includes(w) ? 1 : 0), 0) };
  }).filter(x => x.score > 0).sort((a,b) => b.score - a.score).slice(0, 4);
  let answer;
  if (/pay|paypal|venmo|apple|chime|onepay|one pay/.test(q)) {
    const avail = payments().filter(x => x.available).map(x => x.name);
    answer = avail.length ? `We accept ${avail.join(', ')}. Use Order Now on the service, or send the quote form and Wesley confirms the total before payment.` : 'We accept PayPal, Venmo, Apple Pay, Chime, and OnePay. Hit Order Now / send the quote form and Wesley will send the payment link with your confirmed total — no payment until the price is confirmed in writing.';
  } else if (/remote/.test(q) && !scored.length) {
    answer = 'Remote Access: 30 minutes $49, 60 minutes $79, remote virus removal $99, remote setup $99, Remote Support Plan $49/month. Hit Order Now in the Remote Access tab.';
  } else if (scored.length) {
    answer = scored.map(({svc}) => `${svc.name}: $${svc.price_usd} ${svc.unit}${svc.notes ? ' (' + svc.notes + ')' : ''}`).join('. ') + '. Final quote is confirmed in writing before work starts. Want me to point you to Order Now?';
  } else {
    answer = 'I have every price on hand — try asking about diagnostic ($65), virus removal ($99), remote session ($49/30 min), website ($500+), app ($900+), POS setup ($350+), or managed IT ($30-$50/computer/month).';
  }
  return json(res, 200, { ok:true, answer, matches: scored.map(x => x.svc) });
}
const clean = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
const accountLabel = (u) => u.username || u.email || u.name || '';

async function handleQuote(req, res, b) {
  // Honeypot: real customers never fill this hidden field.
  if (clean(b.company_website, 200)) return json(res, 200, { ok: true });
  const user = await currentUser(req);
  if (!user) return json(res, 401, { ok: false, error: 'Please sign in first — accounts are free. You only pay for services rendered.' });

  const name = clean(b.name, 120) || user.name || '';
  const business = clean(b.business, 160);
  const contact = clean(b.contact, 160) || user.email || '';
  const service = clean(b.service, 80);
  const details = clean(b.details, 4000);
  const budget = clean(b.budget, 60);
  const preferred = clean(b.preferred, 20);

  if (!name) return json(res, 400, { ok: false, error: 'Please enter your name.' });
  if (!contact) return json(res, 400, { ok: false, error: 'Please enter a phone number or email so Wesley can reply.' });
  const looksEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact);
  const looksPhone = contact.replace(/\D/g, '').length >= 7;
  if (!looksEmail && !looksPhone) return json(res, 400, { ok: false, error: 'That contact info does not look like a phone number or email.' });
  if (!SERVICES.includes(service)) return json(res, 400, { ok: false, error: 'Please pick a service.' });
  if (!details) return json(res, 400, { ok: false, error: 'Tell us a little about the job.' });
  if (preferred && !['Phone call', 'Text', 'Email'].includes(preferred)) {
    return json(res, 400, { ok: false, error: 'Pick how you want to be contacted.' });
  }

  try {
    const col = await getQuotes();
    await col.insertOne({
      name, business, contact, service, details, budget,
      preferred: preferred || (looksEmail ? 'Email' : 'Phone call'),
      status: 'new',
      accountId: String(user._id), account: accountLabel(user),
      ref: adm.cleanRef(b.ref || user.ref),
      createdAt: new Date(),
    });
    return json(res, 200, { ok: true });
  } catch (e) {
    console.error('quote save failed:', e.message);
    return json(res, 503, { ok: false, error: 'The quote form is having trouble right now. Please try again in a few minutes.' });
  }
}

// --- Bookings: deposit + preferred date, owner confirms -----------------------
async function handleBookingConfig(req, res) {
  const pct = await adm.depositPercent();
  return json(res, 200, {
    ok: true,
    services: SERVICES,
    depositPercent: pct,
    depositConfigured: true,
    depositTerms: DEPOSIT_TERMS,
    servicePricing: await servicePricing(),
    payments: payments(),
  });
}

async function handleBookingCreate(req, res, b) {
  const user = await currentUser(req);
  if (!user) return json(res, 401, { ok: false, error: 'Please sign in first — accounts are free. You only pay for services rendered.' });
  const service = clean(b.service, 80);
  const date = clean(b.date, 10);
  const timePref = clean(b.timePref, 30);
  const details = clean(b.details, 4000);
  const contact = clean(b.contact, 160) || user.email || '';
  const budget = clean(b.budget, 60);
  if (!SERVICES.includes(service)) return json(res, 400, { ok: false, error: 'Please pick a service.' });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(new Date(date + 'T12:00:00').getTime())) {
    return json(res, 400, { ok: false, error: 'Please pick the date you want.' });
  }
  const today = new Date(); today.setHours(0, 0, 0, 0);
  if (new Date(date + 'T12:00:00') < today) return json(res, 400, { ok: false, error: 'That date is in the past — pick a day coming up.' });
  if (timePref && !['Morning', 'Afternoon', 'Evening', 'No preference'].includes(timePref)) {
    return json(res, 400, { ok: false, error: 'Pick a time of day.' });
  }
  if (!details) return json(res, 400, { ok: false, error: 'Tell us a little about the job.' });
  if (!contact) return json(res, 400, { ok: false, error: 'Please enter a phone number or email so Wesley can reply.' });
  const pct = await adm.depositPercent();
  const price = SERVICE_PRICE[service] != null ? SERVICE_PRICE[service] : null;
  const split = adm.splitDeposit(price, pct);
  const ref = adm.cleanRef(b.ref || user.ref);
  try {
    const doc = await adm.createBooking({
      accountId: String(user._id), account: accountLabel(user), accountName: user.name || '',
      service, date, timePref: timePref || 'No preference', details, contact, budget,
      ref, status: 'requested',
      servicePrice: price,
      depositPercent: pct,
      depositAmount: split.deposit,
      balanceAmount: split.balance,
      depositStatus: split.deposit == null ? 'not-set' : 'pending',
      amountPaid: null,
      createdAt: new Date(), updatedAt: new Date(),
    });
    await adm.recordEvent({ type: 'booking', ref, item: service, account: accountLabel(user) });
    return json(res, 200, {
      ok: true, booking: adm.publicBooking(doc),
      depositPercent: pct, servicePrice: price,
      depositAmount: split.deposit, balanceAmount: split.balance,
      message: split.deposit == null
        ? `Booking request received. Wesley will confirm your date and your total in writing first. ${DEPOSIT_TERMS}`
        : `Booking request received. ${DEPOSIT_TERMS} For ${service} (starting at $${price}), your deposit is $${split.deposit} and your balance is $${split.balance}. Wesley confirms your date first, then you send the deposit to hold it.`,
    });
  } catch (e) {
    console.error('booking save failed:', e.message);
    return json(res, 503, { ok: false, error: 'Booking is having trouble right now. Please try again in a few minutes.' });
  }
}

async function handleMyBookings(req, res) {
  const user = await currentUser(req);
  if (!user) return json(res, 401, { ok: false, error: 'Not signed in.' });
  const mine = await adm.userBookings(user._id);
  return json(res, 200, { ok: true, bookings: mine.map(adm.publicBooking) });
}

// --- Referral tracking ---------------------------------------------------------
async function handleTrack(req, res, b) {
  const e = await adm.recordEvent({ type: b.type, ref: b.ref, item: b.item, visitor: b.visitor });
  return json(res, 200, { ok: true, ref: e.ref, type: e.type });
}

// --- Owner admin -----------------------------------------------------------------
function clientIp(req) { return String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'ip').split(',')[0]; }

async function handleAdminApi(req, res, url, b) {
  // Sign-in is the only admin route open without a session.
  if (url === '/api/admin/login' && req.method === 'POST') {
    if (!adm.loginRate(clientIp(req))) return json(res, 429, { ok: false, error: 'Too many attempts. Try again later.' });
    if (!(await adm.adminConfigured())) return json(res, 503, { ok: false, error: 'Admin is not set up yet: ADMIN_PIN is not set in the Render environment.' });
    if (!(await adm.verifyAdminPin(String(b.pin || '')))) return json(res, 401, { ok: false, error: 'Wrong PIN — try again.' });
    return json(res, 200, { ok: true, mustChangePin: await adm.mustChangePin() }, { 'Set-Cookie': adm.adminSessionCookie(req, false) });
  }
  if (!adm.adminSessionValid(req)) return json(res, 401, { ok: false, error: 'Sign in first.' });
  try {
    if (url === '/api/admin/logout' && req.method === 'POST') {
      return json(res, 200, { ok: true }, { 'Set-Cookie': adm.adminSessionCookie(req, true) });
    }
    if (url === '/api/admin/change-pin' && req.method === 'POST') {
      if (!(await adm.verifyAdminPin(String(b.currentPin || '')))) return json(res, 401, { ok: false, error: 'Wrong PIN — try again.' });
      const next = String(b.newPin || '');
      if (next.length < 4) return json(res, 400, { ok: false, error: 'New PIN must be at least 4 characters.' });
      if (next === String(b.currentPin)) return json(res, 400, { ok: false, error: 'Pick a new PIN — it cannot be the starter PIN.' });
      await adm.setSetting('adminPinHash', adm.hashPin(next));
      return json(res, 200, { ok: true, message: 'PIN changed. Use the new PIN from now on — the starter PIN no longer works.' });
    }
    if (url === '/api/admin/analytics' && req.method === 'GET') {
      return json(res, 200, await adm.analyticsData());
    }
    if (url === '/api/admin/bookings' && req.method === 'GET') {
      const bookings = await adm.listBookings(500);
      return json(res, 200, { ok: true, bookings: bookings.map(adm.publicBooking) });
    }
    if (url === '/api/admin/booking-update' && req.method === 'POST') {
      const patch = {};
      if (b.status != null) {
        const s = clean(b.status, 20);
        if (!['requested', 'confirmed', 'declined', 'completed'].includes(s)) return json(res, 400, { ok: false, error: 'Bad status.' });
        patch.status = s;
      }
      if (b.depositStatus != null) {
        const s = clean(b.depositStatus, 20);
        if (!['pending', 'received', 'waived', 'not-set'].includes(s)) return json(res, 400, { ok: false, error: 'Bad deposit status.' });
        patch.depositStatus = s;
      }
      if (b.amountPaid != null && b.amountPaid !== '') {
        const n = Number(b.amountPaid);
        if (!isFinite(n) || n < 0) return json(res, 400, { ok: false, error: 'Amount paid must be a number.' });
        patch.amountPaid = Math.round(n * 100) / 100;
      }
      if (!Object.keys(patch).length) return json(res, 400, { ok: false, error: 'Nothing to update.' });
      const ok = await adm.updateBooking(String(b.id || ''), patch);
      if (!ok) return json(res, 404, { ok: false, error: 'Booking not found.' });
      return json(res, 200, { ok: true });
    }
    if (url === '/api/admin/settings' && req.method === 'GET') {
      const pct = await adm.depositPercent();
      return json(res, 200, { ok: true, depositPercent: pct, depositConfigured: true, depositDefault: adm.DEFAULT_DEPOSIT_PERCENT, storage: adm.storageMode() });
    }
    if (url === '/api/admin/settings' && req.method === 'POST') {
      if (b.depositPercent === null || b.depositPercent === '') {
        await adm.setSetting('depositPercent', null);
        return json(res, 200, { ok: true, depositPercent: await adm.depositPercent(), message: `Deposit percent reset to the standard ${adm.DEFAULT_DEPOSIT_PERCENT}%.` });
      }
      const n = Number(b.depositPercent);
      if (!isFinite(n) || n < 0 || n > 100) return json(res, 400, { ok: false, error: 'Deposit percent must be a number between 0 and 100.' });
      await adm.setSetting('depositPercent', Math.round(n * 100) / 100);
      return json(res, 200, { ok: true, depositPercent: await adm.depositPercent(), message: 'Deposit percent saved.' });
    }
    // Quote requests (existing admin features, now behind the admin session).
    const col = await getQuotes();
    if (req.method === 'GET' && url === '/api/admin/quotes') {
      const quotes = await col.find({}).sort({ createdAt: -1 }).limit(500).toArray();
      return json(res, 200, { ok: true, quotes });
    }
    if (req.method === 'POST' && url === '/api/admin/status') {
      const { ObjectId } = require('mongodb');
      const status = clean(b.status, 20);
      if (!['new', 'contacted', 'done'].includes(status)) return json(res, 400, { ok: false, error: 'Bad status.' });
      let id;
      try { id = new ObjectId(String(b.id)); } catch { return json(res, 400, { ok: false, error: 'Bad id.' }); }
      await col.updateOne({ _id: id }, { $set: { status, updatedAt: new Date() } });
      return json(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url === '/api/admin/delete') {
      const { ObjectId } = require('mongodb');
      let id;
      try { id = new ObjectId(String(b.id)); } catch { return json(res, 400, { ok: false, error: 'Bad id.' }); }
      await col.deleteOne({ _id: id });
      return json(res, 200, { ok: true });
    }
    return json(res, 404, { ok: false, error: 'Not found.' });
  } catch (e) {
    console.error('admin failed:', e.message);
    return json(res, 503, { ok: false, error: 'Something went wrong on the admin side. Try again in a few minutes.' });
  }
}

const server = http.createServer(async (req, res) => {
  const url = decodeURIComponent((req.url || '/').split('?')[0]);
  if (url === '/health' || url === '/api/health') {
    const depPct = await adm.depositPercent().catch(() => adm.DEFAULT_DEPOSIT_PERCENT);
    const mongo = await adm.mongoConnected().catch(() => false);
    return json(res, 200, {
      ok: true, app: 'dolo45-it-services', authMailConfigured: mailConfigured(),
      mongoConnected: mongo,
      trackingStorage: mongo ? 'mongo' : 'memory', depositConfigured: true, depositPercent: depPct,
      trackedLink: adm.TRACKED_LINK,
    });
  }
  // Parse JSON bodies once for every API write.
  let body = {};
  if (url.startsWith('/api/') && (req.method === 'POST' || req.method === 'PATCH')) {
    try { body = await readBody(req); } catch { return json(res, 400, { ok: false, error: 'Bad request.' }); }
  }
  if (url.startsWith('/api/auth/') || url === '/verify-email') {
    const q = new URL(req.url, 'http://x').searchParams;
    if (await handleAuth(req, res, url, q, body)) return;
  }
  if (url === '/api/prices' && req.method === 'GET') return json(res, 200, { ok:true, ...PRICES });
  if (url === '/api/payments' && req.method === 'GET') return json(res, 200, { ok:true, payments: payments() });
  if (url === '/api/ai-chat' && req.method === 'POST') return handleAi(req, res, body);
  if (url === '/api/track' && req.method === 'POST') return handleTrack(req, res, body);
  if (url === '/api/booking/config' && req.method === 'GET') return handleBookingConfig(req, res);
  if (url === '/api/booking' && req.method === 'POST') return handleBookingCreate(req, res, body);
  if (url === '/api/booking/me' && req.method === 'GET') return handleMyBookings(req, res);
  if (url === '/api/quote' && req.method === 'POST') return handleQuote(req, res, body);
  if (url.startsWith('/api/admin/')) return handleAdminApi(req, res, url, body);
  if (url.startsWith('/api/')) return json(res, 404, { ok: false, error: 'Not found.' });

  const rel = url === '/' ? 'index.html' : url === '/admin' ? 'admin.html' : url.replace(/^\/+/, '');
  const file = path.join(PUBLIC, rel);
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end('Forbidden'); }
  fs.readFile(file, (err, data) => {
    if (err) {
      return fs.readFile(path.join(PUBLIC, 'index.html'), (e2, page) => {
        if (e2) { res.writeHead(500); return res.end('Server error'); }
        res.writeHead(200, { 'Content-Type': TYPES['.html'] });
        res.end(page);
      });
    }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
});

server.listen(PORT, () => console.log(`dolo45-it-services listening on ${PORT}`));
