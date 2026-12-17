import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Activity, AlertCircle } from "lucide-react";
import { apiRequest, ApiError } from "../lib/api";
import { useAuthStore, type AuthUser, type OrgSummary } from "../store/authStore";

function useDbCapabilityNotice() {
  const [dbMissing, setDbMissing] = useState(false);
  useEffect(() => {
    apiRequest<{ databaseConnected?: boolean }>("/system/capabilities")
      .then((cap) => {
        if (cap.databaseConnected === false) setDbMissing(true);
      })
      .catch(() => undefined);
  }, []);
  return dbMissing;
}

export function LoginPage() {
  const navigate = useNavigate();
  const setSession = useAuthStore((s) => s.setSession);
  const setActiveProjectId = useAuthStore((s) => s.setActiveProjectId);
  const dbMissing = useDbCapabilityNotice();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [demoLoading, setDemoLoading] = useState(false);

  const handleLaunchDemo = async () => {
    setError(null);
    setDemoLoading(true);
    try {
      const suffix = Date.now().toString(36);
      const reg = await apiRequest<{
        user: AuthUser;
        organization: OrgSummary;
        accessToken: string;
        refreshToken: string;
      }>("/auth/register", {
        method: "POST",
        body: JSON.stringify({
          name: "Demo Reviewer",
          email: `demo-${suffix}@causalloop.dev`,
          password: "DemoPassword123!",
          organizationName: "CausalLoop Demo Org",
        }),
      });
      setSession({
        user: reg.user,
        organizations: [reg.organization],
        accessToken: reg.accessToken,
        refreshToken: reg.refreshToken,
      });
      const proj = await apiRequest<{ _id: string }>("/projects", {
        method: "POST",
        body: JSON.stringify({
          organizationId: reg.organization.id,
          name: "Sample Orders API (Demo)",
          description: "Pre-seeded demo workspace with deterministic timeline & regression test",
          environment: "production",
        }),
      });
      setActiveProjectId(proj._id);
      await apiRequest(`/projects/${proj._id}/seed-demo`, { method: "POST" });
      navigate("/");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to initialize demo workspace");
    } finally {
      setDemoLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await apiRequest<{
        user: AuthUser;
        organizations: OrgSummary[];
        accessToken: string;
        refreshToken: string;
      }>("/auth/login", {
        method: "POST",
        body: JSON.stringify({ email, password }),
      });
      setSession(res);
      navigate("/");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Login failed");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-charcoal-950 px-4">
      <div className="w-full max-w-md rounded-lg border border-charcoal-800 bg-charcoal-900 p-6">
        <div className="mb-6 flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded bg-blue-500/20 text-blue-400 border border-blue-500/30">
            <Activity className="h-4 w-4" />
          </div>
          <div>
            <h1 className="text-lg font-semibold text-slate-100">Sign in to CausalLoop AI</h1>
            <p className="text-xs text-slate-400">
              Production failure reconstruction &amp; regression verification
            </p>
          </div>
        </div>

        {dbMissing && (
          <div className="mb-4 rounded border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
            <strong>Deployment Setup Required:</strong> <code>MONGODB_URI</code> is not connected yet on this host. Add a MongoDB Atlas URI in Netlify Environment Variables to enable persistent sign-in and workspace data.
          </div>
        )}

        {error && (
          <div className="mb-4 flex items-center gap-2 rounded border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">Work Email</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="engineer@company.com"
              className="w-full rounded border border-charcoal-700 bg-charcoal-950 px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">Password</label>
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="w-full rounded border border-charcoal-700 bg-charcoal-950 px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={loading || demoLoading}
            className="w-full rounded bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
          >
            {loading ? "Signing in..." : "Sign in"}
          </button>
          <button
            type="button"
            onClick={handleLaunchDemo}
            disabled={loading || demoLoading}
            className="w-full rounded border border-charcoal-700 bg-charcoal-850 px-4 py-2 text-sm font-medium text-slate-200 hover:bg-charcoal-800 disabled:opacity-50"
          >
            {demoLoading ? "Preparing live demo workspace..." : "Launch Interactive Demo Workspace"}
          </button>
        </form>

        <p className="mt-4 text-center text-xs text-slate-400">
          Need a workspace?{" "}
          <Link to="/register" className="text-blue-400 hover:underline">
            Create an account
          </Link>
        </p>
      </div>
    </div>
  );
}

export function RegisterPage() {
  const navigate = useNavigate();
  const setSession = useAuthStore((s) => s.setSession);
  const dbMissing = useDbCapabilityNotice();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [organizationName, setOrganizationName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await apiRequest<{
        user: AuthUser;
        organization: OrgSummary;
        accessToken: string;
        refreshToken: string;
      }>("/auth/register", {
        method: "POST",
        body: JSON.stringify({
          name,
          email,
          password,
          organizationName: organizationName || undefined,
        }),
      });
      setSession({
        user: res.user,
        organizations: [res.organization],
        accessToken: res.accessToken,
        refreshToken: res.refreshToken,
      });
      navigate("/");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Registration failed");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-charcoal-950 px-4">
      <div className="w-full max-w-md rounded-lg border border-charcoal-800 bg-charcoal-900 p-6">
        <div className="mb-6 flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded bg-blue-500/20 text-blue-400 border border-blue-500/30">
            <Activity className="h-4 w-4" />
          </div>
          <div>
            <h1 className="text-lg font-semibold text-slate-100">Create CausalLoop Workspace</h1>
            <p className="text-xs text-slate-400">
              Multi-tenant organization with RBAC &amp; isolated replay
            </p>
          </div>
        </div>

        {dbMissing && (
          <div className="mb-4 rounded border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
            <strong>Deployment Setup Required:</strong> <code>MONGODB_URI</code> is not connected yet on this host. Add a MongoDB Atlas URI in Netlify Environment Variables to enable persistent sign-in and workspace data.
          </div>
        )}

        {error && (
          <div className="mb-4 flex items-center gap-2 rounded border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">Full Name</label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Alice Architect"
              className="w-full rounded border border-charcoal-700 bg-charcoal-950 px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">Email</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="alice@company.com"
              className="w-full rounded border border-charcoal-700 bg-charcoal-950 px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">
              Password (min 8 chars, upper/lower/digit)
            </label>
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Password123!"
              className="w-full rounded border border-charcoal-700 bg-charcoal-950 px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">
              Organization Name
            </label>
            <input
              type="text"
              value={organizationName}
              onChange={(e) => setOrganizationName(e.target.value)}
              placeholder="Acme Platform Eng"
              className="w-full rounded border border-charcoal-700 bg-charcoal-950 px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={loading}
            className="w-full rounded bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
          >
            {loading ? "Creating workspace..." : "Create Account"}
          </button>
        </form>

        <p className="mt-4 text-center text-xs text-slate-400">
          Already registered?{" "}
          <Link to="/login" className="text-blue-400 hover:underline">
            Sign in
          </Link>
        </p>
      </div>
    </div>
  );
}
