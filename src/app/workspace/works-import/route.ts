import { worksImportRequest } from '@/lib/works/import-service';
import { ReadError } from '@/lib/workspace/server';
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;
export async function POST(request: Request) {
  const headers = { 'Cache-Control': 'private, no-store', Vary: 'Authorization' };
  try { return Response.json(await worksImportRequest(request), { headers }); }
  catch (error) { return Response.json({ error: error instanceof Error ? error.message : 'Works import failed.' }, { status: error instanceof ReadError ? error.status : 400, headers }); }
}
