import { ReadError } from '@/lib/workspace/server';
import { worksRead, worksWrite } from '@/lib/works/service';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store', Vary: 'Authorization, X-Workspace-Access-Revision' };
function failure(error: unknown) {
  return Response.json({ error: error instanceof Error ? error.message : 'Works could not be loaded.' },
    { status: error instanceof ReadError ? error.status : 400, headers });
}
export async function GET(request: Request) {
  try { return Response.json(await worksRead(request), { headers }); } catch (error) { return failure(error); }
}
export async function POST(request: Request) {
  try {
    const result = await worksWrite(request);
    return Response.json(result.conflict ? { ...result, error: result.message } : result, { status: result.conflict ? 409 : 200, headers });
  } catch (error) { return failure(error); }
}
