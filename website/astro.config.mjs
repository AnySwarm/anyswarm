import { defineConfig } from 'astro/config';
import { satteri } from '@astrojs/markdown-satteri';
import markdownDocLinks from './src/lib/markdown-doc-links.mjs';
import { readFileSync } from 'node:fs';

const docs = JSON.parse(readFileSync(new URL('./.generated/docs.json', import.meta.url), 'utf8'));

const base = process.env.BASE_PATH || '/';
const site = process.env.SITE_URL || 'https://anyswarm.github.io';

export default defineConfig({
  site,
  base,
  output: 'static',
  markdown: {
    processor: satteri({ mdastPlugins: [markdownDocLinks({
      base,
      stableVersion: docs.stable.version,
      stableRevision: docs.stable.packageRevision,
      nextRevision: docs.next.revision,
    })] }),
    shikiConfig: {
      themes: {
        light: 'github-light',
        dark: 'github-dark-dimmed',
      },
      wrap: false,
    },
  },
});
