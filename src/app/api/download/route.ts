import { handleDownloadRequest } from '@/lib/server/download-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET(req: Request): Promise<Response> {
  return handleDownloadRequest(req);
}
