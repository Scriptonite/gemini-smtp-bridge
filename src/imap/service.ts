import type { FetchMessageObject, ImapFlow, MessageStructureObject, SearchObject } from "imapflow";
import type {
  AccountBriefing,
  AccountInfo,
  CleanupTrashBatch,
  CreateDraftParams,
  DraftResult,
  EmailDetail,
  EmailSummary,
  FolderInfo,
  ImapRuntimeConfig,
  InboxBriefingResult,
  MailboxAccountConfig,
  MailService,
  PreviewCleanupParams,
  PreviewCleanupResult,
  ReplyDraftParams,
  SearchEmailsParams,
  SearchEmailsResult,
  TrashEmailsParams,
  TrashEmailsResult,
  UpdateFlagsParams,
  UpdateFlagsResult,
} from "../types.js";
import { classifyEmail, type ClassifyEmailInput } from "./classifier.js";
import {
  resolveDraftsFolder,
  resolveTrashFolder,
  sanitizeImapError,
  withImapClient,
} from "./client.js";
import {
  buildDraftMime,
  ensureReplySubject,
  extractBareEmail,
  quoteOriginalPlainText,
} from "./mime.js";
import { makeSnippet, parseRawEmail } from "./parser.js";

const CLASSIFICATION_HEADERS = [
  "list-unsubscribe",
  "list-id",
  "precedence",
  "auto-submitted",
  "x-campaign",
  "x-campaignid",
  "x-mailgun-sid",
  "x-sg-eid",
];

function parseClassificationHeaders(rawHeaders?: Buffer): ClassifyEmailInput["headers"] {
  if (!rawHeaders || rawHeaders.length === 0) return undefined;
  const text = rawHeaders.toString("utf8").replace(/\r\n[ \t]+/g, " ");
  const result: NonNullable<ClassifyEmailInput["headers"]> = {};

  for (const line of text.split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();
    if (!val) continue;

    if (key === "list-unsubscribe") result.listUnsubscribe = val;
    else if (key === "list-id") result.listId = val;
    else if (key === "precedence") result.precedence = val;
    else if (key === "auto-submitted") result.autoSubmitted = val;
    else if (
      key === "x-campaign" ||
      key === "x-campaignid" ||
      key === "x-mailgun-sid" ||
      key === "x-sg-eid"
    ) {
      result.xCampaign = true;
    }
  }

  return Object.keys(result).length > 0 ? result : undefined;
}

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

function computeEffectiveBeforeDate(before?: string, olderThanDays?: number): Date | undefined {
  const parsedBefore = parseIsoDate(before);
  const olderCutoff =
    olderThanDays !== undefined && olderThanDays > 0
      ? new Date(Date.now() - olderThanDays * 24 * 60 * 60 * 1000)
      : undefined;

  if (parsedBefore && olderCutoff) {
    return parsedBefore < olderCutoff ? parsedBefore : olderCutoff;
  }
  return parsedBefore ?? olderCutoff;
}

async function buildSummaryFromFetched(
  msg: FetchMessageObject,
  account: MailboxAccountConfig,
  folder: string,
  includeClassification = false
): Promise<EmailSummary> {
  const envelope = msg.envelope;
  const fromList = formatEnvelopeAddresses(envelope?.from);
  const toList = formatEnvelopeAddresses(envelope?.to);
  const flags = msg.flags ?? new Set<string>();
  const dateObj = envelope?.date ?? (msg.internalDate instanceof Date ? msg.internalDate : undefined);

  let preview: string | undefined;
  let bodyForClassification = "";
  if (msg.source && msg.source.length > 0) {
    try {
      const parsed = await parseRawEmail(msg.source, 1200);
      if (parsed.bodyText) {
        bodyForClassification = parsed.bodyText;
        preview = makeSnippet(parsed.bodyText, 220);
      }
    } catch {
      // Partial source chunks can occasionally fail MIME parsing on huge headers; skip preview cleanly.
    }
  }

  const from = fromList[0] ?? "(unknown sender)";
  const subject = envelope?.subject?.trim() || "(no subject)";

  const summary: EmailSummary = {
    accountId: account.id,
    accountEmail: account.email,
    folder,
    uid: msg.uid,
    messageId: envelope?.messageId?.trim() || undefined,
    from,
    to: toList,
    subject,
    date: dateObj ? dateObj.toISOString() : "",
    unread: !flags.has("\\Seen"),
    flagged: flags.has("\\Flagged"),
    answered: flags.has("\\Answered"),
    hasAttachments: hasAttachmentsInStructure(msg.bodyStructure),
    preview,
  };

  if (includeClassification) {
    summary.classification = classifyEmail({
      from,
      subject,
      preview: bodyForClassification || preview,
      headers: parseClassificationHeaders(msg.headers),
    });
  }

  return summary;
}

