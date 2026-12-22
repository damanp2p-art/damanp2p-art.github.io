/* DAMAN P2P • v1.6.3 • Frontend core
   CSP-safe: no inline handlers, all user text escaped.
   E2EE: buyer ECDH P-256 key in IndexedDB; seller encrypts with AES-256-GCM.
*/

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, signInWithPopup,
  onAuthStateChanged, signOut
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getDatabase, ref, get, set, update, push, onValue,
  query, orderByChild, limitToLast, remove
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

/* ═══════════════════════════════════════════════════════════════
   1) CONFIG — عدّل WORKER_URL فقط
   ═══════════════════════════════════════════════════════════════ */
const FIREBASE_CONFIG = {
  apiKey: "AIzaSyCmhd2_F0YPz5gMhaUo59iz16WBKwlXm58",
  authDomain: "daman-a1471.firebaseapp.com",
  databaseURL: "https://daman-a1471-default-rtdb.firebaseio.com",
  projectId: "daman-a1471",
  appId: "1:76821040266:web:c79583aefa663084f6b173"
};

// ⚠️ استبدل هذا برابط الـWorker الخاص بك من Cloudflare Workers
const WORKER_URL = "https://daman-api.YOUR-SUBDOMAIN.workers.dev";

const VERSION = "1.6.3";
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const IMG_RE = /^https:\/\/[a-z0-9-]+\.ibb\.co\/[A-Za-z0-9_\-/.]+$/i;
const ALLOWED_GAMES_FALLBACK = ["PUBG", "Free Fire", "Call of Duty", "Roblox", "Fortnite"];

/* ═══════════════════════════════════════════════════════════════
   2) Firebase init
   ═══════════════════════════════════════════════════════════════ */
const app = initializeApp(FIREBASE_CONFIG);
const auth = getAuth(app);
const db = getDatabase(app);
const R = (p) => ref(db, p);

/* ═══════════════════════════════════════════════════════════════
   3) State
   ═══════════════════════════════════════════════════════════════ */
const state = {
  user: null,            // Firebase auth user
  profile: null,         // users/{uid} snapshot
  settings: {},
  route: { name: "feed", param: null },
  unsubs: [],
  feedFilter: { q: "", game: "all", sort: "new" },
  postsCache: [],
  tickerTimer: null,
  vipTimer: null,
  vipIndex: 0,
  vipPosts: [],
  currentChatId: null,
  currentChatUnsubs: [],
  chatTimer: null,
  currentPost: null,
  galleryIndex: 0,
  walletTab: "main",
  addImages: [],
  notifUnsub: null,
  chatsUnsub: null,
  profileUnsub: null,
  dealsByChat: {}
};

/* ═══════════════════════════════════════════════════════════════
   4) Utils
   ═══════════════════════════════════════════════════════════════ */
const $ = (id) => document.getElementById(id);

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

function safeImg(u) {
  return typeof u === "string" && IMG_RE.test(u) ? u : "";
}

function isId(s) {
  return typeof s === "string" && ID_RE.test(s);
}

function fmtSDG(n) {
  const num = Number(n) || 0;
  return num.toLocaleString("ar-EG") + " ج";
}

function timeAgo(t) {
  const d = Math.floor((Date.now() - Number(t || 0)) / 1000);
  if (d < 60) return "الآن";
  if (d < 3600) return Math.floor(d / 60) + " د";
  if (d < 86400) return Math.floor(d / 3600) + " س";
  return Math.floor(d / 86400) + " ي";
}

function fmtDate(t) {
  try {
    return new Date(Number(t)).toLocaleString("ar-EG", {
      dateStyle: "short", timeStyle: "short"
    });
  } catch { return "—"; }
}

function toast(title, icon = "success") {
  if (window.Swal) {
    Swal.fire({
      toast: true, position: "top-end", icon,
      title: esc(title), showConfirmButton: false, timer: 2200,
      timerProgressBar: true
    });
  }
}

function alertErr(msg) {
  if (window.Swal) {
    Swal.fire({
      icon: "error", title: "تعذر التنفيذ",
      text: String(msg || "حدث خطأ غير متوقع"),
      confirmButtonText: "حسناً"
    });
  }
}

async function confirmBox(title, text = "") {
  if (!window.Swal) return window.confirm(title);
  const r = await Swal.fire({
    icon: "question", title: esc(title),
    text: text ? String(text) : undefined,
    showCancelButton: true,
    confirmButtonText: "تأكيد",
    cancelButtonText: "إلغاء"
  });
  return r.isConfirmed;
}

function copyText(t) {
  if (!navigator.clipboard) return;
  navigator.clipboard.writeText(t).then(() => toast("تم النسخ")).catch(() => {});
}

function b64FromBuf(buf) {
  const bytes = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}
function bufFromB64(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/* ═══════════════════════════════════════════════════════════════
   5) API client (Worker)
   ═══════════════════════════════════════════════════════════════ */
async function api(path, body = {}, { idem = null, method = "POST" } = {}) {
  if (!state.user) throw new Error("يجب تسجيل الدخول أولاً");
  const token = await state.user.getIdToken();
  const headers = {
    "Content-Type": "application/json",
    "Authorization": "Bearer " + token
  };
  if (idem) headers["X-Idempotency-Key"] = idem;

  let res;
  try {
    res = await fetch(WORKER_URL + path, {
      method,
      headers,
      body: method === "GET" ? undefined : JSON.stringify(body)
    });
  } catch {
    throw new Error("تعذر الاتصال بالخادم — تحقق من الإنترنت");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const map = {
      insufficient_balance: "الرصيد غير كافٍ",
      post_unavailable: "الإعلان لم يعد متاحاً",
      cannot_buy_own_post: "لا يمكنك شراء إعلانك",
      already_acked: "تم فتح البيانات مسبقاً",
      invalid_state: "حالة الصفقة لا تسمح بهذا الإجراء",
      rate_limited: "طلبات كثيرة — انتظر قليلاً",
      forbidden: "لا تملك صلاحية لهذا الإجراء",
      account_suspended: "حسابك موقوف",
      kyc_required: "مطلوب توثيق الحساب أولاً",
      duplicate_receipt: "هذا الإيصال مستخدم مسبقاً",
      invalid_amount: "المبلغ غير صالح",
      below_min: "المبلغ أقل من الحد الأدنى",
      above_max: "المبلغ أعلى من الحد الأعلى",
      method_disabled: "طريقة الدفع غير مفعّلة حالياً",
      invalid_code: "الكود غير صالح",
      already_redeemed: "الكود مستخدم مسبقاً",
      expired: "انتهت صلاحية الكود",
      deal_not_completed: "لا يمكن التقييم قبل اكتمال الصفقة",
      already_rated: "قيّمت هذه الصفقة مسبقاً",
      not_party: "لا تملك صلاحية الوصول لهذه المحادثة",
      conflict: "تعارض في العملية — أعد المحاولة",
      request_in_progress: "العملية قيد التنفيذ — انتظر قليلاً",
      missing_idempotency_key: "خطأ داخلي في الطلب",
      invalid_reason: "السبب قصير جداً",
      not_eligible: "هذا الكود غير مخصص لحسابك"
    };
    throw new Error(map[data.error] || "فشل الطلب (" + (data.error || res.status) + ")");
  }
  return data;
}

/* ═══════════════════════════════════════════════════════════════
   6) Image compression + upload via Worker /upload
   ═══════════════════════════════════════════════════════════════ */
async function compressAndUpload(file, maxDim = 1280, quality = 0.82) {
  if (!file) throw new Error("لم يتم اختيار صورة");
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) {
    throw new Error("نوع الصورة يجب أن يكون JPG أو PNG أو WebP");
  }
  if (file.size > 15 * 1024 * 1024) throw new Error("الصورة كبيرة جداً (الحد 15MB قبل الضغط)");

  const dataUrl = await new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = () => reject(new Error("تعذر قراءة الصورة"));
    fr.readAsDataURL(file);
  });

  const img = await new Promise((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error("تعذر فتح الصورة"));
    i.src = dataUrl;
  });

  let { width, height } = img;
  if (width > maxDim || height > maxDim) {
    const r = Math.min(maxDim / width, maxDim / height);
    width = Math.round(width * r);
    height = Math.round(height * r);
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(img, 0, 0, width, height);

  const outDataUrl = canvas.toDataURL("image/jpeg", quality);
  const base64 = outDataUrl.split(",")[1];
  if (!base64) throw new Error("فشل ضغط الصورة");
  const approxBytes = Math.floor(base64.length * 0.75);
  if (approxBytes > 4.5 * 1024 * 1024) throw new Error("الصورة بعد الضغط أكبر من 4.5MB");

  const res = await api("/upload", { data: base64, mime: "image/jpeg" });
  if (!res.url || !safeImg(res.url)) throw new Error("رابط الصورة غير صالح");
  return res.url;
}

/* ═══════════════════════════════════════════════════════════════
   7) E2EE — IndexedDB + Web Crypto
   ═══════════════════════════════════════════════════════════════ */
const IDB_NAME = "daman-e2ee";
const IDB_STORE = "keys";

function idbOpen() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains(IDB_STORE)) d.createObjectStore(IDB_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(new Error("تعذر فتح تخزين المفاتيح"));
  });
}
async function idbGet(key) {
  const db = await idbOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, "readonly");
    const req = tx.objectStore(IDB_STORE).get(key);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(new Error("تعذر قراءة المفتاح"));
  });
}
async function idbSet(key, val) {
  const db = await idbOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, "readwrite");
    tx.objectStore(IDB_STORE).put(val, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(new Error("تعذر حفظ المفتاح"));
  });
}

async function ensureBuyerKey(chatId, uid) {
  const keyId = chatId + ":" + uid;
  let record = await idbGet(keyId);
  if (record && record.privateKey && record.publicKey) return record;

  const pair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveKey"]
  );
  const pubRaw = await crypto.subtle.exportKey("raw", pair.publicKey);
  const pubB64 = b64FromBuf(pubRaw);
  record = { privateKey: pair.privateKey, publicKey: pair.publicKey, pubB64, at: Date.now() };
  await idbSet(keyId, record);
  return record;
}

async function encryptHandover(chatId, buyerPubB64, payloadObj) {
  const buyerPubRaw = bufFromB64(buyerPubB64);
  const buyerPub = await crypto.subtle.importKey(
    "raw", buyerPubRaw,
    { name: "ECDH", namedCurve: "P-256" }, true, []
  );
  const eph = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" }, true, ["deriveKey"]
  );
  const aesKey = await crypto.subtle.deriveKey(
    { name: "ECDH", public: buyerPub },
    eph.privateKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt"]
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const enc = new TextEncoder();
  const plaintext = enc.encode(JSON.stringify(payloadObj));
  const aad = enc.encode(chatId);
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aad },
    aesKey, plaintext
  );
  const ephPubRaw = await crypto.subtle.exportKey("raw", eph.publicKey);
  const msg = "DMNENC1:" + JSON.stringify({
    k: b64FromBuf(ephPubRaw),
    i: b64FromBuf(iv),
    c: b64FromBuf(ct)
  });
  if (msg.length >= 1900) throw new Error("البيانات طويلة جداً — اختصر الملاحظات");
  return msg;
}

async function decryptHandover(chatId, buyerPrivateKey, msgText) {
  const raw = msgText.slice("DMNENC1:".length);
  const obj = JSON.parse(raw);
  const ephPub = await crypto.subtle.importKey(
    "raw", bufFromB64(obj.k),
    { name: "ECDH", namedCurve: "P-256" }, true, []
  );
  const aesKey = await crypto.subtle.deriveKey(
    { name: "ECDH", public: ephPub },
    buyerPrivateKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"]
  );
  const dec = new TextDecoder();
  const plainBuf = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: bufFromB64(obj.i), additionalData: new TextEncoder().encode(chatId) },
    aesKey, bufFromB64(obj.c)
  );
  return JSON.parse(dec.decode(plainBuf));
}

