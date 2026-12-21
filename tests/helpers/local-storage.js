// Chrome returns snapshots and notifies all open extension surfaces of a write.
module.exports = function localStorageArea() {
  const values = {};
  const listeners = new Set();
  function write(entries) {
    const changes = {};
    for (const [key, newValue] of entries) {
      if (newValue === values[key]) continue;
      changes[key] = { oldValue: values[key], newValue };
      if (newValue === undefined) delete values[key];
      else values[key] = newValue;
    }
    for (const listener of listeners) listener(changes);
  }
  return {
    onChanged: {
      addListener: listener => listeners.add(listener),
      removeListener: listener => listeners.delete(listener)
    },
    async get(keys = null) {
      return Object.fromEntries(Object.entries(values).filter(([key]) => !keys || keys.includes(key)));
    },
    async set(entries) { write(Object.entries(entries)); },
    async remove(key) { write([[key, undefined]]); }
  };
};
