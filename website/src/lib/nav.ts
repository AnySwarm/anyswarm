import type { Lang } from './i18n';
import { docsMetadata, type DocsChannel } from './docs';

export interface NavItem {
  title: string;
  slug: string;
  badge?: string;
}

export interface NavGroup {
  label: string;
  items: NavItem[];
}

export const DOC_NAV: NavGroup[] = [
  {
    label: 'GET STARTED',
    items: [
      { title: 'Overview', slug: 'overview' },
      { title: 'Quickstart', slug: 'quickstart' },
      { title: 'Core Concepts', slug: 'concepts' },
      { title: 'Build your first SDK Harness', slug: 'first-harness' },
    ],
  },
  {
    label: 'CORE SDK & PLUGINS',
    items: [
      { title: 'Runtime', slug: 'runtime' },
      { title: 'Services', slug: 'services' },
      { title: 'Sandboxes', slug: 'sandbox' },
      { title: 'Agents & Profiles', slug: 'agents' },
      { title: 'Host Gateway', slug: 'gateway' },
      { title: 'Trace Viewer', slug: 'trace-viewer' },
    ],
  },
  {
    label: 'FLAGSHIP WALKTHROUGH',
    items: [{ title: 'AutoResearch', slug: 'autoresearch' }],
  },
  {
    label: 'DESIGNING HARNESSES',
    items: [
      { title: 'How to Design a Harness', slug: 'harnesses' },
      { title: 'Subagents', slug: 'harnesses/subagents' },
      { title: 'TaskPool', slug: 'harnesses/taskpool' },
      { title: 'Substrate', slug: 'harnesses/substrate' },
    ],
  },
  {
    label: 'REFERENCE & RELEASES',
    items: [
      { title: 'SDK & API Reference', slug: 'reference/api' },
      { title: 'CLI Reference', slug: 'reference/cli' },
      { title: 'Types & Source Map', slug: 'reference/types' },
      { title: 'Releases', slug: 'latest' },
      { title: 'Changelog', slug: 'changelog' },
    ],
  },
];

export const DOC_NAV_ZH: NavGroup[] = [
  {
    label: '快速开始',
    items: [
      { title: '文档总览', slug: 'overview' },
      { title: '快速上手', slug: 'quickstart' },
      { title: '核心概念', slug: 'concepts' },
      { title: '搭建第一个 SDK Harness', slug: 'first-harness' },
    ],
  },
  {
    label: '核心 SDK 与插件接口',
    items: [
      { title: 'Runtime 运行控制面', slug: 'runtime' },
      { title: 'Services 插件接口', slug: 'services' },
      { title: 'Sandbox 隔离沙箱', slug: 'sandbox' },
      { title: 'Agent 与 Profile', slug: 'agents' },
      { title: 'Host Gateway 宿主机网关', slug: 'gateway' },
      { title: 'Trace Viewer 观测与调试', slug: 'trace-viewer' },
    ],
  },
  {
    label: '旗舰案例拆解',
    items: [{ title: 'AutoResearch', slug: 'autoresearch' }],
  },
  {
    label: 'Harness 设计指南',
    items: [
      { title: '如何设计 Harness', slug: 'harnesses' },
      { title: 'Subagents（层级委派）', slug: 'harnesses/subagents' },
      { title: 'TaskPool（租约队列）', slug: 'harnesses/taskpool' },
      { title: 'Substrate（共享引文库）', slug: 'harnesses/substrate' },
    ],
  },
  {
    label: '参考与发布',
    items: [
      { title: 'SDK 与 API 参考', slug: 'reference/api' },
      { title: 'CLI 参考', slug: 'reference/cli' },
      { title: '类型定义与源码映射', slug: 'reference/types' },
      { title: '发行版本', slug: 'latest' },
      { title: '更新日志', slug: 'changelog' },
    ],
  },
];

export function getDocNav(lang: Lang = 'en', channel: DocsChannel = 'stable'): NavGroup[] {
  const available = docsMetadata[channel].slugs[lang];
  return (lang === 'zh' ? DOC_NAV_ZH : DOC_NAV)
    .map((group) => ({ ...group, items: group.items.filter((item) => available.includes(normalizeSlug(item.slug))) }))
    .filter((group) => group.items.length);
}

export function normalizeSlug(slug: string): string {
  return slug.replace(/^\/+|\/+$/g, '').replace(/\/index$/, '');
}

export function getPrevNext(currentSlug: string, lang: Lang = 'en', channel: DocsChannel = 'stable'): { prev?: NavItem; next?: NavItem } {
  const flat = getDocNav(lang, channel).flatMap((group) => group.items);
  const norm = normalizeSlug(currentSlug);
  const idx = flat.findIndex((item) => normalizeSlug(item.slug) === norm);
  if (idx < 0) return {};
  return {
    prev: idx > 0 ? flat[idx - 1] : undefined,
    next: idx < flat.length - 1 ? flat[idx + 1] : undefined,
  };
}
