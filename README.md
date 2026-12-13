# AI Interview Analyzer API

Express and MongoDB power resumable interviews, private reports and AI feedback for the [React client](https://github.com/junaids79/interview-frontend).

## Quick start

1. Use Node.js 24 and run `npm ci`. Run `npm run test:unit` to check request handling and database diagnostics without MongoDB, secrets or an AI provider.
2. For the app, copy [.env.example](.env.example) to `.env` if you do not have one.
3. Set `MONGO_URI` for a running database and use `npm run dev`, or use the local option below. The API listens on port 5000 after MongoDB and the indexes are ready. Use `npm start` on a hosted service.

## Starting without Atlas

Run `npm run dev:local` to start a separate MongoDB instance and the API on loopback. This mode needs MongoDB Community Server. It looks for the Windows 8.0 installation or `mongod` on PATH. Set `MONGOD_PATH` to use a different executable.

Use a test account. Local MongoDB listens on `127.0.0.1:27018` without authentication and persists data under `.local-mongo/`, which Git ignores. Local accounts and reports are separate from Atlas. Press Ctrl+C to stop both processes. The command leaves `.env` and the Windows service unchanged.

## If Atlas fails to connect

For a TLS or server selection error, first confirm the cluster is running and [check the Atlas project IP access list](https://www.mongodb.com/docs/atlas/troubleshoot-connection/). If this computer's current public IP is missing, add only that address, wait for the entry to become active and retry `node server.js`. Check outbound connectivity on port 27017 if the issue continues. Keep TLS verification enabled.

After startup, check [the local health endpoint](http://127.0.0.1:5000/api/health) for `{"status":"ready"}`. The default startup command always uses `MONGO_URI` and never switches databases automatically.

## Settings

| Setting | Use |
| --- | --- |
| `GROQ_API_KEY` | Enables Groq rubric feedback with `openai/gpt-oss-20b`. |
| `ANTHROPIC_API_KEY` | Enables Claude when Groq is absent. |
| `ANTHROPIC_MODEL` | Overrides the Claude default, `claude-haiku-4-5`. |
| `FRONTEND_ORIGINS` | Comma-separated allowed frontend origins. Defaults to `https://interview-frontend-wine.vercel.app`. Development also accepts Vite on port 5173. |
| `TRUST_PROXY_HOPS` | Number of trusted proxy hops in front of Express. The default is 0. Set it only after confirming the proxy chain for your hosting setup so the login limit uses the correct client IP. |
| `LOG_LEVEL` | Pino log level. Defaults to `info`. |

## Recruiter demo

`POST /api/auth/demo` creates an isolated 30-minute session. No shared credentials or permanent user record are needed. The server assigns a fresh owner ID and [seeds examples](services/demo.js) for reports, interview history and progress. Only the server-side session determines demo access. The endpoint uses its own IP rate limit and rejects attempts to replace a signed-in session.

Drafts, submissions and retries use the same owner checks as personal accounts. All three live feedback routes reject demo requests. Sample rubric results have a `demo` provider label. Logout revokes access immediately. MongoDB TTL indexes remove demo data in the background after the session deadline. Personal records have no demo expiry. See the [integration tests](test/demo.test.js).

## Sessions and scoring

The [session service](services/authSession.js) creates a random 32-byte token for each login. The browser receives an HttpOnly, SameSite=Lax cookie scoped to `/api`. MongoDB stores its SHA-256 digest as the session ID, alongside the owner, demo flag and expiry. Each authenticated request checks the expiry. Sign-out deletes the session immediately.

Personal sessions last eight hours. Production cookies require HTTPS. Use a same-origin API proxy for browser requests. When upgrading from JWT, users sign in again to access their existing accounts and reports. The app no longer reads `JWT_SECRET`.

`GET /api/interviews/practice-question` selects a question by mode. Voice Practice posts a question ID, transcript, and submission ID to `/api/interviews/voice-feedback`. The API validates provider evidence, scales the rubric result to a score out of 10, and saves one report per submission. Camera Practice uses `/api/interviews/video-feedback` for transcript-only feedback. All feedback routes share a MongoDB-backed limit of 15 evaluations per account per hour and allow one active evaluation per account. Invalid rubric output gets one retry.

`GET /api/reports` and `GET /api/interviews/history` support cursor pagination. Written interview drafts, retries, and reports already saved to MongoDB remain accessible without a provider key.

## Debugging a request

Every response includes a server-generated `X-Request-ID`. If a request fails with HTTP 500, match the `requestId` in the JSON response to the same field in the API logs. The completion record includes the method, route template, status, duration and available error type or code. It omits raw URLs, query strings, headers, request bodies, error messages and stack traces.

`GET /api/health` returns an uncached 200 when MongoDB responds to a ping. A disconnected database or a failed ping returns 503. The ping has a 1.5 second timeout. SIGTERM and SIGINT stop new requests, drain active requests, then close MongoDB.

## Render deployment

The existing Render service deploys from `portfolio-release`. After testing a change on `main`, merge it into `portfolio-release` and verify the live service. New services created with [render.yaml](render.yaml) use `main` and the free plan. Enter the database URI during [Blueprint creation](https://render.com/docs/blueprint-spec). Add one provider key in the Render dashboard to enable feedback for personal accounts.

Set the exact frontend origin, update the Vercel API rewrite to target this service, and check `/api/health` through the frontend. With zero trusted hops a reverse proxy can put users in the same IP login bucket. Confirm which proxies overwrite forwarding headers and whether any shorter route reaches the service before changing [Express proxy trust](https://expressjs.com/en/guide/behind-proxies/).

## Verification

- `npm run test:unit` covers configuration diagnostics and [HTTP behavior](test/http.test.js), including a simulated database failure.
- `npm test` includes the unit tests and the MongoDB integration suite. Tests create and remove isolated databases, stub provider calls and exercise authentication, quotas, ownership, pagination, draft conflicts and retries. Use a local MongoDB server on port 27017 or set `REPORT_TEST_MONGO_URI` to another loopback address.
- [CI](.github/workflows/ci.yml) starts MongoDB and runs the full suite and a production dependency audit. [CodeQL](.github/workflows/codeql.yml) scans JavaScript and [Dependabot](.github/dependabot.yml) checks npm and GitHub Actions weekly.
