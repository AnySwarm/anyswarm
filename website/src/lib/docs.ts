import metadata from '../../.generated/docs.json';

export type DocsChannel = 'stable' | 'next';
export type DocsLanguage = 'en' | 'zh';
export const docsMetadata = metadata;

export function availableSlug(channel: DocsChannel, language: DocsLanguage, slug = 'overview'): string {
  const normalized = slug.replace(/^\/+|\/+$/g, '').replace(/\/index$/, '');
  return metadata[channel].slugs[language].includes(normalized) ? normalized : 'overview';
}

export function collectionName(channel: DocsChannel, language: DocsLanguage) {
  if (channel === 'next') return language === 'zh' ? 'docsZhNext' : 'docsNext';
  return language === 'zh' ? 'docsZh' : 'docs';
}

export function sourceRevision(channel: DocsChannel): string {
  return channel === 'stable' ? metadata.stable.packageRevision : metadata.next.revision;
}
