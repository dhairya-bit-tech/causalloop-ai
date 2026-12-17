import mongoose, { Schema, type Document, type Types } from "mongoose";

export interface IAuditLog extends Document {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  actorUserId?: Types.ObjectId;
  action: string;
  resourceType: string;
  resourceId?: string;
  metadata?: Record<string, unknown>;
  ipAddress?: string;
  expiresAt: Date;
  createdAt: Date;
}

const auditLogSchema = new Schema<IAuditLog>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true, index: true },
    actorUserId: { type: Schema.Types.ObjectId, ref: "User", index: true },
    action: { type: String, required: true, index: true },
    resourceType: { type: String, required: true },
    resourceId: { type: String },
    metadata: { type: Schema.Types.Mixed },
    ipAddress: { type: String },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true }
);

auditLogSchema.index({ organizationId: 1, createdAt: -1 });
auditLogSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export interface IUsageRecord extends Document {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  projectId?: Types.ObjectId;
  metric:
    | "telemetry_events"
    | "incidents_created"
    | "ai_investigations"
    | "replay_runs"
    | "tests_generated"
    | "pr_verifications";
  quantity: number;
  periodDate: string; // YYYY-MM-DD
  createdAt: Date;
}

const usageRecordSchema = new Schema<IUsageRecord>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true, index: true },
    projectId: { type: Schema.Types.ObjectId, ref: "Project", index: true },
    metric: {
      type: String,
      enum: [
        "telemetry_events",
        "incidents_created",
        "ai_investigations",
        "replay_runs",
        "tests_generated",
        "pr_verifications",
      ],
      required: true,
    },
    quantity: { type: Number, required: true, min: 1 },
    periodDate: { type: String, required: true },
  },
  { timestamps: true }
);

usageRecordSchema.index({ organizationId: 1, periodDate: 1, metric: 1 });

export const AuditLogModel = mongoose.model<IAuditLog>("AuditLog", auditLogSchema);
export const UsageRecordModel = mongoose.model<IUsageRecord>("UsageRecord", usageRecordSchema);
