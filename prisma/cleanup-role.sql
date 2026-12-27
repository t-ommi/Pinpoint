-- Least-privilege grants for the role that runs `pnpm e2e:cleanup` (prisma/cleanup-e2e.ts).
--
-- Create the role first, in the Neon SQL Editor on the production branch, as the database owner:
--
--   CREATE ROLE pinpoint_e2e_cleanup WITH LOGIN PASSWORD '<long random password>';
--
-- Create it with SQL, not in the Neon Console: roles made in the Console are added to
-- neon_superuser. Then run this file. The role can read only the columns the cleanup filters
-- on, and delete only Projects, Users and rate-limit hits. Pages, Feedback, Replies, Invites,
-- Memberships, Sessions and Accounts go through ON DELETE CASCADE, which Postgres runs as the
-- table owner. It cannot read password hashes, Feedback text or Sessions, and cannot insert,
-- update or change the schema.
--
-- prisma/integration/cleanup-role.test.ts runs the cleanup as this role, so a schema or query
-- change that needs another grant fails `pnpm test:db`.

GRANT USAGE ON SCHEMA public TO pinpoint_e2e_cleanup;

GRANT SELECT ("id", "email", "name"), DELETE ON TABLE "User" TO pinpoint_e2e_cleanup;
GRANT SELECT ("id", "ownerId"), DELETE ON TABLE "Project" TO pinpoint_e2e_cleanup;
GRANT SELECT ("id", "projectId") ON TABLE "Page" TO pinpoint_e2e_cleanup;
GRANT SELECT ("id", "authorId", "pageId") ON TABLE "Feedback" TO pinpoint_e2e_cleanup;
GRANT SELECT ("id", "authorId", "feedbackId") ON TABLE "Reply" TO pinpoint_e2e_cleanup;
GRANT SELECT ("userId"), DELETE ON TABLE "RateLimitHit" TO pinpoint_e2e_cleanup;
