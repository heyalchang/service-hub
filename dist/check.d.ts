import { type HealthFacts } from "./monitor.js";
import { type Project, type Service } from "./registry.js";
/**
 * `check` reads what is actually installed — the registry entry, the plist
 * launchd has, the job's state, the process holding the port, the health
 * route — and says whether they agree. It changes nothing and guesses nothing:
 * the job is the entry's label, else com.<user>.<key>, and a job installed by
 * hand is checked the same way as any other.
 */
export type CheckLevel = "ok" | "warn" | "fail";
export interface CheckFinding {
    check: string;
    level: CheckLevel;
    detail: string;
}
export interface CheckResult {
    key: string;
    section: "services" | "projects";
    port?: number;
    label?: string;
    findings: CheckFinding[];
    /** This job's recent stderr, gathered when something failed. */
    stderrTail?: string;
}
export interface PlistFacts {
    path: string;
    symlinkTarget?: string;
    lintError?: string;
    value?: Record<string, unknown>;
}
export interface ProgramFacts {
    path: string;
    exists: boolean;
    executable: boolean;
    realpath?: string;
}
export interface JobFacts {
    loaded: boolean;
    state?: string;
    pid?: number;
    runs?: number;
    lastExit?: string;
}
export interface ListenerFacts {
    pid: number;
    /** The launchd job whose process tree holds this listener, if any. */
    ownerLabel?: string;
}
export interface ServiceFacts {
    key: string;
    entry: Service;
    conflict?: string;
    hubPort: number;
    label: string;
    /** The login installation in ~/Library/LaunchAgents. */
    plist?: PlistFacts;
    /** Where launchd says the loaded job came from, when that isn't the LaunchAgents file. */
    loadedFrom?: string;
    program?: ProgramFacts;
    workingDirectoryReal?: string;
    workingDirectoryExists?: boolean;
    /** The registry path, resolved; undefined if the entry has one that no longer exists. */
    entryPathReal?: string;
    job: JobFacts;
    listeners: ListenerFacts[];
    health?: HealthFacts;
}
export declare function expandHome(path: string, home?: string): string;
/** Pure: what the gathered facts say about one service. */
export declare function evaluateService(facts: ServiceFacts): CheckFinding[];
export declare function evaluateProject(project: Project, conflict: string | undefined, pathExists: boolean | undefined): CheckFinding[];
export declare function owningLabel(pid: number, jobs: Map<number, string>, parents: Map<number, number>): string | undefined;
export interface CheckOptions {
    registryPath: string;
    hubPort: number;
    /** Check one entry; otherwise every service and project. */
    key?: string;
    home?: string;
}
export declare function checkInstallation(options: CheckOptions): Promise<CheckResult[]>;
export declare function resultLevel(result: CheckResult): CheckLevel;
/** One entry in full, or for a sweep only what needs attention. */
export declare function formatResults(results: CheckResult[], verbose: boolean): string;
