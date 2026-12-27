// DAMAN P2P Worker v1.7.1 — DEPLOY-READY
// public_profiles + allowlist + sync-all + disabled check + cronResyncExpiredPro
// All v1.6.3 security fixes included

const VERSION = "1.13.0";
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const IMG_URL_RE = /^https:\/\/[a-z0-9-]+\.ibb\.co\/[A-Za-z0-9_\-/.]+$/i;
const PROMO_RE = /^DMN-[A-Z0-9]{4,10}$/;
const RATE_LIMITS = {
  private_upload: { limit: 60, window: 86400 }, buy:{limit:10,window:60},cancel_deal:{limit:10,window:300},deal_price_update:{limit:20,window:300},deposit:{limit:5,window:300},withdraw:{limit:5,window:300},upload:{limit:40,window:300},report:{limit:10,window:300},dispute:{limit:5,window:3600},transfer_sent:{limit:10,window:300},transfer_ack:{limit:10,window:300},rate:{limit:20,window:300},confirm_receipt:{limit:10,window:300},upgrade_pro:{limit:5,window:3600},mark_read:{limit:60,window:60},admin_adjust:{limit:20,window:300},user_touch:{limit:60,window:60},promo:{limit:5,window:600},upload_chunk:{limit:300,window:600},general:{limit:200,window:60} };

class HttpError extends Error { constructor(s, c) { super(c); this.status = s; this.code = c; } }

function json(body, status = 200, cors = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...cors } });
}

function corsHeaders(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = (env.ALLOWED_ORIGINS || "").split(",").map(s => s.trim()).filter(Boolean);
  const ok = allowed.includes(origin);
  const h = { "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Idempotency-Key", "Access-Control-Max-Age": "86400", "Vary": "Origin" };
  if (ok) h["Access-Control-Allow-Origin"] = origin;
  return { headers: h, allowed: ok };
}

const isId = s => typeof s === "string" && ID_RE.test(s);
const isPosInt = n => Number.isInteger(n) && n > 0;
const isSafeUrl = u => typeof u === "string" && IMG_URL_RE.test(u);

async function hmac(env, data) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.SECRET_KEY), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, "0")).join("");
}

const dbUrl = (env, path) => `${env.FIREBASE_DB_URL}/${path}.json?auth=${env.FIREBASE_DB_SECRET}`;

async function rtdbGet(env, path) { const r = await fetch(dbUrl(env, path)); if (!r.ok) throw new HttpError(500, "db_read"); return r.json(); }
async function rtdbPut(env, path, value) { const r = await fetch(dbUrl(env, path), { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) }); if (!r.ok) throw new HttpError(500, "db_write"); return r.json(); }
async function rtdbPatch(env, path, obj) { const r = await fetch(dbUrl(env, path), { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(obj) }); if (!r.ok) throw new HttpError(500, "db_patch"); return r.json(); }
async function rtdbDelete(env, path) { return rtdbPut(env, path, null); }

async function etagTransaction(env, path, transform, maxRetries = 4) {
  const url = dbUrl(env, path);
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const getRes = await fetch(url, { headers: { "X-Firebase-ETag": "true" } });
    if (!getRes.ok) throw new HttpError(500, "db_read");
    const etag = getRes.headers.get("ETag");
    const current = await getRes.json();
    const t = transform(current);
    if (!t || !t.write) return { ok: false, value: current };
    const headers = { "Content-Type": "application/json" };
    if (etag) headers["If-Match"] = etag;
    const putRes = await fetch(url, { method: "PUT", headers, body: JSON.stringify(t.value) });
    if (putRes.status === 412) continue;
    if (!putRes.ok) throw new HttpError(500, "db_write");
    return { ok: true, value: t.value };
  }
  throw new HttpError(409, "conflict");
}

async function claimDeal(env, dealId, change) {
  const r = await etagTransaction(env, `deals/${dealId}`, (cur) => {
    const patch = cur && change(cur);
    return patch ? { write: true, value: { ...cur, ...patch } } : { write: false };
  });
  return r.ok ? r.value : null;
}

async function verifyIdToken(env, idToken) {
  try {
    const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${env.FIREBASE_WEB_API_KEY}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ idToken }) });
    if (!r.ok) return null;
    const d = await r.json();
    const u = d.users?.[0] || null;
    if (!u || !u.localId) return null;
    return u;
  } catch { return null; }
}

async function getAdminRole(env, uid) {
  const admin = await rtdbGet(env, `admins/${uid}`);
  if (!admin || !admin.role) return null;
  if (admin.disabled === true) return null;
  return admin.role;
}

async function rateLimit(env, uid, bucket) {
  const cfg = RATE_LIMITS[bucket] || RATE_LIMITS.general;
  const now = Date.now();
  const windowMs = cfg.window * 1000;
  const path = `rate_limits/${uid}/${bucket}`;
  const result = await etagTransaction(env, path, (cur) => {
    if (!cur || !cur.resetAt || cur.resetAt < now) return { write: true, value: { count: 1, resetAt: now + windowMs } };
    if (cur.count >= cfg.limit) return { write: false };
    return { write: true, value: { count: cur.count + 1, resetAt: cur.resetAt } };
  });
  if (!result.ok) throw new HttpError(429, "rate_limited");
}

async function withIdempotency(env, key, fn) {
  if (!isId(key)) throw new HttpError(400, "invalid_idempotency_key");
  const path = `idempotency/${key}`;
  const existing = await rtdbGet(env, path);
  if (existing && existing.result) return { cached: true, result: existing.result };
  const claim = await etagTransaction(env, path, (cur) => {
    if (cur && cur.result) return { write: false };
    if (cur && cur.inFlight && Date.now() - cur.inFlight < 60000) return { write: false };
    return { write: true, value: { inFlight: Date.now() } };
  });
  if (!claim.ok) {
    const cur = await rtdbGet(env, path);
    if (cur && cur.result) return { cached: true, result: cur.result };
    throw new HttpError(409, "request_in_progress");
  }
  try {
    const result = await fn();
    await rtdbPut(env, path, { result, at: Date.now() });
    return { cached: false, result };
  } catch (e) {
    await rtdbDelete(env, path).catch(() => { });
    throw e;
  }
}

async function confirmedMissing(env, path) {
  try { return (await rtdbGet(env, path)) == null; } catch { return false; }
}

async function operationId(request, uid, parts) {
  const key = request.headers.get("X-Idempotency-Key") || "";
  if (!key) return null; /* عملاء قدامى بلا مفتاح */
  if (!isId(key)) throw new HttpError(400, "invalid_idempotency_key");
  const data = new TextEncoder().encode(JSON.stringify([uid, key, ...parts]));
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", data))].slice(0, 20).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function audit(env, actor, action, detail, requestId, extra = {}) {
  const id = crypto.randomUUID();
  await rtdbPut(env, `audit_logs/${id}`, { actor, action, detail, at: Date.now(), requestId, ...extra });
  return id;
}

// ═══ WEB PUSH (RFC 8030 / 8291 / 8292) ═══
const PUSH_HOSTS = /^(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*notify\.windows\.com)$/;
const MAX_DEVICES = 3;
const utf8 = (s) => new TextEncoder().encode(s);
const b64u = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s) => Uint8Array.from(atob(String(s).replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const joinBytes = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
const sha = async (text) => b64u(await crypto.subtle.digest("SHA-256", utf8(text))).slice(0, 32);

/* مفتاح VAPID يُولَّد مرة واحدة ويُحفظ في مسار لا يقرؤه أي عميل */
async function vapidKeys(env) {
  const saved = await rtdbGet(env, "push_config/vapid");
  if (saved) return saved;
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
  const made = { publicKey: b64u(await crypto.subtle.exportKey("raw", pair.publicKey)), privateJwk: await crypto.subtle.exportKey("jwk", pair.privateKey) };
  const r = await etagTransaction(env, "push_config/vapid", (cur) => cur ? { write: false } : { write: true, value: made });
  return r.value;
}

async function hkdf(salt, ikm, info, length) {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8));
}

async function encryptPush(sub, text) {
  const uaPublic = unb64u(sub.keys.p256dh), auth = unb64u(sub.keys.auth);
  const local = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", local.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, local.privateKey, 256));
  const ikm = await hkdf(auth, shared, joinBytes(utf8("WebPush: info\0"), uaPublic, asPublic), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, utf8("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, utf8("Content-Encoding: nonce\0"), 12);
  const aes = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aes, joinBytes(utf8(text), new Uint8Array([2]))));
  return joinBytes(salt, new Uint8Array([0, 0, 16, 0, asPublic.length]), asPublic, cipher);
}

async function sendPush(env, keys, sub, message) {
  const origin = new URL(sub.endpoint).origin;
  const part = (o) => b64u(utf8(JSON.stringify(o)));
  const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: (env.ALLOWED_ORIGINS || "").split(",")[0].trim() })}`;
  const signKey = await crypto.subtle.importKey("jwk", keys.privateJwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const signature = b64u(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, signKey, utf8(unsigned)));
  const res = await fetch(sub.endpoint, {
    method: "POST",
    headers: { Authorization: `vapid t=${unsigned}.${signature}, k=${keys.publicKey}`, "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "86400", Urgency: "high" },
    body: await encryptPush(sub, JSON.stringify(message))
  });
  return res.status;
}

/* الإشعارات تُرسل بعد انتهاء العملية الأصلية حتى لا تستهلك حصتها من الطلبات */
async function flushPush(env) {
  const queue = (env.outbox || []).splice(0);
  if (!queue.length) return;
  let keys = null, budget = 15;
  for (const { uid, message } of queue) {
    if (budget <= 0) break;
    try {
      const subs = (await rtdbGet(env, `push_subs/${uid}`)) || {};
      for (const [id, sub] of Object.entries(subs)) {
        if (budget-- <= 0) break;
        keys ||= await vapidKeys(env);
        const status = await sendPush(env, keys, sub, message);
        if (status === 404 || status === 410) await rtdbDelete(env, `push_subs/${uid}/${id}`);
      }
    } catch (e) { console.error("[push]", e); }
  }
}

function queuePush(env, uid, title, body, url) {
  if (uid) env.outbox?.push({ uid, message: { title: String(title).slice(0, 100), body: String(body).slice(0, 300), url } });
}

/* إشعارات المشرفين */
const FINANCE = ["owner", "super_admin", "accountant"], HELP = ["owner", "super_admin", "support"];
const ADMIN_EVENTS = {
  "/deposit-request": ["💰 طلب شحن جديد", "deposits", FINANCE],
  "/withdraw": ["🏧 طلب سحب جديد", "withdrawals", FINANCE],
  "/dispute": ["⚠️ نزاع جديد", "disputes", HELP],
  "/report": ["🚩 بلاغ جديد", "reports", HELP],
  "/kyc-submit": ["🪪 طلب توثيق جديد", "kyc", HELP]
};
async function notifyStaff(env, roles, title, body, view) {
  const admins = (await rtdbGet(env, "admins")) || {};
  for (const [id, a] of Object.entries(admins)) if (!a.disabled && roles.includes(a.role)) queuePush(env, id, title, body, `/admin-x8k2q9.html#${view}`);
}
/* تذكير كل ساعة بالأعمال المعلّقة */
async function remindStaff(env) {
  const gate = await etagTransaction(env, "push_throttle/staff_reminder", (cur) => cur && Date.now() - cur < 3600000 ? { write: false } : { write: true, value: Date.now() });
  if (!gate.ok) return;
  const count = async (node, test) => Object.values((await rtdbGet(env, node)) || {}).filter(test).length;
  const pending = (x) => x.status === "pending";
  const dep = await count("deposits", pending), wd = await count("withdrawals", pending);
  const sup = await count("support_tickets", (t) => t.unreadAdmin > 0 && t.status !== "closed" && !(t.status === "waiting" && Date.now() - t.startedAt > 300000));
  if (dep + wd) await notifyStaff(env, FINANCE, "⏳ طلبات معلّقة", `${dep} شحن و${wd} سحب بانتظار المراجعة`, dep ? "deposits" : "withdrawals");
  if (sup) await notifyStaff(env, HELP, "🎧 تذاكر دعم مفتوحة", `${sup} محادثة بانتظار ردك`, "support_chats");
}

async function handlePushKey(ctx) {
  const { env, cors } = ctx;
  return json({ ok: true, publicKey: (await vapidKeys(env)).publicKey }, 200, cors);
}

async function handlePushSubscribe(ctx) {
  const { env, uid, request, cors } = ctx;
  await rateLimit(env, uid, "general");
  const { subscription: s } = await request.json().catch(() => ({}));
  let url;
  try { url = new URL(s.endpoint); } catch { throw new HttpError(400, "invalid_subscription"); }
  if (url.protocol !== "https:" || !PUSH_HOSTS.test(url.hostname) || s.endpoint.length > 1000
    || !/^[A-Za-z0-9_-]{80,100}$/.test(s.keys?.p256dh || "") || !/^[A-Za-z0-9_-]{16,40}$/.test(s.keys?.auth || "")) throw new HttpError(400, "invalid_subscription");
  const id = await sha(s.endpoint);
  const previous = await rtdbGet(env, `push_endpoints/${id}`);
  const mine = (await rtdbGet(env, `push_subs/${uid}`)) || {};
  const updates = {};
  /* جهاز انتقل إلى حساب آخر */
  if (previous && previous !== uid) updates[`push_subs/${previous}/${id}`] = null;
  Object.entries(mine).filter(([k]) => k !== id).sort((a, b) => (b[1].at || 0) - (a[1].at || 0)).slice(MAX_DEVICES - 1)
    .forEach(([k]) => { updates[`push_subs/${uid}/${k}`] = null; });
  updates[`push_subs/${uid}/${id}`] = { endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth }, at: Date.now() };
  updates[`push_endpoints/${id}`] = uid;
  await rtdbPatch(env, "", updates);
  return json({ ok: true }, 200, cors);
}

async function handlePushUnsubscribe(ctx) {
  const { env, uid, request, cors } = ctx;
  const { endpoint } = await request.json().catch(() => ({}));
  if (typeof endpoint !== "string") throw new HttpError(400, "invalid_subscription");
  const id = await sha(endpoint);
  await rtdbDelete(env, `push_subs/${uid}/${id}`);
  return json({ ok: true }, 200, cors);
}

/* رسائل الدردشة والدعم تُكتب من المتصفح مباشرة، فيطلب المرسل التنبيه من هنا */
async function handlePushMessage(ctx) {
  const { env, uid, role, request, cors } = ctx;
  await rateLimit(env, uid, "general");
  const { chatId, supportUid } = await request.json().catch(() => ({}));
  const staff = ["owner", "super_admin", "support"];
  let targets = [], title, body, url, key;
  if (chatId !== undefined) {
    if (!isId(chatId)) throw new HttpError(400, "invalid_chat_id");
    const chat = await rtdbGet(env, `chats/${chatId}`);
    if (!chat || (chat.buyerId !== uid && chat.sellerId !== uid)) throw new HttpError(403, "forbidden");
    targets = [chat.buyerId === uid ? chat.sellerId : chat.buyerId];
    [title, body, url, key] = ["رسالة جديدة", "لديك رسالة جديدة في الدردشة.", `/#chat/${chatId}`, chatId];
  } else {
    if (!isId(supportUid)) throw new HttpError(400, "invalid_uid");
    if (supportUid === uid) {
      const admins = (await rtdbGet(env, "admins")) || {};
      targets = Object.entries(admins).filter(([id, a]) => id !== uid && staff.includes(a.role) && !a.disabled).map(([id]) => id).slice(0, 5);
      [title, body, url, key] = ["تذكرة دعم", "رسالة دعم جديدة من مستخدم.", `/admin-x8k2q9.html#support_chats/${uid}`, `s_${uid}`];
    } else {
      if (!staff.includes(role)) throw new HttpError(403, "forbidden");
      targets = [supportUid];
      [title, body, url, key] = ["الدعم الفني", "رد عليك فريق الدعم.", "/#support", "support"];
    }
  }
  for (const target of targets) {
    /* تنبيه واحد كل 30 ثانية لكل محادثة */
    const gate = await etagTransaction(env, `push_throttle/${target}/${key}`, (cur) => cur && Date.now() - cur < 30000 ? { write: false } : { write: true, value: Date.now() });
    if (gate.ok) queuePush(env, target, title, body, url);
  }
  return json({ ok: true }, 200, cors);
}

/* الإرسال الجماعي على دفعات بسبب حد الطلبات في خطة Cloudflare المجانية */
async function handlePushBroadcast(ctx) {
  const { env, uid, role, request, cors } = ctx;
  if (!["owner", "super_admin", "support"].includes(role)) throw new HttpError(403, "forbidden");
  await rateLimit(env, uid, "general");
  const { title, body, cursor } = await request.json().catch(() => ({}));
  if (!title || typeof title !== "string" || title.length > 100) throw new HttpError(400, "invalid_title");
  if (!body || typeof body !== "string" || body.length > 500) throw new HttpError(400, "invalid_body");
  const from = Number.isInteger(cursor) && cursor > 0 ? cursor : 0;
  const all = Object.entries((await rtdbGet(env, "push_subs")) || {})
    .flatMap(([owner, subs]) => Object.entries(subs).map(([id, sub]) => ({ owner, id, sub })))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  const batch = all.slice(from, from + 35);
  if (!batch.length) return json({ ok: true, sent: 0, next: null }, 200, cors);
  const keys = await vapidKeys(env);
  let sent = 0;
  const dead = {};
  await Promise.all(batch.map(async ({ owner, id, sub }) => {
    try {
      const status = await sendPush(env, keys, sub, { title, body: body.slice(0, 300), url: "/#notifications" });
      if (status >= 200 && status < 300) sent++;
      else if (status === 404 || status === 410) dead[`push_subs/${owner}/${id}`] = null;
    } catch (e) { console.error("[push]", e); }
  }));
  if (Object.keys(dead).length) await rtdbPatch(env, "", dead);
  /* المحذوف يزيح القائمة، فنطرحه من المؤشر */
  const next = from + batch.length - Object.keys(dead).length;
  return json({ ok: true, sent, next: from + batch.length < all.length ? next : null }, 200, cors);
}

async function notify(env, uid, title, body, extra = {}) {
  if (!uid) return;
  const id = crypto.randomUUID();
  await rtdbPut(env, `notifications/${uid}/${id}`, { title: String(title).slice(0, 100), body: String(body).slice(0, 500), type: "info", read: false, at: Date.now(), ...extra });
  queuePush(env, uid, title, body, extra.chatId ? `/#chat/${extra.chatId}` : "/#notifications");
}

