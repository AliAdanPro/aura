import { Fragment, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { Memory } from '../lib/types.ts';

/**
 * Renders an assistant reply.
 *
 * The assistant cites things it remembers as `name [uuid]`. Those ids become a
 * small chip linking to the real memory — which is also the visible proof that
 * a recommendation came from something you actually told it, rather than being
 * invented.
 */

const UUID = /\[([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]/gi;

function MemoryChip({ memory }: { memory: Memory }) {
  return (
    <Link
      to={`/memories?focus=${memory.id}`}
      className="mx-0.5 inline-flex max-w-[16rem] items-center gap-1.5 truncate rounded-full border border-brass-600/45 bg-brass-500/10 px-2 py-0.5 align-middle text-[0.82em] font-medium text-brass-400 transition hover:bg-brass-500/20"
      title={memory.body || memory.title}
    >
      {memory.photos[0] && (
        <img src={memory.photos[0].thumbUrl} alt="" className="-ml-1 h-4 w-4 shrink-0 rounded-full object-cover" />
      )}
      <span className="truncate">{memory.title}</span>
    </Link>
  );
}

function emphasis(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(\*\*|__)(.+?)\1|(\*|_)(.+?)\3|`([^`]+)`/g;
  let cursor = 0;
  let key = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > cursor) nodes.push(text.slice(cursor, match.index));

    if (match[2] !== undefined) {
      nodes.push(<strong key={`${keyPrefix}-b${key++}`}>{match[2]}</strong>);
    } else if (match[4] !== undefined) {
      nodes.push(<em key={`${keyPrefix}-i${key++}`}>{match[4]}</em>);
    } else if (match[5] !== undefined) {
      nodes.push(
        <code key={`${keyPrefix}-k${key++}`} className="rounded bg-ink-800 px-1 py-0.5 text-[0.85em]">
          {match[5]}
        </code>,
      );
    }
    cursor = match.index + match[0].length;
  }

  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}

function inline(text: string, memories: Map<string, Memory>, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let cursor = 0;
  let key = 0;

  UUID.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = UUID.exec(text)) !== null) {
    const memory = memories.get(match[1].toLowerCase());
    let preceding = text.slice(cursor, match.index);

    // The chip already shows the title, so drop the duplicate copy the model
    // wrote just before the id.
    if (memory) {
      const trimmed = preceding.replace(/\s+$/, '');
      if (trimmed.toLowerCase().endsWith(memory.title.toLowerCase())) {
        preceding = trimmed.slice(0, trimmed.length - memory.title.length);
      }
    }

    if (preceding) {
      nodes.push(
        <Fragment key={`${keyPrefix}-t${key++}`}>
          {emphasis(preceding, `${keyPrefix}-e${key}`)}
        </Fragment>,
      );
    }

    if (memory) nodes.push(<MemoryChip key={`${keyPrefix}-c${key++}`} memory={memory} />);
    // An id with no matching memory is dropped rather than shown raw.

    cursor = match.index + match[0].length;
  }

  if (cursor < text.length) {
    nodes.push(
      <Fragment key={`${keyPrefix}-t${key++}`}>
        {emphasis(text.slice(cursor), `${keyPrefix}-e${key}`)}
      </Fragment>,
    );
  }

  return nodes;
}

export function Answer({ text, memories }: { text: string; memories: Memory[] }) {
  const lookup = new Map(memories.map((memory) => [memory.id.toLowerCase(), memory]));
  const blocks: ReactNode[] = [];
  const lines = text.split('\n');

  let listBuffer: string[] = [];
  let blockKey = 0;

  const flushList = () => {
    if (listBuffer.length === 0) return;
    blocks.push(
      <ul key={`ul-${blockKey++}`}>
        {listBuffer.map((entry, index) => (
          <li key={index}>{inline(entry, lookup, `li-${blockKey}-${index}`)}</li>
        ))}
      </ul>,
    );
    listBuffer = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();

    if (/^\s*[-*]\s+/.test(line)) {
      listBuffer.push(line.replace(/^\s*[-*]\s+/, ''));
      continue;
    }
    flushList();

    if (line.trim() === '') continue;

    if (/^#{1,4}\s+/.test(line)) {
      blocks.push(
        <h3 key={`h-${blockKey++}`}>
          {inline(line.replace(/^#{1,4}\s+/, ''), lookup, `h-${blockKey}`)}
        </h3>,
      );
      continue;
    }

    blocks.push(<p key={`p-${blockKey++}`}>{inline(line, lookup, `p-${blockKey}`)}</p>);
  }

  flushList();

  return <div className="prose-aura">{blocks}</div>;
}
