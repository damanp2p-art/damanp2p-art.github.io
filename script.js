/* DAMAN P2P • v1.7.1 • Frontend core (violet UI, gold VIP)
   CSP-safe: no inline handlers, all user text escaped.
   E2EE: buyer ECDH P-256 key in IndexedDB; seller encrypts with AES-256-GCM.
   Sign-in: popup first (reliable on mobile), redirect fallback.
*/

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult,
  onAuthStateChanged, signOut
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getDatabase, ref, get, set, update, push, onValue, increment,
  query, orderByChild, limitToLast, remove, equalTo, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { fieldError, clearFieldError, showNotice, closeNotice, withRing } from "./ui.js?v=2.2.6";
import { openCropper } from "./crop.js?v=2.2.6";
import { pushEnabled, enablePush, disablePush, syncPush, dropPush, pushSupported, autoPush } from "./push.js?v=2.2.6";
import { uploadEncryptedPrivateFile, downloadAndDecryptPrivateFile, privateFileAsDataUrl } from "./private-file-client.js?v=2.2.6";

/* ═══ 1) CONFIG ═══ */
const FIREBASE_CONFIG = {
  apiKey: "AIzaSyCmhd2_F0YPz5gMhaUo59iz16WBKwlXm58",
  authDomain: "daman-a1471.firebaseapp.com",
  databaseURL: "https://daman-a1471-default-rtdb.firebaseio.com",
  projectId: "daman-a1471",
  appId: "1:76821040266:web:c79583aefa663084f6b173"
};

const WORKER_URL = "https://daman-api.damanp2p.workers.dev";

const VERSION = "2.2.6";
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const IMG_RE = /^https:\/\/[a-z0-9-]+\.ibb\.co\/[A-Za-z0-9_\-/.]+$/i;
const ALLOWED_GAMES_FALLBACK = ["PUBG", "Free Fire", "Call of Duty", "Roblox", "Fortnite"];

/* ═══ 2) Firebase init ═══ */
const app = initializeApp(FIREBASE_CONFIG);
const auth = getAuth(app);
const db = getDatabase(app);
const R = (p) => ref(db, p);

/* ═══ 3) State ═══ */
const state = {
  user: null,
  profile: null,
  settings: {},
  route: { name: "feed", param: null },
  unsubs: [],
  feedFilter: { q: "", game: "all", sort: "random" },
  feedLimit: 60,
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
  userNotifsUnsub: null,
  chatsUnsub: null,
  supportUnsub: null,
  profileUnsub: null,
  seenNotifIds: new Set(),
  notifPrimed: false,
  blockNotice: null,
  popupShown: false,
  popupCheckRunning: false,
  signingIn: false,
  renderSeq: 0,
  sellers: new Map(),
  myLikes: new Set(),
  notifFilter: "all",
  navDepth: 0,
  leaveGuard: null,
  idemSafe: false
};

/* مفتاح ثابت للعملية نفسها حتى يعرف الخادم أنها إعادة محاولة لا طلباً جديداً */
function operationKey(name, payload) {
  const slot = `daman_op_${state.user.uid}_${name}`, sig = JSON.stringify(payload);
  let saved = null;
  try { saved = JSON.parse(sessionStorage.getItem(slot)); } catch {}
  if (saved?.sig !== sig) saved = { sig, key: newKey(name) };
  try { sessionStorage.setItem(slot, JSON.stringify(saved)); } catch {}
  return saved.key;
}
/* يُنسى المفتاح بعد نتيجة نهائية فقط، لا بعد انقطاع أو انتظار */
function settleOperation(name, error = null) {
  if (error && (isTransient(error) || !error.status || error.status >= 500)) return;
  try { sessionStorage.removeItem(`daman_op_${state.user.uid}_${name}`); } catch {}
}
const newKey = (prefix) => `${prefix}_${Date.now().toString(36)}_${crypto.getRandomValues(new Uint32Array(1))[0].toString(36)}`;

/* لا نعرض «إعادة المحاولة» للسحب والترقية إلا إذا كان الخادم المنشور يمنع التكرار */
async function probeServer() {
  if (state.idemSafe) return;
  try {
    const res = await fetch(WORKER_URL + "/health", { cache: "no-store" });
    const [major, minor] = String((await res.json()).v || "").split(".").map(Number);
    state.idemSafe = major > 1 || (major === 1 && minor >= 10);
  } catch {}
}

/* مسودات الحقول: للجلسة فقط ولكل مستخدم */
const draftKey = (name) => `daman_ui_${state.user?.uid}_${name}`;
function saveDraft(name, value) { try { sessionStorage.setItem(draftKey(name), JSON.stringify(value)); } catch {} }
function readDraft(name) { try { return JSON.parse(sessionStorage.getItem(draftKey(name))); } catch { return null; } }
function clearDraft(name) { try { sessionStorage.removeItem(draftKey(name)); } catch {} }
function clearAllDrafts() {
  try { Object.keys(sessionStorage).filter((k) => k.startsWith("daman_ui_")).forEach((k) => sessionStorage.removeItem(k)); } catch {}
}

/* ═══ 4) Utils ═══ */
const $ = (id) => document.getElementById(id);

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

function safeImg(u) {
  return typeof u === "string" && (IMG_RE.test(u) || /^private:[\w-]+\/[\w-]+$/.test(u)) ? u : "";
}

function isId(s) {
  return typeof s === "string" && ID_RE.test(s);
}

function fmtSDG(n) {
  const num = Number(n) || 0;
  return String(num) + " ج";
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
    return new Date(Number(t)).toLocaleString("ar-EG", { dateStyle: "short", timeStyle: "short" });
  } catch { return "—"; }
}

function ensureToastStack() {
  let stack = $("daman-toast-stack");
  if (!stack) {
    stack = document.createElement("div");
    stack.id = "daman-toast-stack";
    stack.setAttribute("aria-live", "polite");
    document.body.appendChild(stack);
  }
  return stack;
}

function showPushBanner(title, body = "", { type = "info", actionLabel = "", onAction = null, duration = 5200 } = {}) {
  const stack = ensureToastStack();
  const el = document.createElement("div");
  el.className = `daman-toast is-${type}`;

  const bodyWrap = document.createElement("div");
  bodyWrap.className = "daman-toast-body";
  const tEl = document.createElement("div");
  tEl.className = "daman-toast-title";
  tEl.textContent = String(title || "إشعار");
  bodyWrap.appendChild(tEl);

  if (body) {
    const mEl = document.createElement("div");
    mEl.className = "daman-toast-msg";
    mEl.textContent = String(body);
    bodyWrap.appendChild(mEl);
  }
  el.appendChild(bodyWrap);

  const actions = document.createElement("div");
  actions.className = "daman-toast-actions";

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    el.remove();
  };

  if (actionLabel && typeof onAction === "function") {
    const actBtn = document.createElement("button");
    actBtn.type = "button";
    actBtn.className = "daman-toast-btn";
    actBtn.textContent = actionLabel;
    actBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      close();
      onAction();
    });
    actions.appendChild(actBtn);
  }

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "daman-toast-btn";
  closeBtn.setAttribute("aria-label", "إغلاق");
  closeBtn.textContent = "×";
  closeBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    close();
  });
  actions.appendChild(closeBtn);
  el.appendChild(actions);

  if (typeof onAction === "function") {
    el.style.cursor = "pointer";
    el.addEventListener("click", () => {
      close();
      onAction();
    });
  }

  stack.appendChild(el);
  while (stack.children.length > 3) stack.firstElementChild.remove();
  if (duration > 0) setTimeout(close, duration);
}

function toast(title, icon = "success") {
  const typeMap = { success: "success", warning: "warn", error: "error", info: "info" };
  showPushBanner(title, "", { type: typeMap[icon] || "info", duration: 2400 });
}

/* ═══ عارض الصور المنفرد مع الزوم (لمس + أزرار) ═══ */
const lightboxState = {
  images: [], index: 0, zoom: 1, dragX: 0, dragY: 0,
  pointers: new Map(),
  mode: "none",
  startX: 0, startY: 0, baseDragX: 0, baseDragY: 0,
  pinchStartDist: 0, pinchStartZoom: 1, pinchAnchorX: 0, pinchAnchorY: 0,
  swipeStartX: 0, swipeStartY: 0, swipeActive: false,
  lastTapAt: 0, lastTapX: 0, lastTapY: 0
};

function ensureLightbox() {
  let lb = $("daman-lightbox");
  if (lb) return lb;
  lb = document.createElement("div");
  lb.id = "daman-lightbox";
  lb.innerHTML = `
    <div class="daman-lb-top">
      <button type="button" class="daman-lb-btn" id="lb-close"><i class="fa-solid fa-xmark"></i> إغلاق</button>
      <span class="daman-lb-counter" id="lb-counter">1 / 1</span>
      <div class="daman-lb-zoom-group">
        <button type="button" class="daman-lb-btn" id="lb-zoom-out" aria-label="تصغير">-</button>
        <button type="button" class="daman-lb-btn" id="lb-zoom-reset">100%</button>
        <button type="button" class="daman-lb-btn" id="lb-zoom-in" aria-label="تكبير">+</button>
      </div>
    </div>
    <div class="daman-lb-stage" id="lb-stage" style="touch-action:none;">
      <img id="lb-img" alt="معاينة الصورة" draggable="false" style="transform-origin:center center;will-change:transform;user-select:none;-webkit-user-drag:none;">
    </div>
    <div class="daman-lb-bottom">
      <button type="button" class="daman-lb-btn" id="lb-prev"><i class="fa-solid fa-chevron-right"></i> السابق</button>
      <button type="button" class="daman-lb-btn" id="lb-next">التالي <i class="fa-solid fa-chevron-left"></i></button>
    </div>`;
  document.body.appendChild(lb);

  const stage = $("lb-stage");
  const img = $("lb-img");

  const clampPan = () => {
    if (lightboxState.zoom <= 1) {
      lightboxState.dragX = 0;
      lightboxState.dragY = 0;
      return;
    }
    const rect = stage.getBoundingClientRect();
    const imgW = (img?.clientWidth || rect.width) * lightboxState.zoom;
    const imgH = (img?.clientHeight || rect.height) * lightboxState.zoom;
    const maxX = Math.max(0, (imgW - rect.width) / 2 + 40);
    const maxY = Math.max(0, (imgH - rect.height) / 2 + 40);
    lightboxState.dragX = Math.max(-maxX, Math.min(maxX, lightboxState.dragX));
    lightboxState.dragY = Math.max(-maxY, Math.min(maxY, lightboxState.dragY));
  };

  const applyTransform = (animate = false) => {
    clampPan();
    const resetBtn = $("lb-zoom-reset");
    if (img) {
      img.style.transition = animate ? "transform 180ms ease-out" : "none";
      img.style.transform = `translate3d(${lightboxState.dragX}px, ${lightboxState.dragY}px, 0) scale(${lightboxState.zoom})`;
    }
    if (resetBtn) resetBtn.textContent = `${Math.round(lightboxState.zoom * 100)}%`;
  };

  const setZoomAt = (nextZoom, clientX, clientY, animate = false) => {
    const prevZoom = lightboxState.zoom;
    const clamped = Math.max(1, Math.min(4, +Number(nextZoom).toFixed(2)));
    if (clamped === 1) {
      lightboxState.zoom = 1;
      lightboxState.dragX = 0;
      lightboxState.dragY = 0;
      applyTransform(animate);
      return;
    }
    const rect = stage.getBoundingClientRect();
    const cx = rect.left + rect.width / 2 + lightboxState.dragX;
    const cy = rect.top + rect.height / 2 + lightboxState.dragY;
    const ratio = clamped / prevZoom;
    lightboxState.dragX = (lightboxState.dragX) + (clientX - cx) * (1 - ratio);
    lightboxState.dragY = (lightboxState.dragY) + (clientY - cy) * (1 - ratio);
    lightboxState.zoom = clamped;
    applyTransform(animate);
  };

  const renderSlide = () => {
    const imgs = lightboxState.images;
    if (!imgs.length) return;
    lightboxState.index = (lightboxState.index + imgs.length) % imgs.length;
    lightboxState.zoom = 1;
    lightboxState.dragX = 0;
    lightboxState.dragY = 0;
    lightboxState.pointers.clear();
    lightboxState.mode = "none";
    const counter = $("lb-counter");
    if (img) {
      img.style.transition = "none";
      img.style.transform = "translate3d(0,0,0) scale(1)";
      img.src = imgs[lightboxState.index];
    }
    if (counter) counter.textContent = `${lightboxState.index + 1} / ${imgs.length}`;
    if ($("lb-zoom-reset")) $("lb-zoom-reset").textContent = "100%";
  };

  const close = () => {
    lightboxState.pointers.clear();
    lightboxState.mode = "none";
    lb.classList.remove("is-open");
  };

  $("lb-close").addEventListener("click", close);
  $("lb-prev").addEventListener("click", () => { lightboxState.index -= 1; renderSlide(); });
  $("lb-next").addEventListener("click", () => { lightboxState.index += 1; renderSlide(); });
  $("lb-zoom-in").addEventListener("click", () => {
    const r = stage.getBoundingClientRect();
    setZoomAt(lightboxState.zoom + 0.75, r.left + r.width / 2, r.top + r.height / 2, true);
  });
  $("lb-zoom-out").addEventListener("click", () => {
    const r = stage.getBoundingClientRect();
    setZoomAt(lightboxState.zoom - 0.75, r.left + r.width / 2, r.top + r.height / 2, true);
  });
  $("lb-zoom-reset").addEventListener("click", () => {
    const r = stage.getBoundingClientRect();
    setZoomAt(1, r.left + r.width / 2, r.top + r.height / 2, true);
  });

  const getPairMetrics = () => {
    const pts = [...lightboxState.pointers.values()];
    const dx = pts[1].x - pts[0].x;
    const dy = pts[1].y - pts[0].y;
    return {
      dist: Math.hypot(dx, dy) || 1,
      midX: (pts[0].x + pts[1].x) / 2,
      midY: (pts[0].y + pts[1].y) / 2
    };
  };

  stage.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    lightboxState.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { stage.setPointerCapture(e.pointerId); } catch {}

    if (lightboxState.pointers.size === 2) {
      const m = getPairMetrics();
      lightboxState.mode = "pinch";
      lightboxState.swipeActive = false;
      lightboxState.pinchStartDist = m.dist;
      lightboxState.pinchStartZoom = lightboxState.zoom;
      lightboxState.pinchAnchorX = m.midX;
      lightboxState.pinchAnchorY = m.midY;
      lightboxState.baseDragX = lightboxState.dragX;
      lightboxState.baseDragY = lightboxState.dragY;
      return;
    }

    if (lightboxState.pointers.size === 1) {
      lightboxState.startX = e.clientX;
      lightboxState.startY = e.clientY;
      lightboxState.baseDragX = lightboxState.dragX;
      lightboxState.baseDragY = lightboxState.dragY;
      if (lightboxState.zoom > 1) {
        lightboxState.mode = "pan";
        lightboxState.swipeActive = false;
      } else {
        lightboxState.mode = "none";
        lightboxState.swipeActive = lightboxState.images.length > 1;
      }
    }
  });

  stage.addEventListener("pointermove", (e) => {
    if (!lightboxState.pointers.has(e.pointerId)) return;
    lightboxState.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (lightboxState.mode === "pinch" && lightboxState.pointers.size >= 2) {
      const m = getPairMetrics();
      const targetZoom = Math.max(1, Math.min(4, lightboxState.pinchStartZoom * (m.dist / lightboxState.pinchStartDist)));
      const scaleRatio = targetZoom / lightboxState.pinchStartZoom;
      lightboxState.dragX = lightboxState.baseDragX + (m.midX - lightboxState.pinchAnchorX) * (1 - scaleRatio) + (m.midX - lightboxState.pinchAnchorX) * 0.15;
      lightboxState.dragY = lightboxState.baseDragY + (m.midY - lightboxState.pinchAnchorY) * (1 - scaleRatio) + (m.midY - lightboxState.pinchAnchorY) * 0.15;
      lightboxState.zoom = +targetZoom.toFixed(2);
      applyTransform(false);
      return;
    }

    const dx = e.clientX - lightboxState.startX;
    const dy = e.clientY - lightboxState.startY;

    if (lightboxState.zoom > 1) {
      lightboxState.dragX = lightboxState.baseDragX + dx;
      lightboxState.dragY = lightboxState.baseDragY + dy;
      applyTransform(false);
    } else if (lightboxState.swipeActive && Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy)) {
      if (img) {
        img.style.transition = "none";
        img.style.transform = `translate3d(${dx * 0.35}px, 0, 0) scale(1)`;
      }
    }
  });

  const finishPointer = (e) => {
    const prevPt = lightboxState.pointers.get(e.pointerId);
    const hadTwo = lightboxState.pointers.size >= 2;
    lightboxState.pointers.delete(e.pointerId);

    if (lightboxState.pointers.size === 1) {
      const [rem] = lightboxState.pointers.values();
      lightboxState.startX = rem.x;
      lightboxState.startY = rem.y;
      lightboxState.baseDragX = lightboxState.dragX;
      lightboxState.baseDragY = lightboxState.dragY;
      lightboxState.mode = lightboxState.zoom > 1 ? "pan" : "none";
      return;
    }

    if (!hadTwo && prevPt && lightboxState.zoom <= 1 && lightboxState.swipeActive) {
      const dx = e.clientX - lightboxState.startX;
      const dy = e.clientY - lightboxState.startY;
      if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.2) {
        lightboxState.index += dx < 0 ? 1 : -1;
        renderSlide();
        return;
      }
      applyTransform(true);
    }

    if (!hadTwo && prevPt) {
      const moved = Math.hypot(e.clientX - lightboxState.startX, e.clientY - lightboxState.startY);
      if (moved < 10) {
        const now = Date.now();
        const isDoubleTap = (now - lightboxState.lastTapAt) < 300 && Math.hypot(e.clientX - lightboxState.lastTapX, e.clientY - lightboxState.lastTapY) < 36;
        lightboxState.lastTapAt = isDoubleTap ? 0 : now;
        lightboxState.lastTapX = e.clientX;
        lightboxState.lastTapY = e.clientY;
        if (isDoubleTap) {
          const nextZ = lightboxState.zoom > 1.1 ? 1 : 2.5;
          setZoomAt(nextZ, e.clientX, e.clientY, true);
          return;
        }
        if (e.target === stage && lightboxState.zoom <= 1) close();
      }
    }

    if (lightboxState.pointers.size === 0) lightboxState.mode = "none";
  };

  stage.addEventListener("pointerup", finishPointer);
  stage.addEventListener("pointercancel", finishPointer);

  stage.addEventListener("wheel", (e) => {
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.35 : -0.35;
    setZoomAt(lightboxState.zoom + delta, e.clientX, e.clientY, false);
  }, { passive: false });

  document.addEventListener("keydown", (e) => {
    if (!lb.classList.contains("is-open")) return;
    if (e.key === "Escape") close();
    if (e.key === "ArrowLeft") { lightboxState.index += 1; renderSlide(); }
    if (e.key === "ArrowRight") { lightboxState.index -= 1; renderSlide(); }
  });

  lb._renderSlide = renderSlide;
  return lb;
}

function openLightbox(images, startIndex = 0) {
  const clean = (Array.isArray(images) ? images : [images]).map((u) => String(u).startsWith("blob:") ? u : safeImg(u)).filter(Boolean);
  if (!clean.length) return;
  const lb = ensureLightbox();
  lightboxState.images = clean;
  lightboxState.index = Math.max(0, Math.min(clean.length - 1, Number(startIndex) || 0));
  lb._renderSlide();
  lb.classList.add("is-open");
}

/* ═══ UX helpers ═══ */
const RETRYABLE = ["network_error", "request_timeout", "rate_limited", "request_in_progress", "http_429"];
const isTransient = (e) => !!e && (RETRYABLE.includes(e.code) || e.status === 429);

/* يقبل نصاً أو كائن Error. unsafe = العملية غير محمية من التكرار في الخادم */
function alertErr(msg, { error = null, retry = null, unsafe = false } = {}) {
  const err = error || (typeof msg === "object" ? msg : null);
  const text = String((typeof msg === "object" ? msg?.message : msg) || "حدث خطأ غير متوقع");
  console.error("[DAMAN]", text);
  const offline = navigator.onLine === false;
  const network = offline || ["network_error", "request_timeout", "auth/network-request-failed"].includes(err?.code) || /offline|network/i.test(err?.message || "");
  const limited = err?.status === 429 || err?.code === "rate_limited";
  /* انقطع الرد بعد الإرسال: قد يكون الخادم نفّذ العملية فعلاً */
  const unsure = unsafe && err?.sent !== false && (network || err?.status >= 500);

  const ref = String(err?.requestId || "").slice(0, 8) || err?.ref || "";
  if (unsure) {
    return showNotice({
      ref,
      kind: "network", title: "لم يصلنا رد الخادم",
      text: "قد تكون العملية نُفّذت بالفعل. راجع سجل المعاملات قبل إعادة الإرسال.",
      actionLabel: "عرض السجل", onAction: () => { state.walletTab = "main"; navigate("wallet"); }
    });
  }
  if (network) {
    return showNotice({
      ref: offline || err?.sent === false ? "" : ref,
      kind: "network",
      title: offline ? "لا يوجد اتصال بالإنترنت" : "تعذر الوصول إلى الخادم",
      text: offline ? "تحقق من بيانات الهاتف أو الواي فاي ثم أعد المحاولة." : "الاتصال ضعيف أو محجوب. جرّب تشغيل VPN أو تغيير الشبكة ثم أعد المحاولة.",
      actionLabel: retry ? "إعادة المحاولة" : "", onAction: retry
    });
  }
  if (limited) {
    return showNotice({
      ref,
      kind: "wait", title: "لحظة من فضلك",
      text: "أرسلت طلبات متتالية بسرعة. بياناتك كما هي، انتظر قليلاً ثم أعد المحاولة.",
      actionLabel: retry ? "إعادة المحاولة" : "", onAction: retry, wait: 30
    });
  }
  showNotice({
    ref, kind: "info", title: "لم تكتمل العملية", text,
    actionLabel: retry && isTransient(err) ? "إعادة المحاولة" : "", onAction: retry
  });
}

/* بطاقة خطأ داخل الصفحة عند فشل تحميل محتوى */
function errorStateHtml(title, e) {
  const net = navigator.onLine === false || /offline|network|الاتصال/i.test(e?.message || "");
  return `<div class="empty-state error-state">
    <div class="notice-icon"><i class="fa-solid ${net ? "fa-wifi" : "fa-circle-info"}"></i></div>
    <h3>${esc(title)}</h3>
    <p>${net ? "تحقق من الإنترنت أو VPN ثم أعد المحاولة." : esc(e?.message || "")}</p>
    <button type="button" class="btn btn-primary mt-2" data-action="retry-render"><i class="fa-solid fa-rotate-right"></i> إعادة المحاولة</button>
  </div>`;
}

function skeleton(kind) {
  const line = (w, h = 12) => `<span class="sk" style="width:${w};height:${h}px"></span>`;
  const row = `<div class="sk-row"><span class="sk sk-circle"></span><div>${line("55%")}${line("80%")}</div></div>`;
  const body = {
    post: `${line("100%", 220)}${line("40%", 24)}${line("90%")}${line("70%")}${row}${line("100%", 44)}`,
    chats: row.repeat(6),
    wallet: row.repeat(4),
    profile: `<span class="sk sk-circle sk-avatar"></span>${line("45%", 18)}${line("65%")}${line("100%", 70)}${line("100%", 180)}`
  }[kind];
  return `<div class="sk-wrap sk-${kind}" role="status" aria-label="جارٍ التحميل">${body}</div>`;
}

const busyActions = new Set();
async function guarded(key, btn, fn) {
  if (busyActions.has(key)) return;
  busyActions.add(key);
  if (btn) btn.disabled = true;
  try { await fn(); }
  finally { busyActions.delete(key); if (btn) btn.disabled = false; }
}

function syncOnline() {
  const off = navigator.onLine === false;
  document.body.classList.toggle("is-offline", off);
  let bar = document.getElementById("offline-bar");
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "offline-bar"; bar.setAttribute("role", "status");
    bar.textContent = "لا يوجد اتصال بالإنترنت. الشراء والنشر متوقفان مؤقتاً.";
    document.body.appendChild(bar);
  }
  bar.hidden = !off;
}
window.addEventListener("online", syncOnline);
window.addEventListener("offline", syncOnline);
syncOnline();

async function confirmBox(title, text = "") {
  if (!window.Swal) return window.confirm(title);
  const r = await Swal.fire({
    icon: "question", title: esc(title),
    text: text ? String(text) : undefined,
    showCancelButton: true, confirmButtonText: "تأكيد", cancelButtonText: "إلغاء"
  });
  return r.isConfirmed;
}

function copyText(t, btn = null) {
  if (!navigator.clipboard) return;
  navigator.clipboard.writeText(t).then(() => {
    toast("تم النسخ");
    navigator.vibrate?.(15);
    if (!btn || btn.dataset.copied) return;
    const html = btn.innerHTML;
    btn.dataset.copied = "1";
    btn.innerHTML = btn.textContent.trim() ? "تم النسخ ✓" : `<i class="fa-solid fa-check"></i>`;
    setTimeout(() => { btn.innerHTML = html; delete btn.dataset.copied; }, 2000);
  }).catch(() => toast("تعذر النسخ", "error"));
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

/* ═══ 5) API client ═══ */
const API_TIMEOUT_MS = 30000;

async function api(path, body = {}, { idem = null, method = "POST", signal = null } = {}) {
  if (!state.user) throw new Error("يجب تسجيل الدخول أولاً");
  if (navigator.onLine === false) throw Object.assign(new Error("لا يوجد اتصال بالإنترنت"), { code: "network_error", sent: false });
  let token;
  try { token = await state.user.getIdToken(); }
  catch (cause) { throw Object.assign(new Error("تعذر الاتصال بالخادم — تحقق من الإنترنت أو VPN"), { code: "network_error", sent: false, cause }); }
  const headers = { "Content-Type": "application/json", "Authorization": "Bearer " + token };
  const ref = idem || newKey("req");
  headers["X-Idempotency-Key"] = ref;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  if (signal?.aborted) onAbort();
  let res;
  let data;
  try {
    res = await fetch(WORKER_URL + path, {
      method, headers,
      body: method === "GET" ? undefined : JSON.stringify(body),
      signal: controller.signal
    });
    data = await res.json().catch(cause => {
      if (cause?.name === "AbortError") throw cause;
      return {};
    });
  } catch (cause) {
    const timedOut = cause?.name === "AbortError";
    const err = new Error(timedOut
      ? "انتهت مهلة الطلب بعد 30 ثانية — حاول مجدداً"
      : "تعذر الاتصال بالخادم — تحقق من الإنترنت أو VPN");
    err.code = timedOut ? "request_timeout" : "network_error";
    err.cause = cause;
    err.ref = ref.slice(-8);
    throw err;
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener("abort", onAbort);
  }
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
      price_changed: "تغيّر سعر الإعلان — حدّث الصفحة",
      seller_suspended: "حساب البائع موقوف",
      invalid_account: "رقم الحساب غير صالح",
      invalid_account_name: "اسم صاحب الحساب غير صالح",
      deal_not_completed: "لا يمكن التقييم قبل اكتمال الصفقة",
      already_rated: "قيّمت هذه الصفقة مسبقاً",
      not_party: "لا تملك صلاحية الوصول لهذه المحادثة",
      conflict: "تعارض في العملية — أعد المحاولة",
      request_in_progress: "العملية قيد التنفيذ — انتظر قليلاً",
      missing_idempotency_key: "خطأ داخلي في الطلب",
      invalid_reason: "السبب قصير جداً",
      cannot_follow_self: "لا يمكنك متابعة نفسك",
      post_not_found: "الإعلان غير موجود",
      not_eligible: "هذا الكود غير مخصص لحسابك",
      cannot_chat_self: "لا يمكنك مراسلة إعلانك",
      upload_too_large: "الصورة كبيرة جداً",
      imgbb_error: "تعذر رفع الصورة إلى ImgBB"
    };
    const statusMessages = {
      403: "رفض الخادم الطلب (403) — تحقق من صلاحيات الحساب",
      409: "تعارض في حالة الطلب (409) — حدّث الصفحة وحاول مجدداً",
      429: "طلبات كثيرة (429) — انتظر قليلاً ثم حاول مجدداً"
    };
    const err = new Error(map[data.error] || statusMessages[res.status] || "فشل الطلب (" + (data.error || res.status) + ")");
    err.code = data.error || `http_${res.status}`;
    err.status = res.status;
    err.requestId = data.requestId || "";
    err.ref = ref.slice(-8);
    throw err;
  }
  return data;
}

