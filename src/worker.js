// Portfolio admin Worker: real server-side admin login (no card, no fake
// client-side check). Static site is served from Workers Static Assets;
// this script handles /admin and /api/* only.
//
// Security model:
// - First-run setup requires a one-time setup code. Only its SHA-256 hash
//   is in this (public) file; the code itself was given to the owner
//   privately and is useless after setup completes.
// - Admin email is fixed to the owner's email. Password is chosen by the
//   owner at setup and stored only as a salted PBKDF2-SHA256 hash in KV.
// - Sessions are random tokens; only their SHA-256 hash is stored in KV.
//   Cookie is HttpOnly + Secure + SameSite=Lax, 7-day expiry.
// - Login attempts are rate-limited per IP in KV.
// - Added videos live in KV and are merged into /api/videos for visitors.

const ADMIN_EMAIL = "siddiquiaf30@gmail.com";
const SETUP_CODE_SHA256 =
  "c387e2156a6b99371a8834298bbac5a6b8988aa100329d7f52cc5ae52a302f96";
const PBKDF2_ITERATIONS = 100000;
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
const COOKIE_NAME = "portfolio_admin_session";

const enc = new TextEncoder();

function hex(bytes) {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function unhex(s) {
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16);
  return out;
}
async function sha256Hex(text) {
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(text)));
}
function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
async function pbkdf2Hex(password, saltHex, iterations) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: unhex(saltHex), iterations },
    key,
    256
  );
  return hex(bits);
}
function randomHex(bytes) {
  return hex(crypto.getRandomValues(new Uint8Array(bytes)).buffer);
}
function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...extraHeaders },
  });
}
function sessionCookie(token, maxAge) {
  return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}
function getCookie(request, name) {
  const header = request.headers.get("Cookie") || "";
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

async function getAdmin(env) {
  const raw = await env.PORTFOLIO_KV.get("admin");
  return raw ? JSON.parse(raw) : null;
}
async function createSession(env) {
  const token = randomHex(32);
  const hash = await sha256Hex(token);
  await env.PORTFOLIO_KV.put(`session:${hash}`, "1", { expirationTtl: SESSION_TTL_SECONDS });
  return token;
}
async function isAuthed(request, env) {
  const token = getCookie(request, COOKIE_NAME);
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return false;
  const hash = await sha256Hex(token);
  return (await env.PORTFOLIO_KV.get(`session:${hash}`)) !== null;
}

async function rateLimit(request, env) {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const key = `login-attempts:${ip}`;
  const count = parseInt((await env.PORTFOLIO_KV.get(key)) || "0", 10);
  if (count >= 10) return false;
  await env.PORTFOLIO_KV.put(key, String(count + 1), { expirationTtl: 900 });
  return true;
}

async function getAddedVideos(env) {
  const raw = await env.PORTFOLIO_KV.get("videos:added");
  return raw ? JSON.parse(raw) : [];
}

function mergeVideos(base, added) {
  const data = JSON.parse(JSON.stringify(base));
  data.folders = data.folders || [];
  for (const v of added) {
    let folder = data.folders.find((f) => f.name.toLowerCase() === v.folder.toLowerCase());
    if (!folder) {
      folder = { name: v.folder, subfolders: [] };
      data.folders.push(folder);
    }
    folder.subfolders = folder.subfolders || [];
    let sub = folder.subfolders.find((s) => s.name.toLowerCase() === v.subfolder.toLowerCase());
    if (!sub) {
      sub = { name: v.subfolder, videos: [] };
      folder.subfolders.push(sub);
    }
    sub.videos = sub.videos || [];
    sub.videos.push({ title: v.title, driveUrl: v.driveUrl });
  }
  return data;
}

async function handleApiVideos(request, env) {
  const assetRes = await env.ASSETS.fetch(new URL("/videos.json", request.url));
  const base = assetRes.ok ? await assetRes.json() : { folders: [], qrPages: [] };
  let added = [];
  try {
    added = await getAddedVideos(env);
  } catch (e) {
    added = [];
  }
  return json(mergeVideos(base, added));
}

async function handleSetup(request, env) {
  if (await getAdmin(env)) return json({ error: "Admin already set up. Please log in." }, 409);
  if (!(await rateLimit(request, env)))
    return json({ error: "Too many attempts. Try again in 15 minutes." }, 429);
  const body = await request.json().catch(() => ({}));
  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "");
  const code = String(body.setupCode || "").trim().toUpperCase();
  if (email !== ADMIN_EMAIL) return json({ error: "This email is not the site owner email." }, 403);
  if (!timingSafeEqual(await sha256Hex(code), SETUP_CODE_SHA256))
    return json({ error: "Setup code is incorrect." }, 403);
  if (password.length < 10)
    return json({ error: "Password must be at least 10 characters." }, 400);
  const salt = randomHex(16);
  const hash = await pbkdf2Hex(password, salt, PBKDF2_ITERATIONS);
  await env.PORTFOLIO_KV.put(
    "admin",
    JSON.stringify({ email, salt, hash, iterations: PBKDF2_ITERATIONS, createdAt: new Date().toISOString() })
  );
  const token = await createSession(env);
  return json({ ok: true }, 200, { "Set-Cookie": sessionCookie(token, SESSION_TTL_SECONDS) });
}

