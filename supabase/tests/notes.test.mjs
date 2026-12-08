// Notes (migration 20261208000100_notes.sql): individual notes on a month or a shopping trip.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { freshDb, closeAll, as, asAnon, one, rows, rejects, createDecember, DAVID, PAU, STRANGER } from './harness.mjs';

after(closeAll);

const NOTES_MIGRATION = '20261208000100_notes.sql';

const addNote = async (tx, scope, body, extra = {}) =>
  (await one(
    tx,
    `insert into public.notes (month_id, grocery_trip_id, body${extra.color ? ', color' : ''})
     values ($1, $2, $3${extra.color ? ', $4' : ''}) returning id`,
    [scope.month ?? null, scope.trip ?? null, body, ...(extra.color ? [extra.color] : [])],
  )).id;
const note = (tx, id) =>
  one(tx, `select body, color, done_at is not null as done, deleted_at is not null as deleted, created_by, updated_by,
                  created_by_name, updated_by_name, locked
           from public.note_list where id = $1`, [id]);
const changesOf = (db, id) =>
  rows(db, `select action, changed_by, before ->> 'body' as before_body, after ->> 'body' as after_body, month_id
            from public.changes where table_name = 'notes' and row_id = $1 order by id`, [id]);
const trip = async (tx) => (await one(tx, 'select public.grocery_current_trip() as id')).id;

test('notes: add, edit, colour, lista / reabrir, delete and restore, each recorded with who and when', async () => {
  const db = await freshDb();
  const monthId = await as(db, DAVID, createDecember);

  // A new note: trimmed, the author's default colour, at the top of its board.
  const id = await as(db, DAVID, (tx) => addNote(tx, { month: monthId }, '  Aguinaldo llega el 20  '));
  assert.deepEqual(await as(db, PAU, (tx) => note(tx, id)), {
    body: 'Aguinaldo llega el 20', color: 'yellow', done: false, deleted: false, created_by: DAVID, updated_by: DAVID,
    created_by_name: 'David', updated_by_name: 'David', locked: false,
  });
  // Pau's notes start with her own colour.
  const pau = await as(db, PAU, (tx) => addNote(tx, { month: monthId }, 'Pagar marchamo'));
  assert.equal((await as(db, PAU, (tx) => note(tx, pau))).color, 'blue');

  // Pau edits David's note: updated_by moves, created_by stays (a forged one is ignored).
  await as(db, PAU, (tx) => tx.query(
    `update public.notes set body = 'Aguinaldo llega el 18', color = 'green', created_by = $2, updated_by = $2 where id = $1`, [id, DAVID]));
  assert.deepEqual(await as(db, DAVID, async (tx) => {
    const n = await note(tx, id);
    return [n.body, n.color, n.created_by, n.updated_by];
  }), ['Aguinaldo llega el 18', 'green', DAVID, PAU]);

  // A no-op update records nothing and does not change who last edited it.
  await as(db, DAVID, (tx) => tx.query(`update public.notes set body = 'Aguinaldo llega el 18' where id = $1`, [id]));
  assert.equal((await as(db, DAVID, (tx) => note(tx, id))).updated_by, PAU);

  // Lista: the database stamps the time (a client time is not trusted), reabrir clears it.
  await as(db, DAVID, (tx) => tx.query(`update public.notes set done_at = '2001-01-01' where id = $1`, [id]));
  const doneAt = (await one(db, 'select done_at > now() - interval \'1 minute\' as recent from public.notes where id = $1', [id])).recent;
  assert.equal(doneAt, true);
  await as(db, PAU, (tx) => tx.query(`update public.notes set done_at = null where id = $1`, [id]));
  assert.equal((await as(db, PAU, (tx) => note(tx, id))).done, false);

  // Soft delete and restore.
  await as(db, DAVID, (tx) => tx.query(`update public.notes set deleted_at = now() where id = $1`, [id]));
  assert.deepEqual((await as(db, DAVID, (tx) => rows(tx, 'select body from public.month_notes($1)', [monthId]))).map((r) => r.body), ['Pagar marchamo']);
  await as(db, PAU, (tx) => tx.query(`update public.notes set deleted_at = null where id = $1`, [id]));

  const recorded = await changesOf(db, id);
  assert.deepEqual(recorded.map((c) => [c.action, c.changed_by]), [
    ['created', DAVID], ['updated', PAU], ['updated', DAVID], ['updated', PAU], ['deleted', DAVID], ['restored', PAU],
  ]);
  assert.ok(recorded.every((c) => c.month_id === monthId), 'month notes are in that month');
  assert.deepEqual([recorded[1].before_body, recorded[1].after_body], ['Aguinaldo llega el 20', 'Aguinaldo llega el 18']);

  // The history view: the note is named by an excerpt; bookkeeping columns are not "fields".
  const history = await as(db, DAVID, (tx) => rows(tx, 'select action, row_name, fields, changed_by_name from public.note_history($1)', [id]));
  assert.equal(history.length, 6);
  assert.equal(history[0].action, 'restored');
  assert.equal(history.at(-1).row_name, 'Aguinaldo llega el 20');
  assert.deepEqual(history.find((h) => h.changed_by_name === 'pau' && h.fields.some((f) => f.field === 'body')).fields.map((f) => f.field), ['body', 'color']);
  assert.deepEqual(history.at(-1).fields.map((f) => f.field).sort(), ['body', 'color', 'sort_order']);
});

