import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createHttpApp } from "../src/http.js";
import type { AppConfig, MailService } from "../src/types.js";

function createTestConfig(): AppConfig {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-http-test-"));
  return {
    port: 3000,
    host: "127.0.0.1",
    accounts: [
      {
        id: "primary",
        label: "Primary Business",
        cpanelAccount: "cpanel-1",
        email: "you@domain-one.com",
        username: "you@domain-one.com",
        password: "secret",
        host: "mail.domain-one.com",
        port: 993,
        secure: true,
        rejectUnauthorized: true,
      },
    ],
    imap: {
      connectTimeoutMs: 5000,
      commandTimeoutMs: 5000,
      maxConcurrentAccounts: 2,
    },
    oauth: {
      publicBaseUrl: "https://mcp.domain-one.com",
      signingSecret: "s".repeat(64),
      passphrase: "test-passphrase-value",
      enableDcr: true,
      apiKey: "test-static-api-key-999",
      accessTokenTtlSec: 3600,
      refreshTokenTtlSec: 86400,
      stateFilePath: path.join(dir, "oauth-state.json"),
    },
  };
}

function createMockMailService(): MailService {
  return {
    listAccounts: vi.fn(async () => [
      {
        id: "primary",
        label: "Primary Business",
        cpanelAccount: "cpanel-1",
        email: "you@domain-one.com",
        host: "mail.domain-one.com",
        port: 993,
        status: {
          connected: true,
          inboxTotal: 42,
          inboxUnread: 3,
          draftsFolder: "INBOX.Drafts",
        },
      },
    ]),
    getInboxBriefing: vi.fn(async () => ({
      generatedAt: "2026-12-26T00:00:00.000Z",
      daysWindow: 3,
      totalUnreadAcrossAccounts: 3,
      accounts: [
        {
          accountId: "primary",
          label: "Primary Business",
          cpanelAccount: "cpanel-1",
          email: "you@domain-one.com",
          inboxTotal: 42,
          inboxUnread: 3,
          recentCount: 1,
          messages: [
            {
              accountId: "primary",
              accountEmail: "you@domain-one.com",
              folder: "INBOX",
              uid: 101,
              from: "Alice <alice@client.com>",
              to: ["you@domain-one.com"],
              subject: "Q1 Proposal",
              date: "2026-12-25T18:00:00.000Z",
              unread: true,
              flagged: false,
              answered: false,
              hasAttachments: false,
              preview: "Hi, attached is our updated Q1 timeline.",
            },
          ],
        },
      ],
    })),
    searchEmails: vi.fn(async () => ({ results: [], accountErrors: [] })),
    readEmail: vi.fn(async () => ({
      accountId: "primary",
      accountEmail: "you@domain-one.com",
      folder: "INBOX",
      uid: 101,
      messageId: "<msg-101@client.com>",
      references: [],
      from: "Alice <alice@client.com>",
      to: ["you@domain-one.com"],
      cc: [],
      subject: "Q1 Proposal",
      date: "2026-12-25T18:00:00.000Z",
      unread: true,
      flagged: false,
      answered: false,
      bodyText: "Hi, attached is our updated Q1 timeline.",
      bodyTruncated: false,
      attachments: [],
    })),
    listFolders: vi.fn(async () => [
      { path: "INBOX", name: "INBOX", specialUse: "\\Inbox", delimiter: ".", total: 42, unseen: 3 },
      { path: "INBOX.Drafts", name: "Drafts", specialUse: "\\Drafts", delimiter: ".", total: 1, unseen: 0 },
    ]),
    createDraft: vi.fn(async (params) => ({
      accountId: params.accountId,
      accountEmail: "you@domain-one.com",
      draftsFolder: "INBOX.Drafts",
      uid: 555,
      messageId: "<draft-555@domain-one.com>",
      to: params.to,
      cc: params.cc ?? [],
      subject: params.subject,
      note: "Saved to IMAP Drafts only. Not sent.",
    })),
    replyDraft: vi.fn(async (params) => ({
      accountId: params.accountId,
      accountEmail: "you@domain-one.com",
      draftsFolder: "INBOX.Drafts",
      uid: 556,
      messageId: "<draft-556@domain-one.com>",
      to: ["Alice <alice@client.com>"],
      cc: [],
      subject: "Re: Q1 Proposal",
      note: "Threaded reply saved to IMAP Drafts only. Not sent.",
    })),
    updateEmailFlags: vi.fn(async (params) => ({
      accountId: params.accountId,
      folder: params.folder ?? "INBOX",
      uid: params.uid,
      seen: params.seen,
      flagged: params.flagged,
    })),
  };
}

