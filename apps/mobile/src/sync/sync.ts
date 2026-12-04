import * as Crypto from "expo-crypto";
import {
  canTransitionStatus,
  type AcknowledgeCorrectionRequest,
  type InvalidStateTransitionError,
  type MarkDeliveredRequest,
  type ResubmitRevisionRequest,
  type RevisionConflictError,
  type Submission,
  type SubmissionAnswers,
  type SubmissionRevision,
  type SubmissionStatus,
  type SyncSubmissionRequest,
} from "@fieldsync/contracts";
import type { SqliteDb } from "../db/database";
import {
  MobileApiError,
  acknowledgeCorrectionApi,
  fetchEnumeratorCorrectionsApi,
  fetchSubmissionByIdApi,
  markDeliveredApi,
  resubmitRevisionApi,
  syncSubmissionApi,
} from "../services/api";

export type OutboxOperation =
  | "INITIAL_SYNC"
  | "MARK_DELIVERED"
  | "ACKNOWLEDGE"
  | "RESUBMIT";

export type OutboxStatus = "PENDING" | "FAILED" | "CONFLICT";

export interface LocalConflict {
  status: number;
  code: string;
  message: string;
  operation: OutboxOperation;
  revisionConflict?: RevisionConflictError;
  stateTransition?: InvalidStateTransitionError;
  occurredAt: string;
}

export interface LocalSubmissionRecord {
  submission_id: string;
  form_id: string;
  enumerator_id: string;
  status: SubmissionStatus;
  current_revision: number;
  answers: SubmissionAnswers;
  revisions: SubmissionRevision[];
  review_note: string | null;
  reviewer_id: string | null;
  delivered_at: string | null;
  acknowledged_at: string | null;
  idempotency_key: string;
  created_at: string;
  updated_at: string;
  conflict: LocalConflict | null;
}

