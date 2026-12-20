// ============================================================
//  passenger-app.js — PicknRide passager (façon InDrive)
//  Accueil « Où et pour combien ? » → prix proposé → offres des
//  chauffeurs → choix → suivi de la course → notation.
// ============================================================

import { supabase } from './supabase-config.js';
import { loadPassengerSession, clearSession } from './auth.js';
import { showRatingModal } from './ratings.js';
import {
  PNR_CENTER, getPosition, isInPointeNoire, roadKm, distanceKm, etaMinutes,
  getRecentPlaces, addRecentPlace,
} from './geo.js';
import { findQuartier, nearestQuartier, quartierOptionsHtml } from './quartiers.js';
import {
  suggestPrice, createRideRequest, raisePrice, acceptOffer, expireRequest,
  getMyActiveRide, getRide, getOffers, getHistory, advanceRide, watch, readableError,
} from './rides-api.js';
import {
  escapeHtml, avatarHtml, formatPrice, formatKm, ratingHtml, waLink, toast, beep,
  setupDrawer, ICONS, VEHICLE_LABEL, VEHICLE_ICON,
} from './ui.js';

// ── État ─────────────────────────────────────────────────────
let me = null;                 // profil passager
let map = null;
let meMarker = null, destMarker = null, driverMarker = null, routeLine = null;
const nearbyMarkers = new Map();

let vehicleType = 'car';
let pickup = null;             // { lat, lng, quartier, auto, pinned }
let dest   = null;             // { lat, lng, quartier, pinned }
let minPrice = 0;
let ride = null;               // course active
let pickTarget = null;         // 'pickup' | 'dest'
let stopWatchers = [];
let pollTimer = null, tickTimer = null;
let knownOffers = new Set();

const $ = (id) => document.getElementById(id);

// ── Démarrage ────────────────────────────────────────────────
(async function start() {
  me = await loadPassengerSession().catch(() => null);
  if (!me) { window.location.replace('login.html'); return; }

  injectIcons();
  initMap();
  initDrawer();
  initHome();
  initForm();
  initPick();
  initSearching();
  initRide();

  locateMe(true);
  loadNearbyDrivers();
  setInterval(loadNearbyDrivers, 20000);

  // Reprendre une course en cours (rechargement de la page)
  const active = await getMyActiveRide(me.telephone, 'passenger');
  if (active) setRide(active);
  else showView('home');

  $('loader').remove();
})();

function injectIcons() {
  $('btn-menu').innerHTML   = ICONS.menu;
  $('btn-locate').innerHTML = ICONS.locate;
  $('btn-where').innerHTML  = ICONS.search + '<span>Où et pour combien ?</span>';
  $('btn-form-back').innerHTML = ICONS.back;
  document.querySelectorAll('[data-close]').forEach(b => { b.innerHTML = ICONS.back; });
  document.querySelectorAll('[data-icon]').forEach(el => { el.outerHTML = ICONS[el.dataset.icon]; });
}

// ── Vues du panneau du bas ───────────────────────────────────
function showView(name) {
  document.querySelectorAll('#sheet [data-view]').forEach(v => v.classList.toggle('pr-hidden', v.dataset.view !== name));
  $('sheet').classList.toggle('pr-sheet--full', name === 'form');
  $('center-pin').classList.toggle('pr-hidden', name !== 'pick');
  $('btn-menu').classList.toggle('pr-hidden', name === 'form' || name === 'pick');
  positionLocateButton();
}

function positionLocateButton() {
  requestAnimationFrame(() => {
    const h = $('sheet').getBoundingClientRect().height;
    $('btn-locate').style.bottom = `${Math.round(h) + 14}px`;
    $('btn-locate').classList.toggle('pr-hidden', $('sheet').classList.contains('pr-sheet--full'));
  });
}

// ── Carte ────────────────────────────────────────────────────
function initMap() {
  map = L.map('map', { zoomControl: false, attributionControl: true })
    .setView([PNR_CENTER.lat, PNR_CENTER.lng], 14);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '© OpenStreetMap',
  }).addTo(map);
  $('btn-locate').addEventListener('click', () => locateMe(true));
  window.addEventListener('resize', positionLocateButton);
}

