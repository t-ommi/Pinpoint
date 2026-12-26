import { projectCollectionRoutes } from "@/server/routes/projects";
import { prismaProjectRepo } from "@/server/services/projects";

const routes = projectCollectionRoutes(prismaProjectRepo);

export const GET = routes.GET;
export const POST = routes.POST;
