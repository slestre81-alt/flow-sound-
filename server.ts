import {targets,screen,nearMatch} from './src/shared/witcherPilot';
import AdmZip from 'adm-zip';
import fs from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';
import { GAME_THEMES, GAME_THEME_MAP } from './src/shared/themes';
import {
  CURATION_SCOPES,
  FLOW_PLAYBACK_PROFILES,
  SOUND_EVENTS,
  isValidSoundEventId,
} from './src/shared/taxonomy';
import { GAME_AUDIO_IDENTITY_PROFILES } from './src/shared/identityProfiles';
import { buildExternalResearchPrompt, extractJsonFromText } from './src/shared/neonProtocol';
import type {
  CurationScope,
  EventImportanceClass,
  ExternalSourceImportItem,
  GameCode,
  PortableThemeChoices,
  SoundCategory,
  SoundEventId,
  SourceAuthenticityClass,
  SourceOriginType,
  SourcePreference,
} from './src/shared/types';
import { ALL_V5_ADAPTERS, type CatalogAdapterId } from './src/server/catalogAdapters';
import { pipelineStore } from './src/server/pipelineStore';
import { buildManifestObject } from './src/server/zipPackager';

const VALID_CATALOG_ADAPTERS = new Set<CatalogAdapterId>(ALL_V5_ADAPTERS);

const PORT = Number(process.env.PORT)||3000;

function isValidGameCode(value: unknown): value is GameCode {
  return typeof value === 'string' && Object.hasOwn(GAME_THEME_MAP,value);
}

function isValidSourcePreference(value: unknown): value is SourcePreference {
  return value === 'original' || value === 'licensed' || value === 'both';
}

function isValidScope(value: unknown): value is CurationScope {
  return value === 'ESSENTIAL' || value === 'PREMIUM' || value === 'COMPLETE';
}

const ALLOWED_REPORT_FILES = new Set<string>([
  'GAME_AUDIO_SOURCE_REGISTRY.json',
  'GAME_AUDIO_IDENTITY_PROFILES.md',
  'SOURCE_AUTHENTICITY_REGISTER.json',
  'REFERENCE_MATCHING_REPORT.md',
  'SOUND_FAMILY_QUALITY_REPORT.md',
  'SOUND_PACK_MANIFEST_SCHEMA.json',
  'FLOW_AUDIO_INTEGRATION_SPEC.md',
  'SOUND_CURATOR_QA_REPORT.md',
]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 60 * 1024 * 1024, // 60 MB max per file
    files: 60,
  },
});

