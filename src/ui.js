/* ==========================================================================
   Design Bazaar — UI: state, storage, rendering, events
   ========================================================================== */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const app = document.getElementById('app');

const S = {
  ws: { systems: {}, order: [] },
  view: 'library', sysId: null, section: 'overview',
  wizard: null, comp: 'button', play: { variant: 'primary', size: 'md', state: 'default' },
  previewMode: 'split', cvd: 'none', exportFmt: 'md', bumpNote: '',
  briefOptions: null, briefSeed: 0, extract: null, compTab: 'design', navOpen: false, navGroups: { foundations: true, components: false }, theme: document.documentElement.getAttribute('data-app-theme') || 'dark', applyStyle: true, dialog: null, saveState: 'idle'
};
const cur = () => S.ws.systems[S.sysId];
let ver = 0, _T = null, _V = null, _tv = -1;
function tokens() { if (_tv !== ver || !_T) { _T = buildTokens(cur()); _V = validate(cur(), _T); _tv = ver; } return _T; }
function vres() { tokens(); return _V; }
function touch() { ver++; const s = cur(); if (s) { s.updatedAt = new Date().toISOString(); Store.queue(s); } }

/* ---------------- storage: Claude account (db) → browser → memory ---------------- */
const LS_KEY = 'designbazaar.workspace.v1';
const Store = {
  mode: 'memory', db: null, uid: null, timers: {}, writing: {}, again: {}, warned: false,
  loadLocal() {
    try { const raw = localStorage.getItem(LS_KEY); this.mode = 'local'; return raw ? JSON.parse(raw) : null; }
    catch (e) { this.mode = 'memory'; return null; }
  },
  saveLocal() {
    if (this.mode === 'memory') return;
    try { localStorage.setItem(LS_KEY, JSON.stringify({ systems: S.ws.systems, order: S.ws.order })); }
    catch (e) { if (this.mode === 'local') { this.mode = 'memory'; updateChip(); toast('This browser could not save your work. Export it to keep it.', 'error'); } }
  },
  queue(sys) {
    this.saveLocal();
    if (this.mode !== 'cloud') { setSave('saved'); return; }
    setSave('saving');
    clearTimeout(this.timers[sys.id]);
    this.timers[sys.id] = setTimeout(() => this.push(sys.id), 900);
  },
  ref(id) { return this.db.collection('data/users/' + this.uid).doc(id); },
  async push(id) {
    if (this.mode !== 'cloud') return;
    if (this.writing[id]) { this.again[id] = true; return; }
    const sys = S.ws.systems[id];
    if (!sys) return;
    this.writing[id] = true;
    try {
      await this.ref(id).set({ sys: clone(sys), name: sys.name, updatedAt: sys.updatedAt });
      setSave('saved');
    } catch (e) {
      if (e && e.code === 'unavailable' && !this.retried) { this.retried = true; setTimeout(() => { this.retried = false; this.push(id); }, 800 + Math.random() * 800); }
      else {
        setSave('error');
        if (e && (e.code === 'invalid_argument' || e.code === 'revoked' || e.code === 'not_granted')) { this.mode = this.loadLocal() !== undefined ? 'local' : 'memory'; updateChip(); }
        if (!this.warned) { this.warned = true; toast(e && e.code === 'quota_exceeded' ? 'Your account storage is full. Delete a design system or export it.' : 'Could not save to your account; changes are kept in this browser.', 'error'); }
      }
    }
    this.writing[id] = false;
    if (this.again[id]) { this.again[id] = false; this.push(id); }
  },
  async remove(id) {
    this.saveLocal();
    if (this.mode === 'cloud') { try { await this.ref(id).delete(); } catch (e) { toast('Could not delete it from your account. Try again.', 'error'); } }
  },
  async connect() {
    const C = window.claude;
    if (!C || typeof C.use !== 'function') return;
    try {
      const [db, user] = await Promise.all([C.use('db'), C.use('user')]);
      if (!db || !user) return;
      const id = await user.id();
      if (!id) return;
      this.db = db; this.uid = id;
      const snap = await Promise.race([db.collection('data/users/' + id).get(), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 10000))]);
      const remote = {};
      snap.docs.forEach(d => { const v = d.data(); if (v && v.sys) remote[d.id] = normalizeSystem(clone(v.sys)); });
      this.mode = 'cloud';
      Object.values(remote).forEach(r => {
        const l = S.ws.systems[r.id];
        if (!l || (r.updatedAt || '') >= (l.updatedAt || '')) S.ws.systems[r.id] = r;
        if (!S.ws.order.includes(r.id)) S.ws.order.push(r.id);
      });
      Object.values(S.ws.systems).forEach(l => { const r = remote[l.id]; if (!r || (l.updatedAt || '') > (r.updatedAt || '')) this.push(l.id); });
      this.saveLocal();
      ver++;
      const a = document.activeElement;
      if (!a || !/INPUT|TEXTAREA|SELECT/.test(a.tagName)) render(true); else updateChip();
    } catch (e) { /* stay in browser storage */ }
  }
};
function persistAll() { Store.saveLocal(); if (Store.mode === 'cloud') S.ws.order.forEach(id => Store.push(id)); }
function setSave(s) { S.saveState = s; updateChip(); }
function chipHtml() {
  const m = Store.mode;
  const txt = m === 'cloud' ? (S.saveState === 'saving' ? 'Saving to your account…' : 'Saved to your account') : m === 'local' ? 'Saved in this browser' : 'Not saved — export to keep';
  return `<span class="store-chip ${m}" title="${m === 'cloud' ? 'Your design systems are stored privately in your Claude account.' : m === 'local' ? 'Stored in this browser only. Accounts with cloud sync come in the next phase.' : 'Storage is blocked in this browser.'}"><span class="dot"></span><span class="txt">${txt}</span></span>`;
}
function updateChip() { const el = document.getElementById('store-chip'); if (el) el.innerHTML = chipHtml(); }

/* ---------------- downloads & clipboard ---------------- */
let DL = null;
const DL_EXT = ['md', 'json', 'zip', 'txt', 'html', 'svg', 'csv'];
async function initDownloads() { const C = window.claude; if (C && typeof C.use === 'function') { try { DL = await C.use('downloads'); } catch (e) { DL = null; } if (S.view === 'editor' && S.section === 'export') render(true); } }
const canDownload = name => !DL || DL_EXT.includes(String(name).split('.').pop().toLowerCase());
async function download(filename, data) {
  if (DL) {
    try { await DL.save({ filename, data }); toast(`Saved ${filename}`); return; }
    catch (e) {
      const c = e && e.code;
      if (c === 'declined') { toast('Download cancelled'); return; }
      if (c === 'rate_limited') { toast('A download prompt is already open'); return; }
      if (c === 'rejected_extension' || c === 'extension_not_enabled') { toast('This file type can\'t be downloaded here. Use Copy or the ZIP bundle.', 'error'); return; }
    }
  }
  try {
    const blob = data instanceof Blob ? data : new Blob([data], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast(`Downloading ${filename}`);
  } catch (e) { toast('Downloads aren\'t available here. Use Copy instead.', 'error'); }
}
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast('Copied to clipboard'); return; } catch (e) { }
  try { const t = document.createElement('textarea'); t.value = text; t.style.position = 'fixed'; t.style.opacity = '0'; document.body.appendChild(t); t.select(); const ok = document.execCommand('copy'); t.remove(); toast(ok ? 'Copied to clipboard' : 'Copy failed — select the text manually', ok ? '' : 'error'); }
  catch (e) { toast('Copy failed — select the text manually', 'error'); }
}
function toast(msg, kind = '') {
  const box = document.getElementById('toasts');
  const t = document.createElement('div');
  const life = kind === 'error' ? 5200 : 2800;
  t.className = 'toast ' + kind; t.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  t.style.setProperty('--life', life + 'ms');
  t.innerHTML = `${kind === 'error' ? I.errc : I.checkc}<span class="msg"></span><button class="x" type="button" aria-label="Dismiss">${I.close}</button>`;
  t.querySelector('.msg').textContent = msg;
  const kill = () => { if (t.classList.contains('out')) return; t.classList.add('out'); setTimeout(() => t.remove(), 240); };
  t.querySelector('.x').addEventListener('click', kill);
  box.appendChild(t);
  if (box.children.length > 4) box.firstElementChild.remove();
  setTimeout(kill, life);
}

/* ---------------- icons ---------------- */
const ic = d => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const I = {
  overview: ic('<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/>'),
  brief: ic('<path d="M12 3l1.9 4.6L18.5 9l-4.6 1.9L12 15.5l-1.9-4.6L5.5 9l4.6-1.4z"/><path d="M19 15l.8 1.9L21.7 18l-1.9.8L19 20.7l-.8-1.9L16.3 18l1.9-1.1z"/>'),
  colors: ic('<circle cx="13.5" cy="6.5" r="1.5"/><circle cx="17.5" cy="10.5" r="1.5"/><circle cx="8.5" cy="7.5" r="1.5"/><circle cx="6.5" cy="12.5" r="1.5"/><path d="M12 2a10 10 0 1 0 0 20c1.1 0 2-.9 2-2 0-.5-.2-1-.5-1.3-.3-.4-.5-.8-.5-1.3 0-1.1.9-2 2-2h2.3A4.7 4.7 0 0 0 22 10.7C22 5.9 17.5 2 12 2z"/>'),
  typography: ic('<path d="M4 7V4h16v3"/><path d="M9 20h6"/><path d="M12 4v16"/>'),
  spacing: ic('<path d="M21 6H3"/><path d="M21 18H3"/><path d="M12 9v6"/><path d="M9 12h6"/>'),
  shape: ic('<path d="M3 21V9a6 6 0 0 1 6-6h12"/><path d="M21 21H9"/>'),
  elevation: ic('<rect x="4" y="4" width="12" height="12" rx="2"/><path d="M8 20h10a2 2 0 0 0 2-2V8"/>'),
  motion: ic('<path d="M5 12h4"/><path d="M3 7h6"/><path d="M5 17h4"/><circle cx="16" cy="12" r="5"/>'),
  layout: ic('<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18"/><path d="M9 21V9"/>'),
  components: ic('<rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="3" width="8" height="8" rx="4"/><rect x="3" y="13" width="8" height="8" rx="4"/><rect x="13" y="13" width="8" height="8" rx="2"/>'),
  preview: ic('<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>'),
  validation: ic('<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/>'),
  export: ic('<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/>'),
  plus: ic('<path d="M12 5v14"/><path d="M5 12h14"/>'),
  upload: ic('<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m17 8-5-5-5 5"/><path d="M12 3v12"/>'),
  copy: ic('<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>'),
  trash: ic('<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>'),
  edit: ic('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>'),
  info: ic('<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>'),
  arrow: ic('<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>'),
  back: ic('<path d="M19 12H5"/><path d="m12 19-7-7 7-7"/>'),
  refresh: ic('<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>'),
  wand: ic('<path d="m15 4 5 5"/><path d="M3 21 15 9"/><path d="M19 3v2"/><path d="M21 5h-2"/><path d="M5 3v2"/><path d="M6 4H4"/>')
};
const alertIcon = k => k === 'success' ? ic('<circle cx="12" cy="12" r="10"/><path d="m8 12 3 3 5-6"/>') : k === 'warning' ? ic('<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4"/><path d="M12 17h.01"/>') : k === 'error' ? ic('<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>') : I.info;
Object.assign(I, {
  sun: ic('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'),
  moon: ic('<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>'),
  menu: ic('<path d="M3 6h18M3 12h18M3 18h18"/>'),
  close: ic('<path d="M18 6 6 18M6 6l12 12"/>'),
  chev: ic('<path d="m6 9 6 6 6-6"/>'),
  checkc: ic('<circle cx="12" cy="12" r="10"/><path d="m8 12 3 3 5-6"/>'),
  errc: ic('<circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/>')
});
const LOGO = `<svg class="brand-mark" viewBox="0 0 32 32" aria-hidden="true"><rect x="2" y="9" width="28" height="21" rx="5" fill="#f97316"/><path d="M2 14c0-3 1.5-9 7-9h14c5.5 0 7 6 7 9" fill="none" stroke="#fdba74" stroke-width="3"/><path d="M2 13h28v3a4.7 4.7 0 0 1-9.3 0 4.7 4.7 0 0 1-9.4 0A4.7 4.7 0 0 1 2 16z" fill="#fff7ed"/><circle cx="16" cy="23" r="3" fill="#1f1b3a"/></svg>`;

