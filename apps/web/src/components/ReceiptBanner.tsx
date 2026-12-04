"use client";

import type { Submission } from "@fieldsync/contracts";
import { formatTimestamp, getReceiptSummary } from "@/lib/formatting";
import styles from "./SupervisorConsole.module.css";

interface ReceiptBannerProps {
  submission: Submission;
}

export function ReceiptBanner({ submission }: ReceiptBannerProps) {
  const receipt = getReceiptSummary(submission);

  const step1Done =
    receipt.stage === "NOT_DELIVERED" ||
    receipt.stage === "DELIVERED" ||
    receipt.stage === "ACKNOWLEDGED";
  const step2Done =
    receipt.stage === "DELIVERED" || receipt.stage === "ACKNOWLEDGED";
  const step3Done = receipt.stage === "ACKNOWLEDGED";

  return (
    <section
      className={styles.card}
      aria-labelledby="receipt-heading"
    >
      <div className={styles.cardHeader}>
        <div>
          <h3 id="receipt-heading" className={styles.cardTitle}>
            Delivery vs. Acknowledgment Receipt
          </h3>
          <p className={styles.cardSubtitle}>
            {receipt.isActiveCycle
              ? "Active correction cycle tracking (strictly distinct timestamps)"
              : submission.status === "REVISED_SUBMITTED"
                ? "Last completed correction cycle timestamps"
                : "No correction cycle initiated yet"}
          </p>
        </div>
        <span
          className={`${styles.receiptPill} ${styles[`receipt_${receipt.stage}`]}`}
        >
          {receipt.label}
        </span>
      </div>

      <ol className={styles.receiptStepper} aria-label="Correction receipt milestones">
        <li
          className={`${styles.receiptStep} ${
            receipt.stage === "NOT_DELIVERED"
              ? styles.receiptStepActive
              : step1Done
                ? styles.receiptStepDone
                : styles.receiptStepIdle
          }`}
        >
          <span className={styles.stepDot} aria-hidden="true">
            1
          </span>
          <div className={styles.stepBody}>
            <span className={styles.stepTitle}>Not yet delivered</span>
            <span className={styles.stepMeta}>
              {receipt.stage === "NOT_DELIVERED"
                ? "Waiting for mobile pull (delivered_at is null)"
                : step1Done
                  ? "Queued on server for device pull"
                  : "Not requested"}
            </span>
          </div>
        </li>

        <li
          className={`${styles.receiptStep} ${
            receipt.stage === "DELIVERED"
              ? styles.receiptStepActive
              : step2Done
                ? styles.receiptStepDone
                : styles.receiptStepIdle
          }`}
        >
          <span className={styles.stepDot} aria-hidden="true">
            2
          </span>
          <div className={styles.stepBody}>
            <span className={styles.stepTitle}>Delivered to device</span>
            <span
              className={styles.stepMeta}
              title={receipt.deliveredAt ?? "delivered_at is null"}
            >
              {receipt.deliveredAt
                ? formatTimestamp(receipt.deliveredAt)
                : "delivered_at: null"}
            </span>
          </div>
        </li>

        <li
          className={`${styles.receiptStep} ${
            receipt.stage === "ACKNOWLEDGED" && receipt.isActiveCycle
              ? styles.receiptStepActive
              : step3Done
                ? styles.receiptStepDone
                : styles.receiptStepIdle
          }`}
        >
          <span className={styles.stepDot} aria-hidden="true">
            3
          </span>
          <div className={styles.stepBody}>
            <span className={styles.stepTitle}>Acknowledged by enumerator</span>
            <span
              className={styles.stepMeta}
              title={receipt.acknowledgedAt ?? "acknowledged_at is null"}
            >
              {receipt.acknowledgedAt
                ? formatTimestamp(receipt.acknowledgedAt)
                : receipt.deliveredAt
                  ? "Pending enumerator open (acknowledged_at: null)"
                  : "acknowledged_at: null"}
            </span>
          </div>
        </li>
      </ol>

      <dl className={styles.timestampGrid}>
        <div className={styles.timestampBox}>
          <dt className={styles.timestampLabel}>
            <code>delivered_at</code> (device pull)
          </dt>
          <dd
            className={styles.timestampValue}
            title={submission.delivered_at ?? "null"}
          >
            {submission.delivered_at ? (
              <>
                <span>{formatTimestamp(submission.delivered_at)}</span>
                <code className={styles.isoStamp}>{submission.delivered_at}</code>
              </>
            ) : (
              <span className={styles.nullValue}>null (not yet delivered)</span>
            )}
          </dd>
        </div>

        <div className={styles.timestampBox}>
          <dt className={styles.timestampLabel}>
            <code>acknowledged_at</code> (enumerator open)
          </dt>
          <dd
            className={styles.timestampValue}
            title={submission.acknowledged_at ?? "null"}
          >
            {submission.acknowledged_at ? (
              <>
                <span>{formatTimestamp(submission.acknowledged_at)}</span>
                <code className={styles.isoStamp}>
                  {submission.acknowledged_at}
                </code>
              </>
            ) : submission.delivered_at ? (
              <span className={styles.pendingValue}>
                null (delivered, awaiting explicit acknowledgment)
              </span>
            ) : (
              <span className={styles.nullValue}>null</span>
            )}
          </dd>
        </div>
      </dl>
    </section>
  );
}
