import { cpSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { createHash } from 'node:crypto'

const [root, destination] = process.argv.slice(2)
if (!root || !destination)
  throw Error('Usage: node materialize.mjs <trusted #415 source> <new directory outside source>')
const here = import.meta.dirname
const ref = 'examples/swarm-program/expressiveness/reference/agensh'
const deployment = 'benchmarks/fidelity/candidate/agensh'
const out = resolve(destination)
const source = resolve(root)
if (out === source || out.startsWith(source + '/')) throw Error('Choose an output outside the source')
const bytes = (path) => readFileSync(join(source, path))
const manifest = JSON.parse(readFileSync(join(here, 'inputs.json'), 'utf8'))
for (const [path, expected] of Object.entries(manifest)) {
  const buffer = bytes(path)
  const hash = createHash('sha1')
    .update('blob ' + buffer.length + '\0')
    .update(buffer)
    .digest('hex')
  if (hash !== expected) throw Error('Expected #415 6468b065 source for ' + path)
}
mkdirSync(out)
for (const side of ['before', 'direct', 'after']) {
  const dir = join(out, side)
  mkdirSync(dir)
  for (const path of [
    'package.json',
    'tsconfig.json',
    'src',
    'examples/swarm-program',
    'benchmarks/expressiveness',
    'benchmarks/fidelity',
    'test/cutover/fidelity',
  ]) {
    cpSync(join(source, path), join(dir, path), {
      recursive: true,
      filter: (path) => !/(^|\/)(node_modules|dist|\.git)$/.test(path),
    })
  }
  copyFileSync(join(here, 'slice.json'), join(dir, 'slice.json'))
  const install = (file, target) => copyFileSync(join(here, file), join(dir, target))
  install('launch.ts', deployment + '/launch.ts')
  if (side !== 'before') {
    if (side === 'after') {
      for (const file of ['program', 'autonomous', 'tools', 'sdk'])
        install(file + '.ts', ref + '/' + file + '.ts')
      install('../programs/agensh.ts', ref + '/agensh.ts')
    } else {
      install('direct.ts', ref + '/autonomous.ts')
    }
    for (const file of ['board', 'system', 'delivery', 'notices'])
      install('compose/' + file + '.ts', ref + '/' + file + '.ts')
    if (side === 'direct') {
      // Reuse the exact same receipt, inbox, staging and deployment fixes.
      // Keep both original tool schemas and the explicit grants on the old API.
      const path = ref + '/system.ts'
      const original = bytes(path).toString()
      const section = (left, right) =>
        original.slice(original.indexOf(left), original.indexOf(right, original.indexOf(left)))
      const body = readFileSync(join(dir, path), 'utf8')
        .replace("import { context, messages } from './tools.js';\n", '')
        .replace('      media: [messages],\n', section('      media: [', '      onMember:'))
        .replace(
          '    return [...context.tools, ...messages.tools];\n',
          section('    const boardTools:', '  }\n  async close('),
        )
      writeFileSync(join(dir, path), body)
    }
    install('compose/live.ts', deployment + '/live.ts')
    // Only change the old no-op input fixture. Keep the four original assertions unchanged.
    const test = 'test/cutover/fidelity/agensh-autonomous.test.ts'
    const original = bytes(test).toString()
    const stub = 'dispatch: async () => {},'
    if (original.split(stub).length !== 5) throw Error('Unexpected autonomous fixture')
    writeFileSync(join(dir, test), original.replaceAll(stub, 'inbox: { peek: async () => undefined },'))
  }
}
console.log('Ready in ' + out)
