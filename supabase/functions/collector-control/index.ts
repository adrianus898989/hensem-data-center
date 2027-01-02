// @ts-ignore Edge Functions require explicit source extensions.
import { createCollectorControlHandler } from './handler.ts';
declare const Deno: { env: { get(name: string): string | undefined }; serve(handler: (request: Request) => Promise<Response>): void };
const url = Deno.env.get('SUPABASE_URL') || '';
// This project's rollout is managed by two private database switches (default off).
// An explicit deployment setting can still force either path off independently.
function recordsPath(name: string) {
  const value = Deno.env.get(name);
  return value === undefined ? url.replace(/\/$/, '') === 'https://gmfyfzsxpxmaqtuuwgxb.supabase.co' : value === 'v1';
}
Deno.serve(createCollectorControlHandler({
  url,
  publicKey: Deno.env.get('SUPABASE_ANON_KEY') || '',
  serviceKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '',
  businessStore: recordsPath('M8_BUSINESS_RECORDS_READ'),
  businessIngest: recordsPath('M8_BUSINESS_RECORDS_INGEST'),
  // The data-center Worker identity key, matching application-entry-gate.
  // Only its hash is public; the Worker keeps PORTAL_PROXY_KEY as a secret.
  proxyKeySha256: '5ca06495bb01d44b87a8cba0a12548f0eb438b42bdc05c82f0a028a1b5daecfa',
  allowedOrigins: ['https://adrianus898989.github.io', 'https://data-center.workdesk-hub.workers.dev'],
}));
