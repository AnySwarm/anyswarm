import { existsSync } from 'node:fs';
import { applicationDescriptors, findApplication } from './anyswarm-applications.js';
export const builtins: Record<string, string> = {
  ...Object.fromEntries(applicationDescriptors().map(app => [app.id, app.harness])),
  'lead-worker': new URL('../examples/lead-worker/project.js', import.meta.url).href,
  peermesh: new URL('../examples/peermesh/project.js', import.meta.url).href,
  notes: new URL('../examples/notes/project.js', import.meta.url).href,
  messages: new URL('../examples/messages/project.js', import.meta.url).href,
  taskpool: new URL('../examples/taskpool/project.js', import.meta.url).href,
  substrate: new URL('../examples/substrate/project.js', import.meta.url).href,
  subagents: new URL('../examples/subagents/project.js', import.meta.url).href,
};

export async function builtinConfiguration(name: string) {
  if (name === 'messages') return (await import('../examples/messages/handoff-config.js')).handoffConfig();
  if (name === 'peermesh') return (await import('../examples/peermesh/project-config.js')).peerMeshConfig();
  if (name === 'substrate') return (await import('../examples/substrate/project-config.js')).substrateConfiguration();
  if (name === 'lead-worker') return {
    ...(await import('../examples/lead-worker/project-config.js')).leadWorkerConfig(),
    team: process.env.ANYSWARM_LEAD_WORKER_TEAM,
    checkingImage: process.env.ANYSWARM_LEAD_WORKER_CHECKING_IMAGE,
  };
  const path = new URL('../examples/' + name + '/config.js', import.meta.url);
  if (findApplication(name) && !existsSync(path)) return undefined;
  path.search = 'launcher=' + Date.now();
  return (await import(path.href)).default;
}
