// Build-time Widget_Snippet injection for the Demo_Site (Req 33.5, 33.6).
// The Project ID and widget URL come only from environment configuration; nothing is written
// into the source (Req 2.6). This module has no Vite or Node dependencies so it is unit-testable.

export const PROJECT_ID_VAR = "VITE_PINPOINT_PROJECT_ID";
export const WIDGET_URL_VAR = "VITE_PINPOINT_WIDGET_URL";

/** Id of the visible banner shown when widget configuration is missing. */
export const CONFIG_NOTICE_ID = "pinpoint-config-notice";

export type WidgetEnv = Readonly<Record<string, string | undefined>>;

export type WidgetConfig =
  { ok: true; projectId: string; widgetUrl: string } | { ok: false; missing: string[] };

/** Reads both values from `env`. Absent, empty and whitespace-only values count as missing. */
export function resolveWidgetConfig(env: WidgetEnv): WidgetConfig {
  const projectId = env[PROJECT_ID_VAR]?.trim() ?? "";
  const widgetUrl = env[WIDGET_URL_VAR]?.trim() ?? "";
  const missing: string[] = [];
  if (!projectId) missing.push(PROJECT_ID_VAR);
  if (!widgetUrl) missing.push(WIDGET_URL_VAR);
  if (missing.length > 0) return { ok: false, missing };
  return { ok: true, projectId, widgetUrl };
}

/** Escapes text for use in HTML element content and double-quoted attribute values. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** The Widget_Snippet script tag, in the same shape the Dashboard shows to Owners. */
export function renderWidgetSnippet(projectId: string, widgetUrl: string): string {
  return `<script src="${escapeHtml(widgetUrl)}" data-project-id="${escapeHtml(projectId)}" defer></script>`;
}

/** Visible banner naming every missing configuration value. */
export function renderConfigNotice(missing: readonly string[]): string {
  const names = missing.map((name) => `<code>${escapeHtml(name)}</code>`).join(", ");
  return (
    `<div id="${CONFIG_NOTICE_ID}" class="config-notice" role="alert">` +
    `Pinpoint widget not loaded. Missing configuration: ${names}.` +
    `</div>`
  );
}

/**
 * Returns `html` with the Widget_Snippet added before `</head>`, or, when configuration is
 * missing, with no snippet and the notice added at the start of `<body>`.
 */
export function injectWidget(html: string, env: WidgetEnv): string {
  const config = resolveWidgetConfig(env);
  if (config.ok) {
    const snippet = renderWidgetSnippet(config.projectId, config.widgetUrl);
    if (!/<\/head>/i.test(html)) throw new Error("injectWidget: page has no </head>");
    return html.replace(/<\/head>/i, `  ${snippet}\n  </head>`);
  }
  const notice = renderConfigNotice(config.missing);
  if (!/<body[^>]*>/i.test(html)) throw new Error("injectWidget: page has no <body>");
  return html.replace(/<body[^>]*>/i, (body) => `${body}\n    ${notice}`);
}
