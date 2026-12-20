-- ============================================================
--  001_base_securisee.sql — PicknRide : base complète et sécurisée
--
--  À exécuter UNE SEULE FOIS sur un projet Supabase VIDE :
--  Supabase → SQL Editor → New query → coller tout → Run.
--
--  Principe :
--  • Les comptes passent par Supabase Auth. Le téléphone sert
--    d'identifiant via une adresse technique :
--    +242061234567  →  242061234567@tel.picknride.app
--  • La table accounts relie chaque compte Auth à son téléphone.
--    Toutes les règles d'accès (RLS) s'appuient dessus.
--  • Les administrateurs sont marqués accounts.is_admin = true
--    (à faire à la main, voir tout en bas).
-- ============================================================

BEGIN;

-- ════════════════════════════════════════════════════════════
--  1. COMPTES
-- ════════════════════════════════════════════════════════════
CREATE TABLE public.accounts (
  user_id    UUID        PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  telephone  TEXT        NOT NULL UNIQUE,
  is_admin   BOOLEAN     NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Création automatique de la ligne accounts à l'inscription.
-- Le téléphone est déduit de l'adresse technique au moment de la
-- création (une modification ultérieure de l'e-mail n'a aucun effet).
CREATE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_local TEXT;
BEGIN
  IF NEW.email IS NOT NULL AND lower(NEW.email) LIKE '%@tel.picknride.app' THEN
    v_local := split_part(lower(NEW.email), '@', 1);
    IF v_local ~ '^[0-9]{7,15}$' THEN
      INSERT INTO public.accounts (user_id, telephone)
      VALUES (NEW.id, '+' || v_local);
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- Téléphone de l'utilisateur connecté (NULL si non connecté)
CREATE FUNCTION public.current_phone()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT telephone FROM public.accounts WHERE user_id = auth.uid();
$$;

-- L'utilisateur connecté est-il administrateur ?
CREATE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(
    (SELECT is_admin FROM public.accounts WHERE user_id = auth.uid()),
    false
  );
$$;


-- ════════════════════════════════════════════════════════════
--  2. PASSAGERS
-- ════════════════════════════════════════════════════════════
CREATE TABLE public.passengers (
  id            UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  telephone     TEXT         NOT NULL UNIQUE
                             REFERENCES public.accounts(telephone)
                             ON DELETE CASCADE ON UPDATE CASCADE,
  prenom        TEXT,
  nom           TEXT,
  quartier      TEXT,
  ville         TEXT,
  avatar_url    TEXT,
  email         TEXT,          -- conservé pour compatibilité (non utilisé)
  auth_provider TEXT,          -- conservé pour compatibilité (non utilisé)
  verified      BOOLEAN      NOT NULL DEFAULT true,
  rating_avg    NUMERIC(3,2) DEFAULT 5.0,
  rating_count  INT          DEFAULT 0,
  created_at    TIMESTAMPTZ  NOT NULL DEFAULT now()
);


-- ════════════════════════════════════════════════════════════
--  3. CHAUFFEURS
-- ════════════════════════════════════════════════════════════
CREATE TABLE public.drivers (
  id              TEXT         PRIMARY KEY
                               REFERENCES public.accounts(telephone)
                               ON DELETE CASCADE ON UPDATE CASCADE,
  telephone       TEXT         NOT NULL UNIQUE,
  prenom          TEXT,
  nom             TEXT,
  photo           TEXT,
  type_vehicule   TEXT,
  marque          TEXT,
  modele          TEXT,
  couleur         TEXT,
  immatriculation TEXT,
  etat_vehicule   TEXT,
  cylindree       TEXT,
  climatisation   BOOLEAN      NOT NULL DEFAULT false,
  disponible      BOOLEAN      NOT NULL DEFAULT false,
  lat             DOUBLE PRECISION,
  lng             DOUBLE PRECISION,
  last_seen       TIMESTAMPTZ  DEFAULT now(),
  verified        BOOLEAN      NOT NULL DEFAULT true,
  rating_avg      NUMERIC(3,2) DEFAULT 5.0,
  rating_count    INT          DEFAULT 0,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CONSTRAINT drivers_telephone_is_id CHECK (telephone = id)
);

-- Documents du permis : privés (jamais lisibles par les passagers)
CREATE TABLE public.driver_documents (
  driver_id            TEXT        PRIMARY KEY REFERENCES public.drivers(id) ON DELETE CASCADE,
  permis_pays          TEXT,
  permis_nom           TEXT,
  permis_prenom        TEXT,
  permis_numero        TEXT,
  permis_date_emission DATE,
  permis_photo         TEXT,       -- chemin dans le bucket privé "documents"
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);


-- ════════════════════════════════════════════════════════════
--  4. CONFIGURATION ET ACCÈS PAYANTS
-- ════════════════════════════════════════════════════════════
CREATE TABLE public.app_config (
  cle    TEXT PRIMARY KEY,
  valeur TEXT NOT NULL
);

INSERT INTO public.app_config (cle, valeur) VALUES
  ('gratuite_active',     'true'),
  ('gratuite_duree_mois', '1'),
  ('tarif_journee',       '500'),
  ('tarif_semaine',       '1000');

CREATE TABLE public.driver_access (
  id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  driver_id       TEXT        NOT NULL REFERENCES public.drivers(id) ON DELETE CASCADE,
  type            TEXT        NOT NULL CHECK (type IN ('gratuit', 'journee', 'semaine')),
  montant         INTEGER     NOT NULL DEFAULT 0,
  date_debut      TIMESTAMPTZ NOT NULL DEFAULT now(),
  date_expiration TIMESTAMPTZ NOT NULL,
  statut          TEXT        NOT NULL DEFAULT 'actif'
                              CHECK (statut IN ('actif', 'expire', 'en_attente')),
  ref_paiement    TEXT,
  operateur       TEXT        CHECK (operateur IN ('mtn', 'airtel')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_driver_access_driver_id  ON public.driver_access(driver_id);
CREATE INDEX idx_driver_access_statut     ON public.driver_access(statut);
CREATE INDEX idx_driver_access_expiration ON public.driver_access(date_expiration);

-- Le chauffeur a-t-il un accès valide en ce moment ?
CREATE FUNCTION public.has_active_access(p_driver_id TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.driver_access a
    WHERE a.driver_id = p_driver_id
      AND a.statut = 'actif'
      AND a.date_expiration > now()
      AND (
        a.type <> 'gratuit'
        OR (SELECT valeur FROM public.app_config WHERE cle = 'gratuite_active') = 'true'
      )
  );
$$;

-- Un chauffeur ne peut se mettre « disponible » que s'il a un accès valide
CREATE FUNCTION public.drivers_guard_disponible()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.disponible AND NOT OLD.disponible
     AND auth.uid() IS NOT NULL
     AND NOT public.is_admin()
     AND NOT public.has_active_access(NEW.id) THEN
    RAISE EXCEPTION 'ACCES_REQUIS';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER drivers_guard_disponible
  BEFORE UPDATE ON public.drivers
  FOR EACH ROW EXECUTE FUNCTION public.drivers_guard_disponible();


-- ════════════════════════════════════════════════════════════
--  5. COURSES
-- ════════════════════════════════════════════════════════════
CREATE TABLE public.rides (
  id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  passenger_id  TEXT        NOT NULL REFERENCES public.passengers(telephone) ON DELETE CASCADE ON UPDATE CASCADE,
  driver_id     TEXT        NOT NULL REFERENCES public.drivers(id) ON DELETE CASCADE ON UPDATE CASCADE,
  status        TEXT        NOT NULL DEFAULT 'pending'
                            CHECK (status IN ('pending', 'accepted', 'rejected', 'cancelled', 'completed')),
  passenger_lat DOUBLE PRECISION,
  passenger_lng DOUBLE PRECISION,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX rides_driver_id_idx    ON public.rides(driver_id);
CREATE INDEX rides_passenger_id_idx ON public.rides(passenger_id);
CREATE INDEX rides_status_idx       ON public.rides(status);

CREATE FUNCTION public.rides_set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER rides_updated_at
  BEFORE UPDATE ON public.rides
  FOR EACH ROW EXECUTE FUNCTION public.rides_set_updated_at();

-- Changements de statut autorisés :
--   chauffeur : pending → accepted | rejected ; accepted → completed | cancelled
--   passager  : pending | accepted → cancelled ; accepted → completed
CREATE FUNCTION public.rides_guard_status()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_me TEXT := public.current_phone();
BEGIN
  IF auth.uid() IS NULL OR public.is_admin() OR NEW.status = OLD.status THEN
    RETURN NEW;
  END IF;

  IF v_me = OLD.driver_id AND (
       (OLD.status = 'pending'  AND NEW.status IN ('accepted', 'rejected'))
    OR (OLD.status = 'accepted' AND NEW.status IN ('completed', 'cancelled'))
  ) THEN
    RETURN NEW;
  END IF;

  IF v_me = OLD.passenger_id AND (
       (OLD.status IN ('pending', 'accepted') AND NEW.status = 'cancelled')
    OR (OLD.status = 'accepted' AND NEW.status = 'completed')
  ) THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Changement de statut non autorisé (% → %)', OLD.status, NEW.status;
END;
$$;

CREATE TRIGGER rides_guard_status
  BEFORE UPDATE ON public.rides
  FOR EACH ROW EXECUTE FUNCTION public.rides_guard_status();


-- ════════════════════════════════════════════════════════════
--  6. ÉVALUATIONS
-- ════════════════════════════════════════════════════════════
CREATE TABLE public.ratings (
  id         UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  ride_id    UUID        NOT NULL REFERENCES public.rides(id) ON DELETE CASCADE,
  from_role  TEXT        NOT NULL CHECK (from_role IN ('passenger', 'driver')),
  to_id      TEXT        NOT NULL,
  score      SMALLINT    NOT NULL CHECK (score BETWEEN 1 AND 5),
  comment    TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (ride_id, from_role)
);

CREATE INDEX ratings_to_id_idx ON public.ratings(to_id);

CREATE FUNCTION public.update_rating_avg()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.from_role = 'passenger' THEN
    UPDATE public.drivers SET
      rating_avg   = (SELECT ROUND(AVG(score)::NUMERIC, 2) FROM public.ratings WHERE to_id = NEW.to_id AND from_role = 'passenger'),
      rating_count = (SELECT COUNT(*) FROM public.ratings WHERE to_id = NEW.to_id AND from_role = 'passenger')
    WHERE id = NEW.to_id;
  ELSE
    UPDATE public.passengers SET
      rating_avg   = (SELECT ROUND(AVG(score)::NUMERIC, 2) FROM public.ratings WHERE to_id = NEW.to_id AND from_role = 'driver'),
      rating_count = (SELECT COUNT(*) FROM public.ratings WHERE to_id = NEW.to_id AND from_role = 'driver')
    WHERE telephone = NEW.to_id;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER ratings_update_avg
  AFTER INSERT OR UPDATE ON public.ratings
  FOR EACH ROW EXECUTE FUNCTION public.update_rating_avg();


-- ════════════════════════════════════════════════════════════
--  7. JOURNAL ADMIN
-- ════════════════════════════════════════════════════════════
CREATE TABLE public.audit_log (
  id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  admin_email TEXT        NOT NULL,   -- téléphone de l'admin (nom historique)
  action      TEXT        NOT NULL,
  target_id   TEXT,
  details     JSONB
);

CREATE INDEX idx_audit_log_created_at ON public.audit_log(created_at DESC);


-- ════════════════════════════════════════════════════════════
--  8. DROITS DE BASE (qui peut toucher à quoi, avant les règles RLS)
-- ════════════════════════════════════════════════════════════
REVOKE ALL ON
  public.accounts, public.passengers, public.drivers, public.driver_documents,
  public.app_config, public.driver_access, public.rides, public.ratings, public.audit_log
FROM anon, authenticated;

GRANT SELECT ON public.drivers, public.app_config             TO anon, authenticated;
GRANT SELECT ON public.accounts, public.passengers,
                public.driver_access, public.rides,
                public.ratings, public.audit_log               TO authenticated;

-- Colonnes modifiables par l'utilisateur lui-même
GRANT UPDATE (prenom, nom, quartier, ville, avatar_url) ON public.passengers TO authenticated;
GRANT UPDATE (disponible, lat, lng, last_seen, prenom, nom, photo) ON public.drivers TO authenticated;
GRANT INSERT, DELETE ON public.rides       TO authenticated;
GRANT UPDATE (status) ON public.rides      TO authenticated;
GRANT INSERT, UPDATE ON public.ratings     TO authenticated;

-- Écritures réservées aux admins (filtrées par RLS ci-dessous)
GRANT INSERT, UPDATE, DELETE ON public.driver_access TO authenticated;
GRANT INSERT, UPDATE         ON public.app_config    TO authenticated;


-- ════════════════════════════════════════════════════════════
--  9. RÈGLES D'ACCÈS (RLS)
-- ════════════════════════════════════════════════════════════
ALTER TABLE public.accounts         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.passengers       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.drivers          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.driver_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_config       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.driver_access    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rides            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ratings          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_log        ENABLE ROW LEVEL SECURITY;

-- accounts : chacun voit sa ligne, l'admin voit tout
CREATE POLICY accounts_select ON public.accounts FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) OR (SELECT public.is_admin()));

-- passengers : soi-même, l'admin, ou un chauffeur ayant une course avec ce passager
CREATE POLICY passengers_select ON public.passengers FOR SELECT TO authenticated
  USING (
    telephone = (SELECT public.current_phone())
    OR (SELECT public.is_admin())
    OR EXISTS (
      SELECT 1 FROM public.rides r
      WHERE r.passenger_id = passengers.telephone
        AND r.driver_id = (SELECT public.current_phone())
    )
  );
CREATE POLICY passengers_update ON public.passengers FOR UPDATE TO authenticated
  USING (telephone = (SELECT public.current_phone()))
  WITH CHECK (telephone = (SELECT public.current_phone()));

-- drivers : visibles par tous (carte), modifiables par le chauffeur lui-même
CREATE POLICY drivers_select ON public.drivers FOR SELECT TO anon, authenticated
  USING (true);
CREATE POLICY drivers_update ON public.drivers FOR UPDATE TO authenticated
  USING (id = (SELECT public.current_phone()))
  WITH CHECK (id = (SELECT public.current_phone()));

-- driver_documents : aucune lecture directe (admin via le tableau de bord Supabase)

-- app_config : lecture publique, écriture admin
CREATE POLICY app_config_select ON public.app_config FOR SELECT TO anon, authenticated
  USING (true);
CREATE POLICY app_config_insert ON public.app_config FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.is_admin()));
CREATE POLICY app_config_update ON public.app_config FOR UPDATE TO authenticated
  USING ((SELECT public.is_admin())) WITH CHECK ((SELECT public.is_admin()));

