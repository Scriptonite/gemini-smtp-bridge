import { describe, expect, it } from "vitest";
import {
  buildDraftMime,
  ensureReplySubject,
  quoteOriginalPlainText,
} from "../src/imap/mime.js";
import { htmlToCleanText, makeSnippet, parseRawEmail } from "../src/imap/parser.js";

describe("email parsing and draft MIME composition", () => {
  it("converts HTML email bodies to clean readable text", () => {
    const html = `
      <html>
        <head><style>body { color: red; }</style></head>
        <body>
          <p>Hello <strong>Team</strong>,</p>
          <ul><li>Item one &amp; two</li><li>Invoice #42</li></ul>
          <p>Thanks,<br/>Alex</p>
        </body>
      </html>
    `;
    const clean = htmlToCleanText(html);
    expect(clean).toContain("Hello Team ,");
    expect(clean).toContain("• Item one & two");
    expect(clean).toContain("• Invoice #42");
    expect(clean).not.toContain("<style>");
    expect(clean).not.toContain("color: red");
  });

  it("truncates snippets cleanly with ellipsis", () => {
    const snippet = makeSnippet("word ".repeat(100), 40);
    expect(snippet.length).toBeLessThanOrEqual(40);
    expect(snippet.endsWith("…")).toBe(true);
  });

  it("builds RFC 5322 threaded draft MIME that round-trips cleanly through mailparser", async () => {
    const body =
      "Thanks for reaching out — we will review this Monday." +
      quoteOriginalPlainText({
        from: "Client <client@example.org>",
        date: "2026-12-25T12:00:00.000Z",
        bodyText: "Can you check invoice #104?",
      });

    const built = await buildDraftMime({
      fromEmail: "support@domain-one.com",
      fromName: "Support Team",
      to: ["Client <client@example.org>"],
      cc: ["billing@domain-one.com"],
      subject: ensureReplySubject("Invoice #104 Question"),
      body,
      inReplyTo: "<orig-123@example.org>",
      references: ["<root-001@example.org>", "<orig-123@example.org>"],
    });

    expect(built.messageId).toMatch(/^<draft-.+@domain-one\.com>$/);

    const parsed = await parseRawEmail(built.raw);
    expect(parsed.subject).toBe("Re: Invoice #104 Question");
    expect(parsed.from).toContain("support@domain-one.com");
    expect(parsed.to).toEqual(["Client <client@example.org>"]);
    expect(parsed.cc).toEqual(["billing@domain-one.com"]);
    expect(parsed.inReplyTo).toBe("<orig-123@example.org>");
    expect(parsed.references).toEqual([
      "<root-001@example.org>",
      "<orig-123@example.org>",
    ]);
    expect(parsed.bodyText).toContain("we will review this Monday.");
    expect(parsed.bodyText).toContain("> Can you check invoice #104?");
  });

  it("does not double-prefix Re: subjects", () => {
    expect(ensureReplySubject("Re: Status update")).toBe("Re: Status update");
    expect(ensureReplySubject("RE: Status update")).toBe("RE: Status update");
    expect(ensureReplySubject("Status update")).toBe("Re: Status update");
  });
});
