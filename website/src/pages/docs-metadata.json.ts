import type { APIRoute } from 'astro';
import { docsMetadata } from '../lib/docs';

export const GET: APIRoute = () =>
  new Response(JSON.stringify(docsMetadata, null, 2) + '\n', {
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