/* ---------------- CSS vars for live preview & fonts ---------------- */
function textStyleCss() {
  return TEXT_STYLES.map(([k]) => `.ds-t-${k}{font-family:var(--text-${k}-family);font-size:var(--text-${k}-size);font-weight:var(--text-${k}-weight);line-height:var(--text-${k}-line-height);letter-spacing:var(--text-${k}-letter-spacing)}`).join('\n');
}
function applyVars() {
  const el = document.getElementById('ds-vars');
  const s = cur();
  if (!s) { el.textContent = textStyleCss(); return; }
  const T = tokens();
  el.textContent = `.ds-scope{\n${declsToCss(cssDecls(s, T, 'light', { refs: false }))}\n}\n.ds-scope[data-mode="dark"]{color-scheme:dark;\n${declsToCss(cssDecls(s, T, 'dark', { refs: false, include: 'semantic' }))}\n}\n${textStyleCss()}`;
}
function inlineVars(sys) {
  const T = buildTokens(sys);
  return cssDecls(sys, T, 'light', { refs: false }).map(([n, v]) => `${n}:${v}`).join(';').replace(/"/g, '&quot;');
}
const loadedFonts = new Set();
function loadFonts(names) {
  googleFontsHref(names).forEach(href => {
    if (loadedFonts.has(href)) return;
    loadedFonts.add(href);
    const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = href; document.head.appendChild(l);
  });
}
function applyFonts() { const s = cur(); if (s) loadFonts([s.typography.heading, s.typography.body, s.typography.mono]); }

/* ---------------- small builders ---------------- */
const opt = (v, label, sel) => `<option value="${esc(v)}"${String(v) === String(sel) ? ' selected' : ''}>${esc(label)}</option>`;
const sel = (attrs, items, value) => `<select class="select" ${attrs}>${items.map(([v, l]) => opt(v, l, value)).join('')}</select>`;
const num = (path, value, extra = '') => `<input class="input num" type="number" data-bind="${path}" data-type="number" value="${esc(value)}" ${extra}>`;
const field = (label, control, hint = '') => `<div class="field"><label>${esc(label)}</label>${control}${hint ? `<span class="small muted">${hint}</span>` : ''}</div>`;
const colorPair = (path, value) => `<div class="colorpair"><input type="color" data-bind="${path}" data-type="hex" value="${esc(value)}" aria-label="Pick color"><input class="input" data-bind="${path}" data-type="hex" value="${esc(value)}" aria-label="Hex value" spellcheck="false"></div>`;
const seg = (action, items, value, extra = '') => `<div class="seg" role="group">${items.map(([v, l]) => `<button type="button" data-action="${action}" data-v="${esc(v)}" ${extra} aria-pressed="${String(v) === String(value)}">${esc(l)}</button>`).join('')}</div>`;
const sevBadge = sev => `<span class="sev ${sev}">${sev === 'pass' ? 'Pass' : sev === 'warn' ? 'Warning' : 'Fail'}</span>`;
const fmtDate = iso => { try { return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }); } catch (e) { return ''; } };

