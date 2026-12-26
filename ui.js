/* DAMAN P2P • UI helpers: field errors, notice card, SVG progress ring.
   CSP-safe: no inline handlers; all text is set with textContent. */

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

/* ═══ أخطاء الحقول ═══ */
export function clearFieldError(target) {
  const input = typeof target === "string" ? document.getElementById(target) : target;
  if (!input) return;
  input.removeAttribute("aria-invalid");
  input.removeAttribute("aria-describedby");
  document.getElementById(input.id + "-err")?.remove();
}

export function fieldError(target, msg) {
  const input = typeof target === "string" ? document.getElementById(target) : target;
  if (!input) return;
  clearFieldError(input);
  const note = el("div", "field-err", msg);
  note.id = input.id + "-err";
  note.setAttribute("role", "alert");
  const field = input.closest(".field");
  if (field) field.appendChild(note); else input.after(note);
  input.setAttribute("aria-invalid", "true");
  input.setAttribute("aria-describedby", note.id);
  input.scrollIntoView({ block: "center", behavior: "smooth" });
  input.focus({ preventScroll: true });
  input.classList.remove("shake"); void input.offsetWidth; input.classList.add("shake");
  const clear = () => clearFieldError(input);
  input.addEventListener("input", clear, { once: true });
  input.addEventListener("change", clear, { once: true });
}

/* ═══ بطاقة الرسائل (بدل نافذة X) ═══ */
let noticeTimer = null;

export function closeNotice() {
  clearInterval(noticeTimer);
  document.getElementById("notice-card")?.remove();
}

export function showNotice({ kind = "info", title, text = "", actionLabel = "", onAction = null, wait = 0, ref = "" }) {
  closeNotice();
  const icons = { network: "fa-wifi", wait: "fa-hourglass-half", info: "fa-circle-info" };
  const card = el("section", `notice-card is-${kind}`);
  card.id = "notice-card";
  card.setAttribute("role", "alert");

  const icon = el("div", "notice-icon");
  icon.appendChild(el("i", `fa-solid ${icons[kind] || icons.info}`));
  const body = el("div", "notice-body");
  body.append(el("b", "", title), el("p", "", text));
  const actions = el("div", "notice-actions");

  if (actionLabel && onAction) {
    const act = el("button", "btn btn-primary btn-sm", actionLabel);
    act.type = "button";
    act.addEventListener("click", () => { closeNotice(); onAction(); });
    actions.appendChild(act);
    if (wait > 0) {
      let left = wait;
      const tick = () => {
        act.disabled = left > 0;
        act.textContent = left > 0 ? `${actionLabel} (${left})` : actionLabel;
        if (left-- <= 0) clearInterval(noticeTimer);
      };
      tick();
      noticeTimer = setInterval(tick, 1000);
    }
  }
  const close = el("button", "btn btn-ghost btn-sm", "إغلاق");
  close.type = "button";
  close.addEventListener("click", closeNotice);
  actions.appendChild(close);

  card.append(icon, body);
  if (ref) {
    const row = el("div", "notice-ref");
    const code = el("code", "", ref);
    code.dir = "ltr";
    const copy = el("button", "btn btn-ghost btn-sm", "نسخ");
    copy.type = "button";
    copy.addEventListener("click", () => {
      navigator.clipboard?.writeText(ref).then(() => { copy.textContent = "تم النسخ ✓"; }).catch(() => {});
    });
    const label = el("span", "", "رقم المرجع: ");
    label.appendChild(code);
    row.append(label, copy);
    card.appendChild(row);
  }
  card.appendChild(actions);
  document.body.appendChild(card);
}

/* ═══ حلقة التقدم SVG ═══
   النسبة تقديرية: تتقدم بسرعة ثم تتباطأ ولا تتجاوز 92% قبل رد الخادم. */
const CIRC = 2 * Math.PI * 34;

export function progressRing(title, stages = []) {
  const wrap = el("div", "ring-overlay");
  wrap.setAttribute("role", "status");
  const card = el("div", "ring-card");
  card.innerHTML = `
    <div class="ring">
      <svg viewBox="0 0 80 80" aria-hidden="true">
        <circle class="ring-track" cx="40" cy="40" r="34"></circle>
        <circle class="ring-fill" cx="40" cy="40" r="34" stroke-dasharray="${CIRC}" stroke-dashoffset="${CIRC}"></circle>
      </svg>
      <span class="ring-pct">0%</span>
    </div>
    <b class="ring-title"></b>`;
  card.querySelector(".ring-title").textContent = title;
  let steps = [];
  if (stages.length) {
    const track = el("ol", "stage-track");
    steps = stages.map((s, i) => {
      const li = el("li", i === 0 ? "active" : "", s);
      track.appendChild(li);
      return li;
    });
    card.appendChild(track);
  }
  wrap.appendChild(card);
  document.body.appendChild(wrap);

  const fill = card.querySelector(".ring-fill"), pct = card.querySelector(".ring-pct");
  let value = 0, floor = 0, finished = false;
  const paint = () => {
    fill.style.strokeDashoffset = CIRC * (1 - value / 100);
    pct.textContent = Math.floor(value) + "%";
  };
  const timer = setInterval(() => {
    value = Math.max(value + (92 - value) * 0.035, value + (floor - value) * 0.25);
    paint();
  }, 80);
  const mark = (index) => steps.forEach((li, i) => {
    li.classList.toggle("done", i < index);
    li.classList.toggle("active", i === index);
  });

  return {
    stage(index) {
      mark(index);
      floor = Math.max(floor, (index / Math.max(1, stages.length)) * 90);
    },
    progress(percent) { floor = Math.max(floor, Math.min(92, percent)); },
    done() {
      if (finished) return Promise.resolve();
      finished = true;
      clearInterval(timer);
      value = 100;
      paint();
      mark(steps.length);
      return new Promise((resolve) => setTimeout(() => {
        card.querySelector(".ring").classList.add("ok");
        pct.textContent = "✓";
        setTimeout(() => { wrap.remove(); resolve(); }, 550);
      }, 250));
    },
    fail() {
      finished = true;
      clearInterval(timer);
      wrap.remove();
    }
  };
}

/* يغلّف أي طلب بالحلقة: ✓ عند النجاح، وإغلاق فوري عند الخطأ */
export async function withRing(title, task, stages = []) {
  const ring = progressRing(title, stages);
  try {
    const result = await task(ring);
    await ring.done();
    return result;
  } catch (e) {
    ring.fail();
    throw e;
  }
}
