export function buildOpenApiSpec(baseUrl: string) {
  return {
    openapi: "3.0.3",
    info: {
      title: "CausalLoop AI Platform API",
      version: "1.0.0",
      description:
        "Production Failure Reconstruction, Root-Cause Investigation, Isolated Replay & Automated Regression Testing API.",
    },
    servers: [{ url: `${baseUrl}/api/v1` }],
    components: {
      securitySchemes: {
        bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
        ingestKey: { type: "apiKey", in: "header", name: "x-causalloop-key" },
      },
    },
    paths: {
      "/auth/register": { post: { summary: "Register user and initial organization" } },
      "/auth/login": { post: { summary: "Login with email and password" } },
      "/auth/logout": { post: { summary: "Revoke refresh session and clear cookie" } },
      "/auth/refresh": { post: { summary: "Rotate refresh token and issue new access token" } },
      "/auth/me": { get: { summary: "Get current authenticated user and memberships" } },
      "/auth/forgot-password": { post: { summary: "Request password reset token" } },
      "/auth/reset-password": { post: { summary: "Complete password reset" } },
      "/organizations": {
        get: { summary: "List organizations for current user" },
        post: { summary: "Create an organization" },
      },
      "/organizations/{id}": { get: { summary: "Get organization details and members" } },
      "/organizations/{id}/members": { patch: { summary: "Invite or update member role" } },
      "/organizations/{id}/audit-logs": { get: { summary: "List organization audit logs" } },
      "/organizations/{id}/usage": { get: { summary: "Get organization usage metrics" } },
      "/projects": {
        get: { summary: "List projects scoped to user organizations" },
        post: { summary: "Create project" },
      },
      "/projects/{id}": {
        get: { summary: "Get project details" },
        patch: { summary: "Update project settings" },
        delete: { summary: "Delete project" },
      },
      "/github/repositories": { get: { summary: "Discover GitHub repositories for user" } },
      "/projects/{id}/repositories": {
        get: { summary: "List connected repositories for project" },
        post: { summary: "Connect repository and analyze TypeScript AST" },
      },
      "/webhooks/github": { post: { summary: "Receive HMAC-verified GitHub webhooks" } },
      "/telemetry/events": { post: { summary: "Ingest single telemetry event" } },
      "/telemetry/batch": { post: { summary: "Ingest batch of telemetry events" } },
      "/projects/{id}/incidents": {
        get: { summary: "List incidents for a project" },
        post: { summary: "Create an incident manually" },
      },
      "/incidents/{id}": { get: { summary: "Get incident details" } },
      "/incidents/{id}/timeline": { get: { summary: "Get reconstructed incident timeline & causal graph" } },
      "/incidents/{id}/investigate": { post: { summary: "Run Gemini root-cause investigation" } },
      "/incidents/{id}/hypotheses": {
        get: { summary: "List incident hypotheses" },
        post: { summary: "Add manual hypothesis" },
      },
      "/hypotheses/{id}": { patch: { summary: "Update hypothesis status or evidence" } },
      "/incidents/{id}/replay": { post: { summary: "Execute isolated deterministic replay" } },
      "/replays/{id}": { get: { summary: "Get replay run details" } },
      "/incidents/{id}/replays": { get: { summary: "List replay runs for incident" } },
      "/incidents/{id}/generate-tests": { post: { summary: "Generate regression test candidate" } },
      "/tests/{id}": { get: { summary: "Get generated test artifact" } },
      "/tests/{id}/execute": { post: { summary: "Execute test against original and patched targets" } },
      "/projects/{id}/pull-requests": { get: { summary: "List tracked pull requests" } },
      "/pull-requests/{id}/verify": { post: { summary: "Verify pull request fix against incidents" } },
    },
  };
}
