"use client";

import { useId, useRef, useState, type FormEvent } from "react";
import { canTransitionStatus, type Submission } from "@fieldsync/contracts";
import { ApiClientError, requestSubmissionRevision } from "@/lib/api";
import styles from "./SupervisorConsole.module.css";

interface RequestRevisionFormProps {
  submission: Submission;
  reviewerId: string;
  onReviewerIdChange: (value: string) => void;
  reviewNote: string;
  onReviewNoteChange: (value: string) => void;
  onRevisionRequested: (updated: Submission) => void;
  onReloadSubmission: () => Promise<void>;
}

export function RequestRevisionForm({
  submission,
  reviewerId,
  onReviewerIdChange,
  reviewNote,
  onReviewNoteChange,
  onRevisionRequested,
  onReloadSubmission,
}: RequestRevisionFormProps) {
  const formId = useId();
  const reviewerInputId = `${formId}-reviewer`;
  const reviewerHintId = `${formId}-reviewer-hint`;
  const reviewerErrorId = `${formId}-reviewer-error`;
  const noteInputId = `${formId}-note`;
  const noteHintId = `${formId}-note-hint`;
  const noteErrorId = `${formId}-note-error`;

  const reviewerRef = useRef<HTMLInputElement>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);

  const [reviewerTouched, setReviewerTouched] = useState(false);
  const [noteTouched, setNoteTouched] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<ApiClientError | null>(null);
  const [genericError, setGenericError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const canRequestRevision = canTransitionStatus(
    submission.status,
    "REVISION_REQUESTED"
  );

  const reviewerInvalid = reviewerTouched && reviewerId.trim().length === 0;
  const noteInvalid = noteTouched && reviewNote.trim().length === 0;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitError(null);
    setGenericError(null);
    setSuccessMessage(null);

    const trimmedReviewer = reviewerId.trim();
    const trimmedNote = reviewNote.trim();

    if (!trimmedReviewer || !trimmedNote) {
      setReviewerTouched(true);
      setNoteTouched(true);
      if (!trimmedReviewer) {
        reviewerRef.current?.focus();
      } else {
        noteRef.current?.focus();
      }
      return;
    }

    setIsSubmitting(true);
    try {
      const updated = await requestSubmissionRevision({
        submission_id: submission.submission_id,
        expected_revision: submission.current_revision,
        reviewer_id: trimmedReviewer,
        review_note: trimmedNote,
      });

      onReviewNoteChange("");
      setReviewerTouched(false);
      setNoteTouched(false);
      setSuccessMessage(
        `Revision requested on rev_${submission.current_revision}. Awaiting mobile device pull.`
      );
      onRevisionRequested(updated);
    } catch (error) {
      if (error instanceof ApiClientError) {
        setSubmitError(error);
      } else {
        setGenericError(
          error instanceof Error
            ? error.message
            : "Failed to request revision."
        );
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <section
      className={styles.card}
      aria-labelledby="request-revision-heading"
    >
      <div className={styles.cardHeader}>
        <div>
          <h3 id="request-revision-heading" className={styles.cardTitle}>
            Request Revision
          </h3>
          <p className={styles.cardSubtitle}>
            Sends <code>POST /submissions/:id/request-revision</code> with{" "}
            <code>expected_revision = {submission.current_revision}</code>
          </p>
        </div>
      </div>

      {!canRequestRevision ? (
        <div className={styles.infoBanner}>
          <strong>Action unavailable in {submission.status}</strong>
          <p>
            {submission.status === "REVISION_REQUESTED" &&
              "A revision has already been requested. Waiting for the mobile app to pull this record into its Needs Correction queue."}
            {submission.status === "DELIVERED_TO_DEVICE" &&
              "The revision request has been delivered to the enumerator's device. Waiting for explicit enumerator acknowledgment."}
            {submission.status === "ACKNOWLEDGED_BY_ENUMERATOR" &&
              "The enumerator has acknowledged this correction request. Waiting for a revised submission to be uploaded."}
            {(submission.status === "DRAFT" ||
              submission.status === "QUEUED_OFFLINE") &&
              "Submission must be SYNCED or REVISED_SUBMITTED before requesting a revision."}
          </p>
        </div>
      ) : (
        <form
          onSubmit={handleSubmit}
          noValidate
          className={styles.revisionForm}
        >
          <div className={styles.field}>
            <label htmlFor={reviewerInputId} className={styles.fieldLabel}>
              Reviewer ID
            </label>
            <span id={reviewerHintId} className={styles.fieldHint}>
              Supervisor identifier recorded on the flagged revision (e.g.,
              sup-ramesh).
            </span>
            <input
              ref={reviewerRef}
              id={reviewerInputId}
              name="reviewer_id"
              type="text"
              required
              value={reviewerId}
              onChange={(e) => {
                onReviewerIdChange(e.target.value);
                if (submitError || genericError) {
                  setSubmitError(null);
                  setGenericError(null);
                }
              }}
              onBlur={() => setReviewerTouched(true)}
              aria-invalid={reviewerInvalid ? "true" : "false"}
              aria-describedby={
                reviewerInvalid
                  ? `${reviewerHintId} ${reviewerErrorId}`
                  : reviewerHintId
              }
              className={`${styles.input} ${
                reviewerInvalid ? styles.inputInvalid : ""
              }`}
              disabled={isSubmitting}
            />
            {reviewerInvalid && (
              <div id={reviewerErrorId} className={styles.fieldError}>
                <span role="img" aria-label="Error">
                  !
                </span>{" "}
                Enter a reviewer ID before submitting.
              </div>
            )}
          </div>

          <div className={styles.field}>
            <label htmlFor={noteInputId} className={styles.fieldLabel}>
              Review Note
            </label>
            <span id={noteHintId} className={styles.fieldHint}>
              Explain clearly what the enumerator needs to verify or fix in{" "}
              <code>rev_{submission.current_revision}</code>.
            </span>
            <textarea
              ref={noteRef}
              id={noteInputId}
              name="review_note"
              rows={3}
              required
              placeholder="e.g., Household count looks unusually high; please re-confirm with respondent."
              value={reviewNote}
              onChange={(e) => {
                onReviewNoteChange(e.target.value);
                if (submitError || genericError) {
                  setSubmitError(null);
                  setGenericError(null);
                }
              }}
              onBlur={() => setNoteTouched(true)}
              aria-invalid={noteInvalid ? "true" : "false"}
              aria-describedby={
                noteInvalid ? `${noteHintId} ${noteErrorId}` : noteHintId
              }
              className={`${styles.textarea} ${
                noteInvalid ? styles.inputInvalid : ""
              }`}
              disabled={isSubmitting}
            />
            {noteInvalid && (
              <div id={noteErrorId} className={styles.fieldError}>
                <span role="img" aria-label="Error">
                  !
                </span>{" "}
                Enter a review note describing the required correction.
              </div>
            )}
          </div>

          {submitError && (
            <div role="alert" className={styles.conflictBanner}>
              <div className={styles.conflictHeader}>
                <strong>
                  {submitError.status === 409
                    ? `409 Conflict — ${submitError.code}`
                    : `Error (${submitError.status}) — ${submitError.code}`}
                </strong>
                {submitError.status === 409 && (
                  <button
                    type="button"
                    className={styles.secondaryButton}
                    onClick={() => {
                      setSubmitError(null);
                      void onReloadSubmission();
                    }}
                  >
                    Reload latest revision
                  </button>
                )}
              </div>
              <p>{submitError.message}</p>
              {submitError.revisionConflict && (
                <p className={styles.conflictMeta}>
                  Expected{" "}
                  <code>
                    rev_{submitError.revisionConflict.expected_revision}
                  </code>
                  , but server is currently at{" "}
                  <code>
                    rev_{submitError.revisionConflict.actual_revision}
                  </code>
                  . Reload to inspect the newer revision before requesting
                  changes.
                </p>
              )}
              {submitError.stateTransition && (
                <p className={styles.conflictMeta}>
                  Current server state is{" "}
                  <code>{submitError.stateTransition.from}</code> (cannot
                  transition to <code>{submitError.stateTransition.to}</code>).
                </p>
              )}
            </div>
          )}

          {genericError && (
            <div role="alert" className={styles.conflictBanner}>
              <strong>Request failed</strong>
              <p>{genericError}</p>
            </div>
          )}

          {successMessage && (
            <div role="status" className={styles.successBanner}>
              {successMessage}
            </div>
          )}

          <div className={styles.formActions}>
            <span className={styles.concurrencyHint}>
              Optimistic lock: <code>expected_revision = {submission.current_revision}</code>
            </span>
            <button
              type="submit"
              className={styles.primaryButton}
              disabled={isSubmitting}
            >
              {isSubmitting
                ? "Submitting request..."
                : `Request Revision on rev_${submission.current_revision}`}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
