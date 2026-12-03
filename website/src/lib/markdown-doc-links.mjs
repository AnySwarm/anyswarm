import { statSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const github = 'https://github.com/AnySwarm/anyswarm';
const publicSite = 'https://anyswarm.github.io/anyswarm/';

export function downloadPath(channel, version, group, file) {
  return 'downloads/' + (channel === 'stable' ? 'stable/v' + version : 'next') + '/' + group + '/' + file;
}

// Source roots establish the channel. The current checkout is never the source
// of released examples or source links, even when both versions have one slug.
export default function markdownDocLinks({
  base = '/', repositoryRoot = defaultRoot,
  stableRoot = resolve(repositoryRoot, 'website/.generated/stable'),
  stableVersion, stableRevision, nextRevision = 'main',
} = {}) {
  const prefix = base.replace(/^\/+|\/+$/g, '');
  const local = path => '/' + [prefix, path].filter(Boolean).join('/');
  const document = (language, slug, channel) =>
    local((language === 'zh' ? 'zh/' : '') + 'docs/' + (channel === 'next' ? 'next/' : '') + slug + '/');
  function rewrite(node, context) {
    let url = node.url;
    if (!url || url.startsWith('#')) return;
    if (!context.fileURL) throw new Error('A source file is required to resolve documentation link: ' + url);
    const source = fileURLToPath(context.fileURL);
    const channel = source.startsWith(stableRoot + sep) ? 'stable' : 'next';
    const sourceRoot = channel === 'stable' ? stableRoot : repositoryRoot;
    const revision = channel === 'stable' ? stableRevision : nextRevision;
    if (url === publicSite + 'trace-demo/') {
      context.setField(node, 'url', local('trace-demo/'));
      return;
    }
    if (url.startsWith(publicSite)) {
      const canonical = new URL(url);
      const route = canonical.pathname.slice('/anyswarm/'.length);
      const match = /^(zh\/)?docs\/(next\/)?(.*)$/.exec(route);
      if (match) {
        const targetChannel = match[2] ? 'next' : channel;
        context.setField(node, 'url', document(match[1] ? 'zh' : 'en',
          match[3].replace(/\/+$/, ''), targetChannel) + canonical.search + canonical.hash);
        return;
      }
    }
    if (url.startsWith(github + '/blob/main/') || url.startsWith(github + '/tree/main/')) {
      context.setField(node, 'url', url.replace('/main/', '/' + revision + '/'));
      return;
    }
    if (/^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(url)) return;
    const split = url.search(/[?#]/);
    const path = split < 0 ? url : url.slice(0, split);
    const suffix = split < 0 ? '' : url.slice(split);
    const target = resolve(dirname(source), decodeURIComponent(path));
    const repoPath = relative(sourceRoot, target).split(sep).join('/');
    if (repoPath === '..' || repoPath.startsWith('../')) {
      throw new Error(source + ': documentation link leaves its source snapshot: ' + url);
    }
    let targetStat;
    try { targetStat = statSync(target); }
    catch { throw new Error(source + ': documentation link has no source file: ' + url); }
    const doc = /^docs\/(en|zh)\/(.+)\.md$/.exec(repoPath);
    const blogDoc = /^docs\/(en|zh)\/blog\/(.+)\.md$/.exec(repoPath);
    let destination;
    if (repoPath.startsWith('website/public/blog/')) {
      destination = local(repoPath.slice('website/public/'.length)) + suffix;
    } else if (blogDoc) {
      destination = local((blogDoc[1] === 'zh' ? 'zh/' : '') + 'blog/' + blogDoc[2] + '/') + suffix;
    } else if (doc) {
      destination = document(doc[1], doc[2].replace(/\/index$/, ''), channel) + suffix;
    } else if (/^examples\/first-harness\/(?:config|handoff|harness|session)\.ts$/.test(repoPath) ||
        repoPath === 'examples/first-harness/tsconfig.json' ||
        /^examples\/parallel-swarm\/(?:board|board-service|harness)\.ts$/.test(repoPath)) {
      const [, group, file] = repoPath.split('/');
      destination = local(downloadPath(channel, stableVersion, group, file)) + suffix;
    } else {
      const encoded = repoPath.split('/').map(encodeURIComponent).join('/');
      const imageDefinition = node.type === 'definition' && /\.(?:apng|avif|bmp|gif|ico|jpe?g|png|svg|tiff?|webp)$/i.test(repoPath);
      destination = node.type === 'image' || imageDefinition
        ? 'https://raw.githubusercontent.com/AnySwarm/anyswarm/' + revision + '/' + encoded + suffix
        : github + '/' + (targetStat.isDirectory() ? 'tree' : 'blob') + '/' + revision + '/' + encoded + suffix;
    }
    context.setField(node, 'url', destination);
  }
  return { name: 'anyswarm-doc-links', link: rewrite, image: rewrite, definition: rewrite };
}
