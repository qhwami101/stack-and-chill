/**
 * MINIMAL React type shim.
 *
 * @types/react could not be installed in this environment (the package registry
 * is blocked by the sandbox egress policy). This file declares only the React
 * APIs that Stack & Chill uses, so `tsc` can still check our own application logic.
 *
 * Limitations: JSX element props are NOT checked (IntrinsicElements is permissive).
 * Delete this file and install `@types/react` + `@types/react-dom` as soon as the
 * registry is reachable; then fix whatever the real types report.
 */
declare module "react" {
  export type ReactNode = unknown;
  export type Key = string | number;
  export type Dispatch<A> = (value: A) => void;
  export type SetStateAction<S> = S | ((prev: S) => S);
  export type CSSProperties = Record<string, string | number | undefined>;
  export interface RefObject<T> { current: T | null }
  export type PropsWithChildren<P = unknown> = P & { children?: ReactNode };

  export function useState<S>(initial: S | (() => S)): [S, Dispatch<SetStateAction<S>>];
  export function useEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void;
  export function useLayoutEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void;
  export function useRef<T>(initial: T): { current: T };
  export function useRef<T>(initial: T | null): RefObject<T>;
  export function useMemo<T>(factory: () => T, deps: readonly unknown[]): T;
  export function useCallback<T extends (...args: never[]) => unknown>(fn: T, deps: readonly unknown[]): T;
  export function useId(): string;
  export function useSyncExternalStore<T>(
    subscribe: (onChange: () => void) => () => void,
    getSnapshot: () => T,
    getServerSnapshot?: () => T,
  ): T;
  export function createContext<T>(defaultValue: T): {
    Provider: (props: { value: T; children?: ReactNode }) => unknown;
  };
  export function useContext<T>(ctx: { Provider: unknown } & { __t?: T }): T;
  export function startTransition(fn: () => void): void;
  export function memo<T>(component: T): T;
  export const Fragment: unknown;
  export const StrictMode: (props: { children?: ReactNode }) => unknown;
}

declare module "react-dom/client" {
  export function createRoot(el: Element): { render(node: unknown): void; unmount(): void };
}

declare module "react/jsx-runtime" {
  export const jsx: unknown;
  export const jsxs: unknown;
  export const Fragment: unknown;
}

declare namespace JSX {
  // Permissive on purpose; see the header comment.
  type Element = unknown;
  interface IntrinsicElements {
    [tag: string]: Record<string, unknown>;
  }
  interface ElementChildrenAttribute { children: unknown }
  interface IntrinsicAttributes { key?: string | number }
}