/* ═══ 6) Image compression + upload ═══ */
async function compressAndUpload(file, maxDim = 1280, quality = 0.82, extra = {}, { signal = null, onStage = null, uploadId = null, onProgress = null } = {}) {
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

  signal?.throwIfAborted();
  onStage?.("upload");
  let payload = { data: base64, mime: "image/jpeg", ...extra };
  const CHUNK = 360000;
  if (uploadId && base64.length > CHUNK) {
    const total = Math.ceil(base64.length / CHUNK);
    try {
      const state0 = await api("/upload-chunk", { uploadId }, { signal });
      const have = new Set(state0.received);
      for (let i = 0; i < total && !state0.url; i++) {
        if (!have.has(i)) await api("/upload-chunk", { uploadId, chunkIndex: i, total, data: base64.slice(i * CHUNK, (i + 1) * CHUNK) }, { signal });
        onProgress?.((i + 1) / total);
      }
      payload = { uploadId, mime: "image/jpeg" };
    } catch (e) {
      if (e.code !== "not_found") throw e;
    }
  }
  const res = await api("/upload", payload, { signal });
  if (!res.url || !safeImg(res.url)) throw new Error("رابط الصورة غير صالح");
  return res.url;
}

/* Private media: passphrases remain in memory for this page session only. */
let privateMediaPassphrase = null;
function clearPrivateMediaPassphrase() { privateMediaPassphrase = null; }
async function getPrivateMediaPassphrase() {
  if (privateMediaPassphrase) return privateMediaPassphrase;
  if (!window.Swal) throw new Error("يلزم فتح نافذة آمنة لإدخال عبارة مرور التشفير");
  const ask = await Swal.fire({ didOpen: () => { Swal.getContainer().style.zIndex = "12000"; }, title: "حماية الملفات الحساسة", input: "password", inputLabel: "عبارة مرور مفتاح التشفير (ليست كلمة مرور حسابك)", inputAttributes: { autocomplete: "current-password", autocapitalize: "off" }, showCancelButton: true, confirmButtonText: "متابعة", cancelButtonText: "إلغاء" });
  if (!ask.isConfirmed || typeof ask.value !== "string" || ask.value.length < 12) throw new Error("أدخل عبارة مرور تشفير لا تقل عن 12 حرفاً");
  privateMediaPassphrase = ask.value;
  return privateMediaPassphrase;
}
async function compressAndUploadPrivateChatImage(file, chatId) {
  if (!file || !/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error("صيغة الصورة غير مدعومة");
  if (file.size > 15 * 1024 * 1024) throw new Error("الصورة كبيرة جداً قبل الضغط");
  const source = await new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = () => reject(new Error("تعذرت قراءة الصورة")); r.readAsDataURL(file); });
  const img = await new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = () => reject(new Error("تعذر فتح الصورة")); i.src = source; });
  const scale = Math.min(1, 1000 / Math.max(img.width, img.height));
  const canvas = document.createElement("canvas"); canvas.width = Math.max(1, Math.round(img.width * scale)); canvas.height = Math.max(1, Math.round(img.height * scale));
  const ctx = canvas.getContext("2d"); if (!ctx) throw new Error("تعذر تجهيز الصورة");
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", 0.78));
  if (!blob || blob.size > 650000) throw new Error("حجم الصورة بعد الضغط يتجاوز الحد الآمن");
  const passphrase = await getPrivateMediaPassphrase();
  const result = await uploadEncryptedPrivateFile(api, state.user.uid, passphrase, blob, "chat", chatId);
  if (!result?.encrypted || !result?.url) throw new Error("لم يؤكد الخادم حفظ الصورة مشفرة");
  return result.url;
}

/* Encrypted receipt upload: private receipts never use the plaintext upload path. */
async function compressAndUploadPrivateReceipt(file, passphrase) {
  if (!file || !/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error("أرفق صورة إيصال بصيغة JPG أو PNG أو WebP");
  if (file.size > 15 * 1024 * 1024) throw new Error("صورة الإيصال كبيرة جداً قبل الضغط");
  const source = await new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = () => reject(new Error("تعذر قراءة الإيصال")); r.readAsDataURL(file); });
  const img = await new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = () => reject(new Error("تعذر فتح الإيصال")); i.src = source; });
  const scale = Math.min(1, 1100 / Math.max(img.width, img.height));
  const canvas = document.createElement("canvas"); canvas.width = Math.max(1, Math.round(img.width * scale)); canvas.height = Math.max(1, Math.round(img.height * scale));
  const ctx = canvas.getContext("2d"); if (!ctx) throw new Error("تعذر تجهيز صورة الإيصال");
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", 0.78));
  if (!blob || blob.size > 650000) throw new Error("حجم الإيصال بعد الضغط يتجاوز الحد الآمن");
  const result = await uploadEncryptedPrivateFile(api, state.user.uid, passphrase, blob, "receipt");
  if (!result?.encrypted || !result?.url) throw new Error("لم يؤكد الخادم حفظ الإيصال مشفراً");
  return result.url;
}

/* ═══ 7) E2EE ═══ */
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
    { name: "ECDH", namedCurve: "P-256" }, true, ["deriveKey"]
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
    "raw", buyerPubRaw, { name: "ECDH", namedCurve: "P-256" }, true, []
  );
  const eph = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" }, true, ["deriveKey"]
  );
  const aesKey = await crypto.subtle.deriveKey(
    { name: "ECDH", public: buyerPub },
    eph.privateKey,
    { name: "AES-GCM", length: 256 }, false, ["encrypt"]
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const enc = new TextEncoder();
  const plaintext = enc.encode(JSON.stringify(payloadObj));
  const aad = enc.encode(chatId);
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aad }, aesKey, plaintext
  );
  const ephPubRaw = await crypto.subtle.exportKey("raw", eph.publicKey);
  const msg = "DMNENC1:" + JSON.stringify({
    k: b64FromBuf(ephPubRaw), i: b64FromBuf(iv), c: b64FromBuf(ct)
  });
  if (msg.length >= 1900) throw new Error("البيانات طويلة جداً — اختصر الملاحظات");
  return msg;
}

async function decryptHandover(chatId, buyerPrivateKey, msgText) {
  const raw = msgText.slice("DMNENC1:".length);
  const obj = JSON.parse(raw);
  const ephPub = await crypto.subtle.importKey(
    "raw", bufFromB64(obj.k), { name: "ECDH", namedCurve: "P-256" }, true, []
  );
  const aesKey = await crypto.subtle.deriveKey(
    { name: "ECDH", public: ephPub },
    buyerPrivateKey,
    { name: "AES-GCM", length: 256 }, false, ["decrypt"]
  );
  const dec = new TextDecoder();
  const plainBuf = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: bufFromB64(obj.i), additionalData: new TextEncoder().encode(chatId) },
    aesKey, bufFromB64(obj.c)
  );
  return JSON.parse(dec.decode(plainBuf));
}

/* ═══ 8) Auth helpers ═══ */
function randomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let s = "";
  for (let i = 0; i < 6; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return "DMN-" + s;
}

async function ensureUserRecord(user) {
  try {
    let ref = "";
    try { ref = localStorage.getItem("daman_ref") || ""; } catch {}
    const res = await api("/user-create", ref ? { ref } : {});
    try { localStorage.removeItem("daman_ref"); } catch {}
    console.log("[DAMAN] user record ready:", user.uid, "existed:", res.existed);
  } catch (e) {
    console.error("[DAMAN] /user-create failed:", e);
    try {
      const uref = R("users/" + user.uid);
      const snap = await get(uref);
      if (!snap.exists()) {
        const baseName = (user.displayName || (user.email ? user.email.split("@")[0] : "مستخدم")).slice(0, 60);
        const payload = {
          name: baseName,
          createdAt: Date.now(),
          lastSeen: Date.now(),
          deviceInfo: navigator.userAgent.slice(0, 120),
          refCode: randomCode()
        };
        if (user.email) payload.email = String(user.email).slice(0, 200);
        await set(uref, payload);
        console.log("[DAMAN] user record created via fallback:", user.uid);
      } else {
        update(uref, { lastSeen: Date.now() }).catch(() => {});
      }
    } catch (e2) {
      throw new Error("تعذر إنشاء ملف المستخدم: " + (e.message || e2.message || ""));
    }
  }
}

function timestampMs(value) {
  if (typeof value === "string" && !/^\d+$/.test(value)) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n < 1e12 ? n * 1000 : n;
}

function accountBlockInfo(profile) {
  if (!profile) return null;
  const candidates = [
    { type: "deleted", active: profile.deleted === true || profile.isDeleted === true || profile.status === "deleted", until: profile.deletedUntil || profile.deletedExpiresAt },
    { type: "banned", active: profile.banned === true || profile.isBanned === true || profile.status === "banned", until: profile.banUntil || profile.bannedUntil || profile.banExpiresAt },
    { type: "suspended", active: profile.suspended === true || profile.status === "suspended", until: profile.suspendedUntil || profile.suspensionExpiresAt || profile.suspendedExpiresAt || profile.banUntil || profile.bannedUntil || profile.banExpiresAt }
  ];
  const block = candidates.find(item => {
    if (!item.active) return false;
    const until = timestampMs(item.until || profile.restrictionUntil || profile.expiresAt);
    return until === null || until > Date.now();
  });
  if (!block) return null;
  const until = timestampMs(block.until || profile.restrictionUntil || profile.expiresAt);
  return {
    type: block.type,
    reason: String(profile.banReason || profile.suspensionReason || profile.deletedReason || profile.reason || "").trim(),
    until
  };
}

function remainingBlockTime(until) {
  if (!until) return "دون مدة محددة";
  const ms = until - Date.now();
  if (ms <= 0) return "انتهت المدة";
  const days = Math.floor(ms / 86400000);
  const hours = Math.floor((ms % 86400000) / 3600000);
  const minutes = Math.max(1, Math.floor((ms % 3600000) / 60000));
  if (days) return `${days} يوم و${hours} ساعة`;
  if (hours) return `${hours} ساعة و${minutes} دقيقة`;
  return `${minutes} دقيقة`;
}

function signOutBlockedUser(notice, user) {
  if (!user) return;
  notice.tokenPromise = user.getIdToken()
    .then(token => {
      notice.supportToken = token;
      return token;
    })
    .catch(err => {
      console.error("[DAMAN] blocked account support token unavailable:", err);
      return null;
    });
  notice.tokenPromise.then(() =>
    signOut(auth).catch(err => console.error("[DAMAN] blocked account sign-out failed:", err))
  );
}

function enterAccountBlock(uid, block) {
  if (state.blockNotice?.uid === uid) {
    Object.assign(state.blockNotice, block);
    if (state.user && !state.blockNotice.signingOut) {
      const notice = state.blockNotice;
      notice.signingOut = true;
      signOutBlockedUser(notice, state.user);
      if (window.Swal?.isVisible()) Swal.close();
      render();
    }
    return;
  }
  const currentUser = state.user;
  const notice = {
    uid, ...block, supportToken: null, signingOut: true,
    tokenPromise: Promise.resolve(null)
  };
  state.blockNotice = notice;
  if (state.notifUnsub) { state.notifUnsub(); state.notifUnsub = null; }
  if (state.chatsUnsub) { state.chatsUnsub(); state.chatsUnsub = null; }
  if (state.supportUnsub) { state.supportUnsub(); state.supportUnsub = null; }
  if (state.userNotifsUnsub) { state.userNotifsUnsub(); state.userNotifsUnsub = null; }
  if (state.profileUnsub) { state.profileUnsub(); state.profileUnsub = null; }
  if (window.Swal?.isVisible()) Swal.close();
  setActiveNav("");
  render();
  if (currentUser) signOutBlockedUser(notice, currentUser);
}

async function maybeShowPopupNotification(uid, notifications, userNotifications = {}) {
  if (state.popupShown || state.popupCheckRunning || state.blockNotice || !state.user || state.user.uid !== uid || !window.Swal) return;
  state.popupCheckRunning = true;
  try {
    const seenSnap = await get(R(`user_notifications/${uid}/seen`));
    if (!state.user || state.user.uid !== uid || state.popupShown || state.blockNotice) return;
    const seen = seenSnap.val() || {};
    const candidates = [
      ...Object.entries(notifications || {}).map(([id, item]) => [id, item, "notifications"]),
      ...Object.entries(userNotifications?.notifications || userNotifications || {})
        .filter(([id]) => id !== "seen")
        .map(([id, item]) => [id, item, "user_notifications"])
    ]
      .filter(([id, n]) => {
        const expiry = timestampMs(n?.expiresAt || n?.expires || n?.expiryAt);
        const oncePerUser = n?.oncePerUser !== false;
        return (n?.mode === "popup" || n?.popup === true)
          && (!oncePerUser || (!n?.read && !n?.seen && !seen[id]))
          && (!expiry || expiry > Date.now());
      })
      .sort((a, b) => Number(b[1]?.at || b[1]?.createdAt || 0) - Number(a[1]?.at || a[1]?.createdAt || 0));
    if (!candidates.length) return;

    const [notifId, notif, source] = candidates[0];
    state.popupShown = true;
    await Swal.fire({
      title: esc(notif.title || "إشعار"),
      html: `<p style="text-align:right;direction:rtl;line-height:1.8">${esc(notif.body || "")}</p>`,
      icon: "info",
      showCloseButton: true,
      showConfirmButton: true,
      confirmButtonText: "إغلاق",
      allowOutsideClick: false,
      allowEscapeKey: false
    });
    if (notif.oncePerUser !== false) {
      const readAt = Date.now();
      await set(R(`user_notifications/${uid}/seen/${notifId}`), readAt);
      if (source === "notifications") {
        await update(R(`notifications/${uid}/${notifId}`), { read: true });
      }
    }
  } catch (err) {
    console.error("[DAMAN] popup notification failed:", err);
  } finally {
    state.popupCheckRunning = false;
  }
}

