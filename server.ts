import express from 'express';
import http from 'http';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type, ThinkingLevel } from '@google/genai';
import {
  harvestRealTimeSignals,
  getCachedSignals,
  getCachedRates,
  getSourceHealth,
  loadSignalsFromDbIfNeeded,
  loadSourceHealthFromDbIfNeeded,
  loadRatesFromDbIfNeeded,
  migrateLegacyJsonIfNeeded,
  onSignalsUpdated,
  onWorkspaceEvent,
  getPersistentPipeline,
  savePersistentPipeline,
  PersistentPipelineItem,
  getPersistentOpportunities,
  savePersistentOpportunities,
  getPersistentKits,
  savePersistentKit,
  getSavedBlueprints,
  saveBlueprintRecord,
  deleteSavedBlueprint,
  getSavedArbitrages,
  saveArbitrageRecord,
  deleteSavedArbitrage,
  getSavedLaunchpads,
  saveLaunchpadRecord,
  deleteSavedLaunchpad,
  getValidationQueue,
  getValidationItemById,
  addValidationItem,
  updateValidationStatus,
  updateValidationDelivery,
  getAuditLog,
  appendAuditLog,
  getRealSales,
  addRealSale,
  updateRealSale,
  deleteRealSale,
  getCompanyProfile,
  saveCompanyProfile,
  getRealProspects,
  saveDiscoveredProspects,
  updateRealProspect,
  deleteRealProspect,
  getUsageStats,
  recordGeminiCall,
} from './src/server/dataService.ts';
import { requireAuth, AuthRequest } from './src/middleware/auth.ts';
import {
  getDeliveryChannelStatus,
  dispatchValidatedMessage,
  DeliveryChannel,
} from './src/server/deliveryService.ts';
import {
  harvestRealProspectCandidates,
  HarvestedProspectCandidate,
} from './src/server/prospectSearchService.ts';
import type {
  AIExecutionBlueprint,
  ArbitrageAnalysis,
  LaunchpadCircuit,
} from './src/types/market.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const port = process.env.PORT || 3000;

app.use(express.json());

// Initialize server-side Gemini client
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY || '',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

function hasConfiguredGeminiKey(): boolean {
  const k = process.env.GEMINI_API_KEY?.trim() || '';
  return Boolean(k && k !== 'MY_GEMINI_API_KEY');
}

function isRetryableGeminiError(e: any): boolean {
  const status = e?.status || e?.code;
  const msg = String(e?.message || e || '');
  const lower = msg.toLowerCase();
  return (
    status === 503 ||
    status === 502 ||
    status === 504 ||
    status === 500 ||
    status === 429 ||
    msg.includes('503') ||
    msg.includes('502') ||
    msg.includes('504') ||
    msg.includes('429') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('UNAVAILABLE') ||
    lower.includes('high demand') ||
    lower.includes('quota') ||
    lower.includes('délai dépassé') ||
    lower.includes('timeout') ||
    lower.includes('etimedout') ||
    lower.includes('econnreset')
  );
}

function formatGeminiError(err: any, fallbackMessage: string): { statusCode: number; message: string } {
  const raw = String(err?.message || err || '');
  const status = err?.status || err?.code;
  const lower = raw.toLowerCase();

  if (status === 429 || raw.includes('429') || raw.includes('RESOURCE_EXHAUSTED') || lower.includes('quota')) {
    return {
      statusCode: 429,
      message:
        'Quota API Gemini dépassé (erreur 429). La clé API gratuite actuelle a atteint sa limite de requêtes ou de recherche Google en direct. Patientez 1 minute avant de réessayer, ou vérifiez votre forfait/facturation dans Google AI Studio.',
    };
  }
  if (status === 503 || raw.includes('503') || raw.includes('UNAVAILABLE') || lower.includes('high demand')) {
    return {
      statusCode: 503,
      message: 'Les serveurs Gemini sont temporairement saturés (503). Réessayez dans quelques secondes.',
    };
  }
  if (status === 403 || raw.includes('403') || raw.includes('PERMISSION_DENIED') || raw.includes('API_KEY_INVALID')) {
    return {
      statusCode: 403,
      message: 'Clé API Gemini invalide ou non autorisée pour cette opération.',
    };
  }
  return {
    statusCode: 500,
    message: raw && !raw.trim().startsWith('{') ? raw : fallbackMessage,
  };
}

let searchGroundingBlockedUntil = 0;

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} (délai dépassé après ${ms}ms)`)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function extractJsonObject<T extends Record<string, any> = Record<string, any>>(
  raw: string,
  errorLabel = 'Réponse IA non structurée ou tronquée.'
): T {
  const cleanedRaw = (raw || '').replace(/^\uFEFF/, '').trim();
  const fenced = cleanedRaw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced ? fenced[1] : cleanedRaw).trim();

  const tryParse = (str: string): Record<string, any> | null => {
    try {
      const parsed = JSON.parse(str);
      if (Array.isArray(parsed)) return { prospects: parsed };
      if (parsed && typeof parsed === 'object') return parsed;
      return null;
    } catch {
      return null;
    }
  };

  const sanitizeJsonCandidate = (str: string): string =>
    str
      .replace(/,\s*([}\]])/g, '$1')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');

  const direct = tryParse(candidate) || tryParse(sanitizeJsonCandidate(candidate));
  if (direct) return direct as T;

  const firstObj = candidate.indexOf('{');
  const lastObj = candidate.lastIndexOf('}');
  if (firstObj !== -1 && lastObj > firstObj) {
    const sliced = candidate.slice(firstObj, lastObj + 1);
    const parsedObj = tryParse(sliced) || tryParse(sanitizeJsonCandidate(sliced));
    if (parsedObj) return parsedObj as T;
  }

  const firstArr = candidate.indexOf('[');
  const lastArr = candidate.lastIndexOf(']');
  if (firstArr !== -1 && lastArr > firstArr) {
    const slicedArr = candidate.slice(firstArr, lastArr + 1);
    const parsedArr = tryParse(slicedArr) || tryParse(sanitizeJsonCandidate(slicedArr));
    if (parsedArr) return parsedArr as T;
  }

  throw new Error(errorLabel);
}

async function generateGeminiJson(contents: string, config: any) {
  try {
    return await withTimeout(
      ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents,
        config,
      }),
      24000,
      'Requête Gemini'
    );
  } catch (e: any) {
    if (isRetryableGeminiError(e)) {
      await new Promise((resolve) => setTimeout(resolve, 900));
      return await withTimeout(
        ai.models.generateContent({
          model: 'gemini-3.1-flash-lite',
          contents,
          config,
        }),
        24000,
        'Requête Gemini (secours)'
      );
    }
    throw e;
  }
}

// SSE connected clients registry (Response -> Firebase userUid)
const sseClients = new Map<express.Response, string | undefined>();

function broadcastSseEvent(eventName: string, payload: unknown, targetUserUid?: string) {
  const serialized = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const [client, clientUid] of sseClients.entries()) {
    if (targetUserUid && clientUid !== targetUserUid) continue;
    try {
      client.write(serialized);
    } catch {
      sseClients.delete(client);
    }
  }
}

onSignalsUpdated((payload) => {
  broadcastSseEvent('signals_updated', {
    status: 'ok',
    lastSync: payload.lastSync,
    timestamp: payload.timestamp,
    totalSignals: payload.signals.length,
    signals: payload.signals,
    sourceHealth: payload.sourceHealth,
    rates: payload.rates,
  });
});

onWorkspaceEvent((eventName, payload, targetUserUid) => {
  broadcastSseEvent(eventName, payload, targetUserUid);
});

// API Routes
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    hasApiKey: Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'),
    timestamp: new Date().toISOString(),
  });
});

// ----------------- ACCESS PASSWORD (OPTIONAL) + FIREBASE AUTH -----------------

app.get('/api/auth/status', (req, res) => {
  const configuredPassword = process.env.APP_PASSWORD ? process.env.APP_PASSWORD.trim() : '';
  if (!configuredPassword || configuredPassword === 'MY_APP_PASSWORD') {
    return res.json({ status: 'ok', required: false, authenticated: true });
  }

  const provided =
    (req.headers['x-app-password'] as string) ||
    (req.query.token as string);

  const isMatch = Boolean(provided && provided.trim() === configuredPassword);
  res.json({ status: 'ok', required: true, authenticated: isMatch });
});

app.post('/api/auth/verify', (req, res) => {
  const configuredPassword = process.env.APP_PASSWORD ? process.env.APP_PASSWORD.trim() : '';
  if (!configuredPassword || configuredPassword === 'MY_APP_PASSWORD') {
    return res.json({ status: 'ok', required: false, authenticated: true });
  }

  const { password } = req.body || {};
  if (password && password.trim() === configuredPassword) {
    return res.json({ status: 'ok', required: true, authenticated: true });
  }

  return res.status(401).json({
    status: 'error',
    error: 'Mot de passe incorrect.',
    authenticated: false,
  });
});

app.use('/api', async (req, res, next) => {
  if (req.path === '/health' || req.path === '/auth/status' || req.path === '/auth/verify') {
    return next();
  }

  // Allow scheduled Vercel / external cron calls when CRON_SECRET is configured
  if (req.path === '/cron/harvest') {
    const cronSecret = process.env.CRON_SECRET?.trim();
    const authHeader = req.headers.authorization;
    if (cronSecret && authHeader === `Bearer ${cronSecret}`) {
      return next();
    }
  }

  const configuredPassword = process.env.APP_PASSWORD ? process.env.APP_PASSWORD.trim() : '';
  if (configuredPassword && configuredPassword !== 'MY_APP_PASSWORD') {
    const provided =
      (req.headers['x-app-password'] as string) ||
      (req.query.token as string);

    if (!provided || provided.trim() !== configuredPassword) {
      return res.status(401).json({
        error: 'Accès protégé : mot de passe requis ou invalide.',
        authenticated: false,
        code: 'APP_PASSWORD_REQUIRED',
      });
    }
  }

  return requireAuth(req as AuthRequest, res, next);
});

app.get('/api/cron/harvest', async (req, res) => {
  try {
    const signals = await harvestRealTimeSignals();
    res.json({
      status: 'ok',
      harvested: signals.length,
      timestamp: new Date().toISOString(),
    });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Erreur lors de la collecte planifiée.' });
  }
});

app.get('/api/auth/session', async (req, res) => {
  try {
    const authReq = req as AuthRequest;
    const userUid = authReq.userUid!;
    await migrateLegacyJsonIfNeeded(userUid);
    res.json({
      status: 'ok',
      authenticated: true,
      user: {
        uid: userUid,
        email: authReq.user?.email || null,
        name: authReq.user?.name || null,
      },
    });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Erreur lors de la synchronisation de session.' });
  }
});

// Live Signals Harvester (Multi-country Real External Sources + Health Tracking)
app.get('/api/signals/live', async (req, res) => {
  const authReq = req as AuthRequest;
  const region = (req.query.region as string) || 'all';
  await Promise.all([
    loadSignalsFromDbIfNeeded(),
    loadSourceHealthFromDbIfNeeded(),
    loadRatesFromDbIfNeeded(),
  ]);
  let signals = getCachedSignals();
  const latestSignalMs = signals[0]?.timestamp ? Date.parse(signals[0].timestamp) : 0;
  const isStaleOnServerless =
    Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME) &&
    (!latestSignalMs || Date.now() - latestSignalMs > 30 * 60 * 1000);

  if (signals.length === 0 || isStaleOnServerless) {
    try {
      signals = await harvestRealTimeSignals(authReq.userUid);
    } catch (e) {
      console.info('Harvesting error on initial request:', e);
    }
  }

  const filtered = region === 'all'
    ? signals
    : signals.filter((s) => s.region === region || (s.region === 'global' && s.isGlobal));

  const now = new Date();
  const timeStr = `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}`;

  res.json({
    status: 'ok',
    lastSync: timeStr,
    timestamp: now.toISOString(),
    totalSignals: filtered.length,
    signals: filtered,
    sourceHealth: getSourceHealth(),
    rates: getCachedRates(),
  });
});

// Real-Time Server-Sent Events Stream for Signals & FX
app.get('/api/signals/stream', async (req, res) => {
  const authReq = req as AuthRequest;
  await Promise.all([
    loadSignalsFromDbIfNeeded(),
    loadSourceHealthFromDbIfNeeded(),
    loadRatesFromDbIfNeeded(),
  ]);

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  sseClients.set(res, authReq.userUid);

  const now = new Date();
  const timeStr = `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}`;
  const currentSignals = getCachedSignals();

  const isServerless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
  if (isServerless) {
    res.write(
      `retry: 30000\nevent: signals_snapshot\ndata: ${JSON.stringify({
        status: 'ok',
        lastSync: timeStr,
        timestamp: now.toISOString(),
        totalSignals: currentSignals.length,
        signals: currentSignals,
        sourceHealth: getSourceHealth(),
        rates: getCachedRates(),
      })}\n\n`
    );
    sseClients.delete(res);
    res.end();
    return;
  }

  res.write(
    `event: signals_snapshot\ndata: ${JSON.stringify({
      status: 'ok',
      lastSync: timeStr,
      timestamp: now.toISOString(),
      totalSignals: currentSignals.length,
      signals: currentSignals,
      sourceHealth: getSourceHealth(),
      rates: getCachedRates(),
    })}\n\n`
  );

  const heartbeat = setInterval(() => {
    try {
      res.write(': keepalive\n\n');
    } catch {
      clearInterval(heartbeat);
      sseClients.delete(res);
    }
  }, 25000);

  req.on('close', () => {
    clearInterval(heartbeat);
    sseClients.delete(res);
  });
});

// Force refresh from live external sources
app.post('/api/signals/refresh', async (req, res) => {
  try {
    const authReq = req as AuthRequest;
    const refreshed = await harvestRealTimeSignals(authReq.userUid);
    const now = new Date();
    const timeStr = `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}`;

    res.json({
      status: 'ok',
      message: 'Signaux rafraîchis en direct depuis les sources multi-pays.',
      lastSync: timeStr,
      timestamp: now.toISOString(),
      signals: refreshed,
      sourceHealth: getSourceHealth(),
      rates: getCachedRates(),
    });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Erreur lors du rafraîchissement' });
  }
});

// Live Currency Rates & Foreign Exchange Parity
app.get('/api/rates/live', async (req, res) => {
  await loadRatesFromDbIfNeeded();
  const rates = getCachedRates();
  res.json({
    status: 'ok',
    base: 'EUR',
    sourceStatus: rates.status || 'fallback',
    rates: {
      EUR: 1,
      XOF: rates.XOF,
      USD: rates.USD,
      lastUpdate: rates.lastUpdate,
      status: rates.status || 'fallback',
    },
    lastUpdate: rates.lastUpdate,
  });
});

// Live World Bank Macroeconomic Data (strict, no fake value fallback)
app.get('/api/worldbank/country/:iso', async (req, res) => {
  const iso = (req.params.iso || 'NER').toUpperCase();
  try {
    const response = await fetch(
      `https://api.worldbank.org/v2/country/${iso}/indicator/NY.GDP.MKTP.KD.ZG?format=json&per_page=5`,
      { signal: AbortSignal.timeout(6000) }
    );
    if (!response.ok) {
      return res.status(response.status).json({
        status: 'indisponible',
        country: iso,
        indicators: [],
        error: `Source Banque Mondiale HTTP ${response.status}`,
      });
    }
    const data = await response.json();
    res.json({
      status: 'live',
      country: iso,
      metadata: data[0] || {},
      indicators: Array.isArray(data[1]) ? data[1].filter((i: any) => i?.value !== null) : [],
    });
  } catch (e: any) {
    res.status(503).json({
      status: 'indisponible',
      country: iso,
      indicators: [],
      error: e?.message || 'Source Banque Mondiale inaccessible',
    });
  }
});

