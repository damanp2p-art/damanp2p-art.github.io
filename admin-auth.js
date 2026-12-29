/* DAMAN P2P • Admin Auth & Bootstrap v1.7.1
   يتحقق من الدور من Firebase `admins/{uid}` قبل عرض أي شيء.
   v1.6.4: disabled check + role-scoped badges + cleanup on logout.
*/

import {
  auth, state, $, esc, toast, alertErr, roleLabel,
  initThemeToggle, parseHash, navigate, clearLiveAlerts, setupLiveAlerts,
  ask, checkHealth, R, canFinance, api
} from "./admin-utils.js?v=2.2.6";
import {
  GoogleAuthProvider, signInWithPopup, signInWithRedirect,
  onAuthStateChanged, signOut
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { get, onValue } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

/* ═══ التبويبات المتاحة لكل دور ═══ */
const ALL_TABS = [
  ["dash",        "الرئيسية",       "fa-house"],
  ["analytics",   "التحليلات",      "fa-chart-line"],
  ["users",       "المستخدمون",     "fa-users"],
  ["kyc",         "التوثيق",        "fa-id-card-clip"],
  ["posts",       "الإعلانات",      "fa-rectangle-list"],
  ["deals",       "الصفقات",        "fa-handshake"],
  ["disputes",    "النزاعات",       "fa-scale-balanced"],
  ["deposits",    "الإيداعات",      "fa-wallet"],
  ["withdrawals", "السحوبات",       "fa-money-bill-transfer"],
  ["reports",     "التقارير",       "fa-flag"],
  ["chats",       "الدردشات",       "fa-comments"],
  ["notify",      "الإشعارات",      "fa-bell"],
  ["support_chats", "الدعم المباشر", "fa-headset"],
  ["support_requests", "طلبات المحظورين", "fa-life-ring"],
  ["referrals",   "الإحالات",       "fa-gift"],
  ["payment",     "طرق الدفع",      "fa-credit-card"],
  ["promos",      "الكوبونات",      "fa-ticket"],
  ["settings",    "الإعدادات",      "fa-gear"],
  ["logs",        "سجل التدقيق",    "fa-clipboard-list"],
  ["kill_switches", "مفاتيح الطوارئ", "fa-triangle-exclamation"]
];

function getTabsForRole(role) {
  if (!role) return [];
  if (role === "owner" || role === "super_admin") return ALL_TABS;
  if (role === "accountant")
    return ALL_TABS.filter(t => ["dash", "deposits", "withdrawals"].includes(t[0]));
  if (role === "support")
    return ALL_TABS.filter(t => ["dash", "support_chats", "users", "chats", "disputes", "reports"].includes(t[0]));
  return ALL_TABS.slice(0, 1);
}

/* ═══ Sign-in ═══ */
async function signInAdmin() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  try {
    await signInWithPopup(auth, provider);
  } catch (e) {
    if (e.code === "auth/popup-blocked") {
      try { await signInWithRedirect(auth, provider); }
      catch (e2) { alertErr(e2); }
    } else if (e.code !== "auth/popup-closed-by-user" && e.code !== "auth/cancelled-popup-request") {
      alertErr(e);
    }
  }
}

/* ═══ Show auth screen — v1.6.4: cleanup timers ═══ */
function showAuthScreen() {
  cleanupAdminSession();
  if ($("panel-root")) $("panel-root").innerHTML = "";
  $("auth-screen")?.classList.remove("hidden");
  $("panel-root")?.classList.add("hidden");
  $("chat-root").innerHTML = "";
  $("tabs-inner").innerHTML = "";
  $("adm-email").textContent = "—";
  $("adm-role").textContent = "—";
  $("adm-avatar").textContent = "?";
  $("tabs").classList.remove("has-tabs");
}

/* ═══ Show forbidden screen ═══ */
function showForbidden(msg = "هذا الحساب ليس مشرفاً معتمداً.") {
  showAuthScreen();
  $("tabs").classList.remove("has-tabs");
  $("auth-screen")?.classList.add("hidden");
  $("panel-root")?.classList.remove("hidden");
  $("panel-root").innerHTML = `
    <div class="empty-state" style="margin-top:60px">
      <i class="fa-solid fa-ban"></i>
      <h3>لا تملك صلاحية</h3>
      <p>${esc(msg)}</p>
      <button class="btn btn-ghost" style="margin-top:16px" id="btn-forbidden-out">
        <i class="fa-solid fa-right-from-bracket"></i> تسجيل الخروج
      </button>
    </div>`;
  $("btn-forbidden-out")?.addEventListener("click", () => signOut(auth));
}