const divIcon = (cls, html = '', size = 18) =>
  L.divIcon({ className: '', html: `<div class="${cls}">${html}</div>`, iconSize: [size, size], iconAnchor: [size / 2, size / 2] });

let outsideWarned = false;

async function locateMe(center) {
  try {
    const pos = await getPosition();
    // Hors de Pointe-Noire (ex. test depuis l'étranger) : on n'utilise pas le GPS
    if (!isInPointeNoire(pos.lat, pos.lng)) {
      if (!outsideWarned || center) toast('Vous êtes hors de Pointe-Noire : choisissez votre quartier de départ dans le formulaire.', 5000);
      outsideWarned = true;
      if (center) map.setView([PNR_CENTER.lat, PNR_CENTER.lng], 14);
      return;
    }
    if (!meMarker) meMarker = L.marker([pos.lat, pos.lng], { icon: divIcon('pr-marker-me') }).addTo(map);
    else meMarker.setLatLng([pos.lat, pos.lng]);
    if (center) map.setView([pos.lat, pos.lng], 16);
    if (!pickup || pickup.auto) {
      const q = nearestQuartier(pos.lat, pos.lng);
      pickup = { lat: pos.lat, lng: pos.lng, quartier: q.name, auto: true, pinned: true };
      setSelect('pickup-quartier', q.name);
      if (dest) { refreshPrice(false); }
    }
  } catch {
    if (center) toast('Activez la localisation pour définir votre point de départ.');
  }
}

// Chauffeurs disponibles autour (affichage sur la carte)
async function loadNearbyDrivers() {
  const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const { data } = await supabase.from('drivers')
    .select('id, lat, lng, type_vehicule')
    .eq('disponible', true)
    .gt('last_seen', since)
    .not('lat', 'is', null);
  const seen = new Set();
  (data || []).forEach(d => {
    if (ride && ride.driver_id === d.id) return;
    seen.add(d.id);
    const icon = divIcon('pr-marker-vehicle', VEHICLE_ICON[d.type_vehicule] || ICONS.car, 34);
    if (nearbyMarkers.has(d.id)) nearbyMarkers.get(d.id).setLatLng([d.lat, d.lng]);
    else nearbyMarkers.set(d.id, L.marker([d.lat, d.lng], { icon, interactive: false }).addTo(map));
  });
  for (const [id, m] of nearbyMarkers) {
    if (!seen.has(id)) { map.removeLayer(m); nearbyMarkers.delete(id); }
  }
}

// ── Accueil ──────────────────────────────────────────────────
function initHome() {
  $('vehicle-tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-vehicle]');
    if (!btn) return;
    vehicleType = btn.dataset.vehicle;
    document.querySelectorAll('#vehicle-tabs .pr-tab').forEach(t => t.classList.toggle('is-active', t === btn));
  });
  $('btn-where').addEventListener('click', () => openForm());
  renderRecent();
}

function renderRecent() {
  const list = getRecentPlaces().filter(p => p.quartier);
  $('recent-list').innerHTML = list.slice(0, 3).map((p, i) => `
    <li class="pr-list__item" data-recent="${i}">
      <span class="pr-list__icon">${ICONS.clock}</span>
      <div><div class="pr-list__title">${escapeHtml(p.quartier)}</div>
      ${p.repere ? `<div class="pr-list__sub">${escapeHtml(p.repere)}</div>` : ''}</div>
    </li>`).join('');
  $('recent-list').querySelectorAll('[data-recent]').forEach(li => {
    li.addEventListener('click', () => {
      const p = list[Number(li.dataset.recent)];
      openForm();
      $('dest-repere').value = p.repere || '';
      setDest({ lat: p.lat, lng: p.lng, quartier: p.quartier, pinned: !!p.pinned });
    });
  });
}

// Libellé envoyé aux chauffeurs : « Quartier — repère »
const placeLabel = (quartier, repere) => [quartier, repere.trim()].filter(Boolean).join(' — ');

function setSelect(id, value) {
  $(id).value = value || '';
  $(id).classList.toggle('is-empty', !value);
}

