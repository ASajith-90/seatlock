-- Drop global uniqueness on idempotencyKey and scope it per user (G3 + G4)
DROP INDEX IF EXISTS "bookings_idempotencyKey_key";
CREATE UNIQUE INDEX "bookings_userId_idempotencyKey_key" ON "bookings"("userId", "idempotencyKey");

-- Speed up expired hold lookups during lazy & scheduled sweeps (G2)
CREATE INDEX IF NOT EXISTS "holds_status_expiresAt_idx" ON "holds"("status", "expiresAt");

-- Database-level seat inventory invariants (G1 / G5)
ALTER TABLE "events"
  ADD CONSTRAINT "events_capacity_positive" CHECK ("capacity" > 0),
  ADD CONSTRAINT "events_remaining_bounds" CHECK ("remaining" >= 0 AND "remaining" <= "capacity");

ALTER TABLE "holds"
  ADD CONSTRAINT "holds_seats_positive" CHECK ("seats" > 0);

ALTER TABLE "bookings"
  ADD CONSTRAINT "bookings_seats_positive" CHECK ("seats" > 0);
