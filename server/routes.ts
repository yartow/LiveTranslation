import express from 'express';
import type { Express, Request, Response, NextFunction } from 'express';
import { createServer, type Server } from 'http';
import { storage } from './storage';
import multer from 'multer';
import {
  transcribeAudio,
  correctAndTranslateText,
  retroactiveCorrection,
  formatForExport,
} from './lib/openai';
import { correctAndTranslateWithClaude, retroactiveCorrectionWithClaude } from './lib/anthropic';
import { correctAndTranslateWithOllama, retroactiveCorrectionWithOllama, isValidOllamaBaseUrl, DEFAULT_OLLAMA_BASE_URL, DEFAULT_OLLAMA_MODEL } from './lib/ollama';
import { transcribeWithMlx, shutdownMlxWorker } from './lib/mlx-whisper';
import { isAsrArtifact, stripAsrArtifacts } from './lib/asr-artifacts';
import { translateSegments, type TranslateItemResult, type SermonTranslationProvider } from './lib/sermon-translate';
import { parseSermonItems } from './lib/sermon-items';
import { parseCorrectionExamples } from './lib/sermon-prompt';
import { addToGlossary } from './lib/glossary-add';
import { draftForNewRow, reviewDrafts, applyReview, countDrafts, REVIEW_MODEL, REVIEW_MAX_ROWS, type ReviewDecision } from './lib/glossary-lang-service';
import { isExtraListenerLang } from './lib/listener-lang';
import {
  saveTranscript, isValidSessionId, isTranscriptName, listTranscripts, readTranscript, readSummary, saveSummary, SummaryExistsError,
} from './lib/transcript-file';
import { withUsage, cleanServiceId } from './lib/usage-meter';
import { statsFor, saveAnalysis, saveMeasured, startUsageFlush } from './lib/stats-service';
import { parseServiceRecord } from './lib/service-record-request';
import { appVersion } from './lib/app-version';
import { getStatsDb, type StatsDb } from './lib/stats-db';
import { analyseService } from './lib/sermon-analysis';
import { parseAnalysisRequest } from './lib/analysis-request';
import { DEFAULT_SUMMARY_SIZE, isSummarySize } from '../shared/summary-size';
import { summariseSermon, summaryErrorMessage, MAX_TRANSCRIPT_CHARS } from './lib/sermon-summary';
import { fetchSongLyrics, AllSongsError } from './lib/allsongs';
import { applyLearnedCorrections } from './lib/asr-corrections';
import { getInputVolume, setInputVolume, isValidInputVolume } from './lib/mac-input-volume';
import { isOperatorRequest, isLoopbackAddress } from './lib/loopback';
import { planRestart, startRestart, refuseStop, hasRestartHeader } from './lib/restart-server';
import { getGlossaryStatus, reloadGlossary } from './lib/glossary-store';
import { isSafeGlossaryName } from './lib/glossary-file';
import { archiveEnabled, archiveForced, getCurrentArchiveDir, releaseArchiveDir } from './lib/chunk-transcription';
import { appendToArchive, logTranslation, saveTranscriptSnapshot } from './lib/session-archive';
import { join as joinPath } from 'path';
import fs from 'fs';
import os from 'os';
import ffmpeg from 'fluent-ffmpeg';

const upload = multer({
  dest: '/tmp/uploads/',
  limits: { fileSize: 25 * 1024 * 1024 },
});

const VALID_TRANSLATION_PROVIDERS = new Set(['openai', 'claude', 'ollama', 'none']);
type TranslationProvider = 'openai' | 'claude' | 'ollama' | 'none';

// Simple per-IP rate limiter: 60 requests per minute on translation endpoints.
interface RateBucket { count: number; resetAt: number }
const rateBuckets = new Map<string, RateBucket>();
const RATE_LIMIT = 60;
const RATE_WINDOW_MS = 60_000;

