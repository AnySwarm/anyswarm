export const builtins: Record<string, string> = {
  autoresearch: new URL('../examples/autoresearch/project.js', import.meta.url).href,
  'lead-worker': new URL('../examples/lead-worker/project.js', import.meta.url).href,
  peermesh: new URL('../examples/peermesh/project.js', import.meta.url).href,
  notes: new URL('../examples/notes/project.js', import.meta.url).href,
  messages: new URL('../examples/messages/project.js', import.meta.url).href,
  taskpool: new URL('../examples/taskpool/project.js', import.meta.url).href,
  substrate: new URL('../examples/substrate/project.js', import.meta.url).href,
  subagents: new URL('../examples/subagents/project.js', import.meta.url).href,
};