/* ═══════════════════════════════════════════════════════════════
   8) Auth & user profile listener
   ═══════════════════════════════════════════════════════════════ */
function randomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let s = "";
  for (let i = 0; i < 6; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return "DMN-" + s;
}

async function ensureUserRecord(user) {
  const uref = R("users/" + user.uid);
  const snap = await get(uref);
  if (snap.exists()) {
    // تحديث آخر ظهور (الحقل مسموح بالكتابة للمستخدم نفسه حسب قواعدنا النهائية)
    update(uref, {
      lastSeen: Date.now(),
      deviceInfo: navigator.userAgent.slice(0, 120)
    }).catch(() => {});
    return;
  }
  const baseName = (user.displayName || (user.email ? user.email.split("@")[0] : "مستخدم")).slice(0, 60);
  await set(uref, {
    name: baseName,
    email: user.email || "",
    createdAt: Date.now(),
    lastSeen: Date.now(),
    deviceInfo: navigator.userAgent.slice(0, 120),
    refCode: randomCode()
  });
}

function subscribeProfile(uid) {
  if (state.profileUnsub) state.profileUnsub();
  state.profileUnsub = onValue(R("users/" + uid), (snap) => {
    state.profile = snap.val() || null;
    updateHeaderBalance();
    // إن كنا في شاشة الحساب أو المحفظة، أعد الرسم
    if (state.route.name === "me" || state.route.name === "wallet") render();
  });
}

function subscribeUserBadges(uid) {
  // الإشعارات
  if (state.notifUnsub) state.notifUnsub();
  state.notifUnsub = onValue(query(R("notifications/" + uid), limitToLast(40)), (snap) => {
    const list = Object.values(snap.val() || {});
    const unread = list.filter((n) => !n.read).length;
    const badge = $("notif-badge");
    if (badge) {
      if (unread > 0) {
        badge.textContent = unread > 99 ? "+99" : String(unread);
        badge.classList.remove("hidden");
      } else {
        badge.classList.add("hidden");
      }
    }
  });

  // الدردشات
  if (state.chatsUnsub) state.chatsUnsub();
  state.chatsUnsub = onValue(R("user_chats/" + uid), (snap) => {
    const map = snap.val() || {};
    let unread = 0;
    for (const k of Object.keys(map)) unread += Number(map[k].unread || 0);
    const b = $("chats-badge");
    if (b) {
      if (unread > 0) {
        b.textContent = unread > 99 ? "+99" : String(unread);
        b.classList.remove("hidden");
      } else {
        b.classList.add("hidden");
      }
    }
    if (state.route.name === "chats") render();
  });
}

function updateHeaderBalance() {
  const chip = $("balance-chip");
  const txt = $("balance-text");
  if (!chip || !txt) return;
  if (!state.user || !state.profile) {
    chip.style.display = "none";
    return;
  }
  chip.style.display = "inline-flex";
  txt.textContent = fmtSDG(state.profile.balance || 0);
}

/* ═══════════════════════════════════════════════════════════════
   9) Theme toggle + SW registration + global nav
   ═══════════════════════════════════════════════════════════════ */
function applyThemeIcon() {
  const dark = document.documentElement.classList.contains("dark");
  $("icon-moon")?.classList.toggle("hidden", dark);
  $("icon-sun")?.classList.toggle("hidden", !dark);
}

function setupHeaderEvents() {
  $("btn-theme")?.addEventListener("click", () => {
    const dark = document.documentElement.classList.toggle("dark");
    try { localStorage.setItem("daman-theme", dark ? "dark" : "light"); } catch {}
    applyThemeIcon();
  });
  $("brand-link")?.addEventListener("click", () => navigate("feed"));
  $("btn-notifications")?.addEventListener("click", () => {
    if (!state.user) return navigate("me");
    showNotificationsSheet();
  });

  document.querySelectorAll("#nav .nav-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tab = btn.dataset.tab;
      if (!state.user && tab !== "feed") {
        toast("سجّل الدخول أولاً", "info");
        return;
      }
      navigate(tab);
    });
  });
}

