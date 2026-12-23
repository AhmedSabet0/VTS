# Running VTS Monitor on the Zabbix server

This is the deployment note for the real-time build: server push, traps and syslog as the
instant state signal, and first-run discovery. Everything else about the install (README
sections 1-10) is unchanged.

## 1. What has to be different on a shared host

| Thing | Why | What to do |
|---|---|---|
| **UDP 162** | Zabbix very likely already runs `snmptrapd`/its own trap receiver on 162. The monitor's trap receiver cannot bind a port another process owns. | Either free 162 for the monitor, or leave traps with Zabbix and rely on **syslog** (see 4). The monitor starts anyway: the receiver failure is logged, shown in `GET /api/logs/stats` under `receivers.trap`, and nothing else stops. |
| **UDP/TCP 514** | Many Linux servers run rsyslog on 514. | The compose file already publishes 514 → 5514 inside the container. If the host's rsyslog owns 514, either stop it or change the published port (e.g. `1514:5514/udp`) and tell the devices. |
| **TCP 8080** | Zabbix front end usually owns 80/443. | Publish 8080 (default) and put it behind the existing nginx, or map another host port: `${HTTP_PORT}`. |
| **CPU / RAM** | Zabbix plus this app plus Postgres on one box. | The app polls ~60 devices every 30 s (ICMP) and 60 s (SNMP) and writes ~3 000 sample rows a minute. Budget 2 vCPU, 4 GB and 10-15 GB of database, as the README says. |
| **Raw sockets** | ICMP and the ping-based discovery need `NET_RAW` and root in the container. | `docker-compose.yml` already sets `cap_add: NET_RAW` and the image runs as root. Do not "harden" that away: ping stops working, and discovery falls back to SNMP only (it says so in its report). |

## 2. Compose and environment

Nothing in `docker-compose.yml` has to change for the three new features, except the two ports
above if they clash. In `.env`:

```ini
DEMO_MODE=0                  # the default in .env.example is 1: fake data, no polling
SECRET_KEY=<openssl rand -base64 48>
ADMIN_PASSWORD=<something long>
DB_PASSWORD=<something long>

# Optional, first-run discovery (all have working defaults)
AUTO_SETUP=1                 # 0 turns the automatic first-run probe off
SETUP_COMMUNITIES=public     # candidates to try, comma separated, in order
SETUP_SNMP_PORT=161          # only for a NAT'd or non-standard SNMP port
```

`DEMO_MODE=1` makes discovery do nothing on purpose: it will not probe or write anything, and
its report says so. That is deliberate, so a demo install never claims it found real devices.

## 3. What happens on the first start

1. `engine.load_config` copies every management IP from `topology/topology.json` into
   `device_cfg` (this already existed).
2. Twelve seconds later, if `AUTO_SETUP=1` and discovery has never run, `app/discover.py` probes
   every one of those addresses for SNMP v2c with each candidate community.
3. It then sweeps the management /24s for addresses the design does not name, ICMP first and
   SNMP only on what answers. That is how a device with no IP-list entry (the Fanara router is
   the known case) gets found.
4. Devices that answered get `snmp_version=2c` and the community that worked. **A device that
   already has an SNMP version, community or v3 user is never touched**, even if the probe
   failed against it.
5. The report — what answered, what was filled, what was kept, what did not answer, what
   unknown devices turned up — is at `GET /api/setup/status`, and re-runs on demand with
   `POST /api/setup/discover` (admin).

Monitoring starts on the next SNMP pass (within `SNMP_INTERVAL`, 60 s by default).

## 4. Pointing the network at it

The monitor learns a link or a device change from three push sources, all already enabled:

* **Syslog** to `udp/514` (or the published port), from every router, switch, firewall and
  server, with the **management IP as the source address**. A `%LINK-3-UPDOWN` line is matched
  to the device by that IP and to the port by the interface name, and the port state changes
  immediately.
* **SNMP traps** to `udp/162` (`v2c`, community `public` by default — change it in
  Settings → Logs, `logs.trap_community`). `linkDown`, `linkUp`, `coldStart`, `warmStart` and
  `authenticationFailure` are mapped.
* **Syslog from the device itself saying it is reloading** (`%SYS-5-RELOAD`,
  `%SYS-2-SHUTDOWN`) marks that device down at once instead of after three missed pings.

If Zabbix keeps 162, the syslog path still delivers link changes: Cisco and FortiGate send
`%LINK-3-UPDOWN` and `interface status changed` to syslog as well. The trap receiver is an
extra, not the only way.

Polling stays on: ICMP every 30 s and SNMP every 60 s remain the authority for measurements,
and they overwrite whatever a trap put in place as soon as they read the real value.

## 5. Server push and the reverse proxy

The browser opens `GET /api/stream` (server-sent events) and stops polling `/api/state` while
the stream is healthy; it falls back to the 4 s poll if the stream cannot open or goes quiet
for 20 s. The header (2D) and the Live card (3D) say which one is in use: `stream` or `poll 4 s`.

If the app sits behind nginx, the stream needs buffering off or it will look dead:

```nginx
location /api/stream {
    proxy_pass http://127.0.0.1:8080;
    proxy_http_version 1.1;
    proxy_set_header Connection "";
    proxy_buffering off;
    proxy_read_timeout 3600s;
}
```

The endpoint sends a `ping` frame every 15 s, which is what keeps the connection and the
watchdog honest. It is authenticated by the same session cookie as every other `/api` route.

## 6. Database

No migration is needed and none is included. Two things appear by themselves on the first
start of this build:

* a `settings` row keyed `setup` (the discovery report state: `auto`, `done`, candidates),
  created by the same merge that already adds new default keys;
* nothing else. No new table, no new column, no `ALTER`.

`SECRET_KEY` still encrypts the SNMP communities discovery writes. Keep it: without it the
stored communities cannot be decrypted and discovery's work is lost.
