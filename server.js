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
const PAGE = `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>RustBlok — админ</title>
<style>
:root{--bg:#14130f;--card:#1f1d18;--line:#37342c;--text:#ece5d8;--dim:#958e80;--rust:#d0432b;--ok:#8fbf4f;--warn:#e0a83a}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.45 system-ui,sans-serif}
main{max-width:980px;margin:0 auto;padding:16px}h1{margin:0;font-size:22px}h1 b{color:var(--rust)}h2{margin:0 0 8px;font-size:12px;text-transform:uppercase;letter-spacing:.08em;color:var(--dim)}
input,button{font:inherit;color:inherit;border-radius:6px;border:1px solid var(--line);background:#2a2721;padding:8px 12px;min-width:0}button{cursor:pointer}button:hover{border-color:var(--dim)}
.red{background:#4a2019;border-color:#7c3224}header,.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}header{justify-content:space-between;margin-bottom:14px}
#tabs{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:12px}#tabs button{text-align:left;padding:10px 14px}#tabs button.on{border-color:var(--rust);background:#33201a}#tabs small{display:block;color:var(--dim)}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--dim);margin-right:6px}.dot.up{background:var(--ok)}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px;margin-bottom:12px;min-width:0}
#stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;margin-bottom:12px}#stats div{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:10px 12px}#stats b{display:block;font-size:21px}#stats span{color:var(--dim);font-size:12px}
.scroll{overflow-x:auto}table{width:100%;border-collapse:collapse;white-space:nowrap}th{color:var(--dim);font-weight:400;font-size:12px}th,td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line)}td button{padding:3px 9px;margin-right:4px;font-size:12px}
.cols{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.4fr);gap:12px}@media(max-width:700px){.cols{grid-template-columns:minmax(0,1fr)}}
canvas{width:100%;aspect-ratio:1;background:#232019;border-radius:8px;display:block}
#log{height:300px;overflow-y:auto;overflow-wrap:anywhere}#log div{padding:2px 0;border-bottom:1px solid #2a2721}#log i{color:var(--dim);font-style:normal;margin-right:8px;font-size:12px}
.chat{color:#bfe08f}.cheat{color:var(--warn)}.admin{color:#ff9a85}.dim{color:var(--dim)}[hidden]{display:none!important}
</style>
<main>
<header><h1><b>RUSTBLOK</b> управление</h1><form class=row id=auth><input id=key type=password placeholder="Пароль админа" autocomplete=current-password><button>Войти</button></form></header>
<div id=tabs></div>
<div class=card id=msg>Введи пароль админа (переменная ADMIN_KEY на Render).</div>
<div id=panel hidden>
  <div id=stats></div>
  <div class=card><h2>Игроки на сервере</h2><div class=scroll><table><thead><tr><th>Имя<th>Пинг<th>HP<th>Убил / умер<th>Место<th>В игре<th></tr></thead><tbody id=players></tbody></table></div></div>
  <div class=cols>
    <div class=card><h2>Карта острова</h2><canvas id=map width=480 height=480></canvas></div>
    <div class=card><h2>Чат и события</h2><div id=log></div><form class=row id=sayform style="margin-top:8px"><input id=say maxlength=120 placeholder="Сообщение всем игрокам" style="flex:1"><button>Отправить</button></form></div>
  </div>
  <div class=card id=survival><h2>Баны и вайпы</h2>
    <form class=row id=banform><input id=login maxlength=14 placeholder="Логин игрока"><button class=red>Бан</button><button type=button id=reset>Вайп игрока</button></form>
    <div class=row id=bans style="margin:10px 0"></div>
    <div class=row><button class=red id=wipeworld>Вайп мира</button><button class=red id=wipeall>Полный вайп</button></div>
  </div>
</div>
</main>
<script>
const $=id=>document.getElementById(id);
const SERVERS=[["Выживание","https://rustblok-server-1.onrender.com"],["PvP арена","https://rustblok-server.onrender.com"]];
if(!location.hostname.endsWith("onrender.com"))SERVERS[0][1]=SERVERS[1][1]=location.origin; // run on a computer for a test
const store=(k,v)=>{try{if(v===undefined)return sessionStorage.getItem(k);sessionStorage.setItem(k,v)}catch(e){return null}};
let cur=+store("rb_srv")||0,key=store("rb_key")||"",turn=0,busy=false;
const el=(tag,text,cls)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e};
const button=(text,fn,cls)=>{const b=el("button",text,cls);b.type="button";b.onclick=fn;return b};
const span=s=>s<60?s+" с":s<3600?Math.floor(s/60)+" мин":Math.floor(s/3600)+" ч "+Math.floor(s%3600/60)+" мин";
const tabs=SERVERS.map(([name],i)=>{
  const b=button("",()=>{cur=i;store("rb_srv",i);turn++;busy=false;$("panel").hidden=true;message("Подключаюсь… спящий бесплатный сервер просыпается до минуты.");mark();refresh()});
  b.innerHTML="<span class=dot></span><strong></strong><small>…</small>";b.querySelector("strong").textContent=name;$("tabs").append(b);return b});
const mark=()=>tabs.forEach((b,i)=>b.classList.toggle("on",i===cur));
const message=text=>{$("msg").textContent=text;$("msg").hidden=!text};
async function statuses(){
  SERVERS.forEach(async([,url],i)=>{
    const from=performance.now(),dot=tabs[i].querySelector(".dot"),small=tabs[i].querySelector("small");
    try{const r=await(await fetch(url+"/status",{cache:"no-store"})).json();dot.classList.add("up");small.textContent="Онлайн "+r.n+" из "+r.max+" · отклик "+Math.round(performance.now()-from)+" мс"}
    catch(e){dot.classList.remove("up");small.textContent="Не отвечает"}
  });
}
async function call(cmd,arg){
  const r=await fetch(SERVERS[cur][1]+"/admin",{method:"POST",body:JSON.stringify({key,cmd,arg})});
  return r.json();
}
async function refresh(cmd="info",arg){
  if(!key||(busy&&cmd==="info"))return;
  const mine=turn;busy=true;
  try{
    const r=await call(cmd,arg);
    if(mine!==turn)return;
    if(!r.ok){$("panel").hidden=true;message(r.text||"Ошибка");if(r.auth===false){key="";store("rb_key","")}return}
    message("");show(r);
  }catch(e){if(mine===turn){$("panel").hidden=true;message("Сервер не отвечает. Если на нём старый server.js, замени его на новый.")}}
  finally{if(mine===turn)busy=false}
}
function show(r){
  $("panel").hidden=false;$("survival").hidden=!r.survival;
  const pings=r.players.map(p=>p.ping).filter(p=>p!==null);
  $("stats").replaceChildren(...[[r.players.length+" / "+r.max,"игроков"],[pings.length?Math.round(pings.reduce((a,b)=>a+b)/pings.length)+" мс":"—","средний пинг"],
    [span(r.uptime),"работает без перезапуска"],[r.memory+" МБ","памяти занято"],...(r.survival?[[r.objects,"объектов в мире"],[r.db?"есть":"нет","база данных"]]:[])]
    .map(([v,t])=>{const d=el("div");d.append(el("b",v),el("span",t));return d}));
  $("players").replaceChildren(...r.players.map(p=>{
    const tr=el("tr"),name=el("td",p.name);
    if(p.flags)name.append(el("span","  ⚠ "+p.flags,"cheat"));
    const ping=el("td",p.ping===null?"—":p.ping+" мс");ping.style.color=p.ping===null?"":p.ping<120?"var(--ok)":p.ping<250?"var(--warn)":"var(--rust)";
    const acts=el("td");acts.append(button("Кик",()=>refresh("kick",p.id)));
    if(r.survival&&p.account)acts.append(button("Бан",()=>confirm("Забанить "+p.account+"?")&&refresh("ban",p.account),"red"));
    tr.append(name,ping,el("td",p.hp),el("td",p.k+" / "+p.d),el("td",p.y<-500?"мёртв":p.x+", "+p.z),el("td",span(p.sec)),acts);
    return tr}));
  if(!r.players.length){const td=el("td","Сейчас никого нет","dim");td.colSpan=7;const tr=el("tr");tr.append(td);$("players").append(tr)}
  drawMap(r);
  const log=$("log"),bottom=log.scrollTop+log.clientHeight>=log.scrollHeight-30;
  log.replaceChildren(...r.events.map(([t,kind,text])=>{const d=el("div",undefined,kind);d.append(el("i",new Date(t).toLocaleTimeString("ru")),text);return d}));
  if(bottom)log.scrollTop=log.scrollHeight;
  $("bans").replaceChildren(el("span",r.bans.length?"Забанены:":"Забаненных нет","dim"),...r.bans.map(n=>button(n+" ✕",()=>confirm("Разбанить "+n+"?")&&refresh("unban",n))));
}
function drawMap(r){
  const c=$("map"),g=c.getContext("2d"),live=r.players.filter(p=>p.y>-500);
  // survival: the whole island, 960 blocks; the arena: around its players
  let x0=0,z0=0,size=960;
  if(!r.survival&&live.length){const xs=live.map(p=>p.x),zs=live.map(p=>p.z);size=Math.max(80,Math.max(...xs)-Math.min(...xs)+30,Math.max(...zs)-Math.min(...zs)+30);x0=(Math.max(...xs)+Math.min(...xs)-size)/2;z0=(Math.max(...zs)+Math.min(...zs)-size)/2}
  g.clearRect(0,0,480,480);g.strokeStyle="#37342c";g.beginPath();for(let i=1;i<8;i++){g.moveTo(i*60,0);g.lineTo(i*60,480);g.moveTo(0,i*60);g.lineTo(480,i*60)}g.stroke();
  g.font="14px system-ui";
  for(const p of live){const x=(p.x-x0)/size*480,y=(p.z-z0)/size*480;g.fillStyle="#d0432b";g.beginPath();g.arc(x,y,6,0,7);g.fill();g.fillStyle="#ece5d8";g.textAlign=x>380?"right":"left";g.fillText(p.name,x+(x>380?-10:10),y+5)}
}
$("auth").onsubmit=e=>{e.preventDefault();key=$("key").value;store("rb_key",key);$("key").value="";turn++;busy=false;message("Проверяю пароль…");refresh()};
$("sayform").onsubmit=e=>{e.preventDefault();if($("say").value.trim())refresh("say",$("say").value);$("say").value=""};
$("banform").onsubmit=e=>{e.preventDefault();const n=$("login").value.trim();if(n&&confirm("Забанить "+n+"?")){refresh("ban",n);$("login").value=""}};
$("reset").onclick=()=>{const n=$("login").value.trim();if(n&&confirm("Стереть персонажа "+n+"?"))refresh("reset",n)};
$("wipeworld").onclick=()=>confirm("Стереть постройки и мир? Персонажи останутся.")&&refresh("wipeworld");
$("wipeall").onclick=()=>confirm("Стереть ВСЁ: мир и всех персонажей?")&&refresh("wipeall");
mark();statuses();setInterval(statuses,5000);
setInterval(()=>{if(!document.hidden)refresh()},3000);
if(key){message("Подключаюсь…");refresh()}
</script>
`;
// the last things that happened, shown in the admin panel: [time, kind, text]
const events = [], started = Date.now();
const note = (kind, text) => { events.push([Date.now(), kind, text]); if (events.length > 100) events.shift(); };
const plainName = name => String(name).replace(/^S~/, "");
// chat lives six minutes, here and in the game; whoever comes in is given what is still alive
const CHAT_MS = 6 * 60 * 1000;
let chat = [];
const forget = () => {
  const old = Date.now() - CHAT_MS;
  chat = chat.filter(c => c.at > old);
  for (let i = events.length - 1; i >= 0; i--) if (events[i][0] <= old && (events[i][1] === "chat" || events[i][2].startsWith("Админ: "))) events.splice(i, 1);
};
const remember = (name, text) => { chat.push({ name, text, at: Date.now() }); if (chat.length > 100) chat.shift(); };
const history = () => { forget(); return { t: "history", list: chat.map(c => ({ name: c.name, text: c.text, age: Date.now() - c.at })) }; };
setInterval(forget, 5000);
const wrong = new Map(); // address -> failed passwords in the last 10 minutes
function info() {
  const players_ = [...players].map(([ws, p]) => ({ id: p.id, name: plainName(p.name), account: ws.account || null, ping: p.ping ?? null, hp: Math.round(p.hp),
    k: p.k, d: p.d, x: Math.round(p.x), y: Math.round(p.y), z: Math.round(p.z), sec: Math.round((Date.now() - p.joined) / 1000), flags: flags[plainName(p.name)] || 0 }));
  return { ok: true, survival: SURVIVAL, players: players_, max: MAX_PLAYERS, uptime: Math.round((Date.now() - started) / 1000),
    memory: Math.round(process.memoryUsage().rss / 1048576), objects: world.size, db: !!DB_URL, bans, events };
}
/* ---------- sleepers and bodies (survival) ----------
   Who leaves stays lying where he was, asleep: others may search him or kill him. The dead leave a body
   with their things. Someone killed in his sleep comes back to life only when he himself returns. */
