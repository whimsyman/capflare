-- One point for each tracked token at scan time, retained about one day.
create table capflare.prices (
  asset text not null, stamp bigint not null,
  price double precision not null, cap double precision,
  primary key(asset,stamp)
);
create index prices_age on capflare.prices(stamp);
alter table capflare.prices enable row level security;
revoke all on capflare.prices from public, anon, authenticated, service_role;
