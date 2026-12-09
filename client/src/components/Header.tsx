import { Settings, Sun, Moon, BookOpenText, Mic, ChevronUp } from 'lucide-react';
import { Link, useLocation } from 'wouter';

interface HeaderProps {
  onThemeToggle?: () => void;
  onSettingsOpen?: () => void;
  isDark?: boolean;
  /** Sermon mode only: shows a button that collapses the whole header block (see SermonMode.tsx). */
  onCollapse?: () => void;
  collapseHint?: string;
  /** Sermon mode only: the badge next to the title. Omitted = no badge. */
  recordingState?: 'idle' | 'recording' | 'paused';
}

export default function Header({ onThemeToggle, onSettingsOpen, isDark, onCollapse, collapseHint, recordingState }: HeaderProps) {
  const [location] = useLocation();
  // Preekmodus is now the app's default route ("/"); live/subtitle mode lives at "/live".
  const inLiveMode = location === '/live';

  return (
    <header className="sticky top-0 z-50 bg-background border-b border-border">
      <div className="flex items-center justify-between h-12 px-4">
        <div className="flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-primary" />
          <h1 className="text-base font-semibold tracking-tight text-foreground">CTT.AY</h1>
          {recordingState && <StatusBadge state={recordingState} />}
        </div>
        <div className="flex items-center gap-1">
          <Link
            href={inLiveMode ? '/' : '/live'}
            className="flex items-center gap-1.5 text-muted-foreground hover:text-foreground px-2.5 py-2 rounded-md transition-colors text-sm"
            aria-label={inLiveMode ? 'Sermon mode' : 'Live mode'}
            title={inLiveMode ? 'Go to Sermon mode (side-by-side translation editor)' : 'Go to Live mode (subtitles)'}
            data-testid="link-sermon-mode-toggle"
          >
            {inLiveMode ? <BookOpenText className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
            <span className="hidden sm:inline">{inLiveMode ? 'Sermon mode' : 'Live mode'}</span>
          </Link>
          {onThemeToggle && (
            <button
              onClick={onThemeToggle}
              className="text-muted-foreground hover:text-foreground p-2 rounded-md transition-colors"
              aria-label="Toggle theme"
              data-testid="button-theme-toggle"
            >
              {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          )}
          {onCollapse && (
            <button
              onClick={onCollapse}
              className="text-muted-foreground hover:text-foreground p-2 rounded-md transition-colors"
              aria-label="Collapse the header"
              title={`Collapse the header${collapseHint ? ` (${collapseHint})` : ''}`}
              data-testid="button-collapse-header"
            >
              <ChevronUp className="w-4 h-4" />
            </button>
          )}
          {onSettingsOpen && (
            <button
              onClick={onSettingsOpen}
              className="text-muted-foreground hover:text-foreground p-2 rounded-md transition-colors"
              aria-label="Open settings"
              data-testid="button-settings"
            >
              <Settings className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>
    </header>
  );
}

const BADGES = {
  idle: { label: 'Running', dot: 'bg-green-500', text: 'text-green-700 dark:text-green-400', title: 'The CTT.AY service is running' },
  recording: { label: 'REC', dot: 'bg-red-600 animate-pulse motion-reduce:animate-none shadow-[0_0_6px_2px_rgba(220,38,38,0.7)]', text: 'text-red-600 dark:text-red-400 font-semibold', title: 'Recording' },
  paused: { label: 'Paused', dot: 'bg-amber-500', text: 'text-amber-700 dark:text-amber-400', title: 'Recording paused' },
} as const;

function StatusBadge({ state }: { state: 'idle' | 'recording' | 'paused' }) {
  const b = BADGES[state];
  return (
    <span
      className={`flex items-center gap-1.5 rounded-full border border-border px-2 py-0.5 text-xs ${b.text}`}
      role="status"
      title={b.title}
      data-testid="badge-service-status"
    >
      <span className={`w-2 h-2 rounded-full ${b.dot}`} />
      {b.label}
    </span>
  );
}
