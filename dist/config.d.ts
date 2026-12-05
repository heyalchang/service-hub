export declare const PUBLIC_LAUNCHD_LABEL = "io.github.heyalchang.service-hub";
export declare const DEFAULT_NOTIFY_SKIP_KEYS: string[];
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
export declare function serviceHubConfigPath(env?: NodeJS.ProcessEnv): string;
export declare function readServiceHubConfigFile(path: string): ServiceHubConfigFile;
export declare function resolveServiceHubConfig(env?: NodeJS.ProcessEnv, configPathOption?: string): ServiceHubConfig;
