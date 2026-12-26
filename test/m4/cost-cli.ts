import { readFileSync } from 'node:fs';
import { runCost, type CostConfig } from './cost.js';

function parse(args: string[]): CostConfig {
  const config = { members: 4, rounds: 3 };
  const seen = new Set<string>();
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    if ((key !== '--members' && key !== '--rounds') || seen.has(key) || !/^\d+$/.test(args[i + 1]))
      throw Error('Expected [--members 1|4|8] [--rounds 2..5]');
    seen.add(key);
    config[key === '--members' ? 'members' : 'rounds'] = Number(args[i + 1]);
  }
  return config;
}

try {
  const config = parse(process.argv.slice(2));
  const { commit, dirty } = JSON.parse(readFileSync(new URL('../../scripts/build-provenance.json', import.meta.url), 'utf8'));
  const startedAt = new Date().toISOString();
  const sample = await runCost(config);
  console.log(JSON.stringify({
    schemaVersion: 1, config, sample,
    provenance: { commit, dirty, node: process.version, platform: process.platform, startedAt, endedAt: new Date().toISOString() },
  }));
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Process measurement failed');
  process.exitCode = 1;
}
