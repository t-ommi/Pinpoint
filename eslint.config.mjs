// Root ESLint flat config. Every workspace runs `eslint .`, and ESLint finds this file by
// walking up from the workspace directory, so all file globs here are relative to the repo root.
import js from "@eslint/js";
import nextPlugin from "@next/eslint-plugin-next";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

// packages/annotation boundaries (Req 32.1 to 32.3). The package reaches the network, storage,
// cookies and browser-extension APIs only through the Host_Interfaces passed to its init function.
const ANNOTATION_FORBIDDEN_GLOBALS = [
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "EventSource",
  "localStorage",
  "sessionStorage",
  "indexedDB",
  "chrome",
  "browser",
];

// `window.*` members the package may read: DOM and HTML standard members the UI needs. Any other
// member, including `window.open`, `window.postMessage` and host-defined globals, is reported.
const ANNOTATION_WINDOW_ALLOWLIST = [
  "document",
  "location",
  "history",
  "navigator",
  "screen",
  "visualViewport",
  "innerWidth",
  "innerHeight",
  "outerWidth",
  "outerHeight",
  "scrollX",
  "scrollY",
  "pageXOffset",
  "pageYOffset",
  "devicePixelRatio",
  "getComputedStyle",
  "getSelection",
  "matchMedia",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "clearInterval",
  "queueMicrotask",
  "addEventListener",
  "removeEventListener",
  "dispatchEvent",
  "scroll",
  "scrollTo",
  "scrollBy",
  "customElements",
  "performance",
  "CSS",
  "parent",
  "top",
  "self",
  "frameElement",
];

const HOST_INTERFACES_HINT = "Use the Host_Interfaces passed to the init function.";
const HTML_SINK_MESSAGE = "HTML string sinks are banned in packages/annotation; set textContent.";

const annotationBoundaries = {
  // Shipped source only. Tests may read `innerHTML` or stub globals to assert behaviour.
  files: ["packages/annotation/src/**/*.ts", "packages/annotation/test/fixtures/**/*.ts"],
  ignores: ["**/*.test.ts"],
  rules: {
    "no-restricted-globals": [
      "error",
      ...ANNOTATION_FORBIDDEN_GLOBALS.map((name) => ({
        name,
        message: `${name} is not allowed in packages/annotation. ${HOST_INTERFACES_HINT}`,
      })),
    ],
    "no-restricted-properties": [
      "error",
      // Any object, so an injected `doc.cookie` or `nav.sendBeacon` is caught as well.
      { property: "cookie", message: `Cookies are not allowed. ${HOST_INTERFACES_HINT}` },
      { property: "sendBeacon", message: `sendBeacon is not allowed. ${HOST_INTERFACES_HINT}` },
      ...["globalThis", "self"].flatMap((object) =>
        ANNOTATION_FORBIDDEN_GLOBALS.map((property) => ({
          object,
          property,
          message: `${object}.${property} is not allowed. ${HOST_INTERFACES_HINT}`,
        })),
      ),
    ],
    "no-restricted-syntax": [
      "error",
      {
        selector: `MemberExpression[object.name='window'][computed=false][property.name!=/^(${ANNOTATION_WINDOW_ALLOWLIST.join("|")})$/]`,
        message: `This window property is not allowed in packages/annotation. ${HOST_INTERFACES_HINT}`,
      },
      {
        selector: "MemberExpression[object.name='window'][computed=true]",
        message: "Computed window property access is not allowed in packages/annotation.",
      },
      {
        selector: "MemberExpression[property.name=/^(innerHTML|outerHTML|insertAdjacentHTML)$/]",
        message: HTML_SINK_MESSAGE,
      },
      {
        selector: "MemberExpression[property.value=/^(innerHTML|outerHTML|insertAdjacentHTML)$/]",
        message: HTML_SINK_MESSAGE,
      },
      {
        // esquery regexes cannot contain "/", so \W stands in for the path separator.
        selector: "ImportExpression[source.value=/(^|\\W)apps\\W|^@pinpoint\\W(web|widget|demo)/]",
        message: "packages/annotation must not import from apps/*.",
      },
    ],
    "no-restricted-imports": [
      "error",
      {
        patterns: [
          {
            group: [
              "apps/**",
              "**/apps/**",
              "@pinpoint/web",
              "@pinpoint/web/**",
              "@pinpoint/widget",
              "@pinpoint/widget/**",
              "@pinpoint/demo",
              "@pinpoint/demo/**",
            ],
            message: "packages/annotation must not import from apps/*.",
          },
        ],
      },
    ],
  },
};

