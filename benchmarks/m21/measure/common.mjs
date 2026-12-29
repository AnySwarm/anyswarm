import { createHash } from 'node:crypto';
import { readFile, readdir, lstat } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { cpus, freemem, totalmem, platform, release, arch } from 'node:os';
export const baselineRevision = 'ebe71c0442a3e54bdb1c0a77c4f21ba87603f631';
export const sha = data => createHash('sha256').update(data).digest('hex');
export const now = () => performance.now();
export const req = requestId => ({ requestId });
export function options(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith('--') || argv[i + 1] === undefined) throw Error('Expected --key value');
    out[argv[i].slice(2)] = argv[i + 1];
  }
  return out;
}
export function distribution(values) {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return { n: 0 };
  const quantile = p => sorted[Math.ceil(p * sorted.length) - 1];
  return { n: sorted.length, min: sorted[0], median: (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2, max: sorted.at(-1), ...(sorted.length >= 1000 ? { p95: quantile(.95), p99: quantile(.99) } : {}) };
}
export function environment() {
  return { node: process.version, platform: platform(), release: release(), arch: arch(), cpu: cpus()[0]?.model, logicalCPUs: cpus().length, totalmem: totalmem(), freemem: freemem() };
}
export async function sdk(root) {
  root = resolve(root);
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  if (pkg.name !== '@anyswarm/core') throw Error('Expected unpacked @anyswarm/core package');
  async function entry(name) {
    const target = pkg.exports[name]?.default;
    if (typeof target !== 'string' || !target.startsWith('./dist/')) throw Error('Missing compiled public entry ' + name);
    return import(pathToFileURL(join(root, target)).href);
  }
  const [core, adapters, analysis] = await Promise.all([entry('.'), entry('./adapters'), entry('./analysis')]);
  return { ...core, ...adapters, ...analysis, identity: { name: pkg.name, version: pkg.version, treeSha256: await treeHash(root) } };
}
export async function files(root, prefix = '') {
  const out = [];
  for (const e of (await readdir(join(root, prefix), { withFileTypes: true })).sort((a,b) => a.name.localeCompare(b.name))) {
    if (['node_modules', '.git'].includes(e.name)) continue;
    const path = prefix ? prefix + '/' + e.name : e.name;
    if (e.isDirectory()) out.push(...await files(root, path));
    else if (e.isFile()) out.push(path);
  }
  return out;
}
export async function treeHash(root) {
  const rows = [];
  for (const path of await files(root)) rows.push([path, sha(await readFile(join(root, path)))]);
  return sha(JSON.stringify(rows));
}
export async function disk(root) {
  let bytes = 0, allocatedBytes = 0, inodes = 0;
  async function walk(path) {
    const stat = await lstat(path); inodes++; bytes += stat.size; allocatedBytes += stat.blocks * 512;
    if (stat.isDirectory()) for (const name of await readdir(path)) await walk(join(path, name));
  }
  await walk(root);
  return { bytes, allocatedBytes, inodes };
}
export function limits(members = 32) {
  return { maxMembers: Math.max(64, members * 3), maxActivations: Math.max(128, members * 3), maxConcurrent: Math.min(4, Math.max(1, members)), maxQueue: 256, maxSubscriptions: 32, maxRedeliveries: 0, deadlineMs: 300000, turnMs: 60000 };
}
