/* DAMAN P2P • Admin Advanced Views v1.7.1
   v1.6.4: viewChats preloads names + fmtActor in viewLogs + 1000-user warning + dead imports removed.
*/

import {
  state, $, esc, jsa, fmtSDG, timeAgo, fmtDate, shortId,
  toast, alertErr, ask, askInput, loading, loadingClose,
  api, dbGet, dbList, dbLogs, statusBadge, roleLabel,
  filterBar, applyDateFilter, matchQuery, userName,
  exportExcel, R, canFinance
} from "./admin-utils.js?v=2.2.6";
import {
  onValue, query, limitToLast
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

const SAFE_CHAT_ID = /^[A-Za-z0-9_-]{4,128}$/;

function idemKey(prefix = "adv") {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function emptyBox(msg = "لا توجد بيانات") {
  return `<div class="empty-state"><i class="fa-regular fa-folder-open"></i><p>${esc(msg)}</p></div>`;
}
function moreBtn(view, total, limit) {
  return total > limit
    ? `<button class="btn btn-ghost" style="width:100%;margin-top:8px" onclick="window.__damanLoadMore('${jsa(view)}')"><i class="fa-solid fa-chevron-down"></i> جلب المزيد</button>`
    : "";
}
function paginate(list, view) {
  const page = state.pageState[view] || 1;
  const limit = page * 30;
  return { visible: list.slice(0, limit), hasMore: list.length > limit, limit };
}
window.__adminCopy = (t) => navigator.clipboard?.writeText(t).then(() => toast("تم النسخ")).catch(() => {});

/* ═══ Analytics ═══ */
async function viewAnalytics() {
  const [deals, users, deposits, withdrawals] = await Promise.all([
    dbList("deals", 500),
    dbList("users", 500),
    dbList("deposits", 500),
    dbList("withdrawals", 500)
  ]);

  const totalRevenue = deals.filter(d => d.status === "completed").reduce((s, d) => s + (Number(d.commission) || 0), 0);
  const avgDeal = deals.length ? Math.round(deals.reduce((s, d) => s + (Number(d.amount) || 0), 0) / deals.length) : 0;
  const completionRate = deals.length ? Math.round((deals.filter(d => d.status === "completed").length / deals.length) * 100) : 0;
  const disputeRate = deals.length ? Math.round((deals.filter(d => d.status === "disputed").length / deals.length) * 100) : 0;
  const newUsers7d = users.filter(u => u.createdAt && (Date.now() - u.createdAt) < 7 * 86400000).length;
  const totalDeposited = deposits.filter(d => d.status === "approved").reduce((s, d) => s + (Number(d.amount) || 0), 0);
  const totalWithdrawn = withdrawals.filter(w => w.status === "approved").reduce((s, w) => s + (Number(w.amount) || 0), 0);

  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    d.setHours(0, 0, 0, 0);
    const start = d.getTime();
    const end = start + 86400000;
    const rev = deals.filter(x => x.status === "completed" && x.completedAt && x.completedAt >= start && x.completedAt < end)
      .reduce((s, x) => s + (Number(x.commission) || 0), 0);
    days.push({ label: d.toLocaleDateString("ar-EG", { weekday: "short" }), value: rev });
  }

  setTimeout(() => {
    const el = document.getElementById("revenueChart");
    if (!el || !window.Chart) return;
    if (state.charts.revenue) { try { state.charts.revenue.destroy(); } catch {} }
    const isDark = document.documentElement.classList.contains("dark");
    state.charts.revenue = new Chart(el, {
      type: "line",
      data: {
        labels: days.map(d => d.label),
        datasets: [{
          label: "الإيرادات (ج)",
          data: days.map(d => d.value),
          borderColor: isDark ? "#c084fc" : "#a855f7",
          backgroundColor: isDark ? "rgba(96,165,250,0.15)" : "rgba(37,99,235,0.15)",
          borderWidth: 2,
          tension: 0.35,
          fill: true,
          pointBackgroundColor: isDark ? "#c084fc" : "#a855f7"
        }]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { ticks: { color: isDark ? "#a1a1aa" : "#64748b", font: { family: "Tajawal", size: 10 } }, grid: { display: false } },
          y: { ticks: { color: isDark ? "#a1a1aa" : "#64748b", font: { family: "Tajawal", size: 10 } }, grid: { color: isDark ? "rgba(255,255,255,0.05)" : "rgba(0,0,0,0.05)" } }
        }
      }
    });
  }, 100);

  return `
    <h1 style="font-size:19px;font-weight:900;margin-bottom:14px">التحليلات</h1>

    <div class="stats-grid">
      ${[
        { l: "إجمالي العمولات", n: fmtSDG(totalRevenue), icon: "fa-coins", bg: "success" },
        { l: "متوسط الصفقة", n: fmtSDG(avgDeal), icon: "fa-chart-line", bg: "info" },
        { l: "معدل الإتمام", n: completionRate + "%", icon: "fa-check-double", bg: "success" },
        { l: "معدل النزاع", n: disputeRate + "%", icon: "fa-scale-balanced", bg: "danger" },
        { l: "مستخدمون جدد (7ي)", n: newUsers7d, icon: "fa-user-plus", bg: "purple" },
        { l: "إجمالي الإيداعات", n: fmtSDG(totalDeposited), icon: "fa-wallet", bg: "success" },
        { l: "إجمالي السحوبات", n: fmtSDG(totalWithdrawn), icon: "fa-money-bill-transfer", bg: "warn" },
        { l: "إجمالي المستخدمين", n: users.length, icon: "fa-users", bg: "info" }
      ].map(s => `
        <div class="stat-card" style="cursor:default">
          <div class="stat-icon" style="background:var(--${s.bg}-bg);border-color:var(--${s.bg}-bd);color:var(--${s.bg}-tx)"><i class="fa-solid ${s.icon}"></i></div>
          <span class="stat-label">${s.l}</span>
          <span class="stat-value" style="font-size:15px">${s.n}</span>
        </div>`).join("")}
    </div>

    <div class="card">
      <div class="sec-title"><i class="fa-solid fa-chart-line"></i> إيرادات آخر 7 أيام (بالعمولات)</div>
      <div class="chart-container" style="height:200px"><canvas id="revenueChart"></canvas></div>
    </div>

    <div class="card">
      <div class="sec-title"><i class="fa-solid fa-calculator"></i> ملخص الصفقات</div>
      <div class="info-grid">
        <div class="info-cell"><span class="info-label">الإجمالي</span><span class="info-value">${deals.length}</span></div>
        <div class="info-cell"><span class="info-label">مكتملة</span><span class="info-value" style="color:var(--success-tx)">${deals.filter(d => d.status === "completed").length}</span></div>
        <div class="info-cell"><span class="info-label">جارية</span><span class="info-value" style="color:var(--warn-tx)">${deals.filter(d => ["held","delivered"].includes(d.status)).length}</span></div>
        <div class="info-cell"><span class="info-label">نزاع</span><span class="info-value" style="color:var(--danger-tx)">${deals.filter(d => d.status === "disputed").length}</span></div>
        <div class="info-cell"><span class="info-label">مستردة</span><span class="info-value">${deals.filter(d => d.status === "refunded").length}</span></div>
        <div class="info-cell"><span class="info-label">ملغاة</span><span class="info-value">${deals.filter(d => d.status === "cancelled").length}</span></div>
      </div>
    </div>`;
}

