"use client";

import { useId } from "react";
import type { Submission } from "@fieldsync/contracts";
import { buildRevisionDiffRows, formatTimestamp } from "@/lib/formatting";
import styles from "./SupervisorConsole.module.css";

interface RevisionHistoryProps {
  submission: Submission;
}

export function RevisionHistory({ submission }: RevisionHistoryProps) {
  const captionId = useId();
  const orderedRevisions = submission.revisions
    .slice()
    .sort((a, b) => a.revision_number - b.revision_number);
  const diffRows = buildRevisionDiffRows(orderedRevisions);

  return (
    <section
      className={styles.card}
      aria-labelledby="revision-history-heading"
    >
      <div className={styles.cardHeader}>
        <div>
          <h3 id="revision-history-heading" className={styles.cardTitle}>
            Append-Only Revision History &amp; Answer Diff
          </h3>
          <p className={styles.cardSubtitle}>
            {orderedRevisions.length}{" "}
            {orderedRevisions.length === 1 ? "immutable revision" : "immutable revisions"}{" "}
            (current: <code>rev_{submission.current_revision}</code>)
          </p>
        </div>
      </div>

      {/* Responsive Answer Comparison Table */}
      <div
        tabIndex={0}
        role="region"
        aria-labelledby={captionId}
        className={styles.diffTableWrapper}
      >
        <table className={styles.diffTable}>
          <caption id={captionId} className="visually-hidden">
            Answer comparison across submission revisions
          </caption>
          <thead>
            <tr>
              <th scope="col">Answer Field</th>
              {orderedRevisions.map((rev) => (
                <th scope="col" key={rev.revision_number}>
                  <span className={styles.revHeaderTag}>
                    rev_{rev.revision_number}
                  </span>
                  {rev.revision_number === submission.current_revision && (
                    <span className={styles.currentRevPill}>Latest</span>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {diffRows.length === 0 ? (
              <tr>
                <td
                  colSpan={orderedRevisions.length + 1}
                  className={styles.emptyTableCell}
                >
                  No answer fields recorded in this submission.
                </td>
              </tr>
            ) : (
              diffRows.map((row) => (
                <tr key={row.field}>
                  <th scope="row" className={styles.fieldNameCell}>
                    <code>{row.field}</code>
                    {row.hasAnyChange && (
                      <span className={styles.changedBadge}>Updated</span>
                    )}
                  </th>
                  {row.cells.map((cell) => (
                    <td
                      key={cell.revisionNumber}
                      data-label={`rev_${cell.revisionNumber}`}
                      className={
                        cell.changedFromPrevious
                          ? styles.changedCell
                          : undefined
                      }
                    >
                      <span className={styles.cellValue}>
                        {cell.displayValue}
                      </span>
                      {cell.changedFromPrevious && (
                        <span className={styles.diffTag}>Changed</span>
                      )}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Per-Revision Metadata & Supervisor Review Notes */}
      <div className={styles.revisionCards}>
        {orderedRevisions
          .slice()
          .reverse()
          .map((rev) => (
            <article
              key={rev.revision_number}
              className={styles.revisionCard}
            >
              <div className={styles.revisionCardHeader}>
                <div className={styles.revisionCardTitle}>
                  <code className={styles.revBadge}>
                    rev_{rev.revision_number}
                  </code>
                  {rev.revision_number === submission.current_revision && (
                    <span className={styles.currentRevPill}>Current</span>
                  )}
                </div>
                <time
                  className={styles.revisionTime}
                  dateTime={rev.submitted_at}
                  title={rev.submitted_at}
                >
                  Submitted {formatTimestamp(rev.submitted_at)}
                </time>
              </div>

              {rev.idempotency_key && (
                <p className={styles.revisionMetaLine}>
                  Idempotency key:{" "}
                  <code className={styles.monoInline}>
                    {rev.idempotency_key}
                  </code>
                </p>
              )}

              {rev.review_note ? (
                <div className={styles.reviewNoteCallout}>
                  <div className={styles.reviewNoteHeader}>
                    <strong>Supervisor Revision Note</strong>
                    {rev.reviewer_id && (
                      <span className={styles.reviewerTag}>
                        by <code>{rev.reviewer_id}</code>
                      </span>
                    )}
                  </div>
                  <p className={styles.reviewNoteText}>{rev.review_note}</p>
                </div>
              ) : (
                <p className={styles.noReviewNote}>
                  No supervisor revision request attached to{" "}
                  <code>rev_{rev.revision_number}</code>.
                </p>
              )}
            </article>
          ))}
      </div>
    </section>
  );
}
