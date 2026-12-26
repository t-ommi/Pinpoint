import type { NextConfig } from "next";
import { loadEnv } from "./src/server/env";

// Validate the environment when Next loads its config, so `next build` fails early (Req 2.7, 2.8).
// Next loads .env files before this file runs. Server start is also covered by instrumentation.ts.
loadEnv(process.env);

const nextConfig: NextConfig = {
  transpilePackages: ["@pinpoint/shared"],
};
export default nextConfig;
