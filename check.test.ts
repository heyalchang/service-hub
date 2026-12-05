import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  checkInstallation,
  evaluateProject,
  evaluateService,
  formatResults,
  owningLabel,
  resultLevel,
  type ServiceFacts,
} from "./check.js";

const LABEL = "com.me.demo";

function facts(overrides: Partial<ServiceFacts> = {}): ServiceFacts {
  return {
    key: "demo",
    entry: { name: "Demo", port: 9142, health: "/health", path: "/apps/demo" },
    hubPort: 9100,
    label: LABEL,
    plist: {
      path: `/Users/me/Library/LaunchAgents/${LABEL}.plist`,
      value: {
        Label: LABEL,
        ProgramArguments: ["/opt/homebrew/opt/node@24/bin/node", "server.js"],
        WorkingDirectory: "/apps/demo",
        EnvironmentVariables: { PORT: "9142" },
        RunAtLoad: true,
        KeepAlive: true,
        StandardErrorPath: "/Users/me/Library/Logs/service-hub/demo/server.stderr.log",
      },
    },
    program: {
      path: "/opt/homebrew/opt/node@24/bin/node",
      exists: true,
      executable: true,
      realpath: "/opt/homebrew/Cellar/node@24/24.1.0/bin/node",
    },
    workingDirectoryExists: true,
    workingDirectoryReal: "/apps/demo",
    entryPathReal: "/apps/demo",
    job: { loaded: true, state: "running", pid: 501, runs: 1 },
    listeners: [{ pid: 501, ownerLabel: LABEL }],
    health: { url: "http://127.0.0.1:9142/health", status: 200, ms: 4 },
    ...overrides,
  };
}

function level(all: ReturnType<typeof evaluateService>, check: string) {
  return all.find((item) => item.check === check)?.level;
}

describe("evaluateService", () => {
  it("passes a healthy generated job", () => {
    const findings = evaluateService(facts());
    expect(findings.every((item) => item.level === "ok")).toBe(true);
  });

  it("fails a registry conflict and an entry on the hub's port", () => {
    expect(level(evaluateService(facts({ conflict: "Port 9142 is already used" })), "registry")).toBe("fail");
    const onHub = facts({ entry: { name: "Demo", port: 9100, health: "/health" } });
    expect(level(evaluateService(onHub), "registry")).toBe("fail");
  });

  it("fails a missing or unlintable plist and warns on a symlinked one", () => {
    expect(level(evaluateService(facts({ plist: undefined })), "plist")).toBe("fail");
    const base = facts().plist!;
    expect(level(evaluateService(facts({ plist: { ...base, lintError: "bad" } })), "plist")).toBe("fail");
    expect(
      level(evaluateService(facts({ plist: { ...base, symlinkTarget: "/apps/demo/launchd/x.plist" } })), "plist")
    ).toBe("warn");
  });

  it("checks the program launchd will exec", () => {
    const withProgram = (path: string, realpath = path, exists = true) =>
      evaluateService(
        facts({
          plist: { ...facts().plist!, value: { ...facts().plist!.value, ProgramArguments: [path] } },
          program: { path, exists, executable: exists, realpath },
        })
      );
    expect(level(withProgram("/nope/node", "/nope/node", false), "program")).toBe("fail");
    expect(level(withProgram("/Users/me/.asdf/shims/node"), "program")).toBe("warn");
    expect(level(withProgram("/opt/homebrew/Cellar/node/25.0.0/bin/node"), "program")).toBe("warn");
    expect(
      level(withProgram("/opt/homebrew/bin/node", "/opt/homebrew/Cellar/node/25.0.0/bin/node"), "program")
    ).toBe("warn");
    expect(level(withProgram("/bin/sh"), "program")).toBe("ok");
    const bare = evaluateService(
      facts({ plist: { ...facts().plist!, value: { ...facts().plist!.value, ProgramArguments: ["node"] } }, program: undefined })
    );
    expect(level(bare, "program")).toBe("warn");
  });

  it("compares the plist's PORT with the registry", () => {
    const withEnv = (env: Record<string, string>) =>
      evaluateService(facts({ plist: { ...facts().plist!, value: { ...facts().plist!.value, EnvironmentVariables: env } } }));
    expect(level(withEnv({ PORT: "9142" }), "port-env")).toBe("ok");
    expect(level(withEnv({ PORT: "9143" }), "port-env")).toBe("fail");
    expect(level(withEnv({}), "port-env")).toBe("warn");
  });

  it("fails a registry path that no longer exists", () => {
    expect(level(evaluateService(facts({ entryPathReal: undefined })), "path")).toBe("fail");
    expect(level(evaluateService(facts()), "path")).toBeUndefined();
  });

  it("checks the working directory against the registry path", () => {
    expect(level(evaluateService(facts({ workingDirectoryExists: false })), "workdir")).toBe("fail");
    expect(level(evaluateService(facts({ entryPathReal: "/apps/other" })), "workdir")).toBe("warn");
  });

  it("requires the job to start at login", () => {
    const value = { ...facts().plist!.value, RunAtLoad: false, KeepAlive: false };
    expect(level(evaluateService(facts({ plist: { ...facts().plist!, value } })), "at-login")).toBe("fail");
    // SuccessfulExit implies RunAtLoad (launchd.plist(5)); other conditions don't.
    const onExit = { ...value, KeepAlive: { SuccessfulExit: false } };
    expect(level(evaluateService(facts({ plist: { ...facts().plist!, value: onExit } })), "at-login")).toBe("ok");
    const onNetwork = { ...value, KeepAlive: { NetworkState: true } };
    expect(level(evaluateService(facts({ plist: { ...facts().plist!, value: onNetwork } })), "at-login")).toBe("fail");
  });

  it("requires the saved plist to be the loaded job, by Label and by file", () => {
    const base = facts().plist!;
    const wrongLabel = evaluateService(facts({ plist: { ...base, value: { ...base.value, Label: "com.me.other" } } }));
    expect(level(wrongLabel, "plist")).toBe("fail");
    const elsewhere = evaluateService(facts({ loadedFrom: "/tmp/demo.plist" }));
    expect(level(elsewhere, "plist")).toBe("fail");
  });

  it("names a job loaded from outside LaunchAgents instead of trusting it", () => {
    const findings = evaluateService(facts({ plist: undefined, loadedFrom: "/tmp/demo.plist" }));
    const plist = findings.find((item) => item.check === "plist");
    expect(plist?.level).toBe("fail");
    expect(plist?.detail).toContain("/tmp/demo.plist");
  });

  it("reads launchd's state", () => {
    expect(level(evaluateService(facts({ job: { loaded: false } })), "launchd")).toBe("fail");
    expect(
      level(evaluateService(facts({ job: { loaded: true, state: "waiting", lastExit: "1" } })), "launchd")
    ).toBe("fail");
    expect(level(evaluateService(facts({ job: { loaded: true, state: "running", pid: 501, runs: 3 } })), "launchd")).toBe("ok");
  });

  it("requires the port to be held by this job", () => {
    const starting = evaluateService(facts({ listeners: [] }));
    expect(level(starting, "listener")).toBe("fail");
    expect(starting.find((item) => item.check === "listener")?.detail).toContain("may still be starting");
    expect(level(evaluateService(facts({ listeners: [{ pid: 9, ownerLabel: "com.me.other" }] })), "listener")).toBe("fail");
    const byHand = evaluateService(facts({ listeners: [{ pid: 9 }] }));
    expect(byHand.find((item) => item.check === "listener")?.detail).toContain("no launchd job started");
  });

  it("requires a 2xx health response, not a redirect", () => {
    const withHealth = (status?: number, error?: string) =>
      evaluateService(facts({ health: { url: "", ms: 1, ...(status ? { status } : {}), ...(error ? { error } : {}) } }));
    expect(level(withHealth(204), "health")).toBe("ok");
    expect(level(withHealth(303), "health")).toBe("fail");
    expect(level(withHealth(undefined, "connection failed"), "health")).toBe("fail");
    // No route means no proof: a required check that can't run fails.
    expect(
      level(evaluateService(facts({ entry: { name: "Demo", port: 9142 }, health: undefined })), "health")
    ).toBe("fail");
  });
});

