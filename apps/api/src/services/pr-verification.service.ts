import {
  IncidentModel,
  PullRequestModel,
  RepositoryAnalysisModel,
  RepositoryModel,
  TestArtifactModel,
  UserModel,
  VerificationReportModel,
} from "../models/index.js";
import { AppError } from "../utils/errors.js";
import { recordAuditLog, recordUsage } from "./audit.service.js";
import { executeIncidentReplay } from "./replay.service.js";
import { executeTestArtifact } from "./test-artifact.service.js";
import { emitProjectEvent } from "./telemetry.service.js";

export async function upsertPullRequestFromWebhook(params: {
  repositoryFullName: string;
  prNumber: number;
  title: string;
  author: string;
  headSha: string;
  baseSha: string;
  branch: string;
  changedFiles: string[];
  state: "open" | "closed" | "merged";
  htmlUrl?: string;
}) {
  const repo = await RepositoryModel.findOne({ fullName: params.repositoryFullName });
  if (!repo) {
    return null;
  }

  const pr = await PullRequestModel.findOneAndUpdate(
    { repositoryId: repo._id, prNumber: params.prNumber },
    {
      organizationId: repo.organizationId,
      projectId: repo.projectId,
      repositoryId: repo._id,
      prNumber: params.prNumber,
      title: params.title,
      author: params.author,
      headSha: params.headSha,
      baseSha: params.baseSha,
      branch: params.branch,
      changedFiles: params.changedFiles,
      state: params.state,
      htmlUrl: params.htmlUrl,
    },
    { upsert: true, new: true }
  );

  return pr;
}

