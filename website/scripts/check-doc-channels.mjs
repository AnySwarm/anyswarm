import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exampleDownloadFiles, legacyDownloadFiles } from '../src/lib/markdown-doc-links.mjs';

const site = fileURLToPath(new URL('..', import.meta.url));
const output = resolve(site, 'dist');
const metadata = JSON.parse(readFileSync(resolve(site, '.generated/docs.json'), 'utf8'));
const prefix = '/' + (process.env.BASE_PATH || '/').replace(/^\/+|\/+$/g, '');
const base = prefix === '/' ? '' : prefix;
const read = path => readFileSync(resolve(output, path), 'utf8');
const withoutHighlighting = path => read(path).replace(/<\/?span\b[^>]*>/g, '');
const href = (language, channel, slug) =>
  base + (language === 'zh' ? '/zh' : '') + '/docs/' + (channel === 'next' ? 'next/' : '') + slug + '/';
let checked = 0;
for (const channel of ['stable', 'next']) {
  for (const language of ['en', 'zh']) {
    for (const slug of metadata[channel].slugs[language]) {
      const path = (language === 'zh' ? 'zh/' : '') + 'docs/' + (channel === 'next' ? 'next/' : '') + slug + '/index.html';
      const html = read(path);
      assert.ok(html.includes('data-doc-channel="' + channel + '"'), path + ': channel is missing');
      assert.ok(html.includes('data-doc-version="' + (channel === 'stable' ? metadata.stable.version : 'next') + '"'), path + ': wrong version label');
      const languageLink = html.match(/<a\b[^>]*data-lang-switch=[^>]*>/)?.[0];
      assert.ok(languageLink?.includes('href="' + href(language === 'en' ? 'zh' : 'en', channel, slug) + '"'), path + ': language switch changed channel or slug');
      for (const targetChannel of ['stable', 'next']) {
        const targetSlug = metadata[targetChannel].slugs[language].includes(slug) ? slug : 'overview';
        const link = html.match(new RegExp('<a\\b[^>]*data-channel-link="' + targetChannel + '"[^>]*>'))?.[0];
        assert.ok(link?.includes('href="' + href(language, targetChannel, targetSlug) + '"'), path + ': version switch changed language or lost a shared slug');
      }
      const sidebar = html.match(/<aside\b[^>]*id="docs-sidebar"[\s\S]*?<\/aside>/)?.[0];
      assert.ok(sidebar, path + ': no sidebar');
      for (const match of sidebar.matchAll(/\bhref="([^"]+)"/g)) {
        assert.ok(match[1].startsWith(href(language, channel, '').replace(/\/$/, '')), path + ': sidebar escaped channel');
      }
      if (slug === 'trace-viewer') {
        const iframe = html.match(/<iframe\b[^>]*\bdata-trace-iframe\b[^>]*>/)?.[0];
        assert.ok(iframe?.includes('?run=p-limit-handoff'), path + ': wrong Trace Run');
        assert.ok(html.includes(language === 'en' ? 'RECORDED RUN · INTERACTIVE REPLAY' : '真实运行 · 交互式回放'),
          path + ': missing recorded Run label');
      }
      assert.ok(html.includes('data-search-channel="' + channel + '"'), path + ': search has the wrong channel');
      const results = [...html.matchAll(/"href":"([^"]+)"/g)].map(match => match[1]);
      assert.ok(results.length > 0, path + ': search index is missing');
      for (const result of results) {
        assert.ok(result.startsWith(href(language, channel, '').replace(/\/$/, '')), path + ': search result escaped channel');
        if (channel === 'stable') assert.ok(!result.includes('/docs/next/'), path + ': stable search includes next');
      }
      checked++;
    }
  }
}
for (const [channel, root] of [['stable', resolve(site, '.generated/stable')], ['next', resolve(site, '..')]]) {
  const prefix = channel === 'stable' ? 'stable/v' + metadata.stable.version : 'next';
  for (const [group, files] of Object.entries(exampleDownloadFiles(root))) {
    for (const file of files) {
      const source = readFileSync(resolve(root, 'examples', group, file));
      const target = resolve(output, 'downloads', prefix, group, file);
      assert.deepEqual(readFileSync(target), source, target);
      if (channel === 'stable' && legacyDownloadFiles[group].includes(file)) {
        const legacy = group === 'first-harness' ? 'v2' : 'v1';
        assert.deepEqual(readFileSync(resolve(output, 'downloads', group, legacy, file)), source);
      }
    }
  }
}
assert.deepEqual(JSON.parse(read('docs-metadata.json')), metadata);
for (const language of ['en', 'zh']) {
  const locale = language === 'zh' ? 'zh/' : '';
  const landing = read(locale + 'index.html');
  assert.ok(landing.includes('npm install -g @anyswarm/core@' + metadata.stable.version));
  assert.ok(withoutHighlighting(locale + 'docs/quickstart/index.html')
    .includes('npm install -g @anyswarm/core@' + metadata.stable.version), locale + ' stable CLI version');
  assert.ok(withoutHighlighting(locale + 'docs/reference/api/index.html')
    .includes('npm install @anyswarm/core@' + metadata.stable.version), locale + ' stable SDK version');
  assert.ok(landing.includes(href(language, 'stable', 'quickstart')));
  assert.ok(landing.includes(href(language, 'stable', 'first-harness')));
  assert.ok(landing.includes(href(language, 'stable', 'autoresearch')));
  assert.ok(landing.includes(href(language, 'stable', 'build-your-harness') + '#coding-agent-prompt'));
  const blog = 'blog/100b-tokens/index.html';
  assert.ok(read(locale + blog).includes(base + '/blog/anyswarm-system-architecture.png'));
  for (const channelPath of ['docs/', 'docs/next/']) {
    assert.ok(!existsSync(resolve(output, locale + channelPath + blog)), 'The essay must use its standalone route.');
  }
  assert.ok(read(locale + 'changelog/index.html').includes('/releases/tag/v' + metadata.stable.version));
}
console.log('Verified stable/next labels, language switches, navigation, search and exact example downloads across ' + checked + ' guides.');