export interface OutboxQueueItem {
  id: number;
  submission_id: string;
  operation: OutboxOperation;
  idempotency_key: string;
  payload_json: string;
  attempts: number;
  status: OutboxStatus;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface PushOutboxSummary {
  processed: number;
  succeeded: number;
  replayed: number;
  failed: number;
  conflicts: number;
}

export interface PullCorrectionsSummary {
  fetched: number;
  markedDelivered: number;
  queuedDeliveryRetry: number;
}

export interface SyncAllSummary {
  push: PushOutboxSummary;
  pull: PullCorrectionsSummary;
}

interface RawLocalSubmissionRow {
  submission_id: string;
  form_id: string;
  enumerator_id: string;
  status: string;
  current_revision: number;
  answers_json: string;
  revisions_json: string;
  review_note: string | null;
  reviewer_id: string | null;
  delivered_at: string | null;
  acknowledged_at: string | null;
  idempotency_key: string;
  created_at: string;
  updated_at: string;
  conflict_json: string | null;
}

function parseJsonSafe<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapSubmissionRow(row: RawLocalSubmissionRow): LocalSubmissionRecord {
  return {
    submission_id: row.submission_id,
    form_id: row.form_id,
    enumerator_id: row.enumerator_id,
    status: row.status as SubmissionStatus,
    current_revision: row.current_revision,
    answers: parseJsonSafe<SubmissionAnswers>(row.answers_json, {}),
    revisions: parseJsonSafe<SubmissionRevision[]>(row.revisions_json, []),
    review_note: row.review_note,
    reviewer_id: row.reviewer_id,
    delivered_at: row.delivered_at,
    acknowledged_at: row.acknowledged_at,
    idempotency_key: row.idempotency_key,
    created_at: row.created_at,
    updated_at: row.updated_at,
    conflict: parseJsonSafe<LocalConflict | null>(row.conflict_json, null),
  };
}

function extractActiveReviewMeta(submission: Submission): {
  review_note: string | null;
  reviewer_id: string | null;
} {
  const ordered = submission.revisions
    .slice()
    .sort((a, b) => a.revision_number - b.revision_number);
  const current =
    ordered.find((r) => r.revision_number === submission.current_revision) ??
    ordered[ordered.length - 1];

  if (current?.review_note) {
    return {
      review_note: current.review_note,
      reviewer_id: current.reviewer_id ?? null,
    };
  }

  for (let i = ordered.length - 1; i >= 0; i -= 1) {
    if (ordered[i].review_note) {
      return {
        review_note: ordered[i].review_note ?? null,
        reviewer_id: ordered[i].reviewer_id ?? null,
      };
    }
  }

  return { review_note: null, reviewer_id: null };
}

async function upsertFromServerSubmission(
  db: SqliteDb,
  submission: Submission,
  options?: { preserveLocalAnswers?: boolean; clearConflict?: boolean }
): Promise<void> {
  const existing = await db.getFirstAsync<RawLocalSubmissionRow>(
    "SELECT * FROM local_submissions WHERE submission_id = ?",
    [submission.submission_id]
  );

  const orderedRevs = submission.revisions
    .slice()
    .sort((a, b) => a.revision_number - b.revision_number);
  const latestRev = orderedRevs[orderedRevs.length - 1];
  const answersJson =
    options?.preserveLocalAnswers && existing
      ? existing.answers_json
      : JSON.stringify(latestRev?.answers ?? {});
  const { review_note, reviewer_id } = extractActiveReviewMeta(submission);
  const idempotencyKey =
    existing?.idempotency_key ??
    orderedRevs[0]?.idempotency_key ??
    `server-${submission.submission_id}`;
  const conflictJson = options?.clearConflict
    ? null
    : (existing?.conflict_json ?? null);

  await db.runAsync(
    `
      INSERT INTO local_submissions (
        submission_id,
        form_id,
        enumerator_id,
        status,
        current_revision,
        answers_json,
        revisions_json,
        review_note,
        reviewer_id,
        delivered_at,
        acknowledged_at,
        idempotency_key,
        created_at,
        updated_at,
        conflict_json
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(submission_id) DO UPDATE SET
        form_id = excluded.form_id,
        enumerator_id = excluded.enumerator_id,
        status = excluded.status,
        current_revision = excluded.current_revision,
        answers_json = excluded.answers_json,
        revisions_json = excluded.revisions_json,
        review_note = excluded.review_note,
        reviewer_id = excluded.reviewer_id,
        delivered_at = excluded.delivered_at,
        acknowledged_at = excluded.acknowledged_at,
        updated_at = excluded.updated_at,
        conflict_json = excluded.conflict_json
    `,
    [
      submission.submission_id,
      submission.form_id,
      submission.enumerator_id,
      submission.status,
      submission.current_revision,
      answersJson,
      JSON.stringify(orderedRevs),
      review_note,
      reviewer_id,
      submission.delivered_at,
      submission.acknowledged_at,
      idempotencyKey,
      submission.created_at,
      submission.updated_at,
      conflictJson,
    ]
  );
}

// ---------------------------------------------------------------------------
// Local Queries
// ---------------------------------------------------------------------------

export async function listLocalSubmissions(
  db: SqliteDb,
  enumeratorId?: string
): Promise<LocalSubmissionRecord[]> {
  const rows = enumeratorId
    ? await db.getAllAsync<RawLocalSubmissionRow>(
        "SELECT * FROM local_submissions WHERE enumerator_id = ? ORDER BY updated_at DESC",
        [enumeratorId]
      )
    : await db.getAllAsync<RawLocalSubmissionRow>(
        "SELECT * FROM local_submissions ORDER BY updated_at DESC"
      );

  return rows.map(mapSubmissionRow);
}

export async function getLocalSubmission(
  db: SqliteDb,
  submissionId: string
): Promise<LocalSubmissionRecord | null> {
  const row = await db.getFirstAsync<RawLocalSubmissionRow>(
    "SELECT * FROM local_submissions WHERE submission_id = ?",
    [submissionId]
  );
  return row ? mapSubmissionRow(row) : null;
}

export async function listLocalCorrections(
  db: SqliteDb,
  enumeratorId: string
): Promise<LocalSubmissionRecord[]> {
  const rows = await db.getAllAsync<RawLocalSubmissionRow>(
    `
      SELECT *
      FROM local_submissions
      WHERE enumerator_id = ?
        AND status IN (
          'REVISION_REQUESTED',
          'DELIVERED_TO_DEVICE',
          'ACKNOWLEDGED_BY_ENUMERATOR',
          'REVISED_SUBMITTED'
        )
      ORDER BY
        CASE status
          WHEN 'DELIVERED_TO_DEVICE' THEN 1
          WHEN 'ACKNOWLEDGED_BY_ENUMERATOR' THEN 2
          WHEN 'REVISION_REQUESTED' THEN 3
          ELSE 4
        END,
        updated_at DESC
    `,
    [enumeratorId]
  );

  return rows.map(mapSubmissionRow);
}

export async function listOutboxItems(db: SqliteDb): Promise<OutboxQueueItem[]> {
  return db.getAllAsync<OutboxQueueItem>(
    "SELECT * FROM outbox_queue ORDER BY id ASC"
  );
}

// ---------------------------------------------------------------------------
// 1. Offline Draft & Queue (`DRAFT` -> `QUEUED_OFFLINE`)
// ---------------------------------------------------------------------------

export async function saveDraft(
  db: SqliteDb,
  params: {
    submissionId?: string;
    formId: string;
    enumeratorId: string;
    answers: SubmissionAnswers;
  }
): Promise<LocalSubmissionRecord> {
  const now = new Date().toISOString();

  if (params.submissionId) {
    const existing = await getLocalSubmission(db, params.submissionId);
    if (existing && existing.status === "DRAFT") {
      const updatedRevisions: SubmissionRevision[] = [
        {
          revision_number: 1,
          answers: params.answers,
          submitted_at: now,
          idempotency_key: existing.idempotency_key,
        },
      ];
      await db.runAsync(
        `
          UPDATE local_submissions
          SET form_id = ?,
              enumerator_id = ?,
              answers_json = ?,
              revisions_json = ?,
              updated_at = ?
          WHERE submission_id = ?
        `,
        [
          params.formId,
          params.enumeratorId,
          JSON.stringify(params.answers),
          JSON.stringify(updatedRevisions),
          now,
          params.submissionId,
        ]
      );
      return (await getLocalSubmission(db, params.submissionId))!;
    }
  }

  const submissionId = params.submissionId ?? Crypto.randomUUID();
  const idempotencyKey = `sync-${Crypto.randomUUID()}`;
  const initialRevisions: SubmissionRevision[] = [
    {
      revision_number: 1,
      answers: params.answers,
      submitted_at: now,
      idempotency_key: idempotencyKey,
    },
  ];

  await db.runAsync(
    `
      INSERT INTO local_submissions (
        submission_id,
        form_id,
        enumerator_id,
        status,
        current_revision,
        answers_json,
        revisions_json,
        review_note,
        reviewer_id,
        delivered_at,
        acknowledged_at,
        idempotency_key,
        created_at,
        updated_at,
        conflict_json
      )
      VALUES (?, ?, ?, 'DRAFT', 1, ?, ?, NULL, NULL, NULL, NULL, ?, ?, ?, NULL)
    `,
    [
      submissionId,
      params.formId,
      params.enumeratorId,
      JSON.stringify(params.answers),
      JSON.stringify(initialRevisions),
      idempotencyKey,
      now,
      now,
    ]
  );

  return (await getLocalSubmission(db, submissionId))!;
}

export async function queueDraftForSync(
  db: SqliteDb,
  submissionId: string
): Promise<LocalSubmissionRecord> {
  const existing = await getLocalSubmission(db, submissionId);
  if (!existing) {
    throw new Error(`Local submission ${submissionId} not found.`);
  }

  if (existing.status === "QUEUED_OFFLINE") {
    return existing;
  }

  if (!canTransitionStatus(existing.status, "QUEUED_OFFLINE")) {
    throw new Error(
      `Cannot queue submission from status ${existing.status} to QUEUED_OFFLINE.`
    );
  }

  const now = new Date().toISOString();
  const syncPayload: SyncSubmissionRequest = {
    submission_id: existing.submission_id,
    idempotency_key: existing.idempotency_key,
    form_id: existing.form_id,
    enumerator_id: existing.enumerator_id,
    answers: existing.answers,
    submitted_at: now,
  };

  await db.runAsync(
    `
      UPDATE local_submissions
      SET status = 'QUEUED_OFFLINE',
          revisions_json = ?,
          updated_at = ?
      WHERE submission_id = ?
    `,
    [
      JSON.stringify([
        {
          revision_number: 1,
          answers: existing.answers,
          submitted_at: now,
          idempotency_key: existing.idempotency_key,
        },
      ]),
      now,
      submissionId,
    ]
  );

  const existingOutbox = await db.getFirstAsync<{ id: number }>(
    `
      SELECT id FROM outbox_queue
      WHERE submission_id = ? AND operation = 'INITIAL_SYNC'
    `,
    [submissionId]
  );

  if (!existingOutbox) {
    await db.runAsync(
      `
        INSERT INTO outbox_queue (
          submission_id,
          operation,
          idempotency_key,
          payload_json,
          attempts,
          status,
          last_error,
          created_at,
          updated_at
        )
        VALUES (?, 'INITIAL_SYNC', ?, ?, 0, 'PENDING', NULL, ?, ?)
      `,
      [
        submissionId,
        existing.idempotency_key,
        JSON.stringify(syncPayload),
        now,
        now,
      ]
    );
  }

  return (await getLocalSubmission(db, submissionId))!;
}

// ---------------------------------------------------------------------------
// 2. Outbox Push Engine (FIFO per submission, safe idempotent retries)
// ---------------------------------------------------------------------------

export async function pushOutbox(
  db: SqliteDb,
  baseUrl: string
): Promise<PushOutboxSummary> {
  const summary: PushOutboxSummary = {
    processed: 0,
    succeeded: 0,
    replayed: 0,
    failed: 0,
    conflicts: 0,
  };

  const allItems = await listOutboxItems(db);
  const blockedSubmissions = new Set<string>();

  // Block any submission that already has an unresolved 409 CONFLICT item
  for (const item of allItems) {
    if (item.status === "CONFLICT") {
      blockedSubmissions.add(item.submission_id);
    }
  }

  for (const item of allItems) {
    if (item.status === "CONFLICT") {
      continue;
    }
    if (blockedSubmissions.has(item.submission_id)) {
      continue;
    }

    summary.processed += 1;

    try {
      if (item.operation === "INITIAL_SYNC") {
        const payload = JSON.parse(item.payload_json) as SyncSubmissionRequest;
        const result = await syncSubmissionApi(baseUrl, payload);
        await upsertFromServerSubmission(db, result.submission, {
          clearConflict: true,
        });
        await db.runAsync("DELETE FROM outbox_queue WHERE id = ?", [item.id]);
        summary.succeeded += 1;
        if (result.idempotent_replay) summary.replayed += 1;
      } else if (item.operation === "MARK_DELIVERED") {
        const payload = JSON.parse(item.payload_json) as MarkDeliveredRequest;
        const updated = await markDeliveredApi(baseUrl, payload);
        await upsertFromServerSubmission(db, updated, {
          preserveLocalAnswers: true,
          clearConflict: true,
        });
        await db.runAsync("DELETE FROM outbox_queue WHERE id = ?", [item.id]);
        summary.succeeded += 1;
      } else if (item.operation === "ACKNOWLEDGE") {
        const payload = JSON.parse(
          item.payload_json
        ) as AcknowledgeCorrectionRequest;
        const updated = await acknowledgeCorrectionApi(baseUrl, payload);
        await upsertFromServerSubmission(db, updated, {
          preserveLocalAnswers: true,
          clearConflict: true,
        });
        await db.runAsync("DELETE FROM outbox_queue WHERE id = ?", [item.id]);
        summary.succeeded += 1;
      } else if (item.operation === "RESUBMIT") {
        const payload = JSON.parse(
          item.payload_json
        ) as ResubmitRevisionRequest;
        const result = await resubmitRevisionApi(baseUrl, payload);
        await upsertFromServerSubmission(db, result.submission, {
          clearConflict: true,
        });
        await db.runAsync("DELETE FROM outbox_queue WHERE id = ?", [item.id]);
        summary.succeeded += 1;
        if (result.idempotent_replay) summary.replayed += 1;
      }
    } catch (error) {
      const now = new Date().toISOString();

      if (error instanceof MobileApiError && error.status === 409) {
        // Never overwrite local edited answers on 409; mark CONFLICT and stop retrying
        const conflict: LocalConflict = {
          status: error.status,
          code: error.code,
          message: error.message,
          operation: item.operation,
          revisionConflict: error.revisionConflict,
          stateTransition: error.stateTransition,
          occurredAt: now,
        };

        await db.runAsync(
          `
            UPDATE outbox_queue
            SET status = 'CONFLICT',
                attempts = attempts + 1,
                last_error = ?,
                updated_at = ?
            WHERE id = ?
          `,
          [error.message, now, item.id]
        );

        await db.runAsync(
          `
            UPDATE local_submissions
            SET conflict_json = ?,
                updated_at = ?
            WHERE submission_id = ?
          `,
          [JSON.stringify(conflict), now, item.submission_id]
        );

        blockedSubmissions.add(item.submission_id);
        summary.conflicts += 1;
      } else {
        const message =
          error instanceof Error ? error.message : "Unknown sync error";
        await db.runAsync(
          `
            UPDATE outbox_queue
            SET status = 'FAILED',
                attempts = attempts + 1,
                last_error = ?,
                updated_at = ?
            WHERE id = ?
          `,
          [message, now, item.id]
        );
        // Preserve causal FIFO order for this submission
        blockedSubmissions.add(item.submission_id);
        summary.failed += 1;
      }
    }
  }

  return summary;
}

export async function retryOutboxItem(
  db: SqliteDb,
  baseUrl: string,
  outboxId: number
): Promise<PushOutboxSummary> {
  const now = new Date().toISOString();
  await db.runAsync(
    `
      UPDATE outbox_queue
      SET status = 'PENDING',
          last_error = NULL,
          updated_at = ?
      WHERE id = ? AND status = 'FAILED'
    `,
    [now, outboxId]
  );
  return pushOutbox(db, baseUrl);
}

// ---------------------------------------------------------------------------
// 3. Two-Phase Pull & Device Delivery Receipt (`delivered_at` ONLY)
// ---------------------------------------------------------------------------

/**
 * Pulls open corrections (`GET /enumerator/corrections`), persists every record
 * durably to SQLite FIRST, and ONLY THEN calls `POST /submissions/:id/delivered`
 * for items in `REVISION_REQUESTED`.
 *
 * Strictly sets `delivered_at` while leaving `acknowledged_at = null`.
 * Never calls `/acknowledge` automatically.
 */
export async function pullCorrectionsAndMarkDelivered(
  db: SqliteDb,
  baseUrl: string,
  enumeratorId: string
): Promise<PullCorrectionsSummary> {
  const summary: PullCorrectionsSummary = {
    fetched: 0,
    markedDelivered: 0,
    queuedDeliveryRetry: 0,
  };

  const remoteCorrections = await fetchEnumeratorCorrectionsApi(
    baseUrl,
    enumeratorId
  );
  summary.fetched = remoteCorrections.length;

  for (const remote of remoteCorrections) {
    // Check if there are pending local outbox items or an unresolved conflict
    const pendingLocal = await db.getFirstAsync<{ id: number }>(
      "SELECT id FROM outbox_queue WHERE submission_id = ?",
      [remote.submission_id]
    );

    if (pendingLocal) {
      // Do not clobber local offline acknowledge/resubmit state or conflict draft
      continue;
    }

    // Step 1: Durable local write to SQLite BEFORE calling /delivered
    await upsertFromServerSubmission(db, remote, { clearConflict: false });

    // Step 2: Explicitly confirm device delivery ONLY if server is in REVISION_REQUESTED
    if (remote.status === "REVISION_REQUESTED") {
      const deliveredAt = new Date().toISOString();
      const deliverReq: MarkDeliveredRequest = {
        submission_id: remote.submission_id,
        delivered_at: deliveredAt,
      };

      try {
        const deliveredSubmission = await markDeliveredApi(baseUrl, deliverReq);
        await upsertFromServerSubmission(db, deliveredSubmission, {
          clearConflict: false,
        });
        summary.markedDelivered += 1;
      } catch {
        // Persisted locally; enqueue MARK_DELIVERED so delivery receipt retries safely
        const now = new Date().toISOString();
        await db.runAsync(
          `
            UPDATE local_submissions
            SET status = 'DELIVERED_TO_DEVICE',
                delivered_at = ?,
                acknowledged_at = NULL,
                updated_at = ?
            WHERE submission_id = ?
          `,
          [deliveredAt, now, remote.submission_id]
        );
        await db.runAsync(
          `
            INSERT INTO outbox_queue (
              submission_id,
              operation,
              idempotency_key,
              payload_json,
              attempts,
              status,
              last_error,
              created_at,
              updated_at
            )
            VALUES (?, 'MARK_DELIVERED', ?, ?, 0, 'PENDING', NULL, ?, ?)
          `,
          [
            remote.submission_id,
            `delivered-${remote.submission_id}-rev${remote.current_revision}`,
            JSON.stringify(deliverReq),
            now,
            now,
          ]
        );
        summary.queuedDeliveryRetry += 1;
      }
    }
  }

  return summary;
}

// ---------------------------------------------------------------------------
// 4. Explicit Enumerator Acknowledgment (`acknowledged_at`)
// ---------------------------------------------------------------------------

export async function acknowledgeCorrection(
  db: SqliteDb,
  baseUrl: string,
  submissionId: string,
  enumeratorId: string,
  options: { isOnline: boolean }
): Promise<{
  submission: LocalSubmissionRecord;
  pushSummary?: PushOutboxSummary;
}> {
  const existing = await getLocalSubmission(db, submissionId);
  if (!existing) {
    throw new Error(`Local submission ${submissionId} not found.`);
  }

  if (existing.status === "ACKNOWLEDGED_BY_ENUMERATOR") {
    return { submission: existing };
  }

  if (!canTransitionStatus(existing.status, "ACKNOWLEDGED_BY_ENUMERATOR")) {
    throw new Error(
      `Cannot acknowledge submission in status ${existing.status}. It must be DELIVERED_TO_DEVICE first.`
    );
  }

  if (!existing.delivered_at) {
    throw new Error("Cannot acknowledge submission before delivered_at is set.");
  }

  // Ensure monotonic chronological order: acknowledged_at >= delivered_at
  const nowMs = Date.now();
  const deliveredMs = Date.parse(existing.delivered_at);
  const acknowledgedAt = new Date(
    Number.isNaN(deliveredMs) ? nowMs : Math.max(nowMs, deliveredMs)
  ).toISOString();

  const ackReq: AcknowledgeCorrectionRequest = {
    submission_id: submissionId,
    enumerator_id: enumeratorId,
    acknowledged_at: acknowledgedAt,
  };

  await db.runAsync(
    `
      UPDATE local_submissions
      SET status = 'ACKNOWLEDGED_BY_ENUMERATOR',
          acknowledged_at = ?,
          updated_at = ?
      WHERE submission_id = ?
    `,
    [acknowledgedAt, acknowledgedAt, submissionId]
  );

  const existingAckQueue = await db.getFirstAsync<{ id: number }>(
    `
      SELECT id FROM outbox_queue
      WHERE submission_id = ? AND operation = 'ACKNOWLEDGE'
    `,
    [submissionId]
  );

  if (!existingAckQueue) {
    await db.runAsync(
      `
        INSERT INTO outbox_queue (
          submission_id,
          operation,
          idempotency_key,
          payload_json,
          attempts,
          status,
          last_error,
          created_at,
          updated_at
        )
        VALUES (?, 'ACKNOWLEDGE', ?, ?, 0, 'PENDING', NULL, ?, ?)
      `,
      [
        submissionId,
        `ack-${submissionId}-rev${existing.current_revision}`,
        JSON.stringify(ackReq),
        acknowledgedAt,
        acknowledgedAt,
      ]
    );
  }

  let pushSummary: PushOutboxSummary | undefined;
  if (options.isOnline) {
    pushSummary = await pushOutbox(db, baseUrl);
  }

  const updated = (await getLocalSubmission(db, submissionId))!;
  return { submission: updated, pushSummary };
}

// ---------------------------------------------------------------------------
// 5. Edit & Append-Only Resubmit (`base_revision` + unique `idempotency_key`)
// ---------------------------------------------------------------------------

export async function queueResubmission(
  db: SqliteDb,
  baseUrl: string,
  submissionId: string,
  updatedAnswers: SubmissionAnswers,
  options: { isOnline: boolean; forceBaseRevision?: number }
): Promise<{
  submission: LocalSubmissionRecord;
  pushSummary?: PushOutboxSummary;
}> {
  const existing = await getLocalSubmission(db, submissionId);
  if (!existing) {
    throw new Error(`Local submission ${submissionId} not found.`);
  }

  if (!canTransitionStatus(existing.status, "REVISED_SUBMITTED")) {
    throw new Error(
      `Cannot resubmit from status ${existing.status}. Enumerator must acknowledge the correction first.`
    );
  }

  const now = new Date().toISOString();
  const baseRevision = options.forceBaseRevision ?? existing.current_revision;
  const resubmitKey = `resubmit-${Crypto.randomUUID()}`;

  const resubmitReq: ResubmitRevisionRequest = {
    submission_id: submissionId,
    base_revision: baseRevision,
    idempotency_key: resubmitKey,
    answers: updatedAnswers,
    submitted_at: now,
  };

  // Persist locally edited answers (leaving prior append-only revisions untouched)
  await db.runAsync(
    `
      UPDATE local_submissions
      SET answers_json = ?,
          conflict_json = NULL,
          updated_at = ?
      WHERE submission_id = ?
    `,
    [JSON.stringify(updatedAnswers), now, submissionId]
  );

  // Replace any prior conflicted/pending RESUBMIT for this submission with the fresh edit
  await db.runAsync(
    `
      DELETE FROM outbox_queue
      WHERE submission_id = ? AND operation = 'RESUBMIT'
    `,
    [submissionId]
  );

  await db.runAsync(
    `
      INSERT INTO outbox_queue (
        submission_id,
        operation,
        idempotency_key,
        payload_json,
        attempts,
        status,
        last_error,
        created_at,
        updated_at
      )
      VALUES (?, 'RESUBMIT', ?, ?, 0, 'PENDING', NULL, ?, ?)
    `,
    [
      submissionId,
      resubmitKey,
      JSON.stringify(resubmitReq),
      now,
      now,
    ]
  );

  let pushSummary: PushOutboxSummary | undefined;
  if (options.isOnline) {
    pushSummary = await pushOutbox(db, baseUrl);
  }

  const updated = (await getLocalSubmission(db, submissionId))!;
  return { submission: updated, pushSummary };
}

// ---------------------------------------------------------------------------
// 6. Conflict Recovery & Full Sync
// ---------------------------------------------------------------------------

export async function reloadSubmissionFromServer(
  db: SqliteDb,
  baseUrl: string,
  submissionId: string
): Promise<LocalSubmissionRecord> {
  const remote = await fetchSubmissionByIdApi(baseUrl, submissionId);
  await db.runAsync("DELETE FROM outbox_queue WHERE submission_id = ?", [
    submissionId,
  ]);
  await upsertFromServerSubmission(db, remote, {
    preserveLocalAnswers: false,
    clearConflict: true,
  });
  return (await getLocalSubmission(db, submissionId))!;
}

export async function syncAll(
  db: SqliteDb,
  baseUrl: string,
  enumeratorId: string
): Promise<SyncAllSummary> {
  const push = await pushOutbox(db, baseUrl);
  const pull = await pullCorrectionsAndMarkDelivered(db, baseUrl, enumeratorId);
  return { push, pull };
}
