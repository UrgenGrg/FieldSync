import express, { type Express, type Request, type Response } from "express";
import cors from "cors";
import helmet from "helmet";
import {
  createSubmissionRepository,
  type SubmissionRepository,
} from "./db/index.js";
import { attachActorContext } from "./middleware/auth.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { createEnumeratorRouter } from "./routes/enumerator.js";
import { createSubmissionsRouter } from "./routes/submissions.js";

export interface AppInstance {
  app: Express;
  repository: SubmissionRepository;
}

export function createApp(
  repository: SubmissionRepository = createSubmissionRepository()
): AppInstance {
  const app = express();

  app.use(helmet());
  app.use(cors());
  app.use(express.json());
  app.use(attachActorContext);

  app.get("/health", (_req: Request, res: Response) => {
    res.json({ status: "ok" });
  });

  app.use("/submissions", createSubmissionsRouter(repository));
  app.use("/enumerator", createEnumeratorRouter(repository));

  app.use(errorHandler);

  return { app, repository };
}
