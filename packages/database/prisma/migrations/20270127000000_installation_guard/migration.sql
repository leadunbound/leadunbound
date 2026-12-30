-- R-39. A restored database must not serve what was withdrawn or erased after its backup. The application counts up
-- here and keeps the same number in a marker outside the database; a database that went back shows a lower one.
CREATE TABLE installation_state (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  epoch uuid NOT NULL DEFAULT gen_random_uuid(),
  sequence bigint NOT NULL DEFAULT 0,
  -- Set by an operator's command: the next check accepts this database. Short-lived, so a backup cannot carry it.
  adopt_until timestamptz
);
ALTER TABLE installation_state ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION installation_read() RETURNS TABLE(epoch uuid, sequence bigint, adopt boolean, used boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  INSERT INTO installation_state DEFAULT VALUES ON CONFLICT DO NOTHING;
  RETURN QUERY SELECT s.epoch, s.sequence, coalesce(s.adopt_until > clock_timestamp(), false), EXISTS (SELECT 1 FROM users)
    FROM installation_state s;
END $$;

-- Only forwards. Returns the new number.
CREATE FUNCTION installation_advance(p_adopted boolean) RETURNS bigint LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
  UPDATE installation_state SET sequence = sequence + 1, adopt_until = CASE WHEN p_adopted THEN NULL ELSE adopt_until END
  RETURNING sequence
$$;

REVOKE ALL ON FUNCTION installation_read(), installation_advance(boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION installation_read(), installation_advance(boolean) TO osp_app, osp_worker;