async function systemMsg(env, chatId, text) {
  if (!chatId) return;
  const id = crypto.randomUUID();
  await rtdbPut(env, `chats/${chatId}/messages/${id}`, { type: "system", text: String(text).slice(0, 1000), senderId: "system", at: Date.now() });
}

function handleHealth(env, cors) { return json({ ok: true, v: VERSION, at: Date.now() }, 200, cors); }

// ═══ PUBLIC PROFILES ═══
const PUBLIC_PROFILE_KEYS = new Set(["name", "photo", "bio", "verified", "isPro", "proUntil", "ratingAvg", "ratingCount", "completedDeals", "followers", "createdAt", "suspended", "lastSeen"]);

function safePublicPhoto(u) {
  if (typeof u !== "string") return null;
  const s = u.trim();
  return IMG_URL_RE.test(s) ? s : null;
}

function buildPublicFromUser(u) {
  if (!u || typeof u !== "object") return null;
  const now = Date.now();
  const proUntil = Number(u.proUntil) || 0;
  return { name: String(u.name || "").trim().slice(0, 60), photo: safePublicPhoto(u.photo), bio: typeof u.bio === "string" ? u.bio.trim().slice(0, 300) : null, verified: !!u.verified, isPro: proUntil > now, proUntil, ratingAvg: Number(u.ratingAvg) || 0, ratingCount: Number(u.ratingCount) || 0, completedDeals: Number(u.completedDeals) || 0, followers: Number(u.followers) || 0, createdAt: Number(u.createdAt) || 0, suspended: !!u.suspended, lastSeen: Number(u.lastSeen) || 0 };
}

async function writePublicProfile(env, uid, patch) {
  if (!uid || !patch || typeof patch !== "object") return;
  const now = Date.now();
  const updates = { [`public_profiles/${uid}/updatedAt`]: now };
  let proUntilProvided = false, proUntilValue = 0;
  if (Object.prototype.hasOwnProperty.call(patch, "proUntil")) { proUntilProvided = true; proUntilValue = Number(patch.proUntil) || 0; }
  for (const [k, v] of Object.entries(patch)) {
    if (!PUBLIC_PROFILE_KEYS.has(k) || v === undefined) continue;
    if (k === "isPro") continue;
    if (k === "photo") updates[`public_profiles/${uid}/photo`] = safePublicPhoto(v);
    else if (k === "bio") updates[`public_profiles/${uid}/bio`] = typeof v === "string" ? v.trim().slice(0, 300) : null;
    else if (k === "name") updates[`public_profiles/${uid}/name`] = String(v || "").trim().slice(0, 60);
    else if (k === "proUntil") updates[`public_profiles/${uid}/proUntil`] = proUntilValue;
    else updates[`public_profiles/${uid}/${k}`] = v;
  }
  if (proUntilProvided) updates[`public_profiles/${uid}/isPro`] = proUntilValue > now;
  await rtdbPatch(env, "", updates);
}

async function syncPublicProfile(env, uid, user) {
  if (!uid || !user) return;
  const pub = buildPublicFromUser(user);
  if (!pub) return;
  await rtdbPut(env, `public_profiles/${uid}`, { ...pub, updatedAt: Date.now() });
}

// ═══ REFERRALS ═══
const REF_RE = /^DMN-[A-Z0-9]{6,8}$/;
function newRefCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return "DMN-" + [...crypto.getRandomValues(new Uint8Array(8))].map((b) => chars[b % chars.length]).join("");
}

/* الرمز المفهرس للمستخدم: يُنشأ للحسابات القديمة عند أول طلب */
async function ensureRefCode(env, uid) {
  let code = await rtdbGet(env, `users/${uid}/refCode`);
  for (let i = 0; i < 5; i++) {
    if (!REF_RE.test(code || "")) code = newRefCode();
    const claim = await etagTransaction(env, `referral_codes/${code}`, (cur) => cur ? { write: false } : { write: true, value: uid });
    if (claim.ok || claim.value === uid) {
      await rtdbPut(env, `users/${uid}/refCode`, code);
      return code;
    }
    code = null;
  }
  throw new HttpError(409, "ref_code_conflict");
}

async function attachReferral(env, uid, name, ref) {
  if (typeof ref !== "string" || !REF_RE.test(ref)) return;
  const referrer = await rtdbGet(env, `referral_codes/${ref}`);
  if (!referrer || referrer === uid || !(await rtdbGet(env, `users/${referrer}/createdAt`))) return;
  await rtdbPatch(env, "", {
    [`users/${uid}/referredBy`]: referrer,
    [`referrals/${referrer}/${uid}`]: { name, at: Date.now(), status: "pending", reward: 0 }
  });
}

/* تُصرف مرة واحدة لكل مُحال. لا ترمي خطأ حتى لا تعطل الصفقة أو التوثيق. */
async function payReferral(env, referredUid, trigger, deal = null) {
  try {
    const settings = (await rtdbGet(env, "settings")) || {};
    const reward = Number(settings.referralReward) || 0;
    if (settings.referralEnabled !== true || !isPosInt(reward)) return;
    if ((settings.referralTrigger || "first_deal") !== trigger) return;
    const referrer = await rtdbGet(env, `users/${referredUid}/referredBy`);
    if (!referrer) return;
    if (deal) {
      if (Number(deal.amount) < (Number(settings.referralMinDeal) || 0)) return;
      /* صفقة بين المحيل ومن أحاله لا تُحتسب */
      if (deal.buyerId === referrer || deal.sellerId === referrer) return;
    }
    const owner = await rtdbGet(env, `users/${referrer}`);
    if (!owner || owner.suspended) return;
    const path = `referrals/${referrer}/${referredUid}`;
    const now = Date.now();
    const claim = await etagTransaction(env, path, (cur) => cur && cur.status === "pending"
      ? { write: true, value: { ...cur, status: "paid", reward, paidAt: now } } : { write: false });
    if (!claim.ok) return;
    let bal;
    try {
      bal = await etagTransaction(env, `users/${referrer}/balance`, (cur) => ({ write: true, value: (Number(cur) || 0) + reward }));
    } catch (e) {
      await rtdbPatch(env, path, { status: "pending", reward: 0, paidAt: null });
      throw e;
    }
    await rtdbPut(env, `ledger/${referrer}/ref_${referredUid}`, { type: "referral_bonus", amount: reward, balanceBefore: bal.value - reward, balanceAfter: bal.value, refId: referredUid, at: now, actor: "worker" });
    await audit(env, "worker", "referral_bonus", `referrer=${referrer} referred=${referredUid} amount=${reward}`, null);
    await notify(env, referrer, "مكافأة إحالة 🎉", `تمت إضافة ${reward} ج إلى رصيدك.`, { type: "success" });
  } catch (e) { console.error("[referral]", e); }
}

async function payDealReferrals(env, deal) {
  await payReferral(env, deal.buyerId, "first_deal", deal);
  await payReferral(env, deal.sellerId, "first_deal", deal);
}

// ═══ DASHBOARD ═══
async function rtdbWhere(env, path, child, value) {
  const r = await fetch(`${dbUrl(env, path)}&orderBy=${encodeURIComponent(JSON.stringify(child))}&equalTo=${encodeURIComponent(JSON.stringify(value))}`);
  if (!r.ok) throw new HttpError(500, "db_query");
  return Object.entries((await r.json()) || {}).map(([id, v]) => ({ id, ...v }));
}

async function handleDashboard(ctx) {
  const { env, uid, cors } = ctx;
  await rateLimit(env, uid, "general");
  const user = await rtdbGet(env, `users/${uid}`);
  if (!user) throw new HttpError(404, "user_not_found");
  const code = await ensureRefCode(env, uid);
  const [posts, bought, sold, ledger, referrals, chats, ratings, deposits, withdrawals, settings] = await Promise.all([
    rtdbWhere(env, "posts", "sellerId", uid),
    rtdbWhere(env, "deals", "buyerId", uid),
    rtdbWhere(env, "deals", "sellerId", uid),
    rtdbGet(env, `ledger/${uid}`),
    rtdbGet(env, `referrals/${uid}`),
    rtdbGet(env, `user_chats/${uid}`),
    rtdbGet(env, `ratings/${uid}`),
    rtdbWhere(env, "deposits", "userId", uid),
    rtdbWhere(env, "withdrawals", "userId", uid),
    rtdbGet(env, "settings")
  ]);
  const newest = (a, b) => (b.at || 0) - (a.at || 0);
  const titles = new Map(posts.map((p) => [p.id, p.game]));
  const deal = (role) => (d) => ({ id: d.id, role, status: d.status, amount: Number(d.amount) || 0, commission: Number(d.commission) || 0, at: d.createdAt || 0, game: titles.get(d.postId) || "", chatId: d.chatId || null });
  const request = (kind) => (x) => ({ id: x.id, kind, status: x.status, amount: Number(x.amount) || 0, at: x.createdAt || x.at || 0 });
  return json({
    ok: true,
    refCode: code,
    referral: { enabled: settings?.referralEnabled === true, reward: Number(settings?.referralReward) || 0, trigger: settings?.referralTrigger || "first_deal", minDeal: Number(settings?.referralMinDeal) || 0 },
    profileViews: Number(user.profileViews) || 0,
    balance: Number(user.balance) || 0,
    followers: Number(user.followers) || 0,
    ratingAvg: Number(user.ratingAvg) || 0,
    ratingCount: Number(user.ratingCount) || 0,
    posts: posts.filter((p) => p.status !== "deleted").map((p) => ({ id: p.id, game: p.game || "", price: Number(p.price) || 0, status: p.status, views: Number(p.views) || 0, likes: Number(p.likes) || 0, at: p.createdAt || 0 })).sort(newest),
    deals: [...bought.map(deal("buyer")), ...sold.map(deal("seller"))].sort(newest),
    ledger: Object.values(ledger || {}).map((t) => ({ type: t.type, amount: Number(t.amount) || 0, at: t.at || 0, balanceAfter: Number(t.balanceAfter) || 0 })).sort(newest).slice(0, 500),
    requests: [...deposits.map(request("deposit")), ...withdrawals.map(request("withdraw"))].sort(newest).slice(0, 100),
    referrals: Object.values(referrals || {}).map((r) => ({ name: r.name || "مستخدم", at: r.at || 0, status: r.status, reward: Number(r.reward) || 0 })).sort(newest),
    chats: Object.keys(chats || {}).length,
    ratings: Object.values(ratings || {}).map((r) => ({ rating: r.rating, comment: r.comment || "", at: r.at || 0 })).sort(newest).slice(0, 20)
  }, 200, cors);
}

async function handleTrackProfile(ctx) {
  const { env, uid, request, cors } = ctx;
  const { targetUid } = await request.json().catch(() => ({}));
  if (!isId(targetUid)) throw new HttpError(400, "invalid_uid");
  if (targetUid === uid) return json({ ok: true, skipped: true }, 200, cors);
  await rateLimit(env, uid, "general");
  if (!(await rtdbGet(env, `users/${targetUid}/createdAt`))) throw new HttpError(404, "user_not_found");
  const now = Date.now();
  const seen = await etagTransaction(env, `profile_views/${targetUid}/${uid}`, (cur) => cur && now - cur < 6 * 3600000 ? { write: false } : { write: true, value: now });
  if (seen.ok) await etagTransaction(env, `users/${targetUid}/profileViews`, (cur) => ({ write: true, value: (Number(cur) || 0) + 1 }));
  return json({ ok: true }, 200, cors);
}

// ═══ USER ENDPOINTS ═══
async function handleUserCreate(ctx) {
  const { env, uid, user, request, cors, requestId } = ctx;
  await rateLimit(env, uid, "general");
  const existing = await rtdbGet(env, `users/${uid}`);
  if (existing) {
    await rtdbPatch(env, "", { [`users/${uid}/lastSeen`]: Date.now(), [`users/${uid}/deviceInfo`]: (request.headers.get("User-Agent") || "").slice(0, 120) });
    const pubExists = await rtdbGet(env, `public_profiles/${uid}`);
    if (!pubExists) await syncPublicProfile(env, uid, existing);
    return json({ ok: true, existed: true, profile: buildPublicFromUser(existing) }, 200, cors);
  }
  const baseName = String(user.displayName || (user.email ? user.email.split("@")[0] : "مستخدم")).slice(0, 60);
  const now = Date.now();
  const refCode = newRefCode();
  const newUser = { name: baseName, createdAt: now, lastSeen: now, deviceInfo: (request.headers.get("User-Agent") || "").slice(0, 120), refCode };
  if (user.email) newUser.email = String(user.email).slice(0, 200);
  const privDefaults = { balance: 0, isPro: false, proUntil: 0, verified: false, kycStatus: null, suspended: false, strikes: 0, completedDeals: 0, ratingAvg: 0, ratingCount: 0, followers: 0 };
  await rtdbPatch(env, "", { [`users/${uid}`]: { ...newUser, ...privDefaults } });
  await syncPublicProfile(env, uid, { ...newUser, ...privDefaults });
  await audit(env, uid, "user_create", `name=${baseName}`, requestId);
  const { ref } = await request.json().catch(() => ({}));
  await ensureRefCode(env, uid).catch((e) => console.error("[referral] code", e));
  await attachReferral(env, uid, baseName, ref).catch((e) => console.error("[referral] attach", e));
  return json({ ok: true, existed: false, profile: buildPublicFromUser({ ...newUser, ...privDefaults }) }, 200, cors);
}

async function handleUserUpdate(ctx) {
  const { env, uid, request, cors, requestId } = ctx;
  await rateLimit(env, uid, "general");
  const body = await request.json().catch(() => ({}));
  const updates = {};
  const publicPatch = {};
  if (body.name !== undefined) {
    if (typeof body.name !== "string") throw new HttpError(400, "invalid_name");
    const name = body.name.trim();
    if (name.length < 2 || name.length > 60) throw new HttpError(400, "invalid_name");
    updates[`users/${uid}/name`] = name;
    publicPatch.name = name;
  }
  if (body.bio !== undefined) {
    if (body.bio !== null && typeof body.bio !== "string") throw new HttpError(400, "invalid_bio");
    const bio = body.bio === null ? null : body.bio.trim().slice(0, 300);
    updates[`users/${uid}/bio`] = bio;
    publicPatch.bio = bio;
  }
  if (body.photo !== undefined) {
    if (body.photo !== null && !isSafeUrl(body.photo)) throw new HttpError(400, "invalid_photo");
    updates[`users/${uid}/photo`] = body.photo;
    publicPatch.photo = body.photo;
  }
  if (Object.keys(updates).length === 0) throw new HttpError(400, "no_valid_fields");
  updates[`users/${uid}/lastSeen`] = Date.now();
  updates[`users/${uid}/deviceInfo`] = (request.headers.get("User-Agent") || "").slice(0, 120);
  const user = await rtdbGet(env, `users/${uid}`);
  if (!user) throw new HttpError(404, "user_not_found");
  if (user.suspended) throw new HttpError(403, "account_suspended");
  await rtdbPatch(env, "", updates);
  if (Object.keys(publicPatch).length > 0) await writePublicProfile(env, uid, publicPatch);
  await audit(env, uid, "user_update", JSON.stringify(Object.keys(publicPatch)), requestId);
  return json({ ok: true, updated: Object.keys(publicPatch) }, 200, cors);
}

async function handleUserTouch(ctx) {
  const { env, uid, request, cors } = ctx;
  await rateLimit(env, uid, "user_touch");
  const exists = await rtdbGet(env, `users/${uid}/createdAt`);
  if (!exists) return json({ ok: true, skipped: true }, 200, cors);
  await rtdbPatch(env, "", { [`users/${uid}/lastSeen`]: Date.now(), [`users/${uid}/deviceInfo`]: (request.headers.get("User-Agent") || "").slice(0, 120) });
  return json({ ok: true }, 200, cors);
}

// ═══ DEALS ═══
async function handleBuy(ctx) {
  const { env, uid, request, cors, requestId } = ctx;
  const idemKey = request.headers.get("X-Idempotency-Key") || "";
  if (!isId(idemKey)) throw new HttpError(400, "missing_idempotency_key");
  const body = await request.json().catch(() => ({}));
  const postId = body.postId;
  if (!isId(postId)) throw new HttpError(400, "invalid_post_id");
  await rateLimit(env, uid, "buy");
  const userRecord = await rtdbGet(env, `users/${uid}`);
  if (!userRecord) throw new HttpError(404, "user_not_found");
  if (userRecord.suspended) throw new HttpError(403, "account_suspended");
  const { result } = await withIdempotency(env, `buy_${idemKey}`, async () => {
    const post = await rtdbGet(env, `posts/${postId}`);
    if (!post || post.status !== "active") throw new HttpError(400, "post_unavailable");
    if (post.sellerId === uid) throw new HttpError(400, "cannot_buy_own_post");
    if (await rtdbGet(env, `users/${post.sellerId}/suspended`)) throw new HttpError(400, "seller_suspended");
    const amount = Number(post.price);
    if (Number(body.price) !== amount) throw new HttpError(409, "price_changed");
    if (!isPosInt(amount) || amount < 100) throw new HttpError(500, "invalid_post_price");
    const settings = (await rtdbGet(env, "settings")) || {};
    const commissionPct = Number(settings.commission ?? 5);
    const commission = Math.floor(amount * commissionPct / 100);
    const dealId = crypto.randomUUID();
    const chatId = crypto.randomUUID();
    const now = Date.now();
    let postClaimed = false, balanceDeducted = false, writing = false;
    try {
      const postClaim = await etagTransaction(env, `posts/${postId}`, (cur) => {
        if (!cur || cur.status !== "active" || Number(cur.price) !== amount) return { write: false };
        return { write: true, value: { ...cur, status: "sold", buyerId: uid, soldAt: now } };
      });
      if (!postClaim.ok) throw new HttpError(400, "post_unavailable");
      postClaimed = true;
      const balClaim = await etagTransaction(env, `users/${uid}/balance`, (cur) => {
        const b = Number(cur) || 0;
        if (b < amount) return { write: false };
        return { write: true, value: b - amount };
      });
      if (!balClaim.ok) throw new HttpError(400, "insufficient_balance");
      balanceDeducted = true;
      const updates = {
        [`deals/${dealId}`]: { postId, buyerId: uid, sellerId: post.sellerId, chatId, amount, commission, status: "held", createdAt: now },
        [`chats/${chatId}`]: { buyerId: uid, sellerId: post.sellerId, postId, dealId, dealStatus: "held", frozen: false, closed: false, adminRead: false, createdAt: now },
        [`user_chats/${uid}/${chatId}`]: { postId, dealId, otherId: post.sellerId, otherName: post.sellerName || "", lastAt: now, unread: 0 },
        [`user_chats/${post.sellerId}/${chatId}`]: { postId, dealId, otherId: uid, otherName: userRecord.name || "", lastAt: now, unread: 0 },
        [`ledger/${uid}/${crypto.randomUUID()}`]: { type: "purchase_hold", amount: -amount, balanceBefore: balClaim.value + amount, balanceAfter: balClaim.value, refId: dealId, idempotencyKey: idemKey, at: now, actor: "worker" },
        [`audit_logs/${crypto.randomUUID()}`]: { action: "buy", actor: uid, detail: `post=${postId} amount=${amount}`, at: now, requestId }
      };
      writing = true;
      await rtdbPatch(env, "", updates);
      /* الصفقة حُفظت: فشل الرسالة أو الإشعار لا يُرجع المال ولا يعيد الإعلان */
      try {
        await systemMsg(env, chatId, `تم حجز ${amount} ج. المشتري: ${userRecord.name || "مشتري"} • البائع: ${post.sellerName || "بائع"}.`);
        await notify(env, post.sellerId, "صفقة جديدة", `تم حجز ${amount} ج. تواصل مع المشتري داخل الدردشة.`, { chatId });
      } catch (e) { console.error(`[${requestId}] buy post-steps`, e); }
      return { dealId, chatId, amount, status: "held" };
    } catch (e) {
      if (writing && !(await confirmedMissing(env, `deals/${dealId}`))) { console.error(`[${requestId}] CHECK_MANUALLY deal=${dealId}`); throw e; }
      if (balanceDeducted) await etagTransaction(env, `users/${uid}/balance`, (cur) => ({ write: true, value: (Number(cur) || 0) + amount })).catch(() => { });
      if (postClaimed) await etagTransaction(env, `posts/${postId}`, (cur) => cur && cur.buyerId === uid ? { write: true, value: { ...cur, status: "active", buyerId: null, soldAt: null } } : { write: false }).catch(() => { });
      throw e;
    }
  });
  return json({ ok: true, ...result }, 200, cors);
}

