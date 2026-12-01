/**
 * Runs upstream's `node:test` files under Vitest without porting them.
 *
 * vitest.config.ts aliases `node:test` to this module, so upstream test files
 * merge in unchanged and keep merging cleanly on every upstream resync.
 * Only the subset of the node:test API that upstream's tests actually use is
 * implemented; anything else throws loudly rather than silently passing.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  it,
  test,
  vi,
} from 'vitest';

export { afterEach, beforeEach, describe, it, test };
export const before = beforeAll;
export const after = afterAll;

type AnyFn = (...args: any[]) => any;

interface MockCall {
  arguments: unknown[];
  this: unknown;
  result?: unknown;
  error?: unknown;
}

interface MockContext {
  calls: MockCall[];
  callCount: () => number;
  resetCalls: () => void;
  mockImplementation: (impl: AnyFn) => void;
  mockImplementationOnce: (impl: AnyFn) => void;
  restore: () => void;
}

type NodeMockFn<F extends AnyFn = AnyFn> = F & { mock: MockContext };

const restorers: (() => void)[] = [];

const createMockFn = <F extends AnyFn>(
  initial: AnyFn | undefined,
  restore: () => void
): NodeMockFn<F> => {
  let impl: AnyFn | undefined = initial;
  const once: AnyFn[] = [];
  const calls: MockCall[] = [];

  const fn = function (this: unknown, ...args: unknown[]) {
    const call: MockCall = { arguments: args, this: this };
    calls.push(call);
    const current = once.shift() ?? impl;
    try {
      call.result = current?.apply(this, args);
      return call.result;
    } catch (e) {
      call.error = e;
      throw e;
    }
  } as NodeMockFn<F>;

  fn.mock = {
    calls,
    callCount: () => calls.length,
    resetCalls: () => {
      calls.length = 0;
    },
    mockImplementation: (next) => {
      impl = next;
    },
    mockImplementationOnce: (next) => {
      once.push(next);
    },
    restore,
  };

  return fn;
};

const unsupported = (name: string) => () => {
  throw new Error(`nodeTestCompat: mock.${name} is not implemented`);
};

export const mock = {
  fn: <F extends AnyFn>(impl?: F): NodeMockFn<F> =>
    createMockFn<F>(impl ?? (() => undefined), () => undefined),

  method: <T extends object, K extends keyof T>(
    object: T,
    methodName: K,
    implementation?: AnyFn
  ): NodeMockFn => {
    const original = object[methodName] as unknown as AnyFn;
    const hadOwn = Object.prototype.hasOwnProperty.call(object, methodName);
    const restore = () => {
      if (hadOwn) {
        (object as any)[methodName] = original;
      } else {
        delete (object as any)[methodName];
      }
    };
    const fn = createMockFn(implementation ?? original, restore);
    (object as any)[methodName] = fn;
    restorers.push(restore);
    return fn;
  },

  restoreAll: () => {
    while (restorers.length) {
      restorers.pop()?.();
    }
  },

  reset: () => mock.restoreAll(),

  timers: {
    enable: (options?: { apis?: string[]; now?: number }) => {
      vi.useFakeTimers({
        toFake: (options?.apis ?? ['setTimeout', 'setInterval']) as any,
        now: options?.now,
      });
    },
    tick: (ms = 1) => {
      vi.advanceTimersByTime(ms);
    },
    runAll: () => {
      vi.runAllTimers();
    },
    reset: () => {
      vi.useRealTimers();
    },
  },

  getter: unsupported('getter'),
  setter: unsupported('setter'),
  module: unsupported('module'),
};
