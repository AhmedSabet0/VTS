# Changelog

## 4.8.0, 2026-12-30
- **People: the accounts of the Active Directory, and which computer each one signs in to.** A page for every account of the domain, made by itself from the directory: where he is signed in, the computers he used, every sign-in, refusal and lockout. The page of a computer says who signed in to it, and the page of a device who signed in to it and who changed its configuration. The search finds people too.
- **Connected with one command on each domain controller** (Settings, Active Directory). The script sends the list of accounts and the events of the Security log. It only sends: NetTwin holds no password of the domain and opens no connection to a controller. While NetTwin is away it keeps its place in the log and sends the rest later.
- The same script on a workstation adds the sign-out, the locked screen, Remote Desktop and, with `-Programs`, the programs that were started. Without it a session is never shown as open, because a domain controller does not see the end of one.
- **Worth a look**: lockouts, bursts of wrong passwords, several names tried from one computer, somebody added to an administrators group, a cleared Security log, one account at several computers at once.
- Administrators only. Opening somebody's page is written to the audit log. Sign-ins are kept for 180 days, or as many as you set.
- The menu fits a window of 665 px in height again.
- New files: `app/people.py`, `web/people.js`, `tools/windows/`, `tests/test_people.py`, `tests/test_people_ui.py`, `tests/test_forwarder.ps1`. Two new tables, made at the first start. No new dependency.

## 4.7.0, 2026-12-30
- **Test a connection, at the left of the Packet simulator.** Type a source and a destination, as an address or a name, or pick them on the drawing. Ping, a known service, or any TCP or UDP port. The answer says whether they reach each other, then every device on the way, there and back: the ports, the VLAN, the route, the tunnel. A step opens on the configuration the device used for that packet.
- **When it does not get through, it names the device and the reason**: no route (and whether the SD-WAN tunnel behind it is down, on MPLS and on Private1, and why), a firewall rule or the deny at its end, a VLAN missing on a trunk or a port in the wrong VLAN, a cable cut, a port shut, a device down, an address nobody has, a host without a gateway, a closed port, or an answer that is lost on its way back. It gives the commands to check on the real device, and the lines that would fix it where they are known, with a button to try them in the simulated network.
- The way is numbered on the drawing and the rest steps back; the device at fault is red. The answer follows by itself when a cable, a device or a setting changes.
- A firewall on the way is always named as not known until rules are added, because the FortiGate policy is not in the design files.
- An address that more than one device has is called out. The configurations have three: Loopback0 100.126.0.1, .2 and .4.
- `/3d/?view=sim&from=IP&to=IP&with=HTTPS` (or `TCP:8080`) opens a test. The pages of hosts and devices have a button for it.
- Fixed: **a route, a VLAN or a host name changed in the simulated CLI came back by itself** a moment later, when the server answered with the state of the interfaces.
- Fixed: Play stopped for good when Back or an event was pressed while a packet was moving.
- The note on what differs from the design, with its Undo, is on the drawing now, in place of the yellow bar and Restore network. Check connectivity is "Check every site to every other site", under the form.
- New files: `web3d/assets/js/sim/probe.js`, `tests/test_connection_ui.py`. No change to the server or the database.

