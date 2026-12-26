import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';

interface LeaveRecordingDialogProps {
  open: boolean;
  isRecording: boolean;
  /** "Leave" was chosen: the last words are being waited for. */
  leaving: boolean;
  /** The question about an earlier session is still open, so nothing is being autosaved. */
  unsaved: boolean;
  onStay: () => void;
  onLeave: () => void;
}

export default function LeaveRecordingDialog({ open, isRecording, leaving, unsaved, onStay, onLeave }: LeaveRecordingDialogProps) {
  return (
    <AlertDialog open={open} onOpenChange={(next) => { if (!next) onStay(); }}>
      <AlertDialogContent data-testid="dialog-leave-recording">
        <AlertDialogHeader>
          <AlertDialogTitle>{isRecording ? 'Stop recording and leave?' : 'Leave the sermon page?'}</AlertDialogTitle>
          <AlertDialogDescription>
            {isRecording ? 'Leaving this page ends the recording.' : 'The last words are still being transcribed.'}{' '}
            {unsaved
              ? 'These rows are not saved yet: stay and answer the question about the earlier session first, or they are lost.'
              : 'Your rows are saved: choose Restore when you come back.'}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel data-testid="button-stay">Stay here</AlertDialogCancel>
          {/* A plain button: an AlertDialogAction would close the dialog, which counts as staying. */}
          <Button variant="destructive" onClick={onLeave} disabled={leaving} data-testid="button-leave">
            {leaving ? 'Finishing…' : isRecording ? 'Stop and leave' : 'Leave when finished'}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
