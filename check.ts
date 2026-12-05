import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, lstat, open, readFile, readlink, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import {
  isLaunchAgentNotFoundError,
  launchAgentPath,
  serviceLaunchdLabel,
  stableHomebrewExecutable,
} from "./launchd.js";
import { probeHealth, type HealthFacts } from "./monitor.js";
import { loadRegistry, portConflict, type Project, type Service } from "./registry.js";

const execFileAsync = promisify(execFile);
const STDERR_TAIL_LINES = 15;
const STDERR_TAIL_BYTES = 16 * 1024;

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

const WRAPPERS = new Set(["/bin/sh", "/bin/bash", "/bin/zsh", "/usr/bin/env"]);
const SHIM = /\/shims\/|fnm_multishells|\/\.volta\/bin\//;

function finding(check: string, level: CheckLevel, detail: string): CheckFinding {
  return { check, level, detail };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function tilde(path: string, home = homedir()): string {
  return path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

export function expandHome(path: string, home = homedir()): string {
  return path === "~" || path.startsWith("~/") ? join(home, path.slice(1)) : path;
}

function programPath(plist: Record<string, unknown>): string | undefined {
  if (typeof plist.Program === "string") return plist.Program;
  const args = plist.ProgramArguments;
  return Array.isArray(args) && typeof args[0] === "string" ? args[0] : undefined;
}

function evaluateProgram(program: ProgramFacts | undefined, command: string | undefined): CheckFinding {
  if (!command) return finding("program", "fail", "plist has no Program or ProgramArguments");
  if (!isAbsolute(command)) {
    return finding("program", "warn", `'${command}' is looked up by launchd at each launch, not pinned to a path`);
  }
  if (!program?.exists) return finding("program", "fail", `${tilde(command)} does not exist`);
  if (!program.executable) return finding("program", "fail", `${tilde(command)} is not executable`);
  if (WRAPPERS.has(command)) {
    return finding("program", "ok", `${command}: a wrapper; the interpreter is chosen inside it`);
  }
  if (SHIM.test(command)) {
    return finding("program", "warn", `${tilde(command)} is a version-manager shim; it runs whatever that manager selects`);
  }
  if (/\/Cellar\//.test(command)) {
    return finding("program", "warn", `${command} is a Cellar path; it disappears on the next brew upgrade`);
  }
  // A Homebrew prefix bin link follows whichever formula is linked today.
  const real = program.realpath ?? command;
  if (/^(\/opt\/homebrew|\/usr\/local)\/bin\//.test(command) && /\/Cellar\//.test(real)) {
    const stable = stableHomebrewExecutable(real);
    return finding(
      "program",
      "warn",
      `${command} follows whichever formula is linked (now ${real})` +
        (stable === real ? "" : `; the stable path is ${stable}`)
    );
  }
  // Name what actually runs, so it can be compared with what the app requires.
  return finding("program", "ok", real === command ? tilde(command) : `${tilde(command)} → ${tilde(real)}`);
}

/** Pure: what the gathered facts say about one service. */
export function evaluateService(facts: ServiceFacts): CheckFinding[] {
  const { entry, label } = facts;
  const findings: CheckFinding[] = [];

  // Registry
  if (facts.conflict) {
    findings.push(finding("registry", "fail", facts.conflict));
  } else if (entry.port === facts.hubPort) {
    findings.push(finding("registry", "fail", `port ${entry.port} is the hub's own port`));
  } else {
    findings.push(finding("registry", "ok", `port ${entry.port}, no conflicts`));
  }

  if (entry.path !== undefined && facts.entryPathReal === undefined) {
    findings.push(finding("path", "fail", `registry path ${entry.path} does not exist`));
  }

  // Plist
  const plist = facts.plist;
  if (!plist) {
    findings.push(
      finding(
        "plist",
        "fail",
        `no ${tilde(launchAgentPath(label))}, so it won't load at login` +
          (facts.loadedFrom ? ` (launchd loaded it from ${tilde(facts.loadedFrom)})` : "")
      )
    );
  } else if (plist.lintError) {
    findings.push(finding("plist", "fail", `${tilde(plist.path)}: ${plist.lintError}`));
  } else if (plist.symlinkTarget && !facts.loadedFrom && plist.value?.Label === label) {
    findings.push(finding("plist", "warn", `${tilde(plist.path)} is a symlink to ${tilde(plist.symlinkTarget)}`));
  } else if (plist.value && plist.value.Label !== label) {
    findings.push(finding("plist", "fail", `${tilde(plist.path)} has Label ${JSON.stringify(plist.value.Label ?? null)}, not ${label}`));
  } else if (facts.loadedFrom) {
    findings.push(finding("plist", "fail", `launchd loaded ${label} from ${tilde(facts.loadedFrom)}, not ${tilde(plist.path)}`));
  } else {
    findings.push(finding("plist", "ok", tilde(plist.path)));
  }

  const value = plist?.value;
  if (value) {
    findings.push(evaluateProgram(facts.program, programPath(value)));

    const env = isObject(value.EnvironmentVariables) ? value.EnvironmentVariables : {};
    if (env.PORT === undefined) {
      findings.push(finding("port-env", "warn", "plist does not set PORT; the app takes its port from somewhere else"));
    } else if (String(env.PORT) !== String(entry.port)) {
      findings.push(finding("port-env", "fail", `plist sets PORT=${env.PORT}, registry says ${entry.port}`));
    } else {
      findings.push(finding("port-env", "ok", `PORT=${env.PORT}`));
    }

    if (typeof value.WorkingDirectory !== "string") {
      findings.push(finding("workdir", "warn", "plist has no WorkingDirectory"));
    } else if (!facts.workingDirectoryExists) {
      findings.push(finding("workdir", "fail", `${tilde(value.WorkingDirectory)} does not exist`));
    } else if (facts.entryPathReal && facts.workingDirectoryReal !== facts.entryPathReal) {
      findings.push(finding("workdir", "warn", `${tilde(value.WorkingDirectory)} differs from the registry path ${tilde(facts.entryPathReal)}`));
    } else {
      findings.push(finding("workdir", "ok", tilde(value.WorkingDirectory)));
    }

    // launchd.plist(5): KeepAlive's SuccessfulExit implies RunAtLoad. Other
    // conditional KeepAlive keys don't start the job at login.
    const keepAlive = value.KeepAlive;
    const atLogin =
      value.RunAtLoad === true ||
      keepAlive === true ||
      (isObject(keepAlive) && typeof keepAlive.SuccessfulExit === "boolean");
    findings.push(
      atLogin
        ? finding("at-login", "ok", value.RunAtLoad === true ? "RunAtLoad" : "KeepAlive")
        : finding("at-login", "fail", "neither RunAtLoad nor a KeepAlive that implies it: it won't start at login")
    );

    findings.push(
      typeof value.StandardErrorPath === "string"
        ? finding("logs", "ok", tilde(value.StandardErrorPath))
        : finding("logs", "warn", "plist does not capture stderr")
    );
  }

  // launchd
  const job = facts.job;
  if (!job.loaded) {
    findings.push(finding("launchd", "fail", `${label} is not loaded`));
  } else if (job.state !== "running") {
    findings.push(
      finding("launchd", "fail", `${label} is ${job.state ?? "in an unknown state"}${job.lastExit ? `, last exit ${job.lastExit}` : ""}`)
    );
  } else {
    // A past restart is history, not a loop; a loop shows up as not running.
    const runs = (job.runs ?? 1) > 1 ? `; started ${job.runs} times since load` : "";
    findings.push(finding("launchd", "ok", `running, pid ${job.pid}${runs}`));
  }

  // Listener
  if (facts.listeners.length === 0) {
    findings.push(
      finding(
        "listener",
        "fail",
        `nothing is listening on port ${entry.port}` +
          (job.loaded && job.state === "running"
            ? ` (the job is running, pid ${job.pid}; if it just started it may still be starting up, so wait and check again)`
            : "")
      )
    );
  } else {
    const foreign = facts.listeners.find((listener) => listener.ownerLabel !== label);
    if (!foreign) {
      findings.push(finding("listener", "ok", `port ${entry.port} is held by ${label} (pid ${facts.listeners.map((l) => l.pid).join(", ")})`));
    } else if (foreign.ownerLabel) {
      findings.push(finding("listener", "fail", `port ${entry.port} is held by ${foreign.ownerLabel} (pid ${foreign.pid}), not ${label}`));
    } else {
      findings.push(finding("listener", "fail", `port ${entry.port} is held by pid ${foreign.pid}, which no launchd job started`));
    }
  }

  // Health
  if (!entry.health) {
    findings.push(finding("health", "fail", "registry entry has no health route, so nothing shows the app works"));
  } else if (facts.health) {
    const { status, error, ms } = facts.health;
    if (status !== undefined && status >= 200 && status < 300) {
      findings.push(finding("health", "ok", `${entry.health} → ${status} in ${ms}ms`));
    } else {
      findings.push(finding("health", "fail", `${entry.health} → ${status ?? error ?? "no response"}`));
    }
  }

  return findings;
}

export function evaluateProject(
  project: Project,
  conflict: string | undefined,
  pathExists: boolean | undefined
): CheckFinding[] {
  const findings = [
    conflict
      ? finding("registry", "fail", conflict)
      : finding("registry", "ok", project.port === undefined ? "no port" : `port ${project.port}, no conflicts`),
  ];
  if (project.path !== undefined) {
    findings.push(
      pathExists
        ? finding("path", "ok", project.path)
        : finding("path", "fail", `${project.path} does not exist`)
    );
  }
  return findings;
}

// --- Gathering facts (I/O) ---

async function run(command: string, args: string[]): Promise<{ stdout: string; code: number; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(command, args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
    return { stdout, stderr, code: 0 };
  } catch (error) {
    const failed = error as { stdout?: string; stderr?: string; code?: number };
    return { stdout: failed.stdout ?? "", stderr: failed.stderr ?? "", code: typeof failed.code === "number" ? failed.code : 1 };
  }
}

/** pid → label for every running job in this user's launchd domain. */
async function launchdPids(): Promise<Map<number, string>> {
  const { stdout } = await run("/bin/launchctl", ["list"]);
  const pids = new Map<number, string>();
  for (const line of stdout.split("\n").slice(1)) {
    const [pid, , label] = line.split("\t");
    if (label && /^\d+$/.test(pid ?? "")) pids.set(Number(pid), label);
  }
  return pids;
}

async function parentPids(): Promise<Map<number, number>> {
  const { stdout } = await run("/bin/ps", ["-axo", "pid=,ppid="]);
  const parents = new Map<number, number>();
  for (const line of stdout.split("\n")) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (pid) parents.set(pid, ppid);
  }
  return parents;
}

export function owningLabel(
  pid: number,
  jobs: Map<number, string>,
  parents: Map<number, number>
): string | undefined {
  for (let current: number | undefined = pid; current && current > 1; current = parents.get(current)) {
    const label = jobs.get(current);
    if (label) return label;
  }
  return undefined;
}

async function listenerPids(port: number): Promise<number[]> {
  const { stdout } = await run("/usr/sbin/lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"]);
  return [...new Set(stdout.split("\n").filter(Boolean).map(Number))];
}

