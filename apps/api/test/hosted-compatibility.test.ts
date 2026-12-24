import { describe, expect, test } from 'bun:test'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { assessMigrationPrivileges, type MigrationPrivilegeFacts } from '../db/migration-privileges'
import { validateHostedTargetReview, prepareHostedMigrationPlan, reviewHostedMigrationConnection,
  projectRefSha256, HOSTED_IDENTITY_PIN, type HostedIdentityPin } from '../db/hosted-migration-plan'
import { main as hostedMain } from '../db/migrate-hosted'
import { main as localMain } from '../db/migrate'
import { loadMigrations, executeMigrations } from '../db/migration-plan'
import { migrationDriver } from '../db/migration-driver'
import { fakeMigrationClient } from './helpers/migration-client'
import { databaseOptions } from '../src/lib/database-client'
import { loadDatabaseConfig } from '../src/lib/database-config'

// Deliberately fake, format-only metadata. No real project, password or database is contacted.
// The real project reference is never committed; these tests use a synthetic reference and its own pin.
const target = {
  format: 'voxbazaar-supabase-review-v1', projectName: 'voxbazaar-development-us-east-1',
  projectRef: 'abcdefghijklmnopqrst', region: 'us-east-1', environment: 'development',
  dedicatedProject: true, database: 'postgres', schema: 'voxbazaar',
  directHostname: 'db.abcdefghijklmnopqrst.supabase.co',
  sessionPoolerHostname: 'aws-0-us-east-1.pooler.supabase.com',
}
const pin: HostedIdentityPin = { projectName: target.projectName, projectRefSha256: projectRefSha256(target.projectRef),
  sessionPoolerHostname: target.sessionPoolerHostname }
const candidate = {
  NODE_ENV:'staging', DATABASE_SCHEMA:'voxbazaar', DATABASE_CONNECTION_MODE:'session',
  MIGRATION_DATABASE_URL:'postgres://vb_migrator.' + target.projectRef + ':synthetic-unit-only@' + target.sessionPoolerHostname + ':5432/postgres',
}
const facts: MigrationPrivilegeFacts = {
  migrator_owner:true, app_owner:false, app_migrator:false, app_memberships:false,
  app_ddl:false, app_other_ddl:false, app_db_ddl:false, app_temp:false,
}

describe('TEMP policies: pure assessments, not PostgreSQL verification', () => {
  test('local privilege eligibility remains strict and is not execution authorization', () => {
    const result = assessMigrationPrivileges(facts,'local-disposable')
    expect(result.violations).toEqual([])
    expect(result.localPrivilegeChecksPassed).toBe(true)
    expect(result.executionAuthorized).toBe(false)
  })
  test('PUBLIC TEMP cannot be subtracted by local runtime role revokes or hosted-looking flags', async () => {
    expect(assessMigrationPrivileges({...facts,app_temp:true,public_temp:true},'local-disposable').violations).toContain('runtime-temp')
    const fake = fakeMigrationClient(); fake.state.fault = 'runtime-temp'
    await expect(executeMigrations(migrationDriver(fake.client),await loadMigrations())).rejects.toThrow('PUBLIC TEMP')
    expect(fake.executed).toEqual([])
  })
  test('documented inherited hosted TEMP is reviewable but remains blocked for identity, ACL and risk approval', () => {
    const result = assessMigrationPrivileges({...facts,app_temp:true,public_temp:true},'supabase-hosted-review')
    expect(result.violations).toEqual([])
    expect(result.localPrivilegeChecksPassed).toBe(false)
    expect(result.executionAuthorized).toBe(false)
    expect(result.pending).toContain('explicit-temp-risk-approval')
    expect(result.pending).toContain('explicit-admin-policy-approval')
  })
  test.each([
    {app_temp:true}, {app_temp:true,public_temp:false}, {app_temp:false,public_temp:true},
    {app_temp:undefined,public_temp:true},
  ])('ambiguous hosted TEMP evidence fails closed: %p', partial => {
    expect(assessMigrationPrivileges({...facts,...partial} as any,'supabase-hosted-review').violations).toContain('unverified-hosted-temp-source')
  })
  test.each(['app_owner','app_migrator','app_memberships','app_ddl','app_other_ddl','app_db_ddl'] as const)('hosted policy preserves %s denial', key => {
    expect(assessMigrationPrivileges({...facts,app_temp:true,public_temp:true,[key]:true},'supabase-hosted-review').violations).toContain(key)
  })
  test.each(['local-disposable','supabase-hosted-review'] as const)('%s rejects missing/unknown facts and missing owner membership', policy => {
    expect(assessMigrationPrivileges(undefined,policy).violations.length).toBeGreaterThan(0)
    expect(assessMigrationPrivileges({...facts,app_ddl:undefined} as any,policy).violations).toContain('app_ddl')
    expect(assessMigrationPrivileges({...facts,migrator_owner:false},policy).violations).toContain('migrator-owner-membership')
  })
  test('an environment-like policy name does not select hosted behavior', () => {
    expect(() => assessMigrationPrivileges(facts,'supabase' as any)).toThrow('Unknown')
  })
})