/* ═══ موارد جلسة المشرف وتنظيفها المركزي ═══ */
let sessionEpoch = 0;     // يتغير مع كل تنظيف، فتُهمل النتائج المتأخرة
let sessionCleanups = []; // إلغاء اشتراكات ومستمعات ومؤقتات الجلسة الحالية

const track = (fn) => { if (typeof fn === "function") sessionCleanups.push(fn); };
function listen(target, type, handler, options) {
  target.addEventListener(type, handler, options);
  track(() => target.removeEventListener(type, handler, options));
}
const safely = (fn) => { try { fn?.(); } catch (e) { console.warn("[cleanup]", e); } };

function cleanupAdminSession() {
  sessionEpoch++;
  const pending = sessionCleanups;
  sessionCleanups = [];
  pending.forEach(safely);
  [clearLiveAlerts, window.__damanChatCleanup, window.__damanSupportCleanup,
   window.__damanClearSelection, window.__adminClearPrivateCache, window.__adminClearSearch].forEach(safely);

  // بيانات الجلسة السابقة في الذاكرة وعلى الشاشة
  Object.values(state.charts || {}).forEach((c) => safely(() => c?.destroy()));
  Object.assign(state, {
    admin: null, supportUnread: 0, settings: {}, data: {}, filters: {}, pageState: {},
    charts: { deals: null, revenue: null }, chatCtx: { chatId: null, userId: null, postId: null }
  });
  safely(() => window.Swal?.close());
  document.querySelectorAll?.("[data-adm-viewer]").forEach((el) => el.remove());
  $("gsearch")?.classList.add("hidden");
  if ($("gsearch-input")) $("gsearch-input").value = "";
  if ($("gsearch-results")) $("gsearch-results").innerHTML = "";
}

/* ═══ Render current view ═══ */
async function renderCurrentView() {
  if (!state.admin) return;
  const epoch = sessionEpoch;
  const { name, param } = parseHash();
  const tabs = getTabsForRole(state.admin?.role);
  const allowed = tabs.some(([k]) => k === name) || (name === "chat" && tabs.some(([k]) => k === "chats"));
  if (!allowed) return navigate("dash");

  if (state.view !== name) window.__adminClearSelection?.();

  if (name === "chat") {
    state.view = name;
    $("panel-root").classList.add("hidden");
    if (typeof window.__damanOpenChat === "function") await window.__damanOpenChat(param);
    return;
  }

  if (typeof window.__damanChatCleanup === "function") window.__damanChatCleanup();
  window.__damanSupportCleanup?.();
  $("chat-root").innerHTML = "";
  $("tabs").classList.add("has-tabs");
  $("panel-root").classList.remove("hidden");
  state.view = name;

  const renderTab = ([k, l, icon]) => {
    let badge = "";
    if (k === "deposits") badge = '<span class="tab-badge" data-badge="deposits"></span>';
    if (k === "withdrawals") badge = '<span class="tab-badge" data-badge="withdrawals"></span>';
    if (k === "kyc") badge = '<span class="tab-badge" data-badge="kyc"></span>';
    if (k === "disputes") badge = '<span class="tab-badge" data-badge="disputes"></span>';
    if (k === "support_chats") {
      const n = state.supportUnread || 0;
      badge = `<span class="tab-badge" data-badge="support_chats" style="display:${n ? "inline-block" : "none"}">${n || ""}</span>`;
    }
    return `<button class="nav-icon ${k === name ? "active" : ""}" onclick="window.__damanNavigate('${k}')">
      <i class="fa-solid ${icon}"></i><span>${l}</span>${badge}
    </button>`;
  };
  $("tabs-inner").innerHTML = `<div class="desktop-tab-list">${tabs.map(renderTab).join("")}</div>`;
  $("tabs-inner").querySelector(".nav-icon.active")?.scrollIntoView({ block: "nearest", inline: "center" });

  $("panel-root").innerHTML = Array(3).fill(`
    <div class="card" style="margin-bottom:8px">
      <div class="skeleton" style="height:14px;width:33%;margin-bottom:8px"></div>
      <div class="skeleton" style="height:28px;width:100%;margin-bottom:6px"></div>
      <div class="skeleton" style="height:14px;width:66%"></div>
    </div>`).join("");

  try {
    if (typeof window.__damanRenderView === "function") {
      const html = await window.__damanRenderView(name, param);
      if (epoch !== sessionEpoch) return; // انتهت الجلسة أثناء الجلب
      $("panel-root").innerHTML = html || "";
    } else {
      $("panel-root").innerHTML = `<div class="empty-state"><p>وحدة العرض لم تُحمّل بعد</p></div>`;
    }
    window.scrollTo({ top: 0, behavior: "instant" });
  } catch (e) {
    if (epoch !== sessionEpoch) return;
    $("panel-root").innerHTML = `<div class="empty-state"><i class="fa-solid fa-triangle-exclamation"></i><h3>تعذر تحميل الصفحة</h3><p>${esc(e.message)}</p></div>`;
    alertErr(e);
  }
}

