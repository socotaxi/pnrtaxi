# PicknRide — Base de données (Supabase)

## Structure

```
pnrtaxi-backend/
├── migrations/
│   └── 001_base_securisee.sql   ← base complète, à exécuter sur un projet vide
└── archive/                     ← anciens scripts (mars-avril 2026), NE PLUS EXÉCUTER
```

Chaque évolution future de la base sera un nouveau fichier numéroté
(`002_…sql`, `003_…sql`), à exécuter dans l'ordre, une seule fois.

## Installation sur un nouveau projet Supabase

1. **Authentication → Sign In / Providers → Email**
   - Email : activé
   - **Confirm email : désactivé** (les comptes utilisent une adresse technique, aucun e-mail n'est envoyé)
2. **SQL Editor → New query** : coller tout `migrations/001_base_securisee.sql` → **Run**.
3. Mettre l'URL et la clé publique du projet dans :
   - `pnrtaxi-frontend/js/supabase-config.js`
   - `pnrtaxi-frontend/js/admin.js`
4. Créer son compte dans l'application, puis le passer administrateur :
   ```sql
   UPDATE public.accounts SET is_admin = true WHERE telephone = '+242XXXXXXXXX';
   ```

## Comment fonctionnent les comptes

- Connexion par **téléphone + mot de passe**, gérée par Supabase Auth.
- Chaque numéro reçoit une adresse technique :
  `+242061234567` → `242061234567@tel.picknride.app`.
  Le domaine est défini à trois endroits qui doivent rester identiques :
  le script SQL, `supabase-config.js` et `admin.js`.
- `accounts` relie chaque compte à son téléphone et porte le droit admin.
- Un même numéro peut être passager **et** chauffeur (même mot de passe).

## Qui peut faire quoi (RLS)

| Table | Lecture | Écriture |
|---|---|---|
| `drivers` | tout le monde (carte) | le chauffeur lui-même : disponibilité, position, nom, photo |
| `driver_documents` (permis) | personne via l'app (admin dans le tableau de bord Supabase) | `register_driver()` |
| `passengers` | soi-même, l'admin, un chauffeur ayant une course avec ce passager | soi-même : nom, quartier, ville, photo |
| `rides` | le passager et le chauffeur concernés, l'admin | passager : créer, annuler, terminer ; chauffeur : accepter, refuser, terminer |
| `ratings` | utilisateurs connectés | uniquement l'autre partie d'une course terminée |
| `driver_access` | le chauffeur concerné, l'admin | admin ; chauffeur via `submit_payment_request()` et `claim_free_access()` |
| `app_config` | tout le monde | admin |
| `audit_log` | admin | `insert_audit_log()` (admin) |

Garde-fous côté serveur :
- un chauffeur ne peut pas se mettre « disponible » sans accès valide ;
- le montant d'une demande de paiement doit correspondre au tarif configuré ;
- la gratuité est créée par le serveur : gratuit pour tous jusqu'à la fin du lancement (`gratuite_fin`), puis un mois de bienvenue pour les nouveaux chauffeurs (`gratuite_duree_mois`) — migration 003_gratuite_lancement).

## Photos

| Bucket | Visibilité | Contenu |
|---|---|---|
| `avatars` | public | `passengers/<tel>.<ext>`, `drivers/<tel>.<ext>` (chacun n'écrit que la sienne) |
| `documents` | privé | `<tel sans +>/permis.<ext>` (chauffeur concerné et admin) |
