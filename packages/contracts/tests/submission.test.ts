import { describe, expect, it } from "vitest";
import {
  AcknowledgeCorrectionRequestSchema,
  MarkDeliveredRequestSchema,
  RequestRevisionRequestSchema,
  ResubmitRevisionRequestSchema,
  RevisionConflictErrorSchema,
  SUBMISSION_STATUSES,
  SubmissionSchema,
  SyncSubmissionRequestSchema,
  appendSubmissionRevision,
  canTransitionStatus,
  checkExpectedRevision,
  checkResubmissionRevision,
  validateStatusTransition,
  type Submission,
} from "../src/index.js";

const VALID_UUID_V4 = "550e8400-e29b-41d4-a716-446655440000";

function makeAcknowledgedSubmission(overrides: Partial<Submission> = {}): Submission {
  return {
    submission_id: VALID_UUID_V4,
    form_id: "household-survey-v1",
    enumerator_id: "enum-001",
    status: "ACKNOWLEDGED_BY_ENUMERATOR",
    current_revision: 1,
    revisions: [
      {
        revision_number: 1,
        answers: { household_size: 4, roof_type: "tin" },
        submitted_at: "2026-12-03T00:00:00.000Z",
        idempotency_key: "idem-rev-1",
        review_note: "Please verify household_size count",
        reviewer_id: "sup-001",
      },
    ],
    delivered_at: "2026-12-03T00:05:00.000Z",
    acknowledged_at: "2026-12-03T00:10:00.000Z",
    created_at: "2026-12-03T00:00:00.000Z",
    updated_at: "2026-12-03T00:10:00.000Z",
    ...overrides,
  };
}

describe("N1 SubmissionState transitions", () => {
  it("exposes all 7 lifecycle states in order", () => {
    expect(SUBMISSION_STATUSES).toEqual([
      "DRAFT",
      "QUEUED_OFFLINE",
      "SYNCED",
      "REVISION_REQUESTED",
      "DELIVERED_TO_DEVICE",
      "ACKNOWLEDGED_BY_ENUMERATOR",
      "REVISED_SUBMITTED",
    ]);
  });

  it("allows valid forward lifecycle transitions including repeat revision cycles", () => {
    expect(canTransitionStatus("DRAFT", "QUEUED_OFFLINE")).toBe(true);
    expect(canTransitionStatus("QUEUED_OFFLINE", "SYNCED")).toBe(true);
    expect(canTransitionStatus("SYNCED", "REVISION_REQUESTED")).toBe(true);
    expect(canTransitionStatus("REVISION_REQUESTED", "DELIVERED_TO_DEVICE")).toBe(
      true
    );
    expect(
      canTransitionStatus("DELIVERED_TO_DEVICE", "ACKNOWLEDGED_BY_ENUMERATOR")
    ).toBe(true);
    expect(
      canTransitionStatus("ACKNOWLEDGED_BY_ENUMERATOR", "REVISED_SUBMITTED")
    ).toBe(true);
    expect(canTransitionStatus("REVISED_SUBMITTED", "REVISION_REQUESTED")).toBe(
      true
    );
  });

  it("rejects skipping delivery or enumerator acknowledgment and backward transitions", () => {
    // Cannot skip DELIVERED_TO_DEVICE
    const skippedDelivery = validateStatusTransition(
      "REVISION_REQUESTED",
      "ACKNOWLEDGED_BY_ENUMERATOR",
      VALID_UUID_V4
    );
    expect(skippedDelivery.ok).toBe(false);
    if (!skippedDelivery.ok) {
      expect(skippedDelivery.error.code).toBe("INVALID_STATE_TRANSITION");
      expect(skippedDelivery.error.status).toBe(409);
      expect(skippedDelivery.error.allowed_next).toEqual(["DELIVERED_TO_DEVICE"]);
    }

    // Cannot skip ACKNOWLEDGED_BY_ENUMERATOR
    expect(canTransitionStatus("REVISION_REQUESTED", "REVISED_SUBMITTED")).toBe(
      false
    );
    expect(canTransitionStatus("DELIVERED_TO_DEVICE", "REVISED_SUBMITTED")).toBe(
      false
    );

    // Cannot jump from DRAFT directly to SYNCED or regress backwards
    expect(canTransitionStatus("DRAFT", "SYNCED")).toBe(false);
    expect(canTransitionStatus("SYNCED", "QUEUED_OFFLINE")).toBe(false);
    expect(canTransitionStatus("ACKNOWLEDGED_BY_ENUMERATOR", "DELIVERED_TO_DEVICE")).toBe(
      false
    );
  });
});

