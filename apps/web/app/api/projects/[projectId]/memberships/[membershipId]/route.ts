import { membershipRoutes } from "@/server/routes/memberships";
import { prismaMembershipRepo } from "@/server/services/memberships";
const routes = membershipRoutes(prismaMembershipRepo);
export const PATCH = routes.changeRole;
export const DELETE = routes.remove;
