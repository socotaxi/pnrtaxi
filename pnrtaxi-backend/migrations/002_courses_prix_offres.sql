-- ============================================================
--  002_courses_prix_offres.sql — PicknRide façon InDrive
--
--  Prérequis : 001_base_securisee.sql déjà exécuté.
--  À exécuter UNE SEULE FOIS : SQL Editor → New query → Run.
--
--  Nouveau déroulé d'une course :
--   1. Le passager indique départ, destination, type (voiture/moto)
--      et le prix qu'il propose            → statut « searching »
--   2. Les chauffeurs proches, en service et du bon type, voient la
--      demande et envoient une offre : le prix proposé ou plus
--   3. Le passager choisit une offre        → « accepted »
--   4. Chauffeur : « Je suis arrivé »        → « arrived »
--      puis « Démarrer »                    → « in_progress »
--      puis « Terminer »                    → « completed »
--   Annulation possible avant le départ    → « cancelled »
--   Personne n'a répondu à temps            → « expired »
-- ============================================================

BEGIN;

-- ════════════════════════════════════════════════════════════
--  1. TARIFS INDICATIFS (réglables dans l'admin)
-- ════════════════════════════════════════════════════════════
INSERT INTO public.app_config (cle, valeur) VALUES
  ('prix_base_car',        '500'),   -- prise en charge voiture (FCFA)
  ('prix_km_car',          '250'),   -- par km voiture
  ('prix_min_car',         '1000'),  -- prix minimum voiture
  ('prix_base_moto',       '200'),
  ('prix_km_moto',         '100'),
  ('prix_min_moto',        '300'),
  ('rayon_recherche_km',   '5'),     -- distance max chauffeur → passager
  ('duree_recherche_min',  '10'),    -- une demande expire après N minutes
  ('duree_offre_sec',      '60')     -- une offre chauffeur expire après N secondes
ON CONFLICT (cle) DO NOTHING;


-- ════════════════════════════════════════════════════════════
--  2. COURSES : destination, prix, nouveaux statuts
-- ════════════════════════════════════════════════════════════
ALTER TABLE public.rides
  ALTER COLUMN driver_id DROP NOT NULL,
  ADD COLUMN vehicle_type      TEXT CHECK (vehicle_type IN ('car', 'moto')),
  ADD COLUMN pickup_label      TEXT,
  ADD COLUMN dest_lat          DOUBLE PRECISION,
  ADD COLUMN dest_lng          DOUBLE PRECISION,
  ADD COLUMN dest_label        TEXT,
  ADD COLUMN distance_km       NUMERIC(6,2),
  ADD COLUMN proposed_price    INTEGER CHECK (proposed_price > 0),
  ADD COLUMN final_price       INTEGER CHECK (final_price > 0),
  ADD COLUMN comment           TEXT CHECK (length(comment) <= 200),
  ADD COLUMN passenger_prenom  TEXT,          -- copie affichée aux chauffeurs
  ADD COLUMN passenger_rating  NUMERIC(3,2),  -- copie affichée aux chauffeurs
  ADD COLUMN passenger_avatar  TEXT,          -- copie affichée aux chauffeurs
  ADD COLUMN expires_at        TIMESTAMPTZ,
  ADD COLUMN accepted_at       TIMESTAMPTZ,
  ADD COLUMN completed_at      TIMESTAMPTZ,
  ADD COLUMN cancelled_by      TEXT CHECK (cancelled_by IN ('passenger', 'driver', 'system'));

ALTER TABLE public.rides DROP CONSTRAINT rides_status_check;
ALTER TABLE public.rides ADD CONSTRAINT rides_status_check CHECK (status IN (
  'pending', 'searching', 'accepted', 'arrived', 'in_progress',
  'completed', 'rejected', 'cancelled', 'expired'
));

CREATE INDEX rides_searching_idx ON public.rides(vehicle_type, created_at) WHERE status = 'searching';


-- ════════════════════════════════════════════════════════════
--  3. OFFRES DES CHAUFFEURS
-- ════════════════════════════════════════════════════════════
CREATE TABLE public.ride_offers (
  id         UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  ride_id    UUID        NOT NULL REFERENCES public.rides(id) ON DELETE CASCADE,
  driver_id  TEXT        NOT NULL REFERENCES public.drivers(id) ON DELETE CASCADE,
  price      INTEGER     NOT NULL CHECK (price > 0),
  eta_min    INTEGER     CHECK (eta_min >= 0),
  status     TEXT        NOT NULL DEFAULT 'pending'
                         CHECK (status IN ('pending', 'accepted', 'declined', 'withdrawn', 'expired')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  UNIQUE (ride_id, driver_id)
);

CREATE INDEX ride_offers_ride_idx   ON public.ride_offers(ride_id);
CREATE INDEX ride_offers_driver_idx ON public.ride_offers(driver_id);


-- ════════════════════════════════════════════════════════════
--  4. FONCTIONS UTILITAIRES
-- ════════════════════════════════════════════════════════════
CREATE FUNCTION public.cfg_int(p_cle TEXT, p_defaut INTEGER)
RETURNS INTEGER
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE((SELECT valeur::INTEGER FROM public.app_config WHERE cle = p_cle), p_defaut);
$$;

-- Distance à vol d'oiseau en km (formule de Haversine)
CREATE FUNCTION public.distance_km(lat1 DOUBLE PRECISION, lng1 DOUBLE PRECISION,
                                   lat2 DOUBLE PRECISION, lng2 DOUBLE PRECISION)
RETURNS DOUBLE PRECISION
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT 2 * 6371 * asin(sqrt(
    power(sin(radians(lat2 - lat1) / 2), 2)
    + cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2)
  ));
$$;

-- Le chauffeur connecté peut-il voir / répondre aux demandes de ce type ?
CREATE FUNCTION public.is_eligible_driver(p_vehicle_type TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.drivers d
    WHERE d.id = public.current_phone()
      AND d.disponible
      AND d.type_vehicule = p_vehicle_type
      AND public.has_active_access(d.id)
  );
$$;

-- Le chauffeur a-t-il déjà une course en cours ?
CREATE FUNCTION public.driver_is_busy(p_driver_id TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.rides
    WHERE driver_id = p_driver_id AND status IN ('accepted', 'arrived', 'in_progress')
  );
$$;


-- ════════════════════════════════════════════════════════════
--  5. ACTIONS (appelées par l'application)
-- ════════════════════════════════════════════════════════════

-- Prix indicatif pour un trajet (affiché au passager, qui peut l'ajuster)
-- La distance routière est estimée à 1,3 × la distance à vol d'oiseau.
CREATE FUNCTION public.suggest_price(p_vehicle_type TEXT, p_distance_km NUMERIC)
RETURNS INTEGER
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT GREATEST(
    public.cfg_int('prix_min_' || p_vehicle_type, 500),
    (ceil((public.cfg_int('prix_base_' || p_vehicle_type, 300)
          + public.cfg_int('prix_km_'  || p_vehicle_type, 200) * p_distance_km) / 50.0) * 50)::INTEGER
  );
$$;

-- 1. Le passager publie sa demande
CREATE FUNCTION public.create_ride_request(
  p_vehicle_type TEXT,
  p_pickup_lat   DOUBLE PRECISION,
  p_pickup_lng   DOUBLE PRECISION,
  p_pickup_label TEXT,
  p_dest_lat     DOUBLE PRECISION,
  p_dest_lng     DOUBLE PRECISION,
  p_dest_label   TEXT,
  p_price        INTEGER,
  p_comment      TEXT DEFAULT NULL
)
RETURNS public.rides
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_phone TEXT := public.current_phone();
  v_pax   public.passengers;
  v_dist  NUMERIC;
  v_min   INTEGER;
  v_ride  public.rides;
BEGIN
  SELECT * INTO v_pax FROM public.passengers WHERE telephone = v_phone;
  IF NOT FOUND THEN RAISE EXCEPTION 'Profil passager introuvable'; END IF;
  IF p_vehicle_type NOT IN ('car', 'moto') THEN RAISE EXCEPTION 'Type de véhicule invalide'; END IF;
  IF p_pickup_lat IS NULL OR p_dest_lat IS NULL THEN RAISE EXCEPTION 'Départ et destination requis'; END IF;

  v_dist := round((public.distance_km(p_pickup_lat, p_pickup_lng, p_dest_lat, p_dest_lng) * 1.3)::NUMERIC, 2);
  IF v_dist < 0.2 THEN RAISE EXCEPTION 'Destination trop proche du départ'; END IF;
  IF v_dist > 150 THEN RAISE EXCEPTION 'Destination trop éloignée'; END IF;

  v_min := public.cfg_int('prix_min_' || p_vehicle_type, 500);
  IF p_price IS NULL OR p_price < v_min THEN
    RAISE EXCEPTION 'PRIX_TROP_BAS:%', v_min;
  END IF;

  -- Une seule demande active à la fois : on clôt les anciennes
  UPDATE public.rides SET status = 'cancelled', cancelled_by = 'passenger'
  WHERE passenger_id = v_phone AND status IN ('searching', 'pending');

  IF EXISTS (SELECT 1 FROM public.rides
             WHERE passenger_id = v_phone AND status IN ('accepted', 'arrived', 'in_progress')) THEN
    RAISE EXCEPTION 'Vous avez déjà une course en cours';
  END IF;

  INSERT INTO public.rides (
    passenger_id, status, vehicle_type,
    passenger_lat, passenger_lng, pickup_label,
    dest_lat, dest_lng, dest_label, distance_km,
    proposed_price, comment,
    passenger_prenom, passenger_rating, passenger_avatar,
    expires_at
  ) VALUES (
    v_phone, 'searching', p_vehicle_type,
    p_pickup_lat, p_pickup_lng, left(p_pickup_label, 160),
    p_dest_lat, p_dest_lng, left(p_dest_label, 160), v_dist,
    p_price, NULLIF(left(trim(p_comment), 200), ''),
    v_pax.prenom, v_pax.rating_avg, v_pax.avatar_url,
    now() + make_interval(mins => public.cfg_int('duree_recherche_min', 10))
  )
  RETURNING * INTO v_ride;

  RETURN v_ride;
END;
$$;

-- Le passager augmente son prix pendant la recherche
CREATE FUNCTION public.raise_ride_price(p_ride_id UUID, p_price INTEGER)
RETURNS public.rides
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ride public.rides;
BEGIN
  UPDATE public.rides
  SET proposed_price = p_price,
      expires_at = now() + make_interval(mins => public.cfg_int('duree_recherche_min', 10))
  WHERE id = p_ride_id
    AND passenger_id = public.current_phone()
    AND status = 'searching'
    AND p_price > proposed_price
  RETURNING * INTO v_ride;

  IF v_ride IS NULL THEN RAISE EXCEPTION 'Modification impossible'; END IF;

  -- Les offres inférieures au nouveau prix ne tiennent plus
  UPDATE public.ride_offers SET status = 'declined'
  WHERE ride_id = p_ride_id AND status = 'pending' AND price < p_price;

  RETURN v_ride;
END;
$$;

-- 2. Le chauffeur répond : prix du passager ou contre-offre (jamais en dessous)
CREATE FUNCTION public.make_ride_offer(p_ride_id UUID, p_price INTEGER, p_eta_min INTEGER DEFAULT NULL)
RETURNS public.ride_offers
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_phone TEXT := public.current_phone();
  v_ride  public.rides;
  v_drv   public.drivers;
  v_offer public.ride_offers;
BEGIN
  SELECT * INTO v_ride FROM public.rides WHERE id = p_ride_id;
  IF v_ride IS NULL OR v_ride.status <> 'searching' OR v_ride.expires_at < now() THEN
    RAISE EXCEPTION 'DEMANDE_INDISPONIBLE';
  END IF;
  IF NOT public.is_eligible_driver(v_ride.vehicle_type) THEN
    RAISE EXCEPTION 'Vous devez être en service avec le bon type de véhicule';
  END IF;
  IF public.driver_is_busy(v_phone) THEN
    RAISE EXCEPTION 'Terminez d''abord votre course en cours';
  END IF;
  IF p_price IS NULL OR p_price < v_ride.proposed_price THEN
    RAISE EXCEPTION 'Le prix ne peut pas être inférieur à celui du passager';
  END IF;
  IF p_price > v_ride.proposed_price * 3 THEN
    RAISE EXCEPTION 'Contre-offre trop élevée';
  END IF;

  SELECT * INTO v_drv FROM public.drivers WHERE id = v_phone;
  IF v_drv.lat IS NOT NULL AND public.distance_km(v_drv.lat, v_drv.lng, v_ride.passenger_lat, v_ride.passenger_lng)
       > public.cfg_int('rayon_recherche_km', 5) THEN
    RAISE EXCEPTION 'Vous êtes trop loin du passager';
  END IF;

  INSERT INTO public.ride_offers (ride_id, driver_id, price, eta_min, status, expires_at)
  VALUES (p_ride_id, v_phone, p_price, p_eta_min, 'pending',
          now() + make_interval(secs => public.cfg_int('duree_offre_sec', 60)))
  ON CONFLICT (ride_id, driver_id) DO UPDATE SET
    price      = EXCLUDED.price,
    eta_min    = EXCLUDED.eta_min,
    status     = 'pending',
    created_at = now(),
    expires_at = EXCLUDED.expires_at
  RETURNING * INTO v_offer;

  RETURN v_offer;
END;
$$;

-- Demandes visibles par le chauffeur connecté (sans le numéro du passager),
-- dans son rayon, avec sa propre offre éventuelle
CREATE FUNCTION public.get_open_requests()
RETURNS TABLE (
  id                 UUID,
  vehicle_type       TEXT,
  pickup_label       TEXT,
  pickup_lat         DOUBLE PRECISION,
  pickup_lng         DOUBLE PRECISION,
  dest_label         TEXT,
  dest_lat           DOUBLE PRECISION,
  dest_lng           DOUBLE PRECISION,
  distance_km        NUMERIC,
  proposed_price     INTEGER,
  comment            TEXT,
  passenger_prenom   TEXT,
  passenger_rating   NUMERIC,
  passenger_avatar   TEXT,
  created_at         TIMESTAMPTZ,
  expires_at         TIMESTAMPTZ,
  distance_to_pickup DOUBLE PRECISION,
  my_offer_price     INTEGER,
  my_offer_status    TEXT,
  my_offer_expires   TIMESTAMPTZ
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH me AS (
    SELECT d.* FROM public.drivers d
    WHERE d.id = public.current_phone()
      AND d.disponible
      AND public.has_active_access(d.id)
  )
  SELECT r.id, r.vehicle_type, r.pickup_label, r.passenger_lat, r.passenger_lng,
         r.dest_label, r.dest_lat, r.dest_lng, r.distance_km, r.proposed_price, r.comment,
         r.passenger_prenom, r.passenger_rating, r.passenger_avatar, r.created_at, r.expires_at,
         CASE WHEN me.lat IS NULL THEN NULL
              ELSE public.distance_km(me.lat, me.lng, r.passenger_lat, r.passenger_lng) END,
         o.price, o.status, o.expires_at
  FROM me
  JOIN public.rides r
    ON r.status = 'searching'
   AND r.expires_at > now()
   AND r.vehicle_type = me.type_vehicule
   AND r.passenger_id <> me.id
  LEFT JOIN public.ride_offers o ON o.ride_id = r.id AND o.driver_id = me.id
  WHERE me.lat IS NULL
     OR public.distance_km(me.lat, me.lng, r.passenger_lat, r.passenger_lng)
        <= public.cfg_int('rayon_recherche_km', 5)
  ORDER BY r.created_at DESC
  LIMIT 30;
$$;

-- Le chauffeur retire son offre
CREATE FUNCTION public.withdraw_ride_offer(p_ride_id UUID)
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  UPDATE public.ride_offers SET status = 'withdrawn'
  WHERE ride_id = p_ride_id AND driver_id = public.current_phone() AND status = 'pending';
$$;

-- 3. Le passager choisit une offre
CREATE FUNCTION public.accept_ride_offer(p_offer_id UUID)
RETURNS public.rides
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_offer public.ride_offers;
  v_ride  public.rides;
BEGIN
  SELECT * INTO v_offer FROM public.ride_offers WHERE id = p_offer_id FOR UPDATE;
  IF v_offer IS NULL OR v_offer.status <> 'pending' OR v_offer.expires_at < now() THEN
    RAISE EXCEPTION 'OFFRE_EXPIREE';
  END IF;

  SELECT * INTO v_ride FROM public.rides WHERE id = v_offer.ride_id FOR UPDATE;
  IF v_ride.passenger_id IS DISTINCT FROM public.current_phone() OR v_ride.status <> 'searching' THEN
    RAISE EXCEPTION 'Course indisponible';
  END IF;
  IF public.driver_is_busy(v_offer.driver_id) THEN
    UPDATE public.ride_offers SET status = 'expired' WHERE id = p_offer_id;
    RAISE EXCEPTION 'OFFRE_EXPIREE';
  END IF;

  UPDATE public.rides SET
    driver_id   = v_offer.driver_id,
    final_price = v_offer.price,
    status      = 'accepted',
    accepted_at = now()
  WHERE id = v_ride.id
  RETURNING * INTO v_ride;

  UPDATE public.ride_offers SET status = 'accepted' WHERE id = p_offer_id;
  UPDATE public.ride_offers SET status = 'declined'
  WHERE ride_id = v_ride.id AND id <> p_offer_id AND status = 'pending';

  -- Les autres offres en attente de ce chauffeur tombent
  UPDATE public.ride_offers SET status = 'withdrawn'
  WHERE driver_id = v_offer.driver_id AND ride_id <> v_ride.id AND status = 'pending';

  RETURN v_ride;
END;
$$;

-- 4. Avancement de la course (chauffeur) et annulation (les deux)
CREATE FUNCTION public.advance_ride(p_ride_id UUID, p_status TEXT)
RETURNS public.rides
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_phone TEXT := public.current_phone();
  v_ride  public.rides;
  v_role  TEXT;
BEGIN
  SELECT * INTO v_ride FROM public.rides WHERE id = p_ride_id FOR UPDATE;
  IF v_ride IS NULL THEN RAISE EXCEPTION 'Course introuvable'; END IF;

  IF v_ride.driver_id = v_phone THEN v_role := 'driver';
  ELSIF v_ride.passenger_id = v_phone THEN v_role := 'passenger';
  ELSE RAISE EXCEPTION 'Accès refusé';
  END IF;

  IF v_role = 'driver' AND (
       (v_ride.status = 'accepted'    AND p_status IN ('arrived', 'cancelled'))
    OR (v_ride.status = 'arrived'     AND p_status IN ('in_progress', 'cancelled'))
    OR (v_ride.status = 'in_progress' AND p_status = 'completed')
  ) OR v_role = 'passenger' AND (
       (v_ride.status IN ('searching', 'pending', 'accepted', 'arrived') AND p_status = 'cancelled')
  ) THEN
    UPDATE public.rides SET
      status       = p_status,
      cancelled_by = CASE WHEN p_status = 'cancelled' THEN v_role END,
      completed_at = CASE WHEN p_status = 'completed' THEN now() END
    WHERE id = p_ride_id
    RETURNING * INTO v_ride;

    IF p_status = 'cancelled' THEN
      UPDATE public.ride_offers SET status = 'declined' WHERE ride_id = p_ride_id AND status = 'pending';
    END IF;
    RETURN v_ride;
  END IF;

  RAISE EXCEPTION 'Changement de statut non autorisé (% → %)', v_ride.status, p_status;
END;
$$;

-- Le passager laisse expirer sa recherche (appelé par l'application)
CREATE FUNCTION public.expire_ride_request(p_ride_id UUID)
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  UPDATE public.rides SET status = 'expired', cancelled_by = 'system'
  WHERE id = p_ride_id AND passenger_id = public.current_phone()
    AND status = 'searching' AND expires_at <= now() + INTERVAL '5 seconds';
$$;


-- ════════════════════════════════════════════════════════════
--  6. RÈGLES D'ACCÈS
-- ════════════════════════════════════════════════════════════

-- Lecture des courses inchangée (passager, chauffeur attribué, admin).
-- Les chauffeurs voient les demandes en cours via get_open_requests(),
-- qui ne renvoie PAS le numéro du passager.

-- Les nouvelles courses passent par create_ride_request()
DROP POLICY rides_insert ON public.rides;
REVOKE INSERT ON public.rides FROM authenticated;

-- Les statuts passent uniquement par les fonctions du serveur
-- (advance_ride, accept_ride_offer, …) : plus de modification directe.
REVOKE UPDATE ON public.rides FROM authenticated;
DROP POLICY rides_update ON public.rides;

-- Le garde-fou de la 001 ne s'applique qu'aux modifications directes ;
-- les fonctions du serveur (propriétaire postgres) font leurs propres contrôles.
CREATE OR REPLACE FUNCTION public.rides_guard_status()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') AND NEW.status IS DISTINCT FROM OLD.status
     AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Changement de statut non autorisé';
  END IF;
  RETURN NEW;
END;
$$;

DROP POLICY rides_delete ON public.rides;
CREATE POLICY rides_delete ON public.rides FOR DELETE TO authenticated
  USING (
    (driver_id = (SELECT public.current_phone()) OR passenger_id = (SELECT public.current_phone()))
    AND status IN ('rejected', 'cancelled', 'expired')
  );

ALTER TABLE public.ride_offers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ride_offers FROM anon, authenticated;
GRANT SELECT ON public.ride_offers TO authenticated;

-- Offres : le chauffeur voit les siennes, le passager celles de sa course
CREATE POLICY ride_offers_select ON public.ride_offers FOR SELECT TO authenticated
  USING (
    driver_id = (SELECT public.current_phone())
    OR EXISTS (SELECT 1 FROM public.rides r
               WHERE r.id = ride_offers.ride_id AND r.passenger_id = (SELECT public.current_phone()))
    OR (SELECT public.is_admin())
  );


-- ════════════════════════════════════════════════════════════
--  7. DROITS D'EXÉCUTION ET TEMPS RÉEL
-- ════════════════════════════════════════════════════════════
REVOKE EXECUTE ON FUNCTION
  public.cfg_int(TEXT, INTEGER),
  public.distance_km(DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION),
  public.is_eligible_driver(TEXT),
  public.driver_is_busy(TEXT),
  public.suggest_price(TEXT, NUMERIC),
  public.create_ride_request(TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, INTEGER, TEXT),
  public.raise_ride_price(UUID, INTEGER),
  public.make_ride_offer(UUID, INTEGER, INTEGER),
  public.withdraw_ride_offer(UUID),
  public.accept_ride_offer(UUID),
  public.advance_ride(UUID, TEXT),
  public.expire_ride_request(UUID),
  public.get_open_requests()
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.is_eligible_driver(TEXT)  TO authenticated;
GRANT EXECUTE ON FUNCTION public.suggest_price(TEXT, NUMERIC) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_ride_request(TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, INTEGER, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.raise_ride_price(UUID, INTEGER)          TO authenticated;
GRANT EXECUTE ON FUNCTION public.make_ride_offer(UUID, INTEGER, INTEGER)  TO authenticated;
GRANT EXECUTE ON FUNCTION public.withdraw_ride_offer(UUID)                TO authenticated;
GRANT EXECUTE ON FUNCTION public.accept_ride_offer(UUID)                  TO authenticated;
GRANT EXECUTE ON FUNCTION public.advance_ride(UUID, TEXT)                 TO authenticated;
GRANT EXECUTE ON FUNCTION public.expire_ride_request(UUID)                TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_open_requests()                      TO authenticated;

ALTER TABLE public.ride_offers REPLICA IDENTITY FULL;
ALTER PUBLICATION supabase_realtime ADD TABLE public.ride_offers;

COMMIT;

SELECT 'Courses avec prix proposé et offres chauffeurs : prêt ✅' AS statut;
