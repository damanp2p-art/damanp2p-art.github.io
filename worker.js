// DAMAN P2P Worker v1.7.2 — security fixes 2027-01 (disabled users, reserved names, referral guard, STAFF_UIDS)
// public_profiles + allowlist + sync-all + disabled check + cronResyncExpiredPro
// All v1.6.3 security fixes included

const VERSION = "2.3.4";
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const IMG_URL_RE = /^https:\/\/[a-z0-9-]+\.ibb\.co\/[A-Za-z0-9_\-/.]+$/i;
const PROMO_RE = /^DMN-[A-Z0-9]{4,10}$/;
const RATE_LIMITS = {
  private_upload: { limit: 60, window: 86400 }, usage_track: { limit: 30, window: 300 }, private_identity: { limit: 12, window: 3600 }, buy:{limit:10,window:60},cancel_deal:{limit:10,window:300},deal_price_update:{limit:20,window:300},deposit:{limit:5,window:300},withdraw:{limit:5,window:300},upload:{limit:40,window:300},report:{limit:10,window:300},dispute:{limit:5,window:3600},transfer_sent:{limit:10,window:300},transfer_ack:{limit:10,window:300},rate:{limit:20,window:300},confirm_receipt:{limit:10,window:300},upgrade_pro:{limit:5,window:3600},mark_read:{limit:60,window:60},admin_adjust:{limit:20,window:300},user_touch:{limit:60,window:60},promo:{limit:5,window:600},upload_chunk:{limit:300,window:600},general:{limit:200,window:60} };

class HttpError extends Error { constructor(s, c) { super(c); this.status = s; this.code = c; } }

function json(body, status = 200, cors = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...cors } });
}

function corsHeaders(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = (env.ALLOWED_ORIGINS || "").split(",").map(s => s.trim()).filter(Boolean);
  const ok = allowed.includes(origin);
  const h = { "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Idempotency-Key, X-Client-Version", "Access-Control-Max-Age": "86400", "Vary": "Origin" };
  if (ok) h["Access-Control-Allow-Origin"] = origin;
  return { headers: h, allowed: ok };
}

const isId = s => typeof s === "string" && ID_RE.test(s);
/* أسماء توحي بأن صاحبها من فريق المنصة */
const RESERVED_NAME_RE = /(ضمان|daman|الإدار[ةه]|اداره|إداره|ادارة|الدعم|دعم\s*فني|مشرف|المشرف|النظام|admin|support|moderator|official|رسمي)/i;
const cleanName = (n) => String(n || "").normalize("NFKC").replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\u0640]/g, "").trim();
const isReservedName = (n) => { const c = cleanName(n); return RESERVED_NAME_RE.test(c) || RESERVED_NAME_RE.test(c.replace(/[\s._\-]+/g, "")); };
const isPosInt = n => Number.isInteger(n) && n > 0;
const isSafeUrl = u => typeof u === "string" && IMG_URL_RE.test(u);
function isAllowedDamanChatLink(value) {
  try {
    const u = new URL(String(value || "").trim());
    if (!["https://damanp2p-art.github.io", "https://damanp2p.damanp2p.workers.dev"].includes(u.origin) || u.search) return false;
    // Current profile share URLs use /u/UID; older in-app links use #user/UID.
    return (/^\/u\/[A-Za-z0-9_-]{1,64}$/.test(u.pathname) && !u.hash)
      || (u.pathname === "/" && /^#(?:user|post)\/[A-Za-z0-9_-]{1,64}$/.test(u.hash));
  } catch { return false; }
}

async function hmac(env, data) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.SECRET_KEY), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, "0")).join("");
}

const dbUrl = (env, path) => `${env.FIREBASE_DB_URL}/${path}.json?auth=${env.FIREBASE_DB_SECRET}`;

/* خطة Cloudflare المجانية: 50 طلباً فرعياً لكل استدعاء. كل طلب خارجي يمر من net ليُحسب */
const net = (env, url, init) => { env.used = (env.used || 0) + 1; return fetch(url, init); };
const left = (env) => (Number(env.SUBREQUEST_LIMIT) || 50) - (env.used || 0);
async function rtdbGet(env, path) { const r = await net(env, dbUrl(env, path)); if (!r.ok) throw new HttpError(500, "db_read"); return r.json(); }
async function rtdbPut(env, path, value) { const r = await net(env, dbUrl(env, path), { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) }); if (!r.ok) throw new HttpError(500, "db_write"); return r.json(); }
async function rtdbPatch(env, path, obj) { const r = await net(env, dbUrl(env, path), { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(obj) }); if (!r.ok) throw new HttpError(500, "db_patch"); return r.json(); }
async function rtdbDelete(env, path) { return rtdbPut(env, path, null); }

async function etagTransaction(env, path, transform, maxRetries = 4) {
  const url = dbUrl(env, path);
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const getRes = await net(env, url, { headers: { "X-Firebase-ETag": "true" } });
    if (!getRes.ok) throw new HttpError(500, "db_read");
    const etag = getRes.headers.get("ETag");
    const current = await getRes.json();
    const t = transform(current);
    if (!t || !t.write) return { ok: false, value: current };
    const headers = { "Content-Type": "application/json" };
    if (etag) headers["If-Match"] = etag;
    const putRes = await net(env, url, { method: "PUT", headers, body: JSON.stringify(t.value) });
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
    const r = await net(env, `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${env.FIREBASE_WEB_API_KEY}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ idToken }) });
    if (!r.ok) return null;
    const d = await r.json();
    const u = d.users?.[0] || null;
    if (!u || !u.localId || u.disabled === true) return null;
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
  await save(env, `audit_logs/${id}`, { actor, action, detail, at: Date.now(), requestId, ...extra });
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
  const res = await net(env, sub.endpoint, {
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
    if (budget <= 0 || left(env) < 4) break;
    try {
      const subs = (await rtdbGet(env, `push_subs/${uid}`)) || {};
      for (const [id, sub] of Object.entries(subs)) {
        if (budget-- <= 0 || left(env) < 2) break;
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
  await audit(ctx.env, ctx.uid, "push_broadcast", "", ctx.requestId);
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

/* داخل batched: تُجمع الكتابات غير المالية وتُرسل بطلب واحد */
const save = (env, path, value) => env.batch ? void (env.batch[path] = value) : rtdbPut(env, path, value);
async function batched(env, fn) {
  const batch = (env.batch = {});
  try { await fn(); } finally { env.batch = null; }
  if (Object.keys(batch).length) await rtdbPatch(env, "", batch);
}
async function notify(env, uid, title, body, extra = {}) {
  if (!uid) return;
  const id = crypto.randomUUID();
  await save(env, `notifications/${uid}/${id}`, { title: String(title).slice(0, 100), body: String(body).slice(0, 500), type: "info", read: false, at: Date.now(), ...extra });
  queuePush(env, uid, title, body, extra.chatId ? `/#chat/${extra.chatId}` : "/#notifications");
}

async function systemMsg(env, chatId, text, id = crypto.randomUUID()) {
  if (!chatId) return;
  await save(env, `chats/${chatId}/messages/${id}`, { type: "system", text: String(text).slice(0, 1000), senderId: "system", at: Date.now() });
}

function handleHealth(env, cors) { return json({ ok: true, fileEncryption: String(env.FILE_ENC_KEY || "").length >= 32, v: VERSION, version: VERSION, minClientVersion: "2.2.6", at: Date.now() }, 200, cors); }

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
    /* مكافأة أكبر من عمولة الصفقة تجعل صفقات الحسابات الوهمية مربحة */
    if (reward > (Number(deal.commission) || 0)) return;
  }
  const owner = await rtdbGet(env, `users/${referrer}`);
  if (!owner || owner.suspended) return;
  const node = `referrals/${referrer}`, path = `${node}/${referredUid}`, key = opId(node, referredUid);
  if ((await rtdbGet(env, `${path}/status`)) !== "pending") return;
  await openDecision(env, key, "pay", { node, id: referredUid }, [referrer]);
  const claim = await etagTransaction(env, path, (cur) => cur && cur.status === "pending"
    ? { write: true, value: { ...cur, status: "paid", reward, pay: [{ uid: referrer, amount: reward, type: "referral_bonus", actor: "worker" }] } } : { write: false });
  if (claim.ok) await runOp(env, key, true);
}

async function payDealReferrals(env, deal) {
  await payReferral(env, deal.buyerId, "first_deal", deal);
  await payReferral(env, deal.sellerId, "first_deal", deal);
}

