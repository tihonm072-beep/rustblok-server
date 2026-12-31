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
let dirty = false, gen = 0, bans = []; // gen grows on a full wipe: older characters are no longer read
const PAGE = `<meta charset=utf-8><meta name=viewport content="width=device-width"><title>RustBlok admin</title>
<style>body{font:16px sans-serif;background:#15181a;color:#eee;padding:12px}input,button{font:inherit;padding:9px;margin:3px}button{cursor:pointer}</style>
<h3>RustBlok: управление</h3><input id=k type=password placeholder="Пароль админа"><button onclick="go('info')">Обновить</button><pre id=o></pre><div id=l></div>
<input id=a placeholder="Логин или сообщение"><br><button onclick="go('say')">Сообщение всем</button><button onclick="go('ban')">Бан</button><button onclick="go('unban')">Разбан</button><button onclick="go('reset')">Вайп игрока</button><br>
<button onclick="ask('wipeworld')">Вайп мира</button><button onclick="ask('wipeall')">Полный вайп</button>
<script>async function go(cmd,arg){const r=await(await fetch('/admin',{method:'POST',body:JSON.stringify({key:k.value,cmd,arg:arg??a.value})})).json();o.textContent=r.text;l.innerHTML='';for(const n of r.players||[]){const b=document.createElement('button');b.textContent='Кик '+n;b.onclick=()=>go('kick',n);l.append(b)}}
function ask(c){if(confirm('Точно стереть?'))go(c)}</script>`;
async function admin({ key, cmd, arg }) {
  const secret = process.env.ADMIN_KEY || "";
  if (secret.length < 8 || key !== secret) { await new Promise(r => setTimeout(r, 1500)); return { text: "Неверный пароль (ADMIN_KEY, от 8 символов)" }; }
  const name = String(arg || "").trim().toLowerCase(), drop = test => { for (const c of wss.clients) if (test(c)) c.close(4001); };
  if (cmd === "say") all({ t: "say", text: String(arg).slice(0, 120) });
  if (cmd === "kick") drop(c => c.account === name);
  if ((cmd === "ban" || cmd === "unban") && name) {
    bans = bans.filter(n => n !== name); if (cmd === "ban") bans.push(name);
    await db(["SET", "bans", JSON.stringify(bans)]); drop(c => bans.includes(c.account));
  }
  if (cmd === "reset" && name) { drop(c => c.account === name); unsaved.delete(name); await db(["SET", "p" + gen + ":" + name, ""]); }
  if (cmd === "wipeworld" || cmd === "wipeall") {
    if (cmd === "wipeall") { gen++; await db(["SET", "gen", String(gen)]); }
    drop(() => true); world.clear(); unsaved.clear(); await db(["SET", "world", "[]"]); dirty = false;
  }
  const names = [...wss.clients].filter(c => c.account && c.readyState === 1).map(c => c.account);
  return { players: names, text: `Готово. Онлайн: ${names.length}, объектов в мире: ${world.size}, база: ${DB_URL ? "есть" : "нет"}, баны: ${bans.join(", ") || "нет"}\nПодозрительные: ${Object.entries(flags).map(([n, c]) => n + " (" + c + ")").join(", ") || "нет"}` };
}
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
  if (bans.includes(name)) return fail("Этот аккаунт забанен");
  for (const other of wss.clients) if (other !== ws && other.account === name) other.close(4000);
  ws.account = name;
  const data = unsaved.get(name) || await db(["GET", "p" + gen + ":" + name]);
  send(ws, { t: "auth", name, token: sessionOf(user), data: data ? JSON.parse(data) : null });
}
async function flush() {
  for (const [name, data] of unsaved) { await db(["SET", "p" + gen + ":" + name, data]); if (unsaved.get(name) === data) unsaved.delete(name); }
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

/* ---------- anti-cheat: the client can be modified, so the server checks what it sends ---------- */
const flags = {}; // name -> how many times something impossible arrived
const flag = (me, why) => { const n = me.name.replace("S~", ""); flags[n] = (flags[n] || 0) + 1; console.warn("cheat?", n, why); };
// a bucket that refills: `rate` a second, `max` at once
function spend(me, key, cost, rate, max) {
  const now = Date.now(), b = me[key] || (me[key] = { left: max, at: now });
  b.left = Math.min(max, b.left + (now - b.at) / 1000 * rate); b.at = now;
  if (b.left < cost) return false;
  b.left -= cost; return true;
}
function moved(me, x, y, z) {
  const now = Date.now(), dt = (now - (me.at || now)) / 1000, far = Math.hypot(x - me.x, z - me.z);
  // free jumps: just joined (the saved place is loaded), dead or just respawned (far below the floor)
  if (now - me.joined > 15000 && y > -500 && me.y > -500 && far > 6 + 14 * dt) { me.doubt = now + 5000; flag(me, "speed " + far.toFixed(0) + " m"); }
  me.at = now;
}
const place = v => { try { const o = typeof v === "string" ? JSON.parse(v) : v; return Number.isFinite(o.x) && Number.isFinite(o.z) ? o : null; } catch { return null; } };
// may this player make or remove this thing? builds and boxes only nearby, and not hundreds at once
function allowed(me, k, v) {
  if (v !== null && String(JSON.stringify(v)).length > 6000) return false;
  if (!/^[pc]:/.test(k) || k === "c:fixed") return true;
  const old = world.get(k);
  if (v !== null && old !== undefined) return true; // changes of existing things (furnaces run from anywhere)
  if (v === null && !spend(me, "removals", 1, 4, 80)) return false;
  const o = place(v === null ? old : v);
  return !o || Math.hypot(o.x - me.x, o.z - me.z) < 80;
}

const web = http.createServer((req, res) => {
  if (SURVIVAL && req.url === "/admin") {
    if (req.method !== "POST") { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); return res.end(PAGE); }
    let body = ""; req.on("data", d => { body += d; if (body.length > 2000) req.destroy(); });
    req.on("end", () => Promise.resolve().then(() => admin(JSON.parse(body))).catch(e => ({ text: "Ошибка: " + e.message })).then(r => res.end(JSON.stringify(r))));
    return;
  }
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
      players.set(ws, { id, joined: Date.now(), name, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, c: 0, w: "", hp: MAX_HP, k: 0, d: 0, safe: Date.now() + PROTECT_MS });
      send(ws, { t: "welcome", id });
      if (SURVIVAL) send(ws, { t: "world", w: Object.fromEntries(world) });
      return;
    }
    if (!me) return;

    if (m.t === "w" && SURVIVAL && m.set && typeof m.set === "object") {
      for (const [k, v] of Object.entries(m.set)) {
        if (!allowed(me, k, v)) { // refused: give the sender the true state back
          flag(me, "world " + k); delete m.set[k];
          send(ws, { t: "w", set: { [k]: world.has(k) ? world.get(k) : null } });
          continue;
        }
        if (v === null && /^[pcd]:/.test(k)) world.delete(k);
        else if (world.size < 20000 || world.has(k)) world.set(k, v);
      }
      dirty = true;
      all({ t: "w", set: m.set }, ws);
      return;
    }

    if (m.t === "chat") { // one message a second
      const text = String(m.text || "").replace(/[<>\u0000-\u001f]/g, "").trim().slice(0, 120);
      if (!text || Date.now() - (me.said || 0) < 1000) return;
      me.said = Date.now();
      all({ t: "chat", name: ws.account || "Игрок " + me.id, text });
      return;
    }
    // small effects passed on as they are, so that new ones need no server change
    if (m.t === "x" && data.length < 1000) { all({ t: "x", id: me.id, d: m.d }, ws); return; }

    if (m.t === "s") { // own position, several times a second
      moved(me, num(m.x), num(m.y), num(m.z));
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
      if (Date.now() < (me.doubt || 0)) return;
      if (Math.hypot(me.x - target.x, me.z - target.z) > 110) return flag(me, "hit from too far");
      // at most 16 hits and about 220 damage a second
      if (!spend(me, "hits", 1, 16, 20) || !spend(me, "harm", dmg, 220, 300)) return flag(me, "hits too fast");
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
      const up = Math.max(0, Math.min(40, num(m.hp)));
      if (spend(me, "healing", up, 25, 160)) me.hp = Math.min(MAX_HP, me.hp + up);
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
  const p = [...players.values()].map(({ safe, said, at, joined, doubt, removals, hits, harm, healing, ...rest }) => rest);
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
(SURVIVAL ? Promise.all([db(["GET", "world"]), db(["GET", "gen"]), db(["GET", "bans"])]) : Promise.resolve([]))
  .then(([w, g, b]) => { gen = +g || 0; bans = JSON.parse(b || "[]"); for (const [k, v] of JSON.parse(w || "[]")) world.set(k, v); })
  .catch(e => { console.error("world not loaded:", e.message); process.exit(1); })
  .then(() => web.listen(PORT, "0.0.0.0", () => console.log("RustBlok server on port " + PORT)));