describe("Stateless Streamable HTTP MCP endpoint", () => {
  it("serves /health without leaking credentials or email addresses", async () => {
    const app = createHttpApp(createTestConfig(), createMockMailService());
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      status: "ok",
      service: "gemini-imap-drafts-mcp",
      accountsConfigured: 1,
    });
  });

  it("rejects unauthenticated /mcp with 401 and WWW-Authenticate resource_metadata", async () => {
    const app = createHttpApp(createTestConfig(), createMockMailService());
    const res = await request(app)
      .post("/mcp")
      .set("Accept", "application/json, text/event-stream")
      .send({ jsonrpc: "2.0", id: 1, method: "tools/list" });

    expect(res.status).toBe(401);
    expect(res.headers["www-authenticate"]).toContain(
      'resource_metadata="https://mcp.domain-one.com/.well-known/oauth-protected-resource/mcp"'
    );
  });

  it("returns 405 Method Not Allowed on GET /mcp and DELETE /mcp", async () => {
    const app = createHttpApp(createTestConfig(), createMockMailService());
    const getRes = await request(app)
      .get("/mcp")
      .set("Authorization", "Bearer test-static-api-key-999");
    expect(getRes.status).toBe(405);
    expect(getRes.headers.allow).toBe("POST");

    const delRes = await request(app)
      .delete("/mcp")
      .set("Authorization", "Bearer test-static-api-key-999");
    expect(delRes.status).toBe(405);
  });

  it("handles initialize, tools/list, get_inbox_briefing, and reply_draft over stateless POST /mcp", async () => {
    const mockService = createMockMailService();
    const app = createHttpApp(createTestConfig(), mockService);
    const headers = {
      Authorization: "Bearer test-static-api-key-999",
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
    };

    const initRes = await request(app)
      .post("/mcp")
      .set(headers)
      .send({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "test-client", version: "1.0.0" },
        },
      });
    expect(initRes.status).toBe(200);
    expect(initRes.body.result.serverInfo.name).toBe("gemini-imap-drafts-mcp");
    expect(initRes.body.result.instructions).toContain("NO email-sending capability");

    const listRes = await request(app)
      .post("/mcp")
      .set(headers)
      .send({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
        params: {},
      });
    expect(listRes.status).toBe(200);
    const toolNames = (listRes.body.result.tools as Array<{ name: string }>).map((t) => t.name);
    expect(toolNames).toEqual(
      expect.arrayContaining([
        "list_accounts",
        "get_inbox_briefing",
        "search_emails",
        "read_email",
        "list_folders",
        "create_draft",
        "reply_draft",
        "update_email_flags",
      ])
    );

    const briefingRes = await request(app)
      .post("/mcp")
      .set(headers)
      .send({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "get_inbox_briefing",
          arguments: { days: 3, unread_only: true },
        },
      });
    expect(briefingRes.status).toBe(200);
    expect(briefingRes.body.result.isError).toBeFalsy();
    const briefingPayload = JSON.parse(briefingRes.body.result.content[0].text);
    expect(briefingPayload.totalUnreadAcrossAccounts).toBe(3);
    expect(briefingPayload.accounts[0].messages[0].subject).toBe("Q1 Proposal");

    const replyRes = await request(app)
      .post("/mcp")
      .set(headers)
      .send({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "reply_draft",
          arguments: {
            account_id: "primary",
            uid: 101,
            body: "Sounds great, let's review Monday morning.",
          },
        },
      });
    expect(replyRes.status).toBe(200);
    const replyPayload = JSON.parse(replyRes.body.result.content[0].text);
    expect(replyPayload.draftsFolder).toBe("INBOX.Drafts");
    expect(replyPayload.subject).toBe("Re: Q1 Proposal");
    expect(mockService.replyDraft).toHaveBeenCalledOnce();
  });
});
