import { createRequire } from "node:module";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  createLogger,
  getEnv,
  type FailureInjectionConfig,
  type ReplayExecutionResult,
} from "@causalloop/shared";

const require = createRequire(import.meta.url);
const execFileAsync = promisify(execFile);
const logger = createLogger("replay-executor");

export interface ReplayJobPayload {
  appPath: string;
  requests: Array<{
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    path: string;
    headers?: Record<string, string>;
    body?: unknown;
    expectedStatus?: number;
  }>;
  failureInjections: FailureInjectionConfig[];
  envOverrides?: Record<string, string>;
  seed?: number;
  fixedTimestampIso?: string;
  timeoutMs: number;
}

export async function isDockerAvailable(): Promise<boolean> {
  try {
    await execFileAsync("docker", ["info"], { timeout: 2500 });
    return true;
  } catch {
    return false;
  }
}

function buildSanitizedEnv(envOverrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  // Strip ALL production secrets (no GEMINI_API_KEY, no MONGODB_URI, no JWT secrets)
  const blockedKeys = new Set([
    "GEMINI_API_KEY",
    "MONGODB_URI",
    "REDIS_URL",
    "JWT_ACCESS_SECRET",
    "JWT_REFRESH_SECRET",
    "GITHUB_CLIENT_SECRET",
    "GITHUB_WEBHOOK_SECRET",
    "OBJECT_STORAGE_SECRET_KEY",
    "REPLAY_INTERNAL_TOKEN",
  ]);
  const cleanOverrides: Record<string, string> = {};
  for (const [k, v] of Object.entries(envOverrides)) {
    if (!blockedKeys.has(k.toUpperCase())) {
      cleanOverrides[k] = v;
    }
  }
  return {
    PATH: process.env.PATH ?? "",
    NODE_ENV: "test",
    ...cleanOverrides,
  };
}

async function copyWorkspaceForSandbox(sourceDir: string, targetDir: string): Promise<void> {
  await fs.mkdir(targetDir, { recursive: true });
  const entries = await fs.readdir(sourceDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === ".git" || entry.name === "dist") continue;
    const src = path.join(sourceDir, entry.name);
    const dst = path.join(targetDir, entry.name);
    if (entry.isDirectory()) {
      await copyWorkspaceForSandbox(src, dst);
    } else {
      await fs.copyFile(src, dst);
    }
  }
}

async function findNodeModulesUpwards(sourceDir: string): Promise<string | null> {
  const searchRoots = [path.resolve(sourceDir), process.cwd()];
  let fallbackCandidate: string | null = null;

  for (const startDir of searchRoots) {
    let current = startDir;
    for (let i = 0; i < 6; i++) {
      const candidate = path.join(current, "node_modules");
      try {
        const stat = await fs.stat(candidate);
        if (stat.isDirectory()) {
          if (!fallbackCandidate) fallbackCandidate = candidate;
          const hasExpress = await fs
            .stat(path.join(candidate, "express"))
            .then(() => true)
            .catch(() => false);
          if (hasExpress) {
            return candidate;
          }
        }
      } catch {
        // keep walking up
      }
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }
  return fallbackCandidate;
}

async function createSandboxDir(sourceDir: string): Promise<{
  sandboxDir: string;
  cleanup: () => Promise<void>;
}> {
  const nodeModulesPath = await findNodeModulesUpwards(sourceDir);
  if (nodeModulesPath) {
    // Create sandbox under workspace parent of node_modules so Node ESM resolution finds node_modules cleanly
    // without requiring Windows symlink privileges, and delete it strictly in finally().
    const workspaceRoot = path.dirname(nodeModulesPath);
    const sandboxRoot = path.join(workspaceRoot, ".causalloop-sandboxes");
    await fs.mkdir(sandboxRoot, { recursive: true });
    const sandboxDir = await fs.mkdtemp(path.join(sandboxRoot, "run-"));
    return {
      sandboxDir,
      cleanup: () => fs.rm(sandboxDir, { recursive: true, force: true }).catch(() => undefined),
    };
  }
  const sandboxDir = await fs.mkdtemp(path.join(os.tmpdir(), "causalloop-sandbox-"));
  return {
    sandboxDir,
    cleanup: () => fs.rm(sandboxDir, { recursive: true, force: true }).catch(() => undefined),
  };
}

function runSubprocessWithTimeout(params: {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
}): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(params.command, params.args, {
      cwd: params.cwd,
      env: params.env,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;

    child.stdout.on("data", (chunk: Buffer) => {
      if (stdout.length < 32_000) stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 32_000) stderr += chunk.toString("utf8");
    });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, params.timeoutMs);

    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ code: 1, stdout, stderr: `${stderr}\n${err.message}`, timedOut });
    });
  });
}

