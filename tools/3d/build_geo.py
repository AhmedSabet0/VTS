#!/usr/bin/env python3
"""Build the offline base map for the 3D "Map" view.

Reads Natural Earth 1:10m GeoJSON (public domain) and writes
web3d/data/geo-map.js: land, lakes, the canal, Nile branches, roads,
railways and towns for the canal zone and the eastern Delta, projected to
local kilometres (x = east, z = south, origin near Ismailia).

The site positions are NOT generated here: they live in
web3d/data/geo-sites.js as plain lat/lon so they can be corrected by hand.

Usage:
  python3 tools/3d/build_geo.py <natural-earth-geojson-dir> [out.js]
The directory must hold these files from
https://github.com/nvkelso/natural-earth-vector/tree/master/geojson :
  ne_10m_land, ne_10m_lakes, ne_10m_rivers_lake_centerlines, ne_10m_roads,
  ne_10m_railroads, ne_10m_urban_areas  (each .geojson)
"""
import json
import math
import os
import sys

from shapely.geometry import LineString, MultiLineString, Polygon, box, shape
from shapely.ops import unary_union

LON0, LAT0 = 32.32, 30.60
KX = 111.32 * math.cos(math.radians(LAT0))
KZ = 110.57
BBOX = (30.2, 28.7, 34.6, 32.2)  # roads, rail, towns, rivers: lon_min, lat_min, lon_max, lat_max
LAND_BBOX = (27.0, 25.5, 38.0, 35.0)  # land and sea reach past the fog so no edge shows


def proj(lon, lat):
    return (round((lon - LON0) * KX, 2), round(-(lat - LAT0) * KZ, 2))


def ring_xy(coords):
    return [list(proj(x, y)) for x, y in coords]


def polys(geom):
    if geom.is_empty:
        return []
    if geom.geom_type == "Polygon":
        return [geom]
    if geom.geom_type in ("MultiPolygon", "GeometryCollection"):
        return [p for g in geom.geoms for p in polys(g)]
    return []


def lines(geom):
    if geom.is_empty:
        return []
    if geom.geom_type == "LineString":
        return [geom]
    if geom.geom_type in ("MultiLineString", "GeometryCollection"):
        return [l for g in geom.geoms for l in lines(g)]
    return []


def poly_out(p, tol):
    p = p.simplify(tol, preserve_topology=True)
    return {
        "outer": ring_xy(p.exterior.coords),
        "holes": [ring_xy(r.coords) for r in p.interiors if Polygon(r).area > 2e-6],
    }


def load(src, name):
    return json.load(open(os.path.join(src, name + ".geojson")))["features"]


# Hand-drawn water the 1:10m data does not hold (approximate outlines).
LAKE_TIMSAH = [
    (32.256, 30.578), (32.271, 30.586), (32.288, 30.587), (32.306, 30.582),
    (32.318, 30.571), (32.314, 30.558), (32.296, 30.551), (32.276, 30.552),
    (32.260, 30.560), (32.253, 30.569),
]
LAKE_MANZALA = [
    (32.270, 31.215), (32.240, 31.262), (32.180, 31.292), (32.100, 31.318),
    (31.990, 31.342), (31.900, 31.362), (31.840, 31.380), (31.800, 31.330),
    (31.830, 31.240), (31.880, 31.150), (31.960, 31.060), (32.060, 31.010),
    (32.150, 31.005), (32.215, 31.040), (32.250, 31.110), (32.268, 31.170),
]
# Port Tawfik: Natural Earth stops the canal line a few km short of Suez Bay.
CANAL_TAIL = [(32.5730, 29.975), (32.5660, 29.945), (32.5600, 29.925)]


def main():
    src = sys.argv[1]
    out = sys.argv[2] if len(sys.argv) > 2 else "web3d/data/geo-map.js"
    clip = box(*BBOX)

    lclip = box(*LAND_BBOX)
    land = unary_union([shape(f["geometry"]).intersection(lclip) for f in load(src, "ne_10m_land")
                        if shape(f["geometry"]).intersects(lclip)])
    lakes = [("Great Bitter Lake", shape(f["geometry"]).intersection(clip)) for f in load(src, "ne_10m_lakes")
             if shape(f["geometry"]).intersects(clip)]
    lakes += [("Lake Timsah", Polygon(LAKE_TIMSAH)), ("Lake Manzala", Polygon(LAKE_MANZALA))]

    canal, rivers = [], []
    for f in load(src, "ne_10m_rivers_lake_centerlines"):
        g = shape(f["geometry"])
        if not g.intersects(clip):
            continue
        if f["properties"].get("name") == "Suez Canal":
            canal += lines(g)
        else:
            rivers += [l.simplify(0.002) for l in lines(g.intersection(clip))]
    pts = []
    for part in sorted(canal, key=lambda l: -max(c[1] for c in l.coords)):
        cs = list(part.coords)
        if cs[0][1] < cs[-1][1]:
            cs.reverse()
        for c in cs:
            if not pts or (abs(pts[-1][0] - c[0]) + abs(pts[-1][1] - c[1])) > 1e-4:
                pts.append(c)
    pts += CANAL_TAIL
    line = LineString(pts).simplify(0.0003)

    roads = {"major": [], "road": []}
    for f in load(src, "ne_10m_roads"):
        g = shape(f["geometry"])
        if not g.intersects(clip):
            continue
        t = f["properties"].get("type") or ""
        k = "major" if t == "Major Highway" else "road"
        roads[k] += [ring_xy(l.simplify(0.002).coords) for l in lines(g.intersection(clip))]
    rail = [ring_xy(l.simplify(0.002).coords) for f in load(src, "ne_10m_railroads")
            if shape(f["geometry"]).intersects(clip)
            for l in lines(shape(f["geometry"]).intersection(clip))]
    urban = [poly_out(p, 0.002) for f in load(src, "ne_10m_urban_areas")
             if shape(f["geometry"]).intersects(clip)
             for p in polys(shape(f["geometry"]).intersection(clip))]

    data = {
        "origin": {"lon": LON0, "lat": LAT0, "kx": round(KX, 4), "kz": KZ},
        "bbox": [list(proj(LAND_BBOX[0], LAND_BBOX[3])), list(proj(LAND_BBOX[2], LAND_BBOX[1]))],
        "land": [poly_out(p, 0.0012 if p.intersects(clip) else 0.01) for p in polys(land)],
        "lakes": [dict(name=n, **poly_out(p, 0.0008)) for n, g in lakes for p in polys(g)],
        "canal": ring_xy(line.coords),
        "canalLL": [[round(x, 5), round(y, 5)] for x, y in line.coords],
        "rivers": [ring_xy(l.coords) for l in rivers],
        "roads": roads,
        "rail": rail,
        "urban": urban,
        "source": "Natural Earth 1:10m (public domain); Lake Timsah, Lake Manzala and the Port Tawfik end hand-drawn",
    }
    with open(out, "w") as fh:
        fh.write("/* Generated by tools/3d/build_geo.py. Do not edit by hand. */\n")
        fh.write("window.VTS_GEO = " + json.dumps(data, separators=(",", ":")) + ";\n")
    print(f"wrote {out}: land {len(data['land'])}, lakes {len(data['lakes'])}, rivers {len(rivers)}, "
          f"roads {len(roads['major'])}+{len(roads['road'])}, rail {len(rail)}, urban {len(urban)}, "
          f"{os.path.getsize(out) // 1024} KB")


if __name__ == "__main__":
    main()
