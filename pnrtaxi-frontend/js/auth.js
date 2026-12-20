// ============================================================
//  auth.js — Système d'authentification PicknRide
//  Flow téléphone : Numéro → lookup → mot de passe OU inscription
// ============================================================

import { supabase, phoneToEmail, getCurrentPhone, checkIsAdmin, authErrorMessage } from './supabase-config.js';

const SESSION_KEY    = 'pnr_passenger';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 jours

// ── Rate limiting côté client (filet de sécurité UI) ─────────
const RL_KEY      = 'pnr_login_attempts';
const RL_MAX      = 5;
const RL_WINDOW   = 5 * 60 * 1000; // 5 minutes

function getRlState() {
  try { return JSON.parse(localStorage.getItem(RL_KEY) || '{}'); } catch { return {}; }
}
function isRateLimited() {
  const s = getRlState();
  if (!s.until) return false;
  if (Date.now() < s.until) return s.until;
  localStorage.removeItem(RL_KEY);
  return false;
}
function recordLoginAttempt(success) {
  if (success) { localStorage.removeItem(RL_KEY); return; }
  const s = getRlState();
  const now = Date.now();
  const attempts = (s.attempts || []).filter(t => now - t < RL_WINDOW);
  attempts.push(now);
  if (attempts.length >= RL_MAX) {
    localStorage.setItem(RL_KEY, JSON.stringify({ until: now + RL_WINDOW, attempts: [] }));
  } else {
    localStorage.setItem(RL_KEY, JSON.stringify({ attempts }));
  }
}

// ── Session ──────────────────────────────────────────────────
//  La vraie session est gérée par Supabase Auth (jeton dans le
//  navigateur, renouvelé automatiquement). On garde en plus une
//  copie du profil dans localStorage pour l'affichage.
export function getSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

function saveSession(profile) {
  const session = {
    telephone:     profile.telephone,
    prenom:        profile.prenom,
    nom:           profile.nom ?? null,
    email:         profile.email ?? null,
    auth_provider: profile.auth_provider ?? null,
    avatar_url:    profile.avatar_url ?? null,
    quartier:      profile.quartier ?? null,
    ville:         profile.ville ?? null,
    expiresAt:     Date.now() + SESSION_TTL_MS,
  };
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  return session;
}

export async function clearSession() {
  localStorage.removeItem(SESSION_KEY);
  sessionStorage.removeItem('pnr_admin');
  await supabase.auth.signOut().catch(() => {});
}

// Marque la session admin (affichage du bouton Admin) si la base le confirme
async function markAdminIfNeeded() {
  if (await checkIsAdmin()) sessionStorage.setItem('pnr_admin', 'authenticated');
  else sessionStorage.removeItem('pnr_admin');
}

// ── Accès base ────────────────────────────────────────────────
async function getPhoneStatus(telephone) {
  const { data, error } = await supabase.rpc('phone_status', { p_telephone: telephone });
  if (error) throw error;
  return data || { compte: false, passager: false, chauffeur: false };
}

// Profil passager du compte connecté. S'il n'existe pas encore (compte
// créé côté chauffeur), il est créé à partir du profil chauffeur.
async function ensurePassengerProfile() {
  const phone = await getCurrentPhone();
  if (!phone) return null;

  let { data } = await supabase.from('passengers').select('*').eq('telephone', phone).maybeSingle();
  if (data) return data;

  const { data: drv } = await supabase.from('drivers').select('prenom, nom').eq('id', phone).maybeSingle();
  const { error } = await supabase.rpc('register_passenger', {
    p_prenom: drv?.prenom || '',
    p_nom:    drv?.nom    || '',
  });
  if (error) throw error;

  ({ data } = await supabase.from('passengers').select('*').eq('telephone', phone).maybeSingle());
  return data;
}

// Session passager pour les pages de l'application (sans écran de connexion) :
// renvoie le profil, ou null si personne n'est connecté.
export async function loadPassengerSession() {
  const { data } = await supabase.auth.getSession();
  if (!data?.session) return null;
  const profile = await ensurePassengerProfile();
  if (!profile) return null;
  await markAdminIfNeeded();
  return saveSession(profile);
}

async function registerPassenger(prenom, nom, quartier, ville) {
  const { error } = await supabase.rpc('register_passenger', {
    p_prenom:   prenom,
    p_nom:      nom,
    p_quartier: quartier,
    p_ville:    ville,
  });
  if (error) throw error;
}

// Création du compte Supabase Auth (téléphone + mot de passe)
async function createAccount(telephone, password) {
  const { data, error } = await supabase.auth.signUp({
    email: phoneToEmail(telephone),
    password,
  });
  if (error) throw new Error(authErrorMessage(error));
  if (!data.session) {
    // La confirmation par e-mail est encore activée dans Supabase
    throw new Error('Inscription impossible pour le moment (configuration du serveur). Contactez le support.');
  }
}