// ----------------- MULTI-DEVICE PERSISTENT PIPELINE API -----------------

app.get('/api/pipeline', async (req, res) => {
  try {
    const userUid = (req as AuthRequest).userUid!;
    await migrateLegacyJsonIfNeeded(userUid);
    const items = await getPersistentPipeline(userUid);
    res.json({ status: 'ok', items });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Erreur lors du chargement du pipeline.' });
  }
});

app.post('/api/pipeline/sync', async (req, res) => {
  try {
    const userUid = (req as AuthRequest).userUid!;
    const items = req.body?.items;
    if (!Array.isArray(items)) {
      return res.status(400).json({ error: 'Tableau items requis pour la synchronisation.' });
    }
    const ok = await savePersistentPipeline(userUid, items as PersistentPipelineItem[]);
    if (!ok) {
      return res.status(500).json({ error: 'Erreur lors de l enregistrement du pipeline.' });
    }
    res.json({ status: 'ok', items });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Erreur lors de la synchronisation du pipeline.' });
  }
});

app.post('/api/pipeline', async (req, res) => {
  try {
    const userUid = (req as AuthRequest).userUid!;
    const newItem = req.body as PersistentPipelineItem;
    if (!newItem || !newItem.title) {
      return res.status(400).json({ error: 'Titre requis pour l opportunité' });
    }

    const items = await getPersistentPipeline(userUid);
    const created: PersistentPipelineItem = {
      ...newItem,
      id: newItem.id || `pipe-${Date.now()}`,
      addedAt: newItem.addedAt || new Date().toLocaleDateString('fr-FR'),
    };

    const updated = [created, ...items.filter((i) => i.id !== created.id)];
    await savePersistentPipeline(userUid, updated);

    res.json({ status: 'ok', item: created, items: updated });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Erreur lors de la création dans le pipeline.' });
  }
});

app.put('/api/pipeline/:id', async (req, res) => {
  try {
    const userUid = (req as AuthRequest).userUid!;
    const id = req.params.id;
    const updates = req.body;
    const items = await getPersistentPipeline(userUid);

    const index = items.findIndex((i) => i.id === id);
    if (index === -1) {
      return res.status(404).json({ error: 'Élément introuvable' });
    }

    items[index] = { ...items[index], ...updates };
    await savePersistentPipeline(userUid, items);

    res.json({ status: 'ok', item: items[index], items });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Erreur lors de la mise à jour du pipeline.' });
  }
});

app.delete('/api/pipeline/:id', async (req, res) => {
  try {
    const userUid = (req as AuthRequest).userUid!;
    const id = req.params.id;
    const items = await getPersistentPipeline(userUid);
    const updated = items.filter((i) => i.id !== id);
    await savePersistentPipeline(userUid, updated);

    res.json({ status: 'ok', items: updated });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Erreur lors de la suppression dans le pipeline.' });
  }
});

// ----------------- STRICT OPPORTUNITIES API (Module Opportunités) -----------------

app.get('/api/opportunities', async (req, res) => {
  try {
    const userUid = (req as AuthRequest).userUid!;
    const countryCode = (req.query.countryCode as string) || 'NER';
    const opportunities = await getPersistentOpportunities(userUid, countryCode);
    res.json({ status: 'ok', opportunities });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Erreur lors du chargement des opportunités.' });
  }
});

app.post('/api/opportunities/synthesize', async (req, res) => {
  const userUid = (req as AuthRequest).userUid!;
  const { countryCode = 'NER' } = req.body;
  const startTime = Date.now();

  await loadSignalsFromDbIfNeeded();
  let signals = getCachedSignals();
  if (signals.length === 0) {
    try {
      signals = await harvestRealTimeSignals(userUid);
    } catch (e) {
      console.info('Auto harvest on synthesize:', e);
    }
  }

  // 4. Filtre par pays réel (countryCode) ou par région du pays choisi
  // N'ajoute les signaux "global" que s'ils sont clairement marqués globaux
  const getRegionForCountry = (code: string): 'niger_uemoa' | 'europe' | 'global' => {
    if (['NER', 'SEN', 'CIV'].includes(code)) return 'niger_uemoa';
    if (['FRA', 'DEU', 'ESP', 'ITA', 'GBR'].includes(code)) return 'europe';
    return 'global';
  };

  const countryRegion = getRegionForCountry(countryCode);
  const relevantSignals = signals.filter((s) => {
    if (s.countryCode && s.countryCode === countryCode) return true;
    if (countryRegion !== 'global' && s.region && s.region === countryRegion) return true;
    if (s.region === 'global' && s.isGlobal === true) return true;
    return false;
  });

  if (relevantSignals.length < 2) {
    await recordGeminiCall(
      Date.now() - startTime,
      false,
      'Données insuffisantes : moins de 2 signaux collectés disponibles.',
      undefined,
      userUid
    );
    return res.json({
      status: 'insufficient_data',
      message: 'données insuffisantes',
      opportunities: [],
    });
  }

  // 3. N'envoie à Gemini que le titre, la source, le lien, la date et l'extrait réel de l'article
  // Supprime les champs "context" et "immediateArbitragePlay" écrits à la main
  const promptSignalsList = relevantSignals.slice(0, 10).map((s) => ({
    signalId: s.id,
    title: s.headline,
    source: s.sourceName,
    link: s.sourceUrl,
    date: s.publishedAt,
    realArticleExcerpt: s.context || '',
    status: s.status || 'live',
  }));

  const systemPrompt = `Tu es le moteur d'opportunités d'OmniVectis, conçu pour un usage personnel strict.
RÈGLE ABSOLUE : Aucune donnée inventée ni simulée présentée comme réelle. Chaque chiffre doit reposer sur les signaux ci-dessous.
Chaque opportunité doit être reliée UNIQUEMENT et STRICTEMENT aux signaux collectés fournis en entrée.
Tu dois générer entre 2 et 4 opportunités concrètes et pertinentes pour le pays cible (${countryCode}).
Pour chaque opportunité :
1. "title": Titre court et professionnel
2. "type": Soit "numérique" (SaaS, service automatisé, arbitrage de flux, digital), soit "physique" (commerce physique, logistique, agrobusiness, énergie, import-export)
3. "description": Description claire et factuelle
4. "whyItExists": Pourquoi elle existe à cet instant précis selon les faits du signal
5. "confidenceLevel": Soit "faible", "moyen", ou "élevé"
6. "risks": Liste des 2 à 4 risques majeurs réels
7. "invalidationTriggers": Liste des 2 à 3 événements concrets qui invalideraient cette opportunité
8. "targetRevenueLocal": Estimation indicative mensuelle dans la devise du pays, ou laisser vide / null s'il n'y a pas assez d'éléments
9. "estimatedMargin": Estimation indicative de la marge brute, ou laisser vide / null s'il n'y a pas assez d'éléments
10. "sourceSignalIds": Tableau contenant les "signalId" EXACTS des signaux collectés dont cette opportunité est issue. Toute opportunité sans au moins un signalId valide fourni sera rejetée.

S'il n'y a pas assez de faits concrets pour bâtir une opportunité sérieuse, renvoie un tableau vide avec "hasEnoughData": false et "insufficientDataReason": "données insuffisantes".`;

  const genConfig = {
    systemInstruction: systemPrompt,
    thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
    responseMimeType: 'application/json',
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        hasEnoughData: { type: Type.BOOLEAN },
        insufficientDataReason: { type: Type.STRING },
        opportunities: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              type: { type: Type.STRING, enum: ['numérique', 'physique'] },
              description: { type: Type.STRING },
              whyItExists: { type: Type.STRING },
              confidenceLevel: { type: Type.STRING, enum: ['faible', 'moyen', 'élevé'] },
              risks: { type: Type.ARRAY, items: { type: Type.STRING } },
              invalidationTriggers: { type: Type.ARRAY, items: { type: Type.STRING } },
              targetRevenueLocal: { type: Type.STRING },
              estimatedMargin: { type: Type.STRING },
              sourceSignalIds: { type: Type.ARRAY, items: { type: Type.STRING } },
            },
            required: ['title', 'type', 'description', 'whyItExists', 'confidenceLevel', 'risks', 'invalidationTriggers'],
          },
        },
      },
      required: ['hasEnoughData', 'opportunities'],
    },
  };

  try {
    const response = await generateGeminiJson(
      `Pays cible : ${countryCode}\nSignaux collectés :\n${JSON.stringify(promptSignalsList, null, 2)}`,
      genConfig
    );

    const duration = Date.now() - startTime;
    const parsed = extractJsonObject(
      response.text || '{}',
      'Réponse Gemini mal formée lors de la synthèse des opportunités.'
    );

    if (!parsed.hasEnoughData || !parsed.opportunities || parsed.opportunities.length === 0) {
      await recordGeminiCall(duration, true, undefined, { opportunitiesSynthesized: 0 }, userUid);
      return res.json({
        status: 'insufficient_data',
        message: parsed.insufficientDataReason || 'données insuffisantes',
        opportunities: [],
      });
    }

    const validOpps: any[] = [];
    const promptSignalIds = new Set(promptSignalsList.map((s) => s.signalId));

    for (let idx = 0; idx < parsed.opportunities.length; idx++) {
      const opp = parsed.opportunities[idx];
      const citedIds: string[] = Array.isArray(opp.sourceSignalIds) ? opp.sourceSignalIds : [];

      // 1. Ne garde comme sources que les signaux dont l'identifiant est dans sourceSignalIds ET existe dans les signaux fournis
      const matchedCitations = promptSignalsList
        .filter((s) => citedIds.includes(s.signalId) && promptSignalIds.has(s.signalId))
        .map((s) => ({
          signalId: s.signalId,
          headline: s.title,
          sourceName: s.source,
          sourceUrl: s.link,
          publishedAt: s.date,
          status: (s.status as 'live' | 'cache' | 'indisponible') || 'live',
        }));

      // Si une opportunité n'a aucune source valide, rejette-la
      if (matchedCitations.length === 0) {
        continue;
      }

      // 2. Supprime les valeurs de secours de targetRevenueLocal et estimatedMargin. S'ils manquent, affiche "Estimation non fournie".
      const targetRevenue = (typeof opp.targetRevenueLocal === 'string' && opp.targetRevenueLocal.trim().length > 0)
        ? opp.targetRevenueLocal.trim()
        : 'Estimation non fournie';

      const estMargin = (typeof opp.estimatedMargin === 'string' && opp.estimatedMargin.trim().length > 0)
        ? opp.estimatedMargin.trim()
        : 'Estimation non fournie';

      validOpps.push({
        id: `opp-${Date.now()}-${idx}`,
        title: opp.title,
        type: opp.type as 'numérique' | 'physique',
        description: opp.description,
        sourceSignals: matchedCitations,
        whyItExists: opp.whyItExists,
        confidenceLevel: opp.confidenceLevel as 'faible' | 'moyen' | 'élevé',
        risks: opp.risks || [],
        invalidationTriggers: opp.invalidationTriggers || [],
        targetRevenueLocal: targetRevenue,
        estimatedMargin: estMargin,
        countryCode,
        createdAt: new Date().toISOString(),
        hasEnoughData: true,
      });
    }

    if (validOpps.length === 0) {
      await recordGeminiCall(duration, true, undefined, { opportunitiesSynthesized: 0 }, userUid);
      return res.json({
        status: 'insufficient_data',
        message: 'données insuffisantes',
        opportunities: [],
      });
    }

    // Save and log (preserve opportunities for other countries)
    const existing = await getPersistentOpportunities(userUid, countryCode);
    const otherCountries = (await getPersistentOpportunities(userUid, 'all')).filter(
      (e) => e.countryCode !== countryCode
    );
    const merged = [...validOpps, ...existing.filter((e) => !validOpps.some((f: any) => f.title === e.title))];
    await savePersistentOpportunities(userUid, [...merged, ...otherCountries]);

    await recordGeminiCall(duration, true, undefined, { opportunitiesSynthesized: validOpps.length }, userUid);
    await appendAuditLog(userUid, {
      actionType: 'opportunity_generated',
      actor: 'gemini_api',
      description: `${validOpps.length} opportunités synthétisées pour ${countryCode} à partir des signaux réels collectés.`,
      provenanceDetails: `Signaux analysés : ${relevantSignals.length}`,
      status: 'success',
    });

    res.json({
      status: 'ok',
      count: validOpps.length,
      opportunities: merged,
    });
  } catch (err: any) {
    const duration = Date.now() - startTime;
    const formatted = formatGeminiError(err, 'Erreur lors de la synthèse des opportunités.');
    await recordGeminiCall(duration, false, formatted.message, undefined, userUid);
    res.status(formatted.statusCode).json({
      status: 'error',
      error: formatted.message,
    });
  }
});

