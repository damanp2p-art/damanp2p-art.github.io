/* DAMAN P2P • Admin Auth & Bootstrap v1.6.3
   يتحقق من الدور من Firebase `admins/{uid}/role` قبل عرض أي شيء.
   كل الإجراءات الحساسة تُنفّذ عبر Worker (وليس من المتصفح).
*/

import {
  auth, state, $, esc, toast, alertErr, roleLabel,
  initThemeToggle, parseHash, navigate, clearLiveAlerts, setupLiveAlerts,
  checkHealth, R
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
  ["payment",     "طرق الدفع",      "fa-credit-card"],
  ["promos",      "الكوبونات",      "fa-ticket"],
  ["settings",    "الإعدادات",      "fa-gear"],
  ["logs",        "السجل",          "fa-clipboard-list"]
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

/* ═══ Show auth screen ═══ */
function showAuthScreen() {
  $("auth-screen")?.classList.remove("hidden");
  $("panel-root")?.classList.add("hidden");
  $("chat-root").innerHTML = "";
  $("tabs-inner").innerHTML = "";
  $("adm-email").textContent = "—";
  $("adm-role").textContent = "—";
  $("adm-avatar").textContent = "?";
  clearLiveAlerts();
}

/* ═══ Show forbidden screen ═══ */
function showForbidden(msg = "هذا الحساب ليس مشرفاً معتمداً.") {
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

  // Special case: chat view
  if (name === "chat") {
    $("panel-root").classList.add("hidden");
    if (typeof window.__damanOpenChat === "function") await window.__damanOpenChat(param);
    return;
  }

  // Back to panel
  $("chat-root").innerHTML = "";
  $("panel-root").classList.remove("hidden");
  state.view = name;

  // update tabs bar
  const tabsHtml = tabs.map(([k, l, icon]) => {
    let badge = "";
    if (k === "deposits") badge = '<span class="tab-badge" data-badge="deposits"></span>';
    if (k === "withdrawals") badge = '<span class="tab-badge" data-badge="withdrawals"></span>';
    if (k === "kyc") badge = '<span class="tab-badge" data-badge="kyc"></span>';
    if (k === "disputes") badge = '<span class="tab-badge" data-badge="disputes"></span>';
    return `<button class="nav-icon ${k === name ? "active" : ""}" onclick="window.__damanNavigate('${k}')">
      <i class="fa-solid ${icon}"></i><span>${l}</span>${badge}
    </button>`;
  }).join("");
  $("tabs-inner").innerHTML = tabsHtml;

  // loading skeleton
  $("panel-root").innerHTML = Array(3).fill(`
    <div class="card" style="margin-bottom:8px">
      <div class="skeleton" style="height:14px;width:33%;margin-bottom:8px"></div>
      <div class="skeleton" style="height:28px;width:100%;margin-bottom:6px"></div>
      <div class="skeleton" style="height:14px;width:66%"></div>
    </div>`).join("");

  // render view (handled by views/advanced)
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

/* ═══ Update tabs badges ═══ */
async function updateTabBadges() {
  try {
    const [dep, wd, kyc, disp] = await Promise.all([
      get(R("deposits")), get(R("withdrawals")), get(R("user_verifications")), get(R("disputes"))
    ]);
    const countPending = (snap, field = "status") => Object.values(snap.val() || {}).filter(x => x[field] === "pending" || x[field] === "open").length;
    const badges = { deposits: countPending(dep), withdrawals: countPending(wd), kyc: countPending(kyc), disputes: countPending(disp, "status") };
    Object.entries(badges).forEach(([k, n]) => {
      const el = document.querySelector(`[data-badge="${k}"]`);
      if (!el) return;
      if (n > 0) { el.textContent = n > 99 ? "+99" : String(n); el.style.display = "inline-block"; }
      else { el.textContent = ""; el.style.display = "none"; }
    });
  } catch {}
}

/* ═══ Init after successful admin login ═══ */
async function initAdmin(adminInfo) {
  state.admin = adminInfo;
  state.user = adminInfo.user;

  $("auth-screen")?.classList.add("hidden");
  $("panel-root")?.classList.remove("hidden");

  // Fill header
  $("adm-email").textContent = adminInfo.email;
  $("adm-role").textContent = roleLabel(adminInfo.role);
  $("adm-avatar").textContent = (adminInfo.email || "?").charAt(0).toUpperCase();

  // Live settings for maintenance banner
  onValue(R("settings"), (s) => { state.settings = s.val() || {}; });

  // Health check
  checkHealth().then(() => {
    const tab = document.querySelector('[data-badge="health"]');
    // optional: add health icon
  });

  // Live alerts
  clearLiveAlerts();
  setupLiveAlerts();

  // Badges interval
  updateTabBadges();
  setInterval(updateTabBadges, 60000);

  // Idle logout (30 min)
  let idleTimer;
  const resetIdle = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      signOut(auth);
      toast("انتهت الجلسة — سجّل الدخول مجدداً", "info");
    }, 30 * 60000);
  };
  ["mousemove", "keydown", "scroll", "touchstart"].forEach(ev =>
    document.addEventListener(ev, resetIdle, { passive: true, capture: true })
  );
  resetIdle();

  // Render current view
  await renderCurrentView();
}

/* ═══ Public functions for views ═══ */
window.__damanNavigate = (name, param) => navigate(name, param);
window.__damanRender = renderCurrentView;
window.__damanUpdateBadges = updateTabBadges;

/* ═══ Global event listeners ═══ */
$("btn-admin-login")?.addEventListener("click", signInAdmin);
$("btn-logout")?.addEventListener("click", async () => {
  if (await window.__damanConfirm?.("تسجيل الخروج؟")) {
    await signOut(auth);
  } else if (confirm("تسجيل الخروج؟")) {
    await signOut(auth);
  }
});
$("btn-theme")?.addEventListener("click", () => {
  const dark = document.documentElement.classList.toggle("dark");
  try { localStorage.setItem("daman-admin-theme", dark ? "dark" : "light"); } catch {}
  if (typeof window.__damanRender === "function") window.__damanRender();
});

window.addEventListener("hashchange", () => {
  if (state.admin) renderCurrentView();
});

/* ═══ Auth state listener ═══ */
onAuthStateChanged(auth, async (user) => {
  if (!user) {
    state.user = null;
    state.admin = null;
    showAuthScreen();
    return;
  }
  state.user = user;
  // Verify role from DB (read-only)
  try {
    const roleSnap = await get(R(`admins/${user.uid}/role`));
    const role = roleSnap.val();
    if (!role) return showForbidden("هذا الحساب ليس مشرفاً. تواصل مع المالك.");
    if (!["owner", "super_admin", "accountant", "support"].includes(role)) {
      return showForbidden("دور غير معروف في سجل المشرفين.");
    }
    await initAdmin({
      user,
      uid: user.uid,
      email: user.email || "",
      role,
      isOwner: role === "owner"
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
  // Start on auth screen; onAuthStateChanged will take over
  showAuthScreen();
})();
