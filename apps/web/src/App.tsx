import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppLayout } from "./components/Layout";
import { LoginPage, RegisterPage } from "./pages/AuthPages";
import { AnalyticsPage, SettingsPage, TeamPage } from "./pages/GovernancePages";
import {
  HypothesesPage,
  IncidentDetailsPage,
  IncidentsListPage,
  InvestigationPage,
} from "./pages/IncidentPages";
import { OverviewPage } from "./pages/OverviewPage";
import {
  DependencyGraphPage,
  GitHubServicesPage,
  ProjectsPage,
  RepositoriesPage,
} from "./pages/ProjectPages";
import { PullRequestsPage, ReplaysPage, TestsPage } from "./pages/VerificationPages";
import { useAuthStore } from "./store/authStore";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const accessToken = useAuthStore((s) => s.accessToken);
  if (!accessToken) {
    return <Navigate to="/login" replace />;
  }
  return <>{children}</>;
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route
            element={
              <ProtectedRoute>
                <AppLayout />
              </ProtectedRoute>
            }
          >
            <Route path="/" element={<OverviewPage />} />
            <Route path="/projects" element={<ProjectsPage />} />
            <Route path="/repositories" element={<RepositoriesPage />} />
            <Route path="/github" element={<GitHubServicesPage />} />
            <Route path="/dependency-graph" element={<DependencyGraphPage />} />
            <Route path="/incidents" element={<IncidentsListPage />} />
            <Route path="/incidents/:id" element={<IncidentDetailsPage />} />
            <Route path="/investigation" element={<InvestigationPage />} />
            <Route path="/hypotheses" element={<HypothesesPage />} />
            <Route path="/replays" element={<ReplaysPage />} />
            <Route path="/tests" element={<TestsPage />} />
            <Route path="/pull-requests" element={<PullRequestsPage />} />
            <Route path="/analytics" element={<AnalyticsPage />} />
            <Route path="/team" element={<TeamPage />} />
            <Route path="/settings" element={<SettingsPage />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  );
}

export default App;