function setActiveNav(tab) {
  document.querySelectorAll("#nav .nav-item").forEach((b) => {
    const on = b.dataset.tab === tab;
    b.classList.toggle("active", on);
    if (on) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
}

/* ═══════════════════════════════════════════════════════════════
   10) Router
   ═══════════════════════════════════════════════════════════════ */
function navigate(name, param = null) {
  state.route = { name, param };
  const hash = param ? `#${name}/${param}` : `#${name}`;
  if (location.hash !== hash) location.hash = hash;
  else render();
}

function parseHash() {
  const h = (location.hash || "#feed").replace(/^#/, "");
  const [name, ...rest] = h.split("/");
  const param = rest.join("/") || null;
  return { name: name || "feed", param };
}

window.addEventListener("hashchange", () => {
  state.route = parseHash();
  render();
  window.scrollTo({ top: 0, behavior: "instant" });
});

/* ═══════════════════════════════════════════════════════════════
   11) Render dispatcher
   ═══════════════════════════════════════════════════════════════ */
function clearLive() {
  state.unsubs.forEach((fn) => { try { fn(); } catch {} });
  state.unsubs = [];
  if (state.tickerTimer) { clearInterval(state.tickerTimer); state.tickerTimer = null; }
  if (state.vipTimer) { clearInterval(state.vipTimer); state.vipTimer = null; }
  if (state.chatTimer) { clearInterval(state.chatTimer); state.chatTimer = null; }
  state.currentChatUnsubs.forEach((fn) => { try { fn(); } catch {} });
  state.currentChatUnsubs = [];
}

async function loadSettings() {
  const snap = await get(R("settings"));
  state.settings = snap.val() || {};
  renderTicker();
  return state.settings;
}

function renderTicker() {
  const txt = (state.settings.tickerText || "").trim();
  const el = $("ticker");
  const inner = $("ticker-inner");
  if (!el || !inner) return;
  if (!txt) { el.classList.add("hidden"); return; }
  el.classList.remove("hidden");
  inner.textContent = txt + "   •   " + txt;
}

async function render() {
  clearLive();
  applyThemeIcon();
  const appEl = $("app");
  if (!appEl) return;

  if (!state.user) {
    if (state.route.name !== "feed" && state.route.name !== "post") {
      // اسمح بالتصفح كزائر للسوق فقط
    }
    if (["feed", "post"].includes(state.route.name)) {
      setActiveNav("feed");
      return renderFeed(appEl, true);
    }
    return renderAuth(appEl);
  }

  // موقوف
  if (state.profile && state.profile.suspended) {
    setActiveNav("");
    appEl.innerHTML = `
      <div class="empty-state">
        <i class="fa-solid fa-ban"></i>
        <h3>حسابك موقوف</h3>
        <p>${esc(state.profile.banReason || "تواصل مع الإدارة.")}</p>
        <button class="btn btn-ghost mt-2" data-action="signout">تسجيل الخروج</button>
      </div>`;
    return;
  }

  switch (state.route.name) {
    case "feed": return renderFeed(appEl, false);
    case "post": return renderPostDetail(appEl, state.route.param);
    case "add": return renderAddPost(appEl);
    case "chats": setActiveNav("chats"); return renderChatsList(appEl);
    case "chat": setActiveNav("chats"); return renderChat(appEl, state.route.param);
    case "wallet": setActiveNav("wallet"); return renderWallet(appEl);
    case "me": setActiveNav("me"); return renderMe(appEl);
    default: navigate("feed");
  }
}

/* ═══════════════════════════════════════════════════════════════
   12) Auth screen
   ═══════════════════════════════════════════════════════════════ */
function renderAuth(root) {
  setActiveNav("");
  root.innerHTML = `
    <div class="auth-screen">
      <div class="auth-card">
        <div class="auth-logo" aria-hidden="true">D</div>
        <h1 class="auth-title">ضمان DAMAN P2P</h1>
        <p class="auth-sub">سوق آمن لبيع وشراء حسابات الألعاب في السودان — الأموال محجوزة حتى تأكيد الاستلام.</p>
        <button type="button" class="auth-google" data-action="google-signin">
          <i class="fa-brands fa-google" style="color:#EA4335"></i>
          متابعة باستخدام Google
        </button>
        <p class="auth-terms">
          بالمتابعة أنت توافق على
          <a href="terms.html">الشروط والأحكام</a> و
          <a href="privacy.html">سياسة الخصوصية</a>.
        </p>
      </div>
    </div>`;
}

/* ═══════════════════════════════════════════════════════════════
   13) Feed / Market
   ═══════════════════════════════════════════════════════════════ */
function seededRandom(seed) {
  let s = seed >>> 0;
  return function () {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function renderFeed(root, guest) {
  setActiveNav("feed");
  root.innerHTML = `
    <div class="vip-slider hidden" id="vip-slider"></div>
    <div class="search-bar">
      <input type="search" id="feed-search" placeholder="ابحث عن لعبة أو وصف..." value="${esc(state.feedFilter.q)}" aria-label="بحث">
      <select id="feed-sort" style="width:auto;min-width:110px;margin:0" aria-label="ترتيب">
        <option value="new" ${state.feedFilter.sort === "new" ? "selected" : ""}>الأحدث</option>
        <option value="price_asc" ${state.feedFilter.sort === "price_asc" ? "selected" : ""}>الأرخص</option>
        <option value="price_desc" ${state.feedFilter.sort === "price_desc" ? "selected" : ""}>الأغلى</option>
      </select>
    </div>
    <div class="filters" id="feed-filters"></div>
    <div class="feed-grid" id="feed-grid">
      ${Array.from({ length: 6 }).map(() => `<div class="loading-skeleton skeleton-card"></div>`).join("")}
    </div>`;

  const sInput = $("feed-search");
  if (sInput) {
    let deb;
    sInput.addEventListener("input", () => {
      clearTimeout(deb);
      deb = setTimeout(() => {
        state.feedFilter.q = sInput.value.trim().toLowerCase();
        paintFeed();
      }, 220);
    });
  }
  $("feed-sort")?.addEventListener("change", (e) => {
    state.feedFilter.sort = e.target.value;
    paintFeed();
  });

  await loadSettings();
  const games = Array.isArray(state.settings.games) && state.settings.games.length
    ? state.settings.games : ALLOWED_GAMES_FALLBACK;

  const filterEl = $("feed-filters");
  if (filterEl) {
    filterEl.innerHTML = [
      `<button type="button" class="filter-chip ${state.feedFilter.game === "all" ? "active" : ""}" data-game="all">الكل</button>`,
      ...games.map((g) => `<button type="button" class="filter-chip ${state.feedFilter.game === g ? "active" : ""}" data-game="${esc(g)}">${esc(g)}</button>`)
    ].join("");
    filterEl.querySelectorAll(".filter-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        state.feedFilter.game = chip.dataset.game;
        filterEl.querySelectorAll(".filter-chip").forEach((c) => c.classList.toggle("active", c === chip));
        paintFeed();
      });
    });
  }

  // Listen to posts (limitToLast 150)
  const unsub = onValue(query(R("posts"), limitToLast(150)), (snap) => {
    const map = snap.val() || {};
    state.postsCache = Object.entries(map)
      .map(([id, p]) => ({ id, ...p }))
      .filter((p) => p.status === "active")
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    paintFeed();
    paintVipSlider();
  });
  state.unsubs.push(unsub);
}

function paintFeed() {
  const grid = $("feed-grid");
  if (!grid) return;
  const { q, game, sort } = state.feedFilter;
  let list = state.postsCache.slice();
  if (game !== "all") list = list.filter((p) => p.game === game);
  if (q) {
    list = list.filter((p) =>
      (p.game || "").toLowerCase().includes(q) ||
      (p.server || "").toLowerCase().includes(q) ||
      (p.desc || "").toLowerCase().includes(q) ||
      (p.sellerName || "").toLowerCase().includes(q)
    );
  }
  if (sort === "price_asc") list.sort((a, b) => (a.price || 0) - (b.price || 0));
  else if (sort === "price_desc") list.sort((a, b) => (b.price || 0) - (a.price || 0));
  else list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

  if (!list.length) {
    grid.innerHTML = `
      <div class="empty-state" style="grid-column:1/-1">
        <i class="fa-regular fa-folder-open"></i>
        <h3>لا توجد إعلانات حالياً</h3>
        <p>جرّب تغيير الفلاتر أو عد لاحقاً.</p>
      </div>`;
    return;
  }

  grid.innerHTML = list.slice(0, 60).map((p) => {
    const img = safeImg((p.photos && Object.values(p.photos)[0]) || "");
    const pro = p.sellerIsPro === true || p.featured === true;
    return `
      <button type="button" class="post-card" data-post-id="${esc(p.id)}">
        <div class="post-thumb">
          ${img ? `<img src="${esc(img)}" alt="${esc(p.game || "")}" loading="lazy" decoding="async">` : `<div class="empty-state" style="padding:30px"><i class="fa-regular fa-image"></i></div>`}
          <span class="post-tag">${esc(p.game || "")}</span>
          ${pro ? `<span class="post-featured"><i class="fa-solid fa-crown"></i> VIP</span>` : ""}
        </div>
        <div class="post-body">
          <div class="post-game">${esc(p.game || "")}</div>
          <div class="post-server">${esc(p.server || "—")}</div>
          <div class="post-price">${fmtSDG(p.price || 0)}</div>
          <div class="post-meta">
            <i class="fa-solid fa-user"></i>
            <span class="truncate">${esc(p.sellerName || "بائع")}</span>
          </div>
        </div>
      </button>`;
  }).join("");

  grid.querySelectorAll("[data-post-id]").forEach((el) => {
    el.addEventListener("click", () => navigate("post", el.dataset.postId));
  });
}

function paintVipSlider() {
  const el = $("vip-slider");
  if (!el) return;
  const window6h = Math.floor(Date.now() / (6 * 3600 * 1000));
  const vipPool = state.postsCache.filter((p) => p.sellerIsPro === true || p.featured === true);
  if (vipPool.length === 0) {
    el.classList.add("hidden");
    return;
  }
  const rnd = seededRandom(window6h * 2654435761);
  const shuffled = vipPool.slice().sort(() => rnd() - 0.5);
  state.vipPosts = shuffled.slice(0, 5);
  state.vipIndex = 0;
  el.classList.remove("hidden");
  drawVipSlide();
  if (state.vipTimer) clearInterval(state.vipTimer);
  state.vipTimer = setInterval(() => {
    state.vipIndex = (state.vipIndex + 1) % state.vipPosts.length;
    drawVipSlide();
  }, 5000);
}

function drawVipSlide() {
  const el = $("vip-slider");
  if (!el || !state.vipPosts.length) return;
  const p = state.vipPosts[state.vipIndex];
  const img = safeImg((p.photos && Object.values(p.photos)[0]) || "");
  el.innerHTML = `
    <span class="vip-badge"><i class="fa-solid fa-crown"></i> VIP</span>
    <div class="vip-slide" data-post-id="${esc(p.id)}" role="button" tabindex="0">
      ${img ? `<img src="${esc(img)}" alt="${esc(p.game || "")}" loading="lazy">` : ""}
      <div class="vip-info">
        <h3>${esc(p.game || "")} — ${esc(p.server || "")}</h3>
        <p class="truncate">${esc(p.desc || "")}</p>
        <div class="vip-price">${fmtSDG(p.price || 0)}</div>
      </div>
    </div>
    <div class="vip-dots">
      ${state.vipPosts.map((_, i) => `<button type="button" class="vip-dot ${i === state.vipIndex ? "active" : ""}" data-vip-dot="${i}" aria-label="شريحة ${i + 1}"></button>`).join("")}
    </div>`;
  el.querySelector(".vip-slide")?.addEventListener("click", () => navigate("post", p.id));
  el.querySelectorAll("[data-vip-dot]").forEach((dot) => {
    dot.addEventListener("click", () => {
      state.vipIndex = Number(dot.dataset.vipDot);
      drawVipSlide();
    });
  });
}

/* ═══════════════════════════════════════════════════════════════
   14) Post Detail
   ═══════════════════════════════════════════════════════════════ */
async function renderPostDetail(root, postId) {
  if (!isId(postId)) return navigate("feed");
  root.innerHTML = `<div class="spinner"></div>`;
  try {
    const snap = await get(R("posts/" + postId));
    const post = snap.val();
    if (!post) {
      root.innerHTML = `<div class="empty-state"><i class="fa-regular fa-folder-open"></i><h3>الإعلان غير موجود</h3><button class="btn btn-primary mt-2" data-action="go-feed">عودة للسوق</button></div>`;
      return;
    }
    state.currentPost = { id: postId, ...post };
    state.galleryIndex = 0;

    const photos = Object.values(post.photos || {}).filter(safeImg);
    const sellerSnap = await get(R("users/" + post.sellerId));
    const seller = sellerSnap.val() || {};

    const isOwner = state.user && state.user.uid === post.sellerId;
    const isFav = state.user
      ? (await get(R("favorites/" + state.user.uid + "/" + postId))).val() === true
      : false;

    const sellerPro = seller.proUntil && seller.proUntil > Date.now();
    const rating = Number(seller.ratingAvg || 0).toFixed(1);

    root.innerHTML = `
      <div class="card">
        <div class="post-detail-gallery" id="gallery">
          ${photos.length
            ? `<img src="${esc(photos[0])}" alt="${esc(post.game || "")}" id="gallery-img">`
            : `<div class="empty-state"><i class="fa-regular fa-image"></i></div>`}
          ${photos.length > 1 ? `
            <button type="button" class="gallery-nav prev" data-gallery="-1" aria-label="السابق"><i class="fa-solid fa-chevron-right"></i></button>
            <button type="button" class="gallery-nav next" data-gallery="1" aria-label="التالي"><i class="fa-solid fa-chevron-left"></i></button>
            <span class="gallery-indicator" id="gallery-ind">1 / ${photos.length}</span>` : ""}
        </div>

        <div class="post-detail-header">
          <div>
            <h1 class="post-detail-title">${esc(post.game || "")}</h1>
            <div class="text-muted" style="font-size:12px;font-weight:700">${esc(post.server || "—")} • ${timeAgo(post.createdAt)}</div>
          </div>
          <div class="post-detail-price">${fmtSDG(post.price || 0)}</div>
        </div>

        <div class="post-detail-desc">${esc(post.desc || "")}</div>

        <div class="safety-note">
          <i class="fa-solid fa-shield-halved"></i>
          <div>تأكد من الحساب قبل إتمام الدفع. لا تدفع ولا تتواصل خارج المنصة أبداً.</div>
        </div>

        <button type="button" class="seller-card" data-seller-id="${esc(post.sellerId)}">
          <div class="seller-avatar">${esc((post.sellerName || "؟").charAt(0))}</div>
          <div class="seller-info">
            <div class="seller-name">
              ${esc(post.sellerName || "بائع")}
              ${seller.verified ? `<i class="fa-solid fa-circle-check" style="color:var(--success)"></i>` : ""}
              ${sellerPro ? `<span class="badge badge-gold"><i class="fa-solid fa-crown"></i> VIP</span>` : ""}
            </div>
            <div class="seller-meta">
              ⭐ ${seller.ratingCount ? rating : "—"} • ${Number(seller.completedDeals || 0)} صفقة
            </div>
          </div>
          <i class="fa-solid fa-chevron-left" style="color:var(--text-4)"></i>
        </button>

        ${isOwner ? `<div class="safety-note" style="background:var(--info-bg);border-color:var(--info-bd);color:var(--info-tx)"><i class="fa-solid fa-circle-info"></i><div>هذا إعلانك. الحالة: ${esc(post.status || "")}</div></div>` : `
        <div class="action-bar">
          <button type="button" class="btn btn-primary btn-lg" data-action="buy-post" data-post-id="${esc(postId)}" ${post.status !== "active" ? "disabled" : ""}>
            <i class="fa-solid fa-bolt"></i> شراء الآن
          </button>
          <button type="button" class="btn btn-ghost" data-action="chat-post" data-post-id="${esc(postId)}">
            <i class="fa-solid fa-comment"></i> دردشة
          </button>
        </div>
        <div class="action-bar">
          <button type="button" class="btn btn-ghost" data-action="toggle-fav" data-post-id="${esc(postId)}">
            <i class="fa-${isFav ? "solid" : "regular"} fa-heart" style="color:${isFav ? "var(--danger)" : "inherit"}"></i>
            ${isFav ? "في المفضلة" : "مفضلة"}
          </button>
          <button type="button" class="btn btn-ghost" data-action="share-post" data-post-id="${esc(postId)}">
            <i class="fa-solid fa-share-nodes"></i> مشاركة
          </button>
          <button type="button" class="btn btn-ghost" data-action="report-post" data-post-id="${esc(postId)}">
            <i class="fa-solid fa-flag"></i> إبلاغ
          </button>
        </div>`}
      </div>`;

    // gallery
    root.querySelectorAll("[data-gallery]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const dir = Number(btn.dataset.gallery);
        state.galleryIndex = (state.galleryIndex + dir + photos.length) % photos.length;
        const img = $("gallery-img");
        if (img) img.src = photos[state.galleryIndex];
        const ind = $("gallery-ind");
        if (ind) ind.textContent = `${state.galleryIndex + 1} / ${photos.length}`;
      });
    });
    $("gallery-img")?.addEventListener("click", () => {
      if (!photos.length) return;
      if (window.Swal) {
        Swal.fire({
          imageUrl: photos[state.galleryIndex],
          imageAlt: "صورة الإعلان",
          showConfirmButton: false,
          showCloseButton: true,
          background: "#0a0a0a"
        });
      }
    });
    root.querySelector("[data-seller-id]")?.addEventListener("click", () => {
      showSellerSheet(post.sellerId, seller, post.sellerName);
    });
    root.querySelector('[data-action="go-feed"]')?.addEventListener("click", () => navigate("feed"));
  } catch (e) {
    root.innerHTML = `<div class="empty-state"><i class="fa-solid fa-triangle-exclamation"></i><h3>تعذر تحميل الإعلان</h3><p>${esc(e.message)}</p></div>`;
  }
}

function showSellerSheet(uid, seller, fallbackName) {
  if (!window.Swal) return;
  Swal.fire({
    title: esc(seller.name || fallbackName || "البائع"),
    html: `
      <div style="text-align:right;direction:rtl">
        <p style="font-weight:800;margin-bottom:6px">⭐ ${seller.ratingCount ? Number(seller.ratingAvg).toFixed(1) + " (" + seller.ratingCount + " تقييم)" : "لا تقييمات"}</p>
        <p style="font-weight:800;margin-bottom:6px">✅ ${Number(seller.completedDeals || 0)} صفقة مكتملة</p>
        ${seller.verified ? `<p style="color:var(--success-tx);font-weight:800">حساب موثّق</p>` : ""}
        ${seller.bio ? `<p style="margin-top:8px;color:var(--text-3);font-size:12px">${esc(seller.bio)}</p>` : ""}
      </div>`,
    confirmButtonText: "إغلاق"
  });
}

/* ═══════════════════════════════════════════════════════════════
   15) Add Post
   ═══════════════════════════════════════════════════════════════ */
