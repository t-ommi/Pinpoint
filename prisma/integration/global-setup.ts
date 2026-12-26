// Runs once before the database integration suite: refuses to start unless TEST_DATABASE_URL
// is a separate database, then applies the committed migrations to it.
import { requireTestDatabaseUrl, runPrisma } from "./test-database";

export default function setup(): void {
  requireTestDatabaseUrl();
  const result = runPrisma(["migrate", "deploy"]);
  if (result.status !== 0) {
    throw new Error(`prisma migrate deploy failed on the test database:\n${result.output}`);
  }
}
