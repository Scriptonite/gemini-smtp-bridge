import type { EmailCategory, EmailClassification } from "../types.js";

export interface ClassifyEmailInput {
  from: string;
  subject: string;
  preview?: string;
  headers?: {
    listUnsubscribe?: string;
    listId?: string;
    precedence?: string;
    autoSubmitted?: string;
    xCampaign?: boolean;
  };
}

/**
 * Phrases that look like order/shipping words on the surface but are actually
 * promotional calls-to-action (e.g. "Free shipping on orders over $35", "20% off your next order").
 */
const PROMO_FALSE_POSITIVE_PATTERNS: RegExp[] = [
  /\bon\s+(?:your\s+)?(?:next|first|future|qualifying|eligible|all|every)\s+orders?\b/i,
  /\borders?\s+(?:of|over|above|\$?\d+\+)\b/i,
  /\bfree\s+(?:standard\s+|2-day\s+|express\s+)?shipping\s+on\b/i,
  /\border\s+(?:now|today|soon|online|ahead|early|by\s+\w+)\b/i,
  /\bpre-?order\s+(?:now|today)\b/i,
  /\boff\s+(?:your\s+)?(?:next\s+|first\s+)?order\b/i,
  /\bwhen\s+you\s+order\b/i,
  /\bready\s+to\s+order\b/i,
];

/**
 * Strong transactional / order confirmation, shipping, pickup, receipt, and return signals.
 */