async function renderAddPost(root) {
  setActiveNav("add");
  await loadSettings();
  const games = Array.isArray(state.settings.games) && state.settings.games.length
    ? state.settings.games : ALLOWED_GAMES_FALLBACK;
  const servers = Array.isArray(state.settings.servers) ? state.settings.servers : [];

  if (!state.profile || !state.profile.verified) {
    // لا نمنع النشر، لكن ننبّه أن الإعلان قد يُراجع
  }

  root.innerHTML = `
    <div class="card">
      <h2 class="card-title"><i class="fa-solid fa-circle-plus"></i> إضافة إعلان جديد</h2>

      <div class="safety-note">
        <i class="fa-solid fa-lock"></i>
        <div><b>لا تكتب بيانات الدخول هنا أبداً.</b> تُرسل لاحقاً عبر زر «نقل الملكية» المشفّر داخل الدردشة فقط.</div>
      </div>

      <div class="field">
        <label for="add-game">اللعبة *</label>
        <select id="add-game">
          ${games.map((g) => `<option value="${esc(g)}">${esc(g)}</option>`).join("")}
        </select>
      </div>
      <div class="field">
        <label for="add-server">السيرفر</label>
        <input id="add-server" list="servers-list" maxlength="40" placeholder="مثال: الشرق الأوسط">
        <datalist id="servers-list">${servers.map((s) => `<option value="${esc(s)}"></option>`).join("")}</datalist>
      </div>
      <div class="field">
        <label for="add-price">السعر (بالجنيه السوداني) *</label>
        <input id="add-price" type="number" inputmode="numeric" min="100" step="1" placeholder="مثال: 15000">
      </div>
      <div class="field">
        <label for="add-desc">الوصف *</label>
        <textarea id="add-desc" maxlength="2000" placeholder="اذكر تفاصيل الحساب والمستوى والعناصر المهمة (بدون بيانات دخول)."></textarea>
      </div>
      <div class="field">
        <label>الصور (حتى 8)</label>
        <div class="image-upload-grid" id="add-images"></div>
        <input type="file" id="add-file" accept="image/jpeg,image/png,image/webp" class="hidden">
        <button type="button" class="btn btn-ghost btn-block" id="add-pick-btn">
          <i class="fa-solid fa-image"></i> إضافة صورة
        </button>
      </div>
      <button type="button" class="btn btn-primary btn-block btn-lg" id="add-submit">
        <i class="fa-solid fa-paper-plane"></i> نشر الإعلان (قيد المراجعة)
      </button>
    </div>`;

  state.addImages = [];
  drawAddImages();

  $("add-pick-btn")?.addEventListener("click", () => $("add-file")?.click());
  $("add-file")?.addEventListener("change", async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (!files.length) return;
    if (state.addImages.length + files.length > 8) {
      alertErr("الحد الأقصى 8 صور");
      return;
    }
    if (window.Swal) {
      Swal.fire({ title: "جارٍ ضغط الصور ورفعها...", allowOutsideClick: false, didOpen: () => Swal.showLoading() });
    }
    try {
      for (const f of files) {
        const url = await compressAndUpload(f);
        state.addImages.push(url);
        drawAddImages();
      }
      if (window.Swal) Swal.close();
      toast("تم رفع الصور");
    } catch (err) {
      if (window.Swal) Swal.close();
      alertErr(err.message);
    }
  });

  $("add-submit")?.addEventListener("click", async () => {
    if (!state.user) return;
    const game = $("add-game").value.trim();
    const server = $("add-server").value.trim();
    const price = parseInt($("add-price").value, 10);
    const desc = $("add-desc").value.trim();

    if (!game) return alertErr("اختر اللعبة");
    if (!Number.isInteger(price) || price < 100) return alertErr("أدخل سعراً صحيحاً (100 فأكثر)");
    if (desc.length < 10) return alertErr("الوصف قصير جداً");
    if (desc.length > 2000) return alertErr("الوصف طويل جداً");

    const btn = $("add-submit");
    btn.disabled = true;
    btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> جارٍ النشر...`;
    try {
      const postRef = push(R("posts"));
      const now = Date.now();
      const photosObj = {};
      state.addImages.forEach((url, i) => { photosObj["p" + i] = url; });

      await set(postRef, {
        game: game.slice(0, 40),
        server: server.slice(0, 40),
        price,
        desc: desc.slice(0, 2000),
        sellerId: state.user.uid,
        sellerName: (state.profile?.name || "بائع").slice(0, 60),
        sellerIsPro: !!(state.profile?.proUntil && state.profile.proUntil > now),
        createdAt: now,
        status: "pending",
        photos: photosObj
      });
      toast("تم إرسال الإعلان للمراجعة");
      state.addImages = [];
      navigate("me");
    } catch (e) {
      alertErr(e.message || "تعذر نشر الإعلان");
      btn.disabled = false;
      btn.innerHTML = `<i class="fa-solid fa-paper-plane"></i> نشر الإعلان (قيد المراجعة)`;
    }
  });
}

function drawAddImages() {
  const grid = $("add-images");
  if (!grid) return;
  grid.innerHTML = state.addImages.map((u, i) => `
    <div class="image-upload-item">
      <img src="${esc(u)}" alt="صورة ${i + 1}">
      <button type="button" class="remove-btn" data-remove-img="${i}" aria-label="حذف الصورة"><i class="fa-solid fa-xmark"></i></button>
    </div>`).join("");
  grid.querySelectorAll("[data-remove-img]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.addImages.splice(Number(btn.dataset.removeImg), 1);
      drawAddImages();
    });
  });
}

/* ═══════════════════════════════════════════════════════════════
   16) Chats list
   ═══════════════════════════════════════════════════════════════ */
function renderChatsList(root) {
  setActiveNav("chats");
  if (!state.user) return navigate("feed");
  root.innerHTML = `<div class="spinner"></div>`;

  const unsub = onValue(R("user_chats/" + state.user.uid), (snap) => {
    const map = snap.val() || {};
    const list = Object.entries(map).map(([chatId, c]) => ({ chatId, ...c }))
      .sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0));

    if (!list.length) {
      root.innerHTML = `
        <div class="empty-state">
          <i class="fa-regular fa-comments"></i>
          <h3>لا توجد محادثات</h3>
          <p>ابدأ بشراء إعلان أو مراسلة بائع من صفحة الإعلان.</p>
        </div>`;
      return;
    }

    root.innerHTML = `<div class="chats-list">${list.map((c) => `
      <button type="button" class="chat-row" data-chat-id="${esc(c.chatId)}">
        <div class="chat-row-avatar">${esc((c.otherName || "؟").charAt(0))}</div>
        <div class="chat-row-info">
          <div class="chat-row-name">${esc(c.otherName || "مستخدم")}</div>
          <div class="chat-row-preview">${esc(c.lastMessage || "—")}</div>
        </div>
        <div class="chat-row-meta">
          <span class="chat-row-time">${c.lastAt ? timeAgo(c.lastAt) : ""}</span>
          ${Number(c.unread || 0) > 0 ? `<span class="unread-badge">${Number(c.unread)}</span>` : ""}
        </div>
      </button>`).join("")}</div>`;
    root.querySelectorAll("[data-chat-id]").forEach((el) => {
      el.addEventListener("click", () => navigate("chat", el.dataset.chatId));
    });
  });
  state.unsubs.push(unsub);
}

/* ═══════════════════════════════════════════════════════════════
   17) Chat + Deal + E2EE
   ═══════════════════════════════════════════════════════════════ */
async function renderChat(root, chatId) {
  if (!isId(chatId)) return navigate("chats");
  if (!state.user) return navigate("feed");
  root.innerHTML = `<div class="spinner"></div>`;

  try {
    const chatSnap = await get(R("chats/" + chatId));
    const chat = chatSnap.val();
    if (!chat) {
      root.innerHTML = `<div class="empty-state"><i class="fa-solid fa-comment-slash"></i><h3>المحادثة غير موجودة</h3></div>`;
      return;
    }
    const uid = state.user.uid;
    const isBuyer = chat.buyerId === uid;
    const isSeller = chat.sellerId === uid;
    if (!isBuyer && !isSeller) {
      root.innerHTML = `<div class="empty-state"><i class="fa-solid fa-ban"></i><h3>لا تملك صلاحية لهذه المحادثة</h3></div>`;
      return;
    }
    state.currentChatId = chatId;

    const otherId = isBuyer ? chat.sellerId : chat.buyerId;
    const otherSnap = await get(R("users/" + otherId));
    const otherUser = otherSnap.val() || {};
    const otherName = otherUser.name || (isBuyer ? "البائع" : "المشتري");

    root.innerHTML = `
      <div class="chat-shell">
        <div class="chat-header">
          <button type="button" class="chat-back" data-action="back-chats" aria-label="رجوع"><i class="fa-solid fa-arrow-right"></i></button>
          <div class="chat-info">
            <div class="chat-name">${esc(otherName)}</div>
            <div class="chat-sub" id="chat-deal-sub">محادثة</div>
          </div>
        </div>
        <div class="deal-bar hidden" id="deal-bar"></div>
        <div class="chat-messages" id="chat-messages"></div>
        <div class="chat-input-bar" id="chat-input-bar">
          <button type="button" class="icon-btn" id="chat-img-btn" aria-label="إرسال صورة"><i class="fa-solid fa-image"></i></button>
          <input type="file" id="chat-file" accept="image/jpeg,image/png,image/webp" class="hidden">
          <input type="text" id="chat-input" maxlength="4000" placeholder="اكتب رسالة..." aria-label="رسالة">
          <button type="button" class="icon-btn send-btn" id="chat-send" aria-label="إرسال"><i class="fa-solid fa-paper-plane"></i></button>
        </div>
      </div>`;

    root.querySelector('[data-action="back-chats"]')?.addEventListener("click", () => navigate("chats"));

    // mark read
    api("/mark-read", { chatId }).catch(() => {});

    let currentMessages = [];
    let currentDeal = null;
    let buyerHasPublishedKey = false;
    let buyerKeyRecord = null;

    async function ensureBuyerPublishedKeyIfNeeded() {
      if (!isBuyer) return;
      if (buyerKeyRecord) return;
      buyerKeyRecord = await ensureBuyerKey(chatId, uid);
      // هل نشرت المفتاح مسبقاً؟
      const hasKeyMsg = currentMessages.some(
        (m) => m.senderId === uid && typeof m.text === "string" && m.text.startsWith("DMNKEY1:")
      );
      if (!hasKeyMsg) {
        // إن كانت الصفقة في held أو delivered أو لا توجد صفقة بعد
        const dealStatus = currentDeal?.status || "pre";
        if (["held", "delivered", "pre"].includes(dealStatus)) {
          try {
            await sendChatMessage("DMNKEY1:" + buyerKeyRecord.pubB64, "text");
          } catch (e) { /* غير قاتل */ }
        }
      }
    }

    // Messages listener
    const msgUnsub = onValue(
      query(R(`chats/${chatId}/messages`), limitToLast(200)),
      async (snap) => {
        const map = snap.val() || {};
        currentMessages = Object.entries(map)
          .map(([id, m]) => ({ id, ...m }))
          .sort((a, b) => (a.at || 0) - (b.at || 0));
        drawMessages();
        await ensureBuyerPublishedKeyIfNeeded();
      }
    );
    state.currentChatUnsubs.push(msgUnsub);

    // Deal listener
    if (chat.dealId) {
      const dealUnsub = onValue(R("deals/" + chat.dealId), (snap) => {
        currentDeal = snap.val();
        if (!currentDeal) return;
        currentDeal.id = chat.dealId;
        drawDealBar();
      });
      state.currentChatUnsubs.push(dealUnsub);
    } else {
      const sub = $("chat-deal-sub");
      if (sub) sub.textContent = "محادثة قبل الشراء";
    }

    function sendChatMessage(text, type = "text") {
      if (!state.user) return Promise.reject(new Error("غير مسجل"));
      const mref = push(R(`chats/${chatId}/messages`));
      const now = Date.now();
      const updates = {
        [`chats/${chatId}/messages/${mref.key}`]: {
          text: String(text).slice(0, 4000),
          senderId: uid,
          at: now,
          type
        },
        [`chats/${chatId}/adminRead`]: false,
        [`user_chats/${uid}/${chatId}/lastAt`]: now,
        [`user_chats/${chatId === "" ? "" : chat.buyerId}/${chatId}/lastAt`]: now,
        [`user_chats/${chat.sellerId}/${chatId}/lastAt`]: now,
        [`user_chats/${chat.buyerId}/${chatId}/lastMessage`]: type === "image" ? "📷 صورة" : String(text).slice(0, 80),
        [`user_chats/${chat.sellerId}/${chatId}/lastMessage`]: type === "image" ? "📷 صورة" : String(text).slice(0, 80)
      };
      // زيادة unread للطرف الآخر
      const other = isBuyer ? chat.sellerId : chat.buyerId;
      return get(R(`user_chats/${other}/${chatId}/unread`)).then((snap) => {
        updates[`user_chats/${other}/${chatId}/unread`] = Number(snap.val() || 0) + 1;
        return update(ref(db), updates);
      });
    }

    function drawMessages() {
      const box = $("chat-messages");
      if (!box) return;
      if (!currentMessages.length) {
        box.innerHTML = `<div class="msg-system"><div class="msg-system-bubble">ابدأ المحادثة — لا تشارك بيانات الحساب إلا عبر زر «نقل الملكية».</div></div>`;
        return;
      }
      box.innerHTML = currentMessages.map((m) => {
        const mine = m.senderId === uid;
        const t = m.type || "text";
        const txt = String(m.text || "");

        if (t === "system" || m.senderId === "system") {
          return `<div class="msg-system"><div class="msg-system-bubble">${esc(txt)}</div></div>`;
        }
        if (t === "admin") {
          return `<div class="msg-admin"><div class="msg-admin-bubble">${esc(txt)}</div></div>`;
        }
        if (txt.startsWith("DMNKEY1:")) {
          return `<div class="msg-system"><div class="msg-system-bubble">🔑 مفتاح تشفير المشتري (ECDH)</div></div>`;
        }
        if (txt.startsWith("DMNENC1:")) {
          if (isBuyer) {
            return `<div class="msg-row ${mine ? "me" : "other"}">
              <div class="msg-bubble encrypted">
                🔐 رسالة مشفّرة من البائع<br>
                <button type="button" class="btn btn-primary btn-sm mt-1" data-action="decrypt-msg" data-msg-id="${esc(m.id)}">
                  <i class="fa-solid fa-unlock"></i> فك التشفير وعرض البيانات
                </button>
              </div>
            </div>`;
          }
          return `<div class="msg-row ${mine ? "me" : "other"}">
            <div class="msg-bubble encrypted">🔐 رسالة مشفّرة (لا يمكن قراءتها إلا من المشتري)</div>
          </div>`;
        }
        if (t === "image" && safeImg(txt)) {
          return `<div class="msg-row ${mine ? "me" : "other"}">
            <div class="msg-bubble ${mine ? "me" : "other"}">
              <img src="${esc(txt)}" alt="صورة" data-action="zoom-img" data-url="${esc(txt)}">
              <span class="msg-time">${timeAgo(m.at)}</span>
            </div>
          </div>`;
        }
        return `<div class="msg-row ${mine ? "me" : "other"}">
          <div class="msg-bubble ${mine ? "me" : "other"}">
            ${esc(txt)}
            <span class="msg-time">${timeAgo(m.at)}</span>
          </div>
        </div>`;
      }).join("");

      box.querySelectorAll('[data-action="decrypt-msg"]').forEach((btn) => {
        btn.addEventListener("click", () => decryptAndShow(btn.dataset.msgId));
      });
      box.querySelectorAll('[data-action="zoom-img"]').forEach((img) => {
        img.addEventListener("click", () => {
          if (window.Swal) Swal.fire({ imageUrl: img.dataset.url, showConfirmButton: false, showCloseButton: true, background: "#0a0a0a" });
        });
      });
      box.scrollTop = box.scrollHeight;
    }

    async function decryptAndShow(msgId) {
      const m = currentMessages.find((x) => x.id === msgId);
      if (!m || !String(m.text).startsWith("DMNENC1:")) return;
      try {
        if (!buyerKeyRecord) buyerKeyRecord = await ensureBuyerKey(chatId, uid);
        const payload = await decryptHandover(chatId, buyerKeyRecord.privateKey, m.text);
        if (!currentDeal || !currentDeal.transferOpenedAt) {
          api("/transfer-ack", { chatId }).catch(() => {});
        }
        if (window.Swal) {
          Swal.fire({
            title: "بيانات الحساب (فك تشفير محلي)",
            html: `
              <div style="text-align:right;direction:rtl">
                <div class="safety-note" style="margin-bottom:10px">
                  <i class="fa-solid fa-triangle-exclamation"></i>
                  <div>غيّر البريد وكلمة المرور فوراً. لديك 48 ساعة لتأكيد الاستلام أو فتح نزاع.</div>
                </div>
                <div class="card" style="text-align:left;direction:ltr;margin-bottom:8px">
                  <div style="font-size:11px;color:var(--text-3)">Email / Account</div>
                  <div style="font-weight:900;font-size:14px;word-break:break-all;user-select:all">${esc(payload.email || "—")}</div>
                  <button type="button" class="btn btn-ghost btn-sm mt-1" id="sw-copy-email">نسخ</button>
                </div>
                <div class="card" style="text-align:left;direction:ltr;margin-bottom:8px">
                  <div style="font-size:11px;color:var(--text-3)">Password</div>
                  <div style="font-weight:900;font-size:14px;word-break:break-all;user-select:all">${esc(payload.password || "—")}</div>
                  <button type="button" class="btn btn-ghost btn-sm mt-1" id="sw-copy-pass">نسخ</button>
                </div>
                ${payload.notes ? `<div class="card" style="text-align:right"><div style="font-size:11px;color:var(--text-3)">ملاحظات البائع</div><div style="font-size:13px;white-space:pre-wrap">${esc(payload.notes)}</div></div>` : ""}
              </div>`,
            showConfirmButton: true,
            confirmButtonText: "تم — إغلاق",
            didOpen: () => {
              document.getElementById("sw-copy-email")?.addEventListener("click", () => copyText(payload.email || ""));
              document.getElementById("sw-copy-pass")?.addEventListener("click", () => copyText(payload.password || ""));
            }
          });
        }
      } catch (e) {
        alertErr("تعذر فك التشفير — قد تكون الرسالة مشفّرة بمفتاح قديم لجهاز آخر. اطلب من البائع إعادة الإرسال.");
      }
    }

    function drawDealBar() {
      const bar = $("deal-bar");
      const sub = $("chat-deal-sub");
      if (!bar || !currentDeal) return;
      bar.classList.remove("hidden");
      const d = currentDeal;
      const status = d.status;
      if (sub) sub.textContent = dealStatusLabel(status);

      const steps = [
        { key: "held", label: "محجوز" },
        { key: "delivered", label: "تم النقل" },
        { key: "completed", label: "مكتمل" }
      ];
      const order = { held: 0, delivered: 1, disputed: 1, completed: 2, refunded: 2, cancelled: 2 };
      const curIdx = order[status] ?? 0;

      let timerHtml = "";
      if (status === "delivered" && d.deliveredAt && !d.transferOpenedAt) {
        const left = d.deliveredAt + 30 * 60000 - Date.now();
        timerHtml = `<div class="deal-timer" data-timer="30m" data-until="${d.deliveredAt + 30 * 60000}"><i class="fa-solid fa-hourglass-half"></i> <span>${formatCountdown(left)}</span> قبل حذف الحزمة</div>`;
      } else if ((status === "delivered") && d.transferOpenedAt) {
        const autoRelease = d.transferOpenedAt + 48 * 3600000;
        timerHtml = `<div class="deal-timer" data-timer="48h" data-until="${autoRelease}"><i class="fa-solid fa-clock"></i> <span>${formatCountdown(autoRelease - Date.now())}</span> قبل التحويل التلقائي</div>`;
      }

      let actions = "";
      if (status === "held") {
        if (isSeller) {
          actions = `<button type="button" class="btn btn-primary" data-action="open-handover"><i class="fa-solid fa-key"></i> نقل الملكية (إرسال مشفّر)</button>`;
        } else {
          actions = `<div class="safety-note" style="margin:0"><i class="fa-solid fa-lock"></i><div>تم حجز ${fmtSDG(d.amount)}. بانتظار البائع لإرسال بيانات الحساب مشفّرة.</div></div>`;
        }
        actions += `<button type="button" class="btn btn-danger btn-sm" data-action="open-dispute"><i class="fa-solid fa-triangle-exclamation"></i> فتح نزاع</button>`;
      } else if (status === "delivered") {
        if (isBuyer) {
          actions = `
            <button type="button" class="btn btn-success" data-action="confirm-receipt"><i class="fa-solid fa-check"></i> تأكيد الاستلام</button>
            <button type="button" class="btn btn-danger btn-sm" data-action="open-dispute"><i class="fa-solid fa-triangle-exclamation"></i> فتح نزاع</button>`;
        } else if (isSeller) {
          actions = d.transferOpenedAt
            ? `<div class="safety-note" style="margin:0"><i class="fa-solid fa-hourglass"></i><div>فتح المشتري البيانات — بانتظار تأكيده خلال 48 ساعة.</div></div>`
            : `<button type="button" class="btn btn-ghost btn-sm" data-action="open-handover"><i class="fa-solid fa-rotate"></i> إعادة إرسال</button>
               <button type="button" class="btn btn-danger btn-sm" data-action="open-dispute"><i class="fa-solid fa-triangle-exclamation"></i> فتح نزاع</button>`;
        }
      } else if (status === "completed") {
        actions = `
          <button type="button" class="btn btn-warn" data-action="rate-deal"><i class="fa-solid fa-star"></i> تقييم الطرف الآخر</button>`;
      } else if (status === "disputed") {
        actions = `<div class="safety-note" style="margin:0;background:var(--danger-bg);border-color:var(--danger-bd);color:var(--danger-tx)"><i class="fa-solid fa-scale-balanced"></i><div>نزاع قيد المراجعة من الإدارة. الدردشة مجمّدة.</div></div>`;
      } else {
        actions = `<div class="safety-note" style="margin:0"><i class="fa-solid fa-circle-info"></i><div>حالة الصفقة: ${esc(dealStatusLabel(status))}</div></div>`;
      }

      bar.innerHTML = `
        <div class="flex-between mb-1">
          <b style="font-size:13px">صفقة #${esc(String(d.id).slice(0, 6))}</b>
          <span style="font-size:14px;font-weight:900;color:var(--success-tx)">${fmtSDG(d.amount)}</span>
        </div>
        <div class="deal-steps">
          ${steps.map((s, i) => `
            <div class="deal-step ${i < curIdx ? "done" : ""} ${i === curIdx && !["disputed", "refunded", "cancelled"].includes(status) ? "active" : ""}">
              <div class="deal-step-circle">${i < curIdx ? `<i class="fa-solid fa-check"></i>` : i + 1}</div>
              <span class="deal-step-label">${s.label}</span>
            </div>`).join("")}
        </div>
        ${timerHtml}
        <div class="deal-actions">${actions}</div>`;

      bar.querySelector('[data-action="confirm-receipt"]')?.addEventListener("click", async () => {
        if (!await confirmBox("تأكيد الاستلام؟", "سيتم تحويل المبلغ للبائع بعد خصم العمولة.")) return;
        try {
          if (window.Swal) Swal.fire({ title: "جارٍ التأكيد...", didOpen: () => Swal.showLoading(), showConfirmButton: false });
          await api("/confirm-receipt", { chatId });
          if (window.Swal) Swal.close();
          toast("تم تأكيد الاستلام");
        } catch (e) { if (window.Swal) Swal.close(); alertErr(e.message); }
      });

      bar.querySelectorAll('[data-action="open-handover"]').forEach((b) =>
        b.addEventListener("click", () => openHandoverModal()));
      bar.querySelectorAll('[data-action="open-dispute"]').forEach((b) =>
        b.addEventListener("click", () => openDisputeModal()));
      bar.querySelector('[data-action="rate-deal"]')?.addEventListener("click", () => openRateModal());

      // live countdowns
      if (state.chatTimer) clearInterval(state.chatTimer);
      state.chatTimer = setInterval(() => {
        document.querySelectorAll("[data-timer]").forEach((el) => {
          const until = Number(el.dataset.until || 0);
          const span = el.querySelector("span");
          if (!span) return;
          const left = until - Date.now();
          if (left <= 0) span.textContent = "انتهت المهلة";
          else span.textContent = formatCountdown(left);
        });
      }, 1000);
    }

    function openHandoverModal() {
      if (!isSeller || !currentDeal) return;
      const buyerKeyMsg = currentMessages
        .slice()
        .reverse()
        .find((m) => m.senderId === chat.buyerId && typeof m.text === "string" && m.text.startsWith("DMNKEY1:"));
      if (!buyerKeyMsg) {
        return alertErr("المشتري لم يفتح الدردشة بعد لتوليد مفتاحه. اطلب منه فتح الدردشة ثم أعد المحاولة.");
      }
      const buyerPubB64 = buyerKeyMsg.text.slice("DMNKEY1:".length);

      if (!window.Swal) return;
      Swal.fire({
        title: "نقل ملكية الحساب (مشفّر)",
        html: `
          <div style="text-align:right;direction:rtl">
            <div class="safety-note" style="margin-bottom:8px">
              <i class="fa-solid fa-lock"></i>
              <div>تُشفَّر البيانات في متصفحك بمفتاح المشتري. لا يراها الدعم ولا الإدارة.</div>
            </div>
            <input id="hw-email" class="swal2-input" placeholder="البريد أو اسم الحساب" maxlength="120" dir="ltr" style="text-align:left">
            <input id="hw-pass" class="swal2-input" placeholder="كلمة المرور" maxlength="100" dir="ltr" style="text-align:left">
            <textarea id="hw-notes" class="swal2-textarea" placeholder="ملاحظات (اختياري)" maxlength="300"></textarea>
            <label style="display:block;margin-top:8px;font-size:12px;font-weight:800;text-align:right">
              صور إثبات حذف الحساب من جهازك (اختياري، حتى 2)
            </label>
            <input id="hw-proof" type="file" accept="image/jpeg,image/png,image/webp" multiple style="margin:6px 0">
            <label style="display:flex;align-items:center;gap:8px;margin-top:8px;font-size:12px;font-weight:800;justify-content:flex-start">
              <input id="hw-confirm" type="checkbox" style="width:auto;margin:0">
              أقرّ بأنني حذفت الحساب من جهازي ولا يمكنني استرجاعه
            </label>
          </div>`,
        showCancelButton: true,
        confirmButtonText: "تشفير وإرسال",
        cancelButtonText: "إلغاء",
        preConfirm: async () => {
          const email = document.getElementById("hw-email").value.trim();
          const pass = document.getElementById("hw-pass").value.trim();
          const notes = document.getElementById("hw-notes").value.trim();
          const ok = document.getElementById("hw-confirm").checked;
          const files = Array.from(document.getElementById("hw-proof").files || []).slice(0, 2);
          if (!email || !pass) { Swal.showValidationMessage("البريد وكلمة المرور مطلوبان"); return false; }
          if (!ok) { Swal.showValidationMessage("يجب تأكيد الإقرار"); return false; }
          try {
            Swal.showLoading();
            const encMsg = await encryptHandover(chatId, buyerPubB64, { email, password: pass, notes });
            await sendChatMessage(encMsg, "text");
            for (const f of files) {
              const url = await compressAndUpload(f, 1000, 0.8);
              await sendChatMessage(url, "image");
            }
            await api("/transfer-sent", { chatId });
            return true;
          } catch (e) {
            Swal.showValidationMessage(e.message || "فشل الإرسال");
            return false;
          }
        }
      }).then((r) => {
        if (r.isConfirmed) toast("تم إرسال البيانات مشفّرة");
      });
    }

    function openDisputeModal() {
      if (!window.Swal) return;
      Swal.fire({
        title: "فتح نزاع",
        html: `
          <div style="text-align:right;direction:rtl">
            <textarea id="dp-reason" class="swal2-textarea" placeholder="اشرح المشكلة بالتفصيل (5 أحرف على الأقل)" maxlength="1000"></textarea>
            <label style="display:block;margin-top:6px;font-size:12px;font-weight:800">أدلة (صور، حتى 4 — اختياري)</label>
            <input id="dp-files" type="file" accept="image/jpeg,image/png,image/webp" multiple>
          </div>`,
        showCancelButton: true,
        confirmButtonText: "فتح النزاع",
        cancelButtonText: "إلغاء",
        preConfirm: async () => {
          const reason = document.getElementById("dp-reason").value.trim();
          const files = Array.from(document.getElementById("dp-files").files || []).slice(0, 4);
          if (reason.length < 5) { Swal.showValidationMessage("السبب قصير جداً"); return false; }
          try {
            Swal.showLoading();
            const evidence = [];
            for (const f of files) evidence.push(await compressAndUpload(f, 1000, 0.8));
            await api("/dispute", { chatId, reason, evidence });
            return true;
          } catch (e) {
            Swal.showValidationMessage(e.message || "فشل فتح النزاع");
            return false;
          }
        }
      }).then((r) => { if (r.isConfirmed) toast("تم فتح النزاع"); });
    }

    function openRateModal() {
      if (!window.Swal) return;
      Swal.fire({
        title: "تقييم الطرف الآخر",
        input: "select",
        inputOptions: { "5": "⭐⭐⭐⭐⭐ ممتاز", "4": "⭐⭐⭐⭐ جيد جداً", "3": "⭐⭐⭐ جيد", "2": "⭐⭐ ضعيف", "1": "⭐ سيء" },
        inputPlaceholder: "اختر التقييم",
        showCancelButton: true,
        confirmButtonText: "إرسال",
        cancelButtonText: "إلغاء"
      }).then(async (r) => {
        if (!r.isConfirmed || !r.value) return;
        try {
          await api("/rate", { chatId, rating: Number(r.value) });
          toast("شكراً لتقييمك");
        } catch (e) { alertErr(e.message); }
      });
    }

    // Input events
    $("chat-send")?.addEventListener("click", async () => {
      const inp = $("chat-input");
      const txt = inp?.value.trim();
      if (!txt) return;
      if (txt.startsWith("DMNKEY1:") || txt.startsWith("DMNENC1:")) return alertErr("لا يمكن إرسال بادئات محجوزة");
      inp.value = "";
      try { await sendChatMessage(txt, "text"); }
      catch (e) { alertErr(e.message); }
    });
    $("chat-input")?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") $("chat-send")?.click();
    });
    $("chat-img-btn")?.addEventListener("click", () => $("chat-file")?.click());
    $("chat-file")?.addEventListener("change", async (e) => {
      const f = e.target.files?.[0];
      e.target.value = "";
      if (!f) return;
      try {
        if (window.Swal) Swal.fire({ title: "جارٍ رفع الصورة...", didOpen: () => Swal.showLoading(), showConfirmButton: false });
        const url = await compressAndUpload(f);
        await sendChatMessage(url, "image");
        if (window.Swal) Swal.close();
      } catch (err) { if (window.Swal) Swal.close(); alertErr(err.message); }
    });

  } catch (e) {
    root.innerHTML = `<div class="empty-state"><i class="fa-solid fa-triangle-exclamation"></i><h3>تعذر فتح المحادثة</h3><p>${esc(e.message)}</p></div>`;
  }
}

function dealStatusLabel(s) {
  return ({
    held: "محجوز — بانتظار النقل",
    delivered: "تم النقل — بانتظار التأكيد",
    completed: "مكتمل",
    disputed: "نزاع قيد المراجعة",
    refunded: "مسترد للمشتري",
    cancelled: "ملغي"
  }[s] || s || "—");
}

function formatCountdown(ms) {
  if (ms <= 0) return "0";
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}س ${String(m).padStart(2, "0")}د`;
  return `${m}د ${String(s).padStart(2, "0")}ث`;
}

/* ═══════════════════════════════════════════════════════════════
   18) Wallet
   ═══════════════════════════════════════════════════════════════ */
async function renderWallet(root) {
  if (!state.user) return navigate("feed");
  setActiveNav("wallet");
  await loadSettings();

  if (state.walletTab === "deposit") return renderDepositForm(root);
  if (state.walletTab === "withdraw") return renderWithdrawForm(root);

  const bal = Number(state.profile?.balance || 0);

  root.innerHTML = `
    <div class="wallet-hero">
      <div class="wallet-label">الرصيد المتاح</div>
      <div class="wallet-balance">${bal.toLocaleString("ar-EG")} <span class="wallet-currency">ج</span></div>
      <div class="wallet-actions">
        <button type="button" class="btn" id="w-open-dep"><i class="fa-solid fa-plus"></i> إيداع</button>
        <button type="button" class="btn" id="w-open-wd"><i class="fa-solid fa-arrow-up-from-bracket"></i> سحب</button>
        <button type="button" class="btn" id="w-open-promo"><i class="fa-solid fa-ticket"></i> كود</button>
      </div>
    </div>

    <div class="card">
      <h3 class="card-title"><i class="fa-solid fa-clock-rotate-left"></i> سجل المعاملات</h3>
      <div class="tx-list" id="tx-list"><div class="spinner"></div></div>
    </div>`;

  $("w-open-dep")?.addEventListener("click", () => { state.walletTab = "deposit"; render(); });
  $("w-open-wd")?.addEventListener("click", () => {
    if (state.settings.requireKycForWithdraw && state.profile?.kycStatus !== "approved") {
      if (window.Swal) {
        Swal.fire({
          icon: "warning", title: "التوثيق مطلوب",
          text: "يجب توثيق الحساب قبل السحب.",
          showCancelButton: true, confirmButtonText: "فتح صفحة التوثيق", cancelButtonText: "لاحقاً"
        }).then((r) => { if (r.isConfirmed) location.href = "kyc.html"; });
      }
      return;
    }
    state.walletTab = "withdraw"; render();
  });
  $("w-open-promo")?.addEventListener("click", async () => {
    if (!window.Swal) return;
    const r = await Swal.fire({
      title: "استبدال كود ترويجي",
      input: "text",
      inputPlaceholder: "DMN-XXXXXX",
      showCancelButton: true, confirmButtonText: "استبدال", cancelButtonText: "إلغاء"
    });
    if (!r.isConfirmed || !r.value) return;
    try {
      if (window.Swal) Swal.fire({ title: "جارٍ التحقق...", didOpen: () => Swal.showLoading(), showConfirmButton: false });
      const res = await api("/promo-redeem", { code: r.value.trim().toUpperCase() });
      if (window.Swal) Swal.close();
      toast("تمت إضافة " + fmtSDG(res.amount));
      render();
    } catch (e) { if (window.Swal) Swal.close(); alertErr(e.message); }
  });

  // Ledger
  const unsub = onValue(query(R("ledger/" + state.user.uid), limitToLast(60)), (snap) => {
    const list = Object.values(snap.val() || {}).sort((a, b) => (b.at || 0) - (a.at || 0));
    const el = $("tx-list");
    if (!el) return;
    if (!list.length) {
      el.innerHTML = `<div class="empty-state"><i class="fa-regular fa-receipt"></i><p>لا توجد معاملات بعد.</p></div>`;
      return;
    }
    el.innerHTML = list.map((tx) => {
      const amt = Number(tx.amount || 0);
      const positive = amt >= 0;
      const labels = {
        purchase_hold: "حجز لشراء إعلان",
        deal_completed: "أرباح صفقة",
        deal_auto_complete: "تحويل تلقائي لصفقة",
        deposit_approved: "إيداع معتمد",
        withdraw_hold: "طلب سحب",
        withdraw_refund: "إرجاع سحب",
        pro_purchase: "اشتراك VIP",
        promo_redeem: "كود ترويجي",
        dispute_refund: "استرداد نزاع",
        dispute_settle_seller: "تسوية نزاع للبائع",
        dispute_split_buyer: "تسوية نزاع (جزء للمشتري)",
        dispute_split_seller: "تسوية نزاع (جزء للبائع)"
      };
      return `
        <div class="tx-row">
          <div class="tx-icon ${positive ? "in" : "out"}">
            <i class="fa-solid ${positive ? "fa-arrow-down" : "fa-arrow-up"}"></i>
          </div>
          <div class="tx-info">
            <div class="tx-label">${esc(labels[tx.type] || tx.type || "معاملة")}</div>
            <div class="tx-date">${fmtDate(tx.at)}</div>
          </div>
          <div class="tx-amount ${positive ? "in" : "out"}">${positive ? "+" : ""}${amt.toLocaleString("ar-EG")} ج</div>
        </div>`;
    }).join("");
  });
  state.unsubs.push(unsub);
}

async function renderDepositForm(root) {
  root.innerHTML = `<div class="card"><h2 class="card-title"><i class="fa-solid fa-plus"></i> إيداع</h2><div class="spinner"></div></div>`;
  try {
    const snap = await get(R("payment_methods"));
    const methods = snap.val() || {};
    const enabled = Object.entries(methods).filter(([, m]) => m && m.enabled);

    root.innerHTML = `
      <div class="card">
        <div class="flex-between mb-1">
          <h2 class="card-title" style="margin:0"><i class="fa-solid fa-plus"></i> إيداع</h2>
          <button type="button" class="btn btn-ghost btn-sm" id="dep-back"><i class="fa-solid fa-arrow-right"></i> رجوع</button>
        </div>
        ${!enabled.length ? `<div class="empty-state"><i class="fa-solid fa-circle-info"></i><p>لا توجد طرق دفع مفعّلة حالياً.</p></div>` : `
        <label>اختر طريقة الدفع</label>
        <div class="method-grid" id="dep-methods">
          ${enabled.map(([id, m]) => `
            <button type="button" class="method-card" data-method-id="${esc(id)}">
              ${window.payLogo ? payLogo(id, 32) : ""}
              <span class="method-name">${esc(m.name || id)}</span>
            </button>`).join("")}
        </div>
        <div id="dep-details" class="hidden"></div>
        <div id="dep-form" class="hidden">
          <div class="field">
            <label for="dep-amount">المبلغ (ج) *</label>
            <input id="dep-amount" type="number" inputmode="numeric" min="100" step="1" placeholder="مثال: 10000">
          </div>
          <div class="field">
            <label>صورة الإيصال *</label>
            <input type="file" id="dep-receipt" accept="image/jpeg,image/png,image/webp">
          </div>
          <button type="button" class="btn btn-primary btn-block btn-lg" id="dep-submit">
            <i class="fa-solid fa-paper-plane"></i> إرسال طلب الإيداع
          </button>
        </div>`}
      </div>`;

    $("dep-back")?.addEventListener("click", () => { state.walletTab = "main"; render(); });
    let selectedMethod = null;
    root.querySelectorAll("[data-method-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        root.querySelectorAll(".method-card").forEach((c) => c.classList.toggle("active", c === btn));
        selectedMethod = { id: btn.dataset.methodId, ...methods[btn.dataset.methodId] };
        const details = $("dep-details");
        details.classList.remove("hidden");
        details.innerHTML = `
          <div class="safety-note" style="background:var(--info-bg);border-color:var(--info-bd);color:var(--info-tx)">
            <i class="fa-solid fa-building-columns"></i>
            <div>
              حوّل المبلغ إلى:<br>
              <b>${esc(selectedMethod.accountName || "")}</b><br>
              <span dir="ltr">${esc(selectedMethod.accountNumber || "")}</span>
              <button type="button" class="btn btn-ghost btn-sm mt-1" id="dep-copy-acc">نسخ رقم الحساب</button>
            </div>
          </div>`;
        $("dep-copy-acc")?.addEventListener("click", () => copyText(selectedMethod.accountNumber || ""));
        $("dep-form").classList.remove("hidden");
      });
    });

    $("dep-submit")?.addEventListener("click", async () => {
      if (!selectedMethod) return alertErr("اختر طريقة الدفع أولاً");
      const amount = parseInt($("dep-amount").value, 10);
      const file = $("dep-receipt").files?.[0];
      if (!Number.isInteger(amount) || amount < 100) return alertErr("أدخل مبلغاً صحيحاً");
      if (!file) return alertErr("ارفع صورة الإيصال");
      try {
        if (window.Swal) Swal.fire({ title: "جارٍ رفع الإيصال...", didOpen: () => Swal.showLoading(), showConfirmButton: false });
        const receiptUrl = await compressAndUpload(file);
        await api("/deposit-request", {
          methodId: selectedMethod.id,
          accountNumber: selectedMethod.accountNumber || "",
          amount,
          receiptUrl
        });
        if (window.Swal) Swal.close();
        toast("تم إرسال طلب الإيداع للمراجعة");
        state.walletTab = "main";
        render();
      } catch (e) { if (window.Swal) Swal.close(); alertErr(e.message); }
    });
  } catch (e) {
    root.innerHTML = `<div class="empty-state"><p>${esc(e.message)}</p></div>`;
  }
}

