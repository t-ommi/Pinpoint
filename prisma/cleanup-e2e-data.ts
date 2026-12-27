// Pure rules for finding Acceptance_Suite data (see e2e/support/fixtures.ts).
//
// The suite registers every User with an email `run-<label>-<runId>-<n>@example.com` and a name
// `E2E <label> <runId>-<n>`. A User counts as test data only when both match, so a real account
// that happens to use one of the two shapes is never selected.

const E2E_EMAIL = /^run-[a-z0-9-]+-[a-z0-9]+w\d+-\d+@example\.com$/;
const E2E_NAME = /^E2E .+ [a-z0-9]+w\d+-\d+$/;

/** True when the User was created by the Acceptance_Suite. */
export function isE2eUser(user: { email: string; name: string }): boolean {
  return E2E_EMAIL.test(user.email) && E2E_NAME.test(user.name);
}

export type CleanupPlan = {
  userIds: string[];
  projectIds: string[];
  /**
   * Feedback or Replies by test Users in Projects that a real User owns. Deleting the author is
   * restricted by the schema, so the cleanup stops instead of touching real Projects.
   */
  blockers: number;
};

export type CleanupInput = {
  users: { id: string; email: string; name: string }[];
  projects: { id: string; ownerId: string }[];
  /** Project IDs of Feedback and Replies, one entry per row, keyed by author. */
  authoredIn: { authorId: string; projectId: string }[];
};

export function planCleanup(input: CleanupInput): CleanupPlan {
  const userIds = input.users.filter(isE2eUser).map((user) => user.id);
  const testUsers = new Set(userIds);
  const projectIds = input.projects
    .filter((project) => testUsers.has(project.ownerId))
    .map((project) => project.id);
  const testProjects = new Set(projectIds);
  const blockers = input.authoredIn.filter(
    (row) => testUsers.has(row.authorId) && !testProjects.has(row.projectId),
  ).length;
  return { userIds, projectIds, blockers };
}
