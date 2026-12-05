import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  atomicWriteJson,
  atomicWriteText,
  loadRegistry,
  register as registerEntry,
  unregister,
} from "./registry.js";

// Never probe this machine's real ports from tests.
const register = (options: Parameters<typeof registerEntry>[0]) =>
  registerEntry({ isPortInUse: async () => false, ...options });

describe("registry loading", () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "service-hub-load-"));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("distinguishes missing, invalid, and valid empty registries", async () => {
    const path = join(directory, "registry.json");
    await expect(loadRegistry(path)).resolves.toEqual({
      status: "missing",
      path,
    });

    await writeFile(path, "{");
    const invalid = await loadRegistry(path);
    expect(invalid.status).toBe("error");
    if (invalid.status === "error") {
      expect(invalid.kind).toBe("parse");
      expect(invalid.reason).toContain("Invalid JSON");
    }

    await writeFile(path, JSON.stringify({ services: {}, projects: {} }));
    await expect(loadRegistry(path)).resolves.toEqual({
      status: "ok",
      services: [],
      projects: [],
    });
  });

  it("writes text atomically through a symlink without replacing it", async () => {
    const target = join(directory, "heartbeat.jsonl");
    const link = join(directory, "link.jsonl");
    await writeFile(target, "old\n");
    await symlink(target, link);
    await atomicWriteText(link, "new\n");
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    expect(await readFile(target, "utf8")).toBe("new\n");
    expect(await readdir(directory)).toEqual(["heartbeat.jsonl", "link.jsonl"]);
  });

  it("cleans its temporary file after a failed atomic rename", async () => {
    const targetDirectory = join(directory, "registry.json");
    await mkdir(targetDirectory);

    await expect(atomicWriteJson(targetDirectory, {})).rejects.toThrow();

    expect(
      (await readdir(directory)).filter((name) =>
        name.startsWith("registry.json.")
      )
    ).toEqual([]);
  });
});

