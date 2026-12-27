-- Feedback improvements: Priority, Environment_Snapshot, stable Pin numbers, Revisions and soft
-- deletion. Back up the production database (Neon branch) before deploying (docs/deployment.md).

-- CreateEnum
CREATE TYPE "Priority" AS ENUM ('None', 'Low', 'Medium', 'High', 'Urgent');

-- AlterTable. The `priority` default gives every existing Feedback Priority None (Req 5.2).
-- `pinNumber` starts nullable so it can be backfilled below.
ALTER TABLE "Feedback" ADD COLUMN     "contentVersion" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "deletedAt" TIMESTAMP(3),
ADD COLUMN     "deletedById" UUID,
ADD COLUMN     "editedAt" TIMESTAMP(3),
ADD COLUMN     "environment" JSONB,
ADD COLUMN     "pinNumber" INTEGER,
ADD COLUMN     "priority" "Priority" NOT NULL DEFAULT 'None';

-- AlterTable
ALTER TABLE "Reply" ADD COLUMN     "contentVersion" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "deletedAt" TIMESTAMP(3),
ADD COLUMN     "deletedById" UUID,
ADD COLUMN     "editedAt" TIMESTAMP(3);

-- Backfill Pin numbers per Page in creation order, with the id as a tie-breaker.
UPDATE "Feedback" AS f
SET "pinNumber" = numbered."pinNumber"
FROM (
    SELECT "id", ROW_NUMBER() OVER (PARTITION BY "pageId" ORDER BY "createdAt", "id") AS "pinNumber"
    FROM "Feedback"
) AS numbered
WHERE f."id" = numbered."id";

ALTER TABLE "Feedback" ALTER COLUMN "pinNumber" SET NOT NULL;

-- CreateTable
CREATE TABLE "Revision" (
    "id" UUID NOT NULL,
    "feedbackId" UUID,
    "replyId" UUID,
    "version" INTEGER NOT NULL,
    "title" VARCHAR(120),
    "body" VARCHAR(5000) NOT NULL,
    "category" "Category",
    "editorId" UUID NOT NULL,
    "savedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Revision_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Revision_feedbackId_version_key" ON "Revision"("feedbackId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "Revision_replyId_version_key" ON "Revision"("replyId", "version");

-- CreateIndex
CREATE INDEX "Feedback_pageId_deletedAt_idx" ON "Feedback"("pageId", "deletedAt");

-- CreateIndex
CREATE INDEX "Feedback_priority_status_idx" ON "Feedback"("priority", "status");

-- CreateIndex
CREATE UNIQUE INDEX "Feedback_pageId_pinNumber_key" ON "Feedback"("pageId", "pinNumber");

-- AddForeignKey
ALTER TABLE "Feedback" ADD CONSTRAINT "Feedback_deletedById_fkey" FOREIGN KEY ("deletedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Reply" ADD CONSTRAINT "Reply_deletedById_fkey" FOREIGN KEY ("deletedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Revision" ADD CONSTRAINT "Revision_feedbackId_fkey" FOREIGN KEY ("feedbackId") REFERENCES "Feedback"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Revision" ADD CONSTRAINT "Revision_replyId_fkey" FOREIGN KEY ("replyId") REFERENCES "Reply"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Revision" ADD CONSTRAINT "Revision_editorId_fkey" FOREIGN KEY ("editorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written constraints below. Prisma cannot express CHECK constraints or triggers in the
-- schema, so they are invisible to `prisma migrate diff` and never show as drift.

-- A Revision belongs to exactly one parent: a Feedback or a Reply.
ALTER TABLE "Revision" ADD CONSTRAINT "Revision_one_parent_check"
    CHECK (("feedbackId" IS NULL) <> ("replyId" IS NULL));

-- Feedback revisions carry a title and a Category; Reply revisions carry neither.
ALTER TABLE "Revision" ADD CONSTRAINT "Revision_content_shape_check"
    CHECK (
        CASE
            WHEN "feedbackId" IS NOT NULL THEN "title" IS NOT NULL AND "category" IS NOT NULL
            ELSE "title" IS NULL AND "category" IS NULL
        END
    );

-- Versions start at 1.
ALTER TABLE "Revision" ADD CONSTRAINT "Revision_version_positive_check"
    CHECK ("version" >= 1);

-- A Deleted_Item records both when and by whom it was deleted.
ALTER TABLE "Feedback" ADD CONSTRAINT "Feedback_deleted_pair_check"
    CHECK (("deletedAt" IS NULL) = ("deletedById" IS NULL));

ALTER TABLE "Reply" ADD CONSTRAINT "Reply_deleted_pair_check"
    CHECK (("deletedAt" IS NULL) = ("deletedById" IS NULL));

-- Req 12.2: every existing Feedback and Reply gets Revision 1 from its current content, saved by
-- its author at its creation time. Runs before the trigger exists; inserts are always allowed.
INSERT INTO "Revision" ("id", "feedbackId", "version", "title", "body", "category", "editorId", "savedAt", "createdAt", "updatedAt")
SELECT gen_random_uuid(), "id", 1, "title", "body", "category", "authorId", "createdAt", "createdAt", "createdAt"
FROM "Feedback";

INSERT INTO "Revision" ("id", "replyId", "version", "body", "editorId", "savedAt", "createdAt", "updatedAt")
SELECT gen_random_uuid(), "id", 1, "body", "authorId", "createdAt", "createdAt", "createdAt"
FROM "Reply";

-- Req 12.10: Revisions are immutable. UPDATE is always rejected. DELETE is allowed only when the
-- parent row is already gone, which happens only inside the ON DELETE CASCADE from Feedback or
-- Reply (the cascade runs after the parent row is deleted). TRUNCATE does not fire row triggers.
CREATE FUNCTION "Revision_reject_change"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF OLD."feedbackId" IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM "Feedback" WHERE "id" = OLD."feedbackId") THEN
            RETURN OLD;
        END IF;
        IF OLD."replyId" IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM "Reply" WHERE "id" = OLD."replyId") THEN
            RETURN OLD;
        END IF;
    END IF;
    RAISE EXCEPTION 'Revision_immutable: % on "Revision" is not allowed', TG_OP
        USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER "Revision_immutable"
    BEFORE UPDATE OR DELETE ON "Revision"
    FOR EACH ROW EXECUTE FUNCTION "Revision_reject_change"();
