# FieldSync — Engineering & Agent Rules (N1 Vertical Slice)

FieldSync is an offline-first field operations sync and correction platform structured as an npm workspaces monorepo (`apps/api`, `apps/mobile`, `apps/web`, `packages/contracts`, `packages/shared`).

All shared N1 domain schemas, TypeScript types, state transition rules, and conflict helpers live in **`@fieldsync/contracts`** (`packages/contracts/src/submission.ts`) and MUST be imported as the single source of truth across `apps/api`, `apps/mobile`, and `apps/web`.

---

## 1. Strict N1 Scope Boundary

Current milestone scope is **N1: Core Sync & Correction Prototype Only**.

- **In Scope (N1):**
  - Offline-first submission capture (`DRAFT` → `QUEUED_OFFLINE`) and idempotent sync (`SYNCED`)
  - Supervisor revision requests (`REVISION_REQUESTED`)
  - Device pull delivery tracking (`DELIVERED_TO_DEVICE` / `delivered_at`)
  - Explicit enumerator acknowledgment (`ACKNOWLEDGED_BY_ENUMERATOR` / `acknowledged_at`)
  - Append-only revision resubmission (`REVISED_SUBMITTED`) with optimistic concurrency (`409 Conflict`) and idempotent retries
- **Strictly Excluded from N1 (Do NOT add):**
  - GPS / geofencing / polygon validation (**N2**)
  - Latency-aware review scoring (**N3**)
  - ML / Isolation Forest anomaly detection models
  - Peer-to-peer (P2P) device-to-device sync

---

## 2. Submission Lifecycle States & Valid Transitions

Alongside the local pre-queue `DRAFT` state, submissions progress through the **6 sync & correction lifecycle states** (7 states total in `SubmissionStatus`):

1. `DRAFT` — Local editable form on device (not yet queued for sync).
2. `QUEUED_OFFLINE` — Persisted in the mobile client's local offline outbox awaiting upload.
3. `SYNCED` — Initial revision (`rev_1`) durably stored on the server.
4. `REVISION_REQUESTED` — Supervisor flagged the submission with `reviewer_id` and `review_note`.
5. `DELIVERED_TO_DEVICE` — Mobile client pulled the flagged record into its local "Needs Correction" queue.
6. `ACKNOWLEDGED_BY_ENUMERATOR` — Enumerator explicitly opened/acknowledged the flagged item on mobile.
7. `REVISED_SUBMITTED` — Enumerator submitted updated answers, appending `rev_{n+1}` on the server.

### Allowed State Transitions

```text
DRAFT ──► QUEUED_OFFLINE ──► SYNCED ──► REVISION_REQUESTED
                                               │
                                               ▼
                                      DELIVERED_TO_DEVICE
                                               │
                                               ▼
                                   ACKNOWLEDGED_BY_ENUMERATOR
                                               │
                                               ▼
                                       REVISED_SUBMITTED
                                               │
                                               └──► REVISION_REQUESTED (repeat correction cycle)
```

- Skipping states (e.g., `REVISION_REQUESTED -> ACKNOWLEDGED_BY_ENUMERATOR` or `DELIVERED_TO_DEVICE -> REVISED_SUBMITTED`) is forbidden and must return `409` (`INVALID_STATE_TRANSITION`).
- Backward regressions (e.g., `SYNCED -> QUEUED_OFFLINE`, `ACKNOWLEDGED_BY_ENUMERATOR -> DELIVERED_TO_DEVICE`) are forbidden.
- Entering a new `REVISION_REQUESTED` cycle from `REVISED_SUBMITTED` clears the active cycle's `delivered_at` and `acknowledged_at` back to `null` until the new request is delivered and acknowledged.

---

## 3. `delivered_at` vs. `acknowledged_at` Invariant

`delivered_at` and `acknowledged_at` measure two strictly distinct operational events and **must never be conflated, auto-filled together, or skipped**:

- **`delivered_at`** (ISO-8601 timestamp): Set **only** on `REVISION_REQUESTED -> DELIVERED_TO_DEVICE` (`MarkDeliveredRequest`) when the mobile client pulls the flagged record into its "Needs Correction" queue. Setting `delivered_at` **must leave `acknowledged_at` untouched (`null`)**.
- **`acknowledged_at`** (ISO-8601 timestamp): Set **only** on `DELIVERED_TO_DEVICE -> ACKNOWLEDGED_BY_ENUMERATOR` (`AcknowledgeCorrectionRequest`) when the enumerator explicitly opens/acknowledges the flagged item in the mobile UI.
- **Chronological & nullability rules:**
  - `acknowledged_at` can never be non-null when `delivered_at` is `null`.
  - When both are present, `acknowledged_at >= delivered_at`.
  - Retrying `MarkDeliveredRequest` when already `DELIVERED_TO_DEVICE` (or `AcknowledgeCorrectionRequest` when already `ACKNOWLEDGED_BY_ENUMERATOR`) must be an idempotent no-op preserving original timestamps.

---

## 4. Append-Only Revision History & Concurrency Invariants

- Every submission tracks `current_revision` (integer starting at `1`) and an **append-only** `revisions` array (`rev_1`, `rev_2`, …) containing `{ revision_number, answers, submitted_at, idempotency_key?, review_note?, reviewer_id? }`.
- Prior revisions are **immutable** — resubmissions MUST append `revision_number = current_revision + 1` and never overwrite or delete earlier revisions.
- **Initial Sync Idempotency (`SyncSubmissionRequest`):** Requires a client-generated UUID v4 `submission_id` and `idempotency_key`. Duplicate retries return the existing submission with `idempotent_replay: true`.
- **Resubmission Idempotency & Conflict Check (`ResubmitRevisionRequest`):**
  1. Check `idempotency_key` **first**: if already processed for this submission, return the existing result idempotently (`idempotent_replay: true`) rather than falsely throwing a conflict after `current_revision` has incremented.
  2. Otherwise, check `base_revision === current_revision`: if mismatched, reject with HTTP `409 Conflict` and a typed `RevisionConflictError` payload (`{ code: "REVISION_CONFLICT", status: 409, submission_id, expected_revision, actual_revision, message }`).
- **Supervisor Revision Request (`RequestRevisionRequest`):** Must verify `expected_revision === current_revision` and return `409 RevisionConflictError` on mismatch.

---

## 5. Verification Commands

```bash
# Build shared N1 contract package
npm run build -w @fieldsync/contracts

# Typecheck contracts and all apps
npm run typecheck -w @fieldsync/contracts
npx tsc --noEmit -p apps/api/tsconfig.json
npx tsc --noEmit -p apps/mobile/tsconfig.json
npx tsc --noEmit -p apps/web/tsconfig.json

# Run contract unit tests
npm test -w @fieldsync/contracts
```
