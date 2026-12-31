import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createClient } from '../src/api.js'

test('draft sync requires a complete write receipt before a push can advance', async (t) => {
  const client = createClient({ api: 'https://fixture.invalid', key: 'fixture' })
  const push = () => client.writeFiles([{ path: 'assets/demo.css', content: 'body {}' }], ['old.css'])
  const replies = [
    new Response('<html>Maintenance</html>'), new Response(null, { status: 204 }),
    Response.json(null), Response.json({}), Response.json({ saved: 0, deleted: 1 }),
    Response.json({ saved: 1, deleted: 0 }, { status: 202 }), Response.json({ saved: 1, deleted: 1, seeded: 4 }),
  ]
  t.mock.method(globalThis, 'fetch', async () => replies.shift())
  for (let i = 0; i < 5; i++) await assert.rejects(push(), { code: 'invalid_response' })
  await assert.rejects(push(), { code: 'invalid_response', status: 202 })
  assert.deepEqual(await push(), { saved: 1, deleted: 1, seeded: 4 })
  assert.equal(replies.length, 0)
})

test('preserves API errors and distinguishes interrupted response bodies from success', async (t) => {
  const client = createClient({ api: 'https://fixture.invalid', key: 'fixture' })
  const replies = [
    Response.json({ error: 'wrong_store', message: 'Fixture' }, { status: 409 }),
    new Response(new ReadableStream({ start(c) { c.error(new TypeError('closed')) } })),
  ]
  t.mock.method(globalThis, 'fetch', async () => replies.shift())
  await assert.rejects(client.store(), { code: 'wrong_store', status: 409, message: 'Fixture' })
  await assert.rejects(client.store(), { code: 'network_error' })
})
