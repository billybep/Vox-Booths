import { describe, expect, test, spyOn } from 'bun:test'
import { mkdtemp, readFile, writeFile, rm, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadDatabaseConfig } from '../src/lib/database-config'
import { databaseOptions } from '../src/lib/database-client'
import { assertLocalDatabaseWrite, rejectReset } from '../db/safety'
import { digest, loadMigrations, pendingMigrations, executeMigrations, assertMigrationPolicy } from '../db/migration-plan'
import { main as migrationMain } from '../db/migrate'
import { main as seedMain } from '../db/seed'
import { prepareSeedAccounts } from '../db/seed-accounts'
import { migrationDriver } from '../db/migration-driver'
import { assertPrivateCredentialsFile } from '../db/credentials-file'
import { fakeMigrationClient } from './helpers/migration-client'

// All URLs are synthetic. No SQL client is constructed or queried in these tests.
const deployed = { NODE_ENV:'staging', DATABASE_URL:'postgres://vb_app:synthetic@db.example.test/postgres' }
const local = { NODE_ENV:'test', DATABASE_URL:'postgres://vb_app:synthetic@127.0.0.1:5432/vb_disposable_42',
  DATABASE_SCHEMA:'voxbazaar', DISPOSABLE_DATABASE_NAME:'vb_disposable_42', LOCAL_DATABASE_WRITE_APPROVAL:'seed:vb_disposable_42' }

describe('private PostgreSQL connection configuration', () => {
  test('explicit local defaults preserve legacy local URL/public schema and a small pool', () => {
    expect(loadDatabaseConfig({NODE_ENV:'development'})).toMatchObject({schema:'public',max:4,tls:'disable',mode:'direct'})
  })
  test.each(['production','staging','preview',undefined])('%s cannot fall back to local PostgreSQL', nodeEnv => {
    expect(() => loadDatabaseConfig({NODE_ENV:nodeEnv})).toThrow('DATABASE_URL is required')
  })
  test('deployed runtime uses private schema, dedicated role and verified TLS', () => {
    expect(loadDatabaseConfig(deployed)).toMatchObject({schema:'voxbazaar',tls:'verify-full',max:4})
    expect(databaseOptions(loadDatabaseConfig(deployed))).toMatchObject({tls:'verify-full',connection:{search_path:'pg_catalog,voxbazaar,pg_temp'}})
  })
  test('Session Pooler custom-role usernames are supported without transaction pooling', () => {
    expect(loadDatabaseConfig({...deployed,DATABASE_CONNECTION_MODE:'session',
      DATABASE_URL:'postgres://vb_app.synthetic:fixture@aws-0-us-east-2.pooler.supabase.com:5432/postgres'}).mode).toBe('session')
  })
  test.each([
    {DATABASE_CONNECTION_MODE:'transaction'}, {DATABASE_URL:'postgres://vb_app:synthetic@db.example.test:6543/postgres'},
    {DATABASE_SSL_MODE:'disable'}, {DATABASE_SSL_MODE:'require'}, {DATABASE_SCHEMA:'public'},
    {DATABASE_SCHEMA:'voxbazaar;set role postgres'}, {DATABASE_URL:'postgres://postgres:synthetic@db.example.test/postgres'},
    {DATABASE_URL:'postgres://vb_migrator:synthetic@db.example.test/postgres'}, {DATABASE_POOL_MAX:'0'}, {DATABASE_POOL_MAX:'21'},
    {DATABASE_POOL_MAX:'4.5'}, {DATABASE_IDLE_TIMEOUT_SECONDS:'0'}, {DATABASE_CONNECT_TIMEOUT_SECONDS:'61'},
  ])('unsafe deployed options fail closed: %p', extra => {
    expect(() => loadDatabaseConfig({...deployed,...extra})).toThrow('Unsafe database configuration')
  })
  test.each(['?options=-c%20role=postgres','?search_path=public','?host=localhost','?sslmode=disable','?sslmode=verify-full&sslmode=disable'])('URL override %s is refused', suffix => {
    expect(() => loadDatabaseConfig({...deployed,DATABASE_URL:deployed.DATABASE_URL+suffix})).toThrow()
  })
  test('remote targets require TLS even under NODE_ENV=test', () => {
    expect(() => loadDatabaseConfig({...deployed,NODE_ENV:'test',DATABASE_SSL_MODE:'disable'})).toThrow()
  })
  test('custom CA cannot disable verification', () => {
    const options = databaseOptions(loadDatabaseConfig({...deployed,DATABASE_SSL_CA_FILE:'synthetic-ca.pem'}))
    expect(options.tls).toMatchObject({rejectUnauthorized:true,serverName:'db.example.test'})
  })
  test('migration credentials are separate, mandatory and never fall back to runtime credentials', () => {
    expect(() => loadDatabaseConfig(local,'migration')).toThrow('MIGRATION_DATABASE_URL')
    expect(() => loadDatabaseConfig({...deployed,MIGRATION_DATABASE_URL:deployed.DATABASE_URL},'migration')).toThrow('vb_migrator')
    expect(loadDatabaseConfig({...deployed,MIGRATION_DATABASE_URL:'postgres://vb_migrator:synthetic@db.example.test/postgres'},'migration')).toMatchObject({max:1,schema:'voxbazaar'})
  })
  test('connection validation errors never reveal URL credentials', () => {
    try { loadDatabaseConfig({...deployed,DATABASE_URL:'postgres://postgres:DO_NOT_ECHO_THIS@db.example.test/postgres'}) }
    catch(e:any) { expect(e.message).not.toContain('DO_NOT_ECHO_THIS'); expect(e.message).not.toContain('db.example.test') }
  })
})