describe("delivered_at vs acknowledged_at and append-only revision invariants", () => {
  it("accepts a valid DELIVERED_TO_DEVICE submission with delivered_at set and acknowledged_at null", () => {
    const delivered = makeAcknowledgedSubmission({
      status: "DELIVERED_TO_DEVICE",
      delivered_at: "2026-12-03T00:05:00.000Z",
      acknowledged_at: null,
    });

    expect(SubmissionSchema.safeParse(delivered).success).toBe(true);
  });

  it("rejects DELIVERED_TO_DEVICE if acknowledged_at is prematurely set", () => {
    const invalid = makeAcknowledgedSubmission({
      status: "DELIVERED_TO_DEVICE",
      delivered_at: "2026-12-03T00:05:00.000Z",
      acknowledged_at: "2026-12-03T00:05:00.000Z",
    });

    const parsed = SubmissionSchema.safeParse(invalid);
    expect(parsed.success).toBe(false);
  });

  it("rejects acknowledged_at when delivered_at is null or chronologically earlier", () => {
    const missingDelivered = makeAcknowledgedSubmission({
      delivered_at: null,
      acknowledged_at: "2026-12-03T00:10:00.000Z",
    });
    expect(SubmissionSchema.safeParse(missingDelivered).success).toBe(false);

    const reversedTimestamps = makeAcknowledgedSubmission({
      delivered_at: "2026-12-03T00:10:00.000Z",
      acknowledged_at: "2026-12-03T00:05:00.000Z",
    });
    expect(SubmissionSchema.safeParse(reversedTimestamps).success).toBe(false);
  });

  it("rejects non-sequential or mismatched revision history", () => {
    const mismatchedCount = makeAcknowledgedSubmission({
      current_revision: 2,
    });
    expect(SubmissionSchema.safeParse(mismatchedCount).success).toBe(false);

    const skippedNumber = makeAcknowledgedSubmission({
      current_revision: 2,
      revisions: [
        {
          revision_number: 1,
          answers: { a: 1 },
          submitted_at: "2026-12-03T00:00:00.000Z",
        },
        {
          revision_number: 3,
          answers: { a: 2 },
          submitted_at: "2026-12-03T00:15:00.000Z",
        },
      ],
    });
    expect(SubmissionSchema.safeParse(skippedNumber).success).toBe(false);
  });
});

