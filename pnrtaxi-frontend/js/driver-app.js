// ============================================================
//  driver-app.js — PicknRide chauffeur (façon InDrive)
//  En service → demandes proches → accepter le prix ou faire une
//  contre-offre → course (arrivé, démarrée, terminée) → notation.
// ============================================================

import { supabase, getCurrentPhone, checkIsAdmin } from './supabase-config.js';
import { initPaymentModal, checkDriverAccess } from './payment.js';
import { showRatingModal } from './ratings.js';
import { PNR_CENTER, etaMinutes, isInPointeNoire } from './geo.js';
import { findQuartier, quartierOptionsHtml } from './quartiers.js';
import {
  getMyActiveRide, getRide, getHistory, getOpenRequests, makeOffer, withdrawOffer,
  advanceRide, watch, readableError, getConfig,
} from './rides-api.js';
import {
  escapeHtml, avatarHtml, formatPrice, formatKm, ratingHtml, waLink, toast, beep,
  setupDrawer, ICONS, VEHICLE_LABEL, VEHICLE_ICON,
} from './ui.js';

const POLL_MS      = 5000;   // rafraîchissement des demandes
const HEARTBEAT_MS = 60000;  // position renvoyée au moins chaque minute
const RAISES       = [100, 200, 500];

// ── État ─────────────────────────────────────────────────────
let phone = null;
let driver = null;
let online = false;
let ride = null;
let payment = null;

let map = null, meMarker = null, pickupMarker = null, destMarker = null;
let gpsWatch = null, lastSent = { lat: null, lng: null, at: 0 };
const SIM_KEY = 'pnr_sim_quartier';
let simQuartier = findQuartier(localStorage.getItem(SIM_KEY) || '');  // position de test hors de Pointe-Noire
let simTimer = null;
let requests = [];
let renderedKey = '';
const seenRequests = new Set();
const ignored = new Set();
let pollTimer = null, tickTimer = null;
let rideWatchers = [];

const $ = (id) => document.getElementById(id);

// ── Démarrage ────────────────────────────────────────────────
(async function start() {
  phone = await getCurrentPhone();
  if (!phone) { window.location.replace('driver-auth.html'); return; }

  const { data, error } = await supabase.from('drivers').select('*').eq('id', phone).maybeSingle();
  if (error) { window.location.replace('driver-auth.html'); return; }
  if (!data) { window.location.replace('driver-vehicle.html'); return; }
  driver = data;
  online = !!driver.disponible;

  localStorage.setItem('pnr_driver', JSON.stringify({ telephone: phone, role: 'driver' }));
  if (await checkIsAdmin()) sessionStorage.setItem('pnr_admin', 'authenticated');

  injectIcons();
  initMap();
  initDrawer();
  initRideActions();
  startGps();

  payment = await initPaymentModal(phone, supabase, onAccessChanged);

  $('btn-status').addEventListener('click', toggleOnline);
  $('btn-go-online').addEventListener('click', toggleOnline);

  // Course déjà en cours (rechargement de la page) ?
  const active = await getMyActiveRide(phone, 'driver');
  if (active) setRide(active);
  else {
    // Accès expiré pendant l'absence : on repasse hors service
    if (online) {
      const access = await checkDriverAccess(phone, supabase);
      if (!['actif', 'gratuit'].includes(access.status)) await setOnline(false);
    }
    renderMode();
  }

  // Une offre acceptée par un passager arrive par ici
  watch('my-offers', 'ride_offers', `driver_id=eq.${phone}`, ({ new: o }) => {
    if (o?.status === 'accepted' && !ride) loadActiveRide();
    else if (online && !ride) refreshRequests();
  });

  tickTimer = setInterval(tick, 1000);
  $('loader').remove();
})();

function injectIcons() {
  $('btn-menu').innerHTML   = ICONS.menu;
  $('btn-locate').innerHTML = ICONS.locate;
  document.querySelectorAll('[data-close]').forEach(b => { b.innerHTML = ICONS.back; });
  document.querySelectorAll('[data-icon]').forEach(el => { el.outerHTML = ICONS[el.dataset.icon]; });
}

