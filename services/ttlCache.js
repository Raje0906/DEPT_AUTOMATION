/**
 * Simple bounded in-memory TTL cache for slow-changing reference data
 * (subjects, faculty directory, timetable slots, holidays, settings).
 */
const store = new Map();
const inflight = new Map();
const MAX_ENTRIES = 500;

async function getOrSet(key, ttlMs, loader) {
  const now = Date.now();
  const cached = store.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }

  if (inflight.has(key)) {
    return inflight.get(key);
  }

  const promise = Promise.resolve()
    .then(() => loader())
    .then((value) => {
      if (store.size >= MAX_ENTRIES) {
        const oldestKey = store.keys().next().value;
        if (oldestKey !== undefined) store.delete(oldestKey);
      }
      store.set(key, { value, expiresAt: Date.now() + ttlMs });
      return value;
    })
    .finally(() => {
      inflight.delete(key);
    });

  inflight.set(key, promise);
  return promise;
}

function invalidate(prefix) {
  if (!prefix) {
    store.clear();
    return;
  }
  for (const key of Array.from(store.keys())) {
    if (key.startsWith(prefix)) {
      store.delete(key);
    }
  }
}

function stats() {
  return { size: store.size, inflight: inflight.size };
}

module.exports = {
  getOrSet,
  invalidate,
  stats,
};
