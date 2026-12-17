import crypto from "node:crypto";
import type { OrganizationRole } from "@causalloop/shared";
import {
  AuditLogModel,
  OrganizationMemberModel,
  OrganizationModel,
  UsageRecordModel,
  UserModel,
} from "../models/index.js";
import { AppError } from "../utils/errors.js";
import { recordAuditLog } from "./audit.service.js";

export async function listUserOrganizations(userId: string) {
  const memberships = await OrganizationMemberModel.find({ userId })
    .populate("organizationId")
    .lean();

  return memberships
    .filter((m) => Boolean(m.organizationId))
    .map((m) => {
      const org = m.organizationId as unknown as {
        _id: { toString(): string };
        name: string;
        slug: string;
        ownerId: { toString(): string };
        createdAt: Date;
      };
      return {
        id: org._id.toString(),
        name: org.name,
        slug: org.slug,
        ownerId: org.ownerId.toString(),
        role: m.role,
        createdAt: org.createdAt,
      };
    });
}

export async function createOrganization(userId: string, name: string, requestedSlug?: string) {
  const slug =
    requestedSlug ??
    `${name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40)}-${crypto.randomBytes(3).toString("hex")}`;

  const existing = await OrganizationModel.findOne({ slug });
  if (existing) {
    throw new AppError(409, "SLUG_TAKEN", "Organization slug is already in use");
  }

  const org = await OrganizationModel.create({
    name,
    slug,
    ownerId: userId,
  });

  await OrganizationMemberModel.create({
    organizationId: org._id,
    userId,
    role: "owner",
  });

  await recordAuditLog({
    organizationId: org._id.toString(),
    actorUserId: userId,
    action: "organization.create",
    resourceType: "organization",
    resourceId: org._id.toString(),
  });

  return {
    id: org._id.toString(),
    name: org.name,
    slug: org.slug,
    role: "owner" as OrganizationRole,
  };
}

export async function getOrganizationDetails(organizationId: string) {
  const org = await OrganizationModel.findById(organizationId).lean();
  if (!org) {
    throw new AppError(404, "ORG_NOT_FOUND", "Organization not found");
  }

  const members = await OrganizationMemberModel.find({ organizationId })
    .populate("userId", "name email githubUsername")
    .lean();

  return {
    id: org._id.toString(),
    name: org.name,
    slug: org.slug,
    ownerId: org.ownerId.toString(),
    createdAt: org.createdAt,
    members: members.map((m) => {
      const user = m.userId as unknown as {
        _id: { toString(): string };
        name: string;
        email: string;
        githubUsername?: string;
      };
      return {
        id: m._id.toString(),
        userId: user._id.toString(),
        name: user.name,
        email: user.email,
        githubUsername: user.githubUsername,
        role: m.role,
      };
    }),
  };
}

export async function upsertOrganizationMember(params: {
  organizationId: string;
  actorUserId: string;
  targetUserId?: string;
  targetEmail?: string;
  role: OrganizationRole;
}) {
  let targetUser = params.targetUserId
    ? await UserModel.findById(params.targetUserId)
    : params.targetEmail
      ? await UserModel.findOne({ email: params.targetEmail.toLowerCase() })
      : null;

  if (!targetUser) {
    throw new AppError(404, "USER_NOT_FOUND", "Target user was not found");
  }

  const updated = await OrganizationMemberModel.findOneAndUpdate(
    { organizationId: params.organizationId, userId: targetUser._id },
    { role: params.role },
    { upsert: true, new: true }
  );

  await recordAuditLog({
    organizationId: params.organizationId,
    actorUserId: params.actorUserId,
    action: "organization.member.upsert",
    resourceType: "organization_member",
    resourceId: updated._id.toString(),
    metadata: { targetUserId: targetUser._id.toString(), role: params.role },
  });

  return {
    id: updated._id.toString(),
    userId: targetUser._id.toString(),
    name: targetUser.name,
    email: targetUser.email,
    role: updated.role,
  };
}

export async function listAuditLogs(organizationId: string, page = 1, limit = 25) {
  const skip = (page - 1) * limit;
  const [items, total] = await Promise.all([
    AuditLogModel.find({ organizationId })
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    AuditLogModel.countDocuments({ organizationId }),
  ]);
  return { items, total, page, limit };
}

export async function getOrganizationUsage(organizationId: string) {
  const rows = await UsageRecordModel.aggregate([
    { $match: { organizationId: { $eq: new (await import("mongoose")).Types.ObjectId(organizationId) } } },
    {
      $group: {
        _id: { metric: "$metric", periodDate: "$periodDate" },
        total: { $sum: "$quantity" },
      },
    },
    { $sort: { "_id.periodDate": 1 } },
  ]);

  return rows.map((r) => ({
    metric: r._id.metric,
    periodDate: r._id.periodDate,
    total: r.total,
  }));
}
