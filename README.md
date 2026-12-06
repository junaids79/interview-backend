# AI Interview Pro API

Run `npm ci` in this repository with Node.js 24. Set `MONGO_URI` and a random `JWT_SECRET` of at least 32 bytes in `.env`. Run `npm run dev` for local development or `npm start` for a hosted service. The API listens on port 5000 by default and starts accepting requests after MongoDB and its indexes are ready.

| Setting | Use |
| --- | --- |
| `GROQ_API_KEY` | Enables Groq rubric feedback with `openai/gpt-oss-20b`. |
| `ANTHROPIC_API_KEY` | Enables Claude when Groq is absent. |
| `ANTHROPIC_MODEL` | Overrides the Claude default, `claude-haiku-4-5`. |
| `FRONTEND_ORIGINS` | Comma-separated allowed frontend origins. Defaults to `https://interview-frontend-wine.vercel.app`. Development also accepts Vite on port 5173. |
| `TRUST_PROXY_HOPS` | Number of trusted proxy hops in front of Express. The default is 0. Set it only after confirming the proxy chain for your hosting setup so the login limit uses the correct client IP. |
| `LOG_LEVEL` | Pino log level. Defaults to `info`. |

## Sessions and scoring

Access comes from an eight-hour HttpOnly cookie. Production cookies require HTTPS. Sign-out revokes the session in MongoDB. Use a same-origin API proxy for browser requests. Existing accounts and reports remain readable after signing in again.

`GET /api/interviews/practice-question` selects a question by mode. Voice Practice posts a question ID, transcript, and submission ID to `/api/interviews/voice-feedback`. The API validates provider evidence, scales the rubric result to a score out of 10, and saves one report per submission. Camera Practice uses `/api/interviews/video-feedback` for transcript-only feedback. All feedback routes share a MongoDB-backed limit of 15 evaluations per account per hour and allow one active evaluation per account. Invalid rubric output gets one retry.

`GET /api/reports` and `GET /api/interviews/history` support cursor pagination. Written interview drafts, retries, and reports already saved to MongoDB remain accessible without a provider key.

## Health and checks

Set the Render health check path to `/api/health`. SIGTERM and SIGINT stop accepting requests, drain active requests, then close MongoDB.

Run `npm audit --omit=dev` and `npm test` with a local MongoDB server. Integration tests create their own isolated databases, stub AI provider requests, and remove the databases on completion. `REPORT_TEST_MONGO_URI` can point to a different loopback MongoDB port.
