// Dolo45 IT Services — Wesley Robinson, Pittsburgh PA.
// Client-facing services site with on-site quote requests.
// Quotes are stored in MongoDB (dolo45_it_services.quotes) and managed
// from the PIN-protected /admin page. No email anywhere in the flow.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { handleAuth, mailConfigured } = require('./auth.js');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const ADMIN_PIN = process.env.ADMIN_PIN || '';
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

// --- MongoDB (lazy, cached) ---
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

function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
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

function pinOk(req) {
  const given = String(req.headers['x-admin-pin'] || '');
  if (!ADMIN_PIN || given.length !== ADMIN_PIN.length) return false;
  return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(ADMIN_PIN));
}

const PRICES = JSON.parse(fs.readFileSync(path.join(__dirname, 'prices.json'), 'utf8'));
function payments() {
  const defs = [['PayPal','PAYPAL_LINK'],['Venmo','VENMO_LINK'],['Apple Pay','APPLE_PAY_LINK'],['Chime','CHIME_LINK'],['OnePay','ONEPAY_HANDLE']];
  return defs.map(([name, env]) => { const v = process.env[env] || null; const isUrl = !!v && /^https?:\/\//i.test(v); return { name, url: isUrl ? v : null, handle: v && !isUrl ? v : null, available: !!v }; });
}
async function handleAi(req, res) {
  let b; try { b = await readBody(req); } catch { return json(res, 400, { ok:false, error:'Bad request.' }); }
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

async function handleQuote(req, res) {
  let b;
  try { b = await readBody(req); } catch { return json(res, 400, { ok: false, error: 'Bad request.' }); }
  // Honeypot: real customers never fill this hidden field.
  if (clean(b.company_website, 200)) return json(res, 200, { ok: true });

  const name = clean(b.name, 120);
  const business = clean(b.business, 160);
  const contact = clean(b.contact, 160);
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
      createdAt: new Date(),
    });
    return json(res, 200, { ok: true });
  } catch (e) {
    console.error('quote save failed:', e.message);
    return json(res, 503, { ok: false, error: 'The quote form is having trouble right now. Please try again in a few minutes.' });
  }
}

async function handleAdmin(req, res, url) {
  if (!pinOk(req)) return json(res, 401, { ok: false, error: 'Wrong PIN.' });
  try {
    const col = await getQuotes();
    if (req.method === 'GET' && url === '/api/admin/quotes') {
      const quotes = await col.find({}).sort({ createdAt: -1 }).limit(500).toArray();
      return json(res, 200, { ok: true, quotes });
    }
    if (req.method === 'POST' && url === '/api/admin/status') {
      const b = await readBody(req);
      const { ObjectId } = require('mongodb');
      const status = clean(b.status, 20);
      if (!['new', 'contacted', 'done'].includes(status)) return json(res, 400, { ok: false, error: 'Bad status.' });
      let id;
      try { id = new ObjectId(String(b.id)); } catch { return json(res, 400, { ok: false, error: 'Bad id.' }); }
      await col.updateOne({ _id: id }, { $set: { status, updatedAt: new Date() } });
      return json(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url === '/api/admin/delete') {
      const b = await readBody(req);
      const { ObjectId } = require('mongodb');
      let id;
      try { id = new ObjectId(String(b.id)); } catch { return json(res, 400, { ok: false, error: 'Bad id.' }); }
      await col.deleteOne({ _id: id });
      return json(res, 200, { ok: true });
    }
    return json(res, 404, { ok: false, error: 'Not found.' });
  } catch (e) {
    console.error('admin failed:', e.message);
    // PIN already verified above, so error detail is safe to show Wesley.
    return json(res, 503, { ok: false, error: 'Database unavailable.', detail: String(e.message || e).slice(0, 300) });
  }
}

const server = http.createServer(async (req, res) => {
  const url = decodeURIComponent((req.url || '/').split('?')[0]);
  if (url === '/health' || url === '/api/health') {
    return json(res, 200, { ok: true, app: 'dolo45-it-services', authMailConfigured: mailConfigured() });
  }
  if (url.startsWith('/api/auth/') || url === '/verify-email') {
    let body = {};
    if (req.method === 'POST' || req.method === 'PATCH') { try { body = await readBody(req); } catch { return json(res, 400, { ok:false, error:'Bad request.' }); } }
    const q = new URL(req.url, 'http://x').searchParams;
    if (await handleAuth(req, res, url, q, body)) return;
  }
  if (url === '/api/prices' && req.method === 'GET') return json(res, 200, { ok:true, ...PRICES });
  if (url === '/api/payments' && req.method === 'GET') return json(res, 200, { ok:true, payments: payments() });
  if (url === '/api/ai-chat' && req.method === 'POST') return handleAi(req, res);
  if (url === '/api/quote' && req.method === 'POST') return handleQuote(req, res);
  if (url.startsWith('/api/admin/')) return handleAdmin(req, res, url);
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
