import { statSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const github = 'https://github.com/AnySwarm/anyswarm';
const publicTraceDemo = 'https://anyswarm.github.io/anyswarm/trace-demo/';

// Keep Markdown file links readable in GitHub and resolve them to the matching
// locale and deployment base when the same source is rendered by Astro.
export default function markdownDocLinks({ base = '/' } = {}) {
  const prefix = base.replace(/^\/+|\/+$/g, '');
  function rewrite(node, context) {
    const url = node.url;
    if (url === publicTraceDemo) {
      context.setField(node, 'url', '/' + [prefix, 'trace-demo'].filter(Boolean).join('/') + '/');
      return;
    }
    if (url && url.startsWith('/blog/')) {
      context.setField(node, 'url', '/' + [prefix, url.slice(1)].filter(Boolean).join('/'));
      return;
    }
    if (!url || /^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(url)) return;
    if (!context.fileURL) throw new Error(`A source file is required to resolve documentation link: ${url}`);
    const source = fileURLToPath(context.fileURL);
    const split = url.search(/[?#]/);
    const path = split < 0 ? url : url.slice(0, split);
    const suffix = split < 0 ? '' : url.slice(split);
    const target = resolve(dirname(source), decodeURIComponent(path));
    const repoPath = relative(repositoryRoot, target).split(sep).join('/');
    if (repoPath === '..' || repoPath.startsWith('../')) {
      throw new Error(`${source}: documentation link leaves the repository: ${url}`);
    }
    let targetStat;
    try { targetStat = statSync(target); }
    catch { throw new Error(`${source}: documentation link has no source file: ${url}`); }
    const blogDoc = /^docs\/(en|zh)\/blog\/(.+)\.md$/.exec(repoPath);
    const doc = /^docs\/(en|zh)\/(.+)\.md$/.exec(repoPath);
    let destination;
    if (blogDoc) {
      const slug = blogDoc[2].replace(/\/index$/, '');
      destination = '/' + [prefix, blogDoc[1] === 'zh' ? 'zh' : '', 'blog', slug]
        .filter(Boolean).join('/') + '/' + suffix;
    } else if (doc) {
      const slug = doc[2].replace(/\/index$/, '');
      destination = '/' + [prefix, doc[1] === 'zh' ? 'zh' : '', 'docs', slug]
        .filter(Boolean).join('/') + '/' + suffix;
    } else if (repoPath.startsWith('website/public/')) {
      destination = '/' + [prefix, repoPath.slice('website/public/'.length)].filter(Boolean).join('/') + suffix;
    } else if (/^examples\/first-harness\/(?:(?:config|handoff|harness|session)\.ts|tsconfig\.json|(?:input\/)?README\.md|AGENTS\.md)$/.test(repoPath)) {
      destination = '/' + [prefix, 'downloads/first-harness/v2', repoPath.slice('examples/first-harness/'.length)].filter(Boolean).join('/') + suffix;
    } else if (/^examples\/parallel-swarm\/(?:(?:board|board-service|harness|config|report)\.ts|README\.md|AGENTS\.md)$/.test(repoPath)) {
      destination = '/' + [prefix, 'downloads/parallel-swarm/v1', repoPath.split('/').at(-1)].filter(Boolean).join('/') + suffix;
    } else {
      const encoded = repoPath.split('/').map(encodeURIComponent).join('/');
      const imageDefinition = node.type === 'definition'
        && /\.(?:apng|avif|bmp|gif|ico|jpe?g|png|svg|tiff?|webp)$/i.test(repoPath);
      destination = node.type === 'image' || imageDefinition
        ? `https://raw.githubusercontent.com/AnySwarm/anyswarm/main/${encoded}${suffix}`
        : `${github}/${targetStat.isDirectory() ? 'tree' : 'blob'}/main/${encoded}${suffix}`;
    }
    context.setField(node, 'url', destination);
  }
  return { name: 'anyswarm-doc-links', link: rewrite, image: rewrite, definition: rewrite };
}
