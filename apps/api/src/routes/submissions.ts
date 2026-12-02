import {
  Router,
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from "express";
import {
  AcknowledgeCorrectionRequestSchema,
  MarkDeliveredRequestSchema,
  RequestRevisionRequestSchema,
  ResubmitRevisionRequestSchema,
  SubmissionStatusSchema,
  SyncSubmissionRequestSchema,
  UuidV4Schema,
  type SubmissionStatus,
} from "@fieldsync/contracts";
import type { SubmissionRepository } from "../db/repository.js";
import {
  notFoundError,
  submissionIdMismatchError,
  validationError,
} from "../services/errors.js";

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>
): RequestHandler {
  return (req, res, next) => {
    void fn(req, res, next).catch(next);
  };
}

function parsePathSubmissionId(rawId: string): string {
  const parsed = UuidV4Schema.safeParse(rawId);
  if (!parsed.success) {
    throw validationError("submission_id path parameter must be a valid UUID v4.", parsed.error.issues);
  }
  return parsed.data;
}

function mergePathSubmissionId(
  req: Request
): Record<string, unknown> {
  const pathId = parsePathSubmissionId(String(req.params.id ?? ""));
  const body =
    req.body !== null && typeof req.body === "object" && !Array.isArray(req.body)
      ? (req.body as Record<string, unknown>)
      : {};

  if (body.submission_id !== undefined && body.submission_id !== pathId) {
    throw submissionIdMismatchError(pathId, String(body.submission_id));
  }

  return {
    ...body,
    submission_id: pathId,
  };
}

export function createSubmissionsRouter(repo: SubmissionRepository): Router {
  const router = Router();

  // POST /submissions — initial offline-to-server sync (idempotent)
  router.post(
    "/",
    asyncHandler(async (req, res) => {
      const payload = SyncSubmissionRequestSchema.parse(req.body);
      const result = await repo.syncSubmission(payload);
      res.status(result.idempotent_replay ? 200 : 201).json(result);
    })
  );

  // GET /submissions — list submissions with optional ?status= and ?enumerator_id=
  router.get(
    "/",
    asyncHandler(async (req, res) => {
      let status: SubmissionStatus | undefined;
      if (req.query.status !== undefined) {
        const parsedStatus = SubmissionStatusSchema.safeParse(
          String(req.query.status)
        );
        if (!parsedStatus.success) {
          throw validationError(
            "Invalid status query parameter.",
            parsedStatus.error.issues
          );
        }
        status = parsedStatus.data;
      }

      const enumeratorId =
        typeof req.query.enumerator_id === "string" &&
        req.query.enumerator_id.trim().length > 0
          ? req.query.enumerator_id.trim()
          : undefined;

      const submissions = await repo.listSubmissions({
        ...(status ? { status } : {}),
        ...(enumeratorId ? { enumerator_id: enumeratorId } : {}),
      });

      res.status(200).json({ submissions });
    })
  );

  // GET /submissions/:id — full submission with append-only revision history
  router.get(
    "/:id",
    asyncHandler(async (req, res) => {
      const submissionId = parsePathSubmissionId(String(req.params.id ?? ""));
      const submission = await repo.getSubmissionById(submissionId);
      if (!submission) {
        throw notFoundError(submissionId);
      }
      res.status(200).json({ submission });
    })
  );

  // POST /submissions/:id/request-revision — supervisor revision request
  router.post(
    "/:id/request-revision",
    asyncHandler(async (req, res) => {
      const merged = mergePathSubmissionId(req);
      const payload = RequestRevisionRequestSchema.parse(merged);
      const submission = await repo.requestRevision(payload);
      res.status(200).json({ submission });
    })
  );

  // POST /submissions/:id/delivered — device pull confirmation (sets delivered_at only)
  router.post(
    "/:id/delivered",
    asyncHandler(async (req, res) => {
      const merged = mergePathSubmissionId(req);
      const payload = MarkDeliveredRequestSchema.parse(merged);
      const submission = await repo.markDelivered(payload);
      res.status(200).json({ submission });
    })
  );

  // POST /submissions/:id/acknowledge — explicit enumerator acknowledgment
  router.post(
    "/:id/acknowledge",
    asyncHandler(async (req, res) => {
      const merged = mergePathSubmissionId(req);
      const payload = AcknowledgeCorrectionRequestSchema.parse(merged);
      const submission = await repo.acknowledgeCorrection(payload);
      res.status(200).json({ submission });
    })
  );

  // POST /submissions/:id/resubmit — append-only revision resubmission
  router.post(
    "/:id/resubmit",
    asyncHandler(async (req, res) => {
      const merged = mergePathSubmissionId(req);
      const payload = ResubmitRevisionRequestSchema.parse(merged);
      const result = await repo.resubmitRevision(payload);
      res.status(200).json(result);
    })
  );

  return router;
}
