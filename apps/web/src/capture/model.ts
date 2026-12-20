// Pure helpers of the capture line, the paste dialog and the command palette (task T-012). No
// React here, so the unit suite tests them. The parsing and the resolution themselves are the shared
// core's (`parseCapture`, `resolveCapture` of @valmu/schema), the same code the server runs.
import {
  type CaptureChip,
  type CaptureChoices,
  type CaptureData,
  type CaptureTarget,
  type ContainerItem,
  isTokenWord,
  namedMatches,
  type PeopleResponse,
  parseCapture,
  projectCandidates,
  type ResolvedCapture,
  resolveCapture,
  type Site,
  siteCandidates,
  splitCapturePrefix,
  type Tag,
  tagCandidates,
  type TreeResponse,
} from '@valmu/schema';

/**
 * The resolution data of a workspace from its tree, its people, (T-013) its sites (live rows only;
 * sites that are not archived) and (T-019) its live tags. `sites` is empty while the feature `sites` is off.
 */
export function captureDataFrom(tree: TreeResponse, people: PeopleResponse, sites: readonly Site[] = [], tags: readonly Tag[] = []): CaptureData {
  return {
    inboxId: tree.inbox.id,
    containers: tree.items
      .filter((i): i is ContainerItem & { kind: 'project' | 'area'; name: string } => i.kind !== 'inbox' && i.deletedAt === null && i.name !== null)
      // T-013: the default site of a project; an area's is kept hidden and does not apply (the server's rule).
      .map((i) => ({ id: i.id, kind: i.kind, name: i.name, captureCode: i.captureCode, siteId: i.kind === 'project' ? i.siteId : null })),
    people: people.people.filter((p) => p.deletedAt === null).map((p) => ({ id: p.id, name: p.name })),
    organizations: people.organizations.filter((o) => o.deletedAt === null).map((o) => ({ id: o.id, name: o.name })),
    sites: sites.filter((s) => s.archivedAt === null).map((s) => ({ id: s.id, name: s.name, captureCode: s.captureCode })),
    tags: tags.map((t) => ({ id: t.id, name: t.name })),
  };
}

/** The name of a target in `data`. */
export function targetName(data: CaptureData, target: CaptureTarget): string {
  if (target.kind === 'person') return data.people.find((p) => p.id === target.id)?.name ?? '';
  if (target.kind === 'organization') return data.organizations.find((o) => o.id === target.id)?.name ?? '';
  if (target.kind === 'site') return data.sites?.find((s) => s.id === target.id)?.name ?? '';
  if (target.kind === 'tag') return data.tags?.find((t) => t.id === target.id)?.name ?? '';
  return data.containers.find((c) => c.id === target.id)?.name ?? '';
}

/** The capture code of a project, an area or a site, or null. */
export function targetCode(data: CaptureData, target: CaptureTarget): string | null {
  if (target.kind === 'site') return data.sites?.find((s) => s.id === target.id)?.captureCode ?? null;
  return data.containers.find((c) => c.id === target.id)?.captureCode ?? null;
}

/**
 * The project or area of the open page (spec UC1: "The default project is the page currently open"), or null.
 * T-044: on any tab of it (`/projects/<id>/<tab>`).
 */
export function containerOfPath(pathname: string): string | null {
  const m = /^\/(?:projects|areas)\/([^/]+)(?:\/[^/]+)?\/?$/.exec(pathname);
  return m?.[1] ? decodeURIComponent(m[1]) : null;
}

/** T-037 O6 (finding F12 of T-032): the site of the open site page (`/sites/$siteId`), or null. */
export function siteOfPath(pathname: string): string | null {
  const m = /^\/sites\/([^/]+)\/?$/.exec(pathname);
  return m?.[1] ? decodeURIComponent(m[1]) : null;
}

export type PickerKind = 'project' | 'owner' | 'waiting' | 'site' | 'tag';

/**
 * `+` (T-013): its picker lists only the workspace's sites, so it stays empty, and closed, while the
 * feature `sites` is off. `%` (T-019): the tags (spec § 6 "Typing `#` or `%` lists matching projects or tags").
 */
const PICKER_SIGILS: Readonly<Record<string, PickerKind>> = { '#': 'project', '@': 'owner', '>': 'waiting', '+': 'site', '%': 'tag' };

/** The word being typed at the caret when it starts with `#`, `@`, `>`, `+` or `%` (a picker opens for it). */
export interface PickerToken {
  kind: PickerKind;
  /** The text after the sigil, possibly empty. */
  value: string;
  start: number;
  end: number;
}

/**
 * The picker token at `caret`: the whitespace-delimited word that contains the caret (or ends at
 * it) starts with a picker sigil at the start of a word, and what follows is empty or a token word.
 */
