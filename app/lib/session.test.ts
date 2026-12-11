import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  SESSION_MAX_AGE_SECONDS,
  googleTokenUpdate,
  keptRefreshToken,
  sessionCookieOptions,
  shouldSlideSession,
} from "./session";

describe("session cookie", () => {
  it("lasts 400 days, stays httpOnly, and is not sent on cross-site posts", () => {
    const options = sessionCookieOptions(true);
    assert.equal(options.maxAge, 60 * 60 * 24 * 400);
    assert.equal(options.maxAge, SESSION_MAX_AGE_SECONDS);
    assert.equal(options.httpOnly, true);
    assert.equal(options.secure, true);
    assert.equal(options.sameSite, "lax");
    assert.equal(options.path, "/");
    assert.equal(sessionCookieOptions(false).secure, false);
  });

  it("slides the cookie on ordinary visits and leaves sign-out and the Google callback alone", () => {
    assert.equal(shouldSlideSession("/dashboard", "GET"), true);
    assert.equal(shouldSlideSession("/api/auth/me", "GET"), true);
    assert.equal(shouldSlideSession("/api/contacts", "POST"), true);
    assert.equal(shouldSlideSession("/api/auth/signout", "POST"), false);
    assert.equal(shouldSlideSession("/api/auth/signout", "GET"), true);
    assert.equal(shouldSlideSession("/api/auth/google/callback", "GET"), false);
  });
});

describe("OAuth refresh tokens", () => {
  it("keeps the stored refresh token when Google omits one", () => {
    assert.equal(keptRefreshToken("stored-refresh", undefined), "stored-refresh");
    assert.equal(keptRefreshToken("stored-refresh", ""), "stored-refresh");
    assert.equal(keptRefreshToken("stored-refresh", null), "stored-refresh");
  });

  it("stores a new or rotated refresh token", () => {
    assert.equal(keptRefreshToken("stored-refresh", "rotated-refresh"), "rotated-refresh");
    assert.equal(keptRefreshToken(null, "first-refresh"), "first-refresh");
    assert.equal(keptRefreshToken(undefined, "  first-refresh  "), "first-refresh");
  });

  it("writes a rotated refresh token onto the Google token update and leaves it off when absent", () => {
    const now = Date.parse("2026-12-11T00:00:00.000Z");
    const rotated = googleTokenUpdate(
      { access_token: "access", expires_in: 3600, refresh_token: "rotated" },
      now
    );
    assert.equal(rotated.access_token, "access");
    assert.equal(rotated.refresh_token, "rotated");
    assert.equal(rotated.access_token_expires_at, "2026-12-11T01:00:00.000Z");

    const unchanged = googleTokenUpdate({ access_token: "access", expires_in: 3600 }, now);
    assert.equal("refresh_token" in unchanged, false);
  });
});
