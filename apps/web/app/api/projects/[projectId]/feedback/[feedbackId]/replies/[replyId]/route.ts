import { definePreflight } from "@/server/http";
import { replyItemRoutes } from "@/server/routes/replies";
import { prismaReplyRepo } from "@/server/services/replies";
const routes = replyItemRoutes(prismaReplyRepo);
export const PATCH = routes.PATCH;
export const DELETE = routes.DELETE;
export const OPTIONS = definePreflight(["PATCH", "DELETE"]);
