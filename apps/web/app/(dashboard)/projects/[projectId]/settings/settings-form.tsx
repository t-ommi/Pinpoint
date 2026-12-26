"use client";
// Project settings form: name, Base_URL and the Allowed_Origins editor (Req 5.4, 5.5). Every
// entry is checked with the shared normalizeOrigin before sending; any invalid entry blocks the
// whole submission and shows a message beside that entry. The API checks again and saves the
// three fields in one write.
import { LIMITS } from "@pinpoint/shared";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import type { FormEvent } from "react";

import { FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { fetchJson, toRequestError, useAnnounce } from "@/components/ui-state";
import { loginPathFor } from "@/lib/auth-paths";

import {
  BASE_URL_MESSAGE,
  NAME_MESSAGE,
  validateSettings,
  type SettingsErrors,
} from "./settings-logic";

export type ProjectSettingsValues = {
  name: string;
  baseUrl: string;
  allowedOrigins: string[];
};

type OriginEntry = { key: number; value: string };

const NO_ERRORS: SettingsErrors = { name: null, baseUrl: null, origins: [], originCount: null };

const SERVER_ORIGINS_MESSAGE = "One or more allowed origins are not valid.";

export function SettingsForm({
  projectId,
  initial,
}: {
  projectId: string;
  initial: ProjectSettingsValues;
}) {
  const router = useRouter();
  const announce = useAnnounce();
  const nextKey = useRef(initial.allowedOrigins.length);
  const [name, setName] = useState(initial.name);
  const [baseUrl, setBaseUrl] = useState(initial.baseUrl);
  const [origins, setOrigins] = useState<OriginEntry[]>(() =>
    initial.allowedOrigins.map((value, key) => ({ key, value })),
  );
  const [errors, setErrors] = useState<SettingsErrors>(NO_ERRORS);
  const [formError, setFormError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const settingsPath = `/projects/${encodeURIComponent(projectId)}/settings`;

  function updateOrigin(key: number, value: string) {
    setOrigins((list) => list.map((o) => (o.key === key ? { key, value } : o)));
  }

  function addOrigin() {
    setOrigins((list) =>
      list.length >= LIMITS.allowedOrigins.max
        ? list
        : [...list, { key: nextKey.current++, value: "" }],
    );
  }

  function removeOrigin(key: number) {
    const index = origins.findIndex((o) => o.key === key);
    setOrigins((list) => list.filter((o) => o.key !== key));
    setErrors((e) => ({ ...e, origins: e.origins.filter((_, i) => i !== index) }));
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    setStatus(null);
    const checked = validateSettings({
      name,
      baseUrl,
      allowedOrigins: origins.map((o) => o.value),
    });
    if (!checked.ok) {
      setErrors(checked.errors);
      setFormError("The settings were not saved. Fix the marked fields and try again.");
      return;
    }
    setErrors(NO_ERRORS);
    setPending(true);
    try {
      const saved = (await fetchJson(`/api/projects/${encodeURIComponent(projectId)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(checked.body),
      })) as ProjectSettingsValues;
      setName(saved.name);
      setBaseUrl(saved.baseUrl);
      setOrigins(saved.allowedOrigins.map((value) => ({ key: nextKey.current++, value })));
      setStatus("Settings saved.");
      announce("Settings saved.");
      router.refresh();
    } catch (err) {
      const error = toRequestError(err);
      if (error.kind === "unauthorized") {
        router.replace(loginPathFor(settingsPath));
      } else if (error.kind === "validation" && error.fields.length > 0) {
        setErrors({
          ...NO_ERRORS,
          name: error.fields.includes("name") ? NAME_MESSAGE : null,
          baseUrl: error.fields.includes("baseUrl") ? BASE_URL_MESSAGE : null,
          originCount: error.fields.includes("allowedOrigins") ? SERVER_ORIGINS_MESSAGE : null,
        });
        setFormError("The settings were not saved. Fix the marked fields and try again.");
      } else {
        setFormError(error.message);
      }
    }
    setPending(false);
  }

  return (
    <section aria-labelledby="settings-heading" className="flex flex-col gap-4">
      <h2 id="settings-heading" className="text-lg font-semibold">
        Project details
      </h2>
      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        <FormField
          name="name"
          label="Project name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          error={errors.name}
        />
        <FormField
          name="baseUrl"
          label="Base URL"
          type="url"
          inputMode="url"
          value={baseUrl}
          onChange={(e) => setBaseUrl(e.target.value)}
          error={errors.baseUrl}
        />
        <fieldset className="flex flex-col gap-2" aria-describedby="origins-help">
          <legend className="text-sm font-medium">Allowed origins</legend>
          <p id="origins-help" className="text-sm text-muted-foreground">
            {`Websites where the widget may run, such as https://example.com. ${LIMITS.allowedOrigins.min} to ${LIMITS.allowedOrigins.max} entries.`}
          </p>
          <ul className="flex flex-col gap-2">
            {origins.map((origin, index) => {
              const id = `origin-${origin.key}`;
              const error = errors.origins[index] ?? null;
              return (
                <li key={origin.key} className="flex flex-col gap-1">
                  <div className="flex items-center gap-2">
                    <label htmlFor={id} className="sr-only">
                      {`Allowed origin ${index + 1}`}
                    </label>
                    <Input
                      id={id}
                      value={origin.value}
                      inputMode="url"
                      spellCheck={false}
                      autoCapitalize="none"
                      onChange={(e) => updateOrigin(origin.key, e.target.value)}
                      aria-invalid={error !== null || undefined}
                      aria-describedby={error !== null ? `${id}-error` : undefined}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => removeOrigin(origin.key)}
                      disabled={origins.length <= LIMITS.allowedOrigins.min}
                      aria-label={`Remove allowed origin ${index + 1}`}
                    >
                      Remove
                    </Button>
                  </div>
                  {error !== null ? (
                    <p id={`${id}-error`} className="text-sm text-destructive">
                      {error}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {errors.originCount !== null ? (
            <p className="text-sm text-destructive">{errors.originCount}</p>
          ) : null}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="self-start"
            onClick={addOrigin}
            disabled={origins.length >= LIMITS.allowedOrigins.max}
          >
            Add origin
          </Button>
        </fieldset>
        <p className="min-h-5 text-sm">
          {formError === null ? status : <span className="text-destructive">{formError}</span>}
        </p>
        <Button type="submit" disabled={pending} className="self-start">
          {pending ? "Saving…" : "Save settings"}
        </Button>
      </form>
    </section>
  );
}
