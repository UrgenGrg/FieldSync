import { useState } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import type { SubmissionAnswers } from "@fieldsync/contracts";
import { StatusBadge } from "../components/StatusBadge";
import type { LocalSubmissionRecord } from "../sync/sync";
import {
  answersToFormValues,
  formValuesToAnswers,
  formatTimestamp,
  shortUuid,
  type HouseholdFormValues,
} from "../utils/formatting";

interface CorrectionsScreenProps {
  corrections: LocalSubmissionRecord[];
  enumeratorId: string;
  isOnline: boolean;
  isBusy: boolean;
  onPullCorrections: () => Promise<void>;
  onAcknowledge: (submissionId: string) => Promise<void>;
  onResubmit: (
    submissionId: string,
    updatedAnswers: SubmissionAnswers
  ) => Promise<void>;
  onReloadFromServer: (submissionId: string) => Promise<void>;
}

export function CorrectionsScreen({
  corrections,
  enumeratorId,
  isOnline,
  isBusy,
  onPullCorrections,
  onAcknowledge,
  onResubmit,
  onReloadFromServer,
}: CorrectionsScreenProps) {
  const [draftEdits, setDraftEdits] = useState<
    Record<string, HouseholdFormValues>
  >({});

  function getFormValues(sub: LocalSubmissionRecord): HouseholdFormValues {
    return draftEdits[sub.submission_id] ?? answersToFormValues(sub.answers);
  }

  function updateField(
    sub: LocalSubmissionRecord,
    field: keyof HouseholdFormValues,
    value: string
  ) {
    const current = getFormValues(sub);
    setDraftEdits((prev) => ({
      ...prev,
      [sub.submission_id]: {
        ...current,
        [field]: value,
      },
    }));
  }

  async function handleSubmitRevision(sub: LocalSubmissionRecord) {
    const values = getFormValues(sub);
    const answers = formValuesToAnswers(values);
    await onResubmit(sub.submission_id, answers);
  }

  async function handleReload(sub: LocalSubmissionRecord) {
    await onReloadFromServer(sub.submission_id);
    setDraftEdits((prev) => {
      const next = { ...prev };
      delete next[sub.submission_id];
      return next;
    });
  }

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      <View style={styles.headerRow}>
        <View style={styles.headerText}>
          <Text style={styles.sectionTitle}>Needs Correction</Text>
          <Text style={styles.sectionSub}>
            Enumerator: {enumeratorId} · Pull stores locally first, then marks
            delivered_at
          </Text>
        </View>

        <Pressable
          style={[
            styles.pullBtn,
            (!isOnline || isBusy) && styles.disabledBtn,
          ]}
          disabled={!isOnline || isBusy}
          onPress={() => void onPullCorrections()}
        >
          <Text style={styles.pullBtnText}>Pull Corrections</Text>
        </Pressable>
      </View>

      {corrections.length === 0 ? (
        <View style={styles.emptyCard}>
          <Text style={styles.emptyText}>
            No correction items on this device yet. Flag a submission from the
            Supervisor Console, then tap Pull Corrections.
          </Text>
        </View>
      ) : (
        corrections.map((sub) => {
          const form = getFormValues(sub);
          const isDelivered = sub.status === "DELIVERED_TO_DEVICE";
          const isAcknowledged = sub.status === "ACKNOWLEDGED_BY_ENUMERATOR";
          const isRevised = sub.status === "REVISED_SUBMITTED";

          return (
            <View key={sub.submission_id} style={styles.card}>
              <View style={styles.rowBetween}>
                <StatusBadge status={sub.status} />
                <Text style={styles.revTag}>rev_{sub.current_revision}</Text>
              </View>

              <Text style={styles.monoLine}>
                ID: {shortUuid(sub.submission_id)} ({sub.form_id})
              </Text>

              {/* Supervisor Review Note */}
              <View style={styles.noteBox}>
                <Text style={styles.noteHeader}>
                  Supervisor Note{" "}
                  {sub.reviewer_id ? `(by ${sub.reviewer_id})` : ""}
                </Text>
                <Text style={styles.noteText}>
                  {sub.review_note ?? "No supervisor note attached."}
                </Text>
              </View>

              {/* Strictly Separate delivered_at vs acknowledged_at Receipt Box */}
              <View style={styles.receiptBox}>
                <Text style={styles.receiptTitle}>
                  Two-Phase Receipt Timestamps
                </Text>
                <View style={styles.receiptRow}>
                  <Text style={styles.receiptKey}>delivered_at:</Text>
                  <Text style={styles.receiptVal}>
                    {sub.delivered_at
                      ? formatTimestamp(sub.delivered_at)
                      : "null (not delivered)"}
                  </Text>
                </View>
                <View style={styles.receiptRow}>
                  <Text style={styles.receiptKey}>acknowledged_at:</Text>
                  <Text
                    style={[
                      styles.receiptVal,
                      !sub.acknowledged_at &&
                        sub.delivered_at &&
                        styles.pendingText,
                    ]}
                  >
                    {sub.acknowledged_at
                      ? formatTimestamp(sub.acknowledged_at)
                      : sub.delivered_at
                        ? "null (awaiting explicit acknowledge)"
                        : "null"}
                  </Text>
                </View>
              </View>

              {/* 409 Conflict Banner */}
              {sub.conflict && (
                <View style={styles.conflictBox}>
                  <Text style={styles.conflictTitle}>
                    HTTP {sub.conflict.status} Conflict — {sub.conflict.code}
                  </Text>
                  <Text style={styles.conflictMsg}>{sub.conflict.message}</Text>
                  {sub.conflict.revisionConflict && (
                    <Text style={styles.conflictDetail}>
                      Expected rev_
                      {sub.conflict.revisionConflict.expected_revision}, server
                      is at rev_{sub.conflict.revisionConflict.actual_revision}.
                      Your local edits were NOT overwritten.
                    </Text>
                  )}
                  <Pressable
                    style={[
                      styles.reloadConflictBtn,
                      (!isOnline || isBusy) && styles.disabledBtn,
                    ]}
                    disabled={!isOnline || isBusy}
                    onPress={() => void handleReload(sub)}
                  >
                    <Text style={styles.reloadConflictText}>
                      Reload Latest from Server
                    </Text>
                  </Pressable>
                </View>
              )}

              {/* Phase 2: Explicit Enumerator Acknowledgment */}
              {isDelivered && (
                <View style={styles.ackGateBox}>
                  <Text style={styles.ackGateText}>
                    Delivered to device, but not yet acknowledged. Tap below to
                    explicitly record acknowledged_at and unlock editing.
                  </Text>
                  <Pressable
                    style={[styles.ackBtn, isBusy && styles.disabledBtn]}
                    disabled={isBusy}
                    onPress={() => void onAcknowledge(sub.submission_id)}
                  >
                    <Text style={styles.ackBtnText}>
                      Open &amp; Acknowledge Correction
                    </Text>
                  </Pressable>
                </View>
              )}

              {/* Phase 3: Edit & Resubmit rev_{n+1} (Only unlocked after Acknowledge) */}
              {isAcknowledged && (
                <View style={styles.editSection}>
                  <Text style={styles.editHeading}>
                    Edit Answers → Submit rev_{sub.current_revision + 1} (base:
                    rev_{sub.current_revision})
                  </Text>

                  <View style={styles.field}>
                    <Text style={styles.label}>Household Name</Text>
                    <TextInput
                      style={styles.input}
                      value={form.household_name}
                      onChangeText={(t) =>
                        updateField(sub, "household_name", t)
                      }
                    />
                  </View>

                  <View style={styles.field}>
                    <Text style={styles.label}>Village / Ward</Text>
                    <TextInput
                      style={styles.input}
                      value={form.village}
                      onChangeText={(t) => updateField(sub, "village", t)}
                    />
                  </View>

                  <View style={styles.row}>
                    <View style={[styles.field, styles.half]}>
                      <Text style={styles.label}>Household Size</Text>
                      <TextInput
                        style={styles.input}
                        keyboardType="number-pad"
                        value={form.household_size}
                        onChangeText={(t) =>
                          updateField(sub, "household_size", t)
                        }
                      />
                    </View>
                    <View style={[styles.field, styles.half]}>
                      <Text style={styles.label}>Roof Type</Text>
                      <TextInput
                        style={styles.input}
                        value={form.roof_type}
                        onChangeText={(t) => updateField(sub, "roof_type", t)}
                      />
                    </View>
                  </View>

                  <View style={styles.field}>
                    <Text style={styles.label}>Field Notes</Text>
                    <TextInput
                      style={[styles.input, styles.multiline]}
                      multiline
                      value={form.notes}
                      onChangeText={(t) => updateField(sub, "notes", t)}
                    />
                  </View>

                  <Pressable
                    style={[styles.resubmitBtn, isBusy && styles.disabledBtn]}
                    disabled={isBusy}
                    onPress={() => void handleSubmitRevision(sub)}
                  >
                    <Text style={styles.resubmitBtnText}>
                      {isOnline
                        ? `Resubmit as rev_${sub.current_revision + 1}`
                        : `Queue rev_${sub.current_revision + 1} Offline`}
                    </Text>
                  </Pressable>
                </View>
              )}

              {isRevised && (
                <View style={styles.revisedBanner}>
                  <Text style={styles.revisedText}>
                    Revised submission synced as rev_{sub.current_revision} (
                    {sub.revisions.length} append-only revisions preserved).
                  </Text>
                </View>
              )}
            </View>
          );
        })
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 14, gap: 12, paddingBottom: 32 },
  headerRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 10,
  },
  headerText: { flex: 1 },
  sectionTitle: { fontSize: 16, fontWeight: "700", color: "#0F172A" },
  sectionSub: { fontSize: 12, color: "#475569" },
  pullBtn: {
    backgroundColor: "#1D4ED8",
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 8,
  },
  pullBtnText: { color: "#FFFFFF", fontSize: 12, fontWeight: "700" },
  disabledBtn: { opacity: 0.5 },
  emptyCard: {
    backgroundColor: "#FFFFFF",
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#E2E8F0",
    padding: 18,
  },
  emptyText: { fontSize: 13, color: "#64748B", textAlign: "center" },
  card: {
    backgroundColor: "#FFFFFF",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#CBD5E1",
    padding: 14,
    gap: 10,
  },
  rowBetween: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  revTag: {
    fontSize: 12,
    fontWeight: "700",
    color: "#0F172A",
    backgroundColor: "#F1F5F9",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  monoLine: { fontSize: 11, color: "#475569", fontFamily: "monospace" },
  noteBox: {
    backgroundColor: "#FFF7ED",
    borderColor: "#FDBA74",
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
    gap: 3,
  },
  noteHeader: { fontSize: 12, fontWeight: "700", color: "#9A3412" },
  noteText: { fontSize: 13, color: "#7C2D12" },
  receiptBox: {
    backgroundColor: "#F8FAFC",
    borderColor: "#CBD5E1",
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
    gap: 4,
  },
  receiptTitle: { fontSize: 12, fontWeight: "700", color: "#334155" },
  receiptRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  receiptKey: {
    fontSize: 12,
    fontWeight: "600",
    color: "#475569",
    fontFamily: "monospace",
  },
  receiptVal: { fontSize: 12, color: "#0F172A" },
  pendingText: { color: "#B45309", fontWeight: "600" },
  conflictBox: {
    backgroundColor: "#FEF2F2",
    borderColor: "#EF4444",
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
    gap: 6,
  },
  conflictTitle: { fontSize: 13, fontWeight: "700", color: "#991B1B" },
  conflictMsg: { fontSize: 12, color: "#7F1D1D" },
  conflictDetail: { fontSize: 12, fontWeight: "600", color: "#991B1B" },
  reloadConflictBtn: {
    backgroundColor: "#DC2626",
    paddingVertical: 9,
    borderRadius: 7,
    alignItems: "center",
    marginTop: 2,
  },
  reloadConflictText: { color: "#FFFFFF", fontSize: 12, fontWeight: "700" },
  ackGateBox: {
    backgroundColor: "#EEF2FF",
    borderColor: "#A5B4FC",
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
    gap: 8,
  },
  ackGateText: { fontSize: 12, color: "#3730A3" },
  ackBtn: {
    backgroundColor: "#4F46E5",
    paddingVertical: 11,
    borderRadius: 8,
    alignItems: "center",
  },
  ackBtnText: { color: "#FFFFFF", fontSize: 14, fontWeight: "700" },
  editSection: {
    borderTopWidth: 1,
    borderTopColor: "#E2E8F0",
    paddingTop: 10,
    gap: 8,
  },
  editHeading: { fontSize: 13, fontWeight: "700", color: "#0F172A" },
  field: { gap: 3 },
  row: { flexDirection: "row", gap: 10 },
  half: { flex: 1 },
  label: { fontSize: 12, fontWeight: "600", color: "#334155" },
  input: {
    borderWidth: 1,
    borderColor: "#94A3B8",
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 14,
    color: "#0F172A",
    backgroundColor: "#F8FAFC",
  },
  multiline: { minHeight: 64, textAlignVertical: "top" },
  resubmitBtn: {
    backgroundColor: "#15803D",
    paddingVertical: 11,
    borderRadius: 8,
    alignItems: "center",
    marginTop: 4,
  },
  resubmitBtnText: { color: "#FFFFFF", fontSize: 14, fontWeight: "700" },
  revisedBanner: {
    backgroundColor: "#DCFCE7",
    borderColor: "#86EFAC",
    borderWidth: 1,
    borderRadius: 8,
    padding: 9,
  },
  revisedText: { fontSize: 12, fontWeight: "600", color: "#166534" },
});
