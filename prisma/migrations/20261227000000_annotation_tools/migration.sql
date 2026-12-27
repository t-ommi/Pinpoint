-- Annotation tools: Area, Group and Markup_Version columns on Feedback.
--
-- Only adds columns and constraints. The running mvp code ignores the new columns and its
-- inserts get the defaults, so this migration is safe to deploy before the new code.
-- `ADD COLUMN ... NOT NULL DEFAULT 1` is metadata-only in PostgreSQL 11 and later, so existing
-- rows get markupVersion 1 without a table rewrite (Req 20.1, 11.1). The `anchor` column and
-- its CHECK are untouched (Req 5.6, 16.13).

-- AlterTable
ALTER TABLE "Feedback"
    ADD COLUMN "area" JSONB,
    ADD COLUMN "groupItems" JSONB,
    ADD COLUMN "markupVersion" INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN "markupEditedAt" TIMESTAMP(3);

-- Hand-written constraints below. Prisma cannot express CHECK constraints in the schema, so
-- they are invisible to `prisma migrate diff` and never show as drift.

-- A stored Area is a JSON object with a numeric `version` field. `IS NOT DISTINCT FROM` turns
-- a missing `version` (NULL type) into false, because a CHECK that evaluates to NULL passes.
ALTER TABLE "Feedback" ADD CONSTRAINT "Feedback_area_version_check"
    CHECK ("area" IS NULL OR (jsonb_typeof("area") = 'object' AND jsonb_typeof("area" -> 'version') IS NOT DISTINCT FROM 'number'));

-- A stored Group is a JSON object with a numeric `version` field, checked the same way.
ALTER TABLE "Feedback" ADD CONSTRAINT "Feedback_groupItems_version_check"
    CHECK ("groupItems" IS NULL OR (jsonb_typeof("groupItems") = 'object' AND jsonb_typeof("groupItems" -> 'version') IS NOT DISTINCT FROM 'number'));

-- Markup_Version starts at 1 and only increases (Req 20.1).
ALTER TABLE "Feedback" ADD CONSTRAINT "Feedback_markupVersion_positive_check"
    CHECK ("markupVersion" >= 1);
