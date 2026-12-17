import mongoose, { Schema, type Document, type Types } from "mongoose";
import type {
  FailureReconstructionResult,
  IncidentSeverity,
  IncidentStatus,
  TelemetryEventType,
} from "@causalloop/shared";

export interface ITelemetryEvent extends Document {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  projectId: Types.ObjectId;
  eventId: string;
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  service: string;
  version?: string;
  environment: string;
  type: TelemetryEventType;
  timestamp: Date;
  durationMs?: number;
  statusCode?: number;
  method?: string;
  route?: string;
  errorName?: string;
  errorMessage?: string;
  stackTrace?: string;
  dbSystem?: string;
  dbOperation?: string;
  dbCollection?: string;
  metadata?: Record<string, unknown>;
  artifactStorageKey?: string;
  expiresAt: Date;
}

const telemetryEventSchema = new Schema<ITelemetryEvent>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true, index: true },
    projectId: { type: Schema.Types.ObjectId, ref: "Project", required: true, index: true },
    eventId: { type: String, required: true },
    traceId: { type: String, required: true, index: true },
    spanId: { type: String, required: true },
    parentSpanId: { type: String },
    service: { type: String, required: true, index: true },
    version: { type: String },
    environment: { type: String, default: "production" },
    type: {
      type: String,
      enum: [
        "http_request",
        "http_response",
        "error",
        "unhandled_rejection",
        "db_operation",
        "external_call",
        "custom",
      ],
      required: true,
    },
    timestamp: { type: Date, required: true, index: true },
    durationMs: { type: Number },
    statusCode: { type: Number },
    method: { type: String },
    route: { type: String },
    errorName: { type: String },
    errorMessage: { type: String },
    stackTrace: { type: String },
    dbSystem: { type: String },
    dbOperation: { type: String },
    dbCollection: { type: String },
    metadata: { type: Schema.Types.Mixed },
    artifactStorageKey: { type: String },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true }
);

telemetryEventSchema.index({ projectId: 1, eventId: 1 }, { unique: true });
telemetryEventSchema.index({ projectId: 1, traceId: 1, timestamp: 1 });
telemetryEventSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export interface ITrace extends Document {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  projectId: Types.ObjectId;
  traceId: string;
  services: string[];
  rootRoute?: string;
  hasError: boolean;
  eventCount: number;
  startedAt: Date;
  endedAt: Date;
  durationMs: number;
}

const traceSchema = new Schema<ITrace>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true, index: true },
    projectId: { type: Schema.Types.ObjectId, ref: "Project", required: true, index: true },
    traceId: { type: String, required: true },
    services: [{ type: String }],
    rootRoute: { type: String },
    hasError: { type: Boolean, default: false, index: true },
    eventCount: { type: Number, default: 0 },
    startedAt: { type: Date, required: true },
    endedAt: { type: Date, required: true },
    durationMs: { type: Number, default: 0 },
  },
  { timestamps: true }
);

traceSchema.index({ projectId: 1, traceId: 1 }, { unique: true });

export interface IIncident extends Document {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  projectId: Types.ObjectId;
  title: string;
  summary: string;
  severity: IncidentSeverity;
  status: IncidentStatus;
  traceIds: string[];
  services: string[];
  route?: string;
  errorSignature?: string;
  stackTrace?: string;
  reconstruction?: FailureReconstructionResult;
  reconstructedAt?: Date;
  resolvedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const incidentSchema = new Schema<IIncident>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true, index: true },
    projectId: { type: Schema.Types.ObjectId, ref: "Project", required: true, index: true },
    title: { type: String, required: true, trim: true },
    summary: { type: String, default: "" },
    severity: { type: String, enum: ["critical", "high", "medium", "low"], default: "high", index: true },
    status: {
      type: String,
      enum: ["open", "investigating", "reproduced", "resolved", "closed"],
      default: "open",
      index: true,
    },
    traceIds: [{ type: String, index: true }],
    services: [{ type: String }],
    route: { type: String },
    errorSignature: { type: String, index: true },
    stackTrace: { type: String },
    reconstruction: { type: Schema.Types.Mixed },
    reconstructedAt: { type: Date },
    resolvedAt: { type: Date },
  },
  { timestamps: true }
);

incidentSchema.index({ projectId: 1, status: 1, createdAt: -1 });

export const TelemetryEventModel = mongoose.model<ITelemetryEvent>(
  "TelemetryEvent",
  telemetryEventSchema
);
export const TraceModel = mongoose.model<ITrace>("Trace", traceSchema);
export const IncidentModel = mongoose.model<IIncident>("Incident", incidentSchema);
