import type { SubmissionAnswers, SubmissionStatus } from "@fieldsync/contracts";

export const HOUSEHOLD_FORM_ID = "household-survey-v1";

export interface HouseholdFormValues {
  household_name: string;
  village: string;
  household_size: string;
  roof_type: string;
  notes: string;
}

export const EMPTY_HOUSEHOLD_FORM: HouseholdFormValues = {
  household_name: "",
  village: "",
  household_size: "",
  roof_type: "tin",
  notes: "",
};

export function formValuesToAnswers(
  values: HouseholdFormValues
): SubmissionAnswers {
  const parsedSize = Number.parseInt(values.household_size.trim(), 10);
  return {
    household_name: values.household_name.trim(),
    village: values.village.trim(),
    household_size: Number.isNaN(parsedSize)
      ? values.household_size.trim()
      : parsedSize,
    roof_type: values.roof_type.trim() || "tin",
    notes: values.notes.trim(),
  };
}

export function answersToFormValues(
  answers: SubmissionAnswers
): HouseholdFormValues {
  return {
    household_name:
      answers.household_name !== undefined ? String(answers.household_name) : "",
    village: answers.village !== undefined ? String(answers.village) : "",
    household_size:
      answers.household_size !== undefined ? String(answers.household_size) : "",
    roof_type:
      answers.roof_type !== undefined ? String(answers.roof_type) : "tin",
    notes: answers.notes !== undefined ? String(answers.notes) : "",
  };
}

export function shortUuid(uuid: string): string {
  if (uuid.length <= 13) return uuid;
  return `${uuid.slice(0, 8)}…${uuid.slice(-4)}`;
}

export function formatTimestamp(iso: string | null): string {
  if (!iso) return "null";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString();
}

export const STATUS_STYLE: Record<
  SubmissionStatus,
  { bg: string; fg: string; label: string }
> = {
  DRAFT: { bg: "#E2E8F0", fg: "#334155", label: "DRAFT" },
  QUEUED_OFFLINE: { bg: "#FEF3C7", fg: "#92400E", label: "QUEUED_OFFLINE" },
  SYNCED: { bg: "#DBEAFE", fg: "#1E3A8A", label: "SYNCED" },
  REVISION_REQUESTED: {
    bg: "#FFEDD5",
    fg: "#9A3412",
    label: "REVISION_REQUESTED",
  },
  DELIVERED_TO_DEVICE: {
    bg: "#E0E7FF",
    fg: "#3730A3",
    label: "DELIVERED_TO_DEVICE",
  },
  ACKNOWLEDGED_BY_ENUMERATOR: {
    bg: "#EDE9FE",
    fg: "#5B21B6",
    label: "ACKNOWLEDGED_BY_ENUMERATOR",
  },
  REVISED_SUBMITTED: {
    bg: "#DCFCE7",
    fg: "#166534",
    label: "REVISED_SUBMITTED",
  },
};
