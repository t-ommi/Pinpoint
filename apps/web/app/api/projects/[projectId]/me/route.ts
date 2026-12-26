import { definePreflight } from "@/server/http";
import { meRoute } from "@/server/routes/feedback";

export const GET = meRoute();
export const OPTIONS = definePreflight(["GET"]);