async function openBlockedSupport() {
  const notice = state.blockNotice;
  if (!notice || !window.Swal) return;
  const result = await Swal.fire({
    title: "مراسلة الدعم",
    html: `<p style="text-align:right;direction:rtl;margin-bottom:10px">سيتم إرسال معرّف حسابك والسبب المعروض إلى فريق الدعم.</p>
      <div style="text-align:right;direction:rtl;font-size:12px;color:var(--text-3);margin-bottom:10px">
        <div>UID: <b dir="ltr">${esc(notice.uid)}</b></div>
        <div>السبب: ${esc(notice.reason || "غير محدد")}</div>
      </div>`,
    input: "textarea",
    inputLabel: "رسالتك للدعم",
    inputPlaceholder: "اكتب تفاصيل إضافية (اختياري)",
    inputAttributes: { maxlength: "1000", "aria-label": "رسالتك للدعم" },
    showCancelButton: true,
    confirmButtonText: "إرسال",
    cancelButtonText: "إلغاء",
    allowOutsideClick: () => !Swal.isLoading(),
    preConfirm: async (message) => {
      try {
        const token = notice.supportToken || await notice.tokenPromise;
        if (!token) throw new Error("تعذر تجهيز صلاحية الإرسال. اضغط «التحقق مجدداً» ثم حاول مرة أخرى.");
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 15000);
        let response;
        try {
          const reqId = push(R("support_requests")).key;
          response = await fetch(`${FIREBASE_CONFIG.databaseURL}/.json?auth=${encodeURIComponent(token)}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              [`cooldowns/${notice.uid}/support`]: { at: { ".sv": "timestamp" }, id: reqId },
              [`support_requests/${reqId}`]: {
                uid: notice.uid,
                reason: String(notice.reason || "غير محدد").slice(0, 300),
                message: String(message || "").trim().slice(0, 1000),
                createdAt: Date.now(),
                status: "open"
              }
            }),
            signal: controller.signal
          });
        } catch (cause) {
          throw new Error(cause?.name === "AbortError"
            ? "انتهت مهلة الإرسال. تحقق من الاتصال وحاول مجدداً."
            : "تعذر الاتصال بالدعم. تحقق من الإنترنت وحاول مجدداً.");
        } finally {
          clearTimeout(timeoutId);
        }
        if (!response.ok) {
          if (response.status === 401 || response.status === 403) {
            throw new Error("تعذر الإرسال. يمكنك إرسال طلب واحد كل 5 دقائق، وإن تكرر الخطأ اضغط «التحقق مجدداً».");
          }
          throw new Error(`تعذر إرسال الطلب (HTTP ${response.status}). حاول مجدداً.`);
        }
        notice.supportToken = null;
        return true;
      } catch (err) {
        Swal.showValidationMessage(err.message || "تعذر إرسال الطلب");
        return false;
      }
    }
  });
  if (result.isConfirmed) {
    await Swal.fire({ icon: "success", title: "وصلت رسالتك إلى الدعم", confirmButtonText: "حسناً" });
  }
}

function subscribeProfile(uid) {
  if (state.profileUnsub) state.profileUnsub();
  state.profileUnsub = onValue(R("users/" + uid), (snap) => {
    const hadProfile = state.profile !== null;
    state.profile = snap.val() || null;
    if (state.profile) state.sellers.set(uid, { data: state.profile, at: Date.now() });
    updateHeaderBalance();
    const block = accountBlockInfo(state.profile) || (!snap.exists() && hadProfile
      ? { type: "deleted", reason: "تم حذف الحساب.", until: null }
      : null);
    if (block) {
      enterAccountBlock(uid, block);
      return;
    }
    if (state.blockNotice?.uid === uid && !state.blockNotice.signingOut) {
      state.blockNotice = null;
      render();
    }
    if (state.route.name === "me" || state.route.name === "settings") render();
    if (state.route.name === "edit-profile" && !$("ep-page")) render();
    if (state.route.name === "wallet") {
      /* تحديث الرصيد في مكانه حتى لا تُمسح الحقول أثناء الكتابة */
      const bal = $("wallet-balance-num");
      if (bal) bal.textContent = Number(state.profile?.balance || 0);
    }
  });
}

function subscribeUserBadges(uid) {
  state.seenNotifIds = new Set();
  state.notifPrimed = false;

  if (state.notifUnsub) state.notifUnsub();
  state.notifUnsub = onValue(query(R("notifications/" + uid), limitToLast(40)), (snap) => {
    const notifications = snap.val() || {};
    const entries = Object.entries(notifications);
    const unread = entries.filter(([, n]) => !n.read).length;
    const badge = $("notif-badge");
    if (badge) {
      if (unread > 0) {
        badge.textContent = unread > 99 ? "+99" : String(unread);
        badge.classList.remove("hidden");
      } else badge.classList.add("hidden");
    }

    const newItems = entries
      .filter(([id, n]) => !n.read && !state.seenNotifIds.has(id))
      .sort((a, b) => Number(a[1]?.at || 0) - Number(b[1]?.at || 0));

    if (state.notifPrimed && newItems.length && !state.blockNotice) {
      const [latestId, latest] = newItems[newItems.length - 1];
      const nType = latest.type === "error" ? "error" : latest.type === "warn" ? "warn" : latest.type === "success" ? "success" : "info";
      showPushBanner(latest.title || "إشعار جديد", latest.body || "", {
        type: nType,
        actionLabel: "عرض",
        onAction: () => navigate("notifications"),
        duration: 6000
      });
      void latestId;
    }
    entries.forEach(([id]) => state.seenNotifIds.add(id));
    state.notifPrimed = true;

    maybeShowPopupNotification(uid, notifications);
  });

  if (state.userNotifsUnsub) state.userNotifsUnsub();
  state.userNotifsUnsub = onValue(R(`user_notifications/${uid}`), snap => {
    maybeShowPopupNotification(uid, {}, snap.val() || {});
  });

  if (state.supportUnsub) state.supportUnsub();
  state.supportUnsub = onValue(R(`support_tickets/${uid}/unreadUser`), (snap) => {
    const n = Number(snap.val() || 0), b = $("support-badge");
    if (!b) return;
    b.textContent = n > 99 ? "+99" : String(n);
    b.classList.toggle("hidden", !n || state.route.name === "support");
  }, () => {});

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
      } else b.classList.add("hidden");
    }
    if (state.route.name === "chats") render();
  });
}

function updateHeaderBalance() {
  const chip = $("balance-chip"), txt = $("balance-text");
  if (!chip || !txt) return;
  if (!state.user || !state.profile) { chip.style.display = "none"; return; }
  chip.style.display = "inline-flex";
  txt.textContent = fmtSDG(state.profile.balance || 0);
}

/* ═══ 9) Theme + Header ═══ */
function setTheme(dark) {
  document.documentElement.classList.toggle("dark", dark);
  try { localStorage.setItem("daman-theme", dark ? "dark" : "light"); } catch {}
}

function setupHeaderEvents() {
  $("brand-link")?.addEventListener("click", () => navigate("feed"));
  $("btn-notifications")?.addEventListener("click", () => {
    if (!state.user) return navigate("me");
    navigate("notifications");
  });
  document.querySelectorAll("#nav .nav-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tab = btn.dataset.tab;
      if (!state.user && tab !== "feed") {
        return promptSignup();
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

/* ═══ 10) Router ═══ */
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
  const guard = state.leaveGuard, next = parseHash();
  if (guard && state.route.name === "edit-profile" && next.name !== "edit-profile") {
    const cropWasOpen = guard.closeCrop();
    if (cropWasOpen || guard.dirty()) {
      history.pushState(null, "", "#edit-profile");
      if (!cropWasOpen) guard.confirm().then((ok) => {
        if (!ok) return;
        state.leaveGuard = null;
        navigate(next.name, next.param);
      });
      return;
    }
  }
  state.navDepth++;
  const from = state.route?.name;
  state.uploadCleanup?.();
  closeNotice();
  state.route = parseHash();
  feedScroll.restore = from === "post" && state.route.name === "feed" && feedScroll.y > 0;
  render();
  window.scrollTo({ top: 0, behavior: "instant" });
});

window.addEventListener("beforeunload", (e) => { if (state.leaveGuard?.dirty()) { e.preventDefault(); e.returnValue = ""; } });

/* ═══ 11) Render dispatcher ═══ */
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
  const el = $("ticker"), inner = $("ticker-inner");
  if (!el || !inner) return;
  if (!txt) { el.classList.add("hidden"); return; }
  el.classList.remove("hidden");
  inner.textContent = txt + "   •   " + txt;
}

async function render() {
  clearLive();
  document.body.classList.toggle("chat-mode", state.route.name === "chat" || (state.route.name === "support" && !!state.user));
  document.body.classList.toggle("account-blocked", !!state.blockNotice);
  const fullPage = state.route.name === "settings" || (!!state.user && ["notifications", "edit-profile"].includes(state.route.name));
  document.body.classList.toggle("settings-mode", fullPage && !state.blockNotice);
  state.renderSeq++;
  const appEl = $("app");
  if (!appEl) return;

  if (state.blockNotice) {
    setActiveNav("");
    const b = state.blockNotice;
    appEl.innerHTML = `
      <section class="account-block-screen" role="alert">
        <div class="account-block-icon"><i class="fa-solid fa-user-lock" aria-hidden="true"></i></div>
        <span class="account-block-kicker">حالة الحساب</span>
        <h1>تم إيقاف الوصول إلى حسابك</h1>
        <p class="account-block-reason">${esc(b.reason || "تم تقييد هذا الحساب. راسل الدعم لمعرفة التفاصيل.")}</p>
        <div class="account-block-meta">
          <div><span>معرّف الحساب</span><b dir="ltr">${esc(b.uid)}</b></div>
          <div><span>المدة المتبقية</span><b>${esc(remainingBlockTime(b.until))}</b></div>
        </div>
        <div class="account-block-actions">
          <button type="button" class="btn btn-primary" data-action="blocked-support"><i class="fa-solid fa-headset"></i> مراسلة الدعم</button>
          <button type="button" class="btn btn-ghost" data-action="blocked-login"><i class="fa-solid fa-arrow-rotate-right"></i> التحقق مجدداً</button>
        </div>
      </section>`;
    return;
  }

  if (!state.user) {
    if (state.route.name === "settings") return renderSettings(appEl);
    if (["feed", "post"].includes(state.route.name)) {
      setActiveNav("feed");
      return renderFeed(appEl, true);
    }
    if (state.route.name === "user") return renderProfile(appEl, state.route.param);
    return renderAuth(appEl);
  }

  switch (state.route.name) {
    case "feed": return renderFeed(appEl, false);
    case "post": return renderPostDetail(appEl, state.route.param);
    case "add": return renderAddPost(appEl);
    case "chats": setActiveNav("chats"); return renderChatsList(appEl);
    case "chat": setActiveNav("chats"); return renderChat(appEl, state.route.param);
    case "support": setActiveNav(""); return renderSupport(appEl);
    case "dashboard": setActiveNav("me"); return renderDashboard(appEl);
    case "wallet": setActiveNav("wallet"); return renderWallet(appEl);
    case "me": setActiveNav("me"); return renderMe(appEl);
    case "settings": setActiveNav(""); return renderSettings(appEl);
    case "notifications": setActiveNav(""); return renderNotifications(appEl);
    case "edit-profile": setActiveNav(""); return renderEditProfile(appEl);
    case "user": setActiveNav(""); return renderProfile(appEl, state.route.param);
    default: navigate("feed");
  }
}

/* ═══ 12) Auth screen ═══ */
function renderAuth(root) {
  setActiveNav("");
  root.innerHTML = `
    <div class="auth-screen">
      <div class="auth-card">
        <div class="auth-logo" aria-hidden="true">D</div>
        <h1 class="auth-title">ضمان DAMAN P2P</h1>
        <p class="auth-sub">سوق آمن لبيع وشراء حسابات الألعاب في السودان — الأموال محجوزة حتى تأكيد الاستلام.</p>
        <button type="button" class="auth-google" data-action="google-signin" ${state.signingIn ? "disabled" : ""}>
          <i class="fa-brands fa-google" style="color:#EA4335"></i>
          ${state.signingIn ? "جارٍ تسجيل الدخول..." : "متابعة باستخدام Google"}
        </button>
        <p class="auth-terms">
          بالمتابعة أنت توافق على
          <a href="terms.html">الشروط والأحكام</a> و
          <a href="privacy.html">سياسة الخصوصية</a>.
        </p>
        <p style="font-size:10px;color:var(--text-4);margin-top:12px;line-height:1.6">
          ملاحظة: إذا فشل الدخول، جرّب تفعيل VPN مؤقتاً ثم أعد المحاولة.
        </p>
      </div>
    </div>`;
}

/* ═══ Sellers, trust, likes ═══ */
async function getSeller(uid) {
  if (!isId(uid)) return {};
  const hit = state.sellers.get(uid);
  if (hit && Date.now() - hit.at < 60000) return hit.data;
  let data = {};
  try {
    if (state.user && state.user.uid === uid) {
      data = (await get(R("users/" + uid))).val() || {};
    } else {
      const pub = (await get(R("public_profiles/" + uid))).val();
      if (pub && typeof pub === "object") {
        data = pub;
      } else {
        try { data = (await get(R("users/" + uid))).val() || {}; }
        catch { data = { unreadable: true }; }
      }
    }
  } catch (e) {
    console.warn("[DAMAN] seller read failed:", e.message);
    data = { unreadable: true };
  }
  state.sellers.set(uid, { data, at: Date.now() });
  return data;
}

function trustScore(u) {
  let s = 50;
  if (u.verified) s += 10;
  s += Math.min(20, Number(u.completedDeals || 0) * 2);
  if (Number(u.ratingCount) > 0) s += (Number(u.ratingAvg || 0) - 3) * 10;
  s -= Number(u.strikes || 0) * 15;
  return Math.max(0, Math.min(100, Math.round(s)));
}

const isProUser = (u) => Number(u?.proUntil || 0) > Date.now();
const photosOf = (p) => Object.values(p.photos || {}).filter(safeImg);

function avatarHtml(u, name) {
  const photo = safeImg(u?.photo);
  if (photo) return `<img src="${esc(photo)}" alt="">`;
  const letters = String(name || "؟").trim().split(/\s+/).slice(0, 2).map((w) => Array.from(w)[0] || "").join("\u200c");
  return esc(letters.toUpperCase());
}

function isVipPost(p) {
  const u = state.sellers.get(p.sellerId)?.data;
  if (!u) return false;
  if (u.unreadable) return p.sellerIsPro === true;
  return isProUser(u);
}

const VIP_BADGE = `<span class="vip-badge"><i class="fa-solid fa-crown"></i> VIP</span>`;
const VIP_PERKS = [
  ["fa-bolt", "فرصة ظهور إعلانك في شريط VIP العشوائي أعلى السوق"],
  ["fa-arrow-up", "تصدّر قائمة «الأحدث»"],
  ["fa-crown", "شارة VIP ذهبية بجانب اسمك"],
  ["fa-gem", "إطار ذهبي لصورتك وإعلاناتك وملفك"]
];

function kycStatusPill(status) {
  if (status === "approved") return `<span class="kyc-status-pill verified"><i class="fa-solid fa-circle-check"></i> موثق</span>`;
  if (status === "pending") return `<span class="kyc-status-pill pending"><i class="fa-solid fa-clock"></i> قيد المراجعة</span>`;
  return `<span class="kyc-status-pill unverified"><i class="fa-solid fa-shield"></i> غير موثق</span>`;
}

async function loadMyLikes() {
  if (!state.user) { state.myLikes = new Set(); return; }
  try { state.myLikes = new Set((await api("/my-likes")).ids || []); }
  catch (e) { console.warn("[DAMAN] likes load failed:", e.message); }
}

function paintLike(postId, liked, count) {
  if (liked) state.myLikes.add(postId); else state.myLikes.delete(postId);
  const cached = state.postsCache.find((p) => p.id === postId);
  if (cached) cached.likes = count;
  document.querySelectorAll("[data-like]").forEach((b) => {
    if (b.dataset.like !== postId) return;
    b.classList.toggle("liked", liked);
    b.innerHTML = likeInner(liked, count);
  });
}

async function toggleLike(postId) {
  if (!state.user) return promptSignup();
  await guarded("like_" + postId, null, async () => {
    const was = state.myLikes.has(postId);
    const shown = document.querySelector(`[data-like="${CSS.escape(postId)}"]`)?.textContent;
    const before = Number(state.postsCache.find((p) => p.id === postId)?.likes ?? parseInt(shown, 10)) || 0;
    paintLike(postId, !was, Math.max(0, before + (was ? -1 : 1)));
    try {
      const res = await api("/like", { postId });
      paintLike(postId, res.liked, res.count);
      if (res.liked === was) toast("تم تحديث حالة الإعجاب من الخادم", "info");
    } catch (e) {
      paintLike(postId, was, before);
      toast("تعذر حفظ الإعجاب", "error");
    }
  });
}

function likeInner(liked, count) {
  return `<i class="fa-${liked ? "solid" : "regular"} fa-heart"></i>${Number(count) > 0 ? " " + Number(count) : ""}`;
}

/* ═══ Post card ═══ */
function photoGridHtml(photos, alt) {
  if (!photos.length) return `<div class="empty-state" style="height:100%;padding:0"><i class="fa-regular fa-image"></i></div>`;
  const shown = photos.slice(0, 4);
  return `<div class="collage c${shown.length}">${shown.map((u, i) => `
    <div class="collage-cell"><img src="${esc(u)}" alt="${esc(alt)}" loading="lazy" decoding="async">${i === 3 && photos.length > 4 ? `<span class="collage-more">+${photos.length - 4}</span>` : ""}</div>`).join("")}</div>`;
}

function postCardHtml(p, showStatus = false) {
  const seller = state.sellers.get(p.sellerId)?.data;
  const vip = isVipPost(p);
  const liked = state.myLikes.has(p.id);
  const statusLabel = { pending: "قيد المراجعة", active: "نشط", sold: "مباع", deleted: "مرفوض" }[p.status] || p.status || "";
  return `
    <article class="post-card ${vip ? "vip" : ""}" data-post-id="${esc(p.id)}" role="button" tabindex="0">
      <div class="post-photos">
        ${photoGridHtml(photosOf(p), p.game || "")}
        <span class="post-price-tag">${fmtSDG(p.price)}</span>
        ${vip ? `<span class="vip-corner"><i class="fa-solid fa-crown"></i> VIP</span>` : ""}
        <div class="post-badges-top">
          ${p.featured === true ? `<span class="badge badge-featured"><i class="fa-solid fa-star"></i> مميز</span>` : ""}
          ${showStatus ? `<span class="badge badge-status">${esc(statusLabel)}</span>` : ""}
        </div>
      </div>
      <div class="post-body">
        <div class="post-row">
          <div class="post-game">${esc(p.game || "")}</div>
          ${p.server ? `<span class="post-server-tag">${esc(p.server)}</span>` : ""}
        </div>
        <p class="post-desc">${esc(p.desc || "")}</p>
        <div class="post-seller-row">
          <div class="post-seller">
            <div class="post-seller-avatar ${vip ? "vip-frame" : ""}">${avatarHtml(seller, p.sellerName)}</div>
            <span class="post-seller-name">${esc(p.sellerName || "بائع")}</span>
            ${vip ? VIP_BADGE : ""}
            ${seller?.verified ? `<i class="fa-solid fa-circle-check verified-icon"></i>` : ""}
          </div>
          ${seller?.name ? `<span class="post-trust"><i class="fa-solid fa-shield-halved"></i> ${trustScore(seller)}%</span>` : ""}
        </div>
        <div class="post-foot">
          <span class="post-views"><i class="fa-solid fa-eye"></i> ${Number(p.views || 0)} • ${timeAgo(p.createdAt)}</span>
          <button type="button" class="post-icon-btn like-btn ${liked ? "liked" : ""}" data-like="${esc(p.id)}" aria-label="إعجاب">${likeInner(liked, p.likes)}</button>
        </div>
      </div>
    </article>`;
}

function bindCards(box) {
  box.querySelectorAll("[data-post-id].post-card").forEach((el) => {
    const open = () => {
      if (!state.user) return promptSignup();
      if (el.closest("#feed-grid")) feedScroll.y = window.scrollY;
      navigate("post", el.dataset.postId);
    };
    el.addEventListener("click", (e) => {
      const like = e.target.closest("[data-like]");
      if (like) return toggleLike(like.dataset.like);
      open();
    });
    el.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target === el) open(); });
  });
}

/* ═══ 13) Feed ═══ */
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
  const sortChip = (key, icon, label) => `<button type="button" class="sort-chip ${state.feedFilter.sort === key ? "active" : ""}" data-sort="${key}"><i class="fa-solid ${icon}"></i> ${label}</button>`;
  root.innerHTML = `
    <section class="vip-wrap hidden" id="vip-wrap">
      <div class="vip-header">
        <div class="vip-header-title"><i class="fa-solid fa-crown"></i> حسابات VIP المميزة</div>
        <div class="vip-header-sub">اختيار عشوائي</div>
      </div>
      <div class="vip-viewport"><div class="vip-track" id="vip-strip"></div></div>
    </section>
    <div class="feed-stale hidden" id="feed-stale" role="status"></div>
    <div class="search-bar">
      <div class="search-bar-icon">
        <i class="fa-solid fa-magnifying-glass"></i>
        <input type="search" id="feed-search" placeholder="ابحث عن لعبة أو وصف..." value="${esc(state.feedFilter.q)}" aria-label="بحث">
      </div>
    </div>
    <div class="filters" id="feed-filters"></div>
    <div class="sort-row" id="feed-sort">
      ${sortChip("random", "fa-shuffle", "عشوائي")}
      ${sortChip("new", "fa-clock", "الأحدث")}
      ${sortChip("old", "fa-clock-rotate-left", "الأقدم")}
      ${sortChip("vip", "fa-crown", "VIP فقط")}
      ${sortChip("price_asc", "fa-arrow-down-short-wide", "الأرخص")}
      ${sortChip("price_desc", "fa-arrow-up-wide-short", "الأغلى")}
    </div>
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
        state.feedLimit = 60;
        paintFeed();
      }, 220);
    });
  }
  root.querySelectorAll("[data-sort]").forEach((chip) => {
    chip.addEventListener("click", () => {
      state.feedFilter.sort = chip.dataset.sort;
      state.feedLimit = 60;
      if (chip.dataset.sort === "random") feedSeed = newSeed(); /* خلط جديد عند كل ضغطة */
      root.querySelectorAll("[data-sort]").forEach((c) => c.classList.toggle("active", c === chip));
      paintFeed();
    });
  });

  const seq = state.renderSeq;
  await Promise.all([loadSettings().catch(() => {}), loadMyLikes()]);
  if (seq !== state.renderSeq) return;
  const feedFailed = (e) => {
    const grid = $("feed-grid");
    if (seq !== state.renderSeq || !grid || !grid.querySelector(".skeleton-card")) return;
    if (showCachedFeed()) return;
    grid.innerHTML = errorStateHtml("تعذر تحميل الإعلانات", e);
  };
  const feedTimer = setTimeout(() => feedFailed(new Error("network")), 15000);
  state.unsubs.push(() => clearTimeout(feedTimer));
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
        state.feedLimit = 60;
        filterEl.querySelectorAll(".filter-chip").forEach((c) => c.classList.toggle("active", c === chip));
        paintFeed();
      });
    });
  }

  const unsub = onValue(query(R("posts"), orderByChild("status"), equalTo("active"), limitToLast(500)), (snap) => {
    const map = snap.val() || {};
    state.postsCache = Object.entries(map)
      .map(([id, p]) => ({ id, ...p }))
      .filter((p) => p.status === "active")
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    state.feedAt = Date.now();
    cacheFeed();
    setStale(0);
    paintFeed();
    paintVipStrip();
    const ids = [...new Set(state.postsCache.map((p) => p.sellerId))];
    Promise.all(ids.map(getSeller)).then(() => {
      if (seq !== state.renderSeq) return;
      paintFeed();
      paintVipStrip();
    });
  }, feedFailed);
  state.unsubs.push(unsub);

  const onNet = () => {
    if (navigator.onLine === false) { if (state.feedAt) setStale(state.feedAt); else showCachedFeed(); }
    else setStale(0);
  };
  window.addEventListener("offline", onNet);
  window.addEventListener("online", onNet);
  state.unsubs.push(() => { window.removeEventListener("offline", onNet); window.removeEventListener("online", onNet); });
  if (navigator.onLine === false) onNet();
}

const FEED_CACHE = "daman_feed_cache";
try { Object.assign(state.feedFilter, JSON.parse(sessionStorage.getItem("daman_feed_filter_v2")) || {}); } catch {}

function cacheFeed() {
  try { localStorage.setItem(FEED_CACHE, JSON.stringify({ at: Date.now(), posts: state.postsCache.slice(0, 60) })); } catch {}
}
function showCachedFeed() {
  let cached = null;
  try { cached = JSON.parse(localStorage.getItem(FEED_CACHE)); } catch {}
  if (!cached?.posts?.length || !$("feed-grid")) return false;
  if (!state.postsCache.length) state.postsCache = cached.posts;
  setStale(cached.at);
  paintFeed();
  paintVipStrip();
  return true;
}
function setStale(at) {
  const note = $("feed-stale");
  if (!note) return;
  note.classList.toggle("hidden", !at);
  if (at) note.textContent = `نسخة محفوظة • محدّث ${timeAgo(at) === "الآن" ? "الآن" : "منذ " + timeAgo(at)}`;
}

const revealed = new Set();
const feedScroll = { y: 0, restore: false };

/* ترتيب عشوائي ثابت طوال الزيارة: لا تقفز الإعلانات مع كل تحديث حي */
const newSeed = () => crypto.getRandomValues(new Uint32Array(1))[0];
let feedSeed = newSeed();
function randomRank(id) {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return seededRandom(h ^ feedSeed)();
}

function paintFeed() {
  const grid = $("feed-grid");
  if (!grid) return;
  try { sessionStorage.setItem("daman_feed_filter_v2", JSON.stringify(state.feedFilter)); } catch {}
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
  if (sort === "vip") list = list.filter(isVipPost);
  if (sort === "price_asc") list.sort((a, b) => (a.price || 0) - (b.price || 0));
  else if (sort === "price_desc") list.sort((a, b) => (b.price || 0) - (a.price || 0));
  else if (sort === "new") list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  else if (sort === "old") list.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  else list.sort((a, b) => randomRank(a.id) - randomRank(b.id)); /* VIP بلا أولوية */

  if (!list.length) {
    grid.innerHTML = `
      <div class="empty-state" style="grid-column:1/-1">
        <i class="fa-regular fa-folder-open"></i>
        <h3>لا توجد إعلانات حالياً</h3>
        <p>جرّب تغيير الفلاتر أو عد لاحقاً.</p>
      </div>`;
    return;
  }

  const more = list.length > state.feedLimit
    ? `<button type="button" class="btn btn-ghost" id="feed-more" style="grid-column:1/-1">عرض المزيد</button>` : "";
  const html = list.slice(0, state.feedLimit).map((p) => postCardHtml(p)).join("") + more;
  if (grid._html !== html || !grid.querySelector(".post-card")) {
    grid._html = html;
    grid.innerHTML = html;
    bindCards(grid);
    $("feed-more")?.addEventListener("click", () => { state.feedLimit += 60; paintFeed(); });
    let n = 0;
    grid.querySelectorAll(".post-card").forEach((card) => {
      const id = card.dataset.postId;
      if (!revealed.has(id) && n < 10) {
        card.style.animationDelay = `${n++ * 35}ms`;
        card.classList.add("reveal");
      }
      revealed.add(id);
    });
  }
  if (feedScroll.restore) {
    feedScroll.restore = false;
    requestAnimationFrame(() => requestAnimationFrame(() => window.scrollTo({ top: feedScroll.y, behavior: "instant" })));
  }
}

function paintVipStrip() {
  const wrap = $("vip-wrap"), el = $("vip-strip");
  if (!wrap || !el) return;
  const rnd = seededRandom(feedSeed);
  const pool = state.postsCache.filter(isVipPost).sort((a, b) => (a.id < b.id ? -1 : 1));
  for (let i = pool.length - 1; i > 0; i--) {
    const k = Math.floor(rnd() * (i + 1));
    [pool[i], pool[k]] = [pool[k], pool[i]];
  }
  const seen = new Set(), first = [], rest = [];
  pool.forEach((p) => { if (seen.has(p.sellerId)) rest.push(p); else { seen.add(p.sellerId); first.push(p); } });
  const items = first.concat(rest).slice(0, 12);
  wrap.classList.toggle("hidden", !items.length);

  const sig = items.map((p) => p.id + ":" + p.price).join(",");
  if (el.dataset.sig === sig) return;
  el.dataset.sig = sig;

  const card = (p, copy) => {
    const img = photosOf(p)[0];
    return `
      <button type="button" class="vip-slide" data-vip-id="${esc(p.id)}" ${copy ? 'aria-hidden="true" tabindex="-1"' : ""}>
        <div class="vip-slide-img">
          ${img ? `<img src="${esc(img)}" alt="${esc(p.game || "")}">` : ""}
          <span class="vip-slide-badge-top"><i class="fa-solid fa-crown"></i> VIP</span>
        </div>
        <div class="vip-slide-body">
          <div style="min-width:0">
            <div class="vip-slide-game">${esc(p.game || "")}</div>
            <div class="vip-slide-seller">${esc(p.sellerName || "بائع")}</div>
          </div>
          <div class="vip-slide-price">${fmtSDG(p.price)}</div>
        </div>
      </button>`;
  };
  el.onclick = (e) => {
    const b = e.target.closest("[data-vip-id]");
    if (b) navigate("post", b.dataset.vipId);
  };
  if (items.length < 2) {
    el.className = "vip-track single";
    el.innerHTML = items.map((p) => card(p)).join("");
    return;
  }
  let half = items.slice();
  while (half.length < 6) half = half.concat(items);
  el.className = "vip-track";
  el.innerHTML = half.map((p, i) => card(p, i >= items.length)).join("") + half.map((p) => card(p, true)).join("");
}

/* ═══ 14) Post Detail ═══ */
async function renderPostDetail(root, postId) {
  if (!isId(postId)) return navigate("feed");
  root.innerHTML = skeleton("post");
  const seq = state.renderSeq;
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
    const seller = await getSeller(post.sellerId);
    await loadMyLikes();
    const isOwner = state.user && state.user.uid === post.sellerId;
    const isFav = state.user ? (await get(R("favorites/" + state.user.uid + "/" + postId))).val() === true : false;
    const vip = isVipPost(state.currentPost);
    const liked = state.myLikes.has(postId);
    if (seq !== state.renderSeq) return;
    const rating = Number(seller.ratingAvg || 0).toFixed(1);

    root.innerHTML = `
      <button type="button" class="post-detail-back" data-action="go-feed"><i class="fa-solid fa-arrow-right"></i> العودة للسوق</button>
      <div class="post-detail-card ${vip ? "vip" : ""}">
        <div class="post-detail-gallery" id="gallery">
          ${photos.length ? `<img src="${esc(photos[0])}" alt="${esc(post.game || "")}" id="gallery-img">` : `<div class="empty-state"><i class="fa-regular fa-image"></i></div>`}
          ${photos.length > 1 ? `
            <button type="button" class="gallery-nav prev" data-gallery="-1" aria-label="السابق"><i class="fa-solid fa-chevron-right"></i></button>
            <button type="button" class="gallery-nav next" data-gallery="1" aria-label="التالي"><i class="fa-solid fa-chevron-left"></i></button>
            <span class="gallery-indicator" id="gallery-ind">1 / ${photos.length}</span>
            <button type="button" class="preview-all" id="preview-all"><i class="fa-solid fa-images"></i> معاينة الكل (${photos.length})</button>` : ""}
        </div>
        <div class="post-detail-head">
          <h1 class="post-detail-title">${esc(post.game || "")}</h1>
          <div class="post-detail-price">${fmtSDG(post.price)}</div>
        </div>
        <div class="post-detail-meta">
          ${vip ? VIP_BADGE : ""}
          ${post.featured === true ? `<span class="badge badge-featured"><i class="fa-solid fa-star"></i> مميز</span>` : ""}
          ${post.server ? `<span class="badge badge-neutral">${esc(post.server)}</span>` : ""}
          <span class="post-views"><i class="fa-solid fa-eye"></i> ${Number(post.views || 0)} مشاهدة</span>
          <div class="meta-actions">
            <button type="button" class="post-icon-btn like-btn ${liked ? "liked" : ""}" data-like="${esc(postId)}" aria-label="إعجاب">${likeInner(liked, post.likes)}</button>
            <button type="button" class="post-icon-btn" data-action="share-post" data-post-id="${esc(postId)}" aria-label="مشاركة"><i class="fa-solid fa-share-nodes"></i></button>
          </div>
        </div>
        <div class="guarantee-box">
          <div class="guarantee-box-icon"><i class="fa-solid fa-shield-halved"></i></div>
          <div class="guarantee-box-content">
            <div class="guarantee-box-title">ضمان DAMAN P2P</div>
            <div class="guarantee-box-text">أموالك محجوزة ولا تصل للبائع إلا بعد تأكيدك الاستلام، أو تلقائياً بعد انقضاء المهلة من فتح البيانات دون نزاع.</div>
          </div>
        </div>
        <h2 class="detail-section-title"><i class="fa-solid fa-align-right"></i> وصف الحساب</h2>
        <div class="post-detail-desc">${esc(post.desc || "")}</div>
        <button type="button" class="seller-card ${vip ? "vip" : ""}" data-seller-id="${esc(post.sellerId)}">
          <span class="seller-card-head"><b>البائع</b><span class="seller-link">عرض الملف الشخصي <i class="fa-solid fa-chevron-left"></i></span></span>
          <span class="seller-card-body">
            <span class="seller-avatar ${vip ? "vip-frame" : ""}">${avatarHtml(seller, post.sellerName)}</span>
            <span class="seller-info">
              <span class="seller-name">${esc(post.sellerName || "بائع")} ${vip ? VIP_BADGE : ""} ${seller.verified ? `<i class="fa-solid fa-circle-check verified-icon"></i>` : ""}</span>
              <span class="seller-meta">${seller.createdAt ? "عضو منذ " + new Date(seller.createdAt).toLocaleDateString("ar-EG") : ""}</span>
            </span>
            <span class="seller-side">
              ${seller.name ? `<span class="seller-trust-badge"><i class="fa-solid fa-shield-halved"></i> ${trustScore(seller)}% ثقة</span>` : ""}
              <span class="seller-meta">${seller.ratingCount ? "⭐ " + rating : "لا يوجد تقييم"}</span>
            </span>
          </span>
        </button>
        ${isOwner ? `<div class="safety-note" style="background:var(--info-bg);border-color:var(--info-bd);color:var(--info-tx)"><i class="fa-solid fa-circle-info"></i><div>هذا إعلانك. الحالة: ${esc(post.status || "")}</div></div>
        <div class="seller-quick-actions">
          <button type="button" class="btn btn-ghost" data-action="seller-edit-post" data-post-id="${esc(postId)}"><i class="fa-solid fa-pen"></i> تعديل الإعلان</button>
          <button type="button" class="btn btn-danger" data-action="seller-delete-post" data-post-id="${esc(postId)}"><i class="fa-solid fa-trash"></i> حذف الإعلان</button>
        </div>` : `
        <div class="action-bar">
          <button type="button" class="btn btn-ghost" data-action="chat-post" data-post-id="${esc(postId)}"><i class="fa-solid fa-comment"></i> دردشة</button>
          <button type="button" class="btn btn-ghost" data-action="toggle-fav" data-post-id="${esc(postId)}"><i class="fa-${isFav ? "solid" : "regular"} fa-bookmark"></i> ${isFav ? "محفوظ" : "حفظ"}</button>
          <button type="button" class="btn btn-ghost" data-action="report-post" data-post-id="${esc(postId)}"><i class="fa-solid fa-flag"></i> إبلاغ</button>
        </div>
        <div class="safety-note"><i class="fa-solid fa-triangle-exclamation"></i><div>تأكد من الحساب قبل تأكيد الاستلام. لا تدفع ولا تتواصل خارج المنصة أبداً.</div></div>`}
      </div>
      ${!isOwner && post.status === "active" ? `<div class="post-detail-spacer"></div>
      <button type="button" class="fixed-buy-btn" data-action="buy-post" data-price="${Number(post.price) || 0}" data-post-id="${esc(postId)}"><i class="fa-solid fa-shield-halved"></i> شراء الآن (${fmtSDG(post.price)})</button>` : ""}`;

    $("preview-all")?.addEventListener("click", () => openLightbox(photos, state.galleryIndex));
    root.querySelector("[data-like]")?.addEventListener("click", () => toggleLike(postId));
    if (state.user && !isOwner && post.status === "active") api("/track-view", { postId }).catch(() => {});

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
      if (photos.length) openLightbox(photos, state.galleryIndex);
    });
    root.querySelector("[data-seller-id]")?.addEventListener("click", () => {
      if (!state.user) return promptSignup();
      navigate("user", post.sellerId);
    });
    root.querySelector('[data-action="go-feed"]')?.addEventListener("click", () => navigate("feed"));
  } catch (e) {
    root.innerHTML = errorStateHtml("تعذر تحميل الإعلان", e);
  }
}

/* ═══ 15) Add Post ═══ */
/* ═══ Guest / verification gates ═══ */
function updateAuthHeader() {
  const guest = !state.user;
  $("btn-signup")?.classList.toggle("hidden", !guest);
  $("btn-notifications")?.classList.toggle("hidden", guest);
  $("btn-support")?.classList.toggle("hidden", guest);
}

function promptSignup() {
  if (!window.Swal) return toast("أنشئ حساباً أولاً", "info");
  Swal.fire({
    title: "أنشئ حساباً أولاً",
    text: "يمكنك تصفح الإعلانات كزائر. للشراء والمراسلة والنشر تحتاج إلى حساب.",
    showCancelButton: true, confirmButtonText: "إنشاء حساب", cancelButtonText: "متابعة التصفح",
    preConfirm: () => { signInWithGoogle(); }
  });
}

