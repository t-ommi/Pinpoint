// Optimistic route protection for Dashboard routes (design "Route protection"; Req 4.7).
//
// Proxy only checks that an Auth.js session cookie is present; it does no database work. The
// `(dashboard)` layout makes the authoritative check with `getCurrentUser()`, which also covers
// expired and signed-out Sessions whose cookie is still in the browser (Req 4.12).
//
// For requests that pass, Proxy forwards the requested path and query in a request header so the
// layout can build the same `/login?callbackUrl=` redirect. Any client-supplied value of that
// header is overwritten.
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { REQUEST_PATH_HEADER, hasSessionCookie, loginPathFor } from "@/lib/auth-paths";

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const pathAndSearch = `${pathname}${search}`;
  if (!hasSessionCookie(request.cookies.getAll().map((c) => c.name))) {
    return NextResponse.redirect(new URL(loginPathFor(pathAndSearch), request.url));
  }
  const headers = new Headers(request.headers);
  headers.set(REQUEST_PATH_HEADER, pathAndSearch);
  return NextResponse.next({ request: { headers } });
}

// Must match DASHBOARD_PATH_PREFIXES in src/lib/auth-paths.ts. Matchers must be literals.
export const config = {
  matcher: ["/projects", "/projects/:path*", "/account", "/account/:path*"],
};
