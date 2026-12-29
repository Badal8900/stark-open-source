const OLD = 'ult' + 'ron'; // what this app was called before it was Stark

/** Settings saved under the app's old name move to the new one, once. */
export function moveOldNames(store: Storage): void {
  for (const key of Object.keys(store)) {
    if (!key.startsWith(OLD)) continue;
    const now = 'stark' + key.slice(OLD.length);
    const value = store.getItem(key);
    if (value !== null && store.getItem(now) === null) store.setItem(now, value.split(`"${OLD}`).join('"stark'));
    store.removeItem(key);
  }
}

try {
  moveOldNames(localStorage);
} catch {
  /* storage blocked: nothing to move */
}
