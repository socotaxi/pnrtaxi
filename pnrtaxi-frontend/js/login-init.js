import { initAuth } from './auth.js';
import { QUARTIERS } from './quartiers.js';

const params   = new URLSearchParams(location.search);
const isSignup = params.get('m') === 'signup';

const chip      = document.getElementById('mode-chip');
const toggle    = document.getElementById('auth-mode-toggle');
const titleEl   = document.getElementById('screen-phone-title');
const subEl     = document.getElementById('screen-phone-subtitle');
const pageTitle = document.querySelector('title');

if (isSignup) {
  chip.textContent      = 'Inscription';
  titleEl.textContent   = 'Créez votre compte';
  subEl.textContent     = 'Entrez votre numéro de téléphone pour commencer.';
  pageTitle.textContent = 'PicknRide — Créer un compte';
  toggle.innerHTML      = 'Déjà un compte ? <a href="login.html">Se connecter</a>';
} else {
  chip.textContent = 'Connexion';
  toggle.innerHTML = 'Pas encore de compte ? <a href="login.html?m=signup">Créer un compte gratuit</a>';
}

// Suggestions de quartiers à l'inscription
const datalist = document.getElementById('quartiers-list');
if (datalist) {
  datalist.innerHTML = QUARTIERS.map(q => `<option value="${q.name.replace(/"/g, '&quot;')}"></option>`).join('');
}

initAuth(() => {
  window.location.replace('passenger.html');
});
