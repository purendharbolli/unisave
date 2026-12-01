import 'server-only';
import { DirectMediaProvider } from './direct-media';
import { createRestrictedSocialProviders } from './social-platforms';
import type { MediaProviderAdapter } from './types';

export class ProviderRegistry {
  private readonly adapters: readonly MediaProviderAdapter[];

  constructor(adapters?: readonly MediaProviderAdapter[]) {
    this.adapters = adapters ?? [
      ...createRestrictedSocialProviders(),
      new DirectMediaProvider(),
    ];
  }

  resolve(url: URL): MediaProviderAdapter | null {
    for (const adapter of this.adapters) {
      if (adapter.matches(url)) {
        return adapter;
      }
    }
    return null;
  }

  listAdapters(): readonly MediaProviderAdapter[] {
    return this.adapters;
  }
}

let defaultRegistry: ProviderRegistry | null = null;

export function getDefaultProviderRegistry(): ProviderRegistry {
  if (!defaultRegistry) {
    defaultRegistry = new ProviderRegistry();
  }
  return defaultRegistry;
}
