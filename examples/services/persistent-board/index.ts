import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Board } from './business.js';
import { boardInterface } from './interface.js';
import { httpService, type JsonValue, type ServiceDefinition, type ServiceLifecycleContext } from '@anyswarm/core';

/** Omit storagePath for a database isolated to the Runtime Run directory. */
export function boardService({ storagePath }: { storagePath?: string } = {}): ServiceDefinition {
  return {
    interface: boardInterface,
    provider: 'in-process',
    create() {
      let board: Board | undefined;
      let path: string | undefined;
      function current(): Board {
        if (!board) throw Object.assign(new Error('Board is stopped'), { code: 'BOARD_STOPPED' });
        return board;
      }
      function open(context: ServiceLifecycleContext, recovering: boolean) {
        path = storagePath ? resolve(storagePath) : context.storage?.path ?? join(context.runDirectory, 'service-data', `${context.serviceId}.sqlite`);
        const reopening = recovering || context.storage !== undefined;
        if (reopening && (!context.storage || context.storage.path !== path || context.storage.format !== 'board-sqlite-1' || !existsSync(path))) {
          return false;
        }
        context.recordStorage({ id: path, path, format: 'board-sqlite-1' });
        board = new Board(path, { create: !reopening });
        return true;
      }
      return {
        adapter: {
          invoke({ capability, input, caller, assertAuthorized }) {
            if (capability.operation === 'publish') {
              assertAuthorized();
              return current().publish(caller.agentId, (input as { text: string }).text) as unknown as JsonValue;
            }
            return current().list() as unknown as JsonValue;
          },
          readState() {
            const state = current().observation();
            return { state, capturedAt: new Date().toISOString(), revision: String(state.entries[0]?.id ?? 0),
              presentation: {
                summary: [{ label: 'Committed entries', path: '/count' }],
                tables: [{ title: 'Recent entries', path: '/entries', columns: [
                  { label: 'ID', path: '/id' }, { label: 'Committed at', path: '/createdAt' },
                ] }],
              } };
          },
          exportState() {
            const entries = current().list();
            return { entries: entries as unknown as JsonValue, count: entries.length, capturedAt: new Date().toISOString(),
              revision: String(entries.at(-1)?.id ?? 0) };
          },
          exportStateMetadata(state) {
            const snapshot = state as { capturedAt: string; revision: string };
            return { capturedAt: snapshot.capturedAt, revision: snapshot.revision,
              description: 'Each entry was committed by the independent Board business library.',
              presentation: {
                summary: [{ label: 'Committed entries', path: '/count' }],
                tables: [{ title: 'Entries', path: '/entries', columns: [
                  { label: 'ID', path: '/id' }, { label: 'Author', path: '/authorId' },
                  { label: 'Finding', path: '/text' }, { label: 'Committed at', path: '/createdAt' },
                ] }],
              } };
          },
        },
        lifecycle: {
          ownership: 'managed',
          implementationId: 'persistent-board-sqlite-1',
          validate(resources) {
            if (resources && Object.keys(resources).length) throw new Error('In-process Board does not support independent CPU or memory limits');
          },
          async prepare(context) {
            if (!open(context, false)) throw new Error('Original Board storage is missing or incompatible');
          },
          async ready() { current().list(); return true; },
          async health() { return { ready: !!board, entries: board ? board.list().length : null }; },
          async stop() { board?.close(); board = undefined; },
          async restore(context) { return open(context, true) ? 'ready' : 'blocked'; },
        },
      };
    },
  };
}

/** Bind the same operations to the Python REST application. Credentials stay on the Host. */
export function httpBoardService({ url, token }: { url: string; token: string }): ServiceDefinition {
  return httpService(boardInterface, {
    url, token, recoveryIdentity: 'board-rest-entries-v1',
    operations: {
      publish: (input, context) => ({ path: '/entries', method: 'POST',
        body: { text: (input as { text: string }).text, authorId: context.caller.agentId } }),
      list: () => ({ path: '/entries', method: 'GET' }),
    },
    mapResponse: ({ status, body }) => status >= 200 && status < 300 ? { ok: true, result: body }
      : { ok: false, error: { code: 'BOARD_HTTP_ERROR', message: 'Board request failed', details: body, retryable: false } },
  });
}
