import { afterAll, afterEach, beforeAll } from "bun:test";
import { Window } from "happy-dom";

/** Tracks response bodies being read, so teardown can wait for work that outlives an unmounted component. */
function trackResponseReads() {
  const pending = new Set<Promise<unknown>>();
  const prototype = Response.prototype as unknown as Record<string, (this: Response) => Promise<unknown>>;
  const originals = (["json", "text", "blob", "arrayBuffer"] as const).map(name => [name, prototype[name]!] as const);
  for (const [name, original] of originals) {
    prototype[name] = function () {
      const read = original.call(this);
      const settled = read.then(() => {}, () => {}).finally(() => pending.delete(settled));
      pending.add(settled);
      return read;
    };
  }
  return {
    async settle() {
      do {
        await Promise.all(pending);
        // Let the code that was waiting, and queued React scheduler callbacks, finish. It may start another read.
        await new Promise<void>(resolve => setImmediate(resolve));
      } while (pending.size);
    },
    restore() { for (const [name, original] of originals) prototype[name] = original; },
  };
}

export function useTestDom() {
  const window = new Window({ url: "http://localhost:4321/" });
  const originalGlobals = new Map<string, PropertyDescriptor | undefined>();
  let testingLibrary: typeof import("@testing-library/react/pure");
  let userEvent: typeof import("@testing-library/user-event").default;
  let reads: ReturnType<typeof trackResponseReads>;

  beforeAll(async () => {
    reads = trackResponseReads();
    const globals: Record<string, unknown> = {
      window,
      document: window.document,
      navigator: window.navigator,
      HTMLElement: window.HTMLElement,
      HTMLDialogElement: window.HTMLDialogElement,
      Node: window.Node,
      MutationObserver: window.MutationObserver,
      getComputedStyle: window.getComputedStyle.bind(window),
      ResizeObserver: class {
        observe() {}
        disconnect() {}
      },
      IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
      originalGlobals.set(
        key,
        Object.getOwnPropertyDescriptor(globalThis, key),
      );
      Object.defineProperty(globalThis, key, {
        configurable: true,
        writable: true,
        value,
      });
    }
    testingLibrary = await import("@testing-library/react/pure");
    userEvent = (await import("@testing-library/user-event")).default;
  });

  afterEach(() => testingLibrary?.cleanup());
  afterAll(async () => {
    // Components are unmounted by now; let their remaining work finish while the DOM globals still exist.
    await reads.settle();
    await window.happyDOM.close();
    await reads.settle();
    reads.restore();
    for (const [key, descriptor] of originalGlobals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });

  return {
    get document() {
      return window.document as unknown as Document;
    },
    get render() {
      return testingLibrary.render;
    },
    get within() {
      return testingLibrary.within;
    },
    get fireEvent() {
      return testingLibrary.fireEvent;
    },
    get act() {
      return testingLibrary.act;
    },
    get waitFor() {
      return testingLibrary.waitFor;
    },
    get userEvent() {
      return userEvent;
    },
  };
}
