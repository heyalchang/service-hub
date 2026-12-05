import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
export const PUBLIC_LAUNCHD_LABEL = "io.github.heyalchang.service-hub";
export const DEFAULT_NOTIFY_SKIP_KEYS = [];
function homeFor(env) {
    return env.HOME || homedir();
}
function expandPath(value, home, baseDir) {
    const expanded = value === "~" ? home : value.startsWith("~/") ? join(home, value.slice(2)) : value;
    return isAbsolute(expanded) ? expanded : resolve(baseDir, expanded);
}
function optionalString(value, name) {
    if (value === undefined)
        return undefined;
    if (typeof value !== "string" || value.trim() === "") {
        throw new Error(`${name} must be a non-empty string`);
    }
    return value;
}
function optionalKeyList(value, name) {
    if (value === undefined)
        return undefined;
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
function optionalHttpUrl(value, name) {
    const text = optionalString(value, name);
    if (text === undefined)
        return undefined;
    let parsed;
    try {
        parsed = new URL(text);
    }
    catch {
        throw new Error(`${name} must be an http(s) URL`);
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error(`${name} must be an http(s) URL`);
    }
    return text;
}
function portNumber(value, name) {
    const parsed = typeof value === "number" ? value : Number(value);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65_535) {
        throw new Error(`${name} must be an integer from 1 to 65535`);
    }
    return parsed;
}
export function serviceHubConfigPath(env = process.env) {
    const home = homeFor(env);
    const configuredPath = env.SERVICE_HUB_CONFIG?.trim();
    return expandPath(configuredPath || join(home, ".config", "service-hub", "config.json"), home, process.cwd());
}
export function readServiceHubConfigFile(path) {
    let raw;
    try {
        raw = readFileSync(path, "utf8");
    }
    catch (error) {
        if (error.code === "ENOENT")
            return {};
        throw error;
    }
    let parsed;
    try {
        parsed = JSON.parse(raw);
    }
    catch (error) {
        throw new Error(`Invalid JSON in ${path}: ${error.message}`);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error(`Service Hub config must be a JSON object: ${path}`);
    }
    return parsed;
}
export function resolveServiceHubConfig(env = process.env, configPathOption) {
    const home = homeFor(env);
    const configPath = configPathOption
        ? expandPath(configPathOption, home, process.cwd())
        : serviceHubConfigPath(env);
    const file = readServiceHubConfigFile(configPath);
    const configDir = dirname(configPath);
    const host = optionalString(file.host, "host") ?? "127.0.0.1";
    const port = portNumber(file.port ?? 9100, "port");
    const registryValue = optionalString(file.registryPath, "registryPath") ??
        join(home, ".config", "service-hub", "registry.json");
    const notesValue = optionalString(file.notesPath, "notesPath");
    const stateValue = optionalString(file.stateDir, "stateDir") ??
        join(home, ".local", "state", "service-hub");
    const stateDir = expandPath(stateValue, home, configDir);
    const logValue = optionalString(file.logDir, "logDir") ??
        (process.platform === "darwin"
            ? join(home, "Library", "Logs", "service-hub")
            : join(stateDir, "logs"));
    // The file is the only source; SERVICE_HUB_CONFIG selects it. Env knobs
    // would work in a shell and be silently ignored under the LaunchAgent.
    const webhookUrl = optionalHttpUrl(file.webhookUrl, "webhookUrl");
    const webhookSenderKey = optionalString(file.webhookSenderKey, "webhookSenderKey");
    const notifySkipKeys = optionalKeyList(file.notifySkipKeys, "notifySkipKeys") ??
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
//# sourceMappingURL=config.js.map