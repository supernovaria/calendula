/**
 * A short list of words as chips, each with a remove button, and a field to add one (Enter or
 * Add). Used for a source's mute words and travel's work keywords. `add` cleans a new word the
 * way the backend will (and says why it can't be added); the parent saves the new list.
 */
import { useState } from 'preact/hooks';
import { Icon } from './icons';
import { Button } from './ui';

export function WordList({ words, onChange, add, placeholder, inputLabel, removeLabel, disabled }: {
  words: string[];
  /** Saves the list; a returned false (a failed save) keeps the typed word in the field. */
  onChange: (words: string[]) => void | Promise<boolean>;
  add: (words: string[], raw: string) => { words: string[]; error: string | null };
  placeholder: string;
  /** For screen readers: what the field adds. */
  inputLabel: string;
  removeLabel: (word: string) => string;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const commit = async () => {
    const r = add(words, draft);
    setError(r.error);
    if (r.error || r.words === words) return;
    const typed = draft;
    setDraft('');
    if ((await onChange(r.words)) === false) setDraft((d) => d || typed);
  };
  return (
    <div class="word-list">
      {words.map((w) => (
        <span class="word-chip" key={w}>
          {w}
          <button type="button" aria-label={removeLabel(w)} disabled={disabled} onClick={() => onChange(words.filter((x) => x !== w))}>
            <Icon name="x" size={11} strokeWidth={2.2} />
          </button>
        </span>
      ))}
      <span class="word-add">
        <input class="text-input word-input" placeholder={placeholder} aria-label={inputLabel} value={draft} disabled={disabled}
          onInput={(e) => { setDraft((e.target as HTMLInputElement).value); setError(null); }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void commit(); } }} />
        <Button size="sm" variant="ghost" icon="plus" class={draft.trim() ? '' : 'is-hidden'} tabIndex={draft.trim() ? 0 : -1} onClick={() => void commit()}>Add</Button>
      </span>
      {error && <span class="field-msg is-error word-error">{error}</span>}
    </div>
  );
}
