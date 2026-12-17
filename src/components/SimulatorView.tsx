import React, { useState, useMemo } from 'react';
import {
  TrendingUp,
  DollarSign,
  Calendar,
  Sparkles,
  PieChart,
  Bot,
  Layers,
  ArrowUpRight,
  ShieldCheck,
  Sliders,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Info,
  HelpCircle,
  Globe,
} from 'lucide-react';
import { SectorCategory, SimulationInputs, CountryCode, LiveFxRates } from '../types/market';
import { ECONOMIC_SECTORS } from '../data/sectorsData';
import { GEO_PROFILES } from '../data/geoProfiles';
import { calculateSimulation } from '../utils/simulatorEngine';
import { getEffectiveFxRateToEur } from '../utils/currency';

interface SimulatorViewProps {
  initialSectors?: SectorCategory[];
  onTriggerBlueprint: (sectorId: SectorCategory, targetRevenue: string) => void;
  countryCode?: CountryCode;
  liveRates?: LiveFxRates | null;
}

export const SimulatorView: React.FC<SimulatorViewProps> = ({
  initialSectors = ['ai_deeptech', 'b2b_services'],
  onTriggerBlueprint,
  countryCode = 'NER',
  liveRates,
}) => {
  const currentGeoProfile = GEO_PROFILES[countryCode] || GEO_PROFILES.NER;
  const isLocalDifferentFromEur = currentGeoProfile.currency !== 'EUR';
  const isAfricanUemoa = ['NER', 'SEN', 'CIV'].includes(countryCode);
  const fxInfo = getEffectiveFxRateToEur(currentGeoProfile.currency, liveRates);

  const [selectedSectorIds, setSelectedSectorIds] = useState<SectorCategory[]>(
    initialSectors.length > 0 ? initialSectors : ['ai_deeptech', 'b2b_services']
  );
  const [startingCapital, setStartingCapital] = useState<number>(3000);
  const [weeklyHours, setWeeklyHours] = useState<number>(25);
  const [timeHorizonMonths, setTimeHorizonMonths] = useState<number>(12);
  const [automationLevel, setAutomationLevel] = useState<number>(75);
  const [targetMonthlyExpense, setTargetMonthlyExpense] = useState<number>(600);
  const [scenarioMode, setScenarioMode] = useState<'conservative' | 'target' | 'aggressive'>('target');

  // Editable Hypotheses
  const [showHypotheses, setShowHypotheses] = useState<boolean>(false);
  const [currencyMode, setCurrencyMode] = useState<'local' | 'eur'>(isAfricanUemoa ? 'local' : 'eur');
  const [churnRate, setChurnRate] = useState<number>(5);
  const [variableCostPercent, setVariableCostPercent] = useState<number>(10);
  const [localTaxRate, setLocalTaxRate] = useState<number>(currentGeoProfile.standardTaxRate);

  React.useEffect(() => {
    setLocalTaxRate(currentGeoProfile.standardTaxRate);
    setCurrencyMode(isAfricanUemoa ? 'local' : 'eur');
  }, [countryCode, currentGeoProfile.standardTaxRate, isAfricanUemoa]);

  React.useEffect(() => {
    if (initialSectors && initialSectors.length > 0) {
      setSelectedSectorIds(initialSectors);
    }
  }, [initialSectors]);

  const toggleSector = (id: SectorCategory) => {
    if (selectedSectorIds.includes(id)) {
      if (selectedSectorIds.length > 1) {
        setSelectedSectorIds(selectedSectorIds.filter((s) => s !== id));
      }
    } else {
      if (selectedSectorIds.length < 5) {
        setSelectedSectorIds([...selectedSectorIds, id]);
      }
    }
  };

  const simulationInputs: SimulationInputs = useMemo(
    () => ({
      selectedSectorIds,
      startingCapital,
      weeklyHours,
      timeHorizonMonths,
      automationLevel,
      targetMonthlyExpense,
      countryCode,
      currency: currentGeoProfile.currency,
      churnRatePercent: churnRate,
      variableCostsPercent: variableCostPercent,
      localTaxRate,
    }),
    [
      selectedSectorIds,
      startingCapital,
      weeklyHours,
      timeHorizonMonths,
      automationLevel,
      targetMonthlyExpense,
      countryCode,
      currentGeoProfile.currency,
      churnRate,
      variableCostPercent,
      localTaxRate,
    ]
  );

  const rawResult = useMemo(() => calculateSimulation(simulationInputs), [simulationInputs]);

  // Adjust for scenario mode and recompute cumulative cash & break-even cleanly
  const result = useMemo(() => {
    let multiplier = 1.0;
    if (scenarioMode === 'conservative') multiplier = 0.7;
    if (scenarioMode === 'aggressive') multiplier = 1.45;

    const varRate = Math.max(0.02, Math.min(0.85, variableCostPercent / 100));
    const taxRate = Math.max(0, Math.min(0.6, localTaxRate / 100));
    const fixedCost = targetMonthlyExpense + 250;

    let runningCash = startingCapital;
    let scenarioBreakEven = 0;

    const scenarioTimeline = rawResult.monthlyTimeline.map((item) => {
      const scaledRevenue = Math.round(item.revenue * multiplier);
      const operatingCosts = fixedCost + scaledRevenue * varRate;
      const preTax = scaledRevenue - operatingCosts;
      const tax = preTax > 0 ? preTax * taxRate : 0;
      const costs = Math.round(operatingCosts + tax);
      const netProfit = scaledRevenue - costs;
      runningCash += netProfit;
      if (runningCash > startingCapital && scenarioBreakEven === 0 && item.month > 1) {
        scenarioBreakEven = item.month;
      }
      return {
        ...item,
        revenue: scaledRevenue,
        costs,
        netProfit,
        cumulativeCash: Math.round(runningCash),
      };
    });

    if (scenarioBreakEven === 0) {
      scenarioBreakEven = timeHorizonMonths + 1;
    }

    const projectedMrr = Math.round(rawResult.projectedMrr * multiplier);
    const projectedArr = projectedMrr * 12;
    const steadyOperating = projectedArr * (1 - varRate) - fixedCost * 12;
    const projectedEbitda = Math.round(
      steadyOperating > 0 ? steadyOperating * (1 - taxRate) : steadyOperating
    );
    const netGain = runningCash - startingCapital;
    const roiPercentage =
      startingCapital > 0 ? Math.round((netGain / startingCapital) * 100) : Math.round(netGain / 10);

    return {
      ...rawResult,
      projectedMrr,
      projectedArr,
      projectedEbitda,
      breakEvenMonth: scenarioBreakEven,
      roiPercentage,
      sectorBreakdown: rawResult.sectorBreakdown.map((s) => ({
        ...s,
        monthlyRevenue: Math.round(s.monthlyRevenue * multiplier),
      })),
      monthlyTimeline: scenarioTimeline,
    };
  }, [rawResult, scenarioMode, variableCostPercent, localTaxRate, targetMonthlyExpense, startingCapital, timeHorizonMonths]);

  const useLocalCurrency = currencyMode === 'local' && isLocalDifferentFromEur;
  const displayCurrencySymbol = useLocalCurrency ? currentGeoProfile.currencySymbol : '€';
  const formatSimAmount = (eurValue: number) => {
    const converted = useLocalCurrency ? Math.round(eurValue * fxInfo.rate) : Math.round(eurValue);
    return `${converted.toLocaleString('fr-FR')} ${displayCurrencySymbol}`;
  };

  const maxTimelineRevenue = Math.max(...result.monthlyTimeline.map((m) => m.revenue), 1);

  return (
    <div className="space-y-8">
      {/* Top Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 border-b border-stone-200/80 dark:border-white/[0.08] pb-6">
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-blue-700 dark:text-blue-400">
            Moteur de Modélisation Financière Multi-Flux
          </p>
          <h1 className="font-display text-2xl sm:text-3xl font-semibold text-stone-900 dark:text-stone-100 tracking-tight">
            Simulateur de Gains Multi-Sectoriels
          </h1>
          <p className="text-sm text-stone-600 dark:text-stone-400 max-w-3xl leading-relaxed">
            Combinez stratégiquement jusqu'à 5 secteurs économiques pour construire un portefeuille de revenus
            diversifié, résilient et maximisant le cash-flow net grâce aux leviers d'automatisation.
          </p>
        </div>

        {/* Scenario Toggle */}
        <div className="flex items-center gap-1 p-1 bg-[#F2EFE9] dark:bg-[#0D1017] border border-stone-200 dark:border-white/[0.08] rounded-xl shrink-0">
          <button
            onClick={() => setScenarioMode('conservative')}
            className={`cursor-pointer px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
              scenarioMode === 'conservative'
                ? 'bg-white dark:bg-white/[0.1] text-stone-900 dark:text-stone-100 font-semibold shadow-xs'
                : 'text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-100'
            }`}
          >
            Prudent (-30%)
          </button>
          <button
            onClick={() => setScenarioMode('target')}
            className={`cursor-pointer px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
              scenarioMode === 'target'
                ? 'bg-blue-700 dark:bg-blue-600 text-white font-semibold'
                : 'text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-100'
            }`}
          >
            Cible Réaliste
          </button>
          <button
            onClick={() => setScenarioMode('aggressive')}
            className={`cursor-pointer px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
              scenarioMode === 'aggressive'
                ? 'bg-emerald-700 dark:bg-emerald-600 text-white font-semibold'
                : 'text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-100'
            }`}
          >
            Agressif (+45%)
          </button>
        </div>
      </div>

      {/* Disclaimer Banner: Simulation indicative de modèle, pas une prévision */}
      <div className="p-4 bg-amber-50/90 dark:bg-amber-950/25 border border-amber-200 dark:border-amber-500/30 rounded-2xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs">
        <div className="flex items-start sm:items-center gap-2.5 text-amber-950 dark:text-amber-200">
          <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5 sm:mt-0" />
          <p className="leading-relaxed">
            <strong className="text-amber-900 dark:text-amber-300 font-mono font-semibold mr-1.5">
              Simulation indicative de modèle, pas une prévision :
            </strong>
            <span>
              Outil de modélisation basé sur des hypothèses unitaires modifiables. Aucune rentabilité n'est garantie sans prospection active.
            </span>
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {/* Currency Toggle */}
          {isLocalDifferentFromEur && (
            <div className="flex items-center gap-1 p-0.5 bg-white/80 dark:bg-[#0D1017] rounded-lg border border-amber-200/80 dark:border-white/[0.1] text-[11px] font-mono">
              <button
                onClick={() => setCurrencyMode('local')}
                className={`px-2 py-1 rounded-md cursor-pointer transition-colors ${
                  currencyMode === 'local' ? 'bg-emerald-700 dark:bg-emerald-600 text-white font-semibold' : 'text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-100'
                }`}
              >
                {currentGeoProfile.currencySymbol} ({currentGeoProfile.currency})
              </button>
              <button
                onClick={() => setCurrencyMode('eur')}
                className={`px-2 py-1 rounded-md cursor-pointer transition-colors ${
                  currencyMode === 'eur' ? 'bg-blue-700 dark:bg-blue-600 text-white font-semibold' : 'text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-100'
                }`}
              >
                EUR (€)
              </button>
            </div>
          )}

          <button
            onClick={() => setShowHypotheses(!showHypotheses)}
            className="cursor-pointer px-3 py-1.5 text-xs font-medium text-stone-700 dark:text-stone-200 bg-white dark:bg-[#141720] hover:bg-stone-50 dark:hover:bg-white/[0.08] border border-stone-200 dark:border-white/[0.1] rounded-xl shadow-xs transition-colors flex items-center gap-1.5"
          >
            <Sliders className="w-3.5 h-3.5 text-blue-700 dark:text-blue-400" />
            <span>{showHypotheses ? 'Masquer' : 'Hypothèses'}</span>
            {showHypotheses ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          </button>
        </div>
      </div>

      {/* Collapsible Hypotheses Editor Panel */}
      {showHypotheses && (
        <div className="p-5 bg-white dark:bg-[#141720] border border-stone-200/90 dark:border-white/[0.08] rounded-2xl shadow-[0_1px_3px_rgba(28,25,23,0.04)] dark:shadow-[0_2px_10px_rgba(0,0,0,0.3)] space-y-4">
          <div className="flex items-center justify-between border-b border-stone-200/80 dark:border-white/[0.08] pb-3">
            <div>
              <span className="text-xs font-semibold text-blue-700 dark:text-blue-400 block">
                Paramètres & Hypothèses Économiques Modifiables
              </span>
              <p className="text-xs text-stone-600 dark:text-stone-400 mt-0.5">
                Ajustez les frictions réelles (attrition client, frais de paiement, fiscalité) pour calibrer votre cash-flow net.
              </p>
            </div>
            <span className="text-xs font-mono text-stone-500 dark:text-stone-400">
              Zone : <span className="text-stone-900 dark:text-stone-100 font-medium">{currentGeoProfile.countryName}</span>
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-5">
            <div>
              <div className="flex justify-between text-xs mb-1.5">
                <span className="text-stone-600 dark:text-stone-400">Taux d'attrition mensuel (Churn) :</span>
                <span className="font-mono text-stone-900 dark:text-stone-100 font-semibold tabular-nums">{churnRate}% / mois</span>
              </div>
              <input
                type="range"
                min="1"
                max="20"
                value={churnRate}
                onChange={(e) => setChurnRate(Number(e.target.value))}
                className="w-full accent-blue-700 dark:accent-blue-500 cursor-pointer"
              />
              <span className="text-[11px] text-stone-500 dark:text-stone-400 block mt-1">Perte naturelle de clients par mois</span>
            </div>

            <div>
              <div className="flex justify-between text-xs mb-1.5">
                <span className="text-stone-600 dark:text-stone-400">Frais d'infrastructure & passerelles :</span>
                <span className="font-mono text-stone-900 dark:text-stone-100 font-semibold tabular-nums">{variableCostPercent}%</span>
              </div>
              <input
                type="range"
                min="2"
                max="30"
                value={variableCostPercent}
                onChange={(e) => setVariableCostPercent(Number(e.target.value))}
                className="w-full accent-teal-700 dark:accent-teal-500 cursor-pointer"
              />
              <span className="text-[11px] text-stone-500 dark:text-stone-400 block mt-1">Commissions Mobile Money, Stripe, serveurs</span>
            </div>

            <div>
              <div className="flex justify-between text-xs mb-1.5">
                <span className="text-stone-600 dark:text-stone-400">Fiscalité locale indicative :</span>
                <span className="font-mono text-stone-900 dark:text-stone-100 font-semibold tabular-nums">{localTaxRate}%</span>
              </div>
              <input
                type="range"
                min="5"
                max="35"
                value={localTaxRate}
                onChange={(e) => setLocalTaxRate(Number(e.target.value))}
                className="w-full accent-emerald-700 dark:accent-emerald-500 cursor-pointer"
              />
              <span className="text-[11px] text-stone-500 dark:text-stone-400 block mt-1">
                {isAfricanUemoa ? 'Régime ISF forfaitaire UEMOA' : 'Régime Micro-fiscal BNC'}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Calculation Summary Strip (Live FX synced) */}
      <div className="p-4 bg-blue-50/70 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-500/30 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-stone-700 dark:text-stone-300">
        <div className="flex items-center gap-2 font-mono tabular-nums">
          <span className="font-sans font-semibold text-blue-700 dark:text-blue-400">Synthèse Modèle :</span>
          <span className="text-stone-900 dark:text-stone-100 font-semibold">
            MRR {formatSimAmount(result.projectedMrr)} · ARR {formatSimAmount(result.projectedArr)}
          </span>
        </div>
        <span className="text-[11px] font-mono text-stone-600 dark:text-stone-400 tabular-nums">
          {isLocalDifferentFromEur
            ? `1 € = ${fxInfo.rate.toFixed(currentGeoProfile.currency === 'XOF' ? 2 : 4)} ${currentGeoProfile.currencySymbol} (${fxInfo.status === 'live' ? 'FX live' : fxInfo.status === 'cache' ? 'FX cache' : 'FX secours'})`
            : "Modèle d'asymétrie de marges"}
        </span>
      </div>

      {/* Main Grid: Controls on Left, Metrics & Projections on Right */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Column: Interactive Parameters */}
        <div className="lg:col-span-5 space-y-6">
          {/* Sector Multi-Selector */}
          <div className="p-5 bg-white dark:bg-[#141720] border border-stone-200/90 dark:border-white/[0.08] rounded-2xl shadow-[0_1px_3px_rgba(28,25,23,0.04)] dark:shadow-[0_2px_10px_rgba(0,0,0,0.3)] space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-stone-900 dark:text-stone-100 flex items-center gap-2">
                <Layers className="w-4 h-4 text-blue-700 dark:text-blue-400" />
                <span>Secteurs Sélectionnés ({selectedSectorIds.length}/5)</span>
              </span>
              <span className="text-[11px] text-stone-500 dark:text-stone-400">Cliquez pour ajouter/retirer</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {ECONOMIC_SECTORS.map((sector) => {
                const isSelected = selectedSectorIds.includes(sector.id);
                return (
                  <button
                    key={sector.id}
                    onClick={() => toggleSector(sector.id)}
                    className={`cursor-pointer p-3 rounded-xl text-left transition-colors border ${
                      isSelected
                        ? 'bg-blue-50 dark:bg-blue-950/40 border-blue-400 dark:border-blue-500/60 text-stone-900 dark:text-stone-100 shadow-xs'
                        : 'bg-[#F6F4EF] dark:bg-[#0D1017] border-stone-200/80 dark:border-white/[0.08] text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-100 hover:border-stone-300 dark:hover:border-white/[0.16]'
                    }`}
                  >
                    <div className="text-xs font-semibold truncate">{sector.name}</div>
                    <div className="text-[11px] text-stone-500 dark:text-stone-400 flex items-center justify-between mt-0.5 font-mono tabular-nums">
                      <span>Marge {sector.averageMargin}%</span>
                      <span className="text-emerald-700 dark:text-emerald-400 font-medium">{sector.growthRate}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Capital and Effort Sliders */}
          <div className="p-5 bg-white dark:bg-[#141720] border border-stone-200/90 dark:border-white/[0.08] rounded-2xl shadow-[0_1px_3px_rgba(28,25,23,0.04)] dark:shadow-[0_2px_10px_rgba(0,0,0,0.3)] space-y-5">
            <span className="text-xs font-semibold text-stone-900 dark:text-stone-100 block border-b border-stone-200/80 dark:border-white/[0.08] pb-3">
              Paramètres d'Investissement & Capacité
            </span>

            {/* Capital de départ */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="text-stone-700 dark:text-stone-300">Capital de démarrage disponible</span>
                <span className="font-mono font-semibold text-stone-900 dark:text-stone-100 tabular-nums">
                  {formatSimAmount(startingCapital)}
                </span>
              </div>
              <input
                type="range"
                min="0"
                max="30000"
                step="500"
                value={startingCapital}
                onChange={(e) => setStartingCapital(Number(e.target.value))}
                className="w-full accent-blue-700 dark:accent-blue-500 cursor-pointer"
              />
              <div className="flex justify-between text-[11px] text-stone-500 dark:text-stone-400 font-mono">
                <span>{formatSimAmount(0)} (Bootstrap)</span>
                <span>{formatSimAmount(15000)}</span>
                <span>{formatSimAmount(30000)}</span>
              </div>
            </div>

            {/* Heures par semaine */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="text-stone-700 dark:text-stone-300">Temps d'implication hebdomadaire</span>
                <span className="font-mono font-semibold text-stone-900 dark:text-stone-100 tabular-nums">
                  {weeklyHours} h / semaine
                </span>
              </div>
              <input
                type="range"
                min="5"
                max="60"
                step="5"
                value={weeklyHours}
                onChange={(e) => setWeeklyHours(Number(e.target.value))}
                className="w-full accent-blue-700 dark:accent-blue-500 cursor-pointer"
              />
              <div className="flex justify-between text-[11px] text-stone-500 dark:text-stone-400 font-mono">
                <span>5h</span>
                <span>35h (Plein temps)</span>
                <span>60h</span>
              </div>
            </div>

            {/* Automatisation par IA */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="text-stone-700 dark:text-stone-300 flex items-center gap-1.5">
                  <Bot className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
                  <span>Levier d'Automatisation & Agents IA</span>
                </span>
                <span className="font-mono font-semibold text-teal-700 dark:text-teal-400 tabular-nums">
                  {automationLevel}%
                </span>
              </div>
              <input
                type="range"
                min="10"
                max="95"
                step="5"
                value={automationLevel}
                onChange={(e) => setAutomationLevel(Number(e.target.value))}
                className="w-full accent-teal-700 dark:accent-teal-500 cursor-pointer"
              />
              <div className="flex justify-between text-[11px] text-stone-500 dark:text-stone-400 font-mono">
                <span>10% (Manuel)</span>
                <span>50% (Hybride)</span>
                <span>95% (Autonome)</span>
              </div>
            </div>

            {/* Horizon temporel */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="text-stone-700 dark:text-stone-300">Horizon d'exécution</span>
                <span className="font-mono font-semibold text-stone-900 dark:text-stone-100 tabular-nums">
                  {timeHorizonMonths} mois
                </span>
              </div>
              <div className="grid grid-cols-4 gap-2">
                {[6, 12, 24, 36].map((months) => (
                  <button
                    key={months}
                    onClick={() => setTimeHorizonMonths(months)}
                    className={`cursor-pointer py-1.5 text-xs font-mono font-medium rounded-xl border transition-colors ${
                      timeHorizonMonths === months
                        ? 'bg-blue-700 dark:bg-blue-600 text-white border-blue-700 dark:border-blue-600'
                        : 'bg-[#F6F4EF] dark:bg-[#0D1017] text-stone-600 dark:text-stone-400 border-stone-200 dark:border-white/[0.08] hover:text-stone-900 dark:hover:text-stone-100'
                    }`}
                  >
                    {months}m
                  </button>
                ))}
              </div>
            </div>

            {/* Dépenses mensuelles */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="text-stone-700 dark:text-stone-300">Budget outils & marketing mensuel</span>
                <span className="font-mono font-semibold text-stone-900 dark:text-stone-100 tabular-nums">
                  {formatSimAmount(targetMonthlyExpense)} / mois
                </span>
              </div>
              <input
                type="range"
                min="100"
                max="3000"
                step="100"
                value={targetMonthlyExpense}
                onChange={(e) => setTargetMonthlyExpense(Number(e.target.value))}
                className="w-full accent-blue-700 dark:accent-blue-500 cursor-pointer"
              />
            </div>
          </div>
        </div>

        {/* Right Column: Output Dashboards & Timeline */}
        <div className="lg:col-span-7 space-y-6">
          {/* Unified KPI Ledger Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 bg-white dark:bg-[#141720] border border-stone-200/90 dark:border-white/[0.08] rounded-2xl shadow-[0_1px_3px_rgba(28,25,23,0.04)] dark:shadow-[0_2px_10px_rgba(0,0,0,0.3)] divide-y sm:divide-y-0 sm:divide-x divide-stone-200/80 dark:divide-white/[0.07]">
            <div className="p-4">
              <div className="text-xs text-stone-500 dark:text-stone-400 flex items-center gap-1.5">
                <DollarSign className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
                <span>MRR Modélisé</span>
              </div>
              <div className="text-xl font-bold font-mono text-emerald-700 dark:text-emerald-400 tabular-nums mt-1.5">
                {formatSimAmount(result.projectedMrr)}
              </div>
              <div className="text-[11px] text-stone-500 dark:text-stone-400 mt-0.5">
                À maturité mois {timeHorizonMonths}
              </div>
            </div>

            <div className="p-4">
              <div className="text-xs text-stone-500 dark:text-stone-400 flex items-center gap-1.5">
                <TrendingUp className="w-3.5 h-3.5 text-blue-700 dark:text-blue-400" />
                <span>ARR Modélisé</span>
              </div>
              <div className="text-xl font-bold font-mono text-blue-700 dark:text-blue-400 tabular-nums mt-1.5">
                {formatSimAmount(result.projectedArr)}
              </div>
              <div className="text-[11px] text-stone-500 dark:text-stone-400 mt-0.5 font-mono tabular-nums">
                EBITDA : {formatSimAmount(result.projectedEbitda)}
              </div>
            </div>

            <div className="p-4">
              <div className="text-xs text-stone-500 dark:text-stone-400 flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
                <span>Point Mort</span>
              </div>
              <div className="text-xl font-bold font-mono text-teal-700 dark:text-teal-400 tabular-nums mt-1.5">
                {result.breakEvenMonth > timeHorizonMonths ? `> ${timeHorizonMonths}m` : `Mois ${result.breakEvenMonth}`}
              </div>
              <div className="text-[11px] text-stone-500 dark:text-stone-400 mt-0.5 font-mono tabular-nums">
                ROI net : {result.roiPercentage >= 0 ? `+${result.roiPercentage}%` : `${result.roiPercentage}%`}
              </div>
            </div>

            <div className="p-4">
              <div className="text-xs text-stone-500 dark:text-stone-400 flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
                <span>Diversification</span>
              </div>
              <div className="text-xl font-bold font-mono text-amber-700 dark:text-amber-400 tabular-nums mt-1.5">
                {result.diversificationScore}/100
              </div>
              <div className="text-[11px] text-stone-500 dark:text-stone-400 mt-0.5">
                Résilience anti-fragile
              </div>
            </div>
          </div>

          {/* Revenue Breakdown by Sector */}
          <div className="p-5 bg-white dark:bg-[#141720] border border-stone-200/90 dark:border-white/[0.08] rounded-2xl shadow-[0_1px_3px_rgba(28,25,23,0.04)] dark:shadow-[0_2px_10px_rgba(0,0,0,0.3)] space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-stone-900 dark:text-stone-100 flex items-center gap-2">
                <PieChart className="w-4 h-4 text-blue-700 dark:text-blue-400" />
                <span>Contribution Indicative par Secteur Actif</span>
              </span>
              <span className="text-xs text-stone-600 dark:text-stone-400 font-mono tabular-nums">
                Total : {formatSimAmount(result.projectedMrr)} / mois
              </span>
            </div>

            {/* Visual segmented bar */}
            <div className="h-2.5 w-full bg-[#F2EFE9] dark:bg-[#0D1017] rounded-full overflow-hidden flex">
              {result.sectorBreakdown.map((sec, idx) => {
                const colors = [
                  'bg-blue-600 dark:bg-blue-500',
                  'bg-emerald-600 dark:bg-emerald-500',
                  'bg-teal-600 dark:bg-teal-500',
                  'bg-amber-600 dark:bg-amber-500',
                  'bg-rose-600 dark:bg-rose-500',
                ];
                return (
                  <div
                    key={sec.sectorId}
                    style={{ width: `${sec.sharePercent}%` }}
                    className={`${colors[idx % colors.length]} h-full transition-all duration-300`}
                    title={`${sec.name} : ${sec.sharePercent}%`}
                  />
                );
              })}
            </div>

            {/* List with CTA per sector */}
            <div className="divide-y divide-stone-200/80 dark:divide-white/[0.07]">
              {result.sectorBreakdown.map((sec, idx) => {
                const colors = [
                  'bg-blue-600 dark:bg-blue-500',
                  'bg-emerald-600 dark:bg-emerald-500',
                  'bg-teal-600 dark:bg-teal-500',
                  'bg-amber-600 dark:bg-amber-500',
                  'bg-rose-600 dark:bg-rose-500',
                ];
                return (
                  <div
                    key={sec.sectorId}
                    className="py-2.5 flex items-center justify-between gap-4 text-xs"
                  >
                    <div className="flex items-center gap-2.5">
                      <span className={`w-2 h-2 rounded-full ${colors[idx % colors.length]}`} />
                      <span className="font-medium text-stone-800 dark:text-stone-200">{sec.name}</span>
                    </div>

                    <div className="flex items-center gap-4">
                      <div className="text-right font-mono tabular-nums">
                        <span className="text-stone-900 dark:text-stone-100 font-semibold">
                          {formatSimAmount(sec.monthlyRevenue)}
                        </span>
                        <span className="text-stone-500 dark:text-stone-400 ml-1.5">({sec.sharePercent}%)</span>
                      </div>
                      <button
                        onClick={() =>
                          onTriggerBlueprint(
                            sec.sectorId,
                            `${formatSimAmount(sec.monthlyRevenue)} / mois`
                          )
                        }
                        className="cursor-pointer text-[11px] font-semibold text-blue-700 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300 flex items-center gap-1 transition-colors whitespace-nowrap"
                      >
                        <span>Générer Blueprint</span>
                        <ArrowUpRight className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Monthly Trajectory Chart */}
          <div className="p-5 bg-white dark:bg-[#141720] border border-stone-200/90 dark:border-white/[0.08] rounded-2xl shadow-[0_1px_3px_rgba(28,25,23,0.04)] dark:shadow-[0_2px_10px_rgba(0,0,0,0.3)] space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-stone-900 dark:text-stone-100">
                Trajectoire de Cash-Flow Mensuel (Mois 1 à {timeHorizonMonths})
              </span>
              <div className="flex items-center gap-3 text-[11px] text-stone-600 dark:text-stone-400">
                <span className="flex items-center gap-1.5">
                  <span className="w-2 h-2 bg-emerald-600 dark:bg-emerald-500 rounded-xs inline-block" />
                  Revenu Brut
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="w-2 h-2 bg-rose-500 rounded-xs inline-block" />
                  Coûts Opérationnels
                </span>
              </div>
            </div>

            <div className="h-44 flex items-end gap-1.5 pt-6 pb-2 border-b border-stone-200 dark:border-white/[0.08] overflow-x-auto">
              {result.monthlyTimeline.map((item) => {
                const revHeight = Math.max(8, Math.round((item.revenue / maxTimelineRevenue) * 100));
                const costHeight = Math.max(4, Math.round((item.costs / maxTimelineRevenue) * 100));
                return (
                  <div
                    key={item.month}
                    className="flex-1 min-w-[20px] flex flex-col items-center justify-end h-full group relative"
                  >
                    <div className="opacity-0 group-hover:opacity-100 pointer-events-none absolute bottom-full mb-2 bg-white dark:bg-[#1C2130] border border-stone-200 dark:border-white/[0.12] text-stone-800 dark:text-stone-200 text-[10px] font-mono p-2.5 rounded-xl shadow-lg whitespace-nowrap z-20 transition-opacity tabular-nums">
                      <div className="font-semibold text-stone-900 dark:text-stone-100 mb-0.5">Mois {item.month}</div>
                      <div className="text-emerald-700 dark:text-emerald-400">Revenu : {formatSimAmount(item.revenue)}</div>
                      <div className="text-rose-700 dark:text-rose-400">Coûts : {formatSimAmount(item.costs)}</div>
                      <div className="text-teal-700 dark:text-teal-400 font-semibold">Profit net : {formatSimAmount(item.netProfit)}</div>
                    </div>

                    <div className="w-full flex items-end justify-center gap-0.5 h-full">
                      <div
                        style={{ height: `${revHeight}%` }}
                        className="w-1/2 bg-emerald-600/85 hover:bg-emerald-700 dark:bg-emerald-500/85 dark:hover:bg-emerald-400 rounded-t-xs transition-all"
                      />
                      <div
                        style={{ height: `${costHeight}%` }}
                        className="w-1/2 bg-rose-500/75 hover:bg-rose-600 dark:bg-rose-500/70 dark:hover:bg-rose-400 rounded-t-xs transition-all"
                      />
                    </div>
                    <span className="text-[10px] text-stone-500 dark:text-stone-400 font-mono mt-1 tabular-nums">
                      M{item.month}
                    </span>
                  </div>
                );
              })}
            </div>

            <div className="flex items-center justify-between text-xs text-stone-600 dark:text-stone-400 pt-1">
              <span>Trésorerie cumulée finale estimée :</span>
              <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400 text-sm tabular-nums">
                {formatSimAmount(result.monthlyTimeline[result.monthlyTimeline.length - 1]?.cumulativeCash || 0)}
              </span>
            </div>
          </div>

          {/* Callout action to generate Master Plan */}
          <div className="p-5 bg-white dark:bg-[#141720] border border-blue-200 dark:border-blue-500/30 rounded-2xl shadow-[0_1px_3px_rgba(28,25,23,0.04)] dark:shadow-[0_2px_10px_rgba(0,0,0,0.3)] flex flex-col sm:flex-row items-center justify-between gap-4">
            <div>
              <h4 className="font-display text-sm font-semibold text-stone-900 dark:text-stone-100 flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-blue-700 dark:text-blue-400" />
                <span>Prêt à exécuter ce portefeuille multi-sectoriel ?</span>
              </h4>
              <p className="text-xs text-stone-600 dark:text-stone-400 mt-1">
                L'IA analyse vos {selectedSectorIds.length} secteurs choisis et compile un plan d'action 30-60-90 jours sur-mesure.
              </p>
            </div>
            <button
              onClick={() =>
                onTriggerBlueprint(
                  selectedSectorIds[0],
                  `${formatSimAmount(result.projectedMrr)} / mois`
                )
              }
              className="cursor-pointer px-4 py-2.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 rounded-xl transition-colors whitespace-nowrap shrink-0"
            >
              Générer le Master Plan d'Exécution
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
