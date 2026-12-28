import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';

/** Independent post-shutdown inspection. Never used by a Program or an Agent. */
export async function readStorage(directory: string, run: string) {
  const base = join(directory, run);
  const record = await readFile(join(base, 'record.json'), 'utf8');
  const db = new DatabaseSync(join(base, 'media.sqlite'), { readOnly: true });
  try {
    const read = (table: string) => db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all();
    return {
      record,
      values: read('media_values').map((v) => ({ ...v, key: v.key, value: JSON.parse(String(v.body)) })),
      changes: read('media_changes').map((v) => ({ ...v, id: v.change_id, value: JSON.parse(String(v.body)) })),
      receipts: read('media_receipts'),
      leases: read('program_allocations'),
    };
  } finally {
    db.close();
  }
}
