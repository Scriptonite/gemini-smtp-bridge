import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { NextFunction, Request, Response, Router } from "express";
import express from "express";
import type { OAuthServerConfig } from "../types.js";

const SUPPORTED_SCOPES = ["mail:read", "mail:draft", "mail:trash"] as const;
const AUTH_CODE_TTL_SEC = 300; // 5 minutes
const CONSENT_CSRF_TTL_SEC = 600; // 10 minutes

interface SignedPayloadBase {
  typ: "dcr_client" | "auth_code" | "access_token" | "refresh_token" | "consent_csrf";
  iat: number;
  exp?: number;
}

interface DcrClientPayload extends SignedPayloadBase {
  typ: "dcr_client";
  name: string;
  uris: string[];
  auth: "none" | "client_secret_post" | "client_secret_basic";
  sh?: string; // SHA-256 hex of client_secret for confidential clients
}

interface AuthCodePayload extends SignedPayloadBase {
  typ: "auth_code";
  jti: string;
  cid: string;
  uri: string;
  cc: string; // PKCE code_challenge
  ccm: "S256";
  scp: string;
  res: string; // RFC 8707 resource audience
}

interface TokenPayload extends SignedPayloadBase {
  typ: "access_token" | "refresh_token";
  jti: string;
  fam: string; // Token family id so revoking a refresh token revokes its family
  cid: string;
  sub: string;
  scp: string;
  aud: string;
}

interface ConsentCsrfPayload extends SignedPayloadBase {
  typ: "consent_csrf";
  cid: string;
  uri: string;
  cc: string;
  ccm: "S256";
  scp: string;
  st: string;
  res: string;
}

interface PersistedOAuthState {
  revokedJtis: Record<string, number>;
  revokedFamilies: Record<string, number>;
  consumedCodes: Record<string, number>;
}

interface ResolvedClient {
  clientId: string;
  clientName: string;
  redirectUris: string[] | null; // null = static client allows any valid HTTPS/localhost redirect URI
  authMethod: "none" | "client_secret_post" | "client_secret_basic";
  secretHash?: string;
}

function b64urlEncode(buf: Buffer | string): string {
  return Buffer.from(buf).toString("base64url");
}

function b64urlDecode(str: string): Buffer {
  return Buffer.from(str, "base64url");
}

function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function sha256Base64Url(value: string): string {
  return crypto.createHash("sha256").update(value).digest("base64url");
}

function timingSafeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) {
    // Compare against dummy buffer to avoid timing leak on length mismatch
    const dummy = Buffer.alloc(bufA.length);
    crypto.timingSafeEqual(bufA, dummy);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function isValidRedirectUri(uri: string): boolean {
  try {
    const parsed = new URL(uri);
    if (parsed.hash) return false;
    if (parsed.protocol === "https:") return true;
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function normalizeResourceUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

export class SingleUserOAuthService {
  private readonly signingKey: Buffer;
  private readonly resourceUrl: string;
  private readonly baseUrl: string;
  private state: PersistedOAuthState = {
    revokedJtis: {},
    revokedFamilies: {},
    consumedCodes: {},
  };

  constructor(private readonly config: OAuthServerConfig) {
    this.baseUrl = normalizeResourceUrl(config.publicBaseUrl);
    this.resourceUrl = `${this.baseUrl}/mcp`;
    this.signingKey = crypto
      .createHash("sha256")
      .update(`gemini-smtp-bridge:${config.signingSecret}`)
      .digest();
    this.loadStateFromDisk();
  }

  private sign<T extends SignedPayloadBase>(prefix: string, payload: T): string {
    const encoded = b64urlEncode(JSON.stringify(payload));
    const sig = crypto
      .createHmac("sha256", this.signingKey)
      .update(`${prefix}.${encoded}`)
      .digest("base64url");
    return `${prefix}.${encoded}.${sig}`;
  }

  private verify<T extends SignedPayloadBase>(
    token: string,
    expectedPrefix: string,
    expectedTyp: T["typ"]
  ): T | null {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [prefix, encoded, sig] = parts;
    if (prefix !== expectedPrefix) return null;

    const expectedSig = crypto
      .createHmac("sha256", this.signingKey)
      .update(`${prefix}.${encoded}`)
      .digest("base64url");
    if (!timingSafeEqualString(sig, expectedSig)) return null;

    try {
      const payload = JSON.parse(b64urlDecode(encoded).toString("utf8")) as T;
      if (payload.typ !== expectedTyp) return null;
      const nowSec = Math.floor(Date.now() / 1000);
      if (payload.exp !== undefined && payload.exp < nowSec) return null;
      return payload;
    } catch {
      return null;
    }
  }

  private loadStateFromDisk(): void {
    const filePath = this.config.stateFilePath;
    if (!filePath) return;
    try {
      if (fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<PersistedOAuthState>;
        this.state = {
          revokedJtis: parsed.revokedJtis ?? {},
          revokedFamilies: parsed.revokedFamilies ?? {},
          consumedCodes: parsed.consumedCodes ?? {},
        };
      }
    } catch {
      // Ignore unreadable state file; continue with in-memory tracking.
    }
  }

  private persistStateToDisk(): void {
    const filePath = this.config.stateFilePath;
    if (!filePath) return;
    this.pruneState();
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, JSON.stringify(this.state), { mode: 0o600 });
    } catch {
      // Read-only container filesystems fall back gracefully to in-memory state.
    }
  }

  private pruneState(): void {
    const nowSec = Math.floor(Date.now() / 1000);
    for (const [k, exp] of Object.entries(this.state.revokedJtis)) {
      if (exp < nowSec) delete this.state.revokedJtis[k];
    }
    for (const [k, exp] of Object.entries(this.state.revokedFamilies)) {
      if (exp < nowSec) delete this.state.revokedFamilies[k];
    }
    for (const [k, exp] of Object.entries(this.state.consumedCodes)) {
      if (exp < nowSec) delete this.state.consumedCodes[k];
    }
  }

  private resolveClient(clientId: string): ResolvedClient | null {
    if (!clientId) return null;

    if (
      this.config.staticClientId &&
      timingSafeEqualString(clientId, this.config.staticClientId)
    ) {
      return {
        clientId: this.config.staticClientId,
        clientName: "Configured OAuth Client",
        redirectUris: null,
        authMethod: this.config.staticClientSecret ? "client_secret_post" : "none",
        secretHash: this.config.staticClientSecret
          ? sha256Hex(this.config.staticClientSecret)
          : undefined,
      };
    }

    if (this.config.enableDcr) {
      const dcr = this.verify<DcrClientPayload>(clientId, "mcpc1", "dcr_client");
      if (dcr) {
        return {
          clientId,
          clientName: dcr.name,
          redirectUris: dcr.uris,
          authMethod: dcr.auth,
          secretHash: dcr.sh,
        };
      }
    }

    return null;
  }

  private validateRequestedResource(requested?: string): string | null {
    if (!requested || requested.trim() === "") {
      return this.resourceUrl;
    }
    const normalized = normalizeResourceUrl(requested);
    if (normalized === this.resourceUrl || normalized === this.baseUrl) {
      return this.resourceUrl;
    }
    return null;
  }

  private normalizeScopes(rawScope?: string): string {
    if (!rawScope || rawScope.trim() === "") {
      return SUPPORTED_SCOPES.join(" ");
    }
    const requested = rawScope
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const valid = requested.filter((s) =>
      (SUPPORTED_SCOPES as readonly string[]).includes(s)
    );
    return valid.length > 0 ? valid.join(" ") : SUPPORTED_SCOPES.join(" ");
  }

  private extractClientAuth(req: Request): { clientId?: string; clientSecret?: string } {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.toLowerCase().startsWith("basic ")) {
      const decoded = Buffer.from(authHeader.slice(6).trim(), "base64").toString("utf8");
      const sep = decoded.indexOf(":");
      if (sep >= 0) {
        return {
          clientId: decodeURIComponent(decoded.slice(0, sep)),
          clientSecret: decodeURIComponent(decoded.slice(sep + 1)),
        };
      }
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    return {
      clientId: typeof body.client_id === "string" ? body.client_id : undefined,
      clientSecret: typeof body.client_secret === "string" ? body.client_secret : undefined,
    };
  }

  private renderConsentPage(params: {
    clientName: string;
    redirectHost: string;
    scope: string;
    csrfToken: string;
    errorMessage?: string;
  }): string {
    const errorHtml = params.errorMessage
      ? `<p class="err" role="alert">${escapeHtml(params.errorMessage)}</p>`
      : "";

    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Authorize Mail MCP Connector</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #e2e8f0; display: grid; place-items: center; min-height: 100vh; margin: 0; padding: 16px; }
    .card { background: #1e293b; border: 1px solid #334155; border-radius: 12px; max-width: 420px; width: 100%; padding: 24px; box-shadow: 0 10px 30px rgba(0,0,0,.35); }
    h1 { font-size: 1.2rem; margin: 0 0 8px; }
    p { font-size: 0.92rem; color: #cbd5e1; line-height: 1.45; }
    .meta { background: #0f172a; border-radius: 8px; padding: 12px; margin: 14px 0; font-size: 0.85rem; }
    .meta div { margin: 4px 0; }
    label { display: block; font-size: 0.88rem; margin: 14px 0 6px; font-weight: 600; }
    input[type=password] { width: 100%; box-sizing: border-box; padding: 10px 12px; border-radius: 8px; border: 1px solid #475569; background: #0f172a; color: #f8fafc; font-size: 0.95rem; }
    .actions { display: flex; gap: 10px; margin-top: 16px; }
    button { flex: 1; padding: 10px 14px; border-radius: 8px; border: 0; font-size: 0.95rem; font-weight: 600; cursor: pointer; }
    .approve { background: #2563eb; color: #fff; }
    .deny { background: #334155; color: #e2e8f0; }
    .err { background: #7f1d1d; color: #fecaca; padding: 10px 12px; border-radius: 8px; font-size: 0.88rem; }
  </style>
</head>
<body>
  <main class="card">
    <h1>Authorize Mail MCP Connector</h1>
    <p><strong>${escapeHtml(params.clientName)}</strong> is requesting access to read your configured IMAP mailboxes, save drafts, and (if enabled on this server) move emails to Trash. Email sending and permanent deletion are disabled.</p>
    <div class="meta">
      <div><strong>Scopes:</strong> ${escapeHtml(params.scope)}</div>
      <div><strong>Redirect host:</strong> ${escapeHtml(params.redirectHost)}</div>
    </div>
    ${errorHtml}
    <form method="POST" action="/oauth/authorize">
      <input type="hidden" name="csrf_token" value="${escapeHtml(params.csrfToken)}" />
      <label for="passphrase">Server Passphrase</label>
      <input id="passphrase" name="passphrase" type="password" autocomplete="current-password" required autofocus />
      <div class="actions">
        <button class="deny" type="submit" name="decision" value="deny">Deny</button>
        <button class="approve" type="submit" name="decision" value="approve">Authorize</button>
      </div>
    </form>
  </main>
</body>
</html>`;
  }

  public verifyBearerToken(rawToken: string): { valid: boolean; subject?: string; scope?: string } {
    if (!rawToken) return { valid: false };

    if (this.config.apiKey && timingSafeEqualString(rawToken, this.config.apiKey)) {
      return { valid: true, subject: "api-key", scope: SUPPORTED_SCOPES.join(" ") };
    }

    const payload = this.verify<TokenPayload>(rawToken, "mcpat1", "access_token");
    if (!payload) return { valid: false };

    if (normalizeResourceUrl(payload.aud) !== this.resourceUrl) {
      return { valid: false };
    }
    if (this.state.revokedJtis[payload.jti] || this.state.revokedFamilies[payload.fam]) {
      return { valid: false };
    }

    return { valid: true, subject: payload.sub, scope: payload.scp };
  }

  public requireAuthMiddleware = (req: Request, res: Response, next: NextFunction): void => {
    const authHeader = req.headers.authorization;
    const token =
      authHeader && authHeader.toLowerCase().startsWith("bearer ")
        ? authHeader.slice(7).trim()
        : "";

    const verification = this.verifyBearerToken(token);
    if (!verification.valid) {
      const metadataUrl = `${this.baseUrl}/.well-known/oauth-protected-resource/mcp`;
      res.setHeader(
        "WWW-Authenticate",
        `Bearer resource_metadata="${metadataUrl}", scope="${SUPPORTED_SCOPES.join(" ")}"`
      );
      res.status(401).json({
        error: "unauthorized",
        error_description: "Valid OAuth 2.1 Bearer token required.",
      });
      return;
    }

    next();
  };

  public createRouter(): Router {
    const router = express.Router();

    const protectedResourceMetadata = () => ({
      resource: this.resourceUrl,
      authorization_servers: [this.baseUrl],
      bearer_methods_supported: ["header"],
      scopes_supported: [...SUPPORTED_SCOPES],
    });

    const authorizationServerMetadata = () => {
      const meta: Record<string, unknown> = {
        issuer: this.baseUrl,
        authorization_endpoint: `${this.baseUrl}/oauth/authorize`,
        token_endpoint: `${this.baseUrl}/oauth/token`,
        revocation_endpoint: `${this.baseUrl}/oauth/revoke`,
        response_types_supported: ["code"],
        response_modes_supported: ["query"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        token_endpoint_auth_methods_supported: [
          "none",
          "client_secret_post",
          "client_secret_basic",
        ],
        code_challenge_methods_supported: ["S256"],
        scopes_supported: [...SUPPORTED_SCOPES],
        authorization_response_iss_parameter_supported: true,
      };
      if (this.config.enableDcr) {
        meta.registration_endpoint = `${this.baseUrl}/oauth/register`;
      }
      return meta;
    };

    // RFC 9728 Protected Resource Metadata (root and resource-path suffixed)
    router.get("/.well-known/oauth-protected-resource", (_req, res) => {
      res.json(protectedResourceMetadata());
    });
    router.get("/.well-known/oauth-protected-resource/mcp", (_req, res) => {
      res.json(protectedResourceMetadata());
    });

    // RFC 8414 & OIDC Discovery Authorization Server Metadata
    router.get("/.well-known/oauth-authorization-server", (_req, res) => {
      res.json(authorizationServerMetadata());
    });
    router.get("/.well-known/openid-configuration", (_req, res) => {
      res.json(authorizationServerMetadata());
    });

    // RFC 7591 Dynamic Client Registration
    router.post("/oauth/register", express.json(), (req, res) => {
      if (!this.config.enableDcr) {
        res.status(403).json({
          error: "access_denied",
          error_description: "Dynamic Client Registration is disabled on this server.",
        });
        return;
      }

      const body = (req.body ?? {}) as Record<string, unknown>;
      const rawUris = body.redirect_uris;
      if (!Array.isArray(rawUris) || rawUris.length === 0 || rawUris.length > 10) {
        res.status(400).json({
          error: "invalid_client_metadata",
          error_description: "redirect_uris must be a non-empty array of valid HTTPS or localhost URLs.",
        });
        return;
      }

      const redirectUris: string[] = [];
      for (const item of rawUris) {
        if (typeof item !== "string" || !isValidRedirectUri(item)) {
          res.status(400).json({
            error: "invalid_redirect_uri",
            error_description: `Invalid redirect_uri: ${String(item)}`,
          });
          return;
        }
        redirectUris.push(item);
      }

      const requestedAuth =
        typeof body.token_endpoint_auth_method === "string"
          ? body.token_endpoint_auth_method
          : "none";
      const authMethod: DcrClientPayload["auth"] =
        requestedAuth === "client_secret_post" || requestedAuth === "client_secret_basic"
          ? requestedAuth
          : "none";

      const clientName =
        typeof body.client_name === "string" && body.client_name.trim()
          ? body.client_name.trim().slice(0, 80)
          : "MCP Client";

      let clientSecret: string | undefined;
      let secretHash: string | undefined;
      if (authMethod !== "none") {
        clientSecret = crypto.randomBytes(32).toString("base64url");
        secretHash = sha256Hex(clientSecret);
      }

      const nowSec = Math.floor(Date.now() / 1000);
      const clientId = this.sign<DcrClientPayload>("mcpc1", {
        typ: "dcr_client",
        iat: nowSec,
        name: clientName,
        uris: redirectUris,
        auth: authMethod,
        sh: secretHash,
      });

      const responsePayload: Record<string, unknown> = {
        client_id: clientId,
        client_id_issued_at: nowSec,
        client_name: clientName,
        redirect_uris: redirectUris,
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: authMethod,
      };
      if (clientSecret) {
        responsePayload.client_secret = clientSecret;
        responsePayload.client_secret_expires_at = 0;
      }

      res.status(201).json(responsePayload);
    });

    // OAuth 2.1 Authorization Endpoint (GET displays consent page)
    router.get("/oauth/authorize", (req, res) => {
      const responseType = String(req.query.response_type ?? "");
      const clientId = String(req.query.client_id ?? "");
      const redirectUri = String(req.query.redirect_uri ?? "");
      const state = String(req.query.state ?? "");
      const codeChallenge = String(req.query.code_challenge ?? "");
      const codeChallengeMethod = String(req.query.code_challenge_method ?? "");
      const scope = this.normalizeScopes(
        typeof req.query.scope === "string" ? req.query.scope : undefined
      );
      const resource = this.validateRequestedResource(
        typeof req.query.resource === "string" ? req.query.resource : undefined
      );

      const client = this.resolveClient(clientId);
      if (!client) {
        res.status(400).send("Invalid or unknown client_id.");
        return;
      }
      if (!isValidRedirectUri(redirectUri)) {
        res.status(400).send("Invalid redirect_uri.");
        return;
      }
      if (client.redirectUris && !client.redirectUris.includes(redirectUri)) {
        res.status(400).send("redirect_uri does not match registered client.");
        return;
      }

      const redirectWithError = (error: string, description: string) => {
        const target = new URL(redirectUri);
        target.searchParams.set("error", error);
        target.searchParams.set("error_description", description);
        if (state) target.searchParams.set("state", state);
        target.searchParams.set("iss", this.baseUrl);
        res.redirect(302, target.toString());
      };

      if (responseType !== "code") {
        redirectWithError("unsupported_response_type", "Only response_type=code is supported.");
        return;
      }
      if (!codeChallenge || codeChallengeMethod !== "S256") {
        redirectWithError("invalid_request", "PKCE with code_challenge_method=S256 is required.");
        return;
      }
      if (!resource) {
        redirectWithError("invalid_target", "Requested resource does not match this MCP server.");
        return;
      }

      const nowSec = Math.floor(Date.now() / 1000);
      const csrfToken = this.sign<ConsentCsrfPayload>("mcpcsrf1", {
        typ: "consent_csrf",
        iat: nowSec,
        exp: nowSec + CONSENT_CSRF_TTL_SEC,
        cid: client.clientId,
        uri: redirectUri,
        cc: codeChallenge,
        ccm: "S256",
        scp: scope,
        st: state,
        res: resource,
      });

      res
        .status(200)
        .setHeader("Content-Type", "text/html; charset=utf-8")
        .setHeader("Cache-Control", "no-store")
        .setHeader("X-Frame-Options", "DENY")
        .send(
          this.renderConsentPage({
            clientName: client.clientName,
            redirectHost: new URL(redirectUri).host,
            scope,
            csrfToken,
          })
        );
    });

    // OAuth 2.1 Authorization Endpoint (POST processes approval)
    router.post("/oauth/authorize", express.urlencoded({ extended: false }), (req, res) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const csrfToken = typeof body.csrf_token === "string" ? body.csrf_token : "";
      const passphrase = typeof body.passphrase === "string" ? body.passphrase : "";
      const decision = typeof body.decision === "string" ? body.decision : "";

      const csrf = this.verify<ConsentCsrfPayload>(csrfToken, "mcpcsrf1", "consent_csrf");
      if (!csrf) {
        res.status(400).send("Authorization request expired or invalid. Please restart sign-in.");
        return;
      }

      const client = this.resolveClient(csrf.cid);
      if (!client) {
        res.status(400).send("Client no longer valid.");
        return;
      }

      const target = new URL(csrf.uri);
      if (decision !== "approve") {
        target.searchParams.set("error", "access_denied");
        target.searchParams.set("error_description", "User denied access.");
        if (csrf.st) target.searchParams.set("state", csrf.st);
        target.searchParams.set("iss", this.baseUrl);
        res.redirect(302, target.toString());
        return;
      }

      if (!timingSafeEqualString(passphrase, this.config.passphrase)) {
        res
          .status(401)
          .setHeader("Content-Type", "text/html; charset=utf-8")
          .setHeader("Cache-Control", "no-store")
          .send(
            this.renderConsentPage({
              clientName: client.clientName,
              redirectHost: target.host,
              scope: csrf.scp,
              csrfToken,
              errorMessage: "Incorrect passphrase. Please try again.",
            })
          );
        return;
      }

      const nowSec = Math.floor(Date.now() / 1000);
      const code = this.sign<AuthCodePayload>("mcpcode1", {
        typ: "auth_code",
        iat: nowSec,
        exp: nowSec + AUTH_CODE_TTL_SEC,
        jti: crypto.randomUUID(),
        cid: csrf.cid,
        uri: csrf.uri,
        cc: csrf.cc,
        ccm: "S256",
        scp: csrf.scp,
        res: csrf.res,
      });

      target.searchParams.set("code", code);
      if (csrf.st) target.searchParams.set("state", csrf.st);
      target.searchParams.set("iss", this.baseUrl);
      res.redirect(302, target.toString());
    });

    // OAuth 2.1 Token Endpoint
    router.post(
      "/oauth/token",
      express.urlencoded({ extended: false }),
      express.json(),
      (req, res) => {
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("Pragma", "no-cache");

        const body = (req.body ?? {}) as Record<string, unknown>;
        const grantType = typeof body.grant_type === "string" ? body.grant_type : "";
        const { clientId, clientSecret } = this.extractClientAuth(req);

        if (!clientId) {
          res.status(400).json({ error: "invalid_request", error_description: "Missing client_id." });
          return;
        }

        const client = this.resolveClient(clientId);
        if (!client) {
          res.status(401).json({ error: "invalid_client", error_description: "Unknown client_id." });
          return;
        }

        if (client.secretHash) {
          if (!clientSecret || !timingSafeEqualString(sha256Hex(clientSecret), client.secretHash)) {
            res
              .status(401)
              .json({ error: "invalid_client", error_description: "Invalid client_secret." });
            return;
          }
        }

        const nowSec = Math.floor(Date.now() / 1000);

        if (grantType === "authorization_code") {
          const code = typeof body.code === "string" ? body.code : "";
          const redirectUri = typeof body.redirect_uri === "string" ? body.redirect_uri : "";
          const codeVerifier = typeof body.code_verifier === "string" ? body.code_verifier : "";

          const authCode = this.verify<AuthCodePayload>(code, "mcpcode1", "auth_code");
          if (!authCode) {
            res.status(400).json({ error: "invalid_grant", error_description: "Invalid or expired code." });
            return;
          }
          if (this.state.consumedCodes[authCode.jti]) {
            res.status(400).json({ error: "invalid_grant", error_description: "Authorization code already used." });
            return;
          }
          if (!timingSafeEqualString(authCode.cid, client.clientId)) {
            res.status(400).json({ error: "invalid_grant", error_description: "Code was issued to a different client." });
            return;
          }
          if (authCode.uri !== redirectUri) {
            res.status(400).json({ error: "invalid_grant", error_description: "redirect_uri mismatch." });
            return;
          }
          if (!codeVerifier || !timingSafeEqualString(sha256Base64Url(codeVerifier), authCode.cc)) {
            res.status(400).json({ error: "invalid_grant", error_description: "PKCE code_verifier verification failed." });
            return;
          }

          // Mark code single-use
          this.state.consumedCodes[authCode.jti] = authCode.exp ?? nowSec + AUTH_CODE_TTL_SEC;
          this.persistStateToDisk();

          const requestedResource =
            typeof body.resource === "string"
              ? this.validateRequestedResource(body.resource)
              : authCode.res;
          if (!requestedResource) {
            res.status(400).json({ error: "invalid_target", error_description: "Resource mismatch." });
            return;
          }

          const familyId = crypto.randomUUID();
          const accessToken = this.sign<TokenPayload>("mcpat1", {
            typ: "access_token",
            iat: nowSec,
            exp: nowSec + this.config.accessTokenTtlSec,
            jti: crypto.randomUUID(),
            fam: familyId,
            cid: client.clientId,
            sub: "owner",
            scp: authCode.scp,
            aud: requestedResource,
          });
          const refreshToken = this.sign<TokenPayload>("mcprt1", {
            typ: "refresh_token",
            iat: nowSec,
            exp: nowSec + this.config.refreshTokenTtlSec,
            jti: crypto.randomUUID(),
            fam: familyId,
            cid: client.clientId,
            sub: "owner",
            scp: authCode.scp,
            aud: requestedResource,
          });

          res.json({
            access_token: accessToken,
            token_type: "Bearer",
            expires_in: this.config.accessTokenTtlSec,
            refresh_token: refreshToken,
            scope: authCode.scp,
          });
          return;
        }

        if (grantType === "refresh_token") {
          const refreshRaw = typeof body.refresh_token === "string" ? body.refresh_token : "";
          const refreshPayload = this.verify<TokenPayload>(refreshRaw, "mcprt1", "refresh_token");
          if (
            !refreshPayload ||
            !timingSafeEqualString(refreshPayload.cid, client.clientId) ||
            this.state.revokedJtis[refreshPayload.jti] ||
            this.state.revokedFamilies[refreshPayload.fam]
          ) {
            res.status(400).json({ error: "invalid_grant", error_description: "Invalid or revoked refresh_token." });
            return;
          }

          // Rotate refresh token
          this.state.revokedJtis[refreshPayload.jti] =
            refreshPayload.exp ?? nowSec + this.config.refreshTokenTtlSec;
          this.persistStateToDisk();

          const accessToken = this.sign<TokenPayload>("mcpat1", {
            typ: "access_token",
            iat: nowSec,
            exp: nowSec + this.config.accessTokenTtlSec,
            jti: crypto.randomUUID(),
            fam: refreshPayload.fam,
            cid: client.clientId,
            sub: refreshPayload.sub,
            scp: refreshPayload.scp,
            aud: refreshPayload.aud,
          });
          const nextRefreshToken = this.sign<TokenPayload>("mcprt1", {
            typ: "refresh_token",
            iat: nowSec,
            exp: nowSec + this.config.refreshTokenTtlSec,
            jti: crypto.randomUUID(),
            fam: refreshPayload.fam,
            cid: client.clientId,
            sub: refreshPayload.sub,
            scp: refreshPayload.scp,
            aud: refreshPayload.aud,
          });

          res.json({
            access_token: accessToken,
            token_type: "Bearer",
            expires_in: this.config.accessTokenTtlSec,
            refresh_token: nextRefreshToken,
            scope: refreshPayload.scp,
          });
          return;
        }

        res.status(400).json({
          error: "unsupported_grant_type",
          error_description: "Supported grant types: authorization_code, refresh_token.",
        });
      }
    );

    // RFC 7009 Token Revocation Endpoint (called by Gemini when unlinking app)
    router.post(
      "/oauth/revoke",
      express.urlencoded({ extended: false }),
      express.json(),
      (req, res) => {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const token = typeof body.token === "string" ? body.token : "";
        const nowSec = Math.floor(Date.now() / 1000);

        const accessPayload = this.verify<TokenPayload>(token, "mcpat1", "access_token");
        if (accessPayload) {
          this.state.revokedJtis[accessPayload.jti] =
            accessPayload.exp ?? nowSec + this.config.accessTokenTtlSec;
          this.persistStateToDisk();
        }

        const refreshPayload = this.verify<TokenPayload>(token, "mcprt1", "refresh_token");
        if (refreshPayload) {
          this.state.revokedJtis[refreshPayload.jti] =
            refreshPayload.exp ?? nowSec + this.config.refreshTokenTtlSec;
          this.state.revokedFamilies[refreshPayload.fam] =
            refreshPayload.exp ?? nowSec + this.config.refreshTokenTtlSec;
          this.persistStateToDisk();
        }

        // RFC 7009 mandates 200 OK even if token was already invalid/unknown
        res.status(200).json({ revoked: true });
      }
    );

    return router;
  }
}