// ── Vues ─────────────────────────────────────────────────────
function showView(name) {
  document.querySelectorAll('#sheet [data-view]').forEach(v => v.classList.toggle('pr-hidden', v.dataset.view !== name));
  requestAnimationFrame(() => {
    const h = $('sheet').getBoundingClientRect().height;
    $('btn-locate').style.bottom = `${Math.round(h) + 14}px`;
  });
}

function renderMode() {
  $('btn-status').classList.toggle('is-on', online);
  $('status-label').textContent = online ? 'En service' : 'Hors service';
  if (ride) { showView('ride'); return; }
  if (online) {
    showView('requests');
    startPolling();
  } else {
    stopPolling();
    showView('offline');
    renderAccessCard($('access-card'));
  }
}

// ── En service / hors service ────────────────────────────────
async function toggleOnline() {
  if (ride) { toast('Terminez d\'abord votre course.'); return; }
  const btn = $('btn-status');
  btn.disabled = true;
  try {
    if (online) { await setOnline(false); renderMode(); return; }

    const access = await checkDriverAccess(phone, supabase);
    if (access.status === 'en_attente') { openPending(); return; }
    if (!['actif', 'gratuit'].includes(access.status)) { payment?.openModal(); return; }
    if (!await setOnline(true)) return;
    renderMode();
    toast('Vous êtes en service. Les demandes proches vont s\'afficher.');
  } finally {
    btn.disabled = false;
  }
}

async function setOnline(value) {
  const update = { disponible: value };
  if (value && lastSent.lat != null) Object.assign(update, { lat: lastSent.lat, lng: lastSent.lng, last_seen: new Date().toISOString() });
  const { error } = await supabase.from('drivers').update(update).eq('id', phone);
  if (error) {
    if (String(error.message).includes('ACCES_REQUIS')) payment?.openModal();
    else toast('Impossible de changer votre statut. Vérifiez le réseau.');
    return false;
  }
  online = value;
  driver.disponible = value;
  return true;
}

function openPending() {
  $('pending-overlay').classList.add('open');
  $('pending-overlay').setAttribute('aria-hidden', 'false');
}

function onAccessChanged() {
  if (!online) renderAccessCard($('access-card'));
  if (!$('screen-subscription').classList.contains('pr-hidden')) openSubscription();
}

async function renderAccessCard(el) {
  el.innerHTML = '<span class="pr-hint">Vérification de votre accès…</span>';
  const a = await checkDriverAccess(phone, supabase);
  const until = a.expiration
    ? new Date(a.expiration).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : '';
  // Fin de la gratuité affichée en jour (la fin tombe à minuit le lendemain)
  const freeUntil = a.expiration
    ? new Date(new Date(a.expiration).getTime() - 1000).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
  const isLaunch = a.status === 'gratuit' && a.row?.ref_paiement === 'LANCEMENT';
  const view = {
    gratuit:    isLaunch
      ? [ICONS.gift, 'Lancement gratuit', `Rien à payer jusqu'au ${freeUntil}`]
      : [ICONS.gift, 'Accès offert', `Valable jusqu'au ${until}`],
    actif:      [ICONS.checkCircle, `Accès ${a.row?.type === 'semaine' ? 'semaine' : 'journée'} actif`, `Valable jusqu'au ${until}`],
    en_attente: [ICONS.clock, 'Paiement en vérification', 'L\'administrateur va valider votre accès.'],
    expire:     [ICONS.lock, 'Accès expiré', 'Achetez un accès pour vous remettre en service.'],
    none:       [ICONS.lock, 'Aucun accès', 'Achetez un accès journée ou semaine pour recevoir des courses.'],
  }[a.status] || [ICONS.lock, 'Aucun accès', ''];
  el.innerHTML = `
    <div class="pr-person">
      <div class="pr-avatar pr-avatar--icon">${view[0]}</div>
      <div class="pr-person__main">
        <div class="pr-person__name">${view[1]}</div>
        <div class="pr-person__meta">${escapeHtml(view[2])}</div>
      </div>
    </div>`;
  if (el.id === 'access-card') {
    $('btn-go-online').textContent = ['actif', 'gratuit'].includes(a.status) ? 'Passer en service'
      : a.status === 'en_attente' ? 'Paiement en vérification' : 'Acheter un accès';
  }
  return a;
}