const bodies = new Map(); // id (negative) -> body
let nextBody = -1, bodiesDirty = false;
const CORPSE_MS = +process.env.CORPSE_MS || 10 * 60 * 1000, PARTS = ["belt", "main", "wear"];
const things = list => list.map(it => it && typeof it === "object" && typeof it.id === "string" ? it : null);
const guardOf = g => Number.isFinite(g) ? Math.max(.1, Math.min(1, g)) : 1;
const shown = ({ until, guard, owner, ...b }) => b;
const bodyChanged = b => { bodiesDirty = true; all({ t: "body", b: shown(b) }); };
const bodyGone = b => { bodies.delete(b.id); bodiesDirty = true; all({ t: "nobody", id: b.id }); };
const addBody = b => { b.id = nextBody--; bodies.set(b.id, b); bodyChanged(b); };
const readPlayer = async name => unsaved.get(name) || await db(["GET", "p" + gen + ":" + name]);
// one thing at a time for each account: falling asleep, being killed and waking up must not overlap
const chains = new Map();
const serial = (name, job) => { const p = (chains.get(name) || Promise.resolve()).then(job).catch(e => console.error(name, e.message)); chains.set(name, p); return p; };
const sleepingOf = name => [...bodies.values()].find(b => b.owner === name && !b.dead);
async function fallAsleep(name, p) {
  const raw = await readPlayer(name); if (!raw) return;
  const data = JSON.parse(raw);
  if (!data.inv || !data.player || data.player.dead || p.y < -500) return;
  const at = p.x || p.z ? p : data.player, old = sleepingOf(name);
  if (old) bodyGone(old);
  const sizes = PARTS.map(k => (data.inv[k] || []).length);
  addBody({ owner: name, name, x: num(at.x), y: num(at.y), z: num(at.z), a: num(at.yaw), dead: false,
    hp: Math.max(1, Math.min(100, num(data.vitals && data.vitals.health) || 100)), guard: guardOf(data.guard), sizes,
    slots: things(PARTS.flatMap(k => data.inv[k] || [])) });
}
// what is left on the body becomes his inventory again
function giveBack(data, b) {
  let from = 0;
  PARTS.forEach((k, i) => { data.inv[k] = b.slots.slice(from, from += b.sizes[i]); });
}
async function wake(name) {
  const b = sleepingOf(name); if (!b) return;
  const raw = await readPlayer(name);
  if (raw) {
    const data = JSON.parse(raw);
    giveBack(data, b);
    Object.assign(data.player, { x: b.x, y: b.y, z: b.z, dead: false });
    data.vitals.health = b.hp;
    unsaved.set(name, JSON.stringify(data));
  }
  bodyGone(b);
}
function killSleeper(b) {
  b.dead = true; b.hp = 0; b.until = Date.now() + CORPSE_MS; bodyChanged(b);
  const name = b.owner;
  serial(name, async () => {
    const raw = await readPlayer(name); if (!raw) return;
    const data = JSON.parse(raw);
    for (const k of PARTS) data.inv[k] = (data.inv[k] || []).map(() => null);
    data.player.dead = true; data.killed = true;
    unsaved.set(name, JSON.stringify(data)); safeFlush();
  });
}
setInterval(() => { for (const b of bodies.values()) if (b.dead && b.until < Date.now()) bodyGone(b); }, 2000);

