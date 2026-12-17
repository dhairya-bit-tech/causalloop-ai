import { create } from "zustand";
import { persist } from "zustand/middleware";

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  githubUsername?: string;
}

export interface OrgSummary {
  id: string;
  name: string;
  slug: string;
  role: "owner" | "admin" | "developer" | "viewer";
}

interface AuthState {
  user: AuthUser | null;
  organizations: OrgSummary[];
  activeOrgId: string | null;
  activeProjectId: string | null;
  accessToken: string | null;
  refreshToken: string | null;
  setSession: (payload: {
    user: AuthUser;
    organizations: OrgSummary[];
    accessToken: string;
    refreshToken?: string;
  }) => void;
  setTokens: (accessToken: string, refreshToken?: string) => void;
  setActiveOrgId: (id: string) => void;
  setActiveProjectId: (id: string | null) => void;
  clearSession: () => void;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      user: null,
      organizations: [],
      activeOrgId: null,
      activeProjectId: null,
      accessToken: null,
      refreshToken: null,
      setSession: ({ user, organizations, accessToken, refreshToken }) =>
        set((state) => ({
          user,
          organizations,
          activeOrgId: state.activeOrgId ?? organizations[0]?.id ?? null,
          accessToken,
          refreshToken: refreshToken ?? state.refreshToken,
        })),
      setTokens: (accessToken, refreshToken) =>
        set((state) => ({
          accessToken,
          refreshToken: refreshToken ?? state.refreshToken,
        })),
      setActiveOrgId: (activeOrgId) => set({ activeOrgId, activeProjectId: null }),
      setActiveProjectId: (activeProjectId) => set({ activeProjectId }),
      clearSession: () =>
        set({
          user: null,
          organizations: [],
          activeOrgId: null,
          activeProjectId: null,
          accessToken: null,
          refreshToken: null,
        }),
    }),
    {
      name: "causalloop-auth",
    }
  )
);
