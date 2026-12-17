import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { Background, Controls, ReactFlow, type Edge, type Node } from "@xyflow/react";
import { AlertTriangle, Cpu, FlaskConical, Play, RefreshCw } from "lucide-react";
import { apiRequest, ApiError } from "../lib/api";
import { useAuthStore } from "../store/authStore";
import { severityTone, StatusBadge, statusTone } from "../components/StatusBadge";

interface IncidentRecord {
  _id: string;
  title: string;
  summary: string;
  severity: string;
  status: string;
  services: string[];
  route?: string;
  stackTrace?: string;
  traceIds: string[];
  createdAt: string;
  reconstruction?: {
    completeness: string;
    limitations: string[];
    timeline: Array<{
      id: string;
      order: number;
      timestamp: string;
      service: string;
      type: string;
      summary: string;
      durationMs?: number;
      statusCode?: number;
      isFailureBoundary: boolean;
      provenance: "observed" | "inferred";
      anomalies: string[];
    }>;
    nodes: Array<{
      id: string;
      label: string;
      failed: boolean;
      provenance: "observed" | "inferred";
    }>;
    edges: Array<{
      id: string;
      source: string;
      target: string;
      relationship: string;
      provenance: "observed" | "inferred";
      anomalous: boolean;
    }>;
    missingSpans: Array<{ expectedSpanId: string; reason: string }>;
  };
}

