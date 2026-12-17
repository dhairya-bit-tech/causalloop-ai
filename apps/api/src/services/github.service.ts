import fs from "node:fs/promises";
import path from "node:path";
import { analyzeRepositoryDirectory } from "@causalloop/repository-analyzer";
import { getEnv } from "@causalloop/shared";
import {
  PullRequestModel,
  RepositoryAnalysisModel,
  RepositoryModel,
  UserModel,
} from "../models/index.js";
import { AppError } from "../utils/errors.js";
import { recordAuditLog } from "./audit.service.js";

export function getGitHubOAuthUrl(state: string): { configured: boolean; url?: string; message?: string } {
  const env = getEnv();
  if (!env.GITHUB_CLIENT_ID) {
    return {
      configured: false,
      message:
        "GitHub OAuth is not configured. Set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET in .env to enable OAuth repository discovery.",
    };
  }
  const params = new URLSearchParams({
    client_id: env.GITHUB_CLIENT_ID,
    redirect_uri: env.GITHUB_OAUTH_CALLBACK_URL,
    scope: "repo read:user user:email",
    state,
  });
  return {
    configured: true,
    url: `https://github.com/login/oauth/authorize?${params.toString()}`,
  };
}

export async function exchangeGitHubOAuthCode(code: string, userId: string) {
  const env = getEnv();
  if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) {
    throw new AppError(
      422,
      "GITHUB_NOT_CONFIGURED",
      "GitHub OAuth credentials are not configured on the server"
    );
  }

  const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code,
    }),
  });

  const tokenData = (await tokenRes.json()) as { access_token?: string; error?: string };
  if (!tokenData.access_token) {
    throw new AppError(400, "GITHUB_OAUTH_FAILED", tokenData.error ?? "Failed to exchange OAuth code");
  }

  const userRes = await fetch("https://api.github.com/user", {
    headers: {
      Authorization: `Bearer ${tokenData.access_token}`,
      Accept: "application/vnd.github+json",
    },
  });
  const ghUser = (await userRes.json()) as { id: number; login: string };

  await UserModel.updateOne(
    { _id: userId },
    {
      githubId: String(ghUser.id),
      githubUsername: ghUser.login,
      githubAccessTokenEncrypted: tokenData.access_token,
    }
  );

  return { githubUsername: ghUser.login, connected: true };
}

export async function listAvailableGitHubRepositories(userId: string) {
  const user = await UserModel.findById(userId).select("+githubAccessTokenEncrypted").lean();
  if (!user?.githubAccessTokenEncrypted) {
    return {
      configured: Boolean(getEnv().GITHUB_CLIENT_ID),
      connected: false,
      repositories: [],
      message:
        "No GitHub account token linked. Connect GitHub OAuth or register a local workspace repository path for static analysis.",
    };
  }

  const res = await fetch("https://api.github.com/user/repos?per_page=50&sort=updated", {
    headers: {
      Authorization: `Bearer ${user.githubAccessTokenEncrypted}`,
      Accept: "application/vnd.github+json",
    },
  });

  if (!res.ok) {
    throw new AppError(502, "GITHUB_API_ERROR", `GitHub API returned ${res.status}`);
  }

  const repos = (await res.json()) as Array<{
    id: number;
    full_name: string;
    default_branch: string;
    html_url: string;
    private: boolean;
  }>;

  return {
    configured: true,
    connected: true,
    repositories: repos.map((r) => ({
      id: r.id,
      fullName: r.full_name,
      defaultBranch: r.default_branch,
      htmlUrl: r.html_url,
      private: r.private,
    })),
  };
}

