import { feedbackCollectionRoutes } from "@/server/routes/feedback";
import { prismaFeedbackRepo } from "@/server/services/feedback";

const routes = feedbackCollectionRoutes(prismaFeedbackRepo);

export const GET = routes.GET;
export const POST = routes.POST;
