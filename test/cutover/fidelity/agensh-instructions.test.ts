import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  renderRole,
  renderKickoff,
} from '../../../examples/swarm-program/expressiveness/reference/agensh/instructions.js';
test('upstream role substitution preserves task text and unexpanded upstream tokens', () => {
  const prompts = {
    role: '${SKILL_BRIEFS} / ${AGENT_NAME} / ${BENCHMARK_BRIEF} / ${MM_TEAM_ID}',
    briefs: 'skills for ${AGENT_NAME}',
    benchmark: '',
    kickoff: 'New task. ${TASK_BRIEF}\n',
    channelName: 'task',
  };
  assert.equal(
    renderRole(prompts, { AGENT_NAME: 'team-worker1', BENCHMARK_BRIEF: 'literal ${AGENT_NAME}' }),
    'skills for team-worker1 / team-worker1 / literal ${AGENT_NAME} / ${MM_TEAM_ID}',
  );
  assert.equal(renderKickoff(prompts, 'task ${AGENT_NAME}'), 'New task. task ${AGENT_NAME}\n');
});