// ── Avatar upload ─────────────────────────────────────────────
const AVATAR_ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const AVATAR_MAX_SIZE_MB   = 5;

async function uploadAvatar(telephone, file, folder = 'passengers') {
  if (!file) return null;
  if (!AVATAR_ALLOWED_TYPES.includes(file.type)) {
    throw new Error('Format non supporté. Utilisez JPEG, PNG, WebP ou GIF.');
  }
  if (file.size > AVATAR_MAX_SIZE_MB * 1024 * 1024) {
    throw new Error(`Image trop lourde. Maximum ${AVATAR_MAX_SIZE_MB} Mo.`);
  }
  const extMap = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
  const ext  = extMap[file.type];
  const path = `${folder}/${telephone}.${ext}`;
  const { error } = await supabase.storage
    .from('avatars')
    .upload(path, file, { upsert: true, contentType: file.type });
  if (error) throw error;
  const { data } = supabase.storage.from('avatars').getPublicUrl(path);
  return data.publicUrl;
}

// ── Navigation entre écrans ───────────────────────────────────
function goTo(screenId) {
  document.querySelectorAll('.auth-screen').forEach(s => s.classList.remove('active'));
  requestAnimationFrame(() => document.getElementById(screenId).classList.add('active'));
}

// ── Helpers UI ────────────────────────────────────────────────
function setLoading(btn, loading, label) {
  btn.disabled = loading;
  btn.textContent = loading ? '…' : label;
}

function showAuthError(id, msg) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 5000);
}

// Bascule afficher / masquer un champ mot de passe
function bindTogglePassword(btnId, inputId, eyeId) {
  const btn   = document.getElementById(btnId);
  const input = document.getElementById(inputId);
  const eye   = document.getElementById(eyeId);
  if (!btn || !input) return;

  const eyeOpen = `<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>`;
  const eyeOff  = `<line x1="1"  y1="1"  x2="23" y2="23"/><path d="M10.58 10.58A2 2 0 0 0 14 12a2 2 0 0 1-2.83 2.83"/><path d="M9.9 4.24A9 9 0 0 1 12 4c7 0 11 8 11 8a18.06 18.06 0 0 1-5.19 5.19M6.53 6.53A18.33 18.33 0 0 0 1 12s4 8 11 8a9 9 0 0 0 4.76-1.37"/>`;

  btn.addEventListener('click', () => {
    const hidden = input.type === 'password';
    input.type   = hidden ? 'text' : 'password';
    if (eye) eye.innerHTML = hidden ? eyeOff : eyeOpen;
  });
}

// ── Validation numéro de téléphone ───────────────────────────
// Accepte les formats internationaux courants : +XXX suivi de 6 à 9 chiffres
function validatePhone(prefix, digits) {
  if (!/^\d{6,9}$/.test(digits)) return false;
  const full = '+' + prefix + digits;
  return /^\+\d{7,15}$/.test(full);
}

