import { z } from "zod";

/**
 * N1 Core Sync & Correction Prototype — Submission Contract
 *
 * Strictly scoped to N1:
 * - Offline submission sync with idempotency
 * - Supervisor revision requests
 * - Separate device delivery (`delivered_at`) vs. explicit enumerator acknowledgment (`acknowledged_at`)
 * - Append-only revision history with optimistic concurrency (`base_revision` / `expected_revision`)
 *
 * Excluded from N1: GPS/geofencing (N2), latency-aware review scoring (N3),
 * ML/Isolation Forest models, and P2P sync.
 */

const UUID_V4_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const UuidV4Schema = z
  .string()
  .regex(UUID_V4_REGEX, "Must be a valid UUID v4");

export const IsoTimestampSchema = z
  .string()
  .datetime({ offset: true, message: "Must be a valid ISO-8601 timestamp" });

export const IdempotencyKeySchema = z
  .string()
  .trim()
  .min(1, "idempotency_key must not be empty")
  .max(255, "idempotency_key must be at most 255 characters");

export const RevisionNumberSchema = z
  .number()
  .int("Revision number must be an integer")
  .min(1, "Revision number must start at 1");

export const SubmissionAnswersSchema = z.record(z.string().min(1), z.unknown());

export type SubmissionAnswers = z.infer<typeof SubmissionAnswersSchema>;

/**
 * Complete N1 submission lifecycle states:
 * - DRAFT (local pre-queue state on device)
 * - QUEUED_OFFLINE -> SYNCED -> REVISION_REQUESTED -> DELIVERED_TO_DEVICE -> ACKNOWLEDGED_BY_ENUMERATOR -> REVISED_SUBMITTED
 *   (and REVISED_SUBMITTED -> REVISION_REQUESTED for subsequent revision cycles)
 */
export const SUBMISSION_STATUSES = [
  "DRAFT",
  "QUEUED_OFFLINE",
  "SYNCED",
  "REVISION_REQUESTED",
  "DELIVERED_TO_DEVICE",
  "ACKNOWLEDGED_BY_ENUMERATOR",
  "REVISED_SUBMITTED",
] as const;

export const SubmissionStatusSchema = z.enum(SUBMISSION_STATUSES);

export type SubmissionStatus = z.infer<typeof SubmissionStatusSchema>;

/**
 * Strict forward-only transition graph for N1.
 *
 * Key invariants enforced by this graph:
 * - Offline-first outbox: DRAFT -> QUEUED_OFFLINE -> SYNCED
 * - Delivery and acknowledgment cannot be skipped or merged:
 *   REVISION_REQUESTED -> DELIVERED_TO_DEVICE -> ACKNOWLEDGED_BY_ENUMERATOR -> REVISED_SUBMITTED
 * - Multi-cycle revisions are supported via REVISED_SUBMITTED -> REVISION_REQUESTED
 */
export const VALID_SUBMISSION_TRANSITIONS: Readonly<
  Record<SubmissionStatus, readonly SubmissionStatus[]>
> = {
  DRAFT: ["QUEUED_OFFLINE"],
  QUEUED_OFFLINE: ["SYNCED"],
  SYNCED: ["REVISION_REQUESTED"],
  REVISION_REQUESTED: ["DELIVERED_TO_DEVICE"],
  DELIVERED_TO_DEVICE: ["ACKNOWLEDGED_BY_ENUMERATOR"],
  ACKNOWLEDGED_BY_ENUMERATOR: ["REVISED_SUBMITTED"],
  REVISED_SUBMITTED: ["REVISION_REQUESTED"],
} as const;

/**
 * Single immutable entry in a submission's append-only revision history.
 */
export const SubmissionRevisionSchema = z.object({
  revision_number: RevisionNumberSchema,
  answers: SubmissionAnswersSchema,
  submitted_at: IsoTimestampSchema,
  idempotency_key: IdempotencyKeySchema.optional(),
  review_note: z.string().trim().min(1).optional(),
  reviewer_id: z.string().trim().min(1).optional(),
});

export type SubmissionRevision = z.infer<typeof SubmissionRevisionSchema>;

/**
 * Core submission aggregate with append-only revision history and strictly
 * separated `delivered_at` vs. `acknowledged_at` timestamps.
 */
