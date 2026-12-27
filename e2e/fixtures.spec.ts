// Checks the Acceptance_Suite fixtures themselves (Req 34.15): run-unique Users and Projects
// created through the API, the Auth.js credentials sign-in, Invites, Review_Tokens, and the
// Demo_Site pointed at the test's own Project.
import { ApiClient, expect, test } from "./support/fixtures";

test("fixtures register, sign in, create a Project, invite a Member and get a Review_Token", async ({
  owner,
  uniqueEmail,
  uniqueName,
  newUser,
  createDemoProject,
  addMember,
  signedInPage,
}) => {
  // Run-unique values.
  expect(uniqueEmail("Owner")).not.toBe(uniqueEmail("Owner"));
  expect(uniqueName("Project")).not.toBe(uniqueName("Project"));
  const other = await newUser("other");
  expect(other.account.email).not.toBe(owner.account.email);

  // The credentials flow signs a new context in with the registered password.
  const again = await ApiClient.signIn(owner.account.email, owner.account.password);
  try {
    expect(await again.listProjects()).toEqual([]);
  } finally {
    await again.dispose();
  }
  await expect(ApiClient.signIn(owner.account.email, "wrong-password")).rejects.toThrow(/rejected/);

  // A Project for the Demo_Site, listed for its Owner in the API and on the Dashboard.
  const project = await createDemoProject(owner);
  expect(project.role).toBe("Owner");
  expect(project.allowedOrigins).toEqual([new URL(project.baseUrl).origin]);
  const page = await signedInPage(owner);
  await page.goto("/projects");
  await expect(page.getByText(project.name).first()).toBeVisible();

  // Invite and accept: the Member sees the Project with the Member Role; others do not.
  const member = await addMember(owner, project.id, "Member");
  expect((await member.api.listProjects()).map((p) => [p.id, p.role])).toEqual([
    [project.id, "Member"],
  ]);
  expect(await other.api.listProjects()).toEqual([]);

  // Review_Token for the Member, issued with the Session.
  const { reviewToken, expiresAt } = await member.api.reviewToken(project.id);
  expect(reviewToken.split(".")).toHaveLength(3);
  expect(Date.parse(expiresAt)).toBeGreaterThan(Date.now());
});

test("prepareDemo points the Demo_Site Widget at the test's Project, signed in", async ({
  page,
  owner,
  createDemoProject,
  prepareDemo,
}) => {
  const project = await createDemoProject(owner);
  await prepareDemo(page, owner, project.id);

  // The Widget loads this Project's Feedback with the stored Review_Token, on load or on start.
  const loaded = page.waitForResponse(
    (r) =>
      r.url().includes(`/api/projects/${project.id}/feedback`) && r.request().method() === "GET",
  );
  await page.goto(new URL(project.baseUrl).href);
  await expect(page.locator("script[data-project-id]")).toHaveAttribute(
    "data-project-id",
    project.id,
  );
  const launcher = page.locator("pinpoint-launcher").getByRole("button");
  await expect(launcher).toHaveText("Start review");

  await launcher.click();
  expect((await loaded).status()).toBe(200);
  await expect(launcher).toHaveText("Stop review");
});