// apps/web safe text (Req 19.8, 31.6). User strings are React text, usually through
// `src/components/text.tsx`; no code in apps/web may hand React or the DOM an HTML string.
const DANGEROUS_HTML_MESSAGE =
  "dangerouslySetInnerHTML is banned in apps/web; render user strings with <Text>.";
const WEB_HTML_SINK_MESSAGE =
  "HTML string sinks are banned in apps/web; render user strings with <Text> or set textContent.";

const WEB_DANGEROUS_HTML_SELECTORS = [
  {
    selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
    message: DANGEROUS_HTML_MESSAGE,
  },
  // createElement(tag, { dangerouslySetInnerHTML }) and prop objects spread into JSX.
  {
    selector: "ObjectExpression > Property[key.name='dangerouslySetInnerHTML']",
    message: DANGEROUS_HTML_MESSAGE,
  },
  {
    selector: "ObjectExpression > Property[key.value='dangerouslySetInnerHTML']",
    message: DANGEROUS_HTML_MESSAGE,
  },
];

// Applies to every apps/web file, tests included.
const webSafeTextEverywhere = {
  files: ["apps/web/**/*.{ts,tsx}"],
  rules: { "no-restricted-syntax": ["error", ...WEB_DANGEROUS_HTML_SELECTORS] },
};

// Shipped source only, like annotationBoundaries: tests may read `innerHTML` to assert that a
// user string created no elements. Replaces the rule above for these files, so it repeats the
// dangerouslySetInnerHTML selectors.
const webSafeTextSource = {
  files: [
    "apps/web/app/**/*.{ts,tsx}",
    "apps/web/src/**/*.{ts,tsx}",
    "apps/web/test/fixtures/**/*.{ts,tsx}",
  ],
  ignores: ["**/*.test.ts", "**/*.test.tsx"],
  rules: {
    "no-restricted-syntax": [
      "error",
      ...WEB_DANGEROUS_HTML_SELECTORS,
      {
        selector: "MemberExpression[property.name=/^(innerHTML|outerHTML|insertAdjacentHTML)$/]",
        message: WEB_HTML_SINK_MESSAGE,
      },
      {
        selector: "MemberExpression[property.value=/^(innerHTML|outerHTML|insertAdjacentHTML)$/]",
        message: WEB_HTML_SINK_MESSAGE,
      },
      {
        selector: "MemberExpression[object.name='document'][property.name=/^(write|writeln)$/]",
        message: WEB_HTML_SINK_MESSAGE,
      },
      {
        selector: "MemberExpression[object.name='document'][property.value=/^(write|writeln)$/]",
        message: WEB_HTML_SINK_MESSAGE,
      },
    ],
  },
};

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/.next/**",
      "**/dist/**",
      "**/build/**",
      "**/coverage/**",
      "**/out/**",
      "**/next-env.d.ts",
      "apps/web/public/widget.js",
      "apps/web/src/generated/**",
      "playwright-report/**",
      "test-results/**",
      "ignore/**",
      // Lint fixtures contain forbidden code on purpose; their tests lint them with `ignore: false`.
      "**/test/fixtures/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{ts,tsx,mts,cts,js,mjs}"],
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/consistent-type-imports": "error",
    },
  },
  // Config and script files run in Node.
  {
    files: ["**/*.config.{ts,mjs,js}", "scripts/**/*.ts", "e2e/**/*.ts", "prisma/**/*.ts"],
    languageOptions: { globals: { ...globals.node } },
  },
  // Browser code.
  {
    files: [
      "packages/annotation/**/*.ts",
      "apps/widget/**/*.ts",
      "apps/demo/**/*.ts",
      "apps/web/**/*.{ts,tsx}",
    ],
    languageOptions: { globals: { ...globals.browser } },
  },
  annotationBoundaries,
  // Next.js app.
  {
    files: ["apps/web/**/*.{ts,tsx}"],
    ...nextPlugin.configs["core-web-vitals"],
  },
  {
    files: ["apps/web/**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
    },
    languageOptions: { globals: { ...globals.node } },
  },
  webSafeTextEverywhere,
  webSafeTextSource,
);
