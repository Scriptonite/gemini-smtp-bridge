import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { AppConfig, MailboxAccountConfig } from "./types.js";

const RawAccountSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-zA-Z0-9._-]+$/, "Account id must use letters, numbers, '.', '_', or '-'"),
  label: z.string().trim().min(1).optional(),
  cpanelAccount: z.string().trim().min(1).optional(),
  email: z.string().trim().email(),
  displayName: z.string().trim().min(1).optional(),
  username: z.string().trim().min(1).optional(),
  password: z.string().min(1, "Mailbox password is required"),
  host: z.string().trim().min(1).optional(),
  port: z.number().int().min(1).max(65535).optional(),
  secure: z.boolean().optional(),
  tlsServername: z.string().trim().min(1).optional(),
  rejectUnauthorized: z.boolean().optional(),
  draftsFolder: z.string().trim().min(1).optional(),
  trashFolder: z.string().trim().min(1).optional(),
});

const RawAccountsArraySchema = z.array(RawAccountSchema).min(1, "At least one mailbox account must be configured");

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === "") return fallback;
  const normalized = value.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return fallback;
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value || value.trim() === "") return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function normalizeBaseUrl(rawUrl: string): string {
  return rawUrl.trim().replace(/\/+$/, "");
}

export function loadMailboxAccounts(env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): MailboxAccountConfig[] {
  const defaultHost = env.IMAP_DEFAULT_HOST?.trim();
  const defaultPort = parsePositiveInt(env.IMAP_DEFAULT_PORT, 993);
  const defaultSecure = parseBoolean(env.IMAP_DEFAULT_SECURE, true);
  const defaultTlsServername = env.IMAP_TLS_SERVERNAME?.trim() || undefined;
  const defaultRejectUnauthorized = parseBoolean(env.IMAP_TLS_REJECT_UNAUTHORIZED, true);

  let rawJsonText: string | undefined;
  let sourceDescription = "";

  if (env.MAIL_ACCOUNTS_JSON && env.MAIL_ACCOUNTS_JSON.trim() !== "") {
    rawJsonText = env.MAIL_ACCOUNTS_JSON;
    sourceDescription = "MAIL_ACCOUNTS_JSON";
  } else {
    const filePath = path.resolve(cwd, env.MAIL_ACCOUNTS_FILE?.trim() || "./accounts.json");
    if (fs.existsSync(filePath)) {
      rawJsonText = fs.readFileSync(filePath, "utf8");
      sourceDescription = filePath;
    }
  }

  if (!rawJsonText) {
    throw new Error(
      "No mailbox accounts configured. Copy accounts.example.json to accounts.json (or set MAIL_ACCOUNTS_JSON / MAIL_ACCOUNTS_FILE)."
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawJsonText);
  } catch (err) {
    throw new Error(`Invalid JSON in ${sourceDescription}: ${(err as Error).message}`);
  }

  const validated = RawAccountsArraySchema.parse(parsedJson);
  const seenIds = new Set<string>();

  return validated.map((item) => {
    const normalizedId = item.id.toLowerCase();
    if (seenIds.has(normalizedId)) {
      throw new Error(`Duplicate mailbox account id "${item.id}" in ${sourceDescription}`);
    }
    seenIds.add(normalizedId);

    const host = item.host ?? defaultHost;
    if (!host) {
      throw new Error(
        `Account "${item.id}" has no IMAP host and IMAP_DEFAULT_HOST is not set.`
      );
    }

    return {
      id: item.id,
      label: item.label ?? item.email,
      cpanelAccount: item.cpanelAccount,
      email: item.email,
      displayName: item.displayName,
      username: item.username ?? item.email,
      password: item.password,
      host,
      port: item.port ?? defaultPort,
      secure: item.secure ?? defaultSecure,
      tlsServername: item.tlsServername ?? defaultTlsServername,
      rejectUnauthorized: item.rejectUnauthorized ?? defaultRejectUnauthorized,
      draftsFolder: item.draftsFolder,
      trashFolder: item.trashFolder,
    };
  });
}

export function loadAppConfig(
  env: NodeJS.ProcessEnv = process.env,
  options: { requireHttpAuth?: boolean; cwd?: string } = {}
): AppConfig {
  const cwd = options.cwd ?? process.cwd();
  const requireHttpAuth = options.requireHttpAuth ?? true;
  const port = parsePositiveInt(env.PORT, 3000);
  const host = env.HOST?.trim() || "0.0.0.0";
  const publicBaseUrl = normalizeBaseUrl(env.PUBLIC_BASE_URL || `http://localhost:${port}`);

  const signingSecret = env.OAUTH_SIGNING_SECRET?.trim() || "";
  const passphrase = env.MCP_AUTH_PASSPHRASE?.trim() || "";
  const apiKey = env.MCP_API_KEY?.trim() || undefined;

  if (requireHttpAuth) {
    if (signingSecret.length < 24 || signingSecret.startsWith("change-me")) {
      throw new Error(
        "OAUTH_SIGNING_SECRET must be set to a strong random string (at least 24 characters) in HTTP mode."
      );
    }
    if (passphrase.length < 8 || passphrase.startsWith("change-me")) {
      throw new Error(
        "MCP_AUTH_PASSPHRASE must be set to a strong passphrase (at least 8 characters) in HTTP mode."
      );
    }
  }

  const accounts = loadMailboxAccounts(env, cwd);

  return {
    port,
    host,
    accounts,
    imap: {
      connectTimeoutMs: parsePositiveInt(env.IMAP_CONNECT_TIMEOUT_MS, 12_000),
      commandTimeoutMs: parsePositiveInt(env.IMAP_COMMAND_TIMEOUT_MS, 20_000),
      maxConcurrentAccounts: parsePositiveInt(env.IMAP_MAX_CONCURRENCY, 5),
      allowTrash: parseBoolean(env.ALLOW_TRASH, false),
    },
    oauth: {
      publicBaseUrl,
      signingSecret,
      passphrase,
      staticClientId: env.OAUTH_CLIENT_ID?.trim() || undefined,
      staticClientSecret: env.OAUTH_CLIENT_SECRET?.trim() || undefined,
      enableDcr: parseBoolean(env.OAUTH_ENABLE_DCR, true),
      apiKey,
      accessTokenTtlSec: parsePositiveInt(env.OAUTH_ACCESS_TOKEN_TTL_SEC, 3600),
      refreshTokenTtlSec: parsePositiveInt(env.OAUTH_REFRESH_TOKEN_TTL_SEC, 2_592_000),
      stateFilePath: env.OAUTH_STATE_FILE?.trim() || path.resolve(cwd, ".data/oauth-state.json"),
    },
  };
}
