import { definePreflight } from "@/server/http";
import { feedbackItemRoutes } from "@/server/routes/feedback";
import { prismaFeedbackRepo } from "@/server/services/feedback";

const routes = feedbackItemRoutes(prismaFeedbackRepo);

export const GET = routes.GET;
// PATCH (Status changes and reattach) is added with task 12.6.
export const OPTIONS = definePreflight(["GET"]);
