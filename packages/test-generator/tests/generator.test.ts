import { describe, expect, it } from "vitest";
import { synthesizeRegressionTest, validateTestSyntax } from "../src/index.js";

describe("Regression Test Generator", () => {
  it("validates TypeScript test syntax and rejects invalid syntax", () => {
    const good = validateTestSyntax(`import { it, expect } from "vitest"; it("ok", () => expect(1).toBe(1));`);
    expect(good.valid).toBe(true);

    const bad = validateTestSyntax(`function broken( { return ;;`);
    expect(bad.valid).toBe(false);
    expect(bad.diagnostics.length).toBeGreaterThan(0);
  });

  it("synthesizes a syntactically valid idempotency regression test", () => {
    const candidate = synthesizeRegressionTest({
      incidentId: "inc-payment-dup",
      title: "Duplicate payment on retry",
      framework: "vitest",
      method: "POST",
      route: "/api/payments",
      failureCategory: "idempotency",
    });

    expect(candidate.syntaxValid).toBe(true);
    expect(candidate.validationStatus).toBe("candidate");
    expect(candidate.code).toContain("Idempotency-Key");
    expect(candidate.code).toContain("totalCharges");
  });
});
