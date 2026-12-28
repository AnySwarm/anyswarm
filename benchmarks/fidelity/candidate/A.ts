import type { Packet, Sample } from '../model.js';
import { componentProbe } from './agensh/components.js';
export async function run(packet: Packet): Promise<Sample> {
  if (packet.id === 'A06') return (await import('./agensh/overlap.js')).overlapProbe(packet);
  if (packet.id === 'A02' || packet.id === 'A05')
    return (await import('./agensh/delivery.js')).deliveryProbe(packet);
  if (packet.id === 'A03' || packet.id === 'A04')
    return (await import('./agensh/native.js')).nativeNoticeProbe(packet);
  if (packet.id === 'A13' || (packet.id === 'A14' && packet.vector === 'rotation-admission'))
    return (await import('./agensh/identity.js')).identityProbe(packet);
  if (packet.id === 'A15' && packet.vector === 'frozen-tree')
    return (await import('./agensh/freeze.js')).freezeProbe(packet);
  if (packet.id === 'A16')
    return (await import('./agensh/autonomous-handover.js')).deployedHandoverProbe(packet);
  if (packet.id === 'A11') return (await import('./agensh/handover.js')).handoverProbe(packet);
  if (
    ['A01', 'A07', 'A08', 'A09', 'A10', 'A12'].includes(packet.id) ||
    (packet.id === 'A14' && packet.vector === 'clock') ||
    (packet.id === 'A15' && packet.vector === 'reminders')
  )
    return componentProbe(packet);
  return {
    events: [],
    raw: { boundary: packet.id, vector: packet.vector },
    blocked: 'Agensh service and session boundary implementation is in progress',
  };
}