function printField(detail: string, name: string): string | undefined {
  return detail.match(new RegExp(`^\\s*${name} = (.+)$`, "m"))?.[1]?.trim();
}

async function jobFacts(label: string): Promise<{ job: JobFacts; plistPath?: string }> {
  if (process.getuid === undefined) throw new Error("check requires a Unix user id");
  const result = await run("/bin/launchctl", ["print", `gui/${process.getuid()}/${label}`]);
  if (result.code !== 0) {
    if (isLaunchAgentNotFoundError(result)) return { job: { loaded: false } };
    throw new Error(`Unable to inspect ${label}: ${result.stderr.trim() || result.stdout.trim()}`);
  }
  const detail = result.stdout;
  const pid = printField(detail, "pid");
  const runs = printField(detail, "runs");
  return {
    job: {
      loaded: true,
      state: printField(detail, "state"),
      ...(pid ? { pid: Number(pid) } : {}),
      ...(runs ? { runs: Number(runs) } : {}),
      lastExit: printField(detail, "last exit code") ?? printField(detail, "last terminating signal"),
    },
    plistPath: printField(detail, "path"),
  };
}

async function plistFacts(path: string): Promise<PlistFacts | undefined> {
  const stats = await lstat(path).catch(() => undefined);
  if (!stats) return undefined;
  const symlinkTarget = stats.isSymbolicLink()
    ? resolve(join(path, ".."), await readlink(path))
    : undefined;
  if (symlinkTarget && !(await access(path).then(() => true, () => false))) {
    return { path, symlinkTarget, lintError: `symlink to ${tilde(symlinkTarget)}, which does not exist` };
  }
  const lint = await run("/usr/bin/plutil", ["-lint", path]);
  if (lint.code !== 0) {
    return { path, symlinkTarget, lintError: (lint.stdout || lint.stderr).trim() };
  }
  const json = await run("/usr/bin/plutil", ["-convert", "json", "-o", "-", path]);
  let value: Record<string, unknown> | undefined;
  try {
    value = JSON.parse(json.stdout);
  } catch {
    return { path, symlinkTarget, lintError: "cannot be read as JSON (plutil -convert json failed)" };
  }
  return { path, ...(symlinkTarget ? { symlinkTarget } : {}), value };
}

