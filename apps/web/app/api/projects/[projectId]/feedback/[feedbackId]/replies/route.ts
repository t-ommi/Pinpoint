import { definePreflight } from "@/server/http";
import { replyRoutes } from "@/server/routes/replies";
import { prismaReplyRepo } from "@/server/services/replies";

const routes = replyRoutes(prismaReplyRepo);

export const GET = routes.GET;
export const POST = routes.POST;
export const OPTIONS = definePreflight(["GET", "POST"]);