describe('offline target metadata is not proof of project identity', () => {
  test('valid target is copied/frozen and still cannot enable execution', async () => {
    const copy = {...target}, accepted = validateHostedTargetReview(copy, pin)
    copy.projectRef = 'z'.repeat(20)
    expect(accepted.projectRef).toBe(target.projectRef)
    expect(Object.isFrozen(accepted)).toBe(true)
    const plan = prepareHostedMigrationPlan(await loadMigrations(),target,pin)
    expect(plan.executionAuthorized).toBe(false); expect(plan.databaseContacted).toBe(false)
    expect(plan.status).toBe('BLOCKED'); expect(plan.pending.length).toBeGreaterThan(5)
  })
  test.each([
    null, [], 'supabase', {}, {...target,projectName:'voxbazaar-production'},
    {...target,projectName:'voxbazaar-development'}, // the former placeholder name is no longer accepted
    {...target,region:'us-east-2'}, {...target,environment:'production'}, {...target,dedicatedProject:false},
    {...target,projectRef:'supabase'}, {...target,projectRef:'z'.repeat(20),directHostname:'db.'+'z'.repeat(20)+'.supabase.co'},
    {...target,database:'vb_disposable_test'}, {...target,schema:'public'},
    {...target,directHostname:'db.'+'z'.repeat(20)+'.supabase.co'},
    {...target,sessionPoolerHostname:'localhost'}, {...target,sessionPoolerHostname:'aws-0-us-west-2.pooler.supabase.com'}, {...target,sessionPoolerHostname:'pooler.supabase.com.evil.test'},
    {...target,sessionPoolerHostname:'aws-1-us-east-1.pooler.supabase.com'}, // valid format, but not the pinned host
    {...target,sessionPoolerHostname:undefined}, // direct-only review: the approved mode is the Session pooler
    {...target,password:'synthetic-should-not-be-accepted'}, {...target,approval:'yes'},
    {...target,directHostname:undefined,sessionPoolerHostname:undefined},
  ].map(input => [input]))('rejects ambiguous, unknown, shared, production or secret-bearing input %j', input => {
    expect(() => validateHostedTargetReview(input, pin)).toThrow('Invalid hosted review')
  })
  test('the committed pin is the exact new project and refuses the synthetic fixture reference', () => {
    expect(HOSTED_IDENTITY_PIN.projectName).toBe('voxbazaar-development-us-east-1')
    expect(HOSTED_IDENTITY_PIN.sessionPoolerHostname).toBe('aws-0-us-east-1.pooler.supabase.com')
    expect(HOSTED_IDENTITY_PIN.projectRefSha256).toMatch(/^[a-f0-9]{64}$/)
    expect(HOSTED_IDENTITY_PIN.projectRefSha256).not.toBe(pin.projectRefSha256)
    expect(Object.isFrozen(HOSTED_IDENTITY_PIN)).toBe(true)
    expect(() => validateHostedTargetReview(target)).toThrow('Invalid hosted review')
  })
  test('review digest binds target and exact migration metadata but is not a signature or approval', async () => {
    const migrations=await loadMigrations(), plan=prepareHostedMigrationPlan(migrations,target,pin)
    const reordered=Object.fromEntries(Object.entries(target).reverse())
    expect(prepareHostedMigrationPlan(migrations,reordered,pin).reviewDigest).toBe(plan.reviewDigest)
    expect(prepareHostedMigrationPlan(migrations,{...target,directHostname:undefined},pin).reviewDigest).not.toBe(plan.reviewDigest)
    expect(prepareHostedMigrationPlan(migrations.map((m,i)=>i?m:{...m,sha256:'a'.repeat(64)}),target,pin).reviewDigest).not.toBe(plan.reviewDigest)
    expect(prepareHostedMigrationPlan(migrations).target).toBeNull()
  })
})

