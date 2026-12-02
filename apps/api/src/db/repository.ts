import type {
  AcknowledgeCorrectionRequest,
  MarkDeliveredRequest,
  RequestRevisionRequest,
  ResubmitRevisionRequest,
  ResubmitRevisionResponse,
  Submission,
  SubmissionStatus,
  SyncSubmissionRequest,
  SyncSubmissionResponse,
} from "@fieldsync/contracts";

export interface SubmissionFilter {
  status?: SubmissionStatus;
  enumerator_id?: string;
}

export interface RevisionCycleRecord {
  submission_id: string;
  flagged_revision: number;
  reviewer_id: string;
  review_note: string;
  requested_at: string;
  delivered_at: string | null;
  acknowledged_at: string | null;
}

export interface SubmissionRepository {
  syncSubmission(req: SyncSubmissionRequest): Promise<SyncSubmissionResponse>;
  listSubmissions(filter?: SubmissionFilter): Promise<Submission[]>;
  getSubmissionById(submissionId: string): Promise<Submission | null>;
  requestRevision(req: RequestRevisionRequest): Promise<Submission>;
  listEnumeratorCorrections(enumeratorId: string): Promise<Submission[]>;
  markDelivered(req: MarkDeliveredRequest): Promise<Submission>;
  acknowledgeCorrection(req: AcknowledgeCorrectionRequest): Promise<Submission>;
  resubmitRevision(
    req: ResubmitRevisionRequest
  ): Promise<ResubmitRevisionResponse>;
  getRevisionCycles(submissionId: string): Promise<RevisionCycleRecord[]>;
  close?(): Promise<void>;
}
