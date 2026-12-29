/* DAMAN P2P • تفعيل إشعارات الجهاز (الموقع ولوحة المشرفين) */
export const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent);

async function registration() {
  await navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" });
  return navigator.serviceWorker.ready;
}
export async function pushEnabled() {
  if (!pushSupported() || Notification.permission !== "granted") return false;
  return !!(await (await registration()).pushManager.getSubscription());
}
export async function enablePush(api) {
  try { localStorage.removeItem("pushOff"); } catch {}
  if (!pushSupported()) throw new Error(isIos()
    ? "في الآيفون: من زر المشاركة اختر «إضافة إلى الشاشة الرئيسية»، ثم افتح الموقع من أيقونته وفعّل الإشعارات."
    : "متصفحك لا يدعم الإشعارات. جرّب Chrome.");
  /* طلب الإذن أولاً: يجب أن يكون مباشرة بعد ضغطة المستخدم */
  if (await Notification.requestPermission() !== "granted") throw new Error("الإشعارات مرفوضة. اسمح بها من إعدادات المتصفح لهذا الموقع.");
  const reg = await registration();
  const { publicKey } = await api("/push-key", {});
  const key = Uint8Array.from(atob(publicKey.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  const sub = await reg.pushManager.getSubscription() || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await api("/push-subscribe", { subscription: sub.toJSON() });
}
async function current() {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration("/");
  return (await reg?.pushManager.getSubscription()) || null;
}
export async function disablePush(api) {
  try { localStorage.setItem("pushOff", "1"); } catch {}
  const sub = await current();
  if (!sub) return;
  await api("/push-unsubscribe", { endpoint: sub.endpoint }).catch(() => {});
  await sub.unsubscribe();
}
/* بعد تسجيل الدخول: نربط اشتراك الجهاز بالحساب الحالي */
export async function syncPush(api) {
  const sub = await current();
  if (sub) await api("/push-subscribe", { subscription: sub.toJSON() });
}
/* بعد الخروج: لا تصل إشعارات الحساب السابق لهذا الجهاز */
export async function dropPush() { await (await current())?.unsubscribe(); }
/* تفعيل تلقائي: المتصفح يطلب موافقة المستخدم مرة واحدة عند أول ضغطة */
export function autoPush(api) {
  try { if (localStorage.getItem("pushOff") === "1") return; } catch {}
  if (!pushSupported() || Notification.permission === "denied") return;
  const run = () => enablePush(api).catch(() => {});
  if (Notification.permission === "granted") run();
  else {
    document.addEventListener("click", run, { once: true, capture: true });
    return () => document.removeEventListener("click", run, { capture: true });
  }
}
