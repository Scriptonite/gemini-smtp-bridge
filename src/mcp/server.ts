import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { MailService } from "../types.js";

const SERVER_INSTRUCTIONS = [
  "You are connected to the user's personal multi-account IMAP & Drafts mail connector.",
  "This server provides READ access to configured custom-domain IMAP mailboxes and saves drafts into IMAP Drafts folders.",
  "IMPORTANT: This server intentionally has NO email-sending capability (no SMTP). create_draft and reply_draft only save drafts for the user to review and send in their own mail client.",
  "Workflow guidance:",
  "- For 'catch me up' or 'what is going on in my email' requests, call get_inbox_briefing first instead of reading individual messages one by one.",
  "- Use search_emails to locate specific senders, subjects, or keywords across one or all accounts.",
  "- Only call read_email when the user asks for full details of a specific email or needs a reply drafted.",
  "- Before calling create_draft or reply_draft, make sure you are targeting the intended account_id, and always confirm clearly to the user that the draft was saved to Drafts and NOT sent.",
].join("\n");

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

export function createMailMcpServer(mailService: MailService): McpServer {
  const server = new McpServer(
    {
      name: "gemini-imap-drafts-mcp",
      version: "1.0.0",
    },
    {
      instructions: SERVER_INSTRUCTIONS,
    }
  );

  server.registerTool(
    "list_accounts",
    {
      title: "List Email Accounts",
      description:
        "List all configured custom-domain email accounts, their account_id values, labels, cPanel grouping tags, and optional live IMAP status (INBOX unread/total counts and detected Drafts folder).",
      inputSchema: {
        check_status: z
          .boolean()
          .optional()
          .default(true)
          .describe("When true, connects via IMAP to report live INBOX unread/total counts and Drafts folder."),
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
        return jsonResult({ accounts });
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
        "Search emails across one specific mailbox or all configured mailboxes by keyword, sender, recipient, subject, date range, or unread/flagged status. Returns compact metadata and short previews.",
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
        from: z.string().optional().describe("Filter by sender name or email address."),
        to: z.string().optional().describe("Filter by recipient name or email address."),
        subject: z.string().optional().describe("Filter by text contained in the subject line."),
        unread_only: z.boolean().optional().default(false).describe("Only return unread messages."),
        flagged_only: z.boolean().optional().default(false).describe("Only return starred/flagged messages."),
        since: z
          .string()
          .optional()
          .describe("Return messages on or after this ISO date (e.g. '2026-12-20')."),
        before: z
          .string()
          .optional()
          .describe("Return messages before this ISO date (e.g. '2026-12-26')."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .default(15)
          .describe("Maximum total messages to return across searched accounts (default 15, max 50)."),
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
          limit: args.limit,
        });
        return jsonResult(result);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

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
