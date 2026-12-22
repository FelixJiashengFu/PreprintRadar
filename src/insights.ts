/**
 * Local Research Radar Intelligence — computes activity timelines, source yield matrices,
 * emerging keywords, active authors, tag distributions, and transparent taste-profile weights
 * purely from the user's local library & recommendations (no external API calls).
 */
import type { Mark, RecInfo } from "./dto.ts";
import { type Profile, tokens } from "./rank.ts";
import { localDayKey } from "./schedule.ts";
import type { Paper, Source, Topic } from "./types.ts";

export interface InsightsInput {
  papers: Paper[];
  recs: Map<string, RecInfo>;
  marks: Map<string, Mark>;
  topics: Topic[];
  profile: Profile | null;
  nowMs?: number;
}

export interface InsightsReport {
  generatedAt: string;
  kpi: {
    totalPapers: number;
    totalRecs: number;
    unreadCount: number;
    starredCount: number;
    likedCount: number;
    dislikedCount: number;
    notedCount: number;
    taggedCount: number;
    activeTopics: number;
    coveredSources: number;
  };
  dailyActivity: { day: string; label: string; count: number; bySource: Record<string, number> }[];
  sourceStats: { source: Source; count: number; avgScore: number | null; liked: number; starred: number }[];
  topicStats: { id: number; name: string; enabled: boolean; count: number; unread: number; avgScore: number | null; liked: number }[];
  trendingTerms: { term: string; recentCount: number; totalCount: number; lift: number; rising: boolean }[];
  topAuthors: { name: string; count: number; sources: Source[]; latestDate: string }[];
  topCategories: { category: string; count: number }[];
  topTags: { tag: string; count: number }[];
  tasteProfile: {
    active: boolean;
    positive: { term: string; weight: number }[];
    negative: { term: string; weight: number }[];
  };
}