async function admin({ key, cmd, arg }, address) {
  const secret = process.env.ADMIN_KEY || "", now = Date.now();
  const tries = (wrong.get(address) || []).filter(t => now - t < 600000);
  if (tries.length >= 10) return { auth: false, text: "Слишком много неверных паролей, подожди 10 минут" };
  if (secret.length < 8 || key !== secret) {
    wrong.set(address, [...tries, now]); await new Promise(r => setTimeout(r, 1500));
    return { auth: false, text: secret.length < 8 ? "На этом сервере не задана переменная ADMIN_KEY (от 8 символов)" : "Неверный пароль" };
  }
  const name = String(arg || "").trim().toLowerCase(), drop = (test, forget) => { for (const c of wss.clients) if (test(c)) { if (forget) c.noSleep = true; c.close(4001); } };
  if (cmd === "say") { const text = String(arg || "").slice(0, 120); all({ t: "say", text }); remember("Админ", text); note("admin", "Админ: " + text); }
  if (cmd === "kick") { const found = find(+arg); if (found) { note("admin", "Кик: " + plainName(found[1].name)); found[0].close(4001); } }
  if (SURVIVAL && (cmd === "ban" || cmd === "unban") && name) {
    bans = bans.filter(n => n !== name); if (cmd === "ban") bans.push(name);
    note("admin", (cmd === "ban" ? "Бан: " : "Разбан: ") + name);
    await db(["SET", "bans", JSON.stringify(bans)]); drop(c => bans.includes(c.account));
  }
  if (SURVIVAL && cmd === "reset" && name) { note("admin", "Вайп игрока: " + name); drop(c => c.account === name, true); for (const b of bodies.values()) if (b.owner === name) bodyGone(b); unsaved.delete(name); await db(["SET", "p" + gen + ":" + name, ""]); }
  if (SURVIVAL && (cmd === "wipeworld" || cmd === "wipeall")) {
    note("admin", cmd === "wipeall" ? "Полный вайп" : "Вайп мира");
    if (cmd === "wipeall") { gen++; await db(["SET", "gen", String(gen)]); }
    drop(() => true, true);
    // a new world has no bodies: the sleepers keep what nobody has taken from them
    if (cmd === "wipeworld") for (const b of [...bodies.values()]) if (!b.dead) await serial(b.owner, () => wake(b.owner));
    await flush(); bodies.clear(); await db(["SET", "bodies", "[]"]); bodiesDirty = false;
    world.clear(); unsaved.clear(); await db(["SET", "world", "[]"]); dirty = false;
  }
  return info();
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
  for (const other of wss.clients) if (other !== ws && other.account === name) { other.noSleep = true; other.close(4000); }
  ws.account = name;
  await serial(name, () => wake(name)); // his sleeping body gets up
  const data = await readPlayer(name);
  send(ws, { t: "auth", name, token: sessionOf(user), data: data ? JSON.parse(data) : null });
}
async function flush() {
  for (const [name, data] of unsaved) { await db(["SET", "p" + gen + ":" + name, data]); if (unsaved.get(name) === data) unsaved.delete(name); }
  if (bodiesDirty) { bodiesDirty = false; await db(["SET", "bodies", JSON.stringify([...bodies.values()])]).catch(e => { bodiesDirty = true; throw e; }); }
  if (dirty) { dirty = false; await db(["SET", "world", JSON.stringify([...world])]).catch(e => { dirty = true; throw e; }); }
}
const safeFlush = () => flush().catch(e => console.error("save failed:", e.message));
const { WebSocketServer } = require("ws");

