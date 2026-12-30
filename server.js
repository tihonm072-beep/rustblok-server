"use strict";
// RustBlok PvP server: keeps who is in the arena, their health and score, and passes movement and shots between players.
const http = require("http");
const { WebSocketServer } = require("ws");

const MAX_PLAYERS = 8, MAX_HP = 100, RESPAWN_MS = 3000, PROTECT_MS = 3000;
const players = new Map(); // socket -> player
let nextId = 1;

const web = http.createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
  res.end(`RustBlok server: ${players.size}/${MAX_PLAYERS}`);
});
const wss = new WebSocketServer({ server: web, maxPayload: 2048 });

const num = (v, limit = 100000) => Number.isFinite(v) && Math.abs(v) <= limit ? v : 0;
const point = a => Array.isArray(a) ? [num(a[0]), num(a[1]), num(a[2])] : [0, 0, 0];
const send = (ws, msg) => { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); };
const all = (msg, except) => { for (const ws of players.keys()) if (ws !== except) send(ws, msg); };
const find = id => [...players].find(([, p]) => p.id === id);

wss.on("connection", ws => {
  ws.alive = true;
  ws.on("pong", () => ws.alive = true);
  ws.on("error", () => {});
  ws.on("message", data => {
    let m;
    try { m = JSON.parse(data); } catch { return; }
    if (!m || typeof m !== "object") return;
    const me = players.get(ws);

    if (m.t === "join" && !me) {
      if (players.size >= MAX_PLAYERS) { send(ws, { t: "full" }); ws.close(); return; }
      const id = nextId++;
      const name = String(m.name || "").replace(/[<>]/g, "").trim().slice(0, 16) || "Игрок " + id;
      players.set(ws, { id, name, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, c: 0, w: "", hp: MAX_HP, k: 0, d: 0, safe: Date.now() + PROTECT_MS });
      send(ws, { t: "welcome", id });
      return;
    }
    if (!me) return;

    if (m.t === "s") { // own position, several times a second
      me.x = num(m.x); me.y = num(m.y); me.z = num(m.z);
      me.yaw = num(m.yaw); me.pitch = num(m.pitch);
      me.c = m.c ? 1 : 0; me.w = String(m.w || "").slice(0, 24);
    } else if (m.t === "shot" && me.hp > 0) {
      all({ t: "shot", id: me.id, a: point(m.a), b: point(m.b) }, ws);
    } else if (m.t === "hit" && me.hp > 0) {
      const found = find(m.id);
      if (!found) return;
      const [other, target] = found;
      if (target === me || target.hp <= 0 || Date.now() < target.safe) return;
      const dmg = Math.max(0, Math.min(MAX_HP, num(m.dmg)));
      target.hp = Math.max(0, target.hp - dmg);
      send(other, { t: "hurt", by: me.id, dmg, hp: target.hp });
      send(ws, { t: "hitok", id: target.id, head: !!m.head, kill: target.hp === 0 });
      if (target.hp === 0) {
        me.k++; target.d++;
        all({ t: "kill", by: me.id, id: target.id });
        setTimeout(() => {
          if (!players.has(other)) return;
          target.hp = MAX_HP; target.safe = Date.now() + PROTECT_MS;
          send(other, { t: "spawn" });
        }, RESPAWN_MS);
      }
    } else if (m.t === "heal" && me.hp > 0) {
      me.hp = Math.min(MAX_HP, me.hp + Math.max(0, Math.min(40, num(m.hp))));
    }
  });
  ws.on("close", () => {
    const p = players.get(ws);
    players.delete(ws);
    if (p) all({ t: "left", id: p.id });
  });
});

// everyone's state, 15 times a second
setInterval(() => {
  if (!players.size) return;
  const p = [...players.values()].map(({ safe, ...rest }) => rest);
  all({ t: "snap", p });
}, 66);

// drop connections that stopped answering
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false;
    ws.ping();
  }
}, 30000);

const PORT = process.env.PORT || 10000;
web.listen(PORT, "0.0.0.0", () => console.log("RustBlok server on port " + PORT));
