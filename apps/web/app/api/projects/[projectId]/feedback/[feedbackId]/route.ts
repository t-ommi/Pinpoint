import { definePreflight } from "@/server/http";
import { feedbackItemRoutes } from "@/server/routes/feedback";
import { prismaFeedbackRepo } from "@/server/services/feedback";

const routes = feedbackItemRoutes(prismaFeedbackRepo);

export const GET = routes.GET;
export const PATCH = routes.PATCH;
export const DELETE = routes.DELETE;
export const OPTIONS = definePreflight(["GET", "PATCH", "DELETE"]);
