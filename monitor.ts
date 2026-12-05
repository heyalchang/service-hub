import { existsSync } from "node:fs";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  DEFAULT_NOTIFY_SKIP_KEYS,
  type ServiceHubConfig,
} from "./config.js";
import { atomicWriteText, loadRegistry, type Service } from "./registry.js";

export const HEALTH_TIMEOUT_MS = 15_000;
const WEBHOOK_TIMEOUT_MS = 2000;
export const CHECK_INTERVAL_MS = 300_000;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export interface ServiceState {
  key?: string;
  name: string;
  port: number;
  description?: string;
  health?: string;
  url?: string;
  up: boolean;
  pending?: boolean;
  since: string;
  lastChecked: string;
  category?: string;
}

export interface MonitorHandle {
  initialCheck: Promise<void>;
  stop(): void;
}

export const monitorState: Map<string, ServiceState> = new Map();
const lastPruneDates = new Map<string, string>();

/** End time of the last completed health sweep. Write-only aside from this clock. */
export let lastHealthCheckAt: number | undefined;

export function resetHealthCheckClock(): void {
  lastHealthCheckAt = undefined;
}

export function nextHealthCheckAt(now = Date.now()): number | undefined {
  if (lastHealthCheckAt === undefined) return undefined;
  return lastHealthCheckAt + CHECK_INTERVAL_MS;
}

export function pendingCheckLabel(
  nextCheckAt: number | undefined = nextHealthCheckAt(),
  now = Date.now()
): string {
  if (nextCheckAt === undefined) {
    return "pending — next check within 5 min";
  }
  const remaining = nextCheckAt - now;
  if (remaining <= 0) return "pending — checking";
  const minutes = Math.max(1, Math.ceil(remaining / 60_000));
  if (minutes === 1 && remaining < 60_000) {
    return "pending — next check in under 1 min";
  }
  return `pending — next check in ${minutes} min`;
}

export function serviceStateKey(
  service: Pick<Service, "key" | "port">
): string {
  return service.key ?? String(service.port);
}

export interface HealthFacts {
  url: string;
  status?: number;
  error?: string;
  ms: number;
}

/**
 * The one health probe, used by the hub and by `check`: GET on 127.0.0.1 with a
 * fifteen-second limit, since a loaded Mac can take seconds to answer. Only a
 * 2xx answer counts; a redirect is not followed, so a route that redirects to a
 * login page is not "up".
 */
export async function probeHealth(
  port: number,
  health: string,
  timeoutMs = HEALTH_TIMEOUT_MS
): Promise<HealthFacts> {
  const url = `http://127.0.0.1:${port}${health}`;
  const start = Date.now();
  try {
    const response = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    await response.body?.cancel();
    return { url, status: response.status, ms: Date.now() - start };
  } catch (error) {
    const name = (error as Error).name;
    return {
      url,
      error: name === "TimeoutError" ? `no response within ${timeoutMs / 1000}s` : "connection failed",
      ms: Date.now() - start,
    };
  }
}

export async function checkHealth(
  service: Service
): Promise<{ up: boolean; responseMs: number }> {
  const { status, ms } = await probeHealth(service.port, service.health ?? "/health");
  return { up: status !== undefined && status >= 200 && status < 300, responseMs: ms };
}

export function localDateString(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** Keep heartbeat lines whose timestamp is within the last 24 hours. */
export async function pruneHeartbeatLog(
  logPath: string,
  now = new Date()
): Promise<void> {
  if (!existsSync(logPath)) {
    lastPruneDates.set(logPath, localDateString(now));
    return;
  }
  try {
    const raw = await readFile(logPath, "utf8");
    const cutoff = now.getTime() - MS_PER_DAY;
    const kept: string[] = [];
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        const entry = JSON.parse(line) as { timestamp?: string };
        const timestamp = entry.timestamp
          ? new Date(entry.timestamp).getTime()
          : Number.NaN;
        if (!Number.isNaN(timestamp) && timestamp >= cutoff) {
          kept.push(line);
        }
      } catch {
        // Ignore malformed historical lines while retaining valid recent data.
      }
    }
    await atomicWriteText(logPath, kept.length > 0 ? `${kept.join("\n")}\n` : "");
    lastPruneDates.set(logPath, localDateString(now));
  } catch (error) {
    console.error("[monitor] Failed to prune heartbeat log:", error);
  }
}

function endpointChanged(previous: ServiceState, service: Service): boolean {
  return (
    previous.port !== service.port ||
    (previous.health ?? "/health") !== (service.health ?? "/health")
  );
}

export type HealthStatus = "up" | "down";

export interface StatusWebhookPayload {
  id: string;
  name: string;
  port: number;
  from: HealthStatus;
  to: HealthStatus;
  ts: string;
  health?: string;
  detail?: string;
}

export function resolvedNotifySkipKeys(
  config: Pick<ServiceHubConfig, "notifySkipKeys">
): string[] {
  return config.notifySkipKeys ?? [...DEFAULT_NOTIFY_SKIP_KEYS];
}

/** v1: one webhook on observed up → down, unless the registry key is on the skip list. */
export function shouldNotify(
  service: Pick<Service, "key">,
  previous: ServiceState | undefined,
  up: boolean,
  skipKeys: readonly string[] = DEFAULT_NOTIFY_SKIP_KEYS
): boolean {
  if (!previous || previous.up !== true || up !== false) return false;
  return service.key === undefined || !skipKeys.includes(service.key);
}