describe("base_revision conflict & idempotency helpers", () => {
  it("appends rev_2 without overwriting rev_1 when base_revision matches current_revision", () => {
    const original = makeAcknowledgedSubmission();
    const result = appendSubmissionRevision(original, {
      base_revision: 1,
      idempotency_key: "idem-rev-2",
      answers: { household_size: 5, roof_type: "tin" },
      submitted_at: "2026-12-03T00:20:00.000Z",
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.idempotent_replay).toBe(false);
      expect(result.submission.status).toBe("REVISED_SUBMITTED");
      expect(result.submission.current_revision).toBe(2);
      expect(result.submission.revisions).toHaveLength(2);
      expect(result.submission.revisions[0]).toEqual(original.revisions[0]);
      expect(result.submission.revisions[1].revision_number).toBe(2);
      expect(result.submission.revisions[1].answers).toEqual({
        household_size: 5,
        roof_type: "tin",
      });
      // Original object remains unmutated
      expect(original.revisions).toHaveLength(1);
    }
  });

  it("returns idempotent replay when retrying an already-processed idempotency_key after revision bump", () => {
    const original = makeAcknowledgedSubmission();
    const first = appendSubmissionRevision(original, {
      base_revision: 1,
      idempotency_key: "idem-rev-2",
      answers: { household_size: 5 },
      submitted_at: "2026-12-03T00:20:00.000Z",
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    // Retry the exact same request after current_revision has already advanced to 2
    const retry = appendSubmissionRevision(first.submission, {
      base_revision: 1,
      idempotency_key: "idem-rev-2",
      answers: { household_size: 5 },
      submitted_at: "2026-12-03T00:20:00.000Z",
    });

    expect(retry.ok).toBe(true);
    if (retry.ok) {
      expect(retry.idempotent_replay).toBe(true);
      expect(retry.submission.current_revision).toBe(2);
      expect(retry.submission.revisions).toHaveLength(2);
    }
  });

  it("rejects stale base_revision with typed 409 RevisionConflictError", () => {
    const check = checkResubmissionRevision({
      submission_id: VALID_UUID_V4,
      base_revision: 1,
      current_revision: 2,
      idempotency_key: "idem-new-key",
      processed_idempotency_keys: ["idem-rev-1", "idem-rev-2"],
    });

    expect(check.ok).toBe(false);
    if (!check.ok) {
      expect(RevisionConflictErrorSchema.safeParse(check.error).success).toBe(
        true
      );
      expect(check.error.status).toBe(409);
      expect(check.error.code).toBe("REVISION_CONFLICT");
      expect(check.error.expected_revision).toBe(1);
      expect(check.error.actual_revision).toBe(2);
    }
  });

  it("rejects mismatched expected_revision on supervisor revision requests", () => {
    const check = checkExpectedRevision({
      submission_id: VALID_UUID_V4,
      expected_revision: 1,
      current_revision: 3,
    });

    expect(check.ok).toBe(false);
    if (!check.ok) {
      expect(check.error.status).toBe(409);
      expect(check.error.expected_revision).toBe(1);
      expect(check.error.actual_revision).toBe(3);
    }
  });
});

describe("N1 Request schema validation", () => {
  it("enforces UUID v4 on submission_id", () => {
    const valid = SyncSubmissionRequestSchema.safeParse({
      submission_id: VALID_UUID_V4,
      idempotency_key: "sync-1",
      form_id: "form-1",
      enumerator_id: "enum-1",
      answers: { q1: "yes" },
      submitted_at: "2026-12-03T00:00:00.000Z",
    });
    expect(valid.success).toBe(true);

    // UUID v1 (version nibble 1 instead of 4) should fail
    const nonV4 = SyncSubmissionRequestSchema.safeParse({
      submission_id: "550e8400-e29b-11d4-a716-446655440000",
      idempotency_key: "sync-1",
      form_id: "form-1",
      enumerator_id: "enum-1",
      answers: { q1: "yes" },
      submitted_at: "2026-12-03T00:00:00.000Z",
    });
    expect(nonV4.success).toBe(false);
  });

  it("validates RequestRevision, MarkDelivered, AcknowledgeCorrection, and ResubmitRevision requests", () => {
    expect(
      RequestRevisionRequestSchema.safeParse({
        submission_id: VALID_UUID_V4,
        expected_revision: 1,
        reviewer_id: "sup-1",
        review_note: "Missing village name",
      }).success
    ).toBe(true);

    expect(
      MarkDeliveredRequestSchema.safeParse({
        submission_id: VALID_UUID_V4,
        delivered_at: "2026-12-03T00:05:00.000Z",
      }).success
    ).toBe(true);

    expect(
      AcknowledgeCorrectionRequestSchema.safeParse({
        submission_id: VALID_UUID_V4,
        enumerator_id: "enum-1",
        acknowledged_at: "2026-12-03T00:07:00.000Z",
      }).success
    ).toBe(true);

    expect(
      ResubmitRevisionRequestSchema.safeParse({
        submission_id: VALID_UUID_V4,
        base_revision: 1,
        idempotency_key: "resubmit-1",
        answers: { village: "Kirtipur" },
      }).success
    ).toBe(true);
  });
});
