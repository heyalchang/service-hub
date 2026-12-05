# Design

Service Hub is a per-Mac directory of local services, a health dashboard for
them, and a standard result for an agent to reach when it installs an
application so it keeps running. One machine, one registry, localhost only. It
is not a process manager, an orchestrator, or a fleet tool.

## The problem

A personal Mac collects small always-on tools: a notes server, a bot, a
dashboard. Each needs a port, a cheap health check, and a way to come back after
a reboot. Done by hand, every app ends up with its own installer, a copied
plist, a hardcoded `/Users/…` path, and a port that collides with something
else, and nothing says whether any of it still works.

## Three parts

    the app        its repo and its README: how it starts, what port it reads, its health route
    the hub        service-hub serve: reads the registry, polls 127.0.0.1, serves a page
    the installer  an agent running register-service, with the CLI for the
                   registry (register) and the proof (check)

**The agent does the work.** It reads the app, gets it running, fixes ordinary
problems (dependencies, a build, a start script), picks the interpreter the app
actually uses, writes the LaunchAgent, and loads it. Apps don't have to arrive
in any particular shape, and no two need the same plist.

**The CLI keeps the registry and checks the result.** `register` assigns ports
without collisions and writes entries atomically. `check` reads what is actually
installed (the registry entry, the plist in `~/Library/LaunchAgents`, launchd's
state, the process holding the port, the health route) and says whether they
agree. It vouches for every installation the same way, generated or written by
hand, because it inspects the result rather than the procedure that produced it.

**The hub only observes.** It doesn't start, stop, or own anything it lists. A
red row is a report, not a button.

## What is uniform, and what isn't

The result of an installation is uniform, so the hub, `check` and the next agent
can read it: a registry entry, a LaunchAgent in `~/Library/LaunchAgents`, stdout
and stderr in `~/Library/Logs/service-hub/<key>/`, and a health route. The app
is not uniform: its runtime, dependencies, port mechanism and own logging stay
its own. An existing installation that works is kept rather than rewritten; it
passes `check` like any other.

What travels with the repo is ordinary: a README that says how to run it, and
any small start script. What belongs to the machine stays on the machine: the
registry, the plist, the logs, the interpreter chosen for the app, and the local
instructions file. None of that is committed.

The same repo can be installed on another Mac by pointing an agent at it. That
machine's registry decides its ports.

## Runtimes don't drift

A LaunchAgent names the absolute path of its runtime. `check` flags the paths
that change underneath a running service: a version-manager shim, a Homebrew
Cellar path (gone on upgrade), and a Homebrew `bin` link (moves when another
formula is linked). A formula's `opt` path is stable, not frozen: it follows
that formula's upgrades (node@24 stays 24.x). Moving a service to another runtime
is a deliberate edit to its plist.

These are what a new installation gets. `check` enforces the mechanics (the
plist, the program existing and not drifting, PORT, the job, the port owner,
health); a retained job may keep its own log location and runtime arrangement
and still pass.

## Addresses

    process      PORT, bound to 127.0.0.1
    health       GET http://127.0.0.1:$PORT$health, 2xx within fifteen seconds, no redirects
    registry     ~/.config/service-hub/registry.json
    config       ~/.config/service-hub/config.json   (SERVICE_HUB_CONFIG selects another)
    local steps  register-service.local.md, beside the config file
    hub job      ~/Library/LaunchAgents/io.github.heyalchang.service-hub.plist
    app job      ~/Library/LaunchAgents/com.<user>.<key>.plist (or the entry's label)
    app logs     ~/Library/Logs/service-hub/<key>/

Settings live in the config file only. An environment override would work in a
shell and silently vanish under launchd, which passes nothing but
`SERVICE_HUB_CONFIG`.

## What would break this

- **Machine state goes into the checkout.** A plist or log files in the repo
  bring back per-repo installers and machine paths in git.
- **The CLI starts generating installations.** A generator vouches only for
  what it generated, needs a bypass for every app it doesn't fit, and its
  options become a second installation procedure for the agent to learn.
- **`check` starts guessing.** It reports what is there. A readiness heuristic
  or a guess about what the repo needs puts judgment where an exact tool
  belongs, and fails in ways the agent can't see.
- **The hub starts managing processes.** Start and stop buttons on the dashboard
  merge the observer into the installer.
- **The hub is installed as an application.** It has its own `service` commands;
  `register` refuses an entry on the hub's port.

## Known limits

- Installing apps uses launchd, so it's macOS-only. The hub and registry are
  ordinary Node.
- The last-two-digit port rule (91xx / 81xx / 71xx) applies inside the registry
  range. It's a convention for one registry, not a general port manager.
- Two `register` runs at the same moment aren't serialized; the later write
  wins. Rerunning fixes it.
- `check` is a point-in-time look. A job running now can still be restarting in
  a loop between looks.
- `/api/selftest` fails if any service is down; `check <key>` is the
  per-installation proof.
- The installer is an agent skill for Claude Code and Codex.
