import crypto from "node:crypto";
import {
  OrganizationMemberModel,
  ProjectModel,
  ServiceModel,
} from "../models/index.js";
import { AppError } from "../utils/errors.js";
import { recordAuditLog } from "./audit.service.js";

function makeSlug(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `${base || "project"}-${crypto.randomBytes(2).toString("hex")}`;
}

export async function createProject(params: {
  userId: string;
  organizationId: string;
  name: string;
  description?: string;
  environment?: string;
  retentionDays?: number;
}) {
  const ingestKey = `cl_live_${crypto.randomBytes(20).toString("hex")}`;
  const project = await ProjectModel.create({
    organizationId: params.organizationId,
    name: params.name,
    slug: makeSlug(params.name),
    description: params.description,
    environment: params.environment ?? "production",
    ingestKey,
    retentionDays: params.retentionDays ?? 30,
    createdBy: params.userId,
  });

  await recordAuditLog({
    organizationId: params.organizationId,
    actorUserId: params.userId,
    action: "project.create",
    resourceType: "project",
    resourceId: project._id.toString(),
  });

  return project.toObject();
}

export async function listProjectsForUser(params: {
  userId: string;
  organizationId?: string;
  page?: number;
  limit?: number;
}) {
  const page = params.page ?? 1;
  const limit = params.limit ?? 20;
  const skip = (page - 1) * limit;

  const memberships = await OrganizationMemberModel.find({ userId: params.userId }).lean();
  const orgIds = memberships.map((m) => m.organizationId.toString());

  if (params.organizationId && !orgIds.includes(params.organizationId)) {
    throw new AppError(403, "FORBIDDEN", "Access denied to requested organization");
  }

  const filter = params.organizationId
    ? { organizationId: params.organizationId }
    : { organizationId: { $in: orgIds } };

  const [items, total] = await Promise.all([
    ProjectModel.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    ProjectModel.countDocuments(filter),
  ]);

  return { items, total, page, limit };
}

export async function updateProject(params: {
  projectId: string;
  organizationId: string;
  userId: string;
  name?: string;
  description?: string;
  retentionDays?: number;
}) {
  const updated = await ProjectModel.findOneAndUpdate(
    { _id: params.projectId, organizationId: params.organizationId },
    {
      ...(params.name !== undefined ? { name: params.name } : {}),
      ...(params.description !== undefined ? { description: params.description } : {}),
      ...(params.retentionDays !== undefined ? { retentionDays: params.retentionDays } : {}),
    },
    { new: true }
  ).lean();

  if (!updated) {
    throw new AppError(404, "PROJECT_NOT_FOUND", "Project not found");
  }

  await recordAuditLog({
    organizationId: params.organizationId,
    actorUserId: params.userId,
    action: "project.update",
    resourceType: "project",
    resourceId: params.projectId,
  });

  return updated;
}

export async function deleteProject(params: {
  projectId: string;
  organizationId: string;
  userId: string;
}) {
  const deleted = await ProjectModel.findOneAndDelete({
    _id: params.projectId,
    organizationId: params.organizationId,
  });
  if (!deleted) {
    throw new AppError(404, "PROJECT_NOT_FOUND", "Project not found");
  }

  await recordAuditLog({
    organizationId: params.organizationId,
    actorUserId: params.userId,
    action: "project.delete",
    resourceType: "project",
    resourceId: params.projectId,
  });

  return { deleted: true };
}

export async function listProjectServices(projectId: string, organizationId: string) {
  return ServiceModel.find({ projectId, organizationId }).sort({ lastSeenAt: -1 }).lean();
}
