import type { NextFunction, Request, Response } from "express";
import type { OrganizationRole } from "@causalloop/shared";
import {
  IncidentModel,
  OrganizationMemberModel,
  ProjectModel,
  PullRequestModel,
  RepositoryModel,
  TestArtifactModel,
} from "../models/index.js";
import { verifyAccessToken } from "../utils/crypto.js";
import { AppError } from "../utils/errors.js";

export interface AuthenticatedRequest extends Request {
  user?: {
    id: string;
    email: string;
  };
}

const ROLE_RANK: Record<OrganizationRole, number> = {
  viewer: 1,
  developer: 2,
  admin: 3,
  owner: 4,
};

export function authenticate(req: AuthenticatedRequest, _res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    next(new AppError(401, "UNAUTHORIZED", "Authentication token is required"));
    return;
  }
  const token = authHeader.slice("Bearer ".length).trim();
  try {
    const payload = verifyAccessToken(token);
    req.user = { id: payload.sub, email: payload.email };
    next();
  } catch {
    next(new AppError(401, "INVALID_TOKEN", "Invalid or expired access token"));
  }
}

export async function assertOrgAccess(
  userId: string,
  organizationId: string,
  minRole: OrganizationRole = "viewer"
): Promise<{ organizationId: string; role: OrganizationRole }> {
  const membership = await OrganizationMemberModel.findOne({
    organizationId,
    userId,
  }).lean();

  if (!membership) {
    throw new AppError(403, "FORBIDDEN", "You do not have access to this organization");
  }

  if (ROLE_RANK[membership.role] < ROLE_RANK[minRole]) {
    throw new AppError(
      403,
      "INSUFFICIENT_ROLE",
      `This action requires at least the "${minRole}" role`
    );
  }

  return { organizationId, role: membership.role };
}

export async function assertProjectAccess(
  userId: string,
  projectId: string,
  minRole: OrganizationRole = "viewer"
) {
  const project = await ProjectModel.findById(projectId);
  if (!project) {
    throw new AppError(404, "PROJECT_NOT_FOUND", "Project not found");
  }
  const access = await assertOrgAccess(userId, project.organizationId.toString(), minRole);
  return { project, ...access };
}

export async function assertIncidentAccess(
  userId: string,
  incidentId: string,
  minRole: OrganizationRole = "viewer"
) {
  const incident = await IncidentModel.findById(incidentId);
  if (!incident) {
    throw new AppError(404, "INCIDENT_NOT_FOUND", "Incident not found");
  }
  const access = await assertOrgAccess(userId, incident.organizationId.toString(), minRole);
  return { incident, ...access };
}

export async function assertRepositoryAccess(
  userId: string,
  repositoryId: string,
  minRole: OrganizationRole = "viewer"
) {
  const repo = await RepositoryModel.findById(repositoryId);
  if (!repo) {
    throw new AppError(404, "REPOSITORY_NOT_FOUND", "Repository not found");
  }
  const access = await assertOrgAccess(userId, repo.organizationId.toString(), minRole);
  return { repo, ...access };
}

export async function assertTestArtifactAccess(
  userId: string,
  testId: string,
  minRole: OrganizationRole = "viewer"
) {
  const test = await TestArtifactModel.findById(testId);
  if (!test) {
    throw new AppError(404, "TEST_NOT_FOUND", "Test artifact not found");
  }
  const access = await assertOrgAccess(userId, test.organizationId.toString(), minRole);
  return { test, ...access };
}

export async function assertPullRequestAccess(
  userId: string,
  prId: string,
  minRole: OrganizationRole = "viewer"
) {
  const pr = await PullRequestModel.findById(prId);
  if (!pr) {
    throw new AppError(404, "PR_NOT_FOUND", "Pull request not found");
  }
  const access = await assertOrgAccess(userId, pr.organizationId.toString(), minRole);
  return { pr, ...access };
}