// ── Formulaire : quartier + repère, puis prix ────────────────
function initForm() {
  $('pickup-quartier').innerHTML = quartierOptionsHtml('Quartier de départ');
  $('dest-quartier').innerHTML = quartierOptionsHtml('Quartier d\'arrivée');
  setSelect('pickup-quartier', '');
  setSelect('dest-quartier', '');

  $('btn-form-back').addEventListener('click', () => { showView('home'); clearDestPreview(); });
  $('btn-pickup-map').addEventListener('click', () => startPick('pickup'));
  $('btn-dest-map').addEventListener('click', () => startPick('dest'));

  $('pickup-quartier').addEventListener('change', async () => {
    const q = findQuartier($('pickup-quartier').value);
    setSelect('pickup-quartier', q?.name);
    if (!q) { pickup = null; validatePrice(); return; }
    pickup = { lat: q.lat, lng: q.lng, quartier: q.name, auto: false, pinned: false };
    if (dest) { await refreshPrice(true); drawRoutePreview(); }
  });
  $('dest-quartier').addEventListener('change', async () => {
    const q = findQuartier($('dest-quartier').value);
    if (!q) { dest = null; setSelect('dest-quartier', ''); $('price-block').classList.add('pr-hidden'); clearDestPreview(); return; }
    await setDest({ lat: q.lat, lng: q.lng, quartier: q.name, pinned: false });
    $('dest-repere').focus();
  });

  $('btn-price-minus').addEventListener('click', () => stepPrice(-100));
  $('btn-price-plus').addEventListener('click', () => stepPrice(100));
  $('price-input').addEventListener('input', validatePrice);
  $('btn-find').addEventListener('click', submitRequest);
}

function openForm() {
  $('form-title').textContent = `Où et pour combien ? · ${VEHICLE_LABEL[vehicleType]}`;
  $('form-error').textContent = '';
  showView('form');
}

async function setDest(place) {
  dest = { lat: place.lat, lng: place.lng, quartier: place.quartier, pinned: !!place.pinned };
  setSelect('dest-quartier', dest.quartier);
  await refreshPrice(true);
  drawRoutePreview();
}

async function refreshPrice(resetValue) {
  if (!pickup || !dest) { $('price-block').classList.add('pr-hidden'); validatePrice(); return; }
  const km = Math.max(0.5, roadKm(pickup, dest));
  const { price, min } = await suggestPrice(vehicleType, km);
  minPrice = min;
  if (resetValue || !$('price-input').value) $('price-input').value = price;
  const approx = pickup.pinned && dest.pinned ? '' : ' (estimation par quartier)';
  $('price-hint').innerHTML = `≈ ${formatKm(km)} · ${etaMinutes(km)} min${approx} · Prix conseillé : <strong>${formatPrice(price)}</strong>`;
  $('price-block').classList.remove('pr-hidden');
  validatePrice();
}

function stepPrice(delta) {
  const v = Math.max(0, (parseInt($('price-input').value, 10) || 0) + delta);
  $('price-input').value = v;
  validatePrice();
}

function validatePrice() {
  const v = parseInt($('price-input').value, 10) || 0;
  const ok = v >= minPrice;
  $('form-error').textContent = ok || !dest ? '' : `Le prix minimum est de ${formatPrice(minPrice)}.`;
  $('btn-find').disabled = !ok || !pickup || !dest;
  return ok;
}

function drawRoutePreview() {
  clearDestPreview();
  if (!pickup || !dest) return;
  destMarker = L.marker([dest.lat, dest.lng], { icon: divIcon('pr-marker-dest', '', 16) }).addTo(map);
  routeLine = L.polyline([[pickup.lat, pickup.lng], [dest.lat, dest.lng]], {
    color: '#1A9BC5', weight: 4, dashArray: '8 8', opacity: 0.9,
  }).addTo(map);
  map.fitBounds(routeLine.getBounds(), { paddingTopLeft: [40, 80], paddingBottomRight: [40, 380] });
}

function clearDestPreview() {
  if (destMarker) { map.removeLayer(destMarker); destMarker = null; }
  if (routeLine)  { map.removeLayer(routeLine);  routeLine = null; }
}