function rateLimiter(req: Request, res: Response, next: NextFunction): void {
  // The operator's own machine is not what this limiter is for (it protects the LAN-reachable endpoints); a Refresh
  // of many rows plus the summary must never be refused by the app itself.
  if (isLoopbackAddress(req.socket.remoteAddress)) return next();
  const ip = (req.headers['x-forwarded-for'] as string | undefined)?.split(',')[0].trim()
    ?? req.socket.remoteAddress
    ?? 'unknown';
  const now = Date.now();
  const bucket = rateBuckets.get(ip);

  if (!bucket || now >= bucket.resetAt) {
    rateBuckets.set(ip, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return next();
  }

  bucket.count++;
  if (bucket.count > RATE_LIMIT) {
    console.warn(`[rate-limit] CTT.AY's own limiter refused ${req.method} ${req.path} from ${ip} (${bucket.count} requests this minute)`);
    res.status(429).json({ error: `CTT.AY's own limit: more than ${RATE_LIMIT} requests a minute from this device. Wait a minute.` });
    return;
  }
  next();
}

// Route translation/correction to the appropriate provider.
// Falls back to OpenAI if no provider is specified.
async function runCorrectAndTranslate(
  text: string,
  targetLanguage: string,
  detectSpeakers: boolean,
  provider: TranslationProvider,
  openaiApiKey?: string,
  anthropicApiKey?: string,
  glossary?: string,
  sermonContext?: string,
  ollamaModel?: string,
  ollamaBaseUrl?: string,
): Promise<{ correctedText: string; translatedText: string }> {
  if (provider === 'claude') {
    return correctAndTranslateWithClaude(text, targetLanguage, detectSpeakers, anthropicApiKey || '', glossary, sermonContext);
  }
  if (provider === 'ollama') {
    return correctAndTranslateWithOllama(text, targetLanguage, detectSpeakers, ollamaModel || DEFAULT_OLLAMA_MODEL, ollamaBaseUrl || DEFAULT_OLLAMA_BASE_URL, glossary, sermonContext);
  }
  if (provider === 'none') {
    return { correctedText: text, translatedText: '' };
  }
  return correctAndTranslateText(text, targetLanguage, detectSpeakers, openaiApiKey, glossary, sermonContext);
}

async function runRetroactiveCorrection(
  accumulatedText: string,
  targetLanguage: string,
  detectSpeakers: boolean,
  provider: TranslationProvider,
  openaiApiKey?: string,
  anthropicApiKey?: string,
  glossary?: string,
  sermonContext?: string,
  ollamaModel?: string,
  ollamaBaseUrl?: string,
): Promise<{ correctedText: string; translatedText: string }> {
  if (provider === 'claude') {
    return retroactiveCorrectionWithClaude(accumulatedText, targetLanguage, detectSpeakers, anthropicApiKey || '', glossary, sermonContext);
  }
  if (provider === 'ollama') {
    return retroactiveCorrectionWithOllama(accumulatedText, targetLanguage, detectSpeakers, ollamaModel || DEFAULT_OLLAMA_MODEL, ollamaBaseUrl || DEFAULT_OLLAMA_BASE_URL, glossary, sermonContext);
  }
  if (provider === 'none') {
    return { correctedText: accumulatedText, translatedText: '' };
  }
  return retroactiveCorrection(accumulatedText, targetLanguage, detectSpeakers, openaiApiKey, glossary, sermonContext);
}

// SSRF guard shared by every route that accepts a client-supplied
// ollamaBaseUrl — see ollama.ts's isValidOllamaBaseUrl for why this must be
// restricted to loopback. Absent/empty is fine (the callee falls back to the
// default); present-and-invalid is a 400, never silently ignored or passed
// through to a server-side HTTP client.
function isBadOllamaBaseUrl(value: unknown): boolean {
  return typeof value === 'string' && value.trim() !== '' && !isValidOllamaBaseUrl(value);
}

function parseProvider(value: unknown): TranslationProvider | null {
  if (typeof value === 'string' && VALID_TRANSLATION_PROVIDERS.has(value)) {
    return value as TranslationProvider;
  }
  return null;
}

// Sermon mode never accepts 'none' — a correction/translation call is always
// required (see client/src/hooks/useSettings.ts's SermonTranslationProvider).
const VALID_SERMON_TRANSLATION_PROVIDERS = new Set(['openai', 'claude', 'ollama']);
const VALID_BIBLE_VERSIONS = new Set(['KJV', 'ESV', 'LSB', 'NASB', 'NKJV']);
// null = absent (caller should fall back to the server default selection);
// 'invalid' = present but structurally unsafe — the caller must 400. Kept
// separate from throwing so a malicious/malformed name never even reaches
// isSafeGlossaryName's fs-touching sibling resolveGlossaryPath().
function parseGlossaryName(value: unknown, kind: 'csv' | 'md'): string | null | 'invalid' {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !isSafeGlossaryName(value, kind)) return 'invalid';
  return value;
}