export const SubmissionSchema = z
  .object({
    submission_id: UuidV4Schema,
    form_id: z.string().trim().min(1),
    enumerator_id: z.string().trim().min(1),
    status: SubmissionStatusSchema,
    current_revision: RevisionNumberSchema,
    revisions: z.array(SubmissionRevisionSchema).min(1),
    delivered_at: IsoTimestampSchema.nullable(),
    acknowledged_at: IsoTimestampSchema.nullable(),
    created_at: IsoTimestampSchema,
    updated_at: IsoTimestampSchema,
  })
  .superRefine((submission, ctx) => {
    // 1. Append-only sequential revision history invariant
    if (submission.revisions.length !== submission.current_revision) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["revisions"],
        message: `revisions length (${submission.revisions.length}) must equal current_revision (${submission.current_revision})`,
      });
    }

    for (let i = 0; i < submission.revisions.length; i += 1) {
      const expected = i + 1;
      const actual = submission.revisions[i].revision_number;
      if (actual !== expected) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["revisions", i, "revision_number"],
          message: `Expected sequential revision_number ${expected}, got ${actual}`,
        });
      }
    }

    // 2. Strict `delivered_at` vs. `acknowledged_at` invariant
    if (submission.acknowledged_at !== null && submission.delivered_at === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["acknowledged_at"],
        message:
          "acknowledged_at cannot be set before delivered_at is recorded",
      });
    }

    if (
      submission.delivered_at !== null &&
      submission.acknowledged_at !== null &&
      Date.parse(submission.acknowledged_at) <
        Date.parse(submission.delivered_at)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["acknowledged_at"],
        message: "acknowledged_at cannot precede delivered_at",
      });
    }

    if (submission.status === "REVISION_REQUESTED") {
      if (submission.delivered_at !== null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["delivered_at"],
          message:
            "delivered_at must be null while awaiting device pull in REVISION_REQUESTED",
        });
      }
      if (submission.acknowledged_at !== null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["acknowledged_at"],
          message:
            "acknowledged_at must be null while in REVISION_REQUESTED",
        });
      }
    }

    if (submission.status === "DELIVERED_TO_DEVICE") {
      if (submission.delivered_at === null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["delivered_at"],
          message: "delivered_at must be set when status is DELIVERED_TO_DEVICE",
        });
      }
      if (submission.acknowledged_at !== null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["acknowledged_at"],
          message:
            "acknowledged_at must remain null until explicitly acknowledged by enumerator",
        });
      }
    }

    if (submission.status === "ACKNOWLEDGED_BY_ENUMERATOR") {
      if (submission.delivered_at === null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["delivered_at"],
          message:
            "delivered_at must be set when status is ACKNOWLEDGED_BY_ENUMERATOR",
        });
      }
      if (submission.acknowledged_at === null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["acknowledged_at"],
          message:
            "acknowledged_at must be set when status is ACKNOWLEDGED_BY_ENUMERATOR",
        });
      }
    }
  });

export type Submission = z.infer<typeof SubmissionSchema>;

// ---------------------------------------------------------------------------
// API Request & Response Contracts
// ---------------------------------------------------------------------------

/**
 * Initial offline-to-server submission sync request.
 * Retries with the same `submission_id` and `idempotency_key` are idempotent.
 */
export const SyncSubmissionRequestSchema = z.object({
  submission_id: UuidV4Schema,
  idempotency_key: IdempotencyKeySchema,
  form_id: z.string().trim().min(1),
  enumerator_id: z.string().trim().min(1),
  answers: SubmissionAnswersSchema,
  submitted_at: IsoTimestampSchema,
});

export type SyncSubmissionRequest = z.infer<typeof SyncSubmissionRequestSchema>;

export const SyncSubmissionResponseSchema = z.object({
  submission: SubmissionSchema,
  idempotent_replay: z.boolean(),
});

export type SyncSubmissionResponse = z.infer<
  typeof SyncSubmissionResponseSchema
>;

/**
 * Supervisor revision request: SYNCED | REVISED_SUBMITTED -> REVISION_REQUESTED.
 */
export const RequestRevisionRequestSchema = z.object({
  submission_id: UuidV4Schema,
  expected_revision: RevisionNumberSchema,
  reviewer_id: z.string().trim().min(1),
  review_note: z.string().trim().min(1),
});

export type RequestRevisionRequest = z.infer<
  typeof RequestRevisionRequestSchema
>;

/**
 * Mobile device pull / delivery confirmation:
 * REVISION_REQUESTED -> DELIVERED_TO_DEVICE.
 * Records `delivered_at` without touching `acknowledged_at`.
 */
