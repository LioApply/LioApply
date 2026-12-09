import * as cheerio from 'cheerio';
import { ScrapedPost } from '../interfaces/ScrapedPost/iscrapedpost.interface';
import { collapseSpaces } from './text';

function toAbsoluteUrl(rawUrl: string, baseUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `${baseUrl.replace(/\/$/, '')}${trimmed.startsWith('/') ? trimmed : `/${trimmed}`}`;
}

export function collectJsonLdPostings(node: unknown, out: Record<string, any>[]): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) collectJsonLdPostings(item, out);
    return;
  }
  const obj = node as Record<string, any>;
  const type = obj['@type'];
  const isJob =
    type === 'JobPosting' || (Array.isArray(type) && type.includes('JobPosting'));
  if (isJob) out.push(obj);
  if (Array.isArray(obj['@graph'])) collectJsonLdPostings(obj['@graph'], out);
  if (Array.isArray(obj.itemListElement)) {
    for (const el of obj.itemListElement) collectJsonLdPostings(el?.item || el, out);
  }
}

function collectNextDataJobs(node: unknown, out: Record<string, any>[], depth = 0): void {
  if (!node || typeof node !== 'object' || depth > 12) return;
  if (Array.isArray(node)) {
    for (const item of node) collectNextDataJobs(item, out, depth + 1);
    return;
  }
  const obj = node as Record<string, any>;
  const title = obj.jobTitleText || obj.jobTitle || obj.header?.jobTitleText;
  const link = obj.jobLink || obj.seoJobLink || obj.header?.jobLink || obj.header?.seoJobLink;
  if (typeof title === 'string' && title.trim() && (typeof link === 'string' || obj.listingId || obj.jobListingId)) {
    out.push(obj);
    return;
  }
  for (const val of Object.values(obj)) {
    if (val && typeof val === 'object') collectNextDataJobs(val, out, depth + 1);
  }
}

/**
 * Fallback parser extracting jobs from `<script type="application/ld+json">` (`JobPosting`)
 * and `<script id="__NEXT_DATA__">` / embedded React/Apollo state when CSS selectors fail (#39).
 */
export function extractEmbeddedJsonJobs(
  html: string,
  baseUrl: string,
  locationLabel?: string,
): ScrapedPost[] {
  const $ = cheerio.load(html);
  const posts: ScrapedPost[] = [];
  const seenUrls = new Set<string>();

  const pushJob = (title: string, company: string, rawUrl: string, desc?: string) => {
    const cleanTitle = collapseSpaces(title);
    const url = toAbsoluteUrl(rawUrl, baseUrl);
    if (!cleanTitle || !url || seenUrls.has(url)) return;
    seenUrls.add(url);
    const cleanCompany = collapseSpaces(company).replace(/\d+([.,]\d+)?\s*$/, '').trim();
    const cleanDesc = desc ? collapseSpaces(cheerio.load(desc).text()).slice(0, 1000) : '';
    const header = cleanCompany ? `Vaga: ${cleanTitle} | Empresa: ${cleanCompany}` : `Vaga: ${cleanTitle}`;
    posts.push({
      title: cleanTitle,
      company: cleanCompany || undefined,
      location: locationLabel,
      url,
      link: url,
      text: cleanDesc ? `${header}\n${cleanDesc}` : header,
    });
  };

  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const parsed = JSON.parse($(el).text());
      const items: Record<string, any>[] = [];
      collectJsonLdPostings(parsed, items);
      for (const item of items) {
        pushJob(
          String(item.title || item.name || ''),
          String(item.hiringOrganization?.name || ''),
          String(item.url || item.sameAs || ''),
          typeof item.description === 'string' ? item.description : undefined,
        );
      }
    } catch {}
  });

  $('script#__NEXT_DATA__, script[type="application/json"]').each((_, el) => {
    try {
      const parsed = JSON.parse($(el).text());
      const items: Record<string, any>[] = [];
      collectNextDataJobs(parsed, items);
      for (const item of items) {
        const title = String(item.jobTitleText || item.jobTitle || item.header?.jobTitleText || '');
        const company = String(
          item.employerName ||
            item.employer?.name ||
            item.header?.employerNameFromSearch ||
            item.header?.employer?.name ||
            '',
        );
        const id = item.listingId || item.jobListingId;
        const link = String(
          item.jobLink ||
            item.seoJobLink ||
            item.header?.jobLink ||
            item.header?.seoJobLink ||
            (id ? `/job-listing/vaga-JV_IC0_KO0,4.htm?jl=${id}` : ''),
        );
        const desc = typeof (item.jobDescription || item.descriptionSnippet) === 'string'
          ? String(item.jobDescription || item.descriptionSnippet)
          : undefined;
        pushJob(title, company, link, desc);
      }
    } catch {}
  });

  return posts;
}