/* Returns true only if the account is verified; otherwise draws the notice in place of the form */
async function ensureCanPublish(root) {
  const seq = state.renderSeq;
  const u = (await get(R("users/" + state.user.uid))).val() || {};
  if (seq !== state.renderSeq) return false;
  if (u.verified === true) return true;
  const pending = u.kycStatus === "pending";
  root.innerHTML = `
    <div class="card" style="text-align:center">
      <h2 class="card-title" style="justify-content:center"><i class="fa-solid ${pending ? "fa-clock" : "fa-shield-halved"}"></i> ${pending ? "طلب التوثيق قيد المراجعة" : "وثّق حسابك لنشر إعلان"}</h2>
      <p style="margin:12px 0;line-height:1.8">${pending ? "ستتمكن من نشر الإعلانات بعد قبول طلبك." : "النشر متاح للحسابات الموثقة فقط. الشراء والإيداع والسحب وبقية الخدمات تعمل كالمعتاد."}</p>
      <a class="btn btn-primary btn-block btn-lg" href="kyc.html"><i class="fa-solid fa-circle-check"></i> ${pending ? "متابعة حالة التوثيق" : "توثيق الحساب"}</a>
    </div>`;
  return false;
}

async function renderAddPost(root) {
  setActiveNav("add");
  if (!await ensureCanPublish(root)) return;
  await loadSettings();
  const games = Array.isArray(state.settings.games) && state.settings.games.length ? state.settings.games : ALLOWED_GAMES_FALLBACK;
  const servers = Array.isArray(state.settings.servers) ? state.settings.servers : [];

  root.innerHTML = `
    <div class="card">
      <h2 class="card-title"><i class="fa-solid fa-circle-plus"></i> إضافة إعلان جديد</h2>
      <div class="safety-note">
        <i class="fa-solid fa-lock"></i>
        <div><b>لا تكتب بيانات الدخول هنا أبداً.</b> تُرسل لاحقاً عبر زر «نقل الملكية» المشفّر داخل الدردشة فقط.</div>
      </div>
      <div class="field"><label for="add-game">اللعبة *</label><select id="add-game">${games.map((g) => `<option value="${esc(g)}">${esc(g)}</option>`).join("")}</select></div>
      <div class="field"><label for="add-server">السيرفر</label><input id="add-server" list="servers-list" maxlength="40" placeholder="مثال: الشرق الأوسط"><datalist id="servers-list">${servers.map((s) => `<option value="${esc(s)}"></option>`).join("")}</datalist></div>
      <div class="field"><label for="add-price">السعر (بالجنيه السوداني) *</label><input id="add-price" type="number" inputmode="numeric" min="100" step="1" placeholder="مثال: 15000"></div>
      <div class="field"><label for="add-desc">الوصف *</label><textarea id="add-desc" maxlength="2000" placeholder="اذكر تفاصيل الحساب والمستوى والعناصر المهمة (بدون بيانات دخول)."></textarea></div>
      <div class="field"><label>الصور (حتى 12)</label><div class="up-list" id="add-images"></div><input type="file" id="add-file" accept="image/jpeg,image/png,image/webp" multiple class="hidden"><button type="button" class="up-zone" id="add-pick-btn"><i class="fa-solid fa-cloud-arrow-up"></i> اختر الصور أو اسحبها إلى هنا</button></div>
      <button type="button" class="btn btn-primary btn-block btn-lg" id="add-submit"><i class="fa-solid fa-paper-plane"></i> نشر الإعلان (قيد المراجعة)</button>
    </div>`;

  const draftKey = "daman_draft_" + state.user.uid;
  const fields = ["add-game", "add-server", "add-price", "add-desc"];
  let draft = {};
  try { draft = JSON.parse(localStorage.getItem(draftKey)) || {}; } catch {}
  fields.forEach((id) => { if (draft[id]) $(id).value = draft[id]; });
  if (!$("add-game").value) $("add-game").selectedIndex = 0;
  state.addImages = Array.isArray(draft.images) ? draft.images.filter((u) => safeImg(u)).slice(0, 12) : [];

  let draftTimer = null;
  const saveDraft = () => {
    try {
      const data = { images: state.addImages };
      fields.forEach((id) => { data[id] = $(id)?.value || ""; });
      localStorage.setItem(draftKey, JSON.stringify(data));
    } catch {}
  };
  const queueDraft = () => { clearTimeout(draftTimer); if ($("add-desc")) draftTimer = setTimeout(() => $("add-desc") && saveDraft(), 400); };
  const card = root.querySelector(".card");
  card.addEventListener("input", queueDraft);
  card.addEventListener("change", queueDraft);
  card.addEventListener("click", queueDraft);

  const uploader = createUploader(() => { if ($("add-desc")) saveDraft(); });

  $("add-submit")?.addEventListener("click", async () => {
    if (!state.user) return;
    const game = $("add-game").value.trim();
    const server = $("add-server").value.trim();
    const price = parseInt($("add-price").value, 10);
    const desc = $("add-desc").value.trim();
    if (!game) return fieldError("add-game", "اختر اللعبة");
    if (!Number.isInteger(price) || price < 100) return fieldError("add-price", "أدخل سعراً صحيحاً (100 فأكثر)");
    if (desc.length < 10) return fieldError("add-desc", "الوصف قصير جداً");
    if (desc.length > 2000) return fieldError("add-desc", "الوصف طويل جداً");

    if (uploader.unfinished()) return toast("انتظر اكتمال الصور، أو احذف الفاشلة", "warning");
    if (!await ensureCanPublish(root)) return;

    const btn = $("add-submit");
    btn.disabled = true;
    btn.innerHTML = `<i class="fa-solid fa-paper-plane"></i> جارٍ النشر...`;
    try {
      const postRef = push(R("posts"));
      const now = Date.now();
      const photosObj = {};
      state.addImages.forEach((url, i) => { photosObj["p" + i] = url; });
      await withRing("نشر الإعلان", () => update(ref(db), { [`cooldowns/${state.user.uid}/post`]: { at: serverTimestamp(), id: postRef.key }, [`posts/${postRef.key}`]: {
        game: game.slice(0, 40),
        server: server.slice(0, 40),
        price,
        desc: desc.slice(0, 2000),
        sellerId: state.user.uid,
        sellerName: (state.profile?.name || "بائع").slice(0, 60),
        sellerIsPro: !!(state.profile?.proUntil && state.profile.proUntil > now),
        createdAt: serverTimestamp(),
        status: "pending",
        photos: photosObj
      } }));
      clearTimeout(draftTimer);
      try { localStorage.removeItem(draftKey); } catch {}
      toast("تم إرسال الإعلان للمراجعة");
      state.addImages = [];
      navigate("me");
    } catch (e) {
      alertErr(e);
      btn.disabled = false;
      btn.innerHTML = `<i class="fa-solid fa-paper-plane"></i> نشر الإعلان (قيد المراجعة)`;
    }
  });
}

function createUploader(onChange) {
  state.uploadCleanup?.();
  const list = $("add-images"), input = $("add-file"), zone = $("add-pick-btn");
  const LABEL = { wait: "في الانتظار", compress: "جاري الضغط", upload: "جاري الرفع", done: "✓ تم الرفع", fail: "فشل الرفع" };
  const WIDTH = { wait: 0, compress: 20, upload: 91, done: 100, fail: 100 };
  const MAX = 12;
  const items = [];
  let running = false, dead = false, avg = 0, target = null;

  const head = document.createElement("div");
  head.className = "up-head";
  head.innerHTML = `<b></b><button type="button" class="btn btn-ghost btn-sm up-all" hidden>إعادة رفع الفاشلة</button>`;
  list.before(head);
  const one = document.createElement("input");
  one.type = "file"; one.accept = input.accept; one.hidden = true;
  head.appendChild(one);

  const summary = () => {
    const done = items.filter((x) => x.status === "done").length;
    head.querySelector("b").textContent = items.length ? `اكتمل ${done} من ${items.length} (الحد ${MAX})` : "";
    head.querySelector(".up-all").hidden = !items.some((x) => x.status === "fail");
  };
  const sync = () => { state.addImages = items.filter((x) => x.url).map((x) => x.url); summary(); onChange(); };
  const release = (it) => { it.ctl?.abort(); if (it.preview) URL.revokeObjectURL(it.preview); it.preview = ""; };
  const q = (it, sel) => it.el.querySelector(sel);

  function setStatus(it, status, note = "") {
    it.status = status;
    it.el.dataset.status = status;
    q(it, ".up-status").textContent = LABEL[status];
    q(it, ".up-note").textContent = note;
    const bar = q(it, ".up-bar i");
    bar.style.transitionDuration = "";
    bar.style.width = WIDTH[status] + "%";
    q(it, ".up-retry").hidden = status !== "fail";
    summary();
  }

  function setFile(it, file) {
    release(it);
    Object.assign(it, { file, url: "", uploadId: null, preview: URL.createObjectURL(file) });
    fill(it);
    setStatus(it, "wait");
  }

  function fill(it) {
    const f = it.file;
    q(it, "img").src = it.preview || it.url;
    q(it, ".up-name").textContent = f?.name || "صورة محفوظة";
    q(it, ".up-type").textContent = f ? f.type.replace("image/", "").replace("jpeg", "jpg").toUpperCase() : "JPG";
    q(it, ".up-size").textContent = f ? `${(f.size / 1048576).toFixed(2)} MB` : "محفوظة";
  }

  function add(file, url = "") {
    const it = { file: null, url, preview: "" };
    it.el = document.createElement("div");
    it.el.className = "up-card";
    it.el.innerHTML = `
      <div class="up-pic">
        <button type="button" class="up-thumb" aria-label="استبدال الصورة"><img alt=""></button>
        <span class="up-dim" dir="ltr"></span><em>الغلاف</em>
        <button type="button" class="up-ico" data-do="cover" aria-label="اجعلها الغلاف"><i class="fa-solid fa-star"></i></button>
        <button type="button" class="up-ico" data-do="zoom" aria-label="تكبير"><i class="fa-solid fa-expand"></i></button>
      </div>
      <div class="up-side">
        <b class="up-name" dir="auto"></b>
        <div class="up-chips" dir="ltr"><span class="up-type"></span><span class="up-size"></span></div>
        <b class="up-status" aria-live="polite"></b>
        <span class="up-bar"><i></i></span>
        <small class="up-note"></small>
      </div>
      <div class="up-actions">
        <button type="button" class="up-retry"><i class="fa-solid fa-rotate-right"></i> إعادة المحاولة</button>
        <button type="button" class="up-swap"><i class="fa-solid fa-arrows-rotate"></i> استبدال</button>
        <button type="button" data-do="remove"><i class="fa-regular fa-trash-can"></i> حذف</button>
      </div>`;
    const img = it.el.querySelector("img");
    img.addEventListener("load", () => { q(it, ".up-dim").textContent = `${img.naturalWidth} × ${img.naturalHeight}`; });
    it.el.addEventListener("click", (e) => {
      if (e.target.closest(".up-thumb, .up-swap")) { target = it; one.click(); return; }
      if (e.target.closest(".up-retry")) { setStatus(it, "wait"); pump(); return; }
      const act = e.target.closest("[data-do]")?.dataset.do;
      if (act === "zoom") openLightbox([it.preview || it.url]);
      if (act === "cover") { items.splice(items.indexOf(it), 1); items.unshift(it); list.prepend(it.el); sync(); }
      if (act === "remove") { release(it); items.splice(items.indexOf(it), 1); it.el.remove(); sync(); }
    });
    items.push(it);
    list.appendChild(it.el);
    if (file) setFile(it, file); else { fill(it); setStatus(it, "done"); }
  }

  async function pump() {
    if (running) return;
    running = true;
    let it;
    while (!dead && (it = items.find((x) => x.status === "wait"))) {
      const cur = it, ctl = (cur.ctl = new AbortController());
      const start = Date.now();
      let fraction = 0;
      const clock = setInterval(() => {
        const spent = (Date.now() - start) / 1000;
        const left = fraction ? spent * (1 - fraction) / fraction : avg - spent;
        q(cur, ".up-note").textContent = left > 1 ? `متبقٍ تقريباً ${Math.ceil(left)} ث` : avg || fraction ? "أوشك على الانتهاء" : "يُحسب الوقت…";
      }, 500);
      try {
        setStatus(cur, "compress");
        const url = await compressAndUpload(cur.file, 1280, 0.82, {}, {
          signal: ctl.signal,
          onStage: (st) => setStatus(cur, st),
          uploadId: cur.uploadId ||= crypto.randomUUID(),
          onProgress: (f) => {
            fraction = f;
            const bar = q(cur, ".up-bar i");
            bar.style.transitionDuration = ".4s";
            bar.style.width = 20 + f * 71 + "%";
          }
        });
        if (ctl.signal.aborted) continue;
        cur.url = url;
        const took = (Date.now() - start) / 1000;
        avg = avg ? (avg + took) / 2 : took;
        setStatus(cur, "done");
        sync();
      } catch (e) {
        if (ctl.signal.aborted) continue;
        setStatus(cur, "fail", e.message);
        /* انقطاع الاتصال: نوقف بقية الطابور بدل تكرار الفشل */
        if (e.code === "network_error" || e.code === "request_timeout") {
          items.filter((x) => x.status === "wait").forEach((x) => setStatus(x, "fail", "توقف بسبب الاتصال"));
        }
      } finally {
        clearInterval(clock);
      }
    }
    running = false;
  }

  async function addFiles(files) {
    let picked = Array.from(files || []);
    if (!picked.length) return;
    const room = MAX - items.length;
    if (room <= 0) return toast("وصلت إلى 12 صورة. اضغط على صورة لتغييرها", "info");
    if (picked.length > room) {
      if (!await confirmBox(`سيتم تحديد ${room} صورة فقط`, `اخترت ${picked.length} صورة. سنرفع أول ${room} بعد تأكيدك.`)) return;
      if (dead) return;
      picked = picked.slice(0, MAX - items.length);
    }
    picked.forEach((f) => add(f));
    pump();
  }

  state.addImages.forEach((url) => add(null, url));
  one.addEventListener("change", () => {
    const f = one.files[0];
    one.value = "";
    if (!f || !items.includes(target)) return;
    setFile(target, f); sync(); pump();
  });
  head.querySelector(".up-all").addEventListener("click", () => {
    items.filter((x) => x.status === "fail").forEach((x) => setStatus(x, "wait"));
    pump();
  });
  zone.addEventListener("click", () => input.click());
  input.addEventListener("change", () => { const f = Array.from(input.files); input.value = ""; addFiles(f); });
  ["dragenter", "dragover"].forEach((n) => zone.addEventListener(n, (e) => { e.preventDefault(); zone.classList.add("drag"); }));
  ["dragleave", "drop"].forEach((n) => zone.addEventListener(n, (e) => { e.preventDefault(); zone.classList.remove("drag"); }));
  zone.addEventListener("drop", (e) => addFiles(e.dataTransfer?.files));

  state.uploadCleanup = () => { dead = true; items.forEach(release); state.uploadCleanup = null; };
  return { unfinished: () => items.some((x) => x.status !== "done") };
}

/* ═══ 16) Chats List (Pin + Delete) ═══ */
function getPinnedChats(uid) {
  try { return new Set(JSON.parse(localStorage.getItem("daman-pinned-" + uid) || "[]")); }
  catch { return new Set(); }
}
function setPinnedChats(uid, setObj) {
  try { localStorage.setItem("daman-pinned-" + uid, JSON.stringify([...setObj])); }
  catch {}
}

function renderChatsList(root) {
  setActiveNav("chats");
  if (!state.user) return navigate("feed");
  root.innerHTML = skeleton("chats");
  const uid = state.user.uid;

  const unsub = onValue(R("user_chats/" + uid), (snap) => {
    const map = snap.val() || {};
    const pinned = getPinnedChats(uid);
    const list = Object.entries(map)
      .map(([chatId, c]) => ({ chatId, ...c, isPinned: pinned.has(chatId) || !!c.pinned }))
      .sort((a, b) => (b.isPinned - a.isPinned) || ((b.lastAt || 0) - (a.lastAt || 0)));

    if (!list.length) {
      root.innerHTML = `<div class="empty-state"><i class="fa-regular fa-comments"></i><h3>لا توجد محادثات</h3><p>ابدأ بشراء إعلان أو مراسلة بائع من صفحة الإعلان.</p></div>`;
      return;
    }

    root.innerHTML = `<div class="chats-list">${list.map((c) => `
      <div class="chat-row-wrap">
        <button type="button" class="chat-row ${c.isPinned ? "pinned" : ""}" data-chat-id="${esc(c.chatId)}">
          <div class="chat-row-avatar">${esc((c.otherName || "؟").charAt(0))}</div>
          <div class="chat-row-info">
            <div class="chat-row-name">${c.isPinned ? `<i class="fa-solid fa-thumbtack" style="color:var(--brand-bright);margin-left:4px;font-size:11px"></i>` : ""}${esc(c.otherName || "مستخدم")}</div>
            <div class="chat-row-preview">${esc(c.lastMessage || "—")}</div>
          </div>
          <div class="chat-row-meta">
            <span class="chat-row-time">${c.lastAt ? timeAgo(c.lastAt) : ""}</span>
            ${Number(c.unread || 0) > 0 ? `<span class="unread-badge">${Number(c.unread)}</span>` : ""}
          </div>
        </button>
        <div class="chat-row-tools">
          <button type="button" class="chat-tool-btn ${c.isPinned ? "active" : ""}" data-pin-chat="${esc(c.chatId)}" title="تثبيت" aria-label="تثبيت المحادثة"><i class="fa-solid fa-thumbtack"></i></button>
          <button type="button" class="chat-tool-btn del" data-del-chat="${esc(c.chatId)}" title="حذف" aria-label="حذف المحادثة"><i class="fa-solid fa-trash"></i></button>
        </div>
      </div>`).join("")}</div>`;

    root.querySelectorAll("[data-chat-id].chat-row").forEach((el) => {
      el.addEventListener("click", () => navigate("chat", el.dataset.chatId));
    });

    root.querySelectorAll("[data-pin-chat]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const id = btn.dataset.pinChat;
        const cur = getPinnedChats(uid);
        if (cur.has(id)) cur.delete(id); else cur.add(id);
        setPinnedChats(uid, cur);
        renderChatsList(root);
      });
    });

    root.querySelectorAll("[data-del-chat]").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const id = btn.dataset.delChat;
        if (!await confirmBox("حذف المحادثة من قائمتك؟", "لن يتم حذف سجل النزاعات الرسمي.")) return;
        try {
          await remove(R(`user_chats/${uid}/${id}`));
          const cur = getPinnedChats(uid);
          cur.delete(id);
          setPinnedChats(uid, cur);
          toast("تم حذف المحادثة");
        } catch (err) { alertErr(err); }
      });
    });

    const rows = [...root.querySelectorAll(".chat-row-wrap")];
    rows.forEach((wrap, i) => getSeller(list[i].otherId).then((u) => {
      if (!isProUser(u) || !wrap.isConnected) return;
      const row = wrap.querySelector(".chat-row");
      row?.classList.add("vip");
      row?.querySelector(".chat-row-avatar")?.classList.add("vip-frame");
      row?.querySelector(".chat-row-name")?.insertAdjacentHTML("beforeend", " " + VIP_BADGE);
    }));
  });
  state.unsubs.push(unsub);
}

/* ═══ 16a) لوحة المستخدم ═══ */
const SALE_TYPES = ["deal_completed", "deal_auto_complete", "dispute_settle_seller", "dispute_split_seller"];
const DEAL_STATUS = { held: "محجوزة", delivered: "تم التسليم", completed: "مكتملة", cancelled: "ملغاة", refunded: "مستردة", disputed: "نزاع" };
const POST_STATUS = { pending: "قيد المراجعة", active: "نشط", sold: "مباع", deleted: "مرفوض" };
const REQ_STATUS = { pending: "قيد المراجعة", approved: "مقبول", rejected: "مرفوض" };
const DASH_TABS = [["overview", "نظرة عامة"], ["ads", "إعلاناتي"], ["deals", "الصفقات"], ["refs", "الإحالات"], ["log", "السجل"]];
const dashView = { tab: "overview", days: 0 };

