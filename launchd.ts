import { execFile } from "node:child_process";
import { constants, existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import {
  access,
  lstat,
  mkdir,
  readFile,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { connect } from "node:net";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type { ServiceHubConfig } from "./config.js";

const execFileAsync = promisify(execFile);

export function escapePlistValue(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

const xml = escapePlistValue;

/** An application's job is com.<user>.<key>, unless its registry entry names another label. */
export function serviceLaunchdLabel(id: string, username = userInfo().username): string {
  const user = username.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(user)) {
    throw new Error(`Cannot derive a launchd label from username '${username}'`);
  }
  return `com.${user}.${id}`;
}

export function launchAgentPath(
  label: string,
  home = homedir()
): string {
  return join(home, "Library", "LaunchAgents", `${label}.plist`);
}

/** Prefer Homebrew's versioned opt path over a Cellar keg that will vanish on upgrade. */
export function stableHomebrewPath(
  targetPath: string,
  pathExists: (path: string) => boolean = existsSync
): string {
  const homebrewCellar = targetPath.match(
    /^(.*)\/Cellar\/([^/]+)\/[^/]+\/(.+)$/
  );
  if (!homebrewCellar) return targetPath;
  const candidate = join(
    homebrewCellar[1],
    "opt",
    homebrewCellar[2],
    homebrewCellar[3]
  );
  return pathExists(candidate) ? candidate : targetPath;
}

export function stableHomebrewExecutable(
  binaryPath: string,
  pathExists: (path: string) => boolean = existsSync
): string {
  return stableHomebrewPath(binaryPath, pathExists);
}

export function stableNodeExecutable(
  nodePath = process.execPath,
  pathExists: (path: string) => boolean = existsSync
): string {
  return stableHomebrewPath(nodePath, pathExists);
}

export function renderLaunchAgentPlist(
  config: ServiceHubConfig,
  nodePath: string,
  cliPath: string
): string {
  const stdoutPath = join(config.logDir, "server.stdout.log");
  const stderrPath = join(config.logDir, "server.stderr.log");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>${xml(config.launchdLabel)}</string>

    <key>ProgramArguments</key>
    <array>
        <string>${xml(nodePath)}</string>
        <string>${xml(cliPath)}</string>
        <string>serve</string>
    </array>

    <key>EnvironmentVariables</key>
    <dict>
        <key>NODE_ENV</key>
        <string>production</string>
        <key>SERVICE_HUB_CONFIG</key>
        <string>${xml(config.configPath)}</string>
    </dict>

    <key>KeepAlive</key>
    <true/>
    <key>RunAtLoad</key>
    <true/>

    <key>StandardOutPath</key>
    <string>${xml(stdoutPath)}</string>
    <key>StandardErrorPath</key>
    <string>${xml(stderrPath)}</string>
</dict>
</plist>
`;
}

async function ensureConfigFile(config: ServiceHubConfig): Promise<void> {
  try {
    await access(config.configPath, constants.F_OK);
    return;
  } catch {
    // First install writes the resolved settings so launchd does not depend on shell env.
  }
  await mkdir(dirname(config.configPath), { recursive: true });
  const file = {
    host: config.host,
    port: config.port,
    registryPath: config.registryPath,
    ...(config.notesPath ? { notesPath: config.notesPath } : {}),
    ...(config.webhookUrl ? { webhookUrl: config.webhookUrl } : {}),
    ...(config.webhookSenderKey
      ? { webhookSenderKey: config.webhookSenderKey }
      : {}),
    notifySkipKeys: config.notifySkipKeys,
    stateDir: config.stateDir,
    logDir: config.logDir,
  };
  await writeFile(config.configPath, `${JSON.stringify(file, null, 2)}\n`, {
    encoding: "utf8",
    flag: "wx",
    mode: 0o600,
  }).catch((error) => {
    // Another writer won the race; its file is the config now.
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  });
}

/** True when something already accepts TCP connections on host:port. */
export function portInUse(
  host: string,
  port: number,
  timeoutMs = 1_000
): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const finish = (inUse: boolean) => {
      socket.destroy();
      resolve(inUse);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

function guiDomain(): string {
  if (process.getuid === undefined) {
    throw new Error("launchd service commands require a Unix user id");
  }
  return `gui/${process.getuid()}`;
}

function domainTarget(label: string): string {
  return `${guiDomain()}/${label}`;
}

async function launchctl(
  args: string[]
): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync("/bin/launchctl", args, { encoding: "utf8" });
}

export function isLaunchAgentNotFoundError(error: unknown): boolean {
  const candidate = error as {
    stdout?: string;
    stderr?: string;
    message?: string;
  };
  const detail = [candidate.stdout, candidate.stderr, candidate.message]
    .filter((value): value is string => typeof value === "string")
    .join("\n");
  return /Could not find service|service not found/i.test(detail);
}

export async function launchAgentStatus(
  config: ServiceHubConfig
): Promise<{ loaded: boolean; detail?: string }> {
  if (process.platform !== "darwin") {
    return { loaded: false, detail: "launchd is only available on macOS" };
  }
  try {
    const { stdout } = await launchctl(["print", domainTarget(config.launchdLabel)]);
    return { loaded: true, detail: stdout.trim() };
  } catch (error) {
    if (isLaunchAgentNotFoundError(error)) return { loaded: false };
    throw new Error(
      `Unable to inspect ${config.launchdLabel}: ${(error as Error).message}`
    );
  }
}

export async function waitForStatusUnloaded(
  label: string,
  status: () => Promise<{ loaded: boolean }>,
  options: {
    timeoutMs?: number;
    pollMs?: number;
    sleep?: (milliseconds: number) => Promise<void>;
  } = {}
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 5_000;
  const pollMs = options.pollMs ?? 50;
  const sleep =
    options.sleep ??
    ((milliseconds: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
  const attempts = Math.max(1, Math.ceil(timeoutMs / pollMs));

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (!(await status()).loaded) return;
    if (attempt + 1 < attempts) await sleep(pollMs);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label} to unload`);
}

export async function waitForLaunchAgentUnloaded(
  config: ServiceHubConfig,
  options: {
    timeoutMs?: number;
    pollMs?: number;
    status?: typeof launchAgentStatus;
    sleep?: (milliseconds: number) => Promise<void>;
  } = {}
): Promise<void> {
  const status = options.status ?? launchAgentStatus;
  await waitForStatusUnloaded(
    config.launchdLabel,
    async () => status(config),
    options
  );
}

export async function installLaunchAgent(
  config: ServiceHubConfig,
  cliPath: string,
  replace = false
): Promise<{ plistPath: string; unchanged: boolean }> {
  if (process.platform !== "darwin") {
    throw new Error("service install is only available on macOS");
  }

  await Promise.all([
    mkdir(config.stateDir, { recursive: true }),
    mkdir(config.logDir, { recursive: true }),
    mkdir(join(homedir(), "Library", "LaunchAgents"), { recursive: true }),
    ensureConfigFile(config),
  ]);

  const alreadyInUse = `${config.host}:${config.port} is already in use. Stop the process or launchd job ` +
    `listening there before running service install, or set a different port in ${config.configPath}.`;
  const status = await launchAgentStatus(config);
  const wasLoaded = status.loaded;
  const plistPath = launchAgentPath(config.launchdLabel);
  const rendered = renderLaunchAgentPlist(
    config,
    stableNodeExecutable(),
    stableHomebrewPath(cliPath)
  );
  const existing = await lstat(plistPath).catch(() => undefined);
  const identical =
    existing?.isFile() === true && (await readFile(plistPath, "utf8")) === rendered;
  if (identical && wasLoaded && /^\s*state = running$/m.test(status.detail ?? "")) {
    return { plistPath, unchanged: true };
  }
  if (existing && !identical && !replace) {
    throw new Error(
      `${plistPath} already exists${existing.isSymbolicLink() ? " (a symlink)" : ""} and differs ` +
        "from what service install would write. Compare it with `service-hub service plist`; " +
        "rerun with --replace to replace it."
    );
  }
  if (!wasLoaded && (await portInUse(config.host, config.port))) {
    throw new Error(alreadyInUse);
  }

  const temporaryPath = `${plistPath}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporaryPath, rendered, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o644,
    });
    await execFileAsync("/usr/bin/plutil", ["-lint", temporaryPath]);
    if (wasLoaded) {
      await launchctl(["bootout", domainTarget(config.launchdLabel)]);
      await waitForLaunchAgentUnloaded(config);
    }
    // A loaded job may not actually own the port (a stranger took it and the
    // job is crash-looping); refuse rather than install another crash loop.
    if (await portInUse(config.host, config.port)) {
      throw new Error(alreadyInUse);
    }
    await rename(temporaryPath, plistPath);
  } catch (error) {
    await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
  // If this fails the plist is on disk and the job is not loaded; the error says why.
  // Fix the cause and rerun `service install`.
  await launchctl(["bootstrap", guiDomain(), plistPath]);
  return { plistPath, unchanged: false };
}

export async function uninstallLaunchAgent(
  config: ServiceHubConfig
): Promise<string> {
  if (process.platform !== "darwin") {
    throw new Error("service uninstall is only available on macOS");
  }
  const plistPath = launchAgentPath(config.launchdLabel);
  if ((await launchAgentStatus(config)).loaded) {
    await launchctl(["bootout", domainTarget(config.launchdLabel)]);
    await waitForLaunchAgentUnloaded(config);
  }
  await unlink(plistPath).catch((error) => {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  });
  return plistPath;
}
