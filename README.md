# gemini-smtp-bridge (IMAP + Drafts MCP Connector)

A standalone, multi-account **IMAP + Drafts** Model Context Protocol (MCP) server built for connecting custom-domain cPanel email accounts (across one or more cPanel accounts on the same server) to **Gemini** (Web, Mobile, Antigravity) and other MCP clients.

> **Safe by design (zero SMTP send, zero permanent deletion):** This connector intentionally does **not** send emails and **never** permanently deletes or empties Trash. By default it is read + drafts only; set `ALLOW_TRASH=true` on any instance where you want Gemini to move unwanted/promotional emails into IMAP **Trash** (while automatically protecting order confirmations, receipts, shipping notices, account security alerts, and starred emails).

## Capabilities (MCP Tools)

| Tool | Purpose |
| --- | --- |
| `list_accounts` | Lists all configured mailboxes, labels, cPanel tags, and live INBOX unread/total counts + detected Drafts/Trash folders |
| `get_inbox_briefing` | Cross-account catch-up across all inboxes in one call (unread counts, recent subjects, senders, clean previews) |
| `search_emails` | Search one or all accounts by keyword, sender, recipient, subject, date range, `older_than_days`, unread/flagged, with optional promotion-vs-order classification |
| `preview_email_cleanup` | Read-only dry-run cleanup scanner: classifies matching emails (e.g., Target or Kohl's > 30 days) into `promotion`, `transactional_order`, `account_security`, or `uncertain` so orders stay protected |
| `trash_emails` | *(Opt-in via `ALLOW_TRASH=true`)* Moves selected UIDs to IMAP **Trash** only (auto-detecting `INBOX.Trash` / `\Trash`) with server-side order & starred protection enabled by default |
| `read_email` | Fetch clean plain-text body, headers, and attachment list (non-destructive peek by default) |
| `list_folders` | Inspect folders and unread/total counts on a specific mailbox |
| `create_draft` | Save a new RFC 5322 email directly into the account's IMAP Drafts folder |
| `reply_draft` | Save a properly threaded reply (`In-Reply-To`, `References`, `Re:` subject, quoted original) into IMAP Drafts |
| `update_email_flags` | Mark messages read/unread or starred/flagged |

## Quick Start on Your cPanel Server (Setup Node.js App)

### 1. Create a dedicated HTTPS subdomain in cPanel
Using a dedicated subdomain ensures Google Gemini can discover OAuth 2.1 `/.well-known/*` metadata at the domain root:

1. In cPanel → **Domains**, create a subdomain such as `mcp.yourdomain.com`.
2. Ensure **AutoSSL / SSL/TLS** issues a valid HTTPS certificate for `mcp.yourdomain.com`.

### 2. Deploy the repository & configure credentials
Clone (or pull via cPanel **Git Version Control**) this repository into an application directory (e.g., `/home/<cpanel_user>/gemini-smtp-bridge`), then create your gitignored `.env` and `accounts.json` files:

```bash
cp .env.example .env
cp accounts.example.json accounts.json
chmod 600 .env accounts.json
```

Generate a strong signing secret and passphrase:

```bash
node -e "console.log('OAUTH_SIGNING_SECRET=' + require('crypto').randomBytes(32).toString('hex'))"
```

Edit **`.env`**:
- Set `PUBLIC_BASE_URL=https://mcp.yourdomain.com` (no trailing slash).
- Set `OAUTH_SIGNING_SECRET` to the generated 64-char hex string.
- Set `MCP_AUTH_PASSPHRASE` to a strong passphrase you will enter once when linking Gemini.
- Set `IMAP_DEFAULT_HOST` to your cPanel server's mail hostname (e.g., `mail.yourdomain.com` or your server's hostname so TLS certificate validation succeeds).

Edit **`accounts.json`** with your 4–5 custom-domain mailboxes across both cPanel accounts:
- Each mailbox only needs `id`, `label`, optional `cpanelAccount`, `email`, optional `displayName`, and `password`.
- All accounts inherit `IMAP_DEFAULT_HOST` / `IMAP_DEFAULT_PORT` (`993`) / `IMAP_DEFAULT_SECURE` (`true`), and you can override `host`, `port`, or `draftsFolder` on any individual account if needed.
- Drafts folders (`INBOX.Drafts`, `Drafts`, etc.) are auto-detected via IMAP `SPECIAL-USE` (`\Drafts`).

