import { simpleParser, type AddressObject, type ParsedMail } from "mailparser";
import type { EmailAttachmentSummary } from "../types.js";

export interface ParsedEmailContent {
  messageId?: string;
  inReplyTo?: string;
  references: string[];
  from: string;
  replyTo?: string;
  to: string[];
  cc: string[];
  subject: string;
  date: string;
  bodyText: string;
  bodyTruncated: boolean;
  attachments: EmailAttachmentSummary[];
}

const HTML_ENTITY_MAP: Record<string, string> = {
  "&nbsp;": " ",
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": "\"",
  "&#39;": "'",
  "&apos;": "'",
};

/**
 * Converts HTML email bodies into clean, readable plain text for LLM context efficiency.
 */
export function htmlToCleanText(html: string): string {
  let text = html
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\/\s*(p|div|tr|li|h[1-6]|blockquote|section|article)\s*>/gi, "\n")
    .replace(/<\s*li\b[^>]*>/gi, "• ")
    .replace(/<[^>]+>/g, " ");

  text = text.replace(/&(?:nbsp|amp|lt|gt|quot|#39|apos);/gi, (entity) => {
    return HTML_ENTITY_MAP[entity.toLowerCase()] ?? entity;
  });

  text = text.replace(/&#(\d+);/g, (_match, dec: string) => {
    const code = Number.parseInt(dec, 10);
    return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : " ";
  });

  text = text.replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => {
    const code = Number.parseInt(hex, 16);
    return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : " ";
  });

  return normalizeWhitespace(text);
}

export function normalizeWhitespace(input: string): string {
  return input
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/[\t\f\v]+/g, " ")
    .replace(/[ ]{2,}/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function makeSnippet(text: string, maxChars = 220): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= maxChars) return flat;
  return `${flat.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

function extractAddressList(field?: AddressObject | AddressObject[]): string[] {
  if (!field) return [];
  const list = Array.isArray(field) ? field : [field];
  const out: string[] = [];
  for (const item of list) {
    for (const addr of item.value ?? []) {
      if (addr.address) {
        out.push(addr.name ? `${addr.name} <${addr.address}>` : addr.address);
      } else if (addr.name) {
        out.push(addr.name);
      }
    }
  }
  return out;
}

function extractReferences(parsed: ParsedMail): string[] {
  if (!parsed.references) return [];
  if (Array.isArray(parsed.references)) {
    return parsed.references.filter((r): r is string => typeof r === "string" && r.trim().length > 0);
  }
  return parsed.references
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export async function parseRawEmail(
  rawSource: Buffer | string,
  maxChars = 12_000
): Promise<ParsedEmailContent> {
  const parsed = await simpleParser(rawSource);

  const rawText =
    parsed.text && parsed.text.trim().length > 0
      ? normalizeWhitespace(parsed.text)
      : typeof parsed.html === "string" && parsed.html.trim().length > 0
        ? htmlToCleanText(parsed.html)
        : "";

  const bodyTruncated = rawText.length > maxChars;
  const bodyText = bodyTruncated ? `${rawText.slice(0, maxChars)}\n\n[Truncated at ${maxChars} characters]` : rawText;

  const fromList = extractAddressList(parsed.from);
  const replyToList = extractAddressList(parsed.replyTo);

  const attachments: EmailAttachmentSummary[] = (parsed.attachments ?? []).map((att) => ({
    filename: att.filename || "unnamed-attachment",
    contentType: att.contentType || "application/octet-stream",
    size: att.size ?? att.content?.length ?? 0,
    contentDisposition: att.contentDisposition,
  }));

  return {
    messageId: parsed.messageId?.trim() || undefined,
    inReplyTo: parsed.inReplyTo?.trim() || undefined,
    references: extractReferences(parsed),
    from: fromList[0] ?? "(unknown sender)",
    replyTo: replyToList[0],
    to: extractAddressList(parsed.to),
    cc: extractAddressList(parsed.cc),
    subject: parsed.subject?.trim() || "(no subject)",
    date: parsed.date ? parsed.date.toISOString() : "",
    bodyText,
    bodyTruncated,
    attachments,
  };
}
