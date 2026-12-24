export const builtins: Record<string, string> = {
  autoresearch: new URL('../use-cases/autoresearch/project.js', import.meta.url).href,
  'lead-worker': new URL('../use-cases/lead-worker/project.js', import.meta.url).href,
  peermesh: new URL('../use-cases/peermesh/project.js', import.meta.url).href,
  notes: new URL('../examples/notes/project.js', import.meta.url).href,
  messages: new URL('../examples/messages/project.js', import.meta.url).href,
  taskpool: new URL('../use-cases/taskpool/project.js', import.meta.url).href,
  substrate: new URL('../use-cases/substrate/project.js', import.meta.url).href,
  subagents: new URL('../use-cases/subagents/project.js', import.meta.url).href,
};
