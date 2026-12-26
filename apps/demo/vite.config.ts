// Vite multi-page build for the Demo_Site. The Widget_Snippet is injected into every page at
// build time from VITE_PINPOINT_PROJECT_ID and VITE_PINPOINT_WIDGET_URL (Req 33.5, 33.6).
// Values are read from the process environment (Vercel) and from .env files in the repository
// root and in this workspace; workspace files win over root files.
import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv, type Plugin } from "vite";
import { frameAncestorsPolicy } from "./src/frame-headers";
import { injectRemoveCtaScript } from "./src/page";
import { injectWidget, type WidgetEnv } from "./src/widget-config";

const fromHere = (path: string) => fileURLToPath(new URL(path, import.meta.url));

function demoPages(env: WidgetEnv): Plugin {
  return {
    name: "pinpoint-demo-pages",
    transformIndexHtml(html) {
      return injectWidget(injectRemoveCtaScript(html), env);
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, fromHere("../.."), ""), ...loadEnv(mode, fromHere("."), "") };
  // Lets the local Pinpoint_App frame the dev and preview servers (Req 33.10).
  const headers = { "Content-Security-Policy": frameAncestorsPolicy(env.APP_URL) };
  return {
    plugins: [demoPages(env)],
    server: { port: 5173, strictPort: true, headers },
    preview: { port: 5173, strictPort: true, headers },
    build: {
      rollupOptions: {
        input: { index: fromHere("index.html"), about: fromHere("about.html") },
      },
    },
  };
});
