import "dotenv/config";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import express, { type Express, type Request, type Response } from "express";
import { SingleUserOAuthService } from "./auth/oauth.js";
import { loadAppConfig } from "./config.js";
import { ImapMailService } from "./imap/service.js";
import { createMailMcpServer } from "./mcp/server.js";
import type { AppConfig, MailService } from "./types.js";

export function createHttpApp(config: AppConfig, mailService: MailService): Express {
  const app = express();
  app.set("trust proxy", 1);
  app.disable("x-powered-by");

  const oauthService = new SingleUserOAuthService(config.oauth);

  // Health endpoint for cPanel / Cloud Run / uptime probes (never leaks secrets or addresses)
  app.get("/health", (_req: Request, res: Response) => {
    res.json({
      status: "ok",
      service: "gemini-imap-drafts-mcp",
      accountsConfigured: config.accounts.length,
      trashEnabled: config.imap.allowTrash,
    });
  });

  // OAuth 2.1 discovery, DCR, consent, token, and revocation routes
  app.use(oauthService.createRouter());

  // Stateless Streamable HTTP MCP endpoint (Google Connected Apps & MCP 2025-11-25)
  app.post(
    "/mcp",
    oauthService.requireAuthMiddleware,
    express.json({ limit: "2mb" }),
    async (req: Request, res: Response) => {
      const server = createMailMcpServer(mailService, {
        allowTrash: config.imap.allowTrash,
      });
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });

      res.on("close", () => {
        void transport.close();
        void server.close();
      });

      try {
        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
      } catch (err) {
        if (!res.headersSent) {
          res.status(500).json({
            jsonrpc: "2.0",
            error: {
              code: -32603,
              message: err instanceof Error ? err.message : "Internal MCP server error",
            },
            id: null,
          });
        }
      }
    }
  );

  // Stateless server: explicitly return 405 Method Not Allowed for GET/DELETE per Google MCP standards
  app.get("/mcp", oauthService.requireAuthMiddleware, (_req: Request, res: Response) => {
    res.setHeader("Allow", "POST");
    res.status(405).json({
      error: "method_not_allowed",
      message: "This MCP server operates in stateless POST-only JSON mode.",
    });
  });

  app.delete("/mcp", oauthService.requireAuthMiddleware, (_req: Request, res: Response) => {
    res.setHeader("Allow", "POST");
    res.status(405).json({
      error: "method_not_allowed",
      message: "This MCP server is stateless and has no sessions to delete.",
    });
  });

  return app;
}

export function startHttpServer(): void {
  const config = loadAppConfig(process.env, { requireHttpAuth: true });
  const mailService = new ImapMailService(config.accounts, config.imap);
  const app = createHttpApp(config, mailService);

  app.listen(config.port, config.host, () => {
    console.log(
      `[gemini-smtp-bridge] Listening on http://${config.host}:${config.port} ` +
        `(public: ${config.oauth.publicBaseUrl}/mcp, accounts: ${config.accounts.length})`
    );
  });
}

// Start automatically when executed directly (`node dist/http.js`) or via cPanel `app.cjs`
const isDirectEntry =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectEntry || process.env.CPANEL_PASSENGER_BOOTSTRAP === "1") {
  startHttpServer();
}