export const MarkDeliveredRequestSchema = z.object({
  submission_id: UuidV4Schema,
  delivered_at: IsoTimestampSchema.optional(),
});

export type MarkDeliveredRequest = z.infer<typeof MarkDeliveredRequestSchema>;

/**
 * Explicit enumerator acknowledgment when opening the flagged record on mobile:
 * DELIVERED_TO_DEVICE -> ACKNOWLEDGED_BY_ENUMERATOR.
 * Records `acknowledged_at` while preserving `delivered_at`.
 */
export const AcknowledgeCorrectionRequestSchema = z.object({
  submission_id: UuidV4Schema,
  enumerator_id: z.string().trim().min(1),
  acknowledged_at: IsoTimestampSchema.optional(),
});

export type AcknowledgeCorrectionRequest = z.infer<
  typeof AcknowledgeCorrectionRequestSchema
>;

/**
 * Enumerator revision resubmission:
 * ACKNOWLEDGED_BY_ENUMERATOR -> REVISED_SUBMITTED.
 * Appends `rev_{current_revision + 1}` without overwriting prior revisions.
 */
export const ResubmitRevisionRequestSchema = z.object({
  submission_id: UuidV4Schema,
  base_revision: RevisionNumberSchema,
  idempotency_key: IdempotencyKeySchema,
  answers: SubmissionAnswersSchema,
  submitted_at: IsoTimestampSchema.optional(),
});

export type ResubmitRevisionRequest = z.infer<
  typeof ResubmitRevisionRequestSchema
>;

export const ResubmitRevisionResponseSchema = z.object({
  submission: SubmissionSchema,
  idempotent_replay: z.boolean(),
});

export type ResubmitRevisionResponse = z.infer<
  typeof ResubmitRevisionResponseSchema
>;

// ---------------------------------------------------------------------------
// Error Payloads
// ---------------------------------------------------------------------------

/**
 * Returned with HTTP 409 Conflict when `base_revision !== current_revision`
 * (or `expected_revision !== current_revision` on revision request).
 */
export const RevisionConflictErrorSchema = z.object({
  code: z.literal("REVISION_CONFLICT"),
  status: z.literal(409),
  submission_id: UuidV4Schema,
  expected_revision: RevisionNumberSchema,
  actual_revision: RevisionNumberSchema,
  message: z.string().min(1),
});

export type RevisionConflictError = z.infer<typeof RevisionConflictErrorSchema>;

export const InvalidStateTransitionErrorSchema = z.object({
  code: z.literal("INVALID_STATE_TRANSITION"),
  status: z.literal(409),
  submission_id: UuidV4Schema.optional(),
  from: SubmissionStatusSchema,
  to: SubmissionStatusSchema,
  allowed_next: z.array(SubmissionStatusSchema),
  message: z.string().min(1),
});

export type InvalidStateTransitionError = z.infer<
  typeof InvalidStateTransitionErrorSchema
>;

// ---------------------------------------------------------------------------
// State Transition, Conflict & Append-Only Helpers
// ---------------------------------------------------------------------------

export function getAllowedNextStatuses(
  from: SubmissionStatus
): readonly SubmissionStatus[] {
  return VALID_SUBMISSION_TRANSITIONS[from];
}

export function canTransitionStatus(
  from: SubmissionStatus,
  to: SubmissionStatus
): boolean {
  return VALID_SUBMISSION_TRANSITIONS[from].includes(to);
}

export type StatusTransitionValidationResult =
  | { ok: true; from: SubmissionStatus; to: SubmissionStatus }
  | { ok: false; error: InvalidStateTransitionError };

export function validateStatusTransition(
  from: SubmissionStatus,
  to: SubmissionStatus,
  submissionId?: string
): StatusTransitionValidationResult {
  if (canTransitionStatus(from, to)) {
    return { ok: true, from, to };
  }

  const allowedNext = [...VALID_SUBMISSION_TRANSITIONS[from]];
  return {
    ok: false,
    error: {
      code: "INVALID_STATE_TRANSITION",
      status: 409,
      ...(submissionId ? { submission_id: submissionId } : {}),
      from,
      to,
      allowed_next: allowedNext,
      message: `Invalid submission state transition from ${from} to ${to}. Allowed next states: ${allowedNext.join(", ") || "none"}.`,
    },
  };
}

