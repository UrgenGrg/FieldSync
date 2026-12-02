import {
  Router,
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from "express";
import type { SubmissionRepository } from "../db/repository.js";
import { validationError } from "../services/errors.js";

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>
): RequestHandler {
  return (req, res, next) => {
    void fn(req, res, next).catch(next);
  };
}

export function createEnumeratorRouter(repo: SubmissionRepository): Router {
  const router = Router();

  /**
   * GET /enumerator/corrections?enumerator_id=...
   *
   * Strictly read-only pull of open correction items (`REVISION_REQUESTED`,
   * `DELIVERED_TO_DEVICE`, `ACKNOWLEDGED_BY_ENUMERATOR`).
   * Does NOT mutate status or stamp `delivered_at` — mobile calls
   * `POST /submissions/:id/delivered` explicitly after durable local persistence.
   */
  router.get(
    "/corrections",
    asyncHandler(async (req, res) => {
      const rawEnumeratorId = req.query.enumerator_id;
      if (
        typeof rawEnumeratorId !== "string" ||
        rawEnumeratorId.trim().length === 0
      ) {
        throw validationError(
          "Query parameter enumerator_id is required for GET /enumerator/corrections."
        );
      }

      const corrections = await repo.listEnumeratorCorrections(
        rawEnumeratorId.trim()
      );
      res.status(200).json({ corrections });
    })
  );

  return router;
}