async function startServer() {
  await pipelineStore.init();

  const app = express();
  app.use(express.json({ limit: '25mb' }));

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  let busy=false;
  app.use('/api',(req,res,next)=>{
    if(req.method!=='GET'&&req.headers.origin&&!['http://'+req.headers.host,'https://'+req.headers.host].includes(req.headers.origin)){
      res.status(403).json({error:'İstek kaynağı geçersiz.'});return;
    }
    if(req.query.gameCode!==undefined&&!isValidGameCode(req.query.gameCode)){
      res.status(400).json({error:'Geçersiz oyun kodu'});return;
    }
    if(busy && req.method!=='GET' && req.path!=='/jobs/cancel'){
      res.status(409).json({error:'Paket hazırlanıyor. Lütfen bekle.'});return;
    }
    next();
  });
  app.post('/api/witcher3/review',async(req,res)=>{
    const input=req.body??{};
    const target=targets.find(t=>t.key===input.key);
    const state=pipelineStore.getState();
    if (state.activeJob?.status==='running'){
      res.status(409).json({error:'Tarama sürüyor. Tamamlanınca tekrar dene.'});return;
    }
    const ws=state.themes.witcher3;
    const cand=ws.candidates.find(c=>c.id===input.candidateId);
    if(!target||!cand||!isValidSoundEventId(target.eventId)||input.attested!==true||cand.sha256!==input.sha){
      res.status(400).json({error:'Kayıt veya onay geçersiz.'});return;
    }
    const consent = {
      manual: input.manual===true, distinct: input.distinct===true,
      moveFrom: typeof input.moveFrom==='string' ? input.moveFrom : '',
      replace: typeof input.replace==='string' ? input.replace : ''
    };
    const reason=screen(target,cand,ws.finals,ws.candidates,consent);
    if(reason||nearMatch(target,cand,ws.finals,ws.candidates)&&input.distinct!==true){
      res.status(409).json({error:reason||'Yakın sesleri karşılaştır ve tekrar onayla.'});return;
    }
    busy=true;
    try{
      const result=await pipelineStore.assignCandidateSliceToEvent('witcher3',cand.id,{
        eventId:target.eventId,variantIndex:target.variantIndex as 1|2|3,skipReels:true,
        endSec:cand.dsp.durationSec,pilotKey:target.key, consent,
      });
      res.json({asset:result.asset});
    }catch(error){res.status(400).json({error:error instanceof Error?error.message:'Atama başarısız.'});}
    finally{busy=false;}
  });

  app.post('/api/themes/:gameCode/complete',async(req,res)=>{
    const game=req.params.gameCode, scope=req.body?.scope;
    if(game==='witcher3'){res.status(409).json({error:'Witcher 3 pilotunda otomatik sentez kapalı.'});return;}
    if(!isValidGameCode(game)||!isValidScope(scope)){res.status(400).json({error:'Tema veya kapsam geçersiz.'});return;}
    busy=true;
    const warnings:string[]=[];
    try{
      let discovered=0,events=0,selected=0;
      let references:string[]=[];
      if(req.body?.research===true){
        try{
          const search=await pipelineStore.runResearch(game,'original',5);
          discovered=search.discoveredCount;
          const catalog=pipelineStore.getState().themes[game].discoveredEvents??[];
          references=catalog.filter(entry=>entry.tags?.includes('metadata_only')).map(entry=>entry.eventName);
          events=catalog.length-references.length;
          if(!discovered)warnings.push('Yeni ses bulunamadı. Kayıtlı kaynaklar ve yerel efektler kullanıldı.');
        }catch(e){
          if(e instanceof Error && /iptal/i.test(e.message))throw e;
          warnings.push('Kaynak taraması tamamlanamadı.');
        }
      }
      if(pipelineStore.getState().themes[game].candidates.length){
        const result=await pipelineStore.autoCurateTheme(game,{mode:'fill_empty',gameOnlyMode:true,skipReels:true,scope});
        selected=result.report.autoFilledCount;
        warnings.push(...result.failures);
      }
      const result=await pipelineStore.completeEffects(game,scope);
      res.json({...result,discovered,events,selected,warnings,references});
    }catch(err){res.status(500).json({error:err instanceof Error?err.message:'Paket oluşturulamadı'});}
    finally{busy=false;}
  });

  // 1. State, Theme Specs, Identity Profiles, & 35-Event Taxonomy
  app.get('/api/state', (_req, res) => {
    res.json({
      themesSpec: GAME_THEMES,
      identityProfiles: GAME_AUDIO_IDENTITY_PROFILES,
      soundEvents: SOUND_EVENTS,
      curationScopes: CURATION_SCOPES,
      playbackProfiles: FLOW_PLAYBACK_PROFILES,
      state: pipelineStore.getState(),
    });
  });

  // 1b. Identity Profiles & Taxonomy standalone endpoint
  app.get('/api/profiles', (_req, res) => {
    res.json({
      identityProfiles: GAME_AUDIO_IDENTITY_PROFILES,
      soundEvents: SOUND_EVENTS,
      curationScopes: CURATION_SCOPES,
      playbackProfiles: FLOW_PLAYBACK_PROFILES,
    });
  });

  // 1c. Priority Game Audio Source Registry
  app.get('/api/registry', (_req, res) => {
    res.json({
      registry: pipelineStore.getSourceRegistry(),
    });
  });

  app.post('/api/registry/verify/:gameCode', async (req, res) => {
    const { gameCode } = req.params;
    if (!isValidGameCode(gameCode)) {
      res.status(400).json({ error: 'Geçersiz oyun kodu.' });
      return;
    }
    try {
      const result = await pipelineStore.verifyThemeRegistry(gameCode);
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Kaynak defteri doğrulanamadı.',
      });
    }
  });

  // 1d. Set Active Curation Scope (ESSENTIAL / PREMIUM / COMPLETE)
  app.post('/api/workspace/:gameCode/scope', async (req, res) => {
    const { gameCode } = req.params;
    const { scope } = req.body ?? {};
    if (!isValidGameCode(gameCode)) {
      res.status(400).json({ error: 'Geçersiz oyun kodu.' });
      return;
    }
    if (!isValidScope(scope)) {
      res.status(400).json({ error: 'Geçersiz kapsam (ESSENTIAL, PREMIUM veya COMPLETE).' });
      return;
    }
    try {
      const workspace = await pipelineStore.setThemeScope(gameCode, scope);
      res.json({ scope: workspace.selectedScope, pass1Reels: workspace.pass1Reels });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Kapsam güncellenemedi.',
      });
    }
  });

  // 1d-2. Persist ±3 dB Class Relative Gain Offsets & Optionally Remaster Theme WAVs
  app.post('/api/workspace/:gameCode/class-gain-offsets', async (req, res) => {
    const { gameCode } = req.params;
    if (!isValidGameCode(gameCode)) {
      res.status(400).json({ error: 'Geçersiz oyun kodu.' });
      return;
    }
    const rawOffsets = req.body?.offsets;
    if (!rawOffsets || typeof rawOffsets !== 'object') {
      res.status(400).json({ error: 'Geçersiz sınıf ses seviyesi ayarı.' });
      return;
    }
    const offsets: Partial<Record<EventImportanceClass, number>> = {};
    for (const cls of ['micro', 'interaction', 'functional', 'signature'] as EventImportanceClass[]) {
      const v = Number((rawOffsets as Record<string, unknown>)[cls]);
      if (Number.isFinite(v)) {
        offsets[cls] = Math.max(-3, Math.min(3, v));
      }
    }
    try {
      const result = await pipelineStore.setClassGainOffsetsAndApply(
        gameCode,
        offsets,
        Boolean(req.body?.applyToMastered)
      );
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Sınıf ses ayarları uygulanamadı.',
      });
    }
  });

  // 1e. Toggle Verified Reference flag on a Candidate (REF001..)
  app.post('/api/candidates/:gameCode/:candidateId/reference', async (req, res) => {
    const { gameCode, candidateId } = req.params;
    const { isReference } = req.body ?? {};
    if (!isValidGameCode(gameCode)) {
      res.status(400).json({ error: 'Geçersiz oyun kodu.' });
      return;
    }
    try {
      const result = await pipelineStore.toggleCandidateReference(
        gameCode,
        candidateId,
        Boolean(isReference)
      );
      res.json(result);
    } catch (err) {
      res.status(404).json({
        error: err instanceof Error ? err.message : 'Referans durumu güncellenemedi.',
      });
    }
  });

  // 1e-2. Explicitly promote/demote a Class A/B Reference candidate for final selection (forces personalUseOnly=true; blocks Class C)
  app.post('/api/candidates/:gameCode/:candidateId/promote', async (req, res) => {
    const { gameCode, candidateId } = req.params;
    const { promoted } = req.body ?? {};
    if (!isValidGameCode(gameCode)) {
      res.status(400).json({ error: 'Geçersiz oyun kodu.' });
      return;
    }
    try {
      const result = await pipelineStore.promoteReferenceCandidate(
        gameCode,
        candidateId,
        Boolean(promoted)
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Finale terfi işlemi başarısız.',
      });
    }
  });

  // 1e-3. Toggle Favorite / Reject flag on a Candidate (never hides or blocks candidate)
  app.post('/api/candidates/:gameCode/:candidateId/preference', async (req, res) => {
    const { gameCode, candidateId } = req.params;
    if (!isValidGameCode(gameCode)) {
      res.status(400).json({ error: 'Geçersiz oyun kodu.' });
      return;
    }
    const { isFavorite, isRejected } = req.body ?? {};
    try {
      const result = await pipelineStore.setCandidatePreference(gameCode, candidateId, {
        isFavorite: typeof isFavorite === 'boolean' ? isFavorite : undefined,
        isRejected: typeof isRejected === 'boolean' ? isRejected : undefined,
      });
      res.json(result);
    } catch (err) {
      res.status(404).json({
        error: err instanceof Error ? err.message : 'Aday tercihi güncellenemedi.',
      });
    }
  });

  // 1f. Serve Allowlisted Root Deliverable Reports Safely
  app.get('/api/reports/:reportName', async (req, res) => {
    const { reportName } = req.params;
    if (!ALLOWED_REPORT_FILES.has(reportName)) {
      res.status(404).json({ error: 'Rapor dosyası bulunamadı.' });
      return;
    }
    try {
      const reportPath = path.resolve(process.cwd(), reportName);
      const content = await fs.readFile(reportPath, 'utf-8');
      res.setHeader(
        'Content-Type',
        reportName.endsWith('.json') ? 'application/json; charset=utf-8' : 'text/markdown; charset=utf-8'
      );
      res.send(content);
    } catch {
      res.status(404).json({ error: 'Rapor dosyası henüz oluşturulmamış.' });
    }
  });

  // 2. Live SSE stream for job progress and state updates
  app.get('/api/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const send = (event: string, data: unknown) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    send('state', pipelineStore.getState());

    const unsubscribe = pipelineStore.subscribe((eventName, payload) => {
      send(eventName, payload);
    });

    const heartbeat = setInterval(() => {
      res.write(': keepalive\n\n');
    }, 20000);

    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  // 3. Stage 1: Zero-API Priority Registry + Optional Licensed Research + Auto Reels
  app.post('/api/research', async (req, res) => {
    const { gameCode, sourcePreference = 'both', maxPerCategory = 5 } = req.body ?? {};
    if (!isValidGameCode(gameCode)) {
      res.status(400).json({ error: 'Geçersiz oyun kodu.' });
      return;
    }
    if (!isValidSourcePreference(sourcePreference)) {
      res.status(400).json({ error: 'Geçersiz kaynak tercihi.' });
      return;
    }

    const clampedMax = Math.min(8, Math.max(2, Number(maxPerCategory) || 5));
    try {
      const result = await pipelineStore.runResearch(gameCode, sourcePreference, clampedMax);
      res.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Kaynak araştırması başarısız.';
      res.status(500).json({ error: message });
    }
  });

  // 3a. Stage 1 Targeted Missing-Event Research
  app.post('/api/research/:gameCode/missing', async (req, res) => {
    const { gameCode } = req.params;
    if (!isValidGameCode(gameCode)) {
      res.status(400).json({ error: 'Geçersiz oyun kodu.' });
      return;
    }
    const maxPerEvent = Math.min(2, Math.max(1, Number(req.body?.maxPerEvent) || 1));
    try {
      const result = await pipelineStore.runMissingEventsResearch(gameCode, maxPerEvent);
      res.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Eksik olay taraması başarısız.';
      res.status(500).json({ error: message });
    }
  });

  // 3a-2. Catalog Mode Source Adapters Harvest (Archive.org, Soundboards, Wiki Links, Wikimedia)
  app.post('/api/catalog/:gameCode/harvest', async (req, res) => {
    const { gameCode } = req.params;
    if (!isValidGameCode(gameCode)) {
      res.status(400).json({ error: 'Geçersiz oyun kodu.' });
      return;
    }
    const rawAdapters = Array.isArray(req.body?.adapters) ? req.body.adapters : undefined;
    const adapters = rawAdapters
      ? rawAdapters.filter(
          (id: unknown): id is CatalogAdapterId =>
            typeof id === 'string' && VALID_CATALOG_ADAPTERS.has(id as CatalogAdapterId)
        )
      : undefined;

    try {
      const result = await pipelineStore.runCatalogHarvest(
        gameCode,
        adapters && adapters.length > 0 ? adapters : undefined
      );
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Katalog kaynak taraması başarısız.',
      });
    }
  });

  // 3a-3. Catalog V5: 44x7 Coverage Matrix
  app.get('/api/catalog/matrix', async (_req, res) => {
    try {
      await pipelineStore.init();
      res.json(pipelineStore.getCoverageMatrix());
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Kapsam matrisi oluşturulamadı.',
      });
    }
  });

  // 3a-4. Catalog V5: Metadata-first Polite Scan (with Pause/Cancel/Resume & Load-More Pagination)
  app.post('/api/catalog/scan', async (req, res) => {
    const { gameCode, adapters: rawAdapters, maxPerAdapter, page, loadMore, resume } = req.body ?? {};
    if (!isValidGameCode(gameCode)) {
      res.status(400).json({ error: 'Geçersiz oyun kodu.' });
      return;
    }
    const adapters = Array.isArray(rawAdapters)
      ? rawAdapters.filter(
          (id: unknown): id is CatalogAdapterId =>
            typeof id === 'string' && VALID_CATALOG_ADAPTERS.has(id as CatalogAdapterId)
        )
      : undefined;
    const clampedMax =
      typeof maxPerAdapter === 'number' && Number.isFinite(maxPerAdapter)
        ? Math.min(150, Math.max(4, Math.floor(maxPerAdapter)))
        : undefined;
    const parsedPage =
      typeof page === 'number' && Number.isFinite(page) ? Math.max(1, Math.floor(page)) : undefined;

    try {
      const result = await pipelineStore.runCatalogV5ScanJob(gameCode, {
        adapters: adapters && adapters.length > 0 ? adapters : undefined,
        maxPerAdapter: clampedMax,
        page: parsedPage,
        loadMore: Boolean(loadMore),
        resume: Boolean(resume),
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Katalog V5 taraması başarısız.',
      });
    }
  });

  app.post('/api/catalog/scan/pause', (_req, res) => {
    res.json({ paused: pipelineStore.pauseCatalogScan() });
  });

  app.post('/api/catalog/scan/cancel', (_req, res) => {
    res.json({ cancelled: pipelineStore.cancelCatalogScan() });
  });

  // 3a-5. Catalog V5: On-demand Audio Resolve & Cache Streaming (preview Range or full cached file)
  app.get('/api/catalog/candidate/:gameCode/:candidateId/audio', async (req, res) => {
    const { gameCode, candidateId } = req.params;
    if (!isValidGameCode(gameCode)) {
      res.status(400).json({ error: 'Geçersiz oyun kodu.' });
      return;
    }
    const mode = req.query.mode === 'preview' ? 'preview' : 'full';
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        controller.abort();
      }
    });
    try {
      const resolved = await pipelineStore.resolveCandidateAudioFile(
        gameCode,
        candidateId,
        mode,
        controller.signal
      );
      res.setHeader('Content-Type', resolved.contentType || 'audio/mpeg');
      res.setHeader('X-Audio-Cache-Scope', resolved.scope);
      res.sendFile(resolved.filePath);
    } catch (err) {
      if (!res.headersSent) {
        res.status(404).json({
          error: err instanceof Error ? err.message : 'Aday ses yüklenemedi.',
        });
      }
    }
  });

  // 3a-6. Catalog V5: LRU Audio Cache Telemetry & Prune
  app.get('/api/catalog/cache/stats', async (_req, res) => {
    try {
      res.json(await pipelineStore.getAudioCacheStats());
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Önbellek durumu alınamadı.',
      });
    }
  });

  app.post('/api/catalog/cache/prune', async (req, res) => {
    try {
      const result = await pipelineStore.pruneAudioCache(Boolean(req.body?.clearAll));
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Önbellek temizlenemedi.',
      });
    }
  });

  // 3a-7. Catalog V5: Auto-Suggest Engine (Oyunun Kendi Sesleri ONLY; Stock/Soundboard never auto-picked)
  app.post('/api/catalog/:gameCode/auto-suggest', async (req, res) => {
    const { gameCode } = req.params;
    if (!isValidGameCode(gameCode)) {
      res.status(400).json({ error: 'Geçersiz oyun kodu.' });
      return;
    }
    const scope = isValidScope(req.body?.scope) ? req.body.scope : undefined;
    try {
      const result = await pipelineStore.getAutoSuggestPlan(gameCode, {
        apply: Boolean(req.body?.apply),
        scope,
        includeOptional: Boolean(req.body?.includeOptional),
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Önerilen seçim planı hesaplanamadı.',
      });
    }
  });

  // 3a-2. Signature OST Slice Recommendation Shortcut
  app.get('/api/catalog/:gameCode/signature-slice-recommendations', async (req, res) => {
    const { gameCode } = req.params;
    if (!isValidGameCode(gameCode)) {
      res.status(400).json({ error: 'Geçersiz oyun kodu.' });
      return;
    }
    const eventId: SoundEventId = isValidSoundEventId(req.query.eventId)
      ? req.query.eventId
      : 'start';
    try {
      const recommendations = await pipelineStore.suggestSignatureOstSlices(gameCode, eventId);
      res.json({ gameCode, eventId, recommendations });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Resmî OST kesit önerileri hesaplanamadı.',
      });
    }
  });

  // 3b. External Source Research Prompt Generator (Playground Search Grounding ON)
  app.get('/api/research/prompt/:gameCode', (req, res) => {
    const { gameCode } = req.params;
    if (!isValidGameCode(gameCode)) {
      res.status(400).json({ error: 'Geçersiz oyun kodu.' });
      return;
    }
    const reqScope = isValidScope(req.query.scope)
      ? req.query.scope
      : pipelineStore.getState().themes[gameCode].selectedScope ?? 'PREMIUM';
    res.json({
      gameCode,
      scope: reqScope,
      prompt: buildExternalResearchPrompt(gameCode, reqScope),
    });
  });

  // 3c. Bulk URL or Playground JSON Source List Import
  app.post('/api/research/import-sources', async (req, res) => {
    const { gameCode, rawText, urls } = req.body ?? {};
    if (!isValidGameCode(gameCode)) {
      res.status(400).json({ error: 'Geçersiz oyun kodu.' });
      return;
    }

    const items: ExternalSourceImportItem[] = [];

    if (Array.isArray(urls)) {
      for (const u of urls) {
        const clean = String(u).trim();
        if (clean) {
          items.push({ title: '', url: clean, audioUrl: clean });
        }
      }
    } else if (typeof rawText === 'string' && rawText.trim()) {
      const trimmed = rawText.trim();
      try {
        const extracted = extractJsonFromText(trimmed);
        const parsed = JSON.parse(extracted) as unknown;
        const arr = Array.isArray(parsed)
          ? parsed
          : parsed &&
            typeof parsed === 'object' &&
            Array.isArray((parsed as Record<string, unknown>).sources)
          ? ((parsed as Record<string, unknown>).sources as unknown[])
          : null;

        if (arr) {
          for (const entry of arr) {
            if (!entry || typeof entry !== 'object') continue;
            const e = entry as Record<string, unknown>;
            const url = typeof e.url === 'string' ? e.url.trim() : '';
            const audioUrl = typeof e.audioUrl === 'string' ? e.audioUrl.trim() : undefined;
            if (url || audioUrl) {
              const rawClass = typeof e.sourceClass === 'string' ? e.sourceClass.toUpperCase() : undefined;
              items.push({
                title: typeof e.title === 'string' ? e.title : '',
                url: url || audioUrl || '',
                audioUrl,
                sourceName: typeof e.sourceName === 'string' ? e.sourceName : undefined,
                author: typeof e.author === 'string' ? e.author : undefined,
                licenseInfo: typeof e.licenseInfo === 'string' ? e.licenseInfo : undefined,
                originType:
                  e.originType === 'original_game' ||
                  e.originType === 'original_soundtrack' ||
                  e.originType === 'licensed_alternative' ||
                  e.originType === 'uncertain_rights'
                    ? e.originType
                    : undefined,
                sourceClass:
                  rawClass === 'A' ||
                  rawClass === 'B' ||
                  rawClass === 'C' ||
                  rawClass === 'D' ||
                  rawClass === 'E' ||
                  rawClass === 'F'
                    ? (rawClass as SourceAuthenticityClass)
                    : undefined,
                categoryHint:
                  e.categoryHint === 'start' || e.categoryHint === 'end'
                    ? e.categoryHint
                    : 'auto',
                eventHint:
                  typeof e.eventHint === 'string' && isValidSoundEventId(e.eventHint)
                    ? e.eventHint
                    : 'auto',
                isReference: Boolean(e.isReference),
              });
            }
          }
        }
      } catch {
        const lines = trimmed
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l.startsWith('http://') || l.startsWith('https://'));
        for (const line of lines) {
          items.push({ title: '', url: line, audioUrl: line });
        }
      }
    }

    if (items.length === 0) {
      res.status(400).json({
        error: 'İçe aktarılacak geçerli URL veya JSON kaynak listesi bulunamadı.',
      });
      return;
    }

    try {
      const result = await pipelineStore.ingestExternalSources(gameCode, items.slice(0, 40));
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Kaynak listesi içe aktarılamadı.',
      });
    }
  });

  // 4. Bulk Local Audio, Folder, or ZIP Upload (Works 100% Offline, Supports Verified References & 35 Events)
  app.post('/api/upload', upload.array('files', 60), async (req, res) => {
    const gameCode = req.body?.gameCode;
    if (!isValidGameCode(gameCode)) {
      res.status(400).json({ error: 'Geçersiz oyun kodu.' });
      return;
    }

    const uploadedFiles = (req.files as Express.Multer.File[] | undefined) ?? [];
    if (uploadedFiles.length === 0) {
      res.status(400).json({ error: 'Lütfen en az bir ses dosyası, klasör veya ZIP arşivi seçin.' });
      return;
    }

    const rawOrigin = String(req.body?.originType || 'user_upload');
    const originType: SourceOriginType =
      rawOrigin === 'original_game' ||
      rawOrigin === 'original_soundtrack' ||
      rawOrigin === 'licensed_alternative' ||
      rawOrigin === 'uncertain_rights'
        ? rawOrigin
        : 'user_upload';

    const rawCategory = String(req.body?.categoryHint || 'auto');
    const categoryHint: SoundCategory | 'auto' =
      rawCategory === 'start' || rawCategory === 'end' ? rawCategory : 'auto';

    const rawEventHint = String(req.body?.eventHint || 'auto');
    const eventHint: SoundEventId | 'auto' = isValidSoundEventId(rawEventHint)
      ? rawEventHint
      : 'auto';

    const rawClass = String(req.body?.sourceClass || '').toUpperCase();
    const sourceClass: SourceAuthenticityClass | undefined =
      rawClass === 'A' ||
      rawClass === 'B' ||
      rawClass === 'C' ||
      rawClass === 'D' ||
      rawClass === 'E' ||
      rawClass === 'F'
        ? (rawClass as SourceAuthenticityClass)
        : undefined;

    const isReference = req.body?.isReference === 'true' || req.body?.isReference === true;
    const licenseInfo = String(req.body?.licenseInfo || 'Kullanıcı tarafından sağlanan yerel ses');

    let eventHintsByFile: Record<string, SoundEventId | 'auto'> | undefined;
    if (typeof req.body?.eventHintsJson === 'string' && req.body.eventHintsJson.trim()) {
      try {
        const parsed = JSON.parse(req.body.eventHintsJson) as Record<string, unknown>;
        if (parsed && typeof parsed === 'object') {
          eventHintsByFile = {};
          for (const [fname, val] of Object.entries(parsed)) {
            if (typeof val === 'string' && (val === 'auto' || isValidSoundEventId(val))) {
              eventHintsByFile[fname] = val as SoundEventId | 'auto';
            }
          }
        }
      } catch {
        // Ignore malformed optional per-file hints
      }
    }

    let relativePathsByFile: Record<string, string> | undefined;
    if (typeof req.body?.relativePathsJson === 'string' && req.body.relativePathsJson.trim()) {
      try {
        const parsed = JSON.parse(req.body.relativePathsJson) as Record<string, unknown>;
        if (parsed && typeof parsed === 'object') {
          relativePathsByFile = {};
          for (const [fname, rel] of Object.entries(parsed)) {
            if (typeof rel === 'string' && rel.trim()) {
              relativePathsByFile[fname] = rel.trim();
            }
          }
        }
      } catch {
        // Ignore malformed relativePathsJson
      }
    }

    try {
      const result = await pipelineStore.ingestUploadedFiles(gameCode, uploadedFiles, {
        originType,
        sourceClass,
        licenseInfo,
        categoryHint,
        eventHint,
        eventHintsByFile,
        relativePathsByFile,
        isReference,
      });
      res.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Dosya yükleme başarısız.';
      res.status(500).json({ error: message });
    }
  });

  // 5. Stage 2: Rebuild Audition Reels & Stress Reel + Download Bundle ZIPs
  app.post('/api/reel/:gameCode/build', async (req, res) => {
    const { gameCode } = req.params;
    if (!isValidGameCode(gameCode)) {
      res.status(400).json({ error: 'Geçersiz oyun kodu.' });
      return;
    }
    try {
      const pass1Reels = await pipelineStore.rebuildPass1Reels(gameCode);
      const ws = pipelineStore.getState().themes[gameCode];
      res.json({ pass1Reels, referenceReel: ws.referenceReel ?? null });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Audition Reel oluşturulamadı.',
      });
    }
  });

  app.post('/api/reel/:gameCode/stress', async (req, res) => {
    const { gameCode } = req.params;
    if (!isValidGameCode(gameCode)) {
      res.status(400).json({ error: 'Geçersiz oyun kodu.' });
      return;
    }
    try {
      const stressReel = await pipelineStore.buildStressReel(gameCode);
      res.json({ stressReel });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Etkileşim stres testi oluşturulamadı.',
      });
    }
  });

  app.get('/api/reel/:gameCode/:batchId/bundle.zip', async (req, res) => {
    const { gameCode, batchId } = req.params;
    if (!isValidGameCode(gameCode)) {
      res.status(400).json({ error: 'Geçersiz oyun kodu.' });
      return;
    }
    try {
      const buffer = await pipelineStore.exportAuditionBundleZip(gameCode, batchId);
      const safeBatch = batchId.replace(/[^a-zA-Z0-9_-]/g, '_');
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="neon_analysis_package_${gameCode}_${safeBatch}.zip"`
      );
      res.send(buffer);
    } catch (err) {
      res.status(404).json({
        error: err instanceof Error ? err.message : 'Analiz paketi bulunamadı.',
      });
    }
  });

  // 6. Stage 3: Import External Gemini Playground Pass 1 JSON & Auto-Master from Original Audio
  app.post('/api/analysis/import', async (req, res) => {
    const { gameCode, rawJson } = req.body ?? {};
    if (!isValidGameCode(gameCode)) {
      res.status(400).json({ error: 'Geçersiz oyun kodu.' });
      return;
    }
    if (typeof rawJson !== 'string' || !rawJson.trim()) {
      res
        .status(400)
        .json({ error: 'Lütfen Gemini Playground JSON çıktısını yapıştırın veya yükleyin.' });
      return;
    }

    try {
      const result = await pipelineStore.importPass1AnalysisAndMaster(gameCode, rawJson);
      if (!result.ok) {
        res.status(422).json(result);
        return;
      }
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Mastering sırasında hata oluştu.',
      });
    }
  });

  // 6b. Stage 4 (Optional): Import Pass 2 Aesthetic Review JSON & Auto-Revise / Replace / Reject
  app.post('/api/analysis/import-review', async (req, res) => {
    const { gameCode, rawJson } = req.body ?? {};
    if (!isValidGameCode(gameCode)) {
      res.status(400).json({ error: 'Geçersiz oyun kodu.' });
      return;
    }
    if (typeof rawJson !== 'string' || !rawJson.trim()) {
      res.status(400).json({ error: 'Lütfen 2. aşama inceleme JSON çıktısını yapıştırın.' });
      return;
    }

    try {
      const result = await pipelineStore.importPass2ReviewAndRevise(gameCode, rawJson);
      if (!result.ok) {
        res.status(422).json(result);
        return;
      }
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : '2. aşama revizyonu uygulanamadı.',
      });
    }
  });

  // 6c. Re-master all existing finals for a theme under natural-decay duration rules
  app.post('/api/master/:gameCode/remaster-all', async (req, res) => {
    const { gameCode } = req.params;
    if (!isValidGameCode(gameCode)) {
      res.status(400).json({ error: 'Geçersiz oyun kodu.' });
      return;
    }
    try {
      const result = await pipelineStore.remasterThemeWithNaturalDecayRules(gameCode);
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Yeniden mastering başarısız.',
      });
    }
  });

  // 7. Cancel Active Job
  app.post('/api/jobs/cancel', (req, res) => {
    const { jobId } = req.body ?? {};
    const cancelled = pipelineStore.cancelActiveJob(typeof jobId === 'string' ? jobId : undefined);
    res.json({ cancelled });
  });

  // 7b. Soundtrack Slice Selector: Auto Silence Split Suggestions
  app.get('/api/audio/candidate/:gameCode/:candidateId/slice-suggestions', async (req, res) => {
    const { gameCode, candidateId } = req.params;
    if (!isValidGameCode(gameCode)) {
      res.status(400).json({ error: 'Geçersiz oyun kodu.' });
      return;
    }
    const eventId: SoundEventId = isValidSoundEventId(req.query.eventId)
      ? req.query.eventId
      : 'start';
    try {
      const data = await pipelineStore.getCandidateSilenceSuggestions(
        gameCode,
        candidateId,
        eventId
      );
      res.json(data);
    } catch (err) {
      res.status(404).json({
        error: err instanceof Error ? err.message : 'Sessizlik bölme önerileri üretilemedi.',
      });
    }
  });

  // 7c. Soundtrack Slice Selector: Real-time Bounded Slice WAV Preview
  app.get('/api/audio/candidate/:gameCode/:candidateId/slice-preview', async (req, res) => {
    const { gameCode, candidateId } = req.params;
    if (!isValidGameCode(gameCode)) {
      res.status(400).json({ error: 'Geçersiz oyun kodu.' });
      return;
    }
    const startSec = Number(req.query.startSec ?? 0);
    const endSec = Number(req.query.endSec ?? 4);
    const fadeInMs = Number(req.query.fadeInMs ?? 8);
    const fadeOutMs = Number(req.query.fadeOutMs ?? 60);
    if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec <= startSec) {
      res.status(400).json({ error: 'Geçersiz başlangıç/bitiş zaman aralığı.' });
      return;
    }
    try {
      const wavBuf = await pipelineStore.renderCandidateSlicePreview(
        gameCode,
        candidateId,
        startSec,
        endSec,
        Number.isFinite(fadeInMs) ? fadeInMs : 8,
        Number.isFinite(fadeOutMs) ? fadeOutMs : 60
      );
      res.setHeader('Content-Type', 'audio/wav');
      res.setHeader('Cache-Control', 'no-store');
      res.send(wavBuf);
    } catch (err) {
      res.status(404).json({
        error: err instanceof Error ? err.message : 'Kesit önizlemesi oluşturulamadı.',
      });
    }
  });

  // 7d. One-Click Assign Candidate or Bounded Soundtrack Slice to Target Event
  app.post('/api/themes/:gameCode/candidates/:candidateId/assign-soundtrack-slice', async (req, res) => {
    const { gameCode, candidateId } = req.params;
    const body = req.body ?? {};
    if (!isValidGameCode(gameCode)) {
      res.status(400).json({ error: 'Geçersiz oyun kodu.' });
      return;
    }
    if (!isValidSoundEventId(body.eventId)) {
      res.status(400).json({ error: 'Geçersiz hedef ses olayı (eventId).' });
      return;
    }

    const rawVariant = body.variantIndex;
    const parsedVariant =
      rawVariant === undefined || rawVariant === null || rawVariant === 'auto'
        ? NaN
        : Number(rawVariant);
    const variantIndex =
      parsedVariant === 1 || parsedVariant === 2 || parsedVariant === 3
        ? (parsedVariant as 1 | 2 | 3)
        : undefined;

    try {
      const result = await pipelineStore.assignCandidateSliceToEvent(gameCode, candidateId, {
        eventId: body.eventId,
        variantIndex,
        startSec: typeof body.startSec === 'number' ? body.startSec : undefined,
        endSec: typeof body.endSec === 'number' ? body.endSec : undefined,
        fadeInMs: typeof body.fadeInMs === 'number' ? body.fadeInMs : undefined,
        fadeOutMs: typeof body.fadeOutMs === 'number' ? body.fadeOutMs : undefined,
        preserveNaturalDecay:
          typeof body.preserveNaturalDecay === 'boolean' ? body.preserveNaturalDecay : true,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Parça olay slotuna atanamadı.',
      });
    }
  });

  // 7e. Remove an assigned slot from a theme event
  app.delete('/api/themes/:gameCode/finals/:eventId/:slotIndex', async (req, res) => {
    const { gameCode, eventId, slotIndex } = req.params;
    if (!isValidGameCode(gameCode)) {
      res.status(400).json({ error: 'Geçersiz oyun kodu.' });
      return;
    }
    if (!isValidSoundEventId(eventId)) {
      res.status(400).json({ error: 'Geçersiz ses olayı (eventId).' });
      return;
    }
    const parsedSlot = Number(slotIndex);
    if (parsedSlot !== 1 && parsedSlot !== 2 && parsedSlot !== 3) {
      res.status(400).json({ error: 'Geçersiz slot numarası (1, 2 veya 3).' });
      return;
    }
    try {
      const result = await pipelineStore.removeFinalSlot(
        gameCode,
        eventId,
        parsedSlot as 1 | 2 | 3
      );
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Slot temizlenemedi.',
      });
    }
  });

  // 7f. Auto-Curator: run deterministic local curation for a theme
  app.post('/api/themes/:gameCode/auto-curate', async (req, res) => {
    const { gameCode } = req.params;
    if (!isValidGameCode(gameCode)) {
      res.status(400).json({ error: 'Geçersiz oyun kodu.' });
      return;
    }
    const mode = req.body?.mode === 'rebuild_all' ? 'rebuild_all' : 'fill_empty';
    const gameOnlyMode =
      typeof req.body?.gameOnlyMode === 'boolean' ? req.body.gameOnlyMode : undefined;
    try {
      const result = await pipelineStore.autoCurateTheme(gameCode, {
        mode,
        gameOnlyMode,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Otomatik küratör çalıştırılamadı.',
      });
    }
  });

  // 7g. Toggle "Sadece oyun sesi" mode per theme
  app.post('/api/themes/:gameCode/game-only-mode', async (req, res) => {
    const { gameCode } = req.params;
    if (!isValidGameCode(gameCode)) {
      res.status(400).json({ error: 'Geçersiz oyun kodu.' });
      return;
    }
    if (typeof req.body?.gameOnlyMode !== 'boolean') {
      res.status(400).json({ error: 'gameOnlyMode boolean olmalı.' });
      return;
    }
    try {
      const result = await pipelineStore.setThemeGameOnlyMode(gameCode, req.body.gameOnlyMode);
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Oyun sesi ayarı güncellenemedi.',
      });
    }
  });

  // 7h. Lock / unlock an assigned final slot
  app.post('/api/themes/:gameCode/finals/:eventId/:slotIndex/lock', async (req, res) => {
    const { gameCode, eventId, slotIndex } = req.params;
    if (!isValidGameCode(gameCode) || !isValidSoundEventId(eventId)) {
      res.status(400).json({ error: 'Geçersiz oyun kodu veya olay kimliği.' });
      return;
    }
    const parsedSlot = Number(slotIndex);
    if (parsedSlot !== 1 && parsedSlot !== 2 && parsedSlot !== 3) {
      res.status(400).json({ error: 'Geçersiz slot numarası (1, 2 veya 3).' });
      return;
    }
    try {
      const result = await pipelineStore.toggleFinalSlotLock(
        gameCode,
        eventId,
        parsedSlot as 1 | 2 | 3,
        Boolean(req.body?.isLocked)
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Kilit durumu güncellenemedi.',
      });
    }
  });

  // 7i. Single-click reroll for one event slot (next best unique candidate)
  app.post('/api/themes/:gameCode/finals/:eventId/:slotIndex/reroll', async (req, res) => {
    const { gameCode, eventId, slotIndex } = req.params;
    if (!isValidGameCode(gameCode) || !isValidSoundEventId(eventId)) {
      res.status(400).json({ error: 'Geçersiz oyun kodu veya olay kimliği.' });
      return;
    }
    const parsedSlot = Number(slotIndex);
    if (parsedSlot !== 1 && parsedSlot !== 2 && parsedSlot !== 3) {
      res.status(400).json({ error: 'Geçersiz slot numarası (1, 2 veya 3).' });
      return;
    }
    try {
      const result = await pipelineStore.rerollEventSlot(
        gameCode,
        eventId,
        parsedSlot as 1 | 2 | 3
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Sonraki en iyi aday seçilemedi.',
      });
    }
  });

  // 8. Stream Mastered WAV, Audition Reel MP3, or Original Candidate Audio (strict path confinement)
  app.get('/api/audio/:scope/:gameCode/:filename', async (req, res) => {
    const { scope, gameCode, filename } = req.params;
    if (!isValidGameCode(gameCode)) {
      res.status(400).json({ error: 'Geçersiz oyun kodu.' });
      return;
    }
    if (scope !== 'mastered' && scope !== 'candidate' && scope !== 'reel') {
      res.status(400).json({ error: 'Geçersiz ses kapsamı.' });
      return;
    }

    try {
      let filePath =
        scope === 'mastered'
          ? pipelineStore.getMasteredFilePath(gameCode, filename)
          : scope === 'reel'
          ? pipelineStore.getReelFilePath(gameCode, filename)
          : pipelineStore.getCandidateFilePath(gameCode, filename);

      let exists = await fs
        .access(filePath)
        .then(() => true)
        .catch(() => false);

      if (!exists && scope === 'candidate') {
        const cand = pipelineStore
          .getState()
          .themes[gameCode]?.candidates.find(
            (c) => c.storedFilename === filename || filename.startsWith(`${c.id}_`)
          );
        if (cand) {
          const resolved = await pipelineStore.resolveCandidateAudioFile(
            gameCode,
            cand.id,
            'preview'
          );
          filePath = resolved.filePath;
          exists = true;
        }
      }

      if (!exists) {
        res.status(404).json({ error: 'Ses dosyası bulunamadı.' });
        return;
      }

      const ext = path.extname(filePath).toLowerCase();
      const contentType =
        ext === '.wav'
          ? 'audio/wav'
          : ext === '.mp3'
          ? 'audio/mpeg'
          : ext === '.ogg'
          ? 'audio/ogg'
          : ext === '.flac'
          ? 'audio/flac'
          : ext === '.json'
          ? 'application/json'
          : ext === '.txt'
          ? 'text/plain; charset=utf-8'
          : 'application/octet-stream';

      res.setHeader('Content-Type', contentType);
      if (req.query.download === '1') {
        const safeDownloadName = path
          .basename(filePath)
          .replace(/[\r\n"\\]/g, '_')
          .replace(/[^\x20-\x7E]/g, '_');
        res.setHeader('Content-Disposition', `attachment; filename="${safeDownloadName}"`);
      }
      res.sendFile(filePath);
    } catch (err) {
      if (!res.headersSent) {
        res.status(404).json({
          error: err instanceof Error ? err.message : 'Ses dosyası bulunamadı.',
        });
      }
    }
  });

  // 9. V3 Manifest Preview JSON
  app.get('/api/manifest', (req, res) => {
    const state = pipelineStore.getState();
    const gameParam = req.query.gameCode;
    const validGame = isValidGameCode(gameParam) ? gameParam : undefined;
    const finals = validGame
      ? state.themes[validGame].finals
      : GAME_THEMES.flatMap((t) => state.themes[t.code].finals);
    const scope: CurationScope = isValidScope(req.query.scope)
      ? req.query.scope
      : validGame
      ? state.themes[validGame].selectedScope ?? 'PREMIUM'
      : 'PREMIUM';
    const includedThemes: GameCode[] = validGame ? [validGame] : GAME_THEMES.map((t) => t.code);
    const classGainOffsetsByTheme = Object.fromEntries(
      includedThemes.map((gc) => [gc, state.themes[gc].classGainOffsetsDb])
    );
    res.json(buildManifestObject(finals, scope, includedThemes, classGainOffsetsByTheme));
  });

  // 9b. Flow 3.1.0 Pre-ZIP Compliance Audit (Ajv Draft 2020-12 + Audio/Metadata/CREDITS/MISSING)
  app.get('/api/export/compliance', async (req, res) => {
    const rawThemes = req.query.themes;
    let includedThemes: GameCode[];
    if (typeof rawThemes === 'string' && rawThemes.trim()) {
      if (rawThemes.trim() === 'all') {
        includedThemes = GAME_THEMES.map((t) => t.code);
      } else {
        const parsed = rawThemes
          .split(',')
          .map((s) => s.trim())
          .filter((s): s is GameCode => isValidGameCode(s));
        if (parsed.length === 0) {
          res.status(400).json({ error: 'Geçerli bir tema kodu belirtilmedi.' });
          return;
        }
        includedThemes = Array.from(new Set(parsed));
      }
    } else if (isValidGameCode(req.query.gameCode)) {
      includedThemes = [req.query.gameCode];
    } else {
      const state = pipelineStore.getState();
      const nonEmpty = GAME_THEMES.map((t) => t.code).filter(
        (gc) => state.themes[gc].finals.length > 0
      );
      includedThemes = nonEmpty.length > 0 ? nonEmpty : ['cyberpunk'];
    }
    const scope = isValidScope(req.query.scope) ? req.query.scope : undefined;
    try {
      const { report } = await pipelineStore.runFlowComplianceCheck(includedThemes, scope);
      res.json(report);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Flow uygunluk kontrolü çalıştırılamadı.',
      });
    }
  });

  // 10. Verified Final WAVs ZIP Export (V3 Manifest + Ajv + SHA-256 parity verified; supports ?gameCode= or ?themes=a,b)
  app.get('/api/export/zip', async (req, res) => {
    const gameParam = req.query.gameCode;
    const rawThemes = req.query.themes;
    let target: GameCode | GameCode[] | undefined;
    if (typeof rawThemes === 'string' && rawThemes.trim()) {
      if (rawThemes.trim() === 'all') {
        target = GAME_THEMES.map((t) => t.code);
      } else {
        const list = Array.from(
          new Set(
            rawThemes
              .split(',')
              .map((s) => s.trim())
              .filter((s): s is GameCode => isValidGameCode(s))
          )
        );
        if (list.length === 0) {
          res.status(400).json({ error: 'Geçerli bir tema kodu belirtilmedi.' });
          return;
        }
        target = list;
      }
    } else if (isValidGameCode(gameParam)) {
      target = gameParam;
    }
    const scope = isValidScope(req.query.scope) ? req.query.scope : undefined;

    try {
      const { buffer, verification } = await pipelineStore.exportZip(target, scope, req.query.pilot==='1');
      if (!verification.valid) {
        res.status(500).json({
          error: `ZIP doğrulaması başarısız: ${verification.issues.join('; ')}`,
        });
        return;
      }
      if(verification.entryCount>200){
        const bundle=new AdmZip();
        const games=Array.isArray(target)?target:target?[target]:GAME_THEMES.map(t=>t.code);
        for(const code of games){
          if(!pipelineStore.getState().themes[code].finals.length)continue;
          const pack=await pipelineStore.exportZip(code,scope);
          if(!pack.verification.valid)throw Error(pack.verification.issues.join(', '));
          bundle.addFile(code+'.zip',pack.buffer);
        }
        bundle.addFile('OKU.txt',Buffer.from('Bu arşivi açın ve içindeki tema ZIP dosyalarını Flow’a ayrı ayrı aktarın.'));
        res.attachment('Flow-temalar-once-ac.zip').send(bundle.toBuffer());return;
      }
      const singleTheme = Array.isArray(target)
        ? target.length === 1
          ? target[0]
          : undefined
        : target;
      const filename = singleTheme
        ? `flow_sound_curator_${singleTheme}.zip`
        : 'flow_sound_curator_pack.zip';
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('X-Zip-Verified-Entries', String(verification.entryCount));
      res.send(buffer);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'ZIP oluşturulamadı.',
      });
    }
  });

  // 11. Complete Workspace Backup Size Estimate, Export & Restore ZIP
  app.get('/api/backup/estimate', async (_req, res) => {
    try {
      res.json(await pipelineStore.getBackupSizeEstimate());
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Yedek boyutu hesaplanamadı.',
      });
    }
  });

  app.get('/api/backup/export', async (_req, res) => {
    try {
      const buffer = await pipelineStore.exportWorkspaceBackupZip();
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="flow_sound_curator_workspace_backup.zip"`
      );
      res.send(buffer);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Çalışma alanı yedeği oluşturulamadı.',
      });
    }
  });

  app.post('/api/backup/restore', upload.single('backup'), async (req, res) => {
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: 'Lütfen bir çalışma alanı yedek ZIP dosyası seçin.' });
      return;
    }
    try {
      const result = await pipelineStore.restoreWorkspaceBackupZip(file.buffer);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Yedek geri yüklenemedi.',
      });
    }
  });

  // 12. IndexedDB Client-to-Server Rehydration
  app.post('/api/sync/rehydrate', async (req, res) => {
    const { gameCode, themeSnapshot, files } = req.body ?? {};
    if (
      !isValidGameCode(gameCode) ||
      !themeSnapshot ||
      typeof themeSnapshot !== 'object' ||
      !Array.isArray(files)
    ) {
      res.status(400).json({ error: 'Geçersiz senkronizasyon verisi.' });
      return;
    }
    try {
      await pipelineStore.rehydrateThemeFromClient(gameCode, themeSnapshot, files);
      res.json({ rehydrated: true, state: pipelineStore.getState() });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Geri yükleme başarısız.',
      });
    }
  });

  // 12b. Portable Choices JSON Export & Re-apply (IndexedDB / Container Reset Recovery)
  app.get('/api/choices/export', async (req, res) => {
    await pipelineStore.init();
    const gameParam = req.query.gameCode;
    const gameCode = isValidGameCode(gameParam) ? gameParam : undefined;
    const exported = pipelineStore.exportPortableChoices(gameCode);
    if (req.query.download === '1') {
      const fname = gameCode
        ? `flow_curator_choices_${gameCode}.json`
        : 'flow_curator_choices_all.json';
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
    }
    res.json(exported);
  });

  app.post('/api/choices/:gameCode/reapply', async (req, res) => {
    const { gameCode } = req.params;
    if (!isValidGameCode(gameCode)) {
      res.status(400).json({ error: 'Geçersiz oyun kodu.' });
      return;
    }
    const rawChoices = (req.body?.choices ?? req.body) as Partial<PortableThemeChoices> | undefined;
    if (!rawChoices || typeof rawChoices !== 'object') {
      res.status(400).json({ error: 'Geçersiz seçim verisi.' });
      return;
    }
    const safeChoices: PortableThemeChoices = {
      selectedScope: isValidScope(rawChoices.selectedScope) ? rawChoices.selectedScope : undefined,
      classGainOffsetsDb: rawChoices.classGainOffsetsDb,
      favoriteUrls: Array.isArray(rawChoices.favoriteUrls)
        ? rawChoices.favoriteUrls.filter((u): u is string => typeof u === 'string')
        : [],
      rejectedUrls: Array.isArray(rawChoices.rejectedUrls)
        ? rawChoices.rejectedUrls.filter((u): u is string => typeof u === 'string')
        : [],
      slotSelections: Array.isArray(rawChoices.slotSelections) ? rawChoices.slotSelections : [],
    };
    try {
      const result = await pipelineStore.reapplyPortableChoices(gameCode, safeChoices);
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Seçimler geri yüklenemedi.',
      });
    }
  });

  // 13. Reset Theme Workspace
  app.delete('/api/workspace/:gameCode', async (req, res) => {
    const { gameCode } = req.params;
    if (!isValidGameCode(gameCode)) {
      res.status(400).json({ error: 'Geçersiz oyun kodu.' });
      return;
    }
    await pipelineStore.clearThemeWorkspace(gameCode);
    res.json({ cleared: true });
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('/api/*', (_req, res) => {
      res.status(404).json({ error: 'API uç noktası bulunamadı.' });
    });
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, process.env.HOST || '127.0.0.1', () => {
    console.log(`Flow AI Sound Curator V3 (Zero-API) listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
