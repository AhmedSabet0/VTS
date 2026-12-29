"""Build topology/topology.json from the port-mapping workbooks and the IP List.

usage:
    python tools/build_topology.py PORT_MAPPING_DIR IP_LIST.xlsx [OUT.json]

PORT_MAPPING_DIR holds the *_PortMapping_*.xlsx files.  Needs: pip install openpyxl
The monitor reads the output at start-up and on Settings -> Resync topology.
"""

import datetime
import glob
import json
import os
import re
import sys

import openpyxl

IP_RE = re.compile(r"(?:\d{1,3}\.){3}\d{1,3}")

# site key -> (display name, kind, order along the canal from north to south)
SITES = {
    "BR-PORT-FOUAD": ("Port Fouad", "radar", 1),
    "DC-PORTSAID": ("Port Said DC", "dc", 2),
    "BR-RAS-ELESH": ("Ras El-Esh", "radar", 3),
    "BR-KAP": ("KAP", "radar", 4),
    "BR-KANTARA01": ("Kantara", "radar", 5),
    "BR-BALLAH": ("Ballah", "radar", 6),
    "BR-KOBA": ("Koba", "radar", 7),
    "BR-FERDAN01": ("East Ferdan", "radar", 8),
    "BR-IRSAL": ("Irsal (Ismailia radar)", "radar", 9),
    "DC-ISMAILIA": ("Ismailia DC", "dc", 10),
    "CC-ISMAILIA": ("Ismailia Control Center", "cc", 11),
    "BR-MARINA": ("Marina Office", "office", 12),
    "BR-GOV": ("Crises Office (GOV)", "office", 13),
    "BR-TOSSON": ("Tosson", "radar", 14),
    "BR-FANARA": ("Fanara", "radar", 15),
    "BR-GENIVA": ("Geniva", "radar", 16),
    "BR-SOUTH-GENIVA": ("South Geniva", "radar", 17),
    "BR-SHALOFA": ("Shalofa", "radar", 18),
    "BR-SOUTH-SHALOFA": ("South Shalofa", "radar", 19),
    "BR-PORT-TAWFIK": ("Port Tawfik", "radar", 20),
    "DC-SUEZ": ("Suez DC", "dc", 21),
}

ROOT_DEVICE = "DC-ISMAILIA01-U-SW01"


def kind_of(name):
    n = name.upper()
    if re.search(r"-CE\d", n):
        return "router"
    if re.search(r"-FW\d", n):
        return "fw"
    if "SW" in n:
        return "switch"
    return "other"


def clean(v):
    if v is None:
        return None
    if isinstance(v, str):
        v = v.strip()
        return v or None
    return v


def read_ip_list(path):
    ws = openpyxl.load_workbook(path, data_only=True)["IP List"]
    out = {}
    for r in range(2, ws.max_row + 1):
        name, os_, loc, comp, typ, ip, mask, gw, vlan = (ws.cell(r, c).value for c in range(1, 10))
        if not name or not ip:
            continue
        ip = str(ip).strip()
        if not IP_RE.fullmatch(ip):
            continue
        out.setdefault(str(name).strip(), []).append(
            {"ip": ip, "vlan": vlan, "loc": clean(loc), "comp": clean(comp), "os": clean(os_)}
        )
    return out


