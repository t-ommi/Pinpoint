# Requirements Document

## Introduction

Pinpoint is a collaborative website feedback application. A signed-in reviewer clicks an element on a website, writes feedback, and the feedback is saved with an anchor to that element. Teammates and clients see the same numbered pins, reply in threads, and mark threads resolved.

This spec covers the widget MVP (Phases 0 to 5 of `ignore/Pinpoint-Merged-MVP-Plan.md`): the pnpm monorepo, the demo site, the annotation package, the `widget.js` script-tag integration, authentication, projects, the dashboard, the feedback API, threads and replies, status changes, filters, copy-paste invites, membership and roles, cross-account access control, the review workspace with an iframe bridge and in-page fallback, unlocated feedback with reattachment, accessibility and UI states, and the acceptance suite with deployment.

The browser extension (Phase 6) is out of scope. This spec only requires the architecture that lets the extension reuse the annotation code later: integration-agnostic host interfaces, one shared anchor format, and one shared URL normalization function.

Confirmed stack: Next.js (App Router), React, TypeScript, Tailwind CSS, shadcn/ui, Next.js route handlers, PostgreSQL through Prisma, Auth.js (Credentials provider), Zod, Vitest, Playwright, pnpm workspaces. Hosting: Vercel Hobby for the app, Neon Free for the database (Neon Launch at release). Domains: `pinpoint.t-cheung.com` for the app, API and `widget.js`; `pinpoint-demo.vercel.app` for the demo site.

Out of scope: browser extension implementation, screenshots, realtime updates, guest review links, Firefox and Safari, GitHub and Jira integrations, AI features, sending email, email verification, password reset, and Resend.

Numeric limits marked "(assumed)" in the acceptance criteria are proposed defaults chosen for this spec. The source plans call these values "short-lived" or "capped" without giving numbers.

## Glossary

- **Pinpoint_App**: The Next.js application in `apps/web`, containing the Dashboard, the Review_Workspace and the API.
- **API**: The Next.js route handlers under `/api` in the Pinpoint_App.
- **Dashboard**: The authenticated pages of the Pinpoint_App for projects, feedback, settings and membership.
- **Auth_Service**: The Auth.js configuration in the Pinpoint_App that handles registration, sign-in, sign-out and sessions using email and password.
- **Session**: An Auth.js session that identifies a signed-in User in the Pinpoint_App.
- **User**: A person with a Pinpoint account.
- **Project**: A website under review, with a name, a Base_URL, Allowed_Origins and an owner.
- **Base_URL**: The primary website URL configured on a Project.
- **Allowed_Origins**: The list of origins (scheme, host and port) configured on a Project from which the Widget may call the API.
- **Membership**: The link between a User and a Project, carrying exactly one Role.
- **Role**: One of Owner, Member or Reviewer.
- **Member_Of_Project**: A User who holds a Membership in the Project referenced by a request.
- **Permission_Guard**: The server-side helper (`requireMember(projectId, minRole)`) that every API handler calls to check Membership and Role.
- **Page**: A Canonical_URL within a Project. Each pair of Project and Canonical_URL is unique.
- **Feedback**: An anchored item on a Page with a title, a body, a Category, a Status, an author, an Anchor, timestamps and a resolved timestamp.
- **Reply**: A message in the thread of one Feedback item, with an author, a body and a creation timestamp.
- **Category**: One of Bug, Design, Suggestion, Accessibility, Content or Other.
- **Status**: One of Open, In progress or Resolved.
- **Invite**: A pending invitation to a Project for one email address and Role, stored with a token hash, an expiry time and an accepted time.
- **Invite_Link**: The URL containing the plaintext Invite token that an Owner copies and shares manually.
- **Review_Token**: A short-lived bearer token scoped to one User and one Project, used by the Widget to call the API.
- **Widget**: The `widget.js` bundle built from `apps/widget` and loaded on a reviewed website through one script tag.
- **Widget_Snippet**: The script tag an Owner copies from the Dashboard, containing the public Project ID.
- **Annotation_Package**: The `packages/annotation` library that provides Review_Mode, the Highlighter, the Click_Interceptor, the Anchor_Generator, the Anchor_Resolver, the Pin_Renderer and the Composer.
- **Shared_Package**: The `packages/shared` library containing Zod schemas, types, Roles, Categories, Statuses, the Anchor schema and the URL_Normalizer.
- **Host_Interfaces**: The `AuthProvider`, `ApiClient`, `Storage` and `PanelHost` interfaces that an integration supplies to the Annotation_Package.
- **Review_Mode**: The state of the Annotation_Package in which hovering highlights elements and clicking selects an element for feedback.
- **Highlighter**: The Annotation_Package component that draws an outline overlay around the element under the pointer.
- **Click_Interceptor**: The Annotation_Package component that captures clicks in the capture phase during Review_Mode.
- **Anchor**: A versioned JSON object describing a selected element, as defined in Requirement 14.
- **Anchor_Generator**: The Annotation_Package component that builds an Anchor from a selected element and click position.
- **Anchor_Resolver**: The Annotation_Package component that finds the element matching a stored Anchor in the current DOM.
- **Anchor_Printer**: The Shared_Package function that serializes an Anchor object to JSON text.
- **Anchor_Parser**: The Shared_Package function that parses and validates JSON text into an Anchor object.
- **Pin**: A numbered marker rendered beside the element that a Feedback Anchor resolves to.
- **Pin_Renderer**: The Annotation_Package component that renders and positions Pins.
- **Composer**: The Annotation_Package form for entering Feedback text and a Category. The first line of the text becomes the Feedback title and the remaining lines the body (Requirement 16.11).
- **Pinpoint_UI_Root**: The Shadow DOM root that contains all interface elements injected by the Annotation_Package into a host page.
- **Unlocated_Feedback**: Feedback whose Anchor the Anchor_Resolver cannot match to exactly one element on the current Page.
- **URL_Normalizer**: The Shared_Package function that converts a raw page URL into a Canonical_URL.
- **Canonical_URL**: The output of the URL_Normalizer for a given raw URL.
- **Tracking_Parameter**: A query parameter whose name starts with `utm_`, or is exactly `fbclid` or `gclid`.
- **Review_Workspace**: The Dashboard page at `/projects/[projectId]/review` with a toolbar, an iframe showing the reviewed website and a thread sidebar.
- **Bridge**: The `postMessage` channel between the Review_Workspace and the Widget running inside the iframe.
- **In_Page_Panel**: The Widget's own thread panel rendered inside the reviewed website, used when the Review_Workspace cannot embed the site.
- **Demo_Site**: The fictional multi-page website in `apps/demo`, deployed at `pinpoint-demo.vercel.app`, used for end-to-end tests.
- **Acceptance_Suite**: The Playwright test suite that verifies the widget MVP flow against the Demo_Site.
- **Monorepo**: The pnpm workspace containing `apps/web`, `apps/demo`, `apps/widget`, `packages/annotation`, `packages/shared` and `prisma`.
- **Deployment_Pipeline**: The Vercel build and release process for the Pinpoint_App and the Demo_Site, including the Prisma migration step.
- **Not_Found_Response**: An HTTP 404 response whose body is identical in shape to the response for a non-existent resource ID.

## Requirements

### Requirement 1: Monorepo and tooling

**User Story:** As a developer, I want a pnpm monorepo with shared tooling, so that the app, demo site, widget and packages build and test consistently.

#### Acceptance Criteria

1. THE Monorepo SHALL contain the workspaces `apps/web`, `apps/demo`, `apps/widget`, `packages/annotation` and `packages/shared`, each registered in the pnpm workspace configuration, and a `prisma` directory at the repository root.
2. WHEN a developer runs `pnpm install` once at the repository root, THE Monorepo SHALL install the dependencies of every workspace without requiring an install command inside any individual workspace.
3. THE Monorepo SHALL configure TypeScript with the `strict` compiler option set to true for every workspace, and SHALL configure ESLint and Prettier so that every workspace is covered by the root lint and format check scripts.
4. WHEN a developer runs the root lint, typecheck or unit test script, THE Monorepo SHALL run the corresponding task in every workspace that has TypeScript sources and SHALL exit with code 0 when every workspace task passes.
5. IF any workspace task started by the root lint, typecheck or unit test script fails, THEN THE Monorepo SHALL exit with a non-zero code and SHALL print output that names the failing workspace.
6. IF a source file contains a TypeScript strict-mode error, an ESLint error or a Prettier formatting difference, THEN THE Monorepo SHALL make the root typecheck, lint or format check script, respectively, exit with a non-zero code.
7. THE Monorepo SHALL configure Vitest to run unit and property tests through the root unit test script, and SHALL configure Playwright to run the Acceptance_Suite through a separate root end-to-end test script.
8. THE Monorepo SHALL include a `.env.example` file that lists every environment variable read by the Pinpoint_App, including the public application URL, `DATABASE_URL`, `DIRECT_URL` and the authentication secret from Requirement 2, and that contains only placeholder values and no real credentials, connection strings or secrets.

### Requirement 2: Environment configuration and domains

**User Story:** As a developer, I want all hosts and secrets to come from configuration, so that the same code runs locally, on Vercel previews and in production.

#### Acceptance Criteria

1. THE Pinpoint_App SHALL read the public application URL, the pooled database connection string (`DATABASE_URL`), the direct database connection string (`DIRECT_URL`) and the authentication secret from environment variables, and SHALL treat all four as required.
2. THE Pinpoint_App SHALL send every application query issued while serving requests through the connection given by `DATABASE_URL`.
3. WHEN the Deployment_Pipeline or a developer runs Prisma migrations, THE Monorepo SHALL connect Prisma to the database using `DIRECT_URL`.
4. WHEN the Widget loads, THE Widget SHALL take the origin (scheme, host and port) of the absolute URL in its own script `src` attribute as the API base URL and SHALL send every API request to that origin.
5. IF the Widget cannot resolve its own script `src` attribute to an absolute `http` or `https` URL, THEN THE Widget SHALL make no API requests, SHALL render no Pinpoint_UI_Root, and SHALL write one error to the browser console stating that the API base URL could not be determined.
6. THE Monorepo SHALL contain no occurrence of `pinpoint.t-cheung.com` or `pinpoint-demo.vercel.app` in any source code file, where environment files, deployment configuration and test fixtures are not source code files.
7. IF one or more required environment variables are absent or set to an empty string when the Pinpoint_App starts, THEN THE Pinpoint_App SHALL stop before serving any request, exit with a non-zero exit code, and log the name of every missing variable without logging the value of any environment variable.
8. IF the public application URL environment variable is set but is not an absolute `http` or `https` URL when the Pinpoint_App starts, THEN THE Pinpoint_App SHALL stop before serving any request, exit with a non-zero exit code, and log the name of that variable without logging its value.

### Requirement 3: Database schema

**User Story:** As a developer, I want a relational schema with enforced integrity, so that projects, pages, feedback and memberships stay consistent.

#### Acceptance Criteria

