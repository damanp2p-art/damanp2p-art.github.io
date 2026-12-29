import { uploadEncryptedPrivateFile } from "./private-file-client.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getDatabase, ref, get } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

const FIREBASE_CONFIG = {
  apiKey: "AIzaSyCmhd2_F0YPz5gMhaUo59iz16WBKwlXm58",
  authDomain: "daman-a1471.firebaseapp.com",
  databaseURL: "https://daman-a1471-default-rtdb.firebaseio.com",
  projectId: "daman-a1471",
  appId: "1:76821040266:web:c79583aefa663084f6b173"
};
const WORKER_URL = "https://daman-api.damanp2p.workers.dev";

const app = initializeApp(FIREBASE_CONFIG);
const auth = getAuth(app);
const db = getDatabase(app);
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));

let currentUser = null;
let currentProfile = null;
let verification = null;

async function api(path, body = {}) {
  const token = await currentUser.getIdToken();
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 30000);
  let r, d;
  try {
    r = await fetch(WORKER_URL + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + token },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    d = await r.json().catch(cause => {
      if (cause?.name === "AbortError") throw cause;
      return {};
    });
  } catch (cause) {
    const timeout = cause?.name === "AbortError";
    const err = new Error(timeout ? "انتهت مهلة الطلب بعد 30 ثانية." : "تعذر الاتصال بالخادم. تحقق من الإنترنت أو VPN.");
    err.code = timeout ? "request_timeout" : "network_error";
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
  if (!r.ok) {
    const messages = {
      403: "رفض الخادم الطلب (403) — تحقق من صلاحيات الحساب.",
      409: "تعارض في حالة الطلب (409) — حدّث الصفحة وحاول مجدداً.",
      429: "طلبات كثيرة (429) — انتظر قليلاً ثم حاول مجدداً."
    };
    const err = new Error(messages[r.status] || d.error || ("فشل الطلب: " + r.status));
    err.code = d.error || `http_${r.status}`;
    err.status = r.status;
    err.requestId = d.requestId || "";
    throw err;
  }
  return d;
}

async function compressAndUpload(file, slot, passphrase) {
  if (!file) throw new Error("لم يتم اختيار صورة");
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error("نوع الصورة غير مدعوم");
  if (file.size > 15 * 1024 * 1024) throw new Error("الصورة كبيرة جداً قبل الضغط");
  const dataUrl = await new Promise((res, rej) => {
    const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => rej(new Error("تعذر قراءة الصورة")); fr.readAsDataURL(file);
  });
  const img = await new Promise((res, rej) => {
    const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error("تعذر فتح الصورة")); i.src = dataUrl;
  });
  const scale = Math.min(1, 1000 / Math.max(img.width, img.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(img.width * scale)); canvas.height = Math.max(1, Math.round(img.height * scale));
  canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", 0.78));
  if (!blob || blob.size > 650000) throw new Error("حجم صورة التوثيق بعد الضغط يتجاوز الحد الآمن؛ اختر صورة أصغر.");
  const result = await uploadEncryptedPrivateFile(api, currentUser.uid, passphrase, blob, "kyc", null, slot);
  if (!result?.url || result.encrypted !== true) throw new Error("لم يؤكد الخادم حفظ الصورة مشفرة");
  return result.url;
}

function renderAuth() {
  $("kyc-app").innerHTML = `
    <div class="auth-card" style="margin:30px auto">
      <div class="auth-logo">D</div>
      <h1 class="auth-title">توثيق الهوية</h1>
      <p class="auth-sub">سجّل الدخول أولاً لتوثيق حسابك.</p>
      <button type="button" class="auth-google" id="btn-login">
        <i class="fa-brands fa-google" style="color:#EA4335"></i> متابعة باستخدام Google
      </button>
    </div>`;
  $("btn-login")?.addEventListener("click", async () => {
    const provider = new GoogleAuthProvider();
    try { await signInWithPopup(auth, provider); }
    catch (e) {
      if (e.code === "auth/popup-blocked") await signInWithRedirect(auth, provider);
    }
  });
}

