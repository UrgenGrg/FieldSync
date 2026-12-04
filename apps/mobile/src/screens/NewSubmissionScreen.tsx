import { useEffect, useState } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import type { LocalSubmissionRecord } from "../sync/sync";
import {
  EMPTY_HOUSEHOLD_FORM,
  HOUSEHOLD_FORM_ID,
  answersToFormValues,
  formValuesToAnswers,
  shortUuid,
  type HouseholdFormValues,
} from "../utils/formatting";

interface NewSubmissionScreenProps {
  enumeratorId: string;
  isOnline: boolean;
  editingDraft: LocalSubmissionRecord | null;
  isBusy: boolean;
  onSaveDraft: (
    values: HouseholdFormValues,
    draftId?: string
  ) => Promise<void>;
  onQueueAndSync: (
    values: HouseholdFormValues,
    draftId?: string
  ) => Promise<void>;
  onCancelEditDraft: () => void;
}

export function NewSubmissionScreen({
  enumeratorId,
  isOnline,
  editingDraft,
  isBusy,
  onSaveDraft,
  onQueueAndSync,
  onCancelEditDraft,
}: NewSubmissionScreenProps) {
  const [form, setForm] = useState<HouseholdFormValues>(EMPTY_HOUSEHOLD_FORM);
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    if (editingDraft) {
      setForm(answersToFormValues(editingDraft.answers));
    } else {
      setForm(EMPTY_HOUSEHOLD_FORM);
    }
    setValidationError(null);
  }, [editingDraft]);

  function validate(): boolean {
    if (!form.household_name.trim()) {
      setValidationError("Household name is required.");
      return false;
    }
    if (!form.village.trim()) {
      setValidationError("Village / Ward is required.");
      return false;
    }
    if (!form.household_size.trim()) {
      setValidationError("Household size is required.");
      return false;
    }
    setValidationError(null);
    return true;
  }

  async function handleSaveDraft() {
    if (!validate()) return;
    await onSaveDraft(form, editingDraft?.submission_id);
    if (!editingDraft) {
      setForm(EMPTY_HOUSEHOLD_FORM);
    }
  }

  async function handleQueue() {
    if (!validate()) return;
    await onQueueAndSync(form, editingDraft?.submission_id);
    setForm(EMPTY_HOUSEHOLD_FORM);
  }

  const previewAnswers = formValuesToAnswers(form);

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      <View style={styles.card}>
        <View style={styles.cardHeader}>
          <Text style={styles.title}>
            {editingDraft
              ? `Editing Draft (${shortUuid(editingDraft.submission_id)})`
              : "New Field Submission"}
          </Text>
          <Text style={styles.meta}>
            Form: {HOUSEHOLD_FORM_ID} · Enumerator: {enumeratorId}
          </Text>
        </View>

        {!isOnline && (
          <View style={styles.offlineBanner}>
            <Text style={styles.offlineBannerTitle}>Offline Mode Active</Text>
            <Text style={styles.offlineBannerText}>
              Queued submissions are persisted in local SQLite with a stable
              UUID v4 and idempotency key, then synced once back online.
            </Text>
          </View>
        )}

        <View style={styles.field}>
          <Text style={styles.label}>Household Name *</Text>
          <TextInput
            style={styles.input}
            placeholder="e.g., Shrestha Family"
            value={form.household_name}
            onChangeText={(text) =>
              setForm((prev) => ({ ...prev, household_name: text }))
            }
          />
        </View>

        <View style={styles.field}>
          <Text style={styles.label}>Village / Ward *</Text>
          <TextInput
            style={styles.input}
            placeholder="e.g., Patan Ward 4"
            value={form.village}
            onChangeText={(text) =>
              setForm((prev) => ({ ...prev, village: text }))
            }
          />
        </View>

        <View style={styles.row}>
          <View style={[styles.field, styles.half]}>
            <Text style={styles.label}>Household Size *</Text>
            <TextInput
              style={styles.input}
              placeholder="e.g., 5"
              keyboardType="number-pad"
              value={form.household_size}
              onChangeText={(text) =>
                setForm((prev) => ({ ...prev, household_size: text }))
              }
            />
          </View>

          <View style={[styles.field, styles.half]}>
            <Text style={styles.label}>Roof Type</Text>
            <TextInput
              style={styles.input}
              placeholder="tin / tile / concrete"
              value={form.roof_type}
              onChangeText={(text) =>
                setForm((prev) => ({ ...prev, roof_type: text }))
              }
            />
          </View>
        </View>

        <View style={styles.field}>
          <Text style={styles.label}>Field Notes</Text>
          <TextInput
            style={[styles.input, styles.multiline]}
            placeholder="Optional observations..."
            multiline
            numberOfLines={3}
            value={form.notes}
            onChangeText={(text) =>
              setForm((prev) => ({ ...prev, notes: text }))
            }
          />
        </View>

        {validationError && (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{validationError}</Text>
          </View>
        )}

        <View style={styles.actions}>
          <Pressable
            style={[styles.secondaryBtn, isBusy && styles.disabledBtn]}
            onPress={() => void handleSaveDraft()}
            disabled={isBusy}
          >
            <Text style={styles.secondaryBtnText}>Save Draft (DRAFT)</Text>
          </Pressable>

          <Pressable
            style={[styles.primaryBtn, isBusy && styles.disabledBtn]}
            onPress={() => void handleQueue()}
            disabled={isBusy}
          >
            <Text style={styles.primaryBtnText}>
              {isOnline ? "Queue & Sync Now" : "Queue Offline"}
            </Text>
          </Pressable>
        </View>

        {editingDraft && (
          <Pressable
            style={styles.cancelLink}
            onPress={onCancelEditDraft}
            disabled={isBusy}
          >
            <Text style={styles.cancelLinkText}>Cancel editing draft</Text>
          </Pressable>
        )}
      </View>

      <View style={styles.previewCard}>
        <Text style={styles.previewLabel}>Payload Preview (rev_1 answers)</Text>
        <Text style={styles.previewMono}>
          {JSON.stringify(previewAnswers, null, 2)}
        </Text>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 14, gap: 12, paddingBottom: 32 },
  card: {
    backgroundColor: "#FFFFFF",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#CBD5E1",
    padding: 14,
    gap: 12,
  },
  cardHeader: { gap: 2 },
  title: { fontSize: 17, fontWeight: "700", color: "#0F172A" },
  meta: { fontSize: 12, color: "#475569" },
  offlineBanner: {
    backgroundColor: "#FEF3C7",
    borderColor: "#F59E0B",
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
    gap: 3,
  },
  offlineBannerTitle: { fontSize: 13, fontWeight: "700", color: "#92400E" },
  offlineBannerText: { fontSize: 12, color: "#92400E" },
  field: { gap: 4 },
  row: { flexDirection: "row", gap: 10 },
  half: { flex: 1 },
  label: { fontSize: 13, fontWeight: "600", color: "#1E293B" },
  input: {
    borderWidth: 1,
    borderColor: "#94A3B8",
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 9,
    fontSize: 14,
    color: "#0F172A",
    backgroundColor: "#F8FAFC",
  },
  multiline: { minHeight: 72, textAlignVertical: "top" },
  errorBox: {
    backgroundColor: "#FEF2F2",
    borderColor: "#FCA5A5",
    borderWidth: 1,
    borderRadius: 8,
    padding: 9,
  },
  errorText: { fontSize: 13, fontWeight: "600", color: "#991B1B" },
  actions: { flexDirection: "row", gap: 10, marginTop: 4 },
  primaryBtn: {
    flex: 1,
    backgroundColor: "#1D4ED8",
    paddingVertical: 11,
    borderRadius: 8,
    alignItems: "center",
  },
  primaryBtnText: { color: "#FFFFFF", fontSize: 14, fontWeight: "700" },
  secondaryBtn: {
    flex: 1,
    backgroundColor: "#F1F5F9",
    borderWidth: 1,
    borderColor: "#94A3B8",
    paddingVertical: 11,
    borderRadius: 8,
    alignItems: "center",
  },
  secondaryBtnText: { color: "#0F172A", fontSize: 13, fontWeight: "600" },
  disabledBtn: { opacity: 0.6 },
  cancelLink: { alignItems: "center", paddingVertical: 4 },
  cancelLinkText: { color: "#475569", fontSize: 13, fontWeight: "600" },
  previewCard: {
    backgroundColor: "#F8FAFC",
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#E2E8F0",
    padding: 12,
    gap: 6,
  },
  previewLabel: { fontSize: 12, fontWeight: "700", color: "#475569" },
  previewMono: { fontSize: 11, color: "#334155", fontFamily: "monospace" },
});
