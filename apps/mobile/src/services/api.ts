import {
  AcknowledgeCorrectionRequestSchema,
  InvalidStateTransitionErrorSchema,
  MarkDeliveredRequestSchema,
  ResubmitRevisionRequestSchema,
  ResubmitRevisionResponseSchema,
  RevisionConflictErrorSchema,
  SubmissionSchema,
  SyncSubmissionRequestSchema,
  SyncSubmissionResponseSchema,
  type AcknowledgeCorrectionRequest,
  type InvalidStateTransitionError,
  type MarkDeliveredRequest,
  type ResubmitRevisionRequest,
  type ResubmitRevisionResponse,
  type RevisionConflictError,
  type Submission,
  type SyncSubmissionRequest,
  type SyncSubmissionResponse,
} from "@fieldsync/contracts";

export class MobileApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly isNetworkError: boolean;
  public readonly revisionConflict?: RevisionConflictError;
  public readonly stateTransition?: InvalidStateTransitionError;

  constructor(params: {
    status: number;
    code: string;
    message: string;
    isNetworkError?: boolean;
    revisionConflict?: RevisionConflictError;
    stateTransition?: InvalidStateTransitionError;
  }) {
    super(params.message);
    this.name = "MobileApiError";
    this.status = params.status;
    this.code = params.code;
    this.isNetworkError = params.isNetworkError ?? false;
    this.revisionConflict = params.revisionConflict;
    this.stateTransition = params.stateTransition;
  }
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "");
}

async function requestJson(
  url: string,
  init: RequestInit
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers: {
        Accept: "application/json",
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });
  } catch (error) {
    throw new MobileApiError({
      status: 0,
      code: "NETWORK_ERROR",
      isNetworkError: true,
      message:
        error instanceof Error
          ? `Network request failed: ${error.message}`
          : "Network request failed. Check API URL and connectivity.",
    });
  }

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    if (!response.ok) {
      throw new MobileApiError({
        status: response.status,
        code: "HTTP_ERROR",
        message: `HTTP ${response.status} ${response.statusText}`,
      });
    }
    return null;
  }

  if (!response.ok) {
    const revConflict = RevisionConflictErrorSchema.safeParse(body);
    if (revConflict.success) {
      throw new MobileApiError({
        status: revConflict.data.status,
        code: revConflict.data.code,
        message: revConflict.data.message,
        revisionConflict: revConflict.data,
      });
    }

    const transitionErr = InvalidStateTransitionErrorSchema.safeParse(body);
    if (transitionErr.success) {
      throw new MobileApiError({
        status: transitionErr.data.status,
        code: transitionErr.data.code,
        message: transitionErr.data.message,
        stateTransition: transitionErr.data,
      });
    }

    const fallback =
      body !== null && typeof body === "object"
        ? (body as { code?: unknown; message?: unknown })
        : {};

    throw new MobileApiError({
      status: response.status,
      code: typeof fallback.code === "string" ? fallback.code : "API_ERROR",
      message:
        typeof fallback.message === "string"
          ? fallback.message
          : `API error (HTTP ${response.status})`,
    });
  }

  return body;
}

export async function syncSubmissionApi(
  baseUrl: string,
  req: SyncSubmissionRequest
): Promise<SyncSubmissionResponse> {
  const payload = SyncSubmissionRequestSchema.parse(req);
  const data = await requestJson(`${normalizeBaseUrl(baseUrl)}/submissions`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return SyncSubmissionResponseSchema.parse(data);
}

export async function fetchEnumeratorCorrectionsApi(
  baseUrl: string,
  enumeratorId: string
): Promise<Submission[]> {
  const data = (await requestJson(
    `${normalizeBaseUrl(baseUrl)}/enumerator/corrections?enumerator_id=${encodeURIComponent(enumeratorId)}`,
    { method: "GET" }
  )) as { corrections?: unknown[] };

  if (!Array.isArray(data?.corrections)) {
    throw new MobileApiError({
      status: 502,
      code: "INVALID_RESPONSE",
      message: "Unexpected response shape from GET /enumerator/corrections.",
    });
  }

  return data.corrections.map((item) => SubmissionSchema.parse(item));
}

export async function fetchSubmissionByIdApi(
  baseUrl: string,
  submissionId: string
): Promise<Submission> {
  const data = (await requestJson(
    `${normalizeBaseUrl(baseUrl)}/submissions/${encodeURIComponent(submissionId)}`,
    { method: "GET" }
  )) as { submission?: unknown };
  return SubmissionSchema.parse(data?.submission);
}

export async function markDeliveredApi(
  baseUrl: string,
  req: MarkDeliveredRequest
): Promise<Submission> {
  const payload = MarkDeliveredRequestSchema.parse(req);
  const data = (await requestJson(
    `${normalizeBaseUrl(baseUrl)}/submissions/${encodeURIComponent(payload.submission_id)}/delivered`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  )) as { submission?: unknown };
  return SubmissionSchema.parse(data?.submission);
}

export async function acknowledgeCorrectionApi(
  baseUrl: string,
  req: AcknowledgeCorrectionRequest
): Promise<Submission> {
  const payload = AcknowledgeCorrectionRequestSchema.parse(req);
  const data = (await requestJson(
    `${normalizeBaseUrl(baseUrl)}/submissions/${encodeURIComponent(payload.submission_id)}/acknowledge`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  )) as { submission?: unknown };
  return SubmissionSchema.parse(data?.submission);
}

export async function resubmitRevisionApi(
  baseUrl: string,
  req: ResubmitRevisionRequest
): Promise<ResubmitRevisionResponse> {
  const payload = ResubmitRevisionRequestSchema.parse(req);
  const data = (await requestJson(
    `${normalizeBaseUrl(baseUrl)}/submissions/${encodeURIComponent(payload.submission_id)}/resubmit`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  )) as unknown;
  return ResubmitRevisionResponseSchema.parse(data);
}