const ORDER_SUBJECT_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\border\s*(?:#|no\.?|number|id)\s*[:#-]?\s*[a-z0-9-]{4,}/i, label: "order number in subject" },
  { pattern: /\b(?:order|purchase)\s+(?:confirmation|confirmed|received|summary|details|update|receipt)\b/i, label: "order confirmation/update in subject" },
  { pattern: /\b(?:thanks|thank you)\s+for\s+(?:your\s+)?(?:order|purchase|shopping\s+with\s+us)\b/i, label: "order thank-you in subject" },
  { pattern: /\byour\s+(?:[\w'&.-]+\s+)?(?:order|package|shipment|item|items|delivery|pickup)\s+(?:has\s+|have\s+|is\s+|was\s+|will\s+|are\s+)?(?:shipped|on\s+the\s+way|arriving|out\s+for\s+delivery|delivered|ready|confirmed|received|processed|delayed|canceled|cancelled|updated|being\s+prepared)/i, label: "order/shipment status in subject" },
  { pattern: /\b(?:has\s+shipped|have\s+shipped|shipment\s+confirmation|shipping\s+confirmation|out\s+for\s+delivery|has\s+been\s+delivered|package\s+delivered|delivery\s+confirmation|ready\s+for\s+(?:store\s+|curbside\s+)?pickup)\b/i, label: "shipping/delivery/pickup notice in subject" },
  { pattern: /\b(?:e-?receipt|your\s+receipt|sales\s+receipt|payment\s+receipt|digital\s+receipt|invoice\s*(?:#|no\.?|for)?)\b/i, label: "receipt/invoice in subject" },
  { pattern: /\b(?:return\s+(?:confirmation|received|processed|label|approved|update)|refund\s+(?:confirmation|issued|processed|approved|update)|your\s+refund)\b/i, label: "return/refund notice in subject" },
  { pattern: /\b(?:order\s+cancel(?:ed|led|lation)|item\s+backordered|backorder\s+update|tracking\s+(?:number|update))\b/i, label: "order cancellation/backorder/tracking in subject" },
];

const ORDER_BODY_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\border\s*(?:#|no\.?|number|id)\s*[:#-]?\s*[a-z0-9-]{5,}/i, label: "order number in body" },
  { pattern: /\btracking\s*(?:#|no\.?|number|id)\s*[:#-]?\s*[a-z0-9-]{6,}/i, label: "tracking number in body" },
  { pattern: /\b(?:order\s+total|grand\s+total|amount\s+charged|total\s+paid|payment\s+method|billing\s+address|shipping\s+address|estimated\s+delivery|expected\s+delivery)\b/i, label: "order/payment details in body" },
  { pattern: /\b(?:your\s+order\s+(?:has\s+shipped|is\s+confirmed|is\s+ready|was\s+delivered|has\s+been\s+received)|we(?:'ve|\s+have)\s+received\s+your\s+order|thank\s+you\s+for\s+your\s+order|pickup\s+code|ready\s+for\s+pickup)\b/i, label: "transactional fulfillment wording in body" },
  { pattern: /\b(?:return\s+authorization|rma\s*#|refund\s+of\s+\$?\d|credited\s+back\s+to\s+your)\b/i, label: "return/refund details in body" },
];

const ACCOUNT_SECURITY_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\b(?:verification\s+code|security\s+code|one-?time\s+(?:code|passcode|password)|2fa|two-?factor|sign-?in\s+(?:alert|attempt|code)|login\s+alert|password\s+reset|reset\s+your\s+password|confirm\s+your\s+email|verify\s+your\s+(?:account|email))\b/i, label: "account security/verification notice" },
  { pattern: /\b(?:statement\s+is\s+ready|billing\s+statement|autopay|payment\s+due|payment\s+failed|card\s+declined|fraud\s+alert|suspicious\s+activity|tax\s+document|1099|w-2)\b/i, label: "billing/financial account notice" },
];

const PROMO_SUBJECT_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\b\d{1,2}%\s*off\b/i, label: "percentage discount in subject" },
  { pattern: /\b(?:save\s+\$?\d+|up\s+to\s+\d+%\s*off|\$\d+\s+off|bogo|buy\s+one\s+get\s+one|extra\s+\d+%)\b/i, label: "discount/savings offer in subject" },
  { pattern: /\b(?:flash\s+sale|clearance|doorbuster|cyber\s+monday|black\s+friday|weekend\s+sale|semi-?annual\s+sale|final\s+hours|last\s+chance|ends\s+(?:tonight|today|soon)|limited\s+time)\b/i, label: "sale urgency wording in subject" },
  { pattern: /\b(?:coupon|promo\s+code|kohl'?s\s+cash|circle\s+deals?|target\s+circle|weekly\s+ad|hot\s+deals?|top\s+deals?|exclusive\s+offer|special\s+offer|new\s+arrivals|trending\s+now|shop\s+now|don'?t\s+miss|just\s+dropped|price\s+drop|reward\s+waiting|earn\s+\$\d+)\b/i, label: "promotional/marketing wording in subject" },
];

const PROMO_BODY_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\b(?:shop\s+now|view\s+(?:in\s+browser|online)|unsubscribe|manage\s+(?:email\s+)?preferences|email\s+preferences|promotional\s+email|offer\s+valid|exclusions\s+apply|while\s+supplies\s+last|see\s+weekly\s+ad)\b/i, label: "marketing footer/CTA in body" },
  { pattern: /\b(?:\d{1,2}%\s*off|save\s+\$?\d+|kohl'?s\s+cash|promo\s+code|coupon\s+code|clearance\s+event)\b/i, label: "discount wording in body" },
];

const TRANSACTIONAL_SENDER_LOCAL_PATTERN =
  /^(?:orders?|order-?update|receipts?|e-?receipts?|shipping|shipment|delivery|tracking|returns?|refunds?|billing|invoices?|payments?|no-?reply-?orders?|confirmation|support|security|alerts?|account)@/i;

const PROMO_SENDER_LOCAL_PATTERN =
  /^(?:promo|promos|promotions?|offers?|deals?|marketing|newsletter|news|newsletters|hello|shop|store|weeklyad|rewards?|email|info|campaigns?|digest)@/i;

function stripPromoFalsePositives(text: string): string {
  let cleaned = text;
  for (const rx of PROMO_FALSE_POSITIVE_PATTERNS) {
    cleaned = cleaned.replace(rx, " ");
  }
  return cleaned;
}

function extractSenderEmail(from: string): string {
  const match = from.match(/<([^>]+)>/);
  return (match ? match[1] : from).trim().toLowerCase();
}

/**
 * Classifies an email into `transactional_order`, `account_security`, `promotion`, or `uncertain`.
 *
 * Designed to err on the side of safety: transactional order and security signals always take
 * priority over marketing headers (since many retailers include `List-Unsubscribe` on receipts
 * or promo banners in shipping confirmations).
 */
export function classifyEmail(input: ClassifyEmailInput): EmailClassification {
  const subject = input.subject || "";
  const preview = input.preview || "";
  const senderEmail = extractSenderEmail(input.from || "");

  const cleanedSubject = stripPromoFalsePositives(subject);
  const cleanedPreview = stripPromoFalsePositives(preview);

  const orderReasons: string[] = [];
  const securityReasons: string[] = [];
  const promoReasons: string[] = [];

  let orderScore = 0;
  let securityScore = 0;
  let promoScore = 0;

  // 1. Check transactional order signals in subject (highest reliability)
  for (const { pattern, label } of ORDER_SUBJECT_PATTERNS) {
    if (pattern.test(cleanedSubject)) {
      orderScore += 4;
      orderReasons.push(label);
    }
  }

  // 2. Check transactional order signals in body preview
  for (const { pattern, label } of ORDER_BODY_PATTERNS) {
    if (pattern.test(cleanedPreview)) {
      orderScore += 3;
      orderReasons.push(label);
    }
  }

  // 3. Check account/security/billing notices in subject + preview
  for (const { pattern, label } of ACCOUNT_SECURITY_PATTERNS) {
    if (pattern.test(cleanedSubject)) {
      securityScore += 4;
      securityReasons.push(label);
    } else if (pattern.test(cleanedPreview)) {
      securityScore += 2;
      securityReasons.push(label);
    }
  }

  // 4. Sender local-part hints
  if (TRANSACTIONAL_SENDER_LOCAL_PATTERN.test(senderEmail)) {
    orderScore += 2;
    orderReasons.push("transactional sender address");
  } else if (PROMO_SENDER_LOCAL_PATTERN.test(senderEmail)) {
    promoScore += 1;
    promoReasons.push("marketing/promo sender address");
  }

  // 5. Marketing / bulk mailing headers
  if (input.headers?.listUnsubscribe) {
    promoScore += 2;
    promoReasons.push("List-Unsubscribe header");
  }
  if (input.headers?.listId) {
    promoScore += 1;
    promoReasons.push("List-Id header");
  }
  if (
    input.headers?.precedence &&
    /\b(?:bulk|list|junk|marketing)\b/i.test(input.headers.precedence)
  ) {
    promoScore += 2;
    promoReasons.push(`Precedence: ${input.headers.precedence.trim()}`);
  }
  if (input.headers?.xCampaign) {
    promoScore += 1;
    promoReasons.push("marketing campaign header");
  }

  // 6. Promotional keywords in subject & body
  for (const { pattern, label } of PROMO_SUBJECT_PATTERNS) {
    if (pattern.test(subject)) {
      promoScore += 3;
      promoReasons.push(label);
    }
  }
  for (const { pattern, label } of PROMO_BODY_PATTERNS) {
    if (pattern.test(preview)) {
      promoScore += 1;
      promoReasons.push(label);
    }
  }

  // Decision logic — conservative about protecting orders and account notices
  let category: EmailCategory;
  let confidence: "high" | "medium" | "low";
  let reasons: string[];

  if (orderScore >= 4) {
    category = "transactional_order";
    confidence = orderScore >= 6 ? "high" : "medium";
    reasons = orderReasons;
  } else if (securityScore >= 4 && orderScore < 4) {
    category = "account_security";
    confidence = securityScore >= 5 ? "high" : "medium";
    reasons = securityReasons;
  } else if (orderScore >= 2 || securityScore >= 2) {
    // Mixed or mild transactional signal: protect by marking uncertain rather than promotion
    category = "uncertain";
    confidence = "low";
    reasons = [...orderReasons, ...securityReasons, ...promoReasons].slice(0, 5);
  } else if (promoScore >= 4) {
    category = "promotion";
    confidence = promoScore >= 6 ? "high" : "medium";
    reasons = promoReasons;
  } else if (promoScore >= 2) {
    category = "promotion";
    confidence = "low";
    reasons = promoReasons;
  } else {
    category = "uncertain";
    confidence = "low";
    reasons = promoReasons.length > 0 ? promoReasons : ["no strong promotional or order signals"];
  }

  return {
    category,
    confidence,
    reasons: Array.from(new Set(reasons)).slice(0, 5),
  };
}
