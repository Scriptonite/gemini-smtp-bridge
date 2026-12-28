import { describe, expect, it } from "vitest";
import { loadAppConfig, loadMailboxAccounts } from "../src/config.js";

describe("config loading", () => {
  const sampleAccountsJson = JSON.stringify([
    {
      id: "primary",
      label: "Primary Business",
      cpanelAccount: "cpanel-1",
      email: "me@example.com",
      displayName: "Owner",
      password: "secret-password-1",
    },
    {
      id: "brand2",
      cpanelAccount: "cpanel-2",
      email: "me@example.com",
      password: "secret-password-2",
      port: 1993,
      draftsFolder: "INBOX.Drafts",
    },
  ]);

  it("inherits shared cPanel IMAP defaults and supports per-account overrides", () => {
    const accounts = loadMailboxAccounts({
      IMAP_DEFAULT_HOST: "mail.example.com",
      IMAP_DEFAULT_PORT: "993",
      IMAP_DEFAULT_SECURE: "true",
      MAIL_ACCOUNTS_JSON: sampleAccountsJson,
    });

    expect(accounts).toHaveLength(2);
    expect(accounts[0]).toMatchObject({
      id: "primary",
      label: "Primary Business",
      cpanelAccount: "cpanel-1",
      email: "me@example.com",
      username: "me@example.com",
      host: "mail.example.com",
      port: 993,
      secure: true,
      rejectUnauthorized: true,
    });

    expect(accounts[1]).toMatchObject({
      id: "brand2",
      label: "me@example.com",
      cpanelAccount: "cpanel-2",
      host: "mail.example.com",
      port: 1993,
      draftsFolder: "INBOX.Drafts",
    });
  });

  it("rejects duplicate account IDs case-insensitively", () => {
    const duplicateJson = JSON.stringify([
      { id: "Primary", email: "me@example.com", password: "pw1", host: "mail.example.com" },
      { id: "primary", email: "me@example.com", password: "pw2", host: "mail.example.com" },
    ]);

    expect(() =>
      loadMailboxAccounts({ MAIL_ACCOUNTS_JSON: duplicateJson })
    ).toThrow(/Duplicate mailbox account id/i);
  });

  it("requires strong OAuth secrets in HTTP mode", () => {
    expect(() =>
      loadAppConfig(
        {
          IMAP_DEFAULT_HOST: "mail.example.com",
          MAIL_ACCOUNTS_JSON: sampleAccountsJson,
          OAUTH_SIGNING_SECRET: "short",
          MCP_AUTH_PASSPHRASE: "strong-passphrase-123",
        },
        { requireHttpAuth: true }
      )
    ).toThrow(/OAUTH_SIGNING_SECRET/i);
  });

  it("allows stdio mode without HTTP OAuth secrets", () => {
    const cfg = loadAppConfig(
      {
        IMAP_DEFAULT_HOST: "mail.example.com",
        MAIL_ACCOUNTS_JSON: sampleAccountsJson,
      },
      { requireHttpAuth: false }
    );
    expect(cfg.accounts).toHaveLength(2);
  });
});