/* ═══ Reports ═══ */
async function viewReports() {
  const all = await dbList("reports", 200);
  const f = state.filters.reports || {};
  const status = f.st || "open";
  let filtered = all.filter(r => status === "all" ? true : r.status === status);
  filtered = filtered.filter(r => matchQuery(r, ["reason", "detail", "targetType"]));

  const items = await Promise.all(filtered.map(async r => {
    const reporterName = await userName(r.by);
    let targetHtml = "";
    if (r.targetType === "post") {
      const post = await dbGet(`posts/${r.targetId}`);
      targetHtml = post
        ? `<button class="btn btn-ghost" onclick="window.__adminPostInfo('${jsa(r.targetId)}')"><i class="fa-solid fa-rectangle-list"></i> ${esc(post.game || "إعلان")}</button>`
        : `<span class="badge badge-neutral">إعلان محذوف</span>`;
    } else if (r.targetType === "user") {
      targetHtml = `<button class="btn btn-ghost" onclick="window.__adminUserInfo('${jsa(r.targetId)}')"><i class="fa-solid fa-user"></i> مستخدم</button>`;
    }
    return `
      <div class="card">
        <div class="flex-between" style="border-bottom:1px solid var(--border);padding-bottom:6px;margin-bottom:6px">
          <b style="font-size:12px">بلاغ #${shortId(r.id)}</b>
          ${statusBadge(r.status || "open")}
        </div>
        <div class="info-grid">
          <div class="info-cell"><span class="info-label">المبلِّغ</span><span class="info-value">${esc(reporterName)}</span></div>
          <div class="info-cell"><span class="info-label">النوع</span><span class="info-value">${r.targetType === "post" ? "إعلان" : "مستخدم"}</span></div>
          <div class="info-cell"><span class="info-label">السبب</span><span class="info-value">${esc(r.reason || "—")}</span></div>
          <div class="info-cell"><span class="info-label">التاريخ</span><span class="info-value" style="font-size:10px">${fmtDate(r.at)}</span></div>
        </div>
        ${r.detail ? `<div style="background:var(--surface-2);padding:8px;border-radius:8px;font-size:11px;margin-top:6px;font-weight:600">${esc(r.detail)}</div>` : ""}
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px">
          <button class="btn btn-ghost" onclick="window.__adminUserInfo('${jsa(r.by)}')"><i class="fa-solid fa-user"></i> المبلِّغ</button>
          ${targetHtml}
        </div>
      </div>`;
  }));

  return `
    ${filterBar("reports", [["open","مفتوحة"],["closed","مغلقة"],["all","الكل"]], { showDate: false })}
    ${items.join("") || emptyBox("لا توجد بلاغات")}`;
}

/* ═══ Chats list — v1.6.4: preload names ═══ */
async function viewChats() {
  const all = await dbList("chats", 200);
  all.sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
  const f = state.filters.chats || {};
  const status = f.st || "open";
  let filtered = all.filter(c => {
    if (status === "open") return !c.closed && c.status !== "closed";
    if (status === "closed") return c.closed || c.status === "closed";
    if (status === "frozen") return c.frozen;
    return true;
  });
  filtered = filtered.filter(c => matchQuery(c, ["buyerName", "sellerName", "lastMessage"]));

  const slice = filtered.slice(0, 60);
  const uids = [...new Set(slice.flatMap(c => [c.buyerId, c.sellerId]).filter(Boolean))];
  const nameMap = {};
  await Promise.all(uids.map(async uid => {
    try { nameMap[uid] = await userName(uid); } catch { nameMap[uid] = uid.slice(0, 8); }
  }));

  const items = filtered.map(c => {
    const buyerName = c.buyerName || nameMap[c.buyerId] || "—";
    const sellerName = c.sellerName || nameMap[c.sellerId] || "—";
    const lastMsg = c.lastMessage || "";
    const isNew = c.adminRead === false && !c.closed;
    const deals = c.dealId ? `<span class="badge badge-info" style="font-size:8px"><i class="fa-solid fa-handshake"></i> صفقة</span>` : "";
    return `
      <div class="card" style="cursor:pointer" onclick="window.__damanNavigate('chat','${jsa(c.id)}')">
        <div class="flex-between">
          <div style="display:flex;align-items:center;gap:8px;flex:1;min-width:0">
            <div style="width:36px;height:36px;border-radius:9px;background:linear-gradient(135deg,#a855f7,#6d28d9);color:#fff;font-weight:900;font-size:13px;display:flex;align-items:center;justify-content:center;flex-shrink:0">
              ${esc((buyerName || "?").charAt(0))}
            </div>
            <div style="flex:1;min-width:0">
              <div style="display:flex;align-items:center;gap:4px;flex-wrap:wrap">
                <b style="font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(buyerName)} ↔ ${esc(sellerName)}</b>
                ${isNew ? `<span style="width:8px;height:8px;border-radius:50%;background:var(--danger)"></span>` : ""}
                ${deals}
                ${c.closed ? `<span class="badge badge-danger" style="font-size:8px">مغلقة</span>` : ""}
                ${c.frozen ? `<span class="badge badge-info" style="font-size:8px">مجمّدة</span>` : ""}
              </div>
              <p style="font-size:10px;color:var(--text-3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:2px">${esc(lastMsg || "—")}</p>
            </div>
          </div>
          <span style="font-size:10px;color:var(--text-4)">${timeAgo(c.updatedAt || c.createdAt)}</span>
        </div>
      </div>`;
  }).join("");

  return `
    ${filterBar("chats", [["open","نشطة"],["closed","مغلقة"],["frozen","مجمّدة"],["all","الكل"]], { showDate: false })}
    ${items || emptyBox("لا توجد محادثات")}`;
}

/* ═══ Chat detail view ═══ */
let currentChatUnsub = null;
let chatGen = 0; // يمنع اشتراكاً يصل بعد التنظيف