/* ═══ Update tabs badges — v1.6.4: role-scoped ═══ */
async function updateTabBadges() {
  if (!state.admin) return;
  const epoch = sessionEpoch;
  const role = state.admin.role;
  const isOwner = role === "owner" || role === "super_admin";

  const tasks = [];
  const keys = [];
  if (isOwner || role === "accountant") {
    tasks.push(get(R("deposits")).catch(() => null));
    keys.push("deposits");
    tasks.push(get(R("withdrawals")).catch(() => null));
    keys.push("withdrawals");
  }
  if (isOwner) {
    tasks.push(get(R("user_verifications")).catch(() => null));
    keys.push("kyc");
  }
  if (isOwner || role === "support") {
    tasks.push((canFinance() ? get(R("disputes")) : api("/staff-read", { type: "disputes" }).then((d) => ({ val: () => d.items }))).catch(() => null));
    keys.push("disputes");
  }
  if (!tasks.length) return;

  const results = await Promise.all(tasks);
  if (epoch !== sessionEpoch) return;
  const countPending = (snap) => {
    if (!snap) return 0;
    return Object.values(snap.val() || {}).filter(x => x.status === "pending" || x.status === "open").length;
  };
  const badges = {};
  keys.forEach((k, i) => { badges[k] = countPending(results[i]); });

  Object.entries(badges).forEach(([k, n]) => {
    document.querySelectorAll(`[data-badge="${k}"]`).forEach(el => {
      if (n > 0) { el.textContent = n > 99 ? "+99" : String(n); el.style.display = "inline-block"; }
      else { el.textContent = ""; el.style.display = "none"; }
    });
  });
}

/* ═══ Init after successful admin login — v1.6.4 ═══ */
async function initAdmin(adminInfo) {
  cleanupAdminSession(); // لا تتكرر المستمعات عند إعادة التهيئة
  const epoch = sessionEpoch;
  state.admin = adminInfo;
  state.user = adminInfo.user;

  try {
    $("auth-screen")?.classList.add("hidden");
    $("panel-root")?.classList.remove("hidden");

    $("adm-email").textContent = adminInfo.email;
    $("adm-role").textContent = roleLabel(adminInfo.role);
    $("adm-avatar").textContent = (adminInfo.email || "?").charAt(0).toUpperCase();

    // v1.6.4: attach theme toggle (idempotent — only once)
    if (!window.__themeToggleAttached) {
      initThemeToggle();
      window.__themeToggleAttached = true;
    }

    track(onValue(R("settings"), (s) => { state.settings = s.val() || {}; }));

    // v1.6.4: re-render if on dash so health bar refreshes
    checkHealth().then(() => {
      if (epoch !== sessionEpoch) return;
      const { name } = parseHash();
      if (name === "dash" && typeof window.__damanRender === "function") {
        window.__damanRender();
      }
    });

    setupLiveAlerts();

    updateTabBadges();
    const badgeInterval = setInterval(updateTabBadges, 60000);
    track(() => clearInterval(badgeInterval));

    let idleTimer = null;
    const resetIdle = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        signOut(auth);
        toast("انتهت الجلسة — سجّل الدخول مجدداً", "info");
      }, 30 * 60000);
    };
    track(() => clearTimeout(idleTimer));
    ["mousemove", "keydown", "scroll", "touchstart"].forEach(ev =>
      listen(document, ev, resetIdle, { passive: true, capture: true })
    );
    resetIdle();

    await renderCurrentView();
  } catch (e) {
    if (epoch === sessionEpoch) cleanupAdminSession(); // لا تبقى مستمعات جزئية
    throw e;
  }
}

