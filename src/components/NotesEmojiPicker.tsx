import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Dices, RotateCcw, Search, X } from 'lucide-react';

export interface NotesEmojiPickerProps {
  currentEmoji: string;
  defaultEmoji: string;
  onSelect: (emoji: string) => void;
  onClose: () => void;
  /** Optional ref to the trigger button so clicking it toggles cleanly and Escape restores focus */
  anchorRef?: RefObject<HTMLElement | null>;
  /** Optional anchor/alignment class */
  className?: string;
}

interface EmojiEntry {
  emoji: string;
  label: string;
  keywords: string[];
}

interface EmojiCategory {
  id: string;
  title: string;
  items: EmojiEntry[];
}

const RECENT_STORAGE_KEY = 'folio_notes_recent_emojis';
const MAX_RECENT_EMOJIS = 8;

const EMOJI_CATEGORIES: EmojiCategory[] = [
  {
    id: 'featured',
    title: 'Hervorgehoben',
    items: [
      { emoji: '💡', label: 'Idee', keywords: ['idee', 'licht', 'glühbirne', 'einfall', 'tipp', 'idea', 'lightbulb', 'insight'] },
      { emoji: '🔖', label: 'Lesezeichen', keywords: ['lesezeichen', 'merken', 'markieren', 'zitat', 'bookmark', 'save', 'quote'] },
      { emoji: '⚡', label: 'Wichtig / Blitz', keywords: ['blitz', 'schnell', 'wichtig', 'energie', 'action', 'zap', 'bolt', 'fast', 'flash'] },
      { emoji: '🎯', label: 'Ziel', keywords: ['ziel', 'fokus', 'treffer', 'target', 'goal', 'focus', 'bullseye'] },
      { emoji: '✅', label: 'Erledigt', keywords: ['erledigt', 'fertig', 'haken', 'ok', 'check', 'done', 'yes', 'verified'] },
      { emoji: '❓', label: 'Frage', keywords: ['frage', 'offen', 'unklar', 'warum', 'question', 'ask', 'help', 'why'] },
      { emoji: '📌', label: 'Angepinnt', keywords: ['pin', 'pinnen', 'merken', 'fixieren', 'pushpin', 'pinned', 'important'] },
      { emoji: '🧠', label: 'Denken', keywords: ['gehirn', 'denken', 'wissen', 'konzept', 'brain', 'think', 'mind', 'smart'] },
      { emoji: '🔍', label: 'Suche / Detail', keywords: ['suche', 'lupe', 'detail', 'prüfen', 'analyse', 'search', 'inspect', 'zoom'] },
      { emoji: '🚀', label: 'Start / Launch', keywords: ['rakete', 'start', 'launch', 'wachstum', 'rocket', 'ship', 'boost'] },
      { emoji: '⚠️', label: 'Warnung', keywords: ['warnung', 'achtung', 'risiko', 'vorsicht', 'warning', 'caution', 'alert', 'risk'] },
      { emoji: '💬', label: 'Kommentar', keywords: ['kommentar', 'chat', 'gespräch', 'zitat', 'comment', 'speech', 'talk', 'discussion'] },
      { emoji: '📖', label: 'Buch / Quelle', keywords: ['buch', 'lesen', 'quelle', 'wissen', 'book', 'read', 'source', 'reference'] },
      { emoji: '🧩', label: 'Baustein', keywords: ['puzzle', 'baustein', 'komponente', 'lösung', 'piece', 'module', 'fit'] },
      { emoji: '📐', label: 'Struktur / Maß', keywords: ['dreieck', 'architektur', 'design', 'maß', 'ruler', 'architecture', 'geometry', 'spec'] },
      { emoji: '🌿', label: 'Branch / Zweig', keywords: ['zweig', 'branch', 'natur', 'wachsen', 'leaf', 'herb', 'fork', 'grow'] },
      { emoji: '🔥', label: 'Highlight / Feuer', keywords: ['feuer', 'heiß', 'top', 'wichtig', 'fire', 'hot', 'trending', 'key'] },
      { emoji: '🛠️', label: 'Werkzeug', keywords: ['werkzeug', 'bauen', 'fix', 'technik', 'tools', 'build', 'hammer', 'wrench'] },
      { emoji: '✨', label: 'Magie / Neu', keywords: ['funkeln', 'neu', 'besonders', 'ai', 'sparkles', 'magic', 'shine', 'polish'] },
      { emoji: '📝', label: 'Notiz', keywords: ['notiz', 'schreiben', 'memo', 'entwurf', 'note', 'write', 'draft', 'memo'] },
      { emoji: '⭐', label: 'Favorit', keywords: ['stern', 'favorit', 'top', 'bewertung', 'star', 'favorite', 'best'] },
      { emoji: '💎', label: 'Wertvoll', keywords: ['diamant', 'wertvoll', 'kern', 'edel', 'gem', 'diamond', 'value', 'core'] },
      { emoji: '🏷️', label: 'Tag / Label', keywords: ['tag', 'label', 'etikett', 'kategorie', 'price', 'category'] },
      { emoji: '🗂️', label: 'Ordner / Kartei', keywords: ['ordner', 'kartei', 'sortieren', 'archiv', 'dividers', 'index', 'organize'] },
    ],
  },
  {
    id: 'thinking',
    title: 'Denken & Analyse',
    items: [
      { emoji: '🤔', label: 'Nachdenken', keywords: ['nachdenken', 'überlegen', 'skeptisch', 'thinking', 'hmm', 'wonder'] },
      { emoji: '💭', label: 'Gedanke', keywords: ['gedanke', 'wolke', 'idee', 'thought', 'bubble', 'reflect'] },
      { emoji: '📊', label: 'Diagramm', keywords: ['diagramm', 'daten', 'statistik', 'chart', 'bar', 'analytics', 'metrics'] },
      { emoji: '📈', label: 'Aufwärts', keywords: ['trend', 'wachstum', 'steigen', 'gewinn', 'up', 'growth', 'increase'] },
      { emoji: '📉', label: 'Abwärts', keywords: ['rückgang', 'sinken', 'verlust', 'down', 'decline', 'drop'] },
      { emoji: '🧪', label: 'Experiment', keywords: ['experiment', 'test', 'labor', 'hypothese', 'lab', 'test tube', 'science'] },
      { emoji: '🔬', label: 'Forschung', keywords: ['mikroskop', 'forschung', 'genau', 'microscope', 'research', 'deep'] },
      { emoji: '🧮', label: 'Rechnen', keywords: ['rechnen', 'mathe', 'kalkulation', 'abacus', 'math', 'calc', 'numbers'] },
      { emoji: '🧭', label: 'Kompass', keywords: ['kompass', 'richtung', 'orientierung', 'strategie', 'compass', 'direction', 'strategy'] },
      { emoji: '🔭', label: 'Vision', keywords: ['teleskop', 'vision', 'zukunft', 'weitblick', 'telescope', 'future', 'outlook'] },
      { emoji: '🗺️', label: 'Übersicht', keywords: ['karte', 'übersicht', 'roadmap', 'plan', 'map', 'overview', 'journey'] },
      { emoji: '⚖️', label: 'Abwägung', keywords: ['waage', 'abwägen', 'vergleich', 'pro contra', 'balance', 'scale', 'tradeoff'] },
    ],
  },
  {
    id: 'action',
    title: 'Aktion & Status',
    items: [
      { emoji: '🏁', label: 'Meilenstein', keywords: ['ziel', 'meilenstein', 'abschluss', 'flagge', 'flag', 'finish', 'milestone'] },
      { emoji: '⏳', label: 'Wartend', keywords: ['sanduhr', 'zeit', 'warten', 'offen', 'hourglass', 'pending', 'time'] },
      { emoji: '🔔', label: 'Erinnerung', keywords: ['glocke', 'erinnerung', 'hinweis', 'bell', 'reminder', 'notify'] },
      { emoji: '🎉', label: 'Erfolg', keywords: ['party', 'erfolg', 'geschafft', 'jubel', 'celebrate', 'success', 'win'] },
      { emoji: '🛑', label: 'Stopp / Blocker', keywords: ['stopp', 'blocker', 'halt', 'problem', 'stop', 'blocked', 'halt'] },
      { emoji: '🚧', label: 'In Arbeit', keywords: ['baustelle', 'arbeit', 'wip', 'offen', 'construction', 'progress', 'wip'] },
      { emoji: '🔄', label: 'Iteration', keywords: ['schleife', 'iteration', 'update', 'zyklus', 'refresh', 'sync', 'repeat'] },
      { emoji: '💪', label: 'Stärke', keywords: ['stark', 'vorteil', 'kraft', 'muscle', 'strong', 'pro'] },
      { emoji: '👍', label: 'Zustimmung', keywords: ['daumen', 'gut', 'pro', 'zustimmen', 'thumbs up', 'approve', 'good'] },
      { emoji: '👎', label: 'Kritik', keywords: ['contra', 'kritik', 'schlecht', 'ablehnen', 'thumbs down', 'con', 'bad'] },
      { emoji: '❤️', label: 'Liebling', keywords: ['herz', 'liebe', 'toll', 'heart', 'love', 'like'] },
      { emoji: '🛡️', label: 'Sicherheit', keywords: ['schild', 'sicherheit', 'schutz', 'shield', 'security', 'safe', 'guard'] },
    ],
  },
  {
    id: 'structure',
    title: 'Struktur & Medien',
    items: [
      { emoji: '📄', label: 'Dokument', keywords: ['dokument', 'seite', 'datei', 'text', 'page', 'document', 'file'] },
      { emoji: '📚', label: 'Sammlung', keywords: ['bücher', 'sammlung', 'bibliothek', 'books', 'library', 'docs'] },
      { emoji: '📎', label: 'Anhang', keywords: ['klammer', 'anhang', 'beilage', 'paperclip', 'attachment'] },
      { emoji: '🔗', label: 'Link', keywords: ['link', 'verbindung', 'referenz', 'kette', 'chain', 'url', 'reference'] },
      { emoji: '🖼️', label: 'Bild', keywords: ['bild', 'grafik', 'foto', 'visual', 'image', 'picture', 'frame'] },
      { emoji: '🎬', label: 'Video', keywords: ['video', 'film', 'klappe', 'media', 'movie', 'clip'] },
      { emoji: '🎧', label: 'Audio', keywords: ['audio', 'podcast', 'hören', 'kopfhörer', 'headphones', 'sound'] },
      { emoji: '💻', label: 'Code / Tech', keywords: ['laptop', 'code', 'computer', 'dev', 'software', 'tech'] },
      { emoji: '🌐', label: 'Web', keywords: ['welt', 'web', 'internet', 'global', 'globe', 'online'] },
      { emoji: '📅', label: 'Termin', keywords: ['kalender', 'datum', 'termin', 'zeitplan', 'calendar', 'date', 'schedule'] },
      { emoji: '🔑', label: 'Schlüssel', keywords: ['schlüssel', 'kern', 'zugang', 'wichtig', 'key', 'secret', 'unlock'] },
      { emoji: '💼', label: 'Business', keywords: ['aktentasche', 'arbeit', 'business', 'projekt', 'briefcase', 'work', 'project'] },
    ],
  },
];

