import dotenv from "dotenv";
import { createApp } from "./app.js";
import { PostgresSubmissionRepository } from "./db/postgresRepository.js";

dotenv.config();

const port = process.env.PORT || 3001;
const { app, repository } = createApp();

if (process.env.NODE_ENV !== "test") {
  const start = async () => {
    if (repository instanceof PostgresSubmissionRepository) {
      await repository.migrate();
    }
    app.listen(port, () => {
      console.log(`API server listening on port ${port}`);
    });
  };

  void start().catch((error) => {
    console.error("[FieldSync API] Failed to start server:", error);
    process.exit(1);
  });
}

export { createApp, repository };
export default app;
