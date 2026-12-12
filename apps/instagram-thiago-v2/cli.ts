import { runCli } from './src/cli.ts';
import { RaviBrokerClient } from './src/ravi-port.ts';

process.exitCode = await runCli(Bun.argv.slice(2), new RaviBrokerClient());
