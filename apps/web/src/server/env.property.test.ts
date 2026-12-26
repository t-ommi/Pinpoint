// Feature: pinpoint-mvp, Property 1: Environment validation names exactly the bad variables
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ENV_KEYS, loadEnv, type EnvIo, type EnvKey } from "./env";

/** Whitespace that String.prototype.trim removes, so blank values made of it count as missing. */
const blank = fc
  .array(fc.constantFrom(" ", "\t", "\n", "\r", "\u00a0", "\u2003", "\ufeff"), { maxLength: 4 })
  .map((cs) => cs.join(""));

/**
 * A distinctive token. Every non-blank generated value contains one, so "the log contains no
 * values" cannot pass or fail by accident (a value such as "A" is a substring of "APP_URL").
 */
const token = fc
  .string({ unit: fc.constantFrom(..."0123456789abcdef"), minLength: 8, maxLength: 16 })
  .map((s) => `tok${s}`);

const validAppUrl = fc
  .tuple(fc.constantFrom("http", "https"), token, fc.option(fc.integer({ min: 1, max: 65535 })))
  .map(([scheme, t, port]) => `${scheme}://${t}.example.test${port ? `:${port}` : ""}/${t}`);

/** Absolute URLs with a non-http(s) scheme, and relative or scheme-less values. */
const invalidAppUrl = token.chain((t) =>
  fc.constantFrom(
    `ftp://${t}.example.test`,
    `mailto:${t}@example.test`,
    `javascript:alert("${t}")`,
    `file:///${t}`,
    `ws://${t}.example.test`,
    `${t}.example.test`,
    `/${t}`,
    `./${t}`,
    `//${t}.example.test`,
  ),
);

/** Non-blank strings; surrounding whitespace is allowed and must be kept. */
const validSecret = fc
  .tuple(blank, fc.string({ maxLength: 20 }), token, blank)
  .map(([pre, s, t, post]) => `${pre}${s}${t}${post}`);

type Slot = { bad: boolean; value: string | undefined };

function slotFor(key: EnvKey): fc.Arbitrary<Slot> {
  const valid = key === "APP_URL" ? validAppUrl : validSecret;
  const variants: fc.Arbitrary<Slot>[] = [
    valid.map((value) => ({ bad: false, value })),
    fc.constant({ bad: true, value: undefined }),
    blank.map((value) => ({ bad: true, value })),
  ];
  if (key === "APP_URL") variants.push(invalidAppUrl.map((value) => ({ bad: true, value })));
  return fc.oneof(...variants);
}

const envCase = fc.record({
  slots: fc.record(
    Object.fromEntries(ENV_KEYS.map((key) => [key, slotFor(key)])) as {
      [K in EnvKey]: fc.Arbitrary<Slot>;
    },
  ),
  unrelated: fc.dictionary(
    token.map((t) => `X_${t}`),
    token,
    { maxKeys: 3 },
  ),
});

function recordingIo(): EnvIo & { logs: string[]; exits: number[] } {
  const logs: string[] = [];
  const exits: number[] = [];
  return { logs, exits, log: (m) => logs.push(m), exit: (c) => exits.push(c) };
}

describe("Property 1: environment validation names exactly the bad variables", () => {
  /** **Validates: Requirements 2.1, 2.7, 2.8** */
  it("loadEnv fails iff some key is bad, names exactly those keys, logs no values and exits 1", () => {
    fc.assert(
      fc.property(envCase, ({ slots, unrelated }) => {
        const source: Record<string, string | undefined> = { ...unrelated };
        for (const key of ENV_KEYS) {
          const { value } = slots[key];
          if (value !== undefined) source[key] = value;
        }
        const expectedBad = ENV_KEYS.filter((key) => slots[key].bad);

        const io = recordingIo();
        const result = loadEnv(source, io);

        if (expectedBad.length === 0) {
          expect(result).toEqual({
            ok: true,
            value: Object.fromEntries(ENV_KEYS.map((key) => [key, source[key]])),
          });
          expect(io.logs).toEqual([]);
          expect(io.exits).toEqual([]);
          return;
        }

        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.error.names).toEqual(expectedBad);
        expect(io.exits).toEqual([1]);
        expect(io.logs).toHaveLength(1);

        const log = io.logs.join("\n");
        const named = ENV_KEYS.filter((key) => new RegExp(`\\b${key}\\b`).test(log));
        expect(named).toEqual(expectedBad);
        for (const value of Object.values(source)) {
          if (value !== undefined && value.trim() !== "") expect(log).not.toContain(value.trim());
        }
      }),
      { numRuns: 200 },
    );
  });
});
