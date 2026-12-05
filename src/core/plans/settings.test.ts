import { describe, expect, it } from "vitest";
import { PlanDocumentSchema, readPlanDocument } from "../../coding/profile.js";
import { checkPlanDocumentSetting, planSettingsErrorText, type PlanSettingsDb } from "./settings.js";

/** Report mode is checked before any database read: a db that throws proves it is never touched. */
const noDb = new Proxy(
  {},
  {
    get: () => {
      throw new Error("db read");
    },
  },
) as PlanSettingsDb;
const agent = { id: "a", ownerId: "owner" };
const check = (input: object) => checkPlanDocumentSetting(noDb, agent, PlanDocumentSchema.parse(input));

describe("planDocument review (report mode)", () => {
  it("defaults to required, so an existing planner reads as before with the owner as reviewer", () => {
    expect(PlanDocumentSchema.parse({ store: "wardby" }).review).toBe("required");
    expect(readPlanDocument({ store: "wardby" }, "owner")).toMatchObject({ review: "required", reviewers: ["owner"] });
  });

  it("review none is saved with no reviewers filled in, and read with none", async () => {
    const saved = await check({ store: "wardby", review: "none", pin: true });
    expect(saved).toMatchObject({ store: "wardby", review: "none", pin: true });
    expect(saved).not.toHaveProperty("reviewers");
    expect(readPlanDocument(saved, "owner")).toMatchObject({ review: "none", reviewers: [] });
  });

  it("refuses reviewers, a final approver, a build hand-off, and pin outside report mode, with a cause", async () => {
    const cases: [object, RegExp][] = [
      [{ store: "wardby", review: "none", reviewers: ["x"] }, /no reviewers/],
      [{ store: "wardby", review: "none", finalApproverId: "x" }, /no finalApproverId/],
      [{ store: "wardby", review: "none", onApproved: "build", builderAgentId: "b" }, /builder/],
      [{ store: "wardby", review: "none", builderAgentId: "b" }, /builder/],
      [{ store: "wardby", pin: true }, /pin applies only/],
    ];
    for (const [input, cause] of cases) {
      const err = await check(input).catch((e: unknown) => e);
      expect((err as Error).message).toBe("plan_settings_invalid");
      expect(planSettingsErrorText(err)).toMatch(new RegExp(`^plan_settings_invalid: .*${cause.source}`));
    }
  });

  it("other errors keep their code", () => {
    expect(planSettingsErrorText(new Error("plan_reviewer_invalid"))).toBe("plan_reviewer_invalid");
    expect(planSettingsErrorText("x")).toBe("plan_settings_invalid");
  });
});
