import express from 'express';
import http from 'node:http';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { WebSocketServer } from 'ws';
import { query } from './db.js';
import { BUCKETS, nextBall, summary, pointsFor, isLegal } from './core.js';
import { commentary, isAbusive, ask, template, inningsSummary } from './ai.js';
import { createClient } from 'redis';

const { PORT = 3000, JWT_SECRET, ADMIN_EMAIL, ADMIN_PASSWORD, TICK_MS = 2500 } = process.env;
if (!JWT_SECRET) throw new Error('Set JWT_SECRET');
const M = 'demo';

const hashPw = (pw, salt = randomBytes(16).toString('hex')) => `${salt}:${scryptSync(pw, salt, 32).toString('hex')}`;
const checkPw = (pw, stored) => timingSafeEqual(Buffer.from(hashPw(pw, stored.split(':')[0])), Buffer.from(stored));
if (ADMIN_EMAIL && ADMIN_PASSWORD) await query(
  `insert into users(email,name,hash,role) values($1,'Admin',$2,'admin') on conflict(email) do update set hash=$2, role='admin'`,
  [ADMIN_EMAIL.toLowerCase(), hashPw(ADMIN_PASSWORD)]);

// ---- match state, rebuilt from the database after a restart ----
const [last] = await query('select seq, innings from balls where match_id=$1 order by seq desc limit 1', [M]);
let seq = last?.seq ?? 0, innings = last?.innings ?? 1;
let current = (await query('select data from balls where match_id=$1 and innings=$2 order by seq', [M, innings])).map(r => r.data);

const clients = new Set();
const send = (c, msg) => c.ws.readyState === 1 && c.ws.send(JSON.stringify(msg));
const deliver = msg => { for (const c of clients) c.queue ? c.queue.push(msg) : send(c, msg); };
// G1: with REDIS_URL every instance publishes its messages, and the others deliver them to their own fans.
const ID = Math.random().toString(36).slice(2);
let pub;
if (process.env.REDIS_URL) {
  pub = createClient({ url: process.env.REDIS_URL });
  const subc = pub.duplicate();
  for (const r of [pub, subc]) r.on('error', e => console.error('redis', e.message));
  await pub.connect(); await subc.connect();
  await subc.subscribe('kb', raw => {
    const { from, msg } = JSON.parse(raw);
    if (from === ID) return;
    if (msg.type === 'ball') { // followers keep their own copy of the live innings
      if (msg.seq <= seq) return;
      if (msg.innings !== innings) { innings = msg.innings; current = []; }
      seq = msg.seq; current.push(msg);
    }
    deliver(msg);
  });
}
const broadcast = msg => { deliver(msg); pub?.publish('kb', JSON.stringify({ from: ID, msg })).catch(e => console.error(e.message)); };

// The over that is open for predictions: the one after the over now being played.
const openOver = () => {
  const s = summary(current), b = current.at(-1);
  if (!b) return { innings, over: 1 };
  if (s.wickets >= 10 || s.legal >= 120) return { innings: innings + 1, over: 1 };
  return { innings, over: b.over + 1 };
};

async function scoreOver(inn, over, balls) {
  const runs = balls.filter(b => b.over === over).reduce((n, b) => n + b.runs, 0);
  const rows = await query('select user_id, bucket from predictions where match_id=$1 and innings=$2 and "over"=$3', [M, inn, over]);
  for (const r of rows) await query('update predictions set points=$1 where match_id=$2 and user_id=$3 and innings=$4 and "over"=$5',
    [pointsFor(r.bucket, runs), M, r.user_id, inn, over]);
  broadcast({ type: 'leaderboard' });
}

