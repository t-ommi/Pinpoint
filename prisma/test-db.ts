// Safety guard for the database integration suite (`pnpm test:db`).
//
// The suite writes to, truncates and migrates the database it runs against, so it only ever
// uses TEST_DATABASE_URL, and only after proving that URL does not point at the development
// database in DATABASE_URL or DIRECT_URL. Nothing here prints a connection string.

export type TestDatabaseCheck =
  { readonly ok: true; readonly url: string } | { readonly ok: false; readonly reason: string };

/**
 * Identity of a PostgreSQL connection string: lower-cased host plus database name. A Neon
 * `-pooler` suffix on the first host label is dropped, so the pooled and direct URLs of the
 * same endpoint compare equal. Returns null when the value is not a parseable postgres URL.
 */
export function databaseIdentity(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") return null;
  const host = url.hostname.toLowerCase().replace(/^([^.]+)-pooler(?=\.|$)/, "$1");
  const database = decodeURIComponent(url.pathname.replace(/^\//, "")) || "postgres";
  if (host === "") return null;
  return `${host}/${database}`;
}

/** Decides whether the integration suite may touch TEST_DATABASE_URL. */
export function checkTestDatabaseUrl(
  env: Readonly<Record<string, string | undefined>>,
): TestDatabaseCheck {
  const testUrl = env.TEST_DATABASE_URL?.trim();
  if (testUrl === undefined || testUrl === "") {
    return {
      ok: false,
      reason: "TEST_DATABASE_URL is not set. Set it to a separate, disposable database.",
    };
  }
  const testIdentity = databaseIdentity(testUrl);
  if (testIdentity === null) {
    return {
      ok: false,
      reason: "TEST_DATABASE_URL is not a valid postgresql:// connection string.",
    };
  }
  for (const name of ["DATABASE_URL", "DIRECT_URL"] as const) {
    const other = env[name]?.trim();
    if (other === undefined || other === "") continue;
    const otherIdentity = databaseIdentity(other);
    if (otherIdentity === null || otherIdentity === testIdentity) {
      return {
        ok: false,
        reason:
          otherIdentity === null
            ? `${name} cannot be parsed, so TEST_DATABASE_URL cannot be proven to differ from it.`
            : `TEST_DATABASE_URL points at the same host and database as ${name}. Use a separate database.`,
      };
    }
  }
  return { ok: true, url: testUrl };
}

/** Replaces each secret, and the host of each URL secret, with a placeholder. */
export function redact(text: string, secrets: readonly string[]): string {
  let result = text;
  for (const secret of secrets) {
    if (secret === "") continue;
    result = result.split(secret).join("[redacted]");
    try {
      const { hostname, password } = new URL(secret);
      if (password !== "") result = result.split(decodeURIComponent(password)).join("[redacted]");
      if (hostname !== "") result = result.split(hostname).join("[redacted-host]");
    } catch {
      // Not a URL; the literal replacement above is enough.
    }
  }
  return result;
}
