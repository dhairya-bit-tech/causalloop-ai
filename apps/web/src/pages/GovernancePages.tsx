import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { BarChart3, Settings, Users } from "lucide-react";
import { apiRequest } from "../lib/api";
import { useAuthStore } from "../store/authStore";
import { StatusBadge } from "../components/StatusBadge";

export function AnalyticsPage() {
  const { activeOrgId, activeProjectId } = useAuthStore();

  const usageQuery = useQuery({
    queryKey: ["usage", activeOrgId],
    queryFn: () =>
      apiRequest<{ items: Array<{ metric: string; periodDate: string; total: number }> }>(
        `/organizations/${activeOrgId}/usage`
      ),
    enabled: Boolean(activeOrgId),
  });

  const incidentsQuery = useQuery({
    queryKey: ["incidents", activeProjectId],
    queryFn: () =>
      apiRequest<{ items: Array<{ severity: string; status: string }> }>(
        `/projects/${activeProjectId}/incidents`
      ),
    enabled: Boolean(activeProjectId),
  });

  const metricTotals = Object.entries(
    (usageQuery.data?.items ?? []).reduce<Record<string, number>>((acc, item) => {
      acc[item.metric] = (acc[item.metric] ?? 0) + item.total;
      return acc;
    }, {})
  ).map(([metric, total]) => ({ metric, total }));

  const severityCounts = ["critical", "high", "medium", "low"].map((sev) => ({
    severity: sev,
    count: (incidentsQuery.data?.items ?? []).filter((i) => i.severity === sev).length,
  }));

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2">
        <BarChart3 className="h-5 w-5 text-blue-400" />
        <div>
          <h1 className="text-xl font-semibold text-slate-100">Usage &amp; Incident Analytics</h1>
          <p className="text-sm text-slate-400">
            Live metrics computed from persisted organization usage records and incident documents.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-lg border border-charcoal-800 bg-charcoal-900 p-4 space-y-3">
          <h2 className="text-sm font-semibold text-slate-200">Platform Activity by Metric</h2>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={metricTotals}>
                <XAxis dataKey="metric" stroke="#94a3b8" fontSize={11} />
                <YAxis stroke="#94a3b8" fontSize={11} />
                <Tooltip contentStyle={{ backgroundColor: "#0f1218", borderColor: "#272e3d" }} />
                <Bar dataKey="total" fill="#3b82f6" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-lg border border-charcoal-800 bg-charcoal-900 p-4 space-y-3">
          <h2 className="text-sm font-semibold text-slate-200">Incidents by Severity</h2>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={severityCounts}>
                <XAxis dataKey="severity" stroke="#94a3b8" fontSize={11} />
                <YAxis stroke="#94a3b8" fontSize={11} allowDecimals={false} />
                <Tooltip contentStyle={{ backgroundColor: "#0f1218", borderColor: "#272e3d" }} />
                <Bar dataKey="count" fill="#ef4444" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>
    </div>
  );
}

