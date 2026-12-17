import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { AlertTriangle, CheckCircle2, FolderGit2, Play, Server, Sparkles } from "lucide-react";
import { apiRequest } from "../lib/api";
import { useAuthStore } from "../store/authStore";
import { severityTone, StatusBadge, statusTone } from "../components/StatusBadge";

export function OverviewPage() {
  const qc = useQueryClient();
  const { activeOrgId, activeProjectId, organizations } = useAuthStore();
  const activeOrg = organizations.find((o) => o.id === activeOrgId);

  const seedDemoMutation = useMutation({
    mutationFn: () =>
      apiRequest(`/projects/${activeProjectId}/seed-demo`, { method: "POST" }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["incidents", activeProjectId] });
      void qc.invalidateQueries({ queryKey: ["services", activeProjectId] });
    },
  });

  const projectsQuery = useQuery({
    queryKey: ["projects", activeOrgId],
    queryFn: () =>
      apiRequest<{ items: Array<{ _id: string; name: string; environment: string }> }>(
        activeOrgId ? `/projects?organizationId=${activeOrgId}` : "/projects"
      ),
  });

  const incidentsQuery = useQuery({
    queryKey: ["incidents", activeProjectId],
    queryFn: () =>
      apiRequest<{
        items: Array<{
          _id: string;
          title: string;
          severity: string;
          status: string;
          services: string[];
          createdAt: string;
        }>;
        total: number;
      }>(`/projects/${activeProjectId}/incidents`),
    enabled: Boolean(activeProjectId),
  });

  const servicesQuery = useQuery({
    queryKey: ["services", activeProjectId],
    queryFn: () =>
      apiRequest<{
        items: Array<{
          _id: string;
          name: string;
          environment: string;
          errorCount: number;
          requestCount: number;
        }>;
      }>(`/projects/${activeProjectId}/services`),
    enabled: Boolean(activeProjectId),
  });

  const capabilitiesQuery = useQuery({
    queryKey: ["capabilities"],
    queryFn: () =>
      apiRequest<{
        geminiConfigured: boolean;
        githubOAuthConfigured: boolean;
        queueDriver: string;
        replayIsolationMode: string;
      }>("/system/capabilities"),
  });

  const incidents = incidentsQuery.data?.items ?? [];
  const services = servicesQuery.data?.items ?? [];
  const openCount = incidents.filter((i) => i.status !== "resolved" && i.status !== "closed").length;
  const resolvedCount = incidents.filter((i) => i.status === "resolved" || i.status === "closed").length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-100">
            {activeOrg?.name ?? "Organization"} Overview
          </h1>
          <p className="text-sm text-slate-400">
            Evidence-backed failure reconstruction, replay verification, and regression coverage.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            to="/projects"
            className="rounded border border-charcoal-700 bg-charcoal-850 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-charcoal-800"
          >
            Manage Projects
          </Link>
          <Link
            to="/incidents"
            className="rounded bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-500"
          >
            Inspect Incidents
          </Link>
        </div>
      </div>

      {capabilitiesQuery.data && !capabilitiesQuery.data.geminiConfigured && (
        <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-300">
          <strong>Configuration Notice:</strong> <code>GEMINI_API_KEY</code> is not set on the API server. Deterministic failure reconstruction, replay, and regression test verification remain active; configure your Gemini key in <code>.env</code> or pass one on the Investigation view.
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border border-charcoal-800 bg-charcoal-900 p-4">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Projects</span>
            <FolderGit2 className="h-4 w-4 text-blue-400" />
          </div>
          <div className="mt-2 text-2xl font-semibold text-slate-100">
            {projectsQuery.data?.items.length ?? 0}
          </div>
        </div>

        <div className="rounded-lg border border-charcoal-800 bg-charcoal-900 p-4">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Active Incidents</span>
            <AlertTriangle className="h-4 w-4 text-red-400" />
          </div>
          <div className="mt-2 text-2xl font-semibold text-slate-100">{openCount}</div>
        </div>

        <div className="rounded-lg border border-charcoal-800 bg-charcoal-900 p-4">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Verified &amp; Resolved</span>
            <CheckCircle2 className="h-4 w-4 text-emerald-400" />
          </div>
          <div className="mt-2 text-2xl font-semibold text-slate-100">{resolvedCount}</div>
        </div>

        <div className="rounded-lg border border-charcoal-800 bg-charcoal-900 p-4">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Observed Services</span>
            <Server className="h-4 w-4 text-amber-400" />
          </div>
          <div className="mt-2 text-2xl font-semibold text-slate-100">{services.length}</div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-lg border border-charcoal-800 bg-charcoal-900 p-4">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-200">Recent Incidents</h2>
            <Link to="/incidents" className="text-xs text-blue-400 hover:underline">
              View all
            </Link>
          </div>
          {!activeProjectId ? (
            <p className="text-xs text-slate-400">
              Create or select a project to view incoming incidents.
            </p>
          ) : incidentsQuery.isLoading ? (
            <p className="text-xs text-slate-400">Loading incidents...</p>
          ) : incidents.length === 0 ? (
            <div className="space-y-3">
              <p className="text-xs text-slate-400">
                No incidents recorded yet. Send telemetry using <code>@causalloop/node</code> or load a sample incident.
              </p>
              <button
                type="button"
                onClick={() => seedDemoMutation.mutate()}
                disabled={seedDemoMutation.isPending}
                className="inline-flex items-center gap-1.5 rounded border border-charcoal-700 bg-charcoal-850 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-charcoal-800 disabled:opacity-50"
              >
                <Sparkles className="h-3.5 w-3.5 text-blue-400" />
                {seedDemoMutation.isPending ? "Seeding sample incident..." : "Load Sample Incident (Demo)"}
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              {incidents.slice(0, 6).map((inc) => (
                <Link
                  key={inc._id}
                  to={`/incidents/${inc._id}`}
                  className="flex items-center justify-between rounded border border-charcoal-800 bg-charcoal-950 px-3 py-2 hover:border-charcoal-700"
                >
                  <div className="min-w-0 pr-3">
                    <div className="truncate text-sm font-medium text-slate-200">{inc.title}</div>
                    <div className="text-xs text-slate-500">
                      {inc.services.join(", ") || "unknown service"}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <StatusBadge tone={severityTone(inc.severity)}>{inc.severity}</StatusBadge>
                    <StatusBadge tone={statusTone(inc.status)}>{inc.status}</StatusBadge>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-lg border border-charcoal-800 bg-charcoal-900 p-4">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-200">Observed Services</h2>
            <Link to="/dependency-graph" className="text-xs text-blue-400 hover:underline">
              Open Graph
            </Link>
          </div>
          {services.length === 0 ? (
            <p className="text-xs text-slate-400">No runtime services reported yet.</p>
          ) : (
            <div className="space-y-2">
              {services.map((svc) => (
                <div
                  key={svc._id}
                  className="flex items-center justify-between rounded border border-charcoal-800 bg-charcoal-950 px-3 py-2"
                >
                  <div>
                    <div className="text-sm font-medium text-slate-200">{svc.name}</div>
                    <div className="text-xs text-slate-500">env: {svc.environment}</div>
                  </div>
                  <div className="flex items-center gap-3 text-xs">
                    <span className="text-slate-400">{svc.requestCount} reqs</span>
                    <StatusBadge tone={svc.errorCount > 0 ? "red" : "green"}>
                      {svc.errorCount} errors
                    </StatusBadge>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {capabilitiesQuery.data && (
        <div className="rounded-lg border border-charcoal-800 bg-charcoal-900 p-4 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-400">
          <div className="flex items-center gap-2">
            <Play className="h-3.5 w-3.5 text-blue-400" />
            <span>
              Runtime Capabilities: Queue=<strong>{capabilitiesQuery.data.queueDriver}</strong> |
              Replay Isolation=<strong>{capabilitiesQuery.data.replayIsolationMode}</strong>
            </span>
          </div>
          <Link to="/settings" className="text-blue-400 hover:underline">
            View integration settings
          </Link>
        </div>
      )}
    </div>
  );
}
