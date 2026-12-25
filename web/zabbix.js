/* Zabbix risks, on every page: the popups, the counts, and the "Zabbix" part of a device sheet.
   Loaded after shell.js. The data comes with the live state each page already receives
   (state.zabbix, see app/zabbix.py). While nothing is wrong, none of this is on the screen. */
"use strict";

const ZBX = (() => {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const SIGN = '<svg class="zx-sign" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.2 1.9 20.6h20.2z"/><path class="m" d="M12 9.6v5.2M12 17.7v.1"/></svg>';
  // popups on the screen at once; the rest are counted under them
  const room = () => (matchMedia("(max-width: 860px)").matches ? 1 : 3);
  let Z = { on: false, problems: [], objects: {} };
  let sites = {}; // site key -> name, given by the page
  let admin = false;
  let lostSeen = false; // the "no contact" popup was closed, until contact is back
  let quiet = false; // the page on the screen is the list itself
  let hook = null; // the 3D page opens a device in place instead of loading a page
  let title = "";
  const cards = new Map(); // popup key -> element

  /* ------------------------------------------------------------ what was closed already */
  const KEY = "nettwin-zabbix-closed";
  let closed = new Set();
  const read = () => {
    try {
      closed = new Set(JSON.parse(localStorage.getItem(KEY) || "[]"));
    } catch (e) {
      /* private mode: a popup closed here comes back on the next page, which does no harm */
    }
  };
  const write = () => {
    const open = new Set(Z.problems.map(keyOf));
    closed = new Set([...closed].filter((k) => open.has(k))); // forget the ones that are over
    try {
      localStorage.setItem(KEY, JSON.stringify([...closed]));
    } catch (e) {
      /* as above */
    }
  };
  // closed at this severity: if Zabbix raises it, it opens again
  const keyOf = (p) => p.id + ":" + p.level;

  /* ------------------------------------------------------------ small formatters */
  function ago(iso) {
    const s = Math.max(0, (Date.now() - new Date(iso)) / 1000);
    if (s < 60) return "just now";
    if (s < 3600) return Math.floor(s / 60) + " min ago";
    if (s < 86400) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min ago`;
    return `${Math.floor(s / 86400)} d ${Math.floor((s % 86400) / 3600)} h ago`;
  }
  const clock = (iso) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const word = (p) => (p.severity === "Disaster" ? "Disaster" : p.severity + " risk");
  const siteName = (k) => sites[k] || k || "";
  // the members of a stack share one address: name the first and count the rest
  const where = (p) => (p.objs.length ? p.objs[0].name + (p.objs.length > 1 ? ` +${p.objs.length - 1}` : "") : p.zhost || "Zabbix");
  function value(i) {
    const v = Number(i.value);
    if (/^(icmpping(\[|$)|agent\.ping)/.test(i.key) || (i.key === "demo" && i.name === "ICMP ping")) return v ? "Answers" : "No answer";
    if (/available\]$/.test(i.key)) return v === 1 ? "Available" : v === 2 ? "Not available" : "Unknown";
    if (i.value === "" || Number.isNaN(v)) return i.value;
    const n = (x) => (Math.abs(x) >= 100 ? Math.round(x) : Math.round(x * 10) / 10);
    if (i.units === "uptime" || (i.units === "s" && v > 3600)) return `${Math.floor(v / 86400)} d ${Math.floor((v % 86400) / 3600)} h`;
    if (i.units === "s") return n(v * 1000) + " ms";
    if (i.units === "%") return n(v) + "%";
    const big = ["", "K", "M", "G", "T"];
    let x = v, k = 0;
    const step = i.units === "B" ? 1024 : 1000;
    if (["B", "bps", "Bps"].includes(i.units)) while (x >= step && k < 4) (x /= step), k++;
    return n(x) + (i.units ? " " + big[k] + i.units.replace(/^!/, "") : "");
  }
  async function call(url, body) {
    const r = await fetch(url, {
      method: body === undefined ? "GET" : "POST",
      credentials: "same-origin",
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const j = await r.json().catch(() => null);
    if (!r.ok) throw new Error((j && j.detail) || r.statusText);
    return j;
  }

  /* ------------------------------------------------------------ popups */
  let box = null;
  function mount() {
    if (box) return;
    document.body.insertAdjacentHTML("beforeend", '<div id="zxPop" role="region" aria-label="Risks from Zabbix"><div id="zxCards"></div><p id="zxMore" hidden></p></div>');
    box = document.getElementById("zxCards");
    document.getElementById("zxPop").addEventListener("click", onClick);
  }
  async function onClick(ev) {
    const b = ev.target.closest("[data-zx-do]");
    if (!b) return;
    const card = b.closest(".zx-card"),
      act = b.dataset.zxDo;
    if (act === "all") {
      for (const p of Z.problems) closed.add(keyOf(p));
      write();
      return draw();
    }
    if (card.dataset.id === "lost") {
      lostSeen = true;
      return draw();
    }
    const p = Z.problems.find((x) => x.id === card.dataset.id);
    if (!p) return leave(card);
    if (act === "close") {
      closed.add(keyOf(p));
      write();
      draw();
    } else if (act === "show") {
      closed.add(keyOf(p)); // it has been seen, and the mark stays on the device
      write();
      draw();
      go(p);
    } else if (act === "ack") ack(p.id, b);
  }
  async function ack(id, b) {
    b.disabled = true;
    b.textContent = "Sending…";
    try {
      await call(`/api/zabbix/problems/${encodeURIComponent(id)}/ack`, {});
      const p = Z.problems.find((x) => x.id === id);
      if (p) p.acked = true;
      draw();
    } catch (e) {
      b.disabled = false;
      b.textContent = "Acknowledge";
      const c = b.closest(".zx-card, tr, .zx-row");
      let m = c.querySelector(".zx-err");
      if (!m) b.insertAdjacentHTML("afterend", '<span class="zx-err" role="alert"></span>'), (m = c.querySelector(".zx-err"));
      m.textContent = e.message;
    }
  }
  function go(p) {
    const o = p.objs[0];
    if (!o) return void (location.href = "/#/zabbix");
    if (hook) return hook(o);
    location.href = link(o);
  }
  const link = (o) => "/3d/?" + (o.kind === "host" ? "host=" : "dev=") + encodeURIComponent(o.key);

  function html(p) {
    return `<header>${SIGN}<b>${esc(word(p))}</b><span>${esc(siteName(p.site))}</span><button type="button" class="zx-short" data-zx-do="show">${esc(where(p))}</button><button type="button" class="zx-x" data-zx-do="close" aria-label="Close this popup">×</button></header>
      <div class="zx-b"><strong>${esc(where(p))}</strong><p dir="auto">${esc(p.name)}</p>${p.opdata ? `<p class="zx-v" dir="auto">${esc(p.opdata)}</p>` : ""}
        <time datetime="${esc(p.since)}">Since ${esc(clock(p.since))}, ${esc(ago(p.since))}</time>
        <div class="zx-a"><button type="button" class="zx-go" data-zx-do="show">${p.objs.length ? "Show it" : "Open the list"}</button>${admin ? '<button type="button" data-zx-do="ack">Acknowledge</button>' : ""}</div></div>`;
  }
  function add(key, cls, inner, isNew, before) {
    const el = document.createElement("section");
    el.className = "zx-card " + cls;
    el.dataset.id = key;
    el.setAttribute("role", "alert");
    el.innerHTML = inner;
    isNew ? box.prepend(el) : box.insertBefore(el, before || null);
    cards.set(key, el);
    if (isNew) {
      // news stays open for a while even beside an open sheet, then folds to its title there
      el.classList.add("new");
      setTimeout(() => el.classList.remove("new"), 12000);
    }
    return el;
  }
  function leave(el) {
    cards.delete(el.dataset.id);
    el.classList.add("out");
    setTimeout(() => el.remove(), 260);
  }

  function draw(fresh) {
    if (!box) return;
    const open = Z.on ? Z.problems : [];
    const due = Z.popup === false || quiet ? [] : open.filter((p) => !p.acked && !closed.has(keyOf(p)));
    due.sort((a, b) => b.level - a.level || (a.since < b.since ? 1 : -1));
    const show = due.slice(0, room()),
      keep = new Set(show.map((p) => p.id));
    const lost = Z.on && Z.ok === false && !lostSeen && !quiet;
    for (const [key, el] of [...cards]) {
      if (key === "lost" ? lost : keep.has(key)) continue;
      const still = key === "lost" || open.some((p) => p.id === key);
      if (still || !fresh || Z.ok === false) leave(el);
      else if (!el.classList.contains("over")) {
        // it ended while its popup was open: say so, then go
        el.classList.add("over");
        el.querySelector("header b").textContent = "Resolved";
        el.querySelector(".zx-a").remove();
        el.querySelector("time").textContent = "Ended at " + clock(new Date().toISOString());
        setTimeout(() => leave(el), 6000);
      }
    }
    // worst first, but what has just arrived stands above the rest
    let below = null;
    show.reverse().forEach((p) => {
      let el = cards.get(p.id);
      const sig = [p.level, p.name, p.opdata, admin, siteName(p.site)].join("|");
      if (!el) (el = add(p.id, "", html(p), fresh && known && !known.has(p.id), below)), (el.dataset.sig = sig);
      else if (el.dataset.sig !== sig) (el.innerHTML = html(p)), (el.dataset.sig = sig);
      el.classList.toggle("dis", p.level === 5);
      el.classList.toggle("low", p.level < 3);
      below = el;
    });
    if (lost && !cards.has("lost"))
      add(
        "lost",
        "lost",
        `<header>${SIGN}<b>No contact with Zabbix</b><button type="button" class="zx-x" data-zx-do="close" aria-label="Close this popup">×</button></header>
         <div class="zx-b"><p>${esc(Z.error || "It does not answer.")}</p><p>${Z.polled ? `The marks on the map are from ${esc(clock(Z.polled))}. New risks will not show until contact is back.` : "No risk can be shown until it answers."}</p></div>`,
        true,
      );
    const more = document.getElementById("zxMore"),
      n = due.length - show.length;
    more.hidden = due.length < 2;
    more.innerHTML = `${n ? `<a href="/#/zabbix">${n} more</a>` : `<a href="/#/zabbix">Open the list</a>`}<button type="button" data-zx-do="all">Close all</button>`;
    // a tab in the background says it too
    if (!title) title = document.title;
    const live = open.filter((p) => !p.acked).length;
    document.title = live ? `(${live}) ${title}` : title;
  }

  /* two short tones, only if it is switched on in Settings. A browser stays silent until the page
     has been clicked once; that is its own rule. */
  function beep(level) {
    try {
      const A = new (window.AudioContext || window.webkitAudioContext)();
      const g = A.createGain();
      g.connect(A.destination);
      g.gain.value = 0.12;
      [0, 0.22].forEach((t, i) => {
        const o = A.createOscillator();
        o.frequency.value = (level >= 4 ? 880 : 620) * (i ? 0.75 : 1);
        o.connect(g);
        o.start(A.currentTime + t);
        o.stop(A.currentTime + t + 0.16);
      });
      setTimeout(() => A.close(), 900);
    } catch (e) {
      /* no sound here */
    }
  }

  /* ------------------------------------------------------------ the live state */
  let known = null; // ids of the last picture
  function state(s) {
    Z = s.zabbix && s.zabbix.on ? s.zabbix : { on: false, problems: [], objects: {} };
    mount();
    if (Z.ok) lostSeen = false;
    const ids = new Set(Z.problems.map((p) => p.id));
    if (known && Z.sound && Z.popup !== false) {
      const fresh = Z.problems.filter((p) => !known.has(p.id));
      if (fresh.length) beep(Math.max(...fresh.map((p) => p.level)));
    }
    read();
    if (Z.on && Z.ok) write();
    draw(known !== null);
    known = ids;
    const nav = document.querySelector('#shell [data-page="zabbix"]');
    if (nav) {
      nav.hidden = !Z.on;
      const b = document.getElementById("nb-zabbix");
      b.textContent = Z.ok === false ? "!" : Z.problems.length || "";
      b.className = Z.ok === false ? "note" : "alarm";
    }
    document.querySelectorAll("[data-zx-sheet]").forEach((el) => fill(el, el.dataset.zxSheet));
  }
  window.addEventListener("storage", (ev) => ev.key === KEY && (read(), draw())); // closed in another tab
  setInterval(() => {
    for (const el of cards.values()) {
      const t = el.querySelector("time");
      if (t && t.dateTime && !el.classList.contains("over")) t.textContent = `Since ${clock(t.dateTime)}, ${ago(t.dateTime)}`;
    }
  }, 30000);

  /* ------------------------------------------------------------ one device or host */
  const cache = new Map(); // object -> {at, sig, data, busy}
  function fill(el, key) {
    const o = Z.objects[key];
    el.hidden = !Z.on || !o;
    if (el.hidden) return;
    const c = cache.get(key) || {};
    cache.set(key, c);
    const sig = JSON.stringify([o, Z.problems.filter((p) => p.objs.some((x) => x.key === key)).map((p) => [p.id, p.acked])]);
    if (c.data) paint(el, key, c.data);
    else if (!el.innerHTML) el.innerHTML = '<h4>Zabbix</h4><p class="zx-dim">Asking Zabbix…</p>';
    if (c.busy || (c.sig === sig && Date.now() - c.at < 20000)) return;
    c.busy = true;
    call("/api/zabbix/object/" + encodeURIComponent(key))
      .catch((e) => ({ known: true, error: e.message }))
      .then((d) => {
        Object.assign(c, { busy: false, at: Date.now(), sig, data: d });
        document.querySelectorAll("[data-zx-sheet]").forEach((x) => x.dataset.zxSheet === key && paint(x, key, d));
      });
  }
  function paint(el, key, d) {
    if (d.known === false) return void (el.hidden = true);
    const h = [];
    const probs = d.problems || [];
    if (d.error) h.push(`<p class="zx-dim">${esc(d.error)}</p>`);
    for (const p of probs)
      h.push(`<div class="zx-row ${p.level >= 3 ? "" : "low"}">${SIGN}<div><b dir="auto">${esc(p.name)}</b><span>${esc(word(p))}, since ${esc(clock(p.since))}, ${esc(ago(p.since))}${p.opdata ? ". " + esc(p.opdata) : ""}</span>
        <div class="zx-a">${p.acked ? '<span class="zx-dim">Acknowledged</span>' : admin && p.level >= 3 ? `<button type="button" data-zx-ack="${esc(p.id)}">Acknowledge</button>` : ""}${p.url ? `<a href="${esc(p.url)}" target="_blank" rel="noopener">Open in Zabbix</a>` : ""}</div></div></div>`);
    if (!probs.length && !d.error) h.push(`<p class="zx-dim">${d.maintenance ? "In maintenance. " : ""}No open problem.</p>`);
    if ((d.items || []).length)
      h.push(`<dl class="kv">${d.items.map((i) => `<dt title="${esc(i.key)}">${esc(i.name)}</dt><dd>${esc(value(i))}</dd>`).join("")}</dl>`);
    const past = (d.events || []).filter((e) => e.over);
    if (past.length)
      h.push(`<details><summary>Last 7 days (${past.length}${past.length === 12 ? "+" : ""})</summary><ul>${past.map((e) => `<li><time>${esc(new Date(e.at).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }))}</time> ${esc(e.name)}</li>`).join("")}</ul></details>`);
    if (d.url) h.push(`<p><a href="${esc(d.url)}" target="_blank" rel="noopener">Latest data in Zabbix</a></p>`);
    const wasOpen = !!el.querySelector("details[open]");
    const next = `<h4>Zabbix${d.host && !d.host.startsWith(key.split("|")[0]) ? ` <small>${esc(d.host)}</small>` : ""}</h4>${h.join("")}`;
    if (el._h === next && el.innerHTML) return;
    el._h = next;
    el.innerHTML = next;
    if (wasOpen && el.querySelector("details")) el.querySelector("details").open = true;
    el.classList.toggle("risk", probs.some((p) => p.level >= 3));
  }
  document.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-zx-ack]");
    if (b) ack(b.dataset.zxAck, b);
  });
  /* put the part into a sheet: on top when something is wrong there, else after `el` */
  function sheet(key, body, after) {
    const o = Z.on && Z.objects[key];
    if (!o) return;
    const el = document.createElement("div");
    el.className = "sec zx-sheet";
    el.dataset.zxSheet = key;
    if (o.level || !after) body.prepend(el);
    else after.after(el);
    fill(el, key);
  }

  // the pages feed the shell; the popups listen there, so they need nothing more from a page
  const _state = SHELL.state,
    _user = SHELL.user;
  SHELL.state = (s) => (_state(s), state(s));
  SHELL.user = (me) => (_user(me), (admin = me.role === "admin"));

  return {
    SIGN, esc, ago, clock, word, where, link, go, ack, call, sheet,
    get now() { return Z; },
    names: (m) => (sites = m),
    level: (key) => (Z.on && Z.objects[key] && Z.objects[key].level) || 0,
    // the open risks of a site; hosts that match nothing belong to none
    of: (site) => (Z.on ? Z.problems.filter((p) => p.site === site) : []),
    on: (key) => (Z.on ? Z.problems.filter((p) => p.objs.some((o) => o.key === key)).sort((a, b) => b.level - a.level) : []),
    onShow: (f) => (hook = f),
    quiet: (on) => quiet !== on && ((quiet = on), draw()),
  };
})();
