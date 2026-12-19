import { describe, expect, test } from 'bun:test'
import { fileURLToPath } from 'node:url'

// The cases replace the database and env modules, so they run in a child process of their own.
if (process.env.VB_PASSWORD_RESET_CHILD === '1') await import('./password-reset.cases')
else describe('password reset requests', () => {
  test('isolated suite passes (no database)', async () => {
    const child = Bun.spawn([process.execPath, 'test', './test/password-reset.test.ts'], {
      cwd: fileURLToPath(new URL('..', import.meta.url)), env: { ...process.env, VB_PASSWORD_RESET_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
    })
    const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
    if (exitCode !== 0) console.log(stdout + stderr)
    expect(exitCode, 'Isolated password reset suite must pass').toBe(0)
  }, 120_000)
})