async function submitRequest() {
  if (!validatePrice()) return;
  const btn = $('btn-find');
  btn.disabled = true;
  btn.textContent = 'Envoi…';
  const pickupRepere = $('pickup-repere').value;
  const destRepere = $('dest-repere').value;
  try {
    const created = await createRideRequest({
      vehicleType,
      pickup: { lat: pickup.lat, lng: pickup.lng, label: placeLabel(pickup.quartier, pickupRepere) },
      dest:   { lat: dest.lat,   lng: dest.lng,   label: placeLabel(dest.quartier, destRepere) },
      price: parseInt($('price-input').value, 10),
      comment: $('comment-input').value.trim(),
    });
    addRecentPlace({ lat: dest.lat, lng: dest.lng, quartier: dest.quartier, repere: destRepere.trim(), pinned: dest.pinned });
    renderRecent();
    setRide(created);
  } catch (err) {
    $('form-error').textContent = readableError(err);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Trouver un chauffeur';
  }
}

// ── Choix facultatif du point exact sur la carte ─────────────
function initPick() {
  $('btn-pick-cancel').addEventListener('click', () => { showView('form'); drawRoutePreview(); });
  $('btn-pick-ok').addEventListener('click', async () => {
    const c = map.getCenter();
    const q = nearestQuartier(c.lat, c.lng);
    showView('form');
    if (pickTarget === 'pickup') {
      pickup = { lat: c.lat, lng: c.lng, quartier: q.name, auto: false, pinned: true };
      setSelect('pickup-quartier', q.name);
      if (dest) { await refreshPrice(true); drawRoutePreview(); } else validatePrice();
    } else {
      await setDest({ lat: c.lat, lng: c.lng, quartier: q.name, pinned: true });
    }
  });
  map.on('move', () => {
    if ($('center-pin').classList.contains('pr-hidden')) return;
    const c = map.getCenter();
    $('pick-label').textContent = `Quartier : ${nearestQuartier(c.lat, c.lng).name}`;
  });
}

function startPick(target) {
  pickTarget = target;
  $('pick-title').textContent = target === 'pickup' ? 'Point de départ exact' : 'Point d\'arrivée exact';
  $('pick-dot').className = 'pr-field__dot' + (target === 'dest' ? ' pr-field__dot--dest' : '');
  clearDestPreview();
  const start = target === 'pickup' ? pickup : dest;
  if (start) map.setView([start.lat, start.lng], 17);
  showView('pick');
  map.fire('move');
}

// ── Recherche de chauffeurs et offres ────────────────────────
function initSearching() {
  document.querySelectorAll('[data-raise]').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (!ride) return;
      try {
        const updated = await raisePrice(ride.id, ride.proposed_price + Number(btn.dataset.raise));
        ride = { ...ride, ...updated };
        renderSearching();
        toast(`Nouveau prix : ${formatPrice(ride.proposed_price)}`);
      } catch (err) { toast(readableError(err)); }
    });
  });
  $('btn-cancel-search').addEventListener('click', async () => {
    if (!ride || !confirm('Annuler votre demande ?')) return;
    try { await advanceRide(ride.id, 'cancelled'); } catch (_) {}
    endRide();
  });
}

function renderSearching() {
  $('search-title').textContent = 'Recherche de chauffeurs…';
  $('search-sub').textContent =
    `${VEHICLE_LABEL[ride.vehicle_type]} · ${formatPrice(ride.proposed_price)} · ${ride.dest_label || ''}`;
}

