// ============================================================
//  geo.js — Recherche d'adresses et position GPS
//  Service : Photon (komoot, données OpenStreetMap), gratuit, sans clé.
//  Usage modéré : recherche après une courte pause de frappe,
//  et un seul appel « adresse de ce point » à la fois.
// ============================================================

const PHOTON = 'https://photon.komoot.io';

// Pointe-Noire : centre et zone de recherche privilégiée
export const PNR_CENTER = { lat: -4.7889, lng: 11.8653 };
const PNR_BBOX = '11.75,-4.90,12.05,-4.65'; // ouest,sud,est,nord

// La position est-elle dans la zone de Pointe-Noire (avec une marge) ?
export function isInPointeNoire(lat, lng) {
  return lat >= -4.97 && lat <= -4.58 && lng >= 11.70 && lng <= 12.10;
}

function labelFromFeature(f) {
  const p = f.properties || {};
  const main = p.name || [p.street, p.housenumber].filter(Boolean).join(' ') || p.district || p.city || 'Point sur la carte';
  const parts = [p.district || p.locality, p.city].filter(v => v && v !== main);
  return { title: main, subtitle: [...new Set(parts)].join(', ') };
}

// Recherche d'un lieu (quartier, rue, commerce…)
export async function searchPlaces(query, near = PNR_CENTER, signal) {
  const q = query.trim();
  if (q.length < 2) return [];
  const url = `${PHOTON}/api/?q=${encodeURIComponent(q)}&lat=${near.lat}&lon=${near.lng}`
            + `&bbox=${PNR_BBOX}&limit=8&lang=fr`;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error('Recherche indisponible');
  const data = await res.json();
  return (data.features || []).map(f => {
    const [lng, lat] = f.geometry.coordinates;
    return { lat, lng, ...labelFromFeature(f) };
  });
}

// Nom lisible d'un point (repli : coordonnées)
export async function reverseGeocode(lat, lng) {
  try {
    const res = await fetch(`${PHOTON}/reverse?lat=${lat}&lon=${lng}&lang=fr&limit=1`);
    if (!res.ok) throw new Error();
    const data = await res.json();
    const f = data.features?.[0];
    if (!f) throw new Error();
    const { title, subtitle } = labelFromFeature(f);
    return subtitle ? `${title}, ${subtitle}` : title;
  } catch {
    return `Point ${lat.toFixed(4)}, ${lng.toFixed(4)}`;
  }
}

// Position actuelle (une fois)
export function getPosition(timeout = 12000) {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('GPS indisponible'));
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy }),
      (err) => reject(err),
      { enableHighAccuracy: true, timeout, maximumAge: 15000 }
    );
  });
}

// Distance à vol d'oiseau (km)
export function distanceKm(a, b) {
  const R = 6371, toRad = (d) => d * Math.PI / 180;
  const dLat = toRad(b.lat - a.lat), dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// Distance routière estimée (même règle que le serveur : × 1,3)
export function roadKm(a, b) {
  return distanceKm(a, b) * 1.3;
}

// Temps de trajet estimé en ville (≈ 22 km/h en moyenne)
export function etaMinutes(km) {
  return Math.max(1, Math.round(km / 22 * 60));
}

// Destinations récentes : quartier + repère (sur l'appareil uniquement)
const RECENT_KEY = 'pnr_recent_places_v2';
export function getRecentPlaces() {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); } catch { return []; }
}
export function addRecentPlace(place) {
  const same = p => p.quartier === place.quartier && (p.repere || '') === (place.repere || '');
  const list = getRecentPlaces().filter(p => !same(p));
  list.unshift({ lat: place.lat, lng: place.lng, quartier: place.quartier, repere: place.repere || '', pinned: !!place.pinned });
  localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 6)));
}
