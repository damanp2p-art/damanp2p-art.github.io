/* DAMAN P2P • Admin Utils v1.7.1
   Shared state, API, helpers — imported by auth/views/advanced.
   v1.6.4: role-scoped live alerts + initThemeToggle guard.
*/

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getDatabase, ref, get, onValue, query, limitToLast, orderByChild, equalTo, onChildAdded } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

/* ═══ Firebase Config ═══ */
export const FIREBASE_CONFIG = {
  apiKey: "AIzaSyCmhd2_F0YPz5gMhaUo59iz16WBKwlXm58",
  authDomain: "daman-a1471.firebaseapp.com",
  databaseURL: "https://daman-a1471-default-rtdb.firebaseio.com",
  projectId: "daman-a1471",
  appId: "1:76821040266:web:c79583aefa663084f6b173"
};
export const WORKER_URL = "https://daman-api.damanp2p.workers.dev";

export const app = initializeApp(FIREBASE_CONFIG);
export const auth = getAuth(app);
export const db = getDatabase(app);
export const R = (p) => ref(db, p);

/* ═══ Global state ═══ */
export const state = {
  user: null,
  admin: null,
  view: "dash",
  filters: {},
  pageState: {},
  data: {},
  selected: { post: new Set(), user: new Set() },
  chatCtx: { chatId: null, userId: null, postId: null },
  charts: { deals: null, revenue: null },
  liveUnsubs: [],
  settings: {},
  health: { fb: false, worker: false }
};

