import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, closeAll, as, one, rows, rejects, DAVID, PAU, STRANGER } from './harness.mjs';

after(closeAll);

const current = async (tx) => (await one(tx, 'select public.assistant_current_conversation() as id')).id;

test('a conversation belongs to the person who started it', async () => {
  const db = await freshDb();
  const davids = await as(db, DAVID, current);
  assert.equal(await as(db, DAVID, current), davids, 'asking again gives the same open conversation');
  const paus = await as(db, PAU, current);
  assert.notEqual(paus, davids);

  await as(db, DAVID, (tx) => tx.query(
    `update public.assistant_conversations set messages = $2::jsonb, descriptions = $3::jsonb where id = $1`,
    [davids, JSON.stringify([{ role: 'user', content: 'hola' }]), JSON.stringify({ t1: 'Agregar un gasto.' })]));
  assert.deepEqual(
    await as(db, DAVID, (tx) => one(tx, 'select messages, descriptions from public.assistant_conversations where id = $1', [davids])),
    { messages: [{ role: 'user', content: 'hola' }], descriptions: { t1: 'Agregar un gasto.' } });

  // Pau neither reads nor changes David's conversation.
  assert.deepEqual(await as(db, PAU, (tx) => rows(tx, 'select id from public.assistant_conversations where id = $1', [davids])), []);
  await as(db, PAU, (tx) => tx.query(`update public.assistant_conversations set messages = '[]' where id = $1`, [davids]));
  assert.equal((await one(db, 'select jsonb_array_length(messages)::int n from public.assistant_conversations where id = $1', [davids])).n, 1);
  // A forged owner is ignored on insert and on update.
  const forged = (await as(db, PAU, (tx) => one(tx, 'insert into public.assistant_conversations (owner_id) values ($1) returning id, owner_id', [DAVID])));
  assert.equal(forged.owner_id, PAU);
  // Messages must be a list.
  await rejects(() => as(db, DAVID, (tx) => tx.query(`update public.assistant_conversations set messages = '{}'::jsonb where id = $1`, [davids])),
    /assistant_conversations_messages_array/);

  // "Nueva conversación" puts the open one away.
  const next = (await as(db, DAVID, (tx) => one(tx, 'select public.assistant_new_conversation() as id'))).id;
  assert.notEqual(next, davids);
  assert.equal(await as(db, DAVID, current), next);
  assert.ok((await one(db, 'select closed_at from public.assistant_conversations where id = $1', [davids])).closed_at);
  assert.equal(await as(db, PAU, current), forged.id, "the other person's newest conversation is untouched");
  assert.equal((await one(db, 'select closed_at from public.assistant_conversations where id = $1', [paus])).closed_at, null);
});

test('memory is shared by the household; who wrote it is the signed-in person', async () => {
  const db = await freshDb();
  const id = (await as(db, DAVID, (tx) => one(tx,
    `insert into public.assistant_memory (content, created_by) values ('Ahorran para un carro.', $1) returning id`, [PAU]))).id;
  assert.deepEqual(await as(db, PAU, (tx) => rows(tx, 'select content, created_by from public.assistant_memory')),
    [{ content: 'Ahorran para un carro.', created_by: DAVID }]);
  await rejects(() => as(db, PAU, (tx) => tx.query(`insert into public.assistant_memory (content) values ('   ')`)), /assistant_memory_content_length/);
  await rejects(() => as(db, PAU, (tx) => tx.query(`insert into public.assistant_memory (content) values ($1)`, ['x'.repeat(501)])),
    /assistant_memory_content_length/);
  // Forgetting is a soft delete; rows are never removed.
  await as(db, PAU, (tx) => tx.query('update public.assistant_memory set deleted_at = now() where id = $1', [id]));
  await rejects(() => as(db, PAU, (tx) => tx.query('delete from public.assistant_memory')), /permission denied/);
  assert.equal((await one(db, 'select count(*)::int n from public.assistant_memory')).n, 1);
});