async function renderWithdrawForm(root) {
  root.innerHTML = `
    <div class="card">
      <div class="flex-between mb-1">
        <h2 class="card-title" style="margin:0"><i class="fa-solid fa-arrow-up-from-bracket"></i> سحب</h2>
        <button type="button" class="btn btn-ghost btn-sm" id="wd-back"><i class="fa-solid fa-arrow-right"></i> رجوع</button>
      </div>
      <div class="field">
        <label for="wd-method">طريقة الاستلام *</label>
        <select id="wd-method">
          <option value="bankak">بنكك</option>
          <option value="fawry">فوري</option>
          <option value="mycashi">ماي كاشي</option>
        </select>
      </div>
      <div class="field">
        <label for="wd-account">رقم الحساب / المحفظة *</label>
        <input id="wd-account" dir="ltr" maxlength="40" placeholder="مثال: 099xxxxxxx">
      </div>
      <div class="field">
        <label for="wd-name">اسم صاحب الحساب *</label>
        <input id="wd-name" maxlength="60" placeholder="الاسم الكامل">
      </div>
      <div class="field">
        <label for="wd-amount">المبلغ (ج) *</label>
        <input id="wd-amount" type="number" inputmode="numeric" min="100" step="1" placeholder="مثال: 5000">
      </div>
      <button type="button" class="btn btn-primary btn-block btn-lg" id="wd-submit">
        <i class="fa-solid fa-paper-plane"></i> إرسال طلب السحب
      </button>
    </div>`;
  $("wd-back")?.addEventListener("click", () => { state.walletTab = "main"; render(); });
  $("wd-submit")?.addEventListener("click", async () => {
    const method = $("wd-method").value;
    const account = $("wd-account").value.trim();
    const accountName = $("wd-name").value.trim();
    const amount = parseInt($("wd-amount").value, 10);
    if (!account || account.length < 3) return alertErr("أدخل رقم الحساب");
    if (!accountName || accountName.length < 2) return alertErr("أدخل اسم صاحب الحساب");
    if (!Number.isInteger(amount) || amount < 100) return alertErr("أدخل مبلغاً صحيحاً");
    if (!await confirmBox("تأكيد طلب السحب؟", fmtSDG(amount) + " — " + accountName)) return;
    try {
      if (window.Swal) Swal.fire({ title: "جارٍ الإرسال...", didOpen: () => Swal.showLoading(), showConfirmButton: false });
      await api("/withdraw", { method, account, accountName, amount });
      if (window.Swal) Swal.close();
      toast("تم إرسال طلب السحب");
      state.walletTab = "main";
      render();
    } catch (e) { if (window.Swal) Swal.close(); alertErr(e.message); }
  });
}

