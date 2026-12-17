import { describe, expect, it } from "vitest";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { analyzeRepositoryDirectory, analyzeSourceText } from "../src/index.js";

describe("Repository Analyzer (TypeScript Compiler API)", () => {
  it("extracts functions, classes, imports, exports, routes, and call relationships", () => {
    const code = `
      import express from "express";
      import { chargeCard } from "./payments.js";

      export class OrderController {
        async createOrder(req: any, res: any) {
          return chargeCard(req.body);
        }
      }

      export async function registerRoutes(app: any) {
        app.post("/api/orders", handleCreateOrder);
      }

      export const handleCreateOrder = async () => {
        return chargeCard({});
      };
    `;

    const { analysis, callEdges } = analyzeSourceText("src/orders.ts", code);
    expect(analysis.imports.map((i) => i.specifier)).toEqual(["express", "./payments.js"]);
    expect(analysis.classes[0]?.name).toBe("OrderController");
    expect(analysis.classes[0]?.methods).toEqual(["createOrder"]);
    expect(analysis.functions.map((f) => f.name)).toContain("registerRoutes");
    expect(analysis.functions.map((f) => f.name)).toContain("handleCreateOrder");
    expect(analysis.routes).toHaveLength(1);
    expect(analysis.routes[0]?.method).toBe("POST");
    expect(analysis.routes[0]?.path).toBe("/api/orders");
    expect(callEdges.some((c) => c.callee === "chargeCard")).toBe(true);
  });

  it("resolves internal module dependencies across a directory", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "causalloop-repo-"));
    await fs.mkdir(path.join(tmp, "src"), { recursive: true });
    await fs.writeFile(
      path.join(tmp, "src", "service.ts"),
      `export function helper() { return 42; }\n`
    );
    await fs.writeFile(
      path.join(tmp, "src", "index.ts"),
      `import { helper } from "./service.js";\nexport function main() { return helper(); }\n`
    );

    const report = await analyzeRepositoryDirectory(tmp);
    expect(report.fileCount).toBe(2);
    const internalDep = report.dependencies.find((d) => !d.isExternal);
    expect(internalDep?.sourceFile).toBe("src/index.ts");
    expect(internalDep?.resolvedFile).toBe("src/service.ts");

    await fs.rm(tmp, { recursive: true, force: true });
  });
});