async function programFacts(path: string): Promise<ProgramFacts> {
  const exists = await access(path, constants.F_OK).then(() => true, () => false);
  const executable = exists && (await access(path, constants.X_OK).then(() => true, () => false));
  const real = exists ? await realpath(path).catch(() => undefined) : undefined;
  return { path, exists, executable, ...(real ? { realpath: real } : {}) };
}

/** The last lines of a log, reading only its end: logs can be large. */
async function stderrTail(path: unknown): Promise<string | undefined> {
  if (typeof path !== "string") return undefined;
  const file = await open(path, "r").catch(() => undefined);
  if (!file) return undefined;
  // Diagnostics are optional: an unreadable log never takes the findings down.
  let text: string;
  try {
    const { size } = await file.stat();
    const length = Math.min(size, STDERR_TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    await file.read(buffer, 0, length, size - length);
    text = buffer.toString("utf8");
  } catch {
    return undefined;
  } finally {
    await file.close().catch(() => undefined);
  }
  if (!text) return undefined;
  return text.trimEnd().split("\n").slice(-STDERR_TAIL_LINES).join("\n");
}

/** Whether launchd's loaded path is a different file from the LaunchAgents one. */
async function differentFile(loaded: string | undefined, saved: string | undefined): Promise<boolean> {
  if (!loaded) return false;
  if (!saved) return true;
  const [a, b] = await Promise.all([realOrUndefined(loaded), realOrUndefined(saved)]);
  return (a ?? loaded) !== (b ?? saved);
}

async function realOrUndefined(path: string | undefined): Promise<string | undefined> {
  return path ? realpath(path).catch(() => undefined) : undefined;
}

export interface CheckOptions {
  registryPath: string;
  hubPort: number;
  /** Check one entry; otherwise every service and project. */
  key?: string;
  home?: string;
}

export async function checkInstallation(options: CheckOptions): Promise<CheckResult[]> {
  if (process.platform !== "darwin") throw new Error("check is only available on macOS");
  const home = options.home ?? process.env.HOME ?? homedir();
  // A missing registry is an empty one, as everywhere else.
  const loaded = await loadRegistry(options.registryPath);
  if (loaded.status === "missing") {
    if (options.key === undefined) return [];
    throw new Error(`'${options.key}' is not in the registry ${options.registryPath} (it doesn't exist yet)`);
  }
  if (loaded.status === "error") {
    throw new Error(`Registry ${options.registryPath} is invalid: ${loaded.reason}`);
  }
  const raw = JSON.parse(await readFile(options.registryPath, "utf8")) as Record<string, unknown>;

  let services = loaded.services;
  let projects = loaded.projects;
  if (options.key !== undefined) {
    services = services.filter((service) => service.key === options.key);
    projects = projects.filter((project) => project.key === options.key);
    if (services.length === 0 && projects.length === 0) {
      throw new Error(`'${options.key}' is not in the registry ${options.registryPath}`);
    }
  }

  const [jobs, parents] = await Promise.all([launchdPids(), parentPids()]);

  const serviceResults = services.map(async (entry): Promise<CheckResult> => {
    const key = entry.key as string;
    const pids = await listenerPids(entry.port);
    const listeners = pids.map((pid) => ({ pid, ownerLabel: owningLabel(pid, jobs, parents) }));

    // The entry's declared label, else the standard one. Never the job that
    // happens to hold the port: that would make the listener check circular.
    const label = typeof entry.label === "string" ? entry.label : serviceLaunchdLabel(key);

    const { job, plistPath } = await jobFacts(label);
    // Only ~/Library/LaunchAgents loads at login; a job loaded from elsewhere is named, not inspected.
    const plist = await plistFacts(launchAgentPath(label, home));
    const command = plist?.value ? programPath(plist.value) : undefined;
    const workingDirectory = plist?.value?.WorkingDirectory;
    const workingDirectoryReal =
      typeof workingDirectory === "string" ? await realOrUndefined(workingDirectory) : undefined;

    const facts: ServiceFacts = {
      key,
      entry,
      conflict: portConflict(raw, entry.port, { section: "services", id: key }),
      hubPort: options.hubPort,
      label,
      ...(plist ? { plist } : {}),
      ...((await differentFile(plistPath, plist?.path)) ? { loadedFrom: plistPath } : {}),
      ...(command && isAbsolute(command) ? { program: await programFacts(command) } : {}),
      workingDirectoryExists: workingDirectoryReal !== undefined,
      ...(workingDirectoryReal ? { workingDirectoryReal } : {}),
      ...(typeof entry.path === "string"
        ? { entryPathReal: await realOrUndefined(expandHome(entry.path, home)) }
        : {}),
      job,
      listeners,
      ...(entry.health ? { health: await probeHealth(entry.port, entry.health) } : {}),
    };
    const findings = evaluateService(facts);
    const failed = findings.some((item) => item.level === "fail");
    const tail = failed ? await stderrTail(plist?.value?.StandardErrorPath) : undefined;
    return {
      key,
      section: "services",
      port: entry.port,
      label,
      findings,
      ...(tail ? { stderrTail: tail } : {}),
    };
  });

  const projectResults = projects.map(async (project): Promise<CheckResult> => {
    const key = project.key as string;
    const conflict =
      project.port === undefined
        ? undefined
        : portConflict(raw, project.port, { section: "projects", id: key });
    const pathExists =
      project.path === undefined
        ? undefined
        : await access(expandHome(project.path, home)).then(() => true, () => false);
    return {
      key,
      section: "projects",
      ...(project.port === undefined ? {} : { port: project.port }),
      findings: evaluateProject(project, conflict, pathExists),
    };
  });

  return Promise.all([...serviceResults, ...projectResults]);
}

export function resultLevel(result: CheckResult): CheckLevel {
  if (result.findings.some((item) => item.level === "fail")) return "fail";
  if (result.findings.some((item) => item.level === "warn")) return "warn";
  return "ok";
}

const LEVEL_TEXT: Record<CheckLevel, string> = { ok: "ok  ", warn: "warn", fail: "FAIL" };

/** One entry in full, or for a sweep only what needs attention. */
export function formatResults(results: CheckResult[], verbose: boolean): string {
  const lines: string[] = [];
  for (const result of results) {
    const level = resultLevel(result);
    const where = [
      result.port === undefined ? undefined : `:${result.port}`,
      result.label,
      result.section === "projects" ? "(project)" : undefined,
    ].filter(Boolean);
    lines.push(`${LEVEL_TEXT[level]}  ${result.key}  ${where.join("  ")}`);
    for (const item of result.findings) {
      if (!verbose && item.level === "ok") continue;
      lines.push(`        ${LEVEL_TEXT[item.level]}  ${item.check.padEnd(9)} ${item.detail}`);
    }
    if (result.stderrTail) {
      lines.push("        stderr (last lines):");
      for (const line of result.stderrTail.split("\n")) lines.push(`          ${line}`);
    }
  }
  if (results.length > 1) {
    const count = (level: CheckLevel) => results.filter((result) => resultLevel(result) === level).length;
    lines.push("");
    lines.push(`${results.length} checked: ${count("ok")} ok, ${count("warn")} warn, ${count("fail")} fail`);
  }
  return lines.join("\n");
}