test('usage adds up to this month\'s spending; the cap and the mode are one shared row', async () => {
  const db = await freshDb();
  assert.deepEqual(await as(db, DAVID, (tx) => one(tx, 'select monthly_cap_usd::float cap, auto_apply, spent_usd::float spent from public.assistant_status')),
    { cap: 15, auto_apply: false, spent: 0 });

  await as(db, DAVID, (tx) => tx.query(
    `insert into public.assistant_usage (model, input_tokens, output_tokens, cost_usd, user_id, created_at)
     values ('m', 1000, 200, 0.0125, $1, now() - interval '3 years')`, [PAU]));
  await as(db, PAU, (tx) => tx.query(`insert into public.assistant_usage (model, cost_usd) values ('m', 0.5)`));
  // The forged author and date were ignored: both rows count for this month, under their real author.
  assert.deepEqual(await as(db, PAU, (tx) => rows(tx, 'select user_id from public.assistant_usage order by id')),
    [{ user_id: DAVID }, { user_id: PAU }]);
  assert.equal((await as(db, PAU, (tx) => one(tx, 'select spent_usd::float spent from public.assistant_status'))).spent, 0.5125);
  // An older month does not count (written as the owner: a person cannot backdate).
  await db.query(`insert into public.assistant_usage (model, cost_usd) values ('m', 9)`);
  await db.query(`update public.assistant_usage set created_at = now() - interval '2 months' where cost_usd = 9`);
  assert.equal((await as(db, PAU, (tx) => one(tx, 'select spent_usd::float spent from public.assistant_status'))).spent, 0.5125);
  // Usage cannot be rewritten or removed.
  await rejects(() => as(db, DAVID, (tx) => tx.query('update public.assistant_usage set cost_usd = 0')), /permission denied/);
  await rejects(() => as(db, DAVID, (tx) => tx.query('delete from public.assistant_usage')), /permission denied/);

  await as(db, PAU, (tx) => tx.query('update public.assistant_settings set monthly_cap_usd = 30, auto_apply = true'));
  assert.deepEqual(await as(db, DAVID, (tx) => one(tx, 'select monthly_cap_usd::float cap, auto_apply, updated_by from public.assistant_settings')),
    { cap: 30, auto_apply: true, updated_by: PAU });
  await rejects(() => as(db, DAVID, (tx) => tx.query('update public.assistant_settings set monthly_cap_usd = 501')), /assistant_settings_cap_range/);
  await rejects(() => as(db, DAVID, (tx) => tx.query('insert into public.assistant_settings (id) values (false)')), /permission denied|assistant_settings_one_row/);
});

test('someone outside the household sees and writes nothing; none of it is budget history', async () => {
  const db = await freshDb();
  await as(db, DAVID, current);
  await as(db, DAVID, (tx) => tx.query(`insert into public.assistant_memory (content) values ('algo')`));
  await db.query(`insert into auth.users (id, email) values ($1, 'stranger@example.com')`, [STRANGER]);
  for (const table of ['assistant_conversations', 'assistant_memory', 'assistant_usage', 'assistant_settings', 'assistant_status']) {
    assert.deepEqual(await as(db, STRANGER, (tx) => rows(tx, `select * from public.${table}`)), [], table);
  }
  await rejects(() => as(db, STRANGER, (tx) => tx.query(`insert into public.assistant_memory (content) values ('x')`)), /row-level security/);
  await rejects(() => as(db, STRANGER, (tx) => tx.query(`insert into public.assistant_usage (model) values ('m')`)), /row-level security/);
  await rejects(() => as(db, STRANGER, (tx) => tx.query('select public.assistant_current_conversation()')), /row-level security|null value/);
  await as(db, STRANGER, (tx) => tx.query('update public.assistant_settings set monthly_cap_usd = 0'));
  assert.equal((await one(db, 'select monthly_cap_usd::float cap from public.assistant_settings')).cap, 15);
  assert.equal((await one(db, `select count(*)::int n from public.changes where table_name like 'assistant%'`)).n, 0);
});
