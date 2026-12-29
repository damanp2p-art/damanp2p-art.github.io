import { api as privateApi, canFinance
} from "./admin-utils.js?v=2.2.6";
import { downloadAndDecryptPrivateFile, privateFileAsDataUrl } from "./private-file-client.js";
/* DAMAN P2P • Admin Views v1.7.1
   التبويبات الأساسية + الإجراءات.
   v1.6.4: static dbLogs import + idempotency keys on all financial calls.
*/

import {
  state, $, esc, jsa, fmtSDG, timeAgo, fmtDate, shortId,
  toast, alertErr, ask, askInput, loading, loadingClose,
  api, dbGet, dbList, statusBadge, roleLabel,
  filterBar, applyDateFilter, matchQuery, userName,
  toggleSelect, updateBulkBar, clearSelection, exportExcel, dbLogs
} from "./admin-utils.js?v=2.2.6";

/* ═══ Idempotency keys (v1.6.4) ═══ */
function idemKey(prefix = "adm") {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

/* ═══ Helpers ═══ */
window.setFilter = (view, key, val) => {
  state.filters[view] = state.filters[view] || {};
  state.filters[view][key] = val;
  state.pageState[view] = 1;
  window.__damanRender();
};
const filterTimers = new Map();
window.__adminDebouncedFilter = (view, key, val) => {
  clearTimeout(filterTimers.get(view));
  const timer = setTimeout(() => window.setFilter(view, key, val), 280);
  filterTimers.set(view, timer);
};
window.__damanClearSelection = () => clearSelection();
window.__adminClearSelection = window.__damanClearSelection;
window.__damanLoadMore = (view) => {
  state.pageState[view] = (state.pageState[view] || 1) + 1;
  window.__damanRender();
};

function paginate(list, view) {
  const page = state.pageState[view] || 1;
  const limit = page * 30;
  return { visible: list.slice(0, limit), hasMore: list.length > limit, limit };
}
function moreBtn(view, total, limit) {
  return total > limit
    ? `<button class="btn btn-ghost" style="width:100%;margin-top:8px" onclick="window.__damanLoadMore('${jsa(view)}')"><i class="fa-solid fa-chevron-down"></i> جلب المزيد</button>`
    : "";
}
function emptyBox(title = "لا توجد بيانات") {
  return `<div class="empty-state"><i class="fa-regular fa-folder-open"></i><p>${esc(title)}</p></div>`;
}
function imgs(photos) {
  return Object.values(photos || {}).filter(x => typeof x === "string" && /^https:\/\//.test(x));
}
function thumbs(arr, selfies = []) {
  if (!arr || !arr.length) return "";
  return `<div style="display:flex;gap:6px;overflow-x:auto;margin:8px 0;padding-bottom:4px" class="hide-scroll" data-selfies="${esc(selfies.join(" "))}">${arr.map(u => `<img src="${esc(u)}" style="width:64px;height:64px;object-fit:cover;border-radius:8px;cursor:pointer;border:1px solid var(--border);flex-shrink:0" onclick="window.__adminZoom('${jsa(u)}')">`).join("")}</div>`;
}
window.__adminZoom = (url) => {
  if (window.Swal) Swal.fire({ imageUrl: url, imageWidth: "100%", showConfirmButton: false, showCloseButton: true, background: "#0a0a0a" });
};

/* ═══ Dashboard ═══ */
async function viewDash() {
  const [users, posts, deposits, withdrawals, deals, disputes, kycList, logs, settings, usageResult] = await Promise.all([
    dbList("users", 200),
    dbList("posts", 200),
    dbList("deposits", 200),
    dbList("withdrawals", 200),
    dbList("deals", 200),
    dbList("disputes", 200),
    state.admin && (state.admin.role === "owner" || state.admin.role === "super_admin")
      ? dbList("user_verifications", 200) : Promise.resolve([]),
    dbLogs(10),
    dbGet("settings") || {},
    state.admin?.role === "owner" ? api("/owner-usage-summary", {}).catch(() => null) : Promise.resolve(null)
  ]);

  const activeUsers = users.filter(u => u.lastSeen && (Date.now() - u.lastSeen < 300000)).length;
  const pendingPosts = posts.filter(p => p.status === "pending").length;
  const pendingDeposits = deposits.filter(d => d.status === "pending").length;
  const pendingWithdrawals = withdrawals.filter(w => w.status === "pending").length;
  const pendingKyc = kycList.filter(k => k.status === "pending").length;
  const openDisputes = disputes.filter(d => d.status === "open").length;
  const activeDeals = deals.filter(d => ["held", "delivered"].includes(d.status)).length;
  const totalBalance = users.reduce((s, u) => s + (Number(u.balance) || 0), 0);
  const heldFunds = deals.filter(d => ["held", "delivered"].includes(d.status)).reduce((s, d) => s + (Number(d.amount) || 0), 0);
  const pendingWithdrawalsTotal = withdrawals.filter(w => w.status === "pending").reduce((s, w) => s + (Number(w.amount) || 0), 0);
  const commissions = deals.filter(d => d.status === "completed").reduce((s, d) => s + (Number(d.commission) || 0), 0);

  const fbOk = !!state.settings;
  const healthRow = `
    <div class="card" style="display:flex;justify-content:space-between;align-items:center;padding:10px 14px;flex-wrap:wrap;gap:8px">
      <div style="display:flex;align-items:center;gap:6px">
        <i class="fa-solid fa-server" style="color:var(--text-3)"></i>
        <span style="font-size:11px;font-weight:800;color:var(--text-2)">حالة النظام</span>
      </div>
      <div style="display:flex;gap:12px;font-size:11px;font-weight:900">
        <span style="color:${fbOk ? "var(--success-tx)" : "var(--danger-tx)"}"><i class="fa-solid ${fbOk ? "fa-circle-check" : "fa-circle-xmark"}"></i> قاعدة البيانات</span>
        <span style="color:${state.health.worker ? "var(--success-tx)" : "var(--danger-tx)"}"><i class="fa-solid ${state.health.worker ? "fa-circle-check" : "fa-circle-xmark"}"></i> الخادم</span>
      </div>
    </div>`;

  const pendingDep = deposits.filter(d => d.status === "pending").slice(0, 3);
  const pendingWd = withdrawals.filter(w => w.status === "pending").slice(0, 3);
  const quickCard = (title, icon, list, kind) => `
    <div class="card" style="margin:0">
      <div class="sec-title" style="font-size:11px"><i class="fa-solid ${icon}"></i> ${title}</div>
      ${list.length === 0 ? `<p style="font-size:11px;color:var(--text-4);text-align:center;padding:6px">لا يوجد</p>`
        : list.map(x => `
          <div class="flex-between" style="padding:7px 0;border-bottom:1px solid var(--border)">
            <div style="font-size:11px;font-weight:800">${esc(x.userName || shortId(x.userId))} <span style="color:var(--${kind === "dep" ? "success" : "danger"}-tx)">(${fmtSDG(x.amount)})</span></div>
            <button class="btn btn-${kind === "dep" ? "success" : "danger"}" style="padding:3px 8px;min-height:26px;font-size:10px" onclick="window.__adminQuick${kind === "dep" ? "ApproveDep" : "ApproveWd"}('${jsa(x.id)}')">${kind === "dep" ? "قبول" : "تحويل"}</button>
          </div>`).join("")}
    </div>`;

  const stats = [
    { l: "المستخدمون", n: users.length, k: "users", icon: "fa-users", bg: "info" },
    { l: "نشطون", n: activeUsers, k: "users", icon: "fa-wifi", bg: "success" },
    { l: "إعلانات معلقة", n: pendingPosts, k: "posts", icon: "fa-rectangle-list", bg: "warn" },
    { l: "إيداعات معلقة", n: pendingDeposits, k: "deposits", icon: "fa-wallet", bg: "warn" },
    { l: "سحوبات معلقة", n: pendingWithdrawals, k: "withdrawals", icon: "fa-money-bill-transfer", bg: "warn" },
    { l: "توثيق معلق", n: pendingKyc, k: "kyc", icon: "fa-id-card-clip", bg: "purple" },
    { l: "نزاعات", n: openDisputes, k: "disputes", icon: "fa-scale-balanced", bg: "danger" },
    { l: "صفقات جارية", n: activeDeals, k: "deals", icon: "fa-handshake", bg: "info" }
  ];

  setTimeout(() => {
    const el = document.getElementById("dashDealsChart");
    if (!el || !window.Chart) return;
    if (state.charts.deals) { try { state.charts.deals.destroy(); } catch {} }
    const isDark = document.documentElement.classList.contains("dark");
    state.charts.deals = new Chart(el, {
      type: "doughnut",
      data: {
        labels: ["مكتملة", "جارية", "ملغاة/مستردة", "نزاع"],
        datasets: [{
          data: [
            deals.filter(d => d.status === "completed").length,
            deals.filter(d => ["held", "delivered"].includes(d.status)).length,
            deals.filter(d => ["cancelled", "refunded"].includes(d.status)).length,
            deals.filter(d => d.status === "disputed").length
          ],
          backgroundColor: ["#10b981", "#f59e0b", "#ef4444", "#8b5cf6"],
          borderWidth: 0
        }]
      },
      options: {
        responsive: true, maintainAspectRatio: false, cutout: "70%",
        plugins: { legend: { position: "bottom", labels: { color: isDark ? "#fafafa" : "#18181b", font: { family: "Tajawal", size: 10 } } } }
      }
    });
  }, 100);

  return `
    ${healthRow}
    <div style="margin-bottom:14px">
      <h1 style="font-size:20px;font-weight:900">لوحة إدارة DAMAN P2P</h1>
      <p style="font-size:11px;color:var(--text-3);font-weight:700;margin-top:2px">${new Date().toLocaleString("ar-EG", { dateStyle: "full", timeStyle: "short" })} · ${esc(Intl.DateTimeFormat().resolvedOptions().timeZone || "توقيت الجهاز")} · ${navigator.onLine ? "متصل" : "غير متصل"}</p>
    </div>

    <div class="stats-grid">
      ${stats.map(s => `
        <div class="stat-card" onclick="window.__damanNavigate('${jsa(s.k)}')">
          <div class="stat-icon" style="background:var(--${s.bg}-bg);border-color:var(--${s.bg}-bd);color:var(--${s.bg}-tx)"><i class="fa-solid ${s.icon}"></i></div>
          <span class="stat-label">${s.l}</span>
          <span class="stat-value">${s.n}</span>
        </div>`).join("")}
    </div>

    ${state.admin?.role === "owner" ? `<div class="card" style="margin:12px 0;border:1px solid var(--info-bd)">
      <div class="sec-title"><i class="fa-solid fa-chart-line"></i> مراقبة استخدام المنصة — المالك فقط</div>
      ${usageResult?.ok ? `<div class="info-grid">
        <div class="info-cell"><span class="info-label">الزيارات المسجلة</span><b class="info-value">${Number(usageResult.summary?.visits || 0).toLocaleString("ar-EG")}</b></div>
        <div class="info-cell"><span class="info-label">مدة الاستخدام المجمعة</span><b class="info-value">${(Number(usageResult.summary?.seconds || 0) / 3600).toFixed(1)} ساعة</b></div>
        <div class="info-cell"><span class="info-label">تقارير التثبيت</span><b class="info-value">${Number(usageResult.summary?.installReports || 0).toLocaleString("ar-EG")}</b></div>
      </div><p class="admin-meta" style="margin-top:8px">أرقام مجمعة من جلسات المستخدمين المسجلين. تقارير التثبيت صادرة من المتصفح وليست إثبات تثبيت فريداً.</p>` : `<p class="admin-meta">تعذر تحميل مؤشرات الاستخدام أو لم تُسجل بيانات بعد.</p>`}
    </div>` : ""}

    ${canFinance() ? `<div class="card" style="background:linear-gradient(135deg,var(--surface),var(--surface-2))">
      <div class="sec-title" style="color:var(--info-tx);border-bottom-color:var(--info-bd)"><i class="fa-solid fa-scale-balanced"></i> السجل المالي</div>
      <div class="info-grid">
        <div class="info-cell" style="background:var(--success-bg);border-color:var(--success-bd)"><span class="info-label" style="color:var(--success-tx)">العمولات</span><b class="info-value" style="color:var(--success-tx);font-size:16px">${fmtSDG(commissions)}</b></div>
        <div class="info-cell" style="background:var(--warn-bg);border-color:var(--warn-bd)"><span class="info-label" style="color:var(--warn-tx)">أموال محجوزة</span><b class="info-value" style="color:var(--warn-tx);font-size:16px">${fmtSDG(heldFunds)}</b></div>
        <div class="info-cell" style="background:var(--danger-bg);border-color:var(--danger-bd)"><span class="info-label" style="color:var(--danger-tx)">سحوبات معلقة</span><b class="info-value" style="color:var(--danger-tx);font-size:16px">${fmtSDG(pendingWithdrawalsTotal)}</b></div>
        <div class="info-cell" style="background:var(--info-bg);border-color:var(--info-bd)"><span class="info-label" style="color:var(--info-tx)">إجمالي أرصدة المستخدمين</span><b class="info-value" style="color:var(--info-tx);font-size:16px">${fmtSDG(totalBalance)}</b></div>
      </div>
    </div>` : ""}

    <div class="grid-2" style="margin-bottom:12px">
      ${quickCard("إيداعات معلقة", "fa-wallet", pendingDep, "dep")}
      ${quickCard("سحوبات معلقة", "fa-money-bill-transfer", pendingWd, "wd")}
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="sec-title"><i class="fa-solid fa-chart-pie"></i> حالة الصفقات</div>
        <div class="chart-container"><canvas id="dashDealsChart"></canvas></div>
      </div>
      <div class="card">
        <div class="sec-title"><i class="fa-solid fa-clock-rotate-left"></i> آخر الإجراءات</div>
        <div style="max-height:200px;overflow-y:auto">
          ${logs.length === 0
            ? `<p style="font-size:11px;color:var(--text-4);text-align:center;padding:8px">لا يوجد</p>`
            : logs.slice(0, 8).map(l => `
              <div style="display:flex;align-items:center;gap:7px;padding:6px 0;border-bottom:1px solid var(--border)">
                <div style="width:22px;height:22px;border-radius:6px;background:var(--neutral-bg);display:flex;align-items:center;justify-content:center;color:var(--text-3);flex-shrink:0"><i class="fa-solid fa-circle-dot" style="font-size:7px"></i></div>
                <div style="flex:1;min-width:0">
                  <p style="font-size:10.5px;font-weight:800;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(l.action || "")}</p>
                  <p style="font-size:9px;color:var(--text-3)">${esc((l.actor || "").split("@")[0] || "—")} · ${timeAgo(l.at)}</p>
                </div>
              </div>`).join("")}
        </div>
      </div>
    </div>`;
}

/* ═══ Users ═══ */
async function viewUsers() {
  const all = await dbList("users", 300);
  const f = state.filters.users || {};
  const status = f.st || "all";
  let filtered = all.filter(u => {
    if (status === "ver" && !u.verified) return false;
    if (status === "unv" && u.verified) return false;
    if (status === "ban" && !u.suspended) return false;
    return matchQuery(u, ["name", "email", "id"]);
  });
  filtered = applyDateFilter(filtered);
  const { visible, hasMore, limit } = paginate(filtered, "users");

  const items = visible.map(u => {
    const isPro = u.isPro && (u.proUntil || 0) > Date.now();
    return `
      <div class="card admin-user-card">
        <input class="admin-user-select" type="checkbox" aria-label="تحديد ${esc(u.name || u.email || u.id)}" onchange="window.__adminToggleSelect('user','${jsa(u.id)}')" ${state.selected.user.has(u.id) ? "checked" : ""}>
        <div class="admin-user-avatar">
          ${u.photo ? `<img src="${esc(u.photo)}" alt="">` : esc((u.name || "?").charAt(0))}
        </div>
        <div class="admin-user-main">
          <div class="admin-user-heading">
            <b class="admin-user-name">${esc(u.name || "بدون اسم")}</b>
            ${u.verified ? `<span class="badge badge-success"><i class="fa-solid fa-circle-check"></i> موثّق</span>` : ""}
            ${u.suspended ? `<span class="badge badge-danger">محظور</span>` : ""}
            ${isPro ? `<span class="badge badge-gold"><i class="fa-solid fa-crown"></i> VIP</span>` : ""}
          </div>
          <span class="admin-user-email" dir="ltr">${esc(u.email || "—")}</span>
          <div class="admin-user-summary">
            ${canFinance() ? `<span><i class="fa-solid fa-wallet"></i> ${fmtSDG(u.balance || 0)}</span>` : ""}
            <span><i class="fa-regular fa-clock"></i> ${u.lastSeen ? timeAgo(u.lastSeen) : "غير متصل"}</span>
          </div>
        </div>
        <button class="btn btn-primary admin-user-manage" onclick="window.__adminUserInfo('${jsa(u.id)}')"><i class="fa-solid fa-sliders"></i> إدارة</button>
      </div>`;
  }).join("");

  return `
    ${filterBar("users", [["all","الكل"],["ver","موثقون"],["unv","غير موثقين"],["ban","محظورون"]], { showDate: false })}
    ${items || emptyBox()}
    ${moreBtn("users", filtered.length, limit)}`;
}

/* ═══ KYC ═══ */
async function viewKyc() {
  const all = await dbList("user_verifications", 200);
  const f = state.filters.kyc || {};
  const status = f.st || "pending";
  let filtered = all.filter(v => status === "all" ? true : v.status === status);
  filtered = filtered.filter(v => matchQuery(v, ["fullName", "idNumberMasked", "job", "address"]));
  const { visible, hasMore, limit } = paginate(filtered, "kyc");

  const items = await Promise.all(visible.map(async v => {
    const fullName = v.fullName || (await userName(v.id));
    const age = (() => {
      if (!v.birthDate) return "";
      const d = new Date(v.birthDate);
      if (isNaN(d)) return "";
      const n = new Date(); let a = n.getFullYear() - d.getFullYear();
      if (n < new Date(n.getFullYear(), d.getMonth(), d.getDate())) a--;
      return a;
    })();
    const idImgs = [];
    if (v.idImages?.front) idImgs.push(["أمامي", v.idImages.front]);
    if (v.idImages?.back) idImgs.push(["خلفي", v.idImages.back]);
    const selfies = v.selfieFrames?.length ? Object.values(v.selfieFrames) : [v.selfieUrl].filter(Boolean);
    selfies.forEach((u, i) => idImgs.push([`سيلفي ${i + 1}`, u]));

    return `
      <div class="card">
        <div class="flex-between" style="border-bottom:1px solid var(--border);padding-bottom:6px;margin-bottom:8px">
          <b style="font-size:12.5px">${esc(fullName || "—")}</b>
          ${statusBadge(v.status)}
        </div>
        <p style="font-size:10px;color:var(--text-3);margin-bottom:8px">${timeAgo(v.createdAt)} · ${esc(v.docType === "passport" ? "جواز سفر" : "بطاقة هوية")}</p>

        <div class="info-grid">
          <div class="info-cell"><span class="info-label">رقم الهوية</span><span class="info-value" dir="ltr">${esc(v.idNumberMasked || "—")}</span></div>
          <div class="info-cell"><span class="info-label">تاريخ الميلاد</span><span class="info-value">${esc(v.birthDate || "—")}${age ? ` (${age} سنة)` : ""}</span></div>
          <div class="info-cell"><span class="info-label">العمل</span><span class="info-value">${esc(v.job || "—")}</span></div>
          <div class="info-cell"><span class="info-label">السكن</span><span class="info-value">${esc(v.address || "—")}</span></div>
        </div>

        ${idImgs.length ? `<div style="margin-top:8px"><span class="info-label">الصور</span>${thumbs(idImgs.map(x => x[1]), selfies)}</div>` : ""}

        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px;border-top:1px solid var(--border);padding-top:8px">
          <button class="btn btn-ghost" onclick="window.__adminUserInfo('${jsa(v.id)}')"><i class="fa-solid fa-user"></i> المستخدم</button>
          ${v.status === "pending"
            ? `<button class="btn btn-success" onclick="window.__adminApproveKyc('${jsa(v.id)}')"><i class="fa-solid fa-check"></i> توثيق</button>
               <button class="btn btn-danger" onclick="window.__adminRejectKyc('${jsa(v.id)}')"><i class="fa-solid fa-xmark"></i> رفض</button>`
            : ""}
        </div>
      </div>`;
  }));

  return `
    ${filterBar("kyc", [["pending","معلقة"],["approved","موثقة"],["rejected","مرفوضة"],["all","الكل"]], { showDate: false })}
    ${items.join("") || emptyBox()}
    ${moreBtn("kyc", filtered.length, limit)}`;
}

/* ═══ Posts ═══ */
async function viewPosts() {
  const all = await dbList("posts", 300);
  const f = state.filters.posts || {};
  const status = f.st || "pending";
  let filtered = all.filter(p => status === "all" ? true : p.status === status);
  filtered = filtered.filter(p => matchQuery(p, ["game", "server", "sellerName", "desc"]));
  const { visible, hasMore, limit } = paginate(filtered, "posts");

  const exportBtn = `<button class="btn btn-ghost" style="width:100%;margin-bottom:10px" onclick="window.__adminExportPosts()"><i class="fa-solid fa-file-excel"></i> تصدير الإعلانات</button>`;

  const items = visible.map(p => {
    const photos = imgs(p.photos);
    return `
      <div class="card">
        <div style="display:flex;align-items:flex-start;gap:8px">
          <input type="checkbox" style="width:20px;height:20px;margin-top:5px;cursor:pointer" onchange="window.__adminToggleSelect('post','${jsa(p.id)}')" ${state.selected.post.has(p.id) ? "checked" : ""}>
          <div style="flex:1;min-width:0">
            <div class="flex-between" style="margin-bottom:6px">
              <div>
                <b style="font-size:12.5px;display:block">${esc(p.game || "—")}</b>
                <span style="font-size:12px;font-weight:900;color:var(--success-tx)">${fmtSDG(p.price || 0)}</span>
              </div>
              ${statusBadge(p.status)}
            </div>
            <p style="font-size:10px;color:var(--text-3);margin-bottom:6px">${esc(p.sellerName || "—")} · ${timeAgo(p.createdAt)}</p>
            ${photos.length ? thumbs(photos) : ""}
            <div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:8px;padding-top:8px;border-top:1px solid var(--border)">
              <button class="btn btn-ghost" onclick="window.__adminPostInfo('${jsa(p.id)}')"><i class="fa-solid fa-eye"></i> تفاصيل</button>
              <button class="btn btn-ghost" onclick="window.__adminUserInfo('${jsa(p.sellerId)}')"><i class="fa-solid fa-user"></i> البائع</button>
              ${p.status === "pending"
                ? `<button class="btn btn-success" onclick="window.__adminPostAction('${jsa(p.id)}','approve')">قبول</button>
                   <button class="btn btn-danger" onclick="window.__adminPostAction('${jsa(p.id)}','reject')">رفض</button>`
                : ""}
              ${p.status === "active"
                ? `<button class="btn btn-ghost" onclick="window.__adminPostAction('${jsa(p.id)}','${jsa(p.featured ? "unfeature" : "feature")}')">${p.featured ? "إلغاء التمييز" : "تمييز"}</button>
                   <button class="btn btn-danger" onclick="window.__adminPostAction('${jsa(p.id)}','reject')">حذف</button>`
                : ""}
            </div>
          </div>
        </div>
      </div>`;
  }).join("");

  return `
    ${filterBar("posts", [["pending","قيد المراجعة"],["active","منشورة"],["sold","مباعة"],["deleted","محذوفة"],["all","الكل"]], { showDate: false })}
    ${exportBtn}
    ${items || emptyBox()}
    ${moreBtn("posts", filtered.length, limit)}`;
}

/* ═══ Deals ═══ */
async function viewDeals() {
  const all = await dbList("deals", 200);
  const f = state.filters.deals || {};
  const status = f.st || "all";
  let filtered = all.filter(d => status === "all" ? true : d.status === status);
  filtered = filtered.filter(d => matchQuery(d, ["id", "buyerId", "sellerId", "postId"]));
  filtered = applyDateFilter(filtered);
  const { visible, hasMore, limit } = paginate(filtered, "deals");

  const items = await Promise.all(visible.map(async d => {
    const [buyerName, sellerName] = await Promise.all([userName(d.buyerId), userName(d.sellerId)]);
    return `
      <div class="card">
        <div class="flex-between" style="border-bottom:1px solid var(--border);padding-bottom:8px;margin-bottom:8px">
          <b style="font-size:14px;color:var(--success-tx)">${fmtSDG(d.amount)}</b>
          ${statusBadge(d.status)}
        </div>
        <div class="info-grid">
          <div class="info-cell"><span class="info-label">المشتري</span><span class="info-value">${esc(buyerName)}</span></div>
          <div class="info-cell"><span class="info-label">البائع</span><span class="info-value">${esc(sellerName)}</span></div>
          <div class="info-cell"><span class="info-label">العمولة</span><span class="info-value">${fmtSDG(d.commission || 0)}</span></div>
          <div class="info-cell"><span class="info-label">التاريخ</span><span class="info-value" style="font-size:10px">${fmtDate(d.createdAt)}</span></div>
        </div>
        <div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:8px">
          ${d.chatId ? `<button class="btn btn-ghost" onclick="window.__damanNavigate('chat','${jsa(d.chatId)}')"><i class="fa-solid fa-comments"></i> دردشة</button>` : ""}
          ${d.postId ? `<button class="btn btn-ghost" onclick="window.__adminPostInfo('${jsa(d.postId)}')"><i class="fa-solid fa-rectangle-list"></i> الإعلان</button>` : ""}
          ${["held", "delivered"].includes(d.status)
            ? `<button class="btn btn-danger" onclick="window.__adminCancelDeal('${jsa(d.id)}')"><i class="fa-solid fa-ban"></i> إلغاء وإرجاع</button>`
            : ""}
        </div>
      </div>`;
  }));

  return `
    ${filterBar("deals", [["all","الكل"],["held","محجوزة"],["delivered","مسلّمة"],["completed","مكتملة"],["disputed","نزاع"],["refunded","مستردة"],["cancelled","ملغاة"]])}
    ${items.join("") || emptyBox()}
    ${moreBtn("deals", filtered.length, limit)}`;
}

/* ═══ Disputes ═══ */
async function viewDisputes() {
  const all = await dbList("disputes", 100);
  const f = state.filters.disputes || {};
  const status = f.st || "open";
  let filtered = all.filter(d => status === "all" ? true : d.status === status);
  filtered = filtered.filter(d => matchQuery(d, ["reason", "raisedByRole"]));
  const { visible, hasMore, limit } = paginate(filtered, "disputes");

  const items = await Promise.all(visible.map(async disp => {
    const [buyerName, sellerName] = await Promise.all([userName(disp.buyerId), userName(disp.sellerId)]);
    const canDecide = state.admin?.role === "owner" || state.admin?.role === "super_admin";
    const evidence = Array.isArray(disp.evidence) ? disp.evidence.filter(u => typeof u === "string" && /^(https:\/\/|private:)/.test(u)) : [];
    return `
      <div class="card">
        <div class="flex-between" style="border-bottom:1px solid var(--border);padding-bottom:8px;margin-bottom:8px">
          <b style="font-size:12.5px">نزاع #${shortId(disp.id)}</b>
          ${statusBadge(disp.status)}
        </div>
        <div class="info-grid">
          <div class="info-cell"><span class="info-label">المشتري</span><span class="info-value">${esc(buyerName)}</span></div>
          <div class="info-cell"><span class="info-label">البائع</span><span class="info-value">${esc(sellerName)}</span></div>
        ${canFinance() ? `<div class="info-cell"><span class="info-label">المبلغ</span><span class="info-value" style="color:var(--danger-tx)">${fmtSDG(disp.amount || 0)}</span></div>` : `<div class="info-cell"><span class="info-label">الصفقة #${esc(shortId(disp.dealId || ""))}</span><span class="info-value">${esc(disp.dealStatus || "—")}</span></div>`}
          <div class="info-cell"><span class="info-label">مقدم النزاع</span><span class="info-value">${disp.raisedByRole === "buyer" ? "المشتري" : disp.raisedByRole === "seller" ? "البائع" : "—"}</span></div>
        </div>
        <div style="background:var(--danger-bg);border:1px solid var(--danger-bd);color:var(--danger-tx);padding:10px;border-radius:8px;font-size:12px;font-weight:700;margin-top:8px">
          <b>السبب:</b> ${esc(disp.reason || "—")}
        </div>
        ${evidence.length ? thumbs(evidence) : ""}
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px">
          ${disp.chatId ? `<button class="btn btn-ghost" onclick="window.__damanNavigate('chat','${jsa(disp.chatId)}')"><i class="fa-solid fa-comments"></i> الدردشة</button>` : ""}
          <button class="btn btn-ghost" onclick="window.__adminUserInfo('${jsa(disp.buyerId)}')"><i class="fa-solid fa-user"></i> المشتري</button>
          <button class="btn btn-ghost" onclick="window.__adminUserInfo('${jsa(disp.sellerId)}')"><i class="fa-solid fa-user"></i> البائع</button>
          ${disp.status === "open" && canDecide ? `
            <button class="btn btn-danger" onclick="window.__adminDecideDispute('${jsa(disp.id)}','refund_buyer')"><i class="fa-solid fa-rotate-left"></i> استرداد للمشتري</button>
            <button class="btn btn-success" onclick="window.__adminDecideDispute('${jsa(disp.id)}','pay_seller')"><i class="fa-solid fa-check"></i> دفع للبائع</button>
          ` : ""}
        </div>
      </div>`;
  }));

  return `
    ${filterBar("disputes", [["open","مفتوحة"],["closed","مغلقة"],["all","الكل"]], { showDate: false })}
    ${items.join("") || emptyBox("لا توجد نزاعات")}
    ${moreBtn("disputes", filtered.length, limit)}`;
}

/* ═══ Deposits ═══ */
async function viewDeposits() {
  const all = await dbList("deposits", 200);
  const f = state.filters.deposits || {};
  const status = f.st || "pending";
  let filtered = all.filter(d => status === "all" ? true : d.status === status);
  filtered = filtered.filter(d => matchQuery(d, ["userName", "methodName", "accountNumber"]));
  filtered = applyDateFilter(filtered);
  const { visible, hasMore, limit } = paginate(filtered, "deposits");

  const items = await Promise.all(visible.map(async d => {
    const uName = d.userName || await userName(d.userId);
    return `
      <div class="card">
        <div class="flex-between" style="margin-bottom:6px">
          <div><b style="font-size:12.5px">${esc(uName)}</b><br><span style="font-size:10px;color:var(--text-3)">${fmtDate(d.createdAt)}</span></div>
          <span style="color:var(--success-tx);font-weight:900;font-size:15px">${fmtSDG(d.amount)}</span>
        </div>
        ${d.methodName ? `<div style="font-size:11px;font-weight:800;margin:4px 0">${esc(d.methodName)} · <span dir="ltr">${esc(d.accountNumber || "")}</span></div>` : ""}
        ${d.receiptUrl ? thumbs([d.receiptUrl]) : ""}
        <div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:8px;border-top:1px solid var(--border);padding-top:8px">
          <button class="btn btn-ghost" onclick="window.__adminUserInfo('${jsa(d.userId)}')"><i class="fa-solid fa-user"></i> المستخدم</button>
          ${d.status === "pending"
            ? `<button class="btn btn-success" onclick="window.__adminApproveDeposit('${jsa(d.id)}')"><i class="fa-solid fa-check"></i> قبول</button>
               <button class="btn btn-danger" onclick="window.__adminRejectDeposit('${jsa(d.id)}')"><i class="fa-solid fa-xmark"></i> رفض</button>`
            : statusBadge(d.status)}
        </div>
      </div>`;
  }));

  return `
    ${filterBar("deposits", [["pending","معلقة"],["approved","مقبولة"],["rejected","مرفوضة"],["all","الكل"]])}
    ${items.join("") || emptyBox()}
    ${moreBtn("deposits", filtered.length, limit)}`;
}

/* ═══ Withdrawals ═══ */
async function viewWithdrawals() {
  const all = await dbList("withdrawals", 200);
  const f = state.filters.withdrawals || {};
  const status = f.st || "pending";
  let filtered = all.filter(w => status === "all" ? true : w.status === status);
  filtered = filtered.filter(w => matchQuery(w, ["userName", "account", "accountName"]));
  filtered = applyDateFilter(filtered);
  const { visible, hasMore, limit } = paginate(filtered, "withdrawals");

  const items = await Promise.all(visible.map(async w => {
    const uName = w.userName || await userName(w.userId);
    return `
      <div class="card">
        <div class="flex-between" style="margin-bottom:6px">
          <div><b style="font-size:12.5px">${esc(uName)}</b><br><span style="font-size:10px;color:var(--text-3)">${fmtDate(w.createdAt)}</span></div>
          <span style="color:var(--danger-tx);font-weight:900;font-size:15px">${fmtSDG(w.amount)}</span>
        </div>
        <div style="background:var(--surface-2);border:1px solid var(--border);border-radius:8px;padding:8px;font-size:11px;margin-bottom:8px">
          <p style="margin:2px 0"><b>الطريقة:</b> ${esc(w.method || "—")}</p>
          <p style="margin:2px 0" dir="ltr"><b>الحساب:</b> ${esc(w.account || "—")}</p>
          <p style="margin:2px 0"><b>الاسم:</b> ${esc(w.accountName || "—")}</p>
          <button class="btn btn-ghost" style="padding:3px 8px;font-size:10px;min-height:24px;margin-top:4px" onclick="window.__adminCopy('${jsa(w.account || "")}')">نسخ الحساب</button>
        </div>
        <div style="display:flex;gap:5px;flex-wrap:wrap">
          <button class="btn btn-ghost" onclick="window.__adminUserInfo('${jsa(w.userId)}')"><i class="fa-solid fa-user"></i> المستخدم</button>
          ${w.status === "pending"
            ? (!w.claim
              ? `<button class="btn btn-success" onclick="window.__adminClaimWithdrawal('${jsa(w.id)}', false)">استلام للتحويل</button>
                 <button class="btn btn-danger" onclick="window.__adminRejectWithdrawal('${jsa(w.id)}')">رفض وإرجاع</button>`
              : w.claim.by === state.user?.uid
              ? `<button class="btn btn-success" onclick="window.__adminApproveWithdrawal('${jsa(w.id)}')"><i class="fa-solid fa-check"></i> تم التحويل</button>
                 <button class="btn btn-danger" onclick="window.__adminRejectWithdrawal('${jsa(w.id)}')"><i class="fa-solid fa-xmark"></i> رفض وإرجاع</button>
                 <button class="btn btn-ghost" onclick="window.__adminClaimWithdrawal('${jsa(w.id)}', true)">فك الحجز</button>`
              : `<span>محجوز لموظف آخر منذ ${esc(new Date(w.claim.at).toLocaleString("ar-EG"))}</span>
                 <button class="btn btn-ghost" onclick="window.__adminClaimWithdrawal('${jsa(w.id)}', true)">فك الحجز (المالك)</button>`)
            : statusBadge(w.status)}
        </div>
      </div>`;
  }));

  return `
    ${filterBar("withdrawals", [["pending","معلقة"],["approved","منفذة"],["rejected","مرفوضة"],["all","الكل"]])}
    ${items.join("") || emptyBox()}
    ${moreBtn("withdrawals", filtered.length, limit)}`;
}

/* ═══ Registry ═══ */
window.__damanViewRegistry = window.__damanViewRegistry || {};
Object.assign(window.__damanViewRegistry, {
  dash: viewDash,
  users: viewUsers,
  kyc: viewKyc,
  posts: viewPosts,
  deals: viewDeals,
  disputes: viewDisputes,
  deposits: viewDeposits,
  withdrawals: viewWithdrawals
});

window.__damanRenderView = async (name, param) => {
  const fn = window.__damanViewRegistry[name];
  if (!fn) return `<div class="empty-state"><p>التبويب "${esc(name)}" غير متوفر</p></div>`;
  return await fn(param);
};

/* ═══ Action handlers ═══ */
window.__adminToggleSelect = (type, id) => toggleSelect(type, id);
window.__adminCopy = (t) => { navigator.clipboard?.writeText(t).then(() => toast("تم النسخ")).catch(() => {}); };

/* Bulk actions */
window.__adminBulkPosts = async (action) => {
  const ids = [...state.selected.post];
  if (!ids.length) return;
  if (!await ask(`تأكيد ${action === "approve" ? "قبول" : "رفض"} ${ids.length} إعلان؟`)) return;
  try {
    loading("جارٍ المعالجة...");
    await api("/admin-bulk", { type: "posts", ids, action }, { idem: idemKey("blk_p") });
    loadingClose();
    clearSelection();
    toast("تم بنجاح");
    window.__damanRender();
  } catch (e) { loadingClose(); alertErr(e); }
};
window.__adminBulkUsers = async (action) => {
  const ids = [...state.selected.user];
  if (!ids.length) return;
  let banOptions = {};
  if (action === "ban") {
    if (!window.Swal) return;
    const firstStep = await Swal.fire({
      title: `حظر ${ids.length} مستخدم`,
      html: `<div class="admin-confirm-form" dir="rtl">
        <label>المدة</label>
        <select id="bulk-ban-duration"><option value="1">يوم واحد</option><option value="7">7 أيام</option><option value="30">30 يوماً</option><option value="permanent">دائم</option></select>
        <label>السبب (يظهر للمستخدمين)</label><textarea id="bulk-ban-reason" maxlength="300" placeholder="اكتب سبباً واضحاً"></textarea>
        <div>
          <label class="admin-confirm-check"><input id="bulk-ban-soft-lock" type="checkbox"> حظر الأجهزة (Soft Lock)</label>
          <small class="admin-meta">تطبيق هذا الخيار يعتمد على دعم /admin-bulk في الخادم.</small>
        </div>
      </div>`,
      showCancelButton: true, confirmButtonText: "متابعة", cancelButtonText: "إلغاء",
      preConfirm: () => {
        const reason = document.getElementById("bulk-ban-reason").value.trim();
        if (!reason) { Swal.showValidationMessage("سبب الحظر مطلوب"); return false; }
        return {
          reason,
          days: document.getElementById("bulk-ban-duration").value,
          softLock: document.getElementById("bulk-ban-soft-lock").checked
        };
      }
    });
    if (!firstStep.isConfirmed) return;
    const phrase = `حظر ${ids.length}`;
    const secondStep = await Swal.fire({
      icon: "warning", title: "تأكيد جماعي",
      text: `أدخل العبارة التالية للمتابعة: ${phrase}`,
      input: "text", showCancelButton: true, confirmButtonText: "تأكيد الحظر", cancelButtonText: "رجوع",
      preConfirm: value => {
        if (String(value || "").trim() !== phrase) {
          Swal.showValidationMessage("العبارة غير مطابقة"); return false;
        }
        return true;
      }
    });
    if (!secondStep.isConfirmed) return;
    banOptions = firstStep.value;
  }
  try {
    loading("جارٍ المعالجة...");
    await api("/admin-bulk", { type: "users", ids, action, ...banOptions }, { idem: idemKey("blk_u") });
    loadingClose();
    clearSelection();
    toast("تم بنجاح");
    window.__damanRender();
  } catch (e) { loadingClose(); alertErr(e); }
};

/* Post actions */
window.__adminPostAction = async (postId, action) => {
  if (!await ask(`تأكيد: ${action}؟`)) return;
  try {
    loading("جارٍ التنفيذ...");
    await api("/post-action", { postId, action }, { idem: idemKey("post") });
    loadingClose();
    toast("تم");
    window.__damanRender();
  } catch (e) { loadingClose(); alertErr(e); }
};

/* User actions */
window.__adminToggleBan = async (uid, ban, initialAction = "temporary") => {
  if (ban) {
    if (!window.Swal) return;
    const canDelete = state.admin?.role === "owner";
    const firstStep = await Swal.fire({
      title: "تأكيد إجراء على الحساب",
      html: `<div class="admin-confirm-form" dir="rtl">
        <label>الإجراء</label>
        <select id="restriction-action">
          <option value="temporary" ${initialAction === "temporary" ? "selected" : ""}>حظر مؤقت</option>
          <option value="permanent" ${initialAction === "permanent" ? "selected" : ""}>حظر دائم</option>
          ${canDelete ? `<option value="delete" ${initialAction === "delete" ? "selected" : ""}>حذف الحساب</option>` : ""}
        </select>
        <div id="restriction-duration-wrap"><label>المدة بالأيام</label><input id="restriction-days" type="number" min="1" max="3650" value="1"></div>
        <label>السبب (يظهر للمستخدم)</label><textarea id="restriction-reason" maxlength="300" placeholder="اكتب سبباً واضحاً"></textarea>
        <div id="restriction-soft-lock-wrap">
          <label class="admin-confirm-check"><input id="restriction-soft-lock" type="checkbox"> حظر الجهاز (Soft Lock)</label>
          <small class="admin-meta">تطبيق هذا الخيار يعتمد على دعم /admin-toggle-ban في الخادم.</small>
        </div>
      </div>`,
      showCancelButton: true, confirmButtonText: "متابعة", cancelButtonText: "إلغاء",
      didOpen: () => {
        const action = document.getElementById("restriction-action");
        const duration = document.getElementById("restriction-duration-wrap");
        const softLock = document.getElementById("restriction-soft-lock-wrap");
        const syncOptions = () => {
          duration.hidden = action.value !== "temporary";
          softLock.hidden = action.value === "delete";
        };
        action?.addEventListener("change", syncOptions);
        syncOptions();
      },
      preConfirm: () => {
        const action = document.getElementById("restriction-action").value;
        const reason = document.getElementById("restriction-reason").value.trim();
        const days = document.getElementById("restriction-days").value;
        if (!reason) { Swal.showValidationMessage("سبب الإجراء مطلوب"); return false; }
        if (action === "temporary" && (!Number.isInteger(Number(days)) || Number(days) < 1 || Number(days) > 3650)) {
          Swal.showValidationMessage("أدخل مدة من يوم إلى 3650 يوماً"); return false;
        }
        return { action, reason, days, softLock: document.getElementById("restriction-soft-lock").checked };
      }
    });
    if (!firstStep.isConfirmed) return;
    const confirmationText = uid.slice(-6);
    const secondStep = await Swal.fire({
      icon: "warning",
      title: firstStep.value.action === "delete" ? "حذف نهائي" : "تأكيد الحظر",
      text: `للتأكيد، أدخل آخر 6 أحرف من UID: ${confirmationText}`,
      input: "text", inputAttributes: { autocapitalize: "off", autocomplete: "off" },
      showCancelButton: true, confirmButtonText: "تأكيد الإجراء", cancelButtonText: "رجوع",
      preConfirm: (value) => {
        if (String(value || "").trim() !== confirmationText) {
          Swal.showValidationMessage("رمز التأكيد غير مطابق"); return false;
        }
        return true;
      }
    });
    if (!secondStep.isConfirmed) return;
    try {
      if (firstStep.value.action === "delete") {
        if (!canDelete) return alertErr(new Error("حذف الحساب متاح للمالك فقط"));
        loading("جارٍ الحذف...");
        await api("/admin-delete-account", { targetUid: uid, reason: firstStep.value.reason }, { idem: idemKey("del_acc") });
      } else {
        loading("جارٍ الحظر...");
        await api("/admin-toggle-ban", {
          targetUid: uid, ban: true, reason: firstStep.value.reason,
          days: firstStep.value.action === "permanent" ? "permanent" : firstStep.value.days,
          softLock: firstStep.value.softLock
        }, { idem: idemKey("ban") });
      }
      loadingClose();
      toast(firstStep.value.action === "delete" ? "تم حذف الحساب" : "تم الحظر");
      window.__damanRender();
    } catch (e) { loadingClose(); alertErr(e); }
  } else {
    try {
      loading();
      await api("/admin-toggle-ban", { targetUid: uid, ban: false }, { idem: idemKey("unban") });
      loadingClose();
      toast("تم رفع الحظر");
      window.__damanRender();
    } catch (e) { loadingClose(); alertErr(e); }
  }
};

window.__adminAdjustBalance = async (uid) => {
  const user = await dbGet(`users/${uid}`);
  if (!user) return alertErr(new Error("المستخدم غير موجود"));
  const currentBalance = Number(user.balance) || 0;
  if (!window.Swal) return;
  const opType = await Swal.fire({
    title: "تعديل الرصيد",
    html: `<p style="margin-bottom:10px">الرصيد الحالي: <b>${fmtSDG(currentBalance)}</b></p>`,
    input: "select",
    inputOptions: { add: "إضافة (+)", deduct: "خصم (−)" },
    showCancelButton: true, confirmButtonText: "متابعة", cancelButtonText: "إلغاء"
  });
  if (!opType.isConfirmed) return;
  const amount = await Swal.fire({
    title: opType.value === "add" ? "المبلغ المراد إضافته" : "المبلغ المراد خصمه",
    input: "number", inputAttributes: { min: 1, max: opType.value === "deduct" ? currentBalance : 10000000 },
    showCancelButton: true, confirmButtonText: "متابعة", cancelButtonText: "إلغاء"
  });
  if (!amount.isConfirmed || !amount.value) return;
  let n = Math.abs(Math.round(Number(amount.value)));
  if (!n || n <= 0) return alertErr(new Error("مبلغ غير صالح"));
  if (opType.value === "deduct") n = -n;
  if (currentBalance + n < 0) return alertErr(new Error(`لا يمكن الخصم — الرصيد ${fmtSDG(currentBalance)} فقط`));
  const reason = await Swal.fire({ title: "سبب التعديل", input: "text", inputPlaceholder: "السبب", showCancelButton: true, confirmButtonText: "تنفيذ", cancelButtonText: "إلغاء" });
  if (!reason.isConfirmed || !reason.value) return;
  const sig = `${uid}|${n}|${reason.value.trim()}`, keys = (window.__adjKeys ||= {});
  try {
    loading("جارٍ التعديل...");
    await api("/admin-adjust-balance", { targetUid: uid, amount: n, reason: reason.value.trim() }, { idem: (keys[sig] ||= idemKey("adj")) });
    delete keys[sig];
    loadingClose();
    toast("تم");
    window.__damanRender();
  } catch (e) {
    if (e.status >= 400 && e.status < 500) delete keys[sig]; /* رفض نهائي: المحاولة التالية بمفتاح جديد */
    loadingClose(); alertErr(e);
  }
};

window.__adminSetPro = async (uid, grant) => {
  if (!await ask(grant ? "منح المستخدم VIP؟" : "إلغاء VIP عن المستخدم؟")) return;
  try {
    loading();
    await api("/admin-set-pro", { targetUid: uid, grant, days: grant ? 30 : 0 }, { idem: idemKey("pro") });
    loadingClose();
    toast("تم");
    window.__damanRender();
  } catch (e) { loadingClose(); alertErr(e); }
};

window.__adminSetStrike = async (uid) => {
  const reason = await askInput("سبب التحذير", "السبب");
  if (!reason) return;
  try {
    loading();
    const res = await api("/admin-set-strike", { targetUid: uid, reason }, { idem: idemKey("strike") });
    loadingClose();
    toast(res.suspended ? `تم التحذير (#${res.strikes}) وتم الحظر تلقائياً` : `تم التحذير (#${res.strikes})`);
    window.__damanRender();
  } catch (e) { loadingClose(); alertErr(e); }
};

window.__adminDeleteAccount = async (uid) => {
  if (state.admin?.role !== "owner") return alertErr(new Error("حذف الحساب متاح للمالك فقط"));
  await window.__adminToggleBan(uid, true, "delete");
};

window.__adminSendNote = async (uid) => {
  if (!window.Swal) return;
  const r = await Swal.fire({
    title: "إشعار للمستخدم",
    html: `<input id="n-t" class="swal2-input" placeholder="العنوان" maxlength="100">
           <textarea id="n-b" class="swal2-textarea" placeholder="النص" maxlength="500"></textarea>
           <select id="n-mode" class="swal2-select"><option value="bell">جرس الإشعارات</option><option value="popup">نافذة منبثقة</option></select>
           <select id="n-priority" class="swal2-select"><option value="normal">أولوية عادية</option><option value="high">أولوية عالية</option></select>
           <label class="swal2-label">تاريخ الانتهاء</label><input id="n-expiry" class="swal2-input" type="datetime-local">
           <label class="admin-confirm-check"><input id="n-once" type="checkbox" checked> عرض مرة واحدة لكل مستخدم</label>`,
    showCancelButton: true, confirmButtonText: "إرسال", cancelButtonText: "إلغاء",
    preConfirm: () => {
      const t = document.getElementById("n-t").value.trim();
      const b = document.getElementById("n-b").value.trim();
      if (!t || !b) { Swal.showValidationMessage("مطلوب"); return false; }
      const expiry = document.getElementById("n-expiry").value;
      const expiresAt = expiry ? new Date(expiry).getTime() : null;
      if (expiresAt && (!Number.isFinite(expiresAt) || expiresAt <= Date.now())) {
        Swal.showValidationMessage("تاريخ الانتهاء يجب أن يكون في المستقبل"); return false;
      }
      return {
        t, b,
        mode: document.getElementById("n-mode").value,
        priority: document.getElementById("n-priority").value,
        expiresAt,
        oncePerUser: document.getElementById("n-once").checked
      };
    }
  });
  if (!r.isConfirmed) return;
  try {
    loading("جارٍ الإرسال...");
    const idem = idemKey("note");
    await api("/admin-notify", {
      targetUid: uid, title: r.value.t, body: r.value.b,
      mode: r.value.mode, popup: r.value.mode === "popup",
      priority: r.value.priority, expiresAt: r.value.expiresAt, oncePerUser: r.value.oncePerUser
    }, { idem });
    loadingClose();
    toast("تم الإرسال");
  } catch (e) { loadingClose(); alertErr(e); }
};

/* KYC review */
window.__adminApproveKyc = async (uid) => {
  if (!await ask("توثيق هذا المستخدم؟")) return;
  try {
    loading();
    await api("/kyc-review", { targetUid: uid, action: "approve" }, { idem: idemKey("kyc_ok") });
    loadingClose();
    toast("تم التوثيق");
    window.__damanRender();
  } catch (e) { loadingClose(); alertErr(e); }
};
window.__adminRejectKyc = async (uid) => {
  const reason = await askInput("سبب الرفض", "السبب");
  if (!reason) return;
  try {
    loading();
    await api("/kyc-review", { targetUid: uid, action: "reject", reason }, { idem: idemKey("kyc_no") });
    loadingClose();
    toast("تم الرفض");
    window.__damanRender();
  } catch (e) { loadingClose(); alertErr(e); }
};

/* Deposit review */
window.__adminApproveDeposit = async (id) => {
  if (!await ask("اعتماد هذا الإيداع وإضافة الرصيد؟")) return;
  try {
    loading("جارٍ الاعتماد...");
    await api("/deposit-review", { depositId: id, action: "approve" }, { idem: idemKey("dep_ok") });
    loadingClose();
    toast("تم الاعتماد");
    window.__damanRender();
  } catch (e) { loadingClose(); alertErr(e); }
};
window.__adminRejectDeposit = async (id) => {
  const reason = await askInput("سبب الرفض", "السبب");
  if (!reason) return;
  try {
    loading();
    await api("/deposit-review", { depositId: id, action: "reject", reason }, { idem: idemKey("dep_no") });
    loadingClose();
    toast("تم الرفض");
    window.__damanRender();
  } catch (e) { loadingClose(); alertErr(e); }
};

/* Withdrawal review */
window.__adminClaimWithdrawal = async (id, release) => {
  let reason = "";
  if (release) { reason = await askInput("فك الحجز: تأكد من كشف الحساب أن التحويل لم يتم", "السبب"); if (!reason) return; }
  try {
    loading();
    await api("/withdraw-claim", { withdrawalId: id, release, reason });
    loadingClose();
    window.__damanRender();
  } catch (e) { loadingClose(); alertErr(e); }
};
window.__adminApproveWithdrawal = async (id) => {
  if (!await ask("تأكيد أنك حوّلت المبلغ؟")) return;
  try {
    loading();
    await api("/withdraw-review", { withdrawalId: id, action: "approve" }, { idem: idemKey("wd_ok") });
    loadingClose();
    toast("تم");
    window.__damanRender();
  } catch (e) { loadingClose(); alertErr(e); }
};
window.__adminRejectWithdrawal = async (id) => {
  const reason = await askInput("سبب الرفض", "السبب");
  if (!reason) return;
  try {
    loading();
    await api("/withdraw-review", { withdrawalId: id, action: "reject", reason }, { idem: idemKey("wd_no") });
    loadingClose();
    toast("تم الرفض والإرجاع");
    window.__damanRender();
  } catch (e) { loadingClose(); alertErr(e); }
};

/* Dispute decision */
window.__adminDecideDispute = async (disputeId, decision) => {
  if (!await ask(`تأكيد القرار: ${decision === "refund_buyer" ? "استرداد للمشتري" : "دفع للبائع"}؟`)) return;
  try {
    loading();
    await api("/dispute-decide", { disputeId, decision }, { idem: idemKey("disp") });
    loadingClose();
    toast("تم");
    window.__damanRender();
  } catch (e) { loadingClose(); alertErr(e); }
};

/* Deal cancel */
window.__adminCancelDeal = async (dealId) => {
  const reason = await askInput("سبب الإلغاء (اختياري)", "");
  if (!await ask("إلغاء الصفقة وإرجاع المبلغ للمشتري؟")) return;
  try {
    loading();
    await api("/admin-cancel-deal", { dealId, reason }, { idem: idemKey("cnl") });
    loadingClose();
    toast("تم الإلغاء والإرجاع");
    window.__damanRender();
  } catch (e) { loadingClose(); alertErr(e); }
};

/* Quick approvals */
window.__adminQuickApproveDep = (id) => window.__adminApproveDeposit(id);
window.__adminQuickApproveWd = (id) => window.__adminApproveWithdrawal(id);

/* Export posts */
window.__adminExportPosts = async () => {
  const all = await dbList("posts", 500);
  exportExcel(all,
    [{ key: "id", label: "ID" }, { key: "game", label: "اللعبة" }, { key: "server", label: "السيرفر" },
     { key: "sellerName", label: "البائع" }, { key: "price", label: "السعر" }, { key: "status", label: "الحالة" },
     { key: "createdAt", label: "التاريخ" }],
    "daman-posts-" + new Date().toISOString().slice(0, 10));
};

/* ═══ User Info Modal ═══ */
window.__adminSheetAction = (action) => {
  Swal.close();
  window.setTimeout(action, 160);
};

window.__adminUserInfo = async (uid) => {
  if (!uid) return;
  try {
    loading("جارٍ التحميل...");
    const [u, vf, deals, deposits, withdrawals, posts] = await Promise.all([
      dbGet(`users/${uid}`),
      (state.admin?.role === "owner" || state.admin?.role === "super_admin") ? dbGet(`user_verifications/${uid}`) : Promise.resolve(null),
      dbList("deals", 100),
      dbList("deposits", 100),
      dbList("withdrawals", 100),
      dbList("posts", 100)
    ]);
    loadingClose();
    if (!u) return alertErr(new Error("المستخدم غير موجود"));

    const userDeals = deals.filter(d => d.buyerId === uid || d.sellerId === uid);
    const userDep = deposits.filter(d => d.userId === uid);
    const userWd = withdrawals.filter(w => w.userId === uid);
    const userPosts = posts.filter(p => p.sellerId === uid);

    const sum = (arr, s) => arr.filter(x => x.status === s).reduce((a, x) => a + (Number(x.amount) || 0), 0);
    const isPro = u.isPro && (u.proUntil || 0) > Date.now();

    const overviewHtml = `
      <div style="display:flex;align-items:center;gap:10px;padding-bottom:10px;border-bottom:1px solid var(--border);margin-bottom:10px">
        <div style="width:50px;height:50px;border-radius:12px;background:linear-gradient(135deg,#a855f7,#6d28d9);display:flex;align-items:center;justify-content:center;color:#fff;font-weight:900;font-size:18px;overflow:hidden;flex-shrink:0">
          ${u.photo ? `<img src="${esc(u.photo)}" style="width:100%;height:100%;object-fit:cover">` : esc((u.name || "?").charAt(0))}
        </div>
        <div style="flex:1;min-width:0">
          <b style="font-size:13px">${esc(u.name || "—")}</b>
          ${u.verified ? `<i class="fa-solid fa-circle-check" style="color:var(--success);font-size:11px"></i>` : ""}
          <div style="font-size:10px;color:var(--text-3)" dir="ltr">${esc(u.email || "—")}</div>
          <div style="font-size:8.5px;color:var(--text-4)" dir="ltr">${esc(uid)}</div>
        </div>
      </div>
      <div class="info-grid">
        ${canFinance() ? `<div class="info-cell"><span class="info-label">الرصيد</span><span class="info-value" style="color:var(--success-tx)">${fmtSDG(u.balance || 0)}</span></div>` : ""}
        <div class="info-cell"><span class="info-label">التقييم</span><span class="info-value">${u.ratingCount ? Number(u.ratingAvg).toFixed(1) + " ⭐" : "—"}</span></div>
        <div class="info-cell"><span class="info-label">التسجيل</span><span class="info-value" style="font-size:10px">${fmtDate(u.createdAt)}</span></div>
        <div class="info-cell"><span class="info-label">آخر ظهور</span><span class="info-value" style="font-size:10px">${timeAgo(u.lastSeen)}</span></div>
        <div class="info-cell"><span class="info-label">الحالة</span><span class="info-value">${u.suspended ? "محظور 🚫" : "نشط ✅"}</span></div>
        <div class="info-cell"><span class="info-label">VIP</span><span class="info-value">${isPro ? "نشط حتى " + new Date(u.proUntil).toLocaleDateString("ar-EG") : "—"}</span></div>
        ${u.banReason ? `<div class="info-cell" style="grid-column:1/-1;background:var(--danger-bg);border-color:var(--danger-bd)"><span class="info-label" style="color:var(--danger-tx)">سبب الحظر</span><span class="info-value" style="color:var(--danger-tx);font-size:11px">${esc(u.banReason)}</span></div>` : ""}
      </div>`;

    const financialHtml = `
      <div class="info-grid">
        <div class="info-cell" style="background:var(--success-bg);border-color:var(--success-bd)"><span class="info-label" style="color:var(--success-tx)">إجمالي الإيداعات</span><span class="info-value" style="color:var(--success-tx)">${fmtSDG(sum(userDep, "approved"))}</span></div>
        <div class="info-cell" style="background:var(--danger-bg);border-color:var(--danger-bd)"><span class="info-label" style="color:var(--danger-tx)">إجمالي السحوبات</span><span class="info-value" style="color:var(--danger-tx)">${fmtSDG(sum(userWd, "approved"))}</span></div>
        <div class="info-cell"><span class="info-label">صفقات مكتملة</span><span class="info-value">${userDeals.filter(d => d.status === "completed").length}</span></div>
        <div class="info-cell"><span class="info-label">نزاعات</span><span class="info-value" style="color:var(--danger-tx)">${userDeals.filter(d => d.status === "disputed").length}</span></div>
      </div>`;

    const postsHtml = userPosts.length === 0
      ? `<p style="font-size:11px;color:var(--text-4);text-align:center;padding:20px">لا توجد إعلانات</p>`
      : userPosts.slice(0, 10).map(p => `
        <div style="display:flex;justify-content:space-between;align-items:center;padding:7px;background:var(--surface-2);border:1px solid var(--border);border-radius:8px;margin-bottom:5px">
          <div><b style="font-size:11.5px">${esc(p.game || "")}</b><br><span style="font-size:9px;color:var(--text-3)">${timeAgo(p.createdAt)}</span></div>
          <div style="text-align:left"><b style="font-size:11.5px">${fmtSDG(p.price || 0)}</b><br>${statusBadge(p.status)}</div>
        </div>`).join("");

    const verificationHtml = vf
      ? `<div class="info-cell" style="margin-bottom:8px"><span class="info-label">الحالة</span><span class="info-value">${statusBadge(vf.status)}</span></div>
         <div class="info-grid">
           <div class="info-cell"><span class="info-label">الاسم</span><span class="info-value">${esc(vf.fullName || "—")}</span></div>
           <div class="info-cell"><span class="info-label">رقم الهوية</span><span class="info-value" dir="ltr">${esc(vf.idNumberMasked || "—")}</span></div>
           <div class="info-cell"><span class="info-label">تاريخ الميلاد</span><span class="info-value">${esc(vf.birthDate || "—")}</span></div>
           <div class="info-cell"><span class="info-label">العمل</span><span class="info-value">${esc(vf.job || "—")}</span></div>
         </div>
         ${vf.idImages?.front ? thumbs([vf.idImages.front]) : ""}
         ${vf.selfieUrl ? thumbs(Object.values(vf.selfieFrames || [vf.selfieUrl]), Object.values(vf.selfieFrames || [])) : ""}`
      : `<p style="font-size:11px;color:var(--text-4);text-align:center;padding:20px">${(state.admin?.role === "owner" || state.admin?.role === "super_admin") ? "لا يوجد توثيق" : "لا تملك صلاحية رؤية بيانات التوثيق"}</p>`;

    Swal.fire({
      title: `<span style="font-size:14px;font-weight:900">معلومات المستخدم</span>`,
      html: `<div class="admin-sheet" dir="rtl">
          <div class="admin-sheet-tabs" role="tablist" aria-label="أقسام معلومات المستخدم">
            <button type="button" class="admin-sheet-tab active" role="tab" aria-selected="true" onclick="window.__userModalTab('overview',this)">نظرة عامة</button>
            <button type="button" class="admin-sheet-tab" role="tab" aria-selected="false" onclick="window.__userModalTab('financial',this)">المالية</button>
            <button type="button" class="admin-sheet-tab" role="tab" aria-selected="false" onclick="window.__userModalTab('posts',this)">الإعلانات (${userPosts.length})</button>
            <button type="button" class="admin-sheet-tab" role="tab" aria-selected="false" onclick="window.__userModalTab('verify',this)">التوثيق</button>
          </div>
          <div class="admin-sheet-scroll">
            <div id="um-overview" class="admin-sheet-panel" role="tabpanel">${overviewHtml}</div>
            <div id="um-financial" class="admin-sheet-panel" role="tabpanel" hidden>${financialHtml}</div>
            <div id="um-posts" class="admin-sheet-panel" role="tabpanel" hidden>${postsHtml}</div>
            <div id="um-verify" class="admin-sheet-panel" role="tabpanel" hidden>${verificationHtml}</div>
          </div>
          <div class="admin-sheet-actions" aria-label="إجراءات المستخدم">
            <button class="btn btn-ghost" onclick="window.__adminSheetAction(() => window.__adminSendNote('${jsa(uid)}'))"><i class="fa-solid fa-bell"></i> إشعار</button>
            <button class="btn btn-ghost" onclick="window.__adminSheetAction(() => window.__adminAdjustBalance('${jsa(uid)}'))"><i class="fa-solid fa-coins"></i> رصيد</button>
            ${u.suspended
              ? `<button class="btn btn-success" onclick="window.__adminSheetAction(() => window.__adminToggleBan('${jsa(uid)}',false))"><i class="fa-solid fa-unlock"></i> رفع الحظر</button>`
              : `<button class="btn btn-danger" onclick="window.__adminSheetAction(() => window.__adminToggleBan('${jsa(uid)}',true))"><i class="fa-solid fa-ban"></i> حظر</button>`}
            ${isPro
              ? `<button class="btn btn-warn" onclick="window.__adminSheetAction(() => window.__adminSetPro('${jsa(uid)}',false))"><i class="fa-solid fa-crown"></i> إلغاء VIP</button>`
              : `<button class="btn btn-gold" onclick="window.__adminSheetAction(() => window.__adminSetPro('${jsa(uid)}',true))"><i class="fa-solid fa-crown"></i> VIP</button>`}
            <button class="btn btn-warn" onclick="window.__adminSheetAction(() => window.__adminSetStrike('${jsa(uid)}'))"><i class="fa-solid fa-triangle-exclamation"></i> تحذير</button>
            ${state.admin?.isOwner ? `<button class="btn btn-danger" onclick="window.__adminSheetAction(() => window.__adminDeleteAccount('${jsa(uid)}'))"><i class="fa-solid fa-user-minus"></i> حذف الحساب</button>` : ""}
          </div>
        </div>`,
      width: "680px", showCloseButton: true, showConfirmButton: false, padding: "14px",
      customClass: { container: "admin-sheet-container", popup: "admin-sheet-popup", htmlContainer: "admin-sheet-html" }
    });
  } catch (e) { loadingClose(); alertErr(e); }
};

window.__userModalTab = (tab, btn) => {
  document.querySelectorAll("#um-overview, #um-financial, #um-posts, #um-verify").forEach(el => { el.hidden = true; });
  const target = document.getElementById("um-" + tab);
  if (target) target.hidden = false;
  btn.parentElement.querySelectorAll(".admin-sheet-tab").forEach(b => {
    b.classList.toggle("active", b === btn);
    b.setAttribute("aria-selected", String(b === btn));
  });
};

/* ═══ Post Info Modal ═══ */
window.__adminPostInfo = async (postId) => {
  try {
    loading();
    const p = await dbGet(`posts/${postId}`);
    loadingClose();
    if (!p) return alertErr(new Error("الإعلان غير موجود"));
    const photos = imgs(p.photos);
    const postDetails = `
      <p class="admin-post-description">${esc(p.desc || "لا يوجد وصف للإعلان")}</p>
      <div class="info-grid">
        <div class="info-cell"><span class="info-label">السيرفر</span><span class="info-value">${esc(p.server || "—")}</span></div>
        <div class="info-cell"><span class="info-label">السعر</span><span class="info-value" style="color:var(--success-tx)">${fmtSDG(p.price || 0)}</span></div>
        <div class="info-cell"><span class="info-label">الحالة</span><span class="info-value">${statusBadge(p.status)}</span></div>
        <div class="info-cell"><span class="info-label">البائع</span><span class="info-value">${esc(p.sellerName || "—")}</span></div>
      </div>`;
    Swal.fire({
      title: `<span style="font-size:14px;font-weight:900">${esc(p.game || "تفاصيل الإعلان")}</span>`,
      width: "680px",
      showCloseButton: true, showConfirmButton: false, padding: "14px",
      customClass: { container: "admin-sheet-container", popup: "admin-sheet-popup", htmlContainer: "admin-sheet-html" },
      html: `<div class="admin-sheet" dir="rtl">
        <div class="admin-sheet-tabs admin-post-tabs" role="tablist" aria-label="أقسام الإعلان">
          <button type="button" class="admin-sheet-tab active" role="tab" aria-selected="true" onclick="window.__postModalTab('details',this)">التفاصيل</button>
          <button type="button" class="admin-sheet-tab" role="tab" aria-selected="false" onclick="window.__postModalTab('photos',this)">الصور (${photos.length})</button>
        </div>
        <div class="admin-sheet-scroll">
          <div id="pm-details" class="admin-sheet-panel" role="tabpanel">${postDetails}</div>
          <div id="pm-photos" class="admin-sheet-panel" role="tabpanel" hidden>${photos.length ? thumbs(photos) : `<p class="admin-sheet-empty">لا توجد صور للإعلان</p>`}</div>
        </div>
        <div class="admin-sheet-actions admin-post-actions">
          ${p.sellerId ? `<button class="btn btn-ghost" onclick="window.__adminSheetAction(() => window.__adminUserInfo('${jsa(p.sellerId)}'))"><i class="fa-solid fa-user"></i> بيانات البائع</button>` : ""}
          <button class="btn btn-primary" onclick="Swal.close()"><i class="fa-solid fa-check"></i> تم</button>
        </div>
      </div>`
    });
  } catch (e) { loadingClose(); alertErr(e); }
};

window.__postModalTab = (tab, btn) => {
  document.querySelectorAll("#pm-details, #pm-photos").forEach(el => { el.hidden = true; });
  const target = document.getElementById("pm-" + tab);
  if (target) target.hidden = false;
  btn.parentElement.querySelectorAll(".admin-sheet-tab").forEach(b => {
    b.classList.toggle("active", b === btn);
    b.setAttribute("aria-selected", String(b === btn));
  });
};

/* صور التوثيق الخاصة تُجلب عبر الـ Worker للمالك والمشرف العام فقط */
const privCache = new Map();
let ownerPrivatePassphrase = null;
window.__adminClearPrivateCache = () => { privCache.clear(); ownerPrivatePassphrase = null; };
window.__resolvePrivate = async (ref) => {
  if (state.admin?.role !== "owner" || !state.admin?.uid) throw new Error("owner_only_private_images");
  if (!privCache.has(ref)) privCache.set(ref, (async () => {
    const response = await privateApi("/file", { ref });
    if (response.encrypted === true) {
      if (!ownerPrivatePassphrase) {
        const ask = await Swal.fire({ title: "فتح الصورة الحساسة", input: "password", inputLabel: "عبارة مرور مفتاح التشفير الخاص بالمالك", inputAttributes: { autocomplete: "current-password" }, showCancelButton: true, confirmButtonText: "فك التشفير", cancelButtonText: "إلغاء" });
        if (!ask.isConfirmed || !ask.value) throw new Error("private_unlock_cancelled");
        ownerPrivatePassphrase = ask.value;
      }
      try {
        const blob = await downloadAndDecryptPrivateFile(privateApi, state.admin.uid, ownerPrivatePassphrase, ref);
        return await privateFileAsDataUrl(blob);
      } catch (e) {
        ownerPrivatePassphrase = null;
        throw e;
      }
    }
    if (response.legacyPlaintext === true && typeof response.data === "string" && typeof response.mime === "string") return `data:${response.mime};base64,${response.data}`;
    throw new Error("unsupported_private_file_response");
  })().catch((e) => { privCache.delete(ref); throw e; }));
  return privCache.get(ref);
};
function loadPrivateImages() {
  document.querySelectorAll('img[src^="private:"]').forEach(async (img) => {
    const ref = img.getAttribute("src");
    img.dataset.ref = ref;
    img.removeAttribute("src");
    try { const url = await window.__resolvePrivate(ref); if (img.dataset.ref === ref) img.src = url; }
    catch { img.alt = "تعذر تحميل الصورة"; }
  });
}
new MutationObserver(loadPrivateImages).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["src"] });