describe("owningLabel", () => {
  it("walks up from the listener to the launchd job that started it", () => {
    const jobs = new Map([[100, "com.me.demo"]]);
    const parents = new Map([
      [300, 200],
      [200, 100],
      [100, 1],
    ]);
    expect(owningLabel(300, jobs, parents)).toBe("com.me.demo");
    expect(owningLabel(400, jobs, new Map([[400, 1]]))).toBeUndefined();
  });
});

describe("projects and formatting", () => {
  it("checks a project's port conflict and path", () => {
    expect(evaluateProject({ name: "P", path: "/x" }, undefined, true).map((item) => item.level)).toEqual(["ok", "ok"]);
    expect(evaluateProject({ name: "P", path: "/x" }, "taken", false).map((item) => item.level)).toEqual(["fail", "fail"]);
  });

  it("shows only what needs attention in a sweep", () => {
    const results = [
      { key: "demo", section: "services" as const, port: 9142, label: LABEL, findings: evaluateService(facts()) },
      {
        key: "down",
        section: "services" as const,
        port: 9143,
        label: "com.me.down",
        findings: evaluateService(facts({ listeners: [] })),
        stderrTail: "Error: boom",
      },
    ];
    expect(resultLevel(results[1])).toBe("fail");
    const text = formatResults(results, false);
    expect(text).not.toContain("registry");
    expect(text).toContain("FAIL  listener");
    expect(text).toContain("Error: boom");
    expect(text).toContain("2 checked: 1 ok, 0 warn, 1 fail");
  });
});

describe("checkInstallation", () => {
  it.runIf(process.platform === "darwin")("treats a missing registry as empty", async () => {
    const registryPath = join(tmpdir(), `service-hub-missing-${process.pid}.json`);
    const options = { registryPath, hubPort: 9100 };
    expect(await checkInstallation(options)).toEqual([]);
    await expect(checkInstallation({ ...options, key: "counter" })).rejects.toThrow(
      "'counter' is not in the registry"
    );
  });
});
