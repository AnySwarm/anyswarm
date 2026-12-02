import { applicationDescriptors } from './anyswarm-applications.js';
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
  const path = new URL('../examples/' + name + '/config.js', import.meta.url);
  path.search = 'launcher=' + Date.now();
  return (await import(path.href)).default;
}
