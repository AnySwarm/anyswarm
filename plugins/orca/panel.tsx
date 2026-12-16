import { atom, Badge, Button, Heading, host, read, Row, set, Stack, Text } from 'orca';

const recipes = {
  Free: 'Share one goal and the current checkout. Let peers organize their work.',
  Repair: 'Ask one peer to reproduce the failure and another to trace the cause. Name one writer.',
  Compare: 'For independent candidates use Codex or Pi worktrees and compare the same checks.',
  Review: 'Ask peers to avoid edits. Split contract review from failure and cleanup checks.',
};
const choice = atom<keyof typeof recipes>('Free');
const snapshot = atom<string[]>([]);
const status = atom('Loading agents…');
let generation = 0;

async function refresh() {
  const current = ++generation;
  set(snapshot, []);
  set(status, 'Loading agents…');
  try {
    const { agents } = await host.call('agents.list');
    if (generation !== current) return;
    set(snapshot, agents.map(a => (a.task?.title || a.title || a.agent || 'Agent') + ' · ' + a.state));
    set(status, agents.length ? 'Workspace snapshot' : 'No agents in this workspace');
  } catch {
    if (generation === current) set(status, 'Cannot list agents. Check agent:read access and refresh.');
  }
}

export function setup() { void refresh(); }

export default function Panel() {
  const mode = read(choice);
  return (
    <Stack gap="md">
      <Row justify="between"><Heading>Workspace agents</Heading><Button onPress={refresh}>Refresh</Button></Row>
      <Text muted>{read(status)}</Text>
      {read(snapshot).map(line => <Text>{line}</Text>)}
      <Heading>Choose a strategy</Heading>
      <Row gap="xs">
        {(Object.keys(recipes) as (keyof typeof recipes)[]).map(key =>
          <Button onPress={() => set(choice, key)}>{key}</Button>)}
      </Row>
      <Badge tone="accent">{mode}</Badge>
      <Text>{recipes[mode]}</Text>
      <Text muted>Ask your coordinator to start the swarm. This panel only reads workspace status.</Text>
    </Stack>
  );
}
