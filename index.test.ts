import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync } from "node:fs";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "test/fixtures");
const BASIC_REGISTRY = join(FIXTURES, "registry-basic.json");
const NOTES_FIXTURE = join(FIXTURES, "notes.md");

// Point off live config before loading the module under test.
process.env.NODE_ENV = "test";
process.env.HOME = mkdtempSync(join(tmpdir(), "service-hub-index-home-"));
process.env.SERVICE_HUB_CONFIG = join(process.env.HOME, "no-config.json");

import type { ServiceState, Service } from "./index.js";
import {
  resolveServiceHubConfig,
  type ServiceHubConfig,
} from "./config.js";
import { HEALTH_TIMEOUT_MS, probeHealth } from "./monitor.js";

const {
  loadRegistry,
  validateRegistry,
  checkHealth,
  renderHtml,
  escHtml,
  createApp,
  servicePortalUrl,
  dashboardStates,
  pruneHeartbeatLog,
  serviceStateKey,
} = await import("./index.js");

const cfg = (over: Partial<ServiceHubConfig>) => ({
  ...resolveServiceHubConfig(),
  ...over,
});

// --- loadRegistry via configured path ---

describe("loadRegistry", () => {
  it("reads object-shaped services from the configured registry", async () => {
    const result = await loadRegistry(BASIC_REGISTRY);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.services).toHaveLength(2);
    expect(result.services.map((s) => s.key).sort()).toEqual(["app", "hub"]);
    expect(result.services.find((s) => s.key === "hub")?.name).toBe("Hub");
    expect(result.projects).toHaveLength(1);
    expect(result.projects[0].name).toBe("Scratch");
  });

  it("reports a missing registry file distinctly", async () => {
    const missing = join(FIXTURES, "does-not-exist.json");
    await expect(loadRegistry(missing)).resolves.toEqual({
      status: "missing",
      path: missing,
    });
  });
});

// --- validateRegistry ---

describe("validateRegistry", () => {
  it("accepts valid object-format registry", () => {
    const reg = {
      services: {
        hub: { name: "Hub", port: 9100 },
      },
    };
    const result = validateRegistry(reg);
    expect(result.valid).toBe(true);
    expect(result.errors).toHaveLength(0);
  });

  it("rejects array-format services", () => {
    const reg = {
      services: [{ name: "Hub", port: 9100 }],
    };
    const result = validateRegistry(reg);
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toContain("object");
  });

  it("rejects null input", () => {
    const result = validateRegistry(null);
    expect(result.valid).toBe(false);
  });

  it("rejects missing services field", () => {
    const result = validateRegistry({ range: [9100, 9199] });
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toContain("services");
  });

  it("rejects non-object services value", () => {
    const result = validateRegistry({ services: "nope" });
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toContain("object");
  });

  it("rejects service missing name", () => {
    const reg = { services: { x: { port: 9100 } } };
    const result = validateRegistry(reg);
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toContain("name");
  });

  it("rejects a health value that is not a local path", () => {
    const result = validateRegistry({
      services: { hub: { name: "Hub", port: 9100, health: "@evil.example/" } },
    });
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toContain("'health' must be a path");
    expect(
      validateRegistry({
        services: { hub: { name: "Hub", port: 9100, health: "/healthz" } },
      }).valid
    ).toBe(true);
  });

  it("rejects service missing port", () => {
    const reg = { services: { x: { name: "Hub" } } };
    const result = validateRegistry(reg);
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toContain("port");
  });

  it("rejects malformed JSON (not an object)", () => {
    const result = validateRegistry("not an object");
    expect(result.valid).toBe(false);
  });

  it("ignores unknown fields on services", () => {
    const reg = {
      services: {
        hub: { name: "Hub", port: 9100, skipStaleCheck: true, extra: 1 },
      },
    };
    expect(validateRegistry(reg).valid).toBe(true);
  });

  it("rejects malformed project entries", () => {
    expect(
      validateRegistry({ services: {}, projects: { broken: "nope" } }).valid
    ).toBe(false);
    expect(
      validateRegistry({
        services: {},
        projects: { broken: { name: "Broken", port: 70_000 } },
      }).valid
    ).toBe(false);
  });
});