1. THE Pinpoint_App SHALL define Prisma models for User, Project, Membership, Page, Feedback, Reply and Invite, plus the tables required by the Auth.js Prisma adapter.
2. THE Pinpoint_App SHALL give every model listed in criterion 1 a UUID primary key, a non-null creation timestamp set by the database on insert, and a non-null update timestamp refreshed on every update.
3. THE Pinpoint_App database SHALL enforce a foreign key for each of these references: Project owner to User, Membership to Project and to User, Page to Project, Feedback to Page and to its author User, Reply to Feedback and to its author User, and Invite to Project.
4. IF an insert or update would make a reference listed in criterion 3 point to a row that does not exist, THEN THE Pinpoint_App database SHALL reject the write and leave all existing rows unchanged.
5. IF an insert or update would create a second Membership with the same project ID and user ID, THEN THE Pinpoint_App database SHALL reject the write with a uniqueness violation and leave the existing Membership unchanged.
6. IF an insert or update would create a second Page with the same project ID and Canonical_URL, THEN THE Pinpoint_App database SHALL reject the write with a uniqueness violation and leave the existing Page unchanged.
7. THE Pinpoint_App SHALL store the Feedback Anchor in a non-null JSON column on Feedback, and every stored Anchor SHALL contain an integer `version` field.
8. THE Pinpoint_App SHALL store the Feedback resolved timestamp in a nullable column on Feedback, so that the invariant in Requirement 20 criterion 4 can be represented.
9. THE Pinpoint_App SHALL store Role, Status and Category as database enums whose values match the Glossary exactly: Role (Owner, Member, Reviewer), Status (Open, In progress, Resolved) and Category (Bug, Design, Suggestion, Accessibility, Content, Other).
10. THE Pinpoint_App SHALL store only the Invite token hash, never the plaintext Invite token, and the database SHALL enforce uniqueness on the Invite token hash.
11. THE Pinpoint_App SHALL manage schema changes through versioned Prisma migrations committed to the Monorepo, such that applying all committed migrations to an empty PostgreSQL database produces a schema with zero differences from the Prisma schema file.
12. WHEN a developer runs the seed script against a migrated empty database, THE Pinpoint_App SHALL create 3 development Users (assumed), one with each Role; 1 Project whose Base_URL is the Demo_Site URL; a Membership for each of the 3 Users in that Project; at least 1 Page; and at least 3 Feedback items (assumed) covering at least 2 different Statuses.
13. WHEN a developer runs the seed script a second time against the same database, THE Pinpoint_App SHALL complete without error and SHALL NOT create duplicate Users, Projects, Memberships or Pages.

### Requirement 4: Registration and sign-in

**User Story:** As a visitor, I want to register and sign in with email and password, so that I can access my projects.

#### Acceptance Criteria

1. WHEN a visitor submits the registration form with a name of 1 to 100 characters (assumed), an email address of at most 254 characters (assumed) containing exactly one `@` with non-empty local and domain parts, and a password of 8 to 128 characters (assumed), THE Auth_Service SHALL create a User with a hashed password, start a Session, and redirect the User to `/projects`.
2. THE Auth_Service SHALL hash passwords with argon2id or bcrypt before storage, and SHALL never store, log or return the plaintext password.
3. IF a visitor submits the registration form with an email address that, after normalization by criterion 8, already belongs to a User, THEN THE Auth_Service SHALL reject the registration with a generic error message, create no User, start no Session, and keep the entered name and email in the form with the password field cleared.
4. WHEN a User submits the sign-in form with a matching email and password, THE Auth_Service SHALL start a Session that expires 30 days (assumed) after sign-in and redirect the User to `/projects`, unless criterion 7 supplies a return route.
5. IF a visitor submits the sign-in form with an unknown email or a wrong password, THEN THE Auth_Service SHALL display the same generic error message for both cases, start no Session, and keep the entered email in the form with the password field cleared.
6. WHEN a signed-in User selects sign out, THE Auth_Service SHALL end the Session and redirect to `/login`.
7. IF an unauthenticated visitor requests a Dashboard route, THEN THE Pinpoint_App SHALL redirect the visitor to `/login` and, after successful sign-in, return the visitor to the requested route only when that route is a relative path on the Pinpoint_App origin, otherwise to `/projects`.
8. THE Auth_Service SHALL normalize email addresses to lowercase with surrounding whitespace removed before storage and comparison.
9. WHEN a signed-in User submits the account form at `/account` with a name of 1 to 100 characters (assumed) after surrounding whitespace is removed, THE Pinpoint_App SHALL update the User name and display the updated name on the account page.
10. IF a visitor submits the registration form with an empty name, a name longer than 100 characters (assumed), an email address that fails the format rule of criterion 1, or a password shorter than 8 or longer than 128 characters (assumed), THEN THE Auth_Service SHALL reject the registration, create no User, and display a validation message beside each invalid field.
11. IF a signed-in User submits the account form with a name that is empty after surrounding whitespace is removed or longer than 100 characters (assumed), THEN THE Pinpoint_App SHALL reject the change, keep the stored User name unchanged, and display a validation message beside the name field.
12. IF a request reaches a Dashboard route with a Session that has expired or has been ended by sign out, THEN THE Pinpoint_App SHALL treat the request as unauthenticated and apply criterion 7.

### Requirement 5: Project management

**User Story:** As a project owner, I want to create and manage projects for websites, so that my team can review them.

#### Acceptance Criteria

1. WHEN a signed-in User submits the new project form with a name of 1 to 100 characters after trimming leading and trailing whitespace and an absolute `http` or `https` Base_URL of at most 2,048 characters (assumed), THE Pinpoint_App SHALL create the Project and an Owner Membership for that User in one database transaction.
2. WHEN a Project is created, THE Pinpoint_App SHALL set the Project Allowed_Origins to exactly one entry, the origin of the Base_URL, with the scheme and host in lowercase and the default port (80 for `http`, 443 for `https`) omitted.
3. IF the new project form contains a name that is empty after trimming or longer than 100 characters, or a Base_URL that is not an absolute `http` or `https` URL or is longer than 2,048 characters (assumed), THEN THE Pinpoint_App SHALL reject the form without creating a Project or Membership, display a validation message beside each invalid field, and keep the entered values in the form.
4. WHEN an Owner submits the Project settings form in `/projects/[projectId]/settings` with a name and Base_URL that meet the limits in criterion 1 and 1 to 20 (assumed) Allowed_Origins entries that each consist of a scheme, a host and an optional port, THE Pinpoint_App SHALL save the name, Base_URL and Allowed_Origins in one database transaction, storing each origin with the scheme and host in lowercase, the default port omitted and duplicate entries removed.
5. IF the Project settings form contains an Allowed_Origins entry with a path, a query, a fragment, a wildcard or a scheme other than `http` or `https`, or contains zero or more than 20 (assumed) Allowed_Origins entries, THEN THE Pinpoint_App SHALL reject the whole submission without saving any change and display a validation message beside each invalid entry.
6. WHEN an Owner archives a Project, THE Pinpoint_App SHALL set the Project archived timestamp to the current server time and keep all Pages, Feedback, Replies, Memberships and Invites of that Project unchanged.
7. WHILE a Project is archived, THE API SHALL reject Feedback, Reply and Review_Token creation requests for that Project with HTTP 409 and create no Feedback, Reply or Review_Token.
8. WHILE a Project is archived, THE Dashboard SHALL leave the Project out of the default `/projects` list and list it only when the archived filter is selected.
9. WHEN an Owner opens the Project settings page, THE Dashboard SHALL display the Widget_Snippet for that Project, containing the public Project ID and the `widget.js` URL formed from the public application URL (`https://pinpoint.t-cheung.com/widget.js` in production).
10. IF the database transaction for creating a Project and its Owner Membership fails, THEN THE Pinpoint_App SHALL save neither the Project nor the Membership, display an error message indicating that the Project was not created, and keep the entered values in the form.

### Requirement 6: Roles and permissions

**User Story:** As a project owner, I want role-based permissions enforced on the server, so that each collaborator can only perform actions allowed for the collaborator's Role.

#### Acceptance Criteria

1. THE Permission_Guard SHALL allow a Member_Of_Project with Role Owner, Member or Reviewer to view Feedback, view Replies, create Feedback and create Replies in that Project.
2. THE Permission_Guard SHALL allow a Member_Of_Project with Role Owner or Member to change Feedback Status in that Project, and SHALL deny Status changes to a Reviewer.
3. THE Permission_Guard SHALL allow only a Member_Of_Project with Role Owner to create Invites, revoke Invites, list pending Invites, change Roles, remove Memberships, edit Project settings and archive the Project.
4. WHEN an API handler receives a request that references a Project ID, THE API SHALL call the Permission_Guard with the Project ID and the minimum Role for the operation before reading or writing any Project data, including Page, Feedback, Reply, Invite and Membership data.
5. IF the requesting User is not a Member_Of_Project, or the Project ID in the request path matches no Project, THEN THE API SHALL return a Not_Found_Response and SHALL read or write no Project data.
6. IF the requesting User is a Member_Of_Project whose Role is below the minimum Role for the operation, THEN THE API SHALL return HTTP 403 and leave all Project data unchanged.
7. WHEN an API request references a Page, Feedback, Reply or Invite ID, THE API SHALL verify that the referenced resource belongs to the Project ID in the request path before reading or writing the resource.
8. IF a referenced Page, Feedback, Reply or Invite ID belongs to a different Project than the Project ID in the request path, or matches no resource, THEN THE API SHALL return a Not_Found_Response and leave all data in both Projects unchanged.
9. WHEN the API creates a Feedback or Reply, THE API SHALL set the author to the User identified by the Session or Review_Token, ignoring any author field in the request body.
10. IF an API request has no valid Session and no valid Review_Token, THEN THE API SHALL return HTTP 401 and read or write no Project data.
11. THE Shared_Package SHALL export the permission matrix as a single definition that maps each operation in criteria 1 to 3 to its minimum Role, used by both the Permission_Guard and the Dashboard to decide which controls to show.
12. THE Permission_Guard SHALL order Roles from highest to lowest as Owner, Member, Reviewer, and SHALL treat a Role as meeting a minimum Role when the Role is equal to or higher than the minimum Role.
13. WHEN the API evaluates a request that fails more than one check, THE API SHALL apply the checks in the order authentication (HTTP 401), Membership and resource ownership (Not_Found_Response), then Role (HTTP 403), and SHALL return only the response of the first failed check.
14. WHILE the signed-in User's Role is below the minimum Role for an operation in the permission matrix, THE Dashboard SHALL not render the control for that operation.

### Requirement 7: URL normalization

**User Story:** As a developer, I want one URL normalization function shared by every integration and the API, so that the same page always maps to the same Page record.

#### Acceptance Criteria