export async function connectRepository(params: {
  userId: string;
  organizationId: string;
  projectId: string;
  fullName: string;
  defaultBranch: string;
  localPath?: string;
  provider: "github" | "local";
}) {
  if (params.localPath) {
    const resolved = path.resolve(params.localPath);
    try {
      const stat = await fs.stat(resolved);
      if (!stat.isDirectory()) {
        throw new AppError(400, "INVALID_LOCAL_PATH", "localPath must be an existing directory");
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError(400, "INVALID_LOCAL_PATH", "localPath does not exist");
    }
  }

  const repo = await RepositoryModel.findOneAndUpdate(
    { projectId: params.projectId, fullName: params.fullName },
    {
      organizationId: params.organizationId,
      projectId: params.projectId,
      fullName: params.fullName,
      defaultBranch: params.defaultBranch,
      localPath: params.localPath ? path.resolve(params.localPath) : undefined,
      provider: params.provider,
      htmlUrl:
        params.provider === "github" ? `https://github.com/${params.fullName}` : undefined,
    },
    { upsert: true, new: true }
  );

  await recordAuditLog({
    organizationId: params.organizationId,
    actorUserId: params.userId,
    action: "repository.connect",
    resourceType: "repository",
    resourceId: repo._id.toString(),
    metadata: { fullName: params.fullName, provider: params.provider },
  });

  // Automatically trigger static TypeScript AST analysis if a localPath is available
  let analysis = null;
  if (repo.localPath) {
    analysis = await runRepositoryAnalysis(repo._id.toString(), params.userId);
  }

  return { repository: repo.toObject(), analysis };
}

export async function runRepositoryAnalysis(repositoryId: string, userId?: string) {
  const repo = await RepositoryModel.findById(repositoryId);
  if (!repo) {
    throw new AppError(404, "REPOSITORY_NOT_FOUND", "Repository not found");
  }

  if (!repo.localPath) {
    throw new AppError(
      422,
      "NO_LOCAL_SOURCE",
      "Static AST analysis requires a checked-out localPath or cloned workspace; arbitrary remote execution is disabled in the API server."
    );
  }

  const output = await analyzeRepositoryDirectory(repo.localPath);
  const saved = await RepositoryAnalysisModel.create({
    organizationId: repo.organizationId,
    projectId: repo.projectId,
    repositoryId: repo._id,
    commitSha: "HEAD",
    fileCount: output.fileCount,
    files: output.files,
    dependencies: output.dependencies,
    routes: output.routes,
    callGraph: output.callGraph,
    summary: output.summary,
  });

  repo.lastAnalyzedAt = new Date();
  await repo.save();

  if (userId) {
    await recordAuditLog({
      organizationId: repo.organizationId.toString(),
      actorUserId: userId,
      action: "repository.analyze",
      resourceType: "repository_analysis",
      resourceId: saved._id.toString(),
    });
  }

  return saved.toObject();
}

export async function getLatestRepositoryAnalysis(repositoryId: string, organizationId: string) {
  const analysis = await RepositoryAnalysisModel.findOne({ repositoryId, organizationId })
    .sort({ createdAt: -1 })
    .lean();
  return analysis;
}

export async function listProjectRepositories(projectId: string, organizationId: string) {
  return RepositoryModel.find({ projectId, organizationId }).sort({ createdAt: -1 }).lean();
}

export async function fetchGitHubCommitsAndPrs(repositoryId: string, userId: string) {
  const repo = await RepositoryModel.findById(repositoryId);
  if (!repo) {
    throw new AppError(404, "REPOSITORY_NOT_FOUND", "Repository not found");
  }

  const user = await UserModel.findById(userId).select("+githubAccessTokenEncrypted").lean();
  if (repo.provider === "github" && user?.githubAccessTokenEncrypted) {
    const [commitsRes, prsRes] = await Promise.all([
      fetch(`https://api.github.com/repos/${repo.fullName}/commits?per_page=15`, {
        headers: {
          Authorization: `Bearer ${user.githubAccessTokenEncrypted}`,
          Accept: "application/vnd.github+json",
        },
      }),
      fetch(`https://api.github.com/repos/${repo.fullName}/pulls?state=all&per_page=15`, {
        headers: {
          Authorization: `Bearer ${user.githubAccessTokenEncrypted}`,
          Accept: "application/vnd.github+json",
        },
      }),
    ]);

    const commits = commitsRes.ok ? await commitsRes.json() : [];
    const pulls = prsRes.ok ? await prsRes.json() : [];
    return { source: "github_api", commits, pulls };
  }

  const storedPrs = await PullRequestModel.find({ repositoryId: repo._id })
    .sort({ createdAt: -1 })
    .lean();
  return { source: "stored", commits: [], pulls: storedPrs };
}

export async function extractRelevantCodeSnippets(
  projectId: string,
  organizationId: string,
  routeOrKeyword?: string
) {
  const repos = await RepositoryModel.find({ projectId, organizationId }).lean();
  const snippets: Array<{ file: string; startLine: number; endLine: number; content: string }> = [];

  for (const repo of repos) {
    if (!repo.localPath) continue;
    const analysis = await RepositoryAnalysisModel.findOne({
      repositoryId: repo._id,
      organizationId,
    })
      .sort({ createdAt: -1 })
      .lean();

    const candidateFiles = new Set<string>();
    if (analysis && Array.isArray(analysis.files)) {
      for (const f of analysis.files as Array<{
        file: string;
        routes?: Array<{ path: string }>;
      }>) {
        if (
          !routeOrKeyword ||
          f.file.toLowerCase().includes(routeOrKeyword.toLowerCase()) ||
          f.routes?.some((r) => routeOrKeyword.includes(r.path) || r.path.includes(routeOrKeyword))
        ) {
          candidateFiles.add(f.file);
        }
      }
      if (candidateFiles.size === 0) {
        for (const f of (analysis.files as Array<{ file: string }>).slice(0, 3)) {
          candidateFiles.add(f.file);
        }
      }
    }

    for (const relFile of Array.from(candidateFiles).slice(0, 5)) {
      const absFile = path.resolve(repo.localPath, relFile);
      if (!absFile.startsWith(path.resolve(repo.localPath))) continue;
      try {
        const raw = await fs.readFile(absFile, "utf8");
        const lines = raw.split(/\r?\n/);
        snippets.push({
          file: relFile,
          startLine: 1,
          endLine: Math.min(lines.length, 160),
          content: lines.slice(0, 160).join("\n"),
        });
      } catch {
        // Ignore unreadable file
      }
    }
  }

  return snippets;
}
