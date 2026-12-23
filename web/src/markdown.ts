// Markdown to safe DOM, for Notes and file previews. Raw HTML in the text is sanitised away;
// task-list boxes (- [ ] / - [x]) become real checkboxes that can tick the source text.
import DOMPurify from 'dompurify';
import { Marked } from 'marked';

const md = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    // A placeholder that survives sanitising; swapped for a real checkbox below.
    checkbox({ checked }) { return `<span class="task-box" data-checked="${checked ? 1 : 0}"></span>`; },
  },
});

/**
 * Renders text into target. With onTask, task boxes are clickable and report which one
 * (counted from the top) was ticked; toggleTask turns that into the new source text.
 */
export function renderMarkdown(target: HTMLElement, text: string, onTask?: (index: number, checked: boolean) => void) {
  const html = md.parse(text, { async: false }) as string;
  const frag = DOMPurify.sanitize(html, { RETURN_DOM_FRAGMENT: true, FORBID_TAGS: ['style', 'form', 'input'], FORBID_ATTR: ['style'] }) as DocumentFragment;
  frag.querySelectorAll<HTMLElement>('span.task-box').forEach((s, i) => {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'task-check';
    box.checked = s.dataset.checked === '1';
    if (onTask) box.addEventListener('change', () => onTask(i, box.checked));
    else box.disabled = true;
    s.replaceWith(box);
    box.closest('li')?.classList.add('task');
  });
  for (const a of frag.querySelectorAll('a')) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
  target.replaceChildren(frag);
}

const TASK = /^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\])/;

/** The text with the index-th task box (outside code blocks) set to checked. Unchanged if it isn't found. */
export function toggleTask(text: string, index: number, checked: boolean): string {
  const lines = text.split('\n');
  let fence = '';
  let n = 0;
  for (let i = 0; i < lines.length; i++) {
    const f = /^\s*(`{3,}|~{3,})/.exec(lines[i]);
    if (f) {
      if (!fence) fence = f[1][0];
      else if (f[1][0] === fence) fence = '';
      continue;
    }
    if (fence) continue;
    const m = TASK.exec(lines[i]);
    if (!m) continue;
    if (n++ === index) {
      lines[i] = m[1] + (checked ? 'x' : ' ') + m[3] + lines[i].slice(m[0].length);
      return lines.join('\n');
    }
  }
  return text;
}