1. WHEN the URL_Normalizer receives a valid absolute `http` or `https` URL, THE URL_Normalizer SHALL return a Canonical_URL that contains no `#` character and no characters that followed the `#` in the input.
2. WHEN the URL_Normalizer receives a valid absolute `http` or `https` URL, THE URL_Normalizer SHALL remove every query parameter whose name is a Tracking_Parameter, comparing names case-sensitively (assumed), and SHALL omit the `?` character from the Canonical_URL when no query parameters remain.
3. WHEN the URL_Normalizer receives a valid absolute `http` or `https` URL, THE URL_Normalizer SHALL keep the path with its letter case and any trailing slash as received, SHALL output an empty path as `/`, and SHALL keep the name and value of every query parameter that is not a Tracking_Parameter, including parameters with empty values.
4. WHEN the URL_Normalizer receives a valid absolute `http` or `https` URL, THE URL_Normalizer SHALL lowercase the scheme and host, SHALL remove port 80 for `http` and port 443 for `https`, and SHALL keep any other port.
5. WHEN the URL_Normalizer receives a valid absolute `http` or `https` URL, THE URL_Normalizer SHALL sort the remaining query parameters by name in ascending code-unit order and SHALL preserve the input relative order of parameters that share the same name.
6. FOR ALL valid absolute `http` or `https` URLs, applying the URL_Normalizer to the output of the URL_Normalizer SHALL produce a Canonical_URL identical to the first output (idempotence property).
7. FOR ALL valid absolute `http` or `https` URLs that differ only in fragment, Tracking_Parameters, query parameter order across different names, scheme or host letter case, or presence of the default port, THE URL_Normalizer SHALL produce identical Canonical_URLs.
8. IF the URL_Normalizer receives an empty string, a relative URL, a URL with a scheme other than `http` or `https`, a string that cannot be parsed as a URL, or a string longer than 2,048 characters (assumed), THEN THE URL_Normalizer SHALL return a typed error identifying the input as an invalid page URL and SHALL return no Canonical_URL.
9. IF the API receives a page URL whose Canonical_URL origin (scheme, host and port) is neither the origin of the Project Base_URL nor an entry in the Project Allowed_Origins, THEN THE API SHALL reject the request with HTTP 400 and an error indicating the page URL origin is not allowed for the Project, and SHALL create no Page, Feedback or Reply records.
10. IF the API receives a page URL for which the URL_Normalizer returns a typed error, THEN THE API SHALL reject the request with HTTP 400 and an error indicating the page URL is invalid, and SHALL create no Page, Feedback or Reply records.
11. WHEN the reviewed website changes its URL without a full page load and the Canonical_URL of the new URL differs from the Canonical_URL of the current Page, THE Widget SHALL treat the new Canonical_URL as the current Page, SHALL remove the Pins of the previous Page, and SHALL request the Feedback for the new Page within 1 second (assumed) of the URL change.
12. WHEN the reviewed website changes its URL without a full page load and the Canonical_URL of the new URL equals the Canonical_URL of the current Page, THE Widget SHALL keep the current Page and its Pins and SHALL send no new Feedback list request.

### Requirement 8: Review tokens

**User Story:** As a reviewer, I want the Widget to authenticate with a short-lived project-scoped token, so that the Widget works on another origin without relying on dashboard cookies.

#### Acceptance Criteria

1. WHEN a User with a valid Session who is a Member_Of_Project with any Role calls `POST /api/projects/:projectId/review-token` for a Project that is not archived, THE API SHALL return a signed Review_Token containing the User ID, the Project ID and an expiry time 60 minutes (assumed) after issue, together with that expiry time.
2. IF a User with a valid Session who is not a Member_Of_Project calls `POST /api/projects/:projectId/review-token`, THEN THE API SHALL return a Not_Found_Response and issue no Review_Token.
3. WHEN the API receives a request carrying a Review_Token in the `Authorization: Bearer` header, THE API SHALL accept the Review_Token only for routes under `/api/projects/:projectId` whose Project ID equals the Project ID contained in the Review_Token.
4. IF a Review_Token is expired (server time at or after the expiry time), malformed, has an invalid signature, or contains a Project ID different from the Project ID in the request path, THEN THE API SHALL return HTTP 401 and read or write no Project data.
5. WHEN the API receives a request authenticated by an unexpired Review_Token, THE Permission_Guard SHALL check the current Membership and Role of the Review_Token User at request time, returning a Not_Found_Response if the Membership has been removed and HTTP 403 if the current Role is below the minimum Role for the operation.
6. THE Widget SHALL store the Review_Token only in `sessionStorage` through the `Storage` Host_Interface, under a key that includes the Project ID, and SHALL write the Review_Token to no other browser storage and no cookie.
7. WHEN the Widget receives HTTP 401 from the API, THE Widget SHALL remove the stored Review_Token, disable Review_Mode and display a sign-in prompt in the launcher.
8. WHEN a reviewer selects sign in from the Widget, THE Widget SHALL open a Pinpoint_App sign-in popup that, after successful sign-in and Review_Token issue, sends the Review_Token to the opener window through `postMessage` with the target origin set to the reviewed website origin.
9. IF the reviewed website origin is neither the origin of the Project Base_URL nor an entry in the Project Allowed_Origins, THEN THE Pinpoint_App sign-in popup SHALL send no Review_Token and SHALL display an error message indicating that the website origin is not allowed for the Project.
10. IF the Widget receives a token message from an origin other than the Pinpoint_App origin, THEN THE Widget SHALL ignore the message and leave any stored Review_Token unchanged.
11. IF the browser blocks the sign-in popup from opening, THEN THE Widget SHALL display a message indicating that popups must be allowed for sign-in and keep the sign-in action available in the launcher.

### Requirement 9: Cross-origin access for the Widget

**User Story:** As a project owner, I want only my configured websites to call the API from the Widget, so that other sites cannot use my project.

#### Acceptance Criteria

1. THE API SHALL treat as a Widget route every API route under `/api/projects/:projectId` that accepts a Review_Token, and SHALL use the Project identified by `:projectId` as the referenced Project for the checks in this requirement.
2. WHEN the API compares an `Origin` header with the referenced Project Allowed_Origins, THE API SHALL count the origin as allowed only if its scheme, host and port all equal those of one Allowed_Origins entry, comparing scheme and host case-insensitively and treating an omitted port as 80 for `http` and 443 for `https`.
3. WHEN the API receives a non-preflight request on a Widget route whose `Origin` header is allowed for the referenced Project, THE API SHALL include in the response `Access-Control-Allow-Origin` set to the exact `Origin` header value and `Vary: Origin`.
4. IF the API receives a non-preflight request on a Widget route whose `Origin` header is present and not allowed for the referenced Project, or whose referenced Project does not exist, THEN THE API SHALL return HTTP 403 without the `Access-Control-Allow-Origin` header and SHALL create, change or delete no data.
5. THE API SHALL never send `Access-Control-Allow-Origin: *` or the `Access-Control-Allow-Credentials` header in any Widget route response.
6. WHEN the API receives a CORS preflight request on a Widget route whose `Origin` header is allowed for the referenced Project, THE API SHALL respond with HTTP 204 containing `Access-Control-Allow-Origin` set to the exact `Origin` header value, `Vary: Origin`, `Access-Control-Allow-Methods` listing only the HTTP methods that the route implements, `Access-Control-Allow-Headers` listing only `Authorization` and `Content-Type`, and `Access-Control-Max-Age` of 600 seconds (assumed).
7. IF the API receives a CORS preflight request on a Widget route whose `Origin` header is not allowed for the referenced Project, or whose referenced Project does not exist, THEN THE API SHALL respond with HTTP 204 without any `Access-Control-Allow-*` header.
8. THE API SHALL authenticate Widget route requests that carry an `Origin` header different from the Pinpoint_App origin only by the `Authorization: Bearer` Review_Token, and SHALL ignore any Session cookie sent with such requests.
9. WHEN the API receives a request on a Widget route without an `Origin` header, THE API SHALL omit all `Access-Control-Allow-*` headers and apply the Session or Review_Token authentication rules unchanged.

### Requirement 10: Widget script-tag integration

**User Story:** As a project owner, I want to add Pinpoint to my website with one script tag, so that reviewers need no installation.

#### Acceptance Criteria

1. WHEN a page loads the Widget_Snippet, THE Widget SHALL read the Project ID from the script tag attribute and render exactly one Pinpoint launcher button inside the Pinpoint_UI_Root within 1 second (assumed) after the document reaches the interactive state.
2. IF the Widget_Snippet Project ID attribute is missing, empty or contains only whitespace, THEN THE Widget SHALL log one console error naming the missing attribute, create no Pinpoint_UI_Root, render no launcher button and send no API request.
3. THE Widget SHALL treat the Project ID as public information and SHALL send the Review_Token in the `Authorization: Bearer` header as the only credential on every API request, with no cookies attached.
4. WHEN the Widget initializes, THE Widget SHALL supply the Annotation_Package with Widget implementations of the `AuthProvider`, `ApiClient`, `Storage` and `PanelHost` Host_Interfaces before the launcher button becomes interactive.
5. IF the Widget script runs a second time on the same page, whatever Project ID the second script tag carries, THEN THE Widget SHALL keep the first instance unchanged, skip initialization of the second instance, create no second Pinpoint_UI_Root or launcher button, and log one console warning.
6. THE Widget build SHALL produce one self-contained `widget.js` file, at most 150 KB gzipped (assumed), that loads no other script or stylesheet files at runtime, and that the Pinpoint_App serves at `/widget.js`.
7. WHILE no Review_Token is stored, THE Widget SHALL show a sign-in action in the launcher, keep Review_Mode disabled and send no Feedback or Reply API requests.
8. WHILE a Review_Token is stored, THE Widget SHALL show an action in the launcher that enables Review_Mode.
9. WHEN the Widget renders the Pinpoint_UI_Root, THE Widget SHALL keep all Widget styles inside the Pinpoint_UI_Root, so that host page styles do not change how the launcher looks and Widget styles do not change how host page elements look.
10. IF Widget initialization throws an error, THEN THE Widget SHALL log one console error describing the failure, remove any partially rendered Pinpoint_UI_Root, and leave the host page DOM and event handlers outside the Pinpoint_UI_Root unchanged.

### Requirement 11: Review mode and hover highlight

**User Story:** As a reviewer, I want elements to be highlighted as I hover, so that I can see exactly which element I am about to comment on.

#### Acceptance Criteria

1. WHEN a reviewer turns Review_Mode on, THE Annotation_Package SHALL register exactly one set of pointer, click, focus and keydown listeners on the document in the capture phase, including when Review_Mode is turned on again while already on.
2. WHILE Review_Mode is on, WHEN the pointer moves over a host page element, THE Highlighter SHALL draw an outline at least 2 CSS pixels wide (assumed) whose position and size match the bounding rectangle of the topmost host page element under the pointer, within one animation frame of the pointer event.
3. THE Highlighter SHALL draw the outline in a fixed-position overlay inside the Pinpoint_UI_Root with `pointer-events: none`, so that the bounding rectangles of host page elements and the document's scroll width and scroll height stay the same as they are while Review_Mode is off.
4. WHILE Review_Mode is on, IF the pointer target or the focused element is inside the Pinpoint_UI_Root, THEN THE Highlighter SHALL hide the outline and exclude that element from highlighting and selection.
5. WHILE Review_Mode is on, WHEN a reviewer moves focus to a host page element with the keyboard, THE Highlighter SHALL draw the outline around the focused element's bounding rectangle within one animation frame of the focus event.
6. WHILE Review_Mode is on, WHEN a reviewer presses Escape with no Composer open, THE Annotation_Package SHALL turn Review_Mode off and remove the outline within one animation frame.
7. WHILE Review_Mode is on, WHEN the host page scrolls or the viewport is resized while an element is outlined, THE Highlighter SHALL update the outline to that element's new bounding rectangle within one animation frame.
8. WHILE Review_Mode is on, WHEN the pointer leaves the document viewport, THE Highlighter SHALL hide the outline until the pointer moves over a host page element again or a host page element receives keyboard focus.

