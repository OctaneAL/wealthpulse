import {
  computeTrailingRealMonthlyVelocity,
  sortSnapshotsAsc,
} from './analytics';
import {
  addDaysToDateString,
  diffCalendarDays,
  getTodayInTimeZone,
} from './dates';
import {
  computeSnapshotValuation,
  convertCurrency,
  formatMoney,
} from './fx';
import type {
  Account,
  Currency,
  FxRates,
  Milestone,
  MilestoneAnalysisResponse,
  MilestoneProjectionItem,
  Snapshot,
} from './schemas';

/**
 * Pure deterministic Total-Net-Worth milestone ETA, required monthly pace, and on-track calculator
 * shared across client live card rendering and server AI commentary fallback.
 */
export function computeDeterministicMilestoneAnalysis(params: {
  accounts: readonly Account[];
  snapshots: readonly Snapshot[];
  milestones: readonly Milestone[];
  baseCurrency: Currency;
  latestRates: FxRates;
  todayDate?: string;
}): MilestoneAnalysisResponse {
  const {
    accounts,
    snapshots,
    milestones,
    baseCurrency,
    latestRates,
    todayDate = getTodayInTimeZone('Europe/Warsaw'),
  } = params;

  const sortedSnaps = sortSnapshotsAsc(snapshots);
  const latestSnap = sortedSnaps[sortedSnaps.length - 1] ?? null;
  const currentVal = latestSnap
    ? computeSnapshotValuation(latestSnap, accounts, baseCurrency, latestRates)
    : null;
  const currentNetWorthBase = currentVal?.netWorth ?? 0;

  const monthlyRealVelocityBase = computeTrailingRealMonthlyVelocity(
    sortedSnaps,
    accounts,
    baseCurrency,
    latestRates,
    { todayDate, lookbackDays: 183 }
  );

  const orderedMilestones = [...milestones].sort((a, b) => a.sortOrder - b.sortOrder);

  const projections: MilestoneProjectionItem[] = orderedMilestones.map((ms) => {
    const currentInMsCurrency = convertCurrency(
      currentNetWorthBase,
      baseCurrency,
      ms.currency,
      null,
      latestRates
    );
    const progressPct =
      ms.targetAmount > 0
        ? Math.min(100, Math.max(0, (currentInMsCurrency / ms.targetAmount) * 100))
        : 100;
    const remainingInMs = Math.max(0, ms.targetAmount - currentInMsCurrency);
    const remainingInBase = convertCurrency(
      remainingInMs,
      ms.currency,
      baseCurrency,
      null,
      latestRates
    );

    let monthsEstimated: number | null = null;
    let projectedDate: string | null = null;

    if (ms.isAccomplished || remainingInBase <= 0.01) {
      monthsEstimated = 0;
      projectedDate = ms.accomplishedDate ?? todayDate;
    } else if (monthlyRealVelocityBase > 1) {
      const estMonths = remainingInBase / monthlyRealVelocityBase;
      if (estMonths <= 600) {
        monthsEstimated = Number(estMonths.toFixed(1));
        projectedDate = addDaysToDateString(todayDate, Math.round(estMonths * 30.44));
      }
    }

    let requiredMonthlyInBase: number | null = null;
    let onTrackForTargetDate: boolean | null = null;

    if (ms.targetDate && !ms.isAccomplished && remainingInBase > 0.01) {
      const daysLeft = diffCalendarDays(todayDate, ms.targetDate);
      if (daysLeft > 0) {
        const monthsLeft = daysLeft / 30.44;
        requiredMonthlyInBase = Number((remainingInBase / monthsLeft).toFixed(2));
        onTrackForTargetDate = monthlyRealVelocityBase >= requiredMonthlyInBase;
      } else {
        onTrackForTargetDate = false;
      }
    }

    return {
      milestoneId: ms.id,
      title: ms.title,
      targetAmount: ms.targetAmount,
      currency: ms.currency,
      currentProgressPct: Number(progressPct.toFixed(1)),
      remainingInMilestoneCurrency: Number(remainingInMs.toFixed(2)),
      projectedDate,
      monthsEstimated,
      requiredMonthlyInBase,
      onTrackForTargetDate,
    };
  });

  const activeProjections = projections.filter((p) => p.remainingInMilestoneCurrency > 0);
  const nextGoal = activeProjections[0] ?? null;

  const insights: string[] = [];
  if (sortedSnaps.length < 2) {
    insights.push(
      'Log at least two snapshots across different dates to unlock historical real-savings velocity projections.'
    );
  } else {
    insights.push(
      `Average real savings velocity (excluding FX swings): ${formatMoney(monthlyRealVelocityBase, baseCurrency, { signed: true })} / month.`
    );
  }

  if (nextGoal) {
    if (nextGoal.projectedDate && nextGoal.monthsEstimated !== null) {
      insights.push(
        `Next milestone "${nextGoal.title}" (${nextGoal.currentProgressPct}% complete) is projected around ${nextGoal.projectedDate} (~${nextGoal.monthsEstimated} months at current pace).`
      );
    } else {
      insights.push(
        `Next milestone "${nextGoal.title}" has ${formatMoney(nextGoal.remainingInMilestoneCurrency, nextGoal.currency)} remaining; positive monthly savings are needed to project an ETA.`
      );
    }
    if (nextGoal.requiredMonthlyInBase !== null) {
      insights.push(
        nextGoal.onTrackForTargetDate
          ? `You are ahead of the ${formatMoney(nextGoal.requiredMonthlyInBase, baseCurrency)}/mo pace needed for "${nextGoal.title}"'s target deadline.`
          : `Hitting "${nextGoal.title}" on schedule requires ${formatMoney(nextGoal.requiredMonthlyInBase, baseCurrency)}/mo in real savings.`
      );
    }
  } else if (orderedMilestones.length > 0) {
    insights.push('Every defined milestone has been reached — consider setting your next wealth target.');
  }

  if (currentVal && currentVal.netWorth > 0) {
    const liquidPct = ((currentVal.pillars.liquid / currentVal.netWorth) * 100).toFixed(0);
    const investPct = ((currentVal.pillars.investment / currentVal.netWorth) * 100).toFixed(0);
    insights.push(`Current pillar mix is ${liquidPct}% Liquid and ${investPct}% Investments.`);
  }

  const summary = nextGoal
    ? nextGoal.projectedDate
      ? `At your real savings rate of ${formatMoney(monthlyRealVelocityBase, baseCurrency)}/mo, you are projected to reach "${nextGoal.title}" by ${nextGoal.projectedDate}.`
      : `Current Net Worth stands at ${formatMoney(currentNetWorthBase, baseCurrency)} (${nextGoal.currentProgressPct}% toward "${nextGoal.title}").`
    : `Current Net Worth is ${formatMoney(currentNetWorthBase, baseCurrency)} with ${orderedMilestones.filter((m) => m.isAccomplished).length} accomplished milestone(s).`;

  return {
    source: 'deterministic',
    summary,
    insights,
    monthlyRealVelocityBase: Number(monthlyRealVelocityBase.toFixed(2)),
    baseCurrency,
    projections,
    generatedAt: new Date().toISOString(),
  };
}