// ── Carte et GPS ─────────────────────────────────────────────
const divIcon = (cls, html = '', size = 18) =>
  L.divIcon({ className: '', html: `<div class="${cls}">${html}</div>`, iconSize: [size, size], iconAnchor: [size / 2, size / 2] });

function initMap() {
  const start = driver.lat ? [driver.lat, driver.lng] : [PNR_CENTER.lat, PNR_CENTER.lng];
  map = L.map('map', { zoomControl: false }).setView(start, 15);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
  meMarker = L.marker(start, { icon: divIcon('pr-marker-vehicle', VEHICLE_ICON[driver.type_vehicule] || ICONS.car, 34) }).addTo(map);
  $('btn-locate').addEventListener('click', () => {
    if (lastSent.lat != null) map.setView([lastSent.lat, lastSent.lng], 16);
    else toast('Position GPS en attente…');
  });
}

function startGps() {
  initSimulation();
  if (!navigator.geolocation) { showSimCard('GPS indisponible sur cet appareil.'); return; }
  let first = true;
  gpsWatch = navigator.geolocation.watchPosition(async (pos) => {
    const { latitude: lat, longitude: lng } = pos.coords;
    if (!isInPointeNoire(lat, lng)) {
      showSimCard('Votre GPS vous place hors de Pointe-Noire.');
      return;
    }
    // Vrai GPS dans Pointe-Noire : il remplace toute position de test
    if (simQuartier) { localStorage.removeItem(SIM_KEY); simQuartier = null; clearInterval(simTimer); }
    $('sim-card').classList.add('pr-hidden');
    meMarker.setLatLng([lat, lng]);
    if (first) { map.setView([lat, lng], 16); first = false; }
    await sendPosition(lat, lng);
  }, (err) => {
    showSimCard(err.code === 1 ? 'Localisation refusée.' : 'Position GPS introuvable.');
    if (err.code === 1) toast('Activez la localisation : les passagers doivent voir où vous êtes.', 5000);
  }, { enableHighAccuracy: true, maximumAge: 10000, timeout: 20000 });
}

async function sendPosition(lat, lng, force = false) {
  const moved = lastSent.lat == null || Math.abs(lat - lastSent.lat) > 0.0001 || Math.abs(lng - lastSent.lng) > 0.0001;
  if (!force && !moved && Date.now() - lastSent.at < HEARTBEAT_MS) return;
  lastSent = { lat, lng, at: Date.now() };
  await supabase.from('drivers').update({ lat, lng, last_seen: new Date().toISOString() }).eq('id', phone);
}

// ── Position de test (hors de Pointe-Noire uniquement) ───────
function initSimulation() {
  $('sim-quartier').innerHTML = quartierOptionsHtml('Choisir un quartier');
  $('sim-quartier').addEventListener('change', () => {
    const q = findQuartier($('sim-quartier').value);
    if (q) localStorage.setItem(SIM_KEY, q.name); else localStorage.removeItem(SIM_KEY);
    applySimulation(q);
  });
  if (simQuartier) { showSimCard('Position de test active.'); applySimulation(simQuartier); }
}

function showSimCard(reason) {
  $('sim-reason').textContent = reason;
  $('sim-quartier').value = simQuartier?.name || '';
  $('sim-card').classList.remove('pr-hidden');
}

function applySimulation(q) {
  simQuartier = q;
  clearInterval(simTimer);
  if (!q) return;
  meMarker.setLatLng([q.lat, q.lng]);
  map.setView([q.lat, q.lng], 15);
  sendPosition(q.lat, q.lng, true);
  simTimer = setInterval(() => sendPosition(q.lat, q.lng, true), HEARTBEAT_MS);
  toast(`Position de test : ${q.name}`);
}

