import crypto from "node:crypto";
import MailComposer from "nodemailer/lib/mail-composer/index.js";

export interface BuildDraftMimeInput {
  fromEmail: string;
  fromName?: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  body: string;
  isHtml?: boolean;
  inReplyTo?: string;
  references?: string[];
}

export interface BuiltDraftMime {
  raw: Buffer;
  messageId: string;
}

export function extractBareEmail(address: string): string {
  const match = address.match(/<([^>]+)>/);
  return (match ? match[1] : address).trim().toLowerCase();
}

export function formatFromHeader(email: string, displayName?: string): string {
  if (!displayName || displayName.trim() === "") return email;
  const safeName = displayName.replace(/["\r\n]/g, "").trim();
  return safeName ? `"${safeName}" <${email}>` : email;
}

export function ensureReplySubject(originalSubject: string): string {
  const trimmed = originalSubject.trim() || "(no subject)";
  return /^re:/i.test(trimmed) ? trimmed : `Re: ${trimmed}`;
}

export function quoteOriginalPlainText(params: {
  from: string;
  date: string;
  bodyText: string;
}): string {
  const headerLine = params.date
    ? `On ${params.date}, ${params.from} wrote:`
    : `${params.from} wrote:`;
  const quotedLines = params.bodyText
    .split("\n")
    .slice(0, 120)
    .map((line) => `> ${line}`)
    .join("\n");
  return `\n\n${headerLine}\n${quotedLines}`;
}

/**
 * Generates an RFC 5322 raw MIME message buffer suitable for IMAP APPEND (\Draft).
 * No SMTP connection is ever created or invoked.
 */
export async function buildDraftMime(input: BuildDraftMimeInput): Promise<BuiltDraftMime> {
  const domain = input.fromEmail.split("@")[1] || "localhost";
  const messageId = `<draft-${crypto.randomUUID()}@${domain}>`;

  const mailOptions: Record<string, unknown> = {
    from: formatFromHeader(input.fromEmail, input.fromName),
    to: input.to.join(", "),
    subject: input.subject,
    messageId,
    date: new Date(),
  };

  if (input.cc && input.cc.length > 0) {
    mailOptions.cc = input.cc.join(", ");
  }
  if (input.bcc && input.bcc.length > 0) {
    mailOptions.bcc = input.bcc.join(", ");
  }
  if (input.inReplyTo) {
    mailOptions.inReplyTo = input.inReplyTo;
  }
  if (input.references && input.references.length > 0) {
    mailOptions.references = input.references.join(" ");
  }

  if (input.isHtml) {
    mailOptions.html = input.body;
  } else {
    mailOptions.text = input.body;
  }

  const composer = new MailComposer(mailOptions);
  const raw = await new Promise<Buffer>((resolve, reject) => {
    composer.compile().build((err, message) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(Buffer.isBuffer(message) ? message : Buffer.from(message));
    });
  });

  return { raw, messageId };
}