/* ═══════════════════════════════════════════════════════════════
   19) Profile / Me
   ═══════════════════════════════════════════════════════════════ */
function renderMe(root) {
  if (!state.user) return navigate("feed");
  setActiveNav("me");
  const p = state.profile || {};
  const isPro = p.proUntil && p.proUntil > Date.now();
  const proUntilText = isPro ? new Date(p.proUntil).toLocaleDateString("ar-EG") : null;

  root.innerHTML = `
    <div class="profile-header">
      <div class="profile-avatar">${esc((p.name || "؟").charAt(0))}</div>
      <div class="profile-info">
        <div class="profile-name">
          ${esc(p.name || "مستخدم")}
          ${p.verified ? `<i class="fa-solid fa-circle-check" style="color:var(--success)"></i>` : ""}
          ${isPro ? `<span class="badge badge-gold"><i class="fa-solid fa-crown"></i> VIP</span>` : ""}
        </div>
        <div class="profile-email" dir="ltr">${esc(state.user.email || "")}</div>
        <div style="font-size:11px;color:var(--text-3);margin-top:4px;font-weight:700">
          ⭐ ${p.ratingCount ? Number(p.ratingAvg).toFixed(1) : "—"} • ${Number(p.completedDeals || 0)} صفقة
          ${proUntilText ? ` • VIP حتى ${proUntilText}` : ""}
        </div>
      </div>
    </div>

    <div class="card">
      <div class="flex gap-1">
        <button type="button" class="btn btn-ghost flex-1" id="me-edit"><i class="fa-solid fa-user-pen"></i> تعديل الملف</button>
        <button type="button" class="btn btn-ghost flex-1" id="me-kyc"><i class="fa-solid fa-id-card-clip"></i> التوثيق</button>
        <button type="button" class="btn btn-ghost flex-1" id="me-notifs"><i class="fa-solid fa-bell"></i> الإشعارات</button>
      </div>
      ${isPro ? "" : `<button type="button" class="btn btn-primary btn-block mt-2" id="me-upgrade"><i class="fa-solid fa-crown"></i> ترقية إلى VIP (${fmtSDG(state.settings.proPrice || 5000)})</button>`}
    </div>

    <div class="menu-list">
      <button type="button" class="menu-item" id="me-my-posts">
        <span class="menu-icon"><i class="fa-solid fa-rectangle-list"></i></span>
        <span>إعلاناتي</span>
        <i class="fa-solid fa-chevron-left menu-arrow"></i>
      </button>
      <button type="button" class="menu-item" id="me-favs">
        <span class="menu-icon"><i class="fa-solid fa-heart"></i></span>
        <span>المفضلة</span>
        <i class="fa-solid fa-chevron-left menu-arrow"></i>
      </button>
      <a class="menu-item" href="kyc.html" style="text-decoration:none">
        <span class="menu-icon"><i class="fa-solid fa-shield-halved"></i></span>
        <span>توثيق الهوية (KYC) — ${p.kycStatus === "approved" ? "موثق" : p.kycStatus === "pending" ? "قيد المراجعة" : "غير موثق"}</span>
        <i class="fa-solid fa-chevron-left menu-arrow"></i>
      </a>
      <a class="menu-item" href="terms.html" style="text-decoration:none">
        <span class="menu-icon"><i class="fa-solid fa-file-contract"></i></span>
        <span>الشروط والأحكام</span>
        <i class="fa-solid fa-chevron-left menu-arrow"></i>
      </a>
      <a class="menu-item" href="privacy.html" style="text-decoration:none">
        <span class="menu-icon"><i class="fa-solid fa-user-shield"></i></span>
        <span>سياسة الخصوصية</span>
        <i class="fa-solid fa-chevron-left menu-arrow"></i>
      </a>
      <button type="button" class="menu-item danger" data-action="signout">
        <span class="menu-icon"><i class="fa-solid fa-right-from-bracket"></i></span>
        <span>تسجيل الخروج</span>
      </button>
    </div>`;

  $("me-edit")?.addEventListener("click", openEditProfile);
  $("me-kyc")?.addEventListener("click", () => { location.href = "kyc.html"; });
  $("me-notifs")?.addEventListener("click", showNotificationsSheet);
  $("me-upgrade")?.addEventListener("click", async () => {
    const price = Number(state.settings.proPrice || 5000);
    if (!await confirmBox("ترقية إلى VIP؟", "سيُخصم " + fmtSDG(price) + " من رصيدك.")) return;
    try {
      if (window.Swal) Swal.fire({ title: "جارٍ الترقية...", didOpen: () => Swal.showLoading(), showConfirmButton: false });
      await api("/upgrade-pro", {});
      if (window.Swal) Swal.close();
      toast("تم تفعيل VIP");
      render();
    } catch (e) { if (window.Swal) Swal.close(); alertErr(e.message); }
  });
  $("me-my-posts")?.addEventListener("click", showMyPostsSheet);
  $("me-favs")?.addEventListener("click", showFavoritesSheet);
}

