# ArcLink 0.1.7 public distribution audit

Result: PASS. Downloaded all eight official attachments independently from GitHub and R2 without authentication. Data: `audit-report.json`; download/manifest audit log: `/private/tmp/arclink-017-audit.log`.

- Both release manifests identify version 0.1.7 and both macOS architectures, contain the exact committed Chinese notes, and pass all seven SHA256 entries.
- Six DMG/archive/signature files have identical SHA256 across sources.
- R2 root latest matches versioned latest byte-for-byte.
- All eight R2 versioned files return `public, max-age=31536000, immutable`.
- R2 root latest returns `no-store, max-age=0` and `CF-Cache-Status: DYNAMIC`.
- Both architectures' DMG and archive return HEAD 200, GET 200 and Range 206 from both sources. Range responses contain exactly 65,536 bytes and match the original downloaded file prefix.

## Observed transfer timing

Full GETs used at most three parallel downloads. These are actual current-network observations, not controlled throughput benchmarks or cellular measurements.

| File | GitHub MiB/s | R2 MiB/s | GitHub TTFB seconds | R2 TTFB seconds |
|---|---:|---:|---:|---:|
| arm64 DMG | 0.661 | 0.513 | 3.206 | 2.264 |
| arm64 archive | 0.725 | 1.419 | 3.222 | 1.112 |
| x64 DMG | 0.465 | 1.314 | 3.203 | 1.297 |
| x64 archive | 1.295 | 0.599 | 2.247 | 1.514 |

Sequential same-URL 64 KiB range requests for arm64 DMG:

| Source | First TTFB | Repeat TTFB |
|---|---:|---:|
| GitHub | 3.344 s | 3.605 s |
| R2 | 3.654 s | 1.509 s |

The first request was already cache-resident (R2 HIT; GitHub positive Age); this does not demonstrate a cold-cache fill. No CDN purge or cache-busting was performed. R2 was not uniformly faster for complete transfers.

Cryptographic signature and isolated native installation verification are separate from this metadata/checksum/HTTP audit.
