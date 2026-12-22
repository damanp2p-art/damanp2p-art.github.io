/* DAMAN P2P • Theme init — must load synchronously before body */
(function () {
  try {
    var saved = localStorage.getItem("daman-theme");
    var prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    if (saved === "dark" || (!saved && prefersDark)) {
      document.documentElement.classList.add("dark");
    } else if (saved === "light") {
      document.documentElement.classList.remove("dark");
    }
  } catch (e) {}
})();
