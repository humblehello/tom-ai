import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { SESSION_COOKIE, sessionCookieOptions, shouldSlideSession } from "./app/lib/session";

/**
 * Renew the signed-in cookie on each visit. The cookie is otherwise fixed
 * at the moment of Google sign-in, so a browser that is used every week
 * still logged out 30 days later.
 */
export function proxy(request: NextRequest) {
  const response = NextResponse.next();
  const session = request.cookies.get(SESSION_COOKIE)?.value;
  if (!session) return response;
  if (!shouldSlideSession(request.nextUrl.pathname, request.method)) return response;

  response.cookies.set(
    SESSION_COOKIE,
    session,
    sessionCookieOptions(request.nextUrl.protocol === "https:")
  );
  return response;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
