# PhoneFilter

PhoneFilter is a device-first policy platform for Apple devices. PhoneFilter is
the admin UI and source of truth; MicroMDM handles enrollment and managed
payloads, and Blocky handles DNS enforcement.

## Core Pieces

- PhoneFilter UI at `PHONEFILTER_PUBLIC_URL`
- MicroMDM backend at `MICROMDM_SERVER_URL`
- Blocky DNS-over-HTTPS backend at `BLOCKY_DOH_URL`
- Web Clip URL containing `deviceCode` for PhoneFilter device recognition
- One device-specific Blocky hostname and config per PhoneFilter device
- DB-backed background jobs for DNS config sync
- Blocky CSV query logs imported into PhoneFilter DNS logs

## Environment

```env
DNS_PROVIDER="blocky"
PHONEFILTER_PUBLIC_URL="https://filter.secondhandcell.com"

MICROMDM_SERVER_URL="https://micro.secondhandcell.com"
MICROMDM_API_KEY="..."
MICROMDM_TOPIC="..."
MICROMDM_WEBHOOK_SECRET="..."

BLOCKY_CONFIG_PATH="/root/Blocky/config.yml"
BLOCKY_DEVICE_CONFIG_DIR="/root/Blocky/devices"
BLOCKY_DEVICE_DOH_DOMAIN="dns.secondhandcell.com"
BLOCKY_DEVICE_HOSTNAME_TEMPLATE="{deviceCode}.dns.secondhandcell.com"
BLOCKY_DEVICE_PORT_START="4100"
BLOCKY_QUERY_LOG_DIR="/var/log/blocky"
BLOCKY_RELOAD_COMMAND="systemctl restart blocky@{device_code}"
BLOCKY_DOH_URL="https://mdm.secondhandcell.com/dns-query"

# Legacy/debug only
ADGUARD_MODE="disabled"
```

Configure MicroMDM with a command webhook so PhoneFilter can mark commands as
acknowledged or failed after the device checks in:

```bash
micromdm serve ... -command-webhook-url "${PHONEFILTER_PUBLIC_URL}/api/mdm/micromdm/webhook?secret=${MICROMDM_WEBHOOK_SECRET}"
```

`BLOCKY_DEVICE_HOSTNAME_TEMPLATE` is optional. If it is omitted, PhoneFilter uses
`<deviceCode>.<BLOCKY_DEVICE_DOH_DOMAIN>`. If that domain is also omitted, it
falls back to the hostname from `BLOCKY_DOH_URL`.

## Blocky Hostname Routing

PhoneFilter does not rely on changing cellular IP addresses and does not assume
`/dns-query/<deviceCode>` becomes the Blocky client identity. Instead, every
device gets a stable DNS hostname:

```text
david-iphone-001.dns.secondhandcell.com/dns-query
```

Nginx routes that hostname to the Blocky instance for that device. Inside that
device-specific Blocky config, the policy is assigned to `default`:

```yaml
ports:
  http: 4100
  dns: 14100

blocking:
  denylists:
    david-iphone-001-porn:
      - https://nsfw.oisd.nl/
    david-iphone-001-manual-block:
      - |
        pornhub.com
  clientGroupsBlock:
    default:
      - david-iphone-001-porn
      - david-iphone-001-manual-block
```

Because the hostname already selected the device instance, Blocky does not need
to identify the device by source IP. iOS still decides whether the DNS Settings
payload is active on the current network. Apple limits MDM-installed DNS Settings
to managed Wi-Fi networks; for cellular or unmanaged Wi-Fi, install the DNS
Settings profile manually or deliver a managed Wi-Fi payload first.

## DNS Sync Model

PhoneFilter generates per-device Blocky configs from database state:

- category blocklist groups from `lib/dns/filter-categories.ts`
- per-device manually allowed websites
- per-device manually blocked websites
- required safety categories for every device
- optional categories enabled per device
- `queryLog` output under `/var/log/blocky/<deviceCode>`

Large category lists are not downloaded or parsed during normal sync. Blocky
consumes the external blocklist URLs directly.

Sync flow:

1. Generate the selected device config from database state.
2. Write a temporary config file.
3. Validate the generated YAML shape.
4. Back up the existing device config.
5. Atomically replace the device config.
6. Run `BLOCKY_RELOAD_COMMAND`.

If `BLOCKY_RELOAD_COMMAND` contains `{deviceCode}`, `{device_code}`,
`{configPath}`, `{hostname}`, or `{port}`, PhoneFilter runs it once per device
with those values substituted.

## Nginx Routing

Each device hostname should route to that device's Blocky HTTP port:

```nginx
server {
  listen 443 ssl http2;
  server_name david-iphone-001.dns.secondhandcell.com;

  location /dns-query {
    proxy_pass http://127.0.0.1:4100/dns-query;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto https;
  }
}
```

The admin device Settings tab shows the generated hostname, HTTP port,
diagnostic DNS port, config path, and query log path.

## Query Logs

Generated device configs include:

```yaml
queryLog:
  type: csv-client
  target: "/var/log/blocky/<deviceCode>"
  logRetentionDays: 14
  flushInterval: 30s
  fields:
    - clientIP
    - clientName
    - responseReason
    - responseAnswer
    - question
    - duration
```

Use **Import Blocky Logs Now** from `/admin/dns` or the device DNS Logs tab to
import CSV rows into PhoneFilter. Rows are mapped to devices by the per-device
log path first, then by Blocky client name, client IP, configured legacy
identifier, hostname, or device code when available. Imported rows are
deduplicated with a stable import key.

## First-Time Setup

The Web Clip opens:

```text
${PHONEFILTER_PUBLIC_URL}/user?deviceCode=<DEVICE_CODE>
```

When setup is submitted, PhoneFilter saves choices immediately and queues a DNS
sync background job. The user is redirected to the dashboard right away and sees
one of:

- Setup saved
- Applying protection
- Protection active
- Setup failed, admin will review

## Troubleshooting

Useful VPS commands:

```bash
blocky version
blocky validate --config /root/Blocky/devices/david-iphone-001.yml
sudo systemctl status blocky@david-iphone-001 --no-pager -l
sudo journalctl -u blocky@david-iphone-001 -n 100 --no-pager -l
grep -Rni "pornhub.com\|david-iphone-001\|clientGroupsBlock" /root/Blocky/devices/david-iphone-001.yml
dig @127.0.0.1 -p 14100 pornhub.com +short
```

If the diagnostic `dig` against the device instance blocks but the iPhone does
not, check DNS, TLS, and Nginx routing for the device hostname. Nginx access logs
should show requests for:

```text
david-iphone-001.dns.secondhandcell.com/dns-query
```

## Legacy AdGuard Code

AdGuard Home integration remains only for legacy/debug paths. Set
`DNS_PROVIDER="adguard"` only if you intentionally want the old provider.
Default behavior is Blocky.