async function openChat(chatId) {
  const gen = ++chatGen;
  if (currentChatUnsub) { try { currentChatUnsub(); } catch {} currentChatUnsub = null; }
  if (!chatId || !SAFE_CHAT_ID.test(String(chatId))) return;

  const root = $("chat-root");
  if (!root) return;
  root.innerHTML = `<div class="spinner" style="margin:60px auto"></div>`;

  try {
    const chat = await dbGet(`chats/${chatId}`);
    if (gen !== chatGen) return;
    if (!chat) { root.innerHTML = emptyBox("الدردشة غير موجودة"); return; }
    state.chatCtx = { chatId, buyerId: chat.buyerId, sellerId: chat.sellerId, dealId: chat.dealId, postId: chat.postId };

    const [buyerName, sellerName] = await Promise.all([
      userName(chat.buyerId), userName(chat.sellerId)
    ]);
    if (gen !== chatGen) return;

    const isClosed = chat.closed || chat.status === "closed";

    root.innerHTML = `
      <div class="chat-shell">
        <div class="chat-header">
          <button class="icon-btn" onclick="window.__damanNavigate('chats')" aria-label="رجوع"><i class="fa-solid fa-arrow-right"></i></button>
          <div style="width:36px;height:36px;border-radius:9px;background:linear-gradient(135deg,#a855f7,#6d28d9);color:#fff;font-weight:900;font-size:14px;display:flex;align-items:center;justify-content:center;flex-shrink:0">
            ${esc((buyerName || "?").charAt(0))}
          </div>
          <div class="chat-info">
            <div class="chat-name">${esc(buyerName)} ↔ ${esc(sellerName)}</div>
            <div class="chat-status" id="chat-status-line">${isClosed ? "🔒 مغلقة" : (chat.frozen ? "❄️ مجمّدة" : "🟢 نشطة")}</div>
          </div>
          <div style="display:flex;gap:4px">
            ${!isClosed
              ? `<button class="icon-btn" onclick="window.__adminChatClose('${jsa(chatId)}')" title="إغلاق" style="background:var(--danger-bg);color:var(--danger-tx);border-color:var(--danger-bd)"><i class="fa-solid fa-xmark"></i></button>`
              : `<button class="icon-btn" onclick="window.__adminChatReopen('${jsa(chatId)}')" title="إعادة فتح"><i class="fa-solid fa-lock-open"></i></button>`}
            ${state.admin?.isOwner ? `<button class="icon-btn" onclick="window.__adminChatDelete('${jsa(chatId)}')" title="حذف" style="background:var(--danger-bg);color:var(--danger-tx);border-color:var(--danger-bd)"><i class="fa-solid fa-trash"></i></button>` : ""}
          </div>
        </div>

        ${chat.dealId ? `<div id="chat-deal-bar" class="card" style="margin:8px;padding:10px;background:var(--surface-2)"></div>` : ""}

        <div class="chat-messages" id="admin-chat-messages"></div>

        ${isClosed ? `<div style="text-align:center;padding:10px;color:var(--text-3);font-size:11px;font-weight:800;background:var(--surface-2);border-top:1px solid var(--border)">الدردشة مغلقة</div>` : `
        <div class="chat-input-bar">
          <input id="admin-chat-input" placeholder="اكتب رسالتك كدعم..." maxlength="4000">
          <button class="btn btn-primary" id="admin-chat-send" style="padding:8px 12px;min-height:38px"><i class="fa-solid fa-paper-plane"></i></button>
        </div>`}
      </div>`;

    const msgsPath = `chats/${chatId}/messages`;
    currentChatUnsub = onValue(query(R(msgsPath), limitToLast(200)), (snap) => {
      if (state.view !== "chat") return;
      const box = document.getElementById("admin-chat-messages");
      if (!box) return;
      const list = Object.entries(snap.val() || {})
        .map(([id, m]) => ({ id, ...m }))
        .sort((a, b) => (a.at || a.createdAt || 0) - (b.at || b.createdAt || 0));

      if (!list.length) {
        box.innerHTML = `<div class="msg-system"><div class="msg-system-bubble">لا توجد رسائل</div></div>`;
        return;
      }
      box.innerHTML = list.map(m => {
        const ts = m.at || m.createdAt || 0;
        const time = new Date(ts).toLocaleTimeString("ar-EG", { hour: "2-digit", minute: "2-digit" });
        const txt = String(m.text || m.imageUrl || "");

        if (m.type === "system" || m.senderId === "system") {
          return `<div class="msg-system"><div class="msg-system-bubble">${esc(txt)}</div></div>`;
        }
        if (m.type === "admin") {
          return `<div class="msg-admin"><div class="msg-admin-bubble">${esc(txt)}<div class="msg-time" style="opacity:0.6">${time}</div></div></div>`;
        }
        if (m.type === "image" && (m.imageUrl || txt.startsWith("http") || txt.startsWith("private:"))) {
          const url = m.imageUrl || txt;
          const isBuyer = m.senderId === state.chatCtx.buyerId;
          const side = isBuyer ? "me" : "other";
          return `<div class="msg-row ${side}"><div class="msg-bubble ${side}" style="padding:3px"><img src="${esc(url)}" style="max-height:200px;border-radius:10px;display:block;cursor:pointer" onclick="window.__adminZoom('${jsa(url)}')"><div class="msg-time">${time}</div></div></div>`;
        }
        const isBuyer = m.senderId === state.chatCtx.buyerId;
        const side = isBuyer ? "me" : "other";
        return `<div class="msg-row ${side}"><div class="msg-bubble ${side}">${esc(txt)}<span class="msg-time">${time}</span></div></div>`;
      }).join("");
      box.scrollTop = box.scrollHeight;
    });

    const send = async () => {
      const inp = $("admin-chat-input");
      const txt = inp.value.trim();
      if (!txt) return;
      const idem = idemKey("adm_msg");
      inp.value = "";
      try {
        await api("/admin-chat-send", { chatId, text: txt }, { idem });
      } catch (e) { alertErr(e); inp.value = txt; }
    };
    $("admin-chat-send")?.addEventListener("click", send);
    $("admin-chat-input")?.addEventListener("keydown", (e) => { if (e.key === "Enter") send(); });

    if (chat.dealId) {
      const deal = await dbGet(`deals/${chat.dealId}`);
      const bar = $("chat-deal-bar");
      if (bar && deal) {
        bar.innerHTML = `
          <div class="flex-between" style="margin-bottom:6px">
            <b style="font-size:12px">صفقة #${shortId(deal.id || chat.dealId)}</b>
            ${statusBadge(deal.status)}
          </div>
          <div style="display:flex;justify-content:space-between;font-size:11px;font-weight:800">
            ${canFinance() ? `<span>المبلغ: <b style="color:var(--success-tx)">${fmtSDG(deal.amount)}</b></span>` : ""}
            ${canFinance() ? `<span>العمولة: ${fmtSDG(deal.commission)}</span>` : ""}
          </div>`;
      }
    }
  } catch (e) {
    if (gen !== chatGen) return;
    root.innerHTML = `<div class="empty-state"><i class="fa-solid fa-triangle-exclamation"></i><h3>تعذر فتح الدردشة</h3><p>${esc(e.message)}</p></div>`;
    console.error("[openChat]", e);
  }
}
window.__damanOpenChat = openChat;

/* ═══ Notifications ═══ */
async function viewNotify() {
  return `
    <h1 style="font-size:19px;font-weight:900;margin-bottom:14px">إرسال إشعارات</h1>

    <div class="card">
      <div class="sec-title"><i class="fa-solid fa-bell"></i> إشعار جديد</div>
      <label style="font-size:11px;color:var(--text-3);font-weight:800;display:block;margin-bottom:4px">UID (اتركه فارغاً للجميع)</label>
      <input id="n-uid" placeholder="UID مستخدم محدد...">
      <label style="font-size:11px;color:var(--text-3);font-weight:800;display:block;margin-bottom:4px">العنوان *</label>
      <input id="n-title" maxlength="100" placeholder="عنوان قصير">
      <label style="font-size:11px;color:var(--text-3);font-weight:800;display:block;margin-bottom:4px">النص *</label>
      <textarea id="n-body" rows="4" maxlength="500" placeholder="نص الإشعار..."></textarea>
      <div class="grid-2">
        <div><label class="form-label" for="n-mode">نوع العرض</label><select id="n-mode"><option value="bell">جرس الإشعارات</option><option value="popup">نافذة منبثقة</option></select></div>
        <div><label class="form-label" for="n-priority">الأولوية</label><select id="n-priority"><option value="normal">عادية</option><option value="high">عالية</option></select></div>
        <div><label class="form-label" for="n-expiry">تاريخ الانتهاء (اختياري)</label><input id="n-expiry" type="datetime-local"></div>
        <label class="admin-confirm-check"><input type="checkbox" id="n-once" checked> عرض مرة واحدة لكل مستخدم</label>
      </div>
      <button class="btn btn-primary" style="width:100%" onclick="window.__adminSendBroadcast()">
        <i class="fa-solid fa-paper-plane"></i> إرسال
      </button>
    </div>

    <div class="card" style="border-color:var(--warn-bd);background:var(--warn-bg)">
      <div class="sec-title" style="color:var(--warn-tx);border-bottom-color:var(--warn-bd)"><i class="fa-solid fa-exclamation-triangle"></i> تنبيه</div>
      <p style="font-size:11px;color:var(--warn-tx);font-weight:700;line-height:1.6">
        الإشعار الجماعي يصل لجميع المستخدمين. هذا الإجراء يُسجَّل في السجل.
        إن كنت تريد استهداف مستخدم واحد، أدخل UID الخاص به أعلاه.
      </p>
    </div>`;
}