async function refreshOffers() {
  if (!ride || ride.status !== 'searching') return;
  const offers = await getOffers(ride.id);
  const list = $('offers-list');
  if (!offers.length) {
    list.innerHTML = '';
    $('search-title').textContent = 'Recherche de chauffeurs…';
    return;
  }
  $('search-title').textContent = offers.length > 1 ? `${offers.length} offres reçues` : '1 offre reçue';
  let isNew = false;
  list.innerHTML = offers.map(o => {
    const d = o.drivers || {};
    const fresh = !knownOffers.has(o.id + o.price);
    if (fresh) { knownOffers.add(o.id + o.price); isNew = true; }
    const car = [d.marque, d.modele, d.couleur].filter(Boolean).join(' · ');
    const eta = o.eta_min ?? (d.lat ? etaMinutes(distanceKm(d, { lat: ride.passenger_lat, lng: ride.passenger_lng }) * 1.3) : null);
    return `
      <div class="pr-card ${fresh ? 'pr-offer-enter' : ''}" data-offer="${o.id}" data-expires="${o.expires_at}" data-created="${o.created_at}">
        <div class="pr-person">
          <div class="pr-avatar">${avatarHtml(d.photo, d.prenom)}</div>
          <div class="pr-person__main">
            <div class="pr-person__name">${escapeHtml(d.prenom || 'Chauffeur')} · ${ratingHtml(d.rating_avg, d.rating_count)}</div>
            <div class="pr-person__meta">${escapeHtml(car)}${d.climatisation ? ' · Climatisé' : ''}</div>
            ${eta != null ? `<div class="pr-person__meta">Arrive dans ~${eta} min</div>` : ''}
          </div>
          <div class="pr-person__price">
            <strong>${formatPrice(o.price)}</strong>
            ${o.price > ride.proposed_price ? '<span>contre-offre</span>' : '<span>votre prix</span>'}
          </div>
        </div>
        <div class="pr-btn-row">
          <button class="pr-btn pr-btn--ghost" data-decline="${o.id}">Refuser</button>
          <button class="pr-btn" data-accept="${o.id}">Accepter</button>
        </div>
        <div class="pr-timer"><div class="pr-timer__bar"></div></div>
      </div>`;
  }).join('');
  if (isNew) beep(1);
  tickTimers();

  list.querySelectorAll('[data-accept]').forEach(b => b.addEventListener('click', async () => {
    b.disabled = true; b.textContent = '…';
    try {
      const accepted = await acceptOffer(b.dataset.accept);
      setRide(await getRide(accepted.id) || accepted);
    } catch (err) {
      toast(readableError(err));
      refreshOffers();
    }
  }));
  list.querySelectorAll('[data-decline]').forEach(b => b.addEventListener('click', () => {
    b.closest('[data-offer]').remove();
  }));
}

function tickTimers() {
  const now = Date.now();
  document.querySelectorAll('[data-offer]').forEach(card => {
    const exp = new Date(card.dataset.expires).getTime();
    const start = new Date(card.dataset.created).getTime();
    const pct = Math.max(0, Math.min(100, (exp - now) / Math.max(1, exp - start) * 100));
    card.querySelector('.pr-timer__bar').style.width = pct + '%';
    if (exp <= now) card.remove();
  });
  if (ride?.status === 'searching' && !ride.expiring && ride.expires_at && new Date(ride.expires_at).getTime() <= now) {
    ride.expiring = true;
    expireRequest(ride.id).finally(() => {
      toast('Aucun chauffeur n\'a répondu. Essayez un prix plus élevé.', 4500);
      endRide();
    });
  }
}

// ── Course attribuée ─────────────────────────────────────────
function initRide() {
  $('btn-cancel-ride').addEventListener('click', async () => {
    if (!ride || !confirm('Annuler la course ?')) return;
    try { await advanceRide(ride.id, 'cancelled'); endRide(); }
    catch (err) { toast(readableError(err)); }
  });
}

const STATUS_TEXT = {
  accepted:    'Votre chauffeur arrive',
  arrived:     'Votre chauffeur est arrivé',
  in_progress: 'Course en cours',
};