### Requirement 12: Click interception and normal browsing

**User Story:** As a reviewer, I want clicks in review mode to select elements instead of triggering them, and normal behavior when review mode is off.

#### Acceptance Criteria

1. WHILE Review_Mode is on, WHEN a reviewer clicks a host page element outside the Pinpoint_UI_Root with the primary mouse button, THE Click_Interceptor SHALL call `preventDefault` and `stopPropagation` on the event in a document-level capture-phase listener before any host page listener runs, and SHALL pass the clicked element and the click's viewport coordinates to the Anchor_Generator.
2. WHILE Review_Mode is on, WHEN a reviewer presses Enter while a host page element outside the Pinpoint_UI_Root has keyboard focus and is highlighted by the Highlighter, THE Click_Interceptor SHALL call `preventDefault` and `stopPropagation` on the key event and pass that element and the center point of its bounding rectangle to the Anchor_Generator, so that no link navigation, button activation or form submission occurs.
3. WHILE Review_Mode is on, THE Click_Interceptor SHALL stop the `pointerdown`, `mousedown`, `pointerup`, `mouseup` and `click` events targeting host page elements outside the Pinpoint_UI_Root from reaching any host page listener, and SHALL prevent their default actions, so that no navigation, form submission or button activation occurs.
4. WHEN Review_Mode turns off through the launcher, the Escape key, a Bridge message from the Review_Workspace or the Annotation_Package handle's disable method, THE Annotation_Package SHALL remove every listener it registered for Review_Mode and the Highlighter overlay before the next click on the host page is processed.
5. WHILE Review_Mode is off, THE Annotation_Package SHALL let host page links navigate, buttons run their host page click handlers and forms submit exactly as they would with the Widget not loaded.
6. WHILE Review_Mode is on, WHEN a reviewer clicks or presses a key on an element inside the Pinpoint_UI_Root, THE Click_Interceptor SHALL neither call `preventDefault` or `stopPropagation` on the event nor pass the element to the Anchor_Generator, so that the Composer, Pins and the launcher keep working.
7. IF Review_Mode is turned on while it is already on, THEN THE Annotation_Package SHALL register no additional listeners, so that one click produces exactly one call to the Anchor_Generator.

### Requirement 13: Anchor generation

**User Story:** As a reviewer, I want the selected element to be recorded with several identifying clues, so that the feedback can find the element again later.

#### Acceptance Criteria

1. WHEN the Click_Interceptor passes a selected element, THE Anchor_Generator SHALL produce an Anchor with `version` 1, `tagName`, `selector`, `stableAttributes`, `ariaLabel`, `textExcerpt`, `relativeX`, `relativeY`, `viewportWidth` and `viewportHeight`, where `tagName` is the element's tag name in lowercase and `viewportWidth` and `viewportHeight` are the window's inner width and height in whole CSS pixels at the time of the click.
2. WHEN the Anchor_Generator builds `stableAttributes`, THE Anchor_Generator SHALL include each of the `data-review-id` and `data-testid` attributes that is present on the selected element with a non-empty value of at most 200 characters (assumed), and SHALL include the element `id` only when exactly one element in the document has that ID, the ID is at most 200 characters (assumed), and the ID does not match the generated-ID pattern (it contains 4 or more consecutive digits (assumed) or it starts with a colon (assumed)); the Anchor_Generator SHALL leave out of `stableAttributes` any attribute that fails these checks.
3. WHEN the Anchor_Generator builds `selector`, THE Anchor_Generator SHALL produce a CSS selector of at most 1,024 characters (assumed) that matches exactly one element in the document at generation time, and that element SHALL be the selected element.
4. WHEN the Anchor_Generator builds `textExcerpt`, THE Anchor_Generator SHALL take the element's rendered visible text, replace each run of whitespace characters with a single space, trim leading and trailing spaces, and keep the first 120 characters (assumed), and SHALL set `textExcerpt` to null if the result is empty.
5. IF the selected element is an `input`, `textarea` or `select` element, or a `contenteditable` element, THEN THE Anchor_Generator SHALL set `textExcerpt` to null and SHALL leave the element's current value out of every Anchor field.
6. WHEN the Anchor_Generator records the click position, THE Anchor_Generator SHALL set `relativeX` to (click X minus rectangle left) divided by rectangle width and `relativeY` to (click Y minus rectangle top) divided by rectangle height, using the element's bounding rectangle, clamped to the range 0 to 1 inclusive and rounded to 4 decimal places (assumed), and SHALL set the matching value to 0.5 (assumed) when the rectangle width or height is 0.
7. WHEN the Anchor_Generator builds `ariaLabel`, THE Anchor_Generator SHALL set it to the selected element's `aria-label` attribute value after whitespace collapsing and trimming, kept to the first 120 characters (assumed), and SHALL set `ariaLabel` to null if the attribute is absent or the result is empty.
8. WHEN the Anchor_Generator produces an Anchor, THE Anchor_Generator SHALL ensure that the Anchor_Printer output for that Anchor is at most 4 KB (assumed) and that the Anchor_Parser accepts it.
9. IF the Anchor_Generator cannot produce a `selector` that meets criterion 3, THEN THE Anchor_Generator SHALL produce no Anchor, and THE Annotation_Package SHALL show an error message inside the Pinpoint_UI_Root indicating that the element cannot be selected, keep the Composer closed and keep Review_Mode on.

### Requirement 14: Anchor format, parsing and printing

**User Story:** As a developer, I want one validated anchor format shared by every integration and the API, so that stored anchors stay readable as the format evolves.

#### Acceptance Criteria

1. THE Shared_Package SHALL define the Anchor version 1 schema in Zod with exactly the fields listed in Requirement 13, criterion 1, typed as follows: `version` the number 1; `tagName` a string; `selector` a string; `stableAttributes` an object whose only permitted keys are `data-review-id`, `data-testid` and `id`, each with a string value; `ariaLabel` a string or null; `textExcerpt` a string or null; `relativeX` and `relativeY` numbers; `viewportWidth` and `viewportHeight` integers.
2. THE Anchor version 1 schema SHALL enforce these bounds: `tagName` 1 to 64 characters (assumed); `selector` 1 to 1,024 characters (assumed); each `stableAttributes` value 1 to 256 characters (assumed); `ariaLabel` 0 to 256 characters (assumed); `textExcerpt` 0 to 120 characters; `relativeX` and `relativeY` 0 to 1 inclusive; `viewportWidth` and `viewportHeight` 1 to 100,000 (assumed).
3. WHEN the Anchor_Parser receives JSON text that conforms to the Anchor version 1 schema and is at most 4,096 bytes (assumed) in UTF-8, THE Anchor_Parser SHALL return an Anchor object whose field values equal the values in the JSON text.
4. IF the Anchor_Parser receives JSON text that is not valid JSON, is missing a required field, has a field of the wrong type or outside the bounds in criterion 2, contains a field not defined in the schema, contains a `version` other than 1, or exceeds 4,096 bytes (assumed) in UTF-8, THEN THE Anchor_Parser SHALL return a typed validation error that names the failing field or the failure reason, and SHALL return no Anchor object.
5. THE Anchor_Printer SHALL serialize an Anchor object to JSON text that the Anchor_Parser accepts, with keys in a fixed order and no insignificant whitespace, so that two equal Anchor objects always produce identical JSON text.
6. FOR ALL valid Anchor objects, printing then parsing then printing SHALL produce identical JSON text, and parsing the printed text SHALL produce an object equal to the original (round-trip property).
7. WHEN the API receives a request containing an Anchor, THE API SHALL validate the Anchor with the Anchor_Parser before storage and store only the Anchor object that the Anchor_Parser returns.
8. IF the Anchor_Parser returns a validation error for an Anchor in an API request, THEN THE API SHALL reject the request with HTTP 400 and an error response indicating that the Anchor is invalid, and SHALL create or change no Feedback or Page record.
9. IF a stored Feedback Anchor fails validation by the Anchor_Parser when the Annotation_Package loads it, THEN THE Annotation_Package SHALL treat that Feedback as Unlocated_Feedback and SHALL keep showing the Feedback's other data.

### Requirement 15: Anchor resolution

**User Story:** As a reviewer, I want pins to reattach to the right element after reload, and never to a guessed element.

#### Acceptance Criteria

1. WHEN the Anchor_Resolver resolves an Anchor, THE Anchor_Resolver SHALL check each attribute recorded in `stableAttributes` in the order `data-review-id`, `data-testid`, `id`, and return the element as soon as exactly one element in the document has that attribute with the recorded value.
2. IF the Anchor records no `stableAttributes`, or no recorded stable attribute matches exactly one element, THEN THE Anchor_Resolver SHALL query the stored `selector` and return the element only when exactly one element matches, that element's tag name equals the stored `tagName` (case-insensitive), and the text excerpt computed for that element by the rules in Requirement 13, criteria 4 and 5, equals the stored `textExcerpt`, where a null stored `textExcerpt` matches only an element whose computed text excerpt is also null.
3. IF the stored `selector` is not a valid selector for the document, THEN THE Anchor_Resolver SHALL treat the selector step as returning no element and continue to the next step without throwing an error.
4. IF the selector step does not return an element, THEN THE Anchor_Resolver SHALL search elements whose tag name equals the stored `tagName` and return the element only when exactly one of them has an accessible label equal to the non-null stored `ariaLabel` or a text excerpt, computed by the rules in Requirement 13, criteria 4 and 5, equal to the non-null stored `textExcerpt`, and SHALL skip this step when both stored values are null.
5. IF no step returns exactly one element, THEN THE Anchor_Resolver SHALL return an unlocated result and SHALL NOT return the nearest, first or most similar candidate element.
6. THE Anchor_Resolver SHALL exclude elements inside the Pinpoint_UI_Root from every resolution step.
7. FOR ALL documents and Anchors generated from an element in an unchanged document, THE Anchor_Resolver SHALL return the original element.
8. FOR ALL documents containing two or more elements equally matching an Anchor at every step, THE Anchor_Resolver SHALL return an unlocated result.
9. WHEN the host page DOM changes outside the Pinpoint_UI_Root, THE Anchor_Resolver SHALL retry resolution of each Unlocated_Feedback for the current Page, at most once per 250 milliseconds (assumed), and SHALL stop retrying a Feedback once it resolves to exactly one element.
10. WHEN a retry resolves an Unlocated_Feedback to exactly one element, THE Pin_Renderer SHALL render that Feedback's Pin on the element within 100 milliseconds (assumed) and the Feedback SHALL no longer be Unlocated_Feedback.

### Requirement 16: Feedback composer

**User Story:** As a reviewer, I want a small form next to the selected element, so that I can describe the issue without leaving the page.

#### Acceptance Criteria

