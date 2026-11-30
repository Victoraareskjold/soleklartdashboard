-- Leadtype: skiller solcelleleads fra ladeleads (bedriftslading fra /lading).
-- Kjør én gang i Supabase (SQL Editor). Trygt å kjøre flere ganger.
--
-- Før denne er kjørt lagrer pvwebsites ladeleads uten kolonnen (de kjennes
-- da igjen på status 23 og notatet), så ingen leads går tapt.

alter table public.leads
  add column if not exists lead_type text not null default 'sol';

alter table public.leads
  drop constraint if exists leads_lead_type_check;
alter table public.leads
  add constraint leads_lead_type_check check (lead_type in ('sol', 'lading'));

-- Eksisterende ladeleads
update public.leads
set lead_type = 'lading'
where lead_type <> 'lading'
  and (status = 23 or note ilike '%Bedriftslading%' or note ilike '%Type: Lading%');

create index if not exists leads_lead_type_idx on public.leads (lead_type);
