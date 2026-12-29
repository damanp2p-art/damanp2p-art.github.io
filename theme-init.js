/* DAMAN P2P • Theme init — must load synchronously before body */
(function () {
  try {
    var saved = localStorage.getItem("daman-theme");
    var prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    if (saved === "dark" || (!saved && prefersDark)) {
      document.documentElement.classList.add("dark");
    } else {
      document.documentElement.classList.remove("dark");
    }
  } catch (e) {}
})();

/* إن لم يبدأ التطبيق (مكتبات خارجية محجوبة) لا نترك الهياكل الفارغة للأبد */
setTimeout(function () {
  var boot = document.querySelector("#app [data-boot]");
  if (!boot) return;
  boot.className = "empty-state error-state";
  boot.innerHTML = '<div class="notice-icon"><i class="fa-solid fa-wifi"></i></div><h3>تعذر تشغيل التطبيق</h3><p>تحقق من الإنترنت أو VPN ثم أعد المحاولة.</p><button type="button" class="btn btn-primary mt-2">إعادة المحاولة</button>';
  boot.querySelector("button").addEventListener("click", function () { location.reload(); });
}, 20000);
