import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { SingleUserOAuthService } from "../src/auth/oauth.js";

function makeTempStateFile(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-oauth-test-"));
  return path.join(dir, "oauth-state.json");
}

function makeApp(overrides?: Partial<ConstructorParameters<typeof SingleUserOAuthService>[0]>) {
  const service = new SingleUserOAuthService({
    publicBaseUrl: "https://mcp.example.com",
    signingSecret: "a".repeat(64),
    passphrase: "correct-horse-battery-staple",
    enableDcr: true,
    accessTokenTtlSec: 3600,
    refreshTokenTtlSec: 86400,
    stateFilePath: makeTempStateFile(),
    ...overrides,
  });

  const app = express();
  app.use(service.createRouter());
  app.get("/protected", service.requireAuthMiddleware, (_req, res) => {
    res.json({ ok: true });
  });
  return { app, service };
}

describe("SingleUserOAuthService (OAuth 2.1 + PKCE + DCR + Revoke)", () => {
  it("exposes RFC 9728 and RFC 8414 discovery metadata", async () => {
    const { app } = makeApp();

    const prm = await request(app).get("/.well-known/oauth-protected-resource/mcp");
    expect(prm.status).toBe(200);
    expect(prm.body.resource).toBe("https://mcp.example.com/mcp");
    expect(prm.body.authorization_servers).toEqual(["https://mcp.example.com"]);

    const asm = await request(app).get("/.well-known/oauth-authorization-server");
    expect(asm.status).toBe(200);
    expect(asm.body.issuer).toBe("https://mcp.example.com");
    expect(asm.body.code_challenge_methods_supported).toEqual(["S256"]);
    expect(asm.body.registration_endpoint).toBe("https://mcp.example.com/oauth/register");
    expect(asm.body.revocation_endpoint).toBe("https://mcp.example.com/oauth/revoke");
  });

  it("completes full DCR -> PKCE S256 consent -> token -> refresh -> revoke lifecycle", async () => {
    const { app } = makeApp();
    const redirectUri = "https://oauth-redirect.googleusercontent.com/r/gemini";

    // 1. Dynamic Client Registration
    const reg = await request(app)
      .post("/oauth/register")
      .send({
        client_name: "Gemini Custom App",
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: "none",
      });
    expect(reg.status).toBe(201);
    const clientId = reg.body.client_id as string;
    expect(clientId).toMatch(/^mcpc1\./);

    // 2. PKCE challenge
    const codeVerifier = crypto.randomBytes(32).toString("base64url");
    const codeChallenge = crypto.createHash("sha256").update(codeVerifier).digest("base64url");

    // 3. GET /oauth/authorize displays consent HTML with CSRF token
    const consent = await request(app)
      .get("/oauth/authorize")
      .query({
        response_type: "code",
        client_id: clientId,
        redirect_uri: redirectUri,
        state: "state-xyz",
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
        resource: "https://mcp.example.com/mcp",
      });
    expect(consent.status).toBe(200);
    const csrfMatch = consent.text.match(/name="csrf_token" value="([^"]+)"/);
    expect(csrfMatch).not.toBeNull();
    const csrfToken = csrfMatch![1];

    // 4. Wrong passphrase is rejected with 401
    const badLogin = await request(app)
      .post("/oauth/authorize")
      .type("form")
      .send({
        csrf_token: csrfToken,
        passphrase: "wrong-password",
        decision: "approve",
      });
    expect(badLogin.status).toBe(401);

    // 5. Correct passphrase redirects with authorization code, state, and iss
    const approved = await request(app)
      .post("/oauth/authorize")
      .type("form")
      .send({
        csrf_token: csrfToken,
        passphrase: "correct-horse-battery-staple",
        decision: "approve",
      });
    expect(approved.status).toBe(302);
    const callbackUrl = new URL(approved.headers.location);
    expect(callbackUrl.origin + callbackUrl.pathname).toBe(redirectUri);
    expect(callbackUrl.searchParams.get("state")).toBe("state-xyz");
    expect(callbackUrl.searchParams.get("iss")).toBe("https://mcp.example.com");
    const authCode = callbackUrl.searchParams.get("code")!;
    expect(authCode).toMatch(/^mcpcode1\./);

    // 6. Wrong PKCE verifier fails
    const badPkce = await request(app)
      .post("/oauth/token")
      .type("form")
      .send({
        grant_type: "authorization_code",
        client_id: clientId,
        code: authCode,
        redirect_uri: redirectUri,
        code_verifier: "wrong-verifier",
      });
    expect(badPkce.status).toBe(400);

    // 7. Valid PKCE exchange returns access + refresh token
    const tokenRes = await request(app)
      .post("/oauth/token")
      .type("form")
      .send({
        grant_type: "authorization_code",
        client_id: clientId,
        code: authCode,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier,
      });
    expect(tokenRes.status).toBe(200);
    const accessToken = tokenRes.body.access_token as string;
    const refreshToken = tokenRes.body.refresh_token as string;
    expect(accessToken).toMatch(/^mcpat1\./);
    expect(refreshToken).toMatch(/^mcprt1\./);

    // 8. Authorization code replay is rejected
    const replay = await request(app)
      .post("/oauth/token")
      .type("form")
      .send({
        grant_type: "authorization_code",
        client_id: clientId,
        code: authCode,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier,
      });
    expect(replay.status).toBe(400);

    // 9. Access token works on protected endpoint
    const authed = await request(app)
      .get("/protected")
      .set("Authorization", `Bearer ${accessToken}`);
    expect(authed.status).toBe(200);

    // 10. Refresh token rotates tokens
    const refreshed = await request(app)
      .post("/oauth/token")
      .type("form")
      .send({
        grant_type: "refresh_token",
        client_id: clientId,
        refresh_token: refreshToken,
      });
    expect(refreshed.status).toBe(200);
    const rotatedAccess = refreshed.body.access_token as string;
    const rotatedRefresh = refreshed.body.refresh_token as string;
    expect(rotatedAccess).not.toBe(accessToken);

    // 11. Revoking refresh token invalidates its token family immediately
    const revokeRes = await request(app)
      .post("/oauth/revoke")
      .type("form")
      .send({ token: rotatedRefresh });
    expect(revokeRes.status).toBe(200);

    const afterRevoke = await request(app)
      .get("/protected")
      .set("Authorization", `Bearer ${rotatedAccess}`);
    expect(afterRevoke.status).toBe(401);
  });

  it("supports static client credentials with DCR disabled", async () => {
    const { app } = makeApp({
      enableDcr: false,
      staticClientId: "gemini-static-client",
      staticClientSecret: "gemini-static-secret",
    });

    const asm = await request(app).get("/.well-known/oauth-authorization-server");
    expect(asm.body.registration_endpoint).toBeUndefined();

    const reg = await request(app)
      .post("/oauth/register")
      .send({ redirect_uris: ["https://example.com/cb"] });
    expect(reg.status).toBe(403);
  });
});
