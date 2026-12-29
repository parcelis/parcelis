import { expect, test } from "@playwright/test";

for (const needsPassword of [true, false]) {
  test(`an older ${needsPassword ? "activation" : "acceptance"} leaves the current invitation in place`, async ({
    page,
  }) => {
    const olderToken = "A".repeat(43);
    const currentToken = "B".repeat(43);
    const olderPath = `/portal/invite#token=${olderToken}`;
    const currentPath = `/portal/invite#token=${currentToken}`;
    const olderRequestStarted = Promise.withResolvers<void>();
    const finishOlderRequest = Promise.withResolvers<void>();

    await page.route("**/trpc/tenantPortal.invitationDetails*", (route) => {
      const inputs = Object.values(route.request().postDataJSON() as Record<string, { token: string }>);
      return route.fulfill({
        json: inputs.map(({ token }) => {
          const older = token === olderToken;
          return {
            result: {
              data: {
                email: "tenant@example.test",
                organizationName: older ? "First Properties" : "Second Properties",
                needsPassword: older ? needsPassword : true,
                signedIn: older && !needsPassword,
              },
            },
          };
        }),
      });
    });
    await page.route("**/trpc/tenantPortal.acceptInvitation*", async (route) => {
      const older = route.request().postData()?.includes(olderToken);
      if (older) {
        olderRequestStarted.resolve();
        await finishOlderRequest.promise;
      }
      await route.fulfill({ json: [{ result: { data: { createdAccount: older ? needsPassword : true } } }] });
    });

    await page.goto(olderPath);
    if (needsPassword) {
      await page.getByLabel("Create a password").fill("fixture-password");
      await page.getByLabel("Confirm password").fill("fixture-password");
    }
    await page.getByRole("button", { name: needsPassword ? "Activate account" : "Accept invitation" }).click();
    await olderRequestStarted.promise;

    await page.goto(currentPath);
    await expect(page.getByText(/Second Properties invited/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Activate account" })).toBeEnabled();

    const staleResponse = page.waitForResponse(
      (response) =>
        response.url().includes("tenantPortal.acceptInvitation") &&
        Boolean(response.request().postData()?.includes(olderToken)),
    );
    finishOlderRequest.resolve();
    await (await staleResponse).finished();
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    );

    await expect(page).toHaveURL(currentPath);
    await expect(page.getByText(/Second Properties invited/)).toBeVisible();
    await page.getByLabel("Create a password").fill("fixture-password");
    await page.getByLabel("Confirm password").fill("fixture-password");
    await page.getByRole("button", { name: "Activate account" }).click();
    await expect(page.getByText("Your tenant portal account is active.")).toBeVisible();
    await expect(page).toHaveURL(/\/portal\/invite$/);
    await page.getByRole("link", { name: "Sign in to the tenant portal" }).click();
    await expect(page).toHaveURL(/\/portal\/login$/);
    await expect(page.getByText("Sign in to your tenant portal")).toBeVisible();
  });
}