// ── Demandes à proximité ─────────────────────────────────────
function startPolling() {
  if (pollTimer) return;
  refreshRequests();
  pollTimer = setInterval(refreshRequests, POLL_MS);
}

function stopPolling() {
  clearInterval(pollTimer);
  pollTimer = null;
}

async function refreshRequests() {
  if (!online || ride) return;
  let rows;
  try { rows = await getOpenRequests(); } catch { return; }

  // Une offre peut avoir été acceptée entre deux passages
  if (rows.length === 0 || rows.every(r => r.my_offer_status !== 'pending')) {
    const active = await getMyActiveRide(phone, 'driver');
    if (active) { setRide(active); return; }
  }

  requests = rows.filter(r => !ignored.has(r.id));
  const fresh = requests.filter(r => !seenRequests.has(r.id));
  fresh.forEach(r => seenRequests.add(r.id));
  if (fresh.length) beep(2);
  renderRequests();
}

function hasLiveOffer(r) {
  return r.my_offer_status === 'pending' && r.my_offer_expires && new Date(r.my_offer_expires) > new Date();
}

function renderRequests() {
  $('requests-title').textContent = requests.length
    ? (requests.length > 1 ? `${requests.length} demandes à proximité` : '1 demande à proximité')
    : 'En attente de demandes…';
  $('requests-sub').textContent = requests.length
    ? 'Acceptez le prix du passager ou proposez le vôtre.'
    : `${VEHICLE_LABEL[driver.type_vehicule] || 'Véhicule'} · les demandes proches s'affichent ici.`;

  // Ne pas reconstruire la liste si rien n'a changé (évite de perdre un appui en cours)
  const key = JSON.stringify(requests.map(r => [r.id, r.proposed_price, r.my_offer_status, r.my_offer_price, r.my_offer_expires]));
  if (key === renderedKey) return;
  renderedKey = key;

  $('requests-list').innerHTML = requests.map(r => {
    const toPickup = r.distance_to_pickup != null ? Number(r.distance_to_pickup) : null;
    const eta = toPickup != null ? etaMinutes(toPickup * 1.3) : null;
    const offer = hasLiveOffer(r);
    return `
      <div class="pr-card" data-req="${r.id}">
        <div class="pr-person">
          <div class="pr-avatar">${avatarHtml(r.passenger_avatar, r.passenger_prenom)}</div>
          <div class="pr-person__main">
            <div class="pr-person__name">${escapeHtml(r.passenger_prenom || 'Passager')}</div>
            <div class="pr-person__meta">${starText(r.passenger_rating)}</div>
          </div>
          <div class="pr-person__price"><strong>${formatPrice(r.proposed_price)}</strong><span>prix proposé</span></div>
        </div>
        <div class="pr-route">
          <div class="pr-route__row"><span class="pr-field__dot"></span><div>${escapeHtml(r.pickup_label || 'Départ')}
            <small>${toPickup != null ? `à ${formatKm(toPickup)} de vous · ~${eta} min` : ''}</small></div></div>
          <div class="pr-route__row"><span class="pr-field__dot pr-field__dot--dest"></span><div>${escapeHtml(r.dest_label || 'Destination')}
            <small>${r.distance_km ? `trajet ≈ ${formatKm(Number(r.distance_km))}` : ''}</small></div></div>
        </div>
        ${r.comment ? `<p class="pr-hint pr-comment">${ICONS.chat}<span>${escapeHtml(r.comment)}</span></p>` : ''}
        ${offer ? `
          <div class="pr-hint" style="text-align:center">Offre envoyée : <strong>${formatPrice(r.my_offer_price)}</strong> · en attente du passager</div>
          <div class="pr-timer" data-expires="${r.my_offer_expires}"><div class="pr-timer__bar"></div></div>
          <button class="pr-btn pr-btn--ghost" data-withdraw="${r.id}">Retirer mon offre</button>`
        : `
          ${r.my_offer_status === 'declined' ? '<p class="pr-hint">Le passager a choisi un autre chauffeur pour cette offre.</p>' : ''}
          <button class="pr-btn" data-offer="${r.id}" data-price="${r.proposed_price}" data-eta="${eta ?? ''}">Accepter pour ${formatPrice(r.proposed_price)}</button>
          <div class="pr-chips">
            ${RAISES.map(x => `<button class="pr-chip" data-offer="${r.id}" data-price="${r.proposed_price + x}" data-eta="${eta ?? ''}">+${x}</button>`).join('')}
            <button class="pr-chip" data-ignore="${r.id}">Ignorer</button>
          </div>`}
      </div>`;
  }).join('');

  $('requests-list').querySelectorAll('[data-offer]').forEach(b => b.addEventListener('click', () => sendOffer(b)));
  $('requests-list').querySelectorAll('[data-withdraw]').forEach(b => b.addEventListener('click', async () => {
    b.disabled = true;
    try { await withdrawOffer(b.dataset.withdraw); } catch (err) { toast(readableError(err)); }
    renderedKey = '';
    refreshRequests();
  }));
  $('requests-list').querySelectorAll('[data-ignore]').forEach(b => b.addEventListener('click', () => {
    ignored.add(b.dataset.ignore);
    requests = requests.filter(r => r.id !== b.dataset.ignore);
    renderedKey = '';
    renderRequests();
  }));
  tick();
}

