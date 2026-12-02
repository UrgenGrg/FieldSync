import { InMemorySubmissionRepository } from "./inMemoryRepository.js";
import { PostgresSubmissionRepository } from "./postgresRepository.js";
import type { SubmissionRepository } from "./repository.js";

export * from "./repository.js";
export * from "./inMemoryRepository.js";
export * from "./postgresRepository.js";

export function createSubmissionRepository(
  databaseUrl: string | undefined = process.env.DATABASE_URL
): SubmissionRepository {
  if (databaseUrl && databaseUrl.trim().length > 0) {
    return new PostgresSubmissionRepository(databaseUrl.trim());
  }
  return new InMemorySubmissionRepository();
}
