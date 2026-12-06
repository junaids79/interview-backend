# interview-backend

Run `npm ci` from `backend`. Set `MONGO_URI` and `JWT_SECRET` in `.env`,
then use `npm run dev` to restart the API automatically when backend files
change. Use `npm start` to run without watch mode. The default port is 5000.

For a hosted deployment, use `npm ci` to build and `npm start` to run.
Set the service health check path to `/api/health`. It returns HTTP 200
when MongoDB is connected and HTTP 503 while the API is unavailable.

For Groq rubric feedback, add `GROQ_API_KEY` to the backend environment and
restart the API. It uses `openai/gpt-oss-20b`, which is available on Groq's Free
plan subject to usage limits. When only `ANTHROPIC_API_KEY` is configured, the
API uses Claude. Set `ANTHROPIC_MODEL` to override the Claude default
`claude-haiku-4-5`. Completed interviews and saved retries are available
without a provider key.

Run `npm test` with a local MongoDB server. The report and interview integration test
creates and removes its own temporary database. Set `REPORT_TEST_MONGO_URI`
to use a local address other than `mongodb://127.0.0.1:27017`.

The [backend CI workflow](.github/workflows/ci.yml) runs the same suite on pull
requests and pushes to `main` and `portfolio-release`. It starts MongoDB 8.0 for
the job and uses mocked provider responses. The suite needs no deployment secrets
or live AI calls.