// ----------------- NUMÉRIQUE : DOSSIER DE LANCEMENT -----------------

app.post('/api/kits/generate-digital', async (req, res) => {
  const userUid = (req as AuthRequest).userUid!;
  const { opportunity, countryCode = 'NER' } = req.body;
  if (!opportunity) return res.status(400).json({ error: 'Opportunité requise' });

  if (!hasConfiguredGeminiKey()) {
    return res.status(503).json({ error: 'Clé GEMINI_API_KEY manquante pour générer le dossier numérique.' });
  }

  const startTime = Date.now();
  const currency = ['NER', 'SEN', 'CIV'].includes(countryCode) ? 'FCFA' : countryCode === 'USA' ? 'USD' : 'EUR';
  const systemPrompt = `Tu es l'ingénieur de lancement d'OmniVectis pour opportunités NUMÉRIQUES.
Génère le dossier de lancement opérationnel complet pour : "${opportunity.title}" dans le pays (${countryCode}).
Devise : ${currency}.
RÈGLE DE PROVENANCE : les tarifs proposés doivent être clairement présentés comme une estimation indicative adaptée au pays cible, sans inventer de statistiques clients passées.
Exigences strictes :
1. "offerAndPricing" : prix local indicatif (ou "Estimation non fournie" si impossible), devise, modèle de facturation, 4 livrables concrets, garantie.
2. "htmlSalesPage" : Page de vente complète en HTML5 avec Tailwind CSS CDN et formulaire de contact.
3. "contentPack" : tagline, post LinkedIn, teaser WhatsApp, angle de preuve.
4. "outreachCopy" : message direct, email de pitch complet, 3 objections et réponses.
5. "followupSequence" : relance J+3, relance J+7, rupture polie J+14.
6. "accountsChecklist" : 4 à 5 comptes/outils réels adaptés à ${countryCode}.
7. "automationActions" : 3 flux d'automatisation réalisables.`;

  try {
    const response = await generateGeminiJson(`Opportunité : ${JSON.stringify(opportunity, null, 2)}`, {
      systemInstruction: systemPrompt,
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          offerAndPricing: {
            type: Type.OBJECT,
            properties: {
              localPrice: { type: Type.STRING },
              currency: { type: Type.STRING },
              billingModel: { type: Type.STRING },
              deliverables: { type: Type.ARRAY, items: { type: Type.STRING } },
              guarantee: { type: Type.STRING },
            },
            required: ['localPrice', 'currency', 'billingModel', 'deliverables', 'guarantee'],
          },
          htmlSalesPage: { type: Type.STRING },
          contentPack: {
            type: Type.OBJECT,
            properties: {
              tagline: { type: Type.STRING },
              linkedinPost: { type: Type.STRING },
              whatsappTeaser: { type: Type.STRING },
              socialProofAngle: { type: Type.STRING },
            },
            required: ['tagline', 'linkedinPost', 'whatsappTeaser', 'socialProofAngle'],
          },
          outreachCopy: {
            type: Type.OBJECT,
            properties: {
              directMessage: { type: Type.STRING },
              emailPitch: { type: Type.STRING },
              objectionHandling: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    objection: { type: Type.STRING },
                    reply: { type: Type.STRING },
                  },
                  required: ['objection', 'reply'],
                },
              },
            },
            required: ['directMessage', 'emailPitch', 'objectionHandling'],
          },
          followupSequence: {
            type: Type.OBJECT,
            properties: {
              day3: { type: Type.STRING },
              day7: { type: Type.STRING },
              day14Breakup: { type: Type.STRING },
            },
            required: ['day3', 'day7', 'day14Breakup'],
          },
          accountsChecklist: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                accountName: { type: Type.STRING },
                description: { type: Type.STRING },
              },
              required: ['accountName', 'description'],
            },
          },
          automationActions: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                tool: { type: Type.STRING },
                description: { type: Type.STRING },
                setupDifficulty: { type: Type.STRING, enum: ['rapide', 'moyen'] },
              },
              required: ['title', 'tool', 'description', 'setupDifficulty'],
            },
          },
        },
        required: [
          'offerAndPricing',
          'htmlSalesPage',
          'contentPack',
          'outreachCopy',
          'followupSequence',
          'accountsChecklist',
          'automationActions',
        ],
      },
    });

    const duration = Date.now() - startTime;
    const parsed = extractJsonObject(
      response.text || '{}',
      'Réponse Gemini mal formée pour le dossier numérique.'
    );

    if (!parsed?.offerAndPricing || !parsed?.htmlSalesPage || !parsed?.outreachCopy) {
      throw new Error('Réponse Gemini incomplète pour le dossier numérique.');
    }

    const kitData = {
      opportunityId: opportunity.id,
      opportunityTitle: opportunity.title,
      offerAndPricing: {
        localPrice: parsed.offerAndPricing.localPrice?.trim() || 'Estimation non fournie',
        currency: parsed.offerAndPricing.currency?.trim() || currency,
        billingModel: parsed.offerAndPricing.billingModel?.trim() || 'Estimation non fournie',
        deliverables: Array.isArray(parsed.offerAndPricing.deliverables) ? parsed.offerAndPricing.deliverables : [],
        guarantee: parsed.offerAndPricing.guarantee?.trim() || 'Non spécifiée',
      },
      htmlSalesPage: parsed.htmlSalesPage,
      contentPack: parsed.contentPack,
      outreachCopy: parsed.outreachCopy,
      followupSequence: parsed.followupSequence,
      accountsChecklist: (Array.isArray(parsed.accountsChecklist) ? parsed.accountsChecklist : []).map((a: any, i: number) => ({
        id: `acc-${i}`,
        status: 'todo',
        ...a,
      })),
      automationActions: Array.isArray(parsed.automationActions) ? parsed.automationActions : [],
    };

    await savePersistentKit(userUid, opportunity.id, { digital: kitData });
    await recordGeminiCall(duration, true, undefined, { kitsGenerated: 1 }, userUid);

    await addValidationItem(userUid, {
      title: `Message de prospection LinkedIn - ${opportunity.title}`,
      category: 'prospection_message',
      targetRecipient: 'Directeurs et Décideurs ciblés',
      contentPayload: kitData.outreachCopy.directMessage,
      sourceOpportunityTitle: opportunity.title,
      countryCode,
    });

    await addValidationItem(userUid, {
      title: `Email de cadrage B2B - ${opportunity.title}`,
      category: 'prospection_message',
      targetRecipient: 'Comptabilité & Direction Générale',
      contentPayload: kitData.outreachCopy.emailPitch,
      sourceOpportunityTitle: opportunity.title,
      countryCode,
    });

    await appendAuditLog(userUid, {
      actionType: 'kit_generated',
      actor: 'gemini_api',
      description: `Dossier de lancement numérique généré pour : ${opportunity.title}`,
      provenanceDetails: `Offre indicative : ${kitData.offerAndPricing.localPrice}`,
      status: 'success',
    });

    res.json({ status: 'ok', kit: kitData });
  } catch (err: any) {
    const duration = Date.now() - startTime;
    const formatted = formatGeminiError(err, 'Erreur lors de la génération du dossier numérique.');
    await recordGeminiCall(duration, false, formatted.message, undefined, userUid);
    res.status(formatted.statusCode).json({ error: formatted.message });
  }
});

// ----------------- PHYSIQUE : PLAN D'EXPLOITATION OPÉRATIONNEL -----------------