/* ═══ Payment methods ═══ */
async function viewPayment() {
  const methods = await dbGet("payment_methods") || {};
  const list = [
    ["bankak", "بنكك"],
    ["fawry", "فوري"],
    ["mycashi", "ماي كاشي"]
  ];
  return `
    <h1 style="font-size:19px;font-weight:900;margin-bottom:14px">طرق الدفع</h1>
    ${list.map(([id, name]) => {
      const m = methods[id] || {};
      return `
        <div class="card">
          <div class="flex-between" style="margin-bottom:10px">
            <div style="display:flex;align-items:center;gap:10px">
              ${window.payLogo ? payLogo(id, 40) : ""}
              <div>
                <b style="font-size:14px">${name}</b>
                <div style="font-size:10px;color:var(--text-3)">${m.updatedAt ? "آخر تعديل: " + timeAgo(m.updatedAt) : "لم تُضبط بعد"}</div>
              </div>
            </div>
            <span class="badge ${m.enabled ? "badge-success" : "badge-danger"}">${m.enabled ? "مفعّلة" : "معطّلة"}</span>
          </div>
          <label style="font-size:11px;font-weight:800;display:block;margin-bottom:4px">اسم الحساب</label>
          <input id="pm-${id}-name" value="${esc(m.accountName || "")}" maxlength="60" placeholder="اسم صاحب الحساب">
          <label style="font-size:11px;font-weight:800;display:block;margin:8px 0 4px">رقم الحساب</label>
          <input id="pm-${id}-num" dir="ltr" value="${esc(m.accountNumber || "")}" maxlength="40" placeholder="رقم الحساب">
          <label style="display:flex;align-items:center;gap:8px;font-size:12px;font-weight:800;margin:10px 0">
            <input type="checkbox" id="pm-${id}-en" ${m.enabled ? "checked" : ""} style="width:auto;margin:0">
            تفعيل هذه الطريقة للمستخدمين
          </label>
          <button class="btn btn-primary" style="width:100%" onclick="window.__adminSavePayment('${jsa(id)}')">
            <i class="fa-solid fa-save"></i> حفظ
          </button>
        </div>`;
    }).join("")}`;
}

/* ═══ Promo codes ═══ */
async function viewPromos() {
  const all = await dbList("promo_codes", 100);
  const items = all.length === 0 ? emptyBox("لا توجد أكواد") : all.map(p => `
    <div class="card">
      <div class="flex-between" style="margin-bottom:6px">
        <code dir="ltr" style="background:var(--neutral-bg);padding:3px 8px;border-radius:6px;font-weight:900;font-size:12px">${esc(p.id)}</code>
        <span class="badge ${p.status === "active" ? "badge-success" : p.status === "redeemed" ? "badge-info" : "badge-danger"}">${esc(p.status || "—")}</span>
      </div>
      <div class="info-grid">
        <div class="info-cell"><span class="info-label">القيمة</span><span class="info-value" style="color:var(--success-tx)">${fmtSDG(p.amount || 0)}</span></div>
        <div class="info-cell"><span class="info-label">التاريخ</span><span class="info-value" style="font-size:10px">${fmtDate(p.createdAt)}</span></div>
        ${p.targetUser ? `<div class="info-cell" style="grid-column:1/-1"><span class="info-label">لمستخدم محدد</span><span class="info-value" style="font-size:10px" dir="ltr">${esc(p.targetUser)}</span></div>` : `<div class="info-cell" style="grid-column:1/-1"><span class="info-label">النطاق</span><span class="info-value">عام (لأي مستخدم)</span></div>`}
        ${p.redeemedBy ? `<div class="info-cell" style="grid-column:1/-1"><span class="info-label">استُخدم بواسطة</span><span class="info-value" style="font-size:10px" dir="ltr">${esc(p.redeemedBy)}</span></div>` : ""}
      </div>
    </div>`).join("");

  return `
    <h1 style="font-size:19px;font-weight:900;margin-bottom:14px">الكوبونات</h1>
    <button class="btn btn-primary" style="width:100%;margin-bottom:12px" onclick="window.__adminCreatePromo()">
      <i class="fa-solid fa-plus"></i> إنشاء كوبون جديد
    </button>
    ${items}`;
}

