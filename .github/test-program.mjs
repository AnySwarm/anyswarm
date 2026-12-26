// Run the actual tests and count successful test events, never strings in source files.
import { globSync } from 'node:fs';
import { run } from 'node:test';

const suite = process.argv[2] ?? 'm1';
const suites = {
  m1: { P: 8, W: 15, A: 9, M: 6, R: 6, E: 6 },
  m2a: { L: 11 },
  m2b: { D: 15 },
  m3: { G: 19 },
  m4: { F: 11 },
};
if (!Object.hasOwn(suites, suite)) throw Error('Unknown suite ' + suite);
const label = suite === 'm1' ? 'M1' : suite;
const required = new Set();
for (const [group, size] of Object.entries(suites[suite])) {
  for (let i = 1; i <= size; i++) required.add(group + String(i).padStart(2, '0'));
}
const files = globSync('dist/test/' + suite + '/**/*.test.js').sort();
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
    console.error(label + ' cannot skip a required test', data.name);
    process.exitCode = 1;
    continue;
  }
  console.log('PASS', data.name);
  const prefix = data.name.match(/^(?:M1 )?((?:[A-Z]\d{2}[ –]*)+)(?=:|\s|$)/)?.[1];
  for (const id of prefix?.match(/[A-Z]\d{2}/g) ?? []) {
    if (!required.has(id)) throw Error('Unknown ' + label + ' acceptance ID ' + id);
    passed.add(id);
  }
}
const missing = [...required].filter(id => !passed.has(id));
if (missing.length) {
  console.error('Missing passing ' + label + ' acceptance IDs', missing.join(', '));
  process.exitCode = 1;
}
console.log(`Swarm Program ${label} acceptance IDs passed ${passed.size}/${required.size}`);
