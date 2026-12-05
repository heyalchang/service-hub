import { existsSync } from "node:fs";
import { lstat, mkdir, readdir, readlink, realpath, symlink } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { stableHomebrewPath } from "./launchd.js";
const AGENT_HOMES = [".claude", ".codex"];
/**
 * Locate the bundled `skills/` directory for this package, preferring the
 * stable Homebrew `opt/<formula>/share/<formula>/skills` symlink when running
 * out of a Homebrew Cellar so `brew upgrade` keeps links current.
 */
export function resolveBundledSkillsDir(cliPath, pathExists = existsSync) {
    const cliDir = dirname(cliPath);
    const pkgRoot = basename(cliDir) === "dist" ? dirname(cliDir) : cliDir;
    const rawSkillsDir = join(pkgRoot, "skills");
    const cellar = rawSkillsDir.match(/^(.*)\/Cellar\/([^/]+)\/[^/]+\/.+$/);
    if (cellar) {
        const shareSkills = join(cellar[1], "opt", cellar[2], "share", cellar[2], "skills");
        if (pathExists(shareSkills))
            return shareSkills;
    }
    const stable = stableHomebrewPath(rawSkillsDir, pathExists);
    return pathExists(stable) ? stable : null;
}
async function listBundledSkills(skillsDir) {
    const entries = await readdir(skillsDir, { withFileTypes: true });
    const names = [];
    for (const entry of entries) {
        if (!entry.isDirectory() && !entry.isSymbolicLink())
            continue;
        if (existsSync(join(skillsDir, entry.name, "SKILL.md"))) {
            names.push(entry.name);
        }
    }
    return names.sort();
}
async function resolvesToSamePath(a, b) {
    try {
        return (await realpath(a)) === (await realpath(b));
    }
    catch {
        return false;
    }
}
/**
 * Symlink bundled skills (`register-service`, `setup-caddy`) into `~/.claude/skills`
 * and/or `~/.codex/skills` for whichever agent home directories already exist.
 * Never overwrites an existing custom skill or foreign symlink.
 */
export async function installBundledSkills(opts) {
    const pathExists = opts.pathExists ?? existsSync;
    const home = opts.home ?? homedir();
    const sourceDir = resolveBundledSkillsDir(opts.cliPath, pathExists);
    if (!sourceDir)
        return { sourceDir: null, agentDirs: [], results: [] };
    const skills = await listBundledSkills(sourceDir);
    const agentDirs = AGENT_HOMES.map((name) => join(home, name)).filter((dir) => pathExists(dir));
    if (skills.length === 0 || agentDirs.length === 0) {
        return { sourceDir, agentDirs, results: [] };
    }
    const results = [];
    for (const agentDir of agentDirs) {
        const targetRoot = join(agentDir, "skills");
        await mkdir(targetRoot, { recursive: true });
        for (const skill of skills) {
            const source = join(sourceDir, skill);
            const dest = join(targetRoot, skill);
            let stat = null;
            try {
                stat = await lstat(dest);
            }
            catch (err) {
                if (err.code !== "ENOENT")
                    throw err;
            }
            if (!stat) {
                await symlink(source, dest);
                results.push({ skill, dest, source, status: "linked" });
                continue;
            }
            if (stat.isSymbolicLink()) {
                const rawTarget = await readlink(dest);
                const resolvedTarget = resolve(dirname(dest), rawTarget);
                if (resolvedTarget === source || (await resolvesToSamePath(dest, source))) {
                    results.push({ skill, dest, source, status: "unchanged" });
                }
                else {
                    results.push({ skill, dest, source, status: "skipped", existingTarget: rawTarget });
                }
                continue;
            }
            results.push({ skill, dest, source, status: "skipped", existingTarget: "existing directory or file" });
        }
    }
    return { sourceDir, agentDirs, results };
}
export function formatSkillInstallLines(outcome) {
    if (!outcome.sourceDir)
        return [];
    if (outcome.agentDirs.length === 0) {
        return [`no ~/.claude or ~/.codex directory found; bundled skills are in ${outcome.sourceDir}`];
    }
    const lines = [];
    for (const item of outcome.results) {
        if (item.status === "linked") {
            lines.push(`linked ${item.dest} -> ${item.source}`);
        }
        else if (item.status === "skipped") {
            lines.push(`skipped ${item.dest} (already exists: ${item.existingTarget})`);
        }
    }
    if (lines.length === 0 && outcome.results.length > 0) {
        const dirs = [...new Set(outcome.results.map((r) => dirname(r.dest)))];
        lines.push(`skills already linked in ${dirs.join(", ")}`);
    }
    return lines;
}
//# sourceMappingURL=skills.js.map