/* ---------------- render root ---------------- */
function render(keepScroll = false) {
  const y = window.scrollY;
  applyVars(); applyFonts();
  let body;
  if (S.view === 'editor' && cur()) body = editorView();
  else if (S.view === 'wizard') body = `<div class="main"><div class="page">${wizardView()}</div></div>`;
  else { S.view = 'library'; body = `<div class="main"><div class="page">${libraryView()}</div></div>`; }
  app.innerHTML = topbar() + body + dialogView();
  document.body.classList.toggle('nav-open', !!S.navOpen && S.view === 'editor');
  window.scrollTo(0, keepScroll ? y : 0);
  if (!keepScroll) {
    const page = document.querySelector('.main .page');
    if (page) { page.classList.add('enter'); setTimeout(() => page.classList.remove('enter'), 900); }
    animateCounters();
  }
  if (S.dialog) { const f = document.querySelector('.dialog input, .dialog .btn-primary, .dialog .solid'); if (f) f.focus(); }
}
const reducedMotion = () => !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
function animateCounters() {
  if (reducedMotion()) return;
  document.querySelectorAll('[data-count]').forEach(el => {
    const target = Number(el.dataset.count); if (!isFinite(target)) return;
    const t0 = performance.now(), dur = 700;
    const step = now => { const p = Math.min(1, (now - t0) / dur); const e = 1 - Math.pow(1 - p, 3); el.textContent = Math.round(target * e); if (p < 1) requestAnimationFrame(step); };
    el.textContent = '0'; requestAnimationFrame(step);
  });
}
function themeLabel() { return S.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'; }
function toggleTheme(btn) {
  const next = S.theme === 'dark' ? 'light' : 'dark';
  const apply = () => {
    S.theme = next;
    document.documentElement.setAttribute('data-app-theme', next);
    try { localStorage.setItem('designbazaar.theme', next); } catch (e) { }
    const b = document.querySelector('.theme-toggle');
    if (b) { b.innerHTML = next === 'dark' ? I.sun : I.moon; b.setAttribute('aria-label', themeLabel()); b.title = themeLabel(); }
  };
  if (!document.startViewTransition || reducedMotion() || !btn) { apply(); return; }
  const r = btn.getBoundingClientRect();
  const x = r.left + r.width / 2, y = r.top + r.height / 2;
  const rad = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  try {
    const t = document.startViewTransition(apply);
    t.ready.then(() => document.documentElement.animate({ clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${rad}px at ${x}px ${y}px)`] }, { duration: 560, easing: 'cubic-bezier(0.4, 0.14, 0.3, 1)', pseudoElement: '::view-transition-new(root)' })).catch(() => { });
  } catch (e) { apply(); }
}
function topbar() {
  const s = S.view === 'editor' && cur();
  return `<header class="topbar">
    ${s ? `<button class="hdr-btn hdr-icon menu-btn" data-action="nav-toggle" aria-label="Open navigation" aria-expanded="${!!S.navOpen}">${S.navOpen ? I.close : I.menu}</button>` : ''}
    <button class="hdr-btn brand" data-action="go-library" aria-label="Design Bazaar home">${LOGO}<span>Design <b>Bazaar</b></span></button>
    <nav class="hdr-nav" aria-label="Main"><button class="hdr-btn" data-action="go-library" ${S.view !== 'editor' ? 'aria-current="page"' : ''}>Library</button>${s ? `<button class="hdr-btn hdr-crumb" data-action="nav" data-v="overview" aria-current="page">${esc(s.name)}<small>v${esc(s.version)}</small></button>` : ''}</nav>
    <div class="spacer"></div>
    <span id="store-chip">${chipHtml()}</span>
    <button class="hdr-btn hdr-icon theme-toggle" data-action="theme" aria-label="${themeLabel()}" title="${themeLabel()}">${S.theme === 'dark' ? I.sun : I.moon}</button>
    ${s ? `<button class="hdr-btn hdr-cta" data-action="nav" data-v="export">Export</button>` : `<button class="hdr-btn hdr-cta" data-action="new">New system</button>`}
  </header>`;
}

/* ---------------- library ---------------- */
const HERO_CELLS = [[1, ''], [0, ''], [2, 'c'], [5, ''], [4, 'r'], [3, ''], [5, ''], [1, 't'], [1, ''], [3, 'c'], [0, ''], [4, ''], [2, ''], [0, ''], [4, 't'], [1, ''], [2, 'r'], [5, ''], [3, 'c'], [4, ''], [5, ''], [2, ''], [1, 'c'], [0, '']];
function heroArt() {
  return HERO_CELLS.map(([c, sh], i) => `<span class="${sh}" style="--c:${c ? `var(--hero-${c})` : 'transparent'};--i:${i}"></span>`).join('');
}
function libraryView() {
  const ids = S.ws.order.filter(id => S.ws.systems[id]);
  const banner = Store.mode === 'cloud'
    ? `<div class="banner">${I.info}<div>Your design systems are saved privately to your Claude account, so they follow you to any device where you're signed in. Full Design Bazaar accounts with teams and sharing are planned for the next phase.</div></div>`
    : Store.mode === 'local'
      ? `<div class="banner">${I.info}<div>Your design systems are saved in this browser. Use <b>Back up workspace</b> now and then to keep a copy. Accounts with cloud sync are planned for the next phase.</div></div>`
      : `<div class="banner warn">${I.info}<div>This browser is blocking storage, so your work will be lost when you close the page. Export each design system to keep it.</div></div>`;
  const cards = ids.map((id, i) => {
    const s = S.ws.systems[id];
    let pal;
    try { pal = buildTokens(s).pal; } catch (e) { pal = null; }
    const c = k => pal ? pal[k][500] : '#888';
    return `<article class="sys-card" style="--i:${i}">
      <button class="cover" data-action="open" data-id="${id}" aria-label="Open ${esc(s.name)}"><span style="background:${s.colors.primary}"></span><span style="background:${s.colors.secondary}"></span><span style="background:${s.colors.accent}"></span></button>
      <div class="body">
        <h3>${esc(s.name)}</h3>
        <div class="small muted">${esc(s.themeName)} · v${esc(s.version)} · Updated ${fmtDate(s.updatedAt)}</div>
        <div class="strip" style="margin-top:16px">${PALETTE_KEYS.map(k => `<span style="background:${c(k)}"></span>`).join('')}</div>
      </div>
      <div class="foot">
        <button class="open-link" data-action="open" data-id="${id}">Open ${I.arrow}</button>
        <div class="tools">
          <button class="btn btn-ghost icon-btn" style="width:44px;height:44px" title="Duplicate" aria-label="Duplicate ${esc(s.name)}" data-action="duplicate" data-id="${id}">${I.copy}</button>
          <button class="btn btn-ghost icon-btn" style="width:44px;height:44px" title="Download project file" aria-label="Download project file for ${esc(s.name)}" data-action="export-project" data-id="${id}">${I.export}</button>
          <button class="btn btn-danger icon-btn" style="width:44px;height:44px" title="Delete" aria-label="Delete ${esc(s.name)}" data-action="delete" data-id="${id}">${I.trash}</button>
        </div>
      </div>
    </article>`;
  }).join('');
  const blocks = [['colors', 'Foundations', 'Color, type, spacing, radius, elevation, motion and layout tokens, with light and dark values.'], ['components', 'Components', `${COMP_KEYS.length} framework-neutral specs with states, API, usage and accessibility rules.`], ['validation', 'Validation', 'Live WCAG 2.2 AA contrast, target-size, focus and consistency checks.'], ['export', 'Export', 'A Markdown spec plus CSS, SCSS, Tailwind, TypeScript and DTCG token files.']];
  return `<section class="hero">
      <div><div class="eyebrow">Design systems for every stack</div>
        <h1>Build your design system <b>once</b>.<br>Ship it everywhere.</h1>
        <p>Start from a business brief or an image, refine every token and component, check accessibility as you go, and hand developers a Markdown spec they can build from in React, Angular or any modern UI stack.</p>
        <div class="row"><button class="btn btn-primary btn-lg" data-action="new">Start from a brief ${I.arrow}</button><button class="btn btn-lg" data-action="sample">Open a sample ${I.arrow}</button></div></div>
      <div class="hero-art" aria-hidden="true">${heroArt()}</div>
    </section>
    <div class="section-title"><div><h2>Your design systems</h2><p>${ids.length ? `${ids.length} design system${ids.length > 1 ? 's' : ''}` : 'Nothing here yet. Start from a brief or open the sample.'}</p></div>
      <div class="actions"><button class="btn btn-ghost" data-action="import">Import ${I.upload}</button>${ids.length ? `<button class="btn btn-ghost" data-action="backup">Back up workspace ${I.export}</button>` : ''}</div></div>
    ${banner}
    <div class="tile-grid">${cards}<button class="new-card" data-action="new" style="--i:${ids.length}"><span>New design system</span><span class="plus">${I.plus}</span></button></div>
    <div class="section-title"><div><h2>Building blocks</h2><p>Everything a design system needs, in one place.</p></div></div>
    <div class="tile-grid">${blocks.map(([k, t, d], i) => `<button class="info-tile" data-action="block" data-v="${k}" style="--i:${i}"><span class="ico">${I[k]}</span><h3>${t}</h3><p>${d}</p><span class="arrow">${I.arrow}</span></button>`).join('')}</div>
    <footer class="footer"><div><b>Design Bazaar</b> · Create, validate and export design systems.</div><div>Images you upload are processed in your browser and never sent anywhere.</div></footer>
    <input type="file" id="import-file" accept=".json,application/json" hidden>`;
}

/* ---------------- brief form (wizard + editor) ---------------- */
function briefForm(b, scope) {
  const attr = scope === 'w' ? 'data-wbind' : 'data-bbind';
  return `<div class="stack" style="gap:18px">
    <div class="form-grid">
      ${scope === 'w' ? field('Design system name', `<input class="input" ${attr}="name" value="${esc(S.wizard.name)}" placeholder="e.g. Acme Design System">`) : ''}
      ${field('Industry', sel(`${attr}="industry"`, Object.entries(INDUSTRIES).map(([k, v]) => [k, v.label]), b.industry))}
      ${field('Product type', sel(`${attr}="product"`, Object.entries(PRODUCTS), b.product))}
      ${field('Main region', sel(`${attr}="region"`, Object.entries(REGIONS).map(([k, v]) => [k, v.label]), b.region))}
    </div>
    <div class="field"><span class="label">Brand personality</span><div class="chips">${Object.entries(PERSONALITIES).map(([k, v]) => `<button type="button" class="chip" data-action="brief-pers" data-scope="${scope}" data-v="${k}" aria-pressed="${b.personality === k}">${esc(v.label)}</button>`).join('')}</div></div>
    <div class="field"><span class="label">Target users (pick all that apply)</span><div class="chips">${Object.entries(AUDIENCES).map(([k, v]) => `<button type="button" class="chip" data-action="brief-aud" data-scope="${scope}" data-v="${k}" aria-pressed="${(b.audience || []).includes(k)}">${esc(v)}</button>`).join('')}</div></div>
    <div class="field"><span class="label">Brand color</span>
      <div class="row"><label class="row small" style="gap:6px;font-weight:500"><input type="checkbox" ${attr}="hasBrand" ${b.hasBrand ? 'checked' : ''} data-rerender> I already have a brand color — build the themes around it</label>
      ${b.hasBrand ? `<div class="colorpair"><input type="color" ${attr}="brandColor" data-type="hex" value="${esc(b.brandColor)}" aria-label="Brand color"><input class="input" ${attr}="brandColor" data-type="hex" value="${esc(b.brandColor)}" aria-label="Brand color hex"></div>` : ''}</div>
    </div>
  </div>`;
}
function optionCard(o, idx, action, extraBtn = '') {
  const tmp = defaultSystem('x');
  applyOption(tmp, o, { colors: true, style: true });
  tmp.semantic = o.semantic || tmp.semantic;
  const vars = inlineVars(tmp);
  loadFonts([o.style.heading, o.style.body]);
  const sw = ['primary', 'secondary', 'accent', 'neutral'].map(k => `<span class="swatch" style="background:${o.colors[k]};width:28px;height:28px" title="${k} ${o.colors[k]}"></span>`).join('');
  const passAll = o.score.pass === o.score.total;
  return `<div class="opt">
    <div class="opt-head"><div><h3>${esc(o.name)}</h3><div class="small muted">${esc(o.fonts)} · ${esc(o.style.radius)} corners</div></div><div class="row" style="gap:4px">${sw}</div></div>
    <div class="opt-preview"><div class="ds-scope" style="${vars};padding:18px;display:flex;flex-direction:column;gap:12px">
      <div class="ds-t-h4" style="font-family:var(--font-heading)">Welcome back, Maya</div>
      <div class="ds-t-body-sm" style="color:var(--color-text-muted)">Your weekly report is ready to review.</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="dsb-btn dsb-btn--primary dsb-btn--sm" type="button">Get started</button><button class="dsb-btn dsb-btn--outline dsb-btn--sm" type="button">Learn more</button><button class="dsb-btn dsb-btn--secondary dsb-btn--sm" type="button">Share</button></div>
      <div style="display:flex;gap:6px;flex-wrap:wrap"><span class="dsb-badge dsb-badge--primary">New</span><span class="dsb-badge dsb-badge--success">Paid</span><span class="dsb-badge dsb-badge--warning">Pending</span><span class="dsb-badge" style="background:var(--color-accent-default);color:${contrast('#ffffff', buildTokens(tmp).semantic.light['accent.default'].value) > 4.5 ? '#fff' : '#111'}">Featured</span></div>
    </div></div>
    <ul>${o.rationale.map(r => `<li>${esc(r)}</li>`).join('')}</ul>
    <div class="opt-foot"><span class="sev ${passAll ? 'pass' : 'warn'}">${o.score.pass}/${o.score.total} contrast checks pass</span>
      <div class="row" style="gap:6px">${extraBtn}<button class="btn btn-primary btn-sm" data-action="${action}" data-i="${idx}">Use this theme</button></div></div>
  </div>`;
}

/* ---------------- wizard ---------------- */
function wizardView() {
  const w = S.wizard;
  if (w.step === 1) {
    return `<div class="page-head"><div><h1>New design system</h1><p>Describe the business and its users. Design Bazaar uses this to suggest color themes, type and shape that fit, all checked against WCAG 2.2 AA.</p></div></div>
      <div class="steps"><span class="on">1 · Business brief</span><span>2 · Pick a theme</span></div>
      <div class="panel">${briefForm(w.brief, 'w')}</div>
      <div class="row" style="justify-content:space-between">
        <button class="btn" data-action="go-library">Cancel</button>
        <div class="row"><button class="btn" data-action="wiz-blank">Skip — start with defaults</button><button class="btn btn-primary btn-lg" data-action="wiz-suggest">${I.brief}<span>Suggest themes</span></button></div>
      </div>`;
  }
  return `<div class="page-head"><div><h1>Pick a starting theme</h1><p>Four directions for ${esc((INDUSTRIES[w.brief.industry] || {}).label || '')}, ${esc((PERSONALITIES[w.brief.personality] || {}).label.toLowerCase())}. Every option is pre-checked for contrast in light and dark mode. You can change anything afterwards.</p></div>
      <div class="actions"><button class="btn" data-action="wiz-back">${I.back}<span>Edit brief</span></button><button class="btn" data-action="wiz-regen">${I.refresh}<span>More options</span></button></div></div>
    <div class="steps"><span>1 · Business brief</span><span class="on">2 · Pick a theme</span></div>
    <div class="grid g2">${w.options.map((o, i) => optionCard(o, i, 'wiz-pick')).join('')}</div>`;
}

/* ---------------- editor shell ---------------- */
const SECTIONS = [
  ['', [['overview', 'Overview'], ['brief', 'Brief & themes']]],
  ['Foundations', [['colors', 'Color'], ['typography', 'Typography'], ['spacing', 'Spacing & sizing'], ['shape', 'Radius & borders'], ['elevation', 'Elevation'], ['motion', 'Motion'], ['layout', 'Layout & z-index']]],
  ['Components', [['components', 'Components']]],
  ['Ship', [['preview', 'Preview'], ['validation', 'Validation'], ['export', 'Export']]]
];
const ICON_FOR = { overview: 'overview', brief: 'brief', colors: 'colors', typography: 'typography', spacing: 'spacing', shape: 'shape', elevation: 'elevation', motion: 'motion', layout: 'layout', components: 'components', preview: 'preview', validation: 'validation', export: 'export' };
function navBadge() {
  const v = vres();
  if (v.counts.fail) return `<span class="count" id="nav-badge">${v.counts.fail}</span>`;
  if (v.counts.warn) return `<span class="count warn" id="nav-badge">${v.counts.warn}</span>`;
  return `<span class="count ok" id="nav-badge">✓</span>`;
}
const SECTION_GROUP = { colors: 'Foundations', typography: 'Foundations', spacing: 'Foundations', shape: 'Foundations', elevation: 'Foundations', motion: 'Foundations', layout: 'Foundations', components: 'Components', preview: 'Ship', validation: 'Ship', export: 'Ship' };
const FOUNDATION_ITEMS = [['colors', 'Color'], ['typography', 'Typography'], ['spacing', 'Spacing & sizing'], ['shape', 'Radius & borders'], ['elevation', 'Elevation'], ['motion', 'Motion'], ['layout', 'Layout & z-index']];
function editorView() {
  const s = cur(), T = tokens();
  const item = (k, l) => `<button class="navitem ${S.section === k ? 'active' : ''}" data-action="nav" data-v="${k}" ${S.section === k ? 'aria-current="page"' : ''}>${I[ICON_FOR[k]]}<span>${l}</span>${k === 'validation' ? navBadge() : ''}</button>`;
  const group = (id, label, icon, body) => `<div class="nav-group ${S.navGroups[id] ? 'open' : ''}"><button class="nav-group-btn" data-action="nav-group" data-v="${id}" aria-expanded="${!!S.navGroups[id]}">${icon}<span>${label}</span><span class="chev">${I.chev}</span></button><div class="nav-group-body"><div>${body}</div></div></div>`;
  const fItems = FOUNDATION_ITEMS.map(([k, l]) => `<button class="navitem sub ${S.section === k ? 'active' : ''}" data-action="nav" data-v="${k}" ${S.section === k ? 'aria-current="page"' : ''}>${l}</button>`).join('');
  const cItems = COMP_KEYS.map(k => { const on = S.section === 'components' && S.comp === k; return `<button class="navitem sub ${on ? 'active' : ''}" data-action="comp-nav" data-v="${k}" ${on ? 'aria-current="page"' : ''}>${esc(LIB[k].name)}</button>`; }).join('');
  const views = { overview: overviewView, brief: briefView, colors: colorsView, typography: typographyView, spacing: spacingView, shape: shapeView, elevation: elevationView, motion: motionView, layout: layoutView, components: componentsView, preview: previewView, validation: validationView, export: exportView };
  const nav = `<div class="nav-head"><div class="eyebrow">Design system</div><div class="sysname">${esc(s.name)}</div><div class="strip">${PALETTE_KEYS.map(k => `<span style="background:${T.pal[k][500]}"></span>`).join('')}</div></div>
    ${item('overview', 'Overview')}${item('brief', 'Brief & themes')}
    <div class="nav-sep"></div>
    ${group('foundations', 'Foundations', I.colors, fItems)}
    ${group('components', 'Components', I.components, cItems)}
    <div class="nav-sep"></div>
    ${item('preview', 'Preview')}${item('validation', 'Validation')}${item('export', 'Export')}
    <div class="nav-sep"></div>
    <button class="navitem" data-action="go-library">${I.back}<span>All design systems</span></button>`;
  return `<div class="layout"><nav class="sidenav" aria-label="Design system sections">${nav}</nav><div class="nav-scrim" data-action="nav-toggle"></div>
    <main class="main" id="main"><div class="page">${(views[S.section] || overviewView)()}</div></main></div>`;
}
const head = (title, desc, actions = '', tabs = '') => {
  const s = cur();
  const crumbs = s && S.view === 'editor' ? `<nav class="crumbs" aria-label="Breadcrumb"><button data-action="go-library">Library</button><span>/</span><button data-action="nav" data-v="overview">${esc(s.name)}</button>${SECTION_GROUP[S.section] ? `<span>/</span><span>${SECTION_GROUP[S.section]}</span>` : ''}</nav>` : '';
  return `<div class="page-head ${tabs ? 'tabs-below' : ''}"><div>${crumbs}<h1>${title}</h1>${desc ? `<p>${desc}</p>` : ''}</div>${actions ? `<div class="actions">${actions}</div>` : ''}</div>${tabs}`;
};

/* ---------------- component renderers ---------------- */
const stateCls = st => ({ hover: 'is-hover', active: 'is-active', focus: 'is-focus', disabled: 'is-disabled', error: 'is-error' }[st] || '');
function renderComp(c, o = {}) {
  const sys = cur();
  const v = o.variant || LIB[c].variants[0], size = o.size || 'md', st = o.state || 'default';
  switch (c) {
    case 'button': {
      const label = o.label || (v === 'danger' ? 'Delete' : v === 'primary' ? 'Save changes' : v === 'secondary' ? 'Share' : v === 'outline' ? 'Preview' : 'Cancel');
      return `<button type="button" class="dsb-btn dsb-btn--${v} dsb-btn--${size} ${stateCls(st)}" ${st === 'disabled' ? 'aria-disabled="true"' : ''} ${st === 'loading' ? 'aria-busy="true"' : ''}>${st === 'loading' ? '<span class="dsb-spin"></span>' : ''}${label}</button>`;
    }
    case 'input':
      return `<div class="dsb-field"><label class="dsb-label">Email address</label><input class="dsb-input ${stateCls(st)}" ${st === 'disabled' ? 'disabled' : ''} placeholder="name@company.com" value="${st === 'error' ? 'maya@' : st === 'default' ? '' : 'maya@acme.com'}"><span class="dsb-help ${st === 'error' ? 'is-error' : ''}">${st === 'error' ? 'Enter a complete email address.' : 'We\'ll send the receipt here.'}</span></div>`;
    case 'select':
      return `<div class="dsb-field"><label class="dsb-label">Country</label><div class="dsb-selectwrap"><select class="dsb-input ${stateCls(st)}" ${st === 'disabled' ? 'disabled' : ''}><option>India</option><option>United States</option><option>Germany</option></select></div><span class="dsb-help ${st === 'error' ? 'is-error' : ''}">${st === 'error' ? 'Choose a country.' : 'Used for tax.'}</span></div>`;
    case 'checkbox':
      return `<div style="display:flex;flex-direction:column;gap:10px;align-items:flex-start"><label class="dsb-check ${stateCls(st)}"><input type="checkbox" checked ${st === 'disabled' ? 'disabled' : ''}> Email me updates</label><label class="dsb-check ${st === 'disabled' ? 'is-disabled' : ''}"><input type="checkbox" ${st === 'disabled' ? 'disabled' : ''}> Weekly digest</label></div>`;
    case 'radio':
      return `<div style="display:flex;flex-direction:column;gap:10px;align-items:flex-start"><label class="dsb-check ${stateCls(st)}"><input type="radio" name="r-${o.uid || 'x'}" checked ${st === 'disabled' ? 'disabled' : ''}> Monthly</label><label class="dsb-check ${st === 'disabled' ? 'is-disabled' : ''}"><input type="radio" name="r-${o.uid || 'x'}" ${st === 'disabled' ? 'disabled' : ''}> Yearly</label></div>`;
    case 'switch':
      return `<div style="display:flex;flex-direction:column;gap:10px;align-items:flex-start"><label class="dsb-switch ${stateCls(st)}"><input type="checkbox" checked ${st === 'disabled' ? 'disabled' : ''}> Notifications</label><label class="dsb-switch ${st === 'disabled' ? 'is-disabled' : ''}"><input type="checkbox" ${st === 'disabled' ? 'disabled' : ''}> Dark mode</label></div>`;
    case 'badge':
      return `<span class="dsb-badge ${v !== 'neutral' ? 'dsb-badge--' + v : ''}">${{ neutral: 'Draft', primary: 'New', success: 'Paid', warning: 'Pending', error: 'Overdue', info: 'Beta' }[v]}</span>`;
    case 'alert': {
      const t = { info: ['Scheduled maintenance', 'The dashboard will be read-only on Sunday, 02:00–03:00.'], success: ['Payment received', 'Invoice #1042 has been paid.'], warning: ['Storage almost full', 'You have used 90% of your plan.'], error: ['Upload failed', 'The file is larger than 25 MB.'] }[v];
      return `<div class="dsb-alert dsb-alert--${v}" role="${v === 'error' ? 'alert' : 'status'}">${alertIcon(v)}<div><b>${t[0]}</b>${t[1]}</div></div>`;
    }
    case 'card':
      return `<div class="dsb-card" style="width:280px"><div class="ds-t-h5" style="margin-bottom:4px">Team plan</div><p class="ds-t-body-sm" style="color:var(--color-text-muted);margin-bottom:16px">Up to 20 members, shared workspaces and priority support.</p><div style="display:flex;justify-content:space-between;align-items:center"><span class="ds-t-h4">$24<span class="ds-t-caption" style="color:var(--color-text-muted)"> /mo</span></span><button type="button" class="dsb-btn dsb-btn--primary dsb-btn--sm">Choose plan</button></div></div>`;
    case 'tabs':
      return `<div class="dsb-tabs ${sys.components.tabs.style === 'pill' ? 'dsb-tabs--pill' : ''}" role="tablist"><button type="button" class="dsb-tab is-selected" role="tab" aria-selected="true">Overview</button><button type="button" class="dsb-tab" role="tab">Activity</button><button type="button" class="dsb-tab" role="tab">Settings</button></div>`;
    case 'modal':
      return `<div class="dsb-backdrop"><div class="dsb-modal" role="dialog" aria-label="Delete project"><h3>Delete project?</h3><p>This removes the project and its 24 files for everyone. You can't undo this.</p><div class="dsb-actions"><button type="button" class="dsb-btn dsb-btn--ghost dsb-btn--sm">Cancel</button><button type="button" class="dsb-btn dsb-btn--danger dsb-btn--sm">Delete project</button></div></div></div>`;
    case 'tooltip':
      return `<div style="display:flex;flex-direction:column;align-items:center;gap:10px"><span class="dsb-tooltip" role="tooltip">Copy link</span><button type="button" class="dsb-btn dsb-btn--outline dsb-btn--sm">Share</button></div>`;
    case 'avatar':
      return `<div style="display:flex;gap:10px;align-items:center"><span class="dsb-avatar">MK</span><span class="dsb-avatar">AR</span><span class="dsb-avatar">PS</span></div>`;
    case 'progress':
      return `<div style="width:100%;max-width:280px;display:flex;flex-direction:column;gap:8px"><div class="ds-t-label">Uploading · 64%</div><div class="dsb-progress" role="progressbar" aria-valuenow="64" aria-valuemin="0" aria-valuemax="100"><span style="width:64%"></span></div></div>`;
    case 'toast':
      return `<div class="dsb-toast" role="status">Changes saved <button type="button">Undo</button></div>`;
    case 'table':
      return `<div style="width:100%;overflow:auto;border:1px solid var(--color-border-default);border-radius:var(--radius-md)"><table class="dsb-table"><thead><tr><th>Order</th><th>Customer</th><th>Status</th><th class="num">Amount</th></tr></thead><tbody><tr><td>#1042</td><td>Anika Rao</td><td><span class="dsb-badge dsb-badge--success">Paid</span></td><td class="num">$320.00</td></tr><tr><td>#1041</td><td>Leo Martin</td><td><span class="dsb-badge dsb-badge--warning">Pending</span></td><td class="num">$84.50</td></tr></tbody></table></div>`;
    case 'link':
      return `<p class="ds-t-body">Read the <a class="dsb-link" href="#" onclick="return false">pricing guide</a> before you upgrade.</p>`;
  }
  return '';
}
function dsPanels(inner, opts = {}) {
  const mode = opts.mode || 'split';
  const p = m => `<div class="ds-scope mode-label" data-mode="${m}" style="${opts.style || ''}"><span class="mode-tag">${m}</span>${inner}</div>`;
  if (mode === 'split') return `<div class="split">${p('light')}${p('dark')}</div>`;
  return `<div class="split single">${p(mode)}</div>`;
}

/* ---------------- sections ---------------- */
function countTokens(s, T) {
  return PALETTE_KEYS.length * STEPS.length + 2 + SEM_NAMES.length * 2 + SIZE_KEYS.length + WEIGHT_KEYS.length + 3 + TEXT_STYLES.length + SPACE_KEYS.length + Object.keys(s.sizing).length + RADIUS_KEYS.length + 4 + SHADOW_KEYS.length * 4 + Object.keys(s.opacity).length + 7 + Object.keys(s.layout.bp).length + Object.keys(s.zIndex).length + COMP_KEYS.reduce((a, c) => a + LIB[c].fields.length, 0);
}
function overviewView() {
  const s = cur(), T = tokens(), V = vres();
  return head(esc(s.name), esc(s.description || 'Your design system at a glance. Edit foundations and components from the menu; everything updates live.'),
    `<button class="btn" data-action="rename">${I.edit}<span>Rename</span></button><button class="btn" data-action="nav" data-v="preview">${I.preview}<span>Preview</span></button><button class="btn btn-primary" data-action="dl-md">${I.export}<span>Download Markdown</span></button>`) +
    `<div class="grid g4" style="margin-bottom:16px">
      <div class="stat"><b data-count="${countTokens(s, T)}">${countTokens(s, T)}</b><span>design tokens</span></div>
      <div class="stat"><b data-count="${COMP_KEYS.length}">${COMP_KEYS.length}</b><span>component specs</span></div>
      <div class="stat"><b>${V.contrastPass}/${V.contrastTotal}</b><span>contrast pairs pass AA</span></div>
      <div class="stat"><b style="color:${V.counts.fail ? 'var(--app-fail)' : V.counts.warn ? 'var(--app-warn)' : 'var(--app-pass)'}">${V.counts.fail ? V.counts.fail + ' fail' : V.counts.warn ? V.counts.warn + ' warn' : 'All clear'}</b><span>${V.counts.pass} checks passed</span></div>
    </div>
    <div class="grid g2">
      <div class="panel"><h2>Theme: ${esc(s.themeName)}</h2><p class="hint">${esc(s.typography.heading)}${s.typography.heading !== s.typography.body ? ' + ' + esc(s.typography.body) : ''} · ${s.typography.baseSize}px body · ${s.radius.md}px medium radius · ${s.spacing.base}px spacing unit</p>
        <div class="stack" style="gap:8px">${PALETTE_KEYS.map(k => `<div class="row" style="gap:10px"><span class="small" style="width:72px">${PALETTE_LABELS[k]}</span><div class="strip" style="flex:1;height:18px;border-radius:5px">${STEPS.map(st => `<span style="background:${T.pal[k][st]}" title="${k}.${st} ${T.pal[k][st]}"></span>`).join('')}</div></div>`).join('')}</div>
        <div class="row" style="margin-top:16px"><button class="btn btn-sm" data-action="nav" data-v="colors">Edit colors</button><button class="btn btn-sm" data-action="nav" data-v="brief">Get theme suggestions</button></div>
      </div>
      <div class="panel"><h2>At a glance</h2><p class="hint">Core components in light and dark mode.</p>
        ${dsPanels(`<div style="display:flex;flex-direction:column;gap:12px;width:100%"><div style="display:flex;gap:8px;flex-wrap:wrap">${renderComp('button', { variant: 'primary', size: 'sm' })}${renderComp('button', { variant: 'outline', size: 'sm' })}</div><input class="dsb-input" placeholder="Search…" aria-label="Search sample"><div style="display:flex;gap:6px;flex-wrap:wrap">${renderComp('badge', { variant: 'success' })}${renderComp('badge', { variant: 'warning' })}${renderComp('badge', { variant: 'error' })}</div></div>`)}
      </div>
    </div>
    <div class="panel"><h2>Details</h2><p class="hint">Shown at the top of the Markdown export.</p>
      <div class="grid g2">${field('Name', `<input class="input" data-bind="name" value="${esc(s.name)}" data-rerender-on-change>`)}${field('Version', `<input class="input" value="${esc(s.version)}" disabled>`, 'Change it from Export → Versions.')}</div>
      <div style="margin-top:12px">${field('Description', `<textarea class="textarea" data-bind="description" placeholder="What this system is for, which products use it…">${esc(s.description)}</textarea>`)}</div>
    </div>`;
}
function briefView() {
  const s = cur();
  const opts = S.briefOptions;
  return head('Brief & theme suggestions', 'Update the business brief and get fresh theme options. Applying a theme replaces your palettes and color mapping; you choose whether it also changes type, corners and sizing.') +
    `<div class="panel">${briefForm(s.brief, 'e')}<div class="row" style="margin-top:18px"><button class="btn btn-primary" data-action="brief-suggest">${I.brief}<span>${opts ? 'Suggest again' : 'Suggest themes'}</span></button>
      <label class="row small" style="gap:6px"><input type="checkbox" data-action-change="apply-style" ${S.applyStyle ? 'checked' : ''}> Also apply typography, corners and sizing</label></div></div>
    ${opts ? `<div class="grid g2">${opts.map((o, i) => optionCard(o, i, 'brief-apply')).join('')}</div>` : ''}`;
}
function scaleHtml(k) {
  const T = tokens();
  return `<div class="scale">${STEPS.map(st => { const hex = T.pal[k][st]; const fg = contrast(hex, '#ffffff') >= contrast(hex, '#000000') ? '#ffffff' : '#000000'; return `<div style="background:${hex};color:${fg}" title="${k}.${st}"><b>${st}${T.pinned[k] === st ? ' ★' : ''}</b>${hex}<span>${round(contrast(hex, '#ffffff'), 1)}:1</span></div>`; }).join('')}</div>`;
}
let SEM_OPTS = null;
function semOptions(value, onName) {
  if (!SEM_OPTS) SEM_OPTS = `<option value="base.white">base.white</option><option value="base.black">base.black</option>` + PALETTE_KEYS.map(p => `<optgroup label="${PALETTE_LABELS[p]}">${STEPS.map(st => `<option value="${p}.${st}">${p}.${st}</option>`).join('')}</optgroup>`).join('');
  let html = SEM_OPTS;
  if (ON_BASE[onName]) html = `<option value="auto:${ON_BASE[onName]}">Auto (best contrast)</option>` + html;
  return html.replace(`value="${value}"`, `value="${value}" selected`);
}
function semSwatch(mode, name) {
  const r = tokens().semantic[mode][name];
  return `<span class="row" style="gap:6px;flex-wrap:nowrap"><span class="swatch" data-semsw="${mode}|${name}" style="background:${r.value}"></span><span class="mono" data-semhex="${mode}|${name}">${r.value}</span></span>`;
}
function colorsView() {
  const s = cur();
  let lastGroup = '';
  const rows = SEM.map(([n, g, d]) => {
    const gr = g !== lastGroup ? `<tr><td colspan="4" style="background:var(--app-sunken);font-weight:700;font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--app-subtle)">${g}</td></tr>` : '';
    lastGroup = g;
    return gr + `<tr><td><div class="mono" style="font-weight:600;color:var(--app-text)">${n}</div><div class="small muted">${esc(d)}</div></td>
      ${['light', 'dark'].map(m => `<td><div class="stack" style="gap:6px">${semSwatch(m, n)}<select class="select" data-sem="${m}|${n}" aria-label="${n} ${m}">${semOptions(s.semantic[m][n], n)}</select></div></td>`).join('')}</tr>`;
  }).join('');
  return head('Color', 'Set one base color per palette; Design Bazaar generates an 11-step scale in OKLCH so steps look evenly spaced. Semantic tokens then map roles (text, surfaces, actions, status) to palette steps for light and dark mode.') +
    extractPanel() +
    `<div class="panel"><h2>Palettes</h2><p class="hint">★ marks the step that keeps your exact base color. Ratios show contrast against white.</p>
      ${PALETTE_KEYS.map(k => `<div class="pal-row"><div><div class="name">${PALETTE_LABELS[k]}</div>${colorPair('colors.' + k, s.colors[k])}</div><div data-live="scale-${k}">${scaleHtml(k)}</div></div>`).join('')}
    </div>
    <div class="panel"><div class="row" style="justify-content:space-between;margin-bottom:12px"><div><h2>Semantic tokens</h2><p class="hint" style="margin:0">Components only use these roles, never raw palette steps.</p></div>
      <div class="actions"><button class="btn btn-sm" data-action="autofix">${I.wand}<span>Fix contrast automatically</span></button><button class="btn btn-sm" data-action="reset-sem">Reset mapping</button></div></div>
      <div class="tbl-wrap" style="max-height:640px"><table class="tbl"><thead><tr><th style="width:38%">Token</th><th>Light</th><th>Dark</th></tr></thead><tbody>${rows}</tbody></table></div>
    </div>`;
}
const fontOptions = (value) => ['sans-serif', 'serif', 'monospace', undefined].map(cat => {
  const list = FONTS.filter(f => f.cat === cat);
  const label = cat ? cat[0].toUpperCase() + cat.slice(1) : 'System';
  return `<optgroup label="${label}">${list.map(f => opt(f.name, f.name, value)).join('')}</optgroup>`;
}).join('');
function typeSpecimen() {
  const T = tokens();
  return `<div class="tbl-wrap"><table class="tbl"><thead><tr><th style="width:170px">Style</th><th>Sample</th></tr></thead><tbody>${TEXT_STYLES.map(([k]) => {
    const t = T.textStyles[k];
    const sample = k.startsWith('h') || k === 'display' ? 'Design that scales' : k === 'code' ? 'const radius = tokens.radius.md;' : k === 'label' ? 'Email address' : k === 'caption' ? 'Updated 2 minutes ago' : 'Good design systems let teams ship faster with fewer decisions.';
    return `<tr><td><div style="font-weight:600">${t.label}</div><div class="small muted mono">${t.px}px · ${t.weightValue} · ${t.lineHeight}</div></td><td><div class="ds-scope" style="background:transparent"><div class="ds-t-${k}" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:680px">${sample}</div></div></td></tr>`;
  }).join('')}</tbody></table></div>`;
}
function typographyView() {
  const t = cur().typography;
  return head('Typography', 'Pick font families, a base size and a scale ratio. Sizes are generated from the ratio and exported in rem so they respect browser zoom and user font settings.') +
    `<div class="panel"><h2>Families and scale</h2><p class="hint">Google Fonts load automatically in the preview and are linked in the export.</p>
      <div class="form-grid">
        ${field('Heading font', `<select class="select" data-bind="typography.heading" data-rerender>${fontOptions(t.heading)}</select>`)}
        ${field('Body font', `<select class="select" data-bind="typography.body" data-rerender>${fontOptions(t.body)}</select>`)}
        ${field('Code font', `<select class="select" data-bind="typography.mono" data-rerender>${fontOptions(t.mono)}</select>`)}
        ${field('Base size (px)', num('typography.baseSize', t.baseSize, 'min="12" max="24"'))}
        ${field('Scale ratio', `<select class="select" data-bind="typography.ratio" data-type="number">${TYPE_RATIOS.map(([v, l]) => opt(v, l, t.ratio)).join('')}</select>`)}
        ${field('Body line height', num('typography.lineHeight', t.lineHeight, 'step="0.05" min="1" max="2.2"'))}
        ${field('Heading line height', num('typography.headingLineHeight', t.headingLineHeight, 'step="0.05" min="0.9" max="1.8"'))}
      </div>
      <div class="form-grid" style="margin-top:14px">${WEIGHT_KEYS.map(k => field(`Weight · ${k}`, num('typography.weights.' + k, t.weights[k], 'step="100" min="100" max="900"'))).join('')}</div>
    </div>
    <div class="panel"><h2>Type scale and text styles</h2><p class="hint">13 composite styles exported as tokens and as <span class="mono">.text-*</span> classes.</p><div data-live="type">${typeSpecimen()}</div></div>`;
}
function spaceBars() {
  const T = tokens();
  const max = Math.max(...Object.values(T.space), 1);
  return SPACE_KEYS.map(k => `<div class="bar-row"><span class="mono">space.${k}</span><span class="mono muted">${T.space[k]}px</span><i style="width:${Math.max(2, T.space[k] / max * 100)}%"></i></div>`).join('');
}
function spacingView() {
  const s = cur();
  return head('Spacing & sizing', 'A base unit drives the spacing scale. Sizing tokens set control heights, icon sizes and the minimum touch target.') +
    `<div class="grid g2"><div class="panel"><h2>Spacing scale</h2><p class="hint">space.n = n × base unit.</p>
      <div class="row" style="margin-bottom:14px"><span class="label">Base unit</span>${seg('set-num', [[4, '4px'], [8, '8px']], s.spacing.base, 'data-path="spacing.base"')}${num('spacing.base', s.spacing.base, 'min="1" max="16" aria-label="Custom base unit"')}</div>
      <div data-live="space">${spaceBars()}</div></div>
    <div class="panel"><h2>Sizing</h2><p class="hint">Use for controls and icons outside the component specs.</p>
      <div class="form-grid">${[['controlSm', 'Control · sm'], ['controlMd', 'Control · md'], ['controlLg', 'Control · lg'], ['iconSm', 'Icon · sm'], ['iconMd', 'Icon · md'], ['iconLg', 'Icon · lg'], ['touchMin', 'Minimum touch target']].map(([k, l]) => field(l + ' (px)', num('sizing.' + k, s.sizing[k], 'min="8" max="96"'))).join('')}</div></div></div>`;
}
function radiusDemo() {
  const s = cur();
  return `<div class="row" style="gap:18px;align-items:flex-end">${RADIUS_KEYS.map(k => `<div style="text-align:center"><div class="radius-demo" style="border-radius:${Math.min(s.radius[k], 9999)}px"></div><div class="small mono" style="margin-top:6px">${k}</div><div class="small muted">${s.radius[k] >= 9999 ? 'pill' : s.radius[k] + 'px'}</div></div>`).join('')}</div>`;
}
function shapeView() {
  const s = cur();
  return head('Radius & borders', 'Corner radius sets much of a brand\'s personality: sharp feels precise and premium, round feels friendly. Components pick from this scale.') +
    `<div class="panel"><div class="row" style="justify-content:space-between;margin-bottom:12px"><div><h2>Corner radius</h2><p class="hint" style="margin:0">none = 0 and full = pill are fixed.</p></div>${seg('radius-preset', [['sharp', 'Sharp'], ['standard', 'Standard'], ['soft', 'Soft'], ['round', 'Round']], '', '')}</div>
      <div class="form-grid" style="grid-template-columns:repeat(auto-fill,minmax(110px,1fr));margin-bottom:18px">${RADIUS_KEYS.filter(k => k !== 'none' && k !== 'full').map(k => field(`radius.${k}`, num('radius.' + k, s.radius[k], 'min="0" max="64"'))).join('')}</div>
      <div data-live="radius">${radiusDemo()}</div></div>
    <div class="grid g2"><div class="panel"><h2>Borders and focus ring</h2><p class="hint">The focus ring shows on keyboard focus (:focus-visible) for every interactive component.</p>
      <div class="form-grid">${field('Thin border (px)', num('border.thin', s.border.thin, 'min="0" max="4"'))}${field('Thick border (px)', num('border.thick', s.border.thick, 'min="0" max="8"'))}${field('Focus ring width (px)', num('border.focusWidth', s.border.focusWidth, 'min="1" max="6"'))}${field('Focus ring offset (px)', num('border.focusOffset', s.border.focusOffset, 'min="0" max="6"'))}</div>
      <div style="margin-top:16px">${dsPanels(`${renderComp('button', { variant: 'primary', state: 'focus' })}<input class="dsb-input is-focus" style="max-width:180px" value="Focused" aria-label="Focused input sample">`)}</div></div>
    <div class="panel"><h2>Opacity</h2><p class="hint">Disabled controls, dialog scrims and hover layers.</p>
      <div class="form-grid">${field('Disabled', num('opacity.disabled', s.opacity.disabled, 'step="0.05" min="0.2" max="1"'))}${field('Overlay / scrim', num('opacity.overlay', s.opacity.overlay, 'step="0.05" min="0" max="1"'))}${field('Hover layer', num('opacity.hover', s.opacity.hover, 'step="0.01" min="0" max="0.3"'))}</div>
      <div style="margin-top:16px">${dsPanels(`${renderComp('checkbox', { state: 'disabled' })}${renderComp('switch', { state: 'disabled' })}`)}</div></div></div>`;
}
function elevationView() {
  const s = cur();
  const shadowSet = (name, prefix) => `<div class="panel"><h2>${name}</h2>${dsPanels(`<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:20px;width:100%">${SHADOW_KEYS.map(k => `<div class="shadow-demo" style="background:var(--color-bg-raised);box-shadow:var(--shadow-${prefix ? `${prefix}-` : ''}${k});color:var(--color-text-muted)">shadow.${prefix ? `${prefix}.` : ''}${k}</div>`).join('')}</div>`, { style: 'padding:32px' })}</div>`;
  return head('Elevation', 'Six elevation levels are available with neutral or primary-tinted shadows. Level 1 suits cards, 2 dropdowns, 4 toasts and 5 dialogs; dark mode uses deeper shadows automatically.') +
    `<div class="panel"><h2>Shadow strength</h2><div class="row"><input class="range" type="range" min="0.3" max="2" step="0.1" data-bind="shadow.intensity" data-type="number" value="${s.shadow.intensity}" aria-label="Shadow intensity"><span class="mono" data-live="intensity">${s.shadow.intensity}×</span></div></div>
    <div class="grid g2">${shadowSet('Neutral shadows', '')}${shadowSet('Primary-tinted shadows', 'primary')}</div>`;
}
function motionView() {
  const s = cur();
  const tracks = ['standard', 'decelerate', 'accelerate', 'emphasized'].map(k => `<div style="display:grid;grid-template-columns:110px 1fr;gap:12px;align-items:center;width:100%"><span class="mono small">ease.${k}</span><div class="motion-track"><div class="motion-dot" style="transition:left var(--duration-slow) var(--ease-${k});background:var(--color-action-primary)"></div></div></div>`).join('');
  return head('Motion', 'Durations and easing curves keep transitions consistent. The export also sets all durations to 0 when users ask for reduced motion.') +
    `<div class="grid g2"><div class="panel"><h2>Durations (ms)</h2><div class="form-grid">${field('Fast', num('motion.fast', s.motion.fast, 'min="0" max="1000"'), 'Hover, small state changes')}${field('Base', num('motion.base', s.motion.base, 'min="0" max="1000"'), 'Toggles, menus')}${field('Slow', num('motion.slow', s.motion.slow, 'min="0" max="2000"'), 'Dialogs, page transitions')}</div></div>
    <div class="panel"><h2>Easing (cubic-bezier)</h2><div class="form-grid">${['standard', 'decelerate', 'accelerate', 'emphasized'].map(k => field(k, `<input class="input mono" data-bind="motion.${k}" value="${esc(s.motion[k])}" spellcheck="false">`)).join('')}</div></div></div>
    <div class="panel"><div class="row" style="justify-content:space-between;margin-bottom:12px"><h2>Try it</h2><button class="btn btn-sm" data-action="play-motion">Play (slow duration)</button></div>
      <div class="ds-scope" id="motion-demo" style="background:transparent;display:flex;flex-direction:column;gap:12px">${tracks}</div></div>`;
}
function layoutView() {
  const s = cur();
  return head('Layout & z-index', 'Breakpoints, the column grid and a fixed stacking order so overlays never fight each other.') +
    `<div class="grid g2"><div class="panel"><h2>Breakpoints (min-width, px)</h2><div class="form-grid">${Object.keys(s.layout.bp).map(k => field(k, num('layout.bp.' + k, s.layout.bp[k], 'min="240" max="3000"'))).join('')}</div>
      <h2 style="margin-top:20px">Grid</h2><div class="form-grid" style="margin-top:8px">${field('Columns', num('layout.columns', s.layout.columns, 'min="1" max="24"'))}${field('Gutter (px)', num('layout.gutter', s.layout.gutter, 'min="0" max="80"'))}${field('Outer margin (px)', num('layout.margin', s.layout.margin, 'min="0" max="120"'))}${field('Max container (px)', num('layout.container', s.layout.container, 'min="600" max="2400"'))}</div>
      <div data-live="grid" style="margin-top:16px">${gridDemo()}</div></div>
    <div class="panel"><h2>Z-index scale</h2><p class="hint">Higher values sit on top.</p><div class="form-grid">${Object.keys(s.zIndex).map(k => field(k, num('zIndex.' + k, s.zIndex[k], 'step="10"'))).join('')}</div></div></div>`;
}
function gridDemo() {
  const s = cur();
  const n = Math.max(1, Math.min(24, s.layout.columns));
  return `<div style="display:grid;grid-template-columns:repeat(${n},1fr);gap:${Math.min(s.layout.gutter, 24) / 2}px;padding:0 ${Math.min(s.layout.margin, 40) / 2}px;background:var(--app-sunken);border-radius:8px;height:56px;align-items:stretch;padding-top:8px;padding-bottom:8px">${Array.from({ length: n }, () => '<span style="background:var(--app-accent-soft);border:1px solid #fdba74;border-radius:3px"></span>').join('')}</div>`;
}
function compField(c, [k, label, type, options]) {
  const v = cur().components[c][k];
  const path = `components.${c}.${k}`;
  if (type === 'radius') return field(label, `<select class="select" data-bind="${path}">${RADIUS_KEYS.map(r => opt(r, `${r} · ${cur().radius[r] >= 9999 ? 'pill' : cur().radius[r] + 'px'}`, v)).join('')}</select>`);
  if (type === 'weight') return field(label, `<select class="select" data-bind="${path}">${WEIGHT_KEYS.map(w => opt(w, `${w} · ${cur().typography.weights[w]}`, v)).join('')}</select>`);
  if (type === 'shadow') return field(label, `<select class="select" data-bind="${path}">${SHADOW_KEYS.map(sh => opt(sh, `shadow.${sh}`, v)).join('')}${SHADOW_KEYS.map(sh => opt(`primary.${sh}`, `shadow.primary.${sh}`, v)).join('')}</select>`);
  if (type === 'select') return field(label, `<select class="select" data-bind="${path}" data-rerender>${options.map(o => opt(o, o, v)).join('')}</select>`);
  return field(label + ' (px)', num(path, v, 'min="0" max="800"'));
}
const COMP_TABS = [['design', 'Design & spec'], ['states', 'States'], ['usage', 'Usage'], ['a11y', 'Accessibility & API']];
function componentsView() {
  const c = S.comp, lib = LIB[c], spec = cur().components[c];
  const P = S.play;
  if (!lib.variants.includes(P.variant)) P.variant = lib.variants[0];
  if (!lib.sizes.includes(P.size)) P.size = lib.sizes.includes('md') ? 'md' : lib.sizes[0];
  if (!lib.states.includes(P.state)) P.state = 'default';
  let matrix = '';
  if (c === 'button') {
    matrix = `<div class="grid" style="gap:1px">${['light', 'dark'].map(m => `<div class="ds-scope mode-label" data-mode="${m}" style="padding:32px 12px 12px;overflow:auto"><span class="mode-tag">${m}</span><table class="matrix"><thead><tr><th></th>${lib.states.map(st => `<th style="color:var(--color-text-muted)">${st}</th>`).join('')}</tr></thead><tbody>${lib.variants.map(v => `<tr><th style="color:var(--color-text-muted);text-transform:capitalize">${v}</th>${lib.states.map(st => `<td>${renderComp('button', { variant: v, size: 'sm', state: st, label: 'Button' })}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`).join('')}</div>`;
  } else if (lib.states.length > 1) {
    matrix = dsPanels(`<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:20px;width:100%">${lib.states.map(st => `<div><div style="font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--color-text-muted);margin-bottom:8px">${st}</div>${renderComp(c, { state: st, uid: st })}</div>`).join('')}</div>`);
  } else if (lib.variants.length > 1) {
    matrix = dsPanels(`<div style="display:flex;flex-direction:column;gap:12px;width:100%;align-items:flex-start">${c === 'badge' ? `<div style="display:flex;gap:8px;flex-wrap:wrap">${lib.variants.map(v => renderComp(c, { variant: v })).join('')}</div>` : lib.variants.map(v => renderComp(c, { variant: v })).join('')}</div>`);
  } else {
    matrix = dsPanels(renderComp(c, { uid: 'm' }), { style: 'padding:32px 24px' });
  }
  const tabs = `<div class="page-tabs" role="tablist">${COMP_TABS.map(([k, l]) => `<button class="page-tab" role="tab" data-action="comp-tab" data-v="${k}" aria-selected="${S.compTab === k}">${l}</button>`).join('')}</div>`;
  let panel = '';
  if (S.compTab === 'design') panel = `<div class="spec-grid">
      <div class="panel"><h2>Spec</h2><p class="hint">Bound to your tokens. Changes show instantly in the playground.</p>
        ${lib.fields.length ? `<div class="stack">${lib.fields.map(f => compField(c, f)).join('')}</div>` : '<p class="small muted">This component uses foundation tokens only; there is nothing extra to set.</p>'}
      </div>
      <div class="panel"><div class="row" style="justify-content:space-between;margin-bottom:16px;align-items:flex-start"><h2>Playground</h2><div class="stack" style="gap:8px;align-items:flex-end">
          ${lib.variants.length > 1 ? seg('play', lib.variants.map(v => [v, v]), P.variant, 'data-k="variant"') : ''}
          ${lib.sizes.length > 1 ? seg('play', lib.sizes.map(v => [v, v]), P.size, 'data-k="size"') : ''}
          ${lib.states.length > 1 ? seg('play', lib.states.map(v => [v, v]), P.state, 'data-k="state"') : ''}</div></div>
        ${dsPanels(renderComp(c, { ...P, uid: 'play' }), { style: 'min-height:180px;padding:40px 24px' })}
      </div></div>`;
  else if (S.compTab === 'states') panel = `<div class="panel"><h2>${c === 'button' ? 'Variants × states' : lib.states.length > 1 ? 'All states' : lib.variants.length > 1 ? 'All variants' : 'Light and dark'}</h2><p class="hint">Rendered live from the current tokens, in light and dark mode.</p>${matrix}</div>`;
  else if (S.compTab === 'usage') panel = `<div class="grid g2"><div class="panel"><h2>Do</h2><p class="hint">One point per line. Exported as a Do list.</p><textarea class="textarea" data-bind="components.${c}.do" aria-label="Do">${esc(spec.do)}</textarea></div>
      <div class="panel"><h2>Don't</h2><p class="hint">One point per line. Exported as a Don't list.</p><textarea class="textarea" data-bind="components.${c}.dont" aria-label="Don't">${esc(spec.dont)}</textarea></div></div>
      <div class="panel"><h2>Example</h2><p class="hint">${esc(lib.purpose)}</p>${dsPanels(renderComp(c, { ...P, uid: 'ex' }), { style: 'padding:32px 24px' })}</div>`;
  else panel = `<div class="grid g2"><div class="panel"><h2>Anatomy</h2><ol style="margin:0;padding-left:20px;line-height:2">${lib.anatomy.map(a => `<li>${esc(a)}</li>`).join('')}</ol></div>
      <div class="panel"><h2>Accessibility</h2><p style="margin:0;line-height:1.6">${esc(lib.a11y)}</p></div></div>
      <div class="panel"><h2>API</h2><p class="hint">Framework-neutral props. Map them to React props, Angular inputs or web-component attributes.</p>
      <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Prop</th><th>Type</th><th>Default</th><th>Description</th></tr></thead><tbody>${lib.props.map(p => `<tr><td class="mono">${esc(p[0])}</td><td class="mono">${esc(p[1])}</td><td class="mono">${esc(p[2])}</td><td>${esc(p[3])}</td></tr>`).join('')}</tbody></table></div></div>`;
  return head(esc(lib.name), esc(lib.purpose), '', tabs) + `<div class="tab-panel">${panel}</div>`;
}
function sampleScreen(mode) {
  return `<div class="ds-scope sample" data-mode="${mode}">
    <div class="s-top"><span class="s-logo"><i></i>${esc(cur().name.split(' ')[0] || 'Acme')}</span><nav class="s-nav"><b>Dashboard</b><span>Orders</span><span>Customers</span><span>Reports</span></nav><span style="flex:1"></span><div style="width:200px"><input class="dsb-input" placeholder="Search…" aria-label="Search" style="height:36px"></div><span class="dsb-avatar" style="--avatar-size:36px">MK</span></div>
    <div class="s-body"><aside class="s-side"><span class="on">Overview</span><span>Orders</span><span>Products</span><span>Customers</span><span>Settings</span></aside>
    <div class="s-main">
      <div style="display:flex;justify-content:space-between;align-items:flex-end;gap:12px;flex-wrap:wrap"><div><h1 class="ds-t-h2">Good morning, Maya</h1><p class="ds-t-body ds-t-muted">Here's what happened in your store this week.</p></div><div style="display:flex;gap:8px">${renderComp('button', { variant: 'outline', size: 'md' }).replace('Preview', 'Export')}${renderComp('button', { variant: 'primary', size: 'md' }).replace('Save changes', 'New order')}</div></div>
      ${renderComp('alert', { variant: 'info' })}
      <div class="s-stats">${[['Revenue', '$48,210', 'success', '+12%'], ['Orders', '1,284', 'success', '+4%'], ['Refunds', '23', 'error', '+3']].map(([l, v, b, t]) => `<div class="dsb-card s-stat"><div class="ds-t-label ds-t-muted">${l}</div><div class="v">${v}</div><span class="dsb-badge dsb-badge--${b}">${t} vs last week</span></div>`).join('')}</div>
      <div class="s-two">
        <div class="dsb-card" style="padding:0;overflow:hidden"><div style="padding:16px 20px;display:flex;justify-content:space-between;align-items:center"><h2 class="ds-t-h5">Recent orders</h2>${renderComp('tabs')}</div>${renderComp('table').replace('border:1px solid var(--color-border-default);border-radius:var(--radius-md)', 'border:0')}</div>
        <div class="dsb-card" style="display:flex;flex-direction:column;gap:14px"><h2 class="ds-t-h5">Quick invoice</h2>${renderComp('input')}${renderComp('select')}${renderComp('checkbox')}${renderComp('switch')}<div>${renderComp('progress')}</div><div style="display:flex;gap:8px;justify-content:flex-end">${renderComp('button', { variant: 'ghost', size: 'md' })}${renderComp('button', { variant: 'primary', size: 'md' }).replace('Save changes', 'Send invoice')}</div></div>
      </div>
      <div style="display:flex;gap:16px;flex-wrap:wrap;align-items:center">${renderComp('toast')}${renderComp('tooltip')}${renderComp('link')}</div>
    </div></div></div>`;
}
function previewView() {
  const m = S.previewMode;
  const filter = S.cvd === 'none' ? '' : S.cvd === 'grayscale' ? 'filter:grayscale(1)' : `filter:url(#cvd-${S.cvd})`;
  return head('Preview', 'A sample product screen built only from your tokens and component specs. Switch modes and simulate color-vision deficiencies to check the system holds up.',
    `${seg('preview-mode', [['light', 'Light'], ['dark', 'Dark'], ['split', 'Both']], m)}<select class="select" style="width:auto" data-action-change="cvd" aria-label="Simulate color vision">${[['none', 'Normal vision'], ['protanopia', 'Protanopia (red-blind)'], ['deuteranopia', 'Deuteranopia (green-blind)'], ['tritanopia', 'Tritanopia (blue-blind)'], ['grayscale', 'Grayscale']].map(([v, l]) => opt(v, l, S.cvd)).join('')}</select>`) +
    `<div class="stack" style="gap:20px;${filter}">${m === 'split' ? sampleScreen('light') + sampleScreen('dark') : sampleScreen(m)}</div>`;
}
function contrastTable(mode) {
  const V = vres();
  return `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Sample</th><th>Pair</th><th>Ratio</th><th>Needs</th><th>Result</th></tr></thead><tbody>${V.contrast[mode].map(r => `<tr><td><span class="aa" style="background:${r.bgHex};color:${r.fgHex}">Aa</span></td><td><div style="font-weight:600">${esc(r.label)}</div><div class="small muted mono">${r.fg} on ${r.bg}</div></td><td class="mono">${round(r.ratio, 2)}:1</td><td class="mono muted">${r.min}:1</td><td>${r.pass ? `<span class="sev ${r.aaa ? 'aaa' : 'pass'}">${r.aaa ? 'AAA' : 'AA'}</span>` : sevBadge('fail')}</td></tr>`).join('')}</tbody></table></div>`;
}
function validationView() {
  const V = vres();
  const order = { fail: 0, warn: 1, pass: 2 };
  const items = V.items.slice().sort((a, b) => order[a.sev] - order[b.sev]);
  return head('Validation', 'Design Bazaar checks your system against WCAG 2.2 AA and consistency rules every time you change something.',
    `<button class="btn" data-action="autofix">${I.wand}<span>Fix contrast automatically</span></button><button class="btn" data-action="dl-report">${I.export}<span>Download report</span></button>`) +
    `<div class="grid g4" style="margin-bottom:16px"><div class="stat"><b style="color:var(--app-fail)">${V.counts.fail}</b><span>failures</span></div><div class="stat"><b style="color:var(--app-warn)">${V.counts.warn}</b><span>warnings</span></div><div class="stat"><b style="color:var(--app-pass)">${V.counts.pass}</b><span>checks passed</span></div><div class="stat"><b>${V.contrastPass}/${V.contrastTotal}</b><span>contrast pairs pass</span></div></div>
    <div class="panel" style="padding:0"><div style="padding:16px 20px 8px"><h2>Checks</h2></div>${items.map(i => `<div class="check-item">${sevBadge(i.sev)}<span class="small muted cat">${esc(i.cat)}</span><div><div>${esc(i.title)}</div>${i.fix ? `<div class="fix">${esc(i.fix)}</div>` : ''}</div></div>`).join('')}</div>
    <div class="grid g2"><div class="panel"><h2>Contrast · light</h2><p class="hint">WCAG 2.2: 4.5:1 for text, 3:1 for UI boundaries and large text.</p>${contrastTable('light')}</div><div class="panel"><h2>Contrast · dark</h2><p class="hint">Same pairs, dark-mode values.</p>${contrastTable('dark')}</div></div>`;
}
const FORMATS = [
  ['md', 'Markdown spec', '.md', 'Full spec for developers and AI assistants'],
  ['dtcg', 'Design tokens', '.json', 'W3C DTCG format'],
  ['css', 'CSS variables', '.css', 'Light + dark, text classes'],
  ['scss', 'SCSS', '.scss', 'Variables, maps, mixin'],
  ['tailwind', 'Tailwind config', '.js', 'Theme mapped to tokens'],
  ['ts', 'TypeScript', '.ts', 'Typed raw values'],
  ['report', 'Validation report', '.md', 'Accessibility results'],
  ['project', 'Project file', '.json', 'Re-import into Design Bazaar']
];
function formatOutput(fmt) {
  const s = cur(), T = tokens(), V = vres(), slug = slugify(s.name);
  switch (fmt) {
    case 'md': return [`${slug}.md`, exportMarkdown(s, T, V)];
    case 'dtcg': return ['tokens.json', exportDTCG(s, T)];
    case 'css': return ['tokens.css', exportCSS(s, T)];
    case 'scss': return ['_tokens.scss', exportSCSS(s, T)];
    case 'tailwind': return ['tailwind.config.js', exportTailwind(s, T)];
    case 'ts': return ['tokens.ts', exportTS(s, T)];
    case 'report': return ['validation-report.md', exportReport(s, T, V)];
    case 'project': return [`${slug}.designbazaar.json`, projectFile(s)];
  }
  return ['', ''];
}
function exportView() {
  const s = cur(), V = vres();
  const [fname, content] = formatOutput(S.exportFmt);
  const shown = content.length > 60000 ? content.slice(0, 60000) + '\n\n… (preview truncated — the download has everything)' : content;
  const allowed = canDownload(fname);
  return head('Export', 'Download the Markdown spec, token files for any stack, or everything as one ZIP. Markdown and tokens always reflect the latest saved state.',
    `<button class="btn" data-action="dl-zip">${I.export}<span>Everything (.zip)</span></button><button class="btn btn-primary" data-action="dl-md">${I.export}<span>Download Markdown</span></button>`) +
    (V.counts.fail ? `<div class="banner warn">${I.info}<div>${V.counts.fail} validation check${V.counts.fail > 1 ? 's fail' : ' fails'}. You can still export; the issues are listed in the Markdown. <button class="btn btn-sm" data-action="nav" data-v="validation" style="margin-left:6px">Review</button></div></div>` : '') +
    `<div class="grid g4" style="margin-bottom:16px">${FORMATS.map(([k, l, ext, d]) => `<button class="fmt-card" data-action="fmt" data-v="${k}" aria-pressed="${S.exportFmt === k}"><b>${l} <span class="mono muted">${ext}</span></b><span>${d}</span></button>`).join('')}</div>
    <div class="panel"><div class="row" style="justify-content:space-between;margin-bottom:12px"><div><h2 class="mono" style="font-size:14px">${esc(fname)}</h2><p class="hint" style="margin:0">${(content.length / 1024).toFixed(1)} KB${allowed ? '' : ' · included in the ZIP bundle; copy it from here'}</p></div>
      <div class="actions"><button class="btn btn-sm" data-action="copy-fmt">${I.copy}<span>Copy</span></button>${allowed ? `<button class="btn btn-sm btn-primary" data-action="dl-fmt">${I.export}<span>Download</span></button>` : ''}</div></div>
      <pre class="code" tabindex="0" aria-label="${esc(fname)} contents">${esc(shown)}</pre></div>
    <div class="grid g2"><div class="panel"><h2>Version</h2><p class="hint">Current version <b class="mono">${esc(s.version)}</b>. Publish a new version with a short note; it is added to the change log in the Markdown.</p>
      ${field('What changed?', `<input class="input" id="bump-note" value="${esc(S.bumpNote)}" placeholder="e.g. Darker primary for better contrast">`)}
      <div class="row" style="margin-top:12px">${[['patch', 'Patch'], ['minor', 'Minor'], ['major', 'Major']].map(([k, l]) => `<button class="btn btn-sm" data-action="bump" data-v="${k}">${l} → ${bumpVersion(s.version, k)}</button>`).join('')}</div></div>
      <div class="panel"><h2>Change log</h2><div class="tbl-wrap" style="max-height:220px"><table class="tbl"><thead><tr><th>Version</th><th>Date</th><th>Note</th></tr></thead><tbody>${[...s.changelog].reverse().map(c => `<tr><td class="mono">${esc(c.version)}</td><td class="small">${esc(c.date)}</td><td>${esc(c.note)}</td></tr>`).join('')}</tbody></table></div></div></div>`;
}
function bumpVersion(v, kind) {
  const p = String(v).split('.').map(n => parseInt(n, 10) || 0);
  while (p.length < 3) p.push(0);
  if (kind === 'major') return `${p[0] + 1}.0.0`;
  if (kind === 'minor') return `${p[0]}.${p[1] + 1}.0`;
  return `${p[0]}.${p[1]}.${p[2] + 1}`;
}


/* ---------------- extract colors from an image ---------------- */
const ROLE_KEYS = ['primary', 'secondary', 'accent', 'neutral'];
function extractPanel() {
  const x = S.extract;
  const head = `<div class="row" style="justify-content:space-between;margin-bottom:12px"><div><h2>Extract colors from an image</h2><p class="hint" style="margin:0">Upload a logo, screenshot, moodboard or photo. Design Bazaar finds its main colors and suggests which to use for each palette.</p></div>
    <div class="actions">${x ? `<button class="btn btn-sm btn-ghost" data-action="extract-clear">Clear</button>` : ''}<button class="btn btn-sm" data-action="extract-pick">${I.upload}<span>${x ? 'Another image' : 'Upload image'}</span></button></div></div>`;
  const input = `<input type="file" id="extract-file" accept="image/*" hidden>`;
  if (!x) return `<div class="panel">${head}<div class="dropzone" data-drop="extract" data-action="extract-pick" role="button" tabindex="0" aria-label="Upload an image to extract colors">${I.upload}<div><b>Drop an image here</b> or click to browse</div><div class="small muted">PNG, JPG, WebP, GIF or SVG · processed in your browser, never uploaded</div></div>${input}</div>`;
  const opts = `<option value="">Use as…</option>` + PALETTE_KEYS.map(k => `<option value="${k}">${PALETTE_LABELS[k]}</option>`).join('');
  const roles = ROLE_KEYS.filter(k => x.roles[k]).map(k => {
    const fg = contrast(x.roles[k], '#ffffff') >= contrast(x.roles[k], '#000000') ? '#fff' : '#000';
    return `<div class="role-pill"><span class="swatch" style="background:${x.roles[k]};width:36px;height:36px;color:${fg}"></span><div><div class="small" style="font-weight:600">${PALETTE_LABELS[k]}</div><div class="mono muted">${x.roles[k]}</div></div></div>`;
  }).join('');
  const found = x.colors.map(c => `<div class="found-card"><div class="sw" style="background:${c.hex}"></div><div class="meta"><div class="row" style="justify-content:space-between;gap:4px"><span class="mono" style="font-weight:600">${c.hex}</span><span class="small muted">${Math.max(1, Math.round(c.pct * 100))}%</span></div>
    <select class="select" style="height:28px;font-size:12px;margin-top:6px" data-action-change="extract-use" data-hex="${c.hex}" aria-label="Use ${c.hex} as">${opts}</select></div></div>`).join('');
  return `<div class="panel">${head}<div class="extract-grid" data-drop="extract">
      <div><img class="extract-thumb" src="${x.thumb}" alt="Uploaded image: ${esc(x.name)}"><div class="small muted" style="margin-top:6px;word-break:break-all">${esc(x.name)}</div></div>
      <div class="stack" style="gap:16px">
        <div><div class="label" style="margin-bottom:8px">Suggested palette</div><div class="row" style="gap:10px">${roles}</div>
          <div class="row" style="margin-top:12px"><button class="btn btn-primary btn-sm" data-action="extract-apply">${I.wand}<span>Apply to palettes</span></button><span class="small muted">Replaces primary, secondary, accent and neutral, then fixes contrast.</span></div></div>
        <div><div class="label" style="margin-bottom:8px">All colors found (${x.colors.length})</div><div class="found-grid">${found}</div></div>
      </div></div>${input}</div>`;
}
function processImage(file) {
  if (!file || !/^image\//.test(file.type || '')) { toast('Choose an image file (PNG, JPG, WebP, GIF or SVG).', 'error'); return; }
  if (file.size > 25 * 1024 * 1024) { toast('That image is over 25 MB. Try a smaller one.', 'error'); return; }
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    try {
      const W = img.naturalWidth || 300, H = img.naturalHeight || 300;
      const sc = Math.min(1, 160 / Math.max(W, H));
      const w = Math.max(1, Math.round(W * sc)), h = Math.max(1, Math.round(H * sc));
      const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
      const ctx = cv.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, w, h);
      const colors = extractPalette(ctx.getImageData(0, 0, w, h).data, 8);
      const ts = Math.min(1, 360 / Math.max(W, H));
      const tc = document.createElement('canvas'); tc.width = Math.max(1, Math.round(W * ts)); tc.height = Math.max(1, Math.round(H * ts));
      tc.getContext('2d').drawImage(img, 0, 0, tc.width, tc.height);
      const thumb = tc.toDataURL('image/png');
      URL.revokeObjectURL(url);
      if (!colors.length) { toast('No visible colors found in that image.', 'error'); return; }
      S.extract = { thumb, colors, roles: suggestRolesFromColors(colors), name: file.name || 'image' };
      render(true);
      toast(`Found ${colors.length} colors`);
    } catch (e) { URL.revokeObjectURL(url); toast('Could not read that image.', 'error'); }
  };
  img.onerror = () => { URL.revokeObjectURL(url); toast('Could not open that image.', 'error'); };
  img.src = url;
}
function applyExtracted(map) {
  const s = cur();
  Object.entries(map).forEach(([k, hex]) => { if (hex && isHex(hex)) s.colors[k] = normHex(hex); });
  autoFixSemantic(s);
  touch(); render(true);
}

