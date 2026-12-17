import { SimulationInputs, SimulationResult } from '../types/market';
import { ECONOMIC_SECTORS } from '../data/sectorsData';

export function calculateSimulation(inputs: SimulationInputs): SimulationResult {
  const {
    selectedSectorIds,
    startingCapital,
    weeklyHours,
    timeHorizonMonths,
    automationLevel,
    targetMonthlyExpense,
    churnRatePercent = 3,
    variableCostsPercent,
    localTaxRate = 0,
  } = inputs;

  const activeSectors = ECONOMIC_SECTORS.filter((s) =>
    selectedSectorIds.includes(s.id)
  );

  if (activeSectors.length === 0) {
    return {
      projectedMrr: 0,
      projectedArr: 0,
      projectedEbitda: 0,
      breakEvenMonth: 0,
      roiPercentage: 0,
      diversificationScore: 0,
      sectorBreakdown: [],
      monthlyTimeline: [],
    };
  }

  // Base parameters: time, capital, automation & client retention
  const hoursMultiplier = Math.min(2.5, Math.max(0.4, weeklyHours / 25));
  const capitalLeverage = Math.min(3.0, 1 + (startingCapital / 10000) * 0.4);
  const automationEffortMultiplier = 1 + (automationLevel / 100) * 0.7;
  // Lower churn expands recurring base, high churn compresses steady-state MRR
  const retentionMultiplier = Math.max(0.48, Math.min(1.25, 1.075 - churnRatePercent * 0.025));
  const globalCapacityFactor =
    hoursMultiplier * capitalLeverage * automationEffortMultiplier * retentionMultiplier;

  // Diversification score based on number of distinct sectors and automation profile
  const sectorCount = activeSectors.length;
  const diversificationScore = Math.min(
    100,
    Math.round((sectorCount / 4) * 85 + (automationLevel > 50 ? 15 : 5))
  );

  // Calculate sector weights and individual trajectory
  const rawRevenues = activeSectors.map((sec) => {
    let baseMonthlyMaturity = 6000;
    if (sec.id === 'b2b_services') baseMonthlyMaturity = 9500;
    if (sec.id === 'ai_deeptech') baseMonthlyMaturity = 12000;
    if (sec.id === 'fintech') baseMonthlyMaturity = 14000;
    if (sec.id === 'cleantech') baseMonthlyMaturity = 11000;
    if (sec.id === 'proptech') baseMonthlyMaturity = 8500;
    if (sec.id === 'digital_commerce') baseMonthlyMaturity = 7500;

    const marginRatio = sec.averageMargin / 100;
    const finalSectorMrr = Math.round(
      baseMonthlyMaturity * marginRatio * (globalCapacityFactor / Math.sqrt(sectorCount))
    );

    return {
      sectorId: sec.id,
      name: sec.name,
      monthlyRevenue: finalSectorMrr,
      averageMargin: sec.averageMargin,
      speed: sec.cashFlowSpeed,
    };
  });

  const totalProjectedMrr = rawRevenues.reduce((acc, curr) => acc + curr.monthlyRevenue, 0);

  const sectorBreakdown = rawRevenues.map((item) => ({
    sectorId: item.sectorId,
    name: item.name,
    monthlyRevenue: item.monthlyRevenue,
    sharePercent:
      totalProjectedMrr > 0 ? Math.round((item.monthlyRevenue / totalProjectedMrr) * 100) : 0,
  }));

  const effectiveVariableCostRate =
    typeof variableCostsPercent === 'number'
      ? Math.max(0.02, Math.min(0.85, variableCostsPercent / 100))
      : 0.22 - (automationLevel / 100) * 0.08;
  const effectiveTaxRate = Math.max(0, Math.min(0.6, localTaxRate / 100));
  const fixedCost = targetMonthlyExpense + 250;

  // Build monthly timeline
  const monthlyTimeline: SimulationResult['monthlyTimeline'] = [];
  let cumulativeCash = startingCapital;
  let breakEvenMonth = 0;

  for (let m = 1; m <= timeHorizonMonths; m++) {
    const rampFactor = 1 / (1 + Math.exp(-0.45 * (m - 4.5)));
    const monthGrossRevenue = Math.round(totalProjectedMrr * rampFactor);
    const variableCosts = monthGrossRevenue * effectiveVariableCostRate;
    const operatingCosts = fixedCost + variableCosts;
    const preTaxProfit = monthGrossRevenue - operatingCosts;
    const taxCharge = preTaxProfit > 0 ? preTaxProfit * effectiveTaxRate : 0;
    const monthCosts = Math.round(operatingCosts + taxCharge);
    const netProfit = monthGrossRevenue - monthCosts;

    cumulativeCash += netProfit;

    if (cumulativeCash > startingCapital && breakEvenMonth === 0 && m > 1) {
      breakEvenMonth = m;
    }

    monthlyTimeline.push({
      month: m,
      revenue: monthGrossRevenue,
      costs: monthCosts,
      netProfit,
      cumulativeCash: Math.round(cumulativeCash),
    });
  }

  if (breakEvenMonth === 0) {
    breakEvenMonth = timeHorizonMonths + 1;
  }

  const projectedArr = totalProjectedMrr * 12;
  const steadyOperatingProfit = projectedArr * (1 - effectiveVariableCostRate) - fixedCost * 12;
  const steadyPostTax =
    steadyOperatingProfit > 0
      ? steadyOperatingProfit * (1 - effectiveTaxRate)
      : steadyOperatingProfit;
  const projectedEbitda = Math.round(steadyPostTax);
  const netGain = cumulativeCash - startingCapital;
  const roiPercentage =
    startingCapital > 0 ? Math.round((netGain / startingCapital) * 100) : Math.round(netGain / 10);

  return {
    projectedMrr: totalProjectedMrr,
    projectedArr,
    projectedEbitda,
    breakEvenMonth,
    roiPercentage,
    diversificationScore,
    sectorBreakdown,
    monthlyTimeline,
  };
}
