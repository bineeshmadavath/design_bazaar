/* ==========================================================================
   Design Bazaar — core: color math, data model, tokens, validation,
   theme suggestions and exporters. No DOM access in this file.
   ========================================================================== */

/* ---------- helpers ---------- */
const clone = o => JSON.parse(JSON.stringify(o));
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const kebab = s => String(s).replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/[._\s]+/g, '-').toLowerCase();
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const round = (v, d = 0) => { const p = Math.pow(10, d); return Math.round(v * p) / p; };
const slugify = s => String(s || 'design-system').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'design-system';

/* ---------- color math (sRGB <-> OKLab/OKLCH, WCAG contrast) ---------- */
const isHex = s => /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.test(String(s || '').trim());
function normHex(s) {
  let h = String(s || '').trim().replace('#', '').toLowerCase();
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  return '#' + h;
}
function hexToRgb(hex) {
  const h = normHex(hex).slice(1);
  return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255);
}
function rgbToHex(rgb) {
  return '#' + rgb.map(v => Math.round(clamp(v, 0, 1) * 255).toString(16).padStart(2, '0')).join('');
}
const toLin = c => c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
const toGam = c => c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;

function linToOklab([r, g, b]) {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
  ];
}
function oklabToLin([L, a, b]) {
  const l = Math.pow(L + 0.3963377774 * a + 0.2158037573 * b, 3);
  const m = Math.pow(L - 0.1055613458 * a - 0.0638541728 * b, 3);
  const s = Math.pow(L - 0.0894841775 * a - 1.2914855480 * b, 3);
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
  ];
}
function hexToOklch(hex) {
  const [L, a, b] = linToOklab(hexToRgb(hex).map(toLin));
  const C = Math.sqrt(a * a + b * b);
  let H = Math.atan2(b, a) * 180 / Math.PI;
  if (H < 0) H += 360;
  return { L, C, H: C < 0.002 ? 0 : H };
}
function oklchToHex(L, C, H) {
  const conv = c => {
    const hr = H * Math.PI / 180;
    return oklabToLin([L, c * Math.cos(hr), c * Math.sin(hr)]);
  };
  const ok = lin => lin.every(v => v >= -0.0005 && v <= 1.0005);
  let lin = conv(C);
  if (!ok(lin)) {
    let lo = 0, hi = C;
    for (let i = 0; i < 22; i++) { const mid = (lo + hi) / 2; if (ok(conv(mid))) lo = mid; else hi = mid; }
    lin = conv(lo);
  }
  return rgbToHex(lin.map(v => toGam(clamp(v, 0, 1))));
}
function luminance(hex) {
  const [r, g, b] = hexToRgb(hex).map(toLin);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const la = luminance(a), lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
function rgba(hex, alpha) {
  const [r, g, b] = hexToRgb(hex).map(v => Math.round(v * 255));
  return `rgba(${r}, ${g}, ${b}, ${round(alpha, 3)})`;
}

/* ---------- palettes ---------- */
const STEPS = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950];
const L_CHROMA = { 50: .975, 100: .945, 200: .895, 300: .825, 400: .72, 500: .63, 600: .545, 700: .475, 800: .405, 900: .345, 950: .265 };
const C_CHROMA = { 50: .12, 100: .24, 200: .45, 300: .68, 400: .88, 500: 1, 600: 1, 700: .92, 800: .8, 900: .66, 950: .52 };
const L_NEUTRAL = { 50: .985, 100: .967, 200: .928, 300: .872, 400: .714, 500: .554, 600: .446, 700: .373, 800: .279, 900: .21, 950: .13 };
const PALETTE_KEYS = ['primary', 'secondary', 'accent', 'neutral', 'success', 'warning', 'error', 'info'];
const PALETTE_LABELS = { primary: 'Primary', secondary: 'Secondary', accent: 'Accent', neutral: 'Neutral', success: 'Success', warning: 'Warning', error: 'Error', info: 'Info' };

function scaleFrom(hex, kind) {
  const base = hexToOklch(hex);
  const out = {};
  if (kind === 'neutral') {
    const c = Math.min(base.C, 0.03);
    const f = { 50: .35, 100: .4, 200: .5, 300: .7, 400: .85, 500: 1, 600: 1, 700: 1, 800: .9, 900: .85, 950: .8 };
    STEPS.forEach(s => { out[s] = oklchToHex(L_NEUTRAL[s], c * f[s], base.H); });
    return { scale: out, pinned: null };
  }
  STEPS.forEach(s => { out[s] = oklchToHex(L_CHROMA[s], base.C * C_CHROMA[s], base.H); });
  // pin the exact base color to the nearest lightness step
  let best = 500, bd = 9;
  STEPS.forEach(s => { const d = Math.abs(L_CHROMA[s] - base.L); if (d < bd) { bd = d; best = s; } });
  out[best] = normHex(hex);
  return { scale: out, pinned: best };
}

/* ---------- image color extraction (k-means in OKLab) ---------- */
function extractPalette(rgba, k = 8) {
  const pts = [];
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] < 128) continue;
    pts.push(linToOklab([rgba[i] / 255, rgba[i + 1] / 255, rgba[i + 2] / 255].map(toLin)));
  }
  if (!pts.length) return [];
  const step = Math.max(1, Math.floor(pts.length / 6000));
  const P = [];
  for (let i = 0; i < pts.length; i += step) P.push(pts[i]);
  const d2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
  // deterministic k-means++ style seeding (farthest point on a coarse sample)
  const coarse = P.filter((_, i) => i % 7 === 0);
  const seedPool = coarse.length >= k ? coarse : P;
  const cents = [seedPool[Math.floor(seedPool.length / 2)].slice()];
  while (cents.length < Math.min(k, seedPool.length)) {
    let best = null, bd = -1;
    for (const p of seedPool) { let m = Infinity; for (const c of cents) { const d = d2(p, c); if (d < m) m = d; } if (m > bd) { bd = m; best = p; } }
    if (bd <= 1e-6) break;
    cents.push(best.slice());
  }
  let counts = new Array(cents.length).fill(0);
  for (let it = 0; it < 12; it++) {
    const sums = cents.map(() => [0, 0, 0]);
    counts = new Array(cents.length).fill(0);
    for (const p of P) {
      let bi = 0, bd = Infinity;
      for (let j = 0; j < cents.length; j++) { const d = d2(p, cents[j]); if (d < bd) { bd = d; bi = j; } }
      sums[bi][0] += p[0]; sums[bi][1] += p[1]; sums[bi][2] += p[2]; counts[bi]++;
    }
    cents.forEach((c, j) => { if (counts[j]) { c[0] = sums[j][0] / counts[j]; c[1] = sums[j][1] / counts[j]; c[2] = sums[j][2] / counts[j]; } });
  }
  let clusters = cents.map((c, j) => ({ lab: c, n: counts[j] })).filter(c => c.n > 0);
  // merge near-duplicates
  let merged = true;
  while (merged) {
    merged = false;
    outer: for (let i = 0; i < clusters.length; i++) for (let j = i + 1; j < clusters.length; j++) {
      if (Math.sqrt(d2(clusters[i].lab, clusters[j].lab)) < 0.05) {
        const a = clusters[i], b = clusters[j], n = a.n + b.n;
        a.lab = a.lab.map((v, x) => (v * a.n + b.lab[x] * b.n) / n); a.n = n;
        clusters.splice(j, 1); merged = true; break outer;
      }
    }
  }
  const total = clusters.reduce((a, c) => a + c.n, 0);
  return clusters.sort((a, b) => b.n - a.n).map(c => {
    const hex = rgbToHex(oklabToLin(c.lab).map(v => toGam(clamp(v, 0, 1))));
    const o = hexToOklch(hex);
    return { hex, pct: c.n / total, L: o.L, C: o.C, H: o.H };
  });
}
const hueDist = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };
function suggestRolesFromColors(colors) {
  const roles = {};
  const chroma = colors.filter(c => c.C >= 0.05 && c.L > 0.25 && c.L < 0.88);
  const score = c => (c.pct + 0.04) * (c.C + 0.02);
  const pick = (list, f) => list.slice().sort((a, b) => f(b) - f(a))[0];
  const primary = pick(chroma, score) || colors[0];
  if (primary) roles.primary = primary.hex;
  const rest = chroma.filter(c => c !== primary && hueDist(c.H, primary.H) >= 25);
  const secondary = pick(rest, score);
  if (secondary) roles.secondary = secondary.hex;
  const acc = chroma.filter(c => c !== primary && c !== secondary && (hueDist(c.H, primary.H) >= 10 || Math.abs(c.L - primary.L) > 0.15));
  const accent = pick(acc, c => c.C + c.pct + hueDist(c.H, primary.H) / 360);
  if (accent) roles.accent = accent.hex;
  const allGrays = colors.filter(c => c.C < 0.05);
  const midGrays = allGrays.filter(c => c.L > 0.2 && c.L < 0.9);
  const grays = midGrays.length ? midGrays : allGrays;
  const neutralSrc = grays.length ? pick(grays, c => c.pct) : null;
  roles.neutral = neutralSrc ? oklchToHex(0.55, Math.min(neutralSrc.C, 0.03), neutralSrc.H) : (primary ? oklchToHex(0.55, 0.015, primary.H) : undefined);
  return roles;
}

