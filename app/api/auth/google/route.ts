import { NextRequest, NextResponse } from "next/server";
import { sessionCookieOptions } from "../../../lib/session";

const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID!;
const REDIRECT_URI = process.env.GOOGLE_REDIRECT_URI!;

const SCOPES = [
  "openid",
  "email",
  "profile",
  "https://www.googleapis.com/auth/calendar",
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/contacts",
].join(" ");

export async function GET(req: NextRequest) {
  const state = crypto.randomUUID();
  const forceConsent = req.nextUrl.searchParams.get("consent") === "1";

  const params = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    response_type: "code",
    scope: SCOPES,
    access_type: "offline",
    include_granted_scopes: "true",
    // Consent every time issues a new refresh token and can invalidate the
    // one already stored for this browser. Ask for consent only when we
    // still have no refresh token to keep.
    prompt: forceConsent ? "consent" : "select_account",
    state,
  });

  const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
  const secure = req.nextUrl.protocol === "https:";

  const response = NextResponse.redirect(authUrl);
  response.cookies.set("oauth_state", state, {
    ...sessionCookieOptions(secure),
    maxAge: 60 * 10,
  });
  if (forceConsent) {
    response.cookies.set("oauth_consent_retry", "1", {
      ...sessionCookieOptions(secure),
      maxAge: 60 * 10,
    });
  }

  return response;
}