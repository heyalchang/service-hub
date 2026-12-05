---
name: setup-caddy
description: One-time provisioning of local .test domains (Caddy as a root LaunchDaemon, a local resolver for every *.test name), plus the per-service add and remove steps, which need no sudo once it is set up
allowed-tools: Bash, Read, Write, Edit
---

# Set Up Caddy for Local Domains

One-time machine provisioning so registered services get `http://<key>.test` names. The setup needs sudo and Homebrew. After it, adding or removing a service's domain is one Caddyfile block and a reload, run as the user, with no sudo.

**Fresh machine:** skip this unless the user wants `.test` names. Services work at `localhost:<port>` without it. Do not assume an existing Caddyfile, LaunchDaemon, or another user's home directory — provision only what this skill documents, using `whoami` and `$HOME` on this Mac.

## How it works

    <key>.test → /etc/resolver/test → dnsmasq on 127.0.0.1:5354 (every *.test is 127.0.0.1)
               → Caddy on 127.0.0.1:80 → 127.0.0.1:<port>

`DIR` below is the Caddyfile's directory, `~/.config/service-hub/caddy` by default.

| Piece | Where | Runs as |
| --- | --- | --- |
| Caddy | LaunchDaemon `com.<username>.caddy`, config `DIR/Caddyfile` | root (it binds port 80) |
| Admin socket | `DIR/admin/admin.sock`, in a directory only the user can enter | made by Caddy; lets the user reload it |
| dnsmasq | LaunchDaemon `com.<username>.dnsmasq-test`, config `DIR/dnsmasq.conf` | the user |
| Resolver | `/etc/resolver/test` | a file |

No name needs an `/etc/hosts` line: the resolver file sends every `.test` lookup to dnsmasq, which answers 127.0.0.1 for all of them. Caddy decides which names exist.

## Supported setup and preflight

This skill supports a dedicated Caddy installed with Homebrew and managed as a root service, using the Service Hub Caddyfile and `.test` hostnames. Service Hub itself does not require any of it.

The Caddyfile is the path `register-service.local.md` (beside the config file) names, else `~/.config/service-hub/caddy/Caddyfile`. Compare it with `~` expanded but symlinks left alone: a symlinked Caddyfile appears in Caddy's `--config` under its link path, not its target.

Before installing or changing anything:

1. Homebrew: `command -v brew`. This setup installs Caddy and dnsmasq with it. Without Homebrew, ask before installing it (it is machine-wide and needs sudo); declined, stop and explain the manual integration below. A Homebrew installed just now is not on `PATH` until the `shellenv` line its installer prints is in `~/.zprofile`: add that line, and until a new shell picks it up call `/opt/homebrew/bin/brew` (`/usr/local/bin/brew` on Intel).
2. Check listeners on ports 80 and 443: `netstat -anv -p tcp | grep LISTEN | grep -E '\.(80|443) '` (`-v` adds each socket's pid: a `process:pid` column on macOS 26+, a numeric `pid` column before; `lsof` without `sudo` hides a root daemon's sockets).
3. Inspect any existing Caddy process and service definition with `pgrep -fl caddy`, `brew services list`, and the relevant `launchctl print` target. Use `ps -p <pid> -o command=` to identify its active config path.
4. Resolve the Caddyfile as above, and check whether `/Library/LaunchDaemons/com.<username>.caddy.plist` and `/etc/resolver/test` already exist.

If the expected Caddyfile, LaunchDaemons and resolver file are already the active managed setup, do not reprovision them; run "Verify".

Stop this provisioning path, and explain the manual integration below instead, if any is true:

- Caddy or another proxy already owns port 80 or 443 through a different configuration or service manager. Do not install another daemon, overwrite its configuration, or restart it.
- `/etc/resolver/test` exists and wasn't written by this setup. Another tool already answers for `.test`; leave it alone.
- The Caddyfile exists and has no `admin unix/` line. This setup didn't write it, and it may hold site blocks; don't overwrite or convert it.

## Steps

