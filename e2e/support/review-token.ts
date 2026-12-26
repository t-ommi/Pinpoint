// Mints a development Review_Token by running apps/web/scripts/dev-review-token.ts, which loads
// AUTH_SECRET and DATABASE_URL itself and checks the seeded Membership. Only the token (stdout)
// is returned; stderr is surfaced on failure and never contains secrets.
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

export const tokenStorageKey = (projectId: string) => `pinpoint:token:${projectId}`;

export async function mintDevReviewToken(projectId: string, email?: string): Promise<string> {
  const args = ["--import", "tsx", "apps/web/scripts/dev-review-token.ts", "--project", projectId];
  if (email !== undefined) args.push("--email", email);
  const env = { ...process.env };
  delete env.NODE_ENV;
  try {
    const { stdout } = await run(process.execPath, args, { cwd: repoRoot, env, timeout: 60_000 });
    const token = stdout.trim().split(/\r?\n/).pop() ?? "";
    if (token.split(".").length !== 3) throw new Error("dev-review-token printed no token.");
    return token;
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr?.trim();
    throw new Error(`Could not mint a Review_Token${stderr ? `: ${stderr}` : "."}`);
  }
}