function renderRide() {
  const d = ride.drivers || {};
  const step = { accepted: 1, arrived: 2, in_progress: 3 }[ride.status] || 1;
  $('ride-badge').textContent = STATUS_TEXT[ride.status] || '';
  $('ride-badge').className = 'pr-badge' + (ride.status === 'arrived' ? ' pr-badge--ok' : '');
  $('ride-steps').querySelectorAll('span').forEach((s, i) => s.classList.toggle('is-done', i < step));
  $('ride-driver').innerHTML = `
    <div class="pr-avatar">${avatarHtml(d.photo, d.prenom)}</div>
    <div class="pr-person__main">
      <div class="pr-person__name">${escapeHtml([d.prenom, d.nom].filter(Boolean).join(' ') || 'Chauffeur')}</div>
      <div class="pr-person__meta">${ratingHtml(d.rating_avg, d.rating_count)}</div>
      <div class="pr-person__meta">${escapeHtml([d.marque, d.modele, d.couleur].filter(Boolean).join(' · '))}</div>
      <div class="pr-person__meta"><strong style="color:var(--pr-text)">${escapeHtml(d.immatriculation || '')}</strong></div>
    </div>
    <div class="pr-person__price"><strong>${formatPrice(ride.final_price || ride.proposed_price)}</strong><span>à payer</span></div>`;
  $('ride-route').innerHTML = `
    <div class="pr-route__row"><span class="pr-field__dot"></span><div>${escapeHtml(ride.pickup_label || 'Départ')}</div></div>
    <div class="pr-route__row"><span class="pr-field__dot pr-field__dot--dest"></span><div>${escapeHtml(ride.dest_label || 'Destination')}</div></div>`;
  $('btn-call').href = `tel:${d.telephone || ride.driver_id}`;
  $('btn-wa').href = waLink(d.telephone || ride.driver_id, 'Bonjour, je suis votre passager PicknRide.');
  $('btn-cancel-ride').classList.toggle('pr-hidden', ride.status === 'in_progress');
  showDriverOnMap(d);
}

function showDriverOnMap(d) {
  if (!d?.lat) return;
  const icon = divIcon('pr-marker-vehicle', VEHICLE_ICON[d.type_vehicule] || ICONS.car, 34);
  if (!driverMarker) driverMarker = L.marker([d.lat, d.lng], { icon }).addTo(map);
  else driverMarker.setLatLng([d.lat, d.lng]);
  if (nearbyMarkers.has(d.id)) { map.removeLayer(nearbyMarkers.get(d.id)); nearbyMarkers.delete(d.id); }
}

// ── Cycle de vie de la course ────────────────────────────────
function setRide(r) {
  const previous = ride?.status;
  ride = r;
  stopRideWatch();

  if (!r || ['completed', 'cancelled', 'expired', 'rejected'].includes(r.status)) {
    if (r?.status === 'completed') askRating(r);
    else if (r?.status === 'cancelled' && r.cancelled_by === 'driver') toast('Le chauffeur a annulé la course.', 4500);
    endRide(true);
    return;
  }

  if (r.status === 'searching') {
    knownOffers = new Set();
    $('offers-list').innerHTML = '';
    renderSearching();
    showView('searching');
    refreshOffers();
    stopWatchers.push(watch('offers', 'ride_offers', `ride_id=eq.${r.id}`, refreshOffers));
  } else {
    if (previous === 'searching' || previous == null) beep(1);
    if (r.status === 'arrived' && previous && previous !== 'arrived') { beep(3); toast('Votre chauffeur est arrivé !', 4000); }
    renderRide();
    showView('ride');
    if (r.driver_id) {
      stopWatchers.push(watch('drv', 'drivers', `id=eq.${r.driver_id}`, ({ new: d }) => {
        if (d && ride) { ride.drivers = { ...(ride.drivers || {}), ...d }; showDriverOnMap(ride.drivers); }
      }));
    }
  }

  // Suivi de la course (temps réel + vérification régulière en secours)
  stopWatchers.push(watch('ride', 'rides', `id=eq.${r.id}`, onRideChange));
  pollTimer = setInterval(async () => {
    if (!ride) return;
    const fresh = await getRide(ride.id);
    if (fresh && fresh.status !== ride.status) setRide(fresh);
    else if (fresh && ride.status === 'searching') refreshOffers();
  }, 6000);
  tickTimer = setInterval(tickTimers, 1000);
}

async function onRideChange({ new: n }) {
  if (!n || !ride || n.id !== ride.id) return;
  if (n.status !== ride.status) setRide(await getRide(n.id) || n);
  else if (n.proposed_price !== ride.proposed_price) { ride = { ...ride, ...n }; renderSearching(); }
}

function stopRideWatch() {
  stopWatchers.forEach(stop => stop());
  stopWatchers = [];
  clearInterval(pollTimer); clearInterval(tickTimer);
}