async function handleChatOpen(ctx) {
  const { env, uid, request, cors, requestId } = ctx;
  const { postId } = await request.json().catch(() => ({}));
  if (!isId(postId)) throw new HttpError(400, "invalid_post_id");
  await rateLimit(env, uid, "general");
  const post = await rtdbGet(env, `posts/${postId}`);
  if (!post || post.status !== "active") throw new HttpError(400, "post_unavailable");
  if (post.sellerId === uid) throw new HttpError(400, "cannot_chat_self");
  const userChats = (await rtdbGet(env, `user_chats/${uid}`)) || {};
  for (const [cid, c] of Object.entries(userChats)) { if (c.otherId === post.sellerId && c.postId === postId) return json({ ok: true, chatId: cid }, 200, cors); }
  const chatId = crypto.randomUUID();
  const now = Date.now();
  const user = (await rtdbGet(env, `users/${uid}`)) || {};
  await rtdbPatch(env, "", {
    [`chats/${chatId}`]: { buyerId: uid, sellerId: post.sellerId, postId, dealId: null, dealStatus: "pre", frozen: false, closed: false, adminRead: false, createdAt: now },
    [`user_chats/${uid}/${chatId}`]: { postId, otherId: post.sellerId, otherName: post.sellerName || "", lastAt: now, unread: 0, dealId: null },
    [`user_chats/${post.sellerId}/${chatId}`]: { postId, otherId: uid, otherName: user.name || "", lastAt: now, unread: 0, dealId: null }
  });
  await audit(env, uid, "chat_open", `post=${postId} chat=${chatId}`, requestId);
  return json({ ok: true, chatId }, 200, cors);
}

async function handleTransferSent(ctx) {
  const { env, uid, request, cors, requestId } = ctx;
  const { chatId, packet } = await request.json().catch(() => ({}));
  if (!isId(chatId)) throw new HttpError(400, "invalid_chat_id");
  if (typeof packet !== "string" || !packet.startsWith("DMNENC1:") || packet.length > 4000) throw new HttpError(400, "no_encrypted_data");
  await rateLimit(env, uid, "transfer_sent");
  const chat = await rtdbGet(env, `chats/${chatId}`);
  if (!chat) throw new HttpError(404, "chat_not_found");
  if (chat.sellerId !== uid) throw new HttpError(403, "not_seller");
  if (chat.closed) throw new HttpError(400, "chat_closed");
  if (chat.frozen) throw new HttpError(400, "chat_frozen");
  if (!chat.dealId) throw new HttpError(400, "no_deal");
  const deal = await rtdbGet(env, `deals/${chat.dealId}`);
  if (!deal) throw new HttpError(404, "deal_not_found");
  if (deal.status !== "held") throw new HttpError(400, "invalid_state");
  const now = Date.now();
  await rtdbPut(env, `handovers/${chat.dealId}`, { packet, at: now });
  const claimed = await claimDeal(env, chat.dealId, (d) => d.status === "held" ? { status: "delivered", deliveredAt: now } : null);
  if (!claimed) throw new HttpError(409, "state_conflict");
  await rtdbPatch(env, "", { [`chats/${chatId}/dealStatus`]: "delivered", [`chats/${chatId}/messages/${crypto.randomUUID()}`]: { type: "text", senderId: uid, text: "DMNENC1:@server", at: now } });
  await systemMsg(env, chatId, "قام البائع بنقل ملكية الحساب (بيانات مشفّرة). افتح الدردشة لفك التشفير.");
  await notify(env, deal.buyerId, "تم نقل الملكية", "افتح الدردشة، فك التشفير محلياً، وتحقّق من الحساب قبل تأكيد الاستلام.", { chatId: chatId });
  await audit(env, uid, "transfer_sent", `deal=${chat.dealId} chat=${chatId}`, requestId);
  return json({ ok: true, status: "delivered" }, 200, cors);
}

async function handleTransferAck(ctx) {
  const { env, uid, request, cors, requestId } = ctx;
  const { chatId } = await request.json().catch(() => ({}));
  if (!isId(chatId)) throw new HttpError(400, "invalid_chat_id");
  await rateLimit(env, uid, "transfer_ack");
  const chat = await rtdbGet(env, `chats/${chatId}`);
  if (!chat) throw new HttpError(404, "chat_not_found");
  if (chat.buyerId !== uid) throw new HttpError(403, "not_buyer");
  if (!chat.dealId) throw new HttpError(400, "no_deal");
  const deal = await rtdbGet(env, `deals/${chat.dealId}`);
  if (!deal) throw new HttpError(404, "deal_not_found");
  const now = Date.now();
  const first = !!(await claimDeal(env, chat.dealId, (d) => d.status === "delivered" && !d.transferOpenedAt ? { transferOpenedAt: now } : null));
  const fresh = await rtdbGet(env, `deals/${chat.dealId}`);
  if (!fresh?.transferOpenedAt || !["delivered", "completed", "disputed"].includes(fresh.status)) throw new HttpError(400, "invalid_state");
  const handover = await rtdbGet(env, `handovers/${chat.dealId}`);
  if (!handover?.packet) throw new HttpError(404, "no_handover");
  if (first) {
    await systemMsg(env, chatId, "فتح المشتري البيانات. لديه 48 ساعة لتأكيد الاستلام أو فتح نزاع قبل التحويل التلقائي للبائع.");
    await notify(env, deal.sellerId, "فتح المشتري البيانات", "لدى المشتري 48 ساعة لتأكيد الاستلام.", { chatId: chatId });
    await audit(env, uid, "transfer_ack", `deal=${chat.dealId}`, requestId);
  }
  return json({ ok: true, openedAt: fresh.transferOpenedAt, packet: handover.packet }, 200, cors);
}

async function handleConfirmReceipt(ctx) {
  const { env, uid, request, cors, requestId } = ctx;
  const { chatId } = await request.json().catch(() => ({}));
  if (!isId(chatId)) throw new HttpError(400, "invalid_chat_id");
  await rateLimit(env, uid, "confirm_receipt");
  const chat = await rtdbGet(env, `chats/${chatId}`);
  if (!chat) throw new HttpError(404, "chat_not_found");
  if (chat.buyerId !== uid) throw new HttpError(403, "not_buyer");
  if (!chat.dealId) throw new HttpError(400, "no_deal");
  const deal = await rtdbGet(env, `deals/${chat.dealId}`);
  if (!deal) throw new HttpError(404, "deal_not_found");
  if (deal.status === "completed" && deal.completedAt) return json({ ok: true, status: "completed" }, 200, cors);
  if (deal.status !== "delivered") throw new HttpError(400, "invalid_state");
  const now = Date.now();
  const claimed = await claimDeal(env, chat.dealId, (d) => d.status === "delivered" ? { status: "completed" } : null);
  if (!claimed) throw new HttpError(409, "state_conflict");
  const amount = Number(claimed.amount) || 0;
  const commission = Number(claimed.commission) || 0;
  const net = amount - commission;
  const sellerBal = await etagTransaction(env, `users/${deal.sellerId}/balance`, (cur) => ({ write: true, value: (Number(cur) || 0) + net }));
  const cd = await etagTransaction(env, `users/${deal.sellerId}/completedDeals`, (cur) => ({ write: true, value: (Number(cur) || 0) + 1 }));
  await writePublicProfile(env, deal.sellerId, { completedDeals: Number(cd.value) || 0 });
  await rtdbPatch(env, "", {
    [`deals/${chat.dealId}/completedAt`]: now,
    [`chats/${chatId}/dealStatus`]: "completed",
    [`chats/${chatId}/closed`]: true,
    [`ledger/${deal.sellerId}/${crypto.randomUUID()}`]: { type: "deal_completed", amount: net, balanceBefore: sellerBal.value - net, balanceAfter: sellerBal.value, refId: chat.dealId, at: now, actor: "worker" },
    [`audit_logs/${crypto.randomUUID()}`]: { action: "confirm_receipt", actor: uid, detail: `deal=${chat.dealId} net=${net}`, at: now, requestId }
  });
  await systemMsg(env, chatId, `أكد المشتري الاستلام. تم تحويل ${net} ج للبائع (بعد عمولة ${commission} ج).`);
  await notify(env, deal.sellerId, "تم تأكيد الاستلام", `تم إضافة ${net} ج إلى رصيدك.`, { chatId: chatId });
  await notify(env, deal.buyerId, "شكراً", "لا تنسَ تقييم البائع.", { chatId: chatId });
  await payDealReferrals(env, deal);
  return json({ ok: true, status: "completed" }, 200, cors);
}

async function handleCancelDeal(ctx) {
  const { env, uid, request, cors, requestId } = ctx;
  const { chatId } = await request.json().catch(() => ({}));
  if (!isId(chatId)) throw new HttpError(400, "invalid_chat_id");
  await rateLimit(env, uid, "cancel_deal");
  const chat = await rtdbGet(env, `chats/${chatId}`);
  if (!chat) throw new HttpError(404, "chat_not_found");
  if (chat.buyerId !== uid) throw new HttpError(403, "not_buyer");
  if (!chat.dealId) throw new HttpError(400, "no_deal");
  const deal = await rtdbGet(env, `deals/${chat.dealId}`);
  if (!deal) throw new HttpError(404, "deal_not_found");
  if (deal.status === "cancelled" && deal.cancelledAt) return json({ ok: true, status: "cancelled" }, 200, cors);
  if (!["held", "delivered"].includes(deal.status)) throw new HttpError(400, "invalid_state");
  if (deal.transferOpenedAt) throw new HttpError(400, "already_acked");
  const now = Date.now();
  const claimed = await claimDeal(env, chat.dealId, (d) => ["held", "delivered"].includes(d.status) && !d.transferOpenedAt ? { status: "cancelled" } : null);
  if (!claimed) throw new HttpError(409, "state_conflict");
  const amount = Number(claimed.amount) || 0;
  const bal = await etagTransaction(env, `users/${deal.buyerId}/balance`, cur => ({ write: true, value: (Number(cur) || 0) + amount }));
  const updates = {
    [`deals/${chat.dealId}/cancelledAt`]: now,
    [`deals/${chat.dealId}/cancelledBy`]: uid,
    [`chats/${chatId}/dealStatus`]: "cancelled",
    [`chats/${chatId}/closed`]: true,
    [`ledger/${deal.buyerId}/${crypto.randomUUID()}`]: { type: "deal_cancelled_refund", amount, balanceBefore: bal.value - amount, balanceAfter: bal.value, refId: chat.dealId, at: now, actor: "worker" },
    [`audit_logs/${crypto.randomUUID()}`]: { action: "cancel_deal", actor: uid, detail: `deal=${chat.dealId} amount=${amount}`, at: now, requestId }
  };
  if (deal.postId) {
    const post = await rtdbGet(env, `posts/${deal.postId}`);
    if (post && post.buyerId === deal.buyerId) {
      updates[`posts/${deal.postId}/status`] = "active";
      updates[`posts/${deal.postId}/buyerId`] = null;
      updates[`posts/${deal.postId}/soldAt`] = null;
    }
  }
  try {
    await rtdbPatch(env, "", updates);
  } catch (err) {
    try { await etagTransaction(env, `users/${deal.buyerId}/balance`, cur => ({ write: true, value: (Number(cur) || 0) - amount })); } catch (_) { }
    throw err;
  }
  await systemMsg(env, chatId, `ألغى المشتري الصفقة وتم إرجاع ${amount} ج إلى رصيده.`);
  await notify(env, deal.sellerId, "تم إلغاء الصفقة", "ألغى المشتري المعاملة قبل فتح البيانات.", { chatId: chatId });
  return json({ ok: true, status: "cancelled" }, 200, cors);
}

async function handleDealPriceUpdate(ctx) {
  const { env, uid, request, cors, requestId } = ctx;
  const body = await request.json().catch(() => ({}));
  const { chatId } = body;
  const nextAmount = Number(body.amount);
  if (!isId(chatId)) throw new HttpError(400, "invalid_chat_id");
  if (!isPosInt(nextAmount) || nextAmount < 100 || nextAmount > 100000000) throw new HttpError(400, "invalid_amount");
  await rateLimit(env, uid, "deal_price_update");
  const chat = await rtdbGet(env, `chats/${chatId}`);
  if (!chat) throw new HttpError(404, "chat_not_found");
  if (chat.buyerId !== uid && chat.sellerId !== uid) throw new HttpError(403, "not_party");
  if (chat.closed || chat.frozen) throw new HttpError(400, "invalid_state");
  if (!chat.dealId) throw new HttpError(400, "no_deal");
  const deal = await rtdbGet(env, `deals/${chat.dealId}`);
  if (!deal) throw new HttpError(404, "deal_not_found");
  if (!["held", "delivered"].includes(deal.status)) throw new HttpError(400, "invalid_state");
  if (deal.transferOpenedAt) throw new HttpError(400, "already_acked");
  const prevAmount = Number(deal.amount) || 0;
  const diff = nextAmount - prevAmount;
  if (diff === 0) return json({ ok: true, amount: nextAmount, unchanged: true }, 200, cors);
  const msgs = Object.entries((await rtdbGet(env, `chats/${chatId}/messages`)) || {}).filter(([, m]) => m && String(m.text).startsWith("DMNOFFER1:"));
  const other = uid === chat.buyerId ? chat.sellerId : chat.buyerId;
  const last = msgs.filter(([, m]) => m.senderId === other).sort((x, y) => y[1].at - x[1].at)[0];
  if (!last || last[1].text !== `DMNOFFER1:${nextAmount}` || deal.usedOffers?.[last[0]]) throw new HttpError(403, "no_matching_offer");
  const now = Date.now();
  const settings = (await rtdbGet(env, "settings")) || {};
  const commission = Math.floor(nextAmount * Number(settings.commission ?? 5) / 100);
  const adjust = (delta) => etagTransaction(env, `users/${deal.buyerId}/balance`, (cur) => {
    const value = (Number(cur) || 0) + delta;
    return value < 0 ? { write: false } : { write: true, value };
  });
  let bal;
  if (diff > 0) { bal = await adjust(-diff); if (!bal.ok) throw new HttpError(400, "insufficient_balance"); }
  const usedOffers = { ...(deal.usedOffers || {}), ...Object.fromEntries(msgs.map(([id]) => [id, true])) };
  const claimed = await claimDeal(env, chat.dealId, (d) => ["held", "delivered"].includes(d.status) && !d.transferOpenedAt && Number(d.amount) === prevAmount && !d.usedOffers?.[last[0]]
    ? { amount: nextAmount, commission, priceUpdatedAt: now, usedOffers } : null);
  if (!claimed) { if (diff > 0) await adjust(diff); throw new HttpError(409, "state_conflict"); }
  if (diff < 0) bal = await adjust(-diff);
  await rtdbPatch(env, "", {
    [`ledger/${deal.buyerId}/${crypto.randomUUID()}`]: { type: diff > 0 ? "deal_price_hold" : "deal_price_refund", amount: -diff, balanceBefore: bal.value + diff, balanceAfter: bal.value, refId: chat.dealId, at: now, actor: uid },
    [`audit_logs/${crypto.randomUUID()}`]: { action: "deal_price_update", actor: uid, detail: `deal=${chat.dealId} ${prevAmount}->${nextAmount}`, at: now, requestId }
  });
  await systemMsg(env, chatId, `تم تعديل مبلغ الصفقة من ${prevAmount} ج إلى ${nextAmount} ج.`);
  return json({ ok: true, amount: nextAmount }, 200, cors);
}

