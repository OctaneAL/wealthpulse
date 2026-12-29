import { GoogleGenAI } from '@google/genai';
import { computeDeterministicMilestoneAnalysis } from '../../shared/milestones';
import type {
  Account,
  Currency,
  FxRates,
  Milestone,
  MilestoneAnalysisResponse,
  Snapshot,
} from '../../shared/schemas';

export { computeDeterministicMilestoneAnalysis };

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
