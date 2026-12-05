export interface SkillLinkResult {
    skill: string;
    dest: string;
    source: string;
    status: "linked" | "unchanged" | "skipped";
    existingTarget?: string;
}
export interface InstallSkillsOutcome {
    sourceDir: string | null;
    agentDirs: string[];
    results: SkillLinkResult[];
}
/**
 * Locate the bundled `skills/` directory for this package, preferring the
 * stable Homebrew `opt/<formula>/share/<formula>/skills` symlink when running
 * out of a Homebrew Cellar so `brew upgrade` keeps links current.
 */
export declare function resolveBundledSkillsDir(cliPath: string, pathExists?: (path: string) => boolean): string | null;
/**
 * Symlink bundled skills (`register-service`, `setup-caddy`) into `~/.claude/skills`
 * and/or `~/.codex/skills` for whichever agent home directories already exist.
 * Never overwrites an existing custom skill or foreign symlink.
 */
export declare function installBundledSkills(opts: {
    cliPath: string;
    home?: string;
    pathExists?: (path: string) => boolean;
}): Promise<InstallSkillsOutcome>;
export declare function formatSkillInstallLines(outcome: InstallSkillsOutcome): string[];
