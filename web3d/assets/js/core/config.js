/* Shared helpers, colours and flags */
"use strict";

const DATA = window.VTS_DATA;
const $ = (s) => document.querySelector(s);
const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]
  );
const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;
const IP_RE = /(?:\d{1,3}\.){3}\d{1,3}/;
// PLAIN = light colours, CALM = no ambient motion
const PLAIN = true,
  CALM = false;
const C = PLAIN
  ? {
      canal: 0x0f7c8a,
      mpls: 0xd98200,
      p1: 0x7a4fc0,
      mgmt: 0x1c8fb8,
      fw: 0xc0392b,
      lan: 0x6b7c8f,
      ok: 0x1e9e57,
      bk: 0xc98a00,
    }
  : {
      canal: 0x2fe0d0,
      mpls: 0xffb347,
      p1: 0xc08bff,
      mgmt: 0x4fd8ff,
      fw: 0xff6b5e,
      lan: 0x8fb4e8,
      ok: 0x3ee58f,
      bk: 0xffc857,
    };
const WHITE = PLAIN ? 0x1b2733 : 0xffffff,
  GOLD = PLAIN ? 0xe08a00 : 0xfff2b0;
const css = (n) => "#" + n.toString(16).padStart(6, "0");
