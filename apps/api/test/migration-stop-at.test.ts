// Staged apply (--to <id>), owner decision 2026-11-22: it can only stop early, never skip or reorder migrations, and the
// manifest and checksum checks stay unchanged. Offline: an in-memory driver, no database.
import { describe, expect, test } from 'bun:test'
import { executeMigrations, loadMigrations, parseStopAt, takeStopAtArgument, type Migration, type MigrationDriver,
  type MigrationReceipt } from '../db/migration-plan'
import { main as migrateMain } from '../db/migrate'
import { main as migratePg17Main } from '../db/migrate-pg17'

function memoryDriver(history: MigrationReceipt[] = []) {
  const applied: string[] = []
  const driver: MigrationDriver = { locked: async fn => fn({
    initialize: async () => {},
    history: async () => history.map(h => ({ ...h })),
    apply: async (m: Migration) => { applied.push(m.name); history.push({ id: m.id, name: m.name, sha256: m.sha256 }) },
  }) }
  return { driver, applied, history }
}
const receipts = (ms: Migration[]) => ms.map(({ id, name, sha256 }) => ({ id, name, sha256 }))
const capture = async (fn: () => Promise<unknown>) => {
  const lines: string[] = []; const log = console.log
  console.log = (...a: unknown[]) => { lines.push(a.join(' ')) }
  try { await fn() } finally { console.log = log }
  return lines
}

describe('staged apply --to', () => {
  test('stops after the named migration, in manifest order, then the next run continues from there', async () => {
    const migrations = await loadMigrations()
    const run = memoryDriver()
    expect(await executeMigrations(run.driver, migrations, { to: '0009' })).toEqual(migrations.slice(0, 9).map(m => m.name))
    expect(await executeMigrations(run.driver, migrations)).toEqual(migrations.slice(9).map(m => m.name))
    expect(run.applied).toEqual(migrations.map(m => m.name))
  })
  test('without --to everything pending is applied, as before', async () => {
    const migrations = await loadMigrations()
    const run = memoryDriver(receipts(migrations.slice(0, 7)))
    expect(await executeMigrations(run.driver, migrations)).toEqual(migrations.slice(7).map(m => m.name))
  })
  test('--to equal to the last applied migration applies nothing', async () => {
    const migrations = await loadMigrations()
    const run = memoryDriver(receipts(migrations.slice(0, 9)))
    expect(await executeMigrations(run.driver, migrations, { to: '0009' })).toEqual([])
    expect(run.applied).toEqual([])
  })
  test('refuses when the database is already past --to: nothing is skipped or rolled back', async () => {
    const migrations = await loadMigrations()
    const run = memoryDriver(receipts(migrations.slice(0, 10)))
    await expect(executeMigrations(run.driver, migrations, { to: '0009' })).rejects.toThrow('already past --to')
    expect(run.applied).toEqual([])
  })
  test('the history and checksum checks still run against the full manifest', async () => {
    const migrations = await loadMigrations()
    const tampered = receipts(migrations.slice(0, 2)); tampered[1]!.sha256 = '0'.repeat(64)
    await expect(executeMigrations(memoryDriver(tampered).driver, migrations, { to: '0009' })).rejects.toThrow('checksum')
    const reordered = receipts([migrations[1]!, migrations[0]!])
    await expect(executeMigrations(memoryDriver(reordered).driver, migrations, { to: '0009' })).rejects.toThrow('ordered prefix')
  })
  test('only manifest ids are accepted', async () => {
    const migrations = await loadMigrations()
    for (const bad of ['9', '00009', '0099', 'abcd', '', '0009;']) expect(() => parseStopAt(migrations, bad)).toThrow()
    expect(parseStopAt(migrations, '0001')).toBe(1)
    expect(parseStopAt(migrations, undefined)).toBe(migrations.length)
    await expect(executeMigrations(memoryDriver().driver, migrations, { to: '0099' })).rejects.toThrow('not in the manifest')
  })
  test('argument parsing: one --to with a value, other arguments untouched', () => {
    expect(takeStopAtArgument(['--apply', '--to', '0009', '--confirm-reviewed-migrations']))
      .toEqual({ to: '0009', rest: ['--apply', '--confirm-reviewed-migrations'] })
    expect(takeStopAtArgument(['--dry-run'])).toEqual({ to: undefined, rest: ['--dry-run'] })
    expect(() => takeStopAtArgument(['--to'])).toThrow()
    expect(() => takeStopAtArgument(['--to', '--apply'])).toThrow()
    expect(() => takeStopAtArgument(['--to', '0009', '--to', '0010'])).toThrow()
  })
  test('the CLIs print the stop point in the offline plan and still refuse unknown arguments', async () => {
    for (const cli of [migrateMain, migratePg17Main]) {
      const lines = await capture(() => cli(['--dry-run', '--to', '0009'], {} as any))
      expect(lines.filter(l => /^\d{4} /.test(l))).toHaveLength(9)
      expect(lines.at(-1)).toBe('STOP after 0009 (--to); later migrations stay pending: 0010, 0011, 0012, 0013, 0014, 0015, 0016, 0017, 0018, 0019, 0020, 0021, 0022, 0023, 0024, 0025, 0026')
      await expect(cli(['--dry-run', '--to', '0099'], {} as any)).rejects.toThrow()
      await expect(cli(['--dry-run', '--skip', '0010'], {} as any)).rejects.toThrow()
    }
  })
})
