-- Merknader: kategori, festing og redigering (08.12.2026)
-- Kjøres i Supabase SQL editor før ny kode deployes.

alter table public.lead_notes
  add column if not exists category text,
  add column if not exists pinned boolean not null default false,
  add column if not exists updated_at timestamp with time zone;

-- Gyldige kategorier (null = ingen kategori)
alter table public.lead_notes drop constraint if exists lead_notes_category_check;
alter table public.lead_notes
  add constraint lead_notes_category_check
  check (category is null or category = any (array['samtale','befaring','tilbud','intern','annet']));

create index if not exists lead_notes_lead_id_idx on public.lead_notes (lead_id);
create index if not exists lead_notes_note_id_idx on public.lead_notes (note_id);