async function handleDispute(ctx) {
  const { env, uid, request, cors, requestId } = ctx;
  const body = await request.json().catch(() => ({}));
  const { chatId, reason } = body;
  const evidence = Array.isArray(body.evidence) ? body.evidence.slice(0, 6) : [];
  if (!isId(chatId)) throw new HttpError(400, "invalid_chat_id");
  if (typeof reason !== "string" || reason.length < 5 || reason.length > 1000) throw new HttpError(400, "invalid_reason");
  for (const url of evidence) if (!new RegExp(`^private:${uid}/m_[A-Za-z0-9-]+$`).test(url)) throw new HttpError(400, "invalid_evidence_url");
  await rateLimit(env, uid, "dispute");
  const chat = await rtdbGet(env, `chats/${chatId}`);
  if (!chat) throw new HttpError(404, "chat_not_found");
  if (chat.buyerId !== uid && chat.sellerId !== uid) throw new HttpError(403, "not_party");
  if (!chat.dealId) throw new HttpError(400, "no_deal");
  const deal = await rtdbGet(env, `deals/${chat.dealId}`);
  if (!deal) throw new HttpError(404, "deal_not_found");
  if (!["held", "delivered"].includes(deal.status)) throw new HttpError(400, "invalid_state");
  const now = Date.now();
  const claim = await etagTransaction(env, `deals/${chat.dealId}/status`, cur => ["held", "delivered"].includes(cur) ? { write: true, value: "disputed" } : { write: false });
  if (!claim.ok) throw new HttpError(409, "state_conflict");
  const disputeId = crypto.randomUUID();
  await rtdbPatch(env, "", {
    [`disputes/${disputeId}`]: { dealId: chat.dealId, chatId, buyerId: deal.buyerId, sellerId: deal.sellerId, raisedBy: uid, raisedByRole: uid === deal.buyerId ? "buyer" : "seller", reason: reason.slice(0, 1000), evidence, amount: deal.amount, status: "open", at: now },
    [`deals/${chat.dealId}/disputeId`]: disputeId,
    [`deals/${chat.dealId}/disputedAt`]: now,
    [`chats/${chatId}/frozen`]: true,
    [`chats/${chatId}/dealStatus`]: "disputed"
  });
  await systemMsg(env, chatId, "تم فتح نزاع. الدعم سيراجع الأدلة. الدردشة مجمّدة مؤقتاً.");
  await notify(env, deal.buyerId, "نزاع مفتوح", "سيتم مراجعة النزاع من قبل الإدارة.", { chatId: chatId });
  await notify(env, deal.sellerId, "نزاع مفتوح", "سيتم مراجعة النزاع من قبل الإدارة.", { chatId: chatId });
  await audit(env, uid, "dispute_opened", `dispute=${disputeId} deal=${chat.dealId}`, requestId);
  const notifyAdmins = (env.NOTIFY_ADMIN_UIDS || "").split(",").map(s => s.trim()).filter(Boolean);
  for (const aid of notifyAdmins) await notify(env, aid, "نزاع جديد", `dispute=${disputeId.slice(0, 8)} amount=${deal.amount}`);
  return json({ ok: true, disputeId, status: "disputed" }, 200, cors);
}

async function handleDisputeDecide(ctx) {
  const { env, uid, role, request, cors, requestId } = ctx;
  if (!role || !["owner", "super_admin"].includes(role)) throw new HttpError(403, "forbidden");
  await rateLimit(env, uid, "admin_adjust");
  const body = await request.json().catch(() => ({}));
  const { disputeId, decision } = body;
  if (!isId(disputeId)) throw new HttpError(400, "invalid_dispute_id");
  if (!["refund_buyer", "pay_seller", "split"].includes(decision)) throw new HttpError(400, "invalid_decision");
  const dispute = await rtdbGet(env, `disputes/${disputeId}`);
  if (!dispute) throw new HttpError(404, "dispute_not_found");
  if (dispute.status !== "open") throw new HttpError(409, "dispute_closed");
  const deal = await rtdbGet(env, `deals/${dispute.dealId}`);
  if (!deal) throw new HttpError(404, "deal_not_found");
  if (deal.status !== "disputed") throw new HttpError(400, "invalid_state");
  deal.id = dispute.dealId;
  const amount = Number(deal.amount) || 0;
  const commission = Number(deal.commission) || 0;
  if (decision === "split") { const s = Number(body.splitAmount); if (!isPosInt(s) || s >= amount) throw new HttpError(400, "invalid_split_amount"); }
  const now = Date.now();
  const updates = {};
  const ledgerOps = [];
  let dealNewStatus = "completed";
  if (decision === "refund_buyer") { dealNewStatus = "refunded"; ledgerOps.push({ uid: deal.buyerId, amount, type: "dispute_refund", refId: deal.id }); }
  else if (decision === "pay_seller") { dealNewStatus = "completed"; ledgerOps.push({ uid: deal.sellerId, amount: amount - commission, type: "dispute_settle_seller", refId: deal.id }); }
  else {
    const splitAmount = Number(body.splitAmount);
    const sellerNet = amount - splitAmount - Math.floor(commission * (amount - splitAmount) / amount);
    if (sellerNet < 0) throw new HttpError(500, "invalid_split_calc");
    ledgerOps.push({ uid: deal.buyerId, amount: splitAmount, type: "dispute_split_buyer", refId: deal.id });
    ledgerOps.push({ uid: deal.sellerId, amount: sellerNet, type: "dispute_split_seller", refId: deal.id });
  }
  const claim = await etagTransaction(env, `deals/${deal.id}/status`, cur => cur === "disputed" ? { write: true, value: dealNewStatus } : { write: false });
  if (!claim.ok) throw new HttpError(409, "dispute_closed");
  for (const op of ledgerOps) {
    const balRes = await etagTransaction(env, `users/${op.uid}/balance`, cur => ({ write: true, value: (Number(cur) || 0) + op.amount }));
    updates[`ledger/${op.uid}/${crypto.randomUUID()}`] = { type: op.type, amount: op.amount, balanceBefore: balRes.value - op.amount, balanceAfter: balRes.value, refId: deal.id, at: now, actor: uid };
  }
  updates[`deals/${deal.id}/status`] = dealNewStatus;
  updates[`deals/${deal.id}/resolvedAt`] = now;
  updates[`disputes/${disputeId}/status`] = "closed";
  updates[`disputes/${disputeId}/decision`] = decision;
  updates[`disputes/${disputeId}/decidedAt`] = now;
  updates[`disputes/${disputeId}/decidedBy`] = uid;
  updates[`disputes/${disputeId}/splitAmount`] = body.splitAmount || null;
  if (dispute.chatId) { updates[`chats/${dispute.chatId}/frozen`] = false; updates[`chats/${dispute.chatId}/closed`] = true; updates[`chats/${dispute.chatId}/dealStatus`] = dealNewStatus; }
  updates[`audit_logs/${crypto.randomUUID()}`] = { action: "dispute_decide", actor: uid, detail: `dispute=${disputeId} decision=${decision}`, at: now, requestId };
  await rtdbPatch(env, "", updates);
  if (decision === "pay_seller") await payDealReferrals(env, deal);
  if (dispute.chatId) await systemMsg(env, dispute.chatId, `قرار الإدارة: ${decision}.`);
  await notify(env, deal.buyerId, "تم حل النزاع", `القرار: ${decision}`, { chatId: dispute.chatId || null });
  await notify(env, deal.sellerId, "تم حل النزاع", `القرار: ${decision}`, { chatId: dispute.chatId || null });
  return json({ ok: true, decision, status: dealNewStatus }, 200, cors);
}

// ═══ WALLET ═══
async function handleDepositRequest(ctx) {
  const { env, uid, request, cors, requestId } = ctx;
  const body = await request.json().catch(() => ({}));
  const { methodId, accountNumber, amount, receiptUrl } = body;
  if (!isId(methodId)) throw new HttpError(400, "invalid_method");
  if (typeof accountNumber !== "string" || accountNumber.length < 3 || accountNumber.length > 40) throw new HttpError(400, "invalid_account");
  if (!isPosInt(amount) || amount < 100) throw new HttpError(400, "invalid_amount");
  const own = new RegExp(`^private:${uid}/(r_[A-Za-z0-9-]+)$`).exec(String(receiptUrl || ""));
  if (!own) throw new HttpError(400, "invalid_receipt_url");
  await rateLimit(env, uid, "deposit");
  const settings = (await rtdbGet(env, "settings")) || {};
  const minDep = Number(settings.minDeposit ?? 100);
  const maxDep = Number(settings.maxDeposit ?? 10000000);
  if (amount < minDep) throw new HttpError(400, "below_min");
  if (amount > maxDep) throw new HttpError(400, "above_max");
  const method = await rtdbGet(env, `payment_methods/${methodId}`);
  if (!method || !method.enabled) throw new HttpError(400, "method_disabled");
  // بصمة محتوى الصورة نفسها وليس رابطها
  const file = await rtdbGet(env, `private_files/${uid}/${own[1]}`);
  if (!file?.data) throw new HttpError(400, "invalid_receipt_url");
  const receiptHash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(file.data)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const depositId = crypto.randomUUID();
  const hashClaim = await etagTransaction(env, `receipt_hashes/${receiptHash}`, (cur) => cur ? { write: false } : { write: true, value: { depositId, uid, at: Date.now() } });
  if (!hashClaim.ok) {
    /* إعادة إرسال نفس الطلب بعد انقطاع الرد: نعيد النتيجة نفسها */
    const prior = hashClaim.value?.uid === uid ? await rtdbGet(env, `deposits/${hashClaim.value.depositId}`) : null;
    if (prior && prior.status === "pending" && prior.amount === amount && prior.methodId === methodId && Date.now() - prior.createdAt < 600000) {
      return json({ ok: true, depositId: hashClaim.value.depositId }, 200, cors);
    }
    throw new HttpError(400, "duplicate_receipt");
  }
  const now = Date.now();
  const user = await rtdbGet(env, `users/${uid}`);
  try {
    await rtdbPatch(env, "", {
      [`deposits/${depositId}`]: { userId: uid, userName: user?.name || "", methodId, methodName: method.name || methodId, accountNumber: accountNumber.slice(0, 40), amount, receiptUrl, receiptHash, status: "pending", createdAt: now }
    });
  } catch (e) {
    if (await confirmedMissing(env, `deposits/${depositId}`)) await rtdbDelete(env, `receipt_hashes/${receiptHash}`).catch(() => { });
    throw e;
  }
  await audit(env, uid, "deposit_request", `deposit=${depositId} amount=${amount}`, requestId).catch(() => { });
  return json({ ok: true, depositId }, 200, cors);
}

async function handleDepositReview(ctx) {
  const { env, uid, role, request, cors, requestId } = ctx;
  if (!role || !["owner", "super_admin", "accountant"].includes(role)) throw new HttpError(403, "forbidden");
  const body = await request.json().catch(() => ({}));
  const { depositId, action } = body;
  if (!isId(depositId)) throw new HttpError(400, "invalid_deposit_id");
  if (!["approve", "reject"].includes(action)) throw new HttpError(400, "invalid_action");
  const deposit = await rtdbGet(env, `deposits/${depositId}`);
  if (!deposit) throw new HttpError(404, "deposit_not_found");
  if (deposit.status !== "pending") throw new HttpError(409, "already_reviewed");
  const now = Date.now();
  if (action === "approve") {
    const claim = await etagTransaction(env, `deposits/${depositId}/status`, cur => cur === "pending" ? { write: true, value: "approved" } : { write: false });
    if (!claim.ok) throw new HttpError(409, "already_reviewed");
    const bal = await etagTransaction(env, `users/${deposit.userId}/balance`, cur => ({ write: true, value: (Number(cur) || 0) + deposit.amount }));
    await rtdbPatch(env, "", {
      [`ledger/${deposit.userId}/${crypto.randomUUID()}`]: { type: "deposit_approved", amount: deposit.amount, balanceBefore: bal.value - deposit.amount, balanceAfter: bal.value, refId: depositId, at: now, actor: uid },
      [`deposits/${depositId}/reviewedAt`]: now,
      [`deposits/${depositId}/reviewedBy`]: uid
    });
    await notify(env, deposit.userId, "تم اعتماد الإيداع", `تمت إضافة ${deposit.amount} ج إلى رصيدك.`);
  } else {
    const claim = await etagTransaction(env, `deposits/${depositId}/status`, cur => cur === "pending" ? { write: true, value: "rejected" } : { write: false });
    if (!claim.ok) throw new HttpError(409, "already_reviewed");
    await rtdbPatch(env, "", { [`deposits/${depositId}/reviewedAt`]: now, [`deposits/${depositId}/reviewedBy`]: uid, [`deposits/${depositId}/reason`]: (body.reason || "").slice(0, 200) });
    await notify(env, deposit.userId, "تم رفض الإيداع", body.reason ? `السبب: ${body.reason.slice(0, 200)}` : "");
  }
  await audit(env, uid, "deposit_review", `deposit=${depositId} action=${action} amount=${deposit.amount}`, requestId);
  return json({ ok: true, status: action === "approve" ? "approved" : "rejected" }, 200, cors);
}

