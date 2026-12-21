# Krikbuzz Live

## 1. Run locally (Node 20+)
    npm install
    npm test
    JWT_SECRET=dev node server.js        # open http://localhost:3000
    npm run contract                     # in a second terminal
Windows PowerShell: `$env:JWT_SECRET="dev"; node server.js`
Without DATABASE_URL it stores data in ./data. Without an LLM key it uses template commentary and keyword moderation.

## 2. Go live
1. Push to a GitHub repo (never commit .env).
2. Create a free Postgres database at neon.tech and copy its connection string.
3. Create a key at console.groq.com and pick a currently listed chat model.
4. On render.com: New Web Service, build `npm install`, start `npm start`, same region as the database.
5. Set the variables from .env.example. JWT_SECRET: any long random string. LLM_URL is only needed for a non-Groq provider.
6. Free services sleep when idle, which stops the "always live" match. Use a paid instance for judging week, or an uptime monitor hitting /api/health.
7. Run `BASE=https://your-app.onrender.com npm run contract` (PowerShell: `$env:BASE="..."; npm run contract`).
8. Open it on your phone. Turn network off, then on, and check the missed balls appear.

## Files
core.js: cricket rules. ai.js: commentary, moderation, ask. db.js: tables. server.js: API, simulator, WebSocket. public/index.html: UI.

## My assumptions (say these in the walkthrough)
- Overs are numbered from 1 in the API. Only the next over is open; it locks when its first ball is bowled.
- Innings numbers keep increasing because the demo loops forever.
- "3 for the next one" means the neighbouring bucket.
- Simplified cricket: wide/no-ball is exactly 1 run, no run-outs or free hits.
- "Ask the match" covers the current innings only.

## Walkthrough questions
**How does a reconnecting fan get missed balls?** The client sends its last seq. The server first registers the socket with a queue, then reads balls with seq greater than that from the database, sends them in order, then flushes the queue, skipping duplicates. Registering first means a ball bowled during the query cannot be lost.

**How do you stop the AI inventing stats?** In Ask, the model only picks a question type; code computes every number. In commentary, the model gets one ball's facts and any output containing a digit is replaced by a template. Limit: a model could still invent a claim in words.

**What breaks first at 100,000 fans?** (Estimate, not load tested.) One Node process: broadcast loops over every socket, serialises per client, and holds all the connections in memory. Then a reconnect storm hits the database, then each client refetching /api/matches on every ball. Fixes: several instances with Redis pub/sub, serialise once, cache recent balls in memory, use the score already in the ball message. The simulator must then run on only one instance, and rate limits must move to Redis.

## Where AI was used (edit this honestly)
AI generated the first version of the code. Write here what you checked, changed, and decided yourself.
