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
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
}

export function middleware(req) {
  const headers = corsHeaders(req.headers.get('origin'));
  if (req.method === 'OPTIONS') {
    return new NextResponse(null, { status: 204, headers: headers || {} });
  }
  const res = NextResponse.next();
  if (headers) for (const [k, v] of Object.entries(headers)) res.headers.set(k, v);
  return res;
}

export const config = { matcher: '/api/:path*' };