async function handleWithdraw(ctx) {
  const { env, uid, request, cors, requestId } = ctx;
  const body = await request.json().catch(() => ({}));
  const { method, account, accountName, amount } = body;
  if (typeof method !== "string" || method.length < 2 || method.length > 40) throw new HttpError(400, "invalid_method");
  if (typeof account !== "string" || account.length < 3 || account.length > 40) throw new HttpError(400, "invalid_account");
  if (typeof accountName !== "string" || accountName.length < 2 || accountName.length > 60) throw new HttpError(400, "invalid_account_name");
  if (!isPosInt(amount) || amount < 100) throw new HttpError(400, "invalid_amount");
  if (/[<>"'`\\]/.test(account + accountName)) throw new HttpError(400, "invalid_account");
  await rateLimit(env, uid, "withdraw");
  const settings = (await rtdbGet(env, "settings")) || {};
  const minW = Number(settings.minWithdraw ?? 1000);
  const maxW = Number(settings.maxWithdraw ?? 10000000);
  if (amount < minW) throw new HttpError(400, "below_min");
  if (amount > maxW) throw new HttpError(400, "above_max");
  const user = await rtdbGet(env, `users/${uid}`);
  if (!user) throw new HttpError(404, "user_not_found");
  if (user.suspended) throw new HttpError(403, "account_suspended");
  if (settings.requireKycForWithdraw && user.kycStatus !== "approved") throw new HttpError(403, "kyc_required");
  const opId = await operationId(request, uid, ["withdraw", method, account, accountName, amount]);
  const run = async () => {
    const withdrawalId = opId || crypto.randomUUID();
    if (opId && await rtdbGet(env, `withdrawals/${withdrawalId}`)) return { withdrawalId };
    const now = Date.now();
    const balClaim = await etagTransaction(env, `users/${uid}/balance`, cur => {
      const b = Number(cur) || 0;
      if (b < amount) return { write: false };
      return { write: true, value: b - amount };
    });
    if (!balClaim.ok) throw new HttpError(400, "insufficient_balance");
    try {
      await rtdbPatch(env, "", {
        [`withdrawals/${withdrawalId}`]: { userId: uid, userName: user.name || "", method, account, accountName, amount, status: "pending", createdAt: now },
        [`ledger/${uid}/${crypto.randomUUID()}`]: { type: "withdraw_hold", amount: -amount, balanceBefore: balClaim.value + amount, balanceAfter: balClaim.value, refId: withdrawalId, at: now, actor: "worker" }
      });
    } catch (e) {
      if (await confirmedMissing(env, `withdrawals/${withdrawalId}`)) {
        await etagTransaction(env, `users/${uid}/balance`, cur => ({ write: true, value: (Number(cur) || 0) + amount })).catch((x) => console.error(`[${requestId}] REFUND_FAILED wd=${withdrawalId}`, x));
      } else console.error(`[${requestId}] CHECK_MANUALLY wd=${withdrawalId}`);
      throw e;
    }
    await audit(env, uid, "withdraw_request", `wd=${withdrawalId} amount=${amount}`, requestId).catch(() => { });
    return { withdrawalId };
  };
  const result = opId ? (await withIdempotency(env, `wd_${opId}`, run)).result : await run();
  return json({ ok: true, ...result }, 200, cors);
}

async function handleWithdrawReview(ctx) {
  const { env, uid, role, request, cors, requestId } = ctx;
  if (!role || !["owner", "super_admin", "accountant"].includes(role)) throw new HttpError(403, "forbidden");
  const body = await request.json().catch(() => ({}));
  const { withdrawalId, action } = body;
  if (!isId(withdrawalId)) throw new HttpError(400, "invalid_id");
  if (!["approve", "reject"].includes(action)) throw new HttpError(400, "invalid_action");
  const w = await rtdbGet(env, `withdrawals/${withdrawalId}`);
  if (!w) throw new HttpError(404, "not_found");
  if (w.status !== "pending") throw new HttpError(409, "already_reviewed");
  const now = Date.now();
  if (action === "approve") {
    const claim = await etagTransaction(env, `withdrawals/${withdrawalId}/status`, cur => cur === "pending" ? { write: true, value: "approved" } : { write: false });
    if (!claim.ok) throw new HttpError(409, "already_reviewed");
    await rtdbPatch(env, "", { [`withdrawals/${withdrawalId}/reviewedAt`]: now, [`withdrawals/${withdrawalId}/reviewedBy`]: uid });
    await notify(env, w.userId, "تم تنفيذ السحب", `${w.amount} ج`);
  } else {
    const claim = await etagTransaction(env, `withdrawals/${withdrawalId}/status`, cur => cur === "pending" ? { write: true, value: "rejected" } : { write: false });
    if (!claim.ok) throw new HttpError(409, "already_reviewed");
    const bal = await etagTransaction(env, `users/${w.userId}/balance`, cur => ({ write: true, value: (Number(cur) || 0) + w.amount }));
    await rtdbPatch(env, "", {
      [`withdrawals/${withdrawalId}/reviewedAt`]: now,
      [`withdrawals/${withdrawalId}/reviewedBy`]: uid,
      [`withdrawals/${withdrawalId}/reason`]: (body.reason || "").slice(0, 200),
      [`ledger/${w.userId}/${crypto.randomUUID()}`]: { type: "withdraw_refund", amount: w.amount, balanceBefore: bal.value - w.amount, balanceAfter: bal.value, refId: withdrawalId, at: now, actor: uid }
    });
    await notify(env, w.userId, "تم رفض السحب", `تم إرجاع ${w.amount} ج إلى رصيدك.${body.reason ? ` السبب: ${body.reason.slice(0, 200)}` : ""}`);
  }
  await audit(env, uid, "withdraw_review", `wd=${withdrawalId} action=${action} amount=${w.amount}`, requestId);
  return json({ ok: true, status: action === "approve" ? "approved" : "rejected" }, 200, cors);
}

async function handleUpgradePro(ctx) {
  const { env, uid, request, cors, requestId } = ctx;
  await rateLimit(env, uid, "upgrade_pro");
  const user = await rtdbGet(env, `users/${uid}`);
  if (!user) throw new HttpError(404, "user_not_found");
  if (user.suspended) throw new HttpError(403, "account_suspended");
  const settings = (await rtdbGet(env, "settings")) || {};
  const price = Number(settings.proPrice ?? 5000);
  const days = Number(settings.proDurationDays ?? 30);
  if (!isPosInt(price) || !isPosInt(days)) throw new HttpError(500, "bad_pro_settings");
  const opId = await operationId(request, uid, ["upgrade", price, days]);
  const run = async () => {
    const ledgerId = opId ? `pro_${opId}` : crypto.randomUUID();
    if (opId && await rtdbGet(env, `ledger/${uid}/${ledgerId}`)) return { proUntil: Number(await rtdbGet(env, `users/${uid}/proUntil`)) || 0 };
    const now = Date.now();
    const paid = await etagTransaction(env, `users/${uid}/balance`, (cur) => (Number(cur) || 0) >= price ? { write: true, value: Number(cur) - price } : { write: false });
    if (!paid.ok) throw new HttpError(400, "insufficient_balance");
    const before = Number(user.proUntil) || 0;
    let newProUntil = 0;
    try {
      newProUntil = (await etagTransaction(env, `users/${uid}/proUntil`, (cur) => ({ write: true, value: Math.max(Number(cur) || 0, now) + days * 86400000 }))).value;
      await rtdbPatch(env, "", {
        [`users/${uid}/isPro`]: true,
        [`ledger/${uid}/${ledgerId}`]: { type: "pro_purchase", amount: -price, balanceBefore: paid.value + price, balanceAfter: paid.value, at: now, actor: "worker" }
      });
    } catch (e) {
      if (await confirmedMissing(env, `ledger/${uid}/${ledgerId}`)) {
        await etagTransaction(env, `users/${uid}/balance`, (cur) => ({ write: true, value: (Number(cur) || 0) + price })).catch((x) => console.error(`[${requestId}] REFUND_FAILED pro=${ledgerId}`, x));
        if (newProUntil) await etagTransaction(env, `users/${uid}/proUntil`, (cur) => cur === newProUntil ? { write: true, value: before } : { write: false }).catch(() => { });
      } else console.error(`[${requestId}] CHECK_MANUALLY pro=${ledgerId}`);
      throw e;
    }
    /* الدفع تم: فشل الخطوات الثانوية لا يُعيد العملية */
    try {
      await writePublicProfile(env, uid, { proUntil: newProUntil });
      await notify(env, uid, "تم تفعيل VIP", `اشتراكك ساري حتى ${new Date(newProUntil).toLocaleDateString("ar-EG")}.`);
      await audit(env, uid, "upgrade_pro", `price=${price} days=${days}`, requestId);
    } catch (e) { console.error(`[${requestId}] upgrade_pro post-steps`, e); }
    return { proUntil: newProUntil };
  };
  const result = opId ? (await withIdempotency(env, `pro_${opId}`, run)).result : await run();
  return json({ ok: true, ...result }, 200, cors);
}

async function handlePromoRedeem(ctx) {
  const { env, uid, request, cors, requestId } = ctx;
  await rateLimit(env, uid, "promo");
  const { code } = await request.json().catch(() => ({}));
  if (typeof code !== "string" || !PROMO_RE.test(code.toUpperCase())) throw new HttpError(400, "invalid_code");
  const user = await rtdbGet(env, `users/${uid}`);
  if (user && user.suspended) throw new HttpError(403, "account_suspended");
  const promo = await rtdbGet(env, `promo_codes/${code.toUpperCase()}`);
  if (promo && promo.status === "redeemed") throw new HttpError(409, "already_redeemed");
  if (!promo || promo.status !== "active") throw new HttpError(400, "invalid_code");
  if (promo.targetUser && promo.targetUser !== uid) throw new HttpError(403, "not_eligible");
  if (promo.expiresAt && promo.expiresAt < Date.now()) throw new HttpError(400, "expired");
  const claim = await etagTransaction(env, `promo_codes/${code.toUpperCase()}/status`, cur => cur === "active" ? { write: true, value: "redeemed" } : { write: false });
  if (!claim.ok) throw new HttpError(409, "already_redeemed");
  const bal = await etagTransaction(env, `users/${uid}/balance`, cur => ({ write: true, value: (Number(cur) || 0) + promo.amount }));
  const now = Date.now();
  await rtdbPatch(env, "", {
    [`promo_codes/${code.toUpperCase()}/redeemedBy`]: uid, [`promo_codes/${code.toUpperCase()}/redeemedAt`]: now,
    [`ledger/${uid}/${crypto.randomUUID()}`]: { type: "promo_redeem", amount: promo.amount, balanceBefore: bal.value - promo.amount, balanceAfter: bal.value, refId: code.toUpperCase(), at: now, actor: "worker" }
  });
  await notify(env, uid, "تم استبدال الكود", `+${promo.amount} ج`);
  await audit(env, uid, "promo_redeem", `code=${code} amount=${promo.amount}`, requestId);
  return json({ ok: true, amount: promo.amount }, 200, cors);
}

const CHUNK_CHARS = 360000, MAX_CHUNKS = 18, UPLOAD_TTL = 3600000;
const isUploadId = (v) => typeof v === "string" && /^[A-Za-z0-9-]{16,64}$/.test(v);

async function handleUploadChunk(ctx) {
  const { env, uid, request, cors } = ctx;
  await rateLimit(env, uid, "upload_chunk");
  const { uploadId, chunkIndex, total, data } = await request.json().catch(() => ({}));
  if (!isUploadId(uploadId)) throw new HttpError(400, "invalid_upload_id");
  const sessions = (await rtdbGet(env, `upload_sessions/${uid}`)) || {};
  let meta = sessions[uploadId];
  const reply = () => json({ ok: true, url: meta?.url || "", received: Object.keys(meta?.got || {}).map((k) => Number(k.slice(1))) }, 200, cors);
  if (data === undefined) return reply();
  if (!Number.isInteger(total) || total < 1 || total > MAX_CHUNKS || !Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= total ||
      typeof data !== "string" || !data.length || data.length > CHUNK_CHARS || !/^[A-Za-z0-9+/=]+$/.test(data)) throw new HttpError(400, "invalid_chunk");
  if (meta?.url) return reply();
  if (meta && meta.total !== total) throw new HttpError(409, "upload_mismatch");
  const updates = {};
  if (!meta) {
    let open = 0;
    for (const [id, m] of Object.entries(sessions)) {
      if (Date.now() - (m.at || 0) > UPLOAD_TTL) { updates[`upload_sessions/${uid}/${id}`] = null; updates[`upload_parts/${uid}/${id}`] = null; }
      else if (!m.url) open++;
    }
    if (open >= 3) throw new HttpError(429, "rate_limited");
    meta = { total, got: {} };
    updates[`upload_sessions/${uid}/${uploadId}/total`] = total;
  }
  updates[`upload_sessions/${uid}/${uploadId}/at`] = Date.now();
  updates[`upload_sessions/${uid}/${uploadId}/got/c${chunkIndex}`] = true;
  updates[`upload_parts/${uid}/${uploadId}/c${chunkIndex}`] = data;
  await rtdbPatch(env, "", updates);
  meta.got = { ...meta.got, ["c" + chunkIndex]: true };
  return reply();
}

async function cronCleanupUploads(env) {
  const all = (await rtdbGet(env, "upload_sessions")) || {};
  const updates = {};
  for (const [uid, list] of Object.entries(all)) for (const [id, m] of Object.entries(list || {})) {
    if (Date.now() - (m.at || 0) <= UPLOAD_TTL) continue;
    updates[`upload_sessions/${uid}/${id}`] = null;
    updates[`upload_parts/${uid}/${id}`] = null;
  }
  if (Object.keys(updates).length) await rtdbPatch(env, "", updates);
}

async function handleUpload(ctx) {
  const { env, uid, request, cors, requestId } = ctx;
  await rateLimit(env, uid, "upload");
  const body = await request.json().catch(() => ({}));
  let { data, mime } = body;
  let session = null;
  if (body.uploadId !== undefined) {
    if (!isUploadId(body.uploadId) || body.slot !== undefined || body.private !== undefined) throw new HttpError(400, "invalid_upload_id");
    session = `upload_sessions/${uid}/${body.uploadId}`;
    const meta = await rtdbGet(env, session);
    if (meta?.url) return json({ ok: true, url: meta.url }, 200, cors);
    const parts = (await rtdbGet(env, `upload_parts/${uid}/${body.uploadId}`)) || {};
    if (!meta || Object.keys(parts).length !== meta.total) throw new HttpError(409, "upload_incomplete");
    data = Array.from({ length: meta.total }, (_, i) => parts["c" + i] || "").join("");
  }
  if (typeof data !== "string" || !data.length) throw new HttpError(400, "empty_upload");
  if (!["image/jpeg", "image/png", "image/webp"].includes(mime)) throw new HttpError(400, "invalid_mime");
  let bytes;
  try { bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0)); } catch { throw new HttpError(400, "invalid_base64"); }
  if (bytes.length > 5 * 1024 * 1024) throw new HttpError(413, "upload_too_large");
  if (bytes.length < 100) throw new HttpError(400, "too_small");
  const b = bytes[0], b1 = bytes[1], b2 = bytes[2], b3 = bytes[3];
  const isJpg = b === 0xFF && b1 === 0xD8 && b2 === 0xFF;
  const isPng = b === 0x89 && b1 === 0x50 && b2 === 0x4E && b3 === 0x47;
  const isWebp = b === 0x52 && b1 === 0x49 && b2 === 0x46 && b3 === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
  const valid = (mime === "image/jpeg" && isJpg) || (mime === "image/png" && isPng) || (mime === "image/webp" && isWebp);
  if (!valid) throw new HttpError(400, "mime_mismatch");
  if (body.slot !== undefined) {
    // صور التوثيق: تُحفظ في عقدة خاصة لا يقرؤها أي متصفح
    if (!/^(id_front|id_back|selfie_\d)$/.test(body.slot) || data.length > 900000) throw new HttpError(400, "invalid_private_upload");
    const st = await rtdbGet(env, `users/${uid}/kycStatus`);
    if (st === "pending" || st === "approved") throw new HttpError(409, "kyc_locked");
    await rtdbPut(env, `private_files/${uid}/${body.slot}`, { data, mime, at: Date.now() });
    return json({ ok: true, url: `private:${uid}/${body.slot}` }, 200, cors);
  }
  if (body.private !== undefined) {
    // صور الدردشة والإيصالات: خاصة، بحد يومي لحماية مساحة القاعدة
    if (!["chat", "receipt"].includes(body.private) || data.length > 900000) throw new HttpError(400, "invalid_private_upload");
    await rateLimit(env, uid, "private_upload");
    let chatId = null;
    if (body.private === "chat") {
      const chat = isId(body.chatId) ? await rtdbGet(env, `chats/${body.chatId}`) : null;
      if (!chat || (chat.buyerId !== uid && chat.sellerId !== uid)) throw new HttpError(403, "not_party");
      chatId = body.chatId;
    }
    const name = (chatId ? "m_" : "r_") + crypto.randomUUID();
    await rtdbPut(env, `private_files/${uid}/${name}`, { data, mime, chatId, at: Date.now() });
    return json({ ok: true, url: `private:${uid}/${name}` }, 200, cors);
  }
  const imgbKey = env.IMGBB_API_KEY || env.IMGBB_KEY;
  if (!imgbKey) { await audit(env, uid, "upload_config_error", "imgbb_not_configured", requestId).catch(() => { }); throw new HttpError(500, "imgbb_not_configured"); }
  const form = new FormData();
  form.append("key", imgbKey);
  form.append("image", data);
  let r, d;
  try { r = await fetch("https://api.imgbb.com/1/upload", { method: "POST", body: form }); }
  catch (e) { await audit(env, uid, "upload_network_error", String(e), requestId).catch(() => { }); throw new HttpError(502, "imgbb_error"); }
  if (!r.ok) { await audit(env, uid, "upload_imgbb_error", `status=${r.status}`, requestId).catch(() => { }); throw new HttpError(502, "imgbb_error"); }
  d = await r.json().catch(() => ({}));
  const url = d?.data?.url;
  if (!url || !isSafeUrl(url)) { await audit(env, uid, "upload_bad_response", "invalid_url", requestId).catch(() => { }); throw new HttpError(502, "imgbb_bad_response"); }
  await audit(env, uid, "upload", `size=${bytes.length} mime=${mime}`, requestId);
  if (session) await rtdbPatch(env, "", { [`${session}/url`]: url, [`upload_parts/${uid}/${body.uploadId}`]: null });
  return json({ ok: true, url, size: bytes.length }, 200, cors);
}

// ═══ CONFIG ═══
async function handlePaymentMethods(ctx) {
  const { env, uid, role, request, cors, requestId } = ctx;
  if (!role || !["owner", "super_admin"].includes(role)) throw new HttpError(403, "forbidden");
  const body = await request.json().catch(() => ({}));
  const { id, accountName, accountNumber, enabled } = body;
  if (!isId(id)) throw new HttpError(400, "invalid_id");
  if (typeof accountName !== "string" || accountName.length > 60) throw new HttpError(400, "invalid_account_name");
  if (typeof accountNumber !== "string" || !/^[0-9+ -]{3,40}$/.test(accountNumber)) throw new HttpError(400, "invalid_account_number");
  await rtdbPut(env, `payment_methods/${id}`, { name: body.name || id, accountName: accountName.slice(0, 60), accountNumber: accountNumber.slice(0, 40), enabled: !!enabled, updatedAt: Date.now(), updatedBy: uid });
  await audit(env, uid, "payment_method_update", `id=${id} enabled=${!!enabled}`, requestId);
  return json({ ok: true }, 200, cors);
}

async function handleSettings(ctx) {
  const { env, uid, role, request, cors, requestId } = ctx;
  if (role !== "owner") throw new HttpError(403, "owner_only");
  const body = await request.json().catch(() => ({}));
  const ALLOW = ["commission", "tickerText", "games", "servers", "minDeposit", "maxDeposit", "minWithdraw", "maxWithdraw", "proPrice", "proDurationDays", "requireKycForWithdraw", "maxDailyBuy", "autoReleaseHours", "transferTtlMinutes", "referralEnabled", "referralReward", "referralTrigger", "referralMinDeal"];
  const updates = {};
  for (const k of Object.keys(body)) if (ALLOW.includes(k)) updates[`settings/${k}`] = body[k];
  if (!Object.keys(updates).length) throw new HttpError(400, "no_valid_keys");
  const whole = (v) => Number.isInteger(v) && v >= 0 && v <= 10000000;
  if (("referralReward" in body && !whole(body.referralReward)) || ("referralMinDeal" in body && !whole(body.referralMinDeal))
    || ("referralEnabled" in body && typeof body.referralEnabled !== "boolean")
    || ("referralTrigger" in body && !["first_deal", "kyc"].includes(body.referralTrigger))) throw new HttpError(400, "invalid_referral_settings");
  await rtdbPatch(env, "", updates);
  await audit(env, uid, "settings_update", JSON.stringify(Object.keys(updates)), requestId);
  return json({ ok: true }, 200, cors);
}

// ═══ USER/POST ACTIONS ═══
async function handleUserAction(ctx) {
  const { env, uid: actor, role, request, cors, requestId } = ctx;
  if (!role || !["owner", "super_admin"].includes(role)) throw new HttpError(403, "forbidden");
  const body = await request.json().catch(() => ({}));
  const targetUid = body.uid;
  if (!isId(targetUid)) throw new HttpError(400, "invalid_uid");
  const now = Date.now();
  if (body.action === "suspend") {
    await rtdbPatch(env, "", { [`users/${targetUid}/suspended`]: true, [`users/${targetUid}/banReason`]: (body.reason || "").slice(0, 200), [`users/${targetUid}/suspendedAt`]: now });
    await writePublicProfile(env, targetUid, { suspended: true });
    await notify(env, targetUid, "تم تعليق حسابك", body.reason || "راجع الإدارة.");
  } else if (body.action === "unsuspend") {
    await rtdbPatch(env, "", { [`users/${targetUid}/suspended`]: false, [`users/${targetUid}/banReason`]: null });
    await writePublicProfile(env, targetUid, { suspended: false });
    await notify(env, targetUid, "تم تفعيل حسابك", "");
  } else if (body.action === "grant_pro") {
    const days = Number(body.days) || 30;
    const user = await rtdbGet(env, `users/${targetUid}`);
    const until = Math.max(Number(user?.proUntil) || 0, now) + days * 86400000;
    await rtdbPatch(env, "", { [`users/${targetUid}/proUntil`]: until, [`users/${targetUid}/isPro`]: true });
    await writePublicProfile(env, targetUid, { proUntil: until });
    await notify(env, targetUid, "تم منحك VIP", `${days} يوم`);
  } else if (body.action === "revoke_pro") {
    await rtdbPatch(env, "", { [`users/${targetUid}/proUntil`]: 0, [`users/${targetUid}/isPro`]: false });
    await writePublicProfile(env, targetUid, { proUntil: 0 });
  } else throw new HttpError(400, "invalid_action");
  await audit(env, actor, "user_action", `target=${targetUid} action=${body.action}`, requestId);
  return json({ ok: true }, 200, cors);
}

async function handlePostAction(ctx) {
  const { env, uid, role, request, cors, requestId } = ctx;
  if (!role || !["owner", "super_admin"].includes(role)) throw new HttpError(403, "forbidden");
  const body = await request.json().catch(() => ({}));
  const { postId, action } = body;
  if (!isId(postId)) throw new HttpError(400, "invalid_post_id");
  const post = await rtdbGet(env, `posts/${postId}`);
  if (!post) throw new HttpError(404, "not_found");
  const updates = {};
  if (action === "approve") updates[`posts/${postId}/status`] = "active";
  else if (action === "reject") updates[`posts/${postId}/status`] = "deleted";
  else if (action === "feature") updates[`posts/${postId}/featured`] = true;
  else if (action === "unfeature") updates[`posts/${postId}/featured`] = false;
  else throw new HttpError(400, "invalid_action");
  await rtdbPatch(env, "", updates);
  const [postTitle, postText] = {
    approve: ["تم نشر إعلانك 🎉", `إعلان ${post.game || ""} ظاهر الآن في السوق.`],
    reject: ["تم رفض إعلانك", `لم يُقبل إعلان ${post.game || ""}.`],
    feature: ["إعلانك مميز ⭐", `تم تمييز إعلان ${post.game || ""}.`],
    unfeature: ["انتهى تمييز إعلانك", `إعلان ${post.game || ""} لم يعد مميزاً.`]
  }[action];
  await notify(env, post.sellerId, postTitle, postText);
  await audit(env, uid, "post_action", `post=${postId} action=${action}`, requestId);
  return json({ ok: true }, 200, cors);
}

