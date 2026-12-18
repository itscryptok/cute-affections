import { NextResponse } from 'next/server';
import { revokeCurrentToken } from '@/lib/auth';

// Logout (Batch 5): revokes the presented token (denylist) so it cannot be
// replayed after logout, and clears the cookie. Other sessions for the
// same account are unaffected.
export async function POST(){
  await revokeCurrentToken();
  return NextResponse.json({ok:true});
}
