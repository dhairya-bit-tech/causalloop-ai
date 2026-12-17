import { useEffect, useState } from "react";
import { NavLink, Outlet, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  BarChart3,
  ChevronLeft,
  ChevronRight,
  Cpu,
  FlaskConical,
  FolderGit2,
  GitPullRequest,
  LayoutDashboard,
  LogOut,
  Network,
  Play,
  SearchCode,
  Server,
  Settings,
  Users,
} from "lucide-react";
import { apiRequest } from "../lib/api";
import { useProjectRealtime } from "../lib/socket";
import { useAuthStore } from "../store/authStore";

interface ProjectItem {
  _id: string;
  name: string;
  environment: string;
}

export function AppLayout() {
  const [collapsed, setCollapsed] = useState(false);
  const navigate = useNavigate();
  const {
    user,
    organizations,
    activeOrgId,
    activeProjectId,
    setActiveOrgId,
    setActiveProjectId,
    clearSession,
  } = useAuthStore();

  useProjectRealtime(activeProjectId);

  const projectsQuery = useQuery({
    queryKey: ["projects", activeOrgId],
    queryFn: () =>
      apiRequest<{ items: ProjectItem[] }>(
        activeOrgId ? `/projects?organizationId=${activeOrgId}` : "/projects"
      ),
    enabled: Boolean(user),
  });

  const projects = projectsQuery.data?.items ?? [];

  useEffect(() => {
    if (!activeProjectId && projects.length > 0 && projects[0]) {
      setActiveProjectId(projects[0]._id);
    }
  }, [activeProjectId, projects, setActiveProjectId]);

  const handleLogout = async () => {
    try {
      await apiRequest("/auth/logout", { method: "POST" }, false);
    } catch {
      // ignore logout transport error
    }
    clearSession();
    navigate("/login");
  };

  const navLinkClass = ({ isActive }: { isActive: boolean }) =>
    `flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm transition-colors ${
      isActive
        ? "bg-charcoal-800 text-slate-100 border border-charcoal-700"
        : "text-slate-400 hover:bg-charcoal-850 hover:text-slate-200 border border-transparent"
    }`;

  return (
    <div className="flex min-h-screen bg-charcoal-950 text-slate-100">
      <aside
        className={`flex flex-col border-r border-charcoal-800 bg-charcoal-900 transition-all duration-150 ${
          collapsed ? "w-16" : "w-64"
        }`}
      >
        <div className="flex h-14 items-center justify-between border-b border-charcoal-800 px-3">
          {!collapsed && (
            <div className="flex items-center gap-2">
              <div className="flex h-7 w-7 items-center justify-center rounded bg-blue-500/20 text-blue-400 border border-blue-500/30">
                <Activity className="h-4 w-4" />
              </div>
              <span className="text-sm font-semibold tracking-tight text-slate-100">
                CausalLoop AI
              </span>
            </div>
          )}
          <button
            onClick={() => setCollapsed((c) => !c)}
            className="rounded p-1 text-slate-400 hover:bg-charcoal-800 hover:text-slate-200"
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          >
            {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
          </button>
        </div>

        {!collapsed && (
          <div className="border-b border-charcoal-800 p-3 space-y-2">
            <div>
              <label className="block text-[11px] uppercase tracking-wider text-slate-500 mb-1">
                Organization
              </label>
              <select
                value={activeOrgId ?? ""}
                onChange={(e) => setActiveOrgId(e.target.value)}
                className="w-full rounded border border-charcoal-700 bg-charcoal-850 px-2 py-1 text-xs text-slate-200 focus:border-blue-500 focus:outline-none"
              >
                {organizations.map((org) => (
                  <option key={org.id} value={org.id}>
                    {org.name} ({org.role})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] uppercase tracking-wider text-slate-500 mb-1">
                Active Project
              </label>
              <select
                value={activeProjectId ?? ""}
                onChange={(e) => setActiveProjectId(e.target.value || null)}
                className="w-full rounded border border-charcoal-700 bg-charcoal-850 px-2 py-1 text-xs text-slate-200 focus:border-blue-500 focus:outline-none"
              >
                {projects.length === 0 ? (
                  <option value="">No projects yet</option>
                ) : (
                  projects.map((p) => (
                    <option key={p._id} value={p._id}>
                      {p.name} ({p.environment})
                    </option>
                  ))
                )}
              </select>
            </div>
          </div>
        )}

        <nav className="flex-1 overflow-y-auto p-2 space-y-4">
          <div className="space-y-1">
            <NavLink to="/" end className={navLinkClass}>
              <LayoutDashboard className="h-4 w-4 shrink-0" />
              {!collapsed && <span>Overview</span>}
            </NavLink>
          </div>

          <div className="space-y-1">
            {!collapsed && (
              <div className="px-2.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Projects
              </div>
            )}
            <NavLink to="/projects" className={navLinkClass}>
              <FolderGit2 className="h-4 w-4 shrink-0" />
              {!collapsed && <span>Project Management</span>}
            </NavLink>
            <NavLink to="/repositories" className={navLinkClass}>
              <SearchCode className="h-4 w-4 shrink-0" />
              {!collapsed && <span>Repositories</span>}
            </NavLink>
            <NavLink to="/github" className={navLinkClass}>
              <Server className="h-4 w-4 shrink-0" />
              {!collapsed && <span>GitHub &amp; Services</span>}
            </NavLink>
            <NavLink to="/dependency-graph" className={navLinkClass}>
              <Network className="h-4 w-4 shrink-0" />
              {!collapsed && <span>Dependency Graph</span>}
            </NavLink>
          </div>

          <div className="space-y-1">
            {!collapsed && (
              <div className="px-2.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Incidents
              </div>
            )}
            <NavLink to="/incidents" className={navLinkClass}>
              <AlertTriangle className="h-4 w-4 shrink-0" />
              {!collapsed && <span>Active &amp; Resolved</span>}
            </NavLink>
            <NavLink to="/investigation" className={navLinkClass}>
              <Cpu className="h-4 w-4 shrink-0" />
              {!collapsed && <span>AI Investigation</span>}
            </NavLink>
            <NavLink to="/hypotheses" className={navLinkClass}>
              <Activity className="h-4 w-4 shrink-0" />
              {!collapsed && <span>Hypotheses</span>}
            </NavLink>
          </div>

          <div className="space-y-1">
            {!collapsed && (
              <div className="px-2.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Verification
              </div>
            )}
            <NavLink to="/replays" className={navLinkClass}>
              <Play className="h-4 w-4 shrink-0" />
              {!collapsed && <span>Replay Engine</span>}
            </NavLink>
            <NavLink to="/tests" className={navLinkClass}>
              <FlaskConical className="h-4 w-4 shrink-0" />
              {!collapsed && <span>Regression Tests</span>}
            </NavLink>
            <NavLink to="/pull-requests" className={navLinkClass}>
              <GitPullRequest className="h-4 w-4 shrink-0" />
              {!collapsed && <span>Pull Requests</span>}
            </NavLink>
          </div>

          <div className="space-y-1">
            {!collapsed && (
              <div className="px-2.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Governance
              </div>
            )}
            <NavLink to="/analytics" className={navLinkClass}>
              <BarChart3 className="h-4 w-4 shrink-0" />
              {!collapsed && <span>Analytics</span>}
            </NavLink>
            <NavLink to="/team" className={navLinkClass}>
              <Users className="h-4 w-4 shrink-0" />
              {!collapsed && <span>Team Management</span>}
            </NavLink>
            <NavLink to="/settings" className={navLinkClass}>
              <Settings className="h-4 w-4 shrink-0" />
              {!collapsed && <span>Settings</span>}
            </NavLink>
          </div>
        </nav>

        <div className="border-t border-charcoal-800 p-3">
          {!collapsed && user && (
            <div className="mb-2 truncate text-xs text-slate-400">
              <div className="font-medium text-slate-200 truncate">{user.name}</div>
              <div className="truncate">{user.email}</div>
            </div>
          )}
          <button
            onClick={handleLogout}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-xs text-slate-400 hover:bg-charcoal-800 hover:text-red-400"
          >
            <LogOut className="h-4 w-4 shrink-0" />
            {!collapsed && <span>Sign out</span>}
          </button>
        </div>
      </aside>

      <main className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-7xl p-6">
          <Outlet />
        </div>
      </main>
    </div>
  );
}
