-- Preserve the market identity of new observations. Existing points have
-- unknown provenance and remain available as a legacy token archive.
set local lock_timeout = '3s';
alter table capflare.prices
  add column if not exists pool text,
  add column if not exists source text;
