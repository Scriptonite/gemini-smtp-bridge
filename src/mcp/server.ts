import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { MailService } from "../types.js";

export interface MailMcpServerOptions {
  allowTrash?: boolean;
}

function buildServerInstructions(allowTrash: boolean): string {
  const lines = [
    "You are connected to the user's personal multi-account IMAP & Drafts mail connector.",
    "This server provides READ access to configured custom-domain IMAP mailboxes and saves drafts into IMAP Drafts folders.",
    "IMPORTANT: This server intentionally has NO email-sending capability (no SMTP). create_draft and reply_draft only save drafts for the user to review and send in their own mail client.",
    "Workflow guidance:",
    "- For 'catch me up' or 'what is going on in my email' requests, call get_inbox_briefing first instead of reading individual messages one by one.",
    "- Use search_emails to locate specific senders, subjects, or keywords across one or all accounts (pass include_classification=true to distinguish promotions from orders/receipts).",
    "- Only call read_email when the user asks for full details of a specific email or needs a reply drafted.",
    "- Before calling create_draft or reply_draft, make sure you are targeting the intended account_id, and always confirm clearly to the user that the draft was saved to Drafts and NOT sent.",
  ];

  if (allowTrash) {
    lines.push(
      "- Moving emails to Trash is ENABLED (moves to IMAP Trash only; permanent deletion/expunging is disabled so messages stay recoverable in Trash).",
      "- For any cleanup or bulk-delete request (e.g. 'delete all Target emails except orders' or 'delete Kohl's emails over 30 days'), ALWAYS call preview_email_cleanup first.",
      "- Present a clear summary of how many emails will be moved to Trash, which order/receipt/security/flagged emails are being protected, and any uncertain emails needing review before calling trash_emails (unless the user explicitly instructed you to proceed immediately without confirmation).",
      "- By default, preview_email_cleanup and trash_emails protect transactional order/receipt/shipping/account-security emails and starred/flagged emails. Only set exclude_orders=false / protect_orders=false if the user explicitly asks to trash order emails as well."
    );
  } else {
    lines.push(
      "- Moving emails to Trash is DISABLED on this server instance (read + drafts + flags only)."
    );
  }

  return lines.join("\n");
}

function jsonResult(data: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

function errorResult(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: `Error: ${message}`,
      },
    ],
  };
}

