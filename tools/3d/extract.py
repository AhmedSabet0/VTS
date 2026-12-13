"""Extract the port-mapping workbooks into one JSON for the 3D topology page.
usage: extract.py OUT_DIR(with xlsx) IPLIST OUT_JSON"""

import glob, json, os, re, sys
import openpyxl

SRC, IPL, DST = sys.argv[1:4]
IP_RE = re.compile(r"(?:\d{1,3}\.){3}\d{1,3}")
ipl = openpyxl.load_workbook(IPL)["IP List"]
BY_NAME = {}
for r in range(2, ipl.max_row + 1):
    name, desc, loc, comp, typ, ip, mask, gw, vlan = (ipl.cell(r, c).value for c in range(1, 10))
    if name and ip:
        BY_NAME.setdefault(
            str(name).strip(),
            {
                "ip": str(ip).strip(),
                "vlan": vlan,
                "loc": str(loc or "").strip(),
                "comp": str(comp or desc or "").strip(),
                "gw": str(gw or "").strip(),
                "mask": str(mask or "").strip(),
                "type": str(typ or "").strip(),
                "desc": str(desc or "").strip(),
            },
        )
sites = []
for f in sorted(glob.glob(f"{SRC}/*_PortMapping_*.xlsx")):
    key = os.path.basename(f).split("_PortMapping")[0]
    wb = openpyxl.load_workbook(f)
    devs = []
    for ws in wb.worksheets:
        if ws.cell(1, 1).value != "Device Name":
            continue
        h = {
            str(ws.cell(1, c).value).strip(): c
            for c in range(1, ws.max_column + 1)
            if ws.cell(1, c).value
        }
        cell = str(ws.cell(2, 1).value or "")
        m = IP_RE.search(cell)
        ports = []
        for r in range(2, ws.max_row + 1):
            if not ws.cell(r, 2).value:
                continue
            g = lambda k: ws.cell(r, h[k]).value if k in h else None
            fl = ws.cell(r, 2).fill
            est = bool(fl.fill_type and str(fl.fgColor.rgb).endswith("F8CBAD"))
            p = {
                "p": str(g("Device Port")),
                "role": g("Role") or g("Group"),
                "vlan": g("VLAN"),
                "dst": g("Destination Device"),
                "dp": g("Destination Port"),
                "link": g("Link Type"),
                "label": g("Cable Label"),
                "knc": g("KNC No"),
                "loc": g("Location"),
                "note": g("Notes"),
                "st": g("Status"),
                "est": est,
            }
            ports.append(
                {
                    k: (str(v).strip() if isinstance(v, str) else v)
                    for k, v in p.items()
                    if v not in (None, "", False)
                }
            )
        devs.append(
            {
                "name": ws.title,
                "ip": m.group(0) if m else None,
                "cell": cell.replace("\n", " "),
                "ports": ports,
            }
        )
    sites.append({"key": key, "devices": devs})
json.dump(
    {"sites": sites, "ip": BY_NAME}, open(DST, "w"), ensure_ascii=False, separators=(",", ":")
)
n = sum(len(d["ports"]) for s in sites for d in s["devices"])
print(
    len(sites),
    "sites",
    sum(len(s["devices"]) for s in sites),
    "devices",
    n,
    "ports",
    os.path.getsize(DST),
    "bytes",
)
for s in sites:
    print(s["key"], [(d["name"], d["ip"], len(d["ports"])) for d in s["devices"]])