/* ---------------- live regions (no full re-render while typing) ---------------- */
function liveHtml(name) {
  if (name.startsWith('scale-')) return scaleHtml(name.slice(6));
  return ({ type: typeSpecimen, space: spaceBars, radius: radiusDemo, grid: gridDemo, intensity: () => cur().shadow.intensity + '×' }[name] || (() => null))();
}
function live() {
  applyVars(); applyFonts();
  document.querySelectorAll('[data-live]').forEach(el => { const h = liveHtml(el.dataset.live); if (h !== null) el.innerHTML = h; });
  const T = tokens();
  document.querySelectorAll('[data-semsw]').forEach(el => { const [m, n] = el.dataset.semsw.split('|'); el.style.background = T.semantic[m][n].value; });
  document.querySelectorAll('[data-semhex]').forEach(el => { const [m, n] = el.dataset.semhex.split('|'); el.textContent = T.semantic[m][n].value; });
  const b = document.getElementById('nav-badge');
  if (b) b.outerHTML = navBadge();
}

/* ---------------- dialog ---------------- */
function dialogView() {
  const d = S.dialog;
  if (!d) return '';
  return `<div class="dialog-backdrop" data-action="dialog-close-bg"><div class="dialog" role="dialog" aria-modal="true" aria-labelledby="dlg-title">
    <div class="dialog-head"><div><div class="eyebrow">${esc(d.eyebrow || 'Design Bazaar')}</div><h2 id="dlg-title">${esc(d.title)}</h2></div><button class="close" data-action="dialog-cancel" aria-label="Close">${I.close}</button></div>
    <div class="dialog-body">${d.body ? `<p>${d.body}</p>` : ''}${d.input !== undefined ? `<div class="field"><label for="dlg-input">${esc(d.inputLabel || d.title)}</label><input class="input" id="dlg-input" value="${esc(d.input)}"></div>` : ''}</div>
    <div class="dialog-foot"><button class="btn" data-action="dialog-cancel">Cancel</button><button class="btn ${d.danger ? 'btn-danger solid' : 'btn-primary'}" data-action="dialog-ok">${esc(d.ok || 'OK')}</button></div>
  </div></div>`;
}
function openDialog(d) { S.dialog = d; render(true); }
function closeDialog() {
  const b = document.querySelector('.dialog-backdrop');
  if (!b || reducedMotion()) { S.dialog = null; render(true); return; }
  b.style.animation = 'fadein 160ms cubic-bezier(0.2, 0, 1, 0.9) reverse both';
  if (b.firstElementChild) b.firstElementChild.style.animation = 'modalin 160ms cubic-bezier(0.2, 0, 1, 0.9) reverse both';
  setTimeout(() => { S.dialog = null; render(true); }, 150);
}

