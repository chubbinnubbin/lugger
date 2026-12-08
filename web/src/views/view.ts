/** A section of the app. Views are built once and kept, so switching is instant. */
export interface View {
  title: string;
  el: HTMLElement;
  actions?: () => Node[];
  show?: () => void;
  hide?: () => void;
  destroy?: () => void;
  paste?: (e: ClipboardEvent) => void;
}

import * as api from '../api';

/** An item another page asked this one to open (Home, quick paste). */
export function takeOpen(kind: api.Kind): api.Item | undefined {
  const id = sessionStorage.getItem('lugger.open');
  const it = id ? api.get(id) : undefined;
  if (it && it.kind === kind) {
    sessionStorage.removeItem('lugger.open');
    return it;
  }
  return undefined;
}