// one file for both services: the survival one (…-1) takes 20 and keeps the world
const SURVIVAL = /-1\./.test(process.env.RENDER_EXTERNAL_HOSTNAME || "") || !!process.env.SURVIVAL;
const world = new Map();
const MAX_PLAYERS = SURVIVAL ? 20 : 8, MAX_HP = 100, RESPAWN_MS = 3000, PROTECT_MS = 3000;
const players = new Map(); // socket -> player
// a box, cupboard or body is looked into by one player at a time, otherwise two could take the same thing
const holds = new Map(); // "c:uid" or "body:id" -> socket
function letGo(ws) {
  for (const [k, by] of holds) if (by === ws) { holds.delete(k); all({ t: "busy", k, on: false }, ws); }
}
let nextId = 1;

/* ---------- version gate: an old or modified game must not be able to join ----------
   index.html sets window.RUSTBLOK_SURVIVAL / window.RUSTBLOK_SERVER to ".../?v=VERSION".
   Bump VERSION here and in index.html together on every release - same value in both. */
const VERSION = process.env.GAME_VERSION || "1.0.3";
function clientVersion(req) {
  try { return new URL(req.url, "http://x").searchParams.get("v") || ""; } catch { return ""; }
}

/* ---------- anti-cheat: the client can be modified, so the server checks what it sends ---------- */
const flags = {}; // name -> how many times something impossible arrived
const flag = (me, why) => {
  const n = plainName(me.name); flags[n] = (flags[n] || 0) + 1; console.warn("cheat?", n, why);
  if (flags[n] % 20 === 1) note("cheat", "Подозрительно: " + n + " (" + why + ")");
};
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
  if (!/^[pc]:/.test(k) || k.startsWith("c:fixed")) return true; // the monuments' own recyclers
  const old = world.get(k);
  if (v !== null && old !== undefined) return true; // changes of existing things (furnaces run from anywhere)
  if (v === null && !spend(me, "removals", 1, 4, 80)) return false;
  const o = place(v === null ? old : v);
  return !o || Math.hypot(o.x - me.x, o.z - me.z) < 80;
}

