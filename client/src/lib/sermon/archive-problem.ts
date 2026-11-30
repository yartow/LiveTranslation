import type { ArchiveProblem } from '@/lib/chunk-based-transcription';

export const ARCHIVE_PROBLEM_TEXT: Record<ArchiveProblem, string> = {
  remote: 'Saving can only be switched on from the computer that runs the app.',
  folder: 'The recording folder (data/asr-debug) could not be written to.',
  write: 'Writing the audio failed — check the free disk space.',
};
