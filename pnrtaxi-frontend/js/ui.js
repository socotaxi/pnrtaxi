// ============================================================
//  ui.js — Petits outils d'affichage partagés (passager + chauffeur)
// ============================================================

export function escapeHtml(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
}

export function safeUrl(url) {
  if (!url) return '';
  try {
    const u = new URL(url, location.href);
    return (u.protocol === 'https:' || u.protocol === 'http:' || u.protocol === 'blob:') ? u.href : '';
  } catch { return ''; }
}

export function avatarHtml(photo, name) {
  const url = safeUrl(photo);
  if (url) return `<img src="${escapeHtml(url)}" alt="" />`;
  return escapeHtml((name || '?').trim().charAt(0).toUpperCase() || '?');
}

export function formatPrice(n) {
  return Number(n || 0).toLocaleString('fr-FR') + ' FCFA';
}

export function formatKm(km) {
  if (km == null || isNaN(km)) return '';
  return km < 1 ? `${Math.round(km * 1000)} m` : `${Number(km).toFixed(1).replace('.', ',')} km`;
}

export function ratingHtml(avg, count) {
  if (!count) return '<span class="pr-star">★</span> Nouveau';
  return `<span class="pr-star">★</span> ${Number(avg).toFixed(2).replace('.', ',')} (${count})`;
}

export const VEHICLE_LABEL = { car: 'Voiture', moto: 'Moto' };


// Numéro au format WhatsApp (chiffres uniquement)
export function waLink(phone, text = '') {
  const digits = String(phone || '').replace(/\D/g, '');
  return `https://wa.me/${digits}${text ? '?text=' + encodeURIComponent(text) : ''}`;
}

// ── Toast ────────────────────────────────────────────────────
let toastTimer = null;
export function toast(message, ms = 3000) {
  let el = document.getElementById('pr-toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'pr-toast';
    el.className = 'pr-toast';
    el.setAttribute('role', 'status');
    document.body.appendChild(el);
  }
  el.textContent = message;
  el.classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('is-visible'), ms);
}

// ── Son court (nouvelle demande, nouvelle offre) ─────────────
export function beep(times = 2) {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    for (let i = 0; i < times; i++) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain); gain.connect(ctx.destination);
      osc.type = 'sine';
      const t = ctx.currentTime + i * 0.22;
      osc.frequency.setValueAtTime(i % 2 ? 880 : 660, t);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.4, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
      osc.start(t); osc.stop(t + 0.2);
    }
    setTimeout(() => ctx.close(), 1000);
  } catch (_) {}
  if (navigator.vibrate) navigator.vibrate([120, 80, 120]);
}

// ── Menu latéral ─────────────────────────────────────────────
export function setupDrawer() {
  const drawer   = document.getElementById('drawer');
  const backdrop = document.getElementById('drawer-backdrop');
  const open  = () => { drawer.classList.add('is-open');    backdrop.classList.add('is-open'); };
  const close = () => { drawer.classList.remove('is-open'); backdrop.classList.remove('is-open'); };
  document.getElementById('btn-menu').addEventListener('click', open);
  backdrop.addEventListener('click', close);
  return { open, close };
}

// ── Icônes (SVG en ligne, trait) ─────────────────────────────
const svg = (d) => `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
export const ICONS = {
  menu:    svg('<path d="M4 7h16M4 12h16M4 17h16"/>'),
  search:  svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>'),
  clock:   svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  pin:     svg('<path d="M12 21s-7-6.2-7-11a7 7 0 1 1 14 0c0 4.8-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/>'),
  locate:  svg('<path d="M3 11 21 3l-8 18-2-8-8-2z"/>'),
  car:     svg('<path d="M5 16V11l2-5h10l2 5v5M5 16h14M5 16v2M19 16v2"/><circle cx="8" cy="13.5" r=".8"/><circle cx="16" cy="13.5" r=".8"/>'),
  history: svg('<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/>'),
  user:    svg('<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>'),
  shield:  svg('<path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6l-8-3z"/><path d="m9 12 2 2 4-4"/>'),
  wallet:  svg('<rect x="3" y="6" width="18" height="13" rx="2"/><path d="M3 10h18M16 14.5h2"/>'),
  logout:  svg('<path d="M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10"/>'),
  back:    svg('<path d="m15 5-7 7 7 7"/>'),
  phone:   svg('<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2"/>'),
  chat:    svg('<path d="M21 12a8 8 0 0 1-11.8 7L4 20l1.2-4.6A8 8 0 1 1 21 12z"/>'),
  swap:    svg('<path d="M7 7h11l-3-3M17 17H6l3 3"/>'),
  moto: svg('<circle cx="5.5" cy="16.5" r="3"/><circle cx="18.5" cy="16.5" r="3"/><path d="M5.5 16.5 9 10h5l2.5 6.5M9 10 7.5 7H5M14 10l1.5-3H18"/>'),
  star: svg('<path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/>'),
  lock: svg('<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>'),
  alert: svg('<path d="M12 3 2 20h20L12 3z"/><path d="M12 10v4M12 17h.01"/>'),
  gift: svg('<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M5 12v9h14v-9M12 8v13M12 8c-1.5-3-4.5-4-5-2s2 2 5 2zm0 0c1.5-3 4.5-4 5-2s-2 2-5 2z"/>'),
  checkCircle: svg('<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>'),
  calendar: svg('<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>'),
  sun: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'),
  target: svg('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>'),
  tag: svg('<path d="M3 12V4h8l10 10-8 8L3 12z"/><circle cx="7.5" cy="8.5" r="1.5"/>'),
  help:    svg('<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14M12 17h.01"/>'),
};

// Icône du véhicule (voiture / moto)
export const VEHICLE_ICON = { car: ICONS.car, moto: ICONS.moto };