1. WHEN the Anchor_Generator produces an Anchor, THE Composer SHALL open inside the Pinpoint_UI_Root, positioned adjacent to the selected element's bounding rectangle and entirely within the viewport, with one multi-line Feedback field, a hint stating that the first line becomes the title, a Category selector listing all six Categories, a submit button and a cancel button.
2. THE Composer SHALL accept Feedback text of 1 to 5000 characters (assumed), counted in Unicode code points after leading and trailing whitespace is removed, and SHALL default the Category to Other.
3. WHEN the Composer opens, THE Composer SHALL move keyboard focus to the Feedback field.
4. WHEN a reviewer submits a Composer form whose Feedback text meets the limit in criterion 2, THE Composer SHALL send the host page's current URL before URL_Normalizer processing, the title and body produced from the text by criterion 11, the selected Category and the Anchor through the `ApiClient` Host_Interface, and SHALL keep the submit button disabled until the API responds or the request fails.
5. WHEN the API confirms creation of the Feedback, THE Composer SHALL close and THE Pin_Renderer SHALL render a Pin for the new Feedback on the selected element.
6. IF the API rejects the submission, the request fails with a network error, or no response arrives within 15 seconds (assumed), THEN THE Composer SHALL stay open, keep the entered Feedback text and Category, re-enable the submit button and display an error message indicating the reason for the failure.
7. WHEN a reviewer selects cancel or presses Escape in the Composer, THE Composer SHALL close without sending a request, discard the entered values, return keyboard focus to the selected element and leave Review_Mode on.
8. THE Pinpoint_UI_Root SHALL use an open or closed Shadow DOM with styles scoped inside the shadow root, so that host page CSS does not change Composer, Pin or panel layout, and each top-level element in the shadow root (Composer, Pins, In_Page_Panel, notices and the reattach indicator) SHALL set its own font family from the design tokens, because host page rules that match the host element override styles set on `:host`.
9. IF a reviewer submits the Composer with Feedback text that is empty after trimming or exceeds the limit in criterion 2, THEN THE Composer SHALL send no request, display an error message beside the Feedback field indicating the violated limit, keep the entered values and move keyboard focus to the Feedback field.
10. WHILE a Composer is open, WHEN the Anchor_Generator produces a new Anchor, THE Annotation_Package SHALL keep at most one Composer open by moving the open Composer next to the newly selected element, keeping the entered Feedback text and Category, and using the new Anchor for submission (assumed).
11. WHEN the Composer submits Feedback text, THE Composer SHALL normalize `\r\n` and `\r` line endings to `\n`, remove leading and trailing whitespace, and use the first line, trimmed, as the title and the remaining lines, trimmed, as the body, which is empty when the text has one line. IF the first line is longer than 120 characters (assumed), THEN THE Composer SHALL cut the title to at most 120 characters ending in `…`, at the last space when one falls in the second half of the kept text, and SHALL start the body with the full first line, so that no text is lost.

### Requirement 17: Feedback API

**User Story:** As a developer, I want project-scoped feedback endpoints, so that the Widget, the Review_Workspace and the Dashboard read and write feedback consistently.

#### Acceptance Criteria

1. WHEN a Member_Of_Project calls `POST /api/projects/:projectId/feedback` with a valid absolute `http` or `https` page URL, a title of 1 to 120 characters (assumed), a body of 0 to 5000 characters (assumed), one Category and an Anchor that the Anchor_Parser accepts, THE API SHALL find or create the Page for the Canonical_URL produced by the URL_Normalizer and create the Feedback with Status Open, the requesting User as author and an empty resolved timestamp, all in one database transaction.
2. WHEN the API creates Feedback, THE API SHALL respond with HTTP 201 and the created Feedback including the Feedback ID, Page ID, author ID, title, body, Category, Status, Anchor and creation timestamp.
3. WHEN a Member_Of_Project calls `GET /api/projects/:projectId/feedback` with a `pageUrl` query parameter, THE API SHALL return HTTP 200 with only the Feedback of the Project's Page whose Canonical_URL equals the URL_Normalizer output for that parameter.
4. WHEN a Member_Of_Project calls `GET /api/projects/:projectId/feedback` without a `pageUrl` query parameter, THE API SHALL return HTTP 200 with Feedback across all Pages of the Project, ordered by creation time descending and then by Feedback ID descending, in pages of at most 50 items (assumed), with a cursor for the next page that is absent when no further Feedback exists.
5. WHEN a Member_Of_Project calls `GET /api/projects/:projectId/feedback/:feedbackId` for a Feedback ID that exists in that Project, THE API SHALL return HTTP 200 with the Feedback, the author name and the Reply count, and SHALL return a Not_Found_Response for a Feedback ID that does not exist in that Project.
6. IF a Feedback request body fails Zod validation, THEN THE API SHALL return HTTP 400 with a list of the invalid field names and create no Page and no Feedback.
7. IF the `pageUrl` query parameter matches no Page in the Project, THEN THE API SHALL return HTTP 200 with an empty list and create no Page.
8. IF the `pageUrl` query parameter is not a valid absolute `http` or `https` URL, or the cursor query parameter was not issued by the API for that Project, THEN THE API SHALL return HTTP 400 identifying the invalid query parameter.

### Requirement 18: Pin rendering and positioning

**User Story:** As a reviewer, I want numbered pins on the elements that have feedback, so that I can see where comments are at a glance.

#### Acceptance Criteria

1. WHEN the Widget loads Feedback for the current Page, THE Pin_Renderer SHALL render exactly one numbered Pin inside the Pinpoint_UI_Root for each Feedback whose Anchor the Anchor_Resolver matches to exactly one element, with the Pin center within 2 pixels (assumed) of the point at the Anchor `relativeX` and `relativeY` fractions of the resolved element's bounding rectangle, and SHALL render no Pin for Unlocated_Feedback.
2. THE Pin_Renderer SHALL number Pins by ascending Feedback creation timestamp among all Feedback on the Page, starting at 1, counting Resolved Feedback and Unlocated_Feedback, so that a Feedback keeps the same number whether or not its Anchor resolves.
3. WHEN the page scrolls, the viewport resizes, or the resolved element's size or position changes, THE Pin_Renderer SHALL move each affected Pin back to within 2 pixels (assumed) of its Anchor position within 100 milliseconds (assumed) of the change.
4. IF a resolved element is removed from the DOM, THEN THE Pin_Renderer SHALL remove the element's Pin within 100 milliseconds (assumed) and mark the Feedback as Unlocated_Feedback, keeping the Feedback data and Pin number unchanged.
5. WHEN a reviewer activates a Pin by pointer click, or by pressing Enter or Space while the Pin has keyboard focus, THE Annotation_Package SHALL open the thread of the Feedback that matches the Pin through the `PanelHost` Host_Interface.
6. THE Pin_Renderer SHALL render each Pin as a button element that is reachable with the Tab key and has an `aria-label` containing the Pin number, the Feedback title and the Feedback Status.
7. WHILE a Feedback Status is Resolved, THE Pin_Renderer SHALL render the Pin with a fill color different from the Open and In progress Pins and with a non-color resolved indicator, so that the resolved state can be identified without relying on color.
8. WHEN the Anchor_Resolver resolves a Feedback that was Unlocated_Feedback, THE Pin_Renderer SHALL render the Feedback's Pin at its Anchor position within 100 milliseconds (assumed) of the resolution, using the Feedback's existing Pin number.
9. WHEN a Feedback Status changes, THE Pin_Renderer SHALL update the Pin's visual style and `aria-label` within 100 milliseconds (assumed) without changing the Pin number or position.
10. THE Pin_Renderer SHALL render Pins in a fixed-position overlay inside the Pinpoint_UI_Root that leaves host page layout unchanged and passes pointer events in areas outside the Pin buttons through to the host page.

### Requirement 19: Threads and replies

**User Story:** As a collaborator, I want to discuss each piece of feedback in a thread, so that the team can agree on a fix.

#### Acceptance Criteria

1. WHEN a Member_Of_Project opens a Feedback thread in the Dashboard, the Review_Workspace or the In_Page_Panel, THE Pinpoint_App SHALL display the Feedback title, body, Category, Status, author name and creation time, followed by every Reply for that Feedback, each with its author name, body and creation time, ordered by creation time ascending.
2. WHEN a Member_Of_Project with any Role calls `POST /api/projects/:projectId/feedback/:feedbackId/replies` with a body that contains 1 to 5000 characters (assumed) after surrounding whitespace is removed, THE API SHALL store the Reply with the trimmed body, the requesting User as author and the server time as creation timestamp, and respond with HTTP 201 and the created Reply.
3. IF a Reply request body fails Zod validation, including a body that is empty after surrounding whitespace is removed or longer than 5000 characters (assumed), THEN THE API SHALL return HTTP 400 with a list of the invalid field names and create no Reply.
4. WHEN a Member_Of_Project calls `GET /api/projects/:projectId/feedback/:feedbackId/replies`, THE API SHALL return every Reply for that Feedback with author name, body and creation timestamp, ordered by creation time ascending, with Replies that share a creation timestamp ordered by Reply ID ascending.
5. WHEN the API responds with HTTP 201 to a Reply creation, THE Pinpoint_App SHALL refetch the thread, display the new Reply as the last Reply in the thread, and clear the reply input.
6. IF a Reply creation request fails with any response other than HTTP 201 or with a network error, THEN THE Pinpoint_App SHALL keep the entered text in the reply input, display an error message indicating the Reply was not saved, and add no Reply to the displayed thread.
7. WHILE a Feedback thread is open and the browser tab is visible, THE Pinpoint_App SHALL poll for new Replies and Status changes every 30 seconds (assumed) and display any new Replies and the current Status within 30 seconds (assumed) of the poll response.
8. THE Pinpoint_App SHALL render Reply bodies as plain text, so that HTML or script in a Reply body is displayed as literal characters and never executed.

### Requirement 20: Status changes

**User Story:** As an owner or member, I want to move feedback through Open, In progress and Resolved, so that the team can track progress.

#### Acceptance Criteria

1. WHEN an Owner or Member calls `PATCH /api/projects/:projectId/feedback/:feedbackId` with a Status value of Open, In progress or Resolved, THE API SHALL save that Status on the Feedback and return the updated Feedback, including its Status and resolved timestamp, in the response.
2. WHEN a Feedback Status changes from Open or In progress to Resolved, THE API SHALL set the Feedback resolved timestamp to the server time of the request, in the same write that changes the Status.
3. WHEN a Feedback Status changes from Resolved to Open or In progress, THE API SHALL set the Feedback resolved timestamp to null, in the same write that changes the Status.
4. FOR ALL sequences of Status changes, THE Feedback resolved timestamp SHALL be non-null exactly when the Feedback Status is Resolved (invariant).
5. IF a Reviewer calls `PATCH /api/projects/:projectId/feedback/:feedbackId` with a Status field in the request body, THEN THE API SHALL return HTTP 403 and leave the Feedback Status, resolved timestamp and all other Feedback fields unchanged.
6. WHILE the signed-in User is a Reviewer, THE Pinpoint_App SHALL display the Feedback Status as read-only text instead of a Status control in the Dashboard and the Review_Workspace sidebar.
7. IF the Status value in a `PATCH /api/projects/:projectId/feedback/:feedbackId` request is not exactly one of Open, In progress or Resolved, THEN THE API SHALL return HTTP 400 naming the Status field as invalid and leave the Feedback unchanged.
8. WHEN an Owner or Member sets a Feedback Status to the value it already has, THE API SHALL return the Feedback with its Status and resolved timestamp unchanged.
9. IF a Status change request from the Dashboard or the Review_Workspace returns an error response, THEN THE Pinpoint_App SHALL show the Status that was saved before the request and display an error message indicating that the Status change failed.

