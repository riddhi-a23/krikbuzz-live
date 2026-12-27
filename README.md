# Krikbuzz Live

A real-time cricket match centre: live scoreboard, ball-by-ball feed, over predictions with a leaderboard, fan chat and "Ask the match", with AI commentary, moderation and innings summaries.

**Live:** https://krikbuzz-live-ilwu.onrender.com (always-live demo match with id `demo`)

## Features

| Requirement | How it is done |
|---|---|
| M1 Auth and roles | Sign up and log in with scrypt-hashed passwords and signed bearer tokens. The role is read from the database on every request, so `/simulate` is admin only. Signup always creates a fan. The admin is created from `ADMIN_EMAIL` and `ADMIN_PASSWORD` |
| M2 Live feed | Every delivery is stored with an increasing `seq`. The scorecard is calculated from stored balls. Overs count legal balls only, so wides and no-balls are not counted |
| M3 Realtime | WebSocket fan-out to every client. A reconnecting client sends its last `seq` and receives every missed ball in order before live ones |
| M4 Predictions | Only the next over is open and it locks when its first ball is bowled. A database primary key allows one prediction per fan per over. Scored when the over ends: 10 points for the right bucket, 3 for the neighbouring one |
| M5 Fan chat | Realtime chat, 5 messages per 10 seconds per user (HTTP 429), moderation that returns 422 |
| M6 AI | Ball commentary (never blocks the feed) and "Ask the match" that answers only from stored data |
| M7 Product quality | Mobile-first UI, loading, empty and error states, labelled inputs, live regions, keyboard focus styles |
| G2 | AI innings summary with 3 highlights when an innings ends |
| Bonus | Installable PWA with a service worker, so the last scorecard opens offline. Wicket notifications while the app is open in the background |
| G1 | Redis pub/sub code is included. See "Limits" for its status |

## Architecture

- `core.js`: pure cricket rules (scorecard, buckets, points, ball simulator). No database or network.
- `ai.js`: commentary, moderation, Ask the match, innings summary, all with guardrails.
- `db.js`: Postgres (`DATABASE_URL`), or embedded PGlite for local development.
- `server.js`: REST API, WebSocket hub, simulator loop.
- `public/`: web client, service worker and manifest.
- `unit.test.js` and `contract.js`: tests.

The simulator produces a ball about every 2.5 seconds, forever. Innings numbers keep increasing, and a new innings starts after 10 wickets or 20 overs.

## API contract

`GET /api/health` · `POST /api/auth/signup` · `POST /api/auth/login` · `GET /api/matches` · `GET /api/matches/:id/balls?since=<seq>` · WebSocket `/ws?matchId=<id>&since=<seq>` · `POST /api/matches/:id/predictions` · `GET /api/matches/:id/leaderboard` · `POST /api/matches/:id/chat` · `POST /api/matches/:id/ask` · `POST /api/matches/:id/simulate` (admin) · also `GET /api/matches/:id/chat` and `GET /api/matches/:id/summary`.

## Run locally (Node 20+)

```
npm install
npm test
JWT_SECRET=dev node server.js        # http://localhost:3000
npm run contract                     # in a second terminal
```

PowerShell: `$env:JWT_SECRET="dev"; node server.js`. Without `DATABASE_URL`, data is kept in `./data`. Run the contract test against a deployment with `BASE=https://your-url npm run contract`.

| Variable | Purpose |
|---|---|
| `JWT_SECRET` | Required. Signs tokens |
| `DATABASE_URL` | Postgres connection string (Supabase session pooler) |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Creates or updates the admin account |
| `LLM_KEY`, `LLM_MODEL`, `LLM_URL` | Any OpenAI-compatible provider. Defaults to Groq's URL. Without a key the app uses fallbacks |
| `TICK_MS` | Milliseconds between simulated balls (default 2500) |
| `REDIS_URL`, `SIMULATOR=off` | Optional multi-instance mode (see Limits) |

## Deployment

Render (free web service, Singapore) with Supabase Postgres (session pooler). An uptime monitor calls `/api/health` every 5 minutes so the free service does not sleep. The database keeps only the newest 5000 balls to stay inside free storage.

## Key decisions

- **Reconnect without gaps:** the socket is registered with a queue first, then missed balls are read from the database and sent in order, then queued live messages are flushed, skipping duplicates. A ball bowled during the replay query cannot be lost.
- **Server-side truth:** the role comes from the database, predictions lock on server state, and double predictions are blocked by a primary key, so concurrent requests cannot beat the check.
- **Live feed never waits for AI:** the ball is stored and broadcast first. Commentary arrives later as a separate message.
- **Assumptions:** overs are numbered from 1. "3 for the next one" means the neighbouring bucket. A wide or no-ball is 1 run. Ask the match covers the current innings.

## AI use

### Where AI is used inside the product, and the guardrails

- **Ball commentary:** the model sees only that ball's JSON. Output containing digits or more than one line is discarded and replaced with a factual template. Calls are throttled (one every 20 seconds, 50 a day) to protect the free quota and are made only while someone is watching.
- **Ask the match:** the model never writes the answer. It only chooses a question type, and the answer is built in code from stored balls. Unknown or predictive questions are refused. Keyword rules answer first, so most questions use no AI at all.
- **Moderation:** a word filter runs first, then the model returns ALLOW or BLOCK. If the model is unavailable, the word filter still blocks.
- **Innings summary:** the three highlights are computed from the data. The model may only reword them, and if any number changes, the plain facts are used.

### Where AI is deliberately not used

Scoring, the scorecard, run rate, predictions and points, authentication, roles, rate limiting, sequencing and replay are all plain deterministic code, because they must be exactly right.

### How the code was built

I used Claude (Anthropic) as my coding assistant to generate the first version of the code and to guide deployment. I then ran the unit tests and the contract test locally and against the live link, including the 50-client realtime check and reconnect replay. I also checked the admin role and `/api/matches/:id/simulate` against the live service, tested the offline PWA on my phone, and cleaned test data from the live database. I read through the code to understand the reconnect logic, the prediction locking and the AI guardrails so I can explain them.

## Tests

- `npm test`: unit tests for scoring, legal-ball counting, innings end and Ask the match.
- `npm run contract`: health, auth, role check, predictions and double prediction, moderation 422, rate limit 429, Ask, leaderboard, 50 WebSocket clients with a spread check, and reconnect replay.

## Limits

- **AI quota:** free-tier quotas are small, so commentary mixes model-written lines with template lines, and the model can occasionally misspell a name. Moderation and Ask have non-AI fallbacks.
- **Wicket alerts** work while the app is open in the background. There is no server-side web push, so a fully closed app is not notified.
- **G1 (Redis):** implemented, but not tested with a running Redis and not deployed, because the free hosting plan cannot run two instances. In that mode one instance runs the simulator and followers keep their own copy of the live innings.
- **At 100,000 fans** the first things to break would be the single Node process (broadcast loop and open sockets), then database load from reconnect storms, then the clients that re-fetch the score on every ball. Fixes: several instances with Redis, serialising each message once, caching recent balls in memory, and using the score inside each ball message.
- Rate limits are kept in memory per instance. They would move to Redis when scaling out.
- Replay covers the newest 5000 balls.


## Test logins

- Fan: fan1@example.com / fan1@example.com
- Admin: email and password are shared with the evaluators on request (not stored in the repo).
- Also see `.env.example` for the environment variables. Never commit a real `.env`. 


## Test logins
- Fan: fan1@example.com / fan1@example.com
- Admin (demo only, can trigger extra simulated balls): admin@krikbuzz.demo / getlost123@