import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import NetInfo from "@react-native-community/netinfo";
import type { SQLiteDatabase } from "expo-sqlite";
import type { SubmissionAnswers } from "@fieldsync/contracts";
import {
  DEFAULT_API_BASE_URL,
  DEFAULT_ENUMERATOR_ID,
  getDatabase,
  getSetting,
  setSetting,
} from "./src/db/database";
import { CorrectionsScreen } from "./src/screens/CorrectionsScreen";
import { NewSubmissionScreen } from "./src/screens/NewSubmissionScreen";
import { OutboxScreen } from "./src/screens/OutboxScreen";
import {
  acknowledgeCorrection,
  listLocalCorrections,
  listLocalSubmissions,
  listOutboxItems,
  pullCorrectionsAndMarkDelivered,
  pushOutbox,
  queueDraftForSync,
  queueResubmission,
  reloadSubmissionFromServer,
  retryOutboxItem,
  saveDraft,
  syncAll,
  type LocalSubmissionRecord,
  type OutboxQueueItem,
} from "./src/sync/sync";
import {
  HOUSEHOLD_FORM_ID,
  formValuesToAnswers,
  type HouseholdFormValues,
} from "./src/utils/formatting";

type ActiveTab = "new" | "outbox" | "corrections";

export default function App() {
  const [db, setDb] = useState<SQLiteDatabase | null>(null);
  const [activeTab, setActiveTab] = useState<ActiveTab>("new");

  const [apiBaseUrl, setApiBaseUrl] = useState(DEFAULT_API_BASE_URL);
  const [enumeratorId, setEnumeratorId] = useState(DEFAULT_ENUMERATOR_ID);
  const [showSettings, setShowSettings] = useState(false);

  const [deviceOnline, setDeviceOnline] = useState(true);
  const [simulatedOffline, setSimulatedOffline] = useState(false);
  const effectiveOnline = deviceOnline && !simulatedOffline;

  const [submissions, setSubmissions] = useState<LocalSubmissionRecord[]>([]);
  const [corrections, setCorrections] = useState<LocalSubmissionRecord[]>([]);
  const [outboxItems, setOutboxItems] = useState<OutboxQueueItem[]>([]);
  const [editingDraft, setEditingDraft] =
    useState<LocalSubmissionRecord | null>(null);

  const [isBusy, setIsBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const wasOnlineRef = useRef<boolean>(effectiveOnline);

  const refreshLocalState = useCallback(
    async (database: SQLiteDatabase, enumId: string) => {
      const [allSubs, corrList, queue] = await Promise.all([
        listLocalSubmissions(database, enumId),
        listLocalCorrections(database, enumId),
        listOutboxItems(database),
      ]);
      setSubmissions(allSubs);
      setCorrections(corrList);
      setOutboxItems(queue);
    },
    []
  );

  // Initialize expo-sqlite & persisted settings once on mount
  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const database = await getDatabase();
        const [savedUrl, savedEnum] = await Promise.all([
          getSetting(database, "api_base_url", DEFAULT_API_BASE_URL),
          getSetting(database, "enumerator_id", DEFAULT_ENUMERATOR_ID),
        ]);
        if (!mounted) return;
        setDb(database);
        setApiBaseUrl(savedUrl);
        setEnumeratorId(savedEnum);
        await refreshLocalState(database, savedEnum);
      } catch (err) {
        if (mounted) {
          setErrorMessage(
            err instanceof Error ? err.message : "Failed to initialize SQLite."
          );
        }
      }
    })();

    return () => {
      mounted = false;
    };
  }, [refreshLocalState]);

  // Monitor real device connectivity via NetInfo
  useEffect(() => {
    const unsubscribe = NetInfo.addEventListener((state) => {
      const connected = Boolean(
        state.isConnected && state.isInternetReachable !== false
      );
      setDeviceOnline(connected);
    });
    return () => unsubscribe();
  }, []);

  const runAction = useCallback(
    async (label: string, fn: (database: SQLiteDatabase) => Promise<string>) => {
      if (!db) return;
      setIsBusy(true);
      setErrorMessage(null);
      try {
        const message = await fn(db);
        await refreshLocalState(db, enumeratorId);
        setStatusMessage(message);
      } catch (err) {
        setErrorMessage(
          err instanceof Error ? `${label}: ${err.message}` : `${label} failed.`
        );
      } finally {
        setIsBusy(false);
      }
    },
    [db, enumeratorId, refreshLocalState]
  );

  // Automatically sync outbox + pull corrections when transitioning offline -> online
  useEffect(() => {
    const prev = wasOnlineRef.current;
    wasOnlineRef.current = effectiveOnline;
    if (!prev && effectiveOnline && db) {
      void runAction("Auto-sync", async (database) => {
        const result = await syncAll(database, apiBaseUrl, enumeratorId);
        return `Back online — pushed ${result.push.succeeded}, pulled ${result.pull.fetched} corrections (${result.pull.markedDelivered} delivered).`;
      });
    }
  }, [effectiveOnline, db, apiBaseUrl, enumeratorId, runAction]);

  async function handleSaveSettings() {
    if (!db) return;
    const cleanUrl = apiBaseUrl.trim().replace(/\/+$/, "") || DEFAULT_API_BASE_URL;
    const cleanEnum = enumeratorId.trim() || DEFAULT_ENUMERATOR_ID;
    setApiBaseUrl(cleanUrl);
    setEnumeratorId(cleanEnum);
    await Promise.all([
      setSetting(db, "api_base_url", cleanUrl),
      setSetting(db, "enumerator_id", cleanEnum),
    ]);
    await refreshLocalState(db, cleanEnum);
    setShowSettings(false);
    setStatusMessage(`Saved API (${cleanUrl}) and enumerator (${cleanEnum}).`);
  }

  async function handleSaveDraft(values: HouseholdFormValues, draftId?: string) {
    await runAction("Save draft", async (database) => {
      const saved = await saveDraft(database, {
        submissionId: draftId,
        formId: HOUSEHOLD_FORM_ID,
        enumeratorId,
        answers: formValuesToAnswers(values),
      });
      setEditingDraft(null);
      return `Saved DRAFT locally (${saved.submission_id.slice(0, 8)}…).`;
    });
  }

  async function handleQueueAndSync(
    values: HouseholdFormValues,
    draftId?: string
  ) {
    await runAction("Queue submission", async (database) => {
      const saved = await saveDraft(database, {
        submissionId: draftId,
        formId: HOUSEHOLD_FORM_ID,
        enumeratorId,
        answers: formValuesToAnswers(values),
      });
      await queueDraftForSync(database, saved.submission_id);
      setEditingDraft(null);

      if (effectiveOnline) {
        const push = await pushOutbox(database, apiBaseUrl);
        if (push.succeeded > 0) {
          return `Synced to server as SYNCED (rev_1).`;
        }
        if (push.conflicts > 0) {
          return `409 Conflict detected — inspect Outbox for details.`;
        }
        return `Queued offline; sync failed and is ready to retry safely.`;
      }
      return `Queued locally as QUEUED_OFFLINE (will sync when online).`;
    });
  }

  async function handleQueueExistingDraft(submissionId: string) {
    await runAction("Queue draft", async (database) => {
      await queueDraftForSync(database, submissionId);
      if (effectiveOnline) {
        const push = await pushOutbox(database, apiBaseUrl);
        return push.succeeded > 0
          ? "Draft synced to server (SYNCED)."
          : "Queued offline; retry when server is reachable.";
      }
      return "Draft moved to QUEUED_OFFLINE.";
    });
  }

  async function handleSyncNow() {
    if (!effectiveOnline) {
      setErrorMessage("Turn off Simulated Offline (and connect) before syncing.");
      return;
    }
    await runAction("Sync", async (database) => {
      const res = await syncAll(database, apiBaseUrl, enumeratorId);
      return `Sync complete: ${res.push.succeeded} pushed (${res.push.conflicts} conflicts, ${res.push.failed} failed), ${res.pull.fetched} corrections pulled (${res.pull.markedDelivered} delivered).`;
    });
  }

  async function handlePushOutbox() {
    await runAction("Push outbox", async (database) => {
      const push = await pushOutbox(database, apiBaseUrl);
      return `Outbox push: ${push.succeeded} succeeded, ${push.replayed} replayed, ${push.failed} failed, ${push.conflicts} conflicts.`;
    });
  }

  async function handleRetryOutboxItem(outboxId: number) {
    await runAction("Retry item", async (database) => {
      const push = await retryOutboxItem(database, apiBaseUrl, outboxId);
      return push.succeeded > 0
        ? `Retry succeeded${push.replayed > 0 ? " (idempotent replay)" : ""}.`
        : `Retry did not complete (${push.conflicts} conflicts, ${push.failed} failed).`;
    });
  }

  async function handlePullCorrections() {
    await runAction("Pull corrections", async (database) => {
      const pull = await pullCorrectionsAndMarkDelivered(
        database,
        apiBaseUrl,
        enumeratorId
      );
      return `Pulled ${pull.fetched} corrections (${pull.markedDelivered} marked DELIVERED_TO_DEVICE; acknowledged_at stays null).`;
    });
  }

  async function handleAcknowledge(submissionId: string) {
    await runAction("Acknowledge", async (database) => {
      const res = await acknowledgeCorrection(
        database,
        apiBaseUrl,
        submissionId,
        enumeratorId,
        { isOnline: effectiveOnline }
      );
      if (effectiveOnline && res.pushSummary && res.pushSummary.succeeded > 0) {
        return "Acknowledged! acknowledged_at recorded on server. Editing unlocked.";
      }
      return "Acknowledged locally (queued for sync). Editing unlocked.";
    });
  }

  async function handleResubmit(
    submissionId: string,
    updatedAnswers: SubmissionAnswers
  ) {
    await runAction("Resubmit", async (database) => {
      const res = await queueResubmission(
        database,
        apiBaseUrl,
        submissionId,
        updatedAnswers,
        { isOnline: effectiveOnline }
      );
      if (effectiveOnline && res.pushSummary) {
        if (res.pushSummary.conflicts > 0) {
          return "409 Conflict returned by server — see conflict banner to reload.";
        }
        if (res.pushSummary.succeeded > 0) {
          return `Resubmitted as rev_${res.submission.current_revision} (REVISED_SUBMITTED).`;
        }
        return "Resubmission queued; network error occurred (safe to retry).";
      }
      return "Resubmission queued offline with unique idempotency key.";
    });
  }

  async function handleReloadFromServer(submissionId: string) {
    await runAction("Reload submission", async (database) => {
      const fresh = await reloadSubmissionFromServer(
        database,
        apiBaseUrl,
        submissionId
      );
      return `Reloaded from server: ${fresh.status} (rev_${fresh.current_revision}).`;
    });
  }

  const actionableCorrectionsCount = corrections.filter(
    (c) => c.status !== "REVISED_SUBMITTED"
  ).length;

  if (!db) {
    return (
      <SafeAreaProvider>
        <SafeAreaView style={styles.loadingRoot}>
          <ActivityIndicator size="large" color="#1D4ED8" />
          <Text style={styles.loadingText}>Opening local SQLite database…</Text>
          {errorMessage && (
            <Text style={styles.errorBannerText}>{errorMessage}</Text>
          )}
        </SafeAreaView>
      </SafeAreaProvider>
    );
  }

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.root} edges={["top", "left", "right", "bottom"]}>
      <StatusBar style="dark" />

      {/* Top Header & Offline Toggle */}
      <View style={styles.header}>
        <View style={styles.headerTop}>
          <View>
            <Text style={styles.appTitle}>FieldSync Mobile (N1)</Text>
            <Text style={styles.headerMeta}>
              {enumeratorId} · {apiBaseUrl}
            </Text>
          </View>
          <View style={styles.headerRight}>
            <Pressable
              style={styles.settingsToggleBtn}
              onPress={() => setShowSettings((prev) => !prev)}
            >
              <Text style={styles.settingsToggleText}>
                {showSettings ? "Hide Setup" : "API / User"}
              </Text>
            </Pressable>
            <Pressable
              style={[
                styles.syncBtn,
                (!effectiveOnline || isBusy) && styles.disabledBtn,
              ]}
              disabled={!effectiveOnline || isBusy}
              onPress={() => void handleSyncNow()}
            >
              <Text style={styles.syncBtnText}>
                {isBusy ? "Syncing…" : "Sync Now"}
              </Text>
            </Pressable>
          </View>
        </View>

        <View style={styles.connectivityBar}>
          <View
            style={[
              styles.connPill,
              effectiveOnline ? styles.connOnline : styles.connOffline,
            ]}
          >
            <Text
              style={[
                styles.connText,
                effectiveOnline ? styles.connOnlineText : styles.connOfflineText,
              ]}
            >
              {effectiveOnline
                ? "ONLINE"
                : simulatedOffline
                  ? "SIMULATED OFFLINE"
                  : "DEVICE OFFLINE"}
            </Text>
          </View>

          <View style={styles.switchGroup}>
            <Text style={styles.switchLabel}>Simulate Offline</Text>
            <Switch
              value={simulatedOffline}
              onValueChange={setSimulatedOffline}
              trackColor={{ false: "#CBD5E1", true: "#F59E0B" }}
            />
          </View>
        </View>

        {showSettings && (
          <View style={styles.settingsBox}>
            <Text style={styles.settingsHint}>
              On a real phone with Expo Go, use your computer&apos;s LAN IP
              (e.g. http://192.168.1.10:3001).
            </Text>
            <TextInput
              style={styles.settingsInput}
              placeholder="API Base URL"
              autoCapitalize="none"
              autoCorrect={false}
              value={apiBaseUrl}
              onChangeText={setApiBaseUrl}
            />
            <TextInput
              style={styles.settingsInput}
              placeholder="Enumerator ID (e.g. enum-sita)"
              autoCapitalize="none"
              autoCorrect={false}
              value={enumeratorId}
              onChangeText={setEnumeratorId}
            />
            <Pressable
              style={styles.saveSettingsBtn}
              onPress={() => void handleSaveSettings()}
            >
              <Text style={styles.saveSettingsText}>Save Settings</Text>
            </Pressable>
          </View>
        )}

        {statusMessage && (
          <View style={styles.statusBanner}>
            <Text style={styles.statusBannerText}>{statusMessage}</Text>
          </View>
        )}

        {errorMessage && (
          <View style={styles.errorBanner}>
            <Text style={styles.errorBannerText}>{errorMessage}</Text>
          </View>
        )}
      </View>

      {/* 3-Tab Navigation */}
      <View style={styles.tabBar}>
        <Pressable
          style={[styles.tabBtn, activeTab === "new" && styles.tabBtnActive]}
          onPress={() => setActiveTab("new")}
        >
          <Text
            style={[
              styles.tabText,
              activeTab === "new" && styles.tabTextActive,
            ]}
          >
            New Form
          </Text>
        </Pressable>

        <Pressable
          style={[styles.tabBtn, activeTab === "outbox" && styles.tabBtnActive]}
          onPress={() => setActiveTab("outbox")}
        >
          <Text
            style={[
              styles.tabText,
              activeTab === "outbox" && styles.tabTextActive,
            ]}
          >
            Outbox ({outboxItems.length})
          </Text>
        </Pressable>

        <Pressable
          style={[
            styles.tabBtn,
            activeTab === "corrections" && styles.tabBtnActive,
          ]}
          onPress={() => setActiveTab("corrections")}
        >
          <Text
            style={[
              styles.tabText,
              activeTab === "corrections" && styles.tabTextActive,
            ]}
          >
            Corrections ({actionableCorrectionsCount})
          </Text>
        </Pressable>
      </View>

      {/* Active Screen */}
      <View style={styles.screenArea}>
        {activeTab === "new" && (
          <NewSubmissionScreen
            enumeratorId={enumeratorId}
            isOnline={effectiveOnline}
            editingDraft={editingDraft}
            isBusy={isBusy}
            onSaveDraft={handleSaveDraft}
            onQueueAndSync={handleQueueAndSync}
            onCancelEditDraft={() => setEditingDraft(null)}
          />
        )}

        {activeTab === "outbox" && (
          <OutboxScreen
            submissions={submissions}
            outboxItems={outboxItems}
            isOnline={effectiveOnline}
            isBusy={isBusy}
            onPushOutbox={handlePushOutbox}
            onRetryItem={handleRetryOutboxItem}
            onEditDraft={(sub) => {
              setEditingDraft(sub);
              setActiveTab("new");
            }}
            onQueueDraft={handleQueueExistingDraft}
            onReloadFromServer={handleReloadFromServer}
          />
        )}

        {activeTab === "corrections" && (
          <CorrectionsScreen
            corrections={corrections}
            enumeratorId={enumeratorId}
            isOnline={effectiveOnline}
            isBusy={isBusy}
            onPullCorrections={handlePullCorrections}
            onAcknowledge={handleAcknowledge}
            onResubmit={handleResubmit}
            onReloadFromServer={handleReloadFromServer}
          />
        )}
      </View>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: "#F1F5F9",
  },
  loadingRoot: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    gap: 10,
    backgroundColor: "#F1F5F9",
    padding: 20,
  },
  loadingText: { fontSize: 14, color: "#334155", fontWeight: "600" },
  header: {
    backgroundColor: "#FFFFFF",
    borderBottomWidth: 1,
    borderBottomColor: "#CBD5E1",
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 8,
  },
  headerTop: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 8,
  },
  appTitle: { fontSize: 17, fontWeight: "800", color: "#0F172A" },
  headerMeta: { fontSize: 11, color: "#64748B" },
  headerRight: { flexDirection: "row", gap: 8, alignItems: "center" },
  settingsToggleBtn: {
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 7,
    borderWidth: 1,
    borderColor: "#94A3B8",
    backgroundColor: "#F8FAFC",
  },
  settingsToggleText: { fontSize: 12, fontWeight: "600", color: "#334155" },
  syncBtn: {
    backgroundColor: "#1D4ED8",
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 7,
  },
  syncBtnText: { color: "#FFFFFF", fontSize: 12, fontWeight: "700" },
  disabledBtn: { opacity: 0.5 },
  connectivityBar: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  connPill: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
  },
  connOnline: { backgroundColor: "#DCFCE7" },
  connOffline: { backgroundColor: "#FEF3C7" },
  connText: { fontSize: 11, fontWeight: "800" },
  connOnlineText: { color: "#166534" },
  connOfflineText: { color: "#92400E" },
  switchGroup: { flexDirection: "row", alignItems: "center", gap: 6 },
  switchLabel: { fontSize: 12, fontWeight: "600", color: "#334155" },
  settingsBox: {
    backgroundColor: "#F8FAFC",
    borderWidth: 1,
    borderColor: "#CBD5E1",
    borderRadius: 8,
    padding: 10,
    gap: 8,
  },
  settingsHint: { fontSize: 11, color: "#475569" },
  settingsInput: {
    borderWidth: 1,
    borderColor: "#94A3B8",
    borderRadius: 7,
    paddingHorizontal: 10,
    paddingVertical: 7,
    fontSize: 13,
    backgroundColor: "#FFFFFF",
    color: "#0F172A",
  },
  saveSettingsBtn: {
    backgroundColor: "#0F172A",
    paddingVertical: 8,
    borderRadius: 7,
    alignItems: "center",
  },
  saveSettingsText: { color: "#FFFFFF", fontSize: 12, fontWeight: "700" },
  statusBanner: {
    backgroundColor: "#EFF6FF",
    borderColor: "#93C5FD",
    borderWidth: 1,
    borderRadius: 7,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  statusBannerText: { fontSize: 12, fontWeight: "600", color: "#1E3A8A" },
  errorBanner: {
    backgroundColor: "#FEF2F2",
    borderColor: "#FCA5A5",
    borderWidth: 1,
    borderRadius: 7,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  errorBannerText: { fontSize: 12, fontWeight: "600", color: "#991B1B" },
  tabBar: {
    flexDirection: "row",
    backgroundColor: "#FFFFFF",
    borderBottomWidth: 1,
    borderBottomColor: "#CBD5E1",
  },
  tabBtn: {
    flex: 1,
    paddingVertical: 11,
    alignItems: "center",
    borderBottomWidth: 3,
    borderBottomColor: "transparent",
  },
  tabBtnActive: { borderBottomColor: "#1D4ED8" },
  tabText: { fontSize: 13, fontWeight: "600", color: "#64748B" },
  tabTextActive: { color: "#1D4ED8", fontWeight: "700" },
  screenArea: { flex: 1 },
});