export function TeamPage() {
  const qc = useQueryClient();
  const activeOrgId = useAuthStore((s) => s.activeOrgId);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"admin" | "developer" | "viewer">("developer");

  const orgQuery = useQuery({
    queryKey: ["org-details", activeOrgId],
    queryFn: () =>
      apiRequest<{
        name: string;
        members: Array<{ id: string; name: string; email: string; role: string }>;
      }>(`/organizations/${activeOrgId}`),
    enabled: Boolean(activeOrgId),
  });

  const auditQuery = useQuery({
    queryKey: ["audit-logs", activeOrgId],
    queryFn: () =>
      apiRequest<{
        items: Array<{ _id: string; action: string; resourceType: string; createdAt: string }>;
      }>(`/organizations/${activeOrgId}/audit-logs`),
    enabled: Boolean(activeOrgId),
  });

  const inviteMutation = useMutation({
    mutationFn: () =>
      apiRequest(`/organizations/${activeOrgId}/members`, {
        method: "PATCH",
        body: JSON.stringify({ email, role }),
      }),
    onSuccess: () => {
      setEmail("");
      void qc.invalidateQueries({ queryKey: ["org-details", activeOrgId] });
    },
  });

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2">
        <Users className="h-5 w-5 text-blue-400" />
        <div>
          <h1 className="text-xl font-semibold text-slate-100">Team Management &amp; Audit Logs</h1>
          <p className="text-sm text-slate-400">
            Manage role-based access control (Owner, Admin, Developer, Viewer) and security audit trails.
          </p>
        </div>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          inviteMutation.mutate();
        }}
        className="rounded-lg border border-charcoal-800 bg-charcoal-900 p-4 flex flex-wrap gap-3"
      >
        <input
          type="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="Registered user email"
          className="flex-1 min-w-[220px] rounded border border-charcoal-700 bg-charcoal-950 px-3 py-1.5 text-sm text-slate-100"
        />
        <select
          value={role}
          onChange={(e) => setRole(e.target.value as "admin" | "developer" | "viewer")}
          className="rounded border border-charcoal-700 bg-charcoal-950 px-3 py-1.5 text-sm text-slate-100"
        >
          <option value="admin">admin</option>
          <option value="developer">developer</option>
          <option value="viewer">viewer</option>
        </select>
        <button
          type="submit"
          className="rounded bg-blue-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-blue-500"
        >
          Assign Role
        </button>
      </form>

      <div className="rounded-lg border border-charcoal-800 bg-charcoal-900 p-4 space-y-2">
        <h2 className="text-sm font-semibold text-slate-200">Members</h2>
        {(orgQuery.data?.members ?? []).map((m) => (
          <div
            key={m.id}
            className="flex items-center justify-between rounded border border-charcoal-800 bg-charcoal-950 px-3 py-2 text-xs"
          >
            <div>
              <span className="font-medium text-slate-200">{m.name}</span>
              <span className="ml-2 text-slate-500">{m.email}</span>
            </div>
            <StatusBadge tone="blue">{m.role}</StatusBadge>
          </div>
        ))}
      </div>

      <div className="rounded-lg border border-charcoal-800 bg-charcoal-900 p-4 space-y-2">
        <h2 className="text-sm font-semibold text-slate-200">Recent Audit Events</h2>
        {(auditQuery.data?.items ?? []).slice(0, 10).map((log) => (
          <div
            key={log._id}
            className="flex items-center justify-between rounded border border-charcoal-800 bg-charcoal-950 px-3 py-1.5 text-xs font-mono"
          >
            <span className="text-slate-200">{log.action}</span>
            <span className="text-slate-500">{new Date(log.createdAt).toLocaleString()}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function SettingsPage() {
  const capQuery = useQuery({
    queryKey: ["capabilities"],
    queryFn: () =>
      apiRequest<{
        geminiConfigured: boolean;
        geminiModel: string;
        githubOAuthConfigured: boolean;
        githubWebhookConfigured: boolean;
        queueDriver: string;
        objectStorageDriver: string;
        replayIsolationMode: string;
      }>("/system/capabilities"),
  });

  const activeProjectId = useAuthStore((s) => s.activeProjectId);
  const caps = capQuery.data;

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2">
        <Settings className="h-5 w-5 text-blue-400" />
        <div>
          <h1 className="text-xl font-semibold text-slate-100">Platform Settings &amp; SDK Setup</h1>
          <p className="text-sm text-slate-400">
            Verify external credentials, runtime isolation modes, and SDK instrumentation snippets.
          </p>
        </div>
      </div>

      {caps && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-lg border border-charcoal-800 bg-charcoal-900 p-4 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-200">Google Gemini AI</span>
              <StatusBadge tone={caps.geminiConfigured ? "green" : "amber"}>
                {caps.geminiConfigured ? "Configured" : "Key Missing"}
              </StatusBadge>
            </div>
            <p className="text-slate-400">Model: {caps.geminiModel}</p>
          </div>

          <div className="rounded-lg border border-charcoal-800 bg-charcoal-900 p-4 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-200">GitHub OAuth &amp; Webhooks</span>
              <StatusBadge tone={caps.githubOAuthConfigured ? "green" : "amber"}>
                {caps.githubOAuthConfigured ? "Configured" : "Not Configured"}
              </StatusBadge>
            </div>
            <p className="text-slate-400">
              Webhook HMAC Secret: {caps.githubWebhookConfigured ? "Set" : "Not Set"}
            </p>
          </div>

          <div className="rounded-lg border border-charcoal-800 bg-charcoal-900 p-4 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-200">Queue &amp; Storage</span>
              <StatusBadge tone="blue">{caps.queueDriver}</StatusBadge>
            </div>
            <p className="text-slate-400">Object Storage Driver: {caps.objectStorageDriver}</p>
          </div>

          <div className="rounded-lg border border-charcoal-800 bg-charcoal-900 p-4 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-200">Replay Isolation</span>
              <StatusBadge tone="blue">{caps.replayIsolationMode}</StatusBadge>
            </div>
            <p className="text-slate-400">Enforces non-secret sandboxed execution with timeouts.</p>
          </div>
        </div>
      )}

      <div className="rounded-lg border border-charcoal-800 bg-charcoal-900 p-4 space-y-2">
        <h2 className="text-sm font-semibold text-slate-200">@causalloop/node SDK Integration</h2>
        <pre className="overflow-x-auto rounded border border-charcoal-800 bg-charcoal-950 p-3 text-xs font-mono text-slate-300">{`import { CausalLoop } from "@causalloop/node";

CausalLoop.init({
  projectId: "${activeProjectId ?? "<YOUR_PROJECT_ID>"}",
  apiKey: process.env.CAUSALLOOP_INGEST_KEY,
  environment: "production",
  captureErrors: true,
  captureRequests: true
});

app.use(CausalLoop.expressMiddleware());
app.use(CausalLoop.expressErrorMiddleware());`}</pre>
      </div>
    </div>
  );
}