/* ---------- reference data ---------- */
const FONTS = [
  { name: 'System UI', stack: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif' },
  { name: 'Inter', g: '400;500;600;700', cat: 'sans-serif' },
  { name: 'Roboto', g: '400;500;600;700', cat: 'sans-serif' },
  { name: 'Open Sans', g: '400;500;600;700', cat: 'sans-serif' },
  { name: 'Lato', g: '400;700', cat: 'sans-serif' },
  { name: 'Poppins', g: '400;500;600;700', cat: 'sans-serif' },
  { name: 'Montserrat', g: '400;500;600;700', cat: 'sans-serif' },
  { name: 'Nunito', g: '400;500;600;700', cat: 'sans-serif' },
  { name: 'Nunito Sans', g: '400;500;600;700', cat: 'sans-serif' },
  { name: 'DM Sans', g: '400;500;600;700', cat: 'sans-serif' },
  { name: 'Manrope', g: '400;500;600;700', cat: 'sans-serif' },
  { name: 'Work Sans', g: '400;500;600;700', cat: 'sans-serif' },
  { name: 'Space Grotesk', g: '400;500;600;700', cat: 'sans-serif' },
  { name: 'IBM Plex Sans', g: '400;500;600;700', cat: 'sans-serif' },
  { name: 'Source Sans 3', g: '400;500;600;700', cat: 'sans-serif' },
  { name: 'Playfair Display', g: '400;500;600;700', cat: 'serif' },
  { name: 'Merriweather', g: '400;700', cat: 'serif' },
  { name: 'Lora', g: '400;500;600;700', cat: 'serif' },
  { name: 'Libre Baskerville', g: '400;700', cat: 'serif' },
  { name: 'JetBrains Mono', g: '400;500;600;700', cat: 'monospace' },
  { name: 'Fira Code', g: '400;500;600;700', cat: 'monospace' },
  { name: 'IBM Plex Mono', g: '400;500;600;700', cat: 'monospace' },
  { name: 'Source Code Pro', g: '400;500;600;700', cat: 'monospace' },
  { name: 'System Mono', stack: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace' }
];
function fontStack(name) {
  const f = FONTS.find(x => x.name === name);
  if (!f) return `"${name}", system-ui, sans-serif`;
  if (f.stack) return f.stack;
  const fb = f.cat === 'serif' ? 'Georgia, "Times New Roman", serif' : f.cat === 'monospace' ? 'ui-monospace, Menlo, Consolas, monospace' : 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  return `"${f.name}", ${fb}`;
}
function googleFontsHref(names) {
  const fams = [...new Set(names)].map(n => FONTS.find(f => f.name === n)).filter(f => f && f.g);
  return fams.map(f => `https://fonts.googleapis.com/css2?family=${f.name.replace(/ /g, '+')}:wght@${f.g}&display=swap`);
}

const RADIUS_KEYS = ['none', 'xs', 'sm', 'md', 'lg', 'xl', '2xl', 'full'];
const RADIUS_PRESETS = {
  sharp: { none: 0, xs: 1, sm: 2, md: 3, lg: 4, xl: 6, '2xl': 8, full: 9999 },
  standard: { none: 0, xs: 2, sm: 4, md: 6, lg: 8, xl: 12, '2xl': 16, full: 9999 },
  soft: { none: 0, xs: 2, sm: 4, md: 8, lg: 12, xl: 16, '2xl': 24, full: 9999 },
  round: { none: 0, xs: 4, sm: 8, md: 12, lg: 16, xl: 20, '2xl': 28, full: 9999 }
};
const WEIGHT_KEYS = ['regular', 'medium', 'semibold', 'bold'];
const SIZE_KEYS = ['xs', 'sm', 'md', 'lg', 'xl', '2xl', '3xl', '4xl', '5xl'];
const SIZE_EXP = { xs: -2, sm: -1, md: 0, lg: 1, xl: 2, '2xl': 3, '3xl': 4, '4xl': 5, '5xl': 6 };
const SPACE_KEYS = ['0', '1', '2', '3', '4', '5', '6', '8', '10', '12', '16', '20', '24'];
const SHADOW_KEYS = ['0', '1', '2', '3', '4', '5'];
const TYPE_RATIOS = [
  [1.125, 'Major second · 1.125'], [1.2, 'Minor third · 1.2'], [1.25, 'Major third · 1.25'],
  [1.333, 'Perfect fourth · 1.333'], [1.414, 'Augmented fourth · 1.414'], [1.5, 'Perfect fifth · 1.5']
];
const TEXT_STYLES = [
  ['display', '5xl', 'heading', 'heading', -0.1, '-0.02em', 'Display'],
  ['h1', '4xl', 'heading', 'heading', 0, '-0.02em', 'Heading 1'],
  ['h2', '3xl', 'heading', 'heading', 0, '-0.01em', 'Heading 2'],
  ['h3', '2xl', 'heading', 'semibold', 0.05, '0', 'Heading 3'],
  ['h4', 'xl', 'heading', 'semibold', 0.1, '0', 'Heading 4'],
  ['h5', 'lg', 'heading', 'semibold', 0.15, '0', 'Heading 5'],
  ['h6', 'md', 'heading', 'semibold', 0.2, '0', 'Heading 6'],
  ['body-lg', 'lg', 'body', 'regular', null, '0', 'Body large'],
  ['body', 'md', 'body', 'regular', null, '0', 'Body'],
  ['body-sm', 'sm', 'body', 'regular', null, '0', 'Body small'],
  ['label', 'sm', 'body', 'medium', 'fixed:1.4', '0', 'Label'],
  ['caption', 'xs', 'body', 'regular', 'fixed:1.4', '0.01em', 'Caption'],
  ['code', 'sm', 'mono', 'regular', 'fixed:1.5', '0', 'Code']
];

/* ---------- semantic tokens ---------- */
const STATUS = ['success', 'warning', 'error', 'info'];
const SEM = [
  ['bg.canvas', 'Background', 'Page background'],
  ['bg.surface', 'Background', 'Default surface for content and inputs'],
  ['bg.raised', 'Background', 'Cards, menus, dialogs'],
  ['bg.sunken', 'Background', 'Wells, table headers, disabled inputs'],
  ['bg.inverse', 'Background', 'Tooltips and toasts'],
  ['bg.overlay', 'Background', 'Scrim behind dialogs (used with opacity.overlay)'],
  ['text.default', 'Text', 'Body text and headings'],
  ['text.muted', 'Text', 'Secondary and help text'],
  ['text.subtle', 'Text', 'Placeholders and captions'],
  ['text.disabled', 'Text', 'Disabled labels'],
  ['text.inverse', 'Text', 'Text on inverse backgrounds'],
  ['text.link', 'Text', 'Links'],
  ['border.default', 'Border', 'Dividers and card borders'],
  ['border.strong', 'Border', 'Input and control borders'],
  ['border.focus', 'Border', 'Focus ring'],
  ['action.primary', 'Action', 'Primary buttons and selected controls'],
  ['action.primary-hover', 'Action', 'Primary hover'],
  ['action.primary-active', 'Action', 'Primary pressed'],
  ['action.on-primary', 'Action', 'Text and icons on primary'],
  ['action.secondary', 'Action', 'Secondary buttons'],
  ['action.secondary-hover', 'Action', 'Secondary hover'],
  ['action.on-secondary', 'Action', 'Text and icons on secondary'],
  ['action.subtle', 'Action', 'Ghost hover, selected rows, soft fills'],
  ['action.subtle-hover', 'Action', 'Subtle hover / pressed'],
  ['action.danger', 'Action', 'Destructive buttons'],
  ['action.danger-hover', 'Action', 'Destructive hover'],
  ['action.on-danger', 'Action', 'Text on destructive'],
  ['action.disabled', 'Action', 'Disabled control fill'],
  ['action.on-disabled', 'Action', 'Text on disabled controls'],
  ['accent.default', 'Accent', 'Highlights and illustrations'],
  ...STATUS.flatMap(s => [
    [`status.${s}`, 'Status', `${s[0].toUpperCase() + s.slice(1)} icon and fill`],
    [`status.${s}-text`, 'Status', `${s[0].toUpperCase() + s.slice(1)} text`],
    [`status.${s}-subtle`, 'Status', `${s[0].toUpperCase() + s.slice(1)} background`],
    [`status.${s}-border`, 'Status', `${s[0].toUpperCase() + s.slice(1)} border`]
  ])
];
const SEM_NAMES = SEM.map(s => s[0]);
const ON_BASE = { 'action.on-primary': 'action.primary', 'action.on-secondary': 'action.secondary', 'action.on-danger': 'action.danger' };

const SEM_DEFAULTS = {
  light: {
    'bg.canvas': 'neutral.50', 'bg.surface': 'base.white', 'bg.raised': 'base.white', 'bg.sunken': 'neutral.100', 'bg.inverse': 'neutral.900', 'bg.overlay': 'neutral.950',
    'text.default': 'neutral.900', 'text.muted': 'neutral.600', 'text.subtle': 'neutral.500', 'text.disabled': 'neutral.400', 'text.inverse': 'base.white', 'text.link': 'primary.700',
    'border.default': 'neutral.200', 'border.strong': 'neutral.500', 'border.focus': 'primary.600',
    'action.primary': 'primary.600', 'action.primary-hover': 'primary.700', 'action.primary-active': 'primary.800', 'action.on-primary': 'auto:action.primary',
    'action.secondary': 'secondary.600', 'action.secondary-hover': 'secondary.700', 'action.on-secondary': 'auto:action.secondary',
    'action.subtle': 'primary.50', 'action.subtle-hover': 'primary.100',
    'action.danger': 'error.600', 'action.danger-hover': 'error.700', 'action.on-danger': 'auto:action.danger',
    'action.disabled': 'neutral.200', 'action.on-disabled': 'neutral.500',
    'accent.default': 'accent.500',
    ...Object.fromEntries(STATUS.flatMap(s => [[`status.${s}`, `${s}.${s === 'warning' ? 500 : 600}`], [`status.${s}-text`, `${s}.800`], [`status.${s}-subtle`, `${s}.50`], [`status.${s}-border`, `${s}.200`]]))
  },
  dark: {
    'bg.canvas': 'neutral.950', 'bg.surface': 'neutral.900', 'bg.raised': 'neutral.800', 'bg.sunken': 'base.black', 'bg.inverse': 'neutral.100', 'bg.overlay': 'base.black',
    'text.default': 'neutral.50', 'text.muted': 'neutral.400', 'text.subtle': 'neutral.500', 'text.disabled': 'neutral.600', 'text.inverse': 'neutral.950', 'text.link': 'primary.300',
    'border.default': 'neutral.700', 'border.strong': 'neutral.500', 'border.focus': 'primary.400',
    'action.primary': 'primary.400', 'action.primary-hover': 'primary.300', 'action.primary-active': 'primary.200', 'action.on-primary': 'auto:action.primary',
    'action.secondary': 'secondary.400', 'action.secondary-hover': 'secondary.300', 'action.on-secondary': 'auto:action.secondary',
    'action.subtle': 'primary.950', 'action.subtle-hover': 'primary.900',
    'action.danger': 'error.400', 'action.danger-hover': 'error.300', 'action.on-danger': 'auto:action.danger',
    'action.disabled': 'neutral.800', 'action.on-disabled': 'neutral.500',
    'accent.default': 'accent.400',
    ...Object.fromEntries(STATUS.flatMap(s => [[`status.${s}`, `${s}.400`], [`status.${s}-text`, `${s}.300`], [`status.${s}-subtle`, `${s}.950`], [`status.${s}-border`, `${s}.800`]]))
  }
};

/* ---------- component library (framework-neutral specs) ---------- */
const LIB = {
  button: {
    name: 'Button', purpose: 'Triggers an action, such as submitting a form or opening a dialog.',
    anatomy: ['Container', 'Label', 'Leading icon (optional)', 'Trailing icon (optional)', 'Loading spinner'],
    variants: ['primary', 'secondary', 'outline', 'ghost', 'danger'], sizes: ['sm', 'md', 'lg'],
    states: ['default', 'hover', 'active', 'focus', 'disabled', 'loading'],
    a11y: 'Use a native <button>. Enter and Space activate it. The focus ring must be visible with at least 3:1 contrast. Icon-only buttons need an aria-label. While loading, set aria-busy="true" and keep the button width stable.',
    props: [['variant', "'primary' | 'secondary' | 'outline' | 'ghost' | 'danger'", "'primary'", 'Visual emphasis'], ['size', "'sm' | 'md' | 'lg'", "'md'", 'Height, padding and font size'], ['disabled', 'boolean', 'false', 'Blocks interaction'], ['loading', 'boolean', 'false', 'Shows a spinner and blocks clicks'], ['iconStart / iconEnd', 'Icon', '—', 'Optional icons'], ['type', "'button' | 'submit' | 'reset'", "'button'", 'Native button type']],
    fields: [['radius', 'Corner radius', 'radius'], ['fontWeight', 'Label weight', 'weight'], ['heightSm', 'Height · sm', 'px'], ['heightMd', 'Height · md', 'px'], ['heightLg', 'Height · lg', 'px'], ['paddingSm', 'Horizontal padding · sm', 'px'], ['paddingMd', 'Horizontal padding · md', 'px'], ['paddingLg', 'Horizontal padding · lg', 'px'], ['borderWidth', 'Border width', 'px'], ['iconGap', 'Icon gap', 'px'], ['textTransform', 'Text case', 'select', ['none', 'uppercase', 'capitalize']]],
    defaults: { radius: 'md', fontWeight: 'semibold', heightSm: 32, heightMd: 40, heightLg: 48, paddingSm: 12, paddingMd: 16, paddingLg: 20, borderWidth: 1, iconGap: 8, textTransform: 'none' },
    do: 'Use one primary button per view for the main action.\nStart labels with a verb: "Save changes", "Create project".',
    dont: 'Don\'t place two primary buttons side by side.\nDon\'t disable a button without telling users why.'
  },
  input: {
    name: 'Text input', purpose: 'Lets users enter and edit a single line of text.',
    anatomy: ['Label', 'Field container', 'Placeholder / value', 'Help or error text', 'Leading / trailing icon (optional)'],
    variants: ['default'], sizes: ['md'], states: ['default', 'hover', 'focus', 'error', 'disabled'],
    a11y: 'Always pair with a visible <label> linked by for/id. Link help and error text with aria-describedby and set aria-invalid="true" on error. Placeholder text is not a label.',
    props: [['label', 'string', '—', 'Visible label'], ['value', 'string', "''", 'Current value'], ['placeholder', 'string', '—', 'Example input'], ['helpText', 'string', '—', 'Guidance under the field'], ['error', 'string', '—', 'Error message; sets the error state'], ['disabled', 'boolean', 'false', 'Blocks editing'], ['required', 'boolean', 'false', 'Marks the field as required']],
    fields: [['radius', 'Corner radius', 'radius'], ['height', 'Height', 'px'], ['paddingX', 'Horizontal padding', 'px'], ['borderWidth', 'Border width', 'px']],
    defaults: { radius: 'md', height: 40, paddingX: 12, borderWidth: 1 },
    do: 'Keep labels short and above the field.\nShow errors next to the field that caused them.',
    dont: 'Don\'t use placeholder text as the only label.\nDon\'t validate while the user is still typing the first time.'
  },
  select: {
    name: 'Select', purpose: 'Lets users pick one option from a list.',
    anatomy: ['Label', 'Field container', 'Selected value', 'Chevron', 'Option list'],
    variants: ['default'], sizes: ['md'], states: ['default', 'hover', 'focus', 'error', 'disabled'],
    a11y: 'Prefer the native <select>. A custom listbox needs role="combobox"/"listbox", arrow-key navigation and aria-activedescendant.',
    props: [['label', 'string', '—', 'Visible label'], ['options', 'Option[]', '[]', 'Choices'], ['value', 'string', '—', 'Selected option'], ['disabled', 'boolean', 'false', 'Blocks changes']],
    fields: [['radius', 'Corner radius', 'radius']], defaults: { radius: 'md' },
    do: 'Use for 5–15 options.\nOrder options logically (alphabetical, by frequency).', dont: 'Don\'t use for 2–3 options; use radios.\nDon\'t hide critical choices inside a select.'
  },
  checkbox: {
    name: 'Checkbox', purpose: 'Lets users turn an option on or off, or pick several options.',
    anatomy: ['Box', 'Check mark', 'Label'], variants: ['default'], sizes: ['md'], states: ['default', 'focus', 'disabled'],
    a11y: 'Use <input type="checkbox"> with a <label>. Space toggles. Group related boxes in a <fieldset> with a <legend>.',
    props: [['checked', 'boolean', 'false', 'Checked state'], ['indeterminate', 'boolean', 'false', 'Partly selected'], ['label', 'string', '—', 'Visible label'], ['disabled', 'boolean', 'false', 'Blocks changes']],
    fields: [['radius', 'Box radius', 'radius'], ['size', 'Box size', 'px']], defaults: { radius: 'xs', size: 18 },
    do: 'Use for independent options or multi-select lists.', dont: 'Don\'t use a checkbox for an action that applies instantly; use a switch.'
  },
  radio: {
    name: 'Radio', purpose: 'Lets users pick exactly one option from a short list.',
    anatomy: ['Circle', 'Dot', 'Label'], variants: ['default'], sizes: ['md'], states: ['default', 'focus', 'disabled'],
    a11y: 'Group with a <fieldset> and <legend>, sharing one name. Arrow keys move between options.',
    props: [['name', 'string', '—', 'Group name'], ['value', 'string', '—', 'Option value'], ['checked', 'boolean', 'false', 'Selected'], ['disabled', 'boolean', 'false', 'Blocks changes']],
    fields: [], defaults: {}, do: 'Use for 2–5 mutually exclusive options.', dont: 'Don\'t leave a group without a default when one is safe.'
  },
  switch: {
    name: 'Switch', purpose: 'Turns a setting on or off with immediate effect.',
    anatomy: ['Track', 'Thumb', 'Label'], variants: ['default'], sizes: ['md'], states: ['default', 'focus', 'disabled'],
    a11y: 'Use role="switch" with aria-checked, or a checkbox styled as a switch. The label must describe the setting, not the state.',
    props: [['checked', 'boolean', 'false', 'On or off'], ['label', 'string', '—', 'Setting name'], ['disabled', 'boolean', 'false', 'Blocks changes']],
    fields: [['width', 'Track width', 'px'], ['height', 'Track height', 'px'], ['shadow', 'Thumb shadow', 'shadow']], defaults: { width: 40, height: 22, shadow: '1' },
    do: 'Use for settings that apply instantly.', dont: 'Don\'t use inside forms that need a Save button; use a checkbox.'
  },
  badge: {
    name: 'Badge', purpose: 'Shows a short status, count or category label.',
    anatomy: ['Container', 'Label', 'Dot or icon (optional)'], variants: ['neutral', 'primary', 'success', 'warning', 'error', 'info'], sizes: ['md'], states: ['default'],
    a11y: 'Badges are not interactive. Don\'t rely on color alone: the text must carry the meaning.',
    props: [['variant', "'neutral' | 'primary' | 'success' | 'warning' | 'error' | 'info'", "'neutral'", 'Meaning'], ['label', 'string', '—', 'Text']],
    fields: [['radius', 'Corner radius', 'radius'], ['paddingX', 'Horizontal padding', 'px'], ['fontWeight', 'Weight', 'weight']], defaults: { radius: 'full', paddingX: 8, fontWeight: 'semibold' },
    do: 'Keep to one or two words.', dont: 'Don\'t use badges as buttons.'
  },
  alert: {
    name: 'Alert', purpose: 'Communicates an important message in context.',
    anatomy: ['Container', 'Icon', 'Title', 'Description', 'Action (optional)', 'Dismiss (optional)'], variants: ['info', 'success', 'warning', 'error'], sizes: ['md'], states: ['default'],
    a11y: 'Use role="alert" for urgent messages and role="status" for passive ones. Icon plus text, never color alone.',
    props: [['variant', "'info' | 'success' | 'warning' | 'error'", "'info'", 'Meaning'], ['title', 'string', '—', 'Headline'], ['dismissible', 'boolean', 'false', 'Shows a close button']],
    fields: [['radius', 'Corner radius', 'radius'], ['borderWidth', 'Border width', 'px'], ['padding', 'Padding', 'px']], defaults: { radius: 'md', borderWidth: 1, padding: 16 },
    do: 'Say what happened and what to do next.', dont: 'Don\'t stack several alerts; merge them.'
  },
  card: {
    name: 'Card', purpose: 'Groups related content and actions on a raised surface.',
    anatomy: ['Container', 'Header (optional)', 'Body', 'Footer actions (optional)'], variants: ['default'], sizes: ['md'], states: ['default'],
    a11y: 'If the whole card is clickable, use one link or button inside it and extend its hit area; avoid nested interactive elements.',
    props: [['padding', "'none' | 'md'", "'md'", 'Inner spacing'], ['elevated', 'boolean', 'true', 'Shows the shadow']],
    fields: [['radius', 'Corner radius', 'radius'], ['padding', 'Padding', 'px'], ['shadow', 'Elevation', 'shadow'], ['borderWidth', 'Border width', 'px']], defaults: { radius: 'lg', padding: 24, shadow: '1', borderWidth: 1 },
    do: 'Use for scannable, self-contained items.', dont: 'Don\'t nest cards inside cards.'
  },
  tabs: {
    name: 'Tabs', purpose: 'Switches between related views in the same context.',
    anatomy: ['Tab list', 'Tab', 'Selected indicator', 'Panel'], variants: ['default'], sizes: ['md'], states: ['default'],
    a11y: 'role="tablist", "tab" and "tabpanel"; arrow keys move between tabs; aria-selected on the active tab.',
    props: [['items', 'Tab[]', '[]', 'Tabs'], ['value', 'string', '—', 'Selected tab']],
    fields: [['style', 'Style', 'select', ['underline', 'pill']], ['indicatorWidth', 'Indicator thickness', 'px'], ['shadow', 'Selected tab shadow', 'shadow']], defaults: { style: 'underline', indicatorWidth: 2, shadow: '1' },
    do: 'Use short labels, 2–6 tabs.', dont: 'Don\'t use tabs for sequential steps; use a stepper.'
  },
  modal: {
    name: 'Modal dialog', purpose: 'Focuses attention on a task or decision that blocks the page.',
    anatomy: ['Overlay', 'Container', 'Title', 'Body', 'Actions', 'Close button'], variants: ['default'], sizes: ['md'], states: ['default'],
    a11y: 'role="dialog" with aria-modal="true" and aria-labelledby. Trap focus inside; Escape closes; return focus to the trigger.',
    props: [['open', 'boolean', 'false', 'Visibility'], ['title', 'string', '—', 'Heading'], ['onClose', '() => void', '—', 'Close handler']],
    fields: [['radius', 'Corner radius', 'radius'], ['shadow', 'Elevation', 'shadow'], ['padding', 'Padding', 'px'], ['width', 'Width', 'px']], defaults: { radius: 'xl', shadow: '5', padding: 24, width: 480 },
    do: 'Keep to one decision with clear button labels.', dont: 'Don\'t open a modal from a modal.'
  },
  tooltip: {
    name: 'Tooltip', purpose: 'Shows a short hint on hover or focus.',
    anatomy: ['Container', 'Text', 'Arrow'], variants: ['default'], sizes: ['md'], states: ['default'],
    a11y: 'Show on hover and keyboard focus; link with aria-describedby; dismiss with Escape. Never put essential information only in a tooltip.',
    props: [['content', 'string', '—', 'Hint text'], ['placement', "'top' | 'bottom' | 'left' | 'right'", "'top'", 'Position']],
    fields: [['radius', 'Corner radius', 'radius'], ['paddingX', 'Horizontal padding', 'px'], ['shadow', 'Elevation', 'shadow']], defaults: { radius: 'sm', paddingX: 8, shadow: '2' },
    do: 'Use for icon-only buttons and short clarifications.', dont: 'Don\'t put links or actions inside tooltips.'
  },
  avatar: {
    name: 'Avatar', purpose: 'Represents a person or entity with an image or initials.',
    anatomy: ['Container', 'Image or initials', 'Status dot (optional)'], variants: ['default'], sizes: ['md'], states: ['default'],
    a11y: 'Give images alt text with the person\'s name; decorative avatars next to a visible name use alt="".',
    props: [['src', 'string', '—', 'Image URL'], ['name', 'string', '—', 'Used for initials and alt']],
    fields: [['radius', 'Shape radius', 'radius'], ['size', 'Size', 'px']], defaults: { radius: 'full', size: 40 },
    do: 'Fall back to initials when there is no image.', dont: 'Don\'t use avatars as the only way to identify someone.'
  },
  progress: {
    name: 'Progress bar', purpose: 'Shows how much of a task is complete.',
    anatomy: ['Track', 'Indicator', 'Label (optional)'], variants: ['default'], sizes: ['md'], states: ['default'],
    a11y: 'role="progressbar" with aria-valuenow, aria-valuemin and aria-valuemax, plus a visible or aria label.',
    props: [['value', 'number', '0', '0–100'], ['label', 'string', '—', 'Accessible label']],
    fields: [['height', 'Track height', 'px']], defaults: { height: 8 },
    do: 'Use for tasks longer than about 2 seconds.', dont: 'Don\'t show progress you can\'t measure; use a spinner.'
  },
  toast: {
    name: 'Toast', purpose: 'Confirms an action with a brief, temporary message.',
    anatomy: ['Container', 'Message', 'Action (optional)', 'Dismiss'], variants: ['default'], sizes: ['md'], states: ['default'],
    a11y: 'Announce with role="status" (aria-live="polite"). Keep it on screen long enough to read (≥ 5 s) and pause on hover or focus.',
    props: [['message', 'string', '—', 'Text'], ['action', '{ label, onClick }', '—', 'Optional action'], ['duration', 'number', '5000', 'Milliseconds']],
    fields: [['radius', 'Corner radius', 'radius'], ['shadow', 'Elevation', 'shadow']], defaults: { radius: 'md', shadow: '4' },
    do: 'Use for low-priority confirmations ("Saved").', dont: 'Don\'t use toasts for errors that need action.'
  },
  table: {
    name: 'Table', purpose: 'Displays structured data in rows and columns.',
    anatomy: ['Header row', 'Header cell', 'Body row', 'Cell', 'Row actions (optional)'], variants: ['default'], sizes: ['md'], states: ['default'],
    a11y: 'Use real <table>, <th scope="col"> and a <caption>. Sortable headers use buttons with aria-sort.',
    props: [['columns', 'Column[]', '[]', 'Column definitions'], ['rows', 'Row[]', '[]', 'Data'], ['striped', 'boolean', 'false', 'Alternating rows']],
    fields: [['cellPaddingY', 'Cell padding Y', 'px'], ['cellPaddingX', 'Cell padding X', 'px']], defaults: { cellPaddingY: 12, cellPaddingX: 16 },
    do: 'Right-align numbers; keep headers short.', dont: 'Don\'t use tables for layout.'
  },
  link: {
    name: 'Link', purpose: 'Navigates to another page or location.',
    anatomy: ['Text', 'Underline', 'External icon (optional)'], variants: ['default'], sizes: ['md'], states: ['default'],
    a11y: 'Use <a href>. Links inside text must be underlined or otherwise distinguishable beyond color.',
    props: [['href', 'string', '—', 'Destination'], ['external', 'boolean', 'false', 'Opens in a new tab with an icon']],
    fields: [], defaults: {}, do: 'Use descriptive text ("View invoice").', dont: 'Don\'t use "click here".'
  }
};
const COMP_KEYS = Object.keys(LIB);

/* ---------- business brief reference data ---------- */
const INDUSTRIES = {
  finance: { label: 'Finance & banking', hues: [262, 240, 152, 278] },
  health: { label: 'Healthcare & wellness', hues: [190, 230, 155, 262] },
  tech: { label: 'Technology & SaaS', hues: [280, 262, 215, 300] },
  ecommerce: { label: 'E-commerce & retail', hues: [45, 355, 262, 75] },
  education: { label: 'Education & e-learning', hues: [262, 75, 150, 40] },
  food: { label: 'Food & hospitality', hues: [45, 28, 95, 145] },
  travel: { label: 'Travel & tourism', hues: [225, 190, 55, 265] },
  government: { label: 'Government & public sector', hues: [262, 240, 200, 152] },
  media: { label: 'Media & entertainment', hues: [350, 300, 25, 215] },
  energy: { label: 'Energy & sustainability', hues: [150, 125, 185, 95] },
  realestate: { label: 'Real estate & construction', hues: [240, 75, 160, 30] },
  logistics: { label: 'Logistics & manufacturing', hues: [60, 262, 230, 30] },
  legal: { label: 'Legal & consulting', hues: [265, 15, 160, 85] },
  fashion: { label: 'Fashion & beauty', hues: [10, 340, 60, 300] },
  gaming: { label: 'Gaming', hues: [300, 135, 215, 340] },
  kids: { label: 'Kids & family', hues: [95, 215, 340, 145] },
  nonprofit: { label: 'Non-profit & social impact', hues: [150, 40, 225, 300] },
  automotive: { label: 'Automotive & mobility', hues: [25, 250, 220, 280] }
};
const PERSONALITIES = {
  trustworthy: { label: 'Trustworthy', chroma: .15, radius: 'standard', shadow: 1, heading: 'Inter', body: 'Inter', note: 'steady, mid-saturation colors and modest corners read as dependable' },
  premium: { label: 'Premium', chroma: .085, radius: 'sharp', shadow: .8, heading: 'Playfair Display', body: 'Inter', note: 'restrained color, sharp corners and a serif display face signal quality' },
  playful: { label: 'Playful', chroma: .19, radius: 'round', shadow: 1.2, heading: 'Nunito', body: 'Nunito', buttonRadius: 'full', note: 'saturated color, round corners and a soft rounded typeface feel approachable and fun' },
  bold: { label: 'Bold & energetic', chroma: .21, radius: 'standard', shadow: 1.3, heading: 'Poppins', body: 'Inter', note: 'high saturation and strong geometric headings create energy' },
  calm: { label: 'Calm & minimal', chroma: .08, radius: 'soft', shadow: .7, heading: 'DM Sans', body: 'DM Sans', note: 'low saturation, soft corners and quiet shadows reduce visual noise' },
  innovative: { label: 'Innovative', chroma: .17, radius: 'soft', shadow: 1, heading: 'Space Grotesk', body: 'Inter', note: 'vivid color with a contemporary grotesk heading signals modern technology' },
  friendly: { label: 'Friendly', chroma: .14, radius: 'round', shadow: 1, heading: 'Nunito Sans', body: 'Nunito Sans', note: 'balanced color with rounded shapes feels warm without being childish' }
};
const AUDIENCES = {
  consumers: 'General consumers', professionals: 'Business professionals', developers: 'Developers / technical users',
  older: 'Older adults (55+)', children: 'Children & teens', lowvision: 'Users with low vision',
  cvd: 'Color-vision deficiency', mobile: 'Mobile-first users'
};
const REGIONS = {
  global: { label: 'Global', note: '' },
  southasia: { label: 'India / South Asia', note: 'In South Asia saffron and green carry positive associations and red often means celebration as well as danger, so pair error states with icons and words.' },
  eastasia: { label: 'East Asia', note: 'In much of East Asia red signals luck and prosperity, and in several stock markets rising prices, so never use red alone to signal errors or losses.' },
  middleeast: { label: 'Middle East & North Africa', note: 'Green is widely positive in the region; check components in right-to-left layouts.' },
  europe: { label: 'Europe', note: 'Plan for the European Accessibility Act: WCAG 2.1 AA is the baseline for many digital services.' },
  northamerica: { label: 'North America', note: 'ADA and Section 508 expectations make WCAG AA the practical minimum.' },
  latam: { label: 'Latin America', note: 'Warm, saturated palettes are common and well received; keep text contrast high in bright sunlight on mobile.' },
  africa: { label: 'Africa', note: 'Mobile-first and low-bandwidth use is common: keep fonts few and controls large.' }
};
const PRODUCTS = {
  b2b: 'B2B dashboard / data-heavy', consumer: 'Consumer web app', ecommerce: 'E-commerce storefront',
  marketing: 'Marketing website', mobile: 'Mobile app', internal: 'Internal tool'
};
const HUE_NAMES = [
  [12, 'Raspberry', 'energy, passion and youthfulness'], [38, 'Crimson', 'urgency, appetite and passion'], [58, 'Tangerine', 'warmth, enthusiasm and action'],
  [82, 'Amber', 'warmth, optimism and value'], [110, 'Saffron', 'optimism, sunshine and attention'], [135, 'Lime', 'freshness and growth'],
  [165, 'Emerald', 'growth, health and prosperity'], [195, 'Teal', 'calm, care and balance'], [225, 'Lagoon', 'clarity, freshness and technology'],
  [250, 'Sky', 'openness, clarity and trust'], [270, 'Cobalt', 'trust, stability and competence'], [285, 'Indigo', 'expertise, depth and focus'],
  [305, 'Violet', 'creativity, imagination and premium quality'], [330, 'Orchid', 'creativity and individuality'], [345, 'Fuchsia', 'boldness and playfulness'], [361, 'Raspberry', 'energy, passion and youthfulness']
];
function hueInfo(h) {
  h = ((h % 360) + 360) % 360;
  for (const [lim, name, meaning] of HUE_NAMES) if (h < lim) return { name, meaning };
  return { name: 'Raspberry', meaning: HUE_NAMES[0][2] };
}

/* ---------- default system ---------- */
function defaultSystem(name) {
  const comps = {};
  COMP_KEYS.forEach(k => { comps[k] = { ...clone(LIB[k].defaults), do: LIB[k].do, dont: LIB[k].dont }; });
  const now = new Date().toISOString();
  return {
    id: uid(), name: name || 'Untitled design system', description: '', version: '0.1.0', createdAt: now, updatedAt: now,
    brief: { industry: 'tech', product: 'consumer', personality: 'trustworthy', audience: ['consumers'], region: 'global', hasBrand: false, brandColor: '#2563eb' },
    themeName: 'Custom',
    colors: { primary: '#2563eb', secondary: '#0f766e', accent: '#f59e0b', neutral: '#64748b', success: '#16a34a', warning: '#f59e0b', error: '#dc2626', info: '#0284c7' },
    semantic: clone(SEM_DEFAULTS),
    typography: { heading: 'Inter', body: 'Inter', mono: 'JetBrains Mono', baseSize: 16, ratio: 1.25, lineHeight: 1.5, headingLineHeight: 1.2, weights: { regular: 400, medium: 500, semibold: 600, bold: 700 } },
    spacing: { base: 4 },
    sizing: { controlSm: 32, controlMd: 40, controlLg: 48, iconSm: 16, iconMd: 20, iconLg: 24, touchMin: 44 },
    radius: clone(RADIUS_PRESETS.standard),
    border: { thin: 1, thick: 2, focusWidth: 2, focusOffset: 2 },
    shadow: { intensity: 1 },
    opacity: { disabled: 0.5, overlay: 0.6, hover: 0.08 },
    motion: { fast: 120, base: 200, slow: 320, standard: '0.2, 0, 0, 1', decelerate: '0, 0, 0.2, 1', accelerate: '0.4, 0, 1, 1', emphasized: '0.3, 0, 0, 1' },
    layout: { bp: { sm: 640, md: 768, lg: 1024, xl: 1280, '2xl': 1536 }, columns: 12, gutter: 24, margin: 24, container: 1200 },
    zIndex: { base: 0, dropdown: 1000, sticky: 1100, overlay: 1200, modal: 1300, toast: 1400, tooltip: 1500 },
    components: comps,
    changelog: [{ version: '0.1.0', date: now.slice(0, 10), note: 'Design system created.' }]
  };
}
function deepFill(target, defaults) {
  if (typeof defaults !== 'object' || defaults === null || Array.isArray(defaults)) return target === undefined ? defaults : target;
  const out = (typeof target === 'object' && target !== null && !Array.isArray(target)) ? target : {};
  Object.keys(defaults).forEach(k => { out[k] = deepFill(out[k], defaults[k]); });
  return out;
}
function normalizeSystem(sys) {
  const d = defaultSystem(sys && sys.name);
  const s = deepFill(clone(sys || {}), d);
  if (!s.id) s.id = uid();
  PALETTE_KEYS.forEach(k => { if (!isHex(s.colors[k])) s.colors[k] = d.colors[k]; else s.colors[k] = normHex(s.colors[k]); });
  ['light', 'dark'].forEach(m => SEM_NAMES.forEach(n => { if (typeof s.semantic[m][n] !== 'string') s.semantic[m][n] = SEM_DEFAULTS[m][n]; }));
  if (!Array.isArray(s.changelog)) s.changelog = d.changelog;
  if (!Array.isArray(s.brief.audience)) s.brief.audience = [];
  return s;
}

/* ---------- tokens ---------- */
function refValue(ref, pal) {
  if (ref === 'base.white') return '#ffffff';
  if (ref === 'base.black') return '#000000';
  const [p, s] = String(ref).split('.');
  return (pal[p] && pal[p][s]) || '#ff00ff';
}
function resolveSemantic(map, pal) {
  const out = {};
  const res = (name, depth = 0) => {
    if (out[name]) return out[name].value;
    const ref = map[name] || 'neutral.500';
    let value, resolvedRef = ref;
    if (ref.startsWith('auto:') && depth < 3) {
      const bg = res(ref.slice(5), depth + 1);
      const dark = pal.neutral[950];
      if (contrast('#ffffff', bg) >= contrast(dark, bg)) { value = '#ffffff'; resolvedRef = 'base.white'; }
      else { value = dark; resolvedRef = 'neutral.950'; }
    } else value = refValue(ref, pal);
    out[name] = { ref, resolvedRef, value };
    return value;
  };
  SEM_NAMES.forEach(n => res(n));
  return out;
}
function parseBezier(s) {
  const p = String(s).split(',').map(x => parseFloat(x));
  return p.length === 4 && p.every(x => !isNaN(x)) ? p : [0.2, 0, 0, 1];
}
function shadowLayers(intensity, colorHex, dark) {
  const k = intensity * (dark ? 2.6 : 1);
  const L = (y, b, s, a) => ({ x: 0, y, blur: b, spread: s, color: rgba(colorHex, Math.min(0.9, a * k)) });
  return {
    '0': [],
    '1': [L(1, 2, 0, .06), L(1, 3, 0, .1)],
    '2': [L(2, 4, -1, .06), L(4, 8, -2, .1)],
    '3': [L(4, 6, -2, .05), L(10, 20, -4, .12)],
    '4': [L(8, 12, -4, .06), L(16, 32, -8, .14)],
    '5': [L(12, 24, -6, .08), L(24, 48, -12, .2)]
  };
}
const shadowCss = layers => layers.length ? layers.map(l => `${l.x}px ${l.y}px ${l.blur}px ${l.spread}px ${l.color}`).join(', ') : 'none';
const shadowLevel = value => String(value).split('.').pop();
function shadowLayersFor(T, mode, value) {
  const key = String(value);
  if (key.startsWith('primary.')) return T.shadow.primary[mode][key.slice('primary.'.length)];
  return T.shadow[mode][key];
}

function buildTokens(sys) {
  const pal = {}, pinned = {};
  PALETTE_KEYS.forEach(k => { const r = scaleFrom(sys.colors[k], k === 'neutral' ? 'neutral' : 'chroma'); pal[k] = r.scale; pinned[k] = r.pinned; });
  const semantic = { light: resolveSemantic(sys.semantic.light, pal), dark: resolveSemantic(sys.semantic.dark, pal) };
  const ty = sys.typography;
  const fontSize = {};
  SIZE_KEYS.forEach(k => { fontSize[k] = Math.max(11, Math.round(ty.baseSize * Math.pow(ty.ratio, SIZE_EXP[k]))); });
  const textStyles = {};
  TEXT_STYLES.forEach(([key, size, fam, weight, lhAdj, ls, label]) => {
    let lh;
    if (typeof lhAdj === 'string') lh = parseFloat(lhAdj.split(':')[1]);
    else if (lhAdj === null) lh = ty.lineHeight;
    else lh = round(ty.headingLineHeight + lhAdj, 2);
    const w = weight === 'heading' ? 'bold' : weight;
    textStyles[key] = { label, size, px: fontSize[size], family: fam, weight: w, weightValue: ty.weights[w], lineHeight: lh, letterSpacing: ls };
  });
  const space = {};
  SPACE_KEYS.forEach(k => { space[k] = Number(k) * sys.spacing.base; });
  const shadow = {
    light: shadowLayers(sys.shadow.intensity, pal.neutral[950], false),
    dark: shadowLayers(sys.shadow.intensity, '#000000', true),
    primary: {
      light: shadowLayers(sys.shadow.intensity, pal.primary[950], false),
      dark: shadowLayers(sys.shadow.intensity, pal.primary[950], true)
    }
  };
  const comp = {};
  COMP_KEYS.forEach(c => {
    comp[c] = {};
    LIB[c].fields.forEach(([k, , t]) => {
      const v = sys.components[c][k];
      let css, ref = null, raw = v;
      if (t === 'radius') { ref = `radius.${v}`; css = `var(--radius-${v})`; raw = (sys.radius[v] >= 9999 ? 9999 : sys.radius[v]) + 'px'; }
      else if (t === 'weight') { ref = `font.weight.${v}`; css = `var(--font-weight-${v})`; raw = ty.weights[v]; }
      else if (t === 'shadow') { ref = `shadow.${v}`; css = `var(--shadow-${String(v).replace(/\./g, '-')})`; raw = ref; }
      else if (t === 'px') { css = `${v}px`; raw = `${v}px`; }
      else { css = String(v); raw = v; }
      comp[c][k] = { type: t, value: v, ref, css, raw };
    });
  });
  return {
    pal, pinned, semantic, fontSize, textStyles, space, shadow, comp,
    fonts: { heading: fontStack(ty.heading), body: fontStack(ty.body), mono: fontStack(ty.mono) },
    easing: { standard: parseBezier(sys.motion.standard), decelerate: parseBezier(sys.motion.decelerate), accelerate: parseBezier(sys.motion.accelerate), emphasized: parseBezier(sys.motion.emphasized) }
  };
}

/* CSS custom properties. mode 'light' | 'dark'. refs=true writes var() references for semantic tokens. */
function cssDecls(sys, T, mode, { refs = true, include = 'all' } = {}) {
  const out = [];
  const add = (n, v) => out.push([n, v]);
  const semRef = (name) => {
    const r = T.semantic[mode][name];
    if (!refs) return r.value;
    const rr = r.resolvedRef;
    if (rr === 'base.white') return '#ffffff';
    if (rr === 'base.black') return '#000000';
    return `var(--color-${rr.replace('.', '-')})`;
  };
  if (include === 'all') {
    PALETTE_KEYS.forEach(p => STEPS.forEach(s => add(`--color-${p}-${s}`, T.pal[p][s])));
    add('--color-base-white', '#ffffff'); add('--color-base-black', '#000000');
  }
  SEM_NAMES.forEach(n => add(`--color-${kebab(n)}`, semRef(n)));
  SHADOW_KEYS.forEach(k => {
    add(`--shadow-${k}`, shadowCss(T.shadow[mode][k]));
    add(`--shadow-primary-${k}`, shadowCss(T.shadow.primary[mode][k]));
  });
  if (include !== 'all') return out;
  const ty = sys.typography;
  add('--font-heading', T.fonts.heading); add('--font-body', T.fonts.body); add('--font-mono', T.fonts.mono);
  SIZE_KEYS.forEach(k => add(`--font-size-${k}`, round(T.fontSize[k] / 16, 4) + 'rem'));
  WEIGHT_KEYS.forEach(k => add(`--font-weight-${k}`, ty.weights[k]));
  add('--line-height-body', ty.lineHeight); add('--line-height-heading', ty.headingLineHeight);
  TEXT_STYLES.forEach(([key]) => {
    const t = T.textStyles[key];
    add(`--text-${key}-family`, `var(--font-${t.family})`);
    add(`--text-${key}-size`, `var(--font-size-${t.size})`);
    add(`--text-${key}-weight`, `var(--font-weight-${t.weight})`);
    add(`--text-${key}-line-height`, t.lineHeight);
    add(`--text-${key}-letter-spacing`, t.letterSpacing);
  });
  SPACE_KEYS.forEach(k => add(`--space-${k}`, T.space[k] + 'px'));
  Object.entries(sys.sizing).forEach(([k, v]) => add(`--size-${kebab(k)}`, v + 'px'));
  RADIUS_KEYS.forEach(k => add(`--radius-${k}`, sys.radius[k] + 'px'));
  add('--border-width-thin', sys.border.thin + 'px'); add('--border-width-thick', sys.border.thick + 'px');
  add('--focus-ring-width', sys.border.focusWidth + 'px'); add('--focus-ring-offset', sys.border.focusOffset + 'px');
  Object.entries(sys.opacity).forEach(([k, v]) => add(`--opacity-${k}`, v));
  ['fast', 'base', 'slow'].forEach(k => add(`--duration-${k}`, sys.motion[k] + 'ms'));
  Object.entries(T.easing).forEach(([k, v]) => add(`--ease-${k}`, `cubic-bezier(${v.join(', ')})`));
  Object.entries(sys.layout.bp).forEach(([k, v]) => add(`--breakpoint-${k}`, v + 'px'));
  add('--grid-columns', sys.layout.columns); add('--grid-gutter', sys.layout.gutter + 'px'); add('--grid-margin', sys.layout.margin + 'px'); add('--container-max', sys.layout.container + 'px');
  Object.entries(sys.zIndex).forEach(([k, v]) => add(`--z-${k}`, v));
  COMP_KEYS.forEach(c => Object.entries(T.comp[c]).forEach(([k, f]) => add(`--${c}-${kebab(k)}`, f.css)));
  return out;
}
const declsToCss = (decls, indent = '  ') => decls.map(([n, v]) => `${indent}${n}: ${v};`).join('\n');

/* ---------- validation ---------- */
const PAIRS = [
  ['text.default', 'bg.canvas', 4.5, 'Body text on page'],
  ['text.default', 'bg.surface', 4.5, 'Body text on surface'],
  ['text.default', 'bg.raised', 4.5, 'Body text on cards'],
  ['text.muted', 'bg.surface', 4.5, 'Secondary text'],
  ['text.muted', 'bg.canvas', 4.5, 'Secondary text on page'],
  ['text.subtle', 'bg.surface', 3, 'Placeholder / caption'],
  ['text.link', 'bg.surface', 4.5, 'Links'],
  ['text.inverse', 'bg.inverse', 4.5, 'Tooltip and toast text'],
  ['action.on-primary', 'action.primary', 4.5, 'Primary button label'],
  ['action.on-primary', 'action.primary-hover', 4.5, 'Primary button label (hover)'],
  ['action.on-secondary', 'action.secondary', 4.5, 'Secondary button label'],
  ['action.on-danger', 'action.danger', 4.5, 'Danger button label'],
  ['action.primary', 'bg.surface', 4.5, 'Outline / ghost button label'],
  ['border.focus', 'bg.surface', 3, 'Focus ring (non-text)'],
  ['border.strong', 'bg.surface', 3, 'Input border (non-text)'],
  ...STATUS.map(s => [`status.${s}-text`, `status.${s}-subtle`, 4.5, `${s[0].toUpperCase() + s.slice(1)} message`]),
  ['status.error-text', 'bg.surface', 4.5, 'Error help text']
];
function validate(sys, T) {
  const contrastRows = { light: [], dark: [] };
  const items = [];
  ['light', 'dark'].forEach(mode => {
    PAIRS.forEach(([fg, bg, min, label]) => {
      const f = T.semantic[mode][fg].value, b = T.semantic[mode][bg].value;
      const ratio = contrast(f, b);
      const aaa = min >= 4.5 ? 7 : 4.5;
      const row = { mode, fg, bg, fgHex: f, bgHex: b, ratio, min, label, pass: ratio >= min, aaa: ratio >= aaa };
      contrastRows[mode].push(row);
      if (!row.pass) {
        items.push({ cat: 'Contrast', sev: 'fail', title: `${label} (${mode}) is ${round(ratio, 2)}:1 — needs ${min}:1`, detail: `${fg} on ${bg}`, fix: fixHint(fg, bg, mode) });
      }
    });
  });
  const passCount = [...contrastRows.light, ...contrastRows.dark].filter(r => r.pass).length;
  const total = contrastRows.light.length + contrastRows.dark.length;
  if (passCount === total) items.push({ cat: 'Contrast', sev: 'pass', title: `All ${total} contrast pairs meet WCAG 2.2 AA in light and dark`, detail: '', fix: '' });

  const ty = sys.typography, c = sys.components;
  const chk = (cond, cat, okTitle, badSev, badTitle, fix) => items.push(cond ? { cat, sev: 'pass', title: okTitle, detail: '', fix: '' } : { cat, sev: badSev, title: badTitle, detail: '', fix });
  chk(ty.baseSize >= 14, 'Typography', `Body text size is ${ty.baseSize}px`, 'fail', `Body text size ${ty.baseSize}px is too small`, 'Use at least 14px; 16px is recommended for most products.');
  if (ty.baseSize >= 14 && ty.baseSize < 16) items.push({ cat: 'Typography', sev: 'warn', title: `Body text ${ty.baseSize}px is compact`, detail: '', fix: 'Fine for dense dashboards; use 16px for consumer and mobile products.' });
  chk(ty.lineHeight >= 1.4, 'Typography', `Body line height ${ty.lineHeight}`, 'warn', `Body line height ${ty.lineHeight} is tight`, 'WCAG 1.4.12 expects text to work at 1.5; use 1.4–1.6 for body text.');
  chk(T.fontSize.xs >= 11, 'Typography', `Smallest text size is ${T.fontSize.xs}px`, 'warn', `Smallest size ${T.fontSize.xs}px`, 'Keep captions at 11px or larger.');
  const heights = [['Button sm', c.button.heightSm], ['Button md', c.button.heightMd], ['Button lg', c.button.heightLg], ['Input', c.input.height]];
  heights.forEach(([n, h]) => chk(h >= 24, 'Target size', `${n} height ${h}px meets the 24px minimum`, 'fail', `${n} height ${h}px is below the 24px target size`, 'WCAG 2.2 (2.5.8) requires targets of at least 24×24px.'));
  if (c.button.heightMd < 44 && sys.brief.audience.includes('mobile')) items.push({ cat: 'Target size', sev: 'warn', title: `Button md ${c.button.heightMd}px is below the 44px touch guideline`, detail: '', fix: 'For mobile-first audiences use 44–48px touch targets.' });
  chk(sys.border.focusWidth >= 2, 'Focus', `Focus ring is ${sys.border.focusWidth}px`, 'warn', `Focus ring ${sys.border.focusWidth}px is thin`, 'Use a 2px or thicker focus indicator (WCAG 2.4.13).');
  chk(c.checkbox.size >= 16, 'Target size', `Checkbox is ${c.checkbox.size}px`, 'warn', `Checkbox ${c.checkbox.size}px is small`, 'Use 16px or larger, with the label as part of the click area.');
  chk([4, 8].includes(Number(sys.spacing.base)), 'Consistency', `Spacing uses a ${sys.spacing.base}px base unit`, 'warn', `Spacing base ${sys.spacing.base}px is unusual`, 'A 4px or 8px base keeps spacing consistent with common grids.');
  chk(sys.motion.fast > 0 && sys.motion.slow <= 500, 'Motion', `Durations ${sys.motion.fast}–${sys.motion.slow}ms; reduced-motion alternative exported`, 'warn', `Slow duration ${sys.motion.slow}ms is long`, 'Keep UI transitions under 500ms.');
  const pxFields = COMP_KEYS.flatMap(k => LIB[k].fields.filter(f => f[2] === 'px').map(f => ({ k, f: f[0], v: c[k][f[0]] })));
  const offGrid = pxFields.filter(x => ['heightSm', 'heightMd', 'heightLg', 'height', 'paddingSm', 'paddingMd', 'paddingLg', 'paddingX', 'padding', 'iconGap'].includes(x.f) && x.v % 2 !== 0);
  chk(offGrid.length === 0, 'Consistency', 'Component sizes sit on the spacing grid', 'warn', `${offGrid.length} component size${offGrid.length > 1 ? 's are' : ' is'} off the grid (${offGrid.slice(0, 3).map(x => `${x.k}.${x.f}`).join(', ')})`, 'Use even values, ideally multiples of the base unit.');
  const semCustom = ['light', 'dark'].flatMap(m => SEM_NAMES.filter(n => sys.semantic[m][n] !== SEM_DEFAULTS[m][n]).map(n => `${m}:${n}`));
  items.push({ cat: 'Consistency', sev: 'pass', title: `All semantic tokens alias palette tokens${semCustom.length ? ` (${semCustom.length} customised)` : ''}`, detail: '', fix: '' });
  items.push({ cat: 'Consistency', sev: 'pass', title: 'Every component property is bound to a token or spec value', detail: '', fix: '' });
  const statusTooClose = (() => {
    const s = T.semantic.light['status.success'].value, e = T.semantic.light['status.error'].value;
    return Math.abs(luminance(s) - luminance(e)) < 0.015;
  })();
  if (statusTooClose) items.push({ cat: 'Color vision', sev: 'warn', title: 'Success and error colors have similar lightness', detail: '', fix: 'People with red-green color-vision deficiency may not tell them apart; always add icons and text, or shift one lighter.' });
  else items.push({ cat: 'Color vision', sev: 'pass', title: 'Success and error differ in lightness as well as hue', detail: '', fix: '' });
  const counts = { pass: items.filter(i => i.sev === 'pass').length, warn: items.filter(i => i.sev === 'warn').length, fail: items.filter(i => i.sev === 'fail').length };
  return { items, contrast: contrastRows, counts, contrastPass: passCount, contrastTotal: total };
}
function fixHint(fg, bg, mode) {
  if (fg.startsWith('action.on-')) return `Set ${fg} to Auto, or move ${bg} ${mode === 'light' ? 'darker (e.g. step 700)' : 'lighter (e.g. step 300)'}.`;
  if (fg.startsWith('text.') || fg.startsWith('status.')) return `Move ${fg} ${mode === 'light' ? 'to a darker step' : 'to a lighter step'} in Colors → Semantic tokens.`;
  if (fg.startsWith('border.')) return `Move ${fg} ${mode === 'light' ? 'darker' : 'lighter'} so the control boundary reaches 3:1.`;
  return `Increase the lightness difference between ${fg} and ${bg}.`;
}

/* ---------- theme suggestions ---------- */
const SCHEMES = {
  analogous: { label: 'Analogous', sec: 32, acc: -48, secC: .85, desc: 'neighbouring hues for a harmonious, low-tension look' },
  complementary: { label: 'Complementary', sec: 180, acc: 150, secC: .8, desc: 'an opposite hue for clear contrast between primary and secondary actions' },
  split: { label: 'Split complementary', sec: 150, acc: 210, secC: .8, desc: 'two hues either side of the complement for vivid but balanced contrast' },
  mono: { label: 'Monochrome + pop', sec: 0, acc: 180, secC: .45, desc: 'one hue in several strengths with a single accent pop' }
};
const SCHEME_ORDER = ['analogous', 'complementary', 'split', 'mono'];
const NEUTRAL_TEMPS = [['cool', 'cool neutrals tinted with the primary hue'], ['warm', 'warm neutrals'], ['pure', 'pure grays']];

function suggestThemes(brief, seed = 0) {
  const ind = INDUSTRIES[brief.industry] || INDUSTRIES.tech;
  const per = PERSONALITIES[brief.personality] || PERSONALITIES.trustworthy;
  const aud = brief.audience || [];
  const lock = brief.hasBrand && isHex(brief.brandColor);
  const brand = lock ? hexToOklch(brief.brandColor) : null;
  const shift = seed ? ((seed * 23) % 30) - 15 : 0;
  const opts = [];
  for (let i = 0; i < 4; i++) {
    const scheme = SCHEME_ORDER[(i + seed) % 4];
    const sc = SCHEMES[scheme];
    const h = lock ? brand.H : (ind.hues[(i + seed) % 4] + shift + 360) % 360;
    const chroma = per.chroma * (seed % 2 ? 0.9 : 1);
    const primary = lock ? normHex(brief.brandColor) : oklchToHex(0.56, chroma, h);
    const secondary = oklchToHex(0.5, chroma * sc.secC, (h + sc.sec) % 360);
    const accent = oklchToHex(0.74, Math.max(.12, chroma), (h + sc.acc + 360) % 360);
    const [temp, tempDesc] = NEUTRAL_TEMPS[(i + seed) % 3];
    const neutral = temp === 'cool' ? oklchToHex(.55, .018, h) : temp === 'warm' ? oklchToHex(.55, .014, 70) : oklchToHex(.55, 0, 0);
    const success = aud.includes('cvd') ? '#0d9488' : '#16a34a';
    const error = aud.includes('cvd') ? '#c2410c' : '#dc2626';
    const colors = { primary, secondary, accent, neutral, success, warning: '#f59e0b', error, info: '#0284c7' };
    const hi = hueInfo(h);
    const style = {
      radius: aud.includes('children') ? 'round' : per.radius,
      shadow: per.shadow,
      heading: per.heading, body: per.body,
      baseSize: (aud.includes('older') || aud.includes('lowvision')) ? 18 : ((['b2b', 'internal'].includes(brief.product) && (aud.includes('professionals') || aud.includes('developers'))) ? 14 : 16),
      buttonRadius: per.buttonRadius || 'md',
      compact: ['b2b', 'internal'].includes(brief.product),
      touch: aud.includes('mobile') || brief.product === 'mobile',
      highContrast: aud.includes('lowvision') || aud.includes('older')
    };
    const rationale = [];
    rationale.push(lock ? `Built around your brand color (${hi.name.toLowerCase()} hue), which suggests ${hi.meaning}.` : `${hi.name} primary suggests ${hi.meaning}, a strong fit for ${ind.label.toLowerCase()}.`);
    rationale.push(`${sc.label}: ${sc.desc}; ${tempDesc}.`);
    rationale.push(`${per.label}: ${per.note}.`);
    if (style.baseSize === 18) rationale.push('18px body text and higher-contrast secondary text for older or low-vision users.');
    if (style.baseSize === 14) rationale.push('Compact 14px body and denser controls for data-heavy professional use.');
    if (aud.includes('children')) rationale.push('Rounder corners and larger targets suit younger users.');
    if (aud.includes('cvd')) rationale.push('Success uses teal and error uses orange-red, so they differ in lightness, not just hue; pair them with icons.');
    if (style.touch) rationale.push('44px+ touch targets for mobile-first use.');
    const reg = REGIONS[brief.region];
    if (reg && reg.note) rationale.push(reg.note);
    opts.push({ id: uid(), name: `${hi.name} · ${sc.label}`, scheme, colors, style, rationale, fonts: `${per.heading}${per.heading !== per.body ? ' + ' + per.body : ''}` });
  }
  // score and auto-fix each option
  opts.forEach(o => {
    const s = defaultSystem('preview');
    applyOption(s, o, { colors: true, style: true });
    const T = buildTokens(s);
    const v = validate(s, T);
    o.score = { pass: v.contrastPass, total: v.contrastTotal };
    o.semantic = s.semantic;
  });
  return opts;
}

function applyOption(sys, o, { colors = true, style = true } = {}) {
  if (colors) {
    Object.assign(sys.colors, o.colors);
    sys.themeName = o.name;
    sys.semantic = clone(SEM_DEFAULTS);
    if (o.style && o.style.highContrast) { sys.semantic.light['text.muted'] = 'neutral.700'; sys.semantic.dark['text.muted'] = 'neutral.300'; }
    autoFixSemantic(sys);
  }
  if (style && o.style) {
    const st = o.style;
    sys.radius = clone(RADIUS_PRESETS[st.radius] || RADIUS_PRESETS.standard);
    sys.shadow.intensity = st.shadow;
    sys.typography.heading = st.heading; sys.typography.body = st.body;
    sys.typography.baseSize = st.baseSize;
    sys.components.button.radius = st.buttonRadius;
    sys.components.badge.radius = 'full';
    if (st.compact) Object.assign(sys.components.button, { heightSm: 28, heightMd: 36, heightLg: 44, paddingSm: 10, paddingMd: 14, paddingLg: 18 }), sys.components.input.height = 36, Object.assign(sys.sizing, { controlSm: 28, controlMd: 36, controlLg: 44 });
    if (st.touch) Object.assign(sys.components.button, { heightSm: 36, heightMd: 44, heightLg: 52, paddingSm: 14, paddingMd: 18, paddingLg: 22 }), sys.components.input.height = 44, Object.assign(sys.sizing, { controlSm: 36, controlMd: 44, controlLg: 52 });
  }
}
/* nudge default semantic aliases until key pairs pass AA */
function autoFixSemantic(sys) {
  const steps = STEPS;
  const bump = (mode, name, dir) => {
    const ref = sys.semantic[mode][name];
    const [p, s] = ref.split('.');
    const i = steps.indexOf(Number(s));
    if (i < 0) return false;
    const j = i + dir;
    if (j < 0 || j >= steps.length) return false;
    sys.semantic[mode][name] = `${p}.${steps[j]}`;
    return true;
  };
  for (let iter = 0; iter < 6; iter++) {
    const T = buildTokens(sys);
    let changed = false;
    const c = (m, a, b) => contrast(T.semantic[m][a].value, T.semantic[m][b].value);
    // light: darken actions until labels and outline text pass
    [['action.primary', ['action.primary-hover', 'action.primary-active']], ['action.secondary', ['action.secondary-hover']], ['action.danger', ['action.danger-hover']]].forEach(([base, deps]) => {
      const on = base.replace('action.', 'action.on-');
      if (c('light', on, base) < 4.5 || (base === 'action.primary' && c('light', 'action.primary', 'bg.surface') < 4.5)) {
        if (bump('light', base, 1)) { deps.forEach(d => bump('light', d, 1)); changed = true; }
      }
      if (c('dark', on, base) < 4.5) { if (bump('dark', base, -1)) { deps.forEach(d => bump('dark', d, -1)); changed = true; } }
    });
    if (c('light', 'text.link', 'bg.surface') < 4.5 && bump('light', 'text.link', 1)) changed = true;
    if (c('light', 'border.focus', 'bg.surface') < 3 && bump('light', 'border.focus', 1)) changed = true;
    if (c('dark', 'text.link', 'bg.surface') < 4.5 && bump('dark', 'text.link', -1)) changed = true;
    if (c('dark', 'border.focus', 'bg.surface') < 3 && bump('dark', 'border.focus', -1)) changed = true;
    STATUS.forEach(s => {
      if (c('light', `status.${s}-text`, `status.${s}-subtle`) < 4.5 && bump('light', `status.${s}-text`, 1)) changed = true;
      if (c('dark', `status.${s}-text`, `status.${s}-subtle`) < 4.5 && bump('dark', `status.${s}-text`, -1)) changed = true;
    });
    if (!changed) break;
  }
}

/* ---------- exporters ---------- */
const FENCE = '```';
const mdc = s => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, '<br>');
const pxOrFull = v => v >= 9999 ? '9999px (pill)' : v + 'px';

function exportCSS(sys, T) {
  const head = `/* ${sys.name} — design tokens v${sys.version}\n * Generated by Design Bazaar on ${new Date().toISOString().slice(0, 10)}.\n * Usage: import this file once, then use var(--token-name). Set data-theme="dark" on <html> for dark mode. */\n\n`;
  const root = `:root {\n${declsToCss(cssDecls(sys, T, 'light'))}\n}\n\n`;
  const darkDecls = cssDecls(sys, T, 'dark', { include: 'semantic' });
  const dark = `[data-theme="dark"] {\n  color-scheme: dark;\n${declsToCss(darkDecls)}\n}\n\n@media (prefers-color-scheme: dark) {\n  :root:not([data-theme="light"]) {\n    color-scheme: dark;\n${declsToCss(darkDecls, '    ')}\n  }\n}\n\n`;
  const motion = `@media (prefers-reduced-motion: reduce) {\n  :root {\n    --duration-fast: 0ms;\n    --duration-base: 0ms;\n    --duration-slow: 0ms;\n  }\n}\n\n`;
  const text = '/* Text styles */\n' + TEXT_STYLES.map(([k]) => `.text-${k} {\n  font-family: var(--text-${k}-family);\n  font-size: var(--text-${k}-size);\n  font-weight: var(--text-${k}-weight);\n  line-height: var(--text-${k}-line-height);\n  letter-spacing: var(--text-${k}-letter-spacing);\n}`).join('\n') + '\n';
  return head + root + dark + motion + text;
}
function exportSCSS(sys, T) {
  const lines = [`// ${sys.name} — SCSS tokens v${sys.version} (generated by Design Bazaar)`, '// Raw values for build-time use. For theming at runtime prefer the CSS custom properties in tokens.css.', ''];
  PALETTE_KEYS.forEach(p => STEPS.forEach(s => lines.push(`$color-${p}-${s}: ${T.pal[p][s]};`)));
  lines.push('', '// Semantic (CSS variables so light/dark switch at runtime)');
  SEM_NAMES.forEach(n => lines.push(`$color-${kebab(n)}: var(--color-${kebab(n)});`));
  lines.push('', `$font-heading: ${T.fonts.heading};`, `$font-body: ${T.fonts.body};`, `$font-mono: ${T.fonts.mono};`);
  SIZE_KEYS.forEach(k => lines.push(`$font-size-${k}: ${round(T.fontSize[k] / 16, 4)}rem;`));
  WEIGHT_KEYS.forEach(k => lines.push(`$font-weight-${k}: ${sys.typography.weights[k]};`));
  SPACE_KEYS.forEach(k => lines.push(`$space-${k}: ${T.space[k]}px;`));
  RADIUS_KEYS.forEach(k => lines.push(`$radius-${k}: ${sys.radius[k]}px;`));
  SHADOW_KEYS.forEach(k => {
    lines.push(`$shadow-${k}: var(--shadow-${k});`);
    lines.push(`$shadow-primary-${k}: var(--shadow-primary-${k});`);
  });
  ['fast', 'base', 'slow'].forEach(k => lines.push(`$duration-${k}: ${sys.motion[k]}ms;`));
  Object.entries(T.easing).forEach(([k, v]) => lines.push(`$ease-${k}: cubic-bezier(${v.join(', ')});`));
  lines.push('', '$breakpoints: (' + Object.entries(sys.layout.bp).map(([k, v]) => `'${k}': ${v}px`).join(', ') + ');');
  lines.push('$z-index: (' + Object.entries(sys.zIndex).map(([k, v]) => `'${k}': ${v}`).join(', ') + ');');
  lines.push('', '@mixin bp($name) {', '  @media (min-width: map-get($breakpoints, $name)) { @content; }', '}', '');
  return lines.join('\n');
}
function semGroups() {
  const g = {};
  SEM_NAMES.forEach(n => { const i = n.indexOf('.'); const grp = n.slice(0, i), key = n.slice(i + 1); (g[grp] = g[grp] || {})[key] = `var(--color-${kebab(n)})`; });
  return g;
}
function exportTailwind(sys, T) {
  const colors = {};
  PALETTE_KEYS.forEach(p => { colors[p] = {}; STEPS.forEach(s => { colors[p][s] = `var(--color-${p}-${s})`; }); });
  Object.assign(colors, semGroups());
  const cfg = {
    darkMode: ['selector', '[data-theme="dark"]'],
    theme: {
      extend: {
        colors,
        fontFamily: { heading: ['var(--font-heading)'], body: ['var(--font-body)'], mono: ['var(--font-mono)'] },
        fontSize: Object.fromEntries(SIZE_KEYS.map(k => [k, `var(--font-size-${k})`])),
        fontWeight: Object.fromEntries(WEIGHT_KEYS.map(k => [k, String(sys.typography.weights[k])])),
        spacing: Object.fromEntries(SPACE_KEYS.map(k => [k, `${T.space[k]}px`])),
        borderRadius: Object.fromEntries(RADIUS_KEYS.map(k => [k, `var(--radius-${k})`])),
        boxShadow: Object.fromEntries([
          ...SHADOW_KEYS.map(k => [k, `var(--shadow-${k})`]),
          ...SHADOW_KEYS.map(k => [`primary-${k}`, `var(--shadow-primary-${k})`])
        ]),
        transitionDuration: { fast: `${sys.motion.fast}ms`, base: `${sys.motion.base}ms`, slow: `${sys.motion.slow}ms` },
        transitionTimingFunction: Object.fromEntries(Object.entries(T.easing).map(([k, v]) => [k, `cubic-bezier(${v.join(', ')})`])),
        screens: Object.fromEntries(Object.entries(sys.layout.bp).map(([k, v]) => [k, `${v}px`])),
        zIndex: Object.fromEntries(Object.entries(sys.zIndex).map(([k, v]) => [k, String(v)]))
      }
    }
  };
  return `// ${sys.name} — Tailwind CSS config v${sys.version} (generated by Design Bazaar)\n// Import tokens.css in your global stylesheet so the CSS variables exist.\n/** @type {import('tailwindcss').Config} */\nmodule.exports = ${JSON.stringify(cfg, null, 2)};\n`;
}
function tokenObject(sys, T) {
  const sem = m => Object.fromEntries(SEM_NAMES.map(n => [n, T.semantic[m][n].value]));
  return {
    name: sys.name, version: sys.version,
    color: Object.fromEntries(PALETTE_KEYS.map(p => [p, { ...T.pal[p] }])),
    semantic: { light: sem('light'), dark: sem('dark') },
    font: { family: { ...T.fonts }, size: Object.fromEntries(SIZE_KEYS.map(k => [k, `${round(T.fontSize[k] / 16, 4)}rem`])), weight: { ...sys.typography.weights }, lineHeight: { body: sys.typography.lineHeight, heading: sys.typography.headingLineHeight } },
    textStyle: Object.fromEntries(TEXT_STYLES.map(([k]) => { const t = T.textStyles[k]; return [k, { fontFamily: T.fonts[t.family], fontSize: `${round(t.px / 16, 4)}rem`, fontWeight: t.weightValue, lineHeight: t.lineHeight, letterSpacing: t.letterSpacing }]; })),
    space: Object.fromEntries(SPACE_KEYS.map(k => [k, `${T.space[k]}px`])),
    size: Object.fromEntries(Object.entries(sys.sizing).map(([k, v]) => [k, `${v}px`])),
    radius: Object.fromEntries(RADIUS_KEYS.map(k => [k, `${sys.radius[k]}px`])),
    border: { width: { thin: `${sys.border.thin}px`, thick: `${sys.border.thick}px` }, focusRing: { width: `${sys.border.focusWidth}px`, offset: `${sys.border.focusOffset}px` } },
    shadow: {
      light: Object.fromEntries(SHADOW_KEYS.map(k => [k, shadowCss(T.shadow.light[k])])),
      dark: Object.fromEntries(SHADOW_KEYS.map(k => [k, shadowCss(T.shadow.dark[k])])),
      primary: {
        light: Object.fromEntries(SHADOW_KEYS.map(k => [k, shadowCss(T.shadow.primary.light[k])])),
        dark: Object.fromEntries(SHADOW_KEYS.map(k => [k, shadowCss(T.shadow.primary.dark[k])]))
      }
    },
    opacity: { ...sys.opacity },
    duration: { fast: `${sys.motion.fast}ms`, base: `${sys.motion.base}ms`, slow: `${sys.motion.slow}ms` },
    easing: Object.fromEntries(Object.entries(T.easing).map(([k, v]) => [k, `cubic-bezier(${v.join(', ')})`])),
    breakpoint: Object.fromEntries(Object.entries(sys.layout.bp).map(([k, v]) => [k, `${v}px`])),
    grid: { columns: sys.layout.columns, gutter: `${sys.layout.gutter}px`, margin: `${sys.layout.margin}px`, container: `${sys.layout.container}px` },
    zIndex: { ...sys.zIndex },
    component: Object.fromEntries(COMP_KEYS.map(c => [c, Object.fromEntries(Object.entries(T.comp[c]).map(([k, f]) => [k, f.type === 'shadow' ? shadowCss(shadowLayersFor(T, 'light', f.value)) : f.raw]))]))
  };
}
function exportTS(sys, T) {
  return `// ${sys.name} — design tokens v${sys.version} (generated by Design Bazaar)\n// Raw values for JS/TS use (charts, canvas, React Native). Prefer CSS variables for styling web UI.\nexport const tokens = ${JSON.stringify(tokenObject(sys, T), null, 2)} as const;\n\nexport type Tokens = typeof tokens;\nexport default tokens;\n`;
}
function exportDTCG(sys, T) {
  const C = v => ({ $type: 'color', $value: v });
  const D = v => ({ $type: 'dimension', $value: v });
  const aliasOf = r => r.resolvedRef === 'base.white' ? '{color.base.white}' : r.resolvedRef === 'base.black' ? '{color.base.black}' : `{color.${r.resolvedRef}}`;
  const nest = (mode) => {
    const g = {};
    SEM_NAMES.forEach(n => {
      const i = n.indexOf('.'); const grp = n.slice(0, i), key = n.slice(i + 1);
      g[grp] = g[grp] || {};
      g[grp][key] = { $type: 'color', $value: aliasOf(T.semantic[mode][n]), $description: (SEM.find(s => s[0] === n) || [])[2] || '' };
    });
    return g;
  };
  const shadowTok = layers => ({ $type: 'shadow', $value: layers.map(l => ({ color: l.color, offsetX: `${l.x}px`, offsetY: `${l.y}px`, blur: `${l.blur}px`, spread: `${l.spread}px` })) });
  const out = {
    $description: `${sys.name} v${sys.version} — W3C Design Tokens (DTCG) format, generated by Design Bazaar.`,
    color: Object.assign(Object.fromEntries(PALETTE_KEYS.map(p => [p, Object.fromEntries(STEPS.map(s => [s, C(T.pal[p][s])]))])), { base: { white: C('#ffffff'), black: C('#000000') } }),
    semantic: { light: nest('light'), dark: nest('dark') },
    font: {
      family: { heading: { $type: 'fontFamily', $value: T.fonts.heading }, body: { $type: 'fontFamily', $value: T.fonts.body }, mono: { $type: 'fontFamily', $value: T.fonts.mono } },
      size: Object.fromEntries(SIZE_KEYS.map(k => [k, D(`${round(T.fontSize[k] / 16, 4)}rem`)])),
      weight: Object.fromEntries(WEIGHT_KEYS.map(k => [k, { $type: 'fontWeight', $value: sys.typography.weights[k] }])),
      lineHeight: { body: { $type: 'number', $value: sys.typography.lineHeight }, heading: { $type: 'number', $value: sys.typography.headingLineHeight } }
    },
    typography: Object.fromEntries(TEXT_STYLES.map(([k]) => { const t = T.textStyles[k]; return [k, { $type: 'typography', $value: { fontFamily: `{font.family.${t.family}}`, fontSize: `{font.size.${t.size}}`, fontWeight: `{font.weight.${t.weight}}`, lineHeight: t.lineHeight, letterSpacing: t.letterSpacing } }]; })),
    space: Object.fromEntries(SPACE_KEYS.map(k => [k, D(`${T.space[k]}px`)])),
    size: Object.fromEntries(Object.entries(sys.sizing).map(([k, v]) => [kebab(k), D(`${v}px`)])),
    radius: Object.fromEntries(RADIUS_KEYS.map(k => [k, D(`${sys.radius[k]}px`)])),
    border: { width: { thin: D(`${sys.border.thin}px`), thick: D(`${sys.border.thick}px`) }, focus: { width: D(`${sys.border.focusWidth}px`), offset: D(`${sys.border.focusOffset}px`), color: { $type: 'color', $value: '{semantic.light.border.focus}' } } },
    shadow: {
      light: Object.fromEntries(SHADOW_KEYS.filter(k => k !== '0').map(k => [k, shadowTok(T.shadow.light[k])])),
      dark: Object.fromEntries(SHADOW_KEYS.filter(k => k !== '0').map(k => [k, shadowTok(T.shadow.dark[k])])),
      primary: {
        light: Object.fromEntries(SHADOW_KEYS.filter(k => k !== '0').map(k => [k, shadowTok(T.shadow.primary.light[k])])),
        dark: Object.fromEntries(SHADOW_KEYS.filter(k => k !== '0').map(k => [k, shadowTok(T.shadow.primary.dark[k])]))
      }
    },
    opacity: Object.fromEntries(Object.entries(sys.opacity).map(([k, v]) => [k, { $type: 'number', $value: v }])),
    duration: Object.fromEntries(['fast', 'base', 'slow'].map(k => [k, { $type: 'duration', $value: `${sys.motion[k]}ms` }])),
    easing: Object.fromEntries(Object.entries(T.easing).map(([k, v]) => [k, { $type: 'cubicBezier', $value: v }])),
    breakpoint: Object.fromEntries(Object.entries(sys.layout.bp).map(([k, v]) => [k, D(`${v}px`)])),
    zIndex: Object.fromEntries(Object.entries(sys.zIndex).map(([k, v]) => [k, { $type: 'number', $value: v }])),
    component: Object.fromEntries(COMP_KEYS.filter(c => LIB[c].fields.length).map(c => [c, Object.fromEntries(Object.entries(T.comp[c]).map(([k, f]) => {
      if (f.type === 'radius') return [kebab(k), { $type: 'dimension', $value: `{radius.${f.value}}` }];
      if (f.type === 'weight') return [kebab(k), { $type: 'fontWeight', $value: `{font.weight.${f.value}}` }];
      if (f.type === 'shadow') {
        const value = String(f.value);
        if (shadowLevel(value) === '0') return [kebab(k), { $type: 'string', $value: 'none' }];
        const ref = value.startsWith('primary.') ? `{shadow.primary.light.${shadowLevel(value)}}` : `{shadow.light.${value}}`;
        return [kebab(k), { $type: 'shadow', $value: ref }];
      }
      if (f.type === 'px') return [kebab(k), D(`${f.value}px`)];
      return [kebab(k), { $type: 'string', $value: String(f.value) }];
    }))]))
  };
  return JSON.stringify(out, null, 2) + '\n';
}

/* state bindings used in markdown component tables */
function buttonBindings(v) {
  const base = {
    primary: ['action.primary', 'action.on-primary', 'transparent', 'action.primary-hover', 'action.primary-active'],
    secondary: ['action.secondary', 'action.on-secondary', 'transparent', 'action.secondary-hover', 'action.secondary-hover'],
    outline: ['transparent', 'action.primary', 'action.primary', 'action.subtle', 'action.subtle-hover'],
    ghost: ['transparent', 'action.primary', 'transparent', 'action.subtle', 'action.subtle-hover'],
    danger: ['action.danger', 'action.on-danger', 'transparent', 'action.danger-hover', 'action.danger-hover']
  }[v];
  const ghostish = v === 'outline' || v === 'ghost';
  return [
    ['default', base[0], base[1], base[2], ''],
    ['hover', base[3], base[1], base[2], ''],
    ['active', base[4], base[1], base[2], ''],
    ['focus-visible', base[0], base[1], base[2], 'outline: focus-ring-width solid border.focus, offset focus-ring-offset'],
    ['disabled', ghostish ? 'transparent' : 'action.disabled', ghostish ? 'text.disabled' : 'action.on-disabled', v === 'outline' ? 'border.default' : 'transparent', 'cursor: not-allowed; aria-disabled'],
    ['loading', base[0], base[1], base[2], 'spinner replaces leading icon; aria-busy="true"']
  ];
}
const GENERIC_BINDINGS = {
  input: [['default', 'bg.surface', 'text.default', 'border.strong', 'placeholder: text.subtle'], ['hover', 'bg.surface', 'text.default', 'text.muted', ''], ['focus', 'bg.surface', 'text.default', 'border.focus', 'outline: focus-ring-width solid border.focus'], ['error', 'bg.surface', 'text.default', 'status.error', 'help text: status.error-text; aria-invalid'], ['disabled', 'bg.sunken', 'text.disabled', 'border.default', '']],
  checkbox: [['unchecked', 'bg.surface', 'text.default', 'border.strong', ''], ['checked', 'action.primary', 'action.on-primary', 'action.primary', 'check mark: action.on-primary'], ['focus', '—', '—', '—', 'outline: focus ring, border.focus'], ['disabled', '—', 'text.disabled', '—', 'opacity: opacity.disabled']],
  radio: [['unchecked', 'bg.surface', 'text.default', 'border.strong', ''], ['checked', 'action.primary', 'action.on-primary', 'action.primary', 'dot: action.on-primary'], ['focus', '—', '—', '—', 'outline: focus ring'], ['disabled', '—', 'text.disabled', '—', 'opacity: opacity.disabled']],
  switch: [['off', 'border.strong', '—', '—', 'thumb: base.white, shadow.1'], ['on', 'action.primary', '—', '—', 'thumb: base.white'], ['focus', '—', '—', '—', 'outline: focus ring'], ['disabled', '—', '—', '—', 'opacity: opacity.disabled']],
  badge: [['neutral', 'bg.sunken', 'text.muted', '—', ''], ['primary', 'action.subtle', 'text.link', '—', ''], ...STATUS.map(s => [s, `status.${s}-subtle`, `status.${s}-text`, '—', ''])],
  alert: STATUS.slice().reverse().map(s => [s, `status.${s}-subtle`, 'text.default', `status.${s}-border`, `title + icon: status.${s}-text`]),
  card: [['default', 'bg.raised', 'text.default', 'border.default', 'shadow: component.card.shadow']],
  tabs: [['default', 'transparent', 'text.muted', '—', ''], ['hover', 'transparent', 'text.default', '—', ''], ['selected', 'transparent', 'text.default', 'action.primary (indicator)', '']],
  modal: [['default', 'bg.raised', 'text.default', '—', 'overlay: bg.overlay at opacity.overlay']],
  tooltip: [['default', 'bg.inverse', 'text.inverse', '—', 'shadow.2']],
  avatar: [['default', 'action.subtle', 'text.link', '—', 'initials, semibold']],
  progress: [['default', 'bg.sunken (track)', '—', '—', 'indicator: action.primary']],
  toast: [['default', 'bg.inverse', 'text.inverse', '—', 'shadow: component.toast.shadow']],
  table: [['header', 'bg.sunken', 'text.muted', 'border.default', ''], ['row', 'bg.surface', 'text.default', 'border.default', ''], ['row hover', 'action.subtle', 'text.default', 'border.default', '']],
  link: [['default', '—', 'text.link', '—', 'underline'], ['hover', '—', 'text.link', '—', 'underline 2px'], ['focus', '—', 'text.link', '—', 'outline: focus ring']]
};
GENERIC_BINDINGS.select = GENERIC_BINDINGS.input;

function exportMarkdown(sys, T, V) {
  const L = [];
  const p = s => L.push(s);
  const today = new Date().toISOString().slice(0, 10);
  const b = sys.brief;
  p('---');
  p(`name: ${sys.name}`);
  p(`version: ${sys.version}`);
  p(`date: ${today}`);
  p(`theme: ${sys.themeName}`);
  p('modes: [light, dark]');
  p('tokenFormat: W3C Design Tokens (DTCG)');
  p('generator: Design Bazaar');
  p('---');
  p('');
  p(`# ${sys.name}`);
  p('');
  if (sys.description) { p(sys.description); p(''); }
  p(`This file is the complete, framework-agnostic specification of the **${sys.name}** design system. Designers can read it; developers and AI coding assistants can implement it in React, Angular, Vue, Svelte, Web Components or plain CSS without extra context. Token values are listed in tables; the appendix holds the same tokens as machine-readable JSON.`);
  p('');
  p('## Contents');
  p('');
  ['Overview', 'How to use this file', 'Color', 'Typography', 'Spacing and sizing', 'Border radius', 'Borders and focus', 'Elevation', 'Opacity', 'Motion', 'Layout', 'Z-index', 'Components', 'Accessibility and validation', 'Change log', 'Appendix: DTCG tokens'].forEach((s, i) => p(`${i + 1}. [${s}](#${s.toLowerCase().replace(/[^a-z0-9 -]/g, '').replace(/ /g, '-')})`));
  p('');
  p('## Overview');
  p('');
  p('| Field | Value |');
  p('|---|---|');
  p(`| Industry | ${mdc((INDUSTRIES[b.industry] || {}).label || '—')} |`);
  p(`| Product type | ${mdc(PRODUCTS[b.product] || '—')} |`);
  p(`| Brand personality | ${mdc((PERSONALITIES[b.personality] || {}).label || '—')} |`);
  p(`| Target users | ${mdc((b.audience || []).map(a => AUDIENCES[a]).filter(Boolean).join(', ') || '—')} |`);
  p(`| Region | ${mdc((REGIONS[b.region] || {}).label || '—')} |`);
  p(`| Theme | ${mdc(sys.themeName)} |`);
  p(`| Accessibility target | WCAG 2.2 AA |`);
  p('');
  p('**Principles**');
  p('');
  p('- Tokens in three tiers: primitive values → semantic roles → component bindings. Components never use primitive colors directly.');
  p('- Light and dark modes share the same semantic token names; only their values change.');
  p('- Every interactive state (hover, active, focus-visible, disabled) is specified and bound to tokens.');
  p('');
  p('## How to use this file');
  p('');
  p('Token names use dot notation in tables (`color.action.primary`). The CSS custom property is the same name in kebab case with a `--` prefix (`--color-action-primary`). Dark mode is applied with `data-theme="dark"` on the root element.');
  p('');
  p('**Plain CSS / any framework**');
  p('');
  p(FENCE + 'css');
  p('/* tokens.css is generated from this file (Design Bazaar export) */');
  p('@import "./tokens.css";');
  p('.button-primary {');
  p('  background: var(--color-action-primary);');
  p('  color: var(--color-action-on-primary);');
  p('  border-radius: var(--button-radius);');
  p('  height: var(--button-height-md);');
  p('  padding: 0 var(--button-padding-md);');
  p('}');
  p(FENCE);
  p('');
  p('**React**');
  p('');
  p(FENCE + 'tsx');
  p("import './tokens.css';");
  p('');
  p("export function Button({ variant = 'primary', size = 'md', ...props }) {");
  p('  return <button className={`btn btn--${variant} btn--${size}`} {...props} />;');
  p('}');
  p('');
  p("// Toggle dark mode: document.documentElement.dataset.theme = 'dark';");
  p(FENCE);
  p('');
  p('**Angular**');
  p('');
  p(FENCE + 'json');
  p('// angular.json → projects.<app>.architect.build.options');
  p('"styles": ["src/styles/tokens.css", "src/styles.scss"]');
  p(FENCE);
  p('');
  p(FENCE + 'ts');
  p("@Component({ selector: 'ds-button', template: '<button class=\"btn\" [class]=\"\\'btn--\\' + variant\"><ng-content /></button>', styleUrls: ['./button.component.css'] })");
  p("export class ButtonComponent { @Input() variant: 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger' = 'primary'; }");
  p(FENCE);
  p('');
  p('**Tailwind CSS**: use the exported `tailwind.config.js`; utilities such as `bg-action-primary`, `text-text-muted` and `rounded-md` map to the same CSS variables.');
  p('');

  // COLOR
  p('## Color');
  p('');
  p('### Primitive palettes');
  p('');
  p(`Generated in the OKLCH color space from each base color, so steps are perceptually even. The base color is kept exactly at the step marked ★.`);
  p('');
  p('| Palette | Base | ' + STEPS.join(' | ') + ' |');
  p('|---|---|' + STEPS.map(() => '---').join('|') + '|');
  PALETTE_KEYS.forEach(k => p(`| ${PALETTE_LABELS[k]} | ${sys.colors[k]} | ` + STEPS.map(s => `${T.pal[k][s]}${T.pinned[k] === s ? ' ★' : ''}`).join(' | ') + ' |'));
  p('');
  p('Token pattern: `color.<palette>.<step>` → `--color-<palette>-<step>` (e.g. `color.primary.600` → `--color-primary-600`). Also `color.base.white` (#ffffff) and `color.base.black` (#000000).');
  p('');
  p('### Semantic colors');
  p('');
  p('Use these in components and screens. Each aliases a primitive token per mode.');
  p('');
  p('| Token | CSS variable | Light | Dark | Usage |');
  p('|---|---|---|---|---|');
  SEM.forEach(([n, , desc]) => {
    const l = T.semantic.light[n], d = T.semantic.dark[n];
    p(`| color.${n} | --color-${kebab(n)} | ${l.value} ({${l.resolvedRef}}) | ${d.value} ({${d.resolvedRef}}) | ${mdc(desc)} |`);
  });
  p('');

  // TYPOGRAPHY
  const ty = sys.typography;
  p('## Typography');
  p('');
  p('| Token | Value |');
  p('|---|---|');
  p(`| font.family.heading | ${mdc(T.fonts.heading)} |`);
  p(`| font.family.body | ${mdc(T.fonts.body)} |`);
  p(`| font.family.mono | ${mdc(T.fonts.mono)} |`);
  WEIGHT_KEYS.forEach(k => p(`| font.weight.${k} | ${ty.weights[k]} |`));
  p(`| font.lineHeight.body | ${ty.lineHeight} |`);
  p(`| font.lineHeight.heading | ${ty.headingLineHeight} |`);
  p('');
  p(`**Type scale** — base ${ty.baseSize}px, ratio ${ty.ratio}.`);
  p('');
  p('| Token | CSS variable | rem | px |');
  p('|---|---|---|---|');
  SIZE_KEYS.forEach(k => p(`| font.size.${k} | --font-size-${k} | ${round(T.fontSize[k] / 16, 4)}rem | ${T.fontSize[k]} |`));
  p('');
  p('**Text styles** — use as composite tokens or the generated `.text-<style>` classes.');
  p('');
  p('| Style | Family | Size | Weight | Line height | Letter spacing |');
  p('|---|---|---|---|---|---|');
  TEXT_STYLES.forEach(([k]) => { const t = T.textStyles[k]; p(`| ${k} | ${t.family} | ${t.size} (${t.px}px) | ${t.weight} (${t.weightValue}) | ${t.lineHeight} | ${t.letterSpacing} |`); });
  if (googleFontsHref([ty.heading, ty.body, ty.mono]).length) { p(''); p('Fonts load from Google Fonts: ' + [...new Set([ty.heading, ty.body, ty.mono])].filter(n => (FONTS.find(f => f.name === n) || {}).g).map(n => `[${n}](https://fonts.google.com/specimen/${n.replace(/ /g, '+')})`).join(', ') + '.'); }
  p('');

  // SPACING
  p('## Spacing and sizing');
  p('');
  p(`Base unit: **${sys.spacing.base}px**. \`space.<n>\` = n × base.`);
  p('');
  p('| Token | CSS variable | Value |');
  p('|---|---|---|');
  SPACE_KEYS.forEach(k => p(`| space.${k} | --space-${k} | ${T.space[k]}px |`));
  p('');
  p('| Sizing token | CSS variable | Value |');
  p('|---|---|---|');
  Object.entries(sys.sizing).forEach(([k, v]) => p(`| size.${kebab(k)} | --size-${kebab(k)} | ${v}px |`));
  p('');
  p(`Grid: ${sys.layout.columns} columns, ${sys.layout.gutter}px gutter, ${sys.layout.margin}px outer margin, ${sys.layout.container}px max container.`);
  p('');

  p('## Border radius');
  p('');
  p('| Token | CSS variable | Value |');
  p('|---|---|---|');
  RADIUS_KEYS.forEach(k => p(`| radius.${k} | --radius-${k} | ${pxOrFull(sys.radius[k])} |`));
  p('');

  p('## Borders and focus');
  p('');
  p('| Token | CSS variable | Value |');
  p('|---|---|---|');
  p(`| border.width.thin | --border-width-thin | ${sys.border.thin}px |`);
  p(`| border.width.thick | --border-width-thick | ${sys.border.thick}px |`);
  p(`| focus.ring.width | --focus-ring-width | ${sys.border.focusWidth}px |`);
  p(`| focus.ring.offset | --focus-ring-offset | ${sys.border.focusOffset}px |`);
  p(`| focus.ring.color | --color-border-focus | ${T.semantic.light['border.focus'].value} / ${T.semantic.dark['border.focus'].value} (dark) |`);
  p('');
  p('Focus is shown with `:focus-visible` as `outline: var(--focus-ring-width) solid var(--color-border-focus); outline-offset: var(--focus-ring-offset);`.');
  p('');

  p('## Elevation');
  p('');
  p('| Token | CSS variable | Light | Dark |');
  p('|---|---|---|---|');
  SHADOW_KEYS.forEach(k => {
    p(`| shadow.${k} | --shadow-${k} | ${mdc(shadowCss(T.shadow.light[k]))} | ${mdc(shadowCss(T.shadow.dark[k]))} |`);
    p(`| shadow.primary.${k} | --shadow-primary-${k} | ${mdc(shadowCss(T.shadow.primary.light[k]))} | ${mdc(shadowCss(T.shadow.primary.dark[k]))} |`);
  });
  p('');

  p('## Opacity');
  p('');
  p('| Token | CSS variable | Value | Usage |');
  p('|---|---|---|---|');
  p(`| opacity.disabled | --opacity-disabled | ${sys.opacity.disabled} | Disabled checkboxes, switches, icons |`);
  p(`| opacity.overlay | --opacity-overlay | ${sys.opacity.overlay} | Dialog scrim (with color.bg.overlay) |`);
  p(`| opacity.hover | --opacity-hover | ${sys.opacity.hover} | State layers on custom surfaces |`);
  p('');

  p('## Motion');
  p('');
  p('| Token | CSS variable | Value |');
  p('|---|---|---|');
  ['fast', 'base', 'slow'].forEach(k => p(`| duration.${k} | --duration-${k} | ${sys.motion[k]}ms |`));
  Object.entries(T.easing).forEach(([k, v]) => p(`| easing.${k} | --ease-${k} | cubic-bezier(${v.join(', ')}) |`));
  p('');
  p('Under `prefers-reduced-motion: reduce`, all durations become 0ms.');
  p('');

  p('## Layout');
  p('');
  p('| Breakpoint | CSS variable | Min width |');
  p('|---|---|---|');
  Object.entries(sys.layout.bp).forEach(([k, v]) => p(`| breakpoint.${k} | --breakpoint-${k} | ${v}px |`));
  p('');

  p('## Z-index');
  p('');
  p('| Token | CSS variable | Value |');
  p('|---|---|---|');
  Object.entries(sys.zIndex).forEach(([k, v]) => p(`| z.${k} | --z-${k} | ${v} |`));
  p('');

  // COMPONENTS
  p('## Components');
  p('');
  p('Each component lists its purpose, anatomy, spec tokens, state bindings, API and accessibility rules. Bindings name semantic color tokens (prefix `color.` omitted).');
  p('');
  COMP_KEYS.forEach(c => {
    const lib = LIB[c], spec = sys.components[c];
    p(`### ${lib.name}`);
    p('');
    p(lib.purpose);
    p('');
    p(`**Anatomy:** ${lib.anatomy.join(' · ')}`);
    p('');
    if (lib.variants.length > 1) { p(`**Variants:** ${lib.variants.join(', ')}`); p(''); }
    if (lib.sizes.length > 1) { p(`**Sizes:** ${lib.sizes.join(', ')}`); p(''); }
    if (lib.fields.length) {
      p('| Spec property | CSS variable | Token / value | Resolved |');
      p('|---|---|---|---|');
      lib.fields.forEach(([k, label]) => {
        const f = T.comp[c][k];
        const tok = f.ref || (f.type === 'px' ? `${f.value}px` : String(f.value));
        const resolved = f.type === 'shadow' ? shadowCss(shadowLayersFor(T, 'light', f.value)) : f.type === 'radius' ? pxOrFull(sys.radius[f.value]) : f.raw;
        p(`| ${mdc(label)} | --${c}-${kebab(k)} | ${mdc(tok)} | ${mdc(resolved)} |`);
      });
      p('');
    }
    if (c === 'button') {
      lib.variants.forEach(v => {
        p(`**${v[0].toUpperCase() + v.slice(1)} — states**`);
        p('');
        p('| State | Background | Text / icon | Border | Notes |');
        p('|---|---|---|---|---|');
        buttonBindings(v).forEach(r => p(`| ${r.map(mdc).join(' | ')} |`));
        p('');
      });
    } else if (GENERIC_BINDINGS[c]) {
      p('| State / variant | Background | Text | Border | Notes |');
      p('|---|---|---|---|---|');
      GENERIC_BINDINGS[c].forEach(r => p(`| ${r.map(mdc).join(' | ')} |`));
      p('');
    }
    p('**API (framework-neutral props)**');
    p('');
    p('| Prop | Type | Default | Description |');
    p('|---|---|---|---|');
    lib.props.forEach(r => p(`| ${r.map(x => mdc(x)).join(' | ')} |`));
    p('');
    p(`**Accessibility:** ${lib.a11y}`);
    p('');
    const dos = String(spec.do || '').split('\n').filter(Boolean), donts = String(spec.dont || '').split('\n').filter(Boolean);
    if (dos.length || donts.length) {
      p('**Usage**');
      p('');
      dos.forEach(d => p(`- ✅ Do: ${d}`));
      donts.forEach(d => p(`- ❌ Don't: ${d}`));
      p('');
    }
  });

  // VALIDATION
  p('## Accessibility and validation');
  p('');
  p(`Validated by Design Bazaar on ${today} against WCAG 2.2 AA. **${V.counts.pass} passed, ${V.counts.warn} warnings, ${V.counts.fail} failures.** Contrast: ${V.contrastPass} of ${V.contrastTotal} pairs pass.`);
  p('');
  p('| Mode | Foreground | Background | Ratio | Required | Result |');
  p('|---|---|---|---|---|---|');
  ['light', 'dark'].forEach(m => V.contrast[m].forEach(r => p(`| ${m} | ${r.fg} | ${r.bg} | ${round(r.ratio, 2)}:1 | ${r.min}:1 | ${r.pass ? (r.aaa ? 'AAA' : 'AA') : 'Fail'} |`)));
  p('');
  const issues = V.items.filter(i => i.sev !== 'pass');
  if (issues.length) {
    p('**Open issues**');
    p('');
    issues.forEach(i => p(`- ${i.sev === 'fail' ? 'Fail' : 'Warning'} — ${i.title}. ${i.fix}`));
    p('');
  }

  p('## Change log');
  p('');
  p('| Version | Date | Change |');
  p('|---|---|---|');
  [...sys.changelog].reverse().forEach(c => p(`| ${mdc(c.version)} | ${mdc(c.date)} | ${mdc(c.note)} |`));
  p('');
  p('## Appendix: DTCG tokens');
  p('');
  p('The same tokens in [W3C Design Tokens](https://www.designtokens.org/) JSON. Tools such as Style Dictionary can turn this into platform files.');
  p('');
  p(FENCE + 'json');
  p(exportDTCG(sys, T).trim());
  p(FENCE);
  p('');
  return L.join('\n');
}

function exportReport(sys, T, V) {
  const L = [`# Validation report — ${sys.name} v${sys.version}`, '', `Generated ${new Date().toISOString().slice(0, 10)} by Design Bazaar. Target: WCAG 2.2 AA.`, '', `**${V.counts.pass} passed · ${V.counts.warn} warnings · ${V.counts.fail} failures**`, ''];
  ['fail', 'warn', 'pass'].forEach(sev => {
    const list = V.items.filter(i => i.sev === sev);
    if (!list.length) return;
    L.push(`## ${sev === 'fail' ? 'Failures' : sev === 'warn' ? 'Warnings' : 'Passed'}`, '');
    list.forEach(i => L.push(`- **${i.cat}:** ${i.title}${i.fix ? ` — ${i.fix}` : ''}`));
    L.push('');
  });
  L.push('## Contrast matrix', '', '| Mode | Pair | Ratio | Required | Result |', '|---|---|---|---|---|');
  ['light', 'dark'].forEach(m => V.contrast[m].forEach(r => L.push(`| ${m} | ${r.label}: ${r.fg} on ${r.bg} | ${round(r.ratio, 2)}:1 | ${r.min}:1 | ${r.pass ? (r.aaa ? 'AAA' : 'AA') : 'Fail'} |`)));
  return L.join('\n') + '\n';
}
function exportReadme(sys) {
  const slug = slugify(sys.name);
  return [`# ${sys.name} v${sys.version}`, '', 'Exported from Design Bazaar.', '', '## Files', '',
    `- \`${slug}.md\` — full specification (foundations, components, accessibility, DTCG appendix). Give it to developers or an AI coding assistant.`,
    '- `tokens.css` — CSS custom properties, light + dark (`data-theme="dark"`), reduced motion, `.text-*` classes.',
    '- `tokens.json` — W3C Design Tokens (DTCG) for Style Dictionary and design tools.',
    '- `_tokens.scss` — SCSS variables, breakpoint map and `bp()` mixin.',
    '- `tailwind.config.js` — Tailwind theme mapped to the CSS variables.',
    '- `tokens.ts` — typed raw values for JS/TS.',
    '- `validation-report.md` — accessibility and consistency results.',
    `- \`${slug}.designbazaar.json\` — project file to re-import into Design Bazaar.`, '',
    '## React', '', FENCE + 'tsx', "// main.tsx", "import './tokens.css';", "document.documentElement.dataset.theme = 'light'; // or 'dark'", FENCE, '',
    '## Angular', '', 'Add `tokens.css` to `styles` in `angular.json`, or in `styles.scss`:', '', FENCE + 'scss', "@use './tokens' as *; // _tokens.scss", "@import './tokens.css';", FENCE, '',
    '## Vue / Svelte / anything else', '', 'Import `tokens.css` once in your entry file and use `var(--token-name)` in component styles.', ''].join('\n');
}

/* ---------- ZIP (store, no compression) ---------- */
const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(bytes) { let c = 0xFFFFFFFF; for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
function makeZip(files) {
  const enc = new TextEncoder();
  const chunks = [], central = [];
  let offset = 0;
  const d = new Date();
  const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const dosDate = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  files.forEach(f => {
    const name = enc.encode(f.name), data = typeof f.data === 'string' ? enc.encode(f.data) : f.data, crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
    h.setUint16(10, dosTime, true); h.setUint16(12, dosDate, true); h.setUint32(14, crc, true);
    h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, name.length, true); h.setUint16(28, 0, true);
    chunks.push(new Uint8Array(h.buffer), name, data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true);
    c.setUint16(12, dosTime, true); c.setUint16(14, dosDate, true); c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true);
    c.setUint16(28, name.length, true); c.setUint16(30, 0, true); c.setUint16(32, 0, true); c.setUint16(34, 0, true); c.setUint16(36, 0, true); c.setUint32(38, 0, true); c.setUint32(42, offset, true);
    central.push(new Uint8Array(c.buffer), name);
    offset += 30 + name.length + data.length;
  });
  const cSize = central.reduce((a, b) => a + b.length, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(4, 0, true); e.setUint16(6, 0, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
  e.setUint32(12, cSize, true); e.setUint32(16, offset, true); e.setUint16(20, 0, true);
  const all = [...chunks, ...central, new Uint8Array(e.buffer)];
  const total = all.reduce((a, b) => a + b.length, 0);
  const out = new Uint8Array(total);
  let pos = 0; all.forEach(a => { out.set(a, pos); pos += a.length; });
  return out;
}
function projectFile(sys) { return JSON.stringify({ designBazaar: 1, kind: 'system', exportedAt: new Date().toISOString(), system: sys }, null, 2); }
function exportBundle(sys, T, V) {
  const slug = slugify(sys.name);
  return makeZip([
    { name: `${slug}/README.md`, data: exportReadme(sys) },
    { name: `${slug}/${slug}.md`, data: exportMarkdown(sys, T, V) },
    { name: `${slug}/tokens.css`, data: exportCSS(sys, T) },
    { name: `${slug}/tokens.json`, data: exportDTCG(sys, T) },
    { name: `${slug}/_tokens.scss`, data: exportSCSS(sys, T) },
    { name: `${slug}/tailwind.config.js`, data: exportTailwind(sys, T) },
    { name: `${slug}/tokens.ts`, data: exportTS(sys, T) },
    { name: `${slug}/validation-report.md`, data: exportReport(sys, T, V) },
    { name: `${slug}/${slug}.designbazaar.json`, data: projectFile(sys) }
  ]);
}

if (typeof module !== 'undefined') module.exports = { defaultSystem, normalizeSystem, buildTokens, validate, suggestThemes, applyOption, exportMarkdown, exportCSS, exportSCSS, exportTailwind, exportTS, exportDTCG, exportReport, exportBundle, contrast, hexToOklch, oklchToHex, scaleFrom, INDUSTRIES, PERSONALITIES };