-- driver_access : le chauffeur voit ses accès ; seul l'admin écrit
-- (le chauffeur passe par submit_payment_request / claim_free_access)
CREATE POLICY driver_access_select ON public.driver_access FOR SELECT TO authenticated
  USING (driver_id = (SELECT public.current_phone()) OR (SELECT public.is_admin()));
CREATE POLICY driver_access_insert ON public.driver_access FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.is_admin()));
CREATE POLICY driver_access_update ON public.driver_access FOR UPDATE TO authenticated
  USING ((SELECT public.is_admin())) WITH CHECK ((SELECT public.is_admin()));
CREATE POLICY driver_access_delete ON public.driver_access FOR DELETE TO authenticated
  USING ((SELECT public.is_admin()));

-- rides : visibles par le passager et le chauffeur concernés (et l'admin)
CREATE POLICY rides_select ON public.rides FOR SELECT TO authenticated
  USING (
    passenger_id = (SELECT public.current_phone())
    OR driver_id = (SELECT public.current_phone())
    OR (SELECT public.is_admin())
  );
CREATE POLICY rides_insert ON public.rides FOR INSERT TO authenticated
  WITH CHECK (passenger_id = (SELECT public.current_phone()) AND status = 'pending');
CREATE POLICY rides_update ON public.rides FOR UPDATE TO authenticated
  USING (
    passenger_id = (SELECT public.current_phone())
    OR driver_id = (SELECT public.current_phone())
    OR (SELECT public.is_admin())
  )
  WITH CHECK (
    passenger_id = (SELECT public.current_phone())
    OR driver_id = (SELECT public.current_phone())
    OR (SELECT public.is_admin())
  );
CREATE POLICY rides_delete ON public.rides FOR DELETE TO authenticated
  USING (driver_id = (SELECT public.current_phone()) AND status IN ('rejected', 'cancelled'));

-- ratings : lecture pour les connectés ; on ne note que l'autre partie
-- d'une course terminée à laquelle on a participé
CREATE POLICY ratings_select ON public.ratings FOR SELECT TO authenticated
  USING (true);
CREATE POLICY ratings_insert ON public.ratings FOR INSERT TO authenticated
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.rides r
    WHERE r.id = ratings.ride_id
      AND r.status = 'completed'
      AND (
        (ratings.from_role = 'passenger' AND r.passenger_id = (SELECT public.current_phone()) AND ratings.to_id = r.driver_id)
        OR
        (ratings.from_role = 'driver' AND r.driver_id = (SELECT public.current_phone()) AND ratings.to_id = r.passenger_id)
      )
  ));