def main(src, ipl_path, out_path):
    ipl = read_ip_list(ipl_path)
    devices, sites_seen = [], []
    for f in sorted(glob.glob(os.path.join(src, "*_PortMapping_*.xlsx"))):
        key = os.path.basename(f).split("_PortMapping")[0]
        if key not in SITES:
            print("skip unknown site", key)
            continue
        sites_seen.append(key)
        wb = openpyxl.load_workbook(f, data_only=True)
        for ws in wb.worksheets:
            if ws.cell(1, 1).value != "Device Name":
                continue
            h = {str(ws.cell(1, c).value).strip(): c for c in range(1, ws.max_column + 1) if ws.cell(1, c).value}
            cell = str(ws.cell(2, 1).value or "")
            lines = [x.strip() for x in cell.split("\n") if x.strip()]
            m = IP_RE.search(cell)
            stack = re.search(r"Stack member (\d)", cell)
            model = next((x for x in lines[2:] if not x.startswith("(")), None)
            ports = []
            for r in range(2, ws.max_row + 1):
                if not ws.cell(r, 2).value:
                    continue
                g = lambda k: clean(ws.cell(r, h[k]).value) if k in h else None
                p = {
                    "p": str(g("Device Port")),
                    "role": g("Role") or g("Group"),
                    "vlan": g("VLAN"),
                    "dst": g("Destination Device"),
                    "dp": g("Destination Port"),
                    "link": g("Link Type"),
                    "label": g("Cable Label"),
                    "knc": g("KNC No"),
                    "note": g("Notes"),
                    "st": g("Status"),
                }
                if p["vlan"] is not None:
                    p["vlan"] = str(p["vlan"])
                if p["dst"] in ("—", "-"):
                    p["dst"] = None
                if p["dp"] in ("—", "-"):
                    p["dp"] = None
                if p["st"] not in ("Active", "Backup", "Spare"):
                    p["st"] = "Active" if p["dst"] else "Spare"
                ports.append({k: v for k, v in p.items() if v is not None})
            name = ws.title.strip()
            devices.append(
                {
                    "name": name,
                    "site": key,
                    "kind": kind_of(name),
                    "ip": m.group(0) if m else None,
                    "model": model,
                    "stack_member": int(stack.group(1)) if stack else None,
                    "ha_secondary": "(cluster)" in cell,
                    "ports": ports,
                }
            )
    names = {d["name"] for d in devices}
    # devices that appear only as the far end of a link (a site without its own port-mapping file)
    extra = {}
    for d in devices:
        for p in d["ports"]:
            dst = p.get("dst")
            if p.get("st") != "Active" or not dst or dst in names or kind_of(dst) not in ("router", "switch", "fw"):
                continue
            site = next((k for k in SITES if k.split("-", 1)[1].replace("01", "") in dst.upper()), None)
            if not site or site == d["site"]:
                continue
            if dst not in extra:
                rec = ipl.get(dst) or []
                ip = next((x["ip"] for x in rec if x["ip"].startswith("100.125.")), rec[0]["ip"] if rec else None)
                extra[dst] = {"name": dst, "site": site, "kind": kind_of(dst), "ip": ip, "model": None,
                              "stack_member": None, "ha_secondary": False, "placeholder": True, "ports": []}
            if not any(x["p"] == (p.get("dp") or "?") for x in extra[dst]["ports"]):
                extra[dst]["ports"].append({"p": p.get("dp") or "?", "dst": d["name"], "dp": p["p"], "st": "Active",
                                            "label": p.get("label"), "knc": p.get("knc"), "role": "Uplink"})
    for dst, dev in extra.items():
        devices.append(dev)
        names.add(dst)
        if dev["site"] not in sites_seen:
            sites_seen.append(dev["site"])
    for d in devices:
        if not d.get("model"):
            rec = ipl.get(d["name"]) or []
            d["model"] = next((x["comp"] for x in rec if x.get("comp")), None)

    # stacks: members that share one management IP in one site
    groups = {}
    for d in devices:
        if d["stack_member"] and d["ip"]:
            groups.setdefault((d["site"], d["ip"]), []).append(d)
    for (site, ip), mem in groups.items():
        gid = min(x["name"] for x in mem)
        for x in mem:
            x["stack"] = gid if len(mem) > 1 else None
    for d in devices:
        d.setdefault("stack", None)
    # firewall HA pairs: FW02 marked "(cluster)" shares FW01's IP
    for d in devices:
        if d["kind"] == "fw":
            twin = re.sub(r"FW0(\d)$", lambda m: "FW0" + ("2" if m.group(1) == "1" else "1"), d["name"])
            d["ha_peer"] = twin if twin in names and twin != d["name"] else None

    links, seen = [], set()
    for d in devices:
        for p in d["ports"]:
            if p.get("st") != "Active" or p.get("dst") not in names or not p.get("dp"):
                continue
            # the far side of a fibre link is written "G1/1/1 (SFP)", the port itself "G1/1/1"
            far = re.sub(r"\s*\(SFP\)$", "", str(p["dp"]))
            k = tuple(sorted([(d["name"], p["p"]), (p["dst"], far)]))
            if k in seen:
                continue
            seen.add(k)
            links.append(
                {
                    "a": d["name"], "ap": p["p"], "b": p["dst"], "bp": far,
                    "label": p.get("label"), "knc": p.get("knc"), "role": p.get("role"),
                }
            )

    hosts, hseen = [], set()
    for d in devices:
        for p in d["ports"]:
            dst = p.get("dst")
            if p.get("st") != "Active" or not dst or dst in names:
                continue
            rec = ipl.get(dst)
            ip = None
            if rec:
                vl = str(p.get("vlan") or "")
                ip = next((x["ip"] for x in rec if str(x["vlan"]) == vl), rec[0]["ip"])
            else:
                mm = IP_RE.search(str(p.get("note") or ""))
                ip = mm.group(0) if mm else None
            k = (dst, ip)
            if k in hseen:
                # second connection of a dual-homed host
                h = next(x for x in hosts if (x["name"], x["ip"]) == k)
                h["conns"].append({"dev": d["name"], "port": p["p"]})
                continue
            hseen.add(k)
            hosts.append(
                {
                    "name": dst, "ip": ip, "site": d["site"], "vlan": p.get("vlan"),
                    "role": (rec[0]["comp"] if rec else None) or p.get("role"),
                    "conns": [{"dev": d["name"], "port": p["p"]}],
                }
            )

    sites = [
        {"key": k, "name": SITES[k][0], "kind": SITES[k][1], "order": SITES[k][2]}
        for k in sorted(set(sites_seen), key=lambda k: SITES[k][2])
    ]
    out = {
        "generated": datetime.datetime.now().isoformat(timespec="seconds"),
        "source": os.path.basename(os.path.abspath(src)),
        "root": ROOT_DEVICE,
        "sites": sites,
        "devices": devices,
        "links": links,
        "hosts": hosts,
    }
    with open(out_path, "w", encoding="utf-8") as fh:
        json.dump(out, fh, ensure_ascii=False, indent=1)
    print(f"{len(sites)} sites, {len(devices)} devices, {len(links)} links, "
          f"{sum(len(d['ports']) for d in devices)} ports, {len(hosts)} hosts -> {out_path}")


if __name__ == "__main__":
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else "topology/topology.json")