function endRide(keepRating) {
  stopRideWatch();
  ride = null;
  if (driverMarker) { map.removeLayer(driverMarker); driverMarker = null; }
  clearDestPreview();
  dest = null;
  setSelect('dest-quartier', '');
  $('dest-repere').value = '';
  $('comment-input').value = '';
  $('price-input').value = '';
  $('price-block').classList.add('pr-hidden');
  showView('home');
  if (!keepRating) locateMe(false);
}

function askRating(r) {
  const d = r.drivers || {};
  showRatingModal({
    title: 'Comment s\'est passée votre course ?',
    subtitle: `Notez ${d.prenom || 'votre chauffeur'}`,
    rideId: r.id,
    fromRole: 'passenger',
    toId: r.driver_id,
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
    if (nav === 'history') openHistory();
    if (nav === 'profile') openProfile();
    if (nav === 'safety')  $('screen-safety').classList.remove('pr-hidden');
    if (nav === 'admin')   window.location.href = 'admin.html';
    if (nav === 'logout') {
      await clearSession();
      window.location.replace('index.html');
    }
  }));
  document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => {
    b.closest('.pr-screen').classList.add('pr-hidden');
  }));

  $('btn-driver-mode').addEventListener('click', async () => {
    const { data } = await supabase.from('drivers').select('id').eq('id', me.telephone).maybeSingle();
    window.location.href = data ? 'driver.html' : 'driver-vehicle.html';
  });
}

function renderDrawerProfile() {
  $('drawer-avatar').innerHTML = avatarHtml(me.avatar_url, me.prenom);
  $('drawer-name').textContent = me.prenom || 'Passager';
  supabase.from('passengers').select('rating_avg, rating_count').eq('telephone', me.telephone).maybeSingle()
    .then(({ data }) => { $('drawer-rating').innerHTML = ratingHtml(data?.rating_avg, data?.rating_count); });
}

async function openHistory() {
  $('screen-history').classList.remove('pr-hidden');
  $('history-list').innerHTML = '<li class="pr-list__empty">Chargement…</li>';
  const rows = await getHistory(me.telephone, 'passenger');
  const label = { completed: 'Terminée', cancelled: 'Annulée', expired: 'Sans réponse' };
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
  $('profile-avatar').innerHTML = avatarHtml(me.avatar_url, me.prenom);
  $('pf-prenom').value = me.prenom || '';
  $('pf-nom').value = me.nom || '';
  $('pf-quartier').value = me.quartier || '';
  $('pf-ville').value = me.ville || '';
  $('pf-tel').value = me.telephone;
  $('profile-error').textContent = '';
}

(function initProfileForm() {
  $('profile-avatar').addEventListener('click', () => $('profile-photo').click());
  $('profile-photo').addEventListener('change', async () => {
    const file = $('profile-photo').files[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) { $('profile-error').textContent = 'Image trop lourde (5 Mo max).'; return; }
    const ext = ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' })[file.type] || 'jpg';
    const path = `passengers/${me.telephone}.${ext}`;
    const { error } = await supabase.storage.from('avatars').upload(path, file, { upsert: true, contentType: file.type });
    if (error) { $('profile-error').textContent = 'Envoi de la photo impossible.'; return; }
    const url = supabase.storage.from('avatars').getPublicUrl(path).data.publicUrl + '?v=' + Date.now();
    await supabase.from('passengers').update({ avatar_url: url }).eq('telephone', me.telephone);
    me.avatar_url = url;
    $('profile-avatar').innerHTML = avatarHtml(url, me.prenom);
    renderDrawerProfile();
    toast('Photo mise à jour');
  });
  $('btn-profile-save').addEventListener('click', async () => {
    const update = {
      prenom: $('pf-prenom').value.trim(), nom: $('pf-nom').value.trim(),
      quartier: $('pf-quartier').value.trim(), ville: $('pf-ville').value.trim(),
    };
    if (update.prenom.length < 2) { $('profile-error').textContent = 'Prénom trop court.'; return; }
    const { error } = await supabase.from('passengers').update(update).eq('telephone', me.telephone);
    if (error) { $('profile-error').textContent = 'Enregistrement impossible.'; return; }
    Object.assign(me, update);
    localStorage.setItem('pnr_passenger', JSON.stringify(me));
    renderDrawerProfile();
    $('screen-profile').classList.add('pr-hidden');
    toast('Profil enregistré');
  });
})();