async function renderDashboard(root) {
  const uid = state.user.uid, seq = state.renderSeq;
  root.innerHTML = skeleton("wallet");
  let d;
  try { d = await api("/my-dashboard", {}); }
  catch (e) {
    if (seq !== state.renderSeq) return;
    root.innerHTML = errorStateHtml("تعذر تحميل لوحتك", e);
    return;
  }
  if (seq !== state.renderSeq || state.user?.uid !== uid) return;

  const link = `${location.origin}/?ref=${d.refCode}`;
  const stat = (icon, label, value) => `<div class="dash-stat"><i class="fa-solid ${icon}"></i><b>${value}</b><span>${label}</span></div>`;
  const row = (title, sub, end, tag = "div", attrs = "") => `<${tag} class="dash-row" ${attrs}><div><b>${title}</b><span>${sub}</span></div><div class="dash-end">${end}</div></${tag}>`;
  const none = (text) => `<p class="dash-none">${text}</p>`;
  const card = (title, body) => `<div class="card"><h3 class="card-title">${title}</h3>${body}</div>`;
  const sum = (list) => list.reduce((n, x) => n + x.amount, 0);
  const inPeriod = (x) => !dashView.days || x.at >= Date.now() - dashView.days * 86400000;

  function body() {
    const ledger = d.ledger.filter(inPeriod), deals = d.deals.filter(inPeriod), refs = d.referrals.filter(inPeriod);
    if (dashView.tab === "ads") {
      return card("إعلاناتي", d.posts.filter(inPeriod).map((p) => row(esc(p.game), `${POST_STATUS[p.status] || esc(p.status)} • ${fmtSDG(p.price)}`,
        `<i class="fa-solid fa-eye"></i> ${p.views} &nbsp; <i class="fa-solid fa-heart"></i> ${p.likes}`, "button", `type="button" data-post="${esc(p.id)}"`)).join("") || none("لا توجد إعلانات"));
    }
    if (dashView.tab === "deals") {
      return card("صفقاتي", deals.map((x) => row(`${x.role === "seller" ? "بيع" : "شراء"} ${esc(x.game)}`, `${DEAL_STATUS[x.status] || esc(x.status)} • ${fmtDate(x.at)}`,
        fmtSDG(x.amount), x.chatId ? "button" : "div", x.chatId ? `type="button" data-chat="${esc(x.chatId)}"` : "")).join("") || none("لا توجد صفقات"));
    }
    if (dashView.tab === "refs") {
      const r = d.referral;
      const rule = !r.enabled || !r.reward ? "مكافآت الإحالة متوقفة حالياً."
        : `تحصل على ${fmtSDG(r.reward)} ${r.trigger === "kyc" ? "عندما يوثّق من دعوته حسابه" : `عند أول صفقة مكتملة لمن دعوته${r.minDeal ? ` بمبلغ ${fmtSDG(r.minDeal)} أو أكثر` : ""} (مع طرف غيرك)`}.`;
      return card("رابط الإحالة", `<p class="dash-none">${rule}</p>
          <input class="dash-link" id="dash-link" dir="ltr" readonly value="${esc(link)}">
          <div class="dash-actions"><button type="button" class="btn btn-primary" id="dash-copy"><i class="fa-solid fa-copy"></i> نسخ</button><button type="button" class="btn btn-ghost" id="dash-share"><i class="fa-solid fa-share-nodes"></i> مشاركة</button></div>`)
        + card("من دعوتهم", refs.map((x) => row(esc(x.name), fmtDate(x.at), x.status === "paid" ? `+${fmtSDG(x.reward)}` : "بانتظار الشرط")).join("") || none("لم ينضم أحد برابطك بعد"));
    }
    if (dashView.tab === "log") {
      return card("العمليات المالية", ledger.map((t) => row(TX_LABELS[t.type] || "معاملة أخرى", fmtDate(t.at), `${t.amount >= 0 ? "+" : ""}${fmtSDG(t.amount)}`)).join("") || none("لا توجد عمليات"))
        + card("طلبات الإيداع والسحب", d.requests.filter(inPeriod).map((x) => row(x.kind === "deposit" ? "إيداع" : "سحب", `${REQ_STATUS[x.status] || esc(x.status)} • ${fmtDate(x.at)}`, fmtSDG(x.amount))).join("") || none("لا توجد طلبات"))
        + `<button type="button" class="btn btn-ghost btn-block" id="dash-csv"><i class="fa-solid fa-file-csv"></i> تنزيل السجل (CSV)</button>`;
    }
    const done = deals.filter((x) => x.status === "completed");
    const sales = sum(ledger.filter((t) => SALE_TYPES.includes(t.type)));
    const bonus = sum(ledger.filter((t) => t.type === "referral_bonus"));
    const views = d.posts.reduce((n, p) => n + p.views, 0), likes = d.posts.reduce((n, p) => n + p.likes, 0);
    const best = d.posts.slice().sort((a, b) => b.views - a.views)[0];
    const months = Array.from({ length: 6 }, (_, i) => {
      const from = new Date(); from.setDate(1); from.setHours(0, 0, 0, 0); from.setMonth(from.getMonth() - (5 - i));
      const to = new Date(from); to.setMonth(to.getMonth() + 1);
      const value = sum(d.ledger.filter((t) => (SALE_TYPES.includes(t.type) || t.type === "referral_bonus") && t.at >= from && t.at < to));
      return { label: from.toLocaleDateString("ar-EG", { month: "short" }), value };
    });
    const top = Math.max(1, ...months.map((m) => m.value));
    return `<div class="dash-grid">
        ${stat("fa-wallet", "الرصيد الحالي", fmtSDG(d.balance))}
        ${stat("fa-sack-dollar", "إيرادات المبيعات", fmtSDG(sales))}
        ${stat("fa-gift", "أرباح الإحالة", fmtSDG(bonus))}
        ${stat("fa-cart-shopping", "المشتريات", fmtSDG(sum(done.filter((x) => x.role === "buyer"))))}
        ${stat("fa-handshake", "مبيعات مكتملة", done.filter((x) => x.role === "seller").length)}
        ${stat("fa-hourglass-half", "صفقات جارية", deals.filter((x) => ["held", "delivered", "disputed"].includes(x.status)).length)}
        ${stat("fa-user-plus", "الإحالات", refs.length)}
        ${stat("fa-rectangle-list", "إعلانات نشطة", d.posts.filter((p) => p.status === "active").length)}
      </div>
      ${card("الزوار والتفاعلات (منذ البداية)", `<div class="dash-grid">
        ${stat("fa-eye", "مشاهدات الإعلانات", views)}
        ${stat("fa-street-view", "زيارات ملفك", d.profileViews)}
        ${stat("fa-heart", "الإعجابات", likes)}
        ${stat("fa-users", "المتابعون", d.followers)}
        ${stat("fa-comments", "المحادثات", d.chats)}
        ${stat("fa-star", `التقييم (${d.ratingCount})`, d.ratingAvg.toFixed(1))}
      </div>${best?.views ? `<p class="dash-none">الأكثر مشاهدة: <b>${esc(best.game)}</b> • ${fmtSDG(best.price)} • ${best.views} مشاهدة</p>` : ""}`)}
      ${card("دخلك آخر 6 أشهر", `<div class="dash-chart">${months.map((m) => `<div><small>${m.value || ""}</small><i style="height:${Math.round(m.value / top * 90)}px"></i><span>${m.label}</span></div>`).join("")}</div>`)}
      ${d.ratings.length ? card("آخر التقييمات", d.ratings.slice(0, 5).map((x) => row("★".repeat(x.rating), esc(x.comment || "بدون تعليق"), timeAgo(x.at))).join("")) : ""}`;
  }

  function downloadCsv() {
    const rows = [["التاريخ", "النوع", "المبلغ", "الرصيد بعدها"], ...d.ledger.filter(inPeriod).map((t) => [new Date(t.at).toISOString(), TX_LABELS[t.type] || t.type, t.amount, t.balanceAfter])];
    const url = URL.createObjectURL(new Blob(["\ufeff" + rows.map((r) => r.join(",")).join("\n")], { type: "text/csv;charset=utf-8" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: "daman-records.csv" });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function paint() {
    const chip = (on, attr, label) => `<button type="button" class="filter-chip ${on ? "active" : ""}" ${attr}>${label}</button>`;
    root.innerHTML = `
      <h2 class="card-title"><i class="fa-solid fa-chart-pie"></i> لوحتي</h2>
      <div class="filters">${DASH_TABS.map(([k, l]) => chip(dashView.tab === k, `data-tab-key="${k}"`, l)).join("")}</div>
      <div class="sort-row">${[[7, "7 أيام"], [30, "30 يوم"], [0, "كل الفترة"]].map(([n, l]) => `<button type="button" class="sort-chip ${dashView.days === n ? "active" : ""}" data-days="${n}">${l}</button>`).join("")}</div>
      ${body()}`;
    root.querySelectorAll("[data-tab-key]").forEach((b) => b.addEventListener("click", () => { dashView.tab = b.dataset.tabKey; paint(); }));
    root.querySelectorAll("[data-days]").forEach((b) => b.addEventListener("click", () => { dashView.days = Number(b.dataset.days); paint(); }));
    root.querySelectorAll("[data-post]").forEach((b) => b.addEventListener("click", () => navigate("post", b.dataset.post)));
    root.querySelectorAll("[data-chat]").forEach((b) => b.addEventListener("click", () => navigate("chat", b.dataset.chat)));
    $("dash-csv")?.addEventListener("click", downloadCsv);
    const copy = () => navigator.clipboard.writeText(link).then(() => toast("تم نسخ الرابط"), () => { $("dash-link").select(); toast("انسخ الرابط يدوياً", "info"); });
    $("dash-copy")?.addEventListener("click", copy);
    $("dash-share")?.addEventListener("click", () => navigator.share ? navigator.share({ title: "ضمان DAMAN P2P", url: link }).catch(() => {}) : copy());
  }
  paint();
}

/* ═══ 16b) دردشة الدعم المباشرة ═══ */
const supportDraft = new Map(); // uid → نص لم يُرسل بعد
function renderSupport(root) {
  const uid = state.user.uid;
  $("support-badge")?.classList.add("hidden");
  root.innerHTML = `
    <div class="chat-shell">
      <div class="chat-header">
        <button type="button" class="chat-back" id="sup-back" aria-label="رجوع"><i class="fa-solid fa-arrow-right"></i></button>
        <div class="chat-info">
          <div class="chat-name"><i class="fa-solid fa-headset"></i> الدعم الفني</div>
          <div class="chat-sub" id="sup-status">محادثة مباشرة مع فريق الدعم</div>
        </div>
      </div>
      <div class="chat-messages" id="sup-messages"></div>
      <div class="msg-system" id="sup-state"></div>
      <div class="chat-input-bar">
        <input type="text" id="sup-input" maxlength="1000" placeholder="اكتب مشكلتك..." aria-label="رسالة للدعم">
        <button type="button" class="icon-btn send-btn" id="sup-send" aria-label="إرسال"><i class="fa-solid fa-paper-plane"></i></button>
      </div>
    </div>`;
  const input = $("sup-input"), btn = $("sup-send");
  input.value = supportDraft.get(uid) || "";
  input.addEventListener("input", () => supportDraft.set(uid, input.value));
  $("sup-back").addEventListener("click", () => navigate("me"));

  const failed = (e) => {
    console.warn("[DAMAN] support chat:", e.message);
    const box = $("sup-messages");
    if (box) box.innerHTML = `<div class="msg-system"><div class="msg-system-bubble">تعذر تحميل المحادثة. تحقق من الاتصال وحاول مجدداً.</div></div>`;
  };
  let t = null, msgs = [], offset = 0, view = "";
  const note = $("sup-state"), bar = input.parentElement;
  const startRequest = () => api("/support-state", { action: "request" })
    .then(() => api("/push-message", { supportUid: uid }).catch(() => {})).catch(failed);
  const draw = () => {
    const box = $("sup-messages");
    if (!box) return;
    box.innerHTML = msgs.filter((m) => m.at >= (t?.startedAt || 0)).map((m) => {
      const mine = m.from === "user";
      return `<div class="msg-row ${mine ? "me" : "other"}"><div class="msg-bubble ${mine ? "me" : "other"}">${mine ? "" : "<b>الدعم</b>\n"}${esc(m.text)}<span class="msg-time">${timeAgo(m.at)}</span></div></div>`;
    }).join("");
    box.scrollTop = box.scrollHeight;
  };
  const paint = () => {
    const left = t?.status === "waiting" ? 300000 - (Date.now() + offset - t.startedAt) : 0;
    const expired = t?.status === "waiting" && left <= 0;
    const ended = expired || t?.status === "closed";
    bar.style.display = !t || ended || t.status === "frozen" ? "none" : "";
    const clock = `${Math.floor(left / 60000)}:${String(Math.floor(left / 1000) % 60).padStart(2, "0")}`;
    const html = !t ? "" : ended ? `<div class="msg-system-bubble">انتهت المحادثة.</div><button type="button" class="btn btn-primary">طلب دعم جديد</button>`
      : t.status === "frozen" ? `<div class="msg-system-bubble">المحادثة مجمّدة مؤقتاً من الدعم.</div>`
      : t.status === "waiting" ? `<div class="msg-system-bubble">انتظر رد أحد المشرفين أو الدعم • ${clock}<br>اكتب مشكلتك الآن. لا ترسل كلمات المرور.</div>` : "";
    if (html !== view) note.innerHTML = view = html;
    if (expired && !t.expireSent && (t.expireSent = true)) api("/support-state", { action: "expire" }).catch(() => {});
  };
  note.onclick = (e) => { if (e.target.closest("button")) startRequest(); };
  const timer = setInterval(() => { if (t?.status === "waiting") paint(); }, 1000);
  state.unsubs.push(() => clearInterval(timer));
  state.unsubs.push(onValue(R(".info/serverTimeOffset"), (s) => { offset = s.val() || 0; }));
  state.unsubs.push(onValue(query(R(`support_messages/${uid}`), limitToLast(200)), (snap) => {
    msgs = Object.values(snap.val() || {}).sort((a, b) => (a.at || 0) - (b.at || 0)); draw();
  }, failed));
  state.unsubs.push(onValue(R(`support_tickets/${uid}`), (snap) => {
    t = snap.val(); draw(); paint();
    if (!t) startRequest();
    if (t?.unreadUser > 0 && document.visibilityState === "visible") update(R(`support_tickets/${uid}`), { unreadUser: 0 }).catch(() => {});
  }, failed));

  let busy = false;
  const send = async () => {
    const text = input.value.trim().slice(0, 1000);
    if (!text || busy) return;
    busy = true; btn.disabled = true;
    input.value = ""; supportDraft.delete(uid);
    const key = push(R(`support_messages/${uid}`)).key;
    try {
      await update(ref(db), {
        [`support_messages/${uid}/${key}`]: { text, senderId: uid, from: "user", at: serverTimestamp(), ...(t?.cid && { cid: t.cid }) },
        [`support_tickets/${uid}/name`]: String(state.profile?.name || "مستخدم").slice(0, 60),
        [`support_tickets/${uid}/lastMessage`]: text.slice(0, 80),
        [`support_tickets/${uid}/lastAt`]: serverTimestamp(),
        [`support_tickets/${uid}/unreadAdmin`]: increment(1),
        [`cooldowns/${uid}/smsg`]: { at: serverTimestamp(), id: key }
      });
      api("/push-message", { supportUid: uid }).catch(() => {});
    } catch (e) {
      supportDraft.set(uid, text);
      if (input.isConnected && !input.value) input.value = text;
      toast("تعذر الإرسال، حاول مرة أخرى", "error");
    }
    /* الخادم يقبل رسالة واحدة كل ثانية */
    setTimeout(() => { busy = false; btn.disabled = false; }, 1100);
  };
  btn.addEventListener("click", send);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") send(); });
}

/* ═══ 17) Chat + Deal + E2EE ═══ */
const sendingMsgs = new Set();
const failedMsgs = new Map(); // chatId → [{ key, text, type, at }]
async function renderChat(root, chatId) {
  if (!isId(chatId)) return navigate("chats");
  if (!state.user) return navigate("feed");
  root.innerHTML = skeleton("chats");

  try {
    const chat = (await get(R("chats/" + chatId))).val();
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
    const otherUser = await getSeller(otherId);
    const otherName = otherUser.name || (isBuyer ? "البائع" : "المشتري");

    /* سجل المحادثة لا يحمل السعر: نقرأه من الإعلان نفسه */
    let dealPrice = 0;
    if (chat.postId && isBuyer && !chat.dealId) {
      try {
        const linked = (await get(R("posts/" + chat.postId))).val();
        if (linked?.status === "active") dealPrice = Number(linked.price) || 0;
      } catch (e) { console.warn("[DAMAN] post price read failed:", e.message); }
    }

    root.innerHTML = `
      <div class="chat-shell">
        <div class="chat-header ${isProUser(otherUser) ? "vip" : ""}">
          <button type="button" class="chat-back" data-action="back-chats" aria-label="رجوع"><i class="fa-solid fa-arrow-right"></i></button>
          <div class="chat-info">
            <div class="chat-name">${esc(otherName)} ${isProUser(otherUser) ? VIP_BADGE : ""}</div>
            <div class="chat-sub" id="chat-deal-sub">محادثة</div>
          </div>
          ${dealPrice > 0 ? `<button type="button" class="chat-deal-cta" data-action="buy-post" data-price="${dealPrice}" data-post-id="${esc(chat.postId)}"><i class="fa-solid fa-shield-halved"></i> فتح الصفقة</button>` : ""}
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
    api("/mark-read", { chatId }).catch(() => {});

    let currentMessages = [];
    let currentDeal = null;
    let buyerKeyRecord = null;

    async function ensureBuyerPublishedKeyIfNeeded() {
      if (!isBuyer) return;
      if (buyerKeyRecord) return;
      buyerKeyRecord = await ensureBuyerKey(chatId, uid);
      const hasKeyMsg = currentMessages.some(
        (m) => m.senderId === uid && typeof m.text === "string" && m.text.startsWith("DMNKEY1:")
      );
      if (!hasKeyMsg) {
        const dealStatus = currentDeal?.status || "pre";
        if (["held", "delivered", "pre"].includes(dealStatus)) {
          try { await sendChatMessage("DMNKEY1:" + buyerKeyRecord.pubB64, "text"); }
          catch {}
        }
      }
    }

    const msgUnsub = onValue(query(R(`chats/${chatId}/messages`), limitToLast(200)), async (snap) => {
      const map = snap.val() || {};
      currentMessages = Object.entries(map).map(([id, m]) => ({ id, ...m })).sort((a, b) => (a.at || 0) - (b.at || 0));
      drawMessages();
      await ensureBuyerPublishedKeyIfNeeded();
    });
    state.currentChatUnsubs.push(msgUnsub);

    if (chat.dealId) {
      const dealUnsub = onValue(R("deals/" + chat.dealId), (snap) => {
        currentDeal = snap.val();
        if (!currentDeal) return;
        currentDeal.id = chat.dealId;
        drawDealBar();
        drawMessages();
      }, (err) => {
        console.warn("[DAMAN] deal read failed:", err.message);
      });
      state.currentChatUnsubs.push(dealUnsub);
    } else {
      const sub = $("chat-deal-sub");
      if (sub) sub.textContent = "محادثة قبل الشراء";
    }

    function sendChatMessage(text, type = "text") {
      if (!state.user) return Promise.reject(new Error("غير مسجل"));
      if (type === "text" && !/^(DMNKEY1:|DMNENC1:|DMNOFFER1:)/.test(String(text))) {
        const plain = String(text);
        const blocked = /(?:https?:\/\/|ftp:\/\/|www\.|mailto:|javascript\s*:|data\s*:|<\s*\/?\s*(?:script|iframe|object|embed|svg|img)\b|(?:damanp2p-art\.github\.io|[a-z0-9-]+\.netlify\.app|[a-z0-9-]+\.pages\.dev|(?:[a-z0-9-]+\.)+workers\.dev|daman-api\.damanp2p\.workers\.dev)\/)/i;
        if (blocked.test(plain)) return Promise.reject(new Error("إرسال الروابط الخارجية أو أكواد HTML/JavaScript غير مسموح. استخدم بطاقة المعاينة داخل المنصة عند توفرها."));
      }
      const mref = push(R(`chats/${chatId}/messages`));
      const now = Date.now();
      const other = isBuyer ? chat.sellerId : chat.buyerId;
      const preview = type === "image" ? "📷 صورة" : String(text).startsWith("DMNOFFER1:") ? "🏷️ عرض تعديل مبلغ" : String(text).slice(0, 80);
      const updates = {
        [`chats/${chatId}/messages/${mref.key}`]: { text: String(text).slice(0, 4000), senderId: uid, at: serverTimestamp(), type },
        [`chats/${chatId}/adminRead`]: false,
        [`user_chats/${chat.buyerId}/${chatId}/lastAt`]: now,
        [`user_chats/${chat.buyerId}/${chatId}/lastMessage`]: preview,
        [`user_chats/${chat.sellerId}/${chatId}/lastAt`]: now,
        [`user_chats/${chat.sellerId}/${chatId}/lastMessage`]: preview
      };
      updates[`user_chats/${other}/${chatId}/unread`] = increment(1);
      updates[`cooldowns/${uid}/msg`] = { at: serverTimestamp(), id: mref.key };
      /* Firebase يعرض الرسالة محلياً فوراً؛ الوعد يكتمل بعد قبول الخادم */
      sendingMsgs.add(mref.key);
      return update(ref(db), updates).then(
        () => {
          sendingMsgs.delete(mref.key); drawMessages();
          if (!String(text).startsWith("DMNKEY1:")) api("/push-message", { chatId }).catch(() => {});
        },
        (e) => {
          sendingMsgs.delete(mref.key);
          if (!String(text).startsWith("DMNKEY1:")) {
            failedMsgs.set(chatId, [...(failedMsgs.get(chatId) || []), { key: mref.key, text: String(text), type, at: now }]);
          }
          drawMessages();
          throw e;
        }
      );
    }

    function drawMessages() {
      const box = $("chat-messages");
      if (!box) return;
      const failed = failedMsgs.get(chatId) || [];
      const stateOf = (m) => sendingMsgs.has(m.id) ? (navigator.onLine === false ? "بانتظار الاتصال…" : "جارٍ الإرسال…") : "✓ تم الإرسال";
      const status = (m) => m.senderId === uid ? `<span class="msg-state">${stateOf(m)}</span>` : "";
      if (!currentMessages.length && !failed.length) {
        box.innerHTML = `<div class="msg-system"><div class="msg-system-bubble">ابدأ المحادثة — لا تشارك بيانات الحساب إلا عبر زر «نقل الملكية».</div></div>`;
        return;
      }
      const failedHtml = failed.map((f) => `<div class="msg-row me"><div class="msg-bubble me failed">${f.type === "image" ? "📷 صورة" : esc(f.text.startsWith("DMNOFFER1:") ? "عرض تعديل مبلغ" : f.text)}<span class="msg-state">فشل الإرسال</span><button type="button" class="msg-retry" data-retry="${esc(f.key)}"><i class="fa-solid fa-rotate-right"></i> إعادة المحاولة</button></div></div>`).join("");
      box.innerHTML = currentMessages.filter((m) => !failed.some((f) => f.key === m.id)).map((m) => {
        const mine = m.senderId === uid;
        const t = m.type || "text";
        const txt = String(m.text || "");
        if (t === "system" || m.senderId === "system") return `<div class="msg-system"><div class="msg-system-bubble">${esc(txt)}</div></div>`;
        if (t === "admin") return `<div class="msg-admin"><div class="msg-admin-bubble">${esc(txt)}</div></div>`;
        if (txt.startsWith("DMNKEY1:")) return `<div class="msg-system"><div class="msg-system-bubble subtle">🔑 تم تجهيز مفتاح التشفير</div></div>`;
        if (txt.startsWith("DMNENC1:")) {
          if (isBuyer) {
            return `<div class="msg-row ${mine ? "me" : "other"}"><div class="handover-card"><div class="handover-card-title"><i class="fa-solid fa-key"></i> حزمة نقل ملكية مشفّرة</div><div style="font-size:11px;color:var(--text-3);margin-bottom:6px">مشفّرة محلياً ولا يراها الدعم.</div><span class="msg-state">${currentDeal?.transferOpenedAt ? "تم فتح البيانات • تحقّق من الحساب" : "بانتظار فك التشفير والتحقق"}</span><button type="button" class="btn btn-primary btn-sm" data-action="decrypt-msg" data-msg-id="${esc(m.id)}"><i class="fa-solid fa-unlock"></i> فك التشفير وعرض البيانات</button></div></div>`;
          }
          return `<div class="msg-row ${mine ? "me" : "other"}"><div class="handover-card"><div class="handover-card-title"><i class="fa-solid fa-lock"></i> تم إرسال بيانات الحساب مشفّرة</div><span class="msg-state">${currentDeal?.status === "completed" ? "✓ أكّد المشتري الاستلام" : currentDeal?.transferOpenedAt ? "فتح المشتري البيانات • بانتظار التحقق" : "بانتظار فك التشفير"}</span></div></div>`;
        }
        if (txt.startsWith("DMNOFFER1:")) {
          const offerAmt = Number(txt.slice("DMNOFFER1:".length)) || 0;
          const canAccept = !mine && currentDeal && ["held", "delivered"].includes(currentDeal.status) && !currentDeal.transferOpenedAt;
          return `<div class="msg-row ${mine ? "me" : "other"}"><div class="offer-card"><div><i class="fa-solid fa-tags"></i> عرض تعديل المبلغ: <b>${fmtSDG(offerAmt)}</b></div>${canAccept ? `<button type="button" class="btn btn-warn btn-sm mt-1" data-action="accept-offer" data-amount="${offerAmt}">اعتماد السعر الجديد</button>` : ""}</div></div>`;
        }
        if (t === "image" && safeImg(txt)) {
          return `<div class="msg-row ${mine ? "me" : "other"}"><div class="msg-bubble ${mine ? "me" : "other"}"><img src="${esc(txt)}" alt="صورة" data-action="zoom-img" data-url="${esc(txt)}"><span class="msg-time">${timeAgo(m.at)}</span>${status(m)}</div></div>`;
        }
        return `<div class="msg-row ${mine ? "me" : "other"}"><div class="msg-bubble ${mine ? "me" : "other"}">${esc(txt)}<span class="msg-time">${timeAgo(m.at)}</span>${status(m)}</div></div>`;
      }).join("") + failedHtml;
      box.querySelectorAll("[data-retry]").forEach((btn) => btn.addEventListener("click", () => {
        const list = failedMsgs.get(chatId) || [];
        const f = list.find((x) => x.key === btn.dataset.retry);
        if (!f) return;
        failedMsgs.set(chatId, list.filter((x) => x !== f));
        sendChatMessage(f.text, f.type).catch(() => {});
        drawMessages();
      }));

      box.querySelectorAll('[data-action="decrypt-msg"]').forEach((btn) => {
        btn.addEventListener("click", () => decryptAndShow(btn.dataset.msgId));
      });
      box.querySelectorAll('[data-action="zoom-img"]').forEach((img) => {
        img.addEventListener("click", () => openLightbox([img.dataset.url], 0));
      });
      box.querySelectorAll('[data-action="accept-offer"]').forEach((btn) => {
        btn.addEventListener("click", async () => {
          const newAmount = Number(btn.dataset.amount || 0);
          if (!await confirmBox("اعتماد السعر الجديد؟", fmtSDG(newAmount))) return;
          try {
            await api("/deal-price-update", { chatId, amount: newAmount });
            toast("تم تحديث مبلغ الصفقة");
          } catch (e) { alertErr(e); }
        });
      });
      box.scrollTop = box.scrollHeight;
    }

    async function decryptAndShow(msgId) {
      const m = currentMessages.find((x) => x.id === msgId);
      if (!m || !String(m.text).startsWith("DMNENC1:")) return;
      try {
        if (!buyerKeyRecord) buyerKeyRecord = await ensureBuyerKey(chatId, uid);
        const { packet } = await api("/transfer-ack", { chatId });
      const payload = await decryptHandover(chatId, buyerKeyRecord.privateKey, packet);
        if (window.Swal) {
          Swal.fire({
            title: "بيانات الحساب (فك تشفير محلي)",
            html: `<div style="text-align:right;direction:rtl">
                <div class="safety-note" style="margin-bottom:10px"><i class="fa-solid fa-triangle-exclamation"></i><div>غيّر البريد وكلمة المرور فوراً. لديك 48 ساعة لتأكيد الاستلام أو فتح نزاع.</div></div>
                <div class="card" style="text-align:left;direction:ltr;margin-bottom:8px"><div style="font-size:11px;color:var(--text-3)">Email / Account</div><div style="font-weight:900;font-size:14px;word-break:break-all;user-select:all">${esc(payload.email || "—")}</div><button type="button" class="btn btn-ghost btn-sm mt-1" id="sw-copy-email">نسخ</button></div>
                <div class="card" style="text-align:left;direction:ltr;margin-bottom:8px"><div style="font-size:11px;color:var(--text-3)">Password</div><div style="font-weight:900;font-size:14px;word-break:break-all;user-select:all">${esc(payload.password || "—")}</div><button type="button" class="btn btn-ghost btn-sm mt-1" id="sw-copy-pass">نسخ</button></div>
                ${payload.notes ? `<div class="card" style="text-align:right"><div style="font-size:11px;color:var(--text-3)">ملاحظات البائع</div><div style="font-size:13px;white-space:pre-wrap">${esc(payload.notes)}</div></div>` : ""}
              </div>`,
            showConfirmButton: true, confirmButtonText: "تم — إغلاق",
            didOpen: () => {
              document.getElementById("sw-copy-email")?.addEventListener("click", (e) => copyText(payload.email || "", e.currentTarget));
              document.getElementById("sw-copy-pass")?.addEventListener("click", (e) => copyText(payload.password || "", e.currentTarget));
            }
          });
        }
      } catch {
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

      const steps = [{ key: "held", label: "محجوز" }, { key: "delivered", label: "تم النقل" }, { key: "completed", label: "مكتمل" }];
      const order = { held: 0, delivered: 1, disputed: 1, completed: 2, refunded: 2, cancelled: 2 };
      const curIdx = order[status] ?? 0;

      let timerHtml = "";
      if (status === "delivered" && d.deliveredAt && !d.transferOpenedAt) {
        const left = d.deliveredAt + 30 * 60000 - Date.now();
        timerHtml = `<div class="deal-timer" data-timer="30m" data-until="${d.deliveredAt + 30 * 60000}"><i class="fa-solid fa-hourglass-half"></i> <span>${formatCountdown(left)}</span> قبل حذف الحزمة</div>`;
      } else if (status === "delivered" && d.transferOpenedAt) {
        const autoRelease = d.transferOpenedAt + 48 * 3600000;
        timerHtml = `<div class="deal-timer" data-timer="48h" data-until="${autoRelease}"><i class="fa-solid fa-clock"></i> <span>${formatCountdown(autoRelease - Date.now())}</span> قبل التحويل التلقائي</div>`;
      }

      const canCancelBuyer = isBuyer && ["held", "delivered"].includes(status) && !d.transferOpenedAt;
      const canNegotiate = ["held", "delivered"].includes(status) && !d.transferOpenedAt;

      let actions = "";
      if (status === "held") {
        if (isSeller) actions = `<button type="button" class="btn btn-primary" data-action="open-handover"><i class="fa-solid fa-key"></i> نقل الملكية (إرسال مشفّر)</button>`;
        else actions = `<div class="safety-note" style="margin:0"><i class="fa-solid fa-lock"></i><div>تم حجز ${fmtSDG(d.amount)}. بانتظار البائع لإرسال بيانات الحساب مشفّرة.</div></div>`;
        actions += `<button type="button" class="btn btn-danger btn-sm" data-action="open-dispute"><i class="fa-solid fa-triangle-exclamation"></i> فتح نزاع</button>`;
      } else if (status === "delivered") {
        if (isBuyer) {
          actions = `<button type="button" class="btn btn-success" data-action="confirm-receipt"><i class="fa-solid fa-check"></i> تأكيد الاستلام</button>
                     <button type="button" class="btn btn-danger btn-sm" data-action="open-dispute"><i class="fa-solid fa-triangle-exclamation"></i> فتح نزاع</button>`;
        } else if (isSeller) {
          actions = d.transferOpenedAt
            ? `<div class="safety-note" style="margin:0"><i class="fa-solid fa-hourglass"></i><div>فتح المشتري البيانات — بانتظار تأكيده خلال 48 ساعة.</div></div>`
            : `<button type="button" class="btn btn-ghost btn-sm" data-action="open-handover"><i class="fa-solid fa-rotate"></i> إعادة إرسال</button>
               <button type="button" class="btn btn-danger btn-sm" data-action="open-dispute"><i class="fa-solid fa-triangle-exclamation"></i> فتح نزاع</button>`;
        }
      } else if (status === "completed") {
        actions = `<button type="button" class="btn btn-warn" data-action="rate-deal"><i class="fa-solid fa-star"></i> تقييم الطرف الآخر</button>`;
      } else if (status === "disputed") {
        actions = `<div class="safety-note" style="margin:0;background:var(--danger-bg);border-color:var(--danger-bd);color:var(--danger-tx)"><i class="fa-solid fa-scale-balanced"></i><div>نزاع قيد المراجعة من الإدارة. الدردشة مجمّدة.</div></div>`;
      } else {
        actions = `<div class="safety-note" style="margin:0"><i class="fa-solid fa-circle-info"></i><div>حالة الصفقة: ${esc(dealStatusLabel(status))}</div></div>`;
      }

      if (canNegotiate) actions += `<button type="button" class="btn btn-ghost btn-sm" data-action="propose-price"><i class="fa-solid fa-tags"></i> تعديل المبلغ</button>`;
      if (canCancelBuyer) actions += `<button type="button" class="btn btn-danger btn-sm" data-action="cancel-deal"><i class="fa-solid fa-xmark"></i> إلغاء المعاملة</button>`;

      bar.innerHTML = `
        <div class="flex-between mb-1"><b style="font-size:13px">صفقة #${esc(String(d.id).slice(0, 6))}</b><span style="font-size:14px;font-weight:900;color:var(--success-tx)">${fmtSDG(d.amount)}</span></div>
        <div class="deal-steps">${steps.map((s, i) => `<div class="deal-step ${i < curIdx ? "done" : ""} ${i === curIdx && !["disputed", "refunded", "cancelled"].includes(status) ? "active" : ""}"><div class="deal-step-circle">${i < curIdx ? `<i class="fa-solid fa-check"></i>` : i + 1}</div><span class="deal-step-label">${s.label}</span></div>`).join("")}</div>
        ${timerHtml}
        ${isBuyer && ["held", "delivered"].includes(status) ? `<div class="safety-note"><i class="fa-solid fa-shield-halved"></i><div>لا تضغط «تأكيد الاستلام» قبل أن تدخل الحساب وتتحقق منه بنفسك.</div></div>` : ""}
        <div class="deal-actions">${actions}</div>`;

      bar.querySelector('[data-action="confirm-receipt"]')?.addEventListener("click", (ev) => {
        const btn = ev.currentTarget;
        const send = () => guarded("confirm-receipt_" + chatId, btn, async () => {
          try {
            await withRing("تأكيد الاستلام", () => api("/confirm-receipt", { chatId }, { idem: "confirm_receipt_" + chatId }));
            toast("تم تأكيد الاستلام");
          } catch (e) { alertErr(e, { retry: send }); }
        });
        guarded("ask_confirm-receipt_" + chatId, btn, async () => { if (await confirmBox("تأكيد الاستلام؟", "سيتم تحويل المبلغ للبائع بعد خصم العمولة.")) await send(); });
      });

      bar.querySelector('[data-action="cancel-deal"]')?.addEventListener("click", (ev) => {
        const btn = ev.currentTarget;
        const send = () => guarded("cancel-deal_" + chatId, btn, async () => {
          try {
            await withRing("إلغاء المعاملة", () => api("/cancel-deal", { chatId }, { idem: "cancel_deal_" + chatId }));
            toast("تم إلغاء المعاملة");
          } catch (e) { alertErr(e, { retry: send }); }
        });
        guarded("ask_cancel-deal_" + chatId, btn, async () => { if (await confirmBox("إلغاء المعاملة؟", "متاح للمشتري قبل فتح بيانات الحساب فقط.")) await send(); });
      });

      bar.querySelector('[data-action="propose-price"]')?.addEventListener("click", async () => {
        if (!window.Swal) return;
        const r = await Swal.fire({
          title: "اقتراح تعديل مبلغ الحساب",
          input: "number",
          inputValue: String(d.amount || ""),
          inputAttributes: { min: "100", step: "1" },
          showCancelButton: true,
          confirmButtonText: "إرسال العرض",
          cancelButtonText: "إلغاء",
          inputValidator: (v) => (parseInt(v, 10) >= 100 ? undefined : "أدخل مبلغاً صحيحاً (100 فأكثر)")
        });
        if (!r.isConfirmed) return;
        const amt = parseInt(r.value, 10);
        try {
          await sendChatMessage("DMNOFFER1:" + amt, "text");
          toast("تم إرسال عرض السعر");
        } catch (e) { alertErr(e); }
      });

      bar.querySelectorAll('[data-action="open-handover"]').forEach((b) => b.addEventListener("click", () => openHandoverModal()));
      bar.querySelectorAll('[data-action="open-dispute"]').forEach((b) => b.addEventListener("click", () => openDisputeModal()));
      bar.querySelector('[data-action="rate-deal"]')?.addEventListener("click", () => openRateModal());

      if (state.chatTimer) clearInterval(state.chatTimer);
      state.chatTimer = setInterval(() => {
        document.querySelectorAll("[data-timer]").forEach((el) => {
          const until = Number(el.dataset.until || 0);
          const span = el.querySelector("span");
          if (!span) return;
          const left = until - Date.now();
          span.textContent = left <= 0 ? "انتهت المهلة" : formatCountdown(left);
        });
      }, 1000);
    }

    function openHandoverModal() {
      if (!isSeller || !currentDeal) return;
      const buyerKeyMsg = currentMessages.slice().reverse().find((m) => m.senderId === chat.buyerId && typeof m.text === "string" && m.text.startsWith("DMNKEY1:"));
      if (!buyerKeyMsg) return alertErr("المشتري لم يفتح الدردشة بعد لتوليد مفتاحه. اطلب منه فتح الدردشة ثم أعد المحاولة.");
      const buyerPubB64 = buyerKeyMsg.text.slice("DMNKEY1:".length);

      if (!window.Swal) return;
      Swal.fire({
        title: "نقل ملكية الحساب (مشفّر)",
        html: `<div style="text-align:right;direction:rtl">
            <div class="safety-note" style="margin-bottom:8px"><i class="fa-solid fa-lock"></i><div>تُشفَّر البيانات في متصفحك بمفتاح المشتري. لا يراها الدعم ولا الإدارة.</div></div>
            <input id="hw-email" class="swal2-input" placeholder="البريد أو اسم الحساب" maxlength="120" dir="ltr" style="text-align:left">
            <input id="hw-pass" class="swal2-input" placeholder="كلمة المرور" maxlength="100" dir="ltr" style="text-align:left">
            <textarea id="hw-notes" class="swal2-textarea" placeholder="ملاحظات (اختياري)" maxlength="300"></textarea>
            <label style="display:block;margin-top:8px;font-size:12px;font-weight:800;text-align:right">صور إثبات حذف الحساب من جهازك (اختياري، حتى 2)</label>
            <input id="hw-proof" type="file" accept="image/jpeg,image/png,image/webp" multiple style="margin:6px 0">
            <label style="display:flex;align-items:center;gap:8px;margin-top:8px;font-size:12px;font-weight:800;justify-content:flex-start"><input id="hw-confirm" type="checkbox" style="width:auto;margin:0"> أقرّ بأنني حذفت الحساب من جهازي ولا يمكنني استرجاعه</label>
          </div>`,
        showCancelButton: true, confirmButtonText: "تشفير وإرسال", cancelButtonText: "إلغاء",
        preConfirm: async () => {
          const email = document.getElementById("hw-email").value.trim();
          const pass = document.getElementById("hw-pass").value.trim();
          const notes = document.getElementById("hw-notes").value.trim();
          const ok = document.getElementById("hw-confirm").checked;
          const files = Array.from(document.getElementById("hw-proof").files || []).slice(0, 2);
          if (!email || !pass) { Swal.showValidationMessage("البريد وكلمة المرور مطلوبان"); return false; }
          if (!ok) { Swal.showValidationMessage("يجب تأكيد الإقرار"); return false; }
          try {
            await withRing("تشفير وإرسال البيانات", async () => {
              const encMsg = await encryptHandover(chatId, buyerPubB64, { email, password: pass, notes });
              for (const f of files) {
                const url = await compressAndUploadPrivateChatImage(f, chatId);
                await sendChatMessage(url, "image");
              }
              await api("/transfer-sent", { chatId, packet: encMsg });
            });
            if (!document.getElementById("hw-email")) toast("تم إرسال البيانات مشفّرة");
            return true;
          } catch (e) {
            /* نافذة عبارة المرور تحل محل نافذة النقل، فنعرض الخطأ في نافذة مستقلة */
            if (!document.getElementById("hw-email")) alertErr(e);
            else Swal.showValidationMessage(e.message || "فشل الإرسال");
            return false;
          }
        }
      }).then((r) => { if (r.isConfirmed) toast("تم إرسال البيانات مشفّرة"); });
    }

    function openDisputeModal() {
      if (!window.Swal) return;
      Swal.fire({
        title: "فتح نزاع",
        html: `<div style="text-align:right;direction:rtl">
            <textarea id="dp-reason" class="swal2-textarea" placeholder="اشرح المشكلة بالتفصيل (5 أحرف على الأقل)" maxlength="1000"></textarea>
            <label style="display:block;margin-top:6px;font-size:12px;font-weight:800">أدلة (صور، حتى 4 — اختياري)</label>
            <input id="dp-files" type="file" accept="image/jpeg,image/png,image/webp" multiple>
          </div>`,
        showCancelButton: true, confirmButtonText: "فتح النزاع", cancelButtonText: "إلغاء",
        preConfirm: async () => {
          const reason = document.getElementById("dp-reason").value.trim();
          const files = Array.from(document.getElementById("dp-files").files || []).slice(0, 4);
          if (reason.length < 5) { Swal.showValidationMessage("السبب قصير جداً"); return false; }
          try {
            await withRing("فتح النزاع", async () => {
              const evidence = [];
              for (const f of files) evidence.push(await compressAndUploadPrivateChatImage(f, chatId));
              await api("/dispute", { chatId, reason, evidence });
            });
            return true;
          } catch (e) { Swal.showValidationMessage(e.message || "فشل فتح النزاع"); return false; }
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
        showCancelButton: true, confirmButtonText: "إرسال", cancelButtonText: "إلغاء"
      }).then(async (r) => {
        if (!r.isConfirmed || !r.value) return;
        try { await api("/rate", { chatId, rating: Number(r.value) }); toast("شكراً لتقييمك"); }
        catch (e) { alertErr(e); }
      });
    }

    $("chat-send")?.addEventListener("click", async () => {
      const inp = $("chat-input");
      const txt = inp?.value.trim();
      if (!txt) return;
      if (txt.startsWith("DMNKEY1:") || txt.startsWith("DMNENC1:") || txt.startsWith("DMNOFFER1:")) {
        return alertErr("لا يمكن إرسال بادئات محجوزة");
      }
      if (/(?:https?:\/\/|ftp:\/\/|www\.|mailto:|javascript\s*:|data\s*:|<\s*\/?\s*(?:script|iframe|object|embed|svg|img)\b|(?:damanp2p-art\.github\.io|[a-z0-9-]+\.netlify\.app|[a-z0-9-]+\.pages\.dev|(?:[a-z0-9-]+\.)+workers\.dev|daman-api\.damanp2p\.workers\.dev)\/)/i.test(txt)) {
        return alertErr("الروابط الخارجية والأكواد غير مسموحة في الدردشة.");
      }
      inp.value = "";
      clearDraft("chat_" + chatId);
      /* الفشل يظهر على الرسالة نفسها مع زر إعادة المحاولة */
      try { await sendChatMessage(txt, "text"); }
      catch (e) { console.warn("[DAMAN] message failed:", e.message); }
    });
    if ($("chat-input")) $("chat-input").value = readDraft("chat_" + chatId) || "";
    $("chat-input")?.addEventListener("input", (e) => saveDraft("chat_" + chatId, e.target.value));
    $("chat-input")?.addEventListener("keydown", (e) => { if (e.key === "Enter") $("chat-send")?.click(); });
    $("chat-img-btn")?.addEventListener("click", () => $("chat-file")?.click());
    $("chat-file")?.addEventListener("change", async (e) => {
      const f = e.target.files?.[0];
      e.target.value = "";
      if (!f) return;
      const sendImage = async () => {
        try {
          await withRing("رفع الصورة", async (r) => {
            r.progress(20); const url = await compressAndUploadPrivateChatImage(f, chatId); r.progress(80);
            await sendChatMessage(url, "image");
          });
        } catch (err) { alertErr(err, { retry: sendImage }); }
      };
      await sendImage();
    });

  } catch (e) {
    root.innerHTML = errorStateHtml("تعذر فتح المحادثة", e);
  }
}

function dealStatusLabel(s) {
  return ({ held: "محجوز — بانتظار النقل", delivered: "تم النقل — بانتظار التأكيد", completed: "مكتمل", disputed: "نزاع قيد المراجعة", refunded: "مسترد للمشتري", cancelled: "ملغي" }[s] || s || "—");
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

/* ═══ 18) Wallet ═══ */
const TX_LABELS = {
  purchase_hold: "حجز لشراء إعلان", deal_completed: "أرباح صفقة", deal_auto_complete: "تحويل تلقائي لصفقة",
  deal_cancelled_refund: "استرداد صفقة ملغاة", admin_deal_cancel_refund: "استرداد صفقة ألغتها الإدارة",
  deposit_approved: "إيداع معتمد", withdraw_hold: "طلب سحب", withdraw_refund: "إرجاع سحب",
  pro_purchase: "اشتراك VIP", referral_bonus: "مكافأة إحالة", promo_redeem: "كود ترويجي", admin_adjust: "تعديل إداري للرصيد",
  dispute_refund: "استرداد نزاع", dispute_settle_seller: "تسوية نزاع للبائع",
  dispute_split_buyer: "تسوية نزاع (جزء للمشتري)", dispute_split_seller: "تسوية نزاع (جزء للبائع)"
};

async function renderWallet(root) {
  if (!state.user) return navigate("feed");
  setActiveNav("wallet");
  const seq = state.renderSeq;
  if (!root.querySelector(".wallet-hero")) root.innerHTML = skeleton("wallet");
  await loadSettings().catch(() => {});
  if (seq !== state.renderSeq) return;
  if (state.walletTab === "deposit") return renderDepositForm(root);
  if (state.walletTab === "withdraw") return renderWithdrawForm(root);

  const bal = Number(state.profile?.balance || 0);
  root.innerHTML = `
    <div class="wallet-hero">
      <div class="wallet-label">الرصيد المتاح</div>
      <div class="wallet-balance"><span id="wallet-balance-num">${bal}</span> <span class="wallet-currency">ج</span></div>
      <div class="wallet-actions">
        <button type="button" class="btn" id="w-open-dep"><i class="fa-solid fa-plus"></i> إيداع</button>
        <button type="button" class="btn" id="w-open-wd"><i class="fa-solid fa-arrow-up-from-bracket"></i> سحب</button>
      </div>
    </div>
    <form class="card promo-card" id="promo-card" novalidate>
      <h3 class="card-title"><i class="fa-solid fa-ticket"></i> لديك كود رصيد؟</h3>
      <div class="field">
        <div class="promo-row">
          <input id="promo-code" dir="ltr" maxlength="14" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="DMN-XXXXXX" aria-label="كود الرصيد">
          <button type="submit" class="btn btn-primary" id="promo-submit">تأكيد</button>
        </div>
      </div>
      <div class="promo-ok hidden" id="promo-ok" role="status"></div>
    </form>
    <div class="card"><h3 class="card-title"><i class="fa-solid fa-clock-rotate-left"></i> سجل المعاملات</h3><div class="tx-list" id="tx-list">${skeleton("wallet")}</div></div>`;

  $("w-open-dep")?.addEventListener("click", () => { closeNotice(); state.walletTab = "deposit"; render(); });
  $("w-open-wd")?.addEventListener("click", () => {
    if (state.settings.requireKycForWithdraw && state.profile?.kycStatus !== "approved") {
      if (window.Swal) {
        Swal.fire({ icon: "warning", title: "التوثيق مطلوب", text: "يجب توثيق الحساب قبل السحب.", showCancelButton: true, confirmButtonText: "فتح صفحة التوثيق", cancelButtonText: "لاحقاً" })
          .then((r) => { if (r.isConfirmed) location.href = "kyc.html"; });
      }
      return;
    }
    closeNotice(); state.walletTab = "withdraw"; render();
  });
  bindPromoCard();

  const unsub = onValue(query(R("ledger/" + state.user.uid), limitToLast(60)), (snap) => {
    const list = Object.values(snap.val() || {}).sort((a, b) => (b.at || 0) - (a.at || 0));
    const el = $("tx-list");
    if (!el) return;
    if (!list.length) { el.innerHTML = `<div class="empty-state"><i class="fa-regular fa-receipt"></i><p>لا توجد معاملات بعد.</p></div>`; return; }
    el.innerHTML = list.map((tx) => {
      const amt = Number(tx.amount || 0);
      const positive = amt >= 0;
      return `<div class="tx-row">
          <div class="tx-icon ${positive ? "in" : "out"}"><i class="fa-solid ${positive ? "fa-arrow-down" : "fa-arrow-up"}"></i></div>
          <div class="tx-info"><div class="tx-label">${esc(TX_LABELS[tx.type] || "معاملة أخرى")}</div><div class="tx-date">${fmtDate(tx.at)}</div></div>
          <div class="tx-amount ${positive ? "in" : "out"}">${positive ? "+" : ""}${amt} ج</div>
        </div>`;
    }).join("");
  }, (e) => {
    const el = $("tx-list");
    if (el) el.innerHTML = errorStateHtml("تعذر تحميل السجل", e);
  });
  state.unsubs.push(unsub);
}

/* التحقق الفعلي من الكود في worker.js؛ الواجهة تفحص الفراغ فقط */
function bindPromoCard() {
  const form = $("promo-card");
  if (!form) return;
  const redeem = async () => {
    const input = $("promo-code"), btn = $("promo-submit");
    if (!input || !btn) return;
    const reject = (msg) => {
      fieldError(input, msg);
      form.classList.remove("shake"); void form.offsetWidth; form.classList.add("shake");
    };
    const code = input.value.trim().toUpperCase();
    $("promo-ok")?.classList.add("hidden");
    if (!code) return reject("أدخل الكود أولاً");
    await guarded("promo", btn, async () => {
      try {
        const res = await withRing("التحقق من الكود", () => api("/promo-redeem", { code }));
        input.value = "";
        const ok = $("promo-ok");
        if (ok) { ok.textContent = `✓ تمت إضافة ${fmtSDG(res.amount)} إلى رصيدك`; ok.classList.remove("hidden"); }
      } catch (e) {
        const reasons = {
          invalid_code: "الكود غير صحيح", already_redeemed: "هذا الكود مستخدم مسبقاً",
          expired: "انتهت صلاحية الكود", not_eligible: "هذا الكود غير مخصص لحسابك",
          account_suspended: "حسابك موقوف"
        };
        if (reasons[e.code]) reject(reasons[e.code]);
        else alertErr(e, { retry: redeem });
      }
    });
  };
  form.addEventListener("submit", (ev) => { ev.preventDefault(); redeem(); });
}

const fmtBytes = (n) => n >= 1048576 ? (n / 1048576).toFixed(2) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB";

async function renderDepositForm(root) {
  root.innerHTML = skeleton("wallet");
  const seq = state.renderSeq;
  try {
    const methods = (await get(R("payment_methods"))).val() || {};
    if (seq !== state.renderSeq) return;
    const enabled = Object.entries(methods).filter(([, m]) => m && m.enabled);
    root.innerHTML = `
      <div class="card">
        <div class="flex-between mb-1"><h2 class="card-title" style="margin:0"><i class="fa-solid fa-plus"></i> إيداع</h2><button type="button" class="btn btn-ghost btn-sm" id="dep-back"><i class="fa-solid fa-arrow-right"></i> رجوع</button></div>
        ${!enabled.length ? `<div class="empty-state"><i class="fa-solid fa-circle-info"></i><p>لا توجد طرق دفع مفعّلة حالياً.</p></div>` : `
        <label>اختر طريقة الدفع</label>
        <div class="method-grid" id="dep-methods">${enabled.map(([id, m]) => `<button type="button" class="method-card" data-method-id="${esc(id)}">${window.payLogo ? payLogo(id, 32) : ""}<span class="method-name">${esc(m.name || id)}</span></button>`).join("")}</div>
        <div id="dep-details" class="hidden"></div>
        <div id="dep-form" class="hidden">
          <div class="field"><label for="dep-amount">المبلغ (ج) *</label><input id="dep-amount" type="number" inputmode="numeric" min="100" step="1" placeholder="مثال: 10000"></div>
          <div class="field">
            <label>صورة إشعار التحويل *</label>
            <input type="file" id="dep-receipt" class="hidden" accept="image/jpeg,image/png,image/webp">
            <button type="button" class="up-zone" id="dep-pick"><i class="fa-solid fa-cloud-arrow-up"></i> اختر صورة الإشعار</button>
            <div class="receipt-card hidden" id="dep-preview">
              <button type="button" class="receipt-thumb" id="dep-zoom" aria-label="تكبير الصورة"><img id="dep-thumb" alt="صورة الإشعار"></button>
              <div class="receipt-info">
                <b id="dep-name" dir="auto"></b>
                <div class="receipt-meta" dir="ltr"><span id="dep-type"></span><span id="dep-size"></span></div>
                <div class="receipt-actions">
                  <button type="button" class="btn btn-ghost btn-sm" id="dep-swap"><i class="fa-solid fa-arrows-rotate"></i> استبدال</button>
                  <button type="button" class="btn btn-danger btn-sm" id="dep-remove"><i class="fa-regular fa-trash-can"></i> إزالة</button>
                </div>
              </div>
            </div>
          </div>
          <button type="button" class="btn btn-primary btn-block btn-lg" id="dep-submit"><i class="fa-solid fa-paper-plane"></i> إرسال طلب الإيداع</button>
        </div>`}
      </div>`;

    let selectedMethod = null, file = null, preview = "", uploaded = "";
    const release = () => { if (preview) URL.revokeObjectURL(preview); preview = ""; };
    state.uploadCleanup?.();
    state.uploadCleanup = () => { release(); state.uploadCleanup = null; };

    const showFile = () => {
      $("dep-preview").classList.toggle("hidden", !file);
      $("dep-pick").classList.toggle("hidden", !!file);
      if (!file) return;
      $("dep-thumb").src = preview;
      $("dep-name").textContent = file.name;
      $("dep-type").textContent = file.type.replace("image/", "").replace("jpeg", "jpg").toUpperCase();
      $("dep-size").textContent = fmtBytes(file.size);
    };

    $("dep-back")?.addEventListener("click", () => { release(); closeNotice(); state.walletTab = "main"; render(); });
    $("dep-pick")?.addEventListener("click", () => $("dep-receipt").click());
    $("dep-swap")?.addEventListener("click", () => $("dep-receipt").click());
    $("dep-zoom")?.addEventListener("click", () => openLightbox([preview]));
    $("dep-remove")?.addEventListener("click", () => { release(); file = null; uploaded = ""; showFile(); });
    $("dep-receipt")?.addEventListener("change", (ev) => {
      const next = ev.target.files?.[0];
      ev.target.value = "";
      if (!next) return;
      const target = file ? $("dep-swap") : $("dep-pick");
      if (!/^image\/(jpeg|png|webp)$/.test(next.type)) return fieldError(target, "اختر صورة JPG أو PNG أو WebP");
      if (next.size > 15 * 1024 * 1024) return fieldError(target, "الصورة أكبر من 15 MB");
      clearFieldError("dep-pick");
      clearFieldError("dep-swap");
      release();
      file = next; uploaded = ""; preview = URL.createObjectURL(next);
      showFile();
    });

    root.querySelectorAll("[data-method-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        root.querySelectorAll(".method-card").forEach((c) => c.classList.toggle("active", c === btn));
        selectedMethod = { id: btn.dataset.methodId, ...methods[btn.dataset.methodId] };
        const details = $("dep-details");
        details.classList.remove("hidden");
        details.innerHTML = `<div class="pay-card">
            <span class="pay-label">حوّل المبلغ إلى</span>
            <b class="pay-name">${esc(selectedMethod.accountName || "")}</b>
            <span class="pay-label">رقم الحساب</span>
            <b class="pay-number" dir="ltr">${esc(selectedMethod.accountNumber || "")}</b>
            <button type="button" class="btn btn-primary btn-block btn-lg" id="dep-copy-acc"><i class="fa-regular fa-copy"></i> نسخ رقم الحساب</button>
          </div>`;
        saveDraft("deposit", { method: selectedMethod.id, amount: $("dep-amount").value });
        $("dep-copy-acc")?.addEventListener("click", (e) => copyText(selectedMethod.accountNumber || "", e.currentTarget));
        $("dep-form").classList.remove("hidden");
      });
    });

    $("dep-amount")?.addEventListener("input", () => saveDraft("deposit", { method: selectedMethod?.id, amount: $("dep-amount").value }));
    const draft = readDraft("deposit");
    if (draft && $("dep-amount")) {
      $("dep-amount").value = draft.amount || "";
      [...root.querySelectorAll("[data-method-id]")].find((b) => b.dataset.methodId === draft.method)?.click();
    }

    const submit = async () => {
      const btn = $("dep-submit");
      if (!btn || !selectedMethod) return;
      const amount = parseInt($("dep-amount").value, 10);
      if (!Number.isInteger(amount) || amount < 100) return fieldError("dep-amount", "أدخل مبلغاً صحيحاً (100 فأكثر)");
      if (!file) return fieldError("dep-pick", "أرفق صورة إشعار التحويل");
      await guarded("deposit", btn, async () => {
        try {
          await withRing("إرسال طلب الإيداع", async (ring) => {
            /* عند إعادة المحاولة لا نرفع الصورة نفسها مرتين */
            if (!uploaded) {
              const pass = await Swal.fire({
                title: "حماية إيصال الدفع", input: "password",
                inputLabel: "عبارة مرور مستقلة لتشفير الإيصال قبل رفعه (12 محرفاً على الأقل)",
                inputAttributes: { autocomplete: "new-password", minlength: 12 },
                showCancelButton: true, confirmButtonText: "تشفير الإيصال ورفعه", cancelButtonText: "إلغاء",
                inputValidator: value => !value || value.length < 12 ? "استخدم 12 محرفاً على الأقل" : undefined
              });
              if (!pass.isConfirmed) throw new Error("أُلغي رفع الإيصال");
              ring.stage(1);
              uploaded = await compressAndUploadPrivateReceipt(file, pass.value);
            }
            ring.stage(2);
            await api("/deposit-request", { methodId: selectedMethod.id, accountNumber: selectedMethod.accountNumber || "", amount, receiptUrl: uploaded });
          }, ["تحضير", "رفع", "تحقق"]);
          release();
          clearDraft("deposit");
          toast("تم إرسال طلب الإيداع للمراجعة");
          state.walletTab = "main";
          render();
        } catch (e) {
          if (["below_min", "above_max", "invalid_amount"].includes(e.code)) fieldError("dep-amount", e.message);
          else if (e.code === "duplicate_receipt") fieldError("dep-swap", "هذا الإشعار مُرسل مسبقاً. راجع طلباتك أو استبدل الصورة.");
          else alertErr(e, { retry: submit });
        }
      });
    };
    $("dep-submit")?.addEventListener("click", submit);
  } catch (e) {
    if (seq === state.renderSeq) root.innerHTML = errorStateHtml("تعذر تحميل طرق الدفع", e);
  }
}

const WD_METHODS = { bankak: "بنكك", fawry: "فوري", mycashi: "ماي كاشي" };

function renderWithdrawForm(root) {
  probeServer();
  root.innerHTML = `
    <div class="card">
      <div class="flex-between mb-1"><h2 class="card-title" style="margin:0"><i class="fa-solid fa-arrow-up-from-bracket"></i> سحب</h2><button type="button" class="btn btn-ghost btn-sm" id="wd-back"><i class="fa-solid fa-arrow-right"></i> رجوع</button></div>
      <div class="field"><label for="wd-method">طريقة الاستلام *</label><select id="wd-method">${Object.entries(WD_METHODS).map(([id, name]) => `<option value="${id}">${name}</option>`).join("")}</select></div>
      <div class="field"><label for="wd-account">رقم الحساب / المحفظة *</label><input id="wd-account" dir="ltr" inputmode="numeric" maxlength="40" placeholder="مثال: 099xxxxxxx"></div>
      <div class="field"><label for="wd-name">اسم صاحب الحساب *</label><input id="wd-name" maxlength="60" placeholder="الاسم الكامل"></div>
      <div class="field"><label for="wd-amount">المبلغ (ج) *</label><input id="wd-amount" type="number" inputmode="numeric" min="100" step="1" placeholder="مثال: 5000"></div>
      <p class="wd-hint" id="wd-hint">ابدأ بإدخال البيانات لتظهر معاينة الإشعار.</p>
    </div>
    <section class="wd-preview hidden" id="wd-preview" aria-label="معاينة طلب السحب">
      <div class="wd-ticket" id="wd-ticket">
        <div class="wd-head"><b id="wd-p-method"></b><span>معاينة طلب سحب</span></div>
        <div class="wd-time"><span id="wd-p-date"></span><span id="wd-p-time"></span></div>
        <dl>
          <div><dt>الاسم</dt><dd id="wd-p-name" dir="auto"></dd></div>
          <div><dt>رقم الحساب</dt><dd id="wd-p-account" dir="ltr"></dd></div>
          <div class="wd-total"><dt>المبلغ</dt><dd id="wd-p-amount"></dd></div>
        </dl>
        <ul class="fee-list wd-fees">
          <li><span>المبلغ المطلوب</span><b id="wd-p-gross"></b></li>
          <li><span>رسوم المنصة</span><b>0 ج</b></li>
          <li><span>الصافي</span><b id="wd-p-net"></b></li>
        </ul>
      </div>
      <button type="button" class="btn btn-primary btn-block btn-lg" id="wd-submit"><i class="fa-solid fa-check"></i> تأكيد طلب السحب</button>
    </section>`;

  let stamp = null;
  const read = () => ({
    method: $("wd-method").value,
    account: $("wd-account").value.trim(),
    accountName: $("wd-name").value.trim(),
    amount: parseInt($("wd-amount").value, 10)
  });
  const paint = () => {
    const v = read();
    const any = !!(v.account || v.accountName || $("wd-amount").value);
    $("wd-preview").classList.toggle("hidden", !any);
    $("wd-hint").classList.toggle("hidden", any);
    if (!any) { stamp = null; return; }
    if (!stamp) {
      /* التاريخ والوقت يُجمَّدان لحظة ظهور المعاينة */
      stamp = new Date();
      $("wd-p-date").textContent = stamp.toLocaleDateString("ar-EG", { day: "numeric", month: "long", year: "numeric" });
      $("wd-p-time").textContent = stamp.toLocaleTimeString("ar-EG", { hour: "2-digit", minute: "2-digit" });
    }
    $("wd-ticket").dataset.method = v.method;
    $("wd-p-method").textContent = WD_METHODS[v.method];
    $("wd-p-name").textContent = v.accountName || "—";
    $("wd-p-account").textContent = v.account || "—";
    const money = v.amount > 0 ? fmtSDG(v.amount) : "—";
    ["wd-p-amount", "wd-p-gross", "wd-p-net"].forEach((id) => { $(id).textContent = money; });
    saveDraft("withdraw", { method: v.method, account: v.account, name: v.accountName, amount: $("wd-amount").value });
  };
  ["wd-method", "wd-account", "wd-name", "wd-amount"].forEach((id) => {
    $(id).addEventListener("input", paint);
    $(id).addEventListener("change", paint);
  });
  $("wd-back").addEventListener("click", () => { closeNotice(); state.walletTab = "main"; render(); });
  const draft = readDraft("withdraw");
  if (draft) {
    if (WD_METHODS[draft.method]) $("wd-method").value = draft.method;
    $("wd-account").value = draft.account || "";
    $("wd-name").value = draft.name || "";
    $("wd-amount").value = draft.amount || "";
    paint();
  }

  const submit = async () => {
    const btn = $("wd-submit");
    if (!btn) return;
    const v = read();
    const bad = /[<>"'`\\]/;
    if (v.account.length < 3) return fieldError("wd-account", "أدخل رقم الحساب");
    if (bad.test(v.account)) return fieldError("wd-account", "الرقم يحتوي رموزاً غير مسموحة");
    if (v.accountName.length < 2) return fieldError("wd-name", "أدخل اسم صاحب الحساب");
    if (bad.test(v.accountName)) return fieldError("wd-name", "الاسم يحتوي رموزاً غير مسموحة");
    if (!Number.isInteger(v.amount) || v.amount < 100) return fieldError("wd-amount", "أدخل مبلغاً صحيحاً (100 فأكثر)");
    await guarded("withdraw", btn, async () => {
      try {
        const idem = operationKey("withdraw", v);
        await withRing("إرسال طلب السحب", () => api("/withdraw", v, { idem }));
        settleOperation("withdraw");
        clearDraft("withdraw");
        toast("تم إرسال طلب السحب");
        state.walletTab = "main";
        render();
      } catch (e) {
        settleOperation("withdraw", e);
        if (["insufficient_balance", "below_min", "above_max", "invalid_amount"].includes(e.code)) fieldError("wd-amount", e.message);
        else if (e.code === "invalid_account") fieldError("wd-account", e.message);
        else if (e.code === "invalid_account_name") fieldError("wd-name", e.message);
        else alertErr(e, { retry: submit, unsafe: !state.idemSafe });
      }
    });
  };
  $("wd-submit").addEventListener("click", submit);
}

/* ═══ 19) Profile ═══ */
function renderMe(root) {
  if (!state.user) return navigate("feed");
  setActiveNav("me");
  return renderProfile(root, state.user.uid);
}

async function renderProfile(root, uid) {
  if (!isId(uid)) return navigate("feed");
  const seq = state.renderSeq;
  const own = !!state.user && uid === state.user.uid;
  if (!root.querySelector(".profile-hero")) root.innerHTML = skeleton("profile");
  try {
    const [u, follow, snap] = await Promise.all([
      own ? Promise.resolve(state.profile || {}) : getSeller(uid),
      state.user ? api("/followers-count", { uid }).catch(() => null) : Promise.resolve(null),
      get(query(R("posts"), orderByChild(own ? "sellerId" : "status"), equalTo(own ? uid : "active"), limitToLast(150))),
      state.user ? loadMyLikes() : Promise.resolve(),
      loadSettings()
    ]);
    if (seq !== state.renderSeq) return;
    if (!own && !u.name) {
      root.innerHTML = `<div class="empty-state"><i class="fa-regular fa-user"></i><h3>المستخدم غير موجود</h3></div>`;
      return;
    }
    if (!own && state.user) api("/track-profile", { targetUid: uid }).catch(() => {});
    if (!own) state.sellers.set(uid, { data: u, at: Date.now() });
    else state.sellers.set(uid, { data: state.profile || {}, at: Date.now() });

    const posts = Object.entries(snap.val() || {})
      .map(([id, p]) => ({ id, ...p }))
      .filter((p) => p.sellerId === uid && p.status !== "deleted" && (own || p.status === "active"))
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const pro = isProUser(u);
    const followers = follow ? follow.count : Number(u.followers || 0);
    let following = !!follow?.following;

    const verified = !!u.verified;
    const stat = (label, value, cls = "") => `<div class="profile-stat ${cls}"><div class="profile-stat-label">${label}</div><div class="profile-stat-value">${value}</div></div>`;
    const ratingText = u.ratingCount ? "⭐ " + Number(u.ratingAvg).toFixed(1) : "جديد";

    root.innerHTML = `
      ${own ? "" : `<button type="button" class="post-detail-back" id="pf-back"><i class="fa-solid fa-arrow-right"></i> العودة للسوق</button>`}
      <div class="profile-hero ${pro ? "vip" : ""}">
        <div class="profile-cover"></div>
        <div class="profile-avatar-wrap">
          <div class="profile-avatar-lg ${pro ? "vip-frame" : ""}">${avatarHtml(u, u.name)}</div>
          ${verified ? `<span class="profile-verified-badge"><i class="fa-solid fa-check"></i></span>` : ""}
        </div>
        <div class="profile-name-row">
          <span class="profile-name">${esc(u.name || "مستخدم")}</span>
          ${pro ? VIP_BADGE : ""}
          ${verified ? `<i class="fa-solid fa-circle-check profile-check-icon"></i>` : ""}
          ${pro ? `<i class="fa-solid fa-star profile-star-icon"></i>` : ""}
        </div>
        ${own && state.user.email ? `<div><span class="profile-email">${esc(state.user.email)}</span></div>` : ""}
        ${own && verified ? `<div><span class="badge badge-success profile-pill"><i class="fa-solid fa-circle-check"></i> حساب موثق</span></div>` : ""}
        ${u.createdAt ? `<div class="profile-joined"><i class="fa-regular fa-calendar"></i> عضو منذ ${new Date(u.createdAt).toLocaleDateString("ar-EG")}</div>` : ""}
        <div class="profile-stats ${own ? "four" : ""}">
          ${own ? stat("الرصيد", Number(u.balance || 0), "money") : ""}
          ${stat("الصفقات", Number(u.completedDeals || 0))}
          ${stat("التقييم", ratingText)}
          <div class="profile-stat"><div class="profile-stat-label">المتابعون</div><div class="profile-stat-value" id="pf-followers">${followers}</div></div>
        </div>
        <div class="profile-actions" ${own ? 'style="grid-template-columns:1fr"' : ""}>
          ${own ? "" : `<button type="button" class="profile-follow-btn" id="pf-follow"></button>`}
          <button type="button" class="profile-trust-btn" id="pf-share"><i class="fa-solid fa-link"></i> نسخ رابط الملف</button>
          <button type="button" class="profile-trust-btn" id="pf-trust"><i class="fa-solid fa-shield-halved"></i> ${trustScore(u)}% ثقة</button>
        </div>
        ${u.bio ? `<div class="profile-bio">${esc(u.bio)}</div>` : ""}
      </div>
      ${own ? `
      ${own ? `<button type="button" class="btn btn-primary btn-block btn-lg mb-1" data-action="open-dashboard"><i class="fa-solid fa-chart-pie"></i> لوحتي: الإحصائيات والإحالات</button>` : ""}
      ${pro ? `<div class="vip-status"><i class="fa-solid fa-crown"></i> عضوية VIP فعّالة حتى ${new Date(u.proUntil).toLocaleDateString("ar-EG")}</div>`
            : `<button type="button" class="btn btn-gold btn-block btn-lg mb-1" id="me-upgrade"><i class="fa-solid fa-crown"></i> ترقية الحساب إلى VIP - ${fmtSDG(state.settings.proPrice || 5000)}</button>`}
      <div class="menu-list mb-2">
        <button type="button" class="menu-item" data-action="toggle-mine"><span class="menu-icon"><i class="fa-solid fa-store"></i></span><span>إعلاناتي (${posts.length})</span></button>
      </div>` : ""}
      <div ${own ? `id="pf-mine" class="${state.showMine ? "" : "hidden"}"` : ""}>
      <h2 class="profile-section-title"><i class="fa-solid fa-store"></i> ${own ? "طلباتي وإعلاناتي" : "إعلانات البائع"} <span class="count">(${posts.length})</span></h2>
      <div class="feed-grid" id="pf-posts">${posts.length ? posts.map((p) => postCardHtml(p, own)).join("") : `<div class="empty-state"><i class="fa-regular fa-folder-open"></i><p>لا توجد إعلانات.</p></div>`}</div>
      </div>`;

    $("pf-back")?.addEventListener("click", () => navigate("feed"));
    $("pf-share")?.addEventListener("click", async () => {
      const url = `${location.origin}/u/${encodeURIComponent(uid)}`;
      try {
        await navigator.clipboard.writeText(url);
        toast("تم نسخ رابط الملف الشخصي");
      } catch {
        if (window.Swal) Swal.fire({ title: "رابط الملف الشخصي", input: "text", inputValue: url, showConfirmButton: true, confirmButtonText: "إغلاق" });
      }
    });
    bindCards($("pf-posts"));
    $("pf-trust")?.addEventListener("click", () => {
      if (window.Swal) Swal.fire({ title: "نسبة الثقة", text: "تُحسب من التوثيق وعدد الصفقات المكتملة والتقييمات والتحذيرات.", confirmButtonText: "حسناً" });
    });

    const btn = $("pf-follow");
    if (btn) {
      const paint = () => {
        btn.classList.toggle("following", following);
        btn.innerHTML = following ? `<i class="fa-solid fa-check"></i> تتابعه` : `<i class="fa-solid fa-plus"></i> متابعة`;
      };
      paint();
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          const res = await api("/follow", { targetUid: uid, action: following ? "unfollow" : "follow" });
          following = res.following;
          $("pf-followers").textContent = res.followersCount;
          paint();
        } catch (e) { alertErr(e); }
        btn.disabled = false;
      });
    }

    $("me-upgrade")?.addEventListener("click", async () => {
      const price = Number(state.settings.proPrice || 5000);
      if (!window.Swal) return;
      const days = Number(state.settings.proDurationDays || 30);
      const balance = Number(state.profile?.balance || 0);
      const r = await Swal.fire({
        title: "مزايا VIP",
        html: `<ul class="vip-perks">${VIP_PERKS.map(([icon, text]) => `<li><i class="fa-solid ${icon}"></i> ${text}</li>`).join("")}</ul><p>مدة الاشتراك: ${days} يوماً</p>
          <ul class="fee-list"><li><span>سعر الاشتراك</span><b>${fmtSDG(price)}</b></li><li><span>رسوم إضافية</span><b>0 ج</b></li><li><span>يُخصم من رصيدك</span><b>${fmtSDG(price)}</b></li><li><span>${balance >= price ? "رصيدك بعد الخصم" : "رصيدك الحالي (غير كافٍ)"}</span><b>${fmtSDG(balance >= price ? balance - price : balance)}</b></li></ul>`,
        showCancelButton: true, confirmButtonText: "اشترك الآن", cancelButtonText: "إلغاء"
      });
      if (!r.isConfirmed) return;
      const upgrade = async () => {
        try {
          await probeServer();
          const idem = operationKey("upgrade", { price, days });
          await withRing("ترقية الحساب", () => api("/upgrade-pro", {}, { idem }));
          settleOperation("upgrade");
          toast("تم تفعيل VIP");
        } catch (e) {
          settleOperation("upgrade", e);
          alertErr(e, { retry: () => guarded("upgrade-pro", $("me-upgrade"), upgrade), unsafe: !state.idemSafe });
        }
      };
      await guarded("upgrade-pro", $("me-upgrade"), upgrade);
    });
  } catch (e) {
    if (seq !== state.renderSeq) return;
    root.innerHTML = errorStateHtml("تعذر تحميل الملف", e);
  }
}