// ── Point d'entrée principal ──────────────────────────────────
export async function initAuth(onComplete) {
  // Session Supabase existante ?
  const { data: authData } = await supabase.auth.getSession();
  if (authData?.session) {
    try {
      const profile = await ensurePassengerProfile();
      if (profile) {
        await markAdminIfNeeded();
        onComplete(saveSession(profile));
        return;
      }
    } catch (_) { /* on retombe sur l'écran de connexion */ }
  }
  localStorage.removeItem(SESSION_KEY);

  document.getElementById('auth-overlay').classList.add('visible');

  // Bascule afficher/masquer (tous les champs PW)
  bindTogglePassword('btn-pw-toggle-login',   'pw-input',          'pw-eye-login');
  bindTogglePassword('btn-pw-toggle-signup',  'signup-pw-input',   'pw-eye-signup');
  bindTogglePassword('btn-pw-toggle-confirm', 'signup-pw-confirm', 'pw-eye-confirm');

  let currentPhone = '';

  // ════════════════════════════════════════════════════════════
  // ÉCRAN 1 — Numéro de téléphone
  // ════════════════════════════════════════════════════════════
  const btnSend      = document.getElementById('btn-send-otp');
  const phoneInput   = document.getElementById('auth-phone-input');
  const prefixSelect = document.getElementById('phone-prefix-select');

  phoneInput.addEventListener('input', () => {
    phoneInput.value = phoneInput.value.replace(/\D/g, '').slice(0, 9);
    btnSend.disabled = phoneInput.value.length < 6;
  });

  btnSend.addEventListener('click', async () => {
    const digits = phoneInput.value.trim();
    if (!validatePhone(prefixSelect.value, digits)) {
      showAuthError('phone-error', 'Numéro invalide. Vérifiez le format.');
      return;
    }

    currentPhone = '+' + prefixSelect.value + digits;
    setLoading(btnSend, true, 'Vérification…');

    try {
      const status = await getPhoneStatus(currentPhone);

      if (status.compte) {
        // Numéro connu → demander le mot de passe
        document.getElementById('pw-phone-display').textContent = currentPhone;
        goTo('screen-password');
        setTimeout(() => document.getElementById('pw-input').focus(), 350);
      } else {
        // Numéro inconnu → inscription
        goTo('screen-name');
        setTimeout(() => document.getElementById('prenom-input').focus(), 350);
      }
    } catch {
      showAuthError('phone-error', 'Erreur de connexion. Réessayez.');
    } finally {
      setLoading(btnSend, false, 'Continuer');
    }
  });

  // ════════════════════════════════════════════════════════════
  // ÉCRAN 1b — Mot de passe (connexion compte existant)
  // ════════════════════════════════════════════════════════════
  const pwInput  = document.getElementById('pw-input');
  const btnLogin = document.getElementById('btn-login-pw');

  // Retour à l'écran téléphone
  document.getElementById('btn-change-phone')?.addEventListener('click', () => {
    pwInput.value    = '';
    btnLogin.disabled = true;
    goTo('screen-phone');
  });

  pwInput?.addEventListener('input', () => {
    btnLogin.disabled = pwInput.value.length < 8;
  });

  btnLogin?.addEventListener('click', async () => {
    const password = pwInput.value;
    if (password.length < 8) return;

    // Vérification rate limiting côté client
    const blockedUntil = isRateLimited();
    if (blockedUntil) {
      const secs = Math.ceil((blockedUntil - Date.now()) / 1000);
      showAuthError('pw-error', `Trop de tentatives. Attendez ${secs} s.`);
      return;
    }

    setLoading(btnLogin, true, 'Connexion…');

    try {
      const { error } = await supabase.auth.signInWithPassword({
        email: phoneToEmail(currentPhone),
        password,
      });

      if (error) {
        recordLoginAttempt(false);
        showAuthError('pw-error', authErrorMessage(error));
        return;
      }

      recordLoginAttempt(true);
      const profile = await ensurePassengerProfile();
      if (!profile) throw new Error('Profil introuvable');
      await markAdminIfNeeded();

      document.getElementById('auth-overlay').classList.remove('visible');
      onComplete(saveSession(profile));
    } catch (err) {
      showAuthError('pw-error', 'Erreur de connexion. Réessayez.');
    } finally {
      setLoading(btnLogin, false, 'Se connecter');
    }
  });

  // ════════════════════════════════════════════════════════════
  // ÉCRAN 2 — Profil (nouveau passager)
  // ════════════════════════════════════════════════════════════
  const nomInput        = document.getElementById('nom-input');
  const prenomInput     = document.getElementById('prenom-input');
  const villeInput      = document.getElementById('ville-input');
  const quartierInput   = document.getElementById('quartier-input');
  const signupPwInput   = document.getElementById('signup-pw-input');
  const signupPwConfirm = document.getElementById('signup-pw-confirm');
  const btnStart        = document.getElementById('btn-save-name');

  // ── Sélecteur de rôle ──────────────────────────
  let selectedRole = 'passenger';
  const rolePassenger = document.getElementById('role-passenger');
  const roleDriver    = document.getElementById('role-driver');

  if (rolePassenger && roleDriver) {
    rolePassenger.addEventListener('click', () => {
      selectedRole = 'passenger';
      rolePassenger.classList.add('active');
      roleDriver.classList.remove('active');
      btnStart.textContent = 'Commencer 🚖';
    });
    roleDriver.addEventListener('click', () => {
      selectedRole = 'driver';
      roleDriver.classList.add('active');
      rolePassenger.classList.remove('active');
      btnStart.textContent = 'Continuer →';
    });
  }

  // ── Avatar ──────────────────────────────────────
  const avatarPicker   = document.getElementById('avatar-picker');
  const avatarFile     = document.getElementById('avatar-file');
  const avatarCamera   = document.getElementById('avatar-camera');
  const avatarPreview  = document.getElementById('avatar-preview');
  const avatarBackdrop = document.getElementById('avatar-menu-backdrop');
  let   selectedAvatar = null;

  if (avatarPicker && avatarBackdrop) {
    function applyAvatarFile(file) {
      if (!file) return;
      avatarBackdrop.classList.remove('open');
      selectedAvatar = file;
      avatarPreview.innerHTML = `<img src="${URL.createObjectURL(file)}" alt="aperçu" />`;
      avatarPicker.classList.add('has-photo');
    }

    avatarPicker.addEventListener('click', () => avatarBackdrop.classList.add('open'));
    document.getElementById('btn-pick-gallery').addEventListener('click', () => {
      avatarBackdrop.classList.remove('open'); avatarFile.click();
    });
    document.getElementById('btn-pick-camera').addEventListener('click', () => {
      avatarBackdrop.classList.remove('open'); avatarCamera.click();
    });
    document.getElementById('btn-pick-cancel').addEventListener('click', () => {
      avatarBackdrop.classList.remove('open');
    });
    avatarBackdrop.addEventListener('click', (e) => {
      if (e.target === avatarBackdrop) avatarBackdrop.classList.remove('open');
    });
    avatarFile.addEventListener('change',   () => applyAvatarFile(avatarFile.files[0]));
    avatarCamera.addEventListener('change', () => applyAvatarFile(avatarCamera.files[0]));
  }

  // ── Validation formulaire inscription ──────────
  function checkSignupReady() {
    const pw      = signupPwInput?.value   || '';
    const confirm = signupPwConfirm?.value || '';

    const namesOk = nomInput.value.trim().length >= 2
      && prenomInput.value.trim().length >= 2
      && (villeInput    ? villeInput.value.trim().length    >= 2 : false)
      && (quartierInput ? quartierInput.value.trim().length >= 2 : false);

    const pwOk = pw.length >= 8 && pw === confirm;

    btnStart.disabled = !(namesOk && pwOk);

    // Hint longueur
    const hint = document.getElementById('pw-length-hint');
    if (hint && pw.length > 0) {
      if (pw.length >= 8) {
        hint.className = 'pw-hint ok';
        hint.textContent = '✓ Longueur suffisante';
      } else {
        hint.className = 'pw-hint error';
        hint.textContent = '🔒 Minimum 8 caractères (' + pw.length + '/8)';
      }
    } else if (hint) {
      hint.className = 'pw-hint';
      hint.textContent = '🔒 Minimum 8 caractères';
    }

    // Indicateur visuel si les mots de passe ne correspondent pas
    if (signupPwConfirm && confirm.length > 0 && pw !== confirm) {
      signupPwConfirm.style.borderColor = 'var(--red, #ef4444)';
    } else if (signupPwConfirm) {
      signupPwConfirm.style.borderColor = '';
    }
  }

  nomInput.addEventListener('input',           checkSignupReady);
  prenomInput.addEventListener('input',        checkSignupReady);
  villeInput?.addEventListener('input',        checkSignupReady);
  quartierInput?.addEventListener('input',     checkSignupReady);
  signupPwInput?.addEventListener('input',     checkSignupReady);
  signupPwConfirm?.addEventListener('input',   checkSignupReady);

  btnStart.addEventListener('click', async () => {
    const nom      = nomInput.value.trim();
    const prenom   = prenomInput.value.trim();
    const ville    = villeInput?.value.trim()    || '';
    const quartier = quartierInput?.value.trim() || '';
    const password = signupPwInput?.value        || '';

    if (nom.length < 2 || prenom.length < 2) return;
    if (password.length < 8) {
      showAuthError('name-error', 'Le mot de passe doit faire au moins 8 caractères.');
      return;
    }
    if (password !== (signupPwConfirm?.value || '')) {
      showAuthError('name-error', 'Les mots de passe ne correspondent pas.');
      return;
    }

    setLoading(btnStart, true, 'Inscription…');

    try {
      // 1. Création du compte (téléphone + mot de passe)
      await createAccount(currentPhone, password);

      // ── Rôle Chauffeur → suite de l'inscription côté véhicule ──
      if (selectedRole === 'driver') {
        let photoUrl = null;
        if (selectedAvatar) {
          try { photoUrl = await uploadAvatar(currentPhone, selectedAvatar, 'drivers'); } catch (_) {}
        }
        sessionStorage.setItem('pnr_driver_prefill', JSON.stringify({ prenom, nom, photo: photoUrl }));
        window.location.replace('driver-vehicle.html');
        return;
      }

      // ── Rôle Passager ────────────────────────────────
      await registerPassenger(prenom, nom, quartier, ville);

      if (selectedAvatar) {
        try {
          const avatarUrl = await uploadAvatar(currentPhone, selectedAvatar, 'passengers');
          await supabase.from('passengers').update({ avatar_url: avatarUrl }).eq('telephone', currentPhone);
        } catch (_) {}
      }

      const profile = await ensurePassengerProfile();
      document.getElementById('auth-overlay').classList.remove('visible');
      onComplete(saveSession(profile || { telephone: currentPhone, prenom, nom, quartier, ville }));
    } catch (err) {
      const msg = err?.message || 'Erreur lors de l\'inscription. Réessayez.';
      showAuthError('name-error', msg);
      setLoading(btnStart, false, selectedRole === 'driver' ? 'Continuer →' : 'Commencer 🚖');
    }
  });
}
