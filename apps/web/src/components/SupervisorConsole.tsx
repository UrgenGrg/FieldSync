"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { Submission, SubmissionStatus } from "@fieldsync/contracts";
import {
  API_BASE_URL,
  ApiClientError,
  fetchSubmissionById,
  fetchSubmissions,
} from "@/lib/api";
import {
  STATUS_META,
  formatTimestamp,
  getReceiptSummary,
  shortUuid,
} from "@/lib/formatting";
import { ReceiptBanner } from "./ReceiptBanner";
import { RequestRevisionForm } from "./RequestRevisionForm";
import { RevisionHistory } from "./RevisionHistory";
import styles from "./SupervisorConsole.module.css";

const POLL_INTERVAL_MS = 4000;

const SERVER_FILTER_STATUSES: readonly SubmissionStatus[] = [
  "SYNCED",
  "REVISION_REQUESTED",
  "DELIVERED_TO_DEVICE",
  "ACKNOWLEDGED_BY_ENUMERATOR",
  "REVISED_SUBMITTED",
];

export function SupervisorConsole() {
  const tableCaptionId = useId();

  const [submissions, setSubmissions] = useState<Submission[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<Submission | null>(null);

  const [statusFilter, setStatusFilter] = useState<"ALL" | SubmissionStatus>(
    "ALL"
  );
  const [enumeratorQuery, setEnumeratorQuery] = useState("");
  const [autoRefresh, setAutoRefresh] = useState(true);

  const [isLoadingList, setIsLoadingList] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isLoadingDetail, setIsLoadingDetail] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");

  // Supervisor inputs persisted across polling refreshes
  const [reviewerId, setReviewerId] = useState("sup-ramesh");
  const [draftNotes, setDraftNotes] = useState<Record<string, string>>({});

  const selectedIdRef = useRef<string | null>(null);
  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  const loadDetail = useCallback(
    async (submissionId: string, silent = false) => {
      if (!silent) {
        setIsLoadingDetail(true);
      }
      setDetailError(null);
      try {
        const fresh = await fetchSubmissionById(submissionId);
        if (selectedIdRef.current === submissionId) {
          setSelectedDetail(fresh);
        }
        setSubmissions((prev) =>
          prev.map((item) =>
            item.submission_id === fresh.submission_id ? fresh : item
          )
        );
      } catch (error) {
        if (selectedIdRef.current === submissionId) {
          setDetailError(
            error instanceof Error
              ? error.message
              : "Failed to load submission detail."
          );
        }
      } finally {
        if (!silent) {
          setIsLoadingDetail(false);
        }
      }
    },
    []
  );

  const loadSubmissions = useCallback(
    async (options?: { silent?: boolean; announce?: boolean }) => {
      const silent = options?.silent ?? false;
      if (!silent) {
        setIsRefreshing(true);
      }
      setListError(null);

      try {
        const list = await fetchSubmissions();
        setSubmissions(list);
        setLastSyncedAt(new Date().toISOString());

        const currentSelected = selectedIdRef.current;
        if (currentSelected) {
          const stillExists = list.some(
            (s) => s.submission_id === currentSelected
          );
          if (stillExists) {
            await loadDetail(currentSelected, true);
          } else {
            const fallbackId = list[0]?.submission_id ?? null;
            setSelectedId(fallbackId);
            setSelectedDetail(list[0] ?? null);
          }
        } else if (list.length > 0) {
          const firstId = list[0].submission_id;
          setSelectedId(firstId);
          setSelectedDetail(list[0]);
        }

        if (options?.announce) {
          setLiveAnnouncement(
            `Refreshed ${list.length} ${list.length === 1 ? "submission" : "submissions"}.`
          );
        }
      } catch (error) {
        const message =
          error instanceof ApiClientError
            ? error.message
            : error instanceof Error
              ? `${error.message} (check that apps/api is running at ${API_BASE_URL})`
              : "Failed to load submissions.";
        setListError(message);
      } finally {
        setIsLoadingList(false);
        if (!silent) {
          setIsRefreshing(false);
        }
      }
    },
    [loadDetail]
  );

  useEffect(() => {
    const controller = new AbortController();

    async function loadInitial() {
      try {
        const list = await fetchSubmissions(undefined, controller.signal);
        if (controller.signal.aborted) return;
        setSubmissions(list);
        setLastSyncedAt(new Date().toISOString());
        setListError(null);
        if (list.length > 0 && !selectedIdRef.current) {
          setSelectedId(list[0].submission_id);
          setSelectedDetail(list[0]);
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        const message =
          error instanceof ApiClientError
            ? error.message
            : error instanceof Error
              ? `${error.message} (check that apps/api is running at ${API_BASE_URL})`
              : "Failed to load submissions.";
        setListError(message);
      } finally {
        if (!controller.signal.aborted) {
          setIsLoadingList(false);
        }
      }
    }

    void loadInitial();
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = window.setInterval(() => {
      void loadSubmissions({ silent: true });
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [autoRefresh, loadSubmissions]);

  const filteredSubmissions = useMemo(() => {
    const query = enumeratorQuery.trim().toLowerCase();
    return submissions.filter((sub) => {
      if (statusFilter !== "ALL" && sub.status !== statusFilter) {
        return false;
      }
      if (query) {
        const matchesEnum = sub.enumerator_id.toLowerCase().includes(query);
        const matchesId = sub.submission_id.toLowerCase().includes(query);
        const matchesForm = sub.form_id.toLowerCase().includes(query);
        if (!matchesEnum && !matchesId && !matchesForm) {
          return false;
        }
      }
      return true;
    });
  }, [submissions, statusFilter, enumeratorQuery]);

  const summaryCounts = useMemo(() => {
    const counts = {
      total: submissions.length,
      synced: 0,
      notDelivered: 0,
      delivered: 0,
      acknowledged: 0,
      revised: 0,
    };
    for (const sub of submissions) {
      if (sub.status === "SYNCED") counts.synced += 1;
      if (sub.status === "REVISION_REQUESTED") counts.notDelivered += 1;
      if (sub.status === "DELIVERED_TO_DEVICE") counts.delivered += 1;
      if (sub.status === "ACKNOWLEDGED_BY_ENUMERATOR") counts.acknowledged += 1;
      if (sub.status === "REVISED_SUBMITTED") counts.revised += 1;
    }
    return counts;
  }, [submissions]);

  const activeSubmission = useMemo(() => {
    if (!selectedId) return null;
    if (selectedDetail && selectedDetail.submission_id === selectedId) {
      return selectedDetail;
    }
    return submissions.find((s) => s.submission_id === selectedId) ?? null;
  }, [selectedId, selectedDetail, submissions]);

  function handleSelectSubmission(submission: Submission) {
    setSelectedId(submission.submission_id);
    setSelectedDetail(submission);
    void loadDetail(submission.submission_id, false);
  }

  function handleRevisionRequested(updated: Submission) {
    setSelectedDetail(updated);
    setSubmissions((prev) =>
      prev.map((item) =>
        item.submission_id === updated.submission_id ? updated : item
      )
    );
    setLiveAnnouncement(
      `Revision requested for submission ${shortUuid(updated.submission_id)}.`
    );
  }

  return (
    <div className={styles.shell}>
      <div aria-live="polite" className="visually-hidden">
        {liveAnnouncement}
      </div>

      {/* Top Header */}
      <header className={styles.header}>
        <div className={styles.brandBlock}>
          <div className={styles.titleRow}>
            <h1 className={styles.appTitle}>FieldSync Supervisor Console</h1>
            <span className={styles.milestoneBadge}>N1 Sync &amp; Correction</span>
          </div>
          <p className={styles.subtitle}>
            API: <code className={styles.apiUrl}>{API_BASE_URL}</code>
            {lastSyncedAt && (
              <>
                {" · "}Last synced{" "}
                <time dateTime={lastSyncedAt}>
                  {formatTimestamp(lastSyncedAt)}
                </time>
              </>
            )}
          </p>
        </div>

        <div className={styles.headerControls}>
          <label className={styles.pollToggle}>
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.target.checked)}
            />
            <span>Auto-refresh (4s)</span>
          </label>
          <button
            type="button"
            className={styles.secondaryButton}
            onClick={() => void loadSubmissions({ announce: true })}
            disabled={isRefreshing}
          >
            {isRefreshing ? "Refreshing..." : "Refresh"}
          </button>
        </div>
      </header>

      {/* Lifecycle Summary Strip */}
      <section className={styles.kpiStrip} aria-label="Submission status summary">
        <div className={styles.kpiCard}>
          <span className={styles.kpiLabel}>Total</span>
          <strong className={styles.kpiValue}>{summaryCounts.total}</strong>
        </div>
        <div className={styles.kpiCard}>
          <span className={styles.kpiLabel}>Synced</span>
          <strong className={styles.kpiValue}>{summaryCounts.synced}</strong>
        </div>
        <div className={styles.kpiCard}>
          <span className={styles.kpiLabel}>Not Delivered</span>
          <strong className={styles.kpiValue}>
            {summaryCounts.notDelivered}
          </strong>
        </div>
        <div className={styles.kpiCard}>
          <span className={styles.kpiLabel}>Delivered to Device</span>
          <strong className={styles.kpiValue}>{summaryCounts.delivered}</strong>
        </div>
        <div className={styles.kpiCard}>
          <span className={styles.kpiLabel}>Acknowledged</span>
          <strong className={styles.kpiValue}>
            {summaryCounts.acknowledged}
          </strong>
        </div>
        <div className={styles.kpiCard}>
          <span className={styles.kpiLabel}>Revised Submitted</span>
          <strong className={styles.kpiValue}>{summaryCounts.revised}</strong>
        </div>
      </section>

      {listError && (
        <div role="alert" className={styles.errorBanner}>
          <strong>Unable to reach FieldSync API</strong>
          <p>{listError}</p>
        </div>
      )}

      {/* Split Master-Detail Workspace */}
      <main className={styles.workspace}>
        {/* Master Submissions List */}
        <section className={styles.masterPane} aria-label="Submissions list">
          <div className={styles.filterBar}>
            <div className={styles.filterGroup}>
              <label htmlFor="status-filter" className={styles.filterLabel}>
                Status
              </label>
              <select
                id="status-filter"
                className={styles.select}
                value={statusFilter}
                onChange={(e) =>
                  setStatusFilter(e.target.value as "ALL" | SubmissionStatus)
                }
              >
                <option value="ALL">All statuses ({submissions.length})</option>
                {SERVER_FILTER_STATUSES.map((st) => (
                  <option key={st} value={st}>
                    {STATUS_META[st].label} ({st})
                  </option>
                ))}
              </select>
            </div>

            <div className={styles.filterGroup}>
              <label htmlFor="enumerator-filter" className={styles.filterLabel}>
                Filter
              </label>
              <input
                id="enumerator-filter"
                type="search"
                className={styles.input}
                placeholder="Enumerator, form, or UUID..."
                value={enumeratorQuery}
                onChange={(e) => setEnumeratorQuery(e.target.value)}
              />
            </div>
          </div>

          <div
            tabIndex={0}
            role="region"
            aria-labelledby={tableCaptionId}
            className={styles.tableWrapper}
          >
            <table className={styles.submissionsTable}>
              <caption id={tableCaptionId} className="visually-hidden">
                FieldSync submissions list
              </caption>
              <thead>
                <tr>
                  <th scope="col">Submission</th>
                  <th scope="col">Enumerator</th>
                  <th scope="col">Lifecycle</th>
                  <th scope="col">Rev</th>
                  <th scope="col">Receipt</th>
                </tr>
              </thead>
              <tbody>
                {isLoadingList ? (
                  <tr>
                    <td colSpan={5} className={styles.emptyTableCell}>
                      Loading submissions from API...
                    </td>
                  </tr>
                ) : filteredSubmissions.length === 0 ? (
                  <tr>
                    <td colSpan={5} className={styles.emptyTableCell}>
                      {submissions.length === 0
                        ? "No submissions synced yet. Sync a submission from mobile or POST /submissions to begin."
                        : "No submissions match the current filter."}
                    </td>
                  </tr>
                ) : (
                  filteredSubmissions.map((sub) => {
                    const isSelected = sub.submission_id === selectedId;
                    const meta = STATUS_META[sub.status];
                    const receipt = getReceiptSummary(sub);

                    return (
                      <tr
                        key={sub.submission_id}
                        className={`${styles.submissionRow} ${
                          isSelected ? styles.submissionRowSelected : ""
                        }`}
                        onClick={() => handleSelectSubmission(sub)}
                      >
                        <th scope="row" className={styles.submissionIdCell}>
                          <button
                            type="button"
                            className={styles.rowSelectButton}
                            aria-current={isSelected ? "true" : undefined}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleSelectSubmission(sub);
                            }}
                          >
                            <code
                              className={styles.uuidShort}
                              title={sub.submission_id}
                            >
                              {shortUuid(sub.submission_id)}
                            </code>
                            <span className={styles.formIdSub}>
                              {sub.form_id}
                            </span>
                          </button>
                        </th>
                        <td data-label="Enumerator">
                          <code className={styles.monoInline}>
                            {sub.enumerator_id}
                          </code>
                        </td>
                        <td data-label="Lifecycle">
                          <span
                            className={`${styles.statusBadge} ${styles[`tone_${meta.tone}`]}`}
                            title={meta.description}
                          >
                            {sub.status}
                          </span>
                        </td>
                        <td data-label="Rev">
                          <code className={styles.revCount}>
                            rev_{sub.current_revision}
                          </code>
                        </td>
                        <td data-label="Receipt">
                          <span
                            className={`${styles.receiptChip} ${styles[`receipt_${receipt.stage}`]}`}
                            title={receipt.detail}
                          >
                            {receipt.label}
                          </span>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Detail Pane */}
        <section className={styles.detailPane} aria-label="Submission detail">
          {!activeSubmission ? (
            <div className={styles.emptyDetail}>
              <h2>Select a submission</h2>
              <p>
                Choose any submission on the left to inspect its delivery vs.
                acknowledgment receipt timestamps, review its append-only
                revision history, or request a revision.
              </p>
            </div>
          ) : (
            <>
              <div className={styles.detailHeader}>
                <div className={styles.detailTitleBlock}>
                  <div className={styles.detailTopLine}>
                    <span
                      className={`${styles.statusBadge} ${styles[`tone_${STATUS_META[activeSubmission.status].tone}`]}`}
                    >
                      {activeSubmission.status}
                    </span>
                    <code className={styles.revBadge}>
                      rev_{activeSubmission.current_revision}
                    </code>
                    {isLoadingDetail && (
                      <span className={styles.syncingTag}>Syncing…</span>
                    )}
                  </div>
                  <h2 className={styles.detailUuid}>
                    <code>{activeSubmission.submission_id}</code>
                  </h2>
                  <p className={styles.detailMeta}>
                    Form <strong>{activeSubmission.form_id}</strong> ·
                    Enumerator{" "}
                    <code className={styles.monoInline}>
                      {activeSubmission.enumerator_id}
                    </code>{" "}
                    · Updated {formatTimestamp(activeSubmission.updated_at)}
                  </p>
                </div>

                <button
                  type="button"
                  className={styles.secondaryButton}
                  onClick={() =>
                    void loadDetail(activeSubmission.submission_id, false)
                  }
                  disabled={isLoadingDetail}
                >
                  Reload detail
                </button>
              </div>

              {detailError && (
                <div role="alert" className={styles.errorBanner}>
                  <strong>Detail refresh warning</strong>
                  <p>{detailError}</p>
                </div>
              )}

              <ReceiptBanner submission={activeSubmission} />

              <RequestRevisionForm
                key={activeSubmission.submission_id}
                submission={activeSubmission}
                reviewerId={reviewerId}
                onReviewerIdChange={setReviewerId}
                reviewNote={draftNotes[activeSubmission.submission_id] ?? ""}
                onReviewNoteChange={(val) =>
                  setDraftNotes((prev) => ({
                    ...prev,
                    [activeSubmission.submission_id]: val,
                  }))
                }
                onRevisionRequested={handleRevisionRequested}
                onReloadSubmission={() =>
                  loadDetail(activeSubmission.submission_id, false)
                }
              />

              <RevisionHistory submission={activeSubmission} />
            </>
          )}
        </section>
      </main>
    </div>
  );
}