## 4.6.0, 2026-12-29
- **One search for everything, on every page (Ctrl K or /).** Sites, devices, hosts, addresses, subnets, ports ("SW03 1/0/7", "GigabitEthernet1/0/7"), cables by label or KNC number, VLANs, and tasks such as "free port". Every result has its live state. An address nobody has shows the VLAN and the site it falls in. On the 3D page a result is shown in place: a cable is lit from end to end.
- **A page for each thing, and every name is a link to it**: Sites, Devices, Hosts, Cables, VLANs, and one page for each site, device, host and VLAN. The page of a site shows its devices as they stand in the rack.
- **The front of a device, with the live state of every port.** Picking a port shows its cable from one end to the other, its label, its VLAN, its traffic, and the port to move it to if the device fails. The settings of a device moved to a tab of their own, behind Summary, Ports, Hosts and Events.
- The 68 virtual machines and 6 other addresses that are in the IP list only are in the lists and the search now. They are not pinged by themselves; **Ping it now** on their page does.
- Lists sort by any column, keep their filters in the address, and download what is shown as CSV. The counts in the top bar open the list they count.
- Problems, Root cause (was Analysis), Incidents, Zabbix and History are the tabs of one section. Settings is split the same way.
- **Help**: where to find what, what each state and word means, and the keys.
- Plainer words: "Cut off" everywhere for a device behind a failed one, "Acknowledge" for "Ack", "What if it fails?" for "Failure drill".
- Fixed: **a false alarm on the second firewall of an HA pair.** The pair answers SNMP on one address with the ports of the active unit, and those were taken for the partner too, whose cables go elsewhere. When the first access switch failed, the second firewall was reported with ports down. A read now counts for the active unit only.
- Fixed: 7 fibre links were in the topology twice, once under a port name no device has ("G1/1/1 (SFP)"). There are 128 links between devices, not 135.
- Fixed: Copy did nothing on a plain http:// address, where browsers have no clipboard API.
- Links: `/3d/?dev=NAME&port=PORT`, `/3d/?view=failure&dev=NAME`, `/3d/?view=flows&site=KEY`. Addresses of older versions still work.
- New files: `web/net.js`, `web/pages.js`, `web/device-page.js`, `web/pages.css`, `web3d/assets/js/features/open.js`, `tests/test_pages_ui.py`, `tests/test_topology.py`. No change to the database.

## 4.5.3, 2026-12-27
- A port that is not connected is not drawn, in any view of the network: no line of any kind goes to or from the 120 backup ports, and the Backup paths button is gone. The backup path of GOV through the Control Center is not connected either, so its line left the logical view.
- The sheet of a device has a **Backup ports** list: each port, what it is configured for, its VLAN, and the port it is a backup of. Picking one opens its row and leaves the picture as it is.
- **Connected** in the port list shows connected ports only. Backup ports have their own filter.
- The recovery plan of a failed device still shows where to move its cables, and Backup cables in the simulator still opens the empty positions there.

## 4.5.2, 2026-12-27
- Fixed: a port the port mapping keeps as a backup was drawn with a solid line to its host or device when it was picked, as if a cable were there. All 120 backup ports did this.
- A backup port no longer says "link down" in red. It has no cable, so that is how it should be; only a backup port that is up is marked.
- New check in the browser tests: all 521 live rows of the port mapping against what is drawn, device by device and port by port.

## 4.5.1, 2026-12-27
- Fixed: an empty dark screen after an upgrade from a version before 4.1. Those versions sent scripts and styles with no caching rule, so a browser that had opened one kept the old files and ran the new page with them. Every script and style now carries the version in its address, on both pages, so an upgrade needs no Ctrl+F5.
- If the start page still does not come up within 10 seconds, it says so and what to do.

## 4.5.0, 2026-12-26
- **Zabbix.** NetTwin reads the risks of a Zabbix server (6.0 or later) over its API and shows them where they are. While nothing is wrong, nothing is on the screen. A problem of severity Average or higher puts a red sign on its device or host, on its site and on the map, and opens a popup on whichever page is open: what, where, since when, with **Show it** and **Acknowledge**. A popup that was closed stays closed; the mark stays until Zabbix says the problem is over, and then the popup says Resolved.
- Hosts of Zabbix are tied to devices by address, then by name. The new **Zabbix** page lists the open risks and every tie, and an admin can put a wrong one right. A name that exists at several sites ties to none of them.
- The sheet of a device or a host has a **Zabbix** section: its open problems of every severity, its latest values, and its last seven days.
- **When contact with Zabbix is lost, the screen says so**, also when the Zabbix pages still answer but its server has stopped collecting. An empty screen means all is well, not that nobody is looking.
- A device this server cannot reach by itself counts as up when Zabbix reaches it (Settings, Zabbix; on by default). The firewalls and most hosts are in a VPN the monitoring server may have no route to. While Zabbix is silent they are unknown, not down, so its restart does not raise an alert for each of them.
- `tools/zabbix_token.py` makes the account and the API token: read access and seven API methods, nothing else. The token is encrypted in the database, and has to be entered again when the address changes.
- Demo mode has three Zabbix scenarios under Analysis.
- Links open a device or a host inside its site: `/3d/?dev=NAME`, `/3d/?host=NAME|IP`.
- Fixed: Settings was in the navigation of a viewer, who may not open it.
- New files: `app/zabbix.py`, `web/zabbix.js`, `web/zabbix.css`, `web/zabbix-page.js`, `web3d/assets/js/features/risks.js`, `web3d/assets/css/components/risks.css`, `tools/zabbix_token.py`, `tests/test_zabbix.py`. New key `zabbix` in the settings table; no change to the other tables.

