export interface Service {
    key?: string;
    name: string;
    port: number;
    description?: string;
    health?: string;
    path?: string;
    category?: string;
    url?: string;
    /** The launchd job running this service, when it isn't com.<user>.<key>. */
    label?: string;
    [key: string]: unknown;
}
export interface Project {
    key?: string;
    name: string;
    description?: string;
    path?: string;
    port?: number;
    url?: string;
    category?: string;
    status?: string;
    [key: string]: unknown;
}
export interface Registry {
    range?: number[];
    services: Record<string, Service>;
    projects?: Record<string, Project>;
    [key: string]: unknown;
}
export type RegistryLoadResult = {
    status: "ok";
    services: Service[];
    projects: Project[];
} | {
    status: "missing";
    path: string;
} | {
    status: "error";
    path: string;
    reason: string;
    kind: "read" | "parse" | "schema";
};
/** What `register` may set. Fields not passed are left as they are. */
export interface RegisterFields {
    name?: string;
    path?: string;
    health?: string;
    port?: number;
    description?: string;
    url?: string;
    category?: string;
    label?: string;
}
export interface RegisterOptions {
    registryPath: string;
    section: "services" | "projects";
    id: string;
    fields: RegisterFields;
    /** Ports never handed out, e.g. the hub's own. */
    reservedPorts?: number[];
    /** Whether something already listens on a port; defaults to a localhost probe. */
    isPortInUse?: (port: number) => Promise<boolean>;
}
export interface RegisterResult {
    created: boolean;
    changed: boolean;
    entry: Service | Project;
}
type JsonObject = Record<string, unknown>;
export declare function validateRegistry(registry: unknown): {
    valid: boolean;
    errors: string[];
};
export declare function loadRegistry(path: string): Promise<RegistryLoadResult>;
export declare function atomicWriteText(path: string, text: string): Promise<void>;
export declare function atomicWriteJson(path: string, value: unknown): Promise<void>;
/**
 * An exact port clash is always a conflict. The last-two-digit suffix rule is the
 * convention of the registry range (prod 91xx / dev 81xx / frontend 71xx), so it
 * applies only when the port being registered is inside that range.
 */
export declare function portConflict(registry: JsonObject, port: number, self: {
    section: "services" | "projects";
    id: string;
}): string | undefined;
/**
 * Create or update one entry. A new service needs a name, path and health
 * route, and gets the first free port in the range unless --port is given. An
 * existing entry changes only in the fields passed; its port stays unless
 * --port is given. Repeating the same command changes nothing.
 */
export declare function register(options: RegisterOptions): Promise<RegisterResult>;
/** Remove a service or project entry. Only the registry changes; supervision is separate. */
export declare function unregister(registryPath: string, id: string): Promise<{
    section: "services" | "projects";
}>;
export {};