/* PWA install prompt and privacy-aware session telemetry. */
let deferredInstallPrompt = null;
let usageSeconds = 0;
let usageLastTick = Date.now();
let usageFlushTimer = null;
let usageVisitSent = false;
let usageInstallSent = false;

window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
  const btn = $("st-install");
  if (btn) { btn.disabled = false; btn.querySelector("span")?.replaceChildren(document.createTextNode("تنزيل التطبيق")); }
});

function isStandaloneApp() {
  return window.matchMedia?.("(display-mode: standalone)").matches || window.navigator.standalone === true;
}

async function flushUsageMetrics(force = false) {
  if (!state.user) return;
  const now = Date.now();
  usageSeconds += Math.max(0, Math.min(120, Math.floor((now - usageLastTick) / 1000)));
  usageLastTick = now;
  const seconds = Math.min(120, usageSeconds);
  const visit = !usageVisitSent;
  const install = usageInstallSent;
  const eventId = newKey("usage");
  if (!force && seconds < 60 && !visit && !install) return;
  if (!seconds && !visit && !install) return;
  usageSeconds = Math.max(0, usageSeconds - seconds);
  usageVisitSent = true;
  usageInstallSent = false;
  try {
    await api("/usage-track", { seconds, visit, install, eventId });
  } catch (e) {
    usageSeconds = Math.min(600, usageSeconds + seconds);
    usageVisitSent = usageVisitSent && !visit;
    usageInstallSent = usageInstallSent || install;
    if (force) console.warn("[DAMAN] usage metrics deferred", e?.code || e?.message);
  }
}