### Requirement 21: Feedback filters

**User Story:** As a collaborator, I want to filter feedback, so that I can focus on what matters to me.

#### Acceptance Criteria

1. WHEN a Member_Of_Project calls `GET /api/projects/:projectId/feedback` with any combination of the `status`, `category`, `authorId` and `pageId` query parameters, each supplied at most once, THE API SHALL return every Feedback of that Project whose Status, Category, author ID and Page ID equal all supplied values, and no other Feedback, ordered by creation time descending in pages of at most 50 items (assumed) with a cursor.
2. FOR ALL filter combinations, every Feedback returned by the filtered list SHALL also appear in the unfiltered list for the same Project and the same requesting User (metamorphic property).
3. WHEN a User changes or clears a filter in the Dashboard feedback page or the Review_Workspace sidebar, THE Pinpoint_App SHALL replace the displayed Feedback list with the API result for the selected filter values, write each selected value to the page URL query string under the same parameter name used by the API, and remove the parameter of each cleared filter from the query string.
4. IF a `status` or `category` parameter contains a value outside the allowed Status or Category values, an `authorId` or `pageId` parameter is not a valid UUID, or a filter parameter appears more than once in one request (assumed), THEN THE API SHALL return HTTP 400 with a list of the invalid parameter names and return no Feedback.
5. IF a `pageId` parameter is a valid UUID that identifies a Page of a different Project than the Project ID in the request path, THEN THE API SHALL return a Not_Found_Response.
6. IF valid filter values match no Feedback in the Project, THEN THE API SHALL return HTTP 200 with an empty list, and THE Pinpoint_App SHALL display an empty state indicating that no Feedback matches the active filters, with a control that clears all filters.
7. WHEN a User opens the Dashboard feedback page or the Review_Workspace sidebar with a URL whose query string contains filter parameters, THE Pinpoint_App SHALL show the filter controls set to those values and display the Feedback list filtered by those values.

### Requirement 22: Invites

**User Story:** As a project owner, I want to invite collaborators with a copy-paste link, so that I can add people without an email service.

#### Acceptance Criteria

1. WHEN an Owner calls `POST /api/projects/:projectId/invites` with a well-formed email address of at most 254 characters (assumed) and a Role of Member or Reviewer, THE API SHALL store the email normalized as defined by the Auth_Service, create an Invite with a cryptographically random token of at least 32 bytes, store only the SHA-256 hash of the token, set the expiry time to 7 days (assumed) after creation, and return the Invite_Link only in the creation response.
2. WHEN the API returns a newly created Invite_Link, THE Dashboard SHALL display the full Invite_Link text with a copy button that copies the Invite_Link to the clipboard and shows a copied confirmation.
3. WHEN a signed-in User whose normalized email equals the Invite email accepts a valid Invite (one whose token hash matches the Invite_Link token, whose accepted timestamp is empty, and whose expiry time is later than the current time), THE API SHALL create a Membership with the Invite Role and set the Invite accepted timestamp in one database transaction, and THE Pinpoint_App SHALL redirect the User to the Project in the Dashboard.
4. IF an unauthenticated visitor opens an Invite_Link, THEN THE Pinpoint_App SHALL ask the visitor to sign in or register, create no Membership, and return the visitor to the same Invite_Link after sign-in or registration.
5. IF a signed-in User accepts a valid Invite and the User's normalized email differs from the Invite email, THEN THE API SHALL return HTTP 403, create no Membership, and leave the Invite accepted timestamp empty.
6. IF the Invite_Link token hash matches no Invite, or the matched Invite has passed its expiry time, or the matched Invite already has an accepted timestamp, THEN THE API SHALL return the same HTTP status and the same generic invalid-invite error body in every case, create no Membership, and perform this check before the email comparison in criterion 5.
7. IF the signed-in User accepting a valid Invite already holds a Membership in the Project, THEN THE API SHALL set the Invite accepted timestamp, keep the existing Role unchanged, and create no second Membership.
8. WHEN an Owner revokes a pending Invite from the Dashboard, THE API SHALL delete the Invite, so that a later attempt to open or accept its Invite_Link returns the invalid-invite error in criterion 6.
9. WHILE the signed-in User is an Owner of the Project, THE Dashboard SHALL list every Invite of the Project that has an empty accepted timestamp and an expiry time later than the current time, showing its email, Role and expiry time, without showing the token or the Invite_Link.
10. IF an Owner calls `POST /api/projects/:projectId/invites` with a missing or malformed email address, an email longer than 254 characters (assumed), or a Role other than Member or Reviewer (including Owner), THEN THE API SHALL return HTTP 400 and create no Invite.
11. WHEN a signed-in User opens an Invite_Link for a valid Invite, THE Pinpoint_App SHALL display the Project name, the Invite Role and an accept control, and SHALL create no Membership until the User selects the accept control.

### Requirement 23: Membership management

**User Story:** As a project owner, I want to see and change who has access, so that I control the project's team.

#### Acceptance Criteria

1. WHEN an Owner opens the Project settings page, THE Dashboard SHALL list every Membership of that Project, each showing the User name, the User email and the Role, with one row per Membership.
2. WHEN an Owner submits a Role change of Owner, Member or Reviewer for a Membership in the Project, THE API SHALL update that Membership Role, return the updated Membership, and make the Permission_Guard use the new Role for every later request by that User for the Project.
3. WHEN an Owner removes a Membership from the Project, THE API SHALL delete that Membership, return a Not_Found_Response to every later request by that User for the Project (Session-authenticated or Review_Token-authenticated), and keep the Feedback and Replies that User authored.
4. IF a Role change or removal request would leave the Project with zero Owners, THEN THE API SHALL reject the request with HTTP 409 and leave all Memberships of the Project unchanged, including when 2 or more such requests for the same Project are processed at the same time.
5. THE Membership model SHALL allow at most one Membership per pair of User and Project.
6. IF a Role change request contains a Role value other than Owner, Member or Reviewer, THEN THE API SHALL return HTTP 400 identifying the Role field and leave the Membership unchanged.
7. IF a Role change or removal request references a Membership ID that does not exist or belongs to a different Project than the Project ID in the request path, THEN THE API SHALL return a Not_Found_Response and leave all Memberships unchanged.
8. IF a Member or Reviewer of the Project sends a Role change or removal request, THEN THE API SHALL return HTTP 403 and leave all Memberships unchanged.

### Requirement 24: Dashboard

**User Story:** As a user, I want a dashboard of my projects with feedback counts, so that I can see where attention is needed.

#### Acceptance Criteria

1. WHEN a signed-in User opens `/projects`, THE Dashboard SHALL list every Project with no archived timestamp where the User holds a Membership, showing for each Project its name, its Base_URL, the User's Role and the number of Feedback items with Status Open, sorted by Project name in ascending, case-insensitive order (assumed).
2. WHEN a User enters text of 1 to 100 characters (assumed) in the project search field on `/projects`, THE Dashboard SHALL ignore leading and trailing whitespace and show only those Projects in the current list whose name or Base_URL contains the remaining text as a case-insensitive substring, and SHALL show the full list when the search field is empty or contains only whitespace.
3. WHEN a Member_Of_Project opens `/projects/[projectId]`, THE Dashboard SHALL show the total Feedback count for the Project and separate counts for the Statuses Open, In progress and Resolved, where the total includes Unlocated_Feedback and equals the sum of the three Status counts.
4. WHEN a Member_Of_Project opens `/projects/[projectId]/feedback`, THE Dashboard SHALL list the Project's Feedback that matches the active filters, grouped under the Canonical_URL of each Page, with groups sorted by Canonical_URL in ascending order and Feedback within a group by creation timestamp, newest first (assumed), each item showing its title, Category, Status, author name, creation timestamp and a link to its thread.
5. WHEN a Member_Of_Project selects the Review_Workspace link on a Feedback thread in the Dashboard, THE Pinpoint_App SHALL open `/projects/[projectId]/review` with the iframe loading that Feedback's Page Canonical_URL and that Feedback thread selected in the sidebar.
6. THE Pinpoint_App SHALL provide the routes `/login`, `/register`, `/projects`, `/projects/new`, `/projects/[projectId]`, `/projects/[projectId]/feedback`, `/projects/[projectId]/settings`, `/projects/[projectId]/review` and `/account`.
7. IF a signed-in User who is not a Member_Of_Project opens `/projects/[projectId]` or any route below it, THEN THE Pinpoint_App SHALL return a Not_Found_Response page identical to the one for a non-existent Project ID, and SHALL show no data from that Project.
8. WHEN a User loads or reloads a Dashboard page, THE Dashboard SHALL compute every Project list, Feedback list and Feedback count from the stored data at the time of that request, so that a Status change made since the previous load appears on the next load.
9. WHEN a Member_Of_Project opens `/projects/[projectId]/feedback`, `/projects/[projectId]/settings` or `/projects/[projectId]/review`, THE Dashboard SHALL show a "Back to project" button with a left arrow that links to `/projects/[projectId]`, and WHEN they open a Feedback thread page, a "Back to Feedback" button with a left arrow that links to `/projects/[projectId]/feedback`. Each button SHALL be a link to that URL, so that it works when the page was opened directly from a shared URL.

### Requirement 25: Review workspace

**User Story:** As a reviewer, I want to review a website inside Pinpoint with the thread list beside it, so that I can see pins and discussions together.

#### Acceptance Criteria