## 4.4.0, 2026-12-26
- **Cables can be followed.** They used to share the side of the rack, all in the colour of their type. Now every cable has a track of its own, the way tracks run on a circuit board: down from its port, along the gap under the device, up its own lane beside or between the racks. Host cables fan out over a board under the racks and come down beside their host. The gaps, the lanes and the board are as large as the number of cables needs.
- **Every cable has its own colour**, different from the ones next to it, and its plugs have the same colour. Red is not used, since it means down. **Colour: Each cable / By type** under Links switches back to colours by type; the choice is remembered.
- **Pointing at a cable, a port on the metal, a host or a row in the sheet lights that cable from end to end**: the others step back, dots run along it, and both ends are named with their ports. A click keeps it lit. On a phone, tap it.
- The sheet of a site has a new list, **Cables in this site**, with the two ends of each.
- Host cables are drawn as cables, not as hairlines, and hosts stand in the order of their switch ports, so that fewer cables cross.
- With three racks, or on a phone, the names of the devices lie on their lids, where they hide no cable.
- A click on a cable or a port no longer moves the camera.
- The cable moves of a failure test and of a live incident run the same way, each to its own backup port.
- **The Ismailia DC access switches are C9300-48T**, as their running config, CDP and the physical drawing say. The catalogue had them as 24T, from the logical drawing, so ports 25 to 48 were marked "not on this model".
- Fixed: the sheet of a firewall that reports HA members did not open. Inside a site, the cable plan of an incident showed its numbers but not its cables. A port picked in the sheet lost its mark at the next live update.
- New files: `web3d/assets/js/scene/cabling.js`, `web3d/assets/js/features/cable-trace.js`, `web3d/assets/css/components/cables.css`. No change to the database, the settings or the API.

## 4.3.0, 2026-12-25
- **Routers, switches and firewalls look like equipment**, in place of the cylinder and the plain boxes: a metal chassis with rack ears, vents, fans and power supplies, and a front panel built from the hardware catalogue, so a C9300-24T has its 24 sockets and its uplink module, a C8300 its six ports and two module bays, an ISR1100X stands on a shelf. The shapes are NetTwin's own; no maker's logo or product design is copied.
- Every port has a lamp: green in use, amber reserved for backup, red when it is down or shut in the console, dark when free. Lamps of live ports flicker. A device that is down turns red with its lamps out; one that cannot be reached is see-through.
- Devices stand in racks on a raised floor, with shadows. Patch cords run from port to port along the side of the rack, and host cables come out of their own switch port. Highlights, packets and the failure plan follow the cords.
- Hosts have shapes: server, workstation, camera, printer, clock, radar, power, storage.
- The **front panel** in the device sheet is drawn the same way, odd ports over even ones, and the symbols of the **packet simulator** are shaded devices.
- On a phone the site is centred above the sheet; it used to end up behind it.
- A computer without a graphics card gives up shadows, then sharpness, when frames come too slowly.
- Fixed: a device in a failure test kept its old colour on top; a selected cable that was down was drawn over in its normal colour.
- New files: `web3d/assets/js/scene/devices.js`. No change to the database, the settings or the API.