window.addEventListener("appinstalled", () => {
  usageInstallSent = true;
  flushUsageMetrics(true).catch(() => {});
});

document.addEventListener("visibilitychange", () => {
  if (document.hidden) flushUsageMetrics(true).catch(() => {});
  else usageLastTick = Date.now();
});
window.addEventListener("pagehide", () => { flushUsageMetrics(true).catch(() => {}); });

function setupUsageTracking() {
  if (usageFlushTimer) clearInterval(usageFlushTimer);
  usageLastTick = Date.now();
  usageVisitSent = false;
  try { usageInstallSent = isStandaloneApp() && !localStorage.getItem("daman_install_reported");
    if (usageInstallSent) localStorage.setItem("daman_install_reported", "1");
  } catch { usageInstallSent = isStandaloneApp(); }
  usageFlushTimer = setInterval(() => flushUsageMetrics(false).catch(() => {}), 60000);
  if (state.user) flushUsageMetrics(true).catch(() => {});
}

/* ═══ صفحة الإعدادات (ملء الشاشة) ═══ */
function vipAutoOn() {
  try { return localStorage.getItem("vipAuto") !== "0"; } catch { return true; }
}

async function checkConnection() {
  const out = $("st-conn");
  if (!out) return;
  const set = (cls, text) => { out.className = "set-state " + cls; out.textContent = text; };
  if (navigator.onLine === false) return set("bad", "لا يوجد إنترنت");
  set("", "جارٍ الفحص…");
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 8000);
  try {
    const res = await fetch(WORKER_URL + "/health", { cache: "no-store", signal: ctl.signal });
    set(res.ok ? "good" : "warn", res.ok ? "متصل" : "الخادم لا يستجيب جيداً");
  } catch {
    set("bad", "تعذر الوصول للخادم");
  } finally {
    clearTimeout(timer);
  }
}

/* يمسح ملفات الواجهة المؤقتة فقط: لا يلمس تسجيل الدخول ولا مفاتيح التشفير ولا المسودات */
async function clearTempCache() {
  if (navigator.onLine === false) return toast("تحتاج إلى إنترنت لمسح الكاش", "warning");
  if (!await confirmBox("مسح الكاش المؤقت؟", "سيُعاد تحميل التطبيق. حسابك ومفاتيح التشفير لن تتأثر.")) return;
  try {
    if (window.caches) {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith("daman-p2p-")).map((k) => caches.delete(k)));
    }
    location.reload();
  } catch (e) { alertErr(e); }
}

function renderSettings(root) {
  const u = state.profile || {};
  const item = (id, icon, label, extra = "", cls = "") => `<button type="button" class="menu-item ${cls}" id="${id}"><span class="menu-icon"><i class="fa-solid ${icon}"></i></span><span>${label}</span>${extra || `<i class="fa-solid fa-chevron-left menu-arrow"></i>`}</button>`;
  const toggle = (id, icon, label, on) => `<label class="menu-item" for="${id}"><span class="menu-icon"><i class="fa-solid ${icon}"></i></span><span>${label}</span><input type="checkbox" role="switch" class="switch" id="${id}" ${on ? "checked" : ""}></label>`;
  const verified = u.verified === true || u.kycStatus === "approved";

  root.innerHTML = `
    <div class="settings-page">
      <header class="settings-head">
        <button type="button" class="icon-btn" id="st-back" aria-label="رجوع"><i class="fa-solid fa-arrow-right"></i></button>
        <h1>الإعدادات</h1>
      </header>
      ${state.user ? `
      <h2 class="set-title">الحساب</h2>
      <div class="menu-list">
        ${item("st-edit", "fa-user-pen", "تعديل الملف الشخصي")}
        ${verified
          ? item("st-kyc", "fa-id-card", "توثيق الحساب", kycStatusPill("approved"))
          : `<a class="menu-item" href="kyc.html"><span class="menu-icon"><i class="fa-solid fa-id-card"></i></span><span>توثيق الحساب</span>${kycStatusPill(u.kycStatus)}</a>`}
        ${item("st-favs", "fa-bookmark", "المفضلة")}
        ${item("st-notifs", "fa-bell", "الإشعارات")}
      </div>` : `
      <button type="button" class="btn btn-primary btn-block btn-lg" data-action="google-signin"><i class="fa-solid fa-user-plus"></i> إنشاء حساب</button>`}
      <h2 class="set-title">المظهر</h2>
      <div class="menu-list">
        ${toggle("st-dark", "fa-moon", "الوضع الليلي", document.documentElement.classList.contains("dark"))}
        ${toggle("st-vip", "fa-crown", "تحريك شريط VIP تلقائياً", vipAutoOn())}
        ${state.user ? toggle("st-push", "fa-bell", "إشعارات الهاتف", false) : ""}
      </div>
      <h2 class="set-title">التطبيق</h2>
      <div class="menu-list">
        <button type="button" class="menu-item" id="st-install" ${isStandaloneApp() ? "disabled" : ""}><span class="menu-icon"><i class="fa-solid fa-download"></i></span><span>${isStandaloneApp() ? "التطبيق مثبت على جهازك" : "تنزيل التطبيق"}</span><i class="fa-solid fa-chevron-left menu-arrow"></i></button>
        ${item("st-cache", "fa-broom", "مسح الكاش المؤقت")}
        ${item("st-net", "fa-signal", "حالة الاتصال", `<span class="set-state" id="st-conn" aria-live="polite"></span>`)}
      </div>
      <h2 class="set-title">المساعدة</h2>
      <div class="menu-list">
        ${state.user ? `<button type="button" class="menu-item" data-action="open-dashboard"><span class="menu-icon"><i class="fa-solid fa-chart-pie"></i></span><span>لوحتي والإحالات</span><i class="fa-solid fa-chevron-left menu-arrow"></i></button>` : ""}
        ${state.user ? `<button type="button" class="menu-item" data-action="open-support"><span class="menu-icon"><i class="fa-solid fa-headset"></i></span><span>الدعم الفني</span><i class="fa-solid fa-chevron-left menu-arrow"></i></button>` : ""}
        <a class="menu-item" href="terms.html"><span class="menu-icon"><i class="fa-solid fa-file-lines"></i></span><span>الشروط والأحكام</span><i class="fa-solid fa-chevron-left menu-arrow"></i></a>
        <a class="menu-item" href="privacy.html"><span class="menu-icon"><i class="fa-solid fa-user-shield"></i></span><span>سياسة الخصوصية</span><i class="fa-solid fa-chevron-left menu-arrow"></i></a>
      </div>
      ${state.user ? `<div class="menu-list mt-2"><button type="button" class="menu-item danger" data-action="signout"><span class="menu-icon"><i class="fa-solid fa-right-from-bracket"></i></span><span>تسجيل الخروج</span></button></div>` : ""}
    </div>`;

  $("st-back").addEventListener("click", () => goBack(state.user ? "me" : "feed"));
  $("st-edit")?.addEventListener("click", () => navigate("edit-profile"));
  $("st-kyc")?.addEventListener("click", () => toast("حسابك موثق"));
  $("st-favs")?.addEventListener("click", () => showFavoritesSheet().catch((e) => alertErr(e)));
  $("st-notifs")?.addEventListener("click", () => navigate("notifications"));
  $("st-dark").addEventListener("change", (e) => setTheme(e.target.checked));
  $("st-vip").addEventListener("change", (e) => { try { localStorage.setItem("vipAuto", e.target.checked ? "1" : "0"); } catch {} });
  const pushSwitch = $("st-push");
  if (pushSwitch) {
    pushEnabled().then((on) => { pushSwitch.checked = on; }).catch(() => {});
    pushSwitch.addEventListener("change", async () => {
      const want = pushSwitch.checked;
      pushSwitch.disabled = true;
      try {
        if (want) { await enablePush(api); toast("تم تفعيل إشعارات الهاتف"); }
        else await disablePush(api);
      } catch (e) { pushSwitch.checked = !want; alertErr(e); }
      pushSwitch.disabled = false;
    });
  }
  $("st-install")?.addEventListener("click", async () => {
    if (isStandaloneApp()) return toast("التطبيق مثبت بالفعل على جهازك");
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      const choice = await deferredInstallPrompt.userChoice.catch(() => ({ outcome: "dismissed" }));
      deferredInstallPrompt = null;
      if (choice.outcome === "accepted") toast("تم قبول تثبيت التطبيق");
      else toast("يمكنك تثبيت التطبيق لاحقاً من قائمة المتصفح", "info");
      return;
    }
    const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
    await Swal.fire({
      icon: "info", title: "تثبيت تطبيق DAMAN",
      text: ios ? "اضغط زر المشاركة في Safari ثم اختر (إضافة إلى الشاشة الرئيسية)." : "افتح قائمة المتصفح ثم اختر (تثبيت التطبيق) أو (إضافة إلى الشاشة الرئيسية).",
      confirmButtonText: "حسناً"
    });
  });
  $("st-cache").addEventListener("click", clearTempCache);
  $("st-net").addEventListener("click", checkConnection);
  checkConnection();
}

/* ═══ تعديل الملف الشخصي (ملء الشاشة) ═══ */
function goBack(fallback) {
  if (state.navDepth > 0) history.back();
  else navigate(fallback);
}

function pageHead(title, extra = "") {
  return `<header class="settings-head">
    <button type="button" class="icon-btn" id="page-back" aria-label="رجوع"><i class="fa-solid fa-arrow-right"></i></button>
    <h1>${title}</h1>${extra}
  </header>`;
}