1. WHEN a Member_Of_Project opens `/projects/[projectId]/review`, THE Review_Workspace SHALL show a toolbar, an iframe whose initial source is the Project Base_URL, and a thread sidebar, where the toolbar contains the Project name, the Canonical_URL of the iframe's current Page, a Review_Mode toggle in the off state, and an open count equal to the number of Feedback items on the current Page whose Status is Open.
2. WHEN the Widget inside the iframe completes the Bridge handshake, THE Review_Workspace SHALL show in the sidebar, within 2 seconds (assumed), one entry for each Feedback item on the iframe's current Page, each showing the Pin number, title, Category and Status.
3. WHEN a reviewer activates a Pin in the iframe, THE Review_Workspace SHALL select the thread with the matching Feedback ID in the sidebar within 500 milliseconds (assumed), mark it as selected, and scroll the sidebar until the thread is visible.
4. WHEN a reviewer selects a thread in the sidebar whose Anchor resolves to exactly one element, THE Widget SHALL, within 500 milliseconds (assumed), scroll that element into the iframe viewport, draw the Highlighter outline around it, mark its Pin as active, and remove the active mark from every other Pin.
5. WHEN a reviewer toggles Review_Mode in the toolbar, THE Review_Workspace SHALL send the new Review_Mode state (on or off) to the Widget through the Bridge, THE Widget SHALL enter or leave Review_Mode within 500 milliseconds (assumed), and the toolbar toggle SHALL show the new state.
6. WHERE viewport presets are enabled, THE Review_Workspace SHALL offer desktop, tablet and mobile presets that set the iframe width to 1280, 768 and 375 CSS pixels (assumed) respectively, applied to the iframe without reloading it.
7. IF a signed-in User who is not a Member_Of_Project opens `/projects/[projectId]/review`, THEN THE Pinpoint_App SHALL respond with a Not_Found_Response and SHALL NOT load the Project Base_URL in an iframe.
8. WHEN the page inside the iframe navigates to a different Canonical_URL, THE Review_Workspace SHALL, within 2 seconds (assumed) of the Widget reporting the navigation through the Bridge, update the toolbar Canonical_URL and open count, replace the sidebar entries with the Feedback items of the new Page, and clear the thread selection.
9. IF a reviewer selects a thread in the sidebar whose Feedback is Unlocated_Feedback, THEN THE Review_Workspace SHALL open the thread and show an indication that the element was not found on the current Page, and THE Widget SHALL leave the iframe scroll position unchanged and SHALL NOT mark any Pin as active.

### Requirement 26: postMessage bridge

**User Story:** As a developer, I want the workspace and the widget to talk through a validated message channel, so that other frames cannot inject commands.

#### Acceptance Criteria

1. THE Shared_Package SHALL define every Bridge message type as a Zod schema with a string `type` discriminator that is unique across all Bridge message types and an integer protocol version field, with the current protocol version set to 1 (assumed).
2. WHEN the Review_Workspace sends a Bridge message, THE Review_Workspace SHALL post the message only to the iframe's window, with the `postMessage` target origin set to the iframe's origin, and SHALL never use `*` as the target origin.
3. IF the iframe's current origin is not one of the Project Allowed_Origins, THEN THE Review_Workspace SHALL send no Bridge messages to the iframe and SHALL not complete the Bridge handshake.
4. WHEN the Widget sends a Bridge message, THE Widget SHALL post the message only to its parent window, with the `postMessage` target origin set to the Pinpoint_App origin derived from the Widget script `src`, and SHALL never use `*` as the target origin.
5. IF the Review_Workspace receives a Bridge message whose origin is not the iframe's origin or whose source window is not the iframe's window, or the Widget receives a Bridge message whose origin is not the Pinpoint_App origin or whose source window is not its parent window, THEN THE Bridge SHALL discard the message before any handler runs, with no state change and no reply sent.
6. IF the Review_Workspace or the Widget receives a Bridge message from the expected origin that fails Bridge schema validation, THEN THE Bridge SHALL discard the message with no state change and no reply sent, and SHALL log a console warning naming the failed message `type` only in development builds.
7. IF the Review_Workspace or the Widget receives a Bridge message whose protocol version differs from its own protocol version, THEN THE Bridge SHALL discard the message, and THE Review_Workspace SHALL treat the Bridge handshake as not completed.
8. WHEN the Widget starts inside a frame, THE Widget SHALL send a handshake request message carrying its protocol version to the Pinpoint_App origin.
9. WHEN the Review_Workspace receives a valid handshake request message, THE Review_Workspace SHALL reply with a handshake acknowledgement message, and the Bridge handshake SHALL count as completed for both sides once the Widget receives that acknowledgement.
10. WHEN the Widget receives a valid handshake acknowledgement message, THE Widget SHALL use the Bridge as the `PanelHost` Host_Interface instead of the In_Page_Panel.
11. IF the Widget is not running inside a frame, or the Widget does not receive a valid handshake acknowledgement message, THEN THE Widget SHALL use the In_Page_Panel as the `PanelHost` Host_Interface.

### Requirement 27: Embed fallback

**User Story:** As a reviewer, I want a working review path when a site refuses to load in an iframe, so that I can still leave feedback.

#### Acceptance Criteria

1. IF the Review_Workspace has not received a Bridge handshake message that passes the origin and schema checks of Requirement 26 within 10 seconds (assumed) after the iframe starts loading, THEN THE Review_Workspace SHALL display a message stating that the site cannot be embedded, plus a button that opens the site in a new tab.
2. WHEN a reviewer selects the fallback button, THE Review_Workspace SHALL open the URL last loaded in the iframe in a new browser tab, or the Project Base_URL if the iframe has loaded no URL, and SHALL keep the Review_Workspace tab open.
3. WHEN the Widget initializes on a page that is not framed by the Pinpoint_App origin, THE Widget SHALL use the In_Page_Panel as the `PanelHost` Host_Interface.
4. THE In_Page_Panel SHALL provide the Feedback list for the current Page, the thread view, the Reply composer, the filters and the Status control.
5. THE In_Page_Panel SHALL show, hide and enable the Reply composer and the Status control for each Role using the Shared_Package permission matrix, matching the controls the Review_Workspace sidebar shows for the same Role.
6. WHEN the Widget opens the In_Page_Panel, THE Widget SHALL render the In_Page_Panel inside the Pinpoint_UI_Root.
7. IF the Review_Workspace receives a Bridge handshake message that passes the Requirement 26 checks after it has displayed the fallback message, THEN THE Review_Workspace SHALL remove the fallback message and display the thread sidebar connected to the Widget.

### Requirement 28: Unlocated feedback and reattachment

**User Story:** As a reviewer, I want feedback whose element disappeared to remain visible and fixable, so that no feedback is lost.

#### Acceptance Criteria

1. WHEN the Anchor_Resolver returns an unlocated result for a Feedback on the current Page, THE Pinpoint_App SHALL list that Feedback in the thread list of the Review_Workspace sidebar or the In_Page_Panel with a badge reading "Unlocated", and THE Pin_Renderer SHALL render no Pin for that Feedback.
2. THE Pinpoint_App SHALL show the same title, body, Category, Status, author, Replies and Reply composer for Unlocated_Feedback as for located Feedback, and SHALL include Unlocated_Feedback in every filter result whose Status and Category criteria it matches.
3. WHEN an Owner, Member or Reviewer selects reattach on Unlocated_Feedback, THE Annotation_Package SHALL turn Review_Mode on in reattach mode for that single Feedback and display an indicator containing the title of the Feedback being reattached.
4. WHILE Review_Mode is in reattach mode, WHEN the User selects a host page element, THE Annotation_Package SHALL build a new Anchor with the Anchor_Generator and send only that Anchor through `PATCH /api/projects/:projectId/feedback/:feedbackId`, without opening the Composer.
5. WHEN a Member_Of_Project with any Role calls `PATCH /api/projects/:projectId/feedback/:feedbackId` with an Anchor that the Anchor_Parser accepts, THE API SHALL replace the stored Feedback Anchor and keep the Feedback title, body, Category, Status, author, Replies, creation timestamp and resolved timestamp unchanged.
6. WHILE Review_Mode is in reattach mode, WHEN the User presses Escape, THE Annotation_Package SHALL turn Review_Mode off without sending a request, keep the Feedback Anchor unchanged and keep the "Unlocated" badge on the Feedback.
7. WHEN the API confirms a reattach, THE Annotation_Package SHALL turn Review_Mode off and remove the "Unlocated" badge from the Feedback, and THE Pin_Renderer SHALL render the Feedback's Pin on the selected element with the same Pin number defined by Feedback creation order.
8. IF the Anchor_Parser rejects the Anchor sent in a reattach request, THEN THE API SHALL return HTTP 400 and keep the stored Feedback Anchor unchanged.
9. IF the API rejects a reattach request or returns no response within 10 seconds (assumed), THEN THE Annotation_Package SHALL render no Pin for the Feedback, keep the "Unlocated" badge, display an error message indicating the reattach failed, and stay in reattach mode so the User can select another element or press Escape.

### Requirement 29: UI states and accessibility

**User Story:** As a user, including a keyboard or screen reader user, I want clear loading, empty and error states and accessible controls.

#### Acceptance Criteria

1. WHILE data for a Dashboard page, the Review_Workspace sidebar or the In_Page_Panel is loading, THE Pinpoint_App and the Widget SHALL display a loading indicator with an accessible name indicating that content is loading in place of the content being loaded, and SHALL remove the indicator once the data has loaded or the request has failed.
2. WHEN a list of Projects, Feedback, Replies, Memberships or Invites finishes loading with zero items and no filters are active, THE Pinpoint_App and the Widget SHALL display an empty state that names the missing item type and shows one control for the next action that the User's Role permits, or no control if the Role permits no such action.
3. IF a request fails because of a network error, a server error response, or no response within 15 seconds (assumed), THEN THE Pinpoint_App and the Widget SHALL display an error message in the area of the failed content or form, show a retry control that re-sends the same request, and keep every entered form value unchanged.
4. THE Pinpoint_App and the Annotation_Package SHALL make every interactive control reachable with Tab and Shift+Tab in an order matching the visual reading order, operable with Enter or Space, and marked when focused by a visible focus indicator at least 2 CSS pixels thick (assumed) with a contrast ratio of at least 3:1 against adjacent colors.
5. THE Pinpoint_App and the Annotation_Package SHALL give every icon-only control an accessible name that describes the action the control performs.
6. THE Pinpoint_App SHALL display text with a contrast ratio of at least 4.5:1 against its background, large text (at least 18 point, or 14 point bold) with at least 3:1, and control boundaries and state indicators with at least 3:1 against adjacent colors, as defined by WCAG 2.2 level AA.
7. THE Dashboard and the Review_Workspace SHALL lay out their own content, excluding the content of the reviewed website inside the iframe, without horizontal page scrolling at every viewport width from 360 to 1920 CSS pixels.
8. WHEN a Feedback list finishes loading with zero items while one or more filters are active, THE Pinpoint_App and the Widget SHALL display an empty state stating that no Feedback matches the active filters, with a control that clears all filters.
9. WHEN a dialog or the Composer opens, THE Pinpoint_App and the Annotation_Package SHALL move focus to its first interactive control, keep Tab and Shift+Tab focus within it while it is open, and return focus to the control that opened it when it closes.
10. WHEN a Feedback item is created, a Reply is posted, a Status changes, or an error message from criterion 3 is displayed, THE Pinpoint_App and the Annotation_Package SHALL announce the outcome to assistive technology as a status message without moving keyboard focus.

### Requirement 30: Design system and branding

**User Story:** As a user, I want a consistent Pinpoint look, so that the product feels coherent across the dashboard and the widget.

#### Acceptance Criteria