describe('hosted connection parsing: Session pooler only, never connects and never returns secrets', () => {
  test('the pinned Session pooler candidate uses the dedicated exact role', () => {
    expect(reviewHostedMigrationConnection(candidate,target,pin)).toMatchObject({mode:'session',role:'vb_migrator',poolMax:1,identityVerified:false,executionAuthorized:false})
    expect(JSON.stringify(reviewHostedMigrationConnection(candidate,target,pin))).not.toContain('synthetic-unit-only')
  })
  test.each([
    {MIGRATION_DATABASE_URL:undefined}, {DATABASE_URL:'postgres://vb_app:synthetic@localhost/test'},
    {LOCAL_DISPOSABLE_TEST:'true'}, {DISPOSABLE_DATABASE_EVIDENCE:'fake.json'},
    {LOCAL_DATABASE_WRITE_APPROVAL:'migration:vb_disposable_test'}, {DISPOSABLE_DATABASE_NAME:'vb_disposable_test'},
    {DATABASE_SCHEMA:undefined}, {DATABASE_SCHEMA:'public'}, {DATABASE_SSL_MODE:'disable'},
    {DATABASE_CONNECTION_MODE:'transaction'}, {DATABASE_CONNECTION_MODE:'direct'}, {DATABASE_CONNECTION_MODE:undefined},
    {MIGRATION_DATABASE_URL:'postgres://vb_migrator:synthetic@localhost:55432/vb_disposable_test'},
    {MIGRATION_DATABASE_URL:candidate.MIGRATION_DATABASE_URL.replace(':5432',':6543')},
    {MIGRATION_DATABASE_URL:candidate.MIGRATION_DATABASE_URL.replace('vb_migrator.','postgres.')},
    {MIGRATION_DATABASE_URL:candidate.MIGRATION_DATABASE_URL.replace('vb_migrator.','vb_app.')},
    {MIGRATION_DATABASE_URL:candidate.MIGRATION_DATABASE_URL.replace(target.sessionPoolerHostname,'aws-1-us-east-1.pooler.supabase.com')},
    {MIGRATION_DATABASE_URL:candidate.MIGRATION_DATABASE_URL.replace(target.sessionPoolerHostname,target.directHostname)},
    {MIGRATION_DATABASE_URL:'postgres://vb_migrator:synthetic-unit-only@'+target.directHostname+':5432/postgres'},
    {MIGRATION_DATABASE_URL:candidate.MIGRATION_DATABASE_URL+'?options=-c%20role=postgres'},
    {MIGRATION_DATABASE_URL:candidate.MIGRATION_DATABASE_URL.replace(':synthetic-unit-only@','@')},
  ])('refuses local, elevated, mixed credentials, direct or unsafe mode: %p', extra => {
    expect(() => reviewHostedMigrationConnection({...candidate,...extra},target,pin)).toThrow()
  })
  test('pooler username project suffix must match the independent review input', () => {
    expect(() => reviewHostedMigrationConnection({...candidate,
      MIGRATION_DATABASE_URL:'postgres://vb_migrator.'+'z'.repeat(20)+':synthetic@'+target.sessionPoolerHostname+':5432/postgres'},target,pin)).toThrow()
  })
})

