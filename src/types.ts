export interface MailboxAccountConfig {
  /** Short stable identifier referenced by MCP tool calls (e.g. "primary", "support") */
  id: string;
  /** Human-readable display label (e.g. "Primary Business") */
  label: string;
  /** Optional grouping tag (e.g. "cpanel-account-1", "cpanel-account-2") */
  cpanelAccount?: string;
  /** Mailbox email address */
  email: string;
  /** Optional display name used in From header when saving drafts */
  displayName?: string;
  /** IMAP login username (defaults to email address for cPanel mailboxes) */
  username: string;
  /** Mailbox password */
  password: string;
  /** IMAP server host */
  host: string;
  /** IMAP port (default 993) */
  port: number;
  /** Use implicit TLS/SSL (default true for port 993) */
  secure: boolean;
  /** Optional TLS SNI servername override (useful when connecting to localhost/127.0.0.1) */
  tlsServername?: string;
  /** Verify TLS certificates (default true) */
  rejectUnauthorized: boolean;
  /** Optional explicit drafts folder override (otherwise auto-detected via SPECIAL-USE \Drafts) */
  draftsFolder?: string;
  /** Optional explicit trash folder override (otherwise auto-detected via SPECIAL-USE \Trash) */
  trashFolder?: string;
}

export interface ImapRuntimeConfig {
  connectTimeoutMs: number;
  commandTimeoutMs: number;
  maxConcurrentAccounts: number;
  /** When true, enables moving messages to IMAP Trash (never permanently expunges) */
  allowTrash: boolean;
}

export interface OAuthServerConfig {
  publicBaseUrl: string;
  signingSecret: string;
  passphrase: string;
  staticClientId?: string;
  staticClientSecret?: string;
  enableDcr: boolean;
  apiKey?: string;
  accessTokenTtlSec: number;
  refreshTokenTtlSec: number;
  stateFilePath?: string;
}

export interface AppConfig {
  port: number;
  host: string;
  accounts: MailboxAccountConfig[];
  imap: ImapRuntimeConfig;
  oauth: OAuthServerConfig;
}

export interface AccountInfo {
  id: string;
  label: string;
  cpanelAccount?: string;
  email: string;
  displayName?: string;
  host: string;
  port: number;
  status?: {
    connected: boolean;
    inboxTotal?: number;
    inboxUnread?: number;
    draftsFolder?: string;
    trashFolder?: string;
    error?: string;
  };
}

export interface FolderInfo {
  path: string;
  name: string;
  specialUse?: string;
  delimiter: string;
  total?: number;
  unseen?: number;
}

export type EmailCategory =
  | "transactional_order"
  | "account_security"
  | "promotion"
  | "uncertain";

export interface EmailClassification {
  category: EmailCategory;
  confidence: "high" | "medium" | "low";
  reasons: string[];
}

export interface EmailSummary {
  accountId: string;
  accountEmail: string;
  folder: string;
  uid: number;
  messageId?: string;
  from: string;
  to: string[];
  subject: string;
  date: string;
  unread: boolean;
  flagged: boolean;
  answered: boolean;
  hasAttachments: boolean;
  preview?: string;
  classification?: EmailClassification;
}

export interface EmailAttachmentSummary {
  filename: string;
  contentType: string;
  size: number;
  contentDisposition?: string;
}

export interface EmailDetail {
  accountId: string;
  accountEmail: string;
  folder: string;
  uid: number;
  messageId?: string;
  inReplyTo?: string;
  references: string[];
  from: string;
  replyTo?: string;
  to: string[];
  cc: string[];
  subject: string;
  date: string;
  unread: boolean;
  flagged: boolean;
  answered: boolean;
  bodyText: string;
  bodyTruncated: boolean;
  attachments: EmailAttachmentSummary[];
}

export interface AccountBriefing {
  accountId: string;
  label: string;
  cpanelAccount?: string;
  email: string;
  inboxTotal: number;
  inboxUnread: number;
  recentCount: number;
  messages: EmailSummary[];
  error?: string;
}

export interface InboxBriefingResult {
  generatedAt: string;
  daysWindow: number;
  totalUnreadAcrossAccounts: number;
  accounts: AccountBriefing[];
}