async function bowl() {
  const d = nextBall(current, innings);
  const ball = { ...d, seq: seq + 1, ts: Date.now() };
  await query('insert into balls(match_id,seq,innings,data) values($1,$2,$3,$4)', [M, ball.seq, ball.innings, JSON.stringify(ball)]);
  if (ball.innings !== innings) { innings = ball.innings; current = []; }
  seq = ball.seq; current.push(ball);
  broadcast({ type: 'ball', ...ball, score: summary(current) });
  const s = summary(current);
  if ((isLegal(ball) && s.legal % 6 === 0) || s.wickets >= 10) await scoreOver(innings, ball.over, current);
  // Not awaited: a slow model must never delay the feed.
  if (s.wickets >= 10 || s.legal >= 120) { // innings over: AI summary, off the live path
    const done = [...current], inn = ball.innings;
    inningsSummary(done).then(async highlights => {
      await query('insert into summaries(match_id,innings,highlights) values($1,$2,$3) on conflict do nothing', [M, inn, JSON.stringify(highlights)]);
      broadcast({ type: 'summary', innings: inn, highlights });
    }).catch(e => console.error(e.message));
  }
  // Keep only the newest 5000 balls (free database storage), and spend AI quota only while someone is watching.
  query('delete from balls where match_id=$1 and seq<=$2', [M, ball.seq - 5000]).catch(e => console.error(e.message));
  (clients.size ? commentary(ball) : Promise.resolve(template(ball))).then(async text => {
    await query('update balls set commentary=$1 where match_id=$2 and seq=$3', [text, M, ball.seq]);
    broadcast({ type: 'commentary', seq: ball.seq, text });
  }).catch(e => console.error(e.message));
}
let chain = Promise.resolve(); // one ball at a time, so seq never collides
const queueBall = () => (chain = chain.catch(() => {}).then(bowl));
if (process.env.SIMULATOR !== 'off') (async function loop() { // exactly one instance runs the simulator
  try { await queueBall(); } catch (e) { console.error('bowl', e.message); }
  setTimeout(loop, TICK_MS);
})();

const ballsSince = async since => (await query('select data, commentary from balls where match_id=$1 and seq>$2 order by seq', [M, since]))
  .map(r => ({ ...r.data, commentary: r.commentary }));

// ---- HTTP API ----
const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '10kb' }));
app.use(express.static('public'));
const fail = (res, code, error) => res.status(code).json({ error });
const session = u => ({ token: jwt.sign({ id: u.id }, JWT_SECRET, { expiresIn: '7d' }), user: { id: u.id, email: u.email, name: u.name, role: u.role } });

const auth = role => async (req, res, next) => {
  let id;
  try { id = jwt.verify(req.headers.authorization?.replace(/^Bearer /, ''), JWT_SECRET).id; }
  catch { return fail(res, 401, 'Log in first'); }
  const [user] = await query('select * from users where id=$1', [id]); // role is read on the server
  if (!user) return fail(res, 401, 'Log in first');
  if (role && user.role !== role) return fail(res, 403, 'Admins only');
  req.user = user; next();
};
app.param('id', (req, res, next, id) => (id === M ? next() : fail(res, 404, 'Match not found')));

app.get('/api/health', (req, res) => res.json({ status: 'ok' }));
app.post('/api/auth/signup', async (req, res) => {
  const { email, password, name } = req.body ?? {};
  if (![email, password, name].every(v => typeof v === 'string') || !/^\S+@\S+\.\S+$/.test(email) || password.length < 6 || !name.trim())
    return fail(res, 400, 'Need a name, a valid email and a password of 6+ characters');
  const [u] = await query('insert into users(email,name,hash) values($1,$2,$3) on conflict(email) do nothing returning *',
    [email.toLowerCase(), name.trim().slice(0, 40), hashPw(password)]);
  u ? res.status(201).json(session(u)) : fail(res, 409, 'That email is already registered');
});
app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body ?? {};
  const [u] = await query('select * from users where email=$1', [String(email).toLowerCase()]);
  u && checkPw(String(password), u.hash) ? res.json(session(u)) : fail(res, 401, 'Wrong email or password');
});
app.get('/api/matches', (req, res) => res.json({ matches: [{ id: M, title: 'Demo match', status: 'live', lastSeq: seq, innings, score: summary(current), openOver: openOver() }] }));
app.get('/api/matches/:id/summary', async (req, res) => res.json({ summary: (await query('select innings, highlights from summaries where match_id=$1 order by innings desc limit 1', [M]))[0] ?? null }));
app.get('/api/matches/:id/balls', async (req, res) => res.json({ balls: await ballsSince(parseInt(req.query.since) || 0) }));

