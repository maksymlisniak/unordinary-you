import { afterAll, afterEach, beforeAll } from "bun:test";
import { Window } from "happy-dom";

export function useTestDom() {
  const window = new Window({ url: "http://localhost:4321/" });
  const originalGlobals = new Map<string, PropertyDescriptor | undefined>();
  let testingLibrary: typeof import("@testing-library/react/pure");
  let userEvent: typeof import("@testing-library/user-event").default;

  beforeAll(async () => {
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
    await window.happyDOM.close();
    // Let queued React scheduler callbacks finish while their DOM globals still exist.
    await new Promise<void>(resolve => setImmediate(resolve));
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
