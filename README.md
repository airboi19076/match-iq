
MATCH IQ — NEON DATABASE DEPLOYMENT

IMPORTANT:
Use the existing Match IQ GitHub repository.
Do not create another repository.

STEP 1 — GITHUB

Keep:
index.html
worker/index.js

Replace:
supabase.sql

With:
neon.sql

Add:
README.md
wrangler.toml
.gitignore
DEPLOYMENT.txt

STEP 2 — CREATE NEON DATABASE

1. Visit https://neon.tech
2. Create an account or sign in.
3. Create a new Neon project named Match IQ.
4. Open SQL Editor.
5. Run the complete neon.sql file.
6. Copy the Neon PostgreSQL connection string.

STEP 3 — CLOUDFLARE SECRETS

Install Wrangler:

npm install -g wrangler

Log in:

npx wrangler login

Add football API key:

npx wrangler secret put APISPORTS_KEY

Add Neon connection string:

npx wrangler secret put DATABASE_URL

STEP 4 — DEPLOY WORKER

npx wrangler deploy

STEP 5 — CONNECT WEBSITE

In index.html, replace:

const API_BASE = "https://YOUR-WORKER-URL.workers.dev";

With your actual deployed Worker URL.

STEP 6 — TEST

Open:

https://YOUR-WORKER-URL.workers.dev/api/health

https://YOUR-WORKER-URL.workers.dev/api/live

https://YOUR-WORKER-URL.workers.dev/api/analyze?home=Arsenal&away=Chelsea

IMPORTANT:
The current Worker still needs Neon database integration before it can save and retrieve predictions from Neon. Adding DATABASE_URL alone does not activate database operations.