app.post('/api/matches/:id/predictions', auth(), async (req, res) => {
  const { innings: inn, over, bucket } = req.body ?? {};
  if (!Number.isInteger(inn) || !Number.isInteger(over) || !BUCKETS.includes(bucket)) return fail(res, 400, 'Send innings, over and a bucket');
  const open = openOver();
  if (inn !== open.innings || over !== open.over) return fail(res, 409, `Locked. Open now: innings ${open.innings}, over ${open.over}`);
  const rows = await query('insert into predictions(match_id,user_id,innings,"over",bucket) values($1,$2,$3,$4,$5) on conflict do nothing returning bucket',
    [M, req.user.id, inn, over, bucket]); // primary key blocks doubles, even in a race
  rows.length ? res.status(201).json({ ok: true, innings: inn, over, bucket }) : fail(res, 409, 'You already predicted this over');
});
app.get('/api/matches/:id/leaderboard', async (req, res) => res.json({ leaderboard: await query(
  'select u.name, coalesce(sum(p.points),0)::int as points from predictions p join users u on u.id=p.user_id where p.match_id=$1 group by u.id, u.name order by points desc, u.name limit 20', [M]) }));

// Sliding window: 5 attempts per 10 seconds per user.
const hits = new Map();
const limited = key => {
  const now = Date.now(), recent = (hits.get(key) ?? []).filter(t => now - t < 10000);
  if (recent.length >= 5) return true;
  hits.set(key, [...recent, now]); return false;
};
app.get('/api/matches/:id/chat', async (req, res) => res.json({ messages: (await query(
  'select c.id, u.name, c.text from chat c join users u on u.id=c.user_id where c.match_id=$1 order by c.id desc limit 50', [M])).reverse() }));
app.post('/api/matches/:id/chat', auth(), async (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (!text || text.length > 300) return fail(res, 400, 'Message must be 1 to 300 characters');
  if (limited(`chat:${req.user.id}`)) return fail(res, 429, 'Slow down: 5 messages per 10 seconds');
  if (await isAbusive(text)) return fail(res, 422, 'Message blocked by moderation');
  const [row] = await query('insert into chat(match_id,user_id,text) values($1,$2,$3) returning id', [M, req.user.id, text]);
  const message = { id: row.id, name: req.user.name, text };
  broadcast({ type: 'chat', ...message });
  res.status(201).json({ message });
});
app.post('/api/matches/:id/ask', async (req, res) => {
  const q = req.body?.question;
  if (typeof q !== 'string' || !q.trim() || q.length > 200) return fail(res, 400, 'Ask a question of up to 200 characters');
  if (limited(`ask:${req.ip}`)) return fail(res, 429, 'Too many questions, wait a few seconds');
  res.json({ answer: await ask(q, [...current]) });
});
app.post('/api/matches/:id/simulate', auth('admin'), async (req, res) => {
  if (process.env.SIMULATOR === 'off') return fail(res, 503, 'Call the simulator instance');
  const n = Math.min(Math.max(parseInt(req.body?.balls) || 1, 1), 12);
  for (let i = 0; i < n; i++) await queueBall();
  res.json({ ok: true, lastSeq: seq });
});
app.use((err, req, res, next) => { console.error(err.message); fail(res, err.status || 500, 'Request failed'); });

// ---- WebSocket hub ----
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });
wss.on('connection', async (ws, req) => {
  const p = new URL(req.url, 'http://x').searchParams;
  if (p.get('matchId') !== M) return ws.close(1008, 'unknown match');
  const c = { ws, queue: [], alive: true };
  clients.add(c); // register first: balls bowled during the replay wait in the queue
  ws.on('close', () => clients.delete(c));
  ws.on('error', () => {});
  ws.on('pong', () => (c.alive = true));
  let sent = 0;
  try {
    if (p.has('since')) for (const b of await ballsSince(parseInt(p.get('since')) || 0)) { send(c, { type: 'ball', ...b }); sent = b.seq; }
  } catch { return ws.close(1011, 'replay failed'); }
  for (const m of c.queue) if (!(m.type === 'ball' && m.seq <= sent)) send(c, m);
  c.queue = null;
  send(c, { type: 'ready' });
});
setInterval(() => { for (const c of clients) { if (!c.alive) { c.ws.terminate(); continue; } c.alive = false; c.ws.ping(); } }, 25000);
server.listen(PORT, () => console.log(`Krikbuzz on ${PORT}`));
