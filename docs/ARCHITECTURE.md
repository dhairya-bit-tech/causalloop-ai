# CausalLoop AI — Architecture Documentation

## 1. High-Level Topology

CausalLoop AI is structured as a strict TypeScript monorepo separating the user-facing dashboard, REST/WebSocket control plane, background workers, isolated replay execution plane, and reusable core engines:

- **`apps/web`** (`@causalloop/web`): React 18, Vite, Tailwind CSS dark-first UI, TanStack Query, Zustand, React Flow (module & causal graphs), Monaco Editor (regression test editor/preview), Recharts (analytics), Socket.IO client.
- **`apps/api`** (`@causalloop/api`): Express REST API (`/api/v1`), JWT + refresh-token rotation auth, RBAC (`owner | admin | developer | viewer`), MongoDB/Mongoose persistence, Socket.IO real-time hub, OpenAPI spec (`/api/v1/docs/openapi.json`).
- **`apps/worker`** (`@causalloop/worker`): BullMQ workers for asynchronous telemetry ingestion, failure reconstruction, and PR verification when Redis is active (with explicit local async queue fallback when `QUEUE_DRIVER=auto` and Redis is unavailable).
- **`apps/replay-runner`** (`@causalloop/replay-runner`): Isolated execution service (`:4001`) responsible for running controlled HTTP replay sequences with failure injection and executing generated regression tests against original and patched codebases.
- **`packages/shared`**: Environment validation (`loadEnv`), structured JSON logger with automatic redaction, Zod schemas, TypeScript domain types, and `LocalObjectStorage` / `S3CompatibleObjectStorage` adapters.
- **`packages/security`**: Secret/PII redaction (`redactHeaders`, `redactObject`, `redactString`), prompt-injection delimiter isolation (`wrapUntrustedDataBlock`), and GitHub HMAC-SHA256 webhook verification.
- **`packages/telemetry-sdk`** (`@causalloop/node`): Installable Node.js SDK with `AsyncLocalStorage` trace context propagation, OpenTelemetry span interop, Express request/error middleware, DB operation tracking, sampling, batching, retries, and offline buffering.
- **`packages/repository-analyzer`**: TypeScript Compiler API static AST parser extracting functions, classes, imports, exports, Express routes, call edges, and module dependency graphs without executing untrusted repository code.
- **`packages/failure-engine`**: Deterministic timeline reconstructor and `DirectedGraph` engine (BFS dependency traversal, 3-color DFS cycle detection, DAG critical-path analysis, missing-span & clock-skew detection, strict separation of `observed` vs `inferred` provenance).
- **`packages/ai-engine`**: Multi-agent Gemini investigation orchestrator (Incident Analyst, Code Investigator, Hypothesis Generator, deterministic Evidence Validator, Test Engineer) with prompt versioning, Zod output validation, and retry/backoff.
- **`packages/test-generator`**: Synthesizes and TypeScript-validates Vitest/Jest/Supertest regression tests.

## 2. Core Data Flow

1. **Telemetry Collection**: Instrumented service sends batched, redacted events via `@causalloop/node` -> `POST /api/v1/telemetry/batch`.
2. **Correlation & Reconstruction**: Events are normalized, deduplicated (`projectId + eventId` unique index), aggregated into `Trace` documents, correlated into `Incident` records, and processed by `@causalloop/failure-engine` to build the deterministic timeline and causal graph.
3. **AI Investigation**: `@causalloop/ai-engine` packages reconstructed context + AST-matched source snippets inside `<untrusted_data>` fences, runs Gemini agents, and strips any hallucinated file paths or event IDs before persisting `Hypothesis` documents.
4. **Isolated Replay & Test Verification**: `apps/replay-runner` executes controlled HTTP steps + failure injections against both original and patched app directories, then runs generated Vitest/Supertest tests against both versions. A test is marked `validated` only when the original fails and the patched version passes.
5. **PR Verification**: GitHub webhooks (`x-hub-signature-256`) or manual triggers map changed files to affected routes/incidents and produce an evidence-backed `VerificationReport`.
