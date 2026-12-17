import crypto from "node:crypto";
import {
  OrganizationMemberModel,
  OrganizationModel,
  PasswordResetTokenModel,
  RefreshSessionModel,
  UserModel,
} from "../models/index.js";
import {
  hashPassword,
  sha256Hex,
  signAccessToken,
  signRefreshToken,
  verifyPassword,
  verifyRefreshToken,
} from "../utils/crypto.js";
import { AppError } from "../utils/errors.js";
import { recordAuditLog } from "./audit.service.js";

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `${base || "org"}-${crypto.randomBytes(3).toString("hex")}`;
}

export async function registerUser(input: {
  name: string;
  email: string;
  password: string;
  organizationName?: string;
}) {
  const existing = await UserModel.findOne({ email: input.email });
  if (existing) {
    throw new AppError(409, "EMAIL_IN_USE", "An account with this email already exists");
  }

  const passwordHash = await hashPassword(input.password);
  const user = await UserModel.create({
    name: input.name,
    email: input.email,
    passwordHash,
  });

  const orgName = input.organizationName ?? `${input.name}'s Workspace`;
  const org = await OrganizationModel.create({
    name: orgName,
    slug: slugify(orgName),
    ownerId: user._id,
  });

  await OrganizationMemberModel.create({
    organizationId: org._id,
    userId: user._id,
    role: "owner",
  });

  const tokens = await issueSessionTokens(user._id.toString(), user.email);

  await recordAuditLog({
    organizationId: org._id.toString(),
    actorUserId: user._id.toString(),
    action: "auth.register",
    resourceType: "user",
    resourceId: user._id.toString(),
  });

  return {
    user: { id: user._id.toString(), name: user.name, email: user.email },
    organization: { id: org._id.toString(), name: org.name, slug: org.slug, role: "owner" },
    ...tokens,
  };
}

export async function issueSessionTokens(
  userId: string,
  email: string,
  existingFamilyId?: string
) {
  const familyId = existingFamilyId ?? crypto.randomUUID();
  const jti = crypto.randomUUID();
  const accessToken = signAccessToken(userId, email);
  const refreshToken = signRefreshToken(userId, familyId, jti);

  await RefreshSessionModel.create({
    userId,
    tokenHash: sha256Hex(refreshToken),
    familyId,
    revoked: false,
    expiresAt: new Date(Date.now() + 7 * 86_400_000),
  });

  return { accessToken, refreshToken };
}

export async function loginUser(input: { email: string; password: string }) {
  const user = await UserModel.findOne({ email: input.email }).select("+passwordHash");
  if (!user) {
    throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password");
  }

  const valid = await verifyPassword(input.password, user.passwordHash);
  if (!valid) {
    throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password");
  }

  const tokens = await issueSessionTokens(user._id.toString(), user.email);
  const memberships = await OrganizationMemberModel.find({ userId: user._id })
    .populate("organizationId")
    .lean();

  return {
    user: { id: user._id.toString(), name: user.name, email: user.email },
    organizations: memberships.map((m) => {
      const org = m.organizationId as unknown as { _id: string; name: string; slug: string };
      return {
        id: org._id.toString(),
        name: org.name,
        slug: org.slug,
        role: m.role,
      };
    }),
    ...tokens,
  };
}

export async function rotateRefreshToken(rawRefreshToken: string) {
  let payload;
  try {
    payload = verifyRefreshToken(rawRefreshToken);
  } catch {
    throw new AppError(401, "INVALID_REFRESH_TOKEN", "Refresh token is invalid or expired");
  }

  const tokenHash = sha256Hex(rawRefreshToken);
  const session = await RefreshSessionModel.findOne({ tokenHash });

  if (!session) {
    throw new AppError(401, "SESSION_NOT_FOUND", "Refresh session not found");
  }

  // Refresh-token reuse detection: revoke the entire token family
  if (session.revoked) {
    await RefreshSessionModel.updateMany({ familyId: session.familyId }, { revoked: true });
    throw new AppError(401, "TOKEN_REUSE_DETECTED", "Session revoked due to token reuse");
  }

  session.revoked = true;
  await session.save();

  const user = await UserModel.findById(payload.sub);
  if (!user) {
    throw new AppError(401, "USER_NOT_FOUND", "User account no longer exists");
  }

  return issueSessionTokens(user._id.toString(), user.email, session.familyId);
}

export async function logoutSession(rawRefreshToken?: string, userId?: string) {
  if (rawRefreshToken) {
    await RefreshSessionModel.updateOne(
      { tokenHash: sha256Hex(rawRefreshToken) },
      { revoked: true }
    );
  } else if (userId) {
    await RefreshSessionModel.updateMany({ userId }, { revoked: true });
  }
}

export async function requestPasswordReset(email: string) {
  const user = await UserModel.findOne({ email });
  if (!user) {
    // Do not leak user existence
    return { requested: true };
  }
  const rawToken = crypto.randomBytes(24).toString("hex");
  await PasswordResetTokenModel.create({
    userId: user._id,
    tokenHash: sha256Hex(rawToken),
    expiresAt: new Date(Date.now() + 3600_000),
  });
  return {
    requested: true,
    // Returned in development/test only for local verification without an SMTP server
    devResetToken: process.env.NODE_ENV === "production" ? undefined : rawToken,
  };
}

export async function completePasswordReset(token: string, newPassword: string) {
  const record = await PasswordResetTokenModel.findOne({
    tokenHash: sha256Hex(token),
    used: false,
    expiresAt: { $gt: new Date() },
  });
  if (!record) {
    throw new AppError(400, "INVALID_RESET_TOKEN", "Password reset token is invalid or expired");
  }
  record.used = true;
  await record.save();

  const passwordHash = await hashPassword(newPassword);
  await UserModel.updateOne({ _id: record.userId }, { passwordHash });
  await RefreshSessionModel.updateMany({ userId: record.userId }, { revoked: true });

  return { reset: true };
}
