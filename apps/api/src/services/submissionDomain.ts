import {
  SubmissionSchema,
  type ResubmitRevisionRequest,
  type Submission,
  type SubmissionStatus,
  type SyncSubmissionRequest,
} from "@fieldsync/contracts";
import { computePayloadHash } from "./payloadHash.js";
import { invalidTimestampOrderError } from "./errors.js";

export type IdempotencyOperation = "INITIAL_SYNC" | "RESUBMIT";

export const OPEN_CORRECTION_STATUSES: readonly SubmissionStatus[] = [
  "REVISION_REQUESTED",
  "DELIVERED_TO_DEVICE",
  "ACKNOWLEDGED_BY_ENUMERATOR",
] as const;

export function hashInitialSyncPayload(req: SyncSubmissionRequest): string {
  return computePayloadHash({
    submission_id: req.submission_id,
    form_id: req.form_id,
    enumerator_id: req.enumerator_id,
    answers: req.answers,
    submitted_at: req.submitted_at,
  });
}

export function hashResubmitPayload(req: ResubmitRevisionRequest): string {
  return computePayloadHash({
    submission_id: req.submission_id,
    base_revision: req.base_revision,
    answers: req.answers,
    ...(req.submitted_at !== undefined
      ? { submitted_at: req.submitted_at }
      : {}),
  });
}

export function resolveIsoTimestamp(clientTimestamp?: string): string {
  return clientTimestamp ?? new Date().toISOString();
}

export function assertChronologicalAck(
  submissionId: string,
  deliveredAt: string,
  acknowledgedAt: string
): void {
  if (Date.parse(acknowledgedAt) < Date.parse(deliveredAt)) {
    throw invalidTimestampOrderError(submissionId, deliveredAt, acknowledgedAt);
  }
}

export function assertValidSubmissionContract(submission: Submission): Submission {
  return SubmissionSchema.parse(submission);
}
