// Autosave for one open snippet or note: debounced saves, conflicts between computers,
// and live reload when the other computer changes something you haven't touched.
import * as api from './api';
import { errorText, toast } from './ui';

export type SaveState = 'saved' | 'dirty' | 'saving' | 'error' | 'conflict' | 'empty';

export interface DocHooks {
  kind: 'code' | 'note';
  getText: () => string;
  setText: (t: string) => void;
  getMeta: () => api.Meta;
  setMeta?: (m: api.Meta) => void;
  onState: (s: SaveState) => void;
  onConflict: (theirs: api.Item) => void;
  onCreated?: (it: api.Item) => void;
}

const SAVE_DELAY = 700;

export class Doc {
  item: api.Item | null = null;
  dirty = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private saving: Promise<void> | null = null;
  private loadSeq = 0;
  private unsub: () => void;

  constructor(private hooks: DocHooks) {
    this.unsub = api.subscribe((kind, id) => {
      if (!this.item) return;
      if (kind === null || (kind === hooks.kind && id === this.item.id)) this.remoteChanged();
    });
  }

  destroy() {
    this.unsub();
    clearTimeout(this.timer);
  }

  /** Opens an item, or a fresh draft when it is null. Saves the current one first. */
  async open(it: api.Item | null, draftText = '') {
    await this.flush();
    const seq = ++this.loadSeq;
    this.item = it;
    this.dirty = false;
    if (!it) {
      this.hooks.setText(draftText);
      if (draftText) this.changed();
      else this.hooks.onState('empty');
      return;
    }
    this.hooks.setMeta?.(it.meta);
    try {
      const text = await api.bodyText(it);
      if (seq !== this.loadSeq) return;
      this.hooks.setText(text);
      this.hooks.onState('saved');
    } catch (e) {
      if (seq === this.loadSeq) toast(errorText(e), 'error');
    }
  }

  /** Call after every edit. */
  changed() {
    this.dirty = true;
    this.hooks.onState('dirty');
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.save(), SAVE_DELAY);
  }

  /** Saves now if there are unsaved edits. */
  async flush() {
    clearTimeout(this.timer);
    if (this.saving) await this.saving;
    if (this.dirty) await this.save();
  }

  private async save(force = false): Promise<void> {
    if (this.saving) {
      await this.saving;
      if (!this.dirty) return;
    }
    const text = this.hooks.getText();
    if (!this.item && !text.trim()) {
      this.dirty = false;
      this.hooks.onState('empty');
      return;
    }
    const meta = this.hooks.getMeta();
    const blob = new Blob([text], { type: 'text/plain' });
    this.hooks.onState('saving');
    this.dirty = false;
    this.saving = (async () => {
      try {
        if (!this.item) {
          this.item = await api.create(this.hooks.kind, meta, blob);
          this.hooks.onCreated?.(this.item);
        } else {
          let base = this.item;
          if (force) base = api.get(base.id) || base;
          this.item = await api.update(base, meta, blob);
        }
        this.hooks.onState(this.dirty ? 'dirty' : 'saved');
      } catch (e) {
        if (e instanceof api.ApiError && e.status === 409 && e.body?.item) {
          this.dirty = true;
          this.hooks.onState('conflict');
          const theirs = await refreshItem(e.body.item.id);
          if (theirs) this.hooks.onConflict(theirs);
        } else {
          this.dirty = true;
          this.hooks.onState('error');
          toast(`Not saved: ${errorText(e)}`, 'error');
        }
      } finally {
        this.saving = null;
      }
    })();
    return this.saving;
  }

  /** Conflict: keep my text on top of their version. */
  async keepMine() {
    const latest = this.item && api.get(this.item.id);
    if (latest) this.item = latest;
    this.dirty = true;
    await this.save(true);
  }

  /** Conflict: drop my edits and load theirs. */
  async takeTheirs() {
    const latest = this.item && api.get(this.item.id);
    this.dirty = false;
    await this.open(latest || null);
  }

  private async remoteChanged() {
    const latest = api.get(this.item!.id);
    if (!latest) {
      // deleted on another computer
      if (this.dirty) {
        this.item = null; // saving again creates a new copy, so nothing typed is lost
        this.changed();
        toast('This was deleted on another computer. Your copy was kept as a new one.', 'info');
      } else {
        this.item = null;
        this.hooks.setText('');
        this.hooks.onState('empty');
      }
      return;
    }
    if (latest.rev === this.item!.rev) {
      this.item = latest; // pinned or renamed: nothing to reload
      return;
    }
    if (this.dirty || this.saving) return; // our save will hit the conflict path
    this.item = latest;
    this.hooks.setMeta?.(latest.meta);
    this.hooks.setText(await api.bodyText(latest));
    this.hooks.onState('saved');
  }
}

async function refreshItem(id: string): Promise<api.Item | undefined> {
  await api.refreshAll().catch(() => {});
  return api.get(id);
}

export const STATE_LABEL: Record<SaveState, string> = {
  saved: 'Saved', dirty: 'Editing…', saving: 'Saving…', error: 'Not saved', conflict: 'Changed elsewhere', empty: '',
};
