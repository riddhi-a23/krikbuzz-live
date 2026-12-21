// Run against any deployment: BASE=https://your-app node contract.js
import assert from 'node:assert/strict';
import WebSocket from 'ws';
const BASE = process.env.BASE || 'http://localhost:3000';
const call = async (path, body, token) => {
  const r = await fetch(BASE + path, body ? { method: 'POST', headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: JSON.stringify(body) } : {});
  return [r.status, await r.json()];
};
const M = '/api/matches/demo';
assert.deepEqual((await call('/api/health'))[1], { status: 'ok' });
const email = `t${Date.now()}@x.com`;
const [, s] = await call('/api/auth/signup', { email, password: 'secret123', name: 'Tester' });
assert.ok(s.token);
assert.equal((await call('/api/auth/login', { email, password: 'secret123' }))[0], 200);
assert.equal((await call(M + '/simulate', {}, s.token))[0], 403);
const open = (await call('/api/matches'))[1].matches[0].openOver;
const guess = { ...open, bucket: '6-10' };
assert.equal((await call(M + '/predictions', guess, s.token))[0], 201);
assert.equal((await call(M + '/predictions', guess, s.token))[0], 409);
assert.equal((await call(M + '/chat', { text: 'you idiot' }, s.token))[0], 422);
const codes = [];
for (let i = 0; i < 5; i++) codes.push((await call(M + '/chat', { text: 'great shot' }, s.token))[0]);
assert.ok(codes.includes(429));
assert.ok((await call(M + '/ask', { question: 'who is the top scorer?' }))[1].answer);
assert.ok((await call(M + '/leaderboard'))[1].leaderboard);
console.log('API contract ok');

const seen = new Map(), lists = [];
const socket = (since, list) => new Promise(ok => {
  const ws = new WebSocket(`${BASE.replace('http', 'ws')}/ws?matchId=demo&since=${since}`);
  ws.on('message', d => { const m = JSON.parse(d); if (m.type === 'ready') ok(ws); if (m.type === 'ball') { list.push(m.seq); if (m.score) (seen.get(m.seq) ?? seen.set(m.seq, []).get(m.seq)).push(Date.now()); } });
});
const start = (await call('/api/matches'))[1].matches[0].lastSeq;
const sockets = await Promise.all(Array.from({ length: 50 }, () => { const l = []; lists.push(l); return socket(start, l); }));
await new Promise(r => setTimeout(r, 9000));
sockets.forEach(w => w.close());
for (const l of lists) l.forEach((n, i) => assert.equal(n, start + i + 1, 'gap or duplicate'));
const spread = Math.max(...[...seen.values()].map(t => Math.max(...t) - Math.min(...t)));
assert.ok(seen.size >= 2 && spread < 1000);
const replay = [];
(await socket(start, replay)).close();
assert.equal(replay[0], start + 1);
console.log(`50 clients ok, ${seen.size} live balls, widest spread ${spread} ms; replay ok`);
process.exit(0);
