import mongoose, { Schema, type Document, type Types } from "mongoose";
import type {
  FailureInjectionConfig,
  HypothesisStatus,
  ReplayExecutionResult,
  TestFramework,
  VerificationReportSummary,
} from "@causalloop/shared";

export interface IHypothesis extends Document {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  projectId: Types.ObjectId;
  incidentId: Types.ObjectId;
  description: string;
  supportingEvidence: string[];
  contradictoryEvidence: string[];
  relevantFiles: Array<{ file: string; lineStart?: number; lineEnd?: number }>;
  confidenceScore: number;
  proposedExperiment: string;
  status: HypothesisStatus;
  source: "ai" | "human";
  promptVersion?: string;
  aiModel?: string;
  grounded: boolean;
  validationWarnings: string[];
  createdAt: Date;
  updatedAt: Date;
}

const hypothesisSchema = new Schema<IHypothesis>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true, index: true },
    projectId: { type: Schema.Types.ObjectId, ref: "Project", required: true, index: true },
    incidentId: { type: Schema.Types.ObjectId, ref: "Incident", required: true, index: true },
    description: { type: String, required: true },
    supportingEvidence: [{ type: String }],
    contradictoryEvidence: [{ type: String }],
    relevantFiles: [
      {
        file: { type: String, required: true },
        lineStart: { type: Number },
        lineEnd: { type: Number },
      },
    ],
    confidenceScore: { type: Number, min: 0, max: 1, default: 0.5 },
    proposedExperiment: { type: String, default: "" },
    status: {
      type: String,
      enum: ["proposed", "investigating", "supported", "reproduced", "refuted", "inconclusive"],
      default: "proposed",
    },
    source: { type: String, enum: ["ai", "human"], default: "ai" },
    promptVersion: { type: String },
    aiModel: { type: String },
    grounded: { type: Boolean, default: true },
    validationWarnings: [{ type: String }],
  },
  { timestamps: true }
);

hypothesisSchema.index({ incidentId: 1, confidenceScore: -1 });

export interface IReplayScenario extends Document {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  projectId: Types.ObjectId;
  incidentId: Types.ObjectId;
  repositoryId?: Types.ObjectId;
  commitSha: string;
  requests: Array<{
    method: string;
    path: string;
    headers?: Record<string, string>;
    body?: unknown;
    expectedStatus?: number;
  }>;
  failureInjections: FailureInjectionConfig[];
  envOverrides?: Record<string, string>;
  seed?: number;
  fixedTimestampIso?: string;
  timeoutMs: number;
  createdAt: Date;
}

const replayScenarioSchema = new Schema<IReplayScenario>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true, index: true },
    projectId: { type: Schema.Types.ObjectId, ref: "Project", required: true, index: true },
    incidentId: { type: Schema.Types.ObjectId, ref: "Incident", required: true, index: true },
    repositoryId: { type: Schema.Types.ObjectId, ref: "Repository" },
    commitSha: { type: String, default: "HEAD" },
    requests: { type: Schema.Types.Mixed, default: [] },
    failureInjections: { type: Schema.Types.Mixed, default: [] },
    envOverrides: { type: Schema.Types.Mixed },
    seed: { type: Number },
    fixedTimestampIso: { type: String },
    timeoutMs: { type: Number, default: 15000 },
  },
  { timestamps: true }
);

export interface IReplayRun extends Document {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  projectId: Types.ObjectId;
  incidentId: Types.ObjectId;
  scenarioId: Types.ObjectId;
  targetMode: "original" | "patched" | "compare";
  status: "queued" | "running" | "completed" | "failed";
  originalResult?: ReplayExecutionResult;
  patchedResult?: ReplayExecutionResult;
  comparisonSummary?: {
    originalReproduced: boolean;
    patchedResolved: boolean;
    verdict: "verified_fix" | "still_failing" | "not_reproduced" | "inconclusive";
  };
  artifactKey?: string;
  startedAt?: Date;
  completedAt?: Date;
  createdAt: Date;
}

const replayRunSchema = new Schema<IReplayRun>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true, index: true },
    projectId: { type: Schema.Types.ObjectId, ref: "Project", required: true, index: true },
    incidentId: { type: Schema.Types.ObjectId, ref: "Incident", required: true, index: true },
    scenarioId: { type: Schema.Types.ObjectId, ref: "ReplayScenario", required: true },
    targetMode: { type: String, enum: ["original", "patched", "compare"], default: "original" },
    status: { type: String, enum: ["queued", "running", "completed", "failed"], default: "queued" },
    originalResult: { type: Schema.Types.Mixed },
    patchedResult: { type: Schema.Types.Mixed },
    comparisonSummary: { type: Schema.Types.Mixed },
    artifactKey: { type: String },
    startedAt: { type: Date },
    completedAt: { type: Date },
  },
  { timestamps: true }
);

