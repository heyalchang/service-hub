import type { Project, Service } from "./registry.js";
import { type ServiceState } from "./monitor.js";
export interface RenderOptions {
    emptyRegistryPath?: string;
    registryError?: {
        path: string;
        reason: string;
    };
    nextCheckAt?: number;
}
export declare function dashboardStates(registryServices: Service[], stateMap?: Map<string, ServiceState>): ServiceState[];
export declare function escHtml(value: string): string;
export declare function formatClockTime(iso: string): string;
export declare function servicePortalUrl(service: Pick<ServiceState, "port" | "url">): string;
export declare function renderHtml(states: ServiceState[], projects: Project[], notes: string | null, showAll?: boolean, options?: RenderOptions, notesHeading?: string): string;
