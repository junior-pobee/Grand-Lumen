create table if not exists public.grand_lumen_team_chat_preferences (
  conversation_id uuid primary key references public.grand_lumen_team_conversations(id) on delete cascade,
  background_style text not null default 'midnight' check (background_style in ('midnight', 'paper', 'aurora')),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

alter table public.grand_lumen_team_chat_preferences enable row level security;

revoke all on table public.grand_lumen_team_chat_preferences from public, anon;
grant select, insert, update on table public.grand_lumen_team_chat_preferences to authenticated;

drop policy if exists grand_lumen_team_chat_preferences_read_members on public.grand_lumen_team_chat_preferences;
create policy grand_lumen_team_chat_preferences_read_members
on public.grand_lumen_team_chat_preferences for select to authenticated
using (
  exists (
    select 1
    from public.grand_lumen_team_conversations cv
    join public.grand_lumen_team_connections c on c.id = cv.connection_id
    where cv.id = conversation_id
      and (c.user_low = auth.uid() or c.user_high = auth.uid())
  )
);

drop policy if exists grand_lumen_team_chat_preferences_insert_members on public.grand_lumen_team_chat_preferences;
create policy grand_lumen_team_chat_preferences_insert_members
on public.grand_lumen_team_chat_preferences for insert to authenticated
with check (
  updated_by = auth.uid()
  and exists (
    select 1
    from public.grand_lumen_team_conversations cv
    join public.grand_lumen_team_connections c on c.id = cv.connection_id
    where cv.id = conversation_id
      and (c.user_low = auth.uid() or c.user_high = auth.uid())
  )
);

drop policy if exists grand_lumen_team_chat_preferences_update_members on public.grand_lumen_team_chat_preferences;
create policy grand_lumen_team_chat_preferences_update_members
on public.grand_lumen_team_chat_preferences for update to authenticated
using (
  exists (
    select 1
    from public.grand_lumen_team_conversations cv
    join public.grand_lumen_team_connections c on c.id = cv.connection_id
    where cv.id = conversation_id
      and (c.user_low = auth.uid() or c.user_high = auth.uid())
  )
)
with check (
  updated_by = auth.uid()
  and exists (
    select 1
    from public.grand_lumen_team_conversations cv
    join public.grand_lumen_team_connections c on c.id = cv.connection_id
    where cv.id = conversation_id
      and (c.user_low = auth.uid() or c.user_high = auth.uid())
  )
);

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
       where pubname = 'supabase_realtime'
         and schemaname = 'public'
         and tablename = 'grand_lumen_team_chat_preferences'
     ) then
    alter publication supabase_realtime add table public.grand_lumen_team_chat_preferences;
  end if;
end;
$$;