async function openEditProfile() {
  if (!window.Swal) return;
  const p = state.profile || {};
  const r = await Swal.fire({
    title: "تعديل الملف الشخصي",
    html: `
      <div style="text-align:right;direction:rtl">
        <input id="ep-name" class="swal2-input" placeholder="الاسم" maxlength="60" value="${esc(p.name || "")}">
        <textarea id="ep-bio" class="swal2-textarea" placeholder="نبذة (اختياري)" maxlength="300">${esc(p.bio || "")}</textarea>
        <label style="display:block;margin-top:6px;font-size:12px;font-weight:800">صورة الملف الشخصي (اختياري)</label>
        <input id="ep-photo" type="file" accept="image/jpeg,image/png,image/webp">
      </div>`,
    showCancelButton: true, confirmButtonText: "حفظ", cancelButtonText: "إلغاء",
    preConfirm: async () => {
      const name = document.getElementById("ep-name").value.trim();
      const bio = document.getElementById("ep-bio").value.trim();
      const file = document.getElementById("ep-photo").files?.[0];
      if (!name || name.length < 2) { Swal.showValidationMessage("أدخل اسماً صحيحاً"); return false; }
      const upd = { name: name.slice(0, 60), bio: bio.slice(0, 300) };
      try {
        if (file) {
          Swal.showLoading();
          upd.photo = await compressAndUpload(file, 600, 0.85);
        }
        return upd;
      } catch (e) { Swal.showValidationMessage(e.message); return false; }
    }
  });
  if (!r.isConfirmed || !r.value) return;
  try {
    await update(R("users/" + state.user.uid), r.value);
    toast("تم حفظ الملف");
  } catch (e) { alertErr(e.message); }
}

