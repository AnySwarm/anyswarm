import defaults from './config.js';

export default {
  ...defaults,
  maxAgents: 3,
  maxDepth: 1,
  workTimeoutMs: 360_000,
  closeTimeoutMs: 60_000,
  connection: {
    ...defaults.connection,
    modelGateway: { ...defaults.connection.modelGateway, requestTimeoutMs: 70_000 },
  },
  collect: { paths: ['report.md'], includeGit: false, maxBytes: 1024 * 1024, required: true },
};
