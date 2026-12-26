// Fails when the Status or Category lists or a URL normalization function are defined outside
// packages/shared (Req 32.4). Generated Prisma code is exempt.
import { pathToFileURL } from "node:url";
import {
  findLines,
  isTestFixture,
  listRepoFiles,
  readText,
  report,
  type Violation,
} from "./lib/repo-files";

/**
 * Each pattern requires a quote directly around the label, so the escaped regex text in this
 * file does not match itself.
 */
export const DUPLICATE_RULES: readonly { pattern: RegExp; message: string }[] = [
  {
    pattern: /["'`]In progress["'`]/,
    message: "Status label In progress must come from @pinpoint/shared",
  },
  {
    pattern: /["'`]Accessibility["'`]/,
    message: "Category label Accessibility must come from @pinpoint/shared",
  },
  {
    // `function` declarations and `const`/`let`/`var` bindings of a normalize*Url / *Origin name.
    pattern:
      /(?:\bfunction\s*\*?\s*|\b(?:const|let|var)\s+)(?:normali[sz]e|canonicali[sz]e)\w*(?:Url|Origin)\w*\s*[=(<:]/i,
    message: "URL normalization functions must be defined only in packages/shared",
  },
  {
    // Class or object method definitions: name, parameter list, optional return type, then `{`.
    // Calls do not end with `{`, so they do not match.
    pattern:
      /^\s*(?:(?:async|static|public|private|protected)\s+)*(?:normali[sz]e|canonicali[sz]e)\w*(?:Url|Origin)\w*\s*(?:<[^>]*>)?\([^)]*\)\s*(?::[^{=;]*)?\{/i,
    message: "URL normalization functions must be defined only in packages/shared",
  },
];

const CODE_EXTENSIONS = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i;

/** True when `file` (repo-relative, forward slashes) must not duplicate shared definitions. */
export function isDuplicateCheckedFile(file: string): boolean {
  if (!CODE_EXTENSIONS.test(file)) return false;
  if (file.startsWith("packages/shared/")) return false;
  // Generated Prisma client code (custom output paths or the default .prisma folder).
  if (/(^|\/)(generated\/prisma|\.prisma)\//.test(file)) return false;
  if (isTestFixture(file)) return false;
  return true;
}

/** Returns one violation per rule per line of `content`. */
export function findDuplicateViolations(file: string, content: string): Violation[] {
  const violations: Violation[] = [];
  for (const { pattern, message } of DUPLICATE_RULES) {
    for (const line of findLines(content, pattern)) violations.push({ file, line, message });
  }
  return violations.sort((a, b) => a.line - b.line);
}

/** Scans every checked code file under `root`. */
export function checkNoDuplicates(root: string): Violation[] {
  return listRepoFiles(root)
    .filter(isDuplicateCheckedFile)
    .flatMap((file) => findDuplicateViolations(file, readText(root, file)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = report("check-no-duplicates", checkNoDuplicates(process.cwd()));
}