export async function registerRoutes(app: Express): Promise<Server> {
  appVersion(); // read now: the folder may be updated while this server keeps running
  startUsageFlush(); // model usage per service -> the stats database, once a minute (usage-meter.ts, stats-service.ts)

  // Legacy file-upload transcription endpoint (used by tests / direct API consumers)
  app.post('/api/transcribe', upload.single('audio'), async (req, res) => {
    let webmFilePath: string | null = null;
    let mp3FilePath: string | null = null;

    try {
      if (!req.file) {
        return res.status(400).json({ error: 'No audio file provided' });
      }

      const sourceLanguage = req.body.sourceLanguage || 'en';
      const targetLanguage = req.body.targetLanguage || 'en';
      const detectSpeakers = req.body.detectSpeakers === 'true';
      const provider = parseProvider(req.body.translationProvider) ?? 'openai';
      const openaiApiKey = req.body.openaiApiKey || undefined;
      const anthropicApiKey = req.body.anthropicApiKey || undefined;
      const previousTranscript = typeof req.body.previousTranscript === 'string' ? req.body.previousTranscript : undefined;
      // Optional: route transcription to the local MLX engine instead of OpenAI Whisper.
      // Used by the WER benchmark harness to compare engines on the same fixtures.
      const engine = req.body.engine === 'mlx' ? 'mlx' : 'openai';

      // Keep the original extension so ffmpeg can auto-detect the format.
      const originalExt = req.file.originalname.match(/\.[^.]+$/)?.[0]?.toLowerCase() ?? '.bin';
      const safeExt = /^\.[a-z0-9]{1,6}$/.test(originalExt) ? originalExt : '.bin';
      webmFilePath = req.file.path + safeExt;
      mp3FilePath = req.file.path + '.mp3';

      fs.renameSync(req.file.path, webmFilePath);

      const fileStats = fs.statSync(webmFilePath);
      if (fileStats.size === 0) throw new Error('Audio file is empty');

      await new Promise<void>((resolve, reject) => {
        ffmpeg(webmFilePath!)
          .inputOptions([
            '-err_detect', 'ignore_err',
            '-fflags', '+genpts+igndts+ignidx+discardcorrupt',
            '-analyzeduration', '0',
            '-probesize', '32',
            '-max_error_rate', '1.0',
          ])
          .toFormat('mp3')
          .audioCodec('libmp3lame')
          .audioBitrate('128k')
          .audioChannels(1)
          .audioFrequency(16000)
          .outputOptions(['-write_xing', '0', '-id3v2_version', '0'])
          .on('end', () => resolve())
          .on('error', (err, _stdout, stderr) => {
            console.error('FFmpeg error:', err.message, stderr);
            reject(new Error(`Audio conversion failed: ${err.message}`));
          })
          .save(mp3FilePath!);
      });

      const rawTranscript = engine === 'mlx'
        ? await transcribeWithMlx(mp3FilePath, sourceLanguage, previousTranscript)
        : await transcribeAudio(mp3FilePath, sourceLanguage, openaiApiKey, undefined, undefined, undefined, previousTranscript);

      // Whisper caption hallucination ("MUZIEK", "***", foreign-script
      // garbage) during silence/noise — see server/lib/asr-artifacts.ts.
      // This endpoint is a separate code path from the WebSocket chunk
      // pipeline (server/lib/chunk-transcription.ts) and shares none of its
      // filtering, so it needs its own check rather than inheriting one.
      const cleanedTranscript = isAsrArtifact(rawTranscript, sourceLanguage)
        ? ''
        : applyLearnedCorrections(stripAsrArtifacts(rawTranscript, sourceLanguage));
      const { correctedText, translatedText } = !cleanedTranscript
        ? { correctedText: '', translatedText: '' }
        : await runCorrectAndTranslate(
          cleanedTranscript, targetLanguage, detectSpeakers, provider, openaiApiKey, anthropicApiKey,
        );

      if (webmFilePath && fs.existsSync(webmFilePath)) fs.unlinkSync(webmFilePath);
      if (mp3FilePath && fs.existsSync(mp3FilePath)) fs.unlinkSync(mp3FilePath);

      res.json({ originalText: correctedText, translatedText });
    } catch (error) {
      console.error('Transcription error:', error);
      if (webmFilePath && fs.existsSync(webmFilePath)) fs.unlinkSync(webmFilePath);
      if (mp3FilePath && fs.existsSync(mp3FilePath)) fs.unlinkSync(mp3FilePath);
      if (req.file?.path && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
      res.status(500).json({
        error: 'Failed to transcribe audio',
        details: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  });

  // Text-only translation — used by browser SpeechRecognition mode, re-translation
  // and the "Improve" button. The three routes differ only in the name of the
  // text field, the provider call and the error wording.
  const textTranslationRoute = (
    textField: 'text' | 'originalText' | 'accumulatedText',
    run: typeof runCorrectAndTranslate,
    logLabel: string,
    failureMessage: string,
  ) => async (req: Request, res: Response) => {
    try {
      const { targetLanguage, detectSpeakers, translationProvider, openaiApiKey, anthropicApiKey, glossary, sermonContext, ollamaModel, ollamaBaseUrl } = req.body;
      const text = req.body[textField];

      if (!text) return res.status(400).json({ error: 'No text provided' });

      const provider = parseProvider(translationProvider);
      if (!provider) return res.status(400).json({ error: 'Invalid translationProvider' });
      if (isBadOllamaBaseUrl(ollamaBaseUrl)) return res.status(400).json({ error: 'Invalid ollamaBaseUrl' });

      const { correctedText, translatedText } = await run(
        text,
        targetLanguage || 'nl',
        detectSpeakers ?? false,
        provider,
        openaiApiKey || undefined,
        anthropicApiKey || undefined,
        glossary || undefined,
        sermonContext || undefined,
        ollamaModel || undefined,
        ollamaBaseUrl || undefined,
      );

      res.json({ correctedText, translatedText });
    } catch (error) {
      console.error(`${logLabel}:`, error);
      res.status(500).json({
        error: failureMessage,
        details: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  };

  app.post('/api/translate', rateLimiter,
    textTranslationRoute('text', runCorrectAndTranslate, 'Translation error', 'Failed to translate text'));
  app.post('/api/retranslate', rateLimiter,
    textTranslationRoute('originalText', runCorrectAndTranslate, 'Re-translation error', 'Failed to re-translate text'));
  app.post('/api/retroactive-correct', rateLimiter,
    textTranslationRoute('accumulatedText', runRetroactiveCorrection, 'Retroactive correction error', 'Failed to perform retroactive correction'));

  // Sermon mode: translate a batch of dirty segments in one request (see
  // client/src/hooks/useTranslationQueue.ts). Deliberately batched rather
  // than one call per segment — the rateLimiter below is shared with the
  // other translation endpoints, and a client-side fan-out of dozens of
  // dirty segments after a bulk edit would trip it immediately.
  app.post('/api/sermon/translate', rateLimiter, async (req, res) => {
    try {
      const {
        targetLanguage, translationProvider, model,
        openaiApiKey, anthropicApiKey, ollamaBaseUrl, ollamaModel,
        glossary, items, serviceContext, examples, backTranslationCheck, backTranslationThreshold,
        glossaryCsv, disambiguationPrompt, bibleVersion, deityCapitals, glossaryWarnings,
        scriptureEnabled, esvApiKey, scriptureFallback,
      } = req.body;

      if (typeof translationProvider !== 'string' || !VALID_SERMON_TRANSLATION_PROVIDERS.has(translationProvider)) {
        return res.status(400).json({ error: 'Invalid translationProvider — must be openai, claude, or ollama' });
      }
      if (isBadOllamaBaseUrl(ollamaBaseUrl)) {
        return res.status(400).json({ error: 'Invalid ollamaBaseUrl' });
      }
      const parsedItems = parseSermonItems(items);
      if (!parsedItems) {
        return res.status(400).json({
          error: 'Invalid items — expected a non-empty array of at most 100 { id, text, before?, after?, readingCandidate?, referenceHint? } objects',
        });
      }
      const parsedGlossaryCsv = parseGlossaryName(glossaryCsv, 'csv');
      if (parsedGlossaryCsv === 'invalid') {
        return res.status(400).json({ error: 'Invalid glossaryCsv — must be a plain filename ending in .csv' });
      }
      const parsedDisambiguationPrompt = parseGlossaryName(disambiguationPrompt, 'md');
      if (parsedDisambiguationPrompt === 'invalid') {
        return res.status(400).json({ error: 'Invalid disambiguationPrompt — must be a plain filename ending in .md' });
      }
      if (scriptureFallback !== undefined && scriptureFallback !== 'kjv' && scriptureFallback !== 'none') {
        return res.status(400).json({ error: 'Invalid scriptureFallback — must be "kjv" or "none"' });
      }

      // Aborts in-flight provider calls if the client disconnects (e.g. the
      // translator navigates away mid-Refresh) rather than leaking them.
      // Deliberately on `res`, not `req`: IncomingMessage is a Readable
      // stream with emitClose:true, so req's 'close' fires the instant
      // express.json() finishes reading the body — almost immediately,
      // long before the response is written — which aborted every single
      // call here. res only closes prematurely on a real client
      // disconnect; writableEnded guards against the normal post-response
      // 'close' that always follows a successful res.json() below.
      const controller = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) controller.abort();
      });

      const translated = await withUsage({ serviceId: cleanServiceId(req.body.serviceId), feature: 'translate' }, () => translateSegments(parsedItems.items, {
        targetLanguage: targetLanguage || 'en',
        translationProvider: translationProvider as SermonTranslationProvider,
        model: model || undefined,
        openaiApiKey: openaiApiKey || undefined,
        anthropicApiKey: anthropicApiKey || undefined,
        ollamaBaseUrl: ollamaBaseUrl || undefined,
        ollamaModel: ollamaModel || undefined,
        glossaryOverride: glossary || undefined,
        serviceContext: typeof serviceContext === 'string' ? serviceContext.slice(0, 8000) : undefined, // buildServiceContextBlock applies the real cap
        examples: parseCorrectionExamples(examples),
        backTranslationCheck: backTranslationCheck === true,
        backTranslationThreshold: typeof backTranslationThreshold === 'number' && backTranslationThreshold > 0 && backTranslationThreshold < 1 ? backTranslationThreshold : undefined,
        glossaryCsv: parsedGlossaryCsv || undefined,
        disambiguationPrompt: parsedDisambiguationPrompt || undefined,
        bibleVersion: VALID_BIBLE_VERSIONS.has(bibleVersion) ? bibleVersion : undefined,
        deityCapitals: deityCapitals === true,
        glossaryWarningsEnabled: glossaryWarnings !== false,
        scriptureEnabled: scriptureEnabled !== false,
        esvApiKey: esvApiKey || undefined,
        scriptureFallback: scriptureFallback === 'none' ? 'none' : 'kjv',
        signal: controller.signal,
      }, { log: logTranslation }));

      // One line per request, so data/launcher.log answers "how many sentences did it try, and what came back".
      const failed = translated.filter(r => r.status === 'error');
      console.log(`[sermon/translate] ${translationProvider}${model ? `:${model}` : ''} — ${translated.length} rows, ${translated.length - failed.length} ok, ${failed.length} failed${failed[0] && failed[0].status === 'error' ? ` (${failed[0].error})` : ''}`);

      // A blank cell fails alone instead of taking the whole batch down with a 400.
      const blank: TranslateItemResult[] = parsedItems.blankIds.map(id => ({ id, status: 'error', error: 'Nothing to translate — the source text is empty' }));
      res.json({ results: [...translated, ...blank] });
    } catch (error) {
      console.error('Sermon translate error:', error);
      res.status(500).json({
        error: 'Failed to translate sermon segments',
        details: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  });

  // Glossary status/reload — both use the same response shape. A missing or
  // corrupt glossary is a normal 200 with loaded:false, NOT a 400/500: the
  // app must keep working (translating without a glossary) rather than
  // treat an absent file as an error. 400 is reserved for a structurally
  // unsafe filename, which is rejected before any filesystem access.
  app.get('/api/sermon/glossary/status', rateLimiter, (req, res) => {
    try {
      const csv = parseGlossaryName(req.query.csv, 'csv');
      if (csv === 'invalid') return res.status(400).json({ error: 'Invalid csv — must be a plain filename ending in .csv' });
      const prompt = parseGlossaryName(req.query.prompt, 'md');
      if (prompt === 'invalid') return res.status(400).json({ error: 'Invalid prompt — must be a plain filename ending in .md' });

      // GlossaryDiagnostics only ever carries basenames (see glossary-store.ts),
      // never resolved/absolute paths, so this is safe to return unconditionally.
      res.json(getGlossaryStatus({ csv: csv || undefined, prompt: prompt || undefined }));
    } catch (error) {
      console.error('Sermon glossary status error:', error);
      res.status(500).json({ error: 'Failed to read glossary status', details: error instanceof Error ? error.message : 'Unknown error' });
    }
  });

  // Operator-only: appends one term to the selected glossary CSV and/or the
  // ASR corrections file (server/lib/glossary-add.ts). Loopback-only like the
  // mic-volume endpoints — it writes into GLOSSARY_DIR, so another device on
  // the LAN must not be able to reach it (unless ALLOW_REMOTE_OPERATOR=true).
  app.post('/api/sermon/glossary/add', rateLimiter, async (req, res) => {
    if (!isOperatorRequest(req.socket.remoteAddress)) {
      return res.status(403).json({ error: 'Only available from the operator machine' });
    }
    const { csv, heard, dutch, english, category, force } = req.body ?? {};
    const parsedCsv = parseGlossaryName(csv, 'csv');
    if (parsedCsv === 'invalid' || parsedCsv === null) {
      return res.status(400).json({ error: 'Invalid csv — must be a plain filename ending in .csv' });
    }
    const result = addToGlossary({
      csv: parsedCsv,
      heard: typeof heard === 'string' ? heard : undefined,
      dutch: typeof dutch === 'string' ? dutch : '',
      english: typeof english === 'string' ? english : undefined,
      category: typeof category === 'string' ? category : undefined,
      force: force === true,
    });
    if (!result.ok) {
      return res.status(result.status).json({ error: result.error, existingEnglish: result.existingEnglish });
    }
    // The row is saved; now an AI draft of its Hindi/Tamil/Chinese terms (marked ai-draft in the CSV). A failure
    // here never fails the add — the answer says so and Settings → Glossary can review/retry later.
    let languageTerms: Record<string, string> | undefined;
    let languageDraftError: string | undefined;
    if (result.row) {
      const draft = await draftForNewRow(parsedCsv, result.row);
      if (Object.keys(draft.terms).length > 0) languageTerms = draft.terms;
      if (!draft.ok) languageDraftError = draft.error;
    }
    reloadGlossary({ csv: parsedCsv });
    res.json({ ok: true, glossaryRowAdded: result.glossaryRowAdded, correctionAdded: result.correctionAdded, languageTerms, languageDraftError });
  });

  // Settings → Glossary → "Review AI-drafted terms". Loopback-only and needs the custom header (see RESTART_HEADER).
  // /review only PROPOSES (nothing is written); /review/apply writes what the operator accepted.
  const glossaryReviewGuard = (req: express.Request, res: express.Response): string | null => {
    if (!isOperatorRequest(req.socket.remoteAddress)) {
      res.status(403).json({ error: 'Only available from the operator machine' });
      return null;
    }
    if (!hasRestartHeader(req.headers)) {
      res.status(403).json({ error: 'Missing header' });
      return null;
    }
    const csv = parseGlossaryName(req.body?.csv, 'csv');
    if (csv === 'invalid' || csv === null) {
      res.status(400).json({ error: 'Invalid csv — must be a plain filename ending in .csv' });
      return null;
    }
    return csv;
  };

  app.post('/api/sermon/glossary/review/count', rateLimiter, (req, res) => {
    const csv = glossaryReviewGuard(req, res);
    if (!csv) return;
    try {
      res.json({ drafts: countDrafts(csv), perRun: REVIEW_MAX_ROWS, model: REVIEW_MODEL });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Could not read the glossary' });
    }
  });

  app.post('/api/sermon/glossary/review', rateLimiter, async (req, res) => {
    const csv = glossaryReviewGuard(req, res);
    if (!csv) return;
    try {
      res.json(await reviewDrafts(csv));
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Review failed' });
    }
  });

  app.post('/api/sermon/glossary/review/apply', rateLimiter, (req, res) => {
    const csv = glossaryReviewGuard(req, res);
    if (!csv) return;
    const { mtimeMs, decisions } = req.body ?? {};
    if (typeof mtimeMs !== 'number' || !Array.isArray(decisions) || decisions.length > REVIEW_MAX_ROWS) {
      return res.status(400).json({ error: 'Invalid review result' });
    }
    const clean: ReviewDecision[] = [];
    for (const d of decisions) {
      if (!d || typeof d.nl !== 'string' || typeof d.en !== 'string' || typeof d.category !== 'string') {
        return res.status(400).json({ error: 'Invalid review result' });
      }
      const accept: ReviewDecision['accept'] = {};
      for (const [lang, term] of Object.entries(d.accept ?? {})) {
        if (isExtraListenerLang(lang) && typeof term === 'string') accept[lang] = term;
      }
      clean.push({ nl: d.nl, en: d.en, category: d.category, accept });
    }
    try {
      const result = applyReview(csv, mtimeMs, clean);
      reloadGlossary({ csv });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(409).json({ error: err instanceof Error ? err.message : 'Could not save the review' });
    }
  });

  // Operator-only: one song's lyrics from AllSongs (server/lib/allsongs.ts) for sermon mode's
  // "Add lyrics". Only the song id is taken from the pasted link; the host is ALLSONGS_URL.
  app.get('/api/lyrics', rateLimiter, async (req, res) => {
    if (!isOperatorRequest(req.socket.remoteAddress)) {
      return res.status(403).json({ error: 'Only available from the operator machine' });
    }
    const url = typeof req.query.url === 'string' ? req.query.url : '';
    try {
      res.json(await fetchSongLyrics(url));
    } catch (err) {
      if (err instanceof AllSongsError) return res.status(err.status).json({ error: err.message });
      console.error('[lyrics] failed:', err);
      res.status(500).json({ error: 'Could not load the song' });
    }
  });

  // Operator-only: the English of the service as markdown (server/lib/transcript-file.ts), written each
  // time recording stops and on later edits (client/src/hooks/useTranscriptSave.ts). text/plain because
  // the body is the markdown itself; the client names only its session id, never a path.
  app.post('/api/sermon/transcript-md', express.text({ type: '*/*', limit: '5mb' }), async (req, res) => {
    if (!isOperatorRequest(req.socket.remoteAddress)) {
      return res.status(403).json({ error: 'Only available from the operator machine' });
    }
    const session = req.query.session;
    if (!isValidSessionId(session)) return res.status(400).json({ error: 'invalid session' });
    if (typeof req.body !== 'string' || !req.body.trim()) return res.status(400).json({ error: 'empty body' });
    try {
      const file = await saveTranscript(session, req.body);
      res.json({ ok: true, file });
    } catch (err) {
      console.error('[transcript-md] save failed:', err);
      res.status(500).json({ error: 'write failed' });
    }
  });

  // Operator-only: the saved transcripts, and a sermon summary of one (or of a service split over a few),
  // written beside the first as <name>-summary[-small|-large].md — sermon mode's "Summary" button, see
  // server/lib/sermon-summary.ts. The client names files, never paths.
  app.get('/api/sermon/transcripts', rateLimiter, async (req, res) => {
    if (!isOperatorRequest(req.socket.remoteAddress)) {
      return res.status(403).json({ error: 'Only available from the operator machine' });
    }
    try {
      res.json({ transcripts: await listTranscripts() });
    } catch (err) {
      console.error('[summary] list failed:', err);
      res.status(500).json({ error: 'Could not read the transcripts' });
    }
  });

  // Operator-only statistics: the numbers of one service (model cost, durations, words, tags) and "Analyse service",
  // which finds the sermon in the page's rows and stores the raw record in the stats database (stats-db.ts).
  app.get('/api/sermon/stats', rateLimiter, (req, res) => {
    if (!isOperatorRequest(req.socket.remoteAddress)) return res.status(403).json({ error: 'Only available on the operator\'s machine' });
    const id = cleanServiceId(req.query.session);
    if (id === 'unattributed') return res.status(400).json({ error: 'Invalid session id' });
    try {
      res.json(statsFor(id));
    } catch (err) {
      console.error('[stats] read failed:', err);
      res.status(500).json({ error: 'Could not read the statistics' });
    }
  });

  // The list of records, deleting one, the operator's note, and what the page measured (saved on Stop). Another web
  // page cannot send PUT or DELETE here (a CORS preflight this server never grants); it could send a form POST, so
  // the POST also asks for the custom header the Restart button uses.
  const statsRoute = (handler: (req: Request, res: Response, db: StatsDb) => void) => (req: Request, res: Response) => {
    if (!isOperatorRequest(req.socket.remoteAddress)) return res.status(403).json({ error: 'Only available on the operator\'s machine' });
    const db = getStatsDb();
    if (!db) return res.status(503).json({ error: 'The statistics database is not available (it needs Node 22.13 or newer).' });
    try {
      handler(req, res, db);
    } catch (err) {
      console.error('[stats] request failed:', err);
      res.status(500).json({ error: 'The statistics could not be read or written' });
    }
  };
  const recordId = (value: unknown, res: Response): string | null => {
    const id = cleanServiceId(value);
    if (id !== 'unattributed') return id;
    res.status(400).json({ error: 'Invalid session id' });
    return null;
  };

  app.get('/api/sermon/services', rateLimiter, statsRoute((_req, res, db) => {
    res.json({ services: db.listServices() });
  }));

  app.delete('/api/sermon/services/:id', rateLimiter, statsRoute((req, res, db) => {
    const id = recordId(req.params.id, res);
    if (!id) return;
    db.deleteService(id);
    res.json({ ok: true });
  }));

  app.put('/api/sermon/services/:id/note', rateLimiter, statsRoute((req, res, db) => {
    const id = recordId(req.params.id, res);
    if (!id) return;
    if (typeof req.body?.note !== 'string') return void res.status(400).json({ error: 'Invalid note' });
    db.undelete(id);
    db.updateService(id, { note: req.body.note.replace(/\s+/g, ' ').trim().slice(0, 300) });
    res.json({ ok: true });
  }));

  app.put('/api/sermon/services/:id/not-sermon', rateLimiter, statsRoute((req, res, db) => {
    const id = recordId(req.params.id, res);
    if (!id) return;
    const notSermon = req.body?.notSermon;
    if (typeof notSermon !== 'boolean') return void res.status(400).json({ error: 'Invalid value' });
    db.undelete(id);
    db.updateService(id, { notSermon });
    res.json({ ok: true });
  }));

  app.post('/api/sermon/service-record', rateLimiter, statsRoute((req, res, db) => {
    if (!hasRestartHeader(req.headers)) return void res.status(403).json({ error: 'Missing request header' });
    const id = recordId(req.body?.sessionId, res);
    if (!id) return;
    const record = parseServiceRecord(req.body);
    if (!record) return void res.status(400).json({ error: 'Invalid record' });
    saveMeasured(id, record, db);
    res.json({ ok: true });
  }));

  app.post('/api/sermon/analyse', rateLimiter, async (req, res) => {
    if (!isOperatorRequest(req.socket.remoteAddress)) return res.status(403).json({ error: 'Only available on the operator\'s machine' });
    const body = req.body ?? {};
    const serviceId = cleanServiceId(body.sessionId);
    if (serviceId === 'unattributed') return res.status(400).json({ error: 'Invalid session id' });
    const provider = body.translationProvider;
    if (typeof provider !== 'string' || !VALID_SERMON_TRANSLATION_PROVIDERS.has(provider)) {
      return res.status(400).json({ error: 'Invalid translationProvider — must be openai, claude, or ollama' });
    }
    if (isBadOllamaBaseUrl(body.ollamaBaseUrl)) return res.status(400).json({ error: 'Invalid ollamaBaseUrl' });
    const input = parseAnalysisRequest(body);
    if (!input) return res.status(400).json({ error: 'Invalid rows — expected a non-empty array of at most 5000 rows' });
    const db = getStatsDb();
    if (!db) return res.status(503).json({ error: 'The statistics database is not available (it needs Node 22.13 or newer).' });

    const controller = new AbortController();
    res.on('close', () => { if (!res.writableEnded) controller.abort(); });
    const modelOptions = {
      provider: provider as SermonTranslationProvider,
      model: typeof body.model === 'string' ? body.model || undefined : undefined,
      openaiApiKey: body.openaiApiKey || undefined,
      anthropicApiKey: body.anthropicApiKey || undefined,
      ollamaBaseUrl: body.ollamaBaseUrl || undefined,
      ollamaModel: body.ollamaModel || undefined,
    };
    try {
      const result = await withUsage({ serviceId, feature: 'analysis' }, () => analyseService(input.analysis, modelOptions, controller.signal));
      if (controller.signal.aborted) return;
      res.json(saveAnalysis(serviceId, result, {
        serviceDate: input.serviceDate, title: input.title, passages: input.passages,
        recordingSeconds: input.analysis.recordingSeconds, provider, model: modelOptions.model || '',
      }, db));
    } catch (err) {
      if (controller.signal.aborted) return;
      console.error('[analyse] failed:', err);
      res.status(502).json({ error: summaryErrorMessage(err, provider === 'claude' ? 'claude' : provider === 'ollama' ? 'ollama' : 'openai') });
    }
  });

  app.get('/api/sermon/summary', rateLimiter, async (req, res) => {
    if (!isOperatorRequest(req.socket.remoteAddress)) {
      return res.status(403).json({ error: 'Only available from the operator machine' });
    }
    const name = req.query.file;
    if (!isTranscriptName(name)) return res.status(400).json({ error: 'invalid file' });
    const size = req.query.size ?? DEFAULT_SUMMARY_SIZE;
    if (!isSummarySize(size)) return res.status(400).json({ error: 'invalid size' });
    try {
      const found = await readSummary(name, size);
      if (!found) return res.status(404).json({ error: 'No summary yet' });
      res.json(found);
    } catch (err) {
      console.error('[summary] read failed:', err);
      res.status(500).json({ error: 'Could not read the summary' });
    }
  });

  app.post('/api/sermon/summary', rateLimiter, async (req, res) => {
    if (!isOperatorRequest(req.socket.remoteAddress)) {
      return res.status(403).json({ error: 'Only available from the operator machine' });
    }
    const { files, overwrite, translationProvider, model, openaiApiKey, anthropicApiKey, ollamaBaseUrl, ollamaModel } = req.body ?? {};
    if (!Array.isArray(files) || files.length < 1 || files.length > 6 || !files.every(isTranscriptName)) {
      return res.status(400).json({ error: 'Choose between 1 and 6 transcripts' });
    }
    if (typeof translationProvider !== 'string' || !VALID_SERMON_TRANSLATION_PROVIDERS.has(translationProvider)) {
      return res.status(400).json({ error: 'Invalid translationProvider — must be openai, claude, or ollama' });
    }
    if (isBadOllamaBaseUrl(ollamaBaseUrl)) return res.status(400).json({ error: 'Invalid ollamaBaseUrl' });
    const size = req.body.size ?? DEFAULT_SUMMARY_SIZE;
    if (!isSummarySize(size)) return res.status(400).json({ error: 'Invalid size — must be small, medium, or large' });

    // On `res`, not `req` — see /api/sermon/translate.
    const controller = new AbortController();
    res.on('close', () => { if (!res.writableEnded) controller.abort(); });

    const names = Array.from(new Set<string>(files)).sort(); // time order
    try {
      // Asked before the model call, so an existing summary costs nothing.
      if (overwrite !== true && await readSummary(names[0], size)) {
        return res.status(409).json({ error: 'A summary already exists' });
      }
      const parts: Array<{ name: string; text: string }> = [];
      for (const name of names) {
        const text = await readTranscript(name);
        if (text === null) return res.status(404).json({ error: `${name} no longer exists` });
        parts.push({ name, text });
      }
      if (parts.reduce((n, p) => n + p.text.length, 0) > MAX_TRANSCRIPT_CHARS) {
        return res.status(400).json({ error: 'These transcripts are too long to summarise in one go' });
      }
      const summary = await withUsage({ serviceId: cleanServiceId(req.body.serviceId), feature: 'summary' }, () => summariseSermon(parts, {
        provider: translationProvider as SermonTranslationProvider,
        model: typeof model === 'string' ? model || undefined : undefined,
        openaiApiKey: openaiApiKey || undefined,
        anthropicApiKey: anthropicApiKey || undefined,
        ollamaBaseUrl: ollamaBaseUrl || undefined,
        ollamaModel: ollamaModel || undefined,
      }, controller.signal, size));
      if (controller.signal.aborted) return; // cancelled: write nothing
      const file = await saveSummary(names[0], summary, overwrite === true, size);
      res.json({ file, summary });
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof SummaryExistsError) return res.status(409).json({ error: err.message });
      console.error('[summary] failed:', err);
      res.status(502).json({ error: summaryErrorMessage(err, translationProvider === 'claude' ? 'claude' : translationProvider === 'ollama' ? 'ollama' : 'openai') });
    }
  });

  // macOS system input volume (see server/lib/mac-input-volume.ts). Operator
  // machine only: it changes the Mac's actual microphone gain.
  app.get('/api/mac/input-volume', async (req, res) => {
    if (!isOperatorRequest(req.socket.remoteAddress)) {
      return res.status(403).json({ error: 'Only available from the operator machine' });
    }
    res.json(await getInputVolume());
  });

  app.put('/api/mac/input-volume', rateLimiter, async (req, res) => {
    if (!isOperatorRequest(req.socket.remoteAddress)) {
      return res.status(403).json({ error: 'Only available from the operator machine' });
    }
    const volume = req.body?.volume;
    if (!isValidInputVolume(volume)) {
      return res.status(400).json({ error: 'volume must be an integer from 0 to 100' });
    }
    res.json(await setInputVolume(volume));
  });

  // Restart (Settings → Advanced → Server). Operator machine only; see server/lib/restart-server.ts.
  // Answers first, then hands over to a fresh server and exits so the port is free for it.
  app.post('/api/restart', rateLimiter, (req, res) => {
    if (!isOperatorRequest(req.socket.remoteAddress)) {
      return res.status(403).json({ error: 'Only available from the operator machine' });
    }
    // Loopback is not enough: any page open in the operator's own browser can reach localhost. See RESTART_HEADER.
    if (!hasRestartHeader(req.headers)) {
      return res.status(403).json({ error: 'Missing restart header' });
    }
    const plan = planRestart({ nodeEnv: process.env.NODE_ENV, port: req.socket.localPort ?? 0, cwd: process.cwd() });
    if (!plan.ok) return res.status(plan.status).json({ error: plan.error });
    res.json({ ok: true });
    res.once('finish', () => {
      startRestart(plan, process.cwd());
      setTimeout(() => process.exit(0), 150);
    });
  });

  // Stop (same page). Same guards as restart; nothing starts a new server, the CTT.AY app does that.
  app.post('/api/stop', rateLimiter, (req, res) => {
    if (!isOperatorRequest(req.socket.remoteAddress)) {
      return res.status(403).json({ error: 'Only available from the operator machine' });
    }
    if (!hasRestartHeader(req.headers)) {
      return res.status(403).json({ error: 'Missing restart header' });
    }
    const refusal = refuseStop(process.env.NODE_ENV);
    if (refusal) return res.status(refusal.status).json({ error: refusal.error });
    res.json({ ok: true });
    res.once('finish', () => {
      shutdownMlxWorker();
      // "Force stop": for a server that was asked to stop and is still there. SIGKILL cannot be held up.
      setTimeout(() => (req.body?.force === true ? process.kill(process.pid, 'SIGKILL') : process.exit(0)), 150);
    });
  });

  app.post('/api/sermon/glossary/reload', rateLimiter, (req, res) => {
    try {
      const { csv, prompt } = req.body ?? {};
      const parsedCsv = parseGlossaryName(csv, 'csv');
      if (parsedCsv === 'invalid') return res.status(400).json({ error: 'Invalid csv — must be a plain filename ending in .csv' });
      const parsedPrompt = parseGlossaryName(prompt, 'md');
      if (parsedPrompt === 'invalid') return res.status(400).json({ error: 'Invalid prompt — must be a plain filename ending in .md' });

      const selection = { csv: parsedCsv || undefined, prompt: parsedPrompt || undefined };
      reloadGlossary(selection);
      res.json(getGlossaryStatus(selection));
    } catch (error) {
      console.error('Sermon glossary reload error:', error);
      res.status(500).json({ error: 'Failed to reload glossary', details: error instanceof Error ? error.message : 'Unknown error' });
    }
  });

  app.post('/api/export-format', async (req, res) => {
    try {
      const { originalText, translatedText, targetLanguage, exportType, fileFormat, openaiApiKey } = req.body;

      if (!originalText && !translatedText) {
        return res.status(400).json({ error: 'No text provided' });
      }

      const formattedContent = await formatForExport(
        originalText || '',
        translatedText || '',
        targetLanguage,
        exportType,
        fileFormat,
        openaiApiKey || undefined,
      );

      res.json({ formattedContent });
    } catch (error) {
      console.error('Export formatting error:', error);
      res.status(500).json({
        error: 'Failed to format export',
        details: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  });

  // Session archive (see server/lib/chunk-transcription.ts). The sermon page
  // asks whether it is on, then posts its on-screen segments so a transcript gap can be traced
  // to the stage that lost it. text/plain because the global JSON parser caps bodies at 100 KB,
  // which a whole sermon's segments exceed.
  // "Is the server still there?" for Stop and Restart (client/src/lib/server-control.ts).
  app.get('/api/alive', (req, res) => {
    res.json({ n: typeof req.query.n === 'string' ? req.query.n.slice(0, 64) : '' });
  });

  app.get('/api/asr-debug/status', (req, res) => {
    // The folder path is the operator's business; the rest tells a page whether it may post.
    const dir = isOperatorRequest(req.socket.remoteAddress) ? getCurrentArchiveDir() : null;
    res.json({ enabled: archiveEnabled(), dir, forced: archiveForced() });
  });

  // "Save recording" switched off between recordings: later translations and edits must not land in the last folder.
  app.post('/api/asr-debug/close', (req, res) => {
    if (!isOperatorRequest(req.socket.remoteAddress)) return res.status(403).json({ error: 'Only available to the operator' });
    releaseArchiveDir();
    res.json({ enabled: archiveEnabled() });
  });

  app.post('/api/asr-debug/transcript', express.text({ type: '*/*', limit: '20mb' }), async (req, res) => {
    if (!isOperatorRequest(req.socket.remoteAddress)) return res.status(403).json({ error: 'Only available to the operator' });
    const dir = getCurrentArchiveDir();
    if (!archiveEnabled() || !dir) return res.status(404).json({ error: 'archive not active' });
    if (typeof req.body !== 'string' || !req.body) return res.status(400).json({ error: 'empty body' });
    try {
      const result = await saveTranscriptSnapshot(dir, req.body);
      if (result === 'invalid') return res.status(400).json({ error: 'not a transcript snapshot' });
      if (result === 'other-page') return res.status(409).json({ error: 'this folder holds another page\'s transcript' });
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'write failed' });
    }
  });

  // Session archive extras: the page batches the operator's edits and its own errors and posts
  // them as JSON lines. Each line is parsed and re-serialised so the .jsonl files stay well-formed;
  // text/plain for the same reason as /transcript above. Operator-only, like the other writers.
  const archiveLines = (fileName: string) => [
    express.text({ type: '*/*', limit: '2mb' }),
    (req: Request, res: Response) => {
      if (!isOperatorRequest(req.socket.remoteAddress)) return res.status(403).json({ error: 'Only available to the operator' });
      if (!archiveEnabled() || !getCurrentArchiveDir()) return res.status(404).json({ error: 'archive not active' });
      if (typeof req.body !== 'string' || !req.body) return res.status(400).json({ error: 'empty body' });
      const lines: string[] = [];
      for (const line of req.body.split('\n')) {
        if (!line.trim()) continue;
        try { lines.push(JSON.stringify(JSON.parse(line))); } catch { /* drop a malformed line */ }
      }
      if (lines.length) appendToArchive(fileName, lines.join('\n') + '\n');
      res.json({ ok: true, lines: lines.length });
    },
  ];
  app.post('/api/asr-debug/edit-log', ...archiveLines('edits.jsonl'));
  app.post('/api/asr-debug/client-log', ...archiveLines('client-errors.jsonl'));

  // Listener mode (CLAUDE.md "Listener mode"): the address(es) the operator
  // reads out to the congregation, shown in SermonToolbar's "Luisteraars"
  // popover. The MBP's LAN IP changes with the network (home vs. church), so
  // this is looked up live rather than baked into a QR code or config value.
  // Not a secret — same non-auth posture as the rest of listener mode.
  app.get('/api/lan-address', (req, res) => {
    const port = process.env.PORT || '5001';
    const addresses: string[] = [];
    for (const iface of Object.values(os.networkInterfaces())) {
      for (const addr of iface ?? []) {
        if (addr.family === 'IPv4' && !addr.internal) addresses.push(addr.address);
      }
    }
    res.json({ addresses, port });
  });

  // Dev-only: expose server-side API keys so the browser can auto-fill them.
  // Returns 403 in production so keys are never leaked in deployed builds,
  // and also 403s any non-loopback caller even in development — a dev server
  // reachable from the LAN (e.g. listener-mode testing, see CLAUDE.md) must
  // not hand its API keys to anyone else on the network.
  app.get('/api/dev-config', (req, res) => {
    if (process.env.NODE_ENV !== 'development') {
      return res.status(403).json({ error: 'Not available in production' });
    }
    if (!isLoopbackAddress(req.socket.remoteAddress)) {
      return res.status(403).json({ error: 'Only available to local requests' });
    }
    res.json({
      openaiApiKey: process.env.OPENAI_API_KEY || '',
      anthropicApiKey: process.env.ANTHROPIC_API_KEY || '',
      esvApiKey: process.env.ESV_API_KEY || '',
    });
  });

  const httpServer = createServer(app);
  return httpServer;
}
