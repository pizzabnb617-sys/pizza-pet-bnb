-- ============================================================
-- PIZZA的家毛孩管理系統 — 第一階段資料庫結構
-- 使用方式：在 Supabase 專案的 SQL Editor 貼上整份執行。
-- 可以重複執行（idempotent），不會刪除既有資料。
-- ============================================================

create extension if not exists pgcrypto;

-- ------------------------------------------------------------
-- 流水號（飼主 / 狗 / 貓 / 其他動物分開編號）
-- ------------------------------------------------------------
create sequence if not exists public.owner_code_seq start with 1;
create sequence if not exists public.dog_code_seq   start with 1;
create sequence if not exists public.cat_code_seq   start with 1;
create sequence if not exists public.pet_code_seq   start with 1;

-- ------------------------------------------------------------
-- 資料表
-- ------------------------------------------------------------

-- 家人白名單：只有列在這裡的登入帳號才能看 / 改資料
create table if not exists public.family_members (
  user_id      uuid primary key references auth.users (id) on delete cascade,
  email        text not null,
  display_name text not null default '',
  role         text not null default 'member' check (role in ('admin', 'member')),
  created_at   timestamptz not null default now()
);

create table if not exists public.owners (
  id                uuid primary key default gen_random_uuid(),
  owner_code        text unique,
  name              text not null check (btrim(name) <> ''),
  phone             text not null check (btrim(phone) <> ''),
  line_name         text not null default '',
  address           text not null default '',
  emergency_contact text not null default '',
  notes             text not null default '',
  created_by        uuid references auth.users (id),
  updated_by        uuid references auth.users (id),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  deleted_at        timestamptz
);

create table if not exists public.pets (
  id              uuid primary key default gen_random_uuid(),
  pet_code        text unique,
  owner_id        uuid not null references public.owners (id),
  name            text not null check (btrim(name) <> ''),
  species         text not null default 'dog' check (species in ('dog', 'cat', 'other')),
  breed           text not null default '',
  sex             text not null default 'unknown' check (sex in ('male', 'female', 'unknown')),
  birthday        date,
  weight_kg       numeric(6, 2) check (weight_kg is null or weight_kg > 0),
  neutered        text not null default 'unknown' check (neutered in ('yes', 'no', 'unknown')),
  important_notes text not null default '',
  personality     text not null default '',
  diet            text not null default '',
  health_notes    text not null default '',
  habits          text not null default '',
  vet_info        text not null default '',
  notes           text not null default '',
  created_by      uuid references auth.users (id),
  updated_by      uuid references auth.users (id),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  deleted_at      timestamptz
);

create table if not exists public.pet_photos (
  id           uuid primary key default gen_random_uuid(),
  pet_id       uuid not null references public.pets (id) on delete cascade,
  storage_path text not null,
  caption      text not null default '',
  sort_order   integer not null default 0,
  created_by   uuid references auth.users (id),
  created_at   timestamptz not null default now()
);

create index if not exists owners_deleted_idx on public.owners (deleted_at);
create index if not exists pets_deleted_idx   on public.pets (deleted_at);
create index if not exists pets_owner_idx     on public.pets (owner_id);
create index if not exists pet_photos_pet_idx on public.pet_photos (pet_id, sort_order);

-- ------------------------------------------------------------
-- 權限判斷函式（security definer，避免 RLS 互相遞迴）
-- ------------------------------------------------------------
create or replace function public.is_family_member()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.family_members where user_id = auth.uid()
  );
$$;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.family_members
    where user_id = auth.uid() and role = 'admin'
  );
$$;

revoke all on function public.is_family_member() from public;
revoke all on function public.is_admin() from public;
grant execute on function public.is_family_member() to authenticated;
grant execute on function public.is_admin() to authenticated;

-- ------------------------------------------------------------
-- 編號自動產生 + 編號不可更改 + updated_at
-- ------------------------------------------------------------
create or replace function public.assign_owner_code()
returns trigger
language plpgsql
as $$
begin
  if new.owner_code is null or btrim(new.owner_code) = '' then
    new.owner_code := 'OWN-' || lpad(nextval('public.owner_code_seq')::text, 5, '0');
  end if;
  return new;
end;
$$;

create or replace function public.assign_pet_code()
returns trigger
language plpgsql
as $$
begin
  if new.pet_code is null or btrim(new.pet_code) = '' then
    if new.species = 'dog' then
      new.pet_code := 'DOG-' || lpad(nextval('public.dog_code_seq')::text, 5, '0');
    elsif new.species = 'cat' then
      new.pet_code := 'CAT-' || lpad(nextval('public.cat_code_seq')::text, 5, '0');
    else
      new.pet_code := 'PET-' || lpad(nextval('public.pet_code_seq')::text, 5, '0');
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.prevent_code_change()
returns trigger
language plpgsql
as $$
begin
  if tg_table_name = 'pets' and new.pet_code is distinct from old.pet_code then
    raise exception '毛孩編號建立後不能更改';
  end if;
  if tg_table_name = 'owners' and new.owner_code is distinct from old.owner_code then
    raise exception '飼主編號建立後不能更改';
  end if;
  return new;
end;
$$;