function renderEditProfile(root) {
  const p = state.profile;
  if (!p) { root.innerHTML = skeleton("profile"); return; }
  const original = { name: p.name || "", bio: p.bio || "" };
  let photoFile = null, photoUrl = "", preview = "", crop = null;

  root.innerHTML = `
    <div class="settings-page" id="ep-page">
      ${pageHead("تعديل الملف الشخصي")}
      <div class="ep-hero">
        <div class="ep-avatar-wrap">
          <div class="profile-avatar-lg ep-avatar" id="ep-avatar">${avatarHtml(p, p.name)}</div>
          <button type="button" class="ep-pencil ep-pencil-photo" id="ep-photo-btn" aria-label="تغيير الصورة"><i class="fa-solid fa-pen"></i></button>
          <input type="file" id="ep-photo" class="hidden" accept="image/jpeg,image/png,image/webp">
        </div>
      </div>
      <div class="field ep-row">
        <label for="ep-name">الاسم</label>
        <div class="ep-line"><input id="ep-name" maxlength="60" readonly value="${esc(original.name)}"><button type="button" class="ep-pencil" data-edit="ep-name" aria-label="تعديل الاسم"><i class="fa-solid fa-pen"></i></button></div>
      </div>
      <div class="field ep-row">
        <label for="ep-bio">وصف الحساب</label>
        <div class="ep-line"><textarea id="ep-bio" maxlength="300" readonly placeholder="أضف وصفاً قصيراً (اختياري)">${esc(original.bio)}</textarea><button type="button" class="ep-pencil" data-edit="ep-bio" aria-label="تعديل الوصف"><i class="fa-solid fa-pen"></i></button></div>
      </div>
      <div class="page-bar">
        <button type="button" class="btn btn-ghost btn-lg" id="ep-cancel">إلغاء</button>
        <button type="button" class="btn btn-primary btn-lg" id="ep-save"><i class="fa-solid fa-check"></i> حفظ</button>
      </div>
    </div>`;

  const changes = () => {
    const out = {};
    const name = $("ep-name")?.value.trim() ?? original.name;
    const bio = $("ep-bio")?.value.trim() ?? original.bio;
    if (name !== original.name) out.name = name;
    if (bio !== original.bio) out.bio = bio;
    return out;
  };
  const release = () => { if (preview) URL.revokeObjectURL(preview); preview = ""; };
  const dispose = () => { crop?.cancel(); crop = null; release(); state.leaveGuard = null; state.uploadCleanup = null; };
  state.uploadCleanup?.();
  state.uploadCleanup = dispose;

  /* يعيد true إن سُمح بالخروج */
  let asking = false;
  const guard = {
    dirty: () => !!photoFile || Object.keys(changes()).length > 0,
    closeCrop: () => { if (!crop) return false; crop.cancel(); return true; },
    confirm: async () => {
      if (asking) return false;
      asking = true;
      const ok = await confirmBox("تجاهل التعديلات؟", "لم تحفظ التغييرات بعد.");
      asking = false;
      return ok;
    }
  };
  state.leaveGuard = guard;

  const leave = async () => {
    if (guard.dirty() && !await guard.confirm()) return;
    state.leaveGuard = null;
    goBack("settings");
  };
  $("page-back").addEventListener("click", leave);
  $("ep-cancel").addEventListener("click", leave);

  root.querySelectorAll("[data-edit]").forEach((btn) => btn.addEventListener("click", () => {
    const input = $(btn.dataset.edit);
    input.readOnly = false;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }));

  $("ep-photo-btn").addEventListener("click", () => $("ep-photo").click());
  $("ep-photo").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return fieldError("ep-photo-btn", "اختر صورة JPG أو PNG أو WebP");
    if (file.size > 15 * 1024 * 1024) return fieldError("ep-photo-btn", "الصورة أكبر من 15 MB");
    clearFieldError("ep-photo-btn");
    try {
      crop = openCropper(file);
      const blob = await crop.promise;
      crop = null;
      if (!blob || !$("ep-avatar")) return;
      release();
      photoFile = new File([blob], "avatar.jpg", { type: "image/jpeg" });
      photoUrl = "";
      preview = URL.createObjectURL(blob);
      const img = document.createElement("img");
      img.alt = ""; img.src = preview;
      $("ep-avatar").replaceChildren(img);
    } catch (err) { crop = null; alertErr(err); }
  });

  const save = async () => {
    const btn = $("ep-save");
    if (!btn) return;
    const upd = changes();
    const name = $("ep-name").value.trim();
    if (name.length < 2) { $("ep-name").readOnly = false; return fieldError("ep-name", "أدخل اسماً من حرفين على الأقل"); }
    if (!photoFile && !Object.keys(upd).length) return leave();
    await guarded("profile-save", btn, async () => {
      try {
        await withRing("حفظ الملف", async () => {
          if (photoFile && !photoUrl) photoUrl = await compressAndUpload(photoFile, OUT_AVATAR, 0.85);
          if (photoUrl) upd.photo = photoUrl;
          await api("/user-update", upd);
        });
        state.leaveGuard = null;
        toast("تم حفظ الملف");
        goBack("settings");
      } catch (e) { alertErr(e, { retry: save }); }
    });
  };
  $("ep-save").addEventListener("click", save);
}
const OUT_AVATAR = 600;

/* ═══ صفحة الإشعارات ═══ */
const NOTIF_KINDS = {
  wallet: { icon: "fa-wallet", label: "المحفظة" },
  deal: { icon: "fa-handshake", label: "الصفقات" },
  account: { icon: "fa-user-shield", label: "الحساب" },
  system: { icon: "fa-bell", label: "النظام" }
};

/* الخادم لا يرسل نوعاً مفصلاً، فنستنتجه من العنوان */
function describeNotification(n) {
  const title = String(n.title || ""), body = String(n.body || "");
  let kind = "system";
  if (/إيداع|سحب|رصيد|الكود|تأكيد الاستلام|تحويل تلقائي|التحويل التلقائي/.test(title)) kind = "wallet";
  else if (/صفقة|ملكية|البيانات|نزاع|النزاع|مهلة الإرسال/.test(title)) kind = "deal";
  else if (/توثيق|VIP|حساب|تحذير|إعلان|الإيقاف/.test(title)) kind = "account";

  let amount = 0, m;
  if ((m = body.match(/(?:تمت إضافة|تم إضافة|تم إرجاع) (\d+) ج إلى رصيدك/))) amount = Number(m[1]);
  else if (/^(تم استبدال الكود|تحويل تلقائي|تعديل رصيد)$/.test(title) && (m = body.match(/^([+-]?\d+) ج/))) amount = Number(m[1]);
  else if (title === "تم تنفيذ السحب" && (m = body.match(/^(\d+) ج/))) amount = -Number(m[1]);

  let target = null;
  if (isId(n.chatId) && kind !== "wallet") target = { label: "فتح المحادثة", go: () => navigate("chat", n.chatId) };
  else if (kind === "wallet") target = { label: "فتح المحفظة", go: () => { state.walletTab = "main"; navigate("wallet"); } };
  else if (kind === "deal") target = { label: "فتح المحادثات", go: () => navigate("chats") };
  else if (/توثيق/.test(title)) target = { label: "صفحة التوثيق", go: () => { location.href = "kyc.html"; } };
  else if (/إعلان/.test(title)) target = { label: "إعلاناتي", go: () => { state.showMine = true; navigate("me"); } };
  return { kind, amount, target };
}

function renderNotifications(root) {
  const uid = state.user.uid;
  let list = [];
  root.innerHTML = `
    <div class="settings-page">
      ${pageHead("الإشعارات", `<button type="button" class="btn btn-ghost btn-sm nt-readall" id="nt-readall" disabled><i class="fa-solid fa-check-double"></i> تحديد الكل كمقروء</button>`)}
      ${pushSupported() && Notification.permission === "default" ? `<button type="button" class="btn btn-primary btn-block mb-1" data-action="enable-push"><i class="fa-solid fa-bell"></i> فعّل إشعارات الهاتف</button>` : ""}
      <div class="nt-filters" role="tablist">
        ${[["all", "الكل"], ["wallet", "المحفظة"], ["deal", "الصفقات"]].map(([k, label]) => `<button type="button" role="tab" class="filter-chip ${state.notifFilter === k ? "active" : ""}" data-nf="${k}">${label}</button>`).join("")}
      </div>
      <div class="nt-list" id="nt-list">${skeleton("wallet")}</div>
    </div>`;

  const markRead = (ids) => {
    if (!ids.length) return;
    const upd = {};
    ids.forEach((id) => { upd[`notifications/${uid}/${id}/read`] = true; });
    update(ref(db), upd).catch((e) => alertErr(e));
  };

  const paint = () => {
    const box = $("nt-list");
    if (!box) return;
    $("nt-readall").disabled = !list.some((n) => !n.read);
    const shown = list.filter((n) => state.notifFilter === "all" || n.info.kind === state.notifFilter);
    if (!shown.length) {
      box.innerHTML = `<div class="empty-state"><div class="notice-icon"><i class="fa-regular fa-bell-slash"></i></div><h3>لا توجد إشعارات هنا</h3><p>سيظهر أي جديد في هذه الصفحة.</p></div>`;
      return;
    }
    box.innerHTML = shown.map((n) => {
      const { kind, amount, target } = n.info;
      const dir = amount > 0 ? "in" : amount < 0 ? "out" : "";
      return `<button type="button" class="nt-card ${n.read ? "" : "unread"} ${dir}" data-nid="${esc(n.id)}" aria-expanded="false">
        <span class="nt-icon ${kind}"><i class="fa-solid ${NOTIF_KINDS[kind].icon}"></i></span>
        <span class="nt-main">
          <span class="nt-top"><b>${esc(n.title || "إشعار")}</b>${amount ? `<span class="nt-amount" dir="ltr">${amount > 0 ? "+" : "−"}${Math.abs(amount)}</span>` : ""}</span>
          <span class="nt-body">${esc(n.body || "")}</span>
          <span class="nt-foot"><span>${timeAgo(n.at) === "الآن" ? "الآن" : "منذ " + timeAgo(n.at)} • ${fmtDate(n.at)}</span>${target ? `<span class="nt-go">${target.label} <i class="fa-solid fa-chevron-left"></i></span>` : ""}</span>
        </span>
      </button>`;
    }).join("");
  };

  $("page-back").addEventListener("click", () => goBack("feed"));
  $("nt-readall").addEventListener("click", () => markRead(list.filter((n) => !n.read).map((n) => n.id)));
  root.querySelectorAll("[data-nf]").forEach((chip) => chip.addEventListener("click", () => {
    state.notifFilter = chip.dataset.nf;
    root.querySelectorAll("[data-nf]").forEach((c) => c.classList.toggle("active", c === chip));
    paint();
  }));
  $("nt-list").addEventListener("click", (e) => {
    const card = e.target.closest("[data-nid]");
    const n = card && list.find((x) => x.id === card.dataset.nid);
    if (!n) return;
    if (!n.read) markRead([n.id]);
    if (n.info.target) return n.info.target.go();
    card.setAttribute("aria-expanded", card.classList.toggle("open"));
  });

  const unsub = onValue(query(R("notifications/" + uid), limitToLast(40)), (snap) => {
    list = Object.entries(snap.val() || {})
      .map(([id, n]) => ({ id, ...n, info: describeNotification(n) }))
      .sort((a, b) => (b.at || 0) - (a.at || 0));
    paint();
  }, (e) => {
    const box = $("nt-list");
    if (box) box.innerHTML = errorStateHtml("تعذر تحميل الإشعارات", e);
  });
  state.unsubs.push(unsub);
}

async function showFavoritesSheet() {
  if (!window.Swal) return;
  const map = (await get(R("favorites/" + state.user.uid))).val() || {};
  const ids = Object.keys(map).filter((k) => map[k] === true);
  if (!ids.length) return Swal.fire({ title: "المفضلة", text: "لا توجد إعلانات في المفضلة.", confirmButtonText: "حسناً" });
  const items = [];
  for (const id of ids.slice(0, 30)) {
    const p = (await get(R("posts/" + id)).catch(() => null))?.val();
    if (p && p.status === "active") items.push({ id, ...p });
  }
  Swal.fire({
    title: "المفضلة",
    html: items.length
      ? `<div style="text-align:right;direction:rtl;max-height:60vh;overflow-y:auto">${items.map((p) => `
          <button type="button" class="fav-item" data-fav-id="${esc(p.id)}"
            style="display:block;width:100%;padding:10px;margin-bottom:6px;text-align:right;background:transparent;border:1px solid var(--border);border-radius:8px;cursor:pointer;font-family:inherit;color:var(--text-1)">
            <b>${esc(p.game || "")}</b> — ${fmtSDG(p.price || 0)}
          </button>`).join("")}</div>`
      : `<p>المفضلة فارغة حالياً.</p>`,
    showConfirmButton: false, showCloseButton: true, width: "92%",
    didOpen: () => {
      document.querySelectorAll("[data-fav-id]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const id = btn.dataset.favId;
          Swal.close();
          navigate("post", id);
        });
      });
    }
  });
}

/* ═══ 20) Google Sign-In ═══ */
async function signInWithGoogle() {
  if (state.signingIn) return;
  state.signingIn = true;
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });

  try {
    console.log("[DAMAN] Trying popup sign-in...");
    const result = await signInWithPopup(auth, provider);
    console.log("[DAMAN] Popup sign-in OK:", result.user.email);
    state.signingIn = false;
    return result.user;
  } catch (err) {
    console.warn("[DAMAN] Popup failed:", err.code, err.message);

    if (err.code === "auth/popup-blocked" || err.code === "auth/operation-not-supported-in-this-environment") {
      console.log("[DAMAN] Falling back to redirect...");
      try {
        await signInWithRedirect(auth, provider);
        return null;
      } catch (e2) {
        state.signingIn = false;
        alertErr("تعذر فتح نافذة الدخول: " + (e2.code || "") + " — " + (e2.message || ""));
        return null;
      }
    }
    if (err.code === "auth/popup-closed-by-user" || err.code === "auth/cancelled-popup-request") {
      state.signingIn = false;
      return null;
    }
    if (err.code === "auth/unauthorized-domain") {
      state.signingIn = false;
      alertErr("النطاق غير مصرّح به في Firebase Auth. أضف نطاق النشر الفعلي في Authorized Domains.");
      return null;
    }
    if (err.code === "auth/operation-not-allowed") {
      state.signingIn = false;
      alertErr("تسجيل Google غير مفعّل في Firebase Console.");
      return null;
    }
    if (err.code === "auth/internal-error" || err.code === "auth/network-request-failed") {
      state.signingIn = false;
      alertErr("فشل الاتصال بخدمة Google — فعّل VPN مؤقتاً وأعد المحاولة.\n(" + err.code + ")");
      return null;
    }
    state.signingIn = false;
    alertErr("تعذر تسجيل الدخول: " + (err.code || "") + " — " + (err.message || ""));
    return null;
  }
}

/* ═══ 21) Global event delegation ═══ */
document.addEventListener("click", async (e) => {
  const t = e.target.closest("[data-action]");
  if (!t) return;
  const action = t.dataset.action;

  if (action === "toggle-mine") {
      const box = $("pf-mine");
      if (!box) return;
      state.showMine = !box.classList.toggle("hidden");
      if (state.showMine) box.scrollIntoView({ behavior: "smooth" });
      return;
    }
    if (action === "enable-push") {
      try { await enablePush(api); toast("تم تفعيل إشعارات الهاتف"); render(); } catch (e) { alertErr(e); }
      return;
    }
    if (action === "open-dashboard") { navigate("dashboard"); return; }
    if (action === "open-support") {
      if (state.user && state.route.name !== "support") navigate("support");
      return;
    }
    if (action === "open-settings") { if (state.route.name !== "settings") navigate("settings"); return; }
    if (action === "retry-render") { render(); return; }
    if (action === "blocked-support") { await openBlockedSupport(); return; }
  if (action === "blocked-login") {
    if (state.blockNotice) state.blockNotice.signingOut = false;
    await signInWithGoogle();
    return;
  }

  if (action === "google-signin") { await signInWithGoogle(); return; }

  if (action === "signout") {
    if (!await confirmBox("تسجيل الخروج؟")) return;
    state.leaveGuard = null;
    clearAllDrafts();
    try { await signOut(auth); } catch {}
    return;
  }

  if (action === "seller-edit-post") {
    const postId = t.dataset.postId;
    if (!state.user || !window.Swal) return;
    const snap = await get(R("posts/" + postId));
    const post = snap.val();
    if (!post || post.sellerId !== state.user.uid) return alertErr("لا يمكنك تعديل هذا الإعلان");
    const r = await Swal.fire({
      title: "تعديل الإعلان",
      html: `<div style="text-align:right;direction:rtl">
        <label>السعر (ج)</label>
        <input id="ed-price" type="number" class="swal2-input" value="${esc(post.price || "")}" min="100">
        <label>السيرفر</label>
        <input id="ed-server" class="swal2-input" value="${esc(post.server || "")}" maxlength="40">
        <label>الوصف</label>
        <textarea id="ed-desc" class="swal2-textarea" maxlength="2000">${esc(post.desc || "")}</textarea>
      </div>`,
      showCancelButton: true, confirmButtonText: "حفظ التعديلات", cancelButtonText: "إلغاء",
      preConfirm: () => {
        const price = parseInt(document.getElementById("ed-price").value, 10);
        const server = document.getElementById("ed-server").value.trim();
        const desc = document.getElementById("ed-desc").value.trim();
        if (!Number.isInteger(price) || price < 100) { Swal.showValidationMessage("أدخل سعراً صحيحاً"); return false; }
        if (desc.length < 10) { Swal.showValidationMessage("الوصف قصير جداً"); return false; }
        return { price, server: server.slice(0, 40), desc: desc.slice(0, 2000) };
      }
    });
    if (!r.isConfirmed || !r.value) return;
    try {
      const res = await api("/post-edit", { postId, ...r.value });
      toast(res.status === "pending" ? "تم الحفظ، الإعلان قيد المراجعة" : "تم تحديث الإعلان");
      render();
    } catch (err) { alertErr(err); }
    return;
  }

  if (action === "seller-delete-post") {
    const postId = t.dataset.postId;
    if (!state.user) return;
    if (!await confirmBox("حذف الإعلان نهائياً؟", "لن يظهر في السوق بعد الحذف.")) return;
    try {
      await api("/post-delete", { postId });
      toast("تم حذف الإعلان");
      navigate("me");
    } catch (err) { alertErr(err); }
    return;
  }

  if (action === "buy-post") {
    const postId = t.dataset.postId;
    const price = Number(t.dataset.price);
    if (!state.user) return promptSignup();
    const keyName = `daman_buy_${state.user.uid}_${postId}_${price}`;
    const send = () => guarded("buy_" + postId, t, async () => {
      let idem = null;
      try { idem = sessionStorage.getItem(keyName); } catch {}
      idem = idem || "buy_" + postId + "_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8);
      try { sessionStorage.setItem(keyName, idem); } catch {}
      const forget = () => { try { sessionStorage.removeItem(keyName); } catch {} };
      try {
        const res = await withRing("حجز المبلغ بأمان", () => api("/buy", { postId, price }, { idem }));
        forget();
        toast("تم حجز مبلغك بأمان");
        navigate("chat", res.chatId);
      } catch (err) {
        if (!isTransient(err) && !(err.status >= 500)) forget();
        alertErr(err, { retry: send });
      }
    });
    await guarded("ask_buy_" + postId, t, async () => {
      if (await confirmBox("تأكيد الشراء؟", "سيتم حجز المبلغ من رصيدك حتى تأكيد الاستلام.")) await send();
    });
    return;
  }

  if (action === "chat-post") {
    const postId = t.dataset.postId;
    if (!state.user) return promptSignup();
    const open = async () => {
      try {
        const res = await withRing("فتح الدردشة", () => api("/chat-open", { postId }));
        navigate("chat", res.chatId);
      } catch (err) { alertErr(err, { retry: open }); }
    };
    await guarded("chat_" + postId, t, open);
    return;
  }

  if (action === "toggle-fav") {
    const postId = t.dataset.postId;
    if (!state.user) return promptSignup();
    try {
      const current = (await get(R("favorites/" + state.user.uid + "/" + postId))).val() === true;
      if (current) await remove(R("favorites/" + state.user.uid + "/" + postId));
      else await set(R("favorites/" + state.user.uid + "/" + postId), true);
      toast(current ? "أُزيل من المفضلة" : "أُضيف للمفضلة");
      render();
    } catch (err) { alertErr(err); }
    return;
  }

  if (action === "share-post") {
    const postId = t.dataset.postId;
    const url = location.origin + "/#post/" + postId;
    if (navigator.share) { try { await navigator.share({ title: "إعلان على DAMAN", url }); } catch {} }
    else copyText(url);
    return;
  }

  if (action === "report-post") {
    const postId = t.dataset.postId;
    if (!state.user) return promptSignup();
    if (!window.Swal) return;
    const r = await Swal.fire({
      title: "الإبلاغ عن الإعلان", input: "select",
      inputOptions: { spam: "محتوى مزعج", fraud: "احتيال", fake: "إعلان وهمي", other: "أخرى" },
      inputPlaceholder: "اختر السبب",
      showCancelButton: true, confirmButtonText: "إبلاغ", cancelButtonText: "إلغاء"
    });
    if (!r.isConfirmed || !r.value) return;
    try { await api("/report", { targetType: "post", targetId: postId, reason: r.value }); toast("تم إرسال البلاغ"); }
    catch (err) { alertErr(err); }
    return;
  }
});

/* ═══ شريط التحديث ═══ */
function watchForUpdate(reg) {
  let asked = false;
  const offer = (worker) => {
    if (!worker || !navigator.serviceWorker.controller || document.getElementById("update-bar")) return;
    const bar = document.createElement("div");
    bar.id = "update-bar"; bar.className = "update-bar"; bar.setAttribute("role", "status");
    bar.innerHTML = `<span>يتوفر إصدار جديد</span><button type="button" class="btn btn-primary btn-sm">تحديث</button>`;
    bar.querySelector("button").addEventListener("click", () => { asked = true; worker.postMessage("SKIP_WAITING"); });
    document.body.appendChild(bar);
  };
  offer(reg.waiting);
  reg.addEventListener("updatefound", () => {
    const worker = reg.installing;
    worker?.addEventListener("statechange", () => { if (worker.state === "installed") offer(worker); });
  });
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (asked) location.reload(); });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) reg.update().catch(() => {}); });
}

/* ═══ 22) Boot ═══ */
function boot() {
  /* رابط الإحالة ?ref=CODE يُحفظ حتى يكتمل إنشاء الحساب */
  const refParam = new URLSearchParams(location.search).get("ref");
  if (refParam && /^DMN-[A-Z0-9]{6,8}$/.test(refParam)) {
    try { localStorage.setItem("daman_ref", refParam); } catch {}
  }
  setupHeaderEvents();

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).then(watchForUpdate).catch(() => {});
    });
  }

  loadSettings().catch(() => {});

  getRedirectResult(auth)
    .then((res) => {
      if (res && res.user) console.log("[DAMAN] Redirect sign-in OK:", res.user.email);
      else console.log("[DAMAN] No redirect result (normal)");
    })
    .catch((err) => {
      console.error("[DAMAN] Redirect error:", err);
      if (err && err.code && err.code !== "auth/no-auth-event") {
        alertErr("تعذر إكمال الدخول: " + (err.code || "") + " — " + (err.message || ""));
      }
    });

  onAuthStateChanged(auth, async (user) => {
    if (state.profileUnsub) { state.profileUnsub(); state.profileUnsub = null; }
    if (state.notifUnsub) { state.notifUnsub(); state.notifUnsub = null; }
    if (state.userNotifsUnsub) { state.userNotifsUnsub(); state.userNotifsUnsub = null; }
    if (state.chatsUnsub) { state.chatsUnsub(); state.chatsUnsub = null; }
    if (state.supportUnsub) { state.supportUnsub(); state.supportUnsub = null; }
    $("support-badge")?.classList.add("hidden");

    state.user = user || null;
    setupUsageTracking();
    if (user && state.blockNotice?.uid === user.uid) {
      state.blockNotice.signingOut = false;
    } else if (user && state.blockNotice?.uid !== user.uid) {
      state.blockNotice = null;
    }
    state.profile = null;
    state.sellers.clear();
    state.myLikes = new Set();
    state.route = parseHash();
    state.signingIn = false;

    if (!user) dropPush().catch(() => {});
    if (user) {
      console.log("[DAMAN] User signed in:", user.email, user.uid);
      try {
        await ensureUserRecord(user);
        subscribeProfile(user.uid);
        subscribeUserBadges(user.uid);
        autoPush(api);
      } catch (e) {
        console.error("[DAMAN] profile init failed:", e);
        alertErr(e.message || "تعذر تحميل الملف الشخصي");
      }
    }
    updateHeaderBalance();
    updateAuthHeader();
    render();
  });
}

boot();

/* ═══ شريط VIP: سحب باليد + حركة تلقائية ═══ */
(() => {
  let pos = null, last = 0, hold = 0, down = false;
  const parts = () => { const vp = document.querySelector(".vip-viewport"), tr = vp?.firstElementChild; return tr && !tr.classList.contains("single") ? { vp, half: tr.scrollWidth / 2 } : null; };
  const start = (e) => {
    const p = e.target.closest?.(".vip-viewport") && parts();
    if (!p) return;
    down = true; pos = null;
    if (p.vp.scrollLeft < p.half / 2) p.vp.scrollLeft += p.half;
    else if (p.vp.scrollLeft > p.half * 1.5) p.vp.scrollLeft -= p.half;
  };
  const end = () => { if (down) { down = false; hold = performance.now() + 2500; } };
  document.addEventListener("touchstart", start, { passive: true });
  document.addEventListener("touchend", end, { passive: true });
  document.addEventListener("touchcancel", end, { passive: true });
  const tick = (now) => {
    const dt = Math.min(now - last, 50); last = now;
    const p = parts();
    if (p && p.half > 0 && !down && now > hold && localStorage.getItem("vipAuto") !== "0") {
      if (pos === null) pos = p.vp.scrollLeft;
      pos = (pos + dt * 0.04) % p.half;
      p.vp.scrollLeft = pos;
    } else pos = null;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
})();

/* ═══ الصور الخاصة: لا يفكها إلا صاحب الملف أو المالك محلياً ═══ */
const privCache = new Map();
async function resolvePrivateChatImage(ref) {
  const passphrase = await getPrivateMediaPassphrase();
  try {
    const blob = await downloadAndDecryptPrivateFile(api, state.user.uid, passphrase, ref);
    return privateFileAsDataUrl(blob);
  } catch (error) {
    clearPrivateMediaPassphrase();
    throw error;
  }
}
new MutationObserver(() => document.querySelectorAll('img[src^="private:"]').forEach((img) => {
  const ref = img.getAttribute("src");
  if (img.dataset.privateResolved === ref || img.dataset.privateLoading === ref) return;
  img.dataset.privateLoading = ref;
  img.removeAttribute("src");
  if (!privCache.has(ref)) privCache.set(ref, resolvePrivateChatImage(ref).catch((e) => { privCache.delete(ref); throw e; }));
  privCache.get(ref).then((url) => { if (img.dataset.privateLoading === ref) { img.src = url; img.dataset.privateResolved = ref; } }).catch(() => { img.alt = "صورة مشفرة: لا تملك مفتاح فك تشفيرها أو تعذر فتحها"; }).finally(() => { delete img.dataset.privateLoading; });
})).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["src"] });
