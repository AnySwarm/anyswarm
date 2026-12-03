import type { APIRoute, GetStaticPaths } from 'astro';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { docsMetadata } from '../../lib/docs';
import { downloadPath, exampleDownloadFiles, legacyDownloadFiles } from '../../lib/markdown-doc-links.mjs';

export const getStaticPaths: GetStaticPaths = () => {
  const routes = [];
  for (const channel of ['stable', 'next']) {
    const root = channel === 'stable' ? resolve('.generated/stable') : resolve('..');
    for (const [group, names] of Object.entries(exampleDownloadFiles(root))) {
      for (const file of names) {
        const source = readFileSync(resolve(root, 'examples', group, file), 'utf8');
        const path = downloadPath(channel, docsMetadata.stable.version, group, file).slice('downloads/'.length);
        routes.push({ params: { path }, props: { source } });
        if (channel === 'stable' && legacyDownloadFiles[group].includes(file)) {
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
