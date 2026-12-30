# Pinpoint

A website feedback platform. Reviewers click an element on a live website and leave feedback
pinned to it. The team triages that feedback in the Pinpoint Dashboard.

The monorepo contains:

| Path              | What it is                                                                 |
| ----------------- | -------------------------------------------------------------------------- |
| `apps/web`        | Pinpoint_App: Next.js Dashboard, API, Review_Workspace and `/widget.js`    |
| `apps/widget`     | The embeddable widget, bundled into `apps/web/public/widget.js`            |
| `apps/demo`       | Demo_Site: a small Vite site with the widget installed, for trying reviews |
| `packages/shared` | Types and logic shared by the app and the widget                           |
| `prisma`          | Database schema, migrations and the development seed                       |
| `e2e`             | Playwright Acceptance_Suite                                                |

For hosting, environment variables in production and the release checklist, see
[docs/deployment.md](docs/deployment.md). For features planned after the MVP, see
[docs/roadmap.md](docs/roadmap.md).

## Using Pinpoint

The examples below use `https://your-app.example` for the Pinpoint_App and
`https://your-site.example` for the website being reviewed. Substitute your own URLs.

### 1. Create a Project

1. Open the Pinpoint_App and register at `/register`, or sign in at `/login`.
2. Go to **Projects** and choose **New project**.
3. Enter a name and the Base_URL of the website you want reviewed, for example
   `https://your-site.example`.

### 2. Copy and install the Widget_Snippet

1. Open the Project's **Settings** page (`/projects/:id/settings`).
2. Under **Widget snippet**, choose **Copy snippet**. The snippet looks like this, with the
   `widget.js` URL taken from the app's `APP_URL`:

   ```html
   <script
     src="https://your-app.example/widget.js"
     data-project-id="YOUR-PROJECT-ID"
     defer
   ></script>
   ```

3. Paste the snippet into every page of your website, just before the closing `</body>` tag,
   and deploy the site.

### 3. Add the website origin to Allowed_Origins

The widget only works on origins listed in the Project's Allowed_Origins.

1. On the Project's **Settings** page, add your website's origin to **Allowed origins**.
2. An origin is the scheme, host and port only, with no path or trailing slash. For example,
   `https://your-site.example` or `http://localhost:5173`, but not
   `https://your-site.example/pricing`.
3. Add one entry for each origin the site is served from, such as staging and production.

### 4. Invite teammates (optional)

On the **Settings** page, create an invite with the teammate's email and a Role (Member or
Reviewer), then copy the Invite_Link. The link is shown only once, right after you create the
invite. Pinpoint does not send email, so share the link yourself. The invited person opens the
link, signs in or registers, and joins the Project with that Role.

### 5. Start a review in the Review_Workspace

1. Open the Project and choose **Open review workspace** (`/projects/:id/review`). The Review_Workspace loads
   your website next to the feedback list.
2. Turn on Review_Mode.
3. Click the element you want to comment on.
4. Write your feedback, choose a category, and submit. The feedback appears in the list,
   pinned to that element.

You can also review directly on your website, without the Review_Workspace. Open a page that
has the Widget_Snippet and use the widget's controls. The widget opens a sign-in popup for the
Pinpoint_App, so allow popups for your site if the browser blocks it.

Some websites forbid being shown inside another page (through `X-Frame-Options` or a
`frame-ancestors` Content-Security-Policy). In that case the Review_Workspace cannot embed the
site and offers to open it in a new tab instead. Review there with the widget as described
above.

### 6. Set a Priority

When you submit feedback, choose a Priority: Low, Medium, High or Urgent. The Composer starts
with None selected and will not submit until you pick one of the four. Owners, Members and the
author of an item can change its Priority later during triage.

### 7. Edit feedback and view its history

The author of a feedback item (and nobody else, including Owners) can edit its text and
category, in the Review_Workspace sidebar or on the Dashboard thread page.

1. Choose the edit control on your feedback and change the text or category.
2. Choose save and confirm the dialog. The change is recorded in the Revision_History and the
   item shows an edited marker.
3. If someone else changed the item since you opened the form, the save is rejected with a
   message and your text stays in the form. Review the latest content and save again.

The author and Owners can open the history of an item to see its earlier versions.

### 8. Delete feedback and use the Deleted_View

The author of a feedback item, or an Owner, can delete it with the delete control. A
confirmation dialog shows the title and states that the feedback and its replies will be
hidden. Deleting does not erase data. The feedback, its replies and all revisions stay stored.
The item disappears from lists, counts and the Pin on the page, and the other Pins keep their
numbers.

Owners can open the Deleted_View from a link on the Dashboard feedback page
(`/projects/:id/feedback/deleted`). It lists deleted feedback and replies, newest first, with who
deleted each item and when, and a view history control for each. Members and Reviewers see a
notice that only Owners can view deleted items. Use **Back to Feedback** to return.