async function handleLogin(request, env) {
  const admin = await getAdmin(env);
  if (!admin) return json({ error: "Admin is not set up yet.", needsSetup: true }, 409);
  if (!(await rateLimit(request, env)))
    return json({ error: "Too many attempts. Try again in 15 minutes." }, 429);
  const body = await request.json().catch(() => ({}));
  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "");
  const hash = await pbkdf2Hex(password, admin.salt, admin.iterations);
  if (email !== admin.email || !timingSafeEqual(hash, admin.hash))
    return json({ error: "Email or password is incorrect." }, 401);
  const token = await createSession(env);
  return json({ ok: true }, 200, { "Set-Cookie": sessionCookie(token, SESSION_TTL_SECONDS) });
}

async function handleLogout(request, env) {
  const token = getCookie(request, COOKIE_NAME);
  if (token) await env.PORTFOLIO_KV.delete(`session:${await sha256Hex(token)}`);
  return json({ ok: true }, 200, { "Set-Cookie": sessionCookie("", 0) });
}

function validDriveUrl(url) {
  return /^https:\/\/drive\.google\.com\/(file\/d\/[\w-]+|open\?id=[\w-]+)/.test(url);
}

async function handleAddVideo(request, env) {
  const body = await request.json().catch(() => ({}));
  const title = String(body.title || "").trim().slice(0, 120);
  const folder = String(body.folder || "").trim().slice(0, 80);
  const subfolder = String(body.subfolder || "").trim().slice(0, 80);
  const driveUrl = String(body.driveUrl || "").trim();
  if (!title || !folder || !subfolder)
    return json({ error: "Title, folder and subfolder are required." }, 400);
  if (!validDriveUrl(driveUrl))
    return json({ error: "Please paste a Google Drive video file link." }, 400);
  const added = await getAddedVideos(env);
  if (added.some((v) => v.driveUrl === driveUrl))
    return json({ error: "This video is already added." }, 409);
  added.push({ id: randomHex(8), title, folder, subfolder, driveUrl, addedAt: new Date().toISOString() });
  await env.PORTFOLIO_KV.put("videos:added", JSON.stringify(added));
  return json({ ok: true, videos: added });
}

async function handleDeleteVideo(request, env) {
  const body = await request.json().catch(() => ({}));
  const added = (await getAddedVideos(env)).filter((v) => v.id !== body.id);
  await env.PORTFOLIO_KV.put("videos:added", JSON.stringify(added));
  return json({ ok: true, videos: added });
}

