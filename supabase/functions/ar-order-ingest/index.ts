import { createBulkAROrderHandler } from './bulk_handler.ts';

Deno.serve(createBulkAROrderHandler({
  SUPABASE_URL: Deno.env.get('SUPABASE_URL'),
  SUPABASE_SERVICE_ROLE_KEY: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
}));