export function IncidentsListPage() {
  const activeProjectId = useAuthStore((s) => s.activeProjectId);
  const [filter, setFilter] = useState<"all" | "active" | "resolved">("all");

  const incidentsQuery = useQuery({
    queryKey: ["incidents", activeProjectId],
    queryFn: () =>
      apiRequest<{ items: IncidentRecord[] }>(`/projects/${activeProjectId}/incidents`),
    enabled: Boolean(activeProjectId),
  });

  const items = (incidentsQuery.data?.items ?? []).filter((i) => {
    if (filter === "active") return i.status !== "resolved" && i.status !== "closed";
    if (filter === "resolved") return i.status === "resolved" || i.status === "closed";
    return true;
  });

  if (!activeProjectId) {
    return <p className="text-sm text-slate-400">Select or create a project to view incidents.</p>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-100">Incidents</h1>
          <p className="text-sm text-slate-400">
            Correlated production errors, reconstructed timelines, and verification status.
          </p>
        </div>
        <div className="flex rounded border border-charcoal-800 bg-charcoal-900 p-1 text-xs">
          {(["all", "active", "resolved"] as const).map((tab) => (
            <button
              key={tab}
              onClick={() => setFilter(tab)}
              className={`rounded px-3 py-1 capitalize ${
                filter === tab ? "bg-charcoal-800 text-slate-100" : "text-slate-400"
              }`}
            >
              {tab}
            </button>
          ))}
        </div>
      </div>

      {incidentsQuery.isLoading ? (
        <p className="text-xs text-slate-400">Loading incidents...</p>
      ) : items.length === 0 ? (
        <div className="rounded-lg border border-charcoal-800 bg-charcoal-900 p-8 text-center text-xs text-slate-400">
          No incidents match this filter.
        </div>
      ) : (
        <div className="space-y-2">
          {items.map((inc) => (
            <Link
              key={inc._id}
              to={`/incidents/${inc._id}`}
              className="block rounded-lg border border-charcoal-800 bg-charcoal-900 p-4 hover:border-charcoal-700"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 text-red-400" />
                  <span className="font-medium text-slate-100">{inc.title}</span>
                </div>
                <div className="flex items-center gap-2">
                  <StatusBadge tone={severityTone(inc.severity)}>{inc.severity}</StatusBadge>
                  <StatusBadge tone={statusTone(inc.status)}>{inc.status}</StatusBadge>
                </div>
              </div>
              <p className="mt-1 text-xs text-slate-400">{inc.summary}</p>
              <div className="mt-2 flex flex-wrap gap-3 text-xs text-slate-500">
                <span>Services: {inc.services.join(", ") || "unknown"}</span>
                <span>Traces: {inc.traceIds.length}</span>
                {inc.route && <span>Route: {inc.route}</span>}
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

export function IncidentDetailsPage() {
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const [geminiOverride, setGeminiOverride] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);

  const detailQuery = useQuery({
    queryKey: ["incident", id],
    queryFn: () =>
      apiRequest<{
        incident: IncidentRecord;
        hypotheses: Array<{
          _id: string;
          description: string;
          confidenceScore: number;
          status: string;
          grounded: boolean;
          supportingEvidence: string[];
          contradictoryEvidence: string[];
          validationWarnings: string[];
          proposedExperiment: string;
          relevantFiles: Array<{ file: string; lineStart?: number; lineEnd?: number }>;
        }>;
        replays: Array<{
          _id: string;
          targetMode: string;
          status: string;
          originalResult?: {
            status: string;
            reproducedFailure: boolean;
            sandboxMode: string;
            durationMs: number;
          };
          comparisonSummary?: { verdict: string; originalReproduced: boolean; patchedResolved: boolean };
        }>;
        tests: Array<{
          _id: string;
          fileName: string;
          framework: string;
          validationStatus: string;
        }>;
      }>(`/incidents/${id}`),
    enabled: Boolean(id),
  });

  const reconstructMutation = useMutation({
    mutationFn: () => apiRequest(`/incidents/${id}/timeline`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["incident", id] }),
    onError: (e) => setActionError(e instanceof ApiError ? e.message : "Reconstruction failed"),
  });

  const investigateMutation = useMutation({
    mutationFn: () =>
      apiRequest(`/incidents/${id}/investigate`, {
        method: "POST",
        headers: geminiOverride ? { "x-gemini-api-key": geminiOverride } : undefined,
      }),
    onSuccess: () => {
      setActionError(null);
      void qc.invalidateQueries({ queryKey: ["incident", id] });
    },
    onError: (e) => setActionError(e instanceof ApiError ? e.message : "Investigation failed"),
  });

  const replayMutation = useMutation({
    mutationFn: () => {
      const route = detailQuery.data?.incident.route ?? "/api/orders/query";
      return apiRequest(`/incidents/${id}/replay`, {
        method: "POST",
        body: JSON.stringify({
          targetMode: "compare",
          requests: [
            {
              method: route.includes("invoice") ? "GET" : "POST",
              path: route,
              body: { orderId: "ord-1", amount: 100, simulateTimeout: route.includes("query") },
              expectedStatus: route.includes("query") ? 503 : 200,
            },
          ],
          failureInjections: route.includes("query") ? [{ type: "db_timeout" }] : [],
        }),
      });
    },
    onSuccess: () => {
      setActionError(null);
      void qc.invalidateQueries({ queryKey: ["incident", id] });
    },
    onError: (e) => setActionError(e instanceof ApiError ? e.message : "Replay failed"),
  });

  const generateTestMutation = useMutation({
    mutationFn: () =>
      apiRequest(`/incidents/${id}/generate-tests`, {
        method: "POST",
        body: JSON.stringify({ framework: "vitest" }),
      }),
    onSuccess: () => {
      setActionError(null);
      void qc.invalidateQueries({ queryKey: ["incident", id] });
    },
    onError: (e) => setActionError(e instanceof ApiError ? e.message : "Test generation failed"),
  });

  if (detailQuery.isLoading) {
    return <p className="text-xs text-slate-400">Loading incident intelligence...</p>;
  }
  if (!detailQuery.data) {
    return <p className="text-xs text-red-400">Incident not found.</p>;
  }

  const { incident, hypotheses, replays, tests } = detailQuery.data;
  const recon = incident.reconstruction;

  const flowNodes: Node[] = (recon?.nodes ?? []).map((n, i) => ({
    id: n.id,
    position: { x: i * 240, y: 60 },
    data: { label: `${n.label} [${n.provenance}]` },
    style: {
      background: n.failed ? "#2b1215" : "#151922",
      color: "#f1f5f9",
      border: n.failed
        ? "1px solid #ef4444"
        : n.provenance === "inferred"
          ? "1px dashed #f59e0b"
          : "1px solid #3b82f6",
      borderRadius: 6,
      fontSize: 12,
      padding: "8px 12px",
    },
  }));

  const flowEdges: Edge[] = (recon?.edges ?? []).map((e) => ({
    id: e.id,
    source: e.source,
    target: e.target,
    label: `${e.relationship} (${e.provenance})`,
    animated: e.anomalous,
    style: { stroke: e.anomalous ? "#ef4444" : "#3b82f6" },
  }));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold text-slate-100">{incident.title}</h1>
            <StatusBadge tone={severityTone(incident.severity)}>{incident.severity}</StatusBadge>
            <StatusBadge tone={statusTone(incident.status)}>{incident.status}</StatusBadge>
          </div>
          <p className="mt-1 text-sm text-slate-400">{incident.summary}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => reconstructMutation.mutate()}
            className="inline-flex items-center gap-1.5 rounded border border-charcoal-700 bg-charcoal-850 px-3 py-1.5 text-xs text-slate-200 hover:bg-charcoal-800"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Reconstruct Timeline
          </button>
          <button
            onClick={() => replayMutation.mutate()}
            disabled={replayMutation.isPending}
            className="inline-flex items-center gap-1.5 rounded bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-500"
          >
            <Play className="h-3.5 w-3.5" />
            {replayMutation.isPending ? "Replaying..." : "Run Isolated Replay"}
          </button>
          <button
            onClick={() => generateTestMutation.mutate()}
            disabled={generateTestMutation.isPending}
            className="inline-flex items-center gap-1.5 rounded border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20"
          >
            <FlaskConical className="h-3.5 w-3.5" /> Generate Regression Test
          </button>
        </div>
      </div>

      {actionError && (
        <div className="rounded border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-300">
          {actionError}
        </div>
      )}

      {/* Deterministic Failure Timeline */}
      <div className="rounded-lg border border-charcoal-800 bg-charcoal-900 p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-200">
            Deterministic Failure Timeline
          </h2>
          {recon && (
            <StatusBadge tone={recon.completeness === "complete" ? "green" : "amber"}>
              completeness: {recon.completeness}
            </StatusBadge>
          )}
        </div>
        {!recon || recon.timeline.length === 0 ? (
          <p className="text-xs text-slate-400">
            No timeline reconstructed yet. Click "Reconstruct Timeline".
          </p>
        ) : (
          <div className="space-y-2">
            {recon.timeline.map((entry) => (
              <div
                key={entry.id}
                className={`rounded border px-3 py-2 text-xs ${
                  entry.isFailureBoundary
                    ? "border-red-500/40 bg-red-500/5"
                    : "border-charcoal-800 bg-charcoal-950"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-mono">
                    <span className="text-slate-500">#{entry.order}</span>
                    <span className="text-blue-400">{entry.service}</span>
                    <span className="text-slate-200">{entry.summary}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusBadge tone={entry.provenance === "observed" ? "blue" : "amber"}>
                      {entry.provenance}
                    </StatusBadge>
                    {entry.isFailureBoundary && <StatusBadge tone="red">failure boundary</StatusBadge>}
                    {entry.durationMs !== undefined && (
                      <span className="text-slate-500">{entry.durationMs}ms</span>
                    )}
                  </div>
                </div>
                {entry.anomalies.length > 0 && (
                  <div className="mt-1 text-amber-400">{entry.anomalies.join(" | ")}</div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Causal Graph */}
      {flowNodes.length > 0 && (
        <div className="rounded-lg border border-charcoal-800 bg-charcoal-900 p-4 space-y-2">
          <h2 className="text-sm font-semibold text-slate-200">Causal Execution Graph</h2>
          <div className="h-64 rounded border border-charcoal-800 bg-charcoal-950">
            <ReactFlow nodes={flowNodes} edges={flowEdges} fitView>
              <Background color="#232936" gap={16} />
              <Controls />
            </ReactFlow>
          </div>
        </div>
      )}

      {/* Stack Trace & Evidence */}
      {incident.stackTrace && (
        <div className="rounded-lg border border-charcoal-800 bg-charcoal-900 p-4 space-y-2">
          <h2 className="text-sm font-semibold text-slate-200">Observed Stack Trace</h2>
          <pre className="overflow-x-auto rounded border border-charcoal-800 bg-charcoal-950 p-3 text-xs font-mono text-red-300">
            {incident.stackTrace}
          </pre>
        </div>
      )}

      {/* AI Investigation & Hypotheses */}
      <div className="rounded-lg border border-charcoal-800 bg-charcoal-900 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Cpu className="h-4 w-4 text-blue-400" />
            <h2 className="text-sm font-semibold text-slate-200">AI Root-Cause Hypotheses</h2>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="password"
              value={geminiOverride}
              onChange={(e) => setGeminiOverride(e.target.value)}
              placeholder="Optional Gemini Key override"
              className="rounded border border-charcoal-700 bg-charcoal-950 px-2.5 py-1 text-xs text-slate-200"
            />
            <button
              onClick={() => investigateMutation.mutate()}
              disabled={investigateMutation.isPending}
              className="rounded bg-blue-600 px-3 py-1 text-xs font-medium text-white hover:bg-blue-500"
            >
              {investigateMutation.isPending ? "Investigating..." : "Run Gemini Investigation"}
            </button>
          </div>
        </div>

        {hypotheses.length === 0 ? (
          <p className="text-xs text-slate-400">
            No hypotheses recorded yet. Run Gemini Investigation or add one manually.
          </p>
        ) : (
          <div className="space-y-3">
            {hypotheses.map((h) => (
              <div
                key={h._id}
                className="rounded border border-charcoal-800 bg-charcoal-950 p-3 space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-medium text-slate-100">{h.description}</span>
                  <div className="flex items-center gap-2">
                    <StatusBadge tone={h.grounded ? "green" : "amber"}>
                      {h.grounded ? "evidence-grounded" : "unverified refs filtered"}
                    </StatusBadge>
                    <StatusBadge tone={statusTone(h.status)}>{h.status}</StatusBadge>
                    <span className="text-xs text-slate-400">
                      conf: {Math.round(h.confidenceScore * 100)}%
                    </span>
                  </div>
                </div>
                {h.supportingEvidence.length > 0 && (
                  <div className="text-xs text-slate-400">
                    <strong>Evidence:</strong> {h.supportingEvidence.join("; ")}
                  </div>
                )}
                {h.proposedExperiment && (
                  <div className="text-xs text-blue-300">
                    <strong>Experiment:</strong> {h.proposedExperiment}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Replay Results & Generated Tests */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-lg border border-charcoal-800 bg-charcoal-900 p-4 space-y-2">
          <h2 className="text-sm font-semibold text-slate-200">Replay Verification Runs</h2>
          {replays.length === 0 ? (
            <p className="text-xs text-slate-400">No replay runs executed yet.</p>
          ) : (
            replays.map((r) => (
              <div
                key={r._id}
                className="rounded border border-charcoal-800 bg-charcoal-950 p-3 text-xs space-y-1"
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono text-slate-300">Mode: {r.targetMode}</span>
                  <StatusBadge tone={statusTone(r.comparisonSummary?.verdict ?? r.status)}>
                    {r.comparisonSummary?.verdict ?? r.status}
                  </StatusBadge>
                </div>
                {r.originalResult && (
                  <div className="text-slate-400">
                    Sandbox: {r.originalResult.sandboxMode} | {r.originalResult.durationMs}ms
                  </div>
                )}
              </div>
            ))
          )}
        </div>

        <div className="rounded-lg border border-charcoal-800 bg-charcoal-900 p-4 space-y-2">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-200">Generated Regression Tests</h2>
            <Link to="/tests" className="text-xs text-blue-400 hover:underline">
              Open Test Studio
            </Link>
          </div>
          {tests.length === 0 ? (
            <p className="text-xs text-slate-400">No regression tests generated yet.</p>
          ) : (
            tests.map((t) => (
              <div
                key={t._id}
                className="rounded border border-charcoal-800 bg-charcoal-950 p-3 flex items-center justify-between text-xs"
              >
                <span className="font-mono text-slate-200">{t.fileName}</span>
                <StatusBadge tone={statusTone(t.validationStatus)}>{t.validationStatus}</StatusBadge>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

export function InvestigationPage() {
  const activeProjectId = useAuthStore((s) => s.activeProjectId);
  const incidentsQuery = useQuery({
    queryKey: ["incidents", activeProjectId],
    queryFn: () =>
      apiRequest<{ items: IncidentRecord[] }>(`/projects/${activeProjectId}/incidents`),
    enabled: Boolean(activeProjectId),
  });

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold text-slate-100">AI Investigation Workbench</h1>
      <p className="text-sm text-slate-400">
        Select an incident to launch evidence-grounded multi-agent Gemini investigation.
      </p>
      <div className="space-y-2">
        {(incidentsQuery.data?.items ?? []).map((inc) => (
          <Link
            key={inc._id}
            to={`/incidents/${inc._id}`}
            className="flex items-center justify-between rounded-lg border border-charcoal-800 bg-charcoal-900 p-4 hover:border-charcoal-700"
          >
            <div>
              <div className="text-sm font-medium text-slate-100">{inc.title}</div>
              <div className="text-xs text-slate-400">{inc.summary}</div>
            </div>
            <StatusBadge tone={statusTone(inc.status)}>{inc.status}</StatusBadge>
          </Link>
        ))}
      </div>
    </div>
  );
}

export function HypothesesPage() {
  const activeProjectId = useAuthStore((s) => s.activeProjectId);
  const incidentsQuery = useQuery({
    queryKey: ["incidents", activeProjectId],
    queryFn: () =>
      apiRequest<{ items: IncidentRecord[] }>(`/projects/${activeProjectId}/incidents`),
    enabled: Boolean(activeProjectId),
  });

  const firstId = incidentsQuery.data?.items[0]?._id;
  const hypQuery = useQuery({
    queryKey: ["hypotheses", firstId],
    queryFn: () =>
      apiRequest<{
        items: Array<{
          _id: string;
          description: string;
          confidenceScore: number;
          status: string;
          supportingEvidence: string[];
        }>;
      }>(`/incidents/${firstId}/hypotheses`),
    enabled: Boolean(firstId),
  });

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold text-slate-100">Hypothesis Explorer</h1>
      <p className="text-sm text-slate-400">
        Evidence-backed root-cause hypotheses ranked by confidence and validation state.
      </p>
      {(hypQuery.data?.items ?? []).length === 0 ? (
        <div className="rounded-lg border border-charcoal-800 bg-charcoal-900 p-6 text-xs text-slate-400">
          No hypotheses generated yet for the active project.
        </div>
      ) : (
        <div className="space-y-3">
          {(hypQuery.data?.items ?? []).map((h) => (
            <div key={h._id} className="rounded-lg border border-charcoal-800 bg-charcoal-900 p-4">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-slate-100">{h.description}</span>
                <StatusBadge tone={statusTone(h.status)}>{h.status}</StatusBadge>
              </div>
              <div className="mt-2 text-xs text-slate-400">
                Confidence: {Math.round(h.confidenceScore * 100)}% • Evidence:{" "}
                {h.supportingEvidence.join("; ") || "None"}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
