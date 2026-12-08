import { IDBFactory } from 'fake-indexeddb'
import { beforeEach, describe, expect, it } from 'vitest'
import { readCalloutPicture } from './calloutPictureDb.ts'
import { forgetMoves, moveOldSettings } from './oldName.ts'
import { newDesign } from './text/design.ts'
import { listDesigns } from './text/designsDb.ts'
import { listUploads, saveUpload } from './uploadsDb.ts'

/** A database as the site saved it when it was called esper-magician. */
function seed(name: string, store: string, keyPath: string | null, rows: { key?: IDBValidKey; value: unknown }[]) {
  return new Promise<void>((resolve, reject) => {
    const request = indexedDB.open(name, 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore(store, keyPath ? { keyPath } : undefined)
    }
    request.onsuccess = () => {
      const db = request.result
      const tx = db.transaction(store, 'readwrite')
      for (const row of rows) {
        if (keyPath) tx.objectStore(store).put(row.value)
        else tx.objectStore(store).put(row.value, row.key)
      }
      tx.oncomplete = () => {
        db.close()
        resolve()
      }
      tx.onerror = () => reject(tx.error)
    }
    request.onerror = () => reject(request.error)
  })
}

async function names(): Promise<string[]> {
  return (await indexedDB.databases()).map((db) => db.name ?? '').sort()
}

class MemoryStorage {
  map = new Map<string, string>()
  get length() {
    return this.map.size
  }
  key(i: number) {
    return [...this.map.keys()][i] ?? null
  }
  getItem(key: string) {
    return this.map.get(key) ?? null
  }
  setItem(key: string, value: string) {
    this.map.set(key, value)
  }
  removeItem(key: string) {
    this.map.delete(key)
  }
}

describe('moving from the old name', () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory()
    forgetMoves()
  })

  it('moves saved settings to the new name and keeps any already there', () => {
    const storage = new MemoryStorage()
    storage.setItem('esper-magician:shots-count', '7')
    storage.setItem('esper-magician:theme', 'dark')
    storage.setItem('kybernetics:theme', 'light')
    storage.setItem('someone-else', 'x')
    moveOldSettings(storage as unknown as Storage)
    expect(Object.fromEntries(storage.map)).toEqual({
      'kybernetics:shots-count': '7',
      'kybernetics:theme': 'light',
      'someone-else': 'x',
    })
  })

  it('brings the uploads, signs and callout picture across, then deletes the old databases', async () => {
    const blob = new Blob(['gif'], { type: 'image/gif' })
    const design = newDesign({ width: 170, height: 320 }, 5)
    await seed('esper-magician', 'uploads', 'id', [{ value: { id: 'koi', name: 'koi.gif', type: 'image/gif', blob, createdAt: 1 } }])
    await seed('esper-magician-designs', 'designs', 'id', [{ value: design }])
    await seed('esper-magician-callout', 'picture', null, [{ key: 'picture', value: { id: 'me', name: 'me.png', type: 'image/png', blob } }])

    expect((await listUploads()).map((upload) => upload.name)).toEqual(['koi.gif'])
    expect((await listDesigns()).map((saved) => saved.id)).toEqual([design.id])
    expect((await readCalloutPicture())?.name).toBe('me.png')
    expect(await names()).toEqual(['kybernetics', 'kybernetics-callout', 'kybernetics-designs'])
  })

  it('looks for the old databases once per browser, not on every page load', async () => {
    const storage = new MemoryStorage()
    globalThis.localStorage = storage as unknown as Storage
    try {
      await listUploads()
      forgetMoves()
      storage.setItem('kybernetics:moved-db:kybernetics', '1')
      // Made after the check: a later page load doesn't look for it again.
      await seed('esper-magician', 'uploads', 'id', [{ value: { id: 'late', name: 'late.gif', type: 'image/gif', blob: new Blob(['x']), createdAt: 1 } }])
      expect(await listUploads()).toEqual([])
      expect(await names()).toContain('esper-magician')
    } finally {
      delete (globalThis as { localStorage?: Storage }).localStorage
    }
  })

  it('makes no old database when there was none, and saves as usual', async () => {
    await saveUpload({ id: 'a', name: 'a.png', type: 'image/png', blob: new Blob(['a']), createdAt: 2 })
    expect((await listUploads()).map((upload) => upload.name)).toEqual(['a.png'])
    expect(await names()).toEqual(['kybernetics'])
  })
})
