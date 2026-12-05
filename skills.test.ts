import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { lstat, mkdir, mkdtemp, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  formatSkillInstallLines,
  installBundledSkills,
  resolveBundledSkillsDir,
} from "./skills.js";

const REPO_CLI = join(dirname(fileURLToPath(import.meta.url)), "cli.ts");

describe("resolveBundledSkillsDir", () => {
  it("resolves skills/ from a repo checkout and from dist/cli.js", () => {
    const exists = (p: string) => p === "/pkg/skills";
    expect(resolveBundledSkillsDir("/pkg/cli.ts", exists)).toBe("/pkg/skills");
    expect(resolveBundledSkillsDir("/pkg/dist/cli.js", exists)).toBe("/pkg/skills");
  });

  it("prefers Homebrew opt/<formula>/share/<formula>/skills over a Cellar path", () => {
    const cellarCli = "/opt/homebrew/Cellar/service-hub/1.4.1/libexec/lib/node_modules/@heyalchang/service-hub/dist/cli.js";
    const shareSkills = "/opt/homebrew/opt/service-hub/share/service-hub/skills";
    expect(resolveBundledSkillsDir(cellarCli, (p) => p === shareSkills)).toBe(shareSkills);
  });

  it("falls back to Homebrew opt libexec path when share/skills is absent", () => {
    const cellarCli = "/opt/homebrew/Cellar/service-hub/1.4.1/libexec/lib/node_modules/@heyalchang/service-hub/dist/cli.js";
    const optLibexecSkills = "/opt/homebrew/opt/service-hub/libexec/lib/node_modules/@heyalchang/service-hub/skills";
    expect(resolveBundledSkillsDir(cellarCli, (p) => p === optLibexecSkills)).toBe(optLibexecSkills);
  });
});

describe("installBundledSkills", () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "service-hub-skills-"));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it("links skills only into agent homes that already exist, and is idempotent", async () => {
    await mkdir(join(home, ".claude"));

    const first = await installBundledSkills({ cliPath: REPO_CLI, home });
    expect(first.agentDirs).toEqual([join(home, ".claude")]);
    expect(first.results.map((r) => [r.skill, r.status])).toEqual([
      ["register-service", "linked"],
      ["setup-caddy", "linked"],
    ]);
    expect((await lstat(join(home, ".claude", "skills", "register-service"))).isSymbolicLink()).toBe(true);
    expect((await lstat(join(home, ".claude", "skills", "setup-caddy"))).isSymbolicLink()).toBe(true);
    await expect(lstat(join(home, ".codex"))).rejects.toThrow();

    const second = await installBundledSkills({ cliPath: REPO_CLI, home });
    expect(second.results.map((r) => [r.skill, r.status])).toEqual([
      ["register-service", "unchanged"],
      ["setup-caddy", "unchanged"],
    ]);
    expect(formatSkillInstallLines(second)).toEqual([
      `skills already linked in ${join(home, ".claude", "skills")}`,
    ]);
  });

  it("links into both ~/.claude and ~/.codex when both exist", async () => {
    await mkdir(join(home, ".claude"));
    await mkdir(join(home, ".codex"));

    const outcome = await installBundledSkills({ cliPath: REPO_CLI, home });
    expect(outcome.results).toHaveLength(4);
    expect(outcome.results.every((r) => r.status === "linked")).toBe(true);
  });

  it("never overwrites existing foreign symlinks or directories", async () => {
    await mkdir(join(home, ".claude", "skills", "setup-caddy"), { recursive: true });
    await writeFile(join(home, ".claude", "skills", "setup-caddy", "SKILL.md"), "custom");
    const customTarget = join(home, "my-custom-register-service");
    await mkdir(customTarget);
    await symlink(customTarget, join(home, ".claude", "skills", "register-service"));

    const outcome = await installBundledSkills({ cliPath: REPO_CLI, home });
    expect(outcome.results.map((r) => [r.skill, r.status])).toEqual([
      ["register-service", "skipped"],
      ["setup-caddy", "skipped"],
    ]);
    expect(await readlink(join(home, ".claude", "skills", "register-service"))).toBe(customTarget);
    const lines = formatSkillInstallLines(outcome);
    expect(lines[0]).toContain("skipped");
    expect(lines[0]).toContain(customTarget);
    expect(lines[1]).toContain("skipped");
  });

  it("reports the bundled skills path when neither ~/.claude nor ~/.codex exists", async () => {
    const outcome = await installBundledSkills({ cliPath: REPO_CLI, home });
    expect(outcome.agentDirs).toEqual([]);
    expect(outcome.results).toEqual([]);
    expect(formatSkillInstallLines(outcome)[0]).toContain("no ~/.claude or ~/.codex directory found");
  });
});
