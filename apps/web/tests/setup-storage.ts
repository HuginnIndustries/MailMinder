/**
 * Node 25+ defines its own experimental `localStorage`/`sessionStorage`
 * globals (undefined without --localstorage-file). Vitest's jsdom environment
 * skips window keys that already exist on the global, so jsdom's real Storage
 * never lands there. Restore it from the jsdom instance on every Node version.
 */
declare global {
  // Exposed by Vitest's jsdom environment.
  var jsdom: { window: Window } | undefined
}

for (const key of ['localStorage', 'sessionStorage'] as const) {
  if (globalThis[key] === undefined && globalThis.jsdom !== undefined) {
    Object.defineProperty(globalThis, key, {
      value: globalThis.jsdom.window[key],
      configurable: true,
      writable: true,
    })
  }
}

export {}
