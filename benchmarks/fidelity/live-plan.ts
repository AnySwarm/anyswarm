import { windows } from './live/types.ts';
import { fileDigest, requireValue } from './model.ts';

const workloads = {
  L: {
    members: 4,
    minutes: windows.L,
    work: 'Pastel b60e899, 25 min work and up to 5 min common final build, 1114 scored tests',
    needed: 'Four checkouts and a pinned task image',
  },
  A: {
    members: 4,
    minutes: windows.A,
    work: 'Pandoc 5caad90, handover and successor contribution, 5214 scored tests',
    needed: 'Versioned Git, Board and message service',
  },
  G: {
    members: 3,
    minutes: windows.G,
    work: 'Compiler with file locks and two generations',
    needed: 'Disposable clones and fresh sessions',
  },
  S: {
    members: 4,
    minutes: windows.S,
    work: 'Symmetric research with cross-checked claims',
    needed: 'Pinned corpus and tokenizer',
  },
  R: {
    members: 4,
    minutes: windows.R,
    work: 'Parallel investigation and independent citation check',
    needed: 'Local retrieval with provenance',
  },
  T: {
    members: 4,
    minutes: windows.T,
    work: 'Report command built through directed delivery',
    needed: 'Independent workspaces and task table',
  },
  B: { members: 4, minutes: windows.B, work: 'Same-turn passive sharing', needed: 'Private random fragments' },
};

export async function livePlan(groups: string[], archive: string) {
  const selected = groups.length ? groups : Object.keys(workloads);
  requireValue(new Set(selected).size === selected.length, 'Repeated program');
  const candidate = selected.map((group) => {
    requireValue(Object.hasOwn(workloads, group), 'Unknown live workload');
    return {
      group,
      ...workloads[group as keyof typeof workloads],
      mode: 'candidate-variant',
      route: 'supply an explicitly authorized provider, model and effort at registration',
      maxSubmissions: 1,
      requires: 'new EXP registration, verified resource and spending limits',
      stop: 'first of the work deadline, exhausted budget, unsafe state or completed task',
      output: 'experiments/fidelity/<registered-id>/' + group,
    };
  });
  const cases = candidate.flatMap((row) => {
    const paired = ['L', 'A'].includes(row.group);
    const deployment = {
      ...row,
      backend: row.group === 'L' ? 'Pi 1.5.0' : 'Codex 0.180.0',
      environment: 'Docker',
    };
    return paired
      ? [
          {
            ...deployment,
            mode: 'source-variant',
            output: 'experiments/fidelity/<registered-id>/source-' + row.group,
          },
          deployment,
        ]
      : [deployment];
  });
  const fullStack = [
    {
      group: 'L',
      model: 'Qwen/Qwen3.5-9B',
      backend: 'Podman',
      members: 4,
      minutes: 120,
      finalMinutes: 20,
      guardSeconds: 12600,
      task: 'rvben--rumdl.2d75c4d',
      revision: 'fdf7efadb9f42aeec6459765c1cd3172aef629b8',
    },
    {
      group: 'A',
      model: 'gpt-6.1-sol',
      effort: 'high',
      backend: 'Copilot',
      minutes: 60,
      members: 4,
      task: 'jgm__pandoc.5caad90',
    },
  ].filter((c) => selected.includes(c.group));
  return {
    kind: 'plan-only',
    requests: 0,
    archive: await fileDigest(archive),
    cases,
    maximumSimultaneousExperiments: 1,
    maximumActiveMembers: 4,
    candidateMinutes: candidate.reduce((total, c) => total + c.minutes, 0),
    teamMinutes: cases.reduce((sum, c) => sum + c.minutes, 0),
    fullStack,
    fullStackStatus: 'Separate approval and two matched arms per pair required. No implicit backend substitution.',
  };
}
