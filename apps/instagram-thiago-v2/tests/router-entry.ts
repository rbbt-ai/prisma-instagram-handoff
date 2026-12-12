// Only copied into an isolated, temporary QA app. Never a production operation.
import { runCli } from '../src/cli.ts';
import { runRavi } from '../src/ravi-port.ts';
import { FakeBroker, credential, analysisFixture } from './fixtures.ts';
import { AppError } from '../src/contract.ts';
import { writeFileSync } from 'node:fs';

async function command(args: string[]) {
  const r = await runRavi([...args, '--json']);
  if (r.exitCode) throw new AppError('PERMISSION_DENIED', 'Contexto de QA recusou a operação.');
  return JSON.parse(r.stdout);
}
const identity = await command(['context', 'whoami']);
if (!identity.parentContextId || !String(identity.issuedFor).startsWith('app:')) throw new Error('App Router did not issue a child context');
const evidence = { childContextVerified: true, secretReads: 0, httpCalls: 0, decisions: [] as {permission: string; allowed: boolean}[], fixture: true };
const broker = new FakeBroker({
  identity: async () => ({ contextId: identity.contextId, agentId: identity.agentId }),
  allowed: async (permission, type, id) => { const allowed = (await command(['context', 'check', permission, type, id])).allowed === true; evidence.decisions.push({permission, allowed}); return allowed; },
  resolveSecret: async () => { evidence.secretReads++; return credential; },
  http: async url => { evidence.httpCalls++; return analysisFixture(url); },
});
process.exitCode = await runCli(Bun.argv.slice(2), broker);
writeFileSync(new URL('../qa-result.json', import.meta.url), JSON.stringify(evidence));
