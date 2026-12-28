// Vite multi-page build for the Demo_Site. The Widget_Snippet is injected into every page at
// build time from VITE_PINPOINT_PROJECT_ID and VITE_PINPOINT_WIDGET_URL (Req 33.5, 33.6).
// Values are read from the process environment (Vercel) and from .env files in the repository
// root and in this workspace; workspace files win over root files.
//
// The dev server (never the production build) also supports the Widget compatibility test
// (annotation-tools Req 14.5): `?widgetSrc=/legacy/widget.js` loads the previous Widget build
// that CI copies to `legacy/dist/widget.js`. That Widget sends API requests to the origin of its
// own `src`, which is the Demo_Site here, so `/api` is proxied to the Pinpoint_App.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv, type Plugin, type ProxyOptions } from "vite";
import { frameAncestorsPolicy } from "./src/frame-headers";
import { injectRemoveCtaScript } from "./src/page";
import {
  LEGACY_WIDGET_PATH,
  WIDGET_URL_VAR,
  injectWidget,
  widgetSrcOverride,
  type WidgetEnv,
} from "./src/widget-config";

const fromHere = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** Where CI puts the previous Widget build (gitignored). */
const LEGACY_WIDGET_FILE = fromHere("legacy/dist/widget.js");

function demoPages(env: WidgetEnv, mode: string): Plugin {
  return {
    name: "pinpoint-demo-pages",
    transformIndexHtml(html, ctx) {
      // `ctx.server` is set only by the dev server, where `originalUrl` carries the query.
      const widgetSrc = ctx.server ? widgetSrcOverride(ctx.originalUrl, mode) : null;
      return injectWidget(injectRemoveCtaScript(html), env, { widgetSrc });
    },
  };
}

function legacyWidget(): Plugin {
  return {
    name: "pinpoint-legacy-widget",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(LEGACY_WIDGET_PATH, (req, res, next) => {
        if (req.method !== "GET" && req.method !== "HEAD") return next();
        readFile(LEGACY_WIDGET_FILE).then(
          (body) => {
            res.setHeader("Content-Type", "text/javascript; charset=utf-8");
            res.setHeader("Cache-Control", "no-store");
            res.end(req.method === "HEAD" ? undefined : body);
          },
          () => {
            res.statusCode = 404;
            res.setHeader("Content-Type", "text/plain; charset=utf-8");
            res.end("No legacy Widget build. CI builds it from the merge-base with main.");
          },
        );
      });
    },
  };
}

/** Proxies `/api` to the Pinpoint_App origin of the configured widget URL, when it parses. */
function apiProxy(env: WidgetEnv): Record<string, ProxyOptions> {
  let url: URL;
  try {
    url = new URL(env[WIDGET_URL_VAR]?.trim() ?? "");
  } catch {
    return {};
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return {};
  return { "/api/": { target: url.origin, changeOrigin: true } };
}

export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, fromHere("../.."), ""), ...loadEnv(mode, fromHere("."), "") };
  // Lets the local Pinpoint_App frame the dev and preview servers (Req 33.10).
  const headers = { "Content-Security-Policy": frameAncestorsPolicy(env.APP_URL) };
  return {
    plugins: [demoPages(env, mode), legacyWidget()],
    server: {
      port: 5173,
      strictPort: true,
      headers,
      ...(mode === "production" ? {} : { proxy: apiProxy(env) }),
    },
    preview: { port: 5173, strictPort: true, headers },
    build: {
      rollupOptions: {
        input: { index: fromHere("index.html"), about: fromHere("about.html") },
      },
    },
  };
});
