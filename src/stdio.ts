import "dotenv/config";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadAppConfig } from "./config.js";
import { ImapMailService } from "./imap/service.js";
import { createMailMcpServer } from "./mcp/server.js";

async function main(): Promise<void> {
  const config = loadAppConfig(process.env, { requireHttpAuth: false });
  const mailService = new ImapMailService(config.accounts, config.imap);
  const server = createMailMcpServer(mailService, {
    allowTrash: config.imap.allowTrash,
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("[gemini-smtp-bridge:stdio] Fatal error:", err);
  process.exit(1);
});
