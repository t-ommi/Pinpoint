import { membershipRoutes } from "@/server/routes/memberships";
import { prismaMembershipRepo } from "@/server/services/memberships";
export const GET = membershipRoutes(prismaMembershipRepo).list;
