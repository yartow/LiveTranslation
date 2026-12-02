import { useMemo } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { EMPTY_SERVICE_CONTEXT, isEmptyServiceContext, parsePassages, serviceContextOverflow, SERVICE_CONTEXT_PROMPT_CHARS, type ServiceContext } from '@/lib/sermon/service-context';

interface ServiceContextDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  value: ServiceContext;
  onChange: (next: ServiceContext) => void;
}

// "Today's service" (Actions → Service): what the operator knows before the preacher starts. Names and terms sharpen the
// speech recognition (they join Whisper's vocabulary from the next chunk on); all of it goes to the
// translator; the passages let a verbatim Bible reading be caught even when the preacher never announces it.
export default function ServiceContextDialog({ open, onOpenChange, value, onChange }: ServiceContextDialogProps) {
  const empty = isEmptyServiceContext(value);
  const passages = useMemo(() => parsePassages(value.passages), [value.passages]);
  const unreadable = passages.filter(p => !p.ref);
  const noVerse = passages.filter(p => p.ref && p.ref.verseStart === null);
  const overflow = serviceContextOverflow(value);
  const set = (patch: Partial<ServiceContext>) => onChange({ ...value, ...patch });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-full max-w-[calc(100vw-2rem)] sm:max-w-md space-y-1 max-h-[85vh] overflow-y-auto" data-testid="service-context-panel">
        <DialogHeader>
          <DialogTitle>Today's service</DialogTitle>
          <DialogDescription>Helps the speech recognition and the translator for this service.</DialogDescription>
        </DialogHeader>
        <div className="space-y-1">
          <Label htmlFor="service-title" className="text-xs">Title</Label>
          <Input id="service-title" value={value.title} onChange={e => set({ title: e.target.value })} placeholder="Sermon title" maxLength={200} />
        </div>

        <div className="space-y-1">
          <Label htmlFor="service-preacher" className="text-xs">Preacher</Label>
          <Input id="service-preacher" value={value.preacher} onChange={e => set({ preacher: e.target.value })} placeholder="Name, for the statistics" maxLength={120} />
        </div>

        <div className="space-y-1">
          <Label htmlFor="service-passages" className="text-xs">Bible passages (one per line, in Dutch)</Label>
          <Textarea id="service-passages" rows={2} value={value.passages} onChange={e => set({ passages: e.target.value })} placeholder={'Hebreeën 12:1-3\nJohannes 3:16'} maxLength={600} />
          {unreadable.length > 0 && (
            <p className="text-xs text-amber-700 dark:text-amber-400" data-testid="service-passages-unreadable">
              Could not read: {unreadable.map(p => `“${p.line}”`).join(', ')}. Use a Dutch book name and numbers, like Hebreeën 12:1-3.
            </p>
          )}
          {noVerse.length > 0 && (
            <p className="text-xs text-muted-foreground">
              {noVerse.map(p => `“${p.line}”`).join(', ')}: add verse numbers to have a reading of it recognised.
            </p>
          )}
        </div>

        <div className="space-y-1">
          <Label htmlFor="service-terms" className="text-xs">Names and terms (one per line)</Label>
          <Textarea id="service-terms" rows={4} value={value.terms} onChange={e => set({ terms: e.target.value })} placeholder={'Reinier Milort\nevengeven = evangelie'} maxLength={4000} />
          <p className="text-[11px] text-muted-foreground">Write <em>misheard = correct</em> for something Whisper keeps getting wrong.</p>
        </div>

        <div className="space-y-1">
          <Label htmlFor="service-notes" className="text-xs">Notes for the translation</Label>
          <Textarea id="service-notes" rows={2} value={value.notes} onChange={e => set({ notes: e.target.value })} placeholder="Theme, congregation, anything that helps" maxLength={2000} />
        </div>

        {overflow > 0 && (
          <p className="text-xs text-amber-700 dark:text-amber-400" data-testid="service-context-overflow">
            Too long for the translator: the last {overflow} {overflow === 1 ? 'line' : 'lines'} (notes first, then terms) will not be sent. It has room for about {SERVICE_CONTEXT_PROMPT_CHARS} characters. The names and terms still help the speech recognition.
          </p>
        )}

        <div className="flex items-center justify-between gap-2">
          <p className="text-[11px] text-muted-foreground">Kept for this browser tab only.</p>
          <Button variant="outline" size="sm" disabled={empty} onClick={() => onChange({ ...EMPTY_SERVICE_CONTEXT })} data-testid="button-service-clear">
            Clear
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
