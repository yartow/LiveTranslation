import { AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { SpeechAlert } from '@/lib/sermon/speech-alert';

interface SpeechAlertBannerProps {
  alert: SpeechAlert;
  isRecording: boolean;
  onAcknowledge: () => void;
}

// Loud like the microphone alert: while speech is being lost there is nothing on screen to show for it. No button
// while it is still failing during a recording; afterwards it stays until the operator has read what was lost.
export default function SpeechAlertBanner({ alert, isRecording, onAcknowledge }: SpeechAlertBannerProps) {
  const losingNow = alert.failing && isRecording;
  const parts = `${alert.lost} ${alert.lost === 1 ? 'part' : 'parts'}`;
  const since = new Date(alert.since).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const reason = alert.reason.replace(/[.\s]+$/, '');
  return (
    <div
      role="alert"
      className={'flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2 bg-red-600 text-white' + (losingNow ? ' animate-pulse motion-reduce:animate-none' : '')}
      data-testid="speech-alert"
    >
      <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
      <p className="flex-1 min-w-[12rem] text-sm font-semibold">
        {losingNow
          ? <>Speech is NOT being transcribed: {reason}. {parts} of the speech lost since {since}.</>
          : alert.failing
            ? <>{parts} of the speech could not be transcribed since {since}: {reason}.</>
            : <>Transcription works again. {parts} of the speech since {since} could not be transcribed.</>}
      </p>
      {!losingNow && (
        <Button size="sm" variant="secondary" onClick={onAcknowledge} data-testid="speech-alert-ack">
          OK, I’ve seen this
        </Button>
      )}
    </div>
  );
}