### 3. Install, build, and verify all mailboxes
From cPanel Terminal or SSH (inside the app's Node.js virtual environment):

```bash
npm install
npm run build
npm run check:accounts
```

`npm run check:accounts` tests every configured mailbox over IMAPS and prints its unread/total counts and auto-detected Drafts folder.

### 4. Register in cPanel **Setup Node.js App**
1. Open **Setup Node.js App** → **Create Application**.
2. **Node.js version:** 20.x or 22.x.
3. **Application mode:** `Production`.
4. **Application root:** `gemini-smtp-bridge` (your folder path).
5. **Application URL:** `mcp.yourdomain.com` (root `/`).
6. **Application startup file:** `app.cjs`.
7. Click **Create**, then verify health at:
   `https://mcp.yourdomain.com/health`

## Connecting to Gemini (Web & Mobile)

1. Open [gemini.google.com](https://gemini.google.com) on a personal Google account (US, English, Gemini History enabled).
2. Go to **Settings → Connected Apps → Custom apps → Add a custom app**.
3. Enter your MCP server URL:
   ```
   https://mcp.yourdomain.com/mcp
   ```
4. Click **Next**. Gemini discovers OAuth 2.1 metadata automatically and opens your server's authorization page.
5. Enter your `MCP_AUTH_PASSPHRASE` and click **Authorize**.
6. You can now ask Gemini (on web or mobile):
   - *"Catch me up on everything important across all my email accounts from the last 3 days."*
   - *"Search all my inboxes for invoices from Acme."*
   - *"Draft a reply to that email from Sarah on my support account letting her know we'll follow up Monday."*
   - *(When `ALLOW_TRASH=true`)* *"Delete all emails from Target except orders."*
   - *(When `ALLOW_TRASH=true`)* *"Move all Kohl's promotional emails over 30 days old to Trash."*

> **Using static client credentials instead of Dynamic Client Registration:** If you prefer not to use DCR, set `OAUTH_ENABLE_DCR=false`, define `OAUTH_CLIENT_ID` and `OAUTH_CLIENT_SECRET` in `.env`, and enter those under **Advanced features → Show more** in Gemini's Custom App setup dialog.

## Connecting to Antigravity or Local MCP Clients

- **Remote HTTPS (with `MCP_API_KEY` set in `.env`):** Point your client at `https://mcp.yourdomain.com/mcp` with header `Authorization: Bearer <MCP_API_KEY>` (or use the OAuth 2.1 flow directly).
- **Local `stdio` mode:** Run `node dist/stdio.js` as the MCP command (no HTTP port or OAuth secrets required in stdio mode).

## Optional: Cloud Run Deployment

If you ever want to run this on Google Cloud Run instead of cPanel, a production `Dockerfile` is included. Pass your `.env` values and `MAIL_ACCOUNTS_JSON` as environment variables/secrets and set `PUBLIC_BASE_URL` to your Cloud Run HTTPS URL.

## Security Notes

- **Never commit `.env`, `accounts.json`, or `.data/`** — all three are listed in `.gitignore`.
- **Keep `accounts.json` outside your web root on cPanel:** Store it at a path like `/home/<user>/.mcp-secrets/accounts.json` (`chmod 600`) and set `MAIL_ACCOUNTS_FILE=/home/<user>/.mcp-secrets/accounts.json` in `.env`.
- **No SMTP / No Permanent Delete:** This server never sends email and never permanently expunges or empties Trash. When `ALLOW_TRASH=true`, `trash_emails` only moves messages into IMAP Trash and skips order/receipt/security and starred emails by default.
- **Read-only by default:** `get_inbox_briefing`, `search_emails`, `preview_email_cleanup`, and `read_email` open folders read-only so unread flags are preserved unless you explicitly ask to update flags.
- **OAuth 2.1 + PKCE S256:** All remote tokens are HMAC-signed, audience-bound (RFC 8707) to `/mcp`, and revocable via `/oauth/revoke` when you unlink the app in Gemini.
