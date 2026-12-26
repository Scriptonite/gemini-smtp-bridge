import type { FetchMessageObject, ImapFlow, MessageStructureObject, SearchObject } from "imapflow";
import type {
  AccountBriefing,
  AccountInfo,
  CreateDraftParams,
  DraftResult,
  EmailDetail,
  EmailSummary,
  FolderInfo,
  ImapRuntimeConfig,
  InboxBriefingResult,
  MailboxAccountConfig,
  MailService,
  ReplyDraftParams,
  SearchEmailsParams,
  SearchEmailsResult,
  UpdateFlagsParams,
  UpdateFlagsResult,
} from "../types.js";
import { resolveDraftsFolder, sanitizeImapError, withImapClient } from "./client.js";
import {
  buildDraftMime,
  ensureReplySubject,
  extractBareEmail,
  quoteOriginalPlainText,
} from "./mime.js";
import { makeSnippet, parseRawEmail } from "./parser.js";

function formatEnvelopeAddresses(
  list?: Array<{ name?: string; address?: string }>
): string[] {
  if (!list || list.length === 0) return [];
  return list
    .map((entry) => {
      const addr = entry.address?.trim();
      const name = entry.name?.trim();
      if (addr && name) return `${name} <${addr}>`;
      return addr || name || "";
    })
    .filter(Boolean);
}

function hasAttachmentsInStructure(structure?: MessageStructureObject): boolean {
  if (!structure) return false;
  if (structure.disposition === "attachment") return true;
  if (
    structure.dispositionParameters?.filename ||
    structure.parameters?.name
  ) {
    return true;
  }
  if (structure.childNodes && structure.childNodes.length > 0) {
    return structure.childNodes.some((child) => hasAttachmentsInStructure(child));
  }
  return false;
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (nextIndex < items.length) {
      const idx = nextIndex++;
      results[idx] = await worker(items[idx]);
    }
  }

  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, () =>
    runWorker()
  );
  await Promise.all(workers);
  return results;
}