// --- checkHealth (real local HTTP server) ---

describe("checkHealth", () => {
  let server: Server;
  let port: number;

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === "/login-redirect") {
        res.writeHead(303, { location: "/health" });
        res.end();
        return;
      }
      if (req.url === "/health" || req.url === "/api/stats") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("ok");
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  });

  it("returns up:true for a responding service", async () => {
    const result = await checkHealth({ name: "test", port });
    expect(result.up).toBe(true);
    expect(result.responseMs).toBeGreaterThanOrEqual(0);
  });

  it("returns up:false for a dead port", async () => {
    const result = await checkHealth({ name: "dead", port: 1 });
    expect(result.up).toBe(false);
  }, 10_000);

  it("waits fifteen seconds before calling a service down", () => {
    expect(HEALTH_TIMEOUT_MS).toBe(15_000);
  });

  it("returns up:false on timeout", async () => {
    const hang = createServer(() => {
      /* never respond */
    });
    await new Promise<void>((resolve) => hang.listen(0, "127.0.0.1", resolve));
    const hangPort = (hang.address() as AddressInfo).port;
    try {
      const result = await probeHealth(hangPort, "/health", 300);
      expect(result.status).toBeUndefined();
      expect(result.error).toBe("no response within 0.3s");
      expect(result.ms).toBeGreaterThanOrEqual(250);
    } finally {
      await new Promise<void>((resolve, reject) =>
        hang.close((err) => (err ? reject(err) : resolve()))
      );
    }
  }, 10_000);

  it("does not follow a redirect to a healthy page", async () => {
    const result = await checkHealth({ name: "redirect", port, health: "/login-redirect" });
    expect(result.up).toBe(false);
  });

  it("uses custom health path", async () => {
    const result = await checkHealth({ name: "custom", port, health: "/api/stats" });
    expect(result.up).toBe(true);
  });
});

// --- escHtml ---

describe("escHtml", () => {
  it("escapes single quotes", () => {
    expect(escHtml("it's")).toBe("it&#39;s");
  });
  it("escapes all HTML special characters", () => {
    expect(escHtml('<script>"&')).toBe("&lt;script&gt;&quot;&amp;");
  });

  it("passes through safe strings", () => {
    expect(escHtml("hello world")).toBe("hello world");
  });
});

// --- serviceStateKey ---

describe("serviceStateKey", () => {
  it("prefers registry key over port", () => {
    expect(serviceStateKey({ key: "hub", port: 9100 })).toBe("hub");
    expect(serviceStateKey({ port: 9100 })).toBe("9100");
  });
});

// --- pruneHeartbeatLog ---

describe("pruneHeartbeatLog", () => {
  it("keeps entries within 24h and drops older and unparseable lines", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sh-hb-"));
    const logPath = join(dir, "heartbeat.jsonl");
    const now = new Date("2026-07-22T15:00:00.000Z");
    const recent = new Date(now.getTime() - 2 * 60 * 60 * 1000).toISOString();
    const old = new Date(now.getTime() - 30 * 60 * 60 * 1000).toISOString();
    await writeFile(
      logPath,
      [
        JSON.stringify({ timestamp: old, services: [] }),
        "this is not json",
        JSON.stringify({ timestamp: recent, services: [{ name: "x", up: true }] }),
        "",
      ].join("\n") + "\n"
    );

    await pruneHeartbeatLog(logPath, now);

    const out = await readFile(logPath, "utf-8");
    const lines = out.trim().split("\n").filter(Boolean);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]).timestamp).toBe(recent);

    await rm(dir, { recursive: true, force: true });
  });
});

// --- dashboardStates / pending rows ---

