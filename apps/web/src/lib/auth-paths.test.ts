import { describe, expect, it } from "vitest";
import {
  hasSessionCookie,
  isDashboardPath,
  loginPathFor,
  registerPathFor,
  safeCallbackPath,
} from "./auth-paths";

const app = "https://app.example.test";

describe("safeCallbackPath", () => {
  it.each(["/projects", "/projects/abc/feedback?status=open#x", "/account", "/invite/tok-1", "/"])(
    "keeps the relative path %s",
    (path) => {
      expect(safeCallbackPath(path, app)).toBe(path);
    },
  );

  it.each([
    "https://evil.test/projects",
    "//evil.test",
    "/\\evil.test",
    "\\\\evil.test",
    "javascript:alert(1)",
    "projects",
    "",
    "/\t/evil.test",
    "/\n/evil.test",
    "/%2F%2Fevil.test",
    "/%5cevil.test",
    "/a/..//evil.test",
    `${app}/projects`,
  ])("rejects %j", (input) => {
    expect(safeCallbackPath(input, app)).toBe("/projects");
  });

  it("rejects non-strings and an unparsable app origin", () => {
    expect(safeCallbackPath(undefined, app)).toBe("/projects");
    expect(safeCallbackPath(["/account"], app)).toBe("/projects");
    expect(safeCallbackPath("/account", "not a url")).toBe("/projects");
  });
});

describe("loginPathFor", () => {
  it("encodes the requested route as callbackUrl", () => {
    expect(loginPathFor("/projects/p1?x=1&y=2")).toBe(
      "/login?callbackUrl=%2Fprojects%2Fp1%3Fx%3D1%26y%3D2",
    );
    expect(new URLSearchParams(loginPathFor("/a?b=c").split("?")[1]).get("callbackUrl")).toBe(
      "/a?b=c",
    );
  });

  it("is plain /login without a route", () => {
    expect(loginPathFor(null)).toBe("/login");
    expect(loginPathFor("")).toBe("/login");
  });
});

describe("registerPathFor", () => {
  it("carries an Invite_Link return path and drops the default one (Req 22.4)", () => {
    expect(registerPathFor("/invite/abc")).toBe("/register?callbackUrl=%2Finvite%2Fabc");
    expect(registerPathFor("/projects")).toBe("/register");
    expect(registerPathFor(null)).toBe("/register");
  });
});

describe("isDashboardPath", () => {
  it("matches the Dashboard prefixes only", () => {
    expect(isDashboardPath("/projects")).toBe(true);
    expect(isDashboardPath("/projects/p1/review")).toBe(true);
    expect(isDashboardPath("/account")).toBe(true);
    expect(isDashboardPath("/projectsx")).toBe(false);
    expect(isDashboardPath("/login")).toBe(false);
  });
});

describe("hasSessionCookie", () => {
  it("recognizes plain, secure and chunked Auth.js session cookies", () => {
    expect(hasSessionCookie(["authjs.session-token"])).toBe(true);
    expect(hasSessionCookie(["__Secure-authjs.session-token"])).toBe(true);
    expect(hasSessionCookie(["other", "authjs.session-token.0"])).toBe(true);
  });

  it("ignores other cookies", () => {
    expect(hasSessionCookie([])).toBe(false);
    expect(hasSessionCookie(["authjs.csrf-token", "authjs.callback-url"])).toBe(false);
    expect(hasSessionCookie(["authjs.session-tokenx"])).toBe(false);
  });
});
