#!/usr/bin/env python3
"""Build the offline base map and the canal line for the Map view.

The Map view draws satellite tiles when the server can reach them (app/basemap.py). This script
makes what it falls back on when it cannot: a natural-colour map of the canal zone, packed as
standard MBTiles, so a server with no internet still shows real water, coast, lakes and desert.

  web3d/data/basemap.mbtiles   256 px JPEG tiles: zoom 5-9 for Egypt and Sinai, 10-12 for the canal
  web3d/data/canal.js          canal centreline from the water mask, the 2015 channel, km marks
  web/login-map.jpg            the canal beside the sign-in form

Usage:
  pip install numpy opencv-python-headless scipy scikit-image tifffile imagecodecs
  python3 tools/3d/build_basemap.py SRC

SRC holds:
  ne/ne_10m_{land,lakes,roads,railroads,urban_areas,rivers_lake_centerlines}.geojson
      Natural Earth 1:10m, public domain (github.com/nvkelso/natural-earth-vector)
  wbd/ASTWBDV001_N{29,30,31}E{031,032,033}.zip
      ASTER Global Water Bodies Database V001, 1 arc-second, NASA/METI (LP DAAC)
  bmng.jpg
      NASA Blue Marble, 5400 x 2700 (ships in the PyPI package basemap-data)
"""
import io
import json
import math
import os
import re
import sqlite3
import sys
import zipfile

import cv2
import numpy as np

HERE = os.path.dirname(os.path.realpath(__file__))
ROOT = os.path.realpath(os.path.join(HERE, "..", ".."))
REGION = (27.0, 25.5, 38.0, 35.0)      # lon_min, lat_min, lon_max, lat_max: zoom 5-9
CORRIDOR = (31.78, 29.62, 32.98, 31.56)  # zoom 10-12
LON0, LAT0 = 32.32, 30.60
KX, KZ = 111.32 * math.cos(math.radians(LAT0)), 110.57
JPEG_Q = 80

# The channel opened in 2015 is newer than the water mask. Drawn by eye over the 2016 Sentinel-2
# cloudless mosaic (EOX, CC BY 4.0), good to about 50 m.
NEW_CHANNEL = [
    (32.34220, 30.71900), (32.34500, 30.71000), (32.35130, 30.70000), (32.35310, 30.68700),
    (32.35140, 30.67700), (32.34650, 30.65700), (32.34280, 30.63800), (32.33920, 30.61850),
    (32.33560, 30.60050), (32.33500, 30.58800), (32.33800, 30.56600), (32.34320, 30.54350),
    (32.34750, 30.51000), (32.35200, 30.48600), (32.35480, 30.46600), (32.35560, 30.45000),
    (32.35600, 30.43600), (32.36050, 30.41600),
]
# Points the main channel goes through, north to south, so the path finder follows it across the lakes.
WAYPOINTS = [(31.262, 32.3075), (31.14, 32.3025), (30.80, 32.315), (30.70, 32.343), (30.57, 32.306),
             (30.42, 32.36), (30.33, 32.42), (30.245, 32.51), (30.10, 32.572), (29.932, 32.563)]
# Farmland the 7 km Blue Marble pixels are too coarse to show (rough outlines).
FARMS = [
    [(32.02, 30.62), (32.12, 30.80), (32.20, 30.92), (32.29, 30.92), (32.30, 30.76), (32.33, 30.66), (32.27, 30.62),
     (32.20, 30.60), (32.10, 30.585)],
    [(31.80, 30.50), (31.80, 30.62), (32.00, 30.60), (32.12, 30.575), (32.24, 30.575), (32.29, 30.545), (32.33, 30.50),
     (32.345, 30.43), (32.30, 30.42), (32.24, 30.485), (32.12, 30.53), (32.0, 30.54)],
    [(32.255, 30.42), (32.30, 30.42), (32.255, 30.36), (32.245, 30.31), (32.33, 30.27), (32.31, 30.255), (32.23, 30.30),
     (32.225, 30.37)],
    [(32.365, 30.62), (32.39, 30.60), (32.385, 30.50), (32.42, 30.44), (32.44, 30.38), (32.41, 30.36), (32.385, 30.42),
     (32.365, 30.50)],
    [(32.36, 30.98), (32.70, 31.00), (32.98, 31.00), (32.98, 30.90), (32.62, 30.88), (32.36, 30.84)],
    [(32.47, 30.05), (32.54, 30.16), (32.555, 30.10), (32.55, 30.01), (32.50, 29.985)],
]


