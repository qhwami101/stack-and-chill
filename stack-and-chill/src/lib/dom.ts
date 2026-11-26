/** Minimal DOM event shapes. The React shim does not type JSX props, so handlers annotate with these. */
export interface Ev<T = HTMLElement> {
  target: T;
  currentTarget: T;
  key: string;
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  button: number;
  preventDefault(): void;
  stopPropagation(): void;
}
export type InputEv = Ev<HTMLInputElement & HTMLTextAreaElement & HTMLSelectElement>;