describe("register", () => {
  let directory: string;
  let registryPath: string;
  let app: string;
  const read = async () => JSON.parse(await readFile(registryPath, "utf8"));
  const service = (id: string, fields: Parameters<typeof register>[0]["fields"]) =>
    register({ registryPath, section: "services", id, fields, reservedPorts: [9100] });

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "service-hub-register-"));
    registryPath = join(directory, "registry.json");
    app = join(directory, "app");
    await mkdir(app);
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("creates a service with the first free port, skipping the hub's", async () => {
    const result = await service("demo", { name: "Demo", path: app, health: "/health" });
    expect(result).toMatchObject({ created: true, changed: true });
    expect((await read()).services.demo).toEqual({
      name: "Demo",
      path: app,
      health: "/health",
      port: 9101,
    });
  });

  it("requires name, path and health for a new service, and an existing path", async () => {
    await expect(service("demo", { name: "Demo", path: app })).rejects.toThrow("needs --health");
    await expect(
      service("demo", { name: "Demo", path: join(directory, "nope"), health: "/health" })
    ).rejects.toThrow("not an existing directory");
    await writeFile(join(directory, "file"), "");
    await expect(
      service("demo", { name: "Demo", path: join(directory, "file"), health: "/health" })
    ).rejects.toThrow("not an existing directory");
    await expect(service("demo", { name: "Demo", path: app, health: "health" })).rejects.toThrow(
      "starting with '/'"
    );
  });

  it("changes only the fields passed, keeps the port, and is a no-op when repeated", async () => {
    await writeFile(
      registryPath,
      JSON.stringify({
        tool: "keep",
        services: {
          demo: { name: "Demo", port: 9142, health: "/health", path: app, url: "http://demo.test/", note: "mine" },
        },
      })
    );
    const updated = await service("demo", { category: "apps" });
    expect(updated).toMatchObject({ created: false, changed: true });
    const registry = await read();
    expect(registry.tool).toBe("keep");
    expect(registry.services.demo).toEqual({
      name: "Demo",
      port: 9142,
      health: "/health",
      path: app,
      url: "http://demo.test/",
      note: "mine",
      category: "apps",
    });
    expect(await service("demo", { category: "apps" })).toMatchObject({ changed: false });
    expect(await service("demo", {})).toMatchObject({ changed: false });
  });

  it("moves a port only when --port is given, and refuses a taken one", async () => {
    await writeFile(
      registryPath,
      JSON.stringify({
        services: {
          demo: { name: "Demo", port: 9142, health: "/health" },
          other: { name: "Other", port: 9150, health: "/health" },
        },
        projects: { web: { name: "Web", port: 8160 } },
      })
    );
    expect((await service("demo", { port: 9143 })).entry.port).toBe(9143);
    await expect(service("demo", { port: 9150 })).rejects.toThrow("already used by service 'other'");
    await expect(service("demo", { port: 9160 })).rejects.toThrow("last-two-digit suffix");
    await expect(service("demo", { port: 9100 })).rejects.toThrow("hub's own port");
  });

  it("allocates past held suffixes and listening ports", async () => {
    await writeFile(
      registryPath,
      JSON.stringify({ range: [9200, 9205], services: { a: { name: "A", port: 8201 } } })
    );
    const result = await registerEntry({
      registryPath,
      section: "services",
      id: "demo",
      fields: { name: "Demo", path: app, health: "/health" },
      isPortInUse: async (port) => port === 9200,
    });
    expect(result.entry.port).toBe(9202);
  });

  it("treats a malformed range as the default range", async () => {
    await writeFile(registryPath, JSON.stringify({ range: [9300], services: {} }));
    expect((await service("demo", { name: "Demo", path: app, health: "/health" })).entry.port).toBe(9101);
  });

  it("records a label and refuses an empty one", async () => {
    await service("demo", { name: "Demo", path: app, health: "/health", label: "com.me.custom" });
    expect((await read()).services.demo.label).toBe("com.me.custom");
    await expect(service("demo", { label: " " })).rejects.toThrow("non-empty");
  });

  it("keeps ids unique across services and projects, and unregisters either", async () => {
    await service("demo", { name: "Demo", path: app, health: "/health" });
    const project = await register({
      registryPath,
      section: "projects",
      id: "notes",
      fields: { name: "Notes", description: "A non-daemon", category: "apps" },
    });
    expect(project.entry).toEqual({ name: "Notes", description: "A non-daemon", category: "apps" });
    await expect(
      register({ registryPath, section: "projects", id: "demo", fields: { name: "Demo" } })
    ).rejects.toThrow("already exists under services");
    await expect(
      register({ registryPath, section: "projects", id: "p", fields: { name: "P", health: "/x" } })
    ).rejects.toThrow("for services");
    await expect(service("notes", { name: "N", path: app, health: "/health" })).rejects.toThrow(
      "already exists under projects"
    );
    await expect(
      register({ registryPath, section: "projects", id: "web", fields: { name: "Web", port: 9101 } })
    ).rejects.toThrow("already used by service 'demo'");

    expect(await unregister(registryPath, "notes")).toEqual({ section: "projects" });
    expect(await unregister(registryPath, "demo")).toEqual({ section: "services" });
    await expect(unregister(registryPath, "demo")).rejects.toThrow("does not exist");
  });

  it("treats one key under both services and projects as an invalid registry", async () => {
    await writeFile(
      registryPath,
      JSON.stringify({ services: { demo: { name: "D", port: 9142 } }, projects: { demo: { name: "D" } } })
    );
    const loaded = await loadRegistry(registryPath);
    expect(loaded.status).toBe("error");
    expect(loaded.status === "error" && loaded.reason).toContain("both a service and a project");
  });

  it("refuses to replace an invalid existing registry", async () => {
    await writeFile(registryPath, "{");
    await expect(service("demo", { name: "Demo", path: app, health: "/health" })).rejects.toThrow(
      "Cannot update registry"
    );
    expect(await readFile(registryPath, "utf8")).toBe("{");
  });

  it("updates a symlink target without replacing the symlink or its mode", async () => {
    const canonicalPath = join(directory, "canonical", "registry.json");
    const linkPath = join(directory, "link", "registry.json");
    await mkdir(join(directory, "canonical"), { recursive: true });
    await mkdir(join(directory, "link"), { recursive: true });
    await writeFile(canonicalPath, JSON.stringify({ services: {} }), { mode: 0o640 });
    await chmod(canonicalPath, 0o640);
    await symlink(canonicalPath, linkPath);

    await register({
      registryPath: linkPath,
      section: "services",
      id: "demo",
      fields: { name: "Demo", path: app, health: "/health" },
    });

    expect((await lstat(linkPath)).isSymbolicLink()).toBe(true);
    expect((await stat(canonicalPath)).mode & 0o777).toBe(0o640);
    expect(JSON.parse(await readFile(canonicalPath, "utf8")).services.demo.name).toBe("Demo");
    expect(
      (await readdir(join(directory, "canonical"))).some((name) => name.endsWith(".tmp"))
    ).toBe(false);
  });
});
