import {test,expect} from 'bun:test'
import {fileURLToPath} from 'node:url'
if(process.env.VB_CONNECT_SAFETY_CHILD==='1')await import('./connect-safety.cases')
else test('Connect onboarding safety (isolated synthetic provider)',async()=>{
 const child=Bun.spawn([process.execPath,'test','./test/connect-safety.test.ts'],{cwd:fileURLToPath(new URL('..',import.meta.url)),env:{...process.env,VB_CONNECT_SAFETY_CHILD:'1'},stdout:'pipe',stderr:'pipe'})
 const [out,err,code]=await Promise.all([new Response(child.stdout).text(),new Response(child.stderr).text(),child.exited])
 console.log(out+err);expect(code).toBe(0);expect(out+err).toMatch(/\b81 pass\b/);expect(out+err).not.toMatch(/\b[1-9][0-9]* skip\b/)
},30000)
if(process.env.VB_CONNECT_SAFETY_CHILD!=='1')test('Connect transport refusal/uncertainty metadata (isolated)',async()=>{
 const child=Bun.spawn([process.execPath,'test','./test/connect-transport.cases.ts'],{cwd:fileURLToPath(new URL('..',import.meta.url)),env:process.env,stdout:'pipe',stderr:'pipe'})
 const [out,err,code]=await Promise.all([new Response(child.stdout).text(),new Response(child.stderr).text(),child.exited])
 console.log(out+err);expect(code).toBe(0);expect(out+err).toMatch(/\b28 pass\b/);expect(out+err).not.toMatch(/\b[1-9][0-9]* skip\b/)
},30000)