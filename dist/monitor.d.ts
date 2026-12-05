import { type ServiceHubConfig } from "./config.js";
import { type Service } from "./registry.js";
export declare const HEALTH_TIMEOUT_MS = 15000;
export declare const CHECK_INTERVAL_MS = 300000;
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
export declare const monitorState: Map<string, ServiceState>;
/** End time of the last completed health sweep. Write-only aside from this clock. */
export declare let lastHealthCheckAt: number | undefined;
export declare function resetHealthCheckClock(): void;
export declare function nextHealthCheckAt(now?: number): number | undefined;
export declare function pendingCheckLabel(nextCheckAt?: number | undefined, now?: number): string;
export declare function serviceStateKey(service: Pick<Service, "key" | "port">): string;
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
export declare function probeHealth(port: number, health: string, timeoutMs?: number): Promise<HealthFacts>;
export declare function checkHealth(service: Service): Promise<{
    up: boolean;
    responseMs: number;
}>;
export declare function localDateString(date?: Date): string;
/** Keep heartbeat lines whose timestamp is within the last 24 hours. */
export declare function pruneHeartbeatLog(logPath: string, now?: Date): Promise<void>;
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
export declare function resolvedNotifySkipKeys(config: Pick<ServiceHubConfig, "notifySkipKeys">): string[];
/** v1: one webhook on observed up → down, unless the registry key is on the skip list. */
export declare function shouldNotify(service: Pick<Service, "key">, previous: ServiceState | undefined, up: boolean, skipKeys?: readonly string[]): boolean;
export declare function statusWebhookPayload(service: Service, previous: Pick<ServiceState, "up">, up: boolean, timestamp: string, extras?: {
    responseMs?: number;
}): StatusWebhookPayload;
/** First-class notify path for serve. Silent when webhookUrl is unset. */
export declare function notify(config: Pick<ServiceHubConfig, "webhookUrl" | "webhookSenderKey" | "notifySkipKeys">, service: Service, previous: ServiceState | undefined, up: boolean, timestamp: string, extras?: {
    responseMs?: number;
}): Promise<void>;
/** Sender key → Authorization header. Accepts the raw key or a pasted Bearer value. */
export declare function webhookAuthorizationHeader(senderKey: string): string;
export declare function postStatusWebhook(config: Pick<ServiceHubConfig, "webhookUrl" | "webhookSenderKey">, payload: StatusWebhookPayload): Promise<void>;
export declare function runHealthCheck(config: ServiceHubConfig, stateMap?: Map<string, ServiceState>): Promise<void>;
export declare function startMonitor(config: ServiceHubConfig, stateMap?: Map<string, ServiceState>): MonitorHandle;
