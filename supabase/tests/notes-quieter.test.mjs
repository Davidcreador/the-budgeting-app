// Notes, quieter (migration 20261208000200_notes_quieter.sql): the board's order and folding of
// "lista" notes (note_board_list, month_notes, trip_notes), and change_history.in_overview.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { freshDb, closeAll, as, asAnon, one, rows, rejects, createDecember, expenseId, DAVID, PAU } from './harness.mjs';

after(closeAll);

const MIGRATION = '20261208000200_notes_quieter.sql';

const addNote = async (tx, scope, body, color) =>
  (await one(
    tx,
    `insert into public.notes (month_id, grocery_trip_id, body${color ? ', color' : ''})
     values ($1, $2, $3${color ? ', $4' : ''}) returning id`,
    [scope.month ?? null, scope.trip ?? null, body, ...(color ? [color] : [])],
  )).id;
const done = (db, who, id) => as(db, who, (tx) => tx.query('update public.notes set done_at = now() where id = $1', [id]));
const board = (db, monthId) =>
  as(db, PAU, (tx) => rows(tx, 'select body, board_position, folded, done_at is not null as done from public.month_notes($1)', [monthId]));

test('board: open notes first (newest first), then the lista ones (last done first); more than two lista ones fold', async () => {
  const db = await freshDb();
  const monthId = await as(db, DAVID, createDecember);
  const ids = {};
  for (const body of ['Uno', 'Dos', 'Tres', 'Cuatro', 'Cinco', 'Seis']) ids[body] = await as(db, DAVID, (tx) => addNote(tx, { month: monthId }, body));

  // Nothing done: newest first, nothing folded.
  assert.deepEqual((await board(db, monthId)).map((r) => [r.body, r.board_position, r.folded]), [
    ['Seis', 1, false], ['Cinco', 2, false], ['Cuatro', 3, false], ['Tres', 4, false], ['Dos', 5, false], ['Uno', 6, false],
  ]);

  // Two done (Cinco, then Uno): they sink to the end, the last one done first; not folded yet.
  await done(db, DAVID, ids.Cinco);
  await done(db, PAU, ids.Uno);
  assert.deepEqual((await board(db, monthId)).map((r) => [r.body, r.done, r.folded]), [
    ['Seis', false, false], ['Cuatro', false, false], ['Tres', false, false], ['Dos', false, false],
    ['Uno', true, false], ['Cinco', true, false],
  ]);

  // A third: all three fold (the open ones never do).
  await done(db, DAVID, ids.Tres);
  assert.deepEqual((await board(db, monthId)).map((r) => [r.body, r.board_position, r.folded]), [
    ['Seis', 1, false], ['Cuatro', 2, false], ['Dos', 3, false],
    ['Tres', 4, true], ['Uno', 5, true], ['Cinco', 6, true],
  ]);
  // The count the toggle says ("Ver listas (3)") is note_board_info's.
  assert.equal((await as(db, PAU, (tx) => one(tx, 'select done_count from public.note_board_info($1)', [monthId]))).done_count, 3);

  // A deleted one is not on the board and does not count; reopening one unfolds the rest.
  await as(db, DAVID, (tx) => tx.query('update public.notes set deleted_at = now() where id = $1', [ids.Uno]));
  assert.deepEqual((await board(db, monthId)).map((r) => [r.body, r.folded]), [
    ['Seis', false], ['Cuatro', false], ['Dos', false], ['Tres', false], ['Cinco', false],
  ]);
  await done(db, DAVID, ids.Dos);
  await as(db, PAU, (tx) => tx.query('update public.notes set done_at = null where id = $1', [ids.Tres]));
  assert.deepEqual((await board(db, monthId)).map((r) => [r.body, r.done, r.folded]), [
    ['Seis', false, false], ['Cuatro', false, false], ['Tres', false, false], ['Dos', true, false], ['Cinco', true, false],
  ]);

  // Every column of note_list is still there (the app reads the same row shape).
  const row = await as(db, PAU, (tx) => one(tx, 'select * from public.month_notes($1) limit 1', [monthId]));
  for (const col of ['id', 'month_id', 'body', 'color', 'done_at', 'done_by_name', 'sort_order', 'created_by_name', 'locked']) {
    assert.ok(col in row, `month_notes has ${col}`);
  }
});

test('board: a trip board orders and folds on its own, apart from the month; RLS still applies', async () => {
  const db = await freshDb();
  const monthId = await as(db, DAVID, createDecember);
  const tripId = (await as(db, DAVID, (tx) => one(tx, 'select public.grocery_current_trip() as id'))).id;
  await as(db, DAVID, (tx) => addNote(tx, { month: monthId }, 'Del mes'));
  const t = [];
  for (const body of ['A', 'B', 'C', 'D']) t.push(await as(db, PAU, (tx) => addNote(tx, { trip: tripId }, body)));
  for (const id of t.slice(0, 3)) await done(db, PAU, id);
  assert.deepEqual(
    (await as(db, DAVID, (tx) => rows(tx, 'select body, folded from public.trip_notes($1)', [tripId]))).map((r) => [r.body, r.folded]),
    [['D', false], ['C', true], ['B', true], ['A', true]],
  );
  assert.deepEqual((await board(db, monthId)).map((r) => [r.body, r.board_position, r.folded]), [['Del mes', 1, false]]);

  await rejects(asAnon(db, (tx) => tx.query('select * from public.note_board_list')), /permission denied/);
  await rejects(asAnon(db, (tx) => tx.query('select * from public.month_notes($1)', [monthId])), /permission denied/);
  assert.deepEqual(await as(db, '00000000-0000-4000-8000-00000000057a', (tx) => rows(tx, 'select id from public.trip_notes($1)', [tripId])), []);
});

