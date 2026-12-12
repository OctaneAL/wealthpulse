import { GoogleGenAI } from '@google/genai';
import {
  buildMonthlyVelocitySeries,
  sortSnapshotsAsc,
} from '../../shared/analytics';
import {
  addDaysToDateString,
  diffCalendarDays,
  getTodayInTimeZone,
} from '../../shared/dates';
import {
  computeSnapshotValuation,
  convertCurrency,
  formatMoney,
} from '../../shared/fx';
import type {
  Account,
  Currency,
  FxRates,
  Milestone,
  MilestoneAnalysisResponse,
  MilestoneProjectionItem,
  Snapshot,
} from '../../shared/schemas';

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

  // Estimate monthly real savings velocity from up to the last 6 months of monthly velocity points
  const monthlySeries = buildMonthlyVelocitySeries(
    sortedSnaps,
    accounts,
    baseCurrency,
    latestRates
  );
  const recentMonths = monthlySeries.slice(-6);

  let monthlyRealVelocityBase = 0;
  if (recentMonths.length > 0) {
    monthlyRealVelocityBase =
      recentMonths.reduce((acc, m) => acc + m.realGrowth, 0) / recentMonths.length;
  } else if (sortedSnaps.length >= 2) {
    const first = sortedSnaps[0];
    const last = sortedSnaps[sortedSnaps.length - 1];
    const days = Math.max(1, diffCalendarDays(first.date, last.date));
    const firstNW = computeSnapshotValuation(first, accounts, baseCurrency, latestRates).netWorth;
    monthlyRealVelocityBase = ((currentNetWorthBase - firstNW) / days) * 30.44;
  }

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

export async function analyzeMilestonesWithAiFallback(params: {
  accounts: readonly Account[];
  snapshots: readonly Snapshot[];
  milestones: readonly Milestone[];
  baseCurrency: Currency;
  latestRates: FxRates;
}): Promise<MilestoneAnalysisResponse> {
  const deterministic = computeDeterministicMilestoneAnalysis(params);
  const apiKey = process.env.GEMINI_API_KEY?.trim();

  if (!apiKey || params.milestones.length === 0) {
    return deterministic;
  }

  try {
    const ai = new GoogleGenAI({ apiKey });
    const promptPayload = {
      baseCurrency: params.baseCurrency,
      monthlyRealVelocityBase: deterministic.monthlyRealVelocityBase,
      snapshotCount: params.snapshots.length,
      projections: deterministic.projections,
    };

    const response = await ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: [
        'You are a concise, quantitative personal wealth analyst.',
        'Given the deterministic milestone projections JSON below, return a JSON object with keys:',
        '{"summary": string (1-2 crisp sentences), "insights": string[] (3-4 concrete, numeric, actionable bullet strings)}.',
        'Do not invent numbers that contradict the input JSON. Keep tone sharp, direct, and free of filler.',
        `Input JSON: ${JSON.stringify(promptPayload)}`,
      ].join('\n'),
      config: {
        responseMimeType: 'application/json',
      },
    });

    const rawText = response.text?.trim();
    if (!rawText) return deterministic;

    const parsed = JSON.parse(rawText) as { summary?: unknown; insights?: unknown };
    const aiSummary =
      typeof parsed.summary === 'string' && parsed.summary.trim().length > 0
        ? parsed.summary.trim()
        : deterministic.summary;
    const aiInsights =
      Array.isArray(parsed.insights) &&
      parsed.insights.every((x) => typeof x === 'string' && x.trim().length > 0) &&
      parsed.insights.length > 0
        ? (parsed.insights as string[]).slice(0, 5)
        : deterministic.insights;

    return {
      ...deterministic,
      source: 'gemini',
      summary: aiSummary,
      insights: aiInsights,
    };
  } catch (err) {
    console.warn('[milestones-ai] Falling back to deterministic projections:', err);
    return deterministic;
  }
}
