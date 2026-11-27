// Every Gemini CLI worker image deploy/gke builds is pinned by up.sh and placed in the control plane.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const bake = read("./docker-bake.hcl");
const up = read("./up.sh");
const overlay = read("../kind-coding/manifests/overlays/gke-autopilot/control-plane.yaml");
const proxy = read("../kind-coding/manifests/overlays/gke-autopilot/proxy-cloudsql.yaml");
const vertex = read("./vertex-ai.tf");

describe("Gemini CLI worker images on GKE", () => {
  const images = [
    "gemini-coding-worker",
    "gemini-coding-worker-node-python",
    "gemini-coding-worker-node-python-3-13",
    "gemini-coding-worker-node-python-3-14",
  ];
  it.each(images)("builds, pins and pushes %s", (name) => {
    expect(bake).toMatch(new RegExp(`target "${name}"`));
    expect(bake.match(/group "default"[\s\S]*?\]/)?.[0]).toContain(`"${name}"`);
    // Anchored on whitespace or the parentheses, so a shorter name does not match a longer one.
    expect(up).toMatch(new RegExp(`IMAGES=\\([^)]*[\\s(]${name}[\\s)]`));
    expect(up).toContain(`digest_of ${name})`);
  });
  it("places every image variable and replaces every placeholder", () => {
    for (const variable of [
      "CODING_GEMINI_WORKER_IMAGE",
      "CODING_GEMINI_WORKER_IMAGE_NODE_PYTHON_3_12",
      "CODING_GEMINI_WORKER_IMAGE_NODE_PYTHON_3_13",
      "CODING_GEMINI_WORKER_IMAGE_NODE_PYTHON_3_14",
    ]) {
      expect(overlay).toContain(`- name: ${variable}\n`);
    }
    for (const placeholder of overlay.match(/wardby-gemini-coding-worker-image[a-z0-9-]*/g) ?? []) {
      expect(up).toContain(`s|value: ${placeholder}$|`);
    }
  });
  it("gives the coding proxy the optional Gemini key and the Vertex project, and its service account Vertex access", () => {
    expect(proxy).toContain("name: wardby-gemini-env");
    expect(proxy).toContain("name: CODING_VERTEX_PROJECT");
    expect(vertex).toMatch(/toset\(\["app", "gateway", "proxy"\]\)/);
  });
});
