# Railway setup

Create PostgreSQL plus three services from this repo. In each service, Settings → Config file path:
`/deploy/api.toml`, `/deploy/worker.toml`, `/deploy/web.toml`. Leave the root directory as `/`.

- **api** and **worker**: the variables in `.env.example`, with `DATABASE_URL=${{Postgres.DATABASE_URL}}`,
  `TRUST_PROXY=true`, and `APP_URL` / `CORS_ORIGIN` set to the web service's public URL.
  Set `PORT=4000` on api. Give neither one a public domain.
- **web**: `API_UPSTREAM=${{api.RAILWAY_PRIVATE_DOMAIN}}:4000`. This is the only public service.
- Paystack webhook URL: `https://<web-domain>/api/v1/webhooks/paystack`.
