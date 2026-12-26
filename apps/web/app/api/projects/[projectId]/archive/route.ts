import { projectArchiveRoute } from "@/server/routes/projects";
import { prismaProjectRepo } from "@/server/services/projects";

export const POST = projectArchiveRoute(prismaProjectRepo);