export function pickerTokenAt(text: string, caret: number): PickerToken | null {
  let start = caret;
  while (start > 0 && !/\s/.test(text.charAt(start - 1))) start -= 1;
  let end = caret;
  while (end < text.length && !/\s/.test(text.charAt(end))) end += 1;
  const word = text.slice(start, end);
  const kind = PICKER_SIGILS[word.charAt(0)];
  if (!kind) return null;
  const value = word.slice(1);
  if (value !== '' && !isTokenWord(value)) return null;
  return { kind, value, start, end };
}

/** At most this many suggestions are listed. */
export const SUGGESTIONS_MAX = 8;

/**
 * The suggestions for a picker token: exactly the candidates the resolution would offer (the exact
 * code alone, otherwise every code or name prefix match), so taking one never picks something the chips
 * would not show. A bare sigil lists the first ones.
 */
export function suggestionsFor(token: PickerToken, data: CaptureData): CaptureTarget[] {
  let list: CaptureTarget[];
  if (token.kind === 'project') {
    list = token.value === '' ? data.containers.map((c) => ({ kind: c.kind, id: c.id })) : projectCandidates(data, token.value);
  } else if (token.kind === 'site') {
    list = token.value === '' ? (data.sites ?? []).map((s): CaptureTarget => ({ kind: 'site', id: s.id })) : siteCandidates(data, token.value);
  } else if (token.kind === 'tag') {
    list = token.value === '' ? (data.tags ?? []).map((t): CaptureTarget => ({ kind: 'tag', id: t.id })) : tagCandidates(data, token.value);
  } else {
    const withOrganizations = token.kind === 'waiting';
    list = token.value === '' ? namedMatches(data, '', withOrganizations) : namedMatches(data, token.value, withOrganizations);
  }
  return list.slice(0, SUGGESTIONS_MAX);
}

function sigilOf(kind: PickerKind): string {
  return kind === 'project' ? '#' : kind === 'owner' ? '@' : kind === 'site' ? '+' : kind === 'tag' ? '%' : '>';
}

function choiceFor(kind: PickerKind, target: CaptureTarget, choices: CaptureChoices, value: string): CaptureChoices {
  // T-019: one choice per `%` token, by its value in lower case (several `%` tokens are allowed).
  if (kind === 'tag') return { tags: { ...choices.tags, [value.toLowerCase()]: target.id } };
  if (kind === 'project') return { project: target.id };
  if (kind === 'owner') return { owner: target.id };
  if (kind === 'site') return { site: target.id };
  return { waiting: target.kind === 'organization' ? { organizationId: target.id } : { personId: target.id } };
}

function firstWord(name: string): string {
  return (name.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_-]*/u)?.[0] ?? '').replace(/[-_]+$/u, '');
}

/** Whether the token text alone, with `choices`, resolves to `target`. */
function resolvesTo(tokenText: string, data: CaptureData, choices: CaptureChoices, target: CaptureTarget): boolean {
  // The day does not matter here: the token is not a date. `+` is read as a site token: a `+`
  // picker opens only while the workspace has sites to list.
  const parsed = parseCapture(`x ${tokenText}`, { now: new Date(0), timeZone: 'UTC', sites: true });
  const chip = resolveCapture(parsed, data, { defaultContainerId: null }, choices).chips[0];
  return chip?.state === 'set' && chip.target?.id === target.id && chip.target.kind === target.kind;
}

export interface Taken {
  text: string;
  caret: number;
  choices: CaptureChoices;
}

/**
 * Takes a suggestion (spec § 6 "`Tab` takes the first"). The token becomes the target's capture
 * code when it has one, otherwise the first word of its name, otherwise it stays as typed; the
 * choice is recorded so an ambiguous prefix resolves to the target. The first of these that the
 * shared resolution maps to the target is used; null when none does.
 */
export function takeSuggestion(text: string, token: PickerToken, target: CaptureTarget, data: CaptureData, choices: CaptureChoices): Taken | null {
  const sigil = sigilOf(token.kind);
  const code = token.kind === 'project' || token.kind === 'site' ? targetCode(data, target) : null;
  const options = [code, firstWord(targetName(data, target)), token.value].filter((v): v is string => v !== null && v !== '' && isTokenWord(v));
  for (const value of options) {
    const next = { ...choices, ...choiceFor(token.kind, target, choices, value) };
    const tokenText = `${sigil}${value}`;
    if (!resolvesTo(tokenText, data, next, target)) continue;
    const after = text.slice(token.end).replace(/^\s*/u, '');
    const out = `${text.slice(0, token.start)}${tokenText} ${after}`;
    return { text: out, caret: token.start + tokenText.length + 1, choices: next };
  }
  return null;
}