replayRunSchema.index({ incidentId: 1, createdAt: -1 });

export interface ITestArtifact extends Document {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  projectId: Types.ObjectId;
  incidentId: Types.ObjectId;
  hypothesisId?: Types.ObjectId;
  framework: TestFramework;
  fileName: string;
  code: string;
  syntaxValid: boolean;
  syntaxDiagnostics: string[];
  generationSource: "ai" | "scenario_synthesizer";
  validationStatus: "candidate" | "syntax_invalid" | "validated" | "failed_validation";
  executionHistory: Array<{
    executedAt: Date;
    originalPassed: boolean;
    patchedPassed: boolean;
    originalOutput: string;
    patchedOutput: string;
    durationMs: number;
  }>;
  createdAt: Date;
  updatedAt: Date;
}

const testArtifactSchema = new Schema<ITestArtifact>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true, index: true },
    projectId: { type: Schema.Types.ObjectId, ref: "Project", required: true, index: true },
    incidentId: { type: Schema.Types.ObjectId, ref: "Incident", required: true, index: true },
    hypothesisId: { type: Schema.Types.ObjectId, ref: "Hypothesis" },
    framework: { type: String, enum: ["vitest", "jest", "supertest"], default: "vitest" },
    fileName: { type: String, required: true },
    code: { type: String, required: true },
    syntaxValid: { type: Boolean, required: true },
    syntaxDiagnostics: [{ type: String }],
    generationSource: { type: String, enum: ["ai", "scenario_synthesizer"], default: "scenario_synthesizer" },
    validationStatus: {
      type: String,
      enum: ["candidate", "syntax_invalid", "validated", "failed_validation"],
      default: "candidate",
    },
    executionHistory: { type: Schema.Types.Mixed, default: [] },
  },
  { timestamps: true }
);

testArtifactSchema.index({ projectId: 1, incidentId: 1, createdAt: -1 });

export interface IPullRequest extends Document {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  projectId: Types.ObjectId;
  repositoryId: Types.ObjectId;
  prNumber: number;
  title: string;
  author: string;
  headSha: string;
  baseSha: string;
  branch: string;
  changedFiles: string[];
  state: "open" | "closed" | "merged";
  verificationStatus: "pending" | "passed" | "failed" | "inconclusive";
  htmlUrl?: string;
  createdAt: Date;
  updatedAt: Date;
}

const pullRequestSchema = new Schema<IPullRequest>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true, index: true },
    projectId: { type: Schema.Types.ObjectId, ref: "Project", required: true, index: true },
    repositoryId: { type: Schema.Types.ObjectId, ref: "Repository", required: true, index: true },
    prNumber: { type: Number, required: true },
    title: { type: String, required: true },
    author: { type: String, default: "unknown" },
    headSha: { type: String, required: true },
    baseSha: { type: String, default: "main" },
    branch: { type: String, default: "fix" },
    changedFiles: [{ type: String }],
    state: { type: String, enum: ["open", "closed", "merged"], default: "open" },
    verificationStatus: {
      type: String,
      enum: ["pending", "passed", "failed", "inconclusive"],
      default: "pending",
    },
    htmlUrl: { type: String },
  },
  { timestamps: true }
);

pullRequestSchema.index({ repositoryId: 1, prNumber: 1 }, { unique: true });

export interface IVerificationReport extends Document {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  projectId: Types.ObjectId;
  pullRequestId: Types.ObjectId;
  relatedIncidentIds: Types.ObjectId[];
  summary: VerificationReportSummary;
  markdownComment: string;
  postedToGithub: boolean;
  createdAt: Date;
}

const verificationReportSchema = new Schema<IVerificationReport>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true, index: true },
    projectId: { type: Schema.Types.ObjectId, ref: "Project", required: true, index: true },
    pullRequestId: { type: Schema.Types.ObjectId, ref: "PullRequest", required: true, index: true },
    relatedIncidentIds: [{ type: Schema.Types.ObjectId, ref: "Incident" }],
    summary: { type: Schema.Types.Mixed, required: true },
    markdownComment: { type: String, required: true },
    postedToGithub: { type: Boolean, default: false },
  },
  { timestamps: true }
);

export const HypothesisModel = mongoose.model<IHypothesis>("Hypothesis", hypothesisSchema);
export const ReplayScenarioModel = mongoose.model<IReplayScenario>(
  "ReplayScenario",
  replayScenarioSchema
);
export const ReplayRunModel = mongoose.model<IReplayRun>("ReplayRun", replayRunSchema);
export const TestArtifactModel = mongoose.model<ITestArtifact>("TestArtifact", testArtifactSchema);
export const PullRequestModel = mongoose.model<IPullRequest>("PullRequest", pullRequestSchema);
export const VerificationReportModel = mongoose.model<IVerificationReport>(
  "VerificationReport",
  verificationReportSchema
);
