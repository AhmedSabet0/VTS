/* Risks reported by Zabbix, marked where they are: a red sign and frame on the device or host, the
   reason on its label, the count on its site. The popups are in web/zabbix.js. Loaded after live.js. */
"use strict";

const RISK = (() => {
  const group = new THREE.Group(); // signs and frames; map-view.js keeps it on inside a site
  scene.add(group);
  const labels = [];
  const RED = 0xcf2a30,
    AMBER = 0xb96b00;
  const col = (lvl) => (lvl >= 3 ? RED : AMBER);
  const inside = () => (window.__site && window.__site.current) || null;

  // the warning sign, always facing the camera
  const tex = {};
  function sign(hex) {
    if (tex[hex]) return tex[hex];
    const cv = document.createElement("canvas");
    cv.width = cv.height = 128;
    const g = cv.getContext("2d");
    g.lineJoin = "round";
    const tri = () => {
      g.beginPath();
      g.moveTo(64, 17);
      g.lineTo(115, 108);
      g.lineTo(13, 108);
      g.closePath();
    };
    tri();
    g.lineWidth = 22;
    g.strokeStyle = "#fff";
    g.stroke();
    tri();
    g.lineWidth = 9;
    g.strokeStyle = g.fillStyle = css(hex);
    g.fill();
    g.stroke();
    g.strokeStyle = g.fillStyle = "#fff";
    g.lineCap = "round";
    g.lineWidth = 11;
    g.beginPath();
    g.moveTo(64, 49);
    g.lineTo(64, 77);
    g.stroke();
    g.beginPath();
    g.arc(64, 95, 6.6, 0, 7);
    g.fill();
    return (tex[hex] = new THREE.CanvasTexture(cv));
  }

  function clear() {
    while (group.children.length) {
      const c = group.children.pop();
      if (c.geometry && !c.isSprite) c.geometry.dispose();
      c.material.dispose(); // the sign's texture is kept
    }
    for (const L of labels.splice(0)) {
      L.el.remove();
      const i = labelList.indexOf(L);
      if (i >= 0) labelList.splice(i, 1);
    }
    document.querySelectorAll(".lb-risk").forEach((e) => e.remove());
    document.querySelectorAll(".lb-dev.at-risk").forEach((e) => e.classList.remove("at-risk"));
    for (const d of Object.values(devs)) if (d.label) d.label.first = false;
    for (const s of Object.values(sites)) if (s.label) delete s.label.el.dataset.risk;
  }
  function put(o, site, near, far) {
    o.userData = { site, near, far };
    group.add(o);
  }
  function addSign(site, lvl, near, far, r) {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: sign(col(lvl)), depthTest: false, transparent: true }));
    s.renderOrder = 11;
    put(s, site, { p: near, r }, { p: far, r: 3 });
  }
  const line = (list) =>
    `<em class="lb-risk${list[0].level >= 3 ? "" : " low"}">${ZBX.SIGN}<span dir="auto">${esc(list[0].name)}</span>${list.length > 1 ? `<b>+${list.length - 1}</b>` : ""}</em>`;

  const endpointOf = (key) => {
    const [name, ip] = key.split("|");
    return eps.find((e) => e.name === name && (e.ip || "") === (ip || "")) || null;
  };

  function draw() {
    clear();
    if (LV.busy || (typeof failState !== "undefined" && failState)) return place();
    const Z = ZBX.now;
    const per = {};
    for (const p of Z.problems) if (p.site) per[p.site] = (per[p.site] || 0) + 1;
    for (const k in per)
      if (sites[k] && sites[k].label) {
        sites[k].label.el.dataset.risk = per[k];
        sites[k].label.el.classList.add(level(k) >= 3 ? "lv-bad" : "lv-warn");
      }
    for (const key in Z.objects) {
      const lvl = Z.objects[key].level;
      if (!lvl) continue;
      const list = ZBX.on(key),
        d = devs[key];
      if (d && d.body && !d.hidden) {
        const P = posOf(d),
          f = DEVICE.frame(d, col(lvl), 0.1);
        f.position.copy(P);
        f.material.transparent = true;
        f.userData.pulse = true;
        const pulse = f.userData;
        put(f, d.site);
        Object.assign(f.userData, pulse);
        const side = P.x >= d.site.center.x - 0.01 ? 1 : -1;
        addSign(d.site, lvl, P.clone().add(new THREE.Vector3((side * d.dim.W) / 2 + side * 0.74, 0, d.dim.D / 2)), P.clone().add(new THREE.Vector3(0, 1.4, 0)), 0.84);
        if (d.label && list.length) {
          d.label.el.insertAdjacentHTML("beforeend", line(list));
          d.label.el.classList.add("at-risk");
          d.label.first = true;
        }
        continue;
      }
      const e = endpointOf(key);
      if (!e || !e.pos) continue;
      const P = e.pos.clone().add(new THREE.Vector3(0, 1.35, 0));
      addSign(e.site, lvl, P, P, 0.74);
      if (mode !== "logical" && list.length) {
        const L = addLabel("lb-dev lb-host at-risk", `${esc(e.name)}<small>${esc(e.ip || "")}</small>${line(list)}`, P.clone().add(new THREE.Vector3(0, 0.8, 0)), e.color, () => select(e));
        L.must = L.first = true;
        L.site = e.site;
        labels.push(L);
      }
    }
    place();
  }
  /* beside the devices one is looking at the signs are small; over the rest of the network they are
     large enough to be found from far away. Inside a site only its own show. */
  let nearWas = null;
  function place() {
    const s = inside(),
      close = s || nearSite;
    nearWas = nearSite;
    for (const c of group.children) {
      const u = c.userData;
      c.visible = !s || u.site === s;
      if (!u.near) continue;
      const v = u.site === close ? u.near : u.far;
      c.position.copy(v.p);
      c.scale.set(v.r, v.r, 1);
    }
    for (const L of labels) {
      L.isoHide = !!s && L.site !== s;
      L.show = L.site === close; // from afar the sign is enough
    }
  }
  const level = (site) => ZBX.of(site).reduce((a, p) => Math.max(a, p.level), 0);

  /* go to a device or a host: into its site, with its sheet open */
  function show(o) {
    const t = devs[o.key] || endpointOf(o.key);
    if (!t) return void (location.href = "/#/zabbix");
    if (typeof PKT !== "undefined" && PKT.isOpen()) PKT.close();
    if (failState) clearFail();
    if (mode === "failure" || mode === "logical") setMode("physical");
    const S = window.__site;
    if (S && t.site.group && S.current !== t.site) S.enter(t.site, t);
    else select(t);
  }

  const _paint = paint;
  paint = function () {
    _paint();
    draw();
  };
  const _dev = renderDevice;
  renderDevice = function (d) {
    _dev(d);
    ZBX.sheet(d.name, pbody, pbody.querySelector(".lv-dev"));
  };
  const _end = renderEndpoint;
  renderEndpoint = function (e) {
    _end(e);
    ZBX.sheet(e.name + "|" + (e.ip || ""), pbody, pbody.querySelector(".sec"));
  };
  ZBX.names(Object.fromEntries(Object.entries(sites).map(([k, s]) => [k, s.title])));
  ZBX.onShow(show);

  setInterval(() => nearSite !== nearWas && place(), 250); // the camera came to another site
  if (!REDUCED)
    setInterval(() => {
      const k = 0.62 + 0.38 * Math.sin(performance.now() / 280);
      for (const m of group.children) if (m.userData.pulse) m.material.opacity = k;
    }, 90);
  return { group, place, level, show, count: (site) => ZBX.of(site).length, draw };
})();