# ---------------------------------------------------------------- projection
def mx(lon, z):
    return (lon + 180.0) / 360.0 * 256 * 2 ** z


def my(lat, z):
    r = np.radians(lat)
    return (1 - np.arcsinh(np.tan(r)) / math.pi) / 2 * 256 * 2 ** z


def lon_of(x, z):
    return x / (256 * 2 ** z) * 360.0 - 180.0


def lat_of(y, z):
    return np.degrees(np.arctan(np.sinh(math.pi * (1 - 2 * y / (256 * 2 ** z)))))


def tile_box(b, z):
    return (int(mx(b[0], z) // 256), int(my(b[3], z) // 256), int(mx(b[2], z) // 256), int(my(b[1], z) // 256))


# ---------------------------------------------------------------- sources
def load_water(src):
    """Water class at 1 arc-second, lon 31..34, lat 29..32, row 0 in the north."""
    import tifffile
    rows = []
    for la in (31, 30, 29):
        r = []
        for lo in (31, 32, 33):
            z = zipfile.ZipFile(os.path.join(src, "wbd", f"ASTWBDV001_N{la}E0{lo}.zip"))
            r.append(tifffile.imread(io.BytesIO(z.read(f"ASTWBDV001_N{la}E0{lo}_att.tif")))[:3600, :3600])
        rows.append(np.hstack(r))
    return np.vstack(rows)


def feats(src, name):
    return json.load(open(os.path.join(src, "ne", name + ".geojson")))["features"]


def rings(g):
    if not g:
        return
    if g["type"] == "Polygon":
        yield g["coordinates"]
    elif g["type"] == "MultiPolygon":
        yield from g["coordinates"]


def lines(g):
    if not g:
        return
    if g["type"] == "LineString":
        yield g["coordinates"]
    elif g["type"] == "MultiLineString":
        yield from g["coordinates"]


# ---------------------------------------------------------------- canal line
def centreline(water):
    from scipy.ndimage import gaussian_filter1d
    from skimage.graph import MCP_Geometric
    lon0, lat0, lon1, lat1 = 32.2, 31.30, 32.66, 29.90
    r0, c0 = int((32 - lat0) * 3600), int((lon0 - 31) * 3600)
    r1, c1 = int((32 - lat1) * 3600), int((lon1 - 31) * 3600)
    m = (water[r0:r1, c0:c1] > 0).astype(np.uint8)
    h, k = m.shape[0] // 2 * 2, m.shape[1] // 2 * 2
    m = m[:h, :k].reshape(h // 2, 2, k // 2, 2).max(axis=(1, 3)).astype(np.uint8)
    d = cv2.distanceTransform(m, cv2.DIST_L2, 5)
    cost = np.where(m > 0, 1 + 6 / np.clip(d, 0.5, 4), 60.0)
    rc = lambda la, lo: (int(((32 - la) * 3600 - r0) / 2), int(((lo - 31) * 3600 - c0) / 2))
    path = []
    for a, b in zip(WAYPOINTS, WAYPOINTS[1:]):
        A, B = rc(*a), rc(*b)
        y0, x0 = max(0, min(A[0], B[0]) - 60), max(0, min(A[1], B[1]) - 250)
        y1, x1 = max(A[0], B[0]) + 60, max(A[1], B[1]) + 250
        mcp = MCP_Geometric(cost[y0:y1, x0:x1])
        mcp.find_costs([(A[0] - y0, A[1] - x0)], [(B[0] - y0, B[1] - x0)])
        p = mcp.traceback((B[0] - y0, B[1] - x0))
        path += [(q[0] + y0, q[1] + x0) for q in p][1 if path else 0:]
    P = np.array([(31 + (p[1] * 2 + 1 + c0) / 3600, 32 - (p[0] * 2 + 1 + r0) / 3600) for p in path])
    return np.column_stack([gaussian_filter1d(P[:, i], 9, mode="nearest") for i in (0, 1)])


def km_marks(line):
    """Kilometre posts, interpolated between the radar sites whose canal km is on record."""
    d = np.concatenate([[0], np.cumsum(np.hypot(np.diff(line[:, 0]) * KX, np.diff(line[:, 1]) * KZ))])
    txt = open(os.path.join(ROOT, "web3d", "data", "geo-sites.js")).read()
    at = [(0.0, 0.0)]
    for m in re.finditer(r"lat: ([\d.]+),\s*lon: ([\d.]+),\s*km: ([\d.]+)", txt):
        la, lo, km = map(float, m.groups())
        off = np.hypot((line[:, 0] - lo) * KX, (line[:, 1] - la) * KZ)
        if off.min() < 3 and km > 5:
            at.append((km, float(d[off.argmin()])))
    at.sort()
    ks, ds = zip(*at)
    out = []
    for km in range(0, 161, 10):
        s = np.interp(km, ks, ds)
        i = int(np.searchsorted(d, s))
        i = min(max(i, 1), len(d) - 1)
        t = (s - d[i - 1]) / max(d[i] - d[i - 1], 1e-9)
        p = line[i - 1] * (1 - t) + line[i] * t
        out.append([km, round(float(p[0]), 5), round(float(p[1]), 5)])
    return out


def thin(line, tol):
    a = np.column_stack([line[:, 0] * KX, line[:, 1] * KZ]).astype(np.float32).reshape(-1, 1, 2)
    b = cv2.approxPolyDP(a, tol, False).reshape(-1, 2)
    return [[round(float(x) / KX, 5), round(float(y) / KZ, 5)] for x, y in b]


# ---------------------------------------------------------------- painting
def fbm(h, w, x0, y0, base, octaves, seed):
    """Value noise in world pixels, so neighbouring images meet without a step."""
    out = np.zeros((h, w), np.float32)
    amp, tot = 1.0, 0.0
    for o in range(octaves):
        s = base / 2 ** o
        if s < 1.5:
            break
        gx0, gy0 = int(math.floor(x0 / s)) - 1, int(math.floor(y0 / s)) - 1
        gw, gh = int(w / s) + 5, int(h / s) + 5
        ix, iy = np.meshgrid(np.arange(gx0, gx0 + gw), np.arange(gy0, gy0 + gh))
        n = (ix * 374761393 + iy * 668265263 + (seed + o) * 144269504) & 0xFFFFFFFF
        n = ((n ^ (n >> 13)) * 1274126177) & 0xFFFFFFFF
        g = (((n ^ (n >> 16)) & 0xFFFF) / 65535.0).astype(np.float32)
        mxx = ((np.arange(w, dtype=np.float32) + x0) / s - gx0).astype(np.float32)
        myy = ((np.arange(h, dtype=np.float32) + y0) / s - gy0).astype(np.float32)
        out += amp * cv2.remap(g, np.tile(mxx, (h, 1)), np.tile(myy[:, None], (1, w)), cv2.INTER_CUBIC)
        tot += amp
        amp *= 0.55
    return out / tot


def paint(src, water, colour, z, box, S):
    """One image in web-mercator pixels at zoom z covering the tile box."""
    x0, y0 = box[0] * 256, box[1] * 256
    w, h = (box[2] - box[0] + 1) * 256, (box[3] - box[1] + 1) * 256
    lon = lon_of(x0 + np.arange(w) + 0.5, z)
    lat = lat_of(y0 + np.arange(h) + 0.5, z)
    mpp = 156543.03 * math.cos(math.radians(30.6)) / 2 ** z
    px = lambda cs: np.array([[mx(a, z) - x0, float(my(b, z)) - y0] for a, b in (c[:2] for c in cs)])
    fill = lambda im, polys, v: cv2.fillPoly(im, [np.round(p * 16).astype(np.int32) for p in polys], v, cv2.LINE_AA, 4)
    stroke = lambda im, ls, v, t: cv2.polylines(im, [np.round(p * 16).astype(np.int32) for p in ls], False, v, t, cv2.LINE_AA, 4)
    near = lambda cs: not (max(c[0] for c in cs) < lon[0] - 0.2 or min(c[0] for c in cs) > lon[-1] + 0.2 or
                           max(c[1] for c in cs) < lat[-1] - 0.2 or min(c[1] for c in cs) > lat[0] + 0.2)

    # water coverage 0..1: Natural Earth outside the mask, the 30 m mask inside it
    land = np.zeros((h, w), np.uint8)
    for f in S["land"]:
        for r in rings(f["geometry"]):
            if near(r[0]):
                fill(land, [px(r[0])], 255)
    for f in S["lakes"]:
        for r in rings(f["geometry"]):
            if near(r[0]):
                fill(land, [px(r[0])], 0)
    wet = 1 - land.astype(np.float32) / 255
    step = max(1, mpp / 30.9)
    m = (water > 0).astype(np.uint8) * 255
    if step > 1.5:
        m = cv2.blur(m, (int(round(step)),) * 2)
    mapx = np.tile(((lon - 31) * 3600).astype(np.float32), (h, 1))
    mapy = np.tile(((32 - lat) * 3600).astype(np.float32)[:, None], (1, w))
    mask = cv2.remap(m, mapx, mapy, cv2.INTER_LINEAR, borderValue=0).astype(np.float32) / 255
    inside = (mapx > 2) & (mapx < 10797) & (mapy > 2) & (mapy < 10797)
    wet = np.where(inside, mask, wet)
    ch = np.zeros((h, w), np.uint8)
    stroke(ch, [px(NEW_CHANNEL)], 255, max(1, round(260 / mpp)))
    wet = np.maximum(wet, ch.astype(np.float32) / 255 * min(1, 300 / mpp))

    # colour of the land and of the sea, each spread under the other so the coast has no halo
    s = 5400 / 360
    cx = np.tile(((lon + 180) * s - 0.5).astype(np.float32), (h, 1))
    cy = np.tile(((90 - lat) * s - 0.5).astype(np.float32)[:, None], (1, w))
    ground = cv2.remap(colour["land"], cx, cy, cv2.INTER_CUBIC)
    deep = cv2.remap(colour["sea"], cx, cy, cv2.INTER_CUBIC)

    n1 = fbm(h, w, x0, y0, 90000 / mpp, 7, 11)
    n2 = fbm(h, w, x0, y0, 9000 / mpp, 6, 23)
    n3 = fbm(h, w, x0, y0, 1400 / mpp, 5, 37)
    # farmland: where the source colour is green, plus the strips drawn by hand
    b, g, r = ground[..., 0], ground[..., 1], ground[..., 2]
    green = np.clip((g - r + 14) / 16, 0, 1) * np.clip((150 - r) / 50, 0, 1)
    hand = np.zeros((h, w), np.uint8)
    fill_list = [px(p) for p in FARMS]
    for p in fill_list:
        fill(hand, [p], 255)
    hand = cv2.GaussianBlur(hand.astype(np.float32) / 255, (0, 0), max(1.0, 1900 / mpp))
    green = np.maximum(green, hand * 0.95)
    # the edge of the farmland follows the noise, not the outline
    farm = np.clip((green * 1.25 + (n2 - 0.5) * 2.1 + (n3 - 0.5) * 0.9 - 0.62) * 4, 0, 1) * np.clip(green * 5 - 0.6, 0, 1)

    # desert: the source colour, lifted, with dune and gravel texture
    lum = 0.114 * b + 0.587 * g + 0.299 * r
    desert = np.array([118, 158, 196], np.float32) * 0.45 + ground * 0.62
    ridge = 1 - np.abs(2 * n2 - 1)
    tex = 1 + (n1 - 0.5) * 0.24 + (ridge - 0.7) * 0.16 + (n3 - 0.5) * 0.18
    desert *= tex[..., None]
    # fields: a skewed grid of plots in different greens and fallow browns
    P = 420 / mpp
    if P > 3:
        gx, gy = np.meshgrid(np.arange(w) + x0, np.arange(h) + y0)
        # plots turn slowly across the land, the way they follow canals and roads
        gx, gy = gx + (n2 - 0.5) * P * 9, gy + (n1 - 0.5) * P * 26
        u, v2 = gx * 0.985 + gy * 0.17, gy * 0.985 - gx * 0.17
        iu, iv = np.floor(u / P), np.floor(v2 / (P * 0.55))
        hsh = np.modf(np.abs(np.sin(iu * 12.9898 + iv * 78.233) * 43758.5453))[0].astype(np.float32)
        edge = ((u / P - iu) < 0.09) | ((v2 / (P * 0.55) - iv) < 0.13)
    else:
        hsh, edge = n3, np.zeros((h, w), bool)
    pal = np.array([[58, 92, 74], [66, 108, 84], [74, 112, 104], [92, 136, 150]], np.float32)
    idx = np.clip(hsh * 3.4 - 0.05, 0, 2.999)
    i0 = idx.astype(np.int32)
    ft = (idx - i0)[..., None]
    fields = pal[i0] * (1 - ft) + pal[i0 + 1] * ft
    fields *= (0.9 + (n2 - 0.5) * 0.4)[..., None]
    fields[edge] = fields[edge] * 0.75 + np.array([110, 142, 160], np.float32) * 0.25
    out = desert * (1 - farm[..., None]) + fields * farm[..., None]

    # towns, roads, railways
    town = np.zeros((h, w), np.uint8)
    for f in S["urban"]:
        for rr in rings(f["geometry"]):
            if near(rr[0]):
                fill(town, [px(rr[0])], 255)
    t = cv2.GaussianBlur(town.astype(np.float32) / 255, (0, 0), max(0.8, 160 / mpp))
    t = np.clip((t * 1.25 + (n2 - 0.5) * 1.9 + (n3 - 0.5) * 1.1 - 0.62) * 3, 0, 1) * np.clip(t * 4, 0, 1)
    speck = fbm(h, w, x0, y0, max(3.2, 170 / mpp), 2, 71)
    roofs = np.array([126, 143, 157], np.float32) * (0.74 + speck * 0.5)[..., None]
    out = out * (1 - 0.8 * t[..., None]) + roofs * 0.8 * t[..., None]
    for group, colr, wid, al in ((S["minor"], (150, 170, 186), 1, 0.35), (S["major"], (120, 142, 158), max(1, round(45 / mpp)), 0.7)):
        r_ = np.zeros((h, w), np.uint8)
        stroke(r_, [px(c) for c in group if near(c)], 255, wid)
        a = (r_.astype(np.float32) / 255 * al * min(1, 320 / mpp))[..., None]
        out = out * (1 - a) + np.array(colr, np.float32) * a

    # water: shallow and pale at the shore, deep blue offshore, green-grey in the coastal lagoons
    wb = (wet > 0.5).astype(np.uint8)
    dist = cv2.distanceTransform(wb, cv2.DIST_L2, 5) * mpp / 1000
    sea = np.clip(dist / 26, 0, 1) ** 0.6
    shallow = np.array([146, 132, 74], np.float32)
    mid = np.array([112, 84, 34], np.float32)
    d3 = sea[..., None]
    wcol = np.where(d3 < 0.35, shallow + (mid - shallow) * d3 / 0.35, mid + (deep * 0.8 + mid * 0.2 - mid) * (d3 - 0.35) / 0.65)
    LON = np.tile(lon.astype(np.float32), (h, 1))
    LAT = np.tile(lat.astype(np.float32)[:, None], (1, w))
    lag = np.clip(1.4 - np.hypot((LON - 32.05) / 0.26, (LAT - 31.22) / 0.17), 0, 1)
    wcol = wcol * (1 - 0.6 * lag[..., None]) + np.array([112, 122, 92], np.float32) * 0.6 * lag[..., None]
    wcol *= (1 + (n1 - 0.5) * 0.10 + (n2 - 0.5) * 0.08)[..., None]
    narrow = np.clip(1 - dist / 0.6, 0, 1) * (cv2.blur(wb.astype(np.float32), (max(3, int(1500 / mpp) | 1),) * 2) < 0.45)
    wcol = wcol * (1 - 0.7 * narrow[..., None]) + np.array([92, 78, 36], np.float32) * 0.7 * narrow[..., None]
    # sand bank along the shore
    shore = cv2.GaussianBlur(wet, (0, 0), max(0.8, 90 / mpp)) - wet
    out *= (1 + np.clip(shore, 0, 0.5) * 0.35 * (1 - farm))[..., None]
    out = out * (1 - wet[..., None]) + wcol * wet[..., None]
    return np.clip(out, 0, 255).astype(np.uint8)


def paint_strips(src, water, colour, z, box, S, rows=4, pad=3):
    """paint() a few tile rows at a time, with overlap, so a laptop has the memory for it."""
    parts = []
    for y in range(box[1], box[3] + 1, rows):
        y1 = min(y + rows - 1, box[3])
        im = paint(src, water, colour, z, (box[0], y - pad, box[2], y1 + pad), S)
        parts.append(im[pad * 256:im.shape[0] - pad * 256].copy())
    return np.vstack(parts)


def spread(bmng):
    """Split Blue Marble into a land field and a sea field, each filled under the other."""
    a = bmng.astype(np.float32)
    is_sea = (a[..., 0] > a[..., 2] + 6)
    near = cv2.dilate(is_sea.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
    near_l = cv2.dilate((~is_sea).astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
    out = {}
    for name, bad in (("land", near), ("sea", near_l)):
        ok = (~bad).astype(np.float32)
        acc, wt = a * ok[..., None], ok.copy()
        f, fw = acc.copy(), wt.copy()
        for s in (2, 5, 12, 30):
            b = cv2.GaussianBlur(acc, (0, 0), s)
            bw = cv2.GaussianBlur(wt, (0, 0), s)
            need = (fw < 0.02)
            f[need], fw[need] = b[need], bw[need]
        out[name] = f / np.maximum(fw, 1e-4)[..., None]
    return out


# ---------------------------------------------------------------- packing
class MBTiles:
    def __init__(self, path):
        if os.path.exists(path):
            os.remove(path)
        self.c = sqlite3.connect(path)
        self.c.executescript(
            "PRAGMA page_size=4096; CREATE TABLE metadata (name TEXT, value TEXT);"
            "CREATE TABLE tiles (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB);"
            "CREATE UNIQUE INDEX tile_index ON tiles (zoom_level, tile_column, tile_row);")
        self.n = 0

    def image(self, im, z, box):
        for ty in range(box[1], box[3] + 1):
            for tx in range(box[0], box[2] + 1):
                t = im[(ty - box[1]) * 256:(ty - box[1] + 1) * 256, (tx - box[0]) * 256:(tx - box[0] + 1) * 256]
                ok, buf = cv2.imencode(".jpg", t, [cv2.IMWRITE_JPEG_QUALITY, JPEG_Q])
                self.c.execute("INSERT INTO tiles VALUES (?,?,?,?)", (z, tx, 2 ** z - 1 - ty, buf.tobytes()))
                self.n += 1

    def close(self, meta):
        self.c.executemany("INSERT INTO metadata VALUES (?,?)", meta.items())
        self.c.commit()
        self.c.execute("VACUUM")
        self.c.close()


def halve(im, box):
    """The next zoom out: pad to even tile numbers, then average 2 x 2."""
    l, t = box[0] % 2, box[1] % 2
    r, b = 1 - box[2] % 2, 1 - box[3] % 2
    im = cv2.copyMakeBorder(im, t * 256, b * 256, l * 256, r * 256, cv2.BORDER_REPLICATE)
    return cv2.resize(im, None, fx=0.5, fy=0.5, interpolation=cv2.INTER_AREA), tuple(v // 2 for v in box)


def login_art(water):
    """The picture beside the sign-in form: the canal in the interface's own white and light blue."""
    z, w, h = 12, 2440, 3400
    x0, y0 = mx(31.952, z), float(my(31.337, z))
    lon, lat = lon_of(x0 + np.arange(w) + 0.5, z), lat_of(y0 + np.arange(h) + 0.5, z)
    mapx = np.tile(((lon - 31) * 3600).astype(np.float32), (h, 1))
    mapy = np.tile(((32 - lat) * 3600).astype(np.float32)[:, None], (1, w))
    wet = cv2.remap((water > 0).astype(np.uint8) * 255, mapx, mapy, cv2.INTER_LINEAR)
    pts = np.array([[mx(a, z) - x0, float(my(b, z)) - y0] for a, b in NEW_CHANNEL])
    cv2.polylines(wet, [np.round(pts * 16).astype(np.int32)], False, 255, 8, cv2.LINE_AA, 4)
    a = cv2.GaussianBlur(wet, (0, 0), 1.2).astype(np.float32)[..., None] / 255
    depth = np.clip(cv2.distanceTransform((wet > 127).astype(np.uint8), cv2.DIST_L2, 5) / 260, 0, 1)[..., None]
    halo = cv2.GaussianBlur(wet, (0, 0), 26).astype(np.float32)[..., None] / 255
    land = np.array([253, 249, 245], np.float32) * (1 - 0.55 * halo) + np.array([245, 235, 220], np.float32) * 0.55 * halo
    sea = np.array([231, 205, 170], np.float32) * (1 - depth) + np.array([222, 188, 142], np.float32) * depth
    im = cv2.resize((land * (1 - a) + sea * a).astype(np.uint8), (1220, 1700), interpolation=cv2.INTER_AREA)
    cv2.imwrite(os.path.join(ROOT, "web", "login-map.jpg"), im, [cv2.IMWRITE_JPEG_QUALITY, 88])


def main():
    src = sys.argv[1]
    data = os.path.join(ROOT, "web3d", "data")
    water = load_water(src)
    login_art(water)
    line = centreline(water)
    out = {"origin": {"lon": LON0, "lat": LAT0, "kx": round(KX, 4), "kz": KZ},
           "line": thin(line, 0.02), "newChannel": [list(p) for p in NEW_CHANNEL], "km": km_marks(line),
           "source": "Centreline from ASTER GWBD V001 (NASA/METI); 2015 channel drawn over Sentinel-2 cloudless 2016 (EOX, CC BY 4.0)"}
    with open(os.path.join(data, "canal.js"), "w") as fh:
        fh.write("/* Generated by tools/3d/build_basemap.py. Do not edit by hand. */\nwindow.CANAL = "
                 + json.dumps(out, separators=(",", ":")) + ";\n")

    roads = [(f["properties"].get("type") == "Major Highway", c) for f in feats(src, "ne_10m_roads")
             for c in lines(f["geometry"]) if any(27 < p[0] < 38 and 25 < p[1] < 36 for p in c)]
    S = {"land": feats(src, "ne_10m_land"), "lakes": feats(src, "ne_10m_lakes"), "urban": feats(src, "ne_10m_urban_areas"),
         "major": [c for m, c in roads if m], "minor": [c for m, c in roads if not m]}
    colour = spread(cv2.GaussianBlur(cv2.imread(os.path.join(src, "bmng.jpg")), (0, 0), 0.8))

    db = MBTiles(os.path.join(data, "basemap.mbtiles"))
    rb = tile_box(REGION, 9)
    region = paint_strips(src, water, colour, 9, rb, S, 4, 1)
    cb = tile_box(CORRIDOR, 12)
    corridor = paint_strips(src, water, colour, 12, cb, S)
    # let the detailed strip melt into the wide map at its edge
    s = 8
    sub = region[int(cb[1] * 256 / s - rb[1] * 256):, int(cb[0] * 256 / s - rb[0] * 256):]
    sub = sub[:corridor.shape[0] // s, :corridor.shape[1] // s]
    up = cv2.resize(sub, (corridor.shape[1], corridor.shape[0]), interpolation=cv2.INTER_CUBIC)
    h, w = corridor.shape[:2]
    ramp = np.minimum.reduce([np.tile(np.minimum(np.arange(w), np.arange(w)[::-1]), (h, 1)),
                              np.tile(np.minimum(np.arange(h), np.arange(h)[::-1])[:, None], (1, w))])
    a = np.clip(ramp / 420, 0, 1)[..., None].astype(np.float32)
    for y in range(0, h, 512):
        q = slice(y, y + 512)
        corridor[q] = (corridor[q] * a[q] + up[q] * (1 - a[q])).astype(np.uint8)
    # and put the strip's own colours back into the wide map, so zooming in changes only the detail
    small = cv2.resize(corridor, (w // s, h // s), interpolation=cv2.INTER_AREA)
    sub[:] = small

    im, box = region, rb
    for z in range(9, 4, -1):
        db.image(im, z, box)
        im, box = halve(im, box)
    im, box = corridor, cb
    for z in (12, 11, 10):
        db.image(im, z, box)
        im, box = halve(im, box)
    db.close({"name": "NetTwin canal zone", "format": "jpg", "type": "baselayer", "version": "1",
              "minzoom": "5", "maxzoom": "12", "bounds": ",".join(map(str, REGION)),
              "detail": ",".join(map(str, CORRIDOR)),
              "attribution": "Natural Earth; ASTER GWBD (NASA/METI); NASA Blue Marble"})
    print(f"basemap.mbtiles: {db.n} tiles, {os.path.getsize(os.path.join(data, 'basemap.mbtiles')) // 1024} KB; "
          f"canal line {len(out['line'])} points")
    if len(sys.argv) > 2:
        cv2.imwrite(os.path.join(sys.argv[2], "region.jpg"), region)
        cv2.imwrite(os.path.join(sys.argv[2], "corridor.jpg"), corridor)


if __name__ == "__main__":
    main()