app.post('/api/kits/generate-physical', async (req, res) => {
  const userUid = (req as AuthRequest).userUid!;
  const { opportunity, countryCode = 'NER' } = req.body;
  if (!opportunity) return res.status(400).json({ error: 'Opportunité requise' });

  if (!hasConfiguredGeminiKey()) {
    return res.status(503).json({ error: 'Clé GEMINI_API_KEY manquante pour générer le plan physique.' });
  }

  const startTime = Date.now();
  const currency = ['NER', 'SEN', 'CIV'].includes(countryCode) ? 'FCFA' : countryCode === 'USA' ? 'USD' : 'EUR';

  const systemPrompt = `Tu es l'expert en exploitation d'entreprises physiques pour OmniVectis.
Génère le plan d'exploitation opérationnel complet pour : "${opportunity.title}" dans le pays (${countryCode}).
Devise : ${currency}.
RÈGLE DE PROVENANCE : Les montants budgétaires sont des estimations indicatives modifiables par l'utilisateur. N'invente pas de faux fournisseurs précis si tu ne les connais pas ; indique plutôt le type de partenaire ou pôle commercial réel du pays.
Exigences strictes :
1. "investmentBudget" : Budget initial détaillé avec hypothèses modifiables (id, category, label, amount, isEditable=true, note), workingCapitalReserve et totalInitial.
2. "localSuppliersAndPartners" : 3 à 5 types de fournisseurs/partenaires du pays cible.
3. "regulatoryAuthorizations" : 4 étapes d'autorisations administratives du pays.
4. "supplyChainAndLogistics" : itinéraire de transport, conditions de stockage, leadTimeDays, safetyStockUnits.
5. "implementationTimeline" : planning sur 8 semaines (4 jalons).
6. "breakEvenAnalysis" : unitSalePrice, unitCost, unitGrossMargin, monthlyFixedCosts, breakEvenUnits, breakEvenRevenue.
7. "risksAndMitigation" : 3 risques opérationnels concrets et atténuation.`;

  try {
    const response = await generateGeminiJson(`Opportunité physique : ${JSON.stringify(opportunity, null, 2)}`, {
      systemInstruction: systemPrompt,
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          investmentBudget: {
            type: Type.OBJECT,
            properties: {
              totalInitial: { type: Type.NUMBER },
              currency: { type: Type.STRING },
              workingCapitalReserve: { type: Type.NUMBER },
              hypotheses: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    id: { type: Type.STRING },
                    category: { type: Type.STRING },
                    label: { type: Type.STRING },
                    amount: { type: Type.NUMBER },
                    isEditable: { type: Type.BOOLEAN },
                    note: { type: Type.STRING },
                  },
                  required: ['id', 'category', 'label', 'amount', 'isEditable', 'note'],
                },
              },
            },
            required: ['totalInitial', 'currency', 'workingCapitalReserve', 'hypotheses'],
          },
          localSuppliersAndPartners: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                name: { type: Type.STRING },
                role: { type: Type.STRING },
                location: { type: Type.STRING },
                contactGuide: { type: Type.STRING },
              },
              required: ['name', 'role', 'location', 'contactGuide'],
            },
          },
          regulatoryAuthorizations: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                stepNumber: { type: Type.INTEGER },
                authority: { type: Type.STRING },
                requirement: { type: Type.STRING },
                estimatedCost: { type: Type.STRING },
                delay: { type: Type.STRING },
              },
              required: ['stepNumber', 'authority', 'requirement', 'estimatedCost', 'delay'],
            },
          },
          supplyChainAndLogistics: {
            type: Type.OBJECT,
            properties: {
              transportRoute: { type: Type.STRING },
              storageConditions: { type: Type.STRING },
              leadTimeDays: { type: Type.NUMBER },
              safetyStockUnits: { type: Type.NUMBER },
            },
            required: ['transportRoute', 'storageConditions', 'leadTimeDays', 'safetyStockUnits'],
          },
          implementationTimeline: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                week: { type: Type.STRING },
                milestone: { type: Type.STRING },
                criticalAction: { type: Type.STRING },
              },
              required: ['week', 'milestone', 'criticalAction'],
            },
          },
          breakEvenAnalysis: {
            type: Type.OBJECT,
            properties: {
              unitSalePrice: { type: Type.NUMBER },
              unitCost: { type: Type.NUMBER },
              unitGrossMargin: { type: Type.NUMBER },
              monthlyFixedCosts: { type: Type.NUMBER },
              breakEvenUnits: { type: Type.NUMBER },
              breakEvenRevenue: { type: Type.NUMBER },
            },
            required: ['unitSalePrice', 'unitCost', 'unitGrossMargin', 'monthlyFixedCosts', 'breakEvenUnits', 'breakEvenRevenue'],
          },
          risksAndMitigation: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                risk: { type: Type.STRING },
                mitigationStrategy: { type: Type.STRING },
              },
              required: ['risk', 'mitigationStrategy'],
            },
          },
        },
        required: [
          'investmentBudget',
          'localSuppliersAndPartners',
          'regulatoryAuthorizations',
          'supplyChainAndLogistics',
          'implementationTimeline',
          'breakEvenAnalysis',
          'risksAndMitigation',
        ],
      },
    });

    const duration = Date.now() - startTime;
    const parsed = extractJsonObject(
      response.text || '{}',
      'Réponse Gemini mal formée pour le plan d’exploitation physique.'
    );

    if (!parsed?.investmentBudget || !parsed?.breakEvenAnalysis) {
      throw new Error('Réponse Gemini incomplète pour le plan d exploitation physique.');
    }

    const hypotheses = Array.isArray(parsed.investmentBudget.hypotheses)
      ? parsed.investmentBudget.hypotheses.map((h: any, idx: number) => ({
          id: h.id || `hyp-${idx + 1}`,
          category: h.category || 'Poste budgétaire',
          label: h.label || 'Estimation',
          amount: Number(h.amount) || 0,
          isEditable: true,
          note: h.note || 'Estimation indicative modifiable',
        }))
      : [];

    const totalInitial = hypotheses.reduce((sum: number, h: any) => sum + Number(h.amount || 0), 0);

    const planData = {
      opportunityId: opportunity.id,
      opportunityTitle: opportunity.title,
      investmentBudget: {
        totalInitial,
        currency: parsed.investmentBudget.currency || currency,
        hypotheses,
        workingCapitalReserve: Number(parsed.investmentBudget.workingCapitalReserve) || 0,
      },
      localSuppliersAndPartners: Array.isArray(parsed.localSuppliersAndPartners) ? parsed.localSuppliersAndPartners : [],
      regulatoryAuthorizations: Array.isArray(parsed.regulatoryAuthorizations) ? parsed.regulatoryAuthorizations : [],
      supplyChainAndLogistics: parsed.supplyChainAndLogistics,
      implementationTimeline: Array.isArray(parsed.implementationTimeline) ? parsed.implementationTimeline : [],
      breakEvenAnalysis: parsed.breakEvenAnalysis,
      risksAndMitigation: Array.isArray(parsed.risksAndMitigation) ? parsed.risksAndMitigation : [],
    };

    await savePersistentKit(userUid, opportunity.id, { physical: planData });
    await recordGeminiCall(duration, true, undefined, { kitsGenerated: 1 }, userUid);

    if (planData.regulatoryAuthorizations.length > 0) {
      const firstStep = planData.regulatoryAuthorizations[0];
      await addValidationItem(userUid, {
        title: `Démarche administrative : ${firstStep.authority} - ${opportunity.title}`,
        category: 'administrative_step',
        targetRecipient: firstStep.authority,
        contentPayload: `${firstStep.requirement} (Coût indicatif : ${firstStep.estimatedCost}, Délai : ${firstStep.delay})`,
        sourceOpportunityTitle: opportunity.title,
        countryCode,
      });
    }

    await appendAuditLog(userUid, {
      actionType: 'kit_generated',
      actor: 'gemini_api',
      description: `Plan d exploitation physique généré pour : ${opportunity.title}`,
      provenanceDetails: `Budget indicatif calculé : ${planData.investmentBudget.totalInitial.toLocaleString()} ${currency}`,
      status: 'success',
    });

    res.json({ status: 'ok', plan: planData });
  } catch (err: any) {
    const duration = Date.now() - startTime;
    const formatted = formatGeminiError(err, 'Erreur lors de la génération du plan d’exploitation.');
    await recordGeminiCall(duration, false, formatted.message, undefined, userUid);
    res.status(formatted.statusCode).json({ error: formatted.message });
  }
});

app.get('/api/kits/:oppId', async (req, res) => {
  try {
    const userUid = (req as AuthRequest).userUid!;
    const oppId = req.params.oppId;
    const kits = await getPersistentKits(userUid);
    res.json({ status: 'ok', kit: kits[oppId] || {} });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Erreur lors du chargement du dossier.' });
  }
});

app.put('/api/kits/:oppId/physical', async (req, res) => {
  try {
    const userUid = (req as AuthRequest).userUid!;
    const oppId = req.params.oppId;
    const updatedPlan = req.body;
    if (!updatedPlan) return res.status(400).json({ error: 'Plan requis' });

    await savePersistentKit(userUid, oppId, { physical: updatedPlan });
    await appendAuditLog(userUid, {
      actionType: 'hypothesis_updated',
      actor: 'utilisateur',
      description: `Hypothèses du plan d exploitation physique mises à jour manuellement pour l opportunité : ${updatedPlan.opportunityTitle || oppId}`,
      provenanceDetails: `Nouveau budget initial : ${updatedPlan.investmentBudget?.totalInitial?.toLocaleString()} ${updatedPlan.investmentBudget?.currency}`,
      status: 'success',
    });

    res.json({ status: 'ok', plan: updatedPlan });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Erreur lors de la mise à jour du plan.' });
  }
});

// ----------------- REAL DELIVERY CHANNELS & FILE "À VALIDER" -----------------

app.get('/api/delivery/status', (req, res) => {
  res.json({
    status: 'ok',
    channels: getDeliveryChannelStatus(),
  });
});

app.get('/api/validation', async (req, res) => {
  try {
    const userUid = (req as AuthRequest).userUid!;
    const queue = await getValidationQueue(userUid);
    res.json({ status: 'ok', items: queue });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Erreur lors du chargement de la file de validation.' });
  }
});

app.post('/api/validation', async (req, res) => {
  try {
    const userUid = (req as AuthRequest).userUid!;
    const {
      title,
      category,
      targetRecipient,
      contentPayload,
      sourceOpportunityTitle,
      countryCode,
      deliveryChannel,
      deliveryTarget,
      deliverySubject,
    } = req.body;
    if (!title || !contentPayload) {
      return res.status(400).json({ error: 'Titre et contenu requis' });
    }
    const validChannels = new Set(['email', 'whatsapp', 'webhook', 'none']);
    const resolvedChannel =
      typeof deliveryChannel === 'string' && validChannels.has(deliveryChannel)
        ? (deliveryChannel as 'email' | 'whatsapp' | 'webhook' | 'none')
        : undefined;

    const item = await addValidationItem(userUid, {
      title,
      category: category || 'prospection_message',
      targetRecipient,
      contentPayload,
      sourceOpportunityTitle: sourceOpportunityTitle || 'Action manuelle',
      countryCode: countryCode || 'NER',
      deliveryChannel: resolvedChannel,
      deliveryTarget: typeof deliveryTarget === 'string' ? deliveryTarget : undefined,
      deliverySubject: typeof deliverySubject === 'string' ? deliverySubject : undefined,
    });
    res.json({ status: 'ok', item });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Erreur lors de l ajout en file de validation.' });
  }
});

app.put('/api/validation/:id', async (req, res) => {
  try {
    const userUid = (req as AuthRequest).userUid!;
    const { status, reviewNotes, sendNow, deliveryChannel, deliveryTarget, deliverySubject } = req.body || {};
    if (!['valide', 'rejete'].includes(status)) {
      return res.status(400).json({ error: 'Statut valide ou rejete requis' });
    }

    const existing = await getValidationItemById(userUid, req.params.id);
    if (!existing) {
      return res.status(404).json({ error: 'Élément introuvable' });
    }

    if (
      status === 'valide' &&
      sendNow === true &&
      deliveryChannel &&
      deliveryChannel !== 'none'
    ) {
      const channel = deliveryChannel as DeliveryChannel;
      const recipient = (deliveryTarget || existing.targetRecipient || '').trim();
      const subject = (deliverySubject || existing.title).trim();

      const dispatchResult = await dispatchValidatedMessage({
        channel,
        recipient,
        subject,
        content: existing.contentPayload,
        metadata: {
          validationItemId: existing.id,
          title: existing.title,
          countryCode: existing.countryCode,
          sourceOpportunityTitle: existing.sourceOpportunityTitle,
        },
      });

      if (!dispatchResult.success) {
        const failedItem = await updateValidationDelivery(userUid, existing.id, {
          deliveryChannel: channel,
          deliveryStatus: 'failed',
          deliveryTarget: recipient || undefined,
          deliverySubject: subject || undefined,
          deliveryProvider: dispatchResult.provider,
          deliveryError: dispatchResult.error,
        });
        await appendAuditLog(userUid, {
          actionType: 'delivery_failed',
          actor: 'agent_serveur',
          description: `Échec de l’envoi (${channel}) pour « ${existing.title} » : ${dispatchResult.error}`,
          provenanceDetails: `Destinataire : ${recipient || 'non renseigné'} | Fournisseur : ${dispatchResult.provider}`,
          status: 'error',
        });
        return res.status(422).json({
          status: 'error',
          error: dispatchResult.error || 'Échec de l’envoi réel.',
          item: failedItem,
          delivery: dispatchResult,
        });
      }

      await updateValidationStatus(userUid, existing.id, 'valide', reviewNotes);
      const deliveredItem = await updateValidationDelivery(userUid, existing.id, {
        deliveryChannel: channel,
        deliveryStatus: 'sent',
        deliveryTarget: recipient,
        deliverySubject: subject,
        deliveryProvider: dispatchResult.provider,
        deliveryMessageId: dispatchResult.messageId,
        deliveryError: '',
        deliveredAt: new Date().toISOString(),
      });

      await appendAuditLog(userUid, {
        actionType: channel === 'email' ? 'email_sent' : 'message_sent',
        actor: 'utilisateur',
        description: `${channel === 'email' ? 'E-mail' : channel === 'whatsapp' ? 'Message WhatsApp' : 'Webhook'} envoyé réellement à ${recipient || 'destinataire webhook'} (${existing.title}).`,
        provenanceDetails: `Fournisseur : ${dispatchResult.provider}${dispatchResult.messageId ? ` · ID : ${dispatchResult.messageId}` : ''}`,
        status: 'success',
      });

      return res.json({ status: 'ok', item: deliveredItem, delivery: dispatchResult });
    }

    const updated = await updateValidationStatus(userUid, req.params.id, status, reviewNotes);
    if (!updated) return res.status(404).json({ error: 'Élément introuvable' });
    res.json({ status: 'ok', item: updated });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Erreur lors de la mise à jour de validation.' });
  }
});

