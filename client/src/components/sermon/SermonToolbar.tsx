import { useState } from 'react';
import { BarChart3, Circle, ClipboardList, Download, FileText, Keyboard, Languages, MoreHorizontal, Loader2, Mic, Music, Pause, Play, Plus, RefreshCw, Send, Square, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import ListenerAddressPanel from './ListenerAddressPanel';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { shortcutHint } from '@/lib/sermon/shortcuts';
import { isEmptyServiceContext } from '@/lib/sermon/service-context';
import SuggestionsPopover from './SuggestionsPopover';
import type { EditSuggestion } from '@/lib/sermon/edit-suggestions';
import { TEXT_SIZE_MAX, TEXT_SIZE_MIN } from '@/lib/sermon/layout';
import type { ServiceContext } from '@/lib/sermon/service-context';

interface SermonToolbarProps {
  isRecording: boolean;
  isProcessing: boolean;
  /** Recording is on but listening is paused — see useSermonIngest's pause(). */
  isPaused: boolean;
  onTogglePause: () => void;
  onToggleRecording: () => void;
  dirtyCount: number;
  onRefreshAll: () => void;
  /** Adds an empty row to type into by hand (no microphone needed). */
  onAddRow: () => void;
  /** Saves the English as markdown (data/transcripts/) and downloads it — see useTranscriptSave.ts. */
  onSaveMarkdown: () => void;
  /** Opens the sermon summary dialog — see SummaryDialog.tsx. */
  onSummary: () => void;
  /** Adds a row to paste an AllSongs song link into — see useLyricsInsert.ts. */
  onAddLyrics: () => void;
  autoTranslate: boolean;
  onToggleAutoTranslate: (value: boolean) => void;
  maxLatencySecs: number;
  onChangeMaxLatencySecs: (value: number) => void;
  /** "Save recording": audio and logs of the recording to this machine's disk. */
  saveRecording: boolean;
  /** The server saves every recording (npm run dev:record), so the switch is locked on. */
  saveRecordingForced: boolean;
  onToggleSaveRecording: () => void;
  /** Why the recording is not being saved although the switch is on; null when all is well. */
  saveRecordingProblem: string | null;
  /** Live count of connected /listen sockets — see useListenerBroadcast.ts. */
  listenerCount: number;
  listenersByLang?: Record<string, number>;
  /** "Send to listeners" switch — independent of recording and of auto-translate. */
  listenersEnabled: boolean;
  onToggleListeners: () => void;
  /** "Today's service" (Actions → Service, ServiceContextDialog): the toolbar only needs to know whether it is filled in. */
  serviceContext: ServiceContext;
  onOpenService: () => void;
  onOpenShortcuts: () => void;
  onOpenStats: () => void;
  onAnalyseService: () => void;
  /** Corrections the operator keeps making by hand, offered as glossary entries. */
  suggestions: EditSuggestion[];
  onAddSuggestion: (suggestion: EditSuggestion) => void;
  onDismissSuggestion: (suggestion: EditSuggestion) => void;
  isMac: boolean;
  /** Size (px) of the Dutch/English text; A- / A+ step it. */
  textSize: number;
  onChangeTextSize: (direction: 1 | -1) => void;
}

// Nothing in this toolbar may appear, disappear or change width while the page is in use: the row wraps, so a
// button that grows pushes its neighbours away from under the pointer. Hence the two helpers below, and why
// "Stop translating" lives in the grid's column header (SegmentGrid.tsx).

/** Icon and label, in the width of the longest of `all`: a switch that changes its words stays the same size. */
function StableLabel({ icon, label, all }: { icon: React.ReactNode; label: string; all: string[] }) {
  return (
    <span className="grid justify-items-center">
      {all.map(text => (
        <span key={text} className={'col-start-1 row-start-1 inline-flex items-center gap-1.5 whitespace-nowrap' + (text === label ? '' : ' invisible')}>
          {icon}
          {text}
        </span>
      ))}
    </span>
  );
}

/** A count on the corner of a button, outside its layout. */
function CountBadge({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <span className="absolute -top-1.5 -right-1.5 h-4 min-w-[1rem] px-1 rounded-full bg-primary text-primary-foreground text-[10px] leading-4 font-semibold tabular-nums text-center pointer-events-none">
      {count > 999 ? '999+' : count}
    </span>
  );
}

function ToggleChip({ on, onClick, icon, labels, title, testId }: {
  on: boolean; onClick: () => void; icon: React.ReactNode; labels: { on: string; off: string }; title: string; testId: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      title={title}
      data-testid={testId}
      className={
        'inline-flex items-center h-8 rounded-full border px-3 text-xs font-medium transition-colors ' +
        (on
          ? 'border-green-600/40 bg-green-500/10 text-green-700 dark:text-green-400 hover:bg-green-500/20'
          : 'border-amber-500/50 bg-amber-500/15 text-amber-700 dark:text-amber-400 hover:bg-amber-500/25')
      }
    >
      <StableLabel icon={icon} label={on ? labels.on : labels.off} all={[labels.on, labels.off]} />
    </button>
  );
}

export default function SermonToolbar({
  isRecording, isProcessing, isPaused, onTogglePause, onToggleRecording, dirtyCount, onRefreshAll, onAddRow, onSaveMarkdown, onSummary, onAddLyrics,
  autoTranslate, onToggleAutoTranslate, maxLatencySecs, onChangeMaxLatencySecs,
  saveRecording, saveRecordingForced, onToggleSaveRecording, saveRecordingProblem,
  listenerCount, listenersByLang, listenersEnabled, onToggleListeners, serviceContext, onOpenService, onOpenShortcuts, onOpenStats, onAnalyseService, suggestions, onAddSuggestion, onDismissSuggestion, isMac, textSize, onChangeTextSize,
}: SermonToolbarProps) {
  const refreshHint = isMac ? '⌘⇧⏎' : 'Ctrl+Shift+Enter';
  const [isListenerPopoverOpen, setIsListenerPopoverOpen] = useState(false);

  return (
    <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-border bg-background" data-testid="sermon-toolbar">
      <button
        onClick={onToggleRecording}
        disabled={isProcessing && !isRecording}
        data-testid="button-sermon-record"
        aria-label={isRecording ? 'Stop recording' : 'Start recording'}
        className={
          'inline-flex items-center justify-center h-9 w-9 rounded-full transition-colors ' +
          (isRecording ? 'bg-red-600 text-white' : 'bg-primary text-primary-foreground hover:opacity-90') +
          ' disabled:opacity-40 disabled:cursor-not-allowed'
        }
      >
        {isProcessing && !isRecording
          ? <Loader2 className="h-4 w-4 animate-spin" />
          : isRecording ? <Square className="h-3.5 w-3.5 fill-current" /> : <Mic className="h-4 w-4" />}
      </button>

      <button
        onClick={onTogglePause}
        disabled={!isRecording}
        data-testid="button-sermon-pause"
        aria-label={isPaused ? 'Resume recording' : 'Pause recording'}
        title={isRecording ? `${isPaused ? 'Resume recording' : 'Pause recording'} (${shortcutHint('togglePause', isMac)})` : 'Pause works while a recording is running'}
        className={
          'inline-flex items-center justify-center h-9 w-9 rounded-full border transition-colors disabled:opacity-40 disabled:cursor-not-allowed ' +
          (isPaused ? 'bg-amber-500 border-amber-500 text-white' : 'border-input bg-background text-foreground enabled:hover:bg-accent')
        }
      >
        {isPaused ? <Play className="h-3.5 w-3.5 fill-current" /> : <Pause className="h-3.5 w-3.5 fill-current" />}
      </button>

      <Button
        variant="outline"
        size="sm"
        onClick={onRefreshAll}
        disabled={dirtyCount === 0}
        data-testid="button-refresh-all"
        title={`Re-translate all changed segments (${refreshHint})`}
      >
        <RefreshCw className="w-3.5 h-3.5" />
        Refresh
        <CountBadge count={dirtyCount} />
        <kbd className="ml-1 hidden sm:inline text-[10px] text-muted-foreground border rounded px-1 py-0.5">{refreshHint}</kbd>
      </Button>

      <Button
        variant="outline"
        size="sm"
        onClick={onAddRow}
        data-testid="button-add-row"
        title={`Add an empty row to type into by hand — works without a microphone (${shortcutHint('addRow', isMac)})`}
      >
        <Plus className="w-3.5 h-3.5" />
        Add row
      </Button>

      <div className="inline-flex items-center rounded-md border border-input" role="group" aria-label="Text size of the Dutch and English text">
        <button
          type="button"
          onClick={() => onChangeTextSize(-1)}
          disabled={textSize <= TEXT_SIZE_MIN}
          className="px-2 h-8 text-xs font-medium rounded-l-md hover:bg-accent disabled:opacity-40"
          aria-label="Smaller text"
          title="Smaller Dutch and English text (Ctrl+-)"
          data-testid="button-text-smaller"
        >
          A−
        </button>
        <button
          type="button"
          onClick={() => onChangeTextSize(1)}
          disabled={textSize >= TEXT_SIZE_MAX}
          className="px-2 h-8 text-base font-medium border-l border-input rounded-r-md hover:bg-accent disabled:opacity-40"
          aria-label="Bigger text"
          title="Bigger Dutch and English text (Ctrl+=)"
          data-testid="button-text-bigger"
        >
          A+
        </button>
      </div>

      <Button
        variant="outline"
        size="sm"
        onClick={onAddLyrics}
        data-testid="button-add-lyrics"
        title={`Add a song: paste an AllSongs link into the new row — right = English song, left = Dutch song (${shortcutHint('addLyrics', isMac)})`}
      >
        <Music className="w-3.5 h-3.5" />
        Add lyrics
      </Button>

      {/* Three independent switches: recording (round button + Pause above), translation, listeners.
          Any of them can be off while the others keep going, e.g. recording stopped but typing
          corrections that still go out to the phones. */}
      <ToggleChip
        on={autoTranslate}
        onClick={() => onToggleAutoTranslate(!autoTranslate)}
        icon={<Languages className="w-3.5 h-3.5" />}
        labels={{ on: 'Auto-translate on', off: 'Auto-translate off' }}
        title={`${autoTranslate ? 'Click to stop translating automatically (you can type translations by hand)' : 'Click to resume automatic translation'} (${shortcutHint('toggleAutoTranslate', isMac)})`}
        testId="toggle-auto-translate"
      />

      <ToggleChip
        on={listenersEnabled}
        onClick={onToggleListeners}
        icon={<Send className="w-3.5 h-3.5" />}
        labels={{ on: 'Sending to listeners', off: 'Listeners paused' }}
        title={`${listenersEnabled ? 'Click to stop sending text to the listeners’ phones' : 'Click to resume — everything written meanwhile is sent at once'} (${shortcutHint('toggleListeners', isMac)})`}
        testId="toggle-listeners"
      />

      {/* Not a ToggleChip: "off" is the normal state here, so it is neutral rather than an amber warning. */}
      <button
        type="button"
        onClick={onToggleSaveRecording}
        disabled={saveRecordingForced}
        aria-pressed={saveRecording}
        title={
          saveRecording && saveRecordingProblem ? `${saveRecordingProblem} Click to switch off; click again to retry.`
            : saveRecordingForced ? 'The server was started with session recording on (dev:record), so every recording is saved'
            : saveRecording ? 'Audio and logs of the recording are saved on this computer — click to stop saving'
              : 'Click to save the audio and logs of the recording on this computer (about 150 MB per hour)'
        }
        data-testid="toggle-save-recording"
        className={
          'inline-flex items-center h-8 rounded-full border px-3 text-xs font-medium transition-colors disabled:cursor-not-allowed ' +
          (saveRecording && saveRecordingProblem
            ? 'border-amber-500 bg-amber-500 text-white'
            : saveRecording
            ? 'border-red-600/40 bg-red-500/10 text-red-700 dark:text-red-400 enabled:hover:bg-red-500/20'
            : 'border-input text-muted-foreground hover:bg-accent')
        }
      >
        <StableLabel
          icon={<Circle className={'w-3 h-3' + (saveRecording && !saveRecordingProblem ? ' fill-current' : '')} />}
          label={!saveRecording ? 'Not saving' : saveRecordingProblem ? 'NOT saved!' : 'Saving recording'}
          all={['Not saving', 'NOT saved!', 'Saving recording']}
        />
      </button>

      <div className="flex items-center gap-2">
        <Label htmlFor="sermon-max-latency" className="text-xs text-muted-foreground whitespace-nowrap">
          Block length
        </Label>
        <input
          id="sermon-max-latency"
          type="number"
          min={3}
          max={20}
          value={maxLatencySecs}
          onChange={(e) => {
            const v = parseInt(e.target.value, 10);
            if (!Number.isNaN(v)) onChangeMaxLatencySecs(v);
          }}
          onBlur={(e) => {
            const v = parseInt(e.target.value, 10);
            onChangeMaxLatencySecs(Number.isNaN(v) ? maxLatencySecs : Math.max(3, Math.min(20, v)));
          }}
          className="w-14 rounded-md border border-input bg-background px-2 py-1 text-xs"
          data-testid="input-max-latency"
        />
        <span className="text-xs text-muted-foreground">s</span>
      </div>

      <div className="flex-1" />

      <SuggestionsPopover suggestions={suggestions} onAdd={onAddSuggestion} onDismiss={onDismissSuggestion} />

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="sm" data-testid="button-actions" title="Service details, save the transcript, summary, keyboard shortcuts">
            <MoreHorizontal className="w-3.5 h-3.5" />
            Actions
            {!isEmptyServiceContext(serviceContext) && <span className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-green-500" aria-label="Service details filled in" />}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" data-testid="actions-menu">
          <DropdownMenuItem onSelect={onOpenService} data-testid="button-service-context">
            <ClipboardList className="w-3.5 h-3.5 mr-2" />
            Service
            {!isEmptyServiceContext(serviceContext) && <span className="ml-2 h-1.5 w-1.5 rounded-full bg-green-500" aria-label="Service details filled in" />}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onSaveMarkdown} data-testid="button-save-markdown" title="Save the English as a markdown file (also saved automatically when you stop recording)">
            <Download className="w-3.5 h-3.5 mr-2" />
            Save .md
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onSummary} data-testid="open-summary" title="Summarise the sermon from a saved transcript">
            <FileText className="w-3.5 h-3.5 mr-2" />
            Summary
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onOpenStats} data-testid="open-stats" title="What this service cost, how long it was, how many words">
            <BarChart3 className="w-3.5 h-3.5 mr-2" />
            Stats
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onAnalyseService} data-testid="analyse-service" title="Find the sermon, its length, themes and topics, and save them in the statistics database">
            <BarChart3 className="w-3.5 h-3.5 mr-2" />
            Analyse service
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={onOpenShortcuts} data-testid="open-shortcuts">
            <Keyboard className="w-3.5 h-3.5 mr-2" />
            Keyboard shortcuts
            <span className="ml-4 text-xs text-muted-foreground">{shortcutHint('shortcuts', isMac)}</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Popover open={isListenerPopoverOpen} onOpenChange={setIsListenerPopoverOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="outline"
            size="sm"
            data-testid="button-listeners"
            title="Listener address"
          >
            <Users className="w-3.5 h-3.5" />
            Listeners
            <CountBadge count={listenerCount} />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-80">
          <ListenerAddressPanel open={isListenerPopoverOpen} listenerCount={listenerCount} listenersByLang={listenersByLang} />
        </PopoverContent>
      </Popover>

    </div>
  );
}