1. THE Pinpoint_App SHALL define one set of design tokens, shared with the Annotation_Package, containing a white surface color, a light-gray surface color, a cobalt accent color, a border width of 1 CSS pixel (assumed), and one typography scale of at most 6 font sizes (assumed) ranging from 12 to 30 CSS pixels (assumed).
2. THE Monorepo SHALL include one original SVG logo file showing a map pin filled with the cobalt accent color and containing a white inner circle, drawn for Pinpoint and not copied from a third-party icon set.
3. THE Pinpoint_App SHALL serve the SVG logo as the favicon on every Dashboard and Review_Workspace page.
4. WHEN the Widget renders the launcher button, THE Widget SHALL display the SVG logo inside the launcher button within the Pinpoint_UI_Root.
5. THE Pinpoint_App SHALL build every Dashboard form, button, card, dialog and badge from shadcn/ui components whose colors, border widths and font sizes come from the design tokens.
6. THE Pinpoint_App SHALL display each Status (Open, In progress, Resolved) and each Category (Bug, Design, Suggestion, Accessibility, Content, Other) as a badge that shows the value name as text and uses a background or border color different from every other value in the same set.
7. THE Annotation_Package SHALL style the Highlighter, Pins, Composer and In_Page_Panel inside the Pinpoint_UI_Root using only colors, border widths and font sizes from the design tokens.

### Requirement 31: Input validation, abuse limits and safe rendering

**User Story:** As a project owner, I want the API to reject malformed or abusive input and render text safely, so that the platform stays secure.

#### Acceptance Criteria

1. THE API SHALL validate every request body, path parameter and query parameter with a Zod schema from the Shared_Package before reading or writing any database record.
2. IF a request body, path parameter or query parameter fails Zod validation, THEN THE API SHALL return HTTP 400 with a list of the invalid field names, and SHALL create, modify or delete no records.
3. IF a request body exceeds 65,536 bytes (64 KB, assumed), THEN THE API SHALL return HTTP 413 without parsing the body, and SHALL create, modify or delete no records.
4. IF a User, identified by a Session or a Review_Token, sends more than 30 write requests (assumed) to the Feedback, Reply, Invite and Review_Token endpoints combined within any rolling 60-second window, THEN THE API SHALL reject each excess request with HTTP 429 and a `Retry-After` header giving a whole number of seconds from 1 to 60, and SHALL create, modify or delete no records for the rejected request.
5. WHILE a User has sent 30 or fewer write requests (assumed) within the current rolling 60-second window, THE API SHALL process that User's write requests without returning HTTP 429.
6. THE Pinpoint_App and the Annotation_Package SHALL render every user-supplied string (including Project names, User names, Feedback titles and bodies, Reply bodies, Anchor `textExcerpt` values and Invite email addresses) as text content, so that a string such as `<img src=x onerror=alert(1)>` displays as its literal characters, creates no DOM element and executes no script.
7. THE API SHALL return error responses that exclude stack traces, SQL text, Prisma error details, environment variable values, password hashes, Invite token hashes and Review_Token values.
8. IF an API handler throws an unhandled error, THEN THE API SHALL return HTTP 500 with a generic error message, and SHALL leave no partially written records from that request.

### Requirement 32: Integration-agnostic annotation package

**User Story:** As a developer, I want the annotation package to depend only on host interfaces, so that the browser extension can reuse it later without changes.

#### Acceptance Criteria

1. THE Annotation_Package SHALL receive authentication, API access, storage and panel hosting only through the `AuthProvider`, `ApiClient`, `Storage` and `PanelHost` Host_Interfaces supplied to its initialization function, and SHALL NOT import any module from `apps/web`, `apps/widget` or `apps/demo`.
2. THE Annotation_Package source code SHALL contain no direct use of `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `navigator.sendBeacon`, `localStorage`, `sessionStorage`, `indexedDB`, `document.cookie` or `chrome.*` APIs, and no reads of `window` properties other than those defined by the DOM and HTML standards.
3. IF the Annotation_Package source code contains a use or import forbidden by criterion 1 or criterion 2, THEN THE Monorepo lint or test step SHALL exit with a failure, report the file and line of each violation, and stop the Deployment_Pipeline build.
4. THE Annotation_Package, the Widget and the API SHALL import the Anchor schema, the URL_Normalizer, Roles, Statuses and Categories from the Shared_Package, and SHALL NOT declare their own copies of the Role, Status or Category value lists, the Anchor schema or a URL normalization function.
5. THE Annotation_Package SHALL expose one initialization function that accepts the four Host_Interfaces and a Project ID and returns a handle with an enable method that turns Review_Mode on, a disable method that turns Review_Mode off, and a destroy method, where calling enable while Review_Mode is on, or disable while Review_Mode is off, leaves the state unchanged and raises no error.
6. IF the initialization function is called with any of the four Host_Interfaces missing or with an empty Project ID, THEN THE Annotation_Package SHALL throw an error naming each missing argument and SHALL inject no Pinpoint_UI_Root, Pins or event listeners into the host page.
7. WHEN the destroy method of the handle is called, THE Annotation_Package SHALL turn Review_Mode off, remove the Pinpoint_UI_Root and every Highlighter overlay and Pin, and remove every event listener it added, so that later clicks on the host page reach their original targets and no Pinpoint element remains in the host page DOM.
8. WHILE a handle has been destroyed, THE Annotation_Package SHALL treat calls to that handle's enable, disable and destroy methods as no-ops that raise no error and inject no UI.

### Requirement 33: Demo site

**User Story:** As a developer, I want a first-party demo website, so that end-to-end tests run against a stable, realistic target.

#### Acceptance Criteria

1. THE Demo_Site SHALL contain at least two pages, and every page SHALL contain a navigation bar with one link to each Demo_Site page, a footer, and the same Widget_Snippet.
2. THE Demo_Site SHALL contain, on the same page, a hero call-to-action link that points to a different Demo_Site page, and a form with at least one text input and one submit button.
3. WHEN a User clicks the hero call-to-action link while Review_Mode is off, THE Demo_Site SHALL run its JavaScript click handler, record the click in a visible indicator on the page, and then navigate to the link target, so that tests can detect whether clicks reach the Demo_Site handlers.
4. WHEN a User submits the form while Review_Mode is off, THE Demo_Site SHALL run its JavaScript submit handler, stay on the current page without a full page reload, and show a visible confirmation that the submit handler ran.
5. THE Demo_Site SHALL load the Widget_Snippet with the Project ID and the `widget.js` URL taken from environment configuration at build time, with no Project ID or widget URL written into the Demo_Site source code.
6. IF the Project ID or the `widget.js` URL is missing from the environment configuration, THEN THE Demo_Site SHALL render every page without the Widget_Snippet and show a visible notice that names the missing configuration value.
7. WHEN a Demo_Site page is loaded with the test switch enabled, THE Demo_Site SHALL leave the hero call-to-action link out of the page and keep every other element unchanged, so that tests can produce Unlocated_Feedback for Feedback anchored to that link.
8. WHEN a Demo_Site page is loaded with the test switch disabled or not set, THE Demo_Site SHALL render the hero call-to-action link, so that reloading without the switch restores the original page.
9. THE Demo_Site SHALL be deployed at `pinpoint-demo.vercel.app`, a different site from the Pinpoint_App at `pinpoint.t-cheung.com`, so that Widget requests to the API are cross-site.
10. THE Demo_Site SHALL send response headers that allow the Pinpoint_App origin to display its pages in an iframe, so that the Review_Workspace can embed it.

### Requirement 34: Acceptance suite and deployment

**User Story:** As the project owner, I want an automated acceptance suite that runs against the real deployed flow, so that the MVP is only called complete when it works end to end.

#### Acceptance Criteria

1. THE Acceptance_Suite SHALL verify, in one test, that a visitor registers with a new email address and a valid password, signs out, signs in with the same credentials, creates a Project with a name, a Base_URL and an Allowed_Origins entry for the Demo_Site origin, and sees that Project listed on the Dashboard.
2. THE Acceptance_Suite SHALL verify that, with Review_Mode on, hovering the Demo_Site hero call-to-action shows the Highlighter outline around that element, and clicking the call-to-action opens the Composer while the page URL stays unchanged and the Demo_Site click handler's observable effect does not occur.
3. THE Acceptance_Suite SHALL verify that Feedback submitted through the Composer is returned by the API with the signed-in User as author, the created Project's ID, the Page whose Canonical_URL matches the URL_Normalizer output for the Demo_Site page URL, and an Anchor whose `selector` matches the hero call-to-action element.
4. THE Acceptance_Suite SHALL verify that after a page reload the Pin for the Feedback from criterion 3 is rendered inside the bounding rectangle of the hero call-to-action element, and that within 100 milliseconds (assumed) after a scroll and after a viewport resize the Pin is again inside that element's bounding rectangle.
5. THE Acceptance_Suite SHALL verify that with Review_Mode off, clicking a Demo_Site navigation link loads the linked Demo_Site page, and clicking the hero call-to-action produces the Demo_Site click handler's observable effect, with no Composer opened.
6. THE Acceptance_Suite SHALL verify that a second User, invited by the Owner with the Member Role, opens the Invite_Link, accepts the Invite, opens the Project, sees the Feedback title and body from criterion 3 in the thread, adds a Reply, and that the Reply is displayed in the thread with that User's name as author.
7. THE Acceptance_Suite SHALL verify that an Owner changes the Feedback Status to Resolved, and that after a page reload the Feedback still shows Status Resolved and a non-empty resolved timestamp.
8. THE Acceptance_Suite SHALL verify that a signed-in User who is not a Member_Of_Project receives a Not_Found_Response on direct requests for that Project's Feedback, Replies and settings, and on requests that combine a Project ID the User belongs to with a Feedback ID from a Project the User does not belong to.
9. THE Acceptance_Suite SHALL verify that a User with the Reviewer Role receives HTTP 403 when changing a Feedback Status and when creating an Invite, and that the Feedback Status and the Invite list are unchanged after each rejected request.
10. THE Acceptance_Suite SHALL verify that after the annotated element is removed from the Demo_Site page DOM, the Feedback is listed as Unlocated_Feedback with no Pin rendered, its title, body and Replies remain readable, and after reattachment to another Demo_Site element a Pin is rendered on that element and remains there after reload.
11. WHEN the Pinpoint_App, database and Demo_Site are deployed, THE Deployment_Pipeline SHALL apply all pending Prisma migrations to the production database using `DIRECT_URL` before the new application version serves traffic.
12. IF a Prisma migration fails during deployment, THEN THE Deployment_Pipeline SHALL stop the release, and the previously deployed application version SHALL continue serving traffic.
13. WHEN the deployment completes, THE Acceptance_Suite SHALL run against `pinpoint.t-cheung.com` and `pinpoint-demo.vercel.app` and verify that the Dashboard, the API and `widget.js` are served over HTTPS, that Widget route responses carry an `Access-Control-Allow-Origin` value equal to the Demo_Site origin for requests from `pinpoint-demo.vercel.app`, that Widget route responses omit that header for an origin not in the Project Allowed_Origins, and that the Session cookie is set with the `Secure` and `HttpOnly` attributes.
14. THE Acceptance_Suite SHALL run in Chromium, and the widget MVP SHALL count as complete only when every Acceptance_Suite test from criteria 1 to 10 and criterion 13 passes in a single run.
15. THE Acceptance_Suite SHALL create its Users and Projects with email addresses and names unique to each run, so that repeated runs against the same deployment pass without manual data cleanup.
16. THE Monorepo README SHALL document the steps to create a Project, copy and install the Widget_Snippet on a website, add the website origin to Allowed_Origins, and start a review in the Review_Workspace.
