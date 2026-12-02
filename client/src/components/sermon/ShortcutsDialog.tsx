import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { isMacPlatform } from '@/lib/platform';
import { shortcutList } from '@/lib/sermon/shortcuts';

interface ShortcutsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

// Every keyboard shortcut of sermon mode, grouped. Opened by "?" (when not typing) or Actions → Keyboard shortcuts.
export default function ShortcutsDialog({ open, onOpenChange }: ShortcutsDialogProps) {
  const entries = shortcutList(isMacPlatform);
  const groups = Array.from(new Set(entries.map(e => e.group)));
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-full max-w-[calc(100vw-2rem)] sm:max-w-xl max-h-[85vh] overflow-y-auto" data-testid="shortcuts-dialog">
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>
            Ctrl means the Control key, also on a Mac. The Ctrl+Alt shortcuts work while you are typing in a cell.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          {groups.map(group => (
            <section key={group}>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-1">{group}</h3>
              <ul className="divide-y divide-border">
                {entries.filter(e => e.group === group).map(e => (
                  <li key={e.id} className="flex items-center justify-between gap-3 py-1.5 text-sm">
                    <span>{e.label}</span>
                    <span className="flex shrink-0 items-center gap-1.5">
                      {e.keys.map((k, i) => (
                        <span key={k} className="flex items-center gap-1.5">
                          {i > 0 && <span className="text-xs text-muted-foreground">or</span>}
                          <kbd className="rounded border bg-muted px-1.5 py-0.5 text-xs font-mono">{k}</kbd>
                        </span>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