/* ═══ Settings ═══ */
async function viewSettings() {
  const s = await dbGet("settings") || {};
  state.settings = s;
  const isOwner = state.admin?.role === "owner";

  const admins = isOwner ? (await dbGet("admins")) || {} : null;
  const adminItems = admins ? Object.entries(admins).map(([uid, a]) => `
    <div class="card" style="background:var(--surface-2);padding:10px;margin-bottom:6px">
      <div class="flex-between">
        <div>
          <b style="font-size:12px" dir="ltr">${esc(uid)}</b>
          <div style="font-size:10px;color:var(--text-3);font-weight:800">${roleLabel(a.role)}</div>
        </div>
        <div style="display:flex;gap:4px">
          <button class="btn btn-ghost" style="padding:4px 8px;font-size:10px;min-height:26px" onclick="window.__adminChangeAdminRole('${jsa(uid)}','${jsa(a.role)}')">تغيير الدور</button>
          ${uid !== state.user.uid ? `<button class="btn btn-danger" style="padding:4px 8px;font-size:10px;min-height:26px" onclick="window.__adminRemoveAdmin('${jsa(uid)}')">حذف</button>` : ""}
        </div>
      </div>
    </div>`).join("") : "";

  return `
    <h1 style="font-size:19px;font-weight:900;margin-bottom:14px">الإعدادات</h1>
    ${!isOwner ? `<div class="card" style="background:var(--warn-bg);border-color:var(--warn-bd);color:var(--warn-tx);font-size:12px;font-weight:700"><i class="fa-solid fa-info-circle"></i> تعديل الإعدادات متاح للمالك فقط. يمكنك المشاهدة.</div>` : ""}

    <div class="card">
      <div class="sec-title"><i class="fa-solid fa-percent"></i> العمولة والمالية</div>
      <div class="grid-2">
        <div><label style="font-size:11px;font-weight:800;display:block;margin-bottom:4px">العمولة (%)</label><input id="s-commission" type="number" min="0" max="50" value="${esc(s.commission || 5)}" ${!isOwner ? "disabled" : ""}></div>
        <div><label style="font-size:11px;font-weight:800;display:block;margin-bottom:4px">سعر VIP (ج)</label><input id="s-proPrice" type="number" min="0" value="${esc(s.proPrice || 5000)}" ${!isOwner ? "disabled" : ""}></div>
        <div><label style="font-size:11px;font-weight:800;display:block;margin-bottom:4px">مدة VIP (يوم)</label><input id="s-proDurationDays" type="number" min="1" value="${esc(s.proDurationDays || 30)}" ${!isOwner ? "disabled" : ""}></div>
      </div>
    </div>

    <div class="card">
      <div class="sec-title"><i class="fa-solid fa-wallet"></i> حدود الإيداع والسحب</div>
      <div class="grid-2">
        <div><label style="font-size:11px;font-weight:800;display:block;margin-bottom:4px">أقل إيداع</label><input id="s-minDeposit" type="number" value="${esc(s.minDeposit || 100)}" ${!isOwner ? "disabled" : ""}></div>
        <div><label style="font-size:11px;font-weight:800;display:block;margin-bottom:4px">أعلى إيداع</label><input id="s-maxDeposit" type="number" value="${esc(s.maxDeposit || 10000000)}" ${!isOwner ? "disabled" : ""}></div>
        <div><label style="font-size:11px;font-weight:800;display:block;margin-bottom:4px">أقل سحب</label><input id="s-minWithdraw" type="number" value="${esc(s.minWithdraw || 1000)}" ${!isOwner ? "disabled" : ""}></div>
        <div><label style="font-size:11px;font-weight:800;display:block;margin-bottom:4px">أعلى سحب</label><input id="s-maxWithdraw" type="number" value="${esc(s.maxWithdraw || 5000000)}" ${!isOwner ? "disabled" : ""}></div>
      </div>
    </div>

    <div class="card">
      <div class="sec-title"><i class="fa-solid fa-clock"></i> مهل الصفقات</div>
      <div class="grid-2">
        <div><label style="font-size:11px;font-weight:800;display:block;margin-bottom:4px">ساعات التحويل التلقائي</label><input id="s-autoReleaseHours" type="number" value="${esc(s.autoReleaseHours || 48)}" ${!isOwner ? "disabled" : ""}></div>
        <div><label style="font-size:11px;font-weight:800;display:block;margin-bottom:4px">دقائق مهلة الحزمة</label><input id="s-transferTtlMinutes" type="number" value="${esc(s.transferTtlMinutes || 30)}" ${!isOwner ? "disabled" : ""}></div>
      </div>
    </div>

    <div class="card">
      <div class="sec-title"><i class="fa-solid fa-gift"></i> الإحالات</div>
      <label style="display:flex;align-items:center;gap:6px;font-size:12px;font-weight:700;margin-bottom:10px">
        <input type="checkbox" id="s-referralEnabled" ${s.referralEnabled ? "checked" : ""} style="width:auto;margin:0" ${!isOwner ? "disabled" : ""}>
        تفعيل مكافأة الإحالة
      </label>
      <div class="grid-2">
        <div><label style="font-size:11px;font-weight:800;display:block;margin-bottom:4px">قيمة المكافأة (ج)</label><input id="s-referralReward" type="number" min="0" step="1" value="${esc(s.referralReward || 0)}" ${!isOwner ? "disabled" : ""}></div>
        <div><label style="font-size:11px;font-weight:800;display:block;margin-bottom:4px">أقل مبلغ صفقة محتسبة (ج)</label><input id="s-referralMinDeal" type="number" min="0" step="1" value="${esc(s.referralMinDeal || 0)}" ${!isOwner ? "disabled" : ""}></div>
      </div>
      <label style="font-size:11px;font-weight:800;display:block;margin:8px 0 4px">متى تُصرف؟</label>
      <select id="s-referralTrigger" ${!isOwner ? "disabled" : ""}>
        <option value="first_deal" ${s.referralTrigger !== "kyc" ? "selected" : ""}>بعد أول صفقة مكتملة للمُحال</option>
        <option value="kyc" ${s.referralTrigger === "kyc" ? "selected" : ""}>بعد قبول توثيق المُحال</option>
      </select>
    </div>

    <div class="card">
      <div class="sec-title"><i class="fa-solid fa-gamepad"></i> قوائم الألعاب والسيرفرات</div>
      <label style="font-size:11px;font-weight:800;display:block;margin-bottom:4px">الألعاب (مفصولة بفاصلة)</label>
      <textarea id="s-games" rows="2" ${!isOwner ? "disabled" : ""}>${esc((s.games || ["PUBG","Free Fire","Call of Duty","Roblox","Fortnite"]).join(", "))}</textarea>
      <label style="font-size:11px;font-weight:800;display:block;margin-bottom:4px;margin-top:10px">السيرفرات (مفصولة بفاصلة)</label>
      <textarea id="s-servers" rows="2" ${!isOwner ? "disabled" : ""}>${esc((s.servers || ["الشرق الأوسط","آسيا","أوروبا"]).join(", "))}</textarea>
    </div>

    <div class="card">
      <div class="sec-title"><i class="fa-solid fa-bullhorn"></i> نصوص الواجهة</div>
      <label style="font-size:11px;font-weight:800;display:block;margin-bottom:4px">نص الشريط المتحرك</label>
      <input id="s-tickerText" value="${esc(s.tickerText || "")}" maxlength="300" ${!isOwner ? "disabled" : ""}>
      <label style="display:flex;align-items:center;gap:6px;font-size:12px;font-weight:700;margin:10px 0">
        <input type="checkbox" id="s-requireKycForWithdraw" ${s.requireKycForWithdraw ? "checked" : ""} style="width:auto;margin:0" ${!isOwner ? "disabled" : ""}>
        إلزام KYC قبل السحب
      </label>
    </div>

    ${isOwner ? `<button class="btn btn-primary" style="width:100%;margin-bottom:16px" onclick="window.__adminSaveSettings()">
      <i class="fa-solid fa-save"></i> حفظ الإعدادات
    </button>` : ""}

    ${isOwner ? `
      <div class="card" style="border-color:var(--info-bd)">
        <div class="sec-title" style="color:var(--info-tx);border-bottom-color:var(--info-bd)">
          <i class="fa-solid fa-users-gear"></i> إدارة المشرفين
          <button class="btn btn-primary" style="margin-inline-start:auto;padding:4px 10px;font-size:10px;min-height:26px" onclick="window.__adminAddAdmin()">
            <i class="fa-solid fa-plus"></i> إضافة
          </button>
        </div>
        ${adminItems || `<p style="font-size:11px;color:var(--text-4);text-align:center;padding:8px">لا يوجد مشرفون</p>`}
      </div>
    ` : ""}`;
}

/* ═══ Audit logs — v1.6.4: fmtActor ═══ */
async function viewLogs() {
  const all = await dbLogs(150);
  const f = state.filters.logs || {};
  const adminFilter = f.adminFilter || "";
  const q = (f.q || "").toLowerCase();

  const uniqueAdmins = [...new Set(all.map(l => l.actor).filter(Boolean))];
  const adminNameMap = {};
  const adminUids = uniqueAdmins.filter(a => a && a !== "cron" && a !== "worker" && !a.includes("@"));
  await Promise.all(adminUids.slice(0, 50).map(async uid => {
    try { adminNameMap[uid] = await userName(uid); } catch {}
  }));
  const fmtActor = (a) => {
    if (!a) return "—";
    if (a === "cron") return "⏱ Cron";
    if (a === "worker") return "⚙ Worker";
    if (a.includes("@")) return a.split("@")[0];
    return adminNameMap[a] || (a.slice(0, 8) + "…");
  };

  const filtered = all.filter(l => {
    const matchQ = !q || (l.action || "").toLowerCase().includes(q) || (l.detail || "").toLowerCase().includes(q) || (l.actor || "").toLowerCase().includes(q);
    const matchAdmin = !adminFilter || l.actor === adminFilter;
    return matchQ && matchAdmin;
  });
  const { visible, limit } = paginate(filtered, "logs");

  const items = visible.map(l => {
    const actionLabels = {
      buy: "شراء", confirm_receipt: "تأكيد استلام", dispute_opened: "فتح نزاع",
      dispute_decide: "قرار نزاع", deposit_request: "طلب إيداع", deposit_review: "مراجعة إيداع",
      withdraw_request: "طلب سحب", withdraw_review: "مراجعة سحب", upgrade_pro: "ترقية VIP",
      promo_redeem: "استخدام كوبون", upload: "رفع صورة", payment_method_update: "تحديث طريقة دفع",
      settings_update: "تحديث إعدادات", user_action: "إجراء مستخدم", post_action: "إجراء إعلان",
      admin_add: "إضافة مشرف", rate: "تقييم", report: "بلاغ", kyc_submit: "تقديم KYC",
      kyc_review: "مراجعة KYC", transfer_sent: "إرسال ملكية", transfer_ack: "فتح بيانات",
      chat_open: "فتح دردشة", admin_notify: "إشعار", admin_notify_all: "إشعار جماعي",
      admin_bulk: "إجراء جماعي", admin_adjust_balance: "تعديل رصيد", admin_toggle_ban: "حظر/فك",
      admin_set_pro: "منح/إلغاء VIP", admin_set_strike: "تحذير", admin_chat_close: "إغلاق دردشة",
      admin_chat_delete: "حذف دردشة", admin_credit_promo: "إنشاء كوبون",
      admin_delete_account: "حذف حساب", admin_cancel_deal: "إلغاء صفقة",
      auto_release: "تحويل تلقائي", reconcile: "تسوية"
    };
    return `
      <div class="card">
        <div style="display:flex;align-items:start;gap:8px">
          <div style="width:30px;height:30px;border-radius:8px;background:var(--neutral-bg);display:flex;align-items:center;justify-content:center;color:var(--text-3);flex-shrink:0">
            <i class="fa-solid fa-circle-dot" style="font-size:10px"></i>
          </div>
          <div style="flex:1;min-width:0">
            <b style="font-size:12px">${esc(actionLabels[l.action] || l.action || "—")}</b>
            <p style="font-size:9px;color:var(--text-3);margin-top:2px" dir="ltr">${esc(fmtActor(l.actor))} · ${timeAgo(l.at)}</p>
            <p style="font-size:11px;color:var(--text-2);margin-top:4px;background:var(--neutral-bg);padding:5px 8px;border-radius:6px;font-weight:600" dir="ltr">${esc(l.detail || "")}</p>
          </div>
        </div>
      </div>`;
  }).join("");

  return `
    <h1 style="font-size:19px;font-weight:900;margin-bottom:14px">سجل التدقيق <span style="font-size:11px;color:var(--text-3);font-weight:700">(للقراءة فقط)</span></h1>

    <div class="card" style="padding:10px">
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <select onchange="window.setFilter('logs','adminFilter',this.value)" style="flex:1;margin:0;min-width:140px">
          <option value="">كل المشرفين</option>
          ${uniqueAdmins.map(a => `<option value="${esc(a)}" ${adminFilter === a ? "selected" : ""}>${esc(fmtActor(a))}</option>`).join("")}
        </select>
        <input placeholder="بحث..." value="${esc(f.q || "")}" oninput="window.__adminDebouncedFilter('logs','q',this.value)" style="flex:2;margin:0;min-width:140px">
      </div>
    </div>

    ${items || emptyBox("لا توجد سجلات")}
    ${moreBtn("logs", filtered.length, limit)}`;
}

