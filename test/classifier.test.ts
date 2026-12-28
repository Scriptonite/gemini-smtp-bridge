import { describe, expect, it } from "vitest";
import { classifyEmail } from "../src/imap/classifier.js";

describe("classifyEmail (promotions vs transactional orders)", () => {
  it("classifies typical Target promotional emails as promotion", () => {
    const result = classifyEmail({
      from: "Target <targetnews@em.target.com>",
      subject: "20% off your next order + free shipping on orders over $35!",
      preview:
        "Shop now for Target Circle deals and clearance events. Offer valid through Sunday. Unsubscribe anytime.",
      headers: {
        listUnsubscribe: "<mailto:unsub@em.target.com>",
        precedence: "bulk",
      },
    });

    expect(result.category).toBe("promotion");
    expect(result.confidence).toBe("high");
  });

  it("classifies Kohl's Cash marketing blast as promotion", () => {
    const result = classifyEmail({
      from: "Kohl's <kohls@s.kohls.com>",
      subject: "Earn $10 Kohl's Cash + extra 30% off — final hours!",
      preview:
        "Don't miss out on our weekend sale! Free shipping on orders over $49. View in browser or manage email preferences.",
      headers: {
        listUnsubscribe: "<https://s.kohls.com/unsub>",
        xCampaign: true,
      },
    });

    expect(result.category).toBe("promotion");
    expect(["high", "medium"]).toContain(result.confidence);
  });

  it("protects Target order confirmation even when List-Unsubscribe and promo footers are present", () => {
    const result = classifyEmail({
      from: "Target <orders@oe.target.com>",
      subject: "Thanks for your order #10293847561",
      preview:
        "We've received your order. Order total: $84.23. Estimated delivery: Tuesday. Shop now for 15% off your next order! Unsubscribe.",
      headers: {
        listUnsubscribe: "<https://target.com/prefs>",
        precedence: "bulk",
      },
    });

    expect(result.category).toBe("transactional_order");
    expect(result.confidence).toBe("high");
  });

  it("protects Kohl's shipping and pickup notifications as transactional_order", () => {
    const shipped = classifyEmail({
      from: "Kohl's <orders@kohls.com>",
      subject: "Your Kohl's order has shipped!",
      preview: "Tracking number: 1Z999AA10123456784. Estimated delivery Friday.",
    });
    expect(shipped.category).toBe("transactional_order");

    const pickup = classifyEmail({
      from: "Target <orders@oe.target.com>",
      subject: "Your order is ready for store pickup",
      preview: "Show your pickup code at the Guest Services counter. Order #987654321.",
    });
    expect(pickup.category).toBe("transactional_order");
  });

  it("protects return and refund confirmations as transactional_order", () => {
    const refund = classifyEmail({
      from: "Target <help@target.com>",
      subject: "Your refund has been processed",
      preview: "A refund of $42.19 has been credited back to your original payment method.",
    });

    expect(refund.category).toBe("transactional_order");
  });

  it("protects account verification and billing statements as account_security", () => {
    const code = classifyEmail({
      from: "Target Account <no-reply@target.com>",
      subject: "Your Target verification code",
      preview: "Use one-time passcode 482910 to verify your account sign-in attempt.",
    });

    expect(code.category).toBe("account_security");
  });

  it("marks ambiguous retailer emails as uncertain rather than promotion", () => {
    const ambiguous = classifyEmail({
      from: "Target <orders@oe.target.com>",
      subject: "Quick update regarding your recent visit",
      preview: "We wanted to follow up about your recent store experience.",
    });

    expect(ambiguous.category).toBe("uncertain");
  });
});
