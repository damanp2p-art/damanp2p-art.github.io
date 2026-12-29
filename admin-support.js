/* DAMAN P2P • دردشة الدعم المباشرة للمشرفين */
import { state, $, esc, jsa, timeAgo, alertErr, toast, api, db, R } from "./admin-utils.js?v=2.2.6";
import { enablePush } from "./push.js?v=2.2.6";
import {
  ref, push, update, onValue, query, orderByChild, limitToLast, increment, serverTimestamp, get, equalTo
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

const ID = /^[A-Za-z0-9_-]{1,128}$/;
let unsubs = [], gen = 0;
function cleanup() { gen++; unsubs.forEach((fn) => { try { fn(); } catch {} }); unsubs = []; }
// اشتراك مؤجل يُلغى إن حدث تنظيف قبل تنفيذه
const later = (fn) => { const g = gen; setTimeout(() => { if (g === gen) fn(); }, 0); };
window.__damanSupportCleanup = cleanup;

const allowed = () => ["owner", "super_admin", "support"].includes(state.admin?.role);
const empty = (text) => `<div class="empty-state"><i class="fa-regular fa-comments"></i><p>${esc(text)}</p></div>`;

const isClosed = (t) => t.status === "closed" || (t.status === "waiting" && Date.now() - t.startedAt > 300000);
const LABEL = { waiting: "بانتظار الرد", open: "مفتوحة", frozen: "مجمّدة", closed: "منتهية" };

async function loadProfile(uid, box, send) {
  box.textContent = "جارٍ جلب البيانات...";
  if (!["owner", "super_admin"].includes(state.admin?.role)) {
    const d = await api("/support-user-summary", { targetUid: uid });
    const list = d.requests.map((x) => `${x.kind} #${x.ref} • ${x.status || "—"}${x.createdAt ? " • " + new Date(x.createdAt).toLocaleDateString("ar-EG") : ""}`);
    box.innerHTML = `<b>${esc(d.name || "مستخدم")}</b><div class="admin-meta">التوثيق: ${esc(d.kycStatus)}${d.suspended ? " • موقوف" : ""}</div>`
      + (list.map((t, i) => `<div class="flex-between"><span class="admin-meta">${esc(t)}</span><button type="button" class="btn btn-ghost" data-i="${i}">إرسال</button></div>`).join("") || `<div class="admin-meta">لا توجد طلبات</div>`);
    box.onclick = (e) => { const b = e.target.closest("[data-i]"); if (b) send("سجل الطلب: " + list[b.dataset.i]); };
    return;
  }
  const by = async (path, field) => Object.entries((await get(query(R(path), orderByChild(field), equalTo(uid)))).val() || {});
  const [u, dep, wd, buy, sell] = await Promise.all([get(R(`users/${uid}`)).then((s) => s.val() || {}), by("deposits", "userId"), by("withdrawals", "userId"), by("deals", "buyerId"), by("deals", "sellerId")]);
  const rows = [["إيداع", dep], ["سحب", wd], ["شراء", buy], ["بيع", sell]].flatMap(([kind, list]) => list.map(([id, x]) => ({ at: x.createdAt || 0, text: `${kind} #${id.slice(-6)} • ${x.amount ?? x.price ?? "—"} ج • ${x.status || "—"}${x.createdAt ? " • " + new Date(x.createdAt).toLocaleDateString("ar-EG") : ""}` }))).sort((a, b) => b.at - a.at).slice(0, 15);
  box.innerHTML = `<b>${esc(u.name || "مستخدم")}</b><div class="admin-meta">${esc([u.email, u.phone].filter(Boolean).join(" • "))}</div><div>الرصيد: ${esc(String(u.balance ?? 0))} ج</div>`
    + (rows.map((r, i) => `<div class="flex-between"><span class="admin-meta">${esc(r.text)}</span><button type="button" class="btn btn-ghost" data-i="${i}">إرسال</button></div>`).join("") || `<div class="admin-meta">لا توجد طلبات</div>`);
  box.onclick = (e) => { const b = e.target.closest("[data-i]"); if (b) send("سجل الطلب: " + rows[b.dataset.i].text); };
}

/* ═══ قائمة التذاكر ═══ */
function ticketList() {
  const filter = state.filters.support_chats?.st || "open";
  const chip = (k, label) => `<button type="button" class="filter-chip ${filter === k ? "active" : ""}" onclick="setFilter('support_chats','st','${k}')">${label}</button>`;
  later(() => {
    unsubs.push(onValue(query(R("support_tickets"), orderByChild("lastAt"), limitToLast(200)), (snap) => {
      const box = $("sup-list");
      if (!box) return;
      const list = Object.entries(snap.val() || {})
        .map(([uid, t]) => ({ uid, ...t }))
        .filter((t) => filter === "all" || (filter === "closed") === isClosed(t))
        .sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0));
      box.innerHTML = list.map((t) => `
        <article class="card" role="button" tabindex="0" style="cursor:pointer" onclick="window.__damanNavigate('support_chats','${jsa(t.uid)}')">
          <div class="flex-between">
            <b>${esc(t.name || "مستخدم")}</b>
            <span class="admin-meta">${t.lastAt ? timeAgo(t.lastAt) : ""}</span>
          </div>
          <div class="flex-between">
            <span class="admin-meta">${esc(t.lastMessage || "")}</span>
            ${t.unreadAdmin > 0 ? `<span class="badge badge-danger">${Number(t.unreadAdmin)} جديدة</span>` : (isClosed(t) ? `<span class="badge badge-neutral">منتهية</span>` : "")}
          </div>
        </article>`).join("") || empty("لا توجد تذاكر");
    }, (e) => { const box = $("sup-list"); if (box) box.innerHTML = empty("تعذر تحميل التذاكر: " + e.message); }));
  });
  return `
    <h1 class="admin-page-title">الدعم المباشر</h1>
    <div class="card filter-card"><div class="filter-chips">${chip("open", "مفتوحة")}${chip("closed", "مغلقة")}${chip("all", "الكل")}</div></div>
    <div id="sup-list">${empty("جارٍ التحميل...")}</div>`;
}

