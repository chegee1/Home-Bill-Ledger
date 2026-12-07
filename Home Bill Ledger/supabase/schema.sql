-- =====================================================================
-- CHEGE Home Bill Ledger: database schema for Supabase
-- =====================================================================

-- ---------- Tables ----------
create table public.profiles (
  id          uuid primary key references auth.users on delete cascade,
  name        text not null,
  email       text,
  role        text not null default 'member' check (role in ('admin','member')),
  active      boolean not null default false,   -- admin must activate new members
  created_at  timestamptz not null default now()
);

-- Private settings (holds the admin setup code). No policies = not reachable from the app.
create table public.app_settings (
  key    text primary key,
  value  text not null
);
alter table public.app_settings enable row level security;
revoke all on public.app_settings from anon, authenticated;

-- One row per month: the fixed amount every person must pay that month
create table public.periods (
  month         text primary key check (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  fixed_amount  numeric(12,2) not null check (fixed_amount >= 0),
  created_at    timestamptz not null default now()
);

-- Payments submitted by members. Only an admin can approve or reject.
create table public.payments (
  id            uuid primary key default gen_random_uuid(),
  member_id     uuid not null references public.profiles(id),
  month         text not null check (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  amount        numeric(12,2) not null check (amount > 0),
  note          text,
  proof_path    text not null,
  proof_hash    text,                            -- SHA-256 of the file, used to spot reused proofs
  status        text not null default 'pending' check (status in ('pending','approved','rejected')),
  reject_reason text,
  reviewed_by   uuid references public.profiles(id),
  reviewed_at   timestamptz,
  created_at    timestamptz not null default now()
);
create index payments_month_idx on public.payments(month);
create index payments_hash_idx  on public.payments(proof_hash);

-- Bills the admin actually paid (electricity, water...), each with proof
create table public.bill_payments (
  id          uuid primary key default gen_random_uuid(),
  month       text not null check (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  label       text not null,
  amount      numeric(12,2) not null check (amount > 0),
  proof_path  text not null,
  created_by  uuid default auth.uid() references public.profiles(id),
  created_at  timestamptz not null default now()
);
create index bill_payments_month_idx on public.bill_payments(month);

-- Append-only audit trail, written only by triggers
create table public.audit_log (
  id          bigint generated always as identity primary key,
  at          timestamptz not null default now(),
  actor       uuid,
  action      text not null,
  table_name  text not null,
  row_id      text,
  details     jsonb
);
revoke update, delete, truncate on public.audit_log from anon, authenticated;

-- ---------- Helper functions ----------
create or replace function public.is_active() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and active)
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and active and role = 'admin')
$$;

-- Lets the login screen know whether the admin account still has to be created
create or replace function public.admin_exists() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where role = 'admin')
$$;
grant execute on function public.admin_exists() to anon, authenticated;

-- ---------- New account -> profile ----------
-- Members: created inactive, the admin activates them.
-- Admin: only when the correct setup code is supplied AND no admin exists yet.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  code      text := nullif(new.raw_user_meta_data->>'admin_code', '');
  real_code text;
  uname     text := coalesce(nullif(new.raw_user_meta_data->>'name', ''), split_part(new.email, '@', 1));
begin
  if code is not null then
    if exists (select 1 from public.profiles where role = 'admin') then
      raise exception 'An admin account already exists';
    end if;
    select value into real_code from public.app_settings where key = 'admin_setup_code';
    if real_code is null or code <> real_code then
      raise exception 'Invalid admin setup code';
    end if;
    insert into public.profiles (id, name, email, role, active)
    values (new.id, uname, new.email, 'admin', true);
  else
    insert into public.profiles (id, name, email, role, active)
    values (new.id, uname, new.email, 'member', false);
  end if;
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- Integrity guards ----------
create or replace function public.payments_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.member_id <> old.member_id or new.month <> old.month
     or new.proof_path <> old.proof_path
     or new.proof_hash is distinct from old.proof_hash
     or new.created_at <> old.created_at then
    raise exception 'Member, month and proof of a payment cannot be changed';
  end if;
  if new.status <> old.status then
    new.reviewed_by := auth.uid();
    new.reviewed_at := now();
  end if;
  return new;
end $$;
create trigger payments_guard before update on public.payments
  for each row execute function public.payments_guard();

