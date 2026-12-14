-- Run once after deploying the function and verifying a test scan.
select cron.schedule('capflare-scan-v2', '*/3 * * * *', 'select capflare.run_scan()');
-- Pause only the Capflare job with select cron.unschedule('capflare-scan-v2');