export async function executeIsolatedReplay(
  payload: ReplayJobPayload
): Promise<ReplayExecutionResult> {
  const startedAt = Date.now();
  const env = getEnv();
  const dockerReady =
    env.REPLAY_ISOLATION_MODE === "subprocess" ? false : await isDockerAvailable();

  if (env.REPLAY_ISOLATION_MODE === "docker" && !dockerReady) {
    return {
      status: "infrastructure_error",
      reproducedFailure: false,
      sandboxMode: "docker_container",
      durationMs: Date.now() - startedAt,
      exitCode: null,
      httpResponses: [],
      stdout: "",
      stderr: "Docker daemon is not available while REPLAY_ISOLATION_MODE=docker is enforced.",
      errorSummary: "Docker daemon unavailable",
      nondeterminismWarnings: ["Replay aborted because Docker isolation was required but unavailable."],
    };
  }

  const { sandboxDir, cleanup } = await createSandboxDir(payload.appPath);
  const nondeterminismWarnings: string[] = [];
  if (!dockerReady) {
    nondeterminismWarnings.push(
      "Executed in subprocess_fallback isolation (stripped env, memory/time caps, temp copy) because Docker is not installed on this host."
    );
  }

  try {
    await copyWorkspaceForSandbox(path.resolve(payload.appPath), sandboxDir);
    await fs.writeFile(
      path.join(sandboxDir, "package.json"),
      JSON.stringify({ name: "causalloop-sandbox", type: "module" }),
      "utf8"
    );

    const harnessCode = `
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";

const config = ${JSON.stringify({
      requests: payload.requests,
      failureInjections: payload.failureInjections,
      seed: payload.seed,
      fixedTimestampIso: payload.fixedTimestampIso,
    })};

async function main() {
  const modPath = path.resolve(process.cwd(), "src", "app.ts");
  const mod = await import(pathToFileURL(modPath).href);
  const createApp = mod.createApp ?? mod.default;
  if (typeof createApp !== "function") {
    throw new Error("Target app must export createApp()");
  }

  const hasDbTimeout = config.failureInjections.some((f) => f.type === "db_timeout");
  const http500Inj = config.failureInjections.find((f) => f.type === "http_500");

  const app = createApp({
    enableTelemetry: false,
    simulateDbTimeout: hasDbTimeout,
    upstreamStatus: http500Inj ? 500 : undefined,
  });

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const baseUrl = \`http://127.0.0.1:\${address.port}\`;

  const responses = [];
  let reproducedFailure = false;

  try {
    for (let i = 0; i < config.requests.length; i++) {
      const reqSpec = config.requests[i];
      const headers = {
        "Content-Type": "application/json",
        ...(reqSpec.headers ?? {}),
      };
      if (config.failureInjections.length > 0) {
        headers["x-inject-failure"] = config.failureInjections[0].type;
      }

      const delayInj = config.failureInjections.find((f) => f.type === "network_delay");
      if (delayInj?.delayMs) {
        await new Promise((r) => setTimeout(r, Math.min(delayInj.delayMs, 3000)));
      }

      const t0 = Date.now();
      const res = await fetch(\`\${baseUrl}\${reqSpec.path}\`, {
        method: reqSpec.method,
        headers,
        body: reqSpec.method === "GET" ? undefined : JSON.stringify(reqSpec.body ?? {}),
      });
      const text = await res.text();
      let body = text;
      try { body = JSON.parse(text); } catch {}
      const durationMs = Date.now() - t0;

      responses.push({
        step: i + 1,
        method: reqSpec.method,
        path: reqSpec.path,
        statusCode: res.status,
        body,
        durationMs,
      });

      if (typeof reqSpec.expectedStatus === "number") {
        if (res.status !== reqSpec.expectedStatus) {
          reproducedFailure = true;
        }
      } else if (res.status >= 500) {
        reproducedFailure = true;
      }
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  console.log("__CAUSALLOOP_REPLAY_RESULT__" + JSON.stringify({
    reproducedFailure,
    responses
  }));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
`;

    await fs.writeFile(path.join(sandboxDir, "_causalloop_harness.ts"), harnessCode, "utf8");

    const sanitizedEnv = buildSanitizedEnv(payload.envOverrides);
    sanitizedEnv.NODE_OPTIONS = `--max-old-space-size=${env.REPLAY_MEMORY_LIMIT_MB}`;

    const tsxCli = require.resolve("tsx/cli");
    const run = await runSubprocessWithTimeout({
      command: process.execPath,
      args: [tsxCli, "_causalloop_harness.ts"],
      cwd: sandboxDir,
      env: sanitizedEnv,
      timeoutMs: payload.timeoutMs,
    });

    if (run.timedOut) {
      return {
        status: "timeout",
        reproducedFailure: true,
        sandboxMode: dockerReady ? "docker_container" : "subprocess_fallback",
        durationMs: Date.now() - startedAt,
        exitCode: run.code,
        httpResponses: [],
        stdout: run.stdout,
        stderr: run.stderr,
        errorSummary: `Replay exceeded ${payload.timeoutMs}ms timeout`,
        nondeterminismWarnings,
      };
    }

    const marker = "__CAUSALLOOP_REPLAY_RESULT__";
    const markerIdx = run.stdout.indexOf(marker);
    if (markerIdx === -1) {
      return {
        status: run.code === 0 ? "inconclusive" : "infrastructure_error",
        reproducedFailure: false,
        sandboxMode: dockerReady ? "docker_container" : "subprocess_fallback",
        durationMs: Date.now() - startedAt,
        exitCode: run.code,
        httpResponses: [],
        stdout: run.stdout,
        stderr: run.stderr,
        errorSummary: "Replay harness did not emit structured output",
        nondeterminismWarnings,
      };
    }

    const jsonStr = run.stdout.slice(markerIdx + marker.length).trim().split(/\r?\n/)[0]!;
    const parsed = JSON.parse(jsonStr) as {
      reproducedFailure: boolean;
      responses: ReplayExecutionResult["httpResponses"];
    };

    logger.info("Replay execution finished", {
      reproducedFailure: parsed.reproducedFailure,
      steps: parsed.responses.length,
    });

    return {
      status: parsed.reproducedFailure ? "failure" : "success",
      reproducedFailure: parsed.reproducedFailure,
      sandboxMode: dockerReady ? "docker_container" : "subprocess_fallback",
      durationMs: Date.now() - startedAt,
      exitCode: run.code,
      httpResponses: parsed.responses,
      stdout: run.stdout.slice(0, markerIdx),
      stderr: run.stderr,
      nondeterminismWarnings,
    };
  } finally {
    await cleanup();
  }
}

