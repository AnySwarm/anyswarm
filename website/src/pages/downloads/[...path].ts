import type { APIRoute, GetStaticPaths } from 'astro';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { docsMetadata } from '../../lib/docs';

const files = {
  'first-harness': ['config.ts', 'handoff.ts', 'harness.ts', 'session.ts', 'tsconfig.json'],
  'parallel-swarm': ['board.ts', 'board-service.ts', 'harness.ts'],
};

export const getStaticPaths: GetStaticPaths = () => {
  const routes = [];
  for (const channel of ['stable', 'next']) {
    const root = channel === 'stable' ? resolve('.generated/stable') : resolve('..');
    const prefix = channel === 'stable' ? 'stable/v' + docsMetadata.stable.version : 'next';
    for (const [group, names] of Object.entries(files)) {
      for (const file of names) {
        const source = readFileSync(resolve(root, 'examples', group, file), 'utf8');
        routes.push({ params: { path: prefix + '/' + group + '/' + file }, props: { source } });
        if (channel === 'stable') {
          // Existing published download URLs retain released, rather than main, content.
          const legacy = group === 'first-harness' ? 'v2' : 'v1';
          routes.push({ params: { path: group + '/' + legacy + '/' + file }, props: { source } });
        }
      }
    }
  }
  return routes;
};

export const GET: APIRoute = ({ props }) =>
  new Response(props.source, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