export async function verifyPullRequestFix(params: {
  pullRequestId: string;
  userId?: string;
  patchedAppPath?: string;
}) {
  const pr = await PullRequestModel.findById(params.pullRequestId);
  if (!pr) {
    throw new AppError(404, "PR_NOT_FOUND", "Pull request not found");
  }

  const repo = await RepositoryModel.findById(pr.repositoryId);
  if (!repo) {
    throw new AppError(404, "REPOSITORY_NOT_FOUND", "Repository not found");
  }

  // Map changed files to analyzed routes/components
  const analysis = await RepositoryAnalysisModel.findOne({ repositoryId: repo._id })
    .sort({ createdAt: -1 })
    .lean();

  const affectedRoutes = new Set<string>();
  if (analysis && Array.isArray(analysis.routes)) {
    for (const r of analysis.routes as Array<{ file: string; path: string }>) {
      if (pr.changedFiles.length === 0 || pr.changedFiles.some((cf) => cf.includes(r.file) || r.file.includes(cf))) {
        affectedRoutes.add(r.path);
      }
    }
  }

  const incidents = await IncidentModel.find({
    projectId: pr.projectId,
    status: { $in: ["open", "investigating", "reproduced", "resolved"] },
  })
    .sort({ createdAt: -1 })
    .limit(5)
    .lean();

  const relatedIncidents = incidents.filter(
    (inc) =>
      affectedRoutes.size === 0 ||
      !inc.route ||
      Array.from(affectedRoutes).some((ar) => inc.route?.includes(ar) || ar.includes(inc.route ?? ""))
  );

  let originalFailureReproduced = false;
  let patchedScenarioPassed = false;
  let regressionTestsPassed = false;
  const artifactIds: string[] = [];
  const relevantPathsTested: string[] = [];
  const remainingUncertainty: string[] = [];

  for (const inc of relatedIncidents.slice(0, 2)) {
    if (inc.route) relevantPathsTested.push(inc.route);

    if (repo.localPath) {
      try {
        const replay = await executeIncidentReplay({
          incidentId: inc._id.toString(),
          userId: params.userId,
          commitSha: pr.headSha,
          targetMode: "compare",
          localAppPath: repo.localPath,
          patchedAppPath: params.patchedAppPath ?? `${repo.localPath}/patched`,
          requests: [
            {
              method: inc.route?.includes("invoice") ? "GET" : "POST",
              path: inc.route ?? "/api/orders/query",
              body: { orderId: "ord-1", amount: 100, simulateTimeout: inc.route?.includes("query") },
              expectedStatus: inc.route?.includes("query") ? 503 : 200,
            },
          ],
          failureInjections: inc.route?.includes("query") ? [{ type: "db_timeout" }] : [],
          timeoutMs: 10000,
        });

        artifactIds.push(replay._id.toString());
        if (replay.comparisonSummary?.originalReproduced) originalFailureReproduced = true;
        if (replay.comparisonSummary?.patchedResolved) patchedScenarioPassed = true;
      } catch (err) {
        remainingUncertainty.push(
          `Replay failed for incident ${inc._id.toString()}: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    const tests = await TestArtifactModel.find({ incidentId: inc._id }).limit(2);
    for (const t of tests) {
      try {
        const executed = await executeTestArtifact({
          testId: t._id.toString(),
          userId: params.userId,
          targetMode: "both",
          originalPath: repo.localPath,
          patchedPath: params.patchedAppPath ?? (repo.localPath ? `${repo.localPath}/patched` : undefined),
        });
        artifactIds.push(executed._id.toString());
        if (executed.validationStatus === "validated") {
          regressionTestsPassed = true;
        }
      } catch (err) {
        remainingUncertainty.push(
          `Test execution skipped for ${t.fileName}: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
  }

  if (relatedIncidents.length === 0) {
    remainingUncertainty.push("No active incidents matched the changed files in this PR.");
  }
  remainingUncertainty.push(
    "Verification covers only the targeted incident scenarios and generated regression tests; full production equivalence is not implied."
  );

  const summary = {
    originalFailureReproduced,
    patchedScenarioPassed,
    regressionTestsPassed,
    relevantPathsTested: Array.from(new Set(relevantPathsTested)),
    remainingUncertainty,
    artifactIds,
  };

  const markdownComment = [
    `## CausalLoop AI Fix Verification Report (PR #${pr.prNumber})`,
    "",
    `| Check | Outcome |`,
    `| --- | --- |`,
    `| Original failure reproduced | ${originalFailureReproduced ? "YES" : "NO"} |`,
    `| Patched scenario passed | ${patchedScenarioPassed ? "YES" : "NO"} |`,
    `| Regression tests validated | ${regressionTestsPassed ? "YES" : "NO"} |`,
    `| Tested routes | ${summary.relevantPathsTested.join(", ") || "None"} |`,
    "",
    "### Remaining Uncertainty",
    ...remainingUncertainty.map((u) => `- ${u}`),
  ].join("\n");

  // Post to GitHub PR if user has an authenticated GitHub OAuth token
  let postedToGithub = false;
  if (params.userId && repo.provider === "github") {
    const user = await UserModel.findById(params.userId).select("+githubAccessTokenEncrypted").lean();
    if (user?.githubAccessTokenEncrypted) {
      const ghRes = await fetch(
        `https://api.github.com/repos/${repo.fullName}/issues/${pr.prNumber}/comments`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${user.githubAccessTokenEncrypted}`,
            Accept: "application/vnd.github+json",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ body: markdownComment }),
        }
      );
      postedToGithub = ghRes.ok;
    }
  }

  const report = await VerificationReportModel.create({
    organizationId: pr.organizationId,
    projectId: pr.projectId,
    pullRequestId: pr._id,
    relatedIncidentIds: relatedIncidents.map((i) => i._id),
    summary,
    markdownComment,
    postedToGithub,
  });

  pr.verificationStatus =
    patchedScenarioPassed || regressionTestsPassed
      ? "passed"
      : relatedIncidents.length === 0
        ? "inconclusive"
        : "failed";
  await pr.save();

  await recordUsage({
    organizationId: pr.organizationId.toString(),
    projectId: pr.projectId.toString(),
    metric: "pr_verifications",
  });

  if (params.userId) {
    await recordAuditLog({
      organizationId: pr.organizationId.toString(),
      actorUserId: params.userId,
      action: "pr.verify",
      resourceType: "pull_request",
      resourceId: pr._id.toString(),
      metadata: { verificationStatus: pr.verificationStatus, postedToGithub },
    });
  }

  emitProjectEvent(pr.projectId.toString(), "pr:verified", {
    pullRequestId: pr._id.toString(),
    verificationStatus: pr.verificationStatus,
  });

  return report.toObject();
}
