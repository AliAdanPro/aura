import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Brain, History, ImagePlus, Send, Trash2, X } from 'lucide-react';
import { api } from '../lib/api.ts';
import { processImage } from '../lib/imaging.ts';
import type { ChatSummary, Memory, MemoryOp } from '../lib/types.ts';
import { errorMessage, useAuth, useToast } from '../state/context.ts';
import { Answer } from '../components/Answer.tsx';
import { ErrorNote, Spinner } from '../components/ui.tsx';

const OPENERS = [
  'I bought a black hoodie today.',
  "I'm 178cm and usually wear a medium.",
  'What should I wear today?',
  'I have a wedding next week.',
  'I want to look more minimal.',
  'Help me work out my style.',
];

interface Turn {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  memoryOps?: MemoryOp[];
  photos?: string[];
}

interface Attachment {
  photoId: string;
  previewUrl: string;
  uploading: boolean;
}

/** The receipts that make the memory trustworthy — you can see it saved. */
function MemoryReceipts({ ops }: { ops: MemoryOp[] }) {
  if (ops.length === 0) return null;

  const verb = (op: MemoryOp['op']) =>
    op === 'remember' ? 'Remembered' : op === 'update' ? 'Updated' : 'Archived';

  return (
    <div className="mt-3 flex flex-wrap gap-1.5 border-t border-ink-700 pt-2.5">
      {ops.map((op) => (
        <Link
          key={`${op.op}-${op.id}`}
          to={`/memories?focus=${op.id}`}
          className="inline-flex items-center gap-1.5 rounded-full border border-emerald-600/35 bg-emerald-500/10 px-2 py-0.5 text-[0.7rem] text-emerald-300 transition hover:bg-emerald-500/20"
          title="Open in your memories"
        >
          <Brain className="h-3 w-3" />
          {verb(op.op)}: {op.title}
        </Link>
      ))}
    </div>
  );
}