app.post('/api/validation/:id/send', async (req, res) => {
  try {
    const userUid = (req as AuthRequest).userUid!;
    const { deliveryChannel, deliveryTarget, deliverySubject, reviewNotes } = req.body || {};

    if (!['email', 'whatsapp', 'webhook'].includes(deliveryChannel)) {
      return res.status(400).json({ error: 'Canal d’envoi valide requis (email, whatsapp ou webhook).' });
    }

    const existing = await getValidationItemById(userUid, req.params.id);
    if (!existing) {
      return res.status(404).json({ error: 'Élément introuvable' });
    }

    const channel = deliveryChannel as DeliveryChannel;
    const recipient = (deliveryTarget || existing.deliveryTarget || existing.targetRecipient || '').trim();
    const subject = (deliverySubject || existing.deliverySubject || existing.title).trim();

    const dispatchResult = await dispatchValidatedMessage({
      channel,
      recipient,
      subject,
      content: existing.contentPayload,
      metadata: {
        validationItemId: existing.id,
        title: existing.title,
        countryCode: existing.countryCode,
        sourceOpportunityTitle: existing.sourceOpportunityTitle,
      },
    });

    if (!dispatchResult.success) {
      const failedItem = await updateValidationDelivery(userUid, existing.id, {
        deliveryChannel: channel,
        deliveryStatus: 'failed',
        deliveryTarget: recipient || undefined,
        deliverySubject: subject || undefined,
        deliveryProvider: dispatchResult.provider,
        deliveryError: dispatchResult.error,
      });
      await appendAuditLog(userUid, {
        actionType: 'delivery_failed',
        actor: 'agent_serveur',
        description: `Échec de l’envoi (${channel}) pour « ${existing.title} » : ${dispatchResult.error}`,
        provenanceDetails: `Destinataire : ${recipient || 'non renseigné'} | Fournisseur : ${dispatchResult.provider}`,
        status: 'error',
      });
      return res.status(422).json({
        status: 'error',
        error: dispatchResult.error || 'Échec de l’envoi réel.',
        item: failedItem,
        delivery: dispatchResult,
      });
    }

    if (existing.status !== 'valide') {
      await updateValidationStatus(userUid, existing.id, 'valide', reviewNotes);
    }

    const deliveredItem = await updateValidationDelivery(userUid, existing.id, {
      deliveryChannel: channel,
      deliveryStatus: 'sent',
      deliveryTarget: recipient,
      deliverySubject: subject,
      deliveryProvider: dispatchResult.provider,
      deliveryMessageId: dispatchResult.messageId,
      deliveryError: '',
      deliveredAt: new Date().toISOString(),
    });

    await appendAuditLog(userUid, {
      actionType: channel === 'email' ? 'email_sent' : 'message_sent',
      actor: 'utilisateur',
      description: `${channel === 'email' ? 'E-mail' : channel === 'whatsapp' ? 'Message WhatsApp' : 'Webhook'} envoyé réellement à ${recipient || 'destinataire webhook'} (${existing.title}).`,
      provenanceDetails: `Fournisseur : ${dispatchResult.provider}${dispatchResult.messageId ? ` · ID : ${dispatchResult.messageId}` : ''}`,
      status: 'success',
    });

    res.json({ status: 'ok', item: deliveredItem, delivery: dispatchResult });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Erreur lors de l’envoi réel.' });
  }
});

// ----------------- JOURNAL DE TOUTES LES ACTIONS (Audit Log) -----------------

app.get('/api/audit', async (req, res) => {
  try {
    const userUid = (req as AuthRequest).userUid!;
    const log = await getAuditLog(userUid);
    res.json({ status: 'ok', entries: log });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Erreur lors du chargement du journal d’audit.' });
  }
});

// ----------------- MODULE ENCAISSEMENTS RÉELS (Ventes Réelles vs Prévisions) -----------------

app.get('/api/sales', async (req, res) => {
  try {
    const userUid = (req as AuthRequest).userUid!;
    const sales = await getRealSales(userUid);
    res.json({ status: 'ok', sales });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Erreur lors du chargement des encaissements.' });
  }
});

app.post('/api/sales', async (req, res) => {
  try {
    const userUid = (req as AuthRequest).userUid!;
    const { clientName, opportunityTitle, amount, currency, date, status, paymentMethod, notes, reference } = req.body;
    if (!clientName || !amount) {
      return res.status(400).json({ error: 'Client et montant requis' });
    }
    const sale = await addRealSale(userUid, {
      clientName,
      opportunityTitle: opportunityTitle || 'Vente directe',
      amount: Number(amount) || 0,
      currency: currency || 'XOF',
      date: date || new Date().toISOString().split('T')[0],
      status: status || 'encaisse',
      paymentMethod: paymentMethod || 'Airtel Money / Mobile Money',
      notes,
      reference,
    });
    res.json({ status: 'ok', sale });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Erreur lors de l’enregistrement de la vente.' });
  }
});

app.patch('/api/sales/:id', async (req, res) => {
  try {
    const userUid = (req as AuthRequest).userUid!;
    const { clientName, opportunityTitle, amount, currency, date, status, paymentMethod, notes, reference } = req.body || {};

    const patch: Record<string, unknown> = {};
    if (typeof clientName === 'string' && clientName.trim()) patch.clientName = clientName.trim();
    if (typeof opportunityTitle === 'string' && opportunityTitle.trim()) patch.opportunityTitle = opportunityTitle.trim();
    if (amount !== undefined && !Number.isNaN(Number(amount))) patch.amount = Number(amount);
    if (typeof currency === 'string' && ['XOF', 'EUR', 'USD'].includes(currency)) patch.currency = currency;
    if (typeof date === 'string' && date.trim()) patch.date = date.trim();
    if (typeof status === 'string' && ['encaisse', 'en_attente', 'annule'].includes(status)) patch.status = status;
    if (typeof paymentMethod === 'string' && paymentMethod.trim()) patch.paymentMethod = paymentMethod.trim();
    if (typeof notes === 'string') patch.notes = notes;
    if (typeof reference === 'string') patch.reference = reference;

    const updated = await updateRealSale(userUid, req.params.id, patch);
    if (!updated) {
      return res.status(404).json({ error: 'Écriture de vente introuvable.' });
    }
    res.json({ status: 'ok', sale: updated });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Erreur lors de la mise à jour de la vente.' });
  }
});

app.delete('/api/sales/:id', async (req, res) => {
  try {
    const userUid = (req as AuthRequest).userUid!;
    const ok = await deleteRealSale(userUid, req.params.id);
    res.json({ status: ok ? 'ok' : 'error' });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Erreur lors de la suppression de la vente.' });
  }
});

// ----------------- PROFIL ENTREPRISE & COORDONNÉES DE FACTURATION (PostgreSQL) -----------------

app.get('/api/profile', async (req, res) => {
  try {
    const userUid = (req as AuthRequest).userUid!;
    const profile = await getCompanyProfile(userUid);
    res.json({ status: 'ok', profile });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Erreur lors du chargement du profil entreprise.' });
  }
});

app.put('/api/profile', async (req, res) => {
  try {
    const userUid = (req as AuthRequest).userUid!;
    const profile = await saveCompanyProfile(userUid, req.body || {});
    res.json({ status: 'ok', profile });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Erreur lors de la sauvegarde du profil entreprise.' });
  }
});

// ----------------- REAL PROSPECTS & ENTERPRISES DISCOVERY (Google Search Grounding + PostgreSQL) -----------------

const COUNTRY_NAME_MAP: Record<string, string> = {
  NER: 'Niger',
  SEN: 'Sénégal',
  CIV: "Côte d'Ivoire",
  FRA: 'France',
  USA: 'États-Unis',
};

const VALID_SIGNAL_TYPES = new Set([
  'appel_offres',
  'recrutement',
  'expansion',
  'publication',
  'entreprise_locale',
]);

const VALID_PROSPECT_STATUSES = new Set([
  'a_contacter',
  'en_validation',
  'contacte',
  'client_gagne',
  'ignore',
]);

function sanitizePublicContact(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const lower = trimmed.toLowerCase();
  if (
    lower.includes('exemple') ||
    lower.includes('example.com') ||
    lower.includes('non disponible') ||
    lower.includes('inconnu') ||
    lower.includes('n/a') ||
    lower.includes('xxxx')
  ) {
    return '';
  }
  return trimmed;
}

function sanitizeHttpUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!/^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(trimmed)) return '';
  if (trimmed.toLowerCase().includes('example.com')) return '';
  return trimmed;
}

app.get('/api/prospects', async (req, res) => {
  try {
    const userUid = (req as AuthRequest).userUid!;
    const prospects = await getRealProspects(userUid);
    res.json({ status: 'ok', prospects });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Erreur lors du chargement des prospects réels.' });
  }
});

