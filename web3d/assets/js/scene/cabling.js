/* Where every cable of a site runs, and what colour it has.
   A cable must be easy to follow by eye, so the runs are laid out like the tracks of a circuit
   board: no two cables share a track, and tracks that cross do so at a right angle on two planes.
   - A cable drops straight from its port to a track of its own in the gap under the device.
   - Between devices it then climbs in a lane of its own in the gutter beside or between the racks.
   - To a host it goes on to a track of its own on the board under the racks, comes down in the
     aisle beside the host, and enters the host from behind.
   The racks, the gaps, the gutters and the hosts are placed from the number of tracks they need. */
"use strict";

const CABLING = (() => {
  /* Colours of patch cords, far apart from each other. Red is left out: it means down. */
  const HUES = [0x1769e0, 0xf27a0a, 0x14a05a, 0xd6279c, 0x12aed0, 0xdba900, 0x7d3fe0, 0x8c5326, 0x23324a, 0x84bb1c];
  const R_CORD = 0.036,
    R_HOST = 0.031;
  const TRACK = 0.13, // between two tracks under a device or in a gutter
    BOARD = 0.112, // between two tracks on the board
    HOST_X = 1.7, // between two columns of hosts
    HOST_Z = 1.6; // between two rows
  const V = (x, y, z) => new THREE.Vector3(x, y, z);

  /* Colour by cable, or by what the cable is for. The choice is kept for the next visit. */
  let by = "each";
  try {
    if (localStorage.getItem("nettwin.cables") === "type") by = "type";
  } catch (e) {}

  /* Tracks for a set of horizontal runs {x0: the port end, x1: where it turns, from: its device}.
     Runs of one device that turn left take their tracks from the left port down, those that turn
     right from the right port down, so they never cross each other; two runs share a height only
     when they are clear of each other. */
  function tracks(runs) {
    const order = runs.slice().sort((a, b) => {
      const la = a.x1 < a.x0,
        lb = b.x1 < b.x0;
      if (a.from !== b.from) return a.from < b.from ? -1 : 1;
      return la !== lb ? (la ? -1 : 1) : la ? a.x0 - b.x0 : b.x0 - a.x0;
    });
    const rows = [],
      done = [];
    let n = 0;
    for (const r of order) {
      const lo = Math.min(r.x0, r.x1) - 0.12,
        hi = Math.max(r.x0, r.x1) + 0.12;
      let t = 0;
      for (const q of done) if (q.from === r.from && q.lo < hi && q.hi > lo) t = Math.max(t, q.track + 1);
      while (rows[t] && rows[t].some(([a, b]) => a < hi && b > lo)) t++;
      (rows[t] = rows[t] || []).push([lo, hi]);
      r.track = t;
      r.lo = lo;
      r.hi = hi;
      done.push(r);
      n = Math.max(n, t + 1);
    }
    return n;
  }

  /* s: the site, tiers: its rows of devices from the lowest up, each already built.
     Returns the size of the platform and the runs; sets where every device and host stands. */
  function plan(s, tiers) {
    const RACK_W = DEVICE.rackWidth(s) + 0.49;
    const nCol = Math.max(1, ...tiers.map((r) => r.length));
    const low = {};
    tiers.forEach((row, ri) =>
      row.forEach((d, i) => {
        d.row = ri;
        d.col = Math.floor((nCol - row.length) / 2) + i;
        if (!d.hidden && d.dim.rack && !low[d.col]) low[d.col] = d;
      })
    );
    // the cables of the site
    const cords = links
      .filter((L) => !L.inter && !L.backup && !L.casc && L.a.site === s && L.b.site === s)
      .map((L) => ({ L, a: L.a, b: L.b, pa: DEVICE.portOf(L.a, L.pa), pb: DEVICE.portOf(L.b, L.pb), r: R_CORD }));
    const runs = [];
    for (const e of s.endpoints)
      for (const cn of e.conns)
        if (cn.port.st === "Active") runs.push({ host: e, a: cn.dev, pa: cn.port, r: R_HOST });
    const all = cords.concat(runs);
    /* A port the panel does not show, because the model on record does not have it: its cable leaves
       from the back and comes round the side of the rack. */
    const behind = (d, p) => DEVICE.mouth(d, p).z < 0;
    let backs = 0;
    for (const c of all) {
      c.backA = behind(c.a, c.pa) ? ++backs : 0;
      c.backB = c.b && behind(c.b, c.pb) ? ++backs : 0;
    }

    /* ---- gutters: one left of the first rack, one between every two, one right of the last */
    const gut = Array.from({ length: nCol + 1 }, () => []);
    for (const c of cords) {
      if (c.a.row === c.b.row && c.a.col !== c.b.col && !c.backA && !c.backB) continue; // one straight track under both
      const [m, n] = [Math.min(c.a.col, c.b.col), Math.max(c.a.col, c.b.col)];
      c.g = m !== n ? m + 1 : m === nCol - 1 && nCol > 1 ? nCol : m;
      gut[c.g].push(c);
    }
    for (const c of runs)
      if (low[c.a.col] !== c.a || c.backA) {
        c.g = c.a.col === nCol - 1 && nCol > 1 ? nCol : c.a.col;
        gut[c.g].push(c);
      }
    // the shortest climb runs next to the rack; between two racks, in the middle of the gutter
    const climb = (c) => (c.b ? Math.abs(c.a.row - c.b.row) : c.a.row + 0.5);
    gut.forEach((list) => list.sort((p, q) => climb(p) - climb(q) || p.a.row - q.a.row || p.a.col - q.a.col));
    const wide = gut.map((l, i) => (i > 0 && i < nCol ? Math.max(0.65, l.length * TRACK + 0.34) : l.length * TRACK + 0.2));
    const colX = [];
    let x = 0;
    for (let c = 0; c < nCol; c++) {
      if (c) x += RACK_W + wide[c];
      colX.push(x);
    }
    const mid = x / 2;
    for (let c = 0; c < nCol; c++) colX[c] -= mid;
    gut.forEach((list, i) =>
      list.forEach((c, k) => {
        if (i === 0) c.gx = colX[0] - RACK_W / 2 - 0.16 - k * TRACK;
        else if (i === nCol) c.gx = colX[nCol - 1] + RACK_W / 2 + 0.16 + k * TRACK;
        else c.gx = (colX[i - 1] + colX[i]) / 2 + (k - (list.length - 1) / 2) * TRACK;
      })
    );
    s.gutter = [wide[0], wide[nCol]];

    // where a cable leaves its device, seen from the front; two ports above each other drop side by side
    const exit = (d, p) => {
      const q = DEVICE.mouth(d, p),
        o = (d.dim.pitch || 0.2) * 0.24;
      return { x: colX[d.col] + q.x + (q.y > 0.02 ? o : q.y < -0.02 ? -o : 0), px: colX[d.col] + q.x, py: q.y, pz: q.z };
    };
    for (const c of all) {
      c.A = exit(c.a, c.pa);
      if (c.b) c.B = exit(c.b, c.pb);
    }

    /* ---- hosts stand in the order of their ports, so their cables fan out instead of crossing */
    const n = s.endpoints.length,
      cols = n ? Math.max(4, Math.ceil(Math.sqrt(n * 2.4))) : 0,
      rows = cols ? Math.ceil(n / cols) : 0;
    const place = new Map();
    for (const c of runs) (place.get(c.host) || place.set(c.host, []).get(c.host)).push(c.A.x);
    const key = (e) => {
      const v = place.get(e);
      return v ? v.reduce((a, b) => a + b, 0) / v.length : 1e6;
    };
    s.endpoints.sort((a, b) => key(a) - key(b) || a.name.localeCompare(b.name));
    // columns are filled one after the other; those with one host more stand in the middle
    const tall = n - cols * (rows - 1),
      firstTall = Math.floor((cols - tall) / 2);
    let i = 0;
    for (let c = 0; c < cols; c++) {
      const h = c >= firstTall && c < firstTall + tall ? rows : rows - 1;
      for (let r = 0; r < h; r++, i++) {
        const e = s.endpoints[i];
        e.col = c;
        e.row = r;
        e.lx = (c - (cols - 1) / 2) * HOST_X;
      }
    }
    // the aisle left of a column: its nearest host takes the lane beside the column
    const aisle = Array.from({ length: cols }, () => []);
    for (const c of runs) aisle[c.host.col].push(c);
    for (const l of aisle) {
      l.sort((p, q) => p.host.row - q.host.row || p.A.x - q.A.x);
      const p = Math.min(0.088, 0.62 / l.length);
      l.forEach((c, k) => {
        c.tx = c.host.lx - HOST_X / 2 + ((l.length - 1) / 2 - k) * p;
        c.k = l.filter((o) => o.host === c.host).indexOf(c);
      });
    }

    /* ---- tracks under each row of devices, and on the board */
    const under = tiers.map(() => []);
    for (const c of cords)
      if (c.g == null) under[c.a.row].push((c.ta = c.tb = { x0: c.A.x, x1: c.B.x, from: c.a.name, c }));
      else {
        if (!c.backA) under[c.a.row].push((c.ta = { x0: c.A.x, x1: c.gx, from: c.a.name, c }));
        if (!c.backB) under[c.b.row].push((c.tb = { x0: c.B.x, x1: c.gx, from: c.b.name, c }));
      }
    const board = [];
    for (const c of runs) {
      if (c.g != null && !c.backA) under[c.a.row].push((c.ta = { x0: c.A.x, x1: c.gx, from: c.a.name, c }));
      board.push((c.tt = { x0: c.g != null ? c.gx : c.A.x, x1: c.tx, from: c.a.name, c }));
    }
    const nUnder = under.map(tracks),
      nBoard = tracks(board);

    /* ---- heights, from the floor up */
    const y0 = nBoard ? 0.55 + nBoard * BOARD : 0.55;
    let y = y0;
    const trayTop = [],
      rowY = [];
    tiers.forEach((row, ri) => {
      const H = Math.max(...row.map((d) => d.dim.H));
      y += nUnder[ri] ? 0.16 + nUnder[ri] * TRACK : ri ? 0.35 : 0.2;
      trayTop[ri] = y - 0.02;
      rowY[ri] = y + 0.12 + H / 2;
      y = rowY[ri] + H / 2 + 0.18;
    });
    s.top = y + 0.5;
    const spread = colX[nCol - 1] - colX[0] + RACK_W + wide[0] + wide[nCol];
    const W = Math.max(spread, cols * HOST_X) + 3,
      Dp = 6 + rows * HOST_Z + (rows ? 1.9 : 0),
      zT = -Dp / 2 + 2.6;
    s.size = Math.max(W, Dp);
    tiers.forEach((row, ri) => row.forEach((d) => (d.at = V(colX[d.col], rowY[ri], zT))));
    for (const e of s.endpoints) e.at = V(e.lx, 0.35, zT + 4.5 + e.row * HOST_Z);

    /* ---- the runs themselves. Three planes in front of the racks: tracks, drops, tails */
    const z0 = zT + 1.44,
      z1 = z0 + 0.1,
      z2 = z1 + 0.09;
    const yU = (t, ri) => trayTop[ri] - t.track * TRACK,
      yB = (t) => y0 - 0.1 - t.track * BOARD;
    // from a port to the lane beside the rack
    const toLane = (d, E, track, back, gx) => {
      const y = rowY[d.row] + E.py,
        P = V(E.px, y, zT + E.pz);
      if (back) {
        const yb = y + (back % 5) * 0.09 - 0.18,
          zb = zT + E.pz - 0.12 - back * 0.07;
        return [P, V(E.px, y, zb), V(gx, y, zb), V(gx, yb, zb), V(gx, yb, z1)];
      }
      const u = yU(track, d.row);
      return [P, V(E.x, y, z1), V(E.x, u, z1), V(E.x, u, z0), V(gx, u, z0), V(gx, u, z1)];
    };
    for (const c of all) {
      let pts;
      if (c.L && c.g != null) pts = [...toLane(c.a, c.A, c.ta, c.backA, c.gx), ...toLane(c.b, c.B, c.tb, c.backB, c.gx).reverse()];
      else if (c.L) {
        const ya = rowY[c.a.row] + c.A.py,
          yb = rowY[c.b.row] + c.B.py,
          u = yU(c.ta, c.a.row);
        pts = [V(c.A.px, ya, zT + c.A.pz), V(c.A.x, ya, z1), V(c.A.x, u, z1), V(c.A.x, u, z0), V(c.B.x, u, z0), V(c.B.x, u, z1), V(c.B.x, yb, z1), V(c.B.px, yb, zT + c.B.pz)];
      } else {
        const u = yB(c.tt),
          e = c.host,
          zh = e.at.z - 0.66 - c.k * 0.1,
          hx = e.at.x + (c.k - 0.5) * 0.13,
          ya = rowY[c.a.row] + c.A.py,
          x = c.g != null ? c.gx : c.A.x;
        pts = c.g != null ? toLane(c.a, c.A, c.ta, c.backA, c.gx) : [V(c.A.px, ya, zT + c.A.pz), V(x, ya, z1)];
        pts.push(V(x, u, z1), V(x, u, z0), V(c.tx, u, z0), V(c.tx, u, z2), V(c.tx, 0.17, z2), V(c.tx, 0.17, zh), V(hx, 0.17, zh), V(hx, 0.26, e.at.z - 0.3));
      }
      const off = V(s.pos[0], 0, s.pos[1]);
      c.pts = DEVICE.bend(pts, 0.1).map((p) => p.add(off));
      c.curve = DEVICE.along(c.pts);
      c.site = s;
    }

    /* ---- colours: a cable differs from the ones it runs next to */
    const near = new Map(all.map((c) => [c, new Map()]));
    const beside = (list) =>
      list.forEach((c, k) => {
        for (let j = k + 1; j <= k + 4 && j < list.length; j++) {
          const o = list[j];
          if (o === c) continue;
          const w = 5 - (j - k);
          near.get(c).set(o, (near.get(c).get(o) || 0) + w);
          near.get(o).set(c, (near.get(o).get(c) || 0) + w);
        }
      });
    gut.forEach(beside);
    aisle.forEach(beside);
    for (const t of [...under, board]) beside(t.slice().sort((a, b) => a.track - b.track).map((r) => r.c));
    for (const d of s.devices) beside(all.filter((c) => c.a === d || c.b === d).sort((p, q) => (p.a === d ? p.A : p.B).x - (q.a === d ? q.A : q.B).x));
    const used = HUES.map(() => 0);
    for (const c of all) {
      const cost = HUES.map((h, k) => used[k] * 0.4);
      for (const [o, w] of near.get(c)) if (o.h != null) cost[o.h] += w * 3;
      c.h = cost.indexOf(Math.min(...cost));
      used[c.h]++;
      c.hue = HUES[c.h];
    }
    for (const c of all) {
      c.pa._cable = c;
      if (c.pb) c.pb._cable = c;
      if (c.L) c.L.cable = c;
    }
    s.racks = Object.keys(low).length;
    s.lay = { z: z2 + 0.12, top: y0 - 0.1, board: Math.max(0.6, nBoard * BOARD), left: colX[0] - RACK_W / 2 - wide[0], right: colX[nCol - 1] + RACK_W / 2 + wide[nCol], low };
    s.cables = all;
    s.cords = cords;
    s.runs = runs;
    const xs = runs.flatMap((c) => [c.tt.x0, c.tt.x1]);
    return {
      W,
      Dp,
      zT,
      racks: Object.keys(low).map((c) => {
        const inCol = s.devices.filter((d) => d.col === +c && !d.hidden && d.dim.rack);
        return {
          x: colX[c],
          top: Math.max(...inCol.map((d) => d.at.y)) + 0.85,
          shelves: inCol.filter((d) => d.dim.desk).map((d) => d.at.y - d.dim.H / 2 - 0.09),
        };
      }),
      board: runs.length ? { x0: Math.min(...xs) - 0.35, x1: Math.max(...xs) + 0.35, y0: y0 - 0.1 - nBoard * BOARD - 0.06, y1: y0 + 0.06, z: z0 - 0.06 } : null,
    };
  }

  /* Cables that a plan asks to move: [{dev, port, host}] gives a curve for each, from the new port to
     the host, laid out by the same rules on a plane in front of the cables that are there. */
  function moves(s, list) {
    const { z, top, board, left, right, low } = s.lay,
      off = V(s.pos[0], 0, s.pos[1]);
    let side = 0;
    const runs = list.map((m, i) => {
      const P = DEVICE.mouth(m.dev, m.port).add(m.dev.at),
        direct = low[m.dev.col] === m.dev && P.z > m.dev.at.z,
        o = (m.dev.dim.pitch || 0.2) * 0.24 * Math.sign(P.y - m.dev.at.y);
      const x0 = direct ? P.x + o : m.dev.col ? right + 0.15 + side++ * 0.13 : left - 0.15 - side++ * 0.13;
      return { x0, x1: m.host.lx - HOST_X / 2 + ((i % 5) - 2) * 0.1, from: m.dev.name, m, P, direct };
    });
    const n = tracks(runs),
      step = Math.min(0.24, board / n);
    return runs.map((r) => {
      const y = top - r.track * step,
        e = r.m.host.at,
        pts = [r.P, V(r.direct ? r.x0 : r.P.x, r.P.y, z + 0.1)];
      if (!r.direct) pts.push(V(r.x0, r.P.y, z + 0.1));
      pts.push(V(r.x0, y, z + 0.1), V(r.x0, y, z), V(r.x1, y, z), V(r.x1, y, z + 0.1), V(r.x1, 0.3, z + 0.1), V(r.x1, 0.3, e.z - 0.6), V(e.x, 0.3, e.z - 0.6), V(e.x, 0.36, e.z - 0.3));
      return DEVICE.along(DEVICE.bend(pts.map((p) => p.clone().add(off)), 0.1));
    });
  }

  const typeOf = (c) => (c.L ? C[c.L.cls] : c.host.color);
  const colour = (c) => (by === "each" ? c.hue : typeOf(c));
  return { plan, moves, colour, by: () => by, set: (v) => (by = v), HUES };
})();
