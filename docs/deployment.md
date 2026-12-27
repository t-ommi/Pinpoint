# Deployment

Pinpoint deploys as two Vercel projects from this monorepo, plus one Neon PostgreSQL project.

| Vercel project | Root Directory | Config file             | Serves                                         |
| -------------- | -------------- | ----------------------- | ---------------------------------------------- |
| Pinpoint_App   | `apps/web`     | `apps/web/vercel.json`  | Dashboard, Review_Workspace, API, `/widget.js` |
| Demo_Site      | `apps/demo`    | `apps/demo/vercel.json` | Static Vite site used by the Acceptance_Suite  |

The two projects must be on different sites (for example the App on its own domain and the Demo_Site on a `vercel.app` subdomain), so Widget requests from the Demo_Site to the API are cross-site (Req 33.9). Domains are assigned in each Vercel project's **Settings → Domains** and passed to code through environment variables. Source files never contain them (Req 2.6, checked by `pnpm lint:repo`).

## Project settings (both projects)

- Connect the same Git repository and set **Root Directory** to the app folder in the table above. Vercel then reads `vercel.json` from that folder ([Vercel monorepo docs](https://vercel.com/docs/monorepos)).
- Keep **Include files outside the root directory in the Build Step** enabled. The build needs the workspace root (`pnpm-workspace.yaml`, `pnpm-lock.yaml`, `prisma/`, `prisma.config.ts`, `packages/*`).
- Leave the Install Command at its default. Vercel detects pnpm from the lockfile and installs the whole workspace. The root `postinstall` runs `prisma generate`, which needs no database URL.
- Use Node.js 22.x (Prisma 7 needs 22.12 or later).
- On the Pinpoint_App project, set **Root Directory → Skip deployment** to **Disabled**. Vercel's "skip unaffected projects" only follows dependencies declared in `package.json`, and `apps/web` builds `apps/widget` (and through it `packages/annotation`) with `pnpm --filter`, without declaring it as a dependency. A widget-only commit would otherwise not redeploy `/widget.js`.

## Pinpoint_App (`apps/web`)

### Build command

`apps/web/vercel.json` sets:

```sh
export DIRECT_URL="${DATABASE_URL_UNPOOLED:-$DIRECT_URL}" && pnpm --workspace-root run db:deploy && pnpm --filter @pinpoint/web build
```

1. `DIRECT_URL` is taken from `DATABASE_URL_UNPOOLED` when the Neon integration provides it, so every deployment migrates the Neon branch it was given. Otherwise the project's own `DIRECT_URL` is used.
2. `pnpm --workspace-root run db:deploy` runs `prisma migrate deploy` from the repository root, where `prisma.config.ts` points Prisma at `DIRECT_URL` (Req 2.3). The spec's `pnpm prisma migrate deploy` is written this way because the Build Command runs in `apps/web`, and the Prisma CLI and config live at the root.
3. `pnpm --filter @pinpoint/web build` builds `widget.js` and then runs `next build`.

Migrations run before the new version is built, so the database is migrated before it serves traffic (Req 34.11). Every step is joined with `&&`: a failed migration fails the build, and Vercel keeps serving the previous deployment (Req 34.12). Because the database changes before traffic switches, each migration must work with the version that is still running (expand first, contract in a later release).

### Environment variables

The App validates these at `next build` and at server start, and stops with the names of the missing ones (Req 2.1, 2.7). Set them in **Settings → Environment Variables**.

| Variable       | Production                                             | Preview                                                             |
| -------------- | ------------------------------------------------------ | ------------------------------------------------------------------- |
| `APP_URL`      | Public App URL, for example `https://<app-domain>`     | Leave unset: previews use `https://<VERCEL_BRANCH_URL>` (see below) |
| `DATABASE_URL` | Pooled Neon URL of the production branch (integration) | Pooled URL of the `preview/<git-branch>` branch (integration)       |
| `DIRECT_URL`   | Direct (non-pooled) Neon URL of the production branch  | See "Neon preview branches" below                                   |
| `AUTH_SECRET`  | Long random string (`openssl rand -base64 32`)         | A different long random string                                      |

On a preview deployment (`VERCEL_ENV=preview`) with no `APP_URL`, `env.ts` uses `https://<VERCEL_BRANCH_URL>`, the branch's stable preview address. Sign-in redirects, the same-origin check for Session requests, Invite links and the Widget_Snippet then all use the preview's own address. Open previews through that branch address (`<project>-git-<branch>-<team>.vercel.app`); the per-deployment URL is a different origin, so sign-in there sends you to the branch address.

Mark `DATABASE_URL`, `DIRECT_URL` and `AUTH_SECRET` as **Sensitive**. Never scope a production `DIRECT_URL` to the Preview environment: a preview build would then migrate the production database.

### Security headers

`apps/web/next.config.ts` adds the headers from `apps/web/src/server/security-headers.ts`:

- Every response: `Content-Security-Policy: frame-ancestors 'none'; frame-src https:` (plus `http://localhost:*` and `http://127.0.0.1:*` in development or when `APP_URL` is a loopback URL), `X-Content-Type-Options: nosniff` and `Referrer-Policy: strict-origin-when-cross-origin`. `frame-src https:` lets the Review_Workspace embed any https Project site; Project origins are not listed because they differ per Project.
- `/widget.js`: `Cross-Origin-Resource-Policy: cross-origin` so other sites can load it, and `Cache-Control: public, max-age=300, must-revalidate` because the file name is not content-hashed.
- No `Cross-Origin-Opener-Policy` is sent. `/widget-auth` opens as a popup and posts the Review_Token through `window.opener`, which `same-origin` would remove.

## Demo_Site (`apps/demo`)

`apps/demo/vercel.json` builds the Vite site into `dist` and sends `Content-Security-Policy: frame-ancestors 'self' <App origin>` with no `X-Frame-Options`, so only the App's Review_Workspace can frame it (Req 33.10). `vercel.json` is static, so the App origin is written in that file. Deployment configuration is allowed to name domains (Req 2.6). If the App domain changes, update this value. (A `vercel.ts` file could read the origin from an environment variable instead, see [Programmatic Configuration with vercel.ts](https://vercel.com/docs/project-configuration/vercel-ts); Vercel accepts only one of the two files per project.)

### Environment variables

Read by Vite at build time (Req 33.5). If either is missing, pages render without the widget and show a notice naming it (Req 33.6).

| Variable                   | Value                                                  |
| -------------------------- | ------------------------------------------------------ |
| `VITE_PINPOINT_PROJECT_ID` | ID of the Project created on the App for the Demo_Site |
| `VITE_PINPOINT_WIDGET_URL` | `https://<app-domain>/widget.js`                       |

These values end up in public HTML, so they must not be secrets. `APP_URL` is only read by the local Vite dev and preview servers to set the same `frame-ancestors` header; the deployed site does not use it.

## Neon preview branches

Install the Neon-Managed Vercel integration on the **Pinpoint_App** project only ([Neon docs](https://neon.com/docs/guides/neon-managed-vercel-integration)):

- Production uses the branch chosen at connect time. Each preview deployment gets its own `preview/<git-branch>` branch, created from the default branch.
- The integration sets `DATABASE_URL` (pooled) and `DATABASE_URL_UNPOOLED` (direct) for each deployment. It does not set `DIRECT_URL`.
- The build command copies `DATABASE_URL_UNPOOLED` into `DIRECT_URL`, so `prisma migrate deploy` runs against the preview branch and never against production.
- Enable **Automatically delete obsolete Neon branches** so preview branches are removed with their Git branches. Each active preview branch has its own compute and counts toward the project's compute limit.

The App also checks `DIRECT_URL` at runtime (Req 2.1), and the export in the build command does not reach the running functions. So `apps/web/src/server/env.ts` uses `DATABASE_URL_UNPOOLED` as `DIRECT_URL` when `DIRECT_URL` is unset or blank. For Production, keep `DIRECT_URL` set in Vercel to the production branch's direct URL; an explicit `DIRECT_URL` always wins. For Preview, leave `DIRECT_URL` unset so each deployment uses its own branch.

## Release checklist

1. Both projects build green on a preview deployment.
2. Promote, or merge to the production branch.
3. Run the Acceptance_Suite against the deployed domains (Req 34.13, 34.14): in GitHub, **Actions → Acceptance_Suite (production) → Run workflow**. The workflow (`.github/workflows/acceptance-production.yml`) runs `pnpm test:e2e` against the domains and then deletes the test data with `pnpm e2e:cleanup --confirm`, also when tests fail.

## Production acceptance runs

The Acceptance_Suite registers its own Users (`run-…@example.com`) and Projects through the public API, so it needs no secrets. Removing that data afterwards needs a database connection, which the workflow makes as a dedicated role that can only do the cleanup.

One-time setup:

1. In the Neon SQL Editor, on the production branch, create the role with SQL. Roles created in the Neon Console are added to `neon_superuser`, so do not use the Console for this one.

   ```sql
   CREATE ROLE pinpoint_e2e_cleanup WITH LOGIN PASSWORD '<long random password>';
   ```

2. Run the grants in `prisma/cleanup-role.sql` in the same editor. The role can read only the columns the cleanup filters on, and delete only Projects, Users and rate-limit hits; the rest goes through `ON DELETE CASCADE`. It cannot read password hashes, Feedback text or Sessions. `pnpm test:db` runs the cleanup as this role (`prisma/integration/cleanup-role.test.ts`), so a schema change that needs a new grant fails there first. Rerun the file on production after changing it.
3. In GitHub, **Settings → Secrets and variables → Actions**:
   - Variables: `E2E_APP_URL` (`https://<app-domain>`) and `E2E_DEMO_URL` (`https://<demo-domain>`).
   - Secret: `CLEANUP_DATABASE_URL`, the production branch's direct (non-pooled) connection string with `pinpoint_e2e_cleanup` and its password as the user.

`e2e/widget-slice.spec.ts` skips itself on deployments: it mints a dev Review_Token with the local database credentials. `core-review-flow.spec.ts` covers the same flow through the normal sign-in.

The cleanup deletes every test User, so do not run the Acceptance_Suite against production from your machine while the workflow runs. To clean up after a local run against production, set `CLEANUP_DATABASE_URL` in your shell and run `pnpm e2e:cleanup` (dry run), then `pnpm e2e:cleanup --confirm`.