export function createRevisionConflictError(params: {
  submission_id: string;
  expected_revision: number;
  actual_revision: number;
}): RevisionConflictError {
  return {
    code: "REVISION_CONFLICT",
    status: 409,
    submission_id: params.submission_id,
    expected_revision: params.expected_revision,
    actual_revision: params.actual_revision,
    message: `Revision conflict for submission ${params.submission_id}: expected revision ${params.expected_revision}, but actual current revision is ${params.actual_revision}.`,
  };
}

export type ResubmissionCheckResult =
  | { ok: true; action: "IDEMPOTENT_REPLAY" }
  | { ok: true; action: "APPEND_REVISION"; next_revision: number }
  | { ok: false; error: RevisionConflictError };

/**
 * Evaluates idempotency and optimistic concurrency (`base_revision`) for a resubmission.
 *
 * Order of checks matters:
 * 1. If `idempotency_key` was already processed for this submission, return `IDEMPOTENT_REPLAY`
 *    so network retries after a successful bump do not falsely trigger a 409 conflict.
 * 2. Otherwise, require `base_revision === current_revision` or return a typed 409 `RevisionConflictError`.
 */
export function checkResubmissionRevision(params: {
  submission_id: string;
  base_revision: number;
  current_revision: number;
  idempotency_key: string;
  processed_idempotency_keys?: ReadonlySet<string> | readonly string[];
}): ResubmissionCheckResult {
  const alreadyProcessed =
    params.processed_idempotency_keys instanceof Set
      ? params.processed_idempotency_keys.has(params.idempotency_key)
      : Array.isArray(params.processed_idempotency_keys)
        ? params.processed_idempotency_keys.includes(params.idempotency_key)
        : false;

  if (alreadyProcessed) {
    return { ok: true, action: "IDEMPOTENT_REPLAY" };
  }

  if (params.base_revision !== params.current_revision) {
    return {
      ok: false,
      error: createRevisionConflictError({
        submission_id: params.submission_id,
        expected_revision: params.base_revision,
        actual_revision: params.current_revision,
      }),
    };
  }

  return {
    ok: true,
    action: "APPEND_REVISION",
    next_revision: params.current_revision + 1,
  };
}

export type RevisionExpectationCheckResult =
  | { ok: true }
  | { ok: false; error: RevisionConflictError };

/**
 * Optimistic concurrency check for supervisor revision requests (`expected_revision === current_revision`).
 */
export function checkExpectedRevision(params: {
  submission_id: string;
  expected_revision: number;
  current_revision: number;
}): RevisionExpectationCheckResult {
  if (params.expected_revision !== params.current_revision) {
    return {
      ok: false,
      error: createRevisionConflictError({
        submission_id: params.submission_id,
        expected_revision: params.expected_revision,
        actual_revision: params.current_revision,
      }),
    };
  }

  return { ok: true };
}

/**
 * Pure append-only revision helper: returns a new Submission with `rev_{n+1}` appended
 * without mutating or overwriting any prior revision entries.
 */
export function appendSubmissionRevision(
  submission: Submission,
  params: {
    base_revision: number;
    idempotency_key: string;
    answers: SubmissionAnswers;
    submitted_at: string;
  }
):
  | { ok: true; submission: Submission; idempotent_replay: boolean }
  | {
      ok: false;
      error: RevisionConflictError | InvalidStateTransitionError;
    } {
  const processedKeys = submission.revisions
    .map((rev) => rev.idempotency_key)
    .filter((key): key is string => typeof key === "string");

  const revCheck = checkResubmissionRevision({
    submission_id: submission.submission_id,
    base_revision: params.base_revision,
    current_revision: submission.current_revision,
    idempotency_key: params.idempotency_key,
    processed_idempotency_keys: processedKeys,
  });

  if (!revCheck.ok) {
    return revCheck;
  }

  if (revCheck.action === "IDEMPOTENT_REPLAY") {
    return {
      ok: true,
      submission,
      idempotent_replay: true,
    };
  }

  const transition = validateStatusTransition(
    submission.status,
    "REVISED_SUBMITTED",
    submission.submission_id
  );
  if (!transition.ok) {
    return transition;
  }

  const nextRevision: SubmissionRevision = {
    revision_number: revCheck.next_revision,
    answers: params.answers,
    submitted_at: params.submitted_at,
    idempotency_key: params.idempotency_key,
  };

  const updated: Submission = {
    ...submission,
    status: "REVISED_SUBMITTED",
    current_revision: revCheck.next_revision,
    revisions: [...submission.revisions, nextRevision],
    updated_at: params.submitted_at,
  };

  return {
    ok: true,
    submission: updated,
    idempotent_replay: false,
  };
}
