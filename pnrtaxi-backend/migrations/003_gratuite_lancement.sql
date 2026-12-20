-- ============================================================
--  003 — Phase de lancement gratuite + mois de bienvenue
--
--  Règle : un chauffeur est gratuit jusqu'à la plus tardive de
--    - la fin du lancement      (app_config.gratuite_fin, une date)
--    - son 1er accès gratuit + gratuite_duree_mois (mois de bienvenue)
--  Ex. fin du lancement le 31/03 et 1 mois de bienvenue :
--    inscrit en janvier → gratuit jusqu'au 31/03 ;
--    inscrit le 25/03   → gratuit jusqu'au 25/04 ;
--    inscrit en mai     → gratuit 1 mois.
--
--  - Les accès gratuits automatiques portent ref_paiement = 'LANCEMENT'.
--    Les accès offerts à la main par l'admin ne sont jamais recalculés.
--  - Repousser (ou avancer) la fin du lancement dans l'admin recalcule
--    les accès gratuits automatiques en cours (recompute_free_access).
--  - gratuite_active = false coupe toute gratuité (inchangé).
-- ============================================================

-- Fin du lancement (modifiable dans l'admin)
INSERT INTO public.app_config (cle, valeur) VALUES ('gratuite_fin', '2027-03-31')
ON CONFLICT (cle) DO NOTHING;

-- Base neuve : les accès gratuits existants ont tous été créés
-- automatiquement (aucun accès offert à la main pour l'instant).
UPDATE public.driver_access
SET ref_paiement = 'LANCEMENT'
WHERE type = 'gratuit' AND ref_paiement IS NULL;

-- Date de fin de gratuité d'un chauffeur dont le 1er accès gratuit
-- date de p_first (fin du lancement = fin de journée à Pointe-Noire)
CREATE OR REPLACE FUNCTION public.free_access_until(p_first TIMESTAMPTZ)
RETURNS TIMESTAMPTZ
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_fin     TIMESTAMPTZ;
  v_welcome TIMESTAMPTZ;
BEGIN
  BEGIN
    v_fin := ((SELECT valeur FROM public.app_config WHERE cle = 'gratuite_fin')::DATE + 1)::TIMESTAMP
             AT TIME ZONE 'Africa/Brazzaville';
  EXCEPTION WHEN OTHERS THEN
    v_fin := NULL;  -- date absente ou mal saisie : pas de phase de lancement
  END;
  v_welcome := p_first + make_interval(months => public.cfg_int('gratuite_duree_mois', 1));
  RETURN GREATEST(COALESCE(v_fin, v_welcome), v_welcome);
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_free_access()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_phone TEXT := public.current_phone();
  v_first TIMESTAMPTZ;
  v_until TIMESTAMPTZ;
  v_row   public.driver_access;
BEGIN
  IF v_phone IS NULL OR NOT EXISTS (SELECT 1 FROM public.drivers WHERE id = v_phone) THEN
    RETURN NULL;
  END IF;

  IF COALESCE((SELECT valeur FROM public.app_config WHERE cle = 'gratuite_active'), 'false') <> 'true' THEN
    RETURN NULL;
  END IF;

  -- Accès en cours ou demande de paiement en attente : rien à créer
  IF EXISTS (
    SELECT 1 FROM public.driver_access
    WHERE driver_id = v_phone
      AND (statut = 'en_attente' OR (statut = 'actif' AND date_expiration > now()))
  ) THEN
    RETURN NULL;
  END IF;

  -- Date du 1er accès gratuit automatique (ou maintenant si aucun)
  SELECT COALESCE(min(date_debut), now()) INTO v_first
  FROM public.driver_access
  WHERE driver_id = v_phone AND type = 'gratuit' AND ref_paiement = 'LANCEMENT';

  v_until := public.free_access_until(v_first);
  IF v_until <= now() THEN
    RETURN NULL;  -- gratuité terminée pour ce chauffeur
  END IF;

  INSERT INTO public.driver_access (driver_id, type, montant, date_debut, date_expiration, statut, ref_paiement)
  VALUES (v_phone, 'gratuit', 0, now(), v_until, 'actif', 'LANCEMENT')
  RETURNING * INTO v_row;

  RETURN to_jsonb(v_row);
END;
$$;

-- Recalcule la fin des accès gratuits automatiques en cours, après un
-- changement de la fin du lancement ou du mois de bienvenue.
-- Réservé à l'admin. Renvoie le nombre d'accès modifiés.
CREATE OR REPLACE FUNCTION public.recompute_free_access()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_count INTEGER;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Réservé à l''administrateur';
  END IF;

  UPDATE public.driver_access a
  SET date_expiration = GREATEST(now(), public.free_access_until(f.first_debut))
  FROM (
    SELECT driver_id, min(date_debut) AS first_debut
    FROM public.driver_access
    WHERE type = 'gratuit' AND ref_paiement = 'LANCEMENT'
    GROUP BY driver_id
  ) f
  WHERE a.driver_id = f.driver_id
    AND a.type = 'gratuit'
    AND a.ref_paiement = 'LANCEMENT'
    AND a.statut = 'actif'
    AND a.date_expiration > now();
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.free_access_until(TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.recompute_free_access() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.recompute_free_access() TO authenticated;