const web = http.createServer((req, res) => {
  if (req.url === "/admin") {
    if (req.method !== "POST") { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); return res.end(PAGE); }
    // one panel watches both servers, so the answer may be read from the other one's page
    res.setHeader("access-control-allow-origin", "*"); res.setHeader("content-type", "application/json; charset=utf-8");
    const address = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress).split(",")[0].trim();
    let body = ""; req.on("data", d => { body += d; if (body.length > 2000) req.destroy(); });
    req.on("end", () => Promise.resolve().then(() => admin(JSON.parse(body), address)).catch(e => ({ text: "Ошибка: " + e.message })).then(r => res.end(JSON.stringify(r))));
    return;
  }
  res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "access-control-allow-origin": "*" });
  if (req.url === "/status") return res.end(JSON.stringify({ n: players.size, max: MAX_PLAYERS, db: !!DB_URL, v: VERSION }));
  res.end(`RustBlok server: ${players.size}/${MAX_PLAYERS}`);
});
const wss = new WebSocketServer({ server: web, maxPayload: 1 << 20 });

const num = (v, limit = 100000) => Number.isFinite(v) && Math.abs(v) <= limit ? v : 0;
const point = a => Array.isArray(a) ? [num(a[0]), num(a[1]), num(a[2])] : [0, 0, 0];
const send = (ws, msg) => { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); };
const all = (msg, except) => { for (const ws of players.keys()) if (ws !== except) send(ws, msg); };
const find = id => [...players].find(([, p]) => p.id === id);

