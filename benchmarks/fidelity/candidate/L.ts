import type { Packet, Sample } from '../model.js';
import type { ClockInput } from './legacy.js';
import type { Stimuli } from './legion-clock.js';

export async function run(packet: Packet): Promise<Sample> {
  if (packet.variant === 'legacy-l2' && packet.id === 'L04')
    return (await import('./legacy.js')).legacyLoop(packet.input as ClockInput);
  if (packet.id === 'L02' && packet.vector === 'boardBehavior')
    return (await import('./legion-contract.js')).boardContract(packet);
  if (
    packet.id === 'L11' &&
    ['ordinaryWake', 'ordinaryRefusal', 'noticeWindow', 'wakeWindow', 'retainedRefusal'].includes(
      packet.vector,
    )
  )
    return (await import('./legion-notices.js')).noticeLifecycle(packet);
  if (packet.id === 'L11' && packet.vector === 'executorRejection')
    return (await import('./legion-rejection.js')).rejectedDispatch(packet);
  if (packet.id === 'L03') return (await import('./legion-settings.js')).settingsProbe(packet.work);
  if (packet.id === 'L04') return (await import('./legion-seats.js')).idleProbe(packet.input as ClockInput);
  if (['L06', 'L08', 'L12'].includes(packet.id))
    return (await import('./legion-board.js')).boardProbe(packet);
  if (['L01', 'L02', 'L13', 'L14'].includes(packet.id))
    return (await import('./legion-repo.js')).repositoryProbe(packet);
  if (packet.vector === 'nativeWorkers') return (await import('./legion-native.js')).nativeTeam(packet);
  if (packet.vector === 'independentBuilds') return (await import('./legion-repo.js')).combined(packet);
  if (packet.id === 'L18') return (await import('./legion-repo.js')).combined(packet);
  if (packet.input.events) return (await import('./legion-clock.js')).clockProbe(packet.input as Stimuli);
  throw Error('Unsupported Legion vector');
}