describe('offline hosted entrypoint and preserved local execution guards', () => {
  test.each([
    ['--apply'], ['--apply','--confirm-reviewed-migrations'], ['--force'], ['--approve-supabase'],
    ['--target-review-file','missing-never-read.json','--apply'], ['--target-review-file'],
    ['--dry-run','--dry-run'],
  ].map(args => [args]))('hosted execution/ambiguous option %j is unavailable before connection', async args => {
    await expect(hostedMain(args)).rejects.toThrow()
  })
  test('default CLI is offline despite hostile database variables and emits no credentials', async () => {
    const child=Bun.spawn([process.execPath,'--no-env-file','db/migrate-hosted.ts','--dry-run'],{
      cwd:fileURLToPath(new URL('../',import.meta.url)),
      env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,
        DATABASE_URL:'NEVER_CONNECT_RUNTIME_SECRET',MIGRATION_DATABASE_URL:'NEVER_CONNECT_MIGRATION_SECRET',
        SUPABASE_HOSTED:'true',NODE_ENV:'test'},stdout:'pipe',stderr:'pipe',
    })
    const [output,error,code]=await Promise.all([new Response(child.stdout).text(),new Response(child.stderr).text(),child.exited])
    expect(code).toBe(0);expect(error).toBe('')
    const plan=JSON.parse(output)
    expect(plan.status).toBe('BLOCKED');expect(plan.executionAuthorized).toBe(false)
    expect(plan.databaseContacted).toBe(false);expect(plan.migrations).toHaveLength(26)   // 7 -> 13: migrations PR 0008-0013; 14: 0014 (PR #93 review); 16: Bazaar Day; 17: store hours; 18: follows; 19: review photos; 20: Bazaar Day details; 21: live booths and push; 22: shipping; 23: seller subscriptions; 24: seller disputes
    expect(output).not.toContain('NEVER_CONNECT')
  })
  test('hosted flags cannot bypass the existing local migration native enrollment', async () => {
    await expect(localMain(['--apply','--confirm-reviewed-migrations'],{
      ...candidate,NODE_ENV:'test',SUPABASE_HOSTED:'true',LOCAL_DISPOSABLE_TEST:'true',
    })).rejects.toThrow('Disposable PostgreSQL verification failed')
  })
  test('planner has no SQL-client/execution import and bootstrap contains no broad managed ACL revoke', async () => {
    for(const name of ['migrate-hosted.ts','hosted-migration-plan.ts']) {
      const source=await readFile(new URL('../db/'+name,import.meta.url),'utf8')
      expect(source).not.toMatch(/import[^\n]*(?:database-client|migration-driver|seed|bootstrap)|new SQL\(/)
    }
    const bootstrap=await readFile(new URL('../db/bootstrap/roles.sql',import.meta.url),'utf8')
    const code=bootstrap.replace(/--[^\n]*/g,'')
    expect(code).not.toMatch(/REVOKE[^;]*ON DATABASE|REVOKE[^;]*ON SCHEMA public/i)
    expect(bootstrap).toContain('policy is NOT accepted')
    const grants=(await loadMigrations())[3]!.sql
    expect(grants).not.toMatch(/GRANT\s+(?:ALL|TRUNCATE)/i)
    expect(grants).not.toMatch(/GRANT UPDATE[^;]*ON voxbazaar\.(?:schema_migrations|audit_log|refunds)/i)
  })
})

test('temporary schema is last in startup, bootstrap defaults and migration transactions', async () => {
  const config=loadDatabaseConfig({NODE_ENV:'staging',DATABASE_URL:'postgres://vb_app:synthetic@db.example.test/postgres'})
  expect(databaseOptions(config).connection.search_path).toBe('pg_catalog,voxbazaar,pg_temp')
  const bootstrap=await readFile(new URL('../db/bootstrap/roles.sql',import.meta.url),'utf8')
  expect(bootstrap).toContain('ALTER ROLE vb_app SET search_path = pg_catalog, voxbazaar, pg_temp;')
  expect(bootstrap).toContain('ALTER ROLE vb_migrator SET search_path = pg_catalog, voxbazaar, pg_temp;')
  expect(bootstrap).toContain('ALTER ROLE vb_mailer SET search_path = pg_catalog, voxbazaar, pg_temp;')
  // PR #93 review F4: the mail worker role has its own short limits, like vb_app.
  for (const s of ["statement_timeout = '5s'","lock_timeout = '3s'","idle_in_transaction_session_timeout = '10s'"]) expect(bootstrap).toContain('ALTER ROLE vb_mailer SET '+s+';')
  const fake=fakeMigrationClient()
  await executeMigrations(migrationDriver(fake.client),await loadMigrations())
  expect(fake.events).toContain('set local search_path = pg_catalog, voxbazaar, pg_temp')
})

describe('approved North Virginia metadata remains non-executing',()=>{
  test('us-east-1 and its Session Pooler format are accepted for offline review only',async()=>{
    const plan=prepareHostedMigrationPlan(await loadMigrations(),target,pin)
    expect(plan.target?.region).toBe('us-east-1');expect(plan.executionAuthorized).toBe(false);expect(plan.databaseContacted).toBe(false)
  })
  test('the former Ohio target is rejected',()=>{
    expect(()=>validateHostedTargetReview({...target,region:'us-east-2',sessionPoolerHostname:'aws-0-us-east-2.pooler.supabase.com'},pin)).toThrow()
  })
  test('an Ohio pooler cannot be mislabeled as North Virginia',()=>{
    expect(()=>validateHostedTargetReview({...target,sessionPoolerHostname:'aws-0-us-east-2.pooler.supabase.com'},pin)).toThrow()
  })
})
