import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Archive, Brain, Check, Download, Plus, RotateCcw, Search, Trash2, X } from 'lucide-react';
import { api } from '../lib/api.ts';
import type { Memory, MemoryStats } from '../lib/types.ts';
import { KINDS, KIND_LABELS, KIND_SHORT } from '../lib/types.ts';
import { errorMessage, useToast } from '../state/context.ts';
import { EmptyState, ErrorNote, Loading, Modal, Spinner } from '../components/ui.tsx';
import { shortDate } from '../lib/format.ts';

const KIND_TONE: Record<string, string> = {
  item: 'border-sky-600/40 bg-sky-500/10 text-sky-300',
  preference: 'border-violet-600/40 bg-violet-500/10 text-violet-300',
  body: 'border-emerald-600/40 bg-emerald-500/10 text-emerald-300',
  lifestyle: 'border-amber-600/40 bg-amber-500/10 text-amber-300',
  goal: 'border-rose-600/40 bg-rose-500/10 text-rose-300',
  event: 'border-orange-600/40 bg-orange-500/10 text-orange-300',
  note: 'border-ink-600 bg-ink-800 text-slate-400',
};

/**
 * Attributes are free-form JSON the model writes, so a value can be a string,
 * a list, or a nested object like {chest: 98, waist: 82}. Everything has to
 * render as readable text — `String(value)` alone gives "[object Object]".
 */
function formatAttr(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.map(formatAttr).filter(Boolean).join(', ');
  if (typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .filter(([, inner]) => inner !== null && inner !== undefined && inner !== '')
      .map(([key, inner]) => `${key} ${formatAttr(inner)}`)
      .join(', ');
  }
  return String(value);
}

function KindChip({ kind }: { kind: string }) {
  return (
    <span
      className={`rounded-full border px-2 py-0.5 text-[0.65rem] font-medium ${
        KIND_TONE[kind] ?? KIND_TONE.note
      }`}
    >
      {KIND_SHORT[kind as keyof typeof KIND_SHORT] ?? kind}
    </span>
  );
}

function MemoryCard({
  memory,
  focused,
  onEdit,
  onArchive,
  onRestore,
  onDelete,
}: {
  memory: Memory;
  focused: boolean;
  onEdit: () => void;
  onArchive: () => void;
  onRestore: () => void;
  onDelete: () => void;
}) {
  const attrs = Object.entries(memory.attrs)
    .map(([key, value]) => [key, formatAttr(value)] as const)
    .filter(([, value]) => value !== '');

  return (
    <div
      id={`memory-${memory.id}`}
      className={`card p-3.5 transition ${focused ? 'ring-2 ring-brass-500' : ''} ${
        memory.archived ? 'opacity-60' : ''
      }`}
    >
      <div className="flex gap-3">
        {memory.photos[0] && (
          <img
            src={memory.photos[0].thumbUrl}
            alt=""
            className="h-16 w-16 shrink-0 rounded-lg object-cover"
          />
        )}

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-slate-100">{memory.title}</h3>
            <KindChip kind={memory.kind} />
            {memory.archived && (
              <span className="text-[0.65rem] uppercase tracking-wider text-slate-600">archived</span>
            )}
          </div>

          {memory.body && (
            <p className="mt-1 text-sm leading-relaxed text-slate-400">{memory.body}</p>
          )}

          {attrs.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1">
              {attrs.slice(0, 8).map(([key, value]) => (
                <span key={key} className="chip max-w-full truncate text-[0.65rem]">
                  {key}: {value}
                </span>
              ))}
            </div>
          )}

          <p className="mt-2 text-[0.65rem] text-slate-600">
            {memory.source === 'chat' ? 'Saved from chat' : memory.source === 'import' ? 'Imported' : 'Added by you'}
            {' · '}
            {shortDate(memory.updatedAt)}
          </p>
        </div>

        <div className="flex shrink-0 flex-col gap-1">
          <button onClick={onEdit} className="rounded p-1.5 text-slate-500 transition hover:bg-ink-800 hover:text-slate-200" aria-label="Edit">
            <Check className="h-3.5 w-3.5" />
          </button>
          {memory.archived ? (
            <button onClick={onRestore} className="rounded p-1.5 text-slate-500 transition hover:bg-ink-800 hover:text-emerald-400" aria-label="Restore">
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          ) : (
            <button onClick={onArchive} className="rounded p-1.5 text-slate-500 transition hover:bg-ink-800 hover:text-amber-400" aria-label="Archive">
              <Archive className="h-3.5 w-3.5" />
            </button>
          )}
          <button onClick={onDelete} className="rounded p-1.5 text-slate-500 transition hover:bg-ink-800 hover:text-red-400" aria-label="Delete">
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}

