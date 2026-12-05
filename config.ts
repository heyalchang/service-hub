import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

export const PUBLIC_LAUNCHD_LABEL = "io.github.heyalchang.service-hub";
export const DEFAULT_NOTIFY_SKIP_KEYS: string[] = [];

export interface ServiceHubConfigFile {
  host?: string;
  port?: number;
  registryPath?: string;
  notesPath?: string;
  stateDir?: string;
  logDir?: string;
  webhookUrl?: string;
  webhookSenderKey?: string;
  notifySkipKeys?: string[];
}

export interface ServiceHubConfig {
  configPath: string;
  host: string;
  port: number;
  registryPath: string;
  notesPath?: string;
  stateDir: string;
  logDir: string;
  launchdLabel: string;
  webhookUrl?: string;
  webhookSenderKey?: string;
  notifySkipKeys: string[];
}

function homeFor(env: NodeJS.ProcessEnv): string {
  return env.HOME || homedir();
}

function expandPath(value: string, home: string, baseDir: string): string {
  const expanded =
    value === "~" ? home : value.startsWith("~/") ? join(home, value.slice(2)) : value;
  return isAbsolute(expanded) ? expanded : resolve(baseDir, expanded);
}

function optionalString(value: unknown, name: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${name} must be a non-empty string`);
  }
  return value;
}

function optionalKeyList(value: unknown, name: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw new Error(`${name} must be an array of registry keys`);
  }
  return value.map((entry, index) => {
    if (typeof entry !== "string" || entry.trim() === "") {
      throw new Error(`${name}[${index}] must be a non-empty string`);
    }
    return entry.trim();
  });
}

function optionalHttpUrl(value: unknown, name: string): string | undefined {
  const text = optionalString(value, name);
  if (text === undefined) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    throw new Error(`${name} must be an http(s) URL`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`${name} must be an http(s) URL`);
  }
  return text;
}

function portNumber(value: unknown, name: string): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65_535) {
    throw new Error(`${name} must be an integer from 1 to 65535`);
  }
  return parsed;
}

export function serviceHubConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  const home = homeFor(env);
  const configuredPath = env.SERVICE_HUB_CONFIG?.trim();
  return expandPath(
    configuredPath || join(home, ".config", "service-hub", "config.json"),
    home,
    process.cwd()
  );
}

export function readServiceHubConfigFile(
  path: string
): ServiceHubConfigFile {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Invalid JSON in ${path}: ${(error as Error).message}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Service Hub config must be a JSON object: ${path}`);
  }
  return parsed as ServiceHubConfigFile;
}

export function resolveServiceHubConfig(
  env: NodeJS.ProcessEnv = process.env,
  configPathOption?: string
): ServiceHubConfig {
  const home = homeFor(env);
  const configPath = configPathOption
    ? expandPath(configPathOption, home, process.cwd())
    : serviceHubConfigPath(env);
  const file = readServiceHubConfigFile(configPath);
  const configDir = dirname(configPath);

  const host =
    optionalString(file.host, "host") ?? "127.0.0.1";
  const port = portNumber(file.port ?? 9100, "port");
  const registryValue =
    optionalString(file.registryPath, "registryPath") ??
    join(home, ".config", "service-hub", "registry.json");
  const notesValue = optionalString(file.notesPath, "notesPath");
  const stateValue =
    optionalString(file.stateDir, "stateDir") ??
    join(home, ".local", "state", "service-hub");
  const stateDir = expandPath(stateValue, home, configDir);
  const logValue =
    optionalString(file.logDir, "logDir") ??
    (process.platform === "darwin"
      ? join(home, "Library", "Logs", "service-hub")
      : join(stateDir, "logs"));
  // The file is the only source; SERVICE_HUB_CONFIG selects it. Env knobs
  // would work in a shell and be silently ignored under the LaunchAgent.
  const webhookUrl = optionalHttpUrl(file.webhookUrl, "webhookUrl");
  const webhookSenderKey = optionalString(
    file.webhookSenderKey,
    "webhookSenderKey"
  );
  const notifySkipKeys =
    optionalKeyList(file.notifySkipKeys, "notifySkipKeys") ??
    [...DEFAULT_NOTIFY_SKIP_KEYS];

  return {
    configPath,
    host,
    port,
    registryPath: expandPath(registryValue, home, configDir),
    notesPath: notesValue
      ? expandPath(notesValue, home, configDir)
      : undefined,
    stateDir,
    logDir: expandPath(logValue, home, configDir),
    launchdLabel: PUBLIC_LAUNCHD_LABEL,
    webhookUrl,
    webhookSenderKey,
    notifySkipKeys,
  };
}