export function createMailMcpServer(
  mailService: MailService,
  options: MailMcpServerOptions = {}
): McpServer {
  const allowTrash = options.allowTrash ?? false;

  const server = new McpServer(
    {
      name: "gemini-imap-drafts-mcp",
      version: "1.1.0",
    },
    {
      instructions: buildServerInstructions(allowTrash),
    }
  );

  server.registerTool(
    "list_accounts",
    {
      title: "List Email Accounts",
      description:
        "List all configured custom-domain email accounts, their account_id values, labels, cPanel grouping tags, and optional live IMAP status (INBOX unread/total counts, Drafts folder, and Trash folder if enabled).",
      inputSchema: {
        check_status: z
          .boolean()
          .optional()
          .default(true)
          .describe("When true, connects via IMAP to report live INBOX unread/total counts and folders."),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ check_status }) => {
      try {
        const accounts = await mailService.listAccounts(check_status);
        return jsonResult({ accounts, trashEnabled: allowTrash });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "get_inbox_briefing",
    {
      title: "Get Multi-Account Inbox Briefing",
      description:
        "Fetch a cross-account summary of recent and unread emails across all configured mailboxes (or a subset). Use this first when the user asks to catch up or see what is happening across their email accounts.",
      inputSchema: {
        account_ids: z
          .array(z.string().min(1))
          .optional()
          .describe("Optional list of account_id values to check. Omit to check all configured accounts."),
        days: z
          .number()
          .int()
          .min(1)
          .max(30)
          .optional()
          .default(3)
          .describe("How many days back to inspect (default 3, max 30)."),
        max_per_account: z
          .number()
          .int()
          .min(1)
          .max(25)
          .optional()
          .default(10)
          .describe("Maximum recent messages returned per account (default 10, max 25)."),
        unread_only: z
          .boolean()
          .optional()
          .default(false)
          .describe("If true, only return unread messages within the date window."),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ account_ids, days, max_per_account, unread_only }) => {
      try {
        const briefing = await mailService.getInboxBriefing({
          accountIds: account_ids,
          days,
          maxPerAccount: max_per_account,
          unreadOnly: unread_only,
        });
        return jsonResult(briefing);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "search_emails",
    {
      title: "Search Emails",
      description:
        "Search emails across one specific mailbox or all configured mailboxes by keyword, sender, recipient, subject, date range, age (older_than_days), or unread/flagged status. Optionally classifies each result as promotion, transactional_order, account_security, or uncertain.",
      inputSchema: {
        account_id: z
          .string()
          .min(1)
          .optional()
          .describe("Optional account_id to restrict search to one mailbox. Omit to search across all accounts."),
        folder: z
          .string()
          .min(1)
          .optional()
          .default("INBOX")
          .describe("IMAP folder path to search (default 'INBOX')."),
        query: z
          .string()
          .optional()
          .describe("Free-text keyword matched against subject, body, or sender."),
        from: z.string().optional().describe("Filter by sender name or email address (e.g. 'target', 'kohls')."),
        to: z.string().optional().describe("Filter by recipient name or email address."),
        subject: z.string().optional().describe("Filter by text contained in the subject line."),
        unread_only: z.boolean().optional().default(false).describe("Only return unread messages."),
        flagged_only: z.boolean().optional().default(false).describe("Only return starred/flagged messages."),
        since: z
          .string()
          .optional()
          .describe("Return messages on or after this ISO date (e.g. '2026-11-01')."),
        before: z
          .string()
          .optional()
          .describe("Return messages before this ISO date (e.g. '2026-12-01')."),
        older_than_days: z
          .number()
          .int()
          .min(1)
          .max(3650)
          .optional()
          .describe("Return messages older than this many days (e.g. 30 for messages over 30 days old)."),
        include_classification: z
          .boolean()
          .optional()
          .default(false)
          .describe("When true, inspects headers/subject/preview to classify each email as promotion, transactional_order, account_security, or uncertain."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .default(15)
          .describe("Maximum total messages to return across searched accounts (default 15, max 100)."),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const result = await mailService.searchEmails({
          accountId: args.account_id,
          folder: args.folder,
          query: args.query,
          from: args.from,
          to: args.to,
          subject: args.subject,
          unreadOnly: args.unread_only,
          flaggedOnly: args.flagged_only,
          since: args.since,
          before: args.before,
          olderThanDays: args.older_than_days,
          includeClassification: args.include_classification,
          limit: args.limit,
        });
        return jsonResult(result);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "preview_email_cleanup",
    {
      title: "Preview Email Cleanup (Promotions vs Orders)",
      description:
        "Dry-run inbox cleanup scanner (read-only). Finds messages matching a sender, keyword, or age filter (such as 'from: target' or 'from: kohls, older_than_days: 30'), classifies every email using headers (List-Unsubscribe, Precedence) + subject/body analysis to distinguish promotional/marketing emails from transactional order/receipt/shipping/security emails, and returns exact counts, protected emails, uncertain emails for review, and ready-to-use trash batches.",
      inputSchema: {
        account_id: z
          .string()
          .min(1)
          .optional()
          .describe("Optional account_id to scan. Omit to scan across all configured accounts."),
        folder: z
          .string()
          .min(1)
          .optional()
          .default("INBOX")
          .describe("IMAP folder path to scan (default 'INBOX')."),
        from: z
          .string()
          .optional()
          .describe("Sender name or domain to match (e.g. 'target', 'kohls', 'oldnavy')."),
        query: z
          .string()
          .optional()
          .describe("Optional free-text keyword matched against subject, body, or sender."),
        subject: z.string().optional().describe("Optional subject filter."),
        older_than_days: z
          .number()
          .int()
          .min(1)
          .max(3650)
          .optional()
          .describe("Only match messages older than this many days (e.g. 30)."),
        since: z.string().optional().describe("Only match messages on or after this ISO date."),
        before: z.string().optional().describe("Only match messages before this ISO date."),
        exclude_orders: z
          .boolean()
          .optional()
          .default(true)
          .describe("Protect order confirmations, receipts, shipping/delivery notices, returns/refunds, and account security emails (default true)."),
        exclude_flagged: z
          .boolean()
          .optional()
          .default(true)
          .describe("Protect starred/flagged emails (default true)."),
        exclude_uncertain: z
          .boolean()
          .optional()
          .default(true)
          .describe("Keep emails with mixed/uncertain signals out of the trash list and place them in needsReview for user confirmation (default true). Set false for blanket age-based cleanups when requested."),
        max_scan: z
          .number()
          .int()
          .min(1)
          .max(250)
          .optional()
          .default(100)
          .describe("Maximum matched messages to scan and classify per call (default 100, max 250)."),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const preview = await mailService.previewCleanup({
          accountId: args.account_id,
          folder: args.folder,
          from: args.from,
          query: args.query,
          subject: args.subject,
          olderThanDays: args.older_than_days,
          since: args.since,
          before: args.before,
          excludeOrders: args.exclude_orders,
          excludeFlagged: args.exclude_flagged,
          excludeUncertain: args.exclude_uncertain,
          maxScan: args.max_scan,
        });
        return jsonResult(preview);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  if (allowTrash) {
    server.registerTool(
      "trash_emails",
      {
        title: "Move Emails to Trash",
        description:
          "Move specific emails (by UID) from a folder into the account's IMAP Trash folder. NEVER permanently deletes or empties Trash — all moved messages remain recoverable in Trash. Enforces server-side order/receipt and flagged protection by default. Always call preview_email_cleanup first for bulk cleanups.",
        inputSchema: {
          account_id: z.string().min(1).describe("The account_id owning the emails."),
          uids: z
            .array(z.number().int().positive())
            .min(1)
            .max(200)
            .describe("List of IMAP UIDs to move to Trash (max 200 per call)."),
          folder: z
            .string()
            .min(1)
            .optional()
            .default("INBOX")
            .describe("Source folder containing the emails (default 'INBOX')."),
          protect_orders: z
            .boolean()
            .optional()
            .default(true)
            .describe("Server-side safety net: skips any message classified as transactional_order or account_security even if its UID was included (default true). Set false ONLY when the user explicitly wants order emails trashed too."),
          protect_flagged: z
            .boolean()
            .optional()
            .default(true)
            .describe("Server-side safety net: skips starred/flagged messages unless set to false (default true)."),
          reason: z
            .string()
            .max(200)
            .optional()
            .describe("Optional short description of the cleanup reason (e.g. 'Target promos cleanup')."),
        },
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: false,
        },
      },
      async (args) => {
        try {
          const result = await mailService.trashEmails({
            accountId: args.account_id,
            uids: args.uids,
            folder: args.folder,
            protectOrders: args.protect_orders,
            protectFlagged: args.protect_flagged,
            reason: args.reason,
          });
          return jsonResult(result);
        } catch (err) {
          return errorResult(err);
        }
      }
    );
  }

  server.registerTool(
    "read_email",
    {
      title: "Read Email",
      description:
        "Read the clean text body, headers, and attachment list of a specific email by account_id and uid. Does not mark unread messages as read unless mark_as_read is explicitly set to true.",
      inputSchema: {
        account_id: z.string().min(1).describe("The account_id owning the email."),
        uid: z.number().int().positive().describe("IMAP UID of the email from get_inbox_briefing or search_emails."),
        folder: z
          .string()
          .min(1)
          .optional()
          .default("INBOX")
          .describe("IMAP folder path containing the email (default 'INBOX')."),
        max_chars: z
          .number()
          .int()
          .min(500)
          .max(40000)
          .optional()
          .default(12000)
          .describe("Maximum body characters to return (default 12000)."),
        mark_as_read: z
          .boolean()
          .optional()
          .default(false)
          .describe("If true, marks the email as read (\\Seen). Default false (read-only peek)."),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ account_id, uid, folder, max_chars, mark_as_read }) => {
      try {
        const detail = await mailService.readEmail({
          accountId: account_id,
          uid,
          folder,
          maxChars: max_chars,
          markAsRead: mark_as_read,
        });
        return jsonResult(detail);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "list_folders",
    {
      title: "List Mailbox Folders",
      description:
        "List all IMAP folders for a specific email account, including special-use roles (Inbox, Drafts, Sent, Junk, Trash) and message/unread counts.",
      inputSchema: {
        account_id: z.string().min(1).describe("The account_id whose folders should be listed."),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ account_id }) => {
      try {
        const folders = await mailService.listFolders(account_id);
        return jsonResult({ accountId: account_id, folders });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "create_draft",
    {
      title: "Create Email Draft",
      description:
        "Compose a new email and save it directly into the specified account's IMAP Drafts folder. Never sends the email.",
      inputSchema: {
        account_id: z.string().min(1).describe("The account_id whose Drafts folder will store the draft."),
        to: z
          .array(z.string().min(3))
          .min(1)
          .describe("Recipient email addresses (e.g. ['alice@example.com'])."),
        cc: z.array(z.string().min(3)).optional().describe("Optional CC recipient email addresses."),
        bcc: z.array(z.string().min(3)).optional().describe("Optional BCC recipient email addresses."),
        subject: z.string().min(1).describe("Subject line for the draft."),
        body: z.string().min(1).describe("Email body text (or HTML when is_html is true)."),
        is_html: z
          .boolean()
          .optional()
          .default(false)
          .describe("Set true if body is HTML markup instead of plain text."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ account_id, to, cc, bcc, subject, body, is_html }) => {
      try {
        const draft = await mailService.createDraft({
          accountId: account_id,
          to,
          cc,
          bcc,
          subject,
          body,
          isHtml: is_html,
        });
        return jsonResult(draft);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "reply_draft",
    {
      title: "Create Reply Draft",
      description:
        "Create a properly threaded reply (In-Reply-To / References / Re: subject) to an existing email and save it into the account's IMAP Drafts folder. Never sends the email.",
      inputSchema: {
        account_id: z.string().min(1).describe("The account_id owning the original email."),
        uid: z.number().int().positive().describe("IMAP UID of the email to reply to."),
        folder: z
          .string()
          .min(1)
          .optional()
          .default("INBOX")
          .describe("Folder containing the original email (default 'INBOX')."),
        body: z.string().min(1).describe("Reply text (or HTML when is_html is true)."),
        reply_all: z
          .boolean()
          .optional()
          .default(false)
          .describe("If true, include other To/Cc recipients in CC (excluding your own address)."),
        subject_override: z
          .string()
          .optional()
          .describe("Optional custom subject line; defaults to 'Re: <original subject>'."),
        is_html: z
          .boolean()
          .optional()
          .default(false)
          .describe("Set true if reply body is HTML."),
        include_quoted_original: z
          .boolean()
          .optional()
          .default(true)
          .describe("When plain text, append a quoted copy of the original message below your reply."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const draft = await mailService.replyDraft({
          accountId: args.account_id,
          uid: args.uid,
          folder: args.folder,
          body: args.body,
          replyAll: args.reply_all,
          subjectOverride: args.subject_override,
          isHtml: args.is_html,
          includeQuotedOriginal: args.include_quoted_original,
        });
        return jsonResult(draft);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "update_email_flags",
    {
      title: "Update Email Flags",
      description:
        "Mark a specific email as read/unread or starred/unstarred for triage and follow-up.",
      inputSchema: {
        account_id: z.string().min(1).describe("The account_id owning the email."),
        uid: z.number().int().positive().describe("IMAP UID of the email."),
        folder: z
          .string()
          .min(1)
          .optional()
          .default("INBOX")
          .describe("IMAP folder path (default 'INBOX')."),
        seen: z.boolean().optional().describe("Set true to mark read, false to mark unread."),
        flagged: z.boolean().optional().describe("Set true to star/flag, false to unstar."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ account_id, uid, folder, seen, flagged }) => {
      try {
        const updated = await mailService.updateEmailFlags({
          accountId: account_id,
          uid,
          folder,
          seen,
          flagged,
        });
        return jsonResult(updated);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  return server;
}