describe('seed/integration guards before any database import', () => {
  test('legacy URL/action approval alone no longer authorizes writes', () => {
    expect(() => assertLocalDatabaseWrite(local,'seed')).toThrow('Disposable PostgreSQL')
    expect(() => assertLocalDatabaseWrite({...local,LOCAL_DATABASE_WRITE_APPROVAL:'integration:vb_disposable_42'},'integration')).toThrow()
  })
  test.each([
    {NODE_ENV:'production'}, {NODE_ENV:'staging'}, {NODE_ENV:undefined},
    {DATABASE_URL:'postgres://vb_app:synthetic@db.example.test/my_test_database'},
    {DATABASE_URL:'postgres://vb_app:synthetic@localhost.evil.test/vb_disposable_42'},
    {DATABASE_URL:'postgres://vb_app:synthetic@localhost:6543/vb_disposable_42'},
    {DATABASE_URL:local.DATABASE_URL+'?sslmode=disable'}, {DISPOSABLE_DATABASE_NAME:'different'},
    {LOCAL_DATABASE_WRITE_APPROVAL:'true'}, {DATABASE_SCHEMA:'public'}, {STRIPE_SECRET_KEY:'synthetic-disabled'},
    {RESEND_API_KEY:'synthetic-disabled'}, {S3_BUCKET:'synthetic-disabled'},
  ])('unsafe write configuration is refused: %p', extra => {
    expect(() => assertLocalDatabaseWrite({...local,...extra},'seed')).toThrow()
  })
  test('database-name test substrings confer no approval', () => {
    expect(() => assertLocalDatabaseWrite({...local,DATABASE_URL:'postgres://u:p@remote.example.test/production_test'},'seed')).toThrow()
    expect(() => assertLocalDatabaseWrite({...local,DISPOSABLE_DATABASE_NAME:undefined},'seed')).toThrow()
  })
  test.each(['--reset','--drop','--truncate'])('%s is permanently disabled', flag => expect(() => rejectReset([flag])).toThrow('resets are disabled'))
  test('remote seed and reset commands fail before client import', async () => {
    await expect(seedMain(['--reset'],local)).rejects.toThrow('resets are disabled')
    await expect(seedMain(['--apply'],deployed)).rejects.toThrow()
    await expect(seedMain(['--apply'],local)).rejects.toThrow('Disposable PostgreSQL')
  })
  test('synthetic accounts use independent random passwords and preserve catalog owner IDs', () => {
    const first = prepareSeedAccounts(), second = prepareSeedAccounts()
    for (const name of ['usr_buyer_a','usr_buyer_b','usr_support','usr_moderator','usr_super_admin']) expect(first.some(u=>u.id===name)).toBe(true)
    expect(first.filter(u=>u.role==='seller').length).toBeGreaterThanOrEqual(2)
    expect(new Set(first.map(u=>u.password)).size).toBe(first.length)
    for (const u of first) {
      expect(u.email.endsWith('@example.test')).toBe(true)
      expect(u.password.length).toBeGreaterThanOrEqual(32)
      expect(second.find(v=>v.id===u.id)!.password).not.toBe(u.password)
    }
  })
})

