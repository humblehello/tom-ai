/**
 * Humble Hello's signed-in session is the httpOnly cookie `tom_session`.
 * Its value is the tom_users id. Supabase Auth is not involved.
 *
 * Chrome drops a cookie 400 days after it was set. We use that ceiling and
 * slide it forward on later visits, so an open browser stays signed in.
 * The cookie stays httpOnly, Secure on https, and SameSite=Lax. JavaScript
 * cannot read it, and it is not sent on cross-site POSTs.
 */

export const SESSION_COOKIE = "tom_session";

/** 400 days, in seconds. Chrome will not keep a cookie longer than this. */
export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 400;

export type SessionCookieOptions = {
  httpOnly: true;
  secure: boolean;
  sameSite: "lax";
  path: "/";
  maxAge: number;
};

export function sessionCookieOptions(secure: boolean): SessionCookieOptions {
  return {
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  };
}

/** True when this request should push the session cookie's expiry forward. */
export function shouldSlideSession(pathname: string, method: string): boolean {
  if (method === "POST" && pathname === "/api/auth/signout") return false;
  // The callback sets the cookie itself. Sliding here could write the old id
  // onto the same response as a new sign-in.
  if (pathname === "/api/auth/google/callback") return false;
  return true;
}

/**
 * Keep a stored OAuth refresh token when the provider omits one.
 * A new token, including a rotated one, replaces the stored token.
 */
export function keptRefreshToken(
  existing: string | null | undefined,
  incoming: string | null | undefined
): string | null {
  const next = typeof incoming === "string" ? incoming.trim() : "";
  if (next) return next;
  const prev = typeof existing === "string" ? existing.trim() : "";
  return prev || null;
}

export function googleTokenUpdate(
  tokens: { access_token: string; expires_in?: number; refresh_token?: string | null },
  now: number = Date.now()
): { access_token: string; access_token_expires_at: string; updated_at: string; refresh_token?: string } {
  const expiresIn = typeof tokens.expires_in === "number" && tokens.expires_in > 0 ? tokens.expires_in : 3600;
  const update: {
    access_token: string;
    access_token_expires_at: string;
    updated_at: string;
    refresh_token?: string;
  } = {
    access_token: tokens.access_token,
    access_token_expires_at: new Date(now + expiresIn * 1000).toISOString(),
    updated_at: new Date(now).toISOString(),
  };
  const rotated = keptRefreshToken(null, tokens.refresh_token);
  if (rotated) update.refresh_token = rotated;
  return update;
}