Each step is "if absent", so a setup that was interrupted can be run again. What this setup already made is left as it is: never overwrite a Caddyfile (it holds every service's block), and never bootstrap a job that is already loaded.

1. **Install**: `brew install caddy dnsmasq`. Do not use `brew services start` for either: Caddy runs as a root LaunchDaemon so it can bind port 80 at boot, and this dnsmasq runs from its own small config, not Homebrew's.

2. **Create the directories**: `mkdir -p DIR/logs DIR/admin`, then `chmod 700 DIR/admin`. Caddy creates its admin socket in there; the mode keeps other users of the Mac away from it.

3. **Create the Caddyfile** at `DIR/Caddyfile` if there is none, with absolute paths (replace `<hub port>` with `port` from `service-hub config show`, default `9100`):

   ```caddyfile
   # Managed by Service Hub's setup-caddy skill. One block per service; their
   # order doesn't matter. Apply a change with `caddy reload` (see the skill).
   # Addresses sharing a block must be comma-separated.
   {
   	admin unix/<absolute DIR>/admin/admin.sock|0660
   	default_bind 127.0.0.1
   }

   http://hub.test {
   	reverse_proxy 127.0.0.1:<hub port>
   }

   http:// {
   	respond "no site for {host}" 404
   }
   ```

   `http://hub.test` fronts the Service Hub dashboard itself (the hub is never a
   registry entry, so it gets its block here rather than through
   `register-service`). The `http://` block answers 404 for every name that has
   no block of its own. Without it Caddy answers an unknown name with an empty
   200, and every `.test` name resolves here, so a mistyped or removed name
   would look healthy.

   After `unix/` comes the absolute path, so the address has two slashes:
   `unix//Users/you/.config/service-hub/caddy/admin/admin.sock|0660`.
   `default_bind 127.0.0.1` keeps port 80 off Wi-Fi and Ethernet. The socket is what lets the user reload a root Caddy without sudo. The user already owns the config this daemon loads at every start; what the socket adds is that a change applies at once, with no password, for anything running as that user. Say so if the user asks what it opens up.

4. **Create `DIR/dnsmasq.conf`**:

   ```
   port=5354
   listen-address=127.0.0.1
   bind-interfaces
   no-resolv
   no-hosts
   no-poll
   pid-file=
   address=/test/127.0.0.1
   ```

   If something already uses port 5354 (`netstat -an | grep -E '\.5354 '`; `lsof` without `sudo` hides another user's sockets), choose another free port above 1024 and use it here and in step 6.

5. **Write two LaunchDaemon plists** (sudo), each `root:wheel`, mode 644. Replace `USER`, `CADDY` (`$(brew --prefix caddy)/bin/caddy`, the formula's `opt` path, not `/opt/homebrew/bin/caddy`), `DNSMASQ` (`$(brew --prefix dnsmasq)/sbin/dnsmasq`) and `DIR` with absolute values.

   `/Library/LaunchDaemons/com.USER.caddy.plist`. launchd gives a daemon no `HOME`, and without it Caddy logs storage errors on every start:

   ```xml
   <?xml version="1.0" encoding="UTF-8"?>
   <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
   <plist version="1.0">
   <dict>
       <key>Label</key>
       <string>com.USER.caddy</string>
       <key>ProgramArguments</key>
       <array>
           <string>CADDY</string>
           <string>run</string>
           <string>--config</string>
           <string>DIR/Caddyfile</string>
           <string>--adapter</string>
           <string>caddyfile</string>
       </array>
       <key>EnvironmentVariables</key>
       <dict>
           <key>HOME</key>
           <string>/var/root</string>
       </dict>
       <key>RunAtLoad</key>
       <true/>
       <key>KeepAlive</key>
       <true/>
       <key>StandardOutPath</key>
       <string>DIR/logs/caddy.stdout.log</string>
       <key>StandardErrorPath</key>
       <string>DIR/logs/caddy.stderr.log</string>
   </dict>
   </plist>
   ```

   `/Library/LaunchDaemons/com.USER.dnsmasq-test.plist`. It runs as the user: a port above 1024 needs no privileges:

   ```xml
   <?xml version="1.0" encoding="UTF-8"?>
   <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
   <plist version="1.0">
   <dict>
       <key>Label</key>
       <string>com.USER.dnsmasq-test</string>
       <key>UserName</key>
       <string>USER</string>
       <key>ProgramArguments</key>
       <array>
           <string>DNSMASQ</string>
           <string>--keep-in-foreground</string>
           <string>--conf-file=DIR/dnsmasq.conf</string>
       </array>
       <key>RunAtLoad</key>
       <true/>
       <key>KeepAlive</key>
       <true/>
       <key>StandardErrorPath</key>
       <string>DIR/logs/dnsmasq.stderr.log</string>
   </dict>
   </plist>
   ```

   Lint both with `plutil -lint` before step 7.

6. **Write the resolver file** (sudo): `sudo mkdir -p /etc/resolver`, then `/etc/resolver/test`, `root:wheel`, mode 644:

   ```
   nameserver 127.0.0.1
   port 5354
   ```

7. **Load both for the first time**:

   ```sh
   sudo launchctl bootstrap system /Library/LaunchDaemons/com.<username>.caddy.plist
   sudo launchctl bootstrap system /Library/LaunchDaemons/com.<username>.dnsmasq-test.plist
   ```

8. **Apply a Caddyfile change** (this is the step every later edit uses; no sudo):

   ```sh
   "$(brew --prefix caddy)/bin/caddy" reload --config <Caddyfile> --adapter caddyfile \
     --address unix/<absolute DIR>/admin/admin.sock
   ```

   With the default directory the address is `unix//Users/you/.config/service-hub/caddy/admin/admin.sock`. A config Caddy rejects is not applied, and the running one stays. `sudo launchctl kickstart -k system/com.<username>.caddy` is needed only after changing the plist or the `admin` line. **Do not use the legacy `launchctl unload`/`load` commands**: on current macOS they can fail with `Input/output error` after stopping the job.

9. **Replacing or uninstalling a daemon definition** (sudo): `sudo launchctl bootout system/<label>`, wait for `launchctl print system/<label>` to report it absent, then replace or remove the plist. Use `bootstrap` again only when installing a new or changed definition. Uninstalling the whole setup is both daemons, both plists, and `sudo rm /etc/resolver/test`.

## Verify

- [ ] `launchctl print system/com.<username>.caddy` and `launchctl print system/com.<username>.dnsmasq-test` each show the job running with a pid
- [ ] `test -S DIR/admin/admin.sock`
- [ ] `dscacheutil -q host -a name setup-check.test` answers `ip_address: 127.0.0.1`. Use `dscacheutil`: `dig` and `nslookup` skip `/etc/resolver` and say nothing about what apps see.
- [ ] `curl -sS -o /dev/null -w '%{http_code}' http://setup-check.test/` answers 404: the name resolved, reached this Caddy, and has no site
- [ ] `curl -sS -o /dev/null -w '%{http_code}' http://hub.test/` answers 200 (when the hub is running)
- [ ] The reload in step 8, run with the Caddyfile unchanged and without sudo, exits 0

Homebrew's dnsmasq prints a caveat that a resolver file naming 127.0.0.1 on a port other than 53 doesn't work on current macOS. It worked on macOS 26.6 and 27.2 when this was tested; the `dscacheutil` line above is what settles it on this Mac.

If the name doesn't resolve while dnsmasq is running, something is answering DNS ahead of `/etc/resolver`: an encrypted-DNS configuration profile (System Settings → General → Device Management or VPN & Filters) or a VPN's own DNS. This skill can't fix that; report it.

## Add a domain for one service

After the setup above, per service (`<port>` is its registry port). No sudo.

1. Confirm the managed setup is what's running:

   ```sh
   pid=$(launchctl print system/com.<username>.caddy | awk '$1=="pid" {print $3; exit}')
   ps -o args= -p "$pid"                                       # --config must be the resolved Caddyfile
   test -S <absolute DIR>/admin/admin.sock && echo socket
   dscacheutil -q host -a name <key>.test                      # ip_address: 127.0.0.1
   netstat -anv -p tcp | grep LISTEN | grep -E '\.(80|443) '   # every line with $pid
   ```

   Caddy holds 127.0.0.1:80 from the start, and 443 only if an HTTPS site was
   added. Nothing set up at all
   (no daemon plists, no resolver file, nothing on 80/443): the one-time setup
   above comes first, and it is an ask. Otherwise, no pid, another `--config`,
   no socket, a name that doesn't resolve to 127.0.0.1, or a listener on 80/443
   with another pid: stop before editing the Caddyfile, and follow the manual
   integration below.
2. Add the site block if absent; compare an existing block before changing it:

   ```caddyfile
   http://<key>.test {
   	reverse_proxy 127.0.0.1:<port>
   }
   ```

3. Reload (step 8). Rejected: undo your edit and stop.
4. `curl -sS -o /dev/null -w '%{http_code}' http://<key>.test<health>` must be
   2xx. A 404 saying "no site for" means the block's address doesn't match the name.

## Remove a domain for one service

The reverse, for `register-service --remove`. No sudo.

1. Confirm the managed Caddy as in "Add a domain" step 1. Another setup: leave it
   and report the hostname and port for the user to remove.
2. Remove the site block whose address is `http://<key>.test` and whose body is
   only `reverse_proxy 127.0.0.1:<port>`. A block with other addresses or
   directives was edited by hand: leave it, change nothing else, and report it
   as not removed.
3. Reload (step 8). Rejected: restore the block and stop.
4. Confirm: no site address in the Caddyfile names `<key>.test`, and
   `curl -sS -o /dev/null -w '%{http_code}' http://<key>.test/` answers 404.
   The name still resolves (every `.test` name does); 404 is Caddy saying it
   has no site for it.

## Notes

- dnsmasq is the name-resolution layer (one rule for all of `.test`); Caddy is the routing layer keyed on Host header. A name works when Caddy has a block for it.
- `.test` is reserved and never public, so nothing on the internet can answer for these names.
- Addresses sharing one Caddy block must be comma-separated. Space-separated addresses can silently drop every address after the first.
- HTTPS `.test` domains need Caddy's internal CA (`tls internal`) and trusting its root cert; that is optional polish, not part of this baseline. With no site on 443, a browser that tries `https://` first falls back to `http://`.

## Existing Caddy or another proxy — manual integration

Existing Caddy installations, Portless, nginx, Traefik, and other proxies are not managed by this skill. They can still front any registered service using the same contract:

1. Keep the service listening on its registered `127.0.0.1:<port>`.
2. Choose a local hostname and make sure it resolves locally.
3. Route that hostname to `127.0.0.1:<port>`.
4. Set the registry entry's `url` when the public-facing local URL differs from the default Service Hub link.
5. Validate and reload the proxy through its own normal workflow.

Service Hub health checks continue to use `127.0.0.1:<port><health-path>` directly; they do not depend on the proxy.

For an existing Caddyfile, the equivalent site block is:

```caddyfile
http://my-service.test {
	reverse_proxy 127.0.0.1:9105
}
```

The user remains responsible for making the hostname resolve: a line in `/etc/hosts`, or their own local DNS. An existing Caddy installation may instead import Service Hub-owned snippets using its normal configuration layout.