async function sendOffer(btn) {
  const card = btn.closest('[data-req]');
  card.querySelectorAll('button').forEach(b => { b.disabled = true; });
  try {
    await makeOffer(btn.dataset.offer, Number(btn.dataset.price), btn.dataset.eta ? Number(btn.dataset.eta) : null);
    toast(`Offre envoyée : ${formatPrice(Number(btn.dataset.price))}`);
  } catch (err) {
    toast(readableError(err));
  }
  renderedKey = '';
  refreshRequests();
}

function starText(avg) {
  return avg ? `<span class="pr-star">★</span> ${Number(avg).toFixed(1).replace('.', ',')}` : 'Nouveau passager';
}

// Barres de temps des offres envoyées
function tick() {
  const now = Date.now();
  document.querySelectorAll('#requests-list [data-expires]').forEach(t => {
    const left = new Date(t.dataset.expires).getTime() - now;
    t.firstElementChild.style.width = Math.max(0, Math.min(100, left / 600)) + '%'; // base 60 s
    if (left <= 0) { renderedKey = ''; t.removeAttribute('data-expires'); refreshRequests(); }
  });
}

// ── Course attribuée ─────────────────────────────────────────
async function loadActiveRide() {
  const active = await getMyActiveRide(phone, 'driver');
  if (active) setRide(active);
}

function setRide(r) {
  const previous = ride?.status;
  rideWatchers.forEach(stop => stop());
  rideWatchers = [];
  ride = r;

  if (!r || !['accepted', 'arrived', 'in_progress'].includes(r.status)) {
    ride = null;
    clearRideMarkers();
    if (r?.status === 'completed') onCompleted(r);
    else if (r?.status === 'cancelled' && r.cancelled_by !== 'driver') { beep(2); toast('Le passager a annulé la course.', 4500); }
    renderedKey = '';
    renderMode();
    return;
  }

  if (!previous) { beep(3); toast('Le passager a accepté votre offre !', 4000); }
  stopPolling();
  renderRide();
  renderMode();
  rideWatchers.push(watch('ride', 'rides', `id=eq.${r.id}`, async ({ new: n }) => {
    if (n && ride && n.id === ride.id && n.status !== ride.status) setRide(await getRide(n.id) || n);
  }));
  // Secours si le temps réel décroche
  const poll = setInterval(async () => {
    if (!ride) return;
    const fresh = await getRide(ride.id);
    if (fresh && fresh.status !== ride.status) setRide(fresh);
  }, 8000);
  rideWatchers.push(() => clearInterval(poll));
}

