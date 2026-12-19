// Custom date + time picker. Replaces every <input type="datetime-local"> with a themed popup.
// The original input stays in the DOM (hidden) and keeps the same "YYYY-MM-DDTHH:mm" value,
// so existing code (el.value = ..., el.value, change/input events) works unchanged.
(() => {
  const pad = (n) => String(n).padStart(2, '0');
  const fmtVal = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const parseVal = (v) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(v || '');
    return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : null;
  };
  const fmtShow = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}  ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const LOCALE = navigator.language || 'en';
  const monthName = (y, m) => new Date(y, m, 1).toLocaleDateString(LOCALE, { month: 'long', year: 'numeric' });
  // Monday-first weekday labels in the browser's language
  const WEEKDAYS = [...Array(7)].map((_, i) => new Date(2024, 0, 1 + i).toLocaleDateString(LOCALE, { weekday: 'short' }).slice(0, 2));
  const ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="3"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>';

  let pop = null, active = null; // one popup at a time

  function closePop() {
    if (!pop) return;
    pop.remove(); pop = null;
    active?.field.classList.remove('open'); active = null;
    document.removeEventListener('mousedown', onOutside, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', closePop);
  }
  const onOutside = (e) => { if (pop && !pop.contains(e.target) && !active.field.contains(e.target)) closePop(); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); closePop(); } };

  function openPop(ctl) {
    if (active === ctl) return closePop();
    closePop();
    active = ctl;
    ctl.field.classList.add('open');
    const base = parseVal(ctl.input.value) || new Date(Date.now() + 3600e3);
    const st = { y: base.getFullYear(), m: base.getMonth(), sel: new Date(base), hasValue: !!parseVal(ctl.input.value) };

    pop = document.createElement('div');
    pop.className = 'dtp';
    pop.innerHTML = `
      <div class="dtp-cal">
        <div class="dtp-head"><button type="button" class="dtp-nav" data-nav="-1" aria-label="Previous month">‹</button>
          <div class="dtp-title"></div><button type="button" class="dtp-nav" data-nav="1" aria-label="Next month">›</button></div>
        <div class="dtp-wd">${WEEKDAYS.map((w) => `<span>${w}</span>`).join('')}</div>
        <div class="dtp-days"></div>
      </div>
      <div class="dtp-time">
        <div class="dtp-col" data-col="h"></div>
        <div class="dtp-col" data-col="m"></div>
      </div>
      <div class="dtp-foot"><button type="button" class="dtp-link" data-act="now">Now</button>
        <span class="dtp-sum"></span><button type="button" class="dtp-ok" data-act="ok">Done</button></div>`;
    document.body.appendChild(pop);

    const commit = () => {
      ctl.input.value = fmtVal(st.sel);
      ctl.input.dispatchEvent(new Event('input', { bubbles: true }));
      ctl.input.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const renderDays = () => {
      pop.querySelector('.dtp-title').textContent = monthName(st.y, st.m);
      const first = new Date(st.y, st.m, 1), offset = (first.getDay() + 6) % 7; // Monday first
      const start = new Date(st.y, st.m, 1 - offset), today = new Date();
      let html = '';
      for (let i = 0; i < 42; i++) {
        const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
        const cls = ['dtp-day',
          d.getMonth() !== st.m ? 'out' : '',
          d.toDateString() === today.toDateString() ? 'today' : '',
          st.hasValue && d.toDateString() === st.sel.toDateString() ? 'sel' : ''].join(' ');
        html += `<button type="button" class="${cls}" data-d="${d.getFullYear()}-${d.getMonth()}-${d.getDate()}">${d.getDate()}</button>`;
      }
      pop.querySelector('.dtp-days').innerHTML = html;
    };
    const renderTime = (scroll) => {
      for (const [key, n] of [['h', 24], ['m', 60]]) {
        const col = pop.querySelector(`[data-col=${key}]`), cur = key === 'h' ? st.sel.getHours() : st.sel.getMinutes();
        if (!col.children.length) col.innerHTML = [...Array(n)].map((_, i) => `<button type="button" data-v="${i}">${pad(i)}</button>`).join('');
        col.querySelectorAll('.on').forEach((b) => b.classList.remove('on'));
        const b = col.children[cur]; b.classList.add('on');
        if (scroll) col.scrollTop = b.offsetTop - col.clientHeight / 2 + b.offsetHeight / 2;
      }
      pop.querySelector('.dtp-sum').textContent = st.hasValue ? fmtShow(st.sel) : 'Pick a day';
    };
    renderDays(); renderTime(false);

    pop.addEventListener('click', (e) => {
      const t = e.target.closest('button'); if (!t) return;
      if (t.dataset.nav) { st.m += Number(t.dataset.nav); if (st.m < 0) { st.m = 11; st.y--; } if (st.m > 11) { st.m = 0; st.y++; } renderDays(); }
      else if (t.dataset.d) {
        const [y, m, d] = t.dataset.d.split('-').map(Number);
        st.sel.setFullYear(y, m, d); st.y = y; st.m = m; st.hasValue = true; commit(); renderDays(); renderTime(false);
      } else if (t.dataset.v !== undefined) {
        const v = Number(t.dataset.v);
        if (t.parentElement.dataset.col === 'h') st.sel.setHours(v); else st.sel.setMinutes(v);
        st.hasValue = true; commit(); renderDays(); renderTime(false);
      } else if (t.dataset.act === 'now') {
        st.sel = new Date(); st.y = st.sel.getFullYear(); st.m = st.sel.getMonth(); st.hasValue = true; commit(); renderDays(); renderTime(true);
      } else if (t.dataset.act === 'ok') { if (st.hasValue) commit(); closePop(); }
    });

    // position under the field, flip above when there is no room
    const r = ctl.field.getBoundingClientRect(), pw = pop.offsetWidth, ph = pop.offsetHeight;
    let left = Math.min(Math.max(8, r.left), window.innerWidth - pw - 8);
    let top = r.bottom + 6; if (top + ph > window.innerHeight - 8 && r.top - ph - 6 > 8) top = r.top - ph - 6;
    pop.style.left = `${left}px`; pop.style.top = `${Math.max(8, top)}px`;
    renderTime(true);

    document.addEventListener('mousedown', onOutside, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', closePop);
  }

  function upgrade(input) {
    if (input.dataset.dtp) return;
    input.dataset.dtp = '1';
    const proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    const field = document.createElement('div');
    field.className = 'dtp-field'; field.tabIndex = 0; field.setAttribute('role', 'button');
    field.innerHTML = `<span class="dtp-text"></span>${ICON}`;
    const ctl = { input, field };
    const show = () => {
      const d = parseVal(proto.get.call(input));
      const t = field.querySelector('.dtp-text');
      t.textContent = d ? fmtShow(d) : 'Select date & time'; t.classList.toggle('ph', !d);
    };
    // keep the display in sync when other code assigns input.value
    Object.defineProperty(input, 'value', {
      get() { return proto.get.call(this); },
      set(v) { proto.set.call(this, v); show(); },
    });
    input.type = 'hidden';
    input.addEventListener('input', show);
    input.after(field);
    field.addEventListener('click', () => openPop(ctl));
    field.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openPop(ctl); } });
    show();
  }

  const run = () => document.querySelectorAll('input[type="datetime-local"]').forEach(upgrade);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run); else run();
})();