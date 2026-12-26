import "dotenv/config";
import { loadAppConfig } from "./config.js";
import { ImapMailService } from "./imap/service.js";

async function main(): Promise<void> {
  const config = loadAppConfig(process.env, { requireHttpAuth: false });
  const service = new ImapMailService(config.accounts, config.imap);

  console.log(`Checking ${config.accounts.length} configured IMAP account(s)...\n`);
  const results = await service.listAccounts(true);

  let failures = 0;
  for (const acct of results) {
    const group = acct.cpanelAccount ? ` [${acct.cpanelAccount}]` : "";
    if (acct.status?.connected) {
      console.log(
        `OK   ${acct.id}${group} (${acct.email}) -> ${acct.host}:${acct.port} | ` +
          `INBOX: ${acct.status.inboxUnread} unread / ${acct.status.inboxTotal} total | ` +
          `Drafts: ${acct.status.draftsFolder}`
      );
    } else {
      failures++;
      console.error(
        `FAIL ${acct.id}${group} (${acct.email}) -> ${acct.host}:${acct.port} | ` +
          `Error: ${acct.status?.error ?? "unknown error"}`
      );
    }
  }

  console.log("");
  if (failures > 0) {
    console.error(`${failures} account(s) failed IMAP check.`);
    process.exitCode = 1;
  } else {
    console.log("All configured IMAP accounts connected successfully.");
  }
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exitCode = 1;
});
