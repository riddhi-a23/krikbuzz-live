# Architecture

## Diagram

```mermaid
flowchart LR
  Fan[Fan browser / PWA] -- REST --> API[Express API]
  Fan <-- WebSocket --> Hub[WebSocket hub]
  Sim[Ball simulator, one ball per 2.5 s] --> Store
  API --> Store[(Postgres)]
  Hub --> Store
  Sim --> Hub
  API --> AI[LLM provider]
  Sim -. commentary and innings summary, async .-> AI
  Hub <-. optional Redis pub/sub .-> Hub2[Second instance]
```

One Node process runs the API, the WebSocket hub and the simulator.

**Ball path:** the simulator creates a ball, stores it with the next `seq`, broadcasts it to every connected fan, scores the over if it just ended, and only then asks the AI for a commentary line. The line arrives later as a separate `commentary` message, so the AI can never delay the live feed.

**Reconnect path:** a client connects with `?since=<last seq>`. The server registers the socket with a queue, reads the missed balls from Postgres, sends them in order, flushes any live messages that arrived meanwhile (skipping duplicates), then switches to live delivery.

## Data model

| Table | Columns | Notes |
|---|---|---|
| `users` | id, email (unique), name, hash, role | Role is `fan` or `admin` and is read on the server for every request. Passwords use scrypt with a per-user salt |
| `balls` | match_id, seq, innings, data (JSON), commentary | Primary key (match_id, seq). `data` holds over, batter, bowler, runs, extra, wicket. Only the newest 5000 are kept |
| `predictions` | match_id, user_id, innings, over, bucket, points | Primary key (match_id, user_id, innings, over) enforces one prediction per fan per over. `points` stays empty until the over is scored |
| `chat` | id, match_id, user_id, text, at | Newest 50 messages are returned |
| `summaries` | match_id, innings, highlights (JSON) | Three highlights per finished innings |

The scorecard is not stored. It is calculated from the balls of the current innings, which are kept in memory and rebuilt from the database on restart.

## Key trade-offs

- **Postgres over a document store:** the one-prediction-per-over rule and the leaderboard join are simple with a primary key and a `group by`.
- **Compute the scorecard from balls, not store totals:** one source of truth, so the score is correct to the ball and replay and reconnect cannot disagree with it. The cost is recalculating about 120 balls per ball, which is cheap.
- **AI only where wording matters:** the model reworded or classified, but never produced numbers. Ask the match picks an intent and the answer comes from code. This costs flexibility, since odd questions get a refusal, and it gains guaranteed correctness.
- **Commentary is asynchronous and rate-limited:** the free AI quota is small, so lines fall back to a factual template. The feed's one-second delivery never depends on the model.
- **Single process by default:** simple and fast to deploy on a free plan. Redis fan-out for two or more instances is implemented but untested, and the simulator must then run on one instance only.
- **In-memory rate limiting:** easy and accurate for one instance, but it would move to Redis when scaling out.
- **Keep the newest 5000 balls:** fits free database storage, at the cost that a client offline longer than about 3.5 hours cannot replay everything.
- **Predictions lock on server state:** only the next over is open, and a client cannot predict a past or far-future over.

## What breaks first at 100,000 fans

1. The single Node process: the broadcast loop, per-client serialisation and memory for open sockets.
2. Database load from a reconnect storm after a network blip.
3. Every client re-fetching the score on each ball. The score is already inside the ball message, so this fetch can be dropped.

Fixes: several instances behind a load balancer with Redis pub/sub, serialise each message once, cache recent balls in memory, and use the score inside each ball message.