app.post('/api/prospects/discover', async (req, res) => {
  const userUid = (req as AuthRequest).userUid!;
  const {
    opportunityTitle,
    offerDescription,
    countryCode = 'NER',
    cityOrZone,
    signalFocus = 'all',
  } = req.body || {};

  if (!opportunityTitle || typeof opportunityTitle !== 'string' || !opportunityTitle.trim()) {
    return res.status(400).json({ error: 'Veuillez indiquer une idée ou offre à proposer.' });
  }

  if (!hasConfiguredGeminiKey()) {
    return res.status(503).json({
      error: 'Clé GEMINI_API_KEY manquante côté serveur pour rechercher des entreprises réelles.',
    });
  }

  const startTime = Date.now();
  const countryName = COUNTRY_NAME_MAP[countryCode] || countryCode;
  const resolvedZone =
    typeof cityOrZone === 'string' && cityOrZone.trim()
      ? cityOrZone.trim()
      : countryCode === 'NER'
      ? 'Niamey, Niger'
      : countryName;

  const focusInstruction =
    signalFocus === 'appel_offres'
      ? 'Priorise les appels d’offres, marchés publics, consultations de fournisseurs et demandes de devis récentes.'
      : signalFocus === 'recrutement'
      ? 'Priorise les entreprises/ONG qui recrutent ou créent de nouveaux pôles liés à ce besoin.'
      : signalFocus === 'expansion'
      ? 'Priorise les entreprises en croissance, ouvertures de filiales, levées de fonds ou lancements de nouveaux projets.'
      : signalFocus === 'publication'
      ? 'Priorise les publications récentes (communiqués, articles économiques, annonces LinkedIn ou presse locale) révélant un besoin.'
      : 'Combine appels d’offres, publications récentes, recrutements, projets en expansion et entreprises locales pertinentes.';

  const prompt = `Tu es un analyste B2B senior chargé d'identifier des ENTREPRISES, ONG ou ORGANISATIONS RÉELLES à contacter grâce à la recherche Google en direct.

OFFRE / IDÉE À PROPOSER :
- Titre : ${opportunityTitle.trim()}
- Description : ${typeof offerDescription === 'string' && offerDescription.trim() ? offerDescription.trim() : opportunityTitle.trim()}
- Zone géographique ciblée : ${resolvedZone} (${countryName})
- Angle de recherche : ${focusInstruction}

RÈGLES STRICTES D'INTÉGRITÉ (ZERO HALLUCINATION) :
1. Utilise OBLIGATOIREMENT l'outil Google Search pour trouver entre 4 et 6 entreprises, commerces, établissements ou organisations RÉELS situés dans la zone "${resolvedZone}" (ou opérant activement dans ce pays) qui peuvent avoir besoin de cette offre (ex. pour une solution de livraison/trajets : inclure aussi restaurants, hôtels, pharmacies, supermarchés, sociétés de transport ou e-commerce, pas seulement un seul sous-secteur).
2. N'INVENTE JAMAIS un nom d'entreprise, un e-mail, un numéro de téléphone ou une URL. Si un e-mail ou téléphone public n'apparaît pas explicitement dans les résultats de recherche, laisse "publicContact": "" (chaîne vide).
3. Pour chaque prospect, explique concrètement la situation ou activité réelle observée et pourquoi votre offre répond directement à ce besoin.
4. Rédige un objet d'e-mail ("suggestedSubject") et un message d'approche personnalisé en français ("suggestedPitch") qui mentionne explicitement leur activité réelle sans promesse mensongère.

Réponds UNIQUEMENT avec un objet JSON valide (sans texte hors JSON) de la forme :
{
  "prospects": [
    {
      "companyName": "Nom réel exact de l'entreprise ou organisation",
      "sectorOrActivity": "Secteur / activité principale",
      "location": "Ville, Pays",
      "signalType": "appel_offres | recrutement | expansion | publication | entreprise_locale",
      "detectedSituation": "Fait réel, publication, appel d'offres, recrutement ou situation observée dans les résultats web",
      "whyTheyNeedYou": "Lien concret avec l'offre proposée",
      "publicContact": "Email ou téléphone public UNIQUEMENT s'il figure dans la source web, sinon chaîne vide",
      "websiteUrl": "URL officielle trouvée ou chaîne vide",
      "sourceTitle": "Titre de l'article, annonce ou page source",
      "sourceUrl": "URL réelle issue de la recherche",
      "suggestedSubject": "Objet court et professionnel pour les contacter",
      "suggestedPitch": "Message de prospection personnalisé prêt à relire (e-mail ou WhatsApp)"
    }
  ]
}`;

  try {
    const searchSystemInstruction =
      'Tu réponds uniquement par un objet JSON valide UTF-8 contenant la clé "prospects", sans aucun texte explicatif avant ou après le JSON. Utilise exclusivement les faits trouvés via Google Search et n’invente jamais de nom d’entreprise, d’e-mail ou de numéro de téléphone.';

    let cleanedItems: any[] = [];
    let verifiedGroundingSources: { title: string; uri: string }[] = [];
    let discoveryMode: 'google_search_grounding' | 'real_sources_ai' | 'real_sources_direct' =
      'google_search_grounding';
    let usedGeminiCall = false;

    // Stage A: Try Gemini Google Search Grounding (bounded to 8s; skipped during 30m cooldown if quota=0)
    if (Date.now() >= searchGroundingBlockedUntil) {
      try {
        const response = await withTimeout(
          ai.models.generateContent({
            model: 'gemini-4-hydrogen',
            contents: prompt,
            config: {
              systemInstruction: searchSystemInstruction,
              tools: [{ googleSearch: {} }],
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            },
          }),
          14000,
          'Google Search Grounding'
        );
        usedGeminiCall = true;
        const rawText = response.text || '';
        const parsed = extractJsonObject(rawText);
        const rawList = Array.isArray(parsed?.prospects) ? parsed.prospects : [];

        const groundingChunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
        const seenUris = new Set<string>();
        for (const chunk of groundingChunks) {
          const uri = sanitizeHttpUrl(chunk?.web?.uri);
          if (uri && !seenUris.has(uri)) {
            seenUris.add(uri);
            verifiedGroundingSources.push({
              title: (chunk?.web?.title || uri).toString().trim(),
              uri,
            });
          }
        }

        cleanedItems = rawList
          .filter((p: any) => p && typeof p.companyName === 'string' && p.companyName.trim().length > 1)
          .slice(0, 6)
          .map((p: any, idx: number) => {
            const signalType = VALID_SIGNAL_TYPES.has(p.signalType)
              ? p.signalType
              : 'entreprise_locale';
            const fallbackSource = verifiedGroundingSources[idx] || verifiedGroundingSources[0];
            const explicitSourceUrl = sanitizeHttpUrl(p.sourceUrl);
            return {
              companyName: p.companyName.trim(),
              sectorOrActivity: (p.sectorOrActivity || 'Entreprise / Organisation').toString().trim(),
              location: (p.location || resolvedZone).toString().trim(),
              countryCode: (COUNTRY_NAME_MAP[countryCode] ? countryCode : 'NER') as any,
              opportunityTitle: opportunityTitle.trim(),
              signalType,
              detectedSituation: (p.detectedSituation || 'Situation détectée via recherche web.').toString().trim(),
              whyTheyNeedYou: (p.whyTheyNeedYou || 'Besoin identifié en lien avec votre offre.').toString().trim(),
              publicContact: sanitizePublicContact(p.publicContact),
              websiteUrl: sanitizeHttpUrl(p.websiteUrl),
              sourceTitle: (p.sourceTitle || fallbackSource?.title || 'Source web Google Search').toString().trim(),
              sourceUrl: explicitSourceUrl || fallbackSource?.uri || '',
              groundingSources: verifiedGroundingSources.slice(0, 5),
              suggestedSubject: (p.suggestedSubject || `Proposition concernant ${opportunityTitle.trim()}`).toString().trim(),
              suggestedPitch: (p.suggestedPitch || '').toString().trim(),
              status: 'a_contacter' as const,
              notes: '',
            };
          });
      } catch (groundingErr: any) {
        const msg = String(groundingErr?.message || '');
        if (groundingErr?.status === 429 || msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) {
          searchGroundingBlockedUntil = Date.now() + 30 * 60 * 1000;
        }
        console.info('Google Search Grounding fallback to live public sources:', msg.slice(0, 160));
      }
    }

    // Stage B & C: Real Multi-Source Web/Directory Harvest (World Bank Procurement, OpenStreetMap, Google/Bing News RSS)
    if (cleanedItems.length === 0) {
      let extraBuyerCategories: string[] = [];
      try {
        const plannerRes = await withTimeout(
          ai.models.generateContent({
            model: 'gemini-3.1-flash-lite',
            contents: `Offre : "${opportunityTitle.trim()}". Précisions : "${typeof offerDescription === 'string' ? offerDescription.trim() : ''}".
Liste 6 à 8 mots simples d'un seul mot en français désignant les types d'entreprises locales clientes possibles dans un annuaire (ex: restaurant, hotel, pharmacie, supermarche, transport, logistique, clinique, boulangerie, boutique, immobilier). Retourne uniquement JSON {"categories": ["..."]}.`,
            config: {
              responseMimeType: 'application/json',
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            },
          }),
          3500,
          'Planificateur secteurs clients'
        );
        const parsedCat = extractJsonObject(plannerRes.text || '{}');
        if (Array.isArray(parsedCat?.categories)) {
          extraBuyerCategories = parsedCat.categories
            .filter((c: unknown) => typeof c === 'string' && c.trim().length >= 3)
            .slice(0, 8);
        }
      } catch {
        // Fallback smoothly to deterministic SECTOR_EXPANSIONS in prospectSearchService
      }

      const harvested = await harvestRealProspectCandidates({
        opportunityTitle: opportunityTitle.trim(),
        offerDescription: typeof offerDescription === 'string' ? offerDescription.trim() : '',
        countryCode: (COUNTRY_NAME_MAP[countryCode] ? countryCode : 'NER') as any,
        cityOrZone: resolvedZone,
        signalFocus,
        extraBuyerCategories,
      });

      const candidates = harvested.candidates;
      verifiedGroundingSources = harvested.groundingSources;

      if (candidates.length > 0) {
        const candidateByIndex = new Map<number, HarvestedProspectCandidate>();
        const compactCandidates = candidates.slice(0, 20).map((c, idx) => {
          candidateByIndex.set(idx, c);
          return {
            index: idx,
            companyName: c.companyName,
            sectorOrActivity: c.sectorOrActivity,
            location: c.location,
            signalType: c.signalType,
            detectedSituation: c.detectedSituation,
            publicContact: c.publicContact,
            websiteUrl: c.websiteUrl,
            sourceTitle: c.sourceTitle,
            sourceUrl: c.sourceUrl,
          };
        });

        try {
          const synthesisPrompt = `Tu es un analyste B2B senior. Voici une liste d'entreprises, commerces, d'organismes et d'avis de marchés RÉELS collectés en direct depuis la Banque Mondiale, OpenStreetMap et la presse économique pour "${resolvedZone} (${countryName})".

OFFRE À PROPOSER :
- Titre : ${opportunityTitle.trim()}
- Description : ${typeof offerDescription === 'string' && offerDescription.trim() ? offerDescription.trim() : opportunityTitle.trim()}
- Priorité demandée : ${focusInstruction}

CANDIDATS RÉELS COLLECTÉS :
${JSON.stringify(compactCandidates, null, 2)}

CONSIGNES STRICTES (ZÉRO INVENTION, PERTINENCE & DIVERSITÉ SECTORIELLE) :
1. Sélectionne entre 1 et 6 candidats RÉELLEMENT liés à l'offre proposée parmi la liste ci-dessus (en citant leur "index" exact). Écarte impitoyablement tout projet public ou organisme hors-sujet.
2. Diversifie les profils sélectionnés entre les différents types de clients potentiels présents dans la liste (par exemple, pour de la livraison/trajets : panacher restaurants, hôtels, supermarchés, pharmacies et sociétés de transport/logistique si disponibles).
3. Ne modifie ni n'invente JAMAIS un nom, un e-mail, un téléphone ou une URL. Utilise exactement les données du candidat choisi.
4. Rédige pour chacun :
   - "whyTheyNeedYou" : lien concret et crédible avec l'offre et sa situation réelle.
   - "suggestedSubject" : objet professionnel court en français.
   - "suggestedPitch" : message de prospection personnalisé en français mentionnant sa situation réelle sans fausse promesse.

Réponds uniquement en JSON valide :
{
  "prospects": [
    {
      "index": 0,
      "whyTheyNeedYou": "...",
      "suggestedSubject": "...",
      "suggestedPitch": "..."
    }
  ]
}`;

          const synthRes = await withTimeout(
            generateGeminiJson(synthesisPrompt, {
              responseMimeType: 'application/json',
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              systemInstruction:
                'Tu sélectionnes uniquement des index présents dans la liste fournie et tu rédiges en français un JSON strict {"prospects":[...]}.',
            }),
            10000,
            'Synthèse prospects Gemini'
          );
          usedGeminiCall = true;
          const parsedSynth = extractJsonObject(synthRes.text || '{}');
          const synthList = Array.isArray(parsedSynth?.prospects) ? parsedSynth.prospects : [];

          cleanedItems = synthList
            .map((entry: any) => {
              const src = candidateByIndex.get(Number(entry?.index));
              if (!src) return null;
              return {
                companyName: src.companyName,
                sectorOrActivity: src.sectorOrActivity,
                location: src.location,
                countryCode: (COUNTRY_NAME_MAP[countryCode] ? countryCode : 'NER') as any,
                opportunityTitle: opportunityTitle.trim(),
                signalType: src.signalType,
                detectedSituation: src.detectedSituation,
                whyTheyNeedYou: (entry?.whyTheyNeedYou || 'Organisation réelle active correspondant à votre offre.').toString().trim(),
                publicContact: sanitizePublicContact(src.publicContact),
                websiteUrl: sanitizeHttpUrl(src.websiteUrl),
                sourceTitle: src.sourceTitle,
                sourceUrl: sanitizeHttpUrl(src.sourceUrl),
                groundingSources: verifiedGroundingSources.slice(0, 5),
                suggestedSubject: (entry?.suggestedSubject || `Proposition · ${opportunityTitle.trim()}`).toString().trim(),
                suggestedPitch: (entry?.suggestedPitch || '').toString().trim(),
                status: 'a_contacter' as const,
                notes: '',
              };
            })
            .filter(Boolean)
            .slice(0, 6);

          if (cleanedItems.length > 0) {
            discoveryMode = 'real_sources_ai';
          }
        } catch {
          // Stage C: Deterministic formatting from real harvested records if Gemini text quota is also momentarily saturated
        }

        if (cleanedItems.length === 0) {
          const relevantDirect = candidates.filter(
            (c) => c.keywordHits > 0 || signalFocus === 'appel_offres'
          );
          if (relevantDirect.length > 0) {
            discoveryMode = 'real_sources_direct';
            cleanedItems = relevantDirect.slice(0, 6).map((src) => ({
            companyName: src.companyName,
            sectorOrActivity: src.sectorOrActivity,
            location: src.location,
            countryCode: (COUNTRY_NAME_MAP[countryCode] ? countryCode : 'NER') as any,
            opportunityTitle: opportunityTitle.trim(),
            signalType: src.signalType,
            detectedSituation: src.detectedSituation,
            whyTheyNeedYou:
              src.sourceKind === 'worldbank_tender'
                ? `Cet organisme porte un marché/projet actif dans votre zone et peut avoir besoin de prestataires ou d’outils liés à « ${opportunityTitle.trim()} ».`
                : src.sourceKind === 'worldbank_award'
                ? `Cette entreprise vient de remporter un contrat officiel et peut avoir besoin de sous-traitance ou d’appui opérationnel sur « ${opportunityTitle.trim()} ».`
                : `Organisation réelle identifiée sur ${resolvedZone} dont l’activité ou l’actualité rejoint votre offre « ${opportunityTitle.trim()} ».`,
            publicContact: sanitizePublicContact(src.publicContact),
            websiteUrl: sanitizeHttpUrl(src.websiteUrl),
            sourceTitle: src.sourceTitle,
            sourceUrl: sanitizeHttpUrl(src.sourceUrl),
            groundingSources: verifiedGroundingSources.slice(0, 5),
            suggestedSubject: `Proposition d’accompagnement · ${opportunityTitle.trim()}`,
            suggestedPitch: `Bonjour,\n\nEn suivant l’activité économique sur ${resolvedZone}, j’ai pris connaissance de votre situation (${src.detectedSituation.slice(0, 140)}).\n\nJe développe actuellement une solution dédiée : ${opportunityTitle.trim()}${offerDescription ? ` (${String(offerDescription).trim().slice(0, 140)})` : ''}.\n\nSeriez-vous disponible pour un échange bref de 10 minutes cette semaine afin de voir si cela peut vous être utile ?\n\nCordialement,`,
            status: 'a_contacter' as const,
            notes: '',
          }));
          }
        }
      }
    }

    if (cleanedItems.length === 0) {
      await recordGeminiCall(Date.now() - startTime, false, 'Aucun prospect pertinent trouvé.', undefined, userUid);
      return res.status(422).json({
        error:
          'Aucune entreprise réelle correspondant précisément à votre secteur n’a été trouvée sur cette zone. Ajoutez 1 à 2 mots-clés métier simples (ex : transport, logistique, clinique, BTP, commerce, restaurant) dans votre idée ou vos précisions, puis relancez.',
      });
    }

    const created = await saveDiscoveredProspects(userUid, cleanedItems, discoveryMode);
    const allProspects = await getRealProspects(userUid);
    if (usedGeminiCall) {
      await recordGeminiCall(Date.now() - startTime, true, undefined, undefined, userUid);
    }

    return res.json({
      status: 'ok',
      discoveryMode,
      created,
      prospects: allProspects,
      groundingSources: verifiedGroundingSources,
    });
  } catch (e: any) {
    const duration = Date.now() - startTime;
    const formatted = formatGeminiError(
      e,
      'Erreur lors de la recherche de clients réels.'
    );
    await recordGeminiCall(duration, false, formatted.message, undefined, userUid);
    return res.status(formatted.statusCode).json({ error: formatted.message });
  }
});