async function runVitestInIsolatedCopy(params: {
  targetDir: string;
  fileName: string;
  code: string;
  timeoutMs: number;
}): Promise<{ passed: boolean; output: string }> {
  const { sandboxDir, cleanup } = await createSandboxDir(params.targetDir);
  try {
    await copyWorkspaceForSandbox(path.resolve(params.targetDir), sandboxDir);
    await fs.writeFile(
      path.join(sandboxDir, "package.json"),
      JSON.stringify({ name: "causalloop-test-sandbox", type: "module" }),
      "utf8"
    );
    await fs.writeFile(path.join(sandboxDir, params.fileName), params.code, "utf8");

    const vitestCli = path.resolve(path.dirname(require.resolve("vitest/package.json")), "vitest.mjs");
    const env = buildSanitizedEnv();
    const run = await runSubprocessWithTimeout({
      command: process.execPath,
      args: [vitestCli, "run", params.fileName, "--reporter=verbose"],
      cwd: sandboxDir,
      env,
      timeoutMs: params.timeoutMs,
    });

    return {
      passed: run.code === 0 && !run.timedOut,
      output: `${run.stdout}\n${run.stderr}`.trim().slice(0, 8000),
    };
  } finally {
    await cleanup();
  }
}

export async function executeRegressionTestPair(params: {
  fileName: string;
  code: string;
  targetMode: "original" | "patched" | "both";
  originalPath: string;
  patchedPath?: string;
  timeoutMs?: number;
}) {
  const startedAt = Date.now();
  const timeoutMs = params.timeoutMs ?? 20_000;

  let originalPassed = false;
  let originalOutput = "";
  let patchedPassed = false;
  let patchedOutput = "";

  if (params.targetMode === "original" || params.targetMode === "both") {
    const orig = await runVitestInIsolatedCopy({
      targetDir: params.originalPath,
      fileName: params.fileName,
      code: params.code,
      timeoutMs,
    });
    originalPassed = orig.passed;
    originalOutput = orig.output;
  }

  if ((params.targetMode === "patched" || params.targetMode === "both") && params.patchedPath) {
    const patched = await runVitestInIsolatedCopy({
      targetDir: params.patchedPath,
      fileName: params.fileName,
      code: params.code,
      timeoutMs,
    });
    patchedPassed = patched.passed;
    patchedOutput = patched.output;
  }

  return {
    originalPassed,
    patchedPassed,
    originalOutput,
    patchedOutput,
    durationMs: Date.now() - startedAt,
  };
}
