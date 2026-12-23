// What's new: what each version added and fixed, in plain words, newest first.
// Opening it marks the newest notes as seen, on every computer (it's kept in the profile).
import * as api from '../api';
import { prefs, setPref } from '../prefs';
import { h, icon } from '../ui';
import type { View } from './view';

const day = (s: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  return m ? new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : s;
};

/** Marks the newest notes as read, so "New" goes away everywhere. */
export function markNotesSeen() {
  const latest = api.meInfo().notes;
  if (latest && prefs.seenRelease !== latest) setPref('seenRelease', latest);
}

export default function releasesView(): View {
  const find = h('input.input.search', { type: 'search', placeholder: 'Find a version or a word, like 0.4 or folders', 'aria-label': 'Find in release notes', autocomplete: 'off' });
  const count = h('span.muted.small');
  const intro = h('p.muted');
  const list = h('div.releases');
  const none = h('p.empty-line.muted', { hidden: true }, 'No version matches. Try a version number like 0.4 or a word from the notes.');
  const el = h('div.view.releases-view',
    h('div.releases-top', intro, h('div.releases-find', find, count)),
    none, list);
  let cards: { el: HTMLElement; text: string }[] = [];

  async function load() {
    list.replaceChildren(h('div.loading', h('span.spinner'), 'Loading…'));
    try {
      const d = await api.releases();
      const running = d.running.replace(/^v/, '');
      intro.textContent = `What each version of Lugger added and fixed, newest first. This server runs ${/^\d/.test(running) ? `v${running}` : running}.`;
      cards = d.releases.map((r, i) => {
        const kinds: [string, string, string[] | undefined][] = [['plus', 'Added', r.added], ['wrap', 'Changed', r.changed], ['check', 'Fixed', r.fixed]];
        const card = h('section.card.release', { class: i === 0 ? 'latest' : '', id: `v${r.version}` },
          h('header.release-head',
            h('h2', `v${r.version}`, r.version === running ? h('span.pill.active', 'Running') : null, r.date === 'Unreleased' ? h('span.pill', 'Coming next') : null),
            h('span.muted', day(r.date))),
          h('p.release-summary', r.summary),
          kinds.filter(([, , items]) => items?.length).map(([ic, label, items]) => [
            h('p.release-kind', icon(ic, 14), label),
            h('ul.release-list', items!.map((x) => h('li', x))),
          ]));
        return { el: card, text: [r.version, r.date, r.summary, ...(r.added || []), ...(r.changed || []), ...(r.fixed || [])].join(' ').toLowerCase() };
      });
      list.replaceChildren(...cards.map((c) => c.el));
      filter();
    } catch {
      list.replaceChildren(h('p.muted', 'The release notes could not be loaded. Reload to try again.'));
    }
  }

  function filter() {
    const q = find.value.trim().toLowerCase().replace(/^v(?=\d)/, '');
    let shown = 0;
    for (const c of cards) {
      const on = !q || q.split(/\s+/).every((t) => c.text.includes(t));
      c.el.hidden = !on;
      if (on) shown++;
    }
    none.hidden = shown > 0;
    count.textContent = q ? `${shown} of ${cards.length}` : `${cards.length} versions`;
  }
  find.addEventListener('input', filter);
  load();

  return {
    title: 'What’s new',
    el,
    show: () => { markNotesSeen(); },
  };
}
