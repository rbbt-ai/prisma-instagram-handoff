import { writeFileSync } from 'node:fs';
writeFileSync(new URL('../qa-bootstrap.json',import.meta.url),JSON.stringify({started:true}));
try { await import('./recovery-router-entry.ts'); }
catch(error) { writeFileSync(new URL('../qa-bootstrap.json',import.meta.url),JSON.stringify({name:(error as Error).name,message:(error as Error).message}));process.exitCode=1; }