export function statusWebhookPayload(
  service: Service,
  previous: Pick<ServiceState, "up">,
  up: boolean,
  timestamp: string,
  extras: { responseMs?: number } = {}
): StatusWebhookPayload {
  const payload: StatusWebhookPayload = {
    id: service.key ?? serviceStateKey(service),
    name: service.name,
    port: service.port,
    from: previous.up ? "up" : "down",
    to: up ? "up" : "down",
    ts: timestamp,
  };
  if (service.health) payload.health = service.health;
  if (extras.responseMs !== undefined) {
    payload.detail = up
      ? `${extras.responseMs}ms`
      : `unreachable (${extras.responseMs}ms)`;
  }
  return payload;
}

/** First-class notify path for serve. Silent when webhookUrl is unset. */
export async function notify(
  config: Pick<
    ServiceHubConfig,
    "webhookUrl" | "webhookSenderKey" | "notifySkipKeys"
  >,
  service: Service,
  previous: ServiceState | undefined,
  up: boolean,
  timestamp: string,
  extras: { responseMs?: number } = {}
): Promise<void> {
  if (!config.webhookUrl) return;
  if (!shouldNotify(service, previous, up, resolvedNotifySkipKeys(config)))
    return;
  if (!previous) return;
  await postStatusWebhook(
    config,
    statusWebhookPayload(service, previous, up, timestamp, extras)
  );
}

/** Sender key → Authorization header. Accepts the raw key or a pasted Bearer value. */
export function webhookAuthorizationHeader(senderKey: string): string {
  let value = senderKey.trim();
  value = value.replace(/^authorization:\s*/i, "").trim();
  const bearer = value.match(/^bearer\s+(\S.*)$/i);
  return bearer ? `Bearer ${bearer[1].trim()}` : `Bearer ${value}`;
}

export async function postStatusWebhook(
  config: Pick<ServiceHubConfig, "webhookUrl" | "webhookSenderKey">,
  payload: StatusWebhookPayload
): Promise<void> {
  const url = config.webhookUrl;
  if (!url) return;

  const headers: Record<string, string> = {
    "content-type": "application/json",
    "user-agent": "service-hub",
  };
  if (config.webhookSenderKey) {
    headers.authorization = webhookAuthorizationHeader(config.webhookSenderKey);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), WEBHOOK_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!response.ok) {
      console.error(
        `[monitor] Webhook ${response.status} for ${payload.name}:${payload.port}`
      );
    }
  } catch (error) {
    console.error(
      `[monitor] Webhook failed for ${payload.name}:${payload.port}:`,
      error
    );
  } finally {
    clearTimeout(timer);
  }
}

export async function runHealthCheck(
  config: ServiceHubConfig,
  stateMap: Map<string, ServiceState> = monitorState
): Promise<void> {
  const registry = await loadRegistry(config.registryPath);
  if (registry.status === "error") {
    console.error(
      `[monitor] Registry unavailable at ${registry.path}: ${registry.reason}`
    );
    lastHealthCheckAt = Date.now();
    return;
  }

  const services = registry.status === "missing" ? [] : registry.services;
  const now = new Date().toISOString();
  const activeKeys = new Set(services.map(serviceStateKey));
  const heartbeatLog = join(config.stateDir, "heartbeat.jsonl");

  for (const key of stateMap.keys()) {
    if (!activeKeys.has(key)) stateMap.delete(key);
  }

  const healthResults = await Promise.all(
    services.map(async (service) => ({
      service,
      ...(await checkHealth(service)),
    }))
  );
  const results: {
    key?: string;
    name: string;
    port: number;
    up: boolean;
    responseMs: number;
  }[] = [];
  const notifications: Promise<void>[] = [];

  for (const { service, up, responseMs } of healthResults) {
    results.push({
      key: service.key,
      name: service.name,
      port: service.port,
      up,
      responseMs,
    });
    const key = serviceStateKey(service);
    const previous = stateMap.get(key);
    const resetSince =
      !previous || previous.up !== up || endpointChanged(previous, service);

    stateMap.set(key, {
      key: service.key,
      name: service.name,
      port: service.port,
      description: service.description,
      health: service.health,
      url: service.url,
      category: service.category,
      up,
      since: resetSince ? now : previous.since,
      lastChecked: now,
    });

    if (previous && previous.up !== up) {
      console.log(
        `[monitor] ${service.name}:${service.port} ${
          previous.up ? "UP → DOWN" : "DOWN → UP"
        }`
      );
    }
    notifications.push(
      notify(config, service, previous, up, now, { responseMs })
    );
  }

  try {
    await mkdir(config.stateDir, { recursive: true });
    await appendFile(
      heartbeatLog,
      `${JSON.stringify({ timestamp: now, services: results })}\n`
    );
  } catch (error) {
    console.error("[monitor] Failed to write heartbeat log:", error);
  }

  const today = localDateString();
  if (lastPruneDates.get(heartbeatLog) !== today) {
    await pruneHeartbeatLog(heartbeatLog);
  }

  if (notifications.length > 0) {
    await Promise.all(notifications);
  }
  lastHealthCheckAt = Date.now();
}

export function startMonitor(
  config: ServiceHubConfig,
  stateMap: Map<string, ServiceState> = monitorState
): MonitorHandle {
  let stopped = false;
  const sweep = async () => {
    if (stopped) return;
    await runHealthCheck(config, stateMap).catch((error) =>
      console.error("[monitor] Check failed:", error)
    );
  };

  const initialCheck = sweep();
  const interval = setInterval(() => void sweep(), CHECK_INTERVAL_MS);
  interval.unref();

  return {
    initialCheck,
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(interval);
    },
  };
}