/* ---------------- actions ---------------- */
function setPath(obj, path, value) {
  const parts = path.split('.');
  let o = obj;
  for (let i = 0; i < parts.length - 1; i++) { if (typeof o[parts[i]] !== 'object' || o[parts[i]] === null) o[parts[i]] = {}; o = o[parts[i]]; }
  o[parts[parts.length - 1]] = value;
}
function readVal(el) {
  if (el.type === 'checkbox') return el.checked;
  const t = el.dataset.type;
  if (t === 'number') { const n = parseFloat(el.value); return isNaN(n) ? undefined : n; }
  if (t === 'hex') return isHex(el.value) ? normHex(el.value) : undefined;
  return el.value;
}
function syncSame(el, attr) {
  const path = el.getAttribute(attr);
  document.querySelectorAll(`[${attr}="${path}"]`).forEach(o => { if (o !== el && o.type !== 'checkbox') o.value = el.type === 'color' || el.dataset.type === 'hex' ? normHex(el.value) : el.value; });
}
function openSystem(id, section = 'overview') {
  S.sysId = id; S.view = 'editor'; S.section = section; S.briefOptions = null; S.extract = null; S.navOpen = false; if (SECTION_GROUP[section] === 'Foundations') S.navGroups.foundations = true; ver++;
  try { localStorage.setItem('designbazaar.last', id); } catch (e) { }
  render();
}
function addSystem(sys) {
  S.ws.systems[sys.id] = sys;
  S.ws.order.unshift(sys.id);
  Store.queue(sys);
}
function createFromOption(o) {
  const w = S.wizard;
  const sys = defaultSystem(w.name.trim() || 'Untitled design system');
  sys.brief = clone(w.brief);
  applyOption(sys, o, { colors: true, style: true });
  sys.changelog = [{ version: '0.1.0', date: new Date().toISOString().slice(0, 10), note: `Created from the "${o.name}" theme suggestion.` }];
  addSystem(sys);
  S.wizard = null;
  openSystem(sys.id);
  toast(`Created ${sys.name}`);
}
function handleImport(file) {
  const r = new FileReader();
  r.onload = () => {
    try {
      const data = JSON.parse(r.result);
      let list = [];
      if (data && data.designBazaar && data.kind === 'workspace' && Array.isArray(data.systems)) list = data.systems;
      else if (data && data.designBazaar && data.system) list = [data.system];
      else if (data && data.colors && data.typography) list = [data];
      else throw new Error('Not a Design Bazaar file');
      list.forEach(raw => { const s = normalizeSystem(raw); if (S.ws.systems[s.id]) { s.id = uid(); s.name = s.name + ' (imported)'; } s.updatedAt = new Date().toISOString(); addSystem(s); });
      render(); toast(`Imported ${list.length} design system${list.length > 1 ? 's' : ''}`);
    } catch (e) { toast('That file isn\'t a Design Bazaar project or backup (.json).', 'error'); }
  };
  r.readAsText(file);
}

