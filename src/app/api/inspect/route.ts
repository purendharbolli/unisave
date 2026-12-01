import { handleInspectRequest } from '@/lib/server/inspect-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  return handleInspectRequest(req);
}
