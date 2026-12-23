// A stored text shown read-only (task T-015): the log entries of a project's Log tab, newest first,
// each in full (spec UC2 "dated Markdown blocks per project, shown newest first, with code blocks"),
// and the notes of the journal. The same tree and the same content styles as the formatted view,
// without an editor per entry; links show their current titles and open their target.
// biome-ignore-all lint/suspicious/noArrayIndexKey: Markdown nodes have no identity; a changed text renders anew from its tree
import './editor.css';
import { attachmentIdOf, type MdNode, parseMarkdown } from '@valmu/schema/markdown';
import { AttachmentImage, AttachmentLink } from '../attachments/AttachmentParts.tsx';
import { type ReactNode, useMemo } from 'react';
import { useI18n } from '../i18n/context.tsx';
import { useLinkTitles, useStatusMark } from './data.ts';
import { lowlight } from './extensions.ts';
import { useOpenTarget } from './open.ts';

/** The part of a highlight tree (HAST) of lowlight that is rendered: text and spans with classes. */
interface HighlightNode {
  type: string;
  value?: string;
  properties?: { className?: unknown };
  children?: HighlightNode[];
}

function hast(node: HighlightNode, key: number): ReactNode {
  if (node.type === 'text') return node.value ?? '';
  if (node.type === 'root') return (node.children ?? []).map(hast);
  if (node.type !== 'element') return null;
  const classes = node.properties?.className;
  return (
    <span key={key} className={Array.isArray(classes) ? classes.join(' ') : undefined}>
      {(node.children ?? []).map(hast)}
    </span>
  );
}

function codeOf(node: MdNode): ReactNode {
  const text = (node.content ?? []).map((c) => c.text ?? '').join('');
  const language = String(node.attrs?.['language'] ?? '');
  if (language && lowlight.registered(language)) return hast(lowlight.highlight(language, text) as HighlightNode, 0);
  return text;
}

