import { defineTool } from '@deepseek-ai/dsh-tools';
import { swarmTools } from './tools.js';

export const name = 'anyswarm-freeswarm';
export const inject = ['tools', 'subagents'];

export function apply(ctx) {
  for (const tool of swarmTools(ctx.subagents)) ctx.tools.register(defineTool(tool));
}
