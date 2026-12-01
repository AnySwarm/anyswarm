import type { Profile } from '@luna-shi/anyswarm';

export function agentControlProfiles(model: string, image: string): Readonly<Record<string, Profile>> {
  return {
    lead: { model, image, writable: false, tools: ['bash'], serviceToolMode: 'cli',
      services: { agent: ['spawn', 'get', 'send', 'stop'] }, spawnProfiles: ['child'] },
    child: { model, image, writable: false, tools: [], services: {} },
  };
}