/** A workspace a capture can go to, with what the parser needs of its settings. */
export interface TargetWorkspace {
  id: string;
  capturePrefix: string | null;
  timeZone: string;
  features: readonly string[];
}

/**
 * The workspace of a line (spec § 3.1: the active one, unless the line starts with another
 * workspace's capture prefix) and the line without the prefix. `workspaces[0]` is the active one.
 */
export function targetOf<W extends TargetWorkspace>(text: string, workspaces: readonly W[]): { workspace: W | undefined; prefix: string | null; rest: string } {
  const prefixes = workspaces.flatMap((w) => (w.capturePrefix ? [w.capturePrefix] : []));
  const { prefix, rest } = splitCapturePrefix(text, prefixes);
  const workspace = prefix === null ? workspaces[0] : workspaces.find((w) => w.capturePrefix?.toLowerCase() === prefix);
  return { workspace, prefix, rest };
}

/** The chips and fields of one line in `workspace` at `now` (the same calls as the server's). */
export function resolveLine(
  rest: string,
  workspace: TargetWorkspace,
  data: CaptureData,
  now: Date,
  choices: CaptureChoices,
  defaultContainerId: string | null,
  defaultSiteId: string | null = null,
): ResolvedCapture {
  const sites = workspace.features.includes('sites');
  const parsed = parseCapture(rest, { now, timeZone: workspace.timeZone, sites });
  return resolveCapture(parsed, data, { defaultContainerId, defaultSiteId: sites ? defaultSiteId : null }, choices);
}

/** The choices with the one of `chip`'s kind set to `target`. */
export function chooseFor(choices: CaptureChoices, chip: CaptureChip, target: CaptureTarget): CaptureChoices {
  if (chip.token.kind === 'project') return { ...choices, project: target.id };
  if (chip.token.kind === 'owner') return { ...choices, owner: target.id };
  if (chip.token.kind === 'site') return { ...choices, site: target.id };
  if (chip.token.kind === 'tag') return { ...choices, tags: { ...choices.tags, [chip.token.value.toLowerCase()]: target.id } };
  if (chip.token.kind === 'waiting') {
    return { ...choices, waiting: target.kind === 'organization' ? { organizationId: target.id } : { personId: target.id } };
  }
  return choices;
}

/** The lines of a paste, trimmed, empty ones left out (spec § 3: "one task per line"). */
export function pastedLines(text: string): string[] {
  return text
    .split(/\r\n|\r|\n/u)
    .map((l) => l.trim())
    .filter((l) => l !== '');
}

// --- the command palette -------------------------------------------------------------------------

export type PaletteKind = 'screen' | 'setting' | 'project' | 'area' | 'person' | 'organization' | 'site' | 'series' | 'task' | 'note' | 'workspace';

export interface PaletteEntry {
  kind: PaletteKind;
  id: string;
  name: string;
  /** T-028: the score of an entry found by the search when its name does not match (found in its text). */
  fallbackScore?: number;
}

/** The order of the kinds among results that match equally well. */
const KIND_ORDER: readonly PaletteKind[] = ['screen', 'setting', 'project', 'area', 'person', 'organization', 'site', 'series', 'task', 'note', 'workspace'];

/** How well `name` matches `query` (lower is better), or null when it does not. */
export function matchScore(name: string, query: string): number | null {
  const n = name.toLowerCase();
  const q = query.trim().toLowerCase();
  if (q === '') return null;
  if (n === q) return 0;
  if (n.startsWith(q)) return 1;
  if (n.split(/[^\p{L}\p{N}]+/u).some((w) => w.startsWith(q))) return 2;
  if (n.includes(q)) return 3;
  return null;
}

/** The palette's command words that list the workspaces to switch to (spec § 3.1 "vaihda: <name>"). */
export const SWITCH_COMMANDS = ['vaihda:', 'switch:'] as const;

/** `vaihda: <name>` or `switch: <name>`: the name part, or null when the text is not that command. */
export function switchQuery(text: string): string | null {
  const lower = text.trimStart().toLowerCase();
  const command = SWITCH_COMMANDS.find((c) => lower.startsWith(c));
  return command ? text.trimStart().slice(command.length).trim() : null;
}

/** The entries that match `query`, best first; ties by kind, then name. */
export function rankEntries(entries: readonly PaletteEntry[], query: string, limit = 12): PaletteEntry[] {
  return entries
    .flatMap((e) => {
      const score = matchScore(e.name, query) ?? e.fallbackScore ?? null;
      return score === null ? [] : [{ e, score }];
    })
    .sort((a, b) => a.score - b.score || KIND_ORDER.indexOf(a.e.kind) - KIND_ORDER.indexOf(b.e.kind) || a.e.name.localeCompare(b.e.name, 'fi'))
    .slice(0, limit)
    .map((x) => x.e);
}
