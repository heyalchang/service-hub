# Changelog

Why the splits exist is [DESIGN.md](DESIGN.md).

## 1.4.2 (2026-12-05)

- Dashboard: "last checked" shows the last health sweep as a clock time in the Mac's time zone with its age (`9:41 PM (5m ago)`) instead of a UTC ISO timestamp. Before the first sweep it says "not yet checked" instead of showing the page's render time as if a check had happened.

## 1.4.1 (2026-12-04)

- `service-hub service install` now automatically symlinks the bundled skills (`register-service`, `setup-caddy`) into `~/.claude/skills` and/or `~/.codex/skills` for whichever agent directories already exist, using the stable Homebrew `opt/<formula>/share/<formula>/skills` path so `brew upgrade` keeps them current. Existing custom skills or foreign symlinks are skipped and reported, never overwritten (`--no-skills` to opt out).

## 1.4.0 (2026-12-04)

- Homebrew distribution via `brew install heyalchang/tap/service-hub`, with bundled `skills/` and `examples/` linked under `$(brew --prefix service-hub)/share/service-hub/`.
- `service install` and `service plist` now normalize Homebrew Cellar CLI paths (`/Cellar/<formula>/<ver>/...` → `/opt/<formula>/...`) in addition to the Node executable so `brew upgrade service-hub` never breaks the hub's LaunchAgent.
- Updated README Quickstart, Upgrading, and Uninstalling sections to lead with Homebrew while retaining npm/checkout instructions.

## 1.3.1 (2026-12-03)

- `check` no longer treats a registry entry on the hub's port as the hub's own job. `register` already refuses to create one; an entry there now fails `check`, and `service-hub unregister` removes it. The hub is never a registry entry.
- README and `register-service` say outright that how an app gets its secrets is the app's choice; Service Hub has no mechanism for it.
- README: the hub polls at start and every five minutes.
- `setup-caddy` says what the reload socket adds (a change applies at once, without a password, for anything running as the user), and checks port 5354 with `netstat`, which sees other users' sockets.
- DEPLOY.md's "Install from a checkout" ends with the skills step, like the Quickstart.

## 1.3.0 (2026-12-03)

- Local domains no longer need sudo per name. `setup-caddy` now provisions, once, Caddy on 127.0.0.1:80 with an admin socket the user can reach, and a small dnsmasq behind `/etc/resolver/test` that answers every `.test` name with 127.0.0.1. Adding or removing a service's domain is a Caddyfile block and `caddy reload`, as the user. A name without a block answers 404 instead of Caddy's empty 200, so a probe can tell a served name from a mistyped or removed one. Gone: the `/etc/hosts` line per service, the `sudo launchctl kickstart` per change, the bare `http://<key>` name, and installing Caddy without Homebrew (the setup needs Homebrew, for Caddy and dnsmasq). There is no migration from a 1.2.0 hosts-file setup: `setup-caddy` stops at a Caddyfile it didn't write rather than converting it.
- README: prerequisites, the 91xx/81xx/71xx port bands and the one-time fallback edit, Uninstalling.

## 1.2.0 (2026-10-19)

- `register-service --remove <key>` takes a service or project back out: boots the job out, moves its plist into its logs directory, removes a `.test` domain (`setup-caddy` gains "Remove a domain for one service"), runs the local file's `## Remove` actions, and unregisters last, so a partial or interrupted removal can be rerun. `service-hub unregister` is unchanged and still touches only the registry.
- The health probe waits 15 seconds instead of 2 before calling a service down, so a loaded Mac no longer flips healthy services red. Polling stays every 5 minutes.
- `/api/status`: a service not polled yet is `{name, port, pending: true}` with no `up` (1.1.0 reported it `up: false`). An unreadable registry is a 503 with `registryError`, like the dashboard, instead of the last poll; a missing one lists no services.

## 1.1.0 (2026-10-14)

Net change since 1.0.0; intermediate designs (`service.json`, `supervise`, `audit`) never shipped in a release and are gone.

- `service-hub --version`. `check` treats a missing registry as empty, like everything else.
- The CLI no longer generates installations. Removed: `service.json` (and `service.<key>.json`), `supervise plist|install|status|uninstall`, and `skills install` (copy or symlink the package's `skills/` directory). The agent writes the LaunchAgent (README: The LaunchAgent) and `check` proves it. How to run an app belongs in its own README. `examples/hello` is replaced by `examples/counter`.
- `register --id <key> --name --path --health [--port] [--description] [--url] [--category] [--label]` takes the entry's fields directly. A new service needs name, path (must exist) and health; it gets the first free port in the range unless `--port` is given. An existing entry changes only in the fields passed, so `--force` and `--no-clobber` are gone; repeating a command changes nothing. `--json` prints `{id, created, changed, entry}`. Projects use the same command with `--project`.
- `service-hub check [<key>]`: a read-only check of what is actually installed — registry conflicts, the plist that loads at login, the program it runs, `PORT`, working directory, start at login, launchd state and restarts, which job holds the port, and the health route (2xx only). Works on hand-written jobs; a job not named `com.<user>.<key>` is declared with the entry's `label`. Exits 1 on any failure.
- The hub's health probe no longer follows redirects: only a 2xx answer is up. `check` uses the same probe.
- The `register-service` skill owns ordinary repairs (dependencies, builds, `./run.sh`) and reports them instead of asking first; it checks the hub with `service-hub service`, never installs it as an application, and reads `register-service.local.md` (beside the config file) at the start. `examples/register-service.local.md.example` ships. CONTRACT.md is folded into the README.
- Config knobs live in the file only. `SERVICE_HUB_WEBHOOK_URL`, `SERVICE_HUB_WEBHOOK_SENDER_KEY`, `SERVICE_HUB_WEBHOOK_SECRET`, `SERVICE_HUB_NOTIFY_SKIP`, and the `webhookSecret` alias are removed. `config show` masks the sender key.
- The suffix rule applies only to ports inside the registry `range`; exact clashes are always refused.
- Machine-local skill steps move from `LOCAL.md` beside the skill to `register-service.local.md` beside the config file.
- PURPOSE.md and docs/{CITIZEN,INSTALLER,OBSERVER}.md collapse into DESIGN.md.
- Default `notifySkipKeys` is empty. Set the knob explicitly to skip registry keys; setting it replaces any default.
- Dashboard pending rows say when the next observer check is (up to five minutes); `/api/status` lists those entries too, with `pending: true`. No start/stop on the dashboard. `heartbeat.jsonl` stays write-only.
- Verify CI runs on Node 22 and Node 24.
- Published Node floor is 22: `engines` is `>=22` with no upper cap.
