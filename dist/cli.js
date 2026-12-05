#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { checkInstallation, formatResults, resultLevel } from "./check.js";
import { resolveServiceHubConfig } from "./config.js";
import { installLaunchAgent, launchAgentPath, launchAgentStatus, renderLaunchAgentPlist, stableHomebrewPath, stableNodeExecutable, uninstallLaunchAgent, } from "./launchd.js";
import { startServer } from "./index.js";
import { register, unregister } from "./registry.js";
import { formatSkillInstallLines, installBundledSkills } from "./skills.js";
const HELP = `service-hub — local service registry dashboard

Usage:
  service-hub serve
  service-hub config show
  service-hub service install [--replace] [--no-skills]|status|uninstall|plist
  service-hub register --id <id> [--name <name>] [--path <dir>] [--health <route>] [options]
  service-hub register --project --id <id> [--name <name>] [options]
  service-hub unregister --id <id>
  service-hub check [<id>] [--json]

Global:
  --version             Print the package version
  --config <path>       Config file (default ~/.config/service-hub/config.json)

Register:
  A new service needs --name, --path and --health, and gets the first free port
  in the registry range unless --port is given. An existing entry changes only in
  the fields passed; its port stays unless --port is given. Repeating a command
  changes nothing.
  --port <number>       Use this port
  --description <text>  One line for the dashboard
  --url <url>           Dashboard link (default http://localhost:<port>/)
  --category <name>     Dashboard group
  --label <label>       The launchd job, when it isn't com.<user>.<id>
  --project             A non-daemon entry (CLI, library, dev server); needs only --name
  --json                Print {id, created, changed, entry}; entry is what was saved

Check:
  Reads what is installed (registry entry, the plist in ~/Library/LaunchAgents,
  the job, the process holding the port, the health route) and reports whether
  they agree. Changes nothing. Exits 1 if anything fails. Without <id>, checks
  every entry.
  --json                Print the findings as JSON
`;
function takeOption(args, name) {
    const equalsPrefix = `${name}=`;
    const equalsIndex = args.findIndex((arg) => arg.startsWith(equalsPrefix));
    if (equalsIndex !== -1) {
        const [value] = args.splice(equalsIndex, 1);
        return value.slice(equalsPrefix.length);
    }
    const index = args.indexOf(name);
    if (index === -1)
        return undefined;
    if (index === args.length - 1 || args[index + 1].startsWith("--")) {
        throw new Error(`${name} requires a value`);
    }
    const [, value] = args.splice(index, 2);
    return value;
}
function takeFlag(args, name) {
    const index = args.indexOf(name);
    if (index === -1)
        return false;
    args.splice(index, 1);
    return true;
}
function requireOption(value, name) {
    if (!value)
        throw new Error(`${name} is required`);
    return value;
}
function rejectUnknown(args) {
    const unknown = args.filter((arg) => arg.startsWith("--"));
    if (unknown.length > 0)
        throw new Error(`Unknown option: ${unknown[0]}`);
}
export async function runCli(input = process.argv.slice(2)) {
    const args = [...input];
    // `-h` is only help in first position so it can still be an option value; `--help` is unambiguous.
    if (args[0] === "-h" || takeFlag(args, "--help")) {
        console.log(HELP);
        return;
    }
    // Expanded (~, relative-to-cwd) inside resolveServiceHubConfig.
    const configPath = takeOption(args, "--config");
    if (args[0] === "--version") {
        const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url.replace(/\/dist\/[^/]+$/, "/")), "utf8"));
        console.log(version);
        return;
    }
    const command = args.shift() ?? "serve";
    if (command === "serve") {
        rejectUnknown(args);
        if (args.length > 0)
            throw new Error(`Unexpected argument: ${args[0]}`);
        startServer(resolveServiceHubConfig(process.env, configPath));
        return;
    }
    if (command === "config") {
        const action = args.shift();
        if (action !== "show")
            throw new Error("Usage: service-hub config show");
        rejectUnknown(args);
        if (args.length > 0)
            throw new Error(`Unexpected argument: ${args[0]}`);
        const config = resolveServiceHubConfig(process.env, configPath);
        console.log(JSON.stringify({
            ...config,
            ...(config.webhookSenderKey ? { webhookSenderKey: "<set>" } : {}),
        }, null, 2));
        return;
    }
    if (command === "service") {
        const action = args.shift();
        const replace = action === "install" && takeFlag(args, "--replace");
        const noSkills = action === "install" && takeFlag(args, "--no-skills");
        rejectUnknown(args);
        if (args.length > 0)
            throw new Error(`Unexpected argument: ${args[0]}`);
        const config = resolveServiceHubConfig(process.env, configPath);
        if (action === "install") {
            const cliPath = fileURLToPath(import.meta.url);
            const { plistPath, unchanged } = await installLaunchAgent(config, cliPath, replace);
            console.log(`${unchanged ? "already installed, unchanged:" : "installed and started"} ${config.launchdLabel}`);
            console.log(plistPath);
            if (!noSkills) {
                const outcome = await installBundledSkills({ cliPath });
                for (const line of formatSkillInstallLines(outcome)) {
                    console.log(line);
                }
            }
            return;
        }
        if (action === "status") {
            const status = await launchAgentStatus(config);
            console.log(`${config.launchdLabel}: ${status.loaded ? "loaded" : "not loaded"}`);
            console.log(launchAgentPath(config.launchdLabel));
            return;
        }
        if (action === "uninstall") {
            const plistPath = await uninstallLaunchAgent(config);
            console.log(`stopped and removed ${config.launchdLabel}`);
            console.log(plistPath);
            return;
        }
        if (action === "plist") {
            // The plist already ends in a newline; print it byte-for-byte so it diffs
            // cleanly against the installed file.
            process.stdout.write(renderLaunchAgentPlist(config, stableNodeExecutable(), stableHomebrewPath(fileURLToPath(import.meta.url))));
            return;
        }
        throw new Error("Usage: service-hub service install|status|uninstall|plist");
    }
    if (command === "register") {
        const section = takeFlag(args, "--project") ? "projects" : "services";
        const id = requireOption(takeOption(args, "--id"), "--id");
        const path = takeOption(args, "--path");
        const portText = takeOption(args, "--port");
        const fields = {
            name: takeOption(args, "--name"),
            path: path === undefined ? undefined : resolve(path),
            health: takeOption(args, "--health"),
            port: portText === undefined ? undefined : Number(portText),
            description: takeOption(args, "--description"),
            url: takeOption(args, "--url"),
            category: takeOption(args, "--category"),
            label: takeOption(args, "--label"),
        };
        const json = takeFlag(args, "--json");
        rejectUnknown(args);
        if (args.length > 0)
            throw new Error(`Unexpected argument: ${args[0]}`);
        const config = resolveServiceHubConfig(process.env, configPath);
        const result = await register({
            registryPath: config.registryPath,
            section,
            id,
            fields,
            reservedPorts: [config.port],
        });
        const port = typeof result.entry.port === "number" ? ` on port ${result.entry.port}` : "";
        console.log(json
            ? JSON.stringify({ id, ...result }, null, 2)
            : `${result.created ? "registered" : result.changed ? "updated" : "unchanged:"} ${id}${port} in ${config.registryPath}`);
        return;
    }
    if (command === "unregister") {
        const id = requireOption(takeOption(args, "--id"), "--id");
        rejectUnknown(args);
        if (args.length > 0)
            throw new Error(`Unexpected argument: ${args[0]}`);
        const config = resolveServiceHubConfig(process.env, configPath);
        const { section } = await unregister(config.registryPath, id);
        console.log(`removed ${id} from ${section} in ${config.registryPath}`);
        return;
    }
    if (command === "check") {
        const json = takeFlag(args, "--json");
        rejectUnknown(args);
        const key = args.shift();
        if (args.length > 0)
            throw new Error(`Unexpected argument: ${args[0]}`);
        const config = resolveServiceHubConfig(process.env, configPath);
        const results = await checkInstallation({
            registryPath: config.registryPath,
            hubPort: config.port,
            ...(key ? { key } : {}),
        });
        console.log(json ? JSON.stringify(results, null, 2) : formatResults(results, key !== undefined));
        if (results.some((result) => resultLevel(result) === "fail"))
            process.exitCode = 1;
        return;
    }
    throw new Error(`Unknown command: ${command}\n\n${HELP}`);
}
function invokedAsScript() {
    try {
        return (realpathSync(process.argv[1] ?? "") ===
            realpathSync(fileURLToPath(import.meta.url)));
    }
    catch {
        return false;
    }
}
if (invokedAsScript()) {
    runCli().catch((error) => {
        console.error(`service-hub: ${error.message}`);
        process.exitCode = 1;
    });
}
//# sourceMappingURL=cli.js.map