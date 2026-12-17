import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Editor from "@monaco-editor/react";
import { Download, FlaskConical, GitPullRequest, Play, Save } from "lucide-react";
import { apiRequest, ApiError } from "../lib/api";
import { useAuthStore } from "../store/authStore";
import { StatusBadge, statusTone } from "../components/StatusBadge";

export function ReplaysPage() {
  const qc = useQueryClient();
  const activeProjectId = useAuthStore((s) => s.activeProjectId);
  const [selectedIncidentId, setSelectedIncidentId] = useState<string>("");
  const [routePath, setRoutePath] = useState("/api/orders/query");
  const [injection, setInjection] = useState("db_timeout");

  const incidentsQuery = useQuery({
    queryKey: ["incidents", activeProjectId],
    queryFn: () =>
      apiRequest<{ items: Array<{ _id: string; title: string; route?: string }> }>(
        `/projects/${activeProjectId}/incidents`
      ),
    enabled: Boolean(activeProjectId),
  });

  const targetIncId = selectedIncidentId || incidentsQuery.data?.items[0]?._id || "";

  const replaysQuery = useQuery({
    queryKey: ["replays", targetIncId],
    queryFn: () =>
      apiRequest<{
        items: Array<{
          _id: string;
          targetMode: string;
          status: string;
          createdAt: string;
          originalResult?: { status: string; sandboxMode: string; durationMs: number; nondeterminismWarnings: string[] };
          comparisonSummary?: { verdict: string; originalReproduced: boolean; patchedResolved: boolean };
        }>;
      }>(`/incidents/${targetIncId}/replays`),
    enabled: Boolean(targetIncId),
  });

  const runMutation = useMutation({
    mutationFn: () =>
      apiRequest(`/incidents/${targetIncId}/replay`, {
        method: "POST",
        body: JSON.stringify({
          targetMode: "compare",
          requests: [{ method: "POST", path: routePath, expectedStatus: 503 }],
          failureInjections: injection === "none" ? [] : [{ type: injection }],
        }),
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["replays", targetIncId] }),
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-slate-100">Deterministic Replay Engine</h1>
        <p className="text-sm text-slate-400">
          Reproduce failures with controlled failure injection and compare original vs patched execution.
        </p>
      </div>

      <div className="rounded-lg border border-charcoal-800 bg-charcoal-900 p-4 grid grid-cols-1 gap-3 md:grid-cols-4">
        <select
          value={targetIncId}
          onChange={(e) => setSelectedIncidentId(e.target.value)}
          className="rounded border border-charcoal-700 bg-charcoal-950 px-3 py-1.5 text-xs text-slate-100"
        >
          {(incidentsQuery.data?.items ?? []).map((i) => (
            <option key={i._id} value={i._id}>
              {i.title}
            </option>
          ))}
        </select>
        <input
          value={routePath}
          onChange={(e) => setRoutePath(e.target.value)}
          className="rounded border border-charcoal-700 bg-charcoal-950 px-3 py-1.5 text-xs text-slate-100"
        />
        <select
          value={injection}
          onChange={(e) => setInjection(e.target.value)}
          className="rounded border border-charcoal-700 bg-charcoal-950 px-3 py-1.5 text-xs text-slate-100"
        >
          <option value="db_timeout">Inject: db_timeout</option>
          <option value="http_500">Inject: http_500</option>
          <option value="network_delay">Inject: network_delay</option>
          <option value="none">No failure injection</option>
        </select>
        <button
          disabled={!targetIncId || runMutation.isPending}
          onClick={() => runMutation.mutate()}
          className="inline-flex items-center justify-center gap-1.5 rounded bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50"
        >
          <Play className="h-3.5 w-3.5" />
          {runMutation.isPending ? "Executing..." : "Run Compare Replay"}
        </button>
      </div>

      {runMutation.error && (
        <div className="rounded border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-300">
          {(runMutation.error as ApiError).message}
        </div>
      )}

      <div className="space-y-3">
        {(replaysQuery.data?.items ?? []).map((run) => (
          <div
            key={run._id}
            className="rounded-lg border border-charcoal-800 bg-charcoal-900 p-4 space-y-2 text-xs"
          >
            <div className="flex items-center justify-between">
              <span className="font-mono text-slate-200">
                Run {run._id} ({run.targetMode})
              </span>
              <StatusBadge tone={statusTone(run.comparisonSummary?.verdict ?? run.status)}>
                {run.comparisonSummary?.verdict ?? run.status}
              </StatusBadge>
            </div>
            {run.originalResult && (
              <div className="text-slate-400">
                Sandbox: {run.originalResult.sandboxMode} | Duration: {run.originalResult.durationMs}ms
              </div>
            )}
            {run.originalResult?.nondeterminismWarnings?.map((w, i) => (
              <div key={i} className="text-amber-400">
                {w}
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

export function TestsPage() {
  const qc = useQueryClient();
  const activeProjectId = useAuthStore((s) => s.activeProjectId);
  const [selectedTestId, setSelectedTestId] = useState<string | null>(null);
  const [editedCode, setEditedCode] = useState<string>("");

  const testsQuery = useQuery({
    queryKey: ["tests", activeProjectId],
    queryFn: () =>
      apiRequest<{
        items: Array<{
          _id: string;
          fileName: string;
          framework: string;
          code: string;
          syntaxValid: boolean;
          validationStatus: string;
          executionHistory: Array<{
            executedAt: string;
            originalPassed: boolean;
            patchedPassed: boolean;
            durationMs: number;
          }>;
        }>;
      }>(`/projects/${activeProjectId}/tests`),
    enabled: Boolean(activeProjectId),
  });

  const activeTest =
    (testsQuery.data?.items ?? []).find((t) => t._id === selectedTestId) ??
    testsQuery.data?.items[0] ??
    null;

  const saveMutation = useMutation({
    mutationFn: () =>
      apiRequest(`/tests/${activeTest!._id}`, {
        method: "PATCH",
        body: JSON.stringify({ code: editedCode || activeTest!.code }),
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["tests", activeProjectId] }),
  });

  const executeMutation = useMutation({
    mutationFn: () =>
      apiRequest(`/tests/${activeTest!._id}/execute`, {
        method: "POST",
        body: JSON.stringify({ targetMode: "both" }),
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["tests", activeProjectId] }),
  });

  const handleDownload = () => {
    if (!activeTest) return;
    const blob = new Blob([editedCode || activeTest.code], { type: "text/typescript" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = activeTest.fileName;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2">
        <FlaskConical className="h-5 w-5 text-emerald-400" />
        <div>
          <h1 className="text-xl font-semibold text-slate-100">Regression Test Studio</h1>
          <p className="text-sm text-slate-400">
            Inspect, edit, download, and verify regression tests against original and patched commits.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="space-y-2">
          {(testsQuery.data?.items ?? []).map((t) => (
            <div
              key={t._id}
              onClick={() => {
                setSelectedTestId(t._id);
                setEditedCode(t.code);
              }}
              className={`cursor-pointer rounded-lg border p-3 ${
                activeTest?._id === t._id
                  ? "border-blue-500/50 bg-charcoal-850"
                  : "border-charcoal-800 bg-charcoal-900"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-mono text-xs text-slate-100">{t.fileName}</span>
                <StatusBadge tone={statusTone(t.validationStatus)}>{t.validationStatus}</StatusBadge>
              </div>
              <div className="mt-1 text-xs text-slate-500">framework: {t.framework}</div>
            </div>
          ))}
        </div>

        <div className="lg:col-span-2 rounded-lg border border-charcoal-800 bg-charcoal-900 p-4 space-y-3">
          {!activeTest ? (
            <p className="text-xs text-slate-400">
              Generate a regression test from an Incident Details view to inspect and execute it here.
            </p>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-xs text-slate-200">{activeTest.fileName}</span>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => saveMutation.mutate()}
                    className="inline-flex items-center gap-1 rounded border border-charcoal-700 bg-charcoal-850 px-2.5 py-1 text-xs text-slate-200 hover:bg-charcoal-800"
                  >
                    <Save className="h-3.5 w-3.5" /> Save
                  </button>
                  <button
                    onClick={handleDownload}
                    className="inline-flex items-center gap-1 rounded border border-charcoal-700 bg-charcoal-850 px-2.5 py-1 text-xs text-slate-200 hover:bg-charcoal-800"
                  >
                    <Download className="h-3.5 w-3.5" /> Download
                  </button>
                  <button
                    onClick={() => executeMutation.mutate()}
                    disabled={executeMutation.isPending}
                    className="inline-flex items-center gap-1 rounded bg-emerald-600 px-3 py-1 text-xs font-medium text-white hover:bg-emerald-500"
                  >
                    <Play className="h-3.5 w-3.5" />
                    {executeMutation.isPending ? "Running..." : "Verify Original vs Patched"}
                  </button>
                </div>
              </div>

              <div className="h-80 overflow-hidden rounded border border-charcoal-800">
                <Editor
                  height="100%"
                  defaultLanguage="typescript"
                  theme="vs-dark"
                  value={editedCode || activeTest.code}
                  onChange={(v) => setEditedCode(v ?? "")}
                  options={{ minimap: { enabled: false }, fontSize: 12 }}
                />
              </div>

              {activeTest.executionHistory.length > 0 && (
                <div className="space-y-1.5 text-xs">
                  <h3 className="font-semibold text-slate-300">Execution History</h3>
                  {activeTest.executionHistory.map((h, i) => (
                    <div
                      key={i}
                      className="flex items-center justify-between rounded border border-charcoal-800 bg-charcoal-950 px-3 py-2"
                    >
                      <div className="flex items-center gap-2">
                        <StatusBadge tone={!h.originalPassed ? "red" : "amber"}>
                          Original: {h.originalPassed ? "PASSED" : "FAILED (Reproduced)"}
                        </StatusBadge>
                        <StatusBadge tone={h.patchedPassed ? "green" : "red"}>
                          Patched: {h.patchedPassed ? "PASSED" : "FAILED"}
                        </StatusBadge>
                      </div>
                      <span className="text-slate-500">{h.durationMs}ms</span>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export function PullRequestsPage() {
  const qc = useQueryClient();
  const activeProjectId = useAuthStore((s) => s.activeProjectId);
  const [selectedPrId, setSelectedPrId] = useState<string | null>(null);

  const prsQuery = useQuery({
    queryKey: ["pull-requests", activeProjectId],
    queryFn: () =>
      apiRequest<{
        items: Array<{
          _id: string;
          prNumber: number;
          title: string;
          author: string;
          branch: string;
          verificationStatus: string;
        }>;
      }>(`/projects/${activeProjectId}/pull-requests`),
    enabled: Boolean(activeProjectId),
  });

  const activePrId = selectedPrId ?? prsQuery.data?.items[0]?._id ?? null;

  const reportQuery = useQuery({
    queryKey: ["pr-report", activePrId],
    queryFn: () =>
      apiRequest<{
        report: {
          markdownComment: string;
          postedToGithub: boolean;
          summary: {
            originalFailureReproduced: boolean;
            patchedScenarioPassed: boolean;
            regressionTestsPassed: boolean;
          };
        } | null;
      }>(`/pull-requests/${activePrId}/report`),
    enabled: Boolean(activePrId),
  });

  const verifyMutation = useMutation({
    mutationFn: (prId: string) => apiRequest(`/pull-requests/${prId}/verify`, { method: "POST" }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["pull-requests", activeProjectId] });
      void qc.invalidateQueries({ queryKey: ["pr-report", activePrId] });
    },
  });

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2">
        <GitPullRequest className="h-5 w-5 text-blue-400" />
        <div>
          <h1 className="text-xl font-semibold text-slate-100">Pull Request Fix Verification</h1>
          <p className="text-sm text-slate-400">
            Automated reproduction, regression checks, and evidence-backed PR verification reports.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="space-y-2">
          {(prsQuery.data?.items ?? []).length === 0 ? (
            <div className="rounded-lg border border-charcoal-800 bg-charcoal-900 p-6 text-xs text-slate-400">
              No pull requests tracked yet. Configure GitHub webhooks or trigger PR creation via API.
            </div>
          ) : (
            (prsQuery.data?.items ?? []).map((pr) => (
              <div
                key={pr._id}
                onClick={() => setSelectedPrId(pr._id)}
                className="cursor-pointer rounded-lg border border-charcoal-800 bg-charcoal-900 p-4 space-y-2"
              >
                <div className="flex items-center justify-between">
                  <span className="font-medium text-slate-100">
                    #{pr.prNumber} {pr.title}
                  </span>
                  <StatusBadge tone={statusTone(pr.verificationStatus)}>
                    {pr.verificationStatus}
                  </StatusBadge>
                </div>
                <div className="flex items-center justify-between text-xs text-slate-400">
                  <span>
                    {pr.author} • {pr.branch}
                  </span>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      verifyMutation.mutate(pr._id);
                    }}
                    className="rounded bg-blue-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-blue-500"
                  >
                    Verify PR
                  </button>
                </div>
              </div>
            ))
          )}
        </div>

        <div className="rounded-lg border border-charcoal-800 bg-charcoal-900 p-4 space-y-3">
          <h2 className="text-sm font-semibold text-slate-200">Verification Report</h2>
          {!reportQuery.data?.report ? (
            <p className="text-xs text-slate-400">Select a verified pull request to inspect its report.</p>
          ) : (
            <pre className="whitespace-pre-wrap rounded border border-charcoal-800 bg-charcoal-950 p-3 text-xs font-mono text-slate-200">
              {reportQuery.data.report.markdownComment}
            </pre>
          )}
        </div>
      </div>
    </div>
  );
}
