// File names and paths from the user (task T-016; spec § 3.2 "File names are treated as
// case-sensitive and written with a safe character set, so a workspace created on Linux also works
// on Windows"). A name the user gives is only ever a display name: a stored file is named by its
// SHA-256, so no name becomes a path. A reference path is checked part by part before it is joined
// to its file root.

/** Characters no file name keeps: control characters, the path separators and the reserved characters of Windows (`:` also names an alternate data stream). */
// biome-ignore lint/suspicious/noControlCharactersInRegex: the rule is to remove control characters
const FORBIDDEN = /[\u0000-\u001f\u007f<>:"/\\|?*]/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: the rule is to refuse control characters
const FORBIDDEN_ONE = /[\u0000-\u001f\u007f<>:"/\\|?*]/;
/** Device names of Windows, with or without an extension (`CON`, `nul.txt`, `COM1`, `LPT¹`). */
const RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])$/i;

/** The longest display name, in characters (code points). */
export const FILE_NAME_MAX = 200;
/** The most parts a reference path may have. */
export const PATH_PARTS_MAX = 64;
/** The name used when nothing of the given name is left. */
export const FALLBACK_FILE_NAME = 'file';

/** True for a Windows device name, whatever its extension (`CON`, `aux.txt`, `com1 .log`). */
export function isReservedFileName(name: string): boolean {
  const stem = name.split('.')[0] ?? '';
  return RESERVED.test(stem.trimEnd());
}

/**
 * The safe display name of a file name from the user: Unicode NFC; only the part after the last
 * `/` or `\`; control and reserved characters replaced by `_`; no trailing dot or space (Windows
 * drops them); a device name gets a leading `_`; at most {@link FILE_NAME_MAX} characters, the
 * extension kept; `file` when nothing is left (`..`, an empty name).
 */
export function safeFileName(input: string): string {
  const normalized = input.normalize('NFC');
  const last = normalized.split(/[\\/]/).at(-1) ?? '';
  let name = last.replace(FORBIDDEN, '_').trim().replace(/[. ]+$/, '');
  if (name === '' || /^\.+$/.test(name)) return FALLBACK_FILE_NAME;
  if (isReservedFileName(name)) name = `_${name}`;
  const chars = Array.from(name);
  if (chars.length > FILE_NAME_MAX) {
    const dot = name.lastIndexOf('.');
    const ext = dot > 0 ? Array.from(name.slice(dot)) : [];
    const keep = ext.length > 0 && ext.length <= 20 ? ext : [];
    name = chars.slice(0, FILE_NAME_MAX - keep.length).join('') + keep.join('');
    name = name.replace(/[. ]+$/, '');
  }
  return name === '' ? FALLBACK_FILE_NAME : name;
}

/**
 * The parts of a path relative to a file root, or null when it is refused: an absolute path (`/x`,
 * `\x`, a UNC path `\\server\share`), a drive letter (`C:\x`, `C:x`), an empty part, `.` or `..`, a
 * control or reserved character (`:` of an alternate data stream included), a Windows device name,
 * or a part that ends in a dot or a space. Unicode is normalised to NFC. `/` and `\` both separate parts.
 */
export function relativeFilePath(input: string): string[] | null {
  return pathRefusal(input) === null ? input.normalize('NFC').split(/[\\/]/) : null;
}

/** Why a reference path is refused, the first rule that refuses it in this order; null when it is accepted. */
export type PathRefusal = 'empty' | 'absolute' | 'drive' | 'too-long' | 'empty-part' | 'dot-part' | 'character' | 'device-name' | 'trailing-dot-or-space';

/**
 * The rule that refuses a reference path. The rules overlap on purpose (defence in depth): `..` also
 * ends in a dot, a leading separator also makes an empty part, and a drive's `:` is also a reserved
 * character. Each rule is checked first for what it names, so that the reason, and its test, change
 * when one rule is removed (T-016 L9).
 */
export function pathRefusal(input: string): PathRefusal | null {
  const normalized = input.normalize('NFC');
  if (normalized === '') return 'empty';
  if (/^[\\/]/.test(normalized)) return 'absolute';
  if (/^[a-zA-Z]:/.test(normalized)) return 'drive';
  const parts = normalized.split(/[\\/]/);
  if (parts.length > PATH_PARTS_MAX) return 'too-long';
  for (const part of parts) {
    if (part === '') return 'empty-part';
    if (part === '.' || part === '..') return 'dot-part';
    if (FORBIDDEN_ONE.test(part)) return 'character';
    if (isReservedFileName(part)) return 'device-name';
    if (/[. ]$/.test(part)) return 'trailing-dot-or-space';
  }
  return null;
}

/** The extension of a file name, lower case, without the dot; '' when it has none. */
export function fileExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}