const ADMIN_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Admin — Amrah Siddiqui Portfolio</title>
<link href="https://fonts.googleapis.com/css2?family=Poppins:wght@600;800&family=Inter:wght@400;600&display=swap" rel="stylesheet">
<style>
*{box-sizing:border-box;margin:0}body{background:#0A0A0A;color:#F5F1E8;font-family:Inter,Arial,sans-serif;padding:24px 16px}
.wrap{max-width:640px;margin:0 auto}h1{font-family:Poppins,sans-serif;font-size:26px;margin-bottom:6px}
.gold{color:#D4AF37}.sub{color:#B8B0A0;margin-bottom:22px}
.card{background:#111;border:1px solid rgba(212,175,55,.35);border-radius:14px;padding:22px;margin-bottom:18px}
label{display:block;font-weight:600;margin:14px 0 6px}input,select{width:100%;padding:12px;border-radius:8px;border:1px solid #333;background:#161616;color:#F5F1E8;font-size:16px}
button{margin-top:18px;width:100%;padding:13px;border:0;border-radius:8px;background:#D4AF37;color:#0A0A0A;font-family:Poppins,sans-serif;font-weight:800;font-size:16px;cursor:pointer}
button.ghost{background:transparent;color:#F5F1E8;border:1px solid #444}
.msg{margin-top:14px;min-height:20px}.err{color:#FF8A80}.ok{color:#9BE15D}
.item{display:flex;justify-content:space-between;gap:12px;padding:12px 0;border-bottom:1px solid #222}
.item small{color:#B8B0A0;display:block}.del{width:auto;margin:0;padding:8px 12px;background:transparent;color:#FF8A80;border:1px solid #553}
a{color:#F5D67B}.hidden{display:none}
</style></head><body><div class="wrap">
<h1>Admin <span class="gold">Login</span></h1>
<p class="sub">Only the site owner can log in and add videos.</p>

<div class="card hidden" id="setupCard">
<h2>First-time setup</h2>
<label>Owner email</label><input id="setupEmail" type="email" autocomplete="email">
<label>Setup code</label><input id="setupCode" autocomplete="one-time-code">
<label>Create password (at least 10 characters)</label><input id="setupPassword" type="password" autocomplete="new-password">
<button id="setupBtn">Create admin account</button><p class="msg" id="setupMsg"></p>
</div>

<div class="card hidden" id="loginCard">
<label>Email</label><input id="loginEmail" type="email" autocomplete="email">
<label>Password</label><input id="loginPassword" type="password" autocomplete="current-password">
<button id="loginBtn">Log in</button><p class="msg" id="loginMsg"></p>
</div>

<div class="hidden" id="studio">
<div class="card"><h2>Add a video</h2>
<label>Video title</label><input id="vTitle" placeholder="Promo Reel 8">
<label>Folder</label><select id="vFolder"></select>
<input id="vFolderNew" class="hidden" placeholder="New folder name" style="margin-top:8px">
<label>Subfolder</label><select id="vSub"></select>
<input id="vSubNew" class="hidden" placeholder="New subfolder name" style="margin-top:8px">
<label>Google Drive video link</label><input id="vUrl" placeholder="https://drive.google.com/file/d/...">
<p class="sub" style="margin-top:8px">Drive sharing must be “Anyone with the link” so visitors can watch.</p>
<button id="addBtn">Add video to website</button><p class="msg" id="addMsg"></p></div>
<div class="card"><h2>Videos added from here</h2><div id="addedList"></div></div>
<button class="ghost" id="logoutBtn">Log out</button>
<p style="margin-top:16px"><a href="/">← Back to website</a></p>
</div>
</div>
<script>
const $=id=>document.getElementById(id);
async function api(path,body){const r=await fetch(path,{method:body?"POST":"GET",headers:{"Content-Type":"application/json","X-Admin":"1"},body:body?JSON.stringify(body):undefined});const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.error||"Something went wrong");return d}
function showMsg(id,text,ok){const m=$(id);m.textContent=text;m.className="msg "+(ok?"ok":"err")}
let folders=[];
async function loadFolders(){const d=await api("/api/videos");folders=d.folders||[];
 $("vFolder").innerHTML=folders.map(f=>'<option>'+f.name+'</option>').join("")+'<option value="__new">+ New folder</option>';fillSubs()}
function fillSubs(){const f=folders.find(x=>x.name===$("vFolder").value);
 $("vFolderNew").classList.toggle("hidden",$("vFolder").value!=="__new");
 const subs=f?(f.subfolders||[]):[];
 $("vSub").innerHTML=subs.map(s=>'<option>'+s.name+'</option>').join("")+'<option value="__new">+ New subfolder</option>';
 $("vSubNew").classList.toggle("hidden",$("vSub").value!=="__new")}
$("vFolder").onchange=fillSubs;$("vSub").onchange=()=>$("vSubNew").classList.toggle("hidden",$("vSub").value!=="__new");
async function loadAdded(){const d=await api("/api/admin/videos");
 $("addedList").innerHTML=d.videos.length?d.videos.map(v=>'<div class="item"><div><strong>'+v.title+'</strong><small>'+v.folder+' › '+v.subfolder+'</small></div><button class="del" data-id="'+v.id+'">Delete</button></div>').join(""):'<p class="sub">No videos added from admin yet.</p>';
 document.querySelectorAll(".del").forEach(b=>b.onclick=async()=>{await api("/api/admin/delete",{id:b.dataset.id});loadAdded()})}
async function enterStudio(){$("setupCard").classList.add("hidden");$("loginCard").classList.add("hidden");$("studio").classList.remove("hidden");await loadFolders();await loadAdded()}
$("setupBtn").onclick=async()=>{try{await api("/api/admin/setup",{email:$("setupEmail").value,setupCode:$("setupCode").value,password:$("setupPassword").value});enterStudio()}catch(e){showMsg("setupMsg",e.message)}};
$("loginBtn").onclick=async()=>{try{await api("/api/admin/login",{email:$("loginEmail").value,password:$("loginPassword").value});enterStudio()}catch(e){showMsg("loginMsg",e.message)}};
$("addBtn").onclick=async()=>{try{
 const folder=$("vFolder").value==="__new"?$("vFolderNew").value:$("vFolder").value;
 const subfolder=$("vSub").value==="__new"?$("vSubNew").value:$("vSub").value;
 await api("/api/admin/add",{title:$("vTitle").value,folder,subfolder,driveUrl:$("vUrl").value});
 showMsg("addMsg","Video added — it is now live on the website.",true);$("vTitle").value="";$("vUrl").value="";await loadFolders();await loadAdded();
}catch(e){showMsg("addMsg",e.message)}};
$("logoutBtn").onclick=async()=>{await api("/api/admin/logout",{});location.reload()};
(async()=>{const s=await api("/api/admin/status");
 if(s.authed)enterStudio();else if(s.needsSetup)$("setupCard").classList.remove("hidden");else $("loginCard").classList.remove("hidden")})();
</script></body></html>`;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/admin" || path === "/admin/") {
      return new Response(ADMIN_PAGE, {
        headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
      });
    }
    if (path === "/api/videos" && request.method === "GET") return handleApiVideos(request, env);

    if (path.startsWith("/api/admin/")) {
      if (request.method === "POST" && request.headers.get("X-Admin") !== "1")
        return json({ error: "Bad request" }, 400);
      if (path === "/api/admin/status") {
        const admin = await getAdmin(env);
        return json({ needsSetup: !admin, authed: admin ? await isAuthed(request, env) : false });
      }
      if (path === "/api/admin/setup" && request.method === "POST") return handleSetup(request, env);
      if (path === "/api/admin/login" && request.method === "POST") return handleLogin(request, env);
      if (path === "/api/admin/logout" && request.method === "POST") return handleLogout(request, env);
      if (!(await isAuthed(request, env))) return json({ error: "Please log in first." }, 401);
      if (path === "/api/admin/videos" && request.method === "GET")
        return json({ videos: await getAddedVideos(env) });
      if (path === "/api/admin/add" && request.method === "POST") return handleAddVideo(request, env);
      if (path === "/api/admin/delete" && request.method === "POST") return handleDeleteVideo(request, env);
      return json({ error: "Not found" }, 404);
    }

    return env.ASSETS.fetch(request);
  },
};
