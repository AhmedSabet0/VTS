# Changelog

## 3.4.0, 2026-12-16
- **Server push.** `GET /api/stream` streams the `/api/state` payload over server-sent events the moment `STATE` changes, and both front ends (2D `web/app.js`, 3D `web3d/.../live.js`) read it through `EventSource` instead of polling every 4 s. The poll is kept as the fallback: it takes over when the stream cannot open, when it errors, and when a watchdog sees no frame or ping for 20 s, and it stops again as soon as a frame arrives. The 2D header and the 3D Live card show which one is in use (`stream` / `poll 4 s`).
- **Traps and syslog change state at once.** A parsed `link_down` / `link_up` / `link_admin_down` now writes the port's `oper` in `STATE` immediately, records that it came from the trap, bumps the version and re-evaluates the engine (coalesced, so a burst costs one or two passes). A reload or shutdown the device announces (`%SYS-5-RELOAD`, `%SYS-2-SHUTDOWN`) marks that device down at once. The pollers stay the authority and overwrite the trap's value on the next pass.
- **First-run discovery** (`app/discover.py`): on the first start the monitor probes every management address the design already carries, tries the candidate SNMP communities, sweeps the management /24s for what the design does not name, and fills `device_cfg` for what answered, so 60 devices no longer have to be configured by hand. It never writes over an SNMP credential that is already set, never touches a device that did not answer, and reports all four groups at `GET /api/setup/status` (re-run with `POST /api/setup/discover`). New settings block `setup`, new env `AUTO_SETUP`, `SETUP_COMMUNITIES`, `SETUP_SNMP_PORT`.
- Receiver status (`logs.RECV`) is now reported by `GET /api/logs/stats`, so a trap or syslog port that another process owns (Zabbix on 162) is visible instead of silent.
- `docs/deploy-zabbix.md`: what has to be different on the Zabbix server (port conflicts, NET_RAW, SSE behind nginx, discovery env). No database migration: one `settings` row is added by the existing merge.

## 3.3.0, 2026-12-10
- Click a site on the map (its tower, building, label or its name in the sites list) and the camera flies into it, then the site's own physical topology opens in place: its routers, firewalls, switches, hosts and cabling with every other site hidden, framed and ready to click. "Back to map" (or Escape) pulls back out to the same spot on the map. Picking another site from the list while inside jumps straight into that one; a device found by search opens inside its site.
- Map view in the 3D chart, now the first view: the whole canal zone and the eastern Delta as a 3D map (coast, Mediterranean, Lake Manzala, Lake Timsah, the Bitter Lakes, Gulf of Suez, Nile branches, towns, highways and railways from Natural Earth, bundled, no internet needed). The map fades into the background instead of ending at an edge.
- Radar sites drawn as VTS radar stations: lattice tower, platform with railing, turning unit and a rotating slotted-waveguide antenna, equipment shelter and fenced pad, with a radar sweep on the ground. Data centers and offices as buildings; the Ismailia Control Center with its control tower. Models keep a readable size when zoomed out and drop to near true scale up close, with shadows.
- Each site shows its live state on a ring and a beacon (all up, host down, device down with a pulse, no data). WAN links of the open site drawn as arcs (all links with the WAN links button) and turn red when down; 10 km rings on demand; ships along the canal.
- Site positions in web3d/data/geo-sites.js as lat/lon, estimated from canal kilometres; correct them there. tools/3d/build_geo.py rebuilds the base map.
- Add ?view=network to the 3D address to open on the network view instead.

## 3.2.0, 2026-12-07
- Syslog (UDP/TCP 514) and SNMP trap (UDP 162) receivers. Lines from Cisco IOS-XE, SD-WAN, FortiGate, Windows (NXLog), Veeam and Linux are mapped to topology devices and normalised to event types.
- vManage API poller: BFD tunnels with loss / latency / jitter, control connections and alarms.
- Correlation engine with root-cause findings: device down with neighbour evidence and last log, link down between live devices, flapping, port errors, bottlenecks with the ports feeding them, SD-WAN transport degradation located to a site and colour, restarts, hardware, L2 loops, login attacks, failed backups tied to network problems, hosts down behind live ports.
- Local AI agent (Ollama / vLLM, OpenAI-compatible) with read-only tools; automatic analysis of new findings and an "Ask the network" chat in Arabic or English.
- New Analysis and Logs pages; Analysis link and orange links for findings in the 3D chart; demo scenarios.

## 3.1.0, 2026-12-06
- The 3D network chart is now the home page and shows live state: failed devices in red with a cross, cut-off devices faded, links down in red, hosts down in red, and the cable plan of each open incident as numbered lines that turn green when the link comes up.
- Incident panel in 3D with Mark moved and Undo; live section and per-port link state in the device panel.
- The 3D page is served only after login. Its data is rebuilt from the same workbooks with tools/3d/build_data.py.

## 3.0.0, 2026-12-06
- Rebuilt from scratch.
- Cable-move plan opens automatically as an incident when a switch, router or firewall goes down, with Mark moved and automatic Link up check from SNMP.
- Failed devices are crossed out on the map; devices cut off by them are shown separately and their alerts suppressed.
- Failure drill for any device, shown on the map.
- Stack members (StackWise MIB) and FortiGate HA members monitored separately.
- Topology built from the 22-11-2026 port mappings and IP List (60 devices, 135 links, 235 hosts).
