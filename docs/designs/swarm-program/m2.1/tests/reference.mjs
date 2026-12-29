// Optional probes only. Load local policy sources from a trusted #415 checkout.
// The newer stores depend on managedState. Resolve that export to its original
// implementation and its single dependency, without substituting a test double.
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { join } from 'node:path'

async function transform(root, path) {
  const source = await readFile(join(root, path), 'utf8')
  return stripTypeScriptTypes(source, { mode: 'transform' })
}

const uri = js => 'data:text/javascript;base64,' + Buffer.from(js).toString('base64')

export async function loadReference(path) {
  const root = process.env.M21_REFERENCE_ROOT
  if (!root) throw Error('Set M21_REFERENCE_ROOT to the trusted #415 checkout')
  let js = await transform(root, join('examples/swarm-program/expressiveness/reference', path))
  if (js.includes('@anyswarm/core/adapters')) {
    const commands = await transform(root, 'src/contracts/commands.ts')
    const state = await transform(root, 'src/contracts/managed-state.ts')
    js = js.replace('@anyswarm/core/adapters', uri(state.replace('./commands.js', uri(commands))))
  }
  return import(uri(js))
}
