import {
  checkExpectedRevision,
  checkResubmissionRevision,
  validateStatusTransition,
  type AcknowledgeCorrectionRequest,
  type MarkDeliveredRequest,
  type RequestRevisionRequest,
  type ResubmitRevisionRequest,
  type ResubmitRevisionResponse,
  type Submission,
  type SubmissionAnswers,
  type SubmissionRevision,
  type SubmissionStatus,
  type SyncSubmissionRequest,
  type SyncSubmissionResponse,
} from "@fieldsync/contracts";
import {
  ApiError,
  duplicateSubmissionIdError,
  forbiddenEnumeratorError,
  idempotencyConflictError,
  notFoundError,
} from "../services/errors.js";
import {
  OPEN_CORRECTION_STATUSES,
  assertChronologicalAck,
  assertValidSubmissionContract,
  hashInitialSyncPayload,
  hashResubmitPayload,
  resolveIsoTimestamp,
  type IdempotencyOperation,
} from "../services/submissionDomain.js";
import type {
  RevisionCycleRecord,
  SubmissionFilter,
  SubmissionRepository,
} from "./repository.js";

interface StoredSubmissionRow {
  submission_id: string;
  form_id: string;
  enumerator_id: string;
  status: SubmissionStatus;
  current_revision: number;
  delivered_at: string | null;
  acknowledged_at: string | null;
  created_at: string;
  updated_at: string;
}

interface StoredRevisionRow {
  submission_id: string;
  revision_number: number;
  answers: SubmissionAnswers;
  submitted_at: string;
  idempotency_key?: string;
}

interface StoredIdempotencyRow {
  submission_id: string;
  operation: IdempotencyOperation;
  idempotency_key: string;
  payload_hash: string;
  result_revision: number;
  created_at: string;
}

function deepClone<T>(value: T): T {
  return structuredClone(value);
}

function makeIdempotencyCompositeKey(
  submissionId: string,
  operation: IdempotencyOperation,
  idempotencyKey: string
): string {
  return `${submissionId}:${operation}:${idempotencyKey}`;
}

export class InMemorySubmissionRepository implements SubmissionRepository {
  private readonly submissions = new Map<string, StoredSubmissionRow>();
  private readonly revisions = new Map<string, StoredRevisionRow[]>();
  private readonly revisionCycles = new Map<string, RevisionCycleRecord[]>();
  private readonly idempotencyKeys = new Map<string, StoredIdempotencyRow>();

  private hydrateSubmission(submissionId: string): Submission {
    const row = this.submissions.get(submissionId);
    if (!row) {
      throw notFoundError(submissionId);
    }

    const revRows = this.revisions.get(submissionId) ?? [];
    const cycles = this.revisionCycles.get(submissionId) ?? [];
    const cycleByRevision = new Map<number, RevisionCycleRecord>(
      cycles.map((cycle) => [cycle.flagged_revision, cycle])
    );

    const hydratedRevisions: SubmissionRevision[] = revRows
      .slice()
      .sort((a, b) => a.revision_number - b.revision_number)
      .map((rev) => {
        const cycle = cycleByRevision.get(rev.revision_number);
        return {
          revision_number: rev.revision_number,
          answers: deepClone(rev.answers),
          submitted_at: rev.submitted_at,
          ...(rev.idempotency_key !== undefined
            ? { idempotency_key: rev.idempotency_key }
            : {}),
          ...(cycle
            ? {
                reviewer_id: cycle.reviewer_id,
                review_note: cycle.review_note,
              }
            : {}),
        };
      });

    return assertValidSubmissionContract({
      submission_id: row.submission_id,
      form_id: row.form_id,
      enumerator_id: row.enumerator_id,
      status: row.status,
      current_revision: row.current_revision,
      revisions: hydratedRevisions,
      delivered_at: row.delivered_at,
      acknowledged_at: row.acknowledged_at,
      created_at: row.created_at,
      updated_at: row.updated_at,
    });
  }

