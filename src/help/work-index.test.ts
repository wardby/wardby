import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

import { buildHelpCatalog, type HelpCatalog } from "./catalog.js";
import { searchHelp } from "./search.js";

let catalog: HelpCatalog;
beforeAll(async () => {
  catalog = await buildHelpCatalog(fileURLToPath(new URL("../../help/", import.meta.url)));
});

const top3 = (query: string) =>
  searchHelp(catalog, query)
    .slice(0, 3)
    .map((r) => r.page.id);

describe("work index help articles", () => {
  it.each([
    ["work index", "work-index"],
    ["dashboard", "work-index"],
    ["peek", "work-index"],
    ["card side panel", "work-index"],
    ["peek reviewers", "work-index"],
    ["list_work", "work-index"],
    ["attach_issue", "work-index"],
    ["navigation drawer", "work-index"],
    ["jump to projects from a document", "work-index"],
    ["issueDocumentsBlock", "issue-documents-block"],
    ["Wardby documents", "issue-documents-block"],
    ["issue block", "issue-documents-block"],
    ["issue_not_tracked", "errors/issue-not-tracked"],
    ["work_not_found", "errors/work-not-found"],
    ["link and attach", "attach-link-project"],
    ["link project attach to issue", "attach-link-project"],
    ["issue_link_forbidden", "errors/issue-link-forbidden"],
    ["issue_link_repo_access_denied", "errors/issue-link-repo-access-denied"],
    ["issue_link_unavailable", "errors/issue-link-unavailable"],
    ["projects", "projects"],
    ["list_projects", "projects"],
    ["get_project", "projects"],
    ["loose sets", "projects"],
    ["project state parked", "projects"],
    ["stage chips", "projects"],
    ["resolve_project_issue", "projects"],
    ["issue to confirm", "projects"],
    ["project_issue_taken", "errors/project-issue-taken"],
    ["project_owner_only", "errors/project-owner-only"],
    ["project_issue_not_pending", "errors/project-issue-not-pending"],
    ["update_project", "projects"],
    ["park a project", "projects"],
    ["stop project", "projects"],
    ["reopen project", "projects"],
    ["project_action_invalid", "errors/project-action-invalid"],
    ["project_not_open", "errors/project-not-open"],
    ["project_closed", "errors/project-closed"],
    ["done project change my verdict", "errors/project-closed"],
    ["project done", "projects"],
    ["update marker", "projects"],
    ["not needed update", "projects"],
    ["parent project", "projects"],
    ["child projects", "projects"],
    ["update_project parent", "projects"],
    ["project_parent_cycle", "errors/project-parent-cycle"],
    ["project_parent_not_found", "errors/project-parent-not-found"],
  ])("finds %s", (query, id) => {
    expect(top3(query)).toContain(id);
  });
});
