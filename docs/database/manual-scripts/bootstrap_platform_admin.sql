-- Run manually in Supabase SQL Editor as the project owner.
-- Replace the email with the exact Auth user that should administer Logixa.
-- This does not create a new Auth account; it grants platform access to an existing one.

insert into public.platform_admins (user_id, display_name, is_active)
select id, 'Logixa Platform Administrator', true
from auth.users
where lower(email) = lower('REPLACE_WITH_LOGIXA_ADMIN_EMAIL')
on conflict (user_id) do update
set display_name = excluded.display_name,
    is_active = true;

-- Verify that exactly the intended account was granted access:
select pa.user_id, au.email, pa.display_name, pa.is_active, pa.created_at
from public.platform_admins pa
join auth.users au on au.id = pa.user_id
where lower(au.email) = lower('REPLACE_WITH_LOGIXA_ADMIN_EMAIL');
