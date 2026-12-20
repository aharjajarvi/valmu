// Names of note types and of a note without a title (task T-015).
import { type MessageKey, msg } from '@valmu/i18n';
import { markdownFirstLine, type Note, type NoteType } from '@valmu/schema';

export const NOTE_TYPE_LABELS: Readonly<Record<NoteType, MessageKey>> = {
  note: msg('note.type.note'),
  log: msg('note.type.log'),
  reference: msg('note.type.reference'),
  journal: msg('note.type.journal'),
};

/** The page of a note: a journal page is the journal of its date. */
export function notePath(note: Pick<Note, 'id' | 'type' | 'date'>): string {
  return note.type === 'journal' && note.date ? `/journal/${note.date}` : `/notes/${note.id}`;
}

/** The first line of text of a Markdown body, for a list row ("type, date, title and first line", spec UC31). */
export function firstLine(bodyMd: string): string {
  return markdownFirstLine(bodyMd);
}
