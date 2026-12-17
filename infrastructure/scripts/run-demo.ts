import path from "node:path";

const API_BASE = process.env.API_BASE_URL ? `${process.env.API_BASE_URL}/api/v1` : "http://localhost:4000/api/v1";

async function req<T>(endpoint: string, init: RequestInit = {}, token?: string): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(init.headers as Record<string, string> | undefined),
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${API_BASE}${endpoint}`, { ...init, headers });
  const body = await res.json();
  if (!res.ok) {
    throw new Error(`${endpoint} failed (${res.status}): ${JSON.stringify(body)}`);
  }
  return body as T;
}

async function main() {
  const email = `demo-${Date.now()}@causalloop.dev`;
  console.log("1. Registering demo user & organization...");
  const reg = await req<{ accessToken: string; organization: { id: string } }>("/auth/register", {
    method: "POST",
    body: JSON.stringify({
      name: "CausalLoop Demo",
      email,
      password: "Password123!",
      organizationName: "CausalLoop Demo Org",
    }),
  });
  const token = reg.accessToken;

  console.log("2. Creating sample project...");
  const project = await req<{ _id: string; ingestKey: string }>(
    "/projects",
    {
      method: "POST",
      body: JSON.stringify({
        organizationId: reg.organization.id,
        name: "Sample Orders Platform (Demo)",
        description: "Demo project attached to sample-app",
        environment: "development",
      }),
    },
    token
  );

  const sampleDir = path.resolve(process.cwd(), "sample-app");
  console.log("3. Connecting sample-app repository & running TypeScript AST analysis...");
  const repoRes = await req<{ repository: { _id: string }; analysis: { fileCount: number; routes: unknown[] } }>(
    `/projects/${project._id}/repositories`,
    {
      method: "POST",
      body: JSON.stringify({
        fullName: "causalloop/sample-buggy-app",
        defaultBranch: "main",
        localPath: sampleDir,
        provider: "local",
      }),
    },
    token
  );
  console.log(`   Analyzed ${repoRes.analysis.fileCount} files, discovered ${repoRes.analysis.routes.length} routes.`);

  console.log("4. Sending real telemetry batch...");
  await req(
    "/telemetry/batch?sync=true",
    {
      method: "POST",
      headers: { "x-causalloop-key": project.ingestKey },
      body: JSON.stringify({
        events: [
          {
            eventId: `demo-req-${Date.now()}`,
            projectId: project._id,
            traceId: "demo-trace-db-timeout",
            spanId: "span-1",
            service: "sample-orders-service",
            environment: "development",
            type: "http_request",
            timestamp: new Date().toISOString(),
            method: "POST",
            route: "/api/orders/query",
          },
          {
            eventId: `demo-err-${Date.now()}`,
            projectId: project._id,
            traceId: "demo-trace-db-timeout",
            spanId: "span-2",
            parentSpanId: "span-1",
            service: "sample-orders-service",
            environment: "development",
            type: "error",
            timestamp: new Date(Date.now() + 5000).toISOString(),
            durationMs: 5000,
            statusCode: 500,
            route: "/api/orders/query",
            errorName: "MongoNetworkTimeoutError",
            errorMessage: "connection timed out after 5000ms",
          },
        ],
      }),
    },
    token
  );

  const incidents = await req<{ items: Array<{ _id: string; title: string }> }>(
    `/projects/${project._id}/incidents`,
    {},
    token
  );
  const incident = incidents.items[0]!;
  console.log(`5. Reconstructing timeline for incident: ${incident.title} (${incident._id})`);
  const timeline = await req<{ completeness: string; timeline: unknown[] }>(
    `/incidents/${incident._id}/timeline`,
    {},
    token
  );
  console.log(`   Timeline completeness=${timeline.completeness}, entries=${timeline.timeline.length}`);

  console.log("6. Executing isolated replay (original vs patched)...");
  const replay = await req<{ comparisonSummary: unknown }>(
    `/incidents/${incident._id}/replay`,
    {
      method: "POST",
      body: JSON.stringify({
        targetMode: "compare",
        localAppPath: sampleDir,
        patchedAppPath: path.join(sampleDir, "patched"),
        requests: [{ method: "POST", path: "/api/orders/query", expectedStatus: 503 }],
        failureInjections: [{ type: "db_timeout" }],
      }),
    },
    token
  );
  console.log("   Replay result:", replay.comparisonSummary);

  console.log("7. Generating & executing regression test...");
  const testArt = await req<{ _id: string; fileName: string }>(
    `/incidents/${incident._id}/generate-tests`,
    {
      method: "POST",
      body: JSON.stringify({ framework: "vitest", targetEndpoint: "/api/orders/query" }),
    },
    token
  );
  const executed = await req<{ validationStatus: string }>(
    `/tests/${testArt._id}/execute`,
    {
      method: "POST",
      body: JSON.stringify({
        targetMode: "both",
        originalPath: sampleDir,
        patchedPath: path.join(sampleDir, "patched"),
      }),
    },
    token
  );
  console.log(`   Regression test ${testArt.fileName} status: ${executed.validationStatus}`);
  console.log("Demo workflow completed successfully!");
}

main().catch((err) => {
  console.error("Demo failed:", err);
  process.exit(1);
});