export interface SearchEmailsParams {
  accountId?: string;
  folder?: string;
  query?: string;
  from?: string;
  to?: string;
  subject?: string;
  unreadOnly?: boolean;
  flaggedOnly?: boolean;
  since?: string;
  before?: string;
  olderThanDays?: number;
  includeClassification?: boolean;
  limit?: number;
}

export interface SearchEmailsResult {
  results: EmailSummary[];
  accountErrors: Array<{ accountId: string; error: string }>;
}

export interface PreviewCleanupParams {
  accountId?: string;
  folder?: string;
  from?: string;
  query?: string;
  subject?: string;
  olderThanDays?: number;
  since?: string;
  before?: string;
  excludeOrders?: boolean;
  excludeFlagged?: boolean;
  excludeUncertain?: boolean;
  maxScan?: number;
}

export interface CleanupTrashBatch {
  accountId: string;
  accountEmail: string;
  folder: string;
  uids: number[];
}

export interface PreviewCleanupResult {
  generatedAt: string;
  criteria: {
    accountId?: string;
    folder: string;
    from?: string;
    query?: string;
    subject?: string;
    olderThanDays?: number;
    beforeDate?: string;
    excludeOrders: boolean;
    excludeFlagged: boolean;
    excludeUncertain: boolean;
  };
  summary: {
    totalMatched: number;
    scannedCount: number;
    truncated: boolean;
    eligibleToTrashCount: number;
    protectedOrdersCount: number;
    protectedSecurityCount: number;
    protectedFlaggedCount: number;
    needsReviewCount: number;
  };
  trashBatches: CleanupTrashBatch[];
  eligibleToTrash: EmailSummary[];
  protectedEmails: EmailSummary[];
  needsReview: EmailSummary[];
  accountErrors: Array<{ accountId: string; error: string }>;
}

export interface TrashEmailsParams {
  accountId: string;
  uids: number[];
  folder?: string;
  protectOrders?: boolean;
  protectFlagged?: boolean;
  reason?: string;
}

export interface TrashEmailsResult {
  accountId: string;
  accountEmail: string;
  sourceFolder: string;
  trashFolder: string;
  movedCount: number;
  movedUids: number[];
  skippedProtected: Array<{
    uid: number;
    subject: string;
    from: string;
    reason: string;
  }>;
  missingUids: number[];
  note: string;
}

export interface CreateDraftParams {
  accountId: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  body: string;
  isHtml?: boolean;
}

export interface ReplyDraftParams {
  accountId: string;
  uid: number;
  folder?: string;
  body: string;
  replyAll?: boolean;
  subjectOverride?: string;
  isHtml?: boolean;
  includeQuotedOriginal?: boolean;
}

export interface DraftResult {
  accountId: string;
  accountEmail: string;
  draftsFolder: string;
  uid?: number;
  messageId: string;
  to: string[];
  cc: string[];
  subject: string;
  note: string;
}

export interface UpdateFlagsParams {
  accountId: string;
  uid: number;
  folder?: string;
  seen?: boolean;
  flagged?: boolean;
}

export interface UpdateFlagsResult {
  accountId: string;
  folder: string;
  uid: number;
  seen?: boolean;
  flagged?: boolean;
}

export interface MailService {
  listAccounts(checkStatus?: boolean): Promise<AccountInfo[]>;
  getInboxBriefing(options?: {
    accountIds?: string[];
    days?: number;
    maxPerAccount?: number;
    unreadOnly?: boolean;
  }): Promise<InboxBriefingResult>;
  searchEmails(params: SearchEmailsParams): Promise<SearchEmailsResult>;
  previewCleanup(params: PreviewCleanupParams): Promise<PreviewCleanupResult>;
  trashEmails(params: TrashEmailsParams): Promise<TrashEmailsResult>;
  readEmail(params: {
    accountId: string;
    uid: number;
    folder?: string;
    maxChars?: number;
    markAsRead?: boolean;
  }): Promise<EmailDetail>;
  listFolders(accountId: string): Promise<FolderInfo[]>;
  createDraft(params: CreateDraftParams): Promise<DraftResult>;
  replyDraft(params: ReplyDraftParams): Promise<DraftResult>;
  updateEmailFlags(params: UpdateFlagsParams): Promise<UpdateFlagsResult>;
}
