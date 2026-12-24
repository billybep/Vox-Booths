import { describe, expect, test } from 'bun:test'
import { assertMigrationPolicy, loadMigrations } from '../db/migration-plan'
const fn = (body: string, options = 'LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, voxbazaar, pg_temp', tag = '$fn$') =>
  'CREATE FUNCTION voxbazaar.probe() RETURNS trigger ' + options + ' AS ' + tag + '\n' + body + '\n' + tag + ';'
const ok = 'BEGIN RETURN NEW; END'
describe('SQL-aware migration policy: PR 47 security regressions', () => {
  test.each([
    ['untrusted trailing schema', fn(ok, 'LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, voxbazaar, pg_temp, public')],
    ['comment-only pin', fn(ok, 'LANGUAGE plpgsql SECURITY DEFINER /* SET search_path = pg_catalog, voxbazaar, pg_temp */')],
    ['comment between SECURITY and DEFINER', fn(ok, 'LANGUAGE plpgsql SECURITY/*gap*/DEFINER')],
    ['single-quoted SQL function', "CREATE FUNCTION voxbazaar.probe() RETURNS integer LANGUAGE sql SECURITY DEFINER AS 'SELECT 1';"],
    ['EXECUTE following dash-dash string', fn("BEGIN\n PERFORM length('--'); EXECUTE 'SELECT 1';\n RETURN NEW; END")],
    ['TRUNCATE following dash-dash string', fn("BEGIN\n PERFORM length('--'); TRUNCATE voxbazaar.probe;\n RETURN NEW; END")],
    ['DELETE with block comment', 'DELETE/**/FROM voxbazaar.probe;'],
    ['nested comments between DELETE and FROM', 'DELETE/* outer /* nested */ end */FROM voxbazaar.probe;'],
    ['unterminated comment', 'SELECT 1; /*'],
    ['unterminated string', "SELECT 'bad;"],
    ['unterminated identifier', 'SELECT "bad;'],
    ['unterminated dollar body', 'CREATE FUNCTION voxbazaar.probe() RETURNS void LANGUAGE sql AS $a$SELECT 1;'],
    ['unsupported escape string', String.raw`SELECT E'unsafe\';`],
    ['unsupported unicode identifier', String.raw`SELECT U&"name";`],
    ['transaction outside function', fn(ok) + 'BEGIN;'],
    ['anonymous quoted DO body', "DO 'BEGIN NULL; END';"],
    ['procedure form', 'CREATE PROCEDURE voxbazaar.probe() LANGUAGE sql AS $$SELECT 1$$;'],
    ['unknown function language', fn(ok, 'LANGUAGE c')],
    ['function without LANGUAGE', fn(ok, 'SECURITY DEFINER SET search_path = pg_catalog, voxbazaar, pg_temp')],
    ['duplicate search path', fn(ok, 'LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, voxbazaar, pg_temp SET search_path = public')],
    ['changing search path inside function', fn('BEGIN SET search_path = public; RETURN NEW; END')],
    ['set_config inside function', fn("BEGIN PERFORM set_config('search_path','public',true); RETURN NEW; END")],
    ['function without semicolon', fn(ok).slice(0,-1)],
    ['ALTER FUNCTION options', 'ALTER FUNCTION voxbazaar.probe() SECURITY DEFINER;'],
  ])('%s is refused', (_name, sql) => expect(() => assertMigrationPolicy('review.sql', sql)).toThrow('Unsupported destructive/nontransactional migration'))
  test.each([
    ['actual comments', '/* DROP /* TRUNCATE */ COMMIT */ SELECT 1; -- BEGIN'],
    ['quoted values and identifiers', `CREATE TABLE voxbazaar."begin" ("drop" text DEFAULT 'DELETE FROM -- /* $$ ''quote''');`],
    ['dash-dash literal without hidden statement', fn("BEGIN PERFORM length('--'); RETURN NEW; END")],
    ['numeric dollar tag', fn(ok, undefined, '$fn_2$')],
    ['options after body', 'CREATE FUNCTION voxbazaar.probe() RETURNS integer AS $$SELECT 1$$ LANGUAGE sql SECURITY DEFINER SET search_path TO pg_catalog, voxbazaar, pg_temp;'],
    ['comment-separated legitimate pin', fn(ok, 'LANGUAGE plpgsql SECURITY/**/DEFINER SET search_path = pg_catalog,/* trusted */voxbazaar,pg_temp')],
  ])('%s remains supported', (_name, sql) => expect(() => assertMigrationPolicy('review.sql', sql)).not.toThrow())
  test('all checksummed migrations remain supported', async () => expect(await loadMigrations()).toHaveLength(26))   // 7 -> 13: migrations PR 0008-0013; 14: 0014 (PR #93 review); 16: Event Bazaar
})
describe('SQL policy v2 (auth plan proposal): UPDATE ... SET in bodies and row-returning functions', () => {
  const g = (body: string, returns = 'void', options = 'LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, voxbazaar, pg_temp') =>
    'CREATE FUNCTION voxbazaar.probe(p_id text) RETURNS ' + returns + ' ' + options + ' AS $fn$\n' + body + '\n$fn$;'
  test.each([
    ['UPDATE ... SET', g("BEGIN UPDATE voxbazaar.t SET a = 1, b = now() WHERE id = p_id; END")],
    ['UPDATE ... SET after IF ... THEN', g("BEGIN IF p_id IS NOT NULL THEN UPDATE voxbazaar.t SET a = 1 WHERE id = p_id; END IF; END")],
    ['RETURN QUERY UPDATE ... SET ... RETURNING', g("BEGIN RETURN QUERY UPDATE voxbazaar.t m SET a = m.a + 1 WHERE m.id IN (SELECT id FROM voxbazaar.t FOR UPDATE SKIP LOCKED) RETURNING m.id, m.b; END", 'TABLE (id text, b timestamptz)')],
    ['UPDATE with CASE in SET', g("BEGIN UPDATE voxbazaar.t SET a = CASE WHEN a > 1 THEN 0 ELSE a + 1 END WHERE id = p_id; END")],
    ['SQL-language body with two UPDATEs', g("UPDATE voxbazaar.t SET a = 1 WHERE id = p_id; UPDATE voxbazaar.u SET b = 2 WHERE id = p_id;", 'void', 'LANGUAGE sql SET search_path = pg_catalog, voxbazaar, pg_temp')],
    ['RETURNS text', g('BEGIN RETURN p_id; END', 'text')],
    ['RETURNS bigint', g('BEGIN RETURN 1; END', 'bigint')],
    ['RETURNS TABLE with qualified types', g('BEGIN RETURN QUERY SELECT p_id, now(); END', 'TABLE (user_id text, at pg_catalog.timestamptz)')],
  ])('%s is supported', (_name, sql) => expect(() => assertMigrationPolicy('review.sql', sql)).not.toThrow())
  test.each([
    ['SET ROLE after an UPDATE', g("BEGIN UPDATE voxbazaar.t SET a = 1; SET ROLE vb_owner; END")],
    ['SET after THEN', g("BEGIN IF true THEN SET search_path = public; END IF; END")],
    ['SET after ELSE', g("BEGIN IF false THEN NULL; ELSE SET search_path = public; END IF; END")],
    ['SET LOCAL at body start (SQL language)', g('SET LOCAL search_path = public; SELECT 1;', 'void', 'LANGUAGE sql SET search_path = pg_catalog, voxbazaar, pg_temp')],
    ['SET following SELECT ... FOR UPDATE', g("BEGIN PERFORM 1 FROM voxbazaar.t FOR UPDATE; SET ROLE vb_owner; END")],
    ['ALTER ROLE ... SET in a body', g("BEGIN ALTER ROLE vb_app SET search_path = public; END")],
    ['UPDATE pg_settings', g("BEGIN UPDATE pg_settings SET setting = 'public' WHERE name = 'search_path'; END")],
    ['UPDATE pg_catalog.pg_settings', g("BEGIN UPDATE pg_catalog.pg_settings SET setting = 'x' WHERE name = 'work_mem'; END")],
    ['quoted "pg_settings"', g('BEGIN UPDATE "pg_settings" SET setting = 1; END')],
    ['RESET still refused', g('BEGIN UPDATE voxbazaar.t SET a = 1; RESET ROLE; END')],
    ['set_config still refused', g("BEGIN UPDATE voxbazaar.t SET a = set_config('search_path', 'public', true); END")],
    ['RETURNS SETOF', g('BEGIN RETURN; END', 'SETOF voxbazaar.t')],
    ['RETURNS record', g('BEGIN RETURN; END', 'record')],
    ['RETURNS composite row type', g('BEGIN RETURN NULL; END', 'voxbazaar.users')],
    ['RETURNS TABLE with a default', g('BEGIN RETURN; END', "TABLE (a text DEFAULT 'x', b text)")],
    ['RETURNS TABLE without columns', g('BEGIN RETURN; END', 'TABLE ()')],
    ['RETURNS TABLE with a subquery type', g('BEGIN RETURN; END', 'TABLE (a text, b (SELECT 1))')],
    ['ON CONFLICT DO UPDATE SET (DO stays refused)', g("BEGIN INSERT INTO voxbazaar.t VALUES (1) ON CONFLICT (id) DO UPDATE SET a = 1; END")],
  ])('%s is still refused', (_name, sql) => expect(() => assertMigrationPolicy('review.sql', sql)).toThrow('Unsupported destructive/nontransactional migration'))
})
describe('Migrations 0008-0013 (official since the migrations PR; previously candidates on db/revision-11)', () => {
  test('are in the manifest in order and pass the repository SQL policy', async () => {
    const migrations = await loadMigrations()
    expect(migrations.slice(7).map(m => m.name)).toEqual(['0008_staff_identity_additive.sql', '0009_session_lineage_auth_hardening.sql',
      '0010_revoke_direct_auth_writes.sql', '0011_password_reset_cutover.sql', '0012_connect_account_operations.sql',
      '0013_staff_mfa_lock_and_row_validation.sql', '0014_audit_log_email_privacy.sql', '0015_bazaar_events.sql',
      '0016_event_booths_and_claims.sql', '0017_shop_store_hours.sql', '0018_follows_and_reminders.sql', '0019_review_photos.sql', '0020_bazaar_day_details.sql', '0021_live_booths_and_push.sql', '0022_shipping_shippo.sql', '0023_seller_subscriptions.sql', '0024_seller_disputes.sql', '0025_connect_provider_errors.sql', '0026_connect_operation_clearances.sql'])
    for (const m of migrations) expect(() => assertMigrationPolicy(m.name, m.sql)).not.toThrow()
  })
})
describe('0014 audit_log email privacy (PR #93 review; owner decision 2026-11-24: every address in audit_log)', () => {
  test('masks every audit row through one trigger, rewrites earlier rows, and adds outbox_health for vb_mailer only', async () => {
    const sql = (await loadMigrations()).find(m => m.id === '0014')!.sql
    const code = sql.split('\n').filter(l => !l.trimStart().startsWith('--')).join('\n')
    expect(code.match(/CREATE (?:OR REPLACE )?FUNCTION voxbazaar\.\w+/g)).toEqual(['CREATE FUNCTION voxbazaar.mask_email',
      'CREATE FUNCTION voxbazaar.mask_emails', 'CREATE FUNCTION voxbazaar.audit_log_mask_emails',
      'CREATE OR REPLACE FUNCTION voxbazaar.claim_outbox', 'CREATE OR REPLACE FUNCTION voxbazaar.fail_outbox', 'CREATE FUNCTION voxbazaar.outbox_health'])
    // One BEFORE INSERT OR UPDATE trigger covers every writer (SQL functions and the API); the UPDATE re-fires it for old rows.
    expect(code).toContain('CREATE TRIGGER audit_log_mask_emails BEFORE INSERT OR UPDATE OF actor, action ON voxbazaar.audit_log')
    expect(code).toContain("UPDATE voxbazaar.audit_log SET actor = actor, action = action WHERE strpos(actor, '@') > 0 OR strpos(action, '@') > 0;")
    // The outbox "gave up" rows name the outbox row and a masked address.
    expect(code).not.toMatch(/\) to ' \|\| \w+\.to_email/)
    expect(code.match(/'\): outbox ' \|\| \w+\.id \|\| ' to ' \|\| voxbazaar\.mask_email\(\w+\.to_email\)/g)).toHaveLength(2)
    expect(code.match(/GRANT [^;]*;/g)).toEqual(['GRANT EXECUTE ON FUNCTION voxbazaar.outbox_health() TO vb_mailer;'])
    expect(code.match(/REVOKE [^;]*;/g)).toEqual(['REVOKE ALL ON FUNCTION voxbazaar.mask_email(text) FROM PUBLIC;',
      'REVOKE ALL ON FUNCTION voxbazaar.mask_emails(text) FROM PUBLIC;', 'REVOKE ALL ON FUNCTION voxbazaar.audit_log_mask_emails() FROM PUBLIC;',
      'REVOKE ALL ON FUNCTION voxbazaar.outbox_health() FROM PUBLIC;'])
  })
})
describe('SQL policy v3 (AI cross-session review of revision 5, finding F4)', () => {
  const body = (b: string) => `CREATE FUNCTION voxbazaar.p() RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, voxbazaar, pg_temp AS $fn$\nBEGIN ${b} END\n$fn$;`
  test.each([
    ['UPDATE qualified', body('UPDATE voxbazaar.t SET a = 1;')],
    ['UPDATE unqualified', body('UPDATE t SET a = 1;')],
    ['UPDATE with alias', body('UPDATE voxbazaar.t x SET a = 1 WHERE x.id = 1;')],
    ['UPDATE with AS alias', body('UPDATE voxbazaar.t AS x SET a = 1;')],
    ['UPDATE ONLY', body('UPDATE ONLY voxbazaar.t SET a = 1;')],
    ['RETURN QUERY UPDATE', body('RETURN QUERY UPDATE voxbazaar.t m SET a = 1 RETURNING m.a;')],
    ['quoted keyword as a column name', 'CREATE TABLE voxbazaar.q ("drop" text, "owner" text);'],
    ['object GRANT', 'GRANT SELECT ON voxbazaar.t TO vb_app;'],
  ])('%s is accepted', (_n, sql) => expect(() => assertMigrationPolicy('v3.sql', sql)).not.toThrow())
  test.each([
    ['ALTER ROUTINE in a body (parameter named update)', body('ALTER ROUTINE voxbazaar.victim(update text) SET search_path = public;')],
    ['quoted "set_config" in a body', body(`PERFORM pg_catalog."set_config"('search_path', 'public', true);`)],
    ['query_to_xml dynamic SQL', body(`PERFORM query_to_xml('SELECT 1', true, true, '');`)],
    ['cursor_to_xml', body(`PERFORM cursor_to_xml(c, 1, true, true, '');`)],
    ['second SET after an UPDATE statement', body('UPDATE voxbazaar.t SET a = 1; SET search_path = public;')],
    ['SET inside an UPDATE subquery position', body('UPDATE voxbazaar.t SET a = (SELECT 1) SET b = 2;')],
    ['CREATE inside a body', body('CREATE TABLE voxbazaar.x (a int);')],
    ['GRANT inside a body', body('GRANT SELECT ON voxbazaar.t TO vb_app;')],
    ['ALTER TABLE inside a body', body('ALTER TABLE voxbazaar.t DISABLE TRIGGER g;')],
    ['top-level SET ROLE', 'SET ROLE vb_app;'],
    ['top-level SET search_path', 'SET search_path = public;'],
    ['top-level RESET ROLE', 'RESET ROLE;'],
    ['top-level set_config', "SELECT set_config('role', 'vb_app', false);"],
    ['MERGE ... DELETE', 'MERGE INTO voxbazaar.t USING voxbazaar.u ON true WHEN MATCHED THEN DELETE;'],
    ['ALTER ROUTINE', 'ALTER ROUTINE voxbazaar.f() RESET search_path;'],
    ['ALTER TABLE DISABLE TRIGGER', 'ALTER TABLE voxbazaar.t DISABLE TRIGGER g;'],
    ['ALTER TABLE OWNER TO', 'ALTER TABLE voxbazaar.t OWNER TO vb_app;'],
    ['role membership GRANT', 'GRANT vb_owner TO vb_app;'],
    ['CREATE ROLE', 'CREATE ROLE x;'],
    ['CREATE POLICY', 'CREATE POLICY p ON voxbazaar.t USING (true);'],
    ['CREATE VIEW', 'CREATE VIEW voxbazaar.v AS SELECT 1;'],
    ['ALTER ROLE', 'ALTER ROLE vb_app SET search_path = public;'],
    ['COPY', 'COPY voxbazaar.t FROM STDIN;'],
  ])('%s is refused', (_n, sql) => expect(() => assertMigrationPolicy('v3.sql', sql)).toThrow('Unsupported destructive/nontransactional migration'))
})
describe('SQL policy v4 (AI cross-session re-review finding L-1)', () => {
  test.each([
    ['ADD COLUMN', 'ALTER TABLE voxbazaar.t ADD COLUMN c text;'],
    ['ADD CONSTRAINT with ON DELETE SET NULL inside', 'ALTER TABLE voxbazaar.t ADD CONSTRAINT f FOREIGN KEY (a) REFERENCES voxbazaar.u (id) ON DELETE SET NULL;'],
    ['two ADD subcommands', 'ALTER TABLE voxbazaar.t ADD COLUMN a text, ADD CONSTRAINT c CHECK (a <> \'x\');'],
    ['unqualified target', 'ALTER TABLE t ADD COLUMN c text;'],
    ['VALIDATE CONSTRAINT', 'ALTER TABLE voxbazaar.t VALIDATE CONSTRAINT c;'],
    ['ENABLE ROW LEVEL SECURITY', 'ALTER TABLE voxbazaar.t ENABLE ROW LEVEL SECURITY;'],
    ['index on voxbazaar', 'CREATE INDEX i ON voxbazaar.t (a);'],
    ['trigger on voxbazaar', 'CREATE TRIGGER g BEFORE UPDATE ON voxbazaar.t FOR EACH ROW EXECUTE FUNCTION voxbazaar.f();'],
    ['GRANT on a voxbazaar function', 'GRANT EXECUTE ON FUNCTION voxbazaar.f(text, text) TO vb_app;'],
    ['GRANT USAGE ON SCHEMA voxbazaar', 'GRANT USAGE ON SCHEMA voxbazaar TO vb_mailer;'],
    ['REVOKE ON ALL TABLES IN SCHEMA (removes privileges)', 'REVOKE ALL ON ALL TABLES IN SCHEMA voxbazaar FROM PUBLIC;'],
    ['ALTER DEFAULT PRIVILEGES ... REVOKE', 'ALTER DEFAULT PRIVILEGES FOR ROLE vb_owner IN SCHEMA voxbazaar REVOKE ALL ON TABLES FROM PUBLIC;'],
  ])('%s is accepted', (_n, sql) => expect(() => assertMigrationPolicy('v4.sql', sql)).not.toThrow())
  test.each([
    ['ENABLE ALWAYS TRIGGER', 'ALTER TABLE voxbazaar.users ENABLE ALWAYS TRIGGER t;'],
    ['ENABLE REPLICA TRIGGER', 'ALTER TABLE voxbazaar.users ENABLE REPLICA TRIGGER t;'],
    ['NO FORCE ROW LEVEL SECURITY', 'ALTER TABLE voxbazaar.users NO FORCE ROW LEVEL SECURITY;'],
    ['SET SCHEMA', 'ALTER TABLE voxbazaar.users SET SCHEMA public;'],
    ['INHERIT', 'ALTER TABLE voxbazaar.users INHERIT voxbazaar.shops;'],
    ['SET storage parameters', 'ALTER TABLE voxbazaar.users SET (fillfactor = 70);'],
    ['RENAME', 'ALTER TABLE voxbazaar.users RENAME TO accounts;'],
    ['ALTER COLUMN TYPE', 'ALTER TABLE voxbazaar.users ALTER COLUMN email TYPE varchar;'],
    ['a forbidden subcommand after an allowed one', 'ALTER TABLE voxbazaar.users ADD COLUMN x text, ENABLE ALWAYS TRIGGER t;'],
    ['ALTER TABLE in another schema', 'ALTER TABLE public.users ADD COLUMN x text;'],
    ['GRANT ON ALL TABLES IN SCHEMA', 'GRANT ALL ON ALL TABLES IN SCHEMA voxbazaar TO vb_app;'],
    ['GRANT WITH GRANT OPTION', 'GRANT SELECT ON voxbazaar.users TO vb_app WITH GRANT OPTION;'],
    ['GRANT TO PUBLIC', 'GRANT SELECT ON voxbazaar.users TO PUBLIC;'],
    ['GRANT on another schema', 'GRANT SELECT ON public.users TO vb_app;'],
    ['GRANT USAGE ON another schema', 'GRANT USAGE ON SCHEMA public TO vb_app;'],
    ['trigger on another schema', 'CREATE TRIGGER t BEFORE INSERT ON public.foo FOR EACH ROW EXECUTE FUNCTION voxbazaar.f();'],
    ['trigger calling another schema', 'CREATE TRIGGER t BEFORE INSERT ON voxbazaar.foo FOR EACH ROW EXECUTE FUNCTION public.f();'],
    ['index on another schema', 'CREATE INDEX i ON public.foo (a);'],
    ['table in another schema', 'CREATE TABLE public.foo (a int);'],
    ['ALTER DEFAULT PRIVILEGES ... GRANT', 'ALTER DEFAULT PRIVILEGES FOR ROLE vb_owner IN SCHEMA voxbazaar GRANT SELECT ON TABLES TO vb_app;'],
    // Negative controls added after the revision 10 cross-check: spelling, comment and quoting variants of the L-1 gaps.
    ['lower case ENABLE ALWAYS TRIGGER', 'alter table voxbazaar.users enable always trigger t;'],
    ['comment inside ENABLE ALWAYS TRIGGER', 'ALTER TABLE voxbazaar.users ENABLE /* x */ ALWAYS TRIGGER t;'],
    ['ALTER TABLE IF EXISTS', 'ALTER TABLE IF EXISTS voxbazaar.users ENABLE ALWAYS TRIGGER t;'],
    ['ONLY ... NO FORCE ROW LEVEL SECURITY', 'ALTER TABLE ONLY voxbazaar.users NO FORCE ROW LEVEL SECURITY;'],
    ['quoted schema with SET SCHEMA', 'ALTER TABLE "voxbazaar"."users" SET SCHEMA public;'],
    ['NO INHERIT', 'ALTER TABLE voxbazaar.users NO INHERIT voxbazaar.shops;'],
    ['ENABLE TRIGGER ALL', 'ALTER TABLE voxbazaar.users ENABLE TRIGGER ALL;'],
    ['REPLICA IDENTITY', 'ALTER TABLE voxbazaar.users REPLICA IDENTITY FULL;'],
    ['GRANT ... ON TABLE ... WITH GRANT OPTION', 'GRANT SELECT ON TABLE voxbazaar.users TO vb_app WITH GRANT OPTION;'],
    ['GRANT ON ALL FUNCTIONS IN SCHEMA', 'GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA voxbazaar TO vb_app;'],
    ['GRANT to a role list ending in PUBLIC', 'GRANT SELECT ON voxbazaar.users TO vb_app, PUBLIC;'],
    ['GRANT on pg_catalog', 'GRANT SELECT ON pg_catalog.pg_authid TO vb_app;'],
    ['GRANT on an extensions function', 'GRANT EXECUTE ON FUNCTION extensions.hmac(bytea,bytea,text) TO vb_app;'],
    ['GRANT ALL ON SCHEMA voxbazaar (includes CREATE)', 'GRANT ALL ON SCHEMA voxbazaar TO vb_app;'],
    ['GRANT CREATE ON SCHEMA voxbazaar', 'GRANT CREATE ON SCHEMA voxbazaar TO vb_app;'],
    ['GRANT USAGE, CREATE ON SCHEMA voxbazaar', 'GRANT USAGE, CREATE ON SCHEMA voxbazaar TO vb_app;'],
    ['role membership', 'GRANT vb_owner TO vb_app;'],
    ['quoted schema on a trigger table', 'CREATE TRIGGER t BEFORE INSERT ON "public".foo FOR EACH ROW EXECUTE FUNCTION voxbazaar.f();'],
    ['constraint trigger on another schema', 'CREATE CONSTRAINT TRIGGER t AFTER INSERT ON public.foo FOR EACH ROW EXECUTE FUNCTION voxbazaar.f();'],
    ['EXECUTE PROCEDURE spelling', 'CREATE TRIGGER t BEFORE INSERT ON voxbazaar.foo FOR EACH ROW EXECUTE PROCEDURE public.f();'],
    ['UNIQUE INDEX on another schema', 'CREATE UNIQUE INDEX i ON public.foo (a);'],
    ['TEMP table', 'CREATE TEMP TABLE foo (a int);'],
    ['table in pg_temp', 'CREATE TABLE pg_temp.foo (a int);'],
  ])('%s is refused', (_n, sql) => expect(() => assertMigrationPolicy('v4.sql', sql)).toThrow('Unsupported destructive/nontransactional migration'))
})
describe('Policy v5: CREATE POLICY only for vb_app on voxbazaar tables (Bazaar Day migrations 0015-0016)', () => {
  test.each([
    ['SELECT policy with a function call', 'CREATE POLICY p ON voxbazaar.t FOR SELECT TO vb_app USING (status <> \'draft\' OR voxbazaar.bazaar_staff_actor());'],
    ['unqualified table, WITH CHECK', 'CREATE POLICY p ON t FOR INSERT TO vb_app WITH CHECK (voxbazaar.bazaar_staff_actor());'],
    ['UPDATE with USING and WITH CHECK', 'CREATE POLICY p ON voxbazaar.t FOR UPDATE TO vb_app USING (true) WITH CHECK (true);'],
    ['subquery in USING', 'CREATE POLICY p ON voxbazaar.t FOR SELECT TO vb_app USING (shop_id IN (SELECT s.id FROM voxbazaar.shops s WHERE s.owner_id = voxbazaar.bazaar_actor_id()));'],
  ])('%s is supported', (_name, sql) => expect(() => assertMigrationPolicy('policy.sql', sql)).not.toThrow())
  test.each([
    ['no TO clause (defaults to PUBLIC)', 'CREATE POLICY p ON voxbazaar.t FOR SELECT USING (true);'],
    ['TO PUBLIC', 'CREATE POLICY p ON voxbazaar.t FOR SELECT TO public USING (true);'],
    ['another role', 'CREATE POLICY p ON voxbazaar.t FOR SELECT TO vb_mailer USING (true);'],
    ['two roles', 'CREATE POLICY p ON voxbazaar.t FOR SELECT TO vb_app, vb_mailer USING (true);'],
    ['vb_app then PUBLIC', 'CREATE POLICY p ON voxbazaar.t FOR SELECT TO vb_app, public USING (true);'],
    ['CURRENT_USER', 'CREATE POLICY p ON voxbazaar.t FOR SELECT TO current_user USING (true);'],
    ['another schema', 'CREATE POLICY p ON auth.users FOR SELECT TO vb_app USING (true);'],
    ['forbidden keyword in the expression', 'CREATE POLICY p ON voxbazaar.t FOR SELECT TO vb_app USING (set_config(\'a\', \'b\', true) IS NULL);'],
    ['ALTER POLICY', 'ALTER POLICY p ON voxbazaar.t TO vb_app;'],
    ['DROP POLICY', 'DROP POLICY p ON voxbazaar.t;'],
    ['CREATE VIEW stays refused', 'CREATE VIEW voxbazaar.v AS SELECT 1;'],
  ])('%s is refused', (_name, sql) => expect(() => assertMigrationPolicy('policy.sql', sql)).toThrow('Unsupported destructive/nontransactional migration'))
})
describe('Bazaar Day migrations 0015-0016 (reworked from Event Bazaar)', () => {
  const sqlOf = async (id: string) => (await loadMigrations()).find(m => m.id === id)!.sql
  const code = (sql: string) => sql.split('\n').filter(l => !l.trimStart().startsWith('--')).join('\n')
  test('no organizer or tenant-application objects remain, and the two Bazaar Day tables have the requested shape', async () => {
    const all = code(await sqlOf('0015')) + code(await sqlOf('0016'))
    expect(all).not.toMatch(/event_organizers|event_tenant_applications|event_actor_valid|event_organizer/)
    const events = (await sqlOf('0015'))
    for (const col of ['slug', 'name', 'theme', 'starts_at', 'ends_at', 'time_zone', 'capacity', 'claim_closes_at', 'status', 'created_by'])
      expect(events).toMatch(new RegExp('\\n  ' + col + '\\s'))
    expect(events).toContain("slug            text NOT NULL UNIQUE")
    expect(events).toContain('CHECK (capacity > 0')
    expect(events).toContain('CHECK (ends_at > starts_at)')
    expect(events).toContain('CHECK (claim_closes_at <= starts_at)')
    expect(events).toContain("CHECK (status IN ('draft', 'published', 'cancelled'))")
    const booths = await sqlOf('0016')
    expect(booths).toContain("CHECK (status IN ('claimed', 'withdrawn'))")
    expect(booths).toContain('PRIMARY KEY (event_id, shop_id)')
  })
  test('claim locks the event row before counting claimed booths; every new function revokes EXECUTE from PUBLIC', async () => {
    const claim = code(await sqlOf('0016')).match(/CREATE FUNCTION voxbazaar\.claim_bazaar_booth[\s\S]*?\$fn\$;/)![0]
    const lock = claim.search(/FROM voxbazaar\.bazaar_events e WHERE e\.id = p_event_id FOR UPDATE/)
    const count = claim.search(/SELECT count\(\*\) INTO claimed_now FROM voxbazaar\.event_booths b WHERE b\.event_id = p_event_id AND b\.status = 'claimed'/)
    expect(lock).toBeGreaterThan(0); expect(count).toBeGreaterThan(lock)
    for (const m of ['0015', '0016']) {
      const c = code(await sqlOf(m))
      const created = [...c.matchAll(/CREATE FUNCTION voxbazaar\.(\w+)\(([^)]*)\)/g)].map(x => x[1] + '(' + x[2].split(',').map(a => a.trim().split(/\s+/).slice(1).join(' ')).filter(Boolean).join(', ') + ')')
      expect(created.length).toBe(5)
      for (const f of created) expect(c).toContain('REVOKE EXECUTE ON FUNCTION voxbazaar.' + f + ' FROM PUBLIC;')
    }
  })
})
