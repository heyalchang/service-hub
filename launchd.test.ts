import { describe, expect, it } from "vitest";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import {
  PUBLIC_LAUNCHD_LABEL,
  type ServiceHubConfig,
} from "./config.js";
import {
  launchAgentPath,
  isLaunchAgentNotFoundError,
  portInUse,
  renderLaunchAgentPlist,
  stableHomebrewExecutable,
  stableHomebrewPath,
  stableNodeExecutable,
  waitForLaunchAgentUnloaded,
} from "./launchd.js";

describe("launchd generation", () => {
  const config: ServiceHubConfig = {
    configPath: "/tmp/config & settings.json",
    host: "127.0.0.1",
    port: 9100,
    registryPath: "/tmp/registry.json",
    stateDir: "/tmp/state",
    logDir: "/tmp/logs",
    launchdLabel: PUBLIC_LAUNCHD_LABEL,
    notifySkipKeys: ["dashboard"],
  };

  it("points at the installed CLI with the public label and external logs", () => {
    const plist = renderLaunchAgentPlist(
      config,
      "/opt/homebrew/bin/node",
      "/opt/npm/lib/node_modules/@heyalchang/service-hub/dist/cli.js"
    );

    expect(plist).toContain(`<string>${PUBLIC_LAUNCHD_LABEL}</string>`);
    expect(plist).toContain("<string>/opt/homebrew/bin/node</string>");
    expect(plist).toContain("dist/cli.js");
    expect(plist).toContain("<string>serve</string>");
    expect(plist).toContain("/tmp/logs/server.stdout.log");
    expect(plist).toContain("/tmp/config &amp; settings.json");
    expect(plist).not.toContain("npx");
    expect(plist).not.toContain("WorkingDirectory");
    expect(plist).not.toContain("ProcessType");
  });

  it("uses the public label for the per-user LaunchAgents path", () => {
    expect(launchAgentPath(PUBLIC_LAUNCHD_LABEL, "/Users/tester")).toBe(
      join(
        "/Users/tester",
        "Library",
        "LaunchAgents",
        `${PUBLIC_LAUNCHD_LABEL}.plist`
      )
    );
  });

  it("keeps a stable executable path outside a Homebrew Cellar", () => {
    expect(
      stableNodeExecutable(
        "/opt/homebrew/Cellar/node@24/24.15.0/bin/node",
        () => true
      )
    ).toBe("/opt/homebrew/opt/node@24/bin/node");
    expect(stableNodeExecutable("/usr/local/bin/node")).toBe(
      "/usr/local/bin/node"
    );
    expect(
      stableHomebrewExecutable(
        "/opt/homebrew/Cellar/python@3.12/3.12.4/bin/python3",
        () => true
      )
    ).toBe("/opt/homebrew/opt/python@3.12/bin/python3");
    expect(
      stableHomebrewPath(
        "/opt/homebrew/Cellar/service-hub/1.4.0/libexec/lib/node_modules/@heyalchang/service-hub/dist/cli.js",
        () => true
      )
    ).toBe(
      "/opt/homebrew/opt/service-hub/libexec/lib/node_modules/@heyalchang/service-hub/dist/cli.js"
    );
  });

  it("detects a port that already has a listener", async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    try {
      await expect(portInUse("127.0.0.1", port)).resolves.toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    await expect(portInUse("127.0.0.1", port)).resolves.toBe(false);
  });

  it("recognizes only launchctl's expected missing-service response", () => {
    expect(
      isLaunchAgentNotFoundError({
        stderr: `Bad request.\nCould not find service "${PUBLIC_LAUNCHD_LABEL}"`,
      })
    ).toBe(true);
    expect(
      isLaunchAgentNotFoundError({ stderr: "Operation not permitted" })
    ).toBe(false);
  });

  it("polls boundedly until launchd reports the job absent", async () => {
    const loaded = [true, true, false];
    const sleeps: number[] = [];
    await waitForLaunchAgentUnloaded(config, {
      timeoutMs: 300,
      pollMs: 100,
      status: async () => ({ loaded: loaded.shift() ?? false }),
      sleep: async (milliseconds) => {
        sleeps.push(milliseconds);
      },
    });
    expect(sleeps).toEqual([100, 100]);
  });

  it("fails clearly when launchd teardown does not finish", async () => {
    await expect(
      waitForLaunchAgentUnloaded(config, {
        timeoutMs: 200,
        pollMs: 100,
        status: async () => ({ loaded: true }),
        sleep: async () => {},
      })
    ).rejects.toThrow(`Timed out after 200ms`);
  });
});