async function handleAdminAdd(ctx) {
  const { env, uid, role: actorRole, request, cors, requestId } = ctx;
  if (actorRole !== "owner") throw new HttpError(403, "owner_only");
  const body = await request.json().catch(() => ({}));
  const { uid: targetUid, role: newRole } = body;
  if (!isId(targetUid)) throw new HttpError(400, "invalid_uid");
  if (!["owner", "super_admin", "accountant", "support"].includes(newRole)) throw new HttpError(400, "invalid_role");
  const targetUser = await rtdbGet(env, `users/${targetUid}`);
  if (!targetUser) throw new HttpError(404, "user_not_found");
  await rtdbPut(env, `admins/${targetUid}/role`, newRole);
  await audit(env, uid, "admin_add", `target=${targetUid} role=${newRole}`, requestId);
  return json({ ok: true }, 200, cors);
}

async function handleRate(ctx) {
  const { env, uid, request, cors, requestId } = ctx;
  const { chatId, rating, comment } = await request.json().catch(() => ({}));
  if (!isId(chatId)) throw new HttpError(400, "invalid_chat_id");
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new HttpError(400, "invalid_rating");
  await rateLimit(env, uid, "rate");
  const chat = await rtdbGet(env, `chats/${chatId}`);
  if (!chat) throw new HttpError(404, "not_found");
  if (!chat.dealId) throw new HttpError(400, "no_deal");
  const deal = await rtdbGet(env, `deals/${chat.dealId}`);
  if (!deal) throw new HttpError(404, "deal_not_found");
  if (deal.status !== "completed") throw new HttpError(400, "deal_not_completed");
  if (chat.buyerId !== uid && chat.sellerId !== uid) throw new HttpError(403, "not_party");
  const targetUid = chat.buyerId === uid ? chat.sellerId : chat.buyerId;
  const ratingPath = `ratings/${targetUid}/${chat.dealId}`;
  const now = Date.now();
  const first = await etagTransaction(env, ratingPath, (cur) => cur ? { write: false } : { write: true, value: { by: uid, rating, comment: String(comment || "").slice(0, 500), at: now } });
  if (!first.ok) throw new HttpError(409, "already_rated");
  const result = await etagTransaction(env, `users/${targetUid}`, cur => {
    if (!cur) return { write: false };
    const count = Number(cur.ratingCount) || 0;
    const avg = Number(cur.ratingAvg) || 0;
    const newCount = count + 1;
    const newAvg = Math.round(((avg * count + rating) / newCount) * 100) / 100;
    return { write: true, value: { ...cur, ratingCount: newCount, ratingAvg: newAvg } };
  });
  if (!result.ok) throw new HttpError(409, "rating_conflict");
  await writePublicProfile(env, targetUid, { ratingCount: Number(result.value.ratingCount) || 0, ratingAvg: Number(result.value.ratingAvg) || 0 });
  await audit(env, uid, "rate", `target=${targetUid} deal=${chat.dealId} rating=${rating}`, requestId);
  return json({ ok: true }, 200, cors);
}

async function handleMarkRead(ctx) {
  const { env, uid, request, cors } = ctx;
  const { chatId } = await request.json().catch(() => ({}));
  if (!isId(chatId)) throw new HttpError(400, "invalid_chat_id");
  await rateLimit(env, uid, "mark_read");
  const chat = await rtdbGet(env, `chats/${chatId}`);
  if (!chat) throw new HttpError(404, "not_found");
  if (chat.buyerId !== uid && chat.sellerId !== uid) throw new HttpError(403, "not_party");
  await rtdbPut(env, `user_chats/${uid}/${chatId}/unread`, 0);
  return json({ ok: true }, 200, cors);
}

async function handleReport(ctx) {
  const { env, uid, request, cors, requestId } = ctx;
  const body = await request.json().catch(() => ({}));
  const { targetType, targetId, reason } = body;
  if (!["post", "user"].includes(targetType)) throw new HttpError(400, "invalid_target");
  if (!isId(targetId)) throw new HttpError(400, "invalid_target_id");
  if (!reason || typeof reason !== "string" || reason.length > 200) throw new HttpError(400, "invalid_reason");
  await rateLimit(env, uid, "report");
  const id = crypto.randomUUID();
  await rtdbPut(env, `reports/${id}`, { by: uid, targetType, targetId, reason: reason.slice(0, 200), detail: (body.detail || "").slice(0, 1000), at: Date.now(), status: "open" });
  await audit(env, uid, "report", `${targetType}/${targetId}`, requestId);
  return json({ ok: true }, 200, cors);
}

// ═══ KYC ═══
async function handleKycSubmit(ctx) {
  const { env, uid, request, cors, requestId } = ctx;
  await rateLimit(env, uid, "general");
  const body = await request.json().catch(() => ({}));
  const { fullName, docType, idNumber, birthDate, job, address, idFrontUrl, idBackUrl, selfieUrl } = body;
  if (!fullName || typeof fullName !== "string" || fullName.length < 3 || fullName.length > 100) throw new HttpError(400, "invalid_name");
  if (!["national_id", "passport"].includes(docType)) throw new HttpError(400, "invalid_doc_type");
  if (!idNumber || typeof idNumber !== "string" || idNumber.length < 5 || idNumber.length > 30) throw new HttpError(400, "invalid_id_number");
  const own = (u) => typeof u === "string" && new RegExp(`^private:${uid}/(id_front|id_back|selfie_\\d)$`).test(u);
  if (!own(idFrontUrl)) throw new HttpError(400, "invalid_id_front");
  if (idBackUrl && !own(idBackUrl)) throw new HttpError(400, "invalid_id_back");
  if (!own(selfieUrl)) throw new HttpError(400, "invalid_selfie");
  const selfieFrames = (Array.isArray(body.selfieFrames) ? body.selfieFrames : []).filter(own).slice(0, 10);
  const user = await rtdbGet(env, `users/${uid}`);
  if (!user) throw new HttpError(404, "user_not_found");
  if (user.kycStatus === "approved") throw new HttpError(409, "already_verified");
  if (user.kycStatus === "pending") throw new HttpError(409, "already_pending");
  const normId = idNumber.replace(/\s+/g, "").toUpperCase();
  const idHash = await hmac(env, "kyc:" + normId);
  const existingOwner = await rtdbGet(env, `kyc_ids/${idHash}`);
  if (existingOwner && existingOwner !== uid) throw new HttpError(409, "duplicate_kyc_id");
  const now = Date.now();
  await rtdbPatch(env, "", {
    [`user_verifications/${uid}`]: { fullName: fullName.slice(0, 100), docType, idNumberMasked: normId.slice(0, 2) + "••••" + normId.slice(-2), idHash, birthDate: (birthDate || "").slice(0, 20), job: (job || "").slice(0, 80), address: (address || "").slice(0, 200), idImages: { front: idFrontUrl, back: idBackUrl || null }, selfieUrl, selfieFrames, status: "pending", createdAt: now },
    [`kyc_ids/${idHash}`]: uid,
    [`users/${uid}/kycStatus`]: "pending",
    [`users/${uid}/idHash`]: idHash,
    [`audit_logs/${crypto.randomUUID()}`]: { action: "kyc_submit", actor: uid, detail: `doc=${docType}`, at: now, requestId }
  });
  await notify(env, uid, "تم إرسال التوثيق", "طلبك قيد المراجعة من الإدارة.");
  return json({ ok: true, status: "pending" }, 200, cors);
}

async function handleKycReview(ctx) {
  const { env, uid, role, request, cors, requestId } = ctx;
  if (!role || !["owner", "super_admin"].includes(role)) throw new HttpError(403, "forbidden");
  const body = await request.json().catch(() => ({}));
  const { targetUid, action, reason } = body;
  if (!isId(targetUid)) throw new HttpError(400, "invalid_uid");
  if (!["approve", "reject"].includes(action)) throw new HttpError(400, "invalid_action");
  const vf = await rtdbGet(env, `user_verifications/${targetUid}`);
  if (!vf) throw new HttpError(404, "not_found");
  if (vf.status !== "pending") throw new HttpError(409, "already_reviewed");
  const now = Date.now();
  if (action === "approve") {
    await rtdbPatch(env, "", {
      [`user_verifications/${targetUid}/status`]: "approved", [`user_verifications/${targetUid}/reviewedAt`]: now,
      [`user_verifications/${targetUid}/reviewedBy`]: uid, [`users/${targetUid}/kycStatus`]: "approved", [`users/${targetUid}/verified`]: true
    });
    await writePublicProfile(env, targetUid, { verified: true });
    await notify(env, targetUid, "تم توثيق حسابك", "أصبح حسابك موثقاً ويمكنك السحب والبيع بحدود أعلى.");
    await payReferral(env, targetUid, "kyc");
  } else {
    await rtdbPatch(env, "", {
      [`user_verifications/${targetUid}/status`]: "rejected", [`user_verifications/${targetUid}/reviewedAt`]: now,
      [`user_verifications/${targetUid}/reviewedBy`]: uid, [`user_verifications/${targetUid}/reason`]: (reason || "").slice(0, 200),
      [`users/${targetUid}/kycStatus`]: "rejected"
    });
    await notify(env, targetUid, "تم رفض التوثيق", reason ? `السبب: ${reason.slice(0, 200)}` : "أعد المحاولة بصور أوضح.");
  }
  await audit(env, uid, "kyc_review", `target=${targetUid} action=${action}`, requestId);
  return json({ ok: true, status: action === "approve" ? "approved" : "rejected" }, 200, cors);
}

// ═══ ADMIN ACTIONS ═══
async function handleAdminNotify(ctx) {
  const { env, uid, role, request, cors, requestId } = ctx;
  if (!role || !["owner", "super_admin", "support"].includes(role)) throw new HttpError(403, "forbidden");
  await rateLimit(env, uid, "general");
  const body = await request.json().catch(() => ({}));
  const { targetUid, title, body: msgBody, popup } = body;
  if (!title || typeof title !== "string" || title.length > 100) throw new HttpError(400, "invalid_title");
  if (!msgBody || typeof msgBody !== "string" || msgBody.length > 500) throw new HttpError(400, "invalid_body");
  const t = title.slice(0, 100), b = msgBody.slice(0, 500);
  if (targetUid) {
    if (!isId(targetUid)) throw new HttpError(400, "invalid_uid");
    await notify(env, targetUid, t, b, { popup: !!popup });
    await audit(env, uid, "admin_notify", `target=${targetUid}`, requestId);
    return json({ ok: true, sent: 1 }, 200, cors);
  }
  const MAX_BATCH = 500;
  const allUsers = (await rtdbGet(env, "users")) || {};
  const allIds = Object.keys(allUsers);
  const total = allIds.length;
  const updates = {};
  for (const id of allIds.slice(0, MAX_BATCH)) updates[`notifications/${id}/${crypto.randomUUID()}`] = { title: t, body: b, type: "info", read: false, at: Date.now(), popup: !!popup };
  const sent = Object.keys(updates).length;
  if (sent) await rtdbPatch(env, "", updates);
  await audit(env, uid, "admin_notify_all", `sent=${sent}/${total}`, requestId);
  return json({ ok: true, sent, total, truncated: total > MAX_BATCH }, 200, cors);
}

async function handleAdminBulk(ctx) {
  const { env, uid, role, request, cors, requestId } = ctx;
  if (!role || !["owner", "super_admin"].includes(role)) throw new HttpError(403, "forbidden");
  const body = await request.json().catch(() => ({}));
  const { type, ids, action, reason } = body;
  if (!["posts", "users"].includes(type)) throw new HttpError(400, "invalid_type");
  if (!Array.isArray(ids) || !ids.length || ids.length > 100) throw new HttpError(400, "invalid_ids");
  for (const id of ids) if (!isId(id)) throw new HttpError(400, "invalid_id");
  const now = Date.now();
  const updates = {};
  let count = 0;
  if (type === "posts") {
    if (!["approve", "reject", "feature", "unfeature"].includes(action)) throw new HttpError(400, "invalid_action");
    for (const pid of ids) {
      if (action === "approve") updates[`posts/${pid}/status`] = "active";
      else if (action === "reject") updates[`posts/${pid}/status`] = "deleted";
      else if (action === "feature") updates[`posts/${pid}/featured`] = true;
      else updates[`posts/${pid}/featured`] = false;
      count++;
    }
  } else {
    if (!["ban", "unban"].includes(action)) throw new HttpError(400, "invalid_action");
    for (const targetUid of ids) {
      if (action === "ban") { updates[`users/${targetUid}/suspended`] = true; updates[`users/${targetUid}/banReason`] = (reason || "").slice(0, 200); updates[`users/${targetUid}/suspendedAt`] = now; updates[`public_profiles/${targetUid}/suspended`] = true; }
      else { updates[`users/${targetUid}/suspended`] = false; updates[`users/${targetUid}/banReason`] = null; updates[`public_profiles/${targetUid}/suspended`] = false; }
      count++;
    }
  }
  await rtdbPatch(env, "", updates);
  for (const id of ids) {
    try {
      if (type === "posts") { const p = await rtdbGet(env, `posts/${id}`); if (p?.sellerId) await notify(env, p.sellerId, "إجراء إداري", action === "approve" ? "تم قبول إعلانك" : "تم رفض إعلانك"); }
      else await notify(env, id, action === "ban" ? "تم إيقاف حسابك" : "تم رفع الإيقاف", reason || "");
    } catch { }
  }
  await audit(env, uid, "admin_bulk", `type=${type} action=${action} count=${count}`, requestId);
  return json({ ok: true, count }, 200, cors);
}

async function handleAdminAdjustBalance(ctx) {
  const { env, uid, role, request, cors, requestId } = ctx;
  if (!role || !["owner", "super_admin"].includes(role)) throw new HttpError(403, "forbidden");
  await rateLimit(env, uid, "admin_adjust");
  const body = await request.json().catch(() => ({}));
  const { targetUid, amount, reason } = body;
  if (!isId(targetUid)) throw new HttpError(400, "invalid_uid");
  const n = Number(amount);
  if (!Number.isInteger(n) || n === 0 || Math.abs(n) > 100000000) throw new HttpError(400, "invalid_amount");
  if (!reason || typeof reason !== "string" || reason.length < 3) throw new HttpError(400, "invalid_reason");
  const now = Date.now();
  const balRes = await etagTransaction(env, `users/${targetUid}/balance`, cur => {
    const b = Number(cur) || 0;
    const next = b + n;
    if (next < 0) return { write: false };
    return { write: true, value: next };
  });
  if (!balRes.ok) throw new HttpError(400, "insufficient_balance");
  const ledgerId = crypto.randomUUID();
  const ledgerEntry = { type: "admin_adjust", amount: n, balanceBefore: balRes.value - n, balanceAfter: balRes.value, note: reason.slice(0, 200), at: now, actor: uid };
  try { await rtdbPut(env, `ledger/${targetUid}/${ledgerId}`, ledgerEntry); }
  catch (e) { console.error("[admin_adjust] ledger write failed:", e); await rtdbPut(env, `ledger/${targetUid}/${ledgerId}`, ledgerEntry).catch(() => { }); }
  await notify(env, targetUid, "تعديل رصيد", `${n > 0 ? "+" : ""}${n} ج — ${reason.slice(0, 200)}`);
  await audit(env, uid, "admin_adjust_balance", `target=${targetUid} amount=${n} reason=${reason.slice(0, 100)}`, requestId);
  return json({ ok: true, newBalance: balRes.value }, 200, cors);
}

async function handleAdminToggleBan(ctx) {
  const { env, uid, role, request, cors, requestId } = ctx;
  if (!role || !["owner", "super_admin"].includes(role)) throw new HttpError(403, "forbidden");
  const body = await request.json().catch(() => ({}));
  const { targetUid, ban, reason, days } = body;
  if (!isId(targetUid)) throw new HttpError(400, "invalid_uid");
  const now = Date.now();
  if (ban) {
    let until = null;
    if (days !== "permanent" && days) {
      const d = Number(days);
      if (!Number.isInteger(d) || d < 1 || d > 3650) throw new HttpError(400, "invalid_days");
      until = now + d * 86400000;
    }
    await rtdbPatch(env, "", {
      [`users/${targetUid}/suspended`]: true, [`users/${targetUid}/banReason`]: (reason || "").slice(0, 200),
      [`users/${targetUid}/banUntil`]: until, [`users/${targetUid}/suspendedAt`]: now
    });
    await writePublicProfile(env, targetUid, { suspended: true });
    await notify(env, targetUid, "تم إيقاف حسابك", reason || "راجع الإدارة.");
  } else {
    await rtdbPatch(env, "", { [`users/${targetUid}/suspended`]: false, [`users/${targetUid}/banReason`]: null, [`users/${targetUid}/banUntil`]: null });
    await writePublicProfile(env, targetUid, { suspended: false });
    await notify(env, targetUid, "تم رفع الإيقاف", "يمكنك استخدام حسابك الآن.");
  }
  await audit(env, uid, "admin_toggle_ban", `target=${targetUid} ban=${!!ban}`, requestId);
  return json({ ok: true }, 200, cors);
}

async function handleAdminSetPro(ctx) {
  const { env, uid, role, request, cors, requestId } = ctx;
  if (!role || !["owner", "super_admin"].includes(role)) throw new HttpError(403, "forbidden");
  const body = await request.json().catch(() => ({}));
  const { targetUid, grant, days } = body;
  if (!isId(targetUid)) throw new HttpError(400, "invalid_uid");
  const now = Date.now();
  if (grant) {
    const d = Number(days) || 30;
    const user = await rtdbGet(env, `users/${targetUid}`);
    const until = Math.max(Number(user?.proUntil) || 0, now) + d * 86400000;
    await rtdbPatch(env, "", { [`users/${targetUid}/proUntil`]: until, [`users/${targetUid}/isPro`]: true });
    await writePublicProfile(env, targetUid, { proUntil: until });
    await notify(env, targetUid, "تم تفعيل VIP", `${d} يوم`);
  } else {
    await rtdbPatch(env, "", { [`users/${targetUid}/proUntil`]: 0, [`users/${targetUid}/isPro`]: false });
    await writePublicProfile(env, targetUid, { proUntil: 0 });
    await notify(env, targetUid, "تم إلغاء VIP", "");
  }
  await audit(env, uid, "admin_set_pro", `target=${targetUid} grant=${!!grant}`, requestId);
  return json({ ok: true }, 200, cors);
}

