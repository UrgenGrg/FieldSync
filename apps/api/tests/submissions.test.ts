import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import {
  InvalidStateTransitionErrorSchema,
  RevisionConflictErrorSchema,
  ResubmitRevisionResponseSchema,
  SubmissionSchema,
  SyncSubmissionResponseSchema,
} from "@fieldsync/contracts";
import { createApp } from "../src/app.js";
import { InMemorySubmissionRepository } from "../src/db/inMemoryRepository.js";

const SUB_ID_1 = "550e8400-e29b-41d4-a716-446655440001";
const SUB_ID_2 = "550e8400-e29b-41d4-a716-446655440002";

function makeSyncPayload(overrides: Record<string, unknown> = {}) {
  return {
    submission_id: SUB_ID_1,
    idempotency_key: "sync-key-1",
    form_id: "household-v1",
    enumerator_id: "enum-1",
    answers: { household_size: 4, village: "Patan" },
    submitted_at: "2026-12-03T00:00:00.000Z",
    ...overrides,
  };
}

describe("FieldSync API — N1 Core Sync & Correction Vertical Slice", () => {
  let repo: InMemorySubmissionRepository;
  let app: ReturnType<typeof createApp>["app"];

  beforeEach(() => {
    repo = new InMemorySubmissionRepository();
    app = createApp(repo).app;
  });

  it("executes the full N1 lifecycle end-to-end including multi-cycle revisions without mutating prior revisions", async () => {
    // 1. Initial offline-to-server sync -> 201 SYNCED (rev_1)
    const syncRes = await request(app)
      .post("/submissions")
      .send(makeSyncPayload());
    expect(syncRes.status).toBe(201);
    const parsedSync = SyncSubmissionResponseSchema.parse(syncRes.body);
    expect(parsedSync.idempotent_replay).toBe(false);
    expect(parsedSync.submission.status).toBe("SYNCED");
    expect(parsedSync.submission.current_revision).toBe(1);
    expect(parsedSync.submission.delivered_at).toBeNull();
    expect(parsedSync.submission.acknowledged_at).toBeNull();

    // 2. Supervisor requests revision -> REVISION_REQUESTED
    const revReqRes = await request(app)
      .post(`/submissions/${SUB_ID_1}/request-revision`)
      .send({
        expected_revision: 1,
        reviewer_id: "sup-1",
        review_note: "Please confirm household_size",
      });
    expect(revReqRes.status).toBe(200);
    const afterFlag = SubmissionSchema.parse(revReqRes.body.submission);
    expect(afterFlag.status).toBe("REVISION_REQUESTED");
    expect(afterFlag.delivered_at).toBeNull();
    expect(afterFlag.acknowledged_at).toBeNull();
    expect(afterFlag.revisions[0].reviewer_id).toBe("sup-1");
    expect(afterFlag.revisions[0].review_note).toBe(
      "Please confirm household_size"
    );

    // 3. GET /enumerator/corrections is strictly read-only (does NOT stamp delivered_at)
    const pullRes = await request(app).get(
      "/enumerator/corrections?enumerator_id=enum-1"
    );
    expect(pullRes.status).toBe(200);
    expect(pullRes.body.corrections).toHaveLength(1);
    expect(pullRes.body.corrections[0].status).toBe("REVISION_REQUESTED");
    expect(pullRes.body.corrections[0].delivered_at).toBeNull();
    expect(pullRes.body.corrections[0].acknowledged_at).toBeNull();

    // Verify DB state stayed unchanged after GET
    const getAfterPull = await request(app).get(`/submissions/${SUB_ID_1}`);
    expect(getAfterPull.status).toBe(200);
    expect(getAfterPull.body.submission.status).toBe("REVISION_REQUESTED");
    expect(getAfterPull.body.submission.delivered_at).toBeNull();

    // 4. Mobile confirms local persistence -> POST /delivered (sets delivered_at ONLY)
    const deliveredAt1 = "2026-12-03T00:05:00.000Z";
    const delivRes = await request(app)
      .post(`/submissions/${SUB_ID_1}/delivered`)
      .send({ delivered_at: deliveredAt1 });
    expect(delivRes.status).toBe(200);
    const afterDelivered = SubmissionSchema.parse(delivRes.body.submission);
    expect(afterDelivered.status).toBe("DELIVERED_TO_DEVICE");
    expect(afterDelivered.delivered_at).toBe(deliveredAt1);
    expect(afterDelivered.acknowledged_at).toBeNull();

    // 5. Enumerator explicitly opens/acknowledges -> POST /acknowledge
    const ackAt1 = "2026-12-03T00:10:00.000Z";
    const ackRes = await request(app)
      .post(`/submissions/${SUB_ID_1}/acknowledge`)
      .send({ enumerator_id: "enum-1", acknowledged_at: ackAt1 });
    expect(ackRes.status).toBe(200);
    const afterAck = SubmissionSchema.parse(ackRes.body.submission);
    expect(afterAck.status).toBe("ACKNOWLEDGED_BY_ENUMERATOR");
    expect(afterAck.delivered_at).toBe(deliveredAt1);
    expect(afterAck.acknowledged_at).toBe(ackAt1);

    // 6. Enumerator resubmits -> appends rev_2 without mutating rev_1
    const resubmitRes = await request(app)
      .post(`/submissions/${SUB_ID_1}/resubmit`)
      .send({
        base_revision: 1,
        idempotency_key: "resubmit-key-1",
        answers: { household_size: 5, village: "Patan" },
        submitted_at: "2026-12-03T00:15:00.000Z",
      });
    expect(resubmitRes.status).toBe(200);
    const parsedResubmit = ResubmitRevisionResponseSchema.parse(
      resubmitRes.body
    );
    expect(parsedResubmit.idempotent_replay).toBe(false);
    expect(parsedResubmit.submission.status).toBe("REVISED_SUBMITTED");
    expect(parsedResubmit.submission.current_revision).toBe(2);
    expect(parsedResubmit.submission.revisions).toHaveLength(2);
    expect(parsedResubmit.submission.revisions[0].answers).toEqual({
      household_size: 4,
      village: "Patan",
    });
    expect(parsedResubmit.submission.revisions[1].answers).toEqual({
      household_size: 5,
      village: "Patan",
    });

    // 7. Second revision cycle resets active timestamps while preserving cycle 1 history
    const cycle2Flag = await request(app)
      .post(`/submissions/${SUB_ID_1}/request-revision`)
      .send({
        expected_revision: 2,
        reviewer_id: "sup-2",
        review_note: "Verify village spelling",
      });
    expect(cycle2Flag.status).toBe(200);
    const afterCycle2Flag = SubmissionSchema.parse(cycle2Flag.body.submission);
    expect(afterCycle2Flag.status).toBe("REVISION_REQUESTED");
    expect(afterCycle2Flag.delivered_at).toBeNull();
    expect(afterCycle2Flag.acknowledged_at).toBeNull();
    expect(afterCycle2Flag.revisions[1].reviewer_id).toBe("sup-2");
    expect(afterCycle2Flag.revisions[1].review_note).toBe(
      "Verify village spelling"
    );

    // Cycle 1 timestamps remain preserved in revision_cycles
    const cycles = await repo.getRevisionCycles(SUB_ID_1);
    expect(cycles).toHaveLength(2);
    expect(cycles[0].flagged_revision).toBe(1);
    expect(cycles[0].delivered_at).toBe(deliveredAt1);
    expect(cycles[0].acknowledged_at).toBe(ackAt1);
    expect(cycles[1].flagged_revision).toBe(2);
    expect(cycles[1].delivered_at).toBeNull();
    expect(cycles[1].acknowledged_at).toBeNull();
  });

  it("handles initial sync idempotency replay, payload hash conflict, and duplicate submission_id", async () => {
    const first = await request(app)
      .post("/submissions")
      .send(makeSyncPayload());
    expect(first.status).toBe(201);
    expect(first.body.idempotent_replay).toBe(false);

    // Same key + same payload (even with different object key order) -> 200 idempotent_replay: true
    const replay = await request(app)
      .post("/submissions")
      .send(
        makeSyncPayload({
          answers: { village: "Patan", household_size: 4 },
        })
      );
    expect(replay.status).toBe(200);
    expect(replay.body.idempotent_replay).toBe(true);
    expect(replay.body.submission.current_revision).toBe(1);

    // Same key + mutated payload -> 409 IDEMPOTENCY_KEY_CONFLICT
    const mutated = await request(app)
      .post("/submissions")
      .send(
        makeSyncPayload({
          answers: { household_size: 99, village: "Patan" },
        })
      );
    expect(mutated.status).toBe(409);
    expect(mutated.body.code).toBe("IDEMPOTENCY_KEY_CONFLICT");

    // Existing submission_id + different idempotency_key -> 409 DUPLICATE_SUBMISSION_ID
    const duplicateId = await request(app)
      .post("/submissions")
      .send(makeSyncPayload({ idempotency_key: "different-key" }));
    expect(duplicateId.status).toBe(409);
    expect(duplicateId.body.code).toBe("DUPLICATE_SUBMISSION_ID");
  });

  it("enforces resubmission idempotency BEFORE base_revision conflict check and returns 409 RevisionConflictError on stale base_revision", async () => {
    await request(app).post("/submissions").send(makeSyncPayload());
    await request(app)
      .post(`/submissions/${SUB_ID_1}/request-revision`)
      .send({
        expected_revision: 1,
        reviewer_id: "sup-1",
        review_note: "Fix count",
      });
    await request(app)
      .post(`/submissions/${SUB_ID_1}/delivered`)
      .send({ delivered_at: "2026-12-03T00:05:00.000Z" });
    await request(app)
      .post(`/submissions/${SUB_ID_1}/acknowledge`)
      .send({
        enumerator_id: "enum-1",
        acknowledged_at: "2026-12-03T00:06:00.000Z",
      });

    const resubmitBody = {
      base_revision: 1,
      idempotency_key: "resub-1",
      answers: { household_size: 6, village: "Patan" },
      submitted_at: "2026-12-03T00:07:00.000Z",
    };

    const first = await request(app)
      .post(`/submissions/${SUB_ID_1}/resubmit`)
      .send(resubmitBody);
    expect(first.status).toBe(200);
    expect(first.body.idempotent_replay).toBe(false);
    expect(first.body.submission.current_revision).toBe(2);

    // Exact retry after current_revision incremented to 2 -> 200 idempotent_replay: true (NOT 409!)
    const retry = await request(app)
      .post(`/submissions/${SUB_ID_1}/resubmit`)
      .send(resubmitBody);
    expect(retry.status).toBe(200);
    expect(retry.body.idempotent_replay).toBe(true);
    expect(retry.body.submission.current_revision).toBe(2);

    // Same idempotency_key + mutated payload -> 409 IDEMPOTENCY_KEY_CONFLICT
    const keyMismatch = await request(app)
      .post(`/submissions/${SUB_ID_1}/resubmit`)
      .send({
        ...resubmitBody,
        answers: { household_size: 999, village: "Patan" },
      });
    expect(keyMismatch.status).toBe(409);
    expect(keyMismatch.body.code).toBe("IDEMPOTENCY_KEY_CONFLICT");

    // New idempotency_key with stale base_revision: 1 when actual is 2 -> 409 RevisionConflictError
    const staleBase = await request(app)
      .post(`/submissions/${SUB_ID_1}/resubmit`)
      .send({
        base_revision: 1,
        idempotency_key: "resub-stale-new-key",
        answers: { household_size: 7, village: "Patan" },
      });
    expect(staleBase.status).toBe(409);
    const parsedConflict = RevisionConflictErrorSchema.parse(staleBase.body);
    expect(parsedConflict.expected_revision).toBe(1);
    expect(parsedConflict.actual_revision).toBe(2);
  });

  it("rejects state skips, enforces same-state idempotency on /delivered and /acknowledge, and rejects late /delivered", async () => {
    await request(app).post("/submissions").send(makeSyncPayload());

    // Supervisor stale expected_revision -> 409 RevisionConflictError
    const badExpected = await request(app)
      .post(`/submissions/${SUB_ID_1}/request-revision`)
      .send({
        expected_revision: 2,
        reviewer_id: "sup-1",
        review_note: "Stale check",
      });
    expect(badExpected.status).toBe(409);
    expect(RevisionConflictErrorSchema.parse(badExpected.body).actual_revision).toBe(
      1
    );

    await request(app)
      .post(`/submissions/${SUB_ID_1}/request-revision`)
      .send({
        expected_revision: 1,
        reviewer_id: "sup-1",
        review_note: "Needs correction",
      });

    // Cannot skip DELIVERED_TO_DEVICE -> 409 INVALID_STATE_TRANSITION
    const skipDelivery = await request(app)
      .post(`/submissions/${SUB_ID_1}/acknowledge`)
      .send({ enumerator_id: "enum-1" });
    expect(skipDelivery.status).toBe(409);
    const parsedSkip = InvalidStateTransitionErrorSchema.parse(
      skipDelivery.body
    );
    expect(parsedSkip.from).toBe("REVISION_REQUESTED");
    expect(parsedSkip.to).toBe("ACKNOWLEDGED_BY_ENUMERATOR");

    // Mark delivered
    const firstDelivAt = "2026-12-03T00:05:00.000Z";
    const deliv1 = await request(app)
      .post(`/submissions/${SUB_ID_1}/delivered`)
      .send({ delivered_at: firstDelivAt });
    expect(deliv1.status).toBe(200);
    expect(deliv1.body.submission.delivered_at).toBe(firstDelivAt);
    expect(deliv1.body.submission.acknowledged_at).toBeNull();

    // Same-state retry on /delivered -> 200 preserving original delivered_at
    const deliv2 = await request(app)
      .post(`/submissions/${SUB_ID_1}/delivered`)
      .send({ delivered_at: "2026-12-03T00:09:00.000Z" });
    expect(deliv2.status).toBe(200);
    expect(deliv2.body.submission.delivered_at).toBe(firstDelivAt);
    expect(deliv2.body.submission.acknowledged_at).toBeNull();

    // Cannot skip ACKNOWLEDGED_BY_ENUMERATOR -> 409 INVALID_STATE_TRANSITION
    const skipAck = await request(app)
      .post(`/submissions/${SUB_ID_1}/resubmit`)
      .send({
        base_revision: 1,
        idempotency_key: "resub-skip-ack",
        answers: { household_size: 5 },
      });
    expect(skipAck.status).toBe(409);
    expect(
      InvalidStateTransitionErrorSchema.parse(skipAck.body).from
    ).toBe("DELIVERED_TO_DEVICE");

    // Chronological clock-skew guard: acknowledged_at < delivered_at -> 400
    const skewedAck = await request(app)
      .post(`/submissions/${SUB_ID_1}/acknowledge`)
      .send({
        enumerator_id: "enum-1",
        acknowledged_at: "2026-12-03T00:04:59.000Z",
      });
    expect(skewedAck.status).toBe(400);
    expect(skewedAck.body.code).toBe("INVALID_TIMESTAMP_ORDER");

    // Wrong enumerator ownership -> 403 FORBIDDEN_ENUMERATOR
    const wrongEnum = await request(app)
      .post(`/submissions/${SUB_ID_1}/acknowledge`)
      .send({
        enumerator_id: "enum-other",
        acknowledged_at: "2026-12-03T00:06:00.000Z",
      });
    expect(wrongEnum.status).toBe(403);
    expect(wrongEnum.body.code).toBe("FORBIDDEN_ENUMERATOR");

    // Valid acknowledge
    const firstAckAt = "2026-12-03T00:06:00.000Z";
    const ack1 = await request(app)
      .post(`/submissions/${SUB_ID_1}/acknowledge`)
      .send({ enumerator_id: "enum-1", acknowledged_at: firstAckAt });
    expect(ack1.status).toBe(200);
    expect(ack1.body.submission.acknowledged_at).toBe(firstAckAt);

    // Same-state retry on /acknowledge -> 200 preserving original timestamps
    const ack2 = await request(app)
      .post(`/submissions/${SUB_ID_1}/acknowledge`)
      .send({
        enumerator_id: "enum-1",
        acknowledged_at: "2026-12-03T00:12:00.000Z",
      });
    expect(ack2.status).toBe(200);
    expect(ack2.body.submission.delivered_at).toBe(firstDelivAt);
    expect(ack2.body.submission.acknowledged_at).toBe(firstAckAt);

    // Late /delivered when already ACKNOWLEDGED_BY_ENUMERATOR -> 409 INVALID_STATE_TRANSITION
    const lateDeliv = await request(app)
      .post(`/submissions/${SUB_ID_1}/delivered`)
      .send({ delivered_at: "2026-12-03T00:05:30.000Z" });
    expect(lateDeliv.status).toBe(409);
    expect(lateDeliv.body.code).toBe("INVALID_STATE_TRANSITION");
  });

  it("validates query params, path-vs-body submission_id, and list filtering", async () => {
    await request(app).post("/submissions").send(makeSyncPayload());
    await request(app)
      .post("/submissions")
      .send(
        makeSyncPayload({
          submission_id: SUB_ID_2,
          idempotency_key: "sync-key-2",
          enumerator_id: "enum-2",
        })
      );

    // Missing enumerator_id on GET /enumerator/corrections -> 400
    const missingEnum = await request(app).get("/enumerator/corrections");
    expect(missingEnum.status).toBe(400);
    expect(missingEnum.body.code).toBe("VALIDATION_ERROR");

    // Path vs body submission_id mismatch -> 400 SUBMISSION_ID_MISMATCH
    const mismatch = await request(app)
      .post(`/submissions/${SUB_ID_1}/delivered`)
      .send({ submission_id: SUB_ID_2 });
    expect(mismatch.status).toBe(400);
    expect(mismatch.body.code).toBe("SUBMISSION_ID_MISMATCH");

    // GET /submissions filter by enumerator_id and status
    const filtered = await request(app).get(
      "/submissions?enumerator_id=enum-2&status=SYNCED"
    );
    expect(filtered.status).toBe(200);
    expect(filtered.body.submissions).toHaveLength(1);
    expect(filtered.body.submissions[0].submission_id).toBe(SUB_ID_2);

    // GET /submissions/:id 404 for unknown UUID v4
    const missing = await request(app).get(
      "/submissions/550e8400-e29b-41d4-a716-446655449999"
    );
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe("SUBMISSION_NOT_FOUND");
  });
});
