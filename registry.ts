import {
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { portInUse } from "./launchd.js";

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

export type RegistryLoadResult =
  | { status: "ok"; services: Service[]; projects: Project[] }
  | { status: "missing"; path: string }
  | {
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

function isObject(value: unknown): value is JsonObject {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function objectMap(
  value: unknown,
  name: string
): Record<string, unknown> {
  if (value === undefined) return {};
  if (!isObject(value)) {
    throw new Error(`Registry '${name}' must be an object`);
  }
  return value;
}

function validPort(value: unknown, name: string): number {
  if (
    !Number.isInteger(value) ||
    (value as number) < 1 ||
    (value as number) > 65_535
  ) {
    throw new Error(`${name} must be an integer from 1 to 65535`);
  }
  return value as number;
}

export function validateRegistry(
  registry: unknown
): { valid: boolean; errors: string[] } {
  if (!isObject(registry)) {
    return { valid: false, errors: ["Registry is not an object"] };
  }
  if (!Object.hasOwn(registry, "services")) {
    return { valid: false, errors: ["Missing 'services' field"] };
  }
  if (!isObject(registry.services)) {
    return { valid: false, errors: ["'services' must be an object"] };
  }
  if (
    registry.projects !== undefined &&
    !isObject(registry.projects)
  ) {
    return { valid: false, errors: ["'projects' must be an object"] };
  }

  const errors: string[] = [];
  for (const [key, service] of Object.entries(registry.services)) {
    if (!isObject(service)) {
      errors.push(`Service '${key}' is not an object`);
      continue;
    }
    if (typeof service.name !== "string" || service.name.trim() === "") {
      errors.push(`Service missing 'name': ${JSON.stringify(service)}`);
    }
    if (
      typeof service.port !== "number" ||
      !Number.isInteger(service.port) ||
      service.port < 1 ||
      service.port > 65_535
    ) {
      errors.push(`Service missing 'port': ${JSON.stringify(service)}`);
    }
    if (service.label !== undefined && (typeof service.label !== "string" || !service.label.trim())) {
      errors.push(`Service 'label' must be a non-empty string: ${JSON.stringify(service)}`);
    }
    if (
      service.health !== undefined &&
      (typeof service.health !== "string" || !service.health.startsWith("/"))
    ) {
      errors.push(
        `Service 'health' must be a path starting with '/': ${JSON.stringify(service)}`
      );
    }
  }
  if (isObject(registry.projects)) {
    for (const [key, project] of Object.entries(registry.projects)) {
      if (!isObject(project)) {
        errors.push(`Project '${key}' is not an object`);
        continue;
      }
      if (typeof project.name !== "string" || project.name.trim() === "") {
        errors.push(`Project missing 'name': ${JSON.stringify(project)}`);
      }
      if (
        project.port !== undefined &&
        (typeof project.port !== "number" ||
          !Number.isInteger(project.port) ||
          project.port < 1 ||
          project.port > 65_535)
      ) {
        errors.push(`Project has invalid 'port': ${JSON.stringify(project)}`);
      }
    }
  }

  if (isObject(registry.projects)) {
    for (const key of Object.keys(registry.projects)) {
      if (Object.hasOwn(registry.services, key)) {
        errors.push(`'${key}' is both a service and a project`);
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

async function readJsonObject(path: string): Promise<
  | { status: "ok"; value: JsonObject }
  | { status: "missing" }
  | {
      status: "error";
      kind: "read" | "parse";
      reason: string;
    }
> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { status: "missing" };
    }
    return {
      status: "error",
      kind: "read",
      reason: `Cannot read registry: ${(error as Error).message}`,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return {
      status: "error",
      kind: "parse",
      reason: `Invalid JSON: ${(error as Error).message}`,
    };
  }
  if (!isObject(parsed)) {
    return {
      status: "error",
      kind: "parse",
      reason: "Expected a JSON object",
    };
  }
  return { status: "ok", value: parsed };
}

function registryLists(registry: JsonObject): {
  services: Service[];
  projects: Project[];
} {
  const services = Object.entries(
    registry.services as Record<string, Service>
  ).map(([key, service]) => ({ ...service, key }));
  const projects = Object.entries(
    (registry.projects ?? {}) as Record<string, Project>
  ).map(([key, project]) => ({ ...project, key }));
  return { services, projects };
}

export async function loadRegistry(path: string): Promise<RegistryLoadResult> {
  const loaded = await readJsonObject(path);
  if (loaded.status === "missing") {
    return { status: "missing", path };
  }
  if (loaded.status === "error") {
    return {
      status: "error",
      path,
      kind: loaded.kind,
      reason: loaded.reason,
    };
  }

  const validation = validateRegistry(loaded.value);
  if (!validation.valid) {
    return {
      status: "error",
      path,
      kind: "schema",
      reason: validation.errors.join("; "),
    };
  }
  return { status: "ok", ...registryLists(loaded.value) };
}

async function resolveAtomicWriteTarget(path: string): Promise<string> {
  try {
    const metadata = await lstat(path);
    return metadata.isSymbolicLink() ? await realpath(path) : path;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return path;
    throw error;
  }
}

export async function atomicWriteText(
  path: string,
  text: string
): Promise<void> {
  const targetPath = await resolveAtomicWriteTarget(path);
  const parent = dirname(targetPath);
  await mkdir(parent, { recursive: true });
  const temporaryPath = `${targetPath}.${randomUUID()}.tmp`;
  let mode = 0o600;
  try {
    mode = (await stat(targetPath)).mode & 0o777;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  try {
    await writeFile(temporaryPath, text, {
      encoding: "utf8",
      flag: "wx",
      mode,
    });
    await rename(temporaryPath, targetPath);
  } catch (error) {
    await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
}

export async function atomicWriteJson(
  path: string,
  value: unknown
): Promise<void> {
  await atomicWriteText(path, `${JSON.stringify(value, null, 2)}\n`);
}

async function registryForRegistration(path: string): Promise<JsonObject> {
  const loaded = await readJsonObject(path);
  if (loaded.status === "missing") return { services: {} };
  if (loaded.status === "error") {
    throw new Error(`Cannot update registry ${path}: ${loaded.reason}`);
  }
  const validation = validateRegistry(loaded.value);
  if (!validation.valid) {
    throw new Error(
      `Cannot update invalid registry ${path}: ${validation.errors.join("; ")}`
    );
  }
  return loaded.value;
}

const DEFAULT_RANGE: [number, number] = [9100, 9199];

/** `range` is unvalidated by the schema; anything but two ordered ports (1-65535) means the default. */
function registryRange(registry: JsonObject): [number, number] {
  const declared = registry.range;
  return Array.isArray(declared) &&
    declared.length === 2 &&
    declared.every((bound) => Number.isInteger(bound) && bound >= 1 && bound <= 65_535) &&
    (declared[0] as number) <= (declared[1] as number)
    ? (declared as [number, number])
    : DEFAULT_RANGE;
}

function inRange(registry: JsonObject, port: number): boolean {
  const [low, high] = registryRange(registry);
  return port >= low && port <= high;
}

/**
 * An exact port clash is always a conflict. The last-two-digit suffix rule is the
 * convention of the registry range (prod 91xx / dev 81xx / frontend 71xx), so it
 * applies only when the port being registered is inside that range.
 */
export function portConflict(
  registry: JsonObject,
  port: number,
  self: { section: "services" | "projects"; id: string }
): string | undefined {
  const checkSuffix = inRange(registry, port);
  for (const section of ["services", "projects"] as const) {
    const entries = objectMap(registry[section], section);
    for (const [otherId, other] of Object.entries(entries)) {
      if (section === self.section && otherId === self.id) continue;
      if (!isObject(other) || typeof other.port !== "number") continue;
      const label = section === "services" ? "service" : "project";
      if (other.port === port) {
        return `Port ${port} is already used by ${label} '${otherId}'; pass --port to use a different port`;
      }
      if (checkSuffix && other.port % 100 === port % 100) {
        return (
          `Port ${port} shares its last-two-digit suffix with ${label} '${otherId}' (port ${other.port}); ` +
          "suffixes are unique inside the registry range; pass --port to use a different port"
        );
      }
    }
  }
  return undefined;
}

function assertPortFree(
  registry: JsonObject,
  port: number,
  self: { section: "services" | "projects"; id: string }
): void {
  const conflict = portConflict(registry, port, self);
  if (conflict) throw new Error(conflict);
}

/** The first port in the range that no entry holds (or shares a suffix with), isn't reserved, and nothing listens on. */
async function allocatePort(
  registry: JsonObject,
  id: string,
  reserved: number[],
  listening: (port: number) => Promise<boolean>
): Promise<number> {
  const [low, high] = registryRange(registry);
  for (let port = low; port <= high; port++) {
    if (reserved.includes(port)) continue;
    if (portConflict(registry, port, { section: "services", id })) continue;
    if (await listening(port)) continue;
    return port;
  }
  throw new Error(
    `No free port in the registry range ${low}-${high}; pass --port or widen the registry "range"`
  );
}

/**
 * Create or update one entry. A new service needs a name, path and health
 * route, and gets the first free port in the range unless --port is given. An
 * existing entry changes only in the fields passed; its port stays unless
 * --port is given. Repeating the same command changes nothing.
 */
export async function register(options: RegisterOptions): Promise<RegisterResult> {
  validId(options.id);
  const { fields } = options;
  const other = options.section === "services" ? "projects" : "services";
  for (const [name, value] of Object.entries(fields)) {
    if (typeof value === "string" && !value.trim()) throw new Error(`--${name} must be non-empty`);
  }
  if (options.section === "projects" && (fields.health !== undefined || fields.label !== undefined)) {
    throw new Error("--health and --label are for services; a project isn't checked or supervised");
  }
  if (fields.health !== undefined && !fields.health.startsWith("/")) {
    throw new Error("--health must be a path starting with '/'");
  }
  if (fields.port !== undefined) {
    validPort(fields.port, "--port");
    if ((options.reservedPorts ?? []).includes(fields.port)) {
      throw new Error(`Port ${fields.port} is the hub's own port; choose another --port`);
    }
  }
  if (fields.path !== undefined) {
    const stats = await stat(fields.path).catch(() => undefined);
    if (!stats?.isDirectory()) {
      throw new Error(`--path ${fields.path} is not an existing directory`);
    }
  }

  const registry = await registryForRegistration(options.registryPath);
  const entries = objectMap(registry[options.section], options.section);
  if (Object.hasOwn(objectMap(registry[other], other), options.id)) {
    throw new Error(`Registry id '${options.id}' already exists under ${other}`);
  }
  const existing = Object.hasOwn(entries, options.id)
    ? (entries[options.id] as JsonObject)
    : undefined;
  if (!existing) {
    const required =
      options.section === "services" ? (["name", "path", "health"] as const) : (["name"] as const);
    const missing = required.filter((field) => fields[field] === undefined);
    if (missing.length > 0) {
      throw new Error(`A new ${options.section === "services" ? "service" : "project"} needs ${missing.map((field) => `--${field}`).join(", ")}`);
    }
  }

  const passed = Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined)
  );
  const entry: JsonObject = { ...(existing ?? {}), ...passed };
  if (options.section === "services" && entry.port === undefined) {
    entry.port = await allocatePort(
      registry,
      options.id,
      options.reservedPorts ?? [],
      options.isPortInUse ?? ((port) => portInUse("127.0.0.1", port))
    );
  }
  if (existing && isDeepStrictEqual(existing, entry)) {
    return { created: false, changed: false, entry: existing as Service | Project };
  }
  if (typeof entry.port === "number") {
    assertPortFree(registry, entry.port, { section: options.section, id: options.id });
  }
  registry[options.section] = { ...entries, [options.id]: entry };
  await atomicWriteJson(options.registryPath, registry);
  return { created: !existing, changed: true, entry: entry as Service | Project };
}

/** Remove a service or project entry. Only the registry changes; supervision is separate. */
export async function unregister(
  registryPath: string,
  id: string
): Promise<{ section: "services" | "projects" }> {
  const registry = await registryForRegistration(registryPath);
  for (const section of ["services", "projects"] as const) {
    const entries = objectMap(registry[section], section);
    if (!Object.hasOwn(entries, id)) continue;
    const { [id]: _removed, ...rest } = entries;
    registry[section] = rest;
    await atomicWriteJson(registryPath, registry);
    return { section };
  }
  throw new Error(`Registry id '${id}' does not exist in ${registryPath}`);
}

function validId(id: string): void {
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(id)) {
    throw new Error(
      "--id must start with a lowercase letter or digit and contain only a-z, 0-9, ., _, or -"
    );
  }
}