describe('offline migration plan/checksum and schema compatibility', () => {
  // Updated in the migrations PR 0008-0013 (owner approval 2026-11-21): 13 manifests; 0014 (mail outbox audit privacy,
  // PR #93 review) makes 14; 0015-0016 (Bazaar Day, reworked from Event Bazaar) make 16; 0017 (store hours) makes 17; 0018 (follows and reminders) makes 18; 0019 (review photos) makes 19; 0020 (Bazaar Day description and cancel reason) makes 20; 0021 (live booths, doorbell, push) makes 21; 0022 (shipping with Shippo) makes 22; 0023 (seller subscriptions) makes 23; 0024 (seller disputes) makes 24; 0025 (Connect provider errors) makes 25; 0026 (Connect clearances) makes 26. Table counts below per migration.
  test('exactly the twenty-one ordered manifests are loaded; original proposal/legacy SQL cannot be discovered', async () => {
    const migrations=await loadMigrations()
    expect(migrations.map(m=>m.id)).toEqual(['0001','0002','0003','0004','0005','0006','0007','0008','0009','0010','0011','0012','0013','0014','0015','0016','0017','0018','0019','0020','0021','0022','0023','0024','0025','0026'])
    expect(migrations.every(m=>m.name.startsWith(m.id+'_'))).toBe(true)
    expect(migrations.every(m=>!m.sql.includes('public.'))).toBe(true)
    expect(migrations[0]!.sql.match(/CREATE TABLE voxbazaar\./g)).toHaveLength(15)
    expect(migrations[1]!.sql.match(/CREATE TABLE voxbazaar\./g)).toHaveLength(2)
    expect(migrations[4]!.sql.match(/CREATE TABLE voxbazaar\./g)).toEqual(['CREATE TABLE voxbazaar.'])
    expect(migrations[5]!.sql.match(/CREATE TABLE voxbazaar\./g)).toEqual(['CREATE TABLE voxbazaar.'])
    // 0008 staff_mfa, staff_sessions; 0009 login_sessions, login_throttle, password_resets, mail_outbox; 0012 connect_account_operations;
    // 0015 bazaar_events + history; 0016 event_booths + history; 0017 none (a column on shops); 0018 shop_follows + bazaar_reminders; 0019 none (a column on reviews); 0020 none (columns on bazaar_events); 0021 push_subscriptions + doorbell_rings + live_sessions; 0022 shop_addresses + shop_parcel_presets + shipping_rate_quotes + shipments + shipment_status_history + shippo_webhook_events; 0023 shop_subscriptions + shop_subscription_history; 0024 seller_disputes + seller_dispute_history; 0025 none (columns on connect_account_operations); 0026 connect_operation_clearances
    expect(migrations.slice(7).map(m=>(m.sql.match(/CREATE TABLE voxbazaar\./g)||[]).length)).toEqual([2,4,0,0,1,0,0,2,2,0,2,0,0,3,6,2,2,0,1])
  })
  test('0005-0007 keep RLS off, grant vb_app read-only access to new tables and pin every function search_path', async () => {
    const later=(await loadMigrations()).slice(4,7).map(m=>m.sql).join('\n')
    expect(later).not.toMatch(/ROW LEVEL SECURITY/i)
    expect(later).not.toMatch(/GRANT\s+(?:ALL|INSERT|UPDATE|DELETE|TRUNCATE)/i)
    expect(later.match(/GRANT [^;]*;/g)).toEqual([
      'GRANT SELECT ON TABLE voxbazaar.order_status_history TO vb_app;',
      'GRANT SELECT ON TABLE voxbazaar.order_items TO vb_app;'])
    const functions=later.match(/CREATE FUNCTION [\s\S]*?\bAS \$fn\$/g)!
    expect(functions).toHaveLength(7)
    for(const f of functions)expect(f).toContain('SET search_path = pg_catalog, voxbazaar, pg_temp')
    for(const name of ['vendor_orders_check_transition()','vendor_orders_record_status()','derive_order_items(voxbazaar.vendor_orders)',
      'vendor_orders_derive_items()','refunds_check_cap()','orders_check_totals()','validate_existing_financials()'])
      expect(later).toContain('REVOKE ALL ON FUNCTION voxbazaar.'+name+' FROM PUBLIC;')
  })
  test('the database transition rules match the shared vendor order flow plus cancellation and full refunds', async () => {
    const { VENDOR_ORDER_FLOW } = await import('@voxbazaar/shared')
    const sql=(await loadMigrations())[4]!.sql
    const pairs=[...sql.matchAll(/\('([a-z_]+)', '([a-z_]+)'\)/g)].map(m=>m[1]+'>'+m[2])
    const expected=new Set<string>()
    for(const [from,to] of Object.entries(VENDOR_ORDER_FLOW as Record<string,string[]>))for(const next of to)expected.add(from+'>'+next)
    for(const from of ['awaiting_shipment','preparing_pickup'])expected.add(from+'>cancelled')
    for(const from of ['awaiting_shipment','shipped','delivered','preparing_pickup','ready_for_pickup','picked_up'])expected.add(from+'>refunded')
    expect(new Set(pairs)).toEqual(expected)
  })
  test('baseline/payment definitions match their preserved sources after explicit namespace/transaction adaptation', async () => {
    const migrations=await loadMigrations()
    const schema=await readFile(new URL('../db/schema.sql',import.meta.url),'utf8')
    const expected=schema.replace(/\r\n/g,'\n').replace(/^--.*\n/gm,'').trim()
      .replace(/create table if not exists (\w+)/gi,'CREATE TABLE voxbazaar.$1').replace(/references (\w+)\(/gi,'REFERENCES voxbazaar.$1(')
      .replace(/create index if not exists (\w+) on (\w+)/gi,'CREATE INDEX $1 ON voxbazaar.$2')
    expect(migrations[0]!.sql.split('\n').slice(1).join('\n').trim()).toBe(expected)
    const old=await readFile(new URL('../db/migrations/20261102_payment_safety.sql',import.meta.url),'utf8')
    expect(migrations[1]!.sql.trim()).toBe(old.replace(/\r\n/g,'\n').replace(/^--.*\n/gm,'')
      .replace(/^BEGIN;\n|^SET LOCAL lock_timeout = '5s';\n|^COMMIT;\n?/gm,'').replace(/public\./g,'voxbazaar.').trim())
  })
  describe('migration policy guard', () => {
    const fn = (body: string, options = 'LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, voxbazaar, pg_temp') =>
      `CREATE FUNCTION voxbazaar.probe() RETURNS trigger ${options}\nAS $fn$\n${body}\n$fn$;\n`
    const ok = 'BEGIN\n  RETURN NEW;\nEND'
    test('a PL/pgSQL function body may use BEGIN ... END', () => {
      expect(() => assertMigrationPolicy('0005_probe.sql', fn(ok))).not.toThrow()
      expect(() => assertMigrationPolicy('0005_probe.sql', fn(ok, 'LANGUAGE plpgsql SET search_path = pg_catalog, voxbazaar, pg_temp'))).not.toThrow()
    })
    test.each([
      ['transaction control outside a function', 'BEGIN;\nCREATE TABLE voxbazaar.t (id int);\nCOMMIT;\n'],
      ['an anonymous DO block', "DO $$\nBEGIN\n  RAISE NOTICE 'x';\nEND\n$$;\n"],
      ['DROP outside a function', 'DROP TABLE voxbazaar.t;\n'],
      ['DELETE FROM outside a function', 'DELETE FROM voxbazaar.t;\n'],
      ['TRUNCATE inside a function body', fn('BEGIN\n  TRUNCATE voxbazaar.t;\n  RETURN NEW;\nEND')],
      ['DROP inside a function body', fn('BEGIN\n  DROP TABLE voxbazaar.t;\n  RETURN NEW;\nEND')],
      ['DELETE FROM inside a function body', fn('BEGIN\n  DELETE FROM voxbazaar.t;\n  RETURN NEW;\nEND')],
      ['COMMIT inside a function body', fn('BEGIN\n  COMMIT;\n  RETURN NEW;\nEND')],
      ['dynamic EXECUTE inside a function body', fn("BEGIN\n  EXECUTE 'select 1';\n  RETURN NEW;\nEND")],
      ['SECURITY DEFINER without a pinned search_path', fn(ok, 'LANGUAGE plpgsql SECURITY DEFINER')],
      ['SECURITY DEFINER with a different search_path', fn(ok, 'LANGUAGE plpgsql SECURITY DEFINER SET search_path = voxbazaar, public')],
      ['a function in another language', fn(ok, "LANGUAGE c SET search_path = pg_catalog, voxbazaar, pg_temp")],
    ])('%s is refused', (_label, sql) => {
      expect(() => assertMigrationPolicy('0005_probe.sql', sql)).toThrow('Unsupported destructive/nontransactional migration: 0005_probe.sql')
    })
    test('comments may mention forbidden words without affecting the guard', () => {
      expect(() => assertMigrationPolicy('0005_probe.sql', '-- never DROP or TRUNCATE here; no BEGIN/COMMIT\nCREATE TABLE voxbazaar.t (id int);\n')).not.toThrow()
    })
  })
  test('0008-0014 keep RLS off, 0015-0016 enable it with vb_app-only policies, never grant ALL or to PUBLIC, and pin every function search_path', async () => {
    const auth=(await loadMigrations()).slice(7)
    const code=auth.map(m=>m.sql.split('\n').filter(l=>!l.trimStart().startsWith('--')).join('\n')).join('\n')
    // RLS appears only in the Bazaar Day migrations (0015-0016): every one of their four tables enables it, every policy is TO vb_app
    expect(auth.slice(0,7).map(m=>m.sql).join('\n')).not.toMatch(/ROW LEVEL SECURITY|CREATE POLICY/i)
    expect(code.match(/ENABLE ROW LEVEL SECURITY/g)).toHaveLength(4)
    expect(code.match(/CREATE POLICY [^;]*;/g)!.every(p=>/ TO vb_app\s+(USING|WITH CHECK)/.test(p))).toBe(true)
    expect(code.match(/CREATE POLICY/g)).toHaveLength(6)
    expect(code).not.toMatch(/GRANT\s+ALL|TO\s+PUBLIC|WITH\s+GRANT\s+OPTION/i)
    // 0014 adds mask_email, mask_emails, audit_log_mask_emails and outbox_health and replaces claim_outbox and fail_outbox
    // (CREATE OR REPLACE, same pin). 0015 adds 5 Bazaar Day functions and 0016 adds 5.
    const functions=code.split(/CREATE (?:OR REPLACE )?FUNCTION /).slice(1).map(f=>f.slice(0,f.search(/\bAS \$[a-z_]*\$/)))
    expect(functions).toHaveLength(84)   // 0022 adds 8 (2 vendor-order triggers, 2 shipment triggers, 4 label and tracking functions); 0023 adds 2 subscription triggers; 0024 adds 2 dispute triggers; 0026 replaces protect_connect_operation and adds rearm_connect_operation
    for (const f of functions) expect(f).toContain('SET search_path = pg_catalog, voxbazaar, pg_temp')
    for (const m of auth.slice(0, 6)) expect(m.sql).toContain('DO NOT APPLY before the\n-- backend chain #64-#78 is merged')
  })
  test('unknown/gapped/changed database receipts prevent execution', async () => {
    const m=await loadMigrations()
    expect(pendingMigrations(m,[])).toHaveLength(26)
    expect(pendingMigrations(m,m.slice(0,4)).map(x=>x.id)).toEqual(['0005','0006','0007','0008','0009','0010','0011','0012','0013','0014','0015','0016','0017','0018','0019','0020','0021','0022','0023','0024','0025','0026'])
    expect(pendingMigrations(m,m)).toEqual([])
    expect(()=>pendingMigrations(m,[{...m[0]!,sha256:'f'.repeat(64)}])).toThrow('checksum')
    expect(()=>pendingMigrations(m,[m[1]!])).toThrow('ordered prefix')
    expect(()=>pendingMigrations(m,[...m,m[0]!])).toThrow('unknown')
  })
  test('changed disk SQL fails its committed checksum before any SQL adapter is used', async () => {
    const dir=await mkdtemp(join(tmpdir(),'vb-offline-migrations-'))
    try {
      const name='0001_fixture.sql'
      await writeFile(join(dir,'manifest.json'),JSON.stringify([{id:'0001',name,sha256:digest('SELECT 1;\n')}]))
      await writeFile(join(dir,name),'SELECT 2;\n')
      await expect(loadMigrations(pathToFileURL(dir+sep))).rejects.toThrow('checksum')
      await writeFile(join(dir,name),'SELECT 1;\n')
      expect(await loadMigrations(pathToFileURL(dir+sep))).toHaveLength(1)
      await writeFile(join(dir,'0002_unreviewed.sql'),'SELECT 2;')
      await expect(loadMigrations(pathToFileURL(dir+sep))).rejects.toThrow('manifest')
    } finally { await rm(dir,{recursive:true}) }
  })
  test('runtime permissions protect receipts, immutable transfer fields and append-only audit/refunds', async () => {
    const sql=(await loadMigrations())[3]!.sql
    expect(sql).toContain('GRANT UPDATE (outcome) ON voxbazaar.stripe_webhook_events')
    expect(sql).toContain('GRANT UPDATE (state, attempt_count, lease_expires_at')
    expect(sql).not.toMatch(/GRANT\s+(?:ALL|TRUNCATE)/i)
    expect(sql).not.toMatch(/GRANT UPDATE[^;]*ON voxbazaar\.(?:audit_log|refunds|schema_migrations)/i)
    expect(sql).not.toContain('ENABLE ROW LEVEL SECURITY')
    expect(sql).toContain('REVOKE ALL ON SCHEMA voxbazaar FROM PUBLIC')
  })
  test('dry-run remains offline even with invalid/missing credentials', async () => {
    await expect(migrationMain(['--dry-run'],{DATABASE_URL:'not-a-URL'})).resolves.toBeUndefined()
    await expect(seedMain(['--dry-run'],deployed)).resolves.toBeUndefined()
    await expect(migrationMain(['--apply'],deployed)).rejects.toThrow('confirmation')
  })
})

describe('migration transactions against a fake driver (not PostgreSQL)', () => {
  test('one reserved session holds the advisory lock, with atomic SQL/history and safe reruns', async () => {
    const fake=fakeMigrationClient(), migrations=await loadMigrations()
    expect(await executeMigrations(migrationDriver(fake.client),migrations)).toHaveLength(migrations.length)
    expect(fake.receipts).toHaveLength(migrations.length)
    expect(fake.state.released).toBe(true);expect(fake.state.locked).toBe(false)
    const first=fake.executed.length
    await executeMigrations(migrationDriver(fake.client),migrations)
    expect(fake.executed).toHaveLength(first)
    expect(fake.events.indexOf('lock')).toBeLessThan(fake.events.indexOf('begin'))
    expect(fake.events.indexOf('unlock')).toBeGreaterThan(fake.events.lastIndexOf('commit',fake.events.indexOf('unlock')))
  })
  test('a failed migration rolls back its receipt; safe retry starts at the failed version', async () => {
    const fake=fakeMigrationClient(),migrations=await loadMigrations()
    fake.state.failId='0003'
    await expect(executeMigrations(migrationDriver(fake.client),migrations)).rejects.toThrow('Injected')
    expect(fake.receipts.map(r=>r.id)).toEqual(['0001','0002'])
    expect(fake.events).toContain('rollback');expect(fake.state.locked).toBe(false)
    fake.state.failId=''
    expect(await executeMigrations(migrationDriver(fake.client),migrations)).toHaveLength(migrations.length-2)
  })
  test('checksum mismatch in history stops further migration SQL', async () => {
    const fake=fakeMigrationClient(),migrations=await loadMigrations()
    fake.receipts.push({...migrations[0]!,sha256:'a'.repeat(64)})
    await expect(executeMigrations(migrationDriver(fake.client),migrations)).rejects.toThrow('checksum')
    expect(fake.executed).toEqual([]);expect(fake.state.released).toBe(true)
  })
  test('a competing lock holder prevents all initialization/history writes', async () => {
    const fake=fakeMigrationClient();fake.state.locked=true
    await expect(executeMigrations(migrationDriver(fake.client),await loadMigrations())).rejects.toThrow('advisory lock')
    expect(fake.events).toEqual(['lock','release']);expect(fake.executed).toEqual([])
  })
  test.each(['elevated-login','runtime-temp','runtime-schema-create','runtime-other-create','runtime-membership','legacy-public','unversioned-private'])('%s fails bootstrap preflight', async fault => {
    const fake=fakeMigrationClient();fake.state.fault=fault
    await expect(executeMigrations(migrationDriver(fake.client),await loadMigrations())).rejects.toThrow()
    expect(fake.executed).toEqual([]);expect(fake.state.released).toBe(true)
  })
})

test('credential export rejects all Git checkout paths and never creates a file', async () => {
  await expect(assertPrivateCredentialsFile(join(process.cwd(),'credentials-never-written.json'))).rejects.toThrow('Git checkout')
  await expect(assertPrivateCredentialsFile('relative-credentials.json')).rejects.toThrow('absolute')
  await expect(assertPrivateCredentialsFile(join(tmpdir(),'credentials-never-written.json'))).resolves.toBeUndefined()
})

test('an unlock error discards the reserved session instead of returning a held lock', async () => {
 const fake=fakeMigrationClient();fake.state.fault='unlock-failure'
 await expect(executeMigrations(migrationDriver(fake.client),await loadMigrations())).rejects.toThrow('session unlock failed')
 expect(fake.state.locked).toBe(false);expect(fake.events).toContain('discard')
})

test('remote development databases also require a private schema and vb_app runtime identity', () => {
 expect(loadDatabaseConfig({...deployed,NODE_ENV:'development'}).schema).toBe('voxbazaar')
 expect(() => loadDatabaseConfig({...deployed,NODE_ENV:'development',DATABASE_SCHEMA:'public'})).toThrow()
 expect(() => loadDatabaseConfig({...deployed,NODE_ENV:'development',DATABASE_URL:'postgres://postgres:synthetic@db.example.test/postgres'})).toThrow('vb_app')
})


describe('review blockers: migration-history ACL reconciliation (offline model)', () => {
  function expectReadOnlyHistory(fake: ReturnType<typeof fakeMigrationClient>) {
    expect([...fake.historyAcl.app]).toEqual(['SELECT'])
    expect([...fake.historyAcl.public]).toEqual([])
    expect(fake.historyCan('SELECT')).toBe(true)
    for (const privilege of ['INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','DROP','ALTER'])
      expect(fake.historyCan(privilege)).toBe(false)
    expect(fake.state.historyOwner).toBe('vb_owner')
  }
  test('fresh initialization grants only the readiness SELECT and is idempotent', async () => {
    const fake = fakeMigrationClient()
    await migrationDriver(fake.client).locked(async db => {
      await db.initialize()
      expectReadOnlyHistory(fake)
      await db.initialize()
      expectReadOnlyHistory(fake)
    })
    expect(fake.receipts).toEqual([])
    expect(fake.executed).toEqual([])
  })
  test('a fully applied no-op rerun preserves runtime SELECT without reapplying 0004', async () => {
    const fake = fakeMigrationClient(), migrations = await loadMigrations()
    await executeMigrations(migrationDriver(fake.client), migrations)
    expectReadOnlyHistory(fake)
    const count = fake.executed.length
    expect(await executeMigrations(migrationDriver(fake.client), migrations)).toEqual([])
    expectReadOnlyHistory(fake)
    expect(fake.executed).toHaveLength(count)
  })
  test('an applied-checksum failure leaves the approved read-only history ACL intact', async () => {
    const fake = fakeMigrationClient(), migrations = await loadMigrations()
    await executeMigrations(migrationDriver(fake.client), migrations)
    fake.receipts[0]!.sha256 = '0'.repeat(64)
    const count = fake.executed.length
    await expect(executeMigrations(migrationDriver(fake.client), migrations)).rejects.toThrow('checksum')
    expectReadOnlyHistory(fake)
    expect(fake.executed).toHaveLength(count)
  })
  test('partial apply, failure and retry retain the same history permission', async () => {
    const fake = fakeMigrationClient(), migrations = await loadMigrations()
    fake.state.failId = '0003'
    await expect(executeMigrations(migrationDriver(fake.client), migrations)).rejects.toThrow('Injected')
    expect(fake.receipts.map(r => r.id)).toEqual(['0001','0002'])
    expectReadOnlyHistory(fake)
    fake.state.failId = ''
    await executeMigrations(migrationDriver(fake.client), migrations)
    expectReadOnlyHistory(fake)
  })
  test('initialization removes unwanted table grants without broadening readiness access', async () => {
    const fake = fakeMigrationClient()
    fake.state.historyCreated = true
    for (const privilege of ['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) {
      fake.historyAcl.app.add(privilege)
      fake.historyAcl.public.add(privilege)
    }
    await migrationDriver(fake.client).locked(db => db.initialize())
    expectReadOnlyHistory(fake)
  })
  test('ACL reconciliation rolls back atomically if restoring SELECT fails', async () => {
    const fake = fakeMigrationClient()
    fake.state.historyCreated = true
    fake.historyAcl.app.add('SELECT')
    fake.state.fault = 'history-grant-failure'
    await expect(migrationDriver(fake.client).locked(db => db.initialize())).rejects.toThrow('Injected history grant failure')
    expectReadOnlyHistory(fake)
    expect(fake.events).toContain('rollback')
  })
  test('a history table owned by the runtime is refused instead of trusting its DROP rights', async () => {
    const fake = fakeMigrationClient()
    fake.state.historyCreated = true
    fake.state.historyOwner = 'vb_app'
    expect(fake.historyCan('DROP')).toBe(true)
    await expect(migrationDriver(fake.client).locked(db => db.initialize())).rejects.toThrow('owned by vb_owner')
    expect(fake.receipts).toEqual([])
    expect(fake.executed).toEqual([])
    expect(fake.state.released).toBe(true)
  })
})

describe('review blockers: non-superuser bootstrap authority (source-level model)', () => {
  // This validates the critical authority transitions, not PostgreSQL syntax/execution.
  function checkAuthority(sql: string) {
    const code = sql.replace(/--[^\n]*/g, '')
    const tokens = [...code.matchAll(/GRANT vb_owner TO CURRENT_USER;|SET LOCAL ROLE vb_owner;|RESET ROLE;|REVOKE vb_owner FROM CURRENT_USER;|REVOKE ALL ON SCHEMA voxbazaar FROM (?:PUBLIC|%I)/g)].map(m => m[0])
    let member = false, current = 'operator', aclOperations = 0
    for (const token of tokens) {
      if (token === 'GRANT vb_owner TO CURRENT_USER;') member = true
      else if (token === 'SET LOCAL ROLE vb_owner;') {
        if (!member) throw new Error('No authority to assume schema owner')
        current = 'vb_owner'
      } else if (token.startsWith('REVOKE ALL ON SCHEMA')) {
        if (current !== 'vb_owner' || !member) throw new Error('Schema ACL operation lacks owner authority')
        aclOperations++
      } else if (token === 'RESET ROLE;') current = 'operator'
      else {
        if (current !== 'operator' || !member) throw new Error('Temporary membership revoked under the wrong identity')
        member = false
      }
    }
    if (member || current !== 'operator' || aclOperations !== 2) throw new Error('Bootstrap authority was not fully restored')
  }
  const bootstrap = () => readFile(new URL('../db/bootstrap/roles.sql', import.meta.url), 'utf8')
  test('PUBLIC and Supabase schema ACLs run as owner before temporary membership is released', async () => {
    const sql = await bootstrap()
    expect(() => checkAuthority(sql)).not.toThrow()
    const code = sql.replace(/--[^\n]*/g, '')
    const restored = code.indexOf('RESET ROLE;'), released = code.indexOf('REVOKE vb_owner FROM CURRENT_USER;')
    expect(code.indexOf('CREATE SCHEMA voxbazaar AUTHORIZATION vb_owner;')).toBeLessThan(code.indexOf('SET LOCAL ROLE vb_owner;'))
    expect(restored).toBeLessThan(released)
    expect(released).toBeLessThan(code.indexOf('ALTER ROLE vb_app'))
    expect(code).toContain('GRANT vb_owner TO vb_migrator;')
    expect(code).not.toMatch(/GRANT vb_owner TO vb_app|GRANT vb_migrator TO vb_app/)
    expect(code).not.toMatch(/REVOKE[^;]*ON DATABASE|REVOKE[^;]*ON SCHEMA public/i)
    expect(sql).toContain('non-superuser operator')
    expect(sql).toContain('ADMIN/SET')
  })
  test('the authority model rejects the original early release and an omitted identity reset', async () => {
    const sql = await bootstrap()
    const earlyRelease = sql.replace('SET LOCAL ROLE vb_owner;', 'REVOKE vb_owner FROM CURRENT_USER;\nSET LOCAL ROLE vb_owner;')
    expect(() => checkAuthority(earlyRelease)).toThrow('No authority')
    expect(() => checkAuthority(sql.replace('RESET ROLE;', ''))).toThrow('wrong identity')
  })
})

describe('review blockers: credential path filesystem failures', () => {
  const candidate = join(tmpdir(), 'vb-private-credential-probe', 'never-written.json')
  const probeIo = (lookup: (path: string) => Promise<void>) => ({
    realpath: async (_path: string) => dirname(candidate),
    access: lookup,
  })
  test('only absent .git markers are ignored through the filesystem root', async () => {
    const visited: string[] = []
    await assertPrivateCredentialsFile(candidate, probeIo(async path => {
      visited.push(path)
      throw { code: 'ENOENT' }
    }))
    expect(visited.length).toBeGreaterThan(1)
    expect(visited.every(path => path.endsWith('.git'))).toBe(true)
  })
  test.each(['EACCES','EPERM','EIO','ENOTDIR','ELOOP','UNKNOWN'])('%s lookup failures reject export without echoing filesystem details', async code => {
    const io = probeIo(async () => { throw Object.assign(new Error('SENSITIVE_FIXTURE_DETAIL'), { code }) })
    let caught: unknown
    try { await assertPrivateCredentialsFile(candidate, io) } catch (error) { caught = error }
    expect(caught).toBeInstanceOf(Error)
    expect((caught as Error).message).toContain('Cannot establish credential path safety')
    expect((caught as Error).message).not.toContain('SENSITIVE_FIXTURE_DETAIL')
    expect((caught as Error).message).not.toContain(candidate)
  })
  test('errors with no recognized code also fail closed and never reach a credential writer or logger', async () => {
    const loggers = [spyOn(console, 'error'), spyOn(console, 'warn'), spyOn(console, 'log')]
    let written = false
    try {
      await expect((async () => {
        await assertPrivateCredentialsFile(candidate, probeIo(async () => { throw new Error('SENSITIVE_FIXTURE_DETAIL') }))
        written = true
      })()).rejects.toThrow('Cannot establish credential path safety')
      expect(written).toBe(false)
      for (const logger of loggers) expect(logger).not.toHaveBeenCalled()
    } finally { for (const logger of loggers) logger.mockRestore() }
  })
  test('parent resolution errors fail before marker lookup', async () => {
    let lookedUp = false
    await expect(assertPrivateCredentialsFile(candidate, {
      realpath: async () => { throw Object.assign(new Error('SENSITIVE_FIXTURE_DETAIL'), { code: 'EACCES' }) },
      access: async () => { lookedUp = true },
    })).rejects.toThrow('Cannot establish credential path safety')
    expect(lookedUp).toBe(false)
  })
  test.each(['clone','worktree'])('real %s .git markers are rejected', async kind => {
    const dir = await mkdtemp(join(tmpdir(), 'vb-credential-path-'))
    try {
      if (kind === 'clone') await mkdir(join(dir, '.git'))
      else await writeFile(join(dir, '.git'), 'gitdir: synthetic-git-directory\n')
      await expect(assertPrivateCredentialsFile(join(dir, 'never-written.json'))).rejects.toThrow('Git checkout')
    } finally { await rm(dir, { recursive: true }) }
  })
  test('a missing parent directory is rejected instead of treated as an untracked location', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'vb-credential-path-'))
    try {
      await expect(assertPrivateCredentialsFile(join(dir, 'absent-parent', 'never-written.json'))).rejects.toThrow('Cannot establish credential path safety')
    } finally { await rm(dir, { recursive: true }) }
  })
})