app.patch('/api/prospects/:id', async (req, res) => {
  try {
    const userUid = (req as AuthRequest).userUid!;
    const { status, notes, publicContact, suggestedPitch, suggestedSubject } = req.body || {};
    const patch: Record<string, string> = {};
    if (typeof status === 'string' && VALID_PROSPECT_STATUSES.has(status)) {
      patch.status = status;
    }
    if (typeof notes === 'string') patch.notes = notes;
    if (typeof publicContact === 'string') patch.publicContact = publicContact.trim();
    if (typeof suggestedPitch === 'string') patch.suggestedPitch = suggestedPitch;
    if (typeof suggestedSubject === 'string') patch.suggestedSubject = suggestedSubject;

    const updated = await updateRealProspect(userUid, req.params.id, patch);
    if (!updated) {
      return res.status(404).json({ error: 'Prospect introuvable.' });
    }
    res.json({ status: 'ok', prospect: updated });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Erreur lors de la mise à jour du prospect.' });
  }
});

app.delete('/api/prospects/:id', async (req, res) => {
  try {
    const userUid = (req as AuthRequest).userUid!;
    const prospects = await deleteRealProspect(userUid, req.params.id);
    res.json({ status: 'ok', prospects });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Erreur lors de la suppression du prospect.' });
  }
});

// ----------------- COMPTEUR D'UTILISATION (Pas de quota arbitraire) -----------------

app.get('/api/usage', async (req, res) => {
  try {
    const stats = await getUsageStats();
    res.json({ status: 'ok', stats });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Erreur lors du chargement des statistiques.' });
  }
});


// Generate deep custom execution blueprint (strict Gemini, no fake fallback)
app.post('/api/blueprint/generate', async (req, res) => {
  const userUid = (req as AuthRequest).userUid!;
  const { sectorId, sectorName, niche, targetRevenue, capitalBudget, userSkills, businessModel } = req.body;

  if (!hasConfiguredGeminiKey()) {
    return res.status(503).json({
      success: false,
      error: 'Clé GEMINI_API_KEY manquante côté serveur pour générer le plan stratégique.',
    });
  }

  const startTime = Date.now();
  const resolvedSectorName = sectorName || 'Intelligence Artificielle & DeepTech';
  const resolvedNiche = niche || 'Automatisation de processus B2B';
  const resolvedTarget = targetRevenue || '15 000€ / mois';
  const resolvedBudget = capitalBudget || 'Amorçage lean (0€ - 2k€)';
  const resolvedSkills = userSkills || 'Automatisation, vente B2B, no-code';
  const resolvedModel = businessModel || 'SaaS B2B & Abonnements Récurrents';

  try {
    const prompt = `Tu es un stratège macro-économique et expert en exécution commerciale.
Analyse STRICTEMENT l'opportunité suivante et conçois un plan d'action opérationnel 100 % spécifique à cette niche (sans recycler d'exemple générique, et en précisant que les montants et conversions sont des estimations indicatives) :

- Secteur économique : ${resolvedSectorName} (Identifiant : ${sectorId || 'général'})
- Niche ciblée : ${resolvedNiche}
- Modèle d'affaires préféré : ${resolvedModel}
- Objectif de revenu visé : ${resolvedTarget}
- Budget de démarrage disponible : ${resolvedBudget}
- Compétences / Atouts : ${resolvedSkills}

Fournis une réponse structurée en JSON strict en français contenant :
1. "executiveSummary": Résumé percutant spécifique à "${resolvedNiche}" dans le secteur "${resolvedSectorName}".
2. "revenueMechanics": Analyse du modèle de revenus (pricing conseillé, panier moyen indicatif, marge brute estimée, scalabilité, explication adaptée à "${resolvedModel}").
3. "acquisitionStrategy": 3 tactiques concrètes d'acquisition client adaptées à cette niche précise.
4. "operationalStack": Outils et technologies réalistes pour opérer en équipe réduite.
5. "roadmap30_60_90": day30, day60, day90 avec jalons précis pour "${resolvedNiche}".
6. "crossSectorSynergies": Synergies cross-sectorielles concrètes.
7. "keyRisksAndMoat": primaryRisk et defenseMoat.`;

    const response = await generateGeminiJson(prompt, {
      systemInstruction:
        'Tu réponds uniquement en français par un objet JSON strict conforme au schéma. Adapte intégralement ta réponse à la niche et au secteur demandés.',
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          executiveSummary: { type: Type.STRING },
          revenueMechanics: {
            type: Type.OBJECT,
            properties: {
              pricingModel: { type: Type.STRING },
              expectedGrossMargin: { type: Type.STRING },
              targetTicket: { type: Type.STRING },
              scalabilityGrade: { type: Type.STRING },
              explanation: { type: Type.STRING },
            },
            required: ['pricingModel', 'expectedGrossMargin', 'targetTicket', 'scalabilityGrade', 'explanation'],
          },
          acquisitionStrategy: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                channel: { type: Type.STRING },
                action: { type: Type.STRING },
                expectedConversion: { type: Type.STRING },
              },
              required: ['channel', 'action', 'expectedConversion'],
            },
          },
          operationalStack: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
          roadmap30_60_90: {
            type: Type.OBJECT,
            properties: {
              day30: { type: Type.STRING },
              day60: { type: Type.STRING },
              day90: { type: Type.STRING },
            },
            required: ['day30', 'day60', 'day90'],
          },
          crossSectorSynergies: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
          keyRisksAndMoat: {
            type: Type.OBJECT,
            properties: {
              primaryRisk: { type: Type.STRING },
              defenseMoat: { type: Type.STRING },
            },
            required: ['primaryRisk', 'defenseMoat'],
          },
        },
        required: [
          'executiveSummary',
          'revenueMechanics',
          'acquisitionStrategy',
          'operationalStack',
          'roadmap30_60_90',
          'crossSectorSynergies',
          'keyRisksAndMoat',
        ],
      },
    });

    const duration = Date.now() - startTime;
    const parsed = extractJsonObject<AIExecutionBlueprint>(
      response.text || '{}',
      'Réponse Gemini mal formée lors de la génération du blueprint.'
    );
    const savedRecord = await saveBlueprintRecord(userUid, {
      sectorId: sectorId || 'ai_deeptech',
      sectorName: resolvedSectorName,
      niche: resolvedNiche,
      targetRevenue: resolvedTarget,
      capitalBudget: resolvedBudget,
      userSkills: resolvedSkills,
      businessModel: resolvedModel,
      blueprint: parsed,
    });
    await recordGeminiCall(duration, true, undefined, undefined, userUid);
    return res.json({ success: true, blueprint: parsed, record: savedRecord, source: 'ai' });
  } catch (apiError: any) {
    const duration = Date.now() - startTime;
    const formatted = formatGeminiError(
      apiError,
      'Erreur lors de la génération du blueprint via Gemini.'
    );
    await recordGeminiCall(duration, false, formatted.message, undefined, userUid);
    return res.status(formatted.statusCode).json({ success: false, error: formatted.message });
  }
});

app.get('/api/blueprints', async (req, res) => {
  try {
    const userUid = (req as AuthRequest).userUid!;
    res.json({ status: 'ok', blueprints: await getSavedBlueprints(userUid) });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Erreur lors du chargement des plans.' });
  }
});

app.delete('/api/blueprints/:id', async (req, res) => {
  try {
    const userUid = (req as AuthRequest).userUid!;
    const remaining = await deleteSavedBlueprint(userUid, req.params.id);
    res.json({ status: 'ok', blueprints: remaining });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Erreur lors de la suppression du plan.' });
  }
});

// Cross-sector arbitrage & synergy generator (strict Gemini, no fake fallback)
app.post('/api/arbitrage/analyze', async (req, res) => {
  const userUid = (req as AuthRequest).userUid!;
  const { sectorA, sectorB, riskTolerance } = req.body;

  if (!sectorA || !sectorB) {
    return res.status(400).json({ success: false, error: 'Deux secteurs sont requis pour analyser l arbitrage.' });
  }

  if (!hasConfiguredGeminiKey()) {
    return res.status(503).json({
      success: false,
      error: 'Clé GEMINI_API_KEY manquante côté serveur pour l analyse d arbitrage.',
    });
  }

  const startTime = Date.now();
  try {
    const prompt = `Analyse l'opportunité d'arbitrage et de synergie économique spécifique entre ces deux secteurs :
Secteur 1 (Levier) : ${sectorA}
Secteur 2 (Monétisation) : ${sectorB}
Tolérance au risque : ${riskTolerance || 'Équilibré'}

Génère une stratégie d'arbitrage originale et concrète qui tire parti des asymétries réelles de marges, de technologies ou de flux de trésorerie entre ces deux secteurs précis (sans recycler d'exemple générique).
Réponds en JSON strict avec :
1. "conceptName": Nom clair du modèle de convergence spécifique à ces deux secteurs
2. "arbitrageMechanism": Explication concrète de l'asymétrie exploitée entre ${sectorA} et ${sectorB}
3. "revenueStreamA": Flux généré via ${sectorA}
4. "revenueStreamB": Flux généré via ${sectorB}
5. "estimatedMonthlyCashflow": Estimation indicative réaliste de cash-flow mensuel (préciser "Estimation indicative")
6. "unfairAdvantage": Pourquoi les acteurs traditionnels ne le font pas encore`;

    const response = await generateGeminiJson(prompt, {
      systemInstruction:
        "Tu es un stratège B2B senior. Tu réponds uniquement en français par un objet JSON strict conforme au schéma. Ne recycle jamais d'exemple générique, adapte chaque champ exclusivement aux deux secteurs fournis, et précise que toute projection de cash-flow est une estimation indicative sans inventer de statistiques clients.",
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          conceptName: { type: Type.STRING },
          arbitrageMechanism: { type: Type.STRING },
          revenueStreamA: { type: Type.STRING },
          revenueStreamB: { type: Type.STRING },
          estimatedMonthlyCashflow: { type: Type.STRING },
          unfairAdvantage: { type: Type.STRING },
        },
        required: [
          'conceptName',
          'arbitrageMechanism',
          'revenueStreamA',
          'revenueStreamB',
          'estimatedMonthlyCashflow',
          'unfairAdvantage',
        ],
      },
    });

    const duration = Date.now() - startTime;
    const parsed = extractJsonObject<ArbitrageAnalysis>(
      response.text || '{}',
      'Réponse Gemini mal formée lors de l’analyse d’arbitrage.'
    );
    const savedRecord = await saveArbitrageRecord(userUid, {
      sectorA,
      sectorB,
      riskTolerance: riskTolerance || 'Équilibré',
      analysis: parsed,
    });
    await recordGeminiCall(duration, true, undefined, undefined, userUid);
    return res.json({ success: true, analysis: parsed, record: savedRecord, source: 'ai' });
  } catch (apiError: any) {
    const duration = Date.now() - startTime;
    const formatted = formatGeminiError(
      apiError,
      'Erreur lors de l’analyse d’arbitrage via Gemini.'
    );
    await recordGeminiCall(duration, false, formatted.message, undefined, userUid);
    return res.status(formatted.statusCode).json({ success: false, error: formatted.message });
  }
});