/* ═══ Support requests (read-only) ═══ */
async function viewSupportRequests() {
  if (!["owner", "super_admin"].includes(state.admin?.role)) throw new Error("لا تملك صلاحية عرض طلبات الدعم");
  const all = await dbList("support_requests", 500);
  const f = state.filters.support_requests || {};
  const q = (f.q || "").toLowerCase();
  const filtered = all.filter(item =>
    !q || [item.uid, item.reason, item.message, item.status, item.email]
      .some(value => String(value || "").toLowerCase().includes(q))
  );
  const { visible, limit } = paginate(filtered, "support_requests");
  const items = visible.map(item => `
    <article class="card support-request-card">
      <div class="flex-between">
        <b>${esc(item.status || "طلب دعم")}</b>
        <span class="admin-meta">${item.createdAt || item.at ? fmtDate(item.createdAt || item.at) : "—"}</span>
      </div>
      <div class="support-request-identity"><span>UID</span><code dir="ltr">${esc(item.uid || "—")}</code></div>
      ${item.reason ? `<p class="admin-meta">السبب: ${esc(item.reason)}</p>` : ""}
      <p class="support-request-message">${esc(item.message || "لا توجد تفاصيل إضافية")}</p>
      ${item.email ? `<p class="admin-meta" dir="ltr">${esc(item.email)}</p>` : ""}
    </article>`).join("");
  return `
    <h1 class="admin-page-title">طلبات الدعم</h1>
    <div class="card list-search-card"><i class="fa-solid fa-magnifying-glass"></i><input aria-label="بحث في طلبات الدعم" placeholder="بحث في UID أو السبب أو الرسالة..." value="${esc(f.q || "")}" oninput="window.__adminDebouncedFilter('support_requests','q',this.value)"></div>
    ${items || emptyBox("لا توجد طلبات دعم")}
    ${moreBtn("support_requests", filtered.length, limit)}`;
}

/* ═══ Referrals ═══ */
async function viewReferrals() {
  if (!["owner", "super_admin"].includes(state.admin?.role)) throw new Error("لا تملك صلاحية عرض الإحالات");
  const all = (await dbGet("referrals")) || {};
  const rows = Object.entries(all).map(([uid, map]) => {
    const list = Object.values(map || {});
    return { uid, count: list.length, paid: list.filter((r) => r.status === "paid").length, total: list.reduce((n, r) => n + (Number(r.reward) || 0), 0) };
  }).sort((a, b) => b.count - a.count);
  const { visible, limit } = paginate(rows, "referrals");
  const names = await Promise.all(visible.map((r) => userName(r.uid)));
  return `
    <h1 class="admin-page-title">الإحالات</h1>
    <div class="card"><b>${rows.reduce((n, r) => n + r.count, 0)}</b> مُحال • <b>${rows.reduce((n, r) => n + r.paid, 0)}</b> مكافأة مصروفة • <b>${fmtSDG(rows.reduce((n, r) => n + r.total, 0))}</b></div>
    ${visible.map((r, i) => `<article class="card">
      <div class="flex-between"><b>${esc(names[i])}</b><span class="badge badge-info">${r.count} إحالة</span></div>
      <div class="admin-meta">مصروفة: ${r.paid} • الإجمالي: ${fmtSDG(r.total)}</div>
      <code dir="ltr" style="font-size:10px;cursor:pointer" onclick="window.__adminCopy('${jsa(r.uid)}')">${esc(r.uid)}</code>
    </article>`).join("") || emptyBox("لا توجد إحالات")}
    ${moreBtn("referrals", rows.length, limit)}`;
}

/* ═══ Emergency switch registry (read-only; mutations require a Worker route) ═══ */
async function viewKillSwitches() {
  if (!["owner", "super_admin"].includes(state.admin?.role)) throw new Error("لا تملك صلاحية عرض مفاتيح الطوارئ");
  const all = await dbList("kill_switches", 500);
  const f = state.filters.kill_switches || {};
  const q = (f.q || "").toLowerCase();
  const filtered = all.filter(item =>
    !q || [item.id, item.name, item.description, item.reason, item.updatedBy]
      .some(value => String(value || "").toLowerCase().includes(q))
  );
  const { visible, limit } = paginate(filtered, "kill_switches");
  const items = visible.map(item => {
    const enabled = item.enabled === true || item.active === true || item.value === true;
    return `<article class="card kill-switch-card">
      <div class="flex-between">
        <b dir="ltr">${esc(item.name || item.id || "مفتاح")}</b>
        <span class="badge ${enabled ? "badge-danger" : "badge-success"}">${enabled ? "مفعّل" : "غير مفعّل"}</span>
      </div>
      ${item.description || item.reason ? `<p>${esc(item.description || item.reason)}</p>` : ""}
      <div class="admin-meta">آخر تحديث: ${item.updatedAt || item.at ? fmtDate(item.updatedAt || item.at) : "—"}${item.updatedBy ? ` · ${esc(item.updatedBy)}` : ""}</div>
    </article>`;
  }).join("");
  return `
    <h1 class="admin-page-title">مفاتيح الطوارئ</h1>
    <div class="card emergency-readonly-note"><i class="fa-solid fa-shield-halved"></i><span>عرض فقط. لا يوجد مسار آمن لتعديل المفاتيح في إصدار الخادم الحالي.</span></div>
    <div class="card list-search-card"><i class="fa-solid fa-magnifying-glass"></i><input aria-label="بحث في مفاتيح الطوارئ" placeholder="بحث..." value="${esc(f.q || "")}" oninput="window.__adminDebouncedFilter('kill_switches','q',this.value)"></div>
    ${items || emptyBox("لا توجد مفاتيح طوارئ")}${moreBtn("kill_switches", filtered.length, limit)}`;
}

