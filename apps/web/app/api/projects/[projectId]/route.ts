import { projectSettingsRoute } from "@/server/routes/projects";
import { prismaProjectRepo } from "@/server/services/projects";

export const PATCH = projectSettingsRoute(prismaProjectRepo);
