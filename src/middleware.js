import { NextResponse } from 'next/server';

// CORS for the static frontend (separate Render static site) calling this API.
// Only allowlisted origins are reflected; credentials allowed for cookie users.
const ALLOWED_ORIGINS = new Set([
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
    'Access-Control-Allow-Headers': 'content-type,authorization,x-anon-token',
    'Access-Control-Expose-Headers': 'content-disposition', // Batch 6 export filename
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
}

// Security headers (Batch 5) on every API response. The API serves JSON
// only, so its CSP can be maximally strict: nothing may load or frame it.
export const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'cross-origin', // static frontend is another origin by design
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
};

export function middleware(req) {
  const headers = corsHeaders(req.headers.get('origin'));
  if (req.method === 'OPTIONS') {
    return new NextResponse(null, { status: 204, headers: { ...SECURITY_HEADERS, ...(headers || {}) } });
  }
  const res = NextResponse.next();
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.headers.set(k, v);
  if (headers) for (const [k, v] of Object.entries(headers)) res.headers.set(k, v);
  return res;
}

export const config = { matcher: '/api/:path*' };
