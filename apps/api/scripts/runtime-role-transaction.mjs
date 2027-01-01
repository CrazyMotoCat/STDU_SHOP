// The caller owns a connected session. There is deliberately no command-line or
// env-only path into this helper. The proof runs on the same connection as DDL.
export async function prepareRuntimeRole(client, runtimePassword, verify) {
  if (
    typeof verify !== 'function' ||
    typeof runtimePassword !== 'string' ||
    runtimePassword.length < 32
  )
    throw new Error(
      'Runtime role preparation requires an authorized local target.',
    );
  await client.query('BEGIN');
  let refusal;
  try {
    await verify(client);
    await client.query("SELECT set_config('stdu.runtime_password', $1, true)", [
      runtimePassword,
    ]);
    await client.query(`
    DO $role$
    DECLARE
      runtime_role_oid oid;
    BEGIN
      SELECT oid INTO runtime_role_oid FROM pg_roles WHERE rolname = 'stdu_runtime';
      IF runtime_role_oid IS NOT NULL THEN
        IF EXISTS (
          SELECT 1
          FROM pg_auth_members
          WHERE member = runtime_role_oid OR roleid = runtime_role_oid
        ) THEN
          RAISE EXCEPTION 'stdu_runtime has role memberships; review and remove them explicitly before provisioning';
        END IF;
        IF EXISTS (
          SELECT 1
          FROM pg_shdepend
          WHERE refclassid = 'pg_authid'::regclass
            AND refobjid = runtime_role_oid
            AND deptype IN ('a', 'i', 'o', 'r')
        ) THEN
          RAISE EXCEPTION 'stdu_runtime has object ownership or privileges; review and remove them explicitly before provisioning';
        END IF;
        EXECUTE format(
          'ALTER ROLE stdu_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD %L',
          current_setting('stdu.runtime_password')
        );
      ELSE
        EXECUTE format(
          'CREATE ROLE stdu_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD %L',
          current_setting('stdu.runtime_password')
        );
      END IF;
    END;
    $role$;
  `);
    const role = await client.query(`
    SELECT rolsuper, rolcreatedb, rolcreaterole, rolinherit, rolreplication, rolbypassrls
    FROM pg_roles WHERE rolname = 'stdu_runtime'
  `);
    const memberships = await client.query(`
    SELECT 1 FROM pg_auth_members
    WHERE member = (SELECT oid FROM pg_roles WHERE rolname = 'stdu_runtime')
       OR roleid = (SELECT oid FROM pg_roles WHERE rolname = 'stdu_runtime')
    LIMIT 1
  `);
    const attributes = role.rows[0];
    if (
      !attributes ||
      attributes.rolsuper ||
      attributes.rolcreatedb ||
      attributes.rolcreaterole ||
      attributes.rolinherit ||
      attributes.rolreplication ||
      attributes.rolbypassrls ||
      memberships.rowCount !== 0
    )
      throw new Error(
        'stdu_runtime did not reach the required restricted role state.',
      );
    await verify(client);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    if (
      error?.code === 'P0001' &&
      (error.message.includes('stdu_runtime has role memberships') ||
        error.message.includes(
          'stdu_runtime has object ownership or privileges',
        ))
    )
      refusal =
        'Runtime role provisioning refused existing membership, ownership, or privileges. Review and remove that state explicitly before retrying.';
    else
      refusal =
        'Runtime role preparation failed or the verified target changed.';
  }
  // SQL and parameters from pg errors are deliberately not propagated.
  if (refusal) throw new Error(refusal);
}
