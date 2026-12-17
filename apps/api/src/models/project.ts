import mongoose, { Schema, type Document, type Types } from "mongoose";

export interface IProject extends Document {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  name: string;
  slug: string;
  description?: string;
  environment: string;
  ingestKey: string;
  retentionDays: number;
  createdBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const projectSchema = new Schema<IProject>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true, index: true },
    name: { type: String, required: true, trim: true },
    slug: { type: String, required: true, trim: true, lowercase: true },
    description: { type: String, trim: true },
    environment: { type: String, default: "production" },
    ingestKey: { type: String, required: true, unique: true, index: true },
    retentionDays: { type: Number, default: 30, min: 1, max: 365 },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true }
);

projectSchema.index({ organizationId: 1, slug: 1 }, { unique: true });

export interface IRepository extends Document {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  projectId: Types.ObjectId;
  fullName: string;
  provider: "github" | "local";
  defaultBranch: string;
  localPath?: string;
  htmlUrl?: string;
  webhookRegistered: boolean;
  lastAnalyzedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const repositorySchema = new Schema<IRepository>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true, index: true },
    projectId: { type: Schema.Types.ObjectId, ref: "Project", required: true, index: true },
    fullName: { type: String, required: true, trim: true },
    provider: { type: String, enum: ["github", "local"], default: "github" },
    defaultBranch: { type: String, default: "main" },
    localPath: { type: String },
    htmlUrl: { type: String },
    webhookRegistered: { type: Boolean, default: false },
    lastAnalyzedAt: { type: Date },
  },
  { timestamps: true }
);

repositorySchema.index({ projectId: 1, fullName: 1 }, { unique: true });

export interface IService extends Document {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  projectId: Types.ObjectId;
  name: string;
  environment: string;
  version?: string;
  lastSeenAt: Date;
  errorCount: number;
  requestCount: number;
  dependencies: string[];
}

const serviceSchema = new Schema<IService>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true, index: true },
    projectId: { type: Schema.Types.ObjectId, ref: "Project", required: true, index: true },
    name: { type: String, required: true, trim: true },
    environment: { type: String, default: "production" },
    version: { type: String },
    lastSeenAt: { type: Date, default: Date.now },
    errorCount: { type: Number, default: 0 },
    requestCount: { type: Number, default: 0 },
    dependencies: [{ type: String }],
  },
  { timestamps: true }
);

serviceSchema.index({ projectId: 1, name: 1, environment: 1 }, { unique: true });

export interface IRepositoryAnalysis extends Document {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  projectId: Types.ObjectId;
  repositoryId: Types.ObjectId;
  commitSha: string;
  fileCount: number;
  files: unknown[];
  dependencies: unknown[];
  routes: unknown[];
  callGraph: unknown[];
  summary: {
    totalFunctions: number;
    totalClasses: number;
    totalRoutes: number;
    externalPackages: string[];
  };
  createdAt: Date;
}

const repositoryAnalysisSchema = new Schema<IRepositoryAnalysis>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true, index: true },
    projectId: { type: Schema.Types.ObjectId, ref: "Project", required: true, index: true },
    repositoryId: { type: Schema.Types.ObjectId, ref: "Repository", required: true, index: true },
    commitSha: { type: String, default: "HEAD" },
    fileCount: { type: Number, required: true },
    files: { type: [Schema.Types.Mixed], default: [] },
    dependencies: { type: [Schema.Types.Mixed], default: [] },
    routes: { type: [Schema.Types.Mixed], default: [] },
    callGraph: { type: [Schema.Types.Mixed], default: [] },
    summary: {
      totalFunctions: { type: Number, default: 0 },
      totalClasses: { type: Number, default: 0 },
      totalRoutes: { type: Number, default: 0 },
      externalPackages: [{ type: String }],
    },
  },
  { timestamps: true }
);

repositoryAnalysisSchema.index({ repositoryId: 1, createdAt: -1 });

export const ProjectModel = mongoose.model<IProject>("Project", projectSchema);
export const RepositoryModel = mongoose.model<IRepository>("Repository", repositorySchema);
export const ServiceModel = mongoose.model<IService>("Service", serviceSchema);
export const RepositoryAnalysisModel = mongoose.model<IRepositoryAnalysis>(
  "RepositoryAnalysis",
  repositoryAnalysisSchema
);
