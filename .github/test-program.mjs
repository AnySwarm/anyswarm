// Run the actual tests and count successful test events, never strings in source files.
import { globSync } from 'node:fs';
import { run } from 'node:test';

const required = new Set();
for (const [group, size] of Object.entries({ P: 8, W: 15, A: 9, M: 6, R: 6, E: 6 })) {
  for (let i = 1; i <= size; i++) required.add(group + String(i).padStart(2, '0'));
}
const files = globSync('dist/test/m1/**/*.test.js').sort();
if (!files.length) throw Error('No compiled Swarm Program tests found. Build the checkout first.');

const passed = new Set();
const tests = run({ files, concurrency: 1 });
for await (const { type, data } of tests) {
  if (type === 'test:fail') {
    console.error(data.name, data.details.error);
    process.exitCode = 1;
    continue;
  }
  if (type === 'test:stderr' || type === 'test:stdout') process.stdout.write(data.message);
  if (type === 'test:diagnostic') console.log(data.message);
  if (type !== 'test:pass') continue;
  if (data.skip !== undefined || data.todo !== undefined) {
    console.error('M1 cannot skip a required test', data.name);
    process.exitCode = 1;
    continue;
  }
  console.log('PASS', data.name);
  const prefix = data.name.match(/^(?:M1 )?((?:[PWAMRE]\d{2}[ –]*)+)(?=:|\s|$)/)?.[1];
  for (const id of prefix?.match(/[PWAMRE]\d{2}/g) ?? []) {
    if (!required.has(id)) throw Error('Unknown M1 acceptance ID ' + id);
    passed.add(id);
  }
}
const missing = [...required].filter(id => !passed.has(id));
if (missing.length) {
  console.error('Missing passing M1 acceptance IDs', missing.join(', '));
  process.exitCode = 1;
}
console.log(`Swarm Program acceptance IDs passed ${passed.size}/${required.size}`);