function renderStatus(status, vf) {
  const map = {
    pending:  { color: "var(--warn-tx)",    bg: "var(--warn-bg)",    label: "قيد المراجعة", icon: "fa-clock" },
    approved: { color: "var(--success-tx)", bg: "var(--success-bg)", label: "موثّق",         icon: "fa-circle-check" },
    rejected: { color: "var(--danger-tx)",  bg: "var(--danger-bg)",  label: "مرفوض",         icon: "fa-circle-xmark" }
  };
  const s = map[status] || { color: "var(--text-3)", bg: "var(--surface-2)", label: "غير موثق", icon: "fa-id-card" };
  return `
    <div class="card" style="text-align:center">
      <div style="width:64px;height:64px;border-radius:16px;background:${s.bg};color:${s.color};display:flex;align-items:center;justify-content:center;margin:0 auto 12px;font-size:26px">
        <i class="fa-solid ${s.icon}"></i>
      </div>
      <h2 style="font-size:18px;font-weight:900;color:${s.color}">${s.label}</h2>
      ${status === "pending" ? `<p style="font-size:13px;color:var(--text-3);margin-top:6px">طلبك بانتظار مراجعة الإدارة.</p>` : ""}
      ${status === "rejected" && vf?.reason ? `<p style="font-size:13px;color:var(--danger-tx);margin-top:6px">السبب: ${esc(vf.reason)}</p>` : ""}
      ${status === "approved" ? `<p style="font-size:13px;color:var(--text-3);margin-top:6px">حسابك موثق ويمكنك السحب والبيع بحدود أعلى.</p>` : ""}
    </div>`;
}