wss.on("connection", (ws, req) => {
  // старая или подделанная игра не пустится дальше этой проверки
  const v = clientVersion(req);
  if (v !== VERSION) {
    send(ws, { t: "badversion", need: VERSION, got: v });
    ws.close(4003, "old version");
    return;
  }
  ws.alive = true;
  ws.on("pong", sent => {
    ws.alive = true;
    const me = players.get(ws), at = +String(sent);
    if (me && at) me.ping = Math.max(0, Math.min(9999, Date.now() - at));
  });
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
      send(ws, history());
      note("join", "Зашёл: " + plainName(name));
      ws.ping(String(Date.now()));
      if (SURVIVAL) for (const k of holds.keys()) send(ws, { t: "busy", k, on: true });
      if (SURVIVAL) send(ws, { t: "world", w: Object.fromEntries(world) });
      if (SURVIVAL) send(ws, { t: "bodies", list: [...bodies.values()].map(shown) });
      return;
    }
    if (!me) return;

    if (m.t === "hold" && SURVIVAL) {
      letGo(ws);
      const k = m.k;
      if (typeof k !== "string" || k.length > 60 || !/^(c|l|a|body):/.test(k)) return;
      if (players.has(holds.get(k))) return send(ws, { t: "held", k, ok: false });
      holds.set(k, ws);
      if (world.has(k)) send(ws, { t: "w", set: { [k]: world.get(k) } }); // the freshest contents first
      send(ws, { t: "held", k, ok: true });
      all({ t: "busy", k, on: true }, ws);
      return;
    }

    if (m.t === "w" && SURVIVAL && m.set && typeof m.set === "object") {
      if (m.save) unsaved.set(ws.account, JSON.stringify(m.save)); // saved together with the box it changed
      for (const [k, v] of Object.entries(m.set)) {
        if (!allowed(me, k, v)) { // refused: give the sender the true state back
          flag(me, "world " + k); delete m.set[k];
          send(ws, { t: "w", set: { [k]: world.has(k) ? world.get(k) : null } });
          continue;
        }
        let value = v;
        const holder = holds.get(k);
        if (holder && holder !== ws && /^c:/.test(k) && v !== null && world.has(k)) { // someone else has it open: its contents are his to change
          try {
            const old = JSON.parse(world.get(k)), now = JSON.parse(v);
            if (JSON.stringify(now.slots) !== JSON.stringify(old.slots)) {
              value = m.set[k] = JSON.stringify({ ...now, slots: old.slots });
              send(ws, { t: "w", set: { [k]: value } });
            }
          } catch { delete m.set[k]; continue; }
        }
        else if (holder && holder !== ws && /^[la]:/.test(k) && world.has(k) && JSON.stringify(v) !== JSON.stringify(world.get(k))) {
          value = m.set[k] = world.get(k); // a world crate somebody is looting right now
          send(ws, { t: "w", set: { [k]: value } });
        }
        if (value === null && /^[pcd]:/.test(k)) world.delete(k);
        else if (world.size < 20000 || world.has(k)) world.set(k, value);
      }
      dirty = true;
      all({ t: "w", set: m.set }, ws);
      return;
    }

    // what a killed player carried stays on his body
    if (m.t === "corpse" && SURVIVAL && Array.isArray(m.slots) && m.slots.length <= 60) {
      const slots = things(m.slots);
      if (!slots.some(Boolean) || data.length > 30000 || bodies.size >= 200 || !spend(me, "dying", 1, .2, 3)) return;
      if (Math.hypot(num(m.x) - me.x, num(m.z) - me.z) > 20) return;
      const sizes = Array.isArray(m.sizes) && m.sizes.length === 3 && m.sizes.every(n => Number.isInteger(n) && n > 0) && m.sizes[0] + m.sizes[1] + m.sizes[2] === slots.length ? m.sizes : null;
      if (!sizes) return;
      addBody({ owner: ws.account, name: ws.account, x: num(m.x), y: num(m.y), z: num(m.z), a: num(m.a), dead: true, hp: 0, guard: 1, sizes, slots, until: Date.now() + CORPSE_MS });
      return;
    }
    // someone has taken from (or put into) a body he is searching
    if (m.t === "bodyset" && SURVIVAL) {
      const b = bodies.get(m.id);
      if (!b || me.hp <= 0 || !Array.isArray(m.slots) || m.slots.length !== b.slots.length || data.length > 30000) return;
      if (Math.hypot(b.x - me.x, b.z - me.z) > 8) return;
      const searcher = holds.get("body:" + b.id);
      if (searcher && searcher !== ws) return send(ws, { t: "body", b: shown(b) });
      b.slots = things(m.slots); b.guard = guardOf(m.guard);
      if (b.dead && !b.slots.some(Boolean)) bodyGone(b); else bodyChanged(b);
      return;
    }

    if (m.t === "chat") { // one message a second
      const text = String(m.text || "").replace(/[<>\u0000-\u001f]/g, "").trim().slice(0, 120);
      if (!text || Date.now() - (me.said || 0) < 1000) return;
      me.said = Date.now();
      all({ t: "chat", name: ws.account || "Игрок " + me.id, text });
      remember(ws.account || "Игрок " + me.id, text);
      note("chat", (ws.account || "Игрок " + me.id) + ": " + text);
      return;
    }
    // small effects passed on as they are, so that new ones need no server change
    if (m.t === "x" && data.length < 1000) { all({ t: "x", id: me.id, d: m.d }, ws); return; }

    if (m.t === "s") { // own position, several times a second
      moved(me, num(m.x), num(m.y), num(m.z));
      me.x = num(m.x); me.y = num(m.y); me.z = num(m.z);
      me.yaw = num(m.yaw); me.pitch = num(m.pitch);
      me.c = m.c ? 1 : 0; me.w = String(m.w || "").slice(0, 40);
    } else if (m.t === "shot" && me.hp > 0) {
      all({ t: "shot", id: me.id, a: point(m.a), b: point(m.b) }, ws);
    } else if (m.t === "hit" && me.hp > 0) {
      const asleep = m.id < 0 ? bodies.get(m.id) : null;
      if (asleep) { // a sleeping body
        const dmg = Math.max(0, Math.min(MAX_HP, num(m.dmg)));
        if (asleep.dead || Date.now() < (me.doubt || 0)) return;
        if (Math.hypot(me.x - asleep.x, me.z - asleep.z) > 110) return flag(me, "hit from too far");
        if (!spend(me, "hits", 1, 16, 20) || !spend(me, "harm", dmg, 220, 300)) return flag(me, "hits too fast");
        asleep.hp = Math.max(0, asleep.hp - dmg * asleep.guard); bodiesDirty = true;
        send(ws, { t: "hitok", id: asleep.id, head: !!m.head, kill: asleep.hp <= 0 });
        if (asleep.hp <= 0) { me.k++; note("kill", plainName(me.name) + " убил спящего " + asleep.name); killSleeper(asleep); }
        return;
      }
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
        note("kill", plainName(me.name) + " убил " + plainName(target.name));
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
    letGo(ws);
    if (p && SURVIVAL && ws.account && !ws.noSleep) serial(ws.account, () => fallAsleep(ws.account, p)).then(safeFlush);
    safeFlush();
    if (p) { all({ t: "left", id: p.id }); note("left", "Вышел: " + plainName(p.name)); }
  });
});