/* ═══ Register views ═══ */
window.__damanViewRegistry = window.__damanViewRegistry || {};
Object.assign(window.__damanViewRegistry, {
  analytics: viewAnalytics,
  reports: viewReports,
  chats: viewChats,
  notify: viewNotify,
  payment: viewPayment,
  promos: viewPromos,
  settings: viewSettings,
  logs: viewLogs,
  support_requests: viewSupportRequests,
  referrals: viewReferrals,
  kill_switches: viewKillSwitches
});

/* ═══ Global action handlers ═══ */
window.__adminSaveSettings = async () => {
  const payload = {
    commission: Number($("s-commission").value),
    proPrice: Number($("s-proPrice").value),
    proDurationDays: Number($("s-proDurationDays").value),
    minDeposit: Number($("s-minDeposit").value),
    maxDeposit: Number($("s-maxDeposit").value),
    minWithdraw: Number($("s-minWithdraw").value),
    maxWithdraw: Number($("s-maxWithdraw").value),
    autoReleaseHours: Number($("s-autoReleaseHours").value),
    transferTtlMinutes: Number($("s-transferTtlMinutes").value),
    tickerText: $("s-tickerText").value.trim(),
    games: $("s-games").value.split(",").map(x => x.trim()).filter(Boolean),
    servers: $("s-servers").value.split(",").map(x => x.trim()).filter(Boolean),
    requireKycForWithdraw: $("s-requireKycForWithdraw").checked,
    referralEnabled: $("s-referralEnabled").checked,
    referralReward: Number($("s-referralReward").value),
    referralMinDeal: Number($("s-referralMinDeal").value),
    referralTrigger: $("s-referralTrigger").value
  };
  if (!await ask("حفظ الإعدادات؟")) return;
  try {
    loading("جارٍ الحفظ...");
    await api("/settings", payload, { idem: idemKey("set") });
    loadingClose();
    toast("تم الحفظ");
    window.__damanRender();
  } catch (e) { loadingClose(); alertErr(e); }
};

/* v1.6.4: 1000-user warning */
window.__adminAddAdmin = async () => {
  if (!window.Swal) return;
  const r = await Swal.fire({
    title: "إضافة مشرف جديد",
    html: `<input id="a-email" class="swal2-input" placeholder="بريد المستخدم (يجب أن يكون مسجلاً)" dir="ltr">
           <p style="font-size:11px;color:var(--text-3);margin:8px 0">⚠️ يبحث في آخر 1000 مستخدم فقط. للمستخدمين الأقدم، استخدم UID من Firebase Console.</p>
           <select id="a-role" class="swal2-select">
             <option value="super_admin">مدير عام</option>
             <option value="accountant">محاسب</option>
             <option value="support">دعم فني</option>
           </select>`,
    showCancelButton: true, confirmButtonText: "إضافة", cancelButtonText: "إلغاء",
    preConfirm: () => {
      const email = document.getElementById("a-email").value.trim().toLowerCase();
      const role = document.getElementById("a-role").value;
      if (!email) { Swal.showValidationMessage("أدخل البريد"); return false; }
      return { email, role };
    }
  });
  if (!r.isConfirmed) return;
  try {
    loading("جارٍ البحث عن المستخدم...");
    const users = await dbList("users", 1000);
    const target = users.find(u => (u.email || "").toLowerCase() === r.value.email);
    loadingClose();
    if (!target) return alertErr(new Error("لم يُعثر على مستخدم بهذا البريد. يجب أن يكون مسجلاً أولاً."));
    loading("جارٍ الإضافة...");
    await api("/admin-add", { uid: target.id, role: r.value.role }, { idem: idemKey("adm_add") });
    loadingClose();
    toast("تمت الإضافة");
    window.__damanRender();
  } catch (e) { loadingClose(); alertErr(e); }
};

window.__adminChangeAdminRole = async (uid, currentRole) => {
  if (!window.Swal) return;
  const r = await Swal.fire({
    title: "تغيير الدور",
    input: "select",
    inputOptions: { super_admin: "مدير عام", accountant: "محاسب", support: "دعم فني" },
    inputValue: currentRole,
    showCancelButton: true, confirmButtonText: "حفظ", cancelButtonText: "إلغاء"
  });
  if (!r.isConfirmed) return;
  try {
    loading();
    await api("/admin-add", { uid, role: r.value }, { idem: idemKey("adm_role") });
    loadingClose();
    toast("تم التحديث");
    window.__damanRender();
  } catch (e) { loadingClose(); alertErr(e); }
};

window.__adminRemoveAdmin = async (uid) => {
  if (!await ask("حذف هذا المشرف؟")) return;
  alertErr(new Error("لحذف مشرف: افتح Firebase Console → Realtime Database → admins → احذف UID. (هذه العملية نادرة ولأمان أعلى)."));
};

/* Chat actions */
window.__adminChatSend = async (chatId, text) => {
  if (!SAFE_CHAT_ID.test(String(chatId || ""))) return alertErr(new Error("معرّف دردشة غير صالح"));
  try {
    await api("/admin-chat-send", { chatId, text }, { idem: idemKey("adm_msg") });
  } catch (e) { alertErr(e); }
};

window.__adminChatClose = async (chatId) => {
  if (!await ask("إغلاق هذه الدردشة؟")) return;
  try {
    loading();
    await api("/admin-close-chat", { chatId, reopen: false }, { idem: idemKey("c_close") });
    loadingClose();
    toast("تم الإغلاق");
    window.__damanRender();
  } catch (e) { loadingClose(); alertErr(e); }
};

window.__adminChatReopen = async (chatId) => {
  if (!await ask("إعادة فتح الدردشة؟")) return;
  try {
    loading();
    await api("/admin-close-chat", { chatId, reopen: true }, { idem: idemKey("c_open") });
    loadingClose();
    toast("تمت إعادة الفتح");
    window.__damanRender();
  } catch (e) { loadingClose(); alertErr(e); }
};

window.__adminChatDelete = async (chatId) => {
  if (!await ask("حذف الدردشة نهائياً؟ لا يمكن التراجع!")) return;
  try {
    loading();
    await api("/admin-delete-chat", { chatId }, { idem: idemKey("c_del") });
    loadingClose();
    toast("تم الحذف");
    window.__damanNavigate("chats");
  } catch (e) { loadingClose(); alertErr(e); }
};

/* Broadcast notification */
window.__adminSendBroadcast = async () => {
  const targetUid = $("n-uid").value.trim();
  const title = $("n-title").value.trim();
  const body = $("n-body").value.trim();
  const mode = $("n-mode").value;
  const priority = $("n-priority").value;
  const expiry = $("n-expiry").value;
  const expiresAt = expiry ? new Date(expiry).getTime() : null;
  const oncePerUser = $("n-once").checked;
  if (!title) return alertErr(new Error("العنوان مطلوب"));
  if (!body) return alertErr(new Error("النص مطلوب"));
  if (expiresAt && (!Number.isFinite(expiresAt) || expiresAt <= Date.now())) return alertErr(new Error("تاريخ الانتهاء يجب أن يكون في المستقبل"));
  if (!targetUid && !await ask("إرسال لجميع المستخدمين؟ هذا الإجراء لا يمكن التراجع عنه.")) return;
  try {
    loading("جارٍ الإرسال...");
    const res = await api("/admin-notify", {
      targetUid: targetUid || undefined,
      title, body, mode, popup: mode === "popup", priority, expiresAt, oncePerUser
    }, { idem: idemKey("bcast") });
    /* إشعار الهاتف: للمستخدم المحدد يرسله الخادم تلقائياً، وللجميع على دفعات */
    let devices = null;
    if (!targetUid) {
      devices = 0;
      try {
        let cursor = 0;
        while (cursor !== null) {
          const step = await api("/push-broadcast", { title, body, cursor });
          devices += step.sent; cursor = step.next;
        }
      } catch (e) { console.warn("[push]", e.message); toast("وصل داخل الموقع، وتعذر إكمال إشعارات الهاتف", "warning"); }
    }
    loadingClose();
    toast(`تم الإرسال (${res.sent} مستلم${devices === null ? "" : `، ${devices} جهاز`})`);
    $("n-uid").value = ""; $("n-title").value = ""; $("n-body").value = "";
  } catch (e) { loadingClose(); alertErr(e); }
};

