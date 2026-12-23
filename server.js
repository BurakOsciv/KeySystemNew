const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
try { process.loadEnvFile(); } catch {}

const { BASE_URL = process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : 'http://localhost:3000', ADMIN_PASSWORD, SECRET, LINKVERTISE_LINK,
  LINKVERTISE_TOKEN, KEY_HOURS = 24, PORT = 3000 } = process.env;
const DEV = process.env.DEV_MODE === 'true';
const BASE = BASE_URL.replace(/\/$/, '');
if (!ADMIN_PASSWORD || !SECRET || (!DEV && !(LINKVERTISE_LINK && LINKVERTISE_TOKEN))) {
  console.error('Missing settings. Set ADMIN_PASSWORD, SECRET, LINKVERTISE_LINK and LINKVERTISE_TOKEN (in .env on your PC, or in Railway Variables).'); process.exit(1);
}

const VOLUME = process.env.RAILWAY_VOLUME_MOUNT_PATH;
if (process.env.RAILWAY_PROJECT_ID && !VOLUME) console.warn('No Railway volume: scripts and keys will be lost on the next deploy.');
const DB = path.join(VOLUME || __dirname, 'data.json');
const db = fs.existsSync(DB) ? JSON.parse(fs.readFileSync(DB, 'utf8')) : { projects: {}, keys: {} };
function save() {
  for (const [k, v] of Object.entries(db.keys)) if (v.exp < Date.now()) delete db.keys[k];
  fs.writeFileSync(DB + '.tmp', JSON.stringify(db));
  fs.renameSync(DB + '.tmp', DB);
}

const sha = s => crypto.createHash('sha256').update(String(s)).digest();
const sign = s => crypto.createHmac('sha256', SECRET).update(s).digest('base64url');
const page = (title, body) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><main><h1>${title}</h1>${body}</main>`;

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const hits = new Map();
setInterval(() => hits.clear(), 60000).unref();
const limit = max => (req, res, next) => {
  const k = req.ip + req.route.path;
  hits.set(k, (hits.get(k) || 0) + 1);
  if (hits.get(k) > max) return res.status(429).send('Too many requests. Wait a minute.');
  next();
};

// Owner pastes a script, gets a loader back. The script itself stays on the server.
app.post('/api/projects', limit(10), (req, res) => {
  const { password, name, script } = req.body || {};
  if (!crypto.timingSafeEqual(sha(password), sha(ADMIN_PASSWORD))) return res.status(401).json({ error: 'Wrong password.' });
  if (typeof script !== 'string' || !script.trim()) return res.status(400).json({ error: 'Paste a script first.' });
  const id = crypto.randomBytes(8).toString('hex');
  const clean = String(name || 'My Script').replace(/[^\w -]/g, '').slice(0, 30);
  db.projects[id] = { name: clean, script };
  save();
  const loader = fs.readFileSync(path.join(__dirname, 'loader.lua'), 'utf8')
    .replaceAll('__BASE__', () => BASE).replaceAll('__PROJECT__', id).replaceAll('__NAME__', clean);
  res.json({ loader });
});

// Step 1: remember who is asking, then send them to Linkvertise.
app.get('/getkey/:id', limit(10), (req, res) => {
  const hwid = String(req.query.hwid || '');
  if (!db.projects[req.params.id] || !/^[\w-]{8,100}$/.test(hwid)) return res.status(400).send(page('Invalid link', '<p>Press Get key in the script again.</p>'));
  const body = Buffer.from(JSON.stringify({ p: req.params.id, h: hwid, t: Date.now() })).toString('base64url');
  res.cookie('ks', `${body}.${sign(body)}`, { httpOnly: true, sameSite: 'lax', secure: BASE.startsWith('https'), maxAge: 3600000 });
  res.redirect(DEV ? '/done' : LINKVERTISE_LINK);
});

async function verifyHash(hash) {
  if (!/^\w{20,200}$/.test(hash)) return false;
  const url = 'https://publisher.linkvertise.com/api/v1/anti_bypassing?' + new URLSearchParams({ token: LINKVERTISE_TOKEN, hash });
  const r = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(8000) });
  const text = (await r.text()).trim();
  return r.ok && (text.toUpperCase() === 'TRUE' || text.includes('"status":true'));
}

// Step 2: Linkvertise sends them back here with ?hash=
app.get('/done', limit(10), async (req, res) => {
  const fail = msg => res.status(403).send(page('No key yet', `<p>${msg}</p>`));
  try {
    const [body, mac] = ((req.headers.cookie || '').match(/(?:^|; )ks=([^;]+)/)?.[1] || '').split('.');
    if (!body || mac !== sign(body)) return fail('Start from the Get key button in the script.');
    const s = JSON.parse(Buffer.from(body, 'base64url'));
    const age = Date.now() - s.t;
    if (age > 3600000) return fail('That link expired. Press Get key again.');
    if (!DEV && (age < 10000 || !(await verifyHash(String(req.query.hash || ''))))) return fail('Linkvertise could not confirm the steps were completed. Try again.');
    let key = Object.keys(db.keys).find(k => db.keys[k].p === s.p && db.keys[k].h === s.h && db.keys[k].exp > Date.now());
    if (!key) {
      key = 'KEY-' + crypto.randomBytes(12).toString('hex').toUpperCase();
      db.keys[key] = { p: s.p, h: s.h, exp: Date.now() + KEY_HOURS * 3600000 };
      save();
    }
    res.clearCookie('ks');
    res.send(page('Your key', `<input id="k" value="${key}" readonly><button onclick="navigator.clipboard.writeText(k.value);this.textContent='Copied'">Copy key</button><p>Valid until ${new Date(db.keys[key].exp).toUTCString()}.</p>`));
  } catch (e) {
    console.error(e.message);
    fail('Something went wrong. Press Get key again.');
  }
});

// Step 3: the loader trades a valid key for the real script.
app.get('/api/verify', limit(20), (req, res) => {
  const { project, key, hwid } = req.query;
  const rec = Object.hasOwn(db.keys, String(key)) && db.keys[key];
  if (!rec || rec.p !== project || rec.h !== hwid || rec.exp < Date.now()) return res.json({ ok: false, msg: 'Invalid or expired key.' });
  res.json({ ok: true, script: db.projects[project].script });
});

app.listen(PORT, () => console.log(`Running on ${BASE}${DEV ? ' (DEV MODE: Linkvertise skipped)' : ''}`));
