// Response headers that let the Pinpoint_App embed Demo_Site pages in the Review_Workspace
// iframe (Req 33.10). Used by the Vite dev and preview servers; production headers are in
// vercel.json. No X-Frame-Options header is sent, because it cannot name an allowed origin.

/** Returns the origin of `appUrl`, or null when it is not an absolute http(s) URL. */
export function appOrigin(appUrl: string | undefined): string | null {
  if (!appUrl?.trim()) return null;
  try {
    const url = new URL(appUrl.trim());
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

/** `Content-Security-Policy` value allowing framing by the page's own origin and the App origin. */
export function frameAncestorsPolicy(appUrl: string | undefined): string {
  const origin = appOrigin(appUrl);
  return origin ? `frame-ancestors 'self' ${origin}` : "frame-ancestors 'self'";
}