/* Payment save */
window.__adminSavePayment = async (id) => {
  const accountName = $(`pm-${id}-name`).value.trim();
  const accountNumber = $(`pm-${id}-num`).value.trim();
  const enabled = $(`pm-${id}-en`).checked;
  if (!accountName) return alertErr(new Error("اسم الحساب مطلوب"));
  if (!accountNumber) return alertErr(new Error("رقم الحساب مطلوب"));
  try {
    loading();
    await api("/payment-methods", { id, accountName, accountNumber, enabled }, { idem: idemKey("pm") });
    loadingClose();
    toast("تم الحفظ");
    window.__damanRender();
  } catch (e) { loadingClose(); alertErr(e); }
};

/* Promo create */
window.__adminCreatePromo = async () => {
  if (!window.Swal) return;
  const r = await Swal.fire({
    title: "إنشاء كوبون",
    html: `<input id="pc-code" class="swal2-input" placeholder="DMN-XXXXXX" dir="ltr" maxlength="20">
           <input id="pc-amount" class="swal2-input" placeholder="القيمة (ج)" type="number" min="1">
           <input id="pc-target" class="swal2-input" placeholder="UID مستخدم (اختياري، اتركه فارغاً للجميع)" dir="ltr">
           <input id="pc-expire" class="swal2-input" placeholder="ينتهي بعد (أيام، اختياري)" type="number" min="1">`,
    showCancelButton: true, confirmButtonText: "إنشاء", cancelButtonText: "إلغاء",
    preConfirm: () => {
      const code = document.getElementById("pc-code").value.trim().toUpperCase();
      const amount = Number(document.getElementById("pc-amount").value);
      const targetUser = document.getElementById("pc-target").value.trim();
      const expiresInDays = Number(document.getElementById("pc-expire").value);
      if (!code) { Swal.showValidationMessage("أدخل الكود"); return false; }
      if (!/^DMN-[A-Z0-9]{4,10}$/.test(code)) { Swal.showValidationMessage("الصيغة: DMN-XXXXXX"); return false; }
      if (!Number.isInteger(amount) || amount < 1) { Swal.showValidationMessage("مبلغ غير صالح"); return false; }
      return { code, amount, targetUser: targetUser || null, expiresInDays: expiresInDays || null };
    }
  });
  if (!r.isConfirmed) return;
  try {
    loading("جارٍ الإنشاء...");
    const res = await api("/admin-credit-promo", r.value, { idem: idemKey("promo") });
    loadingClose();
    toast("تم إنشاء الكوبون");
    Swal.fire({ icon: "success", title: "الكود", html: `<b style="font-size:22px;letter-spacing:2px" dir="ltr">${esc(res.code)}</b><br><span style="font-size:12px;color:var(--text-3)">القيمة: ${fmtSDG(r.value.amount)}</span>`, showConfirmButton: true, confirmButtonText: "نسخ", showCancelButton: true, cancelButtonText: "إغلاق" })
      .then(x => { if (x.isConfirmed) window.__adminCopy(res.code); });
    window.__damanRender();
  } catch (e) { loadingClose(); alertErr(e); }
};

/* ═══ Global search ═══ */
let gsearchData = { users: [], posts: [] };
let gsearchGen = 0;
window.__adminClearSearch = () => { gsearchGen++; gsearchData = { users: [], posts: [] }; };

async function openGlobalSearch() {
  const el = $("gsearch");
  if (!el) return;
  el.classList.remove("hidden");
  const input = $("gsearch-input");
  input.value = "";
  input.focus();
  $("gsearch-results").innerHTML = `<p style="text-align:center;color:var(--text-4);padding:20px;font-size:12px">اكتب للبحث...</p>`;

  const gen = gsearchGen;
  const [users, posts] = await Promise.all([dbList("users", 500), dbList("posts", 300)]);
  if (gen !== gsearchGen) return;
  gsearchData = { users, posts };
}

function performSearch(q) {
  if (!q || q.length < 2) return [];
  const lq = q.toLowerCase();
  const results = [];
  gsearchData.users.forEach(u => {
    if ((u.name || "").toLowerCase().includes(lq) || (u.email || "").toLowerCase().includes(lq) || u.id.toLowerCase().includes(lq)) {
      results.push({ type: "user", id: u.id, title: u.name || "مستخدم", sub: u.email || u.id });
    }
  });
  gsearchData.posts.forEach(p => {
    if ((p.game || "").toLowerCase().includes(lq) || (p.sellerName || "").toLowerCase().includes(lq)) {
      results.push({ type: "post", id: p.id, title: p.game || "إعلان", sub: `${p.sellerName || ""} · ${fmtSDG(p.price)}` });
    }
  });
  return results.slice(0, 12);
}

function renderSearchResults(results, q) {
  const box = $("gsearch-results");
  if (!q || q.length < 2) {
    box.innerHTML = `<p style="text-align:center;color:var(--text-4);padding:20px;font-size:12px">اكتب حرفين على الأقل...</p>`;
    return;
  }
  if (!results.length) {
    box.innerHTML = `<p style="text-align:center;color:var(--text-4);padding:20px;font-size:12px">لا نتائج</p>`;
    return;
  }
  box.innerHTML = results.map(r => `
    <div class="gsearch-item" onclick="window.__adminSearchOpen('${jsa(r.type)}','${jsa(r.id)}')">
      <div class="gsearch-item-icon"><i class="fa-solid ${r.type === "user" ? "fa-user" : "fa-rectangle-list"}"></i></div>
      <div style="flex:1;min-width:0">
        <div class="gsearch-item-title">${esc(r.title)}</div>
        <div class="gsearch-item-sub">${esc(r.sub)}</div>
      </div>
    </div>`).join("");
}

function closeGlobalSearch() {
  $("gsearch")?.classList.add("hidden");
}

window.__adminSearchOpen = (type, id) => {
  closeGlobalSearch();
  if (type === "user") window.__adminUserInfo(id);
  else if (type === "post") window.__adminPostInfo(id);
};

(function initSearch() {
  setTimeout(() => {
    const inp = $("gsearch-input");
    if (inp) {
      let deb;
      inp.addEventListener("input", () => {
        clearTimeout(deb);
        deb = setTimeout(() => {
          const q = inp.value.trim();
          const results = performSearch(q);
          renderSearchResults(results, q);
        }, 200);
      });
      inp.addEventListener("keydown", (e) => {
        if (e.key === "Escape") closeGlobalSearch();
      });
    }
    $("gsearch")?.querySelector(".gsearch-backdrop")?.addEventListener("click", closeGlobalSearch);
    $("btn-search")?.addEventListener("click", openGlobalSearch);
    document.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "k") {
        e.preventDefault();
        openGlobalSearch();
      }
      if (e.key === "Escape") closeGlobalSearch();
    });
  }, 500);
})();

/* ═══ Chat cleanup ═══ */
window.__damanChatCleanup = () => {
  chatGen++;
  if (currentChatUnsub) { try { currentChatUnsub(); } catch {} currentChatUnsub = null; }
};

if (state.admin && typeof window.__damanRender === "function") {
  window.__damanRender();
}
