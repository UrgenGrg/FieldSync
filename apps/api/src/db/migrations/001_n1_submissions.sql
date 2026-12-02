-- FieldSync N1 Core Sync & Correction Prototype
-- 4-table relational schema enforcing:
-- 1. Strictly insert-only submission_revisions (append-only revision history)
-- 2. Separate revision_cycles preserving every cycle's review note & timestamps
-- 3. Active-cycle delivered_at vs. acknowledged_at chronological invariants
-- 4. Scoped idempotency_keys with SHA-256 payload hashes

CREATE TABLE IF NOT EXISTS submissions (
  submission_id UUID PRIMARY KEY,
  form_id TEXT NOT NULL,
  enumerator_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (
    status IN (
      'SYNCED',
      'REVISION_REQUESTED',
      'DELIVERED_TO_DEVICE',
      'ACKNOWLEDGED_BY_ENUMERATOR',
      'REVISED_SUBMITTED'
    )
  ),
  current_revision INTEGER NOT NULL CHECK (current_revision >= 1),
  delivered_at TIMESTAMPTZ NULL,
  acknowledged_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  CONSTRAINT submissions_ack_requires_delivered CHECK (
    acknowledged_at IS NULL OR delivered_at IS NOT NULL
  ),
  CONSTRAINT submissions_ack_not_before_delivered CHECK (
    acknowledged_at IS NULL OR acknowledged_at >= delivered_at
  )
);

CREATE INDEX IF NOT EXISTS idx_submissions_enumerator_status
  ON submissions (enumerator_id, status);

CREATE INDEX IF NOT EXISTS idx_submissions_updated_at
  ON submissions (updated_at DESC);

-- Strictly insert-only append-only revision history (no UPDATE/DELETE ever)
CREATE TABLE IF NOT EXISTS submission_revisions (
  submission_id UUID NOT NULL REFERENCES submissions (submission_id) ON DELETE RESTRICT,
  revision_number INTEGER NOT NULL CHECK (revision_number >= 1),
  answers JSONB NOT NULL,
  submitted_at TIMESTAMPTZ NOT NULL,
  idempotency_key TEXT NULL,
  PRIMARY KEY (submission_id, revision_number)
);

CREATE OR REPLACE FUNCTION prevent_submission_revision_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'submission_revisions is append-only; UPDATE and DELETE are forbidden';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_submission_revisions_immutable ON submission_revisions;
CREATE TRIGGER trg_submission_revisions_immutable
  BEFORE UPDATE OR DELETE ON submission_revisions
  FOR EACH ROW
  EXECUTE FUNCTION prevent_submission_revision_mutation();

-- Per-cycle supervisor flags & delivery/acknowledgment timestamps
CREATE TABLE IF NOT EXISTS revision_cycles (
  id BIGSERIAL PRIMARY KEY,
  submission_id UUID NOT NULL REFERENCES submissions (submission_id) ON DELETE RESTRICT,
  flagged_revision INTEGER NOT NULL CHECK (flagged_revision >= 1),
  reviewer_id TEXT NOT NULL,
  review_note TEXT NOT NULL,
  requested_at TIMESTAMPTZ NOT NULL,
  delivered_at TIMESTAMPTZ NULL,
  acknowledged_at TIMESTAMPTZ NULL,
  UNIQUE (submission_id, flagged_revision),
  FOREIGN KEY (submission_id, flagged_revision)
    REFERENCES submission_revisions (submission_id, revision_number)
    ON DELETE RESTRICT,
  CONSTRAINT revision_cycles_ack_requires_delivered CHECK (
    acknowledged_at IS NULL OR delivered_at IS NOT NULL
  ),
  CONSTRAINT revision_cycles_ack_not_before_delivered CHECK (
    acknowledged_at IS NULL OR acknowledged_at >= delivered_at
  )
);

-- Idempotency ledger scoped by (submission_id, operation, idempotency_key)
CREATE TABLE IF NOT EXISTS idempotency_keys (
  submission_id UUID NOT NULL REFERENCES submissions (submission_id) ON DELETE RESTRICT,
  operation TEXT NOT NULL CHECK (operation IN ('INITIAL_SYNC', 'RESUBMIT')),
  idempotency_key TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  result_revision INTEGER NOT NULL CHECK (result_revision >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (submission_id, operation, idempotency_key)
);
