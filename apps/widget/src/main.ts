// widget.js entry point. `document.currentScript` is only set while the script first runs, so
// it is read here synchronously and handed to the bootstrap.
import { bootstrap } from "./bootstrap";

// esbuild replaces `process.env.NODE_ENV` with "production" in the minified build, so the Bridge
// warning for invalid messages exists only in development builds (Req 26.6).
declare const process: { env: { NODE_ENV?: string } };
const devWarn =
  process.env.NODE_ENV !== "production" ? (message: string) => console.warn(message) : undefined;

bootstrap({ window, currentScript: document.currentScript, devWarn });
