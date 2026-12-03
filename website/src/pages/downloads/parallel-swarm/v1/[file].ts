import type { APIRoute, GetStaticPaths } from 'astro';
import board from '../../../../../../examples/parallel-swarm/board.ts?raw';
import boardService from '../../../../../../examples/parallel-swarm/board-service.ts?raw';
import harness from '../../../../../../examples/parallel-swarm/harness.ts?raw';
import config from '../../../../../../examples/parallel-swarm/config.ts?raw';
import report from '../../../../../../examples/parallel-swarm/report.ts?raw';
import readme from '../../../../../../examples/parallel-swarm/README.md?raw';
import agents from '../../../../../../examples/parallel-swarm/AGENTS.md?raw';

const files = {
  'board.ts': board, 'board-service.ts': boardService, 'harness.ts': harness,
  'config.ts': config, 'report.ts': report, 'README.md': readme, 'AGENTS.md': agents,
};

export const getStaticPaths: GetStaticPaths = () => Object.entries(files).map(([file, content]) => ({
  params: { file }, props: { file, content },
}));

export const GET: APIRoute = ({ props }) => new Response(props.content, {
  headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': `attachment; filename="${props.file}"` },
});
