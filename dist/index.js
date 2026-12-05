import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { resolveServiceHubConfig, } from "./config.js";
import { dashboardStates, renderHtml, } from "./dashboard.js";
import { checkHealth, monitorState, nextHealthCheckAt, startMonitor, } from "./monitor.js";
import { loadRegistry, } from "./registry.js";
export { dashboardStates, escHtml, renderHtml, servicePortalUrl, } from "./dashboard.js";
export { CHECK_INTERVAL_MS, checkHealth, localDateString, nextHealthCheckAt, notify, pendingCheckLabel, resolvedNotifySkipKeys, postStatusWebhook, pruneHeartbeatLog, runHealthCheck, serviceStateKey, shouldNotify, startMonitor, statusWebhookPayload, webhookAuthorizationHeader, } from "./monitor.js";
export { loadRegistry, validateRegistry } from "./registry.js";
async function readNotes(path) {
    if (!path)
        return null;
    try {
        return {
            content: await readFile(path, "utf8"),
            heading: basename(path),
        };
    }
    catch {
        return null;
    }
}
export function createApp(config = resolveServiceHubConfig(), stateMap = monitorState) {
    const app = new Hono();
    app.get("/", async (context) => {
        const registry = await loadRegistry(config.registryPath);
        const notes = await readNotes(config.notesPath);
        const showAll = context.req.query("show") === "all";
        context.header("Cache-Control", "no-cache");
        if (registry.status === "error") {
            return context.html(renderHtml([], [], notes?.content ?? null, showAll, {
                registryError: {
                    path: registry.path,
                    reason: registry.reason,
                },
            }, notes?.heading), 503);
        }
        const services = registry.status === "missing" ? [] : registry.services;
        const projects = registry.status === "missing" ? [] : registry.projects;
        return context.html(renderHtml(dashboardStates(services, stateMap), projects, notes?.content ?? null, showAll, registry.status === "missing"
            ? { emptyRegistryPath: registry.path, nextCheckAt: nextHealthCheckAt() }
            : { nextCheckAt: nextHealthCheckAt() }, notes?.heading));
    });
    app.get("/api/status", async (context) => {
        const registry = await loadRegistry(config.registryPath);
        const timestamp = new Date().toISOString();
        if (registry.status === "error") {
            return context.json({ registryError: { path: registry.path, reason: registry.reason }, timestamp }, 503);
        }
        const states = registry.status === "ok" ? dashboardStates(registry.services, stateMap) : [];
        // Not polled yet has no up/down answer, so it carries no `up`.
        const services = states.map((state) => state.pending
            ? { name: state.name, port: state.port, pending: true }
            : {
                name: state.name,
                port: state.port,
                up: state.up,
                since: state.since,
                lastChecked: state.lastChecked,
            });
        return context.json({ services, timestamp });
    });
    app.get("/api/selftest", async (context) => {
        const registry = await loadRegistry(config.registryPath);
        const checks = [];
        let services = [];
        if (registry.status === "missing") {
            const detail = `Registry missing at ${registry.path}; treated as an empty registry`;
            checks.push({ check: "registry_readable", pass: true, detail });
            checks.push({ check: "registry_schema", pass: true, detail });
        }
        else if (registry.status === "error") {
            const readable = registry.kind !== "read";
            checks.push({
                check: "registry_readable",
                pass: readable,
                detail: readable ? undefined : registry.reason,
            });
            checks.push({
                check: "registry_schema",
                pass: false,
                detail: registry.reason,
            });
        }
        else {
            checks.push({ check: "registry_readable", pass: true });
            checks.push({ check: "registry_schema", pass: true });
            services = registry.services;
        }
        const healthResults = await Promise.all(services.map(async (service) => ({
            service,
            ...(await checkHealth(service)),
        })));
        for (const { service, up, responseMs } of healthResults) {
            checks.push({
                check: `health:${service.name}`,
                key: service.key,
                pass: up,
                detail: up ? `${responseMs}ms` : `unreachable (${responseMs}ms)`,
            });
        }
        const pass = checks.every((check) => check.pass);
        return context.json({ pass, checks, timestamp: new Date().toISOString() }, pass ? 200 : 503);
    });
    return app;
}
export function startServer(config = resolveServiceHubConfig(), stateMap = monitorState) {
    const app = createApp(config, stateMap);
    return serve({
        fetch: app.fetch,
        hostname: config.host,
        port: config.port,
    }, (info) => {
        console.log(`service hub listening on http://${info.address}:${info.port}`);
        startMonitor(config, stateMap);
    });
}
//# sourceMappingURL=index.js.map