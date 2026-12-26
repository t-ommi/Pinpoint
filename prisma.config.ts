// Prisma CLI configuration (Prisma ORM 7).
//
// Prisma 7 removed `url` and `directUrl` from the schema datasource block, and it no longer
// loads .env files by itself. The CLI (migrate, db seed, studio) connects through the direct,
// non-pooled DIRECT_URL so Migrate bypasses the connection pooler (Req 2.3). The app runtime
// uses the pooled DATABASE_URL through the driver adapter instead (Req 2.2).
//
// `process.env` is read directly rather than through `env()` so commands that need no
// database, such as `prisma generate`, still work when DIRECT_URL is unset.
import "dotenv/config";
import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    // Prisma 7 runs the seed only through `prisma db seed`, never after migrate dev or reset.
    seed: "tsx prisma/seed.ts",
  },
  datasource: {
    url: process.env.DIRECT_URL,
  },
});
