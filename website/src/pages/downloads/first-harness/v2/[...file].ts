import type { APIRoute, GetStaticPaths } from 'astro';
import config from '../../../../../../examples/first-harness/config.ts?raw';
import handoff from '../../../../../../examples/first-harness/handoff.ts?raw';
import harness from '../../../../../../examples/first-harness/harness.ts?raw';
import tsconfig from '../../../../../../examples/first-harness/tsconfig.json?raw';
import session from '../../../../../../examples/first-harness/session.ts?raw';
import readme from '../../../../../../examples/first-harness/README.md?raw';
import agents from '../../../../../../examples/first-harness/AGENTS.md?raw';
import input from '../../../../../../examples/first-harness/input/README.md?raw';

export const getStaticPaths: GetStaticPaths = () => Object.entries({
  'config.ts': config, 'handoff.ts': handoff, 'harness.ts': harness, 'tsconfig.json': tsconfig, 'session.ts': session,
  'README.md': readme, 'AGENTS.md': agents, 'input/README.md': input,
}).map(([file, source]) => ({ params: { file }, props: { source } }));

export const GET: APIRoute = ({ props }) =>
  new Response(props.source, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
