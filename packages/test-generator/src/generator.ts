import ts from "typescript";
import type { TestFramework } from "@causalloop/shared";

export interface SyntaxValidationResult {
  valid: boolean;
  diagnostics: string[];
}

export interface GenerateTestInput {
  incidentId: string;
  title: string;
  framework: TestFramework;
  method?: string;
  route?: string;
  requestBody?: unknown;
  expectedStatus?: number;
  failureCategory?: "db_timeout" | "idempotency" | "race_condition" | "contract_mismatch" | "retry_storm" | "generic";
  aiSuggestedCode?: string;
}

export interface GeneratedTestCandidate {
  framework: TestFramework;
  fileName: string;
  code: string;
  syntaxValid: boolean;
  syntaxDiagnostics: string[];
  validationStatus: "candidate" | "syntax_invalid";
  generationSource: "ai" | "scenario_synthesizer";
}

export function validateTestSyntax(code: string, fileName = "regression.test.ts"): SyntaxValidationResult {
  const result = ts.transpileModule(code, {
    fileName,
    reportDiagnostics: true,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.NodeNext,
      strict: true,
    },
  });

  const diagnostics = (result.diagnostics ?? []).map((d) =>
    ts.flattenDiagnosticMessageText(d.messageText, "\n")
  );

  // Also ensure the file parses into an actual AST with at least one statement
  const sf = ts.createSourceFile(fileName, code, ts.ScriptTarget.ES2022, true);
  if (sf.statements.length === 0) {
    diagnostics.push("Generated test contains no executable statements.");
  }

  return {
    valid: diagnostics.length === 0,
    diagnostics,
  };
}

function buildFrameworkHeader(framework: TestFramework): string {
  if (framework === "jest") {
    return `import request from "supertest";\n// Run with Jest against target Express app export`;
  }
  if (framework === "supertest") {
    return `import { describe, it, expect } from "vitest";\nimport request from "supertest";`;
  }
  return `import { describe, it, expect } from "vitest";\nimport request from "supertest";`;
}

export function synthesizeRegressionTest(input: GenerateTestInput): GeneratedTestCandidate {
  const framework = input.framework;
  const method = (input.method ?? "POST").toLowerCase();
  const route = input.route ?? "/api/orders";
  const slug = input.incidentId.replace(/[^a-zA-Z0-9_-]/g, "_");
  const fileName = `causalloop-${slug}.regression.test.ts`;

  if (input.aiSuggestedCode && input.aiSuggestedCode.trim().length > 20) {
    const syntax = validateTestSyntax(input.aiSuggestedCode, fileName);
    if (syntax.valid) {
      return {
        framework,
        fileName,
        code: input.aiSuggestedCode,
        syntaxValid: true,
        syntaxDiagnostics: [],
        validationStatus: "candidate",
        generationSource: "ai",
      };
    }
  }

  const header = buildFrameworkHeader(framework);
  const bodyJson = JSON.stringify(input.requestBody ?? { orderId: "ord-regression-1", amount: 100 });
  const expectedStatus = input.expectedStatus ?? 200;

  let testBody = "";
  if (input.failureCategory === "idempotency") {
    testBody = `
  it("prevents duplicate processing for identical idempotency key (${input.title})", async () => {
    const { createApp } = await import("./src/app.js");
    const app = createApp();
    const key = "idem-regression-" + Date.now();
    const first = await request(app)
      .${method}("${route}")
      .set("Idempotency-Key", key)
      .send(${bodyJson});
    const second = await request(app)
      .${method}("${route}")
      .set("Idempotency-Key", key)
      .send(${bodyJson});

    expect(first.status).toBeLessThan(500);
    expect(second.status).toBeLessThan(500);
    expect(second.body.duplicate).toBe(true);
    expect(second.body.totalCharges).toBe(1);
  });`;
  } else if (input.failureCategory === "race_condition") {
    testBody = `
  it("maintains atomic inventory/order state under concurrent updates (${input.title})", async () => {
    const { createApp } = await import("./src/app.js");
    const app = createApp();
    const responses = await Promise.all([
      request(app).${method}("${route}").send(${bodyJson}),
      request(app).${method}("${route}").send(${bodyJson}),
    ]);
    const successes = responses.filter((r) => r.status >= 200 && r.status < 300);
    expect(successes.length).toBeLessThanOrEqual(1);
    expect(responses.every((r) => r.status < 500)).toBe(true);
  });`;
  } else if (input.failureCategory === "db_timeout") {
    testBody = `
  it("handles database timeout gracefully without crashing (${input.title})", async () => {
    const { createApp } = await import("./src/app.js");
    const app = createApp({ simulateDbTimeout: true });
    const res = await request(app).${method}("${route}").send(${bodyJson});
    expect(res.status).toBe(503);
    expect(res.body.error).toBeDefined();
    expect(res.body.handledTimeout).toBe(true);
  });`;
  } else if (input.failureCategory === "contract_mismatch") {
    testBody = `
  it("returns valid typed API contract fields (${input.title})", async () => {
    const { createApp } = await import("./src/app.js");
    const app = createApp();
    const res = await request(app).${method}("${route}").send(${bodyJson});
    expect(res.status).toBe(${expectedStatus});
    expect(typeof res.body.invoiceId).toBe("string");
    expect(typeof res.body.totalCents).toBe("number");
  });`;
  } else if (input.failureCategory === "retry_storm") {
    testBody = `
  it("bounds retries with backoff and avoids retry storms on 4xx (${input.title})", async () => {
    const { createApp } = await import("./src/app.js");
    const app = createApp({ upstreamStatus: 400 });
    const res = await request(app).${method}("${route}").send(${bodyJson});
    expect(res.status).toBe(400);
    expect(res.body.attempts).toBe(1);
  });`;
  } else {
    testBody = `
  it("reproduces and verifies fix for incident ${input.incidentId}", async () => {
    const { createApp } = await import("./src/app.js");
    const app = createApp();
    const res = await request(app).${method}("${route}").send(${bodyJson});
    expect(res.status).toBe(${expectedStatus});
  });`;
  }

  const code = `${header}

describe("CausalLoop Regression: ${input.title.replace(/"/g, '\\"')}", () => {${testBody}
});
`;

  const syntax = validateTestSyntax(code, fileName);
  return {
    framework,
    fileName,
    code,
    syntaxValid: syntax.valid,
    syntaxDiagnostics: syntax.diagnostics,
    validationStatus: syntax.valid ? "candidate" : "syntax_invalid",
    generationSource: "scenario_synthesizer",
  };
}