export function computeInsights(input: InsightsInput): InsightsReport {
  const nowMs = input.nowMs ?? Date.now();
  const { papers, recs, marks, topics, profile } = input;
  const byUid = new Map(papers.map((p) => [p.uid, p]));

  let unreadCount = 0;
  for (const r of recs.values()) if (!r.read) unreadCount++;

  let starredCount = 0;
  let likedCount = 0;
  let dislikedCount = 0;
  let notedCount = 0;
  let taggedCount = 0;
  const tagCounts = new Map<string, number>();

  for (const m of marks.values()) {
    if (m.starred) starredCount++;
    if (m.rating > 0) likedCount++;
    if (m.rating < 0) dislikedCount++;
    if (m.note?.trim()) notedCount++;
    if (m.tags?.length) {
      taggedCount++;
      for (const tag of m.tags) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
    }
  }

  // Build 21-day timeline based on recommendation creation time (or paper updated time when no recs yet).
  const days = 21;
  const dayBuckets = new Map<string, { count: number; bySource: Record<string, number> }>();
  const dayOrder: { day: string; label: string }[] = [];
  for (let i = days - 1; i >= 0; i--) {
    // A local day can last 23 or 25 hours.
    const d = new Date(nowMs);
    d.setDate(d.getDate() - i);
    const key = localDayKey(d);
    dayBuckets.set(key, { count: 0, bySource: {} });
    dayOrder.push({ day: key, label: `${d.getMonth() + 1}/${d.getDate()}` });
  }

  const corpusPapers: Paper[] = recs.size
    ? [...recs.keys()].map((uid) => byUid.get(uid)).filter((p): p is Paper => !!p)
    : papers;

  for (const p of corpusPapers) {
    const rec = recs.get(p.uid);
    const ts = Date.parse(rec?.createdAt || p.updated || p.published);
    if (!Number.isFinite(ts)) continue;
    const key = localDayKey(new Date(ts));
    const b = dayBuckets.get(key);
    if (b) {
      b.count++;
      b.bySource[p.source] = (b.bySource[p.source] ?? 0) + 1;
    }
  }

  const dailyActivity = dayOrder.map(({ day, label }) => {
    const b = dayBuckets.get(day)!;
    return { day, label, count: b.count, bySource: b.bySource };
  });

  // Per-source stats
  const srcMap = new Map<Source, { count: number; scoreSum: number; scoreN: number; liked: number; starred: number }>();
  for (const p of papers) {
    const s = srcMap.get(p.source) ?? { count: 0, scoreSum: 0, scoreN: 0, liked: 0, starred: 0 };
    s.count++;
    const rec = recs.get(p.uid);
    if (rec && Number.isFinite(rec.score)) {
      s.scoreSum += rec.score;
      s.scoreN++;
    }
    const m = marks.get(p.uid);
    if (m?.rating && m.rating > 0) s.liked++;
    if (m?.starred) s.starred++;
    srcMap.set(p.source, s);
  }
  const sourceStats = [...srcMap.entries()]
    .map(([source, s]) => ({
      source,
      count: s.count,
      avgScore: s.scoreN ? Math.round(s.scoreSum / s.scoreN) : null,
      liked: s.liked,
      starred: s.starred,
    }))
    .sort((a, b) => b.count - a.count);

  // Per-topic stats
  const topicMap = new Map<number, { count: number; unread: number; scoreSum: number; liked: number }>();
  for (const [uid, rec] of recs.entries()) {
    const m = marks.get(uid);
    for (const tid of rec.topicIds) {
      const cur = topicMap.get(tid) ?? { count: 0, unread: 0, scoreSum: 0, liked: 0 };
      cur.count++;
      if (!rec.read) cur.unread++;
      cur.scoreSum += rec.score ?? 0;
      if (m?.rating && m.rating > 0) cur.liked++;
      topicMap.set(tid, cur);
    }
  }
  const topicStats = topics.map((t) => {
    const s = topicMap.get(t.id) ?? { count: 0, unread: 0, scoreSum: 0, liked: 0 };
    return {
      id: t.id,
      name: t.name,
      enabled: t.enabled,
      count: s.count,
      unread: s.unread,
      avgScore: s.count ? Math.round(s.scoreSum / s.count) : null,
      liked: s.liked,
    };
  }).sort((a, b) => b.count - a.count);

  // Trending keywords: compare last 7 days vs earlier papers
  const weekCutoff = nowMs - 7 * 86_400_000;
  const recentDf = new Map<string, number>();
  const earlierDf = new Map<string, number>();
  let recentDocs = 0;
  let earlierDocs = 0;

  for (const p of corpusPapers) {
    const ts = Date.parse(p.updated || p.published);
    const isRecent = !Number.isFinite(ts) || ts >= weekCutoff;
    const uniq = new Set(tokens(p));
    if (isRecent) {
      recentDocs++;
      for (const t of uniq) recentDf.set(t, (recentDf.get(t) ?? 0) + 1);
    } else {
      earlierDocs++;
      for (const t of uniq) earlierDf.set(t, (earlierDf.get(t) ?? 0) + 1);
    }
  }
  const trendingTerms = [...recentDf.entries()]
    .filter(([, count]) => count >= (recentDocs >= 5 ? 2 : 1))
    .map(([term, recentCount]) => {
      const prevCount = earlierDf.get(term) ?? 0;
      const recentRate = recentCount / Math.max(1, recentDocs);
      const prevRate = (prevCount + 0.5) / Math.max(1, earlierDocs + 1);
      const lift = earlierDocs >= 3 ? Math.round((recentRate / prevRate) * 10) / 10 : 1;
      return {
        term,
        recentCount,
        totalCount: recentCount + prevCount,
        lift,
        rising: earlierDocs >= 3 && lift >= 1.5 && recentCount >= 2,
      };
    })
    .sort((a, b) => (b.rising ? 1 : 0) - (a.rising ? 1 : 0) || b.recentCount - a.recentCount || b.lift - a.lift)
    .slice(0, 24);

  // Active authors
  const authorMap = new Map<string, { name: string; count: number; sources: Set<Source>; latestDate: string }>();
  for (const p of corpusPapers) {
    const seen = new Set<string>();
    for (const rawName of p.authors) {
      const key = rawName.toLowerCase().trim();
      if (!key || key.length < 3 || seen.has(key)) continue;
      seen.add(key);
      const cur = authorMap.get(key) ?? { name: rawName, count: 0, sources: new Set<Source>(), latestDate: "" };
      cur.count++;
      cur.sources.add(p.source);
      const dt = (p.updated || p.published || "").slice(0, 10);
      if (dt > cur.latestDate) cur.latestDate = dt;
      authorMap.set(key, cur);
    }
  }
  const topAuthors = [...authorMap.values()]
    .filter((a) => a.count >= (corpusPapers.length >= 8 ? 2 : 1))
    .sort((a, b) => b.count - a.count || b.latestDate.localeCompare(a.latestDate))
    .slice(0, 15)
    .map((a) => ({ name: a.name, count: a.count, sources: [...a.sources], latestDate: a.latestDate }));

  // Categories
  const catMap = new Map<string, number>();
  for (const p of corpusPapers) {
    for (const c of p.categories) catMap.set(c, (catMap.get(c) ?? 0) + 1);
  }
  const topCategories = [...catMap.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 14)
    .map(([category, count]) => ({ category, count }));

  const topTags = [...tagCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 20)
    .map(([tag, count]) => ({ tag, count }));

  const explained = profile?.active ? profile.explain(14) : { positive: [], negative: [] };

  return {
    generatedAt: new Date(nowMs).toISOString(),
    kpi: {
      totalPapers: papers.length,
      totalRecs: recs.size,
      unreadCount,
      starredCount,
      likedCount,
      dislikedCount,
      notedCount,
      taggedCount,
      activeTopics: topics.filter((t) => t.enabled).length,
      coveredSources: srcMap.size,
    },
    dailyActivity,
    sourceStats,
    topicStats,
    trendingTerms,
    topAuthors,
    topCategories,
    topTags,
    tasteProfile: {
      active: !!profile?.active,
      positive: explained.positive,
      negative: explained.negative,
    },
  };
}