CREATE POLICY ratings_update ON public.ratings FOR UPDATE TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.rides r
    WHERE r.id = ratings.ride_id
      AND ((ratings.from_role = 'passenger' AND r.passenger_id = (SELECT public.current_phone()))
        OR (ratings.from_role = 'driver'    AND r.driver_id    = (SELECT public.current_phone())))
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.rides r
    WHERE r.id = ratings.ride_id
      AND r.status = 'completed'
      AND (
        (ratings.from_role = 'passenger' AND r.passenger_id = (SELECT public.current_phone()) AND ratings.to_id = r.driver_id)
        OR
        (ratings.from_role = 'driver' AND r.driver_id = (SELECT public.current_phone()) AND ratings.to_id = r.passenger_id)
      )
  ));

-- audit_log : lecture admin ; écriture via insert_audit_log()
CREATE POLICY audit_log_select ON public.audit_log FOR SELECT TO authenticated
  USING ((SELECT public.is_admin()));


-- ════════════════════════════════════════════════════════════
--  10. FONCTIONS APPELÉES PAR L'APPLICATION
-- ════════════════════════════════════════════════════════════

-- Ce numéro a-t-il déjà un compte ? (écran « Numéro de téléphone »)
CREATE FUNCTION public.phone_status(p_telephone TEXT)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'compte',    EXISTS (SELECT 1 FROM public.accounts   WHERE telephone = p_telephone),
    'passager',  EXISTS (SELECT 1 FROM public.passengers WHERE telephone = p_telephone),
    'chauffeur', EXISTS (SELECT 1 FROM public.drivers    WHERE id        = p_telephone)
  );
