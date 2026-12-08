/**
 * The site used to be called esper-magician, and browsers kept what people saved under that name.
 * The first time the site opens under its new name (kybernetics), it moves all of it across, so
 * nothing saved is lost: settings in localStorage, and the uploads, signs and callout picture in
 * IndexedDB. The old names live only here.
 */
const OLD = 'esper-magician'
const NEW = 'kybernetics'

/** The databases' old names, by their new ones. */
export const OLD_DATABASES: Record<string, string> = {
  kybernetics: 'esper-magician',
  'kybernetics-designs': 'esper-magician-designs',
  'kybernetics-callout': 'esper-magician-callout',
}

/** Moves settings saved as `esper-magician:…` to `kybernetics:…`, keeping any already moved. */
export function moveOldSettings(storage: Storage | null = typeof localStorage === 'undefined' ? null : localStorage) {
  if (!storage) return
  try {
    const keys: string[] = []
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i)
      if (key?.startsWith(`${OLD}:`)) keys.push(key)
    }
    for (const key of keys) {
      const moved = NEW + key.slice(OLD.length)
      const value = storage.getItem(key)
      if (value !== null && storage.getItem(moved) === null) storage.setItem(moved, value)
      storage.removeItem(key)
    }
  } catch {
    // Storage off or full: the settings start fresh, as they would have anyway.
  }
}

const moving = new Map<string, Promise<void>>()

/**
 * Before a database is first opened by its new name: copies everything from the one with the old
 * name into it, then deletes the old one. Once a page load; never fails (whatever can't be
 * copied is left where it was).
 */
export function moveOldDatabase(name: string, openNew: () => Promise<IDBDatabase>): Promise<void> {
  const from = OLD_DATABASES[name]
  if (!from || checked(name)) return Promise.resolve()
  let job = moving.get(name)
  if (!job) {
    job = copyDatabase(from, openNew).then(
      () => markChecked(name),
      () => {},
    )
    moving.set(name, job)
  }
  return job
}

/**
 * Whether this browser was already checked for the old database: nothing makes one under the old
 * name any more, so once is enough, and later page loads open the database straight away.
 */
const checkedKey = (name: string) => `${NEW}:moved-db:${name}`

function checked(name: string): boolean {
  try {
    return localStorage.getItem(checkedKey(name)) === '1'
  } catch {
    return false
  }
}

function markChecked(name: string) {
  try {
    localStorage.setItem(checkedKey(name), '1')
  } catch {
    // Checked again next time.
  }
}

/** Forgets which databases were moved, for tests that start a fresh browser. */
export function forgetMoves() {
  moving.clear()
  for (const name of Object.keys(OLD_DATABASES)) {
    try {
      localStorage.removeItem(checkedKey(name))
    } catch {
      // No storage: nothing was kept.
    }
  }
}

type Row = { key: IDBValidKey; value: unknown }

async function copyDatabase(from: string, openNew: () => Promise<IDBDatabase>) {
  if (typeof indexedDB === 'undefined' || indexedDB === null) return
  const old = await openIfThere(from)
  if (!old) return
  const rows = new Map<string, Row[]>()
  try {
    for (const store of [...old.objectStoreNames]) rows.set(store, await readAll(old, store))
  } finally {
    old.close()
  }
  const db = await openNew()
  try {
    const stores = [...rows.keys()].filter((store) => db.objectStoreNames.contains(store))
    if (stores.length > 0) {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(stores, 'readwrite')
        for (const name of stores) {
          const store = tx.objectStore(name)
          for (const { key, value } of rows.get(name)!) {
            if (store.keyPath === null) store.put(value, key)
            else store.put(value)
          }
        }
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error)
        tx.onabort = () => reject(tx.error)
      })
    }
  } finally {
    db.close()
  }
  await new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase(from)
    request.onsuccess = () => resolve()
    request.onerror = () => resolve()
    request.onblocked = () => resolve()
  })
}

/** Opens a database only if this browser already has it: never makes an empty one. */
function openIfThere(name: string): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    let request: IDBOpenDBRequest
    try {
      request = indexedDB.open(name)
    } catch {
      resolve(null)
      return
    }
    request.onupgradeneeded = (event) => {
      // Version 0 means it was never made: stop before it is.
      if (event.oldVersion === 0) request.transaction?.abort()
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = (event) => {
      event.preventDefault()
      resolve(null)
    }
  })
}

function readAll(db: IDBDatabase, store: string): Promise<Row[]> {
  return new Promise((resolve, reject) => {
    const rows: Row[] = []
    const request = db.transaction(store, 'readonly').objectStore(store).openCursor()
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) {
        resolve(rows)
        return
      }
      rows.push({ key: cursor.primaryKey, value: cursor.value })
      cursor.continue()
    }
    request.onerror = () => reject(request.error)
  })
}
