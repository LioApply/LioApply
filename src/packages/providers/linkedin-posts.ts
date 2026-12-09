import { ILocationOption, IProviderConfig } from '../../interfaces/isearch/isearch.interface';
import { ScrapedPost } from '../../interfaces/ScrapedPost/iscrapedpost.interface';
import { LinkedinApifyService } from '../../services/Linkedin/linkedin-apify.service';
import { mergeProviderOverrides } from '../../utils/provider';
import { collapseSpaces } from '../../utils/text';

export function parseLinkedinApifyPostsPayload(payload: unknown, locationLabel?: string): ScrapedPost[] {
  if (!Array.isArray(payload)) return [];
  return payload.flatMap((item: Record<string, any>) => {
    const text = collapseSpaces(String(item?.content || item?.text || ''));
    const url = String(item?.linkedinUrl || item?.url || '').trim();
    if (!text || !url) return [];
    const author = collapseSpaces(String(item?.author?.name || item?.company || ''));
    const firstLine = text.split(/[.!?\n]/)[0]?.slice(0, 80).trim();
    return [
      {
        title: firstLine || 'Vaga via LinkedIn Post',
        company: author || undefined,
        location: locationLabel,
        url,
        link: url,
        text,
      },
    ];
  });
}

const apifyService = new LinkedinApifyService();

export const linkedinPostsProvider: IProviderConfig = {
  name: 'linkedin-posts',
  isLinkedinPosts: true,
  supportsLocation: (loc?: ILocationOption) => Boolean(loc?.workplaceTypes?.includes('remote')),
  buildSearchUrl: (query: string) =>
    `apify://linkedin-posts?q=${encodeURIComponent(query.trim())}`,
  selectors: {
    container: '',
    jobTitle: '',
    companyName: '',
    jobLink: '',
    waitSelector: 'body',
    baseUrl: 'https://www.linkedin.com',
  },
  fetchJobs: async (query: string, location?: ILocationOption): Promise<ScrapedPost[]> => {
    const raw = await apifyService.scrapeLinkedinPosts([query]);
    return raw
      .filter((p) => p.text?.trim() && p.url?.trim())
      .map((p) => ({
        ...p,
        title:
          p.title && p.title !== 'Vaga via LinkedIn Post'
            ? p.title
            : collapseSpaces(p.text).slice(0, 80) || 'Vaga via LinkedIn Post',
        location: p.location || location?.label,
        link: p.url,
      }));
  },
};

export function linkedinPosts(overrides?: Partial<IProviderConfig>): IProviderConfig {
  return mergeProviderOverrides(linkedinPostsProvider, overrides);
}

export const createLinkedinPostsProvider = linkedinPosts;
