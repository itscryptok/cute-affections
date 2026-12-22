import { NextResponse } from 'next/server';

// CORS for the static frontend (separate Render static site) calling this API.
// Only allowlisted origins are reflected; credentials allowed for cookie users.
const ALLOWED_ORIGINS = new Set([
  'https://cuteyea.com',
  'https://www.cuteyea.com',
  'https://cute-affections.onrender.com',
  'https://cute-affections-web.onrender.com',
  'http://localhost:3000',
  'http://localhost:8080',
]);

function corsHeaders(origin) {
  if (!origin || !ALLOWED_ORIGINS.has(origin)) return null;
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Methods': 'GET,POST,PATCH,OPTIONS',
    'Access-Control-Allow-Headers': 'content-type,authorization,x-anon-token,x-chat-client,x-request-id,x-addy-token',
    'Access-Control-Expose-Headers': 'content-disposition,x-request-id,x-anon-token', // Batch 6 export filename; Batch 7 request id
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
}

// Security headers (Batch 5) on every API response. The API serves JSON
// only, so its CSP can be maximally strict: nothing may load or frame it.
export const SECURITY_HEADERS = {
  // HTTPS-only site/API; no includeSubDomains/preload (unknown subdomains).
  'Strict-Transport-Security': 'max-age=31536000',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'cross-origin', // static frontend is another origin by design
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
};

// Request id (Batch 7): every API request gets one (caller's valid
// x-request-id is honoured, else a fresh UUID). It is forwarded on the
// request so route handlers / onRequestError can stamp structured error
// logs with it, and echoed on the response so a user report can be matched
// to the exact log line / admin recent-errors entry.
const REQUEST_ID_RE = /^[A-Za-z0-9._-]{8,128}$/;
function requestIdFor(req) {
  const incoming = req.headers.get('x-request-id');
  if (incoming && REQUEST_ID_RE.test(incoming)) return incoming;
  try { return crypto.randomUUID(); } catch { return `req-${Date.now().toString(36)}`; }
}

export function middleware(req) {
  const headers = corsHeaders(req.headers.get('origin'));
  const requestId = requestIdFor(req);
  if (req.method === 'OPTIONS') {
    return new NextResponse(null, { status: 204, headers: { ...SECURITY_HEADERS, ...(headers || {}), 'x-request-id': requestId } });
  }
  const requestHeaders = new Headers(req.headers);
  requestHeaders.set('x-request-id', requestId);
  const res = NextResponse.next({ request: { headers: requestHeaders } });
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.headers.set(k, v);
  if (headers) for (const [k, v] of Object.entries(headers)) res.headers.set(k, v);
  res.headers.set('x-request-id', requestId);
  return res;
}

export const config = { matcher: '/api/:path*' };