async function showNotificationsSheet() {
  if (!state.user || !window.Swal) return;
  const snap = await get(query(R("notifications/" + state.user.uid), limitToLast(40)));
  const list = Object.entries(snap.val() || {})
    .map(([id, n]) => ({ id, ...n }))
    .sort((a, b) => (b.at || 0) - (a.at || 0));
  Swal.fire({
    title: "الإشعارات",
    html: list.length ? `
      <div style="text-align:right;direction:rtl;max-height:60vh;overflow-y:auto">
        ${list.map((n) => `
          <div class="card" style="margin-bottom:8px;padding:10px;${n.read ? "opacity:.7" : ""}" data-notif-id="${esc(n.id)}">
            <b style="font-size:13px">${esc(n.title || "")}</b>
            <p style="font-size:12px;color:var(--text-3);margin-top:4px">${esc(n.body || "")}</p>
            <span style="font-size:10px;color:var(--text-4)">${timeAgo(n.at)}</span>
          </div>`).join("")}
      </div>` : `<p style="color:var(--text-3)">لا توجد إشعارات.</p>`,
    showConfirmButton: false, showCloseButton: true, width: "92%"
  });
  // mark all as read
  try {
    const upd = {};
    list.filter((n) => !n.read).forEach((n) => { upd["notifications/" + state.user.uid + "/" + n.id + "/read"] = true; });
    if (Object.keys(upd).length) await update(ref(db), upd);
  } catch {}
}

async function showMyPostsSheet() {
  if (!window.Swal) return;
  const snap = await get(query(R("posts"), orderByChild("sellerId"), limitToLast(100)));
  // ملاحظة: قد لا يدعم RTDB الاستعلام بدون فهرس؛ إن فشل نقرأ الكل أو نعرض رسالة
  try {
    const all = snap.val() || {};
    const list = Object.entries(all).map(([id, p]) => ({ id, ...p }))
      .filter((p) => p.sellerId === state.user.uid)
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    Swal.fire({
      title: "إعلاناتي",
      html: list.length ? `<div style="text-align:right;direction:rtl;max-height:60vh;overflow-y:auto">
        ${list.map((p) => `<div class="card" style="padding:10px;margin-bottom:6px"><b>${esc(p.game || "")}</b> — ${fmtSDG(p.price || 0)} <span class="badge badge-neutral">${esc(p.status || "")}</span></div>`).join("")}
      </div>` : `<p>لا توجد إعلانات.</p>`,
      showConfirmButton: false, showCloseButton: true, width: "92%"
    });
  } catch { alertErr("تعذر تحميل الإعلانات"); }
}

async function showFavoritesSheet() {
  if (!window.Swal) return;
  const snap = await get(R("favorites/" + state.user.uid));
  const map = snap.val() || {};
  const ids = Object.keys(map).filter((k) => map[k] === true);
  if (!ids.length) {
    Swal.fire({ title: "المفضلة", text: "لا توجد إعلانات في المفضلة.", confirmButtonText: "حسناً" });
    return;
  }
  const items = [];
  for (const id of ids.slice(0, 30)) {
    const p = (await get(R("posts/" + id))).val();
    if (p && p.status === "active") items.push({ id, ...p });
  }
  Swal.fire({
    title: "المفضلة",
    html: items.length ? `<div style="text-align:right;direction:rtl;max-height:60vh;overflow-y:auto">
      ${items.map((p) => `<div class="card" style="padding:10px;margin-bottom:6px"><b>${esc(p.game || "")}</b> — ${fmtSDG(p.price || 0)}</div>`).join("")}
    </div>` : `<p>المفضلة فارغة حالياً.</p>`,
    showConfirmButton: false, showCloseButton: true, width: "92%"
  });
}

/* ═══════════════════════════════════════════════════════════════
   20) Global event delegation (CSP-safe)
   ═══════════════════════════════════════════════════════════════ */
document.addEventListener("click", async (e) => {
  const t = e.target.closest("[data-action]");
  if (!t) return;
  const action = t.dataset.action;

  if (action === "google-signin") {
    try {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: "select_account" });
      await signInWithPopup(auth, provider);
    } catch (err) {
      if (err.code === "auth/popup-closed-by-user") return;
      alertErr("تعذر تسجيل الدخول: " + (err.message || err.code));
    }
    return;
  }

  if (action === "signout") {
    if (!await confirmBox("تسجيل الخروج؟")) return;
    try { await signOut(auth); } catch {}
    return;
  }

  if (action === "buy-post") {
    const postId = t.dataset.postId;
    if (!state.user) { toast("سجّل الدخول أولاً", "info"); return renderAuth($("app")); }
    if (!await confirmBox("تأكيد الشراء؟", "سيتم حجز المبلغ من رصيدك حتى تأكيد الاستلام.")) return;
    const idem = "buy_" + postId + "_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8);
    try {
      if (window.Swal) Swal.fire({ title: "جارٍ حجز المبلغ...", didOpen: () => Swal.showLoading(), showConfirmButton: false });
      const res = await api("/buy", { postId }, { idem });
      if (window.Swal) Swal.close();
      toast("تم حجز مبلغك بأمان");
      navigate("chat", res.chatId);
    } catch (err) { if (window.Swal) Swal.close(); alertErr(err.message); }
    return;
  }

  if (action === "chat-post") {
    const postId = t.dataset.postId;
    if (!state.user) { toast("سجّل الدخول أولاً", "info"); return renderAuth($("app")); }
    try {
      if (window.Swal) Swal.fire({ title: "جارٍ فتح الدردشة...", didOpen: () => Swal.showLoading(), showConfirmButton: false });
      const res = await api("/chat-open", { postId });
      if (window.Swal) Swal.close();
      navigate("chat", res.chatId);
    } catch (err) { if (window.Swal) Swal.close(); alertErr(err.message); }
    return;
  }

  if (action === "toggle-fav") {
    const postId = t.dataset.postId;
    if (!state.user) { toast("سجّل الدخول أولاً", "info"); return; }
    try {
      const current = (await get(R("favorites/" + state.user.uid + "/" + postId))).val() === true;
      if (current) await remove(R("favorites/" + state.user.uid + "/" + postId));
      else await set(R("favorites/" + state.user.uid + "/" + postId), true);
      toast(current ? "أُزيل من المفضلة" : "أُضيف للمفضلة");
      render();
    } catch (err) { alertErr(err.message); }
    return;
  }

  if (action === "share-post") {
    const postId = t.dataset.postId;
    const url = location.origin + "/#post/" + postId;
    if (navigator.share) {
      try { await navigator.share({ title: "إعلان على DAMAN", url }); } catch {}
    } else copyText(url);
    return;
  }

  if (action === "report-post") {
    const postId = t.dataset.postId;
    if (!state.user) { toast("سجّل الدخول أولاً", "info"); return; }
    if (!window.Swal) return;
    const r = await Swal.fire({
      title: "الإبلاغ عن الإعلان",
      input: "select",
      inputOptions: { spam: "محتوى مزعج", fraud: "احتيال", fake: "إعلان وهمي", other: "أخرى" },
      inputPlaceholder: "اختر السبب",
      showCancelButton: true, confirmButtonText: "إبلاغ", cancelButtonText: "إلغاء"
    });
    if (!r.isConfirmed || !r.value) return;
    try {
      await api("/report", { targetType: "post", targetId: postId, reason: r.value });
      toast("تم إرسال البلاغ");
    } catch (err) { alertErr(err.message); }
    return;
  }
});

/* ═══════════════════════════════════════════════════════════════
   21) Boot
   ═══════════════════════════════════════════════════════════════ */
function boot() {
  setupHeaderEvents();
  applyThemeIcon();

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    });
  }

  // تحميل الإعدادات الأولية للزائر أيضاً
  loadSettings().catch(() => {});

  onAuthStateChanged(auth, async (user) => {
    if (state.profileUnsub) { state.profileUnsub(); state.profileUnsub = null; }
    if (state.notifUnsub) { state.notifUnsub(); state.notifUnsub = null; }
    if (state.chatsUnsub) { state.chatsUnsub(); state.chatsUnsub = null; }

    state.user = user || null;
    state.profile = null;
    state.route = parseHash();

    if (user) {
      try {
        await ensureUserRecord(user);
        subscribeProfile(user.uid);
        subscribeUserBadges(user.uid);
      } catch (e) {
        console.error("profile init:", e);
      }
    }
    updateHeaderBalance();
    render();
  });
}

boot();
