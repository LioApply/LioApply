import { ILocationOption, IProviderConfig } from '../../interfaces/isearch/isearch.interface';
import { LinkedinApifyService } from '../../services/Linkedin/linkedin-apify.service';
import { PlaywrightService } from '../../services/playWrightService/scrapservice.service';
import { createGithubVagasProvider, githubVagas, githubVagasProvider, parseGithubIssuesPayload } from './github-vagas';
import { createGlassdoorProvider, glassdoor, glassdoorProvider } from './glassdoor';
import {
  buildBackendRequest,
  buildDorkQueries,
  canonicalizeDorkUrl,
  createGoogleDorkProvider,
  decodeDuckDuckGoUrl,
  extractJobMetadataFromDorkResult,
  googleDork,
  googleDorkProvider,
  parseBraveSearchPayload,
  parseDuckDuckGoHtml,
  parseGoogleCsePayload,
  parseSearxngPayload,
  parseSerpApiPayload,
  redactSearchUrl,
  resolveGoogleDorkBackend,
  resolveGoogleDorkBackendChain,
} from './google-dork';
import { createIndeedProvider, indeed, indeedProvider } from './indeed';
import { createLinkedinProvider, linkedin, linkedinProvider } from './linkedin';
import {
  createLinkedinPostsProvider,
  linkedinPosts,
  linkedinPostsProvider,
  parseLinkedinApifyPostsPayload,
} from './linkedin-posts';
import { createRemotarProvider, remotar, remotarProvider } from './remotar';
import { createRemotiveProvider, parseRemotiveJobsPayload, remotive, remotiveProvider } from './remotive';
import { createWeworkremotelyProvider, parseRssFeedXml, rssFeed, weworkremotely, weworkremotelyProvider } from './rss';

export type BuiltinProviderName =
  | 'linkedin'
  | 'linkedin-posts'
  | 'glassdoor'
  | 'remotar'
  | 'indeed'
  | 'remotive'
  | 'github-vagas'
  | 'weworkremotely'
  | 'google-dork';

export const PROVIDER_REGISTRY: Record<BuiltinProviderName, IProviderConfig> = {
  linkedin: linkedinProvider,
  'linkedin-posts': linkedinPostsProvider,
  glassdoor: glassdoorProvider,
  remotar: remotarProvider,
  indeed: indeedProvider,
  remotive: remotiveProvider,
  'github-vagas': githubVagasProvider,
  weworkremotely: weworkremotelyProvider,
  'google-dork': googleDorkProvider,
};

export const DEFAULT_WEB_PROVIDERS: IProviderConfig[] = [
  glassdoorProvider,
  linkedinProvider,
  remotarProvider,
];

export function resolveLocationPreset(rawLocation: string): ILocationOption {
  const normalized = rawLocation.trim().toLowerCase();
  return {
    label: normalized,
    workplaceTypes: ['remote', 'onsite', 'hybrid'],
    locationQuery: normalized.replace(/\s+/g, '-'),
  };
}

export function resolveProviders(
  inputs?: Array<BuiltinProviderName | string | IProviderConfig>,
): IProviderConfig[] {
  if (!inputs?.length) return [...DEFAULT_WEB_PROVIDERS];

  const available = Object.keys(PROVIDER_REGISTRY).join(', ');

  return inputs.map((item) => {
    if (typeof item === 'string') {
      const key = item.trim().toLowerCase() as BuiltinProviderName;
      const found = PROVIDER_REGISTRY[key];
      if (!found) {
        throw new Error(
          `Provider desconhecido: "${item}". Providers disponíveis: ${available}.`,
        );
      }
      return found;
    }

    if (item && typeof item === 'object' && 'name' in item && typeof item.name === 'string') {
      return item;
    }

    throw new Error(
      `Configuração de provider inválida: ${JSON.stringify(item)}. Informe um nome válido (${available}) ou um objeto IProviderConfig.`,
    );
  });
}

export {
  linkedin,
  linkedinProvider,
  createLinkedinProvider,
  linkedinPosts,
  linkedinPostsProvider,
  createLinkedinPostsProvider,
  parseLinkedinApifyPostsPayload,
  glassdoor,
  glassdoorProvider,
  createGlassdoorProvider,
  remotar,
  remotarProvider,
  createRemotarProvider,
  indeed,
  indeedProvider,
  createIndeedProvider,
  remotive,
  remotiveProvider,
  createRemotiveProvider,
  parseRemotiveJobsPayload,
  githubVagas,
  githubVagasProvider,
  createGithubVagasProvider,
  parseGithubIssuesPayload,
  rssFeed,
  parseRssFeedXml,
  weworkremotely,
  weworkremotelyProvider,
  createWeworkremotelyProvider,
  googleDork,
  googleDorkProvider,
  createGoogleDorkProvider,
  buildDorkQueries,
  buildBackendRequest,
  canonicalizeDorkUrl,
  decodeDuckDuckGoUrl,
  extractJobMetadataFromDorkResult,
  parseDuckDuckGoHtml,
  parseSearxngPayload,
  parseBraveSearchPayload,
  parseGoogleCsePayload,
  parseSerpApiPayload,
  redactSearchUrl,
  resolveGoogleDorkBackend,
  resolveGoogleDorkBackendChain,
  PlaywrightService,
  LinkedinApifyService,
};
