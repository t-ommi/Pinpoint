// Runs once when the Next.js server starts, before any request is served (Req 2.7, 2.8).
export async function register(): Promise<void> {
  // `process.exit` is only available in the Node.js runtime.
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { loadEnv } = await import("./src/server/env");
  loadEnv(process.env);
}
