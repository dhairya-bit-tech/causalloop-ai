import type {
  FailureReconstructionResult,
  TelemetryEventInput,
  TimelineEntry,
} from "@causalloop/shared";
import { DirectedGraph } from "./graph.js";

export interface ReconstructOptions {
  /** Optional clock skew tolerance in milliseconds for parent/child ordering checks */
  clockSkewToleranceMs?: number;
}

interface NormalizedEvent {
  id: string;
  raw: TelemetryEventInput;
  tsMs: number;
}

function isFailedEvent(ev: TelemetryEventInput): boolean {
  if (ev.type === "error" || ev.type === "unhandled_rejection") return true;
  if (typeof ev.statusCode === "number" && ev.statusCode >= 500) return true;
  if (ev.errorMessage || ev.errorName) return true;
  return false;
}

function formatSummary(ev: TelemetryEventInput): string {
  if (ev.type === "http_request" || ev.type === "http_response") {
    const status = ev.statusCode ? ` -> ${ev.statusCode}` : "";
    return `${ev.method ?? "HTTP"} ${ev.route ?? "/"}${status}`;
  }
  if (ev.type === "db_operation") {
    return `DB ${ev.dbSystem ?? "db"}:${ev.dbOperation ?? "op"} ${ev.dbCollection ?? ""}`.trim();
  }
  if (ev.type === "error" || ev.type === "unhandled_rejection") {
    return `${ev.errorName ?? ev.type}: ${ev.errorMessage ?? "Unhandled failure"}`;
  }
  return `${ev.type} in ${ev.service}`;
}

/**
 * Deterministically reconstructs an incident timeline and causal service/operation graph
 * from raw telemetry events without inventing missing events.
 */