function renderForm(container) {
  container.innerHTML = `
    <div class="card">
      <div class="safety-note">
        <i class="fa-solid fa-shield-halved"></i>
        <div>بياناتك محمية. يُحفظ الرقم الوطني كتجزئة مشفّرة (HMAC) ولا يُخزّن نصاً، والصور لا تُنشر علناً.</div>
      </div>

      <div class="field"><label for="k-name">الاسم الكامل *</label><input id="k-name" maxlength="100" placeholder="الاسم كما في الهوية"></div>
      <div class="field">
        <label for="k-doc">نوع الوثيقة *</label>
        <select id="k-doc">
          <option value="national_id">بطاقة هوية / رقم وطني</option>
          <option value="passport">جواز سفر</option>
        </select>
      </div>
      <div class="field"><label for="k-id">رقم الهوية / الجواز *</label><input id="k-id" dir="ltr" maxlength="30" placeholder="مثال: 1234567890"></div>
      <div class="field"><label for="k-birth">تاريخ الميلاد</label><input id="k-birth" type="date"></div>
      <div class="field"><label for="k-job">العمل</label><input id="k-job" maxlength="80" placeholder="مثال: طالب / موظف"></div>
      <div class="field"><label for="k-addr">السكن</label><input id="k-addr" maxlength="200" placeholder="المدينة، الحي"></div>

      <div class="field"><label>صورة الهوية (الوجه الأمامي) *</label><input type="file" id="k-front" accept="image/jpeg,image/png,image/webp"></div>
      <div class="field"><label>صورة الهوية (الوجه الخلفي)</label><input type="file" id="k-back" accept="image/jpeg,image/png,image/webp"></div>
      <div class="field"><label>صورة السيلفي / التحقق الحي *</label><input type="file" id="k-selfie" accept="image/jpeg,image/png,image/webp"></div>

      <button type="button" class="btn btn-primary btn-block btn-lg" id="k-submit">
        <i class="fa-solid fa-paper-plane"></i> إرسال طلب التوثيق
      </button>
    </div>`;

  $("k-submit")?.addEventListener("click", async () => {
    const fullName = $("k-name").value.trim();
    const docType = $("k-doc").value;
    const idNumber = $("k-id").value.trim();
    const birthDate = $("k-birth").value;
    const job = $("k-job").value.trim();
    const address = $("k-addr").value.trim();
    const fFront = $("k-front").files?.[0];
    const fBack = $("k-back").files?.[0];
    const fSelfie = $("k-selfie").files?.[0];

    if (fullName.length < 3) return Swal.fire("تنبيه", "أدخل الاسم الكامل", "warning");
    if (idNumber.length < 5) return Swal.fire("تنبيه", "أدخل رقم الهوية / الجواز", "warning");
    if (!fFront) return Swal.fire("تنبيه", "ارفع صورة الوجه الأمامي للهوية", "warning");
    if (!fSelfie) return Swal.fire("تنبيه", "ارفع صورة السيلفي", "warning");

    try {
      const passResult = await Swal.fire({
        title: "عبارة مرور التشفير", input: "password", inputLabel: "أدخل عبارة مرور قوية لحماية مفتاح صور التوثيق. لا تُرسل إلى الخادم.",
        inputAttributes: { autocomplete: "new-password", minlength: 12 }, showCancelButton: true,
        confirmButtonText: "بدء التشفير والرفع", cancelButtonText: "إلغاء", inputValidator: value => !value || value.length < 12 ? "استخدم 12 محرفاً على الأقل" : undefined
      });
      if (!passResult.isConfirmed) return;
      const passphrase = passResult.value;
      Swal.fire({ title: "جارٍ تشفير ورفع الصور...", didOpen: () => Swal.showLoading(), showConfirmButton: false, allowOutsideClick: false });
      const idFrontUrl = await compressAndUpload(fFront, "id_front", passphrase);
      const idBackUrl = fBack ? await compressAndUpload(fBack, "id_back", passphrase) : null;
      const selfieUrl = await compressAndUpload(fSelfie, "selfie_1", passphrase);

      Swal.update({ title: "جارٍ إرسال الطلب..." });
      await api("/kyc-submit", {
        fullName, docType, idNumber, birthDate, job, address,
        idFrontUrl, idBackUrl, selfieUrl
      });
      Swal.close();
      Swal.fire({ icon: "success", title: "تم إرسال التوثيق", text: "طلبك قيد مراجعة الإدارة.", confirmButtonText: "حسناً" })
        .then(() => location.reload());
    } catch (e) {
      Swal.close();
      Swal.fire({ icon: "error", title: "تعذر الإرسال", text: e.message || "حدث خطأ", confirmButtonText: "حسناً" });
    }
  });
}

async function loadData() {
  const appEl = $("kyc-app");
  appEl.innerHTML = `<div class="spinner"></div>`;
  const uSnap = await get(ref(db, "users/" + currentUser.uid));
  currentProfile = uSnap.val() || {};
  const vSnap = await get(ref(db, "user_verifications/" + currentUser.uid));
  verification = vSnap.val() || null;
  const status = currentProfile.kycStatus || verification?.status || "none";

  if (status === "pending" || status === "approved") {
    appEl.innerHTML = renderStatus(status, verification);
  } else if (status === "rejected") {
    appEl.innerHTML = renderStatus("rejected", verification) + `<div style="height:12px"></div>`;
    const formWrap = document.createElement("div");
    appEl.appendChild(formWrap);
    renderForm(formWrap);
  } else {
    renderForm(appEl);
  }
}

onAuthStateChanged(auth, async (user) => {
  currentUser = user;
  if (!user) return renderAuth();
  try { await loadData(); }
  catch (e) {
    $("kyc-app").innerHTML = `<div class="empty-state"><i class="fa-solid fa-triangle-exclamation"></i><h3>تعذر التحميل</h3><p>${esc(e.message)}</p></div>`;
  }
});