test('history: a change of colour only is recorded but not in the overview; every other change is', async () => {
  const db = await freshDb();
  const monthId = await as(db, DAVID, createDecember);
  const id = await as(db, DAVID, (tx) => addNote(tx, { month: monthId }, 'Aguinaldo llega el 20'));
  await as(db, PAU, (tx) => tx.query(`update public.notes set color = 'pink' where id = $1`, [id]));                         // colour only
  await as(db, PAU, (tx) => tx.query(`update public.notes set body = 'Aguinaldo llega el 18' where id = $1`, [id]));         // text only
  await as(db, DAVID, (tx) => tx.query(`update public.notes set body = 'Aguinaldo: el 18', color = 'green' where id = $1`, [id])); // both
  await done(db, DAVID, id);
  await as(db, DAVID, (tx) => tx.query(`update public.notes set deleted_at = now() where id = $1`, [id]));
  await as(db, DAVID, (tx) => tx.query(`update public.notes set deleted_at = null where id = $1`, [id]));
  const agua = await as(db, DAVID, (tx) => expenseId(tx, monthId, 'Agua'));
  await as(db, DAVID, (tx) => tx.query('update public.expenses set amount_crc = 50000 where id = $1', [agua]));

  const history = await as(db, PAU, (tx) =>
    rows(tx, `select table_name, action, in_overview, fields from public.month_history($1)
              where table_name = 'notes' or (table_name = 'expenses' and action = 'updated') order by id`, [monthId]));
  assert.deepEqual(history.map((h) => [h.table_name, h.action, h.action === 'updated' ? h.fields.map((f) => f.field).join('+') : '', h.in_overview]), [
    ['notes', 'created', '', true],
    ['notes', 'updated', 'color', false],
    ['notes', 'updated', 'body', true],
    ['notes', 'updated', 'body+color', true],
    ['notes', 'updated', 'done_at', true],
    ['notes', 'deleted', '', true],
    ['notes', 'restored', '', true],
    ['expenses', 'updated', 'amount_crc', true],
  ]);

  // The same flag in the note's own history, and on the undo of a colour change (also colour only).
  const colour = await as(db, PAU, (tx) => one(tx, `select id from public.note_history($1) where fields = '[{"field":"color","after":"pink","before":"yellow"}]'::jsonb`, [id]));
  assert.ok(colour, 'the colour-only change is in the note history');
  assert.equal((await as(db, PAU, (tx) => one(tx, 'select in_overview from public.note_history($1) where id = $2', [id, colour.id]))).in_overview, false);
  const second = await as(db, DAVID, (tx) => addNote(tx, { month: monthId }, 'Otra'));
  await as(db, DAVID, (tx) => tx.query(`update public.notes set color = 'peach' where id = $1`, [second]));
  const change = (await one(db, `select max(id) as id from public.changes where row_id = $1`, [second])).id;
  const undo = (await as(db, PAU, (tx) => one(tx, 'select public.undo_change($1) as id', [change]))).id;
  assert.deepEqual(await as(db, PAU, (tx) => one(tx, 'select in_overview, undo_of from public.change_history where id = $1', [undo])),
    { in_overview: false, undo_of: change });
  // Everything that is not a note is in the overview.
  assert.equal((await one(db, `select count(*)::int as n from public.change_history where table_name <> 'notes' and not in_overview`)).n, 0);
});

// ---- applied on a database that already has notes ----

const supabaseDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('migration: on a database that already has notes (the first notes migration live), the boards keep their notes and nothing is written', async () => {
  const db = new PGlite();
  try {
    await db.exec(await readFile(path.join(supabaseDir, 'tests', 'supabase-stubs.sql'), 'utf8'));
    const dir = path.join(supabaseDir, 'migrations');
    const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
    assert.ok(files.includes(MIGRATION) && files.indexOf(MIGRATION) === files.indexOf('20261208000100_notes.sql') + 1,
      'runs right after the first notes migration');
    for (const f of files.filter((f) => f < MIGRATION)) await db.exec(await readFile(path.join(dir, f), 'utf8'));
    await db.exec(await readFile(path.join(supabaseDir, 'seed.sql'), 'utf8'));
    await db.exec(`insert into public.allowed_emails (email, name) values ('david@example.com', 'David'), ('pau@example.com', 'Pau')`);
    await db.query(`insert into auth.users (id, email) values ($1, 'david@example.com'), ($2, 'pau@example.com')`, [DAVID, PAU]);
    const monthId = await as(db, DAVID, createDecember);
    const a = await as(db, DAVID, (tx) => addNote(tx, { month: monthId }, 'Antes'));
    await as(db, PAU, (tx) => addNote(tx, { month: monthId }, 'Después'));
    await done(db, DAVID, a);
    const before = (await one(db, 'select count(*)::int as n from public.changes')).n;

    await db.exec(await readFile(path.join(dir, MIGRATION), 'utf8'));

    assert.equal((await one(db, 'select count(*)::int as n from public.changes')).n, before, 'no history written');
    assert.deepEqual(
      (await as(db, PAU, (tx) => rows(tx, 'select body, folded from public.month_notes($1)', [monthId]))).map((r) => [r.body, r.folded]),
      [['Después', false], ['Antes', false]],
    );
    assert.ok((await as(db, PAU, (tx) => rows(tx, 'select in_overview from public.month_history($1)', [monthId]))).every((r) => r.in_overview));
  } finally {
    await db.close();
  }
});