export function reconstructFailure(
  events: TelemetryEventInput[],
  options: ReconstructOptions = {}
): FailureReconstructionResult {
  const skewTolerance = options.clockSkewToleranceMs ?? 5;
  const limitations: string[] = [];

  if (events.length === 0) {
    return {
      traceIds: [],
      timeline: [],
      nodes: [],
      edges: [],
      missingSpans: [],
      failureBoundaries: [],
      inconsistentTransitions: [],
      cyclesDetected: [],
      criticalPathNodeIds: [],
      completeness: "incomplete",
      limitations: ["No telemetry events were provided for reconstruction."],
    };
  }

  // 1. Deduplicate events deterministically while recording duplicate anomalies
  const seenKeys = new Set<string>();
  const normalized: NormalizedEvent[] = [];
  let duplicateCount = 0;

  for (let i = 0; i < events.length; i++) {
    const ev = events[i]!;
    const dedupKey =
      ev.eventId ??
      `${ev.traceId}:${ev.spanId}:${ev.type}:${ev.timestamp}:${ev.service}:${ev.route ?? ""}`;
    if (seenKeys.has(dedupKey)) {
      duplicateCount += 1;
      continue;
    }
    seenKeys.add(dedupKey);
    const parsedTime = Date.parse(ev.timestamp);
    normalized.push({
      id: ev.eventId ?? `${ev.traceId}-${ev.spanId}-${i}`,
      raw: ev,
      tsMs: Number.isNaN(parsedTime) ? 0 : parsedTime,
    });
  }

  if (duplicateCount > 0) {
    limitations.push(`Deduplicated ${duplicateCount} duplicate telemetry event(s).`);
  }

  // 2. Group by traceId and index observed spans
  const traceMap = new Map<string, NormalizedEvent[]>();
  const spanFirstEvent = new Map<string, NormalizedEvent>();

  for (const item of normalized) {
    const list = traceMap.get(item.raw.traceId) ?? [];
    list.push(item);
    traceMap.set(item.raw.traceId, list);

    const spanKey = `${item.raw.traceId}::${item.raw.spanId}`;
    const existing = spanFirstEvent.get(spanKey);
    if (!existing || item.tsMs < existing.tsMs) {
      spanFirstEvent.set(spanKey, item);
    }
  }

  // 3. Sort events deterministically: timestamp asc, parent before child, request before error/response
  const typeOrder: Record<string, number> = {
    http_request: 1,
    db_operation: 2,
    external_call: 3,
    custom: 4,
    error: 5,
    unhandled_rejection: 6,
    http_response: 7,
  };

  normalized.sort((a, b) => {
    if (a.tsMs !== b.tsMs) return a.tsMs - b.tsMs;
    if (a.raw.traceId === b.raw.traceId) {
      if (b.raw.parentSpanId === a.raw.spanId) return -1;
      if (a.raw.parentSpanId === b.raw.spanId) return 1;
    }
    const weightA = typeOrder[a.raw.type] ?? 10;
    const weightB = typeOrder[b.raw.type] ?? 10;
    if (weightA !== weightB) return weightA - weightB;
    return a.id.localeCompare(b.id);
  });

  const timeline: TimelineEntry[] = [];
  const missingSpans: FailureReconstructionResult["missingSpans"] = [];
  const missingSpanSeen = new Set<string>();
  const failureBoundaries: FailureReconstructionResult["failureBoundaries"] = [];
  const inconsistentTransitions: FailureReconstructionResult["inconsistentTransitions"] = [];

  const graph = new DirectedGraph();
  const traceHasRoot = new Map<string, boolean>();

  // 4. Build timeline entries, detect missing spans, failure boundaries, and state anomalies
  normalized.forEach((item, idx) => {
    const ev = item.raw;
    const anomalies: string[] = [];

    if (!ev.parentSpanId) {
      traceHasRoot.set(ev.traceId, true);
    } else {
      const parentKey = `${ev.traceId}::${ev.parentSpanId}`;
      const parent = spanFirstEvent.get(parentKey);
      if (!parent) {
        anomalies.push(`Missing parent span ${ev.parentSpanId}`);
        const missKey = `${ev.traceId}::${ev.parentSpanId}`;
        if (!missingSpanSeen.has(missKey)) {
          missingSpanSeen.add(missKey);
          missingSpans.push({
            expectedSpanId: ev.parentSpanId,
            referencedBySpanId: ev.spanId,
            traceId: ev.traceId,
            reason: `Span ${ev.spanId} in service "${ev.service}" references unobserved parent span ${ev.parentSpanId}.`,
          });
        }
      } else if (item.tsMs + skewTolerance < parent.tsMs) {
        const msg = `Child span ${ev.spanId} (${new Date(item.tsMs).toISOString()}) precedes parent span ${parent.raw.spanId} (${new Date(parent.tsMs).toISOString()}).`;
        anomalies.push(msg);
        inconsistentTransitions.push({
          fromEntryId: parent.id,
          toEntryId: item.id,
          reason: msg,
        });
      }
    }

    const failed = isFailedEvent(ev);
    if (failed) {
      failureBoundaries.push({
        entryId: item.id,
        service: ev.service,
        reason: ev.errorMessage ?? `HTTP ${ev.statusCode ?? 500} failure`,
        timestamp: ev.timestamp,
      });
    }

    timeline.push({
      id: item.id,
      timestamp: ev.timestamp,
      order: idx + 1,
      traceId: ev.traceId,
      spanId: ev.spanId,
      parentSpanId: ev.parentSpanId,
      service: ev.service,
      type: ev.type,
      summary: formatSummary(ev),
      durationMs: ev.durationMs,
      statusCode: ev.statusCode,
      isFailureBoundary: failed,
      provenance: "observed",
      confidence: 1,
      anomalies,
      rawEventId: ev.eventId,
    });

    // Add causal graph nodes (service/operation level)
    const nodeId = `${ev.service}:${ev.spanId}`;
    graph.addNode({
      id: nodeId,
      label: `${ev.service} (${ev.route ?? ev.dbCollection ?? ev.type})`,
      service: ev.service,
      nodeType: failed
        ? "failure"
        : ev.type === "db_operation"
          ? "database"
          : "operation",
      provenance: "observed",
      failed,
      durationMs: ev.durationMs,
      metadata: {
        spanId: ev.spanId,
        type: ev.type,
        statusCode: ev.statusCode,
      },
    });
  });

  // 5. Link observed parent->child edges and inferred missing-parent placeholders
  for (const item of normalized) {
    const ev = item.raw;
    const targetNodeId = `${ev.service}:${ev.spanId}`;
    if (ev.parentSpanId) {
      const parent = spanFirstEvent.get(`${ev.traceId}::${ev.parentSpanId}`);
      if (parent) {
        const sourceNodeId = `${parent.raw.service}:${parent.raw.spanId}`;
        if (sourceNodeId !== targetNodeId) {
          graph.addEdge({
            id: `${sourceNodeId}->${targetNodeId}`,
            source: sourceNodeId,
            target: targetNodeId,
            relationship: isFailedEvent(ev) ? "fails_at" : "calls",
            provenance: "observed",
            latencyMs: ev.durationMs,
            anomalous: isFailedEvent(ev),
          });
        }
      } else {
        const missingNodeId = `unknown:${ev.parentSpanId}`;
        graph.addNode({
          id: missingNodeId,
          label: `Unobserved Span (${ev.parentSpanId})`,
          service: "unknown",
          nodeType: "service",
          provenance: "inferred",
          failed: false,
        });
        graph.addEdge({
          id: `${missingNodeId}->${targetNodeId}`,
          source: missingNodeId,
          target: targetNodeId,
          relationship: "inferred_link",
          provenance: "inferred",
          anomalous: true,
        });
      }
    }
  }

  // 6. Check per-trace completeness (e.g., trace missing root span or missing response)
  for (const [traceId, traceEvents] of traceMap.entries()) {
    if (!traceHasRoot.get(traceId)) {
      limitations.push(`Trace ${traceId} has no observed root span (incomplete trace start).`);
    }
    const hasRequest = traceEvents.some((e) => e.raw.type === "http_request");
    const hasResponseOrError = traceEvents.some(
      (e) =>
        e.raw.type === "http_response" ||
        e.raw.type === "error" ||
        e.raw.type === "unhandled_rejection"
    );
    if (hasRequest && !hasResponseOrError) {
      limitations.push(
        `Trace ${traceId} contains an HTTP request without a matching response or error event.`
      );
    }
  }

  const cyclesDetected = graph.detectCycles();
  if (cyclesDetected.length > 0) {
    limitations.push(`Detected ${cyclesDetected.length} cyclic dependency path(s) in causal graph.`);
  }

  const criticalPathNodeIds = graph.computeCriticalPath();

  let completeness: FailureReconstructionResult["completeness"] = "complete";
  if (missingSpans.length > 0 || inconsistentTransitions.length > 0) {
    completeness = "partial";
  }
  if (traceMap.size > 0 && Array.from(traceMap.keys()).every((id) => !traceHasRoot.get(id))) {
    completeness = "incomplete";
  }

  return {
    traceIds: Array.from(traceMap.keys()),
    timeline,
    nodes: graph.getNodes(),
    edges: graph.getEdges(),
    missingSpans,
    failureBoundaries,
    inconsistentTransitions,
    cyclesDetected,
    criticalPathNodeIds,
    completeness,
    limitations,
  };
}
