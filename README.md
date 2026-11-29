# interview-backend

Run `npm ci` from `backend`. Set `MONGO_URI` and `JWT_SECRET` in `.env`,
then start the API with `node server.js`. The default port is 5000.

Run `npm test` with a local MongoDB server. The report integration test
creates and removes its own temporary database. Set `REPORT_TEST_MONGO_URI`
to use a local address other than `mongodb://127.0.0.1:27017`.
