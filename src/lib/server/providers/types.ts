import 'server-only';
import type {
  IntegrationMode,
  IntegrationStatus,
  InspectResponse,
} from '../contracts';
import type { PlatformId } from '../../types';
import type { ServerConfig } from '../env';
import type { SafeFetchOptions } from '../url-security';

export interface ProviderInspectContext {
  requestId: string;
  url: URL;
  canonicalUrl: string;
  config: ServerConfig;
  fetchOptions?: Pick<SafeFetchOptions, 'dnsResolver' | 'fetchFn' | 'timeoutMs' | 'bodyTimeoutMs' | 'maxRedirects'>;
}

export interface MediaProviderAdapter {
  readonly id: PlatformId;
  readonly name: string;
  readonly mode: IntegrationMode;
  readonly status: IntegrationStatus;
  matches(url: URL): boolean;
  inspect(ctx: ProviderInspectContext): Promise<InspectResponse>;
}
