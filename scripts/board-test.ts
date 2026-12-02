import { expect } from "@playwright/test";
import { ConvexHttpClient } from "convex/browser";
import { api } from "../convex/_generated/api";
import { runTest } from "./auth";

runTest(
  "Team board: publish, live sync, edit, filter, refresh and remove",
  async helper => {
    const { page, context } = helper;
    await helper.goto("/dashboard");
    await expect(
      page.getByRole("heading", { name: "Your check-in" }),
    ).toBeVisible();
    // Anonymous clients must never read or write the board.
    const client = new ConvexHttpClient(process.env.VITE_CONVEX_URL!);
    await expect(client.query(api.board.list, {})).rejects.toThrow(
      /Not authenticated/,
    );
    await expect(
      client.mutation(api.board.save, {
        name: "Intruder",
        role: "",
        work: "Not allowed",
        state: "focus",
      }),
    ).rejects.toThrow(/Not authenticated/);
    await page.getByLabel("Your name").fill("Taylor Test");
    await page.getByLabel("Role or team").fill("Product design");
    await page
      .getByLabel("What are you working on?")
      .fill("Making the team's next release feel effortless.");
    await page
      .getByRole("button", {
        name: /Post my first update|Update my status/,
        exact: true,
      })
      .click();
    await expect(
      page.getByTestId("status-row").filter({ hasText: "Taylor Test" }),
    ).toContainText("next release");
    const second = await context.newPage();
    await second.goto(page.url());
    await expect(
      second.getByTestId("status-row").filter({ hasText: "Taylor Test" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Blocked", exact: true }).click();
    await page
      .getByLabel("What are you working on?")
      .fill("Waiting on the final design review.");
    await page
      .getByRole("button", { name: "Update my status", exact: true })
      .click();
    await expect(
      second.getByTestId("status-row").filter({ hasText: "Taylor Test" }),
    ).toContainText("Waiting on the final design review.");
    await expect(
      second.getByTestId("status-row").filter({ hasText: "Taylor Test" }),
    ).toContainText("Blocked");
    await page.getByRole("button", { name: "Still working on this" }).click();
    await expect(
      page.getByText("Checked in. Your update is still current."),
    ).toBeVisible();
    await page
      .getByLabel("Search team updates")
      .fill("no-match-for-this-person");
    await expect(
      page.getByRole("heading", { name: "No matching updates" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Show everyone" }).click();
    await expect(
      page.getByTestId("status-row").filter({ hasText: "Taylor Test" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Focusing 0" }).click();
    await expect(
      page.getByRole("heading", { name: "No matching updates" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Show everyone" }).click();
    await page.reload();
    await expect(page.getByLabel("What are you working on?")).toHaveValue(
      "Waiting on the final design review.",
    );
    await helper.screenshot("board-desktop.png");
    await page.setViewportSize({ width: 390, height: 844 });
    await helper.screenshot("board-mobile.png");
    await page.getByRole("button", { name: "Remove my update" }).click();
    await page
      .getByRole("button", { name: "Remove update", exact: true })
      .click();
    await expect(
      second.getByTestId("status-row").filter({ hasText: "Taylor Test" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "A clear board. A fresh start." }),
    ).toBeVisible();
    await second.close();
  },
).catch(() => process.exit(1));
