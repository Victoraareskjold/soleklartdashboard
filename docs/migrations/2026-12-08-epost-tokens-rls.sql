-- Outlook-tokens i email_accounts skal bare kunne leses av eieren.
-- Serveren bruker nå service-nøkkelen for alt som har med tokens å gjøre
-- (lib/graph.ts og /api/email/save-auth-token), så anon-tilgang trengs ikke lenger.
-- Sjekk først hvilke regler som finnes:
--   select policyname, roles, cmd, qual from pg_policies where tablename = 'email_accounts';

alter table public.email_accounts enable row level security;

-- Fjern eventuelle åpne regler (navnene kan avvike; se spørringen over).
-- drop policy if exists "<navn>" on public.email_accounts;

create policy "Egen Outlook-konto: lese"
  on public.email_accounts for select to authenticated
  using (user_id = auth.uid());

create policy "Egen Outlook-konto: slette"
  on public.email_accounts for delete to authenticated
  using (user_id = auth.uid());
