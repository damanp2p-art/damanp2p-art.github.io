/* DAMAN P2P • أداة قص الصورة: إطار ثابت، سحب وتكبير باللمس أو الشريط. تُصدّر JPEG مربعة. */
const OUT = 600, MAX_ZOOM = 4;

export function openCropper(file) {
  let cancel = () => {};
  const promise = new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const root = document.createElement("div");
    root.className = "crop-overlay";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-label", "تأطير الصورة");
    root.innerHTML = `
      <div class="crop-top"><b>حرّك الصورة داخل الإطار</b></div>
      <div class="crop-stage"><div class="crop-frame"><img alt="" draggable="false"></div></div>
      <div class="crop-zoom" dir="ltr">
        <i class="fa-solid fa-magnifying-glass-minus" aria-hidden="true"></i>
        <input type="range" min="1" max="${MAX_ZOOM}" step="0.01" value="1" aria-label="تكبير">
        <i class="fa-solid fa-magnifying-glass-plus" aria-hidden="true"></i>
      </div>
      <div class="crop-actions">
        <button type="button" class="btn btn-ghost" data-crop="cancel">إلغاء</button>
        <button type="button" class="btn btn-ghost" data-crop="reset"><i class="fa-solid fa-rotate-left"></i> إعادة ضبط</button>
        <button type="button" class="btn btn-primary" data-crop="ok">اعتماد</button>
      </div>`;
    const stage = root.querySelector(".crop-stage"), frame = root.querySelector(".crop-frame");
    const img = root.querySelector("img"), range = root.querySelector("input");
    const pointers = new Map();
    let size = 0, base = 1, zoom = 1, x = 0, y = 0, done = false;

    const close = (result, error) => {
      if (done) return;
      done = true;
      URL.revokeObjectURL(url);
      root.remove();
      if (error) reject(error); else resolve(result);
    };
    cancel = () => close(null);

    const paint = () => {
      const s = base * zoom, w = img.naturalWidth * s, h = img.naturalHeight * s;
      x = Math.min(0, Math.max(size - w, x));
      y = Math.min(0, Math.max(size - h, y));
      img.style.width = w + "px";
      img.style.height = h + "px";
      img.style.transform = `translate(${x}px, ${y}px)`;
      range.value = zoom;
    };
    /* التكبير حول نقطة داخل الإطار حتى لا تقفز الصورة */
    const zoomTo = (next, cx = size / 2, cy = size / 2) => {
      const z = Math.max(1, Math.min(MAX_ZOOM, next));
      x = cx - (cx - x) * (z / zoom);
      y = cy - (cy - y) * (z / zoom);
      zoom = z;
      paint();
    };
    const reset = () => {
      size = frame.clientWidth;
      base = Math.max(size / img.naturalWidth, size / img.naturalHeight);
      zoom = 1;
      x = (size - img.naturalWidth * base) / 2;
      y = (size - img.naturalHeight * base) / 2;
      paint();
    };

    const center = () => {
      const p = [...pointers.values()];
      return p.length > 1
        ? { x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2, d: Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) }
        : { x: p[0].x, y: p[0].y, d: 0 };
    };
    stage.addEventListener("pointerdown", (e) => {
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { stage.setPointerCapture(e.pointerId); } catch {}
    });
    stage.addEventListener("pointermove", (e) => {
      if (!pointers.has(e.pointerId)) return;
      const before = center();
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const after = center();
      x += after.x - before.x;
      y += after.y - before.y;
      const rect = frame.getBoundingClientRect();
      if (before.d && after.d) zoomTo(zoom * (after.d / before.d), after.x - rect.left, after.y - rect.top);
      else paint();
    });
    const lift = (e) => pointers.delete(e.pointerId);
    stage.addEventListener("pointerup", lift);
    stage.addEventListener("pointercancel", lift);
    stage.addEventListener("wheel", (e) => { e.preventDefault(); zoomTo(zoom + (e.deltaY < 0 ? 0.15 : -0.15)); }, { passive: false });
    range.addEventListener("input", () => zoomTo(Number(range.value)));

    root.addEventListener("click", (e) => {
      const act = e.target.closest("[data-crop]")?.dataset.crop;
      if (act === "cancel") close(null);
      if (act === "reset") reset();
      if (act === "ok") {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = OUT;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, OUT, OUT);
        const s = base * zoom;
        ctx.drawImage(img, -x / s, -y / s, size / s, size / s, 0, 0, OUT, OUT);
        canvas.toBlob((blob) => blob ? close(blob) : close(null, new Error("تعذر قص الصورة")), "image/jpeg", 0.92);
      }
    });

    img.addEventListener("load", reset);
    img.addEventListener("error", () => close(null, new Error("تعذر فتح الصورة")));
    document.body.appendChild(root);
    img.src = url;
  });
  return { promise, cancel: () => cancel() };
}
