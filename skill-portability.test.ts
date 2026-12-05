import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(fileURLToPath(import.meta.url));

async function readSkill(name: string): Promise<string> {
  return readFile(join(ROOT, "skills", name, "SKILL.md"), "utf8");
}

// Guards against one machine leaking into the shipped skills, plus the one
// structural invariant: register-service registers and checks through the CLI. Wording is
// not pinned here; reword freely.
describe("shipped skills stay portable", () => {
  it("register-service registers and checks via the CLI and carries no personal paths", async () => {
    const skill = await readSkill("register-service");
    expect(skill).not.toMatch(/\/Users\/alchang/);
    expect(skill).not.toMatch(/com\.alchang\./);
    expect(skill).not.toMatch(/launchd\.template\.plist/);
    expect(skill).not.toMatch(/local-services/);
    expect(skill).not.toMatch(/~\/dev/);
    expect(skill).not.toMatch(/med-remind/);
    expect(skill).not.toMatch(/\/opt\/homebrew\/opt\/node@24/);
    expect(skill).toMatch(/service-hub register/);
    expect(skill).toMatch(/service-hub check/);
    expect(skill).toMatch(/--remove <key>/);
    expect(skill).not.toMatch(/service\.json|supervise/);
  });

  it("setup-caddy carries no personal paths", async () => {
    const skill = await readSkill("setup-caddy");
    expect(skill).not.toMatch(/\/Users\/alchang/);
    expect(skill).not.toMatch(/local-services/);
  });
});
