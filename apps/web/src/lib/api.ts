import {
  InvalidStateTransitionErrorSchema,
  RequestRevisionRequestSchema,
  RevisionConflictErrorSchema,
  SubmissionSchema,
  type InvalidStateTransitionError,
  type RequestRevisionRequest,
  type RevisionConflictError,
  type Submission,
  type SubmissionStatus,
} from "@fieldsync/contracts";

const DEFAULT_API_BASE_URL = "http://localhost:3001";

export const API_BASE_URL = (
  process.env.NEXT_PUBLIC_API_BASE_URL?.trim() || DEFAULT_API_BASE_URL
).replace(/\/+$/, "");

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly revisionConflict?: RevisionConflictError;
  public readonly stateTransition?: InvalidStateTransitionError;

  constructor(params: {
    status: number;
    code: string;
    message: string;
    revisionConflict?: RevisionConflictError;
    stateTransition?: InvalidStateTransitionError;
  }) {
    super(params.message);
    this.name = "ApiClientError";
    this.status = params.status;
    this.code = params.code;
    this.revisionConflict = params.revisionConflict;
    this.stateTransition = params.stateTransition;
  }
}

async function parseErrorResponse(response: Response): Promise<ApiClientError> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    return new ApiClientError({
      status: response.status,
      code: "HTTP_ERROR",
      message: `API request failed with HTTP ${response.status} ${response.statusText}.`,
    });
  }

  const revConflict = RevisionConflictErrorSchema.safeParse(body);
  if (revConflict.success) {
    return new ApiClientError({
      status: revConflict.data.status,
      code: revConflict.data.code,
      message: revConflict.data.message,
      revisionConflict: revConflict.data,
    });
  }

  const transitionErr = InvalidStateTransitionErrorSchema.safeParse(body);
  if (transitionErr.success) {
    return new ApiClientError({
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

  return new ApiClientError({
    status: response.status,
    code: typeof fallback.code === "string" ? fallback.code : "API_ERROR",
    message:
      typeof fallback.message === "string"
        ? fallback.message
        : `Request failed with status ${response.status}.`,
  });
}

export async function fetchSubmissions(
  filter?: { status?: SubmissionStatus; enumerator_id?: string },
  signal?: AbortSignal
): Promise<Submission[]> {
  const params = new URLSearchParams();
  if (filter?.status) {
    params.set("status", filter.status);
  }
  if (filter?.enumerator_id?.trim()) {
    params.set("enumerator_id", filter.enumerator_id.trim());
  }

  const query = params.toString();
  const url = `${API_BASE_URL}/submissions${query ? `?${query}` : ""}`;

  const response = await fetch(url, {
    method: "GET",
    headers: { Accept: "application/json" },
    cache: "no-store",
    signal,
  });

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  const data = (await response.json()) as { submissions?: unknown[] };
  if (!Array.isArray(data.submissions)) {
    throw new ApiClientError({
      status: 502,
      code: "INVALID_RESPONSE",
      message: "API returned an unexpected payload for GET /submissions.",
    });
  }

  return data.submissions.map((item) => SubmissionSchema.parse(item));
}

export async function fetchSubmissionById(
  submissionId: string,
  signal?: AbortSignal
): Promise<Submission> {
  const response = await fetch(
    `${API_BASE_URL}/submissions/${encodeURIComponent(submissionId)}`,
    {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal,
    }
  );

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  const data = (await response.json()) as { submission?: unknown };
  return SubmissionSchema.parse(data.submission);
}

export async function requestSubmissionRevision(
  input: RequestRevisionRequest
): Promise<Submission> {
  const validated = RequestRevisionRequestSchema.parse(input);
  const response = await fetch(
    `${API_BASE_URL}/submissions/${encodeURIComponent(validated.submission_id)}/request-revision`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(validated),
    }
  );

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  const data = (await response.json()) as { submission?: unknown };
  return SubmissionSchema.parse(data.submission);
}
