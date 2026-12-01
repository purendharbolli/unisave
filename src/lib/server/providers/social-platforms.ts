import 'server-only';
import type { InspectResponse } from '../contracts';
import type { PlatformId } from '../../types';
import type { MediaProviderAdapter, ProviderInspectContext } from './types';

interface RestrictedPlatformDefinition {
  id: PlatformId;
  name: string;
  domains: readonly string[];
  notice: string;
}

const RESTRICTED_PLATFORM_DEFINITIONS: readonly RestrictedPlatformDefinition[] = [
  {
    id: 'youtube',
    name: 'YouTube',
    domains: ['youtube.com', 'youtu.be', 'music.youtube.com'],
    notice:
      'YouTube media downloads are restricted and unavailable without official platform permission.',
  },
  {
    id: 'instagram',
    name: 'Instagram',
    domains: ['instagram.com', 'instagr.am'],
    notice:
      'Instagram downloads are restricted and require authorized platform or owner API access.',
  },
  {
    id: 'facebook',
    name: 'Facebook',
    domains: ['facebook.com', 'fb.watch', 'fb.com'],
    notice:
      'Facebook downloads are restricted and require authorized platform or owner API access.',
  },
  {
    id: 'tiktok',
    name: 'TikTok',
    domains: ['tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com'],
    notice:
      'TikTok downloads are restricted and unavailable without official platform API authorization.',
  },
  {
    id: 'twitter',
    name: 'X (Twitter)',
    domains: ['x.com', 'twitter.com', 't.co'],
    notice:
      'X (Twitter) media downloads are restricted and unavailable without official API permissions.',
  },
  {
    id: 'reddit',
    name: 'Reddit',
    domains: ['reddit.com', 'redd.it', 'v.redd.it'],
    notice:
      'Reddit media downloads are restricted and unavailable without approved API integration.',
  },
  {
    id: 'vimeo',
    name: 'Vimeo',
    domains: ['vimeo.com', 'player.vimeo.com'],
    notice:
      'Vimeo downloads are currently restricted and require owner-authorized API access.',
  },
  {
    id: 'pinterest',
    name: 'Pinterest',
    domains: ['pinterest.com', 'pin.it'],
    notice:
      'Pinterest downloads are restricted and unavailable without official platform API authorization.',
  },
  {
    id: 'soundcloud',
    name: 'SoundCloud',
    domains: ['soundcloud.com', 'snd.sc'],
    notice:
      'SoundCloud downloads are currently restricted and require permitted official API integration.',
  },
];

function stripSubdomainPrefix(hostname: string): string {
  return hostname.toLowerCase().replace(/^(www\.|m\.|mobile\.)/, '');
}

export class RestrictedPlatformProvider implements MediaProviderAdapter {
  readonly id: PlatformId;
  readonly name: string;
  readonly mode = 'restricted' as const;
  readonly status = 'RESTRICTED' as const;
  private readonly domains: readonly string[];
  private readonly notice: string;

  constructor(def: RestrictedPlatformDefinition) {
    this.id = def.id;
    this.name = def.name;
    this.domains = def.domains;
    this.notice = def.notice;
  }

  matches(url: URL): boolean {
    const host = stripSubdomainPrefix(url.hostname);
    return this.domains.some((domain) => host === domain || host.endsWith(`.${domain}`));
  }

  async inspect(ctx: ProviderInspectContext): Promise<InspectResponse> {
    return {
      requestId: ctx.requestId,
      canonicalUrl: ctx.canonicalUrl,
      platformId: this.id,
      platformName: this.name,
      integrationStatus: this.status,
      integrationMode: this.mode,
      notice: this.notice,
    };
  }
}

export function createRestrictedSocialProviders(): readonly MediaProviderAdapter[] {
  return RESTRICTED_PLATFORM_DEFINITIONS.map((def) => new RestrictedPlatformProvider(def));
}
