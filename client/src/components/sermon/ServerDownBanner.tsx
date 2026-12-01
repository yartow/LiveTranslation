import { PowerOff } from 'lucide-react';
import { Button } from '@/components/ui/button';

/** The CTT.AY app (scripts/install-launcher.sh) registers this URL scheme; opening it starts the server. */
export const START_SERVER_URL = 'cttay://start';

interface ServerDownBannerProps {
  /** Only the installed live app answers `cttay://start`; the development server is started from its own launcher. */
  canStart: boolean;
}

// Shown while the page cannot reach its server (stopped, crashed, Mac slept). The page keeps working from its own
// copy, so rows can still be edited, but nothing is translated or saved to the server until it is back. The banner
// disappears by itself when the operator socket reconnects (useListenerBroadcast's `serverReachable`).
export default function ServerDownBanner({ canStart }: ServerDownBannerProps) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2 border-b border-border bg-red-500/10" role="alert" data-testid="server-down-banner">
      <PowerOff className="h-4 w-4 shrink-0 text-red-600 dark:text-red-400" aria-hidden />
      <p className="flex-1 min-w-[12rem] text-sm">
        <strong>The service is not running.</strong> Nothing is translated or sent to listeners until it is back. What is on this page is kept.
        {canStart ? ' Start it, and this warning goes away by itself.' : ' Start it from its launcher; this warning goes away by itself.'}
      </p>
      {canStart && (
        <Button size="sm" onClick={() => { window.location.href = START_SERVER_URL; }} data-testid="start-server">
          Start service
        </Button>
      )}
    </div>
  );
}
