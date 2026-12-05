import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "./cli.js";

describe("runCli", () => {
  let home: string;
  let registryPath: string;
  let app: string;
  let output: string[];
  const savedEnv = { ...process.env };
  const registry = async () => JSON.parse(await readFile(registryPath, "utf8"));

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "service-hub-cli-"));
    registryPath = join(home, "registry.json");
    app = join(home, "app");
    await mkdir(app);
    // A range far from anything listening on this machine.
    await writeFile(registryPath, JSON.stringify({ range: [39130, 39139], services: {} }));
    const configPath = join(home, "config.json");
    await writeFile(configPath, JSON.stringify({ registryPath }));
    process.env.HOME = home;
    process.env.SERVICE_HUB_CONFIG = configPath;
    output = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      output.push(args.map(String).join(" "));
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    process.env = { ...savedEnv };
    await rm(home, { recursive: true, force: true });
  });

  it("prints help for --help anywhere and -h only in first position", async () => {
    await runCli(["register", "--help"]);
    expect(output.join("\n")).toContain("Usage:");
    output = [];
    await runCli(["-h"]);
    expect(output.join("\n")).toContain("Usage:");
    // `-h` as an option value is a value, not help.
    output = [];
    await runCli(["register", "--id", "demo", "--name", "-h", "--path", app, "--health", "/ok"]);
    expect(output.join("\n")).not.toContain("Usage:");
    expect((await registry()).services.demo.name).toBe("-h");
  });

  it("prints the package version", async () => {
    await runCli(["--version"]);
    expect(output.at(-1)).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("registers, updates only what is passed, and reports a repeat as unchanged", async () => {
    await runCli([
      "register", "--id", "demo", "--name", "Demo", "--path", app, "--health", "/ok",
      "--category=tools", "--url", "http://demo.test/",
    ]);
    expect(output.at(-1)).toBe(`registered demo on port 39130 in ${registryPath}`);
    expect((await registry()).services.demo).toEqual({
      name: "Demo",
      path: app,
      health: "/ok",
      category: "tools",
      url: "http://demo.test/",
      port: 39130,
    });

    await runCli(["register", "--id", "demo", "--name", "Renamed"]);
    expect(output.at(-1)).toBe(`updated demo on port 39130 in ${registryPath}`);
    expect((await registry()).services.demo).toMatchObject({
      name: "Renamed",
      url: "http://demo.test/",
      category: "tools",
    });

    await runCli(["register", "--id", "demo", "--name", "Renamed", "--json"]);
    expect(JSON.parse(output.at(-1)!)).toMatchObject({ id: "demo", created: false, changed: false });
  });

  it("rejects missing values, unknown options, removed commands, and stray arguments", async () => {
    await expect(runCli(["register", "--id"])).rejects.toThrow("--id requires a value");
    await expect(runCli(["register", "--name", "X"])).rejects.toThrow("--id is required");
    await expect(runCli(["register", "--id", "demo", "--name", "X"])).rejects.toThrow(
      "needs --path, --health"
    );
    await expect(runCli(["register", "--id", "demo", "--bogus"])).rejects.toThrow(
      "Unknown option: --bogus"
    );
    await expect(runCli(["register", "./service.json", "--id", "demo"])).rejects.toThrow(
      "Unexpected argument: ./service.json"
    );
    await expect(runCli(["config", "show", "extra"])).rejects.toThrow("Unexpected argument: extra");
    await expect(runCli(["supervise", "install"])).rejects.toThrow("Unknown command: supervise");
    await expect(runCli(["skills", "install"])).rejects.toThrow("Unknown command: skills");
  });

  it("honors --config for config show", async () => {
    const configPath = join(home, "custom.json");
    await writeFile(configPath, JSON.stringify({ port: 9555 }));
    await runCli(["--config", configPath, "config", "show"]);
    const shown = JSON.parse(output.join("\n"));
    expect(shown.port).toBe(9555);
    expect(shown.configPath).toBe(configPath);
  });

  it("config show never prints the sender key", async () => {
    const configPath = join(home, "secret.json");
    await writeFile(
      configPath,
      JSON.stringify({
        webhookUrl: "https://hooks.example.test/hub",
        webhookSenderKey: "top-secret-key",
      })
    );
    await runCli(["--config", configPath, "config", "show"]);
    const text = output.join("\n");
    expect(text).not.toContain("top-secret-key");
    expect(JSON.parse(text).webhookSenderKey).toBe("<set>");
  });

  it("registers a project and unregisters by id", async () => {
    await runCli([
      "register", "--project", "--id", "notes", "--name", "Notes",
      "--description", "A non-daemon", "--path", app, "--category", "apps",
    ]);
    expect((await registry()).projects.notes).toEqual({
      name: "Notes",
      description: "A non-daemon",
      path: app,
      category: "apps",
    });
    expect(output.at(-1)).toBe(`registered notes in ${registryPath}`);

    await runCli(["unregister", "--id", "notes"]);
    expect((await registry()).projects).toEqual({});
    expect(output.at(-1)).toContain("removed notes from projects");
  });
});