  async syncSubmission(
    req: SyncSubmissionRequest
  ): Promise<SyncSubmissionResponse> {
    const payloadHash = hashInitialSyncPayload(req);
    const idemKey = makeIdempotencyCompositeKey(
      req.submission_id,
      "INITIAL_SYNC",
      req.idempotency_key
    );

    const existingIdem = this.idempotencyKeys.get(idemKey);
    if (existingIdem) {
      if (existingIdem.payload_hash !== payloadHash) {
        throw idempotencyConflictError(
          req.submission_id,
          "INITIAL_SYNC",
          req.idempotency_key
        );
      }
      return {
        submission: this.hydrateSubmission(req.submission_id),
        idempotent_replay: true,
      };
    }

    if (this.submissions.has(req.submission_id)) {
      throw duplicateSubmissionIdError(req.submission_id);
    }

    const now = new Date().toISOString();
    this.submissions.set(req.submission_id, {
      submission_id: req.submission_id,
      form_id: req.form_id,
      enumerator_id: req.enumerator_id,
      status: "SYNCED",
      current_revision: 1,
      delivered_at: null,
      acknowledged_at: null,
      created_at: now,
      updated_at: now,
    });

    // Strictly insert-only revision entry
    this.revisions.set(req.submission_id, [
      Object.freeze({
        submission_id: req.submission_id,
        revision_number: 1,
        answers: deepClone(req.answers),
        submitted_at: req.submitted_at,
        idempotency_key: req.idempotency_key,
      }),
    ]);

    this.revisionCycles.set(req.submission_id, []);

    this.idempotencyKeys.set(idemKey, {
      submission_id: req.submission_id,
      operation: "INITIAL_SYNC",
      idempotency_key: req.idempotency_key,
      payload_hash: payloadHash,
      result_revision: 1,
      created_at: now,
    });

    return {
      submission: this.hydrateSubmission(req.submission_id),
      idempotent_replay: false,
    };
  }

