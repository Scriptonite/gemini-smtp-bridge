import { ImapFlow, type ListResponse } from "imapflow";
import type { ImapRuntimeConfig, MailboxAccountConfig } from "../types.js";

/**
 * Masks any accidental password occurrences in error messages before surfacing them.
 */
export function sanitizeImapError(err: unknown, password?: string): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (!password) return raw;
  return raw.split(password).join("[REDACTED]");
}

export function createImapClient(
  account: MailboxAccountConfig,
  runtime: ImapRuntimeConfig
): ImapFlow {
  const tlsOptions: Record<string, unknown> = {
    rejectUnauthorized: account.rejectUnauthorized,
  };
  if (account.tlsServername) {
    tlsOptions.servername = account.tlsServername;
  }

  return new ImapFlow({
    host: account.host,
    port: account.port,
    secure: account.secure,
    auth: {
      user: account.username,
      pass: account.password,
    },
    tls: tlsOptions,
    logger: false,
    connectionTimeout: runtime.connectTimeoutMs,
    greetingTimeout: runtime.connectTimeoutMs,
    socketTimeout: runtime.commandTimeoutMs,
  });
}

/**
 * Runs an operation with a freshly connected ImapFlow client and always logs out cleanly.
 */
export async function withImapClient<T>(
  account: MailboxAccountConfig,
  runtime: ImapRuntimeConfig,
  fn: (client: ImapFlow) => Promise<T>
): Promise<T> {
  const client = createImapClient(account, runtime);
  // Prevent unhandled 'error' event crashes on abrupt server disconnect
  client.on("error", () => {});

  try {
    await client.connect();
    return await fn(client);
  } catch (err) {
    throw new Error(sanitizeImapError(err, account.password));
  } finally {
    try {
      if (client.usable) {
        await client.logout();
      } else {
        client.close();
      }
    } catch {
      try {
        client.close();
      } catch {
        // ignore close errors
      }
    }
  }
}

/**
 * Resolves the IMAP Drafts folder for a mailbox.
 * Handles cPanel/Dovecot conventions such as `INBOX.Drafts` and `Drafts`,
 * preferring explicit config override and RFC 6154 SPECIAL-USE `\Drafts`.
 */
export async function resolveDraftsFolder(
  client: ImapFlow,
  account: MailboxAccountConfig,
  cachedList?: ListResponse[]
): Promise<string> {
  if (account.draftsFolder && account.draftsFolder.trim() !== "") {
    return account.draftsFolder.trim();
  }

  const folders = cachedList ?? (await client.list());

  // 1. Standard RFC 6154 SPECIAL-USE attribute
  const bySpecialUse = folders.find(
    (f) => f.specialUse === "\\Drafts" || f.flags?.has("\\Drafts")
  );
  if (bySpecialUse) {
    return bySpecialUse.path;
  }

  // 2. Common cPanel/Dovecot & standard folder names
  const byCommonPath = folders.find((f) => {
    const lower = f.path.toLowerCase();
    return lower === "drafts" || lower === "inbox.drafts" || lower === "inbox/drafts";
  });
  if (byCommonPath) {
    return byCommonPath.path;
  }

  // 3. Fallback: match by leaf folder name
  const byLeafName = folders.find((f) => f.name.toLowerCase() === "drafts");
  if (byLeafName) {
    return byLeafName.path;
  }

  // 4. Last resort: create Drafts using server namespace convention
  const inbox = folders.find((f) => f.path.toUpperCase() === "INBOX");
  const delimiter = inbox?.delimiter || ".";
  const hasInboxPrefix = folders.some((f) =>
    f.path.toUpperCase().startsWith(`INBOX${delimiter}`)
  );
  const candidate = hasInboxPrefix ? `INBOX${delimiter}Drafts` : "Drafts";
  await client.mailboxCreate(candidate);
  return candidate;
}

/**
 * Resolves the IMAP Trash folder for a mailbox.
 * Handles cPanel/Dovecot conventions (`INBOX.Trash`, `Trash`, `Deleted Items`),
 * preferring explicit config override and RFC 6154 SPECIAL-USE `\Trash`.
 */
export async function resolveTrashFolder(
  client: ImapFlow,
  account: MailboxAccountConfig,
  cachedList?: ListResponse[]
): Promise<string> {
  if (account.trashFolder && account.trashFolder.trim() !== "") {
    return account.trashFolder.trim();
  }

  const folders = cachedList ?? (await client.list());

  // 1. Standard RFC 6154 SPECIAL-USE attribute
  const bySpecialUse = folders.find(
    (f) => f.specialUse === "\\Trash" || f.flags?.has("\\Trash")
  );
  if (bySpecialUse) {
    return bySpecialUse.path;
  }

  // 2. Common cPanel/Dovecot & IMAP Trash folder paths
  const commonPaths = new Set([
    "trash",
    "inbox.trash",
    "inbox/trash",
    "deleted items",
    "inbox.deleted items",
    "inbox/deleted items",
    "deleted messages",
    "inbox.deleted messages",
    "bin",
  ]);
  const byCommonPath = folders.find((f) => commonPaths.has(f.path.toLowerCase()));
  if (byCommonPath) {
    return byCommonPath.path;
  }

  // 3. Fallback: match by leaf folder name
  const leafNames = new Set(["trash", "deleted items", "deleted messages", "bin"]);
  const byLeafName = folders.find((f) => leafNames.has(f.name.toLowerCase()));
  if (byLeafName) {
    return byLeafName.path;
  }

  // 4. Last resort: create Trash using server namespace convention
  const inbox = folders.find((f) => f.path.toUpperCase() === "INBOX");
  const delimiter = inbox?.delimiter || ".";
  const hasInboxPrefix = folders.some((f) =>
    f.path.toUpperCase().startsWith(`INBOX${delimiter}`)
  );
  const candidate = hasInboxPrefix ? `INBOX${delimiter}Trash` : "Trash";
  await client.mailboxCreate(candidate);
  return candidate;
}