async function fetchSummariesByUids(
  client: ImapFlow,
  account: MailboxAccountConfig,
  folder: string,
  uids: number[],
  options: { includePreview: boolean; includeClassification?: boolean }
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
  if (options.includePreview) {
    fetchQuery.source = { start: 0, maxLength: 8192 };
  }
  if (options.includeClassification) {
    fetchQuery.headers = CLASSIFICATION_HEADERS;
  }

  const fetched: FetchMessageObject[] = [];
  for await (const msg of client.fetch(uidRange, fetchQuery, { uid: true })) {
    fetched.push(msg);
  }

  const summaries = await Promise.all(
    fetched.map((msg) =>
      buildSummaryFromFetched(msg, account, folder, options.includeClassification ?? false)
    )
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
            const folderList = await client.list();
            const draftsFolder = await resolveDraftsFolder(client, account, folderList);
            const trashFolder = this.runtime.allowTrash
              ? await resolveTrashFolder(client, account, folderList)
              : undefined;
            return {
              connected: true,
              inboxTotal: inboxStatus.messages ?? 0,
              inboxUnread: inboxStatus.unseen ?? 0,
              draftsFolder,
              trashFolder,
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
                { includePreview: true, includeClassification: false }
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
    const limit = Math.min(Math.max(params.limit ?? 15, 1), 100);
    const sinceDate = parseIsoDate(params.since);
    const beforeDate = computeEffectiveBeforeDate(params.before, params.olderThanDays);
    const includeClassification = params.includeClassification ?? false;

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
              return await fetchSummariesByUids(client, account, folder, newestUids, {
                includePreview: true,
                includeClassification,
              });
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

  async previewCleanup(params: PreviewCleanupParams): Promise<PreviewCleanupResult> {
    const folder = params.folder?.trim() || "INBOX";
    const excludeOrders = params.excludeOrders ?? true;
    const excludeFlagged = params.excludeFlagged ?? true;
    const excludeUncertain = params.excludeUncertain ?? true;
    const maxScan = Math.min(Math.max(params.maxScan ?? 100, 1), 250);
    const sinceDate = parseIsoDate(params.since);
    const beforeDate = computeEffectiveBeforeDate(params.before, params.olderThanDays);

    if (
      !params.from?.trim() &&
      !params.query?.trim() &&
      !params.subject?.trim() &&
      !beforeDate &&
      !sinceDate
    ) {
      throw new Error(
        "Specify at least one filter (from, query, subject, older_than_days, before, or since) before previewing cleanup."
      );
    }

    const targets = params.accountId
      ? [this.resolveAccount(params.accountId)]
      : this.accounts;

    const searchCriteria: SearchObject = {};
    if (params.from?.trim()) searchCriteria.from = params.from.trim();
    if (params.subject?.trim()) searchCriteria.subject = params.subject.trim();
    if (sinceDate) searchCriteria.since = sinceDate;
    if (beforeDate) searchCriteria.before = beforeDate;
    if (params.query?.trim()) {
      const q = params.query.trim();
      searchCriteria.or = [{ subject: q }, { body: q }, { from: q }];
    }

    const accountErrors: Array<{ accountId: string; error: string }> = [];
    const perAccountBudget = params.accountId
      ? maxScan
      : Math.max(20, Math.ceil(maxScan / Math.max(1, targets.length)));

    let totalMatched = 0;

    const perAccountScanned = await mapWithConcurrency(
      targets,
      this.runtime.maxConcurrentAccounts,
      async (account): Promise<EmailSummary[]> => {
        try {
          return await withImapClient(account, this.runtime, async (client) => {
            const lock = await client.getMailboxLock(folder, { readOnly: true });
            try {
              const matchedUids = await client.search(searchCriteria, { uid: true });
              const uidArray = Array.isArray(matchedUids) ? matchedUids : [];
              totalMatched += uidArray.length;
              const sliceUids = [...uidArray].sort((a, b) => b - a).slice(0, perAccountBudget);
              return await fetchSummariesByUids(client, account, folder, sliceUids, {
                includePreview: true,
                includeClassification: true,
              });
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

    const allScanned = perAccountScanned.flat().slice(0, maxScan);
    const eligibleToTrash: EmailSummary[] = [];
    const protectedEmails: EmailSummary[] = [];
    const needsReview: EmailSummary[] = [];

    let protectedOrdersCount = 0;
    let protectedSecurityCount = 0;
    let protectedFlaggedCount = 0;

    const batchesMap = new Map<string, CleanupTrashBatch>();

    for (const msg of allScanned) {
      const category = msg.classification?.category ?? "uncertain";

      if (excludeFlagged && msg.flagged) {
        protectedFlaggedCount++;
        protectedEmails.push(msg);
        continue;
      }

      if (excludeOrders && category === "transactional_order") {
        protectedOrdersCount++;
        protectedEmails.push(msg);
        continue;
      }

      if (excludeOrders && category === "account_security") {
        protectedSecurityCount++;
        protectedEmails.push(msg);
        continue;
      }

      if (excludeUncertain && category === "uncertain") {
        needsReview.push(msg);
        continue;
      }

      eligibleToTrash.push(msg);
      const batchKey = `${msg.accountId}::${msg.folder}`;
      let batch = batchesMap.get(batchKey);
      if (!batch) {
        batch = {
          accountId: msg.accountId,
          accountEmail: msg.accountEmail,
          folder: msg.folder,
          uids: [],
        };
        batchesMap.set(batchKey, batch);
      }
      batch.uids.push(msg.uid);
    }

    return {
      generatedAt: new Date().toISOString(),
      criteria: {
        accountId: params.accountId,
        folder,
        from: params.from,
        query: params.query,
        subject: params.subject,
        olderThanDays: params.olderThanDays,
        beforeDate: beforeDate ? beforeDate.toISOString() : undefined,
        excludeOrders,
        excludeFlagged,
        excludeUncertain,
      },
      summary: {
        totalMatched,
        scannedCount: allScanned.length,
        truncated: totalMatched > allScanned.length,
        eligibleToTrashCount: eligibleToTrash.length,
        protectedOrdersCount,
        protectedSecurityCount,
        protectedFlaggedCount,
        needsReviewCount: needsReview.length,
      },
      trashBatches: Array.from(batchesMap.values()),
      // Keep inline preview concise for LLM context; all UIDs are preserved in trashBatches
      eligibleToTrash: eligibleToTrash.slice(0, 60),
      protectedEmails: protectedEmails.slice(0, 40),
      needsReview: needsReview.slice(0, 40),
      accountErrors,
    };
  }

  async trashEmails(params: TrashEmailsParams): Promise<TrashEmailsResult> {
    if (!this.runtime.allowTrash) {
      throw new Error(
        "Moving emails to Trash is disabled on this server. Set ALLOW_TRASH=true in .env to enable it."
      );
    }

    const account = this.resolveAccount(params.accountId);
    const sourceFolder = params.folder?.trim() || "INBOX";
    const protectOrders = params.protectOrders ?? true;
    const protectFlagged = params.protectFlagged ?? true;

    const uniqueUids = Array.from(
      new Set(params.uids.filter((u) => Number.isInteger(u) && u > 0))
    );
    if (uniqueUids.length === 0) {
      throw new Error("Provide at least one valid positive email UID to move to Trash.");
    }
    if (uniqueUids.length > 200) {
      throw new Error("A maximum of 200 UIDs may be moved to Trash per call. Batch larger cleanups.");
    }

    return withImapClient(account, this.runtime, async (client) => {
      const trashFolder = await resolveTrashFolder(client, account);

      if (sourceFolder.toLowerCase() === trashFolder.toLowerCase()) {
        throw new Error(
          `Refusing to trash messages already in "${trashFolder}". Permanent deletion/expunging is intentionally disabled.`
        );
      }

      const lock = await client.getMailboxLock(sourceFolder, { readOnly: false });
      try {
        // Server-side safety verification before moving
        const summaries = await fetchSummariesByUids(client, account, sourceFolder, uniqueUids, {
          includePreview: protectOrders,
          includeClassification: protectOrders,
        });

        const foundByUid = new Map(summaries.map((s) => [s.uid, s]));
        const missingUids = uniqueUids.filter((uid) => !foundByUid.has(uid));
        const skippedProtected: TrashEmailsResult["skippedProtected"] = [];
        const approvedUids: number[] = [];

        for (const uid of uniqueUids) {
          const msg = foundByUid.get(uid);
          if (!msg) continue;

          if (protectFlagged && msg.flagged) {
            skippedProtected.push({
              uid,
              subject: msg.subject,
              from: msg.from,
              reason: "flagged/starred email protected (pass protect_flagged=false to override)",
            });
            continue;
          }

          const category = msg.classification?.category;
          if (
            protectOrders &&
            (category === "transactional_order" || category === "account_security")
          ) {
            skippedProtected.push({
              uid,
              subject: msg.subject,
              from: msg.from,
              reason: `protected ${category}: ${(msg.classification?.reasons ?? []).join(", ")}`,
            });
            continue;
          }

          approvedUids.push(uid);
        }

        if (approvedUids.length > 0) {
          await client.messageMove(approvedUids.join(","), trashFolder, { uid: true });
        }

        return {
          accountId: account.id,
          accountEmail: account.email,
          sourceFolder,
          trashFolder,
          movedCount: approvedUids.length,
          movedUids: approvedUids,
          skippedProtected,
          missingUids,
          note: `Moved ${approvedUids.length} message(s) from "${sourceFolder}" to "${trashFolder}" (not permanently deleted — recoverable from Trash).`,
        };
      } finally {
        lock.release();
      }
    });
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
