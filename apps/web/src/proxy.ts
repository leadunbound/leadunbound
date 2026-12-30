import { NextResponse, type NextRequest } from 'next/server';

/** Same-origin API access; the target is read at run time, not baked into the build. */
export function proxy(request: NextRequest) {
  const base = process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:3001';
  return NextResponse.rewrite(new URL(request.nextUrl.pathname + request.nextUrl.search, base));
}

export const config = { matcher: '/api/:path*' };
