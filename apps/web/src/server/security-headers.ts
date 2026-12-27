// HTTP response headers for the Pinpoint_App (design "Security headers"; Req 33.9).
//
// - Every response: `frame-ancestors 'none'` (the App is never framed), `frame-src` limited to
//   `https:` so the Review_Workspace can embed any https Project site, nosniff and a
//   Referrer-Policy. Project origins are not listed one by one: they change per Project and
//   CSP `frame-src` only restricts what the App may embed, not who may embed the App.
// - `http://localhost:*` and `http://127.0.0.1:*` are added to `frame-src` outside production
//   and whenever the App itself runs on a loopback host, so local reviews of a local site work.
// - `/widget.js` is loaded cross-origin by reviewed sites, so it gets
//   `Cross-Origin-Resource-Policy: cross-origin` and a short shared cache lifetime.
// - No `Cross-Origin-Opener-Policy` is sent anywhere: `/widget-auth` runs in a popup and needs
//   `window.opener` to post the Review_Token back to the reviewed site.
//
// Pure and import-free, because `next.config.ts` loads it through Next's config loader.

export type HeaderEntry = { key: string; value: string };
export type HeaderRule = { source: string; headers: HeaderEntry[] };

const LOOPBACK_FRAME_SOURCES = ["http://localhost:*", "http://127.0.0.1:*"];

function isLoopbackUrl(value: string | undefined): boolean {
  if (!value || !URL.canParse(value)) return false;
  const { hostname } = new URL(value);
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

/** `Content-Security-Policy` value for every App response. */
export function appContentSecurityPolicy(options: {
  nodeEnv: string | undefined;
  appUrl: string | undefined;
}): string {
  const allowLoopback = options.nodeEnv !== "production" || isLoopbackUrl(options.appUrl);
  const frameSrc = ["https:", ...(allowLoopback ? LOOPBACK_FRAME_SOURCES : [])];
  return `frame-ancestors 'none'; frame-src ${frameSrc.join(" ")}`;
}

/** Header rules for `next.config.ts` `headers()`. Later rules add to earlier ones. */
export function securityHeaderRules(env: Record<string, string | undefined>): HeaderRule[] {
  const csp = appContentSecurityPolicy({ nodeEnv: env.NODE_ENV, appUrl: env.APP_URL });
  return [
    {
      source: "/:path*",
      headers: [
        { key: "Content-Security-Policy", value: csp },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      ],
    },
    {
      source: "/widget.js",
      headers: [
        { key: "Cross-Origin-Resource-Policy", value: "cross-origin" },
        // The file name is not content-hashed, so caches revalidate after five minutes.
        { key: "Cache-Control", value: "public, max-age=300, must-revalidate" },
      ],
    },
  ];
}
