import { definePreflight } from "@/server/http";
import { feedbackHistoryRoute } from "@/server/routes/feedback";
import { prismaRevisionRepo } from "@/server/services/revisions";

export const GET = feedbackHistoryRoute(prismaRevisionRepo);
export const OPTIONS = definePreflight(["GET"]);