const RIDE_STEPS = {
  accepted:    { badge: 'Rendez-vous au point de départ', next: 'arrived',     label: 'Je suis arrivé',       step: 1 },
  arrived:     { badge: 'Le passager vous rejoint',       next: 'in_progress', label: 'Démarrer la course',   step: 2 },
  in_progress: { badge: 'Course en cours',                next: 'completed',   label: 'Terminer la course',   step: 3 },
};

function renderRide() {
  const s = RIDE_STEPS[ride.status];
  $('ride-badge').textContent = s.badge;
  $('ride-badge').className = 'pr-badge' + (ride.status === 'in_progress' ? ' pr-badge--ok' : '');
  $('ride-steps').querySelectorAll('span').forEach((el, i) => el.classList.toggle('is-done', i < s.step));
  $('ride-passenger').innerHTML = `
    <div class="pr-avatar">${avatarHtml(ride.passenger_avatar, ride.passenger_prenom)}</div>
    <div class="pr-person__main">
      <div class="pr-person__name">${escapeHtml(ride.passenger_prenom || 'Passager')}</div>
      <div class="pr-person__meta">${starText(ride.passenger_rating)}</div>
    </div>
    <div class="pr-person__price"><strong>${formatPrice(ride.final_price || ride.proposed_price)}</strong><span>à encaisser</span></div>`;
  $('ride-route').innerHTML = `
    <div class="pr-route__row"><span class="pr-field__dot"></span><div>${escapeHtml(ride.pickup_label || 'Départ')}</div></div>
    <div class="pr-route__row"><span class="pr-field__dot pr-field__dot--dest"></span><div>${escapeHtml(ride.dest_label || 'Destination')}</div></div>`;
  $('ride-comment').innerHTML = ride.comment ? `${ICONS.chat}<span>${escapeHtml(ride.comment)}</span>` : '';
  $('btn-call').href = `tel:${ride.passenger_id}`;
  $('btn-wa').href = waLink(ride.passenger_id, 'Bonjour, je suis votre chauffeur PicknRide.');
  const target = ride.status === 'in_progress'
    ? { lat: ride.dest_lat, lng: ride.dest_lng } : { lat: ride.passenger_lat, lng: ride.passenger_lng };
  $('btn-nav').href = target.lat != null
    ? `https://www.google.com/maps/dir/?api=1&destination=${target.lat},${target.lng}` : '#';
  $('btn-advance').textContent = s.label;
  $('btn-advance').disabled = false;
  $('btn-cancel-ride').classList.toggle('pr-hidden', ride.status === 'in_progress');
  drawRideMarkers();
}

function drawRideMarkers() {
  clearRideMarkers();
  if (ride.passenger_lat != null) pickupMarker = L.marker([ride.passenger_lat, ride.passenger_lng], { icon: divIcon('pr-marker-me') }).addTo(map);
  if (ride.dest_lat != null) destMarker = L.marker([ride.dest_lat, ride.dest_lng], { icon: divIcon('pr-marker-dest', '', 16) }).addTo(map);
  const pts = [meMarker.getLatLng(), pickupMarker?.getLatLng(), ride.status === 'in_progress' ? destMarker?.getLatLng() : null].filter(Boolean);
  if (pts.length > 1) map.fitBounds(L.latLngBounds(pts), { paddingTopLeft: [40, 90], paddingBottomRight: [40, 420] });
}

function clearRideMarkers() {
  if (pickupMarker) { map.removeLayer(pickupMarker); pickupMarker = null; }
  if (destMarker)   { map.removeLayer(destMarker);   destMarker = null; }
}

function initRideActions() {
  $('btn-advance').addEventListener('click', async () => {
    if (!ride) return;
    const next = RIDE_STEPS[ride.status]?.next;
    if (next === 'completed' && !confirm(`Terminer la course et encaisser ${formatPrice(ride.final_price || ride.proposed_price)} ?`)) return;
    $('btn-advance').disabled = true;
    try {
      await advanceRide(ride.id, next);
      setRide(await getRide(ride.id));
    } catch (err) {
      toast(readableError(err));
      $('btn-advance').disabled = false;
    }
  });
  $('btn-cancel-ride').addEventListener('click', async () => {
    if (!ride || !confirm('Annuler la course ? Le passager sera prévenu.')) return;
    try { await advanceRide(ride.id, 'cancelled'); setRide(await getRide(ride.id)); }
    catch (err) { toast(readableError(err)); }
  });
}

