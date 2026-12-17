import React, { useState } from 'react';
import {
  ArrowLeftRight,
  TrendingUp,
  Sparkles,
  Zap,
  CheckCircle,
  ShieldCheck,
  Loader2,
  DollarSign,
  Layers,
  History,
  Trash2,
} from 'lucide-react';
import { SectorCategory, SavedArbitrageRecord, ArbitrageAnalysis } from '../types/market';
import { CROSS_SECTOR_COMBINATIONS, ECONOMIC_SECTORS } from '../data/sectorsData';
import { subscribeLiveEvent } from '../utils/liveStream';
import { parseJsonResponse } from '../utils/api';

interface ArbitrageViewProps {
  onOpenBlueprintForArbitrage: (sectorId: SectorCategory, customTitle: string) => void;
}

const RISK_TOLERANCE_OPTIONS = [
  {
    value: 'Prudent (Cash-flow rapide, zéro stock, faible capital)',
    label: 'Prudent (Faible risque)',
  },
  {
    value: 'Équilibré (Risque modéré, cash récurrent)',
    label: 'Équilibré (Cash récurrent)',
  },
  {
    value: 'Agressif (Effet de levier maximal, forte croissance)',
    label: 'Agressif (Effet de levier)',
  },
];

export const ArbitrageView: React.FC<ArbitrageViewProps> = ({
  onOpenBlueprintForArbitrage,
}) => {
  const [sectorAId, setSectorAId] = useState<SectorCategory>('ai_deeptech');
  const [sectorBId, setSectorBId] = useState<SectorCategory>('cleantech');
  const [riskTolerance, setRiskTolerance] = useState<string>('Équilibré (Risque modéré, cash récurrent)');
  const [analyzing, setAnalyzing] = useState<boolean>(false);
  const [customArbitrage, setCustomArbitrage] = useState<ArbitrageAnalysis | null>(null);
  const [displayedMeta, setDisplayedMeta] = useState<{
    sectorAId: SectorCategory;
    sectorAName: string;
    sectorBId: SectorCategory;
    sectorBName: string;
    riskTolerance: string;
    createdAt?: string;
    isArchived?: boolean;
  } | null>(null);
  const [savedArbitrages, setSavedArbitrages] = useState<SavedArbitrageRecord[]>([]);
  const [activeRecordId, setActiveRecordId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const sectorA = ECONOMIC_SECTORS.find((s) => s.id === sectorAId) || ECONOMIC_SECTORS[0];
  const sectorB = ECONOMIC_SECTORS.find((s) => s.id === sectorBId) || ECONOMIC_SECTORS[1];

  const loadArbitrageRecord = (rec: SavedArbitrageRecord, isArchived = true) => {
    const matchedA = ECONOMIC_SECTORS.find((s) => s.name === rec.sectorA);
    const matchedB = ECONOMIC_SECTORS.find((s) => s.name === rec.sectorB);
    const resolvedAId = matchedA?.id || sectorAId;
    const resolvedBId = matchedB?.id || sectorBId;
    if (matchedA) setSectorAId(matchedA.id);
    if (matchedB) setSectorBId(matchedB.id);
    if (rec.riskTolerance) setRiskTolerance(rec.riskTolerance);
    setActiveRecordId(rec.id);
    setCustomArbitrage(rec.analysis);
    setDisplayedMeta({
      sectorAId: resolvedAId,
      sectorAName: rec.sectorA || matchedA?.name || sectorA.name,
      sectorBId: resolvedBId,
      sectorBName: rec.sectorB || matchedB?.name || sectorB.name,
      riskTolerance: rec.riskTolerance || riskTolerance,
      createdAt: rec.createdAt,
      isArchived,
    });
    setError(null);
  };

  const handleResetToBlank = () => {
    setActiveRecordId(null);
    setCustomArbitrage(null);
    setDisplayedMeta(null);
    setError(null);
  };

  React.useEffect(() => {
    let cancelled = false;
    fetch('/api/arbitrages')
      .then((res) => (res.ok ? parseJsonResponse(res) : null))
      .then((data) => {
        if (cancelled) return;
        if (Array.isArray(data?.arbitrages) && data.arbitrages.length > 0) {
          setSavedArbitrages(data.arbitrages);
          setCustomArbitrage((prev) => {
            if (prev) return prev;
            const first = data.arbitrages[0] as SavedArbitrageRecord;
            const matchedA = ECONOMIC_SECTORS.find((s) => s.name === first.sectorA);
            const matchedB = ECONOMIC_SECTORS.find((s) => s.name === first.sectorB);
            if (matchedA) setSectorAId(matchedA.id);
            if (matchedB) setSectorBId(matchedB.id);
            if (first.riskTolerance) setRiskTolerance(first.riskTolerance);
            setActiveRecordId(first.id);
            setDisplayedMeta({
              sectorAId: matchedA?.id || 'ai_deeptech',
              sectorAName: first.sectorA || matchedA?.name || ECONOMIC_SECTORS[0].name,
              sectorBId: matchedB?.id || 'cleantech',
              sectorBName: first.sectorB || matchedB?.name || ECONOMIC_SECTORS[1].name,
              riskTolerance: first.riskTolerance || 'Équilibré (Risque modéré, cash récurrent)',
              createdAt: first.createdAt,
              isArchived: true,
            });
            return first.analysis;
          });
        }
      })
      .catch(() => {});

    const unsub = subscribeLiveEvent<{ kind?: string; arbitrages?: SavedArbitrageRecord[] }>(
      'workspace_updated',
      (payload) => {
        if (payload?.kind === 'arbitrage' && Array.isArray(payload.arbitrages)) {
          setSavedArbitrages(payload.arbitrages);
        }
      }
    );
    return () => {
      cancelled = true;
      unsub();
    };
  }, []);

  const handleDeleteSaved = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (confirmDeleteId !== id) {
      setConfirmDeleteId(id);
      return;
    }
    setConfirmDeleteId(null);
    try {
      const res = await fetch(`/api/arbitrages/${id}`, { method: 'DELETE' });
      const data = await parseJsonResponse(res);
      if (!res.ok) throw new Error(data?.error || `Erreur serveur HTTP ${res.status}`);
      if (Array.isArray(data?.arbitrages)) {
        setSavedArbitrages(data.arbitrages);
        if (activeRecordId === id) {
          if (data.arbitrages.length > 0) {
            loadArbitrageRecord(data.arbitrages[0], true);
          } else {
            handleResetToBlank();
          }
        }
      }
    } catch (err: any) {
      setError(err?.message || 'Erreur lors de la suppression.');
    }
  };

  const handleRunArbitrage = async () => {
    if (sectorAId === sectorBId) {
      setError("Veuillez sélectionner deux secteurs différents pour analyser l'arbitrage.");
      return;
    }
    setAnalyzing(true);
    setError(null);
    setCustomArbitrage(null);
    setActiveRecordId(null);
    setDisplayedMeta(null);

    try {
      const response = await fetch('/api/arbitrage/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sectorA: sectorA.name,
          sectorB: sectorB.name,
          riskTolerance,
        }),
      });

      const data = await parseJsonResponse(response);
      if (!response.ok || !data.success) {
        throw new Error(data.error || "Erreur lors de l'analyse d'arbitrage.");
      }

      setCustomArbitrage(data.analysis);
      setDisplayedMeta({
        sectorAId,
        sectorAName: sectorA.name,
        sectorBId,
        sectorBName: sectorB.name,
        riskTolerance,
        createdAt: data.record?.createdAt,
        isArchived: false,
      });
      if (data.record) {
        setActiveRecordId(data.record.id);
        setSavedArbitrages((prev) => [data.record, ...prev.filter((a) => a.id !== data.record.id)]);
      }
    } catch (err: any) {
      setError(err?.message || 'Erreur de connexion.');
    } finally {
      setAnalyzing(false);
    }
  };

  return (
    <div className="space-y-8">
      {/* Editorial Header */}
      <div className="border-b border-stone-200/80 dark:border-white/[0.08] pb-6">
        <div className="text-xs font-medium text-blue-700 dark:text-blue-400 mb-1.5">
          Convergence Économique & Arbitrage de Flux
        </div>
        <h1 className="font-display text-2xl sm:text-3xl font-semibold text-stone-900 dark:text-stone-100 tracking-tight">
          Arbitrage Cross-Sectoriel Multi-Marchés
        </h1>
        <p className="text-sm text-stone-600 dark:text-stone-400 mt-2 max-w-3xl leading-relaxed">
          Les plus grandes fortunes entrepreneuriales se créent à l'intersection de deux mondes qui s'ignorent.
          Combinez l'agilité technologique d'un secteur avec l'appétence en cash d'un secteur traditionnel.
        </p>
      </div>

      {/* Interactive Pair Generator */}
      <div className="p-6 bg-white dark:bg-[#141720] border border-stone-200/90 dark:border-white/[0.08] rounded-2xl shadow-[0_1px_3px_rgba(28,25,23,0.04)] dark:shadow-[0_2px_10px_rgba(0,0,0,0.3)] space-y-6">
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs font-semibold text-stone-900 dark:text-stone-100 flex items-center gap-2">
            <ArrowLeftRight className="w-4 h-4 text-blue-700 dark:text-blue-400" />
            <span>Sélectionnez 2 Secteurs pour Déceler une Asymétrie</span>
          </span>
          <span className="text-[11px] text-stone-500 dark:text-stone-400 font-mono">Modélisation de Convergence IA</span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-center">
          {/* Sector A */}
          <div className="space-y-1.5 p-4 bg-[#F6F4EF] dark:bg-[#0D1017] border border-stone-200/80 dark:border-white/[0.08] rounded-xl">
            <span className="text-xs font-semibold text-blue-700 dark:text-blue-400 block">
              Secteur Pivot 1 (Levier d'efficacité)
            </span>
            <select
              value={sectorAId}
              onChange={(e) => setSectorAId(e.target.value as SectorCategory)}
              className="w-full bg-white dark:bg-[#141720] border border-stone-200 dark:border-white/[0.08] text-stone-900 dark:text-stone-100 text-xs rounded-xl p-2.5 cursor-pointer focus:outline-none focus:border-blue-600 dark:focus:border-blue-500"
            >
              {ECONOMIC_SECTORS.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            <div className="text-[11px] text-stone-500 dark:text-stone-400 pt-1 font-mono tabular-nums">
              Marge moyenne : {sectorA.averageMargin}% · TAM : {sectorA.globalTam}
            </div>
          </div>

          {/* Exchange Icon */}
          <div className="flex flex-col items-center justify-center text-stone-500 dark:text-stone-400 py-2">
            <div className="w-9 h-9 rounded-xl bg-[#F6F4EF] dark:bg-[#0D1017] border border-stone-200 dark:border-white/[0.08] flex items-center justify-center text-blue-700 dark:text-blue-400">
              <ArrowLeftRight className="w-4 h-4" />
            </div>
            <span className="text-[11px] text-stone-500 dark:text-stone-400 mt-1.5">Interconnexion</span>
          </div>

          {/* Sector B */}
          <div className="space-y-1.5 p-4 bg-[#F6F4EF] dark:bg-[#0D1017] border border-stone-200/80 dark:border-white/[0.08] rounded-xl">
            <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 block">
              Secteur Pivot 2 (Monétisation & Cash)
            </span>
            <select
              value={sectorBId}
              onChange={(e) => setSectorBId(e.target.value as SectorCategory)}
              className="w-full bg-white dark:bg-[#141720] border border-stone-200 dark:border-white/[0.08] text-stone-900 dark:text-stone-100 text-xs rounded-xl p-2.5 cursor-pointer focus:outline-none focus:border-blue-600 dark:focus:border-blue-500"
            >
              {ECONOMIC_SECTORS.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            <div className="text-[11px] text-stone-500 dark:text-stone-400 pt-1 font-mono tabular-nums">
              Marge moyenne : {sectorB.averageMargin}% · TAM : {sectorB.globalTam}
            </div>
          </div>
        </div>

        {/* Risk Tolerance & Action Button */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pt-3 border-t border-stone-200/80 dark:border-white/[0.08]">
          <div className="flex flex-col sm:flex-row sm:items-center gap-3">
            <div className="flex items-center gap-2">
              <label className="text-xs font-medium text-stone-700 dark:text-stone-300 whitespace-nowrap">
                Tolérance au risque :
              </label>
              <select
                value={riskTolerance}
                onChange={(e) => setRiskTolerance(e.target.value)}
                className="bg-[#F6F4EF] dark:bg-[#0D1017] border border-stone-200 dark:border-white/[0.08] text-stone-900 dark:text-stone-100 text-xs rounded-xl px-3 py-2 cursor-pointer focus:outline-none focus:border-blue-600 dark:focus:border-blue-500"
              >
                {RISK_TOLERANCE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
                {!RISK_TOLERANCE_OPTIONS.some((opt) => opt.value === riskTolerance) && riskTolerance && (
                  <option value={riskTolerance}>{riskTolerance}</option>
                )}
              </select>
            </div>
            <span className="text-xs text-stone-500 dark:text-stone-400">
              Vendre {sectorA.name} à {sectorB.name}
            </span>
          </div>
          <button
            onClick={handleRunArbitrage}
            disabled={analyzing}
            className="cursor-pointer px-4 py-2.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 disabled:bg-stone-200 dark:disabled:bg-white/[0.08] disabled:text-stone-500 dark:disabled:text-stone-500 rounded-xl transition-colors flex items-center gap-2 whitespace-nowrap self-start lg:self-auto"
          >
            {analyzing ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Analyse d'arbitrage en cours...</span>
              </>
            ) : (
              <>
                <Sparkles className="w-4 h-4" />
                <span>Révéler l'Opportunité d'Arbitrage</span>
              </>
            )}
          </button>
        </div>
      </div>

      {error && (
        <div className="p-4 bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-500/30 rounded-2xl text-xs text-rose-800 dark:text-rose-300">
          {error}
        </div>
      )}

      {savedArbitrages.length > 0 && (
        <div className="p-4 bg-white dark:bg-[#141720] border border-stone-200/90 dark:border-white/[0.08] rounded-2xl shadow-[0_1px_3px_rgba(28,25,23,0.04)] dark:shadow-[0_2px_10px_rgba(0,0,0,0.3)] space-y-2.5">
          <div className="flex items-center justify-between text-xs text-stone-700 dark:text-stone-300">
            <span className="flex items-center gap-2 font-medium">
              <History className="w-3.5 h-3.5 text-blue-700 dark:text-blue-400" />
              <span>Analyses d'arbitrage persistées ({savedArbitrages.length})</span>
            </span>
            <span className="text-[11px] font-mono text-stone-500 dark:text-stone-400">Sauvegarde serveur</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {savedArbitrages.map((rec) => (
              <div
                key={rec.id}
                onClick={() => loadArbitrageRecord(rec, true)}
                className={`cursor-pointer px-3 py-1.5 rounded-xl border text-xs flex items-center gap-2 transition-colors ${
                  activeRecordId === rec.id
                    ? 'bg-blue-50 dark:bg-blue-950/40 border-blue-400 dark:border-blue-500/40 text-stone-900 dark:text-stone-100 font-medium'
                    : 'bg-[#F6F4EF] dark:bg-[#0D1017] border-stone-200/80 dark:border-white/[0.08] text-stone-700 dark:text-stone-300 hover:border-stone-300 dark:hover:border-white/[0.16]'
                }`}
              >
                <span className="truncate max-w-[240px]">{rec.analysis.conceptName}</span>
                <button
                  type="button"
                  onClick={(e) => handleDeleteSaved(rec.id, e)}
                  onBlur={() => setConfirmDeleteId((curr) => (curr === rec.id ? null : curr))}
                  className={`px-1.5 py-0.5 rounded-md text-[10px] font-medium cursor-pointer transition-colors ${
                    confirmDeleteId === rec.id
                      ? 'bg-rose-600 text-white'
                      : 'text-stone-400 dark:text-stone-500 hover:text-rose-700 dark:hover:text-rose-400'
                  }`}
                  title={confirmDeleteId === rec.id ? 'Cliquer pour confirmer la suppression' : "Supprimer l'analyse"}
                >
                  {confirmDeleteId === rec.id ? 'Confirmer' : <Trash2 className="w-3 h-3" />}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {analyzing && (
        <div className="p-12 bg-white dark:bg-[#141720] border border-stone-200/90 dark:border-white/[0.08] rounded-2xl shadow-[0_1px_3px_rgba(28,25,23,0.04)] dark:shadow-[0_2px_10px_rgba(0,0,0,0.3)] text-center space-y-4">
          <Loader2 className="w-7 h-7 text-blue-700 dark:text-blue-400 animate-spin mx-auto" />
          <div className="font-display text-sm font-semibold text-stone-900 dark:text-stone-100">
            Modélisation de convergence entre {sectorA.name} et {sectorB.name}...
          </div>
          <p className="text-xs text-stone-600 dark:text-stone-400 max-w-sm mx-auto leading-relaxed">
            Analyse des asymétries de marges, de flux et d'avantage concurrentiel via Gemini.
          </p>
        </div>
      )}

      {/* Custom Generated Arbitrage Output */}
      {customArbitrage && !analyzing && (
        <div className="bg-white dark:bg-[#141720] border border-blue-200 dark:border-blue-500/30 rounded-2xl shadow-[0_1px_3px_rgba(28,25,23,0.04)] dark:shadow-[0_2px_10px_rgba(0,0,0,0.3)] divide-y divide-stone-200/80 dark:divide-white/[0.07] overflow-hidden">
          {displayedMeta?.isArchived && (
            <div className="px-6 py-2.5 bg-amber-50/80 dark:bg-amber-950/25 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-amber-900 dark:text-amber-200">
              <span>
                Analyse sauvegardée dans votre historique
                {displayedMeta.createdAt
                  ? ` le ${new Date(displayedMeta.createdAt).toLocaleDateString('fr-FR')}`
                  : ''}
                . Modifiez les secteurs ci-dessus et lancez une nouvelle analyse pour actualiser.
              </span>
              <button
                type="button"
                onClick={handleResetToBlank}
                className="cursor-pointer font-semibold underline hover:text-amber-950 dark:hover:text-amber-100 shrink-0"
              >
                Nouvelle analyse vierge
              </button>
            </div>
          )}

          <div className="p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <span className="text-xs font-medium text-blue-700 dark:text-blue-400">
                Modèle d'Arbitrage Découvert · {displayedMeta?.sectorAName || sectorA.name} × {displayedMeta?.sectorBName || sectorB.name}
              </span>
              <h3 className="font-display text-xl font-semibold text-stone-900 dark:text-stone-100 tracking-tight mt-0.5">
                {customArbitrage.conceptName}
              </h3>
            </div>
            <div className="sm:text-right">
              <span className="text-[11px] text-stone-500 dark:text-stone-400 block">Potentiel de Cash-Flow Net (Indicatif)</span>
              <span className="text-base font-semibold font-mono text-emerald-700 dark:text-emerald-400 tabular-nums">
                {customArbitrage.estimatedMonthlyCashflow}
              </span>
            </div>
          </div>

          <div className="p-6 bg-[#F6F4EF]/70 dark:bg-[#0D1017]/60 space-y-1.5">
            <span className="text-xs font-semibold text-stone-700 dark:text-stone-300 block">
              Mécanisme de l'Asymétrie Exploitée
            </span>
            <p className="text-xs text-stone-700 dark:text-stone-300 leading-relaxed">
              {customArbitrage.arbitrageMechanism}
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-stone-200/80 dark:divide-white/[0.07]">
            <div className="p-6 space-y-1.5">
              <span className="text-xs font-semibold text-blue-700 dark:text-blue-400 block">
                Flux 1 via {displayedMeta?.sectorAName || sectorA.name}
              </span>
              <p className="text-xs text-stone-700 dark:text-stone-300 leading-relaxed">
                {customArbitrage.revenueStreamA}
              </p>
            </div>

            <div className="p-6 space-y-1.5">
              <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 block">
                Flux 2 via {displayedMeta?.sectorBName || sectorB.name}
              </span>
              <p className="text-xs text-stone-700 dark:text-stone-300 leading-relaxed">
                {customArbitrage.revenueStreamB}
              </p>
            </div>
          </div>

          <div className="p-6 bg-[#F6F4EF]/50 dark:bg-[#0D1017]/50 flex items-start gap-3">
            <ShieldCheck className="w-4 h-4 text-blue-700 dark:text-blue-400 shrink-0 mt-0.5" />
            <div className="text-xs space-y-1">
              <span className="font-semibold text-stone-900 dark:text-stone-100">Avantage Injuste (Pourquoi personne d'autre ne le fait)</span>
              <p className="text-stone-700 dark:text-stone-300 leading-relaxed">{customArbitrage.unfairAdvantage}</p>
            </div>
          </div>

          <div className="p-4 flex justify-end">
            <button
              onClick={() =>
                onOpenBlueprintForArbitrage(
                  displayedMeta?.sectorAId || sectorAId,
                  customArbitrage.conceptName
                )
              }
              className="cursor-pointer px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 rounded-xl transition-colors flex items-center gap-2"
            >
              <span>Générer le Dossier d'Exécution pour cette Convergence</span>
              <ArrowLeftRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Pre-calibrated Benchmark Synergies */}
      <div className="space-y-4">
        <div>
          <span className="text-xs font-medium text-stone-500 dark:text-stone-400 block">
            Exemples de Convergences Éprouvées à Fort Rendement
          </span>
          <h2 className="font-display text-xl font-semibold text-stone-900 dark:text-stone-100 tracking-tight mt-1">
            Les 4 Modèles d'Arbitrage les Plus Rentables
          </h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {CROSS_SECTOR_COMBINATIONS.map((combo) => (
            <div
              key={combo.id}
              className="bg-white dark:bg-[#141720] border border-stone-200/90 dark:border-white/[0.08] hover:border-stone-300 dark:hover:border-white/[0.16] rounded-2xl shadow-[0_1px_3px_rgba(28,25,23,0.04)] dark:shadow-[0_2px_10px_rgba(0,0,0,0.3)] divide-y divide-stone-200/80 dark:divide-white/[0.07] transition-colors flex flex-col justify-between overflow-hidden"
            >
              <div className="p-5 space-y-3">
                <div className="flex items-center justify-between gap-3 text-xs">
                  <span className="font-mono text-blue-700 dark:text-blue-400 font-medium">{combo.synergyType}</span>
                  <span className="font-mono text-emerald-700 dark:text-emerald-400 font-semibold tabular-nums">
                    {combo.estimatedPotential}
                  </span>
                </div>

                <div>
                  <h3 className="font-display text-base font-semibold text-stone-900 dark:text-stone-100">{combo.title}</h3>
                  <p className="text-xs text-stone-600 dark:text-stone-400 mt-1 leading-relaxed">{combo.tagline}</p>
                </div>

                <div className="p-3 bg-[#F6F4EF] dark:bg-[#0D1017] rounded-xl border border-stone-200/80 dark:border-white/[0.08] text-xs text-stone-700 dark:text-stone-300 leading-relaxed">
                  {combo.description}
                </div>

                <div className="text-[11px] text-stone-600 dark:text-stone-400 leading-relaxed">
                  <span className="font-semibold text-stone-800 dark:text-stone-200">Avantage injuste : </span>
                  {combo.unfairAdvantage}
                </div>
              </div>

              <div className="px-5 py-3.5 flex items-center justify-between gap-3 text-xs bg-[#F6F4EF]/60 dark:bg-[#0D1017]/60">
                <span className="text-stone-600 dark:text-stone-400">
                  Déploiement estimé : <strong className="text-stone-900 dark:text-stone-100 font-mono tabular-nums">{combo.timeToDeploy}</strong>
                </span>
                <button
                  onClick={() => onOpenBlueprintForArbitrage(combo.sectorAId as SectorCategory, combo.title)}
                  className="cursor-pointer text-xs font-semibold text-blue-700 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300 transition-colors"
                >
                  Générer le Blueprint
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