// everyone's state, 15 times a second
setInterval(() => {
  if (!players.size) return;
  const p = [...players.values()].map(({ safe, said, at, joined, doubt, removals, hits, harm, healing, dying, ...rest }) => rest);
  all({ t: "snap", p });
}, 66);

// measure everyone's ping (the answer carries the time back), and drop connections that stopped answering
let beat = 0;
setInterval(() => {
  const check = ++beat % 10 === 0; // every 30 seconds
  for (const ws of wss.clients) {
    if (check) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; }
    if (ws.readyState === 1) ws.ping(String(Date.now()));
  }
}, 3000);

setInterval(safeFlush, 30000);
process.on("SIGTERM", () => safeFlush().finally(() => process.exit(0)));

const PORT = process.env.PORT || 10000;
// the saved world is read before anyone is let in
(SURVIVAL ? Promise.all([db(["GET", "world"]), db(["GET", "gen"]), db(["GET", "bans"]), db(["GET", "bodies"])]) : Promise.resolve([]))
  .then(([w, g, b, lying]) => { for (const o of JSON.parse(lying || "[]")) { bodies.set(o.id, o); nextBody = Math.min(nextBody, o.id - 1); } gen = +g || 0; bans = JSON.parse(b || "[]"); for (const [k, v] of JSON.parse(w || "[]")) world.set(k, v); })
  .catch(e => { console.error("world not loaded:", e.message); process.exit(1); })
  .then(() => web.listen(PORT, "0.0.0.0", () => console.log("RustBlok server on port " + PORT)));
