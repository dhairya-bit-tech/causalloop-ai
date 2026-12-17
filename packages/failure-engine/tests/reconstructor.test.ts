import { describe, expect, it } from "vitest";
import type { TelemetryEventInput } from "@causalloop/shared";
import { DirectedGraph, reconstructFailure } from "../src/index.js";

describe("Failure Reconstruction Engine", () => {
  it("orders observed events deterministically and builds causal edges", () => {
    const events: TelemetryEventInput[] = [
      {
        eventId: "e2",
        projectId: "p1",
        traceId: "t1",
        spanId: "s2",
        parentSpanId: "s1",
        service: "payment-service",
        environment: "production",
        type: "error",
        timestamp: "2026-01-01T00:00:00.120Z",
        durationMs: 110,
        errorName: "TimeoutError",
        errorMessage: "DB connection timed out",
      },
      {
        eventId: "e1",
        projectId: "p1",
        traceId: "t1",
        spanId: "s1",
        service: "api-gateway",
        environment: "production",
        type: "http_request",
        timestamp: "2026-01-01T00:00:00.000Z",
        method: "POST",
        route: "/checkout",
        durationMs: 125,
      },
    ];

    const result = reconstructFailure(events);
    expect(result.completeness).toBe("complete");
    expect(result.timeline.map((t) => t.id)).toEqual(["e1", "e2"]);
    expect(result.timeline.every((t) => t.provenance === "observed")).toBe(true);
    expect(result.failureBoundaries).toHaveLength(1);
    expect(result.failureBoundaries[0]?.service).toBe("payment-service");
    expect(result.edges).toHaveLength(1);
    expect(result.edges[0]?.relationship).toBe("fails_at");
    expect(result.criticalPathNodeIds).toEqual(["api-gateway:s1", "payment-service:s2"]);
  });

  it("deduplicates duplicate events without fabricating records", () => {
    const ev: TelemetryEventInput = {
      eventId: "dup-1",
      projectId: "p1",
      traceId: "t2",
      spanId: "s1",
      service: "orders",
      environment: "production",
      type: "http_request",
      timestamp: "2026-01-01T00:00:01.000Z",
    };

    const result = reconstructFailure([ev, { ...ev }]);
    expect(result.timeline).toHaveLength(1);
    expect(result.limitations.some((l) => l.includes("Deduplicated 1"))).toBe(true);
  });

  it("detects missing parent spans and marks inferred relationships clearly", () => {
    const events: TelemetryEventInput[] = [
      {
        eventId: "child-only",
        projectId: "p1",
        traceId: "t3",
        spanId: "s-child",
        parentSpanId: "s-missing-parent",
        service: "billing",
        environment: "production",
        type: "db_operation",
        timestamp: "2026-01-01T00:00:02.000Z",
        statusCode: 500,
      },
    ];

    const result = reconstructFailure(events);
    expect(result.completeness).toBe("incomplete");
    expect(result.missingSpans).toHaveLength(1);
    expect(result.missingSpans[0]?.expectedSpanId).toBe("s-missing-parent");
    const inferredNode = result.nodes.find((n) => n.id === "unknown:s-missing-parent");
    expect(inferredNode?.provenance).toBe("inferred");
    expect(result.edges[0]?.provenance).toBe("inferred");
  });

  it("detects inconsistent timestamp transitions between parent and child", () => {
    const events: TelemetryEventInput[] = [
      {
        eventId: "p",
        projectId: "p1",
        traceId: "t4",
        spanId: "s1",
        service: "gateway",
        environment: "production",
        type: "http_request",
        timestamp: "2026-01-01T00:00:05.000Z",
      },
      {
        eventId: "c",
        projectId: "p1",
        traceId: "t4",
        spanId: "s2",
        parentSpanId: "s1",
        service: "auth",
        environment: "production",
        type: "http_request",
        timestamp: "2026-01-01T00:00:04.000Z",
      },
    ];

    const result = reconstructFailure(events);
    expect(result.inconsistentTransitions).toHaveLength(1);
    expect(result.completeness).toBe("partial");
  });

  it("detects cycles in directed dependency graphs", () => {
    const graph = new DirectedGraph();
    graph.addNode({ id: "a", label: "A", service: "a", nodeType: "service", provenance: "observed", failed: false });
    graph.addNode({ id: "b", label: "B", service: "b", nodeType: "service", provenance: "observed", failed: false });
    graph.addEdge({ id: "a->b", source: "a", target: "b", relationship: "calls", provenance: "observed", anomalous: false });
    graph.addEdge({ id: "b->a", source: "b", target: "a", relationship: "calls", provenance: "observed", anomalous: false });

    const cycles = graph.detectCycles();
    expect(cycles.length).toBeGreaterThan(0);
    expect(graph.traverseDependencies("a")).toEqual(["a", "b"]);
  });
});
