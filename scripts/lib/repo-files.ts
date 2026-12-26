// Shared helpers for the repository static checks (scripts/check-*.ts).
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

export interface Violation {
  /** Repo-relative path with forward slashes. */
  file: string;
  /** 1-based line number. */
  line: number;
  message: string;
}

/** Directories that never contain hand-written source code. */
const SKIPPED_DIRS = new Set([
  ".git",
  ".kiro",
  ".next",
  ".turbo",
  ".vercel",
  "blob-report",
  "build",
  "coverage",
  "dist",
  "ignore",
  "node_modules",
  "out",
  "playwright-report",
  "test-results",
]);

/** Build output copied into source directories (gitignored); never hand-written. */
const GENERATED_FILES = new Set(["apps/web/public/widget.js"]);

/** Converts a path to a repo-relative path with forward slashes. */
export function toRepoPath(root: string, absolute: string): string {
  return relative(root, absolute).split(sep).join("/");
}

/** Lists every file under `root` (repo-relative, forward slashes), skipping non-source directories. */
export function listRepoFiles(root: string): string[] {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.has(entry.name)) walk(join(dir, entry.name));
      } else if (entry.isFile()) {
        const file = toRepoPath(root, join(dir, entry.name));
        if (!GENERATED_FILES.has(file)) files.push(file);
      }
    }
  };
  walk(root);
  return files.sort();
}

/** True for test fixture files, which are not source code (Req 2.6). */
export function isTestFixture(file: string): boolean {
  return /(^|\/)(__fixtures__|fixtures)\//.test(file);
}

/** Returns every line (1-based) of `content` on which `pattern` matches. */
export function findLines(content: string, pattern: RegExp): number[] {
  const flags = pattern.flags.replace("g", "");
  const re = new RegExp(pattern.source, flags);
  const lines: number[] = [];
  content.split(/\r?\n/).forEach((text, index) => {
    if (re.test(text)) lines.push(index + 1);
  });
  return lines;
}

export function readText(root: string, file: string): string {
  return readFileSync(join(root, file), "utf8");
}

/** Prints violations as `file:line: message` and returns the process exit code. */
export function report(checkName: string, violations: Violation[]): number {
  if (violations.length === 0) {
    console.log(`${checkName}: OK`);
    return 0;
  }
  for (const v of violations) console.error(`${v.file}:${v.line}: ${v.message}`);
  console.error(`${checkName}: ${violations.length} violation(s) found`);
  return 1;
}
