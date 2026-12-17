import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Background, Controls, ReactFlow, type Edge, type Node } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { Copy, FolderGit2, GitBranch, Network, RefreshCw, Server } from "lucide-react";
import { apiRequest } from "../lib/api";
import { useAuthStore } from "../store/authStore";
import { StatusBadge } from "../components/StatusBadge";

export function ProjectsPage() {
  const qc = useQueryClient();
  const { activeOrgId, setActiveProjectId } = useAuthStore();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [environment, setEnvironment] = useState("production");

  const projectsQuery = useQuery({
    queryKey: ["projects", activeOrgId],
    queryFn: () =>
      apiRequest<{
        items: Array<{
          _id: string;
          name: string;
          environment: string;
          ingestKey: string;
          retentionDays: number;
          description?: string;
        }>;
      }>(activeOrgId ? `/projects?organizationId=${activeOrgId}` : "/projects"),
  });

  const createMutation = useMutation({
    mutationFn: () =>
      apiRequest<{ _id: string }>("/projects", {
        method: "POST",
        body: JSON.stringify({ organizationId: activeOrgId, name, description, environment }),
      }),
    onSuccess: (created) => {
      setName("");
      setDescription("");
      setActiveProjectId(created._id);
      void qc.invalidateQueries({ queryKey: ["projects"] });
    },
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-slate-100">Project Management</h1>
        <p className="text-sm text-slate-400">
          Create tenant-isolated projects, retrieve SDK ingest keys, and configure data retention.
        </p>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          createMutation.mutate();
        }}
        className="rounded-lg border border-charcoal-800 bg-charcoal-900 p-4 grid grid-cols-1 gap-3 md:grid-cols-4"
      >
        <input
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Project name (e.g. Orders API)"
          className="rounded border border-charcoal-700 bg-charcoal-950 px-3 py-1.5 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
        />
        <input
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Description"
          className="rounded border border-charcoal-700 bg-charcoal-950 px-3 py-1.5 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
        />
        <select
          value={environment}
          onChange={(e) => setEnvironment(e.target.value)}
          className="rounded border border-charcoal-700 bg-charcoal-950 px-3 py-1.5 text-sm text-slate-100"
        >
          <option value="production">production</option>
          <option value="staging">staging</option>
          <option value="development">development</option>
        </select>
        <button
          type="submit"
          disabled={createMutation.isPending}
          className="rounded bg-blue-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
        >
          {createMutation.isPending ? "Creating..." : "Create Project"}
        </button>
      </form>

      <div className="space-y-3">
        {(projectsQuery.data?.items ?? []).map((proj) => (
          <div
            key={proj._id}
            className="rounded-lg border border-charcoal-800 bg-charcoal-900 p-4 space-y-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FolderGit2 className="h-4 w-4 text-blue-400" />
                <span className="font-medium text-slate-100">{proj.name}</span>
                <StatusBadge tone="blue">{proj.environment}</StatusBadge>
              </div>
              <button
                onClick={() => setActiveProjectId(proj._id)}
                className="rounded border border-charcoal-700 bg-charcoal-850 px-2.5 py-1 text-xs text-slate-200 hover:bg-charcoal-800"
              >
                Set Active
              </button>
            </div>
            {proj.description && <p className="text-xs text-slate-400">{proj.description}</p>}
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400 font-mono bg-charcoal-950 border border-charcoal-800 rounded px-3 py-2">
              <span>Project ID: {proj._id}</span>
              <span className="text-charcoal-700">|</span>
              <span>Ingest Key: {proj.ingestKey}</span>
              <button
                type="button"
                onClick={() => navigator.clipboard?.writeText(proj.ingestKey)}
                className="ml-auto flex items-center gap-1 text-blue-400 hover:underline font-sans"
              >
                <Copy className="h-3 w-3" /> Copy Key
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function RepositoriesPage() {
  const qc = useQueryClient();
  const activeProjectId = useAuthStore((s) => s.activeProjectId);
  const [fullName, setFullName] = useState("causalloop/sample-buggy-app");
  const [defaultBranch, setDefaultBranch] = useState("main");
  const [localPath, setLocalPath] = useState("");
  const [provider, setProvider] = useState<"local" | "github">("local");
  const [selectedRepoId, setSelectedRepoId] = useState<string | null>(null);

  const reposQuery = useQuery({
    queryKey: ["repositories", activeProjectId],
    queryFn: () =>
      apiRequest<{
        items: Array<{
          _id: string;
          fullName: string;
          provider: string;
          defaultBranch: string;
          localPath?: string;
          lastAnalyzedAt?: string;
        }>;
      }>(`/projects/${activeProjectId}/repositories`),
    enabled: Boolean(activeProjectId),
  });

  const activeRepoId = selectedRepoId ?? reposQuery.data?.items[0]?._id ?? null;

  const analysisQuery = useQuery({
    queryKey: ["repo-analysis", activeRepoId],
    queryFn: () =>
      apiRequest<{
        analysis: {
          fileCount: number;
          summary: {
            totalFunctions: number;
            totalClasses: number;
            totalRoutes: number;
            externalPackages: string[];
          };
          routes: Array<{ method: string; path: string; file: string; line: number }>;
          files: Array<{ file: string; exports: string[]; functions: Array<{ name: string }> }>;
        } | null;
      }>(`/repositories/${activeRepoId}/analysis`),
    enabled: Boolean(activeRepoId),
  });

  const connectMutation = useMutation({
    mutationFn: () =>
      apiRequest(`/projects/${activeProjectId}/repositories`, {
        method: "POST",
        body: JSON.stringify({
          fullName,
          defaultBranch,
          localPath: localPath || undefined,
          provider,
        }),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["repositories", activeProjectId] });
      void qc.invalidateQueries({ queryKey: ["repo-analysis"] });
    },
  });

  const analyzeMutation = useMutation({
    mutationFn: (repoId: string) =>
      apiRequest(`/repositories/${repoId}/analyze`, { method: "POST" }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["repo-analysis", activeRepoId] });
    },
  });

  if (!activeProjectId) {
    return <p className="text-sm text-slate-400">Select or create a project first.</p>;
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-slate-100">Repository Explorer &amp; AST Analysis</h1>
        <p className="text-sm text-slate-400">
          Connect repositories and run static TypeScript Compiler API AST analysis without executing untrusted code.
        </p>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          connectMutation.mutate();
        }}
        className="rounded-lg border border-charcoal-800 bg-charcoal-900 p-4 grid grid-cols-1 gap-3 md:grid-cols-5"
      >
        <input
          required
          value={fullName}
          onChange={(e) => setFullName(e.target.value)}
          placeholder="owner/repo"
          className="rounded border border-charcoal-700 bg-charcoal-950 px-3 py-1.5 text-sm text-slate-100"
        />
        <input
          value={defaultBranch}
          onChange={(e) => setDefaultBranch(e.target.value)}
          placeholder="main"
          className="rounded border border-charcoal-700 bg-charcoal-950 px-3 py-1.5 text-sm text-slate-100"
        />
        <input
          value={localPath}
          onChange={(e) => setLocalPath(e.target.value)}
          placeholder="Local path for AST & replay"
          className="md:col-span-2 rounded border border-charcoal-700 bg-charcoal-950 px-3 py-1.5 text-sm text-slate-100"
        />
        <button
          type="submit"
          disabled={connectMutation.isPending}
          className="rounded bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-500"
        >
          {connectMutation.isPending ? "Connecting..." : "Connect Repo"}
        </button>
      </form>

      {connectMutation.error && (
        <div className="rounded border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-400">
          {(connectMutation.error as Error).message}
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="space-y-2">
          {(reposQuery.data?.items ?? []).map((repo) => (
            <div
              key={repo._id}
              onClick={() => setSelectedRepoId(repo._id)}
              className={`cursor-pointer rounded-lg border p-3 ${
                activeRepoId === repo._id
                  ? "border-blue-500/50 bg-charcoal-850"
                  : "border-charcoal-800 bg-charcoal-900"
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-slate-100">{repo.fullName}</span>
                <StatusBadge tone="blue">{repo.provider}</StatusBadge>
              </div>
              <div className="mt-1 flex items-center gap-2 text-xs text-slate-400">
                <GitBranch className="h-3 w-3" /> {repo.defaultBranch}
              </div>
              {repo.localPath && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    analyzeMutation.mutate(repo._id);
                  }}
                  className="mt-2 inline-flex items-center gap-1 rounded border border-charcoal-700 bg-charcoal-950 px-2 py-1 text-xs text-slate-200 hover:bg-charcoal-800"
                >
                  <RefreshCw className="h-3 w-3" /> Re-run AST Analysis
                </button>
              )}
            </div>
          ))}
        </div>

        <div className="lg:col-span-2 rounded-lg border border-charcoal-800 bg-charcoal-900 p-4 space-y-4">
          {!analysisQuery.data?.analysis ? (
            <p className="text-xs text-slate-400">
              Select an analyzed repository with a local path to inspect functions, classes, imports, and API routes.
            </p>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 text-xs">
                <div className="rounded border border-charcoal-800 bg-charcoal-950 p-3">
                  <div className="text-slate-500">Files</div>
                  <div className="text-lg font-semibold text-slate-100">
                    {analysisQuery.data.analysis.fileCount}
                  </div>
                </div>
                <div className="rounded border border-charcoal-800 bg-charcoal-950 p-3">
                  <div className="text-slate-500">Functions</div>
                  <div className="text-lg font-semibold text-slate-100">
                    {analysisQuery.data.analysis.summary.totalFunctions}
                  </div>
                </div>
                <div className="rounded border border-charcoal-800 bg-charcoal-950 p-3">
                  <div className="text-slate-500">Classes</div>
                  <div className="text-lg font-semibold text-slate-100">
                    {analysisQuery.data.analysis.summary.totalClasses}
                  </div>
                </div>
                <div className="rounded border border-charcoal-800 bg-charcoal-950 p-3">
                  <div className="text-slate-500">API Routes</div>
                  <div className="text-lg font-semibold text-slate-100">
                    {analysisQuery.data.analysis.summary.totalRoutes}
                  </div>
                </div>
              </div>

              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">
                  Discovered API Endpoints
                </h3>
                <div className="space-y-1.5">
                  {analysisQuery.data.analysis.routes.map((r, idx) => (
                    <div
                      key={idx}
                      className="flex items-center justify-between rounded border border-charcoal-800 bg-charcoal-950 px-3 py-1.5 text-xs font-mono"
                    >
                      <span>
                        <span className="text-emerald-400 mr-2">{r.method}</span>
                        <span className="text-slate-200">{r.path}</span>
                      </span>
                      <span className="text-slate-500">
                        {r.file}:{r.line}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export function GitHubServicesPage() {
  const activeProjectId = useAuthStore((s) => s.activeProjectId);

  const oauthQuery = useQuery({
    queryKey: ["github-oauth-url"],
    queryFn: () => apiRequest<{ configured: boolean; url?: string; message?: string }>("/github/oauth/url"),
  });

  const githubReposQuery = useQuery({
    queryKey: ["github-repos"],
    queryFn: () =>
      apiRequest<{
        configured: boolean;
        connected: boolean;
        message?: string;
        repositories: Array<{ id: number; fullName: string; defaultBranch: string }>;
      }>("/github/repositories"),
  });

  const servicesQuery = useQuery({
    queryKey: ["services", activeProjectId],
    queryFn: () =>
      apiRequest<{
        items: Array<{
          _id: string;
          name: string;
          environment: string;
          version?: string;
          requestCount: number;
          errorCount: number;
        }>;
      }>(`/projects/${activeProjectId}/services`),
    enabled: Boolean(activeProjectId),
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-slate-100">GitHub Integration &amp; Services</h1>
        <p className="text-sm text-slate-400">
          Connect GitHub OAuth for repository discovery and monitor instrumented services.
        </p>
      </div>

      <div className="rounded-lg border border-charcoal-800 bg-charcoal-900 p-4 space-y-3">
        <h2 className="text-sm font-semibold text-slate-200">GitHub OAuth Status</h2>
        {oauthQuery.data?.configured && oauthQuery.data.url ? (
          <a
            href={oauthQuery.data.url}
            className="inline-flex items-center gap-2 rounded bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-500"
          >
            Authorize GitHub OAuth
          </a>
        ) : (
          <div className="rounded border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-300">
            {oauthQuery.data?.message ??
              "GitHub OAuth credentials are not configured. Set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET in .env."}
          </div>
        )}

        {githubReposQuery.data?.message && (
          <p className="text-xs text-slate-400">{githubReposQuery.data.message}</p>
        )}
      </div>

      <div className="rounded-lg border border-charcoal-800 bg-charcoal-900 p-4 space-y-3">
        <div className="flex items-center gap-2">
          <Server className="h-4 w-4 text-blue-400" />
          <h2 className="text-sm font-semibold text-slate-200">Runtime Services</h2>
        </div>
        {(servicesQuery.data?.items ?? []).length === 0 ? (
          <p className="text-xs text-slate-400">No services reported for this project yet.</p>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {(servicesQuery.data?.items ?? []).map((svc) => (
              <div
                key={svc._id}
                className="rounded border border-charcoal-800 bg-charcoal-950 p-3 flex items-center justify-between"
              >
                <div>
                  <div className="text-sm font-medium text-slate-100">{svc.name}</div>
                  <div className="text-xs text-slate-500">
                    {svc.environment} • v{svc.version ?? "1.0.0"}
                  </div>
                </div>
                <div className="flex gap-2">
                  <StatusBadge tone="blue">{svc.requestCount} reqs</StatusBadge>
                  <StatusBadge tone={svc.errorCount > 0 ? "red" : "green"}>
                    {svc.errorCount} errs
                  </StatusBadge>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function DependencyGraphPage() {
  const activeProjectId = useAuthStore((s) => s.activeProjectId);

  const reposQuery = useQuery({
    queryKey: ["repositories", activeProjectId],
    queryFn: () => apiRequest<{ items: Array<{ _id: string; fullName: string }> }>(`/projects/${activeProjectId}/repositories`),
    enabled: Boolean(activeProjectId),
  });
  const firstRepoId = reposQuery.data?.items[0]?._id;

  const analysisQuery = useQuery({
    queryKey: ["repo-analysis", firstRepoId],
    queryFn: () =>
      apiRequest<{
        analysis: {
          dependencies: Array<{ sourceFile: string; targetSpecifier: string; resolvedFile?: string }>;
        } | null;
      }>(`/repositories/${firstRepoId}/analysis`),
    enabled: Boolean(firstRepoId),
  });

  const deps = analysisQuery.data?.analysis?.dependencies ?? [];
  const nodeNames = Array.from(
    new Set(deps.flatMap((d) => [d.sourceFile, d.resolvedFile ?? d.targetSpecifier]))
  ).slice(0, 24);

  const nodes: Node[] = nodeNames.map((name, idx) => ({
    id: name,
    position: { x: (idx % 4) * 260, y: Math.floor(idx / 4) * 110 },
    data: { label: name },
    style: {
      background: "#151922",
      color: "#e2e8f0",
      border: name.endsWith(".ts") ? "1px solid #3b82f6" : "1px solid #272e3d",
      borderRadius: 6,
      fontSize: 12,
      padding: "8px 12px",
    },
  }));

  const edges: Edge[] = deps
    .filter((d) => nodeNames.includes(d.sourceFile) && nodeNames.includes(d.resolvedFile ?? d.targetSpecifier))
    .map((d, idx) => ({
      id: `e-${idx}`,
      source: d.sourceFile,
      target: d.resolvedFile ?? d.targetSpecifier,
      animated: Boolean(d.resolvedFile),
      style: { stroke: d.resolvedFile ? "#3b82f6" : "#475569" },
    }));

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Network className="h-5 w-5 text-blue-400" />
        <div>
          <h1 className="text-xl font-semibold text-slate-100">Service &amp; Module Dependency Graph</h1>
          <p className="text-sm text-slate-400">
            Interactive React Flow visualization of statically analyzed TypeScript module dependencies.
          </p>
        </div>
      </div>

      <div className="h-[540px] rounded-lg border border-charcoal-800 bg-charcoal-900 overflow-hidden">
        {nodes.length === 0 ? (
          <div className="flex h-full items-center justify-center text-xs text-slate-400">
            Connect and analyze a repository to render its dependency graph.
          </div>
        ) : (
          <ReactFlow nodes={nodes} edges={edges} fitView>
            <Background color="#232936" gap={18} />
            <Controls />
          </ReactFlow>
        )}
      </div>
    </div>
  );
}
