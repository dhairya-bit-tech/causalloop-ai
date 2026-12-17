export type OrganizationRole = "owner" | "admin" | "developer" | "viewer";

export type IncidentSeverity = "critical" | "high" | "medium" | "low";
export type IncidentStatus = "open" | "investigating" | "reproduced" | "resolved" | "closed";

export type TelemetryEventType =
  | "http_request"
  | "http_response"
  | "error"
  | "unhandled_rejection"
  | "db_operation"
  | "external_call"
  | "custom";

export interface TelemetryEventInput {
  eventId?: string;
  projectId: string;
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  service: string;
  version?: string;
  environment: string;
  type: TelemetryEventType;
  timestamp: string;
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
}

export type ProvenanceType = "observed" | "inferred";

export interface TimelineEntry {
  id: string;
  timestamp: string;
  order: number;
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  service: string;
  type: TelemetryEventType | "missing_span" | "inferred_transition";
  summary: string;
  durationMs?: number;
  statusCode?: number;
  isFailureBoundary: boolean;
  provenance: ProvenanceType;
  confidence: number;
  anomalies: string[];
  rawEventId?: string;
}

export interface CausalNode {
  id: string;
  label: string;
  service: string;
  nodeType: "service" | "operation" | "database" | "failure";
  provenance: ProvenanceType;
  failed: boolean;
  durationMs?: number;
  metadata?: Record<string, unknown>;
}

export interface CausalEdge {
  id: string;
  source: string;
  target: string;
  relationship: "calls" | "triggers" | "depends_on" | "fails_at" | "inferred_link";
  provenance: ProvenanceType;
  latencyMs?: number;
  anomalous: boolean;
}

export interface FailureReconstructionResult {
  traceIds: string[];
  timeline: TimelineEntry[];
  nodes: CausalNode[];
  edges: CausalEdge[];
  missingSpans: Array<{
    expectedSpanId: string;
    referencedBySpanId: string;
    traceId: string;
    reason: string;
  }>;
  failureBoundaries: Array<{
    entryId: string;
    service: string;
    reason: string;
    timestamp: string;
  }>;
  inconsistentTransitions: Array<{
    fromEntryId: string;
    toEntryId: string;
    reason: string;
  }>;
  cyclesDetected: string[][];
  criticalPathNodeIds: string[];
  completeness: "complete" | "partial" | "incomplete";
  limitations: string[];
}

export type HypothesisStatus =
  | "proposed"
  | "investigating"
  | "supported"
  | "reproduced"
  | "refuted"
  | "inconclusive";

export type FailureInjectionType =
  | "db_timeout"
  | "network_delay"
  | "http_500"
  | "dependency_unavailable"
  | "invalid_response"
  | "request_timeout";

export interface FailureInjectionConfig {
  type: FailureInjectionType;
  targetPattern?: string;
  delayMs?: number;
  statusCode?: number;
  probability?: number;
  payload?: unknown;
}

export type ReplayOutcomeStatus =
  | "success"
  | "failure"
  | "timeout"
  | "inconclusive"
  | "infrastructure_error";

export interface ReplayExecutionResult {
  status: ReplayOutcomeStatus;
  reproducedFailure: boolean;
  sandboxMode: "docker_container" | "subprocess_fallback";
  durationMs: number;
  exitCode: number | null;
  httpResponses: Array<{
    step: number;
    method: string;
    path: string;
    statusCode: number;
    body: unknown;
    durationMs: number;
  }>;
  stdout: string;
  stderr: string;
  errorSummary?: string;
  nondeterminismWarnings: string[];
}

export type TestFramework = "vitest" | "jest" | "supertest";

export interface VerificationReportSummary {
  originalFailureReproduced: boolean;
  patchedScenarioPassed: boolean;
  regressionTestsPassed: boolean;
  relevantPathsTested: string[];
  remainingUncertainty: string[];
  artifactIds: string[];
}
