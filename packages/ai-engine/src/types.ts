import { z } from "zod";
import type { FailureReconstructionResult, TelemetryEventInput } from "@causalloop/shared";

export const PROMPT_VERSION = "causalloop-investigation-v1.0.0";

export const analystOutputSchema = z.object({
  summary: z.string().min(10),
  failureSymptom: z.string().min(5),
  affectedServices: z.array(z.string()),
  observedEventIds: z.array(z.string()),
  uncertainties: z.array(z.string()),
});

export const codeInvestigatorOutputSchema = z.object({
  suspectLocations: z.array(
    z.object({
      file: z.string(),
      lineStart: z.number().int().min(1),
      lineEnd: z.number().int().min(1),
      reason: z.string(),
    })
  ),
  callPaths: z.array(z.string()),
  assumptions: z.array(z.string()),
});

export const aiHypothesisSchema = z.object({
  description: z.string().min(10),
  supportingEvidence: z.array(z.string()).min(1),
  contradictoryEvidence: z.array(z.string()),
  relevantFiles: z.array(
    z.object({
      file: z.string(),
      lineStart: z.number().int().min(1).optional(),
      lineEnd: z.number().int().min(1).optional(),
    })
  ),
  confidenceScore: z.number().min(0).max(1),
  proposedExperiment: z.string().min(5),
  status: z.enum(["proposed", "investigating", "supported", "inconclusive"]).default("proposed"),
  citedEventIds: z.array(z.string()).default([]),
});

export const hypothesisGeneratorOutputSchema = z.object({
  hypotheses: z.array(aiHypothesisSchema).min(1).max(5),
});

export const testEngineerOutputSchema = z.object({
  framework: z.enum(["vitest", "jest", "supertest"]),
  targetFile: z.string(),
  testName: z.string(),
  code: z.string().min(20),
  rationale: z.string(),
});

export type AnalystOutput = z.infer<typeof analystOutputSchema>;
export type CodeInvestigatorOutput = z.infer<typeof codeInvestigatorOutputSchema>;
export type HypothesisGeneratorOutput = z.infer<typeof hypothesisGeneratorOutputSchema>;
export type TestEngineerOutput = z.infer<typeof testEngineerOutputSchema>;

export interface CodeSnippetContext {
  file: string;
  startLine: number;
  endLine: number;
  content: string;
}

export interface InvestigationContext {
  incidentId: string;
  title: string;
  events: TelemetryEventInput[];
  reconstruction: FailureReconstructionResult;
  codeSnippets: CodeSnippetContext[];
  repositoryMetadata?: {
    fullName: string;
    defaultBranch: string;
    routes?: Array<{ method: string; path: string; file: string; line: number }>;
  };
}

export interface InvestigationResult {
  promptVersion: string;
  model: string;
  executedAt: string;
  analyst: AnalystOutput;
  codeInvestigation: CodeInvestigatorOutput;
  hypotheses: Array<
    z.infer<typeof aiHypothesisSchema> & {
      validationWarnings: string[];
      grounded: boolean;
    }
  >;
  testRecommendation?: TestEngineerOutput;
  injectionWarnings: string[];
}

export class GeminiNotConfiguredError extends Error {
  constructor() {
    super(
      "GEMINI_API_KEY is not configured. Add your Gemini API key in environment configuration to run AI root-cause investigations."
    );
    this.name = "GeminiNotConfiguredError";
  }
}