async function handleAdminSetStrike(ctx) {
  const { env, uid, role, request, cors, requestId } = ctx;
  if (!role || !["owner", "super_admin", "support"].includes(role)) throw new HttpError(403, "forbidden");
  const body = await request.json().catch(() => ({}));
  const { targetUid, reason } = body;
  if (!isId(targetUid)) throw new HttpError(400, "invalid_uid");
  if (!reason || typeof reason !== "string" || reason.length < 3) throw new HttpError(400, "invalid_reason");
  const user = await rtdbGet(env, `users/${targetUid}`);
  if (!user) throw new HttpError(404, "user_not_found");
  const strikes = (Number(user.strikes) || 0) + 1;
  const updates = { [`users/${targetUid}/strikes`]: strikes };
  if (strikes >= 3) {
    updates[`users/${targetUid}/suspended`] = true;
    updates[`users/${targetUid}/banReason`] = "تجاوز 3 تحذيرات";
    updates[`users/${targetUid}/suspendedAt`] = Date.now();
  }
  await rtdbPatch(env, "", updates);
  if (strikes >= 3) await writePublicProfile(env, targetUid, { suspended: true });
  await notify(env, targetUid, "تحذير إداري", `تحذير ${strikes}/3 — ${reason.slice(0, 200)}${strikes >= 3 ? ". تم إيقاف حسابك تلقائياً." : ""}`);
  await audit(env, uid, "admin_strike", `target=${targetUid} count=${strikes}`, requestId);
  return json({ ok: true, strikes, suspended: strikes >= 3 }, 200, cors);
}

async function handleAdminCloseChat(ctx) {
  const { env, uid, role, request, cors, requestId } = ctx;
  if (!role || !["owner", "super_admin", "support"].includes(role)) throw new HttpError(403, "forbidden");
  const body = await request.json().catch(() => ({}));
  const { chatId, reopen } = body;
  if (!isId(chatId)) throw new HttpError(400, "invalid_chat_id");
  const chat = await rtdbGet(env, `chats/${chatId}`);
  if (!chat) throw new HttpError(404, "chat_not_found");
  const now = Date.now();
  if (reopen) {
    await rtdbPatch(env, "", { [`chats/${chatId}/closed`]: false, [`chats/${chatId}/status`]: "open" });
    await systemMsg(env, chatId, "أعادت الإدارة فتح الدردشة.");
  } else {
    await rtdbPatch(env, "", { [`chats/${chatId}/closed`]: true, [`chats/${chatId}/status`]: "closed", [`chats/${chatId}/closedBy`]: uid, [`chats/${chatId}/closedAt`]: now });
    await systemMsg(env, chatId, "أغلقت الإدارة هذه الدردشة.");
  }
  await audit(env, uid, "admin_chat_close", `chat=${chatId} reopen=${!!reopen}`, requestId);
  return json({ ok: true }, 200, cors);
}

async function handleAdminDeleteChat(ctx) {
  const { env, uid, role, request, cors, requestId } = ctx;
  if (role !== "owner") throw new HttpError(403, "owner_only");
  const { chatId } = await request.json().catch(() => ({}));
  if (!isId(chatId)) throw new HttpError(400, "invalid_chat_id");
  const chat = await rtdbGet(env, `chats/${chatId}`);
  if (!chat) throw new HttpError(404, "chat_not_found");
  const updates = { [`chats/${chatId}`]: null, [`user_chats/${chat.buyerId}/${chatId}`]: null, [`user_chats/${chat.sellerId}/${chatId}`]: null };
  if (chat.dealId) { updates[`deals/${chat.dealId}/chatDeleted`] = true; updates[`deals/${chat.dealId}/chatDeletedAt`] = Date.now(); }
  await rtdbPatch(env, "", updates);
  await audit(env, uid, "admin_chat_delete", `chat=${chatId}`, requestId);
  return json({ ok: true }, 200, cors);
}

async function handleAdminChatSend(ctx) {
  const { env, uid, role, request, cors, requestId } = ctx;
  if (!role || !["owner", "super_admin", "support"].includes(role)) throw new HttpError(403, "forbidden");
  await rateLimit(env, uid, "general");
  const body = await request.json().catch(() => ({}));
  const { chatId, text } = body;
  if (!isId(chatId)) throw new HttpError(400, "invalid_chat_id");
  if (!text || typeof text !== "string" || text.length > 4000) throw new HttpError(400, "invalid_text");
  const chat = await rtdbGet(env, `chats/${chatId}`);
  if (!chat) throw new HttpError(404, "chat_not_found");
  const now = Date.now();
  const preview = "الإدارة: " + text.slice(0, 70);
  const buyerChat = (await rtdbGet(env, `user_chats/${chat.buyerId}/${chatId}`)) || {};
  const sellerChat = (await rtdbGet(env, `user_chats/${chat.sellerId}/${chatId}`)) || {};
  await rtdbPatch(env, "", {
    [`chats/${chatId}/messages/${crypto.randomUUID()}`]: { senderId: uid, type: "admin", text: text.slice(0, 4000), at: now },
    [`chats/${chatId}/lastMessage`]: preview, [`chats/${chatId}/updatedAt`]: now, [`chats/${chatId}/adminRead`]: true,
    [`user_chats/${chat.buyerId}/${chatId}/lastAt`]: now, [`user_chats/${chat.buyerId}/${chatId}/lastMessage`]: preview,
    [`user_chats/${chat.buyerId}/${chatId}/unread`]: (Number(buyerChat.unread) || 0) + 1,
    [`user_chats/${chat.sellerId}/${chatId}/lastAt`]: now, [`user_chats/${chat.sellerId}/${chatId}/lastMessage`]: preview,
    [`user_chats/${chat.sellerId}/${chatId}/unread`]: (Number(sellerChat.unread) || 0) + 1
  });
  await audit(env, uid, "admin_chat_send", `chat=${chatId}`, requestId);
  for (const party of [chat.buyerId, chat.sellerId]) queuePush(env, party, "رسالة من الإدارة", "لديك رسالة جديدة في الدردشة.", `/#chat/${chatId}`);
  return json({ ok: true }, 200, cors);
}

async function handleAdminCreditPromo(ctx) {
  const { env, uid, role, request, cors, requestId } = ctx;
  if (!role || !["owner", "super_admin"].includes(role)) throw new HttpError(403, "forbidden");
  const body = await request.json().catch(() => ({}));
  const { code, amount, targetUser, expiresInDays } = body;
  if (typeof code !== "string" || !PROMO_RE.test(code.toUpperCase())) throw new HttpError(400, "invalid_code");
  if (!isPosInt(amount) || amount > 10000000) throw new HttpError(400, "invalid_amount");
  const expiresAt = expiresInDays ? Date.now() + Number(expiresInDays) * 86400000 : null;
  await rtdbPut(env, `promo_codes/${code.toUpperCase()}`, { amount, status: "active", createdAt: Date.now(), targetUser: targetUser || null, expiresAt, createdBy: uid });
  await audit(env, uid, "admin_promo_create", `code=${code.toUpperCase()} amount=${amount}`, requestId);
  return json({ ok: true, code: code.toUpperCase() }, 200, cors);
}

async function handleAdminDeleteAccount(ctx) {
  const { env, uid, role, request, cors, requestId } = ctx;
  if (role !== "owner") throw new HttpError(403, "owner_only");
  await rateLimit(env, uid, "admin_adjust");
  const { targetUid } = await request.json().catch(() => ({}));
  if (!isId(targetUid)) throw new HttpError(400, "invalid_uid");
  const user = await rtdbGet(env, `users/${targetUid}`);
  if (!user) throw new HttpError(404, "user_not_found");
  const updates = {
    [`users/${targetUid}`]: null, [`public_profiles/${targetUid}`]: null, [`notifications/${targetUid}`]: null,
    [`user_chats/${targetUid}`]: null, [`user_verifications/${targetUid}`]: null,
    [`private_files/${targetUid}`]: null, [`followers/${targetUid}`]: null,
    [`ratings/${targetUid}`]: null, [`user_likes/${targetUid}`]: null,
    [`support_tickets/${targetUid}`]: null, [`support_messages/${targetUid}`]: null,
    [`referrals/${targetUid}`]: null, [`profile_views/${targetUid}`]: null, [`push_subs/${targetUid}`]: null
  };
  if (user.refCode) updates[`referral_codes/${user.refCode}`] = null;
  if (user.referredBy) updates[`referrals/${user.referredBy}/${targetUid}`] = null;
  const idHash = await rtdbGet(env, `user_verifications/${targetUid}/idHash`);
  if (idHash && (await rtdbGet(env, `kyc_ids/${idHash}`)) === targetUid) updates[`kyc_ids/${idHash}`] = null;
  const posts = (await rtdbGet(env, "posts")) || {};
  let postCount = 0;
  for (const [pid, p] of Object.entries(posts)) {
    if (p && p.sellerId === targetUid && p.status !== "deleted") { updates[`posts/${pid}/status`] = "deleted"; postCount++; if (postCount >= 200) break; }
  }
  await rtdbPatch(env, "", updates);
  await audit(env, uid, "admin_delete_account", `target=${targetUid} posts=${postCount}`, requestId);
  return json({ ok: true, deletedPosts: postCount }, 200, cors);
}

async function handleAdminCancelDeal(ctx) {
  const { env, uid, role, request, cors, requestId } = ctx;
  if (!role || !["owner", "super_admin"].includes(role)) throw new HttpError(403, "forbidden");
  await rateLimit(env, uid, "admin_adjust");
  const body = await request.json().catch(() => ({}));
  const { dealId, reason } = body;
  if (!isId(dealId)) throw new HttpError(400, "invalid_deal_id");
  const deal = await rtdbGet(env, `deals/${dealId}`);
  if (!deal) throw new HttpError(404, "deal_not_found");
  if (!["held", "delivered"].includes(deal.status)) throw new HttpError(400, "invalid_state");
  const now = Date.now();
  const claimed = await claimDeal(env, dealId, (d) => ["held", "delivered"].includes(d.status) ? { status: "cancelled" } : null);
  if (!claimed) throw new HttpError(409, "state_conflict");
  const refund = Number(claimed.amount) || 0;
  const bal = await etagTransaction(env, `users/${deal.buyerId}/balance`, (cur) => ({ write: true, value: (Number(cur) || 0) + refund }));
  const updates = {
    [`ledger/${deal.buyerId}/${crypto.randomUUID()}`]: { type: "admin_deal_cancel_refund", amount: refund, balanceBefore: bal.value - refund, balanceAfter: bal.value, refId: dealId, at: now, actor: uid }
  };
  if (deal.postId) {
    const post = await rtdbGet(env, `posts/${deal.postId}`);
    if (post) { updates[`posts/${deal.postId}/status`] = "active"; updates[`posts/${deal.postId}/buyerId`] = null; updates[`posts/${deal.postId}/soldAt`] = null; }
  }
  if (deal.chatId) { updates[`chats/${deal.chatId}/dealStatus`] = "cancelled"; updates[`chats/${deal.chatId}/frozen`] = false; updates[`chats/${deal.chatId}/closed`] = true; }
  await rtdbPatch(env, "", updates);
  if (deal.chatId) await systemMsg(env, deal.chatId, `ألغت الإدارة الصفقة. ${reason ? "السبب: " + reason.slice(0, 200) : ""}`);
  await notify(env, deal.buyerId, "تم إلغاء الصفقة", `تم إرجاع ${deal.amount} ج إلى رصيدك.`);
  await notify(env, deal.sellerId, "تم إلغاء الصفقة", reason || "");
  await audit(env, uid, "admin_cancel_deal", `deal=${dealId}`, requestId);
  return json({ ok: true }, 200, cors);
}

async function handleAdminSyncPublic(ctx) {
  const { env, uid, role, request, cors, requestId } = ctx;
  if (!role || !["owner", "super_admin"].includes(role)) throw new HttpError(403, "forbidden");
  const { targetUid } = await request.json().catch(() => ({}));
  if (!isId(targetUid)) throw new HttpError(400, "invalid_uid");
  const user = await rtdbGet(env, `users/${targetUid}`);
  if (!user) throw new HttpError(404, "user_not_found");
  await syncPublicProfile(env, targetUid, user);
  await audit(env, uid, "admin_sync_public", `target=${targetUid}`, requestId);
  return json({ ok: true }, 200, cors);
}

async function handleAdminSyncAllPublic(ctx) {
  const { env, uid, role, request, cors, requestId } = ctx;
  if (!role || !["owner", "super_admin"].includes(role)) throw new HttpError(403, "forbidden");
  const body = await request.json().catch(() => ({}));
  const limit = Math.min(Number(body.limit) || 500, 2000);
  const offset = Math.max(0, Number(body.offset) || 0);
  const users = (await rtdbGet(env, "users")) || {};
  const allUids = Object.keys(users);
  const total = allUids.length;
  const uids = allUids.slice(offset, offset + limit);
  const updates = {};
  const now = Date.now();
  let synced = 0;
  for (const targetUid of uids) {
    const u = users[targetUid];
    if (!u) continue;
    const pub = buildPublicFromUser(u);
    if (!pub) continue;
    updates[`public_profiles/${targetUid}`] = { ...pub, updatedAt: now };
    synced++;
  }
  if (synced > 0) await rtdbPatch(env, "", updates);
  await audit(env, uid, "admin_sync_all_public", `synced=${synced} offset=${offset}`, requestId);
  const nextOffset = offset + uids.length;
  return json({ ok: true, synced, total, nextOffset, done: nextOffset >= total }, 200, cors);
}

// ═══ SOCIAL ═══
async function handleTrackView(ctx) {
  const { env, uid, request, cors } = ctx;
  const { postId } = await request.json().catch(() => ({}));
  if (!isId(postId)) throw new HttpError(400, "invalid_post_id");
  await rateLimit(env, uid, "general");
  const post = await rtdbGet(env, `posts/${postId}`);
  if (!post) throw new HttpError(404, "post_not_found");
  if (post.sellerId === uid) return json({ ok: true, skipped: true }, 200, cors);
  const now = Date.now();
  const viewKey = `post_views/${postId}/${uid}`;
  const lastView = await rtdbGet(env, viewKey);
  if (lastView && now - lastView < 6 * 3600000) return json({ ok: true, skipped: true }, 200, cors);
  await rtdbPut(env, viewKey, now);
  await etagTransaction(env, `posts/${postId}/views`, cur => ({ write: true, value: (Number(cur) || 0) + 1 }));
  return json({ ok: true }, 200, cors);
}

async function handleFollow(ctx) {
  const { env, uid, request, cors } = ctx;
  const { targetUid, action } = await request.json().catch(() => ({}));
  if (!isId(targetUid)) throw new HttpError(400, "invalid_uid");
  if (targetUid === uid) throw new HttpError(400, "cannot_follow_self");
  if (!["follow", "unfollow"].includes(action)) throw new HttpError(400, "invalid_action");
  await rateLimit(env, uid, "general");
  if (!(await rtdbGet(env, `users/${targetUid}/createdAt`))) throw new HttpError(404, "user_not_found");
  const result = await etagTransaction(env, `followers/${targetUid}`, cur => {
    const followers = cur || {};
    if (action === "follow") {
      if (followers[uid]) return { write: false };
      return { write: true, value: { ...followers, [uid]: Date.now() } };
    } else {
      if (!followers[uid]) return { write: false };
      const updated = { ...followers };
      delete updated[uid];
      return { write: true, value: Object.keys(updated).length ? updated : null };
    }
  });
  const followers = result.ok ? result.value || {} : (await rtdbGet(env, `followers/${targetUid}`)) || {};
  const count = Object.keys(followers).length;
  await rtdbPut(env, `users/${targetUid}/followers`, count);
  await writePublicProfile(env, targetUid, { followers: count });
  return json({ ok: true, followersCount: count, following: action === "follow" }, 200, cors);
}

async function handleLike(ctx) {
  const { env, uid, request, cors } = ctx;
  const { postId } = await request.json().catch(() => ({}));
  if (!isId(postId)) throw new HttpError(400, "invalid_post_id");
  await rateLimit(env, uid, "general");
  if (!(await rtdbGet(env, `posts/${postId}/sellerId`))) throw new HttpError(404, "post_not_found");
  const result = await etagTransaction(env, `likes/${postId}`, cur => {
    const likes = cur || {};
    if (likes[uid]) {
      const updated = { ...likes };
      delete updated[uid];
      return { write: true, value: Object.keys(updated).length ? updated : null };
    }
    return { write: true, value: { ...likes, [uid]: Date.now() } };
  });
  if (!result.ok) throw new HttpError(409, "like_conflict");
  const likes = result.value || {};
  const count = Object.keys(likes).length;
  const liked = !!likes[uid];
  await rtdbPut(env, `posts/${postId}/likes`, count);
  if (liked) await rtdbPut(env, `user_likes/${uid}/${postId}`, true);
  else await rtdbDelete(env, `user_likes/${uid}/${postId}`);
  return json({ ok: true, action: liked ? "like" : "unlike", count, liked }, 200, cors);
}

async function handleFollowersCount(ctx) {
  const { env, uid, request, cors } = ctx;
  const { uid: targetUid } = await request.json().catch(() => ({}));
  if (!isId(targetUid)) throw new HttpError(400, "invalid_uid");
  const followersMap = (await rtdbGet(env, `followers/${targetUid}`)) || {};
  return json({ ok: true, count: Object.keys(followersMap).length, following: !!followersMap[uid] }, 200, cors);
}

async function handleMyLikes(ctx) {
  const { env, uid, cors } = ctx;
  const map = (await rtdbGet(env, `user_likes/${uid}`)) || {};
  return json({ ok: true, ids: Object.keys(map) }, 200, cors);
}

