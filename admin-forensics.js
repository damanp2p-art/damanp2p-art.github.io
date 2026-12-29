/* Image inspection for KYC review. Results are hints for the reviewer, never proof. */
const el = (tag, css = "", text = "") => { const n = document.createElement(tag); n.style.cssText = css; n.textContent = text; return n; };
const load = async (ref) => { const url = ref.startsWith("private:") ? await window.__resolvePrivate(ref) : ref; return new Promise((ok, no) => { const i = new Image(); i.crossOrigin = "anonymous"; i.onload = () => ok(i); i.onerror = no; i.src = url.startsWith("data:") ? url : url + (url.includes("?") ? "&" : "?") + "cors=1"; }); };
function canvasOf(img, w = img.naturalWidth, h = img.naturalHeight, filter = "none") {
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const x = c.getContext("2d", { willReadFrequently: true }); x.filter = filter; x.drawImage(img, 0, 0, w, h);
  return [c, x];
}
/* Difference between the image and a recompressed (ela) or blurred (noise) copy, amplified */
async function analyse(url, mode) {
  const img = await load(url);
  const [c, x] = canvasOf(img);
  let other = img;
  if (mode === "ela") { other = new Image(); other.src = c.toDataURL("image/jpeg", 0.9); await other.decode(); }
  const a = x.getImageData(0, 0, c.width, c.height);
  const b = canvasOf(other, c.width, c.height, mode === "noise" ? "blur(2px)" : "none")[1].getImageData(0, 0, c.width, c.height);
  for (let i = 0; i < a.data.length; i += 4) for (let k = 0; k < 3; k++) a.data[i + k] = Math.min(255, Math.abs(a.data[i + k] - b.data[i + k]) * (mode === "ela" ? 18 : 8));
  x.putImageData(a, 0, 0);
  return c.toDataURL("image/png");
}
async function similarity(urls) {
  const g = await Promise.all(urls.map(async (u) => canvasOf(await load(u), 32, 32)[1].getImageData(0, 0, 32, 32).data));
  return g.slice(1).map((d, n) => { let s = 0; for (let i = 0; i < d.length; i += 4) s += Math.abs(d[i + 1] - g[n][i + 1]); return s / 1024; });
}

function open(url, all) {
  const v = { zoom: 1, rot: 0, flip: 1, bright: 100, contrast: 100, invert: 0 };
  let current = url;
  const root = el("div", "position:fixed;inset:0;z-index:100000;background:#000;color:#fff;display:flex;flex-direction:column;padding:env(safe-area-inset-top,0px) 0 env(safe-area-inset-bottom,0px);font-size:12px");
  root.dataset.admViewer = "1"; // يُغلق عند انتهاء جلسة المشرف
  const bar = el("div", "display:flex;gap:6px;overflow-x:auto;padding:8px;flex:none");
  const stage = el("div", "flex:1;min-height:0;overflow:auto;display:flex;touch-action:pan-x pan-y");
  const pic = el("img", "margin:auto;max-width:100%;max-height:100%;transition:transform .1s");
  const info = el("div", "padding:6px 10px;line-height:1.7;flex:none;color:#d4d4d8");
  const sliders = el("div", "display:grid;grid-template-columns:auto 1fr;gap:4px 8px;padding:6px 10px;flex:none");
  const strip = el("div", "display:flex;gap:6px;overflow-x:auto;padding:8px;flex:none");
  const paint = () => {
    pic.style.transform = `rotate(${v.rot}deg) scaleX(${v.flip})`;
    pic.style.maxWidth = pic.style.maxHeight = v.zoom === 1 ? "100%" : "none";
    pic.style.width = v.zoom === 1 ? "auto" : `${v.zoom * 100}%`;
    pic.style.filter = `brightness(${v.bright}%) contrast(${v.contrast}%) invert(${v.invert})`;
  };
  const show = (u) => {
    current = u; pic.src = u;
    pic.onload = () => {
      if (pic.src.startsWith("data:")) return;
      const w = pic.naturalWidth, h = pic.naturalHeight;
      info.textContent = `الأبعاد ${w}×${h}` + (h / w > 1.9 ? " — ⚠️ أبعاد شاشة هاتف، قد تكون لقطة شاشة" : "") + (Math.max(w, h) < 600 ? " — ⚠️ دقة منخفضة" : "");
    };
    paint();
  };
  const button = (label, fn) => { const b = el("button", "flex:none;padding:8px 12px;border-radius:8px;border:1px solid #444;background:#18181b;color:#fff;font:inherit", label); b.type = "button"; b.onclick = fn; bar.append(b); };
  const run = async (mode, note) => {
    info.textContent = "جارٍ التحليل...";
    try { pic.src = await analyse(current, mode); info.textContent = note; }
    catch { info.textContent = "تعذر التحليل: خادم الصور لم يسمح بقراءة الصورة."; }
  };
  button("✕ إغلاق", () => root.remove());
  button("تدوير", () => { v.rot += 90; paint(); });
  button("عكس", () => { v.flip *= -1; paint(); });
  button("سالب", () => { v.invert = v.invert ? 0 : 1; paint(); });
  button("الأصل", () => show(current));
  button("ELA", () => run("ela", "ELA: منطقة تلمع بشكل مختلف كثيراً عن محيطها قد تكون معدّلة. الحواف والنصوص تلمع طبيعياً."));
  button("الضجيج", () => run("noise", "الضجيج: ابحث عن مستطيلات ملساء أو مختلفة النسيج حول الاسم والرقم والصورة."));
  button("فرق اللقطات", async () => {
    const selfies = all.filter((x) => x.selfie).map((x) => x.url);
    if (selfies.length < 2) { info.textContent = "لا توجد لقطات متعددة لهذا الطلب."; return; }
    try {
      const d = await similarity(selfies);
      info.textContent = `الاختلاف بين اللقطات: ${d.map((n) => n.toFixed(1)).join(" ، ")}` + (d.every((n) => n < 4) ? " — ⚠️ شبه متطابقة، قد تكون صورة ثابتة أمام الكاميرا" : " — توجد حركة بينها");
    } catch { info.textContent = "تعذر المقارنة: خادم الصور لم يسمح بقراءة الصور."; }
  });
  [["تكبير", "zoom", 1, 5, 0.25], ["سطوع", "bright", 40, 220, 5], ["تباين", "contrast", 40, 260, 5]].forEach(([label, key, min, max, step]) => {
    const r = el("input", "width:100%"); Object.assign(r, { type: "range", min, max, step }); r.value = v[key];
    r.oninput = () => { v[key] = Number(r.value); paint(); };
    sliders.append(el("span", "", label), r);
  });
  all.forEach((x) => { const t = el("img", "width:52px;height:52px;object-fit:cover;border-radius:6px;border:1px solid #555;flex:none"); t.src = x.url; t.onclick = () => show(x.url); strip.append(t); });
  stage.append(pic); root.append(bar, stage, info, sliders, strip); document.body.append(root);
  show(url);
}

/* Replaces the simple zoom: gathers every thumbnail shown next to the tapped one */
window.__adminZoom = (url) => {
  const thumb = [...document.querySelectorAll("img")].find((i) => (i.dataset.ref || i.getAttribute("src")) === url);
  const urls = thumb ? [...thumb.parentElement.querySelectorAll("img")].map((i) => i.dataset.ref || i.getAttribute("src")) : [url];
  open(url, urls.map((u) => ({ url: u, selfie: thumb?.parentElement.dataset.selfies?.split(" ").includes(u) })));
};
