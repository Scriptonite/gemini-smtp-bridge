import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createHttpApp } from "../src/http.js";
import type { AppConfig, MailService } from "../src/types.js";

function createTestConfig(allowTrash = false): AppConfig {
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
      allowTrash,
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
          trashFolder: "INBOX.Trash",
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
    previewCleanup: vi.fn(async () => ({
      generatedAt: "2026-12-28T00:00:00.000Z",
      criteria: {
        folder: "INBOX",
        from: "target",
        excludeOrders: true,
        excludeFlagged: true,
        excludeUncertain: true,
      },
      summary: {
        totalMatched: 2,
        scannedCount: 2,
        truncated: false,
        eligibleToTrashCount: 1,
        protectedOrdersCount: 1,
        protectedSecurityCount: 0,
        protectedFlaggedCount: 0,
        needsReviewCount: 0,
      },
      trashBatches: [
        {
          accountId: "primary",
          accountEmail: "you@domain-one.com",
          folder: "INBOX",
          uids: [201],
        },
      ],
      eligibleToTrash: [
        {
          accountId: "primary",
          accountEmail: "you@domain-one.com",
          folder: "INBOX",
          uid: 201,
          from: "Target <targetnews@em.target.com>",
          to: ["you@domain-one.com"],
          subject: "20% off weekend sale!",
          date: "2026-12-20T12:00:00.000Z",
          unread: false,
          flagged: false,
          answered: false,
          hasAttachments: false,
          classification: {
            category: "promotion",
            confidence: "high",
            reasons: ["List-Unsubscribe header", "percentage discount in subject"],
          },
        },
      ],
      protectedEmails: [
        {
          accountId: "primary",
          accountEmail: "you@domain-one.com",
          folder: "INBOX",
          uid: 202,
          from: "Target <orders@oe.target.com>",
          to: ["you@domain-one.com"],
          subject: "Thanks for your order #123456",
          date: "2026-12-21T12:00:00.000Z",
          unread: false,
          flagged: false,
          answered: false,
          hasAttachments: false,
          classification: {
            category: "transactional_order",
            confidence: "high",
            reasons: ["order number in subject"],
          },
        },
      ],
      needsReview: [],
      accountErrors: [],
    })),
    trashEmails: vi.fn(async (params) => ({
      accountId: params.accountId,
      accountEmail: "you@domain-one.com",
      sourceFolder: params.folder ?? "INBOX",
      trashFolder: "INBOX.Trash",
      movedCount: params.uids.length,
      movedUids: params.uids,
      skippedProtected: [],
      missingUids: [],
      note: `Moved ${params.uids.length} message(s) to INBOX.Trash (recoverable).`,
    })),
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
      { path: "INBOX.Trash", name: "Trash", specialUse: "\\Trash", delimiter: ".", total: 0, unseen: 0 },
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
    const app = createHttpApp(createTestConfig(false), createMockMailService());
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      status: "ok",
      service: "gemini-imap-drafts-mcp",
      accountsConfigured: 1,
      trashEnabled: false,
    });
  });

  it("rejects unauthenticated /mcp with 401 and WWW-Authenticate resource_metadata", async () => {
    const app = createHttpApp(createTestConfig(false), createMockMailService());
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
    const app = createHttpApp(createTestConfig(false), createMockMailService());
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

  it("hides trash_emails when ALLOW_TRASH=false and handles core tools over stateless POST /mcp", async () => {
    const mockService = createMockMailService();
    const app = createHttpApp(createTestConfig(false), mockService);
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
        "preview_email_cleanup",
        "read_email",
        "list_folders",
        "create_draft",
        "reply_draft",
        "update_email_flags",
      ])
    );
    expect(toolNames).not.toContain("trash_emails");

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

  it("exposes preview_email_cleanup and trash_emails when ALLOW_TRASH=true", async () => {
    const mockService = createMockMailService();
    const app = createHttpApp(createTestConfig(true), mockService);
    const headers = {
      Authorization: "Bearer test-static-api-key-999",
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
    };

    const healthRes = await request(app).get("/health");
    expect(healthRes.body.trashEnabled).toBe(true);

    const listRes = await request(app)
      .post("/mcp")
      .set(headers)
      .send({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
    const toolNames = (listRes.body.result.tools as Array<{ name: string }>).map((t) => t.name);
    expect(toolNames).toContain("trash_emails");
    expect(toolNames).toContain("preview_email_cleanup");

    const previewRes = await request(app)
      .post("/mcp")
      .set(headers)
      .send({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "preview_email_cleanup",
          arguments: { from: "target", exclude_orders: true },
        },
      });
    expect(previewRes.status).toBe(200);
    const previewPayload = JSON.parse(previewRes.body.result.content[0].text);
    expect(previewPayload.summary.eligibleToTrashCount).toBe(1);
    expect(previewPayload.summary.protectedOrdersCount).toBe(1);

    const trashRes = await request(app)
      .post("/mcp")
      .set(headers)
      .send({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "trash_emails",
          arguments: { account_id: "primary", uids: [201], reason: "Target promos cleanup" },
        },
      });
    expect(trashRes.status).toBe(200);
    const trashPayload = JSON.parse(trashRes.body.result.content[0].text);
    expect(trashPayload.trashFolder).toBe("INBOX.Trash");
    expect(trashPayload.movedCount).toBe(1);
    expect(mockService.trashEmails).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: "primary",
        uids: [201],
        protectOrders: true,
        protectFlagged: true,
      })
    );
  });
});
