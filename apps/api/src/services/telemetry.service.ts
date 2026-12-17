import crypto from "node:crypto";
import { reconstructFailure } from "@causalloop/failure-engine";
import { redactObject, redactString } from "@causalloop/security";
import {
  createObjectStorage,
  getEnv,
  type TelemetryEventInput,
} from "@causalloop/shared";
import {
  IncidentModel,
  ProjectModel,
  ServiceModel,
  TelemetryEventModel,
  TraceModel,
} from "../models/index.js";
import { queueManager } from "../queues/queue-manager.js";
import { AppError } from "../utils/errors.js";
import { recordUsage } from "./audit.service.js";

let realtimeBroadcast: ((room: string, event: string, data: unknown) => void) | null = null;

export function setRealtimeBroadcaster(
  fn: (room: string, event: string, data: unknown) => void
) {
  realtimeBroadcast = fn;
}

export function emitProjectEvent(projectId: string, event: string, payload: unknown) {
  if (realtimeBroadcast) {
    realtimeBroadcast(`project:${projectId}`, event, payload);
  }
}

export async function processTelemetryEvents(events: TelemetryEventInput[]) {
  if (events.length === 0) {
    return { ingested: 0, deduplicated: 0, incidentsCreated: 0 };
  }

  const env = getEnv();
  const storage = createObjectStorage({
    driver: env.OBJECT_STORAGE_DRIVER,
    localDir: env.OBJECT_STORAGE_LOCAL_DIR,
    endpoint: env.OBJECT_STORAGE_ENDPOINT,
    bucket: env.OBJECT_STORAGE_BUCKET,
    accessKey: env.OBJECT_STORAGE_ACCESS_KEY,
    secretKey: env.OBJECT_STORAGE_SECRET_KEY,
  });

  // Group by projectId to avoid N+1 project lookups
  const projectIds = Array.from(new Set(events.map((e) => e.projectId)));
  const projects = await ProjectModel.find({ _id: { $in: projectIds } }).lean();
  const projectMap = new Map(projects.map((p) => [p._id.toString(), p]));

  let ingested = 0;
  let deduplicated = 0;
  const affectedTraces = new Set<string>();
  const errorEvents: Array<{
    projectId: string;
    organizationId: string;
    traceId: string;
    service: string;
    route?: string;
    errorName?: string;
    errorMessage?: string;
    stackTrace?: string;
  }> = [];

  for (const rawEv of events) {
    const project = projectMap.get(rawEv.projectId);
    if (!project) continue;

    const eventId = rawEv.eventId ?? crypto.randomUUID();
    const sanitizedMeta = rawEv.metadata
      ? (redactObject(rawEv.metadata) as Record<string, unknown>)
      : undefined;
    const sanitizedMessage = rawEv.errorMessage ? redactString(rawEv.errorMessage) : undefined;
    const sanitizedStack = rawEv.stackTrace ? redactString(rawEv.stackTrace) : undefined;

    let artifactStorageKey: string | undefined;
    if (sanitizedMeta && JSON.stringify(sanitizedMeta).length > 8192) {
      artifactStorageKey = `telemetry/${rawEv.projectId}/${rawEv.traceId}/${eventId}.json`;
      await storage.putObject(artifactStorageKey, JSON.stringify(sanitizedMeta));
    }

    const retentionDays = project.retentionDays ?? env.TELEMETRY_RETENTION_DAYS;
    const expiresAt = new Date(Date.now() + retentionDays * 86_400_000);
    const parsedTs = new Date(rawEv.timestamp);
    const normalizedTs = Number.isNaN(parsedTs.getTime()) ? new Date() : parsedTs;

    try {
      await TelemetryEventModel.create({
        organizationId: project.organizationId,
        projectId: project._id,
        eventId,
        traceId: rawEv.traceId,
        spanId: rawEv.spanId,
        parentSpanId: rawEv.parentSpanId,
        service: rawEv.service,
        version: rawEv.version,
        environment: rawEv.environment,
        type: rawEv.type,
        timestamp: normalizedTs,
        durationMs: rawEv.durationMs,
        statusCode: rawEv.statusCode,
        method: rawEv.method,
        route: rawEv.route,
        errorName: rawEv.errorName,
        errorMessage: sanitizedMessage,
        stackTrace: sanitizedStack,
        dbSystem: rawEv.dbSystem,
        dbOperation: rawEv.dbOperation,
        dbCollection: rawEv.dbCollection,
        metadata: artifactStorageKey ? { artifactStored: true } : sanitizedMeta,
        artifactStorageKey,
        expiresAt,
      });
      ingested += 1;
      affectedTraces.add(`${rawEv.projectId}::${rawEv.traceId}`);
    } catch (err) {
      if ((err as { code?: number }).code === 11000) {
        deduplicated += 1;
        continue;
      }
      throw err;
    }

    const isError =
      rawEv.type === "error" ||
      rawEv.type === "unhandled_rejection" ||
      (typeof rawEv.statusCode === "number" && rawEv.statusCode >= 500) ||
      Boolean(sanitizedMessage);

    await ServiceModel.findOneAndUpdate(
      {
        projectId: project._id,
        name: rawEv.service,
        environment: rawEv.environment,
      },
      {
        $set: {
          organizationId: project.organizationId,
          version: rawEv.version,
          lastSeenAt: normalizedTs,
        },
        $inc: {
          requestCount: rawEv.type === "http_request" ? 1 : 0,
          errorCount: isError ? 1 : 0,
        },
      },
      { upsert: true }
    );

    if (isError) {
      errorEvents.push({
        projectId: rawEv.projectId,
        organizationId: project.organizationId.toString(),
        traceId: rawEv.traceId,
        service: rawEv.service,
        route: rawEv.route,
        errorName: rawEv.errorName,
        errorMessage: sanitizedMessage,
        stackTrace: sanitizedStack,
      });
    }
  }

  // Update Trace aggregates
  for (const key of affectedTraces) {
    const [projectId, traceId] = key.split("::") as [string, string];
    const project = projectMap.get(projectId);
    if (!project) continue;

    const traceEvents = await TelemetryEventModel.find({ projectId, traceId })
      .sort({ timestamp: 1 })
      .lean();
    if (traceEvents.length === 0) continue;

    const services = Array.from(new Set(traceEvents.map((e) => e.service)));
    const first = traceEvents[0]!;
    const last = traceEvents[traceEvents.length - 1]!;
    const hasError = traceEvents.some(
      (e) =>
        e.type === "error" ||
        e.type === "unhandled_rejection" ||
        (typeof e.statusCode === "number" && e.statusCode >= 500) ||
        Boolean(e.errorMessage)
    );

    await TraceModel.findOneAndUpdate(
      { projectId, traceId },
      {
        organizationId: project.organizationId,
        services,
        rootRoute: traceEvents.find((e) => e.route)?.route,
        hasError,
        eventCount: traceEvents.length,
        startedAt: first.timestamp,
        endedAt: last.timestamp,
        durationMs: Math.max(0, last.timestamp.getTime() - first.timestamp.getTime()),
      },
      { upsert: true }
    );
  }

  // Correlate errors into Incidents and run deterministic reconstruction
  let incidentsCreated = 0;
  for (const errEv of errorEvents) {
    const signature = `${errEv.service}:${errEv.route ?? ""}:${errEv.errorName ?? "Error"}:${(errEv.errorMessage ?? "").slice(0, 80)}`;
    let incident = await IncidentModel.findOne({
      projectId: errEv.projectId,
      errorSignature: signature,
      status: { $in: ["open", "investigating", "reproduced"] },
    });

    if (!incident) {
      incident = await IncidentModel.create({
        organizationId: errEv.organizationId,
        projectId: errEv.projectId,
        title: `${errEv.errorName ?? "Failure"} in ${errEv.service}${errEv.route ? ` (${errEv.route})` : ""}`,
        summary: errEv.errorMessage ?? "Observed failure in runtime telemetry",
        severity: "high",
        status: "open",
        traceIds: [errEv.traceId],
        services: [errEv.service],
        route: errEv.route,
        errorSignature: signature,
        stackTrace: errEv.stackTrace,
      });
      incidentsCreated += 1;
      await recordUsage({
        organizationId: errEv.organizationId,
        projectId: errEv.projectId,
        metric: "incidents_created",
      });
    } else {
      if (!incident.traceIds.includes(errEv.traceId)) {
        incident.traceIds.push(errEv.traceId);
      }
      if (!incident.services.includes(errEv.service)) {
        incident.services.push(errEv.service);
      }
      await incident.save();
    }

    // Trigger deterministic failure reconstruction asynchronously
    await queueManager.enqueue(
      "failure-reconstruct",
      "reconstruct-incident",
      { incidentId: incident._id.toString() },
      { deduplicationKey: `reconstruct:${incident._id.toString()}:${errEv.traceId}` }
    );

    emitProjectEvent(errEv.projectId, "incident:updated", {
      incidentId: incident._id.toString(),
      title: incident.title,
      status: incident.status,
    });
  }

  for (const pid of projectIds) {
    const project = projectMap.get(pid);
    if (project && ingested > 0) {
      await recordUsage({
        organizationId: project.organizationId.toString(),
        projectId: pid,
        metric: "telemetry_events",
        quantity: ingested,
      });
    }
  }

  return { ingested, deduplicated, incidentsCreated };
}

