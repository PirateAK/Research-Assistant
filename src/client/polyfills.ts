/**
 * Fills for older Safari on an iPad (Safari 15 and 16).
 * Each fill runs only when the browser does not have the method.
 * Import this file first, before React and the app.
 */

type Resolvers<T> = {
  promise: Promise<T>
  resolve: (value: T | PromiseLike<T>) => void
  reject: (reason?: unknown) => void
}

const promiseClass = Promise as unknown as {
  withResolvers?: <T>() => Resolvers<T>
}

if (!promiseClass.withResolvers) {
  promiseClass.withResolvers = function <T>() {
    let resolve!: (value: T | PromiseLike<T>) => void
    let reject!: (reason?: unknown) => void
    const promise = new Promise<T>((done, fail) => {
      resolve = done
      reject = fail
    })
    return { promise, resolve, reject }
  }
}

if (!Array.prototype.at) {
  Object.defineProperty(Array.prototype, 'at', {
    configurable: true,
    writable: true,
    value(this: unknown[], index: number) {
      const step = Math.trunc(index) || 0
      const place = step < 0 ? this.length + step : step
      return this[place]
    },
  })
}

if (!Object.hasOwn) {
  Object.hasOwn = (object: object, key: PropertyKey) =>
    Object.prototype.hasOwnProperty.call(object, key)
}

if (!Array.prototype.flatMap) {
  Object.defineProperty(Array.prototype, 'flatMap', {
    configurable: true,
    writable: true,
    value<T, U>(this: T[], mapper: (item: T, index: number) => U | U[]) {
      return this.reduce<U[]>(
        (list, item, index) => list.concat(mapper(item, index) as U | U[]),
        [],
      )
    },
  })
}

if (!String.prototype.replaceAll) {
  Object.defineProperty(String.prototype, 'replaceAll', {
    configurable: true,
    writable: true,
    value(this: string, find: string | RegExp, swap: string) {
      return find instanceof RegExp
        ? this.replace(new RegExp(find.source, find.flags.includes('g') ? find.flags : `${find.flags}g`), swap)
        : this.split(find).join(swap)
    },
  })
}

const globalAny = globalThis as unknown as { structuredClone?: (value: unknown) => unknown }

if (typeof globalAny.structuredClone !== 'function') {
  globalAny.structuredClone = (value: unknown) => JSON.parse(JSON.stringify(value))
}

const cryptoAny = globalThis.crypto as unknown as { randomUUID?: () => string } | undefined

if (cryptoAny && typeof cryptoAny.randomUUID !== 'function') {
  cryptoAny.randomUUID = () => {
    const bytes = new Uint8Array(16)
    globalThis.crypto.getRandomValues(bytes)
    bytes[6] = (bytes[6]! & 0x0f) | 0x40
    bytes[8] = (bytes[8]! & 0x3f) | 0x80
    const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  }
}