test('notes: one scope, a sensible text, a known colour; they never move and are never physically deleted', async () => {
  const db = await freshDb();
  const monthId = await as(db, DAVID, createDecember);
  const tripId = await as(db, DAVID, trip);
  await rejects(as(db, DAVID, (tx) => tx.query(`insert into public.notes (body) values ('x')`)), /notes_one_scope/);
  await rejects(as(db, DAVID, (tx) => tx.query(`insert into public.notes (month_id, grocery_trip_id, body) values ($1, $2, 'x')`, [monthId, tripId])), /notes_one_scope/);
  await rejects(as(db, DAVID, (tx) => addNote(tx, { month: monthId }, '   \n  ')), /notes_body_length/);
  await rejects(as(db, DAVID, (tx) => addNote(tx, { month: monthId }, 'x'.repeat(501))), /notes_body_length/);
  await as(db, DAVID, (tx) => addNote(tx, { month: monthId }, 'y'.repeat(500)));
  await rejects(as(db, DAVID, (tx) => addNote(tx, { month: monthId }, 'rojo', { color: 'red' })), /notes_color/);
  const id = await as(db, DAVID, (tx) => addNote(tx, { month: monthId }, 'Verde', { color: 'green' }));
  assert.equal((await one(db, 'select color from public.notes where id = $1', [id])).color, 'green');
  await rejects(as(db, DAVID, (tx) => tx.query(`update public.notes set month_id = null, grocery_trip_id = $2 where id = $1`, [id, tripId])), /cannot move/);
  // No DELETE privilege, and not even the owner can delete one.
  await rejects(as(db, DAVID, (tx) => tx.query(`delete from public.notes where id = $1`, [id])), /permission denied/);
  await rejects(db.query(`delete from public.notes where id = $1`, [id]), /cannot be deleted/);
  // New notes go on top of their own board.
  const order = await as(db, DAVID, (tx) => rows(tx, 'select body from public.month_notes($1)', [monthId]));
  assert.equal(order[0].body, 'Verde');
});

