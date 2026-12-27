// Server environment validation (Req 2.1, 2.7, 2.8).
//
// `loadEnv` takes an environment record rather than reading `process.env` itself, so tests can
// pass any map. On failure it logs the names of the bad variables, never their values, and
// exits with code 1 through the injected `io`, so `next build` and `next start` stop early.
//
// Imports here are type-only or zod, because `next.config.ts` loads this file through Next's
// config loader, which does not transpile workspace packages.
import { z } from "zod";
import type { Result } from "@pinpoint/shared";

/** Every key read by this module. `.env.example` must list each one (Req 1.8). */
export const ENV_KEYS = ["APP_URL", "DATABASE_URL", "DIRECT_URL", "AUTH_SECRET"] as const;
export type EnvKey = (typeof ENV_KEYS)[number];

// Blank values count as missing. Values are not trimmed, so secrets reach callers unchanged.
const required = z.string().refine((value) => value.trim() !== "");

function isHttpUrl(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const { protocol } = new URL(value);
  return protocol === "http:" || protocol === "https:";
}

// Zod's default issue messages can echo input, so they are never logged. Only issue paths are used.
const EnvSchema = z.object({
  APP_URL: required.refine(isHttpUrl),
  DATABASE_URL: required,
  DIRECT_URL: required,
  AUTH_SECRET: required,
} satisfies Record<EnvKey, z.ZodType<string>>);

export type Env = z.infer<typeof EnvSchema>;

export type EnvError = {
  /** Bad variable names, in `ENV_KEYS` order. */
  names: EnvKey[];
  /** Log line naming the bad variables. Contains no values. */
  message: string;
};

export type EnvIo = {
  log: (message: string) => void;
  exit: (code: number) => void;
};

const defaultIo: EnvIo = {
  log: (message) => console.error(message),
  exit: (code) => process.exit(code),
};

export function envErrorMessage(names: readonly string[]): string {
  return `Missing or invalid environment variables: ${names.join(", ")}`;
}

/**
 * DIRECT_URL, or the Neon Vercel integration's per-branch `DATABASE_URL_UNPOOLED` when DIRECT_URL
 * is missing or blank. The integration sets only the latter on preview deployments, and the
 * build command copies it into DIRECT_URL for Prisma Migrate, which does not reach the running
 * functions. An explicit DIRECT_URL always wins.
 */
function directUrl(source: Record<string, string | undefined>): string | undefined {
  const direct = source.DIRECT_URL;
  return direct !== undefined && direct.trim() !== "" ? direct : source.DATABASE_URL_UNPOOLED;
}

/**
 * APP_URL, or `https://<VERCEL_BRANCH_URL>` on a Vercel preview deployment when APP_URL is
 * missing or blank. Each preview has its own address, and sign-in redirects, the same-origin
 * check, Invite links and the Widget_Snippet all need that address rather than production's.
 * VERCEL_ENV and VERCEL_BRANCH_URL are Vercel system variables; outside a preview, or with an
 * explicit APP_URL, nothing changes.
 */
function appUrl(source: Record<string, string | undefined>): string | undefined {
  const explicit = source.APP_URL;
  if (explicit !== undefined && explicit.trim() !== "") return explicit;
  const branchHost = source.VERCEL_BRANCH_URL?.trim();
  if (source.VERCEL_ENV === "preview" && branchHost) return `https://${branchHost}`;
  return explicit;
}

/** Validates `source`. Pure: no logging and no exit. */
export function parseEnv(source: Record<string, string | undefined>): Result<Env, EnvError> {
  const resolved: Partial<Record<EnvKey, string | undefined>> = {
    APP_URL: appUrl(source),
    DIRECT_URL: directUrl(source),
  };
  const picked = Object.fromEntries(
    ENV_KEYS.map((key) => [key, key in resolved ? resolved[key] : source[key]]),
  );
  const parsed = EnvSchema.safeParse(picked);
  if (parsed.success) return { ok: true, value: parsed.data };
  const bad = new Set(parsed.error.issues.map((issue) => issue.path[0]));
  const names = ENV_KEYS.filter((key) => bad.has(key));
  return { ok: false, error: { names, message: envErrorMessage(names) } };
}

/**
 * Validates `source`. On failure logs the bad variable names and calls `io.exit(1)`.
 * The result is returned in both cases so callers with a non-exiting `io` (tests) can inspect it.
 */
export function loadEnv(
  source: Record<string, string | undefined>,
  io: EnvIo = defaultIo,
): Result<Env, EnvError> {
  const result = parseEnv(source);
  if (!result.ok) {
    io.log(result.error.message);
    io.exit(1);
  }
  return result;
}

let cached: Env | undefined;

/** Validated `process.env`, loaded once. Exits the process when invalid. */
export function getEnv(): Env {
  if (cached) return cached;
  const result = loadEnv(process.env);
  if (!result.ok) throw new Error(result.error.message);
  cached = result.value;
  return cached;
}