describe("dashboardStates", () => {
  const registrySvcs: Service[] = [
    { key: "hub", name: "Hub", port: 9100, category: "tools" },
    { key: "app", name: "App", port: 9101, category: "apps" },
  ];

  it("renders pending for registry services with no monitor state", () => {
    const states = dashboardStates(registrySvcs, new Map());
    expect(states).toHaveLength(2);
    expect(states.every((s) => s.pending === true)).toBe(true);

    const html = renderHtml(states, [], null);
    expect(html).toMatch(/pending — next check/);
    expect(html).toContain('<span class="state-info">');
    expect(html).toContain('class="dot pending"');
    expect(html).toContain("Hub");
    expect(html).not.toContain('class="dot up"');
    expect(html).not.toContain('class="dot down"');
  });

  it("renders up/down once monitor state exists", () => {
    const now = new Date().toISOString();
    const map = new Map<string, ServiceState>([
      [
        "hub",
        {
          key: "hub",
          name: "Hub",
          port: 9100,
          category: "tools",
          up: true,
          since: now,
          lastChecked: now,
        },
      ],
      [
        "app",
        {
          key: "app",
          name: "App",
          port: 9101,
          category: "apps",
          up: false,
          since: now,
          lastChecked: now,
        },
      ],
    ]);
    const states = dashboardStates(registrySvcs, map);
    expect(states.every((s) => !s.pending)).toBe(true);
    const html = renderHtml(states, [], null);
    expect(html).toContain('class="dot up"');
    expect(html).toContain('class="dot down"');
    expect(html).not.toContain(">pending<");
  });
});

// --- renderHtml ---

describe("renderHtml", () => {
  const now = new Date().toISOString();

  it("renders all services", () => {
    const states: ServiceState[] = [
      { name: "Hub", port: 9100, up: true, since: now, lastChecked: now },
      { name: "App", port: 9101, up: false, since: now, lastChecked: now, description: "An app" },
    ];
    const html = renderHtml(states, [], null);
    expect(html).toContain("Hub");
    expect(html).toContain("App");
    expect(html).toContain(":9100");
    expect(html).toContain(":9101");
    expect(html).toContain('class="dot up"');
    expect(html).toContain('class="dot down"');
    expect(html).toContain("An app");
  });

  it("handles empty list", () => {
    const html = renderHtml([], [], null);
    expect(html).toContain("no services in registry");
  });

  it("shows the last sweep as a clock time", () => {
    const states: ServiceState[] = [
      { name: "Hub", port: 9100, up: true, since: now, lastChecked: new Date(Date.now() - 85 * 60_000).toISOString() },
    ];
    const html = renderHtml(states, [], null);
    expect(html).toMatch(/last checked \d{1,2}:\d{2}\s[AP]M \(1h 25m ago\) &mdash;/);
  });

  it("says not yet checked before the first sweep", () => {
    const states: ServiceState[] = [
      { name: "Hub", port: 9100, up: false, pending: true, since: "", lastChecked: "" },
    ];
    const html = renderHtml(states, [], null);
    expect(html).toContain("not yet checked");
    expect(html).not.toContain("last checked");
  });

  it("escapes HTML in service names and hrefs", () => {
    const states: ServiceState[] = [
      {
        name: "<script>alert(1)</script>",
        port: 9100,
        up: true,
        since: now,
        lastChecked: now,
        url: 'http://x.test/"onclick=alert(1)',
      },
    ];
    const html = renderHtml(states, [], null);
    expect(html).not.toContain("<script>alert");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain('href="http://x.test/&quot;onclick=alert(1)"');
  });

  it("omits notes section when notes is null", () => {
    const html = renderHtml([], [], null);
    expect(html).not.toContain('class="notes"');
  });

  it("renders notes with basename heading and escaped content", () => {
    const html = renderHtml([], [], "# Notes\n<script>x</script>", false, {}, "notes.md");
    expect(html).toContain('class="notes"');
    expect(html).toContain("<h2>notes.md</h2>");
    expect(html).toContain("# Notes");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>x</script>");
  });

  it("shows uptime/downtime duration", () => {
    const states: ServiceState[] = [
      { name: "Hub", port: 9100, up: true, since: now, lastChecked: now },
    ];
    const html = renderHtml(states, [], null);
    expect(html).toContain("up ");
  });

  it("shows the empty state when every project is hidden by the default filter", () => {
    const html = renderHtml([], [{ name: "Notes", key: "notes" }], null);
    expect(html).toContain("no services in registry");
    const all = renderHtml([], [{ name: "Notes", key: "notes" }], null, true);
    expect(all).toContain("Notes");
  });
});

