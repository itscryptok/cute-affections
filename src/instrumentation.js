// Server error capture (Batch 7, Dec 18 2026): Next calls onRequestError
// for every unhandled error in a route handler / server component, so
// failures that no try/catch saw still land in the structured JSON log and
// the admin-visible recent-error ring (src/lib/monitoring.js) with the
// request id the middleware assigned. Query strings are stripped there
// (verify/reset tokens travel in URLs); nothing here can throw back into
// request handling.
export async function register() {}

export async function onRequestError(error, request, context) {
  try {
    const { logError, validRequestId } = await import('./lib/monitoring.js');
    const headers = (request && request.headers) || {};
    const headerId = typeof headers.get === 'function'
      ? headers.get('x-request-id')
      : headers['x-request-id'];
    logError('unhandled', error, {
      requestId: validRequestId(headerId),
      method: request && request.method,
      path: request && request.path,
      detail: context && context.routePath ? `route ${context.routePath}` : null,
    });
  } catch { /* monitoring must never break the request path */ }
}
