# Railway setup

## 1. Services

Create PostgreSQL plus three services from this repo. In each service, Settings → Config file path:
`/deploy/api.toml`, `/deploy/worker.toml`, `/deploy/web.toml`. Leave the root directory as `/`.

- **api** and **worker**: the variables in `.env.example`, with `NODE_ENV=production`,
  `DATABASE_URL=${{Postgres.DATABASE_URL}}`, `TRUST_PROXY=true`, and `APP_URL` / `CORS_ORIGIN` set to the
  web service's public URL (`https://...`, no trailing slash). Set `PORT=4000` on api.
  Give neither one a public domain.
- **web**: `API_UPSTREAM=${{api.RAILWAY_PRIVATE_DOMAIN}}:4000`. This is the only public service.
- `SESSION_SECRET`, `ENCRYPTION_KEY` and `QR_SIGNING_SECRET` must be three different values, each from
  `openssl rand -hex 32`, and identical on api and worker. Store them safely: changing `ENCRYPTION_KEY`
  makes saved NINs and authenticator secrets unreadable, and changing `QR_SIGNING_SECRET` invalidates
  every issued ticket.

The api service applies database migrations before each deploy (`preDeployCommand`).

## 2. Cloudflare R2

1. Create two buckets: the KYC bucket (keep it **private**) and the media bucket.
2. Give the media bucket a public custom domain and use it as `R2_MEDIA_PUBLIC_URL`.
3. Create an API token with Object Read & Write on those two buckets only.
4. On **both** buckets, Settings → CORS policy: paste [`r2-cors.json`](r2-cors.json) with your web domain.
   Without it the browser blocks every upload. Remove the `localhost` origin if you use separate
   buckets for development.

## 3. Paystack

Webhook URL: `https://<web-domain>/api/v1/webhooks/paystack`.

## 4. First administrator

The demo seed refuses to run in production. Register your own account on the site, verify its email, then
run this in the Postgres service's query console:

```sql
UPDATE users
SET roles = ARRAY['customer', 'admin']::user_role[],
    admin_permissions = ARRAY['events:approve', 'finance:payout:approve', 'finance:refund:process',
                              'users:manage', 'config:fees:write']::admin_permission[]
WHERE email = 'you@example.com';
```

Reload the site, open **Admin**, and set up your authenticator app straight away. Then set the platform fee
and settlement rules under **Fee & Settlement Policy**: checkout fails until a fee policy exists.