export function MemoriesPage() {
  const { push } = useToast();
  const [params, setParams] = useSearchParams();
  const focusId = params.get('focus');

  const [memories, setMemories] = useState<Memory[]>([]);
  const [stats, setStats] = useState<MemoryStats>({ total: 0, byKind: {}, archived: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [kind, setKind] = useState('');
  const [showArchived, setShowArchived] = useState(false);

  const [editing, setEditing] = useState<Memory | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ kind: 'note', title: '', body: '' });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(search), 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  const load = useCallback(async () => {
    setError('');
    try {
      const result = await api.memories({
        kind: kind || undefined,
        search: debounced || undefined,
        archived: showArchived,
      });
      setMemories(result.memories);
      setStats(result.stats);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setLoading(false);
    }
  }, [kind, debounced, showArchived]);

  useEffect(() => {
    void load();
  }, [load]);

  // Arriving from a chat receipt scrolls straight to that memory.
  useEffect(() => {
    if (!focusId || loading) return;
    const element = document.getElementById(`memory-${focusId}`);
    element?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [focusId, loading, memories]);

  const openEditor = (memory: Memory | null) => {
    if (memory) {
      setEditing(memory);
      setForm({ kind: memory.kind, title: memory.title, body: memory.body });
    } else {
      setCreating(true);
      setForm({ kind: 'note', title: '', body: '' });
    }
  };

  const closeEditor = () => {
    setEditing(null);
    setCreating(false);
  };

  const save = async () => {
    if (!form.title.trim()) return;
    setSaving(true);
    try {
      if (editing) {
        await api.updateMemory(editing.id, { kind: form.kind, title: form.title, body: form.body });
        push('Memory updated.', 'ok');
      } else {
        await api.createMemory({ kind: form.kind, title: form.title, body: form.body });
        push('Memory added.', 'ok');
      }
      closeEditor();
      await load();
    } catch (caught) {
      push(errorMessage(caught), 'error');
    } finally {
      setSaving(false);
    }
  };

  const act = async (action: () => Promise<unknown>, message: string) => {
    try {
      await action();
      push(message, 'ok');
      await load();
    } catch (caught) {
      push(errorMessage(caught), 'error');
    }
  };

  const exportAll = async () => {
    try {
      const data = await api.exportAll();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `aura-memories-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      URL.revokeObjectURL(url);
      push('Downloaded.', 'ok');
    } catch (caught) {
      push(errorMessage(caught), 'error');
    }
  };

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-50">Memories</h1>
          <p className="mt-1 text-sm text-slate-500">
            Everything it knows about you. {stats.total} {stats.total === 1 ? 'memory' : 'memories'}
            {stats.archived > 0 && `, ${stats.archived} archived`}.
          </p>
        </div>
        <div className="flex gap-2">
          <button onClick={exportAll} className="btn btn-ghost">
            <Download className="h-4 w-4" />
            <span className="hidden sm:inline">Export</span>
          </button>
          <button onClick={() => openEditor(null)} className="btn btn-primary">
            <Plus className="h-4 w-4" />
            Add
          </button>
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[12rem] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-600" />
          <input
            className="field pl-9"
            placeholder="Search everything it remembers…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            aria-label="Search memories"
          />
        </div>
        <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-400">
          <input
            type="checkbox"
            checked={showArchived}
            onChange={(event) => setShowArchived(event.target.checked)}
            className="h-4 w-4 rounded border-ink-600 bg-ink-900"
          />
          Show archived
        </label>
      </div>

      <div className="flex flex-wrap gap-1.5">
        <button onClick={() => setKind('')} className={`chip ${kind === '' ? 'chip-active' : ''}`}>
          All ({stats.total})
        </button>
        {KINDS.filter((value) => (stats.byKind[value] ?? 0) > 0).map((value) => (
          <button
            key={value}
            onClick={() => setKind(kind === value ? '' : value)}
            className={`chip ${kind === value ? 'chip-active' : ''}`}
          >
            {KIND_LABELS[value]} ({stats.byKind[value]})
          </button>
        ))}
      </div>

      <ErrorNote message={error} />

      {loading ? (
        <Loading label="Loading memories" />
      ) : memories.length === 0 ? (
        <EmptyState
          icon={<Brain className="h-8 w-8" />}
          title={debounced || kind ? 'Nothing matches' : 'No memories yet'}
          body={
            debounced || kind
              ? 'Try a different search, or clear the filter.'
              : 'Go to the chat and tell it something — what you bought, your height, a colour you like. Everything it decides is worth keeping shows up here.'
          }
        />
      ) : (
        <div className="grid gap-2.5 lg:grid-cols-2">
          {memories.map((memory) => (
            <MemoryCard
              key={memory.id}
              memory={memory}
              focused={memory.id === focusId}
              onEdit={() => openEditor(memory)}
              onArchive={() => act(() => api.archiveMemory(memory.id), 'Archived.')}
              onRestore={() => act(() => api.restoreMemory(memory.id), 'Restored.')}
              onDelete={() => {
                if (!window.confirm(`Permanently delete "${memory.title}"? This cannot be undone.`)) return;
                void act(() => api.deleteMemory(memory.id), 'Deleted.');
              }}
            />
          ))}
        </div>
      )}

      {focusId && (
        <button
          onClick={() => {
            params.delete('focus');
            setParams(params, { replace: true });
          }}
          className="btn btn-ghost"
        >
          <X className="h-4 w-4" />
          Clear highlight
        </button>
      )}

      <Modal
        open={editing !== null || creating}
        onClose={closeEditor}
        title={editing ? 'Edit memory' : 'Add a memory'}
      >
        <div className="space-y-4">
          <div>
            <label className="label" htmlFor="memory-kind">Kind</label>
            <select
              id="memory-kind"
              className="field"
              value={form.kind}
              onChange={(event) => setForm({ ...form, kind: event.target.value })}
            >
              {KINDS.map((value) => (
                <option key={value} value={value}>{KIND_LABELS[value]}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="label" htmlFor="memory-title">Title</label>
            <input
              id="memory-title"
              className="field"
              placeholder="Black Puma hoodie"
              value={form.title}
              onChange={(event) => setForm({ ...form, title: event.target.value })}
            />
          </div>

          <div>
            <label className="label" htmlFor="memory-body">Detail</label>
            <textarea
              id="memory-body"
              className="field min-h-[6rem] resize-y"
              placeholder="Anything worth remembering about it."
              value={form.body}
              onChange={(event) => setForm({ ...form, body: event.target.value })}
            />
          </div>

          <div className="flex gap-2">
            <button onClick={save} disabled={saving || !form.title.trim()} className="btn btn-primary flex-1">
              {saving && <Spinner />}
              Save
            </button>
            <button onClick={closeEditor} className="btn btn-ghost">Cancel</button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