/* ═══ محادثة تذكرة ═══ */
function ticketChat(uid) {
  let status = "open";
  later(() => {
    const input = $("sup-input"), send = $("sup-send"), toggle = $("sup-toggle");
    if (!input) return;
    const ticket = R(`support_tickets/${uid}`);
    const fail = (e) => { const box = $("sup-messages"); if (box) box.innerHTML = empty("تعذر تحميل المحادثة: " + e.message); };

    unsubs.push(onValue(ticket, (snap) => {
      const t = snap.val() || {};
      status = isClosed(t) ? "closed" : t.status || "open";
      $("sup-name").textContent = t.name || "مستخدم";
      $("sup-meta").textContent = LABEL[status] || "";
      input.disabled = send.disabled = $("sup-freeze").disabled = status === "closed";
      const canReopen = status === "closed" && state.admin?.role === "owner";
      toggle.disabled = status === "closed" && !canReopen;
      toggle.textContent = canReopen ? "إعادة فتح" : "إنهاء";
      $("sup-freeze").textContent = status === "frozen" ? "إلغاء التجميد" : "تجميد";
      if (t.unreadAdmin > 0 && document.visibilityState === "visible") update(ticket, { unreadAdmin: 0 }).catch(() => {});
    }, fail));

    unsubs.push(onValue(query(R(`support_messages/${uid}`), limitToLast(200)), (snap) => {
      const box = $("sup-messages");
      if (!box) return;
      const list = Object.values(snap.val() || {}).sort((a, b) => (a.at || 0) - (b.at || 0));
      box.innerHTML = list.map((m) => {
        const mine = m.from === "admin";
        return `<div class="msg-row ${mine ? "me" : "other"}"><div class="msg-bubble ${mine ? "me" : "other"}">${esc(m.text)}<span class="msg-time">${timeAgo(m.at)}</span></div></div>`;
      }).join("") || empty("لا توجد رسائل");
      box.scrollTop = box.scrollHeight;
    }, fail));

    let busy = false;
    const reply = async (record) => {
      const typed = typeof record !== "string";
      const text = (typed ? input.value : record).trim().slice(0, 2000);
      if (!text || busy || status === "closed") return;
      busy = true; if (typed) input.value = "";
      try {
        if (status === "waiting") await api("/support-state", { action: "accept", ticketUid: uid });
        const cid = (await get(R(`support_tickets/${uid}/cid`))).val();
        const key = push(R(`support_messages/${uid}`)).key;
        await update(ref(db), {
          [`support_messages/${uid}/${key}`]: { text, senderId: state.user.uid, from: "admin", at: serverTimestamp(), ...(cid && { cid }) },
          [`support_tickets/${uid}/lastMessage`]: ("الدعم: " + text).slice(0, 80),
          [`support_tickets/${uid}/lastAt`]: serverTimestamp(),
          [`support_tickets/${uid}/unreadAdmin`]: 0,
          [`support_tickets/${uid}/unreadUser`]: increment(1)
        });
        api("/push-message", { supportUid: uid }).catch(() => {});
      } catch (e) { if (typed) input.value = text; alertErr(e); }
      busy = false;
    };
    send.addEventListener("click", reply);
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") reply(); });
    toggle.addEventListener("click", () => {
      if (status === "closed") {
        const reason = (prompt("سبب إعادة الفتح") || "").trim();
        if (reason) api("/support-state", { action: "reopen", ticketUid: uid, reason }).catch(alertErr);
      } else if (confirm("إنهاء المحادثة نهائياً؟")) api("/support-state", { action: "close", ticketUid: uid }).catch(alertErr);
    });
    $("sup-freeze").addEventListener("click", () => api("/support-state", { action: status === "frozen" ? "unfreeze" : "freeze", ticketUid: uid }).catch(alertErr));
    $("sup-info").addEventListener("click", () => { const box = $("sup-profile"); if (box.classList.toggle("hidden")) return; loadProfile(uid, box, reply).catch((e) => { box.textContent = "تعذر جلب البيانات: " + e.message; }); });
  });

  return `
    <div class="chat-shell">
      <div class="chat-header">
        <button type="button" class="icon-btn" onclick="window.__damanNavigate('support_chats')" aria-label="رجوع"><i class="fa-solid fa-arrow-right"></i></button>
        <div class="chat-info">
          <div class="chat-name" id="sup-name">...</div>
          <div class="chat-status" id="sup-meta"></div>
          <div class="admin-meta" dir="ltr" style="cursor:pointer" title="نسخ UID" onclick="window.__adminCopy('${jsa(uid)}')">${esc(uid)}</div>
        </div>
        <button type="button" class="btn btn-ghost" id="sup-info">الملف</button>
        <button type="button" class="btn btn-ghost" id="sup-freeze">تجميد</button>
        <button type="button" class="btn btn-ghost" id="sup-toggle">إنهاء</button>
      </div>
      <div class="card hidden" id="sup-profile" style="max-height:40vh;overflow:auto"></div>
      <div class="chat-messages" id="sup-messages"></div>
      <div class="chat-input-bar">
        <input id="sup-input" placeholder="اكتب ردك..." maxlength="2000">
        <button type="button" class="btn btn-primary" id="sup-send" aria-label="إرسال"><i class="fa-solid fa-paper-plane"></i></button>
      </div>
    </div>`;
}

$("btn-push")?.addEventListener("click", async () => {
  if (!state.user) return;
  try { await enablePush(api); toast("تم تفعيل إشعارات هذا الجهاز"); } catch (e) { alertErr(e); }
});

window.__damanViewRegistry = window.__damanViewRegistry || {};
window.__damanViewRegistry.support_chats = async (uid) => {
  if (!allowed()) throw new Error("لا تملك صلاحية الدعم");
  cleanup();
  return uid && ID.test(uid) ? ticketChat(uid) : ticketList();
};
