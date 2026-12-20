// Accueil : si l'utilisateur est déjà connecté, les boutons mènent
// directement à son espace au lieu de la page de connexion.
import { supabase, getCurrentPhone } from './supabase-config.js';

// Offre de lancement : « Gratuit jusqu'au … » (lu dans la configuration publique)
(async () => {
  const { data } = await supabase.from('app_config').select('cle, valeur').in('cle', ['gratuite_active', 'gratuite_fin']);
  const cfg = Object.fromEntries((data || []).map(r => [r.cle, r.valeur]));
  if (cfg.gratuite_active !== 'true' || !/^\d{4}-\d{2}-\d{2}$/.test(cfg.gratuite_fin || '')) return;
  const fin = new Date(cfg.gratuite_fin + 'T23:59:59');
  if (fin < new Date()) return;
  const el = document.getElementById('launch-free');
  el.textContent = `Gratuit pour tous les chauffeurs jusqu'au ${fin.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })}`;
  el.classList.remove('pr-hidden');
})();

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