test('notes: a closed month locks its notes; a finished trip freezes its notes', async () => {
  const db = await freshDb();
  const monthId = await as(db, DAVID, createDecember);
  const id = await as(db, DAVID, (tx) => addNote(tx, { month: monthId }, 'Revisar el recibo de la luz'));
  await as(db, PAU, (tx) => tx.query(`update public.months set closed_at = now() where id = $1`, [monthId]));
  assert.equal((await as(db, DAVID, (tx) => note(tx, id))).locked, true);
  await rejects(as(db, DAVID, (tx) => addNote(tx, { month: monthId }, 'Otra')), /is closed/);
  for (const set of [`body = 'cambio'`, `color = 'pink'`, 'done_at = now()', 'deleted_at = now()']) {
    await rejects(as(db, DAVID, (tx) => tx.query(`update public.notes set ${set} where id = $1`, [id])), /is closed/);
  }
  const info = await as(db, DAVID, (tx) => one(tx, 'select * from public.note_board_info($1, null)', [monthId]));
  assert.deepEqual(info, { open_count: 1, done_count: 0, deleted_count: 0, locked: true, default_color: 'yellow' });
  // Reopened: notes can change again.
  await as(db, PAU, (tx) => tx.query(`update public.months set closed_at = null where id = $1`, [monthId]));
  await as(db, DAVID, (tx) => tx.query(`update public.notes set done_at = now() where id = $1`, [id]));

  // A trip's notes: free while the trip is open, frozen with it once finished.
  const tripId = await as(db, DAVID, trip);
  const t = await as(db, PAU, (tx) => addNote(tx, { trip: tripId }, 'Pasar por la farmacia'));
  await as(db, DAVID, (tx) => tx.query(`update public.notes set body = 'Pasar por la farmacia y el banco' where id = $1`, [t]));
  await as(db, DAVID, (tx) => tx.query('select public.grocery_finish_trip($1)', [tripId]));
  assert.equal((await as(db, DAVID, (tx) => note(tx, t))).locked, true);
  await rejects(as(db, DAVID, (tx) => tx.query(`update public.notes set done_at = now() where id = $1`, [t])), /trip is finished/);
  await rejects(as(db, DAVID, (tx) => addNote(tx, { trip: tripId }, 'tarde')), /trip is finished/);
  // Kept with the finished trip; the next trip starts with none.
  assert.deepEqual((await as(db, DAVID, (tx) => rows(tx, 'select body from public.trip_notes($1)', [tripId]))).map((r) => r.body),
    ['Pasar por la farmacia y el banco']);
  const next = await as(db, DAVID, trip);
  assert.deepEqual(await as(db, DAVID, (tx) => rows(tx, 'select body from public.trip_notes($1)', [next])), []);
  // Trip notes are recorded, but not in any month's history.
  assert.deepEqual((await changesOf(db, t)).map((c) => [c.action, c.month_id]), [['created', null], ['updated', null]]);
  assert.equal((await as(db, DAVID, (tx) => rows(tx, `select 1 from public.month_history($1) where table_name = 'notes'`, [monthId]))).length, 2);
});

test('notes: undo and restore through undo_change; refused in a closed month and on a newer edit', async () => {
  const db = await freshDb();
  const monthId = await as(db, DAVID, createDecember);
  const id = await as(db, DAVID, (tx) => addNote(tx, { month: monthId }, 'Comprar regalos'));
  const lastChange = async () => (await one(db, `select max(id)::int id from public.changes where table_name = 'notes' and row_id = $1`, [id])).id;

  await as(db, PAU, (tx) => tx.query(`update public.notes set body = 'Comprar regalos (Pau)', color = 'pink' where id = $1`, [id]));
  const edit = await lastChange();
  await as(db, DAVID, (tx) => tx.query(`update public.notes set done_at = now() where id = $1`, [id]));
  const done = await lastChange();

  // Undo of the edit while "lista" is on: only body and colour go back.
  const undo = (await as(db, DAVID, (tx) => one(tx, 'select public.undo_change($1)::int as id', [edit]))).id;
  assert.deepEqual(await as(db, DAVID, async (tx) => {
    const n = await note(tx, id);
    return [n.body, n.color, n.done, n.updated_by];
  }), ['Comprar regalos', 'yellow', true, DAVID]);
  assert.equal((await one(db, 'select undo_of::int u from public.changes where id = $1', [undo])).u, edit);
  // Undo of "lista" reopens it.
  await as(db, PAU, (tx) => tx.query('select public.undo_change($1)', [done]));
  assert.equal((await as(db, PAU, (tx) => note(tx, id))).done, false);

  // A newer edit blocks undoing an older edit of the same field.
  await as(db, PAU, (tx) => tx.query(`update public.notes set body = 'Uno' where id = $1`, [id]));
  const older = await lastChange();
  await as(db, PAU, (tx) => tx.query(`update public.notes set body = 'Dos' where id = $1`, [id]));
  await rejects(as(db, DAVID, (tx) => tx.query('select public.undo_change($1)', [older])), /changed again since/);

  // Delete -> Restaurar; undo of the creation soft-deletes.
  await as(db, DAVID, (tx) => tx.query(`update public.notes set deleted_at = now() where id = $1`, [id]));
  const deleted = await lastChange();
  await as(db, PAU, (tx) => tx.query('select public.undo_change($1)', [deleted]));
  assert.equal((await as(db, PAU, (tx) => note(tx, id))).deleted, false);
  const created = (await one(db, `select min(id)::int id from public.changes where table_name = 'notes' and row_id = $1`, [id])).id;
  await as(db, PAU, (tx) => tx.query('select public.undo_change($1)', [created]));
  assert.equal((await as(db, PAU, (tx) => note(tx, id))).deleted, true);
  await rejects(as(db, PAU, (tx) => tx.query('select public.undo_change($1)', [created])), /already deleted/);

  // Closed month: no undo.
  const restore = await lastChange();
  await as(db, DAVID, (tx) => tx.query(`update public.months set closed_at = now() where id = $1`, [monthId]));
  await rejects(as(db, PAU, (tx) => tx.query('select public.undo_change($1)', [restore])), /is closed/);

  // The excerpt: one line, at most 40 characters.
  assert.equal((await one(db, `select public.note_excerpt($1) e`, ['  Una nota\nlarga que dice muchas cosas y sigue y sigue  '])).e,
    'Una nota larga que dice muchas cosas y…');
});