function onCompleted(r) {
  toast(`Course terminée · ${formatPrice(r.final_price || r.proposed_price)}`, 4000);
  showRatingModal({
    title: 'Comment s\'est passée la course ?',
    subtitle: `Notez ${r.passenger_prenom || 'le passager'}`,
    rideId: r.id,
    fromRole: 'driver',
    toId: r.passenger_id,
  });
}

// ── Menu latéral et écrans ───────────────────────────────────
function initDrawer() {
  const drawer = setupDrawer();
  renderDrawerProfile();
  if (sessionStorage.getItem('pnr_admin') === 'authenticated') $('nav-admin').classList.remove('pr-hidden');

  $('drawer-profile').addEventListener('click', () => { drawer.close(); openProfile(); });
  document.querySelectorAll('[data-nav]').forEach(btn => btn.addEventListener('click', async () => {
    drawer.close();
    const nav = btn.dataset.nav;
    if (nav === 'subscription') openSubscription();
    if (nav === 'history')      openHistory();
    if (nav === 'profile')      openProfile();
    if (nav === 'admin')        window.location.href = 'admin.html';
    if (nav === 'logout')       logout();
  }));
  document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => {
    b.closest('.pr-screen').classList.add('pr-hidden');
  }));
  $('btn-subscribe').addEventListener('click', () => payment?.openModal());
  $('btn-passenger-mode').addEventListener('click', async () => {
    if (ride) { toast('Terminez d\'abord votre course.'); return; }
    if (online) await setOnline(false);
    window.location.href = 'passenger.html';
  });
  initProfilePhoto();
}

function renderDrawerProfile() {
  $('drawer-avatar').innerHTML = avatarHtml(driver.photo, driver.prenom);
  $('drawer-name').textContent = [driver.prenom, driver.nom].filter(Boolean).join(' ') || 'Chauffeur';
  $('drawer-rating').innerHTML = ratingHtml(driver.rating_avg, driver.rating_count);
}

async function openSubscription() {
  $('screen-subscription').classList.remove('pr-hidden');
  $('btn-subscribe').classList.add('pr-hidden');
  $('sub-hint').textContent = '';
  const [a, cfg] = await Promise.all([renderAccessCard($('sub-status')), getConfig()]);
  const prices = `accès journée ${formatPrice(cfg.tarif_journee || 500)} ou semaine ${formatPrice(cfg.tarif_semaine || 1000)}, par MTN Money ou Airtel Money`;

  if (a.status === 'gratuit') {
    // Lancement ou accès offert : rien à acheter
    $('sub-hint').textContent = a.row?.ref_paiement === 'LANCEMENT'
      ? `Pendant le lancement, PicknRide est gratuit pour les chauffeurs : aucune commission et aucun abonnement à payer. Ensuite : ${prices}.`
      : `Votre accès vous est offert. Ensuite : ${prices}.`;
  } else if (a.status === 'actif') {
    $('sub-hint').textContent = `Aucune commission sur vos courses. Pour renouveler : ${prices}.`;
  } else if (a.status === 'en_attente') {
    $('sub-hint').textContent = 'Votre paiement est en cours de vérification par l\'administrateur. Vous serez prévenu dès l\'activation.';
  } else {
    $('sub-hint').textContent = `Aucune commission sur vos courses : ${prices}, validé par l'administrateur.`;
    $('btn-subscribe').classList.remove('pr-hidden');
  }
}

