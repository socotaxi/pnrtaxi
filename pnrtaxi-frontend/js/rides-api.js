// ============================================================
//  rides-api.js — Courses façon InDrive (demande, offres, suivi)
//  Toutes les écritures passent par les fonctions du serveur
//  (migration 002) : le navigateur ne modifie jamais une course
//  directement.
// ============================================================

import { supabase } from './supabase-config.js';

const ACTIVE = ['searching', 'accepted', 'arrived', 'in_progress'];

function unwrap({ data, error }) {
  if (error) throw new Error(readableError(error));
  return data;
}

// Messages d'erreur du serveur → texte lisible
export function readableError(error) {
  const msg = error?.message || String(error || '');
  if (msg.includes('PRIX_TROP_BAS')) {
    const min = msg.split(':')[1];
    return `Le prix minimum est de ${Number(min).toLocaleString('fr-FR')} FCFA.`;
  }
  if (msg.includes('OFFRE_EXPIREE'))        return 'Cette offre n\'est plus disponible.';
  if (msg.includes('DEMANDE_INDISPONIBLE')) return 'Cette demande n\'est plus disponible.';
  if (msg.includes('ACCES_REQUIS'))         return 'Votre accès a expiré. Renouvelez votre abonnement.';
  if (msg.toLowerCase().includes('fetch'))  return 'Pas de connexion internet.';
  return msg.replace(/^.*?ERROR:\s*/, '') || 'Une erreur est survenue.';
}

// ── Configuration (tarifs, délais) ───────────────────────────
let configCache = null;
export async function getConfig() {
  if (configCache) return configCache;
  const { data } = await supabase.from('app_config').select('cle, valeur');
  configCache = Object.fromEntries((data || []).map(r => [r.cle, r.valeur]));
  return configCache;
}

// Prix indicatif (même formule que le serveur)
export async function suggestPrice(vehicleType, km) {
  const c = await getConfig();
  const base = Number(c[`prix_base_${vehicleType}`] ?? (vehicleType === 'moto' ? 200 : 500));
  const perKm = Number(c[`prix_km_${vehicleType}`] ?? (vehicleType === 'moto' ? 100 : 250));
  const min = Number(c[`prix_min_${vehicleType}`] ?? (vehicleType === 'moto' ? 300 : 1000));
  return { price: Math.max(min, Math.ceil((base + perKm * km) / 50) * 50), min };
}

// ── Passager ─────────────────────────────────────────────────
export async function createRideRequest(r) {
  return unwrap(await supabase.rpc('create_ride_request', {
    p_vehicle_type: r.vehicleType,
    p_pickup_lat:   r.pickup.lat,
    p_pickup_lng:   r.pickup.lng,
    p_pickup_label: r.pickup.label,
    p_dest_lat:     r.dest.lat,
    p_dest_lng:     r.dest.lng,
    p_dest_label:   r.dest.label,
    p_price:        r.price,
    p_comment:      r.comment || null,
  }));
}

export async function raisePrice(rideId, price) {
  return unwrap(await supabase.rpc('raise_ride_price', { p_ride_id: rideId, p_price: price }));
}

export async function acceptOffer(offerId) {
  return unwrap(await supabase.rpc('accept_ride_offer', { p_offer_id: offerId }));
}

export async function expireRequest(rideId) {
  await supabase.rpc('expire_ride_request', { p_ride_id: rideId });
}

export async function getMyActiveRide(phone, role) {
  const col = role === 'driver' ? 'driver_id' : 'passenger_id';
  const { data } = await supabase.from('rides')
    .select('*, drivers(*)')
    .eq(col, phone)
    .in('status', role === 'driver' ? ACTIVE.slice(1) : ACTIVE)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  return data;
}

export async function getRide(rideId) {
  const { data } = await supabase.from('rides').select('*, drivers(*)').eq('id', rideId).maybeSingle();
  return data;
}

// Offres en attente pour une course (avec le profil des chauffeurs)
export async function getOffers(rideId) {
  const { data } = await supabase.from('ride_offers')
    .select('*, drivers(id, prenom, nom, photo, marque, modele, couleur, immatriculation, type_vehicule, climatisation, rating_avg, rating_count, lat, lng)')
    .eq('ride_id', rideId)
    .eq('status', 'pending')
    .gt('expires_at', new Date().toISOString())
    .order('price', { ascending: true });
  return data || [];
}

export async function getHistory(phone, role, limit = 30) {
  const col = role === 'driver' ? 'driver_id' : 'passenger_id';
  const { data } = await supabase.from('rides')
    .select('id, status, created_at, pickup_label, dest_label, final_price, proposed_price, vehicle_type, drivers(prenom, nom)')
    .eq(col, phone)
    .in('status', ['completed', 'cancelled', 'expired'])
    .order('created_at', { ascending: false })
    .limit(limit);
  return data || [];
}

// ── Chauffeur ────────────────────────────────────────────────
// Demandes en cours autour du chauffeur (sans le numéro du passager),
// avec l'offre éventuelle du chauffeur sur chacune
export async function getOpenRequests() {
  return unwrap(await supabase.rpc('get_open_requests')) || [];
}

export async function makeOffer(rideId, price, etaMin) {
  return unwrap(await supabase.rpc('make_ride_offer', { p_ride_id: rideId, p_price: price, p_eta_min: etaMin ?? null }));
}

export async function withdrawOffer(rideId) {
  return unwrap(await supabase.rpc('withdraw_ride_offer', { p_ride_id: rideId }));
}

// ── Les deux ─────────────────────────────────────────────────
export async function advanceRide(rideId, status) {
  return unwrap(await supabase.rpc('advance_ride', { p_ride_id: rideId, p_status: status }));
}

// Abonnement temps réel générique (renvoie une fonction d'arrêt)
export function watch(name, table, filter, onChange) {
  const channel = supabase
    .channel(`${name}-${Math.random().toString(36).slice(2, 8)}`)
    .on('postgres_changes', { event: '*', schema: 'public', table, ...(filter ? { filter } : {}) }, onChange)
    .subscribe();
  return () => supabase.removeChannel(channel);
}