function parseIsoDate(raw?: string): Date | undefined {
  if (!raw || raw.trim() === "") return undefined;
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Invalid date value "${raw}". Use ISO format like YYYY-MM-DD.`);
  }
  return parsed;
}

async function buildSummaryFromFetched(
  msg: FetchMessageObject,
  account: MailboxAccountConfig,
  folder: string
): Promise<EmailSummary> {
  const envelope = msg.envelope;
  const fromList = formatEnvelopeAddresses(envelope?.from);
  const toList = formatEnvelopeAddresses(envelope?.to);
  const flags = msg.flags ?? new Set<string>();
  const dateObj = envelope?.date ?? (msg.internalDate instanceof Date ? msg.internalDate : undefined);

  let preview: string | undefined;
  if (msg.source && msg.source.length > 0) {
    try {
      const parsed = await parseRawEmail(msg.source, 600);
      if (parsed.bodyText) {
        preview = makeSnippet(parsed.bodyText, 220);
      }
    } catch {
      // Partial source chunks can occasionally fail MIME parsing on huge headers; skip preview cleanly.
    }
  }

  return {
    accountId: account.id,
    accountEmail: account.email,
    folder,
    uid: msg.uid,
    messageId: envelope?.messageId?.trim() || undefined,
    from: fromList[0] ?? "(unknown sender)",
    to: toList,
    subject: envelope?.subject?.trim() || "(no subject)",
    date: dateObj ? dateObj.toISOString() : "",
    unread: !flags.has("\\Seen"),
    flagged: flags.has("\\Flagged"),
    answered: flags.has("\\Answered"),
    hasAttachments: hasAttachmentsInStructure(msg.bodyStructure),
    preview,
  };
}

async function fetchSummariesByUids(
  client: ImapFlow,
  account: MailboxAccountConfig,
  folder: string,
  uids: number[],
  includePreview: boolean
): Promise<EmailSummary[]> {
  if (uids.length === 0) return [];

  const sortedDesc = [...uids].sort((a, b) => b - a);
  const uidRange = sortedDesc.join(",");

  const fetchQuery: Record<string, unknown> = {
    uid: true,
    envelope: true,
    flags: true,
    bodyStructure: true,
    internalDate: true,
  };
  if (includePreview) {
    fetchQuery.source = { start: 0, maxLength: 8192 };
  }

  const fetched: FetchMessageObject[] = [];
  for await (const msg of client.fetch(uidRange, fetchQuery, { uid: true })) {
    fetched.push(msg);
  }

  const summaries = await Promise.all(
    fetched.map((msg) => buildSummaryFromFetched(msg, account, folder))
  );

  // Order newest-first by date (falling back to UID)
  summaries.sort((a, b) => {
    const timeDiff = (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0);
    if (timeDiff !== 0) return timeDiff;
    return b.uid - a.uid;
  });

  return summaries;
}

export class ImapMailService implements MailService {
  private readonly accountsById: Map<string, MailboxAccountConfig>;

  constructor(
    private readonly accounts: MailboxAccountConfig[],
    private readonly runtime: ImapRuntimeConfig
  ) {
    this.accountsById = new Map(accounts.map((a) => [a.id.toLowerCase(), a]));
  }

  private resolveAccount(accountId: string): MailboxAccountConfig {
    const match = this.accountsById.get(accountId.trim().toLowerCase());
    if (!match) {
      const available = this.accounts.map((a) => a.id).join(", ");
      throw new Error(`Unknown account_id "${accountId}". Configured accounts: ${available}`);
    }
    return match;
  }

  private resolveTargetAccounts(accountIds?: string[]): MailboxAccountConfig[] {
    if (!accountIds || accountIds.length === 0) {
      return this.accounts;
    }
    return accountIds.map((id) => this.resolveAccount(id));
  }

  async listAccounts(checkStatus = true): Promise<AccountInfo[]> {
    return mapWithConcurrency(
      this.accounts,
      this.runtime.maxConcurrentAccounts,
      async (account): Promise<AccountInfo> => {
        const base: AccountInfo = {
          id: account.id,
          label: account.label,
          cpanelAccount: account.cpanelAccount,
          email: account.email,
          displayName: account.displayName,
          host: account.host,
          port: account.port,
        };

        if (!checkStatus) return base;

        try {
          const status = await withImapClient(account, this.runtime, async (client) => {
            const inboxStatus = await client.status("INBOX", {
              messages: true,
              unseen: true,
            });
            const draftsFolder = await resolveDraftsFolder(client, account);
            return {
              connected: true,
              inboxTotal: inboxStatus.messages ?? 0,
              inboxUnread: inboxStatus.unseen ?? 0,
              draftsFolder,
            };
          });
          return { ...base, status };
        } catch (err) {
          return {
            ...base,
            status: {
              connected: false,
              error: sanitizeImapError(err, account.password),
            },
          };
        }
      }
    );
  }

  async getInboxBriefing(options?: {
    accountIds?: string[];
    days?: number;
    maxPerAccount?: number;
    unreadOnly?: boolean;
  }): Promise<InboxBriefingResult> {
    const days = Math.min(Math.max(options?.days ?? 3, 1), 30);
    const maxPerAccount = Math.min(Math.max(options?.maxPerAccount ?? 10, 1), 25);
    const unreadOnly = options?.unreadOnly ?? false;
    const targets = this.resolveTargetAccounts(options?.accountIds);

    const sinceDate = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    const briefings = await mapWithConcurrency(
      targets,
      this.runtime.maxConcurrentAccounts,
      async (account): Promise<AccountBriefing> => {
        try {
          return await withImapClient(account, this.runtime, async (client) => {
            const lock = await client.getMailboxLock("INBOX", { readOnly: true });
            try {
              const status = await client.status("INBOX", {
                messages: true,
                unseen: true,
              });

              const searchCriteria: SearchObject = { since: sinceDate };
              if (unreadOnly) {
                searchCriteria.seen = false;
              }

              const matchedUids = await client.search(searchCriteria, { uid: true });
              const uidArray = Array.isArray(matchedUids) ? matchedUids : [];
              const newestUids = [...uidArray].sort((a, b) => b - a).slice(0, maxPerAccount);
              const messages = await fetchSummariesByUids(
                client,
                account,
                "INBOX",
                newestUids,
                true
              );

              return {
                accountId: account.id,
                label: account.label,
                cpanelAccount: account.cpanelAccount,
                email: account.email,
                inboxTotal: status.messages ?? 0,
                inboxUnread: status.unseen ?? 0,
                recentCount: uidArray.length,
                messages,
              };
            } finally {
              lock.release();
            }
          });
        } catch (err) {
          return {
            accountId: account.id,
            label: account.label,
            cpanelAccount: account.cpanelAccount,
            email: account.email,
            inboxTotal: 0,
            inboxUnread: 0,
            recentCount: 0,
            messages: [],
            error: sanitizeImapError(err, account.password),
          };
        }
      }
    );

    const totalUnreadAcrossAccounts = briefings.reduce((sum, b) => sum + b.inboxUnread, 0);

    return {
      generatedAt: new Date().toISOString(),
      daysWindow: days,
      totalUnreadAcrossAccounts,
      accounts: briefings,
    };
  }

  async searchEmails(params: SearchEmailsParams): Promise<SearchEmailsResult> {
    const folder = params.folder?.trim() || "INBOX";
    const limit = Math.min(Math.max(params.limit ?? 15, 1), 50);
    const sinceDate = parseIsoDate(params.since);
    const beforeDate = parseIsoDate(params.before);

    const targets = params.accountId
      ? [this.resolveAccount(params.accountId)]
      : this.accounts;

    const searchCriteria: SearchObject = {};
    if (params.unreadOnly) searchCriteria.seen = false;
    if (params.flaggedOnly) searchCriteria.flagged = true;
    if (params.from?.trim()) searchCriteria.from = params.from.trim();
    if (params.to?.trim()) searchCriteria.to = params.to.trim();
    if (params.subject?.trim()) searchCriteria.subject = params.subject.trim();
    if (sinceDate) searchCriteria.since = sinceDate;
    if (beforeDate) searchCriteria.before = beforeDate;
    if (params.query?.trim()) {
      const q = params.query.trim();
      searchCriteria.or = [{ subject: q }, { body: q }, { from: q }];
    }

    const finalCriteria: SearchObject =
      Object.keys(searchCriteria).length > 0 ? searchCriteria : { all: true };

    const accountErrors: Array<{ accountId: string; error: string }> = [];
    const perAccountLimit = params.accountId
      ? limit
      : Math.max(5, Math.ceil((limit * 1.5) / Math.max(1, targets.length)));

    const perAccountResults = await mapWithConcurrency(
      targets,
      this.runtime.maxConcurrentAccounts,
      async (account): Promise<EmailSummary[]> => {
        try {
          return await withImapClient(account, this.runtime, async (client) => {
            const lock = await client.getMailboxLock(folder, { readOnly: true });
            try {
              const matchedUids = await client.search(finalCriteria, { uid: true });
              const uidArray = Array.isArray(matchedUids) ? matchedUids : [];
              const newestUids = [...uidArray].sort((a, b) => b - a).slice(0, perAccountLimit);
              return await fetchSummariesByUids(client, account, folder, newestUids, true);
            } finally {
              lock.release();
            }
          });
        } catch (err) {
          accountErrors.push({
            accountId: account.id,
            error: sanitizeImapError(err, account.password),
          });
          return [];
        }
      }
    );

    const combined = perAccountResults.flat();
    combined.sort((a, b) => {
      const timeDiff = (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0);
      if (timeDiff !== 0) return timeDiff;
      return b.uid - a.uid;
    });

    return {
      results: combined.slice(0, limit),
      accountErrors,
    };
  }

  async readEmail(params: {
    accountId: string;
    uid: number;
    folder?: string;
    maxChars?: number;
    markAsRead?: boolean;
  }): Promise<EmailDetail> {
    const account = this.resolveAccount(params.accountId);
    const folder = params.folder?.trim() || "INBOX";
    const maxChars = Math.min(Math.max(params.maxChars ?? 12_000, 500), 40_000);
    const markAsRead = params.markAsRead ?? false;

    return withImapClient(account, this.runtime, async (client) => {
      const lock = await client.getMailboxLock(folder, { readOnly: !markAsRead });
      try {
        const msg = await client.fetchOne(
          String(params.uid),
          {
            uid: true,
            flags: true,
            source: true,
          },
          { uid: true }
        );

        if (!msg || !msg.source) {
          throw new Error(`Email UID ${params.uid} was not found in "${folder}" for account "${account.id}".`);
        }

        if (markAsRead && !msg.flags?.has("\\Seen")) {
          await client.messageFlagsAdd(String(params.uid), ["\\Seen"], { uid: true });
        }

        const parsed = await parseRawEmail(msg.source, maxChars);
        const flags = msg.flags ?? new Set<string>();

        return {
          accountId: account.id,
          accountEmail: account.email,
          folder,
          uid: msg.uid,
          messageId: parsed.messageId,
          inReplyTo: parsed.inReplyTo,
          references: parsed.references,
          from: parsed.from,
          replyTo: parsed.replyTo,
          to: parsed.to,
          cc: parsed.cc,
          subject: parsed.subject,
          date: parsed.date,
          unread: markAsRead ? false : !flags.has("\\Seen"),
          flagged: flags.has("\\Flagged"),
          answered: flags.has("\\Answered"),
          bodyText: parsed.bodyText,
          bodyTruncated: parsed.bodyTruncated,
          attachments: parsed.attachments,
        };
      } finally {
        lock.release();
      }
    });
  }

  async listFolders(accountId: string): Promise<FolderInfo[]> {
    const account = this.resolveAccount(accountId);
    return withImapClient(account, this.runtime, async (client) => {
      let folders;
      try {
        folders = await client.list({
          statusQuery: { messages: true, unseen: true },
        });
      } catch {
        folders = await client.list();
      }

      return folders.map((f) => ({
        path: f.path,
        name: f.name,
        specialUse: f.specialUse || undefined,
        delimiter: f.delimiter,
        total: f.status?.messages,
        unseen: f.status?.unseen,
      }));
    });
  }

  async createDraft(params: CreateDraftParams): Promise<DraftResult> {
    const account = this.resolveAccount(params.accountId);
    const { raw, messageId } = await buildDraftMime({
      fromEmail: account.email,
      fromName: account.displayName,
      to: params.to,
      cc: params.cc,
      bcc: params.bcc,
      subject: params.subject,
      body: params.body,
      isHtml: params.isHtml,
    });

    return withImapClient(account, this.runtime, async (client) => {
      const draftsFolder = await resolveDraftsFolder(client, account);
      const appendResult = await client.append(draftsFolder, raw, ["\\Draft", "\\Seen"]);

      return {
        accountId: account.id,
        accountEmail: account.email,
        draftsFolder,
        uid: typeof appendResult === "object" && appendResult && "uid" in appendResult
          ? appendResult.uid
          : undefined,
        messageId,
        to: params.to,
        cc: params.cc ?? [],
        subject: params.subject,
        note: "Saved to IMAP Drafts only. Not sent — review and send from your email client.",
      };
    });
  }

  async replyDraft(params: ReplyDraftParams): Promise<DraftResult> {
    const account = this.resolveAccount(params.accountId);
    const original = await this.readEmail({
      accountId: account.id,
      uid: params.uid,
      folder: params.folder,
      maxChars: 8000,
      markAsRead: false,
    });

    const selfEmail = account.email.toLowerCase();
    const replyTarget = original.replyTo || original.from;
    const replyTargetBare = extractBareEmail(replyTarget);

    let toList: string[];
    if (replyTargetBare === selfEmail && original.to.length > 0) {
      // Replying to a message sent from this same mailbox: keep original recipients
      toList = original.to;
    } else {
      toList = [replyTarget];
    }

    const toBareSet = new Set(toList.map(extractBareEmail));
    const ccList: string[] = [];

    if (params.replyAll) {
      const candidates = [...original.to, ...original.cc];
      for (const candidate of candidates) {
        const bare = extractBareEmail(candidate);
        if (bare && bare !== selfEmail && !toBareSet.has(bare)) {
          toBareSet.add(bare);
          ccList.push(candidate);
        }
      }
    }

    const subject = params.subjectOverride?.trim()
      ? params.subjectOverride.trim()
      : ensureReplySubject(original.subject);

    const references = [...original.references];
    if (original.messageId && !references.includes(original.messageId)) {
      references.push(original.messageId);
    }

    let finalBody = params.body;
    if (!params.isHtml && params.includeQuotedOriginal !== false && original.bodyText) {
      finalBody += quoteOriginalPlainText({
        from: original.from,
        date: original.date,
        bodyText: original.bodyText,
      });
    }

    const { raw, messageId } = await buildDraftMime({
      fromEmail: account.email,
      fromName: account.displayName,
      to: toList,
      cc: ccList,
      subject,
      body: finalBody,
      isHtml: params.isHtml,
      inReplyTo: original.messageId,
      references,
    });

    return withImapClient(account, this.runtime, async (client) => {
      const draftsFolder = await resolveDraftsFolder(client, account);
      const appendResult = await client.append(draftsFolder, raw, ["\\Draft", "\\Seen"]);

      return {
        accountId: account.id,
        accountEmail: account.email,
        draftsFolder,
        uid: typeof appendResult === "object" && appendResult && "uid" in appendResult
          ? appendResult.uid
          : undefined,
        messageId,
        to: toList,
        cc: ccList,
        subject,
        note: "Threaded reply saved to IMAP Drafts only. Not sent — review and send from your email client.",
      };
    });
  }

  async updateEmailFlags(params: UpdateFlagsParams): Promise<UpdateFlagsResult> {
    const account = this.resolveAccount(params.accountId);
    const folder = params.folder?.trim() || "INBOX";

    if (params.seen === undefined && params.flagged === undefined) {
      throw new Error("Specify at least one of 'seen' or 'flagged' when updating email flags.");
    }

    return withImapClient(account, this.runtime, async (client) => {
      const lock = await client.getMailboxLock(folder, { readOnly: false });
      try {
        const toAdd: string[] = [];
        const toRemove: string[] = [];

        if (params.seen === true) toAdd.push("\\Seen");
        if (params.seen === false) toRemove.push("\\Seen");
        if (params.flagged === true) toAdd.push("\\Flagged");
        if (params.flagged === false) toRemove.push("\\Flagged");

        if (toAdd.length > 0) {
          await client.messageFlagsAdd(String(params.uid), toAdd, { uid: true });
        }
        if (toRemove.length > 0) {
          await client.messageFlagsRemove(String(params.uid), toRemove, { uid: true });
        }

        return {
          accountId: account.id,
          folder,
          uid: params.uid,
          seen: params.seen,
          flagged: params.flagged,
        };
      } finally {
        lock.release();
      }
    });
  }
}