## 4.2.0, 2026-12-25
- **White and light blue theme**, on the blues of the GET Group logo (#006EB8, #388EC7, #63A6D3, #9AC5E2, #DCEBF5): navigation, top bar, map labels and controls, tooltips, the simulator and the sign-in page. Red, amber and green stay for status only.
- The device console and the host command prompt are white with dark text, like the CLI tab in Packet Tracer.
- New **Light** map style in the same colours, beside Satellite, Terrain and Dark. Satellite stays the default.
- Fixed: the incident bar slid under the map's style switch, and a command echoed in the console was drawn as a box.

## 4.1.0, 2026-12-24
- **The map is a satellite map.** The ground is Sentinel-2 imagery (EOX, CC BY 4.0, 10 m per pixel) on real relief, drawn from tiles at the detail the view needs, with a colour correction for the desert. Three looks: Satellite, Terrain, Dark. North is up, the whole canal fills the window, and it moves like a map: drag to pan, scroll to zoom at the cursor, right-drag to tilt and turn, with a compass, a scale bar and the position under the cursor.
- **The browser never contacts a tile provider.** `app/basemap.py` serves the tiles, downloads each one once, and fills its cache on the first start (about 750 tiles, `maptiles` volume). It only ever fetches tiles inside the canal zone. Without internet the built-in map takes over: `web3d/data/basemap.mbtiles`, painted by `tools/3d/build_basemap.py` from NASA water data at 30 m, Blue Marble and Natural Earth.
- The canal line, the ships and the kilometre marks follow the real channel; the old line was up to about a kilometre off. The channel opened in 2015 is drawn too.
- Sites are markers from afar, grouped when they would overlap and coloured by the worst state in the group, and models with shadows up close. WAN links are drawn from every site to its data centers, one transport on each side, with the direction of traffic; red when down.
- Clicking a site flies to it on the map and opens its sheet; **Open site topology** (or a second click) goes inside, as before.
- **Set position**: an admin puts a site on its exact spot by clicking the photo. Stored in the `settings` table (`map_sites`), for everyone, without a build.
- **One design for every page**: a shared navigation, top bar with live counts, search and account menu (`web/shell.css`, `web/shell.js`), one palette and typeface (IBM Plex, bundled). It replaces the dark pages, the nautical-chart frame of the 3D view and the separate look of the simulator.
- **Overview** page: a sentence that says what is wrong, the sites along the canal by kilometre, problems, both WAN transports of every branch with latency and loss, the slowest and busiest devices, the latest events.
- Search from every page, by name or address (`/` puts the cursor there). New sign-in page. The phone layout has its navigation at the bottom.
- One name per site everywhere: KAP, Tosson and Irsal were spelled two ways.
- Scripts and styles are revalidated on every load, so an upgrade never mixes old and new files.
- `/3d/?site=BR-KAP` opens a site on the map. Tests: `tests/test_map.py`, `tests/test_map_ui.py`.

## 4.0.0, 2026-12-23
- **New name: NetTwin** (was VTS Monitor). Pages, image (`nettwin:latest`), binary, log names and cookie follow it, so everybody signs in once more after the upgrade. The PostgreSQL database and user stay `vtsmon`, an existing `vtsmon.db` is still picked up, and the key that encrypts SNMP secrets is unchanged: nothing has to be migrated.
- **Packet simulator** (`/3d/?view=sim`): simple and complex PDUs, realtime and simulation modes with Back / Play / Forward, an event list with type filters, per-device PDU details (OSI layers with the decision at each one, inbound and outbound headers down to 802.1Q, ARP and the IPsec tunnel), a PDU list with status, reason, periodic PDUs and scenarios, cable cutting, device power, moving a cable to its backup port, host command prompt, firewall rules, live state from the monitor, and a connectivity check over all sites and hosts.
- **One forwarding engine** (`web3d/assets/js/sim/engine.js`): VLANs and trunks, spanning tree, LACP bundles, switch stacks, FortiGate HA and virtual domains, ARP and MAC learning, OSPF shortest paths with costs, externals and the down bit, tracked statics, OMP path selection, and mpls / private1 tunnels that are up only while the underlay carries them both ways. The 3D packet path and `ping` / `traceroute` in the console now use it too, instead of three separate approximations; the old "Firewall open" switch is gone because the path through the firewall is resolved.
- Console baseline: ports that face dot1q sub-interfaces are trunks, and the management links between the underlay switches and the edges are routed, as the design needs. The port mapping alone names one VLAN per port.
- `POST /api/tools/ping`: a real ping from the server, for addresses in the topology only.
- The remote password is documented (README section 12) and covered by `tests/test_api.py`.
- Engine tests: `node --test tests/engine.test.mjs`.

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
