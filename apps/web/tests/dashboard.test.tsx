import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { LoginPage } from "../src/pages/AuthPages";
import { OverviewPage } from "../src/pages/OverviewPage";
import { useAuthStore } from "../src/store/authStore";

function wrapWithProviders(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>
  );
}

describe("CausalLoop Web Dashboard", () => {
  beforeEach(() => {
    useAuthStore.getState().clearSession();
    vi.restoreAllMocks();
  });

  it("renders login form and displays API validation/auth error states", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      if (String(input).includes("/system/capabilities")) {
        return new Response(JSON.stringify({ databaseConnected: true }), { status: 200 });
      }
      return new Response(
        JSON.stringify({ error: { code: "INVALID_CREDENTIALS", message: "Invalid email or password" } }),
        {
          status: 401,
          headers: { "Content-Type": "application/json" },
        }
      );
    });

    wrapWithProviders(<LoginPage />);

    fireEvent.change(screen.getByPlaceholderText("engineer@company.com"), {
      target: { value: "bad@test.com" },
    });
    fireEvent.change(screen.getByPlaceholderText("••••••••"), {
      target: { value: "wrong" },
    });
    fireEvent.click(screen.getByRole("button", { name: /sign in/i }));

    await waitFor(() => {
      expect(screen.getByText("Invalid email or password")).toBeInTheDocument();
    });
  });

  it("renders organization overview with real fetched projects, incidents, and services", async () => {
    useAuthStore.getState().setSession({
      user: { id: "u1", name: "Alice", email: "alice@test.com" },
      organizations: [{ id: "org1", name: "Alpha Eng", slug: "alpha", role: "owner" }],
      accessToken: "tok",
    });
    useAuthStore.getState().setActiveProjectId("proj1");

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/projects?organizationId")) {
        return new Response(JSON.stringify({ items: [{ _id: "proj1", name: "Orders", environment: "production" }] }), { status: 200 });
      }
      if (url.includes("/incidents")) {
        return new Response(
          JSON.stringify({
            items: [{ _id: "inc1", title: "DB Timeout on /api/orders", severity: "critical", status: "open", services: ["orders-api"], createdAt: new Date().toISOString() }],
            total: 1,
          }),
          { status: 200 }
        );
      }
      if (url.includes("/services")) {
        return new Response(
          JSON.stringify({
            items: [{ _id: "s1", name: "orders-api", environment: "production", errorCount: 2, requestCount: 15 }],
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          geminiConfigured: false,
          githubOAuthConfigured: false,
          queueDriver: "local",
          replayIsolationMode: "auto",
        }),
        { status: 200 }
      );
    });

    wrapWithProviders(<OverviewPage />);

    await waitFor(() => {
      expect(screen.getByText("Alpha Eng Overview")).toBeInTheDocument();
      expect(screen.getByText("DB Timeout on /api/orders")).toBeInTheDocument();
      expect(screen.getAllByText("orders-api").length).toBeGreaterThanOrEqual(2);
    });
  });
});
