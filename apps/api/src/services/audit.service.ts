import { getEnv } from "@causalloop/shared";
import { AuditLogModel, UsageRecordModel, type IUsageRecord } from "../models/index.js";

export async function recordAuditLog(params: {
  organizationId: string;
  actorUserId?: string;
  action: string;
  resourceType: string;
  resourceId?: string;
  metadata?: Record<string, unknown>;
  ipAddress?: string;
}): Promise<void> {
  const retentionDays = getEnv().AUDIT_LOG_RETENTION_DAYS;
  const expiresAt = new Date(Date.now() + retentionDays * 86_400_000);
  await AuditLogModel.create({
    ...params,
    expiresAt,
  });
}

export async function recordUsage(params: {
  organizationId: string;
  projectId?: string;
  metric: IUsageRecord["metric"];
  quantity?: number;
}): Promise<void> {
  const periodDate = new Date().toISOString().slice(0, 10);
  await UsageRecordModel.create({
    organizationId: params.organizationId,
    projectId: params.projectId,
    metric: params.metric,
    quantity: params.quantity ?? 1,
    periodDate,
  });
}
