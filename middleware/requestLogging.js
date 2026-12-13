const { randomUUID } = require('node:crypto');
const pinoHttp = require('pino-http');

// Only include the registered route template. URLs can contain question text,
// pagination cursors and private report identifiers.
function completion(req, res, { responseTime }) {
  const prefix = res.locals.routePrefix || '';
  const route = req.route ? prefix + req.route.path : prefix || 'unmatched';
  return {
    method: req.method, route, status: res.statusCode, responseTime,
    ...res.locals.failure,
  };
}

function requestLogging(logger) {
  return pinoHttp({
    logger,
    quietReqLogger: true,
    quietResLogger: true,
    customAttributeKeys: { reqId: 'requestId' },
    genReqId(_req, res) {
      const id = randomUUID();
      res.setHeader('X-Request-ID', id);
      return id;
    },
    customSuccessObject: completion,
    customErrorObject: (req, res, _error, fields) => completion(req, res, fields),
    customLogLevel(_req, res, error) {
      if (error || res.statusCode === 500) return 'error';
      return res.statusCode >= 500 ? 'warn' : 'info';
    },
  });
}

module.exports = requestLogging;