$$;

-- Créer / compléter le profil passager de l'utilisateur connecté
CREATE FUNCTION public.register_passenger(
  p_prenom   TEXT,
  p_nom      TEXT,
  p_quartier TEXT DEFAULT '',
  p_ville    TEXT DEFAULT ''
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_phone TEXT := public.current_phone();
BEGIN
  IF v_phone IS NULL THEN
    RAISE EXCEPTION 'Non connecté';
  END IF;

  INSERT INTO public.passengers (telephone, prenom, nom, quartier, ville)
  VALUES (v_phone, p_prenom, p_nom, NULLIF(p_quartier, ''), NULLIF(p_ville, ''))
  ON CONFLICT (telephone) DO UPDATE SET
    prenom   = EXCLUDED.prenom,
    nom      = EXCLUDED.nom,
    quartier = COALESCE(EXCLUDED.quartier, public.passengers.quartier),
    ville    = COALESCE(EXCLUDED.ville,    public.passengers.ville);
END;
$$;

-- Créer / mettre à jour le profil chauffeur de l'utilisateur connecté
CREATE FUNCTION public.register_driver(
  p_prenom          TEXT,
  p_nom             TEXT,
  p_photo           TEXT,
  p_type_vehicule   TEXT,
  p_marque          TEXT,
  p_modele          TEXT,
  p_couleur         TEXT,
  p_immatriculation TEXT,
  p_etat_vehicule   TEXT,
  p_cylindree       TEXT,
  p_climatisation   BOOLEAN,
  p_permis_pays     TEXT,
  p_permis_nom      TEXT,
  p_permis_prenom   TEXT,
  p_permis_numero   TEXT,
  p_permis_date     TEXT,
  p_permis_photo    TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_phone TEXT := public.current_phone();
BEGIN
  IF v_phone IS NULL THEN
    RAISE EXCEPTION 'Non connecté';
  END IF;

  INSERT INTO public.drivers (
    id, telephone, prenom, nom, photo,
    type_vehicule, marque, modele, couleur, immatriculation, etat_vehicule, cylindree, climatisation
  ) VALUES (
    v_phone, v_phone, p_prenom, p_nom, NULLIF(p_photo, ''),
    p_type_vehicule, p_marque, p_modele, p_couleur, p_immatriculation, p_etat_vehicule,
    NULLIF(p_cylindree, ''), COALESCE(p_climatisation, false)
  )
  ON CONFLICT (id) DO UPDATE SET
    prenom          = EXCLUDED.prenom,
    nom             = EXCLUDED.nom,
    photo           = COALESCE(EXCLUDED.photo, public.drivers.photo),
    type_vehicule   = EXCLUDED.type_vehicule,
    marque          = EXCLUDED.marque,
    modele          = EXCLUDED.modele,
    couleur         = EXCLUDED.couleur,
    immatriculation = EXCLUDED.immatriculation,
    etat_vehicule   = EXCLUDED.etat_vehicule,
    cylindree       = EXCLUDED.cylindree,
    climatisation   = EXCLUDED.climatisation;

  INSERT INTO public.driver_documents (
    driver_id, permis_pays, permis_nom, permis_prenom, permis_numero, permis_date_emission, permis_photo
  ) VALUES (
    v_phone, p_permis_pays, p_permis_nom, p_permis_prenom, p_permis_numero,
    NULLIF(p_permis_date, '')::DATE, NULLIF(p_permis_photo, '')
  )
  ON CONFLICT (driver_id) DO UPDATE SET
    permis_pays          = EXCLUDED.permis_pays,
    permis_nom           = EXCLUDED.permis_nom,
    permis_prenom        = EXCLUDED.permis_prenom,
    permis_numero        = EXCLUDED.permis_numero,
    permis_date_emission = EXCLUDED.permis_date_emission,
    permis_photo         = COALESCE(EXCLUDED.permis_photo, public.driver_documents.permis_photo),
    updated_at           = now();
END;
$$;

-- Période gratuite : créée par le serveur, jamais par le navigateur.
-- Même règle qu'avant : tant que la gratuité est active, un chauffeur
-- sans accès actif ni demande en attente reçoit un accès gratuit.
CREATE FUNCTION public.claim_free_access()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_phone TEXT := public.current_phone();
  v_mois  INTEGER;
  v_row   public.driver_access;
BEGIN
  IF v_phone IS NULL OR NOT EXISTS (SELECT 1 FROM public.drivers WHERE id = v_phone) THEN
    RETURN NULL;
  END IF;

  IF COALESCE((SELECT valeur FROM public.app_config WHERE cle = 'gratuite_active'), 'false') <> 'true' THEN
    RETURN NULL;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.driver_access
    WHERE driver_id = v_phone
      AND (statut = 'en_attente' OR (statut = 'actif' AND date_expiration > now()))
  ) THEN
    RETURN NULL;
  END IF;

  v_mois := COALESCE((SELECT valeur::INTEGER FROM public.app_config WHERE cle = 'gratuite_duree_mois'), 1);

  INSERT INTO public.driver_access (driver_id, type, montant, date_debut, date_expiration, statut)
  VALUES (v_phone, 'gratuit', 0, now(), now() + make_interval(months => v_mois), 'actif')
  RETURNING * INTO v_row;

  RETURN to_jsonb(v_row);
END;
$$;

-- Demande d'accès payant (référence MTN / Airtel), validée ensuite par l'admin.
-- p_driver_id est conservé pour compatibilité mais ignoré : on utilise le compte connecté.
CREATE FUNCTION public.submit_payment_request(
  p_driver_id TEXT,
  p_type      TEXT,
  p_montant   INTEGER,
  p_ref       TEXT,
  p_operateur TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_phone  TEXT := public.current_phone();
  v_tarif  INTEGER;
  v_new_id UUID;
BEGIN
  IF v_phone IS NULL OR NOT EXISTS (SELECT 1 FROM public.drivers WHERE id = v_phone) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Compte chauffeur introuvable');
  END IF;
  IF p_type NOT IN ('journee', 'semaine') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Type invalide');
  END IF;
  IF p_operateur NOT IN ('mtn', 'airtel') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Opérateur invalide');
  END IF;
  IF p_ref IS NULL OR length(trim(p_ref)) < 4 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Référence invalide');
  END IF;

  v_tarif := CASE p_type
    WHEN 'journee' THEN COALESCE((SELECT valeur::INTEGER FROM public.app_config WHERE cle = 'tarif_journee'), 500)
    ELSE                COALESCE((SELECT valeur::INTEGER FROM public.app_config WHERE cle = 'tarif_semaine'), 1000)
  END;

  IF p_montant IS DISTINCT FROM v_tarif THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Montant incorrect', 'attendu', v_tarif);
  END IF;

  IF EXISTS (SELECT 1 FROM public.driver_access WHERE driver_id = v_phone AND statut = 'en_attente') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Une demande est déjà en attente');
  END IF;

  INSERT INTO public.driver_access (driver_id, type, montant, date_debut, date_expiration, statut, ref_paiement, operateur)
  VALUES (v_phone, p_type, v_tarif, now(), now() + INTERVAL '1 year', 'en_attente', upper(trim(p_ref)), p_operateur)
  RETURNING id INTO v_new_id;

  RETURN jsonb_build_object('ok', true, 'id', v_new_id);
END;
$$;

-- Mise à jour de la configuration (admin uniquement).
-- p_admin_phone est conservé pour compatibilité mais ignoré.
CREATE FUNCTION public.update_app_config(p_updates JSONB, p_admin_phone TEXT DEFAULT NULL)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cle TEXT;
  v_val TEXT;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Accès refusé';
  END IF;

  FOR v_cle, v_val IN SELECT key, value FROM jsonb_each_text(p_updates) LOOP
    INSERT INTO public.app_config (cle, valeur) VALUES (v_cle, v_val)
    ON CONFLICT (cle) DO UPDATE SET valeur = EXCLUDED.valeur;
  END LOOP;
END;
$$;

-- Journal des actions admin (admin uniquement).
-- p_admin_phone est conservé pour compatibilité mais ignoré.
CREATE FUNCTION public.insert_audit_log(
  p_admin_phone TEXT,
  p_action      TEXT,
  p_target_id   TEXT  DEFAULT NULL,
  p_details     JSONB DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Accès refusé';
  END IF;
  INSERT INTO public.audit_log (admin_email, action, target_id, details)
  VALUES (public.current_phone(), p_action, p_target_id, p_details);
END;
$$;

-- Qui peut appeler quoi
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.current_phone()     TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_admin()          TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.phone_status(TEXT)  TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.has_active_access(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.register_passenger(TEXT, TEXT, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.register_driver(
  TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT
) TO authenticated;
GRANT EXECUTE ON FUNCTION public.claim_free_access() TO authenticated;
GRANT EXECUTE ON FUNCTION public.submit_payment_request(TEXT, TEXT, INTEGER, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_app_config(JSONB, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.insert_audit_log(TEXT, TEXT, TEXT, JSONB) TO authenticated;


-- ════════════════════════════════════════════════════════════
--  11. TEMPS RÉEL
-- ════════════════════════════════════════════════════════════
ALTER TABLE public.drivers       REPLICA IDENTITY FULL;
ALTER TABLE public.rides         REPLICA IDENTITY FULL;
ALTER TABLE public.driver_access REPLICA IDENTITY FULL;
ALTER TABLE public.app_config    REPLICA IDENTITY FULL;

ALTER PUBLICATION supabase_realtime
  ADD TABLE public.drivers, public.rides, public.driver_access, public.app_config;


-- ════════════════════════════════════════════════════════════
--  12. STOCKAGE DES PHOTOS
-- ════════════════════════════════════════════════════════════
-- avatars : photos de profil, publiques
INSERT INTO storage.buckets (id, name, public)
VALUES ('avatars', 'avatars', true)
ON CONFLICT (id) DO UPDATE SET public = true;

-- documents : photos de permis, privées
INSERT INTO storage.buckets (id, name, public)
VALUES ('documents', 'documents', false)
ON CONFLICT (id) DO UPDATE SET public = false;

-- avatars : chacun n'écrit que SA photo
--   passengers/<tel>.<ext>  ou  drivers/<tel>.<ext>
--   (<tel> avec ou sans « + », ou avec « _ » à la place du « + »)
CREATE POLICY avatars_select ON storage.objects FOR SELECT
  USING (bucket_id = 'avatars');

CREATE POLICY avatars_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'avatars'
    AND name ~ ('^(passengers|drivers)/[+_]?' || ltrim((SELECT public.current_phone()), '+') || '\.[A-Za-z0-9]+$')
  );

CREATE POLICY avatars_update ON storage.objects FOR UPDATE TO authenticated
  USING (
    bucket_id = 'avatars'
    AND name ~ ('^(passengers|drivers)/[+_]?' || ltrim((SELECT public.current_phone()), '+') || '\.[A-Za-z0-9]+$')
  )
  WITH CHECK (
    bucket_id = 'avatars'
    AND name ~ ('^(passengers|drivers)/[+_]?' || ltrim((SELECT public.current_phone()), '+') || '\.[A-Za-z0-9]+$')
  );

-- documents : dossier <tel>/ réservé au chauffeur, lecture admin
CREATE POLICY documents_select ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'documents'
    AND (
      name LIKE ltrim((SELECT public.current_phone()), '+') || '/%'
      OR (SELECT public.is_admin())
    )
  );

CREATE POLICY documents_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'documents'
    AND name LIKE ltrim((SELECT public.current_phone()), '+') || '/%'
  );

CREATE POLICY documents_update ON storage.objects FOR UPDATE TO authenticated
  USING (
    bucket_id = 'documents'
    AND name LIKE ltrim((SELECT public.current_phone()), '+') || '/%'
  )
  WITH CHECK (
    bucket_id = 'documents'
    AND name LIKE ltrim((SELECT public.current_phone()), '+') || '/%'
  );

COMMIT;

SELECT 'Base PicknRide créée ✅' AS statut;

-- ════════════════════════════════════════════════════════════
--  APRÈS COUP : désigner l'administrateur
--  1. Créez votre compte normalement dans l'application (passager).
--  2. Exécutez ensuite, avec VOTRE numéro :
--
--  UPDATE public.accounts SET is_admin = true WHERE telephone = '+242XXXXXXXXX';
-- ════════════════════════════════════════════════════════════
