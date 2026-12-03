import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const site = fileURLToPath(new URL('..', import.meta.url));
const output = resolve(site, 'dist');
const metadata = JSON.parse(readFileSync(resolve(site, '.generated/docs.json'), 'utf8'));
const prefix = '/' + (process.env.BASE_PATH || '/').replace(/^\/+|\/+$/g, '');
const base = prefix === '/' ? '' : prefix;
const read = path => readFileSync(resolve(output, path), 'utf8');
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
for (const [group, files] of Object.entries({
  'first-harness': ['config.ts', 'handoff.ts', 'harness.ts', 'session.ts', 'tsconfig.json'],
  'parallel-swarm': ['board.ts', 'board-service.ts', 'harness.ts'],
})) {
  for (const file of files) {
    const stable = readFileSync(resolve(site, '.generated/stable/examples', group, file), 'utf8');
    const next = readFileSync(resolve(site, '../examples', group, file), 'utf8');
    assert.equal(read('downloads/stable/v' + metadata.stable.version + '/' + group + '/' + file), stable);
    assert.equal(read('downloads/next/' + group + '/' + file), next);
    assert.equal(read('downloads/' + group + '/' + (group === 'first-harness' ? 'v2' : 'v1') + '/' + file), stable);
  }
}
assert.deepEqual(JSON.parse(read('docs-metadata.json')), metadata);
for (const language of ['en', 'zh']) {
  const locale = language === 'zh' ? 'zh/' : '';
  assert.ok(read(locale + 'index.html').includes('npm install -g @anyswarm/core@' + metadata.stable.version));
  const blog = 'blog/100b-tokens/index.html';
  assert.ok(read(locale + blog).includes(base + '/blog/anyswarm-system-architecture.png'));
  for (const channelPath of ['docs/', 'docs/next/']) {
    assert.ok(!existsSync(resolve(output, locale + channelPath + blog)), 'The essay must use its standalone route.');
  }
  assert.ok(read(locale + 'changelog/index.html').includes('/releases/tag/v' + metadata.stable.version));
}
console.log('Verified stable/next labels, language switches, navigation, search and exact example downloads across ' + checked + ' guides.');