test('notes: the board reads (order, counts, locked, default colour) and history follow RLS', async () => {
  const db = await freshDb();
  const monthId = await as(db, DAVID, createDecember);
  const a = await as(db, DAVID, (tx) => addNote(tx, { month: monthId }, 'Primera'));
  await as(db, PAU, (tx) => addNote(tx, { month: monthId }, 'Segunda'));
  const c = await as(db, DAVID, (tx) => addNote(tx, { month: monthId }, 'Tercera'));
  await as(db, DAVID, (tx) => tx.query(`update public.notes set done_at = now() where id = $1`, [a]));
  await as(db, PAU, (tx) => tx.query(`update public.notes set color = 'pink' where id = $1`, [a]));
  await as(db, DAVID, (tx) => tx.query(`update public.notes set deleted_at = now() where id = $1`, [c]));
  // Who marked it "lista" (from its history), not who touched it last.
  assert.deepEqual(await as(db, PAU, (tx) => one(tx, 'select done_by_name, updated_by_name from public.note_list where id = $1', [a])),
    { done_by_name: 'David', updated_by_name: 'pau' });
  assert.deepEqual(
    (await as(db, PAU, (tx) => rows(tx, 'select body, created_by_name, done_at is not null as done from public.month_notes($1)', [monthId])))
      .map((r) => [r.body, r.created_by_name, r.done]),
    [['Segunda', 'pau', false], ['Primera', 'David', true]],
  );
  assert.deepEqual(await as(db, PAU, (tx) => one(tx, 'select * from public.note_board_info($1)', [monthId])),
    { open_count: 1, done_count: 1, deleted_count: 1, locked: false, default_color: 'blue' });
  await rejects(as(db, DAVID, (tx) => tx.query('select * from public.note_board_info(null, null)')), /give a month or a shopping trip/);

  // Not a member / signed out: nothing.
  assert.deepEqual(await as(db, STRANGER, (tx) => rows(tx, 'select id from public.notes')), []);
  assert.deepEqual(await as(db, STRANGER, (tx) => rows(tx, 'select id from public.month_notes($1)', [monthId])), []);
  await rejects(as(db, STRANGER, (tx) => addNote(tx, { month: monthId }, 'intruso')), /row-level security/);
  await rejects(asAnon(db, (tx) => tx.query('select id from public.notes')), /permission denied/);
  await rejects(asAnon(db, (tx) => tx.query('select * from public.note_list')), /permission denied/);
  await rejects(as(db, DAVID, (tx) => tx.query('select public.import_legacy_notes()')), /permission denied/);
});

