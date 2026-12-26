// Fails when a deployment domain is hard-coded in a source code file (Req 2.6).
// Environment files, deployment configuration and test fixtures are not source code files.
import { pathToFileURL } from "node:url";
import {
  isTestFixture,
  findLines,
  listRepoFiles,
  readText,
  report,
  type Violation,
} from "./lib/repo-files";

/**
 * Patterns are written escaped, and display names are derived from them, so this file never
 * contains a literal domain and does not match itself.
 */
export const FORBIDDEN_DOMAINS: readonly { name: string; pattern: RegExp }[] = [
  /pinpoint\.t-cheung\.com/i,
  /pinpoint-demo\.vercel\.app/i,
].map((pattern) => ({ name: pattern.source.replace(/\\/g, ""), pattern }));

const SOURCE_EXTENSIONS =
  /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|json|css|scss|html|prisma|sql|yaml|yml|toml|sh|ps1)$/i;

/** True when `file` (repo-relative, forward slashes) is a source code file for Req 2.6. */
export function isDomainCheckedFile(file: string): boolean {
  const name = file.slice(file.lastIndexOf("/") + 1);
  if (!SOURCE_EXTENSIONS.test(name)) return false;
  // Environment files.
  if (/^\.env(\..*)?$/.test(name)) return false;
  // Deployment configuration.
  if (name === "vercel.json" || name === "netlify.toml") return false;
  if (/(^|\/)\.vercel\//.test(file)) return false;
  // Lockfiles are generated.
  if (name === "pnpm-lock.yaml" || name === "package-lock.json") return false;
  if (isTestFixture(file)) return false;
  return true;
}

/** Returns one violation per forbidden domain per line of `content`. */
export function findDomainViolations(file: string, content: string): Violation[] {
  const violations: Violation[] = [];
  for (const { name, pattern } of FORBIDDEN_DOMAINS) {
    for (const line of findLines(content, pattern)) {
      violations.push({
        file,
        line,
        message: `hard-coded domain "${name}"; supply it through environment configuration`,
      });
    }
  }
  return violations.sort((a, b) => a.line - b.line);
}

/** Scans every source code file under `root`. */
export function checkNoDomains(root: string): Violation[] {
  return listRepoFiles(root)
    .filter(isDomainCheckedFile)
    .flatMap((file) => findDomainViolations(file, readText(root, file)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = report("check-no-domains", checkNoDomains(process.cwd()));
}
