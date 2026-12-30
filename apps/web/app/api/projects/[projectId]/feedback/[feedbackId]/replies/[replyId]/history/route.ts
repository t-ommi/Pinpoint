import { definePreflight } from "@/server/http";
import { replyHistoryRoute } from "@/server/routes/replies";
import { prismaRevisionRepo } from "@/server/services/revisions";
export const GET = replyHistoryRoute(prismaRevisionRepo);
export const OPTIONS = definePreflight(["GET"]);