export function MarkdownView({ markdown, testId }: { markdown: string; testId?: string }) {
  const { t } = useI18n();
  const { titles } = useLinkTitles(markdown);
  const statusMark = useStatusMark();
  const open = useOpenTarget();
  const doc = useMemo(() => parseMarkdown(markdown), [markdown]);

  const chip = (type: string, id: string, stored: unknown, mention: boolean, key: number): ReactNode => {
    const state = titles.get(id);
    const title = state && state !== 'missing' ? state.title : String(stored ?? id);
    const cls = ['md-chip', state === 'missing' ? 'md-chip-missing' : '', state && state !== 'missing' && state.deleted ? 'md-chip-deleted' : ''].join(' ');
    // T-017: a link to a task shows the task's live status (the symbol is drawn by CSS, so the text stays the title).
    const status = type === 'task' && state && state !== 'missing' ? (state.target.status ?? null) : null;
    const mark = status ? statusMark(status) : null;
    return (
      <button
        key={key}
        type="button"
        className={cls}
        data-testid={mention ? 'view-mention' : 'view-link-chip'}
        data-type={type}
        data-id={id}
        data-status={status ?? undefined}
        data-status-symbol={mark?.symbol || undefined}
        disabled={state === 'missing'}
        aria-description={state === 'missing' ? t('editor.linkMissing') : (mark?.label ?? undefined)}
        onClick={() => open(type, id)}
      >
        {mention ? `@${title}` : title}
      </button>
    );
  };

  const inline = (nodes: readonly MdNode[]): ReactNode[] =>
    nodes.map((n, i) => {
      let el: ReactNode;
      switch (n.type) {
        case 'text':
          el = n.text;
          break;
        case 'hardBreak':
          el = <br key={i} />;
          break;
        case 'entityLink':
          el = chip(String(n.attrs?.['entityType']), String(n.attrs?.['id']), n.attrs?.['label'], false, i);
          break;
        case 'mention':
          el = chip('person', String(n.attrs?.['id']), n.attrs?.['label'], true, i);
          break;
        case 'image': {
          // T-016: an attachment image is fetched with the token header; its `attachment:` source never reaches an `<img>`.
          const src = String(n.attrs?.['src'] ?? '');
          const id = attachmentIdOf(src);
          const alt = String(n.attrs?.['alt'] ?? '');
          el = id ? <AttachmentImage key={i} id={id} alt={alt} /> : <img key={i} src={src} alt={alt} />;
          break;
        }
        default:
          el = null;
      }
      for (const m of n.marks ?? []) {
        if (m.type === 'bold') el = <strong key={i}>{el}</strong>;
        else if (m.type === 'italic') el = <em key={i}>{el}</em>;
        else if (m.type === 'strike') el = <s key={i}>{el}</s>;
        else if (m.type === 'code') el = <code key={i}>{el}</code>;
        else if (m.type === 'link' && attachmentIdOf(String(m.attrs?.['href'] ?? ''))) {
          // T-016: a link to an attachment downloads it.
          el = (
            <AttachmentLink key={i} id={attachmentIdOf(String(m.attrs?.['href'] ?? '')) ?? ''}>
              {el}
            </AttachmentLink>
          );
        } else if (m.type === 'link') {
          el = (
            <a key={i} href={String(m.attrs?.['href'] ?? '')} target="_blank" rel="noreferrer noopener">
              {el}
            </a>
          );
        }
      }
      return <span key={i}>{el}</span>;
    });

  /** T-041: the live status of the task a task-list line was turned into (spec UC31), as in the formatted view; null without one. */
  const taskStatus = (item: MdNode): { status: string; symbol: string; label: string } | null => {
    const link = (item.content?.[0]?.content ?? []).filter((n) => n.type === 'entityLink' && n.attrs?.['entityType'] === 'task').at(-1);
    const state = link ? titles.get(String(link.attrs?.['id'])) : undefined;
    const status = state && state !== 'missing' && !state.deleted ? state.target.status : null;
    return status ? { status, ...statusMark(status) } : null;
  };

  const block = (n: MdNode, i: number): ReactNode => {
    const children = n.content ?? [];
    switch (n.type) {
      case 'paragraph':
        return <p key={i}>{inline(children)}</p>;
      case 'heading': {
        const level = Math.min(6, Math.max(1, Number(n.attrs?.['level'] ?? 1)));
        const Tag = `h${level}` as 'h1';
        return <Tag key={i}>{inline(children)}</Tag>;
      }
      case 'blockquote':
        return <blockquote key={i}>{children.map(block)}</blockquote>;
      case 'codeBlock':
        return (
          <pre key={i}>
            <code>{codeOf(n)}</code>
          </pre>
        );
      case 'horizontalRule':
        return <hr key={i} />;
      case 'bulletList':
        return <ul key={i}>{children.map((item, j) => <li key={j}>{(item.content ?? []).map(block)}</li>)}</ul>;
      case 'orderedList':
        return (
          <ol key={i} start={Number(n.attrs?.['start'] ?? 1)}>
            {children.map((item, j) => <li key={j}>{(item.content ?? []).map(block)}</li>)}
          </ol>
        );
      case 'taskList':
        return (
          <ul key={i} data-type="taskList">
            {children.map((item, j) => {
              const task = taskStatus(item);
              return (
                <li key={j} data-task-status={task?.status}>
                  {task ? (
                    <span className="md-task-status" role="img" aria-label={task.label} data-testid="view-task-status">
                      {task.symbol}
                    </span>
                  ) : (
                    <label>
                      <input type="checkbox" checked={item.attrs?.['checked'] === true} disabled aria-label={t('editor.taskItem')} readOnly />
                    </label>
                  )}
                  <div>{(item.content ?? []).map(block)}</div>
                </li>
              );
            })}
          </ul>
        );
      case 'table': {
        const [head, ...body] = children;
        const cells = (row: MdNode | undefined, header: boolean) =>
          (row?.content ?? []).map((cell, c) => {
            const align = cell.attrs?.['mdAlign'] as 'left' | 'center' | 'right' | null | undefined;
            const content = inline(cell.content?.[0]?.content ?? []);
            return header ? (
              <th key={c} style={align ? { textAlign: align } : undefined}>
                {content}
              </th>
            ) : (
              <td key={c} style={align ? { textAlign: align } : undefined}>
                {content}
              </td>
            );
          });
        return (
          <table key={i}>
            <thead>
              <tr>{cells(head, true)}</tr>
            </thead>
            <tbody>
              {body.map((row, r) => (
                <tr key={r}>{cells(row, false)}</tr>
              ))}
            </tbody>
          </table>
        );
      }
      case 'rawBlock':
        return (
          <div key={i} className="md-raw-block" data-testid="view-raw-block">
            <div className="md-raw-label">{t('editor.rawBlock')}</div>
            <pre>{String(n.attrs?.['source'] ?? '')}</pre>
          </div>
        );
      default:
        return null;
    }
  };

  return (
    <div className="md-content" data-testid={testId}>
      {(doc.content ?? []).map(block)}
    </div>
  );
}
