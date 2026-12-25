/* DAMAN P2P • Admin Auth & Bootstrap v1.6.4
   يتحقق من الدور من Firebase `admins/{uid}` قبل عرض أي شيء.
   v1.6.4: disabled check + role-scoped badges + cleanup on logout.
*/

import {
  auth, state, $, esc, toast, alertErr, roleLabel,
  initThemeToggle, parseHash, navigate, clearLiveAlerts, setupLiveAlerts,
  ask, checkHealth, R
} from "./admin-utils.js";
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
  ["support_requests", "طلبات الدعم", "fa-life-ring"],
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
    return ALL_TABS.filter(t => ["dash", "users", "chats", "disputes", "reports"].includes(t[0]));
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
  $("auth-screen")?.classList.remove("hidden");
  $("panel-root")?.classList.add("hidden");
  $("chat-root").innerHTML = "";
  $("tabs-inner").innerHTML = "";
  $("adm-email").textContent = "—";
  $("adm-role").textContent = "—";
  $("adm-avatar").textContent = "?";
  $("tabs").classList.remove("has-tabs");
  clearLiveAlerts();
  if (window.__adminBadgeInterval) {
    clearInterval(window.__adminBadgeInterval);
    window.__adminBadgeInterval = null;
  }
  if (window.__adminIdleTimer) {
    clearTimeout(window.__adminIdleTimer);
    window.__adminIdleTimer = null;
  }
}

/* ═══ Show forbidden screen ═══ */
function showForbidden(msg = "هذا الحساب ليس مشرفاً معتمداً.") {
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

/* ═══ Render current view ═══ */
async function renderCurrentView() {
  const { name, param } = parseHash();
  const tabs = getTabsForRole(state.admin?.role);
  const allowed = tabs.some(([k]) => k === name) || (name === "chat" && tabs.some(([k]) => k === "chats"));
  if (!allowed) return navigate("dash");

  if (name === "chat") {
    $("panel-root").classList.add("hidden");
    if (typeof window.__damanOpenChat === "function") await window.__damanOpenChat(param);
    return;
  }

  if (typeof window.__damanChatCleanup === "function") window.__damanChatCleanup();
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
    return `<button class="nav-icon ${k === name ? "active" : ""}" onclick="window.__damanNavigate('${k}')">
      <i class="fa-solid ${icon}"></i><span>${l}</span>${badge}
    </button>`;
  };
  const primaryKeys = ["dash", "users", "posts", "deals", "chats"];
  const primaryTabs = primaryKeys.map(key => tabs.find(([k]) => k === key)).filter(Boolean);
  const extraTabs = tabs.filter(([key]) => !primaryKeys.includes(key));
  const moreTab = extraTabs.length ? `<button class="nav-icon mobile-more-toggle" type="button" aria-expanded="false" aria-controls="more-tabs" onclick="window.__damanToggleMoreTabs(this)"><i class="fa-solid fa-ellipsis"></i><span>المزيد</span></button>` : "";
  const extraMarkup = extraTabs.length
    ? `<div id="more-tabs" class="more-tabs hidden" role="menu">${extraTabs.map(([k, l, icon]) => `<button class="nav-icon ${k === name ? "active" : ""}" role="menuitem" onclick="window.__damanNavigate('${k}')"><i class="fa-solid ${icon}"></i><span>${l}</span></button>`).join("")}</div>`
    : "";
  $("tabs-inner").innerHTML = `<div class="desktop-tab-list">${tabs.map(renderTab).join("")}</div><div class="mobile-tab-list">${primaryTabs.map(renderTab).join("")}${moreTab}</div>${extraMarkup}`;

  $("panel-root").innerHTML = Array(3).fill(`
    <div class="card" style="margin-bottom:8px">
      <div class="skeleton" style="height:14px;width:33%;margin-bottom:8px"></div>
      <div class="skeleton" style="height:28px;width:100%;margin-bottom:6px"></div>
      <div class="skeleton" style="height:14px;width:66%"></div>
    </div>`).join("");

  try {
    if (typeof window.__damanRenderView === "function") {
      const html = await window.__damanRenderView(name, param);
      $("panel-root").innerHTML = html || "";
    } else {
      $("panel-root").innerHTML = `<div class="empty-state"><p>وحدة العرض لم تُحمّل بعد</p></div>`;
    }
    window.scrollTo({ top: 0, behavior: "instant" });
  } catch (e) {
    $("panel-root").innerHTML = `<div class="empty-state"><i class="fa-solid fa-triangle-exclamation"></i><h3>تعذر تحميل الصفحة</h3><p>${esc(e.message)}</p></div>`;
    alertErr(e);
  }
}

/* ═══ Update tabs badges — v1.6.4: role-scoped ═══ */
async function updateTabBadges() {
  if (!state.admin) return;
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
    tasks.push(get(R("disputes")).catch(() => null));
    keys.push("disputes");
  }
  if (!tasks.length) return;

  const results = await Promise.all(tasks);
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
  state.admin = adminInfo;
  state.user = adminInfo.user;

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

  onValue(R("settings"), (s) => { state.settings = s.val() || {}; });

  // v1.6.4: re-render if on dash so health bar refreshes
  checkHealth().then(() => {
    const { name } = parseHash();
    if (name === "dash" && typeof window.__damanRender === "function") {
      window.__damanRender();
    }
  });

  clearLiveAlerts();
  setupLiveAlerts();

  // v1.6.4: store interval globally so we can clear on logout
  if (window.__adminBadgeInterval) clearInterval(window.__adminBadgeInterval);
  updateTabBadges();
  window.__adminBadgeInterval = setInterval(updateTabBadges, 60000);

  // v1.6.4: store idle timer globally
  if (window.__adminIdleTimer) clearTimeout(window.__adminIdleTimer);
  const resetIdle = () => {
    if (window.__adminIdleTimer) clearTimeout(window.__adminIdleTimer);
    window.__adminIdleTimer = setTimeout(() => {
      signOut(auth);
      toast("انتهت الجلسة — سجّل الدخول مجدداً", "info");
    }, 30 * 60000);
  };
  ["mousemove", "keydown", "scroll", "touchstart"].forEach(ev =>
    document.addEventListener(ev, resetIdle, { passive: true, capture: true })
  );
  resetIdle();

  await renderCurrentView();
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
onAuthStateChanged(auth, async (user) => {
  if (!user) {
    state.user = null;
    state.admin = null;
    showAuthScreen();
    return;
  }
  state.user = user;
  try {
    const adminSnap = await get(R(`admins/${user.uid}`));
    const admin = adminSnap.val();
    if (!admin || !admin.role) {
      return showForbidden("هذا الحساب ليس مشرفاً. تواصل مع المالك.");
    }
    if (admin.disabled === true) {
      return showForbidden("هذا الحساب معطّل. تواصل مع المالك.");
    }
    if (!["owner", "super_admin", "accountant", "support"].includes(admin.role)) {
      return showForbidden("دور غير معروف في سجل المشرفين.");
    }
    await initAdmin({
      user,
      uid: user.uid,
      email: user.email || "",
      role: admin.role,
      isOwner: admin.role === "owner"
    });
  } catch (e) {
    alertErr(e);
    await signOut(auth);
  }
});

/* ═══ Boot ═══ */
(function boot() {
  if (localStorage.getItem("daman-admin-theme") === "dark" ||
      (!("daman-admin-theme" in localStorage) && window.matchMedia?.("(prefers-color-scheme: dark)").matches)) {
    document.documentElement.classList.add("dark");
  }
  showAuthScreen();
})();
