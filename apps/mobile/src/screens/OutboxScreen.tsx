import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { StatusBadge } from "../components/StatusBadge";
import type { LocalSubmissionRecord, OutboxQueueItem } from "../sync/sync";
import { formatTimestamp, shortUuid } from "../utils/formatting";

interface OutboxScreenProps {
  submissions: LocalSubmissionRecord[];
  outboxItems: OutboxQueueItem[];
  isOnline: boolean;
  isBusy: boolean;
  onPushOutbox: () => Promise<void>;
  onRetryItem: (outboxId: number) => Promise<void>;
  onEditDraft: (submission: LocalSubmissionRecord) => void;
  onQueueDraft: (submissionId: string) => Promise<void>;
  onReloadFromServer: (submissionId: string) => Promise<void>;
}

export function OutboxScreen({
  submissions,
  outboxItems,
  isOnline,
  isBusy,
  onPushOutbox,
  onRetryItem,
  onEditDraft,
  onQueueDraft,
  onReloadFromServer,
}: OutboxScreenProps) {
  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
    >
      {/* Outbox Queue Section */}
      <View style={styles.sectionHeader}>
        <View style={styles.sectionHeaderText}>
          <Text style={styles.sectionTitle}>
            Outbox Queue ({outboxItems.length})
          </Text>
          <Text style={styles.sectionSub}>
            FIFO mutations preserving idempotency keys across retries
          </Text>
        </View>
        <Pressable
          style={[
            styles.actionBtn,
            (!isOnline || isBusy || outboxItems.length === 0) &&
              styles.disabledBtn,
          ]}
          disabled={!isOnline || isBusy || outboxItems.length === 0}
          onPress={() => void onPushOutbox()}
        >
          <Text style={styles.actionBtnText}>Push Outbox</Text>
        </Pressable>
      </View>

      {outboxItems.length === 0 ? (
        <View style={styles.emptyCard}>
          <Text style={styles.emptyText}>
            Outbox is empty — all queued mutations have synced.
          </Text>
        </View>
      ) : (
        outboxItems.map((item) => (
          <View
            key={item.id}
            style={[
              styles.itemCard,
              item.status === "CONFLICT" && styles.conflictCard,
              item.status === "FAILED" && styles.failedCard,
            ]}
          >
            <View style={styles.rowBetween}>
              <Text style={styles.opBadge}>{item.operation}</Text>
              <Text style={styles.statusText}>
                {item.status} · attempts: {item.attempts}
              </Text>
            </View>
            <Text style={styles.monoLine}>
              Submission: {shortUuid(item.submission_id)}
            </Text>
            <Text style={styles.monoLine}>Key: {item.idempotency_key}</Text>
            {item.last_error && (
              <Text style={styles.errorText}>{item.last_error}</Text>
            )}

            <View style={styles.itemActions}>
              {item.status === "FAILED" && (
                <Pressable
                  style={[
                    styles.smallPrimaryBtn,
                    (!isOnline || isBusy) && styles.disabledBtn,
                  ]}
                  disabled={!isOnline || isBusy}
                  onPress={() => void onRetryItem(item.id)}
                >
                  <Text style={styles.smallPrimaryText}>
                    Retry (Same Key)
                  </Text>
                </Pressable>
              )}
              {item.status === "CONFLICT" && (
                <Pressable
                  style={[
                    styles.smallDangerBtn,
                    (!isOnline || isBusy) && styles.disabledBtn,
                  ]}
                  disabled={!isOnline || isBusy}
                  onPress={() => void onReloadFromServer(item.submission_id)}
                >
                  <Text style={styles.smallDangerText}>
                    Reload Latest from Server
                  </Text>
                </Pressable>
              )}
            </View>
          </View>
        ))
      )}

      {/* Local Submissions Section */}
      <View style={styles.sectionHeader}>
        <View>
          <Text style={styles.sectionTitle}>
            Local Submissions ({submissions.length})
          </Text>
          <Text style={styles.sectionSub}>
            Persisted in expo-sqlite with separate delivered_at / acknowledged_at
          </Text>
        </View>
      </View>

      {submissions.length === 0 ? (
        <View style={styles.emptyCard}>
          <Text style={styles.emptyText}>
            No local submissions yet. Create one in the New Form tab.
          </Text>
        </View>
      ) : (
        submissions.map((sub) => (
          <View key={sub.submission_id} style={styles.itemCard}>
            <View style={styles.rowBetween}>
              <StatusBadge status={sub.status} />
              <Text style={styles.revTag}>rev_{sub.current_revision}</Text>
            </View>

            <Text style={styles.monoLine} numberOfLines={1}>
              ID: {sub.submission_id}
            </Text>
            <Text style={styles.summaryLine}>
              {String(sub.answers.household_name ?? "(unnamed)")} ·{" "}
              {String(sub.answers.village ?? "—")} · size{" "}
              {String(sub.answers.household_size ?? "—")}
            </Text>
            <Text style={styles.metaLine}>
              Updated: {formatTimestamp(sub.updated_at)}
            </Text>

            {(sub.delivered_at || sub.acknowledged_at) && (
              <View style={styles.receiptMini}>
                <Text style={styles.metaLine}>
                  delivered_at: {formatTimestamp(sub.delivered_at)}
                </Text>
                <Text style={styles.metaLine}>
                  acknowledged_at:{" "}
                  {sub.acknowledged_at
                    ? formatTimestamp(sub.acknowledged_at)
                    : "null (pending)"}
                </Text>
              </View>
            )}

            {sub.conflict && (
              <View style={styles.conflictBox}>
                <Text style={styles.conflictTitle}>
                  409 Conflict ({sub.conflict.code})
                </Text>
                <Text style={styles.conflictBody}>{sub.conflict.message}</Text>
              </View>
            )}

            <View style={styles.itemActions}>
              {sub.status === "DRAFT" && (
                <>
                  <Pressable
                    style={styles.smallSecondaryBtn}
                    disabled={isBusy}
                    onPress={() => onEditDraft(sub)}
                  >
                    <Text style={styles.smallSecondaryText}>Edit Draft</Text>
                  </Pressable>
                  <Pressable
                    style={styles.smallPrimaryBtn}
                    disabled={isBusy}
                    onPress={() => void onQueueDraft(sub.submission_id)}
                  >
                    <Text style={styles.smallPrimaryText}>
                      {isOnline ? "Queue & Sync" : "Queue Offline"}
                    </Text>
                  </Pressable>
                </>
              )}

              {sub.status !== "DRAFT" && sub.status !== "QUEUED_OFFLINE" && (
                <Pressable
                  style={[
                    styles.smallSecondaryBtn,
                    (!isOnline || isBusy) && styles.disabledBtn,
                  ]}
                  disabled={!isOnline || isBusy}
                  onPress={() => void onReloadFromServer(sub.submission_id)}
                >
                  <Text style={styles.smallSecondaryText}>
                    Refresh from Server
                  </Text>
                </Pressable>
              )}
            </View>
          </View>
        ))
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 14, gap: 10, paddingBottom: 32 },
  sectionHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginTop: 4,
    gap: 10,
  },
  sectionHeaderText: { flex: 1 },
  sectionTitle: { fontSize: 16, fontWeight: "700", color: "#0F172A" },
  sectionSub: { fontSize: 12, color: "#475569" },
  actionBtn: {
    backgroundColor: "#1D4ED8",
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
  },
  actionBtnText: { color: "#FFFFFF", fontSize: 12, fontWeight: "700" },
  disabledBtn: { opacity: 0.5 },
  emptyCard: {
    backgroundColor: "#FFFFFF",
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#E2E8F0",
    padding: 16,
    alignItems: "center",
  },
  emptyText: { fontSize: 13, color: "#64748B", textAlign: "center" },
  itemCard: {
    backgroundColor: "#FFFFFF",
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#CBD5E1",
    padding: 12,
    gap: 6,
  },
  failedCard: { borderColor: "#F59E0B", backgroundColor: "#FFFBEB" },
  conflictCard: { borderColor: "#EF4444", backgroundColor: "#FEF2F2" },
  rowBetween: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 8,
  },
  opBadge: {
    fontSize: 11,
    fontWeight: "700",
    color: "#1E3A8A",
    backgroundColor: "#DBEAFE",
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 5,
  },
  statusText: { fontSize: 11, fontWeight: "600", color: "#475569" },
  revTag: {
    fontSize: 12,
    fontWeight: "700",
    color: "#0F172A",
    backgroundColor: "#F1F5F9",
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 5,
  },
  monoLine: { fontSize: 11, color: "#334155", fontFamily: "monospace" },
  summaryLine: { fontSize: 14, fontWeight: "600", color: "#0F172A" },
  metaLine: { fontSize: 12, color: "#475569" },
  receiptMini: {
    backgroundColor: "#F8FAFC",
    borderRadius: 6,
    padding: 7,
    gap: 2,
  },
  errorText: { fontSize: 12, fontWeight: "600", color: "#991B1B" },
  conflictBox: {
    backgroundColor: "#FEF2F2",
    borderColor: "#FCA5A5",
    borderWidth: 1,
    borderRadius: 6,
    padding: 8,
    gap: 2,
  },
  conflictTitle: { fontSize: 12, fontWeight: "700", color: "#991B1B" },
  conflictBody: { fontSize: 12, color: "#7F1D1D" },
  itemActions: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 4 },
  smallPrimaryBtn: {
    backgroundColor: "#1D4ED8",
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 7,
  },
  smallPrimaryText: { color: "#FFFFFF", fontSize: 12, fontWeight: "700" },
  smallSecondaryBtn: {
    backgroundColor: "#F1F5F9",
    borderWidth: 1,
    borderColor: "#94A3B8",
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 7,
  },
  smallSecondaryText: { color: "#0F172A", fontSize: 12, fontWeight: "600" },
  smallDangerBtn: {
    backgroundColor: "#DC2626",
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 7,
  },
  smallDangerText: { color: "#FFFFFF", fontSize: 12, fontWeight: "700" },
});