export function ChatPage() {
  const { push } = useToast();
  const { aiConfigured, refreshStatus } = useAuth();

  const [turns, setTurns] = useState<Turn[]>([]);
  const [referenced, setReferenced] = useState<Memory[]>([]);
  const [draft, setDraft] = useState('');
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [conversationId, setConversationId] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [chats, setChats] = useState<ChatSummary[]>([]);

  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [turns, busy]);

  const loadChats = useCallback(async () => {
    try {
      setChats((await api.chats()).chats);
    } catch {
      // History is a convenience; failing to load it shouldn't interrupt.
    }
  }, []);

  useEffect(() => {
    void loadChats();
  }, [loadChats]);

  const attachFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    setError('');

    for (const file of Array.from(files).slice(0, 4)) {
      const key = Math.random().toString(36).slice(2);
      try {
        const processed = await processImage(file);
        setAttachments((current) => [
          ...current,
          { photoId: key, previewUrl: processed.previewUrl, uploading: true },
        ]);

        const bytes = await processed.full.arrayBuffer();
        const uploaded = await api.upload(bytes, 'image/jpeg');

        setAttachments((current) =>
          current.map((entry) =>
            entry.photoId === key
              ? { ...entry, photoId: uploaded.photoId, uploading: false }
              : entry,
          ),
        );
      } catch (caught) {
        setAttachments((current) => current.filter((entry) => entry.photoId !== key));
        setError(errorMessage(caught));
      }
    }
  };

  const send = async (text: string) => {
    const message = text.trim();
    const ready = attachments.filter((entry) => !entry.uploading);
    if ((!message && ready.length === 0) || busy) return;

    setError('');
    setBusy(true);
    setDraft('');

    const sentPhotos = ready.map((entry) => entry.previewUrl);
    setAttachments([]);
    setTurns((current) => [
      ...current,
      { id: `u-${Date.now()}`, role: 'user', content: message, photos: sentPhotos },
    ]);

    try {
      const reply = await api.chat({
        message,
        conversationId,
        photoIds: ready.map((entry) => entry.photoId),
      });

      setConversationId(reply.conversationId);
      setReferenced((current) => {
        const merged = new Map(current.map((memory) => [memory.id, memory]));
        for (const memory of reply.referencedMemories) merged.set(memory.id, memory);
        return [...merged.values()];
      });
      setTurns((current) => [
        ...current,
        {
          id: `a-${Date.now()}`,
          role: 'assistant',
          content: reply.reply,
          memoryOps: reply.memoryOps,
        },
      ]);

      if (reply.memoryOps.length > 0) void refreshStatus();
      void loadChats();
    } catch (caught) {
      setError(errorMessage(caught));
      setTurns((current) => current.slice(0, -1));
      setDraft(message);
    } finally {
      setBusy(false);
    }
  };

  const openChat = async (id: string) => {
    setHistoryOpen(false);
    setError('');
    try {
      const result = await api.chatById(id);
      setConversationId(id);
      setReferenced(result.referencedMemories);
      setTurns(
        result.messages.map((message) => ({
          id: message.id,
          role: message.role === 'assistant' ? 'assistant' : 'user',
          content: message.content,
          memoryOps: message.memoryOps,
        })),
      );
    } catch (caught) {
      setError(errorMessage(caught));
    }
  };

  const startNew = () => {
    setConversationId(undefined);
    setTurns([]);
    setReferenced([]);
    setError('');
    inputRef.current?.focus();
  };

  return (
    <div className="flex h-[calc(100dvh-9rem)] flex-col lg:h-[calc(100dvh-5rem)]">
      <header className="mb-4 flex items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-50">Chat</h1>
          <p className="mt-1 text-sm text-slate-500">
            Tell it anything. It remembers permanently.
          </p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => setHistoryOpen((open) => !open)}
            className="btn btn-ghost px-2.5"
            aria-label="Past chats"
          >
            <History className="h-4 w-4" />
          </button>
          {turns.length > 0 && (
            <button onClick={startNew} className="btn btn-ghost">New</button>
          )}
        </div>
      </header>

      {!aiConfigured && (
        <div className="mb-4 rounded-xl border border-brass-600/40 bg-brass-500/8 p-4">
          <h2 className="text-sm font-semibold text-brass-400">One setup step left</h2>
          <p className="mt-1 text-sm leading-relaxed text-slate-400">
            The assistant needs a free AI key before it can chat or remember anything.{' '}
            <Link to="/settings" className="text-brass-400 underline">
              Open Settings
            </Link>{' '}
            — it takes about two minutes and costs nothing.
          </p>
        </div>
      )}

      {historyOpen && (
        <div className="card animate-rise mb-4 max-h-56 overflow-y-auto p-2">
          {chats.length === 0 ? (
            <p className="px-2 py-3 text-sm text-slate-600">No past chats yet.</p>
          ) : (
            chats.map((chat) => (
              <div key={chat.id} className="group flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-ink-800">
                <button
                  onClick={() => openChat(chat.id)}
                  className="flex-1 truncate text-left text-sm text-slate-300"
                >
                  {chat.title}
                </button>
                <button
                  onClick={async () => {
                    try {
                      await api.deleteChat(chat.id);
                      if (chat.id === conversationId) startNew();
                      await loadChats();
                      push('Chat deleted.', 'ok');
                    } catch (caught) {
                      push(errorMessage(caught), 'error');
                    }
                  }}
                  className="text-slate-600 opacity-0 transition hover:text-red-400 group-hover:opacity-100"
                  aria-label="Delete chat"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))
          )}
        </div>
      )}

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
        {turns.length === 0 && (
          <div className="card p-5">
            <div className="mb-1 flex items-center gap-2 text-brass-500">
              <Brain className="h-4 w-4" />
              <span className="text-sm font-semibold">Say anything — it sticks</span>
            </div>
            <p className="mb-4 text-sm leading-relaxed text-slate-500">
              Mention something you bought, a measurement, or what you like. It works out what
              matters and saves it, so you never have to say it twice.
            </p>
            <div className="flex flex-wrap gap-2">
              {OPENERS.map((prompt) => (
                <button
                  key={prompt}
                  onClick={() => void send(prompt)}
                  disabled={!aiConfigured}
                  className="chip transition hover:border-brass-600 hover:text-brass-400 disabled:opacity-40"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        )}

        {turns.map((turn) =>
          turn.role === 'user' ? (
            <div key={turn.id} className="flex flex-col items-end gap-1.5">
              {turn.photos && turn.photos.length > 0 && (
                <div className="flex gap-1.5">
                  {turn.photos.map((url, index) => (
                    <img
                      key={index}
                      src={url}
                      alt=""
                      className="h-20 w-20 rounded-xl object-cover ring-1 ring-ink-600"
                    />
                  ))}
                </div>
              )}
              {turn.content && (
                <div className="max-w-[85%] rounded-2xl rounded-br-md bg-brass-500/15 px-4 py-2.5 text-sm text-slate-100">
                  {turn.content}
                </div>
              )}
            </div>
          ) : (
            <div key={turn.id} className="animate-rise card p-4">
              <Answer text={turn.content} memories={referenced} />
              <MemoryReceipts ops={turn.memoryOps ?? []} />
            </div>
          ),
        )}

        {busy && (
          <div className="card flex items-center gap-3 p-4 text-sm text-slate-500">
            <Spinner className="text-brass-500" />
            Thinking…
          </div>
        )}

        <div ref={endRef} />
      </div>

      <div className="mt-4 space-y-2">
        <ErrorNote message={error} />

        {attachments.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {attachments.map((entry) => (
              <div key={entry.photoId} className="relative">
                <img
                  src={entry.previewUrl}
                  alt=""
                  className="h-16 w-16 rounded-lg object-cover ring-1 ring-ink-600"
                />
                {entry.uploading && (
                  <div className="absolute inset-0 grid place-items-center rounded-lg bg-black/60">
                    <Spinner className="text-brass-400" />
                  </div>
                )}
                <button
                  onClick={() =>
                    setAttachments((current) =>
                      current.filter((item) => item.photoId !== entry.photoId),
                    )
                  }
                  className="absolute -right-1.5 -top-1.5 grid h-5 w-5 place-items-center rounded-full bg-ink-700 text-slate-300 ring-1 ring-ink-600"
                  aria-label="Remove photo"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="flex items-end gap-2">
          <button
            onClick={() => fileRef.current?.click()}
            disabled={busy || !aiConfigured}
            className="btn btn-ghost h-[2.75rem] px-3"
            aria-label="Attach a photo"
          >
            <ImagePlus className="h-4 w-4" />
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={(event) => {
              void attachFiles(event.target.files);
              event.target.value = '';
            }}
          />

          <textarea
            ref={inputRef}
            className="field max-h-40 min-h-[2.75rem] flex-1 resize-none py-3"
            rows={1}
            placeholder={aiConfigured ? 'Tell it something, or ask…' : 'Add an AI key in Settings first'}
            value={draft}
            disabled={!aiConfigured}
            onChange={(event) => {
              setDraft(event.target.value);
              event.target.style.height = 'auto';
              event.target.style.height = `${Math.min(event.target.scrollHeight, 160)}px`;
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                void send(draft);
              }
            }}
            aria-label="Message"
          />

          <button
            onClick={() => void send(draft)}
            disabled={busy || (!draft.trim() && attachments.length === 0) || !aiConfigured}
            className="btn btn-primary h-[2.75rem] px-4"
            aria-label="Send"
          >
            {busy ? <Spinner /> : <Send className="h-4 w-4" />}
          </button>
        </div>
      </div>
    </div>
  );
}
