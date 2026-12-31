"use strict";
// RustBlok PvP server: keeps who is in the arena, their health and score, and passes movement and shots between players.
const http = require("http");
const crypto = require("crypto");
// storage: Upstash Redis (free). Without its two variables everything lives in memory and is lost on sleep.
const DB_URL = process.env.UPSTASH_REDIS_REST_URL, DB_KEY = process.env.UPSTASH_REDIS_REST_TOKEN, ram = new Map();
async function db(cmd) {
  if (!DB_URL) { if (cmd[0] === "SET") ram.set(cmd[1], cmd[2]); return ram.get(cmd[1]) ?? null; }
  const r = await (await fetch(DB_URL, { method: "POST", headers: { authorization: "Bearer " + DB_KEY }, body: JSON.stringify(cmd) })).json();
  if (r.error) throw new Error(r.error);
  return r.result;
}
let dirty = false;
const unsaved = new Map(); // name -> player data waiting to be written
const sessionOf = u => crypto.createHash("sha256").update(u.hash + "session").digest("hex");
async function login(ws, m) {
  const name = String(m.name || "").trim().toLowerCase(), pass = String(m.pass || "");
  const fail = err => send(ws, { t: "auth", err });
  if (!/^[a-zа-яё0-9_]{3,14}$/.test(name)) return fail("Логин: 3–14 букв или цифр");
  let user = JSON.parse(await db(["GET", "u:" + name]) || "null");
  if (m.token) { if (!user || m.token !== sessionOf(user)) return fail("Войди заново"); }
  else {
    if (pass.length < 6) return fail("Пароль: от 6 символов");
    const hashOf = salt => crypto.scryptSync(pass, salt, 32).toString("hex");
    if (m.reg) {
      const salt = crypto.randomBytes(16).toString("hex");
      const made = { salt, hash: hashOf(salt) };
      if (user) return fail("Такой логин уже занят");
      await db(["SET", "u:" + name, JSON.stringify(made)]); user = made;
    } else if (!user || hashOf(user.salt) !== user.hash) return fail("Неверный логин или пароль");
  }
  for (const other of wss.clients) if (other !== ws && other.account === name) other.close(4000);
  ws.account = name;
  const data = unsaved.get(name) || await db(["GET", "p:" + name]);
  send(ws, { t: "auth", name, token: sessionOf(user), data: data ? JSON.parse(data) : null });
}
async function flush() {
  for (const [name, data] of unsaved) { await db(["SET", "p:" + name, data]); if (unsaved.get(name) === data) unsaved.delete(name); }
  if (dirty) { dirty = false; await db(["SET", "world", JSON.stringify([...world])]).catch(e => { dirty = true; throw e; }); }
}
const safeFlush = () => flush().catch(e => console.error("save failed:", e.message));
const { WebSocketServer } = require("ws");

// one file for both services: the survival one (…-1) takes 20 and keeps the world
const SURVIVAL = /-1\./.test(process.env.RENDER_EXTERNAL_HOSTNAME || "") || !!process.env.SURVIVAL;
const world = new Map();
const MAX_PLAYERS = SURVIVAL ? 20 : 8, MAX_HP = 100, RESPAWN_MS = 3000, PROTECT_MS = 3000;
const players = new Map(); // socket -> player
let nextId = 1;

const web = http.createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "access-control-allow-origin": "*" });
  if (req.url === "/status") return res.end(JSON.stringify({ n: players.size, max: MAX_PLAYERS, db: !!DB_URL }));
  res.end(`RustBlok server: ${players.size}/${MAX_PLAYERS}`);
});
const wss = new WebSocketServer({ server: web, maxPayload: 1 << 20 });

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
    if (SURVIVAL && m.t === "login") {
      if ((ws.tries = (ws.tries || 0) + 1) > 6) return ws.close();
      login(ws, m).catch(e => { console.error(e.message); send(ws, { t: "auth", err: "База данных недоступна" }); });
      return;
    }
    if (SURVIVAL && !ws.account) return;
    if (m.t === "save" && SURVIVAL && m.data) { unsaved.set(ws.account, JSON.stringify(m.data)); return; }

    if (m.t === "join" && !me) {
      if (players.size >= MAX_PLAYERS) { send(ws, { t: "full" }); ws.close(); return; }
      const id = nextId++;
      const name = String(m.name || "").replace(/[<>]/g, "").trim().slice(0, 16) || "Игрок " + id;
      players.set(ws, { id, name, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, c: 0, w: "", hp: MAX_HP, k: 0, d: 0, safe: Date.now() + PROTECT_MS });
      send(ws, { t: "welcome", id });
      if (SURVIVAL) send(ws, { t: "world", w: Object.fromEntries(world) });
      return;
    }
    if (!me) return;

    if (m.t === "w" && SURVIVAL && m.set && typeof m.set === "object") {
      for (const [k, v] of Object.entries(m.set)) {
        if (v === null && /^[pcd]:/.test(k)) world.delete(k);
        else if (world.size < 20000 || world.has(k)) world.set(k, v);
      }
      dirty = true;
      all({ t: "w", set: m.set }, ws);
      return;
    }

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
    safeFlush();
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

setInterval(safeFlush, 30000);
process.on("SIGTERM", () => safeFlush().finally(() => process.exit(0)));

const PORT = process.env.PORT || 10000;
// the saved world is read before anyone is let in
(SURVIVAL ? db(["GET", "world"]) : Promise.resolve(null))
  .then(w => { for (const [k, v] of JSON.parse(w || "[]")) world.set(k, v); })
  .catch(e => { console.error("world not loaded:", e.message); process.exit(1); })
  .then(() => web.listen(PORT, "0.0.0.0", () => console.log("RustBlok server on port " + PORT)));
