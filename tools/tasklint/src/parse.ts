// Parses a task file (docs/FORMATS.md § 1) into frontmatter, sections, tables and Log entries.
// Line numbers are 1-based and refer to the file as stored.

import { parse as parseYaml } from 'yaml';

export interface Line {
  no: number;
  text: string;
}

export interface Table {
  headerLine: number;
  header: string[];
  rows: { line: number; cells: string[] }[];
}

export interface Section {
  name: string;
  line: number;
  body: Line[]; // lines after the heading up to the next `## ` heading (fenced code excluded from headings)
}

export interface LogEntry {
  id: string; // "L3"
  num: number;
  line: number; // line of the `### L#` heading
  firstLine?: Line; // first non-blank line after the heading
}

export interface TaskFile {
  path: string; // repo-relative, forward slashes
  fileName: string;
  lines: Line[];
  eol: string;
  frontmatterRaw?: Line[]; // lines between the --- markers
  frontmatterEnd: number; // line number of the closing ---, 0 if none
  fm?: Record<string, unknown>;
  fmError?: { line: number; message: string };
  fmLines: Map<string, number>; // top-level key -> line number
  sections: Section[];
  subheadings: { level: number; text: string; line: number; section: string | null }[];
  logStart: number; // line number of `## Log`, or Infinity when missing
}

export function splitLines(text: string): { lines: Line[]; eol: string } {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const raw = text.split(/\r?\n/);
  if (raw.length > 0 && raw[raw.length - 1] === '') raw.pop();
  return { lines: raw.map((t, i) => ({ no: i + 1, text: t })), eol };
}

export function parseTask(path: string, text: string): TaskFile {
  const { lines, eol } = splitLines(text.replace(/^﻿/, ''));
  const fileName = path.split('/').pop() ?? path;
  const task: TaskFile = {
    path,
    fileName,
    lines,
    eol,
    frontmatterEnd: 0,
    fmLines: new Map(),
    sections: [],
    subheadings: [],
    logStart: Infinity,
  };

  let bodyStartIdx = 0;
  if (lines.length > 0 && lines[0].text === '---') {
    const endIdx = lines.findIndex((l, i) => i > 0 && l.text === '---');
    if (endIdx > 0) {
      task.frontmatterRaw = lines.slice(1, endIdx);
      task.frontmatterEnd = lines[endIdx].no;
      bodyStartIdx = endIdx + 1;
      for (const l of task.frontmatterRaw) {
        const m = /^([A-Za-z_][\w-]*)\s*:/.exec(l.text);
        if (m && !task.fmLines.has(m[1])) task.fmLines.set(m[1], l.no);
      }
      try {
        const value = parseYaml(task.frontmatterRaw.map((l) => l.text).join('\n'));
        if (value === null || value === undefined) task.fm = {};
        else if (typeof value === 'object' && !Array.isArray(value)) task.fm = value as Record<string, unknown>;
        else task.fmError = { line: 2, message: 'frontmatter is not a mapping of fields' };
      } catch (e) {
        const err = e as { message?: string; linePos?: { line: number }[] };
        const rel = err.linePos?.[0]?.line ?? 1;
        task.fmError = { line: rel + 1, message: String(err.message ?? e).split('\n')[0] };
      }
    }
  }

  let current: Section | null = null;
  let inFence = false;
  for (let i = bodyStartIdx; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*(```|~~~)/.test(l.text)) inFence = !inFence;
    if (!inFence) {
      const h2 = /^## (.*)$/.exec(l.text);
      if (h2) {
        current = { name: h2[1].trim(), line: l.no, body: [] };
        task.sections.push(current);
        if (current.name === 'Log' && task.logStart === Infinity) task.logStart = l.no;
        continue;
      }
      const hn = /^(#{3,6}) (.*)$/.exec(l.text);
      if (hn) {
        task.subheadings.push({ level: hn[1].length, text: hn[2].trim(), line: l.no, section: current?.name ?? null });
      }
    }
    if (current) current.body.push(l);
  }
  return task;
}

export function section(task: TaskFile, name: string): Section | undefined {
  return task.sections.find((s) => s.name === name);
}

export function splitRow(text: string): string[] {
  let t = text.trim();
  if (t.startsWith('|')) t = t.slice(1);
  if (t.endsWith('|') && !t.endsWith('\\|')) t = t.slice(0, -1);
  const cells: string[] = [];
  let cur = '';
  for (let i = 0; i < t.length; i++) {
    if (t[i] === '\\' && t[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (t[i] === '|') {
      cells.push(cur.trim());
      cur = '';
    } else cur += t[i];
  }
  cells.push(cur.trim());
  return cells;
}

/** The first table in a section: header line, separator line, then rows until a non-table line. */
export function firstTable(sec: Section): Table | undefined {
  const idx = sec.body.findIndex((l) => l.text.trim().startsWith('|'));
  if (idx < 0) return undefined;
  const header = splitRow(sec.body[idx].text);
  const rows: Table['rows'] = [];
  let i = idx + 1;
  if (i < sec.body.length && /^\s*\|[\s|:-]+\|?\s*$/.test(sec.body[i].text)) i++;
  for (; i < sec.body.length; i++) {
    const l = sec.body[i];
    if (!l.text.trim().startsWith('|')) break;
    rows.push({ line: l.no, cells: splitRow(l.text) });
  }
  return { headerLine: sec.body[idx].no, header, rows };
}

export function logEntries(task: TaskFile): LogEntry[] {
  const log = section(task, 'Log');
  if (!log) return [];
  const entries: LogEntry[] = [];
  const heads = task.subheadings.filter((h) => h.section === 'Log' && h.level === 3);
  for (const h of heads) {
    const m = /^L(\d+)$/.exec(h.text);
    const entry: LogEntry = { id: h.text, num: m ? Number(m[1]) : NaN, line: h.line };
    const startIdx = log.body.findIndex((l) => l.no === h.line);
    for (let i = startIdx + 1; i < log.body.length; i++) {
      const t = log.body[i].text;
      if (/^#{3,6} /.test(t)) break;
      if (t.trim() !== '') {
        entry.firstLine = log.body[i];
        break;
      }
    }
    entries.push(entry);
  }
  return entries;
}
