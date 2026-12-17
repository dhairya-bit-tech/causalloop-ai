# CausalLoop AI

**AI-Powered Production Failure Reconstruction, Root-Cause Investigation & Automated Regression Testing Platform**

CausalLoop AI correlates runtime telemetry across services, deterministically reconstructs failure timelines and causal graphs, runs evidence-grounded Gemini root-cause investigations, reproduces failures inside isolated replay environments, generates regression tests, and verifies fixes across original and patched commits.

> **Core Philosophy:** Never claim software works or why it failed without execution evidence. Observed runtime events are strictly separated from inferred relationships.

---

## Architecture

```
causalloop/
├── apps/
│   ├── api/                 # Express REST API (/api/v1), Auth/RBAC, Socket.IO, OpenAPI
│   ├── worker/              # BullMQ workers for async ingestion, reconstruction & PR checks
│   ├── replay-runner/       # Isolated execution & failure-injection runner (:4001)
│   └── web/                 # React 18 + Vite + Tailwind + React Flow + Monaco + Recharts
├── packages/
│   ├── shared/              # Env validation, structured JSON logger, Zod schemas, storage, types
│   ├── security/            # PII/secret redaction, prompt-injection guards, GitHub HMAC
│   ├── telemetry-sdk/       # @causalloop/node SDK + OpenTelemetry trace integration
│   ├── repository-analyzer/ # TypeScript Compiler API AST & dependency graph analyzer
│   ├── failure-engine/      # Deterministic timeline & DirectedGraph causal reconstruction
│   ├── ai-engine/           # Multi-agent Gemini investigation with Zod & grounding gate
│   └── test-generator/      # Vitest/Jest/Supertest regression test generator & validator
├── sample-app/              # Standalone Express app with 5 reproducible bugs + patched/ fixes
├── netlify/functions/       # Serverless API adapter for Netlify hosting
├── infrastructure/
│   ├── docker/              # Service Dockerfiles
│   └── scripts/run-demo.ts  # End-to-end automated verification demo script
└── docs/
    ├── ARCHITECTURE.md
    ├── SECURITY.md
    └── DEMO_WALKTHROUGH.md
```

---

## Local Development Setup

1. Copy `.env.example` to `.env` and configure secrets (`JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `MONGODB_URI`, optional `GEMINI_API_KEY`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_WEBHOOK_SECRET`).
2. Ensure MongoDB is running (`MONGODB_URI`, default `mongodb://127.0.0.1:27017/causalloop`).
3. Install and build all workspace packages:
   ```bash
   npm install
   npm run build:packages
   ```
4. Run all services locally:
   ```bash
   npm run dev
   ```
5. Run the sample buggy application & end-to-end demo script:
   ```bash
   npm run sample:start
   npm run sample:demo
   ```
6. Run the full test suite and TypeScript strict checks:
   ```bash
   npm run test
   npm run lint
   ```

Or start the full stack with Docker Compose:
```bash
docker compose up --build
```

---

## Cloud Deployment & Explicit Limitations

- **Netlify Deployment (`netlify.toml` + `netlify/functions/api.mts`)**: Serves the production React dashboard (`apps/web/dist`) and mounts the `/api/v1/*` Express gateway via Netlify Functions. Set `MONGODB_URI` (e.g., MongoDB Atlas), `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, and `GEMINI_API_KEY` in Netlify Environment Variables for full database persistence and live Gemini investigations.
- **Local Windows / Serverless Fallbacks**:
  - When Redis is unavailable and `QUEUE_DRIVER=auto`, `QueueManager` falls back explicitly to an in-process async queue with retry and dead-letter buffering.
  - When Docker is unavailable and `REPLAY_ISOLATION_MODE=auto`, `@causalloop/replay-runner` runs in `subprocess_fallback` mode (temp sandbox directory, stripped production secrets, memory/time limits) and labels results with `sandboxMode: "subprocess_fallback"` rather than claiming container isolation.
  - Real-time Socket.IO updates require a long-lived Node runtime (`apps/api` or Docker Compose); serverless functions serve REST requests synchronously.