// ═══ DASHBOARD ═══
async function rtdbWhere(env, path, child, value) {
  const r = await net(env, `${dbUrl(env, path)}&orderBy=${encodeURIComponent(JSON.stringify(child))}&equalTo=${encodeURIComponent(JSON.stringify(value))}`);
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
  let baseName = cleanName(user.displayName || (user.email ? user.email.split("@")[0] : "مستخدم")).slice(0, 60);
  if (baseName.length < 2 || isReservedName(baseName)) baseName = "مستخدم";
  const now = Date.now();
  const refCode = newRefCode();
  const newUser = { name: baseName, createdAt: now, lastSeen: now, deviceInfo: (request.headers.get("User-Agent") || "").slice(0, 120), refCode };
  if (user.email) newUser.email = String(user.email).slice(0, 200);
  const privDefaults = { balance: 0, isPro: false, proUntil: 0, verified: false, kycStatus: null, suspended: false, strikes: 0, completedDeals: 0, ratingAvg: 0, ratingCount: 0, followers: 0 };
  await rtdbPatch(env, "", { [`users/${uid}`]: { ...newUser, ...privDefaults } });
  await syncPublicProfile(env, uid, { ...newUser, ...privDefaults });
  await audit(env, uid, "user_create", `name=${baseName}`, requestId);
  await trackSignup(env, request, uid).catch((e) => console.error("[sec]", e));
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
    const name = cleanName(body.name);
    if (name.length < 2 || name.length > 60) throw new HttpError(400, "invalid_name");
    if (isReservedName(name)) throw new HttpError(400, "reserved_name");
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
  /* نتيجة حفظتها النسخة السابقة لنفس المفتاح */
  const old = await rtdbGet(env, `idempotency/buy_${idemKey}`);
  if (old?.result) return json({ ok: true, ...old.result }, 200, cors);
  const op = await operationId(request, uid, ["buy", postId, Number(body.price)]);
  /* إكمال عملية سابقة يسبق شروط الشراء: الإعلان فيها محجوز لصاحبها */
  await debitRequest(env, `buy_${op}`, uid, "buy", async () => {
    const userRecord = await rtdbGet(env, `users/${uid}`);
    if (!userRecord) throw new HttpError(404, "user_not_found");
    if (userRecord.suspended) throw new HttpError(403, "account_suspended");
    const post = await rtdbGet(env, `posts/${postId}`);
    if (!post || post.status !== "active") throw new HttpError(400, "post_unavailable");
    if (post.sellerId === uid) throw new HttpError(400, "cannot_buy_own_post");
    if (await rtdbGet(env, `users/${post.sellerId}/suspended`)) throw new HttpError(400, "seller_suspended");
    const amount = Number(post.price);
    if (Number(body.price) !== amount) throw new HttpError(409, "price_changed");
    if (!isPosInt(amount) || amount < 100) throw new HttpError(500, "invalid_post_price");
    if ((Number(userRecord.balance) || 0) < amount) throw new HttpError(400, "insufficient_balance");
    const settings = (await rtdbGet(env, "settings")) || {};
    const commission = Math.floor(amount * Number(settings.commission ?? 5) / 100);
    return { args: { op, uid, postId, sellerId: post.sellerId, sellerName: post.sellerName || "", buyerName: userRecord.name || "", amount, commission, now: Date.now(), idemKey, requestId }, uids: [uid, post.sellerId] };
  });
  const deal = await rtdbGet(env, `deals/${op}`);
  if (!deal) throw new HttpError(409, "state_conflict");
  return json({ ok: true, dealId: op, chatId: deal.chatId, amount: deal.amount, status: "held" }, 200, cors);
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
  const key = opId("deals", chat.dealId);
  await runOp(env, key, true); /* إكمال ما انقطع سابقاً */
  const deal = await rtdbGet(env, `deals/${chat.dealId}`);
  if (!deal) throw new HttpError(404, "deal_not_found");
  if (deal.status === "completed" && deal.completedAt) return json({ ok: true, status: "completed" }, 200, cors);
  if (deal.status !== "delivered") throw new HttpError(400, "invalid_state");
  await openDecision(env, key, "deal", { dealId: chat.dealId }, [deal.buyerId, deal.sellerId]);
  const claimed = await claimDeal(env, chat.dealId, (d) => d.status === "delivered" ? { status: "completed", decidedAt: Date.now(), decidedBy: uid, requestId, pay: [{ uid: d.sellerId, amount: (Number(d.amount) || 0) - (Number(d.commission) || 0), type: "deal_completed", actor: "worker" }] } : null);
  if (!claimed) throw new HttpError(409, "state_conflict");
  await runOp(env, key, true);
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
  const key = opId("deals", chat.dealId);
  await runOp(env, key, true);
  const deal = await rtdbGet(env, `deals/${chat.dealId}`);
  if (!deal) throw new HttpError(404, "deal_not_found");
  if (deal.status === "cancelled" && deal.cancelledAt) return json({ ok: true, status: "cancelled" }, 200, cors);
  if (!["held", "delivered"].includes(deal.status)) throw new HttpError(400, "invalid_state");
  if (deal.transferOpenedAt) throw new HttpError(400, "already_acked");
  await openDecision(env, key, "deal", { dealId: chat.dealId }, [deal.buyerId, deal.sellerId]);
  const claimed = await claimDeal(env, chat.dealId, (d) => ["held", "delivered"].includes(d.status) && !d.transferOpenedAt ? { status: "cancelled", decidedAt: Date.now(), decidedBy: uid, requestId, pay: [{ uid: d.buyerId, amount: Number(d.amount) || 0, type: "deal_cancelled_refund", actor: "worker" }] } : null);
  if (!claimed) throw new HttpError(409, "state_conflict");
  await runOp(env, key, true);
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
  const key = `price_${chat.dealId}`;
  /* تعديل سابق منقطع يُحسم أولاً (يُكمل إن خُصم ويُلغى إن لم يُخصم)، ثم تُطلب إعادة المحاولة */
  if (await runOp(env, key)) throw new HttpError(409, "request_in_progress");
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
  const settings = (await rtdbGet(env, "settings")) || {};
  const commission = Math.floor(nextAmount * Number(settings.commission ?? 5) / 100);
  const op = `pr_${(await operationId(request, uid, ["price", chat.dealId, prevAmount, nextAmount])) || crypto.randomUUID()}`;
  const used = Object.fromEntries(msgs.map(([id]) => [id, true]));
  const opened = await openDebit(env, key, "price", { op, dealId: chat.dealId, chatId, buyerId: deal.buyerId, sellerId: deal.sellerId, prev: prevAmount, next: nextAmount, commission, offerId: last[0], used, actor: uid, requestId }, [deal.buyerId, deal.sellerId]);
  if (!opened.ok && opened.value?.args?.op !== op) throw new HttpError(409, "request_in_progress");
  const out = await runOp(env, key, true);
  if (out?.abort) throw abortError(out.abort);
  if (!out && (await rtdbGet(env, `deals/${chat.dealId}/priceOps/${op}`)) !== true) throw new HttpError(409, "state_conflict");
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
  const key = `dispute_${chat.dealId}`;
  await runOp(env, key, true);
  const deal = await rtdbGet(env, `deals/${chat.dealId}`);
  if (!deal) throw new HttpError(404, "deal_not_found");
  /* إعادة الإرسال بعد انقطاع: النزاع نفسه من الشخص نفسه */
  if (deal.status === "disputed" && deal.disputeData?.raisedBy === uid) return json({ ok: true, disputeId: deal.disputeId, status: "disputed" }, 200, cors);
  if (!["held", "delivered"].includes(deal.status)) throw new HttpError(400, "invalid_state");
  const disputeId = crypto.randomUUID();
  await openDecision(env, key, "dispute", { dealId: chat.dealId }, [deal.buyerId, deal.sellerId]);
  const claimed = await claimDeal(env, chat.dealId, (d) => ["held", "delivered"].includes(d.status)
    ? { status: "disputed", disputeId, disputedAt: Date.now(), disputeData: { raisedBy: uid, reason, evidence, chatId } } : null);
  if (!claimed) throw new HttpError(409, "state_conflict");
  await runOp(env, key, true);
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
  let dispute = await rtdbGet(env, `disputes/${disputeId}`);
  if (!dispute) throw new HttpError(404, "dispute_not_found");
  const key = opId("deals", dispute.dealId);
  if (await runOp(env, key, true)) {
    const done = await rtdbGet(env, `deals/${dispute.dealId}`);
    if (done?.resolution?.disputeId === disputeId && done.resolution.decision === decision) return json({ ok: true, decision, status: done.status }, 200, cors);
    dispute = await rtdbGet(env, `disputes/${disputeId}`);
  }
  if (dispute.status !== "open") throw new HttpError(409, "dispute_closed");
  const deal = await rtdbGet(env, `deals/${dispute.dealId}`);
  if (!deal) throw new HttpError(404, "deal_not_found");
  if (deal.status !== "disputed") throw new HttpError(400, "invalid_state");
  deal.id = dispute.dealId;
  const amount = Number(deal.amount) || 0;
  const commission = Number(deal.commission) || 0;
  if (decision === "split") { const s = Number(body.splitAmount); if (!isPosInt(s) || s >= amount) throw new HttpError(400, "invalid_split_amount"); }
  const ledgerOps = [];
  let dealNewStatus = "completed";
  if (decision === "refund_buyer") { dealNewStatus = "refunded"; ledgerOps.push({ uid: deal.buyerId, amount, type: "dispute_refund" }); }
  else if (decision === "pay_seller") ledgerOps.push({ uid: deal.sellerId, amount: amount - commission, type: "dispute_settle_seller" });
  else {
    const splitAmount = Number(body.splitAmount);
    const sellerNet = amount - splitAmount - Math.floor(commission * (amount - splitAmount) / amount);
    if (sellerNet < 0) throw new HttpError(500, "invalid_split_calc");
    ledgerOps.push({ uid: deal.buyerId, amount: splitAmount, type: "dispute_split_buyer" });
    ledgerOps.push({ uid: deal.sellerId, amount: sellerNet, type: "dispute_split_seller" });
  }
  await openDecision(env, key, "deal", { dealId: deal.id }, [deal.buyerId, deal.sellerId]);
  const claim = await claimDeal(env, deal.id, (d) => d.status === "disputed" && Number(d.amount) === amount ? { status: dealNewStatus, decidedAt: Date.now(), requestId,
    resolution: { disputeId, decision, by: uid, splitAmount: decision === "split" ? Number(body.splitAmount) : null }, pay: ledgerOps.map((o) => ({ ...o, actor: uid })) } : null);
  if (!claim) throw new HttpError(409, "dispute_closed");
  await runOp(env, key, true);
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
  if (!file || (file.encrypted !== true && typeof file.data !== "string" && typeof file.sealed !== "string")) throw new HttpError(400, "invalid_receipt_url");
  let receiptHash = typeof file.sealed === "string" ? file.contentHash : null;
  if (!receiptHash) {
    const material = file.encrypted === true
      ? JSON.stringify({ version: file.record?.version, iv: file.record?.iv, ciphertext: file.record?.ciphertext, envelopes: file.record?.envelopes })
      : file.data;
    if (typeof material !== "string" || material.length < 100) throw new HttpError(400, "invalid_receipt_url");
    receiptHash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(material)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  const depositId = crypto.randomUUID();
  const hashClaim = await etagTransaction(env, `receipt_hashes/${receiptHash}`, (cur) => cur ? { write: false } : { write: true, value: { depositId, uid, at: Date.now() } });
  let id = depositId;
  if (!hashClaim.ok) {
    if (hashClaim.value?.uid !== uid) throw new HttpError(400, "duplicate_receipt");
    id = hashClaim.value.depositId;
    const prior = await rtdbGet(env, `deposits/${id}`);
    /* إعادة إرسال نفس الطلب بعد انقطاع الرد: نعيد النتيجة نفسها */
    if (prior) {
      if (prior.status === "pending" && prior.amount === amount && prior.methodId === methodId && Date.now() - prior.createdAt < 600000) return json({ ok: true, depositId: id }, 200, cors);
      throw new HttpError(400, "duplicate_receipt");
    }
    /* حُجز الإيصال ولم يُحفظ الطلب: نكمله بالمعرف نفسه */
  }
  const now = Date.now();
  const user = await rtdbGet(env, `users/${uid}`);
  await createOnce(env, `deposits/${id}`, { userId: uid, userName: user?.name || "", methodId, methodName: method.name || methodId, accountNumber: accountNumber.slice(0, 40), amount, receiptUrl, receiptHash, status: "pending", createdAt: now });
  await audit(env, uid, "deposit_request", `deposit=${id} amount=${amount}`, requestId).catch(() => { });
  return json({ ok: true, depositId: id }, 200, cors);
}



async function handleChatLinkPreview(ctx) {
  const { env, cors, request } = ctx;
  const body = await request.json().catch(() => ({}));
  const kind = body.kind, id = body.id;
  if (!isId(id) || !["user", "post"].includes(kind)) throw new HttpError(400, "invalid_link_target");
  if (kind === "user") {
    const p = await rtdbGet(env, `public_profiles/${id}`);
    if (!p || p.suspended) throw new HttpError(404, "profile_not_found");
    return json({ ok: true, kind, data: { id, name: String(p.name || "مستخدم").slice(0,60), photo: safePublicPhoto(p.photo) || "", bio: String(p.bio || "").slice(0,240), completedDeals: Number(p.completedDeals)||0, followers: Number(p.followers)||0, ...(await sellerStats(env, id)), ratingAvg: Number(p.ratingAvg)||0, ratingCount: Number(p.ratingCount)||0, verified: !!p.verified, isPro: !!p.isPro } }, 200, cors);
  }
  const p = await rtdbGet(env, `posts/${id}`);
  if (!p || p.status !== "active") throw new HttpError(404, "post_not_found");
  const seller = await rtdbGet(env, `public_profiles/${p.sellerId}`) || {};
  const photos = Object.values(p.photos || {}).filter(isSafeUrl).slice(0,12);
  const liked = !!(await rtdbGet(env, `likes/${id}/${ctx.uid}`));
  return json({ ok: true, kind, data: { id, title: String(p.game || "إعلان DAMAN").slice(0,100), description: String(p.desc || "").slice(0,500), price: Number(p.price)||0, likes: Number(p.likes)||0, liked, sellerId: String(p.sellerId||""), sellerName: String(p.sellerName || seller.name || "بائع").slice(0,60), sellerPhoto: safePublicPhoto(seller.photo) || "", ratingAvg: Number(seller.ratingAvg)||0, ratingCount: Number(seller.ratingCount)||0, verified: !!seller.verified, photos } }, 200, cors);
}

/* أرقام مجمّعة فقط، دون أي بيانات خاصة */
async function sellerStats(env, id) {
  const posts = await rtdbWhere(env, "posts", "sellerId", id);
  const done = (await rtdbWhere(env, "deals", "sellerId", id)).filter(d => d.status === "completed" && d.completedAt > d.createdAt);
  return { activeListings: posts.filter(p => p.status === "active").length, avgDealMs: done.length ? Math.round(done.reduce((s, d) => s + d.completedAt - d.createdAt, 0) / done.length) : 0, joinedAt: Number(await rtdbGet(env, `users/${id}/createdAt`)) || 0 };
}

async function handleSupportCard(ctx) {
  const { env, uid, role, request, cors, requestId } = ctx;
  const body = await request.json().catch(() => ({}));
  if (body.action === "create") {
    if (role !== "owner") throw new HttpError(403, "owner_only");
    const ticketUid = body.ticketUid, kind = body.kind;
    if (!isId(ticketUid) || !["problem","deposit","report","kyc","custom"].includes(kind)) throw new HttpError(400, "invalid_card");
    const ticket = await rtdbGet(env, `support_tickets/${ticketUid}`);
    if (!ticket || ticket.status === "closed") throw new HttpError(409, "ticket_not_active");
    const title = String(body.title || "").trim().slice(0, 100), description = String(body.description || "").trim().slice(0, 1200);
    if (!title || !description) throw new HttpError(400, "invalid_card_text");
    const id = crypto.randomUUID(), now = Date.now();
    const fields = kind === "problem" ? ["نوع المشكلة","شرح المشكلة بالتفصيل","رقم الطلب أو العملية (اختياري)","ماذا حاولت لحلها؟","المرفق (اختياري)"] : kind === "deposit" ? ["مبلغ الإيداع","رقم عملية التحويل","ملاحظات إضافية","المرفق (اختياري)"] : kind === "report" ? ["رابط ملف المستخدم داخل DAMAN","سبب الإبلاغ","ملاحظات إضافية","المرفق (اختياري)"] : kind === "kyc" ? ["المعلومات المطلوب استكمالها","ملاحظات المستخدم","المرفق (اختياري)"] : (Array.isArray(body.fields) && body.fields.length ? body.fields.slice(0,8).map(x=>String(x).trim().slice(0,80)).filter(Boolean) : ["التفاصيل","ملاحظات إضافية","المرفق (اختياري)"]);
    const card = { id, kind, title, description, fields, status:"pending", createdAt:now, createdBy:uid };
    await rtdbPatch(env, "", { [`support_cards/${ticketUid}/${id}`]:card, [`support_messages/${ticketUid}/${id}`]:{type:"form_card",cardId:id,card,from:"admin",senderId:uid,text:title,at:now} });
    await audit(env, uid, "support_card_create", `ticket=${ticketUid} card=${id} kind=${kind}`, requestId);
    return json({ok:true,cardId:id},200,cors);
  }
  if (body.action === "review" || body.action === "complete") {
    if (role !== "owner") throw new HttpError(403,"owner_only");
    const ticketUid=body.ticketUid, cardId=body.cardId;
    if (!isId(ticketUid) || !isId(cardId)) throw new HttpError(400,"invalid_card");
    const nextStatus=body.action === "review" ? "review" : "completed";
    const tx=await etagTransaction(env,`support_cards/${ticketUid}/${cardId}`,cur=>cur && ["submitted","review"].includes(cur.status) ? {write:true,value:{...cur,status:nextStatus,reviewedAt:Date.now(),reviewedBy:uid}} : {write:false});
    if(!tx.ok) throw new HttpError(409,"card_not_submitted");
    await rtdbPatch(env,"",{[`support_messages/${ticketUid}/${cardId}/card/status`]:nextStatus});
    await audit(env,uid,"support_card_status",`ticket=${ticketUid} card=${cardId} status=${nextStatus}`,requestId);
    return json({ok:true,status:nextStatus},200,cors);
  }
  if (body.action === "submit") {
    const ticketUid=body.ticketUid, cardId=body.cardId;
    if (ticketUid !== uid || !isId(cardId)) throw new HttpError(403,"not_ticket_owner");
    const card=await rtdbGet(env,`support_cards/${uid}/${cardId}`);
    if (!card || card.status !== "pending") throw new HttpError(409,"card_not_pending");
    if (!body.answers || typeof body.answers !== "object" || Array.isArray(body.answers)) throw new HttpError(400,"invalid_answers");
    const answers={};
    for (const field of card.fields || []) { const value=String(body.answers[field]||"").trim(); if(value.length>3000) throw new HttpError(400,"answer_too_long"); if(field==="شرح المشكلة بالتفصيل" && value.length<10) throw new HttpError(400,"details_required"); if(field.includes("المرفق") && value && !isSafeUrl(value)) throw new HttpError(400,"invalid_attachment"); answers[field]=value; }
    const now=Date.now();
    const tx=await etagTransaction(env,`support_cards/${uid}/${cardId}`,cur=>cur&&cur.status==="pending"?{write:true,value:{...cur,status:"submitted",answers,submittedAt:now}}:{write:false});
    if(!tx.ok) throw new HttpError(409,"card_not_pending");
    await rtdbPatch(env,"",{[`support_messages/${uid}/${cardId}/card/status`]:"submitted"});
    const ticket=await rtdbGet(env,`support_tickets/${uid}`)||{};
    await rtdbPatch(env,"",{[`support_messages/${uid}/${crypto.randomUUID()}`]:{type:"card_submission",cardId,answers,from:"user",senderId:uid,text:"تم إرسال إجابات البطاقة للمراجعة",at:now},[`support_tickets/${uid}/lastMessage`]:"تم إرسال إجابات بطاقة الدعم",[`support_tickets/${uid}/lastAt`]:now,[`support_tickets/${uid}/unreadAdmin`]:Number(ticket.unreadAdmin||0)+1});
    await audit(env,uid,"support_card_submit",`card=${cardId}`,requestId);
    return json({ok:true},200,cors);
  }
  throw new HttpError(400,"invalid_action");
}

async function handleSupportQuickReplies(ctx) {
  const { env, uid, role, request, cors, requestId }=ctx;
  if(role!=="owner") throw new HttpError(403,"owner_only");
  const body=await request.json().catch(()=>({})), path="admin_settings/support_quick_replies";
  if(body.action==="list") return json({ok:true,items:(await rtdbGet(env,path))||{}},200,cors);
  if(body.action==="delete") { if(!isId(body.id)) throw new HttpError(400,"invalid_id"); await rtdbDelete(env,`${path}/${body.id}`); await audit(env,uid,"support_quick_reply_delete",`id=${body.id}`,requestId); return json({ok:true},200,cors); }
  if(body.action==="save") { const id=isId(body.id)?body.id:crypto.randomUUID(), title=String(body.title||"").trim().slice(0,80), text=String(body.text||"").trim().slice(0,1500), category=String(body.category||"عام").trim().slice(0,40); if(!title||!text) throw new HttpError(400,"invalid_reply"); await rtdbPut(env,`${path}/${id}`,{title,text,category,updatedAt:Date.now(),updatedBy:uid}); await audit(env,uid,"support_quick_reply_save",`id=${id}`,requestId); return json({ok:true,id},200,cors); }
  throw new HttpError(400,"invalid_action");
}

async function handleSupportAdmin(ctx) {
  const { env, uid, role, request, cors, requestId } = ctx;
  const STAFF = ["owner", "super_admin", "support"];
  if (!STAFF.includes(role)) throw new HttpError(403, "staff_only");
  const body = await request.json().catch(() => ({})), { action, ticketUid } = body;
  if (!isId(ticketUid)) throw new HttpError(400, "invalid_uid");
  const path = `support_meta/${ticketUid}`, value = String(body.value || "").trim().slice(0, 500);
  const staff = async () => Object.entries((await rtdbGet(env, "admins")) || {}).filter(([, a]) => STAFF.includes(a.role) && a.disabled !== true)
    .map(([id, a]) => ({ id, name: String(a.name || id.slice(0, 6)).slice(0, 40) }));
  if (action === "get") return json({ ok: true, meta: (await rtdbGet(env, path)) || {}, staff: await staff() }, 200, cors);
  let patch;
  if (action === "priority" && ["normal", "urgent"].includes(value)) patch = { priority: value };
  else if (action === "note") patch = { note: value };
  else if (action === "assign") { const a = (await staff()).find((x) => x.id === value); if (!a) throw new HttpError(400, "invalid_staff"); patch = { assignee: a.id, assigneeName: a.name }; }
  else if (action === "ban") { const h = Number(value); if (!(h >= 0 && h <= 168)) throw new HttpError(400, "invalid_hours"); patch = { bannedUntil: h ? Date.now() + h * 3600000 : 0 }; }
  else throw new HttpError(400, "invalid_action");
  await rtdbPatch(env, path, patch);
  if (patch.bannedUntil) await etagTransaction(env, `support_tickets/${ticketUid}`, (t) => t && t.status !== "closed" ? { write: true, value: { ...t, status: "closed" } } : { write: false });
  await audit(env, uid, "support_admin", `ticket=${ticketUid} action=${action}`, requestId);
  return json({ ok: true }, 200, cors);
}

async function handleTutorials(ctx) {
  const { env, uid, role, request, cors, requestId } = ctx;
  if (!["owner", "super_admin"].includes(role)) throw new HttpError(403, "staff_only");
  const body = await request.json().catch(() => ({})), items = {};
  for (const k of ["account", "deposit", "withdraw", "post", "deal", "security", "support"]) {
    const v = String(body.items?.[k] || "").trim();
    if (!v) continue;
    const id = v.match(/(?:youtu\.be\/|[?&]v=|\/shorts\/|\/embed\/|^)([\w-]{11})(?:[?&#/]|$)/)?.[1];
    if (!id) throw new HttpError(400, "invalid_video");
    items[k] = id;
  }
  await rtdbPut(env, "settings/tutorials", items);
  await audit(env, uid, "tutorials_save", `count=${Object.keys(items).length}`, requestId);
  return json({ ok: true }, 200, cors);
}

async function handleSupportState(ctx) {
  const { env, uid, user, role, request, cors, requestId } = ctx;
  const { action, ticketUid = uid, reason } = await request.json().catch(() => ({}));
  if (!isId(ticketUid)) throw new HttpError(400, "invalid_uid");
  const staff = ["owner", "super_admin", "support"].includes(role), mine = ticketUid === uid, now = Date.now();
  if (action === "request" && mine && Number(await rtdbGet(env, `support_meta/${uid}/bannedUntil`)) > now) throw new HttpError(403, "support_banned");
  const name = String((await rtdbGet(env, `users/${ticketUid}/name`)) || "مستخدم").slice(0, 60);
  const r = await etagTransaction(env, `support_tickets/${ticketUid}`, t => {
    const s = t?.status, expired = s === "waiting" && now - t.startedAt >= 300000, live = s === "waiting" && !expired;
    const to = action === "request" && mine && (!t || s === "closed" || expired) ? { status: "waiting", startedAt: now, lastAt: now, cid: crypto.randomUUID(), lastMessage: "طلب دعم جديد", name, email: String(user.email || "").slice(0, 200) }
      : action === "expire" && (mine || staff) && expired ? { status: "closed" }
      : action === "accept" && staff && live ? { status: "open" }
      : action === "freeze" && staff && (s === "open" || live) ? { status: "frozen" }
      : action === "unfreeze" && staff && s === "frozen" ? { status: "open" }
      : action === "close" && staff && s && s !== "closed" ? { status: "closed" }
      : action === "reopen" && role === "owner" && s === "closed" && reason ? { status: "open" } : null;
    return to ? { write: true, value: { ...t, ...to } } : { write: false };
  });
  if (!r.ok) throw new HttpError(409, "state_conflict");
  await audit(env, uid, "support_state", `ticket=${ticketUid} action=${action} ${String(reason || "").slice(0, 100)}`, requestId);
  return json({ ok: true, status: r.value.status }, 200, cors);
}

/* ═══════════ محرك العمليات المالية ═══════════
   1) تُسجل العملية في settlements_open قبل أي حركة مال.
   2) الخصم أو رفضه كتابة شرطية واحدة على users/{uid} (الرصيد + العلامة معاً)، والقرار لا يتغير بعدها.
   3) كل خطوة لاحقة آمنة عند إعادتها؛ وcron يكمل ما انقطع.
   4) cron لا يبدأ خصماً جديداً: ما لم يُخصم وقت الطلب يُلغى، وما خُصم يُكمل. */

/* يعيد الرصيد بعد العملية. null = أُلغيت الآن، undefined = ملغاة من قبل (false في appliedOps = ملغاة نهائياً) */
async function applyMoney(env, uid, op, delta, { mayApply = true, mutate } = {}) {
  const r = await etagTransaction(env, `users/${uid}`, (u) => {
    if (!u || u.appliedOps?.[op] !== undefined) return { write: false };
    const balance = (Number(u.balance) || 0) + delta;
    const ok = mayApply && (delta >= 0 || balance >= 0);
    const next = ok ? { ...u, ...mutate?.(u), balance } : { ...u };
    next.appliedOps = { ...u.appliedOps, [op]: ok ? balance : false };
    return { write: true, value: next };
  }, 10);
  if (!r.value) throw new HttpError(409, "user_missing");
  const after = r.value.appliedOps?.[op];
  return after !== false ? after : r.ok ? null : undefined;
}
const voided = (after, live) => ({ abort: after === null && live ? "insufficient_balance" : "state_conflict" });
const createOnce = (env, path, value) => etagTransaction(env, path, (cur) => cur == null ? { write: true, value } : { write: false }, 10);
/* المفتاح ثابت والقيم من علامة الخصم، فإعادة الكتابة تعطي السجل نفسه */
const writeLedger = (env, uid, key, type, amount, after, refId, actor, extra = {}) =>
  rtdbPut(env, `ledger/${uid}/${key}`, { type, amount, balanceBefore: after - amount, balanceAfter: after, refId, at: Date.now(), actor, ...extra });

const opId = (node, id) => `${node}_${id}`.replace(/\//g, "_");
/* عملية خصم: لا تُستبدل. عملية قرار: يُجدَّد وقتها حتى لا يحذفها cron أثناء تنفيذها */
const openDebit = (env, key, kind, args, uids) => createOnce(env, `settlements_open/${key}`, { kind, args, uids, at: Date.now() });
const openDecision = (env, key, kind, args, uids) => rtdbPut(env, `settlements_open/${key}`, { kind, args, uids, at: Date.now() });
/* true فقط لمن حذف السجل فعلاً، فهو وحده يرسل الإشعارات */
async function closeOp(env, key, entry) {
  const seen = JSON.stringify(entry);
  return (await etagTransaction(env, `settlements_open/${key}`, (cur) => JSON.stringify(cur) === seen ? { write: true, value: null } : { write: false })).ok;
}
/* سجلات النسخة السابقة: رقم (مراجعة إيداع/سحب) أو {node,id} */
function readEntry(key, e) {
  if (typeof e === "number") { const i = key.indexOf("_"); return { kind: "review", args: { node: key.slice(0, i), id: key.slice(i + 1) }, at: e }; }
  if (!e.kind) return e.node === "deals" ? { ...e, kind: "deal", args: { dealId: e.id } } : { ...e, kind: "pay", args: { node: e.node, id: e.id } };
  return e;
}
async function runOp(env, key, live = false) {
  const entry = await rtdbGet(env, `settlements_open/${key}`);
  if (!entry) return null;
  const e = readEntry(key, entry);
  const out = await FINISH[e.kind](env, e.args, live);
  if (out.keep) { if (!live && Date.now() - e.at > 600000) await closeOp(env, key, entry); return out; }
  if (await closeOp(env, key, entry) && out.after) await batched(env, out.after).catch((x) => console.error(`[after ${key}]`, x));
  return out;
}
const abortError = (code) => new HttpError(code === "state_conflict" ? 409 : 400, code);

/* طلب خصم من العميل (شراء/سحب/VIP/تعديل رصيد). يعيد false إن كان منفذاً سابقاً */
async function debitRequest(env, key, uid, kind, prepare) {
  const marker = () => rtdbGet(env, `users/${uid}/appliedOps/${key}`);
  if (!(await rtdbGet(env, `settlements_open/${key}`))) {
    const m = await marker();
    if (m === false) throw abortError("state_conflict");
    if (m != null) return false;
    const { args, uids } = await prepare();
    await openDebit(env, key, kind, args, uids);
  }
  const out = await runOp(env, key, true);
  if (out?.abort) throw abortError(out.abort);
  if (!out && (await marker()) === false) throw abortError("state_conflict");
  return true;
}

/* المبالغ المستحقة تُحفظ داخل سجل العملية مع القرار نفسه (pay) */
const COUNTS_AS_SALE = ["deal_completed", "deal_auto_complete"];
async function settlePay(env, node, id) {
  const rec = await rtdbGet(env, `${node}/${id}`), op = opId(node, id);
  if (!rec?.pay || rec.paidAt) return rec;
  for (const p of rec.pay) {
    const mutate = COUNTS_AS_SALE.includes(p.type) ? (u) => ({ completedDeals: (Number(u.completedDeals) || 0) + 1 }) : undefined;
    const after = await applyMoney(env, p.uid, op, p.amount, { mutate });
    if (after == null) throw new HttpError(409, "settlement_blocked");
    await writeLedger(env, p.uid, op, p.type, p.amount, after, id, p.actor);
  }
  await rtdbPut(env, `${node}/${id}/paidAt`, Date.now());
  return rec;
}

const FINISH = {
  async buy(env, a, live) {
    const dealId = a.op, chatId = `c_${a.op}`, key = `buy_${a.op}`;
    if (!(await rtdbGet(env, `deals/${dealId}`))) {
      let ours = false;
      if (live) {
        const claim = await etagTransaction(env, `posts/${a.postId}`, (cur) => !cur || cur.claims?.[a.op] || cur.status !== "active" || Number(cur.price) !== a.amount
          ? { write: false } : { write: true, value: { ...cur, status: "sold", buyerId: a.uid, soldAt: a.now, claimOp: a.op, claims: { ...cur.claims, [a.op]: true } } });
        ours = claim.value?.claims?.[a.op] === true;
      }
      const after = await applyMoney(env, a.uid, key, -a.amount, { mayApply: live && ours });
      if (after == null) {
        await etagTransaction(env, `posts/${a.postId}`, (cur) => cur && cur.claimOp === a.op && cur.status === "sold"
          ? { write: true, value: { ...cur, status: "active", buyerId: null, soldAt: null, claimOp: null } } : { write: false });
        return !ours && live && after === null ? { abort: "post_unavailable" } : voided(after, live);
      }
      const chat = { buyerId: a.uid, sellerId: a.sellerId, postId: a.postId, dealId, dealStatus: "held", frozen: false, closed: false, adminRead: false, createdAt: a.now };
      const updates = {};
      for (const [k, v] of Object.entries(chat)) updates[`chats/${chatId}/${k}`] = v; /* حقلاً حقلاً: لا تُمحى الرسائل */
      updates[`user_chats/${a.uid}/${chatId}`] = { postId: a.postId, dealId, otherId: a.sellerId, otherName: a.sellerName, lastAt: a.now, unread: 0 };
      updates[`user_chats/${a.sellerId}/${chatId}`] = { postId: a.postId, dealId, otherId: a.uid, otherName: a.buyerName, lastAt: a.now, unread: 0 };
      await rtdbPatch(env, "", updates);
      await writeLedger(env, a.uid, key, "purchase_hold", -a.amount, after, dealId, "worker", { idempotencyKey: a.idemKey });
      /* سجل الصفقة آخراً: وجوده يعني أن كل ما قبله اكتمل */
      await createOnce(env, `deals/${dealId}`, { postId: a.postId, buyerId: a.uid, sellerId: a.sellerId, chatId, claimOp: a.op, amount: a.amount, commission: a.commission, status: "held", createdAt: a.now });
    }
    return { after: async () => {
      await systemMsg(env, chatId, `تم حجز مبلغ الصفقة. المشتري: ${a.buyerName || "مشتري"} • البائع: ${a.sellerName || "بائع"}.`, `hold_${a.op}`);
      await notify(env, a.sellerId, "صفقة جديدة", `تم حجز ${a.amount} ج. تواصل مع المشتري داخل الدردشة.`, { chatId });
      await audit(env, a.uid, "buy", `post=${a.postId} amount=${a.amount}`, a.requestId);
    } };
  },

  async withdraw(env, a, live) {
    const key = `wd_${a.op}`;
    const after = await applyMoney(env, a.uid, key, -a.amount, { mayApply: live });
    if (after == null) return voided(after, live);
    await writeLedger(env, a.uid, key, "withdraw_hold", -a.amount, after, a.op, "worker");
    await createOnce(env, `withdrawals/${a.op}`, { userId: a.uid, userName: a.userName, method: a.method, account: a.account, accountName: a.accountName, amount: a.amount, status: "pending", createdAt: a.now });
    return { after: () => audit(env, a.uid, "withdraw_request", `wd=${a.op} amount=${a.amount}`, a.requestId) };
  },

  /* الخصم وتمديد الاشتراك كتابة واحدة: لا يوجد دفع بلا اشتراك */
  async pro(env, a, live) {
    const key = `pro_${a.op}`;
    const after = await applyMoney(env, a.uid, key, -a.price, { mayApply: live, mutate: (u) => ({ isPro: true, proUntil: Math.max(Number(u.proUntil) || 0, Date.now()) + a.days * 86400000 }) });
    if (after == null) return voided(after, live);
    await writeLedger(env, a.uid, key, "pro_purchase", -a.price, after, a.op, "worker");
    const proUntil = Number(await rtdbGet(env, `users/${a.uid}/proUntil`)) || 0;
    await writePublicProfile(env, a.uid, { proUntil });
    return { after: async () => {
      await notify(env, a.uid, "تم تفعيل VIP", `اشتراكك ساري حتى ${new Date(proUntil).toLocaleDateString("ar-EG")}.`);
      await audit(env, a.uid, "upgrade_pro", `price=${a.price} days=${a.days}`, a.requestId);
    } };
  },

  async adjust(env, a, live) {
    const after = await applyMoney(env, a.uid, a.op, a.amount, { mayApply: live });
    if (after == null) return voided(after, live);
    await writeLedger(env, a.uid, a.op, "admin_adjust", a.amount, after, a.op, a.actor, { note: a.reason });
    return { after: async () => {
      await notify(env, a.uid, "تعديل رصيد", `${a.amount > 0 ? "+" : ""}${a.amount} ج — ${a.reason}`);
      await audit(env, a.actor, "admin_adjust_balance", `target=${a.uid} amount=${a.amount} reason=${a.reason.slice(0, 100)}`, a.requestId);
    } };
  },

  /* إكمال/إلغاء/تحويل تلقائي/قرار نزاع: كل ما يلزم مقروء من سجل الصفقة */
  async deal(env, { dealId }) {
    const d = await rtdbGet(env, `deals/${dealId}`);
    if (!d?.pay) return { keep: true };
    await settlePay(env, "deals", dealId);
    const type = d.pay[0].type, at = d.decidedAt || d.priceUpdatedAt || d.createdAt || Date.now();
    const disputed = type.startsWith("dispute_"), sold = COUNTS_AS_SALE.includes(type);
    const cancelled = type === "deal_cancelled_refund" || type === "admin_deal_cancel_refund";
    const net = (Number(d.amount) || 0) - (Number(d.commission) || 0);
    const decision = d.resolution?.decision || (type === "dispute_refund" ? "refund_buyer" : type === "dispute_settle_seller" ? "pay_seller" : "split");
    const updates = {};
    if (d.chatId) {
      updates[`chats/${d.chatId}/dealStatus`] = d.status;
      updates[`chats/${d.chatId}/closed`] = true;
      if (disputed || type === "admin_deal_cancel_refund") updates[`chats/${d.chatId}/frozen`] = false;
    }
    if (sold) {
      updates[`deals/${dealId}/completedAt`] = d.completedAt || at;
      if (type === "deal_auto_complete") updates[`deals/${dealId}/autoCompleted`] = true;
    }
    if (cancelled) {
      updates[`deals/${dealId}/cancelledAt`] = d.cancelledAt || at;
      if (type === "deal_cancelled_refund") updates[`deals/${dealId}/cancelledBy`] = d.decidedBy || d.buyerId;
    }
    if (disputed) {
      updates[`deals/${dealId}/resolvedAt`] = d.resolvedAt || at;
      const disputeId = d.resolution?.disputeId || d.disputeId;
      if (disputeId) Object.assign(updates, {
        [`disputes/${disputeId}/status`]: "closed", [`disputes/${disputeId}/decision`]: decision, [`disputes/${disputeId}/decidedAt`]: at,
        [`disputes/${disputeId}/decidedBy`]: d.resolution?.by || d.pay[0].actor, [`disputes/${disputeId}/splitAmount`]: d.resolution?.splitAmount || null
      });
    }
    if (Object.keys(updates).length) await rtdbPatch(env, "", updates);
    if (cancelled && d.postId) {
      /* يُعاد الإعلان فقط إن كان ما زال محجوزاً لهذه الصفقة بعينها */
      await etagTransaction(env, `posts/${d.postId}`, (p) => p && p.status === "sold" && p.buyerId === d.buyerId && (d.claimOp ? p.claimOp === d.claimOp : p.soldAt === d.createdAt)
        ? { write: true, value: { ...p, status: "active", buyerId: null, soldAt: null, claimOp: null } } : { write: false });
    }
    if (sold) await writePublicProfile(env, d.sellerId, { completedDeals: Number(await rtdbGet(env, `users/${d.sellerId}/completedDeals`)) || 0 });
    if (sold || type === "dispute_settle_seller") {
      /* تُسجل قبل إغلاق العملية، ويصرفها cron حتى لا يتجاوز الطلب حد Cloudflare */
      const settings = (await rtdbGet(env, "settings")) || {};
      if (settings.referralEnabled === true && (settings.referralTrigger || "first_deal") === "first_deal")
        await openDecision(env, `dref_${dealId}`, "deal_referral", { dealId }, [d.buyerId, d.sellerId]);
    }
    return { after: async () => {
      const chatId = d.chatId || null, msg = (t) => systemMsg(env, chatId, t, `deal_${dealId}`);
      if (type === "deal_completed") {
        await msg(`أكد المشتري الاستلام. تم تحويل ${net} ج للبائع (بعد عمولة ${d.commission || 0} ج).`);
        await notify(env, d.sellerId, "تم تأكيد الاستلام", `تم إضافة ${net} ج إلى رصيدك.`, { chatId });
        await notify(env, d.buyerId, "شكراً", "لا تنسَ تقييم البائع.", { chatId });
        await audit(env, d.decidedBy || d.buyerId, "confirm_receipt", `deal=${dealId} net=${net}`, d.requestId || null);
      } else if (type === "deal_auto_complete") {
        await msg(`تم التحويل التلقائي للبائع (${net} ج) بعد انتهاء مهلة التأكيد.`);
        await notify(env, d.sellerId, "تحويل تلقائي", `+${net} ج`);
        await notify(env, d.buyerId, "تم التحويل التلقائي للبائع", `${net} ج`);
        await audit(env, "cron", "auto_release", `deal=${dealId} net=${net}`, "cron");
      } else if (type === "deal_cancelled_refund") {
        await msg(`ألغى المشتري الصفقة وتم إرجاع ${d.amount} ج إلى رصيده.`);
        await notify(env, d.sellerId, "تم إلغاء الصفقة", "ألغى المشتري المعاملة قبل فتح البيانات.", { chatId });
        await audit(env, d.decidedBy || d.buyerId, "cancel_deal", `deal=${dealId} amount=${d.amount}`, d.requestId || null);
      } else if (type === "admin_deal_cancel_refund") {
        await msg(`ألغت الإدارة الصفقة. ${d.cancelReason ? "السبب: " + d.cancelReason : ""}`);
        await notify(env, d.buyerId, "تم إلغاء الصفقة", `تم إرجاع ${d.amount} ج إلى رصيدك.`);
        await notify(env, d.sellerId, "تم إلغاء الصفقة", d.cancelReason || "");
        await audit(env, d.pay[0].actor, "admin_cancel_deal", `deal=${dealId}`, d.requestId || null);
      } else {
        await msg(`قرار الإدارة: ${decision}.`);
        await notify(env, d.buyerId, "تم حل النزاع", `القرار: ${decision}`, { chatId });
        await notify(env, d.sellerId, "تم حل النزاع", `القرار: ${decision}`, { chatId });
        await audit(env, d.pay[0].actor, "dispute_decide", `dispute=${d.disputeId} decision=${decision}`, d.requestId || null);
      }
    } };
  },

  /* كوبون / إحالة / فرق تخفيض سعر */
  async pay(env, { node, id }) {
    const rec = await settlePay(env, node, id);
    if (!rec?.pay) return { keep: true };
    const p = rec.pay[0];
    if (node === "promo_codes" && !rec.redeemedAt) await rtdbPut(env, `promo_codes/${id}/redeemedAt`, Date.now());
    return { after: async () => {
      if (node === "promo_codes") {
        await notify(env, p.uid, "تم استبدال الكود", `+${p.amount} ج`);
        await audit(env, p.uid, "promo_redeem", `code=${id} amount=${p.amount}`, null);
      } else if (node.startsWith("referrals/")) {
        await notify(env, p.uid, "مكافأة إحالة 🎉", `تمت إضافة ${p.amount} ج إلى رصيدك.`, { type: "success" });
        await audit(env, "worker", "referral_bonus", `referrer=${p.uid} referred=${id} amount=${p.amount}`, null);
      }
    } };
  },

  /* تعديل مبلغ الصفقة: القرار (طُبّق/رُفض) يُحفظ في الصفقة نفسها مرة واحدة */
  async price(env, a, live) {
    const diff = a.next - a.prev, path = `deals/${a.dealId}`;
    let after = null;
    if (diff > 0) {
      const decided = (await rtdbGet(env, `${path}/priceOps/${a.op}`)) != null;
      after = await applyMoney(env, a.buyerId, a.op, -diff, { mayApply: live && !decided });
      if (after == null) return voided(after, live);
    }
    const now = Date.now();
    const r = await etagTransaction(env, path, (cur) => {
      if (!cur || cur.priceOps?.[a.op] !== undefined) return { write: false };
      const ok = (live || diff > 0) && ["held", "delivered"].includes(cur.status) && !cur.transferOpenedAt && Number(cur.amount) === a.prev && !cur.usedOffers?.[a.offerId];
      const priceOps = { ...cur.priceOps, [a.op]: ok };
      if (!ok) return { write: true, value: { ...cur, priceOps } };
      return { write: true, value: { ...cur, priceOps, amount: a.next, commission: a.commission, priceUpdatedAt: now, usedOffers: { ...cur.usedOffers, ...a.used },
        ...(diff < 0 && { refunds: { ...cur.refunds, [a.op]: { pay: [{ uid: cur.buyerId, amount: -diff, type: "deal_price_refund", actor: a.actor }] } } }) } };
    }, 10);
    const applied = r.value?.priceOps?.[a.op] === true;
    if (diff > 0) {
      await writeLedger(env, a.buyerId, a.op, "deal_price_hold", -diff, after, a.dealId, a.actor);
      if (!applied) {
        const back = await applyMoney(env, a.buyerId, `${a.op}_undo`, diff);
        await writeLedger(env, a.buyerId, `${a.op}_undo`, "deal_price_hold_reversed", diff, back, a.dealId, "worker");
      }
    }
    if (!applied) return { abort: "state_conflict" };
    if (diff < 0) await settlePay(env, `${path}/refunds`, a.op);
    return { after: async () => {
      await systemMsg(env, a.chatId, "تم تعديل مبلغ الصفقة. راجع تفاصيل الصفقة.", a.op);
      await audit(env, a.actor, "deal_price_update", `deal=${a.dealId} ${a.prev}->${a.next}`, a.requestId);
    } };
  },

  /* قرار النزاع وبياناته داخل الصفقة؛ سجل النزاع يُنشأ منها */
  async dispute(env, { dealId }) {
    const d = await rtdbGet(env, `deals/${dealId}`);
    if (!d?.disputeData) return d && ["held", "delivered"].includes(d.status) ? { keep: true } : {};
    const { raisedBy, reason, evidence = [], chatId } = d.disputeData;
    await createOnce(env, `disputes/${d.disputeId}`, { dealId, chatId, buyerId: d.buyerId, sellerId: d.sellerId, raisedBy, raisedByRole: raisedBy === d.buyerId ? "buyer" : "seller", reason, evidence, amount: d.amount, status: "open", at: d.disputedAt });
    if (d.status === "disputed") await rtdbPatch(env, "", { [`chats/${chatId}/frozen`]: true, [`chats/${chatId}/dealStatus`]: "disputed" });
    return { after: async () => {
      await systemMsg(env, chatId, "تم فتح نزاع. الدعم سيراجع الأدلة. الدردشة مجمّدة مؤقتاً.", `dispute_${dealId}`);
      await notify(env, d.buyerId, "نزاع مفتوح", "سيتم مراجعة النزاع من قبل الإدارة.", { chatId });
      await notify(env, d.sellerId, "نزاع مفتوح", "سيتم مراجعة النزاع من قبل الإدارة.", { chatId });
      await audit(env, raisedBy, "dispute_opened", `dispute=${d.disputeId} deal=${dealId}`, null);
      for (const aid of (env.NOTIFY_ADMIN_UIDS || "").split(",").map((x) => x.trim()).filter(Boolean)) await notify(env, aid, "نزاع جديد", `dispute=${d.disputeId.slice(0, 8)} amount=${d.amount}`);
    } };
  },

  /* مراجعة إيداع/سحب: قرار (settle) ثم رصيد ثم حالة */
  async review(env, { node, id }) {
    const v = await rtdbGet(env, `${node}/${id}`);
    if (!v?.settle) return { keep: true };
    const approve = v.settle.action === "approve", op = opId(node, id), dep = node === "deposits";
    if (v.status === "pending") {
      const up = { [`${node}/${id}/status`]: approve ? "approved" : "rejected", [`${node}/${id}/reviewedAt`]: v.settle.at, [`${node}/${id}/reviewedBy`]: v.settle.by };
      if (v.settle.reason) up[`${node}/${id}/reason`] = v.settle.reason;
      if (dep === approve) { /* اعتماد إيداع أو رفض سحب */
        const after = await applyMoney(env, v.userId, op, v.amount);
        if (after == null) throw new HttpError(409, "settlement_blocked");
        await writeLedger(env, v.userId, op, dep ? "deposit_approved" : "withdraw_refund", v.amount, after, id, v.settle.by);
      }
      await rtdbPatch(env, "", up);
    }
    return { after: async () => {
      const why = v.settle.reason;
      if (dep) await notify(env, v.userId, approve ? "تم اعتماد الإيداع" : "تم رفض الإيداع", approve ? `تمت إضافة ${v.amount} ج إلى رصيدك.` : why ? `السبب: ${why}` : "");
      else await notify(env, v.userId, approve ? "تم تنفيذ السحب" : "تم رفض السحب", approve ? `${v.amount} ج` : `تم إرجاع ${v.amount} ج إلى رصيدك.${why ? ` السبب: ${why}` : ""}`);
      await audit(env, v.settle.by, dep ? "deposit_review" : "withdraw_review", `id=${id} action=${v.settle.action} amount=${v.amount}`, null);
    } };
  },

  async deal_referral(env, { dealId }) {
    const d = await rtdbGet(env, `deals/${dealId}`);
    if (d?.paidAt) await payDealReferrals(env, d);
    return {};
  },

  async kyc_referral(env, { uid }) {
    if ((await rtdbGet(env, `users/${uid}/kycStatus`)) !== "approved") return { keep: true };
    await payReferral(env, uid, "kyc");
    return {};
  }
};

/* أقصى ما تحتاجه عملية واحدة؛ لا تُبدأ إن لم يتبقَّ لها متسع، وتُكمل في التشغيل التالي */
const OP_COST = 30, REFERRAL_COST = 40;
/* cron يبدأ بعد دقيقتين حتى لا يزاحم طلباً ما زال قيد التنفيذ */
async function cronResume(env) {
  const due = Object.entries((await rtdbGet(env, "settlements_open")) || {})
    .filter(([, e]) => e && Date.now() - (typeof e === "number" ? e : e.at || 0) >= 120000)
    /* ترتيب عشوائي: عملية متعثرة لا تحجب ما بعدها */
    .map((x) => [Math.random(), x]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  for (const [key, e] of due) {
    if (left(env) < (e.kind === "deal_referral" ? REFERRAL_COST : OP_COST)) continue;
    await runOp(env, key).catch((x) => console.error(`[resume ${key}]`, x));
  }
}
async function settleReview(env, node, id, action, by, reason, owner) {
  const key = opId(node, id);
  await openDecision(env, key, "review", { node, id }, [owner]);
  const d = await etagTransaction(env, `${node}/${id}`, (cur) => cur && cur.status === "pending" && (!cur.settle || cur.settle.action === action)
    && (node !== "withdrawals" || cur.settle || cur.claim?.by === by || (action === "reject" && !cur.claim))
    ? { write: true, value: { ...cur, settle: cur.settle || { action, by, at: Date.now(), reason: reason || null } } } : { write: false });
  if (!d.ok) throw new HttpError(409, "already_reviewed");
  await runOp(env, key, true);
}
async function setPostStatus(env, pid, status) {
  return (await etagTransaction(env, `posts/${pid}`, p => p && p.status !== "sold" && !p.buyerId ? { write: true, value: { ...p, status } } : { write: false })).ok;
}

async function handleDepositReview(ctx) {
  const { env, uid, role, request, cors } = ctx;
  if (!role || !["owner", "super_admin", "accountant"].includes(role)) throw new HttpError(403, "forbidden");
  const body = await request.json().catch(() => ({}));
  const { depositId, action } = body;
  if (!isId(depositId)) throw new HttpError(400, "invalid_deposit_id");
  if (!["approve", "reject"].includes(action)) throw new HttpError(400, "invalid_action");
  await runOp(env, opId("deposits", depositId), true);
  const deposit = await rtdbGet(env, `deposits/${depositId}`);
  if (!deposit) throw new HttpError(404, "deposit_not_found");
  if (deposit.status !== "pending") throw new HttpError(409, "already_reviewed");
  await settleReview(env, "deposits", depositId, action, uid, action === "reject" ? String(body.reason || "").slice(0, 200) : null, deposit.userId);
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
  const op = (await operationId(request, uid, ["withdraw", method, account, accountName, amount])) || crypto.randomUUID();
  const key = `wd_${op}`;
  const saved = async () => json({ ok: true, withdrawalId: op }, 200, cors);
  if (!(await rtdbGet(env, `settlements_open/${key}`)) && await rtdbGet(env, `withdrawals/${op}`)) return saved();
  await debitRequest(env, key, uid, "withdraw", async () => {
    const settings = (await rtdbGet(env, "settings")) || {};
    if (amount < Number(settings.minWithdraw ?? 1000)) throw new HttpError(400, "below_min");
    if (amount > Number(settings.maxWithdraw ?? 10000000)) throw new HttpError(400, "above_max");
    const user = await rtdbGet(env, `users/${uid}`);
    if (!user) throw new HttpError(404, "user_not_found");
    if (user.suspended) throw new HttpError(403, "account_suspended");
    if (settings.requireKycForWithdraw && user.kycStatus !== "approved") throw new HttpError(403, "kyc_required");
    if ((Number(user.balance) || 0) < amount) throw new HttpError(400, "insufficient_balance");
    if (user.createdAt > Date.now() - 172800000) await secOnce(env, `wd_${uid}`, "new_account_withdraw", uid, `سحب ${amount} من حساب عمره أقل من يومين`).catch(() => {});
    const acc = (await hmac(env, `wd:${method}:${account}`)).slice(0, 24);
    if (user.lastWdAccount && user.lastWdAccount !== acc) {
      await secOnce(env, `acc_${uid}`, "withdraw_account_changed", uid, `تغير حساب السحب، المبلغ ${amount}`).catch(() => {});
      await notify(env, uid, "تنبيه أمني", "طُلب سحب إلى حساب مختلف عن السابق. إن لم تكن أنت فراسل الدعم فوراً.").catch(() => {});
    }
    await rtdbPut(env, `users/${uid}/lastWdAccount`, acc);
    return { args: { op, uid, userName: user.name || "", method, account, accountName, amount, now: Date.now(), requestId }, uids: [uid] };
  });
  return saved();
}

/* حجز الطلب قبل التحويل الخارجي: منفذ واحد، ولا ينتهي الحجز تلقائياً */
async function handleSupportUserSummary(ctx) {
  const { env, role, request, cors } = ctx;
  if (!HELP.includes(role)) throw new HttpError(403, "forbidden");
  const { targetUid } = await request.json().catch(() => ({}));
  if (!isId(targetUid)) throw new HttpError(400, "invalid_id");
  const u = (await rtdbGet(env, `users/${targetUid}`)) || {};
  const list = async (node, field, kind) => (await rtdbWhere(env, node, field, targetUid))
    .map((x) => ({ kind, ref: x.id.slice(-6), status: String(x.status || ""), createdAt: Number(x.createdAt) || 0 }));
  const all = await Promise.all([list("deposits", "userId", "إيداع"), list("withdrawals", "userId", "سحب"), list("deals", "buyerId", "شراء"), list("deals", "sellerId", "بيع")]);
  return json({ ok: true, name: String(u.name || ""), kycStatus: String(u.kycStatus || "none"), suspended: !!u.suspended,
    requests: all.flat().sort((a, b) => b.createdAt - a.createdAt).slice(0, 15) }, 200, cors);
}

/* حجز الطلب قبل التحويل الخارجي */
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o?.[k] !== undefined).map((k) => [k, o[k]]));
const STAFF_FIELDS = {
  user: ["name", "photo", "createdAt", "lastSeen", "kycStatus", "verified", "suspended", "banReason", "banUntil", "suspendedAt", "strikes", "completedDeals", "ratingAvg", "ratingCount", "isPro", "proUntil"],
  deal: ["status", "buyerId", "sellerId", "chatId", "postId", "createdAt"],
  dispute: ["dealId", "chatId", "buyerId", "sellerId", "raisedBy", "raisedByRole", "reason", "evidence", "status", "at", "createdAt", "decision", "decidedAt"]
};
/* قراءة الدعم: قائمة حقول مسموحة فقط، بلا مبالغ أو بريد أو هاتف */
async function handleStaffRead(ctx) {
  const { env, role, request, cors } = ctx;
  if (!HELP.includes(role)) throw new HttpError(403, "forbidden");
  const { type, id, limit } = await request.json().catch(() => ({}));
  const n = Math.min(Math.max(Number(limit) || 100, 1), 500);
  const last = async (path) => {
    const r = await net(env, `${dbUrl(env, path)}&orderBy=%22%24key%22&limitToLast=${n}`);
    if (!r.ok) throw new HttpError(500, "db_query");
    return (await r.json()) || {};
  };
  if (type === "user" || type === "deal") {
    if (!isId(id)) throw new HttpError(400, "invalid_id");
    const x = await rtdbGet(env, `${type}s/${id}`);
    return json({ ok: true, item: x ? pick(x, STAFF_FIELDS[type]) : null }, 200, cors);
  }
  if (type === "users") return json({ ok: true, items: Object.entries(await last("users")).map(([k, x]) => ({ id: k, ...pick(x, STAFF_FIELDS.user) })) }, 200, cors);
  if (type === "disputes") {
    const [list, deals] = await Promise.all([last("disputes"), last("deals")]);
    return json({ ok: true, items: Object.entries(list).map(([k, x]) => ({ id: k, ...pick(x, STAFF_FIELDS.dispute), dealStatus: deals[x.dealId]?.status || null })) }, 200, cors);
  }
  throw new HttpError(400, "invalid_type");
}

async function handleWithdrawClaim(ctx) {
  const { env, uid, role, request, cors, requestId } = ctx;
  if (!["owner", "super_admin", "accountant"].includes(role)) throw new HttpError(403, "forbidden");
  const body = await request.json().catch(() => ({}));
  const { withdrawalId, release } = body;
  if (!isId(withdrawalId)) throw new HttpError(400, "invalid_id");
  const reason = String(body.reason || "").trim().slice(0, 200);
  let prev = null;
  const r = await etagTransaction(env, `withdrawals/${withdrawalId}`, (cur) => {
    if (!cur || cur.status !== "pending" || cur.settle) return { write: false };
    prev = cur.claim || null;
    if (release) {
      /* فك حجز موظف آخر: للمالك فقط ومع سبب، بعد مطابقة كشف الحساب */
      if (!prev || (prev.by !== uid && (role !== "owner" || !reason))) return { write: false };
      const { claim, ...rest } = cur;
      return { write: true, value: rest };
    }
    return prev ? { write: false } : { write: true, value: { ...cur, claim: { by: uid, at: Date.now() } } };
  });
  const ok = r.ok || (!release && r.value?.status === "pending" && r.value.claim?.by === uid);
  await audit(env, uid, release ? "withdraw_release" : "withdraw_claim", `${withdrawalId} ${ok ? "ok" : "denied"} prev=${prev?.by || "-"} ${reason}`, requestId);
  if (!ok) throw new HttpError(409, "claim_conflict");
  return json({ ok: true }, 200, cors);
}

async function handleWithdrawReview(ctx) {
  const { env, uid, role, request, cors } = ctx;
  if (!role || !["owner", "super_admin", "accountant"].includes(role)) throw new HttpError(403, "forbidden");
  const body = await request.json().catch(() => ({}));
  const { withdrawalId, action } = body;
  if (!isId(withdrawalId)) throw new HttpError(400, "invalid_id");
  if (!["approve", "reject"].includes(action)) throw new HttpError(400, "invalid_action");
  await runOp(env, opId("withdrawals", withdrawalId), true);
  const w = await rtdbGet(env, `withdrawals/${withdrawalId}`);
  if (!w) throw new HttpError(404, "not_found");
  if (w.status !== "pending") throw new HttpError(409, "already_reviewed");
  if (w.claim ? w.claim.by !== uid : action === "approve") throw new HttpError(409, "claim_required");
  await settleReview(env, "withdrawals", withdrawalId, action, uid, action === "reject" ? String(body.reason || "").slice(0, 200) : null, w.userId);
  return json({ ok: true, status: action === "approve" ? "approved" : "rejected" }, 200, cors);
}

async function handleUpgradePro(ctx) {
  const { env, uid, request, cors, requestId } = ctx;
  await rateLimit(env, uid, "upgrade_pro");
  const settings = (await rtdbGet(env, "settings")) || {};
  const price = Number(settings.proPrice ?? 5000);
  const days = Number(settings.proDurationDays ?? 30);
  if (!isPosInt(price) || !isPosInt(days)) throw new HttpError(500, "bad_pro_settings");
  const op = (await operationId(request, uid, ["upgrade", price, days])) || crypto.randomUUID();
  const key = `pro_${op}`;
  const current = async () => json({ ok: true, proUntil: Number(await rtdbGet(env, `users/${uid}/proUntil`)) || 0 }, 200, cors);
  if (!(await rtdbGet(env, `settlements_open/${key}`)) && await rtdbGet(env, `ledger/${uid}/${key}`)) return current();
  await debitRequest(env, key, uid, "pro", async () => {
    const user = await rtdbGet(env, `users/${uid}`);
    if (!user) throw new HttpError(404, "user_not_found");
    if (user.suspended) throw new HttpError(403, "account_suspended");
    if ((Number(user.balance) || 0) < price) throw new HttpError(400, "insufficient_balance");
    return { args: { op, uid, price, days, requestId }, uids: [uid] };
  });
  return current();
}

async function handlePromoRedeem(ctx) {
  const { env, uid, request, cors } = ctx;
  await rateLimit(env, uid, "promo");
  const { code } = await request.json().catch(() => ({}));
  if (typeof code !== "string" || !PROMO_RE.test(code.toUpperCase())) throw new HttpError(400, "invalid_code");
  const key = code.toUpperCase(), entry = opId("promo_codes", key);
  const resumed = await runOp(env, entry, true);
  const user = await rtdbGet(env, `users/${uid}`);
  const promo = await rtdbGet(env, `promo_codes/${key}`);
  if (resumed && !resumed.keep && promo?.redeemedBy === uid) return json({ ok: true, amount: promo.amount }, 200, cors);
  if (!user) throw new HttpError(404, "user_not_found");
  if (user.suspended) throw new HttpError(403, "account_suspended");
  if (promo && promo.status === "redeemed") throw new HttpError(409, "already_redeemed");
  if (!promo || promo.status !== "active") throw new HttpError(400, "invalid_code");
  if (promo.targetUser && promo.targetUser !== uid) throw new HttpError(403, "not_eligible");
  if (promo.expiresAt && promo.expiresAt < Date.now()) throw new HttpError(400, "expired");
  await openDecision(env, entry, "pay", { node: "promo_codes", id: key }, [uid]);
  const claim = await etagTransaction(env, `promo_codes/${key}`, (c) => c && c.status === "active" ? { write: true, value: { ...c, status: "redeemed", redeemedBy: uid, pay: [{ uid, amount: c.amount, type: "promo_redeem", actor: "worker" }] } } : { write: false });
  if (!claim.ok) throw new HttpError(409, "already_redeemed");
  await runOp(env, entry, true);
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

/* تشفير الصور الحساسة على الخادم (AES-256-GCM). المستخدم لا ينشئ أي مفتاح.
   المفتاح سرّ في Cloudflare باسم FILE_ENC_KEY، والمسار مربوط بالنص المشفر حتى لا يُنقل سجل لمكان آخر. */
async function fileKey(env) {
  const secret = String(env.FILE_ENC_KEY || "");
  if (secret.length < 32) throw new HttpError(503, "file_encryption_not_configured");
  const digest = await crypto.subtle.digest("SHA-256", utf8(secret));
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
}
const toB64 = (bytes) => { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function sealFile(env, path, data, mime) {
  const key = await fileKey(env), iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: utf8(path) }, key, utf8(data));
  /* بصمة المحتوى الأصلي لكشف الإيصال المكرر (التشفير يعطي ناتجاً مختلفاً كل مرة) */
  const contentHash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(data)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return { v: 2, iv: toB64(iv), sealed: toB64(new Uint8Array(sealed)), mime, contentHash };
}

async function openFile(env, path, file) {
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(file.iv), additionalData: utf8(path) }, await fileKey(env), fromB64(file.sealed));
  return new TextDecoder().decode(plain);
}

async function handleUpload(ctx) {
  const { env, uid, request, cors, requestId } = ctx;
  await rateLimit(env, uid, "upload");
  const body = await request.json().catch(() => ({}));
  /* نسخة واجهة قديمة محفوظة في المتصفح */
  if (body.encryptedPrivate !== undefined) throw new HttpError(400, "client_outdated");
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
    const slotPath = `private_files/${uid}/${body.slot}`;
    await rtdbPut(env, slotPath, { ...(await sealFile(env, slotPath, data, mime)), at: Date.now() });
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
    const path = `private_files/${uid}/${name}`;
    await rtdbPut(env, path, { ...(await sealFile(env, path, data, mime)), chatId, at: Date.now() });
    await audit(env, uid, "private_file_upload", `kind=${body.private} size=${bytes.length}`, requestId);
    return json({ ok: true, url: `private:${uid}/${name}` }, 200, cors);
  }
  const imgbKey = env.IMGBB_API_KEY || env.IMGBB_KEY;
  if (!imgbKey) { await audit(env, uid, "upload_config_error", "imgbb_not_configured", requestId).catch(() => { }); throw new HttpError(500, "imgbb_not_configured"); }
  const form = new FormData();
  form.append("key", imgbKey);
  form.append("image", data);
  let r, d;
  try { r = await net(env, "https://api.imgbb.com/1/upload", { method: "POST", body: form }); }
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
  const ALLOW = ["frozen", "commission", "tickerText", "games", "servers", "minDeposit", "maxDeposit", "minWithdraw", "maxWithdraw", "proPrice", "proDurationDays", "requireKycForWithdraw", "maxDailyBuy", "autoReleaseHours", "transferTtlMinutes", "referralEnabled", "referralReward", "referralTrigger", "referralMinDeal"];
  const updates = {};
  for (const k of Object.keys(body)) if (ALLOW.includes(k)) updates[`settings/${k}`] = body[k];
  if (!Object.keys(updates).length) throw new HttpError(400, "no_valid_keys");
  const whole = (v) => Number.isInteger(v) && v >= 0 && v <= 10000000;
  if (("referralReward" in body && !whole(body.referralReward)) || ("referralMinDeal" in body && !whole(body.referralMinDeal))
    || ("referralEnabled" in body && typeof body.referralEnabled !== "boolean")
    || ("referralTrigger" in body && !["first_deal", "kyc"].includes(body.referralTrigger))) throw new HttpError(400, "invalid_referral_settings");
  if ("frozen" in body && typeof body.frozen !== "boolean") throw new HttpError(400, "invalid_settings");
  const NUM = ["minDeposit", "maxDeposit", "minWithdraw", "maxWithdraw", "proPrice", "proDurationDays", "maxDailyBuy", "autoReleaseHours", "transferTtlMinutes"];
  const num = (v, max) => Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= max;
  if (("commission" in body && !num(body.commission, 50)) || NUM.some((k) => k in body && !num(body[k], 1e9))) throw new HttpError(400, "invalid_settings");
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
  if (action === "approve" || action === "reject") {
    if (!(await setPostStatus(env, postId, action === "approve" ? "active" : "deleted"))) throw new HttpError(409, "post_sold");
  } else if (action === "feature") updates[`posts/${postId}/featured`] = true;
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
  const own = (u) => typeof u === "string" && new RegExp("^private:" + uid + "/(id_front|id_back|selfie_[0-9])$").test(u);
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
  if (existingOwner && existingOwner !== uid) {
    await secOnce(env, `kyc_${uid}`, "duplicate_kyc", uid, "رقم هوية مستخدم في حساب آخر").catch(() => {});
    throw new HttpError(409, "duplicate_kyc_id");
  }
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
    const bonus = opId("kyc_referral", targetUid);
    await openDecision(env, bonus, "kyc_referral", { uid: targetUid }, [targetUid]);
    await rtdbPatch(env, "", {
      [`user_verifications/${targetUid}/status`]: "approved", [`user_verifications/${targetUid}/reviewedAt`]: now,
      [`user_verifications/${targetUid}/reviewedBy`]: uid, [`users/${targetUid}/kycStatus`]: "approved", [`users/${targetUid}/verified`]: true
    });
    await writePublicProfile(env, targetUid, { verified: true });
    await notify(env, targetUid, "تم توثيق حسابك", "أصبح حسابك موثقاً ويمكنك السحب والبيع بحدود أعلى.");
    await runOp(env, bonus, true).catch((e) => console.error("[referral]", e)); /* يكمله cron */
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
  const done = [];
  if (type === "posts") {
    if (!["approve", "reject", "feature", "unfeature"].includes(action)) throw new HttpError(400, "invalid_action");
    for (const pid of ids) {
      if (action === "approve" || action === "reject") {
        if (!(await setPostStatus(env, pid, action === "approve" ? "active" : "deleted"))) continue;
      } else if (action === "feature") updates[`posts/${pid}/featured`] = true;
      else updates[`posts/${pid}/featured`] = false;
      count++; done.push(pid);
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
  for (const id of type === "posts" ? done : ids) {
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
  const idem = (request.headers.get("X-Idempotency-Key") || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 60);
  if (!idem) throw new HttpError(400, "idempotency_required");
  const key = `adj_${idem}`;
  /* المفتاح نفسه لمبلغ أو مستخدم مختلف مرفوض */
  const pending = await rtdbGet(env, `settlements_open/${key}`);
  const done = await rtdbGet(env, `ledger/${targetUid}/${key}`);
  if ((pending && (pending.args?.uid !== targetUid || pending.args?.amount !== n)) || (done && done.amount !== n)) throw new HttpError(409, "state_conflict");
  await debitRequest(env, key, targetUid, "adjust", async () => ({ args: { op: key, uid: targetUid, amount: n, reason: reason.slice(0, 200), actor: uid, requestId }, uids: [targetUid] }));
  return json({ ok: true, newBalance: Number(await rtdbGet(env, `users/${targetUid}/balance`)) || 0 }, 200, cors);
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
  const hasLinkOrMarkup = /(?:https?:\/\/|ftp:\/\/|www\.|mailto:|javascript\s*:|data\s*:|<\s*\/?\s*(?:script|iframe|object|embed|svg|img)\b)/i.test(text);
  if (hasLinkOrMarkup && !isAllowedDamanChatLink(text)) throw new HttpError(400, "chat_links_or_markup_not_allowed");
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
  const made = await createOnce(env, `promo_codes/${code.toUpperCase()}`, { amount, status: "active", createdAt: Date.now(), targetUser: targetUser || null, expiresAt, createdBy: uid });
  if (!made.ok) throw new HttpError(409, "code_exists");
  await audit(env, uid, "admin_promo_create", `code=${code.toUpperCase()} amount=${amount}`, requestId);
  return json({ ok: true, code: code.toUpperCase() }, 200, cors);
}

async function hasOpenOps(env, uid) {
  for (const [key, raw] of Object.entries((await rtdbGet(env, "settlements_open")) || {})) {
    if (!raw) continue;
    if (raw.uids?.includes(uid)) return true;
    if (raw.uids) continue;
    const e = readEntry(key, raw);
    if (e.kind === "review" && (await rtdbGet(env, `${e.args.node}/${e.args.id}/userId`)) === uid) return true;
    if (e.kind === "pay" || e.kind === "deal") {
      const rec = await rtdbGet(env, e.kind === "deal" ? `deals/${e.args.dealId}` : `${e.args.node}/${e.args.id}`);
      if (rec && (rec.buyerId === uid || rec.sellerId === uid || rec.pay?.some((p) => p.uid === uid))) return true;
    }
  }
  return false;
}

async function handleAdminDeleteAccount(ctx) {
  const { env, uid, role, request, cors, requestId } = ctx;
  if (role !== "owner") throw new HttpError(403, "owner_only");
  await rateLimit(env, uid, "admin_adjust");
  const { targetUid } = await request.json().catch(() => ({}));
  if (!isId(targetUid)) throw new HttpError(400, "invalid_uid");
  const user = await rtdbGet(env, `users/${targetUid}`);
  if (!user) throw new HttpError(404, "user_not_found");
  const lock = v => rtdbPatch(env, "", { [`users/${targetUid}/suspended`]: v });
  await lock(true);
  const has = async (node, test) => Object.values((await rtdbGet(env, node)) || {}).some(x => x && test(x));
  const pending = x => x.userId === targetUid && x.status === "pending";
  const party = (x) => x.buyerId === targetUid || x.sellerId === targetUid;
  const unpaid = (r) => r?.pay && !r.paidAt && r.pay.some((p) => p.uid === targetUid);
  const unsettledDeal = (x) => (party(x) && (["held", "delivered", "disputed"].includes(x.status) || (x.pay && !x.paidAt))) || Object.values(x.refunds || {}).some(unpaid);
  /* الترتيب مقصود: الرصيد ثم العمليات المفتوحة ثم السجلات */
  if (Number(await rtdbGet(env, `users/${targetUid}/balance`)) > 0 || await hasOpenOps(env, targetUid) || await has("deposits", pending) || await has("withdrawals", pending)
    || await has("deals", unsettledDeal))
  { await lock(!!user.suspended); throw new HttpError(409, "has_funds_or_open_operations"); }
  const updates = {
    [`users/${targetUid}`]: null, [`public_profiles/${targetUid}`]: null, [`notifications/${targetUid}`]: null,
    [`user_chats/${targetUid}`]: null, [`user_verifications/${targetUid}`]: null,
    [`followers/${targetUid}`]: null,
    [`ratings/${targetUid}`]: null, [`user_likes/${targetUid}`]: null,
    [`referrals/${targetUid}`]: null, [`profile_views/${targetUid}`]: null, [`push_subs/${targetUid}`]: null
  };
  if (user.refCode) updates[`referral_codes/${user.refCode}`] = null;
  if (user.referredBy) updates[`referrals/${user.referredBy}/${targetUid}`] = null;
  const idHash = await rtdbGet(env, `user_verifications/${targetUid}/idHash`);
  if (idHash && (await rtdbGet(env, `kyc_ids/${idHash}`)) === targetUid) updates[`kyc_ids/${idHash}`] = null;
  const posts = (await rtdbGet(env, "posts")) || {};
  let postCount = 0;
  for (const k of Object.keys((await rtdbGet(env, `private_files/${targetUid}`)) || {})) if (/^(id|selfie)/.test(k)) updates[`private_files/${targetUid}/${k}`] = null;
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
  const key = opId("deals", dealId);
  await runOp(env, key, true);
  const deal = await rtdbGet(env, `deals/${dealId}`);
  if (!deal) throw new HttpError(404, "deal_not_found");
  if (deal.status === "cancelled" && deal.pay?.[0]?.type === "admin_deal_cancel_refund") return json({ ok: true }, 200, cors);
  if (!["held", "delivered"].includes(deal.status)) throw new HttpError(400, "invalid_state");
  await openDecision(env, key, "deal", { dealId }, [deal.buyerId, deal.sellerId]);
  const claimed = await claimDeal(env, dealId, (d) => ["held", "delivered"].includes(d.status) ? { status: "cancelled", decidedAt: Date.now(), requestId, cancelReason: String(reason || "").slice(0, 200), pay: [{ uid: d.buyerId, amount: Number(d.amount) || 0, type: "admin_deal_cancel_refund", actor: uid }] } : null);
  if (!claimed) throw new HttpError(409, "state_conflict");
  await runOp(env, key, true);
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

// ═══ PRIVACY-AWARE USAGE METRICS ═══
async function handleUsageTrack(ctx) {
  const { env, uid, request, cors } = ctx;
  const body = await request.json().catch(() => ({}));
  const seconds = Number(body.seconds || 0);
  const visit = body.visit === true;
  const install = body.install === true;
  const eventId = typeof body.eventId === "string" && /^[A-Za-z0-9_-]{12,80}$/.test(body.eventId) ? body.eventId : null;
  if (!eventId || !Number.isInteger(seconds) || seconds < 0 || seconds > 120 || (!visit && !install && seconds === 0))
    throw new HttpError(400, "invalid_usage_metrics");
  await rateLimit(env, uid, "usage_track");
  const now = Date.now();
  const accepted = await etagTransaction(env, `usage_metrics/${uid}`, (cur) => {
    const value = cur || { seconds: 0, visits: 0, installReports: 0, firstAt: now, events: {} };
    const events = value.events && typeof value.events === "object" ? value.events : {};
    if (events[eventId]) return { write: false };
    const nextEvents = { ...events, [eventId]: now };
    for (const key of Object.keys(nextEvents).sort((a, b) => nextEvents[a] - nextEvents[b]).slice(0, Math.max(0, Object.keys(nextEvents).length - 24))) delete nextEvents[key];
    return { write: true, value: {
      ...value, events: nextEvents,
      seconds: Math.min(31536000, (Number(value.seconds) || 0) + seconds),
      visits: Math.min(1000000, (Number(value.visits) || 0) + (visit ? 1 : 0)),
      installReports: Math.min(1000, (Number(value.installReports) || 0) + (install ? 1 : 0)),
      lastAt: now
    }};
  });
  if (!accepted.ok) return json({ ok: true, duplicate: true }, 200, cors);
  await etagTransaction(env, "usage_summary", (cur) => {
    const value = cur || { seconds: 0, visits: 0, installReports: 0 };
    return { write: true, value: {
      seconds: Math.min(900000000000, (Number(value.seconds) || 0) + seconds),
      visits: Math.min(1000000000, (Number(value.visits) || 0) + (visit ? 1 : 0)),
      installReports: Math.min(1000000, (Number(value.installReports) || 0) + (install ? 1 : 0)),
      updatedAt: now
    }};
  });
  return json({ ok: true }, 200, cors);
}

async function handleOwnerUsageSummary(ctx) {
  const { env, uid, role, cors } = ctx;
  if (role !== "owner") throw new HttpError(403, "owner_only");
  await rateLimit(env, uid, "general");
  const summary = (await rtdbGet(env, "usage_summary")) || {};
  return json({ ok: true, summary: {
    seconds: Number(summary.seconds) || 0,
    visits: Number(summary.visits) || 0,
    installReports: Number(summary.installReports) || 0,
    updatedAt: Number(summary.updatedAt) || null
  }}, 200, cors);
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
    if (left(env) < 4) break;
    try {
      const key = opId("deals", dealId);
      await openDecision(env, key, "deal", { dealId }, [deal.buyerId, deal.sellerId]);
      const claimed = await claimDeal(env, dealId, (d) => d.status === "delivered" && d.transferOpenedAt ? { status: "completed", decidedAt: Date.now(), pay: [{ uid: d.sellerId, amount: (Number(d.amount) || 0) - (Number(d.commission) || 0), type: "deal_auto_complete", actor: "cron" }] } : null);
      /* القرار محفوظ؛ إن ضاق المتسع يكمله cronResume */
      if (claimed && left(env) >= OP_COST) await runOp(env, key, true);
    } catch (e) { console.error(`[auto_release ${dealId}]`, e); }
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
    if (left(env) < 12) break;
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
  /* تُقرأ أولاً: عملية تكتمل أثناء القراءة تبقى ظاهرة هنا أو في deals */
  const open = (await rtdbGet(env, "settlements_open")) || {};
  const posts = (await rtdbGet(env, "posts")) || {};
  const deals = (await rtdbGet(env, "deals")) || {};
  const dealsByPost = new Map();
  for (const [dealId, d] of Object.entries(deals)) if (d?.postId) dealsByPost.set(d.postId, d);
  const updates = {};
  let releasedCount = 0;
  for (const [postId, p] of Object.entries(posts)) {
    /* إعلان محجوز لعملية شراء لم تكتمل لا يُحرَّر */
    if (p.status === "sold" && p.buyerId && !open[`buy_${p.claimOp}`] && !dealsByPost.has(postId) && Date.now() - (p.soldAt || 0) > 600000) {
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
  const missing = {};
  for (const [dealId, d] of Object.entries(deals)) {
    if (!d) continue;
    if (d.status === "completed" && d.sellerId) { const s = ledgersByUid[d.sellerId]; if (!s || !s.has(dealId)) (missing[`audit_logs/ml_${dealId}`] = { action: "reconcile_missing_ledger", actor: "cron", detail: `deal=${dealId} status=${d.status} seller=${d.sellerId}`, at: Date.now(), requestId: "cron" }); }
    if ((d.status === "refunded" || d.status === "cancelled") && d.buyerId) { const b = ledgersByUid[d.buyerId]; if (!b || !b.has(dealId)) (missing[`audit_logs/ml_${dealId}`] = { action: "reconcile_missing_ledger", actor: "cron", detail: `deal=${dealId} status=${d.status} buyer=${d.buyerId}`, at: Date.now(), requestId: "cron" }); }
  }
  if (Object.keys(missing).length) await rtdbPatch(env, "", missing);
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

async function cronMismatch(env) {
  const gate = await etagTransaction(env, "push_throttle/cron/mismatch", c => c && Date.now() - c < 86400000 ? { write: false } : { write: true, value: Date.now() });
  if (!gate.ok) return;
  const refs = new Set(Object.values((await rtdbGet(env, "ledger")) || {}).flatMap(u => Object.values(u).map(e => `${e.type}:${e.refId}`)));
  const alerts = {};
  for (const [node, status, types] of [["deposits", "approved", ["deposit_approved"]], ["withdrawals", "rejected", ["withdraw_refund"]],
    ["deals", "completed", ["deal_completed", "deal_auto_complete", "dispute_settle_seller", "dispute_split_seller"]], ["deals", "cancelled", ["deal_cancelled_refund", "admin_deal_cancel_refund"]], ["deals", "refunded", ["dispute_refund"]]])
    for (const [id, x] of Object.entries((await rtdbGet(env, node)) || {}))
      if (x?.status === status && !types.some(t => refs.has(`${t}:${id}`)))
        alerts[`audit_logs/mm_${node}_${id}`] = { action: "mismatch_alert", actor: "cron", detail: `${node}/${id} ${status} بلا سجل معاملة، راجعه يدوياً`, at: Date.now() };
  if (Object.keys(alerts).length) await rtdbPatch(env, "", alerts);
}

/* نزاعات عالقة من النسخة السابقة: صفقة disputed بلا سجل نزاع */
async function cronOrphanDisputes(env) {
  const disputes = (await rtdbGet(env, "disputes")) || {}, alerts = {};
  for (const [id, d] of Object.entries((await rtdbGet(env, "deals")) || {})) {
    if (d?.status !== "disputed" || d.disputeData || disputes[d.disputeId]) continue;
    alerts[`audit_logs/orphan_${id}`] = { action: "orphan_dispute_alert", actor: "cron", detail: `deals/${id} disputed بلا سجل نزاع، راجعها يدوياً`, at: Date.now() };
  }
  if (Object.keys(alerts).length) await rtdbPatch(env, "", alerts);
}

/* تشغيل كل دقيقة: عمل صيانة واحد بالتناوب، ثم العمليات المالية بما تبقى من الميزانية */
async function runCron(env) {
  const upkeep = [
    ["stale_transfer", cronDeleteStaleTransfer], ["mismatch", cronMismatch], ["reconcile", cronReconcile], ["orphan_disputes", cronOrphanDisputes],
    ["cleanup_uploads", cronCleanupUploads], ["cleanup_idempotency", cronCleanupIdempotency], ["cleanup_rate_limits", cronCleanupRateLimits],
    ["cleanup_post_views", cronCleanupPostViews], ["resync_expired_pro", cronResyncExpiredPro], ["unban", cronUnban]
  ];
  const turn = upkeep[Math.floor(Date.now() / 300000) % upkeep.length];
  const failed = [];
  for (const [name, fn] of [turn, ["resume_settlements", cronResume], ["auto_release", cronAutoRelease]]) {
    try { await fn(env); } catch (e) { console.error(`[cron ${name}]`, e); failed.push(name); }
  }
  await rtdbPut(env, "ops_status/cron", { at: Date.now(), failed }).catch(() => {});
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

// ═══ LEGACY PRIVATE IDENTITY (قراءة فقط: لفتح صور رُفعت بعبارة مرور قبل 2.3.3) ═══
async function handlePrivateIdentity(ctx) {
  const { env, uid, request, cors } = ctx;
  await rateLimit(env, uid, "private_identity");
  const body = await request.json().catch(() => ({}));
  if (body.action !== "get") throw new HttpError(400, "invalid_action");
  const own = await rtdbGet(env, `private_identities/${uid}`);
  return json({ ok: true, registered: !!own, publicKey: own?.publicKey || null, encryptedPrivateKey: own?.encryptedPrivateKey || null }, 200, cors);
}

async function handleFile(ctx) {
  const { env, uid, role, request, cors, requestId } = ctx;
  const { ref } = await request.json().catch(() => ({}));
  const m = /^private:([A-Za-z0-9_-]{1,64})\/([A-Za-z0-9_-]{1,64})$/.exec(ref || "");
  if (!m) throw new HttpError(400, "invalid_ref");
  const [, fileOwnerUid, name] = m;
  const file = await rtdbGet(env, `private_files/${fileOwnerUid}/${name}`);
  if (!file) throw new HttpError(404, "not_found");

  // Chat attachments are readable only by the two parties in the recorded chat;
  // other private media remains restricted to uploader and platform owner.
  // Support, accountants, and super-admins do not receive private-image access by role.
  const isOwner = role === "owner";
  const chat = file.chatId ? await rtdbGet(env, `chats/${file.chatId}`) : null;
  const chatParty = !!chat && (chat.buyerId === uid || chat.sellerId === uid);
  const allowed = fileOwnerUid === uid || isOwner || chatParty;
  if (!allowed) throw new HttpError(403, "forbidden");
  if (isOwner && fileOwnerUid !== uid) {
    await audit(env, uid, /^(id_|selfie_)/.test(name) ? "view_identity" : "view_private_file",
      `user=${fileOwnerUid} file=${name}`, requestId);
  }
  if (file.encrypted === true) {
    if (!file.record || file.record.version !== 1 || !file.record.envelopes ||
        typeof file.record.envelopes[uid] !== "string") throw new HttpError(403, "not_encrypted_recipient");
    return json({ ok: true, encrypted: true, record: file.record }, 200, cors);
  }
  if (typeof file.sealed === "string") {
    let data;
    try { data = await openFile(env, `private_files/${fileOwnerUid}/${name}`, file); }
    catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(500, "file_decrypt_failed"); }
    return json({ ok: true, data, mime: file.mime }, 200, cors);
  }
  // Legacy plaintext records remain readable only to the uploader or platform owner.
  return json({ ok: true, data: file.data, mime: file.mime, legacyPlaintext: true }, 200, cors);
}

const MONEY_RE = /^\/(admin-adjust-balance|admin-credit-promo|payment-methods|withdraw-review|deposit-review|dispute-decide|backup)$/;
const ipHits = new Map(); /* حماية تقريبية لكل نسخة من الـ Worker */
function ipLimit(request) {
  const ip = request.headers.get("CF-Connecting-IP") || "?", m = Math.floor(Date.now() / 60000);
  if (ipHits.size > 5000) ipHits.clear();
  const c = ipHits.get(ip);
  if (!c || c.m !== m) { ipHits.set(ip, { m, n: 1 }); return true; }
  return ++c.n <= 180;
}
const authAge = (t) => { try { return Date.now() / 1000 - JSON.parse(atob(t.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).auth_time; } catch { return Infinity; } };
const ADMIN_RE = /^\/(backup$|admin-|ops$|dispute-decide|deposit-review|withdraw-(review|claim)|staff-read|support-user-summary|settings$|payment-methods|user-action|post-action|kyc-review|owner-usage-summary|push-broadcast)/;
const stamp = () => `${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
async function secEvent(env, type, uid, detail) {
  await rtdbPut(env, `security_events/${stamp()}`, { at: Date.now(), type, uid, detail });
  await notifyStaff(env, ["owner"], "🚨 نشاط مشبوه", `${type}: ${detail}`.slice(0, 120), "dash");
}
async function secOnce(env, key, type, uid, detail) {
  const r = await etagTransaction(env, `sec_seen/${key}`, (at) => at > Date.now() - 3600000 ? { write: false } : { write: true, value: Date.now() });
  if (r.ok) await secEvent(env, type, uid, detail);
}
async function trackSignup(env, request, uid) {
  const ip = request.headers.get("CF-Connecting-IP");
  if (!ip) return;
  const h = (await hmac(env, "ip:" + ip)).slice(0, 24), now = Date.now();
  const r = await etagTransaction(env, `sec_ip/${h}`, (c) => {
    const v = c && c.since > now - 86400000 ? c : { since: now, n: 0 };
    return { write: true, value: { since: v.since, n: v.n + 1 } };
  });
  if (r.value.n >= 3) await secEvent(env, "multi_signup", uid, `${r.value.n} حسابات من نفس الشبكة خلال 24 ساعة (${request.cf?.country || "?"})`);
}
async function cfStats(env) {
  if (!env.CF_ANALYTICS_TOKEN) return null;
  const since = new Date().toISOString().slice(0, 10) + "T00:00:00Z"; /* الحد اليومي يبدأ منتصف الليل UTC */
  const query = `query($a:String!,$s:Time!){viewer{accounts(filter:{accountTag:$a}){workersInvocationsAdaptive(limit:2000,filter:{datetime_geq:$s}){sum{requests errors}quantiles{cpuTimeP99}dimensions{scriptName status datetimeHour}}}}}`;
  const r = await net(env, "https://api.cloudflare.com/client/v4/graphql", { method: "POST", headers: { Authorization: "Bearer " + env.CF_ANALYTICS_TOKEN, "Content-Type": "application/json" }, body: JSON.stringify({ query, variables: { a: "5bce6ddc11713bd5a3de30ecda693aa7", s: since } }) });
  const d = await r.json();
  const rows = d.data?.viewer?.accounts?.[0]?.workersInvocationsAdaptive;
  if (!rows) return { error: d.errors?.[0]?.message || "analytics_" + r.status };
  const out = { requests: 0, errors: 0, cpuP99: 0, exceeded: 0, hours: Array(new Date().getUTCHours() + 1).fill(0) };
  for (const x of rows) {
    out.requests += x.sum.requests; out.hours[new Date(x.dimensions.datetimeHour).getUTCHours()] += x.sum.requests; out.errors += x.sum.errors;
    if (/exceeded/i.test(x.dimensions.status)) out.exceeded += x.sum.requests;
    if (x.dimensions.scriptName === "daman-api" && x.dimensions.status === "success") out.cpuP99 = Math.max(out.cpuP99, x.quantiles.cpuTimeP99 / 1000);
  }
  return out;
}
async function handleOps(ctx) {
  const { env, role, cors } = ctx;
  if (role !== "owner") throw new HttpError(403, "owner_only");
  const last = async (p, n) => {
    const r = await net(env, `${dbUrl(env, p)}&orderBy=%22%24key%22&limitToLast=${n}`);
    if (!r.ok) throw new HttpError(500, "db_query");
    return Object.values((await r.json()) || {}).reverse();
  };
  const t = Date.now();
  const cron = await rtdbGet(env, "ops_status/cron");
  const dbMs = Date.now() - t;
  const [open, errors, events] = await Promise.all([last("settlements_open", 100), last("error_logs", 20), last("security_events", 30)]);
  return json({ ok: true, cf: await cfStats(env).catch((e) => ({ error: String(e.message) })), version: VERSION, frozen: (await rtdbGet(env, "settings/frozen")) === true, dbMs, cron, open: open.length, stuck: open.filter((o) => o.at < Date.now() - 600000).length, errors, events }, 200, cors);
}
async function handleBackup(ctx) {
  const { env, uid, role, cors, requestId } = ctx;
  if (role !== "owner") throw new HttpError(403, "owner_only");
  const r = await net(env, dbUrl(env, ""));
  if (!r.ok) throw new HttpError(500, "db_read");
  await audit(env, uid, "backup_download", "", requestId);
  return new Response(r.body, { headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...cors } });
}
async function cronUnban(env) {
  const r = await net(env, `${dbUrl(env, "users")}&orderBy=%22banUntil%22&startAt=1&endAt=${Date.now()}&limitToFirst=5`);
  if (!r.ok) throw new Error("unban_query");
  for (const id of Object.keys((await r.json()) || {})) {
    await rtdbPatch(env, "", { [`users/${id}/suspended`]: false, [`users/${id}/banUntil`]: null, [`users/${id}/banReason`]: null });
    await writePublicProfile(env, id, { suspended: false });
  }
}

const ROUTES = {
  "/ops": { handler: handleOps, auth: true },
  "/backup": { handler: handleBackup, auth: true },
  "/file": { handler: handleFile, auth: true },
  "/private-identity": { handler: handlePrivateIdentity, auth: true },
  "/my-dashboard": { handler: handleDashboard, auth: true },
  "/push-key": { handler: handlePushKey, auth: true },
  "/push-subscribe": { handler: handlePushSubscribe, auth: true },
  "/push-unsubscribe": { handler: handlePushUnsubscribe, auth: true },
  "/tutorials": { handler: handleTutorials, auth: true },
  "/support-state": { handler: handleSupportState, auth: true },
  "/support-admin": { handler: handleSupportAdmin, auth: true },
  "/chat-link-preview": { handler: handleChatLinkPreview, auth: true },
  "/support-card": { handler: handleSupportCard, auth: true },
  "/support-quick-replies": { handler: handleSupportQuickReplies, auth: true },
  "/push-message": { handler: handlePushMessage, auth: true },
  "/push-broadcast": { handler: handlePushBroadcast, auth: true },
  "/track-profile": { handler: handleTrackProfile, auth: true },
  "/post-edit": { handler: (c) => ownerPostChange(c, false), auth: true },
  "/post-delete": { handler: (c) => ownerPostChange(c, true), auth: true },
  "/track-view": { handler: handleTrackView, auth: true },
  "/usage-track": { handler: handleUsageTrack, auth: true },
  "/owner-usage-summary": { handler: handleOwnerUsageSummary, auth: true },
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
  "/support-user-summary": { handler: handleSupportUserSummary, auth: true },
  "/staff-read": { handler: handleStaffRead, auth: true },
  "/withdraw-claim": { handler: handleWithdrawClaim, auth: true },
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
    const env = { ...baseEnv, outbox: [], used: 0 };
    const requestId = crypto.randomUUID();
    const url = new URL(request.url);
    const path = url.pathname;
    const { headers: corsH, allowed } = corsHeaders(request, env);
    if (request.method === "OPTIONS") return new Response(null, { status: allowed ? 204 : 403, headers: corsH });
    if (path === "/health" && request.method === "GET") return handleHealth(env, corsH);
    if (!allowed) return json({ error: "cors", requestId }, 403, corsH);
    const route = ROUTES[path];
    if (!route) return json({ error: "not_found", requestId }, 404, corsH);
    if (request.method !== "POST") return json({ error: "method_not_allowed", requestId }, 405, corsH);
    const ref = (request.headers.get("X-Idempotency-Key") || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);
    console.log(`[${requestId}] ${path} ref=${ref}`);
    try {
      if (!ipLimit(request)) throw new HttpError(429, "rate_limited");
      let uid = null, user = null, role = null;
      if (route.auth) {
        const authHeader = request.headers.get("Authorization") || "";
        const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
        if (!token) throw new HttpError(401, "unauthorized");
        user = await verifyIdToken(env, token);
        if (!user) throw new HttpError(401, "invalid_token");
        uid = user.localId;
        /* STAFF_UIDS (اختياري): قائمة معرّفات مفصولة بفواصل لفريق الإشراف. بدونها يبقى السلوك للمالك فقط */
        const staffUids = String(env.STAFF_UIDS || "").split(",").map((x) => x.trim()).filter(Boolean);
        role = uid === env.OWNER_UID || staffUids.includes(uid) ? await getAdminRole(env, uid) : null;
        if (!role && ADMIN_RE.test(path)) {
          await secOnce(env, `adm_${uid}`, "admin_probe", uid, path).catch(() => {});
          throw new HttpError(403, "forbidden");
        }
      }
      if (MONEY_RE.test(path) && !(authAge(request.headers.get("Authorization").slice(7)) < 43200)) throw new HttpError(401, "reauth_required");
      if ((path === "/buy" || path === "/withdraw") && (await rtdbGet(env, "settings/frozen")) === true) throw new HttpError(503, "service_frozen");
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
      await rtdbPut(env, `error_logs/${stamp()}`, { at: Date.now(), path, requestId, msg: String(e?.message || e).replace(/auth=[^&\s]+/g, "auth=***").slice(0, 200) }).catch(() => {});
      return json({ error: "server_error", requestId }, 500, corsH);
    }
  },
  async scheduled(event, baseEnv, ctx) {
    const env = { ...baseEnv, outbox: [], used: 0 };
    await runCron(env);
    if (left(env) >= 12) await remindStaff(env).catch((e) => console.error("[remind]", e));
    await flushPush(env);
  }
};
