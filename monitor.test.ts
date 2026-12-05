import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PUBLIC_LAUNCHD_LABEL, type ServiceHubConfig } from "./config.js";
import {
  pendingCheckLabel,
  resetHealthCheckClock,
  runHealthCheck,
  shouldNotify,
  startMonitor,
  webhookAuthorizationHeader,
  type ServiceState,
} from "./monitor.js";

describe("monitor", () => {
  let directory: string;
  let registryPath: string;
  let server: Server;
  let port: number;
  let config: ServiceHubConfig;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "service-hub-monitor-"));
    registryPath = join(directory, "registry.json");
    server = createServer((_request, response) => {
      response.writeHead(200);
      response.end("ok");
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve)
    );
    port = (server.address() as AddressInfo).port;
    config = {
      configPath: join(directory, "config.json"),
      host: "127.0.0.1",
      port: 9100,
      registryPath,
      stateDir: join(directory, "state"),
      logDir: join(directory, "logs"),
      launchdLabel: PUBLIC_LAUNCHD_LABEL,
      notifySkipKeys: ["dashboard"],
    };
  });

  afterEach(async () => {
    resetHealthCheckClock();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve()))
    );
    await rm(directory, { recursive: true, force: true });
  });

  async function writeRegistry(service: Record<string, unknown>) {
    await writeFile(
      registryPath,
      JSON.stringify({ services: { example: service } })
    );
  }

  it("retains state and heartbeat history when registry loading fails", async () => {
    const state = new Map<string, ServiceState>([
      [
        "example",
        {
          key: "example",
          name: "Existing",
          port,
          up: true,
          since: "2026-01-01T00:00:00.000Z",
          lastChecked: "2026-01-01T00:00:00.000Z",
        },
      ],
    ]);
    await writeFile(registryPath, "{");
    const heartbeat = join(config.stateDir, "heartbeat.jsonl");
    await mkdir(config.stateDir, { recursive: true });
    await writeFile(
      heartbeat,
      `${JSON.stringify({
        timestamp: "2026-01-01T00:00:00.000Z",
        services: [],
      })}\n`
    );
    const before = await readFile(heartbeat, "utf8");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    await runHealthCheck(config, state);

    expect(state.get("example")?.name).toBe("Existing");
    expect(await readFile(heartbeat, "utf8")).toBe(before);
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("Registry unavailable")
    );
    error.mockRestore();
  });

  it("refreshes descriptive metadata while preserving since", async () => {
    await writeRegistry({
      name: "Renamed",
      port,
      health: "/health",
      description: "new description",
      category: "apps",
    });
    const since = "2026-01-01T00:00:00.000Z";
    const state = new Map<string, ServiceState>([
      [
        "example",
        {
          key: "example",
          name: "Old",
          port,
          health: "/health",
          description: "old description",
          up: true,
          since,
          lastChecked: since,
        },
      ],
    ]);

    await runHealthCheck(config, state);

    expect(state.get("example")).toMatchObject({
      name: "Renamed",
      description: "new description",
      category: "apps",
      since,
      up: true,
    });
  });

  it("resets since when the probed endpoint changes", async () => {
    await writeRegistry({
      name: "Example",
      port,
      health: "/new-health",
    });
    const since = "2026-01-01T00:00:00.000Z";
    const state = new Map<string, ServiceState>([
      [
        "example",
        {
          key: "example",
          name: "Example",
          port,
          health: "/health",
          up: true,
          since,
          lastChecked: since,
        },
      ],
    ]);

    await runHealthCheck(config, state);

    expect(state.get("example")?.since).not.toBe(since);
  });

  it("treats a missing registry as healthy empty state", async () => {
    const state = new Map<string, ServiceState>([
      [
        "old",
        {
          name: "Old",
          port: 1,
          up: false,
          since: "2026-01-01T00:00:00.000Z",
          lastChecked: "2026-01-01T00:00:00.000Z",
        },
      ],
    ]);

    await runHealthCheck(config, state);

    expect(state.size).toBe(0);
    const heartbeat = join(config.stateDir, "heartbeat.jsonl");
    expect((await stat(heartbeat)).isFile()).toBe(true);
    expect(JSON.parse((await readFile(heartbeat, "utf8")).trim()).services).toEqual(
      []
    );
  });

  it("returns an idempotent stop handle", async () => {
    const handle = startMonitor(config, new Map());
    await handle.initialCheck;
    expect(() => {
      handle.stop();
      handle.stop();
    }).not.toThrow();
  });

  it("labels a pending row with the next observer check window", () => {
    expect(pendingCheckLabel(undefined, 0)).toBe(
      "pending — next check within 5 min"
    );
    expect(pendingCheckLabel(60_000, 0)).toBe("pending — next check in 1 min");
    expect(pendingCheckLabel(30_000, 0)).toBe(
      "pending — next check in under 1 min"
    );
    expect(pendingCheckLabel(180_000, 0)).toBe("pending — next check in 3 min");
    expect(pendingCheckLabel(0, 10)).toBe("pending — checking");
  });

  it("notifies only on an observed up → down flip outside the skip list", () => {
    const previousUp: ServiceState = {
      key: "hello",
      name: "Hello",
      port: 9199,
      up: true,
      since: "2026-01-01T00:00:00.000Z",
      lastChecked: "2026-01-01T00:00:00.000Z",
    };
    const previousDown = { ...previousUp, up: false };
    expect(shouldNotify({ key: "hello" }, previousUp, false)).toBe(true);
    expect(shouldNotify({ key: "hello" }, previousDown, true)).toBe(false);
    expect(shouldNotify({ key: "hello" }, previousDown, false)).toBe(false);
    expect(shouldNotify({ key: "hello" }, undefined, false)).toBe(false);
    expect(shouldNotify({ key: "dashboard" }, previousUp, false)).toBe(true);
    expect(
      shouldNotify({ key: "hello" }, previousUp, false, [
        "dashboard",
        "hello",
      ])
    ).toBe(false);
    expect(shouldNotify({ key: "dashboard" }, previousUp, false, ["dashboard"])).toBe(
      false
    );
    expect(shouldNotify({ key: "dashboard" }, previousUp, false, [])).toBe(true);
  });

  it("turns a sender key into Authorization: Bearer", () => {
    expect(webhookAuthorizationHeader("ops-sender-key")).toBe(
      "Bearer ops-sender-key"
    );
    expect(webhookAuthorizationHeader("Bearer already-prefixed")).toBe(
      "Bearer already-prefixed"
    );
    expect(
      webhookAuthorizationHeader("Authorization: Bearer pasted-header")
    ).toBe("Bearer pasted-header");
  });

  it("does not webhook on the first observation of a down service", async () => {
    const posts: unknown[] = [];
    const webhook = createServer((_request, response) => {
      posts.push(true);
      response.writeHead(204);
      response.end();
    });
    await new Promise<void>((resolve) =>
      webhook.listen(0, "127.0.0.1", resolve)
    );
    const webhookPort = (webhook.address() as AddressInfo).port;
    config = {
      ...config,
      webhookUrl: `http://127.0.0.1:${webhookPort}/hook`,
    };
    await writeRegistry({ name: "Example", port: 1 });

    await runHealthCheck(config, new Map());

    expect(posts).toHaveLength(0);
    await new Promise<void>((resolve, reject) =>
      webhook.close((error) => (error ? reject(error) : resolve()))
    );
  });

  it("stays quiet when no webhook is configured, including on a red flip", async () => {
    await writeRegistry({ name: "Example", port: 1 });
    const state = new Map<string, ServiceState>([
      [
        "example",
        {
          key: "example",
          name: "Example",
          port: 1,
          up: true,
          since: "2026-01-01T00:00:00.000Z",
          lastChecked: "2026-01-01T00:00:00.000Z",
        },
      ],
    ]);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await runHealthCheck(config, state);

    expect(state.get("example")?.up).toBe(false);
    expect(error).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining("UP → DOWN"));
    error.mockRestore();
    log.mockRestore();
  });

  it("POSTs once per red flip, skips an explicit skip-list key, and stays quiet on recovery", async () => {
    const posts: { body: unknown; authorization?: string }[] = [];
    const webhook = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        posts.push({
          body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
          authorization: request.headers.authorization,
        });
        response.writeHead(204);
        response.end();
      });
    });
    await new Promise<void>((resolve) =>
      webhook.listen(0, "127.0.0.1", resolve)
    );
    const webhookPort = (webhook.address() as AddressInfo).port;
    config = {
      ...config,
      webhookUrl: `http://127.0.0.1:${webhookPort}/hook`,
      webhookSenderKey: "ops-sender-key",
    };

    await writeFile(
      registryPath,
      JSON.stringify({
        services: {
          example: { name: "Example", port: 1, health: "/health" },
          dashboard: {
            name: "Dashboard",
            port: 1,
            health: "/health",
          },
        },
      })
    );
    const since = "2026-01-01T00:00:00.000Z";
    const state = new Map<string, ServiceState>([
      [
        "example",
        {
          key: "example",
          name: "Example",
          port: 1,
          up: true,
          since,
          lastChecked: since,
        },
      ],
      [
        "dashboard",
        {
          key: "dashboard",
          name: "Dashboard",
          port: 1,
          up: true,
          since,
          lastChecked: since,
        },
      ],
    ]);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await runHealthCheck(config, state);
    expect(state.get("example")?.up).toBe(false);
    expect(state.get("dashboard")?.up).toBe(false);
    expect(posts).toHaveLength(1);
    expect(posts[0].authorization).toBe("Bearer ops-sender-key");
    expect(posts[0].body).toMatchObject({
      id: "example",
      name: "Example",
      port: 1,
      from: "up",
      to: "down",
      health: "/health",
    });
    const body = posts[0].body as Record<string, unknown>;
    expect(typeof body.ts).toBe("string");
    expect(body).toHaveProperty("detail");
    expect(JSON.stringify(body)).not.toContain("ops-sender-key");
    expect(body).not.toHaveProperty("key");
    expect(body).not.toHaveProperty("previousStatus");
    expect(body).not.toHaveProperty("webhookSenderKey");

    await runHealthCheck(config, state);
    expect(posts).toHaveLength(1);

    await writeFile(
      registryPath,
      JSON.stringify({
        services: {
          example: { name: "Example", port },
          dashboard: {
            name: "Dashboard",
            port,
            health: "/health",
          },
        },
      })
    );

    await runHealthCheck(config, state);
    expect(state.get("example")?.up).toBe(true);
    expect(posts).toHaveLength(1);

    log.mockRestore();
    await new Promise<void>((resolve, reject) =>
      webhook.close((error) => (error ? reject(error) : resolve()))
    );
  });

  it("does not fail the poll when a configured webhook errors", async () => {
    const webhook = createServer((_request, response) => {
      response.writeHead(500);
      response.end("no");
    });
    await new Promise<void>((resolve) =>
      webhook.listen(0, "127.0.0.1", resolve)
    );
    const webhookPort = (webhook.address() as AddressInfo).port;
    config = {
      ...config,
      webhookUrl: `http://127.0.0.1:${webhookPort}/hook`,
    };
    await writeRegistry({ name: "Example", port: 1 });
    const state = new Map<string, ServiceState>([
      [
        "example",
        {
          key: "example",
          name: "Example",
          port: 1,
          up: true,
          since: "2026-01-01T00:00:00.000Z",
          lastChecked: "2026-01-01T00:00:00.000Z",
        },
      ],
    ]);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await expect(runHealthCheck(config, state)).resolves.toBeUndefined();
    expect(state.get("example")?.up).toBe(false);
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("Webhook 500")
    );

    error.mockRestore();
    log.mockRestore();
    await new Promise<void>((resolve, reject) =>
      webhook.close((error) => (error ? reject(error) : resolve()))
    );
  });
});