/* ═══ DOM helpers ═══ */
export const $ = (id) => document.getElementById(id);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/* ═══ Escape ═══ */
// قيمة آمنة داخل نص JavaScript في خاصية onclick
export function jsa(s) {
  return String(s ?? "").replace(/[^A-Za-z0-9_-]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
}

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

/* ═══ Formatting ═══ */
export function fmtSDG(n) {
  const v = Number(n) || 0;
  return v.toLocaleString("ar-EG") + " ج";
}
export function timeAgo(t) {
  const d = Math.floor((Date.now() - Number(t || 0)) / 1000);
  if (d < 60) return "الآن";
  if (d < 3600) return Math.floor(d / 60) + " د";
  if (d < 86400) return Math.floor(d / 3600) + " س";
  return Math.floor(d / 86400) + " ي";
}
export function fmtDate(t) {
  try { return new Date(Number(t)).toLocaleString("ar-EG", { dateStyle: "short", timeStyle: "short" }); }
  catch { return "—"; }
}
export function shortId(s) { return String(s || "").slice(0, 8); }

/* ═══ Toast / Alerts ═══ */
export function toast(msg, icon = "success") {
  if (window.Swal) {
    Swal.fire({ toast: true, position: "top-end", icon, title: esc(msg), showConfirmButton: false, timer: 2200, timerProgressBar: true });
  } else {
    const t = $("toast");
    if (t) { t.textContent = msg; t.classList.add("show"); setTimeout(() => t.classList.remove("show"), 2400); }
  }
}
export function alertErr(e) {
  console.error("[DAMAN admin]", e);
  const msg = e && e.message ? e.message : String(e || "خطأ غير معروف");
  if (window.Swal) Swal.fire({ icon: "error", title: "تعذر التنفيذ", text: msg, confirmButtonText: "حسناً" });
  else alert(msg);
}
export async function ask(msg) {
  if (!window.Swal) return window.confirm(msg);
  const r = await Swal.fire({ icon: "question", title: esc(msg), showCancelButton: true, confirmButtonText: "تأكيد", cancelButtonText: "إلغاء" });
  return r.isConfirmed;
}
export async function askInput(title, placeholder = "", type = "text") {
  if (!window.Swal) return null;
  const r = await Swal.fire({ title: esc(title), input: type, inputPlaceholder: placeholder, showCancelButton: true, confirmButtonText: "تأكيد", cancelButtonText: "إلغاء" });
  return r.isConfirmed ? (r.value || null) : null;
}
export function loading(title = "جارٍ التحميل...") {
  if (window.Swal) Swal.fire({ title: esc(title), allowOutsideClick: false, didOpen: () => Swal.showLoading() });
}
export function loadingClose() { if (window.Swal) Swal.close(); }

/* ═══ Worker API ═══ */
export async function api(path, body = {}, { method = "POST", idem = null } = {}) {
  if (!state.user) throw new Error("يجب تسجيل الدخول أولاً");
  const token = await state.user.getIdToken();
  const headers = { "Content-Type": "application/json", "Authorization": "Bearer " + token };
  if (idem) headers["X-Idempotency-Key"] = idem;

  let res;
  try {
    res = await fetch(WORKER_URL + path, {
      method, headers,
      body: method === "GET" ? undefined : JSON.stringify(body)
    });
  } catch {
    throw new Error("تعذر الاتصال بالـWorker — فعّل VPN أو تحقق من الشبكة");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const map = {
      forbidden: "لا تملك صلاحية لهذا الإجراء",
      owner_only: "هذا الإجراء للمالك فقط",
      invalid_uid: "معرّف مستخدم غير صالح",
      invalid_amount: "المبلغ غير صالح",
      insufficient_balance: "الرصيد لا يكفي",
      invalid_reason: "السبب قصير جداً",
      rate_limited: "طلبات كثيرة — انتظر قليلاً",
      user_not_found: "المستخدم غير موجود",
      not_found: "غير موجود",
      deal_not_found: "الصفقة غير موجودة",
      chat_not_found: "الدردشة غير موجودة",
      invalid_state: "حالة الصفقة لا تسمح بهذا الإجراء",
      code_exists: "هذا الكود موجود مسبقاً",
      state_conflict: "تعارض — أعد المحاولة"
    };
    throw Object.assign(new Error(map[data.error] || ("خطأ: " + (data.error || res.status))), { code: data.error, status: res.status });
  }
  return data;
}
export const workerPost = api;

/* ═══ Direct read helpers ═══ */
export async function dbGet(path) {
  const m = !canFinance() && /^(users|deals)\/([^/]+)$/.exec(path);
  if (m) return (await api("/staff-read", { type: m[1].slice(0, -1), id: m[2] })).item;
  const s = await get(R(path));
  return s.val();
}
export const canFinance = () => ["owner", "super_admin", "accountant"].includes(state.admin?.role);
export async function dbList(path, limit = 50) {
  if (!canFinance()) {
    if (path === "users" || path === "disputes") return (await api("/staff-read", { type: path, limit })).items.sort((a, b) => (b.createdAt || b.at || 0) - (a.createdAt || a.at || 0));
    if (["deposits", "withdrawals", "deals", "promo_codes"].includes(path)) return [];
  }
  const s = await get(query(R(path), limitToLast(limit)));
  const val = s.val() || {};
  return Object.entries(val)
    .map(([id, o]) => ({ id, ...o }))
    .sort((a, b) => (b.createdAt || b.at || 0) - (a.createdAt || a.at || 0));
}
export async function dbLogs(limit = 60) {
  if (!["owner", "super_admin"].includes(state.admin?.role)) return [];
  const s = await get(query(R("audit_logs"), limitToLast(limit)));
  const val = s.val() || {};
  return Object.entries(val)
    .map(([id, o]) => ({ id, ...o }))
    .sort((a, b) => (b.at || 0) - (a.at || 0));
}

/* ═══ Health check ═══ */
export async function checkHealth() {
  try { await get(R("settings")); state.health.fb = true; } catch { state.health.fb = false; }
  try { const r = await fetch(WORKER_URL + "/health", { headers: { Origin: location.origin } }); state.health.worker = r.ok; } catch { state.health.worker = false; }
  return state.health;
}

/* ═══ Badges ═══ */
export function statusBadge(s) {
  const map = {
    pending:     { cls: "badge-warn",     label: "معلق",    icon: "fa-clock" },
    approved:    { cls: "badge-success",  label: "مقبول",   icon: "fa-check" },
    rejected:    { cls: "badge-danger",   label: "مرفوض",   icon: "fa-xmark" },
    active:      { cls: "badge-success",  label: "نشط",     icon: "fa-check" },
    sold:        { cls: "badge-info",     label: "مباع",    icon: "fa-tag" },
    deleted:     { cls: "badge-danger",   label: "محذوف",   icon: "fa-trash" },
    held:        { cls: "badge-warn",     label: "محجوز",   icon: "fa-lock" },
    delivered:   { cls: "badge-info",     label: "مسلّم",   icon: "fa-box" },
    completed:   { cls: "badge-success",  label: "مكتمل",   icon: "fa-check-double" },
    cancelled:   { cls: "badge-danger",   label: "ملغي",    icon: "fa-ban" },
    refunded:    { cls: "badge-danger",   label: "مسترد",   icon: "fa-rotate-left" },
    disputed:    { cls: "badge-warn",     label: "نزاع",    icon: "fa-triangle-exclamation" },
    open:        { cls: "badge-warn",     label: "مفتوح",   icon: "fa-circle" },
    closed:      { cls: "badge-neutral",  label: "مغلق",    icon: "fa-circle-check" },
    verified:    { cls: "badge-success",  label: "موثق",    icon: "fa-check" },
    processed:   { cls: "badge-success",  label: "معالج",   icon: "fa-check" }
  };
  const c = map[s] || { cls: "badge-neutral", label: s || "—", icon: "fa-circle" };
  return `<span class="badge ${c.cls}"><i class="fa-solid ${c.icon}"></i>${esc(c.label)}</span>`;
}

export function roleLabel(role) {
  return ({ owner: "المالك 👑", super_admin: "مدير عام", accountant: "محاسب", support: "دعم فني" }[role] || "—");
}

/* ═══ Filter bar ═══ */
export function filterBar(view, statuses, { showDate = true, showSearch = true } = {}) {
  const f = state.filters[view] || {};
  const dFrom = f.dFrom || "";
  const dTo = f.dTo || "";
  const filters = statuses.map(([v, l], i) =>
    `<button type="button" class="filter-chip ${(f.st !== undefined ? f.st === v : i === 0) ? "active" : ""}" aria-pressed="${f.st !== undefined ? f.st === v : i === 0}" onclick="setFilter('${view}','st','${v}')">${l}</button>`
  ).join("");
  return `
    <div class="card filter-card">
      <div class="filter-layout">
        <div class="filter-chips" role="group" aria-label="تصفية حسب الحالة">${filters}</div>
        <div class="filter-search-row">
          ${showSearch ? `<div style="position:relative;flex:1;min-width:160px;">
              <i class="fa-solid fa-magnifying-glass" style="position:absolute;right:12px;top:50%;transform:translateY(-50%);color:var(--text-4);font-size:12px;"></i>
              <input placeholder="بحث..." value="${esc(f.q || "")}" oninput="window.__adminDebouncedFilter('${view}','q',this.value)" style="margin:0;padding-right:34px;">
            </div>` : ""}
        </div>
        ${showDate ? `<div class="filter-date-row">
          <span style="color:var(--text-3);font-weight:800;white-space:nowrap;">من:</span>
          <input type="date" value="${dFrom}" onchange="setFilter('${view}','dFrom',this.value)" style="margin:0;padding:6px 8px;font-size:11px;">
          <span style="color:var(--text-3);font-weight:800;white-space:nowrap;">إلى:</span>
          <input type="date" value="${dTo}" onchange="setFilter('${view}','dTo',this.value)" style="margin:0;padding:6px 8px;font-size:11px;">
        </div>` : ""}
      </div>
    </div>`;
}
export function applyDateFilter(list) {
  const f = state.filters[state.view] || {};
  let res = list;
  if (f.dFrom) { const t = new Date(f.dFrom).getTime(); res = res.filter(x => (x.createdAt || x.at || 0) >= t); }
  if (f.dTo) { const to = new Date(f.dTo); to.setHours(23, 59, 59, 999); res = res.filter(x => (x.createdAt || x.at || 0) <= to.getTime()); }
  return res;
}
export function matchQuery(obj, keys) {
  const q = ((state.filters[state.view] || {}).q || "").toLowerCase();
  if (!q) return true;
  return keys.map(k => String(obj[k] ?? "").toLowerCase()).join(" ").includes(q);
}

/* ═══ URL hash navigation ═══ */
export function parseHash() {
  const h = (location.hash || "#dash").replace(/^#/, "");
  const [name, ...rest] = h.split("/");
  return { name: name || "dash", param: rest.join("/") || null };
}
export function navigate(name, param = null) {
  const hash = param ? `#${name}/${param}` : `#${name}`;
  if (location.hash !== hash) location.hash = hash;
  else if (typeof window.__damanRender === "function") window.__damanRender();
}

/* ═══ Bulk selection ═══ */
export function toggleSelect(type, id) {
  const set = state.selected[type];
  if (set.has(id)) set.delete(id); else set.add(id);
  updateBulkBar(type);
}
export function clearSelection() {
  state.selected.post.clear();
  state.selected.user.clear();
  const bar = $("bulk-bar");
  if (bar) bar.classList.remove("show");
}
export function updateBulkBar(type) {
  const set = state.selected[type];
  const bar = $("bulk-bar");
  if (!bar) return;
  if (set.size > 0) {
    $("bulk-count").textContent = `${set.size} عنصر محدد`;
    if (type === "post") {
      $("bulk-actions").innerHTML = `
        <button class="bulk-btn danger" onclick="window.__adminBulkPosts('reject')"><i class="fa-solid fa-xmark"></i> رفض المحدد</button>
        <button class="bulk-btn" onclick="window.__adminBulkPosts('approve')"><i class="fa-solid fa-check"></i> قبول المحدد</button>
        <button class="bulk-btn" onclick="window.__adminClearSelection()"><i class="fa-solid fa-times"></i> إلغاء</button>`;
    } else {
      $("bulk-actions").innerHTML = `
        <button class="bulk-btn danger" onclick="window.__adminBulkUsers('ban')"><i class="fa-solid fa-ban"></i> حظر المحدد</button>
        <button class="bulk-btn" onclick="window.__adminBulkUsers('unban')"><i class="fa-solid fa-unlock"></i> رفع الحظر</button>
        <button class="bulk-btn" onclick="window.__adminClearSelection()"><i class="fa-solid fa-times"></i> إلغاء</button>`;
    }
    bar.classList.add("show");
  } else bar.classList.remove("show");
}

/* ═══ Users name cache ═══ */
const nameCache = {};
export async function userName(uid) {
  if (!uid) return "—";
  if (nameCache[uid]) return nameCache[uid];
  try {
    const v = await dbGet(`public_profiles/${uid}/name`);
    nameCache[uid] = v || uid.slice(0, 8);
  } catch { nameCache[uid] = uid.slice(0, 8); }
  return nameCache[uid];
}

/* ═══ Confirm-with-reauth ═══ */
export async function confirmReauth(actionName) {
  const r = await Swal.fire({
    title: "تأكيد هوية مطلوب",
    html: `<div style="text-align:right;direction:rtl">
      <p style="font-size:12px;color:var(--text-3);margin-bottom:8px;">العملية:</p>
      <p style="font-size:13px;font-weight:900;color:var(--success-tx);background:var(--success-bg);padding:10px;border-radius:8px;border:1px solid var(--success-bd);">${esc(actionName)}</p>
    </div>`,
    icon: "warning", showCancelButton: true, confirmButtonText: "تأكيد الهوية", cancelButtonText: "إلغاء"
  });
  if (!r.isConfirmed) return false;
  try {
    await signInWithPopup(auth, new GoogleAuthProvider());
    return true;
  } catch { return false; }
}

/* ═══ Export CSV/Excel ═══ */
export function exportExcel(data, headers, filename) {
  if (!window.XLSX) { alert("مكتبة Excel لم تُحمّل"); return; }
  const rows = [headers.map(h => h.label)];
  data.forEach(row => rows.push(headers.map(h => {
    let v = row[h.key] ?? "";
    if (h.key === "createdAt" || h.key === "at") v = v ? fmtDate(v) : "";
    return v;
  })));
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws["!cols"] = headers.map(() => ({ wch: 22 }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "البيانات");
  XLSX.writeFile(wb, filename + ".xlsx");
}

/* ═══ Theme ═══ */
export function applyThemeIcon() {
  // handled by main page icon; kept minimal
}
export function initThemeToggle() {
  $("btn-theme")?.addEventListener("click", () => {
    const dark = document.documentElement.classList.toggle("dark");
    try { localStorage.setItem("daman-admin-theme", dark ? "dark" : "light"); } catch {}
    if (state.charts.deals) { state.charts.deals.destroy(); state.charts.deals = null; }
    if (state.charts.revenue) { state.charts.revenue.destroy(); state.charts.revenue = null; }
    // v1.6.4: only re-render if admin is logged in
    if (state.admin && typeof window.__damanRender === "function") {
      window.__damanRender();
    }
  });
}

/* ═══ Live data (alerts) — v1.6.4: role-scoped ═══ */
let lastSoundTime = 0;
function playSound(url) {
  const now = Date.now();
  if (now - lastSoundTime < 5000) return;
  lastSoundTime = now;
  const a = new Audio(url);
  a.volume = 0.4;
  a.play().catch(() => {});
}
export function setupLiveAlerts() {
  const role = state.admin?.role;
  const isOwner = role === "owner" || role === "super_admin";

  const playBeep = () => playSound("https://actions.google.com/sounds/v1/alarms/beep_short.ogg");
  const alertNew = (title) => {
    playBeep();
    if (window.Swal) Swal.fire({
      toast: true, position: "top-end", icon: "info",
      title: esc(title), showConfirmButton: false, timer: 4000, timerProgressBar: true
    });
  };
  try {
    if (isOwner || role === "support") {
      let seen = null; /* uid → عدد غير المقروء */
      state.liveUnsubs.push(
        onValue(query(R("support_tickets"), orderByChild("lastAt"), limitToLast(200)), (snap) => {
          const now = {};
          Object.entries(snap.val() || {}).forEach(([id, t]) => { now[id] = Number(t.unreadAdmin || 0); });
          if (seen && Object.keys(now).some((id) => now[id] > (seen[id] || 0))) alertNew("رسالة دعم جديدة");
          seen = now;
          const n = Object.values(now).filter(Boolean).length;
          state.supportUnread = n;
          document.querySelectorAll('[data-badge="support_chats"]').forEach((el) => {
            el.textContent = n || "";
            el.style.display = n ? "inline-block" : "none";
          });
        }, (e) => console.warn("[support]", e.message))
      );
    }
    if (isOwner || role === "accountant") {
      state.liveUnsubs.push(
        !canFinance() ? () => {} : onChildAdded(R("deposits"), (snap) => {
          const v = snap.val();
          if (v && v.status === "pending") alertNew("طلب إيداع جديد");
        })
      );
      state.liveUnsubs.push(
        !canFinance() ? () => {} : onChildAdded(R("withdrawals"), (snap) => {
          const v = snap.val();
          if (v && v.status === "pending") alertNew("طلب سحب جديد");
        })
      );
    }
    if (isOwner || role === "support") {
      state.liveUnsubs.push(
        onChildAdded(R("posts"), (snap) => {
          const v = snap.val();
          if (v && v.status === "pending") alertNew("إعلان جديد بحاجة لمراجعة");
        })
      );
    }
  } catch (e) { console.warn("[alerts]", e); }
}
export function clearLiveAlerts() {
  state.liveUnsubs.forEach(fn => { try { fn(); } catch {} });
  state.liveUnsubs = [];
}

/* ═══ Unified toast on success ═══ */
export function okSuccess(msg = "تم بنجاح") { toast(msg); }
