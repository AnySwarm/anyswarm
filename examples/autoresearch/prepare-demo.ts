import { prepareFrontier } from './prepare.js';

const controller = new AbortController();
const interrupt = (signal: NodeJS.Signals) => {
  process.exitCode = signal === 'SIGINT' ? 130 : 143;
  controller.abort();
};
process.on('SIGINT', interrupt).on('SIGTERM', interrupt);
try {
  const report = await prepareFrontier({ signal: controller.signal, progress: console.error });
  console.log(JSON.stringify(report, null, 2));
  process.exitCode ??= report.ok ? 0 : 2;
} finally {
  process.off('SIGINT', interrupt).off('SIGTERM', interrupt);
}