app.get('/api/arbitrages', async (req, res) => {
  try {
    const userUid = (req as AuthRequest).userUid!;
    res.json({ status: 'ok', arbitrages: await getSavedArbitrages(userUid) });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Erreur lors du chargement des arbitrages.' });
  }
});

app.delete('/api/arbitrages/:id', async (req, res) => {
  try {
    const userUid = (req as AuthRequest).userUid!;
    const remaining = await deleteSavedArbitrage(userUid, req.params.id);
    res.json({ status: 'ok', arbitrages: remaining });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Erreur lors de la suppression de l arbitrage.' });
  }
});

// Endpoint: Generate Full Operational Launchpad Circuit (strict Gemini, no fake fallback)
app.post('/api/launchpad/generate', async (req, res) => {
  const userUid = (req as AuthRequest).userUid!;
  const { sectorName, opportunityTitle, countryCode = 'NER' } = req.body;

  if (!hasConfiguredGeminiKey()) {
    return res.status(503).json({
      success: false,
      error: 'Clé GEMINI_API_KEY manquante côté serveur pour générer le circuit Launchpad.',
    });
  }

  const startTime = Date.now();
  const resolvedSector = sectorName || 'Intelligence Artificielle & B2B';
  const resolvedTitle = opportunityTitle || 'Service B2B à Haute Valeur Ajoutée';
  const resolvedCountryName = COUNTRY_NAME_MAP[countryCode] || 'Niger';
  const resolvedCurrency = ['NER', 'SEN', 'CIV'].includes(countryCode)
    ? 'FCFA'
    : countryCode === 'USA'
    ? 'USD'
    : 'EUR';

  try {
    const prompt = `Tu es un créateur d'entreprises B2B et expert en monétisation opérationnelle.
Conçois le "Circuit de Monétisation Prêt à Encaisser" 100% spécifique à cette opportunité et ce marché :
- Titre exact : ${resolvedTitle}
- Secteur : ${resolvedSector}
- Pays / Marché cible : ${resolvedCountryName} (${countryCode})
- Devise de tarification indicative : ${resolvedCurrency}

Adapte strictement l'offre, les 3 paliers de prix (en ${resolvedCurrency}, mentionnés comme estimation indicative), les scripts d'approche, le contrat et les étapes d'exécution à "${resolvedTitle}" sans recycler d'exemple générique.
Génère en JSON strict :
1. "opportunityTitle": "${resolvedTitle}"
2. "sectorName": "${resolvedSector}"
3. "tagline": Phrase d accroche spécifique à cette offre
4. "commercialOffer":
   - "heroPromise": Promesse de valeur concrète
   - "targetPersona": Profil client cible exact dans ${resolvedCountryName}
   - "riskReversalGuarantee": Garantie de résultat ou condition pilote réaliste
   - "tiers": Tableau de 3 offres tarifées en ${resolvedCurrency} (name, price, billingCycle, deliverables array, stripeLinkParams)
5. "outreachSequence":
   - "channel": Canal d acquisition adapté à ${resolvedCountryName}
   - "targetFilters": Critères de ciblage précis des décideurs
   - "email1Subject": Objet email 1
   - "email1Body": Corps email 1 (court, percutant, sans statistiques inventées)
   - "email2Followup": Email 2 relance
   - "email3Breakup": Email 3 rupture poli
6. "legalAgreement":
   - "contractTitle": Titre contrat adapté au pays (${resolvedCountryName})
   - "purposeClause": Objet précis de "${resolvedTitle}"
   - "financialTerms": Conditions financières et d encaissement en ${resolvedCurrency}
   - "confidentialityAndIP": Confidentialité et propriété intellectuelle
   - "terminationClause": Modalités de résiliation
7. "landingPageWireframe":
   - "heroHeadline": Titre hero
   - "heroSubheadline": Sous-titre
   - "ctaButtonText": Texte du bouton
   - "problemSection": 3 problèmes clients majeurs spécifiques au secteur
   - "solutionFeatures": 3 fonctionnalités clés (title, desc)
   - "socialProofHook": Preuve méthodologique ou garantie crédible sans faux chiffres clients
8. "deliveryEngine":
   - "inputTrigger": Déclencheur concret du service
   - "processingSteps": 4 étapes concrètes d exécution
   - "aiPromptTemplate": Prompt type pour délivrer avec l IA
   - "outputDeliverableFormat": Format du livrable
   - "timeSavedHoursPerClient": Nombre d heures indicatif économisées (nombre)`;

    const response = await generateGeminiJson(prompt, {
      systemInstruction:
        "Tu es un architecte de systèmes d'acquisition B2B pragmatique. Adapte 100% du circuit au titre d'opportunité, au secteur et au pays cible fournis, sans recycler de modèle SaaS générique ni fabriquer de faux témoignages ou statistiques clients inventées. Indique que les tarifs et gains d'heures sont des estimations indicatives.",
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          opportunityTitle: { type: Type.STRING },
          sectorName: { type: Type.STRING },
          tagline: { type: Type.STRING },
          commercialOffer: {
            type: Type.OBJECT,
            properties: {
              heroPromise: { type: Type.STRING },
              targetPersona: { type: Type.STRING },
              riskReversalGuarantee: { type: Type.STRING },
              tiers: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    name: { type: Type.STRING },
                    price: { type: Type.STRING },
                    billingCycle: { type: Type.STRING },
                    deliverables: { type: Type.ARRAY, items: { type: Type.STRING } },
                    stripeLinkParams: { type: Type.STRING },
                  },
                  required: ['name', 'price', 'billingCycle', 'deliverables', 'stripeLinkParams'],
                },
              },
            },
            required: ['heroPromise', 'targetPersona', 'riskReversalGuarantee', 'tiers'],
          },
          outreachSequence: {
            type: Type.OBJECT,
            properties: {
              channel: { type: Type.STRING },
              targetFilters: { type: Type.STRING },
              email1Subject: { type: Type.STRING },
              email1Body: { type: Type.STRING },
              email2Followup: { type: Type.STRING },
              email3Breakup: { type: Type.STRING },
            },
            required: ['channel', 'targetFilters', 'email1Subject', 'email1Body', 'email2Followup', 'email3Breakup'],
          },
          legalAgreement: {
            type: Type.OBJECT,
            properties: {
              contractTitle: { type: Type.STRING },
              purposeClause: { type: Type.STRING },
              financialTerms: { type: Type.STRING },
              confidentialityAndIP: { type: Type.STRING },
              terminationClause: { type: Type.STRING },
            },
            required: ['contractTitle', 'purposeClause', 'financialTerms', 'confidentialityAndIP', 'terminationClause'],
          },
          landingPageWireframe: {
            type: Type.OBJECT,
            properties: {
              heroHeadline: { type: Type.STRING },
              heroSubheadline: { type: Type.STRING },
              ctaButtonText: { type: Type.STRING },
              problemSection: { type: Type.ARRAY, items: { type: Type.STRING } },
              solutionFeatures: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: { title: { type: Type.STRING }, desc: { type: Type.STRING } },
                  required: ['title', 'desc'],
                },
              },
              socialProofHook: { type: Type.STRING },
            },
            required: ['heroHeadline', 'heroSubheadline', 'ctaButtonText', 'problemSection', 'solutionFeatures', 'socialProofHook'],
          },
          deliveryEngine: {
            type: Type.OBJECT,
            properties: {
              inputTrigger: { type: Type.STRING },
              processingSteps: { type: Type.ARRAY, items: { type: Type.STRING } },
              aiPromptTemplate: { type: Type.STRING },
              outputDeliverableFormat: { type: Type.STRING },
              timeSavedHoursPerClient: { type: Type.NUMBER },
            },
            required: ['inputTrigger', 'processingSteps', 'aiPromptTemplate', 'outputDeliverableFormat', 'timeSavedHoursPerClient'],
          },
        },
        required: [
          'opportunityTitle',
          'sectorName',
          'tagline',
          'commercialOffer',
          'outreachSequence',
          'legalAgreement',
          'landingPageWireframe',
          'deliveryEngine',
        ],
      },
    });

    const duration = Date.now() - startTime;
    const parsed = extractJsonObject<LaunchpadCircuit>(
      response.text || '{}',
      'Réponse Gemini mal formée lors de la génération du circuit Launchpad.'
    );
    const savedRecord = await saveLaunchpadRecord(userUid, {
      sectorId: req.body?.sectorId || 'ai_deeptech',
      sectorName: resolvedSector,
      opportunityTitle: resolvedTitle,
      circuit: parsed,
    });
    await recordGeminiCall(duration, true, undefined, undefined, userUid);
    return res.json({ success: true, circuit: parsed, record: savedRecord, source: 'ai' });
  } catch (apiError: any) {
    const duration = Date.now() - startTime;
    const formatted = formatGeminiError(
      apiError,
      'Erreur lors de la génération du circuit Launchpad via Gemini.'
    );
    await recordGeminiCall(duration, false, formatted.message, undefined, userUid);
    return res.status(formatted.statusCode).json({ success: false, error: formatted.message });
  }
});

app.get('/api/launchpads', async (req, res) => {
  try {
    const userUid = (req as AuthRequest).userUid!;
    res.json({ status: 'ok', launchpads: await getSavedLaunchpads(userUid) });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Erreur lors du chargement des circuits.' });
  }
});

app.delete('/api/launchpads/:id', async (req, res) => {
  try {
    const userUid = (req as AuthRequest).userUid!;
    const remaining = await deleteSavedLaunchpad(userUid, req.params.id);
    res.json({ status: 'ok', launchpads: remaining });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Erreur lors de la suppression du circuit.' });
  }
});


// Ensure any unmatched or errored /api/* call always returns JSON (never Vite/Express HTML)
app.all('/api/*', (req, res) => {
  res.status(404).json({ error: `Route API introuvable : ${req.method} ${req.path}` });
});

app.use('/api', (err: any, req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const status = typeof err?.status === 'number' ? err.status : 500;
  res.status(status).json({
    error: err?.message || 'Erreur interne du serveur API.',
  });
});

// Vite server integration in dev or static files in production
async function startServer() {
  const httpServer = http.createServer(app);

  if (process.env.NODE_ENV === 'production') {
    app.use(express.static(path.resolve(__dirname, 'dist')));
    app.get('*', (req, res) => {
      res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const disableHmr = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: disableHmr ? false : { server: httpServer },
        hmr: disableHmr ? false : undefined,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  httpServer.listen(Number(port), '0.0.0.0', () => {
    console.log(`Server listening on port ${port}`);
    // Run initial live external harvest in background
    harvestRealTimeSignals().catch((e) => console.info('Initial harvest background notice:', e));
    // Scheduled background crawl every 30 minutes
    setInterval(() => {
      harvestRealTimeSignals().catch((e) => console.info('Scheduled harvest background notice:', e));
    }, 30 * 60 * 1000);
  });
}

const isServerlessRuntime = Boolean(
  process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME
);

if (!isServerlessRuntime) {
  startServer();
}

export { app };
export default app;