### 9. Recreate the reviewer's view

Every feedback thread has a Recreate_Action, on the Dashboard thread page and in the
Review_Workspace sidebar. It opens the Review_Workspace on the page the reviewer used, with the
frame sized to the reviewer's viewport and scrolled to where they were, and highlights the
element. If the viewport is larger than the available space, the frame is scaled down and the
toolbar shows the scale. A notice lists captured browser, operating system, pixel ratio and
color scheme values that differ from yours, because those cannot be reproduced inside the
frame. Choose the exit control or a viewport preset to leave Recreate_Mode.

## Local development

### Prerequisites

- Node.js 22 or later
- pnpm 10 (the version is pinned in `package.json`; `corepack enable` installs it)
- A PostgreSQL database (for example a Neon branch). The database tests need a second,
  disposable database.

### Setup

1. Install dependencies. This also runs `prisma generate`.

   ```sh
   pnpm install
   ```

2. Copy `.env.example` to `.env` at the repo root and fill in real values. Every variable is
   described in that file. Copy the app variables (`APP_URL`, `DATABASE_URL`, `DIRECT_URL`,
   `AUTH_SECRET`) to `apps/web/.env.local` as well, and the `VITE_PINPOINT_*` variables to
   `apps/demo/.env.local`. Never commit real credentials.

3. Apply migrations and seed the development data:

   ```sh
   pnpm db:deploy
   pnpm db:seed
   ```

   The seed creates a Project whose Base_URL is `DEMO_URL` and whose ID is `SEED_PROJECT_ID`
   in `prisma/seed-data.ts`. Set `VITE_PINPOINT_PROJECT_ID` to that ID. The seed also creates
   one User per Role:
   - `owner@example.test` (Owner)
   - `member@example.test` (Member)
   - `reviewer@example.test` (Reviewer)

   All three share a development-only password: `DEFAULT_DEV_PASSWORD` in
   `prisma/seed-data.ts`, or the value of `SEED_PASSWORD` if you set it when seeding.

   The seeded Project starts with no Allowed_Origins. Sign in as the Owner and add
   `http://localhost:5173` on the Settings page before using the widget on the Demo_Site.

4. Start the servers, each in its own terminal:

   ```sh
   pnpm --filter @pinpoint/web dev    # Pinpoint_App on http://localhost:3000
   pnpm --filter @pinpoint/demo dev   # Demo_Site on http://localhost:5173
   ```

   The app's `dev` script builds the widget first, so `/widget.js` is served from
   `apps/web/public`.

Do not set `NODE_ENV=development` in your shell. Next.js `next dev` and `next build` set
`NODE_ENV` themselves and misbehave when the shell overrides it.

### Commands

Run these from the repo root.

| Command             | What it does                                                                  |
| ------------------- | ----------------------------------------------------------------------------- |
| `pnpm lint`         | Repo checks (no hard-coded deployment domains, no duplicate code) and ESLint  |
| `pnpm typecheck`    | TypeScript checks for every workspace                                         |
| `pnpm test`         | Unit and property tests (Vitest) for every workspace                          |
| `pnpm format:check` | Prettier check (`pnpm format` rewrites files)                                 |
| `pnpm build:widget` | Builds `widget.js` and fails if it exceeds 150 KB gzipped                     |
| `pnpm test:db`      | Database tests against `TEST_DATABASE_URL`                                    |
| `pnpm test:e2e`     | Playwright Acceptance_Suite in Chromium                                       |
| `pnpm db:generate`  | Regenerates the Prisma client                                                 |
| `pnpm db:migrate`   | Creates and applies a new migration during development (`prisma migrate dev`) |
| `pnpm db:deploy`    | Applies pending migrations (`prisma migrate deploy`)                          |
| `pnpm db:seed`      | Seeds the development Users, Project and Feedback                             |

`pnpm test:db` migrates, truncates and seeds the database in `TEST_DATABASE_URL`. Use a
separate, disposable database. The suite refuses to run when `TEST_DATABASE_URL` points at the
same database as `DATABASE_URL` or `DIRECT_URL`.

`pnpm test:e2e` starts the Pinpoint_App and the Demo_Site locally, or reuses ones already
running, when `E2E_APP_URL` and `E2E_DEMO_URL` point at `localhost`. When they point at
deployed URLs, it starts nothing and tests those deployments. The suite creates its own Users
and Projects, so it needs no account credentials. Run `pnpm exec playwright install chromium`
once before the first run.

Timing tests, tagged `@perf`, are left out of `pnpm test:e2e`. Run them with
`pnpm test:e2e:perf`, which uses one worker so no other test competes for the CPU.

## License

See [LICENSE](LICENSE).