async function openHistory() {
  $('screen-history').classList.remove('pr-hidden');
  $('history-list').innerHTML = '<li class="pr-list__empty">Chargement…</li>';
  $('history-summary').innerHTML = '';
  const rows = await getHistory(phone, 'driver', 50);
  const done = rows.filter(r => r.status === 'completed');
  const total = done.reduce((s, r) => s + (r.final_price || 0), 0);
  $('history-summary').innerHTML = `
    <div class="pr-person">
      <div class="pr-person__main">
        <div class="pr-person__name">${done.length} course${done.length > 1 ? 's' : ''} terminée${done.length > 1 ? 's' : ''}</div>
        <div class="pr-person__meta">sur les ${rows.length} dernières</div>
      </div>
      <div class="pr-person__price"><strong>${formatPrice(total)}</strong><span>encaissés</span></div>
    </div>`;
  const label = { completed: 'Terminée', cancelled: 'Annulée', expired: 'Expirée' };
  $('history-list').innerHTML = rows.length ? rows.map(r => `
    <li class="pr-list__item">
      <span class="pr-list__icon">${VEHICLE_ICON[r.vehicle_type] || ICONS.car}</span>
      <div style="flex:1;min-width:0">
        <div class="pr-list__title">${escapeHtml(r.dest_label || 'Course')}</div>
        <div class="pr-list__sub">${new Date(r.created_at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })} · ${label[r.status] || r.status}</div>
      </div>
      <strong>${r.final_price ? formatPrice(r.final_price) : ''}</strong>
    </li>`).join('') : '<li class="pr-list__empty">Aucune course pour le moment.</li>';
}

function openProfile() {
  $('screen-profile').classList.remove('pr-hidden');
  $('profile-avatar').innerHTML = avatarHtml(driver.photo, driver.prenom);
  $('profile-name').textContent = [driver.prenom, driver.nom].filter(Boolean).join(' ');
  $('profile-rating').innerHTML = ratingHtml(driver.rating_avg, driver.rating_count);
  $('profile-error').textContent = '';
  const v = [
    ['Véhicule', `${VEHICLE_LABEL[driver.type_vehicule] || ''} · ${[driver.marque, driver.modele].filter(Boolean).join(' ')}`],
    ['Couleur', driver.couleur],
    ['Plaque', driver.immatriculation],
    ['Climatisation', driver.climatisation ? 'Oui' : 'Non'],
    ['Téléphone', phone],
  ];
  $('profile-vehicle').innerHTML = v.map(([k, val]) => `
    <div class="pr-route__row" style="justify-content:space-between"><span class="pr-hint" style="margin:0">${k}</span><strong>${escapeHtml(val || '—')}</strong></div>`).join('');
}

function initProfilePhoto() {
  $('profile-avatar').addEventListener('click', () => $('profile-photo').click());
  $('profile-photo').addEventListener('change', async () => {
    const file = $('profile-photo').files[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) { $('profile-error').textContent = 'Image trop lourde (5 Mo max).'; return; }
    const ext = ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' })[file.type] || 'jpg';
    const path = `drivers/${phone}.${ext}`;
    const { error } = await supabase.storage.from('avatars').upload(path, file, { upsert: true, contentType: file.type });
    if (error) { $('profile-error').textContent = 'Envoi de la photo impossible.'; return; }
    const url = supabase.storage.from('avatars').getPublicUrl(path).data.publicUrl + '?v=' + Date.now();
    const { error: e2 } = await supabase.from('drivers').update({ photo: url }).eq('id', phone);
    if (e2) { $('profile-error').textContent = 'Enregistrement de la photo impossible.'; return; }
    driver.photo = url;
    $('profile-avatar').innerHTML = avatarHtml(url, driver.prenom);
    renderDrawerProfile();
    toast('Photo mise à jour');
  });
}

async function logout() {
  if (ride && !confirm('Une course est en cours. Se déconnecter quand même ?')) return;
  stopPolling();
  clearInterval(tickTimer);
  rideWatchers.forEach(stop => stop());
  if (gpsWatch != null) navigator.geolocation.clearWatch(gpsWatch);
  clearInterval(simTimer);
  if (online) await supabase.from('drivers').update({ disponible: false }).eq('id', phone);
  localStorage.removeItem('pnr_driver');
  sessionStorage.removeItem('pnr_admin');
  await supabase.auth.signOut().catch(() => {});
  window.location.replace('index.html');
}
