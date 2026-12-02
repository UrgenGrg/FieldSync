import type {
  InvalidStateTransitionError,
  RevisionConflictError,
} from "@fieldsync/contracts";

export type StandardApiErrorPayload = {
  code: string;
  status: number;
  message: string;
  submission_id?: string;
  details?: unknown;
};

export type ApiErrorPayload =
  | RevisionConflictError
  | InvalidStateTransitionError
  | StandardApiErrorPayload;

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly payload: ApiErrorPayload;

  constructor(payload: ApiErrorPayload) {
    super(payload.message);
    this.name = "ApiError";
    this.status = payload.status;
    this.code = payload.code;
    this.payload = payload;
  }
}

export function notFoundError(submissionId: string): ApiError {
  return new ApiError({
    code: "SUBMISSION_NOT_FOUND",
    status: 404,
    submission_id: submissionId,
    message: `Submission ${submissionId} was not found.`,
  });
}

export function idempotencyConflictError(
  submissionId: string,
  operation: "INITIAL_SYNC" | "RESUBMIT",
  idempotencyKey: string
): ApiError {
  return new ApiError({
    code: "IDEMPOTENCY_KEY_CONFLICT",
    status: 409,
    submission_id: submissionId,
    message: `Idempotency key "${idempotencyKey}" was already used for ${operation} on submission ${submissionId} with a different request payload.`,
  });
}

export function duplicateSubmissionIdError(submissionId: string): ApiError {
  return new ApiError({
    code: "DUPLICATE_SUBMISSION_ID",
    status: 409,
    submission_id: submissionId,
    message: `Submission ${submissionId} already exists with a different idempotency_key.`,
  });
}

export function forbiddenEnumeratorError(
  submissionId: string,
  enumeratorId: string
): ApiError {
  return new ApiError({
    code: "FORBIDDEN_ENUMERATOR",
    status: 403,
    submission_id: submissionId,
    message: `Enumerator "${enumeratorId}" is not authorized to acknowledge submission ${submissionId}.`,
  });
}

export function invalidTimestampOrderError(
  submissionId: string,
  deliveredAt: string,
  acknowledgedAt: string
): ApiError {
  return new ApiError({
    code: "INVALID_TIMESTAMP_ORDER",
    status: 400,
    submission_id: submissionId,
    message: `acknowledged_at (${acknowledgedAt}) cannot precede delivered_at (${deliveredAt}).`,
  });
}

export function submissionIdMismatchError(
  pathId: string,
  bodyId: string
): ApiError {
  return new ApiError({
    code: "SUBMISSION_ID_MISMATCH",
    status: 400,
    submission_id: pathId,
    message: `Body submission_id (${bodyId}) does not match URL path parameter (${pathId}).`,
  });
}

export function validationError(message: string, details?: unknown): ApiError {
  return new ApiError({
    code: "VALIDATION_ERROR",
    status: 400,
    message,
    ...(details !== undefined ? { details } : {}),
  });
}