// ═══ CRON ═══
async function cronAutoRelease(env) {
  const now = Date.now();
  const settings = (await rtdbGet(env, "settings")) || {};
  const autoReleaseMs = Number(settings.autoReleaseHours ?? 48) * 3600000;
  const deals = (await rtdbGet(env, "deals")) || {};
  for (const [dealId, deal] of Object.entries(deals)) {
    if (!deal || deal.status !== "delivered" || !deal.transferOpenedAt) continue;
    if (now - deal.transferOpenedAt < autoReleaseMs) continue;
    const claimed = await claimDeal(env, dealId, (d) => d.status === "delivered" && d.transferOpenedAt ? { status: "completed" } : null);
  if (!claimed) continue;
    const amount = Number(claimed.amount) || 0, commission = Number(claimed.commission) || 0, net = amount - commission;
    const bal = await etagTransaction(env, `users/${deal.sellerId}/balance`, cur => ({ write: true, value: (Number(cur) || 0) + net }));
    const cd = await etagTransaction(env, `users/${deal.sellerId}/completedDeals`, cur => ({ write: true, value: (Number(cur) || 0) + 1 }));
    await writePublicProfile(env, deal.sellerId, { completedDeals: Number(cd.value) || 0 });
    const chatId = deal.chatId;
    const updates = {
      [`deals/${dealId}/completedAt`]: now, [`deals/${dealId}/autoCompleted`]: true,
      [`ledger/${deal.sellerId}/${crypto.randomUUID()}`]: { type: "deal_auto_complete", amount: net, balanceBefore: bal.value - net, balanceAfter: bal.value, refId: dealId, at: now, actor: "cron" },
      [`audit_logs/${crypto.randomUUID()}`]: { action: "auto_release", actor: "cron", detail: `deal=${dealId} net=${net}`, at: now }
    };
    if (chatId) { updates[`chats/${chatId}/dealStatus`] = "completed"; updates[`chats/${chatId}/closed`] = true; }
    await rtdbPatch(env, "", updates);
    if (chatId) await systemMsg(env, chatId, `تم التحويل التلقائي للبائع (${net} ج) بعد ${settings.autoReleaseHours ?? 48} ساعة من فتح البيانات.`);
    await notify(env, deal.sellerId, "تحويل تلقائي", `+${net} ج`);
    await notify(env, deal.buyerId, "تم التحويل التلقائي للبائع", `${net} ج`);
    await payDealReferrals(env, deal);
  }
}

async function cronDeleteStaleTransfer(env) {
  const now = Date.now();
  const settings = (await rtdbGet(env, "settings")) || {};
  const ttlMs = Number(settings.transferTtlMinutes ?? 30) * 60000;
  const deals = (await rtdbGet(env, "deals")) || {};
  for (const [dealId, deal] of Object.entries(deals)) {
    if (!deal || deal.status !== "delivered" || deal.transferOpenedAt) continue;
    if (!deal.deliveredAt || now - deal.deliveredAt < ttlMs) continue;
    const claimed = await claimDeal(env, dealId, (d) => d.status === "delivered" && !d.transferOpenedAt ? { status: "held", deliveredAt: null } : null);
  if (!claimed) continue;
    await rtdbDelete(env, `handovers/${dealId}`);
    const chatId = deal.chatId;
    if (!chatId) continue;
    await rtdbPatch(env, "", { [`deals/${dealId}/deliveredAt`]: null, [`deals/${dealId}/transferExpiredAt`]: now, [`chats/${chatId}/dealStatus`]: "held" });
    const msgs = (await rtdbGet(env, `chats/${chatId}/messages`)) || {};
    const deletes = {};
    for (const [mid, m] of Object.entries(msgs)) if (m && typeof m.text === "string" && m.text.startsWith("DMNENC1:")) deletes[`chats/${chatId}/messages/${mid}`] = null;
    if (Object.keys(deletes).length) await rtdbPatch(env, "", deletes);
    await systemMsg(env, chatId, "انتهت مهلة 30 دقيقة دون فتح المشتري للحزمة. حُذفت البيانات المشفّرة وأُعيدت الصفقة لحالة الانتظار. أعد الإرسال.");
    await notify(env, deal.sellerId, "انتهت مهلة الإرسال", "أعد نقل الملكية.", { chatId: chatId });
  }
}

async function cronReconcile(env) {
  const posts = (await rtdbGet(env, "posts")) || {};
  const deals = (await rtdbGet(env, "deals")) || {};
  const dealsByPost = new Map();
  for (const [dealId, d] of Object.entries(deals)) if (d?.postId) dealsByPost.set(d.postId, d);
  const updates = {};
  let releasedCount = 0;
  for (const [postId, p] of Object.entries(posts)) {
    if (p.status === "sold" && p.buyerId && !dealsByPost.has(postId) && Date.now() - (p.soldAt || 0) > 600000) {
      updates[`posts/${postId}/status`] = "active";
      updates[`posts/${postId}/buyerId`] = null;
      updates[`posts/${postId}/soldAt`] = null;
      releasedCount++;
    }
  }
  if (Object.keys(updates).length) { await rtdbPatch(env, "", updates); await audit(env, "cron", "reconcile", `released=${releasedCount}`, "cron"); }
  const ledgersByUid = {};
  const ledger = (await rtdbGet(env, "ledger")) || {};
  for (const [u, entries] of Object.entries(ledger)) {
    ledgersByUid[u] = new Set();
    for (const entry of Object.values(entries || {})) if (entry && entry.refId) ledgersByUid[u].add(entry.refId);
  }
  for (const [dealId, d] of Object.entries(deals)) {
    if (!d) continue;
    if (d.status === "completed" && d.sellerId) { const s = ledgersByUid[d.sellerId]; if (!s || !s.has(dealId)) await audit(env, "cron", "reconcile_missing_ledger", `deal=${dealId} status=${d.status} seller=${d.sellerId}`, "cron").catch(() => { }); }
    if ((d.status === "refunded" || d.status === "cancelled") && d.buyerId) { const b = ledgersByUid[d.buyerId]; if (!b || !b.has(dealId)) await audit(env, "cron", "reconcile_missing_ledger", `deal=${dealId} status=${d.status} buyer=${d.buyerId}`, "cron").catch(() => { }); }
  }
}

async function cronCleanupIdempotency(env) {
  const now = Date.now(), ttl = 30 * 86400000;
  const entries = (await rtdbGet(env, "idempotency")) || {};
  const updates = {};
  let count = 0;
  for (const [key, val] of Object.entries(entries)) if (val && val.at && now - val.at > ttl) { updates[`idempotency/${key}`] = null; count++; }
  if (count > 0) { await rtdbPatch(env, "", updates); await audit(env, "cron", "cleanup_idempotency", `removed=${count}`, "cron"); }
}

async function cronCleanupRateLimits(env) {
  const now = Date.now();
  const rateLimits = (await rtdbGet(env, "rate_limits")) || {};
  const updates = {};
  for (const [uid, buckets] of Object.entries(rateLimits)) {
    if (!buckets) continue;
    for (const [bucket, entry] of Object.entries(buckets)) if (entry && entry.resetAt && entry.resetAt < now) updates[`rate_limits/${uid}/${bucket}`] = null;
  }
  if (Object.keys(updates).length) await rtdbPatch(env, "", updates);
}

async function cronCleanupPostViews(env) {
  const now = Date.now(), ttl = 30 * 86400000;
  const views = (await rtdbGet(env, "post_views")) || {};
  const updates = {};
  let count = 0;
  for (const [postId, byUser] of Object.entries(views)) {
    if (!byUser) continue;
    for (const [uid, ts] of Object.entries(byUser)) if (ts && now - ts > ttl) { updates[`post_views/${postId}/${uid}`] = null; count++; }
  }
  if (count > 0) { await rtdbPatch(env, "", updates); await audit(env, "cron", "cleanup_post_views", `removed=${count}`, "cron"); }
}

async function cronResyncExpiredPro(env) {
  const now = Date.now();
  const users = (await rtdbGet(env, "users")) || {};
  const updates = {};
  let count = 0;
  for (const [uid, u] of Object.entries(users)) {
    if (!u) continue;
    const proUntil = Number(u.proUntil) || 0;
    const effectiveIsPro = proUntil > now;
    const storedIsPro = !!u.isPro;
    if (storedIsPro !== effectiveIsPro) {
      updates[`users/${uid}/isPro`] = effectiveIsPro;
      updates[`public_profiles/${uid}/isPro`] = effectiveIsPro;
      updates[`public_profiles/${uid}/proUntil`] = proUntil;
      updates[`public_profiles/${uid}/updatedAt`] = now;
      count++;
    }
  }
  if (count > 0) { await rtdbPatch(env, "", updates); await audit(env, "cron", "resync_expired_pro", `fixed=${count}`, "cron"); }
}

async function runCron(env) {
  const jobs = [
    ["auto_release", cronAutoRelease], ["stale_transfer", cronDeleteStaleTransfer], ["reconcile", cronReconcile],
    ["cleanup_uploads", cronCleanupUploads], ["cleanup_idempotency", cronCleanupIdempotency], ["cleanup_rate_limits", cronCleanupRateLimits],
    ["cleanup_post_views", cronCleanupPostViews], ["resync_expired_pro", cronResyncExpiredPro]
  ];
  for (const [name, fn] of jobs) { try { await fn(env); } catch (e) { console.error(`[cron ${name}]`, e); } }
}

// ═══ ROUTER ═══
// ═══ تعديل/حذف البائع لإعلانه ═══
async function ownerPostChange(ctx, del) {
  const { env, uid, request, cors, requestId } = ctx;
  const body = await request.json().catch(() => ({}));
  const { postId } = body;
  if (!isId(postId)) throw new HttpError(400, "invalid_post_id");
  await rateLimit(env, uid, "general");
  let patch = { status: "deleted" };
  if (!del) {
    if (await rtdbGet(env, `users/${uid}/suspended`)) throw new HttpError(403, "account_suspended");
    const price = Number(body.price), desc = String(body.desc || "").trim(), server = String(body.server || "").trim().slice(0, 40);
    if (!isPosInt(price) || price < 100 || price > 100000000) throw new HttpError(400, "invalid_price");
    if (desc.length < 10 || desc.length > 2000) throw new HttpError(400, "invalid_desc");
    patch = { price, desc, server };
  }
  let why = "post_not_found";
  const r = await etagTransaction(env, `posts/${postId}`, (cur) => {
    if (!cur) return { write: false };
    if (cur.sellerId !== uid) { why = "not_owner"; return { write: false }; }
    if (!["pending", "active"].includes(cur.status)) { why = "post_locked"; return { write: false }; }
    const value = { ...cur, ...patch, updatedAt: Date.now() };
    // تغيير الوصف أو السيرفر يعيد الإعلان للمراجعة
    if (!del && (patch.desc !== cur.desc || patch.server !== (cur.server || ""))) value.status = "pending";
    return { write: true, value };
  });
  if (!r.ok) throw new HttpError(why === "not_owner" ? 403 : 400, why);
  await audit(env, uid, del ? "post_delete" : "post_edit", `post=${postId}`, requestId);
  return json({ ok: true, status: r.value.status }, 200, cors);
}

async function handleFile(ctx) {
  const { env, uid, role, request, cors } = ctx;
  const { ref } = await request.json().catch(() => ({}));
  const m = /^private:([A-Za-z0-9_-]{1,64})\/([A-Za-z0-9_-]{1,64})$/.exec(ref || "");
  if (!m) throw new HttpError(400, "invalid_ref");
  const [, owner, name] = m;
  const file = await rtdbGet(env, `private_files/${owner}/${name}`);
  if (!file) throw new HttpError(404, "not_found");
  let allowed;
  if (/^(id_|selfie_)/.test(name)) allowed = ["owner", "super_admin"].includes(role);
  else if (role) allowed = true;
  else if (file.chatId) {
    const chat = await rtdbGet(env, `chats/${file.chatId}`);
    allowed = !!chat && (chat.buyerId === uid || chat.sellerId === uid);
  } else allowed = owner === uid;
  if (!allowed) throw new HttpError(403, "forbidden");
  return json({ ok: true, data: file.data, mime: file.mime }, 200, cors);
}

const ROUTES = {
  "/file": { handler: handleFile, auth: true },
  "/my-dashboard": { handler: handleDashboard, auth: true },
  "/push-key": { handler: handlePushKey, auth: true },
  "/push-subscribe": { handler: handlePushSubscribe, auth: true },
  "/push-unsubscribe": { handler: handlePushUnsubscribe, auth: true },
  "/push-message": { handler: handlePushMessage, auth: true },
  "/push-broadcast": { handler: handlePushBroadcast, auth: true },
  "/track-profile": { handler: handleTrackProfile, auth: true },
  "/post-edit": { handler: (c) => ownerPostChange(c, false), auth: true },
  "/post-delete": { handler: (c) => ownerPostChange(c, true), auth: true },
  "/track-view": { handler: handleTrackView, auth: true },
  "/follow": { handler: handleFollow, auth: true },
  "/upload-chunk": { handler: handleUploadChunk, auth: true },
  "/like": { handler: handleLike, auth: true },
  "/my-likes": { handler: handleMyLikes, auth: true },
  "/followers-count": { handler: handleFollowersCount, auth: true },
  "/admin-notify": { handler: handleAdminNotify, auth: true },
  "/admin-bulk": { handler: handleAdminBulk, auth: true },
  "/admin-adjust-balance": { handler: handleAdminAdjustBalance, auth: true },
  "/admin-toggle-ban": { handler: handleAdminToggleBan, auth: true },
  "/admin-set-pro": { handler: handleAdminSetPro, auth: true },
  "/admin-set-strike": { handler: handleAdminSetStrike, auth: true },
  "/admin-close-chat": { handler: handleAdminCloseChat, auth: true },
  "/admin-delete-chat": { handler: handleAdminDeleteChat, auth: true },
  "/admin-chat-send": { handler: handleAdminChatSend, auth: true },
  "/admin-credit-promo": { handler: handleAdminCreditPromo, auth: true },
  "/admin-delete-account": { handler: handleAdminDeleteAccount, auth: true },
  "/admin-cancel-deal": { handler: handleAdminCancelDeal, auth: true },
  "/admin-sync-public": { handler: handleAdminSyncPublic, auth: true },
  "/admin-sync-all-public": { handler: handleAdminSyncAllPublic, auth: true },
  "/buy": { handler: handleBuy, auth: true },
  "/chat-open": { handler: handleChatOpen, auth: true },
  "/transfer-sent": { handler: handleTransferSent, auth: true },
  "/transfer-ack": { handler: handleTransferAck, auth: true },
  "/confirm-receipt": { handler: handleConfirmReceipt, auth: true },
  "/cancel-deal": { handler: handleCancelDeal, auth: true },
  "/deal-price-update": { handler: handleDealPriceUpdate, auth: true },
  "/dispute": { handler: handleDispute, auth: true },
  "/dispute-decide": { handler: handleDisputeDecide, auth: true },
  "/deposit-request": { handler: handleDepositRequest, auth: true },
  "/deposit-review": { handler: handleDepositReview, auth: true },
  "/withdraw": { handler: handleWithdraw, auth: true },
  "/withdraw-review": { handler: handleWithdrawReview, auth: true },
  "/upgrade-pro": { handler: handleUpgradePro, auth: true },
  "/promo-redeem": { handler: handlePromoRedeem, auth: true },
  "/upload": { handler: handleUpload, auth: true },
  "/payment-methods": { handler: handlePaymentMethods, auth: true },
  "/settings": { handler: handleSettings, auth: true },
  "/user-action": { handler: handleUserAction, auth: true },
  "/post-action": { handler: handlePostAction, auth: true },
  "/admin-add": { handler: handleAdminAdd, auth: true },
  "/rate": { handler: handleRate, auth: true },
  "/mark-read": { handler: handleMarkRead, auth: true },
  "/report": { handler: handleReport, auth: true },
  "/kyc-submit": { handler: handleKycSubmit, auth: true },
  "/kyc-review": { handler: handleKycReview, auth: true },
  "/user-create": { handler: handleUserCreate, auth: true },
  "/user-update": { handler: handleUserUpdate, auth: true },
  "/user-touch": { handler: handleUserTouch, auth: true }
};

export default {
  async fetch(request, baseEnv, ctx) {
    const env = { ...baseEnv, outbox: [] };
    const requestId = crypto.randomUUID();
    const url = new URL(request.url);
    const path = url.pathname;
    const { headers: corsH, allowed } = corsHeaders(request, env);
    if (request.method === "OPTIONS") return new Response(null, { status: allowed ? 204 : 403, headers: corsH });
    if (!allowed) return json({ error: "cors", requestId }, 403, corsH);
    if (path === "/health" && request.method === "GET") return handleHealth(env, corsH);
    const route = ROUTES[path];
    if (!route) return json({ error: "not_found", requestId }, 404, corsH);
    if (request.method !== "POST") return json({ error: "method_not_allowed", requestId }, 405, corsH);
    const ref = (request.headers.get("X-Idempotency-Key") || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);
    console.log(`[${requestId}] ${path} ref=${ref}`);
    try {
      let uid = null, user = null, role = null;
      if (route.auth) {
        const authHeader = request.headers.get("Authorization") || "";
        const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
        if (!token) throw new HttpError(401, "unauthorized");
        user = await verifyIdToken(env, token);
        if (!user) throw new HttpError(401, "invalid_token");
        uid = user.localId;
        role = await getAdminRole(env, uid);
      }
      const event = ADMIN_EVENTS[path];
      const copy = event ? request.clone() : null;
      const response = await route.handler({ env, uid, user, role, request, cors: corsH, requestId });
      const alerting = event && response.ok
        ? copy.json().catch(() => ({})).then((b) => notifyStaff(env, event[2], event[0],
            [b.amount && `المبلغ: ${b.amount} ج`, user?.displayName || user?.email].filter(Boolean).join(" • ") || "بانتظار المراجعة", event[1]))
        : Promise.resolve();
      const pushing = alerting.catch((e) => console.error("[notify]", e)).then(() => flushPush(env));
      if (ctx?.waitUntil) ctx.waitUntil(pushing); else await pushing;
      return response;
    } catch (e) {
      if (e instanceof HttpError) {
        console.warn(`[${requestId}] ${path} ${e.status} ${e.code}`);
        return json({ error: e.code, requestId }, e.status, corsH);
      }
      console.error(`[${requestId}]`, e);
      return json({ error: "server_error", requestId }, 500, corsH);
    }
  },
  async scheduled(event, baseEnv, ctx) {
    const env = { ...baseEnv, outbox: [] };
    await runCron(env);
    await remindStaff(env).catch((e) => console.error("[remind]", e));
    await flushPush(env);
  }
};
