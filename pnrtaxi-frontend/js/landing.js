// Accueil : si l'utilisateur est déjà connecté, les boutons mènent
// directement à son espace au lieu de la page de connexion.
import { supabase, getCurrentPhone } from './supabase-config.js';

(async () => {
  const phone = await getCurrentPhone().catch(() => null);
  if (!phone) return;
  const { data: driver } = await supabase.from('drivers').select('id').eq('id', phone).maybeSingle();
  const home = driver ? 'driver.html' : 'passenger.html';
  document.getElementById('top-link').textContent = 'Mon espace';
  document.getElementById('top-link').href = home;
  document.getElementById('mode-passenger').href = 'passenger.html';
  if (driver) document.getElementById('mode-driver').href = 'driver.html';
  document.getElementById('sticky-cta').textContent = 'Continuer';
  document.getElementById('sticky-cta').href = home;
})();
