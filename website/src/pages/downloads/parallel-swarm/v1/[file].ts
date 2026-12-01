import type { APIRoute, GetStaticPaths } from 'astro';
import board from '../../../../../../examples/parallel-swarm/board.ts?raw';
import boardService from '../../../../../../examples/parallel-swarm/board-service.ts?raw';
import harness from '../../../../../../examples/parallel-swarm/harness.ts?raw';

const files = { 'board.ts': board, 'board-service.ts': boardService, 'harness.ts': harness };

export const getStaticPaths: GetStaticPaths = () => Object.entries(files).map(([file, content]) => ({
  params: { file }, props: { file, content },
}));

export const GET: APIRoute = ({ props }) => new Response(props.content, {
  headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': `attachment; filename="${props.file}"` },
});
