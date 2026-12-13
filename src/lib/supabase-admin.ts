import { createClient, type SupabaseClient } from '@supabase/supabase-js';

/**
 * Falcon ERP — privileged Supabase client.
 *
 * Security rules:
 * - This module is for server-side API routes only.
 * - Never place the service-role key in source code or NEXT_PUBLIC_* variables.
 * - The project URL and service-role key must come from the deployment environment.
 * - Keep this client out of all client components and browser bundles.
 */
export const createAdminClient = (): SupabaseClient => {
  if (typeof window !== 'undefined') {
    throw new Error('Supabase Admin client can only be created on the server.');
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl) {
    throw new Error('Missing NEXT_PUBLIC_SUPABASE_URL server environment variable.');
  }

  if (!serviceRoleKey) {
    throw new Error('Missing SUPABASE_SERVICE_ROLE_KEY server environment variable.');
  }

  return createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
};