create or replace function public.profiles_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.id <> old.id then raise exception 'id cannot change'; end if;
  if old.role = 'admin' and old.active and (new.role <> 'admin' or not new.active)
     and not exists (select 1 from public.profiles where role = 'admin' and active and id <> old.id) then
    raise exception 'At least one active admin is required';
  end if;
  return new;
end $$;
create trigger profiles_guard before update on public.profiles
  for each row execute function public.profiles_guard();

-- ---------- Audit triggers ----------
create or replace function public.audit_row() returns trigger
language plpgsql security definer set search_path = public as $$
declare r jsonb; d jsonb;
begin
  if tg_op = 'DELETE' then r := to_jsonb(old); d := r;
  elsif tg_op = 'INSERT' then r := to_jsonb(new); d := r;
  else r := to_jsonb(new); d := jsonb_build_object('old', to_jsonb(old), 'new', r);
  end if;
  insert into public.audit_log (actor, action, table_name, row_id, details)
  values (auth.uid(), tg_op, tg_table_name, coalesce(r->>'id', r->>'month'), d);
  return null;
end $$;

create trigger audit_payments      after insert or update or delete on public.payments      for each row execute function public.audit_row();
create trigger audit_bill_payments after insert or update or delete on public.bill_payments for each row execute function public.audit_row();
create trigger audit_periods       after insert or update or delete on public.periods       for each row execute function public.audit_row();
create trigger audit_profiles      after insert or update or delete on public.profiles      for each row execute function public.audit_row();

-- ---------- Row Level Security ----------
alter table public.profiles      enable row level security;
alter table public.periods       enable row level security;
alter table public.payments      enable row level security;
alter table public.bill_payments enable row level security;
alter table public.audit_log     enable row level security;

-- profiles
create policy "profiles: read own or any if active" on public.profiles
  for select using (id = auth.uid() or public.is_active());
create policy "profiles: admin updates" on public.profiles
  for update using (public.is_admin()) with check (public.is_admin());

-- periods
create policy "periods: read" on public.periods
  for select using (public.is_active());
create policy "periods: admin writes" on public.periods
  for all using (public.is_admin()) with check (public.is_admin());

-- payments
create policy "payments: read" on public.payments
  for select using (public.is_active());
create policy "payments: member submits own pending" on public.payments
  for insert with check (
    member_id = auth.uid() and public.is_active()
    and status = 'pending' and reviewed_by is null and reject_reason is null
  );
create policy "payments: admin reviews" on public.payments
  for update using (public.is_admin()) with check (public.is_admin());
create policy "payments: member withdraws own pending" on public.payments
  for delete using (member_id = auth.uid() and status = 'pending' and public.is_active());

-- bill payments (admin records, every active member can read)
create policy "bills: read" on public.bill_payments
  for select using (public.is_active());
create policy "bills: admin writes" on public.bill_payments
  for all using (public.is_admin()) with check (public.is_admin());

-- audit log (read only)
create policy "audit: read" on public.audit_log
  for select using (public.is_active());

-- ---------- Private storage for proofs ----------
insert into storage.buckets (id, name, public)
values ('proofs', 'proofs', false)
on conflict (id) do nothing;

-- Folder layout: proofs/<user id>/<file> (member proofs) and proofs/bills/<file> (admin bill proofs)
create policy "proofs: read own, admin all, bills for everyone active" on storage.objects
  for select using (
    bucket_id = 'proofs' and public.is_active() and (
      (storage.foldername(name))[1] = auth.uid()::text
      or (storage.foldername(name))[1] = 'bills'
      or public.is_admin()
    )
  );

create policy "proofs: upload own, admin uploads bills" on storage.objects
  for insert with check (
    bucket_id = 'proofs' and public.is_active() and (
      (storage.foldername(name))[1] = auth.uid()::text
      or ((storage.foldername(name))[1] = 'bills' and public.is_admin())
    )
  );

-- A member may delete a file only while no reviewed payment uses it
create policy "proofs: delete own unreviewed" on storage.objects
  for delete using (
    bucket_id = 'proofs'
    and (storage.foldername(name))[1] = auth.uid()::text
    and not exists (
      select 1 from public.payments p where p.proof_path = name and p.status <> 'pending'
    )
  );

-- ---------- Live updates between phones ----------
alter publication supabase_realtime add table
  public.payments, public.bill_payments, public.periods, public.profiles, public.audit_log;
  