describe("servicePortalUrl", () => {
  it("uses the registry url when set and localhost:<port> otherwise", () => {
    expect(servicePortalUrl({ port: 9113, url: "http://demo.test/dashboard" })).toBe(
      "http://demo.test/dashboard"
    );
    expect(servicePortalUrl({ port: 9113 })).toBe("http://localhost:9113/");
  });

  it("ignores registry urls that are not http(s)", () => {
    expect(
      servicePortalUrl({ port: 9113, url: "javascript:alert(1)" })
    ).toBe("http://localhost:9113/");
    const html = renderHtml(
      [],
      [{ key: "p", name: "P", url: "javascript:alert(1)", port: 9200 }],
      null,
      false
    );
    expect(html).not.toContain("javascript:");
    expect(html).toContain("http://localhost:9200/");
  });
});

// --- Hono routes ---

describe("API routes", () => {
  let liveServer: Server;
  let livePort: number;
  let tmpDir: string;
  let liveRegistryPath: string;
  let deadRegistryPath: string;
  let invalidRegistryPath: string;

  beforeAll(async () => {
    liveServer = createServer((req, res) => {
      if (req.url === "/health") {
        res.writeHead(200);
        res.end("ok");
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => liveServer.listen(0, "127.0.0.1", resolve));
    livePort = (liveServer.address() as AddressInfo).port;

    tmpDir = await mkdtemp(join(tmpdir(), "sh-api-"));
    liveRegistryPath = join(tmpDir, "live-registry.json");
    deadRegistryPath = join(tmpDir, "dead-registry.json");
    invalidRegistryPath = join(tmpDir, "invalid-registry.json");

    await writeFile(
      liveRegistryPath,
      JSON.stringify({
        services: {
          live: {
            name: "LiveSvc",
            port: livePort,
            health: "/health",
            category: "tools",
          },
        },
      })
    );

    // Port 1 is privileged and nothing should accept plain HTTP health there.
    await writeFile(
      deadRegistryPath,
      JSON.stringify({
        services: {
          dead: {
            name: "DeadSvc",
            port: 1,
            category: "tools",
          },
        },
      })
    );
    await writeFile(invalidRegistryPath, "{");
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      liveServer.close((err) => (err ? reject(err) : resolve()))
    );
    await rm(tmpDir, { recursive: true, force: true });
  });

  it("GET /api/status returns JSON with services array", async () => {
    const app = createApp(cfg({ registryPath: BASIC_REGISTRY }));
    const res = await app.request("/api/status");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toHaveProperty("services");
    expect(body).toHaveProperty("timestamp");
    expect(Array.isArray(body.services)).toBe(true);
  });

  it("GET /api/status reports the state map given to createApp, not a shared global", async () => {
    const own = new Map<string, ServiceState>();
    own.set("hub", {
      key: "hub",
      name: "Hub",
      port: 9100,
      up: true,
      since: "2026-01-01T00:00:00.000Z",
      lastChecked: "2026-01-01T00:00:00.000Z",
    });
    const app = createApp(cfg({ registryPath: BASIC_REGISTRY }), own);
    const body = await (await app.request("/api/status")).json();
    expect(body.services).toEqual([
      { name: "Hub", port: 9100, up: true, since: "2026-01-01T00:00:00.000Z", lastChecked: "2026-01-01T00:00:00.000Z" },
      { name: "App", port: 9101, pending: true },
    ]);
    const other = createApp(cfg({ registryPath: BASIC_REGISTRY }), new Map());
    expect((await (await other.request("/api/status")).json()).services).toEqual([
      { name: "Hub", port: 9100, pending: true },
      { name: "App", port: 9101, pending: true },
    ]);
  });

  it("GET /api/status lists nothing for a missing registry, whatever the state map holds", async () => {
    const own = new Map<string, ServiceState>();
    own.set("hub", { key: "hub", name: "Hub", port: 9100, up: true, since: "", lastChecked: "" });
    const app = createApp(cfg({ registryPath: join(tmpDir, "no-such-registry.json") }), own);
    expect((await (await app.request("/api/status")).json()).services).toEqual([]);
  });

  it("GET /api/status returns 503 for an invalid registry, not the last poll", async () => {
    const own = new Map<string, ServiceState>();
    own.set("hub", { key: "hub", name: "Hub", port: 9100, up: true, since: "", lastChecked: "" });
    const res = await createApp(cfg({ registryPath: invalidRegistryPath }), own).request("/api/status");
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.registryError.path).toBe(invalidRegistryPath);
    expect(body).not.toHaveProperty("services");
  });

  it("GET /api/selftest passes against a live fixture service", async () => {
    const app = createApp(cfg({ registryPath: liveRegistryPath }));
    const res = await app.request("/api/selftest");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.pass).toBe(true);
    const byName = Object.fromEntries(
      body.checks.map(
        (c: { check: string; pass: boolean; key?: string }) => [c.check, c]
      )
    );
    expect(byName.registry_readable.pass).toBe(true);
    expect(byName.registry_schema.pass).toBe(true);
    expect(byName["health:LiveSvc"].pass).toBe(true);
    expect(byName["health:LiveSvc"].key).toBe("live");
  });

  it("GET /api/selftest fails health for an unreachable port", async () => {
    const app = createApp(cfg({ registryPath: deadRegistryPath }));
    const res = await app.request("/api/selftest");
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.pass).toBe(false);
    const health = body.checks.find((c: { check: string }) => c.check === "health:DeadSvc");
    expect(health?.pass).toBe(false);
  }, 10_000);

  it("GET /api/selftest treats a missing registry as healthy empty state", async () => {
    const app = createApp(
      cfg({ registryPath: join(tmpDir, "missing-registry.json") })
    );
    const res = await app.request("/api/selftest");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.pass).toBe(true);
    expect(
      body.checks.every(
        (check: { detail?: string }) =>
          check.detail?.includes("treated as an empty registry") === true
      )
    ).toBe(true);
  });

  it("GET /api/selftest returns 503 for an invalid registry", async () => {
    const app = createApp(cfg({ registryPath: invalidRegistryPath }));
    const res = await app.request("/api/selftest");
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.pass).toBe(false);
    expect(
      body.checks.find(
        (check: { check: string }) => check.check === "registry_schema"
      )?.detail
    ).toContain("Invalid JSON");
  });

  it("GET / returns HTML dashboard with pending rows when monitor is empty", async () => {
    const app = createApp(cfg({ registryPath: BASIC_REGISTRY }));
    const res = await app.request("/");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("service hub");
    expect(html).toContain("Hub");
    expect(html).toContain("pending");
    expect(html).toContain('class="dot pending"');
  });

  it("GET / gives a first-use hint for a missing registry", async () => {
    const missingPath = join(tmpDir, "first-use-registry.json");
    const app = createApp(cfg({ registryPath: missingPath }));
    const res = await app.request("/");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain(missingPath);
    expect(html).toContain("service-hub register --id example");
    expect(html).toContain("--path");
    expect(html).not.toContain("service.json");
  });

  it("GET / returns an actionable 503 for an invalid registry", async () => {
    const app = createApp(cfg({ registryPath: invalidRegistryPath }));
    const res = await app.request("/");
    expect(res.status).toBe(503);
    const html = await res.text();
    expect(html).toContain("registry unavailable");
    expect(html).toContain(invalidRegistryPath);
    expect(html).toContain("Invalid JSON");
  });

  it("GET / omits notes section when notesPath is unset", async () => {
    const app = createApp(cfg({ registryPath: BASIC_REGISTRY }));
    const html = await (await app.request("/")).text();
    expect(html).not.toContain('class="notes"');
  });

  it("GET / renders notesPath contents escaped with basename heading", async () => {
    const app = createApp(
      cfg({ registryPath: BASIC_REGISTRY, notesPath: NOTES_FIXTURE })
    );
    const html = await (await app.request("/")).text();
    expect(html).toContain('class="notes"');
    expect(html).toContain("<h2>notes.md</h2>");
    expect(html).toContain("# Notes");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>alert");
  });

});