const ALL_EMOJIS: EmojiEntry[] = EMOJI_CATEGORIES.flatMap((cat) => cat.items);
const EMOJI_LABEL_BY_CHAR = new Map<string, string>(
  ALL_EMOJIS.map((entry) => [entry.emoji, entry.label])
);

function loadRecentEmojis(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      .slice(0, MAX_RECENT_EMOJIS);
  } catch {
    return [];
  }
}

function saveRecentEmoji(emoji: string): string[] {
  const existing = loadRecentEmojis();
  const next = [emoji, ...existing.filter((item) => item !== emoji)].slice(0, MAX_RECENT_EMOJIS);
  try {
    window.localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
  return next;
}

export function NotesEmojiPicker({
  currentEmoji,
  defaultEmoji,
  onSelect,
  onClose,
  anchorRef,
  className = '',
}: NotesEmojiPickerProps) {
  const [query, setQuery] = useState('');
  const [recentEmojis, setRecentEmojis] = useState<string[]>(() => loadRecentEmojis());
  const [placement, setPlacement] = useState<{ openAbove: boolean; alignRight: boolean }>({
    openAbove: false,
    alignRight: false,
  });
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useLayoutEffect(() => {
    const pickerEl = containerRef.current;
    const anchorEl = anchorRef?.current ?? pickerEl?.parentElement ?? null;
    if (!pickerEl || !anchorEl) return;

    const anchorRect = anchorEl.getBoundingClientRect();
    const pickerRect = pickerEl.getBoundingClientRect();
    const pickerHeight = pickerRect.height || 320;
    const pickerWidth = pickerRect.width || 288;

    const spaceBelow = window.innerHeight - anchorRect.bottom;
    const spaceAbove = anchorRect.top;
    const openAbove = spaceBelow < pickerHeight + 12 && spaceAbove > spaceBelow;

    const overflowsRight = anchorRect.left + pickerWidth > window.innerWidth - 12;
    const hasRoomLeft = anchorRect.right >= pickerWidth + 12;
    const alignRight = overflowsRight && hasRoomLeft;

    setPlacement((prev) =>
      prev.openAbove === openAbove && prev.alignRight === alignRight
        ? prev
        : { openAbove, alignRight }
    );
  }, [anchorRef]);

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (anchorRef?.current && anchorRef.current.contains(target)) {
        return;
      }
      if (containerRef.current && !containerRef.current.contains(target)) {
        onCloseRef.current();
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        anchorRef?.current?.focus();
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [anchorRef]);

  const normalizedQuery = query.trim().toLowerCase();

  const filteredCategories = useMemo(() => {
    if (!normalizedQuery) return EMOJI_CATEGORIES;
    return EMOJI_CATEGORIES.map((category) => ({
      ...category,
      items: category.items.filter(
        (item) =>
          item.emoji.includes(normalizedQuery) ||
          item.label.toLowerCase().includes(normalizedQuery) ||
          item.keywords.some((kw) => kw.includes(normalizedQuery))
      ),
    })).filter((category) => category.items.length > 0);
  }, [normalizedQuery]);

  const handlePick = (emoji: string) => {
    const updated = saveRecentEmoji(emoji);
    setRecentEmojis(updated);
    onSelect(emoji);
    onClose();
  };

  const handleRandom = () => {
    const pool = ALL_EMOJIS.filter((item) => item.emoji !== currentEmoji);
    const source = pool.length > 0 ? pool : ALL_EMOJIS;
    const randomEntry = source[Math.floor(Math.random() * source.length)];
    if (randomEntry) {
      handlePick(randomEntry.emoji);
    }
  };

  const handleReset = () => {
    handlePick(defaultEmoji);
  };

  const firstMatch = filteredCategories[0]?.items[0]?.emoji ?? null;

  const placementClasses = anchorRef
    ? `${placement.openAbove ? 'bottom-10' : 'top-10'} ${placement.alignRight ? 'right-0' : 'left-0'}`
    : '';

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-label="Emoji auswählen"
      className={`z-50 w-72 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#181f2c] shadow-xl overflow-hidden select-none ${placementClasses} ${className}`}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Top search & quick actions */}
      <div className="flex items-center gap-1.5 border-b border-slate-200/80 dark:border-slate-700/80 p-2">
        <div className="relative flex-1">
          <Search
            className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
            aria-hidden="true"
          />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && firstMatch) {
                e.preventDefault();
                handlePick(firstMatch);
              }
            }}
            placeholder="Filtern…"
            aria-label="Emojis filtern"
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/70 py-1.5 pl-7 pr-6 text-xs text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500/40"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="Filter leeren"
              className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={handleRandom}
          title="Zufälliges Emoji"
          aria-label="Zufälliges Emoji wählen"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-200/90 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
        >
          <Dices className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        <button
          type="button"
          onClick={handleReset}
          title={`Auf Standard (${defaultEmoji}) zurücksetzen`}
          aria-label="Standard-Emoji wiederherstellen"
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-slate-200/90 dark:border-slate-700 px-2 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
        >
          <RotateCcw className="h-3 w-3" aria-hidden="true" />
          <span>Standard</span>
        </button>
      </div>

      {/* Scrollable emoji grid */}
      <div className="max-h-64 overflow-y-auto p-2 space-y-3">
        {!normalizedQuery && recentEmojis.length > 0 && (
          <div>
            <div className="mb-1 px-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
              Letzte
            </div>
            <div className="grid grid-cols-8 gap-0.5">
              {recentEmojis.map((emoji) => {
                const isSelected = emoji === currentEmoji;
                const label = EMOJI_LABEL_BY_CHAR.get(emoji) ?? emoji;
                return (
                  <button
                    key={`recent-${emoji}`}
                    type="button"
                    onClick={() => handlePick(emoji)}
                    title={label}
                    aria-label={label}
                    className={`flex h-8 w-8 items-center justify-center rounded-lg text-base transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-blue-50 dark:bg-blue-500/20 ring-1 ring-blue-500/60'
                        : 'hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    {emoji}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {filteredCategories.length === 0 ? (
          <div className="py-6 text-center text-xs text-slate-400 dark:text-slate-500">
            Keine passenden Emojis für „{query}“
          </div>
        ) : (
          filteredCategories.map((category) => (
            <div key={category.id}>
              <div className="mb-1 px-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                {category.title}
              </div>
              <div className="grid grid-cols-8 gap-0.5">
                {category.items.map((entry) => {
                  const isSelected = entry.emoji === currentEmoji;
                  return (
                    <button
                      key={`${category.id}-${entry.emoji}`}
                      type="button"
                      onClick={() => handlePick(entry.emoji)}
                      title={entry.label}
                      aria-label={entry.label}
                      className={`flex h-8 w-8 items-center justify-center rounded-lg text-base transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-blue-50 dark:bg-blue-500/20 ring-1 ring-blue-500/60'
                          : 'hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      {entry.emoji}
                    </button>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
