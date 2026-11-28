import { RETENTION } from './telemetry.mjs';

export async function openHistory() {
  const database = await new Promise((resolve, reject) => {
    const request = indexedDB.open('motor-monitor', 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore('samples', { autoIncrement: true });
      store.createIndex('timestamp', 'timestamp');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

  let nextCleanup = 0;
  return {
    async load(now) {
      const transaction = database.transaction('samples', 'readonly');
      const range = IDBKeyRange.lowerBound(now - RETENTION);
      const request = transaction.objectStore('samples').index('timestamp').getAll(range);
      return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    },
    async append(sample) {
      const transaction = database.transaction('samples', 'readwrite');
      const store = transaction.objectStore('samples');
      store.add(sample);
      if (sample.timestamp >= nextCleanup) {
        const range = IDBKeyRange.upperBound(sample.timestamp - RETENTION, true);
        const request = store.index('timestamp').openCursor(range);
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) return;
          cursor.delete();
          cursor.continue();
        };
        transaction.addEventListener('complete', () => {
          nextCleanup = sample.timestamp + 60_000;
        }, { once: true });
      }
      return new Promise((resolve, reject) => {
        transaction.oncomplete = resolve;
        transaction.onabort = () => reject(transaction.error);
        transaction.onerror = () => reject(transaction.error);
      });
    },
  };
}
