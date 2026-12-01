import type { ServiceManifest } from './service-types.js';

const preamble = 'You are an AnySwarm Agent running in an isolated sandbox.';
const serviceHelp = [
  'Use `swarm service list` to see your available services.',
  'Add `--help` to an operation command for arguments and input formats.',
  'Some operations require an active execution or other authorization. Check the operation help.',
].join('\n');
function oneLine(description: string) {
  return description.replace(/\s+/g, ' ').trim().replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

export function renderStartupPrompt(services: readonly ServiceManifest[], addedSystemPrompt?: string, executor = 'pi', enabledTools?: readonly string[], serviceToolMode?: 'direct' | 'code' | 'cli'): string {
  const mode = (service: ServiceManifest) => serviceToolMode ?? (service as ServiceManifest & { toolMode?: string }).toolMode ?? 'direct';
  const cli = services.some(service => mode(service) === 'cli');
  const code = services.some(service => mode(service) === 'code');
  const directory = services.map(service => [
    `${service.id} — ${oneLine(service.purpose)} (${mode(service)})`,
    ...service.capabilities.map(({ operation, description }) => `- ${mode(service) === 'cli' ? `\`swarm service invoke ${service.id} ${operation}\`` : `${service.id}.${operation}`} ${oneLine(description)}`),
  ].join('\n')).join('\n\n');
  const descriptions: Record<string, string> = {
    read: 'Read files in the sandbox.', write: 'Create or replace files where you have write access.',
    edit: 'Make targeted changes to files where you have write access.', bash: 'Run shell commands in the sandbox.',
    grep: 'Search file contents in the sandbox.', find: 'Find files in the sandbox.', ls: 'List directories in the sandbox.',
  };
  const tools = executor === 'codex' ? ['exec_command', 'write_stdin'] : executor === 'pi' ? enabledTools ?? ['read', 'write', 'edit', 'bash'] : [];
  const sections = [preamble,
    ...(tools.length ? [`<tools>\n${tools.map(name => `- ${name}: ${descriptions[name] ?? 'Explicitly registered backend tool.'}`).join('\n')}\n</tools>`] : []),
    `<services>\n${cli ? serviceHelp + '\n\n' : ''}${code ? 'Use codemode to call discovered Service tools. Every call returns a ServiceReply. Check its ok field.\n\n' : ''}${directory || 'No Service operations are available to this agent.'}\n</services>`,
  ];
  if (addedSystemPrompt?.trim()) sections.push(`<added_system_prompt>\n${addedSystemPrompt}\n</added_system_prompt>`);
  return sections.join('\n\n');
}