export async function reconstructIncidentFromDb(incidentId: string) {
  const incident = await IncidentModel.findById(incidentId);
  if (!incident) {
    throw new AppError(404, "INCIDENT_NOT_FOUND", "Incident not found");
  }

  const rawEvents = await TelemetryEventModel.find({
    projectId: incident.projectId,
    traceId: { $in: incident.traceIds },
  })
    .sort({ timestamp: 1 })
    .lean();

  const mapped: TelemetryEventInput[] = rawEvents.map((e) => ({
    eventId: e.eventId,
    projectId: e.projectId.toString(),
    traceId: e.traceId,
    spanId: e.spanId,
    parentSpanId: e.parentSpanId,
    service: e.service,
    version: e.version,
    environment: e.environment,
    type: e.type,
    timestamp: e.timestamp.toISOString(),
    durationMs: e.durationMs,
    statusCode: e.statusCode,
    method: e.method,
    route: e.route,
    errorName: e.errorName,
    errorMessage: e.errorMessage,
    stackTrace: e.stackTrace,
    dbSystem: e.dbSystem,
    dbOperation: e.dbOperation,
    dbCollection: e.dbCollection,
    metadata: e.metadata,
  }));

  const reconstruction = reconstructFailure(mapped);
  incident.reconstruction = reconstruction;
  incident.reconstructedAt = new Date();
  const observedServices = Array.from(new Set(mapped.map((m) => m.service)));
  if (observedServices.length > 0) {
    incident.services = observedServices;
  }
  await incident.save();

  emitProjectEvent(incident.projectId.toString(), "incident:reconstructed", {
    incidentId: incident._id.toString(),
    completeness: reconstruction.completeness,
  });

  return reconstruction;
}
