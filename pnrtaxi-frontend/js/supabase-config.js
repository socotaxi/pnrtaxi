// ============================================================
//  SUPABASE CONFIGURATION — PicknRide
// ============================================================
//  URL et clé publique (publishable) du projet :
//  Supabase → Project Settings → API Keys.
//  Ne JAMAIS mettre ici la clé « secret » / « service_role ».
// ============================================================

import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';

export const SUPABASE_URL      = 'https://izpqlngempkinlrzxclc.supabase.co';
export const SUPABASE_ANON_KEY = 'sb_publishable_-iYbj9Vfvn-YbsYbe0Hi0A_BdbS4Vsp';

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

// ── Comptes par téléphone ────────────────────────────────────
//  Supabase Auth identifie les comptes par e-mail : chaque numéro
//  reçoit une adresse technique (aucun e-mail n'est jamais envoyé).
//  +242061234567  →  242061234567@tel.picknride.app
//  Le domaine doit rester identique à celui du script SQL.
export const PHONE_EMAIL_DOMAIN = 'tel.picknride.app';

export function phoneToEmail(telephone) {
  return String(telephone).replace(/\D/g, '') + '@' + PHONE_EMAIL_DOMAIN;
}

export function emailToPhone(email) {
  if (!email || !email.endsWith('@' + PHONE_EMAIL_DOMAIN)) return null;
  return '+' + email.split('@')[0];
}

// Téléphone du compte connecté, ou null
export async function getCurrentPhone() {
  const { data } = await supabase.auth.getSession();
  return emailToPhone(data?.session?.user?.email);
}

// Le compte connecté est-il administrateur ? (vérifié par la base)
export async function checkIsAdmin() {
  const { data, error } = await supabase.rpc('is_admin');
  return !error && data === true;
}

// Traduit les erreurs Supabase Auth en messages lisibles
export function authErrorMessage(error) {
  const msg = (error?.message || '').toLowerCase();
  if (msg.includes('invalid login credentials')) return 'Mot de passe incorrect. Réessayez.';
  if (msg.includes('already registered'))        return 'Ce numéro a déjà un compte. Connectez-vous.';
  if (msg.includes('rate limit') || error?.status === 429) return 'Trop de tentatives. Attendez quelques minutes.';
  if (msg.includes('password'))                  return 'Mot de passe trop faible (8 caractères minimum).';
  if (msg.includes('fetch') || msg.includes('network')) return 'Pas de connexion internet. Réessayez.';
  return 'Erreur de connexion. Réessayez.';
}
