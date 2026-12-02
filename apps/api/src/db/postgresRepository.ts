import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Pool, type PoolClient } from "pg";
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
} from "../services/submissionDomain.js";
import type {
  RevisionCycleRecord,
  SubmissionFilter,
  SubmissionRepository,
} from "./repository.js";

interface DbSubmissionRow {
  submission_id: string;
  form_id: string;
  enumerator_id: string;
  status: SubmissionStatus;
  current_revision: number;
  delivered_at: Date | string | null;
  acknowledged_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface DbRevisionRow {
  submission_id: string;
  revision_number: number;
  answers: SubmissionAnswers;
  submitted_at: Date | string;
  idempotency_key: string | null;
  reviewer_id: string | null;
  review_note: string | null;
}

interface DbIdempotencyRow {
  payload_hash: string;
  result_revision: number;
}

interface DbCycleRow {
  submission_id: string;
  flagged_revision: number;
  reviewer_id: string;
  review_note: string;
  requested_at: Date | string;
  delivered_at: Date | string | null;
  acknowledged_at: Date | string | null;
}

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toNullableIsoString(value: Date | string | null): string | null {
  return value === null ? null : toIsoString(value);
}

export async function runN1Migrations(pool: Pool): Promise<void> {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidatePaths = [
    path.resolve(currentDir, "migrations", "001_n1_submissions.sql"),
    path.resolve(
      currentDir,
      "..",
      "..",
      "src",
      "db",
      "migrations",
      "001_n1_submissions.sql"
    ),
  ];

  let sql: string | undefined;
  let lastError: unknown;
  for (const candidate of candidatePaths) {
    try {
      sql = await readFile(candidate, "utf8");
      break;
    } catch (error) {
      lastError = error;
    }
  }

  if (sql === undefined) {
    throw lastError;
  }

  await pool.query(sql);
}

export class PostgresSubmissionRepository implements SubmissionRepository {
  private readonly pool: Pool;

  constructor(databaseUrl: string) {
    this.pool = new Pool({ connectionString: databaseUrl });
  }