/* ═══ Public functions for views ═══ */
window.__damanNavigate = (name, param) => {
  const menu = $("more-tabs");
  if (menu) {
    menu.classList.remove("open");
    menu.classList.add("hidden");
  }
  $("tabs-inner")?.querySelector(".mobile-more-toggle")?.setAttribute("aria-expanded", "false");
  navigate(name, param);
};
window.__damanToggleMoreTabs = (button) => {
  const menu = $("more-tabs");
  if (!menu) return;
  menu.classList.remove("hidden");
  const open = menu.classList.toggle("open");
  if (!open) menu.classList.add("hidden");
  button?.setAttribute("aria-expanded", String(open));
};
window.__damanRender = renderCurrentView;
window.__damanUpdateBadges = updateTabBadges;

/* ═══ Global event listeners ═══ */
$("btn-admin-login")?.addEventListener("click", signInAdmin);
$("btn-logout")?.addEventListener("click", async () => {
  if (await ask("تسجيل الخروج؟")) {
    await signOut(auth);
  }
});

window.addEventListener("hashchange", () => {
  if (state.admin) renderCurrentView();
});

/* ═══ Auth state listener — v1.6.4: disabled check ═══ */
let verifySeq = 0;      // لتجاهل نتيجة تحقق قديم
let sessionUid = null;  // المشرف الذي بُنيت له اللوحة في هذه الصفحة

onAuthStateChanged(auth, verifyAdmin);

async function verifyAdmin(user) {
  const seq = ++verifySeq;
  state.admin = null;
  state.user = user || null;
  document.getElementById("adminRetry")?.remove();
  showAuthScreen(); // يخفي اللوحة القديمة وينظف المؤقتات والاشتراكات
  // تبديل الحساب بعد بناء اللوحة: إعادة تحميل لمسح المستمعات والكاش من الذاكرة
  if (sessionUid && sessionUid !== user?.uid) return location.reload();
  if (!user) return;
  try {
    const admin = (await get(R(`admins/${user.uid}`))).val();
    if (seq !== verifySeq) return;
    if (!admin || !admin.role) return showForbidden("هذا الحساب ليس مشرفاً. تواصل مع المالك.");
    if (admin.disabled === true) return showForbidden("هذا الحساب معطّل. تواصل مع المالك.");
    if (!["owner", "super_admin", "accountant", "support"].includes(admin.role)) return showForbidden("دور غير معروف في سجل المشرفين.");
    sessionUid = user.uid;
    await initAdmin({ user, uid: user.uid, email: user.email || "", role: admin.role, isOwner: admin.role === "owner" });
    if (seq !== verifySeq) return;
    const epoch = sessionEpoch;
    Promise.all([import("./push.js?v=2.2.6"), import("./admin-utils.js?v=2.2.6")])
      .then(([p, u]) => { if (epoch === sessionEpoch) track(p.autoPush(u.api)); }).catch(() => {});
  } catch (e) {
    if (seq !== verifySeq) return;
    state.admin = null;
    if (/permission.denied/i.test(`${e?.code} ${e?.message}`)) return showForbidden("لا تملك صلاحية الدخول.");
    showAuthScreen();
    alertErr(e);
    const btn = document.createElement("button");
    btn.id = "adminRetry";
    btn.textContent = "تعذّر التحقق مؤقتاً — إعادة المحاولة";
    btn.style.cssText = "position:fixed;inset-inline:16px;bottom:16px;z-index:99999;padding:14px;border:0;border-radius:12px;background:#8b5cf6;color:#fff;font:inherit";
    btn.onclick = () => (sessionUid ? location.reload() : verifyAdmin(auth.currentUser));
    document.body.appendChild(btn);
  }
}

/* ═══ Boot ═══ */
(function boot() {
  if (localStorage.getItem("daman-admin-theme") === "dark" ||
      (!("daman-admin-theme" in localStorage) && window.matchMedia?.("(prefers-color-scheme: dark)").matches)) {
    document.documentElement.classList.add("dark");
  }
  showAuthScreen();
})();
