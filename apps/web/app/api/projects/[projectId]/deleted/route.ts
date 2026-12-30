import { deletedRoutes } from "@/server/routes/deleted";
import { prismaDeletedRepo } from "@/server/services/deleted";
export const GET = deletedRoutes(prismaDeletedRepo).GET;
