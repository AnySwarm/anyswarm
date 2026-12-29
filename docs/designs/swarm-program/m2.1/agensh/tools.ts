import { role } from './sdk.js';

const text = { type: 'string' };
const fields = { type: text, content: text };
const required = ['type', 'content'];

export const context = role(
  'context',
  'state',
  'Shared public context Board ',
  [
    {
      name: 'board_publish',
      op: 'publish',
      properties: { ...fields, delegation: text, detail: text },
      required,
    },
    {
      name: 'board_write',
      op: 'publish',
      properties: { ...fields, delegation_id: text, detail: text },
      required,
    },
    { name: 'board_read', op: 'render', required: [] },
    { name: 'board_snapshot', op: 'snapshot', required: [] },
    { name: 'board_history', op: 'history', properties: { query: text }, required: [] },
    {
      name: 'board_grep',
      op: 'grep',
      properties: { words: text, types: text, limit: { type: 'integer' } },
      required: [],
    },
    {
      name: 'board_unfold',
      op: 'unfold',
      properties: { labels: { type: 'array', items: text } },
      required: ['labels'],
    },
    { name: 'retire', op: 'retire', properties: { reason: text }, required: [] },
  ],
  ['read'],
); // Raw read is authorized but has no native tool. board_read renders.

export const messages = role('messages', 'private', 'Team messaging ', [
  { name: 'messages_send', op: 'send', properties: { to: text, text }, required: ['to', 'text'] },
  { name: 'messages_directory', op: 'directory' },
  { name: 'messages_inbox', op: 'inbox' },
  { name: 'messages_post', op: 'post', properties: { text }, required: ['text'] },
]);
