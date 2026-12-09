const test = require('node:test');
const assert = require('node:assert/strict');
const ttlCache = require('./ttlCache');

test('ttlCache caches values, deduplicates inflight calls, and invalidates by prefix', async () => {
  ttlCache.invalidate();
  let calls = 0;
  const loader = async () => {
    calls++;
    await new Promise(r => setTimeout(r, 15));
    return { items: [1, 2, 3] };
  };

  // Concurrent calls share 1 loader execution
  const [a, b] = await Promise.all([
    ttlCache.getOrSet('subjects:all', 5000, loader),
    ttlCache.getOrSet('subjects:all', 5000, loader),
  ]);
  assert.deepEqual(a, b);
  assert.equal(calls, 1);

  // Subsequent hit uses cache
  await ttlCache.getOrSet('subjects:all', 5000, loader);
  assert.equal(calls, 1);

  // Prefix invalidation forces reload
  ttlCache.invalidate('subjects:');
  await ttlCache.getOrSet('subjects:all', 5000, loader);
  assert.equal(calls, 2);
});