const ACTIONS = {
  'go-library': () => { S.view = 'library'; S.sysId = null; S.wizard = null; render(); },
  new: () => { S.wizard = { step: 1, name: '', brief: { industry: 'tech', product: 'consumer', personality: 'trustworthy', audience: ['consumers'], region: 'global', hasBrand: false, brandColor: '#2563eb' }, seed: 0, options: [] }; S.view = 'wizard'; render(); },
  sample: () => {
    const brief = { industry: 'tech', product: 'b2b', personality: 'innovative', audience: ['professionals'], region: 'global', hasBrand: false, brandColor: '#2563eb' };
    const o = suggestThemes(brief, 0)[0];
    const sys = defaultSystem('Acme Cloud Design System');
    sys.brief = brief; sys.description = 'Sample system for a B2B analytics product. Explore, edit or delete it.';
    applyOption(sys, o, { colors: true, style: true });
    addSystem(sys); openSystem(sys.id);
  },
  'wiz-suggest': () => { const w = S.wizard; if (!w.name.trim()) w.name = `${(INDUSTRIES[w.brief.industry] || {}).label.split(' ')[0]} Design System`; w.options = suggestThemes(w.brief, w.seed); w.step = 2; render(); },
  'wiz-regen': () => { const w = S.wizard; w.seed = (w.seed + 1) % 12; w.options = suggestThemes(w.brief, w.seed); render(); },
  'wiz-back': () => { S.wizard.step = 1; render(); },
  'wiz-blank': () => { const w = S.wizard; const sys = defaultSystem(w.name.trim() || 'Untitled design system'); sys.brief = clone(w.brief); addSystem(sys); S.wizard = null; openSystem(sys.id); },
  'wiz-pick': el => createFromOption(S.wizard.options[+el.dataset.i]),
  'brief-pers': el => { const b = el.dataset.scope === 'w' ? S.wizard.brief : cur().brief; b.personality = el.dataset.v; if (el.dataset.scope === 'e') touch(); document.querySelectorAll(`[data-action="brief-pers"][data-scope="${el.dataset.scope}"]`).forEach(x => x.setAttribute('aria-pressed', x === el)); },
  'brief-aud': el => { const b = el.dataset.scope === 'w' ? S.wizard.brief : cur().brief; const a = new Set(b.audience || []); a.has(el.dataset.v) ? a.delete(el.dataset.v) : a.add(el.dataset.v); b.audience = [...a]; if (el.dataset.scope === 'e') touch(); el.setAttribute('aria-pressed', a.has(el.dataset.v)); },
  'brief-suggest': () => { S.briefSeed = S.briefOptions ? (S.briefSeed + 1) % 12 : 0; S.briefOptions = suggestThemes(cur().brief, S.briefSeed); render(true); },
  'brief-apply': el => {
    const o = S.briefOptions[+el.dataset.i];
    openDialog({ title: `Apply “${o.name}”?`, body: `This replaces your palettes and semantic color mapping${S.applyStyle ? ', plus typography, corner radius and component sizing' : ''}. Component usage notes are kept.`, ok: 'Apply theme', onOk: () => { applyOption(cur(), o, { colors: true, style: S.applyStyle }); touch(); S.dialog = null; render(true); toast(`Applied ${o.name}`); } });
  },
  nav: el => { S.section = el.dataset.v; if (S.view !== 'editor') S.view = 'editor'; if (SECTION_GROUP[S.section] === 'Foundations') S.navGroups.foundations = true; S.navOpen = false; render(); },
  'nav-group': el => { const id = el.dataset.v; S.navGroups[id] = !S.navGroups[id]; const g = el.closest('.nav-group'); if (g) g.classList.toggle('open', S.navGroups[id]); el.setAttribute('aria-expanded', S.navGroups[id]); },
  'nav-toggle': () => { S.navOpen = !S.navOpen; document.body.classList.toggle('nav-open', S.navOpen); const b = document.querySelector('.menu-btn'); if (b) { b.innerHTML = S.navOpen ? I.close : I.menu; b.setAttribute('aria-expanded', S.navOpen); } },
  'comp-nav': el => { S.comp = el.dataset.v; S.play = { variant: LIB[S.comp].variants[0], size: 'md', state: 'default' }; S.section = 'components'; S.navGroups.components = true; S.navOpen = false; render(); },
  'comp-tab': el => { S.compTab = el.dataset.v; render(true); const p = document.querySelector('.tab-panel'); if (p) p.classList.add('anim'); },
  theme: el => toggleTheme(el),
  block: el => { const k = el.dataset.v; const id = S.ws.order.find(x => S.ws.systems[x]); if (id) { if (k === 'components') S.navGroups.components = true; openSystem(id, k); } else ACTIONS.new(); },
  open: el => openSystem(el.dataset.id),
  duplicate: el => { const src = S.ws.systems[el.dataset.id]; const s = clone(src); s.id = uid(); s.name = src.name + ' copy'; s.createdAt = s.updatedAt = new Date().toISOString(); S.ws.systems[s.id] = s; S.ws.order.splice(S.ws.order.indexOf(src.id) + 1, 0, s.id); Store.queue(s); render(true); toast('Duplicated'); },
  delete: el => { const s = S.ws.systems[el.dataset.id]; openDialog({ title: `Delete “${s.name}”?`, body: 'This permanently removes the design system. Download its project file first if you might need it again.', ok: 'Delete', danger: true, onOk: () => { delete S.ws.systems[s.id]; S.ws.order = S.ws.order.filter(x => x !== s.id); Store.remove(s.id); S.dialog = null; render(true); toast('Deleted'); } }); },
  'export-project': el => { const s = S.ws.systems[el.dataset.id]; download(`${slugify(s.name)}.designbazaar.json`, projectFile(s)); },
  backup: () => download(`design-bazaar-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify({ designBazaar: 1, kind: 'workspace', exportedAt: new Date().toISOString(), systems: S.ws.order.map(id => S.ws.systems[id]).filter(Boolean) }, null, 2)),
  import: () => document.getElementById('import-file').click(),
  rename: () => openDialog({ title: 'Rename design system', input: cur().name, inputLabel: 'Name', ok: 'Rename', onOk: () => { const v = document.getElementById('dlg-input').value.trim(); if (v) { cur().name = v; touch(); } S.dialog = null; render(true); } }),
  'dialog-ok': () => { const d = S.dialog; if (d && d.onOk) d.onOk(); else closeDialog(); },
  'dialog-cancel': () => closeDialog(),
  'dialog-close-bg': (el, e) => { if (e.target === el) closeDialog(); },
  comp: el => { S.comp = el.dataset.v; S.play = { variant: LIB[S.comp].variants[0], size: 'md', state: 'default' }; render(true); },
  play: el => { S.play[el.dataset.k] = el.dataset.v; render(true); },
  'set-num': el => { setPath(cur(), el.dataset.path, Number(el.dataset.v)); touch(); render(true); },
  'radius-preset': el => { cur().radius = clone(RADIUS_PRESETS[el.dataset.v]); touch(); render(true); },
  'reset-sem': () => openDialog({ title: 'Reset semantic mapping?', body: 'All semantic tokens go back to their default palette steps for light and dark mode.', ok: 'Reset', onOk: () => { cur().semantic = clone(SEM_DEFAULTS); touch(); S.dialog = null; render(true); } }),
  autofix: () => { const before = vres().contrastPass; autoFixSemantic(cur()); touch(); render(true); const after = vres().contrastPass; toast(after > before ? `Fixed ${after - before} contrast pair${after - before > 1 ? 's' : ''}` : after === vres().contrastTotal ? 'All contrast pairs already pass' : 'Some pairs need a manual change'); },
  'extract-pick': () => { const f = document.getElementById('extract-file'); if (f) f.click(); },
  'extract-clear': () => { S.extract = null; render(true); },
  'extract-apply': () => { const r = S.extract.roles; applyExtracted(r); cur().themeName = 'From image'; touch(); render(true); const V = vres(); toast(`Applied image colors · ${V.contrastPass}/${V.contrastTotal} contrast pairs pass`); },
  'play-motion': () => { document.querySelectorAll('#motion-demo .motion-track').forEach(t => t.classList.toggle('go')); },
  'preview-mode': el => { S.previewMode = el.dataset.v; render(true); },
  fmt: el => { S.exportFmt = el.dataset.v; render(true); },
  'copy-fmt': () => copyText(formatOutput(S.exportFmt)[1]),
  'dl-fmt': () => { const [n, c] = formatOutput(S.exportFmt); download(n, c); },
  'dl-md': () => { const [n, c] = formatOutput('md'); download(n, c); },
  'dl-report': () => { const [n, c] = formatOutput('report'); download(n, c); },
  'dl-zip': () => { const s = cur(); download(`${slugify(s.name)}-v${s.version}.zip`, new Blob([exportBundle(s, tokens(), vres())], { type: 'application/zip' })); },
  bump: el => { const s = cur(); const nv = bumpVersion(s.version, el.dataset.v); const note = (document.getElementById('bump-note') || {}).value || ''; s.version = nv; s.changelog.push({ version: nv, date: new Date().toISOString().slice(0, 10), note: note.trim() || 'Updated tokens and components.' }); S.bumpNote = ''; touch(); render(true); toast(`Version ${nv}`); }
};

document.addEventListener('click', e => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const fn = ACTIONS[el.dataset.action];
  if (fn) { if (el.tagName === 'A') e.preventDefault(); fn(el, e); }
});
document.addEventListener('input', e => {
  const el = e.target;
  if (el.dataset.bind && cur()) {
    const v = readVal(el);
    if (v === undefined) return;
    setPath(cur(), el.dataset.bind, v);
    syncSame(el, 'data-bind');
    touch(); live();
    if (el.dataset.bind === 'name') { const c = document.querySelector('.crumb strong'); if (c) c.textContent = v; }
  } else if (el.dataset.wbind && S.wizard) {
    const v = readVal(el); if (v === undefined) return;
    if (el.dataset.wbind === 'name') S.wizard.name = v; else setPath(S.wizard.brief, el.dataset.wbind, v);
    syncSame(el, 'data-wbind');
  } else if (el.dataset.bbind && cur()) {
    const v = readVal(el); if (v === undefined) return;
    setPath(cur().brief, el.dataset.bbind, v); syncSame(el, 'data-bbind'); touch();
  } else if (el.id === 'bump-note') S.bumpNote = el.value;
});
document.addEventListener('change', e => {
  const el = e.target;
  if (el.dataset.sem && cur()) { const [m, n] = el.dataset.sem.split('|'); cur().semantic[m][n] = el.value; touch(); live(); return; }
  if (el.dataset.actionChange === 'apply-style') { S.applyStyle = el.checked; return; }
  if (el.dataset.actionChange === 'cvd') { S.cvd = el.value; render(true); return; }
  if (el.dataset.actionChange === 'extract-use' && el.value && cur()) { const k = el.value; applyExtracted({ [k]: el.dataset.hex }); toast(`${PALETTE_LABELS[k]} set to ${el.dataset.hex}`); return; }
  if (el.id === 'extract-file' && el.files && el.files[0]) { processImage(el.files[0]); el.value = ''; return; }
  if (el.id === 'import-file' && el.files && el.files[0]) { handleImport(el.files[0]); el.value = ''; return; }
  if ((el.dataset.bind || el.dataset.wbind || el.dataset.bbind) && el.type === 'checkbox') { const attr = el.dataset.wbind ? 'wbind' : el.dataset.bbind ? 'bbind' : 'bind'; const target = attr === 'wbind' ? S.wizard.brief : attr === 'bbind' ? cur().brief : cur(); setPath(target, el.dataset[attr], el.checked); if (attr !== 'wbind') touch(); }
  if (el.dataset.rerender !== undefined) render(true);
  else if (el.dataset.bind === 'name') render(true);
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && S.dialog) closeDialog();
  else if (e.key === 'Escape' && S.navOpen) ACTIONS['nav-toggle']();
  if (e.key === 'Enter' && S.dialog && e.target.id === 'dlg-input') { e.preventDefault(); ACTIONS['dialog-ok'](); }
});
['dragenter', 'dragover'].forEach(t => document.addEventListener(t, e => { const z = e.target.closest && e.target.closest('[data-drop]'); if (z) { e.preventDefault(); z.classList.add('over'); } }));
document.addEventListener('dragleave', e => { const z = e.target.closest && e.target.closest('[data-drop]'); if (z && !z.contains(e.relatedTarget)) z.classList.remove('over'); });
document.addEventListener('drop', e => { const z = e.target.closest && e.target.closest('[data-drop]'); if (!z) return; e.preventDefault(); z.classList.remove('over'); const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]; if (f) processImage(f); });
document.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.classList && e.target.classList.contains('dropzone')) { e.preventDefault(); ACTIONS['extract-pick'](); } });
window.addEventListener('beforeunload', () => Store.saveLocal());

/* ---------------- boot ---------------- */
(function boot() {
  const saved = Store.loadLocal();
  if (saved && saved.systems) {
    Object.values(saved.systems).forEach(s => { try { const n = normalizeSystem(s); S.ws.systems[n.id] = n; } catch (e) { } });
    S.ws.order = (saved.order || []).filter(id => S.ws.systems[id]);
    Object.keys(S.ws.systems).forEach(id => { if (!S.ws.order.includes(id)) S.ws.order.push(id); });
  }
  render();
  Store.connect();
  initDownloads();
})();
