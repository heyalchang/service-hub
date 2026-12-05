import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PUBLIC_LAUNCHD_LABEL,
  resolveServiceHubConfig,
} from "./config.js";

const EXAMPLE_CONFIG = join(
  dirname(fileURLToPath(import.meta.url)),
  "config.example.json"
);

describe("resolveServiceHubConfig", () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "service-hub-config-"));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it("uses portable defaults", () => {
    const config = resolveServiceHubConfig({ HOME: home });
    expect(config.configPath).toBe(
      join(home, ".config", "service-hub", "config.json")
    );
    expect(config.registryPath).toBe(
      join(home, ".config", "service-hub", "registry.json")
    );
    expect(config.stateDir).toBe(
      join(home, ".local", "state", "service-hub")
    );
    expect(config.logDir).toBe(
      process.platform === "darwin"
        ? join(home, "Library", "Logs", "service-hub")
        : join(home, ".local", "state", "service-hub", "logs")
    );
    expect(config.notesPath).toBeUndefined();
    expect(config.webhookUrl).toBeUndefined();
    expect(config.webhookSenderKey).toBeUndefined();
    expect(config.notifySkipKeys).toEqual([]);
    expect(config.host).toBe("127.0.0.1");
    expect(config.port).toBe(9100);
    expect(config.launchdLabel).toBe(PUBLIC_LAUNCHD_LABEL);
  });

  it("resolves the shipped config.example.json and treats omitted webhooks as unset", () => {
    const config = resolveServiceHubConfig({
      HOME: home,
      SERVICE_HUB_CONFIG: EXAMPLE_CONFIG,
    });
    expect(config.webhookUrl).toBeUndefined();
    expect(config.webhookSenderKey).toBeUndefined();
    expect(config.notifySkipKeys).toEqual([]);
    expect(config.notesPath).toBe(join(home, "notes.md"));
    expect(config.host).toBe("127.0.0.1");
    expect(config.port).toBe(9100);
  });

  it("rejects blank webhookUrl in the file instead of treating it as unset", async () => {
    const configPath = join(home, "blank-webhook.json");
    await writeFile(
      configPath,
      JSON.stringify({ webhookUrl: "", webhookSenderKey: "" })
    );
    expect(() =>
      resolveServiceHubConfig({
        HOME: home,
        SERVICE_HUB_CONFIG: configPath,
      })
    ).toThrow("webhookUrl must be a non-empty string");
  });

  it("loads a config file, expands ~, and resolves relative paths against the file directory", async () => {
    const configPath = join(home, "config", "service-hub.json");
    await mkdir(join(home, "config"), { recursive: true });
    await writeFile(
      configPath,
      JSON.stringify({
        host: "localhost",
        port: 9200,
        registryPath: "./registry.json",
        notesPath: "~/notes.md",
        stateDir: "./state",
        logDir: "./logs",
      })
    );

    const config = resolveServiceHubConfig({
      HOME: home,
      SERVICE_HUB_CONFIG: configPath,
    });

    expect(config.host).toBe("localhost");
    expect(config.port).toBe(9200);
    expect(config.registryPath).toBe(join(home, "config", "registry.json"));
    expect(config.notesPath).toBe(join(home, "notes.md"));
    expect(config.stateDir).toBe(join(home, "config", "state"));
    expect(config.logDir).toBe(join(home, "config", "logs"));
    expect(config.configPath).toBe(configPath);
  });

  it("selects the config file from SERVICE_HUB_CONFIG", async () => {
    const configPath = join(home, "chosen.json");
    await writeFile(configPath, JSON.stringify({ port: 9333 }));
    const config = resolveServiceHubConfig({
      HOME: home,
      SERVICE_HUB_CONFIG: configPath,
    });
    expect(config.configPath).toBe(configPath);
    expect(config.port).toBe(9333);
    expect(
      resolveServiceHubConfig({ HOME: home, SERVICE_HUB_CONFIG: "" }).configPath
    ).toBe(join(home, ".config", "service-hub", "config.json"));
  });

  it("expands ~ in an explicit configPath", async () => {
    await writeFile(join(home, "tilde.json"), JSON.stringify({ port: 9103 }));
    const config = resolveServiceHubConfig({ HOME: home }, "~/tilde.json");
    expect(config.configPath).toBe(join(home, "tilde.json"));
    expect(config.port).toBe(9103);
  });

  it("lets an explicit configPath win over SERVICE_HUB_CONFIG", async () => {
    const envPath = join(home, "from-env.json");
    const explicitPath = join(home, "explicit.json");
    await writeFile(envPath, JSON.stringify({ port: 9101 }));
    await writeFile(explicitPath, JSON.stringify({ port: 9102 }));
    const config = resolveServiceHubConfig(
      { HOME: home, SERVICE_HUB_CONFIG: envPath },
      explicitPath
    );
    expect(config.configPath).toBe(explicitPath);
    expect(config.port).toBe(9102);
  });

  it("rejects invalid config JSON and ports", async () => {
    const configPath = join(home, "bad.json");
    await writeFile(configPath, "{");
    expect(() =>
      resolveServiceHubConfig({ HOME: home, SERVICE_HUB_CONFIG: configPath })
    ).toThrow("Invalid JSON");

    await writeFile(configPath, JSON.stringify({ port: 70_000 }));
    expect(() =>
      resolveServiceHubConfig({ HOME: home, SERVICE_HUB_CONFIG: configPath })
    ).toThrow("port must be an integer");
  });

  it("loads webhookUrl and webhookSenderKey from the config file", async () => {
    const configPath = join(home, "config.json");
    await writeFile(
      configPath,
      JSON.stringify({
        webhookUrl: "https://hooks.example.test/service-hub",
        webhookSenderKey: "s3cret",
      })
    );
    const config = resolveServiceHubConfig({
      HOME: home,
      SERVICE_HUB_CONFIG: configPath,
    });
    expect(config.webhookUrl).toBe("https://hooks.example.test/service-hub");
    expect(config.webhookSenderKey).toBe("s3cret");
  });

  it("ignores webhook env vars and the old webhookSecret alias: the file is the only source", async () => {
    const configPath = join(home, "config.json");
    await writeFile(
      configPath,
      JSON.stringify({
        webhookUrl: "https://file.example.test/hook",
        webhookSenderKey: "from-file",
        webhookSecret: "legacy-secret",
        notifySkipKeys: ["dashboard", "notes"],
      })
    );
    const config = resolveServiceHubConfig({
      HOME: home,
      SERVICE_HUB_CONFIG: configPath,
      SERVICE_HUB_WEBHOOK_URL: "http://127.0.0.1:9999/hook",
      SERVICE_HUB_WEBHOOK_SENDER_KEY: "from-env",
      SERVICE_HUB_NOTIFY_SKIP: "dashboard, extra",
    });
    expect(config.webhookUrl).toBe("https://file.example.test/hook");
    expect(config.webhookSenderKey).toBe("from-file");
    expect(config.notifySkipKeys).toEqual(["dashboard", "notes"]);
  });

  it("treats an explicit empty notify skip list as skip-nothing", async () => {
    const configPath = join(home, "config.json");
    await writeFile(configPath, JSON.stringify({ notifySkipKeys: [] }));
    expect(
      resolveServiceHubConfig({
        HOME: home,
        SERVICE_HUB_CONFIG: configPath,
      }).notifySkipKeys
    ).toEqual([]);
  });

  it("rejects a non-http webhook URL", async () => {
    const configPath = join(home, "bad-webhook.json");
    await writeFile(
      configPath,
      JSON.stringify({ webhookUrl: "ftp://hooks.example.test/x" })
    );
    expect(() =>
      resolveServiceHubConfig({ HOME: home, SERVICE_HUB_CONFIG: configPath })
    ).toThrow("webhookUrl must be an http(s) URL");
  });
});
