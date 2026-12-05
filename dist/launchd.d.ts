import type { ServiceHubConfig } from "./config.js";
export declare function escapePlistValue(value: string): string;
/** An application's job is com.<user>.<key>, unless its registry entry names another label. */
export declare function serviceLaunchdLabel(id: string, username?: string): string;
export declare function launchAgentPath(label: string, home?: string): string;
/** Prefer Homebrew's versioned opt path over a Cellar keg that will vanish on upgrade. */
export declare function stableHomebrewPath(targetPath: string, pathExists?: (path: string) => boolean): string;
export declare function stableHomebrewExecutable(binaryPath: string, pathExists?: (path: string) => boolean): string;
export declare function stableNodeExecutable(nodePath?: string, pathExists?: (path: string) => boolean): string;
export declare function renderLaunchAgentPlist(config: ServiceHubConfig, nodePath: string, cliPath: string): string;
/** True when something already accepts TCP connections on host:port. */
export declare function portInUse(host: string, port: number, timeoutMs?: number): Promise<boolean>;
export declare function isLaunchAgentNotFoundError(error: unknown): boolean;
export declare function launchAgentStatus(config: ServiceHubConfig): Promise<{
    loaded: boolean;
    detail?: string;
}>;
export declare function waitForStatusUnloaded(label: string, status: () => Promise<{
    loaded: boolean;
}>, options?: {
    timeoutMs?: number;
    pollMs?: number;
    sleep?: (milliseconds: number) => Promise<void>;
}): Promise<void>;
export declare function waitForLaunchAgentUnloaded(config: ServiceHubConfig, options?: {
    timeoutMs?: number;
    pollMs?: number;
    status?: typeof launchAgentStatus;
    sleep?: (milliseconds: number) => Promise<void>;
}): Promise<void>;
export declare function installLaunchAgent(config: ServiceHubConfig, cliPath: string, replace?: boolean): Promise<{
    plistPath: string;
    unchanged: boolean;
}>;
export declare function uninstallLaunchAgent(config: ServiceHubConfig): Promise<string>;