create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- 每隻毛孩最多 5 張照片
create or replace function public.enforce_photo_limit()
returns trigger
language plpgsql
as $$
begin
  if (select count(*) from public.pet_photos where pet_id = new.pet_id) >= 5 then
    raise exception '每隻毛孩最多只能有 5 張照片';
  end if;
  return new;
end;
$$;

drop trigger if exists owners_assign_code on public.owners;
create trigger owners_assign_code
  before insert on public.owners
  for each row execute function public.assign_owner_code();

drop trigger if exists pets_assign_code on public.pets;
create trigger pets_assign_code
  before insert on public.pets
  for each row execute function public.assign_pet_code();

drop trigger if exists owners_prevent_code_change on public.owners;
create trigger owners_prevent_code_change
  before update on public.owners
  for each row execute function public.prevent_code_change();

drop trigger if exists pets_prevent_code_change on public.pets;
create trigger pets_prevent_code_change
  before update on public.pets
  for each row execute function public.prevent_code_change();

drop trigger if exists owners_touch_updated_at on public.owners;
create trigger owners_touch_updated_at
  before update on public.owners
  for each row execute function public.touch_updated_at();

drop trigger if exists pets_touch_updated_at on public.pets;
create trigger pets_touch_updated_at
  before update on public.pets
  for each row execute function public.touch_updated_at();

drop trigger if exists pet_photos_limit on public.pet_photos;
create trigger pet_photos_limit
  before insert on public.pet_photos
  for each row execute function public.enforce_photo_limit();

-- ------------------------------------------------------------
-- RLS：只有家人白名單可以存取
-- 一般刪除走軟刪除（update deleted_at）；真正刪除只有 admin
-- ------------------------------------------------------------
alter table public.family_members enable row level security;
alter table public.owners         enable row level security;
alter table public.pets           enable row level security;
alter table public.pet_photos     enable row level security;

-- family_members：家人可查看名單；只有 admin 可新增/修改/移除
drop policy if exists family_members_select on public.family_members;
create policy family_members_select on public.family_members
  for select to authenticated
  using (public.is_family_member() or user_id = auth.uid());

drop policy if exists family_members_insert on public.family_members;
create policy family_members_insert on public.family_members
  for insert to authenticated
  with check (public.is_admin());

drop policy if exists family_members_update on public.family_members;
create policy family_members_update on public.family_members
  for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists family_members_delete on public.family_members;
create policy family_members_delete on public.family_members
  for delete to authenticated
  using (public.is_admin());

-- owners
drop policy if exists owners_select on public.owners;
create policy owners_select on public.owners
  for select to authenticated using (public.is_family_member());

drop policy if exists owners_insert on public.owners;
create policy owners_insert on public.owners
  for insert to authenticated with check (public.is_family_member());

drop policy if exists owners_update on public.owners;
create policy owners_update on public.owners
  for update to authenticated
  using (public.is_family_member()) with check (public.is_family_member());

drop policy if exists owners_delete on public.owners;
create policy owners_delete on public.owners
  for delete to authenticated using (public.is_admin());

-- pets
drop policy if exists pets_select on public.pets;
create policy pets_select on public.pets
  for select to authenticated using (public.is_family_member());

drop policy if exists pets_insert on public.pets;
create policy pets_insert on public.pets
  for insert to authenticated with check (public.is_family_member());

drop policy if exists pets_update on public.pets;
create policy pets_update on public.pets
  for update to authenticated
  using (public.is_family_member()) with check (public.is_family_member());

drop policy if exists pets_delete on public.pets;
create policy pets_delete on public.pets
  for delete to authenticated using (public.is_admin());

-- pet_photos（刪除照片是日常操作，家人都可以）
drop policy if exists pet_photos_select on public.pet_photos;
create policy pet_photos_select on public.pet_photos
  for select to authenticated using (public.is_family_member());

drop policy if exists pet_photos_insert on public.pet_photos;
create policy pet_photos_insert on public.pet_photos
  for insert to authenticated with check (public.is_family_member());

drop policy if exists pet_photos_update on public.pet_photos;
create policy pet_photos_update on public.pet_photos
  for update to authenticated
  using (public.is_family_member()) with check (public.is_family_member());

drop policy if exists pet_photos_delete on public.pet_photos;
create policy pet_photos_delete on public.pet_photos
  for delete to authenticated using (public.is_family_member());

-- ------------------------------------------------------------
-- 照片儲存空間（private bucket，只有家人可以讀寫）
-- ------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('pet-photos', 'pet-photos', false)
on conflict (id) do update set public = false;

drop policy if exists pet_photos_storage_select on storage.objects;
create policy pet_photos_storage_select on storage.objects
  for select to authenticated
  using (bucket_id = 'pet-photos' and public.is_family_member());

drop policy if exists pet_photos_storage_insert on storage.objects;
create policy pet_photos_storage_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'pet-photos' and public.is_family_member());

drop policy if exists pet_photos_storage_update on storage.objects;
create policy pet_photos_storage_update on storage.objects
  for update to authenticated
  using (bucket_id = 'pet-photos' and public.is_family_member())
  with check (bucket_id = 'pet-photos' and public.is_family_member());

drop policy if exists pet_photos_storage_delete on storage.objects;
create policy pet_photos_storage_delete on storage.objects
  for delete to authenticated
  using (bucket_id = 'pet-photos' and public.is_family_member());
