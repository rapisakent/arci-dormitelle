-- =====================================================================
-- Residence & Management Suite  |  supabase/schema.sql
-- Shared Supabase Project: Public/Tenant Portal + Separate Admin Console
-- Run in: Supabase Dashboard -> SQL Editor (top to bottom, once)
-- =====================================================================

-- ---------- 1. TABLES (Core 3NF + Occupancies, Electricity, Roles, Audit)
CREATE TABLE IF NOT EXISTS public.profiles (
  id          uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name   text NOT NULL,
  email       text NOT NULL UNIQUE,
  phone       text,
  avatar_url  text,
  role        text NOT NULL DEFAULT 'user' CHECK (role IN ('admin','user')),
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Separate, user-uneditable role table for RBAC enforcement
CREATE TABLE IF NOT EXISTS public.user_roles (
  user_id     uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  role        text NOT NULL CHECK (role IN ('admin','user')),
  granted_at  timestamptz NOT NULL DEFAULT now(),
  granted_by  uuid REFERENCES auth.users(id) ON DELETE SET NULL
);

DO $$ BEGIN
  CREATE TYPE public.listing_type AS ENUM ('dormitory', 'unit');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS public.properties (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name              text NOT NULL,
  address           text NOT NULL,
  description       text,
  type              public.listing_type NOT NULL,
  property_category text NOT NULL DEFAULT 'boarding_house'
                    CHECK (property_category IN ('studio_type','boarding_house')),
  rate_basis        text NOT NULL DEFAULT 'per_head'
                    CHECK (rate_basis IN ('per_room','per_head')),
  image_url         text NOT NULL,
  rent_per_head     numeric(10,2),
  capacity          int,
  security_deposit  numeric(10,2) NOT NULL DEFAULT 0 CHECK (security_deposit >= 0),
  latitude          double precision NOT NULL DEFAULT 14.5995,
  longitude         double precision NOT NULL DEFAULT 120.9842,
  status            text NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT unit_needs_price CHECK (
    type = 'dormitory' OR (rent_per_head > 0 AND capacity > 0)
  )
);

CREATE TABLE IF NOT EXISTS public.rooms (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id       uuid REFERENCES public.properties(id) ON DELETE RESTRICT,
  room_number       text NOT NULL UNIQUE,
  title             text NOT NULL,
  property_category text NOT NULL DEFAULT 'boarding_house'
                    CHECK (property_category IN ('studio_type','boarding_house')),
  floor             smallint NOT NULL CHECK (floor >= 0),
  room_type         text NOT NULL CHECK (room_type IN ('single','double','quad','bedspace')),
  capacity          smallint NOT NULL CHECK (capacity > 0),
  monthly_rate      numeric(10,2) NOT NULL CHECK (monthly_rate > 0),
  rate_per_head     numeric(10,2) NOT NULL DEFAULT 1500.00 CHECK (rate_per_head > 0),
  security_deposit  numeric(10,2) NOT NULL DEFAULT 0 CHECK (security_deposit >= 0),
  status            text NOT NULL DEFAULT 'operational'
                    CHECK (status IN ('operational','maintenance','closed')),
  is_active         boolean NOT NULL DEFAULT true,
  address           text NOT NULL DEFAULT '',
  latitude          double precision NOT NULL DEFAULT 14.6042,
  longitude         double precision NOT NULL DEFAULT 120.9886,
  photo_url         text,
  description       text,
  created_at        timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.rooms
  ADD COLUMN IF NOT EXISTS property_id uuid REFERENCES public.properties(id) ON DELETE RESTRICT;

CREATE TABLE IF NOT EXISTS public.applications (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  property_id           uuid NOT NULL REFERENCES public.properties(id) ON DELETE RESTRICT,
  room_id               uuid REFERENCES public.rooms(id) ON DELETE RESTRICT,
  preferred_move_in     date,
  notes                 text,
  reason                text,
  status                text NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending','approved','rejected','cancelled')),
  created_at            timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.utilities (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name         text NOT NULL UNIQUE,
  description  text,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.room_utilities (
  room_id      uuid NOT NULL REFERENCES public.rooms(id)     ON DELETE CASCADE,
  utility_id   uuid NOT NULL REFERENCES public.utilities(id) ON DELETE RESTRICT,
  is_included  boolean NOT NULL DEFAULT true,
  extra_fee    numeric(10,2) NOT NULL DEFAULT 0 CHECK (extra_fee >= 0),
  PRIMARY KEY (room_id, utility_id),
  CHECK (is_included OR extra_fee > 0)
);

CREATE TABLE IF NOT EXISTS public.tenants (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id               uuid NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  school_or_workplace      text,
  emergency_contact_name   text NOT NULL,
  emergency_contact_phone  text NOT NULL,
  created_at               timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.leases (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  room_id          uuid NOT NULL REFERENCES public.rooms(id)   ON DELETE RESTRICT,
  start_date       date NOT NULL,
  end_date         date NOT NULL,
  monthly_rent     numeric(10,2) NOT NULL CHECK (monthly_rent > 0),
  security_deposit numeric(10,2) NOT NULL DEFAULT 0 CHECK (security_deposit >= 0),
  status           text NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending','active','ended','cancelled')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date > start_date)
);

CREATE UNIQUE INDEX IF NOT EXISTS one_open_lease_per_tenant
  ON public.leases (tenant_id) WHERE status IN ('pending','active');

-- Occupancies (who lives where; moving out sets end_date, never deletes)
CREATE TABLE IF NOT EXISTS public.occupancies (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  room_id     uuid NOT NULL REFERENCES public.rooms(id)   ON DELETE RESTRICT,
  lease_id    uuid REFERENCES public.leases(id)           ON DELETE SET NULL,
  start_date  date NOT NULL,
  end_date    date,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date IS NULL OR end_date >= start_date)
);

CREATE UNIQUE INDEX IF NOT EXISTS one_active_occupancy_per_tenant
  ON public.occupancies (tenant_id) WHERE end_date IS NULL;

CREATE SEQUENCE IF NOT EXISTS public.invoice_number_seq;

-- Bills / Invoices
CREATE TABLE IF NOT EXISTS public.invoices (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_number text NOT NULL UNIQUE,
  tenant_id      uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  lease_id       uuid NOT NULL REFERENCES public.leases(id)  ON DELETE RESTRICT,
  room_id        uuid REFERENCES public.rooms(id)            ON DELETE RESTRICT,
  type           text NOT NULL DEFAULT 'rent' CHECK (type IN ('rent','electricity','other')),
  period         text NOT NULL CHECK (period ~ '^\d{4}-\d{2}$'),
  rate_snapshot  numeric(10,2) NOT NULL DEFAULT 0 CHECK (rate_snapshot >= 0),
  breakdown      text,
  billing_month  date NOT NULL CHECK (EXTRACT(DAY FROM billing_month) = 1),
  due_date       date NOT NULL,
  amount_due     numeric(10,2) NOT NULL CHECK (amount_due >= 0),
  status         text NOT NULL DEFAULT 'issued' CHECK (status IN ('issued','void')),
  notes          text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (due_date >= billing_month)
);

-- Enforce one active bill per boarder, per type, per period (prevents duplicate billing)
CREATE UNIQUE INDEX IF NOT EXISTS one_bill_per_boarder_type_period
  ON public.invoices (tenant_id, type, period) WHERE status = 'issued';

-- Electricity periods per room & billing period (YYYY-MM)
CREATE TABLE IF NOT EXISTS public.electricity_periods (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id       uuid NOT NULL REFERENCES public.rooms(id) ON DELETE RESTRICT,
  period        text NOT NULL CHECK (period ~ '^\d{4}-\d{2}$'),
  input_mode    text NOT NULL DEFAULT 'total' CHECK (input_mode IN ('total','meter')),
  split_mode    text NOT NULL DEFAULT 'equal' CHECK (split_mode IN ('equal','prorated')),
  total_amount  numeric(10,2) NOT NULL CHECK (total_amount > 0),
  prev_reading  numeric(10,2),
  curr_reading  numeric(10,2),
  rate_per_kwh  numeric(10,4),
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published')),
  published_by  uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  published_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (room_id, period),
  CHECK (curr_reading IS NULL OR prev_reading IS NULL OR curr_reading >= prev_reading)
);

CREATE TABLE IF NOT EXISTS public.payment_proofs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES public.tenants(id)  ON DELETE RESTRICT,
  invoice_id      uuid REFERENCES public.invoices(id)          ON DELETE SET NULL,
  amount          numeric(10,2) NOT NULL CHECK (amount > 0),
  submitted_amount numeric(10,2),
  approved_amount numeric(10,2),
  is_corrected    boolean NOT NULL DEFAULT false,
  method          text NOT NULL CHECK (method IN ('cash','gcash','maya','bank_transfer','other')),
  reference_no    text,
  proof_path      text,
  notes           text,
  ocr_text        text,
  ocr_amount      numeric(10,2),
  ocr_reference   text,
  ocr_date        text,
  ocr_time        text,
  ocr_sender      text,
  ocr_receiver    text,
  ocr_confidence  numeric(5,2),
  flags           jsonb NOT NULL DEFAULT '[]'::jsonb,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  reject_reason   text,
  submitted_at    timestamptz NOT NULL DEFAULT now(),
  reviewed_by     uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  reviewed_at     timestamptz
);

CREATE TABLE IF NOT EXISTS public.payments (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES public.tenants(id)  ON DELETE RESTRICT,
  invoice_id       uuid REFERENCES public.invoices(id)          ON DELETE RESTRICT,
  proof_id         uuid REFERENCES public.payment_proofs(id)    ON DELETE SET NULL,
  amount           numeric(10,2) NOT NULL CHECK (amount > 0),
  submitted_amount numeric(10,2),
  approved_amount  numeric(10,2),
  is_corrected     boolean NOT NULL DEFAULT false,
  credit_amount    numeric(10,2) NOT NULL DEFAULT 0 CHECK (credit_amount >= 0),
  refunded_amount  numeric(10,2) NOT NULL DEFAULT 0 CHECK (refunded_amount >= 0),
  method           text NOT NULL CHECK (method IN ('cash','gcash','maya','bank_transfer','other')),
  reference_no     text,
  receipt_number   text UNIQUE,
  status           text NOT NULL DEFAULT 'approved' CHECK (status IN ('approved','voided')),
  void_reason      text,
  voided_at        timestamptz,
  voided_by        uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  paid_at          timestamptz NOT NULL DEFAULT now(),
  recorded_by      uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT
);

ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS receipt_number text UNIQUE,
  ADD COLUMN IF NOT EXISTS void_reason text,
  ADD COLUMN IF NOT EXISTS voided_at timestamptz,
  ADD COLUMN IF NOT EXISTS voided_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS public.payment_allocations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id  uuid NOT NULL REFERENCES public.payments(id) ON DELETE RESTRICT,
  invoice_id  uuid NOT NULL REFERENCES public.invoices(id) ON DELETE RESTRICT,
  amount      numeric(10,2) NOT NULL CHECK (amount > 0),
  from_credit boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Append-only advance credit ledger (balance = SUM(added) - SUM(applied) - SUM(refunded))
CREATE TABLE IF NOT EXISTS public.tenant_credits (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  payment_id  uuid REFERENCES public.payments(id) ON DELETE RESTRICT,
  amount      numeric(10,2) NOT NULL CHECK (amount > 0),
  type        text NOT NULL CHECK (type IN ('added','applied','refunded')),
  bill_id     uuid REFERENCES public.invoices(id) ON DELETE RESTRICT,
  actor_id    uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  notes       text,
  reversed    boolean NOT NULL DEFAULT false,
  reversed_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tenant_credits_tenant ON public.tenant_credits(tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.maintenance_tickets (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  room_id      uuid NOT NULL REFERENCES public.rooms(id)   ON DELETE RESTRICT,
  title        text NOT NULL,
  description  text NOT NULL,
  category     text NOT NULL DEFAULT 'other'
               CHECK (category IN ('plumbing','electrical','furniture','internet','cleaning','other')),
  priority     text NOT NULL DEFAULT 'medium' CHECK (priority IN ('low','medium','high','urgent')),
  status       text NOT NULL DEFAULT 'open'
               CHECK (status IN ('open','in_progress','resolved','closed')),
  admin_notes  text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  resolved_at  timestamptz
);

CREATE TABLE IF NOT EXISTS public.reservations_inquiries (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference_code  text NOT NULL UNIQUE,
  inquiry_type    text NOT NULL CHECK (inquiry_type IN ('appointment','reservation','service_inquiry')),
  room_id         uuid REFERENCES public.rooms(id) ON DELETE SET NULL,
  full_name       text NOT NULL,
  email           text NOT NULL,
  phone           text NOT NULL,
  preferred_date  date,
  preferred_time  text,
  service_topic   text,
  message         text NOT NULL,
  status          text NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending','confirmed','completed','declined')),
  admin_notes     text,
  email_status    text NOT NULL DEFAULT 'queued',
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.admin_notifications (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type          text NOT NULL CHECK (type IN ('inquiry','appointment','reservation','ticket','payment','move_out')),
  title         text NOT NULL,
  body          text NOT NULL,
  reference_id  uuid,
  is_read       boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.tenant_notifications (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  title          text NOT NULL,
  body           text NOT NULL,
  receipt_number text,
  payment_id     uuid REFERENCES public.payments(id) ON DELETE SET NULL,
  is_read        boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now()
);

-- Immutable Audit Log (append-only)
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id    uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  actor_name  text NOT NULL,
  action      text NOT NULL,
  entity_type text NOT NULL,
  entity_id   text NOT NULL,
  summary     text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Foreign-key indexes
CREATE INDEX IF NOT EXISTS idx_leases_room         ON public.leases(room_id);
CREATE INDEX IF NOT EXISTS idx_occupancies_room    ON public.occupancies(room_id) WHERE end_date IS NULL;
CREATE INDEX IF NOT EXISTS idx_occupancies_tenant  ON public.occupancies(tenant_id);
CREATE INDEX IF NOT EXISTS idx_invoices_tenant     ON public.invoices(tenant_id, period);
CREATE INDEX IF NOT EXISTS idx_payments_invoice    ON public.payments(invoice_id);
CREATE INDEX IF NOT EXISTS idx_allocations_invoice ON public.payment_allocations(invoice_id);
CREATE INDEX IF NOT EXISTS idx_allocations_payment ON public.payment_allocations(payment_id);
CREATE INDEX IF NOT EXISTS idx_tickets_tenant      ON public.maintenance_tickets(tenant_id);
CREATE INDEX IF NOT EXISTS idx_tickets_room        ON public.maintenance_tickets(room_id);
CREATE INDEX IF NOT EXISTS idx_tickets_status      ON public.maintenance_tickets(status);
CREATE INDEX IF NOT EXISTS idx_room_util_utility   ON public.room_utilities(utility_id);
CREATE INDEX IF NOT EXISTS idx_inquiries_status    ON public.reservations_inquiries(status);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created  ON public.audit_logs(created_at DESC);

-- ---------- 2. HELPER FUNCTIONS (used by RLS) -------------------------
CREATE OR REPLACE FUNCTION public.current_user_role()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(
    (SELECT role FROM public.user_roles WHERE user_id = auth.uid()),
    (SELECT role FROM public.profiles WHERE id = auth.uid()),
    'user'
  )
$$;

-- Admin privilege comes from user_roles or profiles.role (server/admin-managed only; works for email & Google OAuth)
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = auth.uid() AND role = 'admin'
  )
  OR EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND role = 'admin'
  )
$$;

CREATE OR REPLACE FUNCTION public.my_tenant_id()
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT id FROM public.tenants WHERE profile_id = auth.uid()
$$;

-- ---------- 3. SIGN-UP & IMMUTABLE TRIGGERS ---------------------------
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO public.profiles (id, full_name, email, avatar_url, role)
  VALUES (
    NEW.id,
    COALESCE(NEW.raw_user_meta_data->>'full_name',
             NEW.raw_user_meta_data->>'name',
             split_part(COALESCE(NEW.email, 'resident'), '@', 1)),
    COALESCE(NEW.email, NEW.id::text || '@no-email.local'),
    COALESCE(NEW.raw_user_meta_data->>'avatar_url',
             NEW.raw_user_meta_data->>'picture'),
    'user'
  )
  ON CONFLICT (id) DO UPDATE SET
    full_name = COALESCE(NULLIF(public.profiles.full_name, ''), EXCLUDED.full_name),
    email = EXCLUDED.email,
    avatar_url = COALESCE(EXCLUDED.avatar_url, public.profiles.avatar_url);
  INSERT INTO public.user_roles (user_id, role)
  VALUES (NEW.id, 'user')
  ON CONFLICT (user_id) DO NOTHING;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- Lock published electricity periods and immutable audit logs
CREATE OR REPLACE FUNCTION public.prevent_published_electricity_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'published' THEN
    RAISE EXCEPTION 'Published electricity period is locked and cannot be edited or deleted. Issue an adjustment bill or credit note instead.';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_lock_electricity_period ON public.electricity_periods;
CREATE TRIGGER trg_lock_electricity_period
  BEFORE UPDATE OR DELETE ON public.electricity_periods
  FOR EACH ROW EXECUTE FUNCTION public.prevent_published_electricity_mutation();

CREATE OR REPLACE FUNCTION public.prevent_audit_log_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only and cannot be updated or deleted.';
END $$;

DROP TRIGGER IF EXISTS trg_immutable_audit_logs ON public.audit_logs;
CREATE TRIGGER trg_immutable_audit_logs
  BEFORE UPDATE OR DELETE ON public.audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.prevent_audit_log_mutation();

-- Rooms can only be added to a Dormitory listing
CREATE OR REPLACE FUNCTION public.check_room_parent()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.property_id IS NOT NULL THEN
    IF (SELECT type FROM public.properties WHERE id = NEW.property_id) <> 'dormitory' THEN
      RAISE EXCEPTION 'Rooms can only be added to a dormitory';
    END IF;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_room_parent ON public.rooms;
CREATE TRIGGER trg_room_parent
  BEFORE INSERT OR UPDATE OF property_id ON public.rooms
  FOR EACH ROW EXECUTE FUNCTION public.check_room_parent();

-- Block applying directly to a Dormitory, and block full or mismatched rooms
CREATE OR REPLACE FUNCTION public.check_application()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  p public.properties;
  occupied int;
  cap int;
  r_status text;
BEGIN
  SELECT * INTO p FROM public.properties WHERE id = NEW.property_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Selected listing was not found';
  END IF;
  IF p.type = 'dormitory' THEN
    IF NEW.room_id IS NULL THEN
      RAISE EXCEPTION 'Choose a room inside this dormitory first. You cannot apply to a dormitory directly.';
    END IF;
    SELECT capacity, status INTO cap, r_status
      FROM public.rooms WHERE id = NEW.room_id AND property_id = p.id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Room does not belong to this dormitory';
    END IF;
    IF r_status <> 'operational' THEN
      RAISE EXCEPTION 'This room is not available for applications right now';
    END IF;
    SELECT COUNT(*) INTO occupied FROM public.applications
      WHERE room_id = NEW.room_id AND status = 'approved';
    IF occupied >= cap THEN
      RAISE EXCEPTION 'This room is full. Choose another room.';
    END IF;
  ELSIF NEW.room_id IS NOT NULL THEN
    RAISE EXCEPTION 'Standalone units have no sub-rooms';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_application ON public.applications;
CREATE TRIGGER trg_application
  BEFORE INSERT ON public.applications
  FOR EACH ROW EXECUTE FUNCTION public.check_application();

-- Payments are immutable once recorded (only voiding with a reason is permitted)
CREATE OR REPLACE FUNCTION public.prevent_payment_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Recorded payments cannot be deleted. Void with a reason instead.';
  END IF;
  IF OLD.status = 'voided' THEN
    RAISE EXCEPTION 'Voided payments cannot be modified.';
  END IF;
  IF NEW.status = 'voided'
     AND OLD.status = 'approved'
     AND COALESCE(trim(NEW.void_reason), '') <> ''
     AND NEW.amount = OLD.amount
     AND NEW.method = OLD.method
     AND NEW.reference_no IS NOT DISTINCT FROM OLD.reference_no
     AND NEW.receipt_number IS NOT DISTINCT FROM OLD.receipt_number
     AND NEW.tenant_id = OLD.tenant_id
     AND NEW.invoice_id IS NOT DISTINCT FROM OLD.invoice_id THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Recorded payments cannot be edited. Void with a reason instead.';
END $$;

DROP TRIGGER IF EXISTS trg_immutable_payments ON public.payments;
CREATE TRIGGER trg_immutable_payments
  BEFORE UPDATE OR DELETE ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.prevent_payment_mutation();

-- ---------- 4. VIEWS (security_invoker => caller's RLS applies) --------
CREATE OR REPLACE VIEW public.v_invoice_balances WITH (security_invoker = true) AS
SELECT i.id AS invoice_id, i.invoice_number, i.tenant_id, i.lease_id, i.room_id,
       i.type, i.period, i.rate_snapshot, i.breakdown, i.billing_month, i.due_date,
       i.amount_due, i.status AS invoice_status,
       COALESCE(SUM(pa.amount), 0)                        AS amount_paid,
       GREATEST(0, i.amount_due - COALESCE(SUM(pa.amount), 0)) AS balance,
       CASE WHEN i.status = 'void'                                    THEN 'void'
            WHEN i.amount_due - COALESCE(SUM(pa.amount), 0) <= 0      THEN 'paid'
            WHEN i.due_date < CURRENT_DATE                            THEN 'overdue'
            WHEN COALESCE(SUM(pa.amount), 0) > 0                      THEN 'partial'
            ELSE 'unpaid' END                             AS payment_status
FROM public.invoices i
LEFT JOIN public.payment_allocations pa ON pa.invoice_id = i.id
LEFT JOIN public.payments p ON p.id = pa.payment_id AND p.status = 'approved'
GROUP BY i.id;

CREATE OR REPLACE VIEW public.v_room_occupancy WITH (security_invoker = true) AS
SELECT r.id AS room_id, r.room_number, r.title, r.property_category, r.floor, r.room_type,
       r.capacity, r.monthly_rate, r.rate_per_head, r.is_active, r.status AS room_status,
       r.address, r.latitude, r.longitude,
       COUNT(o.id) FILTER (WHERE o.end_date IS NULL)              AS occupants,
       GREATEST(0, r.capacity - COUNT(o.id) FILTER (WHERE o.end_date IS NULL)) AS beds_free
FROM public.rooms r
LEFT JOIN public.occupancies o ON o.room_id = r.id
GROUP BY r.id;

CREATE OR REPLACE VIEW public.v_tenant_credit_balances WITH (security_invoker = true) AS
SELECT tenant_id,
       GREATEST(0, COALESCE(SUM(
         CASE
           WHEN reversed = true THEN 0
           WHEN type = 'added' THEN amount
           WHEN type IN ('applied','refunded') THEN -amount
           ELSE 0
         END
       ), 0)) AS balance
FROM public.tenant_credits
GROUP BY tenant_id;

CREATE OR REPLACE VIEW public.v_dashboard_kpis WITH (security_invoker = true) AS
SELECT
  (SELECT COUNT(*) FROM public.rooms)                                              AS total_rooms,
  (SELECT COALESCE(SUM(capacity),0) FROM public.rooms WHERE is_active = true)      AS total_beds,
  (SELECT COUNT(*) FROM public.occupancies WHERE end_date IS NULL)                 AS active_occupancies,
  (SELECT COUNT(*) FROM public.leases WHERE status='active')                       AS active_leases,
  (SELECT COUNT(*) FROM public.leases
     WHERE status='active' AND end_date <= CURRENT_DATE + 30)                      AS leases_expiring_30d,
  (SELECT COALESCE(SUM(balance),0) FROM public.v_invoice_balances
     WHERE payment_status IN ('unpaid','partial','overdue'))                       AS outstanding_balance,
  (SELECT COUNT(*) FROM public.v_invoice_balances WHERE payment_status='overdue')  AS overdue_invoices,
  (SELECT COALESCE(SUM(amount),0) FROM public.payments
     WHERE status = 'approved' AND paid_at >= date_trunc('month', now()))          AS collected_this_month,
  (SELECT COUNT(*) FROM public.maintenance_tickets
     WHERE status IN ('open','in_progress'))                                       AS open_tickets,
  (SELECT COUNT(*) FROM public.reservations_inquiries
     WHERE status = 'pending')                                                     AS pending_inquiries;

-- ---------- 5. BUSINESS-RULE FUNCTIONS, CRON & INTEGRITY CHECKS -------
CREATE OR REPLACE FUNCTION public.generate_monthly_rent_bills(p_period text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_month_start date := to_date(p_period || '-01', 'YYYY-MM-DD');
  v_month_end   date := (v_month_start + interval '1 month - 1 day')::date;
  v_days_in_mo  integer := EXTRACT(DAY FROM v_month_end)::integer;
  v_count       integer := 0;
  r_occ         record;
  v_eff_start   date;
  v_eff_end     date;
  v_days_stayed integer;
  v_due_cents   bigint;
  v_inv_id      uuid;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin only';
  END IF;

  FOR r_occ IN
    SELECT o.tenant_id, o.room_id, o.lease_id, o.start_date, o.end_date,
           r.rate_per_head, r.room_number
    FROM public.occupancies o
    JOIN public.rooms r ON r.id = o.room_id
    WHERE o.start_date <= v_month_end
      AND (o.end_date IS NULL OR o.end_date >= v_month_start)
  LOOP
    v_eff_start := GREATEST(r_occ.start_date, v_month_start);
    v_eff_end   := LEAST(COALESCE(r_occ.end_date, v_month_end), v_month_end);
    v_days_stayed := (v_eff_end - v_eff_start) + 1;
    IF v_days_stayed <= 0 THEN CONTINUE; END IF;

    IF v_days_stayed < v_days_in_mo THEN
      v_due_cents := ROUND((r_occ.rate_per_head * 100.0 * v_days_stayed) / v_days_in_mo);
    ELSE
      v_due_cents := ROUND(r_occ.rate_per_head * 100.0);
    END IF;

    INSERT INTO public.invoices (
      invoice_number, tenant_id, lease_id, room_id, type, period,
      rate_snapshot, billing_month, due_date, amount_due, notes
    ) VALUES (
      'INV-' || replace(p_period, '-', '') || '-' || lpad(nextval('public.invoice_number_seq')::text, 5, '0'),
      r_occ.tenant_id, r_occ.lease_id, r_occ.room_id, 'rent', p_period,
      r_occ.rate_per_head, v_month_start, v_month_start + 4, (v_due_cents / 100.0),
      'Monthly rent for Room ' || r_occ.room_number || ' (' || v_days_stayed || '/' || v_days_in_mo || ' days)'
    )
    ON CONFLICT (tenant_id, type, period) WHERE status = 'issued' DO NOTHING
    RETURNING id INTO v_inv_id;

    IF v_inv_id IS NOT NULL THEN
      v_count := v_count + 1;
    END IF;
  END LOOP;

  INSERT INTO public.audit_logs (actor_id, actor_name, action, entity_type, entity_id, summary)
  VALUES (auth.uid(), COALESCE((SELECT full_name FROM public.profiles WHERE id = auth.uid()), 'Scheduled Cron'),
          'rent_generated', 'rent_run', p_period,
          'Generated ' || v_count || ' rent bills for period ' || p_period);

  RETURN v_count;
END $$;
REVOKE EXECUTE ON FUNCTION public.generate_monthly_rent_bills(text) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.generate_monthly_rent_bills(text) TO authenticated;

-- Optional pg_cron schedule (runs on the 1st of every month at 00:05)
-- SELECT cron.schedule('monthly_rent_bills', '5 0 1 * *',
--   $$SELECT public.generate_monthly_rent_bills(to_char(CURRENT_DATE, 'YYYY-MM'))$$);

-- Data integrity audit queries (returns rows only when violations exist)
CREATE OR REPLACE FUNCTION public.run_data_integrity_checks()
RETURNS TABLE(check_id text, passed boolean, violation_count bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT 'no_overpaid_bills',
         NOT EXISTS (SELECT 1 FROM public.v_invoice_balances WHERE amount_paid > amount_due),
         (SELECT COUNT(*) FROM public.v_invoice_balances WHERE amount_paid > amount_due)
  UNION ALL
  SELECT 'payments_match_allocations_plus_credit',
         NOT EXISTS (
           SELECT 1 FROM public.payments p
           WHERE p.status = 'approved'
             AND ROUND(p.amount * 100) <> ROUND((p.credit_amount + p.refunded_amount + COALESCE((
               SELECT SUM(pa.amount) FROM public.payment_allocations pa WHERE pa.payment_id = p.id
             ), 0)) * 100)
         ),
         (SELECT COUNT(*) FROM public.payments p
          WHERE p.status = 'approved'
            AND ROUND(p.amount * 100) <> ROUND((p.credit_amount + p.refunded_amount + COALESCE((
              SELECT SUM(pa.amount) FROM public.payment_allocations pa WHERE pa.payment_id = p.id
            ), 0)) * 100))
  UNION ALL
  SELECT 'unique_bill_per_boarder_type_period',
         NOT EXISTS (
           SELECT 1 FROM public.invoices
           WHERE status = 'issued'
           GROUP BY tenant_id, type, period
           HAVING COUNT(*) > 1
         ),
         (SELECT COUNT(*) FROM (
           SELECT 1 FROM public.invoices WHERE status = 'issued'
           GROUP BY tenant_id, type, period HAVING COUNT(*) > 1
         ) dup)
  UNION ALL
  SELECT 'credit_ledger_non_negative',
         NOT EXISTS (
           SELECT 1 FROM public.tenant_credits tc
           WHERE tc.reversed = false
           GROUP BY tc.tenant_id
           HAVING SUM(CASE WHEN tc.type='added' THEN tc.amount ELSE -tc.amount END) < 0
         ),
         (SELECT COUNT(*) FROM (
           SELECT tc.tenant_id FROM public.tenant_credits tc
           WHERE tc.reversed = false
           GROUP BY tc.tenant_id
           HAVING SUM(CASE WHEN tc.type='added' THEN tc.amount ELSE -tc.amount END) < 0
         ) neg);
$$;

CREATE OR REPLACE FUNCTION public.enforce_room_capacity()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_cap smallint; v_active integer; v_status text;
BEGIN
  IF NEW.status = 'active' THEN
    SELECT capacity, status INTO v_cap, v_status FROM public.rooms WHERE id = NEW.room_id;
    IF v_status <> 'operational' THEN
      RAISE EXCEPTION 'Room is not operational (status: %)', v_status;
    END IF;
    SELECT COUNT(*) INTO v_active FROM public.leases
     WHERE room_id = NEW.room_id AND status = 'active' AND id <> NEW.id;
    IF v_active >= v_cap THEN
      RAISE EXCEPTION 'Room is already at full capacity (% of %)', v_active, v_cap;
    END IF;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_enforce_room_capacity ON public.leases;
CREATE TRIGGER trg_enforce_room_capacity
  BEFORE INSERT OR UPDATE OF status, room_id ON public.leases
  FOR EACH ROW EXECUTE FUNCTION public.enforce_room_capacity();

CREATE OR REPLACE FUNCTION public.guard_ticket_update()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT public.is_admin() THEN
    IF NEW.tenant_id   IS DISTINCT FROM OLD.tenant_id
    OR NEW.room_id     IS DISTINCT FROM OLD.room_id
    OR NEW.status      IS DISTINCT FROM OLD.status
    OR NEW.admin_notes IS DISTINCT FROM OLD.admin_notes
    OR NEW.resolved_at IS DISTINCT FROM OLD.resolved_at THEN
      RAISE EXCEPTION 'Tenants may only edit title, description, category and priority';
    END IF;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_guard_ticket_update ON public.maintenance_tickets;
CREATE TRIGGER trg_guard_ticket_update
  BEFORE UPDATE ON public.maintenance_tickets
  FOR EACH ROW EXECUTE FUNCTION public.guard_ticket_update();

-- ---------- 6. ROW LEVEL SECURITY (Every table protected) -------------
ALTER TABLE public.properties             ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.applications           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_notifications   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles               ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_roles             ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rooms                  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.utilities              ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.room_utilities         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenants                ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leases                 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.occupancies            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invoices               ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.electricity_periods    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_proofs         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments               ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_allocations    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_credits         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.maintenance_tickets    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reservations_inquiries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_notifications    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs             ENABLE ROW LEVEL SECURITY;

-- User roles: readable only by self or admin; only admin can insert/update/delete
CREATE POLICY user_roles_select ON public.user_roles FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_admin());
CREATE POLICY user_roles_admin_all ON public.user_roles FOR ALL TO authenticated
  USING (public.is_admin()) WITH CHECK (public.is_admin());

-- Properties, rooms & applications RLS
CREATE POLICY properties_select ON public.properties FOR SELECT TO authenticated
  USING (status = 'active' OR public.is_admin());
CREATE POLICY properties_admin_all ON public.properties FOR ALL TO authenticated
  USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY applications_select ON public.applications FOR SELECT TO authenticated
  USING (tenant_id = auth.uid() OR public.is_admin());
CREATE POLICY applications_tenant_insert ON public.applications FOR INSERT TO authenticated
  WITH CHECK (tenant_id = auth.uid() AND status = 'pending');
CREATE POLICY applications_tenant_cancel ON public.applications FOR UPDATE TO authenticated
  USING (tenant_id = auth.uid() AND status = 'pending')
  WITH CHECK (tenant_id = auth.uid() AND status = 'cancelled');
CREATE POLICY applications_admin_all ON public.applications FOR ALL TO authenticated
  USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY tenant_notifications_select ON public.tenant_notifications FOR SELECT TO authenticated
  USING (tenant_id = public.my_tenant_id() OR public.is_admin());
CREATE POLICY tenant_notifications_update ON public.tenant_notifications FOR UPDATE TO authenticated
  USING (tenant_id = public.my_tenant_id() OR public.is_admin())
  WITH CHECK (tenant_id = public.my_tenant_id() OR public.is_admin());
CREATE POLICY tenant_notifications_admin_insert ON public.tenant_notifications FOR INSERT TO authenticated
  WITH CHECK (public.is_admin());

-- Public catalogue read for operational rooms & utilities
CREATE POLICY rooms_public_select ON public.rooms FOR SELECT TO anon, authenticated
  USING (is_active = true OR status = 'operational' OR public.is_admin()
         OR EXISTS (SELECT 1 FROM public.occupancies o
                    WHERE o.room_id = rooms.id AND o.tenant_id = public.my_tenant_id()));

CREATE POLICY utilities_select ON public.utilities FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY room_utilities_select ON public.room_utilities FOR SELECT TO anon, authenticated USING (true);

-- Inquiries & notifications
CREATE POLICY inquiries_public_insert ON public.reservations_inquiries FOR INSERT TO anon, authenticated
  WITH CHECK (status = 'pending');
CREATE POLICY inquiries_admin_select ON public.reservations_inquiries FOR SELECT TO authenticated
  USING (public.is_admin());
CREATE POLICY inquiries_admin_update ON public.reservations_inquiries FOR UPDATE TO authenticated
  USING (public.is_admin()) WITH CHECK (public.is_admin());
CREATE POLICY inquiries_admin_delete ON public.reservations_inquiries FOR DELETE TO authenticated
  USING (public.is_admin());
CREATE POLICY notifications_admin_all ON public.admin_notifications FOR ALL TO authenticated
  USING (public.is_admin()) WITH CHECK (public.is_admin());

-- Profiles & tenants
CREATE POLICY profiles_select ON public.profiles FOR SELECT TO authenticated
  USING (id = auth.uid() OR public.is_admin());
CREATE POLICY profiles_update_self ON public.profiles FOR UPDATE TO authenticated
  USING (id = auth.uid())
  WITH CHECK (id = auth.uid() AND role = public.current_user_role());
CREATE POLICY profiles_update_admin ON public.profiles FOR UPDATE TO authenticated
  USING (public.is_admin()) WITH CHECK (public.is_admin());
CREATE POLICY profiles_delete_admin ON public.profiles FOR DELETE TO authenticated
  USING (public.is_admin());

CREATE POLICY tenants_select ON public.tenants FOR SELECT TO authenticated
  USING (profile_id = auth.uid() OR public.is_admin());
CREATE POLICY tenants_insert ON public.tenants FOR INSERT TO authenticated
  WITH CHECK (profile_id = auth.uid() OR public.is_admin());
CREATE POLICY tenants_update ON public.tenants FOR UPDATE TO authenticated
  USING (profile_id = auth.uid() OR public.is_admin())
  WITH CHECK (profile_id = auth.uid() OR public.is_admin());
CREATE POLICY tenants_delete ON public.tenants FOR DELETE TO authenticated
  USING (public.is_admin());

-- Leases, occupancies, bills, electricity, proofs, payments, credits, audit logs
CREATE POLICY leases_select ON public.leases FOR SELECT TO authenticated
  USING (tenant_id = public.my_tenant_id() OR public.is_admin());

CREATE POLICY occupancies_select ON public.occupancies FOR SELECT TO authenticated
  USING (tenant_id = public.my_tenant_id() OR public.is_admin());

CREATE POLICY invoices_select ON public.invoices FOR SELECT TO authenticated
  USING (tenant_id = public.my_tenant_id() OR public.is_admin());

CREATE POLICY electricity_periods_select ON public.electricity_periods FOR SELECT TO authenticated
  USING (public.is_admin() OR (
    status = 'published' AND EXISTS (
      SELECT 1 FROM public.occupancies o
      WHERE o.room_id = electricity_periods.room_id AND o.tenant_id = public.my_tenant_id()
    )
  ));

CREATE POLICY payment_proofs_tenant_select ON public.payment_proofs FOR SELECT TO authenticated
  USING (tenant_id = public.my_tenant_id() OR public.is_admin());

-- Tenants can only insert pending payment proofs for themselves
CREATE POLICY payment_proofs_tenant_insert ON public.payment_proofs FOR INSERT TO authenticated
  WITH CHECK (tenant_id = public.my_tenant_id() AND status = 'pending');

CREATE POLICY payment_proofs_admin_update ON public.payment_proofs FOR UPDATE TO authenticated
  USING (public.is_admin()) WITH CHECK (public.is_admin());
CREATE POLICY payment_proofs_admin_delete ON public.payment_proofs FOR DELETE TO authenticated
  USING (public.is_admin());

CREATE POLICY payments_select ON public.payments FOR SELECT TO authenticated
  USING (tenant_id = public.my_tenant_id() OR public.is_admin());

CREATE POLICY payment_allocations_select ON public.payment_allocations FOR SELECT TO authenticated
  USING (public.is_admin()
         OR EXISTS (SELECT 1 FROM public.invoices i
                    WHERE i.id = payment_allocations.invoice_id AND i.tenant_id = public.my_tenant_id()));

CREATE POLICY tenant_credits_select ON public.tenant_credits FOR SELECT TO authenticated
  USING (tenant_id = public.my_tenant_id() OR public.is_admin());

CREATE POLICY audit_logs_admin_select ON public.audit_logs FOR SELECT TO authenticated
  USING (public.is_admin());
CREATE POLICY audit_logs_admin_insert ON public.audit_logs FOR INSERT TO authenticated
  WITH CHECK (public.is_admin());

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['rooms','utilities','room_utilities','leases','occupancies','invoices','electricity_periods','payments','payment_allocations','tenant_credits'] LOOP
    EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK (public.is_admin())', t || '_admin_insert', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin())', t || '_admin_update', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING (public.is_admin())', t || '_admin_delete', t);
  END LOOP;
END $$;

CREATE POLICY tickets_select ON public.maintenance_tickets FOR SELECT TO authenticated
  USING (tenant_id = public.my_tenant_id() OR public.is_admin());
CREATE POLICY tickets_insert ON public.maintenance_tickets FOR INSERT TO authenticated
  WITH CHECK (public.is_admin() OR (
    tenant_id = public.my_tenant_id() AND status = 'open'
    AND EXISTS (SELECT 1 FROM public.leases l
                WHERE l.tenant_id = maintenance_tickets.tenant_id
                  AND l.room_id   = maintenance_tickets.room_id
                  AND l.status = 'active')));
CREATE POLICY tickets_update ON public.maintenance_tickets FOR UPDATE TO authenticated
  USING      (public.is_admin() OR (tenant_id = public.my_tenant_id() AND status = 'open'))
  WITH CHECK (public.is_admin() OR (tenant_id = public.my_tenant_id() AND status = 'open'));
CREATE POLICY tickets_delete ON public.maintenance_tickets FOR DELETE TO authenticated
  USING (public.is_admin() OR (tenant_id = public.my_tenant_id() AND status = 'open'));

-- ---------- 7. PRIVATE STORAGE BUCKET FOR RECEIPTS --------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('payment-proofs', 'payment-proofs', false, 5242880, ARRAY['image/jpeg','image/png'])
ON CONFLICT (id) DO UPDATE SET
  public = false,
  file_size_limit = 5242880,
  allowed_mime_types = ARRAY['image/jpeg','image/png'];

-- Tenants can upload only to their own auth.uid() folder; read via signed URLs or admin
DROP POLICY IF EXISTS receipts_tenant_upload ON storage.objects;
CREATE POLICY receipts_tenant_upload ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'payment-proofs'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS receipts_tenant_or_admin_read ON storage.objects;
CREATE POLICY receipts_tenant_or_admin_read ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'payment-proofs'
    AND ((storage.foldername(name))[1] = auth.uid()::text OR public.is_admin())
  );

-- Public-read, admin-only write storage bucket for property & room cover photos
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('property-photos', 'property-photos', true, 5242880, ARRAY['image/jpeg','image/png','image/webp'])
ON CONFLICT (id) DO UPDATE SET
  public = true,
  file_size_limit = 5242880,
  allowed_mime_types = ARRAY['image/jpeg','image/png','image/webp'];

DROP POLICY IF EXISTS property_photos_public_read ON storage.objects;
CREATE POLICY property_photos_public_read ON storage.objects FOR SELECT TO anon, authenticated
  USING (bucket_id = 'property-photos');

DROP POLICY IF EXISTS property_photos_admin_write ON storage.objects;
CREATE POLICY property_photos_admin_write ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'property-photos' AND public.is_admin());

DROP POLICY IF EXISTS property_photos_admin_delete ON storage.objects;
CREATE POLICY property_photos_admin_delete ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'property-photos' AND public.is_admin());

-- ---------- 8. SAFE ONE-TIME CLEANUP OF UNPAID FUTURE TEST RENT BILLS ---
DELETE FROM public.invoices i
WHERE i.type = 'rent'
  AND i.period = '2027-01'
  AND NOT EXISTS (
    SELECT 1 FROM public.payment_allocations pa WHERE pa.invoice_id = i.id
  )
  AND NOT EXISTS (
    SELECT 1 FROM public.payments p WHERE p.invoice_id = i.id AND p.status = 'approved'
  );

