# CausalLoop AI — Security Architecture & Controls

## 1. Authentication & Tenant Isolation
- **Password Hashing**: Uses Node.js `crypto.scrypt` with per-user 16-byte random salts and `crypto.timingSafeEqual` verification. Plaintext passwords are never persisted or returned; `passwordHash` uses `select: false` in Mongoose.
- **Session & Refresh-Token Rotation**: Access tokens are short-lived JWTs (`15m`). Refresh tokens are stored only as SHA-256 hashes in `RefreshSession` with `familyId` tracking. Reusing a revoked refresh token revokes the entire token family (`TOKEN_REUSE_DETECTED`).
- **RBAC & IDOR Prevention**: Every organization-owned resource (`Project`, `Repository`, `Incident`, `Hypothesis`, `ReplayRun`, `TestArtifact`, `PullRequest`) carries `organizationId` and is checked via `assertOrgAccess` / `assertProjectAccess` / `assertIncidentAccess` against `OrganizationMember`.
- **Rate Limiting**: Auth endpoints (`/auth/register`, `/auth/login`, `/auth/forgot-password`, `/auth/reset-password`) are protected with `express-rate-limit`.

## 2. Telemetry & Log Redaction
- `@causalloop/node` and `@causalloop/security` redact `authorization`, `cookie`, `set-cookie`, `password`, `apiKey`, `secret`, JWTs, GitHub tokens, and payment card numbers before storage or logging.
- Request bodies are **not** captured by default (`captureRequestBody: false`).
- Telemetry and audit records enforce configurable TTL expiration (`TELEMETRY_RETENTION_DAYS`, `AUDIT_LOG_RETENTION_DAYS`).

## 3. Prompt Injection & AI Grounding
- Repository code and telemetry error messages are treated as **untrusted data**, sanitized via `sanitizeUntrustedText`, and wrapped inside `<untrusted_data source="...">` boundaries.
- `detectPromptInjectionSignals` flags suspicious instruction-override payloads in investigation metadata.
- The deterministic `validateEvidenceGrounding` gate removes any file paths or event IDs cited by the LLM that do not exist in the supplied context, and caps confidence when unverified references occur.
- The AI engine cannot execute shell commands directly.

## 4. Isolated Replay Execution Boundaries
- `apps/replay-runner` executes untrusted target code out-of-process from the API server (`REPLAY_RUNNER_URL` authenticated with `x-replay-token`).
- Production secrets (`GEMINI_API_KEY`, `MONGODB_URI`, `JWT_*`, `GITHUB_*`, `REPLAY_INTERNAL_TOKEN`) are explicitly stripped from the replay subprocess environment.
- Memory (`--max-old-space-size`) and execution timeouts (`timeoutMs`) are strictly enforced; temporary sandbox directories are cleaned up in `finally` blocks.
- In Docker Compose, the `replay-runner` container runs as non-root (`USER runner`), with `no-new-privileges`, `cap_drop: [ALL]`, and a read-only root filesystem.

## 5. GitHub Webhook Integrity
- `/api/v1/webhooks/github` verifies `x-hub-signature-256` against `GITHUB_WEBHOOK_SECRET` using HMAC-SHA256 and `crypto.timingSafeEqual` over the raw request body.