// ---- the old text boxes become notes ----

const supabaseDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SUPABASE_STUBS = await readFile(path.join(supabaseDir, 'tests', 'supabase-stubs.sql'), 'utf8');

/** A database as it was BEFORE the notes migration (every earlier migration, seed, two users). */
async function databaseBeforeNotes() {
  const db = new PGlite();
  await db.exec(SUPABASE_STUBS);
  const dir = path.join(supabaseDir, 'migrations');
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql') && f < NOTES_MIGRATION).sort();
  for (const f of files) await db.exec(await readFile(path.join(dir, f), 'utf8'));
  await db.exec(await readFile(path.join(supabaseDir, 'seed.sql'), 'utf8'));
  await db.exec(`insert into public.allowed_emails (email, name) values ('david@example.com', 'David'), ('pau@example.com', 'Pau')`);
  await db.query(`insert into auth.users (id, email) values ($1, 'david@example.com'), ($2, 'pau@example.com')`, [DAVID, PAU]);
  return db;
}

test('data migration: every old month note and trip note becomes a note, with its author and time, without history noise, once', async () => {
  const db = await databaseBeforeNotes();
  try {
    // Old-style notes, written through the old app's paths.
    const dec = await as(db, DAVID, createDecember);
    const jan = await as(db, DAVID, (tx) => one(tx, `select public.create_month_from_base('Enero 2027', '2027-01-01', 3975, 436, null, '2026-12-30', '2027-01-15') as id`)).then((r) => r.id);
    const feb = await as(db, DAVID, (tx) => one(tx, `select public.create_month_from_base('Febrero 2027', '2027-02-01', 3975, 436, null, '2027-01-30', '2027-02-15') as id`)).then((r) => r.id);
    await as(db, DAVID, (tx) => tx.query(`update public.months set note = 'Primera versión' where id = $1`, [dec]));
    await as(db, PAU, (tx) => tx.query(`update public.months set note = '  Aguinaldo llega el 20  ' where id = $1`, [dec]));
    const pauWroteAt = (await one(db, `select max(changed_at) t from public.changes where row_id = $1`, [dec])).t;
    // A long note in a month that is then closed.
    const long = `${'Lista de pendientes para enero: '.repeat(20)}fin.`;
    await as(db, DAVID, (tx) => tx.query(`update public.months set note = $2 where id = $1`, [jan, long]));
    await as(db, DAVID, (tx) => tx.query(`update public.months set closed_at = now() where id = $1`, [jan]));
    // Empty / blank notes are not notes.
    await as(db, DAVID, (tx) => tx.query(`update public.months set note = '   ' where id = $1`, [feb]));
    // A finished trip with a note, and the open trip with one.
    const oldTrip = await as(db, PAU, trip);
    await as(db, PAU, (tx) => tx.query(`update public.grocery_trips set note = 'Pasar por la farmacia' where id = $1`, [oldTrip]));
    await as(db, DAVID, (tx) => tx.query('select public.grocery_finish_trip($1)', [oldTrip]));
    const openTrip = await as(db, DAVID, trip);
    await as(db, DAVID, (tx) => tx.query(`update public.grocery_trips set note = 'Hay oferta de café' where id = $1`, [openTrip]));
    const changesBefore = (await one(db, 'select count(*)::int n from public.changes')).n;

    // The migration, as the owner (like `supabase db push`).
    await db.exec(await readFile(path.join(supabaseDir, 'migrations', NOTES_MIGRATION), 'utf8'));

    const made = await rows(db, `select month_id, grocery_trip_id, body, color, created_by, created_at, updated_by, imported_from,
                                        sort_order, done_at, deleted_at from public.notes order by imported_from desc, month_id, sort_order`);
    const decNotes = made.filter((n) => n.month_id === dec);
    assert.equal(decNotes.length, 1);
    assert.equal(decNotes[0].body, 'Aguinaldo llega el 20');
    assert.equal(decNotes[0].created_by, PAU, 'the author is whoever last wrote the old note');
    assert.equal(decNotes[0].updated_by, PAU);
    assert.equal(decNotes[0].color, 'blue', "the author's colour");
    assert.equal(new Date(decNotes[0].created_at).getTime(), new Date(pauWroteAt).getTime(), 'when it was last written');
    assert.equal(decNotes[0].imported_from, 'months.note');

    const janNotes = made.filter((n) => n.month_id === jan);
    assert.ok(janNotes.length === 2, 'a text over 500 characters becomes two notes');
    assert.ok(janNotes.every((n) => n.body.length <= 500 && n.created_by === DAVID && n.color === 'yellow'));
    assert.equal(janNotes.map((n) => n.body).join(' '), long.trim(), 'nothing is lost: cut at a space');
    assert.deepEqual(janNotes.map((n) => n.sort_order), [1, 2]);
    assert.equal(made.filter((n) => n.month_id === feb).length, 0);

    const tripNotes = made.filter((n) => n.grocery_trip_id !== null);
    assert.deepEqual(tripNotes.map((n) => [n.grocery_trip_id, n.body, n.created_by, n.imported_from]).sort(), [
      [oldTrip, 'Pasar por la farmacia', PAU, 'grocery_trips.note'],
      [openTrip, 'Hay oferta de café', DAVID, 'grocery_trips.note'],
    ].sort());
    assert.ok(made.every((n) => n.done_at === null && n.deleted_at === null));

    // No history noise, and the triggers are back on afterwards.
    assert.equal((await one(db, 'select count(*)::int n from public.changes')).n, changesBefore);
    assert.deepEqual(
      (await rows(db, `select tgname from pg_trigger where tgrelid = 'public.notes'::regclass and not tgisinternal and tgenabled = 'D'`)),
      [],
    );
    // What the app reads: the boards, with the author's name; the closed month's notes are locked.
    assert.deepEqual((await as(db, DAVID, (tx) => rows(tx, 'select body, created_by_name, locked from public.month_notes($1)', [dec]))),
      [{ body: 'Aguinaldo llega el 20', created_by_name: 'Pau', locked: false }]);
    assert.ok((await as(db, DAVID, (tx) => rows(tx, 'select locked from public.month_notes($1)', [jan]))).every((r) => r.locked));
    assert.deepEqual((await as(db, DAVID, (tx) => rows(tx, 'select body from public.trip_notes($1)', [openTrip]))).map((r) => r.body), ['Hay oferta de café']);

    // Idempotent: running the import again adds nothing; a note typed meanwhile in the old box is
    // picked up as one more note; an imported note that was deleted is not brought back.
    assert.equal((await one(db, 'select public.import_legacy_notes() n')).n, 0);
    await as(db, DAVID, (tx) => tx.query(`update public.notes set deleted_at = now() where month_id = $1`, [dec]));
    await as(db, PAU, (tx) => tx.query(`update public.months set note = 'Aguinaldo llega el 18' where id = $1`, [dec]));
    const changesNow = (await one(db, 'select count(*)::int n from public.changes')).n;
    assert.equal((await one(db, 'select public.import_legacy_notes() n')).n, 1);
    assert.equal((await one(db, 'select count(*)::int n from public.changes')).n, changesNow);
    assert.deepEqual((await as(db, DAVID, (tx) => rows(tx, 'select body from public.month_notes($1)', [dec]))).map((r) => r.body),
      ['Aguinaldo llega el 18']);
    assert.equal((await one(db, 'select public.import_legacy_notes() n')).n, 0);

    // After the import the notes behave like any other: audited, guarded.
    await rejects(as(db, DAVID, (tx) => tx.query(`update public.notes set done_at = now() where month_id = $1`, [jan])), /is closed/);
    await as(db, DAVID, (tx) => tx.query(`update public.notes set done_at = now() where grocery_trip_id = $1`, [openTrip]));
    assert.equal((await one(db, `select count(*)::int n from public.changes where table_name = 'notes'`)).n, 2);
  } finally {
    await db.close();
  }
});
