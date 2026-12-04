import type {
  Submission,
  SubmissionRevision,
  SubmissionStatus,
} from "@fieldsync/contracts";

export interface StatusMeta {
  label: string;
  shortLabel: string;
  tone: "neutral" | "info" | "warning" | "delivered" | "acknowledged" | "success";
  description: string;
}

export const STATUS_META: Record<SubmissionStatus, StatusMeta> = {
  DRAFT: {
    label: "Draft",
    shortLabel: "DRAFT",
    tone: "neutral",
    description: "Local editable form on device (not yet queued).",
  },
  QUEUED_OFFLINE: {
    label: "Queued Offline",
    shortLabel: "QUEUED_OFFLINE",
    tone: "neutral",
    description: "Waiting in the mobile device's local outbox.",
  },
  SYNCED: {
    label: "Synced",
    shortLabel: "SYNCED",
    tone: "info",
    description: "Initial revision durably synced on server. Ready for supervisor review.",
  },
  REVISION_REQUESTED: {
    label: "Revision Requested",
    shortLabel: "REVISION_REQUESTED",
    tone: "warning",
    description: "Flagged by supervisor. Waiting for mobile device pull.",
  },
  DELIVERED_TO_DEVICE: {
    label: "Delivered to Device",
    shortLabel: "DELIVERED_TO_DEVICE",
    tone: "delivered",
    description: "Pulled into enumerator's device queue; enumerator has not acknowledged yet.",
  },
  ACKNOWLEDGED_BY_ENUMERATOR: {
    label: "Acknowledged",
    shortLabel: "ACKNOWLEDGED_BY_ENUMERATOR",
    tone: "acknowledged",
    description: "Enumerator explicitly opened and acknowledged the correction request.",
  },
  REVISED_SUBMITTED: {
    label: "Revised Submitted",
    shortLabel: "REVISED_SUBMITTED",
    tone: "success",
    description: "New revision appended without overwriting prior revisions. Ready for re-review.",
  },
};

export type ReceiptStage =
  | "NONE"
  | "NOT_DELIVERED"
  | "DELIVERED"
  | "ACKNOWLEDGED";

export interface ReceiptSummary {
  stage: ReceiptStage;
  label: string;
  detail: string;
  isActiveCycle: boolean;
  deliveredAt: string | null;
  acknowledgedAt: string | null;
}

const dateTimeFormatter = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "short",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

export function formatTimestamp(iso: string | null): string {
  if (!iso) return "—";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return dateTimeFormatter.format(parsed);
}

export function shortUuid(uuid: string): string {
  if (uuid.length <= 13) return uuid;
  return `${uuid.slice(0, 8)}…${uuid.slice(-4)}`;
}

/**
 * Computes the explicit delivery vs. acknowledgment receipt state strictly
 * honoring the N1 `delivered_at` vs. `acknowledged_at` invariant.
 */
export function getReceiptSummary(submission: Submission): ReceiptSummary {
  const { status, delivered_at, acknowledged_at } = submission;

  if (status === "REVISION_REQUESTED") {
    return {
      stage: "NOT_DELIVERED",
      label: "Not yet delivered",
      detail: "Awaiting mobile device pull (delivered_at is null)",
      isActiveCycle: true,
      deliveredAt: null,
      acknowledgedAt: null,
    };
  }

  if (status === "DELIVERED_TO_DEVICE") {
    return {
      stage: "DELIVERED",
      label: "Delivered to device",
      detail: `Delivered ${formatTimestamp(delivered_at)} · Awaiting enumerator acknowledgment`,
      isActiveCycle: true,
      deliveredAt: delivered_at,
      acknowledgedAt: null,
    };
  }

  if (status === "ACKNOWLEDGED_BY_ENUMERATOR") {
    return {
      stage: "ACKNOWLEDGED",
      label: "Acknowledged by enumerator",
      detail: `Acknowledged ${formatTimestamp(acknowledged_at)}`,
      isActiveCycle: true,
      deliveredAt: delivered_at,
      acknowledgedAt: acknowledged_at,
    };
  }

  if (status === "REVISED_SUBMITTED" && (delivered_at || acknowledged_at)) {
    return {
      stage: "ACKNOWLEDGED",
      label: "Completed prior cycle",
      detail: `Last acknowledged ${formatTimestamp(acknowledged_at)}`,
      isActiveCycle: false,
      deliveredAt: delivered_at,
      acknowledgedAt: acknowledged_at,
    };
  }

  return {
    stage: "NONE",
    label: "No active request",
    detail: "Submission has not been flagged for correction",
    isActiveCycle: false,
    deliveredAt: null,
    acknowledgedAt: null,
  };
}

export interface RevisionDiffCell {
  revisionNumber: number;
  rawValue: unknown;
  displayValue: string;
  isPresent: boolean;
  changedFromPrevious: boolean;
}

export interface RevisionDiffRow {
  field: string;
  hasAnyChange: boolean;
  cells: RevisionDiffCell[];
}

export function formatAnswerValue(value: unknown): string {
  if (value === undefined) return "—";
  if (value === null) return "null";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function buildRevisionDiffRows(
  revisions: readonly SubmissionRevision[]
): RevisionDiffRow[] {
  const ordered = revisions
    .slice()
    .sort((a, b) => a.revision_number - b.revision_number);

  const keySet = new Set<string>();
  for (const rev of ordered) {
    for (const key of Object.keys(rev.answers)) {
      keySet.add(key);
    }
  }

  const sortedKeys = Array.from(keySet).sort((a, b) => a.localeCompare(b));

  return sortedKeys.map((field) => {
    let hasAnyChange = false;
    const cells: RevisionDiffCell[] = ordered.map((rev, idx) => {
      const isPresent = Object.prototype.hasOwnProperty.call(rev.answers, field);
      const rawValue = isPresent ? rev.answers[field] : undefined;
      const displayValue = formatAnswerValue(rawValue);

      let changedFromPrevious = false;
      if (idx > 0) {
        const prevRev = ordered[idx - 1];
        const prevPresent = Object.prototype.hasOwnProperty.call(
          prevRev.answers,
          field
        );
        const prevValue = prevPresent ? prevRev.answers[field] : undefined;
        changedFromPrevious =
          prevPresent !== isPresent ||
          formatAnswerValue(prevValue) !== displayValue;
        if (changedFromPrevious) {
          hasAnyChange = true;
        }
      }

      return {
        revisionNumber: rev.revision_number,
        rawValue,
        displayValue,
        isPresent,
        changedFromPrevious,
      };
    });

    return {
      field,
      hasAnyChange,
      cells,
    };
  });
}
