import { handleCreateDownloadTicketRequest } from '@/lib/server/download-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  return handleCreateDownloadTicketRequest(req);
}
