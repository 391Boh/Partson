/**
 * PM2 Ecosystem Configuration for Partson
 * Оптимізовано для мінімізації використання пам'яті
 */
module.exports = {
  apps: [
    {
      name: 'partson-web',
      // Run Next.js itself, not `npm run start:web`: PM2 measures (and
      // restarts on) the memory of the process it spawns. Through npm that was
      // npm (~12 MB) while next-server (300-700 MB) ran as a grandchild outside
      // max_memory_restart. `next start` does not fork — the process renames
      // itself to next-server — so this pid is the server. Same command as
      // package.json's start:web.
      script: 'node_modules/next/dist/bin/next',
      args: 'start -p 3000',
      interpreter: 'node',
      instances: 1,
      exec_mode: 'fork',
      
      // Restart only as a last resort. RSS = V8 heap + ~200 MB outside it
      // (code, large objects, buffers), so this must stay well above the heap
      // cap below: with 640 MB heap and an 800M limit PM2 killed the server
      // 26 times a day (2026-11-19) before V8 ever had to collect garbage.
      // 2026-12-19: server upgraded to 4 GB RAM — heap cap 896 MB + overhead.
      max_memory_restart: '1200M',
      
      // Автоматичний рестарт при падінні
      autorestart: true,
      watch: false,
      max_restarts: 10,
      min_uptime: '30s',
      
      // Логи
      error_file: './logs/web-error.log',
      out_file: './logs/web-out.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss',
      merge_logs: true,
      
      // Змінні оточення
      env: {
        NODE_ENV: 'production',
        PORT: '3000',
        // Heap well below max_memory_restart (heap + ~200 MB overhead must
        // fit) so V8 collects garbage before PM2 has to kill the process.
        // Live heap measured 2026-11-20: ~240 MB after GC, 250-310 MB in use,
        // and a rescan briefly holds two catalog snapshots; 512 MB ran out
        // twice (V8 OOM abort), so leave room for that peak. 4 GB RAM since
        // 2026-12-19 (1C/Apache ~2.1 GB, MySQL ~0.2 GB): 896 MB heap also
        // holds the search/fitment parse caches without GC pressure.
        NODE_OPTIONS: '--max-old-space-size=896 --max-semi-space-size=16',
        // 29.12: RSS 1151 MB at 720 MB heap — ~430 MB of anonymous memory
        // outside V8 across 14 threads (sharp/libvips, fetch). glibc gives
        // each thread its own malloc arena and rarely returns freed pages;
        // two arenas keep that overhead from pushing RSS past
        // max_memory_restart.
        MALLOC_ARENA_MAX: '2'
      }
    },
    {
      name: 'partson-auth',
      script: 'npm',
      args: 'run start:auth',
      instances: 1,
      exec_mode: 'fork',
      
      // Обмеження пам'яті - автоматичний рестарт при перевищенні
      max_memory_restart: '200M',
      
      // Автоматичний рестарт при падінні
      autorestart: true,
      watch: false,
      max_restarts: 10,
      min_uptime: '30s',
      
      // Логи
      error_file: './logs/auth-error.log',
      out_file: './logs/auth-out.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss',
      merge_logs: true,
      
      // Змінні оточення
      env: {
        NODE_ENV: 'production',
        AUTH_PORT: '3001',
        // Оптимізація пам'яті Node.js
        NODE_OPTIONS: '--max-old-space-size=256 --max-semi-space-size=64'
      }
    }
  ]
};