  async listSubmissions(filter?: SubmissionFilter): Promise<Submission[]> {
    const rows = Array.from(this.submissions.values())
      .filter((row) => {
        if (filter?.status && row.status !== filter.status) return false;
        if (
          filter?.enumerator_id &&
          row.enumerator_id !== filter.enumerator_id
        ) {
          return false;
        }
        return true;
      })
      .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));

    return rows.map((row) => this.hydrateSubmission(row.submission_id));
  }

  async getSubmissionById(submissionId: string): Promise<Submission | null> {
    if (!this.submissions.has(submissionId)) {
      return null;
    }
    return this.hydrateSubmission(submissionId);
  }

  async requestRevision(req: RequestRevisionRequest): Promise<Submission> {
    const row = this.submissions.get(req.submission_id);
    if (!row) {
      throw notFoundError(req.submission_id);
    }

    const revCheck = checkExpectedRevision({
      submission_id: req.submission_id,
      expected_revision: req.expected_revision,
      current_revision: row.current_revision,
    });
    if (!revCheck.ok) {
      throw new ApiError(revCheck.error);
    }

    const transition = validateStatusTransition(
      row.status,
      "REVISION_REQUESTED",
      req.submission_id
    );
    if (!transition.ok) {
      throw new ApiError(transition.error);
    }

    const now = new Date().toISOString();
    const cycles = this.revisionCycles.get(req.submission_id) ?? [];
    cycles.push({
      submission_id: req.submission_id,
      flagged_revision: row.current_revision,
      reviewer_id: req.reviewer_id,
      review_note: req.review_note,
      requested_at: now,
      delivered_at: null,
      acknowledged_at: null,
    });
    this.revisionCycles.set(req.submission_id, cycles);

    // Entering a new REVISION_REQUESTED cycle clears active cycle timestamps
    row.status = "REVISION_REQUESTED";
    row.delivered_at = null;
    row.acknowledged_at = null;
    row.updated_at = now;

    return this.hydrateSubmission(req.submission_id);
  }

  async listEnumeratorCorrections(enumeratorId: string): Promise<Submission[]> {
    // Strictly read-only: NEVER mutates status or delivered_at
    const rows = Array.from(this.submissions.values())
      .filter(
        (row) =>
          row.enumerator_id === enumeratorId &&
          OPEN_CORRECTION_STATUSES.includes(row.status)
      )
      .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));

    return rows.map((row) => this.hydrateSubmission(row.submission_id));
  }

  async markDelivered(req: MarkDeliveredRequest): Promise<Submission> {
    const row = this.submissions.get(req.submission_id);
    if (!row) {
      throw notFoundError(req.submission_id);
    }

    // Strict same-state idempotency preserving original delivered_at
    if (row.status === "DELIVERED_TO_DEVICE") {
      return this.hydrateSubmission(req.submission_id);
    }

    const transition = validateStatusTransition(
      row.status,
      "DELIVERED_TO_DEVICE",
      req.submission_id
    );
    if (!transition.ok) {
      throw new ApiError(transition.error);
    }

    const deliveredAt = resolveIsoTimestamp(req.delivered_at);
    const cycles = this.revisionCycles.get(req.submission_id) ?? [];
    const activeCycle = cycles.find(
      (c) => c.flagged_revision === row.current_revision
    );
    if (activeCycle) {
      activeCycle.delivered_at = deliveredAt;
    }

    row.status = "DELIVERED_TO_DEVICE";
    row.delivered_at = deliveredAt;
    row.acknowledged_at = null;
    row.updated_at = deliveredAt;

    return this.hydrateSubmission(req.submission_id);
  }

  async acknowledgeCorrection(
    req: AcknowledgeCorrectionRequest
  ): Promise<Submission> {
    const row = this.submissions.get(req.submission_id);
    if (!row) {
      throw notFoundError(req.submission_id);
    }

    if (row.enumerator_id !== req.enumerator_id) {
      throw forbiddenEnumeratorError(req.submission_id, req.enumerator_id);
    }

    // Strict same-state idempotency preserving original timestamps
    if (row.status === "ACKNOWLEDGED_BY_ENUMERATOR") {
      return this.hydrateSubmission(req.submission_id);
    }

    const transition = validateStatusTransition(
      row.status,
      "ACKNOWLEDGED_BY_ENUMERATOR",
      req.submission_id
    );
    if (!transition.ok) {
      throw new ApiError(transition.error);
    }

    if (row.delivered_at === null) {
      throw new ApiError({
        code: "INVALID_STATE_TRANSITION",
        status: 409,
        submission_id: req.submission_id,
        from: row.status,
        to: "ACKNOWLEDGED_BY_ENUMERATOR",
        allowed_next: [],
        message: "Cannot acknowledge submission before delivered_at is recorded.",
      });
    }

    const acknowledgedAt = resolveIsoTimestamp(req.acknowledged_at);
    assertChronologicalAck(req.submission_id, row.delivered_at, acknowledgedAt);

    const cycles = this.revisionCycles.get(req.submission_id) ?? [];
    const activeCycle = cycles.find(
      (c) => c.flagged_revision === row.current_revision
    );
    if (activeCycle) {
      activeCycle.acknowledged_at = acknowledgedAt;
    }

    row.status = "ACKNOWLEDGED_BY_ENUMERATOR";
    row.acknowledged_at = acknowledgedAt;
    row.updated_at = acknowledgedAt;

    return this.hydrateSubmission(req.submission_id);
  }

  async resubmitRevision(
    req: ResubmitRevisionRequest
  ): Promise<ResubmitRevisionResponse> {
    const row = this.submissions.get(req.submission_id);
    if (!row) {
      throw notFoundError(req.submission_id);
    }

    const payloadHash = hashResubmitPayload(req);
    const idemKey = makeIdempotencyCompositeKey(
      req.submission_id,
      "RESUBMIT",
      req.idempotency_key
    );

    // 1. Check idempotency_key FIRST (before base_revision conflict check)
    const existingIdem = this.idempotencyKeys.get(idemKey);
    if (existingIdem) {
      if (existingIdem.payload_hash !== payloadHash) {
        throw idempotencyConflictError(
          req.submission_id,
          "RESUBMIT",
          req.idempotency_key
        );
      }
      return {
        submission: this.hydrateSubmission(req.submission_id),
        idempotent_replay: true,
      };
    }

    // 2. Check base_revision === current_revision
    const revCheck = checkResubmissionRevision({
      submission_id: req.submission_id,
      base_revision: req.base_revision,
      current_revision: row.current_revision,
      idempotency_key: req.idempotency_key,
    });
    if (!revCheck.ok) {
      throw new ApiError(revCheck.error);
    }

    // 3. Validate state transition ACKNOWLEDGED_BY_ENUMERATOR -> REVISED_SUBMITTED
    const transition = validateStatusTransition(
      row.status,
      "REVISED_SUBMITTED",
      req.submission_id
    );
    if (!transition.ok) {
      throw new ApiError(transition.error);
    }

    const submittedAt = resolveIsoTimestamp(req.submitted_at);
    const nextRevision = row.current_revision + 1;

    // 4. Append-only insert (never mutate earlier revisions)
    const existingRevisions = this.revisions.get(req.submission_id) ?? [];
    existingRevisions.push(
      Object.freeze({
        submission_id: req.submission_id,
        revision_number: nextRevision,
        answers: deepClone(req.answers),
        submitted_at: submittedAt,
        idempotency_key: req.idempotency_key,
      })
    );
    this.revisions.set(req.submission_id, existingRevisions);

    row.status = "REVISED_SUBMITTED";
    row.current_revision = nextRevision;
    row.updated_at = submittedAt;

    this.idempotencyKeys.set(idemKey, {
      submission_id: req.submission_id,
      operation: "RESUBMIT",
      idempotency_key: req.idempotency_key,
      payload_hash: payloadHash,
      result_revision: nextRevision,
      created_at: new Date().toISOString(),
    });

    return {
      submission: this.hydrateSubmission(req.submission_id),
      idempotent_replay: false,
    };
  }

  async getRevisionCycles(submissionId: string): Promise<RevisionCycleRecord[]> {
    const cycles = this.revisionCycles.get(submissionId) ?? [];
    return deepClone(cycles);
  }
}