  async migrate(): Promise<void> {
    await runN1Migrations(this.pool);
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  private async withTransaction<T>(
    fn: (client: PoolClient) => Promise<T>
  ): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  private async hydrateSubmission(
    client: PoolClient | Pool,
    submissionRow: DbSubmissionRow
  ): Promise<Submission> {
    const revResult = await client.query<DbRevisionRow>(
      `
        SELECT
          r.submission_id,
          r.revision_number,
          r.answers,
          r.submitted_at,
          r.idempotency_key,
          c.reviewer_id,
          c.review_note
        FROM submission_revisions r
        LEFT JOIN revision_cycles c
          ON c.submission_id = r.submission_id
         AND c.flagged_revision = r.revision_number
        WHERE r.submission_id = $1
        ORDER BY r.revision_number ASC
      `,
      [submissionRow.submission_id]
    );

    const revisions: SubmissionRevision[] = revResult.rows.map((row) => ({
      revision_number: row.revision_number,
      answers: row.answers,
      submitted_at: toIsoString(row.submitted_at),
      ...(row.idempotency_key !== null
        ? { idempotency_key: row.idempotency_key }
        : {}),
      ...(row.reviewer_id !== null ? { reviewer_id: row.reviewer_id } : {}),
      ...(row.review_note !== null ? { review_note: row.review_note } : {}),
    }));

    return assertValidSubmissionContract({
      submission_id: submissionRow.submission_id,
      form_id: submissionRow.form_id,
      enumerator_id: submissionRow.enumerator_id,
      status: submissionRow.status,
      current_revision: submissionRow.current_revision,
      revisions,
      delivered_at: toNullableIsoString(submissionRow.delivered_at),
      acknowledged_at: toNullableIsoString(submissionRow.acknowledged_at),
      created_at: toIsoString(submissionRow.created_at),
      updated_at: toIsoString(submissionRow.updated_at),
    });
  }

  private async lockSubmissionRow(
    client: PoolClient,
    submissionId: string
  ): Promise<DbSubmissionRow> {
    const res = await client.query<DbSubmissionRow>(
      `SELECT * FROM submissions WHERE submission_id = $1 FOR UPDATE`,
      [submissionId]
    );
    if (res.rows.length === 0) {
      throw notFoundError(submissionId);
    }
    return res.rows[0];
  }

  async syncSubmission(
    req: SyncSubmissionRequest
  ): Promise<SyncSubmissionResponse> {
    const payloadHash = hashInitialSyncPayload(req);

    return this.withTransaction(async (client) => {
      const now = new Date().toISOString();

      // Atomic insert avoids race between two simultaneous initial syncs
      const inserted = await client.query<DbSubmissionRow>(
        `
          INSERT INTO submissions (
            submission_id,
            form_id,
            enumerator_id,
            status,
            current_revision,
            delivered_at,
            acknowledged_at,
            created_at,
            updated_at
          )
          VALUES ($1, $2, $3, 'SYNCED', 1, NULL, NULL, $4, $4)
          ON CONFLICT (submission_id) DO NOTHING
          RETURNING *
        `,
        [req.submission_id, req.form_id, req.enumerator_id, now]
      );

      if (inserted.rows.length === 0) {
        // Row already exists — lock and check idempotency key + payload hash
        const existingRow = await this.lockSubmissionRow(
          client,
          req.submission_id
        );
        const idemRes = await client.query<DbIdempotencyRow>(
          `
            SELECT payload_hash, result_revision
            FROM idempotency_keys
            WHERE submission_id = $1
              AND operation = 'INITIAL_SYNC'
              AND idempotency_key = $2
          `,
          [req.submission_id, req.idempotency_key]
        );

        if (idemRes.rows.length === 0) {
          throw duplicateSubmissionIdError(req.submission_id);
        }

        if (idemRes.rows[0].payload_hash !== payloadHash) {
          throw idempotencyConflictError(
            req.submission_id,
            "INITIAL_SYNC",
            req.idempotency_key
          );
        }

        return {
          submission: await this.hydrateSubmission(client, existingRow),
          idempotent_replay: true,
        };
      }

      // Strictly insert-only revision_number = 1
      await client.query(
        `
          INSERT INTO submission_revisions (
            submission_id,
            revision_number,
            answers,
            submitted_at,
            idempotency_key
          )
          VALUES ($1, 1, $2::jsonb, $3, $4)
        `,
        [
          req.submission_id,
          JSON.stringify(req.answers),
          req.submitted_at,
          req.idempotency_key,
        ]
      );

      await client.query(
        `
          INSERT INTO idempotency_keys (
            submission_id,
            operation,
            idempotency_key,
            payload_hash,
            result_revision,
            created_at
          )
          VALUES ($1, 'INITIAL_SYNC', $2, $3, 1, $4)
        `,
        [req.submission_id, req.idempotency_key, payloadHash, now]
      );

      return {
        submission: await this.hydrateSubmission(client, inserted.rows[0]),
        idempotent_replay: false,
      };
    });
  }

  async listSubmissions(filter?: SubmissionFilter): Promise<Submission[]> {
    const conditions: string[] = [];
    const values: unknown[] = [];

    if (filter?.status) {
      values.push(filter.status);
      conditions.push(`status = $${values.length}`);
    }
    if (filter?.enumerator_id) {
      values.push(filter.enumerator_id);
      conditions.push(`enumerator_id = $${values.length}`);
    }

    const whereClause =
      conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

    const res = await this.pool.query<DbSubmissionRow>(
      `SELECT * FROM submissions ${whereClause} ORDER BY updated_at DESC`,
      values
    );

    return Promise.all(
      res.rows.map((row) => this.hydrateSubmission(this.pool, row))
    );
  }

  async getSubmissionById(submissionId: string): Promise<Submission | null> {
    const res = await this.pool.query<DbSubmissionRow>(
      `SELECT * FROM submissions WHERE submission_id = $1`,
      [submissionId]
    );
    if (res.rows.length === 0) {
      return null;
    }
    return this.hydrateSubmission(this.pool, res.rows[0]);
  }

  async requestRevision(req: RequestRevisionRequest): Promise<Submission> {
    return this.withTransaction(async (client) => {
      const row = await this.lockSubmissionRow(client, req.submission_id);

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

      await client.query(
        `
          INSERT INTO revision_cycles (
            submission_id,
            flagged_revision,
            reviewer_id,
            review_note,
            requested_at,
            delivered_at,
            acknowledged_at
          )
          VALUES ($1, $2, $3, $4, $5, NULL, NULL)
        `,
        [
          req.submission_id,
          row.current_revision,
          req.reviewer_id,
          req.review_note,
          now,
        ]
      );

      const updated = await client.query<DbSubmissionRow>(
        `
          UPDATE submissions
          SET status = 'REVISION_REQUESTED',
              delivered_at = NULL,
              acknowledged_at = NULL,
              updated_at = $2
          WHERE submission_id = $1
          RETURNING *
        `,
        [req.submission_id, now]
      );

      return this.hydrateSubmission(client, updated.rows[0]);
    });
  }

  async listEnumeratorCorrections(enumeratorId: string): Promise<Submission[]> {
    // Pure read-only query — never modifies status or delivered_at
    const res = await this.pool.query<DbSubmissionRow>(
      `
        SELECT *
        FROM submissions
        WHERE enumerator_id = $1
          AND status = ANY($2::text[])
        ORDER BY updated_at DESC
      `,
      [enumeratorId, OPEN_CORRECTION_STATUSES]
    );

    return Promise.all(
      res.rows.map((row) => this.hydrateSubmission(this.pool, row))
    );
  }

  async markDelivered(req: MarkDeliveredRequest): Promise<Submission> {
    return this.withTransaction(async (client) => {
      const row = await this.lockSubmissionRow(client, req.submission_id);

      // Strict same-state idempotent no-op preserving original delivered_at
      if (row.status === "DELIVERED_TO_DEVICE") {
        return this.hydrateSubmission(client, row);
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

      await client.query(
        `
          UPDATE revision_cycles
          SET delivered_at = $3
          WHERE submission_id = $1
            AND flagged_revision = $2
        `,
        [req.submission_id, row.current_revision, deliveredAt]
      );

      const updated = await client.query<DbSubmissionRow>(
        `
          UPDATE submissions
          SET status = 'DELIVERED_TO_DEVICE',
              delivered_at = $2,
              acknowledged_at = NULL,
              updated_at = $2
          WHERE submission_id = $1
          RETURNING *
        `,
        [req.submission_id, deliveredAt]
      );

      return this.hydrateSubmission(client, updated.rows[0]);
    });
  }

  async acknowledgeCorrection(
    req: AcknowledgeCorrectionRequest
  ): Promise<Submission> {
    return this.withTransaction(async (client) => {
      const row = await this.lockSubmissionRow(client, req.submission_id);

      if (row.enumerator_id !== req.enumerator_id) {
        throw forbiddenEnumeratorError(req.submission_id, req.enumerator_id);
      }

      // Strict same-state idempotent no-op preserving original timestamps
      if (row.status === "ACKNOWLEDGED_BY_ENUMERATOR") {
        return this.hydrateSubmission(client, row);
      }

      const transition = validateStatusTransition(
        row.status,
        "ACKNOWLEDGED_BY_ENUMERATOR",
        req.submission_id
      );
      if (!transition.ok) {
        throw new ApiError(transition.error);
      }

      const deliveredAt = toNullableIsoString(row.delivered_at);
      if (deliveredAt === null) {
        throw new ApiError({
          code: "INVALID_STATE_TRANSITION",
          status: 409,
          submission_id: req.submission_id,
          from: row.status,
          to: "ACKNOWLEDGED_BY_ENUMERATOR",
          allowed_next: [],
          message:
            "Cannot acknowledge submission before delivered_at is recorded.",
        });
      }

      const acknowledgedAt = resolveIsoTimestamp(req.acknowledged_at);
      assertChronologicalAck(req.submission_id, deliveredAt, acknowledgedAt);

      await client.query(
        `
          UPDATE revision_cycles
          SET acknowledged_at = $3
          WHERE submission_id = $1
            AND flagged_revision = $2
        `,
        [req.submission_id, row.current_revision, acknowledgedAt]
      );

      const updated = await client.query<DbSubmissionRow>(
        `
          UPDATE submissions
          SET status = 'ACKNOWLEDGED_BY_ENUMERATOR',
              acknowledged_at = $2,
              updated_at = $2
          WHERE submission_id = $1
          RETURNING *
        `,
        [req.submission_id, acknowledgedAt]
      );

      return this.hydrateSubmission(client, updated.rows[0]);
    });
  }

  async resubmitRevision(
    req: ResubmitRevisionRequest
  ): Promise<ResubmitRevisionResponse> {
    const payloadHash = hashResubmitPayload(req);

    return this.withTransaction(async (client) => {
      const row = await this.lockSubmissionRow(client, req.submission_id);

      // 1. Check idempotency_key FIRST (before base_revision conflict check)
      const idemRes = await client.query<DbIdempotencyRow>(
        `
          SELECT payload_hash, result_revision
          FROM idempotency_keys
          WHERE submission_id = $1
            AND operation = 'RESUBMIT'
            AND idempotency_key = $2
        `,
        [req.submission_id, req.idempotency_key]
      );

      if (idemRes.rows.length > 0) {
        if (idemRes.rows[0].payload_hash !== payloadHash) {
          throw idempotencyConflictError(
            req.submission_id,
            "RESUBMIT",
            req.idempotency_key
          );
        }
        return {
          submission: await this.hydrateSubmission(client, row),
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

      // 3. Validate ACKNOWLEDGED_BY_ENUMERATOR -> REVISED_SUBMITTED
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

      // 4. Strictly insert-only append to submission_revisions
      await client.query(
        `
          INSERT INTO submission_revisions (
            submission_id,
            revision_number,
            answers,
            submitted_at,
            idempotency_key
          )
          VALUES ($1, $2, $3::jsonb, $4, $5)
        `,
        [
          req.submission_id,
          nextRevision,
          JSON.stringify(req.answers),
          submittedAt,
          req.idempotency_key,
        ]
      );

      const updated = await client.query<DbSubmissionRow>(
        `
          UPDATE submissions
          SET status = 'REVISED_SUBMITTED',
              current_revision = $2,
              updated_at = $3
          WHERE submission_id = $1
          RETURNING *
        `,
        [req.submission_id, nextRevision, submittedAt]
      );

      await client.query(
        `
          INSERT INTO idempotency_keys (
            submission_id,
            operation,
            idempotency_key,
            payload_hash,
            result_revision,
            created_at
          )
          VALUES ($1, 'RESUBMIT', $2, $3, $4, NOW())
        `,
        [req.submission_id, req.idempotency_key, payloadHash, nextRevision]
      );

      return {
        submission: await this.hydrateSubmission(client, updated.rows[0]),
        idempotent_replay: false,
      };
    });
  }

  async getRevisionCycles(submissionId: string): Promise<RevisionCycleRecord[]> {
    const res = await this.pool.query<DbCycleRow>(
      `
        SELECT
          submission_id,
          flagged_revision,
          reviewer_id,
          review_note,
          requested_at,
          delivered_at,
          acknowledged_at
        FROM revision_cycles
        WHERE submission_id = $1
        ORDER BY flagged_revision ASC
      `,
      [submissionId]
    );

    return res.rows.map((row) => ({
      submission_id: row.submission_id,
      flagged_revision: row.flagged_revision,
      reviewer_id: row.reviewer_id,
      review_note: row.review_note,
      requested_at: toIsoString(row.requested_at),
      delivered_at: toNullableIsoString(row.delivered_at),
      acknowledged_at: toNullableIsoString(row.acknowledged_at),
    }));
  }
}
