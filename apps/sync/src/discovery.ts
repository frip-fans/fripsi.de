import { fetchOfficialHtml, nextOfficialNewsPage, officialArticleUrl, parseOfficialNewsLinks, readOfficialArticle } from "@frip-fan/core";

export const DISCOVERY_LOOKBACK_DAYS = 60;
/** Recent index notices re-read per run; notices of coming events are read on top of this. */
const ROTATION_LIMIT = 24;
/** A bound on one run's requests to the official site, far above the real number of coming events. */
const UPCOMING_SOURCE_LIMIT = 80;
export const OFFICIAL_SOURCE_UNAVAILABLE = "official_source_unavailable";
export const OFFICIAL_LAYOUT_CHANGED = "official_layout_changed";
export const OFFICIAL_ARTICLES_UNREADABLE = "official_articles_unreadable";

export interface DiscoveryResult {
  articles: Array<{ source_url: string; title: string; published_date: string | null; source_revision: string }>;
  errors: Array<{ source_url: string; code: string }>;
}

export async function discover(db: D1Database, runId: string, now: Date, force = false, request: typeof fetch = fetch): Promise<DiscoveryResult> {
  const cutoff = new Date(now.valueOf() - DISCOVERY_LOOKBACK_DAYS * 86_400_000).toISOString().slice(0, 10);
  const today = new Date(now.valueOf() + 9 * 3_600_000).toISOString().slice(0, 10);
  const links: ReturnType<typeof parseOfficialNewsLinks> = [];
  let page: string | null = "https://fripside.net/contents/news";
  const result: DiscoveryResult = { articles: [], errors: [] };
  for (let index = 0; page && index < 4; index++) {
    const currentPage: string = page;
    let html: string;
    try { html = await fetchOfficialHtml(currentPage, request); } catch {
      // Without the first index page, "no new notices" would be indistinguishable
      // from being blocked; fail the step so it is retried and then reported.
      if (index === 0) throw new Error(OFFICIAL_SOURCE_UNAVAILABLE);
      result.errors.push({ source_url: currentPage, code: "source_temporarily_unavailable" }); break;
    }
    const found = parseOfficialNewsLinks(html);
    // The official news index is never empty. A readable page without dated
    // notices means a challenge page or a redesign, not an absence of news.
    if (index === 0 && !found.some((link) => link.published_date)) throw new Error(OFFICIAL_LAYOUT_CHANGED);
    links.push(...found);
    page = found.length && found.every((link) => link.published_date && link.published_date < cutoff) ? null : nextOfficialNewsPage(html, currentPage);
  }
  // The notice for a coming event is often edited in place (a new start time, a guest, this
  // episode's theme) long after it has left the news index. There are only a few dozen events
  // a year, so every such notice is read on every run, nearest event first.
  const upcoming = await db.prepare(`SELECT s.url, MIN(e.start_date) AS first_date FROM event_sources s JOIN events e ON e.id=s.event_id
    WHERE e.published=1 AND e.archived_at IS NULL AND COALESCE(e.end_date,e.start_date)>=?
    AND (s.url LIKE 'https://fripside.net/contents/%' OR s.url LIKE 'https://www.fripside.net/contents/%')
    GROUP BY s.url ORDER BY first_date, s.url LIMIT ${UPCOMING_SOURCE_LIMIT}`).bind(today).all<{ url: string }>();
  const urls = new Set(links.filter((link) => !link.published_date || link.published_date >= cutoff).map((link) => link.url));
  const upcomingUrls = new Set<string>();
  for (const row of upcoming.results) { try { upcomingUrls.add(officialArticleUrl(row.url)); } catch { /* Only detail pages. */ } }
  for (const url of upcomingUrls) urls.add(url);
  if (!urls.size) return result;
  const cached = await db.prepare(`SELECT url,fetched_at,processed_hash FROM official_sync_sources WHERE url IN (${[...urls].map(() => "?").join(",")})`)
    .bind(...urls).all<{ url: string; fetched_at: string; processed_hash: string | null }>();
  const checkpoints = new Map(cached.results.map((row) => [row.url, row]));
  // Unseen articles first, then the notices of coming events, then the rest of the recent
  // index rotated by age so an unchanged head cannot keep older notices beyond the per-run
  // limit forever. That limit applies to the rotation only.
  const rank = (url: string) => !checkpoints.has(url) ? 0 : upcomingUrls.has(url) ? 1 : 2;
  const pending = [...urls].sort((a, b) => rank(a) - rank(b) || (checkpoints.get(a)?.fetched_at ?? "").localeCompare(checkpoints.get(b)?.fetched_at ?? ""));
  let attempted = 0, failed = 0, rotated = 0;
  for (const url of pending) {
    if (result.articles.length >= 16) break;
    if (!upcomingUrls.has(url) && ++rotated > ROTATION_LIMIT) continue;
    attempted++;
    try {
      const article = await readOfficialArticle(db, url, true, request);
      const checkpoint = checkpoints.get(article.url);
      if (!force && checkpoint?.processed_hash === article.content_hash) continue;
      await db.prepare("INSERT INTO official_sync_run_sources (run_id,url,content_hash) VALUES (?,?,?) ON CONFLICT(run_id,url) DO UPDATE SET content_hash=excluded.content_hash")
        .bind(runId, article.url, article.content_hash).run();
      result.articles.push({ source_url: article.url, title: article.title, published_date: article.published_date, source_revision: article.content_hash });
    } catch { failed++; result.errors.push({ source_url: url, code: "source_temporarily_unavailable" }); }
  }
  if (attempted && failed === attempted) throw new Error(OFFICIAL_ARTICLES_UNREADABLE);
  return result;
